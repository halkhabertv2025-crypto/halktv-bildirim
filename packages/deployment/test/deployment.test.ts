import { describe, expect, it } from 'vitest';
import { createBackupPlan } from '../src/backup.js';
import { validateDeploymentEnvironment } from '../src/config.js';
import { runFailureChecks } from '../src/failure-checks.js';
import { createRestorePlan } from '../src/restore.js';
import { runStagingSmoke } from '../src/smoke.js';

function validEnvironment(): NodeJS.ProcessEnv {
  return {
    DEPLOYMENT_ENVIRONMENT: 'staging',
    NODE_ENV: 'staging',
    PUSH_PROVIDER_MODE: 'real',
    DATABASE_URL: 'postgresql://database.local/pulse',
    REDIS_URL: 'redis://redis.local',
    ADMIN_PUBLIC_URL: 'https://admin.staging.test',
    API_PUBLIC_URL: 'https://api.staging.test',
    NEXT_PUBLIC_API_BASE_URL: 'https://api.staging.test/api/v1',
    ALLOWED_ADMIN_ORIGINS: 'https://admin.staging.test',
    WEB_PUSH_ALLOWED_ORIGINS: 'https://admin.staging.test',
    WEB_PUSH_SERVICE_WORKER_PATH: '/push-service-worker.js',
    JWT_PRIVATE_KEY_PATH: '/run/secrets/jwt_private_key',
    JWT_PUBLIC_KEY_PATH: '/run/secrets/jwt_public_key',
    PASSWORD_PEPPER: 'protected-value-from-mounted-file',
    REFRESH_TOKEN_HMAC_SECRET: 'protected-value-from-mounted-file',
    MFA_ENCRYPTION_KEY: 'protected-value-from-mounted-file',
    MFA_RECOVERY_HMAC_SECRET: 'protected-value-from-mounted-file',
    API_KEY_HMAC_SECRET: 'protected-value-from-mounted-file',
    SUBSCRIPTION_ENCRYPTION_KEY: 'protected-value-from-mounted-file',
    NOTIFICATION_EVENT_HMAC_SECRET: 'protected-value-from-mounted-file',
    FIREBASE_CREDENTIALS_REFERENCE: '/run/secrets/firebase_credentials',
    VAPID_PUBLIC_KEY: 'public-key-is-not-secret',
    VAPID_PRIVATE_KEY_REFERENCE: '/run/secrets/vapid_private_key',
    AUTH_SECURE_COOKIE: 'true',
  };
}

describe('deployment configuration', () => {
  it('accepts a consistent staging configuration without echoing values', () => {
    expect(validateDeploymentEnvironment(validEnvironment()).errors).toEqual([]);
  });

  it('rejects placeholders and production mock providers', () => {
    const environment: NodeJS.ProcessEnv = {
      ...validEnvironment(),
      DEPLOYMENT_ENVIRONMENT: 'production',
      NODE_ENV: 'production',
      PUSH_PROVIDER_MODE: 'mock',
      PASSWORD_PEPPER: '<REPLACE_WITH_SECRET>',
    };
    const result = validateDeploymentEnvironment(environment);
    expect(result.errors).toContain('Production must use PUSH_PROVIDER_MODE=real.');
    expect(result.errors).toContain('PASSWORD_PEPPER contains a placeholder value.');
    expect(JSON.stringify(result)).not.toContain(environment.DATABASE_URL);
  });
});

describe('backup and restore guards', () => {
  it('creates timestamped backup plans without a password argument', () => {
    const plan = createBackupPlan(
      {
        PGHOST: 'postgres',
        PGDATABASE: 'pulse',
        PGUSER: 'pulse',
        PGPASSFILE: '/run/secrets/pgpass',
        BACKUP_DIRECTORY: './backups',
      },
      new Date('2026-07-17T12:34:56Z'),
    );
    expect(plan.backupPath).toContain('pulse-20260717T123456Z.dump');
    expect(plan.args.join(' ')).not.toMatch(/password|pgpass/iu);
  });

  it('restricts restore targets to disposable verification databases', () => {
    expect(() =>
      createRestorePlan({
        RESTORE_BACKUP_PATH: './backup.dump',
        PGHOST: 'postgres',
        PGDATABASE: 'pulse_production',
        PGUSER: 'pulse',
        PGPASSFILE: '/run/secrets/pgpass',
      }),
    ).toThrow('*_restore_verify');
  });
});

describe('destructive staging command guards', () => {
  it('refuses smoke tests outside staging', async () => {
    await expect(
      runStagingSmoke({ DEPLOYMENT_ENVIRONMENT: 'production', NODE_ENV: 'production' }),
    ).rejects.toThrow('restricted to staging');
  });

  it('returns a failure-test plan unless explicitly confirmed', async () => {
    const result = await runFailureChecks({ DEPLOYMENT_ENVIRONMENT: 'staging' });
    expect(result.status).toBe('plan_only');
    expect(result.checks).toContain('api_restart');
    expect(result.checks).toContain('graceful_shutdown');
  });
});
