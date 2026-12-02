import AVFoundation

public final class RigourMicrophone {
    public static func request(_ result: @escaping (Bool) -> Void) {
        AVAudioSession.sharedInstance().requestRecordPermission { granted in
            DispatchQueue.main.async { result(granted) }
        }
    }
}
