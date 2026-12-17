/**
 * Sosna spec AC5/AC12 and AC33 at the server (#102: moved from the e2e sosna-84 and sosna-86 specs).
 *   - Połączenia's upload Server Action, called as the browser calls it: a member's valid file is added
 *     (the control); a file over 1 MB is refused by the server itself, whatever the browser did; a member
 *     at aal1, a signed-in non-member and a caller with no session add nothing.
 *   - The pairing picker offers every matching row, past one PostgREST page (1000).
 * Under real sessions; invented data only; the database is put back as it was.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  anonClient, connect, dropUsers, realUser, seedBank, snapshotPublic, type RealUser,
} from "../support/real-household.ts";

const state = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.client }));
vi.mock("next/cache", () => ({ refresh: () => {}, revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({ redirect: (path: string) => { throw new Error(`redirect:${path}`); } }));
import { uploadSosnaFile } from "../../src/app/(app)/wiecej/polaczenia/actions.ts";
import { loadPicker } from "../../src/lib/pairs/picker.ts";

const OWN = "33333333333333333333333333";
const sql = connect();
let restore: () => Promise<void>;
let member: RealUser, outsider: RealUser;
let accountId: string;
beforeAll(async () => {
  restore = await snapshotPublic(sql);
  member = await realUser(sql, { member: true, totp: true });
  outsider = await realUser(sql, { member: false, totp: true });
  accountId = (await sql<{ id: string }[]>`insert into public.accounts (name, display_name, kind, currency, own_number)
    values ('Invented Sosna', 'Invented Sosna', 'savings', 'PLN', ${`PL${OWN}`}) returning id`)[0]!.id;
}, 60_000);
afterAll(async () => {
  try { if (restore) await restore(); }
  finally { await dropUsers(sql, [member, outsider].filter(Boolean).map((u) => u.id)); await sql.end({ timeout: 5 }); }
});

function xml(id: string): string {
  const fields: Record<string, string> = {
    id, data_waluty: "2026-03-08", data_ksiegowa: "2026-03-08", rodzaj: "Przelew wymyslony",
    rachunek_o: "55555555555555555555555555", rachunek_n: OWN, kwota: "85.40", saldo_po_operacji: "1250.00",
    strona: "WN", waluta: "PLN", nazwa1: "Wymyslony sklep", tresc1: "Tytul wymyslony",
  };
  return `<?xml version="1.0" encoding="ISO-8859-2"?><operacje><operacja num="1">${
    Object.entries(fields).map(([k, v]) => `<${k}>${v}</${k}>`).join("")}</operacja></operacje>`;
}
function form(content: string): FormData {
  const data = new FormData();
  data.set("file", new File([content], "invented.xml", { type: "text/xml" }));
  return data;
}
const counts = async () => (await sql<{ uploads: number; rows: number }[]>`select
  (select count(*)::int from public.account_uploads where account_id = ${accountId}) as uploads,
  (select count(*)::int from public.transactions where account_id = ${accountId}) as rows`)[0]!;
async function clear() {
  await sql`delete from public.transactions where account_id = ${accountId}`;
  await sql`delete from public.account_uploads where account_id = ${accountId}`;
}
const as = (client: SupabaseClient) => { state.client = client; };

describe("AC5/AC12 — the upload Server Action", () => {
  it("adds a member's valid file (the control)", async () => {
    as(member.client);
    expect(await uploadSosnaFile(form(xml(`invented-${crypto.randomUUID()}`)))).toMatchObject({ kind: "added", rowsAdded: 1 });
    expect(await counts()).toEqual({ uploads: 1, rows: 1 });
    await clear();
  });

  it("refuses a file over 1 MB on the server, adding nothing, though the browser never sent it", async () => {
    as(member.client);
    const padded = xml(`invented-${crypto.randomUUID()}`).replace("</operacje>", `${" ".repeat(1_048_577)}</operacje>`);
    expect(new TextEncoder().encode(padded).length).toBeGreaterThan(1_048_576);
    expect(await uploadSosnaFile(form(padded))).toEqual({ kind: "not-sosna" });
    expect(await counts()).toEqual({ uploads: 0, rows: 0 });
  });

  it("a member at aal1, a signed-in non-member and a caller with no session are sent away and add nothing", async () => {
    const file = () => form(xml(`invented-${crypto.randomUUID()}`));
    const aal1 = anonClient();
    expect((await aal1.auth.signInWithPassword({ email: member.email, password: member.password })).error).toBeNull();
    for (const [who, client, target] of [
      ["member at aal1", aal1, "redirect:/login/kod"],
      ["non-member", outsider.client, "redirect:/brak-dostepu/wyloguj"],
      ["no session", anonClient(), "redirect:/login"],
    ] as const) {
      as(client);
      await expect(uploadSosnaFile(file()), who).rejects.toThrow(target);
      expect(await counts(), who).toEqual({ uploads: 0, rows: 0 });
    }
  });
});

describe("AC33 — the picker does not cut its candidates at one PostgREST page", () => {
  it("offers all 1001 matching inflows of a Sosna outflow", async () => {
    as(member.client);
    await sql`update public.pairing_settings set window_days = 4`;
    const bank = await seedBank(sql, "Invented Picker Bank");
    const [upload] = await sql<{ id: string }[]>`insert into public.account_uploads
      (account_id, uploaded_by, rows_added, rows_present, newest_booking_date, oldest_resolved_date, balance_minor, balance_as_of, file)
      values (${accountId}, ${member.id}, 0, 0, '2026-06-16', '2026-06-10', 800000, '2026-06-16', ${Buffer.from("invented", "utf8")}) returning id`;
    const [target] = await sql<{ id: string }[]>`insert into public.transactions
      (origin, upload_id, account_id, entry_reference, booking_date, transaction_date_resolved, status, amount_minor, currency, direction, merchant_display)
      values ('upload', ${upload!.id}, ${accountId}, ${crypto.randomUUID()}, '2026-06-12', '2026-06-12', 'BOOK', 9999, 'PLN', 'DBIT', 'Invented crowded target')
      returning id`;
    await sql`insert into public.transactions
      (account_id, entry_reference, booking_date, transaction_date_resolved, status, amount_minor, currency, direction, raw_payload_id, merchant_display)
      select ${bank.accountId}, 'invented-crowded-' || n::text, '2026-06-12', '2026-06-12', 'BOOK', 9999, 'PLN', 'CRDT',
        ${bank.rawPayloadId}, 'Invented candidate ' || n::text
      from generate_series(1, 1001) as n`;
    const picker = await loadPicker(target!.id);
    expect(picker?.candidates).toHaveLength(1001);
    expect(new Set(picker!.candidates.map((row) => row.id)).size).toBe(1001);
  });
});
