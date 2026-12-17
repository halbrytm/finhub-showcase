/**
 * Independent SE1 verifier: expectations come from sync-errors spec §4.1–4.6, 4.8,
 * 4.11 / AC1–14,16,19,27–29,31–32 and the verification brief's explicit readings.
 * Stored outcomes and identifiers below are invented; no I/O or database fixtures.
 * P6 + dead schedule is deliberately not asserted (brief's open product decision).
 */
import { describe, expect, it } from "vitest";
import {
  evaluateBankSync, balanceNoteText, headerSyncTime, syncTitleMoment,
  orderBanners, rankSyncBanner, type BankSyncInput, type SyncBanner,
} from "../../supabase/functions/_shared/health/syncBanner.ts";
import {
  readRunForConnection, isScheduledRun, type SyncRunRecord, type SyncAccount,
  type SyncConnection, type StoredFailure, type StoredConnectionOutcome,
} from "../../supabase/functions/_shared/health/syncRunParts.ts";
import { syncCauseOf, syncTierOf, SYNC_CAUSE_TEXT } from "../../supabase/functions/_shared/health/syncCauses.ts";
import { nextAttemptSlot, nextAttemptLine, nextAttemptText } from "../../supabase/functions/_shared/health/syncNext.ts";
import { orderedConsentBanners, type ConsentBanner } from "../../supabase/functions/_shared/health/labels.ts";
import { bankHealth } from "../../supabase/functions/_shared/health/freshness.ts";
import { accountLabel, bankLabel, ISKRA_INSTITUTION } from "../../supabase/functions/_shared/health/bankLabels.ts";
import * as legacy from "../../src/lib/transakcje/accounts.ts";

const ms = (s: string) => Date.parse(s);
const at = (day: string, time: string) => `${day}T${time}+01:00`;
const NOW = new Date(at("2026-11-06", "07:30:00"));
const PREV = at("2026-11-05", "20:00:00");
const CURRENT = at("2026-11-06", "07:00:10");
const accounts: SyncAccount[] = [
  { id: "a", ebAccountUid: "invented-current", kind: "current" },
  { id: "b", ebAccountUid: "invented-card", kind: "card" },
];
const three: SyncAccount[] = [...accounts, { id: "c", ebAccountUid: "invented-third", kind: "savings" }];
const four: SyncAccount[] = [...three, { id: "d", ebAccountUid: "invented-fourth", kind: "current" }];
function conn(over: Partial<SyncConnection> = {}): SyncConnection {
  return { id: "invented-connection", institutionName: "Lazur", status: "active",
    createdAt: at("2026-08-01", "12:00:00"), consentValidUntil: at("2027-04-01", "12:00:00"),
    lastSuccessfulSyncAt: PREV, ...over };
}
function path(id: string, kind: "balance" | "transactions" | "holds"): string {
  const uid = four.find(a => a.id === id)!.ebAccountUid;
  return `/accounts/${uid}/${kind === "balance" ? "balances" : kind === "holds" ? "transactions/holds" : "transactions"}`;
}
const failure = (id: string, kind: "balance" | "transactions" | "holds", code = "network_error"): StoredFailure =>
  ({ endpoint: path(id, kind), error_code: code });
function outcome(failures: StoredFailure[] = [], reached = ["a", "b"], connectionId = conn().id): StoredConnectionOutcome {
  return { connection_id: connectionId, pages_fetched: reached.length,
    failures, windows: reached.map(id => ({ endpoint: path(id, "transactions"), date_from: "2026-10-01", resumed: false })) };
}
function run(startedAt = CURRENT, failures: StoredFailure[] = [], reached = ["a", "b"]): SyncRunRecord {
  return { startedAt, status: failures.length ? "failed" : "completed", connectionOutcomes: [outcome(failures, reached)] };
}
const skip = (startedAt = CURRENT): SyncRunRecord =>
  ({ startedAt, status: "nothing_synced", connectionOutcomes: [{ connection_id: conn().id, pages_fetched: 0 }] });
const globalFailure = (startedAt = CURRENT, status = "failed"): SyncRunRecord =>
  ({ startedAt, status, connectionOutcomes: [] });
function evaluate(runs: SyncRunRecord[], over: Partial<BankSyncInput> = {}) {
  return evaluateBankSync({ connection: conn(), accounts, runs, accessedAt: [], scheduleDead: false, now: NOW, ...over });
}
function banner(runs: SyncRunRecord[], over: Partial<BankSyncInput> = {}): SyncBanner {
  const result = evaluate(runs, over);
  expect(result.banner, `expected a banner, got ${result.kind}`).not.toBeNull();
  return result.banner!;
}
function parts(r: SyncRunRecord, accts = accounts, c = conn()) {
  const reading = readRunForConnection(r, c, accts);
  expect(reading.type).toBe("worked");
  if (reading.type !== "worked") throw new Error("not worked");
  return Object.fromEntries(reading.parts.map(p => [p.key, [p.arrived, p.code]]));
}

