import { readFile } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';
import {
  applicationDefault,
  cert,
  getApps,
  initializeApp,
  type App,
  type ServiceAccount,
} from 'firebase-admin/app';
import { getMessaging, type BatchResponse, type Message } from 'firebase-admin/messaging';
import {
  MockPushProvider,
  type ProviderHealth,
  type PushProvider,
  type SendBatchInput,
  type SendBatchResult,
  type SendResult,
} from '@pulse/shared';
import webPush, {
  type RequestOptions,
  type SendResult as WebPushSendResult,
  type PushSubscription as WebPushSubscription,
} from 'web-push';

export interface ProviderConfigRecord {
  readonly id: string;
  readonly provider: 'fcm' | 'web_push';
  readonly environment: 'development' | 'staging' | 'production';
  readonly enabled: boolean;
  readonly projectIdentifier: string | null;
  readonly publicKey: string | null;
  readonly secretReference: string | null;
  readonly config: Readonly<Record<string, unknown>>;
  readonly version: number;
}

export function validateProviderTestCommand(input: {
  readonly provider: string | undefined;
  readonly subscriptionId: string | undefined;
  readonly confirmation: string | undefined;
  readonly nodeEnvironment: string | undefined;
  readonly testMode: string | undefined;
}): asserts input is {
  readonly provider: 'fcm' | 'web_push';
  readonly subscriptionId: string;
  readonly confirmation: 'SEND_ONE_TEST_NOTIFICATION';
  readonly nodeEnvironment: string | undefined;
  readonly testMode: 'true';
} {
  if (!['fcm', 'web_push'].includes(input.provider ?? '')) {
    throw new Error('Provider must be fcm or web_push.');
  }
  if (input.nodeEnvironment === 'production') {
    throw new Error('Provider smoke-test commands are disabled in production.');
  }
  if (input.testMode !== 'true') throw new Error('PROVIDER_TEST_MODE=true is required.');
  if (!input.subscriptionId || input.confirmation !== 'SEND_ONE_TEST_NOTIFICATION') {
    throw new Error('--subscription-id and --confirm SEND_ONE_TEST_NOTIFICATION are required.');
  }
}

export interface ProviderSecretResolver {
  resolve(reference: string): Promise<string>;
}

export class MountedFileProviderSecretResolver implements ProviderSecretResolver {
  public async resolve(reference: string): Promise<string> {
    const path = reference.startsWith('file:') ? reference.slice('file:'.length) : reference;
    if (!path || (!isAbsolute(path) && !reference.startsWith('file:'))) {
      throw new Error('Provider secret reference must be an absolute mounted file path.');
    }
    return readFile(resolve(path), 'utf8');
  }
}

export class FakeProviderSecretResolver implements ProviderSecretResolver {
  public constructor(private readonly values: Readonly<Record<string, string>>) {}
  public resolve(reference: string): Promise<string> {
    const value = this.values[reference];
    if (value === undefined) throw new Error('Test provider secret reference is unavailable.');
    return Promise.resolve(value);
  }
}

export interface FirebaseMessagingPort {
  sendEach(messages: Message[]): Promise<BatchResponse>;
}

function stringData(input: Readonly<Record<string, unknown>> | undefined): Record<string, string> {
  return Object.fromEntries(
    Object.entries(input ?? {}).map(([key, value]) => [
      key,
      typeof value === 'string' ? value : JSON.stringify(value),
    ]),
  );
}

