export type ProviderKind = 'fcm' | 'web_push';
export type MockScenario =
  'success' | 'invalid_token' | 'throttled' | 'timeout' | 'unavailable' | 'permanent_payload_error';
export type DeliveryStatus = 'accepted' | 'invalid_token' | 'throttled' | 'failed' | 'unknown';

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

export function retryDelayMs(attempt: number, retryAfterMs?: number): number {
  if (retryAfterMs !== undefined) return Math.max(0, retryAfterMs);
  return [0, 5_000, 30_000, 120_000, 600_000][Math.min(Math.max(attempt - 1, 0), 4)] ?? 600_000;
}

export function exceedsRecipientVariance(expected: number, actual: number): boolean {
  return Math.abs(expected - actual) > Math.max(1000, expected * 0.02);
}

export class CircuitBreaker {
  private samples: boolean[] = [];
  private consecutiveFailures = 0;
  public record(success: boolean): void {
    this.samples.push(success);
    if (this.samples.length > 100) this.samples.shift();
    this.consecutiveFailures = success ? 0 : this.consecutiveFailures + 1;
  }
  public isOpen(): boolean {
    const failures = this.samples.filter((success) => !success).length;
    return (
      this.consecutiveFailures >= 20 ||
      (this.samples.length >= 100 && failures / this.samples.length >= 0.5)
    );
  }
}

export interface PushMessage {
  readonly title: string;
  readonly body: string;
  readonly ttlSeconds: number;
}
export interface PushRecipient {
  readonly subscriptionId: string;
  readonly scenario?: MockScenario;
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
}
export interface SendBatchResult {
  readonly provider: ProviderKind;
  readonly mock: true;
  readonly results: readonly SendResult[];
}
export interface ProviderHealth {
  readonly provider: ProviderKind;
  readonly status: 'healthy';
  readonly mock: true;
}
export interface PushProvider {
  sendBatch(input: SendBatchInput): Promise<SendBatchResult>;
  testConnection(): Promise<ProviderHealth>;
}

export class MockPushProvider implements PushProvider {
  public constructor(private readonly provider: ProviderKind) {}
  public sendBatch(input: SendBatchInput): Promise<SendBatchResult> {
    const results = input.recipients.map((recipient): SendResult => {
      switch (recipient.scenario ?? 'success') {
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
