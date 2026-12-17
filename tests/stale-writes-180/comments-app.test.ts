/**
 * #180 S3 (T12), verifier: saving a comment over a version the member did not see is refused (FH013),
 * through the app's own server code under two real aal2 member sessions (PostgREST, GoTrue).
 * The version is what the screen read (`CommentView.updatedAt`, from `loadDetails` / `loadMonth`), so
 * these also prove that the version survives the round trip to the microsecond.
 *
 * Invented data only. snapshotPublic restores every public table; dropUsers removes the auth fixtures.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { bankRow, connect, dropUsers, realUser, seedBank, snapshotPublic, type Bank, type RealUser } from "../support/real-household.ts";

const state = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.client }));
// Mutation runs only: FINHUB_180_READ_COPY points at a broken copy outside the repository.
vi.mock("@/lib/comments/read", async (original) =>
  process.env.FINHUB_180_READ_COPY ? await import(/* @vite-ignore */ process.env.FINHUB_180_READ_COPY) : await original());
import { performSaveComment } from "../../src/lib/comments/save.ts";
import { loadDetails } from "../../src/lib/transakcje/details.ts";
import { loadMonth } from "../../src/lib/transakcje/data.ts";

const CHANGED = "Ktoś zmienił ten komentarz — zamknij i otwórz ponownie";

const sql = connect();
let restore: () => Promise<void>;
let a: RealUser, b: RealUser;
let bank: Bank;
beforeAll(async () => {
  restore = await snapshotPublic(sql);
  a = await realUser(sql, { member: true, totp: true });
  b = await realUser(sql, { member: true, totp: true });
  bank = await seedBank(sql, "Invented 180 Comment Bank");
}, 60_000);
afterAll(async () => {
  try { if (restore) await restore(); }
  finally { await dropUsers(sql, [a, b].filter(Boolean).map((u) => u.id)); await sql.end({ timeout: 5 }); }
});

const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Warsaw" }).format(new Date());
const as = (user: RealUser) => { state.client = user.client; };
/** What the details screen hands the drawer and the comment card. */
async function opened(user: RealUser, id: string) {
  as(user);
  return (await loadDetails(id))?.row.comment ?? null;
}
async function stored(id: string) {
  return sql<{ body: string; updated_by: string; at: string }[]>`
    select body, updated_by, updated_at::text as at from public.transaction_comments where transaction_id = ${id}`;
}
async function row(label: string) {
  return bankRow(sql, bank, `Invented 180 ${label}`, { date: today });
}

describe("S3 versions as the screen reads them", () => {
  it("the version handed to the screen is the stored updated_at to the microsecond (details and list)", async () => {
    const id = await row("precision");
    as(a);
    expect(await performSaveComment({ transactionId: id, body: "Invented first words", expectedUpdatedAt: null })).toMatchObject({ ok: true });
    const seen = await opened(a, id);
    const [db] = await stored(id);
    expect(seen?.updatedAt, `screen ${seen?.updatedAt} vs db ${db?.at}`).toEqual(expect.any(String));
    const [same] = await sql<{ same: boolean; micro: string }[]>`
      select updated_at = ${seen!.updatedAt}::text::timestamptz as same, to_char(updated_at, 'US') as micro
        from public.transaction_comments where transaction_id = ${id}`;
    expect(same!.same, `screen ${seen!.updatedAt} vs db ${db!.at}`).toBe(true);
    // The list reader (Transakcje/Home) gives the same version.
    const month = await loadMonth(today.slice(0, 7));
    expect(month.comments?.[id]?.updatedAt).toBe(seen!.updatedAt);
  });

  it("forced microsecond shapes (…123456, …120000, …000001, whole second) all survive: the seen version saves", async () => {
    for (const micro of ["123456", "120000", "000001", "000000"]) {
      const id = await row(`shape ${micro}`);
      as(a);
      expect((await performSaveComment({ transactionId: id, body: `Invented shape ${micro}`, expectedUpdatedAt: null })).ok).toBe(true);
      // The guard trigger stamps now() on UPDATE, so the exact value is written with triggers off.
      await sql.begin(async (tx) => {
        await tx`set local session_replication_role = replica`;
        // ::text first: postgres.js serialises a timestamptz parameter through a JS Date (milliseconds).
        await tx`update public.transaction_comments set updated_at = ${`2026-03-04 05:06:07.${micro}+00`}::text::timestamptz where transaction_id = ${id}`;
      });
      const [forced] = await sql<{ micro: string }[]>`select to_char(updated_at, 'US') as micro from public.transaction_comments where transaction_id = ${id}`;
      expect(forced!.micro).toBe(micro);
      const seen = await opened(a, id);
      expect(await performSaveComment({ transactionId: id, body: `Invented shape ${micro} edited`, expectedUpdatedAt: seen!.updatedAt }),
        `version string ${seen!.updatedAt}`).toMatchObject({ ok: true, comment: { body: `Invented shape ${micro} edited` } });
    }
  });
});

