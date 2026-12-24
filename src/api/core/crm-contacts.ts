import { apiClient } from './client';

export interface ContactMethod {
  id: string;
  type: 'PHONE' | 'WECHAT_HINT' | 'EMAIL';
  value: string;
  status: 'PENDING' | 'VERIFIED' | 'INVALID';
  verificationMethod: string | null;
  verifiedAt: string | null;
  verifiedBy: string | null;
  revision: number;
}
export interface ContactRole {
  code?: string | null;
  name: string;
}
export interface StoreContact {
  id: string;
  name: string;
  role: string;
  roles?: ContactRole[];
  primary: boolean;
  status: 'ACTIVE' | 'LEFT';
  revision: number;
  personRevision: number;
  methods: ContactMethod[];
  wecomRelations: never[];
}
function withoutRelations<T extends { data: StoreContact[] }>(result: T) {
  return { ...result, data: result.data.map((person): StoreContact => ({ ...person, wecomRelations: [] })) };
}
const path = (store: string) => `/crm/stores/${encodeURIComponent(store)}`;
export const crmContactsApi = {
  roleOptions: () =>
    apiClient.get<{
      items: {
        dictionaryItemName: string;
        dictionaryItemCode: string;
        enabled?: boolean;
        canonicalItemCode?: string | null;
      }[];
    }>('/business-settings/dictionaries/effective?dictionaryCode=STORE_CONTACT_ROLE'),
  list: (store: string) =>
    apiClient.get<StoreContact[]>(`${path(store)}/contacts?includeEmail=true`).then(withoutRelations),
  create: (
    store: string,
    command: {
      requestId: string;
      name: string;
      role: string;
      roles?: ContactRole[];
      primary: boolean;
      phone: string;
      wechatHint: string;
      email?: string;
    },
  ) => apiClient.post<StoreContact>(`${path(store)}/contacts?includeEmail=true`, command),
  update: (
    store: string,
    contact: string,
    command: {
      requestId: string;
      revision: number;
      personRevision: number;
      name: string;
      role: string;
      roles?: ContactRole[];
      primary: boolean;
      status: string;
      reason: string;
    },
  ) =>
    apiClient.put<StoreContact>(`${path(store)}/contacts/${encodeURIComponent(contact)}?includeEmail=true`, command),
  link: (
    store: string,
    command: {
      requestId: string;
      sourceStoreId: string;
      contactId: string;
      role: string;
      roles?: ContactRole[];
      primary: boolean;
      reason: string;
    },
  ) => apiClient.post<StoreContact>(`${path(store)}/contacts/link?includeEmail=true`, command),
  addMethod: (
    store: string,
    contact: string,
    command: { requestId: string; type: string; value: string; reason: string },
  ) =>
    apiClient.post<StoreContact>(
      `${path(store)}/contacts/${encodeURIComponent(contact)}/methods?includeEmail=true`,
      command,
    ),
  verify: (
    store: string,
    contact: string,
    method: string,
    command: {
      requestId: string;
      revision: number;
      status: string;
      verificationMethod: string;
      reason: string;
    },
  ) =>
    apiClient.put<StoreContact>(
      `${path(store)}/contacts/${encodeURIComponent(contact)}/methods/${encodeURIComponent(method)}/verification?includeEmail=true`,
      command,
    ),
  reception: (store: string, visit: string) =>
    apiClient.get<StoreContact[]>(`${path(store)}/visits/${encodeURIComponent(visit)}/contacts?includeEmail=true`).then(withoutRelations),
  saveReception: (
    store: string,
    visit: string,
    command: { requestId: string; contactIds: string[] },
  ) =>
    apiClient.put<StoreContact[]>(
      `${path(store)}/visits/${encodeURIComponent(visit)}/contacts?includeEmail=true`,
      command,
    ).then(withoutRelations),
  changes: (store: string, contact: string) =>
    apiClient.get<{ id: string; operation: string; reason: string; occurredAt: string }[]>(
      `${path(store)}/contacts/${encodeURIComponent(contact)}/changes?includeEmail=true`,
    ),
};
