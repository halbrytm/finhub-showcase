/**
 * #129 Budżet B4b part 1 — verifier fixtures. Invented values only: names say "Invented", amounts are
 * made up. The DB suites wipe the household tables between scenarios (owner role, triggers off for the
 * truncate only) and put the whole public schema back with `snapshotPublic` when the file ends.
 */
import type { Sql } from "postgres";
import { warsawDate } from "../../supabase/functions/_shared/calendar.ts";
import { seedBank, type Bank } from "../support/real-household.ts";

/** The real current Warsaw year: the RPC's year rule reads the database clock, not `now`. */
export const CUR = Number(warsawDate(new Date()).slice(0, 4));
/** A `now` inside the current year, month `month` (Warsaw noon, so no zone moves the day). */
export const at = (month: number, day = 23, year = CUR) =>
  new Date(`${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}T10:00:00Z`);

export async function wipe(sql: Sql): Promise<void> {
  await sql.begin(async (tx) => {
    await tx`set local session_replication_role = replica`;
    await tx`truncate public.budget_plans, public.categories, public.transactions,
      public.bank_connections, public.activity_log cascade`;
  });
}

export interface CategoryOptions { group?: string; own?: boolean; active?: boolean }
export async function cat(sql: Sql, name: string, o: CategoryOptions = {}): Promise<string> {
  const [row] = await sql<{ id: string }[]>`insert into public.categories (name, color_group, is_own_transfer, active)
    values (${name}, ${o.group ?? "neutral"}, ${o.own ?? false}, ${o.active ?? true}) returning id`;
  return row!.id;
}

export interface TxOptions {
  direction?: "DBIT" | "CRDT"; currency?: string; status?: "BOOK" | "HOLD";
  holdState?: "pending" | "expired"; excluded?: boolean;
}
export async function bank(sql: Sql): Promise<Bank> {
  return seedBank(sql, `Invented B4b1 Bank ${crypto.randomUUID().slice(0, 6)}`);
}
/** One invented transaction on `date` (resolved date = that day). */
export async function tx(sql: Sql, b: Bank, date: string, amount: number, categoryId: string | null,
  o: TxOptions = {}): Promise<string> {
  const status = o.status ?? "BOOK";
  const [row] = await sql<{ id: string }[]>`insert into public.transactions
    (account_id, entry_reference, booking_date, transaction_date, transaction_date_resolved, status, amount_minor, currency,
     direction, raw_payload_id, merchant_display, category_id, category_source, excluded_from_totals, hold_state)
    values (${b.accountId}, ${`invented-${crypto.randomUUID()}`}, ${status === "BOOK" ? date : null}, ${date}, ${date},
      ${status}, ${amount}, ${o.currency ?? "PLN"}, ${o.direction ?? "DBIT"}, ${b.rawPayloadId}, 'Invented merchant',
      ${categoryId}, ${categoryId === null ? null : "manual"}, ${o.excluded ?? false},
      ${status === "HOLD" ? o.holdState ?? "pending" : null})
    returning id`;
  // The insert trigger always starts a hold `pending`; expiry is a later update (the owner is exempt).
  if (status === "HOLD" && o.holdState === "expired") {
    await sql`update public.transactions set hold_state = 'expired' where id = ${row!.id}`;
  }
  return row!.id;
}
/** `count` DBIT rows of `amount` each in `category`, spread over Jan 1 .. +269 days of `year`. */
export async function bulk(sql: Sql, b: Bank, year: number, count: number, amount: number, categoryId: string): Promise<void> {
  await sql`insert into public.transactions
    (account_id, entry_reference, booking_date, transaction_date, transaction_date_resolved, status, amount_minor, currency,
     direction, raw_payload_id, merchant_display, category_id, category_source, excluded_from_totals)
    select ${b.accountId}, 'invented-bulk-' || gen_random_uuid(), d, d, d, 'BOOK', ${amount}, 'PLN', 'DBIT',
      ${b.rawPayloadId}, 'Invented bulk', ${categoryId}, 'manual', false
      from (select (make_date(${year}, 1, 1) + (i % 270))::date as d from generate_series(1, ${count}) as g(i)) as s`;
}

