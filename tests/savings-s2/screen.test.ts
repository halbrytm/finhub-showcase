/**
 * #153 Savings S2 verifier: what the savings screens show, as pure functions
 * (.ai/specs/2026-10-24-savings-detail.md §4.2, §4.3; AC7, AC8 as shown, AC10–AC14, AC18, AC19; the impl
 * brief's copy for the mixed-currency and archive lines). The figures are S1's (verified, #152): the
 * fixtures go through S1's real `buildSavings`, and every expected text below was worked out by hand from
 * the spec's words on these invented inputs (the running balances are in the comments) — never read back
 * from `screen.ts`. The browser-only parts (taps, fades, Back, the address) are in tests/e2e/savings.spec.ts.
 *
 * Every value is invented. No database.
 */
import { describe, expect, it } from "vitest";
import { buildSavings, type PositionSeries, type SavingsView } from "../../supabase/functions/_shared/savings/series.ts";
import type {
  ManualItemInput,
  StatementAccountInput,
  StatementRowInput,
} from "../../supabase/functions/_shared/savings/types.ts";
import type { ChartScale } from "../../supabase/functions/_shared/savings/screen.ts";
import { monthsBackBucket } from "../../supabase/functions/_shared/usage/buckets.ts";

// The module under test. `FINHUB_S2_MUTANT` points the suite at a mutated copy outside the repository
// (the verifier's mutation runs); unset, it is the real one.
type Screen = typeof import("../../supabase/functions/_shared/savings/screen.ts");
const screen: Screen = process.env["FINHUB_S2_MUTANT"]
  ? await import(/* @vite-ignore */ process.env["FINHUB_S2_MUTANT"])
  : await import("../../supabase/functions/_shared/savings/screen.ts");
const {
  allTransactionsHref,
  archiveDropLines,
  chartScale,
  interestSection,
  listTitle,
  listTotal,
  monthRows,
  monthTransactionsHref,
  positionChart,
  positionHeader,
  positionNumbers,
  positionRows,
  savingsChart,
  savingsHeader,
  savingsNumbers,
} = screen;

const MINUS = "−";
const NBSP = /[   ]/g;
/** Texts compared with every kind of space as one plain space, and the minus sign as „−”. */
const norm = (text: string) => text.replace(NBSP, " ").replace(/-/g, MINUS);

const TODAY = "2026-10-25";
const MONTHS = [
  "2025-11", "2025-12", "2026-01", "2026-02", "2026-03", "2026-04",
  "2026-05", "2026-06", "2026-07", "2026-08", "2026-09", "2026-10",
];
const INTEREST = "cat-invented-interest";

const BONDS = "11111111-1111-4111-8111-111111111111";
const DEPOSIT = "22222222-2222-4222-8222-222222222222";
const ACCOUNT = "33333333-3333-4333-8333-333333333333";

let seq = 0;
function row(bookingDate: string, direction: "CRDT" | "DBIT", amountMinor: number, extra: Partial<StatementRowInput> = {}): StatementRowInput {
  seq += 1;
  return { id: `row-${seq}`, bookingDate, direction, amountMinor, currency: "PLN", categoryId: null, paired: false, extraParts: [], ...extra };
}

/**
 * „Obligacje testowe”, manual, active: 60 000,00 zł on 31.10.2025, then +700 zł at every month end up to
 * 30.09.2026 (67 700,00 zł), and 68 450,00 zł on 15.10.2026 (+750).
 *   month-end: lis 60 700 · gru 61 400 · sty 62 100 · lut 62 800 · mar 63 500 · kwi 64 200 · maj 64 900 ·
 *              cze 65 600 · lip 66 300 · sie 67 000 · wrz 67 700 · paź 68 450
 */
function bonds(): ManualItemInput {
  const ends = ["2025-10-31", "2025-11-30", "2025-12-31", "2026-01-31", "2026-02-28", "2026-03-31", "2026-04-30",
    "2026-05-31", "2026-06-30", "2026-07-31", "2026-08-31", "2026-09-30"];
  const entries = ends.map((asOf, i) => ({ asOf, amountMinor: 6_000_000 + i * 70_000 }));
  entries.push({ asOf: "2026-10-15", amountMinor: 6_845_000 });
  return { id: BONDS, name: "Obligacje testowe", itemGroup: "oszczednosci", position: 1, createdAt: "2025-01-01T09:00:00Z", archivedAt: null, entries };
}

