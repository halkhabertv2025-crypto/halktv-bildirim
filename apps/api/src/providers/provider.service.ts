import { isIP } from 'node:net';
import { Inject, Injectable } from '@nestjs/common';
import {
  canonicalFingerprint,
  SensitiveValueCipher,
  verifyNotificationEventToken,
} from '@pulse/shared';
import type { PoolClient } from 'pg';
import { DatabaseService } from '../auth/database.service.js';
import { RateLimitService } from '../auth/rate-limit.service.js';
import {
  APP_CONFIG,
  AuthError,
  type AuthConfig,
  type PermissionContext,
  type RequestMetadata,
} from '../auth/auth.types.js';
import {
  NotificationError,
  decodeCursor,
  encodeCursor,
} from '../notifications/notification.types.js';
import type {
  DevicePatchInput,
  DeviceRegistrationInput,
  EventIngestionInput,
} from './provider.types.js';
import { validateWebPushEndpoint, validateWebPushKey } from './provider.types.js';

interface OrganizationRow {
  readonly id: string;
}

function sanitizeEventIp(value: string | null | undefined): string | null {
  if (!value || isIP(value) === 0) return null;
  if (isIP(value) === 4) {
    const octets = value.split('.');
    return `${octets.slice(0, 3).join('.')}.0`;
  }
  return '::';
}

interface DeviceRow {
  readonly id: string;
  readonly organization_id: string;
  readonly platform: 'web' | 'android' | 'ios';
  readonly environment: 'development' | 'staging' | 'production';
  readonly installation_id: string;
  readonly first_seen_at: Date;
  readonly last_seen_at: Date;
  readonly external_user_id: string | null;
}

function actorColumns(actor: PermissionContext): {
  readonly actorUserId: string | null;
  readonly actorApiKeyId: string | null;
  readonly actorType: 'user' | 'api_key';
} {
  return actor.actorType === 'user'
    ? { actorUserId: actor.userId, actorApiKeyId: null, actorType: 'user' }
    : { actorUserId: null, actorApiKeyId: actor.apiKeyId, actorType: 'api_key' };
}

@Injectable()
export class DeviceService {
  private readonly cipher: SensitiveValueCipher;

  public constructor(
    private readonly database: DatabaseService,
    private readonly rateLimits: RateLimitService,
    @Inject(APP_CONFIG) private readonly config: AuthConfig,
  ) {
    this.cipher = new SensitiveValueCipher(config.SUBSCRIPTION_ENCRYPTION_KEY);
  }

  public async register(input: DeviceRegistrationInput, request: RequestMetadata) {
    await this.rateLimits.consumeSdkAttempt(
      'device-register',
      request.ipAddress ?? 'unknown',
      this.config.SDK_EVENT_RATE_LIMIT_MAX,
    );
    if (input.platform === 'web') {
      validateWebPushEndpoint(input.push.subscription.endpoint);
      validateWebPushKey(input.push.subscription.keys.p256dh, 'p256dh');
      validateWebPushKey(input.push.subscription.keys.auth, 'auth');
    }
    return this.database.transaction(async (client) => {
      const organizationId = await this.organizationId(client);
      const provider = input.platform === 'web' ? 'web_push' : 'fcm';
      const providerConfig = await client.query<{ id: string }>(
        `SELECT id FROM provider_configs
          WHERE organization_id=$1 AND provider=$2 AND environment=$3
            AND enabled AND deleted_at IS NULL`,
        [organizationId, provider, input.environment],
      );
      const providerConfigId = providerConfig.rows[0]?.id;
      if (!providerConfigId) {
        throw new NotificationError(
          'PROVIDER_UNAVAILABLE',
          409,
          'Enabled provider configuration is unavailable for this environment.',
        );
      }
      const externalUserId = input.externalUserId
        ? await this.upsertExternalUser(client, organizationId, input.externalUserId)
        : null;
      const device = await this.upsertDevice(
        client,
        organizationId,
        input,
        externalUserId,
        request,
      );
      const subscriptionId =
        input.platform === 'web'
          ? await this.upsertWebSubscription(
              client,
              organizationId,
              device.id,
              providerConfigId,
              input,
            )
          : await this.upsertMobileSubscription(
              client,
              organizationId,
              device.id,
              providerConfigId,
              input,
            );
      const topics = await this.replaceTopics(client, organizationId, device.id, input.topicSlugs);
      await client.query(
        `INSERT INTO audit_logs
          (organization_id,actor_type,action,resource_type,resource_id,request_id,
           ip_address,user_agent,metadata)
         VALUES($1,'system','subscription.reconciled','push_subscription',$2,$3,$4,$5,$6::jsonb)`,
        [
          organizationId,
          subscriptionId,
          request.requestId,
          request.ipAddress,
          request.userAgent?.slice(0, 1024) ?? null,
          JSON.stringify({
            deviceId: device.id,
            platform: input.platform,
            environment: input.environment,
          }),
        ],
      );
      return { deviceId: device.id, subscriptionId, status: 'active' as const, topics };
    });
  }

