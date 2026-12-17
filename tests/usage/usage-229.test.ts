/**
 * #229 A + B, verifier (2026-11-06). Written from `.ai/design/usage-events.md` §0 („Never sent”, „PostHog's own
 * capture”, „Transaction context”), §2 „Added 2026-11-06 — full coverage” and §2 „Transaction context”, and
 * `docs/decisions/2026-11-06-posthog-own-capture-masked.md` — the documents' words, not the implementation's.
 *
 * Pure: no database, no network. Every value is invented.
 */
import { describe, expect, it } from 'vitest';
import { ACTION_PROPERTIES, EVENTS, propertiesOf, type EventName } from '../../supabase/functions/_shared/usage/catalogue.ts';
import { sanitize } from '../../supabase/functions/_shared/usage/sanitize.ts';
import { scrubCaptured } from '../../supabase/functions/_shared/usage/scrub.ts';
import { transactionContext, type TransactionFacts } from '../../supabase/functions/_shared/usage/transaction-context.ts';
import { TX, TX_EVENTS } from './contract';

const ID = '9f8e7d6c-5b4a-4321-8fed-cba987654321';
const ID2 = '0a1b2c3d-4e5f-4a6b-8c7d-8e9f0a1b2c3d';
const MERCHANT = 'Zqxinvented Sklepik';
const SEARCH = 'zqxtyped search';
const AMOUNT_TEXT = '-987,65 zł';
const ORIGIN = 'http://localhost:3100';
/** Every distinctive string the masked captures must never carry. */
const NEVER = [ID, ID2, MERCHANT, 'Zqxinvented', 'zqxtyped', '987,65', '98765', 'q=', 'Secret', 'attr__', '$el_text', 'nth-child="1"nth-of-type="1";a:href'];

function expectNone(value: unknown, extra: string[] = []): void {
  const text = JSON.stringify(value);
  for (const needle of [...NEVER, ...extra]) expect(text, `carries ${needle}`).not.toContain(needle);
}

// ---- §2 „Transaction context” ------------------------------------------------------------------------------------

const base: TransactionFacts = {
  direction: 'DBIT', amountMinor: 12_345, currency: 'PLN', accountColour: 'elazur', pending: false,
  colorGroup: 'dom', resolvedDate: '2026-11-06',
};

