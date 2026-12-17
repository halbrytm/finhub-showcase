/**
 * The split (#102; spec .ai/specs/2026-10-08-split-transaction.md §5, §8), since CZĘŚCI 3.4
 * (.ai/specs/2026-11-09-czesci-card-in-details.md §4.2, §4.8) edited in place in the details' CZĘŚCI editor
 * (`?edycja=czesci`) instead of the removed Podziel screen: the keystroke-by-keystroke remainder, its picker, one save
 * and the details it draws, a failed save, the badges at 390 pt and in the by-category view, bulk around a split row,
 * the cash sheet's link, the list redrawn by client Back, a hold booked mid-edit, and the entry points (AC75–AC77).
 * The save's rules and refusals are Vitest: tests/split-s1, tests/split-s3-s4, tests/split-hold, tests/part-comments-save.
 */
import { expect, test, type Page } from "@playwright/test";
import {
  STATE_PATHS, bankRow, category, cashRow, choose, connect, fixtures, gotoHydrated, longPress, resetHousehold,
  categoryScreen, row, swipe, warsawToday, newSince,
} from "./_support";
import { czSplit } from "./_support/czesci";

const sql = connect();
const day = warsawToday();
const month = day.slice(0, 7);
test.use({ storageState: STATE_PATHS.member, locale: "pl-PL", timezoneId: "Europe/Warsaw" });
test.beforeAll(resetHousehold);
test.afterAll(async () => { await sql.end(); });

const token = () => `Invented split ${crypto.randomUUID().slice(0, 8)}`;
/** `save_split` is revoked from members since CZĘŚCI 3.4: the member's split goes through `save_czesci`. */
async function split(id: string, remainder: string, parts: { categoryId: string; amountMinor: number }[], member = fixtures().member.id) {
  const [r] = await sql`select amount_minor::int from public.transactions where id = ${id}`;
  await czSplit(sql, id, r!.amount_minor as number, remainder, parts, member);
}
const saved = (id: string) => sql`select category_id, amount_minor::int from public.transaction_split_parts
  where transaction_id = ${id} order by category_id`;
const editor = (page: Page) => page.locator("[data-czesci-editor]");
const remainder = (page: Page) => page.locator("[data-editor-remainder-amount]");
const hint = (page: Page) => page.locator("[data-editor-hint]");
const partRows = (page: Page) => page.locator('[data-editor-row="part"]');
const save = (page: Page) => page.locator("[data-editor-save]");
const leave = (page: Page) => page.getByRole("dialog", { name: "Porzucić zmiany?" });
async function choosePart(page: Page, name: string) {
  const picker = page.getByRole("dialog", { name: "Kategoria części" });
  await choose(picker, name);
  await expect(picker).toHaveCount(0);
}
async function add(page: Page, name: string) {
  await page.locator("[data-editor-add]").click();
  await choosePart(page, name);
  return page.getByRole("textbox", { name: `Kwota części: ${name}`, exact: true });
}
/** The editor from its address (CZĘŚCI AC21). */
async function open(page: Page, id: string) {
  await gotoHydrated(page, `/transakcje/${id}?edycja=czesci`);
  await expect(editor(page)).toBeVisible();
}
/** 248,50 zł with three invented categories, the first one the row's own. */
async function basic(options: { cash?: boolean } = {}) {
  const t = token();
  const names = [`${t} A`, `${t} B`, `${t} C`];
  const c = [];
  for (const name of names) c.push(await category(sql, name));
  const id = options.cash ? await cashRow(sql, t, { date: day, amount: 24850, categoryId: c[0]! })
    : await bankRow(sql, t, { date: day, amount: 24850, categoryId: c[0]! });
  return { t, names, c, id };
}

