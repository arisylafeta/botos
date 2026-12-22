self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("push", (event) => {
  let payload = {};
  if (event.data) {
    try {
      payload = event.data.json() ?? {};
    } catch {
      payload = { body: event.data.text() };
    }
  }

  const title =
    typeof payload.title === "string" && payload.title.trim()
      ? payload.title
      : "Supabots";
  const body = typeof payload.body === "string" ? payload.body : "";
  const icon =
    typeof payload.icon === "string" && payload.icon.trim()
      ? payload.icon
      : "/icon-192.png";
  const badge =
    typeof payload.badge === "string" && payload.badge.trim()
      ? payload.badge
      : "/icon-192.png";
  const tag =
    typeof payload.tag === "string" && payload.tag.trim()
      ? payload.tag
      : "supabots-notification";
  const url =
    typeof payload.url === "string" &&
    payload.url.startsWith("/") &&
    !payload.url.startsWith("//")
      ? payload.url
      : "/";

  const isTest = tag === "supabots-test";

  event.waitUntil(
    (async () => {
      // Suppress push banners while the user is actively looking at Supabots (except explicit test pushes).
      if (!isTest) {
        const windows = await self.clients.matchAll({
          type: "window",
          includeUncontrolled: true,
        });
        const appInFocus = windows.some(
          (client) => client.visibilityState === "visible" && client.focused,
        );
        if (appInFocus) return;
      }

      await Promise.all([
        self.registration.showNotification(title, {
          body,
          icon,
          badge,
          tag,
          renotify: true,
          data: { url },
        }),
        typeof self.navigator?.setAppBadge === "function"
          ? self.navigator.setAppBadge().catch(() => {})
          : Promise.resolve(),
      ]);
    })(),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const rawUrl = event.notification.data?.url;
  const targetUrl =
    typeof rawUrl === "string" &&
    rawUrl.startsWith("/") &&
    !rawUrl.startsWith("//")
      ? rawUrl
      : "/";

  event.waitUntil(
    (async () => {
      if (typeof self.navigator?.clearAppBadge === "function") {
        await self.navigator.clearAppBadge().catch(() => {});
      }
      const windowClients = await self.clients.matchAll({
        type: "window",
        includeUncontrolled: true,
      });
      const sameOrigin = windowClients.find((client) => {
        try {
          return new URL(client.url).origin === self.location.origin;
        } catch {
          return false;
        }
      });
      if (sameOrigin) {
        if (typeof sameOrigin.navigate === "function") {
          await sameOrigin.navigate(targetUrl).catch(() => {});
        }
        return sameOrigin.focus();
      }
      return self.clients.openWindow(targetUrl);
    })(),
  );
});
