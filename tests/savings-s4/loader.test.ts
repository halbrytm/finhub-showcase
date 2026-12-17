/** #163 §7: real member-session loader, invented fixtures. Snapshot restored, invented user deleted. */
import { afterAll, beforeAll, expect, it } from "vitest";
import type { Sql } from "postgres";
import { createClient } from "@supabase/supabase-js";
import { API_URL, connect, dropUsers, localKeys, realUser, snapshotPublic, type RealUser } from "../support/real-household.ts";
import { readSavingsInput } from "../../src/lib/savings/data.ts";
import { buildSavings } from "../../supabase/functions/_shared/savings/series.ts";

let sql: Sql;
let member: RealUser;
let restore: () => Promise<void>;
const noUpload = crypto.randomUUID(), uploaded = crypto.randomUUID(), upload = crypto.randomUUID(), manual = crypto.randomUUID();
beforeAll(async () => {
  sql = connect();
  restore = await snapshotPublic(sql);
  member = await realUser(sql, { member: true, totp: true });
  await sql.begin(async tx => {
    await tx`set local session_replication_role = replica`;
    await tx`insert into public.manual_items (id, name, item_group) values (${manual}, 'Invented S4 manual', 'oszczednosci')`;
    await tx`insert into public.manual_balances (item_id, as_of, amount_minor, entered_by)
      values (${manual}, '2023-10-01', 1000, ${member.id})`;
    await tx`insert into public.accounts (id, name, display_name, currency, kind, own_number) values
      (${noUpload}, 'Invented no-upload S4', 'Invented no-upload S4', 'PLN', 'savings', 'PL30303030303030303030303030'),
      (${uploaded}, 'Invented uploaded S4', 'Invented uploaded S4', 'PLN', 'savings', 'PL40404040404040404040404040')`;
    await tx`insert into public.account_uploads (id, account_id, uploaded_by, rows_added, rows_present,
      newest_booking_date, oldest_resolved_date, balance_minor, balance_as_of, file)
      values (${upload}, ${uploaded}, ${member.id}, 0, 0, '2026-10-25', '2026-10-25', 1000, '2026-10-25', '\\x01'::bytea)`;
    // Deliberately inconsistent fixture: an old row on an account with no upload of its own.
    // It cannot be a position; linking another account's upload leaves all shape/FK checks intact.
    await tx`insert into public.transactions (account_id, entry_reference, booking_date, transaction_date_resolved,
      status, amount_minor, currency, direction, origin, upload_id)
      values (${noUpload}, ${crypto.randomUUID()}, '1990-01-01', '1990-01-01', 'BOOK', 100, 'PLN', 'CRDT', 'upload', ${upload})`;
  });
}, 60000);
afterAll(async () => {
  await restore();
  await dropUsers(sql, [member.id]);
  await sql.end({ timeout: 5 });
}, 60000);

it("S4 §7: the real loader does not extend history for an account with no upload", async () => {
  const client = createClient(API_URL, localKeys().publishable, { auth: { persistSession: false, autoRefreshToken: false }, global: { headers: { Authorization: `Bearer ${member.aal2!}` } } });
  const input = await readSavingsInput(client, "2026-10-25");
  expect(input.months[0]).toBe("2023-10");
  expect(input.months).toHaveLength(37);
  expect(input.statementAccounts.find(a => a.id === noUpload)!.earlierRows).toHaveLength(1);
  expect(buildSavings(input).positions.map(s => s.position.id)).not.toContain(noUpload);
});