// Split spec AC4/5/7–10/12, as CZĘŚCI §4.2 keeps them (the hint and messages are Podziel's; AC29, AC30, AC32): the
// remainder at each keystroke, the warning-ink remainder and „Maksymalnie” when over (standard: warning-ink, not red),
// remove, and leaving with an unsaved part now asks CZ9 (CZĘŚCI AC39) and saves nothing (AC40).
test("AC4/AC5/AC7–AC10/AC12 + CZĘŚCI AC29/AC30/AC32/AC39/AC40: initial state, focus, the remainder at each keystroke, warning-ink and Maksymalnie when over, empty/zero/odd input, remove, ‹ asks", async ({ page }) => {
  const f = await basic();
  await open(page, f.id);
  await expect(partRows(page)).toHaveCount(0);
  await expect(remainder(page)).toHaveText("248,50 zł");
  await expect(page.locator('[data-editor-row="remainder"]')).toContainText(f.names[0]!);
  await expect(hint(page)).toHaveText("Reszta to kwota transakcji minus pozostałe części — liczy się sama. Kategorię reszty zmienisz tapnięciem.");
  await expect(save(page)).toBeDisabled();
  const input = await add(page, f.names[1]!);
  await expect(input).toHaveValue("");
  await expect(input).toBeFocused();
  await expect(remainder(page)).toHaveText("248,50 zł");
  await expect(save(page)).toBeDisabled();
  await expect(hint(page)).toHaveText("Kursor stoi w polu nowej części. Reszta przeliczy się od pierwszej cyfry. Pusta kwota albo 0,00 wyłącza „Zapisz”.");
  for (const [key, expected] of [["6", "242,50 zł"], ["0", "188,50 zł"], [",", "188,50 zł"], ["5", "188,00 zł"], ["0", "188,00 zł"]]) {
    await input.pressSequentially(key!);
    await expect(remainder(page)).toHaveText(expected!);
  }
  await expect(save(page)).toBeEnabled();
  await expect(hint(page)).toHaveText("Reszta przelicza się przy każdej cyfrze.");
  for (const text of ["0", "0,00", "", "-1", "1,001", "abc"]) {
    await input.fill(text);
    await expect(save(page)).toBeDisabled();
  }
  // AC9 / CZĘŚCI AC32: a second part that overfills: the signed remainder in warning-ink, AC29's hint, and the one
  // „Maksymalnie” under the edited row.
  await input.fill("60");
  const second = await add(page, f.names[2]!);
  await second.fill("200");
  await expect(remainder(page)).toHaveText("−11,50 zł");
  await expect(remainder(page)).toHaveCSS("color", "rgb(106, 78, 18)");
  await expect(hint(page)).toHaveText("Reszta musi zostać większa od zera. Żeby przenieść całą kwotę, zmień kategorię transakcji.");
  const rowOf = (field: typeof input) => partRows(page).filter({ has: field });
  await expect(rowOf(second)).toContainText("Maksymalnie 188,49 zł");
  await expect(editor(page).getByText(/^Maksymalnie/)).toHaveCount(1);
  await expect(save(page)).toBeDisabled();
  await input.fill("70");
  await expect(rowOf(input)).toContainText("Maksymalnie 48,49 zł");
  await expect(rowOf(second)).not.toContainText("Maksymalnie");
  await input.fill("60");
  await second.fill("188,50");
  await expect(remainder(page)).toHaveText("0,00 zł");
  await expect(save(page)).toBeDisabled();
  await second.fill("188,49");
  await expect(remainder(page)).toHaveText("0,01 zł");
  await expect(save(page)).toBeEnabled();
  await expect(editor(page).getByText(/^Maksymalnie/)).toHaveCount(0);
  await page.getByRole("button", { name: `Usuń część: ${f.names[2]}` }).click();
  await input.blur();
  await expect(hint(page)).toHaveText("Reszta to kwota transakcji minus pozostałe części — liczy się sama. „×” oddaje kwotę części do reszty.");
  await page.getByRole("button", { name: `Usuń część: ${f.names[1]}` }).click();
  await expect(partRows(page)).toHaveCount(0);
  await expect(remainder(page)).toHaveText("248,50 zł");
  await expect(save(page)).toBeDisabled();
  await (await add(page, f.names[1]!)).fill("60");
  await page.locator("[data-back]").click();
  await expect(leave(page)).toBeVisible();
  await leave(page).getByRole("button", { name: "Porzuć zmiany", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/transakcje\\?miesiac=${month}`));
  expect(await saved(f.id)).toEqual([]);
});

// Split spec AC6, P2b reused as it is (CZĘŚCI §3); its back label is „Transakcja” in the editor (CZĘŚCI §4.2).
test("AC6: the part picker offers eight eligible frequent tiles, no header or memory, and excludes the remainder, the other parts and own transfers on all three entry paths; its „Transakcja” back returns", async ({ page }) => {
  const f = await basic();
  const ownName = `${token()} Own`;
  const own = await category(sql, ownName, { own: true });
  for (let n = 0; n < 10; n++) await bankRow(sql, token(), { categoryId: await category(sql, `${token()} Frequent ${n}`) });
  await bankRow(sql, token(), { categoryId: own });
  await open(page, f.id);
  await page.locator("[data-editor-add]").click();
  let picker = page.getByRole("dialog", { name: "Kategoria części" });
  await expect(picker.getByRole("region", { name: "Najczęstsze" }).getByRole("button")).toHaveCount(8);
  await expect(picker.getByText(f.t, { exact: true })).toHaveCount(0);
  await expect(picker.getByRole("switch")).toHaveCount(0);
  await expect(picker.getByRole("button", { name: f.names[0], exact: true })).toHaveCount(0);
  await expect(picker.getByRole("button", { name: ownName, exact: true })).toHaveCount(0);
  await expect(picker.getByRole("button", { name: "Podziel", exact: true })).toHaveCount(0);
  await picker.getByRole("button", { name: "Transakcja", exact: true }).click();
  await expect(partRows(page)).toHaveCount(0);
  await (await add(page, f.names[1]!)).fill("60");
  for (const target of [page.locator('[data-editor-row="remainder"]').getByRole("button", { name: f.names[0], exact: true }),
    partRows(page).getByRole("button", { name: f.names[1], exact: true })]) {
    await target.click();
    picker = page.getByRole("dialog", { name: "Kategoria części" });
    for (const name of [f.names[0]!, f.names[1]!, ownName]) await expect(picker.getByRole("button", { name, exact: true })).toHaveCount(0);
    await picker.getByRole("button", { name: "Transakcja", exact: true }).click();
  }
});

test("AC11/AC15/AC3 + CZĘŚCI AC20/AC33/AC34: one save shows the ordered parts and the source line; Edytuj reopens the editor in place; no pairing or memory offered", async ({ page }) => {
  const f = await basic();
  await gotoHydrated(page, `/transakcje/${f.id}`);
  await page.locator("[data-split-entry]").click();
  await expect(editor(page)).toBeVisible();
  await (await add(page, f.names[2]!)).fill("60");
  await (await add(page, f.names[1]!)).fill("60");
  let posts = 0;
  page.on("request", (r) => { if (r.method() === "POST" && r.headers()["next-action"]) posts++; });
  await save(page).click();
  await expect(page.locator("[data-split-card]")).toBeVisible();
  await expect(editor(page)).toHaveCount(0);
  expect(posts).toBe(1);
  const parts = page.locator("[data-split-part]");
  await expect(parts).toHaveCount(3);
  for (const [i, name, amount] of [[0, f.names[0], "128,50 zł"], [1, f.names[1], "60,00 zł"], [2, f.names[2], "60,00 zł"]] as const) {
    await expect(parts.nth(i)).toContainText(name!);
    await expect(parts.nth(i)).toContainText(amount);
  }
  const sourceDate = `${Number(day.slice(8))} ${new Intl.DateTimeFormat("pl-PL", { month: "short", timeZone: "Europe/Warsaw" }).format(new Date())}`;
  await expect(page.locator("[data-split-source]")).toHaveText(`podzielona ręcznie ${sourceDate} · Ty · podział nie trafia do pamięci sprzedawcy`);
  await expect(page.getByRole("switch", { name: /Zapamiętaj/ })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Połącz z drugą stroną", exact: true })).toHaveCount(0);
  if (await page.getByRole("button", { name: "Więcej", exact: true }).count()) {
    await page.getByRole("button", { name: "Więcej", exact: true }).click();
    await expect(page.getByRole("menuitem", { name: "Połącz", exact: true })).toHaveCount(0);
    await page.keyboard.press("Escape");
  }
  await page.locator("[data-split-edit]").click();
  await expect(editor(page)).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/transakcje/${f.id}\\?.*edycja=czesci`));
  await expect(partRows(page)).toHaveCount(2);
  expect(await saved(f.id)).toHaveLength(2);
});

