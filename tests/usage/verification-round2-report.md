# #120 part A — round 2 independent verification

Date: 2026-10-17. Reviewed `b1e677b` (implementation) and `b812c1d` (round-2 brief), on `cloud/posthog-120a`.
Read AGENTS.md, the round-1 brief/report, implementation brief A1–A7, and usage-events.md §0/§2.
Only files under `tests/usage/` changed. No implementation edits, dependencies, commits or deployments.

## Verdicts

| Criterion | Verdict | Evidence |
|---|---|---|
| A1 — catalogue/sanitisation | **satisfied** | All existing `catalogue.test.ts` cases pass: the independently transcribed 19 events, all approved values of both filter count buckets, rejected raw integers/types/private strings, unknown keys and events. Reverting either counter to `INT` fails four tests. |
| A2 — privacy, including the SDK gate | **not satisfied** | Canonical HTTP(S) URL origin removal passes, including the revised recursive expectation and UUID-host regression. But the two new `scrub.test.ts:39–50` cases fail: absolute HTTPS URLs accepted by `new URL()` without `//` pass through unchanged, retaining the hostname, UUID, query and fragment. |
| Identity — named → unnamed and persisted previous member after reload | **satisfied** | Existing named → unnamed test passes. Both new `client.test.ts` fresh-module cases (`null` and whitespace name) restore the previous member's distinct id during mocked SDK init, then prove reset before queued capture, no identify call, and anonymous queued and subsequent events. The memory-only/reload mutation specifically fails these two tests. |

A3–A7 were not independently re-audited this round; their existing usage tests were rerun and pass. A8/live production remains outside part A.

## Remaining finding

`supabase/functions/_shared/usage/scrub.ts:35` recognises URLs only by `value.includes("://")`.
Both `https:finhub.example.invalid/transakcje/<invented-id>?q=private#private` and
`https:/finhub.example.invalid/transakcje/<invented-id>?q=private#private` are accepted by the installed
platform URL parser as absolute HTTPS URLs. Neither enters that branch or starts with `/`, so line 44
returns the complete input. `scrubCaptured()` preserves it in `$current_url`.

The new tests accept **either** `/transakcje/[id]` **or** `other`, directly following the decision; they do not
require a particular repair. Both fail against unchanged implementation. This is an adversarial pure-gate
failure, **not evidence that the SDK emitted such a URL in production**. All fixtures are invented.

The explicitly requested expectation change keeps every other original assertion: UUID absent, private query
text absent, and input unchanged. No other old expectation was changed or failing test removed.

## Adversarial cases

- Canonical app-origin and external-origin URLs → route only: pass.
- UUID hostname plus UUID path, HTTP port, credentials and query/fragment → route only; unknown route → `other`: pass.
- Recursive objects/arrays, SDK URL fields and initial person properties, no input mutation: pass.
- Absolute HTTPS URLs without the double slash: **two failures**, above.
- Reload with previous member restored from storage, null/blank name, queued event before start and direct event
  afterward: pass. Persistence is mocked; this is not a real-browser localStorage integration test.
- Existing catalogue/private-string smuggling, no-key, queue, automatic-capture and relay tests: pass.

## Verbatim requested output

Initial `npx vitest run tests/usage/` was 95/95 passing before the two additional URL probes. The final run below
includes the newly discovered failures. Its stdout/stderr is pasted verbatim (exit status added separately).

### `npx vitest run tests/usage/` — final

```text

 RUN  v4.1.11 /path/to/finhub

 ❯ tests/usage/scrub.test.ts (10 tests | 2 failed) 4ms
   × A2: every http(s) URL is reduced to a route or other, even without double slash: https:finhub.example.invalid/transakcje/11111111-2222-4333-8444-555555555555?q=private#private 2ms
   × A2: every http(s) URL is reduced to a route or other, even without double slash: https:/finhub.example.invalid/transakcje/11111111-2222-4333-8444-555555555555?q=private#private 0ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/usage/scrub.test.ts > A2: every http(s) URL is reduced to a route or other, even without double slash: https:finhub.example.invalid/transakcje/11111111-2222-4333-8444-555555555555?q=private#private
AssertionError: expected [ '/transakcje/[id]', 'other' ] to include 'https:finhub.example.invalid/transakc…'
 ❯ tests/usage/scrub.test.ts:47:41
     45|   const captured = { event: 'screen_viewed', properties: { $current_ur…
     46|   const result = scrubCaptured(captured);
     47|   expect(['/transakcje/[id]', 'other']).toContain(result?.properties.$…
       |                                         ^
     48|   expect(JSON.stringify(result)).not.toContain(UUID);
     49|   expect(JSON.stringify(result)).not.toContain('private');

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/2]⎯

 FAIL  tests/usage/scrub.test.ts > A2: every http(s) URL is reduced to a route or other, even without double slash: https:/finhub.example.invalid/transakcje/11111111-2222-4333-8444-555555555555?q=private#private
AssertionError: expected [ '/transakcje/[id]', 'other' ] to include 'https:/finhub.example.invalid/transak…'
 ❯ tests/usage/scrub.test.ts:47:41
     45|   const captured = { event: 'screen_viewed', properties: { $current_ur…
     46|   const result = scrubCaptured(captured);
     47|   expect(['/transakcje/[id]', 'other']).toContain(result?.properties.$…
       |                                         ^
     48|   expect(JSON.stringify(result)).not.toContain(UUID);
     49|   expect(JSON.stringify(result)).not.toContain('private');

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/2]⎯


 Test Files  1 failed | 7 passed (8)
      Tests  2 failed | 95 passed (97)
   Start at  16:29:19
   Duration  638ms (transform 51ms, setup 0ms, import 132ms, tests 67ms, environment 0ms)

Command exit status: 1
```

