import { MockPushProvider } from '@pulse/shared';

export function createMockProviders() {
  return {
    fcm: new MockPushProvider('fcm'),
    webPush: new MockPushProvider('web_push'),
  } as const;
}
