"use client";

import { ItemForm, type ItemSaver } from "@/components/budget-item/item-form";
import type { ItemFormCategories, ItemFormItem } from "@/lib/budget/item-data";
import type { GridItemRecord, PlanGridData } from "@/lib/budget/plan-grid";
import { refundYearOffset } from "@shared/budget/refund-year.ts";
import type { ItemKind } from "@shared/budget/types.ts";
import { SidePanel } from "./side-panel";

// W5, the item panel (task E5; spec §4.5, §4.9 „Items”, §4.10; frame W5 `WRJHd` and its note
// `mvSRR`): E2's item form (`ItemForm`, B4) hosted as a side panel over the grid, „the same form as
// B4”. Opened by „+ Pozycja” (a *wydatek*; under PRZYCHODY · POZYCJE a *wpływ*, W1d note), by an
// item's name, and by a month with both a payment and a refund or with two payments (AC57e, §4.10).
// Saving is the form's own (`saveItem`, with `from: plan_grid` in `budget_item_saved`); the grid's
// rows follow from the server's revalidation, and the panel closes. A suggestion opened here saves as
// kept (§4.10: „Editing a suggestion keeps it”), as the form does for any suggestion. The form gets
// the item as the grid has it now, typed cells included, and follows it while it is open (`follow`):
// a month changed in the grid meanwhile is in its rows before it saves (task E5 round 2). Its save goes
// through the grid's queue of the item's writes, so a grid write made while it is on its way is built
// on what it saved, not on the item as it was (round 3).

export type ItemPanelTarget = { kind: "new"; itemKind: ItemKind } | { kind: "edit"; itemId: string };

export function ItemPanel({ data, items, target, onClose, save }: {
  data: PlanGridData;
  /** This plan's items with what was just typed. */
  items: readonly GridItemRecord[];
  target: ItemPanelTarget;
  onClose: () => void;
  /** An existing item's save, sent through the grid's queue of that item's writes (round 3). */
  save?: ItemSaver;
}) {
  const record = target.kind === "edit" ? items.find((entry) => entry.id === target.itemId) ?? null : null;
  const pins = new Map(data.panel?.pinCounts ?? []);
  const item: ItemFormItem | null = record === null ? null : {
    id: record.id,
    name: record.name,
    kind: record.kind,
    categoryId: record.categoryId,
    suggestion: record.suggestion,
    payments: record.payments.map((payment) => ({ month: payment.month, amountMinor: payment.amountMinor })),
    refunds: record.kind === "wydatek"
      ? record.refunds.map((refund) => ({ month: refund.month, amountMinor: refund.amountMinor, yearOffset: refundYearOffset(refund) }))
      : [],
    pinCount: pins.get(record.id) ?? 0,
  };
  // As `loadItemForEdit` gives them: the active categories, and the item's own category when it is
  // retired (shown in the field, not offered).
  const list = data.panel?.categories ?? [];
  const current = record?.categoryId ?? null;
  const retiredCategory = current === null || list.some((category) => category.id === current)
    ? null
    : data.categories.find((category) => category.id === current) ?? null;
  const categories: ItemFormCategories = {
    list,
    frequent: data.panel?.frequent ?? [],
    retired: retiredCategory === null ? null : { id: retiredCategory.id, name: retiredCategory.name, colorGroup: "neutral" },
  };
  // The item went meanwhile (deleted by the other member, a refresh): nothing to edit.
  if (target.kind === "edit" && record === null) return null;
  return (
    <SidePanel label={item === null ? "Nowa pozycja" : "Edytuj pozycję"} onClose={onClose}>
      <ItemForm
        key={target.kind === "edit" ? target.itemId : `new-${target.itemKind}`}
        layout="panel"
        plan={{ id: data.planId, year: data.year }}
        categories={categories}
        item={item}
        start={target.kind === "new" ? { categoryId: null, paymentMonth: null, kind: target.itemKind } : undefined}
        from="plan_grid"
        // Not modal: the item's cells can change in the grid while the form is open (round 2).
        follow
        saveVia={save}
        cancel={{ onCancel: onClose }}
        onSaved={() => onClose()}
        onDeleted={() => onClose()}
      />
    </SidePanel>
  );
}
