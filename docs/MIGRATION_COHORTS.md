# Migration cohorts

Canonical execution steps are in [MIGRATION_RUNBOOK.md](./MIGRATION_RUNBOOK.md)
and [CUTOVER_RUNBOOK.md](./CUTOVER_RUNBOOK.md).

Cohorts are deterministic buckets 0–99 derived from SHA-256 over organization
ID and installation/subscription identity. They are not based on PostgreSQL
`hashtext`, whose stability is not an application contract. Supported rollout
levels are internal test, 1%, 5%, 10%, 25%, 50%, and 100%.

The same identity remains in its bucket. Internal test recipients remain
separately marked. Logs, dashboards, audit metadata, and progress messages use
record IDs or SHA-256 fingerprints, never installation IDs, raw push tokens,
browser endpoints, p256dh, or auth values.

Every resolved recipient receives one durable provider assignment in
`migration_send_ledger`, keyed by organization, logical notification, and
identity fingerprint. `shadow` records comparison assignments but creates no
provider delivery. `emergency_rollback` routes to legacy immediately without
deleting data.
