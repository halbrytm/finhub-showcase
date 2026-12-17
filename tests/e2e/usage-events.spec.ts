/**
 * Usage events, #120 part B (`.ai/design/usage-events.md` §0, §2; brief `.ai/review/posthog-120b-impl.md` B1–B4):
 * what the screens send, read from the bodies the browser posts to `/ingest/**`. Only a browser can show these: the
 * tap, the client navigation, Back, the 250 ms search pause, a full reload.
 *
 * Runs only against a build with a dummy, invented key: `npx playwright test -c tests/e2e/usage.playwright.config.ts`
 * (that config builds with `NEXT_PUBLIC_POSTHOG_KEY=phc_test_invented`). In the main suite, with no key, every test
 * here is skipped. Nothing leaves the machine: every request to `/ingest/**` is answered here and never reaches the
 * app's relay, every request to a posthog.com host is aborted, and `navigator.sendBeacon` is pointed at `fetch` in the
 * page (test-only, `addInitScript`) so a beacon on unload cannot slip past `page.route`. The same init script makes
 * `navigator.webdriver` read `false`: posthog-js otherwise treats the automated browser as a bot and sends nothing.
 * Compression is not switched off: the bodies are decoded here (gzip, or posthog's base64 form; WebKit's arrive as
 * plain JSON), and a body that does not decode fails the test.
 *
 * Every value is invented. Each file's `beforeAll` resets the household; this file leaves its rows to the next reset.
 */
import { chromium, expect, test, type Page } from "@playwright/test";
import { gunzipSync } from "node:zlib";
import {
  BUILD_HAS_VAPID_KEY, STATE_PATHS, bankRow, categoryScreen, category, choose, connect, fixtures, gotoHydrated, inventedEndpoint,
  longPress, newSince, monthsBack, previousMonth, reloadHydrated, resetHousehold, row, scrollAsMember, seedSavingsFrames, setClosed,
  stubPush, swipe, warsawToday, cashRow,
} from "./_support";
import { seedPlanFrame } from "./_support/plan";
import { isRouteTemplate } from "../../supabase/functions/_shared/usage/routes.ts";

test.skip(!process.env.NEXT_PUBLIC_POSTHOG_KEY, "needs a build with a dummy NEXT_PUBLIC_POSTHOG_KEY");

const sql = connect();
test.use({ storageState: STATE_PATHS.member, locale: "pl-PL", timezoneId: "Europe/Warsaw" });
test.afterAll(async () => { await sql.end(); });

const token = crypto.randomUUID().slice(0, 8);
const tok = token.slice(0, 4);
const today = warsawToday();
const CURRENT = today.slice(0, 7);
const PAST = previousMonth(CURRENT);
/** A past, open month with one uncategorised row: the earliest month the app shows (January 2026; an earlier
 * `?miesiac=` falls back to it), so its ‹ is disabled. */
const GAP_MONTH = "2026-01";
const AFTER_GAP = "2026-02";

const S = {
  // Its own tag, not the run's token: the profile name is every event's distinct_id by design (§0 "Person"), and
  // the audit forbids the token in any body.
  person: `Personatest ${crypto.randomUUID().slice(24, 30)}`,
  catA: `Invented usage A ${token}`,
  catB: `Invented usage B ${token}`,
  searchText: `qz${tok}`,
  searchRow: `Invented qz${tok} shop`,
  description: `Invented description ${token}`,
  catRow: `Invented catrow ${token}`,
  unc1: `Invented uncat one ${token}`,
  unc2: `Invented uncat two ${token}`,
  imported: `Invented imported ${token}`,
  detail: `Invented detail ${token}`,
  past: `Invented past ${token}`,
  gap: `Invented gap ${token}`,
  comment: `Invented comment ${token}`,
  cashNote: `Invented cash note ${token}`,
};
/** #229 adversarial seeds (verifier): distinctive strings that must never appear in any body. */
const ADV = {
  urlMerchant: `https://zq${tok}.example.invalid/transakcje/zz${tok}?q=leak${tok}`,
  slugCategory: `nieskat zq${tok}`,
  ctxRow: `Invented ctx ${token}`,
  cashDel: `Invented cashdel ${token}`,
  typed: `qtyped${tok}`,
  utm: `utmzq${tok}`,
  newCategory: `Invented admin ${token}`,
  renamed: `Invented renamed ${token}`,
};
/** Amounts the #229 seeds show: 49,99 EUR, 1 234,56 zł, 77,77 zł (as text; the raw minor units are checked with
 * number boundaries in `audit`). */
const ADV_AMOUNTS = ["49,99", "1 234,56", "1\u00a0234,56", "1234,56", "77,77"];
/** The ctx row's date: three days back when that stays in this month (so the list's default month shows it), else today. */
const CTX_AGE = Number(today.slice(8, 10)) > 3 ? 3 : 0;
const CTX_DATE = `${CURRENT}-${String(Number(today.slice(8, 10)) - CTX_AGE).padStart(2, "0")}`;
/** §2 „Transaction context” of the ctx row, from §2's own buckets: in, <50, foreign, the slug of its colour group (not
 * its slug-like name), bank, not pending, its age. `tx_new` is checked per screen. */
const CTX = { tx_direction: "in", tx_amount: "<50", tx_foreign: true, tx_group: "auto", tx_source: "bank", tx_pending: false, tx_age_days: CTX_AGE === 3 ? "3-7" : "0" };
/** Amounts as the screens show them; none may appear in a body. */
const AMOUNTS = ["987,65", "432,10", "555,55", "12,34", "321,00"];
const ids: Record<string, string> = {};

/** The file's own rows, on a reset household. Run again by a test that resets the household for its own seed
 * (Savings S4), so the tests after it find these rows: without that, „Package 6 C usage” and every later test that
 * reads `S` found an empty list in a full run and passed alone (#229 verifier, 2026-11-06). */
async function seedFile(): Promise<void> {
  await resetHousehold();
  const f = fixtures();
  await sql`insert into public.member_profiles (user_id, display_name) values (${f.member.id}, ${S.person})
    on conflict (user_id) do update set display_name = excluded.display_name`;
  ids.catA = await category(sql, S.catA, { group: "dom" });
  ids.catB = await category(sql, S.catB, { group: "dom" });
  ids.search = await bankRow(sql, S.searchRow, { amount: 98765, description: S.description, categoryId: ids.catA, categorySource: "merchant" });
  ids.catRow = await bankRow(sql, S.catRow, { amount: 43210, categoryId: ids.catA, categorySource: "merchant" });
  ids.unc1 = await bankRow(sql, S.unc1, { amount: 1111 });
  ids.unc2 = await bankRow(sql, S.unc2, { amount: 2222 });
  ids.imported = await bankRow(sql, S.imported, { amount: 3333, categoryId: ids.catA, categorySource: "import" });
  ids.detail = await bankRow(sql, S.detail, { amount: 10000, categoryId: ids.catA, categorySource: "manual" });
  ids.past = await bankRow(sql, S.past, { date: `${PAST}-12`, amount: 55555, categoryId: ids.catA, categorySource: "import" });
  ids.gap = await bankRow(sql, S.gap, { date: `${GAP_MONTH}-12`, amount: 4444 });
  // #229 adversarial seeds (verifier): a category named like a slug in another colour group; a 49,99 EUR credit in
  // it, CTX_AGE days old; a merchant that is a URL with an id-like path and a query; a cash entry to delete.
  ids.slugCategory = await category(sql, ADV.slugCategory, { group: "auto" });
  ids.ctx = await bankRow(sql, ADV.ctxRow, { date: CTX_DATE, amount: 4999, direction: "CRDT", currency: "EUR", categoryId: ids.slugCategory, categorySource: "merchant" });
  ids.urlRow = await bankRow(sql, ADV.urlMerchant, { amount: 123456, description: ADV.urlMerchant, counterparty: ADV.urlMerchant });
  ids.cashDel = await cashRow(sql, ADV.cashDel, { amount: 7777 });
}

test.beforeAll(seedFile);

// ---- The interception -------------------------------------------------------------------------------------------

interface Sent { event: string; properties: Record<string, unknown> }

/** §2's events and the properties §2 lists for each; §0 adds the three ergonomics measures to action events. */
const SPEC: Record<string, { action: boolean; props: string[] }> = {
  app_opened: { action: false, props: ["kind", "hours_since_last", "ready_ms", "request_ms", "response_ms", "html_ms", "dom_ms", "dcl_ms", "js_ms", "html_cached"] },
  // „Added 2026-10-24” #146: `notification_kind`, with `via: notification`; #142: `scrolled_before`, with `via: tab_retap`;
  // #116 (2026-12-11): `from_cache`, with `via` tab or link.
  screen_viewed: { action: false, props: ["screen", "from_screen", "via", "ready_ms", "glint_shown", "notification_kind", "scrolled_before", "from_cache"] },
  navigation_slow: { action: false, props: ["screen", "ready_ms"] },
  filters_closed: { action: true, props: ["outcome", "active_after", "kinds", "duration_ms"] },
  sort_chosen: { action: true, props: ["sort"] },
  search_settled: { action: true, props: ["length", "starts_with_hash", "results", "filters_active"] },
  search_result_opened: { action: true, props: ["position"] },
  month_jump: { action: true, props: ["screen", "direction"] },
  select_all_used: { action: true, props: ["selected"] },
  multi_select_ended: { action: true, props: ["outcome", "selected"] },
  category_sheet_closed: { action: true, props: ["sheet", "outcome", "from_screen", "picked_from", "remember_on", "duration_ms"] },
  category_changed: { action: true, props: ["previous_source", "via"] },
  undo_used: { action: true, props: ["action", "seconds_after"] },
  row_swiped: { action: true, props: ["direction", "screen"] },
  detail_action: { action: true, props: ["action"] },
  // „Added 2026-10-24”: `flow_ended` for `balance_update` gains `from`; #143: cash flows gain `with_comment`.
  flow_ended: { action: true, props: ["flow", "outcome", "duration_ms", "steps", "from", "with_comment", "changed"] },
  month_close: { action: true, props: ["outcome"] },
  miesiac_link_opened: { action: true, props: ["target"] },
  more_item_opened: { action: true, props: ["item"] },
  // „Added 2026-10-24” → Savings screen (approved by the owner the same day).
  savings_chart: { action: true, props: ["screen", "action", "months_back"] },
  savings_position_opened: { action: true, props: ["kind", "with_month"] },
  savings_action: { action: true, props: ["action"] },
  // „Added 2026-10-24” → #146 push notifications.
  notifications_enable: { action: true, props: ["outcome"] },
  notification_setting_changed: { action: true, props: ["kind", "on", "mode", "threshold"] },
  repeated_tap: { action: true, props: ["target", "screen"] },
  error_shown: { action: false, props: ["screen", "kind"] },
  // #229 (verifier, 2026-11-06): usage-events.md §2 „Added 2026-11-06 — full coverage”, transcribed from §2.
  budget_month_viewed: { action: false, props: ["plan_state", "month", "via"] },
  home_refreshed: { action: true, props: ["trigger"] },
  home_earlier_toggled: { action: true, props: ["open"] },
  balance_card_shown: { action: true, props: ["card"] },
  banner_action: { action: true, props: ["action", "kind", "level"] },
  search_cleared: { action: true, props: ["results_before"] },
  multi_select_started: { action: true, props: ["via"] },
  selection_cleared: { action: true, props: ["selected"] },
  category_picker_closed: { action: true, props: ["searched", "cleared", "toggles"] },
  budget_detail_toggled: { action: true, props: ["what", "open"] },
  budget_item_deleted: { action: true, props: ["from"] },
  budget_unpinned: { action: true, props: ["piece"] },
  budget_cell_typed: { action: true, props: ["row"] },
  budget_suggestion_decided: { action: true, props: ["decision"] },
  budget_suggestion_jumped: { action: true, props: [] },
  budget_line_setting: { action: true, props: ["setting"] },
  renewal_command_copied: { action: true, props: ["level"] },
  sosna_upload: { action: true, props: ["outcome", "rows"] },
  category_admin: { action: true, props: ["action", "moved"] },
  merchant_admin: { action: true, props: ["action"] },
  balance_position_added: { action: true, props: [] },
  balance_entry_action: { action: true, props: ["action"] },
  notifications_disable: { action: true, props: [] },
  notification_sheet_closed: { action: true, props: ["sheet", "changed"] },
  retry_tapped: { action: true, props: ["screen", "kind"] },
  budget_pinned: { action: true, props: ["mode", "piece", "item_year", "count", "skipped"] },
  budget_one_off_flagged: { action: true, props: ["mode", "on", "count"] },
};
// §2 additions to existing events (#229).
SPEC.category_sheet_closed!.props.push("opened_by");
SPEC.flow_ended!.props.push("abandoned_by", "edit", "hold");
SPEC.month_close!.props.push("from");
/** §2 „Transaction context”: the properties, their values, and the events they go with — nothing else. */
const TX_VALUES: Record<string, readonly unknown[]> = {
  tx_direction: ["out", "in"], tx_amount: ["<50", "50-199", "200-999", "1000+"], tx_foreign: [true, false],
  tx_group: ["codzienne", "dom", "auto", "dzieci", "osobiste", "rozrywka", "platnosci", "nieistotne", "firmowe", "nieskat", "przychody", "oszczednosci", "neutral", "none"],
  tx_source: ["bank", "cash", "sosna"], tx_pending: [true, false], tx_age_days: ["0", "1-2", "3-7", "8-31", "32+"], tx_new: [true, false],
};
const TX_EVENTS = ["detail_action", "flow_ended", "category_sheet_closed", "category_changed", "row_swiped", "undo_used", "budget_pinned", "budget_unpinned", "budget_one_off_flagged"];
for (const name of TX_EVENTS) SPEC[name]!.props.push(...Object.keys(TX_VALUES));
/** §0 „PostHog's own capture”: the five library kinds that may pass. */
const OWN_KINDS = ["$pageview", "$pageleave", "$web_vitals", "$dead_click", "$$heatmap"];
const URL_KEYS = ["$current_url", "$pathname", "$referrer", "$prev_pageview_pathname", "$session_entry_url", "$initial_current_url", "$initial_pathname", "$initial_referrer"];
const ERGONOMICS = ["scrolled_before", "ms_since_ready", "tap_zone"];
const EVERY = ["app_version", "standalone"];
/** posthog's own bookkeeping keys, besides the `$`-prefixed ones. */
const LIBRARY = ["token", "distinct_id"];

function decode(buffer: Buffer): string {
  if (buffer[0] === 0x1f && buffer[1] === 0x8b) return gunzipSync(buffer).toString("utf8");
  const text = buffer.toString("utf8");
  const form = new URLSearchParams(text);
  const data = form.get("data");
  if (data !== null && !text.trimStart().startsWith("[") && !text.trimStart().startsWith("{")) {
    const raw = Buffer.from(data, "base64");
    return raw[0] === 0x1f && raw[1] === 0x8b ? gunzipSync(raw).toString("utf8") : raw.toString("utf8");
  }
  return text;
}

function eventsOf(parsed: unknown): Sent[] {
  if (Array.isArray(parsed)) return parsed as Sent[];
  if (parsed && typeof parsed === "object" && Array.isArray((parsed as { batch?: unknown }).batch)) {
    return (parsed as { batch: Sent[] }).batch;
  }
  return parsed && typeof parsed === "object" ? [parsed as Sent] : [];
}

