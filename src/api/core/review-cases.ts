import { apiClient } from './client'
export type Action = 'CONFIRM' | 'NOT_PERSON' | 'DEFER' | 'SPLIT' | 'CHANGE_STORE' | 'ESCALATE'
export interface Card {
  id: string; storeId: string; city: string; name: string; address: string; contact: string; reason: string;
  state: string; version: string; route: string; fromMs: number; untilMs: number | null; orders: number;
  linked: boolean; role: string; parent: string | null
}
export interface ReviewPage {
  items: Card[]; total: number; serverTime: number; until: number;
  metrics: { groups: number; delivered: number; completed: number; medianMs: number | null; p90Ms: number | null }
}
export interface Decision {
  view: string; reason: string; requestId: string;
  items: { id: string; action: Action; version: string; targets: string[]; name?: string; role?: string;
    contactId?: string; personRevision?: number; relationRevision?: number }[]
}
const base = '/crm/matches/cases'
async function read<T>(path: string, params: Record<string, string>) { return (await apiClient.get<T>(path,params)).data }
async function post<T>(path: string, body: Decision) { return (await apiClient.post<T>(path,body)).data }
export const reviewApi = {
  list: (params: Record<string, string>) => read<ReviewPage>(base, params),
  decide: async (body: Decision) => {
    const path = '/' + encodeURIComponent(body.items[0]!.id) + '/decision'
    const result = await post<{ id: string; state: string }[]>(base+path, body)
    if (!Array.isArray(result) || result.length !== body.items.length ||
        result.some((r, i) => r.id !== body.items[i]?.id || !r.state)) throw new Error('回执不完整')
    return result
  },
}
