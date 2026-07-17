# Disaster Recovery Runbook

**Project:** HalkTV Notification Platform  
**Target RPO (Recovery Point Objective):** 15 Minutes  
**Target RTO (Recovery Time Objective):** 2 Hours

---

## 1. Incident Declaration & Send Freeze

On detection of severe platform degradation (corruption, host loss, or datacenter failure):

1. **Declare Incident**: Alert the on-call operational team.
2. **Freeze Sends**: Stop any incoming notification authoring requests immediately to prevent partial data writes. Pause queues if Redis is accessible.

---

## 2. Infrastructure Setup & Database Recovery

1. **Provision Host**: Spin up a target VM node or isolated staging cluster.
2. **Restore PostgreSQL Database**:
   - Locate the latest daily compressed backup dump file (e.g. `/backups/postgres_backup_YYYYMMDD_HHMMSS.sql.gz`).
   - Copy the backup file to the target machine host.
   - Run the restoration tool script:
     ```bash
     ./deploy/scripts/restore.sh /backups/postgres_backup_YYYYMMDD_HHMMSS.sql.gz
     ```
3. **Start Redis Service**: Initialize clean Redis nodes.
4. **Rebuild Queues**:
   - Once postgres and redis are online, the system will reconstruct delivery records. Since postgres is the durable source of truth, any missing BullMQ queue jobs can be re-queued safely from the `outbox_events` and database delivery states.

---

## 3. Post-Recovery Verification

1. **Verify Database Health**: Inspect active subscriptions and the latest notification event rows.
2. **Run Liveness/Readiness Checks**: Ensure API and worker container status probes pass cleanly:
   - `GET http://localhost:3000/health/ready` -> Should return `{"status": "healthy", "checks": {"database": "up"}}`
3. **Execute Test Sends**: Trigger a test notification targeting internal recipient test groups.
4. **Resume Production**: After verification completes, unfreeze and re-enable dual-control administrative actions.
