/**
 * #212 N3 (Codex review A7-4): `/plan/[rok]` (src/app/(plan)/plan/[rok]/page.tsx, whose layout mounts
 * UsageMount) is a named screen, not `other`; nothing else's bucket changes. "Nothing else" is checked
 * against the catalogue as it was before #212 (ffdb0da^), loaded from git into a throwaway directory.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, it } from "vitest";
import * as current from "../../supabase/functions/_shared/usage/routes.ts";

type Routes = typeof current;
const UUID = "3f2a9c1e-0b7d-4e6a-9f10-2c3d4e5f6a7b"; // invented

/** The suite, against the catalogue as committed (the only call in this file); a mutation run passes a copy. */
export function routesSuite(label: string, { ROUTE_TEMPLATES, routeTemplate }: Routes) {
  it(`${label}N3: /plan/2027 is /plan/[rok], with query, fragment and trailing slash too`, () => {
    expect(ROUTE_TEMPLATES).toContain("/plan/[rok]");
    for (const path of ["/plan/2027", "/plan/2026", "/plan/2027/", "/plan/2027?rok=2028#x"]) expect(routeTemplate(path), path).toBe("/plan/[rok]");
  });

  it(`${label}N3: /plan alone and deeper /plan paths are still other (no screen there)`, () => {
    for (const path of ["/plan", "/plan/", "/plan/2027/edytuj", "/plan//2027"]) expect(routeTemplate(path), path).toBe("other");
  });

  it(`${label}N3: every page.tsx under (app) and (plan) is listed, and nothing else`, () => {
    const out = execFileSync("git", ["ls-files", "src/app/(app)", "src/app/(plan)"], { encoding: "utf8" });
    const pages = out.split("\n").filter((f) => f.endsWith("/page.tsx"))
      .map((f) => f.replace(/^src\/app\/\((app|plan)\)/, "").replace(/\/page\.tsx$/, "") || "/");
    expect([...ROUTE_TEMPLATES].sort()).toEqual(pages.sort());
  });

  it(`${label}N3: no other path changes bucket compared with the catalogue before #212`, async () => {
    const dir = mkdtempSync(join(tmpdir(), "n212-routes-"));
    const file = join(dir, "routes-before.ts");
    writeFileSync(file, execFileSync("git", ["show", "ffdb0da^:supabase/functions/_shared/usage/routes.ts"], { encoding: "utf8" }));
    const before = (await import(/* @vite-ignore */ pathToFileURL(file).href)) as Routes;
    const corpus = new Set<string>(["/", "", "/login", "/brak-dostepu/wyloguj", "//evil.example/x", "https://x.example/plan/2027", "/plan", "/planx/2027", "/Plan/2027"]);
    for (const t of [...ROUTE_TEMPLATES, ...before.ROUTE_TEMPLATES]) {
      const path = t.replace(/\[[^\]]+\]/g, UUID);
      for (const p of [path, `${path}/`, `${path}?q=1`, `${path}/extra`, path.replace(/\/[^/]+$/, "")]) corpus.add(p);
    }
    const changed = [...corpus].filter((p) => before.routeTemplate(p) !== routeTemplate(p)).map((p) => [p, before.routeTemplate(p), routeTemplate(p)]);
    expect(changed.every(([, was, now]) => was === "other" && now === "/plan/[rok]"), JSON.stringify(changed)).toBe(true);
    expect(changed.map(([p]) => p).sort()).toEqual([`/plan/${UUID}`, `/plan/${UUID}/`, `/plan/${UUID}?q=1`].sort());
    expect([...before.ROUTE_TEMPLATES, "/plan/[rok]"].sort()).toEqual([...ROUTE_TEMPLATES].sort());
  });
}

routesSuite("", current);
