import { afterEach, describe, expect, it } from 'vitest';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { bootstrap } from '../src/main.js';
import { createAuthTestConfig } from './auth-test-helpers.js';
import {
  providerConfigurationIsValid,
  providerEnvironmentFor,
  type HealthProbe,
  type ReadinessReport,
} from '../src/health/health.service.js';
import { apiMetricsAsPrometheus } from '../src/health/prometheus.js';
let app: NestFastifyApplication | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});
describe('health', () => {
  const report: ReadinessReport = {
    status: 'ready',
    service: 'api',
    checks: {
      database: { status: 'ok' },
      migrations: { status: 'ok' },
      redis: { status: 'ok' },
      providerConfiguration: { status: 'ok' },
    },
  };
  const healthProbe: HealthProbe = {
    ready: () => Promise.resolve(report),
    metrics: () => Promise.resolve({ status: 'ok' }),
  };

  it('maps local and test runtimes to development provider configuration', () => {
    expect(providerEnvironmentFor('development')).toBe('development');
    expect(providerEnvironmentFor('test')).toBe('development');
    expect(providerEnvironmentFor('staging')).toBe('staging');
    expect(providerEnvironmentFor('production')).toBe('production');
  });

  it('requires complete provider metadata only in real provider mode', () => {
    const incompleteFcm = {
      provider: 'fcm' as const,
      project_identifier: 'development-project',
      public_key: null,
      secret_reference: null,
      config: {},
    };
    expect(providerConfigurationIsValid('mock', [incompleteFcm])).toBe(true);
    expect(providerConfigurationIsValid('real', [])).toBe(false);
    expect(providerConfigurationIsValid('real', [incompleteFcm])).toBe(false);
    expect(
      providerConfigurationIsValid('real', [
        { ...incompleteFcm, secret_reference: 'file:/run/secrets/firebase' },
      ]),
    ).toBe(true);
  });

  it('reports liveness', async () => {
    app = await bootstrap({ config: createAuthTestConfig(), healthProbe });
    await app.init();
    const response = await app.inject({ method: 'GET', url: '/api/v1/health/live' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'ok', service: 'api' });
  });

  it('reports dependency readiness without exposing secrets', async () => {
    app = await bootstrap({ config: createAuthTestConfig(), healthProbe });
    await app.init();
    const response = await app.inject({ method: 'GET', url: '/api/v1/health/ready' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual(report);
    expect(response.body).not.toMatch(/password|token|secret/iu);
  });

  it('returns 503 when a required dependency is unavailable', async () => {
    app = await bootstrap({
      config: createAuthTestConfig(),
      healthProbe: {
        ...healthProbe,
        ready: () =>
          Promise.resolve({
            ...report,
            status: 'not_ready',
            checks: { ...report.checks, redis: { status: 'error', code: 'REDIS_UNAVAILABLE' } },
          }),
      },
    });
    await app.init();
    const response = await app.inject({ method: 'GET', url: '/api/v1/health/ready' });
    expect(response.statusCode).toBe(503);
    expect(response.body).toContain('REDIS_UNAVAILABLE');
  });

  it('exports internal metrics in Prometheus text format without secrets', async () => {
    const snapshot = {
      environment: 'test',
      api: { requestCount: 4, errorCount: 1, averageLatencyMs: 12 },
      readiness: report,
      operational: { outbox_backlog: 2, unresolved_dead_letters: 0 },
    };
    expect(apiMetricsAsPrometheus(snapshot)).toContain('pulse_api_requests_total');
    app = await bootstrap({
      config: createAuthTestConfig(),
      healthProbe: {
        ...healthProbe,
        metrics: () => Promise.resolve(snapshot),
      },
    });
    await app.init();
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/internal/prometheus',
    });

    expect(response.statusCode, response.body).toBe(200);
    expect(response.headers['content-type']).toContain('text/plain');
    expect(response.body).toContain('pulse_api_requests_total');
    expect(response.body).toContain('pulse_outbox_backlog');
    expect(response.body).not.toMatch(/password|token|secret/iu);
  });
});
