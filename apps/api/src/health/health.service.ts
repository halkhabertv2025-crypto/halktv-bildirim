import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import { NOTIFICATION_QUEUES } from '@pulse/shared';
import { createClient, type RedisClientType } from 'redis';
import { APP_CONFIG, type AuthConfig } from '../auth/auth.types.js';
import { DatabaseService } from '../auth/database.service.js';
import { apiMetricSnapshot } from './runtime-metrics.js';

export interface DependencyCheck {
  readonly status: 'ok' | 'error';
  readonly code?: string;
}

export interface ReadinessReport {
  readonly status: 'ready' | 'not_ready';
  readonly service: 'api';
  readonly checks: {
    readonly database: DependencyCheck;
    readonly migrations: DependencyCheck;
    readonly redis: DependencyCheck;
    readonly providerConfiguration: DependencyCheck;
  };
}

export interface HealthProbe {
  ready(): Promise<ReadinessReport>;
  metrics(): Promise<Readonly<Record<string, unknown>>>;
}

interface ProviderConfigurationRow {
  readonly provider: 'fcm' | 'web_push';
  readonly project_identifier: string | null;
  readonly public_key: string | null;
  readonly secret_reference: string | null;
  readonly config: Readonly<Record<string, unknown>>;
}

export function providerEnvironmentFor(
  nodeEnvironment: AuthConfig['NODE_ENV'],
): 'development' | 'staging' | 'production' {
  if (nodeEnvironment === 'production') return 'production';
  if (nodeEnvironment === 'staging') return 'staging';
  return 'development';
}

export function providerConfigurationIsValid(
  providerMode: AuthConfig['PUSH_PROVIDER_MODE'],
  rows: readonly ProviderConfigurationRow[],
): boolean {
  if (providerMode === 'mock') return true;
  if (rows.length === 0) return false;
  return rows.every((row) =>
    row.provider === 'fcm'
      ? Boolean(row.project_identifier && row.secret_reference)
      : Boolean(
          row.public_key &&
          row.secret_reference &&
          typeof row.config.subject === 'string' &&
          row.config.subject.length > 0,
        ),
  );
}

@Injectable()
export class HealthService implements HealthProbe, OnModuleDestroy {
  private readonly redis: RedisClientType;

  public constructor(
    @Inject(APP_CONFIG) private readonly config: AuthConfig,
    private readonly database: DatabaseService,
  ) {
    this.redis = createClient({ url: config.REDIS_URL });
    this.redis.on('error', () => undefined);
  }

  private async checkRedis(): Promise<DependencyCheck> {
    try {
      if (!this.redis.isOpen) await this.redis.connect();
      return (await this.redis.ping()) === 'PONG'
        ? { status: 'ok' }
        : { status: 'error', code: 'REDIS_PING_FAILED' };
    } catch {
      return { status: 'error', code: 'REDIS_UNAVAILABLE' };
    }
  }

  private async databaseChecks(): Promise<{
    readonly database: DependencyCheck;
    readonly migrations: DependencyCheck;
    readonly providerConfiguration: DependencyCheck;
  }> {
    try {
      await this.database.query('SELECT 1');
      const migration = await this.database.query<{ pending: number; applied: number }>(
        `SELECT
           count(*) FILTER (WHERE finished_at IS NULL AND rolled_back_at IS NULL)::int AS pending,
           count(*) FILTER (WHERE finished_at IS NOT NULL)::int AS applied
         FROM _prisma_migrations`,
      );
      const state = migration.rows[0];
      const migrations: DependencyCheck =
        state?.pending === 0 && state.applied > 0
          ? { status: 'ok' }
          : { status: 'error', code: 'MIGRATIONS_INCOMPLETE' };

      const providerResult =
        this.config.PUSH_PROVIDER_MODE === 'real'
          ? await this.database.query<ProviderConfigurationRow>(
              `SELECT provider,project_identifier,public_key,secret_reference,config
                 FROM provider_configs
                WHERE enabled AND deleted_at IS NULL
                  AND environment=$1::device_environment`,
              [providerEnvironmentFor(this.config.NODE_ENV)],
            )
          : { rows: [] };
      const providerConfiguration: DependencyCheck = providerConfigurationIsValid(
        this.config.PUSH_PROVIDER_MODE,
        providerResult.rows,
      )
        ? { status: 'ok' }
        : { status: 'error', code: 'PROVIDER_CONFIGURATION_INVALID' };
      return { database: { status: 'ok' }, migrations, providerConfiguration };
    } catch {
      return {
        database: { status: 'error', code: 'DATABASE_UNAVAILABLE' },
        migrations: { status: 'error', code: 'MIGRATION_STATUS_UNAVAILABLE' },
        providerConfiguration: { status: 'error', code: 'PROVIDER_STATUS_UNAVAILABLE' },
      };
    }
  }

  public async ready(): Promise<ReadinessReport> {
    const [database, redis] = await Promise.all([this.databaseChecks(), this.checkRedis()]);
    const checks = { ...database, redis };
    const status = Object.values(checks).every((check) => check.status === 'ok')
      ? 'ready'
      : 'not_ready';
    return { status, service: 'api', checks };
  }

  public async metrics(): Promise<Readonly<Record<string, unknown>>> {
    const [readiness, operational] = await Promise.all([
      this.ready(),
      this.database
        .query<{
          outbox_backlog: number;
          unresolved_dead_letters: number;
          scheduled_lag_seconds: number;
          authentication_failures: number;
          provider_average_latency_ms: number;
          provider_normalized_failures: number;
        }>(
          `SELECT
             (SELECT count(*)::int FROM outbox_events WHERE published_at IS NULL) AS outbox_backlog,
             (SELECT count(*)::int FROM dead_letter_items WHERE resolved_at IS NULL) AS unresolved_dead_letters,
             (SELECT COALESCE(EXTRACT(EPOCH FROM now()-min(scheduled_at)),0)::int
                FROM notifications WHERE status='scheduled' AND scheduled_at<=now()) AS scheduled_lag_seconds,
             (SELECT count(*)::int FROM security_events
               WHERE event_type IN ('login_failed','api_key_rejected')
                 AND occurred_at >= now()-interval '5 minutes') AS authentication_failures,
             (SELECT COALESCE(avg(latency_ms),0)::int FROM delivery_attempts
               WHERE attempted_at >= now()-interval '5 minutes') AS provider_average_latency_ms,
             (SELECT count(*)::int FROM delivery_attempts
               WHERE attempted_at >= now()-interval '5 minutes'
                 AND status IN ('failed','invalid_token','throttled','unknown'))
               AS provider_normalized_failures`,
        )
        .catch(() => ({ rows: [] })),
    ]);
    return {
      service: 'api',
      environment: this.config.NODE_ENV,
      api: apiMetricSnapshot(),
      readiness,
      queues: NOTIFICATION_QUEUES,
      operational: operational.rows[0] ?? {
        outbox_backlog: null,
        unresolved_dead_letters: null,
        scheduled_lag_seconds: null,
        authentication_failures: null,
        provider_average_latency_ms: null,
        provider_normalized_failures: null,
      },
    };
  }

  public async onModuleDestroy(): Promise<void> {
    if (!this.redis.isOpen) return;
    try {
      await this.redis.quit();
    } catch {
      // A readiness probe may have failed while the client was closing.
      this.redis.destroy();
    }
  }
}
