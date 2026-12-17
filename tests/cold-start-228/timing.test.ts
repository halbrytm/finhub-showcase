/**
 * #228 server timing (`src/lib/timing/stages.ts`): it measures only. What the brief demands of it
 * (`.ai/review/cold-start-228-server-timing-impl.md`): the timed call's result and failure pass through unchanged, the
 * timing never throws, and the one log line carries only stage names, ms, `cold`, the instance age and the path —
 * no personal or financial data.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTiming } from "../../src/lib/timing/stages";

afterEach(() => vi.restoreAllMocks());

describe("#228 the timing collector measures and changes nothing", () => {
  it("returns the timed call's own value, and its rejection unchanged", async () => {
    const timing = createTiming();
    const value = { member: true };
    await expect(timing.time("a", async () => value)).resolves.toBe(value);
    const failure = new Error("refused");
    await expect(timing.time("b", async () => { throw failure; })).rejects.toBe(failure);
  });

  it("emits one JSON line with only the allowed fields; the stage list has names and numbers only", async () => {
    const lines: string[] = [];
    vi.spyOn(console, "info").mockImplementation((line: unknown) => { lines.push(String(line)); });
    const timing = createTiming();
    await timing.time("page.loadHome", async () => ({ amount: 12345, name: "Sklep" }));
    await timing.time("member.rpc", async () => { throw new Error("x"); }).catch(() => {});
    timing.emit("home_render_timing", "/");
    expect(lines).toHaveLength(1);
    const line = JSON.parse(lines[0]!);
    expect(Object.keys(line).sort()).toEqual(["cold", "event", "instance_age_ms", "path", "stages", "total_ms"]);
    expect(line.event).toBe("home_render_timing");
    expect(line.path).toBe("/");
    expect(typeof line.cold).toBe("boolean");
    expect(line.stages.map((s: { stage: string }) => s.stage)).toEqual(["page.loadHome", "member.rpc"]);
    for (const stage of line.stages) {
      expect(Object.keys(stage).sort()).toEqual(["at_ms", "ms", "stage"]);
      expect(typeof stage.ms).toBe("number");
    }
    expect(lines[0]).not.toMatch(/12345|Sklep/);
  });

  it("never throws, even when the console does", () => {
    vi.spyOn(console, "info").mockImplementation(() => { throw new Error("console down"); });
    const timing = createTiming();
    expect(() => timing.emit("home_render_timing", "/")).not.toThrow();
  });
});
