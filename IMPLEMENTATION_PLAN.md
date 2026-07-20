# Pulse Notification Platform — Implementation Plan

## Scope and delivery rules

This plan turns the approved documentation into reviewable, dependency-ordered work. Each pull request is independently testable and keeps real providers disabled until staging gates are satisfied. PostgreSQL is the durable source of truth; Redis/BullMQ are transport and cache infrastructure only.

## Documentation-to-module map

| Documentation             | Primary modules                                                                   | Key contracts                                                                                               |
| ------------------------- | --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `SYSTEM_ARCHITECTURE.md`  | `apps/admin`, `apps/api`, `apps/worker`, all shared packages, deployment          | Stateless API/workers, PostgreSQL authority, queues, observability, horizontal scale                        |
| `DATABASE.md`             | `packages/database`, Prisma migrations and repositories                           | Tenant ownership, append-only history, encryption/fingerprints, outbox, idempotency, partition-ready tables |
| `API_SPEC.md`             | `apps/api`, `packages/shared`, migration tooling                                  | `/api/v1`, request IDs, cursor pagination, standard errors, OpenAPI, idempotency                            |
| `AUTH.md`                 | `apps/api/src/auth`, admin session UI                                             | Argon2id, 15-minute JWT, refresh rotation/reuse detection, MFA, RBAC, dual control, rate limits             |
| `NOTIFICATION_ENGINE.md`  | `apps/worker`, API notification services, provider contracts in `packages/shared` | State machine, IDs-only jobs, transactional outbox, deterministic retry, cancellation, finalization         |
| `WEB_PUSH.md`             | Web Push adapter and browser SDK                                                  | Standards-based push, VAPID secret isolation, URL allowlist, service-worker safety, normalized results      |
| `FCM.md`                  | FCM adapter and mobile registration API                                           | 500-token batches, encrypted tokens, environment separation, normalized provider errors                     |
| `ADMIN_PANEL.md`          | `apps/admin`, `packages/ui`                                                       | Turkish-first accessible UI, permission-aware navigation, two-stage confirmation, no raw secrets/tokens     |
| `DEPLOYMENT.md`           | `compose.yml`, `deploy/`, CI                                                      | Environment separation, immutable images, private production data services, health gates, staged rollout    |
| `AI_DEVELOPMENT_GUIDE.md` | repository-wide workflow                                                          | Strict TypeScript, small PRs, no real provider calls, exact test reporting, rollback documentation          |

## Dependency-ordered milestones and pull requests

## Implementation status — 2026-07-20

- Milestones 0–5 are implemented in the repository with automated unit,
  integration and database coverage.
- Milestone 6 provider adapters and safe staging guards are implemented.
  Provider soak/load evidence still requires an isolated staging environment.
- PR-028 deployment scaffolding, Prometheus/Grafana starter assets, backup and
  restore tooling, runbooks, OpenAPI drift, dependency, credential, container
  and browser-test CI gates are implemented.
- PR-029 remains operationally incomplete until a human-owned staging
  deployment and disaster-recovery rehearsal produce reviewed evidence.
- PR-030 migration inventory/import/reconciliation and guarded cutover tooling
  are implemented. Real cohorts, observation windows, production traffic
  changes and OneSignal decommissioning remain human-controlled operations.

### Milestone 0 — Foundation

1. **PR-001: Monorepo and local infrastructure** — pnpm workspace, Turborepo, strict TypeScript, ESLint, Prettier, app/package shells, PostgreSQL/Redis Compose, mock provider contracts.
2. **PR-002: CI foundation** — locked install, lint, formatting check, type-check, unit tests, builds, dependency scan, secret scan.

### Milestone 1 — Durable data layer

