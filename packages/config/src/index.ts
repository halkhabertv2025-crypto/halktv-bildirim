import { z } from 'zod';

const positiveInteger = (defaultValue: number, maximum: number) =>
  z.coerce.number().int().positive().max(maximum).default(defaultValue);

const environmentSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'staging', 'production']).default('development'),
    DATABASE_URL: z.url().startsWith('postgresql://'),
    REDIS_URL: z.url().startsWith('redis://'),
    PUSH_PROVIDER_MODE: z.literal('mock').default('mock'),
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
  });

export type AppConfig = z.infer<typeof environmentSchema>;

export function parseConfig(input: Record<string, string | undefined>): AppConfig {
  return environmentSchema.parse(input);
}
