# Database package

Database Phases 1, 2, 3A, 3B1, and 3B2 own the PostgreSQL organization, administrative identity,
provider metadata, audience, notification authoring, approval, scheduling, durable batch-planning,
delivery-attempt, event-stream, daily analytics, webhook history, transactional outbox,
dead-letter, idempotency, audit, and security-event schema. PostgreSQL is the durable source of
truth. This package does not implement notification delivery, webhook HTTP calls, provider network
calls, BullMQ publication, API controllers, or Admin Panel behavior.

The forward-only `20260718183000_onesignal_migration_cutover` migration adds
sanitized import/checkpoint/quarantine state, deterministic cohort assignments,
per-organization/environment routing configuration, an idempotent send ledger,
acceptance evidence, and immutable cutover history. PostgreSQL triggers enforce
tenant/environment consistency and block updates/deletes of cutover events.
Migration tables never contain raw mobile tokens, browser endpoints, p256dh,
auth values, Firebase credentials, VAPID private keys, or OneSignal REST keys.

## Local setup

Use development-only values from the repository `.env.example` file. Never place production
credentials in repository files.

```powershell
docker compose up -d postgres
pnpm --filter @pulse/database prisma:format
pnpm --filter @pulse/database prisma:validate
pnpm --filter @pulse/database db:migrate
pnpm --filter @pulse/database db:seed
pnpm --filter @pulse/database test:integration
```

The development seed is idempotent and creates:

- one development organization and its settings;
- the documented default permission catalog;
- owner, admin, editor, approver, viewer, and api_operator system roles;
- least-privilege role-permission mappings;
- breaking-news, politics, economy, world, sports, culture, and technology topics.

Seeded topics are public defaults in the development organization. The seed creates no user,
password, refresh token, API key, MFA secret, recovery code, provider credential, push token,
browser endpoint, p256dh/auth key, or external user.

The seed also creates no template, notification, localization, target, approval, test recipient,
durable notification job, delivery batch, delivery attempt, notification event, analytics metric,
webhook endpoint/delivery, outbox event, dead-letter item, idempotency record, audit log, security
event, URL, or recipient data.

Prisma does not support nullable scalar lists. The documented optional `allowed_ips` value is
therefore normalized to a non-null PostgreSQL `inet[]`; an empty array means no IP restriction.

## Migration and rollback

The initial migration enables `pgcrypto`, `citext`, `btree_gin`, and `pg_trgm`, then creates the
Phase 1 tables and constraints. The additive Phase 2 migration creates provider and audience enums,
tables, partial indexes, JSONB GIN indexes, and payload checks. Applied migrations must not be
edited in production.

The additive Auth Phase 2 migration stores durable `mfa_authenticated_at` assurance on sessions,
requires canonical SHA-256 recovery-code hashes, rejects empty MFA ciphertext, and permits at most
one non-revoked TOTP method per user. TOTP plaintext and recovery-code plaintext remain application
concerns and are never seeded.

The additive Phase 3A migration creates notification authoring, localization, target, approval,
test-recipient, durable-job, and delivery-batch tables. It uses raw SQL for partial uniqueness,
target-shape validation, workflow-safe timestamp checks, job/batch bounds, and checksum validation.
Notification-owned localizations, targets, approvals, jobs, and batches use `ON DELETE CASCADE`;
their user, audience, and provider references use `ON DELETE RESTRICT` to protect referenced
history.

The additive Phase 3B1 migration creates `delivery_attempts`, `notification_events`,
`notification_metrics_daily`, and `audience_metrics_daily`. Raw delivery attempts are append-only
operational history: provider `accepted` means the provider accepted the request, while `delivered`
is only used when a delivery confirmation exists. Client interaction events such as opened,
clicked, displayed, dismissed, and unsubscribed require at least one recipient identity reference.
Event ingestion is idempotent through `(organization_id, event_id)` when an event ID is supplied.
Daily notification metrics can be rebuilt from raw attempts and events; daily audience metrics are
point-in-time aggregates.

Phase 3B1 intentionally does not enable partitioning yet. `delivery_attempts` is the candidate for
monthly range partitioning by `attempted_at`; `notification_events` is the candidate for monthly
range partitioning by `occurred_at`. PostgreSQL partitioned-table unique constraints must include
the partition key, so a future partitioning migration must either replace
`delivery_attempts_unique_attempt_uq` and `notification_events_event_id_uq` with partition-key-aware
keys or introduce a small unpartitioned idempotency guard table before dual-writing, backfilling,
and cutting over. Retention can then drop complete old partitions instead of deleting rows
individually.

The additive Phase 3B2 migration creates `webhook_endpoints`, `webhook_deliveries`,
`outbox_events`, `dead_letter_items`, `idempotency_records`, `audit_logs`, and `security_events`,
plus the `webhook_delivery_status` enum. Outbox rows are the durable source of truth for event
publication; Redis and BullMQ may be reconstructed from PostgreSQL and are not represented by this
database-only phase. Webhook delivery rows reference their endpoint with `ON DELETE RESTRICT`, and
organization-owned reliability/history rows restrict organization deletion so operational history
cannot disappear through a parent cascade.

