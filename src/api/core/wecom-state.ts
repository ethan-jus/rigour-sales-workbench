import { apiClient } from './client';

interface Row {
  key: string;
  status: string;
  syncedAt: number | null;
}
interface Result {
  serverTime: number;
  expiresAt: number;
  items: Row[];
}
const labels = new Map([
  ['SELF','我已添加'], ['COLLEAGUE','同事已添加'], ['UNLINKED','待关联'],
  ['NONE','未添加'], ['ENDED','已失效'],
]);

export async function salesWecomStates(storeId: string, keys: string[]) {
  const rows = new Map<string, string>();
  let until = Date.now() + 30000;
  for (let start = 0; start < keys.length; start += 50) {
    const contacts = keys.slice(start, start + 50);
    const sent = Date.now();
    const { data } = await apiClient.post<Result>('/crm/wecom/contact-status', {
      view: 'MINE', storeId, statusOnly: true, contacts, identities: [],
    });
    const ttl = data.expiresAt - data.serverTime;
    if (!(ttl > 0 && ttl <= 30000)) throw new Error('企微状态已到期');
    until = Math.min(until, sent + ttl);
    for (const row of data.items) {
      if (!contacts.includes(row.key)) continue;
      const time = row.syncedAt ? ' · 同步于 ' + new Date(row.syncedAt).toLocaleString('zh-CN') : '';
      rows.set(row.key, (labels.get(row.status) ?? '状态待更新') + time);
    }
  }
  if (until <= Date.now()) throw new Error('企微状态已到期');
  return { rows, until };
}
