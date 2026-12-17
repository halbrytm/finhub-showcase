/**
 * Step 1.1 — AC5, written from the criterion's own words.
 *
 *   AC5. The system shall grant no DELETE or UPDATE privilege on the
 *        raw-payload table to any application role.
 *
 * The application roles are `anon`, `authenticated` and `service_role`. This
 * is a privilege claim, not a policy claim: `service_role` bypasses RLS but
 * not table privileges, so the sync can run elevated and still be unable to
 * rewrite a stored payload.
 *
 * Everything runs in a transaction that is rolled back; fixtures are invented.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql } from "postgres";

import {
  APP_ROLES,
  attempt,
  become,
  becomeOwner,
  connect,
  createUser,
  inRolledBackTransaction,
  insertConnection,
  insertRawPayload,
  provision,
} from "./support.ts";

let sql: Sql;

beforeAll(async () => {
  sql = await connect();
}, 30_000);

afterAll(async () => {
  if (sql) await sql.end({ timeout: 5 });
});

describe("AC5 — no application role may update or delete a raw payload", () => {
  it("holds no UPDATE or DELETE privilege for anon, authenticated or service_role", async () => {
    const granted = await sql<{ grantee: string; privilege_type: string }[]>`
      select grantee, privilege_type
      from information_schema.role_table_grants
      where table_schema = 'public'
        and table_name = 'raw_payloads'
        and grantee in ('anon', 'authenticated', 'service_role')
        and privilege_type in ('UPDATE', 'DELETE', 'TRUNCATE')
      order by grantee, privilege_type
    `;

    expect(granted.map((g) => `${g.grantee}:${g.privilege_type}`)).toEqual([]);
  });

  it("answers no to every UPDATE, DELETE and TRUNCATE privilege check, column-level included", async () => {
    for (const role of APP_ROLES) {
      const [answer] = await sql<
        { update_any: boolean; delete_any: boolean; truncate_any: boolean; update_column: boolean }[]
      >`
        select
          has_table_privilege(${role}, 'public.raw_payloads', 'UPDATE') as update_any,
          has_table_privilege(${role}, 'public.raw_payloads', 'DELETE') as delete_any,
          has_table_privilege(${role}, 'public.raw_payloads', 'TRUNCATE') as truncate_any,
          has_any_column_privilege(${role}, 'public.raw_payloads', 'UPDATE') as update_column
      `;

      expect({ role, ...answer }).toEqual({
        role,
        update_any: false,
        delete_any: false,
        truncate_any: false,
        update_column: false,
      });
    }
  });

  it("refuses service_role an update and a delete of a payload it inserted itself", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      await become(tx, "service_role", null);

      const connectionId = await insertConnection(tx);
      const payloadId = await insertRawPayload(tx, connectionId);

      const update = await attempt(
        tx,
        (sp) => sp`update public.raw_payloads set endpoint = '/podmienione' where id = ${payloadId}`,
      );
      expect(update.refused, "service_role must not be able to rewrite a stored payload").toBe(true);
      expect(update.code).toBe("42501");

      const remove = await attempt(
        tx,
        (sp) => sp`delete from public.raw_payloads where id = ${payloadId}`,
      );
      expect(remove.refused, "service_role must not be able to delete a stored payload").toBe(true);
      expect(remove.code).toBe("42501");

      const truncate = await attempt(tx, (sp) => sp`truncate table public.raw_payloads`);
      expect(truncate.refused, "service_role must not be able to truncate the payload table").toBe(
        true,
      );

      // The payload is still there, unchanged.
      const after = await tx<{ endpoint: string }[]>`
        select endpoint from public.raw_payloads where id = ${payloadId}
      `;
      expect(after.map((r) => r.endpoint)).toEqual(["/accounts/wymyslone/transactions"]);
    });
  });

  it("refuses a provisioned household user an update and a delete of a payload", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const userId = await createUser(tx, "provisioned");
      await provision(tx, userId);
      const connectionId = await insertConnection(tx);
      const payloadId = await insertRawPayload(tx, connectionId);

      await become(tx, "authenticated", userId);

      const read = await attempt(
        tx,
        (sp) => sp`select id from public.raw_payloads where id = ${payloadId}`,
      );
      expect(read.refused, "a provisioned user must be able to read payloads").toBe(false);
      expect(read.rowCount).toBe(1);

      const update = await attempt(
        tx,
        (sp) => sp`update public.raw_payloads set endpoint = '/podmienione' where id = ${payloadId}`,
      );
      expect(update.refused, "a provisioned user must not be able to rewrite a payload").toBe(true);
      expect(update.code).toBe("42501");

      const remove = await attempt(
        tx,
        (sp) => sp`delete from public.raw_payloads where id = ${payloadId}`,
      );
      expect(remove.refused, "a provisioned user must not be able to delete a payload").toBe(true);
      expect(remove.code).toBe("42501");

      const truncate = await attempt(tx, (sp) => sp`truncate table public.raw_payloads`);
      expect(truncate.refused, "a provisioned user must not be able to truncate payloads").toBe(true);
    });
  });

  it("refuses anon every statement against the payload table", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const connectionId = await insertConnection(tx);
      const payloadId = await insertRawPayload(tx, connectionId);

      await become(tx, "anon", null);

      const read = await attempt(tx, (sp) => sp`select id from public.raw_payloads`);
      expect(read.refused, "anon must not be able to read payloads").toBe(true);
      expect(read.code).toBe("42501");

      const write = await attempt(
        tx,
        (sp) => sp`
          insert into public.raw_payloads
            (connection_id, endpoint, page_index, payload, http_status)
          values (${connectionId}, '/anon', 0, '{}'::jsonb, 403)
        `,
      );
      expect(write.refused, "anon must not be able to write payloads").toBe(true);

      const update = await attempt(
        tx,
        (sp) => sp`update public.raw_payloads set endpoint = '/anon' where id = ${payloadId}`,
      );
      expect(update.refused, "anon must not be able to rewrite payloads").toBe(true);

      const remove = await attempt(tx, (sp) => sp`delete from public.raw_payloads`);
      expect(remove.refused, "anon must not be able to delete payloads").toBe(true);
    });
  });

  it("gives no application role a second path to a payload through the parent connection", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const userId = await createUser(tx, "provisioned");
      await provision(tx, userId);
      const connectionId = await insertConnection(tx);
      const payloadId = await insertRawPayload(tx, connectionId);

      for (const role of ["authenticated", "service_role"] as const) {
        await become(tx, role, role === "authenticated" ? userId : null);

        const cascade = await attempt(
          tx,
          (sp) => sp`delete from public.bank_connections where id = ${connectionId}`,
        );
        expect(
          cascade.refused,
          `${role} must not be able to remove a payload by deleting its connection`,
        ).toBe(true);
        expect(cascade.code, "the foreign key must hold the payload in place").toBe("23503");

        await becomeOwner(tx);
        const survivors = await tx<{ id: string }[]>`
          select id from public.raw_payloads where id = ${payloadId}
        `;
        expect(survivors.length, "the payload must survive").toBe(1);
      }
    });
  });

  it("lets no application role weaken the table itself", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const userId = await createUser(tx, "provisioned");
      await provision(tx, userId);

      for (const role of APP_ROLES) {
        await become(tx, role, role === "authenticated" ? userId : null);

        const disableRls = await attempt(
          tx,
          (sp) => sp`alter table public.raw_payloads disable row level security`,
        );
        expect(disableRls.refused, `${role} must not be able to disable RLS`).toBe(true);

        // Postgres answers a grant from a role that holds no grant option
        // with a warning rather than an error, so the assertion is on the
        // privilege afterwards, which is what AC5 is about.
        await attempt(
          tx,
          (sp) => sp`grant update, delete on table public.raw_payloads to ${sp(role)}`,
        );
        const afterGrant = await attempt(
          tx,
          (sp) => sp`
            select
              has_table_privilege(${role}, 'public.raw_payloads', 'UPDATE') as update_any,
              has_table_privilege(${role}, 'public.raw_payloads', 'DELETE') as delete_any
          `,
        );
        expect(
          { update_any: afterGrant.rows[0]?.["update_any"], delete_any: afterGrant.rows[0]?.["delete_any"] },
          `${role} must not be able to grant itself write access`,
        ).toEqual({ update_any: false, delete_any: false });

        const drop = await attempt(tx, (sp) => sp`drop table public.raw_payloads`);
        expect(drop.refused, `${role} must not be able to drop the payload table`).toBe(true);

        await becomeOwner(tx);
      }
    });
  });
});
