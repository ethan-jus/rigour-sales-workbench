import { beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import PersonLink from '@/components/PersonLink.vue'

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), allowed: true }))
vi.mock('@/api/core/client', () => ({ apiClient: api }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({
  userId:'one',tenantId:'tenant',permissions:{ includes: () => api.allowed }
}) }))
const result = (data: unknown) => ({ data })
const page = { serverTime: 100, until: 20000, items: [{ identity: '8', selection: 'visit', nickname: '杭州候选', source: 'SCANS',
  visit: '123', version: 'abc', added: 1000, linked: false, currentContact: null }] }
const contact = { id:'22', name:'王店长', status:'ACTIVE' as const, role:'经理', primary:false, revision:5,
  personRevision:7, methods:[], wecomRelations:[] }
const show = () => mount(PersonLink, { props: { storeId:'1', view:'MINE', contacts:[contact] }, global:{plugins:[createPinia()]} })
beforeEach(() => { api.get.mockReset(); api.post.mockReset(); api.allowed = true })
it('缺少权限不显示入口', () => {
  api.allowed = false
  const view = show()
  expect(view.text()).toBe('')
  expect(api.get).not.toHaveBeenCalled()
  view.unmount()
})
it('选择不写入，明确核实后按双版本复用，丢失回执同号重试', async () => {
  api.get.mockResolvedValue(result(page))
  api.post.mockRejectedValueOnce(new Error()).mockResolvedValue(result({status:'CONFIRMED',contactId:'22'}))
  const view = show()
  await view.get('button').trigger('click')
  await flushPromises()
  await view.get('.choice').trigger('click')
  await view.get('select').setValue('22')
  await view.get('input[maxlength="500"]').setValue('本人当面确认')
  expect(api.post).not.toHaveBeenCalled()
  expect(view.get('.primary').attributes('disabled')).toBeDefined()
  await view.get('[type=checkbox]').setValue(true)
  await view.get('.primary').trigger('click')
  await flushPromises()
  expect(view.text()).toContain('未收到确认')
  await view.get('.primary').trigger('click')
  await flushPromises()
  expect(api.post).toHaveBeenCalledWith('/crm/matches/person-decisions',expect.objectContaining({
    storeId:'1',identity:'8',selection:'visit',version:'abc',contactId:'22',personRevision:7,relationRevision:5,role:'经理',
  }))
  expect(api.post.mock.calls[0][1].requestId).toBe(api.post.mock.calls[1][1].requestId)
  expect(view.emitted('saved')).toHaveLength(1)
  view.unmount()
})
it('换店与断网清除迟到响应', async () => {
  let resolve!: (v: unknown) => void
  api.get.mockReturnValueOnce(new Promise(done => { resolve=done })).mockResolvedValue(result(page))
  const view = show()
  await view.get('button').trigger('click')
  await view.setProps({storeId:'2'})
  resolve(result(page))
  await flushPromises()
  expect(view.text()).not.toContain('杭州候选')
  await view.get('button').trigger('click')
  await flushPromises()
  expect(view.text()).toContain('杭州候选')
  window.dispatchEvent(new Event('offline'))
  await flushPromises()
  expect(view.text()).not.toContain('杭州候选')
  view.unmount()
})
