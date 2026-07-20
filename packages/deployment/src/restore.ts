import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { isMain, runCommand } from './process.js';

export interface RestorePlan {
  readonly backupPath: string;
  readonly checksumPath: string;
  readonly targetDatabase: string;
  readonly args: readonly string[];
}

export function createRestorePlan(environment: NodeJS.ProcessEnv): RestorePlan {
  const backupPath = resolve(environment.RESTORE_BACKUP_PATH ?? '');
  const checksumPath = resolve(environment.RESTORE_CHECKSUM_PATH ?? `${backupPath}.sha256`);
  const targetDatabase = environment.PGDATABASE;
  if (
    !environment.RESTORE_BACKUP_PATH ||
    !targetDatabase ||
    !targetDatabase.endsWith('_restore_verify') ||
    !environment.PGHOST ||
    !environment.PGUSER ||
    !environment.PGPASSFILE
  ) {
    throw new Error(
      'Restore requires backup paths, PostgreSQL connection fields and a *_restore_verify database.',
    );
  }
  return {
    backupPath,
    checksumPath,
    targetDatabase,
    args: [
      '--exit-on-error',
      '--no-owner',
      '--no-acl',
      `--host=${environment.PGHOST}`,
      `--port=${environment.PGPORT ?? '5432'}`,
      `--username=${environment.PGUSER}`,
      `--dbname=${targetDatabase}`,
      backupPath,
    ],
  };
}

export async function restoreVerification(environment: NodeJS.ProcessEnv) {
  const plan = createRestorePlan(environment);
  if (environment.RESTORE_DRY_RUN === 'true') return { status: 'dry_run', ...plan };
  if (environment.RESTORE_CONFIRM !== 'RESTORE_DISPOSABLE_VERIFICATION_DATABASE') {
    throw new Error('Explicit disposable restore confirmation is required.');
  }
  const [backup, checksumFile] = await Promise.all([
    readFile(plan.backupPath),
    readFile(plan.checksumPath, 'utf8'),
  ]);
  const expected = checksumFile.trim().split(/\s+/u)[0];
  const actual = createHash('sha256').update(backup).digest('hex');
  if (!expected || expected !== actual) throw new Error('Backup checksum verification failed.');
  const result = await runCommand('pg_restore', plan.args, environment);
  if (result.exitCode !== 0) throw new Error('pg_restore failed; disposable database is invalid.');
  return {
    status: 'restored',
    backup: basename(plan.backupPath),
    targetDatabase: plan.targetDatabase,
    checksum: actual,
  };
}

if (isMain(import.meta.url)) {
  process.stdout.write(`${JSON.stringify(await restoreVerification(process.env), null, 2)}\n`);
}
