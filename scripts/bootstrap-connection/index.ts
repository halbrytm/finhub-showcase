#!/usr/bin/env node
/**
 * Connection bootstrap — a local one-off, once per bank (spec §7.0).
 *
 * Nothing in the product creates a connection. This script signs the
 * application JWT, calls `POST /auth` for the chosen bank, prints the
 * bank's authorisation URL, waits while the owner logs in at the bank and
 * pastes back the redirect URL, exchanges the code via `POST /sessions`,
 * reads `GET /sessions/{id}`, and writes the connection and its accounts.
 *
 * One interactive command, no state file on disk (decision D-C for spec
 * step 1.2): a state file is one more thing to get wrong when re-authorising
 * at the point a consent has already lapsed. Run it again, from a laptop,
 * to re-authorise an expired consent — same script, same flow.
 *
 * I/O only. Every part of this that is worth testing without a network or a
 * database — signing the JWT, parsing the redirect, mapping the two session
 * responses, and the per-bank consent length — lives in
 * `supabase/functions/_shared/eb/`, dependency-free and imported from here.
 *
 * Usage:
 *   node scripts/bootstrap-connection/index.ts --bank Lazur --redirect-url https://example.invalid/callback
 *   node scripts/bootstrap-connection/index.ts --bank "Iskra Bank" --redirect-url https://example.invalid/callback
 *
 * Credentials come from ~/.config/finhub/eb.env (EB_APP_ID, EB_KEY_PATH) and
 * are read by path, never inlined, never printed, never logged (AGENTS.md).
 * The database written to is FINHUB_DATABASE_URL, defaulting to the local
 * Supabase stack (decision D-F) — printed, redacted, before anything is
 * written.
 *
 * After the write (Iskra spec AC2, AC3a): a new account's own IBAN is stored as
 * its `own_number`, the plan says whether each new account's product names a
 * card (the half of the account-kind rule the owner can check before the
 * first sync), and, after a „tak”, the connection's first sync runs through
 * `scripts/run-sync/run.ts` — the same request `scripts/run-sync/` sends.
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";

import postgres from "postgres";

import {
  bankConsentConfig,
  requestedValidUntil,
  SUPPORTED_BANKS,
} from "../../supabase/functions/_shared/eb/consent.ts";
import { parseRedirectUrl } from "../../supabase/functions/_shared/eb/redirect.ts";
import {
  mapSessionCreateResponse,
  mapSessionStatusResponse,
} from "../../supabase/functions/_shared/eb/session.ts";
import { signApplicationJwt } from "../../supabase/functions/_shared/eb/jwt.ts";
import { productNamesCard } from "../../supabase/functions/_shared/eb/balances.ts";
import { normaliseNumber } from "../../supabase/functions/_shared/pairs/number.ts";
import {
  resolveFunctionsUrl,
  RunSyncFailure,
  runSync,
  runSyncCommand,
} from "../run-sync/run.ts";

const EB_BASE_URL = "https://api.enablebanking.com"; // spike/eb/eb.py:35
const DEFAULT_DATABASE_URL = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const REQUEST_TIMEOUT_MS = 30_000; // matches spike/eb/eb.py:548 (`timeout=30`)

class BootstrapFailure extends Error {}

// Closed on every exit path, so a failure after the first prompt cannot leave
// stdin open and the process hanging.
let activeRl: ReturnType<typeof createInterface> | undefined;

function fail(message: string): never {
  throw new BootstrapFailure(message);
}

// ---------------------------------------------------------------------------
// CLI arguments
// ---------------------------------------------------------------------------

interface Args {
  bank: string;
  redirectUrl: string;
}

function parseArgs(argv: readonly string[]): Args {
  let bank: string | undefined;
  let redirectUrl: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--bank") {
      bank = argv[++i];
    } else if (arg?.startsWith("--bank=")) {
      bank = arg.slice("--bank=".length);
    } else if (arg === "--redirect-url") {
      redirectUrl = argv[++i];
    } else if (arg?.startsWith("--redirect-url=")) {
      redirectUrl = arg.slice("--redirect-url=".length);
    }
  }

  if (!bank || !redirectUrl) {
    fail(
      `Użycie: node scripts/bootstrap-connection/index.ts --bank <${Object.keys(SUPPORTED_BANKS).join("|")}> --redirect-url <adres>\n` +
        "--redirect-url musi dokładnie odpowiadać adresowi zarejestrowanemu w aplikacji Enable Banking.",
    );
  }
  return { bank, redirectUrl };
}

// ---------------------------------------------------------------------------
// Credentials (~/.config/finhub/eb.env)
// ---------------------------------------------------------------------------

interface Credentials {
  appId: string;
  privateKeyPem: string;
}

function readCredentials(): Credentials {
  const configPath = join(homedir(), ".config", "finhub", "eb.env");
  let raw: string;
  try {
    raw = readFileSync(configPath, "utf8");
  } catch {
    fail(
      `Brak pliku konfiguracyjnego: ${configPath}\n` +
        "Utwórz go (zalecany tryb 600) z dwiema liniami:\n" +
        "  EB_APP_ID=<identyfikator aplikacji Enable Banking>\n" +
        "  EB_KEY_PATH=<bezwzględna ścieżka do klucza prywatnego .pem>",
    );
  }

  const config: Record<string, string> = {};
  for (const rawLine of raw.split("\n")) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#") || !line.includes("=")) continue;
    const separatorIndex = line.indexOf("=");
    const key = line.slice(0, separatorIndex).trim();
    const value = line.slice(separatorIndex + 1).trim();
    config[key] = value;
  }

  const missing = ["EB_APP_ID", "EB_KEY_PATH"].filter((key) => !config[key]);
  if (missing.length > 0) {
    fail(`Brak wymaganych kluczy w ${configPath}: ${missing.join(", ")}`);
  }

  const appId = config["EB_APP_ID"] as string;
  const keyPath = config["EB_KEY_PATH"] as string;

  let privateKeyPem: string;
  try {
    privateKeyPem = readFileSync(keyPath, "utf8");
  } catch {
    fail(`Nie można odczytać klucza prywatnego pod ścieżką z EB_KEY_PATH: ${keyPath}`);
  }

  return { appId, privateKeyPem };
}

// ---------------------------------------------------------------------------
// Database target (decision D-F)
// ---------------------------------------------------------------------------

function resolveDatabaseUrl(): string {
  return process.env["FINHUB_DATABASE_URL"] ?? DEFAULT_DATABASE_URL;
}

/**
 * Whether the first-sync step may be offered. The sync it would call defaults to the local stack's
 * functions (`scripts/run-sync/run.ts`), so after a write to any other database it is offered only
 * when FINHUB_SYNC_FUNCTIONS_URL names the sync to call: on 2026-12-04 a production re-authorisation
 * offered to sync the new connection through 127.0.0.1, which has no such connection.
 */