  public async patch(deviceId: string, input: DevicePatchInput, actor: PermissionContext) {
    const externalUserId =
      input.externalUserId === undefined
        ? undefined
        : input.externalUserId === null
          ? null
          : await this.database
              .query<{ id: string }>(
                `SELECT id FROM external_users
                  WHERE organization_id=$1 AND external_id=$2 AND deleted_at IS NULL`,
                [actor.organizationId, input.externalUserId],
              )
              .then((result) => result.rows[0]?.id ?? null);
    const result = await this.database.query<DeviceRow>(
      `UPDATE devices SET
         external_user_id=COALESCE($3::uuid,external_user_id),
         app_version=COALESCE($4,app_version),sdk_version=COALESCE($5,sdk_version),
         os_name=COALESCE($6,os_name),os_version=COALESCE($7,os_version),
         browser_name=COALESCE($8,browser_name),browser_version=COALESCE($9,browser_version),
         device_model=COALESCE($10,device_model),locale=COALESCE($11,locale),
         timezone=COALESCE($12,timezone),last_seen_at=now()
       WHERE id=$1 AND organization_id=$2 AND deleted_at IS NULL
       RETURNING id,organization_id,platform,environment,installation_id,first_seen_at,
                 last_seen_at,external_user_id`,
      [
        deviceId,
        actor.organizationId,
        externalUserId ?? null,
        input.appVersion ?? null,
        input.sdkVersion ?? null,
        input.osName ?? null,
        input.osVersion ?? null,
        input.browserName ?? null,
        input.browserVersion ?? null,
        input.deviceModel ?? null,
        input.locale ?? null,
        input.timezone ?? null,
      ],
    );
    if (!result.rows[0]) throw new NotificationError('DEVICE_NOT_FOUND', 404, 'Device not found.');
    if (input.externalUserId === null) {
      await this.database.query(
        'UPDATE devices SET external_user_id=NULL WHERE id=$1 AND organization_id=$2',
        [deviceId, actor.organizationId],
      );
    }
    const sanitized = this.sanitizeDevice(result.rows[0]);
    return input.externalUserId === null ? { ...sanitized, externalUserId: null } : sanitized;
  }

  public async heartbeat(deviceId: string, request: RequestMetadata) {
    await this.rateLimits.consumeSdkAttempt(
      'heartbeat',
      request.ipAddress ?? deviceId,
      this.config.SDK_EVENT_RATE_LIMIT_MAX,
    );
    const result = await this.database.query<{ id: string; last_seen_at: Date }>(
      `UPDATE devices SET last_seen_at=now(),ip_address=$2,user_agent=$3
        WHERE id=$1 AND deleted_at IS NULL RETURNING id,last_seen_at`,
      [deviceId, request.ipAddress, request.userAgent?.slice(0, 1024) ?? null],
    );
    if (!result.rows[0]) throw new NotificationError('DEVICE_NOT_FOUND', 404, 'Device not found.');
    return { deviceId, lastSeenAt: result.rows[0].last_seen_at };
  }

  public async unsubscribe(deviceId: string, request: RequestMetadata) {
    await this.rateLimits.consumeSdkAttempt(
      'unsubscribe',
      request.ipAddress ?? deviceId,
      this.config.SDK_EVENT_RATE_LIMIT_MAX,
    );
    const result = await this.database.query<{ id: string }>(
      `UPDATE push_subscriptions SET status='unsubscribed',unsubscribed_at=now(),updated_at=now()
        WHERE device_id=$1 AND status='active' AND deleted_at IS NULL RETURNING id`,
      [deviceId],
    );
    return { deviceId, deactivated: result.rowCount ?? 0 };
  }