describe('§2 Transaction context: transactionContext', () => {
  it('tx_direction from credit_debit_indicator: DBIT is out, CRDT is in', () => {
    expect(transactionContext({ ...base, direction: 'DBIT' }, '2026-11-06').tx_direction).toBe('out');
    expect(transactionContext({ ...base, direction: 'CRDT' }, '2026-11-06').tx_direction).toBe('in');
  });
  it.each([
    [0, '<50'], [1, '<50'], [4_999, '<50'], [5_000, '50-199'], [19_999, '50-199'], [20_000, '200-999'],
    [99_999, '200-999'], [100_000, '1000+'], [987_654_321, '1000+'],
  ])('tx_amount: %i minor units is %s (<50, 50-199, 200-999, 1000+ in its own currency)', (minor, bucket) => {
    expect(transactionContext({ ...base, amountMinor: minor }, '2026-11-06').tx_amount).toBe(bucket);
  });
  it('tx_amount is the bucket in the row’s own currency, and tx_foreign says only “not PLN”', () => {
    const eur = transactionContext({ ...base, amountMinor: 4_999, currency: 'EUR' }, '2026-11-06');
    expect(eur).toMatchObject({ tx_amount: '<50', tx_foreign: true });
    expect(JSON.stringify(eur)).not.toContain('EUR');
    expect(transactionContext({ ...base, currency: 'PLN' }, '2026-11-06').tx_foreign).toBe(false);
    for (const currency of ['USD', 'GBP', 'CHF', 'CZK']) expect(transactionContext({ ...base, currency }, '2026-11-06').tx_foreign, currency).toBe(true);
  });
  it('tx_group is the colour-group slug, or none with no category', () => {
    for (const slug of ['codzienne', 'dom', 'auto', 'dzieci', 'osobiste', 'rozrywka', 'platnosci', 'nieistotne', 'firmowe', 'nieskat', 'przychody', 'oszczednosci', 'neutral']) {
      expect(transactionContext({ ...base, colorGroup: slug }, '2026-11-06').tx_group).toBe(slug);
    }
    expect(transactionContext({ ...base, colorGroup: null }, '2026-11-06').tx_group).toBe('none');
  });
  it('tx_source: bank | cash | sosna — every bank colour is bank', () => {
    expect(transactionContext({ ...base, accountColour: 'manual' }, '2026-11-06').tx_source).toBe('cash');
    expect(transactionContext({ ...base, accountColour: 'sosna' }, '2026-11-06').tx_source).toBe('sosna');
    for (const colour of ['elazur', 'karta', 'orbita', 'iskra', 'unknown']) {
      expect(transactionContext({ ...base, accountColour: colour }, '2026-11-06').tx_source, colour).toBe('bank');
    }
  });
  it('tx_pending is the hold flag', () => {
    expect(transactionContext({ ...base, pending: true }, '2026-11-06').tx_pending).toBe(true);
    expect(transactionContext({ ...base, pending: false }, '2026-11-06').tx_pending).toBe(false);
  });
  it.each([
    ['2026-11-06', '2026-11-06', '0'], ['2026-11-05', '2026-11-06', '1-2'], ['2026-11-04', '2026-11-06', '1-2'],
    ['2026-11-03', '2026-11-06', '3-7'], ['2026-10-30', '2026-11-06', '3-7'], ['2026-10-29', '2026-11-06', '8-31'],
    ['2026-10-06', '2026-11-06', '8-31'], ['2026-10-05', '2026-11-06', '32+'],
    // Boundaries of the calendar: a year turn, a leap day, the spring DST change in Warsaw.
    ['2026-12-31', '2027-01-01', '1-2'], ['2028-02-28', '2028-03-01', '1-2'], ['2026-03-28', '2026-03-30', '1-2'],
    ['2026-03-24', '2026-03-31', '3-7'],
  ])('tx_age_days: %s → %s is %s', (date, today, bucket) => {
    expect(transactionContext({ ...base, resolvedDate: date }, today).tx_age_days).toBe(bucket);
  });
  it('tx_new is sent when the screen knows it, and never guessed', () => {
    expect(transactionContext({ ...base, isNew: true }, '2026-11-06').tx_new).toBe(true);
    expect(transactionContext({ ...base, isNew: false }, '2026-11-06').tx_new).toBe(false);
    expect(transactionContext(base, '2026-11-06')).not.toHaveProperty('tx_new');
  });
  it('§0: never an exact amount, a date or a name — only the eight tx_ properties, each passing the catalogue', () => {
    const facts: TransactionFacts = { ...base, amountMinor: 98_765, resolvedDate: '2026-10-17', isNew: true };
    const context = transactionContext(facts, '2026-11-06');
    expect(Object.keys(context).sort()).toEqual(Object.keys(TX).sort());
    const text = JSON.stringify(context);
    for (const needle of ['98765', '987', '2026', '10-17', 'elazur', 'PLN']) expect(text).not.toContain(needle);
    for (const name of TX_EVENTS) expect(sanitize(name, context), name).toEqual(context);
  });
});

// ---- The catalogue against §2 ------------------------------------------------------------------------------------

const TX_KEYS = Object.keys(TX);
const ownProps = (name: string) => Object.keys(propertiesOf(name as EventName)).filter((key) => !(key in ACTION_PROPERTIES)).sort();

describe('§2 „Transaction context”: sent with exactly the events it lists', () => {
  it.each(TX_EVENTS)('%s takes every tx_ property', (name) => {
    for (const key of TX_KEYS) expect(ownProps(name), `${name}.${key}`).toContain(key);
  });
  it('no other event takes any tx_ property (the selection has its own counts)', () => {
    for (const name of Object.keys(EVENTS).filter((event) => !TX_EVENTS.includes(event))) {
      for (const key of TX_KEYS) expect(ownProps(name), `${name}.${key}`).not.toContain(key);
    }
  });
  it('tx_group takes only the 13 slugs and none — never a category name', () => {
    expect(sanitize('detail_action', { tx_group: 'Invented Category' })).toEqual({});
    expect(sanitize('detail_action', { tx_group: 'Dom' })).toEqual({});
    expect(sanitize('detail_action', { tx_group: 'none' })).toEqual({ tx_group: 'none' });
    expect(sanitize('detail_action', { tx_amount: 12345 })).toEqual({});
    expect(sanitize('detail_action', { tx_age_days: 3 })).toEqual({});
  });
});

