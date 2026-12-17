import { describe, expect, it } from "vitest";
import { evaluateHealth, newestConnectionPerInstitution, type ConnectionRecord } from "../../supabase/functions/_shared/health/freshness.ts";
import {
  backupAgeText, backupCard, backupLine, connectionsRowLine, consentExpiryLine,
  elapsedText, homeBanners, nextRunLine, orderedBanners, redBanners,
  scheduleDeadBannerText, staleBankBannerText,
} from "../../supabase/functions/_shared/health/labels.ts";

// Invented rows and instants; assertions below are literal forms from job 3 §4.1–4.4.
const now = new Date("2026-10-02T12:00:00+02:00");
const hour = 3_600_000;
const ago = (hours: number) => new Date(now.getTime() - hours * hour).toISOString();
const until = (days: number) => new Date(now.getTime() + days * 24 * hour).toISOString();
const row = (id: string, institutionName: string, patch: Partial<ConnectionRecord> = {}): ConnectionRecord => ({
  id, institutionName, createdAt: "2026-09-01T00:00:00Z", status: "active",
  consentValidUntil: until(100), lastSuccessfulSyncAt: ago(1), lastError: null, ...patch,
});
const health = (connections: ConnectionRecord[], runHours: number | null = 1) => evaluateHealth({
  connections, runs: runHours === null ? [] : [{ startedAt: ago(runHours) }], now,
});

describe("job 3 §4.1 and AC14: rejected renewal rows do not count", () => {
  it("keeps the newest non-rejected row regardless of input order, suppressing a newer rejected row's alarm and consent", () => {
    const active = row("active", "Bank Aria", { createdAt: "2026-01-01T00:00:00Z" });
    const rejected = row("rejected", "Bank Aria", { createdAt: "2026-10-01T00:00:00Z", status: "rejected", lastSuccessfulSyncAt: null, lastError: "http_500 /x" });
    for (const rows of [[active, rejected], [rejected, active]]) {
      const h = health(rows);
      expect(h.banks.map((b) => b.connectionId)).toEqual(["active"]);
      expect(h.alarm).toBe(false);
      expect(homeBanners(h, [])).toEqual([]);
      expect(connectionsRowLine(h)).toBe("Wszystko działa");
    }
  });
  it("when all rows are rejected, keeps the newest rejected row and its stale and expired signals", () => {
    const old = row("old", "Bank Aria", { status: "rejected", createdAt: "2026-01-01T00:00:00Z" });
    const latest = row("latest", "Bank Aria", { status: "rejected", createdAt: "2026-10-01T00:00:00Z", lastSuccessfulSyncAt: null });
    expect(newestConnectionPerInstitution([latest, old]).map((r) => r.id)).toEqual(["latest"]);
    const h = health([old, latest]);
    expect(h.banks.map((b) => [b.connectionId, b.consentLevel, b.stale])).toEqual([["latest", "expired", true]]);
    expect(orderedBanners(h, []).map((b) => b.kind)).toEqual(["stale", "consent"]);
  });
});

describe("job 3 §4.2: elapsed words and banner ordering", () => {
  it("floors hours and switches at exactly 48 hours to whole Polish days", () => {
    expect(elapsedText(13 * hour + 59 * 60_000)).toBe("13 h");
    expect(staleBankBannerText("Bank Aria", 47 * hour + 59 * 60_000)).toBe("Bank Aria: brak nowych danych od 47 h — liczby mogą być nieaktualne");
    expect(scheduleDeadBannerText(48 * hour)).toBe("Synchronizacja nie działa od 2 dni");
    expect(elapsedText(5 * 24 * hour + 23 * hour)).toBe("5 dni");
    expect(staleBankBannerText("Bank Aria", null)).toBe("Bank Aria: jeszcze nie zsynchronizowano");
  });
  it("puts a dead schedule first, then never-synced and oldest-synced banks, and caps Home at two", () => {
    const h = health([
      row("recent", "Bank Aria", { lastSuccessfulSyncAt: ago(14) }),
      row("never", "Bank Beta", { lastSuccessfulSyncAt: null }),
      row("old", "Bank Gamma", { lastSuccessfulSyncAt: ago(100) }),
    ], 20);
    expect(redBanners(h).map((b) => b.kind === "schedule" ? "schedule" : b.connectionId)).toEqual(["schedule", "never", "old", "recent"]);
    expect(homeBanners(h, []).map((b) => b.kind === "schedule" ? "schedule" : b.connectionId)).toEqual(["schedule", "never"]);
    expect(connectionsRowLine(h)).toBe("Synchronizacja nie działa od 20 h");
  });
  it("orders undismissed consents by expired, 3d, 14d and nearer date, after red banners", () => {
    const h = health([
      row("far", "Bank Aria", { consentValidUntil: until(14) }),
      row("near", "Bank Beta", { consentValidUntil: until(5) }),
      row("three", "Bank Gamma", { consentValidUntil: until(3) }),
      row("expired", "Bank Delta", { consentValidUntil: until(-1) }),
    ]);
    expect(orderedBanners(h, [{ bannerKey: "consent:expired", level: "expired" }]).map((b) => b.kind === "consent" ? b.connectionId : b.kind)).toEqual(["three", "near", "far"]);
    expect(orderedBanners(h, []).map((b) => b.kind === "consent" ? b.connectionId : b.kind)).toEqual(["expired", "three", "near", "far"]);
    expect(homeBanners(h, []).map((b) => b.kind === "consent" ? b.connectionId : b.kind)).toEqual(["expired", "three"]);
  });
});

