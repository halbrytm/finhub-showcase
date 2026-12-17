/**
 * Sosna Bank and own-transfer pairing (#102): the upload through Połączenia, and linking two sides through
 * the picker, breaking the pair and Cofnij. The parser's refusals, the server action's access and size
 * check, the pairs' effect on totals and the candidates' paging are Vitest: tests/sosna-*.
 */
import { expect, test, type Page } from "@playwright/test";
import { STATE_PATHS, connect, fixtures, gotoHydrated, resetHousehold } from "./_support";

const sql = connect();
test.use({ storageState: STATE_PATHS.member });
test.beforeAll(resetHousehold);
test.afterAll(async () => { await sql.end(); });

// ---- Upload (#84) --------------------------------------------------------------------------------

const OWN = "33333333333333333333333333";
function xml(rows: { id: string; booking: string; balance: string }[]): Buffer {
  const operation = (r: { id: string; booking: string; balance: string }, num: number) => {
    const fields: Record<string, string> = {
      id: r.id, data_waluty: r.booking, data_ksiegowa: r.booking, rodzaj: "Przelew wymyslony",
      rachunek_o: "55555555555555555555555555", rachunek_n: OWN, kwota: "85.40", saldo_po_operacji: r.balance,
      strona: "WN", waluta: "PLN", nazwa1: "Wymyslony sklep", tresc1: "Tytul wymyslony",
    };
    return `<operacja num="${num}">${Object.entries(fields).map(([k, v]) => `<${k}>${v}</${k}>`).join("")}</operacja>`;
  };
  return Buffer.from(`<?xml version="1.0" encoding="ISO-8859-2"?><operacje>${rows.map(operation).join("")}</operacje>`, "ascii");
}

test("Sosna AC10/14/17/12/18/AC5: an upload, a repeat and an older file show the current balance and a masked account, never an alarm; a file over 1 MB is refused before it is sent", async ({ page }) => {
  const tag = `invented-84-${crypto.randomUUID().slice(0, 8)}`;
  const accountName = "Sosna Bank Fikcyjna";
  const [account] = await sql<{ id: string }[]>`insert into public.accounts (name, display_name, kind, currency, own_number)
    values (${accountName}, ${accountName}, 'savings', 'PLN', ${`PL${OWN}`}) returning id`;
  await sql`insert into public.member_profiles (user_id, display_name) values (${fixtures().member.id}, 'Fikcyjna Osoba')`;
  const counts = async () => (await sql<{ uploads: number; transactions: number }[]>`select
    (select count(*)::int from public.account_uploads where account_id = ${account!.id}) as uploads,
    (select count(*)::int from public.transactions where account_id = ${account!.id}) as transactions`)[0]!;
  const pick = async (bytes: Buffer) => {
    await page.getByTestId("sosna-file").setInputFiles({ name: "invented.xml", mimeType: "text/xml", buffer: bytes });
    return page.getByTestId("sosna-outcome");
  };
  await gotoHydrated(page, "/wiecej/polaczenia");
  const card = page.getByTestId("sosna-card");
  await expect(card).toContainText("Sosna Bank");
  await expect(card.getByRole("button", { name: "Wgraj plik z Sosna Bank" })).toBeVisible();
  await expect(card.getByTestId("sosna-account")).toHaveCount(0);

  // AC5: a file over 1 MB never leaves the browser.
  let actionPosts = 0;
  page.on("request", (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname === "/wiecej/polaczenia") actionPosts++;
  });
  await expect(await pick(Buffer.alloc(1_048_577, 65))).toContainText("To nie jest wyciąg XML z Sosna Bank");
  expect(actionPosts, "a >1 MB file must be refused before sending").toBe(0);
  expect(await counts()).toEqual({ uploads: 0, transactions: 0 });

  const newer = xml([{ id: `${tag}-new`, booking: "2026-04-10", balance: "401.01" }, { id: `${tag}-old`, booking: "2026-03-08", balance: "1250.00" }]);
  await expect(await pick(newer)).toContainText("Dodano 2 nowe · 0 już było · stan na 10.04: 401,01 zł");
  await expect(card.getByTestId("sosna-account-name")).toHaveText(accountName);
  await expect(card.getByTestId("sosna-account-number")).toHaveText("•••• 3333");
  await expect(card.getByTestId("sosna-account-through")).toHaveText("dane do 10.04");
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Warsaw", day: "numeric", month: "2-digit" }).formatToParts(new Date());
  const today = `${Number(parts.find((part) => part.type === "day")!.value)}.${parts.find((part) => part.type === "month")!.value}`;
  await expect(card.getByTestId("sosna-account-uploaded")).toHaveText(`wgrany ${today} · Fikcyjna Osoba`);
  expect(await page.content()).not.toContain(OWN);
  await expect(card.getByText(/alarm|zgoda|synchronizacj/i)).toHaveCount(0);
  expect(await page.locator("[data-testid='connection-card'], [data-testid='sosna-card'], [data-testid='backup-card']")
    .evaluateAll((elements) => elements.map((element) => element.getAttribute("data-testid"))))
    .toEqual(["connection-card", "sosna-card", "backup-card"]);
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(card.getByRole("button", { name: "Wgraj plik z Sosna Bank" })).toBeVisible();
  await expect(await pick(newer)).toContainText("Dodano 0 nowych · 2 już były · stan na 10.04: 401,01 zł");
  await expect(await pick(xml([{ id: `${tag}-older`, booking: "2026-02-08", balance: "999.99" }])))
    .toContainText("Dodano 1 nową · 0 już było · stan na 10.04: 401,01 zł");
  await expect(card.getByTestId("sosna-account-through")).toHaveText("dane do 10.04");
  expect((await counts()).transactions).toBe(3);
  await gotoHydrated(page, "/");
  await expect(page.getByText(/Sosna Bank.*alarm/i)).toHaveCount(0);
});

