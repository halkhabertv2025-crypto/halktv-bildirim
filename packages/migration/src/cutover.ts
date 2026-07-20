import { createHash } from 'node:crypto';
import { Pool, type PoolClient } from 'pg';
import { defaultGateThresholds } from './gates.js';
import type { ReadinessSnapshot } from './readiness.js';
import { rolloutPercentages, routingModes, type RoutingMode } from './types.js';

export interface ModeChangeInput {
  readonly organizationId: string;
  readonly environment: 'development' | 'staging' | 'production';
  readonly operatorUserId: string;
  readonly stepUpEvidence: string;
  readonly confirmation: string;
  readonly mode: RoutingMode;
  readonly percentage: number;
  readonly reason: string;
  readonly readiness: ReadinessSnapshot;
  readonly rollbackWindowEndsAt?: string;
}

export class CutoverService {
  public readonly pool: Pool;

  public constructor(databaseUrl: string) {
    this.pool = new Pool({ connectionString: databaseUrl, max: 2 });
  }

  public close(): Promise<void> {
    return this.pool.end();
  }

  public async setMode(input: ModeChangeInput) {
    validateModeChange(input);
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [
        `${input.organizationId}:${input.environment}`,
      ]);
      await assertAuthorizedOperator(client, input);
      await client.query(
        `INSERT INTO migration_routing_configs
          (organization_id,environment,mode,canary_percentage,max_audience,
           acceptance_thresholds,changed_by_user_id)
         VALUES($1,$2,'legacy_only',0,1000,$3::jsonb,$4)
         ON CONFLICT(organization_id,environment) DO NOTHING`,
        [
          input.organizationId,
          input.environment,
          JSON.stringify(defaultGateThresholds),
          input.operatorUserId,
        ],
      );
      const current = await client.query<{
        id: string;
        mode: RoutingMode;
        canary_percentage: number;
        version: number;
      }>(
        `SELECT id,mode,canary_percentage,version
           FROM migration_routing_configs
          WHERE organization_id=$1 AND environment=$2
          FOR UPDATE`,
        [input.organizationId, input.environment],
      );
      const previous = current.rows[0];
      if (!previous) throw new Error('ROUTING_CONFIG_NOT_FOUND');
      await assertTransitionEvidence(client, input, previous.canary_percentage);
      const updated = await client.query<{
        id: string;
        mode: RoutingMode;
        canary_percentage: number;
        version: number;
      }>(
        `UPDATE migration_routing_configs
            SET mode=$3,
                canary_percentage=$4,
                emergency_paused=false,
                changed_by_user_id=$5,
                rollback_window_ends_at=COALESCE($6::timestamptz,rollback_window_ends_at),
                version=version+1,
                updated_at=now()
          WHERE organization_id=$1 AND environment=$2
          RETURNING id,mode,canary_percentage,version`,
        [
          input.organizationId,
          input.environment,
          input.mode,
          input.percentage,
          input.operatorUserId,
          input.rollbackWindowEndsAt ?? null,
        ],
      );
      const next = updated.rows[0];
      if (!next) throw new Error('ROUTING_CONFIG_UPDATE_FAILED');
      await recordChange(client, input, previous, next, 'set_mode', {});
      await client.query('COMMIT');
      return {
        previous: { mode: previous.mode, percentage: previous.canary_percentage },
        current: { mode: next.mode, percentage: next.canary_percentage, version: next.version },
        rollbackCommand: 'pnpm cutover:rollback --confirm ROLLBACK_TO_LEGACY',
      };
    } catch (error: unknown) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  public async rollback(input: Omit<ModeChangeInput, 'mode' | 'percentage'>) {
    if (input.confirmation !== 'ROLLBACK_TO_LEGACY') {
      throw new Error('ROLLBACK_CONFIRMATION_REQUIRED');
    }
    if (!input.readiness.checkedAt) throw new Error('READINESS_EVIDENCE_REQUIRED');
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [
        `${input.organizationId}:${input.environment}`,
      ]);
      await assertAuthorizedOperator(client, {
        organizationId: input.organizationId,
        operatorUserId: input.operatorUserId,
        stepUpEvidence: input.stepUpEvidence,
      });
      const current = await client.query<{
        id: string;
        mode: RoutingMode;
        canary_percentage: number;
        version: number;
      }>(
        `SELECT id,mode,canary_percentage,version
           FROM migration_routing_configs
          WHERE organization_id=$1 AND environment=$2 FOR UPDATE`,
        [input.organizationId, input.environment],
      );
      const previous = current.rows[0];
      if (!previous) throw new Error('ROUTING_CONFIG_NOT_FOUND');
      const batches = await client.query<{ id: string }>(
        `UPDATE delivery_batches db
            SET status='cancelled',completed_at=now(),updated_at=now()
          WHERE db.status IN ('pending','queued')
            AND EXISTS (
              SELECT 1
                FROM delivery_batch_recipients dbr
                JOIN migration_send_ledger ml
                  ON ml.notification_id=dbr.notification_id
                 AND ml.push_subscription_id=dbr.push_subscription_id
               WHERE dbr.delivery_batch_id=db.id
                 AND ml.organization_id=$1
                 AND ml.environment=$2
                 AND ml.provider='new_platform'
                 AND ml.status='assigned'
            )
          RETURNING db.id`,
        [input.organizationId, input.environment],
      );
      if (batches.rows.length > 0) {
        await client.query(
          `DELETE FROM outbox_events
            WHERE published_at IS NULL
              AND event_type IN ('delivery.batch.ready','delivery.batch.retry')
              AND aggregate_id=ANY($1::uuid[])`,
          [batches.rows.map((row) => row.id)],
        );
      }
      const ledger = await client.query(
        `UPDATE migration_send_ledger
            SET status='cancelled',completed_at=now()
          WHERE organization_id=$1 AND environment=$2
            AND provider='new_platform' AND status='assigned'`,
        [input.organizationId, input.environment],
      );
      const updated = await client.query<{
        id: string;
        mode: RoutingMode;
        canary_percentage: number;
        version: number;
      }>(
        `UPDATE migration_routing_configs
            SET mode='emergency_rollback',canary_percentage=0,emergency_paused=true,
                changed_by_user_id=$3,version=version+1,updated_at=now()
          WHERE organization_id=$1 AND environment=$2
          RETURNING id,mode,canary_percentage,version`,
        [input.organizationId, input.environment, input.operatorUserId],
      );
      const next = updated.rows[0];
      if (!next) throw new Error('ROLLBACK_UPDATE_FAILED');
      const affected = {
        cancelledBatches: batches.rowCount ?? 0,
        cancelledAssignments: ledger.rowCount ?? 0,
      };
      await recordChange(
        client,
        { ...input, mode: 'emergency_rollback', percentage: 0 },
        previous,
        next,
        'rollback',
        affected,
      );
      await client.query('COMMIT');
      return {
        current: { mode: next.mode, percentage: 0, emergencyPaused: true },
        affected,
        preserved: ['delivery history', 'audit history', 'subscriptions', 'provider configs'],
      };
    } catch (error: unknown) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
}

