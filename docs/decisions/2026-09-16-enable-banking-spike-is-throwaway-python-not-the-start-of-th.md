# 2026-09-16 — Enable Banking spike is throwaway Python, not the start of the app

**Decision.** The spike under `spike/eb/` is written in Python 3.9 (the system Python,
in a local `.venv`) and will be deleted or rewritten once the app stack is chosen. Its
output — a coverage report plus raw responses — is the deliverable, not its code.

**Why.** The question the spike answers ("what does Enable Banking actually return for
these seven products?") is independent of the stack. Choosing the app stack first would
mean deciding the biggest technical question of the project while the main input to it is
still unknown. Python because it is the only runtime installed on this machine — there is
no Node, no Homebrew — and because the spike needs RS256 JWT signing, which `cryptography`
gives without a build step.

**Cost.** The spike code is wasted work by design. My estimate of "perhaps a hundred lines"
was wrong — four subcommands, pagination, raw-response storage and a coverage report came to
roughly 950. Still cheap relative to the question it answers, but the estimate was off by an
order of magnitude and the journal should say so rather than quietly keep the original number.

→ ZASADA: a spike is an experiment that answers one question and is then thrown away. The
moment you start caring about its code quality, it has stopped being a spike and become
the first version of the app — which is how projects acquire a foundation nobody chose.
