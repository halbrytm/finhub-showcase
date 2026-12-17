# FinHub

A personal household-finance app: bank data pulled in automatically, categorised through a
merchant→category table, the month readable in under thirty seconds (brief: `.ai/specs/product-brief.md`).
Two users — the owner and Ewa — both with full view and edit access on shared household data (D14).
Polish UI. Reasons and incident history: `docs/agents-background.md` (a heading per section below).

## Status

**Phase 1 runs on production:** the owner's real data lives only in the production Supabase project. The
spec `.ai/specs/2026-09-16-eb-sync-and-history-import.md` is fully built. Current state and what is next:
`.ai/resume.md`.

**The local stack is a test environment and stays empty.** The suite and real data cannot share one
Postgres — a green test run once expired the real connection, spent 2 of 4 daily PSD2 accesses and
wrote invented rows into real accounts, and some tests assert on table-wide counts. `spike/` is a
throwaway Python spike and not a base for anything.

## Vocabulary

Agreed with the owner 2026-10-03. Replaces Release/Job/Phase/Step for new work; jobs 1–5 and their
step ids (`J5-1.1`) keep their names.

- **Cel** (goal) — one checkable sentence, one active at a time; a GitHub Milestone on `halbrytm/finhub`.
  A card with a hard date jumps the queue whatever the active goal.
- **Epik** (epic) — one spec in `.ai/specs/`, a parent issue on board #2; acceptance criteria, no step plan.
- **Task** — cut by `/cto` from a spec's ACs, sized to one 5-hour agent window including verification;
  a sub-issue of its epic. No phases: deploys are logged, not planned. `/cto` keeps a buffer of tasks
  ready to build (status "Gotowe do budowy"). **A task that adds or changes a screen is not "Gotowe do
  budowy" without a `/pm-cpo` frame or an explicit "no frame needed" from `/pm-cpo`.**
- **Runda** (round) — one verifier pass over a task; a "no" sends it to the next round.

## Stack

- TypeScript throughout. Next.js as a PWA, mobile first, Polish UI, on Vercel. Postgres on Supabase;
  Supabase Auth with two accounts by design (the owner and Ewa), both with full access, created out of
  band. Self-service sign-up is disabled — "authenticated" must never mean "anyone who registers".
- **Access is a membership row, never the word "authenticated".** Every RLS policy reads
  `public.is_household_member()`, true only for a caller with a row in `public.household_members`
  **and a session that passed TOTP (`aal2`)** — except `household_members_select_own`, which cannot
  call the function that reads its own table and carries the same two conditions inline. List
  `pg_policies` before claiming "every policy". That table is written out of band as `postgres`; no
  application role can write to it, so nobody provisions themselves. Closed sign-up sits on top; the
  policies do not depend on it. Production accounts: `docs/production.md` → "The app".
- **`[auth.email] enable_signup` must stay `true` in `supabase/config.toml`.** It is not a sign-up
  flag — the CLI maps it to `GOTRUE_EXTERNAL_EMAIL_ENABLED`, the whole email provider, sign-in
  included. Sign-up is closed by `[auth] enable_signup = false`. Reasoning in `docs/decisions.md`
  (2026-09-18); a test guards it in both directions.
- Enable Banking sync: a Supabase Edge Function, scheduled by pg_cron at 07:00, 13:00 and 20:00
  `Europe/Warsaw` — three of the four daily PSD2 accesses, one spare (brief D22). Not on Vercel cron
  (`docs/decisions.md`, 2026-09-16).
- Node 24 LTS (`node@24`, keg-only; `~/.zprofile` puts `/opt/homebrew/opt/node@24/bin` on PATH).
- Container runtime: OrbStack. Versions are pinned exactly in `package.json`; TypeScript and ESLint sit
  deliberately behind latest (`docs/decisions.md`, 2026-09-18).

## Layout

- `.ai/` — product state. `resume.md` is where a session starts (current state only); read
  `handoff.md` (the `/cto` ↔ `/pm-cpo` queue: actions only, three lines each, facts go elsewhere) at
  session start too. `specs/product-log.md` is the recent history (index on top), `specs/` holds
  specs, `design/` design prompts; `archive/` is cold history moved verbatim, not read at session start.
