"use client";

import { Button } from "@/components/standard/button";
import { Field } from "@/components/standard/field";
import { Card } from "@/components/standard/card";
import { IconGeometry } from "@/components/icons";
import { actionContext, trackAction, useUsageError } from "@/lib/usage/actions";

import { useRef, useState } from "react";
import {
  categoryRowText,
  COLOR_GROUP_LABELS,
  deactivateQuestion,
  groupByColour,
  OWN_TRANSFER_NAME_LOCKED,
  pairsRememberLine,
  type CategoryEntry,
} from "@shared/categories/kategorie.ts";
import { isOwnTransferActionCategory } from "@shared/categorise/own-transfer.ts";
import { foldForSearch, NO_FILTERS } from "@shared/transactions/filter.ts";
import Link from "@/components/nav-link";
import { dotClass, toColorGroup, tintClasses } from "@/components/category-drawer/colours";
import { ConfirmSheet } from "@/components/month-lock/confirm-sheet";
import type { CategoryOutcome } from "@/lib/categories/outcome";
import { serialiseListQuery } from "@/lib/transakcje/query";
import { addCategory, deactivateCategory, renameCategory, restoreCategory } from "./actions";

// The Kategorie list (job 4 step 1.2, spec §4.1, frame 16): search, "+ Dodaj", the rows, the "⋯"
// menu and the three sheets. Every word and the order come from `_shared/categories/`; every write
// is a Server Action that calls a step-1.1 RPC, and what the database refused is said here as the
// action returned it. The page refreshes after a success, so the list is never patched by hand.
// The rows are grouped by colour group exactly as the category screen K1 groups them
// (`groupByColour`, package 6 AC2); within a group they keep this screen's own order.

// A row opens Transakcje filtered to its category (#191, audit F19), with the address Miesiąc's category
// lines use (`serialiseListQuery`, `kategoria=<id>`). The month is the one the row's own line describes
// (`categoryRowText`): an active row and the own-transfer row are told by the current month, so the
// list is that month alone (`zakres=miesiac`) and holds the rows the count states. An inactive row is
// told by the year ("nieaktywna · n w 2026"); Transakcje has no year range, and the current month alone
// would be empty for a category nobody uses any more, so it opens the stream (no `zakres`) at the
// current month, newest first, which reaches back over the whole year and beyond.
function transactionsHref(entry: CategoryEntry, month: string): string {
  return `/transakcje?${serialiseListQuery({
    month,
    filters: { ...NO_FILTERS, categories: [entry.id] },
    sort: "chronologicznie",
    oneMonth: entry.active,
  }).toString()}`;
}

type Sheet =
  | { kind: "add" }
  | { kind: "rename"; id: string }
  | { kind: "deactivate"; id: string; pairCount: number };

// 16 px, not 15: iOS zooms the page on focus below 16 px, and it stays zoomed after the field closes
// (package 6 AC1; the amount inputs, 2026-10-14; the add and rename fields, 2026-11-01).
const INPUT =
  "h-12 w-full rounded-control border border-line bg-surface px-(--space-14) t-field text-ink outline-none focus-visible:border-accent";

