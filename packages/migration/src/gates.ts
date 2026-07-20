import type { GateMetrics, GateThresholds } from './types.js';

export const defaultGateThresholds: GateThresholds = Object.freeze({
  maximumAudienceVariancePercent: 2,
  minimumProviderAcceptanceRate: 95,
  maximumPermanentFailureRate: 2,
  maximumInvalidSubscriptionRate: 5,
  maximumQueueDelaySeconds: 10,
  maximumOutboxLagSeconds: 10,
  maximumWorkerErrorRate: 1,
  maximumApiErrorRate: 1,
  maximumDuplicateDeliveryReports: 0,
  maximumHighCriticalSecurityEvents: 0,
  maximumDeadLetterGrowth: 0,
});

export interface GateResult {
  readonly name: string;
  readonly passed: boolean;
  readonly actual: number;
  readonly threshold: number;
  readonly comparison: 'maximum' | 'minimum';
}

export function evaluateAcceptanceGates(
  metrics: GateMetrics,
  thresholds: GateThresholds = defaultGateThresholds,
): readonly GateResult[] {
  return [
    maximum(
      'audience_count_variance',
      metrics.audienceVariancePercent,
      thresholds.maximumAudienceVariancePercent,
    ),
    minimum(
      'provider_acceptance_rate',
      metrics.providerAcceptanceRate,
      thresholds.minimumProviderAcceptanceRate,
    ),
    maximum(
      'permanent_failure_rate',
      metrics.permanentFailureRate,
      thresholds.maximumPermanentFailureRate,
    ),
    maximum(
      'invalid_subscription_rate',
      metrics.invalidSubscriptionRate,
      thresholds.maximumInvalidSubscriptionRate,
    ),
    maximum('queue_delay', metrics.queueDelaySeconds, thresholds.maximumQueueDelaySeconds),
    maximum('outbox_lag', metrics.outboxLagSeconds, thresholds.maximumOutboxLagSeconds),
    maximum('worker_error_rate', metrics.workerErrorRate, thresholds.maximumWorkerErrorRate),
    maximum('api_error_rate', metrics.apiErrorRate, thresholds.maximumApiErrorRate),
    maximum(
      'duplicate_delivery_reports',
      metrics.duplicateDeliveryReports,
      thresholds.maximumDuplicateDeliveryReports,
    ),
    maximum(
      'security_event_severity',
      metrics.highCriticalSecurityEvents,
      thresholds.maximumHighCriticalSecurityEvents,
    ),
    maximum('dead_letter_growth', metrics.deadLetterGrowth, thresholds.maximumDeadLetterGrowth),
  ];
}

function maximum(name: string, actual: number, threshold: number): GateResult {
  return { name, passed: actual <= threshold, actual, threshold, comparison: 'maximum' };
}

function minimum(name: string, actual: number, threshold: number): GateResult {
  return { name, passed: actual >= threshold, actual, threshold, comparison: 'minimum' };
}

export function acceptancePassed(results: readonly GateResult[]): boolean {
  return results.every((result) => result.passed);
}
