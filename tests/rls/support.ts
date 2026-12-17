/**
 * Plumbing for the step 1.1 access tests (AC1, AC2, AC5, AC27, AC39).
 *
 * Every test runs inside a transaction that is always rolled back, including
 * the fixtures it creates, so the suite leaves the database exactly as it
 * found it and no `db:reset` is needed afterwards. Expected refusals run
 * inside a savepoint so that one refused statement does not poison the rest
 * of the transaction.
 *
 * All fixture values are invented. No real account, merchant or amount from
 * the owner's data ever appears here.
 *
 * The endpoints below are the standard local Supabase defaults printed by
 * `supabase status`; they are not secrets.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import postgres from "postgres";
import type { Row, Sql, TransactionSql } from "postgres";

export const DB_URL = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
export const API_URL = "http://127.0.0.1:54321";

/** The checked-in configuration of the local stack. */
export const CONFIG_PATH = fileURLToPath(new URL("../../supabase/config.toml", import.meta.url));

const STACK_IS_DOWN =
  `Cannot reach the local Supabase stack at ${DB_URL}. ` +
  "Start it with `npm run db:start`, apply the schema with `npm run db:reset`, " +
  "then run `npm test -- rls` again. This test refuses to skip: an access-control " +
  "test that quietly does not run is an access-control test that stopped protecting.";

/** The three roles Supabase exposes to callers of the application. */
export const APP_ROLES = ["anon", "authenticated", "service_role"] as const;
export type AppRole = (typeof APP_ROLES)[number];

/** The eight household tables of spec §6. `merchant_categories` is one of them. */
export const HOUSEHOLD_TABLES = [
  "bank_connections",
  "accounts",
  "balances",
  "raw_payloads",
  "transactions",
  "categories",
  "merchant_categories",
  "sync_runs",
] as const;
export type HouseholdTable = (typeof HOUSEHOLD_TABLES)[number];

/**
 * Connects as the database owner. Used only to build fixtures and to switch
 * into an application role; never to assert a privilege.
 */
export async function connect(): Promise<Sql> {
  const sql = postgres(DB_URL, {
    max: 4,
    // No prepared statements: the same connection runs as several different
    // roles, and a cached plan is one fewer thing to reason about.
    prepare: false,
    connect_timeout: 5,
    idle_timeout: 5,
    onnotice: () => {},
  });
  try {
    await sql`select 1`;
  } catch (cause) {
    await sql.end({ timeout: 1 }).catch(() => {});
    throw new Error(`${STACK_IS_DOWN}\nUnderlying error: ${describeError(cause)}`);
  }
  return sql;
}

class Rollback extends Error {}

/** Runs `body` in a transaction that is rolled back whatever happens. */
export async function inRolledBackTransaction<T>(
  sql: Sql,
  body: (tx: TransactionSql) => Promise<T>,
): Promise<T> {
  let captured: { value: T } | undefined;
  try {
    await sql.begin(async (tx) => {
      captured = { value: await body(tx) };
      throw new Rollback("intentional rollback");
    });
  } catch (error) {
    if (!(error instanceof Rollback)) throw error;
  }
  if (captured === undefined) throw new Error("transaction body produced no result");
  return captured.value;
}

/**
 * Switches the open transaction to an application role, with `auth.uid()`
 * resolving to `userId`. `userId` is null for a caller with no session.
 *
 * `aal` is the session's assurance level. It defaults to `aal2`, a session that
 * has passed its TOTP check, because job 1 AC3b makes the database refuse
 * household data below it; a test of that refusal passes `aal1` explicitly.
 */
export async function become(
  tx: TransactionSql,
  role: AppRole,
  userId: string | null,
  aal: "aal1" | "aal2" = "aal2",
): Promise<void> {
  const claims = userId === null ? "" : JSON.stringify({ sub: userId, role, aal });
  await tx`select set_config('request.jwt.claims', ${claims}, true)`;
  if (!APP_ROLES.includes(role)) throw new Error(`not an application role: ${role}`);
  await tx.unsafe(`set local role ${role}`);
}

/** Returns to the owner role, to inspect what a role-scoped statement did. */
export async function becomeOwner(tx: TransactionSql): Promise<void> {
  await tx.unsafe("reset role");
  await tx`select set_config('request.jwt.claims', '', true)`;
}

