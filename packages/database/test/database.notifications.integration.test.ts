import { createHash, randomUUID } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { config as loadEnv } from 'dotenv';
import { Client, type QueryResult } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const testDirectory = dirname(fileURLToPath(import.meta.url));
loadEnv({ path: resolve(testDirectory, '../../../.env'), quiet: true });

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

let savepointSequence = 0;

async function expectCheckViolation(operation: () => Promise<unknown>): Promise<void> {
  const savepoint = `expected_check_violation_${String(savepointSequence++)}`;
  await database.query(`SAVEPOINT ${savepoint}`);
  await expectPostgresError(operation(), '23514');
  await database.query(`ROLLBACK TO SAVEPOINT ${savepoint}`);
}

function sha256(value = randomUUID()): string {
  return createHash('sha256').update(value).digest('hex');
}

async function createOrganization(slug = `notification-org-${randomUUID()}`): Promise<string> {
  return firstId(
    await database.query<{ id: string }>(
      'INSERT INTO organizations (name, slug) VALUES ($1, $2) RETURNING id',
      [`Notification organization ${slug}`, slug],
    ),
  );
}

async function createUser(organizationId: string): Promise<string> {
  return firstId(
    await database.query<{ id: string }>(
      `INSERT INTO users (organization_id, email, display_name)
       VALUES ($1, $2, 'Notification test user') RETURNING id`,
      [organizationId, `notification-${randomUUID()}@example.test`],
    ),
  );
}

interface NotificationOptions {
  readonly externalId?: string;
  readonly idempotencyKey?: string;
}

async function createNotification(
  organizationId: string,
  createdByUserId: string,
  options: NotificationOptions = {},
): Promise<string> {
  return firstId(
    await database.query<{ id: string }>(
      `INSERT INTO notifications
        (organization_id, external_id, idempotency_key, title, body, created_by_user_id)
       VALUES ($1, $2, $3, 'Test notification', 'Placeholder body', $4)
       RETURNING id`,
      [organizationId, options.externalId ?? null, options.idempotencyKey ?? null, createdByUserId],
    ),
  );
}

async function createTopic(organizationId: string): Promise<string> {
  const slug = `notification-topic-${randomUUID()}`;
  return firstId(
    await database.query<{ id: string }>(
      'INSERT INTO topics (organization_id, name, slug) VALUES ($1, $2, $3) RETURNING id',
      [organizationId, `Topic ${slug}`, slug],
    ),
  );
}

async function createDevice(organizationId: string): Promise<string> {
  return firstId(
    await database.query<{ id: string }>(
      `INSERT INTO devices (organization_id, platform, environment, installation_id)
       VALUES ($1, 'android', 'development', $2) RETURNING id`,
      [organizationId, `notification-device-${randomUUID()}`],
    ),
  );
}

async function createExternalUser(organizationId: string): Promise<string> {
  return firstId(
    await database.query<{ id: string }>(
      `INSERT INTO external_users (organization_id, external_id)
       VALUES ($1, $2) RETURNING id`,
      [organizationId, `notification-member-${randomUUID()}`],
    ),
  );
}

