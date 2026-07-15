import { createHash } from 'node:crypto';
import { z } from 'zod';

export class NotificationError extends Error {
  public constructor(
    public readonly code: string,
    public readonly statusCode: number,
    message: string,
    public readonly details?: readonly { readonly field: string; readonly message: string }[],
  ) {
    super(message);
    this.name = 'NotificationError';
  }
}

const targetSchema = z
  .object({
    type: z.enum(['all', 'platform', 'topic', 'segment', 'device', 'external_user', 'test_group']),
    include: z.boolean().default(true),
    platform: z.enum(['web', 'android', 'ios']).optional(),
    topicId: z.uuid().optional(),
    topicSlug: z.string().min(1).max(80).optional(),
    segmentId: z.uuid().optional(),
    deviceId: z.uuid().optional(),
    externalUserId: z.uuid().optional(),
    testGroup: z.string().min(1).max(160).optional(),
  })
  .superRefine((target, context) => {
    const valid =
      target.type === 'all' ||
      (target.type === 'platform' && Boolean(target.platform)) ||
      (target.type === 'topic' && Boolean(target.topicId ?? target.topicSlug)) ||
      (target.type === 'segment' && Boolean(target.segmentId)) ||
      (target.type === 'device' && Boolean(target.deviceId)) ||
      (target.type === 'external_user' && Boolean(target.externalUserId)) ||
      (target.type === 'test_group' && Boolean(target.testGroup));
    if (!valid) context.addIssue({ code: 'custom', message: 'Target selector is missing.' });
  });

export const notificationInputSchema = z.object({
  externalId: z.string().min(1).max(190).optional(),
  title: z.string().regex(/\S/u).max(160),
  body: z.string().regex(/\S/u).max(500),
  imageUrl: z.url().max(2048).optional(),
  clickUrl: z.url().max(2048).optional(),
  iconUrl: z.url().max(2048).optional(),
  badgeUrl: z.url().max(2048).optional(),
  category: z.string().max(80).optional(),
  priority: z.enum(['low', 'normal', 'high', 'breaking']).default('normal'),
  ttlSeconds: z.number().int().min(0).max(2_419_200).default(21_600),
  locale: z.string().min(2).max(16).default('tr-TR'),
  customData: z.record(z.string(), z.unknown()).default({}),
  collapseKey: z.string().max(128).optional(),
  requireInteraction: z.boolean().default(false),
  silent: z.boolean().default(false),
  mutableContent: z.boolean().default(false),
  contentAvailable: z.boolean().default(false),
  targets: z.array(targetSchema).min(1),
});

export const patchNotificationSchema = notificationInputSchema
  .omit({ targets: true })
  .partial()
  .extend({
    targets: z.array(targetSchema).min(1).optional(),
  });

export const sendSchema = z.object({
  expectedRecipientCount: z.number().int().nonnegative(),
  notificationVersion: z.number().int().positive(),
  confirmationToken: z.string().min(1).optional(),
});
export const scheduleSchema = sendSchema.extend({ scheduledAt: z.iso.datetime() });

const segmentRuleSchema = z.discriminatedUnion('field', [
  z.object({
    field: z.literal('platform'),
    operator: z.literal('in'),
    value: z.array(z.enum(['web', 'android', 'ios'])).min(1),
  }),
  z.object({
    field: z.literal('last_seen_at'),
    operator: z.literal('gte'),
    value: z.string().regex(/^P(?:[1-9]\d*)D$/u),
  }),
  z.object({
    field: z.literal('topic'),
    operator: z.literal('contains'),
    value: z.string().min(1).max(80),
  }),
]);
const segmentRuleTreeSchema = z.object({
  version: z.literal(1),
  operator: z.literal('and'),
  rules: z.array(segmentRuleSchema).min(1).max(20),
});

export function validateSegmentRuleTree(value: unknown): void {
  if (!segmentRuleTreeSchema.safeParse(value).success)
    throw new NotificationError(
      'INVALID_SEGMENT_RULE',
      422,
      'Segment uses an unsupported audience rule.',
    );
}

export type NotificationInput = z.infer<typeof notificationInputSchema>;
export type NotificationTargetInput = z.infer<typeof targetSchema>;

export function parseOrThrow<Output>(schema: z.ZodType<Output>, value: unknown): Output {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  throw new NotificationError(
    'VALIDATION_ERROR',
    400,
    'Request validation failed.',
    result.error.issues.map((issue) => ({ field: issue.path.join('.'), message: issue.message })),
  );
}

export function requestHash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

export function encodeCursor(value: { readonly createdAt: Date; readonly id: string }): string {
  return Buffer.from(
    JSON.stringify({ createdAt: value.createdAt.toISOString(), id: value.id }),
  ).toString('base64url');
}

export function decodeCursor(
  value?: string,
): { readonly createdAt: Date; readonly id: string } | null {
  if (!value) return null;
  try {
    const parsed = z
      .object({ createdAt: z.iso.datetime(), id: z.uuid() })
      .parse(JSON.parse(Buffer.from(value, 'base64url').toString('utf8')));
    return { createdAt: new Date(parsed.createdAt), id: parsed.id };
  } catch {
    throw new NotificationError('INVALID_CURSOR', 400, 'Pagination cursor is invalid.');
  }
}
