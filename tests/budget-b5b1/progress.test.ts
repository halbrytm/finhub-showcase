import { describe, expect, it } from "vitest";
import { itemView } from "../../supabase/functions/_shared/budget/items.ts";
import { entry, input, pin, row, view } from "./fixtures.ts";

describe("AC36 expense progress and first-match statuses (§4.5)", () => {
  const expense = entry({
    payments: [{ month: 1, amountMinor: 300 }, { month: 6, amountMinor: 200 }, { month: 6, amountMinor: 500 }],
    refunds: [{ month: 2, amountMinor: 100 }, { month: 2, amountMinor: 60 }, { month: 12, amountMinor: 40 }],
  });

  it.each([
    [999, "w_trakcie"], [1000, "zrealizowana"], [1001, "zrealizowana"],
  ])("AC36 DBIT=%i compares inclusively to ALL payments, not the due subset (%s)", (spent, status) => {
    const result = view(expense, { rows: [row("debit", spent)], pins: [pin("debit")] });
    expect(result.progress).toEqual({
      kind: "wydatek", spentMinor: spent, refundedMinor: 0, plannedMinor: 1000, refundsPlannedMinor: 200,
    });
    expect(result.status).toBe(status);
  });

  it("AC36 a refund larger than all spending never reverses completion", () => {
    const result = view(expense, {
      rows: [row("a", 400), row("b", 600), row("refund", 1700, "CRDT"), row("unrelated", 99999)],
      pins: [pin("a"), pin("b"), pin("refund"), pin("unrelated", "other")],
    });
    expect(result.progress).toEqual({
      kind: "wydatek", spentMinor: 1000, refundedMinor: 1700, plannedMinor: 1000, refundsPlannedMinor: 200,
    });
    expect(result.status).toBe("zrealizowana");
    expect(result.refundOverdue).toBe(false);
  });

  it("CRDT alone is progress (w trakcie), never expense completion", () => {
    const result = view(entry(), { rows: [row("refund", 2000, "CRDT")], pins: [pin("refund")] });
    expect(result.progress).toEqual({
      kind: "wydatek", spentMinor: 0, refundedMinor: 2000, plannedMinor: 1000, refundsPlannedMinor: 0,
    });
    expect(result.status).toBe("w_trakcie");
  });

  it("no counted pins is planowana; an unpinned transaction does not start progress", () => {
    expect(view(entry(), { rows: [row("not-pinned", 9000)] }).status).toBe("planowana");
    expect(view().pieces).toEqual([]);
    expect(view().progress).toEqual({
      kind: "wydatek", spentMinor: 0, refundedMinor: 0, plannedMinor: 1000, refundsPlannedMinor: 0,
    });
  });

  it.each(["wydatek", "wplyw"] as const)("AC8 a %s suggestion is never shown or given a status", kind => {
    const suggestion = entry({ kind, suggestion: true, payments: [{ month: 1, amountMinor: 1 }] });
    expect(itemView(suggestion, input({ rows: [row("pin", 1000)], pins: [pin("pin", "item", null, kind)] }))).toBeNull();
  });
});

