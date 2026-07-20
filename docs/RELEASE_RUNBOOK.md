# Release runbook

1. Pin `IMAGE_REVISION` to the reviewed Git commit and build all three images.
2. Run `pnpm install --frozen-lockfile`, Prisma validation, lint, typecheck,
   tests, build, format check, credential scan, and Compose config validation.
3. Create and checksum a pre-deployment logical backup. Verify the most recent
   backup in a disposable database.
4. Provision the documented secret files with restrictive permissions. Run
   `pnpm staging:verify`; resolve every error before continuing.
5. Start PostgreSQL and Redis, then run only the one-shot `migrate` service.
   Confirm `pnpm db:migrate:verify` reports at least one applied migration and
   zero incomplete migrations.
6. Start API and worker, wait for readiness, then Admin and reverse proxy.
   Optionally start the `observability` profile, verify both Prometheus targets
   are up, and confirm the provisioned Grafana dashboard has current data.
7. Complete `docs/STAGING_ACCEPTANCE.md`. Run `pnpm staging:smoke` only when the
   protected shell already contains real staging provider credentials and an
   explicitly registered test subscription.
8. Record image digests, commit, migration count, backup checksum, acceptance
   evidence, and approver. No automatic production deployment is configured.

Example staging commands:

```sh
docker compose -p pulse-staging -f compose.yml -f docker-compose.staging.yml config
docker compose -p pulse-staging -f compose.yml -f docker-compose.staging.yml up -d postgres redis
docker compose -p pulse-staging -f compose.yml -f docker-compose.staging.yml run --rm migrate
docker compose -p pulse-staging -f compose.yml -f docker-compose.staging.yml up -d api worker admin reverse-proxy
pnpm staging:verify
```
