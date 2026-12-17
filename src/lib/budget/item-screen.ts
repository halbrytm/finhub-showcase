import { monthLabel, shortDateLabel } from "@shared/calendar.ts";
import type { ItemView } from "@shared/budget/items.ts";
import { exactSum, partOf, pieceKey } from "@shared/budget/pieces.ts";
import { refundYear, refundYearOffset } from "@shared/budget/refund-year.ts";
import type { ItemRefund, PiecePart, PreviousPlanItem } from "@shared/budget/types.ts";
import { signedAmount } from "@shared/month/net.ts";
import { MINUS_SIGN, formatMagnitude, formatNet } from "@shared/money.ts";
import type { ListRow } from "@shared/transactions/filter.ts";
import { expandSplits, type PartRow } from "@shared/transactions/split.ts";
import { BASE_CURRENCY, CASH_NAME } from "@/lib/transakcje/view";
import type { ColorGroup } from "@/components/category-drawer/colours";

// The step from one item's figures to what its screen draws (task E2; spec §4.5, AC36–AC39; frame B3
// `wHHcY` and its note `SJDMw`). Every figure — progress, the status, *zwrot zaległy*, which pinned
// pieces count — is `_shared/budget/items.ts`'s `itemView` as given; which year a refund falls in is
// `refund-year.ts`'s. This module only orders, labels and formats them. Whole złoty, as on every budget
// screen (/pm-cpo 2026-10-27): each figure's own exact grosze rounded for display, sums taken in grosze.
//
// Signs (§4.8 last bullet): a *wydatek*'s money with a minus, a *wpływ*'s and every refund with a plus.
//
// Over plan and received inflows (package 6 AC17a, AC17b; frame B3c `cj7qO`, note `Bwxz7`): past Σ
// payments the bar's whole width is the realised figure, split into the plan's share and the excess;
// a row of what has come in (Σ CRDT, against Σ planned refunds when there are any) — for a *wpływ*,
// of what has gone out (Σ DBIT) — and the saldo (Σ CRDT − Σ DBIT) replaces the caption's old
// „· zwroty … z …” suffix. Status rules unchanged (§4.5).

const WHOLE = { wholeUnits: true } as const;

export type ChipTone = "planowana" | "w_trakcie" | "zrealizowana" | "zalegla";

export interface PaymentRow {
  key: string;
  /** „Lipiec”, „Listopad · ten miesiąc”. */
  label: string;
  /** „przypięto −1 040”: what is pinned in that month; `null` when nothing is. */
  pinned: string | null;
  /** „−1 000 zł”. */
  amount: string;
}

export interface RefundRow {
  key: string;
  /** „Wrzesień”; in the next year „Styczeń 2028 · liczy się w planie 2028” (note `SJDMw`). */
  label: string;
  /** „wpłynęło +300 · brakuje 200”; `warning` once the refund is due and short (AC38). */
  state: { text: string; tone: "warning" | "muted" } | null;
  /** „+500 zł”. */
  amount: string;
}

/** A category as the item screen draws it (AC16): its name and the colour group of its dot and tint. */
export interface CategoryTag {
  name: string;
  colorGroup: ColorGroup;
}

export interface PieceRow {
  key: string;
  transactionId: string;
  title: string;
  /** „14 lip · Podróże i wakacje”, „20 sie · część podziału: Podróże i wakacje”; a pin on a piece that
   * no longer counts ends with „ · nie liczy się” (note `SJDMw`, §4.10). The line as text, exactly
   * `metaLead + category.name + metaTail`; the screen draws it from those three, the category as a pill
   * in its group's tint with its dot (AC16), the dot drawn and not read. */
  meta: string;
  /** „14 lip · ”, „20 sie · część podziału: ”, „20 sie · reszta podziału: ”: what stands before the pill. */
  metaLead: string;
  /** The piece's own category: a split piece's is its part's (AC16). */
  category: CategoryTag;
  /** „ · nie liczy się”, or empty (note `SJDMw`, §4.10). */
  metaTail: string;
  amount: string;
  /** A CRDT piece. Kept as data; the amount is drawn in ink either way (audit F27). */
  credit: boolean;
  /** The piece's transaction is a card hold that is still pending (R17): grey with the hourglass. */
  pending: boolean;
  /** Out of the progress: excluded, paired, or *poza planem* (§8 row 4). */
  counts: boolean;
}