describe('§2 „Added 2026-11-06 — full coverage”: each event with the properties §2 names', () => {
  const EXPECTED: Record<string, string[]> = {
    home_refreshed: ['trigger'],
    home_earlier_toggled: ['open'],
    balance_card_shown: ['card'],
    banner_action: ['action', 'kind', 'level'],
    row_swiped: ['direction', 'screen', ...TX_KEYS],
    search_cleared: ['results_before'],
    multi_select_started: ['via'],
    selection_cleared: ['selected'],
    category_picker_closed: ['searched', 'cleared', 'toggles'],
    budget_detail_toggled: ['what', 'open'],
    budget_item_deleted: ['from'],
    budget_unpinned: ['piece', ...TX_KEYS],
    budget_cell_typed: ['row'],
    budget_suggestion_decided: ['decision'],
    budget_suggestion_jumped: [],
    budget_line_setting: ['setting'],
    renewal_command_copied: ['level'],
    sosna_upload: ['outcome', 'rows'],
    category_admin: ['action', 'moved'],
    merchant_admin: ['action'],
    balance_position_added: [],
    balance_entry_action: ['action'],
    notifications_disable: [],
    notification_sheet_closed: ['sheet', 'changed'],
    retry_tapped: ['screen', 'kind'],
    // Existing events, with what §2 adds to them.
    category_sheet_closed: ['sheet', 'outcome', 'from_screen', 'picked_from', 'remember_on', 'duration_ms', 'opened_by', ...TX_KEYS],
    category_changed: ['previous_source', 'via', ...TX_KEYS],
    undo_used: ['action', 'seconds_after', ...TX_KEYS],
    detail_action: ['action', 'part', ...TX_KEYS], // part: CZĘŚCI part-comment events (/pm-cpo, usage-events.md, 2026-11-09)
    flow_ended: ['flow', 'outcome', 'duration_ms', 'steps', 'from', 'with_comment', 'hold', 'abandoned_by', 'changed', 'edit', 'part', 'part_comments', ...TX_KEYS],
    month_close: ['outcome', 'from'],
    month_jump: ['screen', 'direction'],
    budget_month_viewed: ['plan_state', 'month', 'via'],
    budget_pinned: ['mode', 'piece', 'item_year', 'count', 'skipped', ...TX_KEYS],
    budget_one_off_flagged: ['mode', 'on', 'count', ...TX_KEYS],
  };
  it.each(Object.keys(EXPECTED))('%s', (name) => {
    expect(ownProps(name)).toEqual([...EXPECTED[name]!].sort());
    // Every one of them but the budget month's navigation event is an action event (§0): it takes the three measures.
    if (name !== 'budget_month_viewed') expect(Object.keys(propertiesOf(name as EventName)), name).toEqual(expect.arrayContaining(Object.keys(ACTION_PROPERTIES)));
  });
  it('undo_used: ignore and comment are dropped; seen, unpair and balance are values', () => {
    for (const action of ['ignore', 'comment']) expect(sanitize('undo_used', { action })).toEqual({});
    for (const action of ['seen', 'unpair', 'balance']) expect(sanitize('undo_used', { action })).toEqual({ action });
  });
  it('no new property takes free text, a raw amount or a raw count', () => {
    expect(sanitize('sosna_upload', { rows: 12 })).toEqual({});
    expect(sanitize('search_cleared', { results_before: 3 })).toEqual({});
    expect(sanitize('category_picker_closed', { toggles: 4 })).toEqual({});
    expect(sanitize('retry_tapped', { screen: `/transakcje/${ID}` })).toEqual({});
    expect(sanitize('category_admin', { action: 'rename', name: MERCHANT })).toEqual({ action: 'rename' });
    expect(sanitize('banner_action', { level: '13d' })).toEqual({});
  });
});

// ---- §0 „PostHog's own capture”: scrubCaptured on the shapes posthog-js@1.438.12 builds ---------------------------

