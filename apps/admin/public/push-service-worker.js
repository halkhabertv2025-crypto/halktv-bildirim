'use strict';

const PULSE_PAYLOAD_VERSIONS = new Set([1, 2]);
const PULSE_ALLOWED_ORIGINS = new Set([self.location.origin, 'https://www.halktv.com.tr']);

function pulseSafeUrl(value) {
  try {
    const url = new URL(value, self.location.origin);
    return url.protocol === 'https:' && PULSE_ALLOWED_ORIGINS.has(url.origin)
      ? url.href
      : self.location.origin;
  } catch {
    return self.location.origin;
  }
}

function pulsePayload(raw) {
  if (!raw || typeof raw !== 'object' || !PULSE_PAYLOAD_VERSIONS.has(raw.v)) return null;
  const notification = raw.v === 1 ? raw : raw.notification;
  if (
    !notification ||
    typeof notification.title !== 'string' ||
    typeof notification.body !== 'string' ||
    typeof raw.notificationId !== 'string'
  ) {
    return null;
  }
  return {
    notificationId: raw.notificationId,
    title: notification.title,
    body: notification.body,
    icon: notification.icon,
    badge: notification.badge,
    image: notification.image,
    url: pulseSafeUrl(notification.url || raw.url || self.location.origin),
    tag: notification.tag,
    requireInteraction: Boolean(notification.requireInteraction),
    eventToken: raw.eventToken || (raw.data && raw.data.eventToken),
  };
}

function pulseEventId() {
  return self.crypto && typeof self.crypto.randomUUID === 'function'
    ? self.crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

async function pulseTrack(eventType, data) {
  if (!data || typeof data.eventToken !== 'string') return;
  await fetch('/api/v1/sdk/notification-events', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      eventId: pulseEventId(),
      eventType,
      eventToken: data.eventToken,
      occurredAt: new Date().toISOString(),
      metadata: {},
    }),
  }).catch(() => undefined);
}

self.addEventListener('push', (event) => {
  let raw;
  try {
    raw = event.data ? event.data.json() : null;
  } catch {
    raw = null;
  }
  const payload = pulsePayload(raw);
  if (!payload) return;
  event.waitUntil(
    self.registration
      .showNotification(payload.title, {
        body: payload.body,
        icon: payload.icon,
        badge: payload.badge,
        image: payload.image,
        tag: payload.tag,
        requireInteraction: payload.requireInteraction,
        data: {
          notificationId: payload.notificationId,
          eventToken: payload.eventToken,
          url: payload.url,
        },
      })
      .then(() => pulseTrack('displayed', payload)),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  const destination = pulseSafeUrl(data.url || self.location.origin);
  event.waitUntil(
    Promise.all([
      pulseTrack('opened', data),
      pulseTrack('clicked', data),
      self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async (windows) => {
        for (const client of windows) {
          if (new URL(client.url).origin === new URL(destination).origin) {
            if ('navigate' in client) await client.navigate(destination);
            return client.focus();
          }
        }
        return self.clients.openWindow(destination);
      }),
    ]),
  );
});

self.addEventListener('notificationclose', (event) => {
  event.waitUntil(pulseTrack('dismissed', event.notification.data || {}));
});