/** What the database did with one statement. */
export interface Outcome {
  /** True when the database refused the statement outright. */
  refused: boolean;
  /** SQLSTATE of the refusal; 42501 is insufficient_privilege. */
  code: string | null;
  message: string | null;
  /** Rows returned or affected when the statement was allowed. */
  rowCount: number;
  rows: readonly Row[];
}

/** Runs one statement in a savepoint and reports whether it was refused. */
export async function attempt(
  tx: TransactionSql,
  body: (sp: TransactionSql) => Promise<readonly Row[]>,
): Promise<Outcome> {
  try {
    let rows: readonly Row[] = [];
    await tx.savepoint(async (sp) => {
      rows = await body(sp);
    });
    const count = countOf(rows);
    return { refused: false, code: null, message: null, rowCount: count, rows };
  } catch (error) {
    const { code, message } = errorFields(error);
    return { refused: true, code, message, rowCount: 0, rows: [] };
  }
}

function countOf(rows: readonly Row[]): number {
  const maybeCount = (rows as { count?: unknown }).count;
  return typeof maybeCount === "number" ? maybeCount : rows.length;
}

function errorFields(error: unknown): { code: string | null; message: string } {
  if (error !== null && typeof error === "object") {
    const record = error as { code?: unknown; message?: unknown };
    return {
      code: typeof record.code === "string" ? record.code : null,
      message: typeof record.message === "string" ? record.message : String(error),
    };
  }
  return { code: null, message: String(error) };
}

function describeError(error: unknown): string {
  return errorFields(error).message;
}

/** Reads `key` out of the `[section]` table of a TOML file, ignoring comments. */
export function sectionValue(toml: string, section: string, key: string): string | null {
  let current = "";
  for (const rawLine of toml.split("\n")) {
    const line = rawLine.trim();
    if (line.startsWith("#") || line === "") continue;
    const header = /^\[([^\]]+)\]$/.exec(line);
    if (header?.[1]) {
      current = header[1];
      continue;
    }
    if (current !== section) continue;
    const pair = new RegExp(`^${key}\\s*=\\s*(.+)$`).exec(line);
    if (pair?.[1]) return pair[1].trim().replace(/^"|"$/g, "");
  }
  return null;
}

/**
 * The three auth settings step 1.1 depends on, as `supabase/config.toml`
 * states them. The keys are the file's; two of the three do not mean what
 * their names suggest, so each is documented where it is used.
 */
export interface AuthConfig {
  /** `[auth] enable_signup` — the flag that closes self-service sign-up. */
  signup: string | null;
  /** `[auth] enable_anonymous_sign_ins` — a session without an account. */
  anonymousSignIns: string | null;
  /**
   * `[auth.email] enable_signup`. Despite the name this is not a sign-up
   * flag: the CLI maps it to `GOTRUE_EXTERNAL_EMAIL_ENABLED`, the whole email
   * provider, sign-IN included. Null means the key is absent, which the CLI
   * reads as its default: on.
   */
  emailProvider: string | null;
}

export function readAuthConfig(): AuthConfig {
  const toml = readFileSync(CONFIG_PATH, "utf8");
  return {
    signup: sectionValue(toml, "auth", "enable_signup"),
    anonymousSignIns: sectionValue(toml, "auth", "enable_anonymous_sign_ins"),
    emailProvider: sectionValue(toml, "auth.email", "enable_signup"),
  };
}

/**
 * Builds the message for an auth result that contradicts the checked-in
 * configuration.
 *
 * `supabase db reset` — the command step 1.1's own verify line starts with —
 * replays the migrations against containers that are already running. It does
 * not recreate them, so an `[auth]` change in `config.toml` never reaches
 * GoTrue and the stack keeps answering with whatever it started with. That
 * makes "the file says one thing, the API does another" both the likeliest
 * cause of a failure here and the cheapest to rule out, so the message names
 * the command that fixes it rather than leaving it to be rediscovered.
 */
