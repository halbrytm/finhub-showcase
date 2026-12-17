// Screenshots of built screens for the frame-fidelity check (/cto ↔ /pm-cpo, 2026-10-06): each file is named
// <frame>-<pen.dev node id>-<screen>. Runs only with FINHUB_SHOT_DIR set; skipped in the normal suite.
// `FINHUB_SHOT_DIR=<dir> npx playwright test tests/e2e/screens.shots.spec.ts`
import { expect, test, type Page } from "@playwright/test";
import postgres from "postgres";
import {
  DB_URL, STATE_PATHS, bankRow, category, fixtures, gotoHydrated, lastDayOf, longPress, monthsBack, passwordStepThroughUi,
  resetHousehold, row as listRow, seedSavingsFrames, setClosed, warsawToday,
} from "./_support";

const sql = postgres(DB_URL, { prepare: false });
const OUT = process.env["FINHUB_SHOT_DIR"] ?? "";
test.skip(OUT === "", "set FINHUB_SHOT_DIR to take the fidelity screenshots");
// As the owner's phone: a native date input draws in the device locale, not the page's `lang`.
test.use({ locale: "pl-PL", timezoneId: "Europe/Warsaw", storageState: STATE_PATHS.member });
const ownBank = "PL12345678901234567890123456";
const ownSosna = "PL65432109876543210987654321";
const ids = {} as Record<string, string> & { upload: string; sosna: string; bank: string; raw: string; conn: string; kredyt: string };
const rows: string[] = [];

/** A viewport shot with `target` centred, so a row the fixed tab bar would cover in a full-page shot is in view. */
async function viewShot(page: Page, target: ReturnType<Page["locator"]>, name: string) {
  await page.waitForFunction(() => document.documentElement.dataset.hydrated === "1");
  await page.evaluate(async () => { await document.fonts.ready; });
  await target.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await page.screenshot({ path: `${OUT}/${name}.png` });
}

async function shot(page: Page, name: string) {
  // Hydrated and the web fonts in, instead of a fixed pause (#102).
  await page.waitForFunction(() => document.documentElement.dataset.hydrated === "1");
  await page.evaluate(async () => { await document.fonts.ready; });
  await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: true });
}

test.beforeAll(async () => {
  // Like every spec, from the shared fixture alone; the next file resets whatever these shots leave
  // (pairing_settings included), so running them never breaks the suite (#102).
  await resetHousehold();
  const f = fixtures();
  const [c] = await sql<{ id: string }[]>`insert into public.bank_connections
    (institution_name, eb_session_id, consent_valid_until, status)
    values ('Lazur', ${`invented-${crypto.randomUUID()}`}, '2030-01-01T00:00:00Z', 'active') returning id`;
  ids.conn = c!.id;
  const [b] = await sql<{ id: string }[]>`insert into public.accounts
    (connection_id, eb_account_uid, name, currency, kind, own_number)
    values (${ids.conn}, ${`invented-${crypto.randomUUID()}`}, 'eLazur', 'PLN', 'current', ${ownBank}) returning id`;
  ids.bank = b!.id;
  const [r] = await sql<{ id: string }[]>`insert into public.raw_payloads
    (connection_id, endpoint, page_index, payload, http_status)
    values (${ids.conn}, 'invented', 0, ${sql.json({ invented: true })}, 200) returning id`;
  ids.raw = r!.id;
  const [t] = await sql<{ id: string }[]>`insert into public.accounts
    (name, display_name, kind, currency, own_number)
    values ('Sosna Bank Maciek', 'Sosna Bank Maciek', 'savings', 'PLN', ${ownSosna}) returning id`;
  ids.sosna = t!.id;
  const [u] = await sql<{ id: string }[]>`insert into public.account_uploads
    (account_id, uploaded_by, rows_added, rows_present, newest_booking_date, oldest_resolved_date,
     balance_minor, balance_as_of, file)
    values (${ids.sosna}, ${f.member.id}, 6, 37, '2026-09-30', '2026-01-02', 6240000, '2026-09-30',
      ${Buffer.from("invented", "utf8")}) returning id`;
  ids.upload = u!.id;
  await sql`update public.pairing_settings set enabled = false, window_days = 4`;

  const items = await sql<{ id: string; name: string }[]>`select id, name from public.manual_items`;
  const by = (n: string) => items.find((i) => i.name === n)!.id;
  ids.kredyt = by("Kredyt hipoteczny");
  const bal = [
    [by("Kredyt hipoteczny"), "2026-07-31", 41442000], [by("Kredyt hipoteczny"), "2026-08-31", 41230000],
    [by("Obligacje skarbowe"), "2026-07-31", 6800000],
    [by("WrzosBank EKO"), "2026-09-30", 215000],
  ] as const;
  for (const [item, asOf, amount] of bal) {
    await sql`insert into public.manual_balances (item_id, as_of, amount_minor, entered_by)
      values (${item}, ${asOf}, ${amount}, ${f.member.id})`;
  }
});

async function tx(label: string, acc: "bank" | "sosna", dir: "DBIT" | "CRDT", day: string, cp: string | null) {
  const [x] = acc === "sosna"
    ? await sql<{ id: string }[]>`insert into public.transactions
      (origin, upload_id, account_id, entry_reference, booking_date, transaction_date_resolved, status,
       amount_minor, currency, direction, merchant_display, counterparty_number)
      values ('upload', ${ids.upload}, ${ids.sosna}, ${crypto.randomUUID()}, ${day}, ${day}, 'BOOK',
        100000, 'PLN', ${dir}, ${label}, ${cp}) returning id`
    : await sql<{ id: string }[]>`insert into public.transactions
      (account_id, entry_reference, booking_date, transaction_date_resolved, status,
       amount_minor, currency, direction, raw_payload_id, merchant_display, counterparty_number)
      values (${ids.bank}, ${crypto.randomUUID()}, ${day}, ${day}, 'BOOK',
        100000, 'PLN', ${dir}, ${ids.raw}, ${label}, ${cp}) returning id`;
  rows.push(x!.id);
  return x!.id;
}

test.afterAll(async () => { await sql.end(); });

test("fidelity shots", async ({ page }) => {
  test.setTimeout(180_000);

  await page.goto("/"); await shot(page, "E5-X7YdCW-home");
  await page.goto("/wiecej"); await shot(page, "E1-ugXw8-wiecej");
  await page.goto("/wiecej/gotowka");
  await page.getByLabel(/Kwota/).first().fill("48,00");
  await shot(page, "E2-gzJEn-gotowka");
  await page.goto("/wiecej/aktualizacja-salda"); await shot(page, "E3-LdOU1-aktualizacja");
  await page.goto(`/wiecej/aktualizacja-salda/${ids.kredyt}`);
  const amount = page.locator("input[inputmode='decimal']").first();
  await amount.fill("410150,00"); await amount.blur();
  await shot(page, "E4b-iPvQo-kredyt");
  await page.goto("/wiecej/aktualizacja-salda/nowa"); await shot(page, "SR8-bwBrn-nowa");
  await page.goto("/wiecej/polaczenia"); await shot(page, "T1-TYsXZ-polaczenia");

  // T4: a pair of 30.09, linked through the picker; T5/T6: 12.09 unpaired with two candidates.
  const credit = await tx("Wypłata z oszczędności", "bank", "CRDT", "2026-09-30", ownSosna);
  await tx("Przelew na rachunek", "sosna", "DBIT", "2026-09-30", null);
  const lonely = await tx("Przelew na rachunek", "sosna", "DBIT", "2026-09-12", ownBank);
  await tx("Wpływ", "bank", "CRDT", "2026-09-12", null);
  await tx("Wpływ", "bank", "CRDT", "2026-09-13", null);

  await page.goto(`/transakcje/${credit}/polacz`);
  await page.locator("[data-picker-link]").click();
  await expect(page.locator("[data-pair-section='paired']")).toBeVisible();
  await shot(page, "T4-HI8BC-paired-details");
  await page.goto(`/transakcje/${lonely}`); await shot(page, "T5-ucsaG-unpaired-details");
  await page.goto(`/transakcje/${lonely}/polacz`); await shot(page, "T6-x2WZE8-picker");
  await page.goto("/transakcje?miesiac=2026-09"); await shot(page, "T3-X8H33d-list");
});

test("fidelity shots K1-K3: the category screen", async ({ page }) => {
  test.setTimeout(180_000);
  const cats: [string, string][] = [
    ["Żywność i chemia domowa", "codzienne"], ["Jedzenie poza domem", "codzienne"], ["Codzienne wydatki - inne", "codzienne"],
    ["Czynsz i wynajem", "dom"], ["Prąd", "dom"], ["Gaz", "dom"], ["Remont i ogród", "dom"],
    ["Zdrowie i uroda", "osobiste"], ["Prezenty i wsparcie", "osobiste"], ["Odzież i obuwie", "osobiste"],
    ["TV, internet, telefon", "platnosci"], ["Art. dziecięce i zabawki", "dzieci"], ["Dzieci - zdrowie", "dzieci"],
    ["Paliwo", "auto"],
  ];
  const catIds: Record<string, string> = {};
  for (const [name, group] of cats) {
    const [c] = await sql<{ id: string }[]>`insert into public.categories (name, color_group)
      values (${name}, ${group}) on conflict do nothing returning id`;
    if (c) catIds[name] = c.id;
  }
  const frequent = ["Żywność i chemia domowa", "Jedzenie poza domem", "Zdrowie i uroda", "Prezenty i wsparcie",
    "TV, internet, telefon", "Art. dziecięce i zabawki", "Paliwo", "Odzież i obuwie"];
  const today = warsawToday();
  for (const [i, name] of frequent.entries()) {
    for (let k = 0; k < 8 - i; k++) {
      const [r] = await sql<{ id: string }[]>`insert into public.transactions
        (account_id, entry_reference, booking_date, transaction_date_resolved, status, amount_minor, currency,
         direction, raw_payload_id, merchant_display, category_id, category_source)
        values (${ids.bank}, ${crypto.randomUUID()}, ${today}, ${today}, 'BOOK', 1000, 'PLN', 'DBIT', ${ids.raw},
          ${`Invented ${name} ${k}`}, ${catIds[name] ?? null}, 'manual') returning id`;
      rows.push(r!.id);
    }
  }
  const [target] = await sql<{ id: string }[]>`insert into public.transactions
    (account_id, entry_reference, booking_date, transaction_date_resolved, status, amount_minor, currency,
     direction, raw_payload_id, merchant_display, description_raw, merchant_key, merchant_source)
    values (${ids.bank}, ${crypto.randomUUID()}, ${today}, ${today}, 'BOOK', 8640, 'PLN', 'DBIT', ${ids.raw},
      'ROSSMANN 123 WARSZAWA', ${`PŁATNOŚĆ KARTĄ ${today}`}, ${`invented-rossmann-${crypto.randomUUID().slice(0, 6)}`},
      'description') returning id`;
  rows.push(target!.id);

  await page.goto(`/transakcje/${target!.id}`);
  await page.getByRole("button", { name: "Zmień" }).first().click();
  const screen = page.getByRole("dialog");
  await expect(screen).toBeVisible();
  await shot(page, "K1-U7Elk-category-open");
  const search = screen.getByRole("searchbox").or(screen.locator("input[type='search'], input[type='text']")).first();
  await search.focus();
  await shot(page, "K3-e3j6r-category-search-focused");
  await search.fill("zdr");
  await shot(page, "K2-AlNTn-category-typed-zdr");
});

