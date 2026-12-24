<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { getActivePinia } from 'pinia';
import { apiClient } from '@/api/core/client';
import { useAuthStore } from '@/stores/auth';

interface Lease { serverTime: number; until: number }
interface Display extends Lease {
  scene: string; status: string; expiresAt: number; image?: string; employeeName: string; storeName: string;
}
interface Choice {
  identity: string | null; candidate: string | null; nickname: string; time: number; version: string | null;
}
interface Page extends Lease { rows: Choice[]; next?: string }
const props = defineProps<{ capture: string }>();
const auth = getActivePinia() ? useAuthStore() : null;
const has = (p: string) => !!auth?.permissions?.includes(p);
const show = computed(() => has('sales:wecom-scene:show'));
const read = computed(() => has('sales:wecom-scene:candidates') && has('crm:store:wecom-identity'));
const confirm = computed(() => has('sales:wecom-scene:confirm'));
const online = ref(navigator.onLine);
const display = ref<Display>();
const rows = ref<Choice[]>([]);
const next = ref('');
const source = ref('SCANS');
const message = ref('');
const busy = ref(false);
const seconds = ref(0);
const path = () => '/sales/visits/' + encodeURIComponent(props.capture) + '/wecom-scene';
const hints: Record<string, string> = {
  EMPTY: '本次暂无有效码', EXPIRED: '本次企微码已到期', CREATING: '正在创建，稍后点刷新',
  RATE_LIMIT: '申请频繁，请稍后重试', QUOTA: '当前应用额度已满', UNKNOWN: '创建结果待核查，请勿重复申请',
};
let generation = 0;
let timer = 0;
let until = 0;
function requestId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  return Array.from(bytes, (b, i) => ([4, 6, 8, 10].includes(i) ? '-' : '') + b.toString(16).padStart(2, '0')).join('');
}
function clear() {
  generation++;
  window.clearTimeout(timer);
  until = 0;
  online.value = navigator.onLine;
  display.value = undefined;
  rows.value = [];
  next.value = message.value = '';
  busy.value = false;
}
function lease(data: Lease, start: number) {
  const ttl = data.until - data.serverTime;
  if (!(ttl > 0 && ttl <= 25000 && start + ttl > Date.now())) throw new Error('授权已过期');
  return start + ttl;
}
function valid(id: number) {
  return id === generation && !document.hidden && navigator.onLine;
}
function tick(id: number, expires: number) {
  if (!valid(id)) return;
  const now = Date.now();
  if (now >= expires) {
    clear();
    message.value = '已到期，请刷新';
    return;
  }
  if (now >= until) {
    void present(false);
    return;
  }
  seconds.value = Math.ceil((expires - now) / 1000);
  timer = window.setTimeout(() => tick(id, expires), Math.min(1000, until - now, expires - now));
}
async function run(work: (id: number) => Promise<void>) {
  if (busy.value || !valid(generation)) return;
  clear();
  busy.value = true;
  const id = generation;
  try {
    await work(id);
  } catch {
    if (valid(id)) {
      clear();
      message.value = '操作未确认，请刷新或用企微主动扫码';
    }
  } finally {
    if (id === generation) busy.value = false;
  }
}
function present(create: boolean) {
  if (!show.value) return;
  return run(async id => {
    const sent = Date.now();
    const { data } = await (create ? apiClient.post<Display>(path(), { requestId: requestId() }) : apiClient.get<Display>(path()));
    if (!valid(id)) return;
    lease(data, sent);
    if (data.status !== 'ACTIVE' || !data.scene) {
      message.value = hints[data.status] || '企微权限或服务暂不可用';
      return;
    }
    const start = Date.now();
    const { data: result } = await apiClient.get<Display>(path() + '/image', { scene: data.scene });
    if (!valid(id) || !show.value) return;
    if (result.scene !== data.scene || result.status !== 'ACTIVE' || !/^data:image\/(png|jpeg);base64,/.test(result.image || '')) {
      message.value = '暂时无法显示，请用企微主动扫码';
      return;
    }
    until = lease(result, start);
    display.value = result;
    tick(id, start + result.expiresAt - result.serverTime);
  });
}
function list(kind: string, cursor = '') {
  if (!read.value) return;
  return run(async id => {
    const start = Date.now();
    const { data } = await apiClient.get<Page>(path() + '/candidates', cursor ? { source: kind, cursor } : { source: kind });
    if (!valid(id) || !read.value) return;
    until = lease(data, start);
    source.value = kind;
    rows.value = data.rows;
    next.value = data.next || '';
    message.value = data.rows.length ? '仅记录本次选择，不会直接关联门店' : '暂无可核实的好友';
    tick(id, until);
  });
}
function choose(row: Choice) {
  if (!confirm.value || !read.value || !row.version || !row.identity || until <= Date.now()) return;
  return run(async id => {
    const { data } = await apiClient.post<{ selectionId: string }>(path() + '/selection', {
      requestId: requestId(), identity: row.identity, candidate: row.candidate, version: row.version,
    });
    if (valid(id)) message.value = data.selectionId ? '已记录本次选择' : '选择未确认，请刷新核实';
  });
}
watch(() => [auth?.tenantId, auth?.userId, auth?.permissions?.join(','), props.capture], clear, { flush: 'sync' });
const events = ['online', 'offline', 'pagehide'];
onMounted(() => {
  events.forEach(name => window.addEventListener(name, clear));
  document.addEventListener('visibilitychange', clear);
});
onBeforeUnmount(() => {
  clear();
  events.forEach(name => window.removeEventListener(name, clear));
  document.removeEventListener('visibilitychange', clear);
});
</script>

