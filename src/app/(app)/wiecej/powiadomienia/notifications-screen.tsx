"use client";

import { Button } from "@/components/standard/button";
import { Field } from "@/components/standard/field";
import { Card } from "@/components/standard/card";
import { Switch } from "@/components/standard/switch";
import { Sheet, useSheetClose } from "@/components/standard/sheet";
import { IconGeometry } from "@/components/icons";

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import {
  applicationServerKey,
  deviceBlock,
  DENIED_TEXT,
  DEVICE_FAILED_TEXT,
  DEVICE_TAKEN_TEXT,
  DISABLE_TEXT,
  ELSEWHERE_TEXT,
  ELSEWHERE_TITLE,
  ENABLE_CAPTION,
  ENABLE_TEXT,
  KIND_METAS,
  KIND_TITLES,
  KINDS_SECTION_TITLE,
  largeSpendMeta,
  MODE_LINK_TEXT,
  MODE_SHEET_TITLE,
  NEW_ROWS_MODE_TEXT,
  NEW_ROWS_MODES,
  OFF_HERE_TEXT,
  ON_HERE_TEXT,
  parseThresholdZloty,
  PRIVACY_TEXT,
  SAVE_TEXT,
  SETTING_FAILED_TEXT,
  THRESHOLD_FIELD_LABEL,
  THRESHOLD_INVALID_TEXT,
  THRESHOLD_LINK_TEXT,
  THRESHOLD_SHEET_TITLE,
  thresholdFieldText,
  UNAVAILABLE_TEXT,
  type DeviceBlock,
  type PermissionState,
} from "@shared/notify/screen.ts";
import {
  NOTIFICATION_KINDS,
  type NewRowsMode,
  type NotificationKind,
  type NotificationSettings,
} from "@shared/notify/settings.ts";
import { thresholdBucket } from "@shared/usage/buckets.ts";
import type { SettingChange } from "@/lib/notifications/outcome";
import { actionContext, trackAction, useUsageError } from "@/lib/usage/actions";
import { changeSetting, deleteSubscription, hasSubscription, saveSubscription } from "./actions";

// Powiadomienia's client part (#148 P2; spec §4.1, AC1–AC5c, AC8; frames N1a `bFVty`, N1b `dWxOz`,
// N1c `jW351` — every size and colour below is the frame's, through the app's tokens).
//
// THE DEVICE BLOCK. Which one shows is `deviceBlock` (`@shared/notify/screen.ts`) over what this
// browser reports, read after hydration and again whenever the page comes back to the foreground (a
// member who allowed notifications in iOS Settings returns to the right block). Notification
// permission is requested ONLY in `enable`, the button's tap handler (AC2) — never on load.
// "Subscribed" means this browser's push subscription AND a stored row of the member's for its
// endpoint (`hasSubscription`): a subscription the sender deleted (404/410, §8) shows the button
// again, and its tap stores it again without a new prompt (AC5b).
//
// THE KINDS. The member's own settings, editable whatever the device block (§4.1). Each change is
// drawn at once and written by `changeSetting`; a refused write puts the old value back and says so.

/** The VAPID public key, inlined at build time. Missing or malformed: the `unavailable` block. */
const SERVER_KEY = applicationServerKey(process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY);
/** How long the tap waits for the service worker to become active before giving up. */
const WORKER_READY_MS = 10_000;

let warnedNoKey = false;
/** The missing key is logged once per page load, and never the key itself. */
function warnNoKeyOnce(): void {
  if (warnedNoKey) return;
  warnedNoKey = true;
  console.warn("powiadomienia: NEXT_PUBLIC_VAPID_PUBLIC_KEY is missing or malformed; push is not available");
}

function isStandalone(): boolean {
  if (window.matchMedia?.("(display-mode: standalone)").matches) return true;
  return (window.navigator as { standalone?: boolean }).standalone === true; // iOS Safari
}

function isSupported(): boolean {
  return "Notification" in window && "serviceWorker" in navigator;
}

function currentPermission(): PermissionState {
  return isSupported() ? (Notification.permission as PermissionState) : "default";
}

/** This browser's push subscription, if it has a service worker registration and one. */
async function browserSubscription(): Promise<PushSubscription | null> {
  const registration = await navigator.serviceWorker.getRegistration();
  return (await registration?.pushManager?.getSubscription()) ?? null;
}