// Each explicit boundary is chosen independently of the scheduling implementation.
describe("§4.1 scheduled runs — Warsaw, half-open five-minute window, DST", () => {
  for (const [day, offset] of [["2026-11-06", "+01:00"], ["2026-07-06", "+02:00"],
    ["2026-03-28", "+01:00"], ["2026-03-29", "+02:00"],
    ["2026-10-24", "+02:00"], ["2026-10-25", "+01:00"]]) {
    for (const h of [7, 13, 20]) {
      it(`${day} ${h}:00 scheduled only from slot through 4:59.999`, () => {
        const slot = ms(`${day}T${String(h).padStart(2, "0")}:00:00${offset}`);
        expect([-1, 0, 299_999, 300_000].map(delta => isScheduledRun(slot + delta))).toEqual([false, true, true, false]);
      });
    }
  }
});

describe("§4.1 / AC11,31 — stored runs to arrived parts", () => {
  it("complete booked chains prove balances arrived, even zero booked pages / empty bank balance", () => {
    const r = run(); r.connectionOutcomes = [{ ...outcome(), pages_fetched: 0 }];
    expect(parts(r)).toEqual({ "transactions:a": [true, null], "balance:a": [true, null], "transactions:b": [true, null], "balance:b": [true, null] });
  });
  it("a partial page chain is not arrival, despite stored pages", () => {
    const r = run(CURRENT, [failure("b", "transactions")]);
    r.connectionOutcomes = [{ ...outcome([failure("b", "transactions")]), pages_fetched: 3 }];
    expect(parts(r)["transactions:b"]).toEqual([false, "network_error"]);
    expect(parts(r)["balance:b"]).toEqual([true, null]);
  });
  it.each(["balance", "transactions"] as const)("a thrown %s step fails that part only, not its sibling or next account", kind => {
    const p = parts(run(CURRENT, [failure("a", kind, "unexpected_error")]));
    expect(p[`${kind}:a`]).toEqual([false, "unexpected_error"]);
    expect(Object.values(p).filter(([arrived]) => !arrived)).toHaveLength(1);
  });
  it.each(["network_error", "http_400", "http_500", "unexpected_error", "time_budget"])("hold %s fails no part", code => {
    expect(Object.values(parts(run(CURRENT, [failure("a", "holds", code)]))).every(([arrived]) => arrived)).toBe(true);
  });
  it("hold 429 fails that account's transactions even though booked pages arrived", () => {
    expect(parts(run(CURRENT, [failure("a", "holds", "http_429")]))).toEqual({
      "transactions:a": [false, "http_429"], "balance:a": [true, null],
      "transactions:b": [true, null], "balance:b": [true, null],
    });
  });
  it.each(["http_429", "time_budget"])("a %s on account 2 balances fails both its unreached transactions and account 3", code => {
    expect(parts(run(CURRENT, [failure("b", "balance", code)], ["a"]), three)).toEqual({
      "transactions:a": [true, null], "balance:a": [true, null],
      "transactions:b": [false, code], "balance:b": [false, code],
      "transactions:c": [false, code], "balance:c": [false, code],
    });
  });
  it("per-connection catch only fails unreached parts", () => {
    const p = parts(run(CURRENT, [{ endpoint: "unknown", error_code: "unexpected_error" }], ["a"]));
    expect(p).toEqual({ "transactions:a": [true, null], "balance:a": [true, null],
      "transactions:b": [false, "unexpected_error"], "balance:b": [false, "unexpected_error"] });
  });
  it("several failures name the first cause; several stoppers propagate the first", () => {
    const p = parts(run(CURRENT, [failure("a", "transactions", "network_error"), failure("a", "transactions", "http_500"),
      failure("a", "holds", "http_429"), { endpoint: "unknown", error_code: "unexpected_error" }], ["a"]));
    expect(p["transactions:a"]).toEqual([false, "network_error"]);
    expect(p["transactions:b"]).toEqual([false, "http_429"]);
  });
  it("an account not present in the run is ignored without a stopper (brief mapping)", () => {
    expect(Object.keys(parts(run(), three))).toEqual(["transactions:a", "balance:a", "transactions:b", "balance:b"]);
  });
  it("no_accounts is one connection-level failed part, even without access claim", () => {
    expect(parts(run(CURRENT, [{ endpoint: "/accounts", error_code: "no_accounts" }], []), [])).toEqual({ connection: [false, "no_accounts"] });
  });
  it.each(["failed", "abandoned"])("%s with no outcomes fails every active unexpired connection", status => {
    for (const id of ["invented-1", "invented-2"]) {
      expect(parts(globalFailure(CURRENT, status), accounts, conn({ id }))).toEqual({ connection: [false, null] });
      const b = banner([globalFailure(CURRENT, status)], { connection: conn({ id }) });
      expect([b.title, b.cause, b.detail]).toEqual(["Lazur: brak nowych danych", "P7", "Nieznany błąd. Kolejna próba dziś o 13:00. Zgłoś do sprawdzenia."]);
    }
    for (const c of [conn({ status: "expired" }), conn({ status: "rejected" }), conn({ consentValidUntil: PREV })]) {
      expect(readRunForConnection(globalFailure(CURRENT, status), c, accounts)).toEqual({ type: "ignored" });
    }
  });
  it("completed/nothing_synced with no outcomes did not work on an unlisted bank", () => {
    for (const status of ["completed", "nothing_synced"]) expect(readRunForConnection(globalFailure(CURRENT, status), conn(), accounts)).toEqual({ type: "ignored" });
  });
  it("absent failures/windows is a budget skip only if active and unexpired at run start", () => {
    expect(readRunForConnection(skip(), conn(), accounts)).toEqual({ type: "budget_skip" });
    for (const c of [conn({ status: "expired" }), conn({ status: "rejected" }), conn({ consentValidUntil: CURRENT })]) {
      expect(readRunForConnection(skip(), c, accounts)).toEqual({ type: "ignored" });
    }
    expect(readRunForConnection(skip(), conn({ consentValidUntil: at("2026-11-06", "07:01:00") }), accounts)).toEqual({ type: "budget_skip" });
  });
  it("positive fetched pages prove the run worked even if legacy failures/windows arrays are absent", () => {
    // §4.1: worked means claimed an access OR recorded a failure. A stored page
    // cannot be fetched without a claim. This asserts work, not unknowable part arrival.
    const legacyRun: SyncRunRecord = { startedAt: CURRENT, status: "completed",
      connectionOutcomes: [{ connection_id: conn().id, pages_fetched: 1 }] };
    expect(readRunForConnection(legacyRun, conn(), accounts).type).toBe("worked");
  });
  it("missing failures or windows arrays independently do not throw or hide evidence", () => {
    const r = run(); r.connectionOutcomes = [{ connection_id: conn().id, windows: outcome().windows }];
    expect(parts(r)["balance:a"]).toEqual([true, null]);
    r.connectionOutcomes = [{ connection_id: conn().id, failures: [failure("b", "transactions", "unexpected_error")] }];
    expect(parts(r)).toEqual({ "transactions:b": [false, "unexpected_error"], "balance:b": [true, null] });
  });
});

