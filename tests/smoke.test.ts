import { describe, expect, it } from "vitest";

import { describeRuntime } from "../supabase/functions/_shared/smoke.ts";

describe("shared module", () => {
  it("is importable from Node and formats the instant as ISO-8601", () => {
    const at = new Date("2026-09-18T10:00:00.000Z");

    expect(describeRuntime(at)).toBe(
      "finhub shared module reached at 2026-09-18T10:00:00.000Z",
    );
  });
});
