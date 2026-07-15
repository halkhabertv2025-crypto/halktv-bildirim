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
  it('rejects a real provider mode', () => {
    expect(() =>
      parseConfig({
        DATABASE_URL: 'postgresql://localhost/pulse',
        REDIS_URL: 'redis://localhost',
        PUSH_PROVIDER_MODE: 'fcm',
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
