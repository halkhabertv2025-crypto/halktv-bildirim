# WEB_PUSH.md

**Project:** HalkTV Notification Platform  
**Version:** 1.0.0  
**Protocol:** W3C Push API + Web Notifications + VAPID  
**Server library:** `web-push` or maintained equivalent  
**Service worker scope:** HalkTV origin

---

## 1. Scope

This document covers browser subscription, service-worker behavior, VAPID, delivery, click tracking, migration and browser privacy requirements.

Web Push is not FCM-only. Browser push services may include Google, Mozilla, Apple and others.

---

## 2. Architecture

```mermaid
sequenceDiagram
  participant B as Browser
  participant SW as Service Worker
  participant API as HalkTV API
  participant W as Web Push Worker
  participant PS as Browser Push Service

  B->>SW: Register service worker
  B->>B: Request notification permission
  B->>SW: pushManager.subscribe(VAPID public key)
  B->>API: Register endpoint and keys
  W->>API: Load encrypted subscription
  W->>PS: Web Push encrypted request
  PS->>SW: push event
  SW->>B: showNotification
```

---

## 3. Origin and Permission

Permission is tied to the website origin, such as:

```text
https://www.halktv.com.tr
```

Rules:

- Ask only after meaningful user interaction
- Do not prompt immediately on first page load
- Show an explanatory soft prompt first
- Respect `denied` permanently
- Do not repeatedly harass users
- Provide category preferences after subscription

Recommended soft prompt:

```text
Son dakika ve seçtiğiniz kategoriler için bildirim almak ister misiniz?
```

---

## 4. Service Worker

Recommended path:

```text
/push-service-worker.js
```

Keep a stable path and scope.

Responsibilities:

- Handle `push`
- Validate payload shape
- Show notification
- Handle `notificationclick`
- Handle `notificationclose`
- Focus existing tab or open URL
- Send click/open event safely
- Avoid exposing secrets

Minimal conceptual payload:

```json
{
  "v": 1,
  "notificationId": "uuid",
  "title": "Son Dakika",
  "body": "Haber özeti",
  "icon": "/icons/push-icon.png",
  "badge": "/icons/push-badge.png",
  "image": "https://cdn...",
  "url": "https://www.halktv.com.tr/...",
  "tag": "breaking-728394",
  "requireInteraction": false,
  "data": {
    "eventToken": "short-lived-signed-token"
  }
}
```

---

## 5. VAPID

Generate one key pair per organization/environment.

Store:

- Public key in provider configuration
- Private key only in secret manager
- Subject contact as a monitored operational address

VAPID key rotation is disruptive because existing subscriptions may be bound to the application server key. Rotation must use a migration plan and should not be routine.

Never commit VAPID private keys.

---

## 6. Browser Subscription Code

Conceptual TypeScript:

```typescript
export async function subscribeToPush(vapidPublicKey: string): Promise<PushSubscription> {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
    throw new Error('WEB_PUSH_UNSUPPORTED');
  }

  const registration = await navigator.serviceWorker.register('/push-service-worker.js', {
    scope: '/',
  });

  const permission = await Notification.requestPermission();

  if (permission !== 'granted') {
    throw new Error(`NOTIFICATION_PERMISSION_${permission.toUpperCase()}`);
  }

  const existing = await registration.pushManager.getSubscription();

  return (
    existing ??
    registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(vapidPublicKey),
    })
  );
}
```

The API registration payload must include installation ID and browser metadata.

---

## 7. Subscription Storage

Store:

- Endpoint
- Endpoint fingerprint
- P-256 DH public key
- Auth secret
- Device/browser profile
- Permission state
- Last successful send
- Failure count
- Status

Endpoint, `p256dh` and `auth` are sensitive identifiers. Restrict access and logs.

---

## 8. Payload Encryption

Use standard Web Push payload encryption implemented by a maintained library.

Do not implement cryptography manually.

Maximum payload sizes differ across push services. Keep payload small, preferably under 3 KB after encryption overhead.

Do not embed full article content.

---

## 9. Sending

Each Web Push request includes:

- Encrypted payload
- VAPID authorization
- TTL
- Urgency
- Topic where supported

Mapping:

| Platform priority | Web Push urgency |
| ----------------- | ---------------- |
| breaking          | high             |
| high              | high             |
| normal            | normal           |
| low               | low              |

Handle status codes:

