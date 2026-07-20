# OneSignal migration runbook

This runbook has exactly two stages: migration readiness/controlled dual-run,
then production cutover/rollback readiness. No command contacts OneSignal, FCM,
or Web Push unless separate staging-only provider configuration explicitly
enables a verified test recipient.

## Stage 1 — readiness and controlled dual-run

| Action    | Prerequisite                                            | Exact command                                                                                               | Expected result                            | Evidence                 | Pass/fail                                 | Rollback                       | Role               |
| --------- | ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------ | ------------------------ | ----------------------------------------- | ------------------------------ | ------------------ |
| Inventory | Protected sanitized export                              | `pnpm migration:inventory --input <path>`                                                                   | Sanitized counts and compatibility classes | source checksum + report | no secrets; one scope                     | none, read-only                | migration operator |
| Inspect   | Inventory reviewed                                      | `pnpm migration:inspect --input <path>`                                                                     | Strict schema result                       | report ID                | no unknown/malformed fields               | correct export                 | migration operator |
| Dry run   | Compatibility expectations configured                   | `pnpm migration:dry-run --input <path>`                                                                     | `writesPerformed=false`                    | saved output             | invalid rows understood                   | correct export                 | migration operator |
| Import    | Backup and dry-run approval                             | `pnpm migration:import --input <path> --confirm IMPORT_SANITIZED_EXPORT`                                    | Chunked, resumable import                  | import ID + checksum     | completed; quarantine reviewed            | `pnpm migration:rollback-plan` | DB operator        |
| Reconcile | `MIGRATION_ORGANIZATION_ID` and `MIGRATION_ENVIRONMENT` | `pnpm migration:reconcile`                                                                                  | Matching device/subscription IDs linked    | coverage snapshot        | no tenant mismatch                        | leave records intact           | migration operator |
| Coverage  | Import/reconciliation complete                          | `pnpm migration:coverage`                                                                                   | Clearly labelled migration coverage        | report                   | thresholds reviewed                       | keep legacy-only               | release manager    |
| Shadow    | readiness healthy, step-up                              | `pnpm cutover:set-mode --mode shadow --percentage 0 --confirm APPLY_PRODUCTION_CUTOVER --reason "<reason>"` | Audience comparison only; no provider send | audit/cutover event      | no delivery batches for shadow recipients | guarded rollback               | release manager    |

Imports are sorted by non-secret `record_id`, processed in transactional chunks,
and checkpointed after each committed chunk. Re-running the same checksum is
idempotent. Invalid rows enter a sanitized quarantine table. Organization and
environment mixing is rejected.

Mobile coexistence uses stable installation IDs. Updated applications register
with the new backend; old versions remain with the legacy system. Refreshed FCM
tokens update the encrypted subscription record while fingerprint uniqueness
prevents duplicates. Anonymous installations remain valid. Coverage is
measured by app version and successful backend registration; an old OneSignal
record alone is not counted as migrated.

Web compatibility is evidence-based. Preserve the existing Service Worker path
only when the actual origin, path, scope, and subscription configuration match.
Never register competing workers on overlapping scopes. Incompatible browsers
are marked for re-subscription. The SDK exposes sanitized migration state, never
prompts a denied user, enforces a cooldown after soft-prompt dismissal, and
requires a user-initiated permission action.

Routing modes are `legacy_only`, `shadow`, `canary`, `new_platform_only`, and
`emergency_rollback`. A SHA-256 stable bucket over organization and subscription
identity defines 1/5/10/25/50/100 percent cohorts. Test recipients are
separable. The send ledger binds one logical notification, identity fingerprint,
provider assignment, and unique deduplication key.

## Stage 2 — cutover and rollback readiness

Proceed only through [CUTOVER_RUNBOOK.md](./CUTOVER_RUNBOOK.md). Cohort changes
are manual and never auto-advance.