- `docs/` — `decisions.md` (index, one file per entry in `decisions/`), `production.md` (runbook, known
  traps), `bank-behaviour.md` (measured bank facts), `agent-routing.md`.
- `supabase/functions/_shared/` — **domain logic lives here**, not in `src/lib/` (Conventions).
- `src/` Next.js; `tests/` Vitest (`tests/**/*.test.ts`); `scripts/test-env/` the `pretest` step;
  `supabase/functions/<name>/index.ts` Deno entry points, I/O only, kept thin.
- `supabase/migrations/` — the schema. Forward-only, and the only path to a schema in any
  environment. Nobody edits a schema in the Studio. List tables with `pg_tables`. `activity_log` is written only by triggers.
- `spike/eb/` — code removed 2026-10-23. `raw/` and `report.md` may still exist on disk: gitignored
  real data, never opened.

## Conventions

- Code, comments, commits, specs and docs: English. UI copy and anything the owner reads
  in the running app: Polish.
- Money is never a float. Integer minor units (grosze) plus an ISO-4217 currency code.
- Dates and times are ISO-8601. Which date field is usable is per bank, not global (R04): Lazur fills
  `booking_date` and `transaction_date` on 100% of rows and `value_date` on 0%; Orbita the mirror
  image — `value_date` on 100%, `transaction_date` on 0% (`docs/bank-behaviour.md`). Resolve per bank, fall back to `booking_date`, and
  never assume one bank's shape is the standard.
- A transaction amount is unsigned. Direction lives in `credit_debit_indicator` (DBIT/CRDT).
  Never infer direction from the sign.
- **Domain logic goes in `supabase/functions/_shared/`, as dependency-free TypeScript with no
  I/O and explicit `.ts` import extensions.** One copy serves both runtimes: Deno in the Edge
  Function, Node under Vitest. The function's `index.ts` is a thin wrapper doing I/O and nothing
  else (`docs/decisions.md`, 2026-09-18).
- **The exception: a rule whose violation must be impossible, not merely unlikely, lives in the
  database.** A constraint over stored rows that two concurrent callers could otherwise both pass —
  the PSD2 access budget is the first one — is a `security definer` SQL function plus its privileges,
  with no TypeScript copy of the rule (`docs/decisions.md`, 2026-09-19). Where a spec's `Touches:`
  line says `src/lib/`, it predates this convention and `_shared` wins.
