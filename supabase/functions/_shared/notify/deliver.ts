/**
 * Delivering decided notifications (#150 P4; spec .ai/specs/2026-10-24-push-notifications.md §6, §7,
 * §8, AC5a, AC6, AC18, AC20, AC21; brief .ai/review/push-p4-impl.md, "Build" 1). Who gets what is
 * `decide.ts`'s; this is the order of the writes and sends around it, with every piece of I/O behind a
 * port — the shape of `_shared/eb/syncRun.ts` — so the Edge Function stays I/O only and the order is
 * reachable from Vitest. Written for the scheduled checks; the sync's sender (P3) can reuse it.
 *
 * For each notification, in the order given:
 *   1. AC21: the global switch is read; off → nothing more is claimed or sent in this delivery.
 *   2. The "once" guard FIRST (§6): `claimOccurrence` inserts (member, kind, occurrence key) into
 *      `notification_sent` with `on conflict do nothing`; only a row this call inserted goes on. A
 *      second check, or two concurrent ones, finds the key taken and sends nothing.
 *   3. The member's subscriptions are read then (not earlier), so a device removed meanwhile is not in
 *      the list (AC5a). Each endpoint must pass `isAllowedPushEndpoint` (https `*.push.apple.com`,
 *      plus the exact origins of `extraOrigins`, which only a local test environment sets).
 *   4. Before each send the switch and the subscription's row are read again (as P1's test send does,
 *      round 2): off → stop everything; row gone → skip it (AC5a).
 *      #154: where the caller supplies `mayStartSend` (the sync), it is read before the claim, before
 *      each request is built and again immediately before each `post`; false stops the delivery. An
 *      occurrence already claimed when it stops stays claimed and is not sent this time — the same
 *      outcome as a send with no answer (§8: logged, not retried).
 *   5. The answer: 201/202 → `last_success_at` stamped; 404/410 → the subscription deleted (AC6);
 *      anything else, or no answer → counted and logged by status only; never retried (§8).
 *
 * A failure of any step — a port that throws, a payload that cannot be built — is logged and counted,
 * and the next notification goes on; `deliver` itself never throws (AC20's spirit: a send never
 * breaks the run that called it). Logs carry an event name, a kind, a status and counts — never an
 * endpoint, a key, a body, a user id or an occurrence key.
 *
 * Dependency-free with no I/O of its own (AGENTS.md, Conventions).
 */
import type { Notification } from "./decide.ts";
import { isAllowedPushEndpoint, parseOrigin } from "./hosts.ts";
import { classifyPushResponse, shouldDeleteSubscription } from "./outcome.ts";
import { buildNotificationPayload } from "./payload.ts";
import { buildPushRequest, importVapidPrivateJwk, type PushRequest, type Urgency, type VapidKeys } from "./webpush.ts";

/**
 * RFC 8030 TTL of a scheduled notification, in seconds: how long the push service keeps it for a
  * phone that is offline. The spec names none; /cto chose 24 h (2026-10-25) so a phone off overnight still
 * gets the morning's notifications — kept as the one constant to change.
 */
export const SEND_TTL_SECONDS = 86_400;

/** RFC 8030 urgency: the test send's, for the same reason. */
export const SEND_URGENCY: Urgency = "normal";

/** A `public.push_subscriptions` row, as far as sending reads it. */
export interface StoredSubscription {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}

