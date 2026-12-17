/**
 * Parser for the Sosna Bank XML export (spec
 * .ai/specs/2026-10-03-sosna-upload-and-own-transfer-pairs.md §4.1, §4.2,
 * §4.4, AC2, AC5-AC7, AC13). Pure: bytes in, a parse or a refusal out — no
 * I/O, no clock, no dependency.
 *
 * The export is flat and known: `<operacje>` holding `<operacja num="…">`
 * rows, each a list of elements with text content. A small reader handles
 * exactly that (text, the five named entities, numeric character
 * references, the `<?xml?>` declaration, comments) and refuses anything that
 * would need a general parser (CDATA, a DTD, nesting inside a row) as
 * `not-sosna`.
 *
 * Money never touches a float: an amount is matched against
 * `^[0-9]+\.[0-9]{2}$` and read as the integer made of its digits.
 */
import {
  deriveTitleKey,
  finaliseMerchant,
  resolveMerchantSource,
  type MerchantSource,
} from "../normalise/transaction.ts";
import { normaliseNumber } from "../pairs/number.ts";

/** AC5: files larger than this are refused (1 MB). */
export const SOSNA_MAX_BYTES = 1_048_576;

export interface SosnaRow {
  entryReference: string;
  direction: "DBIT" | "CRDT";
  amountMinor: number;
  currency: string;
  bookingDate: string;
  valueDate: string;
  /** `<data_waluty>`; Sosna has no transaction date (§4.2). */
  resolvedDate: string;
  merchant: string | null;
  merchantSource: MerchantSource | null;
  merchantKey: string | null;
  titleKey: string | null;
  descriptionRaw: string;
  operationType: string | null;
  /** Normalised (§4.5); null when the field is empty or absent. */
  counterpartyNumber: string | null;
  balanceAfterMinor: number;
}

export interface SosnaParseOk {
  ok: true;
  /** `PL` + 26 digits (§4.5). */
  ownNumber: string;
  /** In file order. */
  rows: SosnaRow[];
  /** AC13: balance after the first row, in file order, on the newest booking date. */
  balance: { minor: number; asOf: string };
  newestBookingDate: string;
  oldestResolvedDate: string;
}

export type SosnaRefusal =
  | { ok: false; reason: "not-sosna" }
  | { ok: false; reason: "currency"; currency: string }
  | { ok: false; reason: "empty" };

export type SosnaParse = SosnaParseOk | SosnaRefusal;

const NOT_SOSNA: SosnaRefusal = { ok: false, reason: "not-sosna" };

class Refuse extends Error {}

function fail(): never {
  throw new Refuse("not-sosna");
}

// ---------------------------------------------------------------- XML reader

