import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { config as loadEnv } from 'dotenv';
import { Client, type QueryResult } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const testDirectory = dirname(fileURLToPath(import.meta.url));
const workspaceDirectory = resolve(testDirectory, '../../..');
loadEnv({ path: resolve(workspaceDirectory, '.env'), quiet: true });

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  throw new Error('DATABASE_URL is required for database integration tests.');
}

const database = new Client({ connectionString });

function firstId(result: QueryResult<{ id: string }>): string {
  const row = result.rows[0];
  if (!row) {
    throw new Error('Expected an inserted row.');
  }
  return row.id;
}

function postgresCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return undefined;
  }
  const { code } = error as { readonly code?: unknown };
  return typeof code === 'string' ? code : undefined;
}

async function expectPostgresError(operation: Promise<unknown>, code: string): Promise<void> {
  let caught: unknown;
  try {
    await operation;
  } catch (error: unknown) {
    caught = error;
  }
  expect(postgresCode(caught)).toBe(code);
}

function fingerprint(value = randomUUID()): string {
  return createHash('sha256').update(value).digest('hex');
}

async function createOrganization(slug = `audience-org-${randomUUID()}`): Promise<string> {
  return firstId(
    await database.query<{ id: string }>(
      'INSERT INTO organizations (name, slug) VALUES ($1, $2) RETURNING id',
      [`Audience organization ${slug}`, slug],
    ),
  );
}

async function createUser(organizationId: string): Promise<string> {
  return firstId(
    await database.query<{ id: string }>(
      `INSERT INTO users (organization_id, email, display_name)
       VALUES ($1, $2, 'Audience test user') RETURNING id`,
      [organizationId, `audience-${randomUUID()}@example.test`],
    ),
  );
}

async function createProviderConfig(
  organizationId: string,
  provider: 'fcm' | 'web_push' = 'fcm',
  environment: 'production' | 'staging' | 'development' = 'development',
): Promise<string> {
  return firstId(
    await database.query<{ id: string }>(
      `INSERT INTO provider_configs
        (organization_id, provider, name, environment, project_identifier, public_key,
         secret_reference, config)
       VALUES ($1, $2, $3, $4, $5, $6, '<REPLACE_IN_SECRET_MANAGER>', '{}'::jsonb)
       RETURNING id`,
      [
        organizationId,
        provider,
        `${provider} test provider`,
        environment,
        provider === 'fcm' ? 'test-project' : null,
        provider === 'web_push' ? 'test-vapid-public-key' : null,
      ],
    ),
  );
}

async function createDevice(
  organizationId: string,
  installationId = `installation-${randomUUID()}`,
  platform: 'web' | 'android' | 'ios' = 'android',
): Promise<string> {
  return firstId(
    await database.query<{ id: string }>(
      `INSERT INTO devices (organization_id, platform, environment, installation_id)
       VALUES ($1, $2, 'development', $3) RETURNING id`,
      [organizationId, platform, installationId],
    ),
  );
}

async function createMobileSubscription(
  organizationId: string,
  deviceId: string,
  providerConfigId: string,
  tokenFingerprint = fingerprint(),
): Promise<string> {
  return firstId(
    await database.query<{ id: string }>(
      `INSERT INTO push_subscriptions
        (organization_id, device_id, provider_config_id, platform,
         token_fingerprint, token_ciphertext)
       VALUES ($1, $2, $3, 'android', $4, $5) RETURNING id`,
      [
        organizationId,
        deviceId,
        providerConfigId,
        tokenFingerprint,
        Buffer.from('encrypted-development-token-placeholder'),
      ],
    ),
  );
}

async function createWebSubscription(
  organizationId: string,
  deviceId: string,
  providerConfigId: string,
  endpointFingerprint = fingerprint(),
): Promise<string> {
  return firstId(
    await database.query<{ id: string }>(
      `INSERT INTO push_subscriptions
        (organization_id, device_id, provider_config_id, platform, endpoint,
         endpoint_fingerprint, p256dh_key, auth_key)
       VALUES ($1, $2, $3, 'web', $4, $5, 'test-p256dh-placeholder',
         'test-auth-placeholder') RETURNING id`,
      [
        organizationId,
        deviceId,
        providerConfigId,
        `https://push.example.test/${randomUUID()}`,
        endpointFingerprint,
      ],
    ),
  );
}