Webhook signing secrets are accepted only in the `signing_secret_ciphertext bytea` column. The
application must perform envelope encryption before insert; PostgreSQL validates that ciphertext is
present but cannot prove which cipher or key-management system produced it. Idempotency request
hashes use canonical lowercase, 64-character SHA-256 hexadecimal encoding. Audit logs accept inserts
but a PostgreSQL trigger blocks direct `UPDATE` and `DELETE`. Documented actor foreign keys use
`ON DELETE SET NULL`; the trigger permits only the nested referential update generated by those
foreign-key actions so the immutable audit record remains while a deleted actor reference is
cleared.

Phase 3B2 does not create workers or retention jobs. `webhook_deliveries`, `outbox_events`, and
`audit_logs` remain candidates for monthly range partitioning by their documented timestamp columns.
As with Phase 3B1, a future partitioning change must account for PostgreSQL partition-key rules,
backfill data in bounded batches, validate indexes and retention, and cut over with application
writes paused or dual-written under a reviewed plan.

Provider configuration stores only a secret reference and non-secret JSON metadata. Firebase
service-account JSON and VAPID private keys remain outside PostgreSQL. Mobile tokens are represented
by encrypted ciphertext plus a SHA-256 fingerprint; Web Push endpoints use a fingerprint for exact
deduplication. Encryption and fingerprint generation are application responsibilities and are not
implemented by this database-only phase.

`segment_snapshots.notification_id` references `notifications.id` with `ON DELETE SET NULL`.
Snapshots are preserved if a notification or soft-deletable segment is removed; only the deleted
parent reference is cleared.

Local rollback uses `prisma migrate reset --force` only against a disposable development database.
Production rollback is forward-only: disable new application writes, deploy a reviewed compensating
migration that drops Phase 2 objects only after confirming they contain no required data, or restore
from a verified pre-migration backup. Never edit or automatically reverse an applied migration.

For Auth Phase 2, first deploy application code that no longer reads session MFA assurance. A
reviewed forward compensating migration may then drop `user_mfa_methods_active_totp_uq`, the new MFA
and recovery-code checks, the session timestamp check, and finally
`sessions.mfa_authenticated_at`. Existing encrypted MFA methods and hashed recovery codes should be
preserved unless their loss is explicitly approved; restore from backup when assurance history must
be retained.

For Phase 3A, a reviewed compensating migration must first remove the snapshot notification foreign
key, then drop Phase 3A tables in reverse dependency order before dropping the six Phase 3A enums.
Do this only after confirming that notification history is disposable and no later migration depends
on these objects. Otherwise restore from a verified pre-Phase-3A backup.

For Phase 3B1, a reviewed compensating migration must first stop application writes to delivery and
analytics tables, export any required operational history, then drop `audience_metrics_daily`,
`notification_metrics_daily`, `notification_events`, and `delivery_attempts` before dropping the
`event_type` and `delivery_status` enums. Do not remove these objects if notification delivery,
analytics, retention, or audit workflows already depend on them; restore from a verified
pre-Phase-3B1 backup instead.

For Phase 3B2, stop webhook, outbox, idempotency, dead-letter, audit, and security-event writes before
rollback. Export all required historical records, drop the `audit_logs_immutable` trigger and
`block_audit_logs_mutation()` function, then drop tables in reverse dependency order:
`security_events`, `audit_logs`, `idempotency_records`, `dead_letter_items`, `outbox_events`,
`webhook_deliveries`, and `webhook_endpoints`; finally drop `webhook_delivery_status`. Use a reviewed
forward compensating migration only when the data is confirmed disposable and no later migration
depends on it. Otherwise restore a verified pre-Phase-3B2 backup; never edit or reverse the applied
migration in place.

## Notification engine ownership

Notification state, durable jobs, delivery batches, attempts, idempotency records, audit rows and
outbox events remain authoritative in PostgreSQL. Redis/BullMQ transports identifier-only work
references and can be rebuilt from unpublished outbox events. Provider credentials, raw mobile
tokens and Web Push endpoint keys are never copied into queue payloads.

Notification Engine Phase 1 uses deterministic mock FCM and Web Push adapters. Provider Delivery
adds real adapters in the worker process; production requires `PUSH_PROVIDER_MODE=real`.

The forward-only notification-engine migration adds `delivery_batch_recipients` as the durable,
exact membership of each planned batch. Workers verify the stored SHA-256 checksum against these
rows before delivery, skip subscriptions that became inactive, and retry only unresolved transient
results. Scope validation rejects a batch, notification, organization, or subscription mismatch.
Rollback requires stopping delivery workers, preserving any required attempt history, then removing
the trigger/function and table through a reviewed compensating migration; applied migrations are
never edited in place.

Provider Delivery reuses the audience schema. Mobile tokens and browser destination values are
encrypted before insertion; fingerprints remain available for reconciliation. Firebase
service-account JSON and VAPID private keys remain external secret references. No migration is
required because the existing bytea/text destination columns store versioned encryption envelopes.
