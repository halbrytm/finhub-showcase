# 2026-09-16 — Repository initialised, secrets kept outside it

**Decision.** `git init` on `/path/to/finhub`, default branch
`main`, `.gitignore` written before the first commit. Enable Banking credentials live in
`~/.config/finhub/` (mode 700), not in the repo and not in iCloud Drive.

**Why.** A secret committed once stays in the history even after the file is deleted, so
the ignore rules have to exist before the first commit, not after. The project folder is
under `~/dev/`, which iCloud does not sync — verified — so the repo itself is safe from
that, but keys still have no reason to sit next to the code.

**Cost.** None worth naming.