  public async list(actor: PermissionContext, query: Readonly<Record<string, string | undefined>>) {
    const limit = Math.min(Math.max(Number(query.limit ?? 50), 1), 100);
    const cursor = decodeCursor(query.cursor);
    const result = await this.database.query<DeviceRow>(
      `SELECT id,organization_id,platform,environment,installation_id,first_seen_at,
              last_seen_at,external_user_id
         FROM devices
        WHERE organization_id=$1 AND deleted_at IS NULL
          AND ($2::platform_type IS NULL OR platform=$2)
          AND ($3::timestamptz IS NULL OR (first_seen_at,id)<($3,$4::uuid))
        ORDER BY first_seen_at DESC,id DESC LIMIT $5`,
      [
        actor.organizationId,
        query.platform ?? null,
        cursor?.createdAt ?? null,
        cursor?.id ?? null,
        limit + 1,
      ],
    );
    const hasMore = result.rows.length > limit;
    const rows = result.rows.slice(0, limit);
    const last = rows.at(-1);
    return {
      data: rows.map((row) => this.sanitizeDevice(row)),
      nextCursor:
        hasMore && last ? encodeCursor({ createdAt: last.first_seen_at, id: last.id }) : null,
    };
  }

  public async get(deviceId: string, actor: PermissionContext) {
    const device = await this.database.query<DeviceRow>(
      `SELECT id,organization_id,platform,environment,installation_id,first_seen_at,
              last_seen_at,external_user_id
         FROM devices WHERE id=$1 AND organization_id=$2 AND deleted_at IS NULL`,
      [deviceId, actor.organizationId],
    );
    const row = device.rows[0];
    if (!row) throw new NotificationError('DEVICE_NOT_FOUND', 404, 'Device not found.');
    const subscriptions = await this.database.query<{
      id: string;
      platform: string;
      status: string;
      subscribed_at: Date;
      last_validated_at: Date | null;
    }>(
      `SELECT id,platform,status,subscribed_at,last_validated_at
         FROM push_subscriptions WHERE device_id=$1 AND deleted_at IS NULL
         ORDER BY subscribed_at DESC`,
      [deviceId],
    );
    return { ...this.sanitizeDevice(row), subscriptions: subscriptions.rows };
  }

  public async listSubscriptions(actor: PermissionContext) {
    const result = await this.database.query<{
      id: string;
      device_id: string;
      provider_config_id: string;
      platform: string;
      status: string;
      subscribed_at: Date;
      last_validated_at: Date | null;
      last_success_at: Date | null;
      failure_count: number;
    }>(
      `SELECT id,device_id,provider_config_id,platform,status,subscribed_at,
              last_validated_at,last_success_at,failure_count
         FROM push_subscriptions
        WHERE organization_id=$1 AND deleted_at IS NULL
        ORDER BY created_at DESC LIMIT 100`,
      [actor.organizationId],
    );
    return { data: result.rows };
  }

  public async getSubscription(subscriptionId: string, actor: PermissionContext) {
    const result = await this.database.query<{
      id: string;
      device_id: string;
      provider_config_id: string;
      platform: string;
      status: string;
      subscribed_at: Date;
      unsubscribed_at: Date | null;
      last_validated_at: Date | null;
      last_success_at: Date | null;
      last_failure_at: Date | null;
      failure_count: number;
      invalid_reason: string | null;
    }>(
      `SELECT id,device_id,provider_config_id,platform,status,subscribed_at,unsubscribed_at,
              last_validated_at,last_success_at,last_failure_at,failure_count,invalid_reason
         FROM push_subscriptions
        WHERE id=$1 AND organization_id=$2 AND deleted_at IS NULL`,
      [subscriptionId, actor.organizationId],
    );
    const row = result.rows[0];
    if (!row) throw new NotificationError('SUBSCRIPTION_NOT_FOUND', 404, 'Subscription not found.');
    return row;
  }

  public async validateSubscription(subscriptionId: string, actor: PermissionContext) {
    const result = await this.database.query<{
      id: string;
      status: string;
      last_validated_at: Date;
    }>(
      `UPDATE push_subscriptions SET last_validated_at=now(),updated_at=now()
        WHERE id=$1 AND organization_id=$2 AND deleted_at IS NULL
        RETURNING id,status,last_validated_at`,
      [subscriptionId, actor.organizationId],
    );
    if (!result.rows[0])
      throw new NotificationError('SUBSCRIPTION_NOT_FOUND', 404, 'Subscription not found.');
    return result.rows[0];
  }

  public async deactivateSubscription(subscriptionId: string, actor: PermissionContext) {
    const result = await this.database.query<{ id: string }>(
      `UPDATE push_subscriptions
          SET status='unsubscribed',unsubscribed_at=now(),updated_at=now()
        WHERE id=$1 AND organization_id=$2 AND deleted_at IS NULL RETURNING id`,
      [subscriptionId, actor.organizationId],
    );
    if (!result.rows[0])
      throw new NotificationError('SUBSCRIPTION_NOT_FOUND', 404, 'Subscription not found.');
    return { subscriptionId, status: 'unsubscribed' as const };
  }

