#!/usr/bin/env node
/**
 * Local trigger for a sync run (spec §7.1, AC35, D1.7-E).
 *
 * All of the sync's own logic lives in the deployed Edge Function
 * (supabase/functions/sync/, supabase/functions/_shared/eb/syncRun.ts);
 * this script duplicates none of it. It sends the same request the
 * scheduled path (phase 4) would — the same two gates apply unchanged
 * (D1.7-E): the platform gate (a project apikey Supabase itself checks)
 * and this deployment's own X-Finhub-Sync-Trigger secret — plus an
 * optional `connection_id` in the JSON body, so the owner can trigger one
 * bank from his laptop without touching the others.
 *
 * "Subject to AC15" (D1.7-F): the access budget is claimed inside the
 * function, in its own short, already-committed transaction, exactly as
 * it is for the scheduled path. This script makes no database call of
 * its own and no separate claim — a connection whose budget is exhausted
 * is refused by the function itself, the same way regardless of who
 * called it, and this script never even reaches a bank when that happens.
 *
 * Usage:
 *   node scripts/run-sync/index.ts [--connection-id <id>]
 *
 * With no --connection-id, every active connection is synced — the same
 * request shape the scheduled path (phase 4) will eventually send.
 *
 * Configuration, all by environment variable — following
 * scripts/bootstrap-connection/index.ts's pattern: a sensible local
 * default where one exists, an explicit, un-invented value everywhere
 * else:
 *
 *   FINHUB_SYNC_FUNCTIONS_URL — the deployed function's own base URL.
 *     Defaults to the local Supabase stack
 *     (http://127.0.0.1:54321/functions/v1, matching `supabase status`'s
 *     own FUNCTIONS_URL there). Set this to reach anything else.
 *
 *   FINHUB_SYNC_API_KEY — the apikey this Supabase project's own gateway
 *     checks before any request reaches the function at all (public by
 *     design once issued — docs/decisions.md, 2026-09-19 — but specific
 *     to a deployment, so no value is invented here; locally it is
 *     `supabase status -o json`'s PUBLISHABLE_KEY). Required.
 *
 *   SYNC_TRIGGER_SECRET — this deployment's own trigger secret, the exact
 *     value `supabase secrets set` writes into the function's own
 *     environment (see supabase/functions/_shared/eb/callerAuth.ts).
 *     Required. Never a bank credential, and never read from a
 *     credentials directory outside the repository — this secret has
 *     nothing to do with Enable Banking.
 *
 * I/O only: this script has no domain logic of its own to be dependency-
 * free about, only a CLI, three environment reads, and one HTTP call. The
 * reads, the call and the printed result live in `./run.ts`, which the
 * connection bootstrap reuses for a new connection's first sync.
 */
import { RunSyncFailure, runSync } from "./run.ts";

function fail(message: string): never {
  throw new RunSyncFailure(message);
}

// ---------------------------------------------------------------------------
// CLI arguments
// ---------------------------------------------------------------------------

export interface Args {
  connectionId: string | null;
}

export function parseArgs(argv: readonly string[]): Args {
  let connectionId: string | null = null;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--connection-id") {
      const value = argv[++i];
      if (!value) fail("--connection-id wymaga wartości.");
      connectionId = value;
    } else if (arg?.startsWith("--connection-id=")) {
      const value = arg.slice("--connection-id=".length);
      if (!value) fail("--connection-id wymaga wartości.");
      connectionId = value;
    } else {
      fail(
        `Nieznany argument: "${arg}".\n` +
          "Użycie: node scripts/run-sync/index.ts [--connection-id <id>]",
      );
    }
  }

  return { connectionId };
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const completed = await runSync(args.connectionId);
  // A run recorded anything but 'completed' (AC19, D1.7-C/D) fails the
  // shell exit code, so it is not missed by whoever — or whatever — ran
  // this script.
  if (!completed) {
    process.exitCode = 1;
  }
}

main().catch((error) => {
  if (error instanceof RunSyncFailure) {
    console.error(error.message);
  } else {
    console.error("Nieoczekiwany błąd:", error);
  }
  process.exitCode = 1;
});
