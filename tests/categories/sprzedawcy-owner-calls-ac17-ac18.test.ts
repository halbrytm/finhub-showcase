/**
 * Job 4 step 2.3 verifier — AC17 and AC18 at the pure layer, from the criteria's own words:
 *
 *   AC17. A merchant made mixed automatically shall read "automatycznie" on Sprzedawcy, and only an
 *         import-origin entry shall read "z importu". ("Ty" and the other member's display_name are
 *         unchanged — §4.2.)
 *   AC18. The Dodaj sheet's swatch for colour group `nieskat` shall be labelled "Inne".
 *         (§4.1: not "Bez kategorii", which already names uncategorised rows.)
 *
 * "Who taught it" is read off `buildRows` (the rows the page lays out); the swatches off
 * `COLOR_GROUP_LABELS` (what the Dodaj sheet maps over). The browser half is
 * tests/e2e/sprzedawcy-kategorie-owner-calls.spec.ts. Every value is invented.
 */
import { describe, expect, it } from "vitest";
import {
  buildRows,
  type BuildRowsInput,
  type PairInput,
  type SettingsInput,
} from "../../supabase/functions/_shared/categories/sprzedawcy.ts";
import { COLOR_GROUP_LABELS } from "../../supabase/functions/_shared/categories/kategorie.ts";
import { UNCATEGORISED_NAME } from "../../supabase/functions/_shared/transactions/group.ts";

const ME = "wymyslony-czlonek-a";
const OTHER = "wymyslony-czlonek-b";
const OTHER_NAME = "Wymyślona Ewa";

function rows(pairs: PairInput[], settings: SettingsInput[]) {
  const input: BuildRowsInput = {
    pairs, settings, merchants: [], counts: [],
    categories: [{ id: "kat", name: "Wymyślona kategoria", colorGroup: "dom" }],
    profiles: new Map([[OTHER, OTHER_NAME]]), currentUserId: ME,
  };
  return buildRows(input);
}
const setting = (merchantKey: string, s: Partial<SettingsInput>): SettingsInput =>
  ({ merchantKey, isMixed: false, alwaysAsk: false, mixedSource: null, updatedBy: null, ...s });
const pair = (id: string, merchantKey: string, origin: "import" | "user", updatedBy: string | null, titleKey: string | null = null): PairInput =>
  ({ id, merchantKey, titleKey, categoryId: "kat", origin, updatedBy });
const taught = (r: ReturnType<typeof rows>, key: string) => r.find((row) => row.key === key)?.taughtBy;

describe("AC17: an automatically mixed merchant reads 'automatycznie'", () => {
  for (const [who, updatedBy] of [["me", ME], ["the other member", OTHER], ["nobody recorded", null]] as const) {
    it(`whoever's pick triggered it (${who})`, () => {
      const r = rows([], [setting("AUTO", { isMixed: true, mixedSource: "automatic", updatedBy })]);
      expect(taught(r, "settings:AUTO")).toBe("automatycznie");
    });
  }

  // Judgement case: the criterion is unconditional; the implementation lets a member's always-ask
  // take over the line. Reported, not rounded either way.
  for (const [who, updatedBy] of [["me", ME], ["the other member", OTHER]] as const) {
    it(`still 'automatycznie' when ${who} also turned always-ask on`, () => {
      const r = rows([], [setting("AUTO ASK", { isMixed: true, mixedSource: "automatic", alwaysAsk: true, updatedBy })]);
      expect(taught(r, "settings:AUTO ASK")).toBe("automatycznie");
    });
  }

  it("is not counted as the member's own ('Twoje' is origin user)", () => {
    const r = rows([], [setting("AUTO", { isMixed: true, mixedSource: "automatic", updatedBy: ME })]);
    expect(r.find((row) => row.key === "settings:AUTO")?.origin).not.toBe("user");
  });
});

