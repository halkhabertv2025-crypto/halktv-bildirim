export interface WebPushSdkConfig {
  readonly apiBaseUrl: string;
  readonly environment: 'development' | 'staging' | 'production';
  readonly serviceWorkerPath: string;
  readonly serviceWorkerScope: string;
  readonly vapidPublicKey: string;
  readonly topicSlugs?: readonly string[];
  readonly externalUserId?: string;
  readonly metadata?: Readonly<{
    browserName?: string;
    browserVersion?: string;
    locale?: string;
    timezone?: string;
    sdkVersion?: string;
  }>;
  readonly fetch?: typeof globalThis.fetch;
  readonly storage?: Storage;
}

const INSTALLATION_KEY = 'pulse.push.installation-id.v1';

function randomInstallationId(): string {
  if (typeof crypto === 'undefined') {
    throw new Error('SECURE_RANDOM_UNAVAILABLE');
  }
  if (typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return [...bytes].map((value) => value.toString(16).padStart(2, '0')).join('');
}

export function getInstallationId(storage: Storage = globalThis.localStorage): string {
  const existing = storage.getItem(INSTALLATION_KEY);
  if (existing) return existing;
  const installationId = randomInstallationId();
  storage.setItem(INSTALLATION_KEY, installationId);
  return installationId;
}

export function isPushSupported(scope: typeof globalThis = globalThis): boolean {
  return (
    'navigator' in scope &&
    'serviceWorker' in scope.navigator &&
    'PushManager' in scope &&
    'Notification' in scope
  );
}

export function getPermissionState(
  notification: Pick<typeof Notification, 'permission'> = Notification,
): NotificationPermission {
  return notification.permission;
}

export async function registerServiceWorker(
  path = '/push-service-worker.js',
  scope = '/',
  container: ServiceWorkerContainer = navigator.serviceWorker,
): Promise<ServiceWorkerRegistration> {
  return container.register(path, { scope });
}

export function getExistingSubscription(
  registration: ServiceWorkerRegistration,
): Promise<PushSubscription | null> {
  return registration.pushManager.getSubscription();
}

export function vapidKeyToBytes(value: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (value.length % 4)) % 4);
  const base64 = (value + padding).replaceAll('-', '+').replaceAll('_', '/');
  const raw = atob(base64);
  const bytes = new Uint8Array(raw.length);
  for (let index = 0; index < raw.length; index += 1) bytes[index] = raw.charCodeAt(index);
  return bytes;
}

export async function subscribe(
  registration: ServiceWorkerRegistration,
  vapidPublicKey: string,
  notification: Pick<typeof Notification, 'permission' | 'requestPermission'> = Notification,
  permissionContext: Readonly<{ userInitiated: boolean }> = { userInitiated: false },
): Promise<PushSubscription> {
  const existing = await getExistingSubscription(registration);
  if (existing) return existing;
  if (notification.permission !== 'granted' && !permissionContext.userInitiated) {
    throw new Error('PERMISSION_REQUEST_REQUIRES_USER_GESTURE');
  }
  const permission =
    notification.permission === 'granted' ? 'granted' : await notification.requestPermission();
  if (permission !== 'granted') {
    throw new Error(`NOTIFICATION_PERMISSION_${permission.toUpperCase()}`);
  }
  return registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: vapidKeyToBytes(vapidPublicKey),
  });
}

export type WebMigrationCompatibility =
  'directly_reconcilable' | 'requires_browser_resubscription' | 'requires_manual_review';

export interface WebMigrationState {
  readonly mode: 'legacy_only' | 'shadow' | 'canary' | 'new_platform_only' | 'emergency_rollback';
  readonly cohortPercentage: number;
  readonly compatibility: WebMigrationCompatibility;
  readonly requiresResubscription: boolean;
  readonly softPromptAllowed: boolean;
}

export function classifyWebMigrationCompatibility(input: {
  readonly hasExistingSubscription: boolean;
  readonly currentOrigin?: string;
  readonly expectedOrigin?: string;
  readonly currentServiceWorkerPath?: string;
  readonly expectedServiceWorkerPath?: string;
  readonly currentServiceWorkerScope?: string;
  readonly expectedServiceWorkerScope?: string;
}): WebMigrationCompatibility {
  if (!input.hasExistingSubscription) return 'requires_browser_resubscription';
  if (
    (input.expectedOrigin && input.currentOrigin !== input.expectedOrigin) ||
    (input.expectedServiceWorkerPath &&
      input.currentServiceWorkerPath !== input.expectedServiceWorkerPath) ||
    (input.expectedServiceWorkerScope &&
      input.currentServiceWorkerScope !== input.expectedServiceWorkerScope)
  ) {
    return 'requires_browser_resubscription';
  }
  if (!input.currentOrigin || !input.currentServiceWorkerPath || !input.currentServiceWorkerScope) {
    return 'requires_manual_review';
  }
  return 'directly_reconcilable';
}

