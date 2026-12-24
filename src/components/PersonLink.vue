<script setup lang="ts">
import { computed, ref, watch, onMounted, onBeforeUnmount, onDeactivated } from 'vue'
import { getActivePinia } from 'pinia'
import { useAuthStore } from '@/stores/auth'
import { candidates, confirmPerson, type Candidate } from '@/api/core/person-link'
import type { StoreContact } from '@/api/core/crm-contacts'
import { createIdempotencyKey } from '@/utils/id'
const props = defineProps<{ storeId: string; view: string; contacts: StoreContact[] }>()
const emit = defineEmits<{ saved: [] }>()
const auth = getActivePinia() ? useAuthStore() : null
const actor = computed(() => [auth?.tenantId, auth?.userId].join("/"))
const allowed = computed(() => ['crm:match:person-confirm', 'crm:store:wecom-identity', 'crm:store:wecom-status',
  props.view === 'MINE' ? 'crm:store:visit-write' : 'crm:store:manage',
  props.view === 'MINE' ? 'crm:pool:private-read' : props.view === 'TEAM' ? 'crm:pool:team-read' : 'crm:store:library-read',
].every(code => auth?.permissions.includes(code)))
const open = ref(false), busy = ref(false), error = ref(''), source = ref('VISITS'), next = ref('')
const options = ref<Candidate[]>([]), chosen = ref<Candidate>()
const active = computed(() => props.contacts.filter(c => c.status === 'ACTIVE'))
const person = ref(''), name = ref(''), role = ref(''), reason = ref(''), checked = ref(false)
const current = computed(() => active.value.find(c => c.id === chosen.value?.currentContact))
const existing = computed(() => active.value.find(c => c.id === person.value))
let epoch = 0, until = 0, timer: ReturnType<typeof setTimeout> | undefined
let fingerprint = '', requestId = ''
function reset() {
  ++epoch
  clearTimeout(timer)
  options.value = []
  chosen.value = undefined
  until = 0
  checked.value = busy.value = false
  fingerprint = requestId = next.value = error.value = name.value = role.value = reason.value = person.value = ''
}
function close() { reset(); open.value = false }
function online() { return allowed.value && !document.hidden && navigator.onLine }
function visibility() { if (!online()) close() }
watch([actor, allowed, () => props.storeId, () => props.view, () => props.contacts], close, { flush: 'sync' })
watch([person, role, reason, name], () => { checked.value = false })
onMounted(() => {
  window.addEventListener('offline', close)
  document.addEventListener('visibilitychange', visibility)
})
onBeforeUnmount(() => {
  close()
  window.removeEventListener('offline', close)
  document.removeEventListener('visibilitychange', visibility)
})
onDeactivated(close)
async function load(tab: string, cursor = '') {
  reset()
  open.value = true
  source.value = tab
  if (!online()) { error.value = '请联网后重新加载'; return }
  const request = epoch, sent = Date.now()
  busy.value = true
  try {
    const data = await candidates(props.storeId, props.view, tab, cursor)
    if (request !== epoch || !online()) return
    until = sent + Math.min(25000, data.until - data.serverTime)
    if (!Number.isFinite(until) || until <= Date.now()) throw new Error()
    options.value = data.items
    next.value = data.next || ''
    timer = setTimeout(() => {
      if (request !== epoch) return
      reset()
      error.value = '候选已过期，请刷新核实'
    }, until - Date.now())
  } catch {
    if (request === epoch) error.value = '无法读取候选，请核对权限并刷新'
  } finally {
    if (request === epoch) busy.value = false
  }
}
function choose(row: Candidate) {
  if (!online() || Date.now() >= until) return
  chosen.value = row
  checked.value = false
  name.value = role.value = reason.value = person.value = error.value = ''
}
async function save() {
  const row = chosen.value
  const target = existing.value
  if (busy.value || !row || !checked.value || !online() || Date.now() >= until) return
  const text = current.value?.role || target?.role || role.value.trim()
  if (!text || !reason.value.trim() || (!row.linked && !target && !name.value.trim())) {
    error.value = '请补全姓名、角色和确认依据'
    return
  }
  const body = { storeId: props.storeId, view: props.view, identity: row.identity, selection: row.selection,
    version: row.version, contactId: target?.id ?? null, personRevision: target?.personRevision ?? null,
    relationRevision: target?.revision ?? null, name: target || row.linked ? '' : name.value.trim(), role: text, reason: reason.value.trim() }
  const value = JSON.stringify(body)
  if (value !== fingerprint) { requestId = createIdempotencyKey('link'); fingerprint = value }
  const request = epoch
  busy.value = true
  error.value = ''
  try {
    await confirmPerson({ ...body, requestId })
    if (request !== epoch || !online()) return
    close()
    emit('saved')
  } catch {
    if (request === epoch) error.value = '未收到确认，请重试或刷新核对最新关系'
  } finally {
    if (request === epoch) busy.value = false
  }
}
</script>