async function createTopic(
  organizationId: string,
  slug = `topic-${randomUUID()}`,
): Promise<string> {
  return firstId(
    await database.query<{ id: string }>(
      'INSERT INTO topics (organization_id, name, slug) VALUES ($1, $2, $3) RETURNING id',
      [organizationId, `Topic ${slug}`, slug],
    ),
  );
}

async function createSegment(
  organizationId: string,
  createdByUserId: string,
  slug = `segment-${randomUUID()}`,
): Promise<string> {
  return firstId(
    await database.query<{ id: string }>(
      `INSERT INTO segments
        (organization_id, name, slug, rule_tree, created_by_user_id)
       VALUES ($1, $2, $3, '{"version":1,"operator":"and","rules":[]}'::jsonb, $4)
       RETURNING id`,
      [organizationId, `Segment ${slug}`, slug, createdByUserId],
    ),
  );
}

function runSeed(): void {
  const options = {
    cwd: workspaceDirectory,
    env: { ...process.env, DATABASE_URL: connectionString, NODE_ENV: 'test' },
    stdio: 'pipe' as const,
  };

  if (process.platform === 'win32') {
    execFileSync(
      process.env.ComSpec ?? 'cmd.exe',
      ['/d', '/s', '/c', 'pnpm --filter @pulse/database exec prisma db seed'],
      options,
    );
  } else {
    execFileSync('pnpm', ['--filter', '@pulse/database', 'exec', 'prisma', 'db', 'seed'], options);
  }
}

beforeAll(async () => {
  await database.connect();
});

beforeEach(async () => {
  await database.query('BEGIN');
});

afterEach(async () => {
  await database.query('ROLLBACK');
});

afterAll(async () => {
  await database.end();
});

