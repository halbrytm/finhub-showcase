import { describe, expect, it } from "vitest";
import { itemView, monthItems } from "../../supabase/functions/_shared/budget/items.ts";
import { entry, freezeDeep, input, pin, row, view } from "./fixtures.ts";

describe("AC39 counted pinned pieces; §8 disappeared/outside totals", () => {
  it.each(["excludedFromTotals", "paired", "categoryIsOwnTransfer"] as const)(
    "%s pin contributes no progress, no w trakcie and no month membership", flag => {
      const data = input({ rows: [row("outside", 10000, "DBIT", { [flag]: true })], pins: [pin("outside")] });
      const result = view(entry(), data);
      expect(result.pieces).toEqual([]);
      expect(result.progress).toMatchObject({ spentMinor: 0, refundedMinor: 0 });
      expect(result.status).toBe("planowana");
      expect(monthItems({ ...data, items: [entry()], year: 2027, month: 7 })).toEqual([]);
      // The row is dated June: select that month with the payment moved away.
      expect(monthItems({ ...data, items: [entry({ payments: [{ month: 12, amountMinor: 1 }] })],
        year: 2027, month: 6 })).toEqual([]);
    },
  );

  it("a missing transaction, vanished split part, and expired removed hold count nowhere", () => {
    const data = input({ rows: [row("changed-split", 1000, "DBIT", {
      extraParts: [{ categoryId: "survives", amountMinor: 250 }],
    })], pins: [pin("deleted"), pin("expired-hold"), pin("changed-split", "item", "vanished")] });
    expect(view(entry(), data)).toMatchObject({ pieces: [], status: "planowana",
      progress: { spentMinor: 0, refundedMinor: 0 } });
    expect(monthItems({ ...data, items: [entry({ payments: [{ month: 12, amountMinor: 1 }] })],
      year: 2027, month: 6 })).toEqual([]);
  });

  it("outside or missing refunds cannot satisfy AC38; dropping a counted pin lowers progress", () => {
    const item = entry({ payments: [{ month: 5, amountMinor: 1000 }], refunds: [{ month: 5, amountMinor: 400 }] });
    const data = input({ rows: [row("d", 1000), row("c", 400, "CRDT")], pins: [pin("d"), pin("c")] });
    expect(view(item, data)).toMatchObject({ status: "zrealizowana", refundOverdue: false });
    for (const rows of [[], data.rows.map(r => ({ ...r, paired: true }))]) {
      expect(view(item, { ...data, rows })).toMatchObject({ pieces: [], status: "zalegla", refundOverdue: true,
        progress: { spentMinor: 0, refundedMinor: 0 } });
    }
  });

  it("a split extra and remainder belong to different items without counting the whole row", () => {
    const rows = [row("split", 1000, "DBIT", {
      extraParts: [{ categoryId: "part", amountMinor: 300 }, { categoryId: "unassigned", amountMinor: 100 }],
    })];
    const partItem = entry({ id: "part-item", payments: [{ month: 6, amountMinor: 300 }] });
    const remainderItem = entry({ id: "remainder-item", payments: [{ month: 6, amountMinor: 700 }] });
    const data = input({ rows, pins: [pin("split", "part-item", "part"), pin("split", "remainder-item")] });
    const part = view(partItem, data);
    const remainder = view(remainderItem, data);
    expect(part.pieces.map(p => [p.transactionId, p.part, p.row.categoryId, p.row.amountMinor])).toEqual([
      ["split", "part", "part", 300],
    ]);
    expect(remainder.pieces.map(p => [p.transactionId, p.part, p.row.categoryId, p.row.amountMinor])).toEqual([
      ["split", null, "piece-category", 600],
    ]);
    expect(part).toMatchObject({ status: "zrealizowana", progress: { spentMinor: 300 } });
    expect(remainder).toMatchObject({ status: "w_trakcie", progress: { spentMinor: 600 } });
  });

  it.each(["excludedFromTotals", "paired", "categoryIsOwnTransfer"] as const)(
    "%s excludes ALL pinned split pieces, not just the remainder", flag => {
      const result = view(entry(), {
        rows: [row("split", 1000, "DBIT", { [flag]: true,
          extraParts: [{ categoryId: "extra", amountMinor: 300 }] })],
        pins: [pin("split"), pin("split", "item", "extra")],
      });
      expect(result).toMatchObject({ pieces: [], status: "planowana", progress: { spentMinor: 0 } });
    },
  );

  it("AC39 list is complete and stable under row, pin and split-embed reordering", () => {
    const rows = [row("late", 40, "CRDT", { resolvedDate: "2028-01-01" }),
      row("split", 1000, "DBIT", { extraParts: [
        { categoryId: "z-part", amountMinor: 400 }, { categoryId: "a-part", amountMinor: 100 },
      ] }), row("first", 20, "CRDT", { resolvedDate: "2026-12-31" }),
      row("same-day", 10)];
    const pins = [pin("late"), pin("split", "item", "z-part"), pin("first"), pin("split"),
      pin("same-day"), pin("split", "item", "a-part")];
    const first = view(entry(), { rows, pins });
    const reverse = view(entry(), {
      rows: rows.toReversed().map(r => ({ ...r, extraParts: r.extraParts?.toReversed() })), pins: pins.toReversed(),
    });
    const identity = (result: typeof first) => result.pieces.map(p => [p.transactionId, p.part, p.row.amountMinor]);
    expect(identity(first).toSorted()).toEqual([
      ["late", null, 40], ["first", null, 20], ["same-day", null, 10],
      ["split", null, 500], ["split", "a-part", 100], ["split", "z-part", 400],
    ].toSorted());
    expect(identity(reverse)).toEqual(identity(first));
    expect(reverse.pieces.map(p => p.key)).toEqual(first.pieces.map(p => p.key));
    expect(first.progress).toMatchObject({ spentMinor: 1010, refundedMinor: 60 });
  });

  it("unsplit recategorisation and splitting keep null-part pins on the remainder only", () => {
    const pins = [pin("pinned")];
    for (const categoryId of ["original", "renamed-category"]) {
      expect(view(entry(), { pins, rows: [row("pinned", 1000, "DBIT", { categoryId })] }).pieces)
        .toMatchObject([{ part: null, row: { categoryId, amountMinor: 1000 } }]);
    }
    const after = view(entry(), { pins, rows: [row("pinned", 1000, "DBIT", {
      extraParts: [{ categoryId: "new-part", amountMinor: 400 }],
    })] });
    expect(after.pieces).toMatchObject([{ part: null, row: { amountMinor: 600 } }]);
    expect(after.progress).toMatchObject({ spentMinor: 600 });
  });

  it("piece payload keeps resolved date, direction, currency and merchant without changing input", () => {
    const item = freezeDeep(entry());
    const data = freezeDeep(input({ rows: [row("frozen", 600, "CRDT", {
      resolvedDate: "2026-12-31", merchantDisplay: "Invented refund", accountId: null,
      extraParts: [{ categoryId: "part", amountMinor: 100 }],
    })], pins: [pin("frozen", "item", "part")] }));
    const before = structuredClone({ item, data });
    expect(itemView(item, data)?.pieces).toMatchObject([{ transactionId: "frozen", part: "part", row: {
      amountMinor: 100, categoryId: "part", currency: "PLN", direction: "CRDT", resolvedDate: "2026-12-31",
      accountId: null, merchantDisplay: "Invented refund",
    } }]);
    expect({ item, data }).toEqual(before);
  });
});

