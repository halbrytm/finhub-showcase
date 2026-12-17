import type { ReactNode } from "react";

// Geometry only: callers keep today's SVG size, stroke, fill and accessibility.
// Standard names are reserved for wave A/B; legacy variants preserve the baseline verbatim.
export const ICON_GEOMETRY = {
  // Source: .ai/design/standard/project/components/Icons/preview.html
  "chevron-left": (<>
    <path d="m15 18-6-6 6-6" />
  </>),
  // Source: .ai/design/standard/project/components/Icons/preview.html
  "chevron-right": (<>
    <path d="m9 18 6-6-6-6" />
  </>),
  // Source: .ai/design/standard/project/components/Icons/preview.html
  "chevron-down": (<>
    <path d="m6 9 6 6 6-6" />
  </>),
  // Source: .ai/design/standard/project/components/Icons/preview.html
  "chevron-up": (<>
    <path d="m18 15-6-6-6 6" />
  </>),
  // Source: .ai/design/standard/project/components/Icons/preview.html
  "arrow-up-right": (<>
    <path d="M7 7h10v10" />
    <path d="M7 17 17 7" />
  </>),
  // Source: .ai/design/standard/project/components/Icons/preview.html
  "arrow-down-left": (<>
    <path d="M17 7 7 17" />
    <path d="M17 17H7V7" />
  </>),
  // Source: .ai/design/standard/project/components/Icons/preview.html
  "pin": (<>
    <path d="M12 17v5" />
    <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z" />
  </>),
  // Source: .ai/design/standard/project/components/Icons/preview.html
  "zap": (<>
    <path d="M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z" />
  </>),
  // Source: .ai/design/standard/project/components/Icons/preview.html
  "message-square": (<>
    <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
  </>),
  // Source: .ai/design/standard/project/components/Icons/preview.html
  "ellipsis": (<>
    <circle cx="12" cy="12" r="1" />
    <circle cx="19" cy="12" r="1" />
    <circle cx="5" cy="12" r="1" />
  </>),
  // Source: .ai/design/standard/project/components/Icons/preview.html
  "x": (<>
    <path d="M18 6 6 18" />
    <path d="m6 6 12 12" />
  </>),
  // Source: .ai/design/standard/project/components/Icons/preview.html
  "plus": (<>
    <path d="M5 12h14" />
    <path d="M12 5v14" />
  </>),
  // Source: .ai/design/standard/project/components/Icons/preview.html
  "check": (<>
    <path d="M20 6 9 17l-5-5" />
  </>),
  // Source: .ai/design/standard/project/components/Icons/preview.html
  "circle-check": (<>
    <circle cx="12" cy="12" r="10" />
    <path d="m9 12 2 2 4-4" />
  </>),
  // Source: .ai/design/standard/project/components/Icons/preview.html
  "circle-alert": (<>
    <circle cx="12" cy="12" r="10" />
    <line x1="12" x2="12" y1="8" y2="12" />
    <line x1="12" x2="12.01" y1="16" y2="16" />
  </>),
  // Source: .ai/design/standard/project/components/Icons/preview.html
  "search": (<>
    <circle cx="11" cy="11" r="8" />
    <path d="m21 21-4.3-4.3" />
  </>),
  // Source: .ai/design/standard/project/components/Icons/preview.html
  "trash-2": (<>
    <path d="M3 6h18" />
    <path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" />
    <path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" />
    <line x1="10" x2="10" y1="11" y2="17" />
    <line x1="14" x2="14" y1="11" y2="17" />
  </>),
  // Source: .ai/design/standard/project/components/Icons/preview.html
  "copy": (<>
    <rect width="14" height="14" x="8" y="8" rx="2" ry="2" />
    <path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" />
  </>),
  // Source: .ai/design/standard/project/components/Icons/preview.html
  "calendar": (<>
    <path d="M8 2v4" />
    <path d="M16 2v4" />
    <rect width="18" height="18" x="3" y="4" rx="2" />
    <path d="M3 10h18" />
  </>),
  // Source: .ai/design/standard/project/components/Icons/preview.html
  "calendar-range": (<>
    <rect width="18" height="18" x="3" y="4" rx="2" />
    <path d="M16 2v4" />
    <path d="M3 10h18" />
    <path d="M8 2v4" />
    <path d="M17 14h-6" />
    <path d="M13 18H7" />
    <path d="M7 14h.01" />
    <path d="M17 18h.01" />
  </>),
  // Source: .ai/design/standard/project/components/Icons/preview.html
  "tag": (<>
    <path d="M12.586 2.586A2 2 0 0 0 11.172 2H4a2 2 0 0 0-2 2v7.172a2 2 0 0 0 .586 1.414l8.704 8.704a2.426 2.426 0 0 0 3.42 0l6.58-6.58a2.426 2.426 0 0 0 0-3.42z" />
    <circle cx="7.5" cy="7.5" r=".5" fill="currentColor" />
  </>),
  // Source: .ai/design/standard/project/components/Icons/preview.html
  "lock": (<>
    <rect width="18" height="11" x="3" y="11" rx="2" ry="2" />
    <path d="M7 11V7a5 5 0 0 1 10 0v4" />
  </>),
  // Source: .ai/design/standard/project/components/Icons/preview.html
  "lock-open": (<>
    <rect width="18" height="11" x="3" y="11" rx="2" ry="2" />
    <path d="M7 11V7a5 5 0 0 1 9.9-1" />
  </>),
  // Source: .ai/design/standard/project/components/Icons/preview.html
  "lightbulb": (<>
    <path d="M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5" />
    <path d="M9 18h6" />
    <path d="M10 22h4" />
  </>),
  // Source: .ai/design/standard/project/components/Icons/preview.html
  "sliders-horizontal": (<>
    <line x1="21" x2="14" y1="4" y2="4" />
    <line x1="10" x2="3" y1="4" y2="4" />
    <line x1="21" x2="12" y1="12" y2="12" />
    <line x1="8" x2="3" y1="12" y2="12" />
    <line x1="21" x2="16" y1="20" y2="20" />
    <line x1="12" x2="3" y1="20" y2="20" />
    <line x1="14" x2="14" y1="2" y2="6" />
    <line x1="8" x2="8" y1="10" y2="14" />
    <line x1="16" x2="16" y1="18" y2="22" />
  </>),
  // Source: .ai/design/standard/project/components/Icons/preview.html
  "users": (<>
    <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
    <circle cx="9" cy="7" r="4" />
    <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
    <path d="M16 3.13a4 4 0 0 1 0 7.75" />
  </>),
  // Source: .ai/design/standard/project/components/Icons/preview.html
  "eye": (<>
    <path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0" />
    <circle cx="12" cy="12" r="3" />
  </>),
  // Source: .ai/design/standard/project/components/Icons/preview.html
  "hourglass": (<>
    <path d="M6 2h12" />
    <path d="M6 22h12" />
    <path d="M7 2v4a5 5 0 0 0 2 4l3 2-3 2a5 5 0 0 0-2 4v4" />
    <path d="M17 2v4a5 5 0 0 1-2 4l-3 2 3 2a5 5 0 0 1 2 4v4" />
  </>),
  // Source: .ai/design/standard/project/components/Icons/preview.html
  "refresh-cw": (<>
    <path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8" />
    <path d="M21 3v5h-5" />
    <path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16" />
    <path d="M8 16H3v5" />
  </>),
  // Source: .ai/design/standard/project/components/Icons/preview.html
  "circle-x": (<>
    <circle cx="12" cy="12" r="10" />
    <path d="m15 9-6 6" />
    <path d="m9 9 6 6" />
  </>),
  // Source: .ai/design/standard/project/components/Icons/preview.html
  "wifi-off": (<>
    <path d="M12 20h.01" />
    <path d="M8.5 16.429a5 5 0 0 1 7 0" />
    <path d="M5 12.859a10 10 0 0 1 5.17-2.69" />
    <path d="M19 12.859a10 10 0 0 0-2.007-1.523" />
    <path d="M2 8.82a15 15 0 0 1 4.177-2.643" />
    <path d="M22 8.82a15 15 0 0 0-11.288-3.764" />
    <path d="m2 2 20 20" />
  </>),
  // Source: .ai/design/standard/project/components/Icons/preview.html
  "landmark": (<>
    <path d="M10 18v-7" />
    <path d="M11.12 2.198a2 2 0 0 1 1.76.006l7.866 3.847c.476.233.31.949-.22.949H3.474c-.53 0-.695-.716-.22-.949z" />
    <path d="M14 18v-7" />
    <path d="M18 18v-7" />
    <path d="M3 22h18" />
    <path d="M6 18v-7" />
  </>),
  // Source: .ai/design/standard/project/components/Icons/preview.html
  "banknote": (<>
    <rect width="20" height="12" x="2" y="6" rx="2" />
    <circle cx="12" cy="12" r="2" />
    <path d="M6 12h.01M18 12h.01" />
  </>),
  // Source: .ai/design/standard/project/components/Icons/preview.html
  "scale": (<>
    <path d="m16 16 3-8 3 8c-.87.65-1.92 1-3 1s-2.13-.35-3-1Z" />
    <path d="m2 16 3-8 3 8c-.87.65-1.92 1-3 1s-2.13-.35-3-1Z" />
    <path d="M7 21h10" />
    <path d="M12 3v18" />
    <path d="M3 7h2c2 0 5-1 7-2 2 1 5 2 7 2h2" />
  </>),
  // Source: .ai/design/standard/project/components/Icons/preview.html
  "tags": (<>
    <path d="M13.172 2a2 2 0 0 1 1.414.586l6.71 6.71a2.4 2.4 0 0 1 0 3.408l-4.592 4.592a2.4 2.4 0 0 1-3.408 0l-6.71-6.71A2 2 0 0 1 6 9.172V3a1 1 0 0 1 1-1z" />
    <path d="M2 7v6.172a2 2 0 0 0 .586 1.414l6.71 6.71a2.4 2.4 0 0 0 3.191.193" />
    <circle cx="10.5" cy="6.5" r=".5" fill="currentColor" />
  </>),
  // Source: .ai/design/standard/project/components/Icons/preview.html
  "store": (<>
    <path d="M15 21v-5a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v5" />
    <path d="M17.774 10.31a1.12 1.12 0 0 0-1.549 0 2.5 2.5 0 0 1-3.451 0 1.12 1.12 0 0 0-1.548 0 2.5 2.5 0 0 1-3.452 0 1.12 1.12 0 0 0-1.549 0 2.5 2.5 0 0 1-3.77-3.248l2.889-4.184A2 2 0 0 1 7 2h10a2 2 0 0 1 1.653.873l2.895 4.192a2.5 2.5 0 0 1-3.774 3.244" />
    <path d="M4 10.95V19a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8.05" />
  </>),
  // Source: .ai/design/standard/project/components/Icons/preview.html
  "hard-drive": (<>
    <path d="M10 16h.01" />
    <path d="M2.212 11.577a2 2 0 0 0-.212.896V18a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-5.527a2 2 0 0 0-.212-.896L18.55 5.11A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z" />
    <path d="M21.946 12.013H2.054" />
    <path d="M6 16h.01" />
  </>),
  // Source: .ai/design/standard/project/components/Icons/preview.html
  "bell": (<>
    <path d="M10.268 21a2 2 0 0 0 3.464 0" />
    <path d="M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326" />
  </>),
  // Source: .ai/design/standard/project/components/Icons/preview.html
  "user": (<>
    <path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2" />
    <circle cx="12" cy="7" r="4" />
  </>),
  // Source: .ai/design/standard/project/components/Icons/preview.html
  "log-out": (<>
    <path d="m16 17 5-5-5-5" />
    <path d="M21 12H9" />
    <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
  </>),
  // Source: .ai/design/standard/project/components/Icons/preview.html
  "layout-grid": (<>
    <rect width="7" height="7" x="3" y="3" rx="1" />
    <rect width="7" height="7" x="14" y="3" rx="1" />
    <rect width="7" height="7" x="14" y="14" rx="1" />
    <rect width="7" height="7" x="3" y="14" rx="1" />
  </>),
  // Source: .ai/design/standard/project/components/Icons/preview.html
  "list": (<>
    <path d="M3 5h.01" />
    <path d="M3 12h.01" />
    <path d="M3 19h.01" />
    <path d="M8 5h13" />
    <path d="M8 12h13" />
    <path d="M8 19h13" />
  </>),
  // Source: src/components/category-drawer/bulk-budget.tsx:169
  "split": (<>
    <path d="M16 3h5v5" />
    <path d="M8 3H3v5" />
    <path d="M12 22v-8.3a4 4 0 0 0-1.172-2.828L3 3" />
    <path d="m15 9 6-6" />
  </>),
  // Source: src/components/paired-with.tsx:19
  "arrow-right-left": (<>
    <path d="m17 3 4 4-4 4" />
    <path d="M3 7h18" />
    <path d="m7 21-4-4 4-4" />
    <path d="M21 17H3" />
  </>),
  // Source: src/app/(auth)/login/wlacz-kod/enrolment.tsx:32
  "key": (<>
    <path d="m15.5 7.5 2.3 2.3a1 1 0 0 0 1.4 0l2.1-2.1a1 1 0 0 0 0-1.4L19 4" />
    <path d="m21 2-9.6 9.6" />
    <circle cx="7.5" cy="15.5" r="5.5" />
  </>),
  // Source: src/app/(app)/wiecej/powiadomienia/notifications-screen.tsx:370
  "bell-ring": (<>
    <path d="M10.268 21a2 2 0 0 0 3.464 0" />
    <path d="M22 8c0-2.3-.8-4.3-2-6" />
    <path d="M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326" />
    <path d="M4 2C2.8 3.7 2 5.7 2 8" />
  </>),
  // Source: src/app/(app)/wiecej/powiadomienia/notifications-screen.tsx:378
  "smartphone": (<>
    <rect width="14" height="20" x="5" y="2" rx="2" ry="2" />
    <path d="M12 18h.01" />
  </>),
  // Source: src/app/(app)/wiecej/aktualizacja-salda/page.tsx:66
  "circle-plus": (<>
    <circle cx="12" cy="12" r="10" />
    <path d="M12 8v8M8 12h8" />
  </>),
  // Source: src/app/(app)/wiecej/aktualizacja-salda/[id]/item-screen.tsx:585
  "pencil": (<>
    <path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z" />
    <path d="m15 5 4 4" />
  </>),
  // Source: src/app/(app)/wiecej/aktualizacja-salda/[id]/item-screen.tsx:594
  "trash-legacy": (<>
    <path d="M10 11v6" />
    <path d="M14 11v6" />
    <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />
    <path d="M3 6h18" />
    <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
  </>),
  // Source: src/app/(app)/wiecej/aktualizacja-salda/[id]/item-screen.tsx:606
  "info": (<>
    <circle cx="12" cy="12" r="10" />
    <path d="M12 16v-4" />
    <path d="M12 8h.01" />
  </>),
  // Source: src/app/(app)/wiecej/polaczenia/sosna-upload.tsx:90
  "upload-legacy": (<>
    <path d="M12 16V4M6 10l6-6 6 6M4 20h16" />
  </>),
  // Source: src/app/(app)/miesiac/checklist.tsx:38
  "x-legacy": (<>
    <path d="M18 6 6 18M6 6l12 12" />
  </>),
  // Source: src/app/(app)/transakcje/[id]/details-screen.tsx:197
  "ellipsis-filled": (<>
    <circle cx="5" cy="12" r="1.6" />
    <circle cx="12" cy="12" r="1.6" />
    <circle cx="19" cy="12" r="1.6" />
  </>),
  // Source: src/app/(app)/oszczednosci/[id]/position-screen.tsx:309
  "upload": (<>
    <path d="M12 3v12" />
    <path d="m17 8-5-5-5 5" />
    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
  </>),
  // Source: src/app/(app)/oszczednosci/[id]/position-screen.tsx:319
  "list-legacy": (<>
    <path d="M3 12h.01" />
    <path d="M3 18h.01" />
    <path d="M3 6h.01" />
    <path d="M8 12h13" />
    <path d="M8 18h13" />
    <path d="M8 6h13" />
  </>),
  // Source: src/app/(app)/miesiac/line-parts.tsx:8
  "month-chevron-right": (<>
    <path d="m9 6 6 6-6 6" />
  </>),
  // Source: src/app/(app)/miesiac/line-parts.tsx:8
  "month-chevron-up": (<>
    <path d="m6 15 6-6 6 6" />
  </>),
  // Source: src/app/(app)/home/balance-carousel.tsx:10
  "wallet": (<>
    <path d="M19 7V4a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-3a2 2 0 0 0 0 4h3a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1" />
    <path d="M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-4" />
  </>),
  // Source: src/app/(app)/home/balance-carousel.tsx:10
  "piggy-bank": (<>
    <path d="M11 17h3v2a1 1 0 0 0 1 1h2a1 1 0 0 0 1-1v-3a3.16 3.16 0 0 0 2-2h1a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1h-1a5 5 0 0 0-2-4V3a4 4 0 0 0-3.2 1.6l-.3.4H11a6 6 0 0 0-6 6v1a5 5 0 0 0 2 4v3a1 1 0 0 0 1 1h2z" />
    <path d="M16 10h.01" />
    <path d="M2 8v1a2 2 0 0 0 2 2h1" />
  </>),
} satisfies Record<string, ReactNode>;

export type IconName = keyof typeof ICON_GEOMETRY;

export function IconGeometry({ name }: { name: IconName }) {
  return ICON_GEOMETRY[name];
}
