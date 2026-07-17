# OneSignal Migration Cohorts Runbook

This document details the operational strategy to migrate HalkTV's active web and mobile push subscribers from OneSignal to the self-hosted platform without interrupting delivery services or triggering duplicate push notifications.

---

## 1. Migration Cohort Phases

The cutover follows a staged cohort expansion to verify delivery capacity, network bandwidth, and application stability:

1. **Phase 1: Internal Staging** — Test tokens belonging to internal QA and developers.
2. **Phase 2: Internal Production** — 100 internal production devices (employees and partners).
3. **Phase 3: 1% Production Cohort** — Initial random slice to verify database performance under light real-world load.
4. **Phase 4: 10% Production Cohort** — Intermediate scaling phase to measure queue depths and delivery speeds.
5. **Phase 5: Platform-by-Platform Ramp** — Migration of remaining subscribers divided by platform (e.g. Web first, followed by Android and iOS).
6. **Phase 6: Full Production Cutover** — 100% of sends routed through the new platform.

---

## 2. SQL Hash Slicing Strategy

To partition web push subscriptions and devices deterministically without changing schemas, use the PostgreSQL `hashtext` function:

### 1% Cohort Selector Query

```sql
SELECT id, platform, installation_id
FROM "devices"
WHERE abs(hashtext(id::text)) % 100 < 1;
```

### 10% Cohort Selector Query

```sql
SELECT id, platform, installation_id
FROM "devices"
WHERE abs(hashtext(id::text)) % 100 < 10;
```

These queries distribute subscriptions deterministically and can be combined with segment targeting rules.

---

## 3. Mobile App Version Split (FCM)

For mobile apps, migration is tied to application releases:

1. **Targeting Rule**:
   - Route notifications via HalkTV's self-hosted NestJS/FCM provider for app versions `>= 2.0.0` (which bundle the new SDK client).
   - Continue routing pushes via the legacy OneSignal SDK/API configurations for client versions `< 2.0.0`.
2. **Exclusion Check Query**:
   ```sql
   SELECT id
   FROM "devices"
   WHERE app_version >= '2.0.0';
   ```

---

## 4. Double-Send Prevention Checklist

To prevent duplicate push messages from displaying on user devices:

- [ ] **Client SDK Unregistration**:
      Upon successful registration in the new system via the client SDK, immediately disable/unregister the device from OneSignal.
- [ ] **Audience Exclusions**:
      Ensure that when sending a notification, the targets sent to the self-hosted engine are subtracted/excluded from the legacy OneSignal send list.
- [ ] **Unique Fingerprint Checks**:
      Verify endpoint fingerprints (`endpointFingerprint` column) to ensure that double registrations under duplicate keys are rejected.

---

## 5. Rollback Triggers

Immediately halt migration and revert target cohorts back to OneSignal if any of the following thresholds are breached:

- **Accepted Delivery Rate**: Falls below 95% for any batch.
- **Queue Wait Time**: Breaking-news queue delay exceeds 10 seconds.
- **Provider Authentication Errors**: Any Firebase Admin or Web Push VAPID auth failure.
- **Duplicate Send Incidents**: Any reported duplicate receipt of a notification.
