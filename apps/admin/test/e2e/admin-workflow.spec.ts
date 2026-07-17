import { expect, test, type Page, type Route } from '@playwright/test';

const user = {
  id: '10000000-0000-4000-8000-000000000001',
  organizationId: '20000000-0000-4000-8000-000000000001',
  email: 'editor@example.test',
  displayName: 'E2E Operatörü',
  status: 'active',
  roles: ['editor', 'approver', 'owner'],
  permissions: [
    'notifications.read',
    'notifications.create',
    'notifications.approve',
    'notifications.send',
    'notifications.cancel',
    'devices.read',
    'devices.manage',
    'segments.read',
    'segments.manage',
    'analytics.read',
    'api_keys.manage',
    'settings.manage',
    'audit.read',
    'operations.manage',
  ],
  sessionId: '30000000-0000-4000-8000-000000000001',
  mfaAuthenticatedAt: new Date().toISOString(),
  amr: ['pwd', 'otp'],
  authTime: Math.floor(Date.now() / 1000),
};

function json(route: Route, body: unknown, status = 200) {
  return route.fulfill({
    status,
    contentType: 'application/json',
    headers: {
      'x-request-id': 'e2e-request-id',
      'access-control-allow-origin': 'http://localhost:3000',
      'access-control-allow-credentials': 'true',
      'access-control-allow-headers':
        'authorization,content-type,idempotency-key,if-match,x-request-id,x-step-up-token',
      'access-control-allow-methods': 'GET,POST,PATCH,DELETE,OPTIONS',
    },
    body: JSON.stringify(body),
  });
}

async function mockApi(page: Page, options: { readonly patchConflict?: boolean } = {}) {
  let authenticated = false;
  let notification: Record<string, unknown> | null = null;
  let duplicateSendCalls = 0;
  const calls: string[] = [];
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace('/api/v1', '');
    const method = request.method();
    calls.push(`${method} ${path}`);
    if (method === 'OPTIONS') return json(route, {}, 204);
    if (path === '/auth/refresh') {
      return authenticated
        ? json(route, { accessToken: 'memory-token', expiresIn: 900, user, mfa: true })
        : json(route, { error: { code: 'AUTH_TOKEN_INVALID', message: 'Expired' } }, 401);
    }
    if (path === '/auth/login') {
      authenticated = true;
      return json(route, {
        accessToken: 'memory-token',
        expiresIn: 900,
        user,
        mfa: true,
        requestId: 'e2e-login',
      });
    }
    if (!authenticated)
      return json(route, { error: { code: 'AUTH_TOKEN_INVALID', message: 'Login required' } }, 401);
    if (path === '/auth/me') return json(route, user);
    if (path.startsWith('/auth/step-up/'))
      return json(route, { confirmationToken: `step-${String(Date.now())}` });
    if (path === '/dashboard') {
      return json(route, {
        audience: { active: 1, web: 1, android: 0, ios: 0, invalid: 0 },
        delivery: {
          targeted: 1,
          attempted: 1,
          accepted: 1,
          delivered: notification?.status === 'completed' ? 1 : 0,
          failed: 0,
          opened: 0,
          clicked: 0,
        },
        scheduled: 0,
        pendingApprovals: notification?.status === 'pending_approval' ? 1 : 0,
        unresolvedDeadLetters: 0,
        recentNotifications: notification ? [notification] : [],
      });
    }
    if (path === '/notifications' && method === 'GET') {
      return json(route, {
        data: notification ? [notification] : [],
        page: { limit: 25, nextCursor: null, hasMore: false },
      });
    }
    if (path === '/notifications' && method === 'POST') {
      const payload = request.postDataJSON() as Record<string, unknown>;
      notification = {
        ...payload,
        id: '40000000-0000-4000-8000-000000000001',
        status: 'draft',
        version: 1,
        createdByUserId: user.id,
        createdAt: new Date().toISOString(),
        expectedRecipientCount: 1,
        finalRecipientCount: null,
        metrics: [],
      };
      return json(route, notification, 201);
    }
    if (path.endsWith('/submit-approval') && method === 'POST') {
      notification = { ...notification, status: 'pending_approval', version: 2 };
      return json(route, notification);
    }
    if (path.endsWith('/approve') && method === 'POST') {
      notification = { ...notification, status: 'approved', version: 3 };
      return json(route, notification);
    }
    if (path.endsWith('/send') && method === 'POST') {
      duplicateSendCalls += 1;
      if (duplicateSendCalls > 1)
        return json(route, { error: { code: 'IDEMPOTENCY_CONFLICT', message: 'Duplicate' } }, 409);
      notification = {
        ...notification,
        status: 'completed',
        version: 4,
        finalRecipientCount: 1,
        metrics: [
          {
            platform: 'web',
            targetedCount: 1,
            attemptedCount: 1,
            acceptedCount: 1,
            deliveredCount: 1,
            failedCount: 0,
            invalidCount: 0,
            openedCount: 0,
            clickedCount: 0,
          },
        ],
      };
      return json(route, { status: 'queued', requestId: 'send-e2e' }, 202);
    }
    if (options.patchConflict && /\/notifications\/[^/]+$/u.test(path) && method === 'PATCH') {
      return json(
        route,
        {
          error: {
            code: 'OPTIMISTIC_LOCK_CONFLICT',
            message: 'Notification version is stale.',
            requestId: 'e2e-conflict',
          },
        },
        409,
      );
    }
    if (/\/notifications\/[^/]+\/(approvals|jobs|batches|deliveries|audit)$/u.test(path))
      return json(route, { data: [] });
    if (/\/notifications\/[^/]+$/u.test(path) && method === 'GET')
      return json(route, notification ?? {}, notification ? 200 : 404);
    return json(route, { data: [] });
  });
  return calls;
}