test("AC11 + CZĘŚCI AC37: a network failure keeps the entries and saves nothing; a retry saves", async ({ page }) => {
  const f = await basic();
  await open(page, f.id);
  const input = await add(page, f.names[1]!);
  await input.fill("60");
  await page.route("**/*", (route) => route.request().method() === "POST" && route.request().headers()["next-action"]
    ? route.abort("failed") : route.continue());
  await save(page).click();
  await expect(page.locator("[data-editor-error]")).toHaveText("Nie udało się zapisać — spróbuj ponownie");
  await expect(input).toHaveValue("60");
  await expect(page).toHaveURL(/edycja=czesci/);
  expect(await saved(f.id)).toEqual([]);
  await page.unroute("**/*");
  await save(page).click();
  // The retry is stored; the editor here was opened from its address, so this also exercises AC34 from that entry.
  await expect.poll(() => saved(f.id)).toHaveLength(1);
  await expect(page.locator("[data-split-card]")).toBeVisible();
});

test("AC15/AC16: twenty parts — whole amount and two badges with +18 on the list, every part on the details", async ({ page }) => {
  const t = token();
  const count = 20;
  const cs: string[] = [];
  const names: string[] = [];
  for (let i = 0; i < count; i++) {
    names.push(`${t} ${String(i).padStart(2, "0")}`);
    cs.push(await category(sql, names[i]!));
  }
  const id = await bankRow(sql, t, { amount: count * 100, categoryId: cs[0]! });
  await split(id, cs[0]!, cs.slice(1).reverse().map((categoryId) => ({ categoryId, amountMinor: 100 })));
  await gotoHydrated(page, `/transakcje?miesiac=${month}&q=${encodeURIComponent(t)}`);
  const r = row(page, t);
  await expect(r).toContainText(`−${count},00 zł`);
  await expect(r.locator("[data-split-badge]")).toHaveCount(2);
  await expect(r.locator("[data-split-badge]").nth(0)).toHaveText(names[0]!);
  await expect(r.locator("[data-split-badge]").nth(1)).toHaveText(names[1]!);
  await expect(r.locator("[data-split-more]")).toHaveText(`+${count - 2}`);
  await gotoHydrated(page, `/transakcje/${id}`);
  await expect(page.locator("[data-split-part]")).toHaveCount(count);
  for (let i = 0; i < count; i++) {
    await expect(page.locator("[data-split-part]").nth(i)).toContainText(names[i]!);
    await expect(page.locator("[data-split-part]").nth(i)).toContainText("1,00 zł");
  }
});