describe("job 3 §4.3: BANKI and backup wording", () => {
  it("uses input-order failing bank before consent; an alarm's first red banner outranks both", () => {
    const failing = row("failing", "Bank Aria", { lastError: "http_400 /x" });
    const expiring = row("expiring", "Bank Beta", { consentValidUntil: until(2) });
    expect(connectionsRowLine(health([failing, expiring]))).toBe("Bank Aria: ostatnia próba nieudana");
    expect(connectionsRowLine(health([expiring, failing]))).toBe("Bank Aria: ostatnia próba nieudana");
    expect(connectionsRowLine(health([failing, expiring], null))).toBe("Synchronizacja jeszcze nie ruszyła");
  });
  it("renders the Połączenia badge phrase at every consent level, including passed dates and rejected", () => {
    expect(consentExpiryLine("Bank Aria", -2)).toBe("Bank Aria: zgoda wygasła");
    expect(connectionsRowLine(health([row("a", "Bank Aria", { consentValidUntil: until(9) })]))).toBe("Bank Aria: zgoda wygasa za 9 dni");
    expect(connectionsRowLine(health([row("a", "Bank Aria", { consentValidUntil: until(0) })]))).toBe("Bank Aria: zgoda wygasa dziś");
    expect(connectionsRowLine(health([row("a", "Bank Aria", { consentValidUntil: until(-1) })]))).toBe("Bank Aria: zgoda wygasła");
    expect(connectionsRowLine(health([row("a", "Bank Aria", { status: "rejected" })]))).toBe("Bank Aria: zgoda odrzucona");
  });
  it("chooses the most severe consent, then nearer date within a level", () => {
    const h = health([row("a", "Bank Aria", { consentValidUntil: until(12) }), row("b", "Bank Beta", { consentValidUntil: until(2) }), row("c", "Bank Gamma", { consentValidUntil: until(1) })]);
    expect(connectionsRowLine(h)).toBe("Bank Gamma: zgoda wygasa za 1 dzień");
  });
  it("counts backup ages by Warsaw calendar date, not elapsed 24-hour periods, and applies strict 8/15 thresholds", () => {
    const midnight = new Date("2026-10-02T00:10:00+02:00");
    const yesterday = "2026-10-01T23:59:00+02:00";
    expect(backupAgeText(yesterday, midnight)).toBe("wczoraj");
    expect(backupLine(yesterday, midnight)).toBe("Kopia zapasowa — ostatnia wczoraj");
    expect(backupLine(null, midnight)).toBe("Kopia zapasowa — brak kopii");
    expect(backupCard(null, midnight)).toEqual({ tone: "red", text: "Brak kopii" });
    for (const [days, tone] of [[0, "green"], [1, "green"], [8, "green"], [9, "amber"], [15, "amber"], [16, "red"]] as const) {
      const backupAt = until(-days);
      expect(backupCard(backupAt, now).tone).toBe(tone);
      if (days === 0) expect(backupAgeText(backupAt, now)).toBe("dziś");
      if (days === 1) expect(backupAgeText(backupAt, now)).toBe("wczoraj");
      if (days > 1) expect(backupAgeText(backupAt, now)).toBe(`${days} dni temu`);
    }
  });
});

describe("job 3 §4.4: Następna in Warsaw", () => {
  it("uses today's remaining slot and tomorrow's first slot without a leading zero", () => {
    expect(nextRunLine(new Date("2026-10-02T12:59:00+02:00"))).toBe("dziś 13:00");
    expect(nextRunLine(new Date("2026-10-02T20:01:00+02:00"))).toBe("jutro 7:00");
  });
  it("uses the Warsaw slot across the spring clock change", () => {
    expect(nextRunLine(new Date("2027-03-27T21:00:00+01:00"))).toBe("jutro 7:00");
  });
});
