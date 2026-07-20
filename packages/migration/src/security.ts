import { createHash } from 'node:crypto';

const sensitiveKey =
  /(?:authorization|api[_-]?key|rest[_-]?key|private[_-]?key|secret|token|endpoint|p256dh|auth)/iu;
const credentialPatterns = [
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/u,
  /Basic\s+[A-Za-z0-9+/=]{20,}/u,
  /Bearer\s+[A-Za-z0-9._~+/=-]{20,}/u,
  /(?:onesignal|rest)[_-]?(?:api)?[_-]?key\s*[:=]\s*["']?[A-Za-z0-9_-]{24,}/iu,
  /"private_key"\s*:\s*"-----BEGIN/u,
] as const;

export function sha256(value: string | Uint8Array): string {
  return createHash('sha256').update(value).digest('hex');
}

export function assertNoCredentialMaterial(content: string): void {
  const match = credentialPatterns.find((pattern) => pattern.test(content));
  if (match) throw new Error('IMPORT_CONTAINS_CREDENTIAL_MATERIAL');
}

export function redactSensitive(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => redactSensitive(item));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      sensitiveKey.test(key) ? '[REDACTED]' : redactSensitive(item),
    ]),
  );
}

export function safeRecordExcerpt(value: Readonly<Record<string, unknown>>) {
  const allowed = [
    'record_id',
    'organization_id',
    'environment',
    'platform',
    'active',
    'app_version',
    'sdk_version',
    'locale',
    'timestamp',
  ] as const;
  return Object.fromEntries(allowed.filter((key) => key in value).map((key) => [key, value[key]]));
}

export function sensitiveFreeJson(value: unknown): string {
  return JSON.stringify(redactSensitive(value), null, 2);
}
