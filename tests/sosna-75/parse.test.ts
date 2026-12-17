import { describe, expect, it } from "vitest";
import {
  parseSosnaExport,
  SOSNA_MAX_BYTES,
  type SosnaParseOk,
} from "../../supabase/functions/_shared/sosna/parse.ts";
import {
  deriveMerchantKey,
  deriveTitleKey,
} from "../../supabase/functions/_shared/normalise/transaction.ts";

// All fixture data is invented. TextEncoder emits UTF-8, not Sosna's ISO-8859-2.
const polishBytes: Record<string, number> = {
  ą: 0xb1, ę: 0xea, ł: 0xb3, ń: 0xf1, ó: 0xf3, ś: 0xb6, ź: 0xbc, ż: 0xbf,
  Ą: 0xa1, Ę: 0xca, Ł: 0xa3, Ń: 0xd1, Ó: 0xd3, Ś: 0xa6, Ź: 0xac, Ż: 0xaf,
};

function iso88592(input: string): Uint8Array {
  return Uint8Array.from([...input].map((char) => {
    const code = char.codePointAt(0)!;
    if (code < 128) return code;
    const byte = polishBytes[char];
    if (byte === undefined) throw new Error(`Unmapped test character U+${code.toString(16)}`);
    return byte;
  }));
}

const OWN = "11111111111111111111111111";
const OTHER = "22222222222222222222222222";

type Field =
  | "id" | "data_waluty" | "data_ksiegowa" | "rodzaj" | "rachunek_o"
  | "rachunek_n" | "kwota" | "saldo_po_operacji" | "strona" | "waluta"
  | "nazwa1" | "tresc1";
type Fields = Record<Field, string | undefined>;

function defaults(): Fields {
  return {
    id: "invented-001", data_waluty: "2026-03-07", data_ksiegowa: "2026-03-08",
    rodzaj: "Przelew wymyślony", rachunek_o: OTHER, rachunek_n: OWN,
    kwota: "85.40", saldo_po_operacji: "1250.00", strona: "WN", waluta: "PLN",
    nazwa1: "Wymyślony sklep 123", tresc1: "Tytuł wymyślony 456",
  };
}

function row(overrides: Partial<Fields> = {}, num = 1): string {
  const fields = { ...defaults(), ...overrides };
  const body = Object.entries(fields).filter(([, value]) => value !== undefined)
    .map(([key, value]) => `<${key}>${value}</${key}>`).join("");
  return `<operacja num="${num}">${body}</operacja>`;
}

function xml(...rows: string[]): string {
  return `<?xml version="1.0" encoding="ISO-8859-2"?><operacje>${rows.join("")}</operacje>`;
}

function parse(source: string) {
  return parseSosnaExport(iso88592(source));
}

function ok(source: string): SosnaParseOk {
  const result = parse(source);
  expect(result).toHaveProperty("ok", true);
  if (!result.ok) throw new Error(`Expected parse success, got ${result.reason}`);
  return result;
}

function refused(source: string) {
  expect(parse(source)).toEqual({ ok: false, reason: "not-sosna" });
}

describe("Sosna #75: §4.1 and AC2 exact money", () => {
  it.each([
    ["85.40", 8540], ["1250.00", 125000], ["0.01", 1],
    ["42000000.00", 4200000000],
    // Number('90071992547409.90') * 100 rounds up to 9007199254740991.
    ["90071992547409.90", 9007199254740990],
  ])("maps %s to exactly %i grosze", (amount, minor) => {
    expect(ok(xml(row({ kwota: amount }))).rows[0]?.amountMinor).toBe(minor);
    expect(ok(xml(row({ saldo_po_operacji: amount }))).rows[0]?.balanceAfterMinor).toBe(minor);
  });

  it.each(["85.4", "85", "85.400", "1 250.00", "1,250.00", "-5.00", "+5.00", "5.00 "])(
    "refuses malformed monetary text %s", (amount) => {
      refused(xml(row({ kwota: amount })));
      refused(xml(row({ saldo_po_operacji: amount })));
    },
  );

  it("refuses amounts too large for an exact integer", () => {
    refused(xml(row({ kwota: "90071992547409.92" })));
  });
});

