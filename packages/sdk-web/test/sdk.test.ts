import { describe, expect, it, vi } from 'vitest';
import {
  classifyWebMigrationCompatibility,
  getExistingSubscription,
  getInstallationId,
  getMigrationState,
  getPermissionState,
  isPushSupported,
  reconcileSubscription,
  shouldOfferMigrationSoftPrompt,
  subscribe,
  trackNotificationEvent,
  unsubscribe,
  updateTopics,
} from '../src/index.js';

describe('framework-independent Web Push SDK', () => {
  it('feature-detects unsupported browsers and reports denied permission', () => {
    expect(isPushSupported({} as typeof globalThis)).toBe(false);
    expect(getPermissionState({ permission: 'denied' })).toBe('denied');
  });

  it('reuses an existing subscription without prompting', async () => {
    const existing = { endpoint: 'https://push.example.test/existing' } as PushSubscription;
    const registration = {
      pushManager: { getSubscription: vi.fn().mockResolvedValue(existing) },
    } as unknown as ServiceWorkerRegistration;
    const notification = {
      permission: 'default' as const,
      requestPermission: vi.fn(),
    };
    expect(await getExistingSubscription(registration)).toBe(existing);
    expect(await subscribe(registration, 'unused', notification)).toBe(existing);
    expect(notification.requestPermission).not.toHaveBeenCalled();
  });

  it('creates a subscription only after the caller invokes subscribe', async () => {
    const created = { endpoint: 'https://push.example.test/new' } as PushSubscription;
    const registration = {
      pushManager: {
        getSubscription: vi.fn().mockResolvedValue(null),
        subscribe: vi.fn().mockResolvedValue(created),
      },
    } as unknown as ServiceWorkerRegistration;
    const notification = {
      permission: 'default' as const,
      requestPermission: vi.fn().mockResolvedValue('granted'),
    };
    const originalAtob = globalThis.atob;
    vi.stubGlobal('atob', () => String.fromCharCode(1, 2, 3));
    await expect(
      subscribe(registration, 'AQID', notification, { userInitiated: true }),
    ).resolves.toBe(created);
    expect(notification.requestPermission).toHaveBeenCalledOnce();
    vi.stubGlobal('atob', originalAtob);
  });

  it('blocks automatic permission requests and denied-user soft prompts', async () => {
    const registration = {
      pushManager: {
        getSubscription: vi.fn().mockResolvedValue(null),
        subscribe: vi.fn(),
      },
    } as unknown as ServiceWorkerRegistration;
    const notification = {
      permission: 'default' as const,
      requestPermission: vi.fn(),
    };
    await expect(subscribe(registration, 'AQID', notification)).rejects.toThrow(
      'PERMISSION_REQUEST_REQUIRES_USER_GESTURE',
    );
    expect(notification.requestPermission).not.toHaveBeenCalled();
    expect(shouldOfferMigrationSoftPrompt({ permission: 'denied', userInitiated: true })).toBe(
      false,
    );
  });

  it('requires proven origin and Service Worker compatibility', async () => {
    expect(
      classifyWebMigrationCompatibility({
        hasExistingSubscription: true,
        currentOrigin: 'https://www.example.test',
        expectedOrigin: 'https://www.example.test',
        currentServiceWorkerPath: '/push-service-worker.js',
        expectedServiceWorkerPath: '/push-service-worker.js',
        currentServiceWorkerScope: '/',
        expectedServiceWorkerScope: '/',
      }),
    ).toBe('directly_reconcilable');
    expect(
      classifyWebMigrationCompatibility({
        hasExistingSubscription: true,
        currentOrigin: 'https://other.example.test',
        expectedOrigin: 'https://www.example.test',
      }),
    ).toBe('requires_browser_resubscription');
    const fetcher = vi.fn().mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve({
          mode: 'shadow',
          cohortPercentage: 0,
          compatibility: 'requires_manual_review',
          requiresResubscription: false,
          softPromptAllowed: true,
        }),
    });
    await getMigrationState('synthetic-installation', {
      apiBaseUrl: 'https://api.example.test',
      environment: 'staging',
      fetch: fetcher,
    });
    expect(String(fetcher.mock.calls[0]?.[0])).toContain('environment=staging');
  });

  it('keeps an installation ID stable and reconciles without exposing secrets', async () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    } as unknown as Storage;
    expect(getInstallationId(storage)).toBe(getInstallationId(storage));
    const fetcher = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ deviceId: 'device', subscriptionId: 'subscription' }),
    });
    const subscription = {
      toJSON: () => ({
        endpoint: 'https://push.example.test/id',
        keys: { p256dh: 'base64url-p256dh', auth: 'base64url-auth' },
      }),
    } as unknown as PushSubscription;
    await reconcileSubscription(subscription, {
      apiBaseUrl: 'https://api.example.test',
      environment: 'staging',
      serviceWorkerPath: '/push-service-worker.js',
      serviceWorkerScope: '/',
      vapidPublicKey: 'public',
      storage,
      fetch: fetcher,
    });
    expect(fetcher).toHaveBeenCalledOnce();
    await updateTopics(getInstallationId(storage), ['politics'], {
      apiBaseUrl: 'https://api.example.test',
      fetch: fetcher,
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('unsubscribes locally and remotely and submits a signed event', async () => {
    const localUnsubscribe = vi.fn().mockResolvedValue(true);
    const registration = {
      pushManager: {
        getSubscription: vi.fn().mockResolvedValue({ unsubscribe: localUnsubscribe }),
      },
    } as unknown as ServiceWorkerRegistration;
    const fetcher = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ accepted: true }),
    });
    await expect(
      unsubscribe(registration, 'device-id', {
        apiBaseUrl: 'https://api.example.test',
        fetch: fetcher,
      }),
    ).resolves.toBe(true);
    expect(localUnsubscribe).toHaveBeenCalledOnce();
    await trackNotificationEvent(
      {
        eventId: 'event-id',
        eventType: 'clicked',
        eventToken: 'signed-event-token',
      },
      { apiBaseUrl: 'https://api.example.test', fetch: fetcher },
    );
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});