/** An event's own properties: without posthog's bookkeeping, §0's every-event pair and the ergonomics. */
function own(properties: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(properties).filter(([key]) =>
    !key.startsWith("$") && !key.startsWith("tx_") && !LIBRARY.includes(key) && !EVERY.includes(key) && !ERGONOMICS.includes(key)));
}
/** #229: an event's §2 „Transaction context” properties alone (`own` leaves them out, so the earlier assertions keep
 * reading the properties they were written for). */
function tx(properties: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(properties).filter(([key]) => key.startsWith("tx_")));
}

class Usage {
  bodies: string[] = [];
  undecoded: string[] = [];
  /** #229: POSTs to /ingest whose body page.route could not read — unaudited, so a test may refuse them. */
  unseen: string[] = [];
  all: Sent[] = [];
  constructor(readonly page: Page) {}
  named(name: string): Sent[] { return this.all.filter((e) => e.event === name); }
  props(name: string): Record<string, unknown>[] { return this.named(name).map((e) => own(e.properties)); }
  async until(name: string, count: number): Promise<void> {
    await expect.poll(() => this.named(name).length, { timeout: 20_000, message: `${count} × ${name}` })
      .toBeGreaterThanOrEqual(count);
  }
  /** Longer than posthog's batch interval (3 s), so whatever was tracked has been posted. */
  async settle(): Promise<void> { await this.page.waitForTimeout(4_500); }
  async timing(): Promise<{ taps: number[]; pushes: number[]; pops: number[]; now: number }> {
    return this.page.evaluate(() => ({ ...(window as unknown as { __u: { taps: number[]; pushes: number[]; pops: number[] } }).__u, now: performance.now() }));
  }
}

async function intercept(page: Page): Promise<Usage> {
  const usage = new Usage(page);
  await page.addInitScript(() => {
    // posthog-js drops every capture from a browser whose `navigator.webdriver` is true (its `_is_bot`, unless
    // `opt_out_useragent_filter`), and under Playwright it always is. Test-only: the page reads `false`.
    Object.defineProperty(Navigator.prototype, "webdriver", { configurable: true, get: () => false });
    const u = { taps: [] as number[], pushes: [] as number[], pops: [] as number[] };
    (window as unknown as { __u: typeof u }).__u = u;
    document.addEventListener("click", () => u.taps.push(performance.now()), true);
    window.addEventListener("popstate", () => u.pops.push(performance.now()));
    const push = history.pushState;
    history.pushState = function (...args: Parameters<History["pushState"]>) {
      u.pushes.push(performance.now());
      return push.apply(this, args);
    };
    // A beacon is posted by the browser outside the page's fetch; send it through fetch so page.route answers it.
    Object.defineProperty(navigator, "sendBeacon", {
      configurable: true,
      value: (url: string, data?: BodyInit | null) => {
        // #229 (verifier): posthog-js beacons a Blob; WebKit hands page.route no post data for a Blob body, so the
        // body would go unread. Sent as its bytes instead.
        void (async () => {
          const body = data instanceof Blob ? await data.arrayBuffer() : data ?? null;
          await fetch(url, { method: "POST", body, keepalive: true });
        })();
        return true;
      },
    });
  });
  await page.context().route(/posthog\.com/, (route) => route.abort());
  await page.route("**/ingest/**", async (route) => {
    const request = route.request();
    const buffer = request.postDataBuffer();
    if (request.method() === "POST" && (buffer === null || buffer.length === 0)) usage.unseen.push(new URL(request.url()).pathname);
    if (buffer !== null && buffer.length > 0) {
      let text = "";
      try {
        text = decode(buffer);
        usage.bodies.push(text);
        usage.all.push(...eventsOf(JSON.parse(text)));
      } catch {
        usage.undecoded.push(`${request.method()} ${new URL(request.url()).pathname} (${buffer.length} bytes)`);
      }
    }
    await route.fulfill({ status: 200, contentType: "application/json", body: '{"status":1}' });
  });
  return usage;
}

/** #229: where `value` travels — `event part.key` for each top-level property, `$set` or `$set_once` key holding it. */
function carriers(usage: Usage, value: string): string[] {
  return [...new Set(usage.all.flatMap((e) => (["properties", "$set", "$set_once"] as const).flatMap((part) =>
    Object.entries(((e as unknown as Record<string, Record<string, unknown> | undefined>)[part]) ?? {})
      .filter(([, held]) => JSON.stringify(held ?? null).includes(value))
      .map(([key]) => `${e.event} ${part}.${key}`))))];
}

