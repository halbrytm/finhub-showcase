/**
 * Wraps a response body that did not parse as JSON, so it can still be
 * stored in `raw_payloads.payload` (a `jsonb` column) — AC4 says every
 * response is persisted **verbatim** before anything is derived from it,
 * with no size exception, and that includes a non-2xx refusal or an
 * unexpected non-JSON body (an HTML error page from a proxy, for
 * instance), not only a well-formed 2xx.
 *
 * "Verbatim" bends only in shape, never in size: `jsonb` cannot hold
 * arbitrary text byte-for-byte the way the column holds a real JSON
 * response, so a non-JSON body is wrapped as `{ raw_text }` instead of
 * being rejected outright — but the text inside that wrapper is the whole
 * body, always. There is deliberately no cap. An earlier version of this
 * module capped `raw_text` at 8 KB on the theory that an unbounded body
 * could put an unbounded blob into the database; that was wrong on two
 * counts. First, `response.text()` has already read the entire body into
 * memory before this function ever sees it, so a cap here bounds nothing
 * about memory or the network — it only throws away evidence after the
 * cost of receiving it has already been paid. Second, and worse: it
 * guarantees that the one record kept of an unusual failure is incomplete
 * exactly when the failure was unusual enough to produce a large body —
 * the case this record matters most for. How much of that grows unbounded
 * over time is a storage question, tracked in `.ai/handoff.md`'s retention
 * item, not something to solve by silently discarding part of what the
 * bank actually sent.
 */

export interface RawTextPayload {
  raw_text: string;
}

export function toRawTextPayload(text: string): RawTextPayload {
  return { raw_text: text };
}
