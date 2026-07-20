import { basename } from 'node:path';
import { Pool, type PoolClient } from 'pg';
import { buildInventory, type CompatibilityExpectation } from './inventory.js';
import type { ParsedExport } from './parser.js';
import { sha256 } from './security.js';
import type { ClassifiedLegacyRecord, MigrationEnvironment } from './types.js';

export interface ImportOptions {
  readonly inputPath: string;
  readonly chunkSize?: number;
  readonly productionConfirmation?: string;
  readonly expectation?: CompatibilityExpectation;
}

export interface ImportSummary {
  readonly id: string;
  readonly status: string;
  readonly processed_count: number;
  readonly imported_count: number;
  readonly quarantined_count: number;
  readonly duplicate_count: number;
  readonly checkpoint_record_id: string | null;
  readonly source_checksum: string;
  readonly summary: unknown;
}

export interface CoverageSummary {
  readonly total_legacy_records: number;
  readonly reconciled_records: number;
  readonly mobile_reregistration_required: number;
  readonly web_resubscription_required: number;
  readonly invalid_or_duplicate: number;
  readonly active_new_subscriptions: number;
  readonly unresolved_errors: number;
}

interface RollbackPlanRow {
  readonly mode: string;
  readonly canary_percentage: number;
  readonly emergency_paused: boolean;
  readonly pending_new: number;
  readonly legacy_assignments: number;
}

export class MigrationStore {
  public readonly pool: Pool;

  public constructor(databaseUrl = requiredEnvironment('DATABASE_URL')) {
    this.pool = new Pool({ connectionString: databaseUrl, max: 4 });
  }

  public close(): Promise<void> {
    return this.pool.end();
  }

  public async importExport(parsed: ParsedExport, options: ImportOptions): Promise<ImportSummary> {
    const inventory = buildInventory(
      parsed.records,
      parsed.checksum,
      parsed.format,
      options.expectation,
    );
    const valid = parsed.records.flatMap((item) => (item.record ? [item.record] : []));
    const organizations = new Set(valid.map((record) => record.organizationId));
    const environments = new Set(valid.map((record) => record.environment));
    if (organizations.size !== 1) throw new Error('IMPORT_REQUIRES_ONE_ORGANIZATION');
    if (environments.size !== 1) throw new Error('IMPORT_REQUIRES_ONE_ENVIRONMENT');
    const organizationId = [...organizations][0];
    const environment = [...environments][0];
    if (!organizationId || !environment) throw new Error('IMPORT_SCOPE_MISSING');
    if (
      environment === 'production' &&
      options.productionConfirmation !== 'IMPORT_SANITIZED_EXPORT'
    ) {
      throw new Error('PRODUCTION_IMPORT_CONFIRMATION_REQUIRED');
    }
    const chunkSize = options.chunkSize ?? 500;
    if (!Number.isInteger(chunkSize) || chunkSize < 1 || chunkSize > 10_000) {
      throw new Error('IMPORT_CHUNK_SIZE_INVALID');
    }
    const importRow = await this.pool.query<{
      id: string;
      status: string;
      checkpoint_record_id: string | null;
    }>(
      `INSERT INTO migration_imports
        (organization_id,environment,source_checksum,source_format,source_label,status,
         dry_run,strict_mode,chunk_size,started_at)
       VALUES($1,$2,$3,$4,$5,'running',false,true,$6,now())
       ON CONFLICT(organization_id,environment,source_checksum,dry_run)
       DO UPDATE SET
         status=CASE
           WHEN migration_imports.status='completed' THEN migration_imports.status
           ELSE 'running'::migration_import_status
         END,
         chunk_size=EXCLUDED.chunk_size,
         updated_at=now()
       RETURNING id,status,checkpoint_record_id`,
      [
        organizationId,
        environment,
        parsed.checksum,
        parsed.format,
        basename(options.inputPath),
        chunkSize,
      ],
    );
    const state = importRow.rows[0];
    if (!state) throw new Error('IMPORT_STATE_CREATE_FAILED');
    if (state.status === 'completed') return await this.importSummary(state.id);

    const classifiedById = new Map(
      inventory.classified.map((item) => [item.record.recordId, item] as const),
    );
    const ordered = [...parsed.records].sort((left, right) =>
      left.sourceRecordId.localeCompare(right.sourceRecordId),
    );
    const checkpoint = state.checkpoint_record_id;
    const remaining = checkpoint
      ? ordered.filter((item) => item.sourceRecordId.localeCompare(checkpoint) > 0)
      : ordered;
    try {
      for (let offset = 0; offset < remaining.length; offset += chunkSize) {
        const chunk = remaining.slice(offset, offset + chunkSize);
        await this.transaction(async (client) => {
          for (const item of chunk) {
            const classified = classifiedById.get(item.sourceRecordId);
            if (!item.record || !classified) {
              await client.query(
                `INSERT INTO migration_quarantine
                  (import_id,source_record_id,identity_fingerprint,error_codes,sanitized_excerpt)
                 VALUES($1,$2,NULL,$3,$4::jsonb)
                 ON CONFLICT(import_id,source_record_id) DO NOTHING`,
                [state.id, item.sourceRecordId, item.errors, JSON.stringify(item.sanitizedExcerpt)],
              );
            } else {
              await this.persistRecord(client, state.id, classified);
            }
          }
          const last = chunk.at(-1);
          if (last) {
            await client.query(
              `UPDATE migration_imports
                  SET checkpoint_record_id=$2,
                      processed_count=(
                        SELECT count(*)::int FROM migration_records WHERE import_id=$1
                      ) + (
                        SELECT count(*)::int FROM migration_quarantine WHERE import_id=$1
                      ),
                      imported_count=(
                        SELECT count(*)::int FROM migration_records
                         WHERE import_id=$1 AND classification <> 'duplicate'
                      ),
                      quarantined_count=(
                        SELECT count(*)::int FROM migration_quarantine WHERE import_id=$1
                      ),
                      duplicate_count=(
                        SELECT count(*)::int FROM migration_records
                         WHERE import_id=$1 AND classification='duplicate'
                      ),
                      updated_at=now()
                WHERE id=$1`,
              [state.id, last.sourceRecordId],
            );
          }
        });
      }
      await this.pool.query(
        `UPDATE migration_imports
            SET status='completed',completed_at=now(),summary=$2::jsonb,updated_at=now()
          WHERE id=$1`,
        [state.id, JSON.stringify(inventory.report)],
      );
      await this.pool.query(
        `INSERT INTO audit_logs
          (organization_id,actor_type,action,resource_type,resource_id,metadata)
         VALUES($1,'system','migration.import.completed','migration_import',$2,$3::jsonb)`,
        [
          organizationId,
          state.id,
          JSON.stringify({
            sourceChecksum: parsed.checksum,
            environment,
            totalRecords: parsed.records.length,
          }),
        ],
      );
      return await this.importSummary(state.id);
    } catch (error: unknown) {
      await this.pool.query(
        `UPDATE migration_imports
            SET status='failed',completed_at=now(),summary=$2::jsonb,updated_at=now()
          WHERE id=$1`,
        [state.id, JSON.stringify({ error: errorCode(error) })],
      );
      throw error;
    }
  }

