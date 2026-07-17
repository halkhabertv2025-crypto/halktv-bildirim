import { z } from 'zod';

const positiveInteger = (defaultValue: number, maximum: number) =>
  z.coerce.number().int().positive().max(maximum).default(defaultValue);

const environmentSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'staging', 'production']).default('development'),
    DATABASE_URL: z.url().startsWith('postgresql://'),
    REDIS_URL: z.url().startsWith('redis://'),
    PUSH_PROVIDER_MODE: z.enum(['mock', 'real']).default('mock'),
    NOTIFICATION_RESOLVE_CONCURRENCY: positiveInteger(4, 100),
    NOTIFICATION_DELIVERY_CONCURRENCY: positiveInteger(8, 500),
    NOTIFICATION_MAX_ATTEMPTS: positiveInteger(5, 20),
    NOTIFICATION_RETRY_BACKOFF_MS: z
      .string()
      .regex(/^\d+(,\d+)*$/u)
      .default('0,5000,30000,120000,600000')
      .transform((value) => value.split(',').map(Number))
      .pipe(z.array(z.number().int().nonnegative()).min(1).max(20)),
    NOTIFICATION_BATCH_SIZE: positiveInteger(500, 500),
    NOTIFICATION_SCHEDULER_INTERVAL_MS: positiveInteger(60_000, 300_000),
    NOTIFICATION_RECIPIENT_VARIANCE_PERCENT: z.coerce.number().min(0).max(100).default(2),
    NOTIFICATION_RECIPIENT_VARIANCE_ABSOLUTE: positiveInteger(1000, 1_000_000),
    PROVIDER_CIRCUIT_FAILURE_PERCENT: z.coerce.number().min(1).max(100).default(50),
    PROVIDER_CIRCUIT_MIN_SAMPLES: positiveInteger(100, 10_000),
    PROVIDER_CIRCUIT_CONSECUTIVE_FAILURES: positiveInteger(20, 1000),
    MOCK_PROVIDER_DEFAULT_SCENARIO: z
      .enum([
        'success',
        'delivered',
        'invalid_token',
        'throttled',
        'timeout',
        'unavailable',
        'permanent_payload_error',
      ])
      .default('success'),
    FIREBASE_PROJECT_ID: z.string().min(1).optional(),
    FIREBASE_CREDENTIALS_REFERENCE: z.string().min(1).optional(),
    VAPID_SUBJECT: z.string().min(1).optional(),
    VAPID_PUBLIC_KEY: z.string().min(1).optional(),
    VAPID_PRIVATE_KEY_REFERENCE: z.string().min(1).optional(),
    WEB_PUSH_ALLOWED_ORIGINS: z
      .string()
      .default('')
      .transform((value) =>
        value
          .split(',')
          .map((origin) => origin.trim())
          .filter(Boolean),
      )
      .pipe(z.array(z.url()).max(20)),
    WEB_PUSH_SERVICE_WORKER_PATH: z.string().startsWith('/').default('/push-service-worker.js'),
    WEB_PUSH_SERVICE_WORKER_SCOPE: z.string().startsWith('/').default('/'),
    PROVIDER_TEST_MODE: z
      .enum(['true', 'false'])
      .default('false')
      .transform((value) => value === 'true'),
    PROVIDER_MAX_CONCURRENCY: positiveInteger(20, 500),
    MOBILE_ATTESTATION_MODE: z.enum(['disabled', 'log', 'enforce']).default('disabled'),
    SUBSCRIPTION_ENCRYPTION_KEY: z
      .string()
      .regex(
        /^[A-Za-z0-9_-]{43}$/u,
        'SUBSCRIPTION_ENCRYPTION_KEY must be a 32-byte base64url key.',
      ),
    NOTIFICATION_EVENT_HMAC_SECRET: z.string().min(32),
    NOTIFICATION_EVENT_TOKEN_TTL_SECONDS: positiveInteger(86_400, 604_800),
    SDK_EVENT_RATE_LIMIT_MAX: positiveInteger(120, 10_000),
    SDK_ORGANIZATION_SLUG: z.string().min(1).max(120).default('pulse-development'),
    JWT_ISSUER: z.string().min(1),
    JWT_AUDIENCE: z.string().min(1),
    JWT_KEY_ID: z.string().min(1),
    JWT_PRIVATE_KEY: z.string().min(1).optional(),
    JWT_PRIVATE_KEY_PATH: z.string().min(1).optional(),
    JWT_PUBLIC_KEY: z.string().min(1).optional(),
    JWT_PUBLIC_KEY_PATH: z.string().min(1).optional(),
    ACCESS_TOKEN_TTL_SECONDS: positiveInteger(900, 900),
    REFRESH_TOKEN_ABSOLUTE_TTL_SECONDS: positiveInteger(2_592_000, 2_592_000),
    REFRESH_TOKEN_IDLE_TTL_SECONDS: positiveInteger(604_800, 604_800),
    REFRESH_TOKEN_HMAC_SECRET: z.string().min(32),
    PASSWORD_PEPPER: z.string().min(32),
    PASSWORD_ARGON2_MEMORY_KIB: positiveInteger(65_536, 1_048_576),
    PASSWORD_ARGON2_TIME_COST: positiveInteger(3, 10),
    PASSWORD_ARGON2_PARALLELISM: positiveInteger(1, 16),
    AUTH_SECURE_COOKIE: z
      .enum(['true', 'false'])
      .default('false')
      .transform((value) => value === 'true'),
    ALLOWED_ADMIN_ORIGINS: z
      .string()
      .transform((value) =>
        value
          .split(',')
          .map((origin) => origin.trim())
          .filter(Boolean),
      )
      .pipe(z.array(z.url()).min(1)),
    LOGIN_RATE_LIMIT_MAX: positiveInteger(5, 100),
    LOGIN_RATE_LIMIT_WINDOW_SECONDS: positiveInteger(900, 86_400),
    LOGIN_LOCK_SECONDS: positiveInteger(900, 86_400),
    MFA_ENCRYPTION_KEY: z
      .string()
      .regex(/^[A-Za-z0-9_-]{43}$/u, 'MFA_ENCRYPTION_KEY must be a 32-byte base64url key.'),
    MFA_RECOVERY_HMAC_SECRET: z.string().min(32),
    MFA_RATE_LIMIT_MAX: positiveInteger(5, 100),
    MFA_RATE_LIMIT_WINDOW_SECONDS: positiveInteger(300, 3600),
    MFA_TOTP_WINDOW: z.coerce.number().int().min(0).max(1).default(1),
    STEP_UP_TTL_SECONDS: positiveInteger(600, 600),
    API_KEY_HMAC_SECRET: z.string().min(32),
    API_KEY_LAST_USED_THROTTLE_SECONDS: positiveInteger(300, 86_400),
    TRUSTED_PROXY_CIDRS: z
      .string()
      .default('')
      .transform((value) =>
        value
          .split(',')
          .map((cidr) => cidr.trim())
          .filter(Boolean),
      ),
  })
  .superRefine((config, context) => {
    if (!config.JWT_PRIVATE_KEY && !config.JWT_PRIVATE_KEY_PATH) {
      context.addIssue({
        code: 'custom',
        message: 'JWT_PRIVATE_KEY or JWT_PRIVATE_KEY_PATH is required.',
        path: ['JWT_PRIVATE_KEY'],
      });
    }
    if (!config.JWT_PUBLIC_KEY && !config.JWT_PUBLIC_KEY_PATH) {
      context.addIssue({
        code: 'custom',
        message: 'JWT_PUBLIC_KEY or JWT_PUBLIC_KEY_PATH is required.',
        path: ['JWT_PUBLIC_KEY'],
      });
    }
    if (config.NODE_ENV === 'production' && !config.AUTH_SECURE_COOKIE) {
      context.addIssue({
        code: 'custom',
        message: 'AUTH_SECURE_COOKIE must be true in production.',
        path: ['AUTH_SECURE_COOKIE'],
      });
    }
    if (config.NODE_ENV === 'production' && config.PUSH_PROVIDER_MODE !== 'real') {
      context.addIssue({
        code: 'custom',
        message: 'PUSH_PROVIDER_MODE must be real in production.',
        path: ['PUSH_PROVIDER_MODE'],
      });
    }
    if (config.PUSH_PROVIDER_MODE === 'real') {
      for (const [field, value] of [
        ['FIREBASE_PROJECT_ID', config.FIREBASE_PROJECT_ID],
        ['FIREBASE_CREDENTIALS_REFERENCE', config.FIREBASE_CREDENTIALS_REFERENCE],
        ['VAPID_SUBJECT', config.VAPID_SUBJECT],
        ['VAPID_PUBLIC_KEY', config.VAPID_PUBLIC_KEY],
        ['VAPID_PRIVATE_KEY_REFERENCE', config.VAPID_PRIVATE_KEY_REFERENCE],
      ] as const) {
        if (!value) {
          context.addIssue({
            code: 'custom',
            message: `${field} is required in real provider mode.`,
            path: [field],
          });
        }
      }
      if (config.WEB_PUSH_ALLOWED_ORIGINS.length === 0) {
        context.addIssue({
          code: 'custom',
          message: 'WEB_PUSH_ALLOWED_ORIGINS is required in real provider mode.',
          path: ['WEB_PUSH_ALLOWED_ORIGINS'],
        });
      }
    }
  });

export type AppConfig = z.infer<typeof environmentSchema>;

export function parseConfig(input: Record<string, string | undefined>): AppConfig {
  return environmentSchema.parse(input);
}
