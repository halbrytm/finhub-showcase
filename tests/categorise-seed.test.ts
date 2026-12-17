/** AC65 verifier: invented committed fixture for the separate CLI process; explicit cleanup. */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Sql } from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connect, DB_URL } from "./rls/support.ts";

const exec = promisify(execFile);
const script = new URL("../scripts/seed-mixed-merchants/index.ts", import.meta.url).pathname;
let db: Sql;
let connectionId: string | undefined;
const categoryIds: string[] = [];
const keys = ["INVENTED MIXED A", "INVENTED MIXED HUMAN", "INVENTED CARD ONLY", "INVENTED SINGLE"];

beforeAll(async () => { db = await connect(); });
afterAll(async () => {
  if (!db) return;
  if (connectionId) {
    await db`delete from public.transactions where account_id in
      (select id from public.accounts where connection_id = ${connectionId})`;
    await db`delete from public.raw_payloads where connection_id = ${connectionId}`;
    await db`delete from public.accounts where connection_id = ${connectionId}`;
    await db`delete from public.bank_connections where id = ${connectionId}`;
  }
  for (const key of keys) {
    await db`delete from public.merchant_categories where merchant_key = ${key}`;
    await db`delete from public.merchant_settings where merchant_key = ${key}`;
  }
  for (const id of categoryIds) await db`delete from public.categories where id = ${id}`;
  await db.end({ timeout: 5 });
});

async function command(...args: string[]) {
  return exec(process.execPath, [script, ...args], { encoding: "utf8", timeout: 30_000, env: { ...process.env, FINHUB_SEED_MIXED_MERCHANTS_DB_URL: DB_URL } });
}