// P1–P7, the split (.ai/specs/2026-10-08-split-transaction.md), on the frames' own content: Lidl, 248,50 zł,
// 4.10.2026, Lazur; parts 158,50 Żywność / 60,00 Prezenty / 30,00 Zdrowie (/cto, 2026-10-09).
test("fidelity shots P1-P7: the split", async ({ page }) => {
  test.setTimeout(240_000);
  const names: [string, string][] = [
    ["Żywność i chemia domowa", "codzienne"], ["Jedzenie poza domem", "codzienne"], ["Codzienne wydatki - inne", "codzienne"],
    ["Czynsz i wynajem", "dom"], ["Prąd", "dom"], ["Gaz", "dom"], ["Remont i ogród", "dom"],
    ["Zdrowie i uroda", "osobiste"], ["Prezenty i wsparcie", "osobiste"], ["Odzież i obuwie", "osobiste"],
    ["TV, internet, telefon", "platnosci"], ["Art. dziecięce i zabawki", "dzieci"], ["Paliwo", "auto"],
  ];
  const cat: Record<string, string> = {};
  for (const [name, group] of names) {
    await sql`insert into public.categories (name, color_group) values (${name}, ${group}) on conflict do nothing`;
    const [c] = await sql<{ id: string }[]>`select id from public.categories where name = ${name}`;
    cat[name] = c!.id;
  }
  // Najczęstsze as P2b ranks it: Żywność first (it is in the split, so it drops out), then the frame's eight.
  const ranking = ["Żywność i chemia domowa", "Jedzenie poza domem", "Zdrowie i uroda", "Prezenty i wsparcie",
    "TV, internet, telefon", "Art. dziecięce i zabawki", "Paliwo", "Odzież i obuwie", "Czynsz i wynajem"];
  const today = warsawToday();
  for (const [i, name] of ranking.entries()) {
    for (let k = 0; k < 10 - i; k++) {
      const [r] = await sql<{ id: string }[]>`insert into public.transactions
        (account_id, entry_reference, booking_date, transaction_date_resolved, status, amount_minor, currency,
         direction, raw_payload_id, merchant_display, category_id, category_source)
        values (${ids.bank}, ${crypto.randomUUID()}, ${today}, ${today}, 'BOOK', 1000, 'PLN', 'DBIT', ${ids.raw},
          ${`Invented ${k}`}, ${cat[name]!}, 'manual') returning id`;
      rows.push(r!.id);
    }
  }
  const lidl = async () => {
    const [x] = await sql<{ id: string }[]>`insert into public.transactions
      (account_id, entry_reference, booking_date, transaction_date_resolved, status, amount_minor, currency,
       direction, raw_payload_id, merchant_display, description_raw, merchant_key, merchant_source,
       category_id, category_source)
      values (${ids.bank}, ${crypto.randomUUID()}, '2026-10-04', '2026-10-04', 'BOOK', 24850, 'PLN', 'DBIT',
        ${ids.raw}, 'Lidl', 'LIDL SP. Z O.O. WARSZAWA', ${`invented-lidl-${crypto.randomUUID().slice(0, 6)}`},
        'description', ${cat["Żywność i chemia domowa"]!}, 'merchant') returning id`;
    rows.push(x!.id);
    return x!.id;
  };
  const three = await lidl();
  const two = await lidl();

  await page.goto(`/transakcje/${three}`);
  await shot(page, "P1-DOaMJ-details-entry");
  await page.locator("[data-split-entry]").click();
  await expect(page.locator("[data-czesci-editor]")).toBeVisible();
  await shot(page, "P2-oaG6k-podziel-open");
  await page.locator("[data-editor-add]").click();
  await expect(page.getByRole("button", { name: "Prezenty i wsparcie" }).first()).toBeVisible();
  await shot(page, "P2b-ADbuP-part-category");
  await page.getByRole("button", { name: "Prezenty i wsparcie" }).first().click();
  const gift = page.getByLabel("Kwota części: Prezenty i wsparcie");
  await expect(gift).toBeVisible();
  await shot(page, "P2c-XII5V-new-row-empty");
  await gift.fill("60,00"); await gift.blur();
  await shot(page, "P3-LH6mb-two-parts");
  await page.locator("[data-editor-add]").click();
  await page.getByRole("button", { name: "Zdrowie i uroda" }).first().click();
  const health = page.getByLabel("Kwota części: Zdrowie i uroda");
  await health.fill("30");
  await shot(page, "P4-bYMUz-third-part-typing");
  await health.fill("30,00");
  await page.getByLabel("Usuń część: Zdrowie i uroda").click();
  await gift.fill("260,00");
  await shot(page, "P5-PpAXT-too-large");
  await gift.fill("60,00");
  await page.locator("[data-editor-add]").click();
  await page.getByRole("button", { name: "Zdrowie i uroda" }).first().click();
  await page.getByLabel("Kwota części: Zdrowie i uroda").fill("30,00");
  await page.locator("[data-editor-save]").click();
  await expect(page.locator("[data-split-card]")).toBeVisible();
  await shot(page, "P6-u8tj0-details-split");

  await page.goto(`/transakcje/${two}?edycja=czesci`); // CZĘŚCI 3.4: Podziel is the editor in place
  await page.locator("[data-editor-add]").click();
  await page.getByRole("button", { name: "Prezenty i wsparcie" }).first().click();
  await page.getByLabel("Kwota części: Prezenty i wsparcie").fill("60,00");
  await page.locator("[data-editor-save]").click();
  await expect(page.locator("[data-split-card]")).toBeVisible();
  await page.goto("/transakcje?miesiac=2026-10&q=lidl");
  await shot(page, "P7-J1hXgj-list-two-and-three");
  await page.goto(`/transakcje?miesiac=2026-10&q=lidl&kategoria=${cat["Prezenty i wsparcie"]!}`);
  await shot(page, "P7-J1hXgj-list-filtered-prezenty");
  await page.goto("/transakcje?miesiac=2026-10&q=lidl&widok=kategorie");
  await shot(page, "P7-J1hXgj-list-po-kategorii");
});

