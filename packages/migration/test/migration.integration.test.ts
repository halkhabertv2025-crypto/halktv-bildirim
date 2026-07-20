import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  CutoverService,
  MigrationStore,
  buildInventory,
  cohortBucket,
  deduplicationKey,
  identityFingerprint,
  parseExportFile,
  readinessSnapshot,
  sha256,
} from '../src/index.js';

const databaseUrl = process.env.DATABASE_URL ?? '';
const describeDatabase = databaseUrl ? describe : describe.skip;

describeDatabase('OneSignal migration integration', () => {
  const pool = new Pool({ connectionString: databaseUrl });
  const organizationId = randomUUID();
  const operatorId = randomUUID();
  const deviceId = randomUUID();
  const subscriptionId = randomUUID();
  const notificationId = randomUUID();
  const providerId = randomUUID();
  const roleId = randomUUID();
  let directory = '';

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), 'pulse-migration-'));
    await pool.query(
      `INSERT INTO organizations(id,name,slug,status)
       VALUES($1,'Synthetic Migration Organization',$2,'active')`,
      [organizationId, `migration-${organizationId}`],
    );
    await pool.query(
      `INSERT INTO users(id,organization_id,email,display_name,status,email_verified_at)
       VALUES($1,$2,$3,'Synthetic Operator','active',now())`,
      [operatorId, organizationId, `operator-${organizationId}@example.test`],
    );
    await pool.query(
      `INSERT INTO permissions(code,description) VALUES('operations.manage','Synthetic operations')
       ON CONFLICT(code) DO NOTHING`,
    );
    await pool.query(
      `INSERT INTO roles(id,organization_id,name,slug,is_system)
       VALUES($1,$2,'Migration Operator','migration-operator',false)`,
      [roleId, organizationId],
    );
    await pool.query(
      `INSERT INTO role_permissions(role_id,permission_id)
       SELECT $1,id FROM permissions WHERE code='operations.manage'`,
      [roleId],
    );
    await pool.query(`INSERT INTO user_roles(user_id,role_id) VALUES($1,$2)`, [operatorId, roleId]);
    await pool.query(
      `INSERT INTO user_mfa_methods(user_id,method_type,label,secret_ciphertext,verified_at)
       VALUES($1,'totp','synthetic',decode('010203','hex'),now())`,
      [operatorId],
    );
    await pool.query(
      `INSERT INTO sessions(user_id,refresh_token_hash,expires_at,mfa_authenticated_at)
       VALUES($1,$2,now()+interval '1 hour',now())`,
      [operatorId, sha256(`refresh-${organizationId}`)],
    );
    await pool.query(
      `INSERT INTO provider_configs
        (id,organization_id,provider,name,environment,enabled,project_identifier,
         secret_reference,config)
       VALUES($1,$2,'fcm','Synthetic FCM','staging',true,'synthetic-project',
              'secret-ref://synthetic/fcm','{}'::jsonb)`,
      [providerId, organizationId],
    );
    await pool.query(
      `INSERT INTO devices
        (id,organization_id,platform,environment,installation_id,app_version)
       VALUES($1,$2,'android','staging','synthetic-installation-1','2.0.0')`,
      [deviceId, organizationId],
    );
    await pool.query(
      `INSERT INTO push_subscriptions
        (id,organization_id,device_id,provider_config_id,platform,status,
         token_fingerprint,token_ciphertext,permission)
       VALUES($1,$2,$3,$4,'android','active',$5,decode('010203','hex'),'granted')`,
      [subscriptionId, organizationId, deviceId, providerId, sha256('synthetic_mobile_token_0001')],
    );
    await pool.query(
      `INSERT INTO notifications
        (id,organization_id,status,priority,title,body,created_by_user_id)
       VALUES($1,$2,'draft','normal','Synthetic title','Synthetic body',$3)`,
      [notificationId, organizationId, operatorId],
    );
  });

  afterAll(async () => {
    await pool
      .query(`DELETE FROM organizations WHERE id=$1`, [organizationId])
      .catch(() => undefined);
    await pool.end();
    if (directory) await rm(directory, { recursive: true, force: true });
  });

  it('dry-runs, imports transactionally, resumes idempotently, and quarantines invalid rows', async () => {
    const path = join(directory, 'synthetic.json');
    await writeFile(
      path,
      JSON.stringify([
        syntheticMobileRecord(organizationId, 'mobile-001'),
        {
          record_id: 'invalid-001',
          organization_id: organizationId,
          environment: 'staging',
          platform: 'desktop',
          tags: {},
          topics: [],
          segments: [],
        },
      ]),
    );
    const parsed = await parseExportFile(path);
    const dryRun = buildInventory(parsed.records, parsed.checksum, parsed.format);
    expect(dryRun.report.totalRecords).toBe(2);
    const before = await pool.query<{ total: number }>(
      `SELECT count(*)::int total FROM migration_imports WHERE organization_id=$1`,
      [organizationId],
    );
    expect(before.rows[0]?.total).toBe(0);
    const store = new MigrationStore(databaseUrl);
    try {
      const first = await store.importExport(parsed, { inputPath: path, chunkSize: 1 });
      const second = await store.importExport(parsed, { inputPath: path, chunkSize: 1 });
      expect(second.id).toBe(first.id);
      expect(second.processed_count).toBe(2);
      expect(second.quarantined_count).toBe(1);
      const record = await pool.query<{
        device_id: string;
        push_subscription_id: string;
        reconciled_at: Date | null;
      }>(
        `SELECT device_id,push_subscription_id,reconciled_at
           FROM migration_records WHERE import_id=$1 AND source_record_id='mobile-001'`,
        [first.id],
      );
      expect(record.rows[0]).toMatchObject({
        device_id: deviceId,
        push_subscription_id: subscriptionId,
      });
      expect(record.rows[0]?.reconciled_at).toBeInstanceOf(Date);
    } finally {
      await store.close();
    }
  });

  it('rejects mixed organization and environment imports', async () => {
    const path = join(directory, 'mixed.json');
    await writeFile(
      path,
      JSON.stringify([
        syntheticMobileRecord(organizationId, 'mixed-1'),
        {
          ...syntheticMobileRecord(randomUUID(), 'mixed-2'),
          environment: 'development',
        },
      ]),
    );
    const parsed = await parseExportFile(path);
    const store = new MigrationStore(databaseUrl);
    try {
      await expect(store.importExport(parsed, { inputPath: path })).rejects.toThrow(
        'IMPORT_REQUIRES_ONE_ORGANIZATION',
      );
    } finally {
      await store.close();
    }
  });

  it('enforces deterministic cohort assignment and duplicate-send suppression', async () => {
    const fingerprint = identityFingerprint(organizationId, subscriptionId);
    const bucket = cohortBucket(organizationId, subscriptionId);
    await pool.query(
      `INSERT INTO migration_cohort_assignments
        (organization_id,environment,identity_fingerprint,device_id,push_subscription_id,bucket)
       VALUES($1,'staging',$2,$3,$4,$5)`,
      [organizationId, fingerprint, deviceId, subscriptionId, bucket],
    );
    const key = deduplicationKey(organizationId, notificationId, fingerprint);
    await pool.query(
      `INSERT INTO migration_send_ledger
        (organization_id,environment,notification_id,push_subscription_id,
         identity_fingerprint,logical_notification_id,deduplication_key,provider,
         cohort_percentage,cohort_bucket,status)
       VALUES($1,'staging',$2,$3,$4,$2,$5,'new_platform',1,$6,'assigned')`,
      [organizationId, notificationId, subscriptionId, fingerprint, key, bucket],
    );
    await expect(
      pool.query(
        `INSERT INTO migration_send_ledger
          (organization_id,environment,notification_id,push_subscription_id,
           identity_fingerprint,logical_notification_id,deduplication_key,provider,
           cohort_percentage,cohort_bucket,status)
         VALUES($1,'staging',$2,$3,$4,$2,$5,'legacy_onesignal',1,$6,'assigned')`,
        [organizationId, notificationId, subscriptionId, fingerprint, key, bucket],
      ),
    ).rejects.toMatchObject({ code: '23505' });
  });

  it('records guarded mode changes, failed-gate hold, rollback, and immutable history', async () => {
    const service = new CutoverService(databaseUrl);
    const workflowFingerprint = identityFingerprint(organizationId, subscriptionId);
    const workflowBucket = cohortBucket(organizationId, subscriptionId);
    await pool.query(
      `INSERT INTO migration_send_ledger
        (organization_id,environment,notification_id,push_subscription_id,
         identity_fingerprint,logical_notification_id,deduplication_key,provider,
         cohort_percentage,cohort_bucket,status)
       VALUES($1,'staging',$2,$3,$4,$2,$5,'new_platform',1,$6,'assigned')
       ON CONFLICT(organization_id,logical_notification_id,identity_fingerprint) DO NOTHING`,
      [
        organizationId,
        notificationId,
        subscriptionId,
        workflowFingerprint,
        deduplicationKey(organizationId, notificationId, workflowFingerprint),
        workflowBucket,
      ],
    );
    const readiness = readinessSnapshot([
      { name: 'synthetic readiness', required: true, passed: true, detail: 'verified' },
    ]);
    const base = {
      organizationId,
      environment: 'staging' as const,
      operatorUserId: operatorId,
      stepUpEvidence: `synthetic-step-up-${randomUUID()}`,
      confirmation: 'APPLY_PRODUCTION_CUTOVER',
      reason: 'Synthetic integration workflow',
      readiness,
    };
    try {
      await service.setMode({ ...base, mode: 'shadow', percentage: 0 });
      await service.setMode({ ...base, mode: 'canary', percentage: 1 });
      await expect(service.setMode({ ...base, mode: 'canary', percentage: 5 })).rejects.toThrow(
        'PREVIOUS_COHORT_ACCEPTANCE_REQUIRED',
      );
      await pool.query(
        `INSERT INTO migration_acceptance_evidence
          (organization_id,environment,cohort_percentage,accepted,reviewed_by,metrics,
           gate_results,evidence_reference,reviewed_at)
         VALUES($1,'staging',1,true,'synthetic-reviewer','{}','{}',
                'evidence://synthetic/canary-1',now())`,
        [organizationId],
      );
      await service.setMode({ ...base, mode: 'canary', percentage: 5 });
      const rollback = await service.rollback({
        ...base,
        confirmation: 'ROLLBACK_TO_LEGACY',
        reason: 'Synthetic gate failure rollback',
      });
      expect(rollback.current).toMatchObject({
        mode: 'emergency_rollback',
        percentage: 0,
        emergencyPaused: true,
      });
      await service.setMode({
        ...base,
        stepUpEvidence: `synthetic-step-up-resume-${randomUUID()}`,
        mode: 'canary',
        percentage: 1,
        reason: 'Resume synthetic canary after guarded rollback',
      });
      const events = await pool.query<{ id: string }>(
        `SELECT id FROM migration_cutover_events WHERE organization_id=$1 ORDER BY created_at`,
        [organizationId],
      );
      expect(events.rowCount).toBe(5);
      await expect(
        pool.query(`DELETE FROM migration_cutover_events WHERE id=$1`, [events.rows[0]?.id]),
      ).rejects.toMatchObject({ code: '55000' });
      const audit = await pool.query<{ total: number }>(
        `SELECT count(*)::int total FROM audit_logs
          WHERE organization_id=$1 AND action LIKE 'migration.%'`,
        [organizationId],
      );
      expect(Number(audit.rows[0]?.total)).toBeGreaterThanOrEqual(5);
      const ledger = await pool.query<{ total: number }>(
        `SELECT count(*)::int total FROM migration_send_ledger
          WHERE organization_id=$1 AND logical_notification_id=$2`,
        [organizationId, notificationId],
      );
      expect(ledger.rows[0]?.total).toBe(1);
    } finally {
      await service.close();
    }
  });
});

function syntheticMobileRecord(organizationId: string, recordId: string) {
  return {
    record_id: recordId,
    organization_id: organizationId,
    environment: 'staging',
    platform: 'android',
    onesignal_app_id: 'synthetic-app',
    active: true,
    token: 'synthetic_mobile_token_0001',
    installation_id: 'synthetic-installation-1',
    tags: {},
    topics: [],
    segments: [],
    app_version: '2.0.0',
    locale: 'tr-TR',
    timestamp: '2026-07-18T10:00:00.000Z',
  };
}
