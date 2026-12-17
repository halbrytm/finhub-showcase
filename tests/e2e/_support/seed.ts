/** Invented rows for the e2e suite (#102): one copy of the seed helpers. Every value is made up.
 * Explicit transaction UUIDs let the opt-in baseline control same-day ordering; normal runs keep random IDs.
 */
import type { Sql } from "postgres";
import { fixtures } from "./auth";

/** Today's date on the Warsaw calendar, `YYYY-MM-DD` (never the UTC date). */
export function warsawToday(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Warsaw", year: "numeric", month: "2-digit", day: "2-digit" })
    .format(new Date());
}

/** `day` moved by `days` calendar days. */
export function addDays(day: string, days: number): string {
  return new Date(Date.parse(`${day}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

/** The month before `month` (`YYYY-MM`), January wrapping to December. */
export function previousMonth(month: string): string {
  return addDays(`${month}-01`, -1).slice(0, 7);
}

/** A day of the previous month that is also outside Home's seven-day window, on any day of the month. */
export function earlierDayOfPreviousMonth(): string {
  const today = warsawToday();
  return [addDays(`${today.slice(0, 7)}-01`, -1), addDays(today, -8)].sort()[0]!;
}

export async function category(sql: Sql, name: string, options: { group?: string; own?: boolean; active?: boolean } = {}) {
  const [record] = await sql<{ id: string }[]>`insert into public.categories (name, color_group, is_own_transfer, active)
    values (${name}, ${options.group ?? "neutral"}, ${options.own ?? false}, ${options.active ?? true}) returning id`;
  return record!.id;
}

/** The household's own-transfer category ("Przelew własny"), made once per file if it is not there yet. */
export async function ownTransferCategory(sql: Sql): Promise<string> {
  const [found] = await sql<{ id: string }[]>`select id from public.categories
    where name = 'Przelew własny' and is_own_transfer and active limit 1`;
  return found?.id ?? category(sql, "Przelew własny", { own: true });
}

export interface BankRow {
  date?: string;
  amount?: number;
  direction?: "DBIT" | "CRDT";
  categoryId?: string | null;
  categorySource?: "import" | "merchant" | "manual" | null;
  status?: "BOOK" | "HOLD";
  holdState?: "paired" | "expired";
  accountId?: string;
  rawPayloadId?: string;
  merchantKey?: string | null;
  merchantSource?: "description" | "counterparty" | null;
  description?: string | null;
  counterparty?: string | null;
  excluded?: boolean;
  insertedAt?: Date;
  currency?: string;
}

/** A bank row on the shared fixture account (unless `accountId`), titled `label`.
 * `inserted_at` defaults to the database's clock, not this process's: every stamp it is compared with
 * (`closed_months.closed_at`, `member_seen`, the activity log) is the database's `now()`, and the stack runs in its own VM with its
 * own clock. A row stamped by the Mac just before `setClosed` reads as „changed after the close” whenever that
 * clock lags by more than one round trip; measured 0.05 ms apart on a fresh stack (2026-12-11), so the likely
 * trigger is drift after the VM sleeps — the one explanation found for miesiac.spec C2 (ship-checks 2026-11-19,
 * 11-20, twice 12-07). */
export async function bankRow(sql: Sql, label: string, options: BankRow = {}): Promise<string> {
  const f = fixtures();
  const date = options.date ?? warsawToday();
  const status = options.status ?? "BOOK";
  const categoryId = options.categoryId ?? null;
  const [record] = await sql<{ id: string }[]>`insert into public.transactions
    (id, account_id, entry_reference, booking_date, transaction_date, transaction_date_resolved, status,
     amount_minor, currency, direction, raw_payload_id, merchant_display, merchant_key, merchant_source,
     description_raw, counterparty_number, category_id, category_source, excluded_from_totals, inserted_at)
    values (${crypto.randomUUID()}, ${options.accountId ?? f.ids.accounts!}, ${`invented-${crypto.randomUUID()}`},
      ${status === "BOOK" ? date : null}, ${date}, ${date}, ${status}, ${options.amount ?? 1234},
      ${options.currency ?? "PLN"}, ${options.direction ?? "DBIT"}, ${options.rawPayloadId ?? f.ids.raw_payloads!},
      ${label}, ${options.merchantKey ?? null}, ${options.merchantSource ?? null}, ${options.description ?? null},
      ${options.counterparty ?? null}, ${categoryId},
      ${categoryId === null ? null : options.categorySource ?? "manual"}, ${options.excluded ?? false},
      ${options.insertedAt ?? sql`now()`}) returning id`;
  if (status === "HOLD" && options.holdState !== undefined) {
    // A new hold is stored `pending` by the database; its later state is an update, as the sync makes it.
    let partner: string | null = null;
    if (options.holdState === "paired") partner = await bankRow(sql, `${label} partner`, { date: "2026-08-05" });
    await sql`update public.transactions set hold_state = ${options.holdState}, paired_with = ${partner}
      where id = ${record!.id}`;
  }
  return record!.id;
}

/** A cash entry, as the cash screen stores it. */
export async function cashRow(sql: Sql, label: string, options: {
  date?: string; amount?: number; direction?: "DBIT" | "CRDT"; categoryId?: string; createdBy?: string | null;
} = {}): Promise<string> {
  const f = fixtures();
  const [record] = await sql<{ id: string }[]>`insert into public.transactions
    (id, origin, status, currency, transaction_date_resolved, amount_minor, direction, merchant_display,
     category_id, category_source, created_by)
    values (${crypto.randomUUID()}, 'manual', 'BOOK', 'PLN', ${options.date ?? warsawToday()}, ${options.amount ?? 700},
      ${options.direction ?? "DBIT"}, ${label}, ${options.categoryId ?? f.ids.categories!}, 'manual',
      ${options.createdBy === undefined ? f.member.id : options.createdBy}) returning id`;
  return record!.id;
}

/** `member_seen` for `userId`: a baseline `baselineHours` back and a visit an hour ago, so rows inserted
 * now are "new" to that member. */
export async function newSince(sql: Sql, userId: string, baselineHours = 2): Promise<void> {
  await sql`insert into public.member_seen (user_id, baseline, seen_at)
    values (${userId}, clock_timestamp() - ${baselineHours} * interval '1 hour', clock_timestamp() - interval '1 hour')
    on conflict (user_id) do update set baseline = excluded.baseline, seen_at = excluded.seen_at`;
}

export async function categoryOf(sql: Sql, id: string): Promise<string | null> {
  const [record] = await sql<{ category_id: string | null }[]>`select category_id from public.transactions where id = ${id}`;
  return record!.category_id;
}

export async function setClosed(sql: Sql, month: string, closed: boolean): Promise<void> {
  if (closed) {
    await sql`insert into public.closed_months (month, closed_by) values (${`${month}-01`}, ${fixtures().member.id})
      on conflict do nothing`;
  } else {
    await sql`delete from public.closed_months where month = ${`${month}-01`}`;
  }
}

/** `month` (`YYYY-MM`) moved `k` months back. */
export function monthsBack(month: string, k: number): string {
  let found = month;
  for (let i = 0; i < k; i++) found = previousMonth(found);
  return found;
}

/** The last day of `month`, `YYYY-MM-DD`. */
export function lastDayOf(month: string): string {
  return addDays(`${addDays(`${month}-28`, 4).slice(0, 7)}-01`, -1);
}

export interface SavingsSeed {
  bonds: string;
  wrzos: string;
  adam: string;
  ewa: string;
  /** The archived item's id, when `archived` was asked for. */
  archived: string | null;
  /** The chart's twelve months, oldest first; the last is the current one. */
  months: string[];
}

/**
 * The savings frames' own content (.ai/design/savings/frames.html, O2–O3d), every date counted back from
 * today and every value invented: Obligacje skarbowe 68 000 zł today (+750 / +700 alternating), WrzosBank
 * EKO 11 550 zł (−50 a month, not updated this month), and two Sosna statement accounts, „Sosna Bank ·
 * Adam” (41 200 zł, wpłaty +800 and odsetki +200 a month; six months back wypłaty −2 200 and wpłaty
 * +1 000; four back wpłaty +2 800; three back +850) and „Sosna Bank · Ewa” (21 200 zł, +400 and
 * +100), each with one upload as of the 3rd of this month. Deposits and withdrawals are own-transfer pairs
 * with a row on the shared fixture's bank account. With `archived`, one more manual item, „Lokata
 * archiwalna”, 10 000 zł from 12 to 4 months back, archived in the middle of the month three back.
 *
 * Written with triggers off (`session_replication_role = replica`), as S1's loader tests write theirs, so
 * the past dates and the pairs go in as they are. `resetHousehold()` takes all of it away.
 */
export async function seedSavingsFrames(sql: Sql, options: { archived?: boolean; historyMonths?: number } = {}): Promise<SavingsSeed> {
  const f = fixtures();
  const by = f.member.id;
  const today = warsawToday();
  const current = today.slice(0, 7);
  const dayNow = Number(today.slice(8, 10));
  const historyMonths = options.historyMonths ?? 14;
  const pad = (n: number) => String(n).padStart(2, "0");
  const months = Array.from({ length: 12 }, (_, i) => monthsBack(current, 11 - i));
  const items = await sql<{ id: string; name: string }[]>`select id, name from public.manual_items`;
  const item = (name: string) => items.find((entry) => entry.name === name)!.id;
  const seed: SavingsSeed = {
    bonds: item("Obligacje skarbowe"), wrzos: item("WrzosBank EKO"),
    adam: crypto.randomUUID(), ewa: crypto.randomUUID(), archived: null, months,
  };
  await sql.begin(async (tx) => {
    await tx`set local session_replication_role = replica`;
    const balance = (itemId: string, asOf: string, amount: number) =>
      tx`insert into public.manual_balances (item_id, as_of, amount_minor, entered_by) values (${itemId}, ${asOf}, ${amount}, ${by})`;

    // Obligacje skarbowe: 68 000 zł now; the month k back changed by +750 (k even) or +700 (k odd).
    let bonds = 6_800_000;
    for (let k = 1; k < historyMonths; k++) {
      bonds -= (k - 1) % 2 === 0 ? 75_000 : 70_000;
      await balance(seed.bonds, lastDayOf(monthsBack(current, k)), bonds);
    }
    const updated = Math.min(15, dayNow);
    if (updated > 1) await balance(seed.bonds, `${current}-01`, 6_780_000);
    await balance(seed.bonds, `${current}-${pad(updated)}`, 6_800_000);

    // WrzosBank EKO: 11 550 zł at the end of last month, 50 zł more each month further back; nothing this month.
    for (let k = 1; k < historyMonths; k++) await balance(seed.wrzos, lastDayOf(monthsBack(current, k)), 1_155_000 + (k - 1) * 5_000);

    if (options.archived) {
      const [archived] = await tx<{ id: string }[]>`insert into public.manual_items (name, item_group, created_at)
        values ('Lokata archiwalna', 'oszczednosci', now()) returning id`;
      seed.archived = archived!.id;
      for (let k = 12; k >= 4; k--) await balance(seed.archived, lastDayOf(monthsBack(current, k)), 1_000_000);
      await tx`update public.manual_items set archived_at = ${`${monthsBack(current, 3)}-15T10:00:00Z`} where id = ${seed.archived}`;
    }

    interface Line { day: string; dir: "CRDT" | "DBIT"; amount: number; label: string; paired: boolean; interest: boolean }
    const [interest] = await tx<{ id: string }[]>`insert into public.categories (name, color_group)
      values ('Oszczędności - odsetki', 'neutral') on conflict do nothing returning id`;
    const interestId = interest?.id
      ?? (await tx<{ id: string }[]>`select id from public.categories where name = 'Oszczędności - odsetki'`)[0]!.id;
    const asOf = dayNow >= 3 ? `${current}-03` : lastDayOf(monthsBack(current, 1));

    const account = async (id: string, name: string, number: string, balanceNow: number, deposit: (k: number) => number, monthly: number) => {
      const lines: Line[] = [];
      for (let k = historyMonths - 1; k >= 1; k--) {
        const m = monthsBack(current, k);
        if (k === 6 && name.endsWith("Adam")) lines.push({ day: `${m}-05`, dir: "DBIT", amount: 220_000, label: `Wypłata ${m}`, paired: true, interest: false });
        lines.push({ day: `${m}-10`, dir: "CRDT", amount: deposit(k), label: `Wpłata ${m}`, paired: true, interest: false });
        lines.push({ day: `${m}-28`, dir: "CRDT", amount: monthly, label: `Odsetki ${m}`, paired: false, interest: true });
      }
      if (dayNow >= 3) {
        lines.push({ day: `${current}-01`, dir: "CRDT", amount: monthly, label: `Odsetki ${current}`, paired: false, interest: true });
        lines.push({ day: `${current}-03`, dir: "CRDT", amount: deposit(0), label: `Wpłata ${current}`, paired: true, interest: false });
      }
      await tx`insert into public.accounts (id, name, currency, kind, own_number, display_name)
        values (${id}, ${name}, 'PLN', 'savings', ${number}, ${name})`;
      const [upload] = await tx<{ id: string }[]>`insert into public.account_uploads (account_id, uploaded_by, rows_added,
        rows_present, newest_booking_date, oldest_resolved_date, balance_minor, balance_as_of, file)
        values (${id}, ${by}, ${lines.length}, ${lines.length}, ${asOf}, ${lines[0]!.day}, ${balanceNow}, ${asOf},
          ${Buffer.from("invented", "utf8")}) returning id`;
      for (const line of lines) {
        const [row] = await tx<{ id: string }[]>`insert into public.transactions (id, account_id, entry_reference, booking_date,
          transaction_date_resolved, status, amount_minor, currency, direction, origin, upload_id, merchant_display,
          category_id, category_source)
          values (${crypto.randomUUID()}, ${id}, ${`invented-${crypto.randomUUID()}`}, ${line.day}, ${line.day}, 'BOOK', ${line.amount}, 'PLN',
            ${line.dir}, 'upload', ${upload!.id}, ${line.label}, ${line.interest ? interestId : null},
            ${line.interest ? "manual" : null}) returning id`;
        if (!line.paired) continue;
        const [partner] = await tx<{ id: string }[]>`insert into public.transactions (id, account_id, entry_reference,
          booking_date, transaction_date_resolved, status, amount_minor, currency, direction, raw_payload_id, merchant_display)
          values (${crypto.randomUUID()}, ${f.ids.accounts!}, ${`invented-${crypto.randomUUID()}`}, ${line.day}, ${line.day}, 'BOOK', ${line.amount},
            'PLN', ${line.dir === "CRDT" ? "DBIT" : "CRDT"}, ${f.ids.raw_payloads!}, ${`Przelew własny ${line.label}`}) returning id`;
        const debit = line.dir === "DBIT" ? row!.id : partner!.id;
        const credit = line.dir === "DBIT" ? partner!.id : row!.id;
        const [pair] = await tx<{ id: string }[]>`insert into public.transaction_pairs (debit_id, credit_id, evidence)
          values (${debit}, ${credit}, 'number') returning id`;
        await tx`insert into public.transaction_pair_members (transaction_id, pair_id) values (${row!.id}, ${pair!.id}), (${partner!.id}, ${pair!.id})`;
      }
    };
    await account(seed.adam, "Sosna Bank · Adam", "PL10101010101010101010101010", 4_120_000,
      (k) => (k === 6 ? 100_000 : k === 4 ? 280_000 : k === 3 ? 85_000 : 80_000), 20_000);
    await account(seed.ewa, "Sosna Bank · Ewa", "PL20202020202020202020202020", 2_120_000, () => 40_000, 10_000);
  });
  return seed;
}

/** A colour token's computed background, read in the page, for comparing against an element's. */
export const tokenColour = (token: string) => {
  const probe = document.createElement("div");
  probe.style.backgroundColor = `var(${token})`;
  document.body.append(probe);
  const colour = getComputedStyle(probe).backgroundColor;
  probe.remove();
  return colour;
};