test("AC16/§4: at 390 pt a long category pair both fit and the longer name ellipsises", async ({ page }) => {
  const f = await basic();
  const names = ["Invented extraordinarily long household category Alpha", "Invented extraordinarily long household category Beta"];
  await sql`update public.categories set name = ${names[0]!} where id = ${f.c[0]!}`;
  await sql`update public.categories set name = ${names[1]!} where id = ${f.c[1]!}`;
  await split(f.id, f.c[0]!, [{ categoryId: f.c[1]!, amountMinor: 6000 }]);
  await page.setViewportSize({ width: 390, height: 844 });
  await gotoHydrated(page, `/transakcje?miesiac=${month}&q=${encodeURIComponent(f.t)}`);
  const badges = row(page, f.t).locator("[data-split-badge]");
  await expect(badges).toHaveCount(2);
  const boxes = await badges.evaluateAll((els) => els.map((el) => {
    const rect = el.getBoundingClientRect();
    const span = el.querySelector("span")!;
    return { left: rect.left, right: rect.right, width: rect.width, clipped: span.scrollWidth > span.clientWidth, ellipsis: getComputedStyle(span).textOverflow };
  }));
  for (const b of boxes) {
    expect(b.left).toBeGreaterThanOrEqual(0);
    expect(b.right).toBeLessThanOrEqual(390);
    expect(b.width).toBeGreaterThan(20);
  }
  expect(boxes[0]!.right).toBeLessThanOrEqual(boxes[1]!.left);
  expect(boxes[0]!.clipped).toBe(true);
  expect(boxes[0]!.ellipsis).toBe("ellipsis");
});

