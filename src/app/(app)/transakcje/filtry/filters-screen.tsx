"use client";

import { actionContext, elapsed, trackAction } from "@/lib/usage/actions";
import { countBucket } from "@shared/usage/buckets.ts";
import { activeFilterCount } from "@/lib/transakcje/filters-screen";
import Link from "@/components/nav-link";
import { useNavigate } from "@/components/navigation-provider";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { selectedAccounts, selectedCategories } from "@shared/transactions/filter.ts";
import { LINE_BASE, PressedLayer } from "@/components/pressed-layer";
import type { CategoryChoices, DrawerCategory } from "@/lib/transakcje/category-choices";
import {
  applyFromScreen,
  categoryFieldLabel,
  clearFilters,
  SORT_OPTIONS,
} from "@/lib/transakcje/filters-screen";
import {
  currentEntry,
  enterFilters,
  normaliseSearch,
  openPicker,
  readFlow,
  replaceUrl,
  screenSearch,
  withPending,
  writeFlow,
  type FlowRecord,
} from "@/lib/transakcje/filters-flow";
import { formatZloty, paramsOf, parseListQuery, parseZloty, type ListQuery, type ListSort } from "@/lib/transakcje/query";
import { Button } from "@/components/standard/button";
import { Card } from "@/components/standard/card";
import { Field } from "@/components/standard/field";
import { Segmented } from "@/components/standard/segmented";
import { Switch } from "@/components/standard/switch";
import { Check, ChevronLeft, ChevronRight, ScreenFooter, ScreenFrame, SECTION_LABEL } from "./parts";
import { SortSheet } from "./sort-sheet";

// „Filtry" (transaction list spec §4.5, frame L3 `yLcDT`): a screen, not a drawer, because the amount
// fields open the keyboard. It edits a copy of the list's address (`query`); it writes nothing to the
// database. Every change rewrites this screen's own URL with `history.replaceState` (no new history
// entry, so a reload keeps what was chosen) and the pending address in `sessionStorage`
// (`filters-flow.ts`), where the list finds it when it is shown again. „Pokaż wyniki" and Back — the
// „‹ Transakcje" link, the browser's Back, the iOS edge swipe — are the same thing: back to the list's
// own history entry, which applies the pending address. Opened with no list behind it (a typed address),
// „Pokaż wyniki" goes to the list with a push.
//
// Which filters mean what is `filters-screen.ts` (#111a): „Wyczyść" is `clearFilters`, the applied
// address passes through `applyFromScreen`, the Kategoria field is `categoryFieldLabel`.

const PATH = "/transakcje/filtry";
const PICKER_PATH = "/transakcje/filtry/kategorie";

export interface SerialChoices {
  categories: DrawerCategory[];
  frequent: string[];
  /** Every category by id, retired ones too: [id, name]. */
  names: [string, string][];
}

export function choicesOf(serial: SerialChoices): CategoryChoices {
  return {
    categories: serial.categories,
    frequent: serial.frequent,
    frequentSharePercent: null,
    nameOf: new Map(serial.names),
  };
}

const DIRECTIONS = [
  ["all", "Wszystkie"],
  ["debit", "Wydatki"],
  ["credit", "Wpływy"],
] as const;

/** A złoty amount the way a field shows it: the address's number with a comma. */
function fieldText(minor: number | null): string {
  const text = minor === null ? null : formatZloty(minor);
  return text === null ? "" : text.replace(".", ",");
}

