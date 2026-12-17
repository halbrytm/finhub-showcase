"use client";

import { Button } from "@/components/standard/button";

import { useState } from "react";
import { trackAction } from "@/lib/usage/actions";

// "Kopiuj" for the renewal command (spec §4.4): the Clipboard API, nothing else. `level` is the bank's consent
// level, for the usage event (#229); absent when the box is shown for a sync failure and not for the consent.
export function CopyButton({ text, testId, level }: { text: string; testId: string; level?: "14d" | "3d" | "expired" }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      type="button"
      data-testid={testId}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          trackAction("renewal_command_copied", level === undefined ? {} : { level });
          setCopied(true);
          setTimeout(() => setCopied(false), 2000);
        } catch {
          // No clipboard permission: the block above stays selectable.
        }
      }}
      variant="secondary" size="small"
    >
      {copied ? "Skopiowano" : "Kopiuj"}
    </Button>
  );
}
