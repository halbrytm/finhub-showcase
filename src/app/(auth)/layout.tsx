import type { ReactNode } from "react";
import { TouchActive } from "@/components/touch-active";

// The screens of signing in: one 390 pt design column, centred on wider screens, and no tab
// bar (they sit outside the `(app)` group). Each screen sets its own padding, as the frames do.
// `TouchActive` is the shell's document touch listener (spec §4.7): the login buttons carry the pressed
// style too, and iOS Safari fires `:active` only where such a listener exists.
export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="mx-auto min-h-dvh w-full max-w-[390px]">
      <TouchActive />
      {children}
    </div>
  );
}