function mayOfferFirstSync(databaseUrl: string, functionsUrlEnv: string | undefined): boolean {
  if (functionsUrlEnv !== undefined && functionsUrlEnv.length > 0) return true;
  let host: string;
  try {
    host = new URL(databaseUrl).hostname;
  } catch {
    return false;
  }
  return host === "127.0.0.1" || host === "localhost" || host === "[::1]" || host === "::1";
}

function redactDatabaseUrl(raw: string): string {
  try {
    const url = new URL(raw);
    if (url.password) url.password = "***";
    return url.toString();
  } catch {
    return "(nie rozpoznano jako URL)";
  }
}

// ---------------------------------------------------------------------------
// Enable Banking HTTP calls
// ---------------------------------------------------------------------------

async function ebRequest(
  method: "GET" | "POST",
  path: string,
  token: string,
  body?: unknown,
): Promise<unknown> {
  const response = await fetch(`${EB_BASE_URL}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  const text = await response.text();
  if (!response.ok) {
    fail(`${method} ${path} zwróciło HTTP ${response.status}: ${text}`);
  }
  try {
    return JSON.parse(text);
  } catch {
    fail(`${method} ${path}: odpowiedź nie jest poprawnym JSON-em.`);
  }
}

// ---------------------------------------------------------------------------
// Matching a new session's accounts to existing rows (fix #48)
// ---------------------------------------------------------------------------

type Queryable = postgres.Sql | postgres.TransactionSql;
type NewAccount = ReturnType<typeof mapSessionCreateResponse>["accounts"][number];
interface OldAccount {
  id: string;
  name: string;
  product: string | null;
  currency: string;
}
type PlanItem =
  | {
      kind: "reuse";
      account: NewAccount;
      oldId: string;
      oldName: string;
      oldProduct: string | null;
      oldCurrency: string;
      by: "hash" | "name";
    }
  | { kind: "new"; account: NewAccount };

/**
 * Enable Banking's account uid is per session, so a re-authorisation can only
 * be matched on `identification_hash`, or — for rows stored before the hash
 * existed — on name, currency and product. Hash matches go first for every
 * account, so a name match never takes a row a later hash match is owed. An
 * old row is claimed at most once; ambiguity stops the run.
 */
async function planAccounts(
  q: Queryable,
  institution: string,
  accounts: readonly NewAccount[],
  lock: boolean,
): Promise<PlanItem[]> {
  const claimed = new Set<string>();
  const matches = new Map<
    number,
    { oldId: string; oldName: string; oldProduct: string | null; oldCurrency: string; by: "hash" | "name" }
  >();
  const lockClause = lock ? q`for update of a` : q``;

  for (const [index, account] of accounts.entries()) {
    if (account.identificationHash === null) continue;
    const found = await q<OldAccount[]>`
      select a.id, a.name, a.product, a.currency
      from accounts a join bank_connections c on c.id = a.connection_id
      where c.institution_name = ${institution}
        and a.identification_hash = ${account.identificationHash}
      ${lockClause}
    `;
    const hit = found[0];
    if (!hit) continue;
    if (claimed.has(hit.id)) {
      fail(`Niejednoznaczne konto "${account.name}": ten sam identification_hash występuje w sesji dwa razy. Nic nie zapisano.`);
    }
    claimed.add(hit.id);
    matches.set(index, {
      oldId: hit.id,
      oldName: hit.name,
      oldProduct: hit.product,
      oldCurrency: hit.currency,
      by: "hash",
    });
  }

  const sameKey = (a: NewAccount, b: NewAccount) =>
    a.name === b.name && a.currency === b.currency && a.product === b.product;

  for (const [index, account] of accounts.entries()) {
    if (matches.has(index)) continue;
    const candidates = (
      await q<OldAccount[]>`
        select a.id, a.name, a.product, a.currency
        from accounts a join bank_connections c on c.id = a.connection_id
        where c.institution_name = ${institution}
          and a.identification_hash is null
          and a.name = ${account.name}
          and a.currency = ${account.currency}
          and a.product is not distinct from ${account.product}::text
        ${lockClause}
      `
    ).filter((row) => !claimed.has(row.id));

    const rivals = accounts.filter((other, i) => !matches.has(i) && sameKey(other, account)).length;
    if (candidates.length >= 2 || (candidates.length === 1 && rivals > 1)) {
      fail(
        `Niejednoznaczne konto "${account.name}" (${account.currency}): pasuje do więcej niż jednego konta ` +
          "(w bazie lub w nowej sesji), a bank nie podał identification_hash. Nic nie zapisano.",
      );
    }
    const hit = candidates[0];
    if (hit) {
      claimed.add(hit.id);
      matches.set(index, {
        oldId: hit.id,
        oldName: hit.name,
        oldProduct: hit.product,
        oldCurrency: hit.currency,
        by: "name",
      });
    }
  }

  return accounts.map((account, index): PlanItem => {
    const match = matches.get(index);
    return match ? { kind: "reuse", account, ...match } : { kind: "new", account };
  });
}

// ---------------------------------------------------------------------------
// Main flow (§7.0)
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  let bankConfig: ReturnType<typeof bankConsentConfig>;
  try {
    bankConfig = bankConsentConfig(args.bank);
  } catch {
    fail(`Nieznany bank: "${args.bank}". Znane banki: ${Object.keys(SUPPORTED_BANKS).join(", ")}.`);
  }

  const databaseUrl = resolveDatabaseUrl();
  // D-F: printed before anything is written, so a run against the wrong
  // database is caught by the person watching, not discovered afterwards.
  console.log(`Docelowa baza danych: ${redactDatabaseUrl(databaseUrl)}`);

  const credentials = readCredentials();
  const now = new Date();
  const token = await signApplicationJwt(credentials.appId, credentials.privateKeyPem, now);

  const state = crypto.randomUUID();
  const validUntil = requestedValidUntil(now, bankConfig.requestedDays);

  console.log(`Bank: ${bankConfig.name} (${bankConfig.country}), żądana zgoda: ${bankConfig.requestedDays} dni`);

  const authBody = await ebRequest("POST", "/auth", token, {
    access: { valid_until: validUntil },
    aspsp: { name: bankConfig.name, country: bankConfig.country },
    state,
    redirect_url: args.redirectUrl,
    psu_type: "personal",
  });

  const authUrl =
    typeof authBody === "object" && authBody !== null && "url" in authBody
      ? (authBody as { url: unknown }).url
      : undefined;
  if (typeof authUrl !== "string" || authUrl.length === 0) {
    fail("Odpowiedź POST /auth nie zawiera pola 'url'.");
  }

  console.log(`\nOtwórz ten adres w przeglądarce i zaloguj się w banku:\n\n  ${authUrl}\n`);

  // One interface and one line iterator for the whole run: a second
  // `createInterface` on piped stdin would lose lines already buffered.
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  activeRl = rl;
  const lines = rl[Symbol.asyncIterator]();
  async function ask(prompt: string): Promise<string | null> {
    process.stdout.write(prompt);
    const next = await lines.next();
    return next.done ? null : next.value;
  }

  const pastedUrl = await ask("Po zatwierdzeniu dostępu w banku wklej tutaj pełny adres przekierowania: ");
  if (pastedUrl === null) {
    rl.close();
    fail("Brak wklejonego adresu przekierowania.");
  }

  const parsed = parseRedirectUrl(pastedUrl);
  if (!parsed.ok) {
    if (parsed.reason === "bank_error") {
      // AC43: report the refusal and the requested length; never retry at a
      // different length (D-E).
      fail(
        `Bank odmówił autoryzacji. Bank: ${bankConfig.name}, błąd: ${parsed.error}, ` +
          `żądana długość zgody: ${bankConfig.requestedDays} dni. Nie ponawiam z inną wartością.`,
      );
    }
    if (parsed.reason === "not_a_url") {
      fail(`Wklejona wartość nie jest adresem URL: ${parsed.input}`);
    }
    fail("Adres przekierowania nie zawiera ani 'code', ani 'error'. Wklej pełny adres z paska przeglądarki.");
  }

  // D-D: refuse to continue if the redirect's state does not match the one sent.
  if (parsed.state !== state) {
    fail(
      `Parametr 'state' w adresie przekierowania (${parsed.state ?? "brak"}) nie zgadza się z wysłanym ` +
        `(${state}). Przerywam — to może być adres wklejony z innej autoryzacji.`,
    );
  }

  const sessionBody = await ebRequest("POST", "/sessions", token, { code: parsed.code });
  const sessionCreated = mapSessionCreateResponse(sessionBody);

  const sessionStatusBody = await ebRequest("GET", `/sessions/${sessionCreated.ebSessionId}`, token);
  const sessionAuthorization = mapSessionStatusResponse(sessionStatusBody);

  // #196 (Codex A2-1): an authorised session that lists no accounts is not a working
  // connection. Stop before the database is opened: no new connection, the previous
  // ones untouched (they would otherwise be expired in favour of a connection that
  // can sync nothing). A session that is not authorised keeps its existing path
  // below: it is recorded as `rejected` and expires nothing.
  if (sessionAuthorization.status === "active" && sessionCreated.accounts.length === 0) {
    fail(
      `Bank ${bankConfig.name} zatwierdził dostęp, ale nie udostępnił żadnych kont. ` +
        "Nic nie zapisano — dotychczasowe połączenie zostaje bez zmian. " +
        "Sprawdź w panelu Enable Banking, czy konta tego banku są połączone (tryb ograniczony, restricted mode), " +
        "a potem uruchom skrypt ponownie.",
    );
  }

  // postgres 3 rejected malformed absolute URLs before connecting. Keep that check (including
  // comma-separated hosts) now that postgres 4 parses the authority itself. Never print the input.
  if (databaseUrl) {
    try {
      const authority = databaseUrl.slice(databaseUrl.indexOf("://") + 3).split(/[?/]/)[0]!;
      const host = decodeURIComponent(authority.slice(authority.indexOf("@") + 1));
      void new URL(databaseUrl.replace(host, host.split(",")[0]!));
    } catch {
      fail("Nieprawidłowy adres bazy danych (Invalid URL).");
    }
  }
  const sql = postgres(databaseUrl, { max: 1 });
  try {
    const isActive = sessionAuthorization.status === "active";

    // Plan, read-only, before anything is written. The bank exchange has
    // already happened; that is accepted.
    const plan = isActive ? await planAccounts(sql, bankConfig.name, sessionCreated.accounts, false) : [];

    console.log("\nPlan zapisu:");
    if (!isActive) {
      console.log(
        `  Nowe połączenie ma status "${sessionAuthorization.status}": nie dodaję żadnych kont i nie przenoszę istniejących — ` +
          "działające konta zostają przy działającym połączeniu.",
      );
    }
    for (const item of plan) {
      if (item.kind === "reuse") {
        console.log(
          `  - ${item.account.name}: użyj istniejącego konta ${item.oldId} (${item.oldName}), dopasowanie: ${
            item.by === "hash" ? "po identification_hash" : "po nazwie, walucie i produkcie"
          }`,
        );
      } else {
        // Issue #156: only yes/no — never the product text itself.
        console.log(
          `  - ${item.account.name}: nowe konto; produkt wskazuje kartę: ${productNamesCard(item.account.product) ? "tak" : "nie"}; ` +
            `numer własny z IBAN: ${item.account.iban !== undefined ? "tak" : "brak"}`,
        );
      }
    }

    const answer = await ask("Zapisać? (tak/nie) ");
    if (answer === null || answer !== "tak") {
      rl.close();
      fail("Przerwano na prośbę użytkownika — nic nie zapisano.");
    }

    const result = await sql.begin(async (tx) => {
      // Re-derive under row locks; refuse if the world moved since the plan was shown.
      const confirmedPlan = isActive ? await planAccounts(tx, bankConfig.name, sessionCreated.accounts, true) : [];
      if (JSON.stringify(confirmedPlan) !== JSON.stringify(plan)) {
        fail("Konta w bazie zmieniły się od pokazania planu. Nic nie zapisano — uruchom skrypt ponownie.");
      }

      const [connectionRow] = await tx<{ id: string }[]>`
        insert into bank_connections (institution_name, eb_session_id, consent_valid_until, status)
        values (
          ${bankConfig.name},
          ${sessionCreated.ebSessionId},
          ${sessionAuthorization.consentValidUntil},
          ${sessionAuthorization.status}
        )
        returning id
      `;
      if (!connectionRow) fail("Insert do bank_connections nie zwrócił wiersza.");

      // D-G: a new connection for an institution expires the previous ones, in
      // the same transaction, so a re-authorisation can never leave two active
      // connections for one bank — which would make every later sync call that
      // bank twice and spend two of the four daily PSD2 accesses.
      //
      // Only when the new connection is actually `active`. A re-authorisation
      // that comes back rejected must not take a working connection down with
      // it (docs/decisions/2026-09-19-a-new-bank-connection-expires-...).
      // For the same reason a rejected connection gets no accounts and takes
      // none over.
      let previousSync: Date | null = null;
      if (isActive) {
        const [previous] = await tx<{ last_sync: Date | null }[]>`
          select max(last_successful_sync_at) as last_sync
          from bank_connections
          where institution_name = ${bankConfig.name} and id <> ${connectionRow.id}
        `;
        previousSync = previous?.last_sync ?? null;

        await tx`
          update bank_connections
          set status = 'expired'
          where institution_name = ${bankConfig.name}
            and id <> ${connectionRow.id}
            and status = 'active'
        `;
      }

      const accountRows: { id: string; eb_account_uid: string; name: string; reused: boolean }[] = [];
      for (const item of confirmedPlan) {
        const account = item.account;
        if (item.kind === "reuse") {
          // Only the session-bound columns move; name, product, currency, kind
          // and id stay, so transactions, balances and settings stay attached.
          const [row] = await tx<{ id: string; eb_account_uid: string; name: string }[]>`
            update accounts
            set connection_id = ${connectionRow.id},
                eb_account_uid = ${account.ebAccountUid},
                identification_hash = coalesce(${account.identificationHash}::text, identification_hash),
                resume_continuation_key = null,
                resume_date_from = null
            where id = ${item.oldId}
            returning id, eb_account_uid, name
          `;
          if (!row) fail("Update accounts nie zwrócił wiersza.");
          accountRows.push({ ...row, reused: true });
        } else {
          // AC3a: a new account's own number is its IBAN, in the form
          // `_shared/pairs/number.ts` compares and register-own-numbers.sql
          // stores. The reuse branch above never touches `own_number`.
          const ownNumber = account.iban !== undefined ? normaliseNumber(account.iban) : null;
          const [row] = await tx<{ id: string; eb_account_uid: string; name: string }[]>`
            insert into accounts (connection_id, eb_account_uid, name, product, currency, identification_hash, own_number)
            values (${connectionRow.id}, ${account.ebAccountUid}, ${account.name}, ${account.product}, ${account.currency}, ${account.identificationHash}, ${ownNumber})
            returning id, eb_account_uid, name
          `;
          if (!row) fail("Insert do accounts nie zwrócił wiersza.");
          accountRows.push({ ...row, reused: false });
        }
      }

      // Reused accounts already hold their history; a null watermark would make
      // the next sync fetch 730 days into them again.
      const carried = isActive && accountRows.some((row) => row.reused) ? previousSync : null;
      if (carried !== null) {
        await tx`
          update bank_connections set last_successful_sync_at = ${carried}
          where id = ${connectionRow.id}
        `;
      }

      return { connectionId: connectionRow.id, accounts: accountRows, carried };
    });

    console.log(`\nZapisano połączenie ${result.connectionId} (${bankConfig.name}, status: ${sessionAuthorization.status}).`);
    console.log(`Zgoda ważna do: ${sessionAuthorization.consentValidUntil.toISOString()}`);
    if (result.carried !== null) {
      console.log(`Ostatnia udana synchronizacja przejęta z poprzedniego połączenia: ${result.carried.toISOString()}`);
      // The fetch window is per connection: a genuinely new account beside reused ones gets
      // history only from the carried date, not the 730 days a first run would fetch.
      if (result.accounts.some((account) => !account.reused)) {
        console.log("Uwaga: nowe konta w tym połączeniu dostaną historię tylko od tej daty, nie z ostatnich dwóch lat.");
      }
    }
    console.log(`Konta (${result.accounts.length}):`);
    for (const account of result.accounts) {
      console.log(`  - ${account.id}  uid=${account.eb_account_uid}  ${account.name}${account.reused ? "  (istniejące)" : ""}`);
    }

    // AC2: the first sync straight after the consent, inside the bank's
    // fresh-consent window — only after the owner agrees to spend an access.
    if (!isActive) {
      rl.close();
      return;
    }
    if (!mayOfferFirstSync(resolveDatabaseUrl(), process.env["FINHUB_SYNC_FUNCTIONS_URL"])) {
      rl.close();
      console.log(
        "\nDane z tego połączenia przyjdą przy najbliższej zaplanowanej synchronizacji (7:00, 13:00 albo 20:00).",
      );
      return;
    }
    const later = runSyncCommand(result.connectionId);
    const syncAnswer = await ask(
      `\nUruchomić teraz synchronizację tego połączenia (${resolveFunctionsUrl()}/sync)? ` +
        `Zużyje jeden z dziennych dostępów banku ${bankConfig.name}. (tak/nie) `,
    );
    rl.close();
    if (syncAnswer !== "tak") {
      console.log(`Synchronizacja nie została uruchomiona. Uruchom ją później:\n  ${later}`);
      return;
    }
    try {
      if (!(await runSync(result.connectionId))) {
        console.error(`Synchronizacja nie zakończyła się statusem completed. Ponów później:\n  ${later}`);
        process.exitCode = 1;
      }
    } catch (error) {
      if (!(error instanceof RunSyncFailure)) throw error;
      console.error(`${error.message}\nPołączenie jest zapisane. Uruchom synchronizację później:\n  ${later}`);
      process.exitCode = 1;
    }
  } finally {
    await sql.end({ timeout: 5 });
  }
}

main().catch((error) => {
  activeRl?.close();
  if (error instanceof BootstrapFailure) {
    console.error(error.message);
  } else {
    console.error("Nieoczekiwany błąd:", error);
  }
  process.exitCode = 1;
});
