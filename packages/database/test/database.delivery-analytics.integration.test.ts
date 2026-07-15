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
let savepointSequence = 0;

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

async function expectDatabaseError(operation: () => Promise<unknown>, code: string): Promise<void> {
  const savepoint = `delivery_analytics_expected_error_${String(savepointSequence++)}`;
  await database.query(`SAVEPOINT ${savepoint}`);
  await expectPostgresError(operation(), code);
  await database.query(`ROLLBACK TO SAVEPOINT ${savepoint}`);
}

function sha256(value = randomUUID()): string {
  return createHash('sha256').update(value).digest('hex');
}

async function createOrganization(slug = `delivery-org-${randomUUID()}`): Promise<string> {
  return firstId(
    await database.query<{ id: string }>(
      'INSERT INTO organizations (name, slug) VALUES ($1, $2) RETURNING id',
      [`Delivery analytics organization ${slug}`, slug],
    ),
  );
}

async function createUser(organizationId: string): Promise<string> {
  return firstId(
    await database.query<{ id: string }>(
      `INSERT INTO users (organization_id, email, display_name)
       VALUES ($1, $2, 'Delivery analytics test user') RETURNING id`,
      [organizationId, `delivery-${randomUUID()}@example.test`],
    ),
  );
}

async function createNotification(organizationId: string, userId: string): Promise<string> {
  return firstId(
    await database.query<{ id: string }>(
      `INSERT INTO notifications
        (organization_id, title, body, created_by_user_id)
       VALUES ($1, 'Delivery analytics notification', 'Placeholder body', $2)
       RETURNING id`,
      [organizationId, userId],
    ),
  );
}

async function createProviderConfig(organizationId: string): Promise<string> {
  return firstId(
    await database.query<{ id: string }>(
      `INSERT INTO provider_configs
        (organization_id, provider, name, environment, project_identifier,
         secret_reference, config)
       VALUES ($1, 'fcm', 'Delivery analytics provider', 'development',
         'placeholder-project', '<REPLACE_IN_SECRET_MANAGER>', '{}'::jsonb)
       RETURNING id`,
      [organizationId],
    ),
  );
}

async function createDevice(organizationId: string): Promise<string> {
  return firstId(
    await database.query<{ id: string }>(
      `INSERT INTO devices (organization_id, platform, environment, installation_id)
       VALUES ($1, 'android', 'development', $2) RETURNING id`,
      [organizationId, `delivery-device-${randomUUID()}`],
    ),
  );
}

async function createExternalUser(organizationId: string): Promise<string> {
  return firstId(
    await database.query<{ id: string }>(
      `INSERT INTO external_users (organization_id, external_id)
       VALUES ($1, $2) RETURNING id`,
      [organizationId, `delivery-member-${randomUUID()}`],
    ),
  );
}

async function createPushSubscription(
  organizationId: string,
  deviceId: string,
  providerConfigId: string,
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
        sha256(),
        Buffer.from('encrypted-delivery-token-placeholder'),
      ],
    ),
  );
}

async function createDeliveryBatch(
  notificationId: string,
  providerConfigId: string,
): Promise<string> {
  return firstId(
    await database.query<{ id: string }>(
      `INSERT INTO delivery_batches
        (notification_id, provider_config_id, platform, batch_number,
         recipient_count, checksum)
       VALUES ($1, $2, 'android', 1, 1, $3) RETURNING id`,
      [notificationId, providerConfigId, sha256()],
    ),
  );
}

interface DeliveryFixture {
  readonly organizationId: string;
  readonly userId: string;
  readonly notificationId: string;
  readonly providerConfigId: string;
  readonly deviceId: string;
  readonly subscriptionId: string;
  readonly batchId: string;
}

