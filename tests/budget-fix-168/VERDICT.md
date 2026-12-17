# #168 — verifier verdict: NO

Reviewed implementation commit `dee88aa` on combined tree `47648b8`. Contract: `.ai/review/fix-168-impl.md` R1–R5 and the verification brief's explicit expansions. No implementation, migration, config, spec or client file was changed by this verifier. All added artifacts are under `tests/`; the pre-existing `.ai/cloud/product-audit.md` was left untouched.

## Finding F1: the empty-year condition is broader than the contract (R2/R3)

`src/lib/budget/data.ts:206–207,226` derives `previousYearEmpty` from the result of `readTransactions`. That reader applies `visibleTransactions` (`src/lib/transakcje/data.ts:219–232`), whose predicate is `status = BOOK OR hold_state = pending` (`src/lib/transakcje/visibility.ts:27–28`). A year containing only an **expired HOLD** is therefore treated as empty even though it contains a transaction.

Reproduction uses one invented transaction on December 31 of Y−1, no Y−1 plan, and three edited cells in Y. For category modes in both directions, both Drobne modes and refund-on, the call returns `{ok:true}` with **no confirmation** and also with **stale `confirmedOverwrites:999`**. R2 requires the previous behaviour to remain; the brief's R3 explicitly requires W4 not to be bypassed in a year with transactions. Expected outcomes are respectively `confirm` and `overwrites-changed`, each with count 3. This is not an authorization bypass or newly observed loss of amounts: it is an unintended extension of the keep-months branch and a W4/prefill regression.

The identical ten tests pass against pre-fix `data.ts` and `edit.ts` from `dee88aa^`, swapped **only in a disposable external copy**. Thus this is a measured behavioural regression, not a guessed previous behaviour.

The contract says **no transactions at all**, not **no visible transactions**. If the latter was intended, it needs an explicit product/contract decision; this verifier has not silently substituted it.

## Per-criterion verdicts

| Criterion | Verdict | Evidence |
|---|---|---|
| R1 | **satisfied** | `budget-fix-168.test.ts:88–150`: five operations × edited/un-edited × nine confirmation values; all twelve complete month rows compared using independent SQL, including amount, refund, currency and both flags. New setting stored; Y+1 and nonempty approved baseline unchanged; fresh-state retry succeeds without BU052 loop. |
| R2 | **not satisfied** | `budget-fix-168.test.ts:195–207`: expired-HOLD tests expect `confirm`/`overwrites-changed`, receive `{ok:true}`. Booked December-only data, January lower boundary and a previous plan with no transactions all preserve normal prefill/W4 (`:166–194,209–220`); RPC basis race still refuses stale confirmation (`:222–234`). |
| R3 | **not satisfied** | Same retained tests with `confirmed=999`: Y−1 contains one transaction but stale confirmation succeeds. Server-side authority itself is present, and forged client `previousYearEmpty`/`keepMonths` fields do not defeat W4 for visible data (`:173–180`); the source classifier is wrong for the broader contract. |
| R4 | **satisfied** | Commit diff contains only the two implementation/server modules and two briefs; no screen, client or UI copy change. Setting-success paths verified by persisted settings assertions. |
| R5 | **satisfied** | Commit diff has no migration. `budget-fix-168-diff-files.log` and `budget-fix-168-reviewed.diff`. |

## Commands and verbatim output

### Final targeted suite (exit 1)

`npm test -- budget-fix-168`

