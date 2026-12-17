/**
 * The usage events FinHub sends, as data (#120; `.ai/design/usage-events.md`, approved by the owner
 * 2026-10-15): every event of §2 with its properties, and every property with the only values it
 * may carry. `sanitize.ts` sends nothing that is not described here.
 *
 * Dependency-free with no I/O (AGENTS.md, "Domain logic goes in supabase/functions/_shared/").
 *
 * No property takes free text (§0): a string property is an enum, a bucket label or a route
 * template, so a merchant, a description, a comment, a search, a name, an amount or an id has no
 * property it could travel in.
 */

import {
  COUNT_BUCKETS,
  HOURS_BUCKETS,
  MONTHS_BACK_BUCKETS,
  PART_COMMENTS_BUCKETS,
  SCROLL_BUCKETS,
  SEARCH_LENGTH_BUCKETS,
  THRESHOLD_BUCKETS,
  TX_AGE_BUCKETS,
  TX_AMOUNT_BUCKETS,
} from "./buckets.ts";
import { COLOR_GROUP_LABELS } from "../categories/kategorie.ts";

/** The values one property may take. */
export type PropertySpec =
  /** One of `values`. */
  | { kind: "enum"; values: readonly string[] }
  /** An array whose every element is one of `values`. */
  | { kind: "enum_list"; values: readonly string[] }
  /** A bucket label (`buckets.ts`): the bucket is computed by the caller, never here. */
  | { kind: "bucket"; values: readonly string[] }
  | { kind: "bool" }
  /** A duration in whole milliseconds (§0): a non-negative integer. */
  | { kind: "ms" }
  /** A non-negative integer that §2 sends as itself, not as a bucket. */
  | { kind: "int" }
  /** A route template (`routes.ts`), `other` included. */
  | { kind: "route" };

const enumOf = (...values: string[]): PropertySpec => ({ kind: "enum", values });
const COUNT: PropertySpec = { kind: "bucket", values: COUNT_BUCKETS };
const BOOL: PropertySpec = { kind: "bool" };
const MS: PropertySpec = { kind: "ms" };
const INT: PropertySpec = { kind: "int" };
const ROUTE: PropertySpec = { kind: "route" };
/** §2 „Added 2026-10-24” (#146): the five notification kinds, as `notification_settings` names them. */
const NOTIFICATION_KIND = enumOf("new_rows", "broken", "deadline", "large_spend", "month_ready");
const SCROLL: PropertySpec = { kind: "bucket", values: SCROLL_BUCKETS };
/** „CZĘŚCI — added 2026-11-09”: which part of a split an event is about; the literal word `category`, never an id or a name. */
const PART = enumOf("remainder", "category");

/**
 * §2 „Transaction context” (owner 2026-11-06): the coarse, non-identifying properties an action on one
 * transaction carries, computed by `transaction-context.ts`. Buckets and app-defined slugs: the group is
 * one of the 13 colour-group slugs (or `none`), never a category, account or merchant name.
 */
export const TX_CONTEXT: Readonly<Record<string, PropertySpec>> = {
  tx_direction: enumOf("out", "in"),
  tx_amount: { kind: "bucket", values: TX_AMOUNT_BUCKETS },
  tx_foreign: BOOL,
  tx_group: enumOf(...COLOR_GROUP_LABELS.map(([slug]) => slug), "none"),
  tx_source: enumOf("bank", "cash", "sosna"),
  tx_pending: BOOL,
  tx_age_days: { kind: "bucket", values: TX_AGE_BUCKETS },
  tx_new: BOOL,
};

/**
 * §2 `repeated_tap.target`: "a stable `data-track` name on that element, never its text". No element
 * carries a `data-track` name yet (part B adds them), so the list is empty and no `target` passes;
 * part B lists each name here as it adds it to an element.
 */