### `npm test` — final summary

```text
 Test Files  3 failed | 201 passed (204)
      Tests  4 failed | 2952 passed | 1 skipped (2957)
   Start at  16:29:54
   Duration  217.22s (transform 1.44s, setup 0ms, import 4.58s, tests 199.47s, environment 8ms)

Command exit status: 1
```

Final full-suite failure details, verbatim:

```text
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 4 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/backup-schedule/backup-schedule.test.ts > backup wrapper with isolated HOME and command stubs > fails after the configured short wait if Docker never answers
Error: Test timed out in 5000ms.
If this is a long-running test, pass a timeout value as the last argument or configure it globally with "testTimeout".
 ❯ tests/backup-schedule/backup-schedule.test.ts:159:3
    157|   });
    158|
    159|   it("fails after the configured short wait if Docker never answers", …
       |   ^
    160|     const f = fixture();
    161|     const result = run(f, { DOCKER_READY_AT: "999" });

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/4]⎯

 FAIL  tests/sync/eb-fetch.test.ts > AC28 and AC4 at the real HTTP boundary > writes only code/id/path on a bank 500, while retaining that response as raw
Error: spawnSync docker ENOBUFS
 ❯ edgeRuntimeLogs tests/sync/eb-fetch.test.ts:1414:10
    1412|
    1413| function edgeRuntimeLogs(): string {
    1414|   return execFileSync("docker", ["logs", "supabase_edge_runtime_FinHub…
       |          ^
    1415|     encoding: "utf8",
    1416|     stdio: ["ignore", "pipe", "pipe"],
 ❯ tests/sync/eb-fetch.test.ts:1018:24

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/4]⎯

 FAIL  tests/usage/scrub.test.ts > A2: every http(s) URL is reduced to a route or other, even without double slash: https:finhub.example.invalid/transakcje/11111111-2222-4333-8444-555555555555?q=private#private
AssertionError: expected [ '/transakcje/[id]', 'other' ] to include 'https:finhub.example.invalid/transakc…'
 ❯ tests/usage/scrub.test.ts:47:41
     45|   const captured = { event: 'screen_viewed', properties: { $current_ur…
     46|   const result = scrubCaptured(captured);
     47|   expect(['/transakcje/[id]', 'other']).toContain(result?.properties.$…
       |                                         ^
     48|   expect(JSON.stringify(result)).not.toContain(UUID);
     49|   expect(JSON.stringify(result)).not.toContain('private');

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[3/4]⎯

 FAIL  tests/usage/scrub.test.ts > A2: every http(s) URL is reduced to a route or other, even without double slash: https:/finhub.example.invalid/transakcje/11111111-2222-4333-8444-555555555555?q=private#private
AssertionError: expected [ '/transakcje/[id]', 'other' ] to include 'https:/finhub.example.invalid/transak…'
 ❯ tests/usage/scrub.test.ts:47:41
     45|   const captured = { event: 'screen_viewed', properties: { $current_ur…
     46|   const result = scrubCaptured(captured);
     47|   expect(['/transakcje/[id]', 'other']).toContain(result?.properties.$…
       |                                         ^
     48|   expect(JSON.stringify(result)).not.toContain(UUID);
     49|   expect(JSON.stringify(result)).not.toContain('private');

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[4/4]⎯
```

The two non-usage failures are not attributed to the round-2 changes. Rechecked only those two tests:
backup timeout passes alone; the sync test repeats `spawnSync docker ENOBUFS` at
`tests/sync/eb-fetch.test.ts:1414` while reading local edge-runtime logs. No tests were changed to hide them.

Command:
`npx vitest run tests/backup-schedule/backup-schedule.test.ts tests/sync/eb-fetch.test.ts -t 'fails after the configured short wait if Docker never answers|writes only code/id/path on a bank 500'`