|            HTTP | Meaning              | Action                  |
| --------------: | -------------------- | ----------------------- |
|         201/202 | Accepted             | Record accepted         |
|         404/410 | Subscription invalid | Mark invalid            |
|             413 | Payload too large    | Permanent payload error |
|             429 | Throttled            | Retry after delay       |
| 500/502/503/504 | Temporary            | Retry                   |
|         401/403 | VAPID/config problem | Circuit-break provider  |

---

## 10. Notification Display

Use:

- Stable icon
- Monochrome badge where supported
- Optional image
- Descriptive title/body
- Safe HTTPS click URL
- `tag` to collapse duplicate topics where desired

Do not use `requireInteraction` for every notification.

Breaking news may set it selectively, but browser behavior varies.

---

## 11. Click Handling

On click:

1. Close notification
2. Validate target URL against allowed HalkTV origins
3. Find existing client window
4. Focus and navigate when possible
5. Otherwise open a new window
6. Emit event using signed, short-lived event token

Never allow arbitrary unvalidated URLs from push data.

---

## 12. Analytics Semantics

Web Push can reliably record:

- Provider accepted request
- Service worker received push, when client event reaches API
- Notification displayed, when instrumented
- Click
- Close, where supported

Do not call provider acceptance “delivered”.

Event API must be idempotent.

---

## 13. Subscription Refresh and Reconciliation

At each relevant site visit:

- Check service worker registration
- Read current PushSubscription
- Compare endpoint fingerprint with server
- Refresh last-seen metadata
- Re-register changed subscription
- Respect local permission state

If permission is denied:

- Mark subscription blocked/unsubscribed
- Stop prompting

---

## 14. OneSignal Migration

Migration feasibility depends on existing service worker, origin and keys.

Safe strategy:

1. Inventory current OneSignal configuration
2. Do not overwrite production service worker blindly
3. Deploy a compatibility service worker where supported
4. Run old and new systems in a controlled overlap
5. Register returning users into the new backend
6. Avoid duplicate sends by audience ownership flags
7. Track migrated subscription percentage
8. Retire OneSignal after coverage threshold and validation

Do not promise zero re-subscription without inspecting the exact current setup.

---

## 15. Safari and iOS Web Push

Web Push support and behavior differ by OS/browser version.

Implementation must:

- Feature-detect rather than user-agent assume
- Support installed web apps where required
- Use standards-based Push API
- Keep permission UI contextual
- Test current Safari/macOS/iOS combinations before release

---

## 16. Security

- Only HTTPS
- Strict CORS
- Validate all URLs
- Encrypt subscription data at rest
- Do not expose subscription lists
- Use short-lived signed analytics tokens
- Rate-limit event ingestion
- Apply CSP to site
- Pin service-worker path and review changes
- Avoid third-party scripts controlling service worker

A compromised service worker is a major security incident.

---

## 17. Service Worker Update Strategy

- Version payload schema
- Keep backward compatibility for at least one version
- Use staged rollout
- Avoid `skipWaiting()` unless behavior is understood
- Test offline and multi-tab behavior
- Monitor service-worker errors
- Maintain a rollback file

---

## 18. Test Matrix

Browsers:

- Chrome desktop
- Chrome Android
- Edge desktop
- Firefox desktop
- Safari macOS
- Safari/iOS supported web-app configuration

Scenarios:

- New subscribe
- Existing subscribe
- Denied permission
- Revoked permission
- Endpoint rotation
- Notification display
- Click with existing tab
- Click without existing tab
- Invalid endpoint
- 429 retry
- Oversized payload
- Service-worker upgrade
- OneSignal overlap

---

## 19. Codex Implementation Prompt

```text
Read AGENTS.md, docs/DATABASE.md, docs/API_SPEC.md, docs/NOTIFICATION_ENGINE.md and docs/WEB_PUSH.md.

Implement Web Push in a non-production test mode.

Requirements:
- Stable service-worker file and documented scope.
- Browser SDK for feature detection, soft prompt integration, subscribe, reconcile and unsubscribe.
- VAPID public-key endpoint.
- Server adapter using a maintained Web Push library.
- Subscription endpoint/key encryption at rest.
- Correct handling of 201/202, 404/410, 413, 429 and 5xx.
- URL allowlist in notification click handler.
- Idempotent click/display event ingestion.
- Mock mode and local test page.
- Browser unit tests and Playwright E2E scaffolding.
- Never add a real VAPID private key.
```

**End of document**
