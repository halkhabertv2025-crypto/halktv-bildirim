import { createHash } from 'node:crypto';
import type { RoutingMode } from './types.js';

export function identityFingerprint(organizationId: string, identity: string): string {
  return createHash('sha256').update(`${organizationId}:${identity}`).digest('hex');
}

export function cohortBucket(organizationId: string, identity: string): number {
  const digest = createHash('sha256').update(`${organizationId}:${identity}`).digest();
  return digest.readUInt32BE(0) % 100;
}

export type ProviderAssignment = 'legacy_onesignal' | 'new_platform' | 'shadow_only';

export function assignProvider(input: {
  readonly organizationId: string;
  readonly identity: string;
  readonly mode: RoutingMode;
  readonly percentage: number;
  readonly internalTest?: boolean;
  readonly emergencyPaused?: boolean;
}): ProviderAssignment {
  if (input.emergencyPaused || input.mode === 'emergency_rollback') return 'legacy_onesignal';
  if (input.mode === 'legacy_only') return 'legacy_onesignal';
  if (input.mode === 'shadow') return 'shadow_only';
  if (input.mode === 'new_platform_only' || input.internalTest) return 'new_platform';
  return cohortBucket(input.organizationId, input.identity) < input.percentage
    ? 'new_platform'
    : 'legacy_onesignal';
}

export function deduplicationKey(
  organizationId: string,
  logicalNotificationId: string,
  identity: string,
): string {
  return createHash('sha256')
    .update(`${organizationId}:${logicalNotificationId}:${identity}`)
    .digest('hex');
}
