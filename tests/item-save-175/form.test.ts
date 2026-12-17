/**
 * #175 I1/I3 in the form: one key per form opening, the same key on „Ponów”, on the reconnect resend
 * and on a double tap; a second opening sends a different key; an edit sends its id and no key.
 *
 * The React state harness of tests/budget-e2/components.test.ts, with one change: effects run (when
 * their deps change), so the form's own `online` listener is registered and can be fired, rather than
 * calling the save function by hand. A fresh slot array is a fresh mount (a new opening).
 */
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { createElement, type ReactElement, type ReactNode } from 'react';
import type { ItemFormProps } from '@/components/budget-item/item-form';
const h = vi.hoisted(() => ({ slots: [] as unknown[], cursor: 0, save: vi.fn(), pin: vi.fn(), track: vi.fn(), listeners: new Map<string, Set<() => void>>() }));
vi.mock('react', async original => ({
  ...await original<typeof import('react')>(),
  useId: () => 'test-id',
  useRef: (v: unknown) => { const n = h.cursor++; return h.slots[n] ??= { current: v }; },
  useState: (v: unknown) => {
    const n = h.cursor++;
    if (!(n in h.slots)) h.slots[n] = typeof v === 'function' ? (v as () => unknown)() : v;
    return [h.slots[n], (u: unknown) => { h.slots[n] = typeof u === 'function' ? (u as (x: unknown) => unknown)(h.slots[n]) : u; }];
  },
  useEffect: (effect: () => void | (() => void), deps?: unknown[]) => {
    const n = h.cursor++;
    const held = h.slots[n] as { deps?: unknown[] } | undefined;
    const changed = held === undefined || deps === undefined || held.deps === undefined
      || deps.length !== held.deps.length || deps.some((d, i) => !Object.is(d, held.deps![i]));
    if (changed) { h.slots[n] = { deps }; effect(); }
  },
}));
vi.mock('@/app/(app)/budzet/actions', () => ({ saveItem: h.save, deleteItem: vi.fn() }));
vi.mock('@/app/(app)/budzet/item-actions', () => ({ saveItemAndPin: h.pin }));
vi.mock('@/lib/usage/actions', () => ({ actionContext: () => ({}), trackAction: h.track, useUsageError: () => {} }));
vi.mock('@/lib/one-off-notice', () => ({ noteNotice: vi.fn() }));
vi.mock('@/components/nav-link', () => ({ default: 'a' }));
vi.mock('@/components/navigation-provider', () => ({ useNavigate: () => ({ replace: vi.fn() }) }));
const { ItemForm } = await import(process.env.FINHUB_175_FORM ?? '../../src/components/budget-item/item-form.tsx');

type N = ReactElement<Record<string, unknown>>;
function nodes(t: ReactNode): N[] { if (Array.isArray(t)) return t.flatMap(nodes); if (!t || typeof t !== 'object' || !('props' in t)) return []; const n = t as N; return [n, ...nodes(n.props.children as ReactNode)]; }
const render = (p: ItemFormProps) => { h.cursor = 0; return nodes(ItemForm(p)); };
const saveButton = (ns: N[]) => ns.find(n => n.props['data-item-save'] === true)!.props.onClick as () => void;
// Standard wave B (AC50, B3 ruling „SaveToast was removed for the Toast primitive”): the failed save is the Toast
// primitive's failed phase. The „Ponów” checked here is the button the primitive itself draws (`ToastCard`) for the
// toast the form hands it, so a press is the same press the member makes.
const { ToastCard } = await import('../../src/components/standard/toast.tsx');
const retry = (ns: N[]) => {
  const toast = ns.find(n => n.props.toast !== null && typeof n.props.toast === 'object' && 'phase' in (n.props.toast as object))?.props.toast as { phase?: string } | undefined;
  if (toast === undefined || toast.phase !== 'failed') return undefined;
  const ponow = nodes(ToastCard({ toast: toast as never, on: true })).find(n => n.type === 'button' && n.props.children === 'Ponów');
  return ponow?.props.onClick as (() => void) | undefined;
};
const fire = (type: string) => { for (const l of h.listeners.get(type) ?? []) l(); };
const settle = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const newProps = (over: Partial<ItemFormProps> = {}): ItemFormProps => ({
  plan: { id: '11111111-1111-4111-8111-111111111111', year: 2027 },
  categories: { list: [], frequent: [], retired: null },
  item: null,
  start: { name: 'Invented new', categoryId: '22222222-2222-4222-8222-222222222222', paymentMonth: 11, amountMinor: 320001 },
  from: 'month', cancel: { href: '/back' }, onSaved: vi.fn(), onDeleted: vi.fn(), ...over,
} as ItemFormProps);
const editProps = (): ItemFormProps => newProps({ item: { id: '33333333-3333-4333-8333-333333333333', name: 'Invented', kind: 'wydatek', categoryId: '22222222-2222-4222-8222-222222222222', suggestion: false, payments: [{ month: 11, amountMinor: 320001 }], refunds: [], pinCount: 0 } });
const sent = (fn: typeof h.save) => fn.mock.calls.map(c => c[0] as Record<string, unknown>);

beforeEach(() => {
  vi.clearAllMocks(); h.slots = []; h.cursor = 0; h.listeners = new Map();
  vi.stubGlobal('React', { createElement });
  vi.stubGlobal('window', {
    matchMedia: () => ({ matches: true }),
    addEventListener: (type: string, l: () => void) => { if (!h.listeners.has(type)) h.listeners.set(type, new Set()); h.listeners.get(type)!.add(l); },
    removeEventListener: (type: string, l: () => void) => { h.listeners.get(type)?.delete(l); },
  });
  vi.stubGlobal('navigator', { onLine: true });
  vi.stubGlobal('requestAnimationFrame', (f: () => void) => { f(); return 0; });
});
afterEach(() => { vi.unstubAllGlobals(); });

