<script setup lang="ts">
import ReviewCards from './ReviewCards.vue';
import PersonLink from './PersonLink.vue';
import { computed, ref, watch, onBeforeUnmount, onMounted, onDeactivated, onActivated } from 'vue';
import { getActivePinia } from 'pinia';
import { useAuthStore } from '@/stores/auth';
import { salesWecomStates } from '@/api/core/wecom-state';
import { showToast } from 'vant';
import { crmContactsApi, type StoreContact, type ContactMethod } from '@/api/core/crm-contacts';
import { crmCustomersApi, type CrmCustomer } from '@/api/core/crm-customers';
import { createIdempotencyKey } from '@/utils/id';
import { normalizeError } from '@/api/core/error';

import type { ContactRole } from '@/api/core/crm-contacts';

const props = withDefaults(
  defineProps<{ storeId: string; visitId?: string; submitted?: boolean; editable?: boolean }>(),
  { visitId: '', editable: true },
);
const contacts = ref<StoreContact[]>([]);
const auth = getActivePinia() ? useAuthStore() : null;
const wx = ref(new Map<string,string>());
let wxTimer = 0;
let wxGeneration = 0;
let visible = true;
function clearStates() {
  wxGeneration++;
  window.clearTimeout(wxTimer);
  wx.value = new Map();
}
async function refreshStates() {
  clearStates();
  const seq = wxGeneration;
  const keys = contacts.value.filter(c => c.status === 'ACTIVE').map(c => c.id);
  if (!visible || document.hidden || !navigator.onLine || !keys.length || !auth?.permissions.includes('crm:store:wecom-status')) return;
  try {
    const result = await salesWecomStates(props.storeId, keys);
    if (seq !== wxGeneration || !navigator.onLine || result.until <= Date.now()) return;
    wx.value = result.rows;
    wxTimer = window.setTimeout(refreshStates, result.until - Date.now());
  } catch { if (seq === wxGeneration) clearStates(); }
}
watch(() => [auth?.tenantId, auth?.userId, auth?.permissions.join(','), props.storeId], clearStates, { flush: 'sync' });
onMounted(() => {
  window.addEventListener('offline', clearStates);
  window.addEventListener('online', refreshStates);
  document.addEventListener('visibilitychange', refreshStates);
});
onActivated(() => { visible = true; refreshStates(); });
onDeactivated(() => { visible = false; clearStates(); });
onBeforeUnmount(() => {
  visible = false;
  clearStates();
  window.removeEventListener('offline', clearStates);
  window.removeEventListener('online', refreshStates);
  document.removeEventListener('visibilitychange', refreshStates);
});
const selected = ref<string[]>([]);
const savedSelection = ref<string[]>([]);
const snapshots = ref<StoreContact[]>([]);
const loading = ref(false);
const busy = ref(false);
const error = ref('');
const dialog = ref('');
const dialogTitles: Record<string, string> = {
  create: '新增联系人',
  edit: '编辑联系人与门店关系',
  method: '补充联系方式',
  verify: '维护联系方式状态',
  link: '关联已有联系人',
  history: '变更记录',
};
const current = ref<StoreContact | null>(null);
const method = ref<ContactMethod | null>(null);
const name = ref('');
const role = ref('');
const phone = ref('');
const wechat = ref('');
const primary = ref(false);
const status = ref('ACTIVE');
const reason = ref('');
const methodType = ref('PHONE');
const methodValue = ref('');
const verification = ref('PHONE_CALL');
const methodStatus = ref('VERIFIED');
const sourceKeyword = ref('');
const sourceStores = ref<CrmCustomer[]>([]);
const sourceId = ref('');
const sourceContacts = ref<StoreContact[]>([]);
const sourceContact = ref('');
const history = ref<{ id: string; reason: string; occurredAt: string }[]>([]);
const requests = new Map<string, string>();
let generation = 0;
const active = computed(() => contacts.value.filter((c) => c.status === 'ACTIVE'));
const changed = computed(
  () => [...selected.value].sort().join(',') !== [...savedSelection.value].sort().join(','),
);
function key(body: unknown) {
  const value = JSON.stringify(body);
  if (!requests.has(value)) requests.set(value, createIdempotencyKey('contact'));
  return requests.get(value)!;
}
async function load() {
  const version = ++generation;
  loading.value = true;
  error.value = '';
  clearStates();
  contacts.value = [];
  try {
    const [list, reception] = await Promise.all([
      crmContactsApi.list(props.storeId),
      props.visitId ? crmContactsApi.reception(props.storeId, props.visitId) : null,
    ]);
    if (version !== generation) return;
    contacts.value = list.data;
    refreshStates();
    snapshots.value = reception?.data ?? [];
    selected.value = snapshots.value.map((c) => c.id);
    savedSelection.value = [...selected.value];
  } catch (e) {
    if (version === generation) error.value = normalizeError(e).message;
  } finally {
    if (version === generation) loading.value = false;
  }
}
const roleOptions = ref<ContactRole[]>([]);
const selectedNames = ref<string[]>([]);
function contactRoles(person: StoreContact): ContactRole[] {
  return person.roles?.length ? person.roles : [{ name: person.role }];
}
function roleText(person: StoreContact) {
  return contactRoles(person)
    .map((item) => item.name)
    .join(' · ');
}
let roleRequest = 0;
async function loadRoles() {
  const request = ++roleRequest;
  roleOptions.value = [];
  try {
    const data = (await crmContactsApi.roleOptions()).data;
    if (request === roleRequest)
      roleOptions.value = data.items
        .filter((item) => item.enabled !== false && !item.canonicalItemCode)
        .map((item) => ({
          code: 'D_' + item.dictionaryItemCode.toUpperCase(),
          name: item.dictionaryItemName,
        }));
  } catch {
    // Keep historical values editable when the dictionary is unavailable.
  }
}
function changeRoleStatus() {
  const person = current.value;
  if (!person) return;
  // Do not silently restore a former employee's secondary duties.
  selectedNames.value =
    status.value === 'ACTIVE' && person.status === 'LEFT'
      ? []
      : contactRoles(person).map((item) => item.name);
  role.value = '';
}
function selectedRoles() {
  const old = current.value ? contactRoles(current.value) : [];
  if (status.value === 'LEFT') return old;
  const names = [...new Set(selectedNames.value.map((value) => value.trim()).filter(Boolean))];
  return names.map(
    (name) =>
      old.find((item) => item.name === name) ??
      roleOptions.value.find((item) => item.name === name) ?? { name },
  );
}
function open(
  mode: string,
  person: StoreContact | null = null,
  channel: ContactMethod | null = null,
) {
  current.value = person;
  method.value = channel;
  name.value = person?.name ?? '';
  role.value = '';
  selectedNames.value = person ? contactRoles(person).map((item) => item.name) : [];
  if (['create', 'edit', 'link'].includes(mode)) void loadRoles();
  primary.value = person?.primary ?? false;
  status.value = person?.status ?? 'ACTIVE';
  phone.value = '';
  email.value = ''
  wechat.value = '';
  reason.value = '';
  methodValue.value = '';
  methodType.value = 'PHONE';
  methodStatus.value = channel?.type === 'EMAIL' ? (channel.status === 'INVALID' ? 'PENDING' : 'INVALID') : 'VERIFIED';
  verification.value = 'PHONE_CALL';
  sourceId.value = '';
  sourceContact.value = '';
  sourceContacts.value = [];
  sourceStores.value = [];
  history.value = [];
  dialog.value = mode;
}
function toggleRole(value: string) {
  if (busy.value || status.value === 'LEFT') return;
  selectedNames.value = selectedNames.value.includes(value)
    ? selectedNames.value.filter((item) => item !== value)
    : [...selectedNames.value, value];
}
function addRole() {
  const value = role.value.trim();
  if (!props.visitId && value && !selectedNames.value.includes(value)) toggleRole(value);
  role.value = '';
}
const email = ref('')
function emailError(raw: string): string {
  const text = raw.trim()
  if (text.length > 200) return '邮箱不能超过200字符'
  const [local, domain, ...extra] = text.split('@')
  if (!local || local.length > 64 || !domain || extra.length ||
    Array.from(raw).some(c => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127) ||
    !/^[a-zA-Z0-9_+%-]+(?:[.][a-zA-Z0-9_+%-]+)*$/.test(local) ||
    !/^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:[.][a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/.test(domain))
    return '请填写单个有效的英文邮箱，如 name+tag@example.com'
  return ''
}
async function save() {
  if (busy.value) return;
  addRole();
  const roles = selectedRoles();
  if (
    ['create', 'edit', 'link'].includes(dialog.value) &&
    (!roles.length || (dialog.value !== 'link' && !name.value.trim()))
  ) {
    showToast('请填写姓名或称呼与门店角色');
    return;
  }
  if (dialog.value === 'create' && !phone.value.trim() && !email.value.trim()) {
    showToast('请提供电话或邮箱，未留资可直接记录拜访');
    return;
  }
  if (dialog.value === 'verify' && method.value?.type !== 'PHONE' &&
      (method.value?.type !== 'EMAIL' || methodStatus.value === 'VERIFIED')) return
  const emailIssue = dialog.value === 'create' && email.value.trim() ? emailError(email.value)
    : dialog.value === 'method' && methodType.value === 'EMAIL' ? emailError(methodValue.value) : ''
  if (emailIssue) {
    showToast(emailIssue)
    return
  }
  if (dialog.value !== 'create' && !reason.value.trim()) {
    showToast('请填写变更或核验依据');
    return;
  }
  busy.value = true;
  const selection = [...selected.value];
  try {
    const person = current.value;
    if (dialog.value === 'create') {
      const body = {
        name: name.value.trim(),
        role: roles[0].name,
        roles,
        primary: primary.value,
        phone: phone.value.trim(),
        wechatHint: wechat.value.trim(),
          ...(email.value.trim() ? { email: email.value.trim() } : {}),
      };
      await crmContactsApi.create(props.storeId, {
        ...body,
        requestId: key(['create', props.storeId, body]),
      });
    } else if (dialog.value === 'edit' && person) {
      const body = {
        name: name.value.trim(),
        role: roles[0].name,
        roles,
        primary: status.value === 'ACTIVE' && primary.value,
        status: status.value,
        reason: reason.value.trim(),
        revision: person.revision,
        personRevision: person.personRevision,
      };
      await crmContactsApi.update(props.storeId, person.id, {
        ...body,
        requestId: key(['edit', person.id, body]),
      });
    } else if (dialog.value === 'method' && person) {
      const body = {
        type: methodType.value,
        value: methodValue.value.trim(),
        reason: reason.value.trim(),
      };
      await crmContactsApi.addMethod(props.storeId, person.id, {
        ...body,
        requestId: key(['method', person.id, body]),
      });
    } else if (dialog.value === 'verify' && person && method.value) {
      const body = {
        revision: method.value.revision,
        status: methodStatus.value,
        verificationMethod: method.value.type === 'PHONE' && methodStatus.value === 'VERIFIED' ? verification.value : '',
        reason: reason.value.trim(),
      };
      await crmContactsApi.verify(props.storeId, person.id, method.value.id, {
        ...body,
        requestId: key(['verify', method.value.id, body]),
      });
    } else if (dialog.value === 'link') {
      if (!sourceId.value || !sourceContact.value)
        throw new Error('请选择已确认的来源门店及联系人');
      const body = {
        sourceStoreId: sourceId.value,
        contactId: sourceContact.value,
        role: roles[0].name,
        roles,
        primary: primary.value,
        reason: reason.value.trim(),
      };
      await crmContactsApi.link(props.storeId, {
        ...body,
        requestId: key(['link', props.storeId, body]),
      });
    }
    dialog.value = '';
    requests.clear();
    await load();
    if (!props.submitted)
      selected.value = selection.filter((id) => active.value.some((c) => c.id === id));
    showToast('联系人已保存');
  } catch (e) {
    showToast(normalizeError(e).message);
  } finally {
    busy.value = false;
  }
}
async function saveReception() {
  if (!props.visitId || props.submitted) return;
  if (loading.value || error.value) throw new Error(error.value || '联系人仍在加载，请稍后重试');
  const body = { contactIds: [...selected.value].sort() };
  const result = await crmContactsApi.saveReception(props.storeId, props.visitId, {
    ...body,
    requestId: key(['reception', props.visitId, body]),
  });
  snapshots.value = result.data;
  savedSelection.value = [...selected.value];
}
async function searchSource() {
  try {
    sourceStores.value = (
      await crmCustomersApi.list({ keyword: sourceKeyword.value.trim() })
    ).data.items.filter((s) => s.id !== props.storeId);
  } catch (e) {
    showToast(normalizeError(e).message);
  }
}
async function selectSource(id: string) {
  sourceId.value = id;
  sourceContact.value = '';
  sourceContacts.value = [];
  try {
    const result = await crmContactsApi.list(id);
    if (sourceId.value === id)
      sourceContacts.value = result.data.filter((c) => c.status === 'ACTIVE');
  } catch (e) {
    showToast(normalizeError(e).message);
  }
}
async function showHistory(person: StoreContact) {
  open('history', person);
  try {
    history.value = (await crmContactsApi.changes(props.storeId, person.id)).data;
  } catch (e) {
    showToast(normalizeError(e).message);
  }
}
watch(
  () => [props.storeId, props.visitId],
  () => {
    dialog.value = '';
    current.value = null;
    requests.clear();
    snapshots.value = [];
    load();
  },
  { immediate: true },
);
defineExpose({ saveReception, changed });
</script>

<template>
  <section class="contacts">
    <div class="contacts-heading">
      <h3>{{ visitId ? '本次接待联系人' : '门店联系人' }}</h3>
      <van-button v-if="editable" size="small" @click="open('create')">新增联系人</van-button>
    </div>
    <ReviewCards v-if="editable && !visitId && !submitted" :store-id="storeId" view="MINE" :contacts="contacts" @saved="load" />
    <PersonLink v-if="editable && !submitted" :store-id="storeId" view="MINE" :contacts="contacts" @saved="load" />
    <p v-if="visitId" class="contacts-help">可多选；未取得联系方式时，在拜访纪要记录即可。</p>
    <van-loading v-if="loading">正在加载联系人</van-loading>
    <div v-else-if="error" role="alert">
      <p>{{ error }}</p>
      <van-button size="small" @click="load">重新加载</van-button>
    </div>
    <template v-else>
      <p v-if="!contacts.length" class="contacts-help">暂无联系人</p>
      <p v-if="submitted && visitId" class="contacts-help">
        本次接待：{{
          snapshots.map((c) => `${c.name}（${roleText(c)}）`).join('、') || '未关联联系人'
        }}
      </p>
      <van-checkbox-group v-if="visitId && !submitted" v-model="selected">
        <van-checkbox
          v-for="person in active"
          :key="person.id"
          :name="person.id"
          class="contact-select"
          >{{ person.name }} · {{ roleText(person) }}</van-checkbox
        >
      </van-checkbox-group>
      <article v-for="person in contacts" :key="person.id" class="contact-row">
        <strong>{{ person.name }}</strong
        ><van-tag v-for="item in contactRoles(person)" :key="item.name" plain>{{
          item.name
        }}</van-tag>
        <van-tag v-if="person.primary" plain type="primary">主要联系人</van-tag
        ><van-tag v-if="person.status === 'LEFT'" plain>已离职 / 关系失效</van-tag>
        <div v-for="channel in person.methods" :key="channel.id" class="contact-method">
          <span
            >{{ channel.type === 'PHONE' ? '电话' : channel.type === 'EMAIL' ? '邮箱' : channel.type === 'WECHAT_HINT' ? '微信线索' : '其他联系方式' }} {{ channel.value
            }}<small>{{
              channel.type === 'PHONE' && channel.status === 'VERIFIED'
                ? '已核验'
                : channel.status === 'INVALID'
                  ? '已失效'
                  : channel.type === 'PHONE'
                    ? '待核实'
                    : channel.type === 'EMAIL' ? '待核实' : channel.type === 'WECHAT_HINT' ? '未确认建联' : '只读'
            }}</small></span
          >
          <van-button v-if="editable && person.status === 'ACTIVE' && channel.type === 'EMAIL'"
            size="small" @click="open('verify', person, channel)">{{ channel.status === 'INVALID' ? '恢复待核实' : '标记失效' }}</van-button>
          <van-button
            v-if="editable && person.status === 'ACTIVE' && channel.type === 'PHONE'"
            size="small"
            @click="open('verify', person, channel)"
            >核验</van-button
          >
        </div>
        <p v-if="person.status === 'ACTIVE'" class="contacts-help">
          企微 · {{ wx.get(person.id) ?? '状态待更新' }}
        </p>
        <div class="contact-actions">
          <van-button v-if="editable" size="small" @click="open('edit', person)"
            >编辑关系</van-button
          ><van-button
            v-if="editable && person.status === 'ACTIVE'"
            size="small"
            @click="open('method', person)"
            >补联系方式</van-button
          ><van-button size="small" @click="showHistory(person)">变更记录</van-button>
        </div>
      </article>
      <van-button v-if="editable" block plain @click="open('link')"
        >关联其他本人门店的联系人</van-button
      >
    </template>
    <van-popup
      :show="!!dialog"
      position="bottom"
      round
      :close-on-click-overlay="!busy"
      @update:show="
        (v) => {
          if (!v) dialog = '';
        }
      "
    >
      <div class="contact-editor">
        <h3>{{ dialogTitles[dialog] }}</h3>
        <template v-if="dialog === 'link'">
          <van-search
            v-model="sourceKeyword"
            show-action
            placeholder="搜索本人其他门店"
            @search="searchSource"
            ><template #action><button @click="searchSource">查询</button></template></van-search
          >
          <van-radio-group :model-value="sourceId" @update:model-value="selectSource"
            ><van-radio
              v-for="item in sourceStores"
              :key="item.id"
              :name="item.id"
              class="contact-select"
              >{{ item.name }}</van-radio
            ></van-radio-group
          >
          <van-radio-group v-model="sourceContact"
            ><van-radio
              v-for="item in sourceContacts"
              :key="item.id"
              :name="item.id"
              class="contact-select"
              >{{ item.name }} · {{ roleText(item) }}</van-radio
            ></van-radio-group
          >
        </template>
        <van-field
          v-if="['create', 'edit'].includes(dialog)"
          v-model="name"
          label="姓名 / 称呼"
          required
          maxlength="100"
        />
        <template v-if="['create', 'edit', 'link'].includes(dialog)">
          <van-cell title="本店角色（可多选，首项供旧版显示）" />
          <van-space wrap class="role-options">
            <van-button
              v-for="item in roleOptions"
              :key="item.name"
              size="small"
              :type="selectedNames.includes(item.name) ? 'primary' : 'default'"
              :disabled="busy || status === 'LEFT'"
              @click="toggleRole(item.name)"
              >{{ item.name }}</van-button
            >
            <van-tag
              v-for="item in selectedNames"
              :key="'selected-' + item"
              type="primary"
              size="large"
              :closeable="!busy && status !== 'LEFT'"
              @close="toggleRole(item)"
              >{{ item }}</van-tag
            >
          </van-space>
          <van-field
            v-if="!visitId"
            v-model="role"
            label="本店角色"
            maxlength="50"
            :disabled="busy || status === 'LEFT'"
            placeholder="自填一个角色"
          >
            <template #button
              ><van-button size="small" :disabled="busy || status === 'LEFT'" @click="addRole"
                >添加</van-button
              ></template
            >
          </van-field>
          <van-cell v-else-if="!roleOptions.length" title="未加载到角色选项，可关闭后重试" />
        </template>
        <van-field
          v-if="dialog === 'create'"
          v-model="phone"
          label="电话"
          type="tel"
          placeholder="手机或含区号的座机"
        />
        <van-field v-if="dialog === 'create'" v-model="email" label="邮箱" placeholder="name@example.com" />
        <p class="contacts-help" v-if="dialog === 'create' || (dialog === 'method' && methodType === 'EMAIL') || method?.type === 'EMAIL'">邮箱属于本人，其他关联门店的有权人员也能看到。更换时请先新增，再将旧邮箱标为失效。</p>
        <van-field
          v-if="dialog === 'create'"
          v-model="wechat"
          label="微信线索"
          maxlength="200"
          placeholder="选填，不算已建联"
        />
        <div v-if="['create', 'edit', 'link'].includes(dialog)" class="editor-options">
          <van-checkbox v-model="primary">设为本店主要联系人</van-checkbox>
        </div>
        <div v-if="dialog === 'edit'" class="editor-options">
          <van-radio-group v-model="status" @change="changeRoleStatus" direction="horizontal"
            ><van-radio name="ACTIVE">在职 / 有效</van-radio
            ><van-radio name="LEFT">离职 / 关系失效</van-radio></van-radio-group
          >
          <p class="contacts-help">
            姓名及联系方式属于同一个人，关联门店共用；角色与离职状态仅影响本店。
          </p>
        </div>
        <template v-if="dialog === 'method'"
          ><div class="editor-options">
            <van-radio-group v-model="methodType" direction="horizontal"
              ><van-radio name="PHONE">电话</van-radio
              ><van-radio name="EMAIL">邮箱</van-radio><van-radio name="WECHAT_HINT">微信线索</van-radio></van-radio-group
            >
          </div>
          <van-field v-model="methodValue" label="联系方式" required
        /></template>
        <template v-if="dialog === 'verify'"
          ><p class="contact-address">{{ method?.value }}</p>
          <div class="editor-options">
            <van-radio-group v-model="methodStatus" direction="horizontal"
              ><van-radio v-if="method?.type === 'PHONE'" name="VERIFIED">已确认可用</van-radio
              ><van-radio name="INVALID">已失效</van-radio
              ><van-radio name="PENDING">待核实</van-radio></van-radio-group
            >
          </div>
          <div v-if="method?.type === 'PHONE' && methodStatus === 'VERIFIED'" class="editor-options">
            <van-radio-group v-model="verification" direction="horizontal"
              ><van-radio name="PHONE_CALL">已拨通</van-radio
              ><van-radio name="ON_SITE">现场确认</van-radio></van-radio-group
            >
          </div></template
        >
        <van-field
          v-if="!['create', 'history'].includes(dialog)"
          v-model="reason"
          label="依据 / 原因"
          required
          type="textarea"
          maxlength="500"
        />
        <p v-if="dialog === 'create'" class="contacts-help">
          电话保存后为待核实。手填微信昵称不能代替企微同步建联。
        </p>
        <template v-if="dialog === 'history'"
          ><p v-for="entry in history" :key="entry.id">
            {{ new Date(entry.occurredAt).toLocaleString('zh-CN') }} · {{ entry.reason }}
          </p>
          <p v-if="!history.length">暂无变更记录</p></template
        >
        <van-button v-else block type="primary" :loading="busy" @click="save">保存</van-button
        ><van-button block plain :disabled="busy" @click="dialog = ''">{{
          dialog === 'history' ? '关闭' : '取消'
        }}</van-button>
      </div>
    </van-popup>
  </section>
</template>

<style scoped>
.role-options {
  padding: 8px 16px;
}
.contacts {
  padding: 16px;
  background: var(--van-background-2);
}
.contacts-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.contacts h3 {
  margin: 0;
  font-size: 16px;
}
.contacts-help {
  color: var(--van-text-color-2);
  font-size: 13px;
  line-height: 1.6;
}
.contact-row {
  padding: 16px 0;
  border-top: 1px solid var(--van-border-color);
  font-size: 14px;
}
.contact-row :deep(.van-tag) {
  margin-left: 8px;
}
.contact-method {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin: 12px 0;
  overflow-wrap: anywhere;
}
.contact-method small {
  display: block;
  margin-top: 4px;
  color: var(--van-text-color-2);
}
.contact-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.contacts :deep(.van-button--small),
.contact-select {
  min-height: 44px;
}
.contact-select {
  display: flex;
  align-items: center;
}
.contact-editor {
  padding: 24px 16px calc(24px + env(safe-area-inset-bottom));
  max-height: 82vh;
  overflow-y: auto;
}
.contact-editor > :deep(.van-button) {
  margin-top: 12px;
}
.editor-options {
  margin: 16px 0;
}
.editor-options :deep(.van-radio) {
  min-height: 44px;
}
.contact-method > span, .contact-address { min-width: 0; overflow-wrap: anywhere; }
</style>
