import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { evaluateHealth, type ConnectionRecord } from "../../supabase/functions/_shared/health/freshness.ts";
import {
  backupCard, connectionBadge, consentValidUntilLine, lastRunLine, nextRunLine, RENEWAL_BOX_TITLE,
  RENEWAL_STEPS, renewalCommand, showsRenewalBox, SYNC_SCHEDULE_TEXT, SYNC_THRESHOLD_NOTE,
  syncCardProblems, syncCardState,
} from "../../supabase/functions/_shared/health/labels.ts";

// Verifier tests for job 3 step 2.2 (Połączenia), written from spec §4.4 / AC10–AC12 / AC14.
// Every expected string below is copied from the spec's own words, not from the implementation.
// Invented instants and banks only.

const SPEC = readFileSync(new URL("../../.ai/specs/2026-09-29-job3-trust-the-data.md", import.meta.url), "utf8");
const RUNBOOK = readFileSync(new URL("../../docs/production.md", import.meta.url), "utf8");

// §4.4, transcribed by hand from the spec.
const SPEC_COMMAND =
  'cd ~/dev/Projects/FinHubClaude && read -r "R?Adres przekierowania: " && read -rs "FINHUB_DATABASE_URL?Adres bazy: " && echo && FINHUB_DATABASE_URL="$FINHUB_DATABASE_URL" node scripts/bootstrap-connection/index.ts --bank {bank} --redirect-url "$R"';
const SPEC_STEPS = [
  "Na laptopie otwórz aplikację Terminal.",
  "Skopiuj i wklej to polecenie:",
  "Terminal zapyta o dwa adresy. Adres przekierowania jest w panelu Enable Banking, w ustawieniach aplikacji. Adres bazy jest w Supabase: projekt FinHub → Connect. Wklej je po kolei.",
  "Otwórz link, który pokaże Terminal, i zaloguj się w banku. Adres strony, na której wylądujesz, wklej z powrotem do Terminala. Dane spłyną przy najbliższej synchronizacji.",
];
const SPEC_NOTE = "Jeśli przez 13 godzin nie ruszy żadna synchronizacja, aplikacja pokaże czerwony alarm.";