describe("AC37 before today's month, not the viewed month", () => {
  it.each(["wydatek", "wplyw"] as const)("%s due threshold is strict and precedes w trakcie", kind => {
    const item = entry({ kind, payments: [
      { month: 5, amountMinor: 300 }, { month: 5, amountMinor: 200 }, { month: 6, amountMinor: 500 },
    ] });
    for (const [amount, status] of [[499, "zalegla"], [500, "w_trakcie"], [1000, "zrealizowana"]] as const) {
      const result = view(item, {
        rows: [row("counted", amount, kind === "wplyw" ? "CRDT" : "DBIT")],
        pins: [pin("counted", "item", null, kind)],
      });
      expect(result.status, `amount=${amount}`).toBe(status);
    }
    expect(view(item).status).toBe("zalegla");
  });

  it.each(Array.from({ length: 12 }, (_, i) => i + 1))(
    "month %i: its payments are not before today on either first or last day", month => {
      const item = entry({ payments: [{ month, amountMinor: 100 }] });
      const mm = String(month).padStart(2, "0");
      const last = new Date(Date.UTC(2028, month, 0)).getUTCDate();
      for (const dd of ["01", String(last)]) {
        expect(view({ ...item, planYear: 2028 }, { today: `2028-${mm}-${dd}` }).status).toBe("planowana");
      }
      const nextYear = month === 12 ? 2029 : 2028;
      const nextMonth = String(month === 12 ? 1 : month + 1).padStart(2, "0");
      expect(view({ ...item, planYear: 2028 }, { today: `${nextYear}-${nextMonth}-01` }).status).toBe("zalegla");
    },
  );

  it("December of last year's plan is due in January, January of a later plan is not", () => {
    const december = entry({ payments: [{ month: 12, amountMinor: 1000 }] }, 2026);
    expect(view(december, { today: "2027-01-01" }).status).toBe("zalegla");
    const january = entry({ payments: [{ month: 1, amountMinor: 1000 }] }, 2028);
    expect(view(january, { today: "2027-12-31" }).status).toBe("planowana");
  });

  it("counts pinned progress from every year, including a deposit before the item's plan", () => {
    const result = view(entry({ payments: [{ month: 7, amountMinor: 1000 }] }, 2028), {
      today: "2027-01-01",
      rows: [row("old-deposit", 300, "DBIT", { resolvedDate: "2026-12-31" }),
        row("later", 700, "DBIT", { resolvedDate: "2029-01-01" })],
      pins: [pin("old-deposit"), pin("later")],
    });
    expect(result.progress).toMatchObject({ spentMinor: 1000 });
    expect(result.status).toBe("zrealizowana");
  });

  it.each([
    [1500, 500, 1000, "zrealizowana"],
    [1499, 500, 999, "w_trakcie"],
    [700, 500, 200, "zalegla"],
    [100, 500, -400, "zalegla"],
  ])("wpływ CRDT %i minus DBIT %i = %i (%s)", (credit, debit, received, status) => {
    const result = view(entry({ kind: "wplyw", payments: [
      { month: 5, amountMinor: 300 }, { month: 12, amountMinor: 700 },
    ] }), {
      rows: [row("c", credit, "CRDT"), row("d", debit)],
      pins: [pin("c", "item", null, "wplyw"), pin("d", "item", null, "wplyw")],
    });
    expect(result.progress).toEqual({ kind: "wplyw", receivedMinor: received, plannedMinor: 1000 });
    expect(result.status).toBe(status);
    expect(result.refundOverdue).toBe(false);
  });

  it("a negative received is below even an empty due sum (zero), not clamped to zero", () => {
    const result = view(entry({ kind: "wplyw" }, 2028), {
      rows: [row("reversal", 1)], pins: [pin("reversal", "item", null, "wplyw")],
    });
    expect(result.progress).toMatchObject({ receivedMinor: -1 });
    expect(result.status).toBe("zalegla");
  });
});

describe("AC38 refund overdue is independent of status", () => {
  it.each([
    [0, 0, "planowana"], [100, 0, "w_trakcie"], [0, 1, "zalegla"], [1000, 1, "zrealizowana"],
  ])("spent %i and overdue payment %i gives %s AND refund overdue", (spent, due, status) => {
    const item = entry({ payments: [{ month: due ? 5 : 12, amountMinor: 1000 }],
      refunds: [{ month: 4, amountMinor: 100 }, { month: 5, amountMinor: 50 },
        { month: 6, amountMinor: 900 }] });
    const rows = spent ? [row("d", spent)] : [];
    const result = view(item, { rows, pins: rows.map(r => pin(r.id)) });
    expect(result.status).toBe(status);
    expect(result.refundOverdue).toBe(true);
    expect(result.progress).toMatchObject({ refundsPlannedMinor: 1050 });
  });

  it.each([[149, true], [150, false], [151, false]])(
    "pinned CRDT %i compares strictly to summed past refunds (overdue=%s)", (refunded, overdue) => {
      const result = view(entry({ refunds: [
        { month: 5, amountMinor: 50 }, { month: 5, amountMinor: 100 }, { month: 6, amountMinor: 999 },
      ] }), {
        rows: [row("refund", refunded, "CRDT"), row("not-pinned", 99999, "CRDT")],
        pins: [pin("refund")],
      });
      expect(result.refundOverdue).toBe(overdue);
      expect(result.progress).toMatchObject({ refundedMinor: refunded });
    },
  );

  it("refund due month excludes today, wraps years, and is never due in a future plan", () => {
    const item = entry({ refunds: [{ month: 12, amountMinor: 100 }] }, 2026);
    expect(view(item, { today: "2026-12-31" }).refundOverdue).toBe(false);
    expect(view(item, { today: "2027-01-01" }).refundOverdue).toBe(true);
    expect(view({ ...item, planYear: 2028 }, { today: "2027-12-31" }).refundOverdue).toBe(false);
    expect(view(entry()).refundOverdue).toBe(false);
  });
});
