# 2026-09-21 — A restore refuses a backup smaller than one you still have

**Decision.** `npm run archive:restore` refuses when the archive `latest` points at holds fewer rows
than any other archive in the directory. Overriding it is `--force`, or naming an archive
explicitly; `--list` shows what is there; `latest` is a reserved word, not a name.

**Why.** On 2026-09-21 the restore returned an empty database and reported success, at the moment
the archive was needed for the move to production. Nothing was broken. A verification agent's
`db:reset` ran against a database holding one invented test row; one is not zero, so the pre-reset
hook archived it and moved `latest` to that 3 KB file, demoting the 3.5 MB archive of the owner's
real data. The restore then restored `latest`, recomputed the manifest, found it matched, and said
so — because restoring one row really does produce one row.

**Every component did exactly what it was specified to do, and the composition destroyed the
property the whole thing exists for.** That is the part worth remembering: this class of failure is
invisible to any amount of testing the components, because each one is correct. What was missing was
an opinion about the *relationship* between two facts nobody had ever compared — how much the newest
archive holds, and how much the best one holds.

**Rejected: a minimum row count, or a size threshold.** Both need a number nobody can justify, and
both go stale. "You are about to restore a smaller backup than one you still have" needs no number,
is computable from the plaintext manifests without decrypting anything, and describes the actual
situation rather than a proxy for it.

**Also decided, after the implementer found it:** the literal name `latest` is refused rather than
resolved. Naming an archive deliberately bypasses the comparison, and `latest` is the word a person
reaches for when they mean "the most recent one" — so the one plausible keystroke would have turned
the guard off. A guard that can be disabled by accident is disabled.

**Shipped with one criterion untested, deliberately.** The warning printed when a dump is smaller
than the previous one is implemented and was read, but `dump()` has no seam that lets it run without
the real local Postgres, and inventing one is more scope than this fix deserved. The verifier
returned "not testable as written" rather than rounding it up, which is the verdict that was wanted.
It is on `.ai/handoff.md` for whenever `dump()` gains a seam.

**Cost.** Two implementation rounds, one verification round, 26 tests, and a tool that can finally be
tested at all — `FINHUB_ARCHIVE_DIR` means a test no longer has to touch the only offline copy of two
people's financial history.