/**
 * „Lokata testowa”, manual, archived 10.03.2026: 11 600 zł on 15.12.2025, 11 550 zł on 20.01.2026.
 *   lis no data · gru 11 600 (first month: no change) · sty 11 550 (−50) · lut 11 550 (0) · from mar omitted,
 *   the March total carrying its drop of −11 550 zł.
 */
function deposit(): ManualItemInput {
  return {
    id: DEPOSIT, name: "Lokata testowa", itemGroup: "oszczednosci", position: 2, createdAt: "2025-02-01T09:00:00Z",
    archivedAt: "2026-03-10T10:00:00Z",
    entries: [{ asOf: "2025-12-15", amountMinor: 1_160_000 }, { asOf: "2026-01-20", amountMinor: 1_155_000 }],
  };
}

/**
 * „Konto testowe”, a statement account: one upload, 41 200,00 zł as of 3.10.2026. Rows:
 *   5.07 DBIT 2 200 paired (wypłata) · 10.09 CRDT 800 paired (wpłata) · 30.09 CRDT 200 interest ·
 *   1.10 CRDT 200 interest · 2.10 CRDT 800 paired.
 *   month-end: wrz = 41 200 − (200 + 800) = 40 200 · sie = 40 200 − 1 000 = 39 200 · lip 39 200 ·
 *              cze = 39 200 + 2 200 = 41 400, and 41 400 back to lis (and paź 2025) ·
 *              paź (today, after the upload) carries 41 200 „do wyciągu z 3.10”.
 *   change: lis–cze 0 · lip −2 200 · sie 0 · wrz +1 000 · paź +1 000.
 */
function account(interestRows = true): StatementAccountInput {
  const interest = interestRows ? { categoryId: INTEREST } : {};
  return {
    id: ACCOUNT, name: "Konto testowe",
    uploads: [{ id: "upload-1", balanceMinor: 4_120_000, balanceAsOf: "2026-10-03", uploadedAt: "2026-10-04T08:00:00Z" }],
    rows: [
      row("2026-07-05", "DBIT", 220_000, { paired: true }),
      row("2026-09-10", "CRDT", 80_000, { paired: true }),
      row("2026-09-30", "CRDT", 20_000, interest),
      row("2026-10-01", "CRDT", 20_000, interest),
      row("2026-10-02", "CRDT", 80_000, { paired: true }),
    ],
    earlierRows: [],
    oldestBookingDate: "2025-06-01",
  };
}

function view(manual: ManualItemInput[] = [bonds(), deposit()], accounts: StatementAccountInput[] = [account()]): SavingsView {
  return buildSavings({
    today: TODAY, months: MONTHS, rowsFrom: "2025-01-01", manualItems: manual, statementAccounts: accounts,
    interestCategoryIds: new Set([INTEREST]),
  });
}

function seriesOf(v: SavingsView, id: string): PositionSeries {
  const found = v.positions.find((p) => p.position.id === id);
  if (!found) throw new Error(`no position ${id}`);
  return found;
}

const NONE = new Set<string>();

// ---------------------------------------------------------------------------------------------------------
// §4.2 header (AC9 entry, AC12, AC13)
// ---------------------------------------------------------------------------------------------------------

describe("§4.2 header: today with nothing selected, the selected month otherwise (AC9, AC12, AC13)", () => {
  // Totals: paź = 68 450 + 41 200 = 109 650 zł; change paź = +750 + 1 000 = +1 750 zł.
  //         lip = 66 300 + 39 200 = 105 500 zł; change lip = +700 − 2 200 = −1 500 zł.
  it("no month selected (Stan): today's total, its change and „dziś · w październiku”", () => {
    const h = savingsHeader(view(), "stan", null);
    expect(norm(h.figure)).toBe("109 650,00 zł");
    expect(norm(h.chip.text)).toBe("+1 750 zł");
    expect(h.chip.tone).toBe("gain");
    expect(norm(h.description)).toBe("dziś · w październiku");
    expect(h.incomplete).toBeNull();
  });

  it("a past month selected (Stan): that month's end and its change, „na koniec lipca · w miesiącu”", () => {
    const h = savingsHeader(view(), "stan", "2026-07");
    expect(norm(h.figure)).toBe("105 500,00 zł");
    expect(norm(h.chip.text)).toBe(`${MINUS}1 500 zł`);
    expect(h.chip.tone).toBe("loss");
    expect(norm(h.description)).toBe("na koniec lipca · w miesiącu");
  });

  it("the current month tapped is a selection like any month, labelled „na dziś”", () => {
    const h = savingsHeader(view(), "stan", "2026-10");
    expect(norm(h.figure)).toBe("109 650,00 zł");
    expect(norm(h.description)).toContain("na dziś");
  });

  it("Zmiana with a month selected: the month's total change is the figure (frame O2d)", () => {
    const h = savingsHeader(view(), "zmiana", "2026-07");
    expect(norm(h.figure)).toBe(`${MINUS}1 500 zł`);
    expect(norm(h.description)).toBe("w lipcu 2026 · razem wszystkie pozycje");
  });

  it("clearing the selection (null again) shows today, in either mode (AC13)", () => {
    for (const mode of ["stan", "zmiana"] as const) {
      expect(savingsHeader(view(), mode, null)).toEqual(savingsHeader(view(), "stan", null));
    }
  });
});

