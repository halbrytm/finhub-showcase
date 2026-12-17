# AGENTS.md — background, incidents and long explanations

Moved verbatim out of `AGENTS.md` on 2026-10-29 (from commit 1a154e6), at the owner's request, so that the file
every session and every subagent loads stays small. Nothing here is a rule that `AGENTS.md` lacks: each
passage below is the original text of a paragraph or bullet that `AGENTS.md` now states in a shorter form.
Where the original text still contains a rule, the rule survives in `AGENTS.md`; if the two ever disagree,
`AGENTS.md` wins. Read this file when you need the reason, the history or the detail behind a rule, not to
learn the rules. Headings follow the sections of `AGENTS.md`.

## Intro (before the first heading)

A personal household-finance app: pulls bank transactions and balances in automatically,
categorises them through a merchant→category table without asking twice, and makes the month
readable in under thirty seconds (brief: `.ai/specs/product-brief.md`). Two users — the owner and Ewa — both
with full view and edit access on shared household data (D14). Polish UI.

## Status

**Phase 1 runs on production:** Lazur syncs three times a day (07:00, 13:00, 20:00 Polish time), and the
owner's real data lives only in the production Supabase project (since 2026-09-21). The spec
`.ai/specs/2026-09-16-eb-sync-and-history-import.md` is fully built (every step ticked). Current state and
what is next: `.ai/resume.md`.

## Vocabulary

Agreed with the owner 2026-10-03 (`.ai/archive/product-log-2026-10-01-to-23.md`); Polish terms are what he uses. Replaces
Release/Job/Phase/Step for new work; jobs 1–5 and their step ids (`J5-1.1`) keep their names.

