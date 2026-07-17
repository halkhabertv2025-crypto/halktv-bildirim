import { describe, expect, it } from 'vitest';
import {
  availableNavigation,
  confirmationPhrase,
  notificationFormSchema,
  recipientVarianceExceeded,
  redactSensitive,
  segmentRuleSchema,
  targetSchema,
} from '../lib/policy';

const validForm = {
  title: ' Başlık ',
  body: ' Metin ',
  imageUrl: '',
  clickUrl: '',
  iconUrl: '',
  badgeUrl: '',
  category: 'news',
  locale: 'tr-TR',
  priority: 'normal' as const,
  ttlSeconds: 60,
  collapseKey: '',
  customDataText: '{"articleId":"42"}',
  requireInteraction: false,
  silent: false,
  mutableContent: false,
  contentAvailable: false,
};

describe('admin safety policy', () => {
  it('filters navigation by permission without hiding account access', () => {
    const paths = availableNavigation(['notifications.read']).map((item) => item.href);
    expect(paths).toContain('/notifications');
    expect(paths).toContain('/account');
    expect(paths).not.toContain('/operations');
    expect(paths).not.toContain('/api-keys');
  });

  it('rejects whitespace content and invalid custom JSON', () => {
    expect(notificationFormSchema.safeParse({ ...validForm, title: '\t\n' }).success).toBe(false);
    expect(
      notificationFormSchema.safeParse({ ...validForm, customDataText: '["not-an-object"]' })
        .success,
    ).toBe(false);
    expect(notificationFormSchema.safeParse(validForm).success).toBe(true);
  });

  it('requires a value for structured targets except all', () => {
    expect(targetSchema.safeParse({ type: 'segment', include: true, value: '' }).success).toBe(
      false,
    );
    expect(targetSchema.safeParse({ type: 'all', include: true }).success).toBe(true);
  });

  it('allows only documented segment fields and operators', () => {
    expect(
      segmentRuleSchema.safeParse({ field: 'topic', operator: 'contains', value: 'world' }).success,
    ).toBe(true);
    expect(
      segmentRuleSchema.safeParse({ field: 'sql', operator: 'raw', value: '1=1' }).success,
    ).toBe(false);
  });

  it('calculates variance and uses stronger breaking confirmation', () => {
    expect(recipientVarianceExceeded(10_000, 10_100)).toBe(false);
    expect(recipientVarianceExceeded(10_000, 12_000)).toBe(true);
    expect(confirmationPhrase(12_000, true)).toBe('12000 KİŞİYE GÖNDER');
    expect(confirmationPhrase(12_000, false)).toBe('GÖNDERİMİ ONAYLIYORUM');
  });

  it('redacts nested secrets while preserving operational fields', () => {
    expect(
      redactSensitive({
        status: 'active',
        tokenCiphertext: 'cipher',
        nested: { endpoint: 'https://push.example.test', accepted: 4 },
      }),
    ).toEqual({
      status: 'active',
      tokenCiphertext: '[GİZLENDİ]',
      nested: { endpoint: '[GİZLENDİ]', accepted: 4 },
    });
  });
});
