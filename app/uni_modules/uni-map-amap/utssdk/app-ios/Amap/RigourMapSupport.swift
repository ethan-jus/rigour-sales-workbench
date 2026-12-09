import AMapFoundationKit
import CoreLocation
import UIKit

enum RigourMapSupport {
    static func convertGPS(_ latitude: Double, _ longitude: Double) -> CLLocationCoordinate2D {
        AMapCoordinateConvert(CLLocationCoordinate2D(latitude: latitude, longitude: longitude), .GPS)
    }

    static func localImage(_ path: String) -> UIImage? {
        let file = path.hasPrefix("file://") ? URL(string: path)?.path : path
        guard let file, file.hasPrefix("/") else { return nil }
        return UIImage(contentsOfFile: file)
    }

    static func badgeImage(_ value: String, _ kind: String) -> String {
        let labels = value.components(separatedBy: "·")
        let file = FileManager.default.temporaryDirectory
            .appendingPathComponent("field-badge-v1-\(kind)-\(value).png")
        if FileManager.default.fileExists(atPath: file.path) { return file.absoluteString }
        let color: UIColor
        switch kind {
        case "arrival": color = UIColor(red: 0x12/255.0, green: 0x69/255.0, blue: 0x50/255.0, alpha: 1)
        case "departure": color = UIColor(red: 0x95/255.0, green: 0x46/255.0, blue: 0, alpha: 1)
        default: color = UIColor(red: 0xe9/255.0, green: 0x63/255.0, blue: 0x26/255.0, alpha: 1)
        }
        let renderer = UIGraphicsImageRenderer(size: CGSize(width: 28 * labels.count, height: 28))
        let image = renderer.image { _ in
            for (index, label) in labels.enumerated() {
                let bounds = CGRect(x: 28 * index, y: 0, width: 28, height: 28)
                UIColor.white.setFill()
                UIBezierPath(ovalIn: bounds.insetBy(dx: 1, dy: 1)).fill()
                color.setFill()
                UIBezierPath(ovalIn: bounds.insetBy(dx: 3, dy: 3)).fill()
                let attributes: [NSAttributedString.Key: Any] = [
                    .font: UIFont.systemFont(ofSize: label.count > 2 ? 10 : 12, weight: .semibold),
                    .foregroundColor: UIColor.white
                ]
                let text = label as NSString
                let size = text.size(withAttributes: attributes)
                text.draw(at: CGPoint(x: bounds.midX - size.width / 2, y: bounds.midY - size.height / 2), withAttributes: attributes)
            }
        }
        guard let png = image.pngData(), (try? png.write(to: file, options: .atomic)) != nil else { return "" }
        return file.absoluteString
    }

    static func openPrivacy() {
        if let url = URL(string: "https://lbs.amap.com/pages/privacy/") {
            UIApplication.shared.open(url)
        }
    }
}
