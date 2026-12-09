import CoreLocation
import Foundation

public final class RigourFieldLocation: NSObject, CLLocationManagerDelegate {
    public static let shared = RigourFieldLocation()
    public static func systemLocationEnabled() -> Bool { CLLocationManager.locationServicesEnabled() }
    public static func authorizationScope() -> String {
        switch CLLocationManager.authorizationStatus() {
        case .authorizedAlways: return "always"
        case .authorizedWhenInUse: return "foreground"
        case .notDetermined: return "notDetermined"
        case .restricted: return "restricted"
        case .denied: return "denied"
        @unknown default: return "unknown"
        }
    }
    private var permissionManager: CLLocationManager?
    private var permissionCompletions: [(String) -> Void] = []

    public func requestForeground(_ completion: @escaping (String) -> Void) {
        DispatchQueue.main.async {
            let scope = Self.authorizationScope()
            guard Self.systemLocationEnabled(), scope == "notDetermined" else {
                completion(Self.systemLocationEnabled() ? scope : "disabled")
                return
            }
            self.permissionCompletions.append(completion)
            if self.permissionManager != nil { return }
            let manager = CLLocationManager()
            self.permissionManager = manager
            manager.delegate = self
            manager.requestWhenInUseAuthorization()
        }
    }

    private var upgradeManager: CLLocationManager?
    public func requestBackgroundUpgrade() {
        DispatchQueue.main.async {
            guard CLLocationManager.authorizationStatus() == .authorizedWhenInUse else { return }
            let manager = CLLocationManager()
            self.upgradeManager = manager
            manager.requestAlwaysAuthorization()
        }
    }
    private var manager: CLLocationManager?
    private var sample: ((NSNumber, NSNumber, NSNumber, NSNumber, NSNumber, NSNumber) -> Void)?
    private var ready: (() -> Void)?
    private var failure: ((String) -> Void)?
    private var since = Date.distantFuture

    public func start(_ point: @escaping (NSNumber, NSNumber, NSNumber, NSNumber, NSNumber, NSNumber) -> Void,
                      _ started: @escaping () -> Void, _ failed: @escaping (String) -> Void) {
        DispatchQueue.main.async {
            self.stopOnMain()
            let manager = CLLocationManager()
            self.manager = manager
            self.since = Date()
            self.sample = point
            self.ready = started
            self.failure = failed
            manager.delegate = self
            manager.desiredAccuracy = kCLLocationAccuracyBest
            manager.distanceFilter = kCLDistanceFilterNone
            manager.allowsBackgroundLocationUpdates = true
            manager.showsBackgroundLocationIndicator = true
            manager.pausesLocationUpdatesAutomatically = false
            if CLLocationManager.authorizationStatus() == .notDetermined {
                manager.requestWhenInUseAuthorization()
            } else {
                self.updateAuthorization(manager, CLLocationManager.authorizationStatus())
            }
        }
    }

    public func stop() { DispatchQueue.main.async { self.stopOnMain() } }

    private func stopOnMain() {
        manager?.delegate = nil
        manager?.stopUpdatingLocation()
        manager = nil
        sample = nil
        ready = nil
        failure = nil
    }

    private func updateAuthorization(_ manager: CLLocationManager, _ status: CLAuthorizationStatus) {
        if manager === permissionManager {
            guard status != .notDetermined else { return }
            let callbacks = permissionCompletions
            permissionCompletions.removeAll()
            manager.delegate = nil
            permissionManager = nil
            for callback in callbacks { callback(Self.authorizationScope()) }
            return
        }
        guard manager === self.manager else { return }
        switch status {
        case .authorizedAlways, .authorizedWhenInUse:
            if let started = ready {
                ready = nil
                manager.startUpdatingLocation()
                started()
            }
        case .restricted, .denied:
            let failed = failure
            stopOnMain()
            failed?("系统未授权外勤定位")
        default: break
        }
    }

    @available(iOS 14.0, *)
    public func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        updateAuthorization(manager, manager.authorizationStatus)
    }

    public func locationManager(_ manager: CLLocationManager, didChangeAuthorization status: CLAuthorizationStatus) {
        updateAuthorization(manager, status)
    }

    public func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard manager === self.manager else { return }
        for fix in locations where fix.isFieldSample(since: since) {
            sample?(NSNumber(value: fix.coordinate.longitude), NSNumber(value: fix.coordinate.latitude),
                    NSNumber(value: fix.horizontalAccuracy), NSNumber(value: (fix.timestamp.timeIntervalSince1970 * 1000).rounded(.down)),
                    NSNumber(value: fix.speed), NSNumber(value: fix.speedAccuracy))
        }
    }

    public func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        guard manager === self.manager, (error as? CLError)?.code == .denied else { return }
        updateAuthorization(manager, .denied)
    }
}
