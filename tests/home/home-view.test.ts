import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { describe, expect, test } from "vitest";
import * as syncBanner from "../../supabase/functions/_shared/health/syncBanner.ts";
import * as calendar from "../../supabase/functions/_shared/calendar.ts";
import * as labels from "../../supabase/functions/_shared/month/labels.ts";
import * as money from "../../supabase/functions/_shared/money.ts";
import * as manualBalances from "../../supabase/functions/_shared/manual/balances.ts";
import * as manualForm from "../../src/lib/manual/form.ts";
import * as plural from "../../supabase/functions/_shared/plural.ts";
import * as instant from "../../supabase/functions/_shared/seen/instant.ts";
import * as names from "../../supabase/functions/_shared/text/names.ts";
import * as schedule from "../../supabase/functions/_shared/schedule/sync.ts";
import * as accounts from "../../src/lib/transakcje/accounts.ts";
import type { HomeData, ConnectionRecord, AccountRecordWithBalances, ManualItemRecord } from "../../src/lib/home/data";
import type { ListRow } from "../../supabase/functions/_shared/transactions/filter";

// Vitest intentionally has no Next alias resolver. Compile the pure server-side
// builder in isolation; the row adapter here is an identity seam, not an expectation.
const source = readFileSync(process.env.FINHUB_HOME_MUTANT ?? new URL("../../src/lib/home/view.ts", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const modules: Record<string, object> = {
  "@shared/health/syncBanner.ts": syncBanner,
  "@shared/calendar.ts": calendar,
  "@shared/month/labels.ts": labels,
  "@shared/money.ts": money,
  "@shared/manual/balances.ts": manualBalances,
  "@/lib/manual/form": manualForm,
  "@shared/plural.ts": plural,
  "@shared/seen/instant.ts": instant,
  // One name order for the app (2026-10-29): Home sorts its labels through it.
  "@shared/text/names.ts": names,
  "@shared/schedule/sync.ts": schedule,
  "@/lib/transakcje/accounts": accounts,
  "@/lib/transakcje/view": {
    buildRows: (_data: unknown, rows: ListRow[]) => rows,
    dayNetOf: () => ({ text: "−1,01 zł" }),
    UNAVAILABLE: "—",
  },
};
const exports: Record<string, unknown> = {};
runInNewContext(compiled, {
  exports, require: (id: string) => {
    if (!(id in modules)) throw new Error(`Unexpected Home import: ${id}`);
    return modules[id];
  },
  Intl, Date,
});
const { buildBalanceCards, buildHeader, buildLists, earlierButtonText } = exports as {
  buildBalanceCards: typeof import("../../src/lib/home/view")["buildBalanceCards"];
  buildHeader: typeof import("../../src/lib/home/view")["buildHeader"];
  buildLists: typeof import("../../src/lib/home/view")["buildLists"];
  earlierButtonText: typeof import("../../src/lib/home/view")["earlierButtonText"];
};

const active = (id: string, bank: string, sync: string | null): ConnectionRecord => ({
  id, institution_name: bank, status: "active", last_successful_sync_at: sync,
});
const row = (id: string, date: string): ListRow => ({
  id, accountId: null, resolvedDate: date, amountMinor: 101, currency: "PLN",
  direction: "DBIT", merchantDisplay: id, descriptionRaw: null, categoryId: null,
  categoryIsOwnTransfer: false, excludedFromTotals: false,
});
function home(overrides: Partial<HomeData> = {}): HomeData {
  return {
    now: new Date("2026-09-29T10:00:00Z"), today: "2026-09-29", yesterday: "2026-09-28",
    data: { rows: [], pendingIds: [], newIds: [], categories: [], accounts: [] },
    recent: [], earlierNew: [], connections: [], accounts: [], manualItems: [],
    ...overrides,
  };
}

describe("job 2 Home AC9 and AC13", () => {
  test("uses the oldest active bank, ignoring a still older expired bank", () => {
    const result = buildHeader(home({ connections: [
      active("fresh", "Bank Fresh", "2026-09-29T10:00:00Z"),
      active("stale", "Bank Stale", "2026-09-29T04:00:00Z"),
      { ...active("expired", "Expired", "2026-09-28T01:00:00Z"), status: "expired" },
    ] }));
    expect(result.sync).toBe("Zsynchronizowano 6:00 · następna 13:00");
    expect(result.date).toBe("wtorek, 29 września");
  });

  test("an active bank that never synced is named even when another has synced", () => {
    expect(buildHeader(home({ connections: [
      active("one", "Invented One", "2026-09-29T10:00:00Z"),
      active("two", "Invented Two", null),
    ] })).sync).toBe("Invented Two: jeszcze nie zsynchronizowano · następna 13:00");
  });

  test.each([
    ["2026-09-29T04:59:59Z", "7:00"],
    ["2026-09-29T05:00:00Z", "13:00"],
    ["2026-09-29T10:59:59Z", "13:00"],
    ["2026-09-29T11:00:00Z", "20:00"],
    ["2026-09-29T17:59:59Z", "20:00"],
    ["2026-09-29T18:00:00Z", "7:00"],
  ])("next Warsaw run after %s is %s", (instant, next) => {
    expect(buildHeader(home({ now: new Date(instant) })).sync).toContain(`następna ${next}`);
  });

  test("an empty today states the last sync and next schedule time", () => {
    const lists = buildLists(home({ connections: [active("one", "Invented", "2026-09-29T08:01:00Z")] }));
    expect(lists.today.empty).toBe("Brak transakcji · ostatnia synchronizacja 10:01, następna 13:00");
  });

  test("owner 2026-10-19: an empty yesterday reads only „Brak transakcji”, with no sync times", () => {
    const synced = buildLists(home({ connections: [active("one", "Invented", "2026-09-29T08:01:00Z")] }));
    expect(synced.yesterday.empty).toBe("Brak transakcji");
    expect(buildLists(home({ connections: [] })).yesterday.empty).toBe("Brak transakcji");
  });

  test("single-digit sync hours retain two-digit minutes in header and empty days", () => {
    const data = home({ connections: [active("one", "Invented", "2026-09-29T05:05:00Z")] });
    expect(buildHeader(data).sync).toBe("Zsynchronizowano 7:05 · następna 13:00");
    expect(buildLists(data).today.empty).toBe(
      "Brak transakcji · ostatnia synchronizacja 7:05, następna 13:00",
    );
  });

  test("Warsaw sync clock and next run cross spring and autumn DST changes", () => {
    const spring = home({ now: new Date("2027-03-27T19:00:00Z"),
      connections: [active("one", "Invented", "2027-03-27T18:05:00Z")] });
    expect(buildHeader(spring).sync).toBe("Zsynchronizowano 19:05 · następna 7:00");
    const autumn = home({ now: new Date("2026-10-24T18:00:00Z"),
      connections: [active("one", "Invented", "2026-10-25T01:05:00Z")] });
    expect(buildHeader(autumn).sync).toBe("Zsynchronizowano 25.10 2:05 · następna 7:00");
  });
});

describe("job 2 Home AC11 and AC12", () => {
  const account = (
    id: string, connection_id: string, kind: string,
    balances: AccountRecordWithBalances["balances"],
  ): AccountRecordWithBalances => ({ id, connection_id, kind, currency: "PLN", balances });
  const balance = (balance_type: "ITBD" | "ITAV", amount_minor: number, currency = "PLN") =>
    ({ balance_type, amount_minor, currency });

  test("three cards always have the contracted order and empty states", () => {
    const cards = buildBalanceCards([], []);
    expect(cards.map((card) => card.title)).toEqual(["Konta", "Oszczędności i inwestycje", "Zobowiązania"]);
    expect(cards.map((card) => card.empty)).toEqual([
      "Brak podłączonych kont", "Brak pozycji", "Brak kart kredytowych",
    ]);
  });

  // #190 (audit F18, /pm-cpo 2026-10-30) re-expressed this test: an expired bank with no renewal now stays, muted,
  // with „zgoda wygasła” and counts in the total; only `rejected` disappears.
  test("current ITAV alone is available, card debt stays ITBD minus ITAV, an expired bank stays and counts, rejected disappears", () => {
    const cards = buildBalanceCards([
      active("a", "Invented A", null), active("b", "Invented B", null),
      { ...active("x", "Expired", null), status: "expired" },
      { ...active("r", "Rejected", null), status: "rejected" },
    ], [
      account("a1", "a", "current", [balance("ITBD", 101), balance("ITAV", 99999)]),
      account("b1", "b", "current", [balance("ITAV", 202)]),
      account("itbd-only", "b", "current", [balance("ITBD", 500000)]),
      account("missing", "a", "current", []),
      account("card", "a", "card", [balance("ITBD", 10001), balance("ITAV", 6598)]),
      account("card-missing", "b", "card", [balance("ITBD", 5000)]),
      account("expired", "x", "current", [balance("ITAV", 999999)]),
      account("rejected", "r", "card", [balance("ITBD", 999999), balance("ITAV", 1)]),
    ]);
    expect(cards[0]!.lines.map((line) => [line.label, line.amount, line.note, line.muted])).toEqual([
      ["Expired", "9\u00a0999,99 zł", "zgoda wygasła", true],
      ["Invented A", "999,99 zł", null, false], ["Invented B", "2,02 zł", null, false],
    ]);
    expect(cards[0]!.sums).toEqual(["11\u00a0002,00 zł"]);
    expect(cards[2]!.lines.map((line) => [line.label, line.amount])).toEqual([
      ["Invented A", "34,03 zł"], ["Invented B", "—"],
    ]);
    expect(cards[2]!.sums).toEqual(["34,03 zł"]);
  });

  // #190, written by /cto from H1–H3 of `.ai/review/home-expired-190-impl.md` and /pm-cpo's decisions (2026-10-30).
  test("#190: an expired bank's line says „stan z d.mm” (/pm-cpo wording) from the balance's own date, else the fetch day", () => {
    const expired = (id: string, bank: string, created_at: string): ConnectionRecord =>
      ({ ...active(id, bank, null), status: "expired", created_at });
    const cards = buildBalanceCards([expired("x", "Invented Orbita", "2026-05-01T00:00:00Z"), expired("m", "Invented Lazur", "2026-05-01T00:00:00Z")], [
      account("x1", "x", "current", [{ ...balance("ITAV", 1000), reference_date: "2026-10-12", fetched_at: "2026-10-20T10:00:00Z" }]),
      account("m1", "m", "current", [{ ...balance("ITAV", 2000), reference_date: null, fetched_at: "2026-10-03T22:30:00Z" }]),
    ]);
    const notes = Object.fromEntries(cards[0]!.lines.map((line) => [line.label, line.note]));
    expect(notes["Invented Orbita"]).toBe("stan z 12.10");
    // 22:30 UTC on 3.10 is 4.10 in Warsaw.
    expect(notes["Invented Lazur"]).toBe("stan z 4.10");
    expect(cards[0]!.sums).toEqual(["30,00 zł"]);
  });

  test("#190: a renewal hides the expired connection; of several expired ones only the newest stands for the bank", () => {
    const conn = (id: string, status: ConnectionRecord["status"], created_at: string): ConnectionRecord =>
      ({ ...active(id, "Invented Bank", null), status, created_at });
    const accounts = [
      account("old1", "old", "current", [balance("ITAV", 100)]),
      account("mid1", "mid", "current", [balance("ITAV", 200)]),
      account("new1", "new", "current", [balance("ITAV", 400)]),
    ];
    const renewed = buildBalanceCards([conn("old", "expired", "2026-01-01T00:00:00Z"), conn("mid", "expired", "2026-04-01T00:00:00Z"), conn("new", "active", "2026-07-01T00:00:00Z")], accounts);
    expect(renewed[0]!.lines.map((line) => [line.amount, line.muted])).toEqual([["4,00 zł", false]]);
    expect(renewed[0]!.sums).toEqual(["4,00 zł"]);
    const allExpired = buildBalanceCards([conn("old", "expired", "2026-01-01T00:00:00Z"), conn("mid", "expired", "2026-04-01T00:00:00Z")], accounts);
    expect(allExpired[0]!.lines.map((line) => [line.amount, line.muted])).toEqual([["2,00 zł", true]]);
    expect(allExpired[0]!.sums).toEqual(["2,00 zł"]);
  });

  test("mixed currencies are never added together", () => {
    const cards = buildBalanceCards([active("a", "Invented", null)], [
      account("pln", "a", "current", [balance("ITAV", 101)]),
      account("eur", "a", "current", [balance("ITAV", 202, "EUR")]),
    ]);
    expect(cards[0]!.sums).toHaveLength(2);
    expect(cards[0]!.sums).toContain("1,01 zł");
    expect(cards[0]!.sums).toContain("2,02 EUR");
  });

  test("an ITBD-only current account has no figure and contributes no currency total", () => {
    const cards = buildBalanceCards([active("a", "Invented", null)], [
      account("booked-only", "a", "current", [balance("ITBD", 123456)]),
    ]);
    expect(cards[0]!.lines.map((line) => line.amount)).toEqual(["—"]);
    expect(cards[0]!.sums).toEqual(["—"]);
  });
});

describe("manual balances #71 amended Home AC6–AC7 and AC12–AC18; Sosna AC15", () => {
  const item = (id: string, name: string, item_group: ManualItemRecord["item_group"],
    entries: ManualItemRecord["entries"] = []): ManualItemRecord =>
    ({ id, name, item_group, entries });
  const entry = (as_of: string, amount_minor: number) =>
    ({ as_of, amount_minor, note: "Invented note", author: "Ty" });
  const at = (when: string, manual: ManualItemRecord[], accounts: AccountRecordWithBalances[] = [],
    uploaded: Parameters<typeof buildBalanceCards>[4] = []) =>
    buildBalanceCards([active("bank", "Lazur", null)], accounts, manual, new Date(when), uploaded);
  const current = (id: string, amount: number | null): AccountRecordWithBalances => ({
    id, connection_id: "bank", kind: "current", currency: "PLN",
    balances: amount === null ? [] : [{ balance_type: "ITAV", amount_minor: amount, currency: "PLN" }],
  });
  const upload = (accountId: string, name: string, balanceMinor: number): NonNullable<Parameters<typeof buildBalanceCards>[4]>[number] => ({
    accountId, name, balanceMinor, balanceAsOf: "2026-09-30", dataThrough: "2026-09-30",
    lastUploadedAt: "2026-10-01T12:00:00Z", lastUploadedBy: "invented",
  });

  test("AC6: previous month end uses Warsaw, including midnight and leap February", () => {
    expect(calendar.lastDayOfPreviousMonth(new Date("2026-09-30T21:59:59Z"))).toBe("2026-08-31");
    expect(calendar.lastDayOfPreviousMonth(new Date("2026-09-30T22:00:00Z"))).toBe("2026-09-30");
    expect(calendar.lastDayOfPreviousMonth(new Date("2024-02-29T23:00:00Z"))).toBe("2024-02-29");
  });

  test("AC7: debt field says Pozostało do spłaty, other fields Kwota", () => {
    expect(manualForm.amountLabel("zobowiazania")).toBe("Pozostało do spłaty");
    expect(manualForm.amountLabel("konta")).toBe("Kwota");
    expect(manualForm.amountLabel("oszczednosci")).toBe("Kwota");
  });

  test("AC15: no dot on Warsaw 4th, dot from 5th; exact prior-month end is fresh", () => {
    const records = [item("old", "Old", "oszczednosci", [entry("2026-09-29", 100)]),
      item("edge", "Edge", "oszczednosci", [entry("2026-09-30", 200)])];
    expect(at("2026-10-04T21:59:59Z", records)[1]!.lines.map((r) => r.stale)).toEqual([false, false]);
    expect(at("2026-10-04T22:00:00Z", records)[1]!.lines.map((r) => r.stale)).toEqual([false, true]);
    expect(manualBalances.isManualStale(null, new Date("2026-10-04T21:59:59Z"))).toBe(false);
    expect(manualBalances.isManualStale(null, new Date("2026-10-04T22:00:00Z"))).toBe(true);
    expect(manualBalances.isManualStale("2026-02-28", new Date("2026-03-05T12:00:00Z"))).toBe(false);
    expect(manualBalances.isManualStale("2026-02-27", new Date("2026-03-05T12:00:00Z"))).toBe(true);
  });

  test("AC12, AC14, AC16: newest dated manual value wins, balance-less items vanish, debt is positive", () => {
    const cards = at("2026-10-05T12:00:00Z", [
      item("missing", "Without balance", "konta"),
      item("cash", "Cash", "konta", [entry("2026-09-30", 23456), entry("2026-09-29", 999999)]),
      item("debt", "Debt", "zobowiazania", [entry("2026-09-30", 98766)]),
    ], [current("bank-account", 98765)]);
    expect(cards[0]!.lines.map((r) => r.label)).toEqual(["Lazur", "Cash"]);
    expect(cards[0]!.sums).toEqual(["1\u00a0222,21 zł"]);
    expect(cards[2]!.lines[0]!.amount).toBe("987,66 zł");
    expect(cards[2]!.sums).toEqual(["987,66 zł"]);
    const noFigure = at("2026-10-05T12:00:00Z", [item("missing", "Without balance", "oszczednosci")]);
    expect(noFigure[1]!.lines).toEqual([]);
    expect(noFigure[1]!.sums).toEqual(["—"]);
    expect(noFigure[1]!.empty).toBeNull();
  });

  test("AC17 (amended 413db66): one bank account keeps its app-wide label", () => {
    expect(at("2026-10-05T12:00:00Z", [], [current("one", 101)])[0]!.lines[0]!.label).toBe("Lazur");
  });

  test("AC14, AC17: bank accounts combine; named top three and remainder sum", () => {
    const records = [item("a", "A", "konta", [entry("2026-09-30", 300)]),
      item("b", "B", "konta", [entry("2026-09-30", 200)]),
      item("c", "C", "konta", [entry("2026-09-30", 100)])];
    const card = at("2026-10-05T12:00:00Z", records, [current("one", 101), current("two", 102)])[0]!;
    expect(card.lines.map((r) => [r.label, r.amount])).toEqual([
      ["A", "3,00 zł"], ["Lazur", "2,03 zł"], ["B", "2,00 zł"], ["Pozostałe (1)", "1,00 zł"],
    ]);
    expect(card.sums).toEqual(["8,03 zł"]);
    expect(card.lines.every((r) => !r.label.includes("stan na"))).toBe(true);
  });

  test("AC17: three rows stay named; six rows become three named plus Pozostałe (3) with stale dot", () => {
    const three = [600, 500, 400].map((n, i) => item(`${i}`, `Row ${i}`, "oszczednosci", [entry("2026-09-30", n)]));
    expect(at("2026-10-05T12:00:00Z", three)[1]!.lines).toHaveLength(3);
    const six = [...three, ...[300, 200, 100].map((n, i) => item(`old${i}`, `Old ${i}`, "oszczednosci", [entry("2026-09-29", n)]))];
    const card = at("2026-10-05T12:00:00Z", six)[1]!;
    expect(card.lines.map((r) => r.label)).toEqual(["Row 0", "Row 1", "Row 2", "Pozostałe (3)"]);
    expect(card.lines[3]!.amount).toBe("6,00 zł");
    expect(card.lines[3]!.stale).toBe(true);
    expect(card.sums).toEqual(["21,00 zł"]);
  });

  test("AC17: negative rows sort below positive and zero; a missing figure follows them", () => {
    const connections = [active("positive", "Bank P", null), active("negative", "Bank N", null),
      active("zero", "Bank Z", null), active("missing", "Bank M", null)];
    const accounts = [100, -200, 0, null].map((n, i) => ({ ...current(`a${i}`, n),
      connection_id: connections[i]!.id }));
    const card = buildBalanceCards(connections, accounts, [], new Date("2026-10-05T12:00:00Z"))[0]!;
    expect(card.lines.map((r) => r.amount)).toEqual(["1,00 zł", "0,00 zł", "−2,00 zł", "—"]);
    expect(card.sums).toEqual(["−1,00 zł"]);
  });

  test("Sosna AC15: one uploaded account keeps own name; two sum as Sosna Bank in savings total", () => {
    const first = upload("sosna-one", "Sosna Bank Owner", 10001);
    const second = upload("sosna-two", "Sosna Bank Other", 20002);
    expect(at("2026-10-05T12:00:00Z", [], [], [first])[1]!.lines[0]!.label).toBe(first.name);
    const card = at("2026-10-05T12:00:00Z", [item("cash", "Cash", "oszczednosci", [entry("2026-09-30", 300)])], [], [first, second])[1]!;
    expect(card.lines.map((r) => [r.label, r.amount])).toEqual([["Sosna Bank", "300,03 zł"], ["Cash", "3,00 zł"]]);
    expect(card.sums).toEqual(["303,03 zł"]);
  });

  test("AC18: active item suppresses empty text, including when it has no balance", () => {
    expect(at("2026-10-05T12:00:00Z", [item("x", "Savings", "oszczednosci")])[1]!.empty).toBeNull();
    expect(at("2026-10-05T12:00:00Z", [item("x", "Debt", "zobowiazania")])[2]!.empty).toBeNull();
    expect(at("2026-10-05T12:00:00Z", [])[1]!.empty).toBe("Brak pozycji");
  });
});

describe("job 2 Home AC7 and AC8", () => {
  test("the 00:30 Warsaw boundary is already the next day although UTC is prior day", () => {
    expect(calendar.warsawDate(new Date("2026-09-30T22:30:00Z"))).toBe("2026-10-01");
  });
  test("today and yesterday alone occupy the always-visible sections", () => {
    const today = row("TODAY", "2026-09-29");
    const yesterday = row("YESTERDAY", "2026-09-28");
    const earlier = row("EARLIER", "2026-09-27");
    const lists = buildLists(home({
      recent: [today, yesterday, earlier],
      earlierNew: [earlier],
      data: { rows: [today, yesterday, earlier], pendingIds: [], newIds: ["today", "earlier"],
        categories: [], accounts: [] },
    }));
    expect(lists.today.rows.map((item) => item.id)).toEqual(["TODAY"]);
    expect(lists.yesterday.rows.map((item) => item.id)).toEqual(["YESTERDAY"]);
    expect(lists.earlierCount).toBe(1);
    expect(lists.earlier[0]!.rows.map((item) => item.id)).toEqual(["EARLIER"]);
    expect(lists.earlier[0]!.net).toBeNull();
  });

  test.each([
    [1, "Pokaż 1 nową z wcześniejszych dni"],
    [3, "Pokaż 3 nowe z wcześniejszych dni"],
    [5, "Pokaż 5 nowych z wcześniejszych dni"],
    [12, "Pokaż 12 nowych z wcześniejszych dni"],
    [22, "Pokaż 22 nowe z wcześniejszych dni"],
  ])("Polish button form for %i", (count, expected) => {
    expect(earlierButtonText(count)).toBe(expected);
  });

  test("the earlier button is absent when there are no earlier new rows", () => {
    expect(buildLists(home()).earlierButton).toBeNull();
  });

  // Superseded by the soft-close spec (.ai/specs/2026-10-03-soft-month-close.md, AC6): Home offers
  // the drawer in a closed month as in an open one, so a day carries no lock at all. /cto, #68.
  test("a day in a closed month carries no lock: Home treats it as an open one", () => {
    const today = row("TODAY", "2026-10-01");
    const yesterday = row("YESTERDAY", "2026-09-30");
    const lists = buildLists(home({
      today: "2026-10-01", yesterday: "2026-09-30", recent: [today, yesterday],
      data: { rows: [today, yesterday], pendingIds: [], newIds: [], categories: [], accounts: [] },
    }));
    expect("lock" in lists.today).toBe(false);
    expect("lock" in lists.yesterday).toBe(false);
  });
});

// #97 (smooth-small-fixes spec §4.5, AC17–AC19), /cto. Expected values from the spec's words: today and the six
// days before it in full, Dziś/Wczoraj as before, the five earlier days with a plain day header and their net, an
// empty earlier day not shown, and the button only for new rows dated before those seven days.
describe("#97 Home lists the last seven days", () => {
  // Today 2026-10-02 (a Friday): the window is 2026-09-26 … 2026-10-02 and crosses a month boundary (§8 row 4).
  const window = (rows: ListRow[], earlierNew: ListRow[] = []) => buildLists(home({
    now: new Date("2026-10-02T10:00:00Z"), today: "2026-10-02", yesterday: "2026-10-01",
    recent: rows, earlierNew,
    data: { rows: [...rows, ...earlierNew], pendingIds: [], newIds: [], categories: [], accounts: [] },
  }));

  test("AC17: every day of the window with rows, newest first; earlier days carry a date header and a net", () => {
    const rows = [row("T", "2026-10-02"), row("Y", "2026-10-01"), row("A1", "2026-09-30"), row("A2", "2026-09-30"),
      row("B", "2026-09-28"), row("C", "2026-09-26")];
    const lists = window(rows);
    expect(lists.today.label.startsWith("Dziś · ")).toBe(true);
    expect(lists.yesterday.label.startsWith("Wczoraj · ")).toBe(true);
    expect(lists.week.map((day) => day.date)).toEqual(["2026-09-30", "2026-09-28", "2026-09-26"]);
    expect(lists.week.map((day) => day.label)).toEqual(
      ["2026-09-30", "2026-09-28", "2026-09-26"].map((date) => calendar.dayLabel(date)));
    expect(lists.week[0]!.rows.map((item) => item.id)).toEqual(["A1", "A2"]);
    for (const day of lists.week) {
      expect(day.net).not.toBeNull();
      expect(day.empty).toBeNull();
    }
  });

  test("AC18: an earlier day with no rows has no header; Dziś and Wczoraj keep their empty line", () => {
    const lists = window([row("C", "2026-09-27")]);
    expect(lists.week.map((day) => day.date)).toEqual(["2026-09-27"]);
    expect(lists.today.empty).not.toBeNull();
    expect(lists.yesterday.empty).not.toBeNull();
  });

  test("AC19: the button counts only the new rows before the window, and no row is listed twice", () => {
    const inWindow = [row("T", "2026-10-02"), row("W", "2026-09-26")];
    const before = [row("OLD1", "2026-09-25"), row("OLD2", "2026-09-20")];
    const lists = window(inWindow, before);
    expect(lists.earlierCount).toBe(2);
    expect(lists.earlierButton).toBe("Pokaż 2 nowe z wcześniejszych dni");
    const ids = [lists.today, lists.yesterday, ...lists.week, ...lists.earlier].flatMap((day) => day.rows.map((item) => item.id));
    expect(ids.sort()).toEqual(["OLD1", "OLD2", "T", "W"]);
    expect(lists.earlier.map((day) => day.date)).toEqual(["2026-09-25", "2026-09-20"]);
  });
});

// Sync-errors §4.7–4.8: independent literal view expectations; no new domain rules here.
describe('SE2 AC17–19 header day and balance aggregation', () => {
  test.each([
    ['2026-09-29T05:05:00Z', '7:05'],
    ['2026-09-28T18:00:00Z', 'wczoraj 20:00'],
    ['2026-09-26T11:00:00Z', '26.09 13:00'],
  ])('header for %s retains the day', (instant, expected) => {
    expect(buildHeader(home({ connections: [active('c','Lazur',instant)] })).sync).toBe(`Zsynchronizowano ${expected} · następna 13:00`);
  });
  const acct = (id: string, connection_id: string, amount_minor: number): AccountRecordWithBalances => ({
    id, connection_id, kind: 'current', currency: 'PLN', balances: [{balance_type:'ITAV', amount_minor, currency:'PLN'}],
  });
  const notes = new Map([
    ['a', { accountId:'a', whenMs: Date.parse('2026-09-28T18:00:00Z'), note:'stan z wczoraj 20:00' }],
    ['b', { accountId:'b', whenMs: Date.parse('2026-09-26T11:00:00Z'), note:'stan z 26.09 13:00' }],
  ]);
  test('summed bank row uses oldest missing balance, keeps every grosz in the sum', () => {
    const card = buildBalanceCards([active('c','Lazur',null)], [acct('a','c',101),acct('b','c',202)],[],undefined,[],notes)[0]!;
    expect(card.lines).toHaveLength(1);
    expect(card.lines[0]).toMatchObject({ note:'stan z 26.09 13:00', muted:true, amount:'3,03 zł' });
    expect(card.sums).toEqual(['3,03 zł']);
  });
  test('Pozostałe carries oldest missing note and keeps its figures; an expired row keeps #190 note', () => {
    const connections = ['a','b','c','d','e','f'].map(id=>active(id,`Invented ${id}`,null));
    const amounts = [10,20,300,400,500,600];
    const accounts = connections.map((c,i)=>acct(c.id,c.id,amounts[i]!));
    const card = buildBalanceCards(connections,accounts,[],undefined,[],notes)[0]!;
    expect(card.lines.at(-1)).toMatchObject({label:'Pozostałe (3)',note:'stan z 26.09 13:00',muted:true,amount:'3,30 zł'});
    expect(card.sums).toEqual(['18,30 zł']);
    const expired = buildBalanceCards([{...connections[0]!,status:'expired'}],[acct('a','a',10)],[],undefined,[],notes)[0]!;
    expect(expired.lines[0]).toMatchObject({note:'zgoda wygasła',muted:true});
  });
});

// Round 2: amended §4.7 governs the old-balance branch, including aggregate rows.
describe('SE2 round 2 AC17–18 out-of-window balances', () => {
  const missing = (id: string): import('../../supabase/functions/_shared/health/syncBanner.ts').BalanceNote => ({ accountId: id, whenMs: null, note: null });
  const dated = (id: string, connection_id: string, amount: number, day: string | null, fetched = '2026-10-04T22:30:00Z'): AccountRecordWithBalances => ({
    id, connection_id, kind: 'current', currency: 'PLN',
    balances: [{ balance_type: 'ITAV', amount_minor: amount, currency: 'PLN', reference_date: day, fetched_at: fetched }],
  });
  test('stored reference date wins over fetched date; Warsaw fetched day is the fallback; zero is a stored figure', () => {
    const cs = [active('a','Invented A',null),active('b','Invented B',null)];
    const card = buildBalanceCards(cs,[dated('a','a',0,'2026-10-03'),dated('b','b',1200,null)],[],undefined,[],new Map([['a',missing('a')],['b',missing('b')]]))[0]!;
    expect(card.lines).toEqual(expect.arrayContaining([
      expect.objectContaining({label:'Invented A', amount:'0,00 zł',note:'stan z 3.10',muted:true}),
      expect.objectContaining({label:'Invented B', amount:'12,00 zł',note:'stan z 5.10',muted:true}),
    ]));
    expect(card.sums).toEqual(['12,00 zł']);
  });
  test('a summed bank chooses the oldest of stored dates and known run arrivals, independent of source order', () => {
    const cs = [active('c','Invented Bank',null)];
    const as = [dated('a','c',100,'2026-10-03'),dated('b','c',200,'2026-10-01'),dated('d','c',300,'2026-11-05')];
    const ns = new Map([['a',missing('a')],['b',missing('b')],['d',{accountId:'d',whenMs:Date.parse('2026-11-05T19:00:00Z'),note:'stan z wczoraj 20:00'}]]);
    for (const order of [as, [...as].reverse()]) {
      const card = buildBalanceCards(cs,order,[],undefined,[],ns)[0]!;
      expect(card.lines).toHaveLength(1);
      expect(card.lines[0]).toMatchObject({note:'stan z 1.10',amount:'6,00 zł',muted:true});
      expect(card.sums).toEqual(['6,00 zł']);
    }
  });
  test('Pozostałe keeps the oldest stored-date note and includes all figures', () => {
    const cs = ['a','b','c','d','e'].map(id=>active(id,`Invented ${id}`,null));
    const as = cs.map((c,i)=>dated(c.id,c.id,[100,200,300,400,500][i]!,i===0?'2026-10-01':'2026-10-03'));
    const card = buildBalanceCards(cs,as,[],undefined,[],new Map([['a',missing('a')],['b',missing('b')]]))[0]!;
    expect(card.lines.at(-1)).toMatchObject({label:'Pozostałe (2)',note:'stan z 1.10',amount:'3,00 zł',muted:true});
    expect(card.sums).toEqual(['15,00 zł']);
  });
  test.each([null, Date.parse('2026-11-05T19:00:00Z')])('no stored figure is a dash without a note (arrival %s)', whenMs => {
    const a = {...dated('a','a',100,'2026-10-03'),balances:[]};
    const card = buildBalanceCards([active('a','Invented A',null)],[a],[],undefined,[],new Map([['a',{accountId:'a',whenMs,note:whenMs===null?null:'stan z wczoraj 20:00'}]]))[0]!;
    expect(card.lines[0]).toMatchObject({amount:'—',note:null});
    expect(card.sums).toEqual(['—']);
  });
});
