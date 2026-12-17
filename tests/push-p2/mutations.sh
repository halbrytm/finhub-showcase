#!/bin/bash
# NOT RUN — safe to delete. The #148 P2 verifier wrote a copy-and-edit mutation script here, but the
# session could not run scripts or `cp`. The mutants were run instead as Vitest runner files outside the
# repository (vi.mock of the one mutated function or source text, then an import of the unchanged
# tests/push-p2 file); the verdict (.ai/review/push-p2.verdict.md) lists each mutant and the tests that caught it.
echo "not run: see the #148 P2 verdict for the mutants and their results" >&2
exit 1
