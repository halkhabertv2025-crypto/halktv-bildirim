# DEPLOYMENT.md

**Project:** HalkTV Notification Platform  
**Version:** 1.0.0  
**Initial deployment:** Docker Compose  
**Target OS:** Ubuntu LTS  
**Edge:** Cloudflare + reverse proxy  
**Data:** PostgreSQL + Redis

---

## 1. Environments

Required:

- Development
- Staging
- Production

Each environment must have independent:

- PostgreSQL database
- Redis
- Firebase project/credentials
- VAPID key pair
- Domain
- encryption keys
- API keys
- backups
- monitoring labels

Production data must not be copied to development.

---

## 2. Services

```text
admin
api
worker-fcm
worker-webpush
worker-system
scheduler
postgres
redis
reverse-proxy
prometheus
grafana
loki or log backend
backup-agent
```

Initial small deployment may combine worker types in one image but use separate processes.

---

## 3. Recommended Initial Topology

For staging:

- One application VM
- Managed or separate PostgreSQL preferred
- Redis on application VM acceptable for staging

For production:

- Two application nodes where budget permits
- Managed PostgreSQL or dedicated database node
- Dedicated Redis or managed Redis
- External object storage for exports/backups
- Cloudflare in front of admin/API
- Private network between services

Do not place PostgreSQL publicly on the internet.

---

## 4. Domains

Example:

```text
bildirim.halktv.com.tr          Admin Panel
bildirim-api.halktv.com.tr      API
bildirim-metrics.internal       Metrics only
```

Staging must use separate names.

---

## 5. Secrets

Use one:

- Cloud provider secret manager
- HashiCorp Vault
- Docker secrets with protected host storage
- Encrypted deployment system variables

Secrets:

- Database URL
- Redis credentials
- JWT signing keys
- encryption master key reference
- Firebase service account
- VAPID private key
- webhook secrets
- backup credentials

Never store secrets in:

- Git
- Docker images
- `.env.example`
- build logs
- frontend environment variables

---

## 6. Docker Images

Requirements:

- Multi-stage builds
- Non-root runtime user
- Minimal base image
- Fixed dependency lockfile
- Read-only filesystem where possible
- Health checks
- No shell/debug tools in production image when unnecessary
- OCI labels with commit SHA
- Vulnerability scanning in CI

Images:

```text
ghcr.io/.../halktv-notification-admin:<sha>
ghcr.io/.../halktv-notification-api:<sha>
ghcr.io/.../halktv-notification-worker:<sha>
```

Do not deploy mutable `latest` tags to production.

---

## 7. Docker Compose Layout

Files:

```text
deploy/
  compose.base.yml
  compose.staging.yml
  compose.production.yml
  env/
    .env.example
  nginx/
  scripts/
```

Production Compose should include:

- restart policies
- resource limits
- health dependencies
- persistent volumes
- log rotation
- isolated networks
- no direct database/Redis host ports

---

## 8. Database Deployment

Before application rollout:

1. Backup
2. Validate migration against staging clone
3. Acquire deployment lock
4. Run migrations as dedicated job
5. Verify schema
6. Deploy API/workers
7. Run smoke tests

Do not let every replica run migrations at startup.

Use backward-compatible expand/contract migrations for zero-downtime changes.

---

## 9. Redis

Configure:

- Authentication
- Private network
- Persistence appropriate to queue recovery
- Memory limit
- `noeviction` or carefully selected policy for BullMQ
- Monitoring
- Backup only as supplemental, not source of truth

PostgreSQL durable jobs/outbox allow queue reconstruction.

---

## 10. Reverse Proxy

Responsibilities:

- TLS termination
- Request-size limits
- Timeouts
- Security headers
- Rate-limit support
- Real client IP handling from Cloudflare
- WebSocket support only where needed

Do not trust arbitrary `X-Forwarded-For`. Trust only known proxy ranges.

---

## 11. Cloudflare

Recommended controls:

- DNS proxy
- TLS Full Strict
- WAF
- Bot/rate controls for public SDK endpoints
- Access policy for internal operational paths where appropriate
- Cache disabled for authenticated API responses

Do not cache authentication or notification mutation endpoints.

