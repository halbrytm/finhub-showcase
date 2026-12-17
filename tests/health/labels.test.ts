/**
 * Job 3 step 1.3a (pure): the wording and selection of job 3's Home banners, Więcej and Połączenia,
 * over `evaluateHealth`'s output. .ai/specs/2026-09-29-job3-trust-the-data.md §4.2, §4.3, §4.4, §5,
 * §8, §13; verifier brief for job3-1.3a.
 *
 * How the expectations are built: every expected string starts from a template copied out of the
 * spec ("Zgoda {bank} wygasa za {N} dni", ...). The first describe block checks that each template
 * appears in the spec file verbatim, character for character (dash, middle dot, Polish letters), so
 * the expectations below cannot drift from the spec's text into the code's. "{N} dni" and
 * "{n} nowych transakcji" are then put through Polish agreement as the brief requires (1 dzień,
 * 2 dni, 5 dni, 12 dni, 22 dni; 1 nowa transakcja, 2 nowe transakcje, 5 nowych transakcji ...).
 *
 * Health states are produced by the verified `evaluateHealth` from invented connection and run rows,
 * never written by hand, so a label is checked against the state the spec names, not against a flag
 * the test happened to set. All ids, names and instants are invented.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  evaluateHealth,
  type ConnectionRecord,
  type Health,
} from "../../supabase/functions/_shared/health/freshness.ts";
import {
  ALL_WORKING_TEXT,
  BACKUP_SCHEDULE_TEXT,
  CONNECTIONS_ROW_TITLE,
  NO_BACKUP_TEXT,
  RENEWAL_BOX_TITLE,
  SCHEDULE_NEVER_RAN_TEXT,
  SIGN_OUT_TEXT,
  SYNC_SCHEDULE_TEXT,
  bankNeverSyncedText,
  connectionBadge,
  consentBannerKey,
  consentBanners,
  consentBannerText,
  consentExpiryLine,
  consentValidUntilLine,
  isConsentBannerDismissed,
  lastRunLine,
  showsRenewalBox,
  signedInAsLine,
  syncCardProblems,
  syncCardState,
  type BannerDismissal,
} from "../../supabase/functions/_shared/health/labels.ts";

// ---------------------------------------------------------------------------------------------
// The spec's own words
// ---------------------------------------------------------------------------------------------

const SPEC_PATH = fileURLToPath(
  new URL("../../.ai/specs/2026-09-29-job3-trust-the-data.md", import.meta.url),
);
const SPEC = readFileSync(SPEC_PATH, "utf8");

/** Templates copied from the spec. Each one is asserted to occur in the spec verbatim. */
const T = {
  // §4.2
  consent14d: "Zgoda {bank} wygasa za {N} dni",
  consent3dSuffix: " — odnów na laptopie",
  consentExpired: "Zgoda {bank} wygasła — dane z tego banku nie spływają",
  neverSynced: "{bank}: jeszcze nie zsynchronizowano",
  scheduleNeverRan: "Synchronizacja jeszcze nie ruszyła",
  // §4.3
  connectionsRow: "Połączenia i synchronizacja",
  nearestExpiry: "{bank}: zgoda wygasa za {N} dni",
  allWorking: "Wszystko działa",
  signedInAs: "Zalogowano jako {display_name}",
  signOut: "Wyloguj",
  // §4.4
  cardGreen: "Synchronizacja działa",
  cardAmber: "Ostatnia próba nieudana",
  cardRed: "Synchronizacja nie działa",
  lastRun: "{when} · {n} nowych transakcji",
  schedule: "7:00 · 13:00 · 20:00",
  badgeActive: "aktywna",
  badgeDays: "wygasa za {N} dni",
  badgeToday: "wygasa dziś",
  badgeExpired: "wygasła",
  badgeRejected: "odrzucona",
  validUntil: "Zgoda ważna do {dd.mm.yyyy}",
  renewalBox: "Jak odnowić zgodę",
  noBackup: "Brak kopii",
  backupSchedule: "Harmonogram: ręcznie",
  // §4.1
  todayPhrase: "N = 0 reads \"wygasa dziś\"",
} as const;

/** "{N} dni" with Polish agreement: 1 dzień, everything else in range here dni. */
function days(n: number): string {
  return n === 1 ? "1 dzień" : `${n} dni`;
}

