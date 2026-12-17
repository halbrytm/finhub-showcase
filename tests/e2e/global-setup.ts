import { execFileSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import postgres from "postgres";
import { sessionCookies, storageState, totp, type AuthFixtures } from "./_support/auth";
import { snapshotHousehold } from "./_support/db";
import { API_URL, APP_URL, DB_URL, FIXTURE_PATH, STATE_PATHS, type Role } from "./_support/env";
import { resetLocalDatabase } from "./local-reset";

// Only a Vitest of this checkout (or of a worktree inside it) shares this database: another project's Vitest on the
// same machine blocked every e2e run on 2026-10-27.
const VITEST_PROCESS = `${process.cwd().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/.*node_modules/(\\.bin/)?vitest`;

function refuseParallelVitest() {
  let output = "";
  try {
    output = execFileSync("pgrep", ["-f", VITEST_PROCESS], { encoding: "utf8" });
  } catch (error) {
    if ((error as { status?: number }).status === 1) return;
    throw new Error("Cannot check whether Vitest is running; refusing to start Playwright.", {
      cause: error,
    });
  }
  const pids = output.split("\n").map((line) => line.trim()).filter(Boolean);
  if (pids.length > 0) {
    throw new Error(`Vitest is running (pid ${pids.join(", ")}); Playwright refuses to share its database.`);
  }
}

function localKeys() {
  const output = execFileSync("npx", ["supabase", "status", "-o", "env"], {
    encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
  });
  const value = (name: string) => {
    const found = new RegExp(`^${name}="?([^"\\n]+)"?$`, "m").exec(output)?.[1];
    if (!found) throw new Error(`Local Supabase status omitted ${name}`);
    return found;
  };
  return { publishable: value("PUBLISHABLE_KEY"), anon: value("ANON_KEY"), secret: value("SECRET_KEY"), jwtSecret: value("JWT_SECRET") };
}

function removeOwnFiles() {
  rmSync(FIXTURE_PATH, { force: true });
  for (const path of Object.values(STATE_PATHS)) rmSync(path, { force: true });
}

/**
 * Runs once, after Playwright has started the production server and before the first spec.
 *
 * 1. Invented users (two members with TOTP, one new member without it, an outsider) and the shared
 *    invented fixture, as before #102.
 * 2. A copy of every household table (`snapshotHousehold`): each spec file's `resetHousehold()`
 *    returns the database to exactly this.
 * 3. One signed-in browser state per member role, and proof that the app accepts it, so no spec but
 *    auth.spec.ts signs in through the screens.
 */
export default async function globalSetup(): Promise<void> {
  refuseParallelVitest();
  const keys = localKeys();
  const admin = createClient(API_URL, keys.secret, { auth: { persistSession: false } });
  const sql = postgres(DB_URL, { prepare: false, onnotice: () => {} });
  const nonce = crypto.randomUUID().slice(0, 8);
  const password = `Invented-test-password-${nonce}!`;
  const marker = `INVENTED_HOUSEHOLD_MARKER_${nonce}`;
  let completed = false;

  async function user(label: string) {
    const email = `job1-${label}-${nonce}@example.invalid`;
    const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    if (error || !data.user) throw new Error(`Could not create local ${label} fixture: ${error?.message}`);
    return { id: data.user.id, email };
  }
  async function verifyFirstFactor(person: { email: string }) {
    const client = createClient(API_URL, keys.publishable, { auth: { persistSession: false } });
    const login = await client.auth.signInWithPassword({ email: person.email, password });
    if (login.error) throw login.error;
    const enrolled = await client.auth.mfa.enroll({ factorType: "totp", issuer: "FinHub test" });
    if (enrolled.error || !enrolled.data) throw enrolled.error ?? new Error("No local TOTP factor");
    const secret = enrolled.data.totp.secret;
    const challenge = await client.auth.mfa.challengeAndVerify({ factorId: enrolled.data.id, code: totp(secret) });
    if (challenge.error) throw challenge.error;
    await client.auth.signOut({ scope: "local" });
    return secret;
  }

  try {
    const member = await user("member");
    const newMember = await user("new-member");
    const otherMember = await user("other-member");
    const homeMember = await user("home-member");
    const outsider = await user("outsider");
    await sql`insert into public.household_members (user_id) values
      (${member.id}), (${newMember.id}), (${otherMember.id}), (${homeMember.id})`;
    const memberSecret = await verifyFirstFactor(member);
    const homeMemberSecret = await verifyFirstFactor(homeMember);
    const outsiderSecret = await verifyFirstFactor(outsider);

    const [connection] = await sql<{ id: string }[]>`insert into public.bank_connections
      (institution_name, eb_session_id, consent_valid_until, status)
      values (${marker}, ${`session-${nonce}`}, '2030-01-01T00:00:00Z', 'active') returning id`;
    const [account] = await sql<{ id: string }[]>`insert into public.accounts
      (connection_id, eb_account_uid, name, currency) values
      (${connection!.id}, ${`account-${nonce}`}, ${marker}, 'PLN') returning id`;
    const [payload] = await sql<{ id: string }[]>`insert into public.raw_payloads
      (connection_id, endpoint, page_index, payload, http_status) values
      (${connection!.id}, ${marker}, 0, ${sql.json({ marker })}, 200) returning id`;
    const [category] = await sql<{ id: string }[]>`insert into public.categories (name) values (${marker}) returning id`;
    const [merchant] = await sql<{ id: string }[]>`insert into public.merchant_categories
      (merchant_key, category_id, origin) values (${marker}, ${category!.id}, 'import') returning id`;
    const [transaction] = await sql<{ id: string }[]>`insert into public.transactions
      (account_id, entry_reference, booking_date, transaction_date_resolved, status,
       amount_minor, currency, direction, description_raw, raw_payload_id)
      values (${account!.id}, ${marker}, '2026-02-03', '2026-02-03', 'BOOK', 12345,
              'PLN', 'DBIT', ${marker}, ${payload!.id}) returning id`;
    const [balance] = await sql<{ id: string }[]>`insert into public.balances
      (account_id, balance_type, amount_minor, currency, reference_date)
      values (${account!.id}, 'ITAV', 12345, 'PLN', '2026-02-03') returning id`;
    const [sync] = await sql<{ id: string }[]>`insert into public.sync_runs (status) values ('completed') returning id`;
    const [setting] = await sql<{ merchant_key: string }[]>`insert into public.merchant_settings
      (merchant_key) values (${marker}) returning merchant_key`;
    const [access] = await sql<{ id: string }[]>`insert into public.connection_accesses
      (connection_id, accessed_at) values (${connection!.id}, now()) returning id`;
    const [backup] = await sql<{ id: string }[]>`insert into public.backups
      (file_name, encrypted_size_bytes, row_counts)
      values (${marker}, 100, ${sql.json({})}) returning id`;

    const fixture: AuthFixtures = {
      member: { ...member, secret: memberSecret }, newMember, otherMember,
      homeMember: { ...homeMember, secret: homeMemberSecret },
      outsider: { ...outsider, secret: outsiderSecret }, password, marker,
      publishableKey: keys.publishable, anonKey: keys.anon, serviceKey: keys.secret, jwtSecret: keys.jwtSecret,
      ids: {
        bank_connections: connection!.id, accounts: account!.id, raw_payloads: payload!.id,
        categories: category!.id, merchant_categories: merchant!.id, transactions: transaction!.id,
        balances: balance!.id, sync_runs: sync!.id, merchant_settings: setting!.merchant_key,
        connection_accesses: access!.id, backups: backup!.id,
      },
    };
    writeFileSync(FIXTURE_PATH, JSON.stringify(fixture), { mode: 0o600 });

    await snapshotHousehold(sql);

    for (const role of Object.keys(STATE_PATHS) as Role[]) {
      const cookies = await sessionCookies(role);
      const opened = await fetch(`${APP_URL}/wiecej`, {
        headers: { cookie: cookies.map(({ name, value }) => `${name}=${value}`).join("; ") },
        redirect: "manual",
      });
      const body = await opened.text();
      if (opened.status !== 200 || !body.includes("Wyloguj")) {
        throw new Error(`The ${role} browser state does not open the app (HTTP ${opened.status}).`);
      }
      writeFileSync(STATE_PATHS[role], JSON.stringify(storageState(cookies)), { mode: 0o600 });
    }
    completed = true;
  } finally {
    await sql.end();
    if (!completed) {
      // Playwright does not run globalTeardown after a failed globalSetup.
      // The fixture may already have created users or parent rows.
      try {
        resetLocalDatabase();
      } finally {
        removeOwnFiles();
      }
    }
  }
}