describe("S3 the refusal", () => {
  it("A opens (v1), B saves (v2), A saves → FH013 in Polish; the stored comment is B's", async () => {
    const id = await row("stale edit");
    as(a);
    await performSaveComment({ transactionId: id, body: "Invented v1", expectedUpdatedAt: null });
    const seenByA = await opened(a, id);
    const seenByB = await opened(b, id);
    expect(seenByA!.updatedAt).toBe(seenByB!.updatedAt);
    as(b);
    expect(await performSaveComment({ transactionId: id, body: "Invented v2 by B", expectedUpdatedAt: seenByB!.updatedAt })).toMatchObject({ ok: true });
    as(a);
    expect(await performSaveComment({ transactionId: id, body: "Invented v3 by A", expectedUpdatedAt: seenByA!.updatedAt }))
      .toEqual({ ok: false, error: CHANGED });
    expect(await stored(id)).toMatchObject([{ body: "Invented v2 by B", updated_by: b.id }]);
  });

  it("A opens a row with no comment (null), B creates one meanwhile, A saves → FH013; B's comment stays", async () => {
    const id = await row("stale new");
    expect(await opened(a, id)).toBeNull();
    as(b);
    expect((await performSaveComment({ transactionId: id, body: "Invented B first", expectedUpdatedAt: null })).ok).toBe(true);
    as(a);
    expect(await performSaveComment({ transactionId: id, body: "Invented A first", expectedUpdatedAt: null })).toEqual({ ok: false, error: CHANGED });
    expect(await stored(id)).toMatchObject([{ body: "Invented B first", updated_by: b.id }]);
  });

  it("an empty save (delete through Zapisz) over an unseen version is refused too; B's comment stays", async () => {
    const id = await row("stale empty");
    as(a);
    await performSaveComment({ transactionId: id, body: "Invented v1", expectedUpdatedAt: null });
    const seenByA = await opened(a, id);
    as(b);
    await performSaveComment({ transactionId: id, body: "Invented v2", expectedUpdatedAt: (await opened(b, id))!.updatedAt });
    as(a);
    expect(await performSaveComment({ transactionId: id, body: "  \n", expectedUpdatedAt: seenByA!.updatedAt })).toEqual({ ok: false, error: CHANGED });
    expect(await stored(id)).toMatchObject([{ body: "Invented v2" }]);
  });

  it("A saves over a comment B deleted meanwhile → FH013, nothing is recreated", async () => {
    const id = await row("stale deleted");
    as(a);
    await performSaveComment({ transactionId: id, body: "Invented v1", expectedUpdatedAt: null });
    const seenByA = await opened(a, id);
    as(b);
    expect((await performSaveComment({ transactionId: id, body: "", expectedUpdatedAt: (await opened(b, id))!.updatedAt })).ok).toBe(true);
    expect(await stored(id)).toEqual([]);
    as(a);
    expect(await performSaveComment({ transactionId: id, body: "Invented A again", expectedUpdatedAt: seenByA!.updatedAt })).toEqual({ ok: false, error: CHANGED });
    expect(await stored(id)).toEqual([]);
  });
});

