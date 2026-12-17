import { Card } from "@/components/standard/card";
import { IconGeometry } from "@/components/icons";
import Link from "@/components/nav-link";
import { LINE_BASE, PressedLayer } from "@/components/pressed-layer";
import { requireMember } from "@/lib/auth/session";
import { loadManualItems } from "@/lib/manual/data";
import { buildManualList } from "@/lib/manual/view";
import { createClient } from "@/lib/supabase/server";
import { BackLink } from "./back-link";

// „Aktualizacja salda" (manual-balances spec §4.1, AC24, frame E3): the active manual items by group,
// each with its current balance, stale ones first; each opens its own screen. Reads under the
// member's own session. E3's grey footnote is the designer's annotation and is not drawn.

export default async function Page() {
  await requireMember();
  const items = await loadManualItems(await createClient());
  const groups = buildManualList(items, new Date());

  return (
    <main className="px-4 pt-1 pb-[18px]">
      <BackLink href="/wiecej">Więcej</BackLink>
      <h1 className="t-title font-bold text-ink">Aktualizacja salda</h1>

      <div data-sections className="mt-5 flex flex-col gap-(--space-20)">
        {groups.map((group) => (
          <section key={group.key} aria-label={group.title} data-group={group.key}>
            <h2 className="mb-2 px-1 t-label text-ink-muted uppercase">
              {group.title}
            </h2>
            <Card className="px-4 py-1"><ul className="flex flex-col">
              {group.items.map((item) => (
                <li key={item.id} className="border-b border-line last:border-b-0">
                  <Link
                    href={`/wiecej/aktualizacja-salda/${item.id}`}
                    data-manual-item={item.id}
                    className={`${LINE_BASE} flex min-h-14 items-center justify-between gap-3 py-2.5`}
                  >
                    <PressedLayer />
                    <span className="min-w-0">
                      <span className="block t-headline font-semibold text-ink">{item.name}</span>
                      {(item.asOf !== null || item.stale) && (
                        <span className="flex items-center gap-1.5 t-small text-ink-muted">
                          {item.stale && (
                            <span aria-hidden="true" data-stale-dot className="size-1.5 shrink-0 rounded-full bg-stale" />
                          )}
                          {[item.asOf, item.stale ? "do aktualizacji" : null].filter((part) => part !== null).join(" · ")}
                        </span>
                      )}
                    </span>
                    <span className="flex shrink-0 items-center gap-2 t-headline font-semibold whitespace-nowrap text-ink">
                      {item.amount}
                      <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" className="text-ink-muted"><IconGeometry name="chevron-right" /></svg>
                    </span>
                  </Link>
                </li>
              ))}
            </ul></Card>
          </section>
        ))}

      </div>
      <Link
        href="/wiecej/aktualizacja-salda/nowa"
        className="press-text mt-5 flex w-fit items-center gap-2.5 py-2 t-field font-semibold text-accent"
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
          <IconGeometry name="circle-plus" />
        </svg>
        Nowa pozycja ręczna
      </Link>
    </main>
  );
}
