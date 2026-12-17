import { afterEach, describe, expect, it, vi } from "vitest";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { writeFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";

// #173 (code review N1), written by /cto from E1–E5 of `.ai/review/error-boundary-173-impl.md` and /pm-cpo's copy
// (2026-10-29): every signed-in group and the root layout have a boundary; it says „Coś poszło nie tak”, offers
// „Spróbuj ponownie” (retry) first and the quieter „Odśwież aplikację” (a full reload) under it, and counts the event.
// The Transakcje boundary keeps its own words and no reload.
const usage = vi.hoisted(() => ({ calls: [] as unknown[][], tracked: [] as unknown[][] }));
// #229 A (justified change, verifier 2026-11-06): the error screen now sends `retry_tapped` (usage-events.md §2 „Generic”),
// so the mock carries `trackAction` and `currentScreen` too, and the taps are asserted below.
vi.mock("@/lib/usage/actions", () => ({
  useUsageError: (...args: unknown[]) => { usage.calls.push(args); },
  trackAction: (...args: unknown[]) => { usage.tracked.push(args); },
  currentScreen: () => "/miesiac",
}));

const { ErrorScreen } = await import("../../src/components/error-screen.tsx");
const groups = {
  app: (await import("../../src/app/(app)/error.tsx")).default,
  plan: (await import("../../src/app/(plan)/error.tsx")).default,
  global: (await import("../../src/app/global-error.tsx")).default,
};
const transakcje = (await import("../../src/app/(app)/transakcje/error.tsx")).default;

function buttons(node: ReactNode): ReactElement<{ onClick: () => void; children: ReactNode; className: string }>[] {
  if (!isValidElement(node)) return Array.isArray(node) ? node.flatMap(buttons) : [];
  const element = node as ReactElement<{ children?: ReactNode; onClick: () => void; className: string }>;
  if (typeof element.type === "function") return buttons((element.type as (p: unknown) => ReactNode)(element.props));
  return [...(element.type === "button" ? [element as never] : []), ...buttons(element.props.children)];
}
afterEach(() => { usage.calls.length = 0; usage.tracked.length = 0; vi.unstubAllGlobals(); });

describe("#173 boundaries", () => {
  it.each(Object.entries(groups))("%s: „Coś poszło nie tak”, retry first, the reload under it; the event is counted", (_name, Boundary) => {
    const retry = vi.fn();
    const tree = Boundary({ error: new Error("invented"), retry });
    const html = renderToStaticMarkup(tree);
    expect(html).toContain("Coś poszło nie tak");
    expect(html.indexOf("Spróbuj ponownie")).toBeLessThan(html.indexOf("Odśwież aplikację"));
    expect(html).not.toMatch(/bezpieczn/);
    const [again, reload] = buttons(tree);
    again!.props.onClick();
    expect(retry).toHaveBeenCalledOnce();
    const reloadFn = vi.fn();
    vi.stubGlobal("window", { location: { reload: reloadFn } });
    reload!.props.onClick();
    expect(reloadFn).toHaveBeenCalledOnce();
    expect(usage.calls).toEqual([[true, "load"]]);
    // #229 §2 „Generic”: each of the two taps is one `retry_tapped`, kind `error_screen`, with the screen.
    expect(usage.tracked).toEqual([
      ["retry_tapped", { screen: "/miesiac", kind: "error_screen" }],
      ["retry_tapped", { screen: "/miesiac", kind: "error_screen" }],
    ]);
  });

  it("global-error brings its own html and body", () => {
    const html = renderToStaticMarkup(groups.global({ error: new Error("invented"), retry: () => {} }));
    expect(html).toMatch(/^<html lang="pl">(<head><\/head>)?<body/);
  });

  it("the reload is the quieter of the two: no border, no surface", () => {
    const [again, reload] = buttons(ErrorScreen({ message: "x", onRetry: () => {}, reload: true }));
    expect(again!.props.className).toMatch(/border/);
    expect(reload!.props.className).not.toMatch(/border|bg-surface/);
  });

  it("Transakcje keeps „Brak połączenia z serwerem” and offers no reload", () => {
    const html = renderToStaticMarkup(transakcje({ error: new Error("invented"), retry: () => {} }));
    expect(html).toContain("Brak połączenia z serwerem");
    expect(html).not.toContain("Odśwież aplikację");
  });
});

// The frame shot (tests/e2e/screens.shots.spec.ts, "frame shots #173") draws this markup: Playwright's own JSX
// transform cannot render the component, so the markup is written here when asked for, under the shots folder.
it("writes the boundary's markup for the frame shot when FINHUB_173_MARKUP is set", () => {
  const path = process.env.FINHUB_173_MARKUP;
  if (path === undefined) return;
  if (!path.startsWith("/private/tmp/")) throw new Error("unsafe path");
  writeFileSync(path, renderToStaticMarkup(ErrorScreen({ message: "Coś poszło nie tak", onRetry: () => {}, reload: true })));
});
