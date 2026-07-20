import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { assertNoCredentialMaterial, safeRecordExcerpt, sha256 } from './security.js';
import {
  environments,
  platforms,
  type LegacyRecord,
  type MigrationEnvironment,
  type MigrationPlatform,
  type ParsedLegacyRecord,
} from './types.js';

const allowedColumns = new Set([
  'record_id',
  'organization_id',
  'environment',
  'platform',
  'onesignal_app_id',
  'active',
  'token',
  'endpoint',
  'p256dh',
  'auth',
  'external_user_id',
  'installation_id',
  'tags',
  'topics',
  'segments',
  'browser_origin',
  'service_worker_path',
  'service_worker_scope',
  'permission_prompt',
  'mobile_sdk',
  'app_version',
  'sdk_version',
  'locale',
  'timestamp',
  'test_recipient',
]);

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const base64Url = /^[A-Za-z0-9_-]+$/u;
const token = /^[A-Za-z0-9_:.=-]{16,4096}$/u;

export interface ParsedExport {
  readonly checksum: string;
  readonly format: 'json' | 'ndjson' | 'csv';
  readonly records: readonly ParsedLegacyRecord[];
}

export async function parseExportFile(path: string, strict = true): Promise<ParsedExport> {
  const bytes = await readFile(path);
  const content = bytes.toString('utf8').replace(/^\uFEFF/u, '');
  assertNoCredentialMaterial(content);
  const format = detectFormat(path, content);
  const raw = parseContent(content, format);
  return {
    checksum: sha256(bytes),
    format,
    records: raw.map((value, index) => parseRecord(value, index, strict)),
  };
}

export function detectFormat(path: string, content: string): 'json' | 'ndjson' | 'csv' {
  const extension = extname(path).toLowerCase();
  if (extension === '.csv') return 'csv';
  if (extension === '.ndjson' || extension === '.jsonl') return 'ndjson';
  if (extension === '.json') return 'json';
  const trimmed = content.trimStart();
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) return 'json';
  if (trimmed.split(/\r?\n/u)[0]?.includes(',')) return 'csv';
  return 'ndjson';
}

function parseContent(
  content: string,
  format: 'json' | 'ndjson' | 'csv',
): readonly Readonly<Record<string, unknown>>[] {
  if (format === 'csv') return parseCsv(content);
  if (format === 'ndjson') {
    return content
      .split(/\r?\n/u)
      .filter((line) => line.trim().length > 0)
      .map((line) => asObject(JSON.parse(line) as unknown));
  }
  const parsed = JSON.parse(content) as unknown;
  if (Array.isArray(parsed)) return parsed.map((value) => asObject(value));
  const object = asObject(parsed);
  if ('records' in object && Array.isArray(object.records)) {
    return object.records.map((value) => asObject(value));
  }
  return [object];
}

function asObject(value: unknown): Readonly<Record<string, unknown>> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('EXPORT_RECORD_MUST_BE_AN_OBJECT');
  }
  return value as Readonly<Record<string, unknown>>;
}

function parseCsv(content: string): readonly Readonly<Record<string, unknown>>[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let index = 0; index < content.length; index += 1) {
    const character = content[index];
    if (character === undefined) continue;
    if (character === '"') {
      if (quoted && content[index + 1] === '"') {
        field += '"';
        index += 1;
      } else {
        quoted = !quoted;
      }
    } else if (character === ',' && !quoted) {
      row.push(field);
      field = '';
    } else if ((character === '\n' || character === '\r') && !quoted) {
      if (character === '\r' && content[index + 1] === '\n') index += 1;
      row.push(field);
      if (row.some((value) => value.length > 0)) rows.push(row);
      row = [];
      field = '';
    } else {
      field += character;
    }
  }
  if (quoted) throw new Error('CSV_UNTERMINATED_QUOTED_FIELD');
  row.push(field);
  if (row.some((value) => value.length > 0)) rows.push(row);
  const header = rows.shift()?.map((value) => value.trim());
  if (!header || header.length === 0) throw new Error('CSV_HEADER_REQUIRED');
  if (new Set(header).size !== header.length) throw new Error('CSV_DUPLICATE_COLUMN');
  return rows.map((values) =>
    Object.fromEntries(header.map((name, index) => [name, csvValue(name, values[index] ?? '')])),
  );
}

function csvValue(name: string, value: string): unknown {
  if (['tags'].includes(name)) return value ? (JSON.parse(value) as unknown) : {};
  if (['topics', 'segments'].includes(name)) {
    if (!value) return [];
    return value.startsWith('[') ? (JSON.parse(value) as unknown) : value.split('|');
  }
  if (['active', 'test_recipient'].includes(name)) return value.toLowerCase() === 'true';
  return value || undefined;
}

