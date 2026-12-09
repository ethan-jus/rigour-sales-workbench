import AVFoundation
import AudioToolbox
import UIKit

private enum RecorderFailure: Error { case input, buffer }

private func checkAudio(_ status: OSStatus) throws {
    if status != noErr { throw NSError(domain: NSOSStatusErrorDomain, code: Int(status)) }
}

// Extended Audio File converts the input device's PCM format to mono AAC.
private final class VisitAudioFile {
    let url: URL
    let id: String
    let startMs: Double
    let format: AVAudioFormat
    private var handle: ExtAudioFileRef?
    private var closeError: OSStatus = noErr
    private(set) var frames: Int64 = 0
    var durationMs: Double { Double(frames) * 1000 / format.sampleRate }

    init(in directory: URL, input: AVAudioFormat, startMs: Double) throws {
        self.startMs = startMs
        self.format = input
        id = "\(Int64(startMs))-\(Int.random(in: 0..<1_000_000))"
        url = directory.appendingPathComponent(id + ".m4a")
        var destination = AudioStreamBasicDescription()
        destination.mSampleRate = 16000
        destination.mFormatID = kAudioFormatMPEG4AAC
        destination.mChannelsPerFrame = 1
        var size = UInt32(MemoryLayout.size(ofValue: destination))
        try checkAudio(AudioFormatGetProperty(kAudioFormatProperty_FormatInfo, 0, nil, &size, &destination))
        try checkAudio(ExtAudioFileCreateWithURL(url as CFURL, kAudioFileM4AType, &destination, nil, 0, &handle))
        try checkAudio(ExtAudioFileSetProperty(handle!, kExtAudioFileProperty_ClientDataFormat, size, input.streamDescription))
    }

    func append(_ buffer: AVAudioPCMBuffer) throws {
        guard let handle else { throw RecorderFailure.buffer }
        try checkAudio(ExtAudioFileWrite(handle, buffer.frameLength, buffer.audioBufferList))
        frames += Int64(buffer.frameLength)
    }

    func close() throws {
        if let handle {
            self.handle = nil
            closeError = ExtAudioFileDispose(handle)
        }
        try checkAudio(closeError)
    }

    deinit { if let handle { ExtAudioFileDispose(handle) } }
}

