# Production cutover

The canonical production procedure is
[CUTOVER_RUNBOOK.md](./CUTOVER_RUNBOOK.md), with gates in
[CUTOVER_ACCEPTANCE.md](./CUTOVER_ACCEPTANCE.md), rollback in
[ROLLBACK_RUNBOOK.md](./ROLLBACK_RUNBOOK.md), and monitoring in
[POST_CUTOVER_MONITORING.md](./POST_CUTOVER_MONITORING.md).

Production routing changes are database-backed feature-state changes; they do
not require DNS mutation. Every change is manually invoked, readiness-gated,
permission-checked, MFA/step-up-bound, and audited with before/after state.
There is no automatic cohort progression.

OneSignal remains disabled-ready through the explicitly recorded rollback
window. Do not revoke credentials, remove SDKs, remove a Service Worker, delete
the application, or cancel billing as part of cutover. Follow
[ONESIGNAL_DECOMMISSION.md](./ONESIGNAL_DECOMMISSION.md) afterward.