describe("AC1,2,12–14 — bank kinds, first matching rule, finished runs only", () => {
  it("balance failure appears on first run; persists on repeated reads; later complete manual run clears without recovery", () => {
    const runs = [run(PREV), run(CURRENT, [failure("b", "balance")])];
    expect(evaluate(runs).kind).toBe("failure");
    expect(evaluate(runs)).toEqual(evaluate(runs));
    const recovered = evaluate([...runs, run(at("2026-11-06", "07:20:00"))]);
    expect([recovered.kind, recovered.banner, recovered.balanceNotes]).toEqual(["none", null, []]);
  });
  it("running failure, success and budget skip change nothing", () => {
    const bad = run(CURRENT, [failure("b", "balance")]);
    for (const r of [run(at("2026-11-06", "07:15:00")), skip(at("2026-11-06", "07:15:00")), globalFailure(at("2026-11-06", "07:15:00"))]) {
      r.status = "running";
      expect(readRunForConnection(r, conn(), accounts)).toEqual({ type: "ignored" });
      expect(evaluate([run(PREV), bad, r])).toEqual(evaluate([bad, run(PREV)]));
      expect(evaluate([run(PREV), r]).kind).toBe("none");
    }
  });
  it.each(["expired", "rejected"] as const)("%s always falls back, even with a fresh failure or skip", status => {
    for (const latest of [run(CURRENT, [failure("b", "balance")]), skip()]) {
      expect(evaluate([run(PREV), latest], { connection: conn({ status }) })).toMatchObject({ kind: "fallback-1", banner: null, balanceNotes: [] });
    }
  });
  it("consent level expired falls back before status update and gets no balance notes", () => {
    expect(evaluate([run(PREV), run(CURRENT, [failure("b", "balance")])], { connection: conn({ consentValidUntil: PREV }) })).toMatchObject({ kind: "fallback-1", banner: null, balanceNotes: [] });
  });
  it("never synced, never worked wins over budget skips; first failure is not fallback", () => {
    const connection = conn({ lastSuccessfulSyncAt: null });
    expect(evaluate([], { connection }).kind).toBe("fallback-1");
    expect(evaluate([skip()], { connection }).kind).toBe("fallback-1");
    expect(evaluate([run(CURRENT, [failure("a", "transactions")])], { connection }).kind).toBe("failure");
  });
  it("failure wins over newer skip; limit survives unrelated run and clears on worked success", () => {
    const failed = run(PREV, [failure("a", "transactions")]);
    expect(evaluate([failed, skip()]).kind).toBe("failure");
    const other = run(at("2026-11-06", "07:20:00"));
    other.connectionOutcomes = [outcome([], [], "other-connection")];
    expect(evaluate([run(PREV), skip(), other]).kind).toBe("limit");
    expect(evaluate([run(PREV), skip(), run(at("2026-11-06", "07:20:00"))]).kind).toBe("none");
  });
  it("AC12: a later run with stored pages ends a limit, even with absent legacy arrays", () => {
    const worked: SyncRunRecord = { startedAt: at("2026-11-06", "07:20:00"), status: "completed",
      connectionOutcomes: [{ connection_id: conn().id, pages_fetched: 1 }] };
    // Do not guess which individual parts arrived in the old shape. But a run
    // that demonstrably worked cannot leave the previous budget-skip limit up.
    expect(evaluate([run(PREV), skip(), worked]).kind).not.toBe("limit");
  });
  it("failure/limit suppress stale fallback even after thirteen hours", () => {
    for (const r of [run(CURRENT, [failure("b", "balance")]), skip()]) {
      expect(["failure", "limit"]).toContain(evaluate([run(PREV), r], { now: new Date(at("2026-11-07", "07:30:00")) }).kind);
    }
  });
  it("fallback-2 still uses strict thirteen-hour stale boundary when no failure or limit", () => {
    expect(evaluate([], { now: new Date(ms(PREV) + 13 * 3_600_000) }).kind).toBe("none");
    expect(evaluate([], { now: new Date(ms(PREV) + 13 * 3_600_000 + 1) }).kind).toBe("fallback-2");
  });
});

