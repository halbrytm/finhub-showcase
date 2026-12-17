/** Step 0.0, §9 baseline. Opt-in ONLY through its own config and an external absolute directory.
 * Run commands and the complete state inventory/limitations: standard-baseline-report.md.
 * No masks except the enrolment QR and generated key: both are random local GoTrue values.
 */
import { expect, test, type Browser, type Locator, type Page, type TestInfo } from '@playwright/test';
import {
  STATE_PATHS, addDays, bankRow, cashRow, category, categoryScreen, choose, connect, fixtures,
  gotoHydrated, longPress, passwordStepThroughUi, resetHousehold, row, seedSavingsFrames,
  sessionCookies, storageState,
} from './_support';
import { seedBudgetItemFrame } from './_support/budget-item';
import { seedPlanFrame } from './_support/plan';
import { clearSyncScreens, partFailure, screenBank, screenOutcome, screenRun } from './_support/sync-screens';
import { atBaselineTime, BASELINE_DAY as DAY, BASELINE_MONTH as MONTH, BASELINE_NOW as NOW, baselineDirectory } from './_support/standard-baseline';

const enabled = !!baselineDirectory();
test.skip(!enabled, 'FINHUB_BASELINE_DIR must be an absolute directory outside the repository');
test.beforeEach(async ({}, info) => {
  test.skip(!info.config.configFile?.endsWith('standard-baseline.playwright.config.ts'), 'requires its clocked config');
});
test.use({ storageState: STATE_PATHS.member, locale: 'pl-PL', timezoneId: 'Europe/Warsaw' });
const sql = connect();
test.afterAll(async () => { await sql.end(); });
test.beforeEach(async ({ page }) => {
  await resetHousehold();
  await page.clock.setFixedTime(new Date(NOW));
  // Names and dates in the shared setup are intentionally random; keep its IDs and relationships,
  // but give all visible data invented, fixed labels. No real data or external requests.
  const f = fixtures();
  await sql`update public.bank_connections set institution_name='Lazur', last_successful_sync_at=${NOW}`;
  await sql`update public.accounts set name='Konto domowe'`;
  await sql`update public.merchant_categories set merchant_key='sklep-testowy' where id=${f.ids.merchant_categories!}`;
  await sql`update public.merchant_settings set merchant_key='sklep-testowy'`;
  await sql`update public.categories set name='Inne wydatki' where id=${f.ids.categories!}`;
  await sql`update public.transactions set merchant_display='Archiwalny zakup', description_raw='Zakup testowy'`;
  await sql`update public.balances set fetched_at=${NOW}`;
  await sql`update public.sync_runs set started_at=${NOW}, finished_at=${NOW}`;
});

