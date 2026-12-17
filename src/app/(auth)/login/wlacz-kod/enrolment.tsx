"use client";

import { IconGeometry } from "@/components/icons";
import { Button } from "@/components/standard/button";
import { Card } from "@/components/standard/card";

import { useActionState, useEffect, useRef, useState, type ReactNode } from "react";
import { startEnrolment, verifyEnrolment, type EnrolmentStart } from "../../actions";
import { CodeInput } from "../../code-input";
import { ErrorBox } from "../../ui";

// Glyphs drawn inline in the way `src/components/tab-bar.tsx` draws its icons: Lucide geometry
// on a 24 x 24 grid, `currentColor`, stroke 2, round caps and joins. The frame records no glyph
// names; these are Lucide's `key`, `copy` and `check`.
function Glyph({ size, children }: { size: number; children: ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

function KeyGlyph({ size }: { size: number }) {
  return (
    <Glyph size={size}>
      <IconGeometry name="key" />
    </Glyph>
  );
}

function CopyGlyph({ size }: { size: number }) {
  return (
    <Glyph size={size}>
      <IconGeometry name="copy" />
    </Glyph>
  );
}

function CheckGlyph({ size }: { size: number }) {
  return (
    <Glyph size={size}>
      <IconGeometry name="check" />
    </Glyph>
  );
}

// auth-js already returns the QR as `data:image/svg+xml;utf-8,<svg…>` (GoTrueClient.js prepends
// it, although the types' doc comment says the caller should). Strip that prefix if present and
// re-encode the markup, so a `#` inside the SVG cannot cut the data URL short as a fragment.
const QR_PREFIX = "data:image/svg+xml;utf-8,";

function qrSource(qrCode: string) {
  const svg = qrCode.startsWith(QR_PREFIX) ? qrCode.slice(QR_PREFIX.length) : qrCode;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

// The secret as the frame shows it: blocks of four, space-separated. The clipboard gets the
// raw secret, which is what an authenticator app's "enter a key" field expects.
const groupsOfFour = (secret: string) => secret.match(/.{1,4}/g)?.join(" ") ?? secret;

const STEP_LABEL = "t-label text-ink-muted";

// Until the factor exists the frame's three blocks are held open, so nothing jumps.
function Placeholder({ className }: { className: string }) {
  return <div aria-hidden="true" className={`animate-pulse bg-line/60 ${className}`} />;
}

export function Enrolment() {
  const [enrolment, setEnrolment] = useState<EnrolmentStart | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [copied, setCopied] = useState(false);
  const startedFor = useRef<number | null>(null);
  const [state, action, pending] = useActionState(verifyEnrolment, {});

  // Enrolment is started by the browser, once per attempt, and not while the page renders on
  // the server: creating a factor is a write, and a render can be repeated or prefetched. The
  // ref keeps React's development double-run from creating two factors.
  useEffect(() => {
    if (startedFor.current === attempt) return;
    startedFor.current = attempt;
    startEnrolment().then(setEnrolment);
  }, [attempt]);

  const ready = enrolment && !("failed" in enrolment) ? enrolment : null;
  const failed = enrolment !== null && "failed" in enrolment;

  async function copySecret() {
    if (!ready) return;
    try {
      await navigator.clipboard.writeText(ready.secret);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // No clipboard access: the key stays on screen as selectable text.
    }
  }

  return (
    <>
      <p className={STEP_LABEL}>KROK 1 Z 2 · PIERWSZE LOGOWANIE</p>
      <h1 className="t-display text-ink">Włącz kod z aplikacji</h1>
      <p className="t-body text-ink-muted">
        FinHub trzyma dane finansowe, więc oprócz hasła pyta o 6-cyfrowy kod. Dodaj go do
        1Password — raz, na tym telefonie.
      </p>

      {failed ? (
        <>
          <ErrorBox>Brak połączenia z serwerem</ErrorBox>
          <Button
            variant="primary"
            className="w-full"
            onClick={() => {
              setEnrolment(null);
              setAttempt((n) => n + 1);
            }}
          >
            Spróbuj ponownie
          </Button>
        </>
      ) : ready ? (
        <>
          <Button variant="primary" href={ready.uri} className="w-full">
            <KeyGlyph size={16} />
            Dodaj do aplikacji z kodami
          </Button>
          <p className="t-caption text-ink-muted">albo przepisz klucz ręcznie:</p>
          <Card className="flex min-h-10 items-center gap-2.5 px-[13px] py-[11px]">
            <p className="copyable flex-1 t-strong break-words text-ink">
              {groupsOfFour(ready.secret)}
            </p>
            <button
              type="button"
              onClick={copySecret}
              aria-label="Kopiuj klucz"
              className={`press-text relative shrink-0 before:absolute before:top-1/2 before:left-1/2 before:size-11 before:-translate-x-1/2 before:-translate-y-1/2 before:content-[''] ${copied ? "text-accent" : "text-ink-muted"}`}
            >
              {copied ? <CheckGlyph size={16} /> : <CopyGlyph size={16} />}
            </button>
          </Card>
          <Card className="flex h-[100px] items-center gap-3 p-3">
            <div className="size-[76px] shrink-0 overflow-hidden rounded-sm bg-canvas">
              {/* A data URL: there is nothing for next/image to optimise or cache. */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={qrSource(ready.qrCode)} alt="" width={76} height={76} />
            </div>
            <p className="t-caption text-ink-muted">
              Kod QR — gdy logujesz się z komputera, zeskanuj go telefonem.
            </p>
          </Card>
        </>
      ) : (
        <>
          <Placeholder className="h-12 w-full rounded-card" />
          <Placeholder className="h-10 w-full rounded-card" />
          <Placeholder className="h-[100px] w-full rounded-card" />
        </>
      )}

      <p className={STEP_LABEL}>KROK 2 Z 2 · PIERWSZY KOD</p>
      <form action={action} className="flex flex-col gap-3.5">
        <input type="hidden" name="factorId" value={ready?.factorId ?? ""} />
        <CodeInput size="enrolment" />
        {state.error ? <ErrorBox>{state.error}</ErrorBox> : null}
        <Button type="submit" variant="primary" className="w-full" disabled={pending || !ready}>
          Włącz i przejdź dalej
        </Button>
      </form>
    </>
  );
}
