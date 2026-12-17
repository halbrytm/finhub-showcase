/**
 * Screen names for usage events (#120; `.ai/design/usage-events.md` §0 "Screen names"): `screen` is
 * the route template, never the URL, so a row id in a path never leaves the app.
 *
 * Dependency-free with no I/O (AGENTS.md, "Domain logic goes in supabase/functions/_shared/").
 */

/**
 * Every screen of the signed-in app: each `page.tsx` under `src/app/(app)/` and `src/app/(plan)/`.
 * The auth screens are not measured (§3); the `route.ts` handlers under `(app)` are
 * data endpoints, not screens. A screen added later and missing here is reported as `other` until
 * it is listed — never as its path.
 */
export const ROUTE_TEMPLATES = [
  "/", // src/app/(app)/page.tsx
  "/miesiac", // src/app/(app)/miesiac/page.tsx
  "/miesiac/budzet", // src/app/(app)/miesiac/budzet/page.tsx (budget E1, #132)
  "/miesiac/budzet/pozycja/[id]", // src/app/(app)/miesiac/budzet/pozycja/[id]/page.tsx (budget E2, #133)
  "/miesiac/budzet/pozycja/[id]/edytuj", // src/app/(app)/miesiac/budzet/pozycja/[id]/edytuj/page.tsx (budget E2, #133)
  "/miesiac/budzet/pozycja/nowa", // src/app/(app)/miesiac/budzet/pozycja/nowa/page.tsx (budget E2, #133)
  "/oszczednosci", // src/app/(app)/oszczednosci/page.tsx
  "/oszczednosci/[id]", // src/app/(app)/oszczednosci/[id]/page.tsx
  "/plan/[rok]", // src/app/(plan)/plan/[rok]/page.tsx
  "/transakcje", // src/app/(app)/transakcje/page.tsx
  "/transakcje/[id]", // src/app/(app)/transakcje/[id]/page.tsx
  "/transakcje/[id]/edytuj", // src/app/(app)/transakcje/[id]/edytuj/page.tsx
  "/transakcje/[id]/podziel", // src/app/(app)/transakcje/[id]/podziel/page.tsx
  "/transakcje/[id]/polacz", // src/app/(app)/transakcje/[id]/polacz/page.tsx
  "/transakcje/[id]/przypnij", // src/app/(app)/transakcje/[id]/przypnij/page.tsx (E3, #134)
  "/transakcje/filtry", // src/app/(app)/transakcje/filtry/page.tsx
  "/transakcje/filtry/kategorie", // src/app/(app)/transakcje/filtry/kategorie/page.tsx
  "/wiecej", // src/app/(app)/wiecej/page.tsx
  "/wiecej/aktualizacja-salda", // src/app/(app)/wiecej/aktualizacja-salda/page.tsx
  "/wiecej/aktualizacja-salda/[id]", // src/app/(app)/wiecej/aktualizacja-salda/[id]/page.tsx
  "/wiecej/aktualizacja-salda/nowa", // src/app/(app)/wiecej/aktualizacja-salda/nowa/page.tsx
  "/wiecej/gotowka", // src/app/(app)/wiecej/gotowka/page.tsx
  "/wiecej/kategorie", // src/app/(app)/wiecej/kategorie/page.tsx
  "/wiecej/polaczenia", // src/app/(app)/wiecej/polaczenia/page.tsx
  "/wiecej/powiadomienia", // src/app/(app)/wiecej/powiadomienia/page.tsx (#148)
  "/wiecej/sprzedawcy", // src/app/(app)/wiecej/sprzedawcy/page.tsx
] as const;

/** What any path that is not one of the app's screens is reported as. */
export const OTHER_ROUTE = "other";

export type RouteTemplate = (typeof ROUTE_TEMPLATES)[number] | typeof OTHER_ROUTE;

const ROUTE_SET: ReadonlySet<string> = new Set([...ROUTE_TEMPLATES, OTHER_ROUTE]);

/** Whether `value` is a screen name `routeTemplate` can return. */
export function isRouteTemplate(value: unknown): value is RouteTemplate {
  return typeof value === "string" && ROUTE_SET.has(value);
}

function isDynamic(segment: string): boolean {
  return segment.startsWith("[") && segment.endsWith("]");
}

const SPLIT_TEMPLATES = ROUTE_TEMPLATES.map((template) => ({
  template,
  segments: template === "/" ? [] : template.slice(1).split("/"),
}));

/**
 * The route template of `path`: `/transakcje/3f2a…` → `/transakcje/[id]`. The query and the
 * fragment are dropped, and one trailing slash is ignored. A dynamic segment stands for any one
 * non-empty segment; where a static segment and a dynamic one both match, the static one wins, as
 * in Next's own routing (`/wiecej/aktualizacja-salda/nowa` is not `[id]`). Anything that is not a
 * path of one of the app's screens is `other`.
 */
export function routeTemplate(path: string): RouteTemplate {
  if (typeof path !== "string") return OTHER_ROUTE;
  const end = path.search(/[?#]/);
  let pathname = end === -1 ? path : path.slice(0, end);
  if (!pathname.startsWith("/")) return OTHER_ROUTE;
  if (pathname.length > 1 && pathname.endsWith("/")) pathname = pathname.slice(0, -1);
  const segments = pathname === "/" ? [] : pathname.slice(1).split("/");
  if (segments.some((segment) => segment === "")) return OTHER_ROUTE;

  let best: { template: RouteTemplate; statics: number } | null = null;
  for (const candidate of SPLIT_TEMPLATES) {
    if (candidate.segments.length !== segments.length) continue;
    let statics = 0;
    const matches = candidate.segments.every((segment, index) => {
      if (isDynamic(segment)) return true;
      statics += 1;
      return segment === segments[index];
    });
    if (matches && (best === null || statics > best.statics)) {
      best = { template: candidate.template, statics };
    }
  }
  return best === null ? OTHER_ROUTE : best.template;
}