// ---------------------------------------------------------------------------------------------------------
// §4.2 chart: Stan stacks balances, Zmiana stacks changes (AC10), no segment without data (AC7)
// ---------------------------------------------------------------------------------------------------------

describe("§4.2 chart bars (AC7, AC10)", () => {
  it("Stan: each bar is the stack of the month-end balances, one segment per position in its colour", () => {
    const v = view();
    const chart = savingsChart(v, "stan", 120);
    const july = chart.bars.find((b) => b.month === "2026-07")!;
    // 66 300 + 39 200 = 105 500 zł; the archived deposit has nothing in July.
    expect(july.high).toBe(10_550_000);
    expect(july.low).toBe(0);
    const sized = july.segments.filter((s) => s.to - s.from > 0);
    expect(sized.map((s) => s.to - s.from).sort((a, b) => a - b)).toEqual([3_920_000, 6_630_000]);
    for (const s of sized) {
      const owner = v.positions.find((p) => s.id.endsWith(p.position.key))!;
      expect(s.colour).toBe(owner.position.colour);
    }
  });

  it("Zmiana: gains above zero and losses below, each the position's own change (AC10)", () => {
    const chart = savingsChart(view(), "zmiana", 120);
    // July: bonds +700 (above), the account −2 200 (below).
    const july = chart.bars.find((b) => b.month === "2026-07")!;
    expect(july.high).toBe(70_000);
    expect(july.low).toBe(-220_000);
    const sized = july.segments.filter((s) => s.to !== s.from);
    const above = sized.filter((s) => s.from >= 0);
    const below = sized.filter((s) => s.to <= 0);
    expect(above.map((s) => s.to - s.from)).toEqual([70_000]);
    expect(below.map((s) => s.to - s.from)).toEqual([220_000]);
    expect(above.length + below.length).toBe(sized.length);
    // January: bonds +700 above, the deposit −50 below.
    const january = chart.bars.find((b) => b.month === "2026-01")!;
    expect(january.high).toBe(70_000);
    expect(january.low).toBe(-5_000);
  });

  it("AC7: a position with no data in a month has no segment in that bar (the deposit in November)", () => {
    const v = view();
    const deposit = seriesOf(v, DEPOSIT).position.key;
    for (const mode of ["stan", "zmiana"] as const) {
      const november = savingsChart(v, mode, 120).bars.find((b) => b.month === "2025-11")!;
      const seg = november.segments.find((s) => s.id.endsWith(deposit));
      expect(seg === undefined || seg.to - seg.from === 0, mode).toBe(true);
    }
  });

  it("a position's own chart in Zmiana: losses red, gains in its colour (frames O3c/O3d)", () => {
    const s = seriesOf(view(), ACCOUNT);
    const chart = positionChart(s, "zmiana", 100);
    const july = chart.bars.find((b) => b.month === "2026-07")!;
    const sept = chart.bars.find((b) => b.month === "2026-09")!;
    const julySeg = july.segments.find((x) => x.to !== x.from)!;
    const septSeg = sept.segments.find((x) => x.to !== x.from)!;
    expect(julySeg.to).toBe(0);
    expect(julySeg.from).toBe(-220_000);
    expect(septSeg.colour).toBe(s.position.colour);
    expect(julySeg.colour).not.toBe(s.position.colour);
  });
});

// ---------------------------------------------------------------------------------------------------------
// AC11: the value scale
// ---------------------------------------------------------------------------------------------------------

/** A „round” level in whole złoty: at most two significant digits (1, 1,5, 2, 2,5, 70, 140 tys., 750 …). */
function isRound(minor: number): boolean {
  if (minor % 100 !== 0) return false;
  let zl = Math.abs(minor / 100);
  if (zl === 0) return true;
  while (zl % 10 === 0) zl /= 10;
  return zl < 100;
}