export const DATA_TRACK_NAMES: readonly string[] = [
  "balance-save",
  // The „Ponów" of a failed Cofnij after a manual balance save, edit or delete (edit-delete-undo spec ED21).
  "balance-undo-retry",
  "budget-create-plan",
  "budget-drobne",
  "budget-hidden-lines",
  "budget-hidden-lines-collapse",
  // E2 (#133): an item row on the budget month (B1), „+ Dodaj”, the item screen's „Edytuj” and „…”,
  // the form's „Zapisz” and „Usuń pozycję”, and the pin picker's „Nowa pozycja z tej transakcji”.
  "budget-item",
  "budget-item-add",
  "budget-item-delete",
  "budget-item-edit",
  "budget-item-menu",
  "budget-item-new",
  // Package 6 (frames B3b, B7c): the item screen's „Oznacz jako zrealizowaną” / „Przywróć jako
  // otwartą”, and the pin list's „Zrealizowane · n”.
  "budget-item-realised",
  "budget-item-save",
  "budget-line",
  "budget-month-pick",
  "budget-month-title",
  "budget-one-off",
  "budget-outside-row",
  "budget-picker-done",
  "budget-plan-year",
  "budget-uncategorised",
  "bulk-mode",
  "bulk-one-off",
  "bulk-pin",
  "cash-back",
  "cash-category",
  "cash-save",
  "category-back",
  "category-frequent",
  "category-list",
  "category-remember",
  "category-search",
  "detail-budget-categorise",
  "detail-cash-edit",
  "detail-category",
  "detail-comment",
  "detail-ignore",
  "detail-one-off",
  "detail-pair",
  "detail-split",
  "filters-apply",
  "filters-back",
  "filters-clear",
  "filters-open",
  "flow-back",
  "home-savings",
  "miesiac-view-budzet",
  "miesiac-view-przeplyw",
  "month-cancel",
  "month-category",
  "month-checklist",
  "month-close",
  "month-confirm",
  "month-expand",
  "month-next",
  "month-prev",
  "month-status-link",
  "month-uncategorised",
  "month-unlock",
  "more-balances",
  "more-budget",
  "more-cash",
  "more-categories",
  "more-connections",
  "more-merchants",
  "more-notifications",
  "notifications-disable",
  "notifications-enable",
  "notifications-mode",
  "notifications-switch",
  "notifications-threshold",
  "pair-save",
  "pin-save",
  "plan-back",
  "plan-drobne",
  "plan-group",
  "plan-retry",
  "plan-suggestions",
  "plan-year",
  "row-category",
  "row-split",
  "savings-bar",
  "savings-clear",
  "savings-mode",
  "savings-month-row",
  "savings-more-months",
  "savings-position",
  "savings-transactions",
  "savings-update",
  "savings-upload",
  "selection-cancel",
  "selection-category",
  "selection-edit",
  "selection-own",
  "sort-option",
  "split-save",
  "tab-home",
  "tab-miesiac",
  "tab-transakcje",
  "tab-wiecej",
  "transaction-open",
  "undo",
];

/** §0 "Properties on every action event" (Q8): sent on every event but navigation and `error_shown`. */
export const ACTION_PROPERTIES: Readonly<Record<string, PropertySpec>> = {
  scrolled_before: SCROLL,
  ms_since_ready: MS,
  tap_zone: enumOf("top", "middle", "bottom"),
};

interface EventSpec {
  /** Whether the event is an action event (§0) and so also takes `ACTION_PROPERTIES`. */
  action: boolean;
  properties: Readonly<Record<string, PropertySpec>>;
}

const navigation = (properties: Record<string, PropertySpec>): EventSpec => ({ action: false, properties });
const action = (properties: Record<string, PropertySpec>): EventSpec => ({ action: true, properties });

