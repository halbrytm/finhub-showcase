/**
 * Splits for tests whose subject is something else (a loader, a bulk write, a carry, a fold), since CZĘŚCI step 3.4
 * (spec .ai/specs/2026-11-09-czesci-card-in-details.md §7 "BREAKING (internal)", migration 20261109200600) revoked
 * `save_split` and the member's INSERT into `split_save_requests` from `authenticated`. A member now splits only through
 * `public.save_czesci`, so that is what these helpers call — the production path, not the dead one.
 *
 * The arguments are `save_split`'s (transaction, remainder category, `[{categoryId, amountMinor}]`). A stored part kept
 * under the same category keeps its identity (`from` = that category), as `save_split` kept it; every other part is new
 * (`from` null) and a stored part left out is folded/dropped as unseen, as `save_split` dropped it. The expected amount
 * is the stored one, read in the same statement. Runs in whatever role the caller has set (a member with `aal2`).
 *
 * For a test whose subject is `save_split` itself, see `legacySaveSplitAsOwner`: the function still exists and its
 * owner can still run it (spec §3: dropping it is later clean-up), so its own rules stay testable.
 */
import type { Sql, TransactionSql } from 'postgres';
import type { SupabaseClient } from '@supabase/supabase-js';

type Q = Sql | TransactionSql;
type Part = { categoryId: string; amountMinor: number };

export function saveSplitAsMember(tx: Q, id: string, remainder: string | null, parts: readonly Part[]) {
  return tx`select public.save_czesci(${id}::uuid, jsonb_build_object(
    'structure', jsonb_build_object(
      'expectedAmountMinor', (select t.amount_minor from public.transactions as t where t.id = ${id}::uuid),
      'remainderCategoryId', ${remainder}::uuid,
      'parts', coalesce((
        select jsonb_agg(p.value || jsonb_build_object('from', (
          select to_jsonb(s.category_id) from public.transaction_split_parts as s
          where s.transaction_id = ${id}::uuid and s.category_id::text = p.value ->> 'categoryId')) order by p.ordinality)
        from jsonb_array_elements(${tx.json(parts as unknown as Part[])}::jsonb) with ordinality as p), '[]'::jsonb)),
    'comments', '[]'::jsonb, 'budget', '[]'::jsonb, 'removed', '[]'::jsonb))`;
}

/**
 * The same through a member's supabase-js session (PostgREST), for HTTP-level tests. Returns the RPC's answer. `known`
 * skips the two reads for a row the caller just made: its amount, and that it has no parts yet.
 */
export async function saveSplitViaClient(client: SupabaseClient, id: string, remainder: string, parts: readonly Part[], known?: { amountMinor: number; unsplit: true }) {
  let amountMinor: number;
  let kept = new Set<string>();
  if (known !== undefined) amountMinor = known.amountMinor;
  else {
    const [{ data: row, error: rowError }, { data: stored, error: partsError }] = await Promise.all([
      client.from('transactions').select('amount_minor').eq('id', id).single(),
      client.from('transaction_split_parts').select('category_id').eq('transaction_id', id),
    ]);
    if (rowError || partsError) return { data: null, error: rowError ?? partsError };
    amountMinor = Number((row as { amount_minor: number | string }).amount_minor);
    kept = new Set((stored ?? []).map((s: { category_id: string }) => s.category_id));
  }
  return client.rpc('save_czesci', {
    p_transaction_id: id,
    p_save: {
      structure: {
        expectedAmountMinor: amountMinor,
        remainderCategoryId: remainder,
        parts: parts.map((p) => ({ ...p, from: kept.has(p.categoryId) ? p.categoryId : null })),
      },
      comments: [], budget: [], removed: [],
    },
  });
}

/**
 * `save_split` exactly as it was called, run by its owner (the role the migrations run as) with the caller's JWT claims
 * left in place, so `auth.uid()`/`aal` are the member's. Only for tests of `save_split`'s own rules; the member's own
 * call is refused (42501, tests/czesci-ui/revoke.test.ts). Restores the caller's role afterwards.
 */
export async function legacySaveSplitAsOwner(tx: TransactionSql, id: string | null, remainder: string | null, parts: unknown) {
  const role = (await tx<{ role: string }[]>`select current_user as role`)[0]?.role ?? 'postgres';
  await tx.unsafe('reset role');
  try {
    return await tx`select public.save_split(${id}::uuid, ${remainder}::uuid, ${tx.json(parts as Part[])}::jsonb)`;
  } finally {
    // After a refusal the transaction is aborted until the caller's savepoint is rolled back, which restores the role.
    if (role !== 'postgres') await tx.unsafe(`set local role ${role}`).catch(() => undefined);
  }
}
