/**
 * Proves the runtime boundary, and nothing more.
 *
 * Domain logic lives in this folder so that a single copy serves both
 * runtimes: Deno inside the Edge Function, and Node under Vitest, which is
 * what every `Verify:` command in the first spec assumes. See
 * docs/decisions.md, 2026-09-18.
 *
 * This module exists only to prove that arrangement works end to end before
 * anything real is built on it. Delete it once the first real shared module
 * is in place.
 */
export function describeRuntime(now: Date): string {
  return `finhub shared module reached at ${now.toISOString()}`;
}