export interface DeliveryPorts {
  /** `public.notifications_enabled()` (AC21): false when the switch is off or its row is missing. */
  notificationsEnabled(): Promise<boolean>;
  /**
   * `insert into notification_sent (user_id, kind, occurrence_key) … on conflict do nothing`: true
   * only when this call inserted the row.
   */
  claimOccurrence(notification: Pick<Notification, "userId" | "kind" | "occurrenceKey">): Promise<boolean>;
  /** The member's subscriptions, read now, in a stable order. */
  listSubscriptions(userId: string): Promise<StoredSubscription[]>;
  /** Whether the subscription's row still exists. */
  subscriptionExists(subscriptionId: string): Promise<boolean>;
  /** Sends the request; the push service's HTTP status, or `null` when there was no answer. */
  post(request: PushRequest): Promise<number | null>;
  deleteSubscription(subscriptionId: string): Promise<void>;
  /** Stamps the subscription's `last_success_at`. */
  stampSuccess(subscriptionId: string): Promise<void>;
  now(): Date;
  /** One log line. `detail` carries kinds, statuses and counts only. */
  log(event: string, detail?: Record<string, string | number | boolean>): void;
  /**
   * #154 D6: false once no new send may start (the sync: past 140 s of its run, before the 150 s
   * kill). Read before each notification is claimed (so no new occurrence is claimed once time is
   * up), before each request is built, and immediately before each `post`; false stops the
   * delivery there. Absent (the scheduled checks): no time limit.
   */
  mayStartSend?(): boolean;
}

/** What sending needs besides the ports: the VAPID key pair and contact, and test-only origins. */
export interface DeliveryConfig {
  vapid: VapidKeys;
  /** The VAPID `sub` claim: a `mailto:` contact. */
  subject: string;
  /** Exact origins allowed besides the push services (`hosts.ts`): a local listener, in tests only. */
  extraOrigins: readonly string[];
}

/** A delivery that cannot start: the message names what is missing, never a value. */
export class DeliveryConfigError extends Error {}

/**
 * The delivery configuration from the function's environment: `VAPID_PRIVATE_JWK` (the JSON JWK
 * `scripts/vapid-keys/` writes and the owner sets as a function secret), `VAPID_SUBJECT` (a
 * `mailto:` contact) and `NOTIFY_EXTRA_PUSH_ORIGINS` — comma-separated exact origins for a local
 * test listener, which production never sets. Throws `DeliveryConfigError` on a missing or invalid
 * key or subject; an extra-origins entry that is not an exact origin is refused as well, so a typo
 * in a test environment is loud rather than silently matching nothing.
 */
export async function deliveryConfigFrom(env: {
  vapidPrivateJwk: string | undefined;
  vapidSubject: string | undefined;
  extraOrigins: string | undefined;
}): Promise<DeliveryConfig> {
  if (env.vapidPrivateJwk === undefined || env.vapidPrivateJwk.trim() === "") {
    throw new DeliveryConfigError("VAPID_PRIVATE_JWK is not set");
  }
  let jwk: unknown;
  try {
    jwk = JSON.parse(env.vapidPrivateJwk);
  } catch {
    throw new DeliveryConfigError("VAPID_PRIVATE_JWK is not JSON");
  }
  let vapid: VapidKeys;
  try {
    vapid = await importVapidPrivateJwk(jwk);
  } catch {
    throw new DeliveryConfigError("VAPID_PRIVATE_JWK is not a P-256 private JWK");
  }
  const subject = env.vapidSubject ?? "";
  if (!/^mailto:\S+$/.test(subject)) throw new DeliveryConfigError("VAPID_SUBJECT is not a mailto: contact");
  const extraOrigins: string[] = [];
  if (env.extraOrigins !== undefined && env.extraOrigins.trim() !== "") {
    for (const entry of env.extraOrigins.split(",").map((part) => part.trim())) {
      if (parseOrigin(entry) === null) {
        throw new DeliveryConfigError("NOTIFY_EXTRA_PUSH_ORIGINS holds an entry that is not an exact origin");
      }
      extraOrigins.push(entry);
    }
  }
  return { vapid, subject, extraOrigins };
}

/** What one delivery did, in counts. */
export interface DeliveryTally {
  /** Notifications given. */
  decided: number;
  /** Newly inserted into `notification_sent` (each was then sent to the member's devices). */
  claimed: number;
  /** Already in `notification_sent`: sent by an earlier check, so nothing was sent now. */
  alreadySent: number;
  /** Push requests answered 201/202. */
  sent: number;
  /** Subscriptions deleted after a 404/410. */
  gone: number;
  /** Answered 413. */
  tooLarge: number;
  /** Answered 429 or 5xx. */
  temporary: number;
  /** Any other answer. */
  failed: number;
  /** No answer at all (a network error, a timeout). */
  noAnswer: number;
  /** An endpoint not on the allow-list, or a subscription a request could not be built for. */
  refused: number;
  /** A step that threw; that notification went no further. */
  errors: number;
  /** The global switch was found off; nothing after that point was claimed or sent. */
  switchedOff: boolean;
}