```text

> finhub@0.1.0 pretest
> node scripts/test-env/index.ts


> finhub@0.1.0 test
> vitest run budget-fix-168


 RUN  v4.1.12 /path/to/finhub

 ❯ tests/budget-fix-168.test.ts (172 tests | 10 failed) 36141ms
     × average: an expired HOLD is still a transaction, not an empty Y−1; confirmed=undefined 243ms
     × average: an expired HOLD is still a transaction, not an empty Y−1; confirmed=999 220ms
     × last_year: an expired HOLD is still a transaction, not an empty Y−1; confirmed=undefined 218ms
     × last_year: an expired HOLD is still a transaction, not an empty Y−1; confirmed=999 222ms
     × drobne-average: an expired HOLD is still a transaction, not an empty Y−1; confirmed=undefined 206ms
     × drobne-average: an expired HOLD is still a transaction, not an empty Y−1; confirmed=999 209ms
     × drobne-last_year: an expired HOLD is still a transaction, not an empty Y−1; confirmed=undefined 197ms
     × drobne-last_year: an expired HOLD is still a transaction, not an empty Y−1; confirmed=999 199ms
     × refund: an expired HOLD is still a transaction, not an empty Y−1; confirmed=undefined 199ms
     × refund: an expired HOLD is still a transaction, not an empty Y−1; confirmed=999 202ms

⎯⎯⎯⎯⎯⎯ Failed Tests 10 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/budget-fix-168.test.ts > #168 R2/R3 with source data: exact arithmetic and W4 still enforced > average: an expired HOLD is still a transaction, not an empty Y−1; confirmed=undefined
 FAIL  tests/budget-fix-168.test.ts > #168 R2/R3 with source data: exact arithmetic and W4 still enforced > last_year: an expired HOLD is still a transaction, not an empty Y−1; confirmed=undefined
 FAIL  tests/budget-fix-168.test.ts > #168 R2/R3 with source data: exact arithmetic and W4 still enforced > drobne-average: an expired HOLD is still a transaction, not an empty Y−1; confirmed=undefined
 FAIL  tests/budget-fix-168.test.ts > #168 R2/R3 with source data: exact arithmetic and W4 still enforced > drobne-last_year: an expired HOLD is still a transaction, not an empty Y−1; confirmed=undefined
 FAIL  tests/budget-fix-168.test.ts > #168 R2/R3 with source data: exact arithmetic and W4 still enforced > refund: an expired HOLD is still a transaction, not an empty Y−1; confirmed=undefined
AssertionError: expected { ok: true } to deeply equal { ok: false, reason: 'confirm', …(1) }

- Expected
+ Received

  {
-   "ok": false,
-   "overwrites": 3,
-   "reason": "confirm",
+   "ok": true,
  }

 ❯ tests/budget-fix-168.test.ts:206:40
    204|     const before=await months(target(op)), setting=await settings(targ…
    205|     // R2/R3 say transactions, not visible/counted ones; old W4 behavi…
    206|     expect(await invoke(op,confirmed)).toEqual({ok:false,reason:confir…
       |                                        ^
    207|     expect(await months(target(op))).toEqual(before); expect(await set…
    208|   });

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/10]⎯

 FAIL  tests/budget-fix-168.test.ts > #168 R2/R3 with source data: exact arithmetic and W4 still enforced > average: an expired HOLD is still a transaction, not an empty Y−1; confirmed=999
 FAIL  tests/budget-fix-168.test.ts > #168 R2/R3 with source data: exact arithmetic and W4 still enforced > last_year: an expired HOLD is still a transaction, not an empty Y−1; confirmed=999
 FAIL  tests/budget-fix-168.test.ts > #168 R2/R3 with source data: exact arithmetic and W4 still enforced > drobne-average: an expired HOLD is still a transaction, not an empty Y−1; confirmed=999
 FAIL  tests/budget-fix-168.test.ts > #168 R2/R3 with source data: exact arithmetic and W4 still enforced > drobne-last_year: an expired HOLD is still a transaction, not an empty Y−1; confirmed=999
 FAIL  tests/budget-fix-168.test.ts > #168 R2/R3 with source data: exact arithmetic and W4 still enforced > refund: an expired HOLD is still a transaction, not an empty Y−1; confirmed=999
AssertionError: expected { ok: true } to deeply equal { ok: false, …(2) }

- Expected
+ Received

  {
-   "ok": false,
-   "overwrites": 3,
-   "reason": "overwrites-changed",
+   "ok": true,
  }

 ❯ tests/budget-fix-168.test.ts:206:40
    204|     const before=await months(target(op)), setting=await settings(targ…
    205|     // R2/R3 say transactions, not visible/counted ones; old W4 behavi…
    206|     expect(await invoke(op,confirmed)).toEqual({ok:false,reason:confir…
       |                                        ^
    207|     expect(await months(target(op))).toEqual(before); expect(await set…
    208|   });

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/10]⎯


 Test Files  1 failed (1)
      Tests  10 failed | 162 passed (172)
   Start at  16:27:02
   Duration  36.32s (transform 71ms, setup 0ms, import 118ms, tests 36.14s, environment 0ms)

```

