import type { Metadata, Viewport } from "next";
import { Figtree } from "next/font/google";
import type { ReactNode } from "react";
import { TopBand } from "@/components/top-band";
import "./globals.css";
import { HydratedMarker } from "./hydrated-marker";

// Self-hosted by Next at build time: the browser never calls Google Fonts.
// latin-ext carries the Polish letters (ą ć ę ł ń ó ś ź ż).
const figtree = Figtree({
  subsets: ["latin", "latin-ext"],
  variable: "--font-figtree",
  display: "swap",
});

export const metadata: Metadata = {
  title: "FinHub",
  description: "Finanse domowe",
  manifest: "/manifest.webmanifest",
  appleWebApp: {
    capable: true,
    title: "FinHub",
    statusBarStyle: "default",
  },
  // Numbers such as amounts and account numbers must not turn into phone links on iOS.
  formatDetection: { telephone: false },
  // Next emits only the unprefixed `mobile-web-app-capable` for `appleWebApp.capable`;
  // the spec (§4.1) names the Apple one, which older iOS versions read.
  other: { "apple-mobile-web-app-capable": "yes" },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  // Without `cover`, env(safe-area-inset-*) is always 0 on iOS.
  viewportFit: "cover",
  themeColor: "#f6f3ea",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="pl">
      <body
        className={`${figtree.variable} bg-canvas font-sans text-ink antialiased tabular-nums`}
      >
        {children}
        <TopBand />
        <HydratedMarker />
      </body>
    </html>
  );
}
