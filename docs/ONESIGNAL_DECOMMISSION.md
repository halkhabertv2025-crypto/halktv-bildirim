# OneSignal staged decommission

Decommission begins only after the documented rollback window:

1. Stop new OneSignal campaign creation.
2. Retain the account, application, and secret references during rollback.
3. Preserve sanitized exports, source checksums, and legally required reports.
4. Record final mobile registration and web reconciliation/re-subscription coverage.
5. Remove the mobile legacy SDK only after the approved coverage threshold.
6. Remove the legacy Service Worker only after origin/path/scope compatibility review.
7. Revoke OneSignal API keys after the rollback window with security approval.
8. Remove legacy secret references from runtime stores and verify deployment.
9. Record remaining users that require re-subscription.
10. Handle financial cancellation as a separate authorized business action.

This repository does not delete OneSignal applications, revoke credentials,
publish applications, or cancel billing automatically.
