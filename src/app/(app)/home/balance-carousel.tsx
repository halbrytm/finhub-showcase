"use client";

import { IconGeometry, type IconName } from "@/components/icons";

import { useRef, useState, type ReactNode } from "react";
import { notePointerAction, trackAction } from "@/lib/usage/actions";
import { ACCOUNT_STRIP } from "@/components/account-strip";
import Link from "@/components/nav-link";
import { Card } from "@/components/standard/card";
import type { BalanceCardView } from "@/lib/home/view";

// Lucide icons (wallet, piggy-bank, landmark), inlined so no dependency is added; stroke is currentColor.
const HEADER_ICON: Record<BalanceCardView["key"], { circle: string; geometry: IconName }> = {
  konta: {
    circle: "bg-accent-soft text-icon-konta-ink",
    geometry: "wallet",
  },
  oszczednosci: {
    circle: "bg-icon-oszczednosci-tint text-icon-oszczednosci-ink",
    geometry: "piggy-bank",
  },
  zobowiazania: {
    circle: "bg-icon-zobowiazania-tint text-icon-zobowiazania-ink",
    geometry: "landmark",
  },
};

// The balance carousel of frame 01: three cards, always (spec S2), snapping horizontally with the
// next card peeking at the right edge, and a dot per card. The figures arrive formatted.
//
// „Oszczędności i inwestycje” opens the savings screen when tapped anywhere (savings spec §4.2, AC1):
// the whole card is the link, with the app's pressed state (`press`). With no positions it stays as it
// was, not tappable, its empty text in place (savings spec §8).
export function BalanceCarousel({ cards }: { cards: BalanceCardView[] }) {
  const scroller = useRef<HTMLUListElement | null>(null);
  const [active, setActive] = useState(0);
  // #229: a card brought into view by a swipe is sent once per visit; the first card, which is there
  // from the start, never. The swipe's own pointer is the action's context (no click ends a scroll).
  const shown = useRef<Set<string>>(new Set(cards[0] === undefined ? [] : [cards[0].key]));
  const pointer = useRef<{ target: EventTarget | null; clientY: number } | null>(null);
  function onScroll() {
    const list = scroller.current;
    if (list === null) return;
    const first = list.children[0] as HTMLElement | undefined;
    const second = list.children[1] as HTMLElement | undefined;
    if (!first || !second) return;
    const step = second.offsetLeft - first.offsetLeft;
    if (step <= 0) return;
    const index = Math.min(cards.length - 1, Math.max(0, Math.round(list.scrollLeft / step)));
    setActive(index);
    const card = cards[index];
    // Only a swipe counts: a scroll with no finger on the list (the place restored on Back) is not the member looking.
    if (card !== undefined && pointer.current !== null && !shown.current.has(card.key)) {
      shown.current.add(card.key);
      notePointerAction(pointer.current);
      trackAction("balance_card_shown", { card: card.key });
    }
  }

  return (
    <section aria-label="Salda" className="flex flex-col gap-2.5">
      <ul
        ref={scroller}
        onScroll={onScroll}
        onPointerDown={(event) => { pointer.current = { target: event.target, clientY: event.clientY }; }}
        data-testid="balance-carousel"
        className="-mx-4 flex snap-x snap-mandatory gap-3 overflow-x-auto px-4 pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {cards.map((card) => (
          <li key={card.key} className="h-[181px] w-[84%] shrink-0 snap-start scroll-ml-4">
            <Card data-card={card.key} className="h-full overflow-hidden">
              <CardBody opens={card.key === "oszczednosci" && card.empty === null ? "/oszczednosci" : null}>
                <div className="flex items-center gap-2">
                  <span
                    aria-hidden="true"
                    className={`flex size-6 shrink-0 items-center justify-center rounded-full ${HEADER_ICON[card.key].circle}`}
                  >
                    <svg
                      viewBox="0 0 24 24"
                      className="size-[13px]"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth={2.5}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <IconGeometry name={HEADER_ICON[card.key].geometry} />
                    </svg>
                  </span>
                  <div className="flex min-w-0 flex-col gap-px">
                    <p className="t-meta leading-[13px] font-bold tracking-[0.8px] text-ink-muted uppercase">{card.title}</p>
                    {card.subtitle !== null && <p className="t-meta leading-[13px] text-ink-muted">{card.subtitle}</p>}
                  </div>
                </div>
                {card.empty !== null ? (
                  <p className="t-body mt-3 text-ink-muted">{card.empty}</p>
                ) : (
                  <>
                    <div className="flex flex-col">
                      {card.sums.map((sum) => (
                        <p key={sum} data-sum className="t-display text-ink">
                          {sum}
                        </p>
                      ))}
                    </div>
                    <ul className="flex flex-col gap-1.5">
                      {card.lines.map((line) => (
                        <li
                          key={line.id}
                          data-line={line.id}
                          className="t-small flex items-center justify-between gap-3 leading-[15px]"
                        >
                          <span className="flex min-w-0 items-center gap-2 text-ink-muted">
                            <span
                              aria-hidden="true"
                              className={`h-3.5 w-[3px] shrink-0 rounded-xs border-l-[3px] ${ACCOUNT_STRIP[line.colour]}`}
                            />
                            <span className="flex min-w-0 items-center gap-[5px]">
                              {/* The label keeps its width and truncates only alone; the note gives way first (AC34, 320 pt). */}
                              <span className="max-w-full shrink-0 truncate">{line.label}</span>
                              {line.note !== null && (
                                <span data-expired-note className="t-meta min-w-0 truncate">
                                  {line.note}
                                </span>
                              )}
                              {line.stale && (
                                <span
                                  data-stale-dot
                                  role="img"
                                  aria-label="do aktualizacji"
                                  className="size-[5px] shrink-0 rounded-full bg-stale"
                                />
                              )}
                            </span>
                          </span>
                          <span className={`shrink-0 font-semibold whitespace-nowrap ${line.muted ? "text-ink-muted" : "text-ink"}`}>
                            {line.amount}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </>
                )}
              </CardBody>
            </Card>
          </li>
        ))}
      </ul>
      <div aria-hidden="true" className="flex justify-center gap-1.5">
        {cards.map((card, index) => (
          <span
            key={card.key}
            data-dot={index === active ? "active" : "idle"}
            className={`size-[7px] rounded-full ${index === active ? "bg-ink" : "bg-line"}`}
          />
        ))}
      </div>
    </section>
  );
}

const CARD_BODY = "flex h-full flex-col gap-2.5 px-4 py-3.5";

/** A card's content; the whole of it a link to `opens` when the card opens a screen. */
function CardBody({ opens, children }: { opens: string | null; children: ReactNode }) {
  if (opens === null) return <div className={CARD_BODY}>{children}</div>;
  return (
    <Link
      href={opens}
      // Not prefetched: Home's own links are its tabs and „Zobacz więcej”; a card in view must not add a
      // request of its own to every opening of Home (tests/e2e/auth-prefetch-loop.spec.ts caps them).
      prefetch={false}
      data-track="home-savings"
      className={`press ${CARD_BODY} focus-ring`}
    >
      {children}
    </Link>
  );
}
