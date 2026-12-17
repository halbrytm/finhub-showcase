/*
 * FinHub's service worker (#148 P2; spec .ai/specs/2026-10-24-push-notifications.md §4.2 „Tap opens”,
 * §7, AC19). It does two things and nothing else: shows a push as a notification, and opens the
 * notification's screen when it is tapped. No `fetch` handler, no cache: the app's network behaviour
 * is exactly what it was before this file existed.
 *
 * The push payload is P1's (`supabase/functions/_shared/notify/payload.ts`):
 * `{ "title": "FinHub", "body": <Polish text>, "path": <the app path a tap opens>, "kind"?: <one of
 * the five kinds> }`. `kind` (P2 round 2) is kept in the notification's data and handed to the
 * tapped screen in the marker, `#powiadomienie=<kind>`; an unknown or missing kind gives the bare
 * marker.
 *
 * A plain script, served as `/sw.js` (registered from the app shell, `src/components/service-worker.tsx`),
 * so it imports nothing. It refers to its global only as `self`, so it can be evaluated in isolation
 * with a stand-in `self`.
 */

/* The fragment appended to a tapped notification's path, so the first screen reports
 * `screen_viewed.via = notification` (and, with `=<kind>`, `notification_kind`). Same values as
 * `NOTIFICATION_MARKER` and `NOTIFICATION_KINDS` in supabase/functions/_shared/notify/marker.ts and
 * settings.ts. */
var NOTIFICATION_MARKER = "#powiadomienie";
var NOTIFICATION_KINDS = ["new_rows", "broken", "deadline", "large_spend", "month_ready"];
var DEFAULT_TITLE = "FinHub";

/* `kind` if it is one of the five, else null. */
function knownKind(kind) {
  return typeof kind === "string" && NOTIFICATION_KINDS.indexOf(kind) !== -1 ? kind : null;
}

/*
 * Whether `path` is an app-relative path this worker may open: a string that starts with a single
 * "/", with no backslash, whitespace or control character, that resolves to this worker's own
 * origin. The same rule as P1's `buildNotificationPayload`, plus the origin check. Anything else —
 * "//host", "https://…", "javascript:…", "", a non-string — is refused.
 */
function isAppPath(path) {
  if (typeof path !== "string" || path.charAt(0) !== "/" || path.charAt(1) === "/") return false;
  if (/[\s\\\u0000-\u001f\u007f]/.test(path)) return false;
  var url;
  try {
    url = new URL(path, self.location.origin);
  } catch {
    return false;
  }
  return url.origin === self.location.origin;
}

/* The URL a tap opens: the path on this origin with the marker — `#powiadomienie=<kind>` for a known
 * kind, `#powiadomienie` otherwise — or null for a refused path. A path that carries its own
 * fragment keeps it, and goes without the marker. */
function targetUrl(path, kind) {
  if (!isAppPath(path)) return null;
  var url = new URL(path, self.location.origin);
  if (url.hash === "") {
    var known = knownKind(kind);
    url.hash = known === null ? NOTIFICATION_MARKER : NOTIFICATION_MARKER + "=" + known;
  }
  return url.href;
}

/* The payload as `{title, body, path}`. A push must always show a notification (§7; iOS ends a
 * subscription whose pushes show nothing), so an unreadable payload still shows the title. */
function readPayload(data) {
  var payload = null;
  if (data) {
    try {
      payload = data.json();
    } catch {
      payload = null;
    }
  }
  if (typeof payload !== "object" || payload === null) payload = {};
  return {
    title: typeof payload.title === "string" && payload.title.trim() !== "" ? payload.title : DEFAULT_TITLE,
    body: typeof payload.body === "string" ? payload.body : "",
    path: isAppPath(payload.path) ? payload.path : null,
    kind: knownKind(payload.kind),
  };
}

self.addEventListener("install", function () {
  // A new version takes over at once: it has no cache to migrate.
  self.skipWaiting();
});

self.addEventListener("activate", function (event) {
  // Control already-open pages, so a tap can navigate the window that is open rather than a new one.
  event.waitUntil(self.clients.claim());
});

self.addEventListener("push", function (event) {
  var payload = readPayload(event.data);
  event.waitUntil(
    self.registration.showNotification(payload.title, {
      body: payload.body,
      data: { path: payload.path, kind: payload.kind },
    }),
  );
});

/*
 * A tap (AC19): focus an open FinHub window and navigate it to the notification's path; with no
 * window open, or when the open one cannot be navigated, open a new one at the path. A path that is
 * not app-relative is refused: nothing is navigated — an open window is focused as it is, and with
 * none the app opens at its start ("/").
 */
self.addEventListener("notificationclick", function (event) {
  event.notification.close();
  var data = event.notification.data;
  var target =
    data && typeof data === "object" ? targetUrl(data.path, data.kind) : null;

  event.waitUntil(
    self.clients
      .matchAll({ type: "window", includeUncontrolled: true })
      .then(function (windows) {
        var open = null;
        for (var i = 0; i < windows.length; i++) {
          if (new URL(windows[i].url).origin === self.location.origin) {
            open = windows[i];
            break;
          }
        }
        if (open === null) return self.clients.openWindow(target === null ? "/" : target);
        return new Promise(function (resolve) {
          resolve(open.focus());
        })
          .then(function (focused) {
            if (target === null) return focused;
            var client = focused || open;
            return new Promise(function (resolve) {
              resolve(client.navigate(target));
            }).then(function (navigated) {
              // `navigate` resolves to null when the page is not this origin's any more.
              return navigated || self.clients.openWindow(target);
            });
          })
          .catch(function () {
            // An uncontrolled window cannot be navigated (`navigate` rejects): open the path instead.
            return target === null ? null : self.clients.openWindow(target);
          });
      }),
  );
});