- **Browser support:** Safari on iPhone (both owners' phones) and current desktop Safari and Chrome. Baseline Widely
  available features need no fallback; a Newly available one only behind feature detection, with a fallback of ≤ 20
  lines and no dependency. **Before writing UI (HTML, CSS, client-side JS), look it up in Modern Web Guidance:**
  `npm run web:guide -- search "<2–5 words naming the UI pattern>"`, then `npm run web:guide -- retrieve "<id>"`; name
  the guide ids you applied in your report. The frame decides how a screen looks; a guide only decides how it is built.
  `/cto` runs `npm run web:scan` on a task that touched `src/` and judges each finding. Pinned at 1.0.0 with telemetry
  off — never `@latest`; a version bump is a dependency update (`docs/decisions.md`, 2026-11-14).
- Never write real account data into a tracked file. Raw API responses go to gitignored paths.
- **A commit that would break that rule is refused by `scripts/redaction-guard/`**, installed as a
  pre-commit hook by `npm install` (`core.hooksPath` → `scripts/git-hooks`). It blocks a staged
  change that adds a line containing any entry of a denylist kept at
  `~/.config/finhub/redact.txt` — outside the repository, because a list of the owner's real
  balances is itself a list of the owner's real balances — and it blocks a staged path under
  `spike/eb/raw/`, `spike/eb/report.md`, any `.xlsx` or `.csv` outside `tests/`, and any binary
  file, whose content it cannot check. It never prints what it matched, only where. Reasoning in
  `docs/decisions.md` (2026-09-21).
  **Never run it with the denylist path unset in a test or a demo** — the default resolves to the
  owner's real file. Set `FINHUB_REDACT_LIST` to a throwaway list every time.
  The escape hatch is git's own `--no-verify`, and using it is a decision, not a habit.

## Verification

**Whoever writes the code does not decide what "correct" means.** `/cto`, implementation and
verification are separate, fresh-context subagents; none continues another role's working session.
Role separation is the hard rule; vendor separation is the default (different blind spots): a Codex
`/cto` uses Claude for verification and a Claude `/cto` uses Codex, and two or all three roles may use
the same model only when the owner explicitly chooses that exception. Routing: `docs/agent-routing.md`.

**Two tiers, chosen by risk when /cto cuts a task** (`docs/decisions.md`, 2026-10-03): *full* — a fresh
verifier — for money, schema/RLS/triggers, the sync, auth, production scripts, the redaction guard and
anything that deletes data; *light* — /cto reads the diff, writes the AC tests itself, breaks the code once
and runs the suite — for everything else. In both, a round whose fix touches only the code a verifier's
failing tests exercise is re-checked by /cto running those tests, not by a new verifier run.

**The verifier's full contract is `.ai/review/verifier-contract.md`** — the single source of truth;
`scripts/verify/verify.sh` prepends it to every brief. Do not restate its rules here. The
non-negotiables: **the verifier changes files under `tests/` only**, writes tests from the
acceptance criterion's own words rather than from what the code does, never weakens or deletes a
failing test, never calls a real bank API or reads `~/.config/finhub/`, `~/.local/share/finhub/`,
`spike/eb/raw/`, `spike/eb/report.md` or `docs/Rachunki.xlsx`, and never softens a "no".

**Never `git add -A` while an implementing agent is running.** A commit made during a step sweeps
that step's half-finished files into a commit about something else, and they land without anyone
reading them — which is the one guarantee this whole arrangement exists to give. **Stage by path, always, and commit an agent's work only
in its own commit, after reading its diff.**

**Never deploy from a tree an agent is writing to.** `supabase functions deploy` bundles the files on
disk, committed or not, so a deploy while an implementer is running can ship its half-finished code
to production. Before handing the owner a deploy command: no agent running, and `git status
supabase/functions` clean.

**A screen is checked against its frame before it is pushed** (/cto ↔ /pm-cpo, 2026-10-06). The brief
carries the frame's values and pen.dev node ids — subagents cannot open the .pen file, so a PNG alone
is not a spec. After the verifier's yes, /cto takes screenshots from the production build with data
seeded from the frame's own content, every state the frame shows (`tests/e2e/screens.shots.spec.ts`,
opt-in via `FINHUB_SHOT_DIR`); /pm-cpo judges them against the frames: a build defect goes to /cto, a
deliberate deviation updates the frame. Only then push. A measuring e2e test is added only where a
defect actually shipped (`tests/e2e/home-cards-frame.spec.ts`), never a pixel diff against pen.dev.

Briefs live in `.ai/review/<step>.md` (see `BRIEF-TEMPLATE.md`), verdicts beside them, both
committed. Run with `npm run verify -- .ai/review/<step>.md`. `/cto` reads the diff and runs the
validation commands afterwards regardless of the verdict — a verdict is evidence, not a decision.

## Commands

- `npm run typecheck` (`next typegen && tsc --noEmit`) · `npm run lint` · `npm run build` ·
  `npm run dev` · `npm run check` (typecheck, lint and tests in one go).
- `npm run ship-check [-- <commit>]` — the whole suite (every unit test, then all of Playwright, each on a reset
  database) on one commit, stamped in `.git/ship-check/`. **The `pre-push` hook refuses a push to `main` without that
  stamp** (a documentation-only difference from a stamped commit is allowed); `--no-verify` only in an emergency, said
  aloud (`docs/decisions.md`, 2026-10-30).
- `npm test` — Vitest; one suite: `npm test -- <filter>`. A `pretest` step (`scripts/test-env/`) starts OrbStack and
  the local stack when they are down and prepares the edge-runtime container, so it is green on a clean checkout.