async function createDeliveryFixture(): Promise<DeliveryFixture> {
  const organizationId = await createOrganization();
  const userId = await createUser(organizationId);
  const notificationId = await createNotification(organizationId, userId);
  const providerConfigId = await createProviderConfig(organizationId);
  const deviceId = await createDevice(organizationId);
  const subscriptionId = await createPushSubscription(organizationId, deviceId, providerConfigId);
  const batchId = await createDeliveryBatch(notificationId, providerConfigId);

  return {
    organizationId,
    userId,
    notificationId,
    providerConfigId,
    deviceId,
    subscriptionId,
    batchId,
  };
}

async function insertDeliveryAttempt(
  fixture: DeliveryFixture,
  attemptNumber = 1,
  status = 'pending',
): Promise<string> {
  return firstId(
    await database.query<{ id: string }>(
      `INSERT INTO delivery_attempts
        (organization_id, notification_id, delivery_batch_id, push_subscription_id,
         attempt_number, provider, status)
       VALUES ($1, $2, $3, $4, $5, 'fcm', $6)
       RETURNING id`,
      [
        fixture.organizationId,
        fixture.notificationId,
        fixture.batchId,
        fixture.subscriptionId,
        attemptNumber,
        status,
      ],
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

describe('Database Phase 3B1 delivery analytics constraints', () => {
  it('enforces unique delivery attempts per notification, subscription, and attempt number', async () => {
    const fixture = await createDeliveryFixture();
    await insertDeliveryAttempt(fixture);
    await expectDatabaseError(() => insertDeliveryAttempt(fixture), '23505');
  });

  it('enforces delivery attempt attempt-number bounds and timestamp consistency', async () => {
    const fixture = await createDeliveryFixture();

    await expectDatabaseError(
      () =>
        database.query(
          `INSERT INTO delivery_attempts
            (organization_id, notification_id, delivery_batch_id, push_subscription_id,
             attempt_number, provider, status)
           VALUES ($1, $2, $3, $4, 0, 'fcm', 'pending')`,
          [fixture.organizationId, fixture.notificationId, fixture.batchId, fixture.subscriptionId],
        ),
      '23514',
    );

    await expectDatabaseError(
      () =>
        database.query(
          `INSERT INTO delivery_attempts
            (organization_id, notification_id, delivery_batch_id, push_subscription_id,
             attempt_number, provider, status)
           VALUES ($1, $2, $3, $4, 11, 'fcm', 'pending')`,
          [fixture.organizationId, fixture.notificationId, fixture.batchId, fixture.subscriptionId],
        ),
      '23514',
    );

    await expectDatabaseError(
      () =>
        database.query(
          `INSERT INTO delivery_attempts
            (organization_id, notification_id, delivery_batch_id, push_subscription_id,
             attempt_number, provider, status, attempted_at, accepted_at)
           VALUES ($1, $2, $3, $4, 1, 'fcm', 'accepted',
             '2026-07-15T10:00:00Z', '2026-07-15T09:59:59Z')`,
          [fixture.organizationId, fixture.notificationId, fixture.batchId, fixture.subscriptionId],
        ),
      '23514',
    );

    const result = await database.query(
      `INSERT INTO delivery_attempts
        (organization_id, notification_id, delivery_batch_id, push_subscription_id,
         attempt_number, provider, status, attempted_at, accepted_at, delivered_at, latency_ms)
       VALUES ($1, $2, $3, $4, 1, 'fcm', 'delivered',
         '2026-07-15T10:00:00Z', '2026-07-15T10:00:01Z',
         '2026-07-15T10:00:02Z', 200)`,
      [fixture.organizationId, fixture.notificationId, fixture.batchId, fixture.subscriptionId],
    );
    expect(result.rowCount).toBe(1);
  });

  it('enforces delivery attempt foreign keys and delete restrictions', async () => {
    const fixture = await createDeliveryFixture();
    await insertDeliveryAttempt(fixture);

    await expectDatabaseError(
      () => database.query('DELETE FROM notifications WHERE id = $1', [fixture.notificationId]),
      '23503',
    );
    await expectDatabaseError(
      () => database.query('DELETE FROM delivery_batches WHERE id = $1', [fixture.batchId]),
      '23503',
    );
    await expectDatabaseError(
      () =>
        database.query('DELETE FROM push_subscriptions WHERE id = $1', [fixture.subscriptionId]),
      '23503',
    );
    await expectDatabaseError(
      () => database.query('DELETE FROM organizations WHERE id = $1', [fixture.organizationId]),
      '23503',
    );
  });

  it('enforces notification event idempotency per organization', async () => {
    const fixture = await createDeliveryFixture();
    const eventId = `event-${randomUUID()}`;
    const insert = (
      organizationId = fixture.organizationId,
      notificationId = fixture.notificationId,
    ) =>
      database.query(
        `INSERT INTO notification_events
          (organization_id, notification_id, event_type, event_id, occurred_at)
         VALUES ($1, $2, 'sent', $3, now())`,
        [organizationId, notificationId, eventId],
      );

    await insert();
    await expectDatabaseError(() => insert(), '23505');

    const secondOrganizationId = await createOrganization();
    const secondUserId = await createUser(secondOrganizationId);
    const secondNotificationId = await createNotification(secondOrganizationId, secondUserId);
    const secondResult = await insert(secondOrganizationId, secondNotificationId);
    expect(secondResult.rowCount).toBe(1);
  });

  it('requires recipient identity for interaction events but accepts provider events without it', async () => {
    const fixture = await createDeliveryFixture();

    await expectDatabaseError(
      () =>
        database.query(
          `INSERT INTO notification_events
            (organization_id, notification_id, event_type, occurred_at)
           VALUES ($1, $2, 'opened', now())`,
          [fixture.organizationId, fixture.notificationId],
        ),
      '23514',
    );

    const providerEvent = await database.query(
      `INSERT INTO notification_events
        (organization_id, notification_id, event_type, occurred_at)
       VALUES ($1, $2, 'sent', now())`,
      [fixture.organizationId, fixture.notificationId],
    );
    const interactionEvent = await database.query(
      `INSERT INTO notification_events
        (organization_id, notification_id, push_subscription_id, device_id, event_type, occurred_at)
       VALUES ($1, $2, $3, $4, 'opened', now())`,
      [fixture.organizationId, fixture.notificationId, fixture.subscriptionId, fixture.deviceId],
    );

    expect(providerEvent.rowCount).toBe(1);
    expect(interactionEvent.rowCount).toBe(1);
  });

  it('enforces event metadata shape and clock-skew allowance', async () => {
    const fixture = await createDeliveryFixture();

    await expectDatabaseError(
      () =>
        database.query(
          `INSERT INTO notification_events
            (organization_id, notification_id, event_type, occurred_at, metadata)
           VALUES ($1, $2, 'sent', now(), '[]'::jsonb)`,
          [fixture.organizationId, fixture.notificationId],
        ),
      '23514',
    );

    await expectDatabaseError(
      () =>
        database.query(
          `INSERT INTO notification_events
            (organization_id, notification_id, event_type, occurred_at, received_at)
           VALUES ($1, $2, 'sent',
             '2026-07-15T10:10:01Z', '2026-07-15T10:00:00Z')`,
          [fixture.organizationId, fixture.notificationId],
        ),
      '23514',
    );

    const acceptedSkew = await database.query(
      `INSERT INTO notification_events
        (organization_id, notification_id, event_type, occurred_at, received_at)
       VALUES ($1, $2, 'sent',
         '2026-07-15T10:04:59Z', '2026-07-15T10:00:00Z')`,
      [fixture.organizationId, fixture.notificationId],
    );
    expect(acceptedSkew.rowCount).toBe(1);
  });

  it('restricts deleting recipient identities referenced by interaction events', async () => {
    const fixture = await createDeliveryFixture();
    const externalUserId = await createExternalUser(fixture.organizationId);
    await database.query(
      `INSERT INTO notification_events
        (organization_id, notification_id, push_subscription_id, device_id,
         external_user_id, event_type, occurred_at)
       VALUES ($1, $2, $3, $4, $5, 'opened', now())`,
      [
        fixture.organizationId,
        fixture.notificationId,
        fixture.subscriptionId,
        fixture.deviceId,
        externalUserId,
      ],
    );

    await expectDatabaseError(
      () =>
        database.query('DELETE FROM push_subscriptions WHERE id = $1', [fixture.subscriptionId]),
      '23503',
    );
    await expectDatabaseError(
      () => database.query('DELETE FROM devices WHERE id = $1', [fixture.deviceId]),
      '23503',
    );
    await expectDatabaseError(
      () => database.query('DELETE FROM external_users WHERE id = $1', [externalUserId]),
      '23503',
    );
  });

  it('restricts deleting notifications and organizations that own event or metric history', async () => {
    const fixture = await createDeliveryFixture();
    await database.query(
      `INSERT INTO notification_events
        (organization_id, notification_id, event_type, occurred_at)
       VALUES ($1, $2, 'sent', now())`,
      [fixture.organizationId, fixture.notificationId],
    );
    await database.query(
      `INSERT INTO notification_metrics_daily
        (organization_id, notification_id, metric_date, platform, attempted_count)
       VALUES ($1, $2, current_date, 'android', 1)`,
      [fixture.organizationId, fixture.notificationId],
    );
    await database.query(
      `INSERT INTO audience_metrics_daily
        (organization_id, metric_date, platform, active_subscriptions)
       VALUES ($1, current_date, 'android', 1)`,
      [fixture.organizationId],
    );

    await expectDatabaseError(
      () => database.query('DELETE FROM notifications WHERE id = $1', [fixture.notificationId]),
      '23503',
    );
    await expectDatabaseError(
      () => database.query('DELETE FROM organizations WHERE id = $1', [fixture.organizationId]),
      '23503',
    );
  });

  it('enforces notification metric primary key and aggregate consistency', async () => {
    const fixture = await createDeliveryFixture();
    const insert = () =>
      database.query(
        `INSERT INTO notification_metrics_daily
          (organization_id, notification_id, metric_date, platform, targeted_count,
           attempted_count, accepted_count, delivered_count, failed_count, invalid_count,
           opened_count, clicked_count, unique_opened_count, unique_clicked_count)
         VALUES ($1, $2, DATE '2026-07-15', 'android', 10, 8, 7, 6, 1, 1, 3, 2, 2, 1)`,
        [fixture.organizationId, fixture.notificationId],
      );

    await insert();
    await expectDatabaseError(insert, '23505');
    await expectDatabaseError(
      () =>
        database.query(
          `INSERT INTO notification_metrics_daily
            (organization_id, notification_id, metric_date, platform, attempted_count)
           VALUES ($1, $2, DATE '2026-07-16', 'android', -1)`,
          [fixture.organizationId, fixture.notificationId],
        ),
      '23514',
    );
    await expectDatabaseError(
      () =>
        database.query(
          `INSERT INTO notification_metrics_daily
            (organization_id, notification_id, metric_date, platform, attempted_count,
             accepted_count, delivered_count)
           VALUES ($1, $2, DATE '2026-07-17', 'android', 1, 1, 2)`,
          [fixture.organizationId, fixture.notificationId],
        ),
      '23514',
    );
  });

  it('enforces audience metric primary key and non-negative counters', async () => {
    const organizationId = await createOrganization();
    const insert = () =>
      database.query(
        `INSERT INTO audience_metrics_daily
          (organization_id, metric_date, platform, active_subscriptions,
           new_subscriptions, unsubscribed, invalidated, active_devices_30d)
         VALUES ($1, DATE '2026-07-15', 'web', 10, 2, 1, 0, 9)`,
        [organizationId],
      );

    await insert();
    await expectDatabaseError(insert, '23505');
    await expectDatabaseError(
      () =>
        database.query(
          `INSERT INTO audience_metrics_daily
            (organization_id, metric_date, platform, active_subscriptions)
           VALUES ($1, DATE '2026-07-16', 'web', -1)`,
          [organizationId],
        ),
      '23514',
    );
  });
});