  public async reconcile(organizationId: string, environment: MigrationEnvironment) {
    const result = await this.pool.query(
      `UPDATE migration_records mr
          SET device_id=match.device_id,
              push_subscription_id=match.subscription_id,
              reconciled_at=CASE WHEN match.subscription_id IS NOT NULL THEN now() ELSE NULL END,
              updated_at=now()
         FROM LATERAL (
           SELECT d.id device_id,ps.id subscription_id
             FROM devices d
             LEFT JOIN push_subscriptions ps
               ON ps.device_id=d.id AND ps.status='active' AND ps.deleted_at IS NULL
            WHERE d.organization_id=mr.organization_id
              AND d.environment=mr.environment
              AND d.deleted_at IS NULL
              AND encode(digest(mr.organization_id::text || ':' || d.installation_id,'sha256'),'hex')
                  = mr.identity_fingerprint
            ORDER BY ps.updated_at DESC NULLS LAST
            LIMIT 1
         ) match
        WHERE mr.organization_id=$1
          AND mr.environment=$2
          AND mr.classification='directly_reconcilable'`,
      [organizationId, environment],
    );
    return { reconciled: result.rowCount ?? 0 };
  }

  public async coverage(
    organizationId: string,
    environment: MigrationEnvironment,
  ): Promise<CoverageSummary> {
    const result = await this.pool.query<CoverageSummary>(
      `SELECT
         (SELECT count(*)::int FROM migration_records
           WHERE organization_id=$1 AND environment=$2) AS total_legacy_records,
         (SELECT count(*)::int FROM migration_records
           WHERE organization_id=$1 AND environment=$2 AND reconciled_at IS NOT NULL) AS reconciled_records,
         (SELECT count(*)::int FROM migration_records
           WHERE organization_id=$1 AND environment=$2
             AND classification='requires_application_reregistration') AS mobile_reregistration_required,
         (SELECT count(*)::int FROM migration_records
           WHERE organization_id=$1 AND environment=$2
             AND classification='requires_browser_resubscription') AS web_resubscription_required,
         (SELECT count(*)::int FROM migration_records
           WHERE organization_id=$1 AND environment=$2
             AND classification IN ('invalid','duplicate')) AS invalid_or_duplicate,
         (SELECT count(*)::int FROM push_subscriptions
           WHERE organization_id=$1 AND status='active' AND deleted_at IS NULL) AS active_new_subscriptions,
         (SELECT count(*)::int FROM migration_quarantine q
           JOIN migration_imports i ON i.id=q.import_id
          WHERE i.organization_id=$1 AND i.environment=$2) AS unresolved_errors`,
      [organizationId, environment],
    );
    const row = result.rows[0];
    if (!row) throw new Error('MIGRATION_COVERAGE_QUERY_FAILED');
    return row;
  }