<template>
  <section v-if="allowed" class="person-link">
    <button v-if="!open" type="button" @click="load('VISITS')">确认企微联系人</button>
    <template v-else>
      <div class="actions">
        <button type="button" :aria-pressed="source === 'VISITS'" :disabled="busy" @click="load('VISITS')">拜访选择</button>
        <button type="button" :aria-pressed="source === 'FRIENDS'" :disabled="busy" @click="load('FRIENDS')">我的企微好友</button>
        <button type="button" :disabled="busy" @click="load(source)">刷新</button>
        <button type="button" :disabled="busy" @click="close">关闭</button>
      </div>
      <p v-if="error" role="alert">{{ error }}</p>
      <p v-if="busy">正在核验…</p>
      <template v-if="!chosen">
        <p v-if="!error && !busy && !options.length">当前页没有可确认的客户</p>
        <button v-for="o in options" :key="o.version" type="button" class="choice" @click="choose(o)">
          {{ o.nickname }} · {{ o.source === 'SCANS' ? '现场扫码' : '企微好友' }} · {{ new Date(o.added).toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai' }) }} 添加
          <span v-if="o.visit"> · 访次 {{ o.visit }}</span>
        </button>
        <button v-if="next" type="button" @click="load(source, next)">下一页</button>
      </template>
      <fieldset v-else :disabled="busy">
        <strong>{{ chosen.nickname }}</strong>
        <p v-if="chosen.linked">{{ current ? '沿用本店联系人 ' + current.name : '沿用已确认的本人档案，仅补本店任职' }}</p>
        <template v-else>
          <label>本店联系人<select v-model="person">
            <option value="">新建联系人</option>
            <option v-for="p in active" :key="p.id" :value="p.id">{{ p.name }} · {{ p.role }}</option>
          </select></label>
          <label v-if="!existing">姓名或称呼<input v-model="name" maxlength="100" placeholder="请填写已核实的称呼" /></label>
        </template>
        <label v-if="!existing && !current">本店角色<input v-model="role" maxlength="50" placeholder="如店长、采购" /></label>
        <label>确认依据<input v-model="reason" maxlength="500" placeholder="如本人当面确认负责该店" /></label>
        <label><input v-model="checked" type="checkbox" /> 已核实是同一人且在本店任职</label>
        <div class="actions">
          <button type="button" @click="chosen = undefined">重选</button>
          <button type="button" class="primary" :disabled="!checked" @click="save">确认关联</button>
        </div>
      </fieldset>
    </template>
  </section>
</template>

<style scoped>
.person-link { --accent: #c64c0b; margin: 8px 0; font-size: 14px; line-height: 1.6; }
.actions { display: flex; gap: 8px; flex-wrap: wrap; }
button, select, input:not([type=checkbox]) { font: inherit; color: inherit; background: white; border: 1px solid #d8dfe7; padding: 6px 10px; border-radius: 6px; }
button { cursor: pointer; color: var(--accent); min-height: 36px; }
button:disabled { opacity: .55; cursor: default; }
.primary, button[aria-pressed=true] { background: var(--accent); color: white; border-color: var(--accent); }
.choice { display: block; width: 100%; text-align: left; margin-top: 6px; overflow-wrap: anywhere; }
fieldset { border: 0; padding: 10px 0; min-width: 0; }
label { display: block; margin: 9px 0; }
select, input:not([type=checkbox]) { display: block; width: 100%; max-width: 480px; box-sizing: border-box; }
[role=alert] { color: #a83424; }
</style>