describe('Database Phase 2 audience and provider constraints', () => {
  it('rejects the same active installation ID twice in one organization', async () => {
    const organizationId = await createOrganization();
    const installationId = `shared-installation-${randomUUID()}`;
    await createDevice(organizationId, installationId);
    await expectPostgresError(createDevice(organizationId, installationId), '23505');
  });

  it('allows the same installation ID in separate organizations', async () => {
    const installationId = `cross-org-installation-${randomUUID()}`;
    const firstOrganizationId = await createOrganization();
    const secondOrganizationId = await createOrganization();
    await createDevice(firstOrganizationId, installationId);
    const secondDeviceId = await createDevice(secondOrganizationId, installationId);
    expect(secondDeviceId).toMatch(/^[0-9a-f-]{36}$/u);
  });

  it('allows a replacement installation after the previous device is soft-deleted', async () => {
    const organizationId = await createOrganization();
    const installationId = `replaceable-installation-${randomUUID()}`;
    const firstDeviceId = await createDevice(organizationId, installationId);
    await database.query('UPDATE devices SET deleted_at = now() WHERE id = $1', [firstDeviceId]);
    const replacementDeviceId = await createDevice(organizationId, installationId);
    expect(replacementDeviceId).not.toBe(firstDeviceId);
  });

  it('enforces active mobile token fingerprint uniqueness', async () => {
    const organizationId = await createOrganization();
    const providerConfigId = await createProviderConfig(organizationId);
    const firstDeviceId = await createDevice(organizationId);
    const secondDeviceId = await createDevice(organizationId);
    const tokenFingerprint = fingerprint();
    await createMobileSubscription(
      organizationId,
      firstDeviceId,
      providerConfigId,
      tokenFingerprint,
    );
    await expectPostgresError(
      createMobileSubscription(organizationId, secondDeviceId, providerConfigId, tokenFingerprint),
      '23505',
    );
  });

  it('enforces active Web Push endpoint fingerprint uniqueness', async () => {
    const organizationId = await createOrganization();
    const providerConfigId = await createProviderConfig(organizationId, 'web_push');
    const firstDeviceId = await createDevice(organizationId, undefined, 'web');
    const secondDeviceId = await createDevice(organizationId, undefined, 'web');
    const endpointFingerprint = fingerprint();
    await createWebSubscription(
      organizationId,
      firstDeviceId,
      providerConfigId,
      endpointFingerprint,
    );
    await expectPostgresError(
      createWebSubscription(organizationId, secondDeviceId, providerConfigId, endpointFingerprint),
      '23505',
    );
  });

  it('requires the complete mobile subscription payload', async () => {
    const organizationId = await createOrganization();
    const providerConfigId = await createProviderConfig(organizationId);
    const deviceId = await createDevice(organizationId);
    await createMobileSubscription(organizationId, deviceId, providerConfigId);

    await database.query('SAVEPOINT invalid_mobile_payload');
    await expectPostgresError(
      database.query(
        `INSERT INTO push_subscriptions
          (organization_id, device_id, provider_config_id, platform, token_ciphertext)
         VALUES ($1, $2, $3, 'android', $4)`,
        [organizationId, deviceId, providerConfigId, Buffer.from('ciphertext-only')],
      ),
      '23514',
    );
    await database.query('ROLLBACK TO SAVEPOINT invalid_mobile_payload');
  });

  it('requires the complete Web Push subscription payload', async () => {
    const organizationId = await createOrganization();
    const providerConfigId = await createProviderConfig(organizationId, 'web_push');
    const deviceId = await createDevice(organizationId, undefined, 'web');
    await createWebSubscription(organizationId, deviceId, providerConfigId);

    await database.query('SAVEPOINT invalid_web_payload');
    await expectPostgresError(
      database.query(
        `INSERT INTO push_subscriptions
          (organization_id, device_id, provider_config_id, platform, endpoint,
           endpoint_fingerprint, p256dh_key)
         VALUES ($1, $2, $3, 'web', $4, $5, 'p256dh-without-auth')`,
        [
          organizationId,
          deviceId,
          providerConfigId,
          `https://push.example.test/${randomUUID()}`,
          fingerprint(),
        ],
      ),
      '23514',
    );
    await database.query('ROLLBACK TO SAVEPOINT invalid_web_payload');
  });

  it('rejects mixed mobile and Web Push payload fields', async () => {
    const organizationId = await createOrganization();
    const providerConfigId = await createProviderConfig(organizationId);
    const deviceId = await createDevice(organizationId);
    await expectPostgresError(
      database.query(
        `INSERT INTO push_subscriptions
          (organization_id, device_id, provider_config_id, platform, token_fingerprint,
           token_ciphertext, endpoint, endpoint_fingerprint, p256dh_key, auth_key)
         VALUES ($1, $2, $3, 'android', $4, $5, $6, $7, 'mixed-p256dh', 'mixed-auth')`,
        [
          organizationId,
          deviceId,
          providerConfigId,
          fingerprint(),
          Buffer.from('encrypted-mobile-placeholder'),
          `https://push.example.test/${randomUUID()}`,
          fingerprint(),
        ],
      ),
      '23514',
    );
  });

  it('enforces active provider uniqueness by organization, provider, and environment', async () => {
    const organizationId = await createOrganization();
    const providerConfigId = await createProviderConfig(organizationId);
    await database.query('SAVEPOINT duplicate_provider_config');
    await expectPostgresError(createProviderConfig(organizationId), '23505');
    await database.query('ROLLBACK TO SAVEPOINT duplicate_provider_config');
    await database.query('UPDATE provider_configs SET deleted_at = now() WHERE id = $1', [
      providerConfigId,
    ]);
    const replacementId = await createProviderConfig(organizationId);
    expect(replacementId).not.toBe(providerConfigId);
  });

  it('enforces case-insensitive active topic slug uniqueness per organization', async () => {
    const organizationId = await createOrganization();
    const suffix = randomUUID();
    await createTopic(organizationId, `Politics-${suffix}`);
    await expectPostgresError(createTopic(organizationId, `politics-${suffix}`), '23505');
  });

  it('enforces device-topic composite uniqueness', async () => {
    const organizationId = await createOrganization();
    const deviceId = await createDevice(organizationId);
    const topicId = await createTopic(organizationId);
    const insert = () =>
      database.query(
        `INSERT INTO device_topics (device_id, topic_id, source)
         VALUES ($1, $2, 'integration-test')`,
        [deviceId, topicId],
      );
    await insert();
    await expectPostgresError(insert(), '23505');
  });

  it('keeps unsubscribe status and timestamp consistent', async () => {
    const organizationId = await createOrganization();
    const providerConfigId = await createProviderConfig(organizationId);
    const deviceId = await createDevice(organizationId);
    const subscriptionId = await createMobileSubscription(
      organizationId,
      deviceId,
      providerConfigId,
    );

    await database.query('SAVEPOINT missing_unsubscribe_timestamp');
    await expectPostgresError(
      database.query("UPDATE push_subscriptions SET status = 'unsubscribed' WHERE id = $1", [
        subscriptionId,
      ]),
      '23514',
    );
    await database.query('ROLLBACK TO SAVEPOINT missing_unsubscribe_timestamp');

    await database.query(
      `UPDATE push_subscriptions
       SET status = 'unsubscribed', unsubscribed_at = now()
       WHERE id = $1`,
      [subscriptionId],
    );
    const result = await database.query<{ status: string; unsubscribed_at: Date }>(
      'SELECT status, unsubscribed_at FROM push_subscriptions WHERE id = $1',
      [subscriptionId],
    );
    expect(result.rows[0]?.status).toBe('unsubscribed');
    expect(result.rows[0]?.unsubscribed_at).toBeInstanceOf(Date);
  });

  it('enforces case-insensitive active segment slug uniqueness per organization', async () => {
    const organizationId = await createOrganization();
    const userId = await createUser(organizationId);
    const suffix = randomUUID();
    await createSegment(organizationId, userId, `Readers-${suffix}`);
    await expectPostgresError(createSegment(organizationId, userId, `readers-${suffix}`), '23505');
  });

  it('enforces external user uniqueness per organization', async () => {
    const externalId = `member-${randomUUID()}`;
    const firstOrganizationId = await createOrganization();
    const secondOrganizationId = await createOrganization();
    await database.query(
      'INSERT INTO external_users (organization_id, external_id) VALUES ($1, $2)',
      [firstOrganizationId, externalId],
    );
    await database.query('SAVEPOINT duplicate_external_user');
    await expectPostgresError(
      database.query('INSERT INTO external_users (organization_id, external_id) VALUES ($1, $2)', [
        firstOrganizationId,
        externalId,
      ]),
      '23505',
    );
    await database.query('ROLLBACK TO SAVEPOINT duplicate_external_user');
    const result = await database.query(
      'INSERT INTO external_users (organization_id, external_id) VALUES ($1, $2) RETURNING id',
      [secondOrganizationId, externalId],
    );
    expect(result.rowCount).toBe(1);
  });

  it('restricts deletion of referenced providers and segment creators', async () => {
    const organizationId = await createOrganization();
    const providerConfigId = await createProviderConfig(organizationId);
    const deviceId = await createDevice(organizationId);
    await createMobileSubscription(organizationId, deviceId, providerConfigId);

    await database.query('SAVEPOINT provider_delete');
    await expectPostgresError(
      database.query('DELETE FROM provider_configs WHERE id = $1', [providerConfigId]),
      '23503',
    );
    await database.query('ROLLBACK TO SAVEPOINT provider_delete');

    const userId = await createUser(organizationId);
    await createSegment(organizationId, userId);
    await expectPostgresError(database.query('DELETE FROM users WHERE id = $1', [userId]), '23503');
  });

  it('cascades device-owned rows and preserves snapshots when a segment is deleted', async () => {
    const organizationId = await createOrganization();
    const providerConfigId = await createProviderConfig(organizationId);
    const deviceId = await createDevice(organizationId);
    const topicId = await createTopic(organizationId);
    await createMobileSubscription(organizationId, deviceId, providerConfigId);
    await database.query(
      `INSERT INTO device_topics (device_id, topic_id, source)
       VALUES ($1, $2, 'integration-test')`,
      [deviceId, topicId],
    );
    await database.query('DELETE FROM devices WHERE id = $1', [deviceId]);
    const childCount = await database.query<{ count: string }>(
      `SELECT
        (SELECT count(*) FROM push_subscriptions WHERE device_id = $1)
        + (SELECT count(*) FROM device_topics WHERE device_id = $1) AS count`,
      [deviceId],
    );
    expect(childCount.rows[0]?.count).toBe('0');

    const userId = await createUser(organizationId);
    const segmentId = await createSegment(organizationId, userId);
    const snapshotId = firstId(
      await database.query<{ id: string }>(
        `INSERT INTO segment_snapshots (segment_id, recipient_count, recipient_hash)
         VALUES ($1, 0, $2) RETURNING id`,
        [segmentId, fingerprint()],
      ),
    );
    await database.query('DELETE FROM segments WHERE id = $1', [segmentId]);
    const snapshot = await database.query<{ segment_id: string | null }>(
      'SELECT segment_id FROM segment_snapshots WHERE id = $1',
      [snapshotId],
    );
    expect(snapshot.rows[0]?.segment_id).toBeNull();
  });

  it('keeps the default-topic seed idempotent across repeated executions', async () => {
    const defaultSlugs = [
      'breaking-news',
      'politics',
      'economy',
      'world',
      'sports',
      'culture',
      'technology',
    ];
    const countDefaultTopics = (): Promise<QueryResult<{ count: string }>> =>
      database.query<{ count: string }>(
        `SELECT count(*) AS count
           FROM topics
           WHERE organization_id = (
             SELECT id FROM organizations
             WHERE lower(slug) = 'pulse-development' AND deleted_at IS NULL
             LIMIT 1
           )
             AND slug = ANY($1::text[])
             AND deleted_at IS NULL`,
        [defaultSlugs],
      );
    const countPhase3Rows = (): Promise<QueryResult<{ count: string }>> =>
      database.query<{ count: string }>(
        `WITH dev_org AS (SELECT id FROM organizations WHERE slug='pulse-development')
         SELECT
          (SELECT count(*) FROM templates WHERE organization_id=(SELECT id FROM dev_org))
          + (SELECT count(*) FROM notifications WHERE organization_id=(SELECT id FROM dev_org))
          + (SELECT count(*) FROM notification_localizations l JOIN notifications n ON n.id=l.notification_id WHERE n.organization_id=(SELECT id FROM dev_org))
          + (SELECT count(*) FROM notification_targets t JOIN notifications n ON n.id=t.notification_id WHERE n.organization_id=(SELECT id FROM dev_org))
          + (SELECT count(*) FROM notification_approvals a JOIN notifications n ON n.id=a.notification_id WHERE n.organization_id=(SELECT id FROM dev_org))
          + (SELECT count(*) FROM notification_test_recipients WHERE organization_id=(SELECT id FROM dev_org))
          + (SELECT count(*) FROM notification_jobs WHERE organization_id=(SELECT id FROM dev_org))
          + (SELECT count(*) FROM delivery_batches b JOIN notifications n ON n.id=b.notification_id WHERE n.organization_id=(SELECT id FROM dev_org))
          + (SELECT count(*) FROM delivery_attempts WHERE organization_id=(SELECT id FROM dev_org))
          + (SELECT count(*) FROM notification_events WHERE organization_id=(SELECT id FROM dev_org))
          + (SELECT count(*) FROM notification_metrics_daily WHERE organization_id=(SELECT id FROM dev_org))
          + (SELECT count(*) FROM audience_metrics_daily WHERE organization_id=(SELECT id FROM dev_org))
          + (SELECT count(*) FROM webhook_endpoints WHERE organization_id=(SELECT id FROM dev_org))
          + (SELECT count(*) FROM webhook_deliveries d JOIN webhook_endpoints e ON e.id=d.webhook_endpoint_id WHERE e.organization_id=(SELECT id FROM dev_org))
          + (SELECT count(*) FROM outbox_events WHERE organization_id=(SELECT id FROM dev_org))
          + (SELECT count(*) FROM dead_letter_items WHERE organization_id=(SELECT id FROM dev_org))
          + (SELECT count(*) FROM idempotency_records WHERE organization_id=(SELECT id FROM dev_org))
          + (SELECT count(*) FROM audit_logs WHERE organization_id=(SELECT id FROM dev_org))
          + (SELECT count(*) FROM security_events WHERE organization_id=(SELECT id FROM dev_org)) AS count`,
      );

    const before = await countDefaultTopics();
    const phase3Before = await countPhase3Rows();
    runSeed();
    runSeed();
    const after = await countDefaultTopics();
    const phase3After = await countPhase3Rows();
    expect(before.rows[0]?.count).toBe('7');
    expect(after.rows[0]?.count).toBe('7');
    expect(phase3Before.rows[0]?.count).toBe('0');
    expect(phase3After.rows[0]?.count).toBe('0');
  }, 60_000);
});