async function shot(page: Page, name: string, options: { fullPage?: boolean; mask?: Locator[] } = {}) {
  await page.evaluate(async () => { await document.fonts.ready; });
  if (name !== 'B6-not-found') await expect(page.getByRole('heading', { name: 'Nie ma takiej strony' })).toHaveCount(0);
  // Clear mouse hover/focus where the state does not explicitly request it; callers blur fields themselves.
  // Soft: one differing state must not hide the states after it in the same group (step 0.1, 2026-11-08:
  // four diffs stopped their groups and the later frames were never compared).
  await expect.soft(page).toHaveScreenshot(`${name}.png`, { animations: 'disabled', caret: 'hide', ...options });
}
const open = gotoHydrated;
const phone = (name: string, fn: (args: { page: Page; browser: Browser }, info: TestInfo) => Promise<void>) => test(name, async ({ page, browser }, info) => {
  test.skip(info.project.name !== 'webkit-iphone', 'B1–B3/B5–B6 use the phone');
  await fn({ page, browser }, info);
});
async function seedRows() {
  return atBaselineTime(async () => {
    const food = await category(sql, 'Zakupy spożywcze', { group: 'codzienne' });
    const gift = await category(sql, 'Upominki', { group: 'osobiste' });
    const plain = await bankRow(sql, 'Sklep Zielony', { categoryId: food, categorySource: 'import', amount: 24850 });
    const uncategorised = await bankRow(sql, 'Kawiarnia Rano', { amount: 2590, date: addDays(DAY, -1) });
    const pending = await bankRow(sql, 'Stacja Paliw', { status: 'HOLD', amount: 12000, date: addDays(DAY, -2) });
    const split = await bankRow(sql, 'Market Rodzinny', { categoryId: food, amount: 30000, date: addDays(DAY, -3) });
    await sql`insert into public.transaction_split_parts(transaction_id,category_id,amount_minor) values (${split},${gift},10000)`;
    await bankRow(sql, 'Zakup wcześniejszy', { date: addDays(DAY, -10), categoryId: food });
    const cash = await cashRow(sql, 'Zakup gotówkowy', { categoryId: food });
    await sql`insert into public.member_seen(user_id,baseline,seen_at) values (${fixtures().member.id},${addDays(DAY,-1)+'T00:00:00Z'},${addDays(DAY,-1)+'T01:00:00Z'}) on conflict(user_id) do update set baseline=excluded.baseline,seen_at=excluded.seen_at`;
    await sql`update public.transactions set inserted_at=${NOW}`;
    return { food, gift, plain, uncategorised, pending, split, cash };
  });
}
async function finger(page: Page, label: string, release = false) {
  const target = row(page, label); await target.scrollIntoViewIfNeeded();
  await target.evaluate(el => { el.setPointerCapture = () => {}; });
  for (const [type, x] of [['pointerdown', 80], ['pointermove', 130], ['pointermove', 180], ...(release ? [['pointerup', 180]] : [])] as [string, number][]) {
    await target.evaluate((el, e) => el.dispatchEvent(new PointerEvent(e.type, { bubbles: true, isPrimary: true, button: 0, pointerId: 12, pointerType: 'touch', clientX: e.x, clientY: 300 })), { type, x });
  }
}

phone('B1 list, details and edit routes', async ({ page }) => {
  const f = await seedRows();
  await open(page, `/transakcje?miesiac=${MONTH}`); await shot(page, 'B1-list-full', { fullPage: true });
  // The same fixture deliberately includes new, pending, split and uncategorised rows together.
  await expect(row(page, 'Stacja Paliw')).toBeVisible();
  await shot(page, 'B1-list-mixed', { fullPage: true });
  await open(page, '/transakcje?q=Sklep'); await shot(page, 'B1-list-searching');
  await open(page, '/transakcje?bez=1'); await shot(page, 'B1-list-filtered');
  await open(page, `/transakcje?miesiac=${MONTH}`);
  await longPress(row(page, 'Sklep Zielony')); await shot(page, 'B1-list-selection');
  for (const [id, name] of [[f.plain, 'plain'], [f.uncategorised, 'uncategorised']] as const) {
    await open(page, `/transakcje/${id}`); await expect(page.locator('[data-details-title]')).toBeVisible();
    await shot(page, `B1-details-${name}`, { fullPage: true });
  }
  for (const [path, name] of [[`/transakcje/${f.plain}/podziel`, 'podziel'], [`/transakcje/${f.plain}/polacz`, 'polacz'], [`/transakcje/${f.cash}/edytuj`, 'edytuj'], ['/transakcje/filtry', 'filtry'], ['/transakcje/filtry/kategorie', 'category-filter']] as const) {
    await open(page, path); await shot(page, `B1-${name}`, { fullPage: true });
  }
  await open(page, `/transakcje/${f.uncategorised}`);
  await page.locator('[data-category-badge]').click(); await expect(categoryScreen(page)).toBeVisible();
  await shot(page, 'B1-category-screen', { fullPage: true });
});