### Pre-fix control (exit 0)

`node tests/budget-fix-168-mutate.mjs --prior-regression`

Full current-versus-pre-fix output: `budget-fix-168-prior.log`. Verbatim pre-fix result:

```text


 RUN  v4.1.12 /private/tmp/finhub-168-mutation-PoxpMQ


 Test Files  1 passed (1)
      Tests  10 passed | 162 skipped (172)
   Start at  16:28:20
   Duration  1.85s (transform 68ms, setup 0ms, import 108ms, tests 1.68s, environment 0ms)


REGRESSION CONFIRMED: current source fails; identical tests pass on pre-fix data.ts/edit.ts.
```

### Independent full suite (exit 1)

`npm test`

This run loaded the original 162-test file before the ten additional boundary regressions were added. It did **not** establish a green full suite: `tests/iskra-1/push.test.ts` failed its cleanup hook, separately from #168. No cause is inferred and no unrelated test was changed. Complete output: `budget-fix-168-full.log`. Verbatim failure and totals:

```text
⎯⎯⎯⎯⎯⎯ Failed Suites 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/iskra-1/push.test.ts [ tests/iskra-1/push.test.ts ]
Error: Hook timed out in 10000ms.
If this is a long-running hook, pass a timeout value as the last argument or configure it globally with "hookTimeout".
 ❯ tests/iskra-1/push.test.ts:40:1
     38|   await sql`update private.notify_settings set enabled=true`;
     39| });
     40| afterAll(async () => {
       | ^
     41|   if (sql) {
     42|     if (wasEnabled !== undefined) await sql`update private.notify_sett…

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯


 Test Files  1 failed | 358 passed (359)
      Tests  6121 passed | 1 skipped (6122)
   Start at  16:15:22
   Duration  639.99s (transform 2.57s, setup 0ms, import 9.24s, tests 608.09s, environment 13ms)

```

### Typecheck and lint (exit 0 each)

`npm run typecheck` and `npm run lint`:

```text

> finhub@0.1.0 typecheck
> next typegen && tsc --noEmit

Generating route types...
✓ Types generated successfully

> finhub@0.1.0 lint
> eslint


/path/to/finhub/tests/push-p4/decide.test.ts
  311:21  warning  '_closed' is assigned a value but never used  @typescript-eslint/no-unused-vars

/path/to/finhub/tests/split-s2/figures.test.ts
  156:88  warning  '_raw' is defined but never used  @typescript-eslint/no-unused-vars

✖ 2 problems (0 errors, 2 warnings)

