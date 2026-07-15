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
  const savepoint = `reliability_audit_expected_error_${String(savepointSequence++)}`;
  await database.query(`SAVEPOINT ${savepoint}`);
  await expectPostgresError(operation(), code);
  await database.query(`ROLLBACK TO SAVEPOINT ${savepoint}`);
}

function sha256(value = randomUUID()): string {
  return createHash('sha256').update(value).digest('hex');
}

async function createOrganization(slug = `reliability-org-${randomUUID()}`): Promise<string> {
  return firstId(
    await database.query<{ id: string }>(
      'INSERT INTO organizations (name, slug) VALUES ($1, $2) RETURNING id',
      [`Reliability organization ${slug}`, slug],
    ),
  );
}

async function createUser(organizationId: string): Promise<string> {
  return firstId(
    await database.query<{ id: string }>(
      `INSERT INTO users (organization_id, email, display_name)
       VALUES ($1, $2, 'Reliability test user') RETURNING id`,
      [organizationId, `reliability-${randomUUID()}@example.test`],
    ),
  );
}

async function createApiKey(organizationId: string, createdByUserId: string): Promise<string> {
  return firstId(
    await database.query<{ id: string }>(
      `INSERT INTO api_keys
        (organization_id, name, key_prefix, key_hash, scopes, created_by_user_id)
       VALUES ($1, 'Reliability test key', 'test_key', $2,
         ARRAY['notifications.read'], $3)
       RETURNING id`,
      [organizationId, `api-hash-${randomUUID()}`, createdByUserId],
    ),
  );
}

async function createWebhookEndpoint(
  organizationId: string,
  createdByUserId: string,
): Promise<string> {
  return firstId(
    await database.query<{ id: string }>(
      `INSERT INTO webhook_endpoints
        (organization_id, name, url, event_types, signing_secret_ciphertext,
         timeout_ms, max_attempts, created_by_user_id)
       VALUES ($1, 'Reliability webhook', 'https://webhook.example.test/events',
         ARRAY['notification.completed'], $2, 5000, 5, $3)
       RETURNING id`,
      [organizationId, Buffer.from('encrypted-webhook-secret-placeholder'), createdByUserId],
    ),
  );
}

async function createWebhookDelivery(webhookEndpointId: string): Promise<string> {
  return firstId(
    await database.query<{ id: string }>(
      `INSERT INTO webhook_deliveries
        (webhook_endpoint_id, event_type, event_id, attempt_number, request_body)
       VALUES ($1, 'notification.completed', $2, 1, '{"version":1}'::jsonb)
       RETURNING id`,
      [webhookEndpointId, randomUUID()],
    ),
  );
}

async function createOutboxEvent(organizationId: string): Promise<string> {
  return firstId(
    await database.query<{ id: string }>(
      `INSERT INTO outbox_events
        (organization_id, aggregate_type, aggregate_id, event_type, payload)
       VALUES ($1, 'notification', $2, 'notification.queued', '{"version":1}'::jsonb)
       RETURNING id`,
      [organizationId, randomUUID()],
    ),
  );
}

async function createDeadLetterItem(
  organizationId: string,
  resolution?: { readonly userId: string; readonly failedAt: Date },
): Promise<string> {
  return firstId(
    await database.query<{ id: string }>(
      `INSERT INTO dead_letter_items
        (organization_id, source_queue, job_name, payload, error_message, attempts,
         failed_at, resolved_at, resolved_by_user_id, resolution_note)
       VALUES ($1, 'notification.resolve', 'resolve-notification', '{"jobId":"placeholder"}'::jsonb,
         'Retries exhausted', 5, $2, $3, $4, $5)
       RETURNING id`,
      [
        organizationId,
        resolution?.failedAt ?? new Date(),
        resolution ? new Date(resolution.failedAt.getTime() + 1000) : null,
        resolution?.userId ?? null,
        resolution ? 'Resolved in integration test' : null,
      ],
    ),
  );
}

async function createIdempotencyRecord(
  organizationId: string,
  idempotencyKey = `idempotency-${randomUUID()}`,
  requestMethod = 'POST',
  requestPath = '/api/v1/notifications',
): Promise<string> {
  return firstId(
    await database.query<{ id: string }>(
      `INSERT INTO idempotency_records
        (organization_id, idempotency_key, request_method, request_path,
         request_hash, expires_at)
       VALUES ($1, $2, $3, $4, $5, now() + interval '1 day')
       RETURNING id`,
      [organizationId, idempotencyKey, requestMethod, requestPath, sha256()],
    ),
  );
}