describe("AC3–6 — all title rows, oldest covered {when}, ambiguous labels", () => {
  const cases: [string, SyncAccount[], StoredFailure[], string][] = [
    ["all parts, first match", accounts, accounts.flatMap(a => [failure(a.id, "balance"), failure(a.id, "transactions")]), "Lazur: brak nowych danych"],
    ["all transactions", accounts, accounts.map(a => failure(a.id, "transactions")), "Lazur: brak nowych transakcji"],
    ["one card transactions", accounts, [failure("b", "transactions")], "Lazur · karta: brak nowych transakcji"],
    ["one current transactions", accounts, [failure("a", "transactions")], "Lazur: brak nowych transakcji z jednego konta"],
    ["two of three transactions", three, [failure("a", "transactions"), failure("b", "transactions")], "Lazur: brak nowych transakcji z 2 kont"],
    ["only balance on single-account bank", [accounts[0]!], [failure("a", "balance")], "Lazur: saldo nieaktualne"],
    ["all balances on two-account bank", accounts, accounts.map(a => failure(a.id, "balance")), "Lazur: salda nieaktualne"],
    ["one card balance", accounts, [failure("b", "balance")], "Lazur · karta: saldo nieaktualne"],
    ["one current balance", accounts, [failure("a", "balance")], "Lazur: saldo jednego konta nieaktualne"],
    ["two of three balances", three, [failure("a", "balance"), failure("b", "balance")], "Lazur: salda nieaktualne"],
  ];
  it.each(cases)("%s", (_name, accts, failures, title) => {
    const ids = accts.map(a => a.id);
    const b = banner([run(PREV, [], ids), run(CURRENT, failures, ids)], { accounts: accts });
    expect(b.title).toBe(`${title} od wczoraj od 20:00`);
  });
  it.each(["balance", "transactions"] as const)("two card accounts sharing a label use one-account %s form", kind => {
    const duplicateCards = accounts.map(a => ({ ...a, kind: "card" }));
    expect(banner([run(PREV), run(CURRENT, [failure("b", kind)])], { accounts: duplicateCards }).title).toBe(
      `Lazur: ${kind === "balance" ? "saldo jednego konta nieaktualne" : "brak nowych transakcji z jednego konta"} od wczoraj od 20:00`);
  });
  it("all-transactions row precedes ambiguous-one-account row on a single account", () => {
    expect(banner([run(PREV, [], ["a"]), run(CURRENT, [failure("a", "transactions")], ["a"])], { accounts: [accounts[0]!] }).title).toBe("Lazur: brak nowych transakcji od wczoraj od 20:00");
  });
  it("oldest covered missing balance sets title even if a different part is headline", () => {
    const old = at("2026-11-05", "13:00:00");
    const b = banner([run(old), run(PREV, [failure("a", "balance")]), run(CURRENT, [failure("a", "balance"), failure("b", "balance", "http_403")])]);
    expect(b.headline?.accountId).toBe("b");
    expect(b.title).toBe("Lazur: salda nieaktualne od wczoraj od 13:00");
    expect(b.whenMs).toBe(ms(old));
  });
  it("one never-arrived covered part drops the entire date, regardless of stored last-success field", () => {
    expect(banner([run(PREV, [failure("a", "balance")]), run(CURRENT, [failure("a", "balance"), failure("b", "balance")])]).title).toBe("Lazur: salda nieaktualne");
    expect(banner([globalFailure()]).whenMs).toBeNull();
  });
  it("connection-level {when} is newest fully arrived run, not a partially successful one", () => {
    expect(banner([run(at("2026-11-05", "13:00:00")), run(PREV, [failure("b", "balance")]), globalFailure()]).title).toBe("Lazur: brak nowych danych od wczoraj od 13:00");
  });
});