export function FiltersScreen({
  initial,
  jump,
  closed,
  accounts,
  choices: serialChoices,
}: {
  /** The address the page was rendered for. */
  initial: ListQuery;
  /** The list's jump counter (`skok`), carried through untouched. */
  jump: string | null;
  /** Whether the address's month is closed: `zmienione` means something only then. */
  closed: boolean;
  /** One row per account, „Gotówka" last. */
  accounts: { id: string; name: string }[];
  choices: SerialChoices;
}) {
  const navigate = useNavigate();
  const [query, setQuery] = useState(initial);
  const [fromText, setFromText] = useState(() => fieldText(initial.filters.fromMinor));
  const [toText, setToText] = useState(() => fieldText(initial.filters.toMinor));
  const [sorting, setSorting] = useState(false);
  const flow = useRef<{ record: FlowRecord; hasList: boolean } | null>(null);
  const usage = useRef<{ start: number; initial: string; query: ListQuery; cleared: boolean; sent: boolean } | null>(null);
  useEffect(() => {
    if (usage.current === null || usage.current.sent) usage.current = { start: performance.now(), initial: screenSearch(initial, jump), query: initial, cleared: false, sent: false };
    const back = () => {
      if (window.location.pathname === "/transakcje") reportFilters("back_applied");
    };
    // Next can synchronously restore the list and remove this screen's effects in its bubble
    // listener. Observe Back in capture while this visit (and its unsent result) still exists.
    window.addEventListener("popstate", back, true);
    return () => window.removeEventListener("popstate", back, true);
    // One visit, including its category-picker detour.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  function reportFilters(via: "applied" | "back_applied") {
    const visit = usage.current;
    if (visit === null || visit.sent) return;
    visit.sent = true;
    const query = visit.query;
    const f = query.filters;
    const kinds = [
      f.direction !== "all" && "kierunek", selectedAccounts(f).size > 0 && "konto",
      selectedCategories(f).size > 0 && "kategoria", (f.fromMinor !== null || f.toMinor !== null) && "kwota",
      f.withComment && "komentarz", f.uncategorised && "bez_kategorii", f.ownOnly && "wlasne",
    ].filter(Boolean);
    trackAction("filters_closed", {
      outcome: screenSearch(query, jump) === visit.initial ? "unchanged" : visit.cleared && activeFilterCount(query, closed) === 0 ? "cleared" : via,
      active_after: countBucket(activeFilterCount(query, closed)), kinds, duration_ms: elapsed(visit.start),
    }, actionContext());
  }
  const choices = useMemo(() => choicesOf(serialChoices), [serialChoices]);

  // The screen is shown (mounted, or restored from the browser's cache): find out whether the record
  // is this history entry's (`filters-flow.ts`). A selection made in the category picker is adopted,
  // however the member left it (its buttons, the browser's Back, the swipe) — this entry's own URL is
  // the old one.
  useEffect(() => {
    function enter() {
      const entered = enterFilters(readFlow(), window.location.search, currentEntry());
      flow.current = { record: entered.record, hasList: entered.hasList };
      writeFlow(entered.record);
      if (entered.pending !== normaliseSearch(window.location.search)) {
        const adopted = parseListQuery(paramsOf(new URLSearchParams(entered.pending)), new Date());
        setQuery(adopted);
        if (usage.current) usage.current.query = adopted;
        setFromText(fieldText(adopted.filters.fromMinor));
        setToText(fieldText(adopted.filters.toMinor));
        replaceUrl(`${PATH}?${screenSearch(adopted, jump)}`);
      }
    }
    enter();
    const onShow = (event: PageTransitionEvent) => {
      if (event.persisted) enter();
    };
    window.addEventListener("pageshow", onShow);
    return () => window.removeEventListener("pageshow", onShow);
  }, [jump]);

  function change(next: ListQuery) {
    setQuery(next);
    if (usage.current) usage.current.query = next;
    const search = screenSearch(next, jump);
    replaceUrl(`${PATH}?${search}`);
    if (flow.current !== null) {
      flow.current.record = withPending(flow.current.record, search);
      writeFlow(flow.current.record);
    }
  }

  function patch(filters: Partial<ListQuery["filters"]>) {
    change({ ...query, filters: { ...query.filters, ...filters } });
  }

  function clear() {
    if (usage.current) usage.current.cleared = true;
    setFromText("");
    setToText("");
    change(clearFilters(query));
  }

  function toggleAccount(id: string) {
    const held = [...selectedAccounts(query.filters)];
    patch({
      accountId: null,
      accounts: held.includes(id) ? held.filter((entry) => entry !== id) : [...held, id],
    });
  }

  // „Pokaż wyniki" and the back link: to the list's own entry, which applies the pending address; a
  // list is not behind a screen opened by a typed address, so that goes there with a push.
  function apply(via: "applied" | "back_applied" = "applied") {
    if (flow.current?.hasList === true) {
      window.history.back();
      reportFilters(via);
      return;
    }
    writeFlow(null);
    navigate.push(`/transakcje?${screenSearch(applyFromScreen(query, closed), jump)}`);
    reportFilters(via);
  }

  const selectedCategoryIds = [...selectedCategories(query.filters)];
  const chosenAccounts = selectedAccounts(query.filters);
  const sortTitle = SORT_OPTIONS.find((option) => option.sort === query.sort)?.title ?? SORT_OPTIONS[0]!.title;
  const pickerHref = `${PICKER_PATH}?${screenSearch(query, jump)}`;

  return (
    <ScreenFrame label="Filtry">
      <nav className="grid grid-cols-[1fr_auto_1fr] items-center px-4 py-[6px]">
        <button
          type="button"
          data-track="filters-back"
          onClick={() => apply("back_applied")}
          className={`press-text t-field -my-1 flex w-fit items-center py-1 pr-3 font-semibold text-ink focus-ring`}
        >
          <ChevronLeft size={20} strokeWidth={2.5} />
          Transakcje
        </button>
        <h1 className="t-title text-ink">Filtry</h1>
        <Button variant="text" data-track="filters-clear" onClick={clear} className="justify-self-end py-1">
          Wyczyść
        </Button>
      </nav>

      <div data-sections className="flex flex-col gap-(--space-20) px-4 pt-1 pb-4">
        <Section label="Sortowanie">
          <Card className="px-(--space-14) py-[2px]">
            <button
              type="button"
              onClick={() => setSorting(true)}
              aria-haspopup="dialog"
              className={`${LINE_BASE} t-body flex w-full items-center justify-between gap-2 py-3 text-left text-ink focus-ring`}
            >
              <span>{sortTitle}</span>
              <ChevronRight size={16} strokeWidth={2.5} className="shrink-0 text-ink-muted" />
              <PressedLayer />
            </button>
          </Card>
        </Section>

        <Section label="Kierunek">
          <Segmented
            aria-label="Kierunek"
            options={DIRECTIONS.map(([value, label]) => ({ value, label }))}
            value={query.filters.direction}
            onChange={(direction) => patch({ direction })}
          />
        </Section>

        <Section label="Konto · można kilka">
          <Card className="px-(--space-14) py-[2px]">
            <ul>
              {accounts.map((account) => {
                const on = chosenAccounts.has(account.id);
                return (
                  <li key={account.id} className="border-t border-line first:border-t-0">
                    <button
                      type="button"
                      role="checkbox"
                      aria-checked={on}
                      onClick={() => toggleAccount(account.id)}
                      className={`${LINE_BASE} t-body flex w-full items-center gap-3 py-3 text-left text-ink focus-ring`}
                    >
                      <span
                        aria-hidden="true"
                        className={`flex size-5 shrink-0 items-center justify-center rounded-sm ${
                          on ? "bg-accent text-white" : "border-[1.5px] border-card-line bg-surface"
                        }`}
                      >
                        {on && <Check size={12} strokeWidth={3} />}
                      </span>
                      <span className="min-w-0 flex-1 truncate">{account.name}</span>
                      <PressedLayer />
                    </button>
                  </li>
                );
              })}
            </ul>
          </Card>
        </Section>

        <Section label="Kategoria">
          <Card className="px-(--space-14) py-[2px]">
            <Link
              href={pickerHref}
              prefetch={false}
              onClick={() => {
                if (flow.current !== null) {
                  flow.current.record = openPicker(flow.current.record, screenSearch(query, jump));
                  writeFlow(flow.current.record);
                }
              }}
              className={`${LINE_BASE} t-body flex w-full items-center justify-between gap-2 py-3 text-ink focus-ring`}
            >
              <span className="min-w-0 flex-1 truncate">{categoryFieldLabel(selectedCategoryIds, choices)}</span>
              <ChevronRight size={16} strokeWidth={2.5} className="shrink-0 text-ink-muted" />
              <PressedLayer />
            </Link>
          </Card>
        </Section>

        <Section label="Kwota (bez znaku)">
          <div className="flex gap-(--space-10)">
            <AmountField
              label="Kwota od"
              word="od"
              text={fromText}
              onChange={(text) => {
                setFromText(text);
                patch({ fromMinor: parseZloty(text) });
              }}
            />
            <AmountField
              label="Kwota do"
              word="do"
              text={toText}
              onChange={(text) => {
                setToText(text);
                patch({ toMinor: parseZloty(text) });
              }}
            />
          </div>
        </Section>

        <Section label="Inne">
          <Card className="px-(--space-14) py-[2px]">
            <ul>
              <SwitchRow
                label="Z komentarzem"
                on={query.filters.withComment}
                onToggle={() => patch({ withComment: !query.filters.withComment })}
              />
              <SwitchRow
                label="Bez kategorii"
                on={query.filters.uncategorised}
                onToggle={() => patch({ uncategorised: !query.filters.uncategorised })}
              />
              <SwitchRow
                label="Przelewy własne"
                on={query.filters.ownOnly}
                onToggle={() => patch({ ownOnly: !query.filters.ownOnly })}
              />
              {/* A filter that came with the address (a Miesiąc line, AC28) is a further switch, on;
                  switching it off removes it. `zmienione` means something only on a closed month. */}
              {query.changed === true && closed && (
                <SwitchRow label="Zmieniono po zamknięciu" on onToggle={() => change({ ...query, changed: false })} />
              )}
              {query.gaps === true && (
                <SwitchRow label="Bez drugiej strony" on onToggle={() => change({ ...query, gaps: false })} />
              )}
            </ul>
          </Card>
        </Section>
      </div>

      <ScreenFooter label="Pokaż wyniki" track="filters-apply" onClick={() => apply()} />

      {sorting && (
        <SortSheet
          current={query.sort}
          onChoose={(sort: ListSort) => change({ ...query, sort })}
          onClose={() => setSorting(false)}
        />
      )}
    </ScreenFrame>
  );
}

function Section({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section aria-label={label} className="flex flex-col gap-(--space-8)">
      <h2 className={SECTION_LABEL}>{label}</h2>
      {children}
    </section>
  );
}

function AmountField({
  label,
  word,
  text,
  onChange,
}: {
  label: string;
  word: string;
  text: string;
  onChange: (text: string) => void;
}) {
  return (
    <div className="min-w-0 flex-1">
      {/* The Field primitive in its text kind with the decimal keypad: 48 px, the value in `t-field` (16 px). The
          amount kind would draw it in `t-title` (22 px) with „zł" after it. */}
      <Field
        kind="text"
        inputMode="decimal"
        label={word}
        aria-label={label}
        autoComplete="off"
        spellCheck={false}
        placeholder="—"
        suffix="zł"
        value={text}
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  );
}

function SwitchRow({ label, on, onToggle }: { label: string; on: boolean; onToggle: () => void }) {
  return (
    <li className="border-t border-line first:border-t-0">
      {/* The whole row toggles, as before: a tap on the words reaches the switch through the label. */}
      <label className={`${LINE_BASE} t-body flex h-[50px] w-full cursor-pointer items-center justify-between gap-3 text-left text-ink`}>
        <span>{label}</span>
        <Switch checked={on} onCheckedChange={onToggle} aria-label={label} />
        <PressedLayer />
      </label>
    </li>
  );
}
