# API_SPEC.md

**Project:** HalkTV Notification Platform  
**Version:** 1.0.0  
**Protocol:** HTTPS REST/JSON  
**API prefix:** `/api/v1`  
**Specification target:** OpenAPI 3.1  
**Authentication:** Bearer JWT or scoped API key  
**Default timezone:** UTC  
**Application timezone:** Europe/Istanbul

---

## 1. Purpose

This document defines the public and administrative API contract for the platform.

The API is used by:

- Admin Panel
- HalkTV CMS
- Android and iOS applications
- Web Push SDK
- Background workers
- Analytics clients
- Operational tooling

The API must be versioned, idempotent where relevant and safe for bulk notification operations.

---

## 2. General Rules

### 2.1 Base URL

```text
https://bildirim-api.halktv.com.tr/api/v1
```

Staging:

```text
https://bildirim-api-staging.halktv.com.tr/api/v1
```

### 2.2 Content type

```http
Content-Type: application/json
Accept: application/json
```

### 2.3 Request identifiers

Every request may provide:

```http
X-Request-Id: 0190f2d2-...
```

The server generates one when absent and returns it in the response.

### 2.4 Idempotency

Required for:

- `POST /notifications`
- `POST /notifications/{id}/send`
- `POST /notifications/{id}/schedule`
- `POST /devices/register`
- webhook event ingestion

Header:

```http
Idempotency-Key: cms-news-728394-push-v1
```

The same key with a different request body returns `409 IDEMPOTENCY_CONFLICT`.

### 2.5 Pagination

Cursor pagination:

```text
GET /notifications?limit=50&after=eyJpZCI6...
```

Response:

```json
{
  "data": [],
  "page": {
    "limit": 50,
    "nextCursor": null,
    "hasMore": false
  }
}
```

Maximum `limit`: 100.