  public async rollbackPlan(organizationId: string, environment: MigrationEnvironment) {
    const result = await this.pool.query<RollbackPlanRow>(
      `SELECT
        rc.mode,rc.canary_percentage,rc.emergency_paused,
        count(*) FILTER (WHERE ml.provider='new_platform' AND ml.status='assigned')::int pending_new,
        count(*) FILTER (WHERE ml.provider='legacy_onesignal')::int legacy_assignments
       FROM migration_routing_configs rc
       LEFT JOIN migration_send_ledger ml
         ON ml.organization_id=rc.organization_id AND ml.environment=rc.environment
      WHERE rc.organization_id=$1 AND rc.environment=$2
      GROUP BY rc.id`,
      [organizationId, environment],
    );
    return {
      current: result.rows[0] ?? null,
      command: 'pnpm cutover:rollback --confirm ROLLBACK_TO_LEGACY',
      preserves: ['delivery history', 'audit history', 'subscriptions', 'provider configuration'],
    };
  }

  private async persistRecord(
    client: PoolClient,
    importId: string,
    classified: ClassifiedLegacyRecord,
  ) {
    const record = classified.record;
    const match = await this.findMatch(client, classified);
    await client.query(
      `INSERT INTO migration_records
        (import_id,organization_id,environment,source_record_id,identity_fingerprint,
         platform,classification,reason_codes,device_id,push_subscription_id,
         external_user_fingerprint,app_version,locale,record_timestamp,sanitized_metadata,
         reconciled_at)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::jsonb,
              CASE WHEN $10::uuid IS NULL THEN NULL ELSE now() END)
       ON CONFLICT(import_id,source_record_id) DO UPDATE SET
         classification=EXCLUDED.classification,
         reason_codes=EXCLUDED.reason_codes,
         device_id=EXCLUDED.device_id,
         push_subscription_id=EXCLUDED.push_subscription_id,
         reconciled_at=EXCLUDED.reconciled_at,
         updated_at=now()`,
      [
        importId,
        record.organizationId,
        record.environment,
        record.recordId,
        classified.identityFingerprint,
        record.platform,
        classified.classification,
        classified.reasonCodes,
        match.deviceId,
        match.subscriptionId,
        classified.externalUserFingerprint ?? null,
        record.appVersion ?? null,
        record.locale ?? null,
        record.timestamp ?? null,
        JSON.stringify({
          active: record.active,
          oneSignalAppId: record.oneSignalAppId,
          topics: record.topics,
          segments: record.segments,
          tagKeys: Object.keys(record.tags),
          browserOrigin: record.browserOrigin,
          serviceWorkerPath: record.serviceWorkerPath,
          serviceWorkerScope: record.serviceWorkerScope,
          permissionPrompt: record.permissionPrompt,
          mobileSdk: record.mobileSdk,
          sdkVersion: record.sdkVersion,
          testRecipient: record.testRecipient,
        }),
      ],
    );
  }

  private async findMatch(client: PoolClient, classified: ClassifiedLegacyRecord) {
    const record = classified.record;
    if (record.installationId) {
      const result = await client.query<{ device_id: string; subscription_id: string | null }>(
        `SELECT d.id device_id,ps.id subscription_id
           FROM devices d
           LEFT JOIN push_subscriptions ps
             ON ps.device_id=d.id AND ps.status='active' AND ps.deleted_at IS NULL
          WHERE d.organization_id=$1 AND d.environment=$2
            AND d.installation_id=$3 AND d.deleted_at IS NULL
          ORDER BY ps.updated_at DESC NULLS LAST LIMIT 1`,
        [record.organizationId, record.environment, record.installationId],
      );
      const row = result.rows[0];
      if (row) return { deviceId: row.device_id, subscriptionId: row.subscription_id };
    }
    const sensitive = record.endpoint ?? record.token;
    if (sensitive) {
      const fingerprint = sha256(sensitive.trim());
      const result = await client.query<{ device_id: string; subscription_id: string }>(
        `SELECT ps.device_id,ps.id subscription_id
           FROM push_subscriptions ps
           JOIN devices d ON d.id=ps.device_id
          WHERE ps.organization_id=$1 AND d.environment=$2
            AND ps.deleted_at IS NULL
            AND (ps.token_fingerprint=$3 OR ps.endpoint_fingerprint=$3)
          LIMIT 1`,
        [record.organizationId, record.environment, fingerprint],
      );
      const row = result.rows[0];
      if (row) return { deviceId: row.device_id, subscriptionId: row.subscription_id };
    }
    return { deviceId: null, subscriptionId: null };
  }

  private async importSummary(id: string): Promise<ImportSummary> {
    const result = await this.pool.query<ImportSummary>(
      `SELECT id,status,processed_count,imported_count,quarantined_count,duplicate_count,
              checkpoint_record_id,source_checksum,summary
         FROM migration_imports WHERE id=$1`,
      [id],
    );
    const row = result.rows[0];
    if (!row) throw new Error('IMPORT_SUMMARY_NOT_FOUND');
    return row;
  }

  private async transaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (error: unknown) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
}

function requiredEnvironment(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name}_REQUIRED`);
  return value;
}

function errorCode(error: unknown): string {
  return error instanceof Error ? error.message.slice(0, 160) : 'UNKNOWN_IMPORT_ERROR';
}
