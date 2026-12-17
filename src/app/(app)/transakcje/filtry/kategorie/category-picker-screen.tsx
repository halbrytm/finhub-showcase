"use client";

import { useNavigate } from "@/components/navigation-provider";
import { trackAction } from "@/lib/usage/actions";
import { countBucket } from "@shared/usage/buckets.ts";
import { useEffect, useMemo, useRef, useState } from "react";
import { foldForSearch, selectedCategories } from "@shared/transactions/filter.ts";
import { rankSearchResults } from "@shared/categorise/order.ts";
import { dotClass, tintClasses } from "@/components/category-drawer/colours";
import { LINE_BASE, PressedLayer } from "@/components/pressed-layer";
import type { DrawerCategory } from "@/lib/transakcje/category-choices";
import { clearPicks, doneLabel, pickerModel, togglePick } from "@/lib/transakcje/category-picker";
import {
  currentEntry,
  enterPicker,
  handBack,
  readFlow,
  replaceUrl,
  screenSearch,
  withPending,
  writeFlow,
  type FlowRecord,
} from "@/lib/transakcje/filters-flow";
import type { ListQuery } from "@/lib/transakcje/query";
import { choicesOf, type SerialChoices } from "../filters-screen";
import { Button } from "@/components/standard/button";
import { Card } from "@/components/standard/card";
import { Field } from "@/components/standard/field";
import { Check, ChevronLeft, CircleCheck, ScreenFooter, ScreenFrame, GROUP_LABEL } from "../parts";

// „Kategorie" (transaction list spec §4.7, frame L3b `lL7nH`): the split's part picker (P2b) without its
// exclusions, with several picks at once. Search, the eight Najczęstsze tiles, the groups. A tap toggles;
// nothing here writes anything — no „Zapamiętaj sprzedawcę", no transaction header, no request. A pick
// is a change of the pending address: this screen's own URL and the record the filters screen reads
// (`filters-flow.ts`). „Gotowe · n" and Back are the same thing: back to the filters screen with the
// selection (a `history.back()`; opened with no filters screen behind it, a replace to it).
//
// The model — what is listed, in which order, the inactive pick first, the footer's text — is
// `category-picker.ts` (#111a); the tile and dot colours are the colour groups of the drawers.

const PATH = "/transakcje/filtry/kategorie";
const FILTERS_PATH = "/transakcje/filtry";

