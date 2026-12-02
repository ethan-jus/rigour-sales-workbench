import { relationalStore } from '@kit.ArkData'
import { cryptoFramework } from '@kit.CryptoArchitectureKit'
import { util } from '@kit.ArkTS'
import { getAbilityContext } from '@dcloudio/uni-app-x-runtime'

let opening: Promise<relationalStore.RdbStore> | null = null
async function openStore(): Promise<relationalStore.RdbStore> {
  const store = await relationalStore.getRdbStore(getAbilityContext(), {
    name: 'workbench_protected.db', securityLevel: relationalStore.SecurityLevel.S3, encrypt: true
  })
  await store.executeSql('CREATE TABLE IF NOT EXISTS payloads (scope TEXT PRIMARY KEY, value TEXT NOT NULL)')
  return store
}
function database(): Promise<relationalStore.RdbStore> {
  if (opening == null) opening = openStore().catch((error: Error) => { opening = null; throw error })
  return opening!
}
export async function readPayload(scope: string): Promise<string | null> {
  const db = await database()
  const result = await db.querySql('SELECT value FROM payloads WHERE scope = ?', [scope])
  try { return result.goToFirstRow() ? result.getString(0) : null }
  finally { result.close() }
}
export async function writePayload(scope: string, value: string): Promise<void> {
  const db = await database()
  await db.executeSql('INSERT OR REPLACE INTO payloads(scope,value) VALUES (?,?)', [scope, value])
}
export async function clearPayload(scope: string): Promise<void> {
  const db = await database()
  await db.executeSql('DELETE FROM payloads WHERE scope = ?', [scope])
}
function base64url(bytes: Uint8Array): string {
  return new util.Base64Helper().encodeToStringSync(bytes, util.Type.BASIC_URL_SAFE).replace(/=+$/, '')
}
export function randomToken(): string {
  return base64url(cryptoFramework.createRandom().generateRandomSync(32).data)
}
export function challenge(verifier: string): string {
  const md = cryptoFramework.createMd('SHA256')
  md.updateSync({ data: new util.TextEncoder().encodeInto(verifier) })
  return base64url(md.digestSync().data)
}
