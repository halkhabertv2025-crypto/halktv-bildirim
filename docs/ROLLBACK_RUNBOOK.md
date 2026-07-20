# Rollback runbook

Database migrations are forward-only. Never use `prisma migrate reset`,
`migrate dev`, manual migration-table edits, or deletion of historical rows in
staging/production.

For an application regression, keep the migrated database, redeploy the previous
immutable API/worker/Admin image digests, and verify readiness and queue recovery.
If the previous application is incompatible with the new schema, create and
review a forward corrective migration before rollout.

For verified destructive data loss, stop API and workers, preserve the failed
database for investigation, and restore a checksum-verified pre-migration backup
to a new database. Switch the secret reference only after restore validation.
Record the recovery point, data gap, audit evidence, and approver. Restoring a
backup is an incident operation, not the default code rollback.

## OneSignal migration rollback

Prerequisite: authenticated `operations.manage` operator, verified MFA/recent
step-up, incident reason, and retained OneSignal secret reference.

```text
pnpm cutover:rollback --confirm ROLLBACK_TO_LEGACY --reason "<incident/ticket>"
```

Expected result: routing enters `emergency_rollback`, cohort percentage becomes
zero, the kill switch is enabled, unpublished new-platform batches are
cancelled, and assigned ledger rows are marked cancelled. Existing delivery,
audit, subscription, provider, encryption-key, and migration history remains.
The command reports affected batch/assignment counts. It never resends a
logical notification through legacy because the deduplication ledger remains.

Use this same guarded action for API failure, worker failure, Redis failure, FCM
failure, Web Push failure, Service Worker conflict, wrong audience, duplicate
delivery, or a security incident. For a database failure, first freeze sends
and follow the checksum-verified restore procedure; do not mutate the migration
history. Evidence fields: operator, reason, previous/next mode, affected counts,
readiness snapshot, incident ID, timestamps, and post-rollback health. Owner:
incident commander with platform and security approvers.