const ENVELOPE = {
  token: 'phc_test_invented', distinct_id: 'Invented Member', $session_id: '019a0000-0000-7000-8000-000000000001',
  $window_id: '019a0000-0000-7000-8000-000000000002', $lib: 'web', $lib_version: '1.438.12', $time: 1_762_400_000.123,
  $browser: 'Safari', $os: 'iOS', $viewport_width: 393, $viewport_height: 852, $raw_user_agent: 'Mozilla/5.0 (invented)',
};
const URL_WITH_ALL = `${ORIGIN}/transakcje/${ID}?q=${encodeURIComponent(SEARCH)}&utm_source=Secret#frag-${ID2}`;

describe('§0 own capture: $pageview and $pageleave', () => {
  const page = {
    ...ENVELOPE,
    $current_url: URL_WITH_ALL, $host: 'localhost:3100', $pathname: `/transakcje/${ID}`,
    $referrer: `${ORIGIN}/transakcje?q=${encodeURIComponent(SEARCH)}`, $referring_domain: 'localhost:3100',
    title: `${MERCHANT} – FinHub`, $pageview_id: ID2, $prev_pageview_id: ID, $prev_pageview_pathname: `/transakcje/${ID2}`,
    $prev_pageview_duration: 12.5, navigation_type: 'pushState', $session_entry_url: URL_WITH_ALL,
    $session_entry_utm_source: 'Secret', $session_entry_pathname: `/transakcje/${ID}`, utm_source: 'Secret',
    $prev_pageview_max_scroll: 900, $prev_pageview_last_content: 1200, $search_query: SEARCH, nested: { merchant: MERCHANT },
  };
  it.each(['$pageview', '$pageleave'])('%s: URL properties are route templates with no query, nothing else of the page', (event) => {
    const result = scrubCaptured({ event, properties: page });
    expect(result).not.toBeNull();
    expect(result!.properties.$current_url).toBe('/transakcje/[id]');
    expect(result!.properties.$pathname).toBe('/transakcje/[id]');
    expect(result!.properties.$referrer).toBe('/transakcje');
    if ('$prev_pageview_pathname' in result!.properties) expect(result!.properties.$prev_pageview_pathname).toBe('/transakcje/[id]');
    for (const dropped of ['title', '$pageview_id', '$prev_pageview_id', '$session_entry_url', '$session_entry_utm_source', 'utm_source', 'nested', '$search_query', '$host']) {
      expect(result!.properties, `${event} keeps ${dropped}`).not.toHaveProperty(dropped);
    }
    expectNone(result!.properties);
  });
  it('a $pageview after a navigation to /transakcje/<uuid>?q=<text>: every URL key is the template', () => {
    const result = scrubCaptured({ event: '$pageview', properties: { $current_url: `${ORIGIN}/transakcje/${ID}?q=${MERCHANT}`, $pathname: `/transakcje/${ID}` } });
    expect(result!.properties).toEqual({ $current_url: '/transakcje/[id]', $pathname: '/transakcje/[id]' });
  });
  it('a merchant equal to a route segment, or holding a URL, cannot become a property value', () => {
    for (const title of ['transakcje', `${ORIGIN}/transakcje/${ID}?q=x`, '/wiecej/kategorie']) {
      const result = scrubCaptured({ event: '$pageview', properties: { title, $el_text: title, merchant: title } });
      expect(result!.properties, title).toEqual({});
    }
  });
  // Beyond the ACs (a campaign value is none of §0's never-sent kinds), against §0 „query values are dropped”; the same
  // path is seen live on app_opened, screen_viewed and $identify (e2e „#229 adversarial, beyond the ACs”).
  it.each(['$pageview', '$pageleave', '$web_vitals', '$dead_click', '$$heatmap'])('beyond the ACs — %s: person properties ($set_once) carry no query value', (event) => {
    // posthog-js puts the session entry's campaign values (from the URL's query) into $set_once once a person is identified
    // (`SessionPropsManager.getSetOnceProps`, `getInitialPersonPropsFromInfo`).
    const captured = {
      event,
      properties: { $current_url: URL_WITH_ALL, $heatmap_data: { [URL_WITH_ALL]: [{ x: 1, y: 2, target_fixed: false, type: 'click' }] } },
      $set_once: { $initial_current_url: URL_WITH_ALL, $initial_utm_source: 'Secret', utm_source: 'Secret', $initial_pathname: `/transakcje/${ID}` },
    };
    const result = scrubCaptured(captured);
    expectNone(result);
  });
});

