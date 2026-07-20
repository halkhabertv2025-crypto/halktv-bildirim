# Staging acceptance checklist

Record evidence in the ticket or release record. Never paste tokens, endpoints,
keys, cookies, or ciphertext. The guarded smoke test may target only an explicit
row in `notification_test_recipients`.

| Check                          | Expected result                                                         | Evidence                                   | Pass/fail | Rollback or remediation                       |
| ------------------------------ | ----------------------------------------------------------------------- | ------------------------------------------ | --------- | --------------------------------------------- |
| Admin login                    | Valid staging user reaches dashboard; generic errors for invalid login  | Request ID and screenshot with PII removed | ___       | Disable ingress; inspect auth/security events |
| MFA setup                      | TOTP activates only after verification                                  | Sanitized audit ID                         | ___       | Revoke method and repeat enrollment           |
| MFA recovery                   | One recovery code works once                                            | Sanitized audit ID                         | ___       | Regenerate recovery codes                     |
| API-key creation               | Secret appears once; later views show prefix only                       | API-key ID and audit ID                    | ___       | Revoke key immediately                        |
| Mobile test registration       | Explicit test installation and encrypted subscription are active        | Device/subscription IDs                    | ___       | Deactivate test subscription                  |
| Browser Web Push registration  | Allowed origin installs an active test subscription                     | Device/subscription IDs                    | ___       | Unsubscribe and clear service worker          |
| Service Worker installation    | `/push-service-worker.js` installs at `/` scope                         | Browser application screenshot             | ___       | Remove registration; verify proxy route       |
| Topic changes                  | Add/remove is idempotent and organization-scoped                        | Topic and device IDs                       | ___       | Restore prior topic set                       |
| Draft creation                 | Draft and audit/outbox rows commit together                             | Notification/audit/outbox IDs              | ___       | Cancel or retain draft                        |
| Approval                       | Exact version is approved by another authorized user                    | Approval and audit IDs                     | ___       | Reject or invalidate via edit                 |
| Breaking-news step-up          | Send is denied without valid, bound step-up proof                       | Request ID and security event              | ___       | Revoke session and investigate                |
| Scheduled notification         | Due job appears once and records schedule lag                           | Notification/job IDs                       | ___       | Cancel before due time                        |
| Cancellation                   | Pre-send cancellation prevents new batches                              | Notification/audit IDs                     | ___       | Stop workers if delivery began                |
| FCM test send                  | Exactly one registered mobile test recipient gets a normalized attempt  | Sanitized IDs/status/code                  | ___       | Disable staging FCM provider                  |
| Web Push test send             | Exactly one registered browser test recipient gets a normalized attempt | Sanitized IDs/status/code                  | ___       | Disable staging Web Push provider             |
| Click/open event               | Signed event is accepted once; replay is idempotent                     | Event ID and metric delta                  | ___       | Disable event ingress; inspect HMAC key       |
| Accepted vs delivered          | UI/API labels provider acceptance separately from confirmed delivery    | Analytics screenshot and counts            | ___       | Correct mapping; rebuild aggregate            |
| Invalid-token cleanup          | Invalid result marks subscription invalid and records history           | Subscription/attempt IDs                   | ___       | Restore only after new client registration    |
| Queue health                   | All documented queues report waiting/active/delayed/failed counts       | Operations response                        | ___       | Pause sends; recover Redis/worker             |
| Dead-letter requeue            | Authorized step-up creates audit and recovery outbox event              | Dead-letter/audit IDs                      | ___       | Resolve manually; keep history                |
| Security-event acknowledgement | Authorized user acknowledges without deleting event                     | Security-event ID                          | ___       | Reopen via operator procedure                 |
| Backup and restore             | Checksum-valid backup restores into disposable database                 | Backup manifest and restore report         | ___       | Reject backup; create a new one               |
| Restart recovery               | API/worker restart without duplicate durable work                       | Failure-check report                       | ___       | Stop rollout; restore previous images         |
| Worker horizontal safety       | Two workers preserve unique batch/attempt/job invariants                | Query evidence and worker IDs              | ___       | Scale to one; investigate locks/idempotency   |

Acceptance is complete only when every row is marked pass, the migration status
is clean, backup verification is attached, and no real broadcast was used.