test("fidelity shots package 4: M1, M2 (Miesiąc), C1, C2 (comment in place), Home's seven days", async ({ page }) => {
  test.setTimeout(240_000);
  // Frame content (M2 `c7n0y`): five top expenses, „Pozostałe kategorie (14)” with Auto — paliwo first. July, so the
  // September rows of the other scenarios do not mix in; June gives the change lines.
  const cats: [string, string, number, number][] = [
    ["Wynagrodzenie", "przychody", -1120000, -1080000], ["Zwroty i inne wpływy", "przychody", -120000, -50000],
    ["Żywność i chemia domowa", "codzienne", 184260, 153020], ["Jedzenie poza domem", "codzienne", 68000, 82500],
    ["Zdrowie i uroda", "osobiste", 41035, 23000], ["Prezenty i wsparcie", "osobiste", 32000, 14500],
    ["TV, internet, telefon", "platnosci", 25990, 26990], ["Auto — paliwo", "auto", 31240, 30000],
    ["Ubrania i obuwie", "osobiste", 24800, 20000], ["Dzieci — zajęcia", "dzieci", 18000, 18000],
    ["Kultura i rozrywka", "rozrywka", 9650, 12000], ["Apteka", "codzienne", 6425, 5000],
    ...Array.from({ length: 9 }, (_, i): [string, string, number, number] => [`Inna kategoria ${i + 1}`, "neutral", 3766, 4000]),
  ];
  for (const [name, group, july, june] of cats) {
    await sql`insert into public.categories (name, color_group) values (${name}, ${group}) on conflict do nothing`;
    const [c] = await sql<{ id: string }[]>`select id from public.categories where name = ${name}`;
    for (const [day, amount] of [["2026-07-14", july], ["2026-06-14", june]] as const) {
      const [x] = await sql<{ id: string }[]>`insert into public.transactions
        (account_id, entry_reference, booking_date, transaction_date_resolved, status, amount_minor, currency,
         direction, raw_payload_id, merchant_display, category_id, category_source)
        values (${ids.bank}, ${crypto.randomUUID()}, ${day}, ${day}, 'BOOK', ${Math.abs(amount)}, 'PLN',
          ${amount < 0 ? "CRDT" : "DBIT"}, ${ids.raw}, ${`Invented ${name}`}, ${c!.id}, 'manual') returning id`;
      rows.push(x!.id);
    }
  }
  await page.goto("/miesiac?miesiac=2026-07");
  await shot(page, "M1-Li5wi-miesiac-lines");
  const gdzie = page.getByRole("heading", { name: "Gdzie idą pieniądze", exact: true }).locator("xpath=ancestor::section");
  await gdzie.getByRole("button", { name: /Pozostałe kategorie/ }).click();
  await shot(page, "M2-c7n0y-pozostale-open");
  // The pressed state on a member line (M2 draws it on „Ubrania i obuwie”) and on a top line (M1: „Zdrowie i uroda”).
  for (const [name, file] of [["Ubrania i obuwie", "M2-c7n0y-pressed-member"], ["Zdrowie i uroda", "M1-Li5wi-pressed-line"]] as const) {
    const box = (await gdzie.getByRole("link", { name: new RegExp(name) }).boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await shot(page, file);
    await page.mouse.up({ button: "left" });
    // The release is a tap: it navigates to the filtered list, which is itself worth seeing once.
    await page.waitForURL(/\/transakcje\?/);
    if (file.startsWith("M1")) await shot(page, "M1-Li5wi-tap-opens-transakcje");
    await page.goto("/miesiac?miesiac=2026-07");
    if (file.startsWith("M2")) await gdzie.getByRole("button", { name: /Pozostałe kategorie/ }).click();
  }

  // C1 both cards, C2 editing.
  const detail = async (label: string) => {
    const [x] = await sql<{ id: string }[]>`insert into public.transactions
      (account_id, entry_reference, booking_date, transaction_date_resolved, status, amount_minor, currency,
       direction, raw_payload_id, merchant_display) values (${ids.bank}, ${crypto.randomUUID()}, '2026-10-04',
       '2026-10-04', 'BOOK', 24850, 'PLN', 'DBIT', ${ids.raw}, ${label}) returning id`;
    rows.push(x!.id);
    return x!.id;
  };
  const empty = await detail("Lidl");
  const commented = await detail("Biedronka");
  await sql`insert into public.transaction_comments (transaction_id, body, updated_by)
    values (${commented}, 'Zakupy na urodziny Zosi — tort i balony', ${fixtures().member.id})`;
  await page.goto(`/transakcje/${empty}`);
  await shot(page, "C1-N845j-comment-empty");
  await page.goto(`/transakcje/${commented}`);
  await shot(page, "C1-N845j-comment-filled");
  await page.locator("[data-comment-card]").click();
  await expect(page.locator("[data-comment-field]")).toBeFocused();
  await shot(page, "C2-e2oiPp-comment-editing");

  // Home: today, yesterday and earlier days of the week with rows, one day of the week empty (no header).
  const warsaw = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Warsaw", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const back = (n: number) => new Date(Date.parse(`${warsaw}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);
  for (const [n, label, amount] of [[0, "Żabka", 1890], [1, "Orlen", 23450], [2, "Rossmann", 4599], [2, "Apteka Gemini", 3120],
    [4, "Netflix", 6000], [6, "Lidl", 18744]] as const) {
    const [x] = await sql<{ id: string }[]>`insert into public.transactions
      (account_id, entry_reference, booking_date, transaction_date_resolved, status, amount_minor, currency,
       direction, raw_payload_id, merchant_display) values (${ids.bank}, ${crypto.randomUUID()}, ${back(n)}, ${back(n)},
       'BOOK', ${amount}, 'PLN', 'DBIT', ${ids.raw}, ${label}) returning id`;
    rows.push(x!.id);
  }
  await page.goto("/");
  await shot(page, "H7-noframe-home-seven-days");
});

test("fidelity shots #99: the pressed state (§4.7)", async ({ page }) => {
  test.setTimeout(180_000);
  const day = "2026-05-12";
  for (const label of ["Biedronka", "Orlen"]) {
    const [x] = await sql<{ id: string }[]>`insert into public.transactions
      (account_id, entry_reference, booking_date, transaction_date_resolved, status, amount_minor, currency,
       direction, raw_payload_id, merchant_display) values (${ids.bank}, ${crypto.randomUUID()}, ${day}, ${day},
       'BOOK', 4599, 'PLN', 'DBIT', ${ids.raw}, ${label}) returning id`;
    rows.push(x!.id);
  }
  // Holds the mouse down on the target, shoots, then releases away from it so nothing is clicked.
  const hold = async (target: import("@playwright/test").Locator, name: string) => {
    await target.scrollIntoViewIfNeeded();
    const box = (await target.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.screenshot({ path: `${OUT}/${name}.png` });
    await page.mouse.move(1, 1);
    await page.mouse.up();
  };
  await page.goto("/transakcje?miesiac=2026-05");
  const row = page.getByText("Biedronka", { exact: true });
  await hold(row, "99-noframe-pressed-transaction-row");
  await hold(row.locator("xpath=ancestor::li").getByRole("button", { name: /Bez kategorii/ }), "99-noframe-pressed-badge");
  await hold(page.getByRole("button", { name: "Poprzedni miesiąc" }), "99-noframe-pressed-month-arrow");
  await hold(page.locator("[data-filter-button=top]"), "99-noframe-pressed-filter");
  await hold(page.getByRole("navigation", { name: "Nawigacja główna" }).getByRole("link", { name: "Miesiąc" }), "99-noframe-pressed-tab");
  await page.goto("/wiecej");
  await hold(page.getByTestId("wiecej-gotowka-row"), "99-noframe-pressed-wiecej-row");
  await page.goto(`/transakcje/${rows[rows.length - 1]}`);
  await hold(page.getByRole("button", { name: "Zmień" }), "99-noframe-pressed-text-button");
  await page.locator("[data-comment-card]").click();
  await hold(page.getByRole("button", { name: "Zapisz" }), "99-noframe-pressed-accent-button");
  await hold(page.getByRole("button", { name: "Anuluj" }), "99-noframe-pressed-outline-button");
});

test("fidelity shots package 3: L1, L2, L3, L4, L3b, L5 (the transaction list)", async ({ page }) => {
  test.setTimeout(240_000);
  // Frame content (L1 `YY8qD`, L2 `WVBcx`, L5 `cVPCb`): September and August 2026; a Orbita account beside Lazur.
  const [rc] = await sql<{ id: string }[]>`insert into public.bank_connections
    (institution_name, eb_session_id, consent_valid_until, status)
    values ('Orbita', ${`invented-${crypto.randomUUID()}`}, '2030-01-01T00:00:00Z', 'active') returning id`;
  const [ra] = await sql<{ id: string }[]>`insert into public.accounts
    (connection_id, eb_account_uid, name, currency, kind) values (${rc!.id}, ${`invented-${crypto.randomUUID()}`},
    'Orbita', 'PLN', 'current') returning id`;
  const cat = async (name: string, group: string) => {
    await sql`insert into public.categories (name, color_group) values (${name}, ${group}) on conflict do nothing`;
    return (await sql<{ id: string }[]>`select id from public.categories where name = ${name}`)[0]!.id;
  };
  const paliwo = await cat("Paliwo", "auto"), zywnosc = await cat("Żywność i chemia domowa", "codzienne");
  const zdrowie = await cat("Zdrowie i uroda", "osobiste"), czynsz = await cat("Czynsz i wynajem", "dom");
  const pensja = await cat("Wynagrodzenie", "przychody");
  const row = async (merchant: string, day: string, minor: number, dir: "DBIT" | "CRDT", account: string,
    category: string | null, description: string | null = null) => {
    const [x] = await sql<{ id: string }[]>`insert into public.transactions
      (account_id, entry_reference, booking_date, transaction_date_resolved, status, amount_minor, currency, direction,
       raw_payload_id, merchant_display, description_raw, category_id, category_source)
      values (${account}, ${crypto.randomUUID()}, ${day}, ${day}, 'BOOK', ${minor}, 'PLN', ${dir}, ${ids.raw},
        ${merchant}, ${description}, ${category}, ${category === null ? null : "manual"}) returning id`;
    rows.push(x!.id);
    return x!.id;
  };
  await row("Żabka", "2026-09-29", 1840, "DBIT", ids.bank, null);
  await row("GRILL STACJA 812", "2026-09-29", 21230, "DBIT", ra!.id, paliwo, "PŁATNOŚĆ KARTĄ");
  const biedronka = await row("Biedronka", "2026-09-28", 14280, "DBIT", ids.bank, zywnosc);
  await sql`insert into public.transaction_comments (transaction_id, body, updated_by)
    values (${biedronka}, 'tort dla Zosi', ${fixtures().member.id})`;
  await row("Lidl", "2026-09-18", 24850, "DBIT", ids.bank, zywnosc);
  await row("Lidl", "2026-09-03", 8870, "DBIT", ra!.id, zywnosc);
  await row("Rossmann", "2026-09-02", 4620, "DBIT", ids.bank, zdrowie);
  await row("Spółdzielnia Mieszkaniowa", "2026-09-01", 76000, "DBIT", ids.bank, czynsz);
  await row("Lidl", "2026-08-31", 8870, "DBIT", ra!.id, zywnosc);
  await row("Wynagrodzenie", "2026-08-30", 420000, "CRDT", ids.bank, pensja);
  await row("Lidl", "2026-08-26", 17140, "DBIT", ids.bank, zywnosc);
  await row("Lidl", "2026-08-12", 14200, "DBIT", ids.bank, zywnosc);
  for (let day = 25; day >= 5; day -= 2) await row("Sklep osiedlowy", `2026-08-${String(day).padStart(2, "0")}`, 2350, "DBIT", ids.bank, zywnosc);

  // L1: two filters active (Wydatki, two accounts = 1) — the counter says 2.
  const address = `/transakcje?miesiac=2026-09&kierunek=wydatki&konto=${ids.bank}&konto=${ra!.id}`;
  await page.goto(address);
  await page.waitForFunction(() => document.documentElement.dataset.hydrated === "1");
  await page.screenshot({ path: `${OUT}/L1-YY8qD-top.png` });
  // L2: scrolled until August's header has passed under the pinned bar; the viewport only, as the phone shows it.
  await page.locator("[data-month-header='2026-08']").evaluate((el) => el.scrollIntoView({ block: "start" }));
  await page.evaluate(() => window.scrollBy(0, 120));
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${OUT}/L2-WVBcx-scrolled.png` });
  // L3: the filters screen with Wydatki, Lazur ticked, od 100.
  await page.goto(`/transakcje/filtry?miesiac=2026-09&kierunek=wydatki&konto=${ids.bank}&od=100`);
  // Viewport shots: a full-page capture draws the pinned footer mid-page over the content.
  await page.waitForFunction(() => document.documentElement.dataset.hydrated === "1");
  await page.screenshot({ path: `${OUT}/L3-yLcDT-filters.png` });
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${OUT}/L3-yLcDT-filters-bottom.png` });
  await page.evaluate(() => window.scrollTo(0, 0));
  // L4: the sort sheet over it.
  await page.getByRole("button", { name: /Chronologicznie/ }).click();
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${OUT}/L4-GRik7-sort-sheet.png` });
  await page.keyboard.press("Escape");
  // L3b: the category picker with two tiles selected.
  await page.goto(`/transakcje/filtry/kategorie?miesiac=2026-09&kategoria=${zywnosc}&kategoria=${zdrowie}`);
  await page.waitForFunction(() => document.documentElement.dataset.hydrated === "1");
  await page.screenshot({ path: `${OUT}/L3b-lL7nH-categories.png` });
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${OUT}/L3b-lL7nH-categories-bottom.png` });
  // L5: search „lidl” across the whole history.
  await page.goto("/transakcje?miesiac=2026-09&q=lidl");
  await page.waitForFunction(() => document.documentElement.dataset.hydrated === "1");
  await page.screenshot({ path: `${OUT}/L5-cVPCb-search.png` });
  // The by-category sort and an amount sort of September, for /pm-cpo's open items (handoff).
  await page.goto("/transakcje?miesiac=2026-09&sort=kategorie");
  await shot(page, "L-sort-kategorie");
  await page.goto("/transakcje?miesiac=2026-09&sort=kwota-malejaco");
  await shot(page, "L-sort-kwota-malejaco");
});

test("fidelity shots package 1: P1 (a tab tap: Miesiąc highlighted at once over the old screen, the loading glint)", async ({ page }) => {
  for (const [day, minor] of [["2026-09-29", 1840], ["2026-09-28", 14280], ["2026-09-18", 24850], ["2026-09-03", 8870]] as const) {
    const [x] = await sql<{ id: string }[]>`insert into public.transactions
      (account_id, entry_reference, booking_date, transaction_date_resolved, status, amount_minor, currency, direction,
       raw_payload_id, merchant_display)
      values (${ids.bank}, ${crypto.randomUUID()}, ${day}, ${day}, 'BOOK', ${minor}, 'PLN', 'DBIT', ${ids.raw}, 'Lidl') returning id`;
    rows.push(x!.id);
  }
  for (const motion of ["no-preference", "reduce"] as const) {
    await page.emulateMedia({ reducedMotion: motion });
    await gotoHydrated(page, "/transakcje?miesiac=2026-09");
    await page.route("**/*", async (route) => {
      if (route.request().headers()["rsc"] === "1") await new Promise((r) => setTimeout(r, 4000));
      await route.fallback();
    });
    await page.getByRole("navigation", { name: "Nawigacja główna" }).getByRole("link", { name: "Miesiąc" }).click();
    await page.waitForTimeout(motion === "reduce" ? 400 : 650);
    const suffix = motion === "reduce" ? "-reduced-motion" : "";
    await page.screenshot({ path: `${OUT}/P1-gCTlQ-tab-tap${suffix}.png` });
    await page.screenshot({ path: `${OUT}/P1-gCTlQ-glint-zoom${suffix}.png`, clip: { x: 0, y: 0, width: 390, height: 24 }, scale: "device" });
    await page.unroute("**/*");
    await page.waitForURL("**/miesiac**", { timeout: 10_000 });
  }
});

