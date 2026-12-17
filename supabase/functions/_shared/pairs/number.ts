/**
 * Account-number normalisation and comparison for own-transfer pairing
 * (.ai/specs/2026-10-03-sosna-upload-and-own-transfer-pairs.md §4.5): spaces
 * removed, upper case; 26 bare digits read as `PL` + those digits. Moved here,
 * unchanged, from `_shared/sosna/parse.ts` so the parser and the pairing rule
 * share one copy. Dependency-free, no I/O.
 */
export function normaliseNumber(text: string): string {
  const stripped = text.replace(/\s+/g, "").toUpperCase();
  return /^[0-9]{26}$/.test(stripped) ? `PL${stripped}` : stripped;
}

/** True when both texts normalise to the same non-empty number. */
export function sameNumber(a: string | null, b: string | null): boolean {
  if (a === null || b === null) return false;
  const na = normaliseNumber(a);
  return na.length > 0 && na === normaliseNumber(b);
}
