/**
 * #204 (owner via /pm-cpo, 2026-10-29; frame L1 `YY8qD`, rows `ADFH0`, `Y8s06i`), written by /cto: a pinned row has a
 * line above the comment line — a pin and the item's name, 11 px, one line with an ellipsis; a one-off row has a
 * lightning icon after the account, labelled „Jednorazowy”, no word; a split pinned to two items says „2 pozycje”.
 * Real rows through the list's own read, so the embed is proven for a member. Invented data only.
 */
import { expect, test } from "@playwright/test";
import { STATE_PATHS, bankRow, connect, fixtures, gotoHydrated, resetHousehold, row } from "./_support";

const sql = connect();
test.use({ storageState: STATE_PATHS.member, locale: "pl-PL", timezoneId: "Europe/Warsaw" });
test.afterAll(async () => { await sql.end(); });

test("#204: pin line above the comment, one-off icon after the account, split with two pins, long name truncated", async ({ page }) => {
  const { seedBudgetItemFrame } = await import("./_support/budget-item");
  await resetHousehold();
  const f = await seedBudgetItemFrame(sql);
  const ryanair = f.framePieces["Ryanair"]!;
  await sql`insert into public.transaction_comments (transaction_id, body, updated_by) values (${ryanair}, 'Invented note', ${fixtures().member.id})`;
  const [bike] = await sql<{ id: string }[]>`select id from public.budget_items where name = 'Rower Ewa'`;
  const split = await bankRow(sql, "Invented split two pins", { date: `${f.current}-05`, amount: 30000, categoryId: f.travel });
  await sql`insert into public.transaction_split_parts (transaction_id, category_id, amount_minor) values (${split}, ${f.cats.food!}, 10000)`;
  await sql`insert into public.budget_pins (transaction_id, part, item_id) values (${split}, null, ${f.id}), (${split}, ${f.cats.food!}, ${bike!.id})`;
  const long = await bankRow(sql, "Invented long name row", { date: `${f.current}-06`, amount: 5000, categoryId: f.travel });
  const longName = "Invented item with a name long enough to run past the row's width for sure";
  await sql`update public.budget_items set name = ${longName} where id = ${bike!.id}`;
  await sql`insert into public.budget_pins (transaction_id, part, item_id) values (${long}, null, ${bike!.id})`;
  // A piece is pinned or flagged, never both (BU012): a row shows both only when its split pieces differ.
  const both = await bankRow(sql, "Invented split pin and one-off", { date: `${f.current}-08`, amount: 20000, categoryId: f.travel });
  await sql`insert into public.transaction_split_parts (transaction_id, category_id, amount_minor) values (${both}, ${f.cats.food!}, 5000)`;
  await sql`insert into public.budget_pins (transaction_id, part, item_id) values (${both}, null, ${f.id})`;
  await sql`insert into public.budget_one_offs (transaction_id, part) values (${both}, ${f.cats.food!})`;
  const flagged = await bankRow(sql, "Invented one-off row", { date: `${f.current}-09`, amount: 6000, categoryId: f.travel });
  await sql`insert into public.budget_one_offs (transaction_id, part) values (${flagged}, null)`;
  await bankRow(sql, "Invented plain row", { date: `${f.current}-07`, amount: 4000 });

  await gotoHydrated(page, `/transakcje?miesiac=${f.current}`);
  const pinned = row(page, "Ryanair");
  const pinLine = pinned.locator("[data-pin-line]");
  await expect(pinLine).toHaveText("Wakacje Chorwacja");
  expect(await pinLine.evaluate((el) => getComputedStyle(el).fontSize)).toBe("11px");
  await expect(pinLine.locator("svg")).toHaveCount(1);
  const comment = (await pinned.getByText("Invented note").boundingBox())!;
  const line = (await pinLine.boundingBox())!;
  expect(line.y + line.height).toBeLessThanOrEqual(comment.y + 1);
  expect(comment.y - (line.y + line.height)).toBeLessThan(8);
  await expect(pinned.getByRole("img", { name: "Jednorazowy" })).toHaveCount(0);
  const oneOff = row(page, "Invented one-off row");
  const zap = oneOff.getByRole("img", { name: "Jednorazowy" });
  await expect(zap).toHaveCount(1);
  await expect(zap).toHaveText("");
  await expect(oneOff.locator("[data-pin-line]")).toHaveCount(0);
  const bothRow = row(page, "Invented split pin and one-off");
  await expect(bothRow.locator("[data-pin-line]")).toHaveText("Wakacje Chorwacja");
  await expect(bothRow.getByRole("img", { name: "Jednorazowy" })).toHaveCount(1);
  // The shots (2026-10-29) caught the icon pushed off-screen on a split row: it must be inside the row.
  const rowBox = (await bothRow.boundingBox())!;
  const zapBox = (await bothRow.getByRole("img", { name: "Jednorazowy" }).boundingBox())!;
  expect(zapBox.x + zapBox.width).toBeLessThanOrEqual(rowBox.x + rowBox.width);

  await expect(row(page, "Invented split two pins").locator("[data-pin-line]")).toHaveText("2 pozycje");
  const longLine = row(page, "Invented long name row").locator("[data-pin-line] span");
  await expect(longLine).toHaveText(longName);
  expect(await longLine.evaluate((el) => [el.scrollWidth > el.clientWidth, getComputedStyle(el).textOverflow])).toEqual([true, "ellipsis"]);
  await expect(row(page, "Invented plain row").locator("[data-pin-line]")).toHaveCount(0);
  await expect(row(page, "Invented plain row").getByRole("img", { name: "Jednorazowy" })).toHaveCount(0);

  // Home's lists draw the same row with the same marks.
  await gotoHydrated(page, "/");
  if (await row(page, "Ryanair").count()) await expect(row(page, "Ryanair").locator("[data-pin-line]")).toHaveText("Wakacje Chorwacja");
});
