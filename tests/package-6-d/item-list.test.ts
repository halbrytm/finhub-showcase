/** AC11 on the shared item list of B7 (pin picker) and B8 (drawer „Pozycja”): sections, count,
 * collapsed until a tap, order inside a section, suggestions. React state harness as budget-e2's
 * components test; the browser test owns layout and the real tap. Invented items only. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createElement, type ReactElement, type ReactNode } from "react";
import type { PickerItem } from "@/lib/budget/pin-outcome";
const h = vi.hoisted(() => ({ slots: [] as unknown[], cursor: 0, ctx: new Map<object, unknown[]>() }));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useEffect: () => {},
  useId: () => "test-id",
  // Standard wave B (B1 ruling: „Zrealizowane” is the Expand primitive with `indent={false}`). The primitive's own
  // hooks run under this harness so its real open/closed state is what the tests read: refs keep a slot, callbacks
  // and memos are plain values, and a context reads the provider the walk below is inside.
  useRef: (v: unknown) => { const n = h.cursor++; return (h.slots[n] ??= { current: v }); },
  useCallback: (f: unknown) => f,
  useMemo: (f: () => unknown) => f(),
  useContext: (c: { _currentValue?: unknown }) => { const s = h.ctx.get(c); return s && s.length > 0 ? s[s.length - 1] : c._currentValue; },
  useState: (v: unknown) => {
    const n = h.cursor++;
    if (!(n in h.slots)) h.slots[n] = typeof v === "function" ? (v as () => unknown)() : v;
    return [h.slots[n], (next: unknown) => { h.slots[n] = typeof next === "function" ? (next as (x: unknown) => unknown)(h.slots[n]) : next; }];
  },
}));
const { ItemList } = await import(process.env.FINHUB_P6D_ITEM_LIST ?? "../../src/components/category-drawer/item-list.tsx");
const { ExpandGroup, ExpandItem } = await import("../../src/components/standard/expand.tsx");

type N = ReactElement<Record<string, unknown>>;
function nodes(t: ReactNode): N[] {
  if (Array.isArray(t)) return t.flatMap(nodes);
  if (!t || typeof t !== "object" || !("props" in t)) return [];
  const n = t as N;
  return [n, ...nodes(n.props.children as ReactNode)];
}
/** As `nodes`, but the Expand primitive is drawn (its head and its content, under its context); other components are walked by their children as before. */
function drawn(t: ReactNode): N[] {
  if (Array.isArray(t)) return t.flatMap(drawn);
  if (!t || typeof t !== "object" || !("props" in t)) return [];
  const n = t as N;
  if (n.type === ExpandGroup || n.type === ExpandItem) return [n, ...drawn((n.type as (p: unknown) => ReactNode)(n.props))];
  const type = n.type as unknown as { $$typeof?: symbol; _context?: object } | string;
  if (typeof type === "object" && type !== null && (type.$$typeof === Symbol.for("react.context") || type.$$typeof === Symbol.for("react.provider"))) {
    const context = type._context ?? type;
    const stack = h.ctx.get(context) ?? [];
    h.ctx.set(context, stack);
    stack.push(n.props.value);
    try { return [n, ...drawn(n.props.children as ReactNode)]; } finally { stack.pop(); }
  }
  return [n, ...drawn(n.props.children as ReactNode)];
}
function text(t: ReactNode): string {
  if (t === null || t === undefined || typeof t === "boolean") return "";
  if (typeof t === "string" || typeof t === "number") return String(t);
  if (Array.isArray(t)) return t.map(text).join("");
  if (typeof t === "object" && "props" in t) return text((t as N).props.children as ReactNode);
  return "";
}

const it_ = (id: string, name: string, changes: Partial<PickerItem> = {}): PickerItem => ({
  id, name, kind: "wydatek", categoryId: "other", categoryName: "Invented", planYear: 2026, suggestion: false,
  status: "planowana", refundOnly: false, meta: "Invented meta", ...changes,
});
const items: PickerItem[] = [
  it_("e-open-b", "Bałtyk", { status: "zalegla" }),
  it_("e-open-a", "Zegar", { status: "w_trakcie", categoryId: "piece" }),
  it_("e-open-c", "Ćwiczenia", { status: null }),
  it_("e-open-y", "Alpy", { planYear: 2027, status: "planowana" }),
  it_("e-done-z", "Żagle", { status: "zrealizowana" }),
  it_("e-done-a", "Akwarium", { status: "zrealizowana", planYear: 2027 }),
  it_("e-done-p", "Żyrandol", { status: "zrealizowana", categoryId: "piece" }),
  it_("i-open", "Premia", { kind: "wplyw", status: "planowana" }),
  it_("i-done", "Zwrot podatku", { kind: "wplyw", status: "zrealizowana" }),
  it_("s-1", "Propozycja", { suggestion: true, status: null }),
];
const props = (list: PickerItem[] = items, query = "") => ({
  items: list, years: new Set([2026]), categories: new Set(["piece"]), query, onQuery: () => {}, chosenId: null, onChoose: () => {},
});
const render = (p = props()) => { h.cursor = 0; return drawn(ItemList(p)); };
const sections = (ns: N[]) => ns.filter((n) => n.type === "section").map((n) => n.props["aria-label"] as string);
const ids = (ns: N[], label: string) => {
  const sec = ns.find((n) => n.type === "section" && n.props["aria-label"] === label);
  if (!sec) return null;
  // A row is the element carrying the item id; keyed by it (React key) — read keys of the radiogroup's children.
  const group = nodes(sec.props.children as ReactNode).find((n) => n.props.role === "radiogroup")!;
  return (group.props.children as N[]).map((c) => String(c.key));
};
const toggle = (ns: N[]) => ns.find((n) => n.type === "button" && /Zrealizowane/.test(text(n.props.children as ReactNode)));
// The collapsed list: the Expand content holding `data-picker-done`. Closed, it is `inert` (and `visibility: hidden`
// in expand.css for a flush item) — the primitive's form of the former `hidden`; open, it is neither.
const doneBox = (ns: N[]) => {
  const box = ns.find((n) => String(n.props.className ?? "").split(/\s+/).includes("expand-content") && nodes(n.props.children as ReactNode).some((c) => "data-picker-done" in c.props));
  return box === undefined ? undefined : ({ ...box, props: { ...box.props, hidden: box.props.inert === true } } as N);
};

