import { apiClient } from './client'

export interface Candidate {
  identity: string
  selection: string | null
  nickname: string
  source: 'FRIENDS' | 'SCANS'
  added: number
  version: string
  linked: boolean
  currentContact: string | null
  visit: string | null
}
interface Options { items: Candidate[]; next: string | null; serverTime: number; until: number }
interface Decision {
  requestId: string
  storeId: string
  view: string
  identity: string
  selection: string | null
  version: string
  contactId: string | null
  personRevision: number | null
  relationRevision: number | null
  name: string
  role: string
  reason: string
}
export async function candidates(storeId: string, view: string, source: string, cursor: string) {
  const params = { storeId, view, source, ...(cursor ? { cursor } : {}) }
  return (await apiClient.get<Options>('/crm/matches/person-candidates', params)).data
}
export async function confirmPerson(command: Decision) {
  const result = await apiClient.post<{ status: string; contactId: string }>('/crm/matches/person-decisions', command)
  if (result.data?.status !== 'CONFIRMED') throw new Error('未收到确认回执')
}