describe('§0 own capture: $web_vitals — numbers only', () => {
  const metric = (name: string, value: number) => ({
    name, value, delta: value, id: `v5-1762400000000-${ID}`, rating: 'good', navigationType: 'navigate', timestamp: 1_762_400_000_000,
    $current_url: URL_WITH_ALL, navigationURL: URL_WITH_ALL, $session_id: ENVELOPE.$session_id, $window_id: ENVELOPE.$window_id,
    entries: [{ name: `${ORIGIN}/transakcje/${ID}`, element: `<span>${AMOUNT_TEXT}</span>`, url: `${ORIGIN}/_next/x?q=${SEARCH}` }],
    attribution: { element: `span.amount[data-id="${ID}"]`, url: `${ORIGIN}/transakcje/${ID}?q=${SEARCH}`, largestShiftTarget: `div#${MERCHANT}` },
  });
  it('the metrics keep their numbers; attribution, entries and the metric id go; URLs are templates', () => {
    const result = scrubCaptured({
      event: '$web_vitals',
      properties: {
        ...ENVELOPE, $current_url: URL_WITH_ALL,
        $web_vitals_LCP_value: 1234.5, $web_vitals_LCP_event: metric('LCP', 1234.5),
        $web_vitals_FCP_value: 600, $web_vitals_FCP_event: metric('FCP', 600),
        $web_vitals_CLS_value: 0.02, $web_vitals_CLS_event: metric('CLS', 0.02),
        $web_vitals_INP_value: Number.NaN, $web_vitals_INP_event: metric('INP', Number.NaN),
        $web_vitals_allowed_metrics: ['LCP', 'CLS', 'FCP', 'INP'], $pathname: `/transakcje/${ID}`,
      },
    });
    expect(result).not.toBeNull();
    const props = result!.properties;
    expect(props.$current_url).toBe('/transakcje/[id]');
    expect(props.$web_vitals_LCP_value).toBe(1234.5);
    expect(props.$web_vitals_FCP_value).toBe(600);
    expect(props.$web_vitals_CLS_value).toBe(0.02);
    expect(props).not.toHaveProperty('$web_vitals_INP_value');
    const lcp = props.$web_vitals_LCP_event as Record<string, unknown>;
    expect(lcp).toMatchObject({ name: 'LCP', value: 1234.5 });
    for (const dropped of ['attribution', 'entries', 'id']) expect(lcp, dropped).not.toHaveProperty(dropped);
    for (const [key, value] of Object.entries(props)) {
      if (key.startsWith('$web_vitals_') && key.endsWith('_value')) expect(typeof value, key).toBe('number');
    }
    expectNone(props);
  });
});