test("AC17/AC19: per-category rows show the part, the whole and the badges; long-pressing one appearance selects all three; a plain row is unchanged; Back returns to the view", async ({ page }) => {
  const f = await basic();
  await split(f.id, f.c[0]!, [{ categoryId: f.c[1]!, amountMinor: 6000 }, { categoryId: f.c[2]!, amountMinor: 3000 }]);
  for (const [cat, name, amount] of [[f.c[0], f.names[0], "158,50"], [f.c[1], f.names[1], "60,00"], [f.c[2], f.names[2], "30,00"]]) {
    await gotoHydrated(page, `/transakcje?miesiac=${month}&q=${encodeURIComponent(f.t)}&kategoria=${cat}`);
    const r = row(page, f.t);
    await expect(r).toContainText(`−${amount} zł`);
    await expect(r.locator("[data-split-whole]")).toHaveText("z 248,50 zł");
    await expect(r.locator("[data-split-badge]").first()).toHaveText(name!);
    await expect(r.locator("[data-split-more]")).toHaveText("+2");
  }
  await gotoHydrated(page, `/transakcje?miesiac=${month}&q=${encodeURIComponent(f.t)}&widok=kategorie`);
  const appearances = row(page, f.t);
  await expect(appearances).toHaveCount(3);
  for (const [name, amount] of [[f.names[0], "158,50"], [f.names[1], "60,00"], [f.names[2], "30,00"]]) {
    const appearance = appearances.filter({ has: page.locator("[data-split-badge]").filter({ hasText: name! }) });
    await expect(appearance).toHaveCount(1);
    await expect(appearance).toContainText(`−${amount} zł`);
    await expect(appearance.locator("[data-split-whole]")).toHaveText("z 248,50 zł");
    await expect(appearance.locator("[data-split-more]")).toHaveText("+2");
  }
  await longPress(appearances.last());
  await expect(page.getByText("Zaznaczono 1", { exact: true })).toBeVisible();
  for (let i = 0; i < 3; i++) await expect(appearances.nth(i).getByRole("checkbox")).toBeChecked();
  await page.getByRole("button", { name: /Anuluj zaznaczanie|Anuluj/ }).first().click();
  // CZĘŚCI AC75: a badge opens the details in edit mode; „‹” with nothing changed goes straight back to the view.
  await appearances.first().locator("[data-split-badge]").click();
  await expect(page).toHaveURL(new RegExp(`/transakcje/${f.id}\\?.*edycja=czesci`));
  await expect(editor(page)).toBeVisible();
  await page.locator("[data-back]").click();
  await expect(leave(page)).toHaveCount(0);
  await expect(page).toHaveURL(/(widok|sort)=kategorie/); // #105: either spelling names the view
  const plainLabel = token();
  await bankRow(sql, plainLabel, { categoryId: f.c[0]! });
  await gotoHydrated(page, `/transakcje?miesiac=${month}&q=${encodeURIComponent(plainLabel)}`);
  const plain = row(page, plainLabel);
  await expect(plain.locator("[data-split-badge], [data-split-whole], [data-split-more]")).toHaveCount(0);
  await plain.getByRole("button", { name: f.names[0], exact: true }).click();
  await expect(page.getByRole("dialog", { name: /Kategoria transakcji|Zmiana kategorii/ })).toBeVisible();
});