- **Docker runs on demand** (`docs/decisions.md`, 2026-11-13): `npm run db:start` brings OrbStack and the stack up
  (`npm test`, ship-check do it themselves); **`npm run db:stop` after work, when no agent or test runs** — it pins the
  backup's image, prunes unused images, stops this stack and quits OrbStack when nothing else runs. Never `docker
  system prune`, `--volumes`, `container prune`, or `docker rm` of another project's container (`*-backup-pin`).
  `db:reset` drops the local database and replays every migration from zero; run it often, it is the only proof the
  migration chain is replayable.
- `npm run db:restart` — `supabase stop && supabase start`. **Needed after any change to
  `supabase/config.toml`, and after any change under `supabase/functions/`:** `db:reset` does not
  recreate containers, so the tests would read a stale GoTrue or edge runtime.
- `npm run backup` — `scripts/production-backup/`: production `public` data through `gzip` into `age`
  (never unencrypted on disk). `FINHUB_BACKUP_DIR` and `FINHUB_BACKUP_PROJECT_REF`/`FINHUB_BACKUP_DB_URL`
  redirect it; every test must use them. **`--schema public` is load-bearing** — without it the dump
  includes `auth.users` and its password hashes (`docs/decisions.md`, 2026-09-21). There is
  deliberately no restore-into-production command.
- `FINHUB_CTO_VENDOR=codex|claude npm run verify -- <brief.md>` — a fresh commercial verifier writes
  its verdict beside the brief; it chooses the opposite vendor by default. The owner's explicit
  same-vendor exception is `FINHUB_ALLOW_SAME_MODEL_ROLES=1`; a Codex model via
  `FINHUB_CODEX_VERIFIER_MODEL` (`docs/agent-routing.md`).

## Rules

- Never commit secrets. The Enable Banking application id and private key live in
  `~/.config/finhub/`, outside the repository. Read them from there by path; never inline
  a key, never print one, never paste one into a chat or a log.
- Do not add a dependency without asking. Pin exact versions.
- Do not touch a bank's website or app directly. Every bank login happens in the bank's
  own screens, through the Enable Banking authorisation flow.
- The spike is read-only against the banks. No payment initiation, ever.
- **`.claude/settings.json` hard-denies the production-changing Supabase commands** (`db push`, `db query`,
  `db reset --remote` (including `--remote=…` and legacy `--linked`), `functions deploy`/`delete`, `config push`, `secrets set`, `migration repair`) for every
  agent; the owner runs them in his Terminal. `--remote`, `--yes` on Supabase commands and
  `SUPABASE_YES` are denied too. CLI 3 database commands default to local: the owner adds `--remote`
  last for production, `--read-only` for query reads, and answers the prompt for writes. Never set global consent.
  It allows `docker exec supabase_db_FinHubClaude psql -v ON_ERROR_STOP=1 …` — the local
  test database — without a prompt; use that, not a bare `psql` (not installed). (Owner, 2026-10-09.)
  Always with `-v ON_ERROR_STOP=1`: without it psql exits 0 after a failed statement, and an `&& git commit` behind it
  commits a broken script. To feed it a file, `docker exec -i … -f - < file`: without `-i` nothing reaches psql and it
  exits 0 with no output, which looks like an empty answer (2026-10-30).
- **Never run `supabase config push`.** `config.toml` describes the local stack; pushing it would turn
  off production's two-factor authentication, email confirmations and rate limit. Production auth
  settings are dashboard toggles. Other production traps: `docs/production.md`.
- **A task for the second machine is queued by /cto, never by the owner.** /cto writes the brief at
  `.ai/work/<slug>.md` and runs `scripts/work/queue.sh <slug>` itself (from a session on the owner's Mac; it pushes only
  to the `work` remote). The owner's only step is running `finhub-pracuj` on Ewa's Mac, in the Devid Code account. Do
  not hand him `queue.sh` or `run.sh` to type (owner, 2026-12-11: he had to explain this again). `docs/second-machine.md`.

# Compact instructions

Claude Code compacts a long idle session by itself (2.1.314); the summary is all the next turn knows. It must keep,
verbatim where they are names or ids: every agent or session still running (id, task, tree or worktree it writes to);
every step waiting on the owner (a Terminal command, a migration not yet pushed, a phone check); commits made but not
pushed, and whether ship-check stamped them; the owner's standing constraints from this session, in his words; the
plan's next step, so it is started without asking.

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
