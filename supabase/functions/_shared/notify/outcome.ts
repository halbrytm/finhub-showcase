/**
 * What a push service's answer means (#147 P1; spec .ai/specs/2026-10-24-push-notifications.md
 * AC6 and §8; brief .ai/review/push-p1-impl.md, "outcome.ts").
 *
 * - 201 / 202: sent (RFC 8030 §5: 201 Created; 202 Accepted when the service queues it).
 * - 404 / 410: gone — the subscription no longer exists; the caller deletes it (AC6, AC5a).
 * - 413: too large — the payload was refused for its size.
 * - 429 / 5xx: temporary — logged, never retried (spec §8: "send fails, logged; … not retried").
 * - anything else (400, 401, 403, 200, …): failed.
 *
 * Only the status is read: a push service's body is not trusted and not stored. A request that got
 * no answer at all (a network error, a timeout) is not a response and is not classified here.
 *
 * Dependency-free with no I/O (AGENTS.md, Conventions).
 */

export type PushOutcome = "sent" | "gone" | "too_large" | "temporary" | "failed";

export function classifyPushResponse(status: number): PushOutcome {
  if (status === 201 || status === 202) return "sent";
  if (status === 404 || status === 410) return "gone";
  if (status === 413) return "too_large";
  if (status === 429 || (status >= 500 && status <= 599)) return "temporary";
  return "failed";
}

/** True only for the answers after which the subscription must be deleted (AC6). */
export function shouldDeleteSubscription(outcome: PushOutcome): boolean {
  return outcome === "gone";
}
