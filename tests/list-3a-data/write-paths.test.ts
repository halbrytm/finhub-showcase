/** #106 K3 indexed writes: actual roles, rolled-back invented fixtures. */
import { beforeAll, afterAll, expect, it } from 'vitest';
import type { Sql } from 'postgres';
import { connect, inRolledBackTransaction, become, becomeOwner, seedHousehold, insertTransaction } from '../rls/support.ts';
import { fixture, save, split } from '../split-s1/support.ts';
import { parseSosnaExport } from '../../supabase/functions/_shared/sosna/parse.ts';
let sql:Sql;
beforeAll(async()=> {sql=await connect();}); afterAll(async()=> {if(sql) await sql.end({timeout:5});});
it('indexed owner import writes and member Sosna upload succeed and are searchable',async()=>inRolledBackTransaction(sql,async tx=> {
  const f=await seedHousehold(tx);
  // import-history/index.ts writes categorisation with its explicit postgres connection.
  await tx`update transactions set merchant_display='Invented history',category_id=${f.categoryId},category_source='import' where id=${f.transactionId}`;
  const own='3'.repeat(26),other='5'.repeat(26);
  await tx`insert into accounts(name,display_name,kind,currency,own_number) values('Invented Sosna','Invented Sosna','savings','PLN',${'PL'+own})`;
  const xml=`<?xml version="1.0" encoding="ISO-8859-2"?><operacje><operacja num="1"><id>invented-upload</id><data_waluty>2026-08-10</data_waluty><data_ksiegowa>2026-08-11</data_ksiegowa><rodzaj>Przelew wymyslony</rodzaj><rachunek_o>${other}</rachunek_o><rachunek_n>${own}</rachunek_n><kwota>85.40</kwota><saldo_po_operacji>1250.00</saldo_po_operacji><strona>WN</strona><waluta>PLN</waluta><nazwa1>Invented Sosna merchant</nazwa1><tresc1>Invented Sosna description</tresc1></operacja></operacje>`;
  const p=parseSosnaExport(new TextEncoder().encode(xml)); expect(p.ok).toBe(true); if(!p.ok) throw Error('invalid invented fixture');
  await become(tx,'authenticated',f.memberId);
  const [upload]=await tx`select * from upload_sosna_file(${p.ownNumber},null,${tx.json(p.rows as never)},${p.balance.minor},${p.balance.asOf}::date,${p.newestBookingDate}::date,${p.oldestResolvedDate}::date,decode(${Buffer.from(xml).toString('hex')},'hex'),'invented.xml')`;
  expect(upload!.rows_added).toBe(1);
  expect(await tx`select id from search_transactions('Invented history') where id=${f.transactionId}`).toEqual([{id:f.transactionId}]);
  expect((await tx`select id from search_transactions('Invented Sosna merchant')`).length).toBe(1);
}));
it('owner definer writes: split save, automatic pairing and hold carry succeed after search indexes',async()=>inRolledBackTransaction(sql,async tx=> {
  const f=await fixture(tx);
  await become(tx,'authenticated',f.memberId); await save(tx,f);
  expect(await split(tx,f.transactionId)).toHaveLength(1);
  await becomeOwner(tx);
  const booked=await insertTransaction(tx,f.accountId,f.rawPayloadId);
  await tx`update transactions set status='HOLD',hold_state='pending',counterparty_number=null where id=${f.transactionId}`;
  await tx`update transactions set amount_minor=100 where id=${booked}`;
  await tx`update private.carry_settings set carry=true`;
  await become(tx,'service_role',null);
  await tx`select public.pair_hold(${f.transactionId}::uuid,${booked}::uuid)`;
  await becomeOwner(tx);
  expect(await split(tx,booked)).toHaveLength(1);
  const [hold]=await tx`select hold_state from transactions where id=${f.transactionId}`; expect(hold!.hold_state).toBe('paired');
  const debit=await insertTransaction(tx,f.accountId,f.rawPayloadId);
  await tx`update transactions set amount_minor=100,counterparty_number=${'PL'+'2'.repeat(26)} where id=${debit}`;
  await become(tx,'service_role',null);
  const [paired]=await tx`select public.apply_own_transfer_pairs(${tx.json([{debitId:debit,creditId:f.credit,evidence:'number'}])}::jsonb) as count`;
  expect(paired!.count).toBe(1);
  await becomeOwner(tx);
  expect((await tx`select transaction_id from transaction_pair_members where transaction_id in (${debit},${f.credit})`).length).toBe(2);
}));