export function buildFcmMessage(
  input: SendBatchInput,
  recipient: (typeof input.recipients)[number],
  platform: 'android' | 'ios',
  nowSeconds = Math.floor(Date.now() / 1000),
): Message {
  if (!recipient.token) throw new Error('FCM recipient token is missing.');
  const highPriority = input.message.priority === 'breaking' || input.message.priority === 'high';
  const commonData = {
    notificationId: input.notificationId,
    ...(input.message.clickUrl ? { clickUrl: input.message.clickUrl } : {}),
    ...(recipient.eventToken ? { eventToken: recipient.eventToken } : {}),
    ...stringData(input.message.customData),
  };
  const notification = {
    title: input.message.title,
    body: input.message.body,
    ...(input.message.imageUrl ? { imageUrl: input.message.imageUrl } : {}),
  };
  if (platform === 'android') {
    return {
      token: recipient.token,
      notification,
      data: commonData,
      android: {
        ttl: input.message.ttlSeconds * 1000,
        priority: highPriority ? 'high' : 'normal',
        ...(input.message.collapseKey ? { collapseKey: input.message.collapseKey } : {}),
        notification: {
          channelId: input.message.priority === 'breaking' ? 'breaking_news' : 'news',
          sound: 'default',
          ...(input.message.imageUrl ? { imageUrl: input.message.imageUrl } : {}),
        },
      },
    };
  }
  return {
    token: recipient.token,
    notification,
    data: commonData,
    apns: {
      headers: {
        'apns-priority': highPriority ? '10' : '5',
        'apns-expiration': String(nowSeconds + input.message.ttlSeconds),
        ...(input.message.collapseKey ? { 'apns-collapse-id': input.message.collapseKey } : {}),
      },
      payload: {
        aps: {
          alert: { title: input.message.title, body: input.message.body },
          sound: 'default',
          ...(input.message.mutableContent ? { mutableContent: true } : {}),
          ...(input.message.contentAvailable ? { contentAvailable: true } : {}),
        },
      },
      ...(input.message.imageUrl ? { fcmOptions: { imageUrl: input.message.imageUrl } } : {}),
    },
  };
}

export function normalizeFirebaseCode(
  subscriptionId: string,
  code: string,
  providerMessageId?: string,
): SendResult {
  const normalized = code.replace(/^messaging\//u, '');
  if (['registration-token-not-registered', 'invalid-registration-token'].includes(normalized)) {
    return {
      subscriptionId,
      status: 'invalid_token',
      retryable: false,
      code: `FCM_${normalized.toUpperCase().replaceAll('-', '_')}`,
    };
  }
  if (['invalid-argument', 'payload-size-limit-exceeded'].includes(normalized)) {
    return {
      subscriptionId,
      status: 'failed',
      retryable: false,
      code: `FCM_${normalized.toUpperCase().replaceAll('-', '_')}`,
    };
  }
  if (
    ['sender-id-mismatch', 'authentication-error', 'mismatched-credential'].includes(normalized)
  ) {
    return {
      subscriptionId,
      status: 'failed',
      retryable: false,
      configurationFailure: true,
      code: `FCM_${normalized.toUpperCase().replaceAll('-', '_')}`,
    };
  }
  if (
    ['quota-exceeded', 'message-rate-exceeded', 'device-message-rate-exceeded'].includes(normalized)
  ) {
    return {
      subscriptionId,
      status: 'throttled',
      retryable: true,
      code: `FCM_${normalized.toUpperCase().replaceAll('-', '_')}`,
    };
  }
  if (['server-unavailable', 'internal-error', 'unavailable'].includes(normalized)) {
    return {
      subscriptionId,
      status: 'failed',
      retryable: true,
      code: `FCM_${normalized.toUpperCase().replaceAll('-', '_')}`,
    };
  }
  if (providerMessageId) {
    return {
      subscriptionId,
      status: 'accepted',
      retryable: false,
      code: 'FCM_ACCEPTED',
      providerMessageId,
    };
  }
  return {
    subscriptionId,
    status: 'unknown',
    retryable: true,
    code: 'FCM_NETWORK_OR_UNKNOWN',
  };
}

export class FirebaseFcmProvider implements PushProvider {
  public constructor(
    private readonly messaging: FirebaseMessagingPort,
    private readonly platform: 'android' | 'ios',
  ) {}

  public async sendBatch(input: SendBatchInput): Promise<SendBatchResult> {
    const allResults: SendResult[] = [];
    for (let offset = 0; offset < input.recipients.length; offset += 500) {
      const recipients = input.recipients.slice(offset, offset + 500);
      try {
        const response = await this.messaging.sendEach(
          recipients.map((recipient) => buildFcmMessage(input, recipient, this.platform)),
        );
        response.responses.forEach((item, index) => {
          const recipient = recipients[index];
          if (!recipient) return;
          allResults.push(
            item.success
              ? normalizeFirebaseCode(recipient.subscriptionId, 'accepted', item.messageId)
              : normalizeFirebaseCode(
                  recipient.subscriptionId,
                  item.error?.code ?? 'network-or-unknown',
                ),
          );
        });
      } catch {
        allResults.push(
          ...recipients.map((recipient) =>
            normalizeFirebaseCode(recipient.subscriptionId, 'network-or-unknown'),
          ),
        );
      }
    }
    return { provider: 'fcm', mock: false, results: allResults };
  }

  public testConnection(): Promise<ProviderHealth> {
    return Promise.resolve({ provider: 'fcm', status: 'healthy', mock: false });
  }
}

export interface WebPushTransport {
  send(
    subscription: WebPushSubscription,
    payload: string,
    options: RequestOptions,
  ): Promise<WebPushSendResult>;
}

const defaultWebPushTransport: WebPushTransport = {
  send: (subscription, payload, options) =>
    webPush.sendNotification(subscription, payload, options),
};

function retryAfter(
  headers: Readonly<Record<string, string | string[] | undefined>>,
): number | undefined {
  const raw = headers['retry-after'];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(value);
  return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now());
}

