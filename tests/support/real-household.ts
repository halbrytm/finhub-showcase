/**
 * Real sessions against the local stack for Vitest (#102): invented users signed in through the local
 * GoTrue (password, then TOTP), a supabase-js client per user that src/lib's server code can be handed
 * in place of `@/lib/supabase/server`'s, and a snapshot of every household table so a file that commits
 * rows leaves the database exactly as it found it. Only the local stack; no credential is ever logged.
 */
import { execFileSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import postgres, { type Sql } from "postgres";

export const DB_URL = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
export const API_URL = "http://127.0.0.1:54321";

export function connect(): Sql {
  return postgres(DB_URL, { prepare: false, max: 2, onnotice: () => {} });
}

let keys: { publishable: string; secret: string; anon: string; jwtSecret: string } | null = null;
export function localKeys() {
  if (keys) return keys;
  const output = execFileSync("npx", ["supabase", "status", "-o", "env"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  const read = (name: string) => {
    const value = new RegExp(`^${name}="?([^"\\n]+)"?$`, "m").exec(output)?.[1];
    if (!value) throw new Error(`Local key missing: ${name}`);
    return value;
  };
  keys = { publishable: read("PUBLISHABLE_KEY"), secret: read("SECRET_KEY"), anon: read("ANON_KEY"), jwtSecret: read("JWT_SECRET") };
  return keys;
}

/** RFC 6238, SHA-1, six digits; `offset` in 30-second steps. */
export function totp(secret: string, offset = 0): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const bytes: number[] = [];
  let bits = 0;
  let value = 0;
  for (const char of secret.replace(/=+$/, "").toUpperCase()) {
    value = (value << 5) | alphabet.indexOf(char);
    bits += 5;
    if (bits >= 8) { bits -= 8; bytes.push((value >>> bits) & 255); }
  }
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000) + offset));
  const digest = createHmac("sha1", Buffer.from(bytes)).update(counter).digest();
  const at = digest.at(-1)! & 15;
  return ((digest.readUInt32BE(at) & 0x7fffffff) % 1_000_000).toString().padStart(6, "0");
}

export function anonClient(): SupabaseClient {
  return createClient(API_URL, localKeys().publishable, { auth: { persistSession: false } });
}

export interface RealUser {
  id: string;
  email: string;
  password: string;
  /** The TOTP secret, when the user has a verified factor. */
  secret: string | null;
  factorId: string | null;
  /** Signed in: at aal2 when the user has a factor, else at aal1. */
  client: SupabaseClient;
  aal1: string;
  aal2: string | null;
}

/** An invented user: optionally a household member, optionally with a verified TOTP factor. */
export async function realUser(sql: Sql, options: { member: boolean; totp: boolean }): Promise<RealUser> {
  const admin = createClient(API_URL, localKeys().secret, { auth: { persistSession: false } });
  const email = `invented-${crypto.randomUUID().slice(0, 12)}@example.invalid`;
  const password = `Invented-${crypto.randomUUID()}`;
  const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (created.error || !created.data.user) throw new Error("Local invented-user creation failed");
  const id = created.data.user.id;
  if (options.member) await sql`insert into public.household_members (user_id) values (${id})`;
  const client = anonClient();
  const signed = await client.auth.signInWithPassword({ email, password });
  if (signed.error || !signed.data.session) throw new Error("Local invented-user sign-in failed");
  const aal1 = signed.data.session.access_token;
  if (!options.totp) return { id, email, password, secret: null, factorId: null, client, aal1, aal2: null };
  const enrolled = await client.auth.mfa.enroll({ factorType: "totp", issuer: "FinHub test" });
  if (enrolled.error || !enrolled.data) throw new Error("Local invented-user enrolment failed");
  const verified = await client.auth.mfa.challengeAndVerify({ factorId: enrolled.data.id, code: totp(enrolled.data.totp.secret) });
  if (verified.error || !verified.data) throw new Error("Local invented-user TOTP failed");
  return { id, email, password, secret: enrolled.data.totp.secret, factorId: enrolled.data.id, client, aal1, aal2: verified.data.access_token };
}

/** Removes invented users and their memberships (their sessions and factors go with them). */
export async function dropUsers(sql: Sql, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  await sql`delete from public.household_members where user_id in ${sql(ids)}`;
  await sql`delete from auth.users where id in ${sql(ids)}`;
}

/**
 * Copies every public table but `household_members` aside; the returned function puts them back
 * exactly (truncate, copy back, with triggers and foreign keys off for the copy). The copy is held
 * here as JSON, not in a schema: creating or dropping a table is DDL, which makes PostgREST reload its
 * schema cache under whatever runs next.
 */
