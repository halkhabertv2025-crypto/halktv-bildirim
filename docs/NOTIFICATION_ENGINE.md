# NOTIFICATION_ENGINE.md

**Project:** HalkTV Notification Platform  
**Version:** 1.0.0  
**Queue:** BullMQ + Redis  
**Durable source of truth:** PostgreSQL  
**Providers:** FCM and Web Push

---

## 1. Purpose

The Notification Engine safely transforms an approved notification into provider-specific delivery attempts for a resolved audience.

It must provide:

- Low-latency breaking-news sends
- Scheduled sends
- Audience resolution
- Priority queues
- Duplicate prevention
- Controlled retries
- Invalid-token cleanup
- Final metrics
- Crash recovery
- Auditability

---

## 2. State Machine

```mermaid
stateDiagram-v2
  [*] --> draft
  draft --> pending_approval
  draft --> scheduled
  draft --> queued
  pending_approval --> approved
  pending_approval --> draft: rejected
  approved --> scheduled
  approved --> queued
  scheduled --> queued
  queued --> sending
  sending --> completed
  sending --> partially_failed
  sending --> failed
  draft --> cancelled
  pending_approval --> cancelled
  approved --> cancelled
  scheduled --> cancelled
  queued --> cancelled
```

Rules:

- Editing an approved notification returns it to `draft`.
- `completed`, `failed` and `cancelled` are terminal.
- A `sending` notification can only be best-effort cancelled.
- Status transitions occur inside database transactions.
- Every transition writes an audit log and outbox event.

---

## 3. Core Services

### Notification Authoring Service

Creates and validates drafts.

### Approval Service

Manages approval policies and version binding.

### Scheduler

Finds due scheduled notifications and creates durable jobs.

### Audience Resolver

Resolves targets into active subscriptions.

### Batch Planner

Groups recipients by provider, platform and provider configuration.

### Queue Publisher

Publishes durable jobs to BullMQ from the outbox.

### Delivery Worker

Sends provider batches and records attempts.

### Finalizer

Aggregates batch results and sets final notification status.

### Token Hygiene Worker

Marks invalid or unsubscribed subscriptions.

### Metrics Aggregator

Updates daily aggregate tables.

---

## 4. End-to-End Flow

```mermaid
sequenceDiagram
  participant E as Editor
  participant API as API
  participant DB as PostgreSQL
  participant O as Outbox Worker
  participant Q as BullMQ
  participant R as Audience Resolver
  participant W as Delivery Worker
  participant P as Provider
  participant F as Finalizer

  E->>API: Send approved notification
  API->>DB: Transaction: queued + durable job + audit + outbox
  O->>DB: Claim unpublished event
  O->>Q: Publish resolve job
  O->>DB: Mark published
  Q->>R: Resolve audience
  R->>DB: Create batches
  R->>Q: Publish delivery jobs
  Q->>W: Process batch
  W->>P: Send
  P-->>W: Per-recipient result
  W->>DB: Delivery attempts + batch result
  W->>Q: Finalize when batches complete
  Q->>F: Finalize
  F->>DB: Final status + metrics + webhook event
```

---

## 5. Queue Names

```text
notification.resolve
notification.deliver.fcm
notification.deliver.webpush
notification.finalize
notification.schedule
notification.metrics
subscription.cleanup
webhook.deliver
deadletter.recovery
```

Queue jobs must contain IDs, not secrets or full token lists.

Example:

```json
{
  "notificationId": "uuid",
  "deliveryBatchId": "uuid",
  "organizationId": "uuid",
  "traceId": "uuid"
}
```

---

## 6. Priority

BullMQ priority mapping:

| Business priority | Queue priority |
| ----------------- | -------------: |
| breaking          |              1 |
| high              |             10 |
| normal            |             50 |
| low               |            100 |

BullMQ treats lower values as higher priority.

Breaking traffic may use dedicated worker capacity to avoid starvation.

---

## 7. Audience Resolution

Sources:

- All active subscriptions
- Platform
- Topic
- Segment
- Device
- External user
- Test group
- Exclusions

Resolution algorithm:

1. Load notification and targets
2. Validate immutable send snapshot
3. Build parameterized SQL query
4. Filter `status = active`
5. Filter environment and provider configuration
6. Apply inclusion rules
7. Apply exclusion rules
8. Deduplicate by subscription ID
9. Stream IDs using cursor/keyset pagination
10. Create delivery batches
11. Persist final recipient count

Never load the entire audience into API or worker memory.

For approval-sensitive sends, the final recipient count must be compared against the confirmed count. Material variance requires confirmation again.

Suggested tolerance:

```text
max(1,000 recipients, 2% of confirmed count)
```

---

## 8. Batch Planning

### FCM

Maximum provider multicast batch: 500 tokens.

Recommended database batch: 500 subscriptions.

### Web Push

Recommended durable batch: 500 subscriptions.

Worker concurrency should be tuned separately, usually 50–200 concurrent outbound requests per worker depending on network and push-service behavior.

Batch checksum:

```text
SHA-256(notification_id + sorted subscription IDs + payload version)
```

Duplicate batch creation with the same checksum must be rejected.

---

## 9. Idempotency

Layers:

1. API idempotency key
2. Unique notification external ID
3. Durable job unique constraint
4. Delivery batch checksum
5. Unique delivery attempt by notification/subscription/attempt number
6. Provider collapse key where applicable

Workers must be at-least-once and handlers must be idempotent.

A worker crash after provider acceptance but before database commit is an unavoidable uncertainty. The system should classify the retry risk and use provider message IDs where available.

---

## 10. Payload Rendering

The final rendered payload is frozen before queueing.

Common fields:

- title
- body
- image URL
- click URL
- locale
- custom data
- TTL
- priority
- collapse key