---

## 12. CI Pipeline

On pull request:

1. Install locked dependencies
2. Lint
3. Type-check
4. Unit tests
5. Integration tests with PostgreSQL/Redis
6. Prisma validation
7. Build
8. Dependency/security scan
9. Container build test
10. OpenAPI drift check

On main:

- Build immutable images
- Sign images where supported
- Push registry
- Deploy staging
- Run smoke/E2E tests

Production:

- Manual approval
- Deployment record
- Backup confirmation
- Rolling deployment
- Post-deploy checks

---

## 13. CD Strategy

Initial:

- Staging auto-deploy from main
- Production manual promotion of tested image SHA

Avoid rebuilding between staging and production. Promote the same image digest.

---

## 14. Health Checks

API:

```text
/health/live
/health/ready
```

Worker:

- process liveness
- Redis connectivity
- PostgreSQL connectivity
- recent heartbeat
- queue stalled-job monitor

Provider health should be shown as degraded rather than making all API readiness fail.

---

## 15. Monitoring

Metrics:

- API latency/error rate
- PostgreSQL connections/latency
- Redis memory/latency
- Queue depth/wait age
- Worker throughput/failure
- Provider errors/throttling
- Notification time-to-submit
- Invalid-token rate
- Disk usage
- Backup success

Alerts:

- No active workers
- Breaking queue wait > 10 seconds
- Provider authentication failure
- Database unavailable
- Redis unavailable
- Outbox backlog
- Dead-letter spike
- Backup failure
- High disk usage
- Security-event severity high

---

## 16. Logging

Structured JSON logs.

Required fields:

- timestamp
- level
- service
- environment
- requestId
- traceId
- organizationId
- user/API key identifier where appropriate
- resource ID
- error code

Redact:

- passwords
- tokens
- service account data
- API keys
- Web Push auth keys
- raw endpoints where policy requires
- cookie values

Retention should be documented.

---

## 17. Backups

PostgreSQL:

- Daily full backup
- WAL/PITR where available
- Encryption
- Off-host storage
- 30-day daily retention
- Monthly restore tests

Configuration:

- Export non-secret config
- Secret-manager backup/versioning
- VAPID/Firebase recovery documentation

Redis is not sufficient backup for durable job state.

---

## 18. Disaster Recovery

Target:

- RPO: 15 minutes
- RTO: 2 hours

Runbook:

1. Declare incident
2. Freeze sends
3. Restore PostgreSQL
4. Restore provider secret access
5. Start Redis
6. Rebuild queues from durable jobs/outbox
7. Start API/workers
8. Validate subscriptions and recent sends
9. Resume test sends
10. Resume production sends with approval

Prevent duplicate sends during queue reconstruction using durable unique constraints.

---

## 19. Deployment Safety

Before production:

- Mock provider mode off only intentionally
- Test recipient group configured
- Production environment banner visible
- Breaking approval policy enabled
- MFA enforced
- API IP allowlist configured
- Backup verified
- Provider credentials tested
- VAPID public key matches site client
- Alert routes tested
- OneSignal overlap rules documented

---

## 20. Rollback

Application rollback:

- Deploy prior image digest
- Do not automatically reverse database migration
- Verify compatibility with current schema

Migration rollback:

- Only using documented migration-specific procedure
- Restore backup when destructive change occurred

Feature flags should isolate provider cutover.

---

## 21. Capacity Planning

Start with measurements, not assumptions.

Track:

- recipients per send
- sends per hour
- delivery attempts per day
- database growth
- average Web Push latency
- FCM throttling
- worker CPU/memory
- queue wait time

Scale workers horizontally before increasing unsafe concurrency.

---

## 22. Production Cutover from OneSignal

Phases:

1. Staging provider validation
2. Internal test cohort
3. 1% migrated cohort
4. 10% cohort
5. Platform-by-platform ramp
6. Breaking-news shadow comparison without duplicate user display
7. Full new sends
8. OneSignal fallback window
9. Final retirement

Define explicit rollback criteria:

- accepted rate drop
- click/open anomaly
- queue delay
- provider authentication errors
- duplicate send incidents

---

## 23. Codex Implementation Prompt

