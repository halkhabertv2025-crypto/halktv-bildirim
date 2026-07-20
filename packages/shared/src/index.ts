import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { CompactEncrypt, compactDecrypt } from 'jose';

export type ProviderKind = 'fcm' | 'web_push';
export type MockScenario =
  | 'success'
  | 'delivered'
  | 'invalid_token'
  | 'throttled'
  | 'timeout'
  | 'unavailable'
  | 'permanent_payload_error';
export type DeliveryStatus =
  'accepted' | 'delivered' | 'invalid_token' | 'throttled' | 'failed' | 'unknown';

export const NOTIFICATION_QUEUES = [
  'notification.resolve',
  'notification.deliver.fcm',
  'notification.deliver.webpush',
  'notification.finalize',
  'notification.schedule',
  'notification.metrics',
  'subscription.cleanup',
  'webhook.deliver',
  'deadletter.recovery',
] as const;
export type NotificationQueue = (typeof NOTIFICATION_QUEUES)[number];

export const NOTIFICATION_PRIORITY = { breaking: 1, high: 10, normal: 50, low: 100 } as const;

export type NotificationStatus =
  | 'draft'
  | 'pending_approval'
  | 'approved'
  | 'scheduled'
  | 'queued'
  | 'sending'
  | 'completed'
  | 'partially_failed'
  | 'failed'
  | 'cancelled';

const transitions: Readonly<Record<NotificationStatus, readonly NotificationStatus[]>> = {
  draft: ['pending_approval', 'approved', 'scheduled', 'queued', 'cancelled'],
  pending_approval: ['approved', 'draft', 'cancelled'],
  approved: ['draft', 'scheduled', 'queued', 'cancelled'],
  scheduled: ['queued', 'cancelled'],
  queued: ['sending', 'cancelled'],
  sending: ['completed', 'partially_failed', 'failed', 'cancelled'],
  completed: [],
  partially_failed: [],
  failed: [],
  cancelled: [],
};

export function canTransition(from: NotificationStatus, to: NotificationStatus): boolean {
  return transitions[from].includes(to);
}

export function retryDelayMs(
  attempt: number,
  retryAfterMs?: number,
  backoffMs: readonly number[] = [0, 5_000, 30_000, 120_000, 600_000],
): number {
  if (retryAfterMs !== undefined) return Math.max(0, retryAfterMs);
  const last = backoffMs.at(-1) ?? 600_000;
  return backoffMs[Math.min(Math.max(attempt - 1, 0), backoffMs.length - 1)] ?? last;
}

export function exceedsRecipientVariance(
  expected: number,
  actual: number,
  absoluteThreshold = 1000,
  percentageThreshold = 2,
): boolean {
  return (
    Math.abs(expected - actual) >
    Math.max(absoluteThreshold, expected * (percentageThreshold / 100))
  );
}

export function notificationBatchChecksum(
  notificationId: string,
  subscriptionIds: readonly string[],
  version = 1,
): string {
  return createHash('sha256')
    .update(
      `${notificationId}:${[...new Set(subscriptionIds)].sort().join(',')}:${String(version)}`,
    )
    .digest('hex');
}

export function isNotificationExpired(
  queuedAt: Date | null,
  ttlSeconds: number,
  nowMs = Date.now(),
): boolean {
  return queuedAt !== null && queuedAt.getTime() + ttlSeconds * 1000 <= nowMs;
}

export function finalNotificationStatus(
  acceptedOrDelivered: number,
  permanentOrExhaustedFailures: number,
  total: number,
): 'completed' | 'partially_failed' | 'failed' {
  if (acceptedOrDelivered > 0 && permanentOrExhaustedFailures > 0) return 'partially_failed';
  if (acceptedOrDelivered > 0 || total === 0) return 'completed';
  return 'failed';
}

export class CircuitBreaker {
  private samples: boolean[] = [];
  private consecutiveFailures = 0;
  private forcedOpen = false;
  public constructor(
    private readonly consecutiveFailureLimit = 20,
    private readonly minimumSamples = 100,
    private readonly failureRatio = 0.5,
  ) {}
  public record(success: boolean): void {
    if (success) this.forcedOpen = false;
    this.samples.push(success);
    if (this.samples.length > this.minimumSamples) this.samples.shift();
    this.consecutiveFailures = success ? 0 : this.consecutiveFailures + 1;
  }
  public isOpen(): boolean {
    const failures = this.samples.filter((success) => !success).length;
    return (
      this.forcedOpen ||
      this.consecutiveFailures >= this.consecutiveFailureLimit ||
      (this.samples.length >= this.minimumSamples &&
        failures / this.samples.length >= this.failureRatio)
    );
  }
  public open(): void {
    this.forcedOpen = true;
  }
}

