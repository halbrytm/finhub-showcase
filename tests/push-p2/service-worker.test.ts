/**
 * #148 P2 — `public/sw.js` in isolation (spec §4.2 „Tap opens”, §7, AC19; brief: „push → notification
 * with data.path/kind; click → focus + navigate or open; refused paths”). The script is evaluated in a
 * fresh `node:vm` context with a stand-in `self`; nothing is registered in any browser and nothing leaves
 * the process. Expectations are written from the spec and the brief, not from the script.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";

const SOURCE = readFileSync(fileURLToPath(new URL("../../public/sw.js", import.meta.url)), "utf8");
const ORIGIN = "https://finhub.invented.example";

interface FakeWindow { url: string; focus: () => Promise<FakeWindow | null>; navigate: (url: string) => Promise<FakeWindow | null> }

type WindowSpec = [url: string, behaviour?: { navigate?: "ok" | "null" | "reject" }];

/** A worker whose `clients.matchAll` answers with windows at `open`, each logging into this worker. */
function worker(open: WindowSpec[] = []) {
  const options: { windows: FakeWindow[] } = { windows: [] };
  const handlers = new Map<string, (event: unknown) => void>();
  const shown: { title: string; options: { body: string; data: { path: unknown; kind: unknown } } }[] = [];
  const opened: string[] = [];
  const navigated: string[] = [];
  const focused: string[] = [];
  const self = {
    location: { origin: ORIGIN, href: `${ORIGIN}/sw.js` },
    addEventListener: (type: string, handler: (event: unknown) => void) => { handlers.set(type, handler); },
    skipWaiting: () => Promise.resolve(),
    registration: { showNotification: async (title: string, opts: never) => { shown.push({ title, options: opts }); } },
    clients: {
      claim: () => Promise.resolve(),
      matchAll: async () => options.windows ?? [],
      openWindow: async (url: string) => { opened.push(url); return null; },
    },
  };
  runInNewContext(SOURCE, { self, URL, Promise, console });
  const waits: Promise<unknown>[] = [];
  const fire = async (type: string, event: Record<string, unknown>) => {
    const handler = handlers.get(type);
    if (!handler) throw new Error(`no ${type} handler`);
    handler({ ...event, waitUntil: (p: Promise<unknown>) => { waits.push(p); } });
    await Promise.all(waits.splice(0));
  };
  const window = (url: string, behaviour: { navigate?: "ok" | "null" | "reject" } = {}): FakeWindow => {
    const w: FakeWindow = {
      url,
      focus: async () => { focused.push(url); return w; },
      navigate: async (target: string) => {
        if (behaviour.navigate === "reject") throw new TypeError("not controlled");
        navigated.push(target);
        return behaviour.navigate === "null" ? null : w;
      },
    };
    return w;
  };
  options.windows = open.map(([url, behaviour]) => window(url, behaviour));
  const push = (data: unknown) => fire("push", { data: data === undefined ? null : { json: () => (typeof data === "string" ? JSON.parse(data) : data) } });
  const click = async (data: unknown) => {
    let closed = false;
    await fire("notificationclick", { notification: { data, close: () => { closed = true; } } });
    return closed;
  };
  return { handlers, shown, opened, navigated, focused, push, click, window };
}

const fragment = (url: string) => new URL(url).hash;
const sameOrigin = (url: string) => new URL(url, ORIGIN).origin === ORIGIN;

describe("§7 push → a notification, always", () => {
  it("registers install, activate, push and notificationclick — and no fetch handler (no caching)", () => {
    expect([...worker().handlers.keys()].sort()).toEqual(["activate", "install", "notificationclick", "push"]);
  });
  it("shows the payload's title and body, with data.path and data.kind", async () => {
    const w = worker();
    await w.push({ title: "FinHub", body: "Duży wydatek: −1 500,00 zł · Invented", path: "/transakcje/inv-1", kind: "large_spend" });
    expect(w.shown).toEqual([{ title: "FinHub", options: expect.objectContaining({
      body: "Duży wydatek: −1 500,00 zł · Invented", data: { path: "/transakcje/inv-1", kind: "large_spend" } }) }]);
  });
  it("a push with no payload, unreadable JSON or a missing title still shows a FinHub notification", async () => {
    for (const data of [undefined, "not json", JSON.stringify(null), JSON.stringify([1]), JSON.stringify({ body: "Invented" })]) {
      const w = worker();
      if (data === "not json") {
        const handler = w.handlers.get("push")!; let done: Promise<unknown> = Promise.resolve();
        handler({ data: { json: () => { throw new SyntaxError("x"); } }, waitUntil: (p: Promise<unknown>) => { done = p; } });
        await done;
      } else await w.push(data);
      expect(w.shown, String(data)).toHaveLength(1);
      expect(w.shown[0]!.title).toBe("FinHub");
    }
  });
  it("keeps no refused path and no unknown kind in the notification's data", async () => {
    const w = worker();
    await w.push({ title: "FinHub", body: "Invented", path: "https://evil.invented.example/", kind: "evil" });
    expect(w.shown[0]!.options.data).toEqual({ path: null, kind: null });
  });
});