beforeEach(() => { h.slots = []; h.cursor = 0; vi.stubGlobal("React", { createElement }); });

describe("AC11 two sections: OTWARTE, then Zrealizowane · n collapsed", () => {
  it("OTWARTE sections first, then the Zrealizowane control, then suggestions unchanged", () => {
    const ns = render();
    const all = render();
    // Document order of the open sections, the toggle and the suggestions.
    const order = all.filter((n) => (n.type === "section") || n === toggle(all)).map((n) =>
      n.type === "section" ? (n.props["aria-label"] as string) : "TOGGLE");
    const openIdx = order.findIndex((o) => /^Otwarte/i.test(o));
    const toggleIdx = order.indexOf("TOGGLE");
    const propIdx = order.findIndex((o) => /^Propozycje/.test(o));
    expect(openIdx).toBe(0);
    expect(toggleIdx).toBeGreaterThan(order.findLastIndex((o) => /^Otwarte/i.test(o)));
    expect(propIdx).toBeGreaterThan(toggleIdx);
    expect(sections(ns).filter((s) => /^Otwarte/i.test(s)).length).toBe(2);
  });
  it("the OTWARTE heading reads OTWARTE (frame B7c: „OTWARTE · WYDATKI (WPŁYWY NIŻEJ)”)", () => {
    const ns = render();
    const headings = ns.filter((n) => n.type === "h2").map((n) => text(n.props.children as ReactNode).toUpperCase());
    expect(headings[0]).toBe("OTWARTE · WYDATKI (WPŁYWY NIŻEJ)");
  });
  it("„Zrealizowane · n” counts every zrealizowana pinnable item, both kinds, not suggestions", () => {
    const t = toggle(render())!;
    expect(text(t.props.children as ReactNode).trim()).toBe("Zrealizowane · 4");
  });
  it("collapsed at first; a tap expands it; a second tap collapses it", () => {
    let ns = render();
    expect(toggle(ns)!.props["aria-expanded"]).toBe(false);
    expect(doneBox(ns)!.props.hidden).toBe(true);
    // B1 ruling: „Zrealizowane” is an Expand with `indent={false}` (flush content).
    expect(String(doneBox(ns)!.props.className)).toContain("expand-content--flush");
    (toggle(ns)!.props.onClick as () => void)();
    ns = render();
    expect(toggle(ns)!.props["aria-expanded"]).toBe(true);
    expect(doneBox(ns)!.props.hidden).toBe(false);
    (toggle(ns)!.props.onClick as () => void)();
    expect(doneBox(render())!.props.hidden).toBe(true);
  });
  it("only non-zrealizowana items in OTWARTE (planowana, w trakcie, zaległa, no status); only zrealizowana under Zrealizowane", () => {
    const ns = render();
    const open = [...(ids(ns, "Otwarte · wydatki") ?? []), ...(ids(ns, "Otwarte · wpływy") ?? [])];
    expect(open.sort()).toEqual(["e-open-a", "e-open-b", "e-open-c", "e-open-y", "i-open"]);
    const done = [...(ids(ns, "Zrealizowane · wydatki") ?? []), ...(ids(ns, "Zrealizowane · wpływy") ?? [])];
    expect(done.sort()).toEqual(["e-done-a", "e-done-p", "e-done-z", "i-done"]);
  });
  // Names chosen so that each rule changes the order: by name alone Zegar and Żyrandol would come later.
  it("order inside each section is today's: the piece's category first, then plan year, then name (pl)", () => {
    const ns = render();
    expect(ids(ns, "Otwarte · wydatki")).toEqual(["e-open-a", "e-open-b", "e-open-c", "e-open-y"]);
    expect(ids(ns, "Zrealizowane · wydatki")).toEqual(["e-done-p", "e-done-z", "e-done-a"]);
  });
  it("no zrealizowana item: no Zrealizowane control at all", () => {
    const ns = render(props(items.filter((i) => i.status !== "zrealizowana")));
    expect(toggle(ns)).toBeUndefined();
  });
  it("only zrealizowana items: no OTWARTE section, the control alone (collapsed)", () => {
    const ns = render(props(items.filter((i) => i.status === "zrealizowana")));
    expect(sections(ns).filter((s) => /^Otwarte/i.test(s))).toEqual([]);
    expect(toggle(ns)!.props["aria-expanded"]).toBe(false);
  });
  it("a search filters both sections and the count", () => {
    // „yra”: only Żyrandol (zrealizowana) contains it.
    const ns = render(props(items, "yra"));
    expect(text(toggle(ns)!.props.children as ReactNode).trim()).toBe("Zrealizowane · 1");
    expect(sections(ns).filter((s) => /^Otwarte/i.test(s))).toEqual([]);
  });
});
