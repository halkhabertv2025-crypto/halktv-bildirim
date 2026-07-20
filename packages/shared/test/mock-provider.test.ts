import { describe, expect, it } from 'vitest';
import {
  canTransition,
  CircuitBreaker,
  exceedsRecipientVariance,
  finalNotificationStatus,
  isNotificationExpired,
  MockPushProvider,
  notificationBatchChecksum,
  renderPrometheus,
  retryDelayMs,
  SensitiveValueCipher,
  signNotificationEventToken,
  verifyNotificationEventToken,
} from '../src/index.js';

describe('MockPushProvider', () => {
  it('normalizes deterministic scenarios without network access', async () => {
    const result = await new MockPushProvider('fcm').sendBatch({
      notificationId: 'fake-notification',
      message: { title: 'Test', body: 'Dry run', ttlSeconds: 60 },
      recipients: [{ subscriptionId: 'one' }, { subscriptionId: 'two', scenario: 'invalid_token' }],
    });
    expect(result).toEqual({
      provider: 'fcm',
      mock: true,
      results: [
        { subscriptionId: 'one', status: 'accepted', retryable: false, code: 'MOCK_ACCEPTED' },
        {
          subscriptionId: 'two',
          status: 'invalid_token',
          retryable: false,
          code: 'MOCK_INVALID_TOKEN',
        },
      ],
    });
  });

  it('supports a configured deterministic default scenario', async () => {
    const result = await new MockPushProvider('fcm', 'timeout').sendBatch({
      notificationId: 'notification',
      message: { title: 'title', body: 'body', ttlSeconds: 60 },
      recipients: [{ subscriptionId: 'default-scenario' }],
    });
    expect(result.results[0]?.code).toBe('MOCK_TIMEOUT');
    expect(retryDelayMs(3, undefined, [0, 10, 20])).toBe(20);
  });

  it('covers deterministic transient and permanent provider outcomes', async () => {
    const result = await new MockPushProvider('web_push').sendBatch({
      notificationId: 'fake-notification',
      message: { title: 'Test', body: 'Dry run', ttlSeconds: 60 },
      recipients: [
        { subscriptionId: 'delivered', scenario: 'delivered' },
        { subscriptionId: 'throttle', scenario: 'throttled' },
        { subscriptionId: 'down', scenario: 'unavailable' },
        { subscriptionId: 'bad', scenario: 'permanent_payload_error' },
      ],
    });
    expect(result.results).toEqual([
      {
        subscriptionId: 'delivered',
        status: 'delivered',
        retryable: false,
        code: 'MOCK_DELIVERED',
      },
      {
        subscriptionId: 'throttle',
        status: 'throttled',
        retryable: true,
        code: 'MOCK_THROTTLED',
        retryAfterMs: 30_000,
      },
      { subscriptionId: 'down', status: 'failed', retryable: true, code: 'MOCK_UNAVAILABLE' },
      { subscriptionId: 'bad', status: 'failed', retryable: false, code: 'MOCK_PAYLOAD_INVALID' },
    ]);
  });

  it('encrypts subscription values and verifies short-lived bound event tokens', async () => {
    const cipher = new SensitiveValueCipher(Buffer.alloc(32, 4).toString('base64url'));
    const encrypted = await cipher.encrypt('sensitive-destination');
    expect(encrypted.toString('utf8')).not.toContain('sensitive-destination');
    await expect(cipher.decrypt(encrypted)).resolves.toBe('sensitive-destination');
    const claims = {
      organizationId: 'organization',
      notificationId: 'notification',
      subscriptionId: 'subscription',
      deviceId: 'device',
      expiresAt: 200,
    };
    const token = signNotificationEventToken(claims, 'test-secret-at-least-32-characters');
    expect(verifyNotificationEventToken(token, 'test-secret-at-least-32-characters', 100)).toEqual(
      claims,
    );
    expect(() =>
      verifyNotificationEventToken(token, 'test-secret-at-least-32-characters', 201),
    ).toThrow();
  });
});

describe('notification engine primitives', () => {
  it('enforces terminal states and approval transitions', () => {
    expect(canTransition('draft', 'pending_approval')).toBe(true);
    expect(canTransition('approved', 'draft')).toBe(true);
    expect(canTransition('completed', 'draft')).toBe(false);
    expect(canTransition('cancelled', 'queued')).toBe(false);
  });
  it('applies retry and recipient variance policy', () => {
    expect(retryDelayMs(2)).toBe(5_000);
    expect(retryDelayMs(5)).toBe(600_000);
    expect(retryDelayMs(2, 42_000)).toBe(42_000);
    expect(exceedsRecipientVariance(100_000, 102_001)).toBe(true);
    expect(exceedsRecipientVariance(100_000, 101_999)).toBe(false);
  });
  it('opens the circuit after twenty consecutive failures', () => {
    const circuit = new CircuitBreaker();
    for (let index = 0; index < 20; index += 1) circuit.record(false);
    expect(circuit.isOpen()).toBe(true);
  });

  it('calculates deterministic batch checksums, TTL and all final states', () => {
    const first = notificationBatchChecksum('notification', ['b', 'a', 'a']);
    const second = notificationBatchChecksum('notification', ['a', 'b']);
    expect(first).toBe(second);
    expect(first).toMatch(/^[0-9a-f]{64}$/u);
    expect(isNotificationExpired(new Date(1_000), 5, 6_000)).toBe(true);
    expect(isNotificationExpired(new Date(1_000), 5, 5_999)).toBe(false);
    expect(finalNotificationStatus(4, 0, 4)).toBe('completed');
    expect(finalNotificationStatus(3, 1, 4)).toBe('partially_failed');
    expect(finalNotificationStatus(0, 4, 4)).toBe('failed');
  });
});

describe('Prometheus exposition', () => {
  it('renders deterministic escaped labels and omits non-finite values', () => {
    expect(
      renderPrometheus([
        {
          name: 'pulse_queue_jobs',
          help: 'Queue jobs.',
          type: 'gauge',
          value: 2,
          labels: { state: 'waiting', queue: 'notification."resolve"' },
        },
        {
          name: 'pulse_queue_jobs',
          help: 'Queue jobs.',
          type: 'gauge',
          value: Number.NaN,
        },
      ]),
    ).toBe(
      '# HELP pulse_queue_jobs Queue jobs.\n' +
        '# TYPE pulse_queue_jobs gauge\n' +
        'pulse_queue_jobs{queue="notification.\\"resolve\\"",state="waiting"} 2\n',
    );
  });
});
