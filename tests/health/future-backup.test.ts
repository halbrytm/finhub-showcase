/**
 * Job 3 §4.3/§4.4: a backup recorded "in the future" (clock skew between the machine that ran it and the
 * server) reads as today on Więcej and Połączenia, green, and never throws (a throw there took both screens
 * down, /cto 2026-10-03). #102: moved from the e2e banners spec. Expected words are the spec's.
 */
import { describe, expect, it } from "vitest";
import { backupAgeText, backupCard, backupLine } from "../../supabase/functions/_shared/health/labels.ts";

const now = new Date("2026-10-13T10:00:00Z");
const warsawDayMonth = (at: Date) => {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Warsaw", month: "2-digit", day: "2-digit" }).formatToParts(at);
  return `${parts.find((p) => p.type === "day")!.value}.${parts.find((p) => p.type === "month")!.value}`;
};

describe("a backup dated after the server's now", () => {
  for (const [label, at] of [
    ["one minute ahead", new Date(now.getTime() + 60_000)],
    ["one Warsaw day ahead", new Date("2026-10-14T12:00:00Z")],
    ["just after Warsaw midnight, while the server is still on the day before", new Date("2026-10-13T22:30:00Z")],
  ] as const) {
    it(`${label}: "dziś" on Więcej and on the Połączenia card, which stays green`, () => {
      expect(() => backupLine(at, now)).not.toThrow();
      expect(backupAgeText(at, now)).toBe("dziś");
      expect(backupLine(at, now)).toBe("Kopia zapasowa — ostatnia dziś");
      expect(backupCard(at, now)).toEqual({ tone: "green", text: `Ostatnia kopia ${warsawDayMonth(at)} · dziś` });
    });
  }
});
