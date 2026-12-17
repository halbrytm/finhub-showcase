"use client";

import { useState, type ReactNode } from "react";
import { ProgressBar } from "@/components/standard/progress-bar";

// Demo of ProgressBar (standard adoption, A.4), behind the build flag of the demo layout. The roles and
// the figures are the standard's own: .ai/design/standard/project/components/ProgressBar/preview.html.
// The wpływ over plan is invented in the same shape. Invented figures only.

const SECTION_LABEL = "t-label uppercase text-ink-muted";
const NOTE = "t-meta text-ink-muted";
const BUTTON = "press t-small self-start rounded-full border border-card-line bg-surface px-3 py-1.5 font-semibold text-accent focus-ring";

interface Step {
  value: number;
  text: string;
}

const STEPS: readonly [Step, ...Step[]] = [
  { value: 120, text: "120 z 400 zł" },
  { value: 300, text: "300 z 400 zł" },
  { value: 40, text: "40 z 400 zł" },
];

function State({ name, label, note, children }: { name: string; label: string; note?: string; children: ReactNode }) {
  return (
    <section data-demo-state={name} className="flex flex-col gap-2">
      <div className={SECTION_LABEL}>{label}</div>
      {children}
      {note !== undefined && <div className={NOTE}>{note}</div>}
    </section>
  );
}

function Head({ title, figure, tone }: { title: string; figure: string; tone?: "alarm" | "accent" }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="t-body font-semibold">{title}</span>
      <span className={`t-small${tone === "alarm" ? " font-semibold text-alarm" : tone === "accent" ? " font-semibold text-accent" : " text-ink-muted"}`}>
        {figure}
      </span>
    </div>
  );
}

export default function DemoPage() {
  const [step, setStep] = useState(0);
  const current = STEPS[step] ?? STEPS[0];

  return (
    <main data-standard-demo="progress" className="mx-auto flex max-w-[390px] flex-col gap-5 p-4">
      <State name="in-progress" label="Pozycja w trakcie" note="Kliknij, by zmienić wartość: pasek zmienia się w 500 ms.">
        <Head title="Prezenty · w trakcie" figure={current.text} />
        <ProgressBar kind="in-progress" label="Prezenty" value={current.value} max={400} valueText={current.text} />
        <button type="button" className={BUTTON} onClick={() => setStep((held) => (held + 1) % STEPS.length)}>
          Zmień wartość
        </button>
      </State>

      <State name="done" label="Pozycja zrealizowana">
        <Head title="Ubezpieczenie · zrealizowana" figure="900 z 900 zł" />
        <ProgressBar kind="done" label="Ubezpieczenie" value={900} max={900} valueText="900 z 900 zł" />
      </State>

      <State name="over-expense" label="Ekran pozycji · wydatek ponad plan" note="Nadwyżka to odcinek na końcu paska.">
        <Head title="Paliwo · ekran pozycji" figure="przekroczono o 80 zł" tone="alarm" />
        <ProgressBar kind="in-progress" label="Paliwo" value={480} max={400} excess="expense" valueText="480 z 400 zł" />
      </State>

      <State name="over-income" label="Ekran pozycji · wpływ ponad plan" note="Wpływ ponad plan to dobra wiadomość: odcinek w kolorze akcentu.">
        <Head title="Premia · ekran pozycji" figure="ponad plan o 300 zł" tone="accent" />
        <ProgressBar kind="in-progress" label="Premia" value={2300} max={2000} excess="income" valueText="2 300 z 2 000 zł" />
      </State>

      <State name="list-stops" label="Lista · bez odcinka nadwyżki" note="Na liście nie ma odcinka nadwyżki.">
        <Head title="Paliwo · na liście" figure="480 z 400 zł" />
        <ProgressBar kind="in-progress" label="Paliwo na liście" value={480} max={400} valueText="480 z 400 zł" />
      </State>

      <State name="summary-expense" label="Podsumowanie · wydatki">
        <div className="flex items-center gap-4">
          <span className="t-meta text-ink-muted">Podsumowanie: wydatki</span>
          <ProgressBar className="flex-1" kind="summary-expense" label="Wydatki" value={3100} max={5000} valueText="3 100 z 5 000 zł" />
        </div>
      </State>

      <State name="summary-income" label="Podsumowanie · wpływy">
        <div className="flex items-center gap-4">
          <span className="t-meta text-ink-muted">Podsumowanie: wpływy</span>
          <ProgressBar className="flex-1" kind="summary-income" label="Wpływy" value={4000} max={5000} valueText="4 000 z 5 000 zł" />
        </div>
      </State>
    </main>
  );
}