export interface PushMessage {
  readonly title: string;
  readonly body: string;
  readonly ttlSeconds: number;
  readonly priority?: 'low' | 'normal' | 'high' | 'breaking';
  readonly imageUrl?: string;
  readonly clickUrl?: string;
  readonly iconUrl?: string;
  readonly badgeUrl?: string;
  readonly collapseKey?: string;
  readonly customData?: Readonly<Record<string, string>>;
  readonly mutableContent?: boolean;
  readonly contentAvailable?: boolean;
  readonly requireInteraction?: boolean;
}
export interface WebPushDestination {
  readonly endpoint: string;
  readonly p256dh: string;
  readonly auth: string;
}
export interface PushRecipient {
  readonly subscriptionId: string;
  readonly scenario?: MockScenario;
  readonly deviceId?: string;
  readonly token?: string;
  readonly webPush?: WebPushDestination;
  readonly eventToken?: string;
}
export interface SendBatchInput {
  readonly notificationId: string;
  readonly recipients: readonly PushRecipient[];
  readonly message: PushMessage;
}
export interface SendResult {
  readonly subscriptionId: string;
  readonly status: DeliveryStatus;
  readonly retryable: boolean;
  readonly code: string;
  readonly retryAfterMs?: number;
  readonly providerMessageId?: string;
  readonly configurationFailure?: boolean;
}
export interface SendBatchResult {
  readonly provider: ProviderKind;
  readonly mock: boolean;
  readonly results: readonly SendResult[];
}
export interface ProviderHealth {
  readonly provider: ProviderKind;
  readonly status: 'healthy' | 'degraded' | 'unavailable';
  readonly mock: boolean;
  readonly code?: string;
}
export interface PushProvider {
  sendBatch(input: SendBatchInput): Promise<SendBatchResult>;
  testConnection(): Promise<ProviderHealth>;
}

export interface PrometheusSample {
  readonly name: string;
  readonly help: string;
  readonly type: 'counter' | 'gauge';
  readonly value: number;
  readonly labels?: Readonly<Record<string, string>>;
}

function escapePrometheusLabel(value: string): string {
  return value.replaceAll('\\', '\\\\').replaceAll('\n', '\\n').replaceAll('"', '\\"');
}

export function renderPrometheus(samples: readonly PrometheusSample[]): string {
  const described = new Set<string>();
  const lines: string[] = [];
  for (const sample of samples) {
    if (!/^[a-zA-Z_:][a-zA-Z0-9_:]*$/u.test(sample.name)) {
      throw new Error(`Invalid Prometheus metric name: ${sample.name}`);
    }
    if (!Number.isFinite(sample.value)) continue;
    if (!described.has(sample.name)) {
      lines.push(`# HELP ${sample.name} ${sample.help.replaceAll('\n', ' ')}`);
      lines.push(`# TYPE ${sample.name} ${sample.type}`);
      described.add(sample.name);
    }
    const labels = Object.entries(sample.labels ?? {})
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, value]) => `${key}="${escapePrometheusLabel(value)}"`)
      .join(',');
    lines.push(`${sample.name}${labels ? `{${labels}}` : ''} ${String(sample.value)}`);
  }
  return `${lines.join('\n')}\n`;
}

