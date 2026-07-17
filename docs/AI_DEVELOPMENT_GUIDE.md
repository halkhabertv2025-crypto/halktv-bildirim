# AI_DEVELOPMENT_GUIDE.md

**Project:** HalkTV Notification Platform  
**Version:** 1.0.0  
**Audience:** Codex, Cursor, Claude Code, ChatGPT and human reviewers

---

## 1. Purpose

This document defines how AI coding agents must work in this repository.

AI is a contributor, not an autonomous production operator.

No AI agent may:

- Deploy directly to production
- Send real notifications
- Create real provider credentials
- Approve its own high-risk change
- Bypass tests
- Claim commands passed without executing them
- Change architecture silently

---

## 2. Required Reading Order

Before changing code:

1. `AGENTS.md`
2. `docs/SYSTEM_ARCHITECTURE.md`
3. `docs/DATABASE.md`
4. `docs/API_SPEC.md`
5. Relevant domain document:
   - `AUTH.md`
   - `NOTIFICATION_ENGINE.md`
   - `WEB_PUSH.md`
   - `FCM.md`
   - `ADMIN_PANEL.md`
   - `DEPLOYMENT.md`
6. Existing tests
7. Existing code in the target module

The agent must summarize constraints before implementing a large task.

---

## 3. Work Unit Rules

Each task should be one reviewable pull request.

Good task:

```text
Implement refresh-token rotation and reuse detection.
```

Bad task:

```text
Build the entire OneSignal replacement.
```

A task should ideally affect one domain and include its tests/documentation.

---

## 4. Repository Boundaries

Expected monorepo:

```text
apps/
  admin/
  api/
  worker/
packages/
  config/
  database/
  shared/
  ui/
  sdk-web/
docs/
deploy/
scripts/
```

Do not create duplicate utility packages without checking existing modules.

---

## 5. Technology Constraints

Use the architecture-selected stack.

Do not replace:

- PostgreSQL
- Prisma
- Redis
- BullMQ
- NestJS
- Next.js
- TypeScript
- Firebase Admin SDK
- standards-based Web Push

without an Architecture Decision Record and human approval.

---

## 6. Coding Standards

Mandatory:

- TypeScript strict mode
- No implicit `any`
- Avoid explicit `any`
- Runtime validation at trust boundaries
- Dependency injection
- Small modules
- Clear names
- No dead code
- No copied secrets
- No swallowed errors
- No broad `catch` without classification
- No business logic in controllers
- No database calls from UI components
- No provider calls from HTTP request handlers for bulk sends

Prefer simple code over excessive abstraction.

---

## 7. Security Rules

Never generate or commit:

- Real passwords
- JWT private keys
- Firebase service-account JSON
- VAPID private keys
- production database URLs
- Cloudflare tokens
- real API keys
- real FCM tokens
- Web Push auth secrets

Use:

```text
<REPLACE_IN_SECRET_MANAGER>
```

or `.env.example` placeholders.

All output logs and test fixtures must use fake data.

---

## 8. Notification Safety Rules

Every provider must support mock mode.

Automated tests must never call production providers.

Bulk send implementation must include:

- idempotency
- approval validation
- confirmation token validation
- recipient-count confirmation
- audit log
- durable queue job
- cancellation check
- provider environment check

Default local behavior is dry-run.

---

## 9. Database Rules

Before schema changes:

- Read DATABASE.md
- Check existing migrations
- Explain cardinality and index implications
- Avoid destructive migration
- Add foreign key behavior explicitly
- Add tests
- Update docs

Use raw SQL migrations for:

- partial indexes
- citext
- RLS
- partitioning
- advanced constraints

Never edit an already-applied production migration.

---

## 10. API Rules

- Follow `/api/v1`
- Use standard error format
- Include request ID
- Use cursor pagination
- Use idempotency where documented
- Enforce permissions in controller and service
- Never return hashes/secrets/tokens
- Update OpenAPI
- Add E2E tests

Breaking API changes require versioning or a migration plan.

---

## 11. Authentication Rules

- Generic login errors
- Argon2id
- Short-lived access token
- Refresh rotation
- Reuse detection
- MFA for privileged users
- Secure cookies
- Rate limits
- Audit events

Do not invent custom cryptography.

---

## 12. Queue and Worker Rules

Jobs contain IDs only.

Handlers must be idempotent.

Every job must define:

- input schema
- retry classification
- timeout
- backoff
- dead-letter behavior
- observability
- cancellation behavior

Do not rely on Redis as the only durable state.

---

## 13. Provider Adapter Rules

Provider interface example:

```typescript
interface PushProvider {
  sendBatch(input: SendBatchInput): Promise<SendBatchResult>;
  testConnection(): Promise<ProviderHealth>;
}
```

Adapters return normalized result codes.

No provider-specific error names should leak into business logic without normalization.

---

## 14. Frontend Rules

- Accessible components
- Permission-aware UI, but server remains authoritative
- No secret in client
- No raw push token display
- Zod validation
- Loading/empty/error states
- Confirmation for destructive or bulk actions
- Turkish primary locale
- Production environment indicator

