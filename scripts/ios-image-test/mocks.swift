import Foundation
class UIImage {
    let value: String
    init(_ s: String) { value = s }
    convenience init?(data: Data) { self.init("data") }
    convenience init?(contentsOfFile path: String) { self.init(path) }
}
enum Fill { case scaleAspectFit, scaleAspectFill, scaleToFill }
enum Options { case avoidAutoSetImage }
typealias Completion = (UIImage?, Error?, Int, URL?) -> Void
class UIImageView {
    var image: UIImage?
    var contentMode = Fill.scaleToFill
    var clipsToBounds = false
    var requests = [Completion]()
    var cancels = 0
    func sd_cancelCurrentImageLoad() { cancels += 1 }
    func sd_setImage(with url: URL, placeholderImage: UIImage?, options: [Options], completed: @escaping Completion) {
        assert(options == [.avoidAutoSetImage])
        requests.append(completed)
    }
}
struct SDImageSVGCoder {
    static let shared = SDImageSVGCoder()
    func decodedImage(with data: Data, options: Int?) -> UIImage? { UIImage(data:data) }
}
struct UTSJSONObject { init(_ d:[String:Any]){} }
struct UniNativeViewEvent { init(_ name: String, _ data: UTSJSONObject) {} }
class UniNativeViewElement {
    var errors = 0
    func dispatchEvent(_ name:String, _ e:UniNativeViewEvent) { assert(name == "imageFailed"); errors += 1 }
}
