export const environments = ['development', 'staging', 'production'] as const;
export type MigrationEnvironment = (typeof environments)[number];

export const platforms = ['web', 'android', 'ios'] as const;
export type MigrationPlatform = (typeof platforms)[number];

export const classifications = [
  'directly_reconcilable',
  'requires_application_reregistration',
  'requires_browser_resubscription',
  'invalid',
  'duplicate',
  'unsupported',
  'requires_manual_review',
] as const;
export type MigrationClassification = (typeof classifications)[number];

export const routingModes = [
  'legacy_only',
  'shadow',
  'canary',
  'new_platform_only',
  'emergency_rollback',
] as const;
export type RoutingMode = (typeof routingModes)[number];

export const rolloutPercentages = [1, 5, 10, 25, 50, 100] as const;
export type RolloutPercentage = (typeof rolloutPercentages)[number];

export interface LegacyRecord {
  readonly recordId: string;
  readonly organizationId: string;
  readonly environment: MigrationEnvironment;
  readonly platform: MigrationPlatform;
  readonly oneSignalAppId?: string;
  readonly active: boolean;
  readonly token?: string;
  readonly endpoint?: string;
  readonly p256dh?: string;
  readonly auth?: string;
  readonly externalUserId?: string;
  readonly installationId?: string;
  readonly tags: Readonly<Record<string, string | number | boolean>>;
  readonly topics: readonly string[];
  readonly segments: readonly string[];
  readonly browserOrigin?: string;
  readonly serviceWorkerPath?: string;
  readonly serviceWorkerScope?: string;
  readonly permissionPrompt?: 'user_initiated' | 'automatic' | 'unknown';
  readonly mobileSdk?: string;
  readonly appVersion?: string;
  readonly sdkVersion?: string;
  readonly locale?: string;
  readonly timestamp?: string;
  readonly testRecipient: boolean;
}

export interface ParsedLegacyRecord {
  readonly record?: LegacyRecord;
  readonly sourceRecordId: string;
  readonly errors: readonly string[];
  readonly sanitizedExcerpt: Readonly<Record<string, unknown>>;
}

export interface ClassifiedLegacyRecord {
  readonly record: LegacyRecord;
  readonly classification: MigrationClassification;
  readonly reasonCodes: readonly string[];
  readonly identityFingerprint: string;
  readonly externalUserFingerprint?: string;
}

export interface InventoryReport {
  readonly checksum: string;
  readonly format: 'json' | 'ndjson' | 'csv';
  readonly organizationId: string | null;
  readonly environment: MigrationEnvironment | null;
  readonly oneSignalApplicationIds: readonly string[];
  readonly totalRecords: number;
  readonly activeSubscriptions: number;
  readonly externalUserIdentifiers: number;
  readonly platforms: Readonly<Record<MigrationPlatform, number>>;
  readonly classifications: Readonly<Record<MigrationClassification, number>>;
  readonly duplicates: number;
  readonly invalid: number;
  readonly localeCoveragePercent: number;
  readonly timestampCoveragePercent: number;
  readonly appVersions: Readonly<Record<string, number>>;
  readonly browserOrigins: readonly string[];
  readonly serviceWorkers: readonly {
    readonly path: string;
    readonly scope: string;
  }[];
  readonly permissionPromptBehaviors: readonly string[];
  readonly mobileSdkMetadata: readonly string[];
  readonly topicCount: number;
  readonly segmentCount: number;
  readonly tagKeys: readonly string[];
}

export interface GateMetrics {
  readonly audienceVariancePercent: number;
  readonly providerAcceptanceRate: number;
  readonly permanentFailureRate: number;
  readonly invalidSubscriptionRate: number;
  readonly queueDelaySeconds: number;
  readonly outboxLagSeconds: number;
  readonly workerErrorRate: number;
  readonly apiErrorRate: number;
  readonly duplicateDeliveryReports: number;
  readonly highCriticalSecurityEvents: number;
  readonly deadLetterGrowth: number;
}

export interface GateThresholds {
  readonly maximumAudienceVariancePercent: number;
  readonly minimumProviderAcceptanceRate: number;
  readonly maximumPermanentFailureRate: number;
  readonly maximumInvalidSubscriptionRate: number;
  readonly maximumQueueDelaySeconds: number;
  readonly maximumOutboxLagSeconds: number;
  readonly maximumWorkerErrorRate: number;
  readonly maximumApiErrorRate: number;
  readonly maximumDuplicateDeliveryReports: number;
  readonly maximumHighCriticalSecurityEvents: number;
  readonly maximumDeadLetterGrowth: number;
}