test("AC26: a bulk pick over a split row and a plain one writes the plain row, skips the split one, says so, and leaves the split unchanged", async ({ page }) => {
  const f = await basic();
  await split(f.id, f.c[0]!, [{ categoryId: f.c[1]!, amountMinor: 6000 }]);
  const plainLabel = `${f.t} Plain`;
  const plain = await bankRow(sql, plainLabel);
  const before = await saved(f.id);
  await gotoHydrated(page, `/transakcje?miesiac=${month}&q=${encodeURIComponent(f.t)}`);
  await longPress(row(page, plainLabel));
  await row(page, f.t).click();
  await page.getByRole("button", { name: /^Przypisz ·/ }).click();
  const drawer = page.getByRole("dialog", { name: "Kategoria zaznaczonych" });
  await expect(drawer).not.toContainText("zostaną nadpisane");
  await choose(drawer, f.names[2]!);
  await expect(page.getByRole("status").filter({ hasText: "pomini" })).toContainText("1 podzielona transakcja pominięta");
  expect((await sql`select category_id from public.transactions where id = ${plain}`)[0]!.category_id).toBe(f.c[2]);
  expect(await saved(f.id)).toEqual(before);
});

// Split spec AC30 with CZĘŚCI AC76: the link reads „Podzielona — edytuj części” and opens the details in edit mode.
test("AC30 + CZĘŚCI AC76: a split cash entry's sheet links the read-only category to the details in edit mode; amount, date and note stay editable, keep the split, and a smaller amount drops it", async ({ page }) => {
  const f = await basic({ cash: true });
  await split(f.id, f.c[0]!, [{ categoryId: f.c[1]!, amountMinor: 6000 }]);
  await gotoHydrated(page, `/transakcje/${f.id}/edytuj`);
  await expect(page.getByText("Podzielona — edytuj w Podziel")).toHaveCount(0);
  const link = page.getByRole("link", { name: /Podzielona — edytuj części/ });
  await expect(link).toBeVisible();
  await link.click();
  await expect(page).toHaveURL(new RegExp(`/transakcje/${f.id}\\?.*edycja=czesci`));
  await expect(page).not.toHaveURL(/podziel/);
  await expect(editor(page)).toBeVisible();
  await expect(partRows(page)).toHaveCount(1);
  await gotoHydrated(page, `/transakcje/${f.id}/edytuj`);
  await expect(page.getByRole("button", { name: /^Kategoria/ })).toHaveCount(0);
  await page.getByRole("textbox", { name: "Kwota", exact: true }).fill("300");
  await page.getByLabel("Data").fill("2026-09-12");
  await page.getByRole("textbox", { name: /Opis/ }).fill(`${f.t} edited`);
  await page.getByRole("button", { name: "Zapisz", exact: true }).click();
  await expect(page).not.toHaveURL(/edytuj/);
  expect(await saved(f.id)).toMatchObject([{ category_id: f.c[1], amount_minor: 6000 }]);
  const [r] = await sql`select amount_minor::int, transaction_date_resolved::text, merchant_display, category_id
    from public.transactions where id = ${f.id}`;
  expect(r).toMatchObject({ amount_minor: 30000, transaction_date_resolved: "2026-09-12", merchant_display: `${f.t} edited`, category_id: f.c[0] });
  await gotoHydrated(page, `/transakcje/${f.id}/edytuj`);
  await page.getByRole("textbox", { name: "Kwota", exact: true }).fill("60");
  await page.getByRole("button", { name: "Zapisz", exact: true }).click();
  await expect(page).not.toHaveURL(/edytuj/);
  await expect.poll(() => saved(f.id)).toEqual([]);
});

