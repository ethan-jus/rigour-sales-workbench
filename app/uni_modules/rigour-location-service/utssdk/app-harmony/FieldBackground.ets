import { geoLocationManager } from '@kit.LocationKit'
import { backgroundTaskManager } from '@kit.BackgroundTasksKit'
import { abilityAccessCtrl, wantAgent } from '@kit.AbilityKit'
import { getAbilityContext } from '@dcloudio/uni-app-x-runtime'

export function authorizationScope(): string {
  const token = getAbilityContext().applicationInfo.accessTokenId
  const manager = abilityAccessCtrl.createAtManager()
  if (manager.checkAccessTokenSync(token, 'ohos.permission.LOCATION_IN_BACKGROUND') === abilityAccessCtrl.GrantStatus.PERMISSION_GRANTED) return 'always'
  if (manager.checkAccessTokenSync(token, 'ohos.permission.LOCATION') === abilityAccessCtrl.GrantStatus.PERMISSION_GRANTED ||
      manager.checkAccessTokenSync(token, 'ohos.permission.APPROXIMATELY_LOCATION') === abilityAccessCtrl.GrantStatus.PERMISSION_GRANTED) return 'foreground'
  return 'none'
}

// HarmonyOS 5 shares a continuous task between the active modes of one UIAbility.
let modes: string[] = []
let pending: Promise<void> = Promise.resolve()
async function update(mode: string, enable: boolean): Promise<void> {
  if (modes.includes(mode) === enable) return
  const next = enable ? modes.concat(mode) : modes.filter(item => item !== mode)
  const ctx = getAbilityContext()
  if (next.length === 0) {
    await backgroundTaskManager.stopBackgroundRunning(ctx)
  } else if (modes.length > 0) {
    await backgroundTaskManager.updateBackgroundRunning(ctx, next)
  } else {
    const agent = await wantAgent.getWantAgent({
      wants: [{ bundleName: ctx.abilityInfo.bundleName, abilityName: ctx.abilityInfo.name }],
      operationType: wantAgent.OperationType.START_ABILITY,
      requestCode: 0, wantAgentFlags: [wantAgent.WantAgentFlags.UPDATE_PRESENT_FLAG]
    })
    await backgroundTaskManager.startBackgroundRunning(ctx, next, agent)
  }
  modes = next
}
export function setFieldMode(mode: string, enable: boolean): Promise<void> {
  const result = pending.then(() => update(mode, enable))
  pending = result.catch(() => {})
  return result
}

let locationListener: ((location: geoLocationManager.Location) => void) | null = null
let errorListener: ((error: geoLocationManager.LocationError) => void) | null = null

export function stopFixes(): void {
  if (locationListener !== null) {
    try { geoLocationManager.off('locationChange', locationListener) } catch (_) {}
    locationListener = null
  }
  if (errorListener !== null) {
    try { geoLocationManager.off('locationError', errorListener) } catch (_) {}
    errorListener = null
  }
}

export function startFixes(point: (lng: number, lat: number, accuracy: number, time: number, speed: number, speedAccuracy: number) => void,
    failed: (message: string) => void): void {
  stopFixes()
  const location = (fix: geoLocationManager.Location): void => {
    if (fix.isFromMock === true) return
    point(fix.longitude, fix.latitude, fix.accuracy, fix.timeStamp, fix.speed, fix.speedAccuracy ?? -1)
  }
  const error = (reason: geoLocationManager.LocationError): void => {
    if (reason === geoLocationManager.LocationError.LOCATING_FAILED_LOCATION_PERMISSION_DENIED ||
        reason === geoLocationManager.LocationError.LOCATING_FAILED_BACKGROUND_PERMISSION_DENIED) {
      failed('系统未授权外勤定位')
    } else if (reason === geoLocationManager.LocationError.LOCATING_FAILED_LOCATION_SWITCH_OFF) {
      failed('手机定位服务已关闭')
    }
    // A temporary fix or network failure can recover on this subscription while offline.
  }
  geoLocationManager.on('locationChange', { priority: geoLocationManager.LocationRequestPriority.ACCURACY, timeInterval: 1, distanceInterval: 0 }, location)
  locationListener = location
  try {
    geoLocationManager.on('locationError', error)
    errorListener = error
  } catch (_) {
    stopFixes()
    throw new Error('无法订阅系统定位状态')
  }
}
