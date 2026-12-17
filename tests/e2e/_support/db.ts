/**
 * The local database for the e2e suite (#102): one connection per file, and `resetHousehold()`.
 *
 * Every spec file calls `resetHousehold()` in its `beforeAll`. It puts every `public` table the app
 * writes (`pg_tables`, all of them but `household_members`) back to the state global setup left: the
 * migrations' own seed rows (the three manual items, `pairing_settings`, ...) plus the shared invented
 * fixture. So no file depends on which file ran before it, a file may change anything it likes, and
 * nothing it leaves behind (a `member_seen` baseline, a revoked-and-restored grant aside) reaches the
 * next file. `auth.*` and `household_members` are never touched: the users and their sessions live
 * there, and nothing in the app writes them.
 *
 * Triggers are off while the snapshot is copied back (`session_replication_role = replica`): the rows
 * are restored as they were, not re-inserted as new (no activity_log entries, no `pending` forcing,
 * no stamps), and foreign keys are not re-checked against rows that are restored in the same breath.
 */
import postgres, { type Sql } from "postgres";
import { DB_URL, SNAPSHOT_SCHEMA } from "./env";

export function connect(): Sql {
  return postgres(DB_URL, { prepare: false, max: 2, onnotice: () => {} });
}

/** The tables `resetHousehold()` owns: every public table except the membership list. */
async function householdTables(sql: Sql): Promise<string[]> {
  const rows = await sql<{ tablename: string }[]>`select tablename from pg_tables
    where schemaname = 'public' and tablename <> 'household_members' order by tablename`;
  return rows.map((row) => row.tablename);
}

/** Global setup: copy every household table, as it stands after the migrations and the fixture. */
export async function snapshotHousehold(sql: Sql): Promise<void> {
  await sql.unsafe(`drop schema if exists ${SNAPSHOT_SCHEMA} cascade`);
  await sql.unsafe(`create schema ${SNAPSHOT_SCHEMA}`);
  for (const table of await householdTables(sql)) {
    await sql.unsafe(`create table ${SNAPSHOT_SCHEMA}."${table}" as select * from public."${table}"`);
  }
}

/** Postgres' code for a deadlock it broke by rolling one side back. */
const DEADLOCK = "40P01";
/** How many times the reset is tried before the deadlock is let through. */
const RESET_ATTEMPTS = 4;

/**
 * Until no app request is still running in the database. The app reaches it only through PostgREST,
 * which connects as `authenticator`; a request the previous test's page started can still be running on
 * the server after that page has closed. The truncate takes an exclusive lock on every household table
 * in turn while such a request holds locks on some of them and waits for another, which Postgres breaks
 * as a deadlock (`transakcje.spec.ts` set-ups, 2026-10-15).
 */
async function appIdle(sql: Sql): Promise<void> {
  const busy = async () => (await sql<{ n: number }[]>`select count(*)::int as n from pg_stat_activity
    where usename = 'authenticator' and state <> 'idle' and pid <> pg_backend_pid()`)[0]!.n;
  for (let waited = 0; waited < 10_000 && await busy() > 0; waited += 50) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** Back to global setup's state: truncate every household table, copy the snapshot back. */
export async function resetHousehold(): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await resetOnce();
    } catch (error) {
      // A request that started after `appIdle` can still meet the truncate; the transaction is all or
      // nothing, so it is simply run again once the other side has finished.
      if ((error as { code?: string }).code !== DEADLOCK || attempt === RESET_ATTEMPTS) throw error;
      await new Promise((resolve) => setTimeout(resolve, 100 * attempt));
    }
  }
}

async function resetOnce(): Promise<void> {
  const sql = connect();
  try {
    await appIdle(sql);
    const tables = await householdTables(sql);
    const columns = await sql<{ table_name: string; column_name: string }[]>`
      select table_name, column_name from information_schema.columns
      where table_schema = 'public' and is_generated = 'NEVER' and table_name in ${sql(tables)}
      order by table_name, ordinal_position`;
    const writable = new Map<string, string[]>();
    for (const { table_name, column_name } of columns) {
      writable.set(table_name, [...(writable.get(table_name) ?? []), `"${column_name}"`]);
    }
    await sql.begin(async (tx) => {
      await tx`set local session_replication_role = replica`;
      await tx.unsafe(`truncate ${tables.map((table) => `public."${table}"`).join(", ")}`);
      for (const table of tables) {
        const list = writable.get(table)!.join(", ");
        await tx.unsafe(`insert into public."${table}" (${list}) overriding system value
          select ${list} from ${SNAPSHOT_SCHEMA}."${table}"`);
      }
    });
  } finally {
    await sql.end();
  }
}