export class MockPushProvider implements PushProvider {
  public constructor(
    private readonly provider: ProviderKind,
    private readonly defaultScenario: MockScenario = 'success',
  ) {}
  public sendBatch(input: SendBatchInput): Promise<SendBatchResult> {
    const results = input.recipients.map((recipient): SendResult => {
      switch (recipient.scenario ?? this.defaultScenario) {
        case 'delivered':
          return {
            subscriptionId: recipient.subscriptionId,
            status: 'delivered',
            retryable: false,
            code: 'MOCK_DELIVERED',
          };
        case 'invalid_token':
          return {
            subscriptionId: recipient.subscriptionId,
            status: 'invalid_token',
            retryable: false,
            code: 'MOCK_INVALID_TOKEN',
          };
        case 'throttled':
          return {
            subscriptionId: recipient.subscriptionId,
            status: 'throttled',
            retryable: true,
            code: 'MOCK_THROTTLED',
            retryAfterMs: 30_000,
          };
        case 'timeout':
          return {
            subscriptionId: recipient.subscriptionId,
            status: 'unknown',
            retryable: true,
            code: 'MOCK_TIMEOUT',
          };
        case 'unavailable':
          return {
            subscriptionId: recipient.subscriptionId,
            status: 'failed',
            retryable: true,
            code: 'MOCK_UNAVAILABLE',
          };
        case 'permanent_payload_error':
          return {
            subscriptionId: recipient.subscriptionId,
            status: 'failed',
            retryable: false,
            code: 'MOCK_PAYLOAD_INVALID',
          };
        case 'success':
          return {
            subscriptionId: recipient.subscriptionId,
            status: 'accepted',
            retryable: false,
            code: 'MOCK_ACCEPTED',
          };
      }
    });
    return Promise.resolve({ provider: this.provider, mock: true, results });
  }
  public testConnection(): Promise<ProviderHealth> {
    return Promise.resolve({ provider: this.provider, status: 'healthy', mock: true });
  }
}

export class SensitiveValueCipher {
  private readonly key: Uint8Array;

  public constructor(base64UrlKey: string) {
    this.key = Buffer.from(base64UrlKey, 'base64url');
    if (this.key.length !== 32) {
      throw new Error('Sensitive-value encryption key must contain exactly 32 bytes.');
    }
  }

  public async encrypt(plaintext: string): Promise<Buffer> {
    const compact = await new CompactEncrypt(new TextEncoder().encode(plaintext))
      .setProtectedHeader({ alg: 'dir', enc: 'A256GCM', typ: 'pulse-subscription+jwe' })
      .encrypt(this.key);
    return Buffer.from(compact, 'utf8');
  }

  public async decrypt(ciphertext: Buffer | string): Promise<string> {
    const serialized = typeof ciphertext === 'string' ? ciphertext : ciphertext.toString('utf8');
    const result = await compactDecrypt(serialized, this.key, {
      keyManagementAlgorithms: ['dir'],
      contentEncryptionAlgorithms: ['A256GCM'],
    });
    if (result.protectedHeader.typ !== 'pulse-subscription+jwe') {
      throw new Error('Encrypted subscription envelope type is invalid.');
    }
    return new TextDecoder().decode(result.plaintext);
  }
}

export function canonicalFingerprint(value: string): string {
  return createHash('sha256').update(value.trim()).digest('hex');
}

export interface NotificationEventTokenClaims {
  readonly organizationId: string;
  readonly notificationId: string;
  readonly subscriptionId: string;
  readonly deviceId: string;
  readonly expiresAt: number;
}

export function signNotificationEventToken(
  claims: NotificationEventTokenClaims,
  secret: string,
): string {
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
  const signature = createHmac('sha256', secret).update(payload).digest('base64url');
  return `${payload}.${signature}`;
}

export function verifyNotificationEventToken(
  token: string,
  secret: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): NotificationEventTokenClaims {
  const [payload, signature, extra] = token.split('.');
  if (!payload || !signature || extra) throw new Error('Notification event token is invalid.');
  const expected = createHmac('sha256', secret).update(payload).digest();
  const received = Buffer.from(signature, 'base64url');
  if (expected.length !== received.length || !timingSafeEqual(expected, received)) {
    throw new Error('Notification event token is invalid.');
  }
  const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as unknown;
  if (
    !claims ||
    typeof claims !== 'object' ||
    !('organizationId' in claims) ||
    typeof claims.organizationId !== 'string' ||
    !('notificationId' in claims) ||
    typeof claims.notificationId !== 'string' ||
    !('subscriptionId' in claims) ||
    typeof claims.subscriptionId !== 'string' ||
    !('deviceId' in claims) ||
    typeof claims.deviceId !== 'string' ||
    !('expiresAt' in claims) ||
    typeof claims.expiresAt !== 'number' ||
    claims.expiresAt <= nowSeconds
  ) {
    throw new Error('Notification event token is expired or malformed.');
  }
  return claims as NotificationEventTokenClaims;
}
