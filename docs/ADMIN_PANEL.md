# ADMIN_PANEL.md

**Project:** HalkTV Notification Platform  
**Version:** 1.0.0  
**Framework:** Next.js + React + TypeScript  
**UI:** Tailwind CSS + shadcn/ui  
**Data:** TanStack Query  
**Forms:** React Hook Form + Zod

---

## Implemented Console Boundary (2026-07-17)

The reviewed implementation uses a direct, credentialed API client with an
in-memory access token. Refresh tokens remain in the API-owned HttpOnly,
SameSite=Strict cookie. A separate non-secret HttpOnly session marker is used
only for the Next.js route redirect boundary; it is not accepted as
authentication or authorization.

Implemented routes include login, MFA and recovery, step-up, dashboard,
notification list/create/edit/detail/approval, devices, subscriptions, topics,
segments, providers, operations, API keys, security events, account security
and sessions. Navigation is permission-aware, while every sensitive API
operation remains protected by backend permission and step-up guards.

The minimal new backend surface is limited to organization-scoped dashboard
aggregation, topic list/create, segment list/get/create/update, audit list, and
notification approval/audit related views. Topic and segment writes validate a
fixed DSL, use optimistic locking where applicable, and append audit records in
the same transaction.

Provider secret references are intentionally omitted from list responses.
Current provider configuration remains operationally viewable as a sanitized
summary; no service-account JSON, VAPID private key, push token, browser
endpoint, p256dh or auth value is rendered.

Charts described below remain a future enhancement where the current API has
no stable time-series endpoint. The implemented dashboard provides the same
operational facts as accessible cards and tables so no information is
available only through color or graphics.

---

## 1. Product Goals

The Admin Panel is designed for newsroom speed and operational safety.

Primary goals:

- Create a breaking-news notification quickly
- Prevent accidental mass sends
- Make approval state obvious
- Show reliable audience estimates
- Surface provider and queue failures
- Provide complete audit history
- Work well on newsroom desktop screens
- Remain usable on tablets

---

## 2. Navigation

Primary sidebar:

```text
Dashboard
Notifications
Create Notification
Segments
Topics
Audience
Templates
Analytics
Operations
Audit Logs
Users & Roles
API Keys
Settings
```

Items are permission-based.

---

## 3. Global Layout

- Collapsible sidebar
- Header with environment badge
- Organization name
- Search/command palette
- Queue/provider health indicator
- User menu
- MFA/session warnings
- Light and dark mode
- Turkish primary locale

Production environment must have a visually distinct badge.

---

## 4. Dashboard

Cards:

- Active subscriptions
- Web / Android / iOS counts
- Notifications today
- Accepted rate
- Invalid-token rate
- Unique click rate
- Queue depth
- Provider health

Charts:

- Audience growth
- Sends by day
- Accepted/failed trend
- Platform distribution
- Top notifications

Operational panel:

- Scheduled next
- Recent failures
- Open security alerts
- Dead-letter count

---

## 5. Notification List

Columns:

- Status
- Priority
- Title
- Target summary
- Estimated/final recipients
- Creator
- Scheduled/sent time
- Accepted rate
- Click rate
- Actions

Filters:

- Status
- Priority
- Platform
- Creator
- Date range
- Topic/segment
- Search

Actions depend on state:

- Edit
- Preview
- Duplicate
- Submit approval
- Approve/reject
- Send
- Schedule
- Cancel
- View analytics

---

## 6. Create/Edit Notification

Single page with sections.

### Content

- Title
- Body
- Image URL or media picker
- Click URL
- Category
- Locale
- Custom data

Live character counters:

- Title max 160
- Body max 500

### Targeting

- All subscribers
- Platforms
- Topics
- Segments
- Include/exclude rules
- Test group

Audience estimate loads asynchronously and shows calculation time.

### Delivery

- Priority
- TTL
- Collapse key
- Schedule
- Require interaction for web
- Silent/content-available advanced options

### Preview

Tabs:

- Web
- Android
- iOS

Preview must clearly state that OS rendering varies.

### Safety summary

Before submission:

```text
Priority: Breaking
Audience: 125,386
Platforms: Web + Android + iOS
Topics: Breaking News
Scheduled: Immediately
Approval: Required
```

---

## 7. Send Confirmation

Mass send uses two-stage confirmation.

Stage one:

- Notification content
- Exact version
- Audience estimate
- Exclusions
- Provider health
- Warnings

Stage two:

- Step-up authentication
- Typed confirmation phrase for high-risk sends
- Short-lived confirmation token

Suggested phrase:

```text
125386 KİŞİYE GÖNDER
```

The UI must not silently round the confirmed count.

---

## 8. Approval Inbox

Shows:

- Pending notification
- Creator
- Submitted time
- Changed fields
- Audience count
- Content previews
- Policy reason
- Approve/reject comment

Self-approval is disabled when dual control applies.

Editing after approval invalidates it and is shown in timeline.

---

## 9. Notification Detail

Tabs:

- Overview
- Delivery
- Engagement
- Recipients/errors
- Timeline
- Payload
- Webhooks

Overview:

- Status timeline
- Content
- Target rules
- Counts
- Provider split

Delivery:

- Attempted/accepted/failed/invalid
- Error code distribution
- Processing progress

Timeline is sourced from audit and status events.

Raw push tokens are never visible.

---

