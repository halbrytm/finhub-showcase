/**
 * Job 2 comments S7, §6.3 and AC17's paging (#102: moved from tests/e2e/comments.spec.ts). A comment on a
 * row of a closed month saves like any other; the other member, who has no display name, sees it as
 * "Druga osoba"; and a row that only the second page of the list carries (`/transakcje/wiersze`) arrives
 * with its comment. Through the app's own server code under two real member sessions.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  bankRow, connect, dropUsers, realUser, seedBank, snapshotPublic, type Bank, type RealUser,
} from "../support/real-household.ts";
import { decodeCursor } from "../../supabase/functions/_shared/transactions/keyset.ts";

const state = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.client }));
import { performSaveComment } from "../../src/lib/comments/save.ts";
import { loadMonth } from "../../src/lib/transakcje/data.ts";
import { parseListQuery } from "../../src/lib/transakcje/query.ts";
import { buildPage } from "../../src/lib/transakcje/view.ts";

const sql = connect();
let restore: () => Promise<void>;
let author: RealUser, other: RealUser;
let bank: Bank;
beforeAll(async () => {
  restore = await snapshotPublic(sql);
  author = await realUser(sql, { member: true, totp: true });
  other = await realUser(sql, { member: true, totp: true });
  bank = await seedBank(sql, "Invented Comment Bank");
}, 60_000);
afterAll(async () => {
  try { if (restore) await restore(); }
  finally { await dropUsers(sql, [author, other].filter(Boolean).map((u) => u.id)); await sql.end({ timeout: 5 }); }
});

const filtersOf = (month: string) => parseListQuery({ miesiac: month }, new Date("2026-10-13T10:00:00Z")).filters;

describe("comments S7 and §6.3", () => {
  it("a comment on a closed month's row saves; the author reads Ty, the other member with no name reads Druga osoba", async () => {
    const id = await bankRow(sql, bank, "Invented closed comment", { date: "2026-04-12" });
    await sql`insert into public.closed_months (month, closed_by) values ('2026-04-01', ${author.id})`;
    state.client = author.client;
    // #180 S3 re-expression: a new comment is saved over the version "none" (null).
    expect(await performSaveComment({ transactionId: id, body: "Zamknięty miesiąc", expectedUpdatedAt: null })).toMatchObject({
      ok: true, comment: { body: "Zamknięty miesiąc", author: "Ty" },
    });
    expect(await sql`select body, updated_by from public.transaction_comments where transaction_id = ${id}`)
      .toEqual([{ body: "Zamknięty miesiąc", updated_by: author.id }]);
    expect((await loadMonth("2026-04")).comments?.[id]).toMatchObject({ body: "Zamknięty miesiąc", author: "Ty" });
    state.client = other.client;
    expect((await loadMonth("2026-04")).comments?.[id]).toMatchObject({ body: "Zamknięty miesiąc", author: "Druga osoba" });
    // A name, once given, replaces "Druga osoba".
    await sql`insert into public.member_profiles (user_id, display_name) values (${author.id}, 'Invented Author')`;
    expect((await loadMonth("2026-04")).comments?.[id]).toMatchObject({ author: "Invented Author" });
  });
});

describe("comments AC17 paging", () => {
  it("a row only the second page carries arrives through the page route's code with its comment", async () => {
    const target = await bankRow(sql, bank, "Invented page target", { date: "2026-06-17" });
    for (let n = 0; n < 50; n++) await bankRow(sql, bank, `Invented page ${n}`, { date: "2026-06-18" });
    await sql`insert into public.transaction_comments (transaction_id, body, updated_by)
      values (${target}, 'Komentarz z drugiej strony', ${author.id})`;
    state.client = author.client;
    const data = await loadMonth("2026-06");
    const first = buildPage(data, filtersOf("2026-06"), null);
    expect(first.rows).toHaveLength(50);
    expect(first.rows.map((row) => row.id)).not.toContain(target);
    expect(first.next).not.toBeNull();
    const second = buildPage(await loadMonth("2026-06"), filtersOf("2026-06"), decodeCursor(first.next));
    const row = second.rows.find((r) => r.id === target);
    expect(row?.comment).toMatchObject({ body: "Komentarz z drugiej strony", author: "Ty" });
  });
});