export function parseRecord(
  value: Readonly<Record<string, unknown>>,
  index: number,
  strict = true,
): ParsedLegacyRecord {
  const errors: string[] = [];
  const sourceRecordId = string(value.record_id) ?? `row-${String(index + 1)}`;
  if (strict) {
    for (const key of Object.keys(value)) {
      if (!allowedColumns.has(key)) errors.push(`UNKNOWN_COLUMN:${key}`);
    }
  }
  const organizationId = string(value.organization_id);
  const environment = string(value.environment);
  const platform = string(value.platform);
  if (!organizationId || !uuid.test(organizationId)) errors.push('ORGANIZATION_ID_INVALID');
  if (!environment || !environments.includes(environment as MigrationEnvironment))
    errors.push('ENVIRONMENT_INVALID');
  if (!platform || !platforms.includes(platform as MigrationPlatform))
    errors.push('PLATFORM_INVALID');
  if (!string(value.record_id)) errors.push('RECORD_ID_REQUIRED');
  const endpoint = string(value.endpoint);
  const rawToken = string(value.token);
  const p256dh = string(value.p256dh);
  const auth = string(value.auth);
  if (rawToken && !token.test(rawToken)) errors.push('TOKEN_MALFORMED');
  if (endpoint && !validEndpoint(endpoint)) errors.push('ENDPOINT_MALFORMED');
  if (p256dh && (!base64Url.test(p256dh) || p256dh.length < 16)) errors.push('P256DH_MALFORMED');
  if (auth && (!base64Url.test(auth) || auth.length < 8)) errors.push('AUTH_MALFORMED');
  const timestamp = string(value.timestamp);
  if (timestamp && Number.isNaN(Date.parse(timestamp))) errors.push('TIMESTAMP_INVALID');
  const tags = stringRecord(value.tags, errors, 'TAGS_INVALID');
  const topics = stringArray(value.topics, errors, 'TOPICS_INVALID');
  const segments = stringArray(value.segments, errors, 'SEGMENTS_INVALID');
  const permissionPrompt = string(value.permission_prompt);
  if (permissionPrompt && !['user_initiated', 'automatic', 'unknown'].includes(permissionPrompt)) {
    errors.push('PERMISSION_PROMPT_INVALID');
  }
  if (errors.length > 0 || !organizationId || !environment || !platform) {
    return { sourceRecordId, errors, sanitizedExcerpt: safeRecordExcerpt(value) };
  }
  const oneSignalAppId = string(value.onesignal_app_id);
  const externalUserId = string(value.external_user_id);
  const installationId = string(value.installation_id);
  const browserOrigin = string(value.browser_origin);
  const serviceWorkerPath = string(value.service_worker_path);
  const serviceWorkerScope = string(value.service_worker_scope);
  const mobileSdk = string(value.mobile_sdk);
  const appVersion = string(value.app_version);
  const sdkVersion = string(value.sdk_version);
  const locale = string(value.locale);
  const record: LegacyRecord = {
    recordId: sourceRecordId,
    organizationId,
    environment: environment as MigrationEnvironment,
    platform: platform as MigrationPlatform,
    active: boolean(value.active, true),
    tags,
    topics,
    segments,
    testRecipient: boolean(value.test_recipient, false),
    ...(oneSignalAppId ? { oneSignalAppId } : {}),
    ...(rawToken ? { token: rawToken } : {}),
    ...(endpoint ? { endpoint } : {}),
    ...(p256dh ? { p256dh } : {}),
    ...(auth ? { auth } : {}),
    ...(externalUserId ? { externalUserId } : {}),
    ...(installationId ? { installationId } : {}),
    ...(browserOrigin ? { browserOrigin } : {}),
    ...(serviceWorkerPath ? { serviceWorkerPath } : {}),
    ...(serviceWorkerScope ? { serviceWorkerScope } : {}),
    ...(permissionPrompt
      ? {
          permissionPrompt: permissionPrompt as 'user_initiated' | 'automatic' | 'unknown',
        }
      : {}),
    ...(mobileSdk ? { mobileSdk } : {}),
    ...(appVersion ? { appVersion } : {}),
    ...(sdkVersion ? { sdkVersion } : {}),
    ...(locale ? { locale } : {}),
    ...(timestamp ? { timestamp } : {}),
  };
  return { record, sourceRecordId, errors: [], sanitizedExcerpt: safeRecordExcerpt(value) };
}

function validEndpoint(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' && parsed.username === '' && parsed.password === '';
  } catch {
    return false;
  }
}

function string(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function boolean(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function stringArray(value: unknown, errors: string[], error: string): readonly string[] {
  if (value === undefined || value === null || value === '') return [];
  if (!Array.isArray(value)) {
    errors.push(error);
    return [];
  }
  const values = value.filter((item): item is string => typeof item === 'string');
  if (values.length !== value.length) {
    errors.push(error);
    return [];
  }
  return [...new Set(values.map((item) => item.trim()).filter(Boolean))];
}

function stringRecord(
  value: unknown,
  errors: string[],
  error: string,
): Readonly<Record<string, string | number | boolean>> {
  if (value === undefined || value === null || value === '') return {};
  if (typeof value !== 'object' || Array.isArray(value)) {
    errors.push(error);
    return {};
  }
  const entries = Object.entries(value);
  if (entries.some(([, item]) => !['string', 'number', 'boolean'].includes(typeof item))) {
    errors.push(error);
    return {};
  }
  const result: Record<string, string | number | boolean> = {};
  for (const [key, item] of entries) {
    if (typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean') {
      result[key] = item;
    }
  }
  return result;
}
