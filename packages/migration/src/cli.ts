import { buildInventory } from './inventory.js';
import { parseExportFile } from './parser.js';
import { verifyCutoverReadiness } from './readiness.js';
import { sensitiveFreeJson } from './security.js';
import { MigrationStore } from './store.js';
import { CutoverService } from './cutover.js';
import {
  environments,
  routingModes,
  type MigrationEnvironment,
  type RoutingMode,
} from './types.js';

interface Arguments {
  readonly positional: readonly string[];
  readonly options: Readonly<Record<string, string | boolean>>;
}

export async function runCli(
  argv: readonly string[],
  environment: NodeJS.ProcessEnv = process.env,
): Promise<unknown> {
  const args = parseArguments(argv);
  const family = args.positional[0];
  const command = args.positional[1];
  if (family === 'migration') return runMigration(command, args, environment);
  if (family === 'cutover') return runCutover(command, args, environment);
  throw new Error('COMMAND_REQUIRED');
}

async function runMigration(
  command: string | undefined,
  args: Arguments,
  environment: NodeJS.ProcessEnv,
) {
  if (['inventory', 'inspect', 'dry-run', 'import'].includes(command ?? '')) {
    const input = option(args, 'input');
    const strict = args.options.strict !== 'false';
    const parsed = await parseExportFile(input, strict);
    const inventory = buildInventory(parsed.records, parsed.checksum, parsed.format, {
      ...(environment.MIGRATION_BROWSER_ORIGIN
        ? { browserOrigin: environment.MIGRATION_BROWSER_ORIGIN }
        : {}),
      ...(environment.MIGRATION_SERVICE_WORKER_PATH
        ? { serviceWorkerPath: environment.MIGRATION_SERVICE_WORKER_PATH }
        : {}),
      ...(environment.MIGRATION_SERVICE_WORKER_SCOPE
        ? { serviceWorkerScope: environment.MIGRATION_SERVICE_WORKER_SCOPE }
        : {}),
      ...(environment.MIGRATION_ONESIGNAL_APP_IDS
        ? { oneSignalAppIds: environment.MIGRATION_ONESIGNAL_APP_IDS.split(',') }
        : {}),
    });
    if (command === 'inventory' || command === 'inspect') return inventory.report;
    if (command === 'dry-run') {
      return {
        dryRun: true,
        writesPerformed: false,
        report: inventory.report,
        quarantinePreview: parsed.records
          .filter((record) => record.errors.length > 0)
          .map((record) => ({
            sourceRecordId: record.sourceRecordId,
            errorCodes: record.errors,
          })),
      };
    }
    const store = new MigrationStore(required(environment, 'DATABASE_URL'));
    try {
      return await store.importExport(parsed, {
        inputPath: input,
        chunkSize: integerOption(args, 'chunk-size', 500),
        ...(typeof args.options.confirm === 'string'
          ? { productionConfirmation: args.options.confirm }
          : {}),
      });
    } finally {
      await store.close();
    }
  }
  const organizationId = required(environment, 'MIGRATION_ORGANIZATION_ID');
  const migrationEnvironment = migrationEnvironmentValue(environment);
  const store = new MigrationStore(required(environment, 'DATABASE_URL'));
  try {
    if (command === 'reconcile') return await store.reconcile(organizationId, migrationEnvironment);
    if (command === 'coverage') return await store.coverage(organizationId, migrationEnvironment);
    if (command === 'rollback-plan')
      return await store.rollbackPlan(organizationId, migrationEnvironment);
    throw new Error('MIGRATION_COMMAND_INVALID');
  } finally {
    await store.close();
  }
}

async function runCutover(
  command: string | undefined,
  args: Arguments,
  environment: NodeJS.ProcessEnv,
) {
  const readiness = await verifyCutoverReadiness(environment);
  if (command === 'verify') return readiness;
  const databaseUrl = required(environment, 'DATABASE_URL');
  const service = new CutoverService(databaseUrl);
  const shared = {
    organizationId: required(environment, 'MIGRATION_ORGANIZATION_ID'),
    environment: migrationEnvironmentValue(environment),
    operatorUserId: required(environment, 'CUTOVER_OPERATOR_USER_ID'),
    stepUpEvidence: required(environment, 'CUTOVER_STEP_UP_EVIDENCE'),
    confirmation: option(args, 'confirm'),
    reason: option(args, 'reason'),
    readiness,
  } as const;
  try {
    if (command === 'set-mode') {
      const mode = option(args, 'mode');
      if (!routingModes.includes(mode as RoutingMode)) throw new Error('CUTOVER_MODE_INVALID');
      return await service.setMode({
        ...shared,
        mode: mode as RoutingMode,
        percentage: integerOption(args, 'percentage', mode === 'new_platform_only' ? 100 : 0),
        ...(typeof args.options['rollback-window-ends-at'] === 'string'
          ? { rollbackWindowEndsAt: args.options['rollback-window-ends-at'] }
          : {}),
      });
    }
    if (command === 'rollback') return await service.rollback(shared);
    throw new Error('CUTOVER_COMMAND_INVALID');
  } finally {
    await service.close();
  }
}

export function parseArguments(argv: readonly string[]): Arguments {
  const positional: string[] = [];
  const options: Record<string, string | boolean> = {};
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    if (!value) continue;
    if (!value.startsWith('--')) {
      positional.push(value);
      continue;
    }
    const [rawName, inline] = value.slice(2).split('=', 2);
    if (!rawName) throw new Error('ARGUMENT_NAME_INVALID');
    if (inline !== undefined) {
      options[rawName] = inline;
      continue;
    }
    const next = argv[index + 1];
    if (next && !next.startsWith('--')) {
      options[rawName] = next;
      index += 1;
    } else {
      options[rawName] = true;
    }
  }
  return { positional, options };
}

function option(args: Arguments, name: string): string {
  const value = args.options[name];
  if (typeof value !== 'string' || value.length === 0)
    throw new Error(`${name.toUpperCase()}_REQUIRED`);
  return value;
}

function integerOption(args: Arguments, name: string, fallback: number): number {
  const value = args.options[name];
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed)) throw new Error(`${name.toUpperCase()}_INVALID`);
  return parsed;
}

function required(environment: NodeJS.ProcessEnv, name: string): string {
  const value = environment[name];
  if (!value) throw new Error(`${name}_REQUIRED`);
  return value;
}

function migrationEnvironmentValue(environment: NodeJS.ProcessEnv): MigrationEnvironment {
  const value = required(environment, 'MIGRATION_ENVIRONMENT');
  if (!environments.includes(value as MigrationEnvironment)) {
    throw new Error('MIGRATION_ENVIRONMENT_INVALID');
  }
  return value as MigrationEnvironment;
}

if (process.argv[1]?.endsWith('cli.ts') || process.argv[1]?.endsWith('cli.js')) {
  try {
    const result = await runCli(process.argv.slice(2));
    process.stdout.write(`${sensitiveFreeJson(result)}\n`);
    if (result && typeof result === 'object' && 'healthy' in result && result.healthy === false) {
      process.exitCode = 1;
    }
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'UNKNOWN_ERROR';
    process.stderr.write(`${sensitiveFreeJson({ status: 'error', code: message })}\n`);
    process.exitCode = 1;
  }
}
