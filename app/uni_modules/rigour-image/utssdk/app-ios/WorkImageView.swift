import DCloudUniappRuntime
import DCloudUTSFoundation
import UIKit
import SDWebImage

// Keep the page context out of image work. A late result may only update its original live view.
final class WorkImageView: UIImageView {
    private static let icons = NSCache<NSString, UIImage>()
    private var revision = 0
    weak var failureTarget: UniNativeViewElement?

    func display(_ path: String, _ mode: String, _ bundled: Bool) {
        revision += 1
        let current = revision
        sd_cancelCurrentImageLoad()
        image = nil
        clipsToBounds = true
        contentMode = mode == "aspectFit" ? .scaleAspectFit : mode == "aspectFill" ? .scaleAspectFill : .scaleToFill
        guard !path.isEmpty else { return }

        // Short-lived visit images bypass both icon and network caches.
        if path.hasPrefix("data:image/png;base64,") || path.hasPrefix("data:image/jpeg;base64,") {
            guard path.utf8.count <= 349560, let comma = path.firstIndex(of: ","),
                  let data = Data(base64Encoded: String(path[path.index(after: comma)...])),
                  data.count <= 262144 else { failed(); return }
            apply(UIImage(data: data), current)
            return
        }

        if bundled {
            let key = path as NSString
            if let cached = Self.icons.object(forKey: key) {
                image = cached
                return
            }
            let file = path.hasPrefix("file://") ? URL(string: path) : URL(fileURLWithPath: path)
            if let file, let data = try? Data(contentsOf: file) {
                image = file.pathExtension == "svg" ? SDImageSVGCoder.shared.decodedImage(with: data, options: nil) : UIImage(data: data)
                if let image { Self.icons.setObject(image, forKey: key) }
            }
            return
        }

        let url = path.hasPrefix("/") ? URL(fileURLWithPath: path) : URL(string: path)
        guard let url, url.isFileURL || url.scheme == "https" || url.scheme == "http" else {
            failed()
            return
        }
        // Evidence stays in its existing protected file. Never copy it into the network image cache.
        if url.isFileURL {
            DispatchQueue.global(qos: .userInitiated).async { [weak self] in
                let result = UIImage(contentsOfFile: url.path)
                DispatchQueue.main.async { [weak self] in
                    self?.apply(result, current)
                }
            }
        } else {
            sd_setImage(with: url, placeholderImage: nil, options: [.avoidAutoSetImage]) { [weak self] result, _, _, _ in
                self?.apply(result, current)
            }
        }
    }

    private func apply(_ result: UIImage?, _ current: Int) {
        guard revision == current else { return }
        image = result
        if result == nil { failed() }
    }

    private func failed() {
        failureTarget?.dispatchEvent("imageFailed", UniNativeViewEvent("imageFailed", UTSJSONObject([:])))
    }

    func dispose() {
        revision += 1
        failureTarget = nil
        sd_cancelCurrentImageLoad()
        image = nil
    }
}
