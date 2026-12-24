<script setup lang="ts">
import { computed, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from 'vue'
import { getActivePinia } from 'pinia'
import { useAuthStore } from '@/stores/auth'
import { reviewApi, type Action, type Card, type Decision, type ReviewPage } from '@/api/core/review-cases'
import { type StoreContact } from '@/api/core/crm-contacts'
import { crmCustomersApi } from '@/api/core/crm-customers'
import { createIdempotencyKey } from '@/utils/id'
const props = defineProps<{ view: 'MINE'; storeId: string; contacts: StoreContact[] }>()
const emit = defineEmits<{ saved: [] }>()
const auth = getActivePinia() ? useAuthStore() : null
const actor = computed(() => [auth?.tenantId,auth?.userId].join('/'))
const has = (code: string) => !!auth?.permissions.includes(code)
const allowed = computed(() => ['crm:match:case-read','crm:match:person-confirm','crm:store:wecom-identity',
  'crm:store:wecom-status','crm:store:visit-write','crm:pool:private-read'].every(has))
const writable = computed(() => has('crm:match:case-decide'))
const open = ref(false), busy = ref(false), error = ref(''), message = ref('')
const data = ref<ReviewPage>(), page = ref(1), state = ref('ACTIVE')
const group = ref<Card[]>([])
const action = ref<Action>('CONFIRM'), reason = ref(''), role = ref(''), name = ref(''), checked = ref(false)
const people = ref<StoreContact[]>([]), person = ref(''), keyword = ref('')
const targets = ref<string[]>([]), shops = ref<{id:string; name:string; address:string}[]>([])
const row = computed(() => group.value[0])
const existing = computed(() => people.value.find(p => p.id === person.value))
const labels: Record<string,string> = { VISIT:'拜访时选择了企微好友，需核对本店任职', RECHECK:'门店已重新选择，请复核',
  IDENTITY_CONFLICT:'身份冲突，需运营补证', OPEN:'待处理', HELD:'待核实', OPERATIONS:'运营介入', EXCLUDED:'已排除',
  CONFIRMED:'已确认', REPLACED:'已换店或拆分', PENDING:'待核', ACTIVE:'在办', ALL:'全部',
  CONFIRM:'确认关联', NOT_PERSON:'不是此人', DEFER:'待核实', CHANGE_STORE:'换店', SPLIT:'涉及多店', ESCALATE:'转交负责人', CLAIM:'认领核实卡',
  PHONE_ONLY:'仅电话命中', BRANCH:'分店不明', UNMATCHED:'无可靠候选', AMBIGUOUS:'多个候选' }
const actions = computed<Action[]>(() => {
  const list:Action[] = ['CHANGE_STORE','SPLIT','NOT_PERSON','DEFER','ESCALATE']
  if (row.value?.reason !== 'IDENTITY_CONFLICT') list.unshift('CONFIRM')
  return list
})
const period = (ms: number) => ms && Number.isFinite(new Date(ms).valueOf())
  ? new Intl.DateTimeFormat('zh-CN',{ timeZone:'Asia/Shanghai', year:'numeric', month:'2-digit', day:'2-digit' }).format(ms) : '长期'
let epoch = 0, until = 0, timer: ReturnType<typeof setTimeout> | undefined
let fingerprint = '', requestId = ''
function clearForm() {
  group.value = []; checked.value = false
  reason.value = role.value = name.value = person.value = keyword.value = ''
  targets.value = []; shops.value = []; people.value = []
  fingerprint = requestId = ''
}
function clear() {
  ++epoch; clearTimeout(timer); clearForm(); busy.value = false
  data.value = undefined; error.value = message.value = ''; until = 0
}
function close() { clear(); open.value = false; page.value = 1; state.value = 'ACTIVE' }
const online = () => allowed.value && navigator.onLine && !document.hidden
function visibility() { if (!online()) close() }
watch([allowed,actor,writable,() => props.view,() => props.storeId,() => props.contacts], close, { flush:'sync' })
watch(action, () => { targets.value = []; shops.value = []; keyword.value = '' }, { flush:'sync' })
watch([action,person,reason,name,role,targets], () => { checked.value = false }, { deep:true,flush:'sync' })
onMounted(() => { window.addEventListener('offline',close); document.addEventListener('visibilitychange',visibility) })
onBeforeUnmount(() => { close(); window.removeEventListener('offline',close); document.removeEventListener('visibilitychange',visibility) })
onDeactivated(close)
function query():Record<string,string> {
  return { view:props.view, state:state.value, storeId:props.storeId }
}
async function load(n = 1) {
  clear(); open.value = true; page.value = n
  if (!online()) { error.value = '请联网后重新加载'; return }
  const token = epoch, start = Date.now()
  busy.value = true
  try {
    const result = await reviewApi.list({...query(),page:String(n),size:'20'})
    if (token !== epoch || !online()) return
    until = start + Math.min(25000,result.until-result.serverTime)
    if (!Number.isFinite(until) || until <= Date.now() || !Array.isArray(result.items) ||
      (props.storeId && result.items.some(r => r.storeId !== props.storeId))) throw new Error()
    data.value = result
    timer = setTimeout(() => { if (token === epoch) { clear(); error.value = '授权已到期，请刷新核实卡' } },until-Date.now())
  } catch { if (token === epoch) error.value = '无法读取核实卡，请检查权限后刷新' }
  finally { if (token === epoch) busy.value = false }
}
function edit(item: Card) {
  if (busy.value || !writable.value || !online() || Date.now() >= until) return
  clearForm(); error.value = message.value = ''
  group.value = [item]; action.value = actions.value[0]!
  if (!item.linked) people.value = props.contacts.filter(p => p.status === 'ACTIVE')
}
async function search() {
  if (!keyword.value.trim() || busy.value || !online()) return
  const token = epoch
  busy.value = true
  try {
    const results = (await crmCustomersApi.list({keyword:keyword.value.trim()})).data.items
    if (token === epoch) {
      const kept = shops.value.filter(s => targets.value.includes(s.id))
      shops.value = kept.concat(results.filter(s => s.id !== row.value?.storeId && !targets.value.includes(s.id))
        .map(s=>({id:s.id,name:s.name,address:s.address})))
    }
  } catch { if (token === epoch) error.value = '无法搜索门店' }
  finally { if (token === epoch) busy.value = false }
}
function payload(): Decision {
  const act = action.value
  const found = existing.value
  const r = row.value!
  const text = found?.role || r.role || role.value.trim()
  const shops = act === 'SPLIT' || act === 'CHANGE_STORE' ? targets.value : []
  if (!reason.value.trim() || (act === 'CHANGE_STORE' && (shops.length !== 1 || shops.includes(r.storeId))) ||
    (act === 'SPLIT' && (shops.length < 2 || shops.length > 10)) ||
    (act === 'CONFIRM' && (!text || (!r.linked && !found && !name.value.trim())))) throw new Error('missing')
  const items = group.value.map(c=>({ id:c.id,version:c.version,action:act,targets:shops,
    ...(act === 'CONFIRM' ? {role:text,name:found || c.linked ? '' : name.value.trim(),contactId:found?.id,
      personRevision:found?.personRevision,relationRevision:found?.revision}:{} ) }))
  const body = { view:props.view,reason:reason.value.trim(),items }
  const key = JSON.stringify(body)
  if (key !== fingerprint) { requestId = createIdempotencyKey('case'); fingerprint = key }
  return { ...body,requestId }
}
async function submit() {
  if (busy.value || !online() || !writable.value || !row.value || Date.now()>=until) return
  if (!checked.value) return
  const token = epoch
  busy.value = true; error.value = ''
  try {
    const body = payload()
    await reviewApi.decide(body)
    if (token !== epoch || !online()) return
    emit('saved')
    await load()
    if (open.value) message.value = '核实结果已保存'
  } catch (e) {
    if (token === epoch) error.value = e instanceof Error && e.message === 'missing' ? '请补全核实依据、联系人或目标门店' : '未收到有效回执，可原样重试或刷新核对最新分派'
  } finally { if (token === epoch) busy.value = false }
}

</script>

<template>
  <div v-if="allowed" class="review-cards">
    <div class="rc-actions">
      <button type="button" :disabled="busy" @click="load()">{{ open ? '刷新核实卡' : '例外核实卡' }}</button>
      <button v-if="open" type="button" @click="close">收起</button>
      <select v-if="open" v-model="state" aria-label="核实进度" :disabled="busy" @change="load()">
        <option v-for="k in ['ACTIVE','ALL','PENDING','CONFIRMED','EXCLUDED','OPERATIONS']" :key="k" :value="k">{{ labels[k] }}</option>
      </select>

    </div>
    <template v-if="open">
      <p v-if="error" class="rc-error" role="alert">{{ error }}</p>
      <p v-if="message" role="status">{{ message }}</p>
      <p v-if="busy">正在核对…</p>
      <template v-if="data && !row">
        <p>{{ data.total }} 组 · 已派 {{ data.metrics.delivered }} · 已处理 {{ data.metrics.completed }}<span v-if="data.metrics.medianMs != null"> · 耗时中位数 {{ Math.round(data.metrics.medianMs/1000) }} 秒</span></p>
        <p v-if="!data.total">当前范围暂无核实卡</p>
        <article v-for="c in data.items" :key="c.id">
          <div class="rc-actions">
            <strong>{{ c.name }}</strong><span>{{ labels[c.state] }}</span>
            <button v-if="writable && ['OPEN','HELD'].includes(c.state)" type="button" class="rc-edit" :disabled="busy" @click="edit(c)">核实</button>
          </div>
          <p>{{ c.address || '暂无候选地址' }} · {{ c.contact }}</p>
          <p>{{ labels[c.reason] || '匹配证据不足，需运营补证' }} · {{ c.orders }} 单 · {{ period(c.fromMs) }} 至 {{ c.untilMs ? period(c.untilMs) : '今' }}</p>
        </article>
        <div v-if="data.total > 20" class="rc-actions">
          <button type="button" :disabled="page === 1 || busy" @click="load(page-1)">上一页</button>
          <span>{{ page }} / {{ Math.ceil(data.total/20) }}</span>
          <button type="button" :disabled="page*20 >= data.total || busy" @click="load(page+1)">下一页</button>
        </div>
      </template>
      <fieldset v-if="row" :disabled="busy">
        <legend>{{ row.name + ' · ' + row.contact }}</legend>
        <label>处理方式<select v-model="action"><option v-for="k in actions" :key="k" :value="k">{{ labels[k] }}</option></select></label>
        <template v-if="action === 'CONFIRM'">
          <label v-if="!row.linked">本店联系人<select v-model="person"><option value="">无电话新建</option><option v-for="p in people" :key="p.id" :value="p.id">{{ p.name }} · {{ p.role }}</option></select></label>
          <input v-if="!row.linked && !existing" v-model="name" maxlength="100" placeholder="姓名或称呼"/>
          <span v-if="row.role || existing">保留本店原角色 · {{ existing?.role || row.role }}</span>
          <input v-else v-model="role" maxlength="50" placeholder="本店角色"/>
        </template>
        <template v-if="action === 'SPLIT' || action === 'CHANGE_STORE'">
          <div class="rc-actions"><input v-model="keyword" placeholder="搜索授权门店"/><button type="button" @click="search">查找</button></div>
          <label v-if="action === 'SPLIT'"><input v-model="targets" type="checkbox" :value="row.storeId"/>保留本店</label>
          <label v-for="s in shops" :key="s.id"><input v-model="targets" type="checkbox" :value="s.id"/>{{ s.name }} · {{ s.address }}</label>
          <p>已选 {{ targets.length }} 家。换店选 1 家，拆分选 2 至 10 家。只重算候选，不直接关联。</p>
        </template>
        <input v-model="reason" maxlength="500" placeholder="填写核实依据"/>
        <label><input v-model="checked" type="checkbox"/>我已核对门店、人员和处理结果</label>
        <div class="rc-actions">
          <button type="button" class="rc-submit" :disabled="!checked" @click="submit">确认提交</button>
          <button type="button" @click="clearForm">返回</button>
        </div>
      </fieldset>
    </template>
  </div>
</template>
<style scoped>
.review-cards { --rc-accent: #bd4d16; font-size: 14px; line-height: 1.5; margin-block: 8px; overflow-wrap: anywhere; }
.rc-actions, label { display:flex; align-items:center; flex-wrap:wrap; gap:8px; }
article { padding:12px 0; border-bottom:1px solid var(--el-border-color,#e6e8ec); }
strong { flex:1; min-width:96px; }
p { margin:6px 0; font-size:13px; color:var(--el-text-color-secondary,#606877); }
button,input,select { font:inherit; max-width:100%; box-sizing:border-box; padding:7px 9px; background:var(--el-bg-color,#fff); color:inherit; border:1px solid var(--el-border-color,#d9dde4); border-radius:6px; }
button { cursor:pointer; color:var(--rc-accent); }
button:disabled { opacity:.55; cursor:default; }
.rc-submit { background:var(--rc-accent); color:white; }
fieldset { display:grid; gap:10px; min-width:0; border:1px solid var(--el-border-color,#ddd); padding:12px; margin:10px 0; border-radius:8px; }
.rc-error { color:var(--el-color-danger,#b52b24); }
</style>