function emptyTally(decided: number): DeliveryTally {
  return {
    decided,
    claimed: 0,
    alreadySent: 0,
    sent: 0,
    gone: 0,
    tooLarge: 0,
    temporary: 0,
    failed: 0,
    noAnswer: 0,
    refused: 0,
    errors: 0,
    switchedOff: false,
  };
}

/** Claims and sends each notification once (see the file header). Never throws. */
export async function deliver(
  notifications: readonly Notification[],
  ports: DeliveryPorts,
  config: DeliveryConfig,
): Promise<DeliveryTally> {
  const tally = emptyTally(notifications.length);

  everyNotification: for (const notification of notifications) {
    const { kind } = notification;
    try {
      if (!(await ports.notificationsEnabled())) {
        tally.switchedOff = true;
        break;
      }
      if (ports.mayStartSend !== undefined && !ports.mayStartSend()) {
        ports.log("notify: out of time, sends stopped", { kind });
        break;
      }
      if (!(await ports.claimOccurrence(notification))) {
        tally.alreadySent += 1;
        continue;
      }
      tally.claimed += 1;

      const payload = buildNotificationPayload(
        notification.payload.body,
        notification.payload.path,
        notification.payload.kind ?? kind,
      );
      const subscriptions = await ports.listSubscriptions(notification.userId);

      for (const subscription of subscriptions) {
        if (!isAllowedPushEndpoint(subscription.endpoint, config.extraOrigins)) {
          tally.refused += 1;
          ports.log("notify: endpoint refused", { kind });
          continue;
        }
        // Read again just before the send: the switch (AC21) and the row (AC5a).
        if (!(await ports.notificationsEnabled())) {
          tally.switchedOff = true;
          break everyNotification;
        }
        if (!(await ports.subscriptionExists(subscription.id))) continue;
        if (ports.mayStartSend !== undefined && !ports.mayStartSend()) {
          ports.log("notify: out of time, sends stopped", { kind });
          break everyNotification;
        }

        let request: PushRequest;
        try {
          request = await buildPushRequest({
            subscription,
            payload,
            vapid: config.vapid,
            subject: config.subject,
            ttlSeconds: SEND_TTL_SECONDS,
            urgency: SEND_URGENCY,
            now: ports.now(),
          });
        } catch {
          tally.refused += 1;
          ports.log("notify: request not built", { kind });
          continue;
        }

        // #154 D6: read again immediately before the send — building the request (signing,
        // encrypting) is asynchronous and can itself cross the limit. The occurrence stays claimed:
        // like a send the push service never answered (§8: logged, not retried), this one is not
        // sent this time, and a second send of the same occurrence is never risked.
        if (ports.mayStartSend !== undefined && !ports.mayStartSend()) {
          ports.log("notify: out of time, sends stopped", { kind });
          break everyNotification;
        }

        const status = await ports.post(request);
        if (status === null) {
          tally.noAnswer += 1;
          ports.log("notify: no answer", { kind });
          continue;
        }
        const outcome = classifyPushResponse(status);
        if (shouldDeleteSubscription(outcome)) {
          await ports.deleteSubscription(subscription.id);
          tally.gone += 1;
          ports.log("notify: subscription gone, deleted", { kind, status });
          continue;
        }
        if (outcome === "sent") {
          tally.sent += 1;
          await ports.stampSuccess(subscription.id);
          continue;
        }
        if (outcome === "too_large") tally.tooLarge += 1;
        else if (outcome === "temporary") tally.temporary += 1;
        else tally.failed += 1;
        ports.log("notify: send not accepted", { kind, status });
      }
    } catch {
      tally.errors += 1;
      ports.log("notify: delivery step failed", { kind });
    }
  }

  return tally;
}