test("fidelity shots package 1: 1e (#119) the category sheets at once and after the counts land", async ({ page }) => {
  test.setTimeout(120_000);
  const day = warsawToday();
  const cat = async (name: string, group: string) => {
    await sql`insert into public.categories (name, color_group) values (${name}, ${group}) on conflict do nothing`;
    return (await sql<{ id: string }[]>`select id from public.categories where name = ${name}`)[0]!.id;
  };
  const zywnosc = await cat("Żywność i chemia domowa", "codzienne");
  await cat("Paliwo", "auto");
  for (const [m, minor, c] of [["Biedronka", 14280, zywnosc], ["Żabka", 1840, null], ["Lidl", 8870, null]] as const) {
    const [x] = await sql<{ id: string }[]>`insert into public.transactions
      (account_id, entry_reference, booking_date, transaction_date_resolved, status, amount_minor, currency, direction,
       raw_payload_id, merchant_display, merchant_key, merchant_source, category_id, category_source)
      values (${ids.bank}, ${crypto.randomUUID()}, ${day}, ${day}, 'BOOK', ${minor}, 'PLN', 'DBIT', ${ids.raw}, ${m},
        ${`invented-${m.toLowerCase()}`}, 'description', ${c}, ${c === null ? null : "manual"}) returning id`;
    rows.push(x!.id);
  }
  const slow = async (path: RegExp) => page.route(path, async (route) => { await new Promise((r) => setTimeout(r, 4000)); await route.fallback(); });
  await gotoHydrated(page, `/transakcje?miesiac=${day.slice(0, 7)}&q=Biedronka`);
  await slow(/\/transakcje\/kategorie\?/);
  await page.locator("main li").first().getByRole("button", { name: "Żywność i chemia domowa" }).click();
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${OUT}/1e-single-at-once.png` });
  await page.waitForTimeout(4500);
  await page.screenshot({ path: `${OUT}/1e-single-landed.png` });
  await page.unroute(/\/transakcje\/kategorie\?/);
  await gotoHydrated(page, `/transakcje?miesiac=${day.slice(0, 7)}`);
  const items = page.locator("main li");
  await items.first().evaluate((el) => el.scrollIntoView());
  const { longPress } = await import("./_support");
  await longPress(items.nth(0));
  await items.nth(1).click();
  await slow(/\/transakcje\/zbiorcza\?/);
  await page.getByRole("button", { name: /^Przypisz ·/ }).click();
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${OUT}/1e-bulk-at-once.png` });
  await page.waitForTimeout(4500);
  await page.screenshot({ path: `${OUT}/1e-bulk-landed.png` });
});

// O2–O3d, the savings screens (#153 S2; .ai/design/savings/frames.html), on the frames' own content
// (`seedSavingsFrames`, dates counted back from today). Last in the file, from a reset: the scenarios above
// add a Sosna account and balances that would otherwise be in the savings figures.
test("fidelity shots O2–O3d: the savings screen and the position detail", async ({ page }) => {
  test.setTimeout(240_000);
  await resetHousehold();
  const seed = await seedSavingsFrames(sql);
  const current = warsawToday().slice(0, 7);
  const chart = page.getByTestId("savings-chart");
  const barOf = (k: number) => chart.locator(`button[data-month="${monthsBack(current, k)}"]`);
  const settled = () => page.waitForTimeout(450);

  await gotoHydrated(page, "/");
  await shot(page, "E5-X7YdCW-home-savings-card-link");
  await gotoHydrated(page, "/oszczednosci"); await shot(page, "O2-TCe7L-savings-today");
  await barOf(3).click(); await settled(); await shot(page, "O2b-I3izSJ-savings-month-selected");
  await gotoHydrated(page, "/oszczednosci");
  await chart.getByRole("radio", { name: "Zmiana" }).click(); await settled(); await shot(page, "O2c-v6pPX-savings-zmiana");
  await barOf(6).click(); await settled(); await shot(page, "O2d-iTaxz-savings-zmiana-month-selected");

  await gotoHydrated(page, `/oszczednosci/${seed.bonds}`); await shot(page, "O3-o14GhF-position-manual");
  await page.getByRole("button", { name: "Pokaż wcześniejsze miesiące" }).click(); await settled();
  await shot(page, "O3-o14GhF-position-manual-earlier-months");
  await gotoHydrated(page, `/oszczednosci/${seed.adam}`); await shot(page, "O3b-cAY69-position-statement");
  await barOf(2).click(); await settled(); await shot(page, "O3b-cAY69-position-statement-month-tapped-row-highlighted");
  await gotoHydrated(page, `/oszczednosci/${seed.bonds}?tryb=zmiana`); await settled(); await shot(page, "O3c-O3rqw-position-manual-zmiana");
  await gotoHydrated(page, `/oszczednosci/${seed.adam}?tryb=zmiana`); await settled(); await shot(page, "O3d-goX5F-position-statement-zmiana");
  await gotoHydrated(page, `/wiecej/aktualizacja-salda/${seed.bonds}?wroc=${encodeURIComponent(`/oszczednosci/${seed.bonds}`)}`);
  await shot(page, "E4-savings-update-with-return");

  // /pm-cpo's copy (impl brief): an archived item's drop in Zmiana, and a position in another currency.
  await sql.begin(async (tx) => {
    await tx`set local session_replication_role = replica`;
    const [item] = await tx<{ id: string }[]>`insert into public.manual_items (name, item_group) values ('Lokata archiwalna', 'oszczednosci') returning id`;
    for (let k = 12; k >= 4; k--) {
      await tx`insert into public.manual_balances (item_id, as_of, amount_minor, entered_by)
        values (${item!.id}, ${lastDayOf(monthsBack(current, k))}, 1155000, ${fixtures().member.id})`;
    }
    await tx`update public.manual_items set archived_at = ${`${monthsBack(current, 3)}-15T10:00:00Z`} where id = ${item!.id}`;
  });
  await gotoHydrated(page, "/oszczednosci?tryb=zmiana"); await settled(); await shot(page, "O2c-v6pPX-savings-zmiana-archive-line");
  const [upload] = await sql<{ id: string }[]>`select id from public.account_uploads where account_id = ${seed.ewa}`;
  const day = `${monthsBack(current, 2)}-14`;
  await sql`insert into public.transactions (account_id, entry_reference, booking_date, transaction_date_resolved, status,
    amount_minor, currency, direction, origin, upload_id, merchant_display)
    values (${seed.ewa}, ${`invented-${crypto.randomUUID()}`}, ${day}, ${day}, 'BOOK', 1000, 'EUR', 'CRDT', 'upload',
      ${upload!.id}, 'Invented EUR row')`;
  await gotoHydrated(page, "/oszczednosci"); await shot(page, "O2-TCe7L-savings-mixed-currency");
  await gotoHydrated(page, `/oszczednosci/${seed.ewa}`); await shot(page, "O3b-cAY69-position-mixed-currency");

  await page.emulateMedia({ reducedMotion: "reduce" });
  await gotoHydrated(page, "/oszczednosci");
  await barOf(3).click(); await shot(page, "O2b-I3izSJ-savings-month-selected-reduced-motion");
  await resetHousehold();
});

// #163 S4: twenty invented months, production build, dates relative to Warsaw today.
test("fidelity shots S4: O2e, year markers and older-year labels on both screens", async ({ page }) => {
  await resetHousehold();
  const seed = await seedSavingsFrames(sql, { historyMonths: 20 });
  const current = warsawToday().slice(0, 7);
  const window = monthsBack(current, 6);
  await gotoHydrated(page, `/oszczednosci?okno=${window}`);
  await shot(page, "S4-O2e-T640IH-panned-six-months");
  for (const mode of ["stan", "zmiana"]) {
    await gotoHydrated(page, `/oszczednosci?tryb=${mode}`);
    await shot(page, `S4-O2-default-year-marker-${mode}`);
    await gotoHydrated(page, `/oszczednosci/${seed.adam}?tryb=${mode}`);
    await shot(page, `S4-O3b-default-year-marker-${mode}`);
    await gotoHydrated(page, `/oszczednosci?tryb=${mode}&okno=${window}&wybrany=${monthsBack(current, 12)}`);
    await shot(page, `S4-O2-previous-year-selected-${mode}`);
  }
  await gotoHydrated(page, `/oszczednosci/${seed.adam}?okno=${window}&wybrany=${monthsBack(current, 12)}`);
  await shot(page, "S4-O3b-month-rows-across-year");
  // Adversarial visual audit: January–December has no in-window year boundary. Neighbouring
  // history markers must be inspected too, not just the data-year marks for the window.
  await resetHousehold();
  await seedSavingsFrames(sql, { historyMonths: 34 });
  const lastDecember = `${Number(current.slice(0, 4)) - 1}-12`;
  await gotoHydrated(page, `/oszczednosci?okno=${lastDecember}`);
  await shot(page, "S4-extra-single-year-window");
  await resetHousehold();
});

// E1 budget states, from the frame's own invented rows. Run with --grep budget-e1.
test('budget-e1 B1 approved/current, draft, B1b, B1c, B2, B9, over-plan and expanded Drobne',async({page})=>{
 const {seedBudgetFrame}=await import('./_support/budget');
 await resetHousehold();let seed=await seedBudgetFrame(sql);
 const open=async()=>gotoHydrated(page,`/miesiac/budzet?miesiac=${seed.current}`);
 await open();await expect(page.getByRole('region',{name:'Podsumowanie'})).toBeVisible();await shot(page,'B1-pxP5T-approved-current');
 // /pm-cpo 2026-10-28: the three lists' order is stable (a second open of the same data), the collapsed Drobne row in view.
 await open();await shot(page,'B1-pxP5T-approved-current-again');
 await viewShot(page,page.getByRole('button',{name:/Drobne wydatki/}),'B1-pxP5T-drobne-collapsed-view');
 await page.getByRole('button',{name:/Drobne wydatki/}).click();await shot(page,'B1-pxP5T-drobne-expanded');
 await page.locator('[data-track=budget-month-title]').click();await expect(page.getByRole('dialog',{name:'Wybierz miesiąc'})).toBeVisible();await shot(page,'B1b-jdgvW-month-sheet');
 await page.keyboard.press('Escape');
 await gotoHydrated(page,'/wiecej');await shot(page,'B9-XEjhc-more-existing-plan');await viewShot(page,page.getByText(/^Plan \d{4}/).first(),'B9-XEjhc-more-existing-plan-view');
 await resetHousehold();seed=await seedBudgetFrame(sql,{draft:true});await open();await shot(page,'B1-pxP5T-draft');
 await resetHousehold();seed=await seedBudgetFrame(sql,{overExpenses:true});await open();await expect(page.getByText(/przekroczono o/)).toBeVisible();await shot(page,'B1-pxP5T-expenses-over-plan');
 await resetHousehold();seed=await seedBudgetFrame(sql,{overInflows:true});await open();await expect(page.getByText(/ponad plan/)).toBeVisible();await shot(page,'B1-pxP5T-inflows-over-plan');
 await resetHousehold();seed=await seedBudgetFrame(sql);const {bankRow}=await import('./_support/seed');await bankRow(sql,'Invented euro',{date:`${seed.current}-13`,amount:100,currency:'EUR',categoryId:seed.cats.food});
 await open();await expect(page.getByText('Suma niedostępna: transakcje w różnych walutach',{exact:true})).toBeVisible();await shot(page,'B1c-F0ZlHh-mixed');
 await resetHousehold();await gotoHydrated(page,`/miesiac/budzet?miesiac=${seed.year+1}-01`);await shot(page,'B2-pbuSC-no-plan');
 await gotoHydrated(page,'/wiecej');await shot(page,'B9-XEjhc-more-create-plan');await viewShot(page,page.getByText(/^Utwórz plan \d{4}/).first(),'B9-XEjhc-more-create-plan-view');
});

