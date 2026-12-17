// What an empty list says, in either view: a month with no rows at all and a month whose rows the
// search and filters have all narrowed away are told apart by the page, which picks the words.
export function EmptyState({ title, hint }: { title: string; hint: string | null }) {
  return (
    <div className="rounded-control bg-surface px-4 py-6 text-center">
      <p className="t-body font-semibold text-ink">{title}</p>
      {hint !== null && <p className="t-caption mt-1 text-ink-muted">{hint}</p>}
    </div>
  );
}
