import { expect, it, vi } from 'vitest';
import { apiClient } from '@/api/core/client';
import { salesWecomStates } from '@/api/core/wecom-state';
vi.mock('@/api/core/client', () => ({ apiClient: { post: vi.fn() } }));
it('requests only leased statuses and discards profile fields', async () => {
  const post = vi.mocked(apiClient.post);
  post.mockResolvedValue({ data: { expiresAt: 20000, serverTime: 1000,
    items: [{ key: '1', status: 'SELF', profile: { externalUserId: 'secret' } }] } } as never);
  const { rows } = await salesWecomStates('9', Array.from({ length: 51 }, (_, i) => String(i+1)));
  expect(post).toHaveBeenCalledTimes(2);
  expect(post.mock.calls[0][1]).toMatchObject({ statusOnly: true, view: 'MINE', storeId: '9' });
  expect([...rows.values()]).toEqual(['我已添加']);
  post.mockResolvedValue({ data: { expiresAt: 1, serverTime: 2, items: [] } } as never);
  await expect(salesWecomStates('9', ['1'])).rejects.toThrow('到期');
});