export interface ItemScreen {
  name: string;
  kind: "wydatek" | "wplyw";
  /** „wydatek · plan 2026”. */
  kindLabel: string;
  /** The item's category, drawn as a pill in its group's tint with its dot (AC16). */
  category: string;
  /** The colour group of `category`. */
  categoryGroup: ColorGroup;
  /** §4.5's status, then *zwrot zaległy* (AC36–AC38), as on the month screen. */
  chips: { text: string; tone: ChipTone }[];
  /** `null` when the pinned pieces are in two currencies: no figure, Miesiąc's message instead. */
  progress: {
    /** „−2 040 zł”: spent (a *wydatek*), received (a *wpływ*). */
    realised: string;
    /** „z −6 000 zł”. */
    planned: string;
    /** 0–1: the share of the bar in the status colour. Up to the plan, realised ÷ Σ payments; past
     * it, Σ payments ÷ realised, the bar then spanning the realised figure whole (AC17a). */
    fill: number;
    /** 0–1: the share of the bar past the plan, `1 − fill` once realised exceeds Σ payments; else 0
     * (AC17a). */
    excess: number;
    /** Past the plan: `over` for a *wydatek* (the over-plan red), `above` for a *wpływ* (the inflow
     * colour, good news); `null` up to the plan. The bar's excess and the caption take its colour. */
    beyond: "over" | "above" | null;
    done: boolean;
    /** „zostało 3 960 zł”, „przekroczono o 40 zł”; „brakuje 200 zł”, „ponad plan +40 zł”. */
    caption: string;
    /** The row under a hairline (AC17b, frame B3c): a *wydatek*'s when a counted CRDT piece is pinned
     * or it has planned refunds, a *wpływ*'s when a counted DBIT piece is pinned; `null` otherwise. */
    inflows: InflowsRow | null;
  } | null;
  payments: PaymentRow[];
  /** A *wydatek*'s planned refunds; empty when it has none, or for a *wpływ*. */
  refunds: RefundRow[];
  /** Every pinned piece that is still a piece of a visible transaction, newest first (AC39). */
  pieces: PieceRow[];
}

/** What has come in and the saldo (AC17b, frame B3c). */
export interface InflowsRow {
  /** The left-hand figure. A *wydatek*: „wpłynęło +300 zł”, with planned refunds „wpłynęło +300 z
   * +500 zł”. A *wpływ*: „wydano −200 zł”, Σ DBIT (/pm-cpo's AC17 ruling, 2026-10-28). */
  received: string;
  /** „saldo −1 740 zł”: Σ CRDT − Σ DBIT of the counted pinned pieces. */
  saldo: string;
  /** The saldo is drawn with a plus: in the inflow colour; otherwise in ink. */
  saldoPositive: boolean;
}

export const MIXED_TEXT = "Suma niedostępna: transakcje w różnych walutach";

export interface ItemScreenInput {
  view: ItemView;
  /** The item with its name (`budget_items.name`). */
  item: PreviousPlanItem;
  /** Every pin of the item, counting or not. */
  pins: readonly { transactionId: string; part: PiecePart }[];
  /** The visible transactions those pins are on, as `ListRow`; the pieces are found in them. */
  rows: readonly ListRow[];
  /** The ids, among `rows`, of card holds that are still pending (`hold_state = 'pending'`); absent: none. */
  pendingIds?: ReadonlySet<string>;
  /** Every category by id, retired ones too: its name and colour group (`categories.color_group`). */
  categories: ReadonlyMap<string, CategoryTag>;
  /** Today, `YYYY-MM-DD`, Warsaw. */
  today: string;
}

function monthKey(year: number, month: number): string {
  return `${year}-${String(month).padStart(2, "0")}`;
}

/** „Lipiec”: the month's name without its year. */
function monthName(key: string): string {
  return monthLabel(key).split(" ")[0] ?? key;
}

/** `−1 040` / `+1 040` / `0`: a signed whole-złoty figure without the currency (the frame's „przypięto”). */
function signed(minor: number): string {
  const magnitude = formatMagnitude(minor, WHOLE);
  if (magnitude === "0") return magnitude;
  return `${minor < 0 ? MINUS_SIGN : "+"}${magnitude}`;
}

