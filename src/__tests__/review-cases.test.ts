import { beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import ReviewCards from '@/components/ReviewCards.vue'

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), allowed: true }))
vi.mock('@/api/core/client', () => ({ apiClient: api }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({
  userId:'one',tenantId:'tenant',permissions:{ includes: () => api.allowed }
}) }))
const result = (data: unknown) => ({ data })
const card={id:'c1',storeId:'1',city:'330100',state:'OPEN',name:'杭州门店',contact:'李***',address:'湖滨路',role:'店长',
  linked:true,reason:'VISIT',version:'a'.repeat(64),fromMs:1000,orders:0}
const page={items:[card],total:1,serverTime:1,until:24001,metrics:{groups:1,delivered:1,completed:0}}
const show=()=>mount(ReviewCards,{props:{view:'MINE',storeId:'1',contacts:[]},global:{plugins:[createPinia()]}})
beforeEach(()=>{api.get.mockReset().mockResolvedValue(result(page));api.post.mockReset();api.allowed=true})
it('缺少权限不展示核实卡',()=>{
  api.allowed=false
  const view=show()
  expect(view.text()).toBe('')
  expect(api.get).not.toHaveBeenCalled()
  view.unmount()
})
it('拒绝精确指向卡片版本，未收回执重试沿用原请求号',async()=>{
  api.post.mockRejectedValueOnce(new Error()).mockResolvedValue(result([{id:'c1',state:'EXCLUDED'}]))
  const view=show()
  await view.get('button').trigger('click')
  await flushPromises()
  expect(view.text()).toContain('李***')
  await view.get('.rc-edit').trigger('click')
  await view.get('fieldset select').setValue('NOT_PERSON')
  await view.get('[maxlength="500"]').setValue('现场核实')
  expect(view.get('.rc-submit').attributes('disabled')).toBeDefined()
  await view.get('fieldset [type=checkbox]').setValue(true)
  await view.get('.rc-submit').trigger('click')
  await flushPromises()
  await view.get('.rc-submit').trigger('click')
  await flushPromises()
  expect(api.post.mock.calls[0]).toEqual(api.post.mock.calls[1])
  expect(api.post.mock.calls[0][0]).toBe('/crm/matches/cases/c1/decision')
  expect(api.post.mock.calls[0][1].items[0]).toEqual({id:'c1',action:'NOT_PERSON',version:card.version,targets:[]})
  expect(view.emitted('saved')).toHaveLength(1)
  view.unmount()
})
it('离线清空，切换门店时迟到响应不可恢复',async()=>{
  let resolve!:(value:unknown)=>void
  api.get.mockReturnValueOnce(new Promise(done=>{resolve=done}))
  const view=show()
  await view.get('button').trigger('click')
  await view.setProps({ storeId:'2' })
  resolve(result(page))
  await flushPromises()
  expect(view.text()).not.toContain('李***')
  await view.get('button').trigger('click')
  await flushPromises()
  window.dispatchEvent(new Event('offline'))
  await flushPromises()
  expect(view.text()).not.toContain('李***')
  view.unmount()
})

it('错店结果不展示',async()=>{
  api.get.mockResolvedValueOnce(result({...page,items:[{...card,storeId:'2'}]}))
  const view=show()
  await view.get('button').trigger('click')
  await flushPromises()
  expect(view.text()).not.toContain('李***')
  expect(view.find('.rc-edit').exists()).toBe(false)
  view.unmount()
})