function validateModeChange(input: ModeChangeInput): void {
  if (!routingModes.includes(input.mode)) throw new Error('CUTOVER_MODE_INVALID');
  if (input.confirmation !== 'APPLY_PRODUCTION_CUTOVER') {
    throw new Error('PRODUCTION_CUTOVER_CONFIRMATION_REQUIRED');
  }
  if (!input.readiness.healthy) throw new Error('CUTOVER_READINESS_UNHEALTHY');
  if (input.reason.trim().length < 8) throw new Error('CUTOVER_REASON_REQUIRED');
  if (input.stepUpEvidence.length < 20) throw new Error('STEP_UP_EVIDENCE_INVALID');
  const validPercentage =
    (input.mode === 'canary' &&
      rolloutPercentages.includes(input.percentage as (typeof rolloutPercentages)[number]) &&
      input.percentage < 100) ||
    (input.mode === 'new_platform_only' && input.percentage === 100) ||
    (['legacy_only', 'shadow', 'emergency_rollback'].includes(input.mode) &&
      input.percentage === 0);
  if (!validPercentage) throw new Error('CUTOVER_PERCENTAGE_INVALID_FOR_MODE');
}

async function assertAuthorizedOperator(
  client: PoolClient,
  input: Pick<ModeChangeInput, 'organizationId' | 'operatorUserId' | 'stepUpEvidence'>,
) {
  const result = await client.query(
    `SELECT 1
       FROM users u
       JOIN user_roles ur ON ur.user_id=u.id
       JOIN role_permissions rp ON rp.role_id=ur.role_id
       JOIN permissions p ON p.id=rp.permission_id
      WHERE u.id=$1 AND u.organization_id=$2 AND u.status='active' AND u.deleted_at IS NULL
        AND p.code='operations.manage'
        AND EXISTS (
          SELECT 1 FROM user_mfa_methods m
           WHERE m.user_id=u.id AND m.verified_at IS NOT NULL AND m.revoked_at IS NULL
        )
        AND EXISTS (
          SELECT 1 FROM sessions s
           WHERE s.user_id=u.id AND s.revoked_at IS NULL AND s.expires_at>now()
             AND s.mfa_authenticated_at > now()-interval '10 minutes'
        )`,
    [input.operatorUserId, input.organizationId],
  );
  if (result.rowCount !== 1) throw new Error('CUTOVER_OPERATOR_AUTHORIZATION_FAILED');
  if (input.stepUpEvidence.length < 20) throw new Error('STEP_UP_EVIDENCE_INVALID');
}