interface RawRow {
  fields: Map<string, string>;
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

function decodeText(text: string): string {
  if (!text.includes("&")) return text;
  return text.replace(/&([^;&\s]*);?/g, (whole, body: string) => {
    if (!whole.endsWith(";")) return fail();
    const named = NAMED_ENTITIES[body];
    if (named !== undefined) return named;
    let code: number;
    if (/^#[0-9]+$/.test(body)) code = parseInt(body.slice(1), 10);
    else if (/^#x[0-9a-fA-F]+$/.test(body)) code = parseInt(body.slice(2), 16);
    else return fail();
    if (!Number.isSafeInteger(code) || code < 1 || code > 0x10ffff) return fail();
    if (code >= 0xd800 && code <= 0xdfff) return fail();
    return String.fromCodePoint(code);
  });
}

const NAME = "[A-Za-z_][A-Za-z0-9_.-]*";

/** Reads the document; returns the rows of `<operacje>` (possibly none). */
function readDocument(xml: string): RawRow[] {
  let pos = 0;

  // Declaration: only at the very start. Anything non-ASCII-BOM before it is not XML.
  const decl = /^<\?xml([^?]*)\?>/.exec(xml);
  if (decl !== null) {
    const enc = /\bencoding\s*=\s*(?:"([^"]*)"|'([^']*)')/.exec(decl[1] ?? "");
    if (enc !== null) {
      const name = (enc[1] ?? enc[2] ?? "").trim().toLowerCase();
      if (name !== "iso-8859-2") fail();
    }
    pos = decl[0].length;
  }

  const skipMisc = (): void => {
    for (;;) {
      while (pos < xml.length && /[ \t\r\n]/.test(xml.charAt(pos))) pos++;
      if (xml.startsWith("<!--", pos)) {
        const end = xml.indexOf("-->", pos + 4);
        if (end < 0) fail();
        pos = end + 3;
        continue;
      }
      return;
    }
  };

  skipMisc();
  // Rejects CDATA, DTD, processing instructions and anything not an element.
  const rootOpen = new RegExp(`^<operacje[ \\t\\r\\n]*(/?)>`).exec(xml.slice(pos, pos + 64));
  if (rootOpen === null) fail();
  pos += rootOpen[0].length;
  const rows: RawRow[] = [];

  if (rootOpen[1] === "/") {
    skipMisc();
    if (pos !== xml.length) fail();
    return rows;
  }

  for (;;) {
    skipMisc();
    if (xml.startsWith("</operacje", pos)) {
      const close = /^<\/operacje[ \t\r\n]*>/.exec(xml.slice(pos, pos + 32));
      if (close === null) fail();
      pos += close[0].length;
      break;
    }
    const rowOpen = new RegExp(`^<operacja(?:[ \\t\\r\\n]+${NAME}[ \\t\\r\\n]*=[ \\t\\r\\n]*(?:"[^"<&]*"|'[^'<&]*'))*[ \\t\\r\\n]*(/?)>`).exec(
      xml.slice(pos, pos + 512),
    );
    if (rowOpen === null) fail();
    pos += rowOpen[0].length;
    const fields = new Map<string, string>();
    if (rowOpen[1] !== "/") {
      for (;;) {
        skipMisc();
        if (xml.startsWith("</operacja", pos)) {
          const close = /^<\/operacja[ \t\r\n]*>/.exec(xml.slice(pos, pos + 32));
          if (close === null) fail();
          pos += close[0].length;
          break;
        }
        const open = new RegExp(`^<(${NAME})[ \\t\\r\\n]*(/?)>`).exec(xml.slice(pos, pos + 128));
        if (open === null) fail(); // attributes, nested/foreign constructs, EOF
        const name = open[1] ?? "";
        pos += open[0].length;
        if (fields.has(name)) fail();
        let text = "";
        if (open[2] !== "/") {
          const lt = xml.indexOf("<", pos);
          if (lt < 0) fail();
          text = decodeText(xml.slice(pos, lt));
          pos = lt;
          const closeTag = `</${name}`;
          if (!xml.startsWith(closeTag, pos)) fail(); // nested element, comment, CDATA
          const close = /^<\/[^>]*>/.exec(xml.slice(pos, pos + 128));
          if (close === null || close[0].replace(/[ \t\r\n]+(?=>$)/, "") !== `${closeTag}>`) fail();
          pos += close[0].length;
        }
        fields.set(name, text);
      }
    }
    rows.push({ fields });
  }

  skipMisc();
  if (pos !== xml.length) fail();
  return rows;
}

// ------------------------------------------------------------ field parsing

function parseMoney(text: string | undefined): number {
  if (text === undefined || !/^[0-9]+\.[0-9]{2}$/.test(text)) fail();
  // Digits with the dot removed, read as an integer: no float arithmetic.
  const minor = parseInt(text.replace(".", ""), 10);
  if (!Number.isSafeInteger(minor)) fail();
  return minor;
}

function parseDate(text: string | undefined): string {
  if (text === undefined) return fail();
  const m = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/.exec(text);
  if (m === null) return fail();
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const probe = new Date(Date.UTC(2000, mo - 1, d));
  probe.setUTCFullYear(y);
  if (probe.getUTCFullYear() !== y || probe.getUTCMonth() !== mo - 1 || probe.getUTCDate() !== d) {
    fail();
  }
  return text;
}

function required(fields: Map<string, string>, name: string): string {
  const value = fields.get(name);
  if (value === undefined) return fail();
  return value;
}

function requiredNonEmpty(fields: Map<string, string>, name: string): string {
  const value = required(fields, name).trim();
  if (value.length === 0) fail();
  return value;
}

// -------------------------------------------------------------------- entry

export function parseSosnaExport(bytes: Uint8Array): SosnaParse {
  try {
    return parseOrThrow(bytes);
  } catch (e) {
    if (e instanceof Refuse) return NOT_SOSNA;
    throw e;
  }
}

function parseOrThrow(bytes: Uint8Array): SosnaParse {
  if (bytes.length > SOSNA_MAX_BYTES) return NOT_SOSNA;
  // A UTF-8 / UTF-16 byte-order mark means the file is not ISO-8859-2.
  if (bytes.length >= 2 && ((bytes[0] === 0xef && bytes[1] === 0xbb) || (bytes[0] === 0xfe && bytes[1] === 0xff) || (bytes[0] === 0xff && bytes[1] === 0xfe))) {
    return NOT_SOSNA;
  }
  const xml = new TextDecoder("iso-8859-2").decode(bytes);
  const rawRows = readDocument(xml);

  let ownNumber: string | null = null;
  let currencyFound: string | null = null;
  const rows: SosnaRow[] = [];

  for (const { fields } of rawRows) {
    const entryReference = requiredNonEmpty(fields, "id");
    const resolvedDate = parseDate(fields.get("data_waluty"));
    const bookingDate = parseDate(fields.get("data_ksiegowa"));
    const amountMinor = parseMoney(fields.get("kwota"));
    const balanceAfterMinor = parseMoney(fields.get("saldo_po_operacji"));
    const strona = fields.get("strona");
    if (strona !== "WN" && strona !== "MA") fail();
    const direction = strona === "WN" ? "DBIT" : "CRDT";
    const currency = requiredNonEmpty(fields, "waluta");
    const descriptionRaw = required(fields, "tresc1");

    // The own number is `rachunek_n` on a debit, `rachunek_o` on a credit.
    const ownField = direction === "DBIT" ? "rachunek_n" : "rachunek_o";
    const otherField = direction === "DBIT" ? "rachunek_o" : "rachunek_n";
    const own = normaliseNumber(requiredNonEmpty(fields, ownField));
    if (!/^PL[0-9]{26}$/.test(own)) fail();
    if (ownNumber === null) ownNumber = own;
    else if (ownNumber !== own) fail();
    const otherRaw = (fields.get(otherField) ?? "").trim();
    const counterpartyNumber = otherRaw.length > 0 ? normaliseNumber(otherRaw) : null;
    // A filled counterparty field must be an account number: PL + 26 digits
    // (bare digits are already prefixed above) or a generic IBAN. Otherwise
    // refuse the file rather than guess.
    if (
      counterpartyNumber !== null &&
      !/^PL[0-9]{26}$/.test(counterpartyNumber) &&
      !/^[A-Z]{2}[0-9]{2}[A-Z0-9]{11,30}$/.test(counterpartyNumber)
    ) {
      fail();
    }

    if (currencyFound === null && currency !== "PLN") currencyFound = currency;

    // §4.2: `<nazwa1>` when present and non-empty after trim, else `<tresc1>`.
    // Same helpers as the synced banks, so merchant memory keys match.
    const nazwa = fields.get("nazwa1");
    const fromCounterparty = nazwa !== undefined && nazwa.trim().length > 0;
    const { merchantDisplay, merchantKey } = finaliseMerchant(fromCounterparty ? nazwa : descriptionRaw);
    const rodzaj = fields.get("rodzaj");

    rows.push({
      entryReference,
      direction,
      amountMinor,
      currency,
      bookingDate,
      valueDate: resolvedDate,
      resolvedDate,
      merchant: merchantDisplay,
      merchantSource: resolveMerchantSource(merchantDisplay, fromCounterparty),
      merchantKey,
      titleKey: deriveTitleKey(descriptionRaw),
      descriptionRaw,
      operationType: rodzaj !== undefined && rodzaj.length > 0 ? rodzaj : null,
      counterpartyNumber,
      balanceAfterMinor,
    });
  }

  if (currencyFound !== null) return { ok: false, reason: "currency", currency: currencyFound };
  if (rows.length === 0 || ownNumber === null) return { ok: false, reason: "empty" };

  const first = rows[0]!;
  let newestBookingDate = first.bookingDate;
  let oldestResolvedDate = first.resolvedDate;
  for (const row of rows) {
    if (row.bookingDate > newestBookingDate) newestBookingDate = row.bookingDate;
    if (row.resolvedDate < oldestResolvedDate) oldestResolvedDate = row.resolvedDate;
  }
  const last = rows.find((row) => row.bookingDate === newestBookingDate)!;

  return {
    ok: true,
    ownNumber,
    rows,
    balance: { minor: last.balanceAfterMinor, asOf: newestBookingDate },
    newestBookingDate,
    oldestResolvedDate,
  };
}