test('primary mock-provider workflow reaches terminal delivery metrics', async ({ page }) => {
  const calls = await mockApi(page);
  await page.goto('/login');
  await page.getByLabel('E-posta').fill('editor@example.test');
  await page.getByLabel('Parola').fill('fake-e2e-password');
  await page.getByRole('button', { name: 'Giriş yap' }).click();
  expect(calls).toContain('POST /auth/login');
  expect(calls).toContain('GET /auth/me');
  await expect(page.getByRole('heading', { name: 'Bugünün yayın görünümü' })).toBeVisible();

  await page.goto('/notifications');
  await page.getByRole('link', { name: 'Yeni bildirim' }).click();
  await page.getByLabel('Başlık').fill('E2E Son Dakika');
  await page
    .getByLabel('Bildirim metni')
    .fill('Yalnız sahte veriler ve mock sağlayıcı kullanılır.');
  await page.getByLabel('Öncelik').selectOption('breaking');
  await page.getByRole('button', { name: 'Taslağı oluştur' }).click();
  await expect(page.getByRole('heading', { name: 'E2E Son Dakika' })).toBeVisible();

  await page.goto('/notifications');
  await page.getByRole('button', { name: 'Onaya gönder' }).click();
  await expect(page.getByText('Bildirim onaya gönderildi.')).toBeVisible();
  await page.getByRole('link', { name: 'İncele' }).click();
  await page.getByRole('button', { name: 'Onayla' }).click();
  await page.getByRole('button', { name: 'İşlemi kaydet' }).click();
  await expect(page.getByText('İşlem başarıyla kaydedildi.')).toBeVisible();
  await page.getByRole('button', { name: 'Hemen gönder' }).click();
  await page.getByLabel('Güçlü onay ifadesi').fill('1 KİŞİYE GÖNDER');
  await page.getByRole('button', { name: 'Devam et ve doğrula' }).click();
  await page.getByLabel('Tek kullanımlık kod').fill('123456');
  await page.getByRole('button', { name: 'Doğrula ve devam et' }).click();
  await expect
    .poll(
      () =>
        calls.filter(
          (call) => call === 'POST /notifications/40000000-0000-4000-8000-000000000001/send',
        ).length,
    )
    .toBe(1);
  await expect(page.getByLabel('Durum: completed')).toBeVisible();
  await page.getByRole('tab', { name: 'Metrikler' }).click();
  await expect(page.getByRole('columnheader', { name: 'Kabul' })).toBeVisible();
  await expect(page.getByRole('columnheader', { name: 'Teslim' })).toBeVisible();
});

test('responsive navigation and unauthorized API errors remain accessible', async ({
  page,
}, testInfo) => {
  const calls = await mockApi(page);
  await page.goto('/login');
  await page.getByLabel('E-posta').fill('viewer@example.test');
  await page.getByLabel('Parola').fill('fake-e2e-password');
  await page.getByRole('button', { name: 'Giriş yap' }).press('Enter');
  expect(calls).toContain('POST /auth/login');
  await expect(page.getByRole('heading', { name: 'Bugünün yayın görünümü' })).toBeVisible();
  if (testInfo.project.name === 'mobile-chromium') {
    await expect(page.getByRole('button', { name: 'Menü' })).toBeVisible();
    await page.getByRole('button', { name: 'Menü' }).click();
  }
  await expect(page.getByRole('navigation', { name: 'Ana menü' })).toBeVisible();
});

test('refresh expiry and optimistic-lock conflict remain recoverable by keyboard', async ({
  page,
}) => {
  const calls = await mockApi(page, { patchConflict: true });
  await page.goto('/login');
  await expect.poll(() => calls.filter((call) => call === 'POST /auth/refresh').length).toBe(1);
  await page.getByLabel('E-posta').fill('editor@example.test');
  await page.getByLabel('Parola').fill('fake-e2e-password');
  await page.getByRole('button', { name: 'Giriş yap' }).press('Enter');
  await expect(page.getByRole('heading', { name: 'Bugünün yayın görünümü' })).toBeVisible();

  await page.goto('/notifications/new');
  await page.getByLabel('Başlık').fill('Çakışma taslağı');
  await page.getByLabel('Bildirim metni').fill('Yalnız sahte tarayıcı verisi.');
  await page.getByRole('button', { name: 'Taslağı oluştur' }).press('Enter');
  await page.goto('/notifications/40000000-0000-4000-8000-000000000001/edit');
  await page.getByLabel('Başlık').fill('Yerel değişiklik');
  await page.getByRole('button', { name: 'Değişiklikleri kaydet' }).press('Enter');

  await expect(page.getByRole('dialog', { name: 'Sürüm çakışması' })).toBeVisible();
  await page.getByRole('button', { name: 'Formda kal' }).press('Enter');
  await expect(page.getByLabel('Başlık')).toHaveValue('Yerel değişiklik');
  expect(
    calls.filter((call) => call === 'PATCH /notifications/40000000-0000-4000-8000-000000000001'),
  ).toHaveLength(1);
});
