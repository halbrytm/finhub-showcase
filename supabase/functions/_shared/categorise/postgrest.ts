/**
 * Two pure helpers for talking to PostgREST in bulk, used by the sync's
 * categorisation step (step 3.5b). Kept here rather than in
 * `supabase/functions/sync/index.ts` so they can be tested from Node and so
 * that file stays I/O only (AGENTS.md, "Domain logic goes in _shared").
 */

/** Splits `items` into consecutive slices of at most `size`. `size` below 1
 * is a programming error, not a runtime condition. */
export function chunk<T>(items: readonly T[], size: number): T[][] {
  if (!Number.isInteger(size) || size < 1) throw new Error("chunk: size must be a positive integer");
  const slices: T[][] = [];
  for (let start = 0; start < items.length; start += size) {
    slices.push(items.slice(start, start + size));
  }
  return slices;
}

/**
 * The right-hand side of a PostgREST `in` filter — `("a","b")` — for
 * `query.filter(column, "in", postgrestInList(values))`.
 *
 * Every value is double-quoted, and a backslash or double quote inside one
 * is escaped with a backslash (PostgREST's quoted-value grammar). supabase-
 * js's own `.in()` quotes a value only when it contains `,`, `(` or `)` and
 * never escapes a `"`, so a merchant key such as `"ALFA" SP. Z O.O.` — free
 * text from a bank — would produce a filter PostgREST reads as a different
 * list. Always quoting removes the cases instead of enumerating them.
 */
export function postgrestInList(values: readonly string[]): string {
  const quoted = values.map((value) => `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`);
  return `(${quoted.join(",")})`;
}
