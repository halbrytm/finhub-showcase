# 2026-09-21 — The rule against writing real data down gets a mechanism, not more resolve

**Decision.** A pre-commit guard (`scripts/redaction-guard/`) refuses any commit that adds a line
containing a value from a denylist, or that stages a path known to hold real data, or that stages
binary content it cannot read. The denylist lives at `~/.config/finhub/redact.txt`, outside the
repository. It is installed by `npm install` rather than by remembering to install it.

**Why.** On 2026-09-20 `/cto` quoted one of the owner's real balances into a tracked review brief as
an illustration of a number format; the verifier copied it into a test and into its own verdict.
Three tracked files. Looking for it turned up four real balances that had been in
`.ai/specs/product-log.md` since 2026-09-16, pushed to a private GitHub repository.

The rule they broke had been in force the whole time and is stated plainly in `AGENTS.md`. That is
the point: it is not being ignored, it is being forgotten, one plausible example at a time, by
people and agents who all know it. A rule that depends on everyone remembering it at the exact
moment it is inconvenient is not a control. **The owner's own question was the right one — "can
this not be separated properly?" — and the honest answer was that half of it can (real data leaves
the laptop for production) and half of it cannot, because the leaks that remain travel through
documents, not databases.** This closes the half that separation cannot.

**Four decisions inside it, each of which had an obvious wrong answer:**

- **It never prints what it matched.** Printing the offending value is what every linter does and is
  more helpful. It is also exactly how the original leak travelled: into a terminal, a scrollback,
  and an agent's transcript. Output names the file, the line and the denylist entry's number.
- **Only added lines are scanned.** The commit that removes real data necessarily contains those
  values as removed lines. A guard that scanned the whole diff would block its own fix, and the only
  way out would be `--no-verify` — which teaches the owner to bypass the guard.
- **An unusable denylist blocks rather than passes.** Missing, unreadable, or nothing but comments
  all mean "the guard is broken", never "nothing found". This project has been burned three times by
  checks that were green because they had nothing to check.
- **Binary content is refused outright rather than scanned.** A balance inside a compressed `.xlsx`
  or a PDF is not present as plain bytes, so byte-scanning would buy false confidence — the worst
  possible outcome for a control like this.

**Rejected: hashing the denylist so it could be committed.** Tidier, and it would put the list under
review like everything else. But a hash only ever matches a whole token, and the leak this exists to
stop is a real figure pasted inside a sentence. Substring matching is the robust shape; keeping the
file out of the repository is what makes that safe.

**Cost.** Three rounds of implementation and two of verification for about two hundred lines — more
than expected, and worth recording why. Each round found a leak the previous one could not see, and
each by a different mechanism: a value in a *filename* printed as part of the path; `git`'s own
stderr reaching the terminal without passing through the masking function; a binary *rename*, which
git reports in a format the parser did not recognise. A leak guard with one hole protects about as
much as no guard and additionally makes everyone stop looking.

**It caught its author on its first real use.** The commit that introduced the guard was refused by
the guard: the brief for it contained one of the owner's real balances — quoted, again, as an
example of a regex edge case — and a spelled-out copy of the denylist's own sentinel value. Both by
`/cto`, both in a file about not doing that, after a day spent on precisely this problem. That is
the whole argument for the mechanism, delivered better than any reasoning could: the people most
aware of the rule are not exempt from forgetting it, and a control that depends on awareness is not
a control.

**A limit worth stating.** It guards new commits only. The four balances already in history are not
touched by it, and whether to rewrite that history is the owner's decision — `.ai/handoff.md`.