Provider adapters convert the common payload.

Do not perform template rendering separately in every batch.

Payload version must be stored for audit and troubleshooting.

---

## 11. Retry Policy

### Retryable

- Network timeout
- HTTP 408
- HTTP 429
- HTTP 500/502/503/504
- Provider unavailable
- Temporary DNS error
- FCM server unavailable
- Web Push transient push-service error

### Non-retryable

- Invalid token
- Unregistered token
- Invalid Web Push endpoint
- Authentication failure caused by configuration
- Invalid payload
- Permission denied
- Expired TTL
- User unsubscribed

Suggested schedule:

```text
Attempt 1: immediate
Attempt 2: +5 seconds
Attempt 3: +30 seconds
Attempt 4: +2 minutes
Attempt 5: +10 minutes
```

Respect provider `Retry-After`.

Breaking-news retries must stop when TTL expires.

---

## 12. Circuit Breakers

Per provider configuration:

- Open after configurable consecutive failures
- Half-open with limited probes
- Emit security/operations event
- Keep jobs delayed, not lost
- Never retry authentication configuration errors indefinitely

Suggested trigger:

```text
50% failure rate over 100 requests
or
20 consecutive provider-level failures
```

---

## 13. Invalid Token Hygiene

When provider reports permanent invalidity:

1. Record delivery attempt
2. Mark subscription `invalid`
3. Store normalized reason
4. Set `last_failure_at`
5. Increment failure count
6. Create audit/operational event
7. Exclude from future resolution

Do not physically delete immediately.

---

## 14. Scheduling

Scheduler runs every minute and claims due rows using:

```sql
FOR UPDATE SKIP LOCKED
```

A scheduled notification is due when:

```text
status = scheduled
scheduled_at <= now()
```

The scheduler transaction moves it to queued and creates a durable job.

Multiple scheduler instances must be safe.

---

## 15. Cancellation

Before send starts:

- Mark notification cancelled
- Cancel pending durable jobs
- Remove/delay BullMQ jobs where possible

During send:

- Set cancellation requested flag
- Workers check before each batch
- Already accepted provider requests cannot be recalled
- Final status records actual attempted count

---

## 16. Completion Rules

`completed`:

- All planned batches reached terminal state
- No unresolved retryable failures
- Some invalid/unsubscribed tokens may exist

`partially_failed`:

- At least one recipient accepted
- Some recipients permanently failed or exhausted retries

`failed`:

- No meaningful delivery occurred
- Provider/configuration failure prevented send
- Audience resolution failed before sending

Finalizer must be idempotent.

---

## 17. Metrics

Track:

- targeted
- attempted
- accepted
- delivered where supported
- failed
- invalid
- unsubscribed
- opened
- clicked
- unique opened
- unique clicked
- provider latency
- time-to-first-send
- time-to-95%-processed
- time-to-completion

Do not describe `accepted` as `delivered` when the provider does not confirm delivery.

---

## 18. Performance Targets

Initial SLO:

- Queue accepted within 300 ms
- Breaking-news first provider request within 2 seconds
- 95% of 250,000 recipients submitted to providers within 30 seconds under normal conditions
- No duplicate recipient attempt caused by normal worker retry
- Worker restart recovery within 60 seconds

The earlier 10-second target should be treated as an aspirational benchmark, not a guaranteed delivery SLA.

---

## 19. Worker Concurrency

Configuration examples:

```text
FCM workers: 4–16 processes
FCM jobs per worker: 10–50 concurrent
Web Push workers: 4–16 processes
Web Push requests per worker: 50–200 concurrent
```

Tune with load tests and provider quotas.

Implement backpressure based on:

- Redis queue depth
- PostgreSQL write latency
- Provider throttling
- CPU and event-loop lag

---

## 20. Dead Letter Handling

Move exhausted jobs to `dead_letter_items`.

UI actions:

- View payload metadata
- View error history
- Requeue
- Mark resolved
- Add resolution note

Requeue requires operations permission and audit logging.

---

## 21. Observability

Metrics:

```text
notification_jobs_total
notification_jobs_failed_total
notification_recipient_attempts_total
provider_requests_total
provider_request_duration_seconds
provider_errors_total
queue_wait_seconds
queue_depth
worker_active_jobs
worker_event_loop_lag
invalid_subscriptions_total
```

Tracing:

- Propagate request/trace ID
- API send transaction
- Outbox publication
- Audience resolution
- Each batch
- Provider request
- Finalization

Logs must not contain tokens, endpoints with credentials or secrets.

---

## 22. Load Tests

Required scenarios:

1. 250,000 active recipients, one breaking notification
2. Simultaneous web and mobile sends
3. 10 scheduled notifications due together
4. 10% invalid-token population
5. Provider 429 with Retry-After
6. Redis restart during send
7. Worker crash after provider response
8. PostgreSQL slowdown
9. Duplicate send request with same idempotency key
10. Cancellation while 50% processed

---

## 23. Codex Implementation Prompt

```text
Read AGENTS.md, docs/DATABASE.md, docs/API_SPEC.md and docs/NOTIFICATION_ENGINE.md.

Implement the notification engine with mock providers first.

Requirements:
- Durable PostgreSQL jobs and transactional outbox.
- BullMQ queues listed in the document.
- Idempotent audience resolution and batch creation.
- Streaming/keyset audience queries.
- FCM batch size 500.
- Web Push durable batch size 500.
- Retry classification, exponential backoff, Retry-After support.
- Circuit breaker abstraction.
- Invalid-token cleanup.
- Finalizer and metrics aggregation.
- Cancellation and dead-letter handling.
- Mock provider must support deterministic success, invalid token, throttling and timeout scenarios.
- Add unit, integration and load-test scaffolding.
- Do not connect to real production providers.
```

**End of document**
