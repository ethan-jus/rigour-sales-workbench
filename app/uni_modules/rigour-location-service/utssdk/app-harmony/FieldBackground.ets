import { backgroundTaskManager } from '@kit.BackgroundTasksKit'
import { wantAgent } from '@kit.AbilityKit'
import { getAbilityContext } from '@dcloudio/uni-app-x-runtime'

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
