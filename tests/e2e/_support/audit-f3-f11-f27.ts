/** Invented audit fixtures, relative to today's Warsaw calendar. resetHousehold owns cleanup. */
import type { Sql } from 'postgres';
import { bankRow, category, warsawToday, addDays } from './seed';
import { fixtures } from './auth';

export async function seedAuditHome(sql: Sql) {
  const cat = await category(sql, 'Audyt · zakupy');
  const today = warsawToday();
  const a = await bankRow(sql, 'Audyt · sklep dziś', { amount: 2345 });
  const b = await bankRow(sql, 'Audyt · sklep wczoraj', { date: addDays(today, -1), amount: 4567 });
  const c = await bankRow(sql, 'Audyt · apteka dziś', { amount: 6789 });
  const d = await bankRow(sql, 'Audyt · już opisane', { date: addDays(today, -1), categoryId: cat, amount: 8901 });
  return { cat, ids: [a, b, c], categorised: d };
}

export async function seedAuditAmounts(sql: Sql) {
  await sql`update public.pairing_settings set enabled=false,window_days=4`;
  const today = warsawToday(), month = today.slice(0, 7), year = Number(today.slice(0, 4));
  const m = Number(month.slice(5));
  const cat = await category(sql, 'Audyt · podróże', { group: 'osobiste' });
  const [plan] = await sql<{ id: string }[]>`insert into public.budget_plans(year) values (${year}) returning id`;
  await sql`insert into public.budget_category_sides(plan_id,category_id,side) values (${plan!.id},${cat},'wydatki')`;
  await sql.begin(async tx => {
    const [line] = await tx<{ id: string }[]>`insert into public.budget_lines(plan_id,kind,category_id)
      values (${plan!.id},'category',${cat}) returning id`;
    await tx`insert into public.budget_line_months(line_id,month,amount_minor)
      select ${line!.id},n,10000 from generate_series(1,12) g(n)`;
  });
  // Item and first payment commit together: the deferred BU009 guard forbids a paymentless item.
  const item = await sql.begin(async tx => {
    const [item] = await tx<{ id: string }[]>`insert into public.budget_items(plan_id,name,kind,category_id)
      values (${plan!.id},'Audyt · wyjazd','wydatek',${cat}) returning id`;
    await tx`insert into public.budget_item_payments(item_id,month,amount_minor) values (${item!.id},${m},100000)`;
    await tx`insert into public.budget_item_refunds(item_id,month,amount_minor) values (${item!.id},${m},20000)`;
    return item!;
  });
  const pending = await bankRow(sql, 'Audyt · oczekujący wpływ', { categoryId: cat, status: 'HOLD', direction: 'CRDT', amount: 12345 });
  const booked = await bankRow(sql, 'Audyt · zaksięgowany wpływ', { categoryId: cat, direction: 'CRDT', amount: 23456 });
  for (const id of [pending, booked]) await sql`insert into public.budget_pins(transaction_id,part,item_id) values (${id},null,${item!.id})`;
  const outside = await bankRow(sql, 'Audyt · oczekujący jednorazowy', { categoryId: cat, status: 'HOLD', amount: 34567 });
  const outsideBooked = await bankRow(sql, 'Audyt · zaksięgowany jednorazowy', { categoryId: cat, amount: 45678 });
  for (const id of [outside, outsideBooked]) await sql`insert into public.budget_one_offs(transaction_id,part) values (${id},null)`;
  // A real matching candidate on another invented account, without linking it.
  const [account] = await sql<{ id: string }[]>`insert into public.accounts(connection_id,eb_account_uid,name,currency)
    values (${fixtures().ids.bank_connections!},${crypto.randomUUID()},'Audyt · drugie konto','PLN') returning id`;
  await bankRow(sql, 'Audyt · druga strona wpływu', { accountId: account!.id, amount: 12345, direction: 'DBIT' });
  await bankRow(sql, 'Audyt · druga strona', { accountId: account!.id, amount: 34567, direction: 'CRDT' });
  return { month, item: item!.id, pending, booked, outside, outsideBooked };
}
