"use client";

import type { ReactNode } from "react";
import { PinIcon, ZapIcon } from "@/components/category-drawer/budget-icons";
import { ExpandAction, ExpandChevron, ExpandGroup, ExpandItem, ExpandMoreButton } from "@/components/standard/expand";

// The Expand primitive's demo (spec 2026-11-08-finhub-standard-adoption, A.3), behind the build flag
// of the demo layout. The values are the standard's own: .ai/design/standard/project/components/Expand/
// preview.html. Invented figures and names only. Actions in the demo only close the expansion.

type Pin = "none" | "pinned" | "one-off";

interface Part {
  id: string;
  category: string;
  amount: string;
  dot: string;
  pin: Pin;
  item?: string;
}

const PARTS: Part[] = [
  { id: "pinned", category: "Zabawki", amount: "184,00 zł", dot: "bg-grp-dzieci-dot", pin: "pinned", item: "Urodziny" },
  { id: "unpinned", category: "Dom i wyposażenie", amount: "96,50 zł", dot: "bg-grp-dom-dot", pin: "none" },
  { id: "one-off", category: "Prezenty", amount: "75,00 zł", dot: "bg-grp-osobiste-dot", pin: "one-off" },
];

const CARD = "rounded-card border border-card-line bg-surface px-3.5";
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

function PartLine({ part }: { part: Part }) {
  return (
    <div className="flex min-w-0 flex-1 items-center gap-2.5 py-3">
      <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${part.dot}`} />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="t-body font-semibold break-words text-ink">
          {part.category} · {part.amount}
        </span>
        {part.pin === "pinned" ? (
          <span className="t-caption flex min-w-0 items-center gap-1 font-semibold text-accent">
            <PinIcon size={12} className="shrink-0" />
            <span className="min-w-0 break-words">{part.item}</span>
          </span>
        ) : part.pin === "one-off" ? (
          <span className="t-caption flex items-center gap-1 font-semibold text-warning-ink">
            <ZapIcon size={12} className="shrink-0" />
            jednorazowy
          </span>
        ) : (
          <span className="t-caption text-ink-muted">bez przypięcia</span>
        )}
      </span>
    </div>
  );
}

function PartActions({ part, hasPlan = true }: { part: Part; hasPlan?: boolean }) {
  if (part.pin === "pinned") {
    return <ExpandAction icon={<PinIcon size={16} className="shrink-0" />}>Odepnij</ExpandAction>;
  }
  if (part.pin === "one-off") {
    return <ExpandAction icon={<ZapIcon size={16} className="shrink-0" />}>Zdejmij jednorazowy</ExpandAction>;
  }
  return (
    <>
      <ExpandAction icon={<PinIcon size={16} className="shrink-0" />}>Przypnij do pozycji…</ExpandAction>
      <ExpandAction
        icon={<ZapIcon size={16} className="shrink-0" />}
        disabled={!hasPlan}
        note={hasPlan ? undefined : "Na 2026 nie ma planu"}
      >
        Oznacz jako jednorazowy
      </ExpandAction>
    </>
  );
}

function PartItem({ part, hasPlan }: { part: Part; hasPlan?: boolean }) {
  return (
    <ExpandItem
      id={part.id}
      data-demo-part={part.id}
      className="border-t border-line first:border-t-0"
      head={({ triggerProps }) => (
        <div className="flex items-center">
          <PartLine part={part} />
          <ExpandMoreButton triggerProps={triggerProps} label={`Opcje części: ${part.category}`} />
        </div>
      )}
    >
      <PartActions part={part} hasPlan={hasPlan} />
    </ExpandItem>
  );
}

export default function DemoPage() {
  const unpinned = PARTS.find((part) => part.id === "unpinned")!;
  return (
    <main data-standard-demo="expand" className="mx-auto flex max-w-[390px] flex-col gap-5 p-4">
      <State
        name="parts"
        label="Budżet 2026 · każda część osobno"
        note="Otwiera się pod klikniętą częścią, przesuwając resztę w dół. Otwarcie innej części zamyka poprzednią; zamyka też ponowne ⋯, tapnięcie poza listą i wykonana akcja."
      >
        <ExpandGroup className={CARD}>
          {PARTS.map((part) => (
            <div key={part.id} data-demo-state={part.id}>
              <PartItem part={part} />
            </div>
          ))}
        </ExpandGroup>
      </State>

      <State name="open" label="Otwarte od początku">
        <ExpandGroup className={CARD} defaultOpenId="unpinned">
          <PartItem part={unpinned} />
        </ExpandGroup>
      </State>

      <State name="disabled-action" label="Akcja wyłączona, rok bez planu">
        <ExpandGroup className={CARD} defaultOpenId="unpinned">
          <PartItem part={unpinned} hasPlan={false} />
        </ExpandGroup>
      </State>

      <State name="more" label="Pokaż więcej, ze strzałką">
        <ExpandGroup className={CARD}>
          <ExpandItem
            id="more"
            head={({ triggerProps }) => (
              <button
                {...triggerProps}
                className="t-body flex min-h-11 w-full items-center gap-1.5 font-semibold text-accent focus-ring"
              >
                Pokaż więcej
                <ExpandChevron />
              </button>
            )}
          >
            <div className="t-body border-t border-line py-3 text-ink">Sklep osiedlowy · 12,40 zł</div>
            <div className="t-body border-t border-line py-3 text-ink">Piekarnia · 8,00 zł</div>
          </ExpandItem>
        </ExpandGroup>
      </State>
    </main>
  );
}
