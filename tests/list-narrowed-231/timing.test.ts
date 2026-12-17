/**
 * #231 (verifier), spec §5 timing: the Transakcje opening screen's server time, with and without a filter SQL
 * cannot narrow (a category, „Z komentarzem”, „Przelewy własne”), over an invented history of the production
 * size order (~6 000 rows over five years). Since #231 a filter alone reads every match of the history for the
 * summary, so this is the case the change can slow down.
 *
 * Opt-in (`FINHUB_TIMING=1`): a timing is a measurement, not a rule the suite can hold on every machine. It runs
 * the real page component (`page.tsx`, data and gate, no HTML) through the member's own client against the local
 * stack — so it has no Vercel↔Supabase latency: a local pass is a lower bound, a local miss is a miss. It prints
 * the median and worst of `RUNS` and the number of database calls, and asserts the median against §5's 1.0 s.
 * Invented data only; every public table is snapshot-restored afterwards, the invented user dropped.
 */
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { API_URL, category, connect, dropUsers, localKeys, realUser, seedBank, snapshotPublic, type RealUser } from '../support/real-household.ts';
import { currentMonthKey, shiftMonth } from '../../supabase/functions/_shared/calendar.ts';

const state = vi.hoisted(() => ({ client: null as unknown }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => state.client }));
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock('next/navigation', async (original) => ({ ...await original<object>(), redirect: (path: string) => { throw new Error(`redirect:${path}`); }, notFound: () => { throw new Error('not-found'); } }));
import TransactionsPage from '../../src/app/(app)/transakcje/page.tsx';

const ON = process.env.FINHUB_TIMING === '1';
/** A model of the network, not a measurement of it: each database request held this long before it is sent
 * (production: Vercel `fra1` next to Supabase `eu-central-1`, docs/production.md). 0 = the local stack as is. */
const LATENCY_MS = Number(process.env.FINHUB_TIMING_LATENCY_MS ?? '0');
const RUNS = 7;
const HISTORY_MONTHS = 60;
const sql = connect();
let restore: () => Promise<void>, member: RealUser;
let calls = 0;
/** Sequential depth: a request's round is one more than the deepest request that had ended when it started. */
let ended: number[] = [];
let rounds = 0;
const ids: { cat?: string } = {};