/** The active registration of `/sw.js`, registering it if the app shell has not yet. */
async function activeRegistration(): Promise<ServiceWorkerRegistration> {
  await navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("service worker not ready")), WORKER_READY_MS);
  });
  try {
    return await Promise.race([navigator.serviceWorker.ready, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

type Device = { block: DeviceBlock; endpoint: string | null };

async function detectDevice(): Promise<Device> {
  const standalone = isStandalone();
  const supported = isSupported();
  const permission = currentPermission();
  let endpoint: string | null = null;
  let subscribed = false;
  if (standalone && supported && permission === "granted") {
    try {
      const subscription = await browserSubscription();
      if (subscription !== null) {
        endpoint = subscription.endpoint;
        const stored = await hasSubscription({ endpoint });
        // A failed check never claims "on": the button stays, and its tap stores the subscription.
        subscribed = stored.ok && stored.subscribed;
      }
    } catch {
      subscribed = false;
    }
  }
  const block = deviceBlock({ standalone, supported, permission, subscribed, keyAvailable: SERVER_KEY !== null });
  if (block === "unavailable") warnNoKeyOnce();
  return { block, endpoint };
}

// ---------------------------------------------------------------------------

export function NotificationsScreen({ initial }: { initial: NotificationSettings }) {
  const [device, setDevice] = useState<Device | null>(null);
  const [busy, setBusy] = useState(false);
  const [deviceError, setDeviceError] = useState<string | null>(null);
  const [settings, setSettings] = useState(initial);
  const [settingError, setSettingError] = useState<string | null>(null);
  const [sheet, setSheet] = useState<"mode" | "threshold" | null>(null);
  useUsageError(deviceError ?? settingError);

  const detect = useCallback(async () => {
    const next = await detectDevice();
    setDevice(next);
  }, []);

  useEffect(() => {
    let live = true;
    const run = () => {
      void detectDevice().then((next) => {
        if (live) setDevice(next);
      });
    };
    run();
    const onVisible = () => {
      if (document.visibilityState === "visible") run();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      live = false;
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  async function enable() {
    if (busy) return;
    const context = actionContext();
    setBusy(true);
    setDeviceError(null);
    try {
      if (!isSupported()) {
        trackAction("notifications_enable", { outcome: "unsupported" }, context);
        setDevice({ block: "elsewhere", endpoint: null });
        return;
      }
      let permission = currentPermission();
      if (permission === "default") {
        // AC2: the one place permission is requested — this tap.
        permission = (await Notification.requestPermission()) as PermissionState;
      }
      trackAction(
        "notifications_enable",
        { outcome: permission === "granted" ? "granted" : permission === "denied" ? "denied" : "dismissed" },
        context,
      );
      if (permission !== "granted") {
        await detect();
        return;
      }
      if (SERVER_KEY === null) {
        warnNoKeyOnce();
        setDevice({ block: "unavailable", endpoint: null });
        return;
      }
      const registration = await activeRegistration();
      if (!registration.pushManager) {
        setDevice({ block: "elsewhere", endpoint: null });
        return;
      }
      // Permission is granted by now, so this asks iOS nothing (AC5b).
      const subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: SERVER_KEY,
      });
      const outcome = await saveSubscription(subscription.toJSON());
      if (outcome.ok) {
        setDevice({ block: "on", endpoint: subscription.endpoint });
      } else if (outcome.reason === "invalid") {
        // Not an iPhone push endpoint (a laptop's installed app): notifications do not work here (§3).
        await subscription.unsubscribe().catch(() => false);
        setDevice({ block: "elsewhere", endpoint: null });
      } else {
        setDeviceError(outcome.reason === "taken" ? DEVICE_TAKEN_TEXT : DEVICE_FAILED_TEXT);
      }
    } catch {
      setDeviceError(DEVICE_FAILED_TEXT);
    } finally {
      setBusy(false);
    }
  }

  async function disable() {
    if (busy) return;
    const context = actionContext();
    setBusy(true);
    setDeviceError(null);
    try {
      const subscription = await browserSubscription().catch(() => null);
      const endpoint = subscription?.endpoint ?? device?.endpoint ?? null;
      if (endpoint !== null) {
        // AC5: the stored row goes first — it is what the sender reads.
        const outcome = await deleteSubscription({ endpoint });
        if (!outcome.ok) {
          setDeviceError(DEVICE_FAILED_TEXT);
          return;
        }
      }
      await subscription?.unsubscribe().catch(() => false);
      // #229: turned off on this device (turning on is `notifications_enable`).
      trackAction("notifications_disable", {}, context);
      await detect();
    } catch {
      setDeviceError(DEVICE_FAILED_TEXT);
    } finally {
      setBusy(false);
    }
  }

  async function change(next: NotificationSettings, write: SettingChange, kind: NotificationKind) {
    const before = settings;
    const context = actionContext();
    setSettings(next);
    setSettingError(null);
    const outcome = await changeSetting(write).catch(() => ({ ok: false as const }));
    if (!outcome.ok) {
      setSettings(before);
      setSettingError(SETTING_FAILED_TEXT);
      return false;
    }
    setSettings(outcome.settings);
    const stored = outcome.settings;
    trackAction(
      "notification_setting_changed",
      {
        kind,
        on: stored.enabled[kind],
        ...(kind === "new_rows" ? { mode: stored.newRowsMode } : {}),
        ...(kind === "large_spend" ? { threshold: thresholdBucket(stored.largeSpendThresholdMinor) } : {}),
      },
      context,
    );
    return true;
  }

  function toggle(kind: NotificationKind, on: boolean) {
    void change({ ...settings, enabled: { ...settings.enabled, [kind]: on } }, { kind, on }, kind);
  }

  function chooseMode(mode: NewRowsMode) {
    if (mode === settings.newRowsMode) return;
    void change({ ...settings, newRowsMode: mode }, { newRowsMode: mode }, "new_rows");
  }

  async function saveThreshold(minor: number): Promise<boolean> {
    if (minor === settings.largeSpendThresholdMinor) return true;
    return change({ ...settings, largeSpendThresholdMinor: minor }, { thresholdMinor: minor }, "large_spend");
  }

  return (
    <div data-sections className="mt-5 flex flex-col gap-(--space-20)">
      <DeviceCard device={device} busy={busy} error={deviceError} onEnable={enable} onDisable={disable} />

      <section className="flex flex-col gap-2">
        <h2 className="t-label text-ink-muted">{KINDS_SECTION_TITLE}</h2>
        <Card
          data-testid="notification-kinds"
          className="flex flex-col py-0.5 [&>*+*]:border-t [&>*+*]:border-line"
        >
          {NOTIFICATION_KINDS.map((kind) => (
            <KindRow
              key={kind}
              kind={kind}
              settings={settings}
              onToggle={(on) => toggle(kind, on)}
              onOpenSheet={setSheet}
            />
          ))}
        </Card>
        {settingError !== null && (
          <p role="alert" className="rounded-control bg-warning-bg px-3 py-2 t-caption font-semibold text-warning-ink">
            {settingError}
          </p>
        )}
      </section>

      <p className="t-meta text-ink-muted">{PRIVACY_TEXT}</p>

      {sheet === "mode" && (
        <ModeSheet current={settings.newRowsMode} onChoose={chooseMode} onClose={() => setSheet(null)} />
      )}
      {sheet === "threshold" && (
        <ThresholdSheet
          currentMinor={settings.largeSpendThresholdMinor}
          onSave={saveThreshold}
          onClose={() => setSheet(null)}
        />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// The device block
// ---------------------------------------------------------------------------

function Icon({ size, className, children }: { size: number; className?: string; children: ReactNode }) {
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
      className={`shrink-0 ${className ?? ""}`}
    >
      {children}
    </svg>
  );
}

// lucide `bell`, `bell-ring`, `smartphone` (the frames' icon set).
const BELL = (
  <>
    <IconGeometry name="bell" />
  </>
);
const BELL_RING = (
  <>
    <IconGeometry name="bell-ring" />
  </>
);
const SMARTPHONE = (
  <>
    <IconGeometry name="smartphone" />
  </>
);

const CARD = "flex w-full flex-col gap-2.5";

function DeviceCard({
  device,
  busy,
  error,
  onEnable,
  onDisable,
}: {
  device: Device | null;
  busy: boolean;
  error: string | null;
  onEnable: () => void;
  onDisable: () => void;
}) {
  const alert =
    error === null ? null : (
      <p role="alert" className="t-caption font-semibold text-warning-ink">
        {error}
      </p>
    );

  // Before the browser has answered: the card's place, empty, so nothing jumps and no button flashes.
  if (device === null) {
    return <Card data-testid="device-block" data-block="checking" aria-busy="true" className={`${CARD} min-h-[76px] p-4`} />;
  }

  const { block } = device;
  if (block === "elsewhere" || block === "denied") {
    return (
      <section data-testid="device-block" data-block={block} className="flex w-full flex-col gap-2 rounded-card bg-new-bg px-(--space-14) py-(--space-12) text-new-ink">
        <div className="flex items-center gap-2">
          <Icon size={16}>{SMARTPHONE}</Icon>
          <h2 className="t-body font-bold">{ELSEWHERE_TITLE}</h2>
        </div>
        <p className="t-caption">{block === "denied" ? DENIED_TEXT : ELSEWHERE_TEXT}</p>
      </section>
    );
  }

  if (block === "on") {
    return (
      <Card data-testid="device-block" data-block="on" className={`${CARD} px-4 py-3.5`}>
        <div className="flex items-center gap-2.5">
          <Icon size={16} className="text-accent">
            {BELL_RING}
          </Icon>
          <p className="min-w-0 flex-1 t-body font-semibold text-ink">{ON_HERE_TEXT}</p>
        </div>
        <Button
          type="button"
          data-track="notifications-disable"
          disabled={busy}
          onClick={onDisable}
          variant="destructive-text" className="w-fit text-left"
        >
          {DISABLE_TEXT}
        </Button>
        {alert}
      </Card>
    );
  }

  // `ask`, `enable` (AC1, AC5b) and `unavailable`: N1a.
  const unavailable = block === "unavailable";
  return (
    <Card data-testid="device-block" data-block={block} className={`${CARD} p-4`}>
      <p className="t-body font-semibold text-ink">{OFF_HERE_TEXT}</p>
      <Button
        type="button"
        data-track="notifications-enable"
        disabled={busy || unavailable}
        aria-disabled={unavailable || undefined}
        onClick={onEnable}
        className="w-full"
      >
        <Icon size={16}>{BELL}</Icon>
        {ENABLE_TEXT}
      </Button>
      <p className="t-meta text-ink-muted">{unavailable ? UNAVAILABLE_TEXT : ENABLE_CAPTION}</p>
      {alert}
    </Card>
  );
}

// ---------------------------------------------------------------------------
// The kinds
// ---------------------------------------------------------------------------

function kindMeta(kind: NotificationKind, settings: NotificationSettings): string {
  if (kind === "new_rows") return NEW_ROWS_MODE_TEXT[settings.newRowsMode];
  if (kind === "large_spend") return largeSpendMeta(settings.largeSpendThresholdMinor);
  return KIND_METAS[kind];
}

function KindRow({
  kind,
  settings,
  onToggle,
  onOpenSheet,
}: {
  kind: NotificationKind;
  settings: NotificationSettings;
  onToggle: (on: boolean) => void;
  onOpenSheet: (sheet: "mode" | "threshold") => void;
}) {
  const titleId = useId();
  const metaId = useId();
  const checked = settings.enabled[kind];
  const link =
    kind === "new_rows"
      ? { sheet: "mode" as const, text: MODE_LINK_TEXT, track: "notifications-mode", label: "Tryb nowych transakcji" }
      : kind === "large_spend"
        ? { sheet: "threshold" as const, text: THRESHOLD_LINK_TEXT, track: "notifications-threshold", label: "Próg dużego wydatku" }
        : null;
  return (
    <div data-testid="notification-kind" data-kind={kind} className="flex items-center gap-2.5 px-(--space-14) py-[13px]">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span id={titleId} className="t-body font-semibold text-ink">
          {KIND_TITLES[kind]}
        </span>
        <span id={metaId} data-testid="notification-kind-meta" className="t-meta text-ink-muted">
          {kindMeta(kind, settings)}
        </span>
      </div>
      {link !== null && (
        <Button
          type="button"
          data-track={link.track}
          aria-label={link.label}
          onClick={() => onOpenSheet(link.sheet)}
          variant="text" className="shrink-0 whitespace-nowrap"
        >
          {link.text}
        </Button>
      )}
      <Switch data-track="notifications-switch" checked={checked} aria-labelledby={titleId} aria-describedby={metaId} onCheckedChange={onToggle} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// The two sheets (native modal `<dialog>`s, as the app's other sheets)
// ---------------------------------------------------------------------------

function CheckIcon() {
  return (
    <Icon size={16} className="text-accent">
      <IconGeometry name="check" />
    </Icon>
  );
}

/** „Tryb ›”: the two modes of (a); a tap picks one and closes the sheet. */
function ModeSheet({
  current,
  onChoose,
  onClose,
}: {
  current: NewRowsMode;
  onChoose: (mode: NewRowsMode) => void;
  onClose: () => void;
}) {
  const changed = useRef(false);
  return (
    <Sheet title={MODE_SHEET_TITLE} onClose={() => {
      trackAction("notification_sheet_closed", { sheet: "mode", changed: changed.current });
      onClose();
    }}>
      <ModeOptions current={current} onChoose={(mode) => {
        changed.current = mode !== current;
        onChoose(mode);
      }} />
    </Sheet>
  );
}

function ModeOptions({ current, onChoose }: { current: NewRowsMode; onChoose: (mode: NewRowsMode) => void }) {
  const close = useSheetClose();
  return (
    <div data-testid="mode-sheet" role="radiogroup" aria-label={MODE_SHEET_TITLE} className="flex flex-col">
      {NEW_ROWS_MODES.map((mode, index) => (
        <Button key={mode} variant="text" role="radio" aria-checked={mode === current}
          onClick={() => { onChoose(mode); close(); }}
          className={`justify-between! gap-3 py-[13px] text-left text-ink! ${index > 0 ? "border-t border-line" : ""}`}>
          <span className={`t-strong ${mode === current ? "font-bold" : "font-normal"}`}>{NEW_ROWS_MODE_TEXT[mode]}</span>
          {mode === current && <CheckIcon />}
        </Button>
      ))}
    </div>
  );
}

/** „Próg ›”: (e)'s threshold in whole złoty (> 0). Saved with „Zapisz”; the sheet closes once stored. */
function ThresholdSheet({
  currentMinor,
  onSave,
  onClose,
}: {
  currentMinor: number;
  onSave: (minor: number) => Promise<boolean>;
  onClose: () => void;
}) {

  const fieldId = useId();
  const messageId = useId();
  const field = useRef<HTMLInputElement>(null);
  const [text, setText] = useState(thresholdFieldText(currentMinor));
  const [invalid, setInvalid] = useState(false);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [stored, setStored] = useState(false);
  // #229: whether a different threshold was stored before the sheet closed.
  const changed = useRef(false);

  useEffect(() => {
    field.current?.focus({ preventScroll: true });
  }, []);

  async function save() {
    if (saving) return;
    const minor = parseThresholdZloty(text);
    if (minor === null) {
      setInvalid(true);
      field.current?.focus();
      return;
    }
    setSaving(true);
    setFailed(false);
    const stored = await onSave(minor);
    setSaving(false);
    // A refused write keeps the sheet open with the amount typed, and says so.
    if (stored) {
      changed.current = minor !== currentMinor;
      setStored(true);
    } else setFailed(true);
  }

  return (
    <Sheet title={THRESHOLD_SHEET_TITLE} busy={saving} onClose={() => {
      trackAction("notification_sheet_closed", { sheet: "threshold", changed: changed.current });
      onClose();
    }}>
      <CloseAfterSave stored={stored} />
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
        aria-busy={saving}
        data-testid="threshold-sheet" className="flex flex-col gap-3"
      >
        <div>
          <Field ref={field} id={fieldId} label={THRESHOLD_FIELD_LABEL} kind="amount" value={text}
            onChange={(event) => { setText(event.target.value); setInvalid(false); setFailed(false); }}
            inputMode="numeric" autoComplete="off" enterKeyHint="done" aria-invalid={invalid}
            aria-describedby={failed ? messageId : undefined}
            error={invalid ? THRESHOLD_INVALID_TEXT : undefined} />
        </div>
        {failed && <p id={messageId} role="alert" className="t-caption font-semibold text-warning-ink">{SETTING_FAILED_TEXT}</p>}
        <Button
          type="submit"
          disabled={saving}
          className="w-full"
        >
          {SAVE_TEXT}
        </Button>
      </form>
    </Sheet>
  );
}

function CloseAfterSave({ stored }: { stored: boolean }) {
  const close = useSheetClose();
  useEffect(() => {
    if (!stored) return;
    // Let Sheet observe the completed request before asking it to close.
    const timer = window.setTimeout(close, 0);
    return () => window.clearTimeout(timer);
  }, [stored, close]);
  return null;
}