describe("Sosna #75: §4.2 fields, order, and character decoding", () => {
  it("maps both sides and their own/counterparty account fields, with spaces removed", () => {
    const debit = row({ rachunek_n: "11 111111111111111111111111", rachunek_o: "22 222222222222222222222222" }, 1);
    const credit = row({ id: "invented-002", strona: "MA", rachunek_o: "11 111111111111111111111111", rachunek_n: "22 222222222222222222222222" }, 2);
    const result = ok(xml(debit, credit));
    expect(result.ownNumber).toBe(`PL${OWN}`);
    expect(result.rows.map((r) => [r.entryReference, r.direction, r.counterpartyNumber])).toEqual([
      ["invented-001", "DBIT", `PL${OTHER}`],
      ["invented-002", "CRDT", `PL${OTHER}`],
    ]);
    expect(result.rows.map((r) => [r.bookingDate, r.valueDate, r.resolvedDate])).toEqual([
      ["2026-03-08", "2026-03-07", "2026-03-07"],
      ["2026-03-08", "2026-03-07", "2026-03-07"],
    ]);
    expect(result.rows[0]).not.toHaveProperty("transactionDate");
    expect(result.rows[0]).toMatchObject({ currency: "PLN", descriptionRaw: "Tytuł wymyślony 456", operationType: "Przelew wymyślony" });
  });

  it("returns null for absent or empty counterparty number on either side", () => {
    const result = ok(xml(
      row({ rachunek_o: undefined }, 1),
      row({ id: "invented-002", strona: "MA", rachunek_o: OWN, rachunek_n: "" }, 2),
    ));
    expect(result.rows.map((r) => r.counterpartyNumber)).toEqual([null, null]);
  });

  it("refuses a filled counterparty field that cannot become PL plus 26 digits", () => {
    // §4.1 says a filled account number is a 26-digit NRB; §4.2 needs a
    // normalised counterparty number, not an arbitrary unvalidated string.
    refused(xml(row({ rachunek_o: "not-a-26-digit-number" })));
  });

  it("keeps Polish ISO-8859-2 text and derives keys with the synced-bank helpers", () => {
    const title = "Żółw 123 Łódź";
    const merchant = "ĄĘŁŃÓŚŹŻ 123 sklep";
    const result = ok(xml(row({ nazwa1: merchant, tresc1: title })));
    expect(result.rows[0]).toMatchObject({
      merchant, merchantSource: "counterparty", merchantKey: deriveMerchantKey(merchant),
      titleKey: deriveTitleKey(title), descriptionRaw: title,
    });
  });

  it("uses title when name is absent, empty, or spaces only", () => {
    for (const nazwa1 of [undefined, "", "   "]) {
      const result = ok(xml(row({ nazwa1, tresc1: "  Tytuł 789  " })));
      expect(result.rows[0]).toMatchObject({
        merchant: "  Tytuł 789  ", merchantSource: "description",
        merchantKey: deriveMerchantKey("  Tytuł 789  "),
        titleKey: deriveTitleKey("  Tytuł 789  "),
      });
    }
  });

  it("retains file order and computes both date extrema independently", () => {
    const result = ok(xml(
      row({ id: "first", data_waluty: "2026-01-02", data_ksiegowa: "2026-02-10" }, 1),
      row({ id: "second", data_waluty: "2026-01-01", data_ksiegowa: "2026-03-11" }, 2),
      row({ id: "third", data_waluty: "2026-02-02", data_ksiegowa: "2026-01-12" }, 3),
    ));
    expect(result.rows.map((r) => r.entryReference)).toEqual(["first", "second", "third"]);
    expect(result.newestBookingDate).toBe("2026-03-11");
    expect(result.oldestResolvedDate).toBe("2026-01-01");
  });
});