// E3 (#134) budget states on details and in the bulk drawer (frames B5, B5b, B6, B7, B8, B8b), on frame B1's invented
// rows (`seedBudgetFrame`). Run with --grep budget-e3.
test('budget-e3 B5 unpinned, B5b pinned, B6 split, B7 picker, B8 bulk Pozycja, B8b toast',async({page})=>{
 test.setTimeout(180_000);
 const {seedBudgetFrame}=await import('./_support/budget');
 await resetHousehold();const seed=await seedBudgetFrame(sql);
 const tx=async(name:string)=>(await sql<{id:string}[]>`select id from public.transactions where merchant_display=${name} order by id limit 1`)[0]!.id;
 const food=await tx('Żywność i chemia');
 await gotoHydrated(page,`/transakcje/${food}`);await viewShot(page,page.locator('[data-budget-section]'),'B5-ohzzQ-unpinned');
 const pinned=(await sql<{transaction_id:string}[]>`select transaction_id from public.budget_pins limit 1`)[0]!.transaction_id;
 await gotoHydrated(page,`/transakcje/${pinned}`);await viewShot(page,page.locator('[data-budget-section]'),'B5b-z9jtNW-pinned');
 // B6: a split of the fuel row: one part pinned to an item, the remainder (fuel) flagged.
 const fuel=await tx('Paliwo');const item=(await sql<{id:string}[]>`select id from public.budget_items where plan_id=${seed.plan} order by name limit 1`)[0]!.id;
 await sql.begin(async t=>{await t`set local session_replication_role=replica`;
  await t`insert into public.transaction_split_parts(transaction_id,category_id,amount_minor,currency) values (${fuel},${seed.cats.gifts!},41000,'PLN'),(${fuel},${seed.cats.health!},20000,'PLN')`;
  await t`insert into public.budget_pins(transaction_id,part,item_id) values (${fuel},${seed.cats.gifts!},${item})`;
  await t`insert into public.budget_one_offs(transaction_id,part) values (${fuel},null)`;});
 await gotoHydrated(page,`/transakcje/${fuel}`);await viewShot(page,page.locator('[data-budget-section]'),'B6-R4m6w5-split');
 await gotoHydrated(page,`/transakcje/${food}/przypnij`);await shot(page,'B7-JaSvO-picker');
 await gotoHydrated(page,`/transakcje?miesiac=${seed.current}`);
 const rows=page.locator('main li');const {longPress}=await import('./_support');
 await longPress(rows.filter({hasText:'Paliwo'}).first());
 for(const name of ['Żywność i chemia','Czynsz i opłaty','Zajęcia dzieci'])await rows.filter({hasText:name}).first().click();
 await page.getByRole('button',{name:/^Przypisz ·/}).click();
 await page.getByRole('tab',{name:'Pozycja'}).click();await page.waitForTimeout(400);await shot(page,'B8-JMU9P-bulk-pozycja');
 await page.getByText('Rower Ewa',{exact:true}).first().click();await page.locator('[data-bulk-save]').click();
 await expect(page.getByRole('status')).toContainText('Przypięto');await page.screenshot({path:`${OUT}/B8b-AwIJr-toast.png`});
});

test('budget E2 fidelity B3 B4 B4b B4c B4d B1 B7',async({page})=>{
 test.setTimeout(120000);const {seedBudgetItemFrame,prepareBudgetPickerFrame}=await import('./_support/budget-item');await resetHousehold();const f=await seedBudgetItemFrame(sql);
 await gotoHydrated(page,`/miesiac/budzet?miesiac=${f.current}`);await shot(page,'B1-pxP5T-budget-items-add-chevrons');
 await gotoHydrated(page,`/miesiac/budzet/pozycja/${f.id}?miesiac=${f.current}`);await page.getByRole('button',{name:'Rozwiń listę'}).click();await shot(page,'B3-wHHcY-item');
 await page.getByRole('link',{name:'Edytuj',exact:true}).first().click();await expect(page.getByRole('heading',{name:'Edytuj pozycję'})).toBeVisible();await shot(page,'B4-q1M15k-edit');
 const ryanair=await prepareBudgetPickerFrame(sql,f);await gotoHydrated(page,`/transakcje/${ryanair}/przypnij`);await shot(page,'B7-JaSvO-new-item-button');
 await gotoHydrated(page,`/miesiac/budzet/pozycja/nowa?transakcja=${f.pickerTx}`);await page.getByLabel('NAZWA',{exact:true}).fill('Obóz Zosi');await page.getByLabel(/Kwota płatności/).fill('3200,00');
 await page.getByRole('button',{name:'Dodaj zwrot',exact:true}).click();await page.getByRole('button',{name:`Gru ${f.year}`,exact:true}).click();await page.getByLabel(/Kwota zwrotu/).fill('1000,00');await page.getByLabel(/Kwota zwrotu/).blur();await shot(page,'B4-q1M15k-new');
 await page.getByRole('button',{name:/Miesiąc:/}).first().click();await expect(page.getByRole('dialog')).toBeVisible();await shot(page,'B4c-sCW2n-payment');await page.keyboard.press('Escape');await expect(page.getByRole('dialog')).toHaveCount(0);
 await page.getByRole('button',{name:/Miesiąc:/}).last().click();await expect(page.getByRole('dialog')).toBeVisible();await shot(page,'B4c-sCW2n-refund');await page.keyboard.press('Escape');await expect(page.getByRole('dialog')).toHaveCount(0);
 await page.getByRole('button',{name:/Usuń:/}).first().click();await page.getByRole('button',{name:/Usuń:/}).first().click();await page.getByRole('button',{name:'Zapisz',exact:true}).click();await expect(page.getByText('Dodaj co najmniej jedną płatność',{exact:true})).toBeVisible();await shot(page,'B4b-b0YLy-no-payment');
 await page.getByRole('button',{name:'Dodaj płatność',exact:true}).click();await page.getByRole('button',{name:`Kwi ${f.year}`,exact:true}).click();await page.getByLabel(/Kwota płatności/).fill('5000,00');await page.getByLabel('NAZWA',{exact:true}).fill('Premia roczna');
 await page.getByRole('button',{name:/^KATEGORIA /}).click();await page.getByRole('searchbox').fill('Wynagrodzenie');await page.getByRole('button',{name:'Wynagrodzenie',exact:true}).click();await expect(page.getByRole('dialog')).toHaveCount(0);
 await page.getByRole('radio',{name:'Wpływ',exact:true}).click();await expect(page.locator('[data-item-refunds]')).toHaveCount(0);await shot(page,'B4d-TV4o9-income');
});

test('package 6 A: Więcej → Kategorie grouped by colour group',async({page})=>{
 for(const [name,group] of [["Żywność i chemia domowa","codzienne"],["Jedzenie poza domem","codzienne"],["Czynsz i wynajem","dom"],["Prąd","dom"],["Zdrowie i uroda","osobiste"],["Paliwo","auto"],["Art. dziecięce i zabawki","dzieci"]] as const){
  await sql`insert into public.categories (name, color_group) values (${name}, ${group}) on conflict do nothing`;
 }
 await gotoHydrated(page,'/wiecej/kategorie');await shot(page,'P6A-kategorie-grouped');
 await page.getByRole('searchbox').first().focus().catch(()=>{});await viewShot(page,page.getByRole('searchbox').first(),'P6A-kategorie-search-focused');
});

test('package 6 B: AC5 sticky header mid-card and past its end; AC6/AC7 expanded lines with Zwiń',async({page})=>{
 const {seedBudgetFrame}=await import('./_support/budget');
 await resetHousehold();const seed=await seedBudgetFrame(sql);
 await gotoHydrated(page,`/miesiac/budzet?miesiac=${seed.current}`);
 const card=page.getByRole('region',{name:'WYDATKI · LINIE',exact:true});
 await card.locator('[data-track=budget-hidden-lines]').click();
 await page.waitForFunction(()=>document.documentElement.dataset.hydrated==='1');await page.evaluate(async()=>{await document.fonts.ready;});
 const box=(await card.locator(':scope > div').first().boundingBox())!;const vh=page.viewportSize()!.height;
 const top=await page.evaluate(t=>t+window.scrollY,box.y);
 await page.evaluate(y=>window.scrollTo(0,y),top+Math.max(0,(box.height-vh)*0.5));await page.waitForTimeout(150);
 await page.screenshot({path:`${OUT}/P6B-AC5-header-pinned-mid-card.png`});
 await page.evaluate(y=>window.scrollTo(0,y),top+box.height+20);await page.waitForTimeout(150);
 await page.screenshot({path:`${OUT}/P6B-AC5-past-card-end.png`});
 const zwin=card.getByRole('button',{name:'Zwiń',exact:true});await zwin.evaluate(el=>el.scrollIntoView({block:'center'}));await page.waitForTimeout(150);
 await page.screenshot({path:`${OUT}/P6B-AC6-AC7-expanded-with-zwin.png`});
});

// Package 6 D (frames B3b `GrjWq`, B7c `k5Rcm`): on B3/B7's invented frame content (`seedBudgetItemFrame`), with
// „Rower Ewa” and „Ferie · zaliczka” marked by hand. Run with --grep package-6-d.
test('package-6-d B3b open and marked, B1 after marking, B7c collapsed and open, B8 Pozycja',async({page})=>{
 test.setTimeout(180_000);
 const {seedBudgetItemFrame,prepareBudgetPickerFrame}=await import('./_support/budget-item');await resetHousehold();const f=await seedBudgetItemFrame(sql);
 const idOf=async(name:string)=>(await sql<{id:string}[]>`select id from public.budget_items where name=${name}`)[0]!.id;
 const target=await idOf(f.m>1?'Przegląd auta':'Rower Ewa');
 await gotoHydrated(page,`/miesiac/budzet/pozycja/${target}?miesiac=${f.current}`);await shot(page,'B3b-GrjWq-open');
 await page.getByRole('button',{name:'Oznacz jako zrealizowaną',exact:true}).click();await expect(page.getByRole('button',{name:'Przywróć jako otwartą',exact:true})).toBeVisible();await shot(page,'B3b-GrjWq-marked');
 await gotoHydrated(page,`/miesiac/budzet?miesiac=${f.current}`);await shot(page,'B1-pxP5T-after-mark');
 await sql`delete from public.budget_item_realised`;
 const ryanair=await prepareBudgetPickerFrame(sql,f);
 for(const name of ['Rower Ewa'])await sql`insert into public.budget_item_realised(item_id) values (${await idOf(name)})`;
 await gotoHydrated(page,`/transakcje/${ryanair}/przypnij`);await shot(page,'B7c-k5Rcm-collapsed');
 await page.locator('[data-picker-done-toggle]').click();await expect(page.locator('[data-picker-done]')).toBeVisible();await shot(page,'B7c-k5Rcm-open');
 await gotoHydrated(page,`/transakcje?miesiac=${f.current}`);
 const rows=page.locator('main li');const {longPress}=await import('./_support');
 await longPress(rows.filter({hasText:'Ryanair'}).first());await rows.filter({hasText:'Booking.com'}).first().click();
 await page.getByRole('button',{name:/^Przypisz/}).click();await page.getByRole('tab',{name:'Pozycja'}).click();await page.waitForTimeout(400);await shot(page,'B8-JMU9P-pozycja-collapsed');
 await page.locator('[data-picker-done-toggle]').click();await page.waitForTimeout(200);await shot(page,'B8-JMU9P-pozycja-open');
});