async function assertTransitionEvidence(
  client: PoolClient,
  input: ModeChangeInput,
  previousPercentage: number,
) {
  if (input.mode === 'canary' && input.percentage > 1) {
    const result = await client.query(
      `SELECT 1 FROM migration_acceptance_evidence
        WHERE organization_id=$1 AND environment=$2 AND cohort_percentage=$3
          AND accepted=true
        ORDER BY reviewed_at DESC LIMIT 1`,
      [input.organizationId, input.environment, previousPercentage],
    );
    if (result.rowCount !== 1) throw new Error('PREVIOUS_COHORT_ACCEPTANCE_REQUIRED');
  }
  if (input.mode === 'new_platform_only') {
    const result = await client.query(
      `SELECT 1
         FROM migration_acceptance_evidence
        WHERE organization_id=$1 AND environment=$2 AND cohort_percentage=100
          AND accepted=true
          AND NOT EXISTS (
            SELECT 1 FROM migration_records
             WHERE organization_id=$1 AND environment=$2
               AND classification IN ('invalid','requires_manual_review')
               AND reconciled_at IS NULL
          )
          AND NOT EXISTS (
            SELECT 1 FROM security_events
             WHERE organization_id=$1 AND severity IN ('high','critical')
               AND acknowledged_at IS NULL
          )
        ORDER BY reviewed_at DESC LIMIT 1`,
      [input.organizationId, input.environment],
    );
    if (result.rowCount !== 1) throw new Error('FINAL_CUTOVER_ACCEPTANCE_REQUIRED');
    if (!input.rollbackWindowEndsAt || Date.parse(input.rollbackWindowEndsAt) <= Date.now()) {
      throw new Error('ROLLBACK_WINDOW_REQUIRED');
    }
  }
}

async function recordChange(
  client: PoolClient,
  input: ModeChangeInput,
  previous: {
    readonly id: string;
    readonly mode: RoutingMode;
    readonly canary_percentage: number;
  },
  next: {
    readonly id: string;
    readonly mode: RoutingMode;
    readonly canary_percentage: number;
  },
  action: string,
  affected: Readonly<Record<string, number>>,
) {
  const evidenceHash = createHash('sha256').update(input.stepUpEvidence).digest('hex');
  await client.query(
    `INSERT INTO migration_cutover_events
      (routing_config_id,organization_id,environment,actor_user_id,action,previous_mode,
       next_mode,previous_percentage,next_percentage,reason,step_up_evidence_hash,
       readiness_snapshot,affected_counts)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13::jsonb)`,
    [
      next.id,
      input.organizationId,
      input.environment,
      input.operatorUserId,
      action,
      previous.mode,
      next.mode,
      previous.canary_percentage,
      next.canary_percentage,
      input.reason,
      evidenceHash,
      JSON.stringify(input.readiness),
      JSON.stringify(affected),
    ],
  );
  await client.query(
    `INSERT INTO audit_logs
      (organization_id,actor_user_id,actor_type,action,resource_type,resource_id,
       before_state,after_state,metadata)
     VALUES($1,$2,'user',$3,'migration_routing_config',$4,$5::jsonb,$6::jsonb,$7::jsonb)`,
    [
      input.organizationId,
      input.operatorUserId,
      `migration.${action}`,
      next.id,
      JSON.stringify({ mode: previous.mode, percentage: previous.canary_percentage }),
      JSON.stringify({ mode: next.mode, percentage: next.canary_percentage }),
      JSON.stringify({ environment: input.environment, reason: input.reason, affected }),
    ],
  );
}
