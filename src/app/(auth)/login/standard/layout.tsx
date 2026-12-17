import type { ReactNode } from "react";
import { notFound } from "next/navigation";

// next.config.ts freezes this flag to 0 or 1 at build time.
export default function StandardDemoLayout({ children }: { children: ReactNode }) {
  if (process.env.FINHUB_STANDARD_DEMOS !== "1") notFound();
  return children;
}
