import { Pool } from 'pg';
import { isMain } from './process.js';

export async function verifyMigrations(databaseUrl: string): Promise<{
  readonly applied: number;
  readonly pending: number;
}> {
  const pool = new Pool({ connectionString: databaseUrl, max: 1 });
  try {
    const result = await pool.query<{ applied: number; pending: number }>(
      `SELECT
         count(*) FILTER (WHERE finished_at IS NOT NULL)::int AS applied,
         count(*) FILTER (WHERE finished_at IS NULL AND rolled_back_at IS NULL)::int AS pending
       FROM _prisma_migrations`,
    );
    const status = result.rows[0] ?? { applied: 0, pending: 1 };
    if (status.applied === 0 || status.pending !== 0) {
      throw new Error('Migration verification failed.');
    }
    return status;
  } finally {
    await pool.end();
  }
}

if (isMain(import.meta.url)) {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is required.');
  const result = await verifyMigrations(databaseUrl);
  process.stdout.write(
    `${JSON.stringify({ status: 'ok', appliedMigrations: result.applied, pending: result.pending })}\n`,
  );
}
