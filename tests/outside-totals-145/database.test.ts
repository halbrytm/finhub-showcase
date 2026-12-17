import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql } from "postgres";
import { attempt, become, becomeOwner, connect, createUser, inRolledBackTransaction, provision, seedHousehold,
  insertAccount, insertTransaction } from "../rls/support.ts";

let sql: Sql;
beforeAll(async () => { sql = await connect(); });
afterAll(async () => { await sql?.end({ timeout: 5 }); });

describe("#145 database authority and legacy migration", () => {
  it("migration backfills the folded existing withdrawal name, leaves other names counted and does not change own-transfer evidence", async () => {
    await inRolledBackTransaction(sql, async tx => {
      await tx`drop trigger categories_guard_counts_in_totals on public.categories`;
      await tx`drop function public.guard_categories_counts_in_totals()`;
      await tx`alter table public.categories drop column counts_in_totals`;
      const rows = await tx`insert into public.categories(name) values ('WYPŁATA GOTÓWKI'), ('Invented ordinary cash expense') returning id,name`;
      await tx.unsafe(readFileSync(new URL("../../supabase/migrations/20261025130000_categories_counts_in_totals.sql", import.meta.url), "utf8"));
      const got = await tx`select name,counts_in_totals,is_own_transfer from public.categories where id in ${tx(rows.map(r => r.id))} order by name`;
      expect(got).toEqual([
        { name: "Invented ordinary cash expense", counts_in_totals: true, is_own_transfer: false },
        { name: "WYPŁATA GOTÓWKI", counts_in_totals: false, is_own_transfer: false },
      ]);
    });
  });

  it("postgres alone may insert false and change either direction; normal default stays true", async () => {
    await inRolledBackTransaction(sql, async tx => {
      const [outside] = await tx`insert into public.categories(name,counts_in_totals) values ('Invented outside',false) returning id,counts_in_totals`;
      const [ordinary] = await tx`insert into public.categories(name) values ('Invented normal') returning counts_in_totals`;
      expect(ordinary!.counts_in_totals).toBe(true);
      expect(outside!.counts_in_totals).toBe(false);
      expect((await tx`update public.categories set counts_in_totals=true where id=${outside!.id} returning counts_in_totals`)[0]!.counts_in_totals).toBe(true);
      expect((await tx`update public.categories set counts_in_totals=false where id=${outside!.id} returning counts_in_totals`)[0]!.counts_in_totals).toBe(false);
    });
  });

  it.each(["authenticated", "service_role"] as const)("%s cannot insert false, update either direction, upsert false or spoof JWT/session settings", async role => {
    await inRolledBackTransaction(sql, async tx => {
      const id = await createUser(tx, "invented-counts-member"); await provision(tx, id);
      const [outside] = await tx`insert into public.categories(name,counts_in_totals) values ('Invented excluded',false) returning id`;
      const [ordinary] = await tx`insert into public.categories(name) values ('Invented included') returning id`;
      await become(tx, role, id);
      await tx`select set_config('request.jwt.claim.role','postgres',true), set_config('finhub.internal_write','true',true)`;
      for (const query of [
        () => attempt(tx, sp => sp`insert into public.categories(name,counts_in_totals) values ('Invented forbidden',false) returning id`),
        () => attempt(tx, sp => sp`update public.categories set counts_in_totals=false where id=${ordinary!.id} returning id`),
        () => attempt(tx, sp => sp`update public.categories set counts_in_totals=true where id=${outside!.id} returning id`),
        () => attempt(tx, sp => sp`insert into public.categories(id,name,counts_in_totals) values (${ordinary!.id},'Invented included',false) on conflict(id) do update set counts_in_totals=false returning id`),
      ]) expect(await query()).toMatchObject({ refused: true, code: "42501" });
      expect(await attempt(tx, sp => sp`update public.categories set name='Invented legitimate rename' where id=${outside!.id} returning id`)).toMatchObject({ refused: false, rowCount: 1 });
      expect(await attempt(tx, sp => sp`insert into public.categories(name) values ('Invented legitimate new category') returning id`)).toMatchObject({ refused: false, rowCount: 1 });
      await becomeOwner(tx);
      expect((await tx`select counts_in_totals from public.categories where id=${outside!.id}`)[0]!.counts_in_totals).toBe(false);
    });
  });
});

describe("#145 W6: database pairing boundary", () => {
  it.each(["number", "manual"])("W6: refuses a withdrawal pair even with %s evidence", async evidence => {
    await inRolledBackTransaction(sql, async tx => {
      const f = await seedHousehold(tx);
      const otherAccount = await insertAccount(tx, f.connectionId);
      const otherTransaction = await insertTransaction(tx, otherAccount, f.rawPayloadId);
      await tx`update public.categories set counts_in_totals=false where id=${f.categoryId}`;
      await tx`update public.accounts set own_number='PL22222222222222222222222222' where id=${otherAccount}`;
      await tx`update public.pairing_settings set enabled=true,window_days=4`;
      await tx`update public.transactions set status='BOOK',direction='DBIT',amount_minor=70000,
        transaction_date_resolved='2026-06-15',category_id=${f.categoryId},category_source='manual',
        counterparty_number='PL22222222222222222222222222' where id=${f.transactionId}`;
      await tx`update public.transactions set status='BOOK',direction='CRDT',amount_minor=70000,
        transaction_date_resolved='2026-06-15' where id=${otherTransaction}`;
      await become(tx, "authenticated", f.memberId);
      if (evidence === "manual") {
        const outcome = await attempt(tx, sp => sp`select public.link_own_transfer_pair(${f.transactionId},${otherTransaction})`);
        expect(outcome.refused).toBe(true);
      } else {
        const outcome = await attempt(tx, async sp => {
          const pairs = await sp`insert into public.transaction_pairs(debit_id,credit_id,evidence)
            values (${f.transactionId},${otherTransaction},'number') returning id`;
          await sp`insert into public.transaction_pair_members(transaction_id,pair_id)
            values (${f.transactionId},${pairs[0]!.id}),(${otherTransaction},${pairs[0]!.id})`;
          await sp`set constraints transaction_pairs_complete immediate`;
          return pairs;
        });
        expect(outcome.refused).toBe(true);
      }
    });
  });
});