phone('B1 split actions in today’s menu and Przypnij', async ({ page }) => {
  const f = await atBaselineTime(() => seedBudgetItemFrame(sql));
  const split = f.framePieces.Decathlon!;
  await sql.begin(async tx => {
    await tx`set local session_replication_role=replica`;
    await tx`update public.transaction_split_parts set updated_at=${NOW}`;
  });
  await open(page, `/transakcje/${split}`);
  const unpinned = page.getByRole('button', { name: /Budżet: Żywność i chemia/ });
  const pinned = page.getByRole('button', { name: /Budżet: Podróże i wakacje/ });
  // Current code has a separate menu below the parts. These baseline shots preserve it; the requested
  // inline Expand/mid-opening states do not exist yet (S5), and are not claimed by these names.
  await unpinned.click(); await expect(page.locator('[data-piece-menu]')).toBeVisible();
  await shot(page, 'B1-split-current-unpinned-menu', { fullPage: true });
  await page.locator('[data-budget-flag]').click();
  await expect(page.locator('[data-piece-menu]')).toHaveCount(0);
  await unpinned.click(); await expect(page.locator('[data-budget-unflag]')).toBeVisible();
  await shot(page, 'B1-split-current-one-off-menu', { fullPage: true });
  await pinned.click(); await expect(page.locator('[data-budget-unpin]')).toBeVisible();
  await shot(page, 'B1-split-current-pinned-menu', { fullPage: true });
  await open(page, `/transakcje/${f.pickerTx}/przypnij`); await shot(page, 'B1-przypnij', { fullPage: true });
});

phone('B1 comment sheet and toasts; B2 header, cards, day lists, earlier and swipe', async ({ page }) => {
  const f = await seedRows();
  await atBaselineTime(() => seedSavingsFrames(sql));
  await open(page, '/'); await shot(page, 'B2-header'); await shot(page, 'B2-day-lists', { fullPage: true });
  await page.locator('[data-card="konta"]').scrollIntoViewIfNeeded(); await shot(page, 'B2-konta');
  await page.locator('[data-track="home-savings"]').scrollIntoViewIfNeeded(); await shot(page, 'B2-savings-card');
  // Standard S.1 (brief item 4): „wcześniej” is the Expand primitive, whose panel id is generated; reach the panel through
  // the trigger's own aria-controls.
  const earlier = page.getByRole('button', { name: /z wcześniejszych dni/ });
  await earlier.click(); await expect(earlier).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator(`[id="${await earlier.getAttribute('aria-controls')}"]`)).toBeVisible();
  await shot(page, 'B2-earlier-expanded', { fullPage: true });
  await finger(page, 'Sklep Zielony'); await shot(page, 'B2-swipe-midway');
  await open(page, '/'); await finger(page, 'Sklep Zielony', true);
  await expect(page.getByText('Oznaczono jako widziane.')).toBeVisible(); await shot(page, 'B1-toast-widziane');
  await open(page, `/transakcje/${f.uncategorised}`); await page.locator('[data-category-badge]').click();
  await choose(categoryScreen(page), 'Zakupy spożywcze');
  await expect(page.getByRole('button', { name: 'Cofnij', exact: true })).toBeVisible(); await shot(page, 'B1-toast-category-pick');
  await open(page, '/');
  await page.route('**/*', async route => {
    if (route.request().method() === 'POST' && route.request().headers()['next-action']) await route.abort('failed');
    else await route.continue();
  });
  await finger(page, 'Stacja Paliw', true);
  await expect(page.getByRole('alert').filter({ hasText: /Nie udało/ })).toBeVisible();
  await shot(page, 'B1-toast-failed-save');
  await page.unroute('**/*');
  await open(page, '/');
  // A left swipe opens the actual sheet; no substitute DOM is drawn.
  const target = row(page, 'Kawiarnia Rano'); await target.scrollIntoViewIfNeeded();
  await target.evaluate(el => { el.setPointerCapture = () => {}; });
  for (const [type, x] of [['pointerdown', 300], ['pointermove', 240], ['pointermove', 180], ['pointerup', 180]] as const) {
    await target.evaluate((el, e) => el.dispatchEvent(new PointerEvent(e.type, { bubbles: true, isPrimary: true, button: 0, pointerId: 13, pointerType: 'touch', clientX: e.x, clientY: 300 })), { type, x });
  }
  await expect(page.getByRole('dialog', { name: 'Komentarz' })).toBeVisible(); await shot(page, 'B1-comment-sheet');
});

