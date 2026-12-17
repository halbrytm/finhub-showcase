/**
 * #216 verifier, rendered page: the month screen's markup through the real assembler and screen builder
 * (harness as tests/audit-f3-f11-f27/outside.test.ts). What a browser alone shows — the ⚡ in the meta line
 * on a phone — is tests/e2e/miesiac.spec.ts.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { data, input, row } from "../budget-e1/fixtures.ts";
const h = vi.hoisted(() => ({ load: vi.fn() }));
vi.mock("@/lib/auth/session", () => ({ requireMember: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/budget/month", () => ({ loadBudgetMonth: h.load }));
vi.mock("@/lib/budget/plans", () => ({ readPlanSummaries: async () => [{ year: 2027, status: "draft" }] }));
vi.mock("@/lib/budget/year-totals", () => ({ readLineYearTotals: async () => new Map() }));
vi.mock("@/lib/month-lock/closed", () => ({ readClosures: async () => [] }));
vi.mock("@/components/navigation-provider", () => ({ useNavigate: () => ({ push: vi.fn(), replace: vi.fn() }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }), usePathname: () => "/miesiac/budzet", useSearchParams: () => new URLSearchParams() }));
vi.mock("@/components/nav-link", () => ({ default: "a" }));
vi.mock("@/app/(app)/miesiac/budzet/header", () => ({ BudgetHeader: () => null, BudgetMonthViewed: () => null }));
vi.mock("@/app/(app)/miesiac/budzet/create-plan", () => ({ CreatePlanButton: () => null, NextYearCard: () => null }));
const Page = (await import(process.env.FINHUB_216_PAGE_COPY ?? "../../src/app/(app)/miesiac/budzet/page.tsx")).default as typeof import("../../src/app/(app)/miesiac/budzet/page.tsx").default;
beforeEach(() => vi.stubGlobal("React", { createElement }));
afterEach(() => vi.unstubAllGlobals());

// ZapIcon's own path (src/components/category-drawer/budget-icons.tsx), the icon a flagged transaction row carries (#204).
const ZAP = '<path d="M4 14a1 1 0 0 1-.78-1.63l9.9-10.2';

it("Z1 Z2 Z3 Z5: „NIEPLANOWANE” with ⚡ before „jednorazowy” on exactly the flagged rows; the zero-plan line red and shown", async () => {
  const i = input();
  i.monthData.rows = [row("zero", 5000, "DBIT", { categoryId: "c6", merchantDisplay: "Invented pharmacy" }),
    row("gift", 2000, "DBIT", { categoryId: "c6", merchantDisplay: "Invented gift" }),
    row("old", 900, "DBIT", { categoryId: "c5", merchantDisplay: "Invented old shop" })];
  i.flags = [{ transaction_id: "gift", part: null }];
  h.load.mockResolvedValue(data(i));
  const html = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({ miesiac: "2027-06" }) }));
  expect(html).not.toMatch(/spoza/i);
  expect(html).not.toContain("bez ruchu");

  const start = html.indexOf('<section aria-label="Nieplanowane"');
  expect(start).toBeGreaterThan(-1);
  const section = html.slice(start, html.indexOf("</section>", start));
  expect(section).toContain(">NIEPLANOWANE</h2>");
  expect(section).toMatch(/Razem nieplanowane<\/span><span[^>]*>−79[  ]zł</);
  const items = [...section.matchAll(/<li[\s\S]*?<\/li>/g)].map(m => m[0]);
  expect(items).toHaveLength(3);
  for (const [title, flagged] of [["Invented pharmacy", false], ["Invented gift", true], ["Invented old shop", false]] as const) {
    const li = items.find(x => x.includes(title))!;
    expect(li, title).toBeDefined();
    if (flagged) {
      expect(li).toMatch(/role="img" aria-label="Jednorazowy"/);
      expect(li.indexOf(ZAP)).toBeGreaterThan(-1);
      // Owner's final placement (/pm-cpo 2026-10-30, frame B1 avRAZ; re-expressed by /cto): in the meta line, right
      // before „jednorazowy” — after the title, as on transaction rows.
      expect(li.indexOf(ZAP)).toBeGreaterThan(li.indexOf(title));
      expect(li.indexOf(ZAP)).toBeLessThan(li.indexOf("jednorazowy"));
    } else {
      expect(li).not.toContain(ZAP);
      expect(li).not.toContain("Jednorazowy");
    }
  }
  expect(items.find(x => x.includes("Invented pharmacy"))).toContain("linia bez planu w czerwcu · 15 cze");

  // The line „Bez planu”: plan 0, actual −50, Bilans −50 in the over colour.
  const lines = html.slice(html.indexOf('<section aria-label="WYDATKI · LINIE"'));
  const bezPlanu = [...lines.matchAll(/<li[\s\S]*?<\/li>/g)].map(m => m[0]).find(x => x.includes(">Bez planu<"))!;
  expect(bezPlanu).toBeDefined();
  expect(bezPlanu).toMatch(/text-ink-muted">0<\/span><span[^>]*>−50<\/span><span[^>]*text-alarm[^>]*>−50</);
});
