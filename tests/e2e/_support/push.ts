/**
 * Push stand-ins for Więcej → Powiadomienia (#148 P2). WebKit under Playwright cannot grant real push,
 * so the page gets a test-only `Notification`, `navigator.serviceWorker` and `pushManager` before any of
 * its own scripts run (`addInitScript`). They record every call in `window.__push`, so a test can assert
 * that permission was asked only from the tap (AC2). Every endpoint is invented and on Apple's push host
 * pattern only so the Server Action accepts it; nothing is ever sent to it.
 */
import type { Page } from "@playwright/test";

export type StubPermission = "default" | "granted" | "denied";

export interface PushStub {
  /** The home-screen app (`navigator.standalone`), or a Safari tab. */
  standalone: boolean;
  /** `Notification.permission` on load. */
  permission: StubPermission;
  /** What the prompt answers, if the page asks. */
  answer?: StubPermission;
  /** The endpoint of a push subscription this browser already has, or none. */
  existing?: string | null;
  /** The endpoint `subscribe()` returns. */
  next?: string;
  /** No `Notification` at all (an old browser). */
  noNotification?: boolean;
}

export interface PushLog {
  requests: number;
  requestedOnVisibility: number;
  subscribes: { userVisibleOnly: boolean; keyBytes: number; permission: string }[];
  unsubscribes: number;
  registers: number;
}

/** An invented endpoint on Apple's push host pattern. */
export const inventedEndpoint = (tag: string) => `https://web.push.apple.com/QInvented-${tag}-${crypto.randomUUID()}`;

export async function stubPush(page: Page, stub: PushStub): Promise<void> {
  await page.addInitScript((s: PushStub) => {
    const log: PushLog = { requests: 0, requestedOnVisibility: 0, subscribes: [], unsubscribes: 0, registers: 0 };
    (window as unknown as { __push: PushLog }).__push = log;
    let permission = s.permission;
    const p256dh = `B${"A".repeat(86)}`;
    const auth = "Q".repeat(22);
    const make = (endpoint: string) => {
      const subscription = {
        endpoint,
        expirationTime: null,
        toJSON: () => ({ endpoint, expirationTime: null, keys: { p256dh, auth } }),
        unsubscribe: async () => { log.unsubscribes += 1; current = null; return true; },
      };
      return subscription;
    };
    let current: ReturnType<typeof make> | null = s.existing ? make(s.existing) : null;
    if (s.noNotification) {
      delete (window as unknown as { Notification?: unknown }).Notification;
    } else {
      class StubNotification {
        static get permission() { return permission; }
        static async requestPermission() {
          log.requests += 1;
          permission = s.answer ?? "granted";
          return permission;
        }
      }
      Object.defineProperty(window, "Notification", { configurable: true, writable: true, value: StubNotification });
    }
    const pushManager = {
      getSubscription: async () => current,
      subscribe: async (options: { userVisibleOnly: boolean; applicationServerKey: ArrayBufferView | ArrayBuffer }) => {
        log.subscribes.push({ userVisibleOnly: options.userVisibleOnly, keyBytes: options.applicationServerKey.byteLength, permission });
        current = make(s.next ?? `https://web.push.apple.com/QInvented-next-${crypto.randomUUID()}`);
        return current;
      },
    };
    const registration = { scope: `${location.origin}/`, active: { state: "activated" }, pushManager, update: async () => {} };
    const container = {
      register: async () => { log.registers += 1; return registration; },
      ready: Promise.resolve(registration),
      getRegistration: async () => registration,
      getRegistrations: async () => [registration],
      controller: null,
      addEventListener: () => {},
      removeEventListener: () => {},
    };
    Object.defineProperty(Navigator.prototype, "serviceWorker", { configurable: true, get: () => container });
    if (s.standalone) Object.defineProperty(Navigator.prototype, "standalone", { configurable: true, get: () => true });
  }, stub);
}

export const pushLog = (page: Page): Promise<PushLog> => page.evaluate(() => (window as unknown as { __push: PushLog }).__push);

/** Whether the build under test carries a VAPID public key (the webServer inherits this process's env). */
export const BUILD_HAS_VAPID_KEY = Boolean(process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY?.trim());
