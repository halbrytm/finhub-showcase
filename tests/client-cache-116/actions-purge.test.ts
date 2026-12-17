/**
 * #116 (brief `.ai/review/client-cache-116-impl.md`): with `staleTimes.dynamic` above 0 the router keeps other screens,
 * and `refresh()` from `next/cache` redraws only the route that called it (Next docs, `functions/refresh.md` § Client
 * cache behavior). So every server action that writes must purge the whole client cache, through the one helper, or a
 * tab opened right after a write shows the totals from before it. Static: it reads the source, no database.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, test } from "vitest";

const ROOT = join(__dirname, "..", "..");
const SRC = join(ROOT, "src");

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path);
    return /\.tsx?$/.test(name) ? [path] : [];
  });
}

const serverFiles = files(SRC).filter((path) => /^\s*["']use server["']/.test(readFileSync(path, "utf8")));

/** Exported actions that write nothing any screen shows, or that sign in or out (a cookie change purges by itself). */
const NO_PURGE: Record<string, string> = {
  "src/app/(app)/transakcje/actions.ts#readComment": "read only",
  "src/app/(app)/wiecej/powiadomienia/actions.ts#hasSubscription": "read only",
  "src/app/(app)/wiecej/powiadomienia/actions.ts#saveSubscription": "this device's push row; no screen lists devices",
  "src/app/(app)/wiecej/powiadomienia/actions.ts#deleteSubscription": "this device's push row; no screen lists devices",
  "src/app/(auth)/actions.ts#signIn": "auth: redirect + cookies",
  "src/app/(auth)/actions.ts#verifyCode": "auth: redirect + cookies",
  "src/app/(auth)/actions.ts#startEnrolment": "auth",
  "src/app/(auth)/actions.ts#verifyEnrolment": "auth: redirect + cookies",
  "src/app/(auth)/actions.ts#signOut": "auth: redirect + cookies",
};

/** Each exported action's body, up to the next top-level export. Local helpers above it are followed by name. */
function actions(source: string): { name: string; body: string }[] {
  const starts = [...source.matchAll(/^export async function (\w+)\s*\(/gm)];
  return starts.map((match, i) => ({
    name: match[1]!,
    body: source.slice(match.index!, i + 1 < starts.length ? starts[i + 1]!.index : source.length),
  }));
}

/** Names of the file's own non-exported functions that purge (e.g. `after`, `revalidateBudget`). */
function purgingHelpers(source: string): string[] {
  return [...source.matchAll(/^(?:async )?function (\w+)\s*\([^)]*\)[^{]*\{([\s\S]*?)^\}/gm)]
    .filter((match) => /purgeClientCache\(\)/.test(match[2]!))
    .map((match) => match[1]!);
}

describe("#116: every writing server action purges the whole client cache", () => {
  test("there are server-action files to check", () => {
    expect(serverFiles.length).toBeGreaterThanOrEqual(15);
  });

  for (const path of serverFiles) {
    const rel = relative(ROOT, path);
    const source = readFileSync(path, "utf8");

    test(`${rel}: no bare refresh() or revalidatePath(); only purgeClientCache()`, () => {
      expect(source, "refresh() redraws only the calling route").not.toMatch(/(?<![.\w])refresh\(\)/);
      expect(source, "revalidatePath belongs in the helper").not.toMatch(/revalidatePath\(/);
    });

    const helpers = purgingHelpers(source);
    for (const { name, body } of actions(source)) {
      const key = `${rel}#${name}`;
      if (key in NO_PURGE) continue;
      test(`${key} purges`, () => {
        const calls = body.includes("purgeClientCache()") || helpers.some((helper) => new RegExp(`\\b${helper}\\(`).test(body));
        expect(calls, `${key} writes and must call purgeClientCache() (or list it in NO_PURGE with a reason)`).toBe(true);
      });
    }
  }

  test("every NO_PURGE entry still names an exported action", () => {
    const present = new Set(serverFiles.flatMap((path) => actions(readFileSync(path, "utf8")).map(({ name }) => `${relative(ROOT, path)}#${name}`)));
    for (const key of Object.keys(NO_PURGE)) expect(present.has(key), key).toBe(true);
  });

  test("the helper purges the whole cache and redraws the caller", () => {
    const helper = readFileSync(join(SRC, "lib", "cache", "purge.ts"), "utf8");
    expect(helper).toMatch(/revalidatePath\(\s*["']\/["']\s*,\s*["']layout["']\s*\)/);
    expect(helper).toMatch(/(?<![.\w])refresh\(\)/);
  });

  test("next.config keeps a seen dynamic screen for 300 s", () => {
    const config = readFileSync(join(ROOT, "next.config.ts"), "utf8");
    expect(config).toMatch(/staleTimes\s*:\s*\{\s*dynamic\s*:\s*300\b/);
    expect(config).toMatch(/serverActions\s*:\s*\{\s*bodySizeLimit\s*:\s*["']2mb["']/);
  });
});