/** Checks every intercepted body against §0 and the catalogue, whatever the test did. */
function audit(usage: Usage): void {
  expect(usage.undecoded, "every body decodes").toEqual([]);
  // B2: no fixture text, amount or id anywhere in any body…
  const forbidden = [
    S.catA, S.catB, S.searchText, S.searchRow, S.description, S.catRow, S.unc1, S.unc2, S.imported, S.detail, S.past,
    // Every label carries this run's token; `invented-` is the fixture rows' entry_reference prefix. (Not the bare
    // word "invented": the dummy project key, `phc_test_invented`, is in every body by design.)
    S.gap, S.comment, S.cashNote, fixtures().marker, ...Object.values(ids), ...AMOUNTS, `invented-`, token,
    // #229 adversarial seeds: a merchant holding a URL, a category named like a slug, typed text, a utm value.
    // (The campaign value is asserted on its own: it is a finding beyond the ACs, see „#229 adversarial, beyond the ACs”.)
    ...Object.values(ADV).filter((value) => value !== ADV.utm), ...ADV_AMOUNTS,
  ];
  for (const body of usage.bodies) {
    for (const value of forbidden) expect(body.toLowerCase(), `a body carries ${value}`).not.toContain(value.toLowerCase());
    for (const amount of ["98765", "43210", "55555", "32100", "4999", "123456", "7777"]) {
      expect(body, `a body carries amount ${amount}`).not.toMatch(new RegExp(`(?<![0-9A-Za-z.\\-])${amount}(?![0-9A-Za-z.\\-])`));
    }
    expect(body, "a body carries a raw app path").not.toMatch(/\/transakcje\/[0-9a-f]{8}-/);
    expect(body, "a body carries a query").not.toMatch(/[?&](q|miesiac|wroc)=/);
  }
  // …and the member's name only as the identity, never in an event's properties.
  for (const sent of usage.all) {
    if (sent.event === "$identify") continue;
    const rest = Object.fromEntries(Object.entries(sent.properties ?? {}).filter(([key]) =>
      !["distinct_id", "$user_id", "$anon_distinct_id"].includes(key)));
    expect(JSON.stringify(rest), `${sent.event} carries the member's name`).not.toContain(S.person);
  }
  // #229 B: §0 „PostHog's own capture” — the five kinds, each only with route templates, numbers and masked elements.
  for (const sent of usage.all.filter((e) => OWN_KINDS.includes(e.event))) {
    const p = sent.properties ?? {};
    const text = JSON.stringify(sent);
    expect(text, `${sent.event} carries element text`).not.toMatch(/\$el_text|attr__|"title"|text="|href=/);
    for (const key of URL_KEYS) if (key in p) expect(isRouteTemplate(p[key]) || p[key] === "$direct", `${sent.event}.${key} = ${String(p[key])}`).toBe(true);
    for (const key of Object.keys(p)) {
      expect(key.startsWith("$") || ["token", "distinct_id", "navigation_type"].includes(key), `${sent.event}.${key} is not the library's`).toBe(true);
      if (key.startsWith("$session_entry_") || key.startsWith("$initial_") || key.startsWith("utm_")) expect(URL_KEYS, `${sent.event}.${key}`).toContain(key);
    }
    if (sent.event === "$$heatmap") {
      for (const [route, points] of Object.entries(p.$heatmap_data as Record<string, unknown[]>)) {
        expect(isRouteTemplate(route), `$heatmap_data key ${route}`).toBe(true);
        for (const point of points) expect(Object.keys(point as object).sort()).toEqual(["target_fixed", "type", "x", "y"]);
      }
    }
    if (sent.event === "$dead_click") {
      for (const element of (p.$elements ?? []) as Record<string, unknown>[]) expect(Object.keys(element).sort()).toEqual(["nth_child", "nth_of_type", "tag_name"]);
    }
    if (sent.event === "$web_vitals") {
      for (const [key, value] of Object.entries(p)) {
        if (/^\$web_vitals_[A-Z]+_value$/.test(key)) expect(typeof value, key).toBe("number");
        if (/^\$web_vitals_[A-Z]+_event$/.test(key)) for (const dropped of ["attribution", "entries", "id"]) expect(value as object, `${key}.${dropped}`).not.toHaveProperty(dropped);
      }
    }
    for (const person of [(sent as { $set?: object }).$set, (sent as { $set_once?: object }).$set_once]) {
      for (const [key, value] of Object.entries(person ?? {})) if (typeof value === "string" && URL_KEYS.includes(key)) expect(isRouteTemplate(value) || value === "$direct", `${sent.event} person ${key}`).toBe(true);
    }
  }
  // #229 A: §2 „Transaction context” — only on the events it lists, single-row only, valid values, no tx_new on pair/split.
  for (const sent of usage.all.filter((e) => !OWN_KINDS.includes(e.event) && e.event !== "$identify")) {
    const context = tx(sent.properties ?? {});
    if (Object.keys(context).length === 0) continue;
    expect(TX_EVENTS, `${sent.event} carries the transaction context`).toContain(sent.event);
    for (const [key, value] of Object.entries(context)) expect(TX_VALUES[key], `${sent.event}.${key} = ${String(value)}`).toContain(value);
    const p = sent.properties;
    const bulk = p.mode === "bulk" || p.via === "bulk" || (sent.event === "category_sheet_closed" && p.sheet !== "single") || (sent.event === "undo_used" && ["bulk_category", "own_transfer", "balance"].includes(String(p.action)));
    expect(bulk, `${sent.event} is a bulk action with a transaction context`).toBe(false);
    if (sent.event === "flow_ended") {
      expect(["split", "pair", "cash_edit", "cash_delete", "comment"], `flow_ended ${String(p.flow)} carries the context`).toContain(p.flow);
      if (["split", "pair"].includes(String(p.flow))) expect(p, `flow_ended ${String(p.flow)} carries tx_new`).not.toHaveProperty("tx_new");
    }
  }
  // Only §2's events (and the identify call), each with only §2's properties, §0's pair on every one.
  for (const sent of usage.all) {
    if (sent.event === "$identify" || OWN_KINDS.includes(sent.event)) continue;
    const spec = SPEC[sent.event];
    expect(spec, `unexpected event ${sent.event}`).toBeDefined();
    const allowed = [...spec!.props, ...(spec!.action ? ERGONOMICS : []), ...EVERY];
    const keys = Object.keys(sent.properties).filter((key) => !key.startsWith("$") && !LIBRARY.includes(key));
    for (const key of keys) expect(allowed, `${sent.event}.${key} is not in §2`).toContain(key);
    for (const key of EVERY) expect(sent.properties, `${sent.event} lacks ${key}`).toHaveProperty(key);
    if (sent.event === "flow_ended") {
      if (["cash_new", "cash_edit"].includes(String(sent.properties.flow))) {
        expect(typeof sent.properties.with_comment, "cash flow carries the boolean flag").toBe("boolean");
      } else expect(sent.properties).not.toHaveProperty("with_comment");
    }
    if (!spec!.action) for (const key of ERGONOMICS) {
      if (sent.event === "screen_viewed" && sent.properties.via === "tab_retap" && key === "scrolled_before") {
        expect(["0", "1-200", "201-600", "600+"]).toContain(sent.properties.scrolled_before);
      } else expect(sent.properties, `${sent.event} is not an action`).not.toHaveProperty(key);
    }
  }
  // Every screen_viewed after the first in a page names the screen before it.
  let previous: string | null = null;
  for (const sent of usage.named("screen_viewed")) {
    const p = sent.properties;
    if (p.via === "tab_retap") {
      expect(p.screen).toBe(previous);
      continue; // Same-screen re-tap carries no new navigation origin.
    }
    // A notification's tap is a page load (the worker opens or navigates a window), as a reload is.
    if (p.via !== "notification") expect(p.notification_kind, `notification_kind without via notification`).toBeUndefined();
    if (p.via === "reload" || p.via === "notification") expect(p.from_screen).toBeUndefined();
    else expect(p.from_screen, `from_screen of ${String(p.screen)}`).toBe(previous);
    previous = p.screen as string;
  }
  // navigation_slow exactly for the screen changes over 1500 ms.
  const slow = usage.named("screen_viewed").filter((e) => (e.properties.ready_ms as number) > 1500)
    .map((e) => ({ screen: e.properties.screen, ready_ms: e.properties.ready_ms }));
  expect(usage.props("navigation_slow")).toEqual(slow);
}

/** §0: an action caused by a tap carries all three measures. */
function expectErgonomics(sent: Sent): void {
  expect(["0", "1-200", "201-600", "600+"]).toContain(sent.properties.scrolled_before);
  expect(Number.isInteger(sent.properties.ms_since_ready) && (sent.properties.ms_since_ready as number) >= 0).toBe(true);
  expect(["top", "middle", "bottom"]).toContain(sent.properties.tap_zone);
}
const isMs = (value: unknown) => Number.isInteger(value) && (value as number) >= 0;

const nav = (page: Page) => page.getByRole("navigation", { name: "Nawigacja główna" });

/** #228: a cold `app_opened` is `expected` plus only the cold-open stages, each a whole ms ≥ 0 (or the bool). */
const COLD_STAGES = ["request_ms", "response_ms", "html_ms", "dom_ms", "dcl_ms", "js_ms", "html_cached"];
function expectColdOpen(props: Record<string, unknown>, expected: Record<string, unknown>): void {
  const stages = Object.fromEntries(Object.entries(props).filter(([key]) => COLD_STAGES.includes(key)));
  const rest = Object.fromEntries(Object.entries(props).filter(([key]) => !COLD_STAGES.includes(key)));
  expect(rest).toEqual(expected);
  // A real page load always has a response; WebKit reports these.
  expect(stages).toHaveProperty("response_ms");
  expect(stages).toHaveProperty("html_ms");
  for (const [key, value] of Object.entries(stages)) {
    if (key === "html_cached") expect(typeof value, key).toBe("boolean");
    else expect(Number.isInteger(value) && (value as number) >= 0, `${key} = ${String(value)}`).toBe(true);
  }
}
const expenses = (page: Page) =>
  page.getByRole("heading", { name: "Gdzie idą pieniądze", exact: true }).locator("xpath=ancestor::section");

// ---- B3: navigation -------------------------------------------------------------------------------------------

test("B3/B1 navigation: reload, a link from Miesiąc, Back, a tab and a Więcej entry each send one screen_viewed with the right screen, from_screen, via and ready_ms", async ({ page }) => {
  const usage = await intercept(page);

  await gotoHydrated(page, `/miesiac?miesiac=${PAST}`);
  await usage.until("screen_viewed", 1);
  let t = await usage.timing();
  const opened = usage.props("screen_viewed")[0]!;
  expect(opened).toEqual({ screen: "/miesiac", via: "reload", ready_ms: expect.any(Number), glint_shown: expect.any(Boolean) });
  expect(opened.ready_ms as number).toBeGreaterThan(0);
  expect(opened.ready_ms as number).toBeLessThanOrEqual(t.now);
  await usage.until("app_opened", 1);
  expectColdOpen(usage.props("app_opened")[0]!, { kind: "cold", ready_ms: expect.any(Number) });

  // A link from Miesiąc.
  await expenses(page).getByRole("link", { name: new RegExp(S.catA) }).click();
  await page.waitForURL(/\/transakcje\?/);
  await usage.until("screen_viewed", 2);
  t = await usage.timing();
  const linked = usage.props("screen_viewed")[1]!;
  expect(linked).toEqual({ screen: "/transakcje", from_screen: "/miesiac", via: "link", ready_ms: expect.any(Number), glint_shown: expect.any(Boolean), from_cache: false });
  const linkTap = t.taps.at(-1)!;
  expect(linked.ready_ms as number).toBeLessThanOrEqual(t.now - linkTap);
  expect(linked.ready_ms as number).toBeGreaterThanOrEqual(t.pushes.at(-1)! - linkTap - 50);
  await usage.until("miesiac_link_opened", 1);
  expect(usage.props("miesiac_link_opened")).toEqual([{ target: "category" }]);
  expectErgonomics(usage.named("miesiac_link_opened")[0]!);

  // Back.
  await page.goBack();
  await page.waitForURL(/\/miesiac\?/);
  await usage.until("screen_viewed", 3);
  t = await usage.timing();
  const back = usage.props("screen_viewed")[2]!;
  expect(back).toEqual({ screen: "/miesiac", from_screen: "/transakcje", via: "back", ready_ms: expect.any(Number), glint_shown: expect.any(Boolean) });
  expect(back.ready_ms as number).toBeLessThanOrEqual(t.now - t.pops.at(-1)!);

  // A tab.
  await nav(page).getByRole("link", { name: "Więcej" }).click();
  await page.waitForURL(/\/wiecej$/);
  await usage.until("screen_viewed", 4);
  t = await usage.timing();
  const tab = usage.props("screen_viewed")[3]!;
  expect(tab).toEqual({ screen: "/wiecej", from_screen: "/miesiac", via: "tab", ready_ms: expect.any(Number), glint_shown: expect.any(Boolean), from_cache: false });
  expect(tab.ready_ms as number).toBeLessThanOrEqual(t.now - t.taps.at(-1)!);
  expect(tab.ready_ms as number).toBeGreaterThanOrEqual(t.pushes.at(-1)! - t.taps.at(-1)! - 50);

  // A Więcej entry.
  await page.getByTestId("wiecej-kategorie-row").click();
  await page.waitForURL(/\/wiecej\/kategorie$/);
  await usage.until("screen_viewed", 5);
  await usage.until("more_item_opened", 1);
  expect(usage.props("screen_viewed")[4]).toEqual({ screen: "/wiecej/kategorie", from_screen: "/wiecej", via: "link", ready_ms: expect.any(Number), glint_shown: expect.any(Boolean), from_cache: false });
  expect(usage.props("more_item_opened")).toEqual([{ item: "/wiecej/kategorie" }]);
  expectErgonomics(usage.named("more_item_opened")[0]!);

  // A reload: a cold open again, now with the age of the last one.
  await reloadHydrated(page);
  await usage.until("screen_viewed", 6);
  await usage.until("app_opened", 2);
  expect(usage.props("screen_viewed")[5]).toEqual({ screen: "/wiecej/kategorie", via: "reload", ready_ms: expect.any(Number), glint_shown: expect.any(Boolean) });
  expectColdOpen(usage.props("app_opened")[1]!, { kind: "cold", ready_ms: expect.any(Number), hours_since_last: "<1" });

  await usage.settle();
  expect(usage.named("screen_viewed")).toHaveLength(6);
  expect(usage.named("app_opened")).toHaveLength(2);
  expect(usage.named("miesiac_link_opened")).toHaveLength(1);
  expect(usage.named("more_item_opened")).toHaveLength(1);
  // The person is identified by the profile name (which proves the bodies were read at all).
  expect(usage.all.some((e) => e.properties.distinct_id === S.person)).toBe(true);
  audit(usage);
});

test("B1 'every screen change': a settled search and a month switch are not screen changes and send no screen_viewed", async ({ page }) => {
  const usage = await intercept(page);
  await gotoHydrated(page, "/transakcje");
  await usage.until("screen_viewed", 1);
  const search = page.getByRole("searchbox", { name: "Szukaj w całej historii" });
  await search.click();
  await search.fill(S.searchText);
  await page.waitForURL((url) => url.searchParams.get("q") === S.searchText);
  await expect(page.getByText(S.searchRow, { exact: true })).toBeVisible();
  await usage.until("search_settled", 1);
  await gotoHydrated(page, `/miesiac?miesiac=${PAST}`);
  await usage.until("screen_viewed", 2);
  const before = usage.named("screen_viewed").length;
  await page.getByRole("button", { name: "Poprzedni miesiąc" }).click();
  await page.waitForURL(new RegExp(`miesiac=${previousMonth(PAST)}`));
  await usage.until("month_jump", 1);
  await usage.settle();
  const screens = usage.props("screen_viewed").map((p) => `${p.via} ${p.from_screen ?? "-"} → ${p.screen}`);
  expect(screens, "one screen_viewed per opened page, none for the search or the month switch").toEqual([
    "reload - → /transakcje", "reload - → /miesiac",
  ]);
  expect(usage.named("screen_viewed").length).toBe(before);
  audit(usage);
});

test("B1/B3 adversarial: a month switch's own history entry, left by Back and re-entered by Forward, is the same screen and sends no screen_viewed; the next tab and Back each send one, timed from their own tap or Back", async ({ page }) => {
  test.setTimeout(60_000); // two settles of 4.5 s and five navigations
  const usage = await intercept(page);
  await gotoHydrated(page, `/miesiac?miesiac=${PAST}`);
  await usage.until("screen_viewed", 1);
  // ‹ pushes `/miesiac?miesiac=<earlier>`: a new history entry on the same route template.
  await page.getByRole("button", { name: "Poprzedni miesiąc" }).click();
  await page.waitForURL(new RegExp(`miesiac=${previousMonth(PAST)}`));
  await usage.until("month_jump", 1);
  await page.goBack();
  await page.waitForURL(new RegExp(`miesiac=${PAST}`));
  await page.goForward();
  await page.waitForURL(new RegExp(`miesiac=${previousMonth(PAST)}`));
  await usage.settle();
  expect(usage.props("screen_viewed").map((p) => p.via), "Back and Forward inside /miesiac are no screen change").toEqual(["reload"]);

  await nav(page).getByRole("link", { name: "Transakcje" }).click();
  await page.waitForURL((url) => url.pathname === "/transakcje");
  await usage.until("screen_viewed", 2);
  const afterTab = await usage.timing();
  // A clear gap, so a Back timed from the tab's tap would show.
  await page.waitForTimeout(2_000);
  await page.goBack();
  await page.waitForURL((url) => url.pathname === "/miesiac");
  await usage.until("screen_viewed", 3);
  const afterBack = await usage.timing();
  await usage.settle();
  expect(usage.props("screen_viewed").map((p) => [p.via, p.from_screen, p.screen])).toEqual([
    ["reload", undefined, "/miesiac"], ["tab", "/miesiac", "/transakcje"], ["back", "/transakcje", "/miesiac"],
  ]);
  const [, tab, back] = usage.props("screen_viewed");
  expect(tab!.ready_ms as number, "the tab timed from its tap, not from the Back before it").toBeLessThanOrEqual(afterTab.now - afterTab.taps.at(-1)!);
  expect(back!.ready_ms as number, "the Back timed from the Back").toBeLessThanOrEqual(afterBack.now - afterBack.pops.at(-1)!);
  audit(usage);
});

test("B3/B1 slow navigation: a screen that takes over 1500 ms sends navigation_slow once with the same ready_ms, and glint_shown", async ({ page }) => {
  const usage = await intercept(page);
  await page.route((url) => /^\/transakcje\/[0-9a-f-]{36}$/.test(url.pathname), async (route) => {
    if (route.request().headers()["rsc"] && !route.request().headers()["next-router-prefetch"]) {
      await new Promise((resolve) => setTimeout(resolve, 2_000));
    }
    await route.fallback();
  });
  await gotoHydrated(page, "/transakcje");
  await usage.until("screen_viewed", 1);
  await row(page, S.detail).getByText(S.detail, { exact: true }).click();
  await page.waitForURL(/\/transakcje\/[0-9a-f-]{36}/, { timeout: 15_000 });
  await usage.until("screen_viewed", 2);
  const slow = usage.props("screen_viewed")[1]!;
  expect(slow).toMatchObject({ screen: "/transakcje/[id]", from_screen: "/transakcje", via: "link", glint_shown: true });
  expect(slow.ready_ms as number).toBeGreaterThan(1500);
  await usage.until("navigation_slow", 1);
  expect(usage.props("navigation_slow")).toEqual([{ screen: "/transakcje/[id]", ready_ms: slow.ready_ms }]);
  await usage.settle();
  expect(usage.named("navigation_slow")).toHaveLength(1);
  audit(usage);
});

test("B3 adversarial: a tab tapped while a row's navigation is still pending sends one screen_viewed, for the tab, timed from the tab's tap", async ({ page }) => {
  const usage = await intercept(page);
  await page.route((url) => /^\/transakcje\/[0-9a-f-]{36}$/.test(url.pathname), async (route) => {
    if (route.request().headers()["rsc"]) await new Promise((resolve) => setTimeout(resolve, 4_000));
    await route.fallback().catch(() => undefined);
  });
  await gotoHydrated(page, "/transakcje");
  await usage.until("screen_viewed", 1);
  await row(page, S.detail).getByText(S.detail, { exact: true }).click();
  await page.waitForTimeout(400);
  await nav(page).getByRole("link", { name: "Miesiąc" }).click();
  await page.waitForURL(/\/miesiac/);
  await usage.until("screen_viewed", 2);
  const t = await usage.timing();
  await page.waitForTimeout(4_000);
  await usage.settle();
  expect(usage.props("screen_viewed").map((p) => [p.screen, p.from_screen, p.via])).toEqual([
    ["/transakcje", undefined, "reload"], ["/miesiac", "/transakcje", "tab"],
  ]);
  expect(usage.props("screen_viewed")[1]!.ready_ms as number).toBeLessThanOrEqual(t.now - t.taps.at(-1)!);
  audit(usage);
});

// ---- B1/B2: Transakcje -------------------------------------------------------------------------------------------

test("B1/B2 search: search_settled once with buckets only, then the opened result sends search_result_opened — no text, no id", async ({ page }) => {
  const usage = await intercept(page);
  await gotoHydrated(page, "/transakcje");
  const search = page.getByRole("searchbox", { name: "Szukaj w całej historii" });
  await search.click();
  await search.pressSequentially(S.searchText, { delay: 40 });
  await page.waitForURL((url) => url.searchParams.get("q") === S.searchText);
  await expect(page.getByText(S.searchRow, { exact: true })).toBeVisible();
  await usage.until("search_settled", 1);
  expect(usage.props("search_settled")).toEqual([{ length: "4-8", starts_with_hash: false, results: "1", filters_active: "0" }]);
  expectErgonomics(usage.named("search_settled")[0]!);

  await row(page, S.searchRow).getByText(S.searchRow, { exact: true }).click();
  await page.waitForURL(/\/transakcje\/[0-9a-f-]{36}/);
  await usage.until("search_result_opened", 1);
  expect(usage.props("search_result_opened")).toEqual([{ position: "1" }]);
  expectErgonomics(usage.named("search_result_opened")[0]!);

  // On the details: the comment, typed and saved.
  await page.locator("[data-comment-card]").click();
  await usage.until("detail_action", 1);
  expect(usage.props("detail_action")).toEqual([{ action: "comment_edit" }]);
  await page.locator("[data-comment-field]").fill(S.comment);
  await page.getByRole("button", { name: "Zapisz" }).click();
  await expect(page.locator("[data-comment-body]")).toHaveText(S.comment);

  await usage.settle();
  expect(usage.named("search_settled")).toHaveLength(1);
  expect(usage.named("search_result_opened")).toHaveLength(1);
  expect(usage.named("detail_action")).toHaveLength(1);
  audit(usage);
});

test("B1 categorising, single: a pick sends category_sheet_closed and category_changed once; Cofnij sends undo_used; a dismissal omits picked_from; an uncategorised row's pick is no change", async ({ page }) => {
  const usage = await intercept(page);
  await gotoHydrated(page, "/transakcje");
  await row(page, S.catRow).getByRole("button", { name: S.catA }).click();
  await expect(categoryScreen(page)).toBeVisible();
  await choose(categoryScreen(page), S.catB);
  await expect(page.getByRole("button", { name: "Cofnij" })).toBeVisible();
  await usage.until("category_sheet_closed", 1);
  await usage.until("category_changed", 1);
  expect(usage.props("category_sheet_closed")[0]).toMatchObject({ sheet: "single", outcome: "picked", from_screen: "/transakcje", picked_from: "search" });
  expect(isMs(usage.props("category_sheet_closed")[0]!.duration_ms)).toBe(true);
  expect(usage.props("category_changed")).toEqual([{ previous_source: "merchant", via: "single" }]);
  expectErgonomics(usage.named("category_changed")[0]!);

  await page.getByRole("button", { name: "Cofnij" }).click();
  await expect(row(page, S.catRow).getByRole("button", { name: S.catA })).toBeVisible();
  await usage.until("undo_used", 1);
  expect(usage.props("undo_used")).toEqual([{ action: "category", seconds_after: expect.any(Number) }]);
  expect(isMs(usage.props("undo_used")[0]!.seconds_after)).toBe(true);

  await row(page, S.catRow).getByRole("button", { name: S.catA }).click();
  await expect(categoryScreen(page)).toBeVisible();
  await categoryScreen(page).getByRole("button", { name: "Transakcje" }).click();
  await expect(categoryScreen(page)).toHaveCount(0);
  await usage.until("category_sheet_closed", 2);
  const dismissed = usage.props("category_sheet_closed")[1]!;
  expect(dismissed).toMatchObject({ sheet: "single", outcome: "dismissed", from_screen: "/transakcje" });
  expect(dismissed).not.toHaveProperty("picked_from");

  await row(page, S.unc1).getByRole("button", { name: "Bez kategorii" }).click();
  await choose(categoryScreen(page), S.catB);
  await expect(categoryScreen(page)).toHaveCount(0);
  await usage.until("category_sheet_closed", 3);
  await usage.settle();
  expect(usage.named("category_sheet_closed")).toHaveLength(3);
  expect(usage.named("category_changed"), "a row with no category gets one: not a change").toHaveLength(1);
  expect(usage.named("undo_used")).toHaveLength(1);
  audit(usage);
});

test("B1 multi-select: Anuluj ends it cancelled; a bulk pick ends it categorised, with the bulk sheet, one category_changed for the one row that had a category, and bulk undo", async ({ page }) => {
  const usage = await intercept(page);
  await gotoHydrated(page, "/transakcje");
  await longPress(row(page, S.unc2));
  await expect(page.getByText("Zaznaczono 1")).toBeVisible();
  await page.getByRole("button", { name: "Anuluj" }).click();
  await expect(page.getByText("Zaznaczono 1")).toHaveCount(0);
  await usage.until("multi_select_ended", 1);
  expect(usage.props("multi_select_ended")).toEqual([{ outcome: "cancelled", selected: "1" }]);
  expectErgonomics(usage.named("multi_select_ended")[0]!);

  await longPress(row(page, S.unc2));
  await row(page, S.imported).click();
  await expect(page.getByText("Zaznaczono 2")).toBeVisible();
  await page.getByRole("button", { name: /^Przypisz ·/ }).click();
  const drawer = page.getByRole("dialog", { name: "Kategoria zaznaczonych" });
  await choose(drawer, S.catB);
  await expect(page.getByRole("button", { name: "Cofnij" })).toBeVisible();
  await usage.until("multi_select_ended", 2);
  await usage.until("category_sheet_closed", 1);
  await usage.until("category_changed", 1);
  expect(usage.props("multi_select_ended")[1]).toEqual({ outcome: "categorised", selected: "2-5" });
  expect(usage.props("category_sheet_closed")[0]).toMatchObject({ sheet: "bulk", outcome: "picked", from_screen: "/transakcje", picked_from: "search" });
  expect(usage.props("category_changed")).toEqual([{ previous_source: "import", via: "bulk" }]);
  await page.getByRole("button", { name: "Cofnij" }).click();
  await usage.until("undo_used", 1);
  expect(usage.props("undo_used")[0]).toMatchObject({ action: "bulk_category" });
  await usage.settle();
  expect(usage.named("multi_select_ended")).toHaveLength(2);
  expect(usage.named("category_changed")).toHaveLength(1);
  audit(usage);
});

test("B1 filters and sort: applied, cleared, sort_chosen, unchanged and back_applied, each once with the active count and kinds", async ({ page }) => {
  const usage = await intercept(page);
  const uncategorised = page.getByRole("switch", { name: /Bez kategorii/ });
  const open = async () => {
    await page.locator("[data-filter-button=top]").click();
    await expect(page.getByRole("heading", { name: "Filtry", exact: true })).toBeVisible();
  };
  await gotoHydrated(page, "/transakcje");

  await open();
  await uncategorised.click();
  await page.getByRole("button", { name: "Pokaż wyniki" }).click();
  await page.waitForURL(/\/transakcje\?/);
  await usage.until("filters_closed", 1);
  expect(usage.props("filters_closed")[0]).toEqual({ outcome: "applied", active_after: "1", kinds: ["bez_kategorii"], duration_ms: expect.any(Number) });
  expectErgonomics(usage.named("filters_closed")[0]!);

  await open();
  await page.getByRole("button", { name: "Wyczyść" }).click();
  await page.locator('[data-track="filters-back"]').click();
  await page.waitForURL((url) => url.pathname === "/transakcje");
  await usage.until("filters_closed", 2);
  expect(usage.props("filters_closed")[1]).toEqual({ outcome: "cleared", active_after: "0", kinds: [], duration_ms: expect.any(Number) });

  await open();
  await page.getByRole("button", { name: /Chronologicznie/ }).click();
  await page.getByRole("radio", { name: /Po kwocie — od największej/ }).click();
  await usage.until("sort_chosen", 1);
  expect(usage.props("sort_chosen")).toEqual([{ sort: "kwota_malejaco" }]);
  expectErgonomics(usage.named("sort_chosen")[0]!);
  await page.getByRole("button", { name: "Pokaż wyniki" }).click();
  await page.waitForURL((url) => url.pathname === "/transakcje");
  await usage.until("filters_closed", 3);
  expect(usage.props("filters_closed")[2]).toMatchObject({ outcome: "applied" });

  await open();
  await page.locator('[data-track="filters-back"]').click();
  await page.waitForURL((url) => url.pathname === "/transakcje");
  await usage.until("filters_closed", 4);
  expect(usage.props("filters_closed")[3]).toMatchObject({ outcome: "unchanged" });

  await open();
  await uncategorised.click();
  await page.goBack();
  await page.waitForURL((url) => url.pathname === "/transakcje");
  await usage.until("filters_closed", 5);
  expect(usage.props("filters_closed")[4]).toMatchObject({ outcome: "back_applied", active_after: "1", kinds: ["bez_kategorii"] });

  await usage.settle();
  expect(usage.named("filters_closed")).toHaveLength(5);
  expect(usage.named("sort_chosen")).toHaveLength(1);
  audit(usage);
});

test("B3 adversarial: the browser's Back from the filters screen is one screen_viewed via back, from /transakcje/filtry, timed from the Back", async ({ page }) => {
  const usage = await intercept(page);
  await gotoHydrated(page, "/transakcje");
  await page.locator("[data-filter-button=top]").click();
  await expect(page.getByRole("heading", { name: "Filtry", exact: true })).toBeVisible();
  await usage.until("screen_viewed", 2);
  await page.getByRole("switch", { name: /Bez kategorii/ }).click();
  await page.waitForURL((url) => url.searchParams.get("bez") === "1");
  await page.goBack();
  await page.waitForURL((url) => url.pathname === "/transakcje");
  await usage.until("screen_viewed", 3);
  const t = await usage.timing();
  await usage.settle();
  expect(usage.props("screen_viewed").map((p) => [p.via, p.from_screen, p.screen])).toEqual([
    ["reload", undefined, "/transakcje"], ["link", "/transakcje", "/transakcje/filtry"], ["back", "/transakcje/filtry", "/transakcje"],
  ]);
  const back = usage.props("screen_viewed")[2]!.ready_ms as number;
  expect(back, "no longer than the time since the Back").toBeLessThanOrEqual(t.now - t.pops.at(-1)!);
  audit(usage);
});

// ---- B4: repeated taps -------------------------------------------------------------------------------------------

test("B4 repeated_tap: three taps within 1 s on a data-track element send one; two quick taps and three across 1.2 s send none", async ({ page }) => {
  const usage = await intercept(page);
  await gotoHydrated(page, "/transakcje");
  await page.locator("[data-filter-button=top]").click();
  await expect(page.getByRole("heading", { name: "Filtry", exact: true })).toBeVisible();
  const clear = page.getByRole("button", { name: "Wyczyść" });
  const burst = async (count: number, gap = 0) => {
    const start = Date.now();
    for (let i = 0; i < count; i++) {
      if (i > 0 && gap > 0) await page.waitForTimeout(gap);
      await clear.click();
    }
    return Date.now() - start;
  };

  expect(await burst(3), "the three taps took under a second").toBeLessThan(1000);
  await usage.until("repeated_tap", 1);
  expect(usage.props("repeated_tap")).toEqual([{ target: "filters-clear", screen: "/transakcje/filtry" }]);
  expectErgonomics(usage.named("repeated_tap")[0]!);

  await page.waitForTimeout(1_300);
  await burst(2);
  await page.waitForTimeout(1_300);
  expect(await burst(3, 600), "the spread taps took over 1.2 s").toBeGreaterThanOrEqual(1_200);
  await page.waitForTimeout(1_300);
  // A marker burst: once it has arrived, anything the two cases above sent has arrived too.
  await burst(3);
  await usage.until("repeated_tap", 2);
  await usage.settle();
  expect(usage.named("repeated_tap"), "only the two three-in-a-second bursts").toHaveLength(2);
  audit(usage);
});

// ---- B1: details, flows, Miesiąc, Więcej, errors -----------------------------------------------------------------

test("B1 details: a new row tapped on the list sends mark_seen_auto once with the tap's ergonomics, a row not new and a direct open send none; the ignore switch ignore_toggle, „Podziel na kategorie” split_open, and Back from the split editor ends the flow abandoned once", async ({ page }) => {
  // /cto's decision for #120 B defect 1 (2026-10-18, `.ai/review/posthog-120b-round2.md`): `mark_seen_auto` is sent
  // from the tap that opens a row's details, when the tapping screen showed that row as new. A details screen reached
  // without a row tap (an address typed, a reload) sends none.
  // Three settles of 4.5 s and a dozen polled events: longer than the 30 s default.
  test.setTimeout(90_000);
  const usage = await intercept(page);
  const member = fixtures().member.id;
  await newSince(sql, member);
  const fresh = await bankRow(sql, `Invented fresh ${token}`, { amount: 777, categoryId: ids.catA, categorySource: "manual" });
  const seen = await bankRow(sql, `Invented seen ${token}`, { amount: 778, categoryId: ids.catA, categorySource: "manual" });
  const typed = await bankRow(sql, `Invented typed ${token}`, { amount: 779, categoryId: ids.catA, categorySource: "manual" });
  ids.fresh = fresh; ids.seen = seen; ids.typed = typed;
  // `fresh` and `typed` are new to the member (inserted after their baseline, never cleared); `seen` was cleared.
  await sql`insert into public.transaction_cleared (user_id, transaction_id) values (${member}, ${seen}) on conflict do nothing`;
  const cleared = async (id: string) =>
    (await sql`select 1 from public.transaction_cleared where user_id = ${member} and transaction_id = ${id}`).length;
  const acted = (action: string) => usage.named("detail_action").filter((e) => e.properties.action === action);
  const toDetails = (url: URL) => /^\/transakcje\/[0-9a-f-]{36}$/.test(url.pathname);

  await gotoHydrated(page, "/transakcje");
  await usage.until("screen_viewed", 1);
  await expect(row(page, `Invented fresh ${token}`)).toHaveAttribute("data-new", "true");
  await expect(row(page, `Invented seen ${token}`)).not.toHaveAttribute("data-new", "true");

  // A row the list does not show as new: its tap sends no mark_seen_auto.
  await row(page, `Invented seen ${token}`).getByText(`Invented seen ${token}`, { exact: true }).click();
  await page.waitForURL(toDetails);
  await usage.until("screen_viewed", 2);
  await page.goBack();
  await page.waitForURL((url) => url.pathname === "/transakcje");
  await usage.until("screen_viewed", 3);
  await usage.settle();
  expect(acted("mark_seen_auto"), "a row that is not new sends no mark_seen_auto").toEqual([]);

  // A row the list shows as new: its tap sends exactly one, carrying that tap's ergonomics.
  const freshTitle = row(page, `Invented fresh ${token}`).getByText(`Invented fresh ${token}`, { exact: true });
  await expect(row(page, `Invented fresh ${token}`)).toHaveAttribute("data-new", "true");
  // The zone of the tap itself, read from the click event in the page (the list may still move under the finger).
  await page.evaluate(() => document.addEventListener("click", (event) => {
    const y = event.clientY, h = window.innerHeight;
    (window as unknown as { __zone: string }).__zone = y < h / 3 ? "top" : y < (h * 2) / 3 ? "middle" : "bottom";
  }, { capture: true, once: true }));
  await freshTitle.click();
  await page.waitForURL(toDetails);
  const zone = await page.evaluate(() => (window as unknown as { __zone: string }).__zone);
  await expect.poll(() => acted("mark_seen_auto").length, { timeout: 20_000 }).toBe(1);
  expect(acted("mark_seen_auto").map((e) => own(e.properties))).toEqual([{ action: "mark_seen_auto" }]);
  expectErgonomics(acted("mark_seen_auto")[0]!);
  expect(acted("mark_seen_auto")[0]!.properties.tap_zone, "the tap's own zone").toBe(zone);
  await expect.poll(() => cleared(fresh), { message: "opening the details cleared new" }).toBe(1);

  await page.getByRole("switch", { name: /Ignoruj w rozliczeniach/ }).click();
  await expect(page.getByRole("switch", { name: /Ignoruj w rozliczeniach/ })).toHaveAttribute("aria-checked", "true");
  await page.getByRole("switch", { name: /Ignoruj w rozliczeniach/ }).click();
  await expect(page.getByRole("switch", { name: /Ignoruj w rozliczeniach/ })).toHaveAttribute("aria-checked", "false");
  await expect.poll(() => acted("ignore_toggle").length, { timeout: 20_000 }).toBe(2);
  expectErgonomics(acted("ignore_toggle")[0]!);

  // CZĘŚCI 3.4 (§4.8): „Podziel na kategorie” opens the editor in place (`?edycja=czesci`), keeping `split_open`;
  // Back with nothing changed leaves it for read mode, ending the split flow abandoned.
  await page.locator("[data-split-entry]").click();
  await page.waitForURL(/edycja=czesci/);
  await expect(page.locator("[data-czesci-editor]")).toBeVisible();
  await expect.poll(() => acted("split_open").length, { timeout: 20_000 }).toBe(1);
  await page.goBack();
  await page.waitForURL((url) => /^\/transakcje\/[0-9a-f-]{36}$/.test(url.pathname) && !url.searchParams.has("edycja"));
  await expect(page.locator("[data-czesci-editor]")).toHaveCount(0);
  await usage.until("flow_ended", 1);
  // usage-events → CZĘŚCI, 2026-11-20: a look with nothing changed says so.
  expect(usage.props("flow_ended")[0]).toMatchObject({ flow: "split", outcome: "abandoned", changed: false });
  expect(isMs(usage.props("flow_ended")[0]!.duration_ms)).toBe(true);
  await usage.settle();
  expect(usage.named("flow_ended")).toHaveLength(1);
  expect(acted("ignore_toggle")).toHaveLength(2);
  expect(acted("split_open")).toHaveLength(1);
  // Once for the tap, not again on the return from the split.
  expect(acted("mark_seen_auto"), "the return from the split sends no second mark_seen_auto").toHaveLength(1);

  // A details screen reached without a row tap — the address typed, then a reload — sends none, though the row was
  // new when it was opened (and opening it cleared that).
  expect(await cleared(typed), "the typed row is still new before it is opened").toBe(0);
  const pages = usage.named("screen_viewed").length;
  await gotoHydrated(page, `/transakcje/${typed}`);
  await usage.until("screen_viewed", pages + 1);
  await expect.poll(() => cleared(typed), { message: "the direct open cleared new" }).toBe(1);
  await reloadHydrated(page);
  await usage.until("screen_viewed", pages + 2);
  await usage.settle();
  expect(acted("mark_seen_auto"), "a direct open and a reload send no mark_seen_auto").toHaveLength(1);
  audit(usage);
});

test("B1 flows: the split left by the tab bar ends abandoned exactly once; the pair screen's back link ends abandoned once", async ({ page }) => {
  const usage = await intercept(page);
  // CZĘŚCI 3.4 (AC77): the old address redirects to the editor in place; an unsplit row's editor is labelled „Kategoria” (CZ7).
  await gotoHydrated(page, `/transakcje/${ids.detail}/podziel`);
  await expect(page.locator("[data-czesci-editor]")).toBeVisible();
  await nav(page).getByRole("link", { name: "Home" }).click();
  await page.waitForURL((url) => url.pathname === "/");
  await usage.until("flow_ended", 1);
  await usage.settle();
  expect(usage.props("flow_ended")).toHaveLength(1);
  expect(usage.props("flow_ended")[0]).toMatchObject({ flow: "split", outcome: "abandoned", changed: false });
  const steps = usage.props("flow_ended")[0]!.steps;
  if (steps !== undefined) expect(["0", "1", "2-5", "6-20", "21+"]).toContain(steps);

  await gotoHydrated(page, `/transakcje/${ids.detail}/polacz`);
  await page.locator('[data-track="flow-back"]').click();
  await page.waitForURL((url) => /^\/transakcje\/[0-9a-f-]{36}$/.test(url.pathname));
  await usage.until("flow_ended", 2);
  await usage.settle();
  expect(usage.props("flow_ended")).toHaveLength(2);
  expect(usage.props("flow_ended")[1]).toMatchObject({ flow: "pair", outcome: "abandoned" });
  audit(usage);
});

test("B1 cash and balance: a new cash entry saved ends cash_new saved once (its sheet is 'cash'); a balance update saved ends balance_update saved once, nothing more on leaving", async ({ page }) => {
  const usage = await intercept(page);
  await gotoHydrated(page, "/wiecej");
  await page.getByTestId("wiecej-gotowka-row").click();
  await page.waitForURL(/\/wiecej\/gotowka/);
  await usage.until("more_item_opened", 1);
  expect(usage.props("more_item_opened")).toEqual([{ item: "/wiecej/gotowka" }]);
  const form = page.locator("main");
  await form.getByRole("textbox", { name: /Opis/ }).fill(S.cashNote);
  await form.getByRole("textbox", { name: "Kwota" }).fill("12,34");
  await form.getByRole("button", { name: "Kategoria Wybierz kategorię" }).click();
  const sheet = page.getByRole("dialog", { name: "Kategoria transakcji" });
  await sheet.getByRole("searchbox", { name: /Szukaj wśród/ }).fill(S.catA);
  await sheet.getByRole("button", { name: S.catA, exact: true }).click();
  await expect(sheet).toHaveCount(0);
  await usage.until("category_sheet_closed", 1);
  expect(usage.props("category_sheet_closed")[0]).toMatchObject({ sheet: "cash", outcome: "picked", from_screen: "/wiecej/gotowka", picked_from: "search" });
  await form.getByRole("button", { name: "Zapisz" }).click();
  await page.waitForURL(/\/transakcje\?miesiac=/);
  await usage.until("flow_ended", 1);
  expect(usage.props("flow_ended")[0]).toMatchObject({ flow: "cash_new", outcome: "saved", with_comment: false });
  expectErgonomics(usage.named("flow_ended")[0]!);

  const [item] = await sql<{ id: string }[]>`select id from public.manual_items where name = 'WrzosBank EKO' limit 1`;
  await gotoHydrated(page, `/wiecej/aktualizacja-salda/${item!.id}`);
  await page.getByLabel("Kwota").fill("321,00");
  await page.getByRole("button", { name: "Zapisz stan" }).click();
  // Opened from Więcej, a save goes to the list of balances (owner 2026-10-31).
  await page.waitForURL((url) => url.pathname === "/wiecej/aktualizacja-salda");
  await usage.until("flow_ended", 2);
  // „Added 2026-10-24”: opened from Więcej, `from` is `more`.
  expect(usage.props("flow_ended")[1]).toMatchObject({ flow: "balance_update", outcome: "saved", from: "more" });
  await nav(page).getByRole("link", { name: "Home" }).click();
  await page.waitForURL((url) => url.pathname === "/");
  await usage.settle();
  expect(usage.props("flow_ended").map((p) => `${p.flow} ${p.outcome}`)).toEqual(["cash_new saved", "balance_update saved"]);
  await sql`delete from public.transactions where merchant_display = ${S.cashNote}`;
  await sql`delete from public.manual_balances where item_id = ${item!.id} and amount_minor = 32100`;
  audit(usage);
});

test("B1 Miesiąc: ‹ and › send month_jump; Anuluj on the close sheet sends opened_not_closed once; Zamknij mimo to sends closed and no second opened_not_closed; Odblokuj sends unlocked", async ({ page }) => {
  const usage = await intercept(page);
  await sql`update public.bank_connections set last_successful_sync_at = null where id = ${fixtures().ids.bank_connections!}`;
  await gotoHydrated(page, `/miesiac?miesiac=${AFTER_GAP}`);
  await page.getByRole("button", { name: "Poprzedni miesiąc" }).click();
  await page.waitForURL(new RegExp(`miesiac=${GAP_MONTH}`));
  await page.getByRole("button", { name: "Następny miesiąc" }).click();
  await page.waitForURL(new RegExp(`miesiac=${AFTER_GAP}`));
  await usage.until("month_jump", 2);
  expect(usage.props("month_jump")).toEqual([{ screen: "/miesiac", direction: "prev" }, { screen: "/miesiac", direction: "next" }]);
  expectErgonomics(usage.named("month_jump")[0]!);

  await gotoHydrated(page, `/miesiac?miesiac=${GAP_MONTH}`);
  const sheet = page.getByRole("dialog", { name: /^Zamknąć styczeń mimo braków/ });
  await page.getByRole("button", { name: "Zamknij styczeń" }).click();
  await sheet.getByRole("button", { name: "Anuluj" }).click();
  await expect(sheet).toHaveCount(0);
  await usage.until("month_close", 1);
  expect(usage.props("month_close")).toEqual([{ outcome: "opened_not_closed" }]);

  await page.getByRole("button", { name: "Zamknij styczeń" }).click();
  await sheet.getByRole("button", { name: "Zamknij mimo to" }).click();
  await expect(page.getByRole("button", { name: "Odblokuj styczeń" })).toBeVisible();
  await usage.until("month_close", 2);
  await usage.settle();
  expect(usage.props("month_close").map((p) => p.outcome)).toEqual(["opened_not_closed", "closed"]);
  expectErgonomics(usage.named("month_close")[1]!);

  await page.getByRole("button", { name: "Odblokuj styczeń" }).click();
  await page.getByRole("dialog", { name: /Odblokować styczeń/ }).getByRole("button", { name: "Odblokuj" }).click();
  await expect(page.getByRole("button", { name: "Zamknij styczeń" })).toBeVisible();
  await usage.until("month_close", 3);
  await usage.settle();
  expect(usage.props("month_close").map((p) => p.outcome)).toEqual(["opened_not_closed", "closed", "unlocked"]);
  await setClosed(sql, GAP_MONTH, false);
  audit(usage);
});

test("B1/B3 Miesiąc checklist: its uncategorised item (a link down the same screen) sends miesiac_link_opened bez_kategorii once and no screen_viewed; the next tab tap is still a tab from /miesiac", async ({ page }) => {
  const usage = await intercept(page);
  await sql`update public.bank_connections set last_successful_sync_at = null where id = ${fixtures().ids.bank_connections!}`;
  await gotoHydrated(page, `/miesiac?miesiac=${GAP_MONTH}`);
  await usage.until("screen_viewed", 1);
  const checklist = page.getByRole("region", { name: "Lista kontrolna zamknięcia" });
  await checklist.getByRole("link", { name: /bez kategorii/ }).click();
  await usage.until("miesiac_link_opened", 1);
  expect(usage.props("miesiac_link_opened")).toEqual([{ target: "bez_kategorii" }]);
  expectErgonomics(usage.named("miesiac_link_opened")[0]!);
  await page.waitForTimeout(1_500);
  await nav(page).getByRole("link", { name: "Więcej" }).click();
  await page.waitForURL(/\/wiecej$/);
  await usage.until("screen_viewed", 2);
  await usage.settle();
  expect(usage.named("miesiac_link_opened")).toHaveLength(1);
  expect(usage.props("screen_viewed").map((p) => [p.via, p.from_screen, p.screen])).toEqual([
    ["reload", undefined, "/miesiac"], ["tab", "/miesiac", "/wiecej"],
  ]);
  const tab = usage.props("screen_viewed")[1]!;
  expect(tab.ready_ms as number, "timed from the tab's tap, not from the anchor's").toBeLessThan(1_500);
  audit(usage);
});

test("B1 error_shown: a comment save that fails sends error_shown save once, with the screen and none of the action measures", async ({ page }) => {
  const usage = await intercept(page);
  await gotoHydrated(page, `/transakcje/${ids.detail}`);
  await page.route((url) => url.pathname.startsWith("/transakcje/"), async (route) => {
    if (route.request().method() === "POST" && route.request().headers()["next-action"]) await route.abort();
    else await route.fallback();
  });
  await page.locator("[data-comment-card]").click();
  await page.locator("[data-comment-field]").fill(S.comment);
  await page.getByRole("button", { name: "Zapisz" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Nie udało się zapisać" })).toBeVisible();
  await usage.until("error_shown", 1);
  await usage.settle();
  expect(usage.props("error_shown")).toEqual([{ screen: "/transakcje/[id]", kind: "save" }]);
  audit(usage);
});

test("B1 category_changed from the details screen: via details, with the row's previous source; once", async ({ page }) => {
  const usage = await intercept(page);
  const id = await bankRow(sql, `Invented details pick ${token}`, { amount: 4321, categoryId: ids.catA, categorySource: "import" });
  await gotoHydrated(page, `/transakcje/${id}`);
  await page.getByRole("region", { name: "Kategoria" }).getByRole("button", { name: "Zmień" }).click();
  await expect(categoryScreen(page)).toBeVisible();
  await choose(categoryScreen(page), S.catB);
  await expect(categoryScreen(page)).toHaveCount(0);
  await usage.until("category_changed", 1);
  await usage.settle();
  expect(usage.props("category_changed")).toEqual([{ previous_source: "import", via: "details" }]);
  expect(usage.props("category_sheet_closed")).toMatchObject([{ sheet: "single", outcome: "picked", from_screen: "/transakcje/[id]" }]);
  audit(usage);
});

test("B1 app_opened resume: the page hidden and shown again sends one app_opened resume (visibilitychange simulated: Playwright cannot background a WebKit tab)", async ({ page }) => {
  const usage = await intercept(page);
  await gotoHydrated(page, "/wiecej");
  await usage.until("app_opened", 1);
  const flip = (state: "hidden" | "visible") => page.evaluate((s) => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => s });
    document.dispatchEvent(new Event("visibilitychange"));
  }, state);
  await flip("hidden");
  await flip("visible");
  await usage.until("app_opened", 2);
  await usage.settle();
  expect(usage.props("app_opened")).toHaveLength(2);
  expectColdOpen(usage.props("app_opened")[0]!, { kind: "cold", ready_ms: expect.any(Number) });
  // #228: the stages are a cold open's only; a resume carries none.
  expect(usage.props("app_opened")[1]).toEqual({ kind: "resume", ready_ms: expect.any(Number), hours_since_last: "<1" });
  expect(usage.named("screen_viewed"), "a resume is not a screen change").toHaveLength(1);
  audit(usage);
});

