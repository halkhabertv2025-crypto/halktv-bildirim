import { describe, expect, it, vi } from 'vitest';
import { AdminApiClient, ApiError, mapApiError } from '../lib/api-client';

function response(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'x-request-id': 'request-test' },
  });
}

describe('AdminApiClient', () => {
  it('maps structured API errors and request IDs', () => {
    const error = mapApiError(422, {
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Geçersiz alan.',
        requestId: 'request-42',
        details: [{ field: 'title', message: 'zorunlu' }],
      },
    });
    expect(error).toMatchObject({
      status: 422,
      code: 'VALIDATION_ERROR',
      requestId: 'request-42',
      details: [{ field: 'title', message: 'zorunlu' }],
    });
  });

  it('coordinates parallel 401 responses through one refresh', async () => {
    let refreshes = 0;
    let protectedCalls = 0;
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const path = input instanceof Request ? input.url : input.toString();
      if (path.endsWith('/auth/refresh')) {
        refreshes += 1;
        await Promise.resolve();
        return response(200, { accessToken: 'renewed' });
      }
      protectedCalls += 1;
      return protectedCalls <= 2
        ? response(401, { error: { code: 'AUTH_TOKEN_EXPIRED' } })
        : response(200, { ok: true });
    });
    const client = new AdminApiClient('http://api.example.test', fetcher);
    client.setAccessToken('expired');
    const results = await Promise.all([client.get('/one'), client.get('/two')]);
    expect(results).toEqual([{ ok: true }, { ok: true }]);
    expect(refreshes).toBe(1);
  });

  it('does not retry unsafe mutations and prevents step-up token reuse', async () => {
    const fetcher = vi.fn(() => Promise.resolve(response(200, { ok: true })));
    const client = new AdminApiClient('http://api.example.test', fetcher);
    await client.post('/send', {}, { stepUpToken: 'one-use' });
    await expect(client.post('/send', {}, { stepUpToken: 'one-use' })).rejects.toBeInstanceOf(
      ApiError,
    );
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