```text
Read AGENTS.md and all docs, especially DEPLOYMENT.md.

Create deployment scaffolding only.

Requirements:
- Multi-stage non-root Dockerfiles for admin, API and worker.
- Docker Compose for local and staging.
- Production Compose template without real secrets.
- PostgreSQL and Redis private networks.
- Health checks and resource limits.
- Migration job separate from application startup.
- Nginx or Traefik reverse-proxy config.
- GitHub Actions for lint, type-check, tests, build and image scan.
- Backup and restore scripts with safe placeholders.
- Structured logging configuration.
- Prometheus scrape configuration and starter Grafana dashboard definitions.
- Never commit production credentials or service-account JSON.
```

## 24. Implemented staging/production topology

The repository uses Nginx as the documented reverse-proxy option. `compose.yml`
is the base model; `docker-compose.staging.yml` and
`docker-compose.prod.yml` remove the local PostgreSQL/Redis host ports and make
the reverse proxy the only published service. `data` is an internal Docker
network. API and Admin also share the `edge` network with Nginx; the worker has
no edge access.

Runtime containers use immutable compiled artifacts, UID/GID 10001, read-only
root filesystems, a bounded `/tmp`, dropped capabilities, `no-new-privileges`,
health checks, resource limits, and restart policies. Nginx adds request/proxy
headers, body limits, endpoint-specific rate limits, security headers, and
production HSTS/CSP. TLS certificates are deliberately external; terminate TLS
at the approved load balancer or mount separately reviewed certificates in a
future change.

### Startup order

1. PostgreSQL and Redis become healthy.
2. The single `migrate` service runs `prisma migrate deploy` and exits.
3. Migration verification confirms no incomplete rows.
4. API and worker become ready.
5. Admin confirms internal API reachability.
6. Nginx becomes healthy and receives traffic.

Never run `prisma migrate dev` or reset a staging/production database.

### Health and operational output

- API: `/api/v1/health/live`, `/api/v1/health/ready`
- Worker: private port 3002 at `/health/live`, `/health/ready`
- Admin: `/api/health/live`, `/api/health/ready`
- API/worker metrics: `/api/v1/internal/metrics` and private worker
  `/internal/metrics`
- Prometheus exposition: `/api/v1/internal/prometheus` and private worker
  `/internal/prometheus`

Liveness is process-only. Readiness checks PostgreSQL, applied migrations,
Redis, queue registration, and sanitized provider metadata. It never calls FCM
or a Web Push endpoint. Internal metrics expose queue counts, outbox backlog,
schedule lag, dead letters, and dependency state; API request logs provide
latency/error observations. Reverse proxy routing does not publish either
internal metrics path.

The optional `observability` Compose profile runs Prometheus and Grafana on the
private service network. Prometheus reads `deploy/prometheus/prometheus.yml`;
Grafana provisions the Prometheus datasource and the starter Pulse overview
dashboard from `deploy/grafana/`. Local host bindings are restricted to
`127.0.0.1:59090` and `127.0.0.1:53000`. Grafana's administrator password is a
Docker secret and must not be placed in Compose environment variables.

Structured logs are JSON in staging/production. Passwords, authorization,
cookies, JWT/API tokens, push endpoints/keys, private keys, and ciphertext are
redacted. Operators must use request, organization, notification, job, and batch
IDs rather than secret-bearing payloads for correlation.

### Validation and acceptance

`pnpm staging:verify` performs fail-fast environment, placeholder, URL/origin,
service-worker, provider-reference, encryption/HMAC, PostgreSQL, migrations,
Redis, queue, health, and optional test-recipient checks without printing
values. `pnpm staging:smoke` is never automatic: it requires staging, real
staging providers, an organization ID, a marked test subscription, an
authenticated token, and the exact confirmation phrase.

Use the release, rollback, backup, rotation, migration, and acceptance documents
in this directory. OneSignal inventory/import/reconciliation and cutover
controls are implemented, but executing real cohorts, changing production
traffic, decommissioning OneSignal, DNS/certificate changes, production
broadcasts, and live provider tests require pre-existing protected credentials,
recorded evidence, and explicit human operations/security approval.

**End of document**
