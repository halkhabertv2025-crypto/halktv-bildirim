# Worker

The worker consumes the documented BullMQ queues while PostgreSQL remains the
durable source of truth. Redis loss must delay work, not lose it. Outbox,
scheduler, batch, delivery-attempt, and dead-letter uniqueness protect restart
and horizontal-worker safety.

Build with `pnpm --filter @pulse/worker build`. The production Dockerfile runs
compiled output as UID 10001, uses a read-only root filesystem in Compose, and
allows up to 60 seconds for graceful SIGTERM shutdown.

Private operational HTTP:

- `GET :3002/health/live` checks the process only.
- `GET :3002/health/ready` checks PostgreSQL, Prisma migrations, Redis, all
  registered queues, started consumers, and sanitized provider configuration.
- `GET :3002/internal/metrics` reports queue counts plus outbox, scheduling, and
  dead-letter state.

Health checks never call FCM or Web Push networks. Real provider mode resolves
Firebase and VAPID private material only from mounted references. Never run a
provider test unless `PROVIDER_TEST_MODE=true`, the environment is non-production,
and the subscription is an explicitly registered test recipient.
