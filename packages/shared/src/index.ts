export type ProviderKind = 'fcm' | 'web_push';
export type MockScenario = 'success' | 'invalid_token' | 'throttled' | 'timeout';
export type DeliveryStatus = 'accepted' | 'invalid_token' | 'throttled' | 'unknown';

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
          };
        case 'timeout':
          return {
            subscriptionId: recipient.subscriptionId,
            status: 'unknown',
            retryable: true,
            code: 'MOCK_TIMEOUT',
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
