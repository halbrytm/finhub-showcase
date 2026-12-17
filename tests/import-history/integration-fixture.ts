import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import postgres from 'postgres';
import * as XLSX from 'xlsx';

export const root = resolve(import.meta.dirname, '../..');
export const dbUrl = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
export const sql = postgres(dbUrl, {max:1});
export const own = ['Przelew własny','Spłata karty kredytowej','Regularne oszczędzanie','Lokaty i konto oszcz.'];
export const serial = (date:string) => (Date.parse(date+'T00:00:00Z')-Date.UTC(1899,11,30))/86400000;
export const row = (date:unknown, amount:unknown, category:unknown, account:unknown='Invented account', description:unknown='Invented description') => [date,description,account,category,amount,null];
export const oldOwnRows = () => own.map(name=>row(serial('2023-01-01'),-1,name));
export const dir = mkdtempSync(join(tmpdir(),'finhub-import-verifier-'));
export function file(rows:unknown[][]) {
  const book=XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet([['#Data operacji','#Opis operacji','#Rachunek','#Kategoria','#Kwota','Miesiąc'],...rows]),'Lista transakcji 2026');
  const path=join(dir,crypto.randomUUID()+'.xlsx');
  writeFileSync(path,XLSX.write(book,{bookType:'xlsx',type:'buffer'}));
  return path;
}
export function run(path:string, apply=false, script=join(process.env.FINHUB_IMPORT_MUTANT_DIR ?? join(root,'scripts/import-history'),'index.ts')) {
  return spawnSync(process.execPath,[script,'--file',path,'--db-url',dbUrl,...(apply?['--apply']:[])],{cwd:root,encoding:'utf8',timeout:30000});
}
let connection:string|undefined, account:string|undefined, payload:string|undefined;
export async function setup() {
  const c=await sql.unsafe('insert into public.bank_connections (institution_name,eb_session_id,consent_valid_until,status) values ($1,$2,$3,$4) returning id',['Invented Bank',crypto.randomUUID(),'2035-01-01T00:00:00Z','active']); connection=c[0]!.id;
  const a=await sql.unsafe('insert into public.accounts (connection_id,eb_account_uid,name,currency) values ($1,$2,$3,$4) returning id',[connection!,crypto.randomUUID(),'Invented account','PLN']); account=a[0]!.id;
  const p=await sql.unsafe('insert into public.raw_payloads (connection_id,endpoint,page_index,payload,http_status) values ($1,$2,$3,$4::jsonb,$5) returning id',[connection!,'/invented',0,'{}',200]); payload=p[0]!.id;
}
export async function transaction(name:string,date:string,amount:number,direction:'DBIT'|'CRDT'='DBIT',merchant:string|null=null,booking=date,category:string|null=null,source:string|null=null) {
  const r=await sql.unsafe('insert into public.transactions (account_id,entry_reference,booking_date,transaction_date_resolved,status,amount_minor,currency,direction,merchant_key,category_id,category_source,raw_payload_id) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) returning id',[account!,name,booking,date,'BOOK',amount,'PLN',direction,merchant,category,source,payload!]);
  return r[0]!.id as string;
}
export async function category(name:string) { const r=await sql.unsafe('insert into public.categories(name) values($1) returning id',[name]); return r[0]!.id as string; }
export async function pair(key:string,categoryId:string,origin:'user'|'import') { await sql.unsafe('insert into public.merchant_categories(merchant_key,category_id,origin) values($1,$2,$3)',[key,categoryId,origin]); }
export async function snapshot() {return {
  transactions:await sql.unsafe('select entry_reference,category_id,category_source from public.transactions order by entry_reference'),
  pairs:await sql.unsafe('select merchant_key,category_id,origin from public.merchant_categories order by merchant_key'),
  categories:await sql.unsafe('select id,name from public.categories order by name'),
};}
export async function cleanup() {
  if(account) await sql.unsafe('delete from public.transactions where account_id=$1',[account]);
  await sql.unsafe('delete from public.merchant_categories');
  await sql.unsafe('delete from public.categories');
  if(payload) await sql.unsafe('delete from public.raw_payloads where id=$1',[payload]);
  if(account) await sql.unsafe('delete from public.accounts where id=$1',[account]);
  if(connection) await sql.unsafe('delete from public.bank_connections where id=$1',[connection]);
  connection=account=payload=undefined;
}
export async function finish() {await sql.end({timeout:5});rmSync(dir,{recursive:true,force:true});}
