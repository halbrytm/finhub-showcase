# 2026-09-18 — The toolchain, pinned deliberately against latest

**Decision.** Exact versions: Next 16.3.5, React 19.2.8, TypeScript 5.9.3, Vitest 4.1.11,
ESLint 9.39.5, the Supabase CLI as a devDependency (`supabase` 2.117.0) rather than a Homebrew
install. Container runtime: OrbStack 2.2.3, free for personal non-commercial use and listed by
Supabase among supported runtimes.

**React 19.2.8, not the newest 19.3.0**, because that is what `create-next-app@16.3.5` pins — the
combination Next was tested against is worth more than three patch versions.

**TypeScript 5.9.3, not 7.0.2.** TypeScript 7 is the compiler rewritten in Go. Whether the Next 16
toolchain works with it is unverified here, and day one of a build is the wrong time to debug a
compiler. **Vitest 4.1.11, not 5.0.1**, which was two weeks old.

**ESLint 9.39.5 — knowingly on an end-of-life major, and this one is debt rather than preference.**
npm reports 9.x as no longer supported, so 10.10.0 was tried first: `eslint-config-next@16.3.5`
declares `eslint: ">=9.0.0"`, but the `eslint-plugin-react` it bundles crashes on ESLint 10 with
`TypeError: contextOrFilename.getFilename is not a function` before linting a single file. A linter
that does not run is worth less than one without upstream security fixes, and it processes only our
own source. **Exit condition:** bump to ESLint 10 as soon as `eslint-config-next` ships a bundled
react plugin that runs on it; re-check when Next is next upgraded.

**Why the CLI is a devDependency.** The version travels with the repository instead of with the
laptop, so a fresh machine reproduces the same stack from `package.json` alone.

**Cost.** Three versions to revisit deliberately later rather than drifting onto them by accident.

**Update 2026-12-07 — versions moved, tested on the second machine first.** Next and eslint-config-next 16.5.0,
React 19.3.1, TypeScript 6.0.3 (no code change needed), Vitest 5.1.2 (with `clearMocks: false`, because 5 turned it on
by default); `npm audit` 0, down from 9. Shipped as 0202b76e after a green ship-check. Still held, each with its reason:

- **Playwright 1.64.1, not 1.65.2** — 1.65.2's WebKit 27.2 saw the Transakcje filter badge twice (`transakcje.spec.ts`
  AC10, strict mode): 2/8 failures, 5/12 with Next 16.4.5, 0/8 on 1.64.1. It carried no advisory; it returns after
  finding out whether WebKit 27.2 (future Safari) really draws the header twice or only the test sees it.
- **ESLint 9.39.5** — the exit condition above has not been met: `eslint-plugin-react` 7.37.5, bundled by
  `eslint-config-next` 16.5.0, still declares `eslint` up to `^9.7` (task 63 report).
- **TypeScript 7** — unchanged reasoning (the Go rewrite; not tried here).
- **Supabase CLI 2.122.1, not 3** — 3 sends `db push` and `migration list` to the local database unless given `--remote`,
  deprecates `--linked`, and asks consent (default no) before hosted writes. That breaks the production runbook, the
  unattended nightly backup and the agents' deny list, which matches `--linked` only. It moves in its own task that
  changes all three together.
- **postgres (the driver) 3.4.9, not 4** — 4 rejects rollback differently, infers parameter types server-side and drops
  `.array` from types two tests use; it moves with the CLI task.

**Update 2026-12-11 — Supabase CLI 3.5.0 and postgres 4.2.0 moved, tested on the second machine (tasks 64, 65).**
CLI 3 runs database commands against the local stack unless given `--remote`, so every production call now names it
(last, per the migration guide), reads carry `--read-only`, and the two unattended writes carry `--yes` on that call
alone: the backup's bookkeeping insert and the pending probe's `claim_connection_access` (it writes the PSD2 ledger,
so it is not a read). Never global consent (`SUPABASE_YES`). The agents' deny lists gained `--remote`, `--yes`,
`SUPABASE_YES`, the deprecated `--project-ref`/`--db-url`, `db dump`, and the two production-by-default scripts
(`npm run backup`, `probe:pending`); the last three closed gaps older than CLI 3, found in review. postgres 4: two tests
pass arrays instead of the removed `sql.array`, the bootstrap socket guard accepts the options form under the same
local-only rule (proved red once), `scripts/bootstrap-connection` keeps 3.x's malformed-URL refusal, and
`tests/postgres-driver/types.test.ts` pins `bigint`/`numeric` as exact strings. Not yet proven: a CLI 3 call through
the production route; the owner runs one read-only query and one
`npm run backup` in Terminal before the first nightly run (a new CLI binary can raise the keychain dialog, and a
launchd job waits on it).

**Update 2026-12-12 — Playwright 1.65.2 (WebKit 27.2) is back.** The 2/8 AC10 failures were the test's selector, not the
app: while React streams a Suspense boundary, a hidden copy (`div[hidden]#S:*`, same `data-filter-button`/`data-filter-count`)
coexists with the visible fallback for under a second, and `list-header.tsx` renders the filter link in both. AC10 now
waits for `toHaveCount(1)` of `[data-filter-button=…]` before its assertions (a `:visible` filter was tried and was not
enough: the hidden copy carries the live href). 40/40 green on webkit-iphone; the old locator failed 10/40 on the same
build, so the green proves something. Ship-check green on 8359487a. Lines 75/84/1281/1399/1407 of
`transakcje.spec.ts` use the same locator family; if one flakes after a browser bump, wait for count 1 first.

 to nie to samo pytanie. Sprawdza się obie rzeczy osobno, a kiedy
odpowiedzi są sprzeczne, wybór i jego warunek wyjścia trzeba zapisać — inaczej za pół roku wygląda
to jak zaniedbanie.
