# Production Cutover & Retirement Runbook

This runbook outlines the pre-flight safety checklists, cutover phases, de-provisioning sequence, and rollback steps to transition the HalkTV Notification Platform to full production traffic.

---

## 1. Pre-Flight Safety Checklist

Before initiating the DNS cutover or routing 100% of user traffic, verify that each of the following audit items is green:

- [ ] **Encryption & JWT Secret Check**:
  - `ENVELOPE_ENCRYPTION_KEY` is set to a cryptographically secure 256-bit key (exactly 32 characters) inside host settings.
  - `JWT_SECRET` is unique and configured with a high-entropy string.
- [ ] **VAPID Key Pair Validation**:
  - The production VAPID public key matches the keys embedded in the active browser SDK client scripts.
- [ ] **Staging Verification**:
  - All staging cohorts (1%, 10%) have been observed for at least 48 hours without any error anomalies or accepted rate drops.
- [ ] **Backup Success Verify**:
  - The pg_dump automated backup script (`deploy/scripts/backup.sh`) is configured to run daily and a recovery test has succeeded.
- [ ] **Rate Limiting Verification**:
  - Endpoint rate limits are configured on `/api/v1/auth/` and `/api/v1/notifications/events` to protect APIs.

---

## 2. Cutover Execution Sequence

Perform the cutover during low-traffic maintenance windows (e.g. 02:00 - 04:00 TRT):

1. **Deploy Containers**: Build and deploy the verified production Compose images (`compose.production.yml`).
2. **DNS Swap**: Update DNS proxy settings (e.g., Cloudflare) to route `bildirim.halktv.com.tr` traffic to the new proxy/admin interface.
3. **Migrate Remaining Cohorts**: Increment cohort filters from 10% to 50%, and then to 100% over a 4-hour monitoring window.
4. **Audit Monitoring Panel**: Check latency, accepted rates, and database/redis CPU loads on the Grafana operational panels.

---

## 3. OneSignal De-provisioning Checklist

Once 100% of traffic is routed and verified for 7 consecutive days, start the legacy de-provisioning sequence:

- [ ] **API Deactivation**: Disassociate/disable active OneSignal API key credentials.
- [ ] **SDK Code Clean**: Remove OneSignal client-side script imports from website HTML templates and mobile application repositories.
- [ ] **Hooks Cleanup**: Delete active webhook URLs pointing to OneSignal endpoints.

---

## 4. Rollback Plan

If any critical threshold is breached (delivery rates dropping below 95%, database lockups, or duplicate send incidents):

1. **Freeze Sends**: Stop any new notification drafts or approval runs.
2. **DNS Rollback**: Immediately revert DNS/Cloudflare configurations to route traffic back to OneSignal.
3. **Notify On-Call**: Trigger the emergency Slack/ops channels to declare P1 severity.
