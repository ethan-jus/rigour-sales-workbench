import AVFoundation

public final class RigourMicrophone {
    public static func sampleDurationMs(_ path: String) -> NSNumber {
        let url = path.hasPrefix("file:") ? URL(string: path) : URL(fileURLWithPath: path)
        guard let url, url.isFileURL, let file = try? AVAudioFile(forReading: url),
              file.processingFormat.sampleRate > 0 else { return 0 }
        return NSNumber(value: Int64((Double(file.length) * 1000 / file.processingFormat.sampleRate).rounded()))
    }

    public static func request(_ result: @escaping (Bool) -> Void) {
        AVAudioSession.sharedInstance().requestRecordPermission { granted in
            DispatchQueue.main.async { result(granted) }
        }
    }
}
