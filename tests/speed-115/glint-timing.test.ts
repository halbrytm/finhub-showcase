// #115 AC2 timing (light tier, /cto): the glint's controller, from the frame's words — nothing for a
// navigation under 100 ms, shown after 100 ms, 150 ms fade-out, a second tap does not restart it.
import { describe, expect, it } from "vitest";
import { createGlintController, type GlintPhase, type GlintTimers } from "@/lib/navigation/loading-glint.ts";

function clock() {
  let now = 0;
  const due: { at: number; fn: () => void; id: number }[] = [];
  let next = 1;
  const timers: GlintTimers = {
    set(fn, ms) { const id = next++; due.push({ at: now + ms, fn, id }); return id; },
    clear(id) { const i = due.findIndex((d) => d.id === id); if (i >= 0) due.splice(i, 1); },
  };
  function advance(ms: number) {
    const end = now + ms;
    for (;;) {
      due.sort((a, b) => a.at - b.at);
      const first = due[0];
      if (!first || first.at > end) break;
      due.shift(); now = first.at; first.fn();
    }
    now = end;
  }
  return { timers, advance };
}

function setup() {
  const c = clock();
  const phases: GlintPhase[] = [];
  const glint = createGlintController((p) => phases.push(p), c.timers);
  return { ...c, phases, glint };
}

describe("#115 loading glint timing", () => {
  it("a navigation answered in under 100 ms never shows it", () => {
    const { glint, advance, phases } = setup();
    glint.setPending(true); advance(99); glint.setPending(false); advance(500);
    expect(phases).not.toContain("shown");
    expect(glint.phase()).toBe("idle");
  });

  it("appears at 100 ms, not before", () => {
    const { glint, advance } = setup();
    glint.setPending(true); advance(99);
    expect(glint.phase()).not.toBe("shown");
    advance(1);
    expect(glint.phase()).toBe("shown");
  });

  it("fades out for 150 ms after the screen is in, then is idle", () => {
    const { glint, advance } = setup();
    glint.setPending(true); advance(300); glint.setPending(false);
    expect(glint.phase()).toBe("leaving");
    advance(149);
    expect(glint.phase()).toBe("leaving");
    advance(1);
    expect(glint.phase()).toBe("idle");
  });

  it("a second tap while shown changes nothing; a tap while fading brings it back without a new delay", () => {
    const { glint, advance, phases } = setup();
    glint.setPending(true); advance(200);
    const before = phases.length;
    glint.setPending(true);
    expect(phases.length).toBe(before);
    glint.setPending(false); advance(50);
    glint.setPending(true);
    expect(glint.phase()).toBe("shown");
    advance(500);
    expect(glint.phase()).toBe("shown"); // not ended by the first fade's timer
  });

  it("a long load keeps it shown however long it takes", () => {
    const { glint, advance } = setup();
    glint.setPending(true); advance(60_000);
    expect(glint.phase()).toBe("shown");
  });
});
