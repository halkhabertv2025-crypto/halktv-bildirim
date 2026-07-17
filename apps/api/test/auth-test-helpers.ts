import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseConfig, type AppConfig } from '@pulse/config';
import { config as loadEnv } from 'dotenv';

const testDirectory = dirname(fileURLToPath(import.meta.url));
loadEnv({ path: resolve(testDirectory, '../../../.env'), quiet: true });

const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const privateKey = keys.privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();
const publicKey = keys.publicKey.export({ format: 'pem', type: 'spki' }).toString();

export function createAuthTestConfig(overrides: Record<string, string> = {}): AppConfig {
  return parseConfig({
    NODE_ENV: 'test',
    DATABASE_URL: process.env.DATABASE_URL,
    REDIS_URL: process.env.REDIS_URL ?? 'redis://127.0.0.1:6379',
    PUSH_PROVIDER_MODE: 'mock',
    JWT_ISSUER: 'https://auth-test.example.test',
    JWT_AUDIENCE: 'pulse-auth-test',
    JWT_KEY_ID: `test-${randomUUID()}`,
    JWT_PRIVATE_KEY: privateKey,
    JWT_PUBLIC_KEY: publicKey,
    ACCESS_TOKEN_TTL_SECONDS: '900',
    REFRESH_TOKEN_ABSOLUTE_TTL_SECONDS: '2592000',
    REFRESH_TOKEN_IDLE_TTL_SECONDS: '604800',
    REFRESH_TOKEN_HMAC_SECRET: 'test-refresh-hmac-secret-32-characters-minimum',
    PASSWORD_PEPPER: 'test-password-pepper-32-characters-minimum',
    PASSWORD_ARGON2_MEMORY_KIB: '19456',
    PASSWORD_ARGON2_TIME_COST: '2',
    PASSWORD_ARGON2_PARALLELISM: '1',
    AUTH_SECURE_COOKIE: 'false',
    ALLOWED_ADMIN_ORIGINS: 'http://admin.example.test',
    LOGIN_RATE_LIMIT_MAX: '5',
    LOGIN_RATE_LIMIT_WINDOW_SECONDS: '900',
    LOGIN_LOCK_SECONDS: '900',
    MFA_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64url'),
    SUBSCRIPTION_ENCRYPTION_KEY: Buffer.alloc(32, 8).toString('base64url'),
    NOTIFICATION_EVENT_HMAC_SECRET: 'test-event-hmac-secret-32-characters-minimum',
    WEB_PUSH_ALLOWED_ORIGINS: 'http://admin.example.test',
    MFA_RECOVERY_HMAC_SECRET: 'test-mfa-recovery-hmac-secret-32-characters',
    MFA_RATE_LIMIT_MAX: '5',
    MFA_RATE_LIMIT_WINDOW_SECONDS: '300',
    MFA_TOTP_WINDOW: '1',
    STEP_UP_TTL_SECONDS: '600',
    API_KEY_HMAC_SECRET: 'test-api-key-hmac-secret-32-characters-minimum',
    API_KEY_LAST_USED_THROTTLE_SECONDS: '300',
    TRUSTED_PROXY_CIDRS: '127.0.0.1/32,::1/128',
    ...overrides,
  });
}
