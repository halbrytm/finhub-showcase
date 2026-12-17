import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { bankRow, category, connect, dropUsers, realUser, seedBank, snapshotPublic, type RealUser } from "../support/real-household.ts";
import { warsawDate } from "../../supabase/functions/_shared/calendar.ts";
import { NO_FILTERS } from "../../supabase/functions/_shared/transactions/filter.ts";
import { runOwnTransferPairing } from "../../supabase/functions/_shared/pairs/run.ts";

const state = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.client }));
import { loadMonth } from "../../src/lib/transakcje/data.ts";
import { buildDayNets, buildSummary } from "../../src/lib/transakcje/view.ts";
import { loadMiesiac } from "../../src/lib/miesiac/data.ts";
import { loadDetails } from "../../src/lib/transakcje/details.ts";
import { loadPicker } from "../../src/lib/pairs/picker.ts";
// CZĘŚCI 3.4 (migration 20261109200600) revoked save_split and the member's split_save_requests insert: a member splits
// through save_czesci (tests/czesci-ui/split-seed.ts); the split here is a fixture, not the subject.
import { saveSplitAsMember } from "../czesci-ui/split-seed.ts";

// #145 round 2 through real loaders and a real aal2 member session on the local stack. The W6/W7
// cases each carry a control (the category counting) that DOES pair / IS a gap, so the round-1
// tests' zeroes are shown to be caused by the flag. The public tables are snapshotted and restored
// around every test; the invented user is dropped at the end. All values are invented.

const sql = connect();
let restore: () => Promise<void>;
let member: RealUser;
const today = warsawDate(new Date());
const month = today.slice(0, 7);
const year = Number(today.slice(0, 4));
beforeAll(async () => {
  restore = await snapshotPublic(sql);
  member = await realUser(sql, { member: true, totp: true });
  state.client = member.client;
}, 60000);
beforeEach(async () => { await restore(); });
afterAll(async () => {
  try { if (restore) await restore(); }
  finally { if (member) await dropUsers(sql, [member.id]); await sql.end({ timeout: 5 }); }
});

async function pairFixture(counts: boolean, date = today) {
  const withdrawal = await category(sql, "Wypłata gotówki");
  const food = await category(sql, "Invented food");
  await sql`update public.categories set counts_in_totals=${counts} where id=${withdrawal}`;
  const bank = await seedBank(sql);
  const otherBank = await seedBank(sql, "Invented other bank");
  await sql`update public.accounts set own_number='PL11111111111111111111111111' where id=${bank.accountId}`;
  await sql`update public.accounts set own_number='PL22222222222222222222222222' where id=${otherBank.accountId}`;
  const atm = await bankRow(sql, bank, "Invented ATM", { date, categoryId: withdrawal, amount: 70000 });
  await sql`update public.transactions set counterparty_number='PL22222222222222222222222222' where id=${atm}`;
  await sql`update public.pairing_settings set enabled=true, window_days=4`;
  return { withdrawal, food, bank, otherBank, atm };
}

describe("#145 round 2 through real loaders", () => {
  it.each([true, false])("W6: automatic pairing with counts_in_totals=%s forms one pair only when true", async (counts) => {
    const f = await pairFixture(counts);
    await bankRow(sql, f.otherBank, "Invented matched credit", { date: today, amount: 70000, direction: "CRDT", categoryId: f.food });
    expect(await runOwnTransferPairing(member.client)).toMatchObject({ ran: true, formed: counts ? 1 : 0 });
  });

  it.each([true, false])("W6: the details screen and the picker offer „Połącz” only when the category counts (counts=%s)", async (counts) => {
    const f = await pairFixture(counts);
    await bankRow(sql, f.otherBank, "Invented matched credit", { date: today, amount: 70000, direction: "CRDT", categoryId: f.food });
    const details = await loadDetails(f.atm);
    expect(details?.pair.kind).toBe(counts ? "offer" : "none");
    const picker = await loadPicker(f.atm);
    if (counts) expect(picker?.candidates).toHaveLength(1);
    else expect(picker).toBeNull();
  });

  it.each([true, false])("W7: Miesiąc's gap count with counts_in_totals=%s", async (counts) => {
    const historical = `${year}-06`;
    if (`${historical}-30` >= today) return; // the window must be covered and in the past
    const f = await pairFixture(counts, `${historical}-15`);
    await sql`update public.bank_connections set last_successful_sync_at=${historical + "-30T12:00:00Z"} where id=${f.otherBank.connectionId}`;
    await bankRow(sql, f.otherBank, "Invented coverage start", { date: `${historical}-01`, amount: 1, categoryId: f.food });
    expect((await loadMiesiac(historical)).gapCount).toBe(counts ? 1 : 0);
    expect((await loadMonth(historical, { gapsOnly: true })).rows.map((r) => r.id)).toEqual(counts ? [f.atm] : []);
  });

  it.each(["extra", "remainder"] as const)("W1: a saved split with a withdrawal %s, under a two-category filter, counts the food part only", async (placement) => {
    const withdrawal = await category(sql, "Wypłata gotówki");
    const food = await category(sql, "Invented food");
    await sql`update public.categories set counts_in_totals=false where id=${withdrawal}`;
    const bank = await seedBank(sql);
    const remainder = placement === "extra" ? food : withdrawal;
    const extra = placement === "extra" ? withdrawal : food;
    const split = await bankRow(sql, bank, "Invented split", { date: today, categoryId: remainder, amount: 10000 });
    await sql.begin(async (tx) => {
      await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: member.id, role: "authenticated", aal: "aal2" })}, true)`;
      await tx`set local role authenticated`;
      await saveSplitAsMember(tx, split, remainder, [{ categoryId: extra, amountMinor: 2000 }]);
    });
    const loaded = await loadMonth(month);
    const counted = placement === "extra" ? "−80,00 zł" : "−20,00 zł";
    expect(buildSummary(loaded, NO_FILTERS).expenses).toBe(counted);
    const both = { ...NO_FILTERS, categories: [food, withdrawal] };
    expect.soft(buildSummary(loaded, both).expenses).toBe(counted);
    expect.soft(buildDayNets(loaded, both)[today]).toEqual({ text: counted, outside: false });
  });
});
