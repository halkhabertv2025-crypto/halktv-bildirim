import { createHash } from 'node:crypto';
import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { isMain, runCommand } from './process.js';

function timestamp(date: Date): string {
  return date
    .toISOString()
    .replaceAll(':', '')
    .replaceAll('-', '')
    .replace(/\.\d{3}Z$/u, 'Z');
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

export interface BackupPlan {
  readonly backupPath: string;
  readonly checksumPath: string;
  readonly args: readonly string[];
}

export function createBackupPlan(environment: NodeJS.ProcessEnv, now = new Date()): BackupPlan {
  const directory = resolve(environment.BACKUP_DIRECTORY ?? './backups');
  const database = environment.PGDATABASE;
  if (!database || !environment.PGHOST || !environment.PGUSER || !environment.PGPASSFILE) {
    throw new Error('PGHOST, PGDATABASE, PGUSER and PGPASSFILE are required.');
  }
  const backupPath = resolve(directory, `${database}-${timestamp(now)}.dump`);
  return {
    backupPath,
    checksumPath: `${backupPath}.sha256`,
    args: [
      '--format=custom',
      '--no-owner',
      '--no-acl',
      '--compress=9',
      `--file=${backupPath}`,
      `--host=${environment.PGHOST}`,
      `--port=${environment.PGPORT ?? '5432'}`,
      `--username=${environment.PGUSER}`,
      database,
    ],
  };
}

export async function backup(environment: NodeJS.ProcessEnv) {
  const plan = createBackupPlan(environment);
  if (environment.BACKUP_DRY_RUN === 'true') return { status: 'dry_run', ...plan };
  if (await exists(plan.backupPath))
    throw new Error('Backup target already exists; refusing overwrite.');
  if (await exists(plan.checksumPath))
    throw new Error('Backup checksum target already exists; refusing overwrite.');
  await mkdir(resolve(plan.backupPath, '..'), { recursive: true });
  const result = await runCommand('pg_dump', plan.args, environment);
  if (result.exitCode !== 0) throw new Error('pg_dump failed; inspect protected operator logs.');
  const bytes = await readFile(plan.backupPath);
  const checksum = createHash('sha256').update(bytes).digest('hex');
  await writeFile(plan.checksumPath, `${checksum}  ${plan.backupPath}\n`, {
    encoding: 'utf8',
    flag: 'wx',
  });
  return {
    status: 'created',
    backupPath: plan.backupPath,
    checksumPath: plan.checksumPath,
    checksum,
  };
}

if (isMain(import.meta.url)) {
  process.stdout.write(`${JSON.stringify(await backup(process.env), null, 2)}\n`);
}