  public async updateTopicsByInstallation(
    installationId: string,
    topicSlugs: readonly string[],
    request: RequestMetadata,
  ) {
    await this.rateLimits.consumeSdkAttempt(
      'topics',
      request.ipAddress ?? installationId,
      this.config.SDK_EVENT_RATE_LIMIT_MAX,
    );
    return this.database.transaction(async (client) => {
      const organizationId = await this.organizationId(client);
      const device = await client.query<{ id: string }>(
        `SELECT id FROM devices
          WHERE organization_id=$1 AND installation_id=$2 AND deleted_at IS NULL`,
        [organizationId, installationId],
      );
      const deviceId = device.rows[0]?.id;
      if (!deviceId) throw new NotificationError('DEVICE_NOT_FOUND', 404, 'Device not found.');
      const topics = await this.replaceTopics(client, organizationId, deviceId, topicSlugs);
      return { installationId, topics };
    });
  }

  public async migrationState(
    installationId: string,
    environment: 'development' | 'staging' | 'production',
  ) {
    const result = await this.database.query<{
      mode: 'legacy_only' | 'shadow' | 'canary' | 'new_platform_only' | 'emergency_rollback';
      cohort_percentage: number;
      classification:
        | 'directly_reconcilable'
        | 'requires_browser_resubscription'
        | 'requires_manual_review'
        | null;
      permission: string | null;
    }>(
      `SELECT
         COALESCE(rc.mode,'legacy_only'::migration_routing_mode) mode,
         COALESCE(rc.canary_percentage,0)::int cohort_percentage,
         CASE
           WHEN mr.classification='directly_reconcilable'
             THEN 'directly_reconcilable'
           WHEN mr.classification='requires_browser_resubscription'
             THEN 'requires_browser_resubscription'
           ELSE 'requires_manual_review'
         END classification,
         ps.permission
       FROM organizations o
       LEFT JOIN devices d
         ON d.organization_id=o.id AND d.installation_id=$2
        AND d.environment=$3 AND d.deleted_at IS NULL
       LEFT JOIN push_subscriptions ps
         ON ps.device_id=d.id AND ps.platform='web' AND ps.deleted_at IS NULL
       LEFT JOIN migration_routing_configs rc
         ON rc.organization_id=o.id AND rc.environment=$3
       LEFT JOIN migration_records mr
         ON mr.organization_id=o.id AND mr.environment=$3
        AND mr.identity_fingerprint=
          encode(digest(o.id::text || ':' || $2,'sha256'),'hex')
       WHERE o.slug=$1 AND o.status='active' AND o.deleted_at IS NULL
       ORDER BY mr.updated_at DESC NULLS LAST,ps.updated_at DESC NULLS LAST
       LIMIT 1`,
      [this.config.SDK_ORGANIZATION_SLUG, installationId, environment],
    );
    const row = result.rows[0];
    const compatibility = row?.classification ?? 'requires_manual_review';
    return {
      mode: row?.mode ?? 'legacy_only',
      cohortPercentage: row?.cohort_percentage ?? 0,
      compatibility,
      requiresResubscription: compatibility === 'requires_browser_resubscription',
      softPromptAllowed: row?.permission !== 'denied',
    };
  }

  private async organizationId(client: PoolClient): Promise<string> {
    const result = await client.query<OrganizationRow>(
      `SELECT id FROM organizations
        WHERE slug=$1 AND status='active' AND deleted_at IS NULL`,
      [this.config.SDK_ORGANIZATION_SLUG],
    );
    const id = result.rows[0]?.id;
    if (!id) throw new NotificationError('ORGANIZATION_UNAVAILABLE', 503, 'SDK is unavailable.');
    return id;
  }

  private async upsertExternalUser(
    client: PoolClient,
    organizationId: string,
    externalId: string,
  ): Promise<string> {
    const result = await client.query<{ id: string }>(
      `INSERT INTO external_users(organization_id,external_id,last_seen_at)
       VALUES($1,$2,now())
       ON CONFLICT(organization_id,external_id) WHERE deleted_at IS NULL
       DO UPDATE SET last_seen_at=now(),updated_at=now()
       RETURNING id`,
      [organizationId, externalId],
    );
    return String(result.rows[0]?.id);
  }