---

## 15. Testing Pyramid

Every feature should include appropriate levels:

### Unit

Pure business rules, payload mapping, validation, retry classification.

### Integration

PostgreSQL, Redis/BullMQ, transactions, idempotency.

### E2E

HTTP flows and Admin Panel critical paths.

API E2E tests load the root `.env` through `apps/api/test/setup-e2e.ts` before the NestJS app starts, and automatically set `DISABLE_THROTTLE=true` so rate-limit counters do not interfere with deterministic assertions. `DISABLE_THROTTLE` is intended for the test suite only; production rate limiting must remain enabled.

Worker E2E tests use `apps/worker/test/setup-e2e.ts` and database integration tests use `packages/database/tests/setup-integration.ts` to load the same root `.env` before PrismaClient is instantiated.

### Load

Audience resolution, queue throughput and provider mocks.

Tests must be deterministic.

---

## 16. Required Commands

Agents should discover actual repository scripts, then run relevant commands such as:

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm test:integration
pnpm test:e2e
pnpm build
pnpm prisma validate
```

The completion report must distinguish:

- Passed
- Failed
- Not run
- Blocked

Never state “all tests pass” unless all relevant tests were run successfully.

---

## 17. Completion Report

Every task response must include:

```text
Summary
Files changed
Architecture decisions
Security considerations
Tests executed and results
Known limitations
Manual configuration
Rollback notes
```

Include exact file paths.

---

## 18. Architecture Decision Records

Create ADR when changing:

- Database technology
- Queue technology
- Provider strategy
- Authentication token strategy
- Multi-tenant model
- Encryption model
- Deployment topology
- Public API compatibility

Path:

```text
docs/adr/0001-title.md
```

ADR sections:

- Context
- Decision
- Alternatives
- Consequences
- Security impact
- Migration plan

---

## 19. Prompt Template

```text
Read:
- AGENTS.md
- docs/SYSTEM_ARCHITECTURE.md
- docs/DATABASE.md
- docs/API_SPEC.md
- [relevant domain docs]

Task:
[one narrowly scoped outcome]

Constraints:
- Do not modify unrelated modules.
- Do not use real secrets.
- Provider calls must remain mocked unless explicitly authorized.
- Follow existing architecture and naming.
- Add tests and documentation.
- Run relevant checks.

Deliver:
- Implementation
- Tests
- Updated docs/OpenAPI
- Completion report with exact commands and results
```

---

## 20. Review Checklist

Human reviewer verifies:

- Scope matches task
- No secret leakage
- Authorization is server-side
- Idempotency exists where needed
- Database query is bounded/indexed
- Retry behavior is safe
- No duplicate notification risk
- Tests are meaningful
- Docs updated
- Rollback possible
- Production provider disabled by default

---

## 21. Anti-Patterns

Reject changes that:

- Generate the whole product in one giant commit
- Use `any` to silence errors
- Disable lint/test rules
- Add unbounded database queries
- Put recipient arrays in queue payloads
- Put provider calls in API controller
- Use offset pagination on large tables
- Log push tokens
- Store secrets in JSON config
- Mark provider acceptance as delivery
- Add self-approval bypass
- Implement custom encryption
- Hardcode production URLs

---

## 22. Recommended Implementation Sequence

1. Monorepo and tooling
2. Database schema and migrations
3. Shared API/error primitives
4. Authentication and RBAC
5. Device registration
6. Provider interfaces and mocks
7. Durable outbox and queues
8. Notification authoring/state machine
9. Audience resolver
10. FCM adapter
11. Web Push adapter and browser SDK
12. Analytics/events
13. Admin Panel
14. Operations/monitoring
15. Staging deployment
16. Migration cohorts
17. Production cutover

Do not start provider cutover before observability and rollback are ready.

---

## 23. Codex First Task Prompt

```text
Read all repository documentation in the required order.

Do not implement business features yet.

Create IMPLEMENTATION_PLAN.md that:
- maps documents to modules,
- lists milestones in dependency order,
- defines one pull request per task,
- identifies unresolved architecture questions,
- identifies security-critical review points,
- identifies tests required before provider integration,
- identifies staging and rollback gates.

Then create only the monorepo skeleton, tooling configuration and mock provider interfaces.

Run available lint, type-check and test commands.
Do not add real credentials or send real notifications.
```

---

## 24. Codex Per-Task Prompt

```text
Before editing, state:
1. Documents read
2. Scope
3. Files expected to change
4. Security risks
5. Tests planned

Implement only the requested scope.

At completion, report:
1. Summary
2. Files changed
3. Commands run
4. Exact test results
5. Known limitations
6. Required manual setup
7. Rollback approach
```

---

## 25. Definition of Done

A task is done only when:

- Acceptance criteria met
- Code formatted
- Type-check passes
- Relevant tests pass
- Security constraints satisfied
- OpenAPI/docs updated
- No real secrets
- Mock/dry-run behavior preserved
- Completion report accurate
- Human review possible

**End of document**
