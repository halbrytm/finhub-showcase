/**
 * CZĘŚCI invented screen fixtures (spec .ai/specs/2026-11-09-czesci-card-in-details.md), dates from Warsaw today.
 * Every write goes through the member's own RPCs as `authenticated` + `aal2`, as the app's would. `save_split` is
 * revoked from members since CZĘŚCI 3.4 (migration 20261109200600), so splits are seeded with `save_czesci`.
 * Global teardown resets the local database.
 */
import type { Sql } from 'postgres';
import { bankRow, cashRow, category, warsawToday } from './seed';
import { fixtures } from './auth';

export async function czRpc(sql: Sql, fn: 'save_czesci' | 'save_part_comment', args: {
  id: string; save?: object; part?: string | null; body?: string; version?: string | null; member?: string;
}) {
  await sql.begin(async (tx) => {
    await tx`select set_config('request.jwt.claims',${JSON.stringify({ sub: args.member ?? fixtures().member.id, role: 'authenticated', aal: 'aal2' })},true)`;
    await tx`set local role authenticated`;
    if (fn === 'save_part_comment') await tx`select public.save_part_comment(${args.id}::uuid,${args.part ?? null}::uuid,${args.body!},${args.version ?? null}::text::timestamptz)`;
    else await tx`select public.save_czesci(${args.id}::uuid,${tx.json(JSON.parse(JSON.stringify(args.save!)))}::jsonb)`;
  });
}

/** A split through the editor's own save: `structure` only, every part new (`from` null). */
export async function czSplit(sql: Sql, id: string, amountMinor: number, remainder: string, parts: { categoryId: string; amountMinor: number }[], member?: string) {
  await czRpc(sql, 'save_czesci', { id, member, save: {
    structure: { expectedAmountMinor: amountMinor, remainderCategoryId: remainder, parts: parts.map((p) => ({ ...p, from: null })) },
    comments: [], budget: [], removed: [],
  } });
}

export async function czSeed(sql: Sql, options: { unsplit?: boolean; comments?: boolean; noPlan?: boolean; hold?: boolean; excluded?: boolean; cash?: boolean } = {}) {
  const tag = `Invented CZ ${crypto.randomUUID().slice(0, 8)}`, names = [`${tag} A`, `${tag} B`, `${tag} C`, `${tag} D`, `${tag} Outside`];
  const cats: string[] = []; for (const name of names) cats.push(await category(sql, name));
  const year = Number(warsawToday().slice(0, 4)); let plan: string | null = null; let item: string | null = null;
  const itemName = `${tag} item`, doneName = `${tag} realised`, suggestionName = `${tag} suggestion`;
  if (!options.noPlan) {
    const [p] = await sql`insert into public.budget_plans(year) values(${year}) on conflict(year) do update set year=excluded.year returning id`; plan = p!.id;
    for (const c of cats) await sql`insert into public.budget_category_sides(plan_id,category_id,side) values(${plan},${c},${c === cats[4] ? 'poza_planem' : 'wydatki'})`;
    for (const [name, done, suggestion] of [[itemName, false, false], [doneName, true, false], [suggestionName, false, true]] as const) {
      await sql.begin(async (tx) => {
        const [i] = await tx`insert into public.budget_items(plan_id,name,kind,category_id,suggestion) values(${plan},${name},'wydatek',${cats[1]!},${suggestion}) returning id`;
        if (name === itemName) item = i!.id;
        if (done) await tx`insert into public.budget_item_realised(item_id,marked_by) values(${i!.id},${fixtures().member.id})`;
        await tx`insert into public.budget_item_payments(item_id,month,amount_minor) values(${i!.id},${Number(warsawToday().slice(5, 7))},10000)`;
      });
    }
  }
  const id = options.cash ? await cashRow(sql, tag, { amount: 10000, categoryId: cats[0]! }) : await bankRow(sql, tag, { amount: 10000, categoryId: cats[0]!, status: options.hold ? 'HOLD' : 'BOOK', excluded: options.excluded });
  if (!options.unsplit) await czSplit(sql, id, 10000, cats[0]!, [{ categoryId: cats[1]!, amountMinor: 3000 }, { categoryId: cats[2]!, amountMinor: 2000 }]);
  if (options.comments && !options.unsplit) for (const [part, body] of [[cats[1]!, 'Visible B\nSecond line'], [null, 'Visible remainder']] as const) await czRpc(sql, 'save_part_comment', { id, part, body });
  return { id, tag, names, cats, year, plan, item, itemName, doneName, suggestionName };
}