// ---- Adversarial: a navigation that changes nothing must not leave a screen change "pending" -----------------------

test("T1 #142 screen_viewed via tab_retap: older-month follow reaches the top and measures scroll before the move", async ({ page }) => {
  // Enough rows in the previous month for its header to be scrolled up under the pinned bar.
  const extra: string[] = [];
  for (let n = 0; n < 30; n++) extra.push(await bankRow(sql, `Invented follow ${token} ${n}`, { date: `${PAST}-10`, amount: 100 + n }));
  try {
    const usage = await intercept(page);
    await gotoHydrated(page, `/transakcje?miesiac=${CURRENT}`);
    await usage.until("screen_viewed", 1);

    const monthName = (m: string) => new Intl.DateTimeFormat("pl-PL", { month: "long", year: "numeric", timeZone: "UTC" })
      .format(new Date(`${m}-01T12:00:00Z`));
    const heading = page.getByRole("heading", { name: monthName(PAST).toUpperCase(), exact: true });
    await expect(async () => {
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      await expect(heading).toBeVisible({ timeout: 1_000 });
    }).toPass({ timeout: 20_000 });
    const bar = (await page.locator("[data-pinned-bar]").boundingBox())!.height;
    await scrollAsMember(page);
    await heading.evaluate((el, target) => window.scrollBy(0, el.getBoundingClientRect().top - target), bar - 2);
    // The follow has rewritten the address in place (no navigation, no history entry).
    await expect.poll(() => new URL(page.url()).searchParams.get("miesiac"), { timeout: 10_000 }).toBe(PAST);
    await nav(page).getByRole("link", { name: "Transakcje" }).click();
    await expect.poll(() => page.evaluate(() => scrollY)).toBe(0);
    await expect.poll(() => new URL(page.url()).searchParams.get("miesiac")).toBe(CURRENT);
    await usage.until("screen_viewed", 2);
    await usage.settle();
    expectRetap(usage, "/transakcje", "600+");
    expect(usage.props("screen_viewed").map((p) => [p.via, p.from_screen, p.screen])).toEqual([
      ["reload", undefined, "/transakcje"], ["tab_retap", undefined, "/transakcje"],
    ]);
    expect(usage.named("navigation_slow")).toEqual([]);
    audit(usage);
  } finally {
    await sql`delete from public.transactions where id in ${sql(extra)}`;
  }
});