export function authConfigMismatch(observed: string): string {
  const config = readAuthConfig();
  const show = (value: string | null): string => value ?? "(absent — CLI default)";
  return [
    observed,
    "",
    `${CONFIG_PATH} currently says:`,
    `  [auth] enable_signup             = ${show(config.signup)}`,
    "      ^ the flag that closes self-service sign-up",
    `  [auth] enable_anonymous_sign_ins = ${show(config.anonymousSignIns)}`,
    `  [auth.email] enable_signup       = ${show(config.emailProvider)}`,
    "      ^ NOT a sign-up flag: the CLI maps it to GOTRUE_EXTERNAL_EMAIL_ENABLED,",
    "        the whole email provider, sign-IN included.",
    "",
    "If the file already says what this test asks for, the running Auth container is stale:",
    "`npm run db:reset` restarts the containers without recreating them, so an auth setting",
    "changed in config.toml never lands. Run `npm run db:restart`, then this suite again.",
  ].join("\n");
}

/** Ids of one invented household's worth of fixture rows. */
export interface Household {
  /** A user with a `household_members` row: provisioned. */
  memberId: string;
  /** A user who authenticated but was never provisioned. */
  outsiderId: string;
  connectionId: string;
  accountId: string;
  rawPayloadId: string;
  categoryId: string;
  merchantCategoryId: string;
  transactionId: string;
  balanceId: string;
  syncRunId: string;
}

function tag(): string {
  return crypto.randomUUID().slice(0, 8);
}

/** Creates an `auth.users` row. Provisioning happens out of band (D6), as here. */
export async function createUser(tx: TransactionSql, label: string): Promise<string> {
  const id = crypto.randomUUID();
  await tx`
    insert into auth.users (id, instance_id, aud, role, email, created_at, updated_at, email_confirmed_at)
    values (
      ${id},
      '00000000-0000-0000-0000-000000000000',
      'authenticated',
      'authenticated',
      ${`${label}.${tag()}@example.invalid`},
      now(), now(), now()
    )
  `;
  return id;
}

export async function provision(tx: TransactionSql, userId: string): Promise<void> {
  await tx`insert into public.household_members (user_id) values (${userId})`;
}

/**
 * Builds one row in each of the eight household tables, plus two users, one
 * of them provisioned. Every value is invented.
 */
export async function seedHousehold(tx: TransactionSql): Promise<Household> {
  const memberId = await createUser(tx, "provisioned");
  const outsiderId = await createUser(tx, "outsider");
  await provision(tx, memberId);

  const connectionId = await insertConnection(tx);
  const accountId = await insertAccount(tx, connectionId);
  const rawPayloadId = await insertRawPayload(tx, connectionId);
  const categoryId = await insertCategory(tx);
  const merchantCategoryId = await insertMerchantCategory(tx, categoryId);
  const transactionId = await insertTransaction(tx, accountId, rawPayloadId);
  const balanceId = await insertBalance(tx, accountId);
  const syncRunId = await insertSyncRun(tx);

  return {
    memberId,
    outsiderId,
    connectionId,
    accountId,
    rawPayloadId,
    categoryId,
    merchantCategoryId,
    transactionId,
    balanceId,
    syncRunId,
  };
}

async function idOf(rows: readonly Row[]): Promise<string> {
  const first = rows[0];
  if (first === undefined || typeof first["id"] !== "string") {
    throw new Error("insert returned no id");
  }
  return first["id"];
}

export async function insertConnection(tx: TransactionSql): Promise<string> {
  return idOf(await tx`
    insert into public.bank_connections
      (institution_name, eb_session_id, consent_valid_until, status)
    values ('Bank Wymyslony', ${`wymyslona-sesja-${tag()}`}, '2030-01-01T00:00:00Z', 'active')
    returning id
  `);
}

export async function insertAccount(tx: TransactionSql, connectionId: string): Promise<string> {
  return idOf(await tx`
    insert into public.accounts (connection_id, eb_account_uid, name, product, currency, kind)
    values (${connectionId}, ${`wymyslone-konto-${tag()}`}, 'Konto testowe', 'Konto osobiste', 'PLN', 'current')
    returning id
  `);
}

export async function insertRawPayload(tx: TransactionSql, connectionId: string): Promise<string> {
  return idOf(await tx`
    insert into public.raw_payloads (connection_id, endpoint, page_index, payload, http_status)
    values (${connectionId}, '/accounts/wymyslone/transactions', 0, ${tx.json({ transactions: [] })}, 200)
    returning id
  `);
}