  private async upsertDevice(
    client: PoolClient,
    organizationId: string,
    input: DeviceRegistrationInput,
    externalUserId: string | null,
    request: RequestMetadata,
  ): Promise<DeviceRow> {
    const existing = await client.query<DeviceRow>(
      `SELECT id,organization_id,platform,environment,installation_id,first_seen_at,
              last_seen_at,external_user_id
         FROM devices
        WHERE organization_id=$1 AND installation_id=$2 AND deleted_at IS NULL FOR UPDATE`,
      [organizationId, input.installationId],
    );
    const current = existing.rows[0];
    if (
      current &&
      (current.platform !== input.platform || current.environment !== input.environment)
    ) {
      throw new NotificationError(
        'INSTALLATION_CONFLICT',
        409,
        'Installation platform or environment cannot be changed.',
      );
    }
    const values = input.device;
    const result = await client.query<DeviceRow>(
      `INSERT INTO devices
        (organization_id,external_user_id,platform,environment,installation_id,
         app_version,sdk_version,os_name,os_version,browser_name,browser_version,
         device_model,locale,timezone,ip_address,user_agent,first_seen_at,last_seen_at)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,now(),now())
       ON CONFLICT(organization_id,installation_id) WHERE deleted_at IS NULL
       DO UPDATE SET external_user_id=EXCLUDED.external_user_id,
         app_version=COALESCE(EXCLUDED.app_version,devices.app_version),
         sdk_version=COALESCE(EXCLUDED.sdk_version,devices.sdk_version),
         os_name=COALESCE(EXCLUDED.os_name,devices.os_name),
         os_version=COALESCE(EXCLUDED.os_version,devices.os_version),
         browser_name=COALESCE(EXCLUDED.browser_name,devices.browser_name),
         browser_version=COALESCE(EXCLUDED.browser_version,devices.browser_version),
         device_model=COALESCE(EXCLUDED.device_model,devices.device_model),
         locale=COALESCE(EXCLUDED.locale,devices.locale),
         timezone=COALESCE(EXCLUDED.timezone,devices.timezone),
         ip_address=EXCLUDED.ip_address,user_agent=EXCLUDED.user_agent,last_seen_at=now()
       RETURNING id,organization_id,platform,environment,installation_id,first_seen_at,
                 last_seen_at,external_user_id`,
      [
        organizationId,
        externalUserId,
        input.platform,
        input.environment,
        input.installationId,
        values.appVersion ?? null,
        values.sdkVersion ?? null,
        values.osName ?? null,
        values.osVersion ?? null,
        values.browserName ?? null,
        values.browserVersion ?? null,
        values.deviceModel ?? null,
        values.locale ?? null,
        values.timezone ?? null,
        request.ipAddress,
        request.userAgent?.slice(0, 1024) ?? null,
      ],
    );
    const row = result.rows[0];
    if (!row) throw new Error('Device reconciliation failed.');
    return row;
  }

  private async upsertMobileSubscription(
    client: PoolClient,
    organizationId: string,
    deviceId: string,
    providerConfigId: string,
    input: Extract<DeviceRegistrationInput, { platform: 'android' | 'ios' }>,
  ): Promise<string> {
    const fingerprint = canonicalFingerprint(input.push.token);
    const ciphertext = await this.cipher.encrypt(input.push.token.trim());
    await client.query(
      `UPDATE push_subscriptions
          SET status='unsubscribed',unsubscribed_at=now(),updated_at=now()
        WHERE device_id=$1 AND provider_config_id=$2 AND status='active'
          AND token_fingerprint IS DISTINCT FROM $3 AND deleted_at IS NULL`,
      [deviceId, providerConfigId, fingerprint],
    );
    const result = await client.query<{ id: string }>(
      `INSERT INTO push_subscriptions
        (organization_id,device_id,provider_config_id,platform,status,
         token_fingerprint,token_ciphertext,permission,subscribed_at)
       VALUES($1,$2,$3,$4,'active',$5,$6,'granted',now())
       ON CONFLICT(organization_id,provider_config_id,token_fingerprint)
         WHERE token_fingerprint IS NOT NULL AND deleted_at IS NULL
       DO UPDATE SET device_id=EXCLUDED.device_id,platform=EXCLUDED.platform,
         status='active',token_ciphertext=EXCLUDED.token_ciphertext,
         permission='granted',unsubscribed_at=NULL,invalid_reason=NULL,updated_at=now()
       RETURNING id`,
      [organizationId, deviceId, providerConfigId, input.platform, fingerprint, ciphertext],
    );
    return String(result.rows[0]?.id);
  }

