import { describe, expect, it } from 'vitest';
import { MockPushProvider } from '../src/index.js';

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
});