describe("S3 the seen version saves as today", () => {
  it("create (null) → edit with the returned version → edit again with the next returned version → empty deletes", async () => {
    const id = await row("happy");
    as(a);
    const one = await performSaveComment({ transactionId: id, body: "  Invented one  ", expectedUpdatedAt: null });
    expect(one).toMatchObject({ ok: true, comment: { body: "Invented one", author: "Ty", updatedAt: expect.any(String) } });
    if (!one.ok || !one.comment) throw new Error("no comment");
    // The drawer keeps what the save returned (provider.rememberComment), so its next save uses it.
    const two = await performSaveComment({ transactionId: id, body: "Invented two", expectedUpdatedAt: one.comment.updatedAt });
    expect(two).toMatchObject({ ok: true, comment: { body: "Invented two" } });
    if (!two.ok || !two.comment) throw new Error("no comment");
    expect(two.comment.updatedAt).not.toBe(one.comment.updatedAt);
    // The returned version is the stored one.
    const [same] = await sql<{ same: boolean }[]>`select updated_at = ${two.comment.updatedAt}::text::timestamptz as same from public.transaction_comments where transaction_id = ${id}`;
    expect(same!.same).toBe(true);
    // B, who opened after A's second save, edits fine.
    const seenByB = await opened(b, id);
    as(b);
    expect(await performSaveComment({ transactionId: id, body: "Invented three", expectedUpdatedAt: seenByB!.updatedAt })).toMatchObject({ ok: true });
    as(a);
    expect(await performSaveComment({ transactionId: id, body: "", expectedUpdatedAt: (await opened(a, id))!.updatedAt })).toEqual({ ok: true, comment: null });
    expect(await stored(id)).toEqual([]);
  });

  it("the same instant written in another timezone format is the same version and saves", async () => {
    const id = await row("timezone");
    as(a);
    await performSaveComment({ transactionId: id, body: "Invented tz", expectedUpdatedAt: null });
    const [w] = await sql<{ warsaw: string }[]>`
      select to_char(updated_at at time zone 'Europe/Warsaw', 'YYYY-MM-DD"T"HH24:MI:SS.US')
        || case when (updated_at at time zone 'Europe/Warsaw') - (updated_at at time zone 'UTC') = interval '2 hours'
                then '+02:00' else '+01:00' end as warsaw
        from public.transaction_comments where transaction_id = ${id}`;
    expect(w!.warsaw).toMatch(/\+0[12]:00$/);
    expect(await performSaveComment({ transactionId: id, body: "Invented tz edited", expectedUpdatedAt: w!.warsaw })).toMatchObject({ ok: true });
  });
});

describe("S3 adversarial inputs to the action", () => {
  it("an old client that sends no version, or a malformed one, writes nothing", async () => {
    const id = await row("malformed");
    as(a);
    await performSaveComment({ transactionId: id, body: "Invented kept", expectedUpdatedAt: null });
    const before = await stored(id);
    for (const expectedUpdatedAt of [undefined, "", "not a date", 0, {}]) {
      const input = expectedUpdatedAt === undefined ? { transactionId: id, body: "Invented overwrite" } : { transactionId: id, body: "Invented overwrite", expectedUpdatedAt };
      expect((await performSaveComment(input)).ok, JSON.stringify(expectedUpdatedAt)).toBe(false);
    }
    expect(await stored(id)).toEqual(before);
  });

  it("a version truncated to milliseconds (what a JS Date would keep) is refused, unless the stored one has none", async () => {
    const id = await row("truncated");
    as(a);
    await performSaveComment({ transactionId: id, body: "Invented ms", expectedUpdatedAt: null });
    await sql.begin(async (tx) => {
      await tx`set local session_replication_role = replica`;
      await tx`update public.transaction_comments set updated_at = '2026-03-04 05:06:07.123456+00' where transaction_id = ${id}`;
    });
    const seen = await opened(a, id);
    const truncated = new Date(seen!.updatedAt).toISOString();
    expect(truncated).toBe("2026-03-04T05:06:07.123Z");
    expect(await performSaveComment({ transactionId: id, body: "Invented ms edit", expectedUpdatedAt: truncated })).toEqual({ ok: false, error: CHANGED });
    expect(await stored(id)).toMatchObject([{ body: "Invented ms" }]);
  });
});
