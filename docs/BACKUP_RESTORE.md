# Backup and restore

The logical backup tool uses `pg_dump` custom format, a timestamped filename,
SHA-256 checksum, and `PGPASSFILE`. It refuses silent overwrite and never places
a password on the command line.

```sh
BACKUP_DRY_RUN=true pnpm backup:postgres
BACKUP_DRY_RUN=false pnpm backup:postgres
```

Hand the dump and checksum to the operator-managed encrypted storage system.
This repository does not configure a cloud account. Retention defaults are 30
daily restore points plus operator-defined monthly archives. RPO is 15 minutes
when paired with external WAL archiving; RTO target is two hours.

Restore only to a pre-created empty database whose name ends in
`_restore_verify`:

```sh
RESTORE_DRY_RUN=true pnpm restore:verify
RESTORE_DRY_RUN=false \
RESTORE_CONFIRM=RESTORE_DISPOSABLE_VERIFICATION_DATABASE \
pnpm restore:verify
```

After restore, run migration verification, table/count integrity checks,
sanitized application readiness, and a no-provider test suite. Drop the
disposable database only after evidence is retained. A backup is not valid until
this verification succeeds.