function rowTitle(row: ListRow): string {
  return row.merchantDisplay?.trim() || row.descriptionRaw?.trim() || (row.accountId === null ? CASH_NAME : "Bez opisu");
}

function chipsOf(view: ItemView): ItemScreen["chips"] {
  const chips: ItemScreen["chips"] = [];
  if (view.status === "zrealizowana") chips.push({ text: "zrealizowana", tone: "zrealizowana" });
  else if (view.status === "zalegla") chips.push({ text: "zaległa", tone: "zalegla" });
  else if (view.status === "w_trakcie") chips.push({ text: "w trakcie", tone: "w_trakcie" });
  else if (view.status === "planowana") chips.push({ text: "planowana", tone: "planowana" });
  if (view.refundOverdue === true) chips.push({ text: "zwrot zaległy", tone: "zalegla" });
  return chips;
}

/** Builds what the item screen draws. No I/O, no clock: `today` is the loader's. */
export function buildItemScreen(input: ItemScreenInput): ItemScreen {
  const { view, item } = input;
  const { planYear, progress } = view;
  const expense = item.kind === "wydatek";
  const currentMonth = input.today.slice(0, 7);
  // A retired category keeps its name and its group: `categories` holds every category. No category
  // reads „Bez kategorii” in the uncategorised group, as the details screen's badge; an id with no
  // category behind it reads „Nieznana kategoria” in `neutral`, as the details screen's split part.
  const tagOf = (id: string | null): CategoryTag => {
    if (id === null) return { name: "Bez kategorii", colorGroup: "nieskat" };
    return input.categories.get(id) ?? { name: "Nieznana kategoria", colorGroup: "neutral" };
  };
  // A *wydatek*'s money out is drawn with a minus, a *wpływ*'s money in with a plus.
  const show = (minor: number) => formatNet(expense ? -minor : minor, BASE_CURRENCY, WHOLE);

  // ---- Progress (§4.5): spent against Σ payments; refunds apart. Past the plan the bar spans the
  // realised figure whole, the plan's share in the status colour and the rest in the excess colour
  // (package 6 AC17a); every share taken over exact grosze.
  let progressView: ItemScreen["progress"] = null;
  if (progress.kind !== "mixed-currencies") {
    const realisedMinor = progress.kind === "wydatek" ? progress.spentMinor : progress.receivedMinor;
    const leftMinor = progress.plannedMinor - realisedMinor;
    const past = realisedMinor > progress.plannedMinor;
    let caption: string;
    if (progress.kind === "wydatek") {
      // The month screen's words for money out against a plan (E1, `screen.ts`).
      caption = leftMinor >= 0
        ? `zostało ${formatMagnitude(leftMinor, WHOLE)} zł`
        : `przekroczono o ${formatMagnitude(leftMinor, WHOLE)} zł`;
    } else {
      // …and for money in (E1, `screen.ts`).
      caption = leftMinor >= 0
        ? `brakuje ${formatMagnitude(leftMinor, WHOLE)} zł`
        : `ponad plan +${formatMagnitude(leftMinor, WHOLE)} zł`;
    }
    const fill = past
      ? progress.plannedMinor / realisedMinor
      : progress.plannedMinor <= 0
        ? (realisedMinor > 0 ? 1 : 0)
        : Math.min(1, Math.max(0, realisedMinor / progress.plannedMinor));
    progressView = {
      realised: show(realisedMinor),
      planned: `z ${show(progress.plannedMinor)}`,
      fill,
      excess: past ? 1 - fill : 0,
      beyond: past ? (expense ? "over" : "above") : null,
      done: view.status === "zrealizowana",
      caption,
      inflows: inflowsRow(view),
    };
  }

  // ---- Payments, each with what is pinned in its month (frame `PKM0o`). What a month „has pinned” is
  // the net of the item's counted pieces dated in it, in the item's orientation — as the month screen's
  // item row says „przypięto” (E1, `screen.ts` `itemRow`).
  const pinnedNetIn = (key: string): number | null => {
    const inMonth = view.pieces.filter((piece) => piece.row.resolvedDate.slice(0, 7) === key);
    if (inMonth.length === 0) return null;
    const net = exactSum(inMonth.map((piece) => signedAmount(piece.row)));
    return expense ? 0 - net : net;
  };
  const seenMonths = new Set<number>();
  const payments: PaymentRow[] = item.payments
    .map((payment, index) => ({ payment, index }))
    .sort((a, b) => a.payment.month - b.payment.month || a.index - b.index)
    .map(({ payment, index }) => {
      const key = monthKey(planYear, payment.month);
      // Two payments in one month (allowed, B1): the pinned figure is said once, on the first.
      const first = !seenMonths.has(payment.month);
      seenMonths.add(payment.month);
      const pinnedMinor = first ? pinnedNetIn(key) : null;
      return {
        key: `p${index}`,
        label: `${monthName(key)}${key === currentMonth ? " · ten miesiąc" : ""}`,
        pinned: pinnedMinor === null ? null : `przypięto ${signed(expense ? -pinnedMinor : pinnedMinor)}`,
        amount: show(payment.amountMinor),
      };
    });

  // ---- Refunds (a *wydatek* only), each in the year it falls in. What has come back (Σ CRDT of the
  // counted pieces, AC36) is set against the planned refunds oldest first, so that a refund shows short
  // exactly when the total says *zwrot zaległy* (AC38).
  const refunds: RefundRow[] = [];
  if (expense && progress.kind === "wydatek") {
    let left = progress.refundedMinor;
    const ordered = item.refunds
      .map((refund, index) => ({ refund, index, year: refundYear(planYear, refund) }))
      .sort((a, b) => a.year - b.year || a.refund.month - b.refund.month || a.index - b.index);
    for (const { refund, index, year } of ordered) {
      const key = monthKey(year, refund.month);
      const got = Math.min(left, refund.amountMinor);
      left -= got;
      const short = refund.amountMinor - got;
      const due = key < currentMonth;
      let state: RefundRow["state"] = null;
      if (short === 0) state = { text: `wpłynęło +${formatMagnitude(got, WHOLE)}`, tone: "muted" };
      else if (got > 0) {
        state = {
          text: `wpłynęło +${formatMagnitude(got, WHOLE)} · brakuje ${formatMagnitude(short, WHOLE)}`,
          tone: due ? "warning" : "muted",
        };
      } else if (due) state = { text: `brakuje ${formatMagnitude(short, WHOLE)}`, tone: "warning" };
      refunds.push({ key: `r${index}`, label: refundLabel(refund, planYear, key, currentMonth), state, amount: formatNet(refund.amountMinor, BASE_CURRENCY, WHOLE) });
    }
  } else if (expense) {
    // Mixed currencies: no figure of what came back, the planned refunds still listed.
    item.refunds
      .map((refund, index) => ({ refund, index, year: refundYear(planYear, refund) }))
      .sort((a, b) => a.year - b.year || a.refund.month - b.refund.month || a.index - b.index)
      .forEach(({ refund, index, year }) => {
        const key = monthKey(year, refund.month);
        refunds.push({ key: `r${index}`, label: refundLabel(refund, planYear, key, currentMonth), state: null, amount: formatNet(refund.amountMinor, BASE_CURRENCY, WHOLE) });
      });
  }

  // ---- Pinned pieces (AC39): the counted ones as `itemView` found them, then every other pin whose
  // piece still exists in a visible transaction — it no longer counts (§8 row 4, §4.10).
  const counted = new Set(view.pieces.map((piece) => piece.key));
  const all = new Map<string, PartRow>();
  for (const row of expandSplits(input.rows)) all.set(pieceKey(row.id, partOf(row)), row);
  const listed: { row: PartRow; key: string; counts: boolean }[] = view.pieces.map((piece) => ({ row: piece.row, key: piece.key, counts: true }));
  for (const pin of input.pins) {
    const key = pieceKey(pin.transactionId, pin.part);
    if (counted.has(key)) continue;
    const row = all.get(key);
    if (row !== undefined) listed.push({ row, key, counts: false });
  }
  listed.sort((a, b) => b.row.resolvedDate.localeCompare(a.row.resolvedDate) || a.key.localeCompare(b.key));
  const pieces: PieceRow[] = listed.map(({ row, key, counts }) => {
    const part = partOf(row);
    const category = tagOf(row.categoryId);
    const which = row.split === undefined ? "" : part === null ? "reszta podziału: " : "część podziału: ";
    // A piece dated in another year than the plan's carries its year: „15 sty 2027" beside „15 sty" (F31).
    const dated = row.resolvedDate.startsWith(`${planYear}-`)
      ? shortDateLabel(row.resolvedDate)
      : `${shortDateLabel(row.resolvedDate)} ${row.resolvedDate.slice(0, 4)}`;
    const metaLead = `${dated} · ${which}`;
    const metaTail = counts ? "" : " · nie liczy się";
    return {
      key,
      transactionId: row.id,
      title: rowTitle(row),
      meta: `${metaLead}${category.name}${metaTail}`,
      metaLead,
      category,
      metaTail,
      amount: formatNet(signedAmount(row), row.currency, WHOLE),
      credit: row.direction === "CRDT",
      pending: input.pendingIds?.has(row.id) ?? false,
      counts,
    };
  });

  const itemCategory = tagOf(item.categoryId);
  return {
    name: item.name,
    kind: item.kind,
    kindLabel: `${expense ? "wydatek" : "wpływ"} · plan ${planYear}`,
    category: itemCategory.name,
    categoryGroup: itemCategory.colorGroup,
    chips: chipsOf(view),
    progress: progressView,
    payments,
    refunds,
    pieces,
  };
}

