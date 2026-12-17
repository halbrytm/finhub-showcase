# 2026-11-14 — UI work looks up Modern Web Guidance first, pinned and without telemetry

**Decision (owner, 2026-11-14: "Robimy skan, zmieniamy i poprawimy co warto i wdrażamy jako element naszej pracy").**
[Modern Web Guidance](https://github.com/GoogleChrome/modern-web-guidance) (Chrome, Edge, Firefox and MDN teams,
Apache-2.0) is part of how screens are built:

- An agent writing UI (HTML, CSS, client-side JS) searches it first, one search per UI pattern, through
  `npm run web:guide -- search "…"` / `retrieve "<id>"`, and names the guide ids it applied in its report
  (`AGENTS.md` → Conventions; `.claude/agents/finhub-implementer.md`).
- `/cto` runs `npm run web:scan` (the `legacy-scan` of `src/`) on a task that touched `src/` and judges each finding
  against its keep/drop rubric. It is evidence for /cto, not a gate in ship-check or the verifier.
- A browser-support line now sits in `AGENTS.md`: Safari on iPhone plus current desktop Safari and Chrome; Baseline
  Widely available needs no fallback, Newly available only feature-detected with a fallback of ≤ 20 lines and no
  dependency. The guides' own default is the same Baseline rule.
- The frame decides how a screen looks; a guide only decides the mechanism.

**Deviations from the upstream skill, and why.**
- **Pinned at `modern-web-guidance@1.0.0`**, in the two `package.json` scripts only. Upstream tells agents to run
  `npx -y modern-web-guidance@latest` on every call — new code from npm executed unread, against "pin exact versions".
  A bump is a dependency update and follows the second-machine rule.
- **`DISABLE_TELEMETRY=1`** in both scripts. The CLI sends Google each search query, the guide ids, OS and agent name
  by default (`src/cli/telemetry/` in `GoogleChrome/modern-web-guidance-src`). No financial data is in a query, but
  nothing needs to leave the machine.
- **Project-level, not a global skill.** Upstream's skill calls itself mandatory for every HTML/CSS task; installed
  globally it would also fire in RekoHub. The workflow lives in `AGENTS.md`, which both vendors' agents read.
- It needs network access (npx fetches the package once per cache).

**First scan, 2026-11-14 (#265).** 1 finding in 322 files from 35 rules: the W2 refund fields
(`line-panel.tsx`) committed on an Enter that ends an IME composition. Reading the code found a second one the scanner
missed — the grid's cell editor (`plan-grid.tsx`, `onEditorKey`), a named handler rather than an inline one. Both
now ignore keys during composition; Android keyboards compose Latin text too. Two e2e assertions in
`tests/e2e/plan-grid.spec.ts` fail with the guard removed and pass with it. After the fix the scan reports 0.
The scanner covers ~20% of the guides and misses handlers outside inline JSX, so 0 findings is not "follows the
guidance".

**Cost and reversal.** A few hundred tokens per UI search, one npm download per cache. Reversal: remove the two
scripts, the `AGENTS.md` bullet and the implementer line.
