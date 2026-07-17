import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  decodeCursor,
  encodeCursor,
  NotificationError,
  notificationInputSchema,
  validateSegmentRuleTree,
} from '../src/notifications/notification.types.js';

describe('notification request and audience primitives', () => {
  it('accepts only the allowlisted segment DSL', () => {
    expect(() => {
      validateSegmentRuleTree({
        version: 1,
        operator: 'and',
        rules: [
          { field: 'platform', operator: 'in', value: ['web', 'android'] },
          { field: 'last_seen_at', operator: 'gte', value: 'P30D' },
          { field: 'topic', operator: 'contains', value: 'breaking-news' },
        ],
      });
    }).not.toThrow();
    expect(() => {
      validateSegmentRuleTree({
        version: 1,
        operator: 'and',
        rules: [{ field: 'sql', operator: 'raw', value: 'DROP TABLE devices' }],
      });
    }).toThrow(NotificationError);
  });

  it('rejects blank authoring text and malformed target selectors', () => {
    expect(
      notificationInputSchema.safeParse({ title: ' \t ', body: 'body', targets: [{ type: 'all' }] })
        .success,
    ).toBe(false);
    expect(
      notificationInputSchema.safeParse({
        title: 'title',
        body: '\n',
        targets: [{ type: 'topic' }],
      }).success,
    ).toBe(false);
  });

  it('round-trips cursor pagination and rejects tampering', () => {
    const id = randomUUID();
    const createdAt = new Date('2026-07-15T12:00:00.000Z');
    expect(decodeCursor(encodeCursor({ id, createdAt }))).toEqual({ id, createdAt });
    expect(() => decodeCursor('not-a-valid-cursor')).toThrow(NotificationError);
  });
});