/** Σ CRDT and Σ DBIT of an item's counted pinned pieces, unsigned, in exact grosze. `itemView` gives
 * them apart only for a *wydatek* (`spentMinor`, `refundedMinor`); a *wpływ*'s progress is their
 * difference alone, so both are taken here from the same pieces. */
export function pinnedCreditDebit(view: ItemView): { creditMinor: number; debitMinor: number } {
  return {
    creditMinor: exactSum(view.pieces.filter((piece) => piece.row.direction === "CRDT").map((piece) => piece.row.amountMinor)),
    debitMinor: exactSum(view.pieces.filter((piece) => piece.row.direction === "DBIT").map((piece) => piece.row.amountMinor)),
  };
}

/** The received-inflows row (package 6 AC17b, frame B3c), with „saldo ±Y zł”, Σ CRDT − Σ DBIT, on
 * the right. A *wydatek*: „wpłynęło +X zł” — „wpłynęło +X z +Y zł” when refunds are planned, Y their
 * Σ (all of them, the next year's included, as `refundsPlannedMinor`) — shown when a counted CRDT
 * piece is pinned or a refund is planned. A *wpływ* (/pm-cpo's AC17 ruling, 2026-10-28): „wydano −X
 * zł”, Σ DBIT, shown only when a counted DBIT piece is pinned; with CRDT pieces alone, no row.
 * `null` otherwise, and when the pieces are in two currencies (no figure over two). */