describe("documented input refusals and currency policy (not new product ACs)", () => {
  it.each(["wydatek", "wplyw"] as const)("a counted foreign pin gives %s no figures or statuses", kind => {
    const result = view(entry({ kind }), { rows: [row("eur", 100, "CRDT", { currency: "EUR" })],
      pins: [pin("eur", "item", null, kind)] });
    expect(result).toMatchObject({ progress: { kind: "mixed-currencies" }, status: null, refundOverdue: null });
    expect(result.pieces).toHaveLength(1);
  });

  it("unrelated, outside-totals and absent foreign pins do not poison the item's PLN figures", () => {
    const result = view(entry(), { rows: [row("pln", 1), row("other", 100, "DBIT", { currency: "EUR" }),
      row("outside", 100, "CRDT", { currency: "USD", excludedFromTotals: true })],
      pins: [pin("pln"), pin("other", "other-item"), pin("outside"), pin("gone")] });
    expect(result).toMatchObject({ progress: { kind: "wydatek", spentMinor: 1 }, status: "w_trakcie",
      refundOverdue: false });
  });

  it.each(["same item", "another item", "missing piece"])("two pins on one piece throw: %s", scenario => {
    const rows = scenario === "missing piece" ? [] : [row("duplicate", 100)];
    const pins = [pin("duplicate"), pin("duplicate", scenario === "another item" ? "elsewhere" : "item")];
    expect(() => view(entry(), { rows, pins })).toThrow(/pinned twice/);
    expect(() => monthItems({ ...input({ rows, pins }), items: [entry()], year: 2027, month: 6 })).toThrow(/pinned twice/);
  });

  it("pin naming a different kind than its item throws instead of miscounting", () => {
    expect(() => view(entry(), { rows: [row("wrong-kind", 10)], pins: [pin("wrong-kind", "item", null, "wplyw")] }))
      .toThrow(/names kind/);
  });

  it("inflow cancellation stays exact even when intermediate sums exceed safe integers", () => {
    const large = 999999999999999;
    const rows = Array.from({ length: 10 }, (_, i) => row(`credit-${i}`, large, "CRDT"));
    // Keep this credit before debits in canonical piece order: the +1 is at the unsafe peak,
    // not after cancellation, where a floating-point sum would accidentally remain exact.
    rows.push(row("credit-small", 1, "CRDT"));
    rows.push(...Array.from({ length: 10 }, (_, i) => row(`debit-${i}`, large)));
    const result = view(entry({ kind: "wplyw", payments: [{ month: 6, amountMinor: 1 }] }), {
      rows, pins: rows.map(r => pin(r.id, "item", null, "wplyw")),
    });
    expect(result.progress).toEqual({ kind: "wplyw", receivedMinor: 1, plannedMinor: 1 });
    expect(result.status).toBe("zrealizowana");
  });

  it("unrepresentable totals fail loudly rather than round a money result", () => {
    const rows = Array.from({ length: 10 }, (_, i) => row(`large-${i}`, 999999999999999));
    expect(() => view(entry(), { rows, pins: rows.map(r => pin(r.id)) })).toThrow(/safe integer range/);
  });
});