describe("AC10 renewal box text (§4.4, /cto 2026-10-02)", () => {
  it("my transcription matches the spec file itself (guards against a typo in this test)", () => {
    const flat = SPEC.replace(/\n\s+/g, " ");
    for (const step of SPEC_STEPS) expect(flat).toContain(`"${step}"`);
    expect(SPEC).toContain("`" + SPEC_COMMAND + "`");
    expect(flat).toContain(`"${SPEC_NOTE}"`);
    // The runbook carries the same command.
    expect(RUNBOOK).toContain(SPEC_COMMAND);
  });

  it("the title and the four steps are the spec's text exactly, and there are at most four", () => {
    expect(RENEWAL_BOX_TITLE).toBe("Jak odnowić zgodę");
    expect([...RENEWAL_STEPS]).toEqual(SPEC_STEPS);
    expect(RENEWAL_STEPS.length).toBeLessThanOrEqual(4);
  });

  it.each(["Lazur", "Orbita"])("the command for %s is the spec's with {bank} filled, no placeholder", (bank) => {
    const command = renewalCommand(bank);
    expect(command).toBe(SPEC_COMMAND.replace("{bank}", bank));
    expect(command).not.toContain("{bank}");
    expect(command).not.toMatch(/[{}]/);
    expect(command).toContain(`--bank ${bank} `);
    // The database URL is read silently (-s), never echoed or passed as a literal.
    expect(command).toContain('read -rs "FINHUB_DATABASE_URL?');
    expect(command).not.toMatch(/postgres(ql)?:\/\//);
  });

  it("the 13-hour note and Harmonogram are the spec's text", () => {
    expect(SYNC_THRESHOLD_NOTE).toBe(SPEC_NOTE);
    expect(SYNC_SCHEDULE_TEXT).toBe("7:00 · 13:00 · 20:00");
  });
});

// A fixed server clock in CEST: Friday 2 October 2026, 12:00 Warsaw.
const now = new Date("2026-10-02T12:00:00+02:00");
const hour = 3_600_000;
const ago = (hours: number) => new Date(now.getTime() - hours * hour).toISOString();
const conn = (id: string, institutionName: string, patch: Partial<ConnectionRecord> = {}): ConnectionRecord => ({
  id, institutionName, createdAt: "2026-09-01T00:00:00Z", status: "active",
  consentValidUntil: "2027-06-01T10:00:00Z", lastSuccessfulSyncAt: ago(1), lastError: null, ...patch,
});
const evaluate = (connections: ConnectionRecord[], runHoursAgo: number | null = 1) => evaluateHealth({
  connections, runs: runHoursAgo === null ? [] : [{ startedAt: ago(runHoursAgo) }], now,
});
const bankOf = (record: ConnectionRecord) => evaluate([record]).banks[0]!;

describe("AC10 badge per §4.4 and the renewal box at 14d or worse", () => {
  // Consent at noon Warsaw on the day N calendar days from 2026-10-02.
  const consentOn = (day: string) => `${day}T12:00:00+02:00`;
  const cases: [string, string, string, boolean][] = [
    ["N = 15 is above 14 days", consentOn("2026-10-17"), "aktywna", false],
    ["N = 14", consentOn("2026-10-16"), "wygasa za 14 dni", true],
    ["N = 5", consentOn("2026-10-07"), "wygasa za 5 dni", true],
    ["N = 3", consentOn("2026-10-05"), "wygasa za 3 dni", true],
    ["N = 0", consentOn("2026-10-02"), "wygasa dziś", true],
    ["N = 0, ending 23:30 Warsaw today", "2026-10-02T21:30:00Z", "wygasa dziś", true],
    ["N = -1", consentOn("2026-10-01"), "wygasła", true],
    ["N = 0 but the consent instant already passed this morning", "2026-10-02T06:00:00Z", "wygasa dziś", true],
  ];
  it.each(cases)("%s → %s", (_label, consentValidUntil, badge, box) => {
    const bank = bankOf(conn("c", "Invented Bank", { consentValidUntil }));
    expect(connectionBadge(bank)).toBe(badge);
    expect(showsRenewalBox(bank)).toBe(box);
  });

  it("status expired reads 'wygasła' even with a far consent date, and shows the box", () => {
    const bank = bankOf(conn("c", "Invented Bank", { status: "expired" }));
    expect(connectionBadge(bank)).toBe("wygasła");
    expect(showsRenewalBox(bank)).toBe(true);
  });

  it("a rejected-only connection reads 'odrzucona' and shows the box", () => {
    const bank = bankOf(conn("c", "Invented Bank", { status: "rejected", lastSuccessfulSyncAt: null }));
    expect(connectionBadge(bank)).toBe("odrzucona");
    expect(showsRenewalBox(bank)).toBe(true);
  });

  it("a rejected connection whose date already passed still reads 'odrzucona'", () => {
    const bank = bankOf(conn("c", "Invented Bank", { status: "rejected", consentValidUntil: "2026-09-01T10:00:00Z" }));
    expect(connectionBadge(bank)).toBe("odrzucona");
  });

  it("N = 1 (reported, not judged: the spec writes '{N} dni')", () => {
    const bank = bankOf(conn("c", "Invented Bank", { consentValidUntil: consentOn("2026-10-03") }));
    expect(connectionBadge(bank)).toMatch(/^wygasa za 1 (dzień|dni)$/);
  });
});

describe("AC10 'Zgoda ważna do {dd.mm.yyyy}' in Warsaw time", () => {
  it.each([
    ["23:30 UTC in summer is the next Warsaw day", "2026-10-12T23:30:00Z", "Zgoda ważna do 13.10.2026"],
    ["22:30 UTC in summer is the next Warsaw day", "2026-07-31T22:30:00Z", "Zgoda ważna do 01.08.2026"],
    ["21:59 UTC in summer is the same Warsaw day", "2026-07-31T21:59:00Z", "Zgoda ważna do 31.07.2026"],
    ["23:30 UTC on New Year's Eve (CET) is next year", "2026-12-31T23:30:00Z", "Zgoda ważna do 01.01.2027"],
    ["22:30 UTC on New Year's Eve (CET) is still the same Warsaw day", "2026-12-31T22:30:00Z", "Zgoda ważna do 31.12.2026"],
    ["the night DST starts", "2027-03-27T23:30:00Z", "Zgoda ważna do 28.03.2027"],
  ])("%s", (_label, at, line) => {
    expect(consentValidUntilLine(at)).toBe(line);
  });
});

describe("AC11 sync card state and problems (§4.4, §4.1's mapping)", () => {
  it("healthy: green 'Synchronizacja działa', no problems", () => {
    const health = evaluate([conn("a", "Invented A")]);
    expect(syncCardState(health)).toMatchObject({ tone: "green", text: "Synchronizacja działa" });
    expect(syncCardProblems(health)).toEqual([]);
  });

  it("failing, none stale: amber 'Ostatnia próba nieudana', each failing bank with its class", () => {
    const health = evaluate([
      conn("a", "Invented A", { lastError: "http_429 /accounts/x/transactions" }),
      conn("b", "Invented B", { lastError: "network_error /accounts/y/balances" }),
      conn("c", "Invented C"),
    ]);
    expect(syncCardState(health)).toMatchObject({ tone: "amber", text: "Ostatnia próba nieudana" });
    expect(syncCardProblems(health).map((p) => [p.institutionName, p.errorClass])).toEqual([
      ["Invented A", "limit zapytań banku"],
      ["Invented B", "brak połączenia z bankiem"],
    ]);
  });

  it("a stale bank: red 'Synchronizacja nie działa', stale and failing banks both listed", () => {
    const health = evaluate([
      conn("a", "Invented A", { lastSuccessfulSyncAt: ago(14) }),
      conn("b", "Invented B", { lastSuccessfulSyncAt: ago(20), lastError: "http_503 /sessions" }),
      conn("c", "Invented C", { lastError: "page_limit_exceeded /accounts/z/transactions" }),
      conn("d", "Invented D", { lastSuccessfulSyncAt: null }),
      conn("e", "Invented E"),
    ]);
    expect(syncCardState(health)).toMatchObject({ tone: "red", text: "Synchronizacja nie działa" });
    expect(syncCardProblems(health).map((p) => [p.institutionName, p.errorClass])).toEqual([
      ["Invented A", "brak udanej synchronizacji"],
      ["Invented B", "bank odrzucił zapytanie lub miał awarię"],
      ["Invented C", "nieznany błąd"],
      ["Invented D", "brak udanej synchronizacji"],
    ]);
  });

  it("a dead schedule alone is red", () => {
    const health = evaluate([conn("a", "Invented A")], 14);
    expect(syncCardState(health)).toMatchObject({ tone: "red", text: "Synchronizacja nie działa" });
  });

  it("no run ever is red", () => {
    expect(syncCardState(evaluate([conn("a", "Invented A")], null)).tone).toBe("red");
  });

  it("AC14: a superseded or rejected-renewal row raises nothing", () => {
    const health = evaluate([
      conn("old-a", "Invented A", { createdAt: "2026-03-01T00:00:00Z", status: "expired", lastSuccessfulSyncAt: ago(500), lastError: "http_400 /x" }),
      conn("new-a", "Invented A", { createdAt: "2026-09-01T00:00:00Z" }),
      conn("old-b", "Invented B", { createdAt: "2026-03-01T00:00:00Z" }),
      conn("rej-b", "Invented B", { createdAt: "2026-09-30T00:00:00Z", status: "rejected", lastSuccessfulSyncAt: null, lastError: "http_400 /auth" }),
    ]);
    expect(health.banks.map((b) => b.connectionId).sort()).toEqual(["new-a", "old-b"]);
    expect(syncCardState(health).tone).toBe("green");
    expect(syncCardProblems(health)).toEqual([]);
  });
});

describe("AC11 'Ostatnia': the run's start on the Warsaw clock, inflected count", () => {
  it.each([
    ["today 7:00", "2026-10-02T07:00:00+02:00", 1, "dziś 7:00 · 1 nowa transakcja"],
    ["yesterday 20:00", "2026-10-01T20:00:00+02:00", 2, "wczoraj 20:00 · 2 nowe transakcje"],
    ["28.09 13:00", "2026-09-28T13:00:00+02:00", 5, "28.09 13:00 · 5 nowych transakcji"],
    ["zero", "2026-10-02T07:00:00+02:00", 0, "dziś 7:00 · 0 nowych transakcji"],
    ["12", "2026-10-02T07:00:00+02:00", 12, "dziś 7:00 · 12 nowych transakcji"],
    ["22", "2026-10-02T07:00:00+02:00", 22, "dziś 7:00 · 22 nowe transakcje"],
    ["no leading zero at 1:30 Warsaw = 23:30 UTC the day before", "2026-10-01T23:30:00Z", 3, "dziś 1:30 · 3 nowe transakcje"],
    ["a run at 7:05", "2026-10-02T05:05:00Z", 4, "dziś 7:05 · 4 nowe transakcje"],
  ])("%s", (_label, startedAt, n, line) => {
    expect(lastRunLine({ startedAt, newBankRows: n, now })).toBe(line);
  });
});

describe("AC11 'Następna': next of 7:00 / 13:00 / 20:00 Warsaw from the server's now", () => {
  it.each([
    ["00:30 Warsaw (22:30 UTC the day before)", "2026-10-01T22:30:00Z", "dziś 7:00"],
    ["6:59 Warsaw", "2026-10-02T06:59:00+02:00", "dziś 7:00"],
    ["7:01 Warsaw", "2026-10-02T07:01:00+02:00", "dziś 13:00"],
    ["12:59 Warsaw", "2026-10-02T12:59:00+02:00", "dziś 13:00"],
    ["13:01 Warsaw", "2026-10-02T13:01:00+02:00", "dziś 20:00"],
    ["19:59 Warsaw", "2026-10-02T19:59:00+02:00", "dziś 20:00"],
    ["20:01 Warsaw", "2026-10-02T20:01:00+02:00", "jutro 7:00"],
    ["23:59 Warsaw", "2026-10-02T23:59:00+02:00", "jutro 7:00"],
    ["winter 6:30 Warsaw = 5:30 UTC", "2026-12-15T05:30:00Z", "dziś 7:00"],
    ["winter 7:30 Warsaw = 6:30 UTC", "2026-12-15T06:30:00Z", "dziś 13:00"],
    ["winter 19:30 Warsaw = 18:30 UTC", "2026-12-15T18:30:00Z", "dziś 20:00"],
    ["the night DST ends, 2:30 CET", "2026-10-25T01:30:00Z", "dziś 7:00"],
    ["the evening before DST ends", "2026-10-24T20:30:00+02:00", "jutro 7:00"],
  ])("%s → %s", (_label, at, line) => {
    expect(nextRunLine(new Date(at))).toBe(line);
  });
});

describe("AC12 backup card: date and age, amber above 8 calendar days, red above 15", () => {
  const at = (day: string) => `${day}T10:00:00+02:00`;
  it.each([
    ["today", at("2026-10-02"), "green", "Ostatnia kopia 02.10 · dziś"],
    ["yesterday", at("2026-10-01"), "green", "Ostatnia kopia 01.10 · wczoraj"],
    ["8 days", at("2026-09-24"), "green", "Ostatnia kopia 24.09 · 8 dni temu"],
    ["9 days", at("2026-09-23"), "amber", "Ostatnia kopia 23.09 · 9 dni temu"],
    ["15 days", at("2026-09-17"), "amber", "Ostatnia kopia 17.09 · 15 dni temu"],
    ["16 days", at("2026-09-16"), "red", "Ostatnia kopia 16.09 · 16 dni temu"],
    ["40 days", at("2026-08-23"), "red", "Ostatnia kopia 23.08 · 40 dni temu"],
  ])("%s", (_label, backupAt, tone, text) => {
    expect(backupCard(backupAt, now)).toEqual({ tone, text });
  });

  it("none: 'Brak kopii' in red", () => {
    expect(backupCard(null, now)).toEqual({ tone: "red", text: "Brak kopii" });
  });

  it("calendar days, not 24-hour blocks: 23:30 Warsaw nine days back, read at 00:30, is 9 (amber)", () => {
    const early = new Date("2026-10-02T00:30:00+02:00");
    expect(backupCard("2026-09-23T23:30:00+02:00", early)).toEqual({ tone: "amber", text: "Ostatnia kopia 23.09 · 9 dni temu" });
  });

  it("the date is Warsaw's: 22:30 UTC is the next Warsaw day", () => {
    expect(backupCard("2026-09-23T22:30:00Z", now)).toEqual({ tone: "green", text: "Ostatnia kopia 24.09 · 8 dni temu" });
  });
});
