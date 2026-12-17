"use client";

import { Button } from "@/components/standard/button";

import { IconGeometry } from "@/components/icons";

import { useEffect, useRef, useState, useTransition } from "react";
import { SOSNA_MAX_BYTES } from "@shared/sosna/parse.ts";
import { countBucket } from "@shared/usage/buckets.ts";
import { actionContext, trackAction } from "@/lib/usage/actions";
import { uploadSosnaFile } from "./actions";
import { describeOutcome, FAILED_NOTICE, NOT_SOSNA_NOTICE, type Notice } from "./outcome";

// The upload button and its outcome of the Sosna Bank section (sosna spec §4.3, frames T1, T1b).
// The outcome is shown inside the section, not as a toast. The file is size-checked here, before
// sending (AC5); the Server Action checks again.

export function SosnaUpload() {
  const input = useRef<HTMLInputElement>(null);
  const [pending, startTransition] = useTransition();
  const [notice, setNotice] = useState<Notice | null>(null);

  // The picker closed without a file (#229). The input is emptied after each pick, so a `change` without a file
  // never comes; the browser's `cancel` event is the only sign.
  useEffect(() => {
    const element = input.current;
    if (element === null) return;
    const cancelled = () => trackAction("sosna_upload", { outcome: "cancelled" });
    element.addEventListener("cancel", cancelled);
    return () => element.removeEventListener("cancel", cancelled);
  }, []);

  function onPick(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file === undefined) return;
    if (file.size > SOSNA_MAX_BYTES) {
      trackAction("sosna_upload", { outcome: "failed" });
      setNotice(NOT_SOSNA_NOTICE);
      return;
    }
    setNotice(null);
    // #229: the pick is the action; the answer arrives later, so its context is taken now.
    const context = actionContext();
    const body = new FormData();
    body.set("file", file);
    startTransition(async () => {
      try {
        const outcome = await uploadSosnaFile(body);
        setNotice(describeOutcome(outcome));
        trackAction(
          "sosna_upload",
          outcome.kind === "added" ? { outcome: "uploaded", rows: countBucket(outcome.rowsAdded) } : { outcome: "failed" },
          context,
        );
      } catch {
        setNotice(FAILED_NOTICE);
        trackAction("sosna_upload", { outcome: "failed" }, context);
      }
    });
  }

  return (
    <>
      {notice !== null && (
        <div
          data-testid="sosna-outcome"
          data-tone={notice.tone}
          role={notice.tone === "warn" ? "alert" : "status"}
          className={`rounded-control px-3 py-3 ${notice.tone === "ok" ? "bg-accent-soft" : "bg-warning-bg"}`}
        >
          <p className={`t-body font-bold ${notice.tone === "ok" ? "text-ink" : "text-warning-ink"}`}>
            {notice.title}
          </p>
          {notice.body !== undefined && <p className="t-body text-ink">{notice.body}</p>}
        </div>
      )}
      <input
        ref={input}
        type="file"
        accept=".xml,text/xml"
        data-testid="sosna-file"
        className="hidden"
        onChange={onPick}
      />
      <Button
        type="button"
        data-testid="sosna-upload"
        disabled={pending}
        onClick={() => input.current?.click()}
        className="w-full"
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <IconGeometry name="upload" />
        </svg>
        {pending ? "Wgrywanie…" : "Wgraj plik z Sosna Bank"}
      </Button>
    </>
  );
}
