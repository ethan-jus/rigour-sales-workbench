import CoreLocation
import Foundation

extension CLLocation {
    func isFieldSample(since start: Date) -> Bool {
        if #available(iOS 15.0, macOS 12.0, *), sourceInformation?.isSimulatedBySoftware == true { return false }
        return timestamp >= start && timestamp <= Date() && horizontalAccuracy.isFinite &&
            horizontalAccuracy > 0 && CLLocationCoordinate2DIsValid(coordinate)
    }
}