for (const [screen, label] of [["/", "Home"], ["/miesiac", "Miesiąc"]] as const) {
  test(`#142 screen_viewed via tab_retap on ${label}: top bucket, no duplicate navigation or action measures`, async ({ page }) => {
    const usage = await intercept(page);
    await gotoHydrated(page, screen === "/miesiac" ? `${screen}?miesiac=${PAST}` : screen);
    await usage.until("screen_viewed", 1);
    await nav(page).getByRole("link", { name: label, exact: true }).click();
    await usage.until("screen_viewed", 2);
    await usage.settle();
    expectRetap(usage, screen, "0");
    expect(usage.named("screen_viewed")).toHaveLength(2);
    audit(usage);
  });
}

for (const mode of ["stream", "one-month"] as const) {
  test(`#142 screen_viewed via tab_retap reload in older ${mode}: top bucket, no action measures`, async ({ page }) => {
    const usage = await intercept(page);
    if (mode === "stream") await page.route("**/transakcje/wiersze?**", route =>
      new URL(route.request().url()).searchParams.has("przed") ? route.abort() : route.continue());
    await gotoHydrated(page, `/transakcje?miesiac=${PAST}${mode === "one-month" ? "&zakres=miesiac" : ""}`);
    await usage.until("screen_viewed", 1);
    // The stream aligns the requested month's first day below its pinned bar. Establish the
    // zero-scroll precondition explicitly rather than assuming a newly opened stream is at zero.
    await page.evaluate(() => window.scrollTo({ top: 0, left: 0, behavior: "instant" }));
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
    await nav(page).getByRole("link", { name: "Transakcje" }).click();
    await expect.poll(() => new URL(page.url()).searchParams.get("miesiac")).toBe(CURRENT);
    await usage.until("screen_viewed", 2);
    await usage.settle();
    expectRetap(usage, "/transakcje", "0");
    audit(usage);
  });
}

/** #142's approved navigation shape. `own` strips ergonomic keys, so check the scroll bucket separately. */
function expectRetap(usage: Usage, screen: string, bucket: string): void {
  expect(usage.named("tab_retap"), "retired event never sent").toEqual([]);
  const retaps = usage.named("screen_viewed").filter((e) => e.properties.via === "tab_retap");
  expect(retaps).toHaveLength(1);
  expect(own(retaps[0]!.properties)).toEqual({ screen, via: "tab_retap" });
  expect(retaps[0]!.properties.scrolled_before).toBe(bucket);
  for (const key of ["ms_since_ready", "tap_zone"]) expect(retaps[0]!.properties).not.toHaveProperty(key);
}

