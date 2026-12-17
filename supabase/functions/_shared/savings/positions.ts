/**
 * The positions of the savings screens and their colours (.ai/specs/2026-10-24-savings-detail.md
 * §4.1 „Position”, „Colours”; task S1, #152).
 *
 * A position is a manual item of group `oszczednosci` (archived ones included: they keep their past
 * months, AC8) or an uploaded (statement) account, each on its own — Home sums Sosna's two accounts,
 * here they are separate. An uploaded account with no upload has no balance anywhere, and is no
 * position, exactly as it is no source of Home's card (`summariseUploads` returns `null` for it,
 * `src/lib/sosna/accounts.ts`).
 *
 * Two orders, kept apart (§4.1: „The list's display order is separate”):
 * - the display order: manual positions by `manual_items.position`, then statement accounts by name
 *   (Polish collation, then id, as `loadUploadedAccounts` sorts them);
 * - the colour order: one append-only order by creation time of manual items and statement accounts
 *   together, archived items included. A manual item's creation time is `manual_items.created_at`
 *   (pinned by `guard_manual_item`, migration 20261004120000). `accounts` has no creation column (no
 *   migration adds one), so a statement account's creation time is the `uploaded_at` of its FIRST
 *   upload: the moment it became a position. `account_uploads` rows are never updated or deleted (no
 *   such privilege or policy, migration 20261004140000) and `uploaded_at` is pinned to `now()` for a
 *   member's insert, so that instant never moves, and any later position is created after it. Ties
 *   (the same microsecond) go to manual items first; between manual items, to `manual_items.position`
 *   (an identity, unique and in creation order — the three seeded items share one `created_at`, and
 *   this keeps them in the frames' order, /cto 2026-10-25); and only then to the id.
 *
 * Colour i of the order is `SAVINGS_PALETTE[i mod 8]`: adding a position appends it, and never moves
 * another's colour; a ninth position reuses the palette from the start.
 *
 * Dependency-free with no I/O.
 */

import { compareInstants } from "../seen/instant.ts";
import { compareNames } from "../text/names.ts";
import type { ManualItemInput, StatementAccountInput } from "./types.ts";

/**
 * The eight position colours, in assignment order (task S2, #153). The first four are the position
 * colours of frames O2–O3d (`.ai/design/savings/frames.html`), in the frames' order: Obligacje
 * skarbowe, Sosna Bank · Adam, Sosna Bank · Ewa, WrzosBank EKO. The frames draw only four
 * positions, so the other four are not on them; they are taken from the app's existing design
 * colours, as close to the frames' muted tones as those sources go: the rest of the chart ramp in
 * `.ai/design/lovable-prompt.md` („Chart ramp”: `#CFA1AA`, `#B7A8CC`, `#D0CBBE`) and Sosna's account
 * colour (`--color-account-sosna`, `src/app/globals.css`). Nothing else in this module depends on the
 * values, only on their count and order.
 */
export const SAVINGS_PALETTE = [
  "#ADC398",
  "#6F89A3",
  "#9CB7C9",
  "#D3B99D",
  "#CFA1AA",
  "#B7A8CC",
  "#D0CBBE",
  "#6FA593",
] as const;

export type SavingsColour = (typeof SAVINGS_PALETTE)[number];

/** The group of manual items that are savings positions (§4.1). */
export const SAVINGS_ITEM_GROUP = "oszczednosci";

export type PositionKind = "manual" | "statement";

export interface SavingsPosition {
  /** `manual:<item id>` or `statement:<account id>`: unique across both kinds. */
  key: string;
  kind: PositionKind;
  /** `manual_items.id` or `accounts.id`. */
  id: string;
  name: string;
  /** The instant the colour order reads (see the header). */
  createdAt: string;
  /** Index in the colour order, 0-based. */
  colourIndex: number;
  colour: SavingsColour;
}

export function positionKey(kind: PositionKind, id: string): string {
  return `${kind}:${id}`;
}