## 10. Segments

Segment builder supports:

- Platform
- Topic
- Locale
- Country
- Last seen
- App version
- Browser
- External user attributes from allowlisted schema

UI:

- AND/OR groups
- Validation
- Estimate
- Sample anonymized devices
- Save as dynamic segment

Do not permit arbitrary SQL.

---

## 11. Audience

Views:

- Devices
- Push subscriptions
- External users
- Topics

Columns must avoid sensitive raw data.

Allowed display:

- Masked installation ID
- Platform
- Status
- Last seen
- App/browser version
- Topics
- Last delivery result

Actions:

- Deactivate
- Validate
- View history
- GDPR purge for privileged admin

---

## 12. Analytics

Global analytics:

- Date selector
- Platform filter
- Topic/segment filter
- Notification comparison

Metrics show:

- Numerator
- Denominator
- Rate
- Definition tooltip

Do not label provider acceptance as delivery without confirmation.

Exports are asynchronous for large datasets.

---

## 13. Operations

Panels:

- Queue depth by queue
- Active workers
- Provider health
- Circuit breaker status
- Database health
- Dead letters
- Recent job errors

Actions:

- Requeue dead letter
- Pause non-breaking queue
- Resume queue
- Retry webhook
- Refresh segment estimate

All actions require permission and audit logging.

---

## 14. Audit Logs

Filters:

- Actor
- Action
- Resource
- Date
- IP
- Severity

Detail drawer:

- Before state
- After state
- Request ID
- Actor
- Session/API key
- Timestamp

Sensitive fields are redacted.

---

## 15. Users and Roles

Users:

- Invite
- Disable
- Unlock
- Assign roles
- View active sessions
- Revoke sessions
- Review MFA state

Roles:

- Permission matrix
- System role badges
- Change impact warning

No interface may grant a permission the current user does not possess.

---

## 16. API Keys

- Name
- Prefix
- Scopes
- Allowed IPs
- Created by
- Last used
- Expiry
- Status

Secret is displayed once in a copyable warning dialog.

No screenshot-friendly plaintext persists after closing.

---

## 17. Settings

Sections:

- Organization
- Security
- Approval policy
- Providers
- Web Push
- Firebase
- Retention
- Webhooks
- Environment

Secret settings show only configured/not configured and last rotation date.

---

## 18. Error and Empty States

Every screen must include:

- Loading skeleton
- Empty state
- Permission denied state
- Retryable API error
- Non-retryable validation error
- Offline/degraded state

Destructive operations use explicit confirmation.

---

## 19. Accessibility

Target WCAG 2.2 AA.

Requirements:

- Full keyboard navigation
- Visible focus
- Proper labels
- Error association
- Color is not the only status signal
- Sufficient contrast
- Screen-reader text for charts/status
- Reduced-motion support

---

## 20. Responsiveness

Primary target: desktop 1280 px and above.

Support:

- Tablet 768 px+
- Mobile emergency read-only and approval views

Mass send composition on small mobile screens may be restricted by policy.

---

## 21. Frontend Security

- No secrets in browser bundle
- Access token kept in memory
- Secure refresh cookie
- Strict CSP
- URL validation
- Server-side permission enforcement
- CSRF protection
- Escape untrusted content
- No raw HTML rendering for notification body
- Redact sensitive values from telemetry

---

## 22. Component Inventory

Shared:

- AppShell
- Sidebar
- PermissionGate
- EnvironmentBadge
- StatusBadge
- MetricCard
- DataTable
- CursorPagination
- DateRangePicker
- NotificationPreview
- AudienceEstimate
- ApprovalTimeline
- SendConfirmationDialog
- StepUpAuthDialog
- ProviderHealthBadge
- ErrorCodeChart
- AuditDiffViewer
- SecretOnceDialog

---

## 23. Routes

```text
/login
/mfa
/dashboard
/notifications
/notifications/new
/notifications/[id]
/notifications/[id]/edit
/approvals
/segments
/segments/new
/segments/[id]
/topics
/audience/devices
/audience/subscriptions
/analytics
/operations
/audit
/users
/roles
/api-keys
/settings/*
```

---

## 24. Testing

Unit:

- Form validation
- Permission gates
- Count variance warning
- State-specific actions
- URL validation

Component:

- Notification preview
- Segment builder
- Send confirmation
- Audit diff

E2E:

- Login + MFA
- Create draft
- Submit/approve
- Test send
- Schedule
- Breaking send confirmation
- Cancel scheduled send
- API key creation secret-once
- Permission denial
- Session expiry/refresh

---

## 25. Codex Implementation Prompt

```text
Read AGENTS.md, docs/API_SPEC.md, docs/AUTH.md and docs/ADMIN_PANEL.md.

Implement the Admin Panel shell and mocked workflows first.

Requirements:
- Next.js App Router, TypeScript, Tailwind and shadcn/ui.
- TanStack Query and React Hook Form with Zod.
- Turkish primary locale.
- Permission-aware navigation.
- Dashboard, notification list, create/edit form, notification detail and approval inbox.
- Two-stage mass-send confirmation and step-up dialog.
- Never expose raw tokens or secret values.
- Accessible keyboard navigation and WCAG AA-oriented components.
- Use mocked API adapters until backend endpoints are available.
- Add Storybook or equivalent component previews and Playwright E2E scaffolding.
```

**End of document**
