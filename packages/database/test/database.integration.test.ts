import { randomUUID } from 'node:crypto';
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

async function createOrganization(slug = `org-${randomUUID()}`): Promise<string> {
  return firstId(
    await database.query<{ id: string }>(
      'INSERT INTO organizations (name, slug) VALUES ($1, $2) RETURNING id',
      [`Organization ${slug}`, slug],
    ),
  );
}

async function createUser(
  organizationId: string,
  email = `user-${randomUUID()}@example.test`,
): Promise<string> {
  return firstId(
    await database.query<{ id: string }>(
      `INSERT INTO users (organization_id, email, display_name)
       VALUES ($1, $2, 'Integration User') RETURNING id`,
      [organizationId, email],
    ),
  );
}

async function createRole(organizationId: string, slug = `role-${randomUUID()}`): Promise<string> {
  return firstId(
    await database.query<{ id: string }>(
      'INSERT INTO roles (organization_id, name, slug) VALUES ($1, $2, $3) RETURNING id',
      [organizationId, `Role ${slug}`, slug],
    ),
  );
}

async function createPermission(code = `permission.${randomUUID()}`): Promise<string> {
  return firstId(
    await database.query<{ id: string }>(
      'INSERT INTO permissions (code) VALUES ($1) RETURNING id',
      [code],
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

describe('Database Phase 1 constraints', () => {
  it('enforces case-insensitive active organization slug uniqueness', async () => {
    const suffix = randomUUID();
    await createOrganization(`Newsroom-${suffix}`);
    await expectPostgresError(createOrganization(`newsroom-${suffix}`), '23505');
  });

  it('enforces case-insensitive user email uniqueness per organization', async () => {
    const organizationId = await createOrganization();
    const suffix = randomUUID();
    await createUser(organizationId, `Editor-${suffix}@example.test`);
    await expectPostgresError(createUser(organizationId, `editor-${suffix}@example.test`), '23505');
  });

  it('allows the same email in separate organizations', async () => {
    const email = `shared-${randomUUID()}@example.test`;
    const firstOrganizationId = await createOrganization();
    const secondOrganizationId = await createOrganization();

    await createUser(firstOrganizationId, email);
    const secondUserId = await createUser(secondOrganizationId, email);

    expect(secondUserId).toMatch(/^[0-9a-f-]{36}$/u);
  });

  it('allows an email to be reused after the previous user is soft-deleted', async () => {
    const organizationId = await createOrganization();
    const email = `reusable-${randomUUID()}@example.test`;
    const userId = await createUser(organizationId, email);

    await database.query('UPDATE users SET deleted_at = now() WHERE id = $1', [userId]);
    const replacementUserId = await createUser(organizationId, email);

    expect(replacementUserId).not.toBe(userId);
  });

  it('enforces case-insensitive role slug uniqueness per organization', async () => {
    const organizationId = await createOrganization();
    const suffix = randomUUID();
    await createRole(organizationId, `Editor-${suffix}`);
    await expectPostgresError(createRole(organizationId, `editor-${suffix}`), '23505');
  });

  it('enforces session refresh-token hash uniqueness', async () => {
    const organizationId = await createOrganization();
    const userId = await createUser(organizationId);
    const hash = `refresh-hash-${randomUUID()}`;

    await database.query(
      `INSERT INTO sessions (user_id, refresh_token_hash, expires_at)
       VALUES ($1, $2, now() + interval '1 day')`,
      [userId, hash],
    );
    await expectPostgresError(
      database.query(
        `INSERT INTO sessions (user_id, refresh_token_hash, expires_at)
         VALUES ($1, $2, now() + interval '1 day')`,
        [userId, hash],
      ),
      '23505',
    );
  });

  it('enforces API key hash uniqueness', async () => {
    const organizationId = await createOrganization();
    const userId = await createUser(organizationId);
    const hash = `api-hash-${randomUUID()}`;

    const insertApiKey = () =>
      database.query(
        `INSERT INTO api_keys
          (organization_id, name, key_prefix, key_hash, scopes, created_by_user_id)
         VALUES ($1, 'Integration key', 'dev_test', $2, ARRAY['notifications.read'], $3)`,
        [organizationId, hash, userId],
      );

    await insertApiKey();
    await expectPostgresError(insertApiKey(), '23505');
  });

  it('enforces both role-permission foreign keys', async () => {
    const organizationId = await createOrganization();
    const roleId = await createRole(organizationId);
    const permissionId = await createPermission();

    await database.query('SAVEPOINT missing_role');
    await expectPostgresError(
      database.query('INSERT INTO role_permissions (role_id, permission_id) VALUES ($1, $2)', [
        randomUUID(),
        permissionId,
      ]),
      '23503',
    );
    await database.query('ROLLBACK TO SAVEPOINT missing_role');

    await expectPostgresError(
      database.query('INSERT INTO role_permissions (role_id, permission_id) VALUES ($1, $2)', [
        roleId,
        randomUUID(),
      ]),
      '23503',
    );
  });

  it('enforces both user-role foreign keys', async () => {
    const organizationId = await createOrganization();
    const userId = await createUser(organizationId);
    const roleId = await createRole(organizationId);

    await database.query('SAVEPOINT missing_user');
    await expectPostgresError(
      database.query('INSERT INTO user_roles (user_id, role_id) VALUES ($1, $2)', [
        randomUUID(),
        roleId,
      ]),
      '23503',
    );
    await database.query('ROLLBACK TO SAVEPOINT missing_user');

    await expectPostgresError(
      database.query('INSERT INTO user_roles (user_id, role_id) VALUES ($1, $2)', [
        userId,
        randomUUID(),
      ]),
      '23503',
    );
  });

  it('restricts deleting an organization that owns users', async () => {
    const organizationId = await createOrganization();
    await createUser(organizationId);

    await expectPostgresError(
      database.query('DELETE FROM organizations WHERE id = $1', [organizationId]),
      '23503',
    );
  });

  it('restricts deleting a permission assigned to a role', async () => {
    const organizationId = await createOrganization();
    const roleId = await createRole(organizationId);
    const permissionId = await createPermission();
    await database.query('INSERT INTO role_permissions (role_id, permission_id) VALUES ($1, $2)', [
      roleId,
      permissionId,
    ]);

    await expectPostgresError(
      database.query('DELETE FROM permissions WHERE id = $1', [permissionId]),
      '23503',
    );
  });

  it('restricts deleting an API-key creator', async () => {
    const organizationId = await createOrganization();
    const userId = await createUser(organizationId);
    await database.query(
      `INSERT INTO api_keys
        (organization_id, name, key_prefix, key_hash, scopes, created_by_user_id)
       VALUES ($1, 'Restricted key', 'dev_test', $2, ARRAY['notifications.read'], $3)`,
      [organizationId, `api-hash-${randomUUID()}`, userId],
    );

    await expectPostgresError(database.query('DELETE FROM users WHERE id = $1', [userId]), '23503');
  });

  it('cascades role membership and permission joins when a role is deleted', async () => {
    const organizationId = await createOrganization();
    const userId = await createUser(organizationId);
    const roleId = await createRole(organizationId);
    const permissionId = await createPermission();
    await database.query('INSERT INTO user_roles (user_id, role_id) VALUES ($1, $2)', [
      userId,
      roleId,
    ]);
    await database.query('INSERT INTO role_permissions (role_id, permission_id) VALUES ($1, $2)', [
      roleId,
      permissionId,
    ]);

    await database.query('DELETE FROM roles WHERE id = $1', [roleId]);
    const result = await database.query<{ count: string }>(
      `SELECT
        (SELECT count(*) FROM user_roles WHERE role_id = $1)
        + (SELECT count(*) FROM role_permissions WHERE role_id = $1) AS count`,
      [roleId],
    );

    expect(result.rows[0]?.count).toBe('0');
  });

  it('cascades organization settings when an otherwise empty organization is deleted', async () => {
    const organizationId = await createOrganization();
    await database.query('INSERT INTO organization_settings (organization_id) VALUES ($1)', [
      organizationId,
    ]);

    await database.query('DELETE FROM organizations WHERE id = $1', [organizationId]);
    const result = await database.query<{ count: string }>(
      'SELECT count(*) AS count FROM organization_settings WHERE organization_id = $1',
      [organizationId],
    );

    expect(result.rows[0]?.count).toBe('0');
  });

  it('rejects allowlist entries that apply to no authentication surface', async () => {
    const organizationId = await createOrganization();
    const userId = await createUser(organizationId);

    await expectPostgresError(
      database.query(
        `INSERT INTO ip_allowlist_entries
          (organization_id, cidr, applies_to_admin, applies_to_api, created_by_user_id)
         VALUES ($1, '127.0.0.1/32', false, false, $2)`,
        [organizationId, userId],
      ),
      '23514',
    );
  });
});