  private async upsertWebSubscription(
    client: PoolClient,
    organizationId: string,
    deviceId: string,
    providerConfigId: string,
    input: Extract<DeviceRegistrationInput, { platform: 'web' }>,
  ): Promise<string> {
    const subscription = input.push.subscription;
    const fingerprint = canonicalFingerprint(subscription.endpoint);
    const endpoint = (await this.cipher.encrypt(subscription.endpoint.trim())).toString('utf8');
    const p256dh = (await this.cipher.encrypt(subscription.keys.p256dh)).toString('utf8');
    const auth = (await this.cipher.encrypt(subscription.keys.auth)).toString('utf8');
    await client.query(
      `UPDATE push_subscriptions
          SET status='unsubscribed',unsubscribed_at=now(),updated_at=now()
        WHERE device_id=$1 AND provider_config_id=$2 AND status='active'
          AND endpoint_fingerprint IS DISTINCT FROM $3 AND deleted_at IS NULL`,
      [deviceId, providerConfigId, fingerprint],
    );
    const result = await client.query<{ id: string }>(
      `INSERT INTO push_subscriptions
        (organization_id,device_id,provider_config_id,platform,status,endpoint,
         endpoint_fingerprint,p256dh_key,auth_key,permission,subscribed_at)
       VALUES($1,$2,$3,'web','active',$4,$5,$6,$7,'granted',now())
       ON CONFLICT(organization_id,provider_config_id,endpoint_fingerprint)
         WHERE endpoint_fingerprint IS NOT NULL AND deleted_at IS NULL
       DO UPDATE SET device_id=EXCLUDED.device_id,status='active',endpoint=EXCLUDED.endpoint,
         p256dh_key=EXCLUDED.p256dh_key,auth_key=EXCLUDED.auth_key,permission='granted',
         unsubscribed_at=NULL,invalid_reason=NULL,updated_at=now()
       RETURNING id`,
      [organizationId, deviceId, providerConfigId, endpoint, fingerprint, p256dh, auth],
    );
    return String(result.rows[0]?.id);
  }

  private async replaceTopics(
    client: PoolClient,
    organizationId: string,
    deviceId: string,
    topicSlugs: readonly string[],
  ): Promise<readonly string[]> {
    const slugs = [...new Set(topicSlugs.map((slug) => slug.toLowerCase()))].sort();
    const topics =
      slugs.length === 0
        ? { rows: [] as { id: string; slug: string }[] }
        : await client.query<{ id: string; slug: string }>(
            `SELECT id,slug FROM topics
              WHERE organization_id=$1 AND slug=ANY($2::text[])
                AND is_public AND deleted_at IS NULL`,
            [organizationId, slugs],
          );
    if (topics.rows.length !== slugs.length) {
      throw new NotificationError('TOPIC_NOT_FOUND', 400, 'One or more topics are unavailable.');
    }
    await client.query(
      `UPDATE device_topics SET unsubscribed_at=now()
        WHERE device_id=$1 AND unsubscribed_at IS NULL
          AND NOT(topic_id=ANY($2::uuid[]))`,
      [deviceId, topics.rows.map((topic) => topic.id)],
    );
    for (const topic of topics.rows) {
      await client.query(
        `INSERT INTO device_topics(device_id,topic_id,source,subscribed_at)
         VALUES($1,$2,'sdk',now())
         ON CONFLICT(device_id,topic_id)
         DO UPDATE SET source='sdk',subscribed_at=now(),unsubscribed_at=NULL`,
        [deviceId, topic.id],
      );
    }
    return topics.rows.map((topic) => topic.slug).sort();
  }

  private sanitizeDevice(row: DeviceRow) {
    return {
      id: row.id,
      platform: row.platform,
      environment: row.environment,
      installationId: row.installation_id,
      externalUserId: row.external_user_id,
      firstSeenAt: row.first_seen_at,
      lastSeenAt: row.last_seen_at,
    };
  }
}

@Injectable()
export class ProviderService {
  public constructor(
    private readonly database: DatabaseService,
    @Inject(APP_CONFIG) private readonly config: AuthConfig,
  ) {}

  public async list(actor: PermissionContext) {
    this.requireProviderRead(actor);
    const result = await this.database.query(
      `SELECT id,provider,name,environment,enabled,project_identifier,public_key,
              version,created_at,updated_at
         FROM provider_configs
        WHERE organization_id=$1 AND deleted_at IS NULL ORDER BY provider,environment`,
      [actor.organizationId],
    );
    return { data: result.rows };
  }

  public async get(id: string, actor: PermissionContext) {
    this.requireProviderRead(actor);
    const result = await this.database.query(
      `SELECT id,provider,name,environment,enabled,project_identifier,public_key,
              config,version,created_at,updated_at
         FROM provider_configs
        WHERE id=$1 AND organization_id=$2 AND deleted_at IS NULL`,
      [id, actor.organizationId],
    );
    if (!result.rows[0])
      throw new NotificationError('PROVIDER_NOT_FOUND', 404, 'Provider not found.');
    return result.rows[0];
  }