describe("§4.4–4.5 / AC6,9 — whole-code causes and exact tiers", () => {
  const causeCases: [string | null, string, string][] = [
    ["no_accounts", "P6", "Bank nie udostępnił żadnych kont"],
    ["http_429", "P3", "Dzienny limit zapytań do banku wyczerpany"],
    ["http_400", "P1", "Bank zgłosił błąd"], ["http_500", "P1", "Bank zgłosił błąd"], ["http_599", "P1", "Bank zgłosił błąd"],
    ["network_error", "P2", "Bank nie odpowiedział"], ["time_budget", "P4", "Synchronizacja nie zdążyła się zakończyć"],
    ...[null, "http_401", "http_403", "http_418", "invalid_json", "body_read_failed", "raw_payload_write_failed", "page_limit_exceeded", "unresolvable_account", "unexpected_error", "unknown_error", "http_499", "http_600", "http_4290", "http_5000", ""].map(code => [code, "P7", "Nieznany błąd"] as [string | null, string, string]),
  ];
  it.each(causeCases)("%s => %s and exact wording", (code, cause, text) => {
    const actual = syncCauseOf(code);
    expect(actual).toBe(cause);
    expect(SYNC_CAUSE_TEXT[actual]).toBe(text);
  });
  it.each(["P1", "P2", "P3", "P4"] as const)("%s nothing for N<=2; check from three", cause => {
    expect([0, 1, 2, 3, 4].map(n => syncTierOf(cause, n))).toEqual(["nothing", "nothing", "nothing", "check", "check"]);
  });
  it("P6 always act; P7 always check, independent of N", () => {
    for (const n of [0, 1, 2, 3, 100]) {
      expect(syncTierOf("P6", n)).toBe("act"); expect(syncTierOf("P7", n)).toBe("check");
    }
  });
});

describe("AC7,8,10 — streaks and headline priority", () => {
  const bad = (s: string, code = "network_error", id = "b") => run(s, [failure(id, "transactions", code)]);
  const t13 = at("2026-11-06", "13:00:10"), t20 = at("2026-11-06", "20:00:10");
  const evening = new Date(at("2026-11-06", "20:30:00"));
  it("N=1 omits streak, N=2 includes it, N=3 changes last sentence (cause may change)", () => {
    expect(banner([run(PREV), bad(CURRENT)]).detail).toBe("Bank nie odpowiedział. Kolejna próba dziś o 13:00. Nic nie musisz robić.");
    expect(banner([run(PREV), bad(CURRENT), bad(t13, "http_400")], { now: new Date(at("2026-11-06", "13:30:00")) }).detail).toBe("Bank zgłosił błąd, 2. nieudana próba z rzędu. Kolejna próba dziś o 20:00. Nic nie musisz robić.");
    expect(banner([run(PREV), bad(CURRENT), bad(t13), bad(t20)], { now: evening }).detail).toBe("Bank nie odpowiedział, 3. nieudana próba z rzędu. Kolejna próba jutro o 7:00. Zgłoś do sprawdzenia.");
  });
  it("manual failures add no N, budget skips neither add nor end it; unsorted runs are equivalent", () => {
    const runs = [run(PREV), bad(CURRENT), bad(at("2026-11-06", "07:15:00")), skip(t13), bad(at("2026-11-06", "14:00:00")), bad(t20)];
    expect(banner(runs, { now: evening }).streak).toBe(2);
    expect(evaluate([...runs].reverse(), { now: evening })).toEqual(evaluate(runs, { now: evening }));
  });
  it("manual success of the part ends its N even if a different part still fails", () => {
    const partial = run(at("2026-11-06", "12:00:00"), [failure("a", "balance")]);
    expect(banner([run(PREV), bad(CURRENT), partial, bad(t13)], { now: new Date(at("2026-11-06", "13:30:00")) }).streak).toBe(1);
  });
  it("first ever manual failure is N=0, but still a failure banner", () => {
    const b = banner([bad(at("2026-11-06", "07:10:00"))]);
    expect([b.kind, b.streak, b.detail]).toEqual(["failure", 0, "Bank nie odpowiedział. Kolejna próba dziś o 13:00. Nic nie musisz robić."]);
  });
  it("P7 balance outranks P2 transactions and supplies both title and detail", () => {
    const b = banner([run(PREV), run(CURRENT, [failure("a", "transactions"), failure("b", "balance", "http_418")])]);
    expect([b.title, b.detail, b.headline, b.code]).toEqual([
      "Lazur · karta: saldo nieaktualne od wczoraj od 20:00",
      "Nieznany błąd. Kolejna próba dziś o 13:00. Zgłoś do sprawdzenia.",
      { kind: "balance", accountId: "b" }, "http_418",
    ]);
  });
  it("within one tier transactions outrank a balance with a longer streak", () => {
    const b = banner([run(PREV), run(CURRENT, [failure("a", "balance")]), run(t13, [failure("a", "balance"), failure("b", "transactions")])], { now: evening });
    expect([b.headline, b.streak]).toEqual([{ kind: "transactions", accountId: "b" }, 1]);
  });
  it("same-tier same-kind uses longest streak, then account-id order, never input order", () => {
    const b = banner([run(PREV), bad(CURRENT), run(t13, [failure("a", "transactions", "http_400"), failure("b", "transactions")])], { now: evening, accounts: [...accounts].reverse() });
    expect([b.headline?.accountId, b.streak, b.cause]).toEqual(["b", 2, "P2"]);
    const tie = banner([run(PREV), run(CURRENT, [failure("b", "transactions"), failure("a", "transactions", "http_400")])], { accounts: [...accounts].reverse() });
    expect([tie.headline?.accountId, tie.cause]).toEqual(["a", "P1"]);
  });
});

