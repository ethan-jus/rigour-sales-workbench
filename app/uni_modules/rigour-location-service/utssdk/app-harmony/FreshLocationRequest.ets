import { geoLocationManager } from '@kit.LocationKit'

interface FreshRequest {
  location: (fix: geoLocationManager.Location) => void
  error: (error: geoLocationManager.LocationError) => void
}
const requests = new Map<string, FreshRequest>()
export function stopFreshFix(key: string): void {
  const request = requests.get(key)
  if (request === undefined) return
  requests.delete(key)
  try { geoLocationManager.off('locationChange', request.location) } catch (_) {}
  try { geoLocationManager.off('locationError', request.error) } catch (_) {}
}
export function startFreshFix(key: string, point: (lng: number, lat: number, accuracy: number, time: number) => void,
    failed: (message: string) => void): void {
  stopFreshFix(key)
  const since = Date.now()
  const location = (fix: geoLocationManager.Location): void => {
    if (!requests.has(key) || fix.isFromMock === true || fix.timeStamp < since) return
    point(fix.longitude, fix.latitude, fix.accuracy, fix.timeStamp)
  }
  const error = (reason: geoLocationManager.LocationError): void => {
    if (!requests.has(key)) return
    if (reason === geoLocationManager.LocationError.LOCATING_FAILED_LOCATION_PERMISSION_DENIED ||
        reason === geoLocationManager.LocationError.LOCATING_FAILED_LOCATION_SWITCH_OFF) {
      failed('无法获取新位置，请检查手机定位服务和精确位置权限后重试。')
    }
  }
  requests.set(key, { location, error })
  try {
    geoLocationManager.on('locationChange', { priority: geoLocationManager.LocationRequestPriority.ACCURACY, timeInterval: 1, distanceInterval: 0 }, location)
    geoLocationManager.on('locationError', error)
  } catch (_) {
    stopFreshFix(key)
    failed('无法获取新位置，请检查手机定位服务和精确位置权限后重试。')
  }
}
