# FCM.md

**Project:** HalkTV Notification Platform  
**Version:** 1.0.0  
**Provider:** Firebase Cloud Messaging HTTP v1  
**Server SDK:** Firebase Admin SDK  
**Platforms:** Android and iOS through FCM

---

## 1. Scope

This document defines mobile token registration, provider configuration, payload mapping, batching, errors, analytics and security.

FCM is the transport provider. The HalkTV platform remains the source of truth for subscriptions, segments and send history.

---

## 2. Firebase Projects

Use separate Firebase projects or strictly separated credentials for:

- Development
- Staging
- Production

Never use production credentials in local development.

Required metadata in database:

- Firebase project ID
- Environment
- Provider enabled state
- Secret reference

Service-account JSON remains in a secret manager or mounted secret.

---

## 3. Mobile Registration Flow

```mermaid
sequenceDiagram
  participant A as Mobile App
  participant F as Firebase SDK
  participant API as HalkTV API
  participant DB as PostgreSQL

  A->>F: Request FCM token
  F-->>A: Token
  A->>API: Register installation and token
  API->>API: Fingerprint and encrypt token
  API->>DB: Upsert device and subscription
  API-->>A: Device/subscription IDs
```

The app must re-register when:

- Token refresh callback fires
- App version changes
- User logs in/out
- Topic preferences change
- App returns after a long absence

---

## 4. Token Storage

Store:

- SHA-256 token fingerprint for deduplication
- Encrypted token ciphertext
- Platform
- Firebase provider configuration
- Installation ID
- Environment
- Last seen
- Last success/failure
- Invalid reason

Raw tokens must not appear in logs, analytics or admin responses.

---

## 5. Android Client Responsibilities

- Initialize Firebase Messaging
- Request runtime notification permission where required
- Retrieve token
- Handle token refresh
- Register token with HalkTV API
- Handle foreground messages
- Handle data for routing
- Track notification opens
- Provide category preferences

Use stable installation ID independent of FCM token.

---

## 6. iOS Client Responsibilities

- Request user notification permission
- Register for remote notifications
- Configure APNs/Firebase integration
- Retrieve FCM token
- Handle token refresh
- Register token with HalkTV API
- Support notification service extension when rich media is used
- Track opens
- Respect provisional/denied permission states

APNs configuration is managed through Firebase but still requires correct Apple credentials.

---

## 7. Common Payload

```json
{
  "notification": {
    "title": "Son Dakika",
    "body": "Haber özeti",
    "imageUrl": "https://cdn..."
  },
  "data": {
    "notificationId": "uuid",
    "clickUrl": "https://www.halktv.com.tr/...",
    "newsId": "728394",
    "eventToken": "signed-short-lived-token"
  },
  "ttlSeconds": 1800,
  "priority": "breaking",
  "collapseKey": "breaking-728394"
}
```

All FCM data values must be strings.

---

## 8. Android Mapping

High priority only for genuinely time-sensitive user-visible notifications.

Conceptual:

```typescript
const android = {
  priority: priority === 'breaking' ? 'high' : 'normal',
  ttl: ttlMilliseconds,
  collapseKey,
  notification: {
    channelId: priority === 'breaking' ? 'breaking_news' : 'news',
    sound: 'default',
    imageUrl,
  },
};
```

Notification channels are controlled by the app and should include:

- Breaking News
- General News
- Category-specific optional channels

Do not bypass user channel preferences.

---

## 9. iOS Mapping

Conceptual APNs payload:

```json
{
  "headers": {
    "apns-priority": "10",
    "apns-expiration": "1784011800",
    "apns-collapse-id": "breaking-728394"
  },
  "payload": {
    "aps": {
      "alert": {
        "title": "Son Dakika",
        "body": "Haber özeti"
      },
      "sound": "default",
      "mutable-content": 1
    }
  }
}
```

Use `content-available` only for legitimate background update use cases.

---

## 10. Batch Sending

Firebase Admin multicast batch size: maximum 500 tokens.

