/** Invented local fixtures. Each committed scenario restores snapshotPublic. */
import type { Sql } from 'postgres';
import { createClient } from '@supabase/supabase-js';
import { API_URL, localKeys, type RealUser } from '../support/real-household.ts';
export { bankRow, category, connect, dropUsers, realUser, seedBank, snapshotPublic } from '../support/real-household.ts';
export type { RealUser } from '../support/real-household.ts';
export const year = Number(new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Warsaw', year: 'numeric' }).format(new Date()));
export const month = `${year}-06`;
export async function plan(sql: Sql, cats: string[], y = year) {
  const id = (await sql`insert into public.budget_plans(year) values (${y}) returning id`)[0]!.id as string;
  const lines: string[] = [];
  for (const [i,c] of cats.entries()) {
    await sql`insert into public.budget_category_sides(plan_id,category_id,side) values (${id},${c},${i === 1 ? 'przychody' : 'wydatki'})`;
    const line = (await sql`insert into public.budget_lines(plan_id,kind,category_id) values (${id},'category',${c}) returning id`)[0]!.id as string;
    await sql`insert into public.budget_line_months(line_id,month,amount_minor) select ${line},m,${(i+1)*10000} + m from generate_series(12,1,-1) g(m)`;
    lines.push(line);
  }
  return { id, lines };
}
export async function item(sql: Sql, p: string, c: string, options: { m?: number; amount?: number; kind?: string; suggestion?: boolean } = {}) {
  return sql.begin(async tx => {
    const id = (await tx`insert into public.budget_items(plan_id,name,kind,category_id,suggestion)
      values (${p},'Invented loader item',${options.kind ?? 'wydatek'},${c},${options.suggestion ?? false}) returning id`)[0]!.id as string;
    await tx`insert into public.budget_item_payments(item_id,month,amount_minor) values (${id},${options.m ?? 6},${options.amount ?? 5000})`;
    return id;
  });
}
export async function pin(sql: Sql, t: string, i: string, part: string | null = null) {
  await sql`insert into public.budget_pins(transaction_id,part,item_id) values (${t},${part},${i})`;
}
export async function approve(sql: Sql, p: string, user: string) {
  await sql.begin(async tx => {
    await tx`select set_config('request.jwt.claims',${JSON.stringify({sub:user,role:'authenticated',aal:'aal2'})},true)`;
    await tx`set local role authenticated`;
    await tx`select public.budget_approve(${p},0)`;
  });
}
export interface Call { table: string; url: URL; round: number; end: number }
/** Real local HTTP, delivered in parallel batches, as speed-114/rounds.test.ts. */
export async function observe(user: RealUser, token?: string) {
  const calls: Call[] = [];
  let pending: { call: Call; response: Promise<Response>; resolve: (r: Response) => void; reject: (e: unknown) => void }[] = [];
  let scheduled = false;
  async function release() {
    const batch = pending; pending = [];
    const results = await Promise.allSettled(batch.map(p => p.response));
    const end = performance.now();
    scheduled = false;
    batch.forEach((p,i) => { p.call.end = end; const r = results[i]!; if (r.status === 'fulfilled') p.resolve(r.value); else p.reject(r.reason); });
    if (pending.length && !scheduled) { scheduled = true; setTimeout(() => { void release(); },30); }
  }
  const client = createClient(API_URL, localKeys().publishable, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (input,init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.origin !== API_URL) throw new Error('Only local Supabase allowed');
      if (!url.pathname.startsWith('/rest/')) return fetch(input,init);
      const start = performance.now();
      const call: Call = { table: url.pathname.split('/').at(-1)!, url, end: Infinity,
        round: 1 + Math.max(0,...calls.filter(c=>c.end<=start).map(c=>c.round)) };
      calls.push(call);
      const response = fetch(input,init).then(async r => { await r.clone().text(); return r; });
      const result = new Promise<Response>((resolve,reject) => pending.push({ call,response,resolve,reject }));
      if (!scheduled) { scheduled = true; setTimeout(() => { void release(); },30); }
      return result;
    } },
  });
  const session = (await user.client.auth.getSession()).data.session!;
  const r = await client.auth.setSession({ access_token: token ?? session.access_token, refresh_token: session.refresh_token });
  if (r.error) throw new Error('Invented session setup failed');
  calls.length = 0;
  return { client, calls };
}
export function trace(label: string, calls: Call[]) {
  const rounds = Math.max(0,...calls.map(c=>c.round));
  const tables = Object.fromEntries([...new Set(calls.map(c=>c.table))].map(t=>[t,calls.filter(c=>c.table===t).length]));
  process.stdout.write(JSON.stringify({scenario:label,requests:calls.length,rounds,tables})+'\n');
  return rounds;
}