for (const [offset, bucket] of [[0, "0"], [150, "1-200"], [201, "201-600"], [750, "600+"]] as const) {
  test(`#142 re-tap scroll bucket ${offset} → ${bucket}: measured before scrolling the screen to zero`, async ({ page }) => {
    const usage = await intercept(page);
    // Więcej has enough content for a real scroll; the frame is phone-sized. Give the document extra
    // test-only room so bucket boundaries are deterministic without adding financial fixtures.
    await gotoHydrated(page, "/wiecej");
    await usage.until("screen_viewed", 1);
    await page.evaluate((y) => {
      document.querySelector("main")!.setAttribute("style", "min-height: 2000px");
      window.scrollTo(0, y);
    }, offset);
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(offset);
    await nav(page).getByRole("link", { name: "Więcej", exact: true }).click();
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
    await usage.until("screen_viewed", 2);
    await usage.settle();
    expectRetap(usage, "/wiecej", bucket);
    expect(usage.named("screen_viewed")).toHaveLength(2);
    audit(usage);
  });
}

test("#143 delivery: comment saved with cash_new, detail_action cash_rename, then cash_edit saved without comment", async ({ page }) => {
  test.setTimeout(60_000);
  const usage = await intercept(page);
  let cashId: string | undefined;
  try {
    await gotoHydrated(page, "/wiecej/gotowka");
    await page.getByRole("textbox", { name: /Opis/ }).fill(S.cashNote);
    await page.getByRole("textbox", { name: "Kwota" }).fill("12,34");
    await page.getByRole("textbox", { name: "Komentarz (opcjonalnie)", exact: true }).fill(S.comment);
    await page.getByRole("button", { name: "Kategoria Wybierz kategorię" }).click();
    const sheet = page.getByRole("dialog", { name: "Kategoria transakcji" });
    await sheet.getByRole("searchbox", { name: /Szukaj wśród/ }).fill(S.catA);
    await sheet.getByRole("button", { name: S.catA, exact: true }).click();
    await expect(sheet).toHaveCount(0);
    await page.getByRole("button", { name: "Zapisz", exact: true }).click();
    await page.waitForURL(/\/transakcje\?miesiac=/);
    await usage.until("flow_ended", 1);
    expect(usage.props("flow_ended")).toMatchObject([{ flow: "cash_new", outcome: "saved", with_comment: true }]);
    await row(page, S.cashNote).getByText(S.cashNote, { exact: true }).click();
    await page.waitForURL((url) => /^\/transakcje\/[0-9a-f-]{36}$/.test(url.pathname));
    cashId = new URL(page.url()).pathname.split("/").at(-1)!;
    ids.commentedCash = cashId;
    await expect(page.locator("[data-comment-body]")).toHaveText(S.comment);
    await page.locator("[data-cash-name]").click();
    await page.locator("[data-cash-name-field]").fill(`${S.cashNote} renamed`);
    await page.locator("[data-cash-name-save]").click();
    await expect(page.locator("[data-cash-name-editor]")).toHaveCount(0);
    await expect.poll(() => usage.named("detail_action").filter((e) => e.properties.action === "cash_rename").length, { timeout: 20_000 }).toBe(1);
    const renamed = usage.named("detail_action").find((e) => e.properties.action === "cash_rename")!;
    expect(own(renamed.properties)).toEqual({ action: "cash_rename" });
    expectErgonomics(renamed);
    await page.getByRole("main").getByRole("button", { name: "Więcej", exact: true }).click();
    await page.getByRole("menuitem", { name: "Edytuj", exact: true }).click();
    await expect(page.getByRole("textbox", { name: "Komentarz (opcjonalnie)", exact: true })).toHaveCount(0);
    await page.getByRole("textbox", { name: "Kwota" }).fill("12,35");
    await page.getByRole("button", { name: "Zapisz", exact: true }).click();
    await page.waitForURL((url) => /^\/transakcje\/[0-9a-f-]{36}$/.test(url.pathname));
    await usage.until("flow_ended", 2);
    await usage.settle();
    expect(usage.props("flow_ended")).toMatchObject([
      { flow: "cash_new", outcome: "saved", with_comment: true },
      { flow: "cash_edit", outcome: "saved", with_comment: false },
    ]);
    expect(usage.named("detail_action").filter((e) => e.properties.action === "cash_rename")).toHaveLength(1);
    audit(usage);
  } finally {
    if (cashId) await sql`delete from public.transactions where id = ${cashId}`;
    else await sql`delete from public.transactions where merchant_display = ${S.cashNote}`;
  }
});

// ---- „Added 2026-10-24” → Savings (#153 S2) --------------------------------------------------------------------
// Last in the file: it seeds the savings frames' content, which the next file's reset takes away.

test("Savings: savings_chart for mode and month on both screens (months_back bucketed), savings_position_opened with kind and with_month, savings_action for each of the four, and balance_update from savings_detail", async ({ page }) => {
  test.setTimeout(120_000);
  const seed = await seedSavingsFrames(sql);
  const usage = await intercept(page);
  const chart = page.getByTestId("savings-chart");
  const barOf = (k: number) => chart.locator(`button[data-month="${monthsBack(CURRENT, k)}"]`);
  try {
    await gotoHydrated(page, "/oszczednosci");
    await chart.getByRole("radio", { name: "Zmiana", exact: true }).click();
    await barOf(2).click();
    await barOf(2).click();
    await barOf(0).click();
    await barOf(7).click();
    await chart.getByRole("radio", { name: "Stan", exact: true }).click();
    await usage.until("savings_chart", 6);
    expect(usage.props("savings_chart")).toEqual([
      { screen: "savings", action: "mode_zmiana" },
      { screen: "savings", action: "month_selected", months_back: "1-3" },
      { screen: "savings", action: "month_cleared" },
      { screen: "savings", action: "month_selected", months_back: "0" },
      { screen: "savings", action: "month_selected", months_back: "4-11" },
      { screen: "savings", action: "mode_stan" },
    ]);
    for (const sent of usage.named("savings_chart")) expectErgonomics(sent);

    await page.locator(`li[data-position] a[href^="/oszczednosci/${seed.adam}"]`).click();
    await page.waitForURL((url) => url.pathname === `/oszczednosci/${seed.adam}`);
    await usage.until("savings_position_opened", 1);
    expect(usage.props("savings_position_opened")).toEqual([{ kind: "statement", with_month: true }]);
    await chart.getByRole("radio", { name: "Zmiana", exact: true }).click();
    await barOf(1).click();
    await usage.until("savings_chart", 8);
    expect(usage.props("savings_chart").slice(6)).toEqual([
      { screen: "position", action: "mode_zmiana" },
      { screen: "position", action: "month_selected", months_back: "1-3" },
    ]);

    await page.locator(`[data-month-row="${monthsBack(CURRENT, 1)}"] a`).click();
    await page.waitForURL((url) => url.pathname === "/transakcje");
    await page.goBack();
    await page.waitForURL((url) => url.pathname === `/oszczednosci/${seed.adam}`);
    await page.locator("main").getByRole("link", { name: "Transakcje", exact: true }).click();
    await page.waitForURL((url) => url.pathname === "/transakcje");
    await page.goBack();
    await page.waitForURL((url) => url.pathname === `/oszczednosci/${seed.adam}`);
    await page.getByRole("link", { name: "Wgraj wyciąg" }).click();
    await page.waitForURL((url) => url.pathname === "/wiecej/polaczenia");
    // Sent before the next full document load (posthog posts in 3 s batches).
    await usage.until("savings_action", 3);

    await gotoHydrated(page, "/oszczednosci");
    await page.locator(`li[data-position] a[href^="/oszczednosci/${seed.bonds}"]`).click();
    await page.waitForURL((url) => url.pathname === `/oszczednosci/${seed.bonds}`);
    await page.getByRole("link", { name: "Zaktualizuj stan" }).click();
    await page.waitForURL((url) => url.pathname === `/wiecej/aktualizacja-salda/${seed.bonds}`);
    await page.getByLabel("Kwota").fill("321,00");
    await page.getByRole("button", { name: "Zapisz stan" }).click();
    await page.waitForURL((url) => url.pathname === `/oszczednosci/${seed.bonds}`);
    await usage.until("flow_ended", 1);
    await usage.settle();

    expect(usage.props("savings_position_opened")).toEqual([
      { kind: "statement", with_month: true },
      { kind: "manual", with_month: false },
    ]);
    expect(usage.props("savings_action")).toEqual([
      { action: "transactions_month" },
      { action: "transactions_all" },
      { action: "upload_statement" },
      { action: "update_balance" },
    ]);
    for (const sent of usage.named("savings_action")) expectErgonomics(sent);
    expect(usage.props("flow_ended")).toEqual([
      expect.objectContaining({ flow: "balance_update", outcome: "saved", from: "savings_detail" }),
    ]);
    // No position id, savings path or return target in any body.
    for (const body of usage.bodies) {
      for (const id of [seed.bonds, seed.wrzos, seed.adam, seed.ewa]) expect(body).not.toContain(id);
      expect(body).not.toMatch(/\/oszczednosci\/[0-9a-f]{8}-/);
      expect(body).not.toMatch(/wroc|wybrany=|tryb=/);
    }
    audit(usage);
  } finally {
    await sql`delete from public.manual_balances where item_id = ${seed.bonds} and amount_minor = 32100`;
  }
});

// ---- #146 push notifications („Added 2026-10-24”, approved by the owner the same day) ----------------------------

const clearPush = async () => {
  await sql`delete from public.push_subscriptions where user_id = ${fixtures().member.id}`;
  await sql`delete from public.notification_settings where user_id = ${fixtures().member.id}`;
};

test("#146 screen_viewed via notification: the tap marker sends via notification with notification_kind for one of the five kinds, none otherwise, and leaves the address; a reload afterwards is a reload", async ({ page }) => {
  const usage = await intercept(page);
  await gotoHydrated(page, "/wiecej#powiadomienie=large_spend");
  await usage.until("screen_viewed", 1);
  expect(usage.props("screen_viewed")[0]).toEqual({ screen: "/wiecej", via: "notification", notification_kind: "large_spend", ready_ms: expect.any(Number), glint_shown: expect.any(Boolean) });
  await expect.poll(() => new URL(page.url()).hash).toBe("");
  expect(new URL(page.url()).pathname).toBe("/wiecej");
  await reloadHydrated(page);
  await usage.until("screen_viewed", 2);
  expect(usage.props("screen_viewed")[1]).toEqual({ screen: "/wiecej", via: "reload", ready_ms: expect.any(Number), glint_shown: expect.any(Boolean) });
  // The bare marker (a push without a kind) and an unknown kind: a tap, without notification_kind.
  await gotoHydrated(page, "/miesiac#powiadomienie");
  await usage.until("screen_viewed", 3);
  expect(usage.props("screen_viewed")[2]).toEqual({ screen: "/miesiac", via: "notification", ready_ms: expect.any(Number), glint_shown: expect.any(Boolean) });
  await gotoHydrated(page, "/transakcje#powiadomienie=evil");
  await usage.until("screen_viewed", 4);
  expect(usage.props("screen_viewed")[3]).toMatchObject({ screen: "/transakcje", via: "notification" });
  expect(usage.props("screen_viewed")[3]).not.toHaveProperty("notification_kind");
  // Another fragment is not a tap.
  await gotoHydrated(page, "/wiecej/kategorie#powiadomienia");
  await usage.until("screen_viewed", 5);
  expect(usage.props("screen_viewed")[4]).toMatchObject({ screen: "/wiecej/kategorie", via: "reload" });
  await usage.settle();
  for (const body of usage.bodies) expect(body).not.toContain("evil");
  audit(usage);
});

test("#146 notification_setting_changed: a switch sends kind and on; the mode sheet adds mode; the threshold sheet adds its bucket — each once, from the tap", async ({ page }) => {
  await clearPush();
  try {
    await stubPush(page, { standalone: false, permission: "default" });
    const usage = await intercept(page);
    await gotoHydrated(page, "/wiecej/powiadomienia");
    const kind = (k: string) => page.locator(`[data-testid="notification-kind"][data-kind="${k}"]`);
    await kind("deadline").getByRole("switch").click();
    await usage.until("notification_setting_changed", 1);
    await kind("new_rows").getByRole("button", { name: "Tryb nowych transakcji" }).click();
    await page.getByRole("dialog").getByRole("radio", { name: "raz dziennie po 20:00" }).click();
    await usage.until("notification_setting_changed", 2);
    for (const [text, done] of [["1 500", 3], ["400", 4], ["2000", 5]] as const) {
      await kind("large_spend").getByRole("button", { name: "Próg dużego wydatku" }).click();
      await page.getByRole("dialog").getByLabel("Kwota w złotych").fill(text);
      await page.getByRole("dialog").getByRole("button", { name: "Zapisz" }).click();
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await usage.until("notification_setting_changed", done);
    }
    await usage.settle();
    expect(usage.props("notification_setting_changed")).toEqual([
      { kind: "deadline", on: false },
      { kind: "new_rows", on: true, mode: "daily" },
      { kind: "large_spend", on: true, threshold: "1000-1999" },
      { kind: "large_spend", on: true, threshold: "<500" },
      { kind: "large_spend", on: true, threshold: "2000+" },
    ]);
    for (const sent of usage.named("notification_setting_changed")) expectErgonomics(sent);
    for (const body of usage.bodies) for (const amount of ["150000", "40000", "1500", "400"]) {
      expect(body, amount).not.toMatch(new RegExp(`(?<![0-9A-Za-z.\\-+])${amount}(?![0-9A-Za-z.\\-])`));
    }
    audit(usage);
  } finally { await clearPush(); }
});

test("#146 notifications_enable: outcome granted, denied or dismissed from the prompt — once per tap, and no endpoint in any body", async ({ page }) => {
  test.skip(!BUILD_HAS_VAPID_KEY, "needs a build with an invented NEXT_PUBLIC_VAPID_PUBLIC_KEY (the button is disabled without one)");
  await clearPush();
  try {
    const endpoints: string[] = [];
    const outcomes: unknown[] = [];
    for (const answer of ["granted", "denied", "default"] as const) {
      const tab = await page.context().newPage();
      try {
        const next = inventedEndpoint("usage");
        endpoints.push(next);
        await stubPush(tab, { standalone: true, permission: "default", answer, next });
        const usage = await intercept(tab);
        await gotoHydrated(tab, "/wiecej/powiadomienia");
        await tab.getByTestId("device-block").getByRole("button", { name: "Włącz powiadomienia" }).click();
        await usage.until("notifications_enable", 1);
        await usage.settle();
        expect(usage.named("notifications_enable"), answer).toHaveLength(1);
        expectErgonomics(usage.named("notifications_enable")[0]!);
        outcomes.push(...usage.props("notifications_enable"));
        for (const body of usage.bodies) for (const e of endpoints) {
          expect(body).not.toContain(e);
          expect(body).not.toContain(new URL(e).pathname.slice(1));
        }
        audit(usage);
      } finally { await tab.close(); }
    }
    expect(outcomes).toEqual([{ outcome: "granted" }, { outcome: "denied" }, { outcome: "dismissed" }]);
  } finally { await clearPush(); }
});