// ---- Linking two sides (#86) ---------------------------------------------------------------------

const ownBank = "PL12345678901234567890123456";
const ownSosna = "PL65432109876543210987654321";

async function pairingFixture() {
  const tag = `Invented pair ${crypto.randomUUID().slice(0, 8)}`;
  const [connection] = await sql<{ id: string }[]>`insert into public.bank_connections (institution_name, eb_session_id, consent_valid_until, status)
    values ('Lazur', ${`invented-${crypto.randomUUID()}`}, '2030-01-01T00:00:00Z', 'active') returning id`;
  const [bank] = await sql<{ id: string }[]>`insert into public.accounts (connection_id, eb_account_uid, name, currency, kind, own_number)
    values (${connection!.id}, ${`invented-${crypto.randomUUID()}`}, ${tag}, 'PLN', 'current', ${ownBank}) returning id`;
  const [raw] = await sql<{ id: string }[]>`insert into public.raw_payloads (connection_id, endpoint, page_index, payload, http_status)
    values (${connection!.id}, 'invented', 0, ${sql.json({ invented: true })}, 200) returning id`;
  const [sosnaAccount] = await sql<{ id: string }[]>`insert into public.accounts (name, display_name, kind, currency, own_number)
    values (${tag}, ${`${tag} Sosna`}, 'savings', 'PLN', ${ownSosna}) returning id`;
  const [upload] = await sql<{ id: string }[]>`insert into public.account_uploads
    (account_id, uploaded_by, rows_added, rows_present, newest_booking_date, oldest_resolved_date, balance_minor, balance_as_of, file)
    values (${sosnaAccount!.id}, ${fixtures().member.id}, 0, 0, '2026-06-16', '2026-06-10', 800000, '2026-06-16',
      ${Buffer.from("invented", "utf8")}) returning id`;
  await sql`update public.pairing_settings set enabled = false, window_days = 4`;
  async function row(label: string, account: "bank" | "sosna", direction: "DBIT" | "CRDT", opts: {
    day?: string; amount?: number; counterparty?: string | null; status?: "BOOK" | "HOLD";
  } = {}) {
    const day = opts.day ?? "2026-06-12";
    const status = opts.status ?? "BOOK";
    const [result] = account === "sosna"
      ? await sql<{ id: string }[]>`insert into public.transactions
        (origin, upload_id, account_id, entry_reference, booking_date, transaction_date_resolved, status, amount_minor, currency,
         direction, merchant_display, counterparty_number)
        values ('upload', ${upload!.id}, ${sosnaAccount!.id}, ${crypto.randomUUID()}, ${day}, ${day}, ${status},
          ${opts.amount ?? 4367}, 'PLN', ${direction}, ${label}, ${opts.counterparty ?? null}) returning id`
      : await sql<{ id: string }[]>`insert into public.transactions
        (account_id, entry_reference, booking_date, transaction_date_resolved, status, amount_minor, currency, direction,
         raw_payload_id, merchant_display, counterparty_number)
        values (${bank!.id}, ${crypto.randomUUID()}, ${status === "BOOK" ? day : null}, ${day}, ${status},
          ${opts.amount ?? 4367}, 'PLN', ${direction}, ${raw!.id}, ${label}, ${opts.counterparty ?? null}) returning id`;
    return result!.id;
  }
  return { tag, sosna: `${tag} Sosna`, row };
}
const pairedIds = async (ids: string[]) => (await sql<{ transaction_id: string }[]>`select transaction_id from public.transaction_pair_members
  where transaction_id in ${sql(ids)} order by transaction_id`).map((r) => r.transaction_id);