```

`git diff --check` also exited 0 with no output.

## Mutation testing

`node tests/budget-fix-168-mutate.mjs` creates and removes a `/private/tmp/finhub-168-mutation-*` copy. No repository implementation file is mutated. All eleven deliberate defects were caught by assertion failures (original full log: `budget-fix-168-mutations.log`; final rerun: `budget-fix-168-mutations-final.log`). The baseline selects the 162 passing cases; the ten retained real failures are exercised separately by the current-versus-pre-fix control, not weakened or deleted.

| Mutation | Test that caught it |
|---|---|
| Remove empty-year protection | `last_year; edited=false; confirmed=0` — exact rows differ |
| Treat source transactions as empty | `last_year: correct W4 count allows prefill and resets flags` — expected arithmetic differs |
| Ignore the previous plan | `last_year: Y−1 plan alone (no transactions) still prefills, after W4` — expected confirmation differs |
| Zero kept amounts | `last_year; edited=false; confirmed=0` — exact rows differ |
| Zero kept refunds | Same test — refund values differ |
| Erase both edited flags | `last_year; edited=true; confirmed=0` — exact rows differ |
| Use a client-like 999 confirmation in the keep path | `last_year; edited=true; confirmed=999` — expected success refused |
| Write Y+1 refunds despite unchanged amounts | `last_year; edited=false; confirmed=0` — Y+1 differs |
| Demand W4 before detecting empty Y−1 | `refund; edited=true; confirmed=undefined` — expected success refused |
| Trust client empty-year claim | `refund: client cannot skip W4 with undefined` — expected confirmation bypassed |
| Forget new setting | `refund; edited=false; confirmed=0` — persisted setting differs |

## Adversarial cases and outcomes

- Empty Y−1, imported-style unedited months, or edited amounts/refunds: all five operations preserve every month column and succeed for missing, null, correct, stale, negative, fractional, NaN and infinite numeric confirmation inputs.
- Negative, zero, odd and 15-digit stored amounts; nonzero refunds on already-refunded mode-switch lines: preserved exactly, no floating-point expectations.
- Nonempty frozen baseline and Y+1 refunds, including hand-edited refunds: unchanged by empty-year operations.
- Previous plan but no transactions: normal zero prefill remains, after W4; **not treated as a defect**.
- A lone booked December 31 transaction, and January 1 inclusive lower boundary: prefill runs. Rows immediately outside the annual window plus a Y−2 plan: still keep months.
- Source data only in another category: year is nonempty, W4 remains and selected line prefills to zero after correct confirmation.
- Same mode again: succeeds without changes. Refund-on again on a line already carrying nonzero refunds: `already-refunded`, no changes.
- The suggested alternative of a **not-refunded** line with nonzero stored refunds is not a valid fixture: existing BU005 refuses it. Zero refunds on refund-on and existing refunds on refunded lines were tested instead. No trigger was disabled to manufacture that state.
- A concurrent edit just before the first save: empty-year retry preserves the newly stored amounts/refunds/flags; a source-data call rejects the stale W4 count.
- Nonmember aal2 and member aal1 clients: cannot change months or settings through either affected branch.
- Only an expired HOLD in Y−1: ten real failures, detailed above; all ten pass on pre-fix source.

## Harness history and limits

Initial sandboxed `npm test` could not access the Docker socket, so the local-only runs used approved escalation. The first executable draft then failed fixture setup with BU005: it attempted nonzero refunds on non-refunded/Drobne lines. Setup was corrected to schema-valid states, the approval RPC parameter name was corrected, and the existing count-zero confirmation handshake was used for R2's no-edited-cells path. These were harness corrections, not implementation repairs or weakened product assertions. `budget-fix-168-first.log` retains that setup failure; `budget-fix-168-tests.log` records 162 passing tests before the additional adversarial cases. Typecheck initially rejected async spies' fluent RPC return type; typed client proxies fixed the harness (`budget-fix-168-typecheck.log` retains the initial output).

No browser run was needed for this server-only change. No production connection, real bank endpoint, live credentials or prohibited financial file was accessed. No dependency was added. No production command, staging, commit or push was run.

## Unrequested work

No unrelated implementation work in the #168 commit. Its **unrequested behavioural expansion to years with only invisible transactions** is F1. The full-suite cleanup timeout is a separate observed failure, not evidence against the money-preservation logic and not silently rounded up to green.

## Database cleanup

Each committed-fixture run snapshots/restores public table contents and explicitly deletes its invented auth users/memberships in `afterAll`, including after the retained failures. Mutation/control runs do the same and remove their external copies. Initial local counts were zero plans, transactions and bank connections; final count evidence is in `budget-fix-168-database-after.log`. Cleanup is explicit snapshot restoration, not a transaction spanning the HTTP calls.

Does this step meet its criteria? **No.**
