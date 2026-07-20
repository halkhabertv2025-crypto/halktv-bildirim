import { identityFingerprint } from './cohort.js';
import type {
  ClassifiedLegacyRecord,
  InventoryReport,
  LegacyRecord,
  MigrationClassification,
  MigrationPlatform,
  ParsedLegacyRecord,
} from './types.js';
import { sha256 } from './security.js';

export interface CompatibilityExpectation {
  readonly browserOrigin?: string;
  readonly serviceWorkerPath?: string;
  readonly serviceWorkerScope?: string;
  readonly oneSignalAppIds?: readonly string[];
}

export function classifyRecord(
  record: LegacyRecord,
  expectation: CompatibilityExpectation = {},
): ClassifiedLegacyRecord {
  const reasons: string[] = [];
  let classification: MigrationClassification;
  if (record.platform === 'web') {
    const subscriptionComplete = Boolean(record.endpoint && record.p256dh && record.auth);
    const workerMatches =
      (!expectation.browserOrigin || record.browserOrigin === expectation.browserOrigin) &&
      (!expectation.serviceWorkerPath ||
        record.serviceWorkerPath === expectation.serviceWorkerPath) &&
      (!expectation.serviceWorkerScope ||
        record.serviceWorkerScope === expectation.serviceWorkerScope);
    if (!subscriptionComplete) {
      classification = 'requires_browser_resubscription';
      reasons.push('WEB_SUBSCRIPTION_INCOMPLETE');
    } else if (!workerMatches) {
      classification = 'requires_browser_resubscription';
      reasons.push('SERVICE_WORKER_ORIGIN_OR_SCOPE_MISMATCH');
    } else if (!record.browserOrigin || !record.serviceWorkerPath || !record.serviceWorkerScope) {
      classification = 'requires_manual_review';
      reasons.push('WEB_COMPATIBILITY_EVIDENCE_INCOMPLETE');
    } else {
      classification = 'directly_reconcilable';
      reasons.push('WEB_CONFIGURATION_COMPATIBLE');
    }
  } else if (!record.token || !record.installationId) {
    classification = 'requires_application_reregistration';
    reasons.push('MOBILE_REGISTRATION_INCOMPLETE');
  } else {
    classification = 'directly_reconcilable';
    reasons.push('MOBILE_TOKEN_IMPORT_COMPATIBLE');
  }
  if (
    expectation.oneSignalAppIds &&
    record.oneSignalAppId &&
    !expectation.oneSignalAppIds.includes(record.oneSignalAppId)
  ) {
    classification = 'requires_manual_review';
    reasons.push('ONESIGNAL_APP_ID_UNEXPECTED');
  }
  const identity =
    record.installationId ?? record.endpoint ?? record.token ?? `record:${record.recordId}`;
  return {
    record,
    classification,
    reasonCodes: reasons,
    identityFingerprint: identityFingerprint(record.organizationId, identity),
    ...(record.externalUserId
      ? { externalUserFingerprint: sha256(`${record.organizationId}:${record.externalUserId}`) }
      : {}),
  };
}

export function buildInventory(
  parsed: readonly ParsedLegacyRecord[],
  checksum: string,
  format: 'json' | 'ndjson' | 'csv',
  expectation: CompatibilityExpectation = {},
): {
  readonly report: InventoryReport;
  readonly classified: readonly ClassifiedLegacyRecord[];
} {
  const classified: ClassifiedLegacyRecord[] = [];
  const seen = new Set<string>();
  let duplicates = 0;
  for (const item of parsed) {
    if (!item.record) continue;
    const result = classifyRecord(item.record, expectation);
    if (seen.has(result.identityFingerprint)) {
      duplicates += 1;
      classified.push({
        ...result,
        classification: 'duplicate',
        reasonCodes: ['DUPLICATE_IDENTITY'],
      });
    } else {
      seen.add(result.identityFingerprint);
      classified.push(result);
    }
  }
  const validRecords = parsed.flatMap((item) => (item.record ? [item.record] : []));
  const organizations = new Set(validRecords.map((record) => record.organizationId));
  const environments = new Set(validRecords.map((record) => record.environment));
  const counts = Object.fromEntries(
    [
      'directly_reconcilable',
      'requires_application_reregistration',
      'requires_browser_resubscription',
      'invalid',
      'duplicate',
      'unsupported',
      'requires_manual_review',
    ].map((name) => [name, 0]),
  ) as Record<MigrationClassification, number>;
  for (const record of classified) counts[record.classification] += 1;
  counts.invalid += parsed.filter((item) => item.errors.length > 0).length;
  const platformCounts: Record<MigrationPlatform, number> = { web: 0, android: 0, ios: 0 };
  for (const record of validRecords) platformCounts[record.platform] += 1;
  return {
    classified,
    report: {
      checksum,
      format,
      organizationId: organizations.size === 1 ? ([...organizations][0] ?? null) : null,
      environment: environments.size === 1 ? ([...environments][0] ?? null) : null,
      oneSignalApplicationIds: unique(
        validRecords.flatMap((record) => record.oneSignalAppId ?? []),
      ),
      totalRecords: parsed.length,
      activeSubscriptions: validRecords.filter((record) => record.active).length,
      externalUserIdentifiers: validRecords.filter((record) => record.externalUserId).length,
      platforms: platformCounts,
      classifications: counts,
      duplicates,
      invalid: counts.invalid,
      localeCoveragePercent: coverage(validRecords, (record) => Boolean(record.locale)),
      timestampCoveragePercent: coverage(validRecords, (record) => Boolean(record.timestamp)),
      appVersions: frequency(validRecords.flatMap((record) => record.appVersion ?? [])),
      browserOrigins: unique(validRecords.flatMap((record) => record.browserOrigin ?? [])),
      serviceWorkers: unique(
        validRecords.flatMap((record) =>
          record.serviceWorkerPath && record.serviceWorkerScope
            ? [`${record.serviceWorkerPath}\u0000${record.serviceWorkerScope}`]
            : [],
        ),
      ).map((value) => {
        const [path = '', scope = ''] = value.split('\u0000');
        return { path, scope };
      }),
      permissionPromptBehaviors: unique(
        validRecords.flatMap((record) => record.permissionPrompt ?? []),
      ),
      mobileSdkMetadata: unique(validRecords.flatMap((record) => record.mobileSdk ?? [])),
      topicCount: new Set(validRecords.flatMap((record) => record.topics)).size,
      segmentCount: new Set(validRecords.flatMap((record) => record.segments)).size,
      tagKeys: unique(validRecords.flatMap((record) => Object.keys(record.tags))),
    },
  };
}

function coverage(records: readonly LegacyRecord[], predicate: (record: LegacyRecord) => boolean) {
  return records.length === 0
    ? 0
    : Number(((records.filter(predicate).length / records.length) * 100).toFixed(2));
}

function unique(values: readonly string[]): readonly string[] {
  return [...new Set(values)].sort();
}

function frequency(values: readonly string[]): Readonly<Record<string, number>> {
  const result: Record<string, number> = {};
  for (const value of values) result[value] = (result[value] ?? 0) + 1;
  return result;
}