phone('B2 sync banners and B5 sync problem', async ({ page }) => {
  await clearSyncScreens(sql);
  const yesterday = `${addDays(DAY,-1)}T20:00:00+01:00`;
  const m = await screenBank(sql, 'Lazur', yesterday);
  await screenRun(sql, yesterday, [screenOutcome(m)]);
  const failed = [partFailure(m, 1, 'transactions')];
  await screenRun(sql, `${DAY}T05:00:10+01:00`, [screenOutcome(m, failed)], 'failed');
  await open(page, '/');
  await expect(page.getByTestId('banner-detail')).toContainText('Nic nie musisz robić.');
  await shot(page, 'B2-sync-nothing');
  // Three distinct schedule slots, as in the existing sync-screen fixture scenarios.
  await sql`delete from public.sync_runs`;
  await sql`delete from public.connection_accesses`;
  await screenRun(sql, `${addDays(DAY,-2)}T20:00:00+01:00`, [screenOutcome(m)]);
  for (const at of [`${addDays(DAY,-1)}T13:00:10+01:00`,`${addDays(DAY,-1)}T20:00:10+01:00`,`${DAY}T07:00:10+01:00`]) await screenRun(sql, at, [screenOutcome(m, failed)], 'failed');
  await open(page, '/');
  await expect(page.getByTestId('banner-detail')).toContainText('Zgłoś do sprawdzenia.');
  await shot(page, 'B2-sync-check');
  const iskra = await screenBank(sql, 'Iskra Bank', null, []);
  await screenRun(sql, `${DAY}T07:10:00+01:00`, [screenOutcome(m, failed), screenOutcome(iskra, [{endpoint:'/accounts',error_code:'no_accounts'}])], 'failed');
  await open(page, '/');
  await expect(page.getByTestId('banner-detail').first()).toContainText('Połącz konta w panelu Enable Banking');
  await shot(page, 'B2-sync-act');
  await open(page, '/wiecej'); await shot(page, 'B5-wiecej-sync-problem', { fullPage: true });
  await open(page, '/wiecej/polaczenia'); await shot(page, 'B5-polaczenia', { fullPage: true });
  // Consent is coalesced away while the same bank has a sync failure: seed its own reachable state.
  await clearSyncScreens(sql);
  const consent = await screenBank(sql, 'Lazur', NOW, ['current'], addDays(DAY,3)+'T12:00:00Z');
  await screenRun(sql, `${DAY}T07:00:00+01:00`, [screenOutcome(consent)]);
  await open(page, '/'); await expect(page.locator('[data-banner-kind="consent"]').first()).toBeVisible(); await shot(page, 'B2-consent');
  await sql`delete from public.sync_runs`;
  await sql`update public.bank_connections set last_successful_sync_at=${addDays(DAY,-4)+'T12:00:00Z'}`;
  await open(page, '/'); await expect(page.locator('[data-banner-kind="stale"]').first()).toBeVisible(); await shot(page, 'B2-red-one-liner');
});