test("Savings S4 usage: one window_panned per moving swipe, end-month bucket including 12+, window_today; both screens", async ({ page }) => {
  test.setTimeout(90000); // Multiple real PostHog batch intervals, not a UI responsiveness budget.
  await resetHousehold();
  const seed = await seedSavingsFrames(sql, { historyMonths: 34 });
  const usage = await intercept(page);
  try {
    let expected: Record<string, unknown>[] = [];
    for (const [path, screen] of [["/oszczednosci", "savings"], [`/oszczednosci/${seed.adam}`, "position"]]) {
      await gotoHydrated(page, path!);
      const chart = page.getByTestId("savings-chart");
      const pan = async (months: number) => {
        const boxes = await chart.locator("button[data-month]").evaluateAll(els => els.slice(0, 2).map(el => el.getBoundingClientRect().x));
        const dx = (boxes[1]! - boxes[0]!) * months;
        await swipe(chart.locator("[data-pannable]"), 100, 100 + dx);
        await page.waitForTimeout(350);
      };
      await pan(6);
      expected = [...expected, { screen, action: "window_panned", months_back: "4-11" }];
      await usage.until("savings_chart", expected.length);
      expect(usage.props("savings_chart")).toEqual(expected);
      await pan(100); // end now 18 months back, not the first visible month's age
      expected.push({ screen, action: "window_panned", months_back: "12+" });
      await usage.until("savings_chart", expected.length);
      expect(usage.props("savings_chart")).toEqual(expected);
      await pan(100); // oldest allowed window, end 22 months back
      expected.push({ screen, action: "window_panned", months_back: "12+" });
      await usage.until("savings_chart", expected.length);
      await pan(100); // clamped: no event
      expect(usage.props("savings_chart")).toEqual(expected);
      await page.getByRole("button", { name: "dziś ›" }).tap();
      expected.push({ screen, action: "window_today" });
      await usage.until("savings_chart", expected.length);
      expect(usage.props("savings_chart")).toEqual(expected);
    }
    for (const sent of usage.named("savings_chart")) expectErgonomics(sent);
  } finally { audit(usage); await seedFile(); }
});

// This deliberately fails if the first swipe after a reload has no action context (§0). Trusted
// touch input rules out a synthetic-PointerEvent artifact; all analytics still terminate in intercept().
test("Savings S4 usage trusted touch: first pan after reload carries every required action property", async () => {
  await resetHousehold();
  await seedSavingsFrames(sql, { historyMonths: 20 });
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const context = await browser.newContext({ storageState: STATE_PATHS.member, viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true, serviceWorkers: "block" });
  const page = await context.newPage();
  const usage = await intercept(page);
  try {
    await gotoHydrated(page, "http://localhost:3100/oszczednosci");
    const box = (await page.locator('button[data-month]').nth(2).boundingBox())!;
    const x = box.x + 5, y = box.y + 50;
    const cdp = await context.newCDPSession(page);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
    for (let i = 1; i <= 6; i++) {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x + i * 20, y }] });
      await page.waitForTimeout(20);
    }
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await usage.until("savings_chart", 1);
    expect(usage.props("savings_chart")).toEqual([{ screen: "savings", action: "window_panned", months_back: "4-11" }]);
    const event = usage.named("savings_chart")[0]!;
    expect(event.properties, "§0: first trusted swipe must have fresh action context, not a previous click").toHaveProperty("scrolled_before", "0");
    expectErgonomics(event);
  } finally { await context.close(); await browser.close(); await seedFile(); }
});


test("Package 6 C usage: select all sends one bucketed action and no event for legacy uncategorised", async ({ page }) => {
  const usage = await intercept(page);
  await gotoHydrated(page, `/transakcje?q=${encodeURIComponent(S.searchText)}`);
  await longPress(row(page, S.searchRow));
  await page.getByRole('button', {name:'Zaznacz wszystkie',exact:true}).click();
  await expect(page.getByText('Zaznaczono 1',{exact:true})).toBeVisible();
  await usage.until('select_all_used',1);
  expect(usage.props('select_all_used')).toEqual([{selected:'1'}]);
  expectErgonomics(usage.named('select_all_used')[0]!);
  await page.getByRole('button',{name:'Anuluj',exact:true}).click();
  await gotoHydrated(page, '/transakcje');
  await longPress(row(page, S.unc1));
  await page.getByRole('button',{name:'Wszystkie bez kategorii',exact:true}).click();
  await usage.settle();
  expect(usage.named('select_all_used')).toHaveLength(1);
  audit(usage);
});

// ---- #228 M3: the (app) ↔ (plan) move is a screen change, not a cold open ----------------------------------------

test("#228 M3: Miesiąc budget → Plan roku → FinHub sends no second app_opened and no reload; each move is one screen_viewed with from_screen", async ({ page }) => {
  const f = await seedPlanFrame(sql);
  const usage = await intercept(page);
  await gotoHydrated(page, `/miesiac/budzet?miesiac=${f.year}-01`);
  await usage.until("app_opened", 1);
  await usage.until("screen_viewed", 1);

  await page.getByRole("link", { name: "Plan roku ›" }).click();
  await expect(page).toHaveURL(`/plan/${f.year}`);
  await usage.until("screen_viewed", 2);
  await page.getByRole("button", { name: "FinHub", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/miesiac/budzet\\?miesiac=${f.year}-01`));
  await usage.until("screen_viewed", 3);
  await usage.settle();

  expect(usage.named("app_opened"), "one cold open: the page load").toHaveLength(1);
  const [first, toPlan, back] = usage.props("screen_viewed");
  expect(first).toMatchObject({ screen: "/miesiac/budzet", via: "reload" });
  for (const [moved, from, to] of [[toPlan, "/miesiac/budzet", "/plan/[rok]"], [back, "/plan/[rok]", "/miesiac/budzet"]] as const) {
    expect(moved).toMatchObject({ screen: to, from_screen: from });
    expect(moved!.via).not.toBe("reload");
    expect(moved!.ready_ms as number).toBeGreaterThanOrEqual(0);
    expect(moved!.ready_ms as number, "timed from the tap, not from the page load").toBeLessThan(30_000);
  }
  expect(usage.named("screen_viewed")).toHaveLength(3);
  audit(usage);
});

test('#230 HM4 AC6: only completed row swipes send direction; seen undo sends undo_used seen', async ({ page }) => {
  const usage = await intercept(page);
  const before = await sql`select user_id,baseline::text,seen_at::text from member_seen where user_id=${fixtures().member.id}`;
  try {
    await newSince(sql,fixtures().member.id);
    await gotoHydrated(page,`/transakcje?miesiac=${CURRENT}&q=${encodeURIComponent(S.unc1)}`);
    const target = row(page,S.unc1);
    await expect(target).toHaveAttribute('data-new','true');
    await swipe(target,150,221); // below threshold
    await swipe(target,10,120); // system Back edge
    await swipe(target,150,250,300,450); // vertical scroll
    const response = () => page.waitForResponse(r => r.request().method() === 'POST' && !!r.request().headers()['next-action']);
    const mark = response();
    await swipe(target,150,222);
    await mark;
    await expect(page.getByRole('status')).toContainText('Oznaczono jako widziane.');
    const undo = response();
    await page.getByRole('button',{ name:'Cofnij' }).click();
    await undo;
    await expect(target).toHaveAttribute('data-new','true');
    await swipe(target,260,160);
    const comment = page.getByRole('dialog',{ name:'Komentarz' });
    await expect(comment).toBeVisible();
    await comment.getByRole('button',{ name:'Zamknij' }).click();
    const secondMark = response();
    await swipe(target,150,250);
    await secondMark;
    await expect(target).not.toHaveAttribute('data-new','true');
    await swipe(target,150,250); // not new: no completed right action, no event
    await usage.until('row_swiped',3);
    await usage.until('undo_used',1);
    await usage.settle();
    expect(usage.props('row_swiped')).toEqual([
      { direction:'right',screen:'/transakcje' },
      { direction:'left',screen:'/transakcje' },
      { direction:'right',screen:'/transakcje' },
    ]);
    expect(usage.props('undo_used')).toEqual([{ action:'seen',seconds_after:expect.any(Number) }]);
    audit(usage);
  } finally {
    await sql`delete from transaction_cleared where user_id=${fixtures().member.id} and transaction_id=${ids.unc1!}`;
    await sql`delete from member_seen where user_id=${fixtures().member.id}`;
    for (const old of before) await sql`insert into member_seen(user_id,baseline,seen_at) values (${old.user_id},${old.baseline}::text::timestamptz,${old.seen_at}::text::timestamptz)`;
  }
});


// ---- #229 (verifier, 2026-11-06): full coverage, transaction context, PostHog's own capture --------------------------

test("#229 B own capture: $pageview, $pageleave, $web_vitals, $dead_click and $$heatmap leave masked — route templates, numbers, tags; nothing is fetched from PostHog", async ({ page }) => {
  test.setTimeout(120_000);
  const usage = await intercept(page);
  const requests: string[] = [];
  page.on("request", (request) => requests.push(request.url()));
  // A cold open on a row whose merchant is a URL, with typed text in the query, a campaign value and a hash.
  await gotoHydrated(page, `/transakcje/${ids.urlRow}?q=${ADV.typed}&utm_source=${ADV.utm}#${ADV.typed}`);
  await usage.until("$pageview", 1);
  // A dead click on the amount (nothing happens), then a rage click on the title.
  await page.locator("[data-details-amount]").click();
  await page.waitForTimeout(3_500);
  await page.locator("[data-details-title]").click({ clickCount: 3 });
  await page.waitForTimeout(6_000); // heatmaps flush every 5 s, web vitals after 5 s
  // A client-side navigation (a tab): a second $pageview, whose previous page is the details with the id.
  await nav(page).getByRole("link", { name: "Miesiąc" }).click();
  await page.waitForURL((url) => url.pathname === "/miesiac");
  await usage.until("$pageview", 2);
  // The page leaves: `pagehide`, the event posthog-js sends $pageleave on (simulated, as the resume test simulates
  // visibilitychange: a real unload's beacon is not reliably seen by page.route), then a full navigation away.
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: false })));
  await page.waitForTimeout(1_000);
  await gotoHydrated(page, `/wiecej?q=${ADV.typed}`);
  await usage.until("screen_viewed", 2);
  await page.waitForTimeout(6_000);
  await usage.settle();

  const kinds = Object.fromEntries(["$pageview", "$pageleave", "$web_vitals", "$dead_click", "$$heatmap"].map((k) => [k, usage.named(k)]));
  // One real body of each kind, for /cto's reading by eye (§4).
  for (const [kind, events] of Object.entries(kinds)) console.log(`#229 sample ${kind}: ${events[0] === undefined ? "NONE" : JSON.stringify(events[0])}`);
  expect(usage.unseen, "every POST to /ingest had a readable body").toEqual([]);
  for (const [kind, events] of Object.entries(kinds)) expect(events.length, `${kind} was captured`).toBeGreaterThan(0);
  const view = usage.named("$pageview")[0]!.properties;
  expect(view.$current_url).toBe("/transakcje/[id]");
  expect(view.$pathname).toBe("/transakcje/[id]");
  expect(view).not.toHaveProperty("title");
  // Rage clicks arrive inside the heatmaps as points of type rageclick; no standalone $rageclick.
  const points = usage.named("$$heatmap").flatMap((e) => Object.values(e.properties.$heatmap_data as Record<string, { type: string }[]>).flat());
  expect(points.map((point) => point.type)).toContain("rageclick");
  expect(usage.named("$rageclick")).toHaveLength(0);
  expect(usage.named("$autocapture")).toHaveLength(0);
  // Where, if anywhere, a query value of the address survives: no typed text in any event; nothing of the query at all
  // in the five kinds (their URL properties are route templates with no query, §0).
  expect(carriers(usage, ADV.typed), "typed text of the address travels in").toEqual([]);
  expect(carriers(usage, ADV.utm).filter((where) => OWN_KINDS.includes(where.split(" ")[0]!)), "a query value travels in one of the five kinds").toEqual([]);
  expect(carriers(usage, `zq${tok}.example`), "the URL-shaped merchant travels in").toEqual([]);
  // Every body, all five kinds included, is free of the seeds, the id, the typed query.
  const bodies = usage.bodies.join("\n");
  for (const value of [ids.urlRow!, ids.ctx!, ADV.typed, ADV.urlMerchant, `zq${tok}.example`, "1 234,56", "1\u00a0234,56"]) expect(bodies, `a body carries ${value}`).not.toContain(value);
  // Remote config, flags and the library's own scripts are never asked for; nothing goes to a PostHog host.
  const ingest = requests.filter((url) => new URL(url).pathname.startsWith("/ingest"));
  for (const url of ingest) expect(new URL(url).pathname, url).not.toMatch(/flags|decide|config|array|static|\.js$/);
  expect(requests.filter((url) => /posthog\.com/.test(url)), "no request to a PostHog host").toEqual([]);
  audit(usage);
});

test("#229 adversarial, beyond the ACs (pre-existing since #120): a campaign value in the address (?utm_source=) leaves on FinHub's own events and $identify — §0 drops query values", async ({ page }) => {
  test.setTimeout(60_000);
  const usage = await intercept(page);
  await gotoHydrated(page, `/transakcje?utm_source=${ADV.utm}`);
  await usage.until("screen_viewed", 1);
  await nav(page).getByRole("link", { name: "Więcej" }).click();
  await usage.until("screen_viewed", 2);
  await usage.settle();
  expect(carriers(usage, ADV.utm), "a query value of the address travels in").toEqual([]);
});