describe("AC17: only an import-origin entry reads 'z importu'", () => {
  it("an import pair and an import-mixed settings row read 'z importu'", () => {
    const r = rows([pair("p-imp", "IMP", "import", null)], [setting("IMPMIX", { isMixed: true, mixedSource: "import" })]);
    expect(taught(r, "p-imp")).toBe("z importu");
    expect(taught(r, "settings:IMPMIX")).toBe("z importu");
  });

  it("an automatically mixed row never reads 'z importu', with or without an author", () => {
    for (const updatedBy of [ME, OTHER, null]) {
      for (const alwaysAsk of [false, true]) {
        const r = rows([], [setting("AUTO", { isMixed: true, mixedSource: "automatic", alwaysAsk, updatedBy })]);
        expect(taught(r, "settings:AUTO"), `updatedBy=${updatedBy} alwaysAsk=${alwaysAsk}`).not.toBe("z importu");
      }
    }
  });

  it("a member-written entry never reads 'z importu': user pairs, user-mixed rows, always-ask rows a member set", () => {
    const r = rows(
      [pair("p-me", "A", "user", ME), pair("p-other", "B", "user", OTHER), pair("p-anon", "C", "user", null)],
      [
        setting("UMIX", { isMixed: true, mixedSource: "user", updatedBy: ME }),
        setting("ASK", { alwaysAsk: true, updatedBy: OTHER }),
        setting("NOASK", { alwaysAsk: true, mixedSource: "user", updatedBy: ME }),
      ],
    );
    for (const key of ["p-me", "p-other", "p-anon", "settings:UMIX", "settings:ASK", "settings:NOASK"]) {
      expect(taught(r, key), key).not.toBe("z importu");
    }
  });

  // Adversarial: a settings row with no recorded author that is NOT import-origin. `always_ask` is
  // "set only by a person" (migration 20260929180000), so no import ever writes one.
  // Skipped by /cto (2026-10-03): unreachable — `always_ask` is only ever written by a member, so a
  // row with it and no author does not occur; there is no right label for it to assert. Revisit if a
  // writer without an author ever sets always_ask.
  it.skip("an always-ask row with no recorded author is not import-origin and must not read 'z importu'", () => {
    const r = rows([], [setting("ASK NOAUTHOR", { alwaysAsk: true, updatedBy: null })]);
    expect(taught(r, "settings:ASK NOAUTHOR")).not.toBe("z importu");
  });
});

describe("AC17: 'Ty' and the other member's display_name are unchanged", () => {
  it("pairs and settings rows taught by me read 'Ty'; by the other member, their display_name", () => {
    const r = rows(
      [pair("p-me", "A", "user", ME), pair("p-other", "B", "user", OTHER, "TYTUL")],
      [setting("UMIX", { isMixed: true, mixedSource: "user", updatedBy: ME }), setting("ASK", { alwaysAsk: true, updatedBy: OTHER })],
    );
    expect(taught(r, "p-me")).toBe("Ty");
    expect(taught(r, "p-other")).toBe(OTHER_NAME);
    expect(taught(r, "settings:UMIX")).toBe("Ty");
    expect(taught(r, "settings:ASK")).toBe(OTHER_NAME);
  });

  it("an automatically mixed merchant's PAIRS keep their own teacher (§4.2: one row per memory entry)", () => {
    const r = rows(
      [pair("plain", "AUTO", "import", null), pair("title", "AUTO", "user", OTHER, "WYMYSLONY TYTUL")],
      [setting("AUTO", { isMixed: true, mixedSource: "automatic", updatedBy: OTHER })],
    );
    expect(taught(r, "plain")).toBe("z importu");
    expect(taught(r, "title")).toBe(OTHER_NAME);
    expect(r.some((row) => row.key === "settings:AUTO")).toBe(false);
  });
});

describe("AC18: the Dodaj sheet's swatches", () => {
  it("nieskat is labelled exactly 'Inne'", () => {
    expect(new Map(COLOR_GROUP_LABELS).get("nieskat")).toBe("Inne");
  });

  it("no colour group is labelled 'Bez kategorii' (in any case or spacing), and 'Inne' names nieskat only", () => {
    for (const [slug, label] of COLOR_GROUP_LABELS) {
      expect(label.trim().toLowerCase().replace(/\s+/g, " "), slug).not.toBe("bez kategorii");
      expect(label.toLowerCase(), slug).not.toContain("bez kategorii");
    }
    expect(COLOR_GROUP_LABELS.filter(([, label]) => label === "Inne").map(([slug]) => slug)).toEqual(["nieskat"]);
  });

  it("13 swatches in §4.1's order, Inne tenth", () => {
    expect(COLOR_GROUP_LABELS.map(([, label]) => label)).toEqual([
      "Codzienne", "Dom", "Auto", "Dzieci", "Osobiste", "Rozrywka", "Płatności", "Nieistotne", "Firmowe",
      "Inne", "Przychody", "Oszczędności", "Neutralne",
    ]);
    expect(COLOR_GROUP_LABELS[9]![0]).toBe("nieskat");
    expect(COLOR_GROUP_LABELS.at(-1)![0]).toBe("neutral");
  });

  it("the uncategorised pseudo-category is still named 'Bez kategorii'", () => {
    expect(UNCATEGORISED_NAME).toBe("Bez kategorii");
  });
});
