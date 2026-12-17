import type { ReactNode } from "react";

// The inline warning of the standard (Banner/README.md): login error, wrong code. The full-width
// submit button of these screens is the shared `Button` primitive, used where it is needed.
export function ErrorBox({ children }: { children: ReactNode }) {
  return (
    <p
      role="alert"
      className="rounded-control bg-warning-bg px-3 py-2 t-caption font-semibold text-warning-ink"
    >
      {children}
    </p>
  );
}