export function CategoryList({
  entries,
  month,
  year,
}: {
  entries: CategoryEntry[];
  month: string;
  year: number;
}) {
  const [query, setQuery] = useState("");
  // #229: `category_admin` `search` is sent once per search, when the box goes from empty to typed in.
  const searching = useRef(false);
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rowError, setRowError] = useState<string | null>(null);
  useUsageError(rowError);

  const [name, setName] = useState("");
  const [group, setGroup] = useState<string | null>(null);
  const [mode, setMode] = useState<"move" | "forget">("move");
  const [target, setTarget] = useState("");

  const folded = foldForSearch(query.trim());
  const shown = entries.filter((entry) => folded === "" || foldForSearch(entry.name).includes(folded));
  const groups = groupByColour(shown);
  // A row's place in the whole list, across groups: the last two rows open their menu upwards.
  const listed = groups.flatMap((group) => group.categories);
  const position = (id: string) => listed.findIndex((entry) => entry.id === id);
  const byId = (id: string) => entries.find((entry) => entry.id === id);

  function open(next: Sheet) {
    setError(null);
    setBusy(false);
    setMenuFor(null);
    setName(next.kind === "rename" ? (byId(next.id)?.name ?? "") : "");
    setGroup(null);
    setMode("move");
    setTarget("");
    setSheet(next);
  }

  function close() {
    setSheet(null);
    setError(null);
  }

  async function run(write: () => Promise<CategoryOutcome>, saved?: Record<string, unknown>) {
    const context = actionContext();
    setBusy(true);
    setError(null);
    let outcome: CategoryOutcome;
    try {
      outcome = await write();
    } catch {
      outcome = { ok: false, error: "Nie udało się zapisać — spróbuj ponownie" };
    }
    setBusy(false);
    if (outcome.ok) {
      if (saved !== undefined) trackAction("category_admin", saved, context);
      close();
    } else setError(outcome.error);
  }

  async function restore(id: string) {
    setMenuFor(null);
    setRowError(null);
    const context = actionContext();
    let outcome: CategoryOutcome;
    try {
      outcome = await restoreCategory({ id });
    } catch {
      outcome = { ok: false, error: "Nie udało się zapisać — spróbuj ponownie" };
    }
    if (!outcome.ok) setRowError(outcome.error);
    else trackAction("category_admin", { action: "restore" }, context);
  }

  function confirmAdd() {
    if (group === null) {
      setError("Wybierz grupę kolorów");
      return;
    }
    void run(() => addCategory({ name, colorGroup: group }), { action: "add" });
  }

  const currentSubject = sheet !== null && sheet.kind !== "add" ? byId(sheet.id) : undefined;
  // A refresh while the sheet is open must not replace the count the member agreed to forget.
  const subject = currentSubject !== undefined && sheet?.kind === "deactivate"
    ? { ...currentSubject, pairCount: sheet.pairCount }
    : currentSubject;
  // The category „Oznacz jako przelew własny” finds by its name keeps it (#215 T8); the action refuses too.
  const nameLocked = subject !== undefined && isOwnTransferActionCategory(subject);
  const moveTargets = entries.filter((entry) => entry.active && entry.id !== subject?.id);

  function confirmDeactivate() {
    if (subject === undefined) return;
    const moving = subject.pairCount > 0 && mode === "move";
    if (moving && target === "") {
      setError("Wybierz kategorię, do której przenieść");
      return;
    }
    // Forget only when the sheet offered "Zapomnij" and it was chosen; the no-pairs path never forgets.
    const forget = subject.pairCount > 0 && mode === "forget";
    void run(() => deactivateCategory({
      id: subject.id, moveTo: moving ? target : null, forget, expectedPairCount: subject.pairCount,
    }), { action: "deactivate", moved: moving });
  }

  return (
    <div>
      <div className="mt-3 grid grid-cols-[minmax(0,1fr)_auto] items-start gap-2">
        <Field kind="search"
          data-testid="kategorie-search"
          type="search"
          value={query}
          onChange={(event) => {
            const typed = event.target.value.trim() !== "";
            if (typed && !searching.current) trackAction("category_admin", { action: "search" });
            searching.current = typed;
            setQuery(event.target.value);
          }}
          placeholder="Szukaj kategorii"
          aria-label="Szukaj kategorii"
        />
        <Button
          type="button"
          data-testid="kategorie-add"
          onClick={() => open({ kind: "add" })}
        >
          + Dodaj
        </Button>
      </div>

      {rowError !== null && (
        <p data-testid="kategorie-row-error" role="alert" className="mt-3 t-caption font-semibold text-warning-ink">
          {rowError}
        </p>
      )}

      <div data-testid="kategorie-list" data-sections className="mt-5 flex flex-col gap-(--space-20)">
        {groups.map((group) => (
          <section
            key={group.slug}
            data-testid="kategorie-group"
            data-group={group.slug}
            aria-label={group.label}
            className="flex flex-col gap-2"
          >
            <h2 className="px-1 t-label uppercase text-ink-muted">{group.label}</h2>
            <ul className="flex flex-col gap-2">
              {group.categories.map((entry) => (
                <li
                  key={entry.id}
                  data-testid="kategoria-row"
                  data-category-id={entry.id}
                  data-active={entry.active}
                  // Only the row's content is dimmed when inactive: opacity on the <li> would dim its menu too.
                  className="relative"
                ><Card className="flex items-stretch pr-4"
                >
                    {/* The row's face is the link; the "⋯" button sits beside it, never inside (no nested
                      interactive elements), and the link takes the pressed look of a tappable row. */}
                    <Link
                      href={transactionsHref(entry, month)}
                      prefetch={false}
                      data-testid="kategoria-link"
                      className={`press flex min-w-0 flex-1 items-center gap-3 rounded-l-card py-3 pr-3 pl-4 focus-ring`}
                    >
                      <span
                        aria-hidden="true"
                        className={`size-3 shrink-0 rounded-full ${dotClass(toColorGroup(entry.colorGroup))} ${entry.active ? "" : "opacity-50"
                          }`}
                      />
                      <span className={`min-w-0 flex-1 ${entry.active ? "" : "opacity-50"}`}>
                        <span data-testid="kategoria-name" className="block truncate t-strong font-bold text-ink">
                          {entry.name}
                        </span>
                        <span data-testid="kategoria-text" className="block t-small text-ink-muted">
                          {categoryRowText(entry, month, year)}
                        </span>
                      </span>
                    </Link>
                    <Button
                      type="button"
                      data-testid="kategoria-menu-button"
                      aria-label={`Opcje: ${entry.name}`}
                      aria-haspopup="menu"
                      aria-expanded={menuFor === entry.id}
                      onClick={() => {
                        if (menuFor !== entry.id) trackAction("category_admin", { action: "menu_opened" });
                        setMenuFor(menuFor === entry.id ? null : entry.id);
                      }}
                      variant="text" className="-mr-2 size-11 shrink-0 self-center rounded-full! text-ink-muted!"
                    >
                      <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><IconGeometry name="ellipsis" /></svg>
                    </Button>
                    {menuFor === entry.id && (
                      <>
                        <Button
                          type="button"
                          aria-label="Zamknij menu"
                          tabIndex={-1}
                          onClick={() => setMenuFor(null)}
                          variant="text" className="fixed! inset-0 z-[45] cursor-default rounded-xs!"
                        />
                        <Card
                          role="menu"
                          data-testid="kategoria-menu"
                          // Above the tab bar (z-40), and opening upwards on the last two rows, so the bottom
                          // rows' items are never under the bar (job 4 step 1.2, verifier round 1).
                          className={`absolute ${position(entry.id) >= listed.length - 2 && position(entry.id) > 1 ? "bottom-12" : "top-12"} right-3 z-50 flex min-w-[160px] flex-col py-1 shadow-pop`}
                        >
                          <Button
                            type="button"
                            role="menuitem"
                            data-testid="kategoria-rename"
                            onClick={() => open({ kind: "rename", id: entry.id })}
                            variant="text" className="justify-start! px-4 py-3 text-left font-semibold! text-ink!"
                          >
                            Zmień nazwę
                          </Button>
                          {!entry.isOwnTransfer && entry.active && (
                            <Button
                              type="button"
                              role="menuitem"
                              data-testid="kategoria-deactivate"
                              onClick={() => open({ kind: "deactivate", id: entry.id, pairCount: entry.pairCount })}
                              variant="destructive-text" className="justify-start! px-4 py-3 text-left font-semibold!"
                            >
                              Dezaktywuj
                            </Button>
                          )}
                          {!entry.isOwnTransfer && !entry.active && (
                            <Button
                              type="button"
                              role="menuitem"
                              data-testid="kategoria-restore"
                              onClick={() => void restore(entry.id)}
                              variant="text" className="justify-start! px-4 py-3 text-left font-semibold! text-ink!"
                            >
                              Przywróć
                            </Button>
                          )}
                        </Card>
                      </>
                    )}
                  </Card></li>
              ))}
            </ul>
          </section>
        ))}
        {shown.length === 0 && (
          <p data-testid="kategorie-empty" className="px-1 py-4 t-body text-ink-muted">
            Brak kategorii pasujących do wyszukiwania
          </p>
        )}
      </div>

      {sheet?.kind === "add" && (
        <ConfirmSheet
          title="Nowa kategoria"
          confirmLabel="Dodaj"
          busyLabel="Dodaję…"
          busy={busy}
          error={error}
          onConfirm={confirmAdd}
          onClose={close}
        >
          <div data-testid="dodaj-sheet" className="flex flex-col gap-3">
            <Field
              label="Nazwa"
              data-testid="dodaj-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
            <fieldset className="flex flex-col gap-1">
              <legend className="mb-1 t-label uppercase text-ink-muted">Grupa kolorów</legend>
              <div className="grid grid-cols-3 gap-2">
                {COLOR_GROUP_LABELS.map(([slug, label]) => (
                  <Button
                    key={slug}
                    type="button"
                    data-testid="dodaj-swatch"
                    data-group={slug}
                    aria-pressed={group === slug}
                    onClick={() => setGroup(slug)}
                    variant="text" className={`min-h-11 rounded-control! px-2 t-caption! font-bold! ${tintClasses(
                      toColorGroup(slug),
                    )} ${group === slug ? "outline-2 outline-offset-1 outline-ink" : ""} focus-ring`}
                  >
                    {label}
                  </Button>
                ))}
              </div>
            </fieldset>
          </div>
        </ConfirmSheet>
      )}

      {sheet?.kind === "rename" && subject !== undefined && (
        <ConfirmSheet
          title="Zmień nazwę"
          confirmLabel="Zapisz"
          busyLabel="Zapisuję…"
          busy={busy}
          error={error}
          hideConfirm={nameLocked}
          onConfirm={() => void run(() => renameCategory({ id: subject.id, name }), { action: "rename" })}
          onClose={close}
        >
          <div data-testid="rename-sheet">
            <Field
              label="Nazwa"
              data-testid="rename-name"
              value={name}
              disabled={nameLocked}
              onChange={(event) => setName(event.target.value)}
            />
          </div>
          {nameLocked && (
            <p data-testid="rename-locked" className="t-caption text-ink-muted">
              {OWN_TRANSFER_NAME_LOCKED}
            </p>
          )}
        </ConfirmSheet>
      )}

      {sheet?.kind === "deactivate" && subject !== undefined && (
        <ConfirmSheet
          title={subject.pairCount > 0 ? pairsRememberLine(subject.pairCount) : deactivateQuestion(subject.name)}
          confirmLabel="Dezaktywuj"
          busyLabel="Dezaktywuję…"
          busy={busy}
          error={error}
          onConfirm={confirmDeactivate}
          onClose={close}
        >
          <div data-testid="dezaktywuj-sheet" className="flex flex-col gap-3">
            {subject.pairCount > 0 ? (
              <>
                <p className="t-small text-ink-muted">
                  {subject.name} zostanie dezaktywowana. Co zrobić z zapamiętanymi sprzedawcami?
                </p>
                <label className="flex items-center gap-2 t-body font-semibold text-ink">
                  <input
                    type="radio"
                    name="deactivate-mode"
                    data-testid="dezaktywuj-move"
                    checked={mode === "move"}
                    onChange={() => setMode("move")}
                  />
                  Przenieś do:
                </label>
                <select
                  data-testid="dezaktywuj-target"
                  aria-label="Przenieś do"
                  value={target}
                  disabled={mode !== "move"}
                  onChange={(event) => setTarget(event.target.value)}
                  className={`${INPUT} disabled:opacity-(--opacity-disabled)`}
                >
                  <option value="">Wybierz kategorię</option>
                  {moveTargets.map((entry) => (
                    <option key={entry.id} value={entry.id}>
                      {entry.name}
                    </option>
                  ))}
                </select>
                <label className="flex items-center gap-2 t-body font-semibold text-ink">
                  <input
                    type="radio"
                    name="deactivate-mode"
                    data-testid="dezaktywuj-forget"
                    checked={mode === "forget"}
                    onChange={() => setMode("forget")}
                  />
                  Zapomnij
                </label>
                {mode === "forget" && (
                  <p className="t-caption text-ink-muted">
                    Aplikacja zapyta ponownie o tych sprzedawców.
                  </p>
                )}
              </>
            ) : (
              <p className="t-small text-ink-muted">
                Przestanie być proponowana w wyborze kategorii; transakcje zachowają ją.
              </p>
            )}
          </div>
        </ConfirmSheet>
      )}
    </div>
  );
}