// Split spec AC32 with CZĘŚCI AC34/AC75: the editor saves in place and the list's badge opens it in edit mode.
test("AC32 + CZĘŚCI AC34/AC75: from Transakcje and from Home, a save and a client Back redraw the badges, and removing the parts redraws the plain badge, with no document reload", async ({ page }) => {
  for (const source of ["list", "home"] as const) {
    const f = await basic();
    const address = source === "home" ? "/" : `/transakcje?miesiac=${month}&q=${encodeURIComponent(f.t)}`;
    await gotoHydrated(page, address);
    await expect(row(page, f.t).getByRole("button", { name: f.names[0], exact: true })).toBeVisible();
    let documents = 0;
    const count = (r: import("@playwright/test").Request) => { if (r.resourceType() === "document") documents++; };
    page.on("request", count);
    await row(page, f.t).getByText(f.t, { exact: true }).click();
    await page.locator("[data-split-entry]").click();
    await (await add(page, f.names[1]!)).fill("60");
    await save(page).click();
    await expect(page.locator("[data-split-card]")).toBeVisible();
    await page.locator("[data-back]").click();
    await expect(row(page, f.t).locator("[data-split-badge]"), source).toHaveCount(2);
    expect(documents, source).toBe(0);
    await row(page, f.t).locator("[data-split-badge]").first().click();
    await expect(page).toHaveURL(/edycja=czesci/);
    await page.getByRole("button", { name: `Usuń część: ${f.names[1]}` }).click();
    await save(page).click();
    await expect(page.locator("[data-split-entry]")).toBeVisible();
    await page.locator("[data-back]").click();
    await expect(row(page, f.t).locator("[data-split-badge]"), source).toHaveCount(0);
    await expect(row(page, f.t).getByRole("button", { name: f.names[0], exact: true })).toBeVisible();
    expect(documents, source).toBe(0);
    page.off("request", count);
  }
});

