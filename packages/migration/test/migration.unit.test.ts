import { fileURLToPath } from 'node:url';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  acceptancePassed,
  assignProvider,
  buildInventory,
  classifyRecord,
  cohortBucket,
  deduplicationKey,
  defaultGateThresholds,
  evaluateAcceptanceGates,
  identityFingerprint,
  parseArguments,
  parseExportFile,
  parseRecord,
  readinessSnapshot,
  redactSensitive,
  sha256,
} from '../src/index.js';

const fixture = fileURLToPath(new URL('./fixtures/synthetic-export.json', import.meta.url));

describe('migration inventory', () => {
  it('validates a strict synthetic export and computes a deterministic checksum', async () => {
    const first = await parseExportFile(fixture);
    const second = await parseExportFile(fixture);
    expect(first.checksum).toMatch(/^[0-9a-f]{64}$/u);
    expect(second.checksum).toBe(first.checksum);
    expect(first.records.every((record) => record.errors.length === 0)).toBe(true);
  });

  it('parses strict NDJSON and CSV inputs', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'pulse-format-'));
    const base = {
      record_id: 'format-001',
      organization_id: '11111111-1111-4111-8111-111111111111',
      environment: 'staging',
      platform: 'android',
      token: 'synthetic_mobile_token_0001',
      installation_id: 'synthetic-installation-format',
      tags: {},
      topics: [],
      segments: [],
    };
    try {
      const ndjson = join(directory, 'export.ndjson');
      const csv = join(directory, 'export.csv');
      await writeFile(ndjson, `${JSON.stringify(base)}\n`);
      await writeFile(
        csv,
        [
          'record_id,organization_id,environment,platform,token,installation_id,tags,topics,segments',
          'format-001,11111111-1111-4111-8111-111111111111,staging,android,synthetic_mobile_token_0001,synthetic-installation-format,"{}","[]","[]"',
        ].join('\n'),
      );
      expect((await parseExportFile(ndjson)).records[0]?.errors).toEqual([]);
      expect((await parseExportFile(csv)).records[0]?.errors).toEqual([]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('classifies web subscriptions only when origin and worker evidence match', async () => {
    const parsed = await parseExportFile(fixture);
    const inventory = buildInventory(parsed.records, parsed.checksum, parsed.format, {
      browserOrigin: 'https://www.example.test',
      serviceWorkerPath: '/push-service-worker.js',
      serviceWorkerScope: '/',
    });
    expect(inventory.report.classifications.directly_reconcilable).toBe(2);
    const web = parsed.records[1]?.record;
    expect(web).toBeDefined();
    if (!web) return;
    expect(
      classifyRecord(web, {
        browserOrigin: 'https://different.example.test',
        serviceWorkerPath: '/push-service-worker.js',
        serviceWorkerScope: '/',
      }).classification,
    ).toBe('requires_browser_resubscription');
  });

  it('rejects unknown columns, malformed endpoints, and missing scope fields', () => {
    const invalid = {
      record_id: 'bad',
      organization_id: 'not-a-uuid',
      environment: 'invalid',
      platform: 'desktop',
      endpoint: 'http://unsafe.example.test',
      unknown: true,
    };
    const result = parseRecord(invalid, 0, true);
    expect(result.errors).toEqual(
      expect.arrayContaining([
        'UNKNOWN_COLUMN:unknown',
        'ORGANIZATION_ID_INVALID',
        'ENVIRONMENT_INVALID',
        'PLATFORM_INVALID',
        'ENDPOINT_MALFORMED',
      ]),
    );
  });
});

describe('routing safeguards', () => {
  it('keeps stable cohort and deduplication assignments', () => {
    const organization = '11111111-1111-4111-8111-111111111111';
    expect(cohortBucket(organization, 'installation-1')).toBe(
      cohortBucket(organization, 'installation-1'),
    );
    expect(identityFingerprint(organization, 'installation-1')).toHaveLength(64);
    expect(deduplicationKey(organization, crypto.randomUUID(), 'installation-1')).toHaveLength(64);
  });

  it('never routes shadow or emergency mode to the new provider', () => {
    const base = {
      organizationId: '11111111-1111-4111-8111-111111111111',
      identity: 'synthetic-installation',
      percentage: 100,
    };
    expect(assignProvider({ ...base, mode: 'shadow' })).toBe('shadow_only');
    expect(assignProvider({ ...base, mode: 'emergency_rollback' })).toBe('legacy_onesignal');
    expect(assignProvider({ ...base, mode: 'canary', internalTest: true })).toBe('new_platform');
  });

  it('fails acceptance when any guarded metric breaches a threshold', () => {
    const results = evaluateAcceptanceGates({
      audienceVariancePercent: 0,
      providerAcceptanceRate: 99,
      permanentFailureRate: 0,
      invalidSubscriptionRate: 0,
      queueDelaySeconds: 1,
      outboxLagSeconds: 1,
      workerErrorRate: 0,
      apiErrorRate: 0,
      duplicateDeliveryReports: 1,
      highCriticalSecurityEvents: 0,
      deadLetterGrowth: 0,
    });
    expect(acceptancePassed(results)).toBe(false);
    expect(results.find((result) => result.name === 'duplicate_delivery_reports')?.passed).toBe(
      false,
    );
    expect(defaultGateThresholds.maximumDuplicateDeliveryReports).toBe(0);
  });
});

describe('sensitive output controls', () => {
  it('redacts nested token, endpoint, auth and secret fields', () => {
    expect(
      redactSensitive({
        token: 'synthetic',
        nested: { endpoint: 'https://push.example.test/value', safe: 'visible' },
        authorization: 'synthetic',
      }),
    ).toEqual({
      token: '[REDACTED]',
      nested: { endpoint: '[REDACTED]', safe: 'visible' },
      authorization: '[REDACTED]',
    });
  });

  it('parses guarded CLI options without exposing their values', () => {
    expect(
      parseArguments(['migration', 'import', '--input', fixture, '--chunk-size=10']),
    ).toMatchObject({
      positional: ['migration', 'import'],
      options: { input: fixture, 'chunk-size': '10' },
    });
    expect(sha256('synthetic')).toHaveLength(64);
  });

  it('marks readiness unhealthy when a required gate fails', () => {
    expect(
      readinessSnapshot([
        { name: 'database', required: true, passed: true, detail: 'ok' },
        { name: 'backup', required: true, passed: false, detail: 'missing' },
      ]).healthy,
    ).toBe(false);
  });
});