3. **PR-003: Prisma core schema** — extensions, organizations/settings, explicit mappings and delete behavior.
4. **PR-004: Identity schema** — users, roles, permissions, MFA, sessions, API keys, allowlists.
5. **PR-005: Audience/provider schema** — provider metadata, devices, encrypted subscription fields, topics, segments.
6. **PR-006: Notification schema** — notifications, targets, approvals, snapshots, optimistic locking.
7. **PR-007: Operations schema** — durable jobs, batches, attempts, events, outbox, idempotency, audit/security and dead letters.
8. **PR-008: Seed and database integration suite** — non-secret defaults, uniqueness/FK/append-only/tenant isolation tests.

### Milestone 2 — API primitives and security

9. **PR-009: API platform primitives** — Fastify Nest bootstrap, config validation, request IDs, standard errors, cursor helpers, health, OpenAPI.
10. **PR-010: Password login and sessions** — Argon2id, generic errors, secure cookies, refresh rotation and family reuse detection.
11. **PR-011: MFA and step-up** — encrypted TOTP, hashed recovery codes, action-bound confirmation tokens.
12. **PR-012: RBAC and API keys** — controller/service authorization, scoped hashed keys, IP allowlists, permission-version cache.

### Milestone 3 — Audience and safe notification authoring

13. **PR-013: Device/subscription registration** — validated upsert, encryption and fingerprints, environment binding, audit.
14. **PR-014: Topics and segment DSL** — bounded allowlisted rules, keyset estimation and preview.
15. **PR-015: Notification drafts/state machine** — transactional transitions, immutable rendered payload, optimistic locking.
16. **PR-016: Approval and send confirmation** — dual control, version binding, count variance and idempotent queue request.

### Milestone 4 — Durable engine with mocks only

17. **PR-017: Transactional outbox and scheduler** — SKIP LOCKED claiming, durable IDs-only jobs, recovery.
18. **PR-018: Audience resolver and batch planner** — streaming resolution, deduplication, checksums, 500-recipient batches.
19. **PR-019: Mock delivery workers** — deterministic success/invalid/throttle/timeout modes, retry classifier and circuit breaker.
20. **PR-020: Finalizer, hygiene and metrics** — idempotent completion, invalidation, aggregates, cancellation and dead letters.

### Milestone 5 — Admin workflows

21. **PR-021: Admin shell and auth session UX** — Turkish locale, accessibility, environment banner, permission navigation.
22. **PR-022: Draft/preview/approval workflows** — mocked then API-backed forms, state timeline and validation.
23. **PR-023: Two-stage send/schedule/cancel UX** — exact counts, typed phrase, step-up and degraded-provider warnings.
24. **PR-024: Audience, analytics, operations and audit views** — redacted data and permission-gated actions.

### Milestone 6 — Real provider adapters (staging only)

25. **PR-025: FCM staging adapter** — secret reference, 500-token mapping, normalized errors, test-project-only guard.
26. **PR-026: Web Push staging adapter and SDK** — secret-managed VAPID, stable worker, URL allowlist, browser matrix.
27. **PR-027: Provider staging soak and load tests** — quotas, Retry-After, circuit breaker, 250k-recipient mock benchmark.

### Milestone 7 — Operations and controlled rollout

28. **PR-028: Containers, telemetry, backup/restore and runbooks**.
29. **PR-029: Staging deployment and disaster-recovery rehearsal**.
30. **PR-030+: OneSignal migration cohorts** — internal, 1%, 10%, platform ramp; one cohort per reviewed change.

## Security-critical tasks

- Secret management, envelope-encryption format and key rotation.
- Password hashing parameters, refresh-token family reuse detection, cookie/CSRF/CORS policy and MFA recovery.
- Tenant filtering everywhere; PostgreSQL RLS before a second organization.
- API-key hashing, one-time display, scope enforcement and trusted-proxy/IP allowlist handling.
- Dual-control approval, version-bound confirmation, recipient-count variance and immutable audit writes.
- Provider environment binding, local dry-run default and a hard test-project guard before real adapters.
- Token/endpoint redaction in logs, APIs, UI, queues, fixtures and telemetry.
- Idempotency across API, outbox, jobs, batches, attempts and recovery to prevent duplicate sends.
- Service-worker URL allowlisting and staged update/rollback.
- Production database/Redis network isolation, backup restoration and least-privilege runtime identities.

