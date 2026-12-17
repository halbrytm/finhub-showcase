#!/usr/bin/env node
/**
 * #147 P1: the owner's test send (spec .ai/specs/2026-10-24-push-notifications.md §7, §12; brief
 * .ai/review/push-p1-impl.md, "The owner's test send").
 *
 * Usage:
 *   FINHUB_NOTIFY_DB_URL=<postgres-url> FINHUB_VAPID_SUBJECT=mailto:<contact> \
 *     node scripts/notify-test/index.ts --user <uuid> [--force-test]
 *
 * Sends one example of each of the five kinds — (a) new rows, (b) something broke, (c) a deadline,
 * (e) a large spend, (f) the month is ready — with invented content marked „TEST”, to every
 * subscription of the member `--user` names, and prints counts only (never an endpoint, a key or a
 * body).
 *
 * - The database URL comes only from FINHUB_NOTIFY_DB_URL (no default). The connection is expected
 *   to run as `postgres`, which reads `push_subscriptions` and calls the two `service_role`
 *   functions of 20261025110000.
 * - The VAPID private key is read by path from ~/.config/finhub/vapid.json (FINHUB_VAPID_DIR
 *   overrides the directory; every test must set it) and never printed.
 * - The VAPID `sub` contact comes only from FINHUB_VAPID_SUBJECT, a `mailto:` URI (no default).
 * - AC21: refuses while `public.notifications_enabled()` is false, unless `--force-test`; and
 *   re-reads the switch before EACH send, so a switch turned off mid-run stops every later send
 *   (counts printed, exit 1). `--force-test` overrides both checks.
 * - AC5a: before EACH send, re-reads whether the subscription row still exists; a row deleted
 *   meanwhile (a member turning the device off) gets nothing more.
 * - Only endpoints of an allowed push service are called (`_shared/notify/hosts.ts`: https and
 *   `*.push.apple.com`); FINHUB_NOTIFY_EXTRA_HOSTS adds exact origins, comma-separated
 *   (`http://127.0.0.1:54999`), for a local test listener. Any other endpoint is refused without a
 *   request and without being printed, and counted under „Nieprawidłowe lub niedozwolone
 *   subskrypcje”.
 * - Refuses a `--user` who is not a household member (`notification_settings_effective()` has no
 *   row for them).
 * - AC6: a 404 or 410 deletes that subscription, and nothing more is sent to it (AC5a). A 201/202
 *   stamps its `last_success_at`. 413, 429/5xx and any other answer are counted, never retried.
 * - Writes nothing to `notification_sent` (a test is not an occurrence) and ignores the member's
 *   per-kind switches (a test of delivery, not of who gets what — that is P3/P4).
 *
 * I/O only: encryption, VAPID, payload and outcome rules live in supabase/functions/_shared/notify/.
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import postgres from "postgres";
import { formatTransactionAmount } from "../../supabase/functions/_shared/money.ts";
import { isAllowedPushEndpoint, parseOrigin } from "../../supabase/functions/_shared/notify/hosts.ts";
import { classifyPushResponse, shouldDeleteSubscription, type PushOutcome } from "../../supabase/functions/_shared/notify/outcome.ts";
import { buildNotificationPayload } from "../../supabase/functions/_shared/notify/payload.ts";
import { buildPushRequest, importVapidPrivateJwk, type PushRequest, type VapidKeys } from "../../supabase/functions/_shared/notify/webpush.ts";

const USAGE = "Użycie: node scripts/notify-test/index.ts --user <uuid> [--force-test]";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** RFC 8030 TTL for a test message: an hour is enough for a phone that is asleep. */
const TEST_TTL_SECONDS = 3600;
const REQUEST_TIMEOUT_MS = 15_000;

class TestSendRefusal extends Error {}

function refuse(message: string): never {
  throw new TestSendRefusal(message);
}

interface Args {
  userId: string;
  forceTest: boolean;
}

