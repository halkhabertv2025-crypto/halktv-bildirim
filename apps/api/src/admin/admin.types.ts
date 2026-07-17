import { z } from 'zod';
import { NotificationError } from '../notifications/notification.types.js';

const slug = z
  .string()
  .trim()
  .min(2)
  .max(80)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u, 'Use a lowercase kebab-case slug.');

export const topicInputSchema = z
  .object({
    name: z.string().trim().min(2).max(160),
    slug,
    description: z.string().trim().max(500).nullable().optional(),
    isPublic: z.boolean().default(true),
  })
  .strict();

const conditionSchema = z.discriminatedUnion('field', [
  z
    .object({
      field: z.literal('platform'),
      operator: z.literal('in'),
      value: z
        .array(z.enum(['web', 'android', 'ios']))
        .min(1)
        .max(3),
    })
    .strict(),
  z
    .object({
      field: z.literal('topic'),
      operator: z.literal('contains'),
      value: slug,
    })
    .strict(),
  z
    .object({
      field: z.literal('last_seen_at'),
      operator: z.literal('gte'),
      value: z.string().regex(/^P(?:[1-9]\d*)D$/u),
    })
    .strict(),
]);

const groupSchema = z
  .object({
    version: z.literal(1),
    operator: z.literal('and'),
    rules: z.array(conditionSchema).min(1).max(20),
  })
  .strict();

export const segmentInputSchema = z
  .object({
    name: z.string().trim().min(2).max(160),
    slug,
    description: z.string().trim().max(500).nullable().optional(),
    isDynamic: z.boolean().default(true),
    ruleTree: groupSchema,
  })
  .strict();

export function parseAdminInput<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new NotificationError(
      'VALIDATION_ERROR',
      422,
      result.error.issues.map((issue) => issue.message).join(' '),
    );
  }
  return result.data;
}