## Unresolved architectural questions

1. Select asymmetric JWT algorithm and signing-key custody/rotation mechanism (EdDSA vs RS256).
2. Select secret manager/KMS and define an envelope-ciphertext versioned wire format.
3. Decide UUIDv7 generation library and database/application ownership.
4. Confirm single-organization launch duration and the exact RLS activation gate.
5. Define segment snapshot storage for large audiences and its encryption/retention.
6. Define acceptable audience-count variance per priority and whether breaking sends use stricter tolerance.
7. Decide service identity mechanism (mTLS vs workload identity) for API/workers/scheduler.
8. Confirm Redis topology/persistence and BullMQ behavior during failover.
9. Define provider circuit-breaker thresholds and retry budgets from staging measurements.
10. Inventory current OneSignal service-worker, VAPID, Firebase/APNs and audience ownership constraints.
11. Define analytics privacy/retention policy and lawful GDPR purge workflow.
12. Resolve the documented priority-number mismatch: architecture says larger number is higher while BullMQ uses lower number as higher; the engine specification should be authoritative.

## Required tests

- **Foundation:** config validation, mock provider determinism, no-network guarantee, package boundaries, lint, formatting, strict type-check and builds.
- **Database:** migrations from empty DB, uniqueness/FKs/check constraints, optimistic locking, idempotency, append-only audit, tenant isolation, encryption/fingerprint behavior and rollback rehearsal.
- **Auth/security:** generic login failures, lock/rate limits, MFA, refresh rotation/reuse, CSRF/CORS/cookies, RBAC at controller and service, API scopes/IPs, step-up binding, cross-org denial and audit creation.
- **API:** request IDs, errors, cursor boundaries, body/key conflicts, OpenAPI drift and secret-field serialization checks.
- **Engine:** all state transitions, self-approval rejection, durable outbox recovery, duplicate publication, streaming resolution, batch checksum, retries/Retry-After/TTL, cancellation, crashes, finalization and dead letters.
- **Providers:** payload mapping, 500 batching, mixed outcomes, invalidation, throttling, auth circuit break, Web Push status mapping, click URL allowlist and zero production tokens in automation.
- **Admin:** accessibility, permission gates, count variance, two-stage confirmation, secret-once UI, session refresh and critical Playwright workflows.
- **Resilience/load:** 250k mock recipients, concurrent platforms, Redis restart, worker crash, PostgreSQL slowdown, queue reconstruction and duplicate-send detection.

## Staging gates

1. All locked-install, lint, format, type-check, unit, integration, E2E, migration, OpenAPI, build, container, dependency and secret scans pass.
2. Staging uses isolated PostgreSQL, Redis, domains, encryption keys and provider test projects; no production data or credentials.
3. Backup restoration and queue reconstruction complete within documented RPO/RTO without duplicate sends.
4. MFA, dual control, immutable audit, rate limits, trusted proxy settings and redaction are verified.
5. Mock load target passes before any real provider is enabled.
6. Real staging adapters pass test cohorts, browser/device matrix, throttling and circuit-breaker tests.
7. Monitoring and alerts cover workers, queue age, outbox, provider auth, dead letters, backups and duplicates.
8. Human security/operations approval promotes the exact tested image digest.

## Rollback gates

- Keep mock mode and provider cutover flags independently controllable; mock is the default outside explicitly configured staging/production.
- Roll back application code by immutable image digest; never automatically reverse a database migration.
- Use expand/contract migrations and verify the prior app against the expanded schema before rollout.
- Stop or roll back a cohort on any duplicate incident, provider authentication failure, queue-delay breach, accepted-rate regression or click/open anomaly.
- Freeze sends before data recovery; restore PostgreSQL, rebuild queues from durable state and resume with test recipients first.
- Keep OneSignal audience ownership/fallback during migration until each cohort passes its observation window.
- Web service-worker releases retain the prior file and one payload-schema version of backward compatibility.
