import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHealthServer } from '../src/health-server.js';
import type { EngineRuntime } from '../src/engine.js';

const servers: ReturnType<typeof createHealthServer>[] = [];

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.close(() => {
            resolve();
          });
        }),
    ),
  );
});

describe('worker health server', () => {
  it('separates process liveness from dependency readiness', async () => {
    const runtime = {
      readiness: vi.fn(() =>
        Promise.resolve({
          status: 'not_ready',
          service: 'worker',
          checks: { database: false },
        }),
      ),
      operationalMetrics: vi.fn(() =>
        Promise.resolve({
          service: 'worker',
          processing: { completed: 3, failed: 1, averageDurationMs: 10 },
          queues: [],
        }),
      ),
    } as unknown as EngineRuntime;
    const server = createHealthServer(runtime);
    servers.push(server);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const port = (server.address() as AddressInfo).port;

    const live = await fetch(`http://127.0.0.1:${String(port)}/health/live`);
    const ready = await fetch(`http://127.0.0.1:${String(port)}/health/ready`);
    const metrics = await fetch(`http://127.0.0.1:${String(port)}/internal/prometheus`);
    expect(live.status).toBe(200);
    expect(await live.json()).toEqual({ status: 'ok', service: 'worker' });
    expect(ready.status).toBe(503);
    expect(JSON.stringify(await ready.json())).not.toMatch(/password|token|secret/iu);
    expect(metrics.status).toBe(200);
    expect(metrics.headers.get('content-type')).toContain('text/plain');
    expect(await metrics.text()).toContain('pulse_worker_jobs_completed_total');
  });
});