describe.skipIf(!ON)('#231 §5 timing: opening screen, filtered vs not, ~6 000-row history', () => {
  beforeAll(async () => {
    restore = await snapshotPublic(sql);
    member = await realUser(sql, { member: true, totp: true });
    const session = (await member.client.auth.getSession()).data.session!;
    const counting = async (input: RequestInfo | URL, init?: RequestInit) => {
      calls += 1;
      const round = 1 + Math.max(0, ...ended);
      rounds = Math.max(rounds, round);
      if (LATENCY_MS > 0) await new Promise((resolve) => setTimeout(resolve, LATENCY_MS));
      const response = await fetch(input, init);
      ended.push(round);
      return response;
    };
    const client: SupabaseClient = createClient(API_URL, localKeys().publishable, { global: { fetch: counting }, auth: { autoRefreshToken: false, persistSession: false } });
    const set = await client.auth.setSession({ access_token: session.access_token, refresh_token: session.refresh_token });
    if (set.error) throw new Error('Invented timing session failed');
    state.client = client;

    // Three invented accounts, 24 categories (one own-transfer), 100 rows a month for 60 months = 6 000 rows;
    // every 20th row commented (~300), every 30th in the own-transfer category (~200), every 25th excluded,
    // category i%23 otherwise (~260 in the measured category), every 9th a credit.
    const banks = [await seedBank(sql, 'Invented Timing A'), await seedBank(sql, 'Invented Timing B'), await seedBank(sql, 'Invented Timing C')];
    const cats: string[] = [];
    for (let n = 0; n < 23; n++) cats.push(await category(sql, `Invented timing ${n}`));
    const own = await category(sql, 'Invented timing own', { own: true });
    ids.cat = cats[5];
    const first = shiftMonth(currentMonthKey(new Date()), -(HISTORY_MONTHS - 1));
    for (const [k, bank] of banks.entries()) {
      await sql`insert into public.transactions (account_id, entry_reference, booking_date, transaction_date, transaction_date_resolved, status,
          amount_minor, currency, direction, raw_payload_id, merchant_display, description_raw, category_id, category_source, excluded_from_totals)
        select ${bank.accountId}, 'invented-timing-' || ${k}::int || '-' || n, d, d, d, 'BOOK',
          100 + (n * 37) % 90000, 'PLN', case when n % 9 = 0 then 'CRDT' else 'DBIT' end, ${bank.rawPayloadId},
          'Invented timing merchant ' || (n % 140), 'Invented timing description ' || n,
          case when n % 30 = 0 then ${own}::uuid else (${cats}::uuid[])[1 + (n % 23)] end,
          'manual', n % 25 = 0
        from (select n, (${`${first}-01`}::date + (((n - ${k * 2000}::int) * 1826 / 2000) || ' days')::interval)::date as d
              from generate_series(${k * 2000 + 1}::int, ${k * 2000 + 2000}::int) n) s
        where d <= current_date`;
    }
    await sql`insert into public.transaction_comments (transaction_id, body, updated_by)
      select id, 'Invented timing comment', ${member.id} from public.transactions
      where entry_reference like 'invented-timing-%' and (split_part(entry_reference, '-', 4))::int % 20 = 0`;
    await sql`analyze public.transactions`;
    await sql`analyze public.transaction_comments`;
  }, 300_000);

  afterAll(async () => {
    try { if (restore) await restore(); } finally { if (member) await dropUsers(sql, [member.id]); await sql.end({ timeout: 5 }); }
  });

  async function time(params: Record<string, string>) {
    const searchParams = Promise.resolve({ miesiac: currentMonthKey(new Date()), ...params });
    await TransactionsPage({ searchParams }); // warm-up: module load, connection, plan cache
    const runs: number[] = [];
    let perRun = 0, depth = 0;
    for (let i = 0; i < RUNS; i++) {
      calls = 0; rounds = 0; ended = [];
      const started = performance.now();
      await TransactionsPage({ searchParams: Promise.resolve({ miesiac: currentMonthKey(new Date()), ...params }) });
      runs.push(performance.now() - started);
      perRun = calls; depth = rounds;
    }
    runs.sort((a, b) => a - b);
    return { median: runs[Math.floor(RUNS / 2)]!, worst: runs.at(-1)!, calls: perRun, rounds: depth };
  }

  it('reports the server time of each opening and holds §5\'s 1.0 s at the median', async () => {
    const [seeded] = await sql<{ count: number }[]>`select count(*)::int as count from public.transactions where entry_reference like 'invented-timing-%'`;
    const count = seeded!.count;
    const cases: [string, Record<string, string>][] = [
      ['full list (no filter)', {}],
      ['kategoria (one category)', { kategoria: ids.cat! }],
      ['komentarz=1 (Z komentarzem)', { komentarz: '1' }],
      ['wlasne=1 (Przelewy własne)', { wlasne: '1' }],
      ['kategoria + komentarz', { kategoria: ids.cat!, komentarz: '1' }],
      ['kierunek=wplywy (SQL-narrowed, for comparison)', { kierunek: 'wplywy' }],
      ['search q (for comparison)', { q: 'merchant 7' }],
      ['kategoria, sort=kategorie (one month)', { kategoria: ids.cat!, sort: 'kategorie' }],
    ];
    const lines = [`seeded ${count} invented rows over ${HISTORY_MONTHS} months; ${RUNS} runs each after one warm-up; simulated latency ${LATENCY_MS} ms/request`];
    const results: { name: string; median: number }[] = [];
    for (const [name, params] of cases) {
      const r = await time(params);
      lines.push(`${name.padEnd(48)} median ${r.median.toFixed(0).padStart(5)} ms  worst ${r.worst.toFixed(0).padStart(5)} ms  db calls ${String(r.calls).padStart(2)}  sequential rounds ${r.rounds}`);
      results.push({ name, median: r.median });
    }
    process.stdout.write(`\n${lines.join('\n')}\n\n`);
    expect(count).toBeGreaterThanOrEqual(5500);
    for (const r of results) expect(r.median, r.name).toBeLessThan(1000);
  }, 600_000);
});