public final class RigourVisitRecorder: NSObject {
    public static let shared = RigourVisitRecorder()
    private let queue = DispatchQueue(label: "com.rigour.visit.recorder", qos: .userInitiated)
    private var engine: AVAudioEngine?
    private var tappedInput: AVAudioInputNode?
    private var receiving = false
    private var file: VisitAudioFile?
    private var pendingIndex: (url: URL, data: Data)?
    private var report: ((String, String, NSNumber) -> Void)?
    private var token = ""
    private var owner = ""
    private var visit = ""
    private var offset: NSNumber?
    private var segmentMs = 300000.0
    private var epochMs = 0.0
    private var lastProgress = -1
    private var paused = false
    private var permissionGranted = false
    private var hasRecorded = false
    private var systemInterruption = false
    private var storageFailed = false
    private var sessionActivated = false
    private var closing = false
    private var retries = 0
    private var retry: DispatchWorkItem?
    private var inputWatch: DispatchSourceTimer?
    private var lastInputAt = 0.0
    private var lastStatus = (stage: "starting", message: "")
    private var observers: [NSObjectProtocol] = []
    private let directory = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0].appendingPathComponent("rigour-capture")

    private override init() {
        super.init()
        let center = NotificationCenter.default
        observers.append(center.addObserver(forName: AVAudioSession.interruptionNotification, object: AVAudioSession.sharedInstance(), queue: nil) { [weak self] note in
            guard let value = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
                  let kind = AVAudioSession.InterruptionType(rawValue: value) else { return }
            self?.queue.async { [weak self] in self?.interruption(kind) }
        })
        observers.append(center.addObserver(forName: .AVAudioEngineConfigurationChange, object: nil, queue: nil) { [weak self] note in
            guard let changed = note.object as? AVAudioEngine else { return }
            self?.queue.async { [weak self] in
                guard let self, self.engine === changed, self.receiving, !changed.isRunning else { return }
                self.suspendInput()
                self.scheduleInputRetry("音频设备已切换，正在重新连接麦克风")
            }
        })
        for name in [AVAudioSession.mediaServicesWereResetNotification, UIApplication.didBecomeActiveNotification] {
            observers.append(center.addObserver(forName: name, object: nil, queue: nil) { [weak self] _ in
                self?.queue.async { [weak self] in
                    guard let self, self.report != nil, !self.closing, !self.paused, !self.storageFailed else { return }
                    if name == AVAudioSession.mediaServicesWereResetNotification {
                        self.suspendInput()
                        self.sessionActivated = false
                    }
                    if !self.receiving {
                        // iOS can omit the end notification while a process is suspended.
                        // Activation still has to succeed and deliver samples before reporting recording.
                        self.systemInterruption = false
                        self.activate()
                    } else {
                        self.replayStatus()
                    }
                }
            })
        }
    }

    public func start(_ key: String, _ owner: String, _ visit: String, _ offset: NSNumber?, _ limit: NSNumber,
                      _ event: @escaping (String, String, NSNumber) -> Void) {
        queue.async {
            guard self.report == nil else { DispatchQueue.main.async { event("busy", "另一段录音尚未结束", 0) }; return }
            self.token = key; self.owner = owner; self.visit = visit; self.offset = offset
            self.segmentMs = limit.doubleValue; self.report = event
            self.paused = false; self.systemInterruption = false; self.closing = false; self.storageFailed = false; self.retries = 0
            self.permissionGranted = false; self.hasRecorded = false; self.lastStatus = ("starting", "")
            self.epochMs = Date().timeIntervalSince1970 * 1000 - AVAudioTime.seconds(forHostTime: mach_absolute_time()) * 1000
            AVAudioSession.sharedInstance().requestRecordPermission { allowed in
                self.queue.async {
                    guard self.token == key, !self.closing else { return }
                    self.permissionGranted = allowed
                    if allowed { self.activate() } else { self.emit("error", "请在系统设置中允许使用麦克风"); self.clear() }
                }
            }
        }
    }

    private func emit(_ stage: String, _ message: String = "", _ duration: Double = 0) {
        guard let callback = report else { return }
        if stage != "segment" { lastStatus = (stage, message) }
        DispatchQueue.main.async { callback(stage, message, NSNumber(value: Int64(duration.rounded()))) }
    }

    private func replayStatus() {
        emit(lastStatus.stage, lastStatus.message, file?.durationMs ?? 0)
    }

    public func refresh(_ key: String) {
        queue.async { if self.token == key { self.replayStatus() } }
    }

    private func activate() {
        guard report != nil, permissionGranted, !closing, !paused, !systemInterruption, !storageFailed, !receiving else { return }
        retry?.cancel(); retry = nil
        do {
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true,
                attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
        } catch { storageError(); return }
        let audio = AVAudioSession.sharedInstance()
        if audio.recordPermission == .denied {
            emit("error", "请在系统设置中允许使用麦克风"); clear(); return
        }
        do {
            let options: AVAudioSession.CategoryOptions = [.mixWithOthers, .allowBluetoothHFP]
            if audio.category != .playAndRecord || audio.mode != .default || !audio.categoryOptions.isSuperset(of: options) {
                try audio.setCategory(.playAndRecord, mode: .default, options: options)
            }
            try audio.setActive(true)
            sessionActivated = true
            guard audio.isInputAvailable, !audio.currentRoute.inputs.isEmpty else { throw RecorderFailure.input }
            let next = AVAudioEngine()
            let input = next.inputNode
            let format = input.outputFormat(forBus: 0)
            guard format.sampleRate > 0, format.channelCount > 0 else { throw RecorderFailure.input }
            engine = next
            tappedInput = input
            input.installTap(onBus: 0, bufferSize: 2048, format: nil) { [weak self, weak next] buffer, time in
                guard let self, let next, buffer.frameLength > 0 else { return }
                let capturedAt = time.isHostTimeValid ? AVAudioTime.seconds(forHostTime: time.hostTime) * 1000 : nil
                // The tap owns its buffers only during this callback. Encoding and disk IO run off the audio thread.
                let copy = Self.copyPCM(buffer)
                self.queue.async {
                    guard self.engine === next, self.receiving else { return }
                    guard let copy else { self.storageError(); return }
                    let from = capturedAt.map { self.epochMs + $0 } ?? (Date().timeIntervalSince1970 * 1000 - Double(copy.frameLength) * 1000 / copy.format.sampleRate)
                    self.write(copy, from: from)
                }
            }
            next.prepare()
            try next.start()
            receiving = true
            watchInput(next)
        } catch {
            if retries == 0 {
                let cause = error as NSError
                NSLog("Visit microphone start: %@ (%ld)", cause.domain, cause.code)
            }
            stopEngine()
            scheduleInputRetry("麦克风暂不可用，将自动重试")
        }
    }

    private func scheduleInputRetry(_ message: String, waitingForSystem: Bool = false) {
        guard report != nil, !paused, !closing, !storageFailed, !systemInterruption || waitingForSystem else { return }
        let stage = waitingForSystem ? "interrupted" : "restarting"
        emit(hasRecorded ? stage : "starting", message)
        retry?.cancel()
        let key = token
        let work = DispatchWorkItem { [weak self] in
            guard let self, self.token == key, !self.paused, !self.closing else { return }
            // An interruption end is not guaranteed. setActive still arbitrates access with calls.
            if waitingForSystem { self.systemInterruption = false }
            self.activate()
        }
        retry = work
        let delay = [1, 2, 4, 8, 15]
        if waitingForSystem { retries = delay.count - 1 }
        queue.asyncAfter(deadline: .now() + .seconds(delay[retries]), execute: work)
        retries = min(retries + 1, delay.count - 1)
    }

    private func watchInput(_ source: AVAudioEngine) {
        lastInputAt = ProcessInfo.processInfo.systemUptime
        let timer = DispatchSource.makeTimerSource(queue: queue)
        timer.schedule(deadline: .now() + 5, repeating: 5)
        timer.setEventHandler { [weak self, weak source] in
            guard let self, let source, self.engine === source, self.receiving,
                  ProcessInfo.processInfo.systemUptime - self.lastInputAt >= 5 else { return }
            self.suspendInput()
            self.scheduleInputRetry("暂未收到麦克风声音数据，正在重新连接")
        }
        inputWatch = timer
        timer.resume()
    }

    private static func copyPCM(_ source: AVAudioPCMBuffer) -> AVAudioPCMBuffer? {
        guard source.frameLength > 0, let copy = AVAudioPCMBuffer(pcmFormat: source.format, frameCapacity: source.frameLength) else { return nil }
        copy.frameLength = source.frameLength
        let input = UnsafeMutableAudioBufferListPointer(source.mutableAudioBufferList)
        let output = UnsafeMutableAudioBufferListPointer(copy.mutableAudioBufferList)
        for (src, dst) in zip(input, output) {
            guard let a = src.mData, let b = dst.mData, src.mDataByteSize <= dst.mDataByteSize else { return nil }
            memcpy(b, a, Int(src.mDataByteSize))
        }
        return copy
    }

    private func write(_ buffer: AVAudioPCMBuffer, from: Double) {
        do {
            if let f = file {
                let gap = from - f.startMs - f.durationMs
                if f.durationMs >= segmentMs || !f.format.isEqual(buffer.format) || abs(gap) > 500 {
                    try seal(interrupted: abs(gap) > 500)
                }
            }
            if file == nil { file = try VisitAudioFile(in: directory, input: buffer.format, startMs: from); lastProgress = -1 }
            try file!.append(buffer)
            lastInputAt = ProcessInfo.processInfo.systemUptime
            hasRecorded = true
            retries = 0
            let second = Int(file!.durationMs / 1000)
            if second != lastProgress { lastProgress = second; emit("recording", "", file!.durationMs) }
        } catch { storageError() }
    }

    private func seal(interrupted: Bool) throws {
        guard let f = file else { return }
        try f.close()
        file = nil
        guard f.frames > 0 else { return }
        var index: [String: Any] = ["id": f.id, "fileName": f.url.lastPathComponent, "owner": owner, "captureId": visit,
            "createdAt": Int64(f.startMs.rounded()), "savedAt": Int64((f.startMs + f.durationMs).rounded()),
            "activeDurationEstimateMs": Int64(f.durationMs.rounded()), "interrupted": interrupted, "shortDiscardEnabled": false]
        if let offset { index["clockOffsetMs"] = offset }
        pendingIndex = (directory.appendingPathComponent(f.id + ".json"), try JSONSerialization.data(withJSONObject: index))
        try writeIndex()
    }

    private func writeIndex() throws {
        guard let entry = pendingIndex else { return }
        try entry.data.write(to: entry.url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        pendingIndex = nil
        emit("segment", String(decoding: entry.data, as: UTF8.self))
    }

    private func stopEngine() {
        receiving = false
        inputWatch?.cancel(); inputWatch = nil
        guard let previous = engine else { return }
        previous.stop()
        tappedInput?.removeTap(onBus: 0)
        tappedInput = nil
        engine = nil
    }

    private func storageError() {
        storageFailed = true
        stopEngine()
        emit("save-error", "录音保存失败，请重试保存")
    }

    private func suspendInput() {
        stopEngine()
        do { try seal(interrupted: true) } catch { storageError() }
    }

    private func interruption(_ kind: AVAudioSession.InterruptionType) {
        guard report != nil, !closing else { return }
        if kind == .began {
            systemInterruption = true; retry?.cancel(); suspendInput()
            scheduleInputRetry("麦克风被系统占用，释放后将自动录音", waitingForSystem: true)
        } else if kind == .ended {
            systemInterruption = false; retries = 0; activate()
        }
    }

    public func pause(_ key: String) {
        queue.async {
            guard self.token == key, !self.closing else { return }
            self.paused = true; self.retry?.cancel(); self.suspendInput()
            if !self.storageFailed { self.emit("paused") }
        }
    }

    public func resume(_ key: String) {
        queue.async {
            guard self.token == key, !self.closing else { return }
            guard !self.receiving else { self.replayStatus(); return }
            self.paused = false; self.systemInterruption = false; self.retries = 0; self.activate()
        }
    }

    public func stop(_ key: String) {
        queue.async {
            guard self.token == key else { return }
            self.closing = true; self.retry?.cancel(); self.stopEngine()
            // Leave any buffers already delivered on the serial queue ahead of this operation intact.
            do {
                try self.writeIndex(); try self.seal(interrupted: self.systemInterruption)
                self.emit("closed"); self.clear()
            } catch { self.storageError() }
        }
    }

    public func retrySave(_ key: String) {
        queue.async {
            guard self.token == key else { return }
            do {
                try self.writeIndex(); try self.seal(interrupted: true)
                self.storageFailed = false
                if self.closing { self.emit("closed"); self.clear() } else { self.activate() }
            } catch { self.storageError() }
        }
    }

    private func clear() {
        stopEngine()
        retry?.cancel(); retry = nil; report = nil; token = ""; lastProgress = -1
        if sessionActivated {
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
            sessionActivated = false
        }
    }
}