// Round 2 verifier: WebKit trims a cross-origin referrer to its origin under the default referrer policy
// (strict-origin-when-cross-origin; observed 2026-11-06: `https://duckduckgo.com/`), so posthog-js never sees the `q=`
// here. This test therefore shows only that nothing leaves live under the default policy; the scrubber's own gap for
// `ph_keyword` (a referring page with `unsafe-url`) is asserted in `tests/usage/usage-229-round2.test.ts`.
test("#229 round 2 adversarial: arriving from a search engine whose address carries ?q=<typed>, the typed keyword (PostHog's ph_keyword) leaves on no event — §0 never sends typed search text or a query value", async ({ page }) => {
  test.setTimeout(60_000);
  const usage = await intercept(page);
  const keyword = `kwzq${tok}`;
  await page.goto(`/transakcje?utm_medium=${ADV.utm}`, { referer: `https://duckduckgo.com/?q=${keyword}` });
  const referrer = await page.evaluate(() => document.referrer);
  test.info().annotations.push({ type: "referrer seen by the page", description: referrer });
  expect(referrer, "a search-engine referrer reached the page").toMatch(/^https:\/\/duckduckgo\.com\//);
  await usage.until("screen_viewed", 1);
  await nav(page).getByRole("link", { name: "Więcej" }).click();
  await usage.until("screen_viewed", 2);
  await usage.settle();
  expect(carriers(usage, keyword), "the referrer's typed keyword travels in").toEqual([]);
  expect(carriers(usage, ADV.utm), "a campaign value of the address travels in").toEqual([]);
});

test("#229 A transaction context: a 49,99 EUR credit in a slug-named category carries in, <50, foreign, its group's slug, bank, its age — on the list (tx_new) and on details; comment flows from the drawer and the card; the kebab", async ({ page }) => {
  test.setTimeout(120_000);
  const usage = await intercept(page);
  const before = await sql`select user_id,baseline::text,seen_at::text from member_seen where user_id=${fixtures().member.id}`;
  try {
    await newSince(sql, fixtures().member.id);
    await gotoHydrated(page, `/transakcje?miesiac=${CURRENT}&q=${encodeURIComponent(ADV.ctxRow)}`);
    const target = row(page, ADV.ctxRow);
    await expect(target).toHaveAttribute("data-new", "true");
    // The single drawer from the row's badge, dismissed: opened_by badge, the context with tx_new.
    await target.getByRole("button", { name: ADV.slugCategory }).click();
    await expect(categoryScreen(page)).toBeVisible();
    await categoryScreen(page).getByRole("button", { name: "Transakcje" }).click();
    await expect(categoryScreen(page)).toHaveCount(0);
    await usage.until("category_sheet_closed", 1);
    const sheet = usage.named("category_sheet_closed")[0]!.properties;
    expect(own(sheet)).toMatchObject({ sheet: "single", outcome: "dismissed", opened_by: "badge" });
    expect(tx(sheet)).toEqual({ ...CTX, tx_new: true });

    // The comment drawer by a left swipe: closed by its button, then by the backdrop, then saved.
    const comment = page.getByRole("dialog", { name: "Komentarz" });
    await swipe(target, 260, 160);
    await expect(comment).toBeVisible();
    await comment.getByRole("textbox").fill(ADV.typed);
    await comment.getByRole("button", { name: "Zamknij" }).click();
    await expect(comment).toHaveCount(0);
    await usage.until("flow_ended", 1);
    await swipe(target, 260, 160);
    await expect(comment).toBeVisible();
    await page.mouse.click(196, 40); // the backdrop, above the sheet
    await expect(comment).toHaveCount(0);
    await usage.until("flow_ended", 2);
    await swipe(target, 260, 160);
    await expect(comment).toBeVisible();
    await comment.getByRole("textbox").fill(ADV.typed);
    await comment.getByRole("button", { name: "Zapisz" }).click();
    await expect(comment).toHaveCount(0);
    await usage.until("flow_ended", 3);
    await usage.settle();
    const swipes = usage.named("row_swiped");
    expect(swipes).toHaveLength(3);
    for (const sent of swipes) expect(tx(sent.properties)).toEqual({ ...CTX, tx_new: true });
    const comments = usage.named("flow_ended");
    expect(comments.map((e) => own(e.properties))).toEqual([
      { flow: "comment", from: "list", outcome: "abandoned", abandoned_by: "button", duration_ms: expect.any(Number) },
      { flow: "comment", from: "list", outcome: "abandoned", abandoned_by: "backdrop", duration_ms: expect.any(Number) },
      { flow: "comment", from: "list", outcome: "saved", duration_ms: expect.any(Number) },
    ]);
    for (const sent of comments) expect(tx(sent.properties)).toMatchObject(CTX);
    expectErgonomics(comments[2]!);

    // Details: the kebab once (closing it sends nothing), the comment card saved empty (= deleted), then left by Anuluj.
    await gotoHydrated(page, `/transakcje/${ids.ctx}`);
    const kebab = page.getByRole("main").getByRole("button", { name: "Więcej", exact: true });
    await kebab.click();
    await expect(page.getByRole("menu")).toBeVisible();
    await kebab.click();
    await expect(page.getByRole("menu")).toHaveCount(0);
    await page.locator("[data-comment-card]").click();
    const field = page.getByRole("main").getByRole("textbox");
    await field.fill("");
    await page.getByRole("main").getByRole("button", { name: "Zapisz" }).click();
    await expect(page.locator("[data-comment-card]")).toBeVisible();
    await page.locator("[data-comment-card]").click();
    await page.getByRole("main").getByRole("textbox").fill(ADV.typed);
    await page.getByRole("main").getByRole("button", { name: "Anuluj" }).click();
    await expect(page.locator("[data-comment-card]")).toBeVisible();
    // The single drawer from the details screen: opened_by details.
    await page.locator('[data-track="detail-category"]').first().click();
    await expect(categoryScreen(page)).toBeVisible();
    await categoryScreen(page).getByRole("button").first().click();
    await expect(categoryScreen(page)).toHaveCount(0);
    await usage.until("flow_ended", 5);
    await usage.until("category_sheet_closed", 2);
    await usage.settle();
    const detail = usage.named("detail_action");
    expect(detail.map((e) => own(e.properties))).toEqual([{ action: "menu_opened" }, { action: "comment_edit" }, { action: "comment_edit" }]);
    for (const sent of detail) expect(tx(sent.properties)).toMatchObject(CTX);
    expect(usage.named("flow_ended").slice(3).map((e) => own(e.properties))).toEqual([
      { flow: "comment", from: "details", outcome: "deleted", duration_ms: expect.any(Number) },
      { flow: "comment", from: "details", outcome: "abandoned", duration_ms: expect.any(Number) },
    ]);
    const fromDetails = usage.named("category_sheet_closed")[1]!.properties;
    expect(own(fromDetails)).toMatchObject({ sheet: "single", opened_by: "details" });
    expect(tx(fromDetails)).toMatchObject(CTX);
    audit(usage);
  } finally {
    await sql`delete from public.transaction_comments where transaction_id = ${ids.ctx!}`.catch(() => undefined);
    await sql`delete from transaction_cleared where user_id=${fixtures().member.id} and transaction_id=${ids.ctx!}`;
    await sql`delete from member_seen where user_id=${fixtures().member.id}`;
    for (const old of before) await sql`insert into member_seen(user_id,baseline,seen_at) values (${old.user_id},${old.baseline}::text::timestamptz,${old.seen_at}::text::timestamptz)`;
  }
});

test("#229 A list controls: the search's × sends search_cleared once; a long press multi_select_started; „Odznacz wszystko” selection_cleared; the filter's category picker category_picker_closed once", async ({ page }) => {
  test.setTimeout(90_000);
  const usage = await intercept(page);
  await gotoHydrated(page, "/transakcje");
  const search = page.getByRole("searchbox", { name: "Szukaj w całej historii" });
  await search.click();
  await search.fill(ADV.typed);
  await usage.until("search_settled", 1);
  await page.getByRole("button", { name: "Wyczyść wyszukiwanie" }).click();
  await usage.until("search_cleared", 1);
  await longPress(row(page, S.unc2));
  await usage.until("multi_select_started", 1);
  await page.getByRole("button", { name: "Odznacz wszystko" }).click();
  await usage.until("selection_cleared", 1);
  await page.getByRole("button", { name: "Anuluj" }).click();
  await usage.until("multi_select_ended", 1);

  await gotoHydrated(page, "/transakcje/filtry/kategorie");
  const picker = page.getByRole("searchbox", { name: /Szukaj wśród/ });
  await picker.fill(S.catA);
  await page.getByRole("checkbox", { name: new RegExp(S.catA) }).or(page.getByRole("button", { name: new RegExp(S.catA) })).first().click();
  await picker.fill("");
  await page.getByRole("button", { name: "Wyczyść" }).click();
  await page.getByRole("button", { name: /^Gotowe/ }).click();
  await page.waitForURL((url) => url.pathname !== "/transakcje/filtry/kategorie");
  await usage.until("category_picker_closed", 1);
  await usage.settle();
  expect(usage.props("search_cleared")).toEqual([{ results_before: "0" }]);
  expect(usage.props("multi_select_started")).toEqual([{ via: "long_press" }]);
  expectErgonomics(usage.named("multi_select_started")[0]!);
  expect(usage.props("selection_cleared")).toEqual([{ selected: "1" }]);
  expect(usage.props("category_picker_closed")).toEqual([{ searched: true, cleared: true, toggles: "1" }]);
  audit(usage);
});

test("#229 A cash delete: the menu's Usuń sends cash_delete_open; „Nie, zostaw” ends cash_delete abandoned; „Tak, usuń” ends it deleted, with the cash context; no cash_edit", async ({ page }) => {
  test.setTimeout(90_000);
  const usage = await intercept(page);
  await gotoHydrated(page, `/transakcje/${ids.cashDel}`);
  await page.getByRole("main").getByRole("button", { name: "Więcej", exact: true }).click();
  await page.getByRole("menuitem", { name: "Usuń", exact: true }).click();
  await page.waitForURL((url) => url.pathname.endsWith("/edytuj"));
  const question = page.getByRole("group", { name: "Potwierdź usunięcie" });
  await question.getByRole("button", { name: "Nie, zostaw" }).click();
  await expect(question).toHaveCount(0);
  await usage.until("flow_ended", 1);
  await page.getByRole("button", { name: /^Usuń/ }).click();
  await question.getByRole("button", { name: "Tak, usuń" }).click();
  await page.waitForURL((url) => !url.pathname.endsWith("/edytuj"));
  await usage.until("flow_ended", 2);
  await usage.settle();
  const opened = usage.named("detail_action").filter((e) => e.properties.action !== "menu_opened");
  expect(opened.map((e) => own(e.properties))).toEqual([{ action: "cash_delete_open" }]);
  expect(tx(opened[0]!.properties)).toMatchObject({ tx_source: "cash", tx_direction: "out", tx_amount: "50-199", tx_foreign: false });
  const flows = usage.named("flow_ended");
  expect(flows.map((e) => own(e.properties))).toEqual([
    { flow: "cash_delete", outcome: "abandoned", duration_ms: expect.any(Number) },
    { flow: "cash_delete", outcome: "deleted", duration_ms: expect.any(Number) },
  ]);
  for (const sent of flows) expect(tx(sent.properties)).toMatchObject({ tx_source: "cash" });
  expect(usage.props("flow_ended").filter((p) => p.flow === "cash_edit")).toEqual([]);
  audit(usage);
});

test("#229 A month lock: Odblokuj then Anuluj sends opened_not_unlocked once, from the banner on Transakcje and from Miesiąc's button", async ({ page }) => {
  const usage = await intercept(page);
  await setClosed(sql, PAST, true);
  try {
    await gotoHydrated(page, `/transakcje?miesiac=${PAST}`);
    await page.getByRole("button", { name: "Odblokuj", exact: true }).click();
    const sheet = page.getByRole("dialog", { name: /Odblokować/ });
    await sheet.getByRole("button", { name: "Anuluj" }).click();
    await expect(sheet).toHaveCount(0);
    await usage.until("month_close", 1);
    await gotoHydrated(page, `/miesiac?miesiac=${PAST}`);
    await page.getByRole("button", { name: /^Odblokuj / }).click();
    await sheet.getByRole("button", { name: "Anuluj" }).click();
    await expect(sheet).toHaveCount(0);
    await usage.until("month_close", 2);
    await usage.settle();
    expect(usage.props("month_close")).toEqual([
      { outcome: "opened_not_unlocked", from: "banner" },
      { outcome: "opened_not_unlocked", from: "miesiac_button" },
    ]);
    audit(usage);
  } finally {
    await setClosed(sql, PAST, false);
  }
});

test("#229 A Więcej admin: Kategorie search once per search, add and rename on the saved result, the menu on the tap; Sprzedawcy search, filter and open on the tap; Home's ↻", async ({ page }) => {
  test.setTimeout(90_000);
  const usage = await intercept(page);
  try {
    await gotoHydrated(page, "/wiecej/kategorie");
    const search = page.getByTestId("kategorie-search");
    await search.fill("q");
    await search.fill(ADV.typed);
    await search.fill("");
    await page.getByTestId("kategorie-add").click();
    const add = page.getByRole("dialog", { name: "Nowa kategoria" });
    await add.getByTestId("dodaj-swatch").filter({ hasText: "Dom" }).click();
    await add.getByRole("button", { name: "Dodaj", exact: true }).click();
    await expect(add.getByRole("alert")).toBeVisible(); // refused: no name — no event
    await add.getByTestId("dodaj-name").fill(ADV.newCategory);
    await add.getByRole("button", { name: "Dodaj", exact: true }).click();
    await expect(add).toHaveCount(0);
    await page.getByRole("button", { name: `Opcje: ${ADV.newCategory}` }).click();
    await page.getByTestId("kategoria-rename").click();
    const rename = page.getByRole("dialog", { name: "Zmień nazwę" });
    await rename.getByTestId("rename-name").fill(ADV.renamed);
    await rename.getByRole("button", { name: "Zapisz" }).click();
    await expect(rename).toHaveCount(0);
    await usage.until("category_admin", 4);

    await gotoHydrated(page, "/wiecej/sprzedawcy");
    await page.getByTestId("sprzedawcy-search").fill(ADV.typed);
    await page.getByTestId("sprzedawcy-search").fill("");
    const chips = page.getByTestId("sprzedawcy-chip");
    await chips.nth(1).click();
    await chips.nth(1).click(); // the same chip again: no change, no event
    await chips.nth(0).click();
    await usage.until("merchant_admin", 3);

    await gotoHydrated(page, "/");
    await page.getByRole("button", { name: "Odśwież" }).click();
    await usage.until("home_refreshed", 1);
    await usage.settle();
    expect(usage.props("category_admin")).toEqual([{ action: "search" }, { action: "add" }, { action: "menu_opened" }, { action: "rename" }]);
    expect(usage.props("merchant_admin")).toEqual([{ action: "search" }, { action: "filter" }, { action: "filter" }]);
    expect(usage.props("home_refreshed")).toEqual([{ trigger: "button" }]);
    expectErgonomics(usage.named("home_refreshed")[0]!);
    audit(usage);
  } finally {
    // add_category gives every existing plan a side and a line for the new category (#228 M3 leaves a plan).
    const added = sql`(select id from public.categories where name in (${ADV.newCategory}, ${ADV.renamed}))`;
    await sql`delete from public.budget_lines where category_id in ${added}`;
    await sql`delete from public.budget_category_sides where category_id in ${added}`;
    await sql`delete from public.categories where name in (${ADV.newCategory}, ${ADV.renamed})`;
  }
});

// Standard A.1 AC14: UnlockSheet's onClose sends one month_close; count that actual caller
// effect in the browser, rather than equating one removed dialog with one callback.
test('standard A.1 repeated dismissals produce exactly one caller close event', async ({ page }) => {
  test.setTimeout(60_000);
  const usage = await intercept(page);
  const month = previousMonth(previousMonth(warsawToday().slice(0, 7)));
  const wasClosed = (await sql`select 1 from public.closed_months where month = ${`${month}-01`}`).length > 0;
  try {
    await setClosed(sql, month, true);
    await gotoHydrated(page, `/miesiac?miesiac=${month}`);
    for (const [index, method] of ['dim twice during rise', 'Escape twice', 'Escape then dim'].entries()) {
      await page.getByRole('button', { name: /^Odblokuj / }).click();
      const sheet = page.getByRole('dialog');
      await expect(sheet).toHaveAttribute('open', '');
      if (index > 0) await page.waitForTimeout(550);
      if (method.startsWith('dim')) {
        await page.touchscreen.tap(10, 50); await page.touchscreen.tap(10, 50);
      } else {
        await page.keyboard.press('Escape');
        if (method === 'Escape twice') await page.keyboard.press('Escape');
        else await page.touchscreen.tap(10, 50);
      }
      await expect(sheet).toHaveCount(0);
      await usage.until('month_close', index + 1);
      await usage.settle();
      expect(usage.props('month_close'), method).toEqual(Array.from({ length: index + 1 }, () => ({ outcome: 'opened_not_unlocked', from: 'miesiac_button' })));
    }
    audit(usage);
  } finally {
    if (!wasClosed) await setClosed(sql, month, false);
  }
});