/** AC11 in the criterion's words, checked on one scale. */
function expectAc11(scale: ChartScale, mode: "stan" | "zmiana", maxPositive: number, minNegative: number, what: string) {
  const values = scale.levels.map((l) => l.value);
  const nonZero = values.filter((v) => v !== 0);
  expect(nonZero.length, `${what}: 2–3 round levels, got ${scale.levels.map((l) => l.label).join(" | ")}`).toBeGreaterThanOrEqual(2);
  expect(nonZero.length, `${what}: 2–3 round levels, got ${scale.levels.map((l) => l.label).join(" | ")}`).toBeLessThanOrEqual(3);
  for (const level of scale.levels) {
    expect(isRound(level.value), `${what}: ${level.label} is round`).toBe(true);
    const zl = Math.abs(level.value) / 100;
    expect(level.label.includes("tys."), `${what}: „tys.” from 1 000 zł (${level.label})`).toBe(zl >= 1000);
  }
  // Every bar fits the plot.
  expect(scale.top, what).toBeGreaterThanOrEqual(maxPositive);
  expect(scale.bottom, what).toBeLessThanOrEqual(minNegative);
  if (mode === "zmiana") {
    expect(values, `${what}: Zmiana always has a 0 level`).toContain(0);
    expect(values.some((v) => v < 0), `${what}: a negative level exactly when a bar is below zero`).toBe(minNegative < 0);
  } else {
    expect(values.some((v) => v < 0), `${what}: Stan has no negative level`).toBe(false);
  }
  // Levels on the side the bars are: a positive one when a bar is above zero.
  if (maxPositive > 0) expect(values.some((v) => v > 0), `${what}: a positive level for bars above zero`).toBe(true);
}

describe("AC11: every chart shows 2–3 round levels; Zmiana a 0 level and a negative one when a bar is below zero", () => {
  it("frame O2's own values: 141 950 zł tallest → 70 and 140 tys.", () => {
    const scale = chartScale(14_195_000, 0, "stan", 120);
    expectAc11(scale, "stan", 14_195_000, 0, "O2");
    expect(scale.levels.map((l) => norm(l.label))).toEqual(["140 tys.", "70 tys.", "0"]);
  });

  it("frame O2c's own values: gains up to about +4 900 zł, a loss of about −900 zł", () => {
    const scale = chartScale(490_000, -90_000, "zmiana", 120);
    expectAc11(scale, "zmiana", 490_000, -90_000, "O2c");
  });

  it("frame O3c's: +750 zł a month, no loss → signed levels in zł, no „tys.”", () => {
    const scale = chartScale(75_000, 0, "zmiana", 100);
    expectAc11(scale, "zmiana", 75_000, 0, "O3c");
    for (const l of scale.levels.filter((x) => x.value > 0)) expect(l.label.startsWith("+")).toBe(true);
  });

  it("a sweep of tallest bars from 1 zł to 5 mln zł, Stan, at both plot heights", () => {
    for (let max = 100; max <= 500_000_000; max = Math.ceil(max * 1.37)) {
      for (const h of [100, 120]) expectAc11(chartScale(max, 0, "stan", h), "stan", max, 0, `stan max=${max} h=${h}`);
    }
  });

  it("a sweep of Zmiana bars with gains and losses of comparable size", () => {
    for (let max = 10_000; max <= 5_000_000; max = Math.ceil(max * 1.9)) {
      for (const ratio of [0.1, 0.3, 1, 3]) {
        const min = -Math.round(max * ratio);
        for (const h of [100, 120]) expectAc11(chartScale(max, min, "zmiana", h), "zmiana", max, min, `zmiana ${max}/${min} h=${h}`);
      }
    }
  });

  it("Zmiana with losses only: a 0 level and negative levels", () => {
    const scale = chartScale(0, -150_000, "zmiana", 120);
    expect(scale.levels.map((l) => l.value)).toContain(0);
    expect(scale.levels.some((l) => l.value < 0)).toBe(true);
    expect(scale.levels.every((l) => l.value <= 0)).toBe(true);
  });

  it("this fixture's savings chart and account detail, both modes", () => {
    const v = view();
    for (const mode of ["stan", "zmiana"] as const) {
      const chart = savingsChart(v, mode, 120);
      const hi = Math.max(0, ...chart.bars.map((b) => b.high));
      const lo = Math.min(0, ...chart.bars.map((b) => b.low));
      expectAc11(chart.scale, mode, hi, lo, `savings ${mode}`);
      const detail = positionChart(seriesOf(v, ACCOUNT), mode, 100);
      const dhi = Math.max(0, ...detail.bars.map((b) => b.high));
      const dlo = Math.min(0, ...detail.bars.map((b) => b.low));
      expectAc11(detail.scale, mode, dhi, dlo, `account detail ${mode}`);
    }
  });

  // Adversarial: a savings account fed +1 000 zł a month, with one month of a −20 000 zł withdrawal — the
  // Sosna pattern of frame O3d with a bigger withdrawal. The bars above zero are real; the scale must still
  // show 2–3 levels and one above zero.
  it("adversarial: a detail in Zmiana with +1 000 zł months and one −20 000 zł month", () => {
    const scale = chartScale(100_000, -2_000_000, "zmiana", 100);
    expectAc11(scale, "zmiana", 100_000, -2_000_000, "big withdrawal");
  });

  it("adversarial: the same on the savings screen (120 px) with +2 000 zł months and −30 000 zł once", () => {
    const scale = chartScale(200_000, -3_000_000, "zmiana", 120);
    expectAc11(scale, "zmiana", 200_000, -3_000_000, "big withdrawal, savings");
  });

  // Adversarial: a manual position never updated in a year (frame O2c's WrzosBank „bez zmiany”) has a Zmiana
  // chart of zeros; the criterion says every chart has 2–3 levels.
  it("adversarial: a position whose every change is 0 still has a scale with levels (Zmiana)", () => {
    const flat: ManualItemInput = {
      id: "44444444-4444-4444-8444-444444444444", name: "Konto bez zmian", itemGroup: "oszczednosci", position: 3,
      createdAt: "2025-03-01T09:00:00Z", archivedAt: null, entries: [{ asOf: "2025-09-30", amountMinor: 1_000_000 }],
    };
    const s = seriesOf(view([flat], []), flat.id);
    const chart = positionChart(s, "zmiana", 100);
    const values = chart.scale.levels.map((l) => l.value);
    expect(values).toContain(0);
    expect(values.filter((v) => v !== 0).length, `levels: ${chart.scale.levels.map((l) => l.label).join(" | ")}`).toBeGreaterThanOrEqual(2);
  });
});

