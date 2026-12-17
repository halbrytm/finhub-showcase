// Independent transcription of usage-events.md §0/§2, not the implementation catalogue.
// §2 „Transaction context” (owner 2026-11-06): one valid value of each property.
export const TX = { tx_direction: 'out', tx_amount: '50-199', tx_foreign: false, tx_group: 'dom', tx_source: 'bank', tx_pending: false, tx_age_days: '3-7', tx_new: true };
/** §2 „Transaction context”: „Sent with” these events and no others. */
export const TX_EVENTS = ['detail_action', 'flow_ended', 'category_sheet_closed', 'category_changed', 'row_swiped', 'undo_used', 'budget_pinned', 'budget_unpinned', 'budget_one_off_flagged', 'part_removed_with_comment'];
export const TX_ENUMS: Record<string, string[]> = {
  tx_direction: ['out', 'in'],
  tx_amount: ['<50', '50-199', '200-999', '1000+'],
  tx_group: ['codzienne', 'dom', 'auto', 'dzieci', 'osobiste', 'rozrywka', 'platnosci', 'nieistotne', 'firmowe', 'nieskat', 'przychody', 'oszczednosci', 'neutral', 'none'],
  tx_source: ['bank', 'cash', 'sosna'],
  tx_age_days: ['0', '1-2', '3-7', '8-31', '32+'],
};
export const ACTION = { scrolled_before: '201-600', ms_since_ready: 42, tap_zone: 'bottom' };
export const UUID = '11111111-2222-4333-8444-555555555555';
export const PRIVATE_STRINGS = ['BIEDRONKA 1234', '-123,45 zł', UUID, `/transakcje/${UUID}`, 'Invented Member', 'Invented Account', 'typed search #private', 'Invented Category', 'private comment'];
export const VALID: Record<string, Record<string, unknown>> = {
  app_opened: { kind: 'cold', hours_since_last: '<1', ready_ms: 0 },
  // „Added 2026-10-24” #146: `via` gains `notification`, with `notification_kind`.
  screen_viewed: { screen: '/transakcje/[id]', from_screen: '/', via: 'notification', ready_ms: 1, glint_shown: false, notification_kind: 'large_spend' },
  navigation_slow: { screen: '/miesiac', ready_ms: 1501 },
  filters_closed: { outcome: 'applied', active_after: '2-5', kinds: ['konto', 'kwota'], duration_ms: 100 },
  sort_chosen: { sort: 'chronologicznie' },
  search_settled: { length: '2-3', starts_with_hash: true, results: '0', filters_active: '1' },
  search_result_opened: { position: '1' },
  month_jump: { screen: '/miesiac', direction: 'prev' },
  // HM4 #230, approved 2026-11-06.
  row_swiped: { direction:'right', screen:'/transakcje', ...TX },
  multi_select_ended: { outcome: 'categorised', selected: '2-5' },
  select_all_used: { selected: '2-5' },
  // #229 „Added 2026-11-06”: `opened_by` (single drawer only) and §2 „Transaction context”.
  category_sheet_closed: { sheet: 'single', outcome: 'picked', from_screen: '/transakcje', picked_from: 'frequent', remember_on: true, duration_ms: 2, opened_by: 'badge', ...TX },
  category_changed: { previous_source: 'merchant', via: 'single', ...TX },
  undo_used: { action: 'category', seconds_after: 0, ...TX },
  detail_action: { action: 'comment_edit', ...TX },
  // CZĘŚCI — added 2026-11-09: choice + coarse part kind + transaction context, never the comment.
  part_removed_with_comment: { choice: 'append', part: 'category', ...TX },
  // „Added 2026-10-24” (savings): `flow_ended` for `balance_update` gains `from`.
  // #229: `abandoned_by` (comment drawer), `edit` (balance_update), `hold` (pair, #141) and the transaction context.
  flow_ended: { flow: 'split', outcome: 'saved', duration_ms: 0, steps: '2-5', from: 'savings_detail', abandoned_by: 'backdrop', edit: true, hold: false, changed: true, ...TX },
  // #229: `from` for unlocked / opened_not_unlocked.
  month_close: { outcome: 'closed', from: 'banner' },
  miesiac_link_opened: { target: 'category' },
  more_item_opened: { item: '/wiecej/kategorie' },
  // „Added 2026-10-24” → Savings screen, approved by the owner the same day.
  budget_month_viewed: { plan_state: 'draft', month: 'current', via: 'segment' },
  budget_plan_created: { prefill: 'from_actuals', device: 'phone', from: 'empty_month' },
  // E5 (#136), usage-events.md → Budżet: { suggestions_dropped: bucket, device: wide|phone } (E5 verifier, round 1b).
  budget_plan_approved: { suggestions_dropped: '2-5', device: 'wide' },
  // E2 (#133), usage-events.md → Budżet (added by /cto in E2 round 2, a justified fixture change).
  budget_item_saved: { kind: 'wydatek', is_new: true, payments: '2-5', refunds: '1', from: 'pin_picker', refund_next_year: false },
  savings_chart: { screen: 'savings', action: 'month_selected', months_back: '1-3' },
  savings_position_opened: { kind: 'manual', with_month: true },
  savings_action: { action: 'transactions_month' },
  // „Added 2026-10-24” → #146 push notifications, approved by the owner the same day.
  notifications_enable: { outcome: 'granted' },
  notification_setting_changed: { kind: 'large_spend', on: true, mode: 'daily', threshold: '1000-1999' },
  // E3 (#134), approved by the owner 2026-10-27 (usage-events.md → Budżet).
  budget_pinned: { mode: 'bulk', piece: 'whole', item_year: 'same', count: '2-5', skipped: '1', ...TX },
  budget_one_off_flagged: { mode: 'single', on: true, count: '1', ...TX },
  // E4 (#135), usage-events.md Budżet, added 2026-10-27: one event per non-empty fill.
  budget_grid_filled: { months: '2-5' },
  // Package 6 D (spec 2026-10-28 „Usage events”; usage-events.md → Budżet): item marked realised (on) or reopened.
  budget_item_realised: { on: true },
  // #229 „Added 2026-11-06 — full coverage”, transcribed from usage-events.md §2 (not from the catalogue).
  home_refreshed: { trigger: 'button' },
  home_earlier_toggled: { open: true },
  balance_card_shown: { card: 'oszczednosci' },
  banner_action: { action: 'renew', kind: 'sync', level: 'act' },
  search_cleared: { results_before: '0' },
  multi_select_started: { via: 'long_press' },
  selection_cleared: { selected: '2-5' },
  category_picker_closed: { searched: true, cleared: false, toggles: '1' },
  budget_detail_toggled: { what: 'drobne', open: true },
  budget_item_deleted: { from: 'item_screen' },
  budget_unpinned: { piece: 'part', ...TX },
  budget_cell_typed: { row: 'refund' },
  budget_suggestion_decided: { decision: 'kept' },
  budget_suggestion_jumped: {},
  budget_line_setting: { setting: 'drobne_in' },
  renewal_command_copied: { level: '3d' },
  sosna_upload: { outcome: 'uploaded', rows: '6-20' },
  category_admin: { action: 'deactivate', moved: true },
  merchant_admin: { action: 'forget' },
  balance_position_added: {},
  balance_entry_action: { action: 'rename' },
  notifications_disable: {},
  notification_sheet_closed: { sheet: 'threshold', changed: false },
  retry_tapped: { screen: '/transakcje', kind: 'page' },
  // No data-track names are approved before part B: target is deliberately absent.
  repeated_tap: { screen: '/transakcje' },
  error_shown: { screen: '/transakcje/[id]', kind: 'save' },
};
export const NAVIGATION = ['app_opened', 'screen_viewed', 'navigation_slow', 'error_shown', 'budget_month_viewed'];
export function validProps(name: string) { return NAVIGATION.includes(name) ? VALID[name]! : { ...VALID[name], ...ACTION }; }
export const ENUMS: Record<string, Record<string, string[]>> = {
  part_removed_with_comment: { choice: ['append', 'delete', 'cancel'], part: ['remainder', 'category'], ...TX_ENUMS },
  budget_grid_filled: { months: ['0','1','2-5','6-20','21+'] },
  budget_month_viewed: { plan_state: ['none','draft','approved'], month: ['current','past','future'], via: ['segment','link','arrows','sheet'] },
  budget_plan_created: { prefill: ['from_plan','from_actuals'], device: ['wide','phone'], from: ['more','november_card','empty_month'] },
  budget_plan_approved: { suggestions_dropped: ['0','1','2-5','6-20','21+'], device: ['wide','phone'] },
  budget_item_saved: { kind: ['wydatek','wplyw'], from: ['plan_grid','month','pin_picker'], payments: ['0','1','2-5','6-20','21+'], refunds: ['0','1','2-5','6-20','21+'] },
  budget_pinned: { mode: ['single','bulk'], piece: ['whole','part','remainder'], item_year: ['same','other'], count: ['0','1','2-5','6-20','21+'], skipped: ['0','1','2-5','6-20','21+'], ...TX_ENUMS },
  budget_one_off_flagged: { mode: ['single','bulk'], count: ['0','1','2-5','6-20','21+'], ...TX_ENUMS },
  budget_unpinned: { piece: ['whole','part','remainder'], ...TX_ENUMS },
  app_opened: { kind: ['cold', 'resume'], hours_since_last: ['<1', '1-6', '6-24', '24+'] },
  screen_viewed: { via: ['tab', 'link', 'back', 'reload', 'notification', 'tab_retap'], notification_kind: ['new_rows', 'broken', 'deadline', 'large_spend', 'month_ready'], scrolled_before: ['0', '1-200', '201-600', '600+'] },
  filters_closed: { outcome: ['applied', 'back_applied', 'cleared', 'unchanged'], active_after: ['0', '1', '2-5', '6-20', '21+'] },
  sort_chosen: { sort: ['chronologicznie', 'kategorie', 'kwota_malejaco', 'kwota_rosnaco'] },
  search_settled: { length: ['1', '2-3', '4-8', '9+'], results: ['0', '1', '2-5', '6-20', '21+'], filters_active: ['0', '1', '2-5', '6-20', '21+'] },
  search_result_opened: { position: ['0', '1', '2-5', '6-20', '21+'] },
  month_jump: { direction: ['prev', 'next', 'pick'] },
  select_all_used: { selected: ['0', '1', '2-5', '6-20', '21+'] },
  multi_select_ended: { outcome: ['categorised', 'marked_own', 'other_action', 'cancelled'], selected: ['0', '1', '2-5', '6-20', '21+'] },
  category_sheet_closed: { sheet: ['single', 'bulk', 'cash'], outcome: ['picked', 'dismissed'], picked_from: ['frequent', 'list', 'search'], opened_by: ['badge', 'details'], ...TX_ENUMS },
  category_changed: { previous_source: ['merchant', 'import', 'manual'], via: ['single', 'bulk', 'details'], ...TX_ENUMS },
  row_swiped: { direction:['left','right'], ...TX_ENUMS },
  // #229: `ignore` and `comment` dropped (neither has an undo); `seen`, `unpair`, `balance` added; `other` kept in §2's list.
  undo_used: { action: ['category', 'bulk_category', 'own_transfer', 'seen', 'unpair', 'balance', 'other'], ...TX_ENUMS },
  detail_action: { action: ['comment_edit', 'split_open', 'pair_open', 'edit_open', 'ignore_toggle', 'mark_seen_auto', 'cash_rename', 'unpair', 'menu_opened', 'cash_delete_open', 'part_open', 'part_comment_edit'], part: ['remainder', 'category'], ...TX_ENUMS },
  flow_ended: { flow: ['split', 'pair', 'cash_new', 'cash_edit', 'balance_update', 'comment', 'cash_delete', 'part_comment'], part: ['remainder', 'category'], part_comments: ['0', '1', '2+'], outcome: ['saved', 'abandoned', 'deleted'], steps: ['0', '1', '2-5', '6-20', '21+'], from: ['savings_detail', 'more', 'list', 'details'], abandoned_by: ['button', 'backdrop'], ...TX_ENUMS },
  month_close: { outcome: ['closed', 'unlocked', 'opened_not_closed', 'opened_not_unlocked'], from: ['banner', 'miesiac_button'] },
  home_refreshed: { trigger: ['button', 'return'] },
  balance_card_shown: { card: ['konta', 'oszczednosci', 'zobowiazania'] },
  // `level`: the consent level (CONSENT_LEVELS) or the sync tier (sync-errors spec §4.5).
  banner_action: { action: ['dismiss', 'renew'], kind: ['consent', 'sync'], level: ['14d', '3d', 'expired', 'nothing', 'check', 'act'] },
  search_cleared: { results_before: ['0', '1', '2-5', '6-20', '21+'] },
  multi_select_started: { via: ['long_press'] },
  selection_cleared: { selected: ['0', '1', '2-5', '6-20', '21+'] },
  category_picker_closed: { toggles: ['0', '1', '2-5', '6-20', '21+'] },
  budget_detail_toggled: { what: ['drobne', 'hidden_lines'] },
  budget_item_deleted: { from: ['item_screen', 'item_form'] },
  budget_cell_typed: { row: ['line', 'item', 'refund'] },
  budget_suggestion_decided: { decision: ['kept', 'rejected'] },
  budget_line_setting: { setting: ['drobne_in', 'drobne_out', 'mode', 'refund', 'side'] },
  renewal_command_copied: { level: ['14d', '3d', 'expired'] },
  sosna_upload: { outcome: ['uploaded', 'failed', 'cancelled'], rows: ['0', '1', '2-5', '6-20', '21+'] },
  category_admin: { action: ['search', 'add', 'menu_opened', 'rename', 'deactivate', 'restore'] },
  merchant_admin: { action: ['search', 'filter', 'open', 'category_changed', 'always_ask_toggled', 'mixed_toggled', 'forget'] },
  balance_entry_action: { action: ['delete', 'rename', 'archive'] },
  notification_sheet_closed: { sheet: ['mode', 'threshold'] },
  retry_tapped: { kind: ['page', 'error_screen'] },
  miesiac_link_opened: { target: ['category', 'bez_kategorii', 'zmienione', 'bez_pary', 'pozostale_expand'] },
  savings_chart: { screen: ['savings', 'position'], action: ['mode_stan', 'mode_zmiana', 'month_selected', 'month_cleared', 'window_panned', 'window_today'], months_back: ['0', '1-3', '4-11', '12+'] },
  savings_position_opened: { kind: ['manual', 'statement'] },
  savings_action: { action: ['update_balance', 'upload_statement', 'transactions_month', 'transactions_all'] },
  notifications_enable: { outcome: ['granted', 'denied', 'dismissed', 'unsupported'] },
  notification_setting_changed: { kind: ['new_rows', 'broken', 'deadline', 'large_spend', 'month_ready'], mode: ['per_sync', 'daily'], threshold: ['<500', '500-999', '1000-1999', '2000+'] },
  // SE2 round 2: usage-events §2 amended 2026-11-06; only these two kinds added.
  error_shown: { kind: ['load', 'save', 'sync_stale', 'offline', 'sync_failed', 'sync_limit'] },
};