// Soft-closed month (spec 2026-09-29-job1-close-the-month): July is closed with invented rows, one of them
// changed and one added after the close, one uncategorised; August is open with a gap, for the close sheet.
// Run with `-g closed`.
test("closed-month shots", async ({ page }) => {
  test.setTimeout(180_000);
  const closedMonth = "2026-07";
  const openMonth = "2026-08";
  const groceries = await category(sql, "Żywność i chemia domowa", { group: "codzienne" });
  const rent = await category(sql, "Czynsz i wynajem", { group: "dom" });
  const fuel = await category(sql, "Paliwo", { group: "auto" });
  await bankRow(sql, "Sklep osiedlowy", { date: `${closedMonth}-04`, amount: 8420, categoryId: groceries });
  await bankRow(sql, "Czynsz lipiec", { date: `${closedMonth}-05`, amount: 185000, categoryId: rent });
  await bankRow(sql, "Stacja paliw", { date: `${closedMonth}-11`, amount: 21050, categoryId: fuel });
  await bankRow(sql, "Przelew od pracodawcy", { date: `${closedMonth}-10`, amount: 640000, direction: "CRDT", categoryId: groceries });
  const changed = await bankRow(sql, "Targ warzywny", { date: `${closedMonth}-14`, amount: 3650 });
  await bankRow(sql, "Zakup bez kategorii", { date: `${closedMonth}-18`, amount: 12900 });
  await setClosed(sql, closedMonth, true);
  // After the close: a category change (logged by the trigger) and a row that arrives late.
  await sql`update public.transactions set category_id = ${groceries}, category_source = 'manual' where id = ${changed}`;
  await bankRow(sql, "Spóźniona opłata", { date: `${closedMonth}-28`, amount: 4500, categoryId: fuel });
  await bankRow(sql, "Sklep osiedlowy sierpień", { date: `${openMonth}-06`, amount: 9100, categoryId: groceries });
  await bankRow(sql, "Zakup do kategoryzacji", { date: `${openMonth}-15`, amount: 5400 });

  await gotoHydrated(page, `/miesiac?miesiac=${closedMonth}`);
  await expect(page.getByText(/^Miesiąc zamknięty \d{1,2}\.\d{2} · Ty$/)).toBeVisible();
  await shot(page, "closed-miesiac-przeplyw");

  await gotoHydrated(page, `/transakcje?miesiac=${closedMonth}`);
  await expect(page.getByText(/^Miesiąc zamknięty \d{1,2}\.\d{2} · Ty$/)).toBeVisible();
  await shot(page, "closed-transakcje");

  await gotoHydrated(page, `/miesiac?miesiac=${closedMonth}`);
  await page.getByRole("button", { name: "Odblokuj", exact: true }).click();
  const unlock = page.getByRole("dialog", { name: /Odblokować lipiec/ });
  await expect(unlock).toBeVisible();
  await page.waitForTimeout(500);
  await viewShot(page, unlock, "closed-unlock-sheet");

  await gotoHydrated(page, `/miesiac?miesiac=${openMonth}`);
  await page.getByRole("button", { name: "Zamknij sierpień" }).click();
  const close = page.getByRole("dialog");
  await expect(close).toBeVisible();
  await page.waitForTimeout(500);
  await viewShot(page, close, "closed-close-sheet");

  await setClosed(sql, closedMonth, false);
});