Workflow:

1. Load encrypted tokens for batch
2. Decrypt in worker memory
3. Build one common payload
4. Send batch
5. Process response index-by-index
6. Zero sensitive buffers where practical
7. Record normalized results
8. Mark invalid tokens
9. Retry temporary failures only

Never place plaintext tokens in BullMQ.

---

## 11. Error Normalization

Normalize provider-specific errors:

| FCM category                      | Internal status | Retry |
| --------------------------------- | --------------- | ----- |
| registration-token-not-registered | invalid_token   | No    |
| invalid-registration-token        | invalid_token   | No    |
| invalid-argument payload          | failed          | No    |
| sender-id-mismatch                | failed/config   | No    |
| authentication/permission         | failed/config   | No    |
| quota-exceeded                    | throttled       | Yes   |
| unavailable                       | failed/temp     | Yes   |
| internal-error                    | failed/temp     | Yes   |
| timeout/network                   | unknown/temp    | Yes   |

Store normalized code and a sanitized provider code.

---

## 12. Token Rotation and Duplicates

A token may move between users or installations.

Registration upsert rules:

- Token fingerprint unique per provider/environment
- New registration reassigns according to trusted installation/auth context
- Previous association is audited
- Logging out clears external user association but may preserve anonymous installation
- Duplicate active rows are prohibited

---

## 13. Topics

The platform should normally resolve topics itself and send to stored tokens.

FCM topics may be used only when:

- Semantics are simple
- Provider-side fanout tradeoffs are accepted
- Per-recipient delivery analytics are not required

Initial release should use platform-managed topics for consistency across web and mobile.

---

## 14. Analytics

FCM request acceptance is not equivalent to device display.

Platform events:

- accepted by FCM
- app received, when instrumented
- opened
- clicked/deep-linked

Mobile app should send idempotent event IDs.

Deep links must be allowlisted and validated.

---

## 15. App Migration from OneSignal

Recommended mobile migration:

1. Add new HalkTV registration client while OneSignal remains installed
2. Release app update
3. Register refreshed FCM token in new backend
4. Mark installation migrated
5. Avoid duplicate sends by cohort
6. Monitor app-version adoption
7. Remove OneSignal SDK in a later release
8. Continue old provider only for non-migrated versions during overlap

Users should generally not need to grant permission again when the operating-system permission remains granted, but token/provider migration must be tested for the exact app configuration.

---

## 16. Security

- Least-privilege Firebase service account
- Separate projects/environments
- Secrets mounted at runtime
- No service account in repository or image
- Private worker network
- Token encryption at rest
- Sanitized errors
- Restricted provider test endpoint
- Audit provider configuration changes
- Alert on authentication failure

---

## 17. Testing

Use a dedicated Firebase test project.

Required tests:

- Android token registration
- iOS token registration
- Token refresh
- Duplicate token upsert
- 500-token batching
- Mixed per-token results
- Invalid-token cleanup
- Quota error retry
- Provider authentication failure circuit breaker
- High/normal priority mapping
- TTL and collapse key
- Rich image payload
- App open event
- OneSignal overlap cohort

Real production tokens are prohibited in automated tests.

---

## 18. Codex Implementation Prompt

```text
Read AGENTS.md, docs/DATABASE.md, docs/API_SPEC.md, docs/NOTIFICATION_ENGINE.md and docs/FCM.md.

Implement the FCM provider adapter behind the existing provider interface.

Requirements:
- Firebase Admin SDK and HTTP v1 behavior.
- Maximum 500 tokens per multicast call.
- Credentials loaded only from a secret reference/environment.
- Token encryption and fingerprint lookup.
- Android and APNs payload mapping.
- Per-token response normalization.
- Retry only transient failures.
- Mark unregistered/invalid tokens invalid.
- Circuit-break provider-level authentication failures.
- Mock adapter and dedicated test-project configuration.
- Never include production service-account JSON.
- Add tests for batching, mapping, mixed responses and invalid-token cleanup.
```

**End of document**
