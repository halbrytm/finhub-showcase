# 2026-09-19 — "Verbatim" admits no size cap, and the verifier overruled /cto to say so

**Decision.** Every response the sync actually receives is stored in `raw_payloads` before anything
is derived from it — a refusal as much as a page of transactions, and a body that is not valid JSON
as much as one that is. A non-JSON body is wrapped as `{ raw_text }` because the column is `jsonb`,
but nothing is truncated. `raw_payloads.http_status` records what the response's status was, so a
later step never has to guess whether a stored row is a page or a refusal by sniffing its shape.

**How this was arrived at, which is the part worth keeping.** The first implementation discarded
non-2xx bodies entirely; the verifier caught it, because AC4 says "any response" and `/cto` had read
the diff without noticing. `/cto` then specified an 8 KB cap on non-JSON bodies, to stop an
unbounded error page becoming an unbounded row — and the verifier **refused that too**, pointing out
that AC4 states no size exception and that the cap bounded nothing real: `response.text()` has
already pulled the whole body into memory before any truncation happens, so the cap protected
storage only, at the price of losing the most evidence exactly when a failure was unusual enough to
produce a large body. The cap was removed. The unbounded-growth question belongs to the retention
decision already queued in `.ai/handoff.md`, not to quietly discarding evidence.

**Why `http_status` is `not null` with no default.** A default of `200` on the table that is the
permanent record of what the bank said would mean any future insert that forgets the status silently
records "the bank said OK". Three pre-existing test fixtures had to be updated to state a status
instead; one of them now pretends to be a stored refusal, which is a better fixture than it was.

→ ZASADA: kontrola, która nie może zakwestionować tego, kto ją zlecił, nie jest kontrolą, tylko
  potwierdzeniem. Wartość drugiego vendora zmaterializowała się dokładnie tu — odrzucił decyzję
  opisaną w briefie jako „decyzja /cto, nie do podważania", i miał rację.
