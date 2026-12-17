/**
 * What a bank and an account are called on screen, moved here unchanged from
 * `src/lib/transakcje/accounts.ts` (sync errors told apart, task SE1: the push, which runs in Deno,
 * needs the same labels in SE3; `src/lib/transakcje/accounts.ts` re-exports these names, so no
 * caller changes).
 *
 * Dependency-free with no I/O (AGENTS.md, "Domain logic goes in supabase/functions/_shared/").
 */

/** Iskra's catalogue name, as `bank_connections.institution_name` stores it (`docs/bank-behaviour.md` § Iskra). */
export const ISKRA_INSTITUTION = "Iskra Bank";

// What an account is called on screen (bug, owner 2026-10-01). Not `accounts.name`: that is the
// field the bank calls the account's name, and Lazur and Orbita both fill it with the holder's
// name, so every account read as the owner. Built from the same two stored facts as the colour:
//
//   Lazur, current  -> "Lazur"
//   Lazur, card     -> "Lazur · karta"
//   Orbita         -> "Orbita"
//   Iskra             -> "Iskra"
//
// Any other combination falls back to the bank's label (`bankLabel`), or "Nieznane konto" with none.
//
// An uploaded account (kind `savings`) has no connection and so no institution: it is called what
// registered out of band, `accounts.display_name`. Its colour is `sosna` (sosna spec AC16);
// `accountColour` reads the same three facts.

export function accountLabel(
  institutionName: string | null,
  kind: string,
  displayName: string | null = null,
): string {
  if (institutionName === null && displayName !== null) return displayName;
  if (institutionName === "Lazur" && kind === "card") return "Lazur · karta";
  return institutionName === null ? "Nieznane konto" : bankLabel(institutionName);
}

// What a bank is called on screen wherever its name shows: Home's header, Połączenia, and through
// `accountLabel` every account line (Iskra spec AC6a). The one mapping from a catalogue name to a
// label; any institution not listed is shown under its own name.
const BANK_LABELS: ReadonlyMap<string, string> = new Map([[ISKRA_INSTITUTION, "Iskra"]]);

export function bankLabel(institutionName: string): string {
  return BANK_LABELS.get(institutionName) ?? institutionName;
}