  public async requestTest(
    providerId: string,
    subscriptionId: string,
    actor: PermissionContext,
    request: RequestMetadata,
  ) {
    this.requireProviderOperation(actor);
    const actorData = actorColumns(actor);
    return this.database.transaction(async (client) => {
      const target = await client.query<{ provider: string }>(
        `SELECT pc.provider
           FROM provider_configs pc
           JOIN push_subscriptions ps ON ps.provider_config_id=pc.id
          WHERE pc.id=$1 AND pc.organization_id=$2 AND pc.enabled
            AND pc.deleted_at IS NULL AND ps.id=$3 AND ps.status='active'
            AND ps.deleted_at IS NULL
            AND EXISTS(
              SELECT 1 FROM notification_test_recipients tr
               WHERE tr.organization_id=pc.organization_id AND tr.device_id=ps.device_id)
          FOR UPDATE`,
        [providerId, actor.organizationId, subscriptionId],
      );
      if (!target.rows[0]) {
        throw new NotificationError(
          'TEST_RECIPIENT_REQUIRED',
          409,
          'Provider tests require one registered test subscription.',
        );
      }
      const event = await client.query<{ id: string }>(
        `INSERT INTO outbox_events
          (organization_id,aggregate_type,aggregate_id,event_type,payload)
         VALUES($1,'provider_config',$2,'provider.test_requested',$3::jsonb)
         RETURNING id`,
        [
          actor.organizationId,
          providerId,
          JSON.stringify({ providerConfigId: providerId, subscriptionId }),
        ],
      );
      await client.query(
        `INSERT INTO audit_logs
          (organization_id,actor_user_id,actor_api_key_id,actor_type,action,resource_type,
           resource_id,request_id,ip_address,user_agent,metadata)
         VALUES($1,$2,$3,$4,'provider.test_requested','provider_config',$5,$6,$7,$8,$9::jsonb)`,
        [
          actor.organizationId,
          actorData.actorUserId,
          actorData.actorApiKeyId,
          actorData.actorType,
          providerId,
          request.requestId,
          request.ipAddress,
          request.userAgent,
          JSON.stringify({ subscriptionId, recipientCount: 1 }),
        ],
      );
      return {
        status: 'queued' as const,
        provider: target.rows[0].provider,
        testRequestId: event.rows[0]?.id,
      };
    });
  }

  public async operations(actor: PermissionContext) {
    if (!actor.permissions.has('operations.manage')) {
      throw new AuthError('AUTH_PERMISSION_DENIED', 403, 'Permission denied.');
    }
    const result = await this.database.query(
      `SELECT pc.id,pc.provider,pc.environment,pc.enabled,
              count(da.id) FILTER(WHERE da.attempted_at>=now()-interval '1 hour') attempts_last_hour,
              count(da.id) FILTER(
                WHERE da.attempted_at>=now()-interval '1 hour'
                  AND da.status IN ('accepted','delivered')) accepted_last_hour,
              count(da.id) FILTER(
                WHERE da.attempted_at>=now()-interval '1 hour'
                  AND da.status IN ('failed','throttled','unknown')) failures_last_hour,
              count(da.id) FILTER(
                WHERE da.attempted_at>=now()-interval '1 hour'
                  AND da.status='invalid_token') invalid_last_hour,
              count(da.id) FILTER(
                WHERE da.attempted_at>=now()-interval '1 hour'
                  AND da.status='throttled') throttled_last_hour,
              round(avg(da.latency_ms) FILTER(
                WHERE da.attempted_at>=now()-interval '1 hour')) average_latency_ms
         FROM provider_configs pc
         LEFT JOIN delivery_batches db ON db.provider_config_id=pc.id
         LEFT JOIN delivery_attempts da ON da.delivery_batch_id=db.id
        WHERE pc.organization_id=$1 AND pc.deleted_at IS NULL
        GROUP BY pc.id ORDER BY pc.provider,pc.environment`,
      [actor.organizationId],
    );
    return { data: result.rows };
  }

