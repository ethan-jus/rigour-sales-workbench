import { beforeEach, afterEach, it, expect, vi } from 'vitest';
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils';
import { createPinia } from 'pinia';
import VisitScene from '@/components/VisitScene.vue';
const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock('@/api/core/client', () => ({ apiClient: api }));
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ permissions: ['sales:wecom-scene:show',
  'sales:wecom-scene:candidates', 'sales:wecom-scene:confirm', 'crm:store:wecom-identity'] }) }));
let view: VueWrapper;
const tap = async (name: string) => {
  await view.findAll('button').find(b => b.text() === name)!.trigger('click');
  await flushPromises();
};
const active = { status: 'ACTIVE', until: 20000, serverTime: 1000, expiresAt: 600000, scene: 's' };
beforeEach(() => {
  vi.resetAllMocks();
  view = mount(VisitScene, { props: { capture: 'visit' }, global: { plugins: [createPinia()] } });
});
afterEach(() => view.unmount());
it('只主动创建，单独取图，隐藏页面立即清空', async () => {
  expect(api.post).not.toHaveBeenCalled();
  api.post.mockResolvedValue({ data: active });
  api.get.mockResolvedValue({ data: { ...active, image: 'data:image/png;base64,YQ==' } });
  await tap('出示企微码');
  expect(api.get).toHaveBeenCalledWith('/sales/visits/visit/wecom-scene/image', { scene: 's' });
  expect(view.find('img').exists()).toBe(true);
  window.dispatchEvent(new Event('pagehide'));
  await view.vm.$nextTick();
  expect(view.find('img').exists()).toBe(false);
});
it('拒收过期授权、旧访次响应和非受控图片', async () => {
  api.get.mockResolvedValueOnce({ data: { ...active, until: 1 } });
  await tap('刷新');
  expect(api.get).toHaveBeenCalledTimes(1);
  api.get.mockResolvedValueOnce({ data: active }).mockResolvedValueOnce({ data: { ...active, image: 'https://example.invalid' } });
  await tap('刷新');
  expect(view.find('img').exists()).toBe(false);
  let finish!: (value: unknown) => void;
  api.get.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  await tap('本次扫码');
  await view.setProps({ capture: 'next' });
  finish({ data: { ...active, rows: [{ identity: '1', nickname: '旧账户' }] } });
  await flushPromises();
  expect(view.text()).not.toContain('旧账户');
});
it('同步中禁选，确认仅发送本地键、版本及请求号', async () => {
  api.get.mockResolvedValue({ data: { ...active, rows: [
    { candidate: 'pending', time: 1000 }, { candidate: 'event', nickname: '客户甲', time: 2000, identity: '9', version: 'v' },
  ] } });
  await tap('本次扫码');
  expect(view.text()).toContain('同步中');
  expect(view.findAll('button').filter(b => b.text() === '确认选择')).toHaveLength(1);
  api.post.mockResolvedValue({ data: { selectionId: 'ok' } });
  await tap('确认选择');
  expect(api.post).toHaveBeenCalledWith('/sales/visits/visit/wecom-scene/selection',
    { requestId: expect.stringMatching(/^[a-f0-9-]{36}$/), identity: '9', candidate: 'event', version: 'v' });
  expect(view.text()).toContain('已记录');
});