// Split spec §8 with CZĘŚCI AC36: in the editor in place.
test("§8 + CZĘŚCI AC36: a hold booked mid-edit gets the exact copy, its draft is discarded, „Otwórz zaksięgowaną” opens the booked row, and neither row is saved", async ({ page }) => {
  const oldCarry = (await sql`select carry from private.carry_settings`)[0]!.carry as boolean;
  await sql`update private.carry_settings set carry = true`;
  try {
    const tag = token();
    const names = [`${tag} remainder`, `${tag} extra`];
    const ids = [];
    for (const name of names) ids.push(await category(sql, name));
    const hold = await bankRow(sql, `${tag} HOLD`, { date: "2026-10-09", status: "HOLD", amount: 10000, categoryId: ids[0]!, categorySource: "import" });
    const booked = await bankRow(sql, `${tag} BOOK`, { date: "2026-10-09", amount: 10000 });
    const parts = () => sql`select transaction_id from public.transaction_split_parts where transaction_id in (${hold}, ${booked})`;
    await gotoHydrated(page, `/transakcje/${hold}`);
    await page.getByRole("link", { name: "Podziel na kategorie", exact: true }).click();
    await expect(editor(page)).toBeVisible();
    await page.locator("[data-editor-add]").click();
    await choosePart(page, names[1]!);
    await page.getByRole("textbox", { name: `Kwota części: ${names[1]}`, exact: true }).fill("40");
    await sql.begin(async (tx) => {
      await tx`set local role service_role`;
      await tx`select pair_hold(${hold}::uuid, ${booked}::uuid)`;
    });
    await save(page).click();
    await expect(page.getByText("Ta transakcja została właśnie zaksięgowana — podziel ją jeszcze raz.", { exact: true })).toBeVisible();
    await expect(partRows(page)).toHaveCount(0);
    expect(await parts()).toEqual([]);
    await page.getByRole("link", { name: "Otwórz zaksięgowaną", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/transakcje/${booked}\\?`));
    await expect(page.getByText(`${tag} BOOK`, { exact: true })).toBeVisible();
  } finally { await sql`update private.carry_settings set carry = ${oldCarry}`; }
});

test("#230 replaces #193 A2: right swipe never opens the split editor or category; the split and plain badges still do", async ({ page }) => {
  const f = await basic();
  await split(f.id, f.c[0]!, [{ categoryId: f.c[1]!, amountMinor: 6000 }]);
  await newSince(sql,fixtures().member.id);
  await sql`delete from transaction_cleared where user_id=${fixtures().member.id} and transaction_id=${f.id}`;
  await gotoHydrated(page, `/transakcje?miesiac=${month}&q=${encodeURIComponent(f.t)}`);
  await expect(row(page,f.t)).toHaveAttribute("data-new","true");
  await swipe(row(page, f.t), 150, 230);
  await expect(editor(page)).toHaveCount(0);
  await expect(categoryScreen(page)).toHaveCount(0);
  // CZĘŚCI AC75: the split badge opens the details in edit mode (Podziel is gone).
  await row(page, f.t).locator("[data-split-badge]").first().click();
  await expect(editor(page)).toBeVisible();
  await expect(categoryScreen(page)).toHaveCount(0);
  const plain = await bankRow(sql, `${f.t} plain`, { date: day, amount: 1000, categoryId: f.c[2]! });
  await gotoHydrated(page, `/transakcje?miesiac=${month}&q=${encodeURIComponent(`${f.t} plain`)}`);
  expect(plain).toBeTruthy();
  await swipe(row(page, `${f.t} plain`), 150, 230);
  await expect(categoryScreen(page)).toHaveCount(0);
  await row(page, `${f.t} plain`).locator("[data-track=row-category]").click();
  await expect(categoryScreen(page)).toBeVisible();
});

// ---- CZĘŚCI 3.4 entry points (spec 2026-11-09 §4.8, AC75, AC77) ---------------------------------------------------

test("CZĘŚCI AC75: a split row's badge and its „+n” chip each open the details in edit mode; „‹ Transakcje” returns to that list place", async ({ page }) => {
  const f = await basic();
  await split(f.id, f.c[0]!, [{ categoryId: f.c[1]!, amountMinor: 6000 }, { categoryId: f.c[2]!, amountMinor: 3000 }]);
  const list = `/transakcje?miesiac=${month}&q=${encodeURIComponent(f.t)}`;
  for (const target of ["badge", "more"] as const) {
    await gotoHydrated(page, list);
    const r = row(page, f.t);
    await expect(r.locator("[data-split-more]")).toHaveText("+1");
    await (target === "badge" ? r.locator("[data-split-badge]").nth(1) : r.locator("[data-split-more]")).click();
    await expect(page).toHaveURL(new RegExp(`/transakcje/${f.id}\\?`));
    const url = new URL(page.url());
    expect(url.pathname, target).toBe(`/transakcje/${f.id}`);
    expect(url.searchParams.get("edycja"), target).toBe("czesci");
    expect(url.searchParams.get("wroc"), target).toBe(list);
    await expect(editor(page)).toBeVisible();
    await expect(page.locator("[data-back]")).toContainText("Transakcje");
    await expect(page.locator("[data-split-edit]")).toHaveCount(0);
    await page.locator("[data-back]").click();
    await expect(leave(page)).toHaveCount(0);
    await expect(page).toHaveURL(list);
    await expect(row(page, f.t)).toBeVisible();
  }
});

test("CZĘŚCI AC77: /transakcje/{id}/podziel redirects to the details in edit mode, keeping an honoured wroc and dropping a foreign one", async ({ page }) => {
  const f = await basic();
  await split(f.id, f.c[0]!, [{ categoryId: f.c[1]!, amountMinor: 6000 }]);
  const list = `/transakcje?miesiac=${month}&q=${encodeURIComponent(f.t)}`;
  await gotoHydrated(page, `/transakcje/${f.id}/podziel?wroc=${encodeURIComponent(list)}`);
  await expect(editor(page)).toBeVisible();
  let url = new URL(page.url());
  expect(url.pathname).toBe(`/transakcje/${f.id}`);
  expect(url.searchParams.get("edycja")).toBe("czesci");
  expect(url.searchParams.get("wroc")).toBe(list);
  await page.locator("[data-back]").click();
  await expect(page).toHaveURL(list);
  // An unsplit row (CZ7) and a foreign return address: still the editor, the address dropped.
  const plain = await bankRow(sql, `${f.t} plain`, { date: day, categoryId: f.c[0]! });
  await gotoHydrated(page, `/transakcje/${plain}/podziel?wroc=${encodeURIComponent("https://example.invalid/x")}`);
  await expect(editor(page)).toBeVisible();
  url = new URL(page.url());
  expect(url.pathname).toBe(`/transakcje/${plain}`);
  expect(url.searchParams.get("edycja")).toBe("czesci");
  expect(url.searchParams.get("wroc")).toBeNull();
  // Not a uuid / no such row: the details' own not-found, never an error page of the redirect.
  const missing = await page.goto(`/transakcje/${crypto.randomUUID()}/podziel`);
  expect(missing?.status()).toBe(404);
});