<template>
  <section v-if="show || read" class="scene">
    <strong>企微加好友 · 选填</strong>
    <p>也可用企微扫客户码，再从我的好友中选择。跳过不影响拜访。</p>
    <p v-if="!online">离线时无法出示或核实</p>
    <template v-else>
      <div v-if="show" class="actions">
        <button :disabled="busy" @click="present(true)">出示企微码</button>
        <button :disabled="busy" @click="present(false)">刷新</button>
      </div>
      <figure v-if="display && show">
        <figcaption>{{ display.storeName }} · {{ display.employeeName }}</figcaption>
        <img :src="display.image" alt="本人本次拜访企微码" draggable="false" @error="clear" />
        <p>剩余 {{ seconds }} 秒 · 请勿转发</p>
      </figure>
      <div v-if="read" class="actions">
        <button :disabled="busy" @click="list('SCANS')">本次扫码</button>
        <button :disabled="busy" @click="list('FRIENDS')">我的好友</button>
      </div>
      <p role="status">{{ busy ? '正在核实…' : message }}</p>
      <template v-if="read">
        <div v-for="row in rows" :key="row.candidate || row.identity || ''" class="row">
          <div>{{ row.identity ? row.nickname || '企微客户' : '同步中' }}
            <p>{{ source === 'SCANS' ? '扫码' : '添加' }} · {{ new Date(row.time).toLocaleString() }}</p>
          </div>
          <button v-if="confirm && row.version && row.identity" :disabled="busy" @click="choose(row)">确认选择</button>
        </div>
        <button v-if="next" :disabled="busy" @click="list(source, next)">下一页</button>
      </template>
      <button v-if="display || rows.length || busy" @click="clear">收起</button>
    </template>
  </section>
</template>

<style scoped>
.scene { padding: 16px; margin-block: 12px; background: white; border-radius: 14px; font-size: 15px; }
p { font-size: 13px; line-height: 1.55; margin: 6px 0; color: #566778; }
.actions, .row { display: flex; align-items: center; gap: 8px; margin-top: 10px; }
.row { justify-content: space-between; overflow-wrap: anywhere; }
button { border: 0; border-radius: 8px; padding: 10px 12px; color: #156447; background: #ecf7f2; flex-shrink: 0; }
button:disabled { opacity: .5; }
figure { text-align: center; margin: 16px 0; }
img { width: min(100%, 220px); display: block; margin: 8px auto; }
</style>