// No new frame requested by /pm-cpo. These invented states expose F3/F11/F27 for the manual frame check.
test('audit-f3-f11-f27 cross-day selection, pending budget pieces, outside plan and both pickers', async ({ page }) => {
  const { seedAuditHome, seedAuditAmounts } = await import('./_support/audit-f3-f11-f27');
  const { longPress, addDays } = await import('./_support');
  await resetHousehold();
  try {
    await seedAuditHome(sql);
    await gotoHydrated(page, '/');
    await longPress(page.locator('main li').filter({ hasText: 'Audyt · sklep dziś' }));
    await page.locator('main li').filter({ hasText: 'Audyt · sklep wczoraj' }).click();
    await expect(page.getByText('Zaznaczono 2', { exact: true })).toBeVisible();
    await page.locator(`section[data-day="${addDays(warsawToday(), -1)}"]`).scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${OUT}/audit-F3-home-two-day-selection.png` });
    await resetHousehold();
    const f = await seedAuditAmounts(sql);
    await gotoHydrated(page, `/miesiac/budzet/pozycja/${f.item}?miesiac=${f.month}`);
    await page.getByRole('button', { name: 'Rozwiń listę' }).click();
    await shot(page, 'audit-F11-F27-item-pending-booked-inflows');
    await gotoHydrated(page, `/miesiac/budzet?miesiac=${f.month}`);
    await viewShot(page, page.getByRole('region', { name: 'Nieplanowane', exact: true }), 'audit-F11-budget-outside-pending'); // #216: renamed
    await gotoHydrated(page, `/transakcje/${f.pending}/przypnij`);
    await shot(page, 'audit-F11-pin-picker-pending');
    await gotoHydrated(page, `/transakcje/${f.pending}/polacz`);
    await shot(page, 'audit-F11-F27-pair-picker-pending');
  } finally { await resetHousehold(); }
});

// #186/#187 (audit F4, F5; frames Z2 `Of5r7`, Z1 `wjS22`): on B1's invented frame content (`seedBudgetFrame`), the
// previous month closed. Budżet on it (top, and scrolled to the pinned bar), the B1b sheet with that one closed month
// (opened from the current month, so the closed cell is an unselected one; and from the closed month itself), and
// Miesiąc on it with invented uncategorised rows. Run with `-g audit-f4-f5`.
test('audit-f4-f5 Budżet and Miesiąc on a closed month', async ({ page }) => {
  test.setTimeout(180_000);
  const { seedBudgetFrame } = await import('./_support/budget');
  const { previousMonth } = await import('./_support');
  await resetHousehold();
  try {
    const seed = await seedBudgetFrame(sql);
    const closed = previousMonth(seed.current);
    const groceries = seed.cats.food!, fuel = seed.cats.fuel!;
    await bankRow(sql, 'Biedronka', { date: `${closed}-03`, amount: 14230, categoryId: groceries });
    await bankRow(sql, 'Orlen', { date: `${closed}-07`, amount: 26100, categoryId: fuel });
    await bankRow(sql, 'Przelew od pracodawcy', { date: `${closed}-10`, amount: 1400000, direction: 'CRDT', categoryId: seed.cats.salary! });
    for (const [day, name, amount] of [['12', 'Allegro', 8999], ['16', 'Apteka Gemini', 4250], ['21', 'Żabka', 1870]] as const) {
      await bankRow(sql, name, { date: `${closed}-${day}`, amount });
    }
    await setClosed(sql, closed, true);
    const banner = /^Miesiąc zamknięty \d{1,2}\.\d{2} · \S/;

    await gotoHydrated(page, `/miesiac/budzet?miesiac=${closed}`);
    await expect(page.getByText(banner)).toBeVisible();
    await page.waitForFunction(() => document.documentElement.dataset.hydrated === '1');
    await page.evaluate(async () => { await document.fonts.ready; });
    await page.screenshot({ path: `${OUT}/Z2-Of5r7-budzet-closed-top.png` });
    await page.evaluate(() => window.scrollTo(0, 700));
    await expect(page.locator('[data-month-bar]')).toBeVisible();
    await page.waitForTimeout(250);
    await page.screenshot({ path: `${OUT}/Z2-Of5r7-budzet-closed-pinned-bar.png` });

    for (const [from, name] of [[seed.current, 'B1b-budzet-sheet-one-closed-from-current'], [closed, 'B1b-budzet-sheet-one-closed-from-closed']] as const) {
      await gotoHydrated(page, `/miesiac/budzet?miesiac=${from}`);
      await page.locator('[data-track=budget-month-title]').click();
      const sheet = page.getByRole('dialog', { name: 'Wybierz miesiąc' });
      await expect(sheet).toBeVisible();
      await page.waitForTimeout(400);
      await page.screenshot({ path: `${OUT}/${name}.png` });
    }

    await gotoHydrated(page, `/miesiac?miesiac=${closed}`);
    await expect(page.getByText(banner)).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Bez kategorii w tym miesiącu', exact: true })).toBeVisible();
    await shot(page, 'Z1-wjS22-miesiac-closed-uncategorised');
  } finally { await resetHousehold(); }
});

// #204 (frame L1 `YY8qD`), #205 (C1 `N845j`, C2 `e2oiPp`), #207 (B4 `q1M15k`, B4b `b0YLy`, B4c `sCW2n`, B4d `TV4o9`):
// on B3/B4's invented frame content (`seedBudgetItemFrame`), seeded as rows-204.spec.ts, details.spec.ts #205 and
// miesiac.spec.ts #207 do. One viewport shot per state, the row or field centred. Run with `-g "frame shots #204"`.
test("frame shots #204 #205 #207", async ({ page }) => {
  test.setTimeout(180_000);
  const { seedBudgetItemFrame } = await import("./_support/budget-item");
  const { row } = await import("./_support");
  await resetHousehold();
  try {
    const f = await seedBudgetItemFrame(sql);
    const member = fixtures().member.id;
    const food = f.cats.food!;
    // #204 rows: pinned with a comment (the frame's Ryanair), one-off, a split pinned and flagged, two pins, a long name.
    const ryanair = f.framePieces["Ryanair"]!;
    await sql`insert into public.transaction_comments (transaction_id, body, updated_by) values (${ryanair}, 'Bilety na lipiec', ${member})`;
    const [bike] = await sql<{ id: string }[]>`select id from public.budget_items where name = 'Rower Ewa'`;
    const split = await bankRow(sql, "Decathlon", { date: `${f.current}-05`, amount: 30000, categoryId: f.travel });
    await sql`insert into public.transaction_split_parts (transaction_id, category_id, amount_minor) values (${split}, ${food}, 10000)`;
    await sql`insert into public.budget_pins (transaction_id, part, item_id) values (${split}, null, ${f.id}), (${split}, ${food}, ${bike!.id})`;
    const long = await bankRow(sql, "Sklep rowerowy", { date: `${f.current}-06`, amount: 5000, categoryId: f.travel });
    const longName = "Rower Ewy z fotelikiem, kaskiem, oświetleniem i przeglądem po sezonie";
    await sql`update public.budget_items set name = ${longName} where id = ${bike!.id}`;
    await sql`insert into public.budget_pins (transaction_id, part, item_id) values (${long}, null, ${bike!.id})`;
    const both = await bankRow(sql, "Booking.com", { date: `${f.current}-08`, amount: 20000, categoryId: f.travel });
    await sql`insert into public.transaction_split_parts (transaction_id, category_id, amount_minor) values (${both}, ${food}, 5000)`;
    await sql`insert into public.budget_pins (transaction_id, part, item_id) values (${both}, null, ${f.id})`;
    await sql`insert into public.budget_one_offs (transaction_id, part) values (${both}, ${food})`;
    const flagged = await bankRow(sql, "RTV Euro AGD", { date: `${f.current}-09`, amount: 64900, categoryId: food });
    await sql`insert into public.budget_one_offs (transaction_id, part) values (${flagged}, null)`;

    // The list's top bar fades in after a scroll; settle before each shot so it is drawn opaque.
    const rowShot = async (target: ReturnType<Page["locator"]>, name: string) => {
      await target.evaluate((el) => el.scrollIntoView({ block: "center" }));
      await page.waitForTimeout(600);
      await viewShot(page, target, name);
    };
    await gotoHydrated(page, `/transakcje?miesiac=${f.current}`);
    await expect(row(page, "Ryanair").locator("[data-pin-line]")).toHaveText("Wakacje Chorwacja");
    await rowShot(row(page, "Ryanair"), "L1-YY8qD-pinned");
    await expect(row(page, "RTV Euro AGD").getByRole("img", { name: "Jednorazowy" })).toHaveCount(1);
    await rowShot(row(page, "RTV Euro AGD"), "L1-YY8qD-one-off");
    const bothRow = row(page, "Booking.com").filter({ has: page.getByRole("img", { name: "Jednorazowy" }) });
    await expect(bothRow.locator("[data-pin-line]")).toHaveText("Wakacje Chorwacja");
    await rowShot(bothRow, "L1-YY8qD-both");
    const twoPins = row(page, "Decathlon").filter({ has: page.locator("[data-pin-line]", { hasText: "2 pozycje" }) });
    await expect(twoPins).toHaveCount(1);
    await rowShot(twoPins, "L1-YY8qD-split-two-pins");
    await expect(row(page, "Sklep rowerowy").locator("[data-pin-line] span")).toHaveText(longName);
    await rowShot(row(page, "Sklep rowerowy"), "L1-YY8qD-long-name");

    // #205: the three provenance forms, then a comment of one and of three lines.
    const merchant = await bankRow(sql, "Biedronka", { date: `${f.current}-10`, amount: 14230, categoryId: food, categorySource: "merchant" });
    const manual = await bankRow(sql, "Targ warzywny", { date: `${f.current}-11`, amount: 3650 });
    await sql`update public.transactions set category_id = ${food}, category_source = 'manual' where id = ${manual}`;
    const pair = await bankRow(sql, "Przelew własny", { date: `${f.current}-12`, amount: 50000, categoryId: food });
    await sql`update public.transactions set category_source = 'pair' where id = ${pair}`;
    const oneLine = await bankRow(sql, "Lidl", { date: `${f.current}-13`, amount: 8790, categoryId: food, categorySource: "merchant" });
    await sql`insert into public.transaction_comments (transaction_id, body, updated_by) values (${oneLine}, 'Zakupy na weekend', ${member})`;
    const threeLines = await bankRow(sql, "Rossmann", { date: `${f.current}-14`, amount: 12450, categoryId: food, categorySource: "merchant" });
    await sql`insert into public.transaction_comments (transaction_id, body, updated_by) values (${threeLines},
      'Prezent dla Zosi na urodziny i kosmetyki na wyjazd, część oddaje babcia — rozliczyć w przyszłym tygodniu, paragon w szufladzie', ${member})`;
    for (const [id, text, name] of [[merchant, "z pamięci sprzedawcy", "C1-N845j-provenance-merchant"], [manual, /^ręcznie · \d{1,2} \S+$/, "C1-N845j-provenance-manual"], [pair, "z pary", "C1-N845j-provenance-pair"]] as const) {
      await gotoHydrated(page, `/transakcje/${id}`);
      await expect(page.locator("[data-provenance]")).toHaveText(text);
      await viewShot(page, page.locator("[data-category-badge]"), name);
    }
    for (const [id, name] of [[oneLine, "C2-e2oiPp-comment-1-line"], [threeLines, "C2-e2oiPp-comment-3-lines"]] as const) {
      await gotoHydrated(page, `/transakcje/${id}`);
      await expect(page.locator("[data-comment-author]")).toBeVisible();
      await viewShot(page, page.locator("[data-comment-body]"), name);
    }

    // #207: viewport shots, so the pinned „Zapisz pozycję” sits where the phone draws it.
    const save = page.getByRole("button", { name: "Zapisz pozycję", exact: true });
    await gotoHydrated(page, `/miesiac/budzet/pozycja/nowa?miesiac=${f.current}`);
    await expect(save).toBeInViewport();
    await viewShot(page, page.getByRole("heading", { level: 1 }), "B4-q1M15k-new");
    await save.click();
    await expect(page.locator("#item-name-error")).toBeVisible();
    await viewShot(page, page.getByLabel("NAZWA", { exact: true }), "B4b-b0YLy-error");
    await gotoHydrated(page, `/miesiac/budzet/pozycja/${f.id}/edytuj?miesiac=${f.current}`);
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await page.waitForTimeout(200);
    await expect(page.getByRole("button", { name: "Usuń pozycję" })).toBeInViewport();
    await page.screenshot({ path: `${OUT}/B4c-sCW2n-edit.png` });
    // The keyboard cannot be emulated: focus the last amount field and scroll it as focus does, to the bottom edge
    // its scroll margin allows, so the shot shows it clear of the pinned button.
    await page.evaluate(() => window.scrollTo(0, 0));
    const last = page.locator("input[inputmode='decimal']").last();
    await last.focus();
    await last.evaluate((el) => el.scrollIntoView({ block: "end" }));
    await page.waitForTimeout(200);
    const [field, button] = [(await last.boundingBox())!, (await save.boundingBox())!];
    expect(field.y + field.height).toBeLessThanOrEqual(button.y);
    await page.screenshot({ path: `${OUT}/B4-q1M15k-keyboard.png` });
  } finally { await resetHousehold(); }
});

// #173 (/pm-cpo asked for one shot of the error state at iPhone size, for the order and weight of the two buttons):
// the boundary's own markup, server-rendered by the Vitest test, placed in the app shell over the app's CSS. A real client throw has no
// hook in the app, so the screen is drawn rather than provoked; its behaviour is tests/error-boundary-173.
test("frame shots #173 error boundary", async ({ page }) => {
  const { readFileSync } = await import("node:fs");
  // Written by tests/error-boundary-173/boundary.test.ts with FINHUB_173_MARKUP=/private/tmp/finhub-173.html.
  const markup = readFileSync("/private/tmp/finhub-173.html", "utf8");
  await gotoHydrated(page, "/wiecej");
  await page.evaluate((html) => { document.querySelector("main")!.outerHTML = html; }, markup);
  await shot(page, "N1-173-error-boundary");
});

// #190: an expired bank's last balance stays on Home's Konta card, muted, with „zgoda wygasła · saldo z d.mm” after
// the name. One active bank and one expired bank with a long invented name; the second shot gives the expired balance
// no reference_date (as Lazur), so the note takes the Warsaw day of fetched_at.
test("frame shots #190", async ({ page }) => {
  test.setTimeout(120_000);
  await resetHousehold();
  try {
    const today = warsawToday();
    const daysAgo = (n: number) => {
      const d = new Date(`${today}T12:00:00Z`);
      d.setUTCDate(d.getUTCDate() - n);
      return d.toISOString().slice(0, 10);
    };
    const connection = async (bank: string, status: "active" | "expired") => {
      const [c] = await sql<{ id: string }[]>`insert into public.bank_connections
        (institution_name, eb_session_id, consent_valid_until, status)
        values (${bank}, ${`invented-${crypto.randomUUID()}`}, ${status === "active" ? "2030-01-01T00:00:00Z" : `${daysAgo(9)}T10:00:00Z`},
          ${status}) returning id`;
      const [a] = await sql<{ id: string }[]>`insert into public.accounts
        (connection_id, eb_account_uid, name, currency, kind)
        values (${c!.id}, ${`invented-${crypto.randomUUID()}`}, 'Konto osobiste', 'PLN', 'current') returning id`;
      return a!.id;
    };
    const active = await connection("Lazur", "active");
    await sql`insert into public.balances (account_id, balance_type, amount_minor, currency, reference_date, fetched_at)
      values (${active}, 'ITAV', 1284350, 'PLN', null, now())`;
    const expired = await connection("Orbita", "expired");
    const [b] = await sql<{ id: string }[]>`insert into public.balances
      (account_id, balance_type, amount_minor, currency, reference_date, fetched_at)
      values (${expired}, 'ITAV', 523712, 'PLN', ${daysAgo(10)}, ${`${daysAgo(9)}T06:05:00Z`}) returning id`;

    const konta = page.locator("[data-card='konta']");
    await gotoHydrated(page, "/");
    await expect(konta.locator("[data-expired-note]")).toHaveText(/^stan z \d{1,2}\.\d{2}$/);
    await viewShot(page, konta, "H-190-konta-expired");

    await sql`update public.balances set reference_date = null where id = ${b!.id}`;
    await gotoHydrated(page, "/");
    await expect(konta.locator("[data-expired-note]")).toHaveText(/^stan z \d{1,2}\.\d{2}$/);
    await viewShot(page, konta, "H-190-konta-expired-lazur-style");
  } finally { await resetHousehold(); }
});

test("frame shots #218 ED1–ED7: pencil and trash, warning, edit, both sheets, the Cofnij toasts", async ({ page }) => {
  test.setTimeout(180_000);
  await resetHousehold();
  try {
    const f = fixtures();
    const today = warsawToday();
    const month = today.slice(0, 7);
    const ends = Array.from({ length: 10 }, (_, k) => lastDayOf(monthsBack(month, k + 1)));
    const full = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}`;
    const [item] = await sql<{ id: string }[]>`select id from public.manual_items where name = 'Kredyt hipoteczny'`;
    const id = item!.id;
    await sql`insert into public.manual_balances (item_id, as_of, amount_minor, entered_by)
      values (${id}, ${today}, 40280000, ${f.member.id})`;
    for (const [k, d] of ends.entries()) {
      await sql`insert into public.manual_balances (item_id, as_of, amount_minor, note, entered_by)
        values (${id}, ${d}, ${41015000 + k * 212000}, ${k === 0 ? "wpis z wyciągu" : null}, ${f.member.id})`;
    }
    const path = `/wiecej/aktualizacja-salda/${id}`;
    const toast = page.locator("[role=status], [role=alert]").filter({ hasText: /wpis|stan|cofnąć|Nie cofnięto/ }).last();

    await gotoHydrated(page, path);
    await page.getByLabel("Stan na").fill(ends[0]!);
    await page.getByLabel("Pozostało do spłaty").fill("402 800,00");
    await expect(page.getByTestId("manual-overwrite-warning")).toBeVisible();
    await shot(page, "ED1-warning");

    await page.getByRole("button", { name: `Edytuj wpis z ${full(ends[0]!)}` }).click();
    await expect(page.getByTestId("manual-edit-bar")).toBeVisible();
    await shot(page, "ED2-editing");

    await page.getByLabel("Stan na").fill(today);
    await page.getByRole("button", { name: "Zapisz zmianę" }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.screenshot({ path: `${OUT}/ED3-move-onto-entry.png` });
    await page.getByRole("dialog").getByRole("button", { name: "Anuluj" }).click();

    await gotoHydrated(page, path);
    await page.getByRole("button", { name: `Usuń wpis z ${full(ends[0]!)}` }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.screenshot({ path: `${OUT}/ED4-delete-sheet.png` });
    await page.getByRole("dialog").getByRole("button", { name: "Usuń", exact: true }).click();
    await expect(toast).toContainText("Usunięto wpis z");
    await page.screenshot({ path: `${OUT}/ED6-deleted-toast.png` });
    await page.getByRole("button", { name: "Cofnij" }).click();
    await expect(page.getByRole("button", { name: `Usuń wpis z ${full(ends[0]!)}` })).toBeVisible();

    await gotoHydrated(page, path);
    await page.getByLabel("Pozostało do spłaty").fill("402 700,00");
    await page.getByRole("button", { name: "Zapisz stan" }).click();
    await page.waitForURL((url) => url.pathname === "/wiecej/aktualizacja-salda");
    await expect(toast).toContainText("Zapisano stan z");
    await page.screenshot({ path: `${OUT}/ED5-saved-toast-on-list.png` });

    await sql`update public.manual_balances set amount_minor = 40260000 where item_id = ${id} and as_of = ${today}`;
    await page.getByRole("button", { name: "Cofnij" }).click();
    await expect(toast).toContainText("Nie cofnięto — wpis zmienił się w międzyczasie");
    await page.screenshot({ path: `${OUT}/ED7-changed.png` });

    await gotoHydrated(page, path);
    await page.getByRole("button", { name: `Usuń wpis z ${full(ends[1]!)}` }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Usuń", exact: true }).click();
    await expect(toast).toContainText("Usunięto wpis z");
    await page.route("**/*", async (route) => {
      if (route.request().method() === "POST" && route.request().headers()["next-action"]) await route.abort("failed");
      else await route.continue();
    });
    await page.getByRole("button", { name: "Cofnij" }).click();
    await expect(toast).toContainText("brak połączenia");
    await page.screenshot({ path: `${OUT}/ED7-offline.png` });
    await page.unroute("**/*");

    // An archive is final (the database refuses to clear it), so ED7's archived toast uses an invented item.
    const [spare] = await sql<{ id: string }[]>`insert into public.manual_items (name, item_group)
      values ('Invented #218 shots', 'zobowiazania') returning id`;
    await sql`insert into public.manual_balances (item_id, as_of, amount_minor, entered_by)
      values (${spare!.id}, ${ends[0]!}, 41015000, ${f.member.id})`;
    await gotoHydrated(page, `/wiecej/aktualizacja-salda/${spare!.id}`);
    await page.getByRole("button", { name: `Usuń wpis z ${full(ends[0]!)}` }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Usuń", exact: true }).click();
    await expect(toast).toContainText("Usunięto wpis z");
    await sql`update public.manual_items set archived_at = now() where id = ${spare!.id}`;
    await page.getByRole("button", { name: "Cofnij" }).click();
    await expect(toast).toContainText("pozycja jest zarchiwizowana");
    await page.screenshot({ path: `${OUT}/ED7-archived.png` });
  } finally {
    await sql.begin(async (tx) => {
      const gone = await tx`delete from public.manual_balances returning id`;
      if (gone.length) await tx`delete from public.activity_log where entity = 'manual_balance' and entity_id in ${tx(gone.map((r) => r.id))}`;
      const items = await tx`delete from public.manual_items where name = 'Invented #218 shots' returning id`;
      if (items.length) await tx`delete from public.activity_log where entity = 'manual_item' and entity_id in ${tx(items.map((r) => r.id))}`;
    });
    await resetHousehold();
  }
});

// /pm-cpo, 2026-10-31: the screens as they are on main, to sort the old „CLAUDE A2” frames into current and rejected.
// Invented rows only; every shot on the production build at 390 pt.
test("current shots 2026-10-31: Home, gesture, comment, selection, Miesiąc, Więcej screens, sign-in, cash", async ({ page, browser }) => {
  test.setTimeout(300_000);
  await resetHousehold();
  try {
    const today = warsawToday();
    const month = today.slice(0, 7);
    const previous = monthsBack(month, 1);
    const back = (n: number) => new Date(Date.parse(`${today}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);
    const cat = async (name: string, group: string) => {
      const [c] = await sql<{ id: string }[]>`select id from public.categories where name = ${name}`;
      return c?.id ?? category(sql, name, { group });
    };
    const food = await cat("Żywność i chemia domowa", "codzienne");
    const out = await cat("Jedzenie poza domem", "codzienne");
    const fuel = await cat("Auto — paliwo", "auto");
    const pay = await cat("Wynagrodzenie", "przychody");
    for (const [n, label, amount, c] of [[0, "Żabka", 1890, food], [0, "Orlen", 23450, null], [1, "Rossmann", 4599, null],
      [2, "Lidl", 18744, food], [3, "Pizzeria Roma", 9600, out], [5, "Netflix", 6000, null]] as const) {
      await bankRow(sql, label, { date: back(n), amount, ...(c ? { categoryId: c } : {}) });
    }
    for (const [day, label, amount, c, credit] of [[`${previous}-03`, "Biedronka", 21480, food, false],
      [`${previous}-10`, "Shell", 26010, fuel, false], [`${previous}-12`, "Restauracja Stara Kamienica", 18400, out, false],
      [`${previous}-15`, "Allegro", 8999, null, false], [`${previous}-28`, "Wynagrodzenie", 1120000, pay, true]] as const) {
      const id = await bankRow(sql, label, { date: day, amount, ...(c ? { categoryId: c } : {}) });
      if (credit) await sql`update public.transactions set direction = 'CRDT' where id = ${id}`;
    }

    await gotoHydrated(page, "/");
    await page.screenshot({ path: `${OUT}/HM-home-top.png` });
    await shot(page, "HM-home-full");

    // The row gesture, mid-swipe (left reveals the comment).
    const target = listRow(page, "Orlen");
    await target.scrollIntoViewIfNeeded();
    await target.evaluate((el) => { el.setPointerCapture = () => {}; });
    const fire = (type: string, x: number) => target.evaluate((el, e) => el.dispatchEvent(new PointerEvent(e.type, {
      bubbles: true, isPrimary: true, button: 0, pointerId: 11, pointerType: "touch", clientX: e.x, clientY: 300,
    })), { type, x });
    await fire("pointerdown", 300); await fire("pointermove", 250); await fire("pointermove", 200);
    await page.screenshot({ path: `${OUT}/HM-row-gesture-mid-swipe.png` });
    await fire("pointerup", 160);
    const comment = page.getByRole("dialog", { name: "Komentarz" });
    if (await comment.isVisible().catch(() => false)) {
      await page.screenshot({ path: `${OUT}/CM-comment-drawer.png` });
      await page.keyboard.press("Escape");
    }

    await gotoHydrated(page, "/");
    await longPress(listRow(page, "Orlen"));
    await listRow(page, "Rossmann").click();
    await page.screenshot({ path: `${OUT}/HM-selection-mode.png` });
    await page.getByRole("button", { name: /^Przypisz ·/ }).click();
    await expect(page.getByRole("dialog", { name: "Kategoria zaznaczonych" })).toBeVisible();
    await page.screenshot({ path: `${OUT}/HM-selected-category-drawer.png` });

    await gotoHydrated(page, `/miesiac?miesiac=${month}`);
    await shot(page, "MC-miesiac-przeplyw-current");
    await gotoHydrated(page, `/miesiac?miesiac=${previous}`);
    await shot(page, "MC-miesiac-przeplyw-previous-to-close");

    for (const [path, name] of [["/wiecej", "WI-wiecej"], ["/wiecej/polaczenia", "WI-polaczenia"],
      ["/wiecej/sprzedawcy", "WI-sprzedawcy"], ["/wiecej/kategorie", "WI-kategorie"]] as const) {
      await gotoHydrated(page, path);
      await shot(page, name);
    }

    // Cash has one way in: Więcej → Gotówka (Home has no „+”, checked in src 2026-10-31).
    await gotoHydrated(page, "/wiecej");
    await page.getByTestId("wiecej-gotowka-row").click();
    await page.waitForURL((url) => url.pathname === "/wiecej/gotowka");
    await shot(page, "CASH-gotowka-screen");

    // Signing in: a fresh context with no session.
    const f = fixtures();
    await sql`delete from auth.mfa_factors where user_id = ${f.newMember.id}`;
    await sql`delete from auth.sessions where user_id = ${f.newMember.id}`;
    const anon = await browser.newContext({ storageState: undefined, locale: "pl-PL", timezoneId: "Europe/Warsaw",
      viewport: page.viewportSize() ?? undefined, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
    try {
      const p = await anon.newPage();
      await p.goto("/login");
      await p.waitForFunction(() => document.documentElement.dataset.hydrated === "1");
      await p.screenshot({ path: `${OUT}/LG-login.png` });
      await passwordStepThroughUi(p);
      await expect(p.getByRole("heading", { name: "Kod weryfikacyjny" })).toBeVisible();
      await p.screenshot({ path: `${OUT}/LG-2fa-code.png` });
      await p.context().clearCookies();
      await passwordStepThroughUi(p, "newMember");
      await expect(p.getByRole("heading", { name: "Włącz kod z aplikacji" })).toBeVisible();
      await p.screenshot({ path: `${OUT}/LG-2fa-enable.png`, fullPage: true });
    } finally { await anon.close(); }
  } finally {
    const f = fixtures();
    await sql`delete from auth.mfa_factors where user_id = ${f.newMember.id}`;
    await sql`delete from auth.sessions where user_id = ${f.newMember.id}`;
    await resetHousehold();
  }
});

// B1e `cxsew` (budget spec §, owner 2026-10-27): from 1 November the current month's budget offers „Utwórz plan {Y+1}”
// while next year has no plan. Owed to /pm-cpo on/after 2026-11-01. Run on a date in November or December.
test('budget-e1 B1e next-year card on the current month', async ({ page }) => {
  const { seedBudgetFrame } = await import('./_support/budget');
  await resetHousehold();
  try {
    const seed = await seedBudgetFrame(sql);
    // The frame seed also drafts next year's plan; B1e is the state before that plan exists.
    await sql.begin(async (tx) => {
      const items = await tx<{ id: string }[]>`select id from public.budget_items where plan_id = ${seed.nextPlan}`;
      if (items.length) {
        await tx`delete from public.budget_pins where item_id in ${tx(items.map((i) => i.id))}`;
        await tx`delete from public.budget_item_payments where item_id in ${tx(items.map((i) => i.id))}`;
        await tx`delete from public.budget_items where plan_id = ${seed.nextPlan}`;
      }
      await tx`delete from public.budget_plans where id = ${seed.nextPlan}`;
    });
    await gotoHydrated(page, `/miesiac/budzet?miesiac=${seed.current}`);
    const card = page.getByText(`Utwórz plan ${seed.year + 1}`).first();
    await expect(card).toBeVisible();
    await shot(page, 'B1e-cxsew-next-year-card');
    await viewShot(page, card, 'B1e-cxsew-next-year-card-view');
  } finally { await resetHousehold(); }
});
