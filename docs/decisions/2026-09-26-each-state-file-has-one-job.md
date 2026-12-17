# 2026-09-26 — Each state file has one job, and the decision journal is an index

**Decision.** The files every session reads first stay small by construction: `.ai/resume.md` holds
the present only and is rewritten, never appended; `.ai/handoff.md` holds actions of at most three
lines; history goes to `.ai/specs/product-log.md` (older entries to `.ai/archive/`); measured bank
facts to `docs/bank-behaviour.md`; production knowledge to `docs/production.md`; and
`docs/decisions.md` is an index with one file per entry in `docs/decisions/`.

**Why.** By 2026-09-26 a /cto session started by reading ~270 kB (~65k tokens), an implementer
~150 kB, because the resume and the queue were appended to like journals. The cost was not only
tokens: 26 open-looking queue items were already solved or superseded — among them "TOP PRIORITY:
tests and real data share one database", solved five days earlier — and `AGENTS.md`, which agents
read as law, still said the move to production lay ahead. After the split: ~125 kB for /cto,
~80 kB for an implementer. Everything moved was moved verbatim and checked line by line.

**Cost.** A reader who needs a decision's reasoning opens one more file. New entries follow the
header of `docs/decisions.md`. Reversible at any time by concatenating the files.