describe("AC19 a tap opens the notification's screen", () => {
  it("an open FinHub window is focused and navigated to the path, with #powiadomienie=<kind>; nothing new opens", async () => {
    const w2 = worker([[`${ORIGIN}/miesiac`]]);
    const closed = await w2.click({ path: "/transakcje?bez_kategorii=1", kind: "new_rows" });
    expect(closed).toBe(true);
    expect(w2.focused).toEqual([`${ORIGIN}/miesiac`]);
    expect(w2.navigated).toEqual([`${ORIGIN}/transakcje?bez_kategorii=1#powiadomienie=new_rows`]);
    expect(w2.opened).toEqual([]);
  });
  it("with no window open, the path opens in a new one; without a kind the marker is bare", async () => {
    const w = worker();
    await w.click({ path: "/wiecej/polaczenia" });
    expect(w.opened).toEqual([`${ORIGIN}/wiecej/polaczenia#powiadomienie`]);
    const w2 = worker();
    await w2.click({ path: "/", kind: "not-a-kind" });
    expect(w2.opened).toEqual([`${ORIGIN}/#powiadomienie`]);
  });
  it("a window of another origin is neither focused nor navigated; FinHub opens in a new window", async () => {
    const w = worker([["https://other.invented.example/page"]]);
    await w.click({ path: "/miesiac?miesiac=2026-09", kind: "month_ready" });
    expect(w.navigated).toEqual([]);
    expect(w.focused).toEqual([]);
    expect(w.opened).toEqual([`${ORIGIN}/miesiac?miesiac=2026-09#powiadomienie=month_ready`]);
  });
  it("a window that cannot be navigated (navigate rejects, or resolves null) falls back to opening the path", async () => {
    for (const navigate of ["reject", "null"] as const) {
      const w = worker([[`${ORIGIN}/`, { navigate }]]);
      await w.click({ path: "/wiecej", kind: "broken" });
      expect(w.opened, navigate).toEqual([`${ORIGIN}/wiecej#powiadomienie=broken`]);
    }
  });
});

describe("AC19 refused paths: only app-relative paths of this origin are ever opened", () => {
  const REFUSED: unknown[] = [
    "https://evil.invented.example/x", "http://evil.invented.example", `${ORIGIN}/transakcje`, // absolute, even our own
    "//evil.invented.example/x", "///evil.invented.example", "javascript:alert(1)", "JaVaScRiPt:alert(1)",
    "data:text/html,x", "/\\evil.invented.example", "\\\\evil.invented.example", "/x\\y",
    " /transakcje", "/trans akcje", "/transakcje\n", "/\t/evil.invented.example", "/\n/evil.invented.example", "/x\u0000",
    "transakcje", "", null, 42, {}, ["/"],
  ];
  it("with a FinHub window open: it is focused as it is and never navigated", async () => {
    for (const path of REFUSED) {
      const w = worker([[`${ORIGIN}/miesiac`]]);
      await w.click({ path, kind: "large_spend" });
      expect(w.navigated, JSON.stringify(path)).toEqual([]);
      expect(w.opened, JSON.stringify(path)).toEqual([]);
      expect(w.focused, JSON.stringify(path)).toEqual([`${ORIGIN}/miesiac`]);
    }
  });
  it("with no window: FinHub opens at its start, never at the refused target", async () => {
    for (const path of REFUSED) {
      const w = worker();
      await w.click({ path, kind: "large_spend" });
      expect(w.opened, JSON.stringify(path)).toHaveLength(1);
      expect(sameOrigin(w.opened[0]!), JSON.stringify(path)).toBe(true);
      expect(new URL(w.opened[0]!, ORIGIN).pathname, JSON.stringify(path)).toBe("/");
    }
  });
  it("a notification with no data, or data that is not an object, is treated as refused", async () => {
    for (const data of [undefined, null, "/transakcje", 7]) {
      const w = worker();
      const closed = await w.click(data);
      expect(closed).toBe(true);
      expect(w.opened.map((u) => new URL(u, ORIGIN).pathname)).toEqual(["/"]);
    }
  });
  it("every URL the worker navigates to or opens, across accepted and refused paths, is on its own origin", async () => {
    const all: string[] = [];
    for (const path of [...REFUSED, "/", "/transakcje/inv?x=1", "/a/b#own-fragment", "/%2F%2Fevil.invented.example"]) {
      for (const windows of [[], [[`${ORIGIN}/`]]] as WindowSpec[][]) {
        const w = worker(windows);
        await w.click({ path, kind: "deadline" });
        all.push(...w.opened, ...w.navigated);
      }
    }
    expect(all.length).toBeGreaterThan(0);
    for (const url of all) expect(sameOrigin(url), url).toBe(true);
  });
  it("a path carrying its own fragment keeps it", async () => {
    const w = worker();
    await w.click({ path: "/a#own", kind: "deadline" });
    expect(fragment(w.opened[0]!)).toBe("#own");
  });
});
