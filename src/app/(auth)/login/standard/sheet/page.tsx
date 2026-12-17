"use client";

import { useState } from "react";
import { ConfirmSheet } from "@/components/month-lock/confirm-sheet";
import { IconGeometry } from "@/components/icons";
import { useSheetClose } from "@/components/standard/sheet";

// Demo of the Sheet primitive (standard adoption, A.1). Each block is one state, named by
// `data-demo-state`; its button opens a ConfirmSheet. Invented content only. The page is a 404 unless
// the build carries the demo flag (`../layout.tsx`).

type Name = "plain" | "content" | "destructive" | "busy" | "error" | "field";

const TRIGGER =
  "press-accent t-strong flex min-h-12 w-full items-center justify-center rounded-card bg-accent text-white focus-ring";

// The primitive's own close path: a × inside the sheet, through `useSheetClose`, with a 44 px target.
function CloseX() {
  const close = useSheetClose();
  return (
    <button
      type="button"
      aria-label="Zamknij"
      data-demo-close-x
      onClick={close}
      className="press-text absolute top-[var(--space-4)] right-[var(--space-4)] flex size-11 items-center justify-center text-ink-muted focus-ring"
    >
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
        <IconGeometry name="x" />
      </svg>
    </button>
  );
}

function MissingList() {
  return (
    <ul aria-label="Czego brakuje" className="divide-y divide-line rounded-card bg-surface px-[var(--space-12)] py-[var(--space-2)]">
      {[
        { key: "a", title: "1 transakcja bez kategorii", note: "lista niżej — przypisz z tego ekranu" },
        { key: "b", title: "Stany ręczne nieaktualne: 1", note: "Gotówka" },
      ].map((item) => (
        <li key={item.key} className="flex items-center gap-[var(--space-10)] py-[11px]">
          <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-warning-bg text-warning-ink">
            <svg
              width="12"
              height="12"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="3"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <IconGeometry name="x" />
            </svg>
            <span className="sr-only">Brakuje</span>
          </span>
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="t-body font-semibold!">{item.title}</span>
            <span className="t-meta text-ink-muted">{item.note}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

export default function DemoPage() {
  const [open, setOpen] = useState<Name | null>(null);
  // The busy sheet opens busy and stays busy until its own demo button ends it: nothing else
  // dismisses it, which is the point of the state.
  const [busyDone, setBusyDone] = useState(false);
  const [note, setNote] = useState("");
  const close = () => setOpen(null);

  function trigger(name: Name, label: string) {
    return (
      <button
        type="button"
        data-demo-trigger={name}
        className={TRIGGER}
        onClick={(event) => {
          // Safari does not focus a button on a tap; the sheet gives focus back to what had it.
          event.currentTarget.focus();
          setBusyDone(false);
          setOpen(name);
        }}
      >
        {label}
      </button>
    );
  }

  return (
    <main data-standard-demo="sheet" className="mx-auto flex max-w-[390px] flex-col gap-[var(--space-12)] p-[var(--space-16)]">
      <div data-demo-state="plain">
        {trigger("plain", "Zwykłe potwierdzenie")}
        {open === "plain" && (
          <ConfirmSheet
            title="Odblokować wrzesień?"
            confirmLabel="Odblokuj"
            busyLabel="Odblokowuję…"
            busy={false}
            error={null}
            onConfirm={close}
            onClose={close}
          >
            <p className="t-small text-ink-muted">Odblokowanie zdejmuje tylko oznaczenie zamknięcia.</p>
          </ConfirmSheet>
        )}
      </div>

      <div data-demo-state="content">
        {trigger("content", "Z zawartością")}
        {open === "content" && (
          <ConfirmSheet
            title="Zamknąć sierpień mimo braków?"
            confirmLabel="Zamknij mimo to"
            busyLabel="Zamykam…"
            busy={false}
            error={null}
            onConfirm={close}
            onClose={close}
          >
            <CloseX />
            <MissingList />
          </ConfirmSheet>
        )}
      </div>

      <div data-demo-state="destructive">
        {trigger("destructive", "Destrukcyjne")}
        {open === "destructive" && (
          <ConfirmSheet
            title="Usunąć ten stan?"
            confirmLabel="Usuń"
            busyLabel="Usuwam…"
            busy={false}
            error={null}
            destructive
            onConfirm={close}
            onClose={close}
          >
            <p className="t-small text-ink-muted">Po usunięciu zostanie przycisk „Cofnij”.</p>
          </ConfirmSheet>
        )}
      </div>

      <div data-demo-state="busy">
        {trigger("busy", "W trakcie akcji")}
        {open === "busy" && (
          <ConfirmSheet
            title="Zamknąć sierpień mimo braków?"
            confirmLabel="Zamknij mimo to"
            busyLabel="Zamykam…"
            busy={!busyDone}
            error={null}
            onConfirm={close}
            onClose={close}
          >
            <p className="t-small text-ink-muted">Akcja trwa, więc nic nie zamyka arkusza.</p>
            {!busyDone && (
              <button
                type="button"
                data-demo-end-busy
                onClick={() => setBusyDone(true)}
                className="press-text t-body flex min-h-11 items-center justify-center font-bold! text-accent focus-ring"
              >
                Zakończ akcję (demo)
              </button>
            )}
          </ConfirmSheet>
        )}
      </div>

      <div data-demo-state="error">
        {trigger("error", "Z błędem")}
        {open === "error" && (
          <ConfirmSheet
            title="Odblokować wrzesień?"
            confirmLabel="Odblokuj"
            busyLabel="Odblokowuję…"
            busy={false}
            error="Nie udało się zapisać — spróbuj ponownie"
            onConfirm={close}
            onClose={close}
          >
            <p className="t-small text-ink-muted">Odblokowanie zdejmuje tylko oznaczenie zamknięcia.</p>
          </ConfirmSheet>
        )}
      </div>

      <div data-demo-state="field">
        {trigger("field", "Z polem tekstowym")}
        {open === "field" && (
          <ConfirmSheet
            title="Zmienić nazwę?"
            confirmLabel="Zapisz"
            busyLabel="Zapisuję…"
            busy={false}
            error={null}
            onConfirm={close}
            onClose={close}
          >
            <label className="flex flex-col gap-[var(--space-6)]">
              <span className="t-label text-ink-muted uppercase">Nazwa</span>
              <input
                type="text"
                value={note}
                onChange={(event) => setNote(event.target.value)}
                className="t-field rounded-control border border-line bg-surface px-[var(--space-12)] py-[var(--space-10)] text-ink outline-none focus-ring"
              />
            </label>
          </ConfirmSheet>
        )}
      </div>
    </main>
  );
}
