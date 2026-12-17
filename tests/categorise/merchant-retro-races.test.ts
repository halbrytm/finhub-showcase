/** Other member commits while the pick waits on its candidate lock. Local DB only; explicit cleanup. */
import { afterAll, beforeAll, expect, it } from "vitest";
import type { Sql } from "postgres";
import { become, connect, insertTransaction } from "../rls/support.ts";
import { cleanup, fixture } from "../split-s1/support.ts";
// CZĘŚCI 3.4 (migration 20261109200600) revoked save_split and the member's split_save_requests insert: a member splits
// through save_czesci (tests/czesci-ui/split-seed.ts); the split here is a fixture, not the subject.
import { saveSplitAsMember } from "../czesci-ui/split-seed.ts";
let owner: Sql;
beforeAll(async () => { owner = await connect(); });
afterAll(async () => { if (owner) await owner.end(); });
function gate() { let resolve!: () => void; const promise = new Promise<void>(r => { resolve = r; }); return { promise, resolve }; }
for (const change of ["categorised", "split", "paired", "excluded"] as const) {
  it(`merchant-retro concurrency: candidate ${change} by another member while pick waits is left alone`, async () => {
    const old = (await owner`select enabled, window_days from public.pairing_settings`)[0]!;
    const f = await owner.begin(tx => fixture(tx)), a = await connect(), b = await connect();
    const key = `INVENTED RETRO RACE ${crypto.randomUUID()}`;
    let picked = "";
    const release = gate(), ready = gate();
    let before: unknown;
    let first: Promise<unknown> | undefined, second: Promise<{ prior: { transactions: { transactionId: string }[] } }> | undefined;
    try {
      picked = await owner.begin(tx => insertTransaction(tx, f.accountId, f.rawPayloadId));
      await owner`update public.transactions set category_id = null, category_source = null,
        merchant_key = ${key}, merchant_source = 'description', merchant_display = 'Invented race shop'
        where id in (${picked}, ${f.transactionId})`;
      first = a.begin(async tx => {
        await become(tx, "authenticated", f.b);
        await tx`set local statement_timeout = '10s'`;
        // Hold a candidate that is still eligible in the other connection's initial snapshot.
        await tx`select id from public.transactions where id = ${f.transactionId} for update`;
        if (change === "categorised") await tx`update public.transactions set category_id = ${f.categoryId}, category_source = 'manual' where id = ${f.transactionId}`;
        if (change === "split") await saveSplitAsMember(tx, f.transactionId, f.categoryId, [{ categoryId: f.part, amountMinor: 40 }]);
        if (change === "excluded") await tx`update public.transactions set excluded_from_totals = true where id = ${f.transactionId}`;
        if (change === "paired") {
          const [pair] = await tx`insert into public.transaction_pairs(debit_id, credit_id, evidence) values (${f.transactionId}, ${f.credit}, 'manual') returning id`;
          await tx`insert into public.transaction_pair_members(transaction_id, pair_id) values (${f.transactionId}, ${pair!.id}), (${f.credit}, ${pair!.id})`;
        }
        before = (await tx`select category_id, category_source, excluded_from_totals from public.transactions where id = ${f.transactionId}`)[0]!;
        ready.resolve(); await release.promise;
      });
      first.catch(() => ready.resolve()); await ready.promise;
      let pid = 0; const started = gate();
      second = b.begin(async tx => {
        await become(tx, "authenticated", f.memberId);
        await tx`set local statement_timeout = '10s'`;
        pid = (await tx`select pg_backend_pid() as pid`)[0]!.pid as number; started.resolve();
        const plan = { transactions: [{ transactionId: picked, categoryId: f.next, categorySource: "manual" }], pairs: [{ merchantKey: key, titleKey: null, categoryId: f.next, origin: "user", sourceIds: [picked] }], mixed: [] };
        return (await tx`select public.pick_category(${tx.json(plan)}::jsonb) as answer`)[0]!.answer;
      });
      second.catch(() => started.resolve()); await started.promise;
      let waiting = false;
      for (let i = 0; i < 100; i++) {
        waiting = (await owner`select wait_event_type = 'Lock' as waiting from pg_stat_activity where pid = ${pid}`)[0]?.waiting === true;
        if (waiting) break;
        await new Promise(r => setTimeout(r, 10));
      }
      release.resolve();
      const [, answer] = await Promise.all([first, second]);
      expect(waiting, "the test must actually overlap the two transactions").toBe(true);
      expect(answer).toMatchObject({ others: [], prior: { transactions: [{ transactionId: picked }] } });
      expect(answer.prior.transactions).toHaveLength(1);
      const [candidate] = await owner`select category_id, category_source, excluded_from_totals from public.transactions where id = ${f.transactionId}`;
      expect(candidate).toEqual(before);
    } finally {
      release.resolve(); await Promise.allSettled([first, second].filter(Boolean));
      await a.end(); await b.end();
      await owner`delete from public.merchant_categories where merchant_key = ${key}`;
      await cleanup(owner, f);
      await owner`delete from public.activity_log where entity_id = ${picked} or new_value ->> 'merchant_key' = ${key} or old_value ->> 'merchant_key' = ${key}`;
      await owner`update public.pairing_settings set enabled = ${old.enabled}, window_days = ${old.window_days}`;
    }
  }, 20_000);
}