interface AuditActor {
  readonly userId?: string;
  readonly apiKeyId?: string;
}

async function createAuditLog(organizationId: string, actor: AuditActor = {}): Promise<string> {
  return firstId(
    await database.query<{ id: string }>(
      `INSERT INTO audit_logs
        (organization_id, actor_user_id, actor_api_key_id, actor_type,
         action, resource_type, resource_id, metadata)
       VALUES ($1, $2, $3, $4, 'notification.queued', 'notification', $5,
         '{"source":"integration-test"}'::jsonb)
       RETURNING id`,
      [
        organizationId,
        actor.userId ?? null,
        actor.apiKeyId ?? null,
        actor.userId ? 'user' : actor.apiKeyId ? 'api_key' : 'system',
        randomUUID(),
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

describe('Database Phase 3B2 reliability and audit constraints', () => {
  it('creates the documented webhook delivery status enum', async () => {
    const result = await database.query<{ enumlabel: string }>(
      `SELECT enumlabel
         FROM pg_enum
         JOIN pg_type ON pg_type.oid = pg_enum.enumtypid
        WHERE pg_type.typname = 'webhook_delivery_status'
        ORDER BY enumsortorder`,
    );

    expect(result.rows.map(({ enumlabel }) => enumlabel)).toEqual([
      'pending',
      'success',
      'failed',
      'abandoned',
    ]);
  });

  it('requires non-empty encrypted webhook secret bytes and valid delivery settings', async () => {
    const organizationId = await createOrganization();
    const userId = await createUser(organizationId);
    const endpointId = await createWebhookEndpoint(organizationId, userId);
    expect(endpointId).toMatch(/^[0-9a-f-]{36}$/u);

    const insertInvalid = (
      eventTypes: readonly string[],
      ciphertext: Buffer,
      timeoutMs: number,
      maxAttempts: number,
    ) =>
      database.query(
        `INSERT INTO webhook_endpoints
          (organization_id, name, url, event_types, signing_secret_ciphertext,
           timeout_ms, max_attempts, created_by_user_id)
         VALUES ($1, 'Invalid webhook', 'https://webhook.example.test/invalid',
           $2, $3, $4, $5, $6)`,
        [organizationId, eventTypes, ciphertext, timeoutMs, maxAttempts, userId],
      );

    await expectDatabaseError(() => insertInvalid([], Buffer.from('ciphertext'), 5000, 5), '23514');
    await expectDatabaseError(() => insertInvalid(['event'], Buffer.alloc(0), 5000, 5), '23514');
    await expectDatabaseError(
      () => insertInvalid(['event'], Buffer.from('ciphertext'), 0, 5),
      '23514',
    );
    await expectDatabaseError(
      () => insertInvalid(['event'], Buffer.from('ciphertext'), 5000, 0),
      '23514',
    );
  });

  it('enforces webhook delivery payload, attempt, status and timestamp constraints', async () => {
    const organizationId = await createOrganization();
    const userId = await createUser(organizationId);
    const endpointId = await createWebhookEndpoint(organizationId, userId);
    await createWebhookDelivery(endpointId);

    const insert = (values: string) =>
      database.query(
        `INSERT INTO webhook_deliveries
          (webhook_endpoint_id, event_type, event_id, attempt_number, request_body,
           response_status, attempted_at, completed_at)
         VALUES ${values}`,
        [endpointId],
      );

    await expectDatabaseError(
      () => insert("($1, 'event', gen_random_uuid(), 0, '{}'::jsonb, NULL, NULL, NULL)"),
      '23514',
    );
    await expectDatabaseError(
      () => insert("($1, 'event', gen_random_uuid(), 1, '[]'::jsonb, NULL, NULL, NULL)"),
      '23514',
    );
    await expectDatabaseError(
      () => insert("($1, 'event', gen_random_uuid(), 1, '{}'::jsonb, 99, NULL, NULL)"),
      '23514',
    );
    await expectDatabaseError(
      () => insert("($1, 'event', gen_random_uuid(), 1, '{}'::jsonb, 200, NULL, now())"),
      '23514',
    );
    await expectDatabaseError(
      () =>
        database.query(
          `INSERT INTO webhook_deliveries
            (webhook_endpoint_id, event_type, event_id, status, attempt_number, request_body)
           VALUES ($1, 'event', gen_random_uuid(), 'unknown', 1, '{}'::jsonb)`,
          [endpointId],
        ),
      '22P02',
    );
  });

  it('preserves webhook history by restricting endpoint and organization deletion', async () => {
    const organizationId = await createOrganization();
    const userId = await createUser(organizationId);
    const endpointId = await createWebhookEndpoint(organizationId, userId);
    await createWebhookDelivery(endpointId);

    await expectDatabaseError(
      () => database.query('DELETE FROM webhook_endpoints WHERE id = $1', [endpointId]),
      '23503',
    );
    await expectDatabaseError(
      () => database.query('DELETE FROM organizations WHERE id = $1', [organizationId]),
      '23503',
    );
  });

  it('creates every documented partial and operational index', async () => {
    const expectedIndexes = [
      'webhook_endpoints_enabled_idx',
      'webhook_deliveries_retry_idx',
      'webhook_deliveries_endpoint_idx',
      'outbox_events_unpublished_idx',
      'outbox_events_aggregate_idx',
      'dead_letter_items_open_idx',
      'idempotency_records_key_uq',
      'idempotency_records_expiry_idx',
      'audit_logs_org_created_idx',
      'audit_logs_actor_user_idx',
      'audit_logs_resource_idx',
      'audit_logs_action_idx',
      'security_events_unacknowledged_idx',
    ];
    const result = await database.query<{ indexname: string }>(
      `SELECT indexname
         FROM pg_indexes
        WHERE schemaname = current_schema()
          AND indexname = ANY($1::text[])`,
      [expectedIndexes],
    );

    expect(result.rows.map(({ indexname }) => indexname).sort()).toEqual(expectedIndexes.sort());
  });

  it('stores durable outbox events and enforces payload and publication checks', async () => {
    const organizationId = await createOrganization();
    const outboxEventId = await createOutboxEvent(organizationId);
    const published = await database.query(
      `UPDATE outbox_events
          SET published_at = now(), attempts = attempts + 1
        WHERE id = $1`,
      [outboxEventId],
    );
    expect(published.rowCount).toBe(1);

    await expectDatabaseError(
      () =>
        database.query(
          `INSERT INTO outbox_events
            (organization_id, aggregate_type, aggregate_id, event_type, payload, attempts)
           VALUES ($1, 'notification', $2, 'notification.queued', '{}'::jsonb, -1)`,
          [organizationId, randomUUID()],
        ),
      '23514',
    );
    await expectDatabaseError(
      () =>
        database.query(
          `INSERT INTO outbox_events
            (organization_id, aggregate_type, aggregate_id, event_type, payload)
           VALUES ($1, 'notification', $2, 'notification.queued', '[]'::jsonb)`,
          [organizationId, randomUUID()],
        ),
      '23514',
    );
    await expectDatabaseError(
      () => database.query('DELETE FROM organizations WHERE id = $1', [organizationId]),
      '23503',
    );
  });

  it('enforces dead-letter attempt, payload and resolution consistency', async () => {
    const organizationId = await createOrganization();
    await createDeadLetterItem(organizationId);

    await expectDatabaseError(
      () =>
        database.query(
          `INSERT INTO dead_letter_items
            (organization_id, source_queue, job_name, payload, error_message,
             attempts, failed_at)
           VALUES ($1, 'queue', 'job', '{}'::jsonb, 'failure', 0, now())`,
          [organizationId],
        ),
      '23514',
    );
    await expectDatabaseError(
      () =>
        database.query(
          `INSERT INTO dead_letter_items
            (organization_id, source_queue, job_name, payload, error_message,
             attempts, failed_at)
           VALUES ($1, 'queue', 'job', '[]'::jsonb, 'failure', 1, now())`,
          [organizationId],
        ),
      '23514',
    );
    await expectDatabaseError(
      () =>
        database.query(
          `INSERT INTO dead_letter_items
            (organization_id, source_queue, job_name, payload, error_message,
             attempts, failed_at, resolution_note)
           VALUES ($1, 'queue', 'job', '{}'::jsonb, 'failure', 1, now(), 'premature')`,
          [organizationId],
        ),
      '23514',
    );
  });

  it('preserves resolved dead letters while nulling a deleted resolver', async () => {
    const organizationId = await createOrganization();
    const resolverId = await createUser(organizationId);
    const failedAt = new Date(Date.now() - 5000);
    const deadLetterId = await createDeadLetterItem(organizationId, {
      userId: resolverId,
      failedAt,
    });

    await database.query('DELETE FROM users WHERE id = $1', [resolverId]);
    const result = await database.query<{ resolved_by_user_id: string | null }>(
      'SELECT resolved_by_user_id FROM dead_letter_items WHERE id = $1',
      [deadLetterId],
    );
    expect(result.rows[0]?.resolved_by_user_id).toBeNull();
    await expectDatabaseError(
      () => database.query('DELETE FROM organizations WHERE id = $1', [organizationId]),
      '23503',
    );
  });

  it('enforces idempotency uniqueness per organization, key, method and path', async () => {
    const key = `shared-${randomUUID()}`;
    const firstOrganizationId = await createOrganization();
    const secondOrganizationId = await createOrganization();
    await createIdempotencyRecord(firstOrganizationId, key);
    await expectDatabaseError(() => createIdempotencyRecord(firstOrganizationId, key), '23505');

    const differentPathId = await createIdempotencyRecord(
      firstOrganizationId,
      key,
      'POST',
      '/api/v1/notifications/send',
    );
    const secondOrganizationIdempotencyId = await createIdempotencyRecord(
      secondOrganizationId,
      key,
    );
    expect(differentPathId).toMatch(/^[0-9a-f-]{36}$/u);
    expect(secondOrganizationIdempotencyId).toMatch(/^[0-9a-f-]{36}$/u);
  });

  it('accepts only canonical lowercase SHA-256 request hashes', async () => {
    const organizationId = await createOrganization();
    await createIdempotencyRecord(organizationId);

    for (const invalidHash of ['0'.repeat(63), 'g'.repeat(64), 'A'.repeat(64)]) {
      await expectDatabaseError(
        () =>
          database.query(
            `INSERT INTO idempotency_records
              (organization_id, idempotency_key, request_method, request_path,
               request_hash, expires_at)
             VALUES ($1, $2, 'POST', '/api/v1/notifications', $3,
               now() + interval '1 day')`,
            [organizationId, `invalid-${randomUUID()}`, invalidHash],
          ),
        '23514',
      );
    }
  });

  it('enforces idempotency method, response status, lock and expiry checks', async () => {
    const organizationId = await createOrganization();
    const insert = (
      method: string,
      status: number | null,
      expires: string,
      locked: string | null,
    ) =>
      database.query(
        `INSERT INTO idempotency_records
          (organization_id, idempotency_key, request_method, request_path,
           request_hash, response_status, expires_at, locked_until)
         VALUES ($1, $2, $3, '/api/v1/notifications', $4, $5, ${expires}, ${locked ?? 'NULL'})`,
        [organizationId, `lifecycle-${randomUUID()}`, method, sha256(), status],
      );

    await expectDatabaseError(
      () => insert('post', null, "now() + interval '1 day'", null),
      '23514',
    );
    await expectDatabaseError(() => insert('POST', 99, "now() + interval '1 day'", null), '23514');
    await expectDatabaseError(
      () => insert('POST', null, "now() - interval '1 second'", null),
      '23514',
    );
    await expectDatabaseError(
      () => insert('POST', null, "now() + interval '1 hour'", "now() + interval '2 hours'"),
      '23514',
    );
  });

  it('enforces one audit actor and JSON object state', async () => {
    const organizationId = await createOrganization();
    const userId = await createUser(organizationId);
    const apiKeyId = await createApiKey(organizationId, userId);

    await expectDatabaseError(
      () =>
        database.query(
          `INSERT INTO audit_logs
            (organization_id, actor_user_id, actor_api_key_id, actor_type,
             action, resource_type, metadata)
           VALUES ($1, $2, $3, 'user', 'action', 'resource', '{}'::jsonb)`,
          [organizationId, userId, apiKeyId],
        ),
      '23514',
    );
    await expectDatabaseError(
      () =>
        database.query(
          `INSERT INTO audit_logs
            (organization_id, actor_type, action, resource_type, metadata)
           VALUES ($1, 'system', 'action', 'resource', '[]'::jsonb)`,
          [organizationId],
        ),
      '23514',
    );
  });

  it('blocks direct UPDATE and DELETE operations on audit logs', async () => {
    const organizationId = await createOrganization();
    const auditLogId = await createAuditLog(organizationId);

    await expectDatabaseError(
      () => database.query("UPDATE audit_logs SET action = 'tampered' WHERE id = $1", [auditLogId]),
      '55000',
    );
    await expectDatabaseError(
      () => database.query('DELETE FROM audit_logs WHERE id = $1', [auditLogId]),
      '55000',
    );
    const result = await database.query<{ action: string }>(
      'SELECT action FROM audit_logs WHERE id = $1',
      [auditLogId],
    );
    expect(result.rows[0]?.action).toBe('notification.queued');
  });

  it('preserves audit history while nulling deleted user and API-key actors', async () => {
    const organizationId = await createOrganization();
    const userActorId = await createUser(organizationId);
    const apiKeyCreatorId = await createUser(organizationId);
    const apiKeyId = await createApiKey(organizationId, apiKeyCreatorId);
    const userAuditId = await createAuditLog(organizationId, { userId: userActorId });
    const apiKeyAuditId = await createAuditLog(organizationId, { apiKeyId });

    await database.query('DELETE FROM users WHERE id = $1', [userActorId]);
    await database.query('DELETE FROM api_keys WHERE id = $1', [apiKeyId]);
    const result = await database.query<{
      id: string;
      actor_user_id: string | null;
      actor_api_key_id: string | null;
    }>(
      `SELECT id, actor_user_id, actor_api_key_id
         FROM audit_logs
        WHERE id = ANY($1::uuid[])
        ORDER BY id`,
      [[userAuditId, apiKeyAuditId]],
    );
    expect(result.rows).toHaveLength(2);
    expect(result.rows.every((row) => row.actor_user_id === null)).toBe(true);
    expect(result.rows.every((row) => row.actor_api_key_id === null)).toBe(true);
    await expectDatabaseError(
      () => database.query('DELETE FROM organizations WHERE id = $1', [organizationId]),
      '23503',
    );
  });

  it('supports global security events and enforces detail and acknowledgement checks', async () => {
    const globalEvent = await database.query(
      `INSERT INTO security_events (event_type, severity, details)
       VALUES ('provider_secret_missing', 'high', '{"scope":"global"}'::jsonb)`,
    );
    expect(globalEvent.rowCount).toBe(1);

    await expectDatabaseError(
      () =>
        database.query(
          `INSERT INTO security_events (event_type, severity, details)
           VALUES ('login_failed', 'medium', '[]'::jsonb)`,
        ),
      '23514',
    );
    await expectDatabaseError(
      () =>
        database.query(
          `INSERT INTO security_events
            (event_type, severity, details, occurred_at, acknowledged_at)
           VALUES ('login_failed', 'medium', '{}'::jsonb, now(), now() - interval '1 second')`,
        ),
      '23514',
    );
  });

  it('preserves security history while nulling deleted user references', async () => {
    const organizationId = await createOrganization();
    const subjectUserId = await createUser(organizationId);
    const acknowledgerId = await createUser(organizationId);
    const eventId = firstId(
      await database.query<{ id: string }>(
        `INSERT INTO security_events
          (organization_id, user_id, event_type, severity, details,
           acknowledged_at, acknowledged_by_user_id)
         VALUES ($1, $2, 'account_locked', 'high', '{}'::jsonb, now(), $3)
         RETURNING id`,
        [organizationId, subjectUserId, acknowledgerId],
      ),
    );

    await database.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [
      [subjectUserId, acknowledgerId],
    ]);
    const result = await database.query<{
      user_id: string | null;
      acknowledged_by_user_id: string | null;
    }>(
      `SELECT user_id, acknowledged_by_user_id
         FROM security_events
        WHERE id = $1`,
      [eventId],
    );
    expect(result.rows[0]?.user_id).toBeNull();
    expect(result.rows[0]?.acknowledged_by_user_id).toBeNull();
    await expectDatabaseError(
      () => database.query('DELETE FROM organizations WHERE id = $1', [organizationId]),
      '23503',
    );
  });
});
