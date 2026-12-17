// Screenshots of the CZĘŚCI card for the frame-fidelity check (AGENTS.md „A screen is checked against its frame before
// it is pushed”; spec .ai/specs/2026-11-09-czesci-card-in-details.md §12): each file is named
// <frame>-<pen.dev node id>-<state>. Runs only with FINHUB_SHOT_DIR set; skipped in the normal suite.
// `FINHUB_SHOT_DIR=<dir> npx playwright test tests/e2e/czesci.shots.spec.ts`
//
// Data from the frames' own content (CZ1 `x3AFu` … CZ9 `oA9kM`, .ai/design/split-part-comments/frames/NOTE.md), every
// value invented: „Lidl”, 248,50 zł, 4.10.2026; remainder Żywność i chemia domowa 158,50, Prezenty i wsparcie 60,00
// pinned to „Prezenty i okazje” with a part comment, Zdrowie i uroda 30,00 one-off; the whole comment „zakupy na
// weekend”; the year's items „Prezenty i okazje”, „Dom i ogród”, „Wakacje 2026”. The part comment carries a second line
// so the marker shows its „…” (§4.1). CZ6's „Maksymalnie 12 345,67 zł” needs a second Lidl of 12 375,68 zł.
import { expect, test, type Locator, type Page } from "@playwright/test";
import postgres from "postgres";
import { DB_URL, STATE_PATHS, bankRow, category, fixtures, gotoHydrated, resetHousehold } from "./_support";
import { czRpc, czSplit } from "./_support/czesci";

const sql = postgres(DB_URL, { prepare: false });
const OUT = process.env["FINHUB_SHOT_DIR"] ?? "";
test.skip(OUT === "", "set FINHUB_SHOT_DIR to take the fidelity screenshots");
test.use({ locale: "pl-PL", timezoneId: "Europe/Warsaw", storageState: STATE_PATHS.member });

const DAY = "2026-10-04";
const YEAR = 2026;
const MONTH = "2026-10";
const FOOD = "Żywność i chemia domowa";
const GIFTS = "Prezenty i wsparcie";
const HEALTH = "Zdrowie i uroda";
const GIFTS_COMMENT = "na urodziny, dla chrześnicy\nkartka i kwiaty";
const WHOLE_COMMENT = "zakupy na weekend";

test.beforeAll(async () => { await resetHousehold(); });
// Every test leaves the household as global setup left it (#102).
test.afterEach(async () => { await resetHousehold(); });
test.afterAll(async () => { await sql.end(); });

/** Hydrated, the web fonts in, and every finite animation (Expand, Sheet) finished, instead of a fixed pause. */
async function settle(page: Page) {
  await page.waitForFunction(() => document.documentElement.dataset.hydrated === "1");
  await page.evaluate(async () => {
    await document.fonts.ready;
    const running = document.getAnimations().filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity);
    await Promise.all(running.map((animation) => animation.finished.catch(() => undefined)));
  });
}

async function shot(page: Page, name: string) {
  await settle(page);
  await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: true });
}

/** A viewport shot with `target` centred: a sheet, or a panel the fixed tab bar would cover in a full-page shot. */
async function viewShot(page: Page, target: Locator, name: string) {
  await target.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await settle(page);
  await page.screenshot({ path: `${OUT}/${name}.png` });
}

async function categoryId(name: string, group: string): Promise<string> {
  const [found] = await sql<{ id: string }[]>`select id from public.categories where name = ${name} limit 1`;
  return found?.id ?? category(sql, name, { group });
}

interface Frame { cats: Record<"food" | "gifts" | "health" | "home" | "travel", string>; items: Record<"gifts" | "home" | "travel", string> }

/** The frames' categories, their sides in the 2026 plan and the year's three items (CZ5's list). */
async function frameBudget(): Promise<Frame> {
  const cats = {
    food: await categoryId(FOOD, "codzienne"),
    gifts: await categoryId(GIFTS, "osobiste"),
    health: await categoryId(HEALTH, "osobiste"),
    home: await categoryId("Remont i ogród", "dom"),
    travel: await categoryId("Podróże", "rozrywka"),
  };
  const [plan] = await sql<{ id: string }[]>`insert into public.budget_plans(year) values(${YEAR})
    on conflict(year) do update set year = excluded.year returning id`;
  for (const c of Object.values(cats)) {
    await sql`insert into public.budget_category_sides(plan_id, category_id, side) values(${plan!.id}, ${c}, 'wydatki')
      on conflict do nothing`;
  }
  const items = {} as Frame["items"];
  for (const [key, name, cat] of [["gifts", "Prezenty i okazje", cats.gifts], ["home", "Dom i ogród", cats.home], ["travel", "Wakacje 2026", cats.travel]] as const) {
    await sql.begin(async (tx) => {
      const [item] = await tx<{ id: string }[]>`insert into public.budget_items(plan_id, name, kind, category_id, suggestion)
        values(${plan!.id}, ${name}, 'wydatek', ${cat}, false) returning id`;
      items[key] = item!.id;
      await tx`insert into public.budget_item_payments(item_id, month, amount_minor) values(${item!.id}, 10, 50000)`;
    });
  }
  return { cats, items };
}