phone('B3 flow, close sheets, budget, items, form and savings', async ({ page }) => {
  const f = await atBaselineTime(() => seedBudgetItemFrame(sql));
  const previous = addDays(`${MONTH}-01`, -1).slice(0,7);
  await atBaselineTime(() => bankRow(sql, 'Zakup bez kategorii', { date: `${previous}-12` }));
  // More than five expense categories are needed to expose Pozostałe on Przepływ.
  await open(page, `/miesiac?miesiac=${MONTH}`); await shot(page, 'B3-przeplyw-current', { fullPage: true });
  await page.getByRole('button', { name: /Pozostałe kategorie/ }).click(); await shot(page, 'B3-pozostale-expanded', { fullPage: true });
  await open(page, `/miesiac?miesiac=${previous}`); await shot(page, 'B3-previous-to-close', { fullPage: true });
  await page.getByRole('button', { name: /^Zamknij / }).click(); await expect(page.getByRole('dialog')).toBeVisible();
  await shot(page, 'B3-close-despite-gaps');
  await page.getByRole('button', { name: 'Zamknij mimo to', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0); await expect(page.getByRole('button', { name: /^Odblokuj/ }).first()).toBeVisible();
  // The database timestamps a close with its own clock. Normalize only the invented fixture's date.
  await sql`update public.closed_months set closed_at=${NOW}`;
  await open(page, `/miesiac?miesiac=${previous}`); await shot(page, 'B3-closed-banner');
  await page.getByRole('button', { name: /^Odblokuj/ }).first().click(); await expect(page.getByRole('dialog')).toBeVisible(); await shot(page, 'B3-unlock-sheet');
  await open(page, `/miesiac/budzet?miesiac=${MONTH}`); await shot(page, 'B3-budget-list', { fullPage: true });
  await open(page, `/miesiac/budzet/pozycja/${f.id}?miesiac=${MONTH}`); await shot(page, 'B3-item-progress', { fullPage: true });
  await sql`update public.budget_item_payments set amount_minor=100 where item_id=${f.id}`;
  await open(page, `/miesiac/budzet/pozycja/${f.id}?miesiac=${MONTH}`); await shot(page, 'B3-item-over-plan', { fullPage: true });
  const [income] = await sql<{id:string}[]>`select id from public.budget_items where name='Rozliczenie ogrzewania'`;
  await open(page, `/miesiac/budzet/pozycja/${income!.id}?miesiac=${MONTH}`); await shot(page, 'B3-item-inflow-above-plan', { fullPage: true });
  await open(page, `/miesiac/budzet/pozycja/${f.id}/edytuj?miesiac=${MONTH}`);
  await expect(page.locator('[data-item-refunds]')).toBeVisible(); await shot(page, 'B3-item-form-refunds', { fullPage: true });
  await page.getByLabel('NAZWA', { exact: true }).fill(''); await page.getByRole('button', { name: 'Zapisz pozycję', exact: true }).click();
  await expect(page.locator('#item-name-error')).toBeVisible(); await shot(page, 'B3-item-form-error', { fullPage: true });
  const savings = await atBaselineTime(() => seedSavingsFrames(sql));
  await open(page, '/oszczednosci'); await shot(page, 'B3-oszczednosci', { fullPage: true });
  await open(page, `/oszczednosci/${savings.bonds}`); await shot(page, 'B3-savings-position', { fullPage: true });
});

// B4 runs on both existing projects: mobile scrolling grid and the 1440 × 900 laptop.
test('B4 plan grid: hover, editor, toast, panel, dialog', async ({ page }, info) => {
  const f = await atBaselineTime(() => seedPlanFrame(sql));
  await open(page, `/plan/${f.year}`); await expect(page.getByRole('grid')).toBeVisible();
  const cell = page.locator(`[data-row="line:${f.cats.food}"][data-month="1"]`);
  if (info.project.name === 'webkit-desktop-planning') await cell.hover();
  else await cell.scrollIntoViewIfNeeded();
  await shot(page, 'B4-grid-hover');
  await cell.dblclick(); const field = page.getByRole('textbox', { name: 'Sty: kwota' });
  await expect(field).toBeVisible(); await field.fill('3100'); await shot(page, 'B4-cell-editing');
  await field.press('Enter'); await expect(cell).toHaveText('−3 100');
  if (info.project.name === 'webkit-desktop-planning') {
    await cell.click(); const handle = cell.locator('[role="presentation"]');
    const a = (await handle.boundingBox())!;
    const next = page.locator(`[data-row="line:${f.cats.food}"][data-month="2"]`);
    const b = (await next.boundingBox())!;
    await page.mouse.move(a.x+a.width/2,a.y+a.height/2); await page.mouse.down();
    await page.mouse.move(b.x+b.width/2,b.y+b.height/2,{steps:10}); await page.mouse.up();
    await expect(page.getByRole('status')).toBeVisible(); await shot(page, 'B4-toast');
  } else {
    await page.route('**/*', async route => {
      if (route.request().method() === 'POST' && route.request().headers()['next-action']) await route.abort('failed');
      else await route.continue();
    });
    await cell.tap(); await field.fill('3200'); await field.press('Enter');
    await expect(page.getByRole('alert').filter({ hasText:'Nie zapisano' })).toBeVisible(); await shot(page, 'B4-toast-failed-save');
    await page.unroute('**/*');
  }
  await page.getByRole('button', { name:'Ustawienia: Żywność i chemia', exact:true }).click();
  await expect(page.getByRole('dialog')).toBeVisible(); await shot(page, 'B4-side-panel');
  await page.getByRole('dialog').getByRole('button', { name:'Zamknij',exact:true }).click();
  await page.locator('[data-track="plan-approve"]').click(); await expect(page.getByRole('dialog')).toBeVisible(); await shot(page, 'B4-dialog');
});

phone('B5 settings, cash refusal, balance forms, deletion and undo', async ({ page }) => {
  await seedRows();
  for (const [path,name] of [['powiadomienia','powiadomienia'],['kategorie','kategorie'],['sprzedawcy','sprzedawcy'],['aktualizacja-salda','balance-list'],['aktualizacja-salda/nowa','balance-new']] as const) {
    await open(page, `/wiecej/${path}`); await shot(page, `B5-${name}`, { fullPage:true });
  }
  await open(page, '/wiecej/gotowka'); await page.getByRole('button', { name: /Zapisz/ }).click();
  await expect(page.getByRole('alert').first()).toBeVisible(); await shot(page, 'B5-cash-error', { fullPage:true });
  const [item] = await sql<{id:string}[]>`select id from public.manual_items where name='Kredyt hipoteczny'`;
  await sql`insert into public.manual_balances(item_id,as_of,amount_minor,entered_by) values (${item!.id},${addDays(DAY,-1)},41000000,${fixtures().member.id})`;
  await open(page, `/wiecej/aktualizacja-salda/${item!.id}`);
  await page.getByRole('button', { name:/^Edytuj wpis z/ }).click();
  await expect(page.getByTestId('manual-edit-bar')).toBeVisible();
  await shot(page, 'B5-balance-edit', { fullPage:true });
  await page.getByRole('button', { name:/^Usuń wpis z/ }).click(); await expect(page.getByRole('dialog')).toBeVisible(); await shot(page, 'B5-delete-sheet');
  await page.getByRole('dialog').getByRole('button', { name:'Usuń',exact:true }).click();
  await expect(page.getByRole('button', { name:'Cofnij',exact:true })).toBeVisible(); await shot(page, 'B5-cofnij-toast');
  await page.getByRole('button', { name:'Cofnij',exact:true }).click(); await expect(page.getByRole('button', { name:/^Usuń wpis z/ })).toBeVisible();
});

phone('B6 login, code, enrolment, refusal and not-found', async ({ page, browser }) => {
  await page.context().clearCookies();
  await open(page, '/login'); await shot(page, 'B6-login');
  await passwordStepThroughUi(page); await expect(page.getByRole('heading', { name:'Kod weryfikacyjny' })).toBeVisible(); await shot(page, 'B6-kod');
  await page.context().clearCookies(); await passwordStepThroughUi(page,'newMember');
  await expect(page.getByRole('button', { name:'Kopiuj klucz' })).toBeVisible();
  await shot(page, 'B6-wlacz-kod', { fullPage:true, mask:[page.locator('.copyable'),page.locator('img[src^="data:image/svg+xml"]')] });
  await page.context().clearCookies();
  // Real local GoTrue clock for TOTP; the new browser page's display clock stays pinned.
  const context = await browser.newContext({ storageState:storageState(await sessionCookies('outsider')),locale:'pl-PL',timezoneId:'Europe/Warsaw',viewport:{width:390,height:852},deviceScaleFactor:3,isMobile:true,hasTouch:true });
  try {
    const p = await context.newPage(); await p.clock.setFixedTime(new Date(NOW));
    await open(p,'/'); await expect(p.getByRole('heading', {name:'Brak dostępu do tego gospodarstwa'})).toBeVisible(); await shot(p,'B6-brak-dostepu');
  } finally { await context.close(); }
  await page.context().addCookies(JSON.parse(await (await import('node:fs/promises')).readFile(STATE_PATHS.member,'utf8')).cookies);
  await open(page,'/transakcje/00000000-0000-4000-8000-000000000000');
  await expect(page.getByRole('heading',{name:'Nie ma takiej strony'})).toBeVisible(); await shot(page,'B6-not-found');
  await sql`revoke select on public.accounts from authenticated`;
  try {
    await open(page, '/transakcje');
    await expect(page.locator('p[role=alert]')).toHaveText('Brak połączenia z serwerem');
    await expect(page.getByRole('button', { name:'Spróbuj ponownie',exact:true })).toBeVisible();
    await shot(page, 'B6-error-screen');
  } finally { await sql`grant select on public.accounts to authenticated`; }
});