describe('§0 own capture: $dead_click — an element keeps only its tag and position', () => {
  const element = (tag: string, n: number) => ({
    tag_name: tag, nth_child: n, nth_of_type: n, $el_text: AMOUNT_TEXT, attr__class: `amount ${MERCHANT}`,
    attr__href: `/transakcje/${ID}?q=${SEARCH}`, 'attr__data-testid': `row-${ID}`, attr__id: ID, classes: ['amount'], attr__style: 'x',
    href: `/transakcje/${ID}`, text: MERCHANT, order: 0,
  });
  it('an element whose text is an amount, inside a dead click: no text, no attribute value, no chain with either', () => {
    const result = scrubCaptured({
      event: '$dead_click',
      properties: {
        ...ENVELOPE, $current_url: URL_WITH_ALL, $pathname: `/transakcje/${ID}`, $event_type: 'click', $ce_version: 1,
        $elements: [element('span', 2), element('button', 1), element('main', 1)],
        $elements_chain: `span.amount:text="${AMOUNT_TEXT}"nth-child="2"nth-of-type="2";button:attr__href="/transakcje/${ID}"nth-child="1"nth-of-type="1"`,
        $el_text: AMOUNT_TEXT, $external_click_url: `https://evil.example/${ID}`, $selected_content: MERCHANT,
        $dead_click_scroll_delay_ms: 2501, $dead_click_absolute_delay_ms: 2501, $dead_click_absolute_timeout: true,
        $dead_click_event_timestamp: 1_762_400_000_000, $dead_click_selection_changed_timeout: false,
      },
    });
    expect(result).not.toBeNull();
    const props = result!.properties;
    expect(props.$current_url).toBe('/transakcje/[id]');
    expect(props.$elements).toEqual([
      { tag_name: 'span', nth_child: 2, nth_of_type: 2 }, { tag_name: 'button', nth_child: 1, nth_of_type: 1 }, { tag_name: 'main', nth_child: 1, nth_of_type: 1 },
    ]);
    if ('$elements_chain' in props) expect(props.$elements_chain).toMatch(/^([a-z][a-z0-9-]*:nth-child="\d+"nth-of-type="\d+";?)+$/);
    for (const dropped of ['$el_text', '$external_click_url', '$selected_content']) expect(props, dropped).not.toHaveProperty(dropped);
    for (const [key, value] of Object.entries(props)) {
      if (key.startsWith('$dead_click_')) expect(['number', 'boolean'], key).toContain(typeof value);
    }
    expectNone(props, ['amount', 'evil']);
  });
  it('a masked chain (tag and position only) is kept as it is', () => {
    const chain = 'span:nth-child="2"nth-of-type="1";div:nth-child="1"nth-of-type="1"';
    expect(scrubCaptured({ event: '$dead_click', properties: { $elements_chain: chain } })!.properties.$elements_chain).toBe(chain);
  });
});

describe('§0 own capture: $$heatmap — coordinates by route template', () => {
  it('two pages with ids become one route key; a foreign page is other; points keep only x, y, fixed and type (rage clicks included)', () => {
    const point = (x: number, type: string) => ({ x, y: x + 1, target_fixed: false, type, $el_text: AMOUNT_TEXT, selector: `#${ID}` });
    const result = scrubCaptured({
      event: '$$heatmap',
      properties: {
        ...ENVELOPE, $current_url: URL_WITH_ALL,
        $heatmap_data: {
          [`${ORIGIN}/transakcje/${ID}?q=${SEARCH}`]: [point(10, 'click'), point(11, 'rageclick')],
          [`${ORIGIN}/transakcje/${ID2}`]: [point(20, 'deadclick')],
          [`https://${ID}.evil.example/${MERCHANT}`]: [point(30, 'click')],
          [`${ORIGIN}/wiecej`]: [{ x: 1, y: 1, target_fixed: true, type: 'scroll' }],
        },
      },
    });
    expect(result).not.toBeNull();
    const data = result!.properties.$heatmap_data as Record<string, unknown[]>;
    expect(Object.keys(data).sort()).toEqual(['/transakcje/[id]', 'other']);
    expect(data['/transakcje/[id]']).toEqual([
      { x: 10, y: 11, target_fixed: false, type: 'click' }, { x: 11, y: 12, target_fixed: false, type: 'rageclick' }, { x: 20, y: 21, target_fixed: false, type: 'deadclick' },
    ]);
    expectNone(result!.properties, ['evil', 'selector']);
  });
  it('a heatmap whose keys are not strings of the app, or with prototype keys, leaks nothing and pollutes nothing', () => {
    const data = JSON.parse(`{"__proto__": [{"x":1,"y":1,"target_fixed":false,"type":"click"}], "constructor": [{"x":2,"y":2,"target_fixed":false,"type":"click"}]}`);
    const result = scrubCaptured({ event: '$$heatmap', properties: { $heatmap_data: data } });
    expect(({} as Record<string, unknown>).x).toBeUndefined();
    if (result !== null) expect(Object.keys(result.properties.$heatmap_data as object)).toEqual(['other']);
  });
});

describe('§0 own capture: nothing outside the five passes, whatever it carries', () => {
  it.each(['$rageclick', '$autocapture', '$snapshot', '$exception', '$dead_swipe', '$feature_flag_called', '$survey_shown', '$web_vitals_v2', '$$heatmaps', '$pageview_v2', '$set'])('%s is dropped', (event) => {
    expect(scrubCaptured({ event, properties: { $el_text: MERCHANT, $current_url: URL_WITH_ALL } })).toBeNull();
  });
});