/**
 * A „Lidl” of `amount` on 4.10.2026 with the whole comment. Split (unless `unsplit`) as the frames draw it: Prezenty
 * 60,00 pinned with its comment, Zdrowie 30,00 one-off, the rest Żywność. Through the members' own RPCs (`czesci.ts`).
 */
async function lidl(frame: Frame, amount: number, options: { unsplit?: boolean } = {}): Promise<string> {
  const id = await bankRow(sql, "Lidl", {
    date: DAY, amount, categoryId: frame.cats.food, description: "LIDL SP. Z O.O. WARSZAWA",
    merchantKey: `invented-lidl-${crypto.randomUUID().slice(0, 8)}`, merchantSource: "description",
  });
  await sql`insert into public.transaction_comments (transaction_id, body, updated_by)
    values (${id}, ${WHOLE_COMMENT}, ${fixtures().member.id})`;
  if (options.unsplit) return id;
  await czSplit(sql, id, amount, frame.cats.food, [
    { categoryId: frame.cats.gifts, amountMinor: 6000 }, { categoryId: frame.cats.health, amountMinor: 3000 },
  ]);
  await czRpc(sql, "save_czesci", { id, save: { comments: [], removed: [], budget: [
    { part: frame.cats.gifts, place: "pin", itemId: frame.items.gifts },
    { part: frame.cats.health, place: "one_off", itemId: null },
  ] } });
  await czRpc(sql, "save_part_comment", { id, part: frame.cats.gifts, body: GIFTS_COMMENT });
  return id;
}

const readPart = (page: Page, name: string) =>
  page.locator("[data-split-part]").filter({ has: page.locator("[data-part-badge]").getByText(name, { exact: true }) });
const editor = (page: Page) => page.locator("[data-czesci-editor]");

async function openEditor(page: Page, id: string) {
  await gotoHydrated(page, `/transakcje/${id}`);
  await page.locator("[data-split-edit], [data-split-entry]").click();
  await expect(editor(page)).toBeVisible();
}

test("CZ1–CZ3: the CZĘŚCI card in read mode, panels and the part comment", async ({ page }) => {
  test.setTimeout(180_000);
  const id = await lidl(await frameBudget(), 24850);
  await gotoHydrated(page, `/transakcje/${id}`);
  await expect(readPart(page, GIFTS).locator("[data-part-pin]")).toBeVisible();
  await expect(readPart(page, GIFTS).locator("[data-part-comment]")).toContainText("…");
  await expect(readPart(page, HEALTH).locator("[data-part-one-off]")).toBeVisible();
  await shot(page, "CZ1-x3AFu-read");

  // CZ2: the pinned part's panel — the part comment filled (author · time), „Przypięta do …” with „Odepnij”.
  const gifts = readPart(page, GIFTS);
  await gifts.locator("[data-split-part-trigger]").click();
  await expect(gifts.locator("[data-budget-unpin]")).toBeVisible();
  await expect(gifts.locator("[data-part-comment-author]")).toBeVisible();
  await shot(page, "CZ2-MR2bU-pinned-panel");
  await viewShot(page, gifts.locator("[data-part-comment-section]"), "CZ2-MR2bU-part-comment-filled");

  // CZ3: the one-off part's panel — „Dodaj komentarz do tej części”, „Oznaczona jako jednorazowa” with „Zdejmij”.
  const health = readPart(page, HEALTH);
  await health.locator("[data-split-part-trigger]").click();
  await expect(health.locator("[data-budget-unflag]")).toBeVisible();
  await expect(health.locator("[data-part-comment-empty]")).toHaveText("Dodaj komentarz do tej części");
  await expect(gifts.locator("[data-split-part-trigger]")).toHaveAttribute("aria-expanded", "false");
  await shot(page, "CZ3-MRPVw-one-off-panel");
  await viewShot(page, health.locator("[data-part-comment-section]"), "CZ3-MRPVw-part-comment-empty");
  // The part comment's in-place editor (field, n/500, Anuluj | Zapisz).
  await health.locator("[data-part-comment-card]").click();
  await expect(health.locator("[data-part-comment-field]")).toBeVisible();
  await viewShot(page, health.locator("[data-part-comment-editor]"), "CZ3-MRPVw-part-comment-editing");
  await health.locator("[data-part-comment-cancel]").click();

  // The remainder's panel: neither pinned nor one-off, the two Expand action lines.
  const food = readPart(page, FOOD);
  await food.locator("[data-split-part-trigger]").click();
  await expect(food.locator("[data-budget-pin]")).toBeVisible();
  await shot(page, "CZ1-x3AFu-remainder-panel");
});