- **Cel** (goal) — one checkable sentence, one active at a time; a GitHub Milestone on `halbrytm/finhub`
  (Arkusz zamknięty · Płynnie jak natywna · Budżet 2027 · Raporty). A card with a hard date jumps the
  queue whatever the active goal (#48 before the Orbita re-authorisation, 2026-12-28).

- **Epik** (epic) — one spec in `.ai/specs/`; a parent issue on board #2. A spec carries acceptance
  criteria and no step plan.

- **Task** — cut by `/cto` from a spec's ACs, sized to one 5-hour agent window including verification
  (a hypothesis: calibrate on the first epic); a sub-issue of its epic. No phases: deploys are logged,
  not planned. `/cto` keeps a buffer of tasks ready to build (status "Gotowe do budowy").
  **A task that adds or changes a screen is not "Gotowe do budowy" without a `/pm-cpo` frame or an
  explicit "no frame needed" from `/pm-cpo`** (owner, 2026-10-04, after #71 was built without frames).

## Stack

- Language: TypeScript throughout. The Python spike is throwaway and not a base for anything.

- App: Next.js as a PWA, mobile first, Polish UI, deployed on Vercel.

- Data: Postgres on Supabase. Auth: Supabase Auth, two accounts by design (the owner and Ewa; both exist on
  production, Ewa's since 2026-10-03), both with full access. Self-service sign-up is disabled — "authenticated" must never mean
  "anyone who registers". Both accounts are created out of band.

- Enable Banking sync: a Supabase Edge Function, scheduled by pg_cron three times a day at 07:00,
  13:00 and 20:00 Polish local time (`Europe/Warsaw`, following CET/CEST, all year) — the owner's
  choice (brief D22), three of the four daily PSD2 accesses without the user present, one spare.
  Not on Vercel cron, which is once a day on the free plan. Reasoning in `docs/decisions.md`.

- Toolchain installed 2026-09-16: Homebrew 7.0.2, Node 24.21.0 LTS (`node@24`, keg-only —
  `~/.zprofile` puts `/opt/homebrew/opt/node@24/bin` on PATH), npm 11.19.0.

- Container runtime: OrbStack 2.2.3 (2026-09-18). The local Supabase stack is 12 containers and
  about 2.2 GB of RAM, measured.

- Application versions are pinned exactly in `package.json`. Reasoning for the two that sit
  deliberately behind latest — TypeScript and ESLint — is in `docs/decisions.md`.

## Layout

- `.ai/` — product state. `resume.md` is where a session starts (current state only),
  `specs/product-log.md` is the recent history, `specs/` holds feature specs, `design/` holds design
  prompts. `archive/` holds cold history, moved verbatim — not read at session start.

- `.ai/handoff.md` — the queue between `/cto` and `/pm-cpo`. Read it at the start of a session.
  Actions only, three lines each; facts go to the files below.

- `docs/decisions.md` — the decision journal: an index, one file per entry in `docs/decisions/`.
  Every choice that would be expensive to reverse.

- `docs/production.md` — the production runbook: what runs, where its secrets are, known traps.

- `docs/bank-behaviour.md` — measured facts about what the banks send, each with how it was measured.

- `src/` — the Next.js application (App Router).

- `supabase/migrations/` — the schema. Forward-only, and the only path to a schema in any
  environment. Nobody edits a schema in the Studio. Twenty-eight tables (`pg_tables`, 2026-10-09): spec §6's eight household tables,
  plus `household_members`, `connection_accesses`, `backups`, `merchant_settings` (step 3.5a),
  `activity_log` (job 1 step 2.1; written only by triggers) and `closed_months` (job 1 step 4.3; the
  month lock), job 2's `member_seen`, `transaction_cleared`, `member_profiles` and `transaction_comments`,
  job 3's `banner_dismissals`, `manual_items`/`manual_balances` (#70), `account_uploads` (#76),
  `pairing_settings`/`transaction_pairs`/`transaction_pair_members`/`transaction_pair_breaks` (#78/#85), and the
  split's `transaction_split_parts` and `split_save_requests` (#90; the latter never stores a row — its
  trigger is the owner-run write path).

- `scripts/test-env/` — the `pretest` step. Exists so `npm test` is green from a clean checkout.

- `supabase/functions/_shared/` — **domain logic lives here**, not in `src/lib/`. See Conventions.

- `supabase/functions/<name>/index.ts` — Deno entry points. I/O only, kept thin.

- `tests/` — Vitest tests, collected as `tests/**/*.test.ts`.

- `spike/eb/` — the Enable Banking spike's code was removed 2026-10-23 (owner; it is in git history, and Dependabot
  flagged its old `urllib3` pin). `raw/` and `report.md` may still exist on disk: gitignored real data, never opened.

## Conventions

- Dates and times are ISO-8601. Which date field is usable is per bank, not global (R04):
  Lazur fills `booking_date` and `transaction_date` on 100% of rows and `value_date` on 0%;
  Orbita is the mirror image — `value_date` on 100%, `transaction_date` on 0%. Verified
  2026-09-16 over 1789 Lazur + 12 Orbita transactions. Resolve per bank, fall back to
  `booking_date`, and never assume one bank's shape is the standard.

- **Domain logic goes in `supabase/functions/_shared/`, as dependency-free TypeScript with no
  I/O and explicit `.ts` import extensions.** One copy serves both runtimes: Deno in the Edge
  Function, Node under Vitest — which is what lets `npm test` verify the sync at all. The
  function's `index.ts` is a thin wrapper doing I/O and nothing else. Proven end to end
  2026-09-18; reasoning in `docs/decisions.md`.

- **The exception: a rule whose violation must be impossible, not merely unlikely, lives in the
  database.** `_shared` is for computation over payloads. A constraint over stored rows that two
  concurrent callers could otherwise both pass — the PSD2 access budget is the first one — is a
  `security definer` SQL function plus its privileges, with no TypeScript copy of the rule. In the
  application it would be advisory; in the database it is enforced. Measured, not argued:
  `docs/decisions.md`, 2026-09-19. Where a spec's `Touches:` line says `src/lib/`, it predates this
  convention and `_shared` wins.

- **A commit that would break that rule is refused by `scripts/redaction-guard/`**, installed as a
  pre-commit hook by `npm install` (`core.hooksPath` → `scripts/git-hooks`). It blocks a staged
  change that adds a line containing any entry of a denylist kept at
  `~/.config/finhub/redact.txt` — outside the repository, because a list of the owner's real
  balances is itself a list of the owner's real balances — and it blocks a staged path under
  `spike/eb/raw/`, `spike/eb/report.md`, any `.xlsx` or `.csv` outside `tests/`, and any binary
  file, whose content it cannot check. It never prints what it matched, only where. Built after
  `/cto` leaked a real balance into a brief on 2026-09-20; reasoning in `docs/decisions.md`.
  **Never run it with the denylist path unset in a test or a demo** — the default resolves to the
  owner's real file. Set `FINHUB_REDACT_LIST` to a throwaway list every time.
  The escape hatch is git's own `--no-verify`, and using it is a decision, not a habit.

## Verification

**Whoever writes the code does not decide what "correct" means.** `/cto`, implementation and
verification are separate, fresh-context subagents; none continues another role's working session.
Different model vendors are preferred because they bring different blind spots, but are not a hard
requirement: two or all three roles may use the same model only when the owner explicitly chooses
that exception. Without it, a Codex `/cto` uses Claude for verification and a Claude `/cto` uses
Codex. Role separation is the hard rule; vendor separation is the default. Model-level routing and
the paused local-model experiment are documented in `docs/agent-routing.md`.

**The verifier's full contract is `.ai/review/verifier-contract.md`** — the single source of truth,
ported in full from the Claude verifier's system prompt so that changing vendor changes the model
and nothing else. `scripts/verify/verify.sh` prepends it to every brief, so it cannot be skipped or
summarised away. Do not restate its rules here; a second copy is a copy that drifts.

The non-negotiables, because they must survive even a careless invocation: **the verifier changes
files under `tests/` only**, writes tests from the acceptance criterion's own words rather than
from what the code does, never weakens or deletes a failing test, never calls a real bank API or
reads `~/.config/finhub/`, `~/.local/share/finhub/` (the owner's real Sosna and bond exports, and the
local archive), `spike/eb/raw/`, `spike/eb/report.md` or `docs/Rachunki.xlsx`, and never softens a "no".

**Never `git add -A` while an implementing agent is running.** A commit made during a step sweeps
that step's half-finished files into a commit about something else, and they land without anyone
reading them — which is the one guarantee this whole arrangement exists to give. It happened on
2026-09-21: 816 lines of step 1.7 went into a commit about a different decision entirely. Nothing
was pushed, so it was unpicked and remade. **Stage by path, always, and commit an agent's work only
in its own commit, after reading its diff.**

**Never deploy from a tree an agent is writing to.** `supabase functions deploy` bundles the files on
disk, committed or not, so a deploy while an implementer is running can ship its half-finished code
to production. Before handing the owner a deploy command: no agent running, and `git status
supabase/functions` clean. On 2026-09-29 step 4.4 was deployed while the 3.5a implementer was
working in the same tree; it had not reached the function files yet — luck, checked afterwards.

**A screen is checked against its frame before it is pushed** (agreed /cto ↔ /pm-cpo, 2026-10-06, after Home's
cards shipped far from frame E5). The brief carries the frame's values and pen.dev node ids — subagents cannot
open the .pen file, so a PNG alone is not a spec. After the verifier's yes, /cto takes screenshots from the
production build with data seeded from the frame's own content, every state the frame shows
(`tests/e2e/screens.shots.spec.ts`, opt-in via `FINHUB_SHOT_DIR`); /pm-cpo judges them against the frames: a build
defect goes to /cto, a deliberate deviation updates the frame. Only then push. A measuring e2e test is added only
where a defect actually shipped (`tests/e2e/home-cards-frame.spec.ts`), never a pixel diff against pen.dev.

## Commands

- `npm run typecheck` — `next typegen && tsc --noEmit`

- `npm run lint` — ESLint

- `npm test` — Vitest. A single suite: `npm test -- <filter>`. A `pretest` step
  (`scripts/test-env/`) runs first and, only if the edge-runtime container is missing
  `EB_APP_ID`/`EB_PRIVATE_KEY_PEM`/`EB_BASE_URL`, generates a throwaway RSA key, points
  `EB_BASE_URL` at `tests/sync/eb-fetch.test.ts`'s in-process bank stub, and restarts the
  local stack — so the real Edge Function tests are green on a clean checkout with no manual
  step. A no-op once that environment is in place.

- `npm run build` — production build

- `npm run db:restart` — `supabase stop && supabase start`. **Needed after any change to
  `supabase/config.toml`, and after any change under `supabase/functions/`.** `db:reset` restarts
  the containers without recreating them, so an auth setting changed in the file never reaches
  GoTrue, and an edited Edge Function never reaches the edge runtime — the tests then read a stale
  container and report, identically and repeatedly, results from code that is no longer on disk.
  Cost real diagnostic time twice, at steps 1.4 and 1.6.

- `npm run backup` — `scripts/production-backup/`: streams the production project's `public` data
  through `gzip` into `age` (never unencrypted on disk), verifies it decrypts back to a complete
  dump, places it atomically, rotates to 8 recent plus 12 monthly, and records the run in
  `public.backups`. `FINHUB_BACKUP_DIR` and `FINHUB_BACKUP_PROJECT_REF`/`FINHUB_BACKUP_DB_URL`
  redirect it; every test must use them. **`--schema public` is load-bearing** — without it the dump
  includes `auth.users` and its password hashes (`docs/decisions.md`, 2026-09-21). There is
  deliberately no restore-into-production command.

- `npm run check` — typecheck, lint and tests in one go.

- `FINHUB_CTO_VENDOR=codex|claude npm run verify -- <brief.md>` — starts a fresh commercial verifier
  against a brief and writes its verdict beside it. It chooses the opposite vendor by default; the
  owner's explicit same-vendor exception is `FINHUB_ALLOW_SAME_MODEL_ROLES=1`. A Codex verifier may
  select a model with `FINHUB_CODEX_VERIFIER_MODEL`; see `docs/agent-routing.md`.

- `npm run dev` — the app on localhost.

## Rules

- **`.claude/settings.json` hard-denies the production-changing Supabase commands** (`db push`, `db query`,
  `db reset --remote` (including `--remote=…` and legacy `--linked`), `functions deploy`/`delete`, `config push`, `secrets set`, `migration repair`) for every
  agent; the owner runs them in his Terminal. `--remote`, `--yes` on Supabase commands and
  `SUPABASE_YES` are denied too. CLI 3 database commands default to local: the owner adds `--remote`
  last for production, `--read-only` for query reads, and answers the prompt for writes. Never set global consent.
  It allows `docker exec supabase_db_FinHubClaude psql -v ON_ERROR_STOP=1 …` — the local
  test database — without a prompt; use that, not a bare `psql` (not installed). (Owner, 2026-10-09.)
  Always with `-v ON_ERROR_STOP=1`: without it psql exits 0 after a failed statement, and an `&& git commit` behind it
  commits a broken script (an owner-SQL check, 2026-10-14).
