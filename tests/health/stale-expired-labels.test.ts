/**
 * Job 3 step 1.1a, read through step 1.3a's labels: how Home's consent banner, the sync card and
 * its list of failing or stale banks read for an expired or rejected connection, now that §4.1 (as
 * amended by the owner, 2026-10-01) makes such a connection stale.
 *
 * The spec's words this file checks:
 *   - §4.1: "An expired or rejected connection therefore goes stale too: its data has stopped, and
 *     the consent banner alone can be dismissed."
 *   - §8: "A consent expired, last success > 13 h ago | Stale, whatever last_error holds | Red stale
 *     banner (no ×), consent banner, red on Połączenia".
 *   - §4.4 sync card: "Synchronizacja nie działa" (red, alarm); "Ostatnia próba nieudana" (amber,
 *     some bank failing, none stale); "when amber or red, each failing or stale bank with its error
 *     class". AC11.
 *   - §4.2: consent banners "Each has 'Odnów' (opens Połączenia) and ×"; the stale-bank banner "has
 *     no ×". Dismissal is per level.
 * The stale-bank banner itself has no builder yet beyond "jeszcze nie zsynchronizowano" ({H}'s
 * rounding is open, labels.ts header), so "no ×" is checked as: the stale flag that raises it is
 * untouched by any consent dismissal.
 *
 * Every string is checked against the spec file verbatim. All ids, names and instants are invented.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { evaluateHealth, type ConnectionRecord } from "../../supabase/functions/_shared/health/freshness.ts";
import {
  bankNeverSyncedText,
  connectionBadge,
  consentBanners,
  showsRenewalBox,
  syncCardProblems,
  syncCardState,
} from "../../supabase/functions/_shared/health/labels.ts";

const SPEC = readFileSync(
  fileURLToPath(new URL("../../.ai/specs/2026-09-29-job3-trust-the-data.md", import.meta.url)),
  "utf8",
);

const T = {
  red: "Synchronizacja nie działa",
  amber: "Ostatnia próba nieudana",
  green: "Synchronizacja działa",
  consentExpired: "Zgoda {bank} wygasła — dane z tego banku nie spływają",
  neverSynced: "{bank}: jeszcze nie zsynchronizowano",
  badgeExpired: "wygasła",
  badgeRejected: "odrzucona",
  noSync: "brak udanej synchronizacji",
  rateLimit: "limit zapytań banku",
  unknown: "nieznany błąd",
} as const;

const H = 60 * 60 * 1000;
const NOW = new Date("2026-10-01T12:00:00+02:00");
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();
const inDays = (n: number) => new Date(NOW.getTime() + n * 24 * H).toISOString();
const BANK = "Bank Gamma";
const OTHER = "Bank Delta";
const ID = "0c000000-0000-4000-8000-00000000000c";
const ID_OTHER = "0d000000-0000-4000-8000-00000000000d";
const freshRuns = [{ startedAt: ago(1 * H) }];

function conn(over: Partial<ConnectionRecord> = {}): ConnectionRecord {
  return {
    id: ID,
    institutionName: BANK,
    createdAt: "2026-08-01T10:00:00Z",
    status: "active",
    consentValidUntil: inDays(120),
    lastSuccessfulSyncAt: ago(1 * H),
    lastError: null,
    ...over,
  };
}

describe("the strings used here are the spec's verbatim", () => {
  for (const [name, text] of Object.entries(T)) {
    it(`${name}`, () => expect(SPEC.includes(text)).toBe(true));
  }
});

describe("§8 'consent expired, last success > 13 h ago' through the labels", () => {
  const variants: Array<[string, Partial<ConnectionRecord>, string, string]> = [
    ["expired, no last_error", { status: "expired", consentValidUntil: inDays(-3) }, T.noSync, T.badgeExpired],
    ["expired, last_error http_429", { status: "expired", consentValidUntil: inDays(-3), lastError: "http_429 /accounts/x/transactions" }, T.rateLimit, T.badgeExpired],
    ["expired, last_error http_401", { status: "expired", consentValidUntil: inDays(-3), lastError: "http_401 /accounts" }, T.unknown, T.badgeExpired],
    ["expired status, consent date still ahead", { status: "expired" }, T.noSync, T.badgeExpired],
    ["active row whose consent date passed (sync not yet marked it)", { consentValidUntil: inDays(-1) }, T.noSync, T.badgeExpired],
    ["rejected, no last_error", { status: "rejected" }, T.noSync, T.badgeRejected],
    ["rejected, last_error http_401", { status: "rejected", lastError: "http_401 /accounts" }, T.unknown, T.badgeRejected],
  ];

  for (const [name, over, errorClass, badge] of variants) {
    it(`${name}: red card listing the bank as stale with '${errorClass}', consent banner, badge '${badge}'`, () => {
      const h = evaluateHealth({
        connections: [conn({ ...over, lastSuccessfulSyncAt: ago(14 * H) })],
        runs: freshRuns,
        now: NOW,
      });
      // Red on Połączenia.
      expect(syncCardState(h)).toEqual({ tone: "red", text: T.red });
      expect(syncCardProblems(h)).toEqual([{ connectionId: ID, institutionName: BANK, stale: true, errorClass }]);
      // Consent banner, at level 'expired', with its text.
      const banners = consentBanners(h, []);
      expect(banners.map((b) => [b.level, b.text])).toEqual([[
        "expired",
        T.consentExpired.replace("{bank}", BANK),
      ]]);
      // The card.
      const bank = h.banks[0]!;
      expect(connectionBadge(bank)).toBe(badge);
      expect(showsRenewalBox(bank)).toBe(true);
    });
  }

  it("dismissing the consent banner removes only the consent banner: the bank stays stale, the alarm stays", () => {
    const h = evaluateHealth({
      connections: [conn({ status: "expired", consentValidUntil: inDays(-3), lastSuccessfulSyncAt: ago(14 * H) })],
      runs: freshRuns,
      now: NOW,
    });
    expect(consentBanners(h, [{ bannerKey: `consent:${ID}`, level: "expired" }])).toEqual([]);
    expect(h.anyStale).toBe(true);
    expect(h.alarm).toBe(true);
    expect(syncCardState(h).tone).toBe("red");
  });

  it("a never-synced rejected connection: stale with the 'jeszcze nie zsynchronizowano' wording available", () => {
    const h = evaluateHealth({
      connections: [conn({ status: "rejected", lastSuccessfulSyncAt: null })],
      runs: freshRuns,
      now: NOW,
    });
    expect(h.banks[0]!).toMatchObject({ stale: true, ageMs: null, errorClass: T.noSync });
    expect(bankNeverSyncedText(BANK)).toBe(T.neverSynced.replace("{bank}", BANK));
    expect(syncCardState(h).tone).toBe("red");
  });
});

describe("an expired connection that is not yet 13 h without data", () => {
  it("fresh sync, no error -> not stale: green card, but its consent banner still shows", () => {
    const h = evaluateHealth({
      connections: [conn({ status: "expired", lastSuccessfulSyncAt: ago(2 * H) })],
      runs: freshRuns,
      now: NOW,
    });
    expect(syncCardState(h)).toEqual({ tone: "green", text: T.green });
    expect(syncCardProblems(h)).toEqual([]);
    expect(consentBanners(h, []).map((b) => b.level)).toEqual(["expired"]);
  });

  it("exactly 13 h, with an error -> failing: amber, not red (AC4), listed as not stale", () => {
    const h = evaluateHealth({
      connections: [conn({ status: "expired", lastSuccessfulSyncAt: ago(13 * H), lastError: "http_429 /accounts" })],
      runs: freshRuns,
      now: NOW,
    });
    expect(syncCardState(h)).toEqual({ tone: "amber", text: T.amber });
    expect(syncCardProblems(h)).toEqual([{ connectionId: ID, institutionName: BANK, stale: false, errorClass: T.rateLimit }]);
  });

  it("one ms later the same connection turns the card red and is listed as stale", () => {
    const h = evaluateHealth({
      connections: [conn({ status: "expired", lastSuccessfulSyncAt: ago(13 * H), lastError: "http_429 /accounts" })],
      runs: freshRuns,
      now: new Date(NOW.getTime() + 1),
    });
    expect(syncCardState(h).tone).toBe("red");
    expect(syncCardProblems(h)).toEqual([{ connectionId: ID, institutionName: BANK, stale: true, errorClass: T.rateLimit }]);
  });
});

describe("AC14 through the labels: an older expired row behind a newer fresh one still raises nothing", () => {
  it("even though that older row would be stale on its own", () => {
    const older = conn({ id: ID_OTHER, createdAt: "2026-01-01T10:00:00Z", status: "expired", lastSuccessfulSyncAt: ago(500 * H) });
    const newer = conn({ createdAt: "2026-09-01T10:00:00Z" });
    const h = evaluateHealth({ connections: [older, newer], runs: freshRuns, now: NOW });
    expect(syncCardState(h).tone).toBe("green");
    expect(syncCardProblems(h)).toEqual([]);
    expect(consentBanners(h, [])).toEqual([]);
  });

  it("two institutions: an expired stale one is listed, the fresh active one is not", () => {
    const h = evaluateHealth({
      connections: [
        conn({ status: "expired", lastSuccessfulSyncAt: ago(20 * H) }),
        conn({ id: ID_OTHER, institutionName: OTHER }),
      ],
      runs: freshRuns,
      now: NOW,
    });
    expect(syncCardState(h).tone).toBe("red");
    expect(syncCardProblems(h).map((p) => p.institutionName)).toEqual([BANK]);
  });
});
