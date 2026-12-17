/**
 * One sync run triggered from a laptop: the configuration, the HTTP call to
 * the deployed `sync` function and the printed result. Shared by
 * `scripts/run-sync/index.ts` (the CLI) and `scripts/bootstrap-connection/`
 * (a new connection's first sync, Iskra spec AC2), so both send the same
 * request through the same two gates. Configuration is documented in
 * `./index.ts`. Importing this module runs nothing.
 */
import {
  SYNC_TRIGGER_ENV_VAR,
  SYNC_TRIGGER_HEADER,
} from "../../supabase/functions/_shared/eb/callerAuth.ts";

const DEFAULT_FUNCTIONS_URL = "http://127.0.0.1:54321/functions/v1";

export class RunSyncFailure extends Error {}

function fail(message: string): never {
  throw new RunSyncFailure(message);
}

/** The command that runs one connection's sync later, printed when the owner declines it now. */
export function runSyncCommand(connectionId: string): string {
  return `node scripts/run-sync/index.ts --connection-id ${connectionId}`;
}

// ---------------------------------------------------------------------------
// Configuration (environment variables)
// ---------------------------------------------------------------------------

export function resolveFunctionsUrl(): string {
  return process.env["FINHUB_SYNC_FUNCTIONS_URL"] ?? DEFAULT_FUNCTIONS_URL;
}

function resolveApiKey(): string {
  const key = process.env["FINHUB_SYNC_API_KEY"];
  if (!key || key.length === 0) {
    fail(
      "Brak zmiennej środowiskowej FINHUB_SYNC_API_KEY — potrzebny jest apikey tego projektu " +
        "Supabase (lokalnie: `supabase status -o json` → PUBLISHABLE_KEY).",
    );
  }
  return key;
}

function resolveTriggerSecret(): string {
  const secret = process.env[SYNC_TRIGGER_ENV_VAR];
  if (!secret || secret.length === 0) {
    fail(
      `Brak zmiennej środowiskowej ${SYNC_TRIGGER_ENV_VAR} — ten sam sekret ustawiony funkcji ` +
        "przez `supabase secrets set`.",
    );
  }
  return secret;
}

// ---------------------------------------------------------------------------
// The call itself
// ---------------------------------------------------------------------------

interface SyncCallResult {
  httpStatus: number;
  bodyText: string;
}

export async function triggerSync(
  functionsUrl: string,
  apiKey: string,
  triggerSecret: string,
  connectionId: string | null,
): Promise<SyncCallResult> {
  const response = await fetch(`${functionsUrl}/sync`, {
    method: "POST",
    headers: {
      apikey: apiKey,
      [SYNC_TRIGGER_HEADER]: triggerSecret,
      "content-type": "application/json",
    },
    body: JSON.stringify(connectionId !== null ? { connection_id: connectionId } : {}),
  });
  return { httpStatus: response.status, bodyText: await response.text() };
}

interface SyncRunResponseBody {
  status: string;
  pagesFetched: number;
  connectionOutcomes: unknown;
  accessesClaimed: number;
}

// ---------------------------------------------------------------------------
// One run
// ---------------------------------------------------------------------------

/**
 * Runs the sync for one connection, or every active one when `connectionId`
 * is null, and prints the result. Resolves `true` only for a run recorded
 * `completed`; throws `RunSyncFailure` on a configuration error, a non-200
 * response or a body that is not JSON.
 */
export async function runSync(connectionId: string | null): Promise<boolean> {
  const functionsUrl = resolveFunctionsUrl();
  const apiKey = resolveApiKey();
  const triggerSecret = resolveTriggerSecret();

  console.log(
    `Wywołuję ${functionsUrl}/sync` +
      (connectionId
        ? ` dla połączenia ${connectionId}.`
        : " dla wszystkich aktywnych połączeń."),
  );

  const { httpStatus, bodyText } = await triggerSync(
    functionsUrl,
    apiKey,
    triggerSecret,
    connectionId,
  );

  if (httpStatus !== 200) {
    fail(`Synchronizacja odpowiedziała HTTP ${httpStatus}: ${bodyText}`);
  }

  let body: SyncRunResponseBody;
  try {
    body = JSON.parse(bodyText) as SyncRunResponseBody;
  } catch {
    fail(`Odpowiedź HTTP 200 nie jest poprawnym JSON-em: ${bodyText}`);
  }

  console.log(
    `Wynik: status=${body.status}, pobrane strony=${body.pagesFetched}, ` +
      `wykorzystane dostępy=${body.accessesClaimed}`,
  );
  console.log(JSON.stringify(body.connectionOutcomes));

  // A run can finish and still be recorded 'failed' (AC19, D1.7-C/D):
  // some connections succeeded, at least one did not. The caller surfaces
  // that to the shell exit code so it is not missed.
  return body.status === "completed";
}
