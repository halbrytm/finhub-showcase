/**
 * #120 part B, the helpers in `src/lib/usage/` (`actions.ts`, `search.ts`), from `.ai/design/usage-events.md`
 * §0 and §2 — not from the code:
 *  - §2 `repeated_tap`: "three or more taps on one tappable element within 1 s"; "Elements without a
 *    `data-track` name are not counted"; `target` is the data-track name, never the text (B4);
 *  - §0 action properties: `scrolled_before` bucket, `ms_since_ready`, `tap_zone` top|middle|bottom third
 *    "from the tap's y only";
 *  - §2 `app_opened.hours_since_last` bucket;
 *  - §2 `search_settled`: never the text — only `length` bucket, `starts_with_hash`, `results`, `filters_active`.
 * `track` (part A) is replaced by a spy, so nothing is sent anywhere; no DOM library: the few browser
 * globals the helpers read are invented stand-ins.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ track: vi.fn() }));
vi.mock("../../src/lib/usage/client", () => ({ track: mocks.track }));

class FakeElement {
  parentElement: FakeElement | null = null;
  scrollHeight = 0;
  clientHeight = 0;
  scrollTop = 0;
  constructor(public attrs: Record<string, string> = {}, public text = "") {}
  getAttribute(name: string) { return this.attrs[name] ?? null; }
  closest(selector: string): FakeElement | null {
    if (selector !== "[data-track]") throw new Error(`unexpected selector ${selector}`);
    if (this.attrs["data-track"] !== undefined) return this;
    return this.parentElement === null ? null : this.parentElement.closest(selector);
  }
}

let clock = 0;
let listener: ((event: unknown) => void) | null = null;
const win = { scrollY: 0, innerHeight: 900, location: { pathname: "/transakcje/filtry" } };

beforeEach(() => {
  vi.resetModules();
  mocks.track.mockReset();
  clock = 10_000;
  listener = null;
  win.scrollY = 0;
  win.location.pathname = "/transakcje/filtry";
  vi.stubEnv("NEXT_PUBLIC_POSTHOG_KEY", "phc_test_invented");
  vi.stubGlobal("Element", FakeElement);
  vi.stubGlobal("window", win);
  vi.stubGlobal("getComputedStyle", () => ({ overflowY: "visible" }));
  vi.stubGlobal("document", {
    addEventListener: (type: string, fn: (event: unknown) => void, capture: boolean) => {
      expect(type).toBe("click");
      expect(capture).toBe(true);
      listener = fn;
    },
    removeEventListener: () => { listener = null; },
  });
  vi.spyOn(performance, "now").mockImplementation(() => clock);
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Network forbidden"); }));
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
function tapAt(target: FakeElement, atMs: number, clientY = 450, detail = 1) {
  clock = atMs;
  listener!({ target, clientY, detail });
}
const calls = (name: string) => mocks.track.mock.calls.filter(([event]) => event === name);

async function listening() {
  const actions = await import("../../src/lib/usage/actions");
  const stop = actions.listenForActions();
  expect(listener).not.toBeNull();
  return { actions, stop };
}

it("B4: three taps on one data-track element within 1 s send one repeated_tap with its data-track name and the screen, never its text", async () => {
  await listening();
  const clear = new FakeElement({ "data-track": "filters-clear" }, "Wyczyść Invented-Secret-Text");
  tapAt(clear, 10_000);
  tapAt(clear, 10_300);
  tapAt(clear, 10_600);
  await flush();
  expect(calls("repeated_tap")).toHaveLength(1);
  const [, props] = calls("repeated_tap")[0]!;
  expect(props).toMatchObject({ target: "filters-clear", screen: "/transakcje/filtry" });
  expect(JSON.stringify(mocks.track.mock.calls)).not.toContain("Invented-Secret-Text");
  expect(JSON.stringify(mocks.track.mock.calls)).not.toContain("Wyczyść");
});

it("B4: a tap on a child of the data-track element counts for that element", async () => {
  await listening();
  const button = new FakeElement({ "data-track": "month-next" });
  const icon = new FakeElement({});
  icon.parentElement = button;
  tapAt(icon, 10_000);
  tapAt(button, 10_200);
  tapAt(icon, 10_400);
  await flush();
  expect(calls("repeated_tap").map(([, p]) => p.target)).toEqual(["month-next"]);
});

it("B4: two quick taps send nothing", async () => {
  await listening();
  const clear = new FakeElement({ "data-track": "filters-clear" });
  tapAt(clear, 10_000);
  tapAt(clear, 10_100);
  await flush();
  expect(calls("repeated_tap")).toHaveLength(0);
});

it("B4: three taps spread across 1.2 s send nothing", async () => {
  await listening();
  const clear = new FakeElement({ "data-track": "filters-clear" });
  tapAt(clear, 10_000);
  tapAt(clear, 10_600);
  tapAt(clear, 11_200);
  await flush();
  expect(calls("repeated_tap")).toHaveLength(0);
});

it("B4: three taps alternating between two elements, or on an element with no data-track, send nothing", async () => {
  await listening();
  const a = new FakeElement({ "data-track": "month-prev" });
  const b = new FakeElement({ "data-track": "month-next" });
  tapAt(a, 10_000);
  tapAt(b, 10_100);
  tapAt(a, 10_200);
  const plain = new FakeElement({});
  tapAt(plain, 10_300);
  tapAt(plain, 10_400);
  tapAt(plain, 10_500);
  await flush();
  expect(calls("repeated_tap")).toHaveLength(0);
});

it("§0: tap_zone is the third of the viewport the tap's y falls in", async () => {
  const { actions } = await listening();
  const button = new FakeElement({ "data-track": "undo" });
  const zoneAt = (y: number) => { tapAt(button, (clock += 2_000), y); return actions.actionContext().tap_zone; };
  expect(zoneAt(50)).toBe("top");
  expect(zoneAt(299)).toBe("top");
  expect(zoneAt(301)).toBe("middle");
  expect(zoneAt(599)).toBe("middle");
  expect(zoneAt(601)).toBe("bottom");
  expect(zoneAt(899)).toBe("bottom");
});

it("§0: scrolled_before is the bucket of the window's scroll when the tap came, ms_since_ready the time since the screen was ready", async () => {
  const { actions } = await listening();
  clock = 20_000;
  actions.screenReady();
  win.scrollY = 650;
  tapAt(new FakeElement({ "data-track": "undo" }), 21_234);
  expect(actions.actionContext()).toMatchObject({ scrolled_before: "600+", ms_since_ready: 1_234 });
  win.scrollY = 0;
  tapAt(new FakeElement({}), 22_000);
  expect(actions.actionContext()).toMatchObject({ scrolled_before: "0", ms_since_ready: 2_000 });
  win.scrollY = 150;
  tapAt(new FakeElement({}), 22_001);
  expect(actions.actionContext().scrolled_before).toBe("1-200");
});

it("§0: an action event carries the tap's three ergonomics measures with its own properties", async () => {
  const { actions } = await listening();
  clock = 30_000;
  actions.screenReady();
  tapAt(new FakeElement({ "data-track": "sort-option" }), 30_500, 800);
  actions.trackAction("sort_chosen", { sort: "kategorie" });
  expect(mocks.track).toHaveBeenLastCalledWith("sort_chosen", {
    sort: "kategorie", scrolled_before: "0", ms_since_ready: 500, tap_zone: "bottom",
  });
});

it("without a project key the listener is not installed and nothing is sent", async () => {
  vi.stubEnv("NEXT_PUBLIC_POSTHOG_KEY", "");
  const actions = await import("../../src/lib/usage/actions");
  actions.listenForActions();
  expect(listener).toBeNull();
  actions.trackOpen("cold", 100);
  expect(mocks.track).not.toHaveBeenCalled();
});

it("§2 app_opened: hours_since_last is absent on the first open and a bucket afterwards; unavailable storage still sends the open", async () => {
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) });
  const now = vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-10-17T08:00:00Z"));
  const actions = await import("../../src/lib/usage/actions");
  actions.trackOpen("cold", 812);
  expect(mocks.track).toHaveBeenLastCalledWith("app_opened", { kind: "cold", ready_ms: 812 });
  now.mockReturnValue(Date.parse("2026-10-17T10:30:00Z"));
  actions.trackOpen("resume", 0);
  expect(mocks.track).toHaveBeenLastCalledWith("app_opened", { kind: "resume", ready_ms: 0, hours_since_last: "1-6" });
  now.mockReturnValue(Date.parse("2026-10-19T10:30:00Z"));
  actions.trackOpen("resume", 0);
  expect(mocks.track.mock.calls.at(-1)![1]).toMatchObject({ hours_since_last: "24+" });
  vi.stubGlobal("localStorage", { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } });
  actions.trackOpen("cold", 5);
  expect(mocks.track).toHaveBeenLastCalledWith("app_opened", { kind: "cold", ready_ms: 5 });
});

it("§2 search_settled: only the length bucket, the # flag and the counts as buckets — never the typed text — and once per settled query", async () => {
  await listening();
  const search = await import("../../src/lib/usage/search");
  tapAt(new FakeElement({}), 10_000, 100);
  search.noteSearch("Invented Merchant Zq");
  search.settleSearch("Invented Merchant Zq", 3, 0);
  search.settleSearch("Invented Merchant Zq", 3, 0);
  search.noteSearch("#proj");
  search.settleSearch("#proj", 0, 2);
  search.noteSearch("ab");
  search.settleSearch("something else", 7, 0);
  const sent = calls("search_settled").map(([, p]) => p);
  expect(sent).toHaveLength(2);
  expect(sent[0]).toMatchObject({ length: "9+", starts_with_hash: false, results: "2-5", filters_active: "0" });
  expect(sent[1]).toMatchObject({ length: "4-8", starts_with_hash: true, results: "0", filters_active: "2-5" });
  expect(JSON.stringify(mocks.track.mock.calls)).not.toMatch(/Invented|Merchant|Zq|proj/);
});

it("§2 search_settled: an empty or blank query is not a search", async () => {
  await listening();
  const search = await import("../../src/lib/usage/search");
  search.noteSearch("");
  search.settleSearch("", 4, 0);
  search.noteSearch("   ");
  search.settleSearch("   ", 4, 0);
  expect(calls("search_settled")).toHaveLength(0);
});
