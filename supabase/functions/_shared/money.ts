/**
 * Money formatting (step 1.4 of .ai/specs/2026-09-29-job1-close-the-month.md, AC16):
 * every amount is shown as `−1 234,56 zł` / `+1 234,56 zł`, "with a real minus
 * sign and a non-breaking space as the thousands separator. A transaction row
 * is signed by its `direction`; a computed net or total by the sign of its
 * value."
 *
 * Dependency-free with no I/O (AGENTS.md, "Domain logic goes in
 * supabase/functions/_shared/"). No `Intl`: the output must be identical in Deno,
 * in Node under Vitest and in the browser, and ICU data differs between them.
 *
 * Money is integer minor units plus an ISO-4217 code, never a float
 * (AGENTS.md, Conventions). The code is an argument: this module knows no
 * default currency, so a caller cannot format a euro amount as złoty by
 * forgetting to say which it is.
 */

/** U+2212 MINUS SIGN, not the hyphen-minus: the hyphen is a different glyph, is
 * narrower, and breaks a line after it. */
export const MINUS_SIGN = "−";

/** The thousands separator: U+00A0 NO-BREAK SPACE (AC16), so that `1` and
 * `234,56` are never split across two lines. */
export const THOUSANDS_SEPARATOR = " ";

/** The decimal separator of Polish typography. */
export const DECIMAL_SEPARATOR = ",";

/**
 * What stands between the number and the currency symbol.
 *
 * AC16 names a non-breaking space only for the thousands separator, and its
 * examples show an ordinary space before "zł", so an ordinary space is what is
 * drawn. A line break between `234,56` and `zł` is prevented where it matters
 * by the row's `whitespace-nowrap`, not by the character. If the owner wants
 * U+00A0 here as well, this is the one line to change.
 */
export const CURRENCY_SEPARATOR = " ";

/** Direction of a bank transaction, as stored (`credit_debit_indicator`). */
export type Direction = "CRDT" | "DBIT";

/** The symbol drawn after the number. PLN is "zł"; any other ISO-4217 code is
 * drawn as the code itself, because no other symbol has been decided. */
export function currencySymbol(currency: string): string {
  return currency === "PLN" ? "zł" : currency;
}

function requireMinorUnits(minor: number, what: string): void {
  if (!Number.isSafeInteger(minor)) {
    throw new Error(`money: ${what} must be a safe integer count of minor units, got ${minor}`);
  }
}

/**
 * How a figure is drawn. `wholeUnits` is display-only rounding to whole złoty (or whole units of
 * any currency), half up on the magnitude, for the budget screens (spec 2026-10-19-budget-2027,
 * §4.8; /pm-cpo 2026-10-27): `1 234,50` is `1 235`, `1 234,49` is `1 234`, `−9 870,50` is
 * `−9 871`. Each figure rounds its own exact minor-unit value; a sum is computed in minor units
 * first and rounded once, never built from rounded figures. A figure that rounds to zero is
 * drawn `0`, with no sign. The stored value is untouched; this is how it looks.
 */
export interface MoneyFormatOptions {
  wholeUnits?: boolean;
}

/**
 * `1234.56` as `1 234,56` — the unsigned magnitude of `minor`, with U+00A0
 * between groups of three digits, and always two decimals. `minor` is the
 * amount in grosze (or cents): an integer. With `wholeUnits` the decimals are
 * dropped and the magnitude is rounded half up: `1 235`.
 */
export function formatMagnitude(minor: number, options: MoneyFormatOptions = {}): string {
  requireMinorUnits(minor, "an amount");
  const absolute = Math.abs(minor);
  const fractionMinor = absolute % 100;
  const whole = Math.floor(absolute / 100) + (options.wholeUnits === true && fractionMinor >= 50 ? 1 : 0);
  const grouped = String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, THOUSANDS_SEPARATOR);
  if (options.wholeUnits === true) return grouped;
  return `${grouped}${DECIMAL_SEPARATOR}${String(fractionMinor).padStart(2, "0")}`;
}

function withCurrency(sign: string, minor: number, currency: string, options: MoneyFormatOptions = {}): string {
  return `${sign}${formatMagnitude(minor, options)}${CURRENCY_SEPARATOR}${currencySymbol(currency)}`;
}

/**
 * A transaction row's amount: signed by `direction`, never by the sign of a
 * number (AGENTS.md: "A transaction amount is unsigned"). `CRDT` is `+`, `DBIT`
 * is `−`. A zero amount keeps the sign of its direction: the row is still a
 * credit or a debit.
 */
export function formatTransactionAmount(
  direction: Direction,
  amountMinor: number,
  currency: string,
): string {
  if (amountMinor < 0) {
    throw new Error("money: a transaction amount is unsigned (AGENTS.md); direction carries the sign");
  }
  return withCurrency(direction === "CRDT" ? "+" : MINUS_SIGN, amountMinor, currency);
}

/**
 * A computed figure — a net, a day's total, Wydatki, Przychody: signed by the
 * sign of the value. Negative is `−`, positive is `+`, and zero carries no sign
 * (`0,00 zł`): zero is neither a gain nor a loss, and `+0,00` or `−0,00` would
 * claim one.
 */
export function formatNet(netMinor: number, currency: string, options: MoneyFormatOptions = {}): string {
  requireMinorUnits(netMinor, "a net");
  // With whole units a value under half a złoty rounds to nothing and carries no sign either.
  if (netMinor === 0 || (options.wholeUnits === true && Math.abs(netMinor) < 50)) {
    return withCurrency("", 0, currency, options);
  }
  return withCurrency(netMinor < 0 ? MINUS_SIGN : "+", netMinor, currency, options);
}