export async function snapshotPublic(sql: Sql): Promise<() => Promise<void>> {
  const tables = (await sql<{ tablename: string }[]>`select tablename from pg_tables
    where schemaname = 'public' and tablename <> 'household_members' order by tablename`).map((row) => row.tablename);
  const copies = new Map<string, string>();
  for (const table of tables) {
    const [row] = await sql.unsafe<{ rows: string }[]>(`select coalesce(json_agg(t), '[]')::text as rows from public."${table}" as t`);
    copies.set(table, row!.rows);
  }
  return async () => {
    const columns = await sql<{ table_name: string; column_name: string }[]>`
      select table_name, column_name from information_schema.columns
      where table_schema = 'public' and is_generated = 'NEVER' and table_name in ${sql(tables)}
      order by table_name, ordinal_position`;
    const writable = new Map<string, string[]>();
    for (const { table_name, column_name } of columns) writable.set(table_name, [...(writable.get(table_name) ?? []), `"${column_name}"`]);
    await sql.begin(async (tx) => {
      await tx`set local session_replication_role = replica`;
      await tx.unsafe(`truncate ${tables.map((table) => `public."${table}"`).join(", ")}`);
      for (const table of tables) {
        const list = writable.get(table)!.join(", ");
        await tx.unsafe(`insert into public."${table}" (${list}) overriding system value
          select ${list} from json_populate_recordset(null::public."${table}", $1::text::json)`, [copies.get(table)!]);
      }
    });
    // A truncate resets the planner's statistics, and with them the order some unordered reads return
    // rows in: tests/sync/balances.test.ts and sync-isolation.test.ts, which run after these files, fail
    // on that order (measured 2026-10-14, #102). Fresh statistics make the next file see what it would
    // have seen without this one.
    for (const table of tables) await sql.unsafe(`analyze public."${table}"`);
  };
}

export interface Bank { connectionId: string; accountId: string; rawPayloadId: string }

/** One invented bank: a connection, its account and one raw payload rows can point at. */
export async function seedBank(sql: Sql, name = "Invented Bank"): Promise<Bank> {
  const [connection] = await sql<{ id: string }[]>`insert into public.bank_connections
    (institution_name, eb_session_id, consent_valid_until, status)
    values (${name}, ${`invented-${crypto.randomUUID()}`}, '2030-01-01T00:00:00Z', 'active') returning id`;
  const [account] = await sql<{ id: string }[]>`insert into public.accounts (connection_id, eb_account_uid, name, currency)
    values (${connection!.id}, ${`invented-${crypto.randomUUID()}`}, ${name}, 'PLN') returning id`;
  const [payload] = await sql<{ id: string }[]>`insert into public.raw_payloads (connection_id, endpoint, page_index, payload, http_status)
    values (${connection!.id}, 'invented', 0, ${sql.json({ invented: true })}, 200) returning id`;
  return { connectionId: connection!.id, accountId: account!.id, rawPayloadId: payload!.id };
}

export interface RowOptions {
  date?: string; amount?: number; direction?: "DBIT" | "CRDT"; categoryId?: string | null;
  categorySource?: string | null; status?: "BOOK" | "HOLD"; holdState?: "paired" | "expired";
  merchantKey?: string | null; merchantSource?: "description" | "counterparty" | null; description?: string | null;
  insertedAt?: Date; accountId?: string; excluded?: boolean;
}

/** A bank row on `bank`'s account; a hold is moved to `holdState` the way the sync moves it.
 * `inserted_at` defaults to the database's clock, not the host's: "new to a member" compares it with a
 * baseline the database stamped (`open_app`, `clock_timestamp()`), and a host clock ahead of the
 * database's by a few tens of ms made a row inserted before the opening "new" (#114 AC1/AC4 returned an
 * extra new id, 2026-10-31; reproduced with the host 2 s ahead). */
export async function bankRow(sql: Sql, bank: Bank, label: string, options: RowOptions = {}): Promise<string> {
  const date = options.date ?? "2026-03-12";
  const status = options.status ?? "BOOK";
  const categoryId = options.categoryId ?? null;
  const [row] = await sql<{ id: string }[]>`insert into public.transactions
    (account_id, entry_reference, booking_date, transaction_date, transaction_date_resolved, status, amount_minor, currency,
     direction, raw_payload_id, merchant_display, merchant_key, merchant_source, description_raw, category_id, category_source,
     excluded_from_totals, inserted_at)
    values (${options.accountId ?? bank.accountId}, ${`invented-${crypto.randomUUID()}`}, ${status === "BOOK" ? date : null}, ${date},
      ${date}, ${status}, ${options.amount ?? 1234}, 'PLN', ${options.direction ?? "DBIT"}, ${bank.rawPayloadId}, ${label},
      ${options.merchantKey ?? null}, ${options.merchantSource ?? null}, ${options.description ?? null}, ${categoryId},
      ${categoryId === null ? null : options.categorySource ?? "manual"}, ${options.excluded ?? false},
      ${options.insertedAt ?? sql`clock_timestamp()`}) returning id`;
  if (status === "HOLD" && options.holdState) {
    let partner: string | null = null;
    if (options.holdState === "paired") partner = await bankRow(sql, bank, `${label} partner`, { date: "2026-08-05" });
    await sql`update public.transactions set hold_state = ${options.holdState}, paired_with = ${partner} where id = ${row!.id}`;
  }
  return row!.id;
}

export async function category(sql: Sql, name: string, options: { group?: string; own?: boolean } = {}): Promise<string> {
  const [row] = await sql<{ id: string }[]>`insert into public.categories (name, color_group, is_own_transfer)
    values (${name}, ${options.group ?? "neutral"}, ${options.own ?? false}) returning id`;
  return row!.id;
}
