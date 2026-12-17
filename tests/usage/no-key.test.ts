import { afterEach, expect, it, vi } from 'vitest';
const mock = vi.hoisted(() => ({ imports: 0, init: vi.fn(), capture: vi.fn() }));
vi.mock('posthog-js', () => {
  mock.imports++;
  return { default: { init: mock.init, capture: mock.capture, reset: vi.fn(), identify: vi.fn(), get_distinct_id: () => 'anonymous' } };
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
it('A6: no key means no import, fetch or pre-start queue', async () => {
  vi.stubEnv('NEXT_PUBLIC_POSTHOG_KEY', undefined);
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Network forbidden'); }));
  const client = await import('../../src/lib/usage/client');
  for (let i = 0; i < 51; i++) client.track('screen_viewed', { ready_ms: i });
  await client.startUsage('Invented Member One');
  vi.stubEnv('NEXT_PUBLIC_POSTHOG_KEY', '');
  await client.startUsage('Invented Member One');
  expect(mock.imports).toBe(0);
  expect(mock.init).not.toHaveBeenCalled();
  expect(mock.capture).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
  vi.stubEnv('NEXT_PUBLIC_POSTHOG_KEY', 'phc_invented_test_only');
  await client.startUsage('Invented Member One');
  expect(mock.capture).not.toHaveBeenCalled(); // nothing secretly queued while disabled
});