export function normalizeWebPushStatus(
  subscriptionId: string,
  statusCode: number,
  headers: Readonly<Record<string, string | string[] | undefined>> = {},
): SendResult {
  if (statusCode === 201 || statusCode === 202)
    return { subscriptionId, status: 'accepted', retryable: false, code: 'WEB_PUSH_ACCEPTED' };
  if (statusCode === 404 || statusCode === 410)
    return {
      subscriptionId,
      status: 'invalid_token',
      retryable: false,
      code: `WEB_PUSH_HTTP_${String(statusCode)}`,
    };
  if (statusCode === 413)
    return {
      subscriptionId,
      status: 'failed',
      retryable: false,
      code: 'WEB_PUSH_PAYLOAD_TOO_LARGE',
    };
  if (statusCode === 429) {
    const delay = retryAfter(headers);
    return {
      subscriptionId,
      status: 'throttled',
      retryable: true,
      code: 'WEB_PUSH_THROTTLED',
      ...(delay === undefined ? {} : { retryAfterMs: delay }),
    };
  }
  if ([401, 403].includes(statusCode))
    return {
      subscriptionId,
      status: 'failed',
      retryable: false,
      configurationFailure: true,
      code: `WEB_PUSH_HTTP_${String(statusCode)}`,
    };
  if (statusCode >= 500)
    return {
      subscriptionId,
      status: 'failed',
      retryable: true,
      code: `WEB_PUSH_HTTP_${String(statusCode)}`,
    };
  return {
    subscriptionId,
    status: 'failed',
    retryable: false,
    code: `WEB_PUSH_HTTP_${String(statusCode)}`,
  };
}

export class StandardWebPushProvider implements PushProvider {
  public constructor(
    private readonly vapid: {
      readonly subject: string;
      readonly publicKey: string;
      readonly privateKey: string;
    },
    private readonly maxConcurrency: number,
    private readonly transport: WebPushTransport = defaultWebPushTransport,
  ) {}

