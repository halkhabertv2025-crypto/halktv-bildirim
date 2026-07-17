import { describe, expect, it } from 'vitest';
import { parseConfig } from '../src/index.js';

const authConfig = {
  JWT_ISSUER: 'https://issuer.example.test',
  JWT_AUDIENCE: 'pulse-test',
  JWT_KEY_ID: 'test-key',
  JWT_PRIVATE_KEY: '<TEST_PRIVATE_KEY>',
  JWT_PUBLIC_KEY: '<TEST_PUBLIC_KEY>',
  REFRESH_TOKEN_HMAC_SECRET: 'test-refresh-hmac-secret-32-characters',
  PASSWORD_PEPPER: 'test-password-pepper-32-characters',
  MFA_ENCRYPTION_KEY: 'BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc',
  MFA_RECOVERY_HMAC_SECRET: 'test-mfa-recovery-hmac-secret-32-chars',
  API_KEY_HMAC_SECRET: 'test-api-key-hmac-secret-32-characters',
  SUBSCRIPTION_ENCRYPTION_KEY: 'CQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQk',
  NOTIFICATION_EVENT_HMAC_SECRET: 'test-event-hmac-secret-at-least-32-chars',
  ALLOWED_ADMIN_ORIGINS: 'http://localhost:3000',
} as const;

describe('parseConfig', () => {
  it('accepts local mock configuration', () => {
    expect(
      parseConfig({
        DATABASE_URL: 'postgresql://localhost/pulse',
        REDIS_URL: 'redis://localhost',
        ...authConfig,
      }).PUSH_PROVIDER_MODE,
    ).toBe('mock');
  });
  it('validates complete real provider configuration', () => {
    const parsed = parseConfig({
      DATABASE_URL: 'postgresql://localhost/pulse',
      REDIS_URL: 'redis://localhost',
      PUSH_PROVIDER_MODE: 'real',
      FIREBASE_PROJECT_ID: 'project-test',
      FIREBASE_CREDENTIALS_REFERENCE: 'application-default',
      VAPID_SUBJECT: 'mailto:operations@example.test',
      VAPID_PUBLIC_KEY: 'public-test-key',
      VAPID_PRIVATE_KEY_REFERENCE: 'file:C:/run/secrets/vapid',
      WEB_PUSH_ALLOWED_ORIGINS: 'https://www.example.test',
      ...authConfig,
    });
    expect(parsed.PUSH_PROVIDER_MODE).toBe('real');
    expect(() =>
      parseConfig({
        DATABASE_URL: 'postgresql://localhost/pulse',
        REDIS_URL: 'redis://localhost',
        PUSH_PROVIDER_MODE: 'real',
        ...authConfig,
      }),
    ).toThrow();
  });

  it('validates notification retry and mock scenario configuration', () => {
    const parsed = parseConfig({
      DATABASE_URL: 'postgresql://localhost/pulse',
      REDIS_URL: 'redis://localhost',
      NOTIFICATION_RETRY_BACKOFF_MS: '0,250,1000',
      MOCK_PROVIDER_DEFAULT_SCENARIO: 'timeout',
      ...authConfig,
    });
    expect(parsed.NOTIFICATION_RETRY_BACKOFF_MS).toEqual([0, 250, 1000]);
    expect(parsed.MOCK_PROVIDER_DEFAULT_SCENARIO).toBe('timeout');
    expect(() =>
      parseConfig({
        DATABASE_URL: 'postgresql://localhost/pulse',
        REDIS_URL: 'redis://localhost',
        NOTIFICATION_RETRY_BACKOFF_MS: 'now',
        MOCK_PROVIDER_DEFAULT_SCENARIO: 'real-network',
        ...authConfig,
      }),
    ).toThrow();
  });

  it('requires production secure cookies and signing material', () => {
    expect(() =>
      parseConfig({
        NODE_ENV: 'production',
        DATABASE_URL: 'postgresql://localhost/pulse',
        REDIS_URL: 'redis://localhost',
        ...authConfig,
      }),
    ).toThrow();
  });

  it('rejects malformed MFA encryption keys', () => {
    expect(() =>
      parseConfig({
        DATABASE_URL: 'postgresql://localhost/pulse',
        REDIS_URL: 'redis://localhost',
        ...authConfig,
        MFA_ENCRYPTION_KEY: 'too-short',
      }),
    ).toThrow();
  });
});