/** Every event of §2, in its order. */
export const EVENTS = {
  // Navigation
  app_opened: navigation({
    kind: enumOf("cold", "resume"),
    hours_since_last: { kind: "bucket", values: HOURS_BUCKETS },
    ready_ms: MS,
    // „Added 2026-11-06” (#228), sent with `kind: cold` only (`cold-timings.ts`): where a cold open waited.
    request_ms: MS,
    response_ms: MS,
    html_ms: MS,
    dom_ms: MS,
    dcl_ms: MS,
    js_ms: MS,
    html_cached: BOOL,
  }),
  screen_viewed: navigation({
    screen: ROUTE,
    from_screen: ROUTE,
    // „Added 2026-10-24” (#146): `notification`, a screen opened by tapping a push notification.
    // `tab_retap` (#142, added 2026-10-24): a tap on the tab of the screen on display, which takes it
    // to its top instead of navigating. Only that one carries `scrolled_before`, measured before it.
    via: enumOf("tab", "link", "back", "reload", "notification", "tab_retap"),
    ready_ms: MS,
    glint_shown: BOOL,
    // „Added 2026-12-11” (#116): with `via` tab or link only, whether the screen was drawn from the client cache
    // (an address shown in the last 300 s, ready under 120 ms).
    from_cache: BOOL,
    // „Added 2026-10-24” (#146): which kind was tapped, with `via: notification`.
    notification_kind: NOTIFICATION_KIND,
    scrolled_before: SCROLL,
  }),
  navigation_slow: navigation({
    screen: ROUTE,
    ready_ms: MS,
  }),

  // Transakcje list (package 3)
  filters_closed: action({
    outcome: enumOf("applied", "back_applied", "cleared", "unchanged"),
    // §2 says "0–n"; §0's "a count goes as a bucket" wins (/cto, #120 round 2).
    active_after: COUNT,
    kinds: {
      kind: "enum_list",
      values: ["kierunek", "konto", "kategoria", "kwota", "komentarz", "bez_kategorii", "wlasne"],
    },
    duration_ms: MS,
  }),
  sort_chosen: action({
    sort: enumOf("chronologicznie", "kategorie", "kwota_malejaco", "kwota_rosnaco"),
  }),
  search_settled: action({
    length: { kind: "bucket", values: SEARCH_LENGTH_BUCKETS },
    starts_with_hash: BOOL,
    results: COUNT,
    // §2 says "0–n"; §0's "a count goes as a bucket" wins (/cto, #120 round 2).
    filters_active: COUNT,
  }),
  search_result_opened: action({
    position: COUNT,
  }),
  month_jump: action({
    screen: ROUTE,
    // `pick` (#229, added 2026-11-06): a month chosen in the title's sheet.
    direction: enumOf("prev", "next", "pick"),
  }),
  // „Added 2026-11-06” (#230, frame HM4): a completed swipe on a row; `right` is „Widziane", `left` the
  // comment drawer.
  row_swiped: action({
    direction: enumOf("left", "right"),
    screen: ROUTE,
    ...TX_CONTEXT,
  }),
  // „Added 2026-11-06” (#229): the list's unmeasured controls.
  search_cleared: action({
    results_before: COUNT,
  }),
  multi_select_started: action({
    via: enumOf("long_press"),
  }),
  // „Odznacz wszystko".
  selection_cleared: action({
    selected: COUNT,
  }),
  // The filter's category picker, on leaving it.
  category_picker_closed: action({
    searched: BOOL,
    cleared: BOOL,
    toggles: COUNT,
  }),
  multi_select_ended: action({
    outcome: enumOf("categorised", "marked_own", "other_action", "cancelled"),
    selected: COUNT,
  }),
  // Package 6 (AC9, added 2026-10-28): „Zaznacz wszystkie" under a search or a filter, with how many
  // rows the server named.
  select_all_used: action({
    selected: COUNT,
  }),

  // Categorising (D10, the core loop)
  category_sheet_closed: action({
    sheet: enumOf("single", "bulk", "cash"),
    outcome: enumOf("picked", "dismissed"),
    from_screen: ROUTE,
    picked_from: enumOf("frequent", "list", "search"),
    remember_on: BOOL,
    duration_ms: MS,
    // „Added 2026-11-06” (#229), single drawer only: how it was opened.
    opened_by: enumOf("badge", "details"),
    // Transaction context: the single drawer only.
    ...TX_CONTEXT,
  }),
  category_changed: action({
    previous_source: enumOf("merchant", "import", "manual"),
    via: enumOf("single", "bulk", "details"),
    // Transaction context: `single` and `details` only, never a bulk change.
    ...TX_CONTEXT,
  }),
  undo_used: action({
    // `seen` (#230, added 2026-11-06): Cofnij of the „Widziane" toast.
    // `unpair` and `balance` (#229, added 2026-11-06) replace `other` for the pair and balance undos.
    action: enumOf("category", "bulk_category", "own_transfer", "seen", "unpair", "balance", "other"),
    // §2 names it in seconds; whole seconds, like §0's whole milliseconds.
    seconds_after: INT,
    // Transaction context: an undo of a row action, never of a bulk one.
    ...TX_CONTEXT,
  }),

  // Details and editing
  detail_action: action({
    // `cash_rename` (#143, added 2026-10-24): a cash entry's name saved on its details screen.
    action: enumOf(
      "comment_edit",
      "split_open",
      "pair_open",
      "edit_open",
      "ignore_toggle",
      "mark_seen_auto",
      "cash_rename",
      // „Added 2026-11-06” (#229): Rozłącz, the kebab menu opened, and „Usuń" of a cash row.
      "unpair",
      "menu_opened",
      "cash_delete_open",
      // „CZĘŚCI — added 2026-11-09”: a part's panel expanded, and its comment field opened (read mode).
      "part_open",
      "part_comment_edit",
    ),
    // „CZĘŚCI — added 2026-11-09”, for `part_open` and `part_comment_edit`: the remainder or an extra part,
    // never the category itself.
    part: PART,
    ...TX_CONTEXT,
  }),
  // „CZĘŚCI — added 2026-11-09” (step 3.3, sheet CZ8): the answer to „Zachować komentarz tej części?”. `cancel` is the
  // „Anuluj” button, a tap on the dim or Escape: the part stays. `part` is always `category` (only an extra part has „×”).
  part_removed_with_comment: action({
    choice: enumOf("append", "delete", "cancel"),
    part: PART,
    ...TX_CONTEXT,
  }),
  flow_ended: action({
    // `comment` and `cash_delete` (#229, added 2026-11-06).
    // `part_comment` („CZĘŚCI — added 2026-11-09”): a part's comment edited in place on the details.
    flow: enumOf("split", "pair", "cash_new", "cash_edit", "balance_update", "comment", "cash_delete", "part_comment"),
    // `deleted`: a comment removed, a cash entry deleted.
    outcome: enumOf("saved", "abandoned", "deleted"),
    duration_ms: MS,
    steps: COUNT,
    // „Added 2026-10-24”: where `balance_update` was opened from.
    // For `comment` (#229): `list` is the drawer, `details` the card.
    from: enumOf("savings_detail", "more", "list", "details"),
    // For `comment` abandoned from the drawer: the close button or the backdrop.
    abandoned_by: enumOf("button", "backdrop"),
    // For `balance_update` (#229): a past entry edited, not a new one.
    edit: BOOL,
    // #141, added 2026-10-24: for `pair`, one side was pending.
    hold: BOOL,
    // #143, added 2026-10-24: for `cash_new` / `cash_edit`, whether the form's comment was saved.
    with_comment: BOOL,
    // For `part_comment` („CZĘŚCI — added 2026-11-09”): the remainder or an extra part, never the category itself.
    part: PART,
    // For `split` saved („CZĘŚCI — added 2026-11-09”, step 3.2): how many part comments the save changed.
    part_comments: { kind: "bucket", values: PART_COMMENTS_BUCKETS },
    // For `split` abandoned („CZĘŚCI”, added 2026-11-20): anything differed from the stored split on leaving.
    changed: BOOL,
    // Transaction context: `split`, `pair`, `cash_edit`, `cash_delete`, `comment` and `part_comment` only.
    ...TX_CONTEXT,
  }),

  // Miesiąc and Więcej
  month_close: action({
    outcome: enumOf("closed", "unlocked", "opened_not_closed", "opened_not_unlocked"),
    // „Added 2026-11-06” (#229), for `unlocked` and `opened_not_unlocked`: where the unlock started.
    from: enumOf("banner", "miesiac_button"),
  }),
  miesiac_link_opened: action({
    target: enumOf("category", "bez_kategorii", "zmienione", "bez_pary", "pozostale_expand"),
  }),
  more_item_opened: action({
    item: ROUTE,
  }),

  // Budżet (epic #122), approved by the owner 2026-10-27 (task E1 sends these two)
  budget_month_viewed: navigation({
    plan_state: enumOf("none", "draft", "approved"),
    month: enumOf("current", "past", "future"),
    // `sheet` (#229, added 2026-11-06): a month picked in the title's sheet.
    via: enumOf("segment", "link", "arrows", "sheet"),
  }),
  budget_plan_created: action({
    prefill: enumOf("from_plan", "from_actuals"),
    device: enumOf("wide", "phone"),
    // Added 2026-10-27: Więcej (B9), the November card (B1e), the empty month (B2).
    from: enumOf("more", "november_card", "empty_month"),
  }),
  // E5 (#136): a plan approved from the planning screen (frame W3), once per approval that went
  // through; the suggestions it discarded as a bucket.
  budget_plan_approved: action({
    suggestions_dropped: COUNT,
    device: enumOf("wide", "phone"),
  }),
  // E2 (#133): an item saved from its form (frames B4, W5).
  budget_item_saved: action({
    kind: enumOf("wydatek", "wplyw"),
    is_new: BOOL,
    payments: COUNT,
    refunds: COUNT,
    // B7 „Nowa pozycja z tej transakcji” is `pin_picker`.
    from: enumOf("plan_grid", "month", "pin_picker"),
    // Added 2026-10-27: a refund falls in the next year.
    refund_next_year: BOOL,
  }),

  // Savings screens („Added 2026-10-24”, approved by the owner the same day; `window_panned`,
  // `window_today` and the `months_back` bucket `12+` added 2026-10-25 for history beyond 12 months)
  savings_chart: action({
    screen: enumOf("savings", "position"),
    action: enumOf("mode_stan", "mode_zmiana", "month_selected", "month_cleared", "window_panned", "window_today"),
    // For `month_selected`: the month; for `window_panned`: the month the window now ends at.
    months_back: { kind: "bucket", values: MONTHS_BACK_BUCKETS },
  }),
  savings_position_opened: action({
    kind: enumOf("manual", "statement"),
    with_month: BOOL,
  }),
  savings_action: action({
    action: enumOf("update_balance", "upload_statement", "transactions_month", "transactions_all"),
  }),

  // Push notifications („Added 2026-10-24”, #146, approved by the owner the same day)
  notifications_enable: action({
    outcome: enumOf("granted", "denied", "dismissed", "unsupported"),
  }),
  notification_setting_changed: action({
    kind: NOTIFICATION_KIND,
    on: BOOL,
    // For `new_rows`.
    mode: enumOf("per_sync", "daily"),
    // For `large_spend`: the threshold as a bucket. §2 names no property; `threshold` is P2's name.
    threshold: { kind: "bucket", values: THRESHOLD_BUCKETS },
  }),

  // Budżet (epic #122; „Budżet”, approved by the owner 2026-10-27). E3 (#134): the pin and the one-off
  // flag, from a transaction's details (`single`) and the bulk drawer (`bulk`).
  budget_pinned: action({
    mode: enumOf("single", "bulk"),
    piece: enumOf("whole", "part", "remainder"),
    // The item's plan year against the piece's calendar year.
    item_year: enumOf("same", "other"),
    // Bulk only: how many were pinned and how many skipped.
    count: COUNT,
    skipped: COUNT,
    // Transaction context: `single` only.
    ...TX_CONTEXT,
  }),
  // „Added 2026-11-06” (#229): Odepnij in a transaction's budget section.
  budget_unpinned: action({
    piece: enumOf("whole", "part", "remainder"),
    ...TX_CONTEXT,
  }),
  budget_one_off_flagged: action({
    mode: enumOf("single", "bulk"),
    // Flagged (true) or cleared (false).
    on: BOOL,
    // Bulk only.
    count: COUNT,
    // Transaction context: `single` only.
    ...TX_CONTEXT,
  }),
  // E4 (#135): a drag of a selected cell's handle along its row in the planning grid (frame W1),
  // once per drag that filled at least one month.
  budget_grid_filled: action({
    months: COUNT,
  }),

  // Package 6 (.ai/specs/2026-10-28-package-6-user-tests.md „Usage events”; frame B3b): an item marked
  // *zrealizowana* by hand (true) or reopened (false), from its screen.
  budget_item_realised: action({
    on: BOOL,
  }),

  // „Added 2026-11-06” (#229, owner „Wszystko"; `.ai/design/usage-events.md` §2 „Added 2026-11-06")
  // Home
  home_refreshed: action({
    trigger: enumOf("button", "return"),
  }),
  home_earlier_toggled: action({
    open: BOOL,
  }),
  balance_card_shown: action({
    card: enumOf("konta", "oszczednosci", "zobowiazania"),
  }),
  banner_action: action({
    action: enumOf("dismiss", "renew"),
    kind: enumOf("consent", "sync"),
    // The consent level of a consent banner, or the tier of a sync banner.
    level: enumOf("14d", "3d", "expired", "nothing", "check", "act"),
  }),
  // Budżet month
  budget_detail_toggled: action({
    what: enumOf("drobne", "hidden_lines"),
    open: BOOL,
  }),
  budget_item_deleted: action({
    from: enumOf("item_screen", "item_form"),
  }),
  // Plan grid
  budget_cell_typed: action({
    row: enumOf("line", "item", "refund"),
  }),
  budget_suggestion_decided: action({
    decision: enumOf("kept", "rejected"),
  }),
  budget_suggestion_jumped: action({}),
  budget_line_setting: action({
    setting: enumOf("drobne_in", "drobne_out", "mode", "refund", "side"),
  }),
  // Więcej
  renewal_command_copied: action({
    level: enumOf("14d", "3d", "expired"),
  }),
  sosna_upload: action({
    outcome: enumOf("uploaded", "failed", "cancelled"),
    rows: COUNT,
  }),
  category_admin: action({
    action: enumOf("search", "add", "menu_opened", "rename", "deactivate", "restore"),
    // On `deactivate`: the rows were moved to another category (true), or forgotten (false).
    moved: BOOL,
  }),
  merchant_admin: action({
    action: enumOf("search", "filter", "open", "category_changed", "always_ask_toggled", "mixed_toggled", "forget"),
  }),
  balance_position_added: action({}),
  balance_entry_action: action({
    action: enumOf("delete", "rename", "archive"),
  }),
  notifications_disable: action({}),
  notification_sheet_closed: action({
    sheet: enumOf("mode", "threshold"),
    changed: BOOL,
  }),
  // Generic
  retry_tapped: action({
    screen: ROUTE,
    kind: enumOf("page", "error_screen"),
  }),

  // Friction, generic
  repeated_tap: action({
    target: { kind: "enum", values: DATA_TRACK_NAMES },
    screen: ROUTE,
  }),
  error_shown: navigation({
    screen: ROUTE,
    // „Added 2026-11-06” (sync errors told apart): `sync_failed` for a failure banner, `sync_limit` for a limit one.
    kind: enumOf("load", "save", "sync_stale", "sync_failed", "sync_limit", "offline"),
  }),
} as const satisfies Record<string, EventSpec>;

export type EventName = keyof typeof EVENTS;

const EVENT_NAMES: ReadonlySet<string> = new Set(Object.keys(EVENTS));

/** Whether `name` is one of §2's events. Own names only: `constructor` or `__proto__` is not one. */
export function isEventName(name: unknown): name is EventName {
  return typeof name === "string" && EVENT_NAMES.has(name);
}

/** Every property `name` may carry: its own (§2) and, for an action event, §0's three. */
export function propertiesOf(name: EventName): Readonly<Record<string, PropertySpec>> {
  const spec: EventSpec = EVENTS[name];
  return spec.action ? { ...spec.properties, ...ACTION_PROPERTIES } : spec.properties;
}
