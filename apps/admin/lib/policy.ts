import { z } from 'zod';
import type { Permission } from './types';

export interface NavigationItem {
  readonly href: string;
  readonly label: string;
  readonly shortLabel: string;
  readonly permission?: Permission | readonly Permission[];
}

export const navigationItems: readonly NavigationItem[] = [
  { href: '/dashboard', label: 'Genel Bakış', shortLabel: 'GB' },
  {
    href: '/notifications',
    label: 'Bildirimler',
    shortLabel: 'BL',
    permission: 'notifications.read',
  },
  {
    href: '/approvals',
    label: 'Onaylar',
    shortLabel: 'ON',
    permission: 'notifications.approve',
  },
  { href: '/devices', label: 'Cihazlar', shortLabel: 'CZ', permission: 'devices.read' },
  {
    href: '/subscriptions',
    label: 'Abonelikler',
    shortLabel: 'AB',
    permission: 'devices.read',
  },
  {
    href: '/topics',
    label: 'Konular',
    shortLabel: 'KO',
    permission: ['devices.read', 'segments.read'],
  },
  { href: '/segments', label: 'Segmentler', shortLabel: 'SG', permission: 'segments.read' },
  {
    href: '/providers',
    label: 'Sağlayıcılar',
    shortLabel: 'SL',
    permission: ['settings.manage', 'operations.manage'],
  },
  {
    href: '/operations',
    label: 'Operasyonlar',
    shortLabel: 'OP',
    permission: 'operations.manage',
  },
  {
    href: '/api-keys',
    label: 'API Anahtarları',
    shortLabel: 'AK',
    permission: 'api_keys.manage',
  },
  {
    href: '/security-events',
    label: 'Güvenlik Olayları',
    shortLabel: 'GV',
    permission: 'audit.read',
  },
  { href: '/account', label: 'Hesabım', shortLabel: 'HS' },
];

export function hasPermission(
  permissions: readonly string[],
  required?: Permission | readonly Permission[],
): boolean {
  if (!required) return true;
  const requiredPermissions: readonly Permission[] =
    typeof required === 'string' ? [required] : required;
  return requiredPermissions.some((value) => permissions.includes(value));
}

export function availableNavigation(permissions: readonly string[]): readonly NavigationItem[] {
  return navigationItems.filter((item) => hasPermission(permissions, item.permission));
}

export const targetSchema = z
  .object({
    type: z.enum(['all', 'platform', 'topic', 'segment', 'device', 'external_user', 'test_group']),
    include: z.boolean(),
    value: z.string().trim().optional(),
  })
  .superRefine((target, context) => {
    if (target.type !== 'all' && !target.value) {
      context.addIssue({ code: 'custom', path: ['value'], message: 'Hedef değeri zorunludur.' });
    }
  });

export const notificationFormSchema = z.object({
  title: z.string().regex(/\S/u, 'Başlık boş bırakılamaz.').max(160),
  body: z.string().regex(/\S/u, 'Metin boş bırakılamaz.').max(500),
  imageUrl: z.union([z.literal(''), z.url('Geçerli bir görsel adresi girin.')]),
  clickUrl: z.union([z.literal(''), z.url('Geçerli bir tıklama adresi girin.')]),
  iconUrl: z.union([z.literal(''), z.url('Geçerli bir ikon adresi girin.')]),
  badgeUrl: z.union([z.literal(''), z.url('Geçerli bir rozet adresi girin.')]),
  category: z.string().max(80),
  locale: z.string().min(2).max(16),
  priority: z.enum(['low', 'normal', 'high', 'breaking']),
  ttlSeconds: z.number().int().min(0).max(2_419_200),
  collapseKey: z.string().max(128),
  customDataText: z.string().superRefine((value, context) => {
    try {
      const parsed: unknown = JSON.parse(value);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        context.addIssue({ code: 'custom', message: 'Özel veri bir JSON nesnesi olmalıdır.' });
      }
    } catch {
      context.addIssue({ code: 'custom', message: 'Özel veri geçerli JSON olmalıdır.' });
    }
  }),
  requireInteraction: z.boolean(),
  silent: z.boolean(),
  mutableContent: z.boolean(),
  contentAvailable: z.boolean(),
});

export const segmentRuleSchema = z.object({
  field: z.enum(['platform', 'topic', 'last_seen_at']),
  operator: z.enum(['in', 'contains', 'gte']),
  value: z.string().trim().min(1),
});

export function recipientVarianceExceeded(
  expected: number,
  actual: number,
  absoluteThreshold = 1000,
  percentageThreshold = 2,
): boolean {
  return (
    Math.abs(expected - actual) >
    Math.max(absoluteThreshold, expected * (percentageThreshold / 100))
  );
}

export function confirmationPhrase(count: number, breaking: boolean): string {
  return breaking ? `${String(count)} KİŞİYE GÖNDER` : 'GÖNDERİMİ ONAYLIYORUM';
}

const sensitiveKey = /(?:token|endpoint|p256dh|auth|secret|cipher|hash|private.?key)/iu;

export function redactSensitive(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactSensitive);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Readonly<Record<string, unknown>>).map(([key, nested]) => [
        key,
        sensitiveKey.test(key) ? '[GİZLENDİ]' : redactSensitive(nested),
      ]),
    );
  }
  return value;
}

export function fingerprintPrefix(value: string | null | undefined): string {
  return value ? `${value.slice(0, 8)}…` : '—';
}