test("CZ4, CZ5, CZ8, CZ9: the editor in place, a row's panel, the × sheet, the leave sheet", async ({ page }) => {
  test.setTimeout(180_000);
  const id = await lidl(await frameBudget(), 24850);
  await openEditor(page, id);
  await expect(page.getByRole("textbox", { name: `Kwota części: ${GIFTS}`, exact: true })).toHaveValue("60,00");
  await shot(page, "CZ4-Ojka6-edit");

  // CZ5: „Komentarz i budżet” of the pinned part — the comment field with n/500, the three places, the year's items.
  const line = page.getByRole("button", { name: `Komentarz i budżet: ${GIFTS}`, exact: true });
  await line.click();
  await expect(page.locator("[data-editor-items]")).toBeVisible();
  for (const name of ["Prezenty i okazje", "Dom i ogród", "Wakacje 2026"]) {
    await expect(page.locator("[data-editor-item]").filter({ hasText: name })).toBeVisible();
  }
  await shot(page, "CZ5-z4iiK-row-panel-pin-items");
  await line.click();
  await expect(page.locator("[data-editor-piece-panel]")).toHaveCount(0);

  // CZ8: × on a part that has a comment, with the quote card.
  await page.getByRole("button", { name: `Usuń część: ${GIFTS}`, exact: true }).click();
  const keep = page.getByRole("dialog", { name: "Zachować komentarz tej części?" });
  await expect(keep.locator("[data-editor-remove-quote]")).toBeVisible();
  await viewShot(page, keep, "CZ8-Clz6d-remove-comment-sheet");
  await keep.locator("[data-editor-remove-cancel]").click();
  await expect(keep).toBeHidden();

  // CZ9: „‹ Transakcje” with an unsaved change.
  await page.getByRole("textbox", { name: `Kwota części: ${HEALTH}`, exact: true }).fill("35,00");
  await page.locator("[data-back]").click();
  const leave = page.getByRole("dialog", { name: "Porzucić zmiany?" });
  await expect(leave.locator("[data-editor-leave-discard]")).toBeVisible();
  await viewShot(page, leave, "CZ9-oA9kM-leave-sheet");
  await leave.locator("[data-editor-leave-cancel]").click();
  await expect(leave).toBeHidden();
});

test("CZ6: over the limit (AC32, five-digit maximum) and an unreadable amount (AC32a)", async ({ page }) => {
  test.setTimeout(180_000);
  // 12 375,68 − 30,00 (Zdrowie) − 0,01 = 12 345,67, the five-digit „Maksymalnie” under Prezenty.
  const id = await lidl(await frameBudget(), 1_237_568);
  await openEditor(page, id);
  const gifts = page.getByRole("textbox", { name: `Kwota części: ${GIFTS}`, exact: true });
  await gifts.fill("13000,00");
  await expect(editor(page).getByText(/^Maksymalnie 12\s345,67\szł$/)).toBeVisible();
  await expect(page.locator("[data-editor-hint]")).toHaveText(
    "Reszta musi zostać większa od zera. Żeby przenieść całą kwotę, zmień kategorię transakcji.",
  );
  await expect(page.locator("[data-editor-save]")).toBeDisabled();
  await shot(page, "CZ6-hWFh7-over-limit");

  await gifts.fill("12,505");
  await expect(editor(page).getByText("Wpisz kwotę, np. 12,50", { exact: true })).toBeVisible();
  await expect(editor(page).getByText(/Maksymalnie/)).toHaveCount(0);
  await shot(page, "CZ6-hWFh7-amount-unreadable");
});

test("CZ7: an unsplit transaction in edit mode", async ({ page }) => {
  test.setTimeout(180_000);
  const id = await lidl(await frameBudget(), 24850, { unsplit: true });
  await openEditor(page, id);
  await expect(page.locator("[data-editor-save]")).toBeDisabled();
  await expect(page.locator("[data-editor-piece-line]")).toHaveCount(0);
  await shot(page, "CZ7-hRvFw-unsplit-edit");
});

test("AC78: the list row under a part's category shows that part's comment", async ({ page }) => {
  test.setTimeout(180_000);
  const frame = await frameBudget();
  await lidl(frame, 24850);
  const base = `/transakcje?zakres=miesiac&miesiac=${MONTH}`;
  const lidlRow = () => page.locator("li").filter({ hasText: "Lidl" }).first();

  // The full list: only the whole comment (AC68), for contrast.
  await gotoHydrated(page, base);
  await expect(lidlRow().locator("[data-comment-line]")).toHaveText(WHOLE_COMMENT);
  await viewShot(page, lidlRow(), "P7-J1hXgj-czesci-list-whole-comment");

  // Under Prezenty i wsparcie: that part's comment.
  await gotoHydrated(page, `${base}&kategoria=${frame.cats.gifts}`);
  await expect(lidlRow().locator("[data-comment-line]")).toContainText("na urodziny, dla chrześnicy");
  await viewShot(page, lidlRow(), "P7-J1hXgj-czesci-list-under-category");
});