describe("AC12,29 — limit and dead schedule detail", () => {
  it.each([[-1, "nothing"], [0, "nothing"], [1, "check"]] as const)("limit last worked age 24h + %sms => %s", (delta, tier) => {
    const now = new Date(ms(PREV) + 86_400_000 + delta);
    const b = banner([run(PREV), skip(CURRENT)], { now });
    expect(b.tier).toBe(tier);
  });
  it("limit with none of the passed-in runs worked uses check and no date", () => {
    const b = banner([skip()]);
    expect([b.title, b.detail]).toEqual(["Lazur: brak nowych danych", "Dzienny limit zapytań do banku wyczerpany. Kolejna próba dziś o 13:00. Zgłoś do sprawdzenia."]);
  });
  it.each(["failure", "limit"])("dead schedule %s drops next, ends check", kind => {
    const b = banner([run(PREV), kind === "failure" ? run(CURRENT, [failure("b", "balance")]) : skip()], { scheduleDead: true });
    expect(b.detail).toBe(`${kind === "failure" ? "Bank nie odpowiedział" : "Dzienny limit zapytań do banku wyczerpany"}. Zgłoś do sprawdzenia.`);
    expect([b.next, b.tier]).toEqual([null, "check"]);
  });
});

describe("§4.1 / AC32 — strict rolling access budget, manual claims, DST", () => {
  it.each([-1000, 0, 1000])("fifth access; oldest at tomorrow slot minus 24h + %sms", delta => {
    const accesses = [new Date(ms(at("2026-11-07", "07:00:00")) + delta), at("2026-11-07", "13:00:10"), at("2026-11-07", "14:00:00"), at("2026-11-07", "16:00:00"), at("2026-11-07", "19:00:00")];
    const now = new Date(at("2026-11-07", "20:30:00"));
    // Five accesses leave four in-window even if the oldest expires. First feasible slot is 20:00.
    expect(nextAttemptLine(accesses, now)).toBe("jutro o 20:00");
  });
  it.each([-1000, 0, 1000])("four accesses: strict oldest boundary %sms", delta => {
    const accesses = [new Date(ms(at("2026-11-07", "07:00:00")) + delta), at("2026-11-07", "13:00:10"), at("2026-11-07", "14:00:00"), at("2026-11-07", "16:00:00")];
    expect(nextAttemptLine(accesses, new Date(at("2026-11-07", "20:30:00")))).toBe(delta <= 0 ? "jutro o 7:00" : "jutro o 13:00");
  });
  it("future access rows are not counted, input order irrelevant; same timestamp rows each count", () => {
    const future = Array(5).fill(at("2026-11-06", "12:00:00"));
    expect(nextAttemptLine(future, NOW)).toBe("dziś o 13:00");
    expect(nextAttemptLine(Array(4).fill(CURRENT), NOW)).toBe("jutro o 13:00");
  });
  it("late burst can push beyond tomorrow; use dd.mm, not a guessed day word", () => {
    const now = new Date(at("2026-11-06", "23:30:00"));
    expect(nextAttemptLine(Array(4).fill(at("2026-11-06", "23:00:00")), now)).toBe("08.11 o 7:00");
    expect(nextAttemptText(new Date(at("2026-11-08", "07:00:00")), now)).toBe("08.11 o 7:00");
  });
  it.each([
    ["2026-03-28T20:30:00+01:00", "2026-03-29T07:00:00+02:00"],
    ["2026-10-24T20:30:00+02:00", "2026-10-25T07:00:00+01:00"],
  ])("next slot crosses DST from %s", (now, expected) => {
    expect(nextAttemptSlot([], new Date(now)).getTime()).toBe(ms(expected));
  });
  it("24 hours is elapsed, not calendar time on spring-forward night", () => {
    const now = new Date("2026-03-28T20:30:00+01:00");
    const accesses = ["2026-03-28T06:30:00+01:00", "2026-03-28T13:00:00+01:00", "2026-03-28T14:00:00+01:00", "2026-03-28T16:00:00+01:00"];
    expect(nextAttemptLine(accesses, now)).toBe("jutro o 13:00");
  });
  it("no budget pressure uses next slot strictly after now, including exact-slot now", () => {
    expect(nextAttemptLine([], new Date(at("2026-11-06", "13:00:00")))).toBe("dziś o 20:00");
  });
});

