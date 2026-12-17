/** Task 22: approved usage-events.md §0 / #143. Pure client callbacks under a small hook runner.
 * Real validation and useUsageFlow run; only React's scheduling, server I/O and navigation are replaced.
 * Browser delivery/privacy and phone navigation remain in usage-events.spec.ts. No database or network.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createElement, type ReactElement, type ReactNode } from "react";
import type { CashTarget } from "../../src/components/cash-form/cash-form";
import type { RowView } from "../../src/lib/transakcje/view";
import type { CashOutcome, RenameOutcome } from "../../src/lib/transakcje/outcome";

type EffectSlot = { deps?: readonly unknown[]; cleanup?: () => void };
const h = vi.hoisted(() => ({
  cursor: 0, slots: [] as unknown[], pending: [] as (() => void)[],
  path: "/transakcje", inFlight: false, taken: vi.fn(), openTab: vi.fn(),
  track: vi.fn(), add: vi.fn(), edit: vi.fn(), rename: vi.fn(), replace: vi.fn(),
}));
vi.mock("react", async (original) => {
  const real = await original<typeof import("react")>();
  return {
    ...real,
    useId: () => "invented-form",
    useRef: (value: unknown) => {
      const i = h.cursor++;
      return h.slots[i] ??= { current: value };
    },
    useState: (value: unknown) => {
      const i = h.cursor++;
      if (!(i in h.slots)) h.slots[i] = typeof value === "function" ? value() : value;
      return [h.slots[i], (next: unknown) => { h.slots[i] = typeof next === "function" ? next(h.slots[i]) : next; }];
    },
    useEffect: (effect: () => void | (() => void), deps?: readonly unknown[]) => {
      const i = h.cursor++;
      const previous = h.slots[i] as EffectSlot | undefined;
      if (previous && deps && deps.every((d, n) => Object.is(d, previous.deps?.[n]))) return;
      const slot: EffectSlot = { deps };
      h.slots[i] = slot;
      h.pending.push(() => { previous?.cleanup?.(); slot.cleanup = effect() || undefined; });
    },
  };
});
vi.mock("../../src/lib/usage/client", () => ({ track: h.track }));
vi.mock("../../src/app/(app)/transakcje/actions", () => ({
  addCashEntry: h.add, editCashEntry: h.edit, renameCashEntry: h.rename,
  deleteCashEntry: vi.fn(), saveComment: vi.fn(), deleteComment: vi.fn(),
}));
vi.mock("../../src/components/navigation-provider", () => ({
  useNavigate: () => ({ replace: h.replace }),
  useNavigationActions: () => ({ inFlight: () => h.inFlight, openTab: h.openTab }),
  useNavigationState: () => ({ tab: null }),
}));
vi.mock("next/link", () => ({ default: "a" }));
vi.mock("next/navigation", () => ({ usePathname: () => h.path, useSearchParams: () => new URLSearchParams() }));
vi.mock("../../src/lib/tab-retap", () => ({ tabRetapTaken: h.taken }));
vi.mock("../../src/components/nav-link", () => ({ default: "a" }));
vi.mock("../../src/lib/place-memory", () => ({ noteReturn: vi.fn() }));
vi.mock("../../src/components/category-drawer/sheet", () => ({ CategorySheet: "category-sheet", SheetSummary: "summary", FOCUS_RING: "" }));
vi.mock("../../src/app/(app)/transakcje/[id]/comment-card", () => ({ PencilIcon: "svg" }));

function render<T>(component: () => T): T {
  h.cursor = 0;
  const tree = component();
  h.pending.splice(0).forEach((effect) => effect());
  return tree;
}
async function unmount() {
  for (const slot of h.slots) (slot as EffectSlot | null)?.cleanup?.();
  h.slots = [];
  await Promise.resolve();
}
// Walk the returned React elements without rendering unrelated presentation components.
type Node = ReactElement<Record<string, unknown>>;
function nodes(tree: ReactNode): Node[] {
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  if (!tree || typeof tree !== "object" || !("props" in tree)) return [];
  const node = tree as Node;
  return [node, ...nodes(node.props.children as ReactNode)];
}
function find(tree: ReactNode, predicate: (node: Node) => boolean): Node {
  const node = nodes(tree).find(predicate);
  expect(node, "control exists in component output").toBeDefined();
  return node!;
}
function change(node: Node, value: string) {
  (node.props.onChange as (event: unknown) => void)({ target: { value } });
}
const submit = (tree: ReactNode) => {
  const form = find(tree, (n) => n.type === "form");
  return (form.props.onSubmit as (event: unknown) => Promise<void>)({ preventDefault() {} });
};
const flowEvents = () => h.track.mock.calls.filter(([name]) => name === "flow_ended").map(([, p]) => p);
const renames = () => h.track.mock.calls.filter(([name, p]) => name === "detail_action" && p.action === "cash_rename");
const categoryId = "11111111-2222-4333-8444-555555555555";
const cash = { amountInput: "12,34", direction: "DBIT" as const, note: "Invented old name", categoryId };
const row: RowView = {
  id: "22222222-2222-4333-8444-555555555555", title: "Invented old name", resolvedDate: "2026-01-12",
  categoryName: "Invented category", colorGroup: "dom", cash, description: null, accountName: "Gotówka",
  accountColour: "manual", pairedWith: null, amount: "−12,34 zł", pending: false, isNew: false,
  comment: null, split: null, listedUnder: null,
};
const saved: CashOutcome = { ok: true, patch: { transactionId: row.id, categoryId, categoryName: row.categoryName, colorGroup: "dom" } };
let win: EventTarget;
beforeEach(() => {
  vi.clearAllMocks();
  h.slots = []; h.pending = []; h.cursor = 0;
  h.path = "/transakcje"; h.inFlight = false; h.taken.mockReturnValue(false);
  win = new EventTarget();
  Object.assign(win, { scrollY: 0, innerHeight: 900, location: { pathname: `/transakcje/${row.id}` }, scrollTo: () => Object.assign(win, { scrollY: 0 }) });
  vi.stubGlobal("window", win);
  // Vite's classic JSX transform needs the same React createElement the app's automatic transform uses.
  vi.stubGlobal("React", { createElement });
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Network forbidden"); }));
  h.add.mockResolvedValue(saved); h.edit.mockResolvedValue(saved); h.rename.mockResolvedValue({ ok: true });
});
afterEach(async () => { await unmount(); vi.unstubAllGlobals(); });

async function form(target: CashTarget = { kind: "add" }, comment = "") {
  const { CashForm } = await import("../../src/components/cash-form/cash-form");
  const component = () => CashForm({ target, choices: { categories: [], frequent: [], frequentSharePercent: null }, backHref: "/wiecej", backLabel: "Więcej", deletedHref: "/transakcje" });
  let tree = render(component);
  if (target.kind === "add") {
    // Standard S.1 (brief item 3): Kwota and Komentarz are the Field primitive (amount kind, multiline), so the walk meets
    // `Field` elements carrying the form's ids and its own `onChange`, which the primitive puts on its input/textarea unchanged.
    change(find(tree, (n) => n.props.id === "invented-form-amount" && (n.type === "input" || n.props.kind === "amount")), "12,34");
    change(find(tree, (n) => n.props.id === "invented-form-comment" && (n.type === "textarea" || n.props.multiline === true)), comment);
    (find(tree, (n) => n.props["data-track"] === "cash-category").props.onClick as () => void)();
    tree = render(component);
    const picker = find(tree, (n) => n.type === "category-sheet");
    (picker.props.onChoose as (value: unknown) => void)({ id: categoryId, name: "Invented category" });
  }
  return { component, tree: render(component) };
}

// Saved-comment semantics: ordinary whitespace is removed; NBSP is stored as content (Task 24).
it.each([['', false], [' \r\n\t ', false], [' \n\t\u00a0 ', true], [' Invented private comment ', true]] as const)(
  '#143 cash_new saved: comment %j gives with_comment=%s once, including after leaving', async (comment, with_comment) => {
    const view = await form({ kind: "add" }, comment);
    await submit(view.tree);
    await unmount();
    expect(flowEvents()).toEqual([{ flow: "cash_new", outcome: "saved", duration_ms: expect.any(Number), with_comment }]);
    expect(h.add).toHaveBeenCalledOnce();
    expect(JSON.stringify(h.track.mock.calls)).not.toContain("Invented private comment");
  },
);
it('#143 cash_edit saved: with_comment is false, even when the entry already has a comment', async () => {
  // #180 S3 re-expression: CommentView now carries its version (`updatedAt`); an invented one here.
  const view = await form({ kind: "edit", row: { ...row, comment: { body: "Private existing comment", author: "Ty", stamp: "Invented time", updatedAt: "2026-01-01T10:00:00.123456+00:00" } }, cash });
  await submit(view.tree);
  await unmount();
  expect(flowEvents()).toEqual([{ flow: "cash_edit", outcome: "saved", duration_ms: expect.any(Number), with_comment: false }]);
  expect(h.edit).toHaveBeenCalledOnce();
});
it('#143 partial save: failed comment on an entry that remains saved reports saved/false once and blocks a duplicate save', async () => {
  h.add.mockResolvedValue({ ok: false, savedWithoutComment: true, patch: saved.patch, fields: {}, error: "Invented partial failure" });
  const view = await form({ kind: "add" }, "Private failed comment");
  await submit(view.tree);
  await submit(render(view.component));
  await unmount();
  expect(h.add).toHaveBeenCalledOnce();
  expect(flowEvents()).toEqual([{ flow: "cash_new", outcome: "saved", duration_ms: expect.any(Number), with_comment: false }]);
});
it.each(['refused', 'thrown'] as const)('#143 %s save: emits no saved flow; leaving reports abandoned/false', async (failure) => {
  if (failure === 'refused') h.add.mockResolvedValue({ ok: false, fields: {}, error: "Invented refusal" });
  else h.add.mockRejectedValue(new Error("Invented network error"));
  const view = await form({ kind: "add" }, "Private unsaved comment");
  await submit(view.tree);
  expect(flowEvents()).toEqual([]);
  await unmount();
  expect(flowEvents()).toEqual([{ flow: "cash_new", outcome: "abandoned", duration_ms: expect.any(Number), with_comment: false }]);
});
it.each(['cash_new', 'cash_edit'] as const)('#143 %s: pagehide then unmount sends abandoned/false only once', async (flow) => {
  const { useUsageFlow } = await import("../../src/lib/usage/actions");
  render(() => useUsageFlow(flow));
  win.dispatchEvent(new Event("pagehide"));
  win.dispatchEvent(new Event("pagehide"));
  await unmount();
  expect(flowEvents()).toEqual([{ flow, outcome: "abandoned", duration_ms: expect.any(Number), with_comment: false }]);
});
it('#143 abandon with a typed comment: with_comment is false', async () => {
  await form({ kind: "add" }, "Private unsaved comment");
  await unmount();
  expect(flowEvents()).toEqual([{ flow: "cash_new", outcome: "abandoned", duration_ms: expect.any(Number), with_comment: false }]);
  expect(h.add).not.toHaveBeenCalled();
});

// Standard wave B (AC50, B1): the rename field is the Field primitive, so the walk meets a `Field` element carrying
// `data-cash-name-field` and the editor's own `onChange`, which the primitive puts on its input unchanged.
const nameField = (n: Node) => n.type === "input" || "data-cash-name-field" in n.props;
async function renameEditor(name = "Private renamed name") {
  const { CashName } = await import("../../src/app/(app)/transakcje/[id]/cash-name");
  let tree = render(() => CashName({ row }));
  (tree.props.onClick as () => void)();
  tree = render(() => CashName({ row }));
  const editor = tree.type as (props: { row: RowView; onDone: () => void }) => ReactElement;
  // NameEditor is a newly mounted child, with its own hook state.
  await unmount();
  const component = () => editor(tree.props as { row: RowView; onDone: () => void });
  const result = render(component);
  change(find(result, nameField), name);
  return { component, tree: render(component) };
}
it.each(['Private renamed name', ' \t '])('#143 cash_rename %j: waits for successful persistence, emits one action, never the name or row id', async (name) => {
  let resolve!: (value: RenameOutcome) => void;
  h.rename.mockReturnValue(new Promise<RenameOutcome>((done) => { resolve = done; }));
  const view = await renameEditor(name);
  const pending = submit(view.tree);
  expect(h.rename).toHaveBeenCalledOnce();
  expect(renames()).toEqual([]);
  resolve({ ok: true });
  await pending;
  expect(renames()).toEqual([["detail_action", { action: "cash_rename" }]]);
  expect(JSON.stringify(h.track.mock.calls)).not.toContain(row.id);
  expect(JSON.stringify(h.track.mock.calls)).not.toContain("Private renamed name");
});
it.each(['refused', 'thrown', 'cancelled', 'invalid'] as const)('#143 cash_rename: %s rename sends no action', async (outcome) => {
  const view = await renameEditor();
  if (outcome === 'cancelled') (find(view.tree, (n) => "data-cash-name-cancel" in n.props).props.onClick as () => void)();
  else {
    if (outcome === 'refused') h.rename.mockResolvedValue({ ok: false, error: "Invented refusal" });
    if (outcome === 'thrown') h.rename.mockRejectedValue(new Error("Invented network error"));
    if (outcome === 'invalid') change(find(view.tree, nameField), 'x'.repeat(81));
    await submit(outcome === 'invalid' ? render(view.component) : view.tree);
  }
  await unmount();
  expect(renames()).toEqual([]);
  if (outcome === 'invalid' || outcome === 'cancelled') expect(h.rename).not.toHaveBeenCalled();
});

async function tabClick(path = h.path, eventProps = {}) {
  const { TabBar } = await import("../../src/components/tab-bar");
  const outer = TabBar();
  const fallback = outer.props.fallback as ReactElement<{ month: string | null }>;
  const bar = (fallback.type as (props: { month: string | null }) => ReactNode)(fallback.props);
  const tab = find(bar, (n) => n.props.href === path);
  const event = { button: 0, defaultPrevented: false, preventDefault: vi.fn(), ...eventProps };
  (tab.props.onClick as (e: unknown) => void)(event);
  return event;
}
for (const taken of [false, true]) {
  it.each([[0, '0'], [1, '1-200'], [200, '1-200'], [201, '201-600'], [600, '201-600'], [601, '600+']] as const)(
    `#142 pre-move scroll %i → %s (screen takes re-tap=${taken})`, async (scrollY, scrolled_before) => {
      Object.assign(win, { scrollY });
      h.taken.mockImplementation(() => {
        // A screen-owned reload can move the scroll before the tab handler resumes.
        if (taken) Object.assign(win, { scrollY: 0 });
        return taken;
      });
      await tabClick();
      expect(h.track).toHaveBeenCalledExactlyOnceWith('screen_viewed', { screen: '/transakcje', via: 'tab_retap', scrolled_before });
      expect(h.openTab).not.toHaveBeenCalled();
      expect((win as EventTarget & { scrollY: number }).scrollY).toBe(0);
    },
  );
}
it.each(['/', '/miesiac', '/wiecej'])('#142 same-screen re-tap uses the route template %s', async (path) => {
  h.path = path;
  await tabClick();
  expect(h.track).toHaveBeenCalledExactlyOnceWith('screen_viewed', { screen: path, via: 'tab_retap', scrolled_before: '0' });
});
it.each(['in-flight', 'details', 'other-tab', 'modified'] as const)('#142 %s tap does not claim a same-screen re-tap', async (kind) => {
  if (kind === 'in-flight') h.inFlight = true;
  if (kind === 'details') h.path = `/transakcje/${row.id}`;
  await tabClick(kind === 'other-tab' ? '/miesiac' : '/transakcje', kind === 'modified' ? { ctrlKey: true } : {});
  expect(h.track).not.toHaveBeenCalled();
  expect(h.taken).not.toHaveBeenCalled();
  if (kind !== 'modified') expect(h.openTab).toHaveBeenCalledOnce();
});
// usage-events → CZĘŚCI, 2026-11-20: `split` `abandoned` carries `changed`, from the latest render; `saved` does not.
it.each([false, true])('split abandoned carries changed=%s from the last render', async (changed) => {
  const { useUsageFlow } = await import("../../src/lib/usage/actions");
  render(() => useUsageFlow("split", 2, {}, { changed: !changed }));
  render(() => useUsageFlow("split", 2, {}, { changed }));
  await unmount();
  expect(flowEvents()).toEqual([{ flow: "split", outcome: "abandoned", duration_ms: expect.any(Number), steps: "2-5", changed }]);
});
it('split saved does not carry changed', async () => {
  const { useUsageFlow } = await import("../../src/lib/usage/actions");
  const save = render(() => useUsageFlow("split", 2, {}, { changed: true }));
  save({});
  await unmount();
  expect(flowEvents()).toEqual([{ flow: "split", outcome: "saved", duration_ms: expect.any(Number), steps: "2-5" }]);
});
