# 2026-09-24 — The history import reads the spreadsheet with SheetJS, from its own CDN

**Decision.** `xlsx@0.20.3`, a devDependency pinned to
`https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz` with its integrity hash in the lockfile.
Used only by `scripts/import-history/`, a local one-off; never imported by `src/` or
`supabase/functions/`. Approved by the owner 2026-09-24.

**Why.** Nothing in the project reads `.xlsx`. SheetJS has zero dependencies (checked after
install: `dependencies` and `optionalDependencies` empty). Its authors publish current releases
only on their CDN; the npm registry's `xlsx` stops at 0.18.5, which carries known advisories
(docs.sheetjs.com, Node.js installation page).

**Rejected.** ExcelJS from npm — nine direct dependencies (archiver, unzipper, jszip…) for one
read. Having the owner export each year to CSV — Polish-locale Excel rewrites dates and amounts
("1 234,56"), which silently corrupts exactly the (date, amount) key the join depends on.
A hand-written zip/XML reader — custom parsing code for a one-off.

**Cost.** `npm audit` does not cover a tarball dependency, so its advisories must be checked by
hand if it is ever upgraded. Acceptable for a script run once, locally, on the owner's own file.
