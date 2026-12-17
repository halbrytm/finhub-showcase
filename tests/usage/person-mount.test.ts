import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ start: vi.fn(), read: vi.fn(), create: vi.fn(), effect: undefined as (() => (() => void)) | undefined }));
vi.mock('../../src/lib/comments/read', () => ({ readMemberNames: mocks.read }));
vi.mock('../../src/lib/supabase/server', () => ({ createClient: mocks.create }));
vi.mock('../../src/lib/usage/client', () => ({ startUsage: mocks.start }));
vi.mock('react', () => ({ use: () => 'Invented Member', useEffect: (effect: () => (() => void)) => { mocks.effect = effect; } }));
beforeEach(() => { vi.clearAllMocks(); vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Network forbidden'); })); });
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
it('person uses only caller profile name, never uuid/email, and fails closed without a key or on read failure', async () => {
  const { usagePerson } = await import('../../src/lib/usage/person');
  vi.stubEnv('NEXT_PUBLIC_POSTHOG_KEY', '');
  expect(await usagePerson()).toBeNull();
  expect(mocks.create).not.toHaveBeenCalled();
  vi.stubEnv('NEXT_PUBLIC_POSTHOG_KEY', 'phc_invented');
  mocks.read.mockResolvedValue({ callerId: 'invented-caller-uuid', names: new Map([['invented-caller-uuid', ' Invented Profile '], ['someone-else', 'Wrong Person']]) });
  expect(await usagePerson()).toBe('Invented Profile');
  mocks.read.mockResolvedValue({ callerId: 'missing', names: new Map() });
  expect(await usagePerson()).toBeNull();
  mocks.read.mockRejectedValue(new Error('offline'));
  expect(await usagePerson()).toBeNull();
});
it('mount waits for load and idle, renders nothing, and cancels a pending start on unmount', async () => {
  const add = vi.fn(), remove = vi.fn(), idle = vi.fn<(callback: () => void) => number>(() => 7), cancel = vi.fn();
  vi.stubGlobal('document', { readyState: 'loading' });
  vi.stubGlobal('window', { addEventListener: add, removeEventListener: remove, requestIdleCallback: idle, cancelIdleCallback: cancel });
  const { UsageMount } = await import('../../src/lib/usage/mount');
  expect(UsageMount({ person: Promise.resolve('Invented Member') })).toBeNull();
  const cleanup = mocks.effect!();
  expect(mocks.start).not.toHaveBeenCalled();
  expect(idle).not.toHaveBeenCalled();
  expect(add).toHaveBeenCalledWith('load', expect.any(Function), { once: true });
  add.mock.calls[0]![1]();
  expect(mocks.start).not.toHaveBeenCalled();
  idle.mock.calls[0]![0]();
  expect(mocks.start).toHaveBeenCalledExactlyOnceWith('Invented Member');
  cleanup();
  expect(remove).toHaveBeenCalledWith('load', expect.any(Function));
  expect(cancel).toHaveBeenCalledWith(7);
});
it('mount after completed load uses a deferred Safari timeout, never starts during render', async () => {
  vi.useFakeTimers();
  try {
    vi.stubGlobal('document', { readyState: 'complete' });
    vi.stubGlobal('window', { removeEventListener: vi.fn() });
    const { UsageMount } = await import('../../src/lib/usage/mount');
    UsageMount({ person: Promise.resolve('Invented Member') });
    const cleanup = mocks.effect!();
    expect(mocks.start).not.toHaveBeenCalled();
    vi.runAllTimers();
    expect(mocks.start).toHaveBeenCalledExactlyOnceWith('Invented Member');
    cleanup();
    mocks.start.mockClear();
    const cancel = mocks.effect!();
    cancel();
    vi.runAllTimers();
    expect(mocks.start).not.toHaveBeenCalled();
  } finally { vi.useRealTimers(); }
});