function parseArgs(argv: readonly string[]): Args {
  let userId: string | undefined;
  let forceTest = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--user" && userId === undefined && argv[i + 1] !== undefined) {
      userId = argv[++i]!;
      if (!UUID.test(userId)) refuse(`--user musi być identyfikatorem UUID. ${USAGE}`);
    } else if (arg === "--force-test" && !forceTest) {
      forceTest = true;
    } else {
      refuse(`Nieprawidłowe argumenty. ${USAGE}`);
    }
  }
  if (userId === undefined) refuse(`Brak --user. ${USAGE}`);
  return { userId: userId.toLowerCase(), forceTest };
}

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value.trim() === "") refuse(`Brak ${name}. Nic nie wysłano.`);
  return value;
}

/** FINHUB_NOTIFY_EXTRA_HOSTS: comma-separated exact origins. Unset = none; blank or malformed = refused. */
function extraOrigins(): string[] {
  const value = process.env.FINHUB_NOTIFY_EXTRA_HOSTS;
  if (value === undefined) return [];
  const entries = value.split(",").map((entry) => entry.trim());
  if (entries.some((entry) => parseOrigin(entry) === null)) {
    refuse(
      "FINHUB_NOTIFY_EXTRA_HOSTS: każdy wpis musi być pełnym adresem źródła (np. http://127.0.0.1:54999), " +
        "rozdzielonym przecinkami. Nic nie wysłano.",
    );
  }
  return entries;
}

function vapidKeyPath(): string {
  const override = process.env.FINHUB_VAPID_DIR;
  if (override !== undefined && override.trim() === "") refuse("FINHUB_VAPID_DIR jest ustawione, ale puste.");
  const directory = override === undefined ? join(homedir(), ".config", "finhub") : resolve(override);
  return join(directory, "vapid.json");
}

async function readVapidKeys(path: string): Promise<VapidKeys> {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    refuse(`Nie można odczytać klucza VAPID: ${path}. Nic nie wysłano.`);
  }
  try {
    return await importVapidPrivateJwk(JSON.parse(text));
  } catch {
    refuse(`Plik ${path} nie zawiera prawidłowego klucza VAPID (JWK P-256). Nic nie wysłano.`);
  }
}

/** One example per kind (spec §4.2's bodies, invented content, marked „TEST”); paths are the app's. */
function examples(): { kind: string; body: string; path: string }[] {
  return [
    {
      kind: "new_rows",
      body:
        `TEST · 3 nowe: Sklep Przykładowy ${formatTransactionAmount("DBIT", 8640, "PLN")}, ` +
        `Stacja Przykładowa ${formatTransactionAmount("DBIT", 25000, "PLN")} i 1 więcej · 1 bez kategorii`,
      path: "/transakcje?bez=1",
    },
    { kind: "broken", body: "TEST · Bank Przykładowy: dane nieaktualne od 26 godz.", path: "/wiecej/polaczenia" },
    { kind: "deadline", body: "TEST · Zgoda Bank Przykładowy wygasa za 14 dni (31.12)", path: "/wiecej/polaczenia" },
    {
      kind: "large_spend",
      body: `TEST · Duży wydatek: ${formatTransactionAmount("DBIT", 150000, "PLN")} · Sklep Przykładowy`,
      path: "/transakcje",
    },
    { kind: "month_ready", body: "TEST · Wrzesień gotowy do zamknięcia", path: "/miesiac" },
  ];
}