export const ymd = (year: number, month: number, day: number) =>
  `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;

/** Reads a plan back as plain numbers, independent of the implementation's reader. */
export async function readBack(sql: Sql, planId: string) {
  const plan = await sql<{ year: number; status: string }[]>`select year, status from public.budget_plans where id = ${planId}`;
  const sides = await sql<{ category_id: string; side: string }[]>`
    select category_id, side from public.budget_category_sides where plan_id = ${planId}`;
  const lines = await sql<{ id: string; kind: string; category_id: string | null; mode: string; refunded: boolean;
    refund_percent: number | null; refund_delay: number | null }[]>`
    select id, kind, category_id, mode, refunded, refund_percent, refund_delay from public.budget_lines where plan_id = ${planId}`;
  const months = await sql<{ line_id: string; month: number; amount: number; refund: number; edited: boolean;
    refund_edited: boolean; currency: string }[]>`
    select m.line_id, m.month, m.amount_minor::float8 as amount, m.refund_minor::float8 as refund, m.edited, m.refund_edited,
           m.currency::text as currency
      from public.budget_line_months m join public.budget_lines l on l.id = m.line_id
     where l.plan_id = ${planId} order by m.line_id, m.month`;
  const members = await sql<{ category_id: string }[]>`
    select category_id from public.budget_drobne_members where plan_id = ${planId}`;
  const items = await sql<{ id: string; name: string; kind: string; category_id: string; suggestion: boolean }[]>`
    select id, name, kind, category_id, suggestion from public.budget_items where plan_id = ${planId} order by name`;
  const payments = await sql<{ item_id: string; month: number; amount: number }[]>`
    select p.item_id, p.month, p.amount_minor::float8 as amount from public.budget_item_payments p
      join public.budget_items i on i.id = p.item_id where i.plan_id = ${planId} order by p.month, p.amount_minor`;
  const refunds = await sql<{ item_id: string; month: number; amount: number }[]>`
    select r.item_id, r.month, r.amount_minor::float8 as amount from public.budget_item_refunds r
      join public.budget_items i on i.id = r.item_id where i.plan_id = ${planId} order by r.month, r.amount_minor`;
  const byLine = new Map<string, (typeof months)[number][]>();
  for (const m of months) byLine.set(m.line_id, [...(byLine.get(m.line_id) ?? []), m]);
  const lineOf = (categoryId: string | null) => {
    const line = lines.find((l) => (categoryId === null ? l.kind === "drobne" : l.category_id === categoryId));
    if (!line) return undefined;
    const ms = byLine.get(line.id) ?? [];
    return {
      ...line,
      monthNumbers: ms.map((m) => m.month),
      amounts: ms.map((m) => m.amount),
      refunds: ms.map((m) => m.refund),
      anyEdited: ms.some((m) => m.edited || m.refund_edited),
      currencies: [...new Set(ms.map((m) => m.currency))],
    };
  };
  return {
    plan: plan[0],
    sides: new Map(sides.map((s) => [s.category_id, s.side])),
    lines, lineOf,
    members: members.map((m) => m.category_id).sort(),
    items: items.map((i) => ({
      name: i.name, kind: i.kind, categoryId: i.category_id, suggestion: i.suggestion,
      payments: payments.filter((p) => p.item_id === i.id).map(({ month, amount }) => ({ month, amount })),
      refunds: refunds.filter((r) => r.item_id === i.id).map(({ month, amount }) => ({ month, amount })),
    })),
  };
}

/** Row counts of every budget table and the budget part of the activity log. */
export async function budgetCounts(sql: Sql) {
  const [row] = await sql<Record<string, number>[]>`select
    (select count(*)::int from public.budget_plans) as plans,
    (select count(*)::int from public.budget_category_sides) as sides,
    (select count(*)::int from public.budget_lines) as lines,
    (select count(*)::int from public.budget_line_months) as months,
    (select count(*)::int from public.budget_drobne_members) as members,
    (select count(*)::int from public.budget_items) as items,
    (select count(*)::int from public.budget_item_payments) as payments,
    (select count(*)::int from public.budget_item_refunds) as refunds,
    (select count(*)::int from public.activity_log where entity like 'budget%') as logs`;
  return row!;
}

export const twelve = (value: number) => Array.from({ length: 12 }, () => value);
