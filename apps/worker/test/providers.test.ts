import { describe, expect, it, vi } from 'vitest';
import type { Message } from 'firebase-admin/messaging';
import {
  buildFcmMessage,
  FirebaseFcmProvider,
  normalizeFirebaseCode,
  normalizeWebPushStatus,
  StandardWebPushProvider,
  validateProviderTestCommand,
  type FirebaseMessagingPort,
  type WebPushTransport,
} from '../src/providers.js';

const baseInput = {
  notificationId: 'notification-id',
  message: {
    title: 'Breaking',
    body: 'Body',
    ttlSeconds: 60,
    priority: 'breaking' as const,
    imageUrl: 'https://cdn.example.test/image.jpg',
    collapseKey: 'breaking-1',
    customData: { newsId: '42' },
  },
  recipients: [
    {
      subscriptionId: 'subscription',
      token: 'token-value',
      eventToken: 'signed-event-token',
    },
  ],
};

describe('FirebaseFcmProvider', () => {
  it('maps Android and APNs payloads with TTL, priority, collapse and image', () => {
    const recipient = baseInput.recipients[0];
    if (!recipient) throw new Error('Test recipient is required.');
    const android = buildFcmMessage(baseInput, recipient, 'android');
    expect(android.android).toMatchObject({
      ttl: 60_000,
      priority: 'high',
      collapseKey: 'breaking-1',
      notification: { channelId: 'breaking_news' },
    });
    expect(android.data).toMatchObject({
      notificationId: 'notification-id',
      newsId: '42',
      eventToken: 'signed-event-token',
    });
    const ios = buildFcmMessage(baseInput, recipient, 'ios', 1000);
    expect(ios.apns?.headers).toMatchObject({
      'apns-priority': '10',
      'apns-expiration': '1060',
      'apns-collapse-id': 'breaking-1',
    });
    expect(ios.apns?.fcmOptions?.imageUrl).toContain('image.jpg');
  });

  it('chunks at 500 and normalizes per-recipient outcomes', async () => {
    const calls: Message[][] = [];
    const messaging: FirebaseMessagingPort = {
      sendEach: (messages) => {
        calls.push(messages);
        return Promise.resolve({
          successCount: messages.length,
          failureCount: 0,
          responses: messages.map((_, index) => ({
            success: true,
            messageId: `message-${String(index)}`,
          })),
        });
      },
    };
    const recipients = Array.from({ length: 501 }, (_, index) => ({
      subscriptionId: `subscription-${String(index)}`,
      token: `token-${String(index)}`,
    }));
    const result = await new FirebaseFcmProvider(messaging, 'android').sendBatch({
      ...baseInput,
      recipients,
    });
    expect(calls.map((call) => call.length)).toEqual([500, 1]);
    expect(result.results).toHaveLength(501);
    expect(result.results[0]).toMatchObject({
      status: 'accepted',
      providerMessageId: 'message-0',
    });
  });

  it('classifies invalid, transient, throttled and authentication failures', () => {
    expect(
      normalizeFirebaseCode('id', 'messaging/registration-token-not-registered'),
    ).toMatchObject({ status: 'invalid_token', retryable: false });
    expect(normalizeFirebaseCode('id', 'messaging/quota-exceeded')).toMatchObject({
      status: 'throttled',
      retryable: true,
    });
    expect(normalizeFirebaseCode('id', 'messaging/unavailable')).toMatchObject({
      status: 'failed',
      retryable: true,
    });
    expect(normalizeFirebaseCode('id', 'messaging/authentication-error')).toMatchObject({
      configurationFailure: true,
      retryable: false,
    });
  });
});

