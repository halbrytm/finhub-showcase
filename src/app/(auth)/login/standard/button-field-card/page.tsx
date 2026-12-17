"use client";

import { useRef } from "react";
import { Button, type ButtonVariant } from "@/components/standard/button";
import { Field } from "@/components/standard/field";
import { Card, CardLine, CardBalanceLine } from "@/components/standard/card";

const buttons: { state: string; variant: ButtonVariant; label: string; size?: "small" }[] = [
  { state: "primary", variant: "primary", label: "Zapisz" },
  { state: "ink", variant: "ink", label: "Zapisz komentarz" },
  { state: "secondary", variant: "secondary", label: "Anuluj" },
  { state: "outline", variant: "outline", label: "Przypnij do pozycji" },
  { state: "small-primary", variant: "primary", size: "small", label: "Dodaj" },
  { state: "small-secondary", variant: "secondary", size: "small", label: "Edytuj" },
  { state: "text", variant: "text", label: "Zmień" },
  { state: "destructive-text", variant: "destructive-text", label: "Usuń" },
  { state: "destructive", variant: "destructive", label: "Usuń" },
];

// Copy and sample values: Button, Field and Card preview.html in the standard.
export default function DemoPage() {
  const focusedField = useRef<HTMLInputElement>(null);
  return (
    <main data-standard-demo="button-field-card" className="flex flex-col gap-(--space-20) p-(--space-16) text-ink">
      <section className="flex flex-col gap-(--space-12)">
        {buttons.map(({ state, label, variant, size }) => (
          <div key={state} className="flex flex-col gap-(--space-12)">
            <div data-demo-state={`button-${state}`}>
              <Button variant={variant} size={size} className={size || variant.endsWith("text") ? "" : "w-full"}>{label}</Button>
            </div>
            <div data-demo-state={`button-${state}-disabled`}>
              <Button variant={variant} size={size} disabled className={size || variant.endsWith("text") ? "" : "w-full"}>{label}</Button>
            </div>
          </div>
        ))}
        <p className="t-caption text-ink-muted">Naciśnij: kolor zmienia się od razu, bez animacji, nic się nie przesuwa.</p>
      </section>

      <section className="flex flex-col gap-(--space-20)">
        <div data-demo-state="field-empty"><Field label="Nazwa" placeholder="np. Gotówka w portfelu" /></div>
        <div data-demo-state="field-filled"><Field label="Nazwa" defaultValue="Gotówka w portfelu" /></div>
        <div data-demo-state="field-focused" className="flex flex-col items-start gap-(--space-12)">
          <div className="w-full"><Field ref={focusedField} label="Nazwa" placeholder="np. Gotówka w portfelu" autoFocus /></div>
          <Button variant="text" onClick={() => focusedField.current?.focus()}>Zmień</Button>
        </div>
        <div data-demo-state="field-refused"><Field label="Kwota" defaultValue="12,5,0" error="Wpisz kwotę, np. 12,50" /></div>
        <div data-demo-state="field-disabled"><Field label="Nazwa" defaultValue="Gotówka w portfelu" disabled /></div>
        <div data-demo-state="field-amount"><Field kind="amount" label="Kwota" defaultValue="48,00" /></div>
        <div data-demo-state="field-table-amount">
          <table className="w-full"><tbody><tr><td><Field kind="amount" alignment="right" label="Kwota" defaultValue="48,00" /></td></tr></tbody></table>
        </div>
        <div data-demo-state="field-search"><Field kind="search" aria-label="Szukaj w transakcjach" placeholder="Szukaj w transakcjach" /></div>
      </section>

      <section className="flex flex-col gap-(--space-20)">
        <div data-demo-state="card-bank" className="flex flex-col gap-(--space-8)">
          <h2 className="t-label uppercase text-ink-muted">Banki</h2>
          <Card><CardLine icon="landmark" tone="alarm" title="Połączenia i synchronizacja" subtitle="Lazur · karta: brak nowych transakcji od wczoraj od 13:00" opens /></Card>
        </div>
        <div data-demo-state="card-lines" className="flex flex-col gap-(--space-8)">
          <h2 className="t-label uppercase text-ink-muted">Ręcznie</h2>
          <Card>
            <CardLine icon="banknote" title="Transakcja gotówkowa" subtitle="wydatek lub wpływ poza bankiem" opens />
            <CardLine icon="scale" title="Aktualizacja salda" subtitle="2 do aktualizacji" opens />
          </Card>
        </div>
        <div data-demo-state="card-details">
          <Card>
            <CardLine detail title="Żywność i chemia domowa" trailing={<span className="t-strong">48,00 zł</span>} />
            <CardLine detail title="Aktualizacja salda" />
          </Card>
        </div>
        <div data-demo-state="card-balance">
          <Card className="flex flex-col gap-(--space-10) p-(--space-14)">
            <div className="flex items-center gap-(--space-8)">
              <span aria-hidden="true" className="size-6 shrink-0 rounded-full bg-accent-soft" />
              <div><h2 className="t-meta font-bold uppercase tracking-[0.8px] text-ink-muted">Konta</h2><p className="t-meta text-ink-muted">dostępne od ręki</p></div>
            </div>
            <p className="t-display">4 528,75 zł</p>
            <CardBalanceLine label="eLazur" amount="4 210,55 zł" stripClassName="bg-account-elazur" />
            <CardBalanceLine label="Orbita" amount="318,20 zł" note="stan z wczoraj 20:00" stripClassName="bg-account-orbita" />
          </Card>
        </div>
      </section>
    </main>
  );
}
