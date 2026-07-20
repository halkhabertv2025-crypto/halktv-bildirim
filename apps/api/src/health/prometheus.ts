import { renderPrometheus, type PrometheusSample } from '@pulse/shared';

function record(value: unknown): Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : {};
}

function numeric(source: Readonly<Record<string, unknown>>, key: string): number | undefined {
  const value = source[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function sample(
  name: string,
  help: string,
  type: PrometheusSample['type'],
  value: number | undefined,
  labels?: Readonly<Record<string, string>>,
): PrometheusSample[] {
  return value === undefined ? [] : [{ name, help, type, value, ...(labels ? { labels } : {}) }];
}

export function apiMetricsAsPrometheus(snapshot: Readonly<Record<string, unknown>>): string {
  const api = record(snapshot.api);
  const operational = record(snapshot.operational);
  const readiness = record(snapshot.readiness);
  const checks = record(readiness.checks);
  const environment = typeof snapshot.environment === 'string' ? snapshot.environment : 'unknown';
  const labels = { service: 'api', environment };
  const samples: PrometheusSample[] = [
    ...sample(
      'pulse_api_requests_total',
      'API requests observed by this process.',
      'counter',
      numeric(api, 'requestCount'),
      labels,
    ),
    ...sample(
      'pulse_api_request_errors_total',
      'API responses with status code 400 or greater.',
      'counter',
      numeric(api, 'errorCount'),
      labels,
    ),
    ...sample(
      'pulse_api_request_duration_average_ms',
      'Average API request duration since process start.',
      'gauge',
      numeric(api, 'averageLatencyMs'),
      labels,
    ),
    ...sample(
      'pulse_outbox_backlog',
      'Durable outbox events awaiting publication.',
      'gauge',
      numeric(operational, 'outbox_backlog'),
      labels,
    ),
    ...sample(
      'pulse_dead_letters_unresolved',
      'Unresolved durable dead-letter items.',
      'gauge',
      numeric(operational, 'unresolved_dead_letters'),
      labels,
    ),
    ...sample(
      'pulse_notification_schedule_lag_seconds',
      'Age of the oldest due scheduled notification.',
      'gauge',
      numeric(operational, 'scheduled_lag_seconds'),
      labels,
    ),
    ...sample(
      'pulse_authentication_failures_5m',
      'Authentication rejection security events in the last five minutes.',
      'gauge',
      numeric(operational, 'authentication_failures'),
      labels,
    ),
    ...sample(
      'pulse_provider_request_duration_average_ms_5m',
      'Average provider request duration in the last five minutes.',
      'gauge',
      numeric(operational, 'provider_average_latency_ms'),
      labels,
    ),
    ...sample(
      'pulse_provider_failures_5m',
      'Normalized provider failures in the last five minutes.',
      'gauge',
      numeric(operational, 'provider_normalized_failures'),
      labels,
    ),
    {
      name: 'pulse_service_ready',
      help: 'Whether the service readiness probe currently passes.',
      type: 'gauge',
      value: readiness.status === 'ready' ? 1 : 0,
      labels,
    },
  ];
  for (const [dependency, value] of Object.entries(checks)) {
    samples.push({
      name: 'pulse_dependency_ready',
      help: 'Whether an individual service dependency is ready.',
      type: 'gauge',
      value: record(value).status === 'ok' ? 1 : 0,
      labels: { ...labels, dependency },
    });
  }
  return renderPrometheus(samples);
}