it('a new item sends planId and a uuid creationKey, no id', async () => {
  const p = newProps(); h.save.mockResolvedValue({ ok: true, itemId: 'x' });
  saveButton(render(p))(); await settle();
  const [input] = sent(h.save);
  expect(input).toMatchObject({ planId: p.plan.id, name: 'Invented new' });
  expect(input!.creationKey).toMatch(UUID);
  expect(input!.id).toBeUndefined();
});

it('„Ponów” after a lost response sends the same key (three times)', async () => {
  const p = newProps(); h.save.mockResolvedValue({ ok: false, reason: 'save-failed' });
  saveButton(render(p))(); await settle();
  for (let i = 0; i < 2; i++) { const r = retry(render(p)); expect(r).toBeTypeOf('function'); r!(); await settle(); }
  const keys = sent(h.save).map(i => i.creationKey);
  expect(keys).toHaveLength(3); expect(new Set(keys).size).toBe(1); expect(keys[0]).toMatch(UUID);
});

it('a save thrown (network gone) then „Zapisz” again with edited content: the same key', async () => {
  const p = newProps(); h.save.mockRejectedValueOnce(new Error('network')).mockResolvedValue({ ok: true, itemId: 'x' });
  saveButton(render(p))(); await settle();
  const ns = render(p); (ns.find(n => n.props.id === 'item-name')!.props.onChange as (e: unknown) => void)({ target: { value: 'Invented edited meanwhile' } });
  saveButton(render(p))(); await settle();
  const inputs = sent(h.save);
  expect(inputs.map(i => i.name)).toEqual(['Invented new', 'Invented edited meanwhile']);
  expect(inputs[1]!.creationKey).toBe(inputs[0]!.creationKey);
});

it('the reconnect resend (offline failure, then `online`) sends the same key', async () => {
  const p = newProps(); h.save.mockResolvedValueOnce({ ok: false, reason: 'save-failed' }).mockResolvedValue({ ok: true, itemId: 'x' });
  vi.stubGlobal('navigator', { onLine: false });
  saveButton(render(p))(); await settle();
  render(p); // the render after the failure: the form's effects see this render's save
  vi.stubGlobal('navigator', { onLine: true });
  fire('online'); await settle();
  const keys = sent(h.save).map(i => i.creationKey);
  expect(keys).toHaveLength(2); expect(keys[1]).toBe(keys[0]); expect(keys[0]).toMatch(UUID);
});

it('a double tap (two presses before the busy state is drawn) sends one key twice', async () => {
  const p = newProps(); let resolve!: (v: unknown) => void; h.save.mockReturnValue(new Promise(r => { resolve = r; }));
  const press = saveButton(render(p)); press(); press();
  resolve({ ok: true, itemId: 'x' }); await settle();
  const keys = sent(h.save).map(i => i.creationKey);
  console.log(`#175 double tap reached the action ${keys.length} time(s)`);
  expect(keys.length).toBeGreaterThanOrEqual(1); expect(new Set(keys).size).toBe(1); expect(keys[0]).toMatch(UUID);
});

it('a second opening of the form (a new mount) sends a different key', async () => {
  h.save.mockResolvedValue({ ok: true, itemId: 'x' });
  saveButton(render(newProps()))(); await settle();
  h.slots = []; h.listeners = new Map();
  saveButton(render(newProps()))(); await settle();
  const keys = sent(h.save).map(i => i.creationKey);
  expect(keys).toHaveLength(2); expect(keys[0]).toMatch(UUID); expect(keys[1]).toMatch(UUID); expect(keys[1]).not.toBe(keys[0]);
});

it('a re-render with new props (not a new opening) keeps the key', async () => {
  h.save.mockResolvedValue({ ok: false, reason: 'save-failed' });
  saveButton(render(newProps()))(); await settle();
  saveButton(render(newProps({ from: 'plan_grid' })))(); await settle();
  const keys = sent(h.save).map(i => i.creationKey);
  expect(keys).toHaveLength(2); expect(keys[1]).toBe(keys[0]);
});

it('I4: an edit sends its id and no creationKey, on the first send and on „Ponów”', async () => {
  const p = editProps(); h.save.mockResolvedValue({ ok: false, reason: 'save-failed' });
  saveButton(render(p))(); await settle(); retry(render(p))!(); await settle();
  for (const input of sent(h.save)) { expect(input.id).toBe('33333333-3333-4333-8333-333333333333'); expect('creationKey' in input).toBe(false); expect('planId' in input).toBe(false); }
  expect(sent(h.save)).toHaveLength(2);
});

it('I3: „Nowa pozycja z tej transakcji” sends the key inside item, the same on „Ponów”', async () => {
  const p = newProps({ pin: { transactionId: '44444444-4444-4444-8444-444444444444', part: null }, from: 'pin_picker' });
  h.pin.mockResolvedValueOnce({ ok: false, reason: 'save-failed' }).mockResolvedValue({ ok: true, itemId: 'x', pinError: null });
  saveButton(render(p))(); await settle(); retry(render(p))!(); await settle();
  const calls = sent(h.pin) as { item: Record<string, unknown>; piece: unknown }[];
  expect(calls).toHaveLength(2); expect(h.save).not.toHaveBeenCalled();
  expect(calls[0]!.item.creationKey).toMatch(UUID); expect(calls[1]!.item.creationKey).toBe(calls[0]!.item.creationKey);
  expect(calls[1]!.piece).toEqual({ transactionId: '44444444-4444-4444-8444-444444444444', part: null });
});