export function shouldOfferMigrationSoftPrompt(input: {
  readonly permission: NotificationPermission;
  readonly userInitiated: boolean;
  readonly dismissedAt?: number;
  readonly now?: number;
  readonly cooldownMs?: number;
}): boolean {
  if (!input.userInitiated || input.permission === 'denied' || input.permission === 'granted') {
    return false;
  }
  if (input.dismissedAt === undefined) return true;
  return (
    (input.now ?? Date.now()) - input.dismissedAt >= (input.cooldownMs ?? 7 * 24 * 60 * 60 * 1000)
  );
}

export async function getMigrationState(
  installationId: string,
  config: Pick<WebPushSdkConfig, 'apiBaseUrl' | 'environment' | 'fetch'>,
): Promise<WebMigrationState> {
  return jsonRequest(
    config.fetch ?? fetch,
    `${config.apiBaseUrl}/api/v1/sdk/migration-state?installationId=${encodeURIComponent(installationId)}&environment=${encodeURIComponent(config.environment)}`,
    { method: 'GET' },
  ) as Promise<WebMigrationState>;
}

async function jsonRequest(
  fetcher: typeof globalThis.fetch,
  url: string,
  init: RequestInit,
): Promise<unknown> {
  const headers = new Headers(init.headers);
  headers.set('content-type', 'application/json');
  const response = await fetcher(url, {
    ...init,
    headers,
  });
  if (!response.ok) throw new Error(`PUSH_API_HTTP_${String(response.status)}`);
  return response.json();
}

export async function reconcileSubscription(
  subscription: PushSubscription,
  config: WebPushSdkConfig,
): Promise<{ readonly deviceId: string; readonly subscriptionId: string }> {
  const serialized = subscription.toJSON();
  if (!serialized.endpoint || !serialized.keys?.p256dh || !serialized.keys.auth) {
    throw new Error('WEB_PUSH_SUBSCRIPTION_INVALID');
  }
  return jsonRequest(config.fetch ?? fetch, `${config.apiBaseUrl}/api/v1/devices/register`, {
    method: 'POST',
    body: JSON.stringify({
      installationId: getInstallationId(config.storage),
      platform: 'web',
      environment: config.environment,
      ...(config.externalUserId ? { externalUserId: config.externalUserId } : {}),
      push: {
        provider: 'web_push',
        subscription: {
          endpoint: serialized.endpoint,
          keys: { p256dh: serialized.keys.p256dh, auth: serialized.keys.auth },
        },
      },
      device: {
        sdkVersion: config.metadata?.sdkVersion ?? '1.0.0',
        browserName: config.metadata?.browserName,
        browserVersion: config.metadata?.browserVersion,
        locale: config.metadata?.locale ?? navigator.language,
        timezone: config.metadata?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
      },
      topicSlugs: config.topicSlugs ?? [],
    }),
  }) as Promise<{ readonly deviceId: string; readonly subscriptionId: string }>;
}

export async function updateTopics(
  installationId: string,
  topicSlugs: readonly string[],
  config: Pick<WebPushSdkConfig, 'apiBaseUrl' | 'fetch'>,
): Promise<unknown> {
  return jsonRequest(
    config.fetch ?? fetch,
    `${config.apiBaseUrl}/api/v1/sdk/devices/${encodeURIComponent(installationId)}/topics`,
    { method: 'PUT', body: JSON.stringify({ topicSlugs }) },
  );
}

export async function unsubscribe(
  registration: ServiceWorkerRegistration,
  deviceId: string,
  config: Pick<WebPushSdkConfig, 'apiBaseUrl' | 'fetch'>,
): Promise<boolean> {
  const current = await getExistingSubscription(registration);
  const local = current ? await current.unsubscribe() : true;
  await jsonRequest(
    config.fetch ?? fetch,
    `${config.apiBaseUrl}/api/v1/devices/${encodeURIComponent(deviceId)}/unsubscribe`,
    { method: 'POST', body: '{}' },
  );
  return local;
}

export async function trackNotificationEvent(
  input: {
    readonly eventId: string;
    readonly eventType: 'displayed' | 'opened' | 'clicked' | 'dismissed';
    readonly eventToken: string;
    readonly occurredAt?: string;
    readonly metadata?: Readonly<Record<string, string | number | boolean | null>>;
  },
  config: Pick<WebPushSdkConfig, 'apiBaseUrl' | 'fetch'>,
): Promise<unknown> {
  return jsonRequest(config.fetch ?? fetch, `${config.apiBaseUrl}/api/v1/sdk/notification-events`, {
    method: 'POST',
    keepalive: true,
    body: JSON.stringify({
      ...input,
      occurredAt: input.occurredAt ?? new Date().toISOString(),
      metadata: input.metadata ?? {},
    }),
  });
}
