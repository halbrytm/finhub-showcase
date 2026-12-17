import Link from "@/components/nav-link";
import { dotClass } from "@/components/category-drawer/colours";
import { Card } from "@/components/standard/card";
import type { FigureLine, FigureSection } from "@/lib/miesiac/view";
import { ExpenseLines } from "./expense-lines";
import { Chevron, LINE_BASE, PressedLayer } from "./line-parts";

// "Skąd przychodzą pieniądze" and "Gdzie idą pieniądze" (spec §4.7, frame 12). Both draw one
// stacked bar and a list under it, a segment and a dot per category.
//
// Every segment and every dot is in its category's colour group (AC46): `dotClass(group)`, the
// same colour as the dot on the Transakcje list. The frame draws Skąd in a green ramp and Gdzie in
// a palette by rank; the spec forbids that, so the first segment is not special. The segments'
// widths are the categories' nets, handed to the browser as flex weights: no figure on the screen
// is computed from them.
//
// Every line of Skąd is a link to Transakcje filtered by its category, with a chevron after the
// amount column (#95, spec §4.2). Gdzie's list is `expense-lines.tsx`, a client component, because
// its "Pozostałe" line expands in place (§4.3).

const BAR_FRAME = "flex w-full gap-0.5 overflow-hidden";

function Bar({ lines, height, rounding }: { lines: FigureLine[]; height: string; rounding: string }) {
  if (lines.length === 0) return null;
  return (
    <div aria-hidden="true" className={`${BAR_FRAME} ${height}`}>
      {lines.map((line) => (
        <div
          key={line.key}
          style={{ flexGrow: line.weight, flexBasis: 0 }}
          className={`h-full min-w-[3px] ${rounding} ${dotClass(line.group)}`}
        />
      ))}
    </div>
  );
}

export function IncomeSection({ section }: { section: FigureSection }) {
  return (
    <section aria-labelledby="skad-title" className="flex flex-col gap-(--space-12)">
      <div className="flex items-end justify-between">
        <h2 id="skad-title" className="t-headline text-ink">
          Skąd przychodzą pieniądze
        </h2>
        <span className="t-meta text-ink-muted">bez zwrotów zakupów</span>
      </div>
      <div className="flex flex-col gap-0.5">
        <span className="t-display whitespace-nowrap text-accent">{section.total}</span>
        <span className="t-caption text-ink-muted">{section.caption}</span>
      </div>
      <Bar lines={section.lines} height="h-[10px]" rounding="rounded-xs" />
      {section.lines.length > 0 && (
        <Card className="px-3 py-1">
        <ul className="flex flex-col">
          {section.lines.map((line) => (
            <li key={line.key} className="border-b border-line last:border-b-0">
              <Link
                href={line.href ?? "#"}
                data-track="month-category"
                usage={{ name: "miesiac_link_opened", props: { target: line.key === "uncategorised" ? "bez_kategorii" : "category" } }}
                className={`${LINE_BASE} flex items-center gap-2.5 py-2.5`}
              >
                <PressedLayer />
                <span aria-hidden="true" className={`size-2.5 shrink-0 rounded-full ${dotClass(line.group)}`} />
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="t-body font-semibold break-words text-ink">{line.name}</span>
                  <span className="t-meta text-ink-muted">{line.detail}</span>
                </span>
                <span className="flex shrink-0 flex-col items-end gap-0.5">
                  <span className="t-body font-bold whitespace-nowrap text-ink">{line.amount}</span>
                  {line.aside !== null && (
                    <span className="t-meta text-ink-muted">{line.aside}</span>
                  )}
                </span>
                <Chevron className="text-ink-muted" />
              </Link>
            </li>
          ))}
        </ul>
        </Card>
      )}
    </section>
  );
}

export function ExpensesSection({ section }: { section: FigureSection }) {
  return (
    <section aria-labelledby="gdzie-title" className="flex flex-col gap-(--space-12)">
      <div className="flex items-end justify-between">
        <h2 id="gdzie-title" className="t-headline text-ink">
          Gdzie idą pieniądze
        </h2>
        <span className="t-meta text-ink-muted">netto · bez przelewów własnych</span>
      </div>
      <div className="flex flex-col gap-[3px]">
        <span className="t-display whitespace-nowrap text-ink">{section.total}</span>
        <span className="t-meta text-ink-muted">{section.caption}</span>
      </div>
      <Bar lines={section.lines} height="h-4" rounding="rounded-xs" />
      {section.lines.length > 0 && <ExpenseLines lines={section.lines} />}
      {section.footnote !== null && (
        <p className="t-meta text-ink-muted">{section.footnote}</p>
      )}
    </section>
  );
}