  public async sendBatch(input: SendBatchInput): Promise<SendBatchResult> {
    const payload = JSON.stringify({
      v: 2,
      notificationId: input.notificationId,
      notification: {
        title: input.message.title,
        body: input.message.body,
        ...(input.message.iconUrl ? { icon: input.message.iconUrl } : {}),
        ...(input.message.badgeUrl ? { badge: input.message.badgeUrl } : {}),
        ...(input.message.imageUrl ? { image: input.message.imageUrl } : {}),
        ...(input.message.clickUrl ? { url: input.message.clickUrl } : {}),
        ...(input.message.collapseKey ? { tag: input.message.collapseKey } : {}),
        requireInteraction: input.message.requireInteraction ?? false,
      },
    });
    if (Buffer.byteLength(payload, 'utf8') > 3072) {
      return {
        provider: 'web_push',
        mock: false,
        results: input.recipients.map((recipient) =>
          normalizeWebPushStatus(recipient.subscriptionId, 413),
        ),
      };
    }
    const results = Array<SendResult | undefined>(input.recipients.length);
    let cursor = 0;
    const workers = Array.from(
      { length: Math.min(this.maxConcurrency, input.recipients.length) },
      async () => {
        while (cursor < input.recipients.length) {
          const index = cursor++;
          const recipient = input.recipients[index];
          if (!recipient?.webPush) continue;
          const recipientPayload = JSON.stringify({
            ...JSON.parse(payload),
            eventToken: recipient.eventToken,
          });
          try {
            const response = await this.transport.send(
              {
                endpoint: recipient.webPush.endpoint,
                keys: { p256dh: recipient.webPush.p256dh, auth: recipient.webPush.auth },
              },
              recipientPayload,
              {
                TTL: input.message.ttlSeconds,
                urgency:
                  input.message.priority === 'breaking' || input.message.priority === 'high'
                    ? 'high'
                    : input.message.priority === 'low'
                      ? 'low'
                      : 'normal',
                ...(input.message.collapseKey ? { topic: input.message.collapseKey } : {}),
                vapidDetails: this.vapid,
              },
            );
            results[index] = normalizeWebPushStatus(
              recipient.subscriptionId,
              response.statusCode,
              response.headers,
            );
          } catch (error: unknown) {
            const providerError = error as {
              readonly statusCode?: number;
              readonly headers?: Readonly<Record<string, string | string[] | undefined>>;
            };
            results[index] = providerError.statusCode
              ? normalizeWebPushStatus(
                  recipient.subscriptionId,
                  providerError.statusCode,
                  providerError.headers,
                )
              : {
                  subscriptionId: recipient.subscriptionId,
                  status: 'unknown',
                  retryable: true,
                  code: 'WEB_PUSH_NETWORK_ERROR',
                };
          }
        }
      },
    );
    await Promise.all(workers);
    return {
      provider: 'web_push',
      mock: false,
      results: results.filter((result): result is SendResult => Boolean(result)),
    };
  }

  public testConnection(): Promise<ProviderHealth> {
    const valid =
      this.vapid.subject.length > 0 &&
      this.vapid.publicKey.length > 0 &&
      this.vapid.privateKey.length > 0;
    return Promise.resolve({
      provider: 'web_push',
      status: valid ? 'healthy' : 'unavailable',
      mock: false,
      ...(!valid ? { code: 'WEB_PUSH_CONFIG_INVALID' } : {}),
    });
  }
}

export class ProviderAdapterFactory {
  private readonly cache = new Map<string, PushProvider>();

  public constructor(
    private readonly mode: 'mock' | 'real',
    private readonly secrets: ProviderSecretResolver,
    private readonly maximumConcurrency: number,
    private readonly mockDefault: ConstructorParameters<typeof MockPushProvider>[1] = 'success',
  ) {}

  public async get(config: ProviderConfigRecord, platform: 'web' | 'android' | 'ios') {
    if (!config.enabled) throw new Error('Provider configuration is disabled.');
    if (this.mode === 'mock') {
      return new MockPushProvider(config.provider, this.mockDefault);
    }
    const key = `${config.id}:${String(config.version)}:${platform}`;
    const cached = this.cache.get(key);
    if (cached) return cached;
    let provider: PushProvider;
    if (config.provider === 'fcm') {
      if (!config.projectIdentifier || !config.secretReference) {
        throw new Error('Enabled FCM provider configuration is incomplete.');
      }
      const app = await this.firebaseApp(config);
      provider = new FirebaseFcmProvider(getMessaging(app), platform === 'ios' ? 'ios' : 'android');
    } else {
      if (!config.publicKey || !config.secretReference) {
        throw new Error('Enabled Web Push provider configuration is incomplete.');
      }
      const privateKey = await this.secrets.resolve(config.secretReference);
      const subject = typeof config.config.subject === 'string' ? config.config.subject : undefined;
      if (!subject) throw new Error('Enabled Web Push provider subject is incomplete.');
      provider = new StandardWebPushProvider(
        { subject, publicKey: config.publicKey, privateKey: privateKey.trim() },
        this.maximumConcurrency,
      );
    }
    this.cache.set(key, provider);
    return provider;
  }

  private async firebaseApp(config: ProviderConfigRecord): Promise<App> {
    const name = `pulse-${config.id}-${String(config.version)}`;
    const existing = getApps().find((app) => app.name === name);
    if (existing) return existing;
    const credential =
      config.secretReference === 'application-default'
        ? applicationDefault()
        : cert(
            JSON.parse(await this.secrets.resolve(config.secretReference ?? '')) as ServiceAccount,
          );
    return initializeApp(
      {
        credential,
        ...(config.projectIdentifier ? { projectId: config.projectIdentifier } : {}),
      },
      name,
    );
  }
}
