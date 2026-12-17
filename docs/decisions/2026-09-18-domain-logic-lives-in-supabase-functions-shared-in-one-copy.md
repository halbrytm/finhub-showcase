# 2026-09-18 — Domain logic lives in `supabase/functions/_shared/`, in one copy for two runtimes

**Decision.** Normalisation, merchant derivation, the categorisation lookup, dedup and the access
budget are written as dependency-free TypeScript with no I/O, in `supabase/functions/_shared/`, with
explicit `.ts` import extensions. Vitest tests them directly from Node; the Edge Function imports
them natively in Deno; Next imports them when a screen needs them. The function entry point is a thin
wrapper that does I/O and nothing else.

**Why.** The spec's `Verify:` commands are all `npm test`, but the sync runs in Deno, not Node. Two
runtimes with one body of logic is a real problem and it belongs on day one, not at step 1.4 when it
is already woven through everything. Supabase documents the `_shared` folder as the place for code
shared between functions; importing from outside the functions root is **not** documented, so it is
not used. Explicit `.ts` extensions satisfy Deno and are tolerated by Vite.

**Proof before anything is built on it:** one shared module, imported by a Vitest test and by a Deno
function, both green. Until that runs this decision is a plan, not a fact.

**Cost.** Domain code sits in a path that reads as infrastructure. Accepted: the alternative is
either duplicating it or an undocumented import path.

→ ZASADA: najbardziej ryzykowny punkt integracji sprawdzasz w dniu pierwszym, na najmniejszym
możliwym przykładzie.
