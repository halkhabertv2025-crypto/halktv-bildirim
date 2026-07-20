# Production cutover runbook

## Pre-cutover

Run:

```text
pnpm cutover:verify
```

Prerequisites: completed staging acceptance; applied migrations; a
checksum-verified PostgreSQL backup; reachable Redis/API/worker/Admin; real
provider mode; Firebase and VAPID secret references; reviewed origin and Service
Worker scope; non-placeholder production secrets; at least two configured
workers; bounded queue/outbox lag; reviewed dead letters; closed circuit
breakers; verified test recipients; retained OneSignal rollback access; mock
mode disabled. Any failed required check blocks cutover and prints only
sanitized details.

Evidence: attach command output, image digests, backup checksum record,
acceptance record, operator identity, and incident channel. Responsible role:
release manager with database and security approvers. Failure action:
`pnpm cutover:rollback --confirm ROLLBACK_TO_LEGACY --reason "<reason>"`.

## Canary

Set `MIGRATION_ORGANIZATION_ID`, `MIGRATION_ENVIRONMENT=production`,
`CUTOVER_OPERATOR_USER_ID`, and a short-lived `CUTOVER_STEP_UP_EVIDENCE`
delivered outside Git. The operator must be active, hold `operations.manage`,
have verified MFA, and have a session stepped up within ten minutes.

```text
pnpm cutover:set-mode --mode canary --percentage 1 --confirm APPLY_PRODUCTION_CUTOVER --reason "<ticket>"
pnpm cutover:set-mode --mode canary --percentage 5 --confirm APPLY_PRODUCTION_CUTOVER --reason "<ticket>"
pnpm cutover:set-mode --mode canary --percentage 10 --confirm APPLY_PRODUCTION_CUTOVER --reason "<ticket>"
pnpm cutover:set-mode --mode canary --percentage 25 --confirm APPLY_PRODUCTION_CUTOVER --reason "<ticket>"
pnpm cutover:set-mode --mode canary --percentage 50 --confirm APPLY_PRODUCTION_CUTOVER --reason "<ticket>"
```

Expected result: before/after state, audit event, and rollback command. Evidence:
accepted gate record for the previous cohort. Pass: all reviewed gates meet
thresholds. Fail: stop; do not advance; execute guarded rollback when warranted.
Responsible role: release manager. Commands never progress automatically.

## Final cutover

```text
pnpm cutover:set-mode --mode new_platform_only --confirm APPLY_PRODUCTION_CUTOVER --reason "<ticket>" --rollback-window-ends-at "<ISO-8601>"
```

Prerequisites: explicit 100% acceptance evidence, future rollback-window end,
no unresolved critical migration errors, no unacknowledged high/critical
security events, healthy queue/outbox, verified invalid-subscription behavior,
active web re-subscription plan, accepted mobile coverage, and OneSignal kept
disabled-ready. No legacy records, subscriptions, provider configs, encryption
keys, or audit history are deleted.