describe("Sosna #75: AC5 file recognition", () => {
  it("refuses one byte over 1 MiB but does not size-refuse exactly 1 MiB", () => {
    expect(SOSNA_MAX_BYTES).toBe(1_048_576);
    const prefix = '<?xml version="1.0" encoding="ISO-8859-2"?>';
    const suffix = "<operacje/>";
    const exact = iso88592(`${prefix}<!--${"x".repeat(SOSNA_MAX_BYTES - prefix.length - suffix.length - 7)}-->${suffix}`);
    expect(exact.length).toBe(SOSNA_MAX_BYTES);
    expect(parseSosnaExport(exact)).toEqual({ ok: false, reason: "empty" });
    const over = new Uint8Array(SOSNA_MAX_BYTES + 1);
    over.set(exact);
    expect(parseSosnaExport(over)).toEqual({ ok: false, reason: "not-sosna" });
  });

  it.each(["not XML", "%PDF-1.7\n", "id,kwota\ninvented-001,85.40"])(
    "refuses non-XML input %s", refused,
  );

  it("refuses a different root", () => refused(xml(row()).replace("<operacje>", "<inny>").replace("</operacje>", "</inny>")));

  it.each(["id", "data_waluty", "data_ksiegowa", "kwota", "saldo_po_operacji", "strona", "waluta", "tresc1", "rachunek_n"] as Field[])(
    "refuses a missing %s on one row among several", (field) => {
      refused(xml(row({}, 1), row({ id: "invented-002", [field]: undefined }, 2), row({ id: "invented-003" }, 3)));
    },
  );

  it("refuses the missing credit-side own number", () => {
    refused(xml(row(), row({ id: "invented-002", strona: "MA", rachunek_o: undefined }, 2)));
  });

  it("refuses rows naming different own accounts and an unknown side", () => {
    refused(xml(row(), row({ id: "invented-002", rachunek_n: OTHER }, 2)));
    refused(xml(row({ strona: "XX" })));
  });

  it("refuses wrong declared encoding and a UTF-8 BOM", () => {
    refused(xml(row()).replace("ISO-8859-2", "UTF-8"));
    const bytes = iso88592(xml(row()));
    expect(parseSosnaExport(Uint8Array.from([0xef, 0xbb, 0xbf, ...bytes]))).toEqual({ ok: false, reason: "not-sosna" });
  });

  it("refuses invalid dates rather than accepting their shape alone", () => {
    refused(xml(row({ data_waluty: "2026-02-30" })));
    refused(xml(row({ data_ksiegowa: "2026-2-03" })));
  });
});

describe("Sosna #75: AC6, AC7, and AC13", () => {
  it("refuses the whole file and names one non-PLN currency", () => {
    expect(parse(xml(row(), row({ id: "invented-002", waluta: "EUR" }, 2), row({ id: "invented-003" }, 3))))
      .toEqual({ ok: false, reason: "currency", currency: "EUR" });
  });

  it.each(["<operacje></operacje>", "<operacje/>"])("reports no operations for %s", (body) => {
    expect(parse(body)).toEqual({ ok: false, reason: "empty" });
  });

  it("uses the first row in file order on the newest booking day, not the last", () => {
    const result = ok(xml(
      row({ id: "first", data_ksiegowa: "2026-04-10", saldo_po_operacji: "401.01" }, 1),
      row({ id: "second", data_ksiegowa: "2026-04-10", saldo_po_operacji: "302.02" }, 2),
      row({ id: "third", data_ksiegowa: "2026-04-09", saldo_po_operacji: "203.03" }, 3),
    ));
    expect(result.balance).toEqual({ minor: 40101, asOf: "2026-04-10" });
  });

  it("finds the newest booking day even when the file begins with an older row", () => {
    const result = ok(xml(
      row({ id: "older", data_ksiegowa: "2026-03-01", saldo_po_operacji: "101.01" }, 1),
      row({ id: "newest-first", data_ksiegowa: "2026-04-01", saldo_po_operacji: "202.02" }, 2),
      row({ id: "newest-second", data_ksiegowa: "2026-04-01", saldo_po_operacji: "303.03" }, 3),
    ));
    expect(result.balance).toEqual({ minor: 20202, asOf: "2026-04-01" });
  });
});

describe("Sosna #75: adversarial XML structure", () => {
  it("decodes named and decimal/hexadecimal numeric references", () => {
    const result = ok(xml(row({ nazwa1: "A &amp; B &#261; &#x105;" })));
    expect(result.rows[0]?.merchant).toBe("A & B ą ą");
    expect(result.rows[0]?.merchantKey).toBe(deriveMerchantKey("A & B ą ą"));
  });

  it("refuses unknown entities, CDATA, a DOCTYPE, and a nested field element", () => {
    refused(xml(row({ nazwa1: "A &unknown; B" })));
    refused(xml(row({ tresc1: "<![CDATA[title]]>" })));
    refused(`<!DOCTYPE operacje>${xml(row())}`);
    refused(xml(row({ nazwa1: "A <part>B</part>" })));
  });

  it("skips comments between fields and ignores an unknown flat row element", () => {
    const source = xml(row()).replace("</id><data_waluty>", "</id><!-- invented note --><extra>ignored</extra><data_waluty>");
    expect(ok(source).rows[0]?.entryReference).toBe("invented-001");
  });

  it("reports what happens for duplicate operation ids without imposing AC3 on this parser", () => {
    const result = ok(xml(row({ id: "same" }, 1), row({ id: "same", kwota: "0.01" }, 2)));
    expect(result.rows.map((r) => r.entryReference)).toEqual(["same", "same"]);
  });
});