describe("AC65 — the one-off seed", () => {
  it("requires an explicit DB URL", async () => {
    await expect(exec(process.execPath, [script, "--apply"], { encoding: "utf8", timeout: 30_000, env: { ...process.env, FINHUB_SEED_MIXED_MERCHANTS_DB_URL: "" } })).rejects.toMatchObject({ code: 1 });
  });

  it("dry-runs, applies the latest transfer titles, preserves human rows, and is idempotent", async () => {
    const suffix = crypto.randomUUID();
    const [connection] = await db<{id:string}[]>`insert into public.bank_connections
      (institution_name,eb_session_id,consent_valid_until,status)
      values ('Lazur',${suffix},'2030-01-01','active') returning id`;
    connectionId = connection!.id;
    const [account] = await db<{id:string}[]>`insert into public.accounts
      (connection_id,eb_account_uid,name,currency) values (${connectionId},${suffix},'Invented account','PLN') returning id`;
    const [raw] = await db<{id:string}[]>`insert into public.raw_payloads
      (connection_id,endpoint,page_index,payload,http_status) values
      (${connectionId},'/invented/transactions',0,${db.json({transactions:[]})},200) returning id`;
    const [a] = await db<{id:string}[]>`insert into public.categories (name) values (${`Invented category A ${suffix}`}) returning id`;
    const [b] = await db<{id:string}[]>`insert into public.categories (name) values (${`Invented category B ${suffix}`}) returning id`;
    categoryIds.push(a!.id, b!.id);
    async function transaction(key: string, ref: string, source: "counterparty"|"description"|null,
      title: string, category: string|null, date: string) {
      await db`insert into public.transactions
        (account_id,entry_reference,booking_date,transaction_date_resolved,status,amount_minor,currency,
         direction,description_raw,merchant_display,merchant_key,merchant_source,category_id,raw_payload_id)
        values (${account!.id},${ref},${date},${date},'BOOK',1234,'PLN','DBIT',${title},
          ${key},${key},${source},${category},${raw!.id})`;
    }
    await transaction(keys[0]!, "mixed-old", "counterparty", "Invented rent 001", a!.id, "2026-01-01");
    await transaction(keys[0]!, "mixed-new", "counterparty", "invented rent 002", b!.id, "2026-02-01");
    await transaction(keys[0]!, "mixed-other", "counterparty", "Invented utility 55", a!.id, "2026-03-01");
    await transaction(keys[0]!, "mixed-card", "description", "Invented card 77", b!.id, "2026-04-01");
    await transaction(keys[0]!, "mixed-uncategorised", "counterparty", "Invented unknown 99", null, "2026-05-01");
    await transaction(keys[1]!, "human-a", "counterparty", "Invented human 1", a!.id, "2026-01-01");
    await transaction(keys[1]!, "human-b", "counterparty", "Invented human 2", b!.id, "2026-02-01");
    await transaction(keys[2]!, "card-a", "description", "Invented card A", a!.id, "2026-01-01");
    await transaction(keys[2]!, "card-b", "description", "Invented card B", b!.id, "2026-02-01");
    await transaction(keys[3]!, "single", "counterparty", "Invented single", a!.id, "2026-01-01");

    await db`insert into public.merchant_settings (merchant_key,is_mixed,mixed_source,always_ask)
      values (${keys[1]!},false,null,true)`;
    await db`insert into public.merchant_categories (merchant_key,category_id,origin)
      values (${keys[0]!},${a!.id},'import')`;
    await db`insert into public.merchant_categories (merchant_key,title_key,category_id,origin)
      values (${keys[1]!},'INVENTED HUMAN #',${a!.id},'user')`;

    const dry = await command();
    expect(dry.stdout).toMatch(/Tryb: próba/);
    expect((await db`select merchant_key from public.merchant_settings where merchant_key = ${keys[0]!}`).length).toBe(0);
    expect((await db`select title_key from public.merchant_categories where merchant_key = ${keys[0]!} and title_key is not null`).length).toBe(0);
    // Force the second table's write to fail after the settings writes. The
    // one-transaction promise means no setting or title pair may survive.
    await db.unsafe(`create function public.finhub_verifier_reject_title() returns trigger
      language plpgsql as $$ begin
        if new.title_key = 'INVENTED UTILITY #' then raise exception 'invented rejection'; end if;
        return new;
      end $$`);
    await db.unsafe(`create trigger finhub_verifier_reject_title before insert on public.merchant_categories
      for each row execute function public.finhub_verifier_reject_title()`);
    try {
      await expect(exec(process.execPath, [script, "--apply"], { encoding: "utf8", timeout: 30_000, env: { ...process.env, FINHUB_SEED_MIXED_MERCHANTS_DB_URL: "" } })).rejects.toMatchObject({ code: 1 });
      expect((await db`select merchant_key from public.merchant_settings where merchant_key in (${keys[0]!},${keys[2]!})`).length).toBe(0);
      expect((await db`select title_key from public.merchant_categories where merchant_key = ${keys[0]!} and title_key is not null`).length).toBe(0);
    } finally {
      await db.unsafe("drop trigger finhub_verifier_reject_title on public.merchant_categories");
      await db.unsafe("drop function public.finhub_verifier_reject_title()");
    }
    const applied = await command("--apply");
    expect(applied.stdout).toMatch(/Tryb: zapis/);
    for (const output of [dry.stdout, dry.stderr, applied.stdout, applied.stderr]) {
      for (const forbidden of [...keys, "INVENTED RENT", "INVENTED UTILITY", "INVENTED HUMAN",
        "mixed-old", "mixed-new", "mixed-other", "mixed-card", "mixed-uncategorised",
        "human-a", "human-b", "card-a", "card-b", "single",
        connectionId, account!.id, raw!.id, a!.id, b!.id, "1234"])
        expect(output).not.toContain(forbidden);
    }
    const settings = await db<{merchant_key:string;is_mixed:boolean;mixed_source:string|null;always_ask:boolean}[]>`
      select merchant_key,is_mixed,mixed_source,always_ask from public.merchant_settings
      where merchant_key in (${keys[0]!},${keys[1]!},${keys[2]!},${keys[3]!}) order by merchant_key`;
    expect(settings).toEqual([
      { merchant_key: keys[2], is_mixed: true, mixed_source: "import", always_ask: false },
      { merchant_key: keys[0], is_mixed: true, mixed_source: "import", always_ask: false },
      { merchant_key: keys[1], is_mixed: false, mixed_source: null, always_ask: true },
    ]);
    const pairs = await db<{merchant_key:string;title_key:string|null;category_id:string;origin:string}[]>`
      select merchant_key,title_key,category_id,origin from public.merchant_categories
      where merchant_key in (${keys[0]!},${keys[1]!},${keys[2]!},${keys[3]!})
      order by merchant_key,title_key nulls first`;
    expect(pairs).toEqual([
      { merchant_key: keys[0], title_key: null, category_id: a!.id, origin: "import" },
      { merchant_key: keys[0], title_key: "INVENTED RENT #", category_id: b!.id, origin: "import" },
      { merchant_key: keys[0], title_key: "INVENTED UTILITY #", category_id: a!.id, origin: "import" },
      { merchant_key: keys[1], title_key: "INVENTED HUMAN #", category_id: a!.id, origin: "user" },
    ]);
    const second = await command("--apply");
    expect(second.stdout).toMatch(/Sprzedawcy oznaczeni jako mieszani: 0/);
    expect(second.stdout).toMatch(/Pary tytułowe wstawione: 0/);
    expect(second.stdout).toMatch(/Pary tytułowe zaktualizowane: 0/);
    for (const output of [second.stdout, second.stderr]) {
      for (const forbidden of [...keys, "mixed-old", "mixed-new", "mixed-other",
        "mixed-card", "mixed-uncategorised", "human-a", "human-b", "card-a", "card-b",
        connectionId, account!.id, raw!.id, a!.id, b!.id, "1234"])
        expect(output).not.toContain(forbidden);
    }
    // AC65 permits only counts, target host:port and whether the command wrote.
    // In particular the target line must not carry the DB URL's user or password.
    const target = new URL(DB_URL);
    const targetLine = `Baza docelowa: ${target.hostname}:${target.port}`;
    for (const [output, expectedMode] of [
      [dry.stdout, "Tryb: próba — nic nie zapisano."],
      [applied.stdout, "Tryb: zapis — zmiany zapisane."],
      [second.stdout, "Tryb: zapis — zmiany zapisane."],
    ] as const) {
      const lines = output.trim().split("\n");
      expect(lines.filter(line => line.startsWith("Baza docelowa:"))).toEqual([targetLine]);
      expect(lines.filter(line => line.startsWith("Tryb:"))).toEqual([expectedMode]);
      expect(lines.filter(line => line !== targetLine && line !== expectedMode &&
        !/^[^\d:]+: \d+$/.test(line))).toEqual([]);
      expect(output).not.toContain(target.username);
      expect(output).not.toContain(target.password);
    }
  }, 60_000);
});
