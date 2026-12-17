"use client";

import { useState, type ReactNode } from "react";
import { Segmented } from "@/components/standard/segmented";
import { Switch } from "@/components/standard/switch";

// Demo of Switch and Segmented (standard adoption, A.4), behind the build flag of the demo layout.
// Values and copy are the standard's own: .ai/design/standard/project/components/Controls/preview.html.
// No routing: the route case of AC34 is shown with two buttons that mount a fresh control.

const VIEWS = [
  { value: "flow", label: "Przepływ" },
  { value: "budget", label: "Budżet" },
] as const;
type View = (typeof VIEWS)[number]["value"];

const THREE = [
  { value: "all", label: "Wszystkie" },
  { value: "new", label: "Nowe" },
  { value: "done", label: "Zrobione" },
] as const;
type Three = (typeof THREE)[number]["value"];

const SECTION_LABEL = "t-label uppercase text-ink-muted";
const NOTE = "t-meta text-ink-muted";
const BUTTON = "press t-small rounded-full border border-card-line bg-surface px-3 py-1.5 font-semibold text-accent focus-ring";

function State({ name, label, note, children }: { name: string; label: string; note?: string; children: ReactNode }) {
  return (
    <section data-demo-state={name} className="flex flex-col gap-3">
      <div className={SECTION_LABEL}>{label}</div>
      {children}
      {note !== undefined && <div className={NOTE}>{note}</div>}
    </section>
  );
}

function SwitchRow({ label, checked, onCheckedChange, disabled }: { label: string; checked: boolean; onCheckedChange?: (next: boolean) => void; disabled?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="t-body font-semibold">{label}</span>
      <Switch aria-label={label} checked={checked} onCheckedChange={onCheckedChange} disabled={disabled} />
    </div>
  );
}

export default function DemoPage() {
  const [toggled, setToggled] = useState(false);
  const [view, setView] = useState<View>("flow");
  const [three, setThree] = useState<Three>("all");
  // The route case: each button mounts a new control (a new `key`), as a new page would.
  const [mount, setMount] = useState<{ key: number; value: View; from?: View }>({ key: 0, value: "flow" });

  return (
    <main data-standard-demo="controls" className="mx-auto flex max-w-[390px] flex-col gap-5 p-4">
      <State name="switch-off" label="Przełącznik · wyłączony">
        <SwitchRow label="Ignoruj w rozliczeniach" checked={false} />
      </State>

      <State name="switch-on" label="Przełącznik · włączony">
        <SwitchRow label="Ignoruj w rozliczeniach" checked />
      </State>

      <State name="switch-disabled" label="Przełącznik · wyłączony do użytku">
        <SwitchRow label="Ignoruj w rozliczeniach" checked={false} disabled />
        <SwitchRow label="Ignoruj w rozliczeniach" checked disabled />
      </State>

      <State
        name="switch-toggle"
        label="Przełącznik · kliknij"
        note="Kciuk przesuwa się w 350 ms (krzywa iOS), kolor zmienia się w 200 ms."
      >
        <SwitchRow label="Ignoruj w rozliczeniach" checked={toggled} onCheckedChange={setToggled} />
      </State>

      <State
        name="segmented"
        label="Przełącznik segmentowy · kliknij"
        note="Tło wybranego segmentu przesuwa się w 350 ms. Strzałki też zmieniają wybór."
      >
        <Segmented aria-label="Widok miesiąca" options={VIEWS} value={view} onChange={setView} />
      </State>

      <State name="segmented-three" label="Przełącznik segmentowy · trzy segmenty">
        <Segmented aria-label="Filtr pozycji" options={THREE} value={three} onChange={setThree} />
      </State>

      <State
        name="segmented-from"
        label="Przełącznik segmentowy · nowa strona"
        note="Nowa strona montuje przełącznik z tłem przy poprzednim segmencie, a potem tło się przesuwa."
      >
        <Segmented
          key={mount.key}
          aria-label="Widok miesiąca po przejściu"
          options={VIEWS}
          value={mount.value}
          from={mount.from}
          onChange={(next) => setMount((held) => ({ key: held.key, value: next }))}
        />
        <div className="flex gap-2">
          <button type="button" className={BUTTON} onClick={() => setMount((held) => ({ key: held.key + 1, value: "budget", from: "flow" }))}>
            Przejdź do Budżetu
          </button>
          <button type="button" className={BUTTON} onClick={() => setMount((held) => ({ key: held.key + 1, value: "flow", from: "budget" }))}>
            Wróć do Przepływu
          </button>
        </div>
      </State>
    </main>
  );
}
