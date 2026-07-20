import { createServer, type Server } from 'node:http';
import type { EngineRuntime } from './engine.js';
import { workerMetricsAsPrometheus } from './prometheus.js';

function json(
  response: import('node:http').ServerResponse,
  statusCode: number,
  body: unknown,
): void {
  const payload = JSON.stringify(body);
  response.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
  });
  response.end(payload);
}

function text(
  response: import('node:http').ServerResponse,
  statusCode: number,
  body: string,
): void {
  response.writeHead(statusCode, {
    'content-type': 'text/plain; version=0.0.4; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  });
  response.end(body);
}

export function createHealthServer(runtime: EngineRuntime): Server {
  return createServer((request, response) => {
    if (request.method !== 'GET') {
      json(response, 405, { status: 'method_not_allowed' });
      return;
    }
    if (request.url === '/health/live') {
      json(response, 200, { status: 'ok', service: 'worker' });
      return;
    }
    if (request.url === '/health/ready') {
      void runtime
        .readiness()
        .then((report) => {
          json(response, report.status === 'ready' ? 200 : 503, report);
        })
        .catch(() => {
          json(response, 503, {
            status: 'not_ready',
            service: 'worker',
            code: 'READINESS_CHECK_FAILED',
          });
        });
      return;
    }
    if (request.url === '/internal/metrics') {
      void runtime
        .operationalMetrics()
        .then((metrics) => {
          json(response, 200, metrics);
        })
        .catch(() => {
          json(response, 503, {
            status: 'unavailable',
            service: 'worker',
            code: 'METRICS_UNAVAILABLE',
          });
        });
      return;
    }
    if (request.url === '/internal/prometheus') {
      void runtime
        .operationalMetrics()
        .then((metrics) => {
          text(response, 200, workerMetricsAsPrometheus(metrics));
        })
        .catch(() => {
          text(response, 503, '# pulse metrics unavailable\n');
        });
      return;
    }
    json(response, 404, { status: 'not_found' });
  });
}