  public async webPushConfig() {
    const result = await this.database.query<{
      enabled: boolean;
      public_key: string | null;
    }>(
      `SELECT pc.enabled,pc.public_key
         FROM provider_configs pc JOIN organizations o ON o.id=pc.organization_id
        WHERE o.slug=$1 AND o.status='active' AND o.deleted_at IS NULL
          AND pc.provider='web_push' AND pc.deleted_at IS NULL
        ORDER BY (pc.environment='production') DESC LIMIT 1`,
      [this.config.SDK_ORGANIZATION_SLUG],
    );
    const row = result.rows[0];
    return {
      enabled: Boolean(row?.enabled && row.public_key),
      vapidPublicKey: row?.enabled ? row.public_key : null,
      serviceWorkerPath: this.config.WEB_PUSH_SERVICE_WORKER_PATH,
      serviceWorkerScope: this.config.WEB_PUSH_SERVICE_WORKER_SCOPE,
    };
  }

  private requireProviderRead(actor: PermissionContext): void {
    if (!actor.permissions.has('settings.manage') && !actor.permissions.has('operations.manage')) {
      throw new AuthError('AUTH_PERMISSION_DENIED', 403, 'Permission denied.');
    }
  }

  private requireProviderOperation(actor: PermissionContext): void {
    this.requireProviderRead(actor);
    if (!this.config.PROVIDER_TEST_MODE) {
      throw new NotificationError('PROVIDER_TEST_DISABLED', 409, 'Provider test mode is disabled.');
    }
  }
}

@Injectable()
export class NotificationEventService {
  public constructor(
    private readonly database: DatabaseService,
    private readonly rateLimits: RateLimitService,
    @Inject(APP_CONFIG) private readonly config: AuthConfig,
  ) {}

  public async ingest(input: EventIngestionInput, request: RequestMetadata) {
    await this.rateLimits.consumeSdkAttempt(
      'notification-event',
      request.ipAddress ?? 'unknown',
      this.config.SDK_EVENT_RATE_LIMIT_MAX,
    );
    let claims;
    try {
      claims = verifyNotificationEventToken(
        input.eventToken,
        this.config.NOTIFICATION_EVENT_HMAC_SECRET,
      );
    } catch {
      throw new NotificationError(
        'EVENT_TOKEN_INVALID',
        401,
        'Notification event token is invalid or expired.',
      );
    }
    const occurredAt = new Date(input.occurredAt);
    if (occurredAt.getTime() > Date.now() + 300_000) {
      throw new NotificationError('EVENT_TIME_INVALID', 400, 'Event time is invalid.');
    }
    const binding = await this.database.query<{
      external_user_id: string | null;
    }>(
      `SELECT d.external_user_id
         FROM push_subscriptions ps
         JOIN devices d ON d.id=ps.device_id
         JOIN notifications n ON n.organization_id=ps.organization_id
        WHERE ps.id=$1 AND ps.device_id=$2 AND ps.organization_id=$3
          AND n.id=$4 AND ps.deleted_at IS NULL`,
      [claims.subscriptionId, claims.deviceId, claims.organizationId, claims.notificationId],
    );
    if (!binding.rows[0]) {
      throw new NotificationError(
        'EVENT_BINDING_INVALID',
        403,
        'Notification event binding is invalid.',
      );
    }
    const metadata = Object.fromEntries(
      Object.entries(input.metadata)
        .filter(([key]) => !/(?:token|endpoint|p256dh|auth|secret|key)/iu.test(key))
        .slice(0, 20)
        .map(([key, value]) => [
          key.slice(0, 64),
          typeof value === 'string' ? value.slice(0, 500) : value,
        ]),
    );
    const result = await this.database.query<{ id: string }>(
      `INSERT INTO notification_events
        (organization_id,notification_id,push_subscription_id,device_id,external_user_id,
         event_type,event_id,occurred_at,received_at,ip_address,user_agent,metadata)
       VALUES($1,$2,$3,$4,$5,$6::event_type,$7,$8,now(),$9,$10,$11::jsonb)
       ON CONFLICT(organization_id,event_id) WHERE event_id IS NOT NULL DO NOTHING
       RETURNING id`,
      [
        claims.organizationId,
        claims.notificationId,
        claims.subscriptionId,
        claims.deviceId,
        binding.rows[0].external_user_id,
        input.eventType,
        input.eventId,
        occurredAt,
        sanitizeEventIp(request.ipAddress),
        request.userAgent?.slice(0, 1024) ?? null,
        JSON.stringify(metadata),
      ],
    );
    if (result.rows[0]) {
      await this.database.query(
        `INSERT INTO outbox_events
          (organization_id,aggregate_type,aggregate_id,event_type,payload)
         VALUES($1,'notification',$2,'notification.metrics_requested',$3::jsonb)`,
        [
          claims.organizationId,
          claims.notificationId,
          JSON.stringify({ notificationId: claims.notificationId }),
        ],
      );
    }
    return { accepted: true, duplicate: !result.rows[0] };
  }
}
