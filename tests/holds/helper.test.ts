/**
 * Job 5 step 2.1, AC12 (phase-2 form) and §6 "No view": the one member-read visibility rule is
 * `status = 'BOOK' or hold_state = 'pending'`.
 *
 * Rewritten by the step 2.1 verifier. The phase-1 version asserted the helper added
 * `eq("status", "BOOK")`; step 2.1 is the criterion changing, so that assertion is replaced. The
 * phase-1 file checked the call the helper made against a hand-written stub, which proves only that
 * the code does what it does. This one runs the helper against the local PostgREST server and
 * asserts which rows come back: a booked row and a pending hold do; a paired and an expired hold
 * never do (the phase-1 file's invisible states, kept).
 *
 * Invented values only. Rows are committed (PostgREST reads through its own connection) under one
 * random marker and deleted in `afterAll`.
 */
import { execFileSync } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql } from "postgres";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { API_URL, connect } from "../rls/support.ts";

const { visibleTransactions } = (await import(
  process.env.FINHUB_VISIBILITY_MODULE ?? "../../src/lib/transakcje/visibility.ts"
)) as { visibleTransactions: <Q extends object>(query: Q) => Q };

const marker = `invented-visibility-${crypto.randomUUID()}`;
let sql: Sql;
let client: SupabaseClient;
let connectionId = "";
const ids: Record<string, string> = {};

function secretKey(): string {
  const output = execFileSync("npx", ["supabase", "status", "-o", "env"], {
    encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
  });
  const found = /^SECRET_KEY="?([^"\n]+)"?$/m.exec(output)?.[1];
  if (!found) throw new Error("Local Supabase status omitted SECRET_KEY; start the stack. This test refuses to skip.");
  return found;
}

beforeAll(async () => {
  sql = await connect();
  // The service key bypasses RLS on purpose: what is under test is the filter the helper adds, and
  // only the filter decides which of these rows come back.
  client = createClient(API_URL, secretKey(), { auth: { persistSession: false } });
  const [connection] = await sql<{ id: string }[]>`insert into public.bank_connections
    (institution_name, eb_session_id, consent_valid_until, status)
    values ('Bank Wymyslony', ${marker}, '2030-01-01T00:00:00Z', 'active') returning id`;
  connectionId = connection!.id;
  const [account] = await sql<{ id: string }[]>`insert into public.accounts
    (connection_id, eb_account_uid, name, currency) values (${connectionId}, ${marker}, 'Konto testowe', 'PLN') returning id`;
  const [payload] = await sql<{ id: string }[]>`insert into public.raw_payloads
    (connection_id, endpoint, page_index, payload, http_status)
    values (${connectionId}, '/accounts/wymyslone/transactions', 0, ${sql.json({})}, 200) returning id`;
  // name: [status, hold_state to set after insert, direction]
  const rows = [
    ["bookDebit", "BOOK", null, "DBIT"],
    ["bookCredit", "BOOK", null, "CRDT"],
    ["pendingDebit", "HOLD", "pending", "DBIT"],
    ["pendingCredit", "HOLD", "pending", "CRDT"],
    ["pairedCredit", "HOLD", "paired", "CRDT"],
    ["expiredCredit", "HOLD", "expired", "CRDT"],
    ["expiredDebit", "HOLD", "expired", "DBIT"],
  ] as const;
  for (const [name, status, state, direction] of rows) {
    const [row] = await sql<{ id: string }[]>`insert into public.transactions
      (account_id, entry_reference, booking_date, transaction_date, transaction_date_resolved, status,
       amount_minor, currency, direction, raw_payload_id, merchant_display)
      values (${account!.id}, ${`${marker}-${name}`}, ${status === "BOOK" ? "2026-02-10" : null},
        '2026-02-10', '2026-02-10', ${status}, 4321, 'PLN', ${direction}, ${payload!.id}, ${marker}) returning id`;
    ids[name] = row!.id;
    if (state === "paired") {
      await sql`update public.transactions set hold_state = 'paired', paired_with = ${ids.bookCredit!} where id = ${row!.id}`;
    } else if (state === "expired") {
      await sql`update public.transactions set hold_state = 'expired' where id = ${row!.id}`;
    }
  }
  const states = await sql<{ entry_reference: string; hold_state: string | null }[]>`
    select entry_reference, hold_state from public.transactions where merchant_display = ${marker}`;
  // Guard on the fixture itself: the trigger must have left each state as intended.
  expect(Object.fromEntries(states.map((s) => [s.entry_reference.slice(marker.length + 1), s.hold_state]))).toEqual({
    bookDebit: null, bookCredit: null, pendingDebit: "pending", pendingCredit: "pending",
    pairedCredit: "paired", expiredCredit: "expired", expiredDebit: "expired",
  });
}, 60_000);

afterAll(async () => {
  if (!sql) return;
  try {
    await sql`delete from public.transactions where merchant_display = ${marker}`;
    if (connectionId) {
      await sql`delete from public.raw_payloads where connection_id = ${connectionId}`;
      await sql`delete from public.accounts where connection_id = ${connectionId}`;
      await sql`delete from public.bank_connections where id = ${connectionId}`;
    }
  } finally {
    await sql.end({ timeout: 5 });
  }
});

function namesOf(rows: { id: string }[] | null): string[] {
  const byId = new Map(Object.entries(ids).map(([name, id]) => [id, name]));
  return (rows ?? []).map((row) => byId.get(row.id) ?? `unknown ${row.id}`).sort();
}

describe("AC12, phase 2: the shared query helper, against PostgREST", () => {
  it("returns booked rows and pending holds, never a paired or an expired hold", async () => {
    const { data, error } = await visibleTransactions(client.from("transactions").select("id"))
      .eq("merchant_display", marker);
    expect(error).toBeNull();
    expect(namesOf(data)).toEqual(["bookCredit", "bookDebit", "pendingCredit", "pendingDebit"]);
  });

  it("returns the builder it was given, so a caller's chain continues", () => {
    const builder = client.from("transactions").select("id");
    expect(visibleTransactions(builder)).toBe(builder);
  });

  it("ANDs with a second .or() a caller adds: it narrows, never widens", async () => {
    // A second `or` that, OR-ed into the helper's, would let both expired holds and the paired one
    // in: every one of them is CRDT or has hold_state = 'expired'.
    const { data, error } = await visibleTransactions(client.from("transactions").select("id"))
      .or("direction.eq.CRDT,hold_state.eq.expired")
      .eq("merchant_display", marker);
    expect(error).toBeNull();
    expect(namesOf(data)).toEqual(["bookCredit", "pendingCredit"]);
  });

  it("ANDs with a second .or() added before it too", async () => {
    const query = client.from("transactions").select("id").or("direction.eq.CRDT,hold_state.eq.paired");
    const { data, error } = await visibleTransactions(query).eq("merchant_display", marker);
    expect(error).toBeNull();
    expect(namesOf(data)).toEqual(["bookCredit", "pendingCredit"]);
  });

  it("an id lookup of a paired or expired hold finds nothing; of a pending hold, finds it", async () => {
    for (const name of ["pairedCredit", "expiredCredit", "expiredDebit"]) {
      const { data, error } = await visibleTransactions(client.from("transactions").select("id"))
        .eq("id", ids[name]!).maybeSingle();
      expect(error, name).toBeNull();
      expect(data, name).toBeNull();
    }
    const { data } = await visibleTransactions(client.from("transactions").select("id"))
      .in("id", [ids.pendingDebit!, ids.pairedCredit!, ids.expiredDebit!]);
    expect(namesOf(data)).toEqual(["pendingDebit"]);
  });
});
