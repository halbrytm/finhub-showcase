import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql, TransactionSql } from "postgres";
import { attempt, become, connect, inRolledBackTransaction, insertAccount, insertCategory, insertTransaction,
  seedHousehold } from "../rls/support.ts";

// #145 round 2, W6 in the database: „Wypłata gotówki” never pairs, by any evidence and any path
// (`link_own_transfer_pair`, `apply_own_transfer_pairs`, a direct insert). Each refusal has a control —
// the same rows with the category counting — that pairs, so the refusal is the category's doing.
// Every scenario runs in a rolled-back transaction. All values are invented.

let sql: Sql;
beforeAll(async () => { sql = await connect(); });
afterAll(async () => { await sql?.end({ timeout: 5 }); });

const NUMBER_B = "PL22222222222222222222222222";
const NUMBER_A = "PL11111111111111111111111111";

/** A debit on account A and a credit on account B, 700,00 zł on one day, pairing on with a 4-day
 * window. `side` says which of the two is in the withdrawal category (`counts` sets that category's
 * flag); the other is in an ordinary category. The debit names B's own number (number evidence). */
async function fixture(tx: TransactionSql, side: "debit" | "credit", counts: boolean) {
  const f = await seedHousehold(tx);
  const otherAccount = await insertAccount(tx, f.connectionId);
  const credit = await insertTransaction(tx, otherAccount, f.rawPayloadId);
  const ordinary = await insertCategory(tx);
  await tx`update public.categories set counts_in_totals=${counts} where id=${f.categoryId}`;
  await tx`update public.accounts set own_number=${NUMBER_A} where id=${f.accountId}`;
  await tx`update public.accounts set own_number=${NUMBER_B} where id=${otherAccount}`;
  await tx`update public.pairing_settings set enabled=true, window_days=4`;
  const debitCategory = side === "debit" ? f.categoryId : ordinary;
  const creditCategory = side === "credit" ? f.categoryId : ordinary;
  await tx`update public.transactions set status='BOOK', direction='DBIT', amount_minor=70000,
    transaction_date_resolved='2026-06-15', category_id=${debitCategory}, category_source='manual',
    counterparty_number=${NUMBER_B} where id=${f.transactionId}`;
  await tx`update public.transactions set status='BOOK', direction='CRDT', amount_minor=70000,
    transaction_date_resolved='2026-06-15', category_id=${creditCategory}, category_source='manual',
    counterparty_number=null where id=${credit}`;
  return { ...f, debit: f.transactionId, credit };
}

const SIDES = ["debit", "credit"] as const;

describe("#145 W6 round 2: the database never pairs a withdrawal", () => {
  it.each(SIDES)("„Połącz” (link_own_transfer_pair) with the withdrawal as the %s: control pairs, withdrawal → PR016", async (side) => {
    await inRolledBackTransaction(sql, async (tx) => {
      const control = await fixture(tx, side, true);
      await become(tx, "authenticated", control.memberId);
      const ok = await attempt(tx, (sp) => sp`select public.link_own_transfer_pair(${control.debit}, ${control.credit}) as id`);
      expect(ok).toMatchObject({ refused: false, rowCount: 1 });
    });
    await inRolledBackTransaction(sql, async (tx) => {
      const f = await fixture(tx, side, false);
      await become(tx, "authenticated", f.memberId);
      // Either argument order: the function sorts debit and credit itself.
      for (const [a, b] of [[f.debit, f.credit], [f.credit, f.debit]]) {
        const outcome = await attempt(tx, (sp) => sp`select public.link_own_transfer_pair(${a!}, ${b!}) as id`);
        expect(outcome).toMatchObject({ refused: true, code: "PR016" });
      }
      expect(await tx`select 1 from public.transaction_pair_members where transaction_id in (${f.debit}, ${f.credit})`).toHaveLength(0);
    });
  });

  it.each(SIDES)("the automatic path (apply_own_transfer_pairs, number evidence), withdrawal as the %s: control forms 1, withdrawal 0", async (side) => {
    for (const counts of [true, false]) {
      await inRolledBackTransaction(sql, async (tx) => {
        const f = await fixture(tx, side, counts);
        await become(tx, "service_role", f.memberId);
        const [row] = await tx`select public.apply_own_transfer_pairs(${tx.json([{ debitId: f.debit, creditId: f.credit, evidence: "number" }])}) as formed`;
        expect(row!.formed).toBe(counts ? 1 : 0);
      });
    }
  });

  it.each(["authenticated", "service_role"] as const)("a direct insert by %s with number evidence is refused for a withdrawal (23514), accepted in control", async (role) => {
    for (const counts of [true, false]) {
      await inRolledBackTransaction(sql, async (tx) => {
        const f = await fixture(tx, "debit", counts);
        await become(tx, role, f.memberId);
        const outcome = await attempt(tx, async (sp) => {
          const pairs = await sp`insert into public.transaction_pairs (debit_id, credit_id, evidence)
            values (${f.debit}, ${f.credit}, 'number') returning id`;
          await sp`insert into public.transaction_pair_members (transaction_id, pair_id)
            values (${f.debit}, ${pairs[0]!.id}), (${f.credit}, ${pairs[0]!.id})`;
          await sp`set constraints transaction_pairs_complete immediate`;
          return pairs;
        });
        if (counts) expect(outcome.refused).toBe(false);
        else {
          expect(outcome).toMatchObject({ refused: true, code: "23514" });
          expect(outcome.message).toContain("counts in no total");
        }
      });
    }
  });

  it("the refusal follows the flag, not the name: a category renamed away from „Wypłata gotówki” but still flagged is refused", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const f = await fixture(tx, "debit", false);
      await tx`update public.categories set name='Invented renamed outside' where id=${f.categoryId}`;
      await become(tx, "authenticated", f.memberId);
      expect(await attempt(tx, (sp) => sp`select public.link_own_transfer_pair(${f.debit}, ${f.credit}) as id`))
        .toMatchObject({ refused: true, code: "PR016" });
    });
  });

  it("an uncategorised row still pairs (the rule is only for a flagged category)", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const f = await fixture(tx, "debit", false);
      await tx`update public.transactions set category_id=null, category_source=null where id=${f.debit}`;
      await become(tx, "authenticated", f.memberId);
      expect(await attempt(tx, (sp) => sp`select public.link_own_transfer_pair(${f.debit}, ${f.credit}) as id`))
        .toMatchObject({ refused: false, rowCount: 1 });
    });
  });
});
