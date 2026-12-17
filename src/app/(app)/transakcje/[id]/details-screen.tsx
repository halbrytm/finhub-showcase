"use client";

import { IconGeometry } from "@/components/icons";

import { actionContext, elapsed, trackAction, useUsageError } from "@/lib/usage/actions";
import { rowContext } from "@/lib/usage/transaction";
import Link from "@/components/nav-link";
import { useNavigate } from "@/components/navigation-provider";
import { useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { noteReturn } from "@/lib/place-memory";
import { readNotice, spendNotice } from "@/lib/one-off-notice";
import { tintClasses } from "@/components/category-drawer/colours";
import { useCategoryDrawer } from "@/components/category-drawer/provider";
import { Button } from "@/components/standard/button";
import { Card } from "@/components/standard/card";
import { Switch } from "@/components/standard/switch";
import { Toast } from "@/components/standard/toast";
import { LINE_BASE, PressedLayer } from "@/components/pressed-layer";
import { BudgetSection } from "./budget-section";
import { CashName } from "./cash-name";
import { CommentCard } from "./comment-card";
import { CzesciCard, SplitIcon } from "./czesci-card";
import { CzesciEditor, editorOrigin } from "./czesci-editor";
import { breakPair, linkPair, setExcluded } from "@/app/(app)/transakcje/actions";
import type { BudgetSectionView } from "@/lib/budget/pin-outcome";
import type { CzesciEditorData } from "@/lib/transakcje/czesci-view";
import type { PairPartnerView } from "@/lib/pairs/details";
import type { DetailsView } from "@/lib/transakcje/details";
import { PENDING_NOTE } from "@/lib/transakcje/view";
import { SAVE_FAILED, type ExcludeOutcome } from "@/lib/transakcje/outcome";
import type { PairOutcome } from "@/lib/pairs/write";

// The details screen (job 2, spec §4.4, frame 10): the top card, KATEGORIA (or, for a split transaction, the CZĘŚCI
// card, `czesci-card.tsx`), KOMENTARZ (moved up 2026-10-15),
// OPIS Z BANKU and USTAWIENIA, and the "…" of a cash entry, whose name is also edited in place in the
// top card (#143, `cash-name.tsx`). It is drawn inside the same drawer
// provider as the lists, so the category drawer is the one the lists use: "Zmień" opens it. The
// comment is edited in place (`comment-card.tsx`), not in the comment drawer, which stays for the
// list's gesture. A closed month is no different.
//
// Edit mode of the split (CZĘŚCI spec 2026-11-09 §4.2) is `?edycja=czesci` in the address (AC20, AC21): the CZĘŚCI card,
// or for an unsplit transaction the KATEGORIA card (CZ7), is then the editor (`czesci-editor.tsx`), and while it is open
// the header „…”, the whole comment's edit, „Połącz” and „Ignoruj w rozliczeniach” are inactive (AC42) and the BUDŻET
// section of an unsplit transaction is not drawn (AC49).
//
// Nothing here decides anything. What the screen shows is `loadDetails`'s; the switch asks the
// database (`set_excluded`), and a refusal is shown.

const SECTION_LABEL = "t-label text-ink-muted uppercase";

export function DetailsScreen({
  details,
  budget = null,
  editor = null,
  backHref,
  backLabel,
}: {
  details: DetailsView;
  /** The BUDŻET {rok} section (E3, frames B5–B6); `null` when it is not drawn (no piece qualifies or
   * carries a mark, AC34). */
  budget?: BudgetSectionView | null;
  /** What the split editor needs; the page reads it only when the address asks for edit mode, so `null` otherwise. */
  editor?: CzesciEditorData | null;
  backHref: string;
  backLabel: string;
}) {
  const drawer = useCategoryDrawer();
  const navigate = useNavigate();
  const params = useSearchParams();
  // Edit mode: the address asks for it and the page has read what the editor needs.
  const editing = editor !== null && params.get("edycja") === "czesci";
  // The comment this member just saved is drawn at once, through the provider's patches.
  const row = drawer.apply(details.row);
  const [menuOpen, setMenuOpen] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  // „Rozłącz" has no dialog (S16): it breaks at once and the toast offers „Cofnij", which links the
  // same two rows again. The toast is this screen's own: it must outlive the refresh the break causes.
  const [pairBusy, setPairBusy] = useState(false);
  const [pairError, setPairError] = useState<string | null>(null);
  useUsageError(pairError);
  const [toast, setToast] = useState<{
    id: number;
    otherId: string;
    at: number;
    phase: "idle" | "undoing" | "failed";
    failure: string;
  } | null>(null);
  const toastCount = useRef(0);

  // A notice the previous screen left for this one (`one-off-notice.ts`): „Nowa pozycja z tej
  // transakcji” saved and pinned (frame B7 note `GfYNk`). Shown once, for four seconds, in the app's
  // success toast with the pin a pin's toast carries (frame B8b) and no Cofnij. Read as the screen
  // mounts, spent once it has.
  const noticePath = `/transakcje/${details.row.id}`;
  const [notice, setNotice] = useState(() => readNotice(noticePath));
  useEffect(() => {
    spendNotice(noticePath);
  }, [noticePath]);

  async function unlink() {
    if (pairBusy) return;
    // #229: Rozłącz is measured when it is tapped, with the row's context; the undo is `undo_used` `unpair`.
    trackAction("detail_action", { action: "unpair", ...rowContext(row) });
    setPairBusy(true);
    setPairError(null);
    let outcome: PairOutcome;
    try {
      outcome = await breakPair({ transactionId: row.id });
    } catch {
      outcome = { ok: false, error: SAVE_FAILED };
    }
    setPairBusy(false);
    if (outcome.ok) {
      toastCount.current += 1;
      // The unlink toast takes the notice's place for good: a Cofnij that succeeds must not bring it back.
      setNotice(null);
      setToast({ id: toastCount.current, otherId: outcome.otherId, at: performance.now(), phase: "idle", failure: SAVE_FAILED });
    } else {
      setPairError(outcome.error);
    }
  }

  async function undoUnlink() {
    if (toast === null || toast.phase !== "idle") return;
    const { id, otherId } = toast;
    setToast({ ...toast, phase: "undoing" });
    trackAction("undo_used", { action: "unpair", seconds_after: Math.floor(elapsed(toast.at) / 1000), ...rowContext(row) });
    let outcome: PairOutcome;
    try {
      outcome = await linkPair({ transactionId: row.id, otherId });
    } catch {
      outcome = { ok: false, error: SAVE_FAILED };
    }
    if (outcome.ok) setToast((held) => (held?.id === id ? null : held));
    else setToast((held) => (held?.id === id ? { ...held, phase: "failed", failure: outcome.error } : held));
  }

  // The picker of „Połącz" (frame T6) comes back to this screen, and this screen back to where it
  // was opened from.
  const polaczHref = `/transakcje/${row.id}/polacz?wroc=${encodeURIComponent(backHref)}`;
  // „Edytuj" and „Podziel na kategorie" open this screen in edit mode: the same address with `edycja=czesci`, whatever
  // else it carries (`wroc`) kept.
  // What the editor opens on: the transaction as stored.
  const origin = editorOrigin(details, budget);
  const editHref = (() => {
    const next = new URLSearchParams(params.toString());
    next.set("edycja", "czesci");
    next.delete("otworz");
    return `/transakcje/${row.id}?${next.toString()}`;
  })();
  const showMenu = row.cash !== null || details.pair.kind === "menu";

  useEffect(() => {
    if (!menuOpen) return;
    const close = (event: PointerEvent) => {
      if (!menu.current?.contains(event.target as Node)) setMenuOpen(false);
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [menuOpen]);

  // „Edytuj" and „Usuń" open the cash screen (`/transakcje/<id>/edytuj`); this screen's own address
  // goes along in `wroc`, so that „‹" and a save come back here, and a deletion goes to the list.
  function openCash(deleting: boolean) {
    const here = `${window.location.pathname}${window.location.search}`;
    navigate.push(
      `/transakcje/${row.id}/edytuj?wroc=${encodeURIComponent(here)}${deleting ? "&usun=1" : ""}`,
    );
    trackAction("detail_action", { action: deleting ? "cash_delete_open" : "edit_open", ...rowContext(row) });
  }

  return (
    <>
      <main data-sections className="flex flex-col gap-(--space-20) px-4 pt-1 pb-6">
        <div className="flex items-center justify-between">
          <Link
            href={backHref}
            // The screen it goes back to comes back to its place (#117).
            onNavigate={() => noteReturn(backHref)}
            data-back
            className={`press-text t-field flex items-center gap-1 py-2 pr-3 font-semibold text-ink focus-ring`}
          >
            <svg
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <IconGeometry name="chevron-left" />
            </svg>
            {backLabel}
          </Link>
          {showMenu && (
            <div ref={menu} className="relative">
              <button
                type="button"
                aria-label="Więcej"
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                disabled={editing}
                onClick={() => {
                  // #229: the kebab opened (closing it is not measured).
                  if (!menuOpen) trackAction("detail_action", { action: "menu_opened", ...rowContext(row) });
                  setMenuOpen((open) => !open);
                }}
                className={`press flex size-11 items-center justify-center rounded-full text-ink focus-ring disabled:opacity-(--opacity-disabled)`}
              >
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <IconGeometry name="ellipsis" />
                </svg>
              </button>
              {menuOpen && !editing && (
                <div
                  role="menu"
                  className="absolute top-full right-0 z-30 flex min-w-[140px] flex-col overflow-hidden rounded-card border border-card-line bg-surface shadow-pop"
                >
                  {row.cash !== null ? (
                    <>
                      <button
                        type="button"
                        role="menuitem"
                        data-track="detail-cash-edit"
                        onClick={() => {
                          setMenuOpen(false);
                          openCash(false);
                        }}
                        className={`press t-body px-4 py-3 text-left font-semibold text-ink focus-ring`}
                      >
                        Edytuj
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setMenuOpen(false);
                          openCash(true);
                        }}
                        className={`press t-body border-t border-line px-4 py-3 text-left font-semibold text-warning-ink focus-ring`}
                      >
                        Usuń
                      </button>
                    </>
                  ) : (
                    <Link
                      href={polaczHref}
                      data-track="detail-pair"
                      usage={{ name: "detail_action", props: { action: "pair_open", ...rowContext(row) } }}
                      role="menuitem"
                      onClick={() => setMenuOpen(false)}
                      className={`press t-body px-4 py-3 text-left font-semibold text-ink focus-ring`}
                    >
                      Połącz
                    </Link>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        <Card
          role="region"
          aria-label="Transakcja"
          className="flex flex-col gap-1 px-4 py-3.5"
        >
          <div data-details-amount className="t-hero copyable break-words text-ink">
            {row.amount}
          </div>
          {row.pending && (
            <div data-details-pending className="t-small text-ink-muted">
              {PENDING_NOTE}
            </div>
          )}
          {row.cash !== null ? (
            // A cash entry's name is edited here, in place (#143, G1); a bank row's is the bank's.
            <CashName row={row} />
          ) : (
            <div data-details-title className="t-headline break-words text-ink">
              {row.title}
            </div>
          )}
          {details.merchantSource !== null && (
            <div data-details-merchant-source className="t-small text-ink-muted">
              {details.merchantSource}
            </div>
          )}
          <div data-details-date className="t-small text-ink-muted">
            {details.dateText} · {row.accountName}
          </div>
        </Card>

        {details.pair.kind === "paired" && (
          <section aria-label="Przelew własny" data-pair-section="paired" className="flex flex-col gap-2">
            <h2 className={SECTION_LABEL}>Przelew własny</h2>
            <Card className="flex flex-col px-3.5 py-0">
              <PartnerLink partner={details.pair.partner} backHref={backHref} />
              <div className="flex items-center justify-between gap-3 border-t border-line py-3">
                <span data-pair-note className="t-small text-ink-muted">
                  {details.pair.manual ? "Połączone ręcznie" : "Połączone automatycznie"} · nie liczy się do sum
                </span>
                <Button
                  variant="destructive-text"
                  data-pair-break
                  disabled={pairBusy}
                  onClick={() => void unlink()}
                  className="py-1"
                >
                  Rozłącz
                </Button>
              </div>
            </Card>
            {pairError !== null && (
              <p role="alert" className="t-caption rounded-control bg-warning-bg px-3 py-2 font-semibold text-warning-ink">
                {pairError}
              </p>
            )}
          </section>
        )}

        {details.pair.kind === "offer" && (
          <section aria-label="Przelew własny" data-pair-section="offer" className="flex flex-col gap-2">
            <h2 className={SECTION_LABEL}>Przelew własny</h2>
            <Card className="flex flex-col gap-3 px-3.5 py-3.5">
              <p className="t-body text-ink-muted">
                Brak drugiej strony. Jeśli to przelew między Twoimi kontami, połącz go z{" "}
                {row.amount.startsWith("+") ? "wydatkiem" : "wpływem"} na drugim koncie.
              </p>
              {editing ? (
                // Inactive while the split editor is open (AC42): the same button, with no address to go to.
                <Button variant="outline" disabled data-pair-connect className="w-full">
                  <SwapIcon />
                  Połącz z drugą stroną
                </Button>
              ) : (
                <Button
                  variant="outline"
                  href={polaczHref}
                  data-track="detail-pair"
                  usage={{ name: "detail_action", props: { action: "pair_open", ...rowContext(row) } }}
                  data-pair-connect
                  className="w-full"
                >
                  <SwapIcon />
                  Połącz z drugą stroną
                </Button>
              )}
            </Card>
          </section>
        )}

        {details.split !== null ? (
          <CzesciCard
            transactionId={row.id}
            split={details.split}
            budget={budget}
            usageContext={rowContext(row)}
            backHref={backHref}
            editHref={editHref}
            editing={editing ? { data: editor, origin, currency: details.splitBasis.currency } : null}
          />
        ) : editing ? (
          // CZ7: the KATEGORIA card is the same editor, the whole amount in the remainder.
          <CzesciEditor
            transactionId={row.id}
            label="Kategoria"
            origin={origin}
            currency={details.splitBasis.currency}
            editor={editor}
            usageContext={rowContext(row)}
            backHref={backHref}
          />
        ) : (
          <section aria-label="Kategoria" className="flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <h2 className={SECTION_LABEL}>Kategoria</h2>
              <Button variant="text" data-track="detail-category" onClick={() => drawer.open(row)} className="py-1">
                Zmień
              </Button>
            </div>
            <Card className="flex flex-col gap-3 px-3.5 py-3">
              <div className="flex items-center gap-2">
                {/* The badge opens the drawer too, as „Zmień” does (frame P1 „Badge”: a pill with a chevron). */}
                <button
                  type="button"
                  data-track="detail-category"
                  data-category-badge
                  onClick={() => drawer.open(row)}
                  className={`press t-small flex max-w-full min-w-0 shrink-0 items-center gap-[5px] rounded-card px-[11px] py-1.5 text-left font-semibold text-ink ${tintClasses(row.categoryName === null || row.colorGroup === null ? "nieskat" : row.colorGroup)} focus-ring`}
                >
                  <span className="min-w-0 break-words">{row.categoryName === null || row.colorGroup === null ? "Bez kategorii" : row.categoryName}</span>
                  <ChevronDownIcon />
                </button>
                {/* R08, frames C1/C2: the provenance shares the badge's row, right-aligned and small. The badge
                    keeps its width first (shrink-0, capped at the row); the provenance truncates. */}
                {details.provenance !== null && (
                  <p
                    data-provenance
                    className="t-meta ml-auto min-w-0 truncate text-right text-ink-muted"
                  >
                    {details.provenance}
                  </p>
                )}
              </div>
              {details.canSplit && (
                <Link
                  href={editHref}
                  data-track="detail-split"
                  usage={{ name: "detail_action", props: { action: "split_open", ...rowContext(row) } }}
                  data-split-entry
                  className={`${LINE_BASE} t-body flex items-center gap-2 border-t border-line pt-3 font-semibold text-accent focus-ring`}
                >
                  <PressedLayer />
                  <SplitIcon size={16} />
                  <span className="min-w-0 flex-1">Podziel na kategorie</span>
                  <svg
                    width="16"
                    height="16"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className="shrink-0 text-ink-muted"
                    aria-hidden="true"
                  >
                    <IconGeometry name="chevron-right" />
                  </svg>
                </Link>
              )}
            </Card>
          </section>
        )}

        {/* Komentarz right under the category: the two most frequent actions (owner, 2026-10-15; C1/C2 note kRIR0). */}
        <section aria-label="Komentarz" className="flex flex-col gap-2">
          <h2 className={SECTION_LABEL}>Komentarz</h2>
          {/* Inactive while the split editor is open (AC42), drawn at `--opacity-disabled` (/pm-cpo, 2026-11-09). */}
          <div inert={editing} className={editing ? "opacity-(--opacity-disabled)" : undefined}>
            <CommentCard row={row} />
          </div>
        </section>

        {/* BUDŻET {rok} (E3, frame B5 note z8S5P: „pod kategorią”). Komentarz keeps its place right under
            the category (owner, 2026-10-15), which the frames predate; BUDŻET follows it, before OPIS Z
            BANKU, as in the frames. */}
        {budget !== null && details.split === null && !editing && <BudgetSection transactionId={row.id} usageContext={rowContext(row)} budget={budget} backHref={backHref} onCategorise={() => drawer.open(row)} />}

        {(details.bankDescription !== null || details.counterparty !== null) && (
          <section aria-label="Opis z banku" className="flex flex-col gap-2">
            <h2 className={SECTION_LABEL}>Opis z banku</h2>
            <Card className="flex flex-col gap-3 px-3.5 py-3">
              {details.bankDescription !== null && (
                <p data-bank-description className="t-body copyable break-words whitespace-pre-wrap text-ink">
                  {details.bankDescription}
                </p>
              )}
              {details.counterparty !== null && (
                <p
                  data-counterparty
                  className="t-small border-t border-line pt-3 text-ink-muted"
                >
                  Kontrahent od banku:{" "}
                  <span className="font-bold break-words text-ink">{details.counterparty}</span>
                </p>
              )}
            </Card>
          </section>
        )}

        <section aria-label="Ustawienia" className="flex flex-col gap-2">
          <h2 className={SECTION_LABEL}>Ustawienia</h2>
          <ExcludeSwitch
            // A fresh switch whenever the server's value changes (after a refresh).
            key={String(details.excluded)}
            transactionId={row.id}
            usageContext={rowContext(row)}
            initial={details.excluded}
            locked={editing}
            subline="Usuwa tę jedną transakcję ze wszystkich sum"
          />
        </section>

      </main>
      <Toast
        toast={
          toast !== null
            ? {
                id: toast.id,
                message: toast.phase === "failed" ? toast.failure : "Rozłączono przelew własny",
                phase: toast.phase,
                icon: "check",
                onUndo: () => void undoUnlink(),
              }
            : notice !== null
              ? { id: "notice", message: notice, icon: "pin" }
              : null
        }
        onDone={(id) => {
          if (typeof id === "number") setToast((held) => (held?.id === id ? null : held));
          else setNotice(null);
        }}
      />
    </>
  );
}

/** Frame P1 „Rozwin”: lucide chevron-down, 13 pt, the muted ink. */
function ChevronDownIcon() {
  return (
    <svg aria-hidden="true" width={13} height={13} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" className="shrink-0 text-ink-muted">
      <IconGeometry name="chevron-down" />
    </svg>
  );
}

function SwapIcon() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <IconGeometry name="arrow-right-left" />
    </svg>
  );
}

// The other side of the pair, as a link to its own details (AC31, frame T4).
function PartnerLink({ partner, backHref }: { partner: PairPartnerView; backHref: string }) {
  return (
    <Link
      href={`/transakcje/${partner.id}?wroc=${encodeURIComponent(backHref)}`}
      prefetch={false}
      data-pair-partner
      className={`${LINE_BASE} flex items-center gap-3 py-3 focus-ring`}
    >
      <PressedLayer />
      <span className="flex size-11 shrink-0 items-center justify-center rounded-control bg-fill-muted text-ink-muted">
        <SwapIcon />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="t-body font-semibold break-words text-ink">{partner.accountName}</span>
        <span className="t-caption break-words text-ink-muted">
          {partner.title} · {partner.date} · <span className="whitespace-nowrap">{partner.amount}</span>
        </span>
      </span>
      <svg
        width="16"
        height="16"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="shrink-0 text-ink-muted"
        aria-hidden="true"
      >
        <IconGeometry name="chevron-right" />
      </svg>
    </Link>
  );
}

// "Ignoruj w rozliczeniach" (D31): a switch, off by default. It writes through `set_excluded`; a
// refusal is shown instead of swallowed (AC26). The value only moves once the database has said yes.
function ExcludeSwitch({
  transactionId,
  usageContext,
  initial,
  locked,
  subline,
}: {
  transactionId: string;
  /** §2 „Transaction context" of the row, for `detail_action`. */
  usageContext: Record<string, string | boolean>;
  initial: boolean;
  /** Inactive while the split editor is open (AC42). */
  locked: boolean;
  subline: ReactNode;
}) {
  const [on, setOn] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useUsageError(error);

  async function toggle() {
    if (busy) return;
    const context = actionContext();
    setBusy(true);
    setError(null);
    let outcome: ExcludeOutcome;
    try {
      outcome = await setExcluded({ transactionId, excluded: !on });
    } catch {
      outcome = { ok: false, error: SAVE_FAILED };
    }
    setBusy(false);
    if (outcome.ok) {
      setOn(outcome.excluded);
      trackAction("detail_action", { action: "ignore_toggle", ...usageContext }, context);
    }
    else setError(outcome.error);
  }

  return (
    <Card className="flex flex-col gap-2 px-3.5 py-3">
      <div className="flex items-center justify-between gap-4">
        <div className="flex min-w-0 flex-col gap-0.5">
          <span id="exclude-label" className="t-strong text-ink">
            Ignoruj w rozliczeniach
          </span>
          <span className="t-small text-ink-muted">{subline}</span>
        </div>
        <Switch
          checked={on}
          data-track="detail-ignore"
          aria-labelledby="exclude-label"
          disabled={busy || locked}
          onCheckedChange={() => void toggle()}
        />
      </div>
      {error !== null && (
        <p role="alert" className="t-caption rounded-control bg-warning-bg px-3 py-2 font-semibold text-warning-ink">
          {error}
        </p>
      )}
    </Card>
  );
}