function fill(template: string, vars: Record<string, string>): string {
  let out = template;
  // "{N} dni" is replaced as a whole so that agreement applies.
  if (vars.N !== undefined) out = out.replace("{N} dni", days(Number(vars.N)));
  for (const [key, value] of Object.entries(vars)) out = out.split(`{${key}}`).join(value);
  return out;
}

function newTransactions(n: number): string {
  // Polish agreement of "{n} nowych transakcji" (CLDR integer rule).
  if (n === 1) return "1 nowa transakcja";
  const last = n % 10;
  const lastTwo = n % 100;
  if (last >= 2 && last <= 4 && !(lastTwo >= 12 && lastTwo <= 14)) return `${n} nowe transakcje`;
  return `${n} nowych transakcji`;
}

describe("the templates used below are the spec's verbatim", () => {
  for (const [name, template] of Object.entries(T)) {
    it(`${name}: ${JSON.stringify(template)} occurs in the spec`, () => {
      expect(SPEC.includes(template)).toBe(true);
    });
  }
  it("the 3d banner in the spec is the 14d text followed by ' — odnów na laptopie' (written '…')", () => {
    expect(SPEC.includes(`"…${T.consent3dSuffix}"`)).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------------------------

const H = 60 * 60 * 1000;
// Thursday 1 October 2026, 12:00 Warsaw (CEST).
const NOW = new Date("2026-10-01T12:00:00+02:00");
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();
/** A consent instant N Warsaw calendar days from NOW (midday, so no zone edge). */
const inDays = (n: number) => new Date(NOW.getTime() + n * 24 * H).toISOString();
const FAR = inDays(120);

const ID_A = "0a000000-0000-4000-8000-00000000000a";
const ID_A_OLD = "0a000000-0000-4000-8000-0000000000a0";
const ID_B = "0b000000-0000-4000-8000-00000000000b";
const BANK_A = "Bank Alfa";
const BANK_B = "Bank Beta";

function conn(over: Partial<ConnectionRecord> = {}): ConnectionRecord {
  return {
    id: ID_A,
    institutionName: BANK_A,
    createdAt: "2026-08-01T10:00:00Z",
    status: "active",
    consentValidUntil: FAR,
    lastSuccessfulSyncAt: ago(1 * H),
    lastError: null,
    ...over,
  };
}
const freshRuns = [{ startedAt: ago(1 * H) }];

/** The only element of a list, or a thrown error: keeps the assertions honest under noUncheckedIndexedAccess. */
function only<X>(xs: readonly X[]): X {
  if (xs.length !== 1) throw new Error(`expected exactly one element, got ${xs.length}`);
  return xs[0] as X;
}

function health(connections: ConnectionRecord[], runs = freshRuns, now = NOW): Health {
  return evaluateHealth({ connections, runs, now });
}

// ---------------------------------------------------------------------------------------------
// §4.2 consent banners: texts, levels, plurals
// ---------------------------------------------------------------------------------------------

describe("§4.2/AC5 consent banner appears exactly at 14d, 3d and expired, with the spec's text", () => {
  const cases: Array<[string, Partial<ConnectionRecord>, string | null]> = [
    ["N = 15 (no level) -> no banner", { consentValidUntil: inDays(15) }, null],
    ["N = 120 -> no banner", { consentValidUntil: FAR }, null],
    ["N = 14 -> 14d", { consentValidUntil: inDays(14) }, fill(T.consent14d, { bank: BANK_A, N: "14" })],
    ["N = 12 -> 14d", { consentValidUntil: inDays(12) }, fill(T.consent14d, { bank: BANK_A, N: "12" })],
    ["N = 5 -> 14d", { consentValidUntil: inDays(5) }, fill(T.consent14d, { bank: BANK_A, N: "5" })],
    ["N = 4 -> 14d", { consentValidUntil: inDays(4) }, fill(T.consent14d, { bank: BANK_A, N: "4" })],
    [
      "N = 3 -> 3d",
      { consentValidUntil: inDays(3) },
      fill(T.consent14d, { bank: BANK_A, N: "3" }) + T.consent3dSuffix,
    ],
    [
      "N = 2 -> 3d",
      { consentValidUntil: inDays(2) },
      fill(T.consent14d, { bank: BANK_A, N: "2" }) + T.consent3dSuffix,
    ],
    [
      "N = 1 -> 3d, '1 dzień'",
      { consentValidUntil: inDays(1) },
      fill(T.consent14d, { bank: BANK_A, N: "1" }) + T.consent3dSuffix,
    ],
    [
      "N = 0 -> 3d, 'wygasa dziś'",
      { consentValidUntil: inDays(0) },
      `Zgoda ${BANK_A} ${T.badgeToday}${T.consent3dSuffix}`,
    ],
    ["N = -1 -> expired", { consentValidUntil: inDays(-1) }, fill(T.consentExpired, { bank: BANK_A })],
    ["N = -30 -> expired", { consentValidUntil: inDays(-30) }, fill(T.consentExpired, { bank: BANK_A })],
    [
      "status expired, date far away -> expired",
      { status: "expired" },
      fill(T.consentExpired, { bank: BANK_A }),
    ],
    [
      "status rejected, date far away -> expired level (§8: banner)",
      { status: "rejected" },
      fill(T.consentExpired, { bank: BANK_A }),
    ],
  ];
  for (const [name, over, expected] of cases) {
    it(name, () => {
      const banners = consentBanners(health([conn(over)]), []);
      if (expected === null) {
        expect(banners).toEqual([]);
      } else {
        expect(banners).toHaveLength(1);
        expect(only(banners).text).toBe(expected);
        expect(only(banners).kind).toBe("consent");
      }
    });
  }

  it("the banner carries what dismiss_banner needs: banner_key 'consent:{connection_id}' and the level (§6)", () => {
    const banner = only(consentBanners(health([conn({ consentValidUntil: inDays(2) })]), []));
    expect(banner.bannerKey).toBe(`consent:${ID_A}`);
    expect(consentBannerKey(ID_A)).toBe(`consent:${ID_A}`);
    expect(banner.level).toBe("3d");
    expect(banner.connectionId).toBe(ID_A);
    expect(banner.institutionName).toBe(BANK_A);
  });

  it("consentBannerText at each level, with plurals 1, 2, 5, 12", () => {
    expect(consentBannerText(BANK_B, "14d", 12)).toBe(fill(T.consent14d, { bank: BANK_B, N: "12" }));
    expect(consentBannerText(BANK_B, "14d", 5)).toBe(fill(T.consent14d, { bank: BANK_B, N: "5" }));
    expect(consentBannerText(BANK_B, "3d", 2)).toBe(
      fill(T.consent14d, { bank: BANK_B, N: "2" }) + T.consent3dSuffix,
    );
    expect(consentBannerText(BANK_B, "3d", 1)).toBe(`Zgoda ${BANK_B} wygasa za 1 dzień — odnów na laptopie`);
    expect(consentBannerText(BANK_B, "expired", -4)).toBe(fill(T.consentExpired, { bank: BANK_B }));
  });

  it("two banks both near expiry -> one banner each (order and cap are open, so only membership)", () => {
    const banners = consentBanners(
      health([
        conn({ consentValidUntil: inDays(2) }),
        conn({ id: ID_B, institutionName: BANK_B, consentValidUntil: inDays(10) }),
      ]),
      [],
    );
    expect(banners.map((b) => b.text).sort()).toEqual(
      [
        fill(T.consent14d, { bank: BANK_A, N: "2" }) + T.consent3dSuffix,
        fill(T.consent14d, { bank: BANK_B, N: "10" }),
      ].sort(),
    );
  });

  it("no connections at all -> no consent banner", () => {
    expect(consentBanners(health([]), [])).toEqual([]);
  });

  it("a consent banner does not depend on freshness: a stale bank near expiry still gets it", () => {
    const banners = consentBanners(
      health([conn({ consentValidUntil: inDays(9), lastSuccessfulSyncAt: null })]),
      [],
    );
    expect(banners.map((b) => b.text)).toEqual([fill(T.consent14d, { bank: BANK_A, N: "9" })]);
  });
});

// ---------------------------------------------------------------------------------------------
// §4.2 dismissal: per member, per level (AC5, AC6, AC7)
// ---------------------------------------------------------------------------------------------

describe("§4.2 dismissal is per level; a worse level shows again (AC5, AC6)", () => {
  const atLevel = {
    "14d": conn({ consentValidUntil: inDays(9) }),
    "3d": conn({ consentValidUntil: inDays(2) }),
    expired: conn({ consentValidUntil: inDays(-2) }),
  } as const;
  const key = `consent:${ID_A}`;
  const levels = ["14d", "3d", "expired"] as const;
  const rank = (l: (typeof levels)[number]) => levels.indexOf(l);

  for (const dismissed of levels) {
    for (const current of levels) {
      // A level only ever worsens for one connection, so only current >= dismissed is a real state.
      if (rank(current) < rank(dismissed)) continue;
      const shown = rank(current) > rank(dismissed);
      it(`dismissed at ${dismissed}, level now ${current} -> ${shown ? "shown again" : "hidden"}`, () => {
        const dismissals: BannerDismissal[] = [{ bannerKey: key, level: dismissed }];
        const banners = consentBanners(health([atLevel[current]]), dismissals);
        if (shown) {
          expect(banners).toHaveLength(1);
          expect(only(banners).level).toBe(current);
        } else {
          // AC5: "until the member dismisses that level"
          expect(banners).toEqual([]);
        }
      });
    }
  }

  it("dismissing 14d does not dismiss 3d or expired (a milder level never hides a more severe one)", () => {
    expect(isConsentBannerDismissed(key, "3d", [{ bannerKey: key, level: "14d" }])).toBe(false);
    expect(isConsentBannerDismissed(key, "expired", [{ bannerKey: key, level: "14d" }])).toBe(false);
    expect(isConsentBannerDismissed(key, "expired", [{ bannerKey: key, level: "3d" }])).toBe(false);
  });

  it("a dismissal of another connection's banner hides nothing", () => {
    const banners = consentBanners(health([atLevel["3d"]]), [
      { bannerKey: `consent:${ID_B}`, level: "expired" },
    ]);
    expect(banners).toHaveLength(1);
  });

  it("after a renewal, a dismissal of the OLD connection does not hide the NEW connection's banner", () => {
    const old = conn({
      id: ID_A_OLD,
      createdAt: "2026-01-01T10:00:00Z",
      status: "expired",
      consentValidUntil: inDays(-60),
    });
    const renewed = conn({ createdAt: "2026-09-01T10:00:00Z", consentValidUntil: inDays(9) });
    const banners = consentBanners(health([old, renewed]), [
      { bannerKey: `consent:${ID_A_OLD}`, level: "expired" },
    ]);
    expect(banners.map((b) => b.connectionId)).toEqual([ID_A]);
  });

  it("a key that only resembles the banner's (case, whitespace, prefix) does not dismiss it", () => {
    for (const bannerKey of [`consent:${ID_A.toUpperCase()}`, `consent:${ID_A} `, ID_A, `consent: ${ID_A}`]) {
      expect(isConsentBannerDismissed(key, "14d", [{ bannerKey, level: "expired" }])).toBe(false);
    }
  });

  it("duplicate dismissal rows do not duplicate or break anything", () => {
    const d: BannerDismissal[] = [
      { bannerKey: key, level: "14d" },
      { bannerKey: key, level: "14d" },
    ];
    expect(consentBanners(health([atLevel["14d"]]), d)).toEqual([]);
    expect(consentBanners(health([atLevel["3d"]]), d)).toHaveLength(1);
  });
});

describe("AC7 — one member's dismissal does not hide the banner from the other (pure layer)", () => {
  it("member 1 dismissed 14d; member 2 has no rows -> member 2 still sees it, member 1 does not", () => {
    const h = health([conn({ consentValidUntil: inDays(9) })]);
    const member1: BannerDismissal[] = [{ bannerKey: `consent:${ID_A}`, level: "14d" }];
    const member2: BannerDismissal[] = [];
    expect(consentBanners(h, member1)).toEqual([]);
    expect(consentBanners(h, member2)).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------------------------
// AC14: an older connection raises nothing
// ---------------------------------------------------------------------------------------------

describe("AC14 — only the newest connection per institution counts", () => {
  const oldExpired = conn({
    id: ID_A_OLD,
    createdAt: "2026-01-01T10:00:00Z",
    status: "expired",
    consentValidUntil: inDays(-60),
    lastError: "http_429 /accounts/x/transactions",
  });
  const oldRejected = conn({ ...oldExpired, status: "rejected" });
  const newest = conn({ createdAt: "2026-09-01T10:00:00Z" });

  for (const [name, old] of [
    ["expired", oldExpired],
    ["rejected", oldRejected],
  ] as const) {
    it(`an older ${name} row raises no consent banner, no sync-card problem, no amber`, () => {
      const h = health([old, newest]);
      expect(consentBanners(h, [])).toEqual([]);
      expect(syncCardProblems(h)).toEqual([]);
      expect(syncCardState(h).text).toBe(T.cardGreen);
      expect(h.banks.map((b) => connectionBadge(b))).toEqual([T.badgeActive]);
    });
  }
});

// ---------------------------------------------------------------------------------------------
// §4.2 red banner texts that are built (never synced, never ran)
// ---------------------------------------------------------------------------------------------

describe("§4.2/§8 red banner texts without {H}", () => {
  it("never-synced bank", () => {
    expect(bankNeverSyncedText(BANK_A)).toBe(fill(T.neverSynced, { bank: BANK_A }));
  });
  it("no sync_runs row ever", () => {
    expect(SCHEDULE_NEVER_RAN_TEXT).toBe(T.scheduleNeverRan);
  });
  it("a bank name with template-like characters is inserted literally", () => {
    expect(bankNeverSyncedText("Bank $& {bank}")).toBe("Bank $& {bank}: jeszcze nie zsynchronizowano");
    expect(consentBannerText("Bank $&", "expired", -1)).toBe(fill(T.consentExpired, { bank: "Bank $&" }));
  });
});

// ---------------------------------------------------------------------------------------------
// §4.4 sync card (AC4 as data, AC11)
// ---------------------------------------------------------------------------------------------

describe("§4.4/AC11 sync card state, per health state", () => {
  it("everything fresh, no error -> green 'Synchronizacja działa', no problems", () => {
    const h = health([conn(), conn({ id: ID_B, institutionName: BANK_B })]);
    expect(syncCardState(h)).toEqual({ tone: "green", text: T.cardGreen });
    expect(syncCardProblems(h)).toEqual([]);
  });

  it("§8: one bank fails, the other fine, both fresh -> amber 'Ostatnia próba nieudana', only the failing one listed", () => {
    const h = health([
      conn({ lastError: "http_400 /accounts/x/transactions" }),
      conn({ id: ID_B, institutionName: BANK_B }),
    ]);
    expect(h.alarm).toBe(false);
    expect(syncCardState(h)).toEqual({ tone: "amber", text: T.cardAmber });
    const problems = syncCardProblems(h);
    expect(problems).toHaveLength(1);
    expect(only(problems).institutionName).toBe(BANK_A);
    expect(only(problems).connectionId).toBe(ID_A);
    expect(only(problems).errorClass).toBe("bank odrzucił zapytanie lub miał awarię");
  });

  it("a stale bank -> red 'Synchronizacja nie działa'; stale (no error) listed with 'brak udanej synchronizacji'", () => {
    const h = health([
      conn({ lastSuccessfulSyncAt: ago(14 * H) }),
      conn({ id: ID_B, institutionName: BANK_B }),
    ]);
    expect(syncCardState(h)).toEqual({ tone: "red", text: T.cardRed });
    const problems = syncCardProblems(h);
    expect(problems.map((p) => [p.institutionName, p.errorClass])).toEqual([
      [BANK_A, "brak udanej synchronizacji"],
    ]);
  });

  it("stale with a stored error -> listed with that error's class", () => {
    const h = health([conn({ lastSuccessfulSyncAt: null, lastError: "network_error /accounts/x/balances" })]);
    expect(syncCardState(h).tone).toBe("red");
    expect(syncCardProblems(h).map((p) => p.errorClass)).toEqual(["brak połączenia z bankiem"]);
  });

  it("stale and failing banks together -> red, both listed with their classes", () => {
    const h = health([
      conn({ lastSuccessfulSyncAt: null }),
      conn({ id: ID_B, institutionName: BANK_B, lastError: "http_429 /accounts/y/transactions" }),
    ]);
    expect(syncCardState(h).tone).toBe("red");
    expect(
      syncCardProblems(h)
        .map((p) => `${p.institutionName}|${p.errorClass}`)
        .sort(),
    ).toEqual([`${BANK_A}|brak udanej synchronizacji`, `${BANK_B}|limit zapytań banku`].sort());
  });

  it("dead schedule only (no run ever), banks fresh -> red, and no bank listed", () => {
    const h = health([conn()], []);
    expect(syncCardState(h)).toEqual({ tone: "red", text: T.cardRed });
    expect(syncCardProblems(h)).toEqual([]);
  });

  it("dead schedule (last run 14 h ago) plus a failing bank -> red, the failing bank listed", () => {
    const h = health([conn({ lastError: "http_503 /accounts/x/transactions" })], [{ startedAt: ago(14 * H) }]);
    expect(syncCardState(h).text).toBe(T.cardRed);
    expect(syncCardProblems(h).map((p) => p.errorClass)).toEqual([
      "bank odrzucił zapytanie lub miał awarię",
    ]);
  });

  it("§8: a run stuck 'running' started 2 h ago -> schedule not dead -> green when banks are fresh", () => {
    const h = health([conn()], [{ startedAt: ago(2 * H) }]);
    expect(syncCardState(h).text).toBe(T.cardGreen);
  });

  it("boundary: last sync exactly 13 h ago -> not stale -> not red", () => {
    const h = health([conn({ lastSuccessfulSyncAt: ago(13 * H) })], [{ startedAt: ago(13 * H) }]);
    expect(syncCardState(h).tone).toBe("green");
    const h2 = health([conn({ lastSuccessfulSyncAt: ago(13 * H + 1000) })]);
    expect(syncCardState(h2).tone).toBe("red");
  });

  it("AC4 at the data layer: failing but not stale -> alarm is false and the card is amber, not red", () => {
    const h = health([conn({ lastError: "unexpected_error -" })]);
    expect(h.alarm).toBe(false);
    expect(syncCardState(h).tone).toBe("amber");
  });
});

describe("§4.4 'Ostatnia': '{when} · {n} nowych transakcji' with plurals", () => {
  const startedAt = "2026-10-01T07:00:00+02:00"; // today 07:00 Warsaw
  for (const n of [0, 1, 2, 4, 5, 12, 14, 21, 22, 104, 112]) {
    it(`n = ${n}`, () => {
      expect(lastRunLine({ startedAt, newBankRows: n, now: NOW })).toBe(
        `dziś 7:00 · ${newTransactions(n)}`,
      );
    });
  }
  it("the spec's literal form at n = 5 has no leading zero on the hour", () => {
    expect(lastRunLine({ startedAt, newBankRows: 5, now: NOW })).toBe(
      fill(T.lastRun, { when: "dziś 7:00", n: "5" }),
    );
  });
  it("{when} is in Warsaw time: a run at 23:30 Warsaw yesterday (21:30 UTC) seen at 00:30 reads 'wczoraj 23:30'", () => {
    const line = lastRunLine({
      startedAt: "2026-09-30T21:30:00Z",
      newBankRows: 2,
      now: new Date("2026-10-01T00:30:00+02:00"),
    });
    expect(line).toBe("wczoraj 23:30 · 2 nowe transakcje");
  });
  it("a negative or fractional count is refused, not rendered", () => {
    expect(() => lastRunLine({ startedAt, newBankRows: -1, now: NOW })).toThrow();
    expect(() => lastRunLine({ startedAt, newBankRows: 1.5, now: NOW })).toThrow();
  });
  it("an unparsable startedAt is refused", () => {
    expect(() => lastRunLine({ startedAt: "not a date", newBankRows: 1, now: NOW })).toThrow();
  });
});

describe("§4.4 Harmonogram", () => {
  it("is '7:00 · 13:00 · 20:00'", () => {
    expect(SYNC_SCHEDULE_TEXT).toBe(T.schedule);
  });
});

// ---------------------------------------------------------------------------------------------
// §4.4 connection card (AC10)
// ---------------------------------------------------------------------------------------------

describe("§4.4/AC10 connection badge per state", () => {
  const badge = (over: Partial<ConnectionRecord>) => connectionBadge(only(health([conn(over)]).banks));
  it("active, consent far -> 'aktywna'", () => expect(badge({})).toBe(T.badgeActive));
  it("active, N = 22 -> 'aktywna' (no level above 14)", () =>
    expect(badge({ consentValidUntil: inDays(22) })).toBe(T.badgeActive));
  it("active, N = 15 -> 'aktywna'", () => expect(badge({ consentValidUntil: inDays(15) })).toBe(T.badgeActive));
  for (const n of [14, 12, 5, 3, 2, 1]) {
    it(`active, N = ${n} -> '${fill(T.badgeDays, { N: String(n) })}'`, () =>
      expect(badge({ consentValidUntil: inDays(n) })).toBe(fill(T.badgeDays, { N: String(n) })));
  }
  it("active, N = 0 -> 'wygasa dziś'", () => expect(badge({ consentValidUntil: inDays(0) })).toBe(T.badgeToday));
  it("active, N = -1 -> 'wygasła'", () => expect(badge({ consentValidUntil: inDays(-1) })).toBe(T.badgeExpired));
  it("status expired, date in the future -> 'wygasła'", () =>
    expect(badge({ status: "expired", consentValidUntil: inDays(30) })).toBe(T.badgeExpired));
  it("status rejected, date in the future -> 'odrzucona' (§8)", () =>
    expect(badge({ status: "rejected" })).toBe(T.badgeRejected));
  it("status rejected, date passed -> still 'odrzucona'", () =>
    expect(badge({ status: "rejected", consentValidUntil: inDays(-5) })).toBe(T.badgeRejected));
  it("status rejected, N = 2 -> 'odrzucona', not 'wygasa za 2 dni'", () =>
    expect(badge({ status: "rejected", consentValidUntil: inDays(2) })).toBe(T.badgeRejected));
});

describe("§4.4/AC10 'Zgoda ważna do {dd.mm.yyyy}' in Warsaw", () => {
  it("a midday instant", () => {
    expect(consentValidUntilLine("2027-03-28T12:00:00+02:00")).toBe(
      fill(T.validUntil, { "dd.mm.yyyy": "28.03.2027" }),
    );
  });
  it("23:30 UTC on 31 Dec is 1 Jan in Warsaw (zone, not UTC)", () => {
    expect(consentValidUntilLine("2026-12-31T23:30:00Z")).toBe(
      fill(T.validUntil, { "dd.mm.yyyy": "01.01.2027" }),
    );
  });
  it("22:30 UTC on 30 Jun is 1 Jul in Warsaw (CEST)", () => {
    expect(consentValidUntilLine(new Date("2027-06-30T22:30:00Z"))).toBe(
      fill(T.validUntil, { "dd.mm.yyyy": "01.07.2027" }),
    );
  });
  it("the line's date agrees with N (consent days are read off the same Warsaw date)", () => {
    // N = 0 at the line's date -> 'wygasa dziś' on that same day
    const until = "2026-10-01T23:59:00+02:00";
    expect(consentValidUntilLine(until)).toBe(fill(T.validUntil, { "dd.mm.yyyy": "01.10.2026" }));
    expect(connectionBadge(only(health([conn({ consentValidUntil: until })]).banks))).toBe(T.badgeToday);
  });
  it("an unparsable instant is refused", () => {
    expect(() => consentValidUntilLine("never")).toThrow();
  });
});

describe("§4.4/AC10 'Jak odnowić zgodę' box at 14d or worse", () => {
  const shows = (over: Partial<ConnectionRecord>) => showsRenewalBox(only(health([conn(over)]).banks));
  it("title is the spec's", () => expect(RENEWAL_BOX_TITLE).toBe(T.renewalBox));
  it("N = 15 -> no box", () => expect(shows({ consentValidUntil: inDays(15) })).toBe(false));
  it("N = 14 -> box", () => expect(shows({ consentValidUntil: inDays(14) })).toBe(true));
  it("N = 3 -> box", () => expect(shows({ consentValidUntil: inDays(3) })).toBe(true));
  it("N = -1 -> box", () => expect(shows({ consentValidUntil: inDays(-1) })).toBe(true));
  it("rejected -> box", () => expect(shows({ status: "rejected" })).toBe(true));
  it("expired status -> box", () => expect(shows({ status: "expired" })).toBe(true));
});

describe("§4.4/AC12 backup card constants that are built", () => {
  it("'Brak kopii'", () => expect(NO_BACKUP_TEXT).toBe(T.noBackup));
  it("'Harmonogram: ręcznie' (S4)", () => expect(BACKUP_SCHEDULE_TEXT).toBe(T.backupSchedule));
});

// ---------------------------------------------------------------------------------------------
// §4.3 Więcej (AC13)
// ---------------------------------------------------------------------------------------------

describe("§4.3/AC13 Więcej lines", () => {
  it("BANKI row title", () => expect(CONNECTIONS_ROW_TITLE).toBe(T.connectionsRow));
  it("'Wszystko działa'", () => expect(ALL_WORKING_TEXT).toBe(T.allWorking));
  for (const n of [1, 2, 5, 12, 22]) {
    it(`nearest expiry, N = ${n}`, () => {
      expect(consentExpiryLine(BANK_B, n)).toBe(fill(T.nearestExpiry, { bank: BANK_B, N: String(n) }));
    });
  }
  it("nearest expiry, N = 0 -> '{bank}: zgoda wygasa dziś'", () => {
    expect(consentExpiryLine(BANK_B, 0)).toBe(`${BANK_B}: zgoda ${T.badgeToday}`);
  });
  it("a negative N reads 'zgoda wygasła', never a negative day count", () => {
    expect(consentExpiryLine(BANK_B, -1)).toBe(`${BANK_B}: zgoda wygasła`);
  });
  it("'Zalogowano jako {display_name}' with Polish letters", () => {
    expect(signedInAsLine("Łucja Żółć")).toBe(fill(T.signedInAs, { display_name: "Łucja Żółć" }));
  });
  it("'Wyloguj'", () => expect(SIGN_OUT_TEXT).toBe(T.signOut));
});

// ---------------------------------------------------------------------------------------------
// Plural forms through _shared/plural.ts: 1, 2, 5, 12, 22
// ---------------------------------------------------------------------------------------------

describe("plural forms of 'dni' and 'transakcji' at 1, 2, 5, 12, 22", () => {
  const expectDays: Record<number, string> = { 1: "1 dzień", 2: "2 dni", 5: "5 dni", 12: "12 dni", 22: "22 dni" };
  const expectTx: Record<number, string> = {
    1: "1 nowa transakcja",
    2: "2 nowe transakcje",
    5: "5 nowych transakcji",
    12: "12 nowych transakcji",
    22: "22 nowe transakcje",
  };
  for (const n of [1, 2, 5, 12, 22]) {
    it(`${n}: Więcej line, badge phrase, 14d banner text and Ostatnia`, () => {
      expect(consentExpiryLine("X", n)).toBe(`X: zgoda wygasa za ${expectDays[n]}`);
      expect(consentBannerText("X", "14d", n)).toBe(`Zgoda X wygasa za ${expectDays[n]}`);
      expect(
        lastRunLine({ startedAt: "2026-10-01T07:00:00+02:00", newBankRows: n, now: NOW }),
      ).toBe(`dziś 7:00 · ${expectTx[n]}`);
    });
  }
});

// ---------------------------------------------------------------------------------------------
// No clock
// ---------------------------------------------------------------------------------------------

describe("no clock: the same inputs give identical output whatever the machine's time", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  function everything() {
    const h = health([
      conn({ consentValidUntil: inDays(2), lastError: "http_429 /x" }),
      conn({ id: ID_B, institutionName: BANK_B, lastSuccessfulSyncAt: null, consentValidUntil: inDays(9) }),
    ]);
    return {
      banners: consentBanners(h, [{ bannerKey: `consent:${ID_B}`, level: "14d" }]),
      card: syncCardState(h),
      problems: syncCardProblems(h),
      badges: h.banks.map((b) => connectionBadge(b)),
      boxes: h.banks.map((b) => showsRenewalBox(b)),
      last: lastRunLine({ startedAt: "2026-09-30T20:00:00+02:00", newBankRows: 3, now: NOW }),
      until: consentValidUntilLine(inDays(9)),
      expiry: consentExpiryLine(BANK_A, 2),
      schedule: SYNC_SCHEDULE_TEXT,
    };
  }

  it("system clock in 2020, then in 2031, then real: identical results", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2020-01-15T03:00:00Z"));
    const a = everything();
    vi.setSystemTime(new Date("2031-07-04T21:45:00Z"));
    const b = everything();
    vi.useRealTimers();
    const c = everything();
    expect(b).toEqual(a);
    expect(c).toEqual(a);
    expect(a.last).toBe("wczoraj 20:00 · 3 nowe transakcje");
  });

  it("labels.ts never reads the clock itself", () => {
    const source = readFileSync(
      fileURLToPath(new URL("../../supabase/functions/_shared/health/labels.ts", import.meta.url)),
      "utf8",
    );
    expect(source).not.toMatch(/Date\.now\s*\(/);
    expect(source).not.toMatch(/new Date\(\s*\)/);
    expect(source).not.toMatch(/performance\.now/);
  });
});