export async function insertCategory(tx: TransactionSql): Promise<string> {
  return idOf(await tx`
    insert into public.categories (name, active, is_own_transfer)
    values (${`Kategoria testowa ${tag()}`}, true, false)
    returning id
  `);
}

export async function insertMerchantCategory(
  tx: TransactionSql,
  categoryId: string,
): Promise<string> {
  return idOf(await tx`
    insert into public.merchant_categories (merchant_key, category_id, origin)
    values (${`SKLEP TESTOWY # ${tag()}`}, ${categoryId}, 'import')
    returning id
  `);
}

export async function insertTransaction(
  tx: TransactionSql,
  accountId: string,
  rawPayloadId: string,
): Promise<string> {
  return idOf(await tx`
    insert into public.transactions
      (account_id, entry_reference, booking_date, transaction_date, transaction_date_resolved,
       status, amount_minor, currency, direction, description_raw, merchant_display, merchant_key,
       raw_payload_id)
    values (${accountId}, ${`wymyslony-wpis-${tag()}`}, '2026-02-03', '2026-02-03', '2026-02-03',
       'BOOK', 12345, 'PLN', 'DBIT', 'ZAKUP SKLEP TESTOWY 12', 'SKLEP TESTOWY 12', 'SKLEP TESTOWY #',
       ${rawPayloadId})
    returning id
  `);
}

export async function insertBalance(tx: TransactionSql, accountId: string): Promise<string> {
  return idOf(await tx`
    insert into public.balances (account_id, balance_type, amount_minor, currency, reference_date)
    values (${accountId}, 'ITAV', -5000, 'PLN', '2026-02-03')
    returning id
  `);
}

export async function insertSyncRun(tx: TransactionSql): Promise<string> {
  return idOf(await tx`
    insert into public.sync_runs (status, pages_fetched, access_count, without_merchant_count)
    values ('completed', 0, 0, 0)
    returning id
  `);
}

/** Inserts a fresh row into one of the eight tables, reusing the household's parents. */
export function insertInto(
  tx: TransactionSql,
  table: HouseholdTable,
  household: Household,
): Promise<string> {
  switch (table) {
    case "bank_connections":
      return insertConnection(tx);
    case "accounts":
      return insertAccount(tx, household.connectionId);
    case "balances":
      return insertBalanceOfOtherType(tx, household.accountId);
    case "raw_payloads":
      return insertRawPayload(tx, household.connectionId);
    case "transactions":
      return insertTransaction(tx, household.accountId, household.rawPayloadId);
    case "categories":
      return insertCategory(tx);
    case "merchant_categories":
      return insertMerchantCategory(tx, household.categoryId);
    case "sync_runs":
      return insertSyncRun(tx);
  }
}

/** `balances` is unique on (account_id, balance_type), so a second row needs the other type. */
async function insertBalanceOfOtherType(tx: TransactionSql, accountId: string): Promise<string> {
  return idOf(await tx`
    insert into public.balances (account_id, balance_type, amount_minor, currency, reference_date)
    values (${accountId}, 'ITBD', 250000, 'PLN', '2026-02-03')
    returning id
  `);
}

/** The id of the seeded row of each table, and a harmless column to try to change. */
export function seededRow(
  table: HouseholdTable,
  household: Household,
): { id: string; column: string; value: string | number | boolean } {
  switch (table) {
    case "bank_connections":
      return { id: household.connectionId, column: "institution_name", value: "Bank Podmieniony" };
    case "accounts":
      return { id: household.accountId, column: "name", value: "Konto podmienione" };
    case "balances":
      return { id: household.balanceId, column: "amount_minor", value: -6000 };
    case "raw_payloads":
      return { id: household.rawPayloadId, column: "endpoint", value: "/podmienione" };
    case "transactions":
      return { id: household.transactionId, column: "description_raw", value: "OPIS PODMIENIONY" };
    case "categories":
      return { id: household.categoryId, column: "active", value: false };
    case "merchant_categories":
      return { id: household.merchantCategoryId, column: "origin", value: "user" };
    case "sync_runs":
      return { id: household.syncRunId, column: "status", value: "failed" };
  }
}