### 2.6 Error format

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Request validation failed.",
    "requestId": "0190f2d2-...",
    "details": [
      {
        "field": "title",
        "message": "Maximum length is 160."
      }
    ]
  }
}
```

### 2.7 Standard status codes

| Code | Meaning                              |
| ---: | ------------------------------------ |
|  200 | Successful read or update            |
|  201 | Resource created                     |
|  202 | Accepted for asynchronous processing |
|  204 | Successful operation without body    |
|  400 | Validation error                     |
|  401 | Not authenticated                    |
|  403 | Insufficient permission or IP denied |
|  404 | Resource not found                   |
|  409 | State or idempotency conflict        |
|  422 | Semantically invalid request         |
|  429 | Rate limited                         |
|  500 | Internal error                       |
|  503 | Provider or dependency unavailable   |

---

## 3. Authentication Endpoints

### `POST /auth/login`

Public.

Request:

```json
{
  "email": "editor@example.com",
  "password": "secret",
  "mfaCode": "123456"
}
```

Response:

```json
{
  "accessToken": "jwt",
  "expiresIn": 900,
  "refreshToken": "opaque-token",
  "user": {
    "id": "uuid",
    "email": "editor@example.com",
    "displayName": "Editor",
    "roles": ["editor"]
  },
  "mfaRequired": false
}
```

Rate limit: 5 attempts per 15 minutes per account and IP.

### `POST /auth/refresh`

Request:

```json
{
  "refreshToken": "opaque-token"
}
```

Rotates refresh token. Reuse of a previous token revokes its session family.

### `POST /auth/logout`

Revokes current session.

### `POST /auth/logout-all`

Permission: authenticated user.

Revokes all sessions for current user.

### `GET /auth/me`

Returns current user, roles, permissions and session metadata.

### `POST /auth/password/forgot`

Always returns `202` to avoid account enumeration.

### `POST /auth/password/reset`

Consumes a one-time reset token.

### `POST /auth/mfa/totp/setup`

Returns an enrollment secret only after password reauthentication.

### `POST /auth/mfa/totp/verify`

Activates TOTP.

### `POST /auth/mfa/recovery-codes/regenerate`

Requires MFA and password reauthentication.

---

## 4. User and Role Endpoints

### Users

```text
GET    /users
POST   /users
GET    /users/{userId}
PATCH  /users/{userId}
DELETE /users/{userId}
POST   /users/{userId}/roles
DELETE /users/{userId}/roles/{roleId}
POST   /users/{userId}/unlock
POST   /users/{userId}/disable
POST   /users/{userId}/enable
```

Permissions:

- `users.read`
- `users.manage`

Create request:

```json
{
  "email": "editor@example.com",
  "displayName": "News Editor",
  "roleIds": ["uuid"],
  "sendInvitation": true
}
```

### Roles and permissions

```text
GET    /roles
POST   /roles
GET    /roles/{roleId}
PATCH  /roles/{roleId}
DELETE /roles/{roleId}
GET    /permissions
PUT    /roles/{roleId}/permissions
```

System roles cannot be deleted.

---

## 5. API Key Endpoints

```text
GET    /api-keys
POST   /api-keys
GET    /api-keys/{apiKeyId}
POST   /api-keys/{apiKeyId}/rotate
POST   /api-keys/{apiKeyId}/revoke
DELETE /api-keys/{apiKeyId}
```

Create response includes the plaintext key exactly once:

```json
{
  "id": "uuid",
  "name": "HalkTV CMS",
  "keyPrefix": "hktv_live_",
  "secret": "hktv_live_xxxxxxxxx",
  "scopes": ["notifications.create", "notifications.send"]
}
```

The key must not be returned again.

---

## 6. Provider Configuration Endpoints

```text
GET    /providers
POST   /providers
GET    /providers/{providerId}
PATCH  /providers/{providerId}
POST   /providers/{providerId}/test
POST   /providers/{providerId}/enable
POST   /providers/{providerId}/disable
DELETE /providers/{providerId}
```

Secret material is submitted to the deployment secret store, not returned by API.

Test response:

```json
{
  "status": "healthy",
  "provider": "fcm",
  "latencyMs": 84,
  "checkedAt": "2026-07-14T10:00:00Z"
}
```

---

## 7. Device and Subscription Endpoints

### `POST /devices/register`

Public SDK endpoint. Protected by origin/app attestation controls and rate limits.

Request for mobile:

```json
{
  "installationId": "stable-client-id",
  "platform": "android",
  "environment": "production",
  "externalUserId": "member-123",
  "push": {
    "provider": "fcm",
    "token": "fcm-token"
  },
  "device": {
    "appVersion": "6.2.0",
    "sdkVersion": "1.0.0",
    "osName": "Android",
    "osVersion": "15",
    "locale": "tr-TR",
    "timezone": "Europe/Istanbul"
  },
  "topicSlugs": ["breaking-news", "politics"]
}
```

Request for web:

```json
{
  "installationId": "browser-installation-id",
  "platform": "web",
  "environment": "production",
  "push": {
    "provider": "web_push",
    "subscription": {
      "endpoint": "https://push-service.example/...",
      "keys": {
        "p256dh": "...",
        "auth": "..."
      }
    }
  },
  "device": {
    "browserName": "Chrome",
    "browserVersion": "126",
    "locale": "tr-TR",
    "timezone": "Europe/Istanbul"
  }
}
```

Response:

```json
{
  "deviceId": "uuid",
  "subscriptionId": "uuid",
  "status": "active",
  "topics": ["breaking-news", "politics"]
}
```

### Other device endpoints

```text
PATCH  /devices/{deviceId}
POST   /devices/{deviceId}/heartbeat
POST   /devices/{deviceId}/unsubscribe
GET    /devices
GET    /devices/{deviceId}
DELETE /devices/{deviceId}
```

Administrative deletion is soft-delete unless GDPR purge is explicitly requested.

### Subscription endpoints

```text
GET    /subscriptions
GET    /subscriptions/{subscriptionId}
POST   /subscriptions/{subscriptionId}/validate
POST   /subscriptions/{subscriptionId}/deactivate
```

Filters:

- platform
- status
- topic
- lastSeenFrom
- lastSeenTo
- externalUserId

---

## 8. Topic Endpoints

```text
GET    /topics
POST   /topics
GET    /topics/{topicId}
PATCH  /topics/{topicId}
DELETE /topics/{topicId}
POST   /devices/{deviceId}/topics/{topicId}
DELETE /devices/{deviceId}/topics/{topicId}
```

Public SDK may use a restricted endpoint:

```text
PUT /sdk/devices/{installationId}/topics
```

Request:

```json
{
  "topicSlugs": ["politics", "economy"]
}
```

---

## 9. Segment Endpoints

```text
GET    /segments
POST   /segments
GET    /segments/{segmentId}
PATCH  /segments/{segmentId}
DELETE /segments/{segmentId}
POST   /segments/estimate
POST   /segments/{segmentId}/refresh-estimate
POST   /segments/{segmentId}/preview
```

Create request:

```json
{
  "name": "Aktif Android Siyaset",
  "slug": "active-android-politics",
  "isDynamic": true,
  "ruleTree": {
    "version": 1,
    "operator": "and",
    "rules": [
      {
        "field": "platform",
        "operator": "eq",
        "value": "android"
      },
      {
        "field": "topic",
        "operator": "contains",
        "value": "politics"
      },
      {
        "field": "lastSeenAt",
        "operator": "gteRelative",
        "value": "P30D"
      }
    ]
  }
}
```

Estimate response:

```json
{
  "estimatedCount": 43892,
  "calculatedAt": "2026-07-14T10:00:00Z",
  "isApproximate": true
}
```

---

## 10. Template Endpoints

```text
GET    /templates
POST   /templates
GET    /templates/{templateId}
PATCH  /templates/{templateId}
DELETE /templates/{templateId}
POST   /templates/{templateId}/render
```

Render request:

```json
{
  "variables": {
    "headline": "Örnek başlık",
    "url": "https://www.halktv.com.tr/..."
  }
}
```

---

## 11. Notification Endpoints

### `POST /notifications`

Permission: `notifications.create`.

Request:

```json
{
  "externalId": "cms-news-728394",
  "title": "Son Dakika",
  "body": "Haber özeti",
  "imageUrl": "https://cdn.halktv.com.tr/image.jpg",
  "clickUrl": "https://www.halktv.com.tr/gundem/...",
  "priority": "breaking",
  "ttlSeconds": 1800,
  "locale": "tr-TR",
  "customData": {
    "newsId": "728394",
    "category": "politics"
  },
  "targets": [
    {
      "type": "topic",
      "topicSlug": "breaking-news",
      "include": true
    }
  ]
}
```

Response: `201`.

### Notification listing and detail

```text
GET /notifications
GET /notifications/{notificationId}
```

Filters:

- status
- priority
- createdBy
- createdFrom
- createdTo
- scheduledFrom
- scheduledTo
- externalId
- search

### Update draft

```text
PATCH /notifications/{notificationId}
```

Requires:

```http
If-Match: "version-3"
```

Only draft or rejected notifications can be edited.

### Preview

```text
POST /notifications/{notificationId}/preview
```

Returns platform-specific rendered payloads.

### Test send

```text
POST /notifications/{notificationId}/test-send
```

Request:

```json
{
  "deviceIds": ["uuid"],
  "reason": "Editör önizleme testi"
}
```

Test sends are labeled and excluded from production metrics.

### Submit for approval

```text
POST /notifications/{notificationId}/submit-approval
```

### Approve or reject

```text
POST /notifications/{notificationId}/approve
POST /notifications/{notificationId}/reject
```

Approver cannot approve their own breaking-news notification when dual control is enabled.

### Send immediately

```text
POST /notifications/{notificationId}/send
```

Request:

```json
{
  "confirmationToken": "short-lived-confirmation-token",
  "expectedRecipientCount": 125400
}
```

Response: `202`.

```json
{
  "notificationId": "uuid",
  "status": "queued",
  "jobId": "uuid",
  "estimatedRecipientCount": 125386
}
```

### Schedule

```text
POST /notifications/{notificationId}/schedule
```

Request:

```json
{
  "scheduledAt": "2026-07-15T06:00:00Z"
}
```

### Cancel

```text
POST /notifications/{notificationId}/cancel
```

A notification may be cancelled before sending starts. Best-effort cancellation applies while sending.

### Duplicate

```text
POST /notifications/{notificationId}/duplicate
```

Creates a new draft.

---

## 12. Notification Job and Delivery Endpoints

```text
GET  /notifications/{notificationId}/jobs
GET  /notifications/{notificationId}/batches
GET  /notifications/{notificationId}/deliveries
POST /notifications/{notificationId}/retry-failed
```

Retry request:

```json
{
  "statuses": ["throttled", "unknown"],
  "maxRecipients": 10000,
  "reason": "Provider outage recovery"
}
```

Invalid tokens must not be retried.

Delivery filters:

- platform
- status
- providerErrorCode
- attemptedFrom
- attemptedTo

Raw token values are never returned.

---

## 13. Analytics Endpoints

```text
GET /analytics/overview
GET /analytics/audience
GET /analytics/notifications
GET /analytics/notifications/{notificationId}
GET /analytics/providers
GET /analytics/errors
GET /analytics/export
```

Overview response:

```json
{
  "period": {
    "from": "2026-07-01T00:00:00Z",
    "to": "2026-07-14T23:59:59Z"
  },
  "audience": {
    "activeSubscriptions": 224500,
    "web": 130500,
    "android": 68049,
    "ios": 25951
  },
  "delivery": {
    "attempted": 2498000,
    "accepted": 2420000,
    "failed": 78000,
    "invalid": 9200
  },
  "engagement": {
    "uniqueOpened": 388000,
    "uniqueClicked": 310000
  }
}
```

All rates must include numerator and denominator.

---

## 14. Audit and Security Endpoints

```text
GET /audit-logs
GET /audit-logs/{auditLogId}
GET /security-events
POST /security-events/{eventId}/acknowledge
```

Audit filters:

- actorUserId
- actorApiKeyId
- action
- resourceType
- resourceId
- createdFrom
- createdTo

Audit log exports require `audit.export`.

---

## 15. Webhook Endpoints

Administrative:

```text
GET    /webhooks
POST   /webhooks
GET    /webhooks/{webhookId}
PATCH  /webhooks/{webhookId}
DELETE /webhooks/{webhookId}
POST   /webhooks/{webhookId}/test
GET    /webhooks/{webhookId}/deliveries
POST   /webhooks/deliveries/{deliveryId}/retry
```

Outbound webhook headers:

```http
X-HalkTV-Event: notification.completed
X-HalkTV-Delivery: uuid
X-HalkTV-Timestamp: 1784020000
X-HalkTV-Signature: v1=hex-hmac-sha256
```

Webhook events:

- notification.created
- notification.approved
- notification.queued
- notification.completed
- notification.failed
- subscription.created
- subscription.invalidated
- security.alert

---

## 16. Health and Operations

Public load-balancer checks:

```text
GET /health/live
GET /health/ready
```

Internal authenticated operations:

```text
GET /operations/queues
GET /operations/providers
GET /operations/database
GET /operations/dead-letters
POST /operations/dead-letters/{id}/requeue
POST /operations/cache/refresh
```

Readiness returns failure when PostgreSQL is unavailable. Redis/provider degradation may be represented separately.

---

## 17. Rate Limits

| Endpoint class      |                    Default |
| ------------------- | -------------------------: |
| Login               |    5 / 15 min / account+IP |
| Password reset      |      3 / hour / account+IP |
| Device registration | 20 / min / installation+IP |
| Notification create |         60 / min / API key |
| Notification send   |    10 / min / organization |
| Analytics reads     |           120 / min / user |
| Webhook ingestion   |         600 / min / source |

Breaking-news operations may use dedicated limits but cannot be unlimited.

---

## 18. API Scope Matrix

| Scope                 | Purpose                     |
| --------------------- | --------------------------- |
| notifications.read    | View notifications          |
| notifications.create  | Create/edit drafts          |
| notifications.approve | Approve/reject              |
| notifications.send    | Queue or schedule           |
| notifications.cancel  | Cancel                      |
| devices.read          | View devices/subscriptions  |
| devices.manage        | Deactivate/purge            |
| segments.read         | View segments               |
| segments.manage       | Create/update/delete        |
| analytics.read        | View metrics                |
| users.manage          | Manage users                |
| api_keys.manage       | Manage API keys             |
| settings.manage       | Provider/system settings    |
| audit.read            | View audit history          |
| audit.export          | Export audit history        |
| operations.manage     | Retry jobs and dead letters |

---

## 19. OpenAPI Generation Rules

The NestJS application must:

- Generate OpenAPI 3.1-compatible JSON
- Include request/response DTO schemas
- Document every error code
- Hide internal endpoints from public SDK docs
- Publish `/api/openapi.json` only to authorized users in production
- Generate typed SDKs for TypeScript
- Validate examples in CI

Current implementation:

- The checked-in OpenAPI 3.1 artifact is `apps/api/openapi/openapi.json`.
- `pnpm openapi:generate` regenerates the artifact from NestJS route metadata.
- `pnpm openapi:check` fails when the checked-in artifact is stale.
- Internal health/metrics paths and test-only controllers are excluded.
- `GET /api/openapi.json` is public outside production. In production it uses
  the normal JWT/API-key guard and requires `settings.manage` or `audit.read`.
- Request bodies and standard error envelopes are added without serializing
  passwords, tokens, push endpoints, encryption material or secret references.

---

## 20. Codex Implementation Prompt

```text
Read AGENTS.md, docs/SYSTEM_ARCHITECTURE.md, docs/DATABASE.md and docs/API_SPEC.md.

Implement the API contract incrementally.

For this task:
1. Create shared response, error, cursor pagination and idempotency primitives.
2. Generate OpenAPI documentation.
3. Implement health endpoints.
4. Implement DTOs and route stubs only for authentication, devices and notifications.
5. Do not implement provider delivery yet.
6. Add unit tests for validation and error serialization.
7. Add E2E tests for request IDs, cursor pagination and idempotency conflicts.
8. Never expose raw push tokens, secret references, password hashes or API key hashes.
9. Report commands executed and exact results.
```

**End of document**
