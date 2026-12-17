/**
 * #158 Iskra-3, spec .ai/specs/2026-10-25-iskra-sync.md (light tier: /cto's tests).
 *   - AC6a: Iskra is called „Iskra” wherever a bank or an account is named, and drawn in the `iskra` colour;
 *   - AC8: Połączenia's reader gives Iskra „historia od” = the resolved date of its oldest stored row, for
 *     Iskra only, absent before the first row.
 * Invented rows only, under a real member session; the database is put back as it was.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { bankRow, connect, dropUsers, realUser, seedBank, snapshotPublic, type RealUser } from "../support/real-household.ts";
import { accountColour, accountLabel, bankLabel, ISKRA_INSTITUTION } from "../../src/lib/transakcje/accounts.ts";
import { ACCOUNT_STRIP } from "../../src/components/account-strip.ts";

const state = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.client }));
import { loadConnectionsData } from "../../src/lib/health/data.ts";

describe("AC6a — label and colour", () => {
  it("names Iskra „Iskra” as a bank and as an account; leaves Lazur and Orbita as they were", () => {
    expect(ISKRA_INSTITUTION).toBe("Iskra Bank");
    expect(bankLabel("Iskra Bank")).toBe("Iskra");
    expect(accountLabel("Iskra Bank", "current")).toBe("Iskra");
    expect(bankLabel("Lazur")).toBe("Lazur");
    expect(accountLabel("Lazur", "card")).toBe("Lazur · karta");
    expect(accountLabel("Orbita", "current")).toBe("Orbita");
    expect(bankLabel("Invented Other Bank")).toBe("Invented Other Bank");
  });

  it("draws Iskra's current account in the iskra colour, with its own strip class; any other Iskra kind is unknown", () => {
    expect(accountColour("Iskra Bank", "current")).toBe("iskra");
    expect(ACCOUNT_STRIP.iskra).toBe("border-account-iskra");
    expect(accountColour("Iskra Bank", "card")).toBe("unknown");
    expect(accountColour("Invented Other Bank", "current")).toBe("unknown");
  });
});

const sql = connect();
let restore: () => Promise<void>;
let member: RealUser;
beforeAll(async () => {
  restore = await snapshotPublic(sql);
  member = await realUser(sql, { member: true, totp: true });
  state.client = member.client;
}, 60_000);
afterAll(async () => {
  try { if (restore) await restore(); }
  finally { if (member) await dropUsers(sql, [member.id]); await sql.end({ timeout: 5 }); }
});

describe("AC8 — „historia od” on Połączenia", () => {
  it("Iskra gets its oldest stored row's resolved date (a hold included) once it has rows; Lazur never does", async () => {
    // One Iskra connection: Połączenia shows only the newest connection per bank (`newestConnectionPerInstitution`).
    const iskra = await seedBank(sql, "Iskra Bank");
    const lazur = await seedBank(sql, "Lazur");
    await bankRow(sql, lazur, "Invented Lazur row", { date: "2025-11-01" });
    let data = await loadConnectionsData();
    expect(data.historySince.has(iskra.connectionId)).toBe(false);
    expect(data.historySince.has(lazur.connectionId)).toBe(false);

    await bankRow(sql, iskra, "Invented Iskra row", { date: "2026-03-05" });
    await bankRow(sql, iskra, "Invented Iskra older", { date: "2026-01-02" });
    await bankRow(sql, iskra, "Invented Iskra hold", { date: "2026-01-04", status: "HOLD" });
    data = await loadConnectionsData();
    expect(data.historySince.get(iskra.connectionId)).toBe("2026-01-02");
    expect(data.historySince.has(lazur.connectionId)).toBe(false);

    await bankRow(sql, iskra, "Invented Iskra expired hold", { date: "2026-01-01", status: "HOLD", holdState: "expired" });
    data = await loadConnectionsData();
    // Stored, not visible: the line says how far back the sync reached.
    expect(data.historySince.get(iskra.connectionId)).toBe("2026-01-01");
  });
});
