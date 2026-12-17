import { Card } from "@/components/standard/card";

// While the plan loads (frame W1 note, „Przegląd 2026-10-27”: „Ładowanie: szkielet siatki”): the
// screen's own shape — the top bar, the four cards and the grid's rows — with nothing in it yet.
export default function Loading() {
  return (
    <main aria-busy="true" aria-label="Wczytuję plan" className="mx-auto flex w-[1300px] md:w-[1440px] flex-col gap-4 px-10 pb-10">
      <div className="flex items-center gap-4 pt-[calc(var(--top-band)+18px)] pb-1.5">
        <span className="h-[18px] w-16 rounded-sm bg-fill-muted" />
        <span className="h-[30px] w-40 rounded-segment bg-fill-muted" />
      </div>
      <div className="flex gap-3">
        {[0, 1, 2, 3].map((card) => (
          <Card key={card} className="h-[66px] flex-1" />
        ))}
      </div>
      <Card className="flex w-full flex-col overflow-clip">
        <span className="h-[34px] border-b border-fill-muted bg-canvas" />
        {Array.from({ length: 12 }, (_, row) => (
          <span key={row} className="flex h-[38px] items-center gap-3 border-b border-fill-muted px-4">
            <span className="h-3 w-40 rounded-xs bg-fill-muted" />
          </span>
        ))}
      </Card>
    </main>
  );
}