describe("§4.11 exact worked cases / AC27,28,32", () => {
  it("case 1: card balance missing at 07:30, then 13:00 recovery", () => {
    const r = run(CURRENT, [failure("b", "balance")]);
    const result = evaluate([run(PREV), r]);
    expect(result.banner?.title).toBe("Lazur · karta: saldo nieaktualne od wczoraj od 20:00");
    expect(result.banner?.detail).toBe("Bank nie odpowiedział. Kolejna próba dziś o 13:00. Nic nie musisz robić.");
    expect(result.balanceNotes).toEqual([{ accountId: "b", whenMs: ms(PREV), note: "stan z wczoraj 20:00" }]);
    // A successful stored run also advances the connection's last-success timestamp.
    expect(evaluate([run(PREV), r, run(at("2026-11-06", "13:00:00"))], { now: new Date(at("2026-11-06", "13:30:00")), connection: conn({ lastSuccessfulSyncAt: at("2026-11-06", "13:00:00") }) })).toMatchObject({ kind: "none", banner: null, balanceNotes: [] });
  });
  it("case 1 current account: bank-equal label uses saldo jednego konta", () => {
    expect(banner([run(PREV), run(CURRENT, [failure("a", "balance")])]).title).toBe("Lazur: saldo jednego konta nieaktualne od wczoraj od 20:00");
  });
  it("case 2: page 1 stored at 20:00 is not arrival; next morning second failure", () => {
    const t13 = "2026-10-14T13:00:00+02:00", t20 = "2026-10-14T20:00:00+02:00", t07 = "2026-10-15T07:00:00+02:00";
    const runs = [run(t13), run(t20, [failure("b", "transactions")])];
    expect(banner(runs, { now: new Date("2026-10-14T20:30:00+02:00") })).toMatchObject({
      title: "Lazur · karta: brak nowych transakcji od dziś od 13:00",
      detail: "Bank nie odpowiedział. Kolejna próba jutro o 7:00. Nic nie musisz robić.",
    });
    runs.push(run(t07, [failure("b", "transactions", "http_400")]));
    expect(banner(runs, { now: new Date("2026-10-15T07:30:00+02:00") })).toMatchObject({
      title: "Lazur · karta: brak nowych transakcji od wczoraj od 13:00",
      detail: "Bank zgłosił błąd, 2. nieudana próba z rzędu. Kolejna próba dziś o 13:00. Nic nie musisz robić.",
    });
    expect(evaluate([...runs, run("2026-10-15T13:00:00+02:00")], { now: new Date("2026-10-15T13:30:00+02:00") }).banner).toBeNull();
  });
  it("case 3: third scheduled failure and Orbita P7 exact wording", () => {
    const now = new Date(at("2026-11-07", "20:30:00"));
    const allFail = (t: string) => run(t, accounts.flatMap(a => [failure(a.id, "balance"), failure(a.id, "transactions")]));
    expect(banner([run(at("2026-11-06", "20:00:00")), ...["07", "13", "20"].map(h => allFail(at("2026-11-07", `${h}:00:00`)))], { now })).toMatchObject({
      title: "Lazur: brak nowych danych od wczoraj od 20:00",
      detail: "Bank nie odpowiedział, 3. nieudana próba z rzędu. Kolejna próba jutro o 7:00. Zgłoś do sprawdzenia.",
    });
    expect(banner([run(at("2026-11-07", "13:00:00")), run(at("2026-11-07", "20:00:00"), accounts.map(a => failure(a.id, "transactions", "http_403")))], { now, connection: conn({ institutionName: "Orbita" }) })).toMatchObject({
      title: "Orbita: brak nowych transakcji od dziś od 13:00", detail: "Nieznany błąd. Kolejna próba jutro o 7:00. Zgłoś do sprawdzenia.",
    });
  });
  it("case 4: all four calls http_400", () => {
    expect(banner([run(PREV), run(CURRENT, accounts.flatMap(a => [failure(a.id, "balance", "http_400"), failure(a.id, "transactions", "http_400")]))])).toMatchObject({
      title: "Lazur: brak nowych danych od wczoraj od 20:00", detail: "Bank zgłosił błąd. Kolejna próba dziś o 13:00. Nic nie musisz robić.",
    });
  });
  it("case 5: extra manual accesses delay the limit banner's next slot to 13:00", () => {
    const t16 = at("2026-11-07", "16:00:00"), t20 = at("2026-11-07", "20:00:00");
    expect(banner([run(t16), skip(t20)], { now: new Date(at("2026-11-07", "20:30:00")), accessedAt: [at("2026-11-07", "07:00:10"), at("2026-11-07", "13:00:10"), at("2026-11-07", "14:00:00"), t16] })).toMatchObject({
      kind: "limit", title: "Lazur: brak nowych danych od dziś od 16:00",
      detail: "Dzienny limit zapytań do banku wyczerpany. Kolejna próba jutro o 13:00. Nic nie musisz robić.",
    });
  });
  it("case 6: 429 on account 2 balances; unreached transactions are the headline", () => {
    expect(banner([run(PREV), run(CURRENT, [failure("b", "balance", "http_429")], ["a"])])).toMatchObject({
      title: "Lazur · karta: brak nowych transakcji od wczoraj od 20:00",
      detail: "Dzienny limit zapytań do banku wyczerpany. Kolejna próba dziś o 13:00. Nic nie musisz robić.", headline: { kind: "transactions", accountId: "b" },
    });
  });
  it("case 7: Iskra no accounts before any success is act, no retry sentence", () => {
    expect(banner([run(CURRENT, [{ endpoint: "/accounts", error_code: "no_accounts" }], [])], { accounts: [], connection: conn({ institutionName: ISKRA_INSTITUTION, lastSuccessfulSyncAt: null }) })).toMatchObject({
      title: "Iskra: brak nowych danych", detail: "Bank nie udostępnił żadnych kont. Połącz konta w panelu Enable Banking, potem odnów zgodę na laptopie.", tier: "act", act: true, next: null,
    });
  });
});