// ---------------------------------------------------------------------------------------------------------
// The line under the chart (§4.2) and the archive line (impl brief, /pm-cpo)
// ---------------------------------------------------------------------------------------------------------

describe("§4.2 the one line under the chart", () => {
  // Total change per month (Σ of positions with data in both months, plus the archive drop):
  //   lis +700 · gru +700 · sty +700 − 50 = +650 · lut +700 · mar +700 − 11 550 = −10 850 · kwi +700 · maj +700 ·
  //   cze +700 · lip +700 − 2 200 = −1 500 · sie +700 · wrz +700 + 1 000 = +1 700 · paź +750 + 1 000 = +1 750
  //   Σ = 7 × 700 + 650 + 1 700 + 1 750 − 10 850 − 1 500 = −3 350 zł; average −3 350 / 12 = −279,17 → −279 zł.
  //   Base for the per cent: the total at the end of October 2025 = 60 000 + 41 400 = 101 400 zł (the deposit
  //   had no data yet): −3 350 / 101 400 = −3,3 % → −3 %.
  it("Stan, today: the change in the month and over 12 months with %", () => {
    const [left, right] = savingsNumbers(view(), "stan", "2026-10");
    expect(norm(left.text)).toBe("W październiku +1 750 zł");
    expect(norm(right.text)).toBe(`12 mies. ${MINUS}3 350 zł (${MINUS}3%)`);
    expect(right.tone).toBe("loss");
  });

  it("Zmiana: the change in the shown month and the monthly average", () => {
    const [left, right] = savingsNumbers(view(), "zmiana", "2026-07");
    expect(norm(left.text)).toBe(`W lipcu ${MINUS}1 500 zł`);
    expect(norm(right.text)).toBe(`Średnio ${MINUS}279 zł / mies.`);
  });

  it("the archive line, in Zmiana only: „{nazwa} zarchiwizowana w {miesiącu}: −{kwota}”", () => {
    expect(archiveDropLines(view(), "zmiana").map(norm)).toEqual([`Lokata testowa zarchiwizowana w marcu: ${MINUS}11 550 zł`]);
    expect(archiveDropLines(view(), "stan")).toEqual([]);
  });

  it("no archive line when no month in view has an archive drop", () => {
    expect(archiveDropLines(view([bonds()]), "zmiana")).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------------------
// The list per mode (AC2 shown, AC7, AC8, AC12, AC14)
// ---------------------------------------------------------------------------------------------------------

describe("§4.2 the list of positions, per mode and month", () => {
  it("Stan today: every position but the archived one, its month-end balance, source and change in the month, and „Razem”", () => {
    const rows = positionRows(view(), "stan", null, NONE);
    expect(rows.map((r) => r.name)).toEqual(["Obligacje testowe", "Konto testowe"]);
    expect(rows.map((r) => norm(r.amount ?? ""))).toEqual(["68 450,00 zł", "41 200,00 zł"]);
    expect(norm(rows[0]!.meta)).toContain("ręcznie");
    expect(norm(rows[0]!.meta)).toContain("w miesiącu +750 zł");
    expect(norm(rows[1]!.meta)).toContain("plik XML");
    expect(norm(rows[1]!.meta)).toContain("w miesiącu +1 000 zł");
    // AC4a's label, carried after the newest upload.
    expect(norm(rows[1]!.meta)).toContain("do wyciągu z 3.10");
    const total = listTotal(view(), "stan", null);
    expect(total.label).toBe("Razem");
    expect(norm(total.amount)).toBe("109 650,00 zł");
    expect(listTitle(view(), "stan", null)).toBe("POZYCJE · DZIŚ");
  });

  it("AC12, Stan with July selected: July's month-end balances", () => {
    const rows = positionRows(view(), "stan", "2026-07", NONE);
    expect(rows.map((r) => [r.name, norm(r.amount ?? "")])).toEqual([
      ["Obligacje testowe", "66 300,00 zł"],
      ["Konto testowe", "39 200,00 zł"],
    ]);
    expect(norm(listTotal(view(), "stan", "2026-07").amount)).toBe("105 500,00 zł");
    expect(listTitle(view(), "stan", "2026-07")).toBe("POZYCJE · NA KONIEC LIPCA");
  });

  it("AC8 as shown: the archived item appears in February (it had a balance), not in March, not today", () => {
    const names = (sel: string | null) => positionRows(view(), "stan", sel, NONE).map((r) => r.name);
    expect(names("2026-02")).toContain("Lokata testowa");
    expect(names("2026-03")).not.toContain("Lokata testowa");
    expect(names(null)).not.toContain("Lokata testowa");
    expect(names("2026-10")).not.toContain("Lokata testowa");
  });

  it("AC7: an active position with no data in the shown month says „brak danych”, in both modes", () => {
    const young: ManualItemInput = {
      id: "55555555-5555-4555-8555-555555555555", name: "Nowa lokata", itemGroup: "oszczednosci", position: 3,
      createdAt: "2026-06-20T09:00:00Z", archivedAt: null, entries: [{ asOf: "2026-07-03", amountMinor: 500_000 }],
    };
    const v = view([bonds(), young], [account()]);
    for (const mode of ["stan", "zmiana"] as const) {
      const r = positionRows(v, mode, "2026-06", NONE).find((x) => x.name === "Nowa lokata");
      expect(r, mode).toBeDefined();
      expect(r!.amount, mode).toBe("brak danych");
    }
    expect(positionRows(v, "stan", "2026-07", NONE).find((x) => x.name === "Nowa lokata")!.amount).not.toBe("brak danych");
  });

  it("§4.2: an archived item appears only in months where it had a balance (not in November, before its first entry)", () => {
    expect(positionRows(view(), "stan", "2025-11", NONE).map((r) => r.name)).not.toContain("Lokata testowa");
    expect(positionRows(view(), "stan", "2025-12", NONE).map((r) => r.name)).toContain("Lokata testowa");
  });

  it("AC14, Zmiana: each position's change, signed; manual: the update date; statement: the parts", () => {
    const rows = positionRows(view(), "zmiana", null, NONE);
    const [b, a] = rows;
    expect(norm(b!.amount!)).toBe("+750 zł");
    expect(b!.tone).toBe("gain");
    expect(norm(b!.meta)).toContain("15.10");
    expect(norm(a!.amount!)).toBe("+1 000 zł");
    expect(norm(a!.meta)).toContain("wpłaty +800");
    expect(norm(a!.meta)).toContain("odsetki +200");
    const total = listTotal(view(), "zmiana", null);
    expect(norm(total.amount)).toBe("+1 750 zł");
  });

  it("AC14 + AC12, Zmiana with July selected: the loss signed and red, its parts „wypłaty −2 200”", () => {
    const rows = positionRows(view(), "zmiana", "2026-07", NONE);
    const a = rows.find((r) => r.name === "Konto testowe")!;
    expect(norm(a.amount!)).toBe(`${MINUS}2 200 zł`);
    expect(a.tone).toBe("loss");
    expect(norm(a.meta)).toContain(`wypłaty ${MINUS}2 200`);
    const b = rows.find((r) => r.name === "Obligacje testowe")!;
    expect(norm(b.meta)).toContain("31.07");
  });

  it("a manual position not updated in the shown month says so in Zmiana (frame O2c „— bez zmiany”)", () => {
    const stale: ManualItemInput = { ...bonds(), entries: [{ asOf: "2026-08-31", amountMinor: 6_000_000 }] };
    const r = positionRows(view([stale], []), "zmiana", null, NONE)[0]!;
    expect(norm(r.meta)).toContain("31.08");
    expect(norm(r.amount!)).toBe("0 zł");
  });

  it("the stale dot only on today's list, for the keys given", () => {
    const v = view();
    const key = seriesOf(v, BONDS).position.key;
    expect(positionRows(v, "stan", null, new Set([key]))[0]!.stale).toBe(true);
    expect(positionRows(v, "stan", "2026-07", new Set([key]))[0]!.stale).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------------------
// Interest (§4.2, AC15 as shown) and the mixed-currency copy
// ---------------------------------------------------------------------------------------------------------

describe("§4.2 interest section", () => {
  // Interest rows: 30.09 +200, 1.10 +200 → paź +200, Jan–paź +400; wrz +200, Jan–wrz +200; lip +0.
  it("today: the month and from January", () => {
    const s = interestSection(view(), null)!;
    expect(s.rows.map((r) => [norm(r.label), norm(r.amount.text)])).toEqual([
      ["W październiku", "+200 zł"],
      ["Od początku roku", "+400 zł"],
    ]);
  });

  it("AC12, a selected month: that month and January to it", () => {
    const s = interestSection(view(), "2026-09")!;
    expect(norm(s.rows[0]!.amount.text)).toBe("+200 zł");
    expect(norm(s.rows[1]!.amount.text)).toBe("+200 zł");
    expect(norm(s.rows[1]!.label)).toContain("Styczeń");
  });

  it("statement accounts but no interest rows → „+0 zł”", () => {
    const s = interestSection(view([bonds()], [account(false)]), null)!;
    expect(s.rows.map((r) => norm(r.amount.text))).toEqual(["+0 zł", "+0 zł"]);
  });

  it("no statement accounts → no section", () => {
    expect(interestSection(view([bonds()], []), null)).toBeNull();
  });
});

describe("the mixed-currency copy decided by /pm-cpo", () => {
  function mixed() {
    const acc = account();
    return view([bonds()], [{ ...acc, rows: [...acc.rows, row("2026-08-14", "CRDT", 10_000, { currency: "EUR" })] }]);
  }
  it("the position: „Suma niedostępna: transakcja w innej walucie” as its second line, no amount", () => {
    const r = positionRows(mixed(), "stan", null, NONE).find((x) => x.name === "Konto testowe")!;
    expect(r.meta).toBe("Suma niedostępna: transakcja w innej walucie");
    expect(r.amount).toBeNull();
  });
  it("the header: „bez pozycji w innej walucie” under the total", () => {
    expect(savingsHeader(mixed(), "stan", null).incomplete).toBe("bez pozycji w innej walucie");
    expect(savingsHeader(view(), "stan", null).incomplete).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------------------
// §4.3 the detail (AC18, AC19, header, „brak danych przed”)
// ---------------------------------------------------------------------------------------------------------

describe("§4.3 position detail", () => {
  it("header, manual: colour, name, today's balance, the date of the latest update", () => {
    const s = seriesOf(view(), BONDS);
    const h = positionHeader(s);
    expect(h.name).toBe("Obligacje testowe");
    expect(h.colour).toBe(s.position.colour);
    expect(norm(h.balance)).toBe("68 450,00 zł");
    expect(norm(h.source)).toContain("15.10");
  });

  it("header, statement: „stan na {balance_as_of}” of the newest upload", () => {
    const h = positionHeader(seriesOf(view(), ACCOUNT));
    expect(norm(h.balance)).toBe("41 200,00 zł");
    expect(norm(h.source)).toContain("stan na 3.10");
  });

  it("AC18: month-end balances and changes month by month, newest first", () => {
    const { rows } = monthRows(seriesOf(view(), ACCOUNT));
    expect(rows.map((r) => r.month)).toEqual([...MONTHS].reverse());
    expect(rows.slice(0, 5).map((r) => [norm(r.balance), norm(r.change.text)])).toEqual([
      ["41 200,00 zł", "+1 000 zł"],
      ["40 200,00 zł", "+1 000 zł"],
      ["39 200,00 zł", "0 zł"],
      ["39 200,00 zł", `${MINUS}2 200 zł`],
      ["41 400,00 zł", "0 zł"],
    ]);
  });

  it("AC18, manual second line: the latest update in the month, or „bez aktualizacji — stan z {date}”", () => {
    const sparse: ManualItemInput = { ...bonds(), entries: [{ asOf: "2026-06-30", amountMinor: 6_000_000 }, { asOf: "2026-09-12", amountMinor: 6_100_000 }] };
    const { rows } = monthRows(seriesOf(view([sparse], []), BONDS));
    const by = (m: string) => norm(rows.find((r) => r.month === m)!.meta);
    expect(by("2026-09")).toContain("12.09");
    expect(by("2026-08")).toBe("bez aktualizacji — stan z 30.06");
  });

  it("AC19: every statement month row opens Transakcje for this account and that month", () => {
    const { rows } = monthRows(seriesOf(view(), ACCOUNT));
    for (const r of rows) {
      expect(r.transactionsHref).toBe(`/transakcje?miesiac=${r.month}&konto=${ACCOUNT}&zakres=miesiac`);
      // §4.3 amended (owner via /pm-cpo, 1894ad9): the row's chevron says it; the second line has no „transakcje ›”.
      expect(r.meta).not.toMatch(/transakcje|›/);
      // #161 follow-up (/pm-cpo): a line may break only after a „ · ” separator — every plain space follows a „·”.
      expect(r.meta.replace(/· /g, "")).not.toMatch(/ /);
    }
    for (const mode of ["stan", "zmiana"] as const) {
      for (const sel of [null, "2026-07", "2026-09"]) {
        for (const r of positionRows(view(), mode, sel, new Set<string>())) {
          expect(r.meta.replace(/· /g, ""), `${mode} ${sel} ${r.name}`).not.toMatch(/ /);
        }
      }
    }
    expect(monthTransactionsHref(ACCOUNT, "2026-04")).toBe(`/transakcje?miesiac=2026-04&konto=${ACCOUNT}&zakres=miesiac`);
  });

  it("a manual month row opens nothing", () => {
    for (const r of monthRows(seriesOf(view(), BONDS)).rows) expect(r.transactionsHref).toBeNull();
  });

  it("„Transakcje” (all months) is the AC19 link without `zakres` (spec §7)", () => {
    const href = allTransactionsHref(ACCOUNT, "2026-10");
    const url = new URL(href, "http://x");
    expect(url.pathname).toBe("/transakcje");
    expect(url.searchParams.get("konto")).toBe(ACCOUNT);
    expect(url.searchParams.has("zakres")).toBe(false);
  });

  it("a shorter history: „brak danych przed {miesiąc}” (the rule beside the frames)", () => {
    const young: ManualItemInput = { ...bonds(), entries: [{ asOf: "2026-07-03", amountMinor: 500_000 }] };
    const { rows, before } = monthRows(seriesOf(view([young], []), BONDS));
    expect(rows.map((r) => r.month)).toEqual(["2026-10", "2026-09", "2026-08", "2026-07"]);
    expect(before).toBe("brak danych przed lipcem");
  });

  it("the detail's Zmiana line: the shown month's change and the average", () => {
    // Account changes: lis–cze 0 (8 × 0), lip −2 200, sie 0, wrz +1 000, paź +1 000 → Σ −200 / 12 = −16,67 → −17 zł.
    const n = positionNumbers(seriesOf(view(), ACCOUNT), "zmiana", "2026-09")!;
    expect(norm(n[0].text)).toBe("We wrześniu +1 000 zł");
    expect(norm(n[1].text)).toBe(`Średnio ${MINUS}17 zł / mies.`);
  });
});

describe("usage: savings_chart.months_back buckets („Added 2026-10-24”: 0, 1-3, 4-11)", () => {
  it("buckets months before the current one", () => {
    expect([0, 1, 3, 4, 11].map(monthsBackBucket)).toEqual(["0", "1-3", "1-3", "4-11", "4-11"]);
    expect(monthsBackBucket(12)).toBe("12+");
    expect(monthsBackBucket(-1)).toBeNull();
  });
});
