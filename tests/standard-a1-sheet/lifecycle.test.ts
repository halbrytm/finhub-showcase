// AC11/13/14 lifecycle contract without a browser: fake the React hooks and platform timer,
// invoke the public close inputs, count the caller's onClose. DOM/motion/focus stay in Playwright.
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { ReactElement } from 'react';

const h = vi.hoisted(() => ({ cursor: 0, slots: [] as unknown[], effects: [] as (() => void | (() => void))[], cleanups: [] as (() => void)[] }));
vi.mock('react', async original => ({
  ...await original<typeof import('react')>(),
  useRef: (initial: unknown) => { const i = h.cursor++; return h.slots[i] ??= { current: initial }; },
  useState: (initial: unknown) => { const i = h.cursor++; if (!(i in h.slots)) h.slots[i] = initial; return [h.slots[i], (v: unknown) => { h.slots[i] = v; }]; },
  useId: () => 'invented-sheet-title',
  useCallback: (fn: unknown) => fn,
  useEffect: (effect: () => void | (() => void), deps?: unknown[]) => {
    const i = h.cursor++;
    if (!deps || !(i in h.slots)) h.effects.push(effect);
    h.slots[i] = deps;
  },
}));
vi.mock('@/lib/sheet/use-keyboard-fit', () => ({ useKeyboardFit: () => {} }));
vi.mock('@/lib/sheet/use-modal-scroll-lock', () => ({ useModalScrollLock: () => {} }));
import { Sheet } from '../../src/components/standard/sheet';

type DialogProps = {
  ref: { current: unknown };
  onClick: (event: { target: unknown; currentTarget: unknown }) => void;
  onCancel: (event: { preventDefault: () => void }) => void;
  onClose: () => void;
  children: ReactElement<{ ref: { current: unknown } }>;
};
let view: ReactElement<DialogProps>;
let close: ReturnType<typeof vi.fn<() => void>>;
let element: { open: boolean; showModal: () => void; close: () => void };
function render(busy = false) {
  h.cursor = 0;
  view = Sheet({ title: 'Invented decision?', busy, onClose: close, children: null }) as typeof view;
  view.props.ref.current = element;
  view.props.children.props.ref.current = { focus: vi.fn() };
  for (const effect of h.effects.splice(0)) { const cleanup = effect(); if (cleanup) h.cleanups.push(cleanup); }
}
function dim() { view.props.onClick({ target: element, currentTarget: element }); }
function escape() { view.props.onCancel({ preventDefault: vi.fn() }); }
function unmount() { for (const cleanup of h.cleanups.splice(0)) cleanup(); }

beforeEach(() => {
  vi.useFakeTimers();
  h.cursor = 0; h.slots = []; h.effects = []; h.cleanups = [];
  close = vi.fn();
  element = {
    open: false,
    showModal() { this.open = true; },
    close() { this.open = false; view.props.onClose(); },
  };
  vi.stubGlobal('window', { setTimeout, clearTimeout, matchMedia: () => ({ matches: false }) });
  vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: () => '350ms' }));
});
afterEach(() => { unmount(); vi.useRealTimers(); vi.unstubAllGlobals(); });

test('AC11 callback is deferred for the exit duration, then fires', () => {
  render(); dim();
  vi.advanceTimersByTime(349); expect(close).not.toHaveBeenCalled(); expect(element.open).toBe(true);
  vi.advanceTimersByTime(1); expect(close).toHaveBeenCalledTimes(1); expect(element.open).toBe(false);
});

test.each(['dim twice', 'Escape twice', 'Escape then dim'])('AC14 exactly one callback for %s', sequence => {
  render();
  if (sequence === 'dim twice') { dim(); dim(); } else { escape(); if (sequence === 'Escape twice') escape(); else dim(); }
  vi.advanceTimersByTime(350);
  expect(close).toHaveBeenCalledTimes(1);
  vi.runAllTimers(); expect(close).toHaveBeenCalledTimes(1);
});

test('AC13 busy refuses close inputs until action ends', () => {
  render(true); dim(); escape(); vi.advanceTimersByTime(1000);
  expect(close).not.toHaveBeenCalled(); expect(element.open).toBe(true);
  render(false); dim(); vi.advanceTimersByTime(350); expect(close).toHaveBeenCalledTimes(1);
});

test('AC13 becoming busy during exit must not leave an in-flight action without its sheet', () => {
  render(); dim(); vi.advanceTimersByTime(100); render(true);
  vi.advanceTimersByTime(1000);
  expect(close).not.toHaveBeenCalled();
  expect(element.open).toBe(true);
});

test('unmount during exit cancels its callback', () => {
  render(); dim(); vi.advanceTimersByTime(100); unmount(); vi.runAllTimers();
  expect(close).not.toHaveBeenCalled();
});

test('AC2 reduced motion closes without waiting on any DOM event', () => {
  vi.stubGlobal('window', { setTimeout, clearTimeout, matchMedia: () => ({ matches: true }) });
  render(); escape(); vi.advanceTimersByTime(0); expect(close).toHaveBeenCalledTimes(1);
});
