# 2026-09-18 — Three environments, and migrations in git are the only path to a schema

**Decision.** Local (containers on the laptop, disposable) → staging (a second Supabase project,
synthetic data) → production (the real one). Nothing reaches a schema except by a forward-only
migration file committed to git and replayed. Nobody edits a schema in the Supabase Studio, ever,
least of all on production.

**Why.** The migration files are the source of truth for the schema, and the only proof that they
are true is building a database from nothing, from those files alone, repeatedly. `supabase db reset`
does that locally in seconds for free. On a cloud database it cannot be done at all once real data is
in it — so it stops being done, the chain quietly stops being replayable, and that is discovered on
the day a new environment or a restore is needed, which is the day it is least affordable.

The local stack is not a copy of production. It is the only place where destroying the database is
allowed, which is what makes the RLS criteria (AC27, AC39) testable: proving that an unauthorised
caller reads nothing means attempting exactly that, and it does not belong near real data.

**It fits the free plans, verified 2026-09-18.** Supabase Free: "Limit of 2 active projects" — so
staging and production, with local costing no project at all. Vercel creates a preview deployment on
every push to a non-production branch on all plans including Hobby, and documents the
"preview branch for staging" workflow as available there; custom environments are Pro-only and are
not needed.

**Cost.** A container runtime on the laptop (OrbStack, below), and the discipline of never reaching
for the Studio to fix something quickly.

→ ZASADA: baza deweloperska w chmurze zawsze staje się pupilem — jedyna w swoim rodzaju, ręcznie
dłubana, nieodtwarzalna. Potrzebujesz miejsca, w którym wolno zabijać.
