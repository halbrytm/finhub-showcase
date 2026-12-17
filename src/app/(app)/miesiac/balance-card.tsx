import type { BalanceView } from "@/lib/miesiac/view";

// "Bilans miesiąca" (spec §4.7, frame 12): what is left, and the two figures it is made of, in the
// accent-soft card. Zostaje is Przychody + Wydatki (§6.5); the figures are drawn as `net.ts`
// computed them. Frame 12 draws Zostaje in the accent green because it is positive there; a month
// that ends below zero is a loss and is drawn in `alarm` (AC63), so that a deficit is not green.
export function BalanceCard({ balance }: { balance: BalanceView }) {
  return (
    <section aria-labelledby="bilans-title" className="flex flex-col gap-3 rounded-card bg-accent-soft p-4">
      <div className="flex items-end justify-between">
        <h2 id="bilans-title" className="t-strong text-ink">
          Bilans miesiąca
        </h2>
        <span className="t-meta text-ink-muted">{balance.note}</span>
      </div>
      <div className="flex flex-col gap-0.5">
        <span className="t-label text-accent">ZOSTAJE</span>
        <span
          className={`t-hero whitespace-nowrap ${
            balance.remainderNegative ? "text-alarm" : "text-accent"
          }`}
        >
          {balance.remainder}
        </span>
      </div>
      <div className="h-px w-full bg-accent/15" />
      <div className="flex justify-between">
        <div className="flex flex-col gap-0.5">
          <span className="t-meta font-semibold text-ink-muted">Przychody</span>
          <span className="t-strong whitespace-nowrap text-ink">{balance.income}</span>
        </div>
        <div className="flex flex-col items-end gap-0.5">
          <span className="t-meta font-semibold text-ink-muted">Wydatki</span>
          <span className="t-strong whitespace-nowrap text-ink">{balance.expenses}</span>
        </div>
      </div>
    </section>
  );
}
