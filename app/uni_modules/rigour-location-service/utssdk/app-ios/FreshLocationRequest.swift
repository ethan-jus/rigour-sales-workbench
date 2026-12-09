import CoreLocation
import Foundation

public final class FreshLocationRequest: NSObject, CLLocationManagerDelegate {
    private static var requests: [String: FreshLocationRequest] = [:]
    private let manager = CLLocationManager()
    private let since = Date()
    private var point: ((NSNumber, NSNumber, NSNumber, NSNumber) -> Void)?
    private var failed: ((String) -> Void)?

    public static func start(_ key: String, _ point: @escaping (NSNumber, NSNumber, NSNumber, NSNumber) -> Void,
                             _ failed: @escaping (String) -> Void) {
        DispatchQueue.main.async {
            requests.removeValue(forKey: key)?.stop()
            let request = FreshLocationRequest()
            requests[key] = request
            request.point = point
            request.failed = failed
            request.manager.delegate = request
            request.manager.desiredAccuracy = kCLLocationAccuracyBest
            request.manager.distanceFilter = kCLDistanceFilterNone
            request.manager.pausesLocationUpdatesAutomatically = false
            if CLLocationManager.authorizationStatus() == .notDetermined {
                request.manager.requestWhenInUseAuthorization()
            } else {
                request.updateAuthorization()
            }
        }
    }
    public static func stop(_ key: String) {
        DispatchQueue.main.async { requests.removeValue(forKey: key)?.stop() }
    }
    private func stop() {
        manager.delegate = nil
        manager.stopUpdatingLocation()
        point = nil
        failed = nil
    }
    private func updateAuthorization() {
        switch CLLocationManager.authorizationStatus() {
        case .authorizedAlways, .authorizedWhenInUse: manager.startUpdatingLocation()
        case .denied, .restricted: failed?("请在系统设置中允许销售工作台使用精确位置，再重试。")
        default: break
        }
    }
    public func locationManager(_ manager: CLLocationManager, didChangeAuthorization status: CLAuthorizationStatus) {
        updateAuthorization()
    }
    public func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        for fix in locations where fix.isFieldSample(since: since) {
            point?(NSNumber(value: fix.coordinate.longitude), NSNumber(value: fix.coordinate.latitude),
                   NSNumber(value: fix.horizontalAccuracy), NSNumber(value: (fix.timestamp.timeIntervalSince1970 * 1000).rounded(.down)))
        }
    }
    public func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        if (error as? CLError)?.code == .denied { updateAuthorization() }
    }
}
