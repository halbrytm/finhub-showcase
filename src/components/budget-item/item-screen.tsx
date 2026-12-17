"use client";

import Link from "@/components/nav-link";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { deleteItem, setItemRealised } from "@/app/(app)/budzet/actions";
import { dotClass, tintClasses } from "@/components/category-drawer/colours";
import { useNavigate } from "@/components/navigation-provider";
import { RowAmount } from "@/components/row-amount";
import { Button } from "@/components/standard/button";
import { Card } from "@/components/standard/card";
import { ExpandChevron, ExpandGroup, ExpandItem } from "@/components/standard/expand";
import { ProgressBar } from "@/components/standard/progress-bar";
import { Sheet, useSheetClose } from "@/components/standard/sheet";
import type { ChipTone, ItemScreen } from "@/lib/budget/item-screen";
import { MIXED_TEXT } from "@/lib/budget/item-screen";
import { actionContext, trackAction, useUsageError } from "@/lib/usage/actions";
import { SAVE_FAILED } from "@/lib/transakcje/outcome";
import { ItemIcon } from "./icons";
import { OpensFormLink } from "./opens-form-link";
import { DeleteConfirm } from "./item-form";

// B3 `wHHcY`, the item screen (task E2; spec §4.5, AC36–AC39; note `SJDMw`): „‹ Budżet” and „…” on top;
// a card with the kind and plan year, both statuses, the name, the category and the progress; the
// payments, each with what is pinned in its month; the refunds, each with what has come back; the
// pinned transactions, a list that folds; and the hint on how pinning is done. „Edytuj” opens the form
// (B4); „…” offers Edytuj and „Usuń pozycję”. Everything drawn is `buildItemScreen`'s; this file lays
// it out.
//
// Category colours (package 6 AC16; B3 `M8VKn`, `OaIBd`…, B3b `z6lJtu`, `l6eWG`…): the item's category is
// the details screen's category badge (`transakcje/[id]/details-screen.tsx`: tint, ink 13 px weight 500,
// radius 14, padding 6/11) with its group's 8 px dot before the name, 6 px apart (B3 `M8VKn`, B3b
// `z6lJtu`, B3c `ok93i`); each pinned row's meta reads „{date} · [pill]” („część podziału: [pill]” for
// a split piece), 6 px between the date and the pill (`OaIBd`), the same pill at the meta line's size
// (10.5 px weight 500, radius 10, padding 3/8, a 6 px dot 5 px from the name; `rJtpm`). The payments'
// heading on this screen is „Planowane płatności” (owner via /pm-cpo, 2026-10-28); the form's labels
// keep their names.
//
// Over plan and received inflows (package 6 AC17a, AC17b; frame B3c `cj7qO`, note `Bwxz7`): past the
// plan the bar spans the realised figure, the plan's share in the status colour (`cZaJV`) and the
// excess after it (`NDjC5`, alarm), the caption „przekroczono o” in the same red (`e77b2v`, 12 px,
// 500). With inflows (`knJ2G`, gap 8): a 1 px fill-muted line (`Gp3Yu`), then „wpłynęło …” (a *wpływ*:
// „wydano …”) on the left (`EXJTP`, 12 px, 400, ink-muted) and „saldo ±Y zł” on the right (`GkaoS`, 15 px, 600; the inflow
// colour when positive, ink otherwise).
//
// Package 6 (frame B3b `GrjWq`, note `oCulp`): at the screen's end, „Oznacz jako zrealizowaną” with its
// explanation line while the item is not *zrealizowana* (AC12), „Przywróć jako otwartą” while it is
// marked by hand (AC14); nothing when it is *zrealizowana* by its figures alone.

const SECTION_LABEL = "t-label text-ink-muted";

// Past the plan (package 6 AC17a, frame B3c `cj7qO`, note `Bwxz7`): a *wydatek*'s excess and its
// „przekroczono o” caption in alarm (B3c `NDjC5`, `e77b2v`; the red the budget month draws
// „przekroczono o” in, `miesiac/budzet/page.tsx`); a *wpływ*'s in the inflow colour (`accent`, as the
// month screen's „ponad plan”; B3c draws no *wpływ*). The bar is the ProgressBar primitive: its plan share
// keeps the status colour and its end segment is `alarm` for a wydatek, `accent` for a wpływ.
const EXCESS_TEXT: Record<"over" | "above", string> = { over: "text-alarm", above: "text-accent" };

const CHIP: Record<ChipTone, string> = {
  planowana: "bg-fill-muted text-ink-muted",
  w_trakcie: "bg-new-bg text-new-ink",
  zrealizowana: "bg-accent-soft text-accent",
  zalegla: "bg-warning-bg text-warning-ink",
};