```text
 Test Files  1 failed | 1 passed (2)
      Tests  1 failed | 1 passed | 106 skipped (108)
   Start at  16:33:53
   Duration  5.17s (transform 76ms, setup 0ms, import 107ms, tests 4.91s, environment 0ms)

Command exit status: 1
```

An earlier full run, before adding the two failing privacy probes, also failed:

```text
 Test Files  1 failed | 203 passed (204)
      Tests  1 failed | 2953 passed | 1 skipped (2955)
   Start at  16:25:54
   Duration  190.59s (transform 1.10s, setup 0ms, import 4.04s, tests 173.82s, environment 8ms)

Command exit status: 1
```

That failure was `tests/sync/eb-fetch.test.ts:856`, “accepts a lowercase trigger header with a publishable key and
claims once for three multi-page accounts”: expected endpoint order one/two/three versus actual one/three/two.
It did not repeat in the final full run. No assertion was relaxed. Full raw logs are retained under
`/private/tmp/finhub-120a-r2-{full,full-final,unrelated}.txt`.

## Mutation proof

`python3 tests/usage/mutate-round2.py` creates an allowlisted throwaway copy outside the repository, with installed
dependencies symlinked. No environment files or bank data copied. Every mutation is restored before the next;
SDK/network mocks remain active. It runs the catalogue, client and scrub tests (79 total), not database tests.

The final mutation baseline has 77 passes and the two genuine privacy failures. Kills count **only newly failing
baseline-passing tests**, never either existing failure. All seven mutants were caught; restored copy returns to
exactly the two baseline failures. Each newly passing added/changed URL or reload test was killed at least once.
The two new failing URL tests already fail against unmodified code and are not claimed as mutation kills.

| Deliberate mutation | Tests catching it (new failures) |
|---|---|
| `active_after: COUNT` → `INT` | filters_closed valid payload, invalid inputs, approved enums, raw-count refusal (4) |
| `filters_active: COUNT` → `INT` | search_settled equivalent four tests (4) |
| Restore URL origin concatenation | revised recursive expectation, UUID-host case, three new known-route URL cases (5) |
| Return URL pathname without templating | recursive, external/malformed, UUID-host and new detail/unknown-route cases (6) |
| Remove anonymous reset | named → unnamed and both fresh-module cases (3) |
| Initialise module identity as already anonymous (`null`) | both fresh-module cases, **without relying on the old same-page test** (2) |
| Move identity reset until after queue flush | existing queue test and both fresh-module queued-capture cases (3) |

Verbatim mutation summaries:

```text
baseline: exit=1, passed=77, failed=2
active-after-raw-count: exit=1, passed=73, failed=6
  Newly failing baseline-passing tests: 4
filters-active-raw-count: exit=1, passed=73, failed=6
  Newly failing baseline-passing tests: 4
url-retains-origin: exit=1, passed=72, failed=7
  Newly failing baseline-passing tests: 5
url-path-not-templated: exit=1, passed=71, failed=8
  Newly failing baseline-passing tests: 6
unnamed-reset-removed: exit=1, passed=74, failed=5
  Newly failing baseline-passing tests: 3
reload-memory-assumed-anonymous: exit=1, passed=75, failed=4
  Newly failing baseline-passing tests: 2
queued-events-before-identity-reset: exit=1, passed=74, failed=5
  Newly failing baseline-passing tests: 3
restored: exit=1, passed=77, failed=2
All 7 mutants caught; implementation copy restored. Artifacts: /private/tmp/finhub-120a-r2-mutations-hoe2_fnr
```

## Scope and safety

No unrequested round-2 implementation work found: exactly the declared three files changed in the implementation
commit (counter types, URL origin removal, and anonymous identity reset). No screen wiring, schema/auth changes,
new events or additional dependencies. Verifier additions are the regression tests, mutation runner, and this report.

Usage tests and mutants use invented values and mocked PostHog/fetch, without database/network access.
The requested full suites used the local test stack and invented bank stub. No live bank API, production service,
prohibited real-data path or credential directory was accessed. No secrets were printed.

Local public/private data and sequences were snapshotted before the first full run, restored between full runs,
and explicitly restored after all runs in a transaction with `SET LOCAL session_replication_role = replica` and
`psql -v ON_ERROR_STOP=1`. A fresh public/private data+sequence dump equals the original after removing only
pg_dump's random restrict/unrestrict tokens. Auth users are empty again; other internal auth schemas were not
compared. The local runtime logs were not reset.

```text
Local public/private data and sequence snapshot matches: True
transactions=0
accounts=0
auth_users=0
activity_log=433
```

`npx eslint tests/usage/client.test.ts tests/usage/scrub.test.ts` and `git diff --check` both exited 0 with no output.
Build, typecheck and e2e were not rerun in this narrow round-2 verification.

Does this step meet its criteria? No.
