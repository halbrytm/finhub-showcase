/** #143 G1–G4, independent server contracts against invented local aal2 sessions.
 * snapshotPublic restores every public table; dropUsers removes auth fixtures. */
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { bankRow, category, connect, dropUsers, realUser, seedBank, snapshotPublic, type RealUser } from "../support/real-household.ts";
import { CASH_MESSAGES, parseCashName } from "../../supabase/functions/_shared/cash/entry.ts";
import * as outcomes from "../../src/lib/transakcje/outcome.ts";

const state = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.client }));
import { performRenameCash as rename } from "../../src/lib/transakcje/cash-rename.ts";
import { performAddCashWithComment as add } from "../../src/lib/transakcje/cash-comment.ts";
import { performAddCash, performDeleteCash } from "../../src/lib/transakcje/cash.ts";
import { performSaveComment } from "../../src/lib/comments/save.ts";
import * as commentView from "../../src/lib/comments/view.ts";
import { loadDetails } from "../../src/lib/transakcje/details.ts";

// Optional external copies let mutation runs break implementation without touching the repository.
function mutant<T>(path: string | undefined, original: T, modules: Record<string, unknown>, name: string): T {
  if (!path) return original;
  const exports: Record<string, unknown> = {};
  const js = ts.transpileModule(readFileSync(path, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  runInNewContext(js, { exports, console, require: (id: string) => {
    if (!(id in modules)) throw new Error(`Unexpected mutation import ${id}`);
    return modules[id];
  } });
  return exports[name] as T;
}
const performRename = mutant(process.env.FINHUB_RENAME_MUTANT, rename, {
  "@/lib/supabase/server": { createClient: async () => state.client },
  "@shared/cash/entry.ts": { CASH_MESSAGES, parseCashName }, "./outcome": outcomes,
}, "performRenameCash");
const performAdd = mutant(process.env.FINHUB_COMMENT_MUTANT, add, {
  "@/lib/comments/save": { performSaveComment }, "@/lib/comments/view": commentView,
  "./cash": { performAddCash, performDeleteCash }, "./outcome": outcomes,
}, "performAddCashWithComment");

const sql = connect();
let restore: () => Promise<void>;
const users: RealUser[] = [];
let cat: string, bankId: string;
const input = (note: string, comment?: string) => ({ amount: "12,34", direction: "DBIT", date: "2026-01-12", categoryId: cat, note, comment });
async function added(note = `Invented cash ${crypto.randomUUID()}`) {
  state.client = users[0]!.client;
  const result = await performAdd(input(note));
  expect(result.ok).toBe(true);
  if (!result.ok || !result.patch) throw new Error("Invented cash creation failed");
  return result.patch.transactionId;
}
beforeAll(async () => {
  restore = await snapshotPublic(sql);
  for (const options of [{ member: true, totp: true }, { member: true, totp: true }, { member: false, totp: true }, { member: true, totp: false }]) users.push(await realUser(sql, options));
  cat = await category(sql, `Invented rename ${crypto.randomUUID()}`);
  bankId = await bankRow(sql, await seedBank(sql), "Invented bank original", { description: "Invented bank description" });
}, 60_000);
afterAll(async () => {
  try { if (restore) await restore(); }
  finally { await dropUsers(sql, users.map(u => u.id)); await sql.end({ timeout: 5 }); }
});

it("G1/G3: either member can rename only the name; the log records the editing member and current time", async () => {
  const id = await added("Invented original cash");
  const [before] = await sql`select * from public.transactions where id = ${id}`;
  state.client = users[1]!.client;
  const start = Date.now();
  expect(await performRename({ id, name: "Invented renamed cash" })).toEqual({ ok: true });
  const [after] = await sql`select * from public.transactions where id = ${id}`;
  expect(after).toEqual({ ...before, merchant_display: "Invented renamed cash" });
  const logs = await sql`select actor, at, field, old_value, new_value from public.activity_log where entity_id = ${id} and action = 'update'`;
  expect(logs).toHaveLength(1);
  expect(logs[0]).toMatchObject({ actor: users[1]!.id, field: "merchant_display", old_value: "Invented original cash", new_value: "Invented renamed cash" });
  expect(logs[0]!.at.getTime()).toBeGreaterThanOrEqual(start - 1000);
  expect(logs[0]!.at.getTime()).toBeLessThanOrEqual(Date.now() + 1000);
});

it("G1: a forged bank id is refused and both bank name and description stay unchanged", async () => {
  state.client = users[0]!.client;
  expect((await performRename({ id: bankId, name: "Invented tampered" })).ok).toBe(false);
  expect(await sql`select merchant_display, description_raw from public.transactions where id = ${bankId}`)
    .toEqual([{ merchant_display: "Invented bank original", description_raw: "Invented bank description" }]);
});

it.each(["x".repeat(81)])("G4: bypassing the UI with invalid rename %j changes neither row nor log", async name => {
  const id = await added();
  const before = await sql`select * from public.transactions where id = ${id}`;
  const logs = await sql`select * from public.activity_log where entity_id = ${id}`;
  expect((await performRename({ id, name })).ok).toBe(false);
  expect(await sql`select * from public.transactions where id = ${id}`).toEqual(before);
  expect(await sql`select * from public.activity_log where entity_id = ${id}`).toEqual(logs);
});

it.each(["", " \t\r\n", " "])("G4: blank rename %j restores Gotówka as null and logs the member", async name => {
  const id = await added("Invented name to clear");
  const [before] = await sql`select * from public.transactions where id = ${id}`;
  state.client = users[1]!.client;
  expect(await performRename({ id, name })).toEqual({ ok: true });
  expect(await sql`select * from public.transactions where id = ${id}`)
    .toEqual([{ ...before, merchant_display: null }]);
  expect((await loadDetails(id))?.row.title).toBe("Gotówka");
  expect(await sql`select actor, old_value, new_value from public.activity_log where entity_id = ${id} and field = 'merchant_display'`)
    .toEqual([{ actor: users[1]!.id, old_value: "Invented name to clear", new_value: null }]);
});

it("G1 boundary: 80 Unicode characters save; repeated same-name save adds no change log; deleted id refuses", async () => {
  const id = await added();
  const name = "🪙".repeat(80);
  expect(await performRename({ id, name: ` ${name} ` })).toEqual({ ok: true });
  expect(await performRename({ id, name })).toEqual({ ok: true });
  expect(await sql`select merchant_display from public.transactions where id = ${id}`).toEqual([{ merchant_display: name }]);
  expect(await sql`select id from public.activity_log where entity_id = ${id} and action = 'update'`).toHaveLength(1);
  expect((await performRename({ id: crypto.randomUUID(), name: "Invented gone" })).ok).toBe(false);
});

it.each([2, 3])("G1 access control: outsider/aal1 session %i cannot rename another member's cash", async index => {
  const id = await added();
  state.client = users[index]!.client;
  expect((await performRename({ id, name: "Invented forbidden" })).ok).toBe(false);
  const [row] = await sql`select merchant_display from public.transactions where id = ${id}`;
  expect(row!.merchant_display).not.toBe("Invented forbidden");
});

it("G2: the form comment is the details comment, attributed to its member with the save time", async () => {
  state.client = users[0]!.client;
  const start = Date.now();
  const result = await performAdd(input("Invented commented cash", " \tInvented line one\nline two\r\n"));
  expect(result.ok).toBe(true);
  if (!result.ok || !result.patch) throw new Error("No cash result");
  const id = result.patch.transactionId;
  const comments = await sql`select body, updated_by, updated_at from public.transaction_comments where transaction_id = ${id}`;
  expect(comments).toHaveLength(1);
  expect(comments[0]).toMatchObject({ body: "Invented line one\nline two", updated_by: users[0]!.id });
  expect(comments[0]!.updated_at.getTime()).toBeGreaterThanOrEqual(start - 1000);
  expect(comments[0]!.updated_at.getTime()).toBeLessThanOrEqual(Date.now() + 1000);
  const at = comments[0]!.updated_at as Date;
  const day = new Intl.DateTimeFormat("pl-PL", { timeZone: "Europe/Warsaw", day: "numeric", month: "short" }).format(at);
  const clock = new Intl.DateTimeFormat("pl-PL", { timeZone: "Europe/Warsaw", hour: "numeric", minute: "2-digit", hourCycle: "h23" }).format(at);
  const stamp = `${day}, ${clock}`;
  // #180 S3 re-expression: the view now also carries the exact stored version, to the microsecond.
  const seen = (await loadDetails(id))?.row.comment;
  expect(seen).toEqual({ body: comments[0]!.body, author: "Ty", stamp, updatedAt: expect.any(String) });
  // ::text first: postgres.js would serialise a timestamptz parameter through a JS Date (milliseconds).
  const [exact] = await sql`select updated_at = ${seen!.updatedAt}::text::timestamptz as same from public.transaction_comments where transaction_id = ${id}`;
  expect(exact!.same).toBe(true);
  state.client = users[1]!.client;
  expect((await loadDetails(id))?.row.comment).toEqual({ body: comments[0]!.body, author: "Druga osoba", stamp, updatedAt: seen!.updatedAt });
});

it.each([undefined, "", " \t\n"])("G2: optional comment %j leaves a valid cash row without a comment", async comment => {
  state.client = users[0]!.client;
  const result = await performAdd(input("Invented optional comment", comment));
  expect(result.ok).toBe(true);
  if (!result.ok || !result.patch) throw new Error("No cash result");
  expect(await sql`select * from public.transaction_comments where transaction_id = ${result.patch.transactionId}`).toEqual([]);
});

it("G2 failure: a refused comment after insertion leaves no cash row or comment; retry creates exactly one", async () => {
  const client = users[0]!.client;
  const spy = vi.spyOn(client, "rpc").mockReturnValueOnce(Promise.resolve({ data: null, error: { code: "42501" } }) as unknown as ReturnType<typeof client.rpc>);
  const note = `Invented failed comment ${crypto.randomUUID()}`;
  state.client = client;
  try {
    expect((await performAdd(input(note, "Invented comment"))).ok).toBe(false);
    expect(await sql`select id from public.transactions where merchant_display = ${note}`).toEqual([]);
  } finally { spy.mockRestore(); }
  const result = await performAdd(input(note, "Invented retry comment"));
  expect(result.ok).toBe(true);
  expect(await sql`select id from public.transactions where merchant_display = ${note}`).toHaveLength(1);
});

// CZĘŚCI AC66/AC67: the cash form's Komentarz is the whole comment, at 2000.
it("G2 boundary: 2001-character comment refuses before inserting; 2000 Unicode characters persist", async () => {
  state.client = users[0]!.client;
  const note = `Invented long comment ${crypto.randomUUID()}`;
  expect((await performAdd(input(note, "a".repeat(2001)))).ok).toBe(false);
  expect(await sql`select id from public.transactions where merchant_display = ${note}`).toEqual([]);
  const result = await performAdd(input(note, "🪙".repeat(2000)));
  expect(result.ok).toBe(true);
  if (!result.ok || !result.patch) throw new Error("No cash result");
  expect(await sql`select body from public.transaction_comments where transaction_id = ${result.patch.transactionId}`).toEqual([{ body: "🪙".repeat(2000) }]);
});

it("G2 failure adversarial: membership lost mid-save gives no false success and tells the member the comment was not saved", async () => {
  const author = users[0]!;
  const client = author.client;
  const rpc = client.rpc.bind(client);
  const spy = vi.spyOn(client, "rpc").mockImplementationOnce((...args: Parameters<typeof client.rpc>) => {
    // A concurrent out-of-band membership revocation: both the comment and compensating delete
    // must now respect RLS. The API must not pretend this commentless row is a successful save.
    return (async () => {
      await sql`delete from public.household_members where user_id = ${author.id}`;
      return await rpc(...args);
    })() as unknown as ReturnType<typeof client.rpc>;
  });
  const note = `Invented revoked comment ${crypto.randomUUID()}`;
  state.client = client;
  try {
    const result = await performAdd(input(note, "Invented must not disappear"));
    const rows = await sql`select id from public.transactions where merchant_display = ${note}`;
    expect.soft(result.ok, "a comment failure is not a successful form save").toBe(false);
    expect(result).toMatchObject({
      ok: false, savedWithoutComment: true, fields: {},
      error: "Zapisano bez komentarza — dodaj go w szczegółach transakcji",
    });
    expect(rows, "the accepted compensation-failure case retains exactly one cash row").toHaveLength(1);
    if (result.ok || !result.savedWithoutComment) throw new Error("Missing truthful partial-save outcome");
    expect(result.patch.transactionId).toBe(rows[0]!.id);
    expect(await sql`select * from public.transaction_comments where transaction_id = ${rows[0]!.id}`).toEqual([]);
  } finally {
    spy.mockRestore();
    await sql`insert into public.household_members (user_id) values (${author.id}) on conflict do nothing`;
    await sql`delete from public.transactions where merchant_display = ${note}`;
  }
});