type Tally = Record<PushOutcome | "no_answer" | "invalid_subscription", number>;

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const dbUrl = requiredEnv("FINHUB_NOTIFY_DB_URL");
  const subject = requiredEnv("FINHUB_VAPID_SUBJECT");
  if (!/^mailto:\S+$/.test(subject)) refuse("FINHUB_VAPID_SUBJECT musi być adresem mailto:. Nic nie wysłano.");
  const allowedExtra = extraOrigins();
  const vapid = await readVapidKeys(vapidKeyPath());
  const payloads = examples().map((example) => buildNotificationPayload(example.body, example.path));

  // Driver notices are off: they can carry stored values or connection details.
  const sql = postgres(dbUrl, { max: 1, onnotice: () => {} });
  const tally: Tally = { sent: 0, gone: 0, too_large: 0, temporary: 0, failed: 0, no_answer: 0, invalid_subscription: 0 };
  let subscriptionCount = 0;
  let sending = false;
  let switchedOff = false;
  try {
    const [switchRow] = await sql<{ enabled: boolean }[]>`select public.notifications_enabled() as enabled`;
    if (switchRow?.enabled !== true && !args.forceTest) {
      refuse(
        "Wysyłanie powiadomień jest wyłączone (private.notify_settings). Nic nie wysłano. " +
          "Aby mimo to wysłać test, dodaj --force-test.",
      );
    }
    const member = await sql`select 1 from public.notification_settings_effective() where user_id = ${args.userId}`;
    if (member.length === 0) refuse("Ten użytkownik nie jest członkiem gospodarstwa. Nic nie wysłano.");

    const subscriptions = await sql<{ id: string; endpoint: string; p256dh: string; auth: string }[]>`
      select id, endpoint, p256dh, auth from public.push_subscriptions
      where user_id = ${args.userId}
      order by created_at, id
    `;
    subscriptionCount = subscriptions.length;
    sending = true;

    everySubscription: for (const subscription of subscriptions) {
      // Not an allowed push service: no request, and the endpoint is never printed.
      if (!isAllowedPushEndpoint(subscription.endpoint, allowedExtra)) {
        tally.invalid_subscription += 1;
        continue;
      }
      for (const payload of payloads) {
        // Re-read before every send: the switch (AC21) and whether the row still exists (AC5a).
        const [state] = await sql<{ enabled: boolean; present: boolean }[]>`
          select
            public.notifications_enabled() as enabled,
            exists (select 1 from public.push_subscriptions where id = ${subscription.id}) as present
        `;
        if (state?.enabled !== true && !args.forceTest) {
          switchedOff = true;
          break everySubscription;
        }
        if (state?.present !== true) break; // deleted meanwhile: nothing more goes to it

        let request: PushRequest;
        try {
          request = await buildPushRequest({
            subscription,
            payload,
            vapid,
            subject,
            ttlSeconds: TEST_TTL_SECONDS,
            urgency: "normal",
            now: new Date(),
          });
        } catch {
          tally.invalid_subscription += 1;
          break;
        }

        let status: number;
        try {
          const response = await fetch(request.url, {
            method: request.method,
            headers: request.headers,
            body: request.body,
            redirect: "manual",
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
          });
          status = response.status;
          await response.body?.cancel();
        } catch {
          tally.no_answer += 1;
          continue;
        }

        const outcome = classifyPushResponse(status);
        if (shouldDeleteSubscription(outcome)) {
          await sql`delete from public.push_subscriptions where id = ${subscription.id}`;
          tally.gone += 1; // counted once the delete has happened, so the count is what was stored
          break; // AC5a: nothing more goes to a deleted subscription.
        }
        tally[outcome] += 1;
        if (outcome === "sent") {
          await sql`update public.push_subscriptions set last_success_at = now() where id = ${subscription.id}`;
        }
      }
    }
  } catch (error) {
    // A failure after sending began (a lost connection, a refused write) still reports what was sent
    // and deleted so far: those writes are committed one statement at a time.
    if (sending) {
      console.error("Wysyłka testowa przerwana w trakcie. Dotąd:");
      printTally(subscriptionCount, tally);
    }
    throw error;
  } finally {
    await sql.end({ timeout: 5 });
  }

  printTally(subscriptionCount, tally);
  if (switchedOff) {
    console.error("Wysyłanie powiadomień wyłączono w trakcie testu. Kolejnych powiadomień nie wysłano.");
    process.exitCode = 1;
  }
}

function printTally(subscriptionCount: number, tally: Tally): void {
  console.log(`Subskrypcje: ${subscriptionCount}`);
  console.log(`Wysłane: ${tally.sent}`);
  console.log(`Usunięte subskrypcje (404/410): ${tally.gone}`);
  console.log(`Za duże (413): ${tally.too_large}`);
  console.log(`Chwilowe błędy (429/5xx): ${tally.temporary}`);
  console.log(`Inne odmowy: ${tally.failed}`);
  console.log(`Bez odpowiedzi: ${tally.no_answer}`);
  console.log(`Nieprawidłowe lub niedozwolone subskrypcje: ${tally.invalid_subscription}`);
}

main().catch((error: unknown) => {
  console.error(
    error instanceof TestSendRefusal ? error.message : "Wysyłka testowa przerwana; szczegóły błędu ukryto, aby chronić dane.",
  );
  process.exitCode = 1;
});
