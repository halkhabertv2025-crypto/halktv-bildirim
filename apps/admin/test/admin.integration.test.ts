import { describe, expect, it, vi } from 'vitest';
import { AdminApiClient } from '../lib/api-client';

function response(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'x-request-id': 'integration-request' },
  });
}

describe('admin API workflow integration', () => {
  it('preserves idempotency, optimistic-lock and step-up headers across a workflow', async () => {
    const requests: Request[] = [];
    const fetcher = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      requests.push(request);
      if (request.url.endsWith('/notifications')) {
        return Promise.resolve(response(201, { id: 'notification-1', version: 1 }));
      }
      if (request.url.endsWith('/notifications/notification-1')) {
        return Promise.resolve(response(200, { id: 'notification-1', version: 2 }));
      }
      return Promise.resolve(response(202, { status: 'queued' }));
    });
    const client = new AdminApiClient('http://api.example.test', fetcher);
    client.setAccessToken('memory-only-access');

    await client.post('/notifications', { title: 'Test' }, { idempotencyKey: 'create-once' });
    await client.patch(
      '/notifications/notification-1',
      { title: 'Updated' },
      { ifMatchVersion: 1 },
    );
    await client.post(
      '/notifications/notification-1/send',
      { notificationVersion: 2 },
      { idempotencyKey: 'send-once', stepUpToken: 'step-up-once' },
    );

    expect(requests[0]?.headers.get('idempotency-key')).toBe('create-once');
    expect(requests[1]?.headers.get('if-match')).toBe('"version-1"');
    expect(requests[2]?.headers.get('idempotency-key')).toBe('send-once');
    expect(requests[2]?.headers.get('x-step-up-token')).toBe('step-up-once');
    expect(
      requests.every(
        (request) => request.headers.get('authorization') === 'Bearer memory-only-access',
      ),
    ).toBe(true);
  });
});