export function ItemScreenView({
  itemId,
  screen,
  pinCount,
  realisation = "auto",
  backHref,
  editHref,
  hereHref,
}: {
  itemId: string;
  screen: ItemScreen;
  pinCount: number;
  /** `loadItemScreen`'s: `open` offers the mark, `hand` its removal, `auto` (or absent) neither. */
  realisation?: "open" | "auto" | "hand";
  backHref: string;
  editHref: string;
  /** This screen's own address; a pinned transaction's details put it in `wroc`, for their „‹ Pozycja”. */
  hereHref?: string;
}) {
  const navigate = useNavigate();
  const [menu, setMenu] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const { progress } = screen;
  const expense = screen.kind === "wydatek";

  async function remove() {
    if (deleting) return;
    const context = actionContext();
    setDeleting(true);
    setDeleteError(null);
    let outcome: Awaited<ReturnType<typeof deleteItem>>;
    try {
      outcome = await deleteItem({ itemId });
    } catch {
      outcome = { ok: false, reason: "save-failed" };
    }
    if (outcome.ok || outcome.reason === "not-found") {
      // #229: a plan corrected by deleting an item (not one that was already gone).
      if (outcome.ok) trackAction("budget_item_deleted", { from: "item_screen" }, context);
      navigate.replace(backHref);
      return;
    }
    setDeleting(false);
    setDeleteError(SAVE_FAILED);
  }

  return (
    <main className="flex flex-col">
      <div className="flex items-center justify-between px-3.5 pt-1.5 pb-2.5">
        <Link
          href={backHref}
          prefetch={false}
          data-track="flow-back"
          data-back
          className="press-text flex items-center gap-1 py-1 pr-3 t-field font-semibold text-ink focus-ring"
        >
          <ItemIcon name="chevron-left" size={20} />
          Budżet
        </Link>
        <button
          type="button"
          aria-label="Więcej działań"
          aria-haspopup="dialog"
          data-track="budget-item-menu"
          onClick={() => setMenu(true)}
          className="press flex size-11 items-center justify-center rounded-full text-ink-muted focus-ring"
        >
          <ItemIcon name="ellipsis" size={20} />
        </button>
      </div>

      <div data-sections className="flex flex-col gap-(--space-20) px-4 pt-0.5 pb-6">
        <Card role="region" aria-label="Pozycja" className="flex flex-col gap-2 px-[15px] py-3.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="flex items-center gap-1 rounded-sm bg-fill-muted px-[7px] py-0.5 t-meta font-bold text-ink-muted">
              <ItemIcon name={expense ? "arrow-up-right" : "arrow-down-left"} size={12} className={expense ? "text-ink-muted" : "text-accent"} />
              {screen.kindLabel}
            </span>
            {screen.chips.map((chip) => (
              <span key={chip.text} data-item-status className={`rounded-sm px-[7px] py-0.5 t-meta font-bold ${CHIP[chip.tone]}`}>
                {chip.text}
              </span>
            ))}
          </div>
          <h1 className="t-title break-words text-ink">{screen.name}</h1>
          <p
            data-item-category
            className={`flex max-w-full min-w-0 items-center gap-1.5 self-start rounded-card px-[11px] py-1.5 t-small font-semibold text-ink ${tintClasses(screen.categoryGroup)}`}
          >
            <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${dotClass(screen.categoryGroup)}`} />
            <span className="min-w-0 break-words">{screen.category}</span>
          </p>
          {progress === null ? (
            <p className="pt-1.5 t-caption text-ink-muted">{MIXED_TEXT}</p>
          ) : (
            <div data-item-progress className={`flex flex-col pt-1.5 ${progress.inflows === null ? "gap-1.5" : "gap-2"}`}>
              <div className="flex items-end justify-between gap-2">
                <span className="t-display whitespace-nowrap text-ink">{progress.realised}</span>
                <span className="t-small font-semibold whitespace-nowrap text-ink-muted">{progress.planned}</span>
              </div>
              <ProgressBar
                kind={progress.done ? "done" : "in-progress"}
                value={progress.beyond === null ? progress.fill : 1}
                max={progress.beyond === null ? 1 : progress.fill}
                excess={progress.beyond === "over" ? "expense" : progress.beyond === "above" ? "income" : undefined}
                label={screen.name}
              />
              <span
                data-item-caption={progress.beyond ?? undefined}
                className={`t-caption ${progress.beyond === null ? "text-ink-muted" : EXCESS_TEXT[progress.beyond]}`}
              >
                {progress.caption}
              </span>
              {progress.inflows !== null && (
                <>
                  <span aria-hidden="true" className="h-px w-full shrink-0 bg-line" />
                  <div data-item-inflows className="flex items-center justify-between gap-2">
                    <span className="min-w-0 t-caption font-normal text-ink-muted">{progress.inflows.received}</span>
                    <span
                      data-item-saldo={progress.inflows.saldoPositive ? "positive" : "other"}
                      className={`shrink-0 t-strong font-semibold whitespace-nowrap ${progress.inflows.saldoPositive ? "text-accent" : "text-ink"}`}
                    >
                      {progress.inflows.saldo}
                    </span>
                  </div>
                </>
              )}
            </div>
          )}
        </Card>

        <section aria-label="Planowane płatności" className="flex flex-col gap-(--space-8)">
          <SectionHeader title="PLANOWANE PŁATNOŚCI" editHref={editHref} />
          <Card className="px-3 py-0.5">
            <ul className="flex flex-col">
              {screen.payments.map((row) => (
                <li key={row.key} data-item-payment className="flex items-center gap-2 border-t border-line py-2.5 first:border-t-0">
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="t-small font-semibold text-ink">{row.label}</span>
                    {row.pinned !== null && <span className="t-meta text-ink-muted">{row.pinned}</span>}
                  </span>
                  <span className="shrink-0 t-small font-semibold whitespace-nowrap text-ink">{row.amount}</span>
                </li>
              ))}
            </ul>
          </Card>
        </section>

        {screen.refunds.length > 0 && (
          <section aria-label="Zwroty" className="flex flex-col gap-(--space-8)">
            <SectionHeader title="ZWROTY" editHref={editHref} />
            <Card className="px-3 py-0.5">
              <ul className="flex flex-col">
                {screen.refunds.map((row) => (
                  <li key={row.key} data-item-refund className="flex items-center gap-2 border-t border-line py-2.5 first:border-t-0">
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="t-small font-semibold text-ink">{row.label}</span>
                      {row.state !== null && (
                        <span className={`t-meta font-semibold ${row.state.tone === "warning" ? "text-warning-ink" : "text-ink-muted"}`}>
                          {row.state.text}
                        </span>
                      )}
                    </span>
                    <span className="shrink-0 t-small font-semibold whitespace-nowrap text-accent">{row.amount}</span>
                  </li>
                ))}
              </ul>
            </Card>
          </section>
        )}

        <section aria-label="Przypięte transakcje" className="flex flex-col gap-(--space-8)">
          <h2 className={SECTION_LABEL}>PRZYPIĘTE TRANSAKCJE · {screen.pieces.length}</h2>
          <Card className="flex flex-col px-3 py-0.5">
            {screen.pieces.length === 0 ? (
              <p className="py-3 t-small text-ink-muted">nic nie przypięto</p>
            ) : (
              <ExpandGroup>
                <ExpandItem
                  head={({ open, triggerProps }) => (
                    <button
                      {...triggerProps}
                      data-item-pieces-toggle
                      className="press-text flex w-full items-center gap-2 py-3 text-left focus-ring"
                    >
                      <span className="min-w-0 flex-1 t-small font-semibold text-accent">
                        {open ? "Zwiń listę" : "Rozwiń listę"}
                      </span>
                      <ExpandChevron className="text-accent" />
                    </button>
                  )}
                >
                  <ul className="flex flex-col">
                    {screen.pieces.map((piece) => (
                      <li key={piece.key} data-item-piece className="border-t border-line">
                        <Link
                          href={`/transakcje/${piece.transactionId}${hereHref === undefined ? "" : `?wroc=${encodeURIComponent(hereHref)}`}`}
                          prefetch={false}
                          className="press flex items-center gap-2 py-2.5 focus-ring"
                        >
                          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                            <span className="t-small font-semibold break-words text-ink">{piece.title}</span>
                            <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 t-meta text-ink-muted">
                              {piece.metaLead}
                              <span
                                data-item-piece-category={piece.category.colorGroup}
                                className={`flex max-w-full min-w-0 items-center gap-[5px] rounded-full px-2 py-[3px] font-semibold text-ink ${tintClasses(piece.category.colorGroup)}`}
                              >
                                <span aria-hidden="true" className={`size-1.5 shrink-0 rounded-full ${dotClass(piece.category.colorGroup)}`} />
                                <span className="min-w-0 break-words">{piece.category.name}</span>
                              </span>
                              {piece.metaTail}
                            </span>
                          </span>
                          <RowAmount amount={piece.amount} pending={piece.pending} className="t-small font-semibold" />
                          <ItemIcon name="chevron-right" size={16} className="shrink-0 text-ink-muted" />
                        </Link>
                      </li>
                    ))}
                  </ul>
                </ExpandItem>
              </ExpandGroup>
            )}
          </Card>
        </section>

        <p className="t-meta text-ink-muted">
          Przypinasz z ekranu transakcji (w podzielonej: wybraną część albo resztę) albo z zaznaczenia wielu — wtedy
          przypinają się tylko niepodzielone.
        </p>

        {realisation !== "auto" && <RealisedControl itemId={itemId} marked={realisation === "hand"} expense={expense} />}
      </div>

      {menu && (
        <ActionSheet
          editHref={editHref}
          onDelete={() => {
            setMenu(false);
            setConfirm(true);
          }}
          onClose={() => setMenu(false)}
        />
      )}
      {confirm && (
        <DeleteConfirm
          name={screen.name}
          pinCount={pinCount}
          busy={deleting}
          error={deleteError}
          onConfirm={() => void remove()}
          onClose={() => {
            setConfirm(false);
            setDeleteError(null);
          }}
        />
      )}
    </main>
  );
}

// B3b `osB8A`/`Bl2cH`: a white 46 px button, 15 px semibold, then the 11 px explanation (only under
// „Oznacz jako zrealizowaną”). The screen is drawn again from the server once the write is in.
function RealisedControl({ itemId, marked, expense }: { itemId: string; marked: boolean; expense: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [refreshing, startRefresh] = useTransition();
  const [error, setError] = useState<string | null>(null);
  useUsageError(error);

  async function toggle() {
    if (busy || refreshing) return;
    const context = actionContext();
    setBusy(true);
    setError(null);
    let outcome: Awaited<ReturnType<typeof setItemRealised>>;
    try {
      outcome = await setItemRealised({ itemId, realised: !marked });
    } catch {
      outcome = { ok: false, reason: "save-failed" };
    }
    setBusy(false);
    if (!outcome.ok) {
      setError(SAVE_FAILED);
      return;
    }
    trackAction("budget_item_realised", { on: !marked }, context);
    startRefresh(() => router.refresh());
  }

  return (
    <div className="flex flex-col gap-(--space-20)">
      {error !== null && (
        <p role="alert" className="rounded-control bg-warning-bg px-3 py-2 t-caption font-semibold text-warning-ink">
          {error}
        </p>
      )}
      <Button
        variant="secondary"
        data-item-realised={marked ? "reopen" : "mark"}
        data-track="budget-item-realised"
        disabled={busy || refreshing}
        onClick={() => void toggle()}
        className="w-full"
      >
        {marked ? "Przywróć jako otwartą" : "Oznacz jako zrealizowaną"}
      </Button>
      {!marked && (
        <p data-item-realised-note className="t-meta text-ink-muted">
          {expense ? "Gdy wiesz, że nic więcej tu nie wydasz." : "Gdy wiesz, że nic więcej tu nie wpłynie."} Pozycja przejdzie do Zrealizowanych i przestanie być zaległa; plan
          się nie zmienia. Możesz to cofnąć.
        </p>
      )}
    </div>
  );
}

function SectionHeader({ title, editHref }: { title: string; editHref: string }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <h2 className={SECTION_LABEL}>{title}</h2>
      <OpensFormLink
        href={editHref}
        prefetch={false}
        data-track="budget-item-edit"
        variant="text"
        className="py-1 pl-3"
      >
        Edytuj
      </OpensFormLink>
    </div>
  );
}

// „…” (note `SJDMw`): Edytuj · Usuń pozycję, in a Sheet. Delete is chosen inside the sheet, which then
// leaves by its own exit and only after that hands over to the confirmation (`onDelete`).
function ActionSheet({ editHref, onDelete, onClose }: { editHref: string; onDelete: () => void; onClose: () => void }) {
  const chosen = useRef<"delete" | null>(null);
  return (
    <Sheet title="Działania pozycji" hideTitle onClose={() => (chosen.current === "delete" ? onDelete() : onClose())}>
      <ActionLines
        editHref={editHref}
        onChooseDelete={() => {
          chosen.current = "delete";
        }}
      />
    </Sheet>
  );
}

function ActionLines({ editHref, onChooseDelete }: { editHref: string; onChooseDelete: () => void }) {
  const close = useSheetClose();
  return (
    <Card className="flex flex-col px-3">
      <OpensFormLink
        href={editHref}
        prefetch={false}
        data-track="budget-item-edit"
        className="press-text py-3 t-body font-semibold text-ink focus-ring"
      >
        Edytuj
      </OpensFormLink>
      <button
        type="button"
        data-track="budget-item-delete"
        onClick={() => {
          onChooseDelete();
          close();
        }}
        className="press-text border-t border-line py-3 text-left t-body font-semibold text-warning-ink focus-ring"
      >
        Usuń pozycję
      </button>
    </Card>
  );
}