describe("AC19 / §4.1 moments — Warsaw day, not machine timezone", () => {
  it.each([
    ["2026-11-06T07:05:00+01:00", "7:05", "dziś od 7:05", "stan z dziś 7:05"],
    [PREV, "wczoraj 20:00", "wczoraj od 20:00", "stan z wczoraj 20:00"],
    ["2026-09-28T13:00:00+02:00", "28.09 13:00", "28.09 od 13:00", "stan z 28.09 13:00"],
    ["2026-11-05T23:10:00Z", "0:10", "dziś od 0:10", "stan z dziś 0:10"],
  ])("%s", (instant, header, title, note) => {
    expect(headerSyncTime(ms(instant), NOW)).toBe(header);
    expect(syncTitleMoment(ms(instant), NOW)).toBe(title);
    expect(balanceNoteText(ms(instant), NOW)).toBe(note);
  });
  it("yesterday across a 25-hour DST day uses calendar yesterday", () => {
    const now = new Date("2026-10-25T23:30:00+01:00");
    expect(headerSyncTime(ms("2026-10-24T23:15:00+02:00"), now)).toBe("wczoraj 23:15");
  });
});

describe("AC16 — order, oldest/never, stable ties, cap; unchanged label/consent APIs", () => {
  const base = () => banner([run(PREV), run(CURRENT, [failure("b", "balance")])]);
  const b = (id: string, whenMs: number | null, act = false) => ({ ...base(), connectionId: id, whenMs, act });
  it("dead first; act before never and old; fallback mixed by age; consent last; home cap two", () => {
    const schedule = { kind: "schedule" as const, text: "Synchronizacja nie działa od 14 h" };
    const act = b("act", 400, true), never = b("never", null), old = b("old", 100), tie = b("tie", 100);
    const fallback = { kind: "stale" as const, connectionId: "fallback", institutionName: "invented", text: "invented stale" };
    const consent: ConsentBanner = { kind: "consent", bannerKey: "consent:x", level: "expired", connectionId: "x", institutionName: "invented", text: "invented consent" };
    const input = { schedule, sync: [rankSyncBanner(tie), rankSyncBanner(act), { banner: fallback, whenMs: 50, act: false }, rankSyncBanner(never), rankSyncBanner(old)], consent: [consent] };
    expect(orderBanners(input, "connections")).toEqual([schedule, act, never, fallback, tie, old, consent]);
    expect(orderBanners(input, "home")).toEqual([schedule, act]);
    expect(orderBanners({ ...input, schedule: null }, "home")).toEqual([act, never]);
    expect(orderBanners({ schedule: null, sync: [], consent: [] }, "home")).toEqual([]);
  });
  it("two never-arrived banners tie in health.banks input order", () => {
    const a = b("a", null), z = b("z", null);
    expect(orderBanners({ schedule: null, sync: [rankSyncBanner(z), rankSyncBanner(a)], consent: [] }, "home")).toEqual([z, a]);
  });
  it("consent order remains severity, nearest date, then bank order", () => {
    const connection = (id: string, until: string) => ({ ...conn({ id, consentValidUntil: until }), lastError: null });
    const banks = [connection("14d", at("2026-11-15", "12:00:00")), connection("3d-later", at("2026-11-09", "12:00:00")), connection("expired", PREV), connection("3d-nearer", at("2026-11-07", "12:00:00"))].map(c => bankHealth(c, NOW));
    expect(orderedConsentBanners({ banks }, []).map(b => b.connectionId)).toEqual(["expired", "3d-nearer", "3d-later", "14d"]);
  });
  it("shared labels and legacy exports are identical and preserve special names", () => {
    expect([bankLabel(ISKRA_INSTITUTION), accountLabel("Lazur", "card"), accountLabel(null, "savings", "Invented savings"), accountLabel(null, "current")]).toEqual(["Iskra", "Lazur · karta", "Invented savings", "Nieznane konto"]);
    expect(legacy.bankLabel).toBe(bankLabel); expect(legacy.accountLabel).toBe(accountLabel); expect(legacy.ISKRA_INSTITUTION).toBe(ISKRA_INSTITUTION);
  });
});
