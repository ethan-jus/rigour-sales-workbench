import Foundation
import Network

/// The file and batch key stay stable across suspension and relaunch; the application verifies the business receipt.
public final class WorkdayUpload: NSObject, URLSessionDataDelegate, URLSessionTaskDelegate {
    public static let shared = WorkdayUpload()
    private struct Pending {
        var data = Data()
        var completions: [(NSNumber, String) -> Void]
    }
    private var pending = [String: Pending]()
    private let identifier = (Bundle.main.bundleIdentifier ?? "rigour") + ".fieldwork.upload"
    private var eventsFinished: (() -> Void)?
    private lazy var session: URLSession = {
        let config = URLSessionConfiguration.background(withIdentifier: identifier)
        config.isDiscretionary = false
        config.timeoutIntervalForResource = 180
        config.sessionSendsLaunchEvents = true
        return URLSession(configuration: config, delegate: self, delegateQueue: .main)
    }()
    private lazy var identitySession = URLSession(configuration: .ephemeral, delegate: self, delegateQueue: .main)

    public func receiveBackgroundEvents(_ id: String, completion: @escaping () -> Void) {
        guard id == identifier else { completion(); return }
        eventsFinished = completion
        _ = session
    }
    public func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) {
        let finished = eventsFinished
        eventsFinished = nil
        finished?()
    }
    public static func checkNetwork(_ done: @escaping (Bool) -> Void) {
        let monitor = NWPathMonitor()
        monitor.pathUpdateHandler = { path in
            monitor.pathUpdateHandler = nil
            monitor.cancel()
            done(path.status == .satisfied)
        }
        monitor.start(queue: .main)
    }
    private func endpoint(_ url: String, ending: String) -> URL? {
        guard let parsed = URL(string: url), parsed.path.hasSuffix(ending),
              parsed.scheme == "https" || (parsed.scheme == "http" && ["localhost", "127.0.0.1"].contains(parsed.host)) else { return nil }
        return parsed
    }
    public func identity(_ url: String, _ token: String, _ form: String, _ done: @escaping (NSNumber, String) -> Void) {
        DispatchQueue.main.async {
            guard let endpoint = self.endpoint(url, ending: form.isEmpty ? "/api/v1/me" : "/oauth2/token") else { done(0, ""); return }
            var req = URLRequest(url: endpoint, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 20)
            if form.isEmpty {
                req.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
            } else {
                req.httpMethod = "POST"
                req.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
                req.httpBody = Data(form.utf8)
            }
            self.identitySession.dataTask(with: req) { data, response, error in
                let code = error == nil ? (response as? HTTPURLResponse)?.statusCode ?? 0 : 0
                done(NSNumber(value: code), String(decoding: data ?? Data(), as: UTF8.self))
            }.resume()
        }
    }
    public func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }

    private struct Receipt: Codable {
        let status: Int
        let body: String
    }
    private func bodyURL(_ key: String) throws -> URL {
        var dir = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
            .appendingPathComponent("FieldworkTransfers", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true, attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
        var options = URLResourceValues(); options.isExcludedFromBackup = true; try dir.setResourceValues(options)
        return dir.appendingPathComponent(key + ".json")
    }
    public func send(_ url: String, _ key: String, _ token: String, _ body: String, _ done: @escaping (NSNumber, String) -> Void) {
        DispatchQueue.main.async {
            guard !key.isEmpty, key.count <= 100, key.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-") }),
                  let endpoint = self.endpoint(url, ending: "/location-points:batch") else { done(0, ""); return }
            if let file = try? self.bodyURL(key).appendingPathExtension("receipt"),
               let bytes = try? Data(contentsOf: file), let receipt = try? JSONDecoder().decode(Receipt.self, from: bytes) {
                try? FileManager.default.removeItem(at: file)
                done(NSNumber(value: receipt.status), receipt.body)
                return
            }
            if self.pending[key] != nil { self.pending[key]?.completions.append(done); return }
            self.pending[key] = Pending(completions: [done])
            self.session.getAllTasks { tasks in
                DispatchQueue.main.async {
                    guard self.pending[key] != nil else { return }
                    if tasks.contains(where: { $0.taskDescription == key && ($0.state == .running || $0.state == .suspended) }) { return }
                    do {
                        let file = try self.bodyURL(key)
                        try Data(body.utf8).write(to: file, options: [.atomic,.completeFileProtectionUntilFirstUserAuthentication])
                        var req = URLRequest(url: endpoint)
                        req.httpMethod = "POST"
                        req.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
                        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
                        let task = self.session.uploadTask(with: req, fromFile: file)
                        task.taskDescription = key
                        task.resume()
                    } catch { self.finish(key, 0) }
                }
            }
        }
    }
    public func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        if let key = dataTask.taskDescription { pending[key, default: Pending(completions: [])].data.append(data) }
    }
    public func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        guard let key = task.taskDescription else { return }
        finish(key, error == nil ? (task.response as? HTTPURLResponse)?.statusCode ?? 0 : 0)
    }
    private func finish(_ key: String, _ code: Int) {
        if let file = try? bodyURL(key) { try? FileManager.default.removeItem(at: file) }
        guard let result = pending.removeValue(forKey: key) else { return }
        let body = String(decoding: result.data, as: UTF8.self)
        if result.completions.isEmpty, (200..<300).contains(code), !body.isEmpty, let file = try? bodyURL(key).appendingPathExtension("receipt") {
            // On a system relaunch the JS queue may not have attached yet. It validates the receipt when it resumes.
            try? JSONEncoder().encode(Receipt(status: code, body: body)).write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        }
        for callback in result.completions { callback(NSNumber(value: code), body) }
    }
}