function inflowsRow(view: ItemView): InflowsRow | null {
  if (view.progress.kind === "mixed-currencies") return null;
  const { creditMinor, debitMinor } = pinnedCreditDebit(view);
  const saldoOf = (): Pick<InflowsRow, "saldo" | "saldoPositive"> => {
    const saldo = formatNet(creditMinor - debitMinor, BASE_CURRENCY, WHOLE);
    return { saldo: `saldo ${saldo}`, saldoPositive: saldo.startsWith("+") };
  };
  if (view.progress.kind === "wplyw") {
    if (!view.pieces.some((piece) => piece.row.direction === "DBIT")) return null;
    return { received: `wydano ${formatNet(-debitMinor, BASE_CURRENCY, WHOLE)}`, ...saldoOf() };
  }
  const { refundsPlannedMinor } = view.progress;
  const anyCredit = view.pieces.some((piece) => piece.row.direction === "CRDT");
  const refundsPlanned = view.item.refunds.length > 0;
  if (!anyCredit && !refundsPlanned) return null;
  const received = refundsPlanned
    ? `wpłynęło ${signed(creditMinor)} z ${formatNet(refundsPlannedMinor, BASE_CURRENCY, WHOLE)}`
    : `wpłynęło ${formatNet(creditMinor, BASE_CURRENCY, WHOLE)}`;
  return { received, ...saldoOf() };
}

/** A refund's month: its name in the plan's year; with its year and the plan it counts in when it
 * falls in the next year (note `SJDMw`: „Styczeń 2028 · liczy się w planie 2028”). */
function refundLabel(refund: ItemRefund, planYear: number, key: string, currentMonth: string): string {
  if (refundYearOffset(refund) === 1) return `${monthLabel(key)} · liczy się w planie ${planYear + 1}`;
  return `${monthName(key)}${key === currentMonth ? " · ten miesiąc" : ""}`;
}