const listRow = (page: Page, label: string) => page.getByText(label, { exact: true }).locator("xpath=ancestor::li");

test("pairing AC16/31/32/33, T3–T6, S15/16: an offer on both sides, the picker, both sides marked on the list, an immediate break, Cofnij, a broken row offered again; Połącz only in ⋯ for an ordinary row; cash, expired hold, pre-2026 and bad ids never reach the picker; an unsafe wroc is ignored", async ({ page }) => {
  const f = await pairingFixture();
  const debitLabel = `${f.tag} debit`;
  const creditLabel = `${f.tag} credit`;
  const debit = await f.row(debitLabel, "sosna", "DBIT", { counterparty: ownBank });
  const credit = await f.row(creditLabel, "bank", "CRDT");
  await gotoHydrated(page, `/transakcje/${debit}`);
  await expect(page.locator("[data-details-date]")).toContainText(f.sosna);
  // The header card's account strip was removed (owner, 2026-10-27); the account is named in the date line above.
  await expect(page.locator("[aria-label='Transakcja']")).not.toHaveClass(/border-account-/);
  const offer = page.locator("[data-pair-section='offer']");
  await expect(offer).toContainText("wpływem");
  await offer.getByRole("link", { name: "Połącz z drugą stroną" }).click();
  await expect(page.getByRole("heading", { name: "Połącz z drugą stroną" })).toBeVisible();
  await expect(page.getByRole("heading", { name: /Pasujące wpływy/i })).toContainText("±4 dni");
  await expect(page.locator("[data-candidate]")).toHaveCount(1);
  await expect(page.locator("[data-candidate]")).toContainText("Lazur");
  await page.locator("[data-picker-link]").click();
  await expect(page).toHaveURL(new RegExp(`/transakcje/${debit}(\\?|$)`));
  await expect(page.locator("[data-pair-section='paired'] [data-pair-note]")).toContainText("Połączone ręcznie");
  await expect(page.locator("[data-pair-partner]")).toContainText(creditLabel);
  await expect(page.locator("[data-pair-partner]")).toContainText("+43,67 zł");
  expect(await pairedIds([debit, credit])).toEqual([debit, credit].sort());

  await gotoHydrated(page, "/transakcje?miesiac=2026-06");
  await expect(listRow(page, debitLabel).locator("div[class*='border-account-']")).toHaveCount(0); // List AC7: account strip removed.
  await expect(listRow(page, debitLabel)).toContainText(f.sosna);
  await expect(listRow(page, creditLabel).locator("div[class*='border-account-']")).toHaveCount(0);
  await expect(listRow(page, creditLabel)).toContainText("Lazur");
  await expect(listRow(page, debitLabel).locator("[data-paired-with]")).toHaveText("Lazur");
  await expect(listRow(page, creditLabel).locator("[data-paired-with]")).toHaveText(f.sosna);
  const [sosna] = await sql<{ id: string }[]>`select id from public.accounts where display_name = ${f.sosna}`;
  await gotoHydrated(page, `/transakcje?miesiac=2026-06&konto=${sosna!.id}`);
  await expect(listRow(page, debitLabel)).toBeVisible();
  await expect(listRow(page, creditLabel)).toHaveCount(0);

  await gotoHydrated(page, `/transakcje/${credit}`);
  await expect(page.locator("[data-pair-partner]")).toContainText(f.sosna);
  await expect(page.locator("[data-pair-partner]")).toContainText("−43,67 zł");
  // Each break and Cofnij is read from the database only after the screen confirms it.
  await page.locator("[data-pair-break]").click();
  await expect(page.getByRole("status")).toContainText("Cofnij");
  await expect(page.locator("[data-pair-section='paired']")).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(await pairedIds([debit, credit])).toEqual([]);
  await page.getByRole("button", { name: "Cofnij" }).click();
  await expect(page.locator("[data-pair-section='paired']")).toBeVisible();
  expect(await pairedIds([debit, credit])).toEqual([debit, credit].sort());
  await page.locator("[data-pair-break]").click();
  await expect(page.getByRole("status")).toContainText("Cofnij");
  await expect(page.locator("[data-pair-section='paired']")).toHaveCount(0);
  expect(await pairedIds([debit, credit])).toEqual([]);
  await gotoHydrated(page, "/transakcje?miesiac=2026-06");
  await expect(listRow(page, debitLabel).locator("[data-paired-with]")).toHaveCount(0);
  await gotoHydrated(page, `/transakcje/${debit}`);
  await page.getByRole("link", { name: "Połącz z drugą stroną" }).click();
  await expect(page.locator("[data-candidate]")).toHaveCount(1); // a broken row is offered again

  // S15/AC33 (formerly a test of its own).
  const ordinary = await f.row(`${f.tag} ordinary`, "bank", "DBIT", { amount: 9881 });
  const plausibleCredit = await f.row(`${f.tag} plausible credit`, "bank", "CRDT", { amount: 9884, counterparty: ownSosna });
  const [cash] = await sql<{ id: string }[]>`insert into public.transactions
    (origin, status, currency, transaction_date_resolved, amount_minor, direction, merchant_display, category_id, category_source, created_by)
    values ('manual', 'BOOK', 'PLN', '2026-06-12', 9881, 'DBIT', ${`${f.tag} cash`}, ${fixtures().ids.categories!}, 'manual',
      ${fixtures().member.id}) returning id`;
  const old = await f.row(`${f.tag} old`, "bank", "DBIT", { day: "2025-12-31", amount: 9882 });
  const hold = await f.row(`${f.tag} hold`, "bank", "DBIT", { status: "HOLD", amount: 9883 });
  // #141: a pending hold is valid now; retain this refusal case with an expired hold.
  await sql`update public.transactions set hold_state = 'expired' where id = ${hold}`;
  await gotoHydrated(page, `/transakcje/${plausibleCredit}`);
  await expect(page.locator("[data-pair-section='offer']")).toContainText("wydatkiem");
  await gotoHydrated(page, `/transakcje/${ordinary}`);
  await expect(page.locator("[data-pair-section]")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Połącz z drugą stroną" })).toHaveCount(0);
  await page.getByRole("button", { name: "Więcej" }).click();
  await page.getByRole("menuitem", { name: "Połącz" }).click();
  await expect(page.locator("[data-picker-empty]")).toHaveText("Nie ma pasującego wpływu. Wgraj nowszy plik lub sprawdź datę.");
  for (const id of [cash!.id, old, hold, "not-a-uuid", crypto.randomUUID()]) {
    await gotoHydrated(page, `/transakcje/${id}/polacz`);
    await expect(page.getByRole("heading", { name: "Nie ma takiej strony" }), id).toBeVisible();
  }
  await gotoHydrated(page, `/transakcje/${ordinary}/polacz?wroc=${encodeURIComponent("https://evil.example")}`);
  await expect(page.locator("[data-back]")).toHaveAttribute("href", `/transakcje/${ordinary}?wroc=%2Ftransakcje%3Fmiesiac%3D2026-06`);
});


// #141 extends the existing critical flow, not a task-named e2e file. All totals/RLS/races are Vitest.
test("#141 AC31/44: pending hold offered in picker, details link both ways, hourglass remains, break and Cofnij", async ({ page }) => {
  await resetHousehold();
  try {
    const f = await pairingFixture();
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Warsaw", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
    const holdLabel = `${f.tag} pending`, creditLabel = `${f.tag} incoming`;
    const h = await f.row(holdLabel, "bank", "DBIT", { status: "HOLD", day: today, counterparty: ownSosna });
    const r = await f.row(creditLabel, "sosna", "CRDT", { day: today });
    await gotoHydrated(page, `/transakcje/${r}/polacz`);
    await expect(page.locator(`[data-candidate] input[value="${h}"]`)).toHaveCount(1);
    await page.locator("[data-picker-link]").click();
    await expect(page.locator("[data-pair-section='paired']")).toBeVisible();
    await page.locator("[data-pair-partner]").click();
    await expect(page).toHaveURL(new RegExp(`/transakcje/${h}(\\?|$)`));
    await expect(page.locator("[data-pair-partner]")).toContainText(creditLabel);
    await gotoHydrated(page, `/transakcje?miesiac=${today.slice(0, 7)}`);
    await expect(listRow(page, holdLabel)).toContainText("oczekuje na zaksięgowanie");
    await expect(listRow(page, holdLabel).locator("[data-paired-with]")).toContainText(f.sosna);
    await gotoHydrated(page, `/transakcje/${h}`);
    await page.locator("[data-pair-break]").click();
    await expect(page.getByRole("status")).toContainText("Cofnij");
    await expect(page.locator("[data-pair-section='offer']")).toBeVisible();
    await page.getByRole("button", { name: "Cofnij" }).click();
    await expect(page.locator("[data-pair-section='paired']")).toBeVisible();
  } finally {
    await resetHousehold();
  }
});