/** The earliest `uploaded_at` of an account's uploads; `null` when it has none. */
export function firstUploadedAt(account: Pick<StatementAccountInput, "uploads">): string | null {
  let first: string | null = null;
  for (const upload of account.uploads) {
    if (first === null || compareInstants(upload.uploadedAt, first) < 0) first = upload.uploadedAt;
  }
  return first;
}

/** The manual items that are positions: group `oszczednosci`, archived ones included. */
export function savingsManualItems(items: readonly ManualItemInput[]): ManualItemInput[] {
  return items.filter((item) => item.itemGroup === SAVINGS_ITEM_GROUP);
}

/** The statement accounts that are positions: those with at least one upload. */
export function savingsStatementAccounts(accounts: readonly StatementAccountInput[]): StatementAccountInput[] {
  return accounts.filter((account) => account.uploads.length > 0);
}

interface Created {
  kind: PositionKind;
  id: string;
  createdAt: string;
  /** `manual_items.position` for a manual item; `null` for a statement account. */
  position: number | null;
}

const KIND_RANK: Record<PositionKind, number> = { manual: 0, statement: 1 };

/** The colour order (see the header): creation time, then manual before statement, then a manual
 * item's `position`, then id. */
export function colourOrder(
  items: readonly ManualItemInput[],
  accounts: readonly StatementAccountInput[],
): Created[] {
  const created: Created[] = [
    ...savingsManualItems(items).map((item) => ({
      kind: "manual" as const,
      id: item.id,
      createdAt: item.createdAt,
      position: item.position,
    })),
    ...savingsStatementAccounts(accounts).map((account) => ({
      kind: "statement" as const,
      id: account.id,
      // `savingsStatementAccounts` kept only accounts with an upload.
      createdAt: firstUploadedAt(account) as string,
      position: null,
    })),
  ];
  return created.sort(
    (a, b) =>
      compareInstants(a.createdAt, b.createdAt) ||
      KIND_RANK[a.kind] - KIND_RANK[b.kind] ||
      (a.position ?? 0) - (b.position ?? 0) ||
      (a.id === b.id ? 0 : a.id < b.id ? -1 : 1),
  );
}

/** Colour of the i-th position of the colour order. */
export function paletteColour(colourIndex: number): SavingsColour {
  if (!Number.isSafeInteger(colourIndex) || colourIndex < 0) {
    throw new Error(`savings: a colour index is a non-negative integer, got ${colourIndex}`);
  }
  return SAVINGS_PALETTE[colourIndex % SAVINGS_PALETTE.length] as SavingsColour;
}

/**
 * Every position, in display order, each with its colour. Duplicate ids within one kind are refused:
 * the colour map is keyed by them.
 */
export function savingsPositions(
  items: readonly ManualItemInput[],
  accounts: readonly StatementAccountInput[],
): SavingsPosition[] {
  const order = colourOrder(items, accounts);
  const indexOf = new Map<string, number>();
  for (const [index, entry] of order.entries()) {
    const key = positionKey(entry.kind, entry.id);
    if (indexOf.has(key)) throw new Error(`savings: position ${key} appears twice`);
    indexOf.set(key, index);
  }
  const position = (kind: PositionKind, id: string, name: string, createdAt: string): SavingsPosition => {
    const key = positionKey(kind, id);
    const colourIndex = indexOf.get(key) as number;
    return { key, kind, id, name, createdAt, colourIndex, colour: paletteColour(colourIndex) };
  };

  const manual = savingsManualItems(items)
    .slice()
    .sort((a, b) => a.position - b.position || (a.id === b.id ? 0 : a.id < b.id ? -1 : 1))
    .map((item) => position("manual", item.id, item.name, item.createdAt));
  const statement = savingsStatementAccounts(accounts)
    .slice()
    .sort((a, b) => compareNames(a.name, b.name) || a.id.localeCompare(b.id))
    .map((account) => position("statement", account.id, account.name, firstUploadedAt(account) as string));
  return [...manual, ...statement];
}
