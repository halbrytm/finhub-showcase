/** Job 1 AC3b: the stored-row gate, independently of any UI routing. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql } from "postgres";
import {
  HOUSEHOLD_TABLES, attempt, become, becomeOwner, connect,
  inRolledBackTransaction, seedHousehold,
} from "./support.ts";

let sql: Sql;

beforeAll(async () => { sql = await connect(); });
afterAll(async () => { if (sql) await sql.end({ timeout: 5 }); });

describe("AC3b: the database requires aal2, not just authentication", () => {
  for (const aal of ["aal1", "missing"] as const) {
    it(`refuses every household read and category write with ${aal} assurance`, async () => {
      await inRolledBackTransaction(sql, async tx => {
        const household = await seedHousehold(tx);
        if (aal === "aal1") {
          await become(tx, "authenticated", household.memberId, "aal1");
        } else {
          await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: household.memberId, role: "authenticated" })}, true)`;
          await tx.unsafe("set local role authenticated");
        }
        const predicate = await tx<{ allowed: boolean }[]>`select public.is_household_member() as allowed`;
        expect(predicate[0]?.allowed, `${aal} must not satisfy the membership predicate`).toBe(false);
        for (const table of HOUSEHOLD_TABLES) {
          const read = await attempt(tx, sp => sp`select * from public.${sp(table)}`);
          expect(read.rowCount, `${aal} must not read ${table}`).toBe(0);
        }
        const write = await attempt(tx, sp => sp`
          insert into public.categories (name) values (${`INVENTED_${aal}`}) returning id
        `);
        expect(write.refused, `${aal} must not insert even when they own a membership row`).toBe(true);
        await becomeOwner(tx);
      });
    });
  }

  it("still lets service_role read and insert for the sync", async () => {
    await inRolledBackTransaction(sql, async tx => {
      const household = await seedHousehold(tx);
      await become(tx, "service_role", household.memberId, "aal1");
      const read = await attempt(tx, sp => sp`select id from public.categories where id = ${household.categoryId}`);
      expect(read.rows).toHaveLength(1);
      const write = await attempt(tx, sp => sp`insert into public.categories (name) values ('INVENTED_SERVICE') returning id`);
      expect(write.refused).toBe(false);
      expect(write.rows).toHaveLength(1);
    });
  });

  it("does not let an aal2 non-member through the same predicate", async () => {
    await inRolledBackTransaction(sql, async tx => {
      const household = await seedHousehold(tx);
      await become(tx, "authenticated", household.outsiderId, "aal2");
      const predicate = await tx<{ allowed: boolean }[]>`select public.is_household_member() as allowed`;
      expect(predicate[0]?.allowed).toBe(false);
      const read = await attempt(tx, sp => sp`select id from public.categories where id = ${household.categoryId}`);
      expect(read.rows).toHaveLength(0);
    });
  });
});
