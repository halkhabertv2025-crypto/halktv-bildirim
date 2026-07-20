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

function appendGauge(
  samples: PrometheusSample[],
  name: string,
  help: string,
  value: number | undefined,
  labels: Readonly<Record<string, string>>,
): void {
  if (value !== undefined) samples.push({ name, help, type: 'gauge', value, labels });
}

export function workerMetricsAsPrometheus(snapshot: Readonly<Record<string, unknown>>): string {
  const processing = record(snapshot.processing);
  const operational = record(snapshot.operational);
  const labels = { service: 'worker' };
  const samples: PrometheusSample[] = [];
  const completed = numeric(processing, 'completed');
  const failed = numeric(processing, 'failed');
  if (completed !== undefined) {
    samples.push({
      name: 'pulse_worker_jobs_completed_total',
      help: 'Worker jobs completed by this process.',
      type: 'counter',
      value: completed,
      labels,
    });
  }
  if (failed !== undefined) {
    samples.push({
      name: 'pulse_worker_jobs_failed_total',
      help: 'Worker jobs failed in this process.',
      type: 'counter',
      value: failed,
      labels,
    });
  }
  appendGauge(
    samples,
    'pulse_worker_job_duration_average_ms',
    'Average worker job duration since process start.',
    numeric(processing, 'averageDurationMs'),
    labels,
  );
  appendGauge(
    samples,
    'pulse_outbox_backlog',
    'Durable outbox events awaiting publication.',
    numeric(operational, 'outbox_backlog'),
    labels,
  );
  appendGauge(
    samples,
    'pulse_dead_letters_unresolved',
    'Unresolved durable dead-letter items.',
    numeric(operational, 'unresolved_dead_letters'),
    labels,
  );
  appendGauge(
    samples,
    'pulse_notification_schedule_lag_seconds',
    'Age of the oldest due scheduled notification.',
    numeric(operational, 'scheduled_lag_seconds'),
    labels,
  );
  appendGauge(
    samples,
    'pulse_provider_request_duration_average_ms_5m',
    'Average provider request duration in the last five minutes.',
    numeric(operational, 'provider_average_latency_ms'),
    labels,
  );
  appendGauge(
    samples,
    'pulse_provider_failures_5m',
    'Normalized provider failures in the last five minutes.',
    numeric(operational, 'provider_normalized_failures'),
    labels,
  );
  if (Array.isArray(snapshot.queues)) {
    for (const queueValue of snapshot.queues) {
      const queue = record(queueValue);
      if (typeof queue.name !== 'string') continue;
      const counts = record(queue.counts);
      for (const state of ['waiting', 'active', 'delayed', 'failed']) {
        appendGauge(
          samples,
          'pulse_queue_jobs',
          'BullMQ jobs by queue and state.',
          numeric(counts, state),
          { ...labels, queue: queue.name, state },
        );
      }
    }
  }
  return renderPrometheus(samples);
}
