export type Permission =
  | 'notifications.read'
  | 'notifications.create'
  | 'notifications.approve'
  | 'notifications.send'
  | 'notifications.cancel'
  | 'devices.read'
  | 'devices.manage'
  | 'segments.read'
  | 'segments.manage'
  | 'analytics.read'
  | 'users.manage'
  | 'api_keys.manage'
  | 'settings.manage'
  | 'audit.read'
  | 'audit.export'
  | 'operations.manage';

export interface CurrentUser {
  readonly id: string;
  readonly organizationId: string;
  readonly email: string;
  readonly displayName: string;
  readonly status: string;
  readonly roles: readonly string[];
  readonly permissions: readonly Permission[];
  readonly sessionId: string;
  readonly mfaAuthenticatedAt: string | null;
  readonly amr: readonly string[];
  readonly authTime: number;
}

export interface AuthResponse {
  readonly accessToken: string;
  readonly expiresIn: number;
  readonly user: {
    readonly id: string;
    readonly organizationId: string;
    readonly email?: string;
    readonly displayName?: string;
    readonly roles: readonly string[];
  };
  readonly mfa: boolean;
  readonly requestId: string;
}

export interface CursorPage<T> {
  readonly data: readonly T[];
  readonly page?: {
    readonly limit: number;
    readonly nextCursor: string | null;
    readonly hasMore: boolean;
  };
  readonly nextCursor?: string | null;
}

export type NotificationStatus =
  | 'draft'
  | 'pending_approval'
  | 'approved'
  | 'scheduled'
  | 'queued'
  | 'sending'
  | 'completed'
  | 'partially_failed'
  | 'failed'
  | 'cancelled';

export interface NotificationRecord {
  readonly id: string;
  readonly title: string;
  readonly body: string;
  readonly status: NotificationStatus;
  readonly priority: 'low' | 'normal' | 'high' | 'breaking';
  readonly version: number;
  readonly createdByUserId: string;
  readonly createdAt: string;
  readonly updatedAt?: string;
  readonly scheduledAt?: string | null;
  readonly expectedRecipientCount?: string | number | null;
  readonly finalRecipientCount?: string | number | null;
  readonly locale?: string;
  readonly ttlSeconds?: number;
  readonly imageUrl?: string | null;
  readonly clickUrl?: string | null;
  readonly iconUrl?: string | null;
  readonly badgeUrl?: string | null;
  readonly category?: string | null;
  readonly customData?: Readonly<Record<string, unknown>>;
  readonly targets?: readonly Readonly<Record<string, unknown>>[];
  readonly metrics?: readonly MetricRecord[];
  readonly cancellationReason?: string | null;
}

export interface MetricRecord {
  readonly platform: string;
  readonly targetedCount: string | number;
  readonly attemptedCount: string | number;
  readonly acceptedCount: string | number;
  readonly deliveredCount: string | number;
  readonly failedCount: string | number;
  readonly invalidCount: string | number;
  readonly openedCount: string | number;
  readonly clickedCount: string | number;
}

export interface DeviceRecord {
  readonly id: string;
  readonly platform: string;
  readonly environment: string;
  readonly installationId: string;
  readonly externalUserId: string | null;
  readonly firstSeenAt: string;
  readonly lastSeenAt: string;
}

export interface SubscriptionRecord {
  readonly id: string;
  readonly device_id?: string;
  readonly deviceId?: string;
  readonly provider_config_id?: string;
  readonly providerConfigId?: string;
  readonly platform: string;
  readonly status: string;
  readonly subscribed_at?: string;
  readonly subscribedAt?: string;
  readonly last_validated_at?: string | null;
  readonly lastValidatedAt?: string | null;
  readonly last_success_at?: string | null;
  readonly lastSuccessAt?: string | null;
  readonly failure_count?: number;
  readonly failureCount?: number;
}

export interface TopicRecord {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly description: string | null;
  readonly isDefault: boolean;
  readonly isPublic: boolean;
  readonly subscriberCount: string | number;
  readonly updatedAt: string;
}

export interface SegmentRecord {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly description: string | null;
  readonly ruleTree: unknown;
  readonly estimatedCount: string | number | null;
  readonly estimatedAt: string | null;
  readonly isDynamic: boolean;
  readonly version: number;
  readonly updatedAt: string;
}

export interface ApiKeyRecord {
  readonly id: string;
  readonly name: string;
  readonly keyPrefix: string;
  readonly status: string;
  readonly scopes: readonly string[];
  readonly allowedIps: readonly string[];
  readonly expiresAt: string | null;
  readonly lastUsedAt: string | null;
  readonly createdAt: string;
  readonly secret?: string;
}

export interface SecurityEventRecord {
  readonly id: string;
  readonly eventType: string;
  readonly severity: 'low' | 'medium' | 'high' | 'critical';
  readonly ipAddress: string | null;
  readonly userAgent: string | null;
  readonly details: Readonly<Record<string, unknown>>;
  readonly occurredAt: string;
  readonly acknowledgedAt: string | null;
  readonly acknowledgedByUserId: string | null;
}

export interface DashboardData {
  readonly audience: {
    readonly active: number;
    readonly web: number;
    readonly android: number;
    readonly ios: number;
    readonly invalid: number;
  };
  readonly delivery: {
    readonly targeted: number;
    readonly attempted: number;
    readonly accepted: number;
    readonly delivered: number;
    readonly failed: number;
    readonly opened: number;
    readonly clicked: number;
  };
  readonly scheduled: number;
  readonly pendingApprovals: number;
  readonly unresolvedDeadLetters: number;
  readonly recentNotifications: readonly NotificationRecord[];
}