export function CategoryPickerScreen({
  initial,
  jump,
  choices: serialChoices,
}: {
  initial: ListQuery;
  jump: string | null;
  choices: SerialChoices;
}) {
  const navigate = useNavigate();
  const choices = useMemo(() => choicesOf(serialChoices), [serialChoices]);
  const [query, setQuery] = useState(initial);
  const [text, setText] = useState("");
  const flow = useRef<{ record: FlowRecord; hasFilters: boolean } | null>(null);
  // #229: what was done on this screen, sent once when it is left — by „Gotowe", „‹ Filtry" or any other way out.
  const usage = useRef({ searched: false, cleared: false, toggles: 0, sent: false, generation: 0 });
  function reportClosed() {
    const visit = usage.current;
    if (visit.sent) return;
    visit.sent = true;
    trackAction("category_picker_closed", { searched: visit.searched, cleared: visit.cleared, toggles: countBucket(visit.toggles) });
  }
  useEffect(() => {
    const visit = usage.current;
    visit.sent = false;
    const generation = ++visit.generation;
    // A rehearsal of the effect (React StrictMode) is cancelled by the next setup before this runs.
    return () => queueMicrotask(() => { if (visit.generation === generation) reportClosed(); });
  }, []);

  const selected = [...selectedCategories(query.filters)];
  const selectedKey = selected.join(",");
  const model = useMemo(
    () => pickerModel(choices, selectedKey === "" ? [] : selectedKey.split(",")),
    [choices, selectedKey],
  );

  useEffect(() => {
    const entered = enterPicker(readFlow(), window.location.search, currentEntry());
    flow.current = { record: entered.record, hasFilters: entered.hasFilters };
    writeFlow(entered.record);
  }, []);

  function toggle(id: string) {
    usage.current.toggles += 1;
    pick(togglePick(selected, id));
  }

  function pick(ids: string[]) {
    const next: ListQuery = { ...query, filters: { ...query.filters, categoryId: null, categories: ids } };
    setQuery(next);
    const search = screenSearch(next, jump);
    replaceUrl(`${PATH}?${search}`);
    if (flow.current !== null) {
      flow.current.record = withPending(flow.current.record, search);
      writeFlow(flow.current.record);
    }
  }

  // „Gotowe" and „‹ Filtry": to the filters screen with the selection.
  function done() {
    reportClosed();
    const entered = flow.current;
    if (entered !== null && entered.hasFilters) {
      writeFlow(handBack(entered.record));
      window.history.back();
      return;
    }
    navigate.replace(`${FILTERS_PATH}?${screenSearch(query, jump)}`);
  }

  const folded = foldForSearch(text);
  const searching = folded.length > 0;
  const found = searching ? rankSearchResults(choices.categories, text) : [];
  const chosen = new Set(selected);

  return (
    <ScreenFrame label="Kategorie">
      <nav className="flex items-center justify-between pr-4 pl-[10px]">
        <button
          type="button"
          onClick={done}
          className={`press-text t-field flex w-fit items-center py-3 pr-3 font-semibold text-ink focus-ring`}
        >
          <ChevronLeft size={20} strokeWidth={2.5} />
          Filtry
        </button>
        <Button
          variant="text"
          onClick={() => {
            usage.current.cleared = true;
            pick(clearPicks());
          }}
          className="py-1"
        >
          Wyczyść
        </Button>
      </nav>

      <div className="flex flex-col gap-3 px-4 pt-2 pb-6">
        <h1 className="t-title text-ink">Kategorie</h1>

        {/* The Field primitive in its search kind: one search look in the app (V11). */}
        <Field
          kind="search"
          value={text}
          onChange={(event) => {
            if (foldForSearch(event.target.value).length > 0) usage.current.searched = true;
            setText(event.target.value);
          }}
          placeholder={`Szukaj wśród ${model.categoryCount} kategorii`}
          aria-label={`Szukaj wśród ${model.categoryCount} kategorii`}
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint="search"
        />

        {/* A selected category that is no longer active (an old link) is listed first, so that it can
            be unselected. */}
        {model.inactive.length > 0 && (
          <Card className="px-(--space-14)">
            <ul aria-label="Wybrane, nieaktywne">
              {model.inactive.map((pickItem) => (
                <li key={pickItem.id} className="border-t border-line first:border-t-0">
                  <PickRow
                    name={pickItem.name ?? "Nieznana kategoria"}
                    group={null}
                    selected
                    onToggle={() => toggle(pickItem.id)}
                  />
                </li>
              ))}
            </ul>
          </Card>
        )}

        {searching ? (
          <SearchResults
            categories={found}
            chosen={chosen}
            onToggle={toggle}
          />
        ) : (
          <div data-sections className="flex flex-col gap-(--space-20)">
            {model.frequent.length > 0 && (
              <section aria-label="Najczęstsze" className="flex flex-col gap-2">
                <h2 className={`${GROUP_LABEL}`}>Najczęstsze</h2>
                <ul className="grid grid-cols-2 gap-2">
                  {model.frequent.map((category) => (
                    <li key={category.id} className="flex">
                      <button
                        type="button"
                        role="checkbox"
                        aria-checked={category.selected}
                        onClick={() => toggle(category.id)}
                        className={`press flex min-h-[46px] w-full items-center gap-1.5 rounded-control t-small border-2 px-3 py-2 text-left font-semibold focus-ring ${tintClasses(category.colorGroup)} ${
                          category.selected ? "border-accent" : "border-transparent"
                        }`}
                      >
                        <span aria-hidden="true" className={`size-[7px] shrink-0 rounded-full ${dotClass(category.colorGroup)}`} />
                        <span className="line-clamp-2 min-w-0 flex-1 [overflow-wrap:anywhere]">{category.name}</span>
                        {category.selected && <Check size={12} strokeWidth={3} className="shrink-0 text-accent" />}
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {model.groups.map((group) => (
              <section key={group.slug} aria-label={group.label} className="flex flex-col gap-2">
                <h2 className={`${GROUP_LABEL}`}>{group.label}</h2>
                <Card className="px-(--space-14)">
                  <ul>
                    {group.categories.map((category) => (
                      <li key={category.id} className="border-t border-line first:border-t-0">
                        <PickRow
                          name={category.name}
                          group={category.colorGroup}
                          selected={category.selected}
                          onToggle={() => toggle(category.id)}
                        />
                      </li>
                    ))}
                  </ul>
                </Card>
              </section>
            ))}
          </div>
        )}
      </div>

      <ScreenFooter label={doneLabel(selected)} onClick={done} />
    </ScreenFrame>
  );
}

/** One category as a row of a list: dot, name, and a filled check circle or an empty one. */
function PickRow({
  name,
  group,
  selected,
  onToggle,
}: {
  name: string;
  group: DrawerCategory["colorGroup"] | null;
  selected: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={selected}
      onClick={onToggle}
      className={`${LINE_BASE} flex h-11 w-full items-center gap-2.5 text-left t-strong font-normal text-ink focus-ring`}
    >
      <span
        aria-hidden="true"
        className={`size-[9px] shrink-0 rounded-full ${group === null ? "bg-grp-neutral-dot" : dotClass(group)}`}
      />
      <span className="min-w-0 flex-1 truncate">{name}</span>
      {selected ? (
        <CircleCheck size={22} className="shrink-0 text-accent" />
      ) : (
        <span aria-hidden="true" className="size-[22px] shrink-0 rounded-full border-[1.5px] border-card-line" />
      )}
      <PressedLayer />
    </button>
  );
}

// What a search found: one card of rows, each with its name. Nothing found is one line saying so.
function SearchResults({
  categories,
  chosen,
  onToggle,
}: {
  categories: readonly DrawerCategory[];
  chosen: ReadonlySet<string>;
  onToggle: (id: string) => void;
}) {
  if (categories.length === 0) {
    return (
      <p role="status" className="t-caption py-3 text-center text-ink-muted">
        Brak pasujących kategorii
      </p>
    );
  }
  return (
    <Card className="px-(--space-14)">
      <ul>
        {categories.map((category) => (
          <li key={category.id} className="border-t border-line first:border-t-0">
            <PickRow
              name={category.name}
              group={category.colorGroup}
              selected={chosen.has(category.id)}
              onToggle={() => onToggle(category.id)}
            />
          </li>
        ))}
      </ul>
    </Card>
  );
}
