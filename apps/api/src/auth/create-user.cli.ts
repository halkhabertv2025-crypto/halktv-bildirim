import { randomUUID } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseConfig } from '@pulse/config';
import { config as loadEnv } from 'dotenv';
import { Pool } from 'pg';
import { PasswordService } from './password.service.js';

interface CliArguments {
  readonly email: string;
  readonly displayName: string;
  readonly role: string;
  readonly organizationSlug: string;
}

function option(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function argumentsFromProcess(): CliArguments {
  const email = option('email');
  const displayName = option('display-name');
  const role = option('role');
  if (!email || !displayName || !role) {
    throw new Error(
      'Usage: auth:create-user --email <email> --display-name <name> --role <existing-role>',
    );
  }
  return {
    email: email.trim().toLowerCase(),
    displayName: displayName.trim(),
    role: role.trim().toLowerCase(),
    organizationSlug: option('organization-slug')?.trim().toLowerCase() ?? 'pulse-development',
  };
}

async function main(): Promise<void> {
  const sourceDirectory = dirname(fileURLToPath(import.meta.url));
  loadEnv({ path: resolve(sourceDirectory, '../../../../.env'), quiet: true });
  const config = parseConfig(process.env);
  if (config.NODE_ENV === 'production') {
    throw new Error('Development user creation is disabled in production.');
  }
  const password = process.env.AUTH_CREATE_USER_PASSWORD;
  if (!password || password.includes('REPLACE') || password.startsWith('<')) {
    throw new Error('AUTH_CREATE_USER_PASSWORD must be set in the protected process environment.');
  }
  const args = argumentsFromProcess();
  const passwordHash = await new PasswordService(config).hash(password);
  const pool = new Pool({ connectionString: config.DATABASE_URL });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const organization = await client.query<{ id: string }>(
      `SELECT id FROM organizations
        WHERE lower(slug) = $1 AND deleted_at IS NULL AND status = 'active'
        FOR UPDATE`,
      [args.organizationSlug],
    );
    const organizationId = organization.rows[0]?.id;
    if (!organizationId) {
      throw new Error('Active development organization was not found.');
    }
    const duplicate = await client.query(
      `SELECT 1 FROM users
        WHERE organization_id = $1 AND email = $2::citext AND deleted_at IS NULL`,
      [organizationId, args.email],
    );
    if (duplicate.rowCount) {
      throw new Error('An active user with this email already exists.');
    }
    const role = await client.query<{ id: string }>(
      `SELECT id FROM roles
        WHERE organization_id = $1 AND lower(slug) = $2`,
      [organizationId, args.role],
    );
    const roleId = role.rows[0]?.id;
    if (!roleId) {
      throw new Error('The requested existing role was not found.');
    }
    const userId = randomUUID();
    const requestId = randomUUID();
    await client.query(
      `INSERT INTO users
        (id, organization_id, email, display_name, password_hash, status,
         email_verified_at, password_changed_at)
       VALUES ($1, $2, $3, $4, $5, 'active', now(), now())`,
      [userId, organizationId, args.email, args.displayName, passwordHash],
    );
    await client.query('INSERT INTO user_roles (user_id, role_id) VALUES ($1, $2)', [
      userId,
      roleId,
    ]);
    await client.query(
      `INSERT INTO audit_logs
        (organization_id, actor_type, action, resource_type, resource_id,
         request_id, metadata)
       VALUES ($1, 'system', 'auth.development_user_created', 'user', $2, $3,
         '{"source":"development-cli"}'::jsonb)`,
      [organizationId, userId, requestId],
    );
    await client.query(
      `INSERT INTO security_events
        (organization_id, user_id, event_type, severity, details)
       VALUES ($1, $2, 'development_user_created', 'medium',
         '{"source":"development-cli"}'::jsonb)`,
      [organizationId, userId],
    );
    await client.query('COMMIT');
    console.log(`Development user created: ${args.email} (${userId})`);
  } catch (error: unknown) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
}

void main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : 'Development user creation failed.';
  console.error(message);
  process.exitCode = 1;
});
