/** Driver upgrade contract: raw database values retain their 3.4.9 representations. */
import { expect, it } from "vitest";
import postgres from "postgres";
import { DB_URL } from "../rls/support.ts";

it("preserves bigint and numeric precision and the timestamptz instant", async () => {
  const sql = postgres(DB_URL, { max: 1 });
  try {
    const [row] = await sql`
      select 9007199254740993::bigint as amount_minor,
             12345678901234567890.123456789::numeric as exact_numeric,
             '2026-01-15T12:34:56.789+01:00'::timestamptz as recorded_at
    `;
    expect(typeof row!.amount_minor).toBe("string");
    expect(row!.amount_minor).toBe("9007199254740993");
    expect(typeof row!.exact_numeric).toBe("string");
    expect(row!.exact_numeric).toBe("12345678901234567890.123456789");
    expect(row!.recorded_at).toBeInstanceOf(Date);
    expect((row!.recorded_at as Date).toISOString()).toBe("2026-01-15T11:34:56.789Z");
  } finally {
    await sql.end({ timeout: 5 });
  }
});
