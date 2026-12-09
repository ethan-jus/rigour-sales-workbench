import CryptoKit
import CoreLocation
import Foundation
import UIKit

/// Workday observations stay subscribed independently of visit screens and their location requests.
public final class WorkdayLocation: NSObject, CLLocationManagerDelegate {
    public static let shared = WorkdayLocation()
    private let location = RigourFieldLocation()
    private var active: String?
    private var timer: Timer?
    private var cutoff = Date.distantPast
    private var wakeLocation: CLLocationManager?
    private var onPoint: ((NSNumber, NSNumber, NSNumber, NSNumber, NSNumber, NSNumber) -> Void)?
    private var onTick: (() -> Void)?
    private var stopped: ((String) -> Void)?
    public func saved() -> String {
        (try? String(contentsOf: Self.root().appendingPathComponent("active"), encoding: .utf8)) ?? ""
    }

    public func resumeForLocationEvent() {
        let lease = saved()
        guard !lease.isEmpty else { return }
        arm(lease, { _, _, _, _, _, _ in }, {}, { _ in })
    }

    public func arm(_ lease: String, _ point: @escaping (NSNumber, NSNumber, NSNumber, NSNumber, NSNumber, NSNumber) -> Void,
                    _ tick: @escaping () -> Void, _ ended: @escaping (String) -> Void) {
        DispatchQueue.main.async {
            guard let bytes = lease.data(using: .utf8),
                  let value = (try? JSONSerialization.jsonObject(with: bytes)) as? [String: Any],
                  let until = value["until"] as? Double, let scope = value["scope"] as? String,
                  let day = value["day"] as? [String: Any], let segment = day["sessionId"] as? String else { ended("INVALID"); return }
            let end = Date(timeIntervalSince1970: until / 1000)
            guard Date() < end, self.authorized else {
                self.discard(end <= Date() ? "EXPIRED" : "PERMISSION", fallback: ended)
                return
            }
            if self.active == lease {
                self.onPoint = point
                self.onTick = tick
                self.stopped = ended
                tick()
                return
            }
            if self.active != nil { self.discard("REPLACED") }
            do {
                let dir = try Self.rowsDirectory(scope, segment)
                let bytes = Data(lease.utf8)
                try bytes.write(to: dir.appendingPathComponent("lease"), options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
                try bytes.write(to: Self.root().appendingPathComponent("active"), options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
            } catch { ended("STORAGE"); return }
            self.active = lease
            self.cutoff = end
            self.onPoint = point
            self.onTick = tick
            self.stopped = ended
            // Only the standard subscription contributes samples. Significant changes can wake a reclaimed process.
            if CLLocationManager.significantLocationChangeMonitoringAvailable() {
                let manager = CLLocationManager()
                manager.delegate = self
                self.wakeLocation = manager
                manager.startMonitoringSignificantLocationChanges()
            }
            self.location.start({ lon, lat, accuracy, when, speed, uncertainty in
                guard self.active == lease, self.check() else { return }
                do {
                    try self.persist(scope, segment, lon, lat, accuracy, when, speed, uncertainty)
                    self.onPoint?(lon, lat, accuracy, when, speed, uncertainty)
                } catch { self.discard("STORAGE") }
            }, {
                guard self.active == lease else { return }
                self.onTick?()
                self.timer = Timer.scheduledTimer(withTimeInterval: 5, repeats: true) { _ in
                    if self.check() { self.onTick?() }
                }
            }, { _ in
                if self.active == lease { self.discard(self.authorized ? "LOCATION" : "PERMISSION") }
            })
        }
    }
    private var authorized: Bool {
        RigourFieldLocation.authorizationScope() == "always" && RigourFieldLocation.systemLocationEnabled()
    }
    public func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        if manager === wakeLocation, check() { onTick?() }
    }
    private func check() -> Bool {
        if Date() >= cutoff { discard("EXPIRED"); return false }
        if !authorized { discard("PERMISSION"); return false }
        return true
    }
    private func discard(_ why: String, fallback: ((String) -> Void)? = nil) {
        timer?.invalidate()
        timer = nil
        location.stop()
        if let manager = wakeLocation {
            manager.stopMonitoringSignificantLocationChanges()
        } else if !saved().isEmpty {
            // iOS may have relaunched us with an expired or revoked persisted workday.
            CLLocationManager().stopMonitoringSignificantLocationChanges()
        }
        wakeLocation = nil
        onPoint = nil
        onTick = nil
        active = nil
        try? FileManager.default.removeItem(at: Self.root().appendingPathComponent("active"))
        let callback = stopped ?? fallback
        stopped = nil
        callback?(why)
    }
    public func stop() { DispatchQueue.main.async { self.discard("STOPPED") } }

    func persist(_ scope: String, _ segment: String, _ lon: NSNumber, _ lat: NSNumber, _ accuracy: NSNumber,
                 _ when: NSNumber, _ speed: NSNumber, _ uncertainty: NSNumber) throws {
        let directory = try Self.rowsDirectory(scope, segment)
        let id = UUID().uuidString.lowercased()
        let row: [String: Any] = ["id": id, "at": when, "lon": lon, "lat": lat, "accuracy": accuracy,
                                  "speed": speed, "uncertainty": uncertainty]
        let url = directory.appendingPathComponent("\(when.int64Value)-\(id).json")
        try JSONSerialization.data(withJSONObject: row).write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }
    private static func root() throws -> URL {
        var url = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
            .appendingPathComponent("WorkdayLocation", isDirectory: true)
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true, attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
        var properties = URLResourceValues()
        properties.isExcludedFromBackup = true
        try url.setResourceValues(properties)
        return url
    }
    private static func rowsDirectory(_ scope: String, _ segment: String) throws -> URL {
        let name = SHA256.hash(data: Data(scope.utf8)).map { String(format: "%02x", $0) }.joined()
        var url = try root().appendingPathComponent(name, isDirectory: true)
        if !segment.isEmpty {
            guard UUID(uuidString: segment) != nil else { throw CocoaError(.fileReadInvalidFileName) }
            url.appendPathComponent(segment, isDirectory: true)
        }
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true, attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
        return url
    }
    public func pendingLeases(_ scope: String) -> String {
        do {
            let root = try Self.rowsDirectory(scope, "")
            let leases = try FileManager.default.contentsOfDirectory(atPath: root.path).compactMap { name -> String? in
                guard UUID(uuidString: name) != nil else { return nil }
                let dir = root.appendingPathComponent(name)
                guard try FileManager.default.contentsOfDirectory(atPath: dir.path).contains(where: { $0.hasSuffix(".json") }) else { return nil }
                return try String(contentsOf: dir.appendingPathComponent("lease"), encoding: .utf8)
            }
            return String(decoding: try JSONEncoder().encode(leases), as: UTF8.self)
        } catch { return "null" }
    }
    public func rows(_ scope: String, _ segment: String) -> String {
        do {
            let url = try Self.rowsDirectory(scope, segment)
            let names = try FileManager.default.contentsOfDirectory(atPath: url.path).filter { $0.hasSuffix(".json") }.sorted().prefix(32)
            let data = try names.map { try JSONSerialization.jsonObject(with: Data(contentsOf: url.appendingPathComponent($0))) }
            return String(decoding: try JSONSerialization.data(withJSONObject: data), as: UTF8.self)
        } catch { return "null" }
    }
    public func acknowledge(_ scope: String, _ segment: String, _ id: String, _ at: NSNumber) -> Bool {
        guard UUID(uuidString: id) != nil else { return false }
        do {
            let url = try Self.rowsDirectory(scope, segment)
            let row = url.appendingPathComponent("\(at.int64Value)-\(id).json")
            if FileManager.default.fileExists(atPath: row.path) { try FileManager.default.removeItem(at: row) }
            return true
        } catch { return false }
    }
    // Give a real in-flight disk write or HTTP receipt time when iOS backgrounds the app.
    public func beginWrite() -> NSNumber {
        let app = UIApplication.shared
        var id = UIBackgroundTaskIdentifier.invalid
        id = app.beginBackgroundTask(withName: "保存外勤轨迹") {
            if id != .invalid { app.endBackgroundTask(id); id = .invalid }
        }
        guard id != .invalid else { return -1 }
        let key = nextWrite
        nextWrite += 1
        writes[key] = { if id != .invalid { app.endBackgroundTask(id); id = .invalid } }
        return NSNumber(value: key)
    }
    private var nextWrite = 0
    private var writes = [Int: () -> Void]()
    public func endWrite(_ key: NSNumber) { writes.removeValue(forKey: key.intValue)?() }
}
