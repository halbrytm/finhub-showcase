"use client";

import { useRef, useState, type ReactNode } from "react";
import { TOAST_DWELL_MS, Toast, ToastCard, type ToastContent } from "@/components/standard/toast";

// The Toast primitive's demo (standard adoption, A.2), behind the build flag of the demo layout. Copy and
// values are the standard's own (`.ai/design/standard/project/components/Toast/preview.html`); invented
// words only. The first block draws resting cards side by side (`ToastCard`, no life of their own). The
// second runs the real toast: it rises in, stays 4 s, fades out and leaves; a second one replaces it in
// place; Cofnij holds the timer while the undo runs.

const NOOP = () => {};

const STATIC_STATES: { name: string; label: string; toast: ToastContent }[] = [
  { name: "icon-check", label: "Tick — kategoria", toast: { id: 1, message: "Zapisano kategorię Jedzenie.", icon: "check", onUndo: NOOP } },
  { name: "icon-eye", label: "Oko — widziane", toast: { id: 2, message: "Oznaczono jako widziane.", icon: "eye", onUndo: NOOP } },
  { name: "icon-pin", label: "Pinezka — przypięcie", toast: { id: 3, message: "Przypięto 3 transakcje do pozycji Czynsz.", icon: "pin" } },
  { name: "icon-zap", label: "Błyskawica — jednorazowe", toast: { id: 4, message: "Oznaczono 2 jako jednorazowe.", icon: "zap" } },
  { name: "icon-copy", label: "Kopia — plan", toast: { id: 5, message: "Skopiowano −1 200 zł na 3 miesiące (kwi–cze).", icon: "copy", onUndo: NOOP } },
  { name: "icon-trash", label: "Kosz — usunięcie", toast: { id: 6, message: "Usunięto wpis z 3 listopada.", icon: "trash-2", onUndo: NOOP } },
  { name: "no-icon", label: "Bez ikony — nie da się cofnąć", toast: { id: 7, message: "Pominięto 2 (podzielone)." } },
  { name: "with-undo", label: "Z Cofnij", toast: { id: 8, message: "Oznaczono jako widziane.", icon: "eye", onUndo: NOOP } },
  { name: "undoing", label: "Cofanie trwa — odliczanie wstrzymane", toast: { id: 9, message: "Oznaczono jako widziane.", icon: "eye", phase: "undoing", onUndo: NOOP } },
  {
    name: "failed",
    label: "Nieudane — z Ponów",
    toast: {
      id: 10,
      message: "Nie zapisano. Sprawdź połączenie.",
      phase: "failed",
      failedIcon: "wifi-off",
      retry: { track: "demo-retry", onRetry: NOOP },
    },
  },
];

const BUTTON = "press-text t-small rounded-full border border-card-line bg-surface px-3 py-1.5 font-semibold! text-accent focus-ring";
const SECTION_LABEL = "t-label uppercase text-ink-muted";
const NOTE = "t-meta text-ink-muted";

function State({ name, label, note, children }: { name: string; label: string; note?: string; children: ReactNode }) {
  return (
    <section data-demo-state={name} className="flex flex-col gap-2">
      <div className={SECTION_LABEL}>{label}</div>
      {children}
      {note !== undefined && <div className={NOTE}>{note}</div>}
    </section>
  );
}

// A stage that is the containing block of the toast, so the real toast, which is fixed to the viewport, is
// drawn inside the box that is shot: 70 px of tab bar below it, as on the phone.
function Stage({ children }: { children: ReactNode }) {
  return <div className="relative h-[176px] [transform:translateZ(0)] overflow-hidden rounded-card border border-card-line bg-canvas">{children}</div>;
}

// A live toast. `undoMs` > 0 makes Cofnij run an "undo" of that length in the `undoing` phase before it ends.
function Live({ name, label, note, replace, undoMs }: { name: string; label: string; note: string; replace?: boolean; undoMs?: number }) {
  const [toast, setToast] = useState<(ToastContent & { id: number }) | null>(null);
  const count = useRef(0);

  function show(message: string, icon: ToastContent["icon"]) {
    count.current += 1;
    const id = count.current;
    setToast({
      id,
      message,
      icon,
      phase: "idle",
      onUndo: () => {
        setToast((held) => (held?.id === id ? { ...held, phase: "undoing" } : held));
        window.setTimeout(() => setToast((held) => (held?.id === id ? null : held)), undoMs ?? 0);
      },
    });
  }

  return (
    <State name={name} label={label} note={note}>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={BUTTON} onClick={() => show("Oznaczono jako widziane.", "eye")}>
          Oznacz jako widziane
        </button>
        {replace === true && (
          <button type="button" className={BUTTON} onClick={() => show("Przypięto 3 transakcje do pozycji Czynsz.", "pin")}>
            Pokaż drugi nad pierwszym
          </button>
        )}
      </div>
      <Stage>
        <Toast toast={toast} onDone={(id) => setToast((held) => (held?.id === id ? null : held))} />
      </Stage>
    </State>
  );
}

export default function DemoPage() {
  return (
    <main data-standard-demo="toast" className="mx-auto flex w-full max-w-[390px] flex-col gap-5 px-4 py-6">
      <h1 className="t-title">Toast</h1>
      <p className={NOTE}>
        Komunikat mówi jednym zdaniem, co już się stało. Wjeżdża 12 px z dołu z rozjaśnieniem (350 ms, krzywa iOS), zostaje 4 s, znika w
        200 ms (ease-exit). Nowy komunikat zastępuje stary w miejscu. „Cofnij” zatrzymuje odliczanie.
      </p>

      {STATIC_STATES.map(({ name, label, toast }) => (
        <State key={name} name={name} label={label}>
          <ToastCard toast={toast} on />
        </State>
      ))}

      <Live name="enter" label="Wjazd, 4 s, zejście" note="Naciśnij i czekaj: wjeżdża, stoi 4 s, znika i sam się zdejmuje." />
      <Live
        name="replace"
        label="Zastąpienie"
        replace
        note="Drugi komunikat zastępuje pierwszy w miejscu; odliczanie zaczyna się od nowa."
      />
      <Live
        name="undo-pause"
        label="Cofanie wstrzymuje odliczanie"
        undoMs={TOAST_DWELL_MS * 1.5}
        note="„Cofnij” trzyma komunikat 6 s (dłużej niż 4 s), po czym go zdejmuje."
      />
    </main>
  );
}
