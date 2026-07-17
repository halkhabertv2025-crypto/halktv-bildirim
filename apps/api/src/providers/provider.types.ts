import { z } from 'zod';
import { NotificationError } from '../notifications/notification.types.js';

const metadataSchema = z.object({
  appVersion: z.string().max(64).optional(),
  sdkVersion: z.string().max(64).optional(),
  osName: z.string().max(64).optional(),
  osVersion: z.string().max(64).optional(),
  browserName: z.string().max(64).optional(),
  browserVersion: z.string().max(64).optional(),
  deviceModel: z.string().max(160).optional(),
  locale: z.string().max(16).optional(),
  timezone: z.string().max(64).optional(),
});

const baseRegistrationSchema = z.object({
  installationId: z.string().min(8).max(190),
  environment: z.enum(['development', 'staging', 'production']),
  externalUserId: z.string().min(1).max(190).optional(),
  device: metadataSchema.default({}),
  topicSlugs: z.array(z.string().min(1).max(80)).max(100).default([]),
});

const mobileRegistrationSchema = baseRegistrationSchema.extend({
  platform: z.enum(['android', 'ios']),
  push: z.object({
    provider: z.literal('fcm'),
    token: z.string().min(16).max(8192),
  }),
});

const webRegistrationSchema = baseRegistrationSchema.extend({
  platform: z.literal('web'),
  push: z.object({
    provider: z.literal('web_push'),
    subscription: z.object({
      endpoint: z.url().max(8192),
      keys: z.object({
        p256dh: z.string().min(16).max(4096),
        auth: z.string().min(8).max(1024),
      }),
    }),
  }),
});

export const deviceRegistrationSchema = z.discriminatedUnion('platform', [
  mobileRegistrationSchema,
  webRegistrationSchema,
]);

export const devicePatchSchema = metadataSchema.extend({
  externalUserId: z.string().min(1).max(190).nullable().optional(),
});

export const topicUpdateSchema = z.object({
  topicSlugs: z.array(z.string().min(1).max(80)).max(100),
});

export const providerTestSchema = z.object({
  subscriptionId: z.uuid(),
  confirmation: z.literal('SEND_ONE_TEST_NOTIFICATION'),
});

export const eventIngestionSchema = z.object({
  eventId: z.string().min(8).max(190),
  eventType: z.enum(['displayed', 'opened', 'clicked', 'dismissed']),
  eventToken: z.string().min(32).max(4096),
  occurredAt: z.iso.datetime(),
  metadata: z
    .record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]))
    .default({}),
});

export type DeviceRegistrationInput = z.infer<typeof deviceRegistrationSchema>;
export type DevicePatchInput = z.infer<typeof devicePatchSchema>;
export type EventIngestionInput = z.infer<typeof eventIngestionSchema>;

export function parseProviderInput<Output>(schema: z.ZodType<Output>, value: unknown): Output {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  throw new NotificationError(
    'VALIDATION_ERROR',
    400,
    'Request validation failed.',
    result.error.issues.map((issue) => ({
      field: issue.path.join('.'),
      message: issue.message,
    })),
  );
}

export function validateWebPushEndpoint(endpoint: string): void {
  const url = new URL(endpoint);
  if (url.protocol !== 'https:') {
    throw new NotificationError(
      'INVALID_WEB_PUSH_SUBSCRIPTION',
      400,
      'Web Push endpoint must use HTTPS.',
    );
  }
}

export function validateWebPushKey(value: string, field: string): void {
  if (!/^[A-Za-z0-9_-]+={0,2}$/u.test(value)) {
    throw new NotificationError(
      'INVALID_WEB_PUSH_SUBSCRIPTION',
      400,
      `Web Push ${field} must be base64url encoded.`,
    );
  }
}