async function createSegment(organizationId: string, createdByUserId: string): Promise<string> {
  const slug = `notification-segment-${randomUUID()}`;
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

async function createProviderConfig(organizationId: string): Promise<string> {
  return firstId(
    await database.query<{ id: string }>(
      `INSERT INTO provider_configs
        (organization_id, provider, name, environment, project_identifier,
         secret_reference, config)
       VALUES ($1, 'fcm', 'Notification test provider', 'development',
         'placeholder-project', '<REPLACE_IN_SECRET_MANAGER>', '{}'::jsonb)
       RETURNING id`,
      [organizationId],
    ),
  );
}

async function createNotificationJob(
  notificationId: string,
  organizationId: string,
  jobType = 'resolve',
): Promise<string> {
  return firstId(
    await database.query<{ id: string }>(
      `INSERT INTO notification_jobs
        (notification_id, organization_id, job_type, priority)
       VALUES ($1, $2, $3, 50) RETURNING id`,
      [notificationId, organizationId, jobType],
    ),
  );
}

async function createDeliveryBatch(
  notificationId: string,
  providerConfigId: string,
  batchNumber = 1,
): Promise<string> {
  return firstId(
    await database.query<{ id: string }>(
      `INSERT INTO delivery_batches
        (notification_id, provider_config_id, platform, batch_number,
         recipient_count, checksum)
       VALUES ($1, $2, 'android', $3, 1, $4) RETURNING id`,
      [notificationId, providerConfigId, batchNumber, sha256()],
    ),
  );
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

describe('Database Phase 3A notification constraints', () => {
  it('enforces notification external ID uniqueness per organization', async () => {
    const organizationId = await createOrganization();
    const userId = await createUser(organizationId);
    const externalId = `cms-${randomUUID()}`;
    await createNotification(organizationId, userId, { externalId });
    await expectPostgresError(createNotification(organizationId, userId, { externalId }), '23505');
  });

  it('allows the same notification external ID in separate organizations', async () => {
    const externalId = `shared-cms-${randomUUID()}`;
    const firstOrganizationId = await createOrganization();
    const secondOrganizationId = await createOrganization();
    const firstUserId = await createUser(firstOrganizationId);
    const secondUserId = await createUser(secondOrganizationId);
    await createNotification(firstOrganizationId, firstUserId, { externalId });
    const secondNotificationId = await createNotification(secondOrganizationId, secondUserId, {
      externalId,
    });
    expect(secondNotificationId).toMatch(/^[0-9a-f-]{36}$/u);
  });

  it('enforces notification idempotency key uniqueness per organization', async () => {
    const organizationId = await createOrganization();
    const userId = await createUser(organizationId);
    const idempotencyKey = `notification-${randomUUID()}`;
    await createNotification(organizationId, userId, { idempotencyKey });
    await expectPostgresError(
      createNotification(organizationId, userId, { idempotencyKey }),
      '23505',
    );
  });

  it.each([
    ['three spaces', '   '],
    ['a tab', '\t'],
    ['a newline', '\n'],
    ['a carriage-return/newline pair', '\r\n'],
    ['mixed spaces, tabs, and newlines', ' \t\n  \t'],
    ['other POSIX whitespace', '\f\v'],
  ])('rejects %s in every hardened notification text field', async (_label, whitespace) => {
    const organizationId = await createOrganization();
    const userId = await createUser(organizationId);
    const notificationId = await createNotification(organizationId, userId);
    const templateSlug = `whitespace-${randomUUID()}`;

    await expectCheckViolation(() =>
      database.query(
        `INSERT INTO notifications
          (organization_id, title, body, created_by_user_id)
         VALUES ($1, $2, 'Placeholder body', $3)`,
        [organizationId, whitespace, userId],
      ),
    );
    await expectCheckViolation(() =>
      database.query(
        `INSERT INTO notifications
          (organization_id, title, body, created_by_user_id)
         VALUES ($1, 'Placeholder title', $2, $3)`,
        [organizationId, whitespace, userId],
      ),
    );
    await expectCheckViolation(() =>
      database.query(
        `INSERT INTO notification_localizations
          (notification_id, locale, title, body)
         VALUES ($1, 'en-US', $2, 'Localized body')`,
        [notificationId, whitespace],
      ),
    );
    await expectCheckViolation(() =>
      database.query(
        `INSERT INTO notification_localizations
          (notification_id, locale, title, body)
         VALUES ($1, 'en-US', 'Localized title', $2)`,
        [notificationId, whitespace],
      ),
    );
    await expectCheckViolation(() =>
      database.query(
        `INSERT INTO templates
          (organization_id, name, slug, title_template, body_template, created_by_user_id)
         VALUES ($1, 'Whitespace template', $2, $3, 'Template body', $4)`,
        [organizationId, templateSlug, whitespace, userId],
      ),
    );
    await expectCheckViolation(() =>
      database.query(
        `INSERT INTO templates
          (organization_id, name, slug, title_template, body_template, created_by_user_id)
         VALUES ($1, 'Whitespace template', $2, 'Template title', $3, $4)`,
        [organizationId, templateSlug, whitespace, userId],
      ),
    );
  });

  it('accepts non-whitespace text with surrounding POSIX whitespace', async () => {
    const organizationId = await createOrganization();
    const userId = await createUser(organizationId);
    const notificationId = firstId(
      await database.query<{ id: string }>(
        `INSERT INTO notifications
          (organization_id, title, body, created_by_user_id)
         VALUES ($1, $2, $3, $4)
         RETURNING id`,
        [organizationId, ' \tValid title\n', '\r\nValid body \t', userId],
      ),
    );
    const localization = await database.query(
      `INSERT INTO notification_localizations
        (notification_id, locale, title, body)
       VALUES ($1, 'en-US', $2, $3)`,
      [notificationId, '\nLocalized title ', '\tLocalized body\r\n'],
    );
    const template = await database.query(
      `INSERT INTO templates
        (organization_id, name, slug, title_template, body_template, created_by_user_id)
       VALUES ($1, 'Whitespace template', $2, $3, $4, $5)`,
      [
        organizationId,
        `valid-whitespace-${randomUUID()}`,
        ' \tTemplate title\n',
        '\r\nTemplate body ',
        userId,
      ],
    );

    expect(localization.rowCount).toBe(1);
    expect(template.rowCount).toBe(1);
  });

  it('enforces inclusive notification TTL bounds', async () => {
    const organizationId = await createOrganization();
    const userId = await createUser(organizationId);
    await database.query(
      `INSERT INTO notifications
        (organization_id, title, body, ttl_seconds, created_by_user_id)
       VALUES ($1, 'TTL zero', 'Placeholder', 0, $2),
              ($1, 'TTL maximum', 'Placeholder', 2419200, $2)`,
      [organizationId, userId],
    );

    await database.query('SAVEPOINT ttl_below_minimum');
    await expectPostgresError(
      database.query(
        `INSERT INTO notifications
          (organization_id, title, body, ttl_seconds, created_by_user_id)
         VALUES ($1, 'TTL invalid', 'Placeholder', -1, $2)`,
        [organizationId, userId],
      ),
      '23514',
    );
    await database.query('ROLLBACK TO SAVEPOINT ttl_below_minimum');

    await expectPostgresError(
      database.query(
        `INSERT INTO notifications
          (organization_id, title, body, ttl_seconds, created_by_user_id)
         VALUES ($1, 'TTL invalid', 'Placeholder', 2419201, $2)`,
        [organizationId, userId],
      ),
      '23514',
    );
  });

  it('rejects negative notification recipient counts', async () => {
    const organizationId = await createOrganization();
    const userId = await createUser(organizationId);
    await database.query('SAVEPOINT negative_expected_count');
    await expectPostgresError(
      database.query(
        `INSERT INTO notifications
          (organization_id, title, body, expected_recipient_count, created_by_user_id)
         VALUES ($1, 'Negative expected', 'Placeholder', -1, $2)`,
        [organizationId, userId],
      ),
      '23514',
    );
    await database.query('ROLLBACK TO SAVEPOINT negative_expected_count');

    await expectPostgresError(
      database.query(
        `INSERT INTO notifications
          (organization_id, title, body, final_recipient_count, created_by_user_id)
         VALUES ($1, 'Negative final', 'Placeholder', -1, $2)`,
        [organizationId, userId],
      ),
      '23514',
    );
  });

  it('enforces localization uniqueness by notification and locale', async () => {
    const organizationId = await createOrganization();
    const userId = await createUser(organizationId);
    const notificationId = await createNotification(organizationId, userId);
    const insert = () =>
      database.query(
        `INSERT INTO notification_localizations
          (notification_id, locale, title, body)
         VALUES ($1, 'en-US', 'Test title', 'Test body')`,
        [notificationId],
      );
    await insert();
    await expectPostgresError(insert(), '23505');
  });

  it('accepts an all target without a concrete target field', async () => {
    const organizationId = await createOrganization();
    const userId = await createUser(organizationId);
    const notificationId = await createNotification(organizationId, userId);
    const result = await database.query(
      "INSERT INTO notification_targets (notification_id, target_type) VALUES ($1, 'all')",
      [notificationId],
    );
    expect(result.rowCount).toBe(1);
  });

  it('accepts a platform target', async () => {
    const organizationId = await createOrganization();
    const userId = await createUser(organizationId);
    const notificationId = await createNotification(organizationId, userId);
    const result = await database.query(
      `INSERT INTO notification_targets (notification_id, target_type, platform)
       VALUES ($1, 'platform', 'android')`,
      [notificationId],
    );
    expect(result.rowCount).toBe(1);
  });

  it('accepts a topic target', async () => {
    const organizationId = await createOrganization();
    const userId = await createUser(organizationId);
    const notificationId = await createNotification(organizationId, userId);
    const topicId = await createTopic(organizationId);
    const result = await database.query(
      `INSERT INTO notification_targets (notification_id, target_type, topic_id)
       VALUES ($1, 'topic', $2)`,
      [notificationId, topicId],
    );
    expect(result.rowCount).toBe(1);
  });

  it('accepts a segment target', async () => {
    const organizationId = await createOrganization();
    const userId = await createUser(organizationId);
    const notificationId = await createNotification(organizationId, userId);
    const segmentId = await createSegment(organizationId, userId);
    const result = await database.query(
      `INSERT INTO notification_targets (notification_id, target_type, segment_id)
       VALUES ($1, 'segment', $2)`,
      [notificationId, segmentId],
    );
    expect(result.rowCount).toBe(1);
  });

  it('accepts a device target', async () => {
    const organizationId = await createOrganization();
    const userId = await createUser(organizationId);
    const notificationId = await createNotification(organizationId, userId);
    const deviceId = await createDevice(organizationId);
    const result = await database.query(
      `INSERT INTO notification_targets (notification_id, target_type, device_id)
       VALUES ($1, 'device', $2)`,
      [notificationId, deviceId],
    );
    expect(result.rowCount).toBe(1);
  });

  it('accepts an external-user target', async () => {
    const organizationId = await createOrganization();
    const userId = await createUser(organizationId);
    const notificationId = await createNotification(organizationId, userId);
    const externalUserId = await createExternalUser(organizationId);
    const result = await database.query(
      `INSERT INTO notification_targets
        (notification_id, target_type, external_user_id)
       VALUES ($1, 'external_user', $2)`,
      [notificationId, externalUserId],
    );
    expect(result.rowCount).toBe(1);
  });

  it('accepts a JSON object only for the test-group target extension', async () => {
    const organizationId = await createOrganization();
    const userId = await createUser(organizationId);
    const notificationId = await createNotification(organizationId, userId);
    const result = await database.query(
      `INSERT INTO notification_targets (notification_id, target_type, value)
       VALUES ($1, 'test_group', '{"name":"internal-placeholder"}'::jsonb)`,
      [notificationId],
    );
    expect(result.rowCount).toBe(1);
  });

  it('rejects a non-all target with no concrete value', async () => {
    const organizationId = await createOrganization();
    const userId = await createUser(organizationId);
    const notificationId = await createNotification(organizationId, userId);
    await expectPostgresError(
      database.query(
        "INSERT INTO notification_targets (notification_id, target_type) VALUES ($1, 'topic')",
        [notificationId],
      ),
      '23514',
    );
  });

  it('rejects mixed target fields', async () => {
    const organizationId = await createOrganization();
    const userId = await createUser(organizationId);
    const notificationId = await createNotification(organizationId, userId);
    const topicId = await createTopic(organizationId);
    const segmentId = await createSegment(organizationId, userId);
    await expectPostgresError(
      database.query(
        `INSERT INTO notification_targets
          (notification_id, target_type, topic_id, segment_id)
         VALUES ($1, 'topic', $2, $3)`,
        [notificationId, topicId, segmentId],
      ),
      '23514',
    );
  });

  it('rejects a populated field that mismatches target_type', async () => {
    const organizationId = await createOrganization();
    const userId = await createUser(organizationId);
    const notificationId = await createNotification(organizationId, userId);
    const deviceId = await createDevice(organizationId);
    await expectPostgresError(
      database.query(
        `INSERT INTO notification_targets (notification_id, target_type, device_id)
         VALUES ($1, 'topic', $2)`,
        [notificationId, deviceId],
      ),
      '23514',
    );
  });

  it('allows at most one pending approval per notification', async () => {
    const organizationId = await createOrganization();
    const userId = await createUser(organizationId);
    const notificationId = await createNotification(organizationId, userId);
    const insert = () =>
      database.query(
        `INSERT INTO notification_approvals (notification_id, requested_by_user_id)
         VALUES ($1, $2)`,
        [notificationId, userId],
      );
    await insert();
    await expectPostgresError(insert(), '23505');
  });

  it('enforces approval decision timestamp and reviewer consistency', async () => {
    const organizationId = await createOrganization();
    const requesterId = await createUser(organizationId);
    const reviewerId = await createUser(organizationId);
    const notificationId = await createNotification(organizationId, requesterId);

    await database.query('SAVEPOINT pending_with_decision');
    await expectPostgresError(
      database.query(
        `INSERT INTO notification_approvals
          (notification_id, requested_by_user_id, status, decided_at)
         VALUES ($1, $2, 'pending', now())`,
        [notificationId, requesterId],
      ),
      '23514',
    );
    await database.query('ROLLBACK TO SAVEPOINT pending_with_decision');

    await database.query('SAVEPOINT approval_without_reviewer');
    await expectPostgresError(
      database.query(
        `INSERT INTO notification_approvals
          (notification_id, requested_by_user_id, status, decided_at)
         VALUES ($1, $2, 'approved', now())`,
        [notificationId, requesterId],
      ),
      '23514',
    );
    await database.query('ROLLBACK TO SAVEPOINT approval_without_reviewer');

    const result = await database.query(
      `INSERT INTO notification_approvals
        (notification_id, requested_by_user_id, reviewer_user_id, status, decided_at)
       VALUES ($1, $2, $3, 'approved', now())`,
      [notificationId, requesterId, reviewerId],
    );
    expect(result.rowCount).toBe(1);
  });

  it('enforces template slug uniqueness while allowing replacement after soft delete', async () => {
    const organizationId = await createOrganization();
    const userId = await createUser(organizationId);
    const slug = `Breaking-${randomUUID()}`;
    const firstTemplateId = firstId(
      await database.query<{ id: string }>(
        `INSERT INTO templates
          (organization_id, name, slug, title_template, body_template, created_by_user_id)
         VALUES ($1, 'Breaking template', $2, '{{title}}', '{{body}}', $3)
         RETURNING id`,
        [organizationId, slug, userId],
      ),
    );

    await database.query('SAVEPOINT duplicate_template_slug');
    await expectPostgresError(
      database.query(
        `INSERT INTO templates
          (organization_id, name, slug, title_template, body_template, created_by_user_id)
         VALUES ($1, 'Duplicate template', $2, '{{title}}', '{{body}}', $3)`,
        [organizationId, slug.toLowerCase(), userId],
      ),
      '23505',
    );
    await database.query('ROLLBACK TO SAVEPOINT duplicate_template_slug');

    await database.query('UPDATE templates SET deleted_at = now() WHERE id = $1', [
      firstTemplateId,
    ]);
    const replacement = await database.query(
      `INSERT INTO templates
        (organization_id, name, slug, title_template, body_template, created_by_user_id)
       VALUES ($1, 'Replacement template', $2, '{{title}}', '{{body}}', $3)`,
      [organizationId, slug.toLowerCase(), userId],
    );
    expect(replacement.rowCount).toBe(1);
  });

  it('enforces active notification job type uniqueness', async () => {
    const organizationId = await createOrganization();
    const userId = await createUser(organizationId);
    const notificationId = await createNotification(organizationId, userId);
    const firstJobId = await createNotificationJob(notificationId, organizationId);

    await database.query('SAVEPOINT duplicate_active_job');
    await expectPostgresError(createNotificationJob(notificationId, organizationId), '23505');
    await database.query('ROLLBACK TO SAVEPOINT duplicate_active_job');

    await database.query("UPDATE notification_jobs SET status = 'failed' WHERE id = $1", [
      firstJobId,
    ]);
    const replacementId = await createNotificationJob(notificationId, organizationId);
    expect(replacementId).not.toBe(firstJobId);
  });

  it('enforces notification job priority and attempt bounds', async () => {
    const organizationId = await createOrganization();
    const userId = await createUser(organizationId);
    const notificationId = await createNotification(organizationId, userId);

    await database.query('SAVEPOINT invalid_job_priority');
    await expectPostgresError(
      database.query(
        `INSERT INTO notification_jobs
          (notification_id, organization_id, job_type, priority)
         VALUES ($1, $2, 'resolve', 0)`,
        [notificationId, organizationId],
      ),
      '23514',
    );
    await database.query('ROLLBACK TO SAVEPOINT invalid_job_priority');

    await database.query('SAVEPOINT invalid_job_attempts');
    await expectPostgresError(
      database.query(
        `INSERT INTO notification_jobs
          (notification_id, organization_id, job_type, priority, attempts, max_attempts)
         VALUES ($1, $2, 'resolve', 50, 3, 2)`,
        [notificationId, organizationId],
      ),
      '23514',
    );
    await database.query('ROLLBACK TO SAVEPOINT invalid_job_attempts');

    await expectPostgresError(
      database.query(
        `INSERT INTO notification_jobs
          (notification_id, organization_id, job_type, priority, attempts, max_attempts)
         VALUES ($1, $2, 'resolve', 50, -1, 5)`,
        [notificationId, organizationId],
      ),
      '23514',
    );
  });

  it('enforces delivery batch uniqueness by notification, platform, and batch number', async () => {
    const organizationId = await createOrganization();
    const userId = await createUser(organizationId);
    const notificationId = await createNotification(organizationId, userId);
    const providerConfigId = await createProviderConfig(organizationId);
    await createDeliveryBatch(notificationId, providerConfigId);
    await expectPostgresError(createDeliveryBatch(notificationId, providerConfigId), '23505');
  });

  it('requires a positive delivery batch recipient count', async () => {
    const organizationId = await createOrganization();
    const userId = await createUser(organizationId);
    const notificationId = await createNotification(organizationId, userId);
    const providerConfigId = await createProviderConfig(organizationId);
    await expectPostgresError(
      database.query(
        `INSERT INTO delivery_batches
          (notification_id, provider_config_id, platform, batch_number,
           recipient_count, checksum)
         VALUES ($1, $2, 'android', 1, 0, $3)`,
        [notificationId, providerConfigId, sha256()],
      ),
      '23514',
    );
  });

  it('requires positive batch numbers and lowercase SHA-256 checksums', async () => {
    const organizationId = await createOrganization();
    const userId = await createUser(organizationId);
    const notificationId = await createNotification(organizationId, userId);
    const providerConfigId = await createProviderConfig(organizationId);

    await database.query('SAVEPOINT invalid_batch_number');
    await expectPostgresError(
      database.query(
        `INSERT INTO delivery_batches
          (notification_id, provider_config_id, platform, batch_number,
           recipient_count, checksum)
         VALUES ($1, $2, 'android', 0, 1, $3)`,
        [notificationId, providerConfigId, sha256()],
      ),
      '23514',
    );
    await database.query('ROLLBACK TO SAVEPOINT invalid_batch_number');

    await expectPostgresError(
      database.query(
        `INSERT INTO delivery_batches
          (notification_id, provider_config_id, platform, batch_number,
           recipient_count, checksum)
         VALUES ($1, $2, 'android', 1, 1, 'not-a-sha256-checksum')`,
        [notificationId, providerConfigId],
      ),
      '23514',
    );
  });

  it('enforces the segment snapshot notification foreign key', async () => {
    await expectPostgresError(
      database.query(
        `INSERT INTO segment_snapshots
          (notification_id, recipient_count, recipient_hash)
         VALUES ($1, 0, $2)`,
        [randomUUID(), sha256()],
      ),
      '23503',
    );
  });

  it('restricts deletion of target resources, provider configs, and notification creators', async () => {
    const organizationId = await createOrganization();
    const userId = await createUser(organizationId);
    const notificationId = await createNotification(organizationId, userId);
    const topicId = await createTopic(organizationId);
    await database.query(
      `INSERT INTO notification_targets (notification_id, target_type, topic_id)
       VALUES ($1, 'topic', $2)`,
      [notificationId, topicId],
    );

    await database.query('SAVEPOINT target_resource_delete');
    await expectPostgresError(
      database.query('DELETE FROM topics WHERE id = $1', [topicId]),
      '23503',
    );
    await database.query('ROLLBACK TO SAVEPOINT target_resource_delete');

    const providerConfigId = await createProviderConfig(organizationId);
    await createDeliveryBatch(notificationId, providerConfigId);
    await database.query('SAVEPOINT provider_config_delete');
    await expectPostgresError(
      database.query('DELETE FROM provider_configs WHERE id = $1', [providerConfigId]),
      '23503',
    );
    await database.query('ROLLBACK TO SAVEPOINT provider_config_delete');

    await expectPostgresError(database.query('DELETE FROM users WHERE id = $1', [userId]), '23503');
  });

  it('sets segment snapshot notification references to null when a notification is deleted', async () => {
    const organizationId = await createOrganization();
    const userId = await createUser(organizationId);
    const notificationId = await createNotification(organizationId, userId);
    const snapshotId = firstId(
      await database.query<{ id: string }>(
        `INSERT INTO segment_snapshots
          (notification_id, recipient_count, recipient_hash)
         VALUES ($1, 0, $2) RETURNING id`,
        [notificationId, sha256()],
      ),
    );
    await database.query('DELETE FROM notifications WHERE id = $1', [notificationId]);
    const result = await database.query<{ notification_id: string | null }>(
      'SELECT notification_id FROM segment_snapshots WHERE id = $1',
      [snapshotId],
    );
    expect(result.rows[0]?.notification_id).toBeNull();
  });

  it('cascades notification-owned authoring, approval, job, and batch rows', async () => {
    const organizationId = await createOrganization();
    const userId = await createUser(organizationId);
    const notificationId = await createNotification(organizationId, userId);
    const providerConfigId = await createProviderConfig(organizationId);
    await database.query(
      `INSERT INTO notification_localizations
        (notification_id, locale, title, body)
       VALUES ($1, 'en-US', 'Title', 'Body')`,
      [notificationId],
    );
    await database.query(
      "INSERT INTO notification_targets (notification_id, target_type) VALUES ($1, 'all')",
      [notificationId],
    );
    await database.query(
      `INSERT INTO notification_approvals (notification_id, requested_by_user_id)
       VALUES ($1, $2)`,
      [notificationId, userId],
    );
    await createNotificationJob(notificationId, organizationId);
    await createDeliveryBatch(notificationId, providerConfigId);

    await database.query('DELETE FROM notifications WHERE id = $1', [notificationId]);
    const result = await database.query<{ count: string }>(
      `SELECT
        (SELECT count(*) FROM notification_localizations WHERE notification_id = $1)
        + (SELECT count(*) FROM notification_targets WHERE notification_id = $1)
        + (SELECT count(*) FROM notification_approvals WHERE notification_id = $1)
        + (SELECT count(*) FROM notification_jobs WHERE notification_id = $1)
        + (SELECT count(*) FROM delivery_batches WHERE notification_id = $1) AS count`,
      [notificationId],
    );
    expect(result.rows[0]?.count).toBe('0');
  });

  it('enforces notification test-recipient uniqueness', async () => {
    const organizationId = await createOrganization();
    const userId = await createUser(organizationId);
    const deviceId = await createDevice(organizationId);
    const insert = () =>
      database.query(
        `INSERT INTO notification_test_recipients
          (organization_id, name, device_id, created_by_user_id)
         VALUES ($1, 'Internal placeholder group', $2, $3)`,
        [organizationId, deviceId, userId],
      );
    await insert();
    await expectPostgresError(insert(), '23505');
  });

  it('enforces safe notification state timestamp requirements', async () => {
    const organizationId = await createOrganization();
    const userId = await createUser(organizationId);

    await database.query('SAVEPOINT scheduled_without_timestamp');
    await expectPostgresError(
      database.query(
        `INSERT INTO notifications
          (organization_id, status, title, body, created_by_user_id)
         VALUES ($1, 'scheduled', 'Scheduled', 'Placeholder', $2)`,
        [organizationId, userId],
      ),
      '23514',
    );
    await database.query('ROLLBACK TO SAVEPOINT scheduled_without_timestamp');

    await database.query('SAVEPOINT approval_without_approver');
    await expectPostgresError(
      database.query(
        `INSERT INTO notifications
          (organization_id, title, body, created_by_user_id, approved_at)
         VALUES ($1, 'Approved', 'Placeholder', $2, now())`,
        [organizationId, userId],
      ),
      '23514',
    );
    await database.query('ROLLBACK TO SAVEPOINT approval_without_approver');

    await database.query('SAVEPOINT cancelled_without_timestamp');
    await expectPostgresError(
      database.query(
        `INSERT INTO notifications
          (organization_id, status, title, body, created_by_user_id)
         VALUES ($1, 'cancelled', 'Cancelled', 'Placeholder', $2)`,
        [organizationId, userId],
      ),
      '23514',
    );
    await database.query('ROLLBACK TO SAVEPOINT cancelled_without_timestamp');

    await expectPostgresError(
      database.query(
        `INSERT INTO notifications
          (organization_id, status, title, body, created_by_user_id)
         VALUES ($1, 'completed', 'Completed', 'Placeholder', $2)`,
        [organizationId, userId],
      ),
      '23514',
    );
  });
});