describe('StandardWebPushProvider', () => {
  it('normalizes accepted, invalid, oversized, throttled, temporary and VAPID failures', () => {
    expect(normalizeWebPushStatus('id', 201).status).toBe('accepted');
    expect(normalizeWebPushStatus('id', 410).status).toBe('invalid_token');
    expect(normalizeWebPushStatus('id', 413)).toMatchObject({
      retryable: false,
      code: 'WEB_PUSH_PAYLOAD_TOO_LARGE',
    });
    expect(normalizeWebPushStatus('id', 429, { 'retry-after': '12' })).toMatchObject({
      status: 'throttled',
      retryAfterMs: 12_000,
    });
    expect(normalizeWebPushStatus('id', 503).retryable).toBe(true);
    expect(normalizeWebPushStatus('id', 403).configurationFailure).toBe(true);
  });

  it('honors bounded concurrency without confirming delivery', async () => {
    let active = 0;
    let maximum = 0;
    const transport: WebPushTransport = {
      send: vi.fn(async () => {
        active += 1;
        maximum = Math.max(maximum, active);
        await new Promise((resolve) => setTimeout(resolve, 5));
        active -= 1;
        return {
          statusCode: 201,
          headers: {},
          body: '',
        };
      }),
    };
    const provider = new StandardWebPushProvider(
      {
        subject: 'mailto:operations@example.test',
        publicKey: 'public',
        privateKey: 'private',
      },
      2,
      transport,
    );
    const result = await provider.sendBatch({
      notificationId: 'notification',
      message: { title: 'Title', body: 'Body', ttlSeconds: 60 },
      recipients: Array.from({ length: 5 }, (_, index) => ({
        subscriptionId: `subscription-${String(index)}`,
        webPush: {
          endpoint: `https://push.example.test/${String(index)}`,
          p256dh: 'p256dh',
          auth: 'auth',
        },
      })),
    });
    expect(maximum).toBe(2);
    expect(result.results.every((item) => item.status === 'accepted')).toBe(true);
    expect(result.results.some((item) => item.status === 'delivered')).toBe(false);
  });

  it('rejects oversized payloads without making a network call', async () => {
    const send = vi.fn();
    const transport: WebPushTransport = { send };
    const provider = new StandardWebPushProvider(
      { subject: 'mailto:ops@example.test', publicKey: 'public', privateKey: 'private' },
      2,
      transport,
    );
    const result = await provider.sendBatch({
      notificationId: 'notification',
      message: { title: 'Title', body: 'x'.repeat(4000), ttlSeconds: 60 },
      recipients: [
        {
          subscriptionId: 'subscription',
          webPush: { endpoint: 'https://push.example.test', p256dh: 'key', auth: 'auth' },
        },
      ],
    });
    expect(result.results[0]?.code).toBe('WEB_PUSH_PAYLOAD_TOO_LARGE');
    expect(send).not.toHaveBeenCalled();
  });

  it('reports incomplete VAPID configuration as unavailable', async () => {
    const provider = new StandardWebPushProvider(
      { subject: '', publicKey: 'public', privateKey: 'private' },
      2,
      { send: vi.fn() },
    );
    await expect(provider.testConnection()).resolves.toMatchObject({
      status: 'unavailable',
      code: 'WEB_PUSH_CONFIG_INVALID',
      mock: false,
    });
  });
});

describe('guarded provider smoke-test command', () => {
  it('requires staging-safe flags and rejects production', () => {
    expect(() => {
      validateProviderTestCommand({
        provider: 'fcm',
        subscriptionId: 'subscription',
        confirmation: 'SEND_ONE_TEST_NOTIFICATION',
        nodeEnvironment: 'staging',
        testMode: 'true',
      });
    }).not.toThrow();
    expect(() => {
      validateProviderTestCommand({
        provider: 'fcm',
        subscriptionId: 'subscription',
        confirmation: 'SEND_ONE_TEST_NOTIFICATION',
        nodeEnvironment: 'production',
        testMode: 'true',
      });
    }).toThrow(/disabled in production/u);
    expect(() => {
      validateProviderTestCommand({
        provider: 'web_push',
        subscriptionId: undefined,
        confirmation: undefined,
        nodeEnvironment: 'staging',
        testMode: 'false',
      });
    }).toThrow();
  });
});
