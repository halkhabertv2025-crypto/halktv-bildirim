'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { Button, Card, Dialog, Field, Input, Select, Textarea } from '@pulse/ui';
import { useQuery } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import { useFieldArray, useForm } from 'react-hook-form';
import { z } from 'zod';
import { apiClient, ApiError, createIdempotencyKey } from '@/lib/api-client';
import { notificationFormSchema } from '@/lib/policy';
import type { NotificationRecord } from '@/lib/types';
import { PageHeader, PageSkeleton, QueryError } from './common';
import { useToast } from './toast';

const editorSchema = notificationFormSchema.extend({
  targets: z
    .array(
      z.object({
        type: z.enum([
          'all',
          'platform',
          'topic',
          'segment',
          'device',
          'external_user',
          'test_group',
        ]),
        include: z.boolean(),
        value: z.string(),
      }),
    )
    .min(1, 'En az bir hedef gereklidir.')
    .superRefine((targets, context) => {
      targets.forEach((target, index) => {
        if (target.type !== 'all' && !target.value.trim()) {
          context.addIssue({
            code: 'custom',
            path: [index, 'value'],
            message: 'Hedef değeri zorunludur.',
          });
        }
      });
    }),
});

type EditorValues = z.infer<typeof editorSchema>;

const defaults: EditorValues = {
  title: '',
  body: '',
  imageUrl: '',
  clickUrl: '',
  iconUrl: '',
  badgeUrl: '',
  category: '',
  locale: 'tr-TR',
  priority: 'normal',
  ttlSeconds: 21_600,
  collapseKey: '',
  customDataText: '{}',
  requireInteraction: false,
  silent: false,
  mutableContent: false,
  contentAvailable: false,
  targets: [{ type: 'all', include: true, value: '' }],
};

function safeText(value: unknown, fallback = ''): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return fallback;
}

function storedTargets(notification: NotificationRecord): EditorValues['targets'] {
  return (
    notification.targets?.map((raw) => {
      const type = safeText(
        raw.target_type ?? raw.targetType,
        'all',
      ) as EditorValues['targets'][number]['type'];
      const storedValue =
        raw.platform ??
        raw.topic_id ??
        raw.topicId ??
        raw.segment_id ??
        raw.segmentId ??
        raw.device_id ??
        raw.deviceId ??
        raw.external_user_id ??
        raw.externalUserId;
      const jsonValue = raw.value;
      const testGroup =
        jsonValue && typeof jsonValue === 'object' && !Array.isArray(jsonValue)
          ? (jsonValue as Readonly<Record<string, unknown>>).name
          : '';
      return {
        type,
        include: raw.include !== false,
        value: safeText(storedValue ?? testGroup),
      };
    }) ?? defaults.targets
  );
}

function requestTargets(targets: EditorValues['targets']): readonly Record<string, unknown>[] {
  return targets.map((target) => ({
    type: target.type,
    include: target.include,
    ...(target.type === 'platform' ? { platform: target.value } : {}),
    ...(target.type === 'topic' ? { topicSlug: target.value } : {}),
    ...(target.type === 'segment' ? { segmentId: target.value } : {}),
    ...(target.type === 'device' ? { deviceId: target.value } : {}),
    ...(target.type === 'external_user' ? { externalUserId: target.value } : {}),
    ...(target.type === 'test_group' ? { testGroup: target.value } : {}),
  }));
}

export function NotificationEditor({ notificationId }: { readonly notificationId?: string }) {
  const router = useRouter();
  const toast = useToast();
  const [previewPlatform, setPreviewPlatform] = useState<'web' | 'android' | 'ios'>('web');
  const [conflict, setConflict] = useState(false);
  const detail = useQuery({
    queryKey: ['notification', notificationId],
    enabled: Boolean(notificationId),
    queryFn: ({ signal }) =>
      apiClient.get<NotificationRecord>(`/notifications/${String(notificationId)}`, { signal }),
  });
  const form = useForm<EditorValues>({
    resolver: zodResolver(editorSchema),
    defaultValues: defaults,
  });
  const targets = useFieldArray({ control: form.control, name: 'targets' });
  const watched = form.watch();
  useEffect(() => {
    const notification = detail.data;
    if (!notification) return;
    form.reset({
      title: notification.title,
      body: notification.body,
      imageUrl: notification.imageUrl ?? '',
      clickUrl: notification.clickUrl ?? '',
      iconUrl: notification.iconUrl ?? '',
      badgeUrl: notification.badgeUrl ?? '',
      category: notification.category ?? '',
      locale: notification.locale ?? 'tr-TR',
      priority: notification.priority,
      ttlSeconds: notification.ttlSeconds ?? 21_600,
      collapseKey: '',
      customDataText: JSON.stringify(notification.customData ?? {}, null, 2),
      requireInteraction: false,
      silent: false,
      mutableContent: false,
      contentAvailable: false,
      targets: storedTargets(notification),
    });
  }, [detail.data, form]);
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (!form.formState.isDirty) return;
      event.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => {
      window.removeEventListener('beforeunload', warn);
    };
  }, [form.formState.isDirty]);

  const estimate = Number(detail.data?.expectedRecipientCount ?? 0);
  const summary = useMemo(() => {
    const included = watched.targets.filter((target) => target.include);
    const excluded = watched.targets.filter((target) => !target.include);
    return {
      included: included.map((target) => `${target.type}:${target.value || 'tümü'}`).join(', '),
      excluded: excluded.map((target) => `${target.type}:${target.value}`).join(', ') || 'Yok',
    };
  }, [watched.targets]);

  async function submit(values: EditorValues) {
    const payload = {
      title: values.title,
      body: values.body,
      imageUrl: values.imageUrl || undefined,
      clickUrl: values.clickUrl || undefined,
      iconUrl: values.iconUrl || undefined,
      badgeUrl: values.badgeUrl || undefined,
      category: values.category || undefined,
      locale: values.locale,
      priority: values.priority,
      ttlSeconds: values.ttlSeconds,
      collapseKey: values.collapseKey || undefined,
      customData: JSON.parse(values.customDataText) as Readonly<Record<string, unknown>>,
      requireInteraction: values.requireInteraction,
      silent: values.silent,
      mutableContent: values.mutableContent,
      contentAvailable: values.contentAvailable,
      targets: requestTargets(values.targets),
    };
    try {
      const response = notificationId
        ? await apiClient.patch<NotificationRecord>(
            `/notifications/${notificationId}`,
            payload,
            detail.data ? { ifMatchVersion: detail.data.version } : {},
          )
        : await apiClient.post<NotificationRecord>('/notifications', payload, {
            idempotencyKey: createIdempotencyKey('admin-create'),
          });
      form.reset(values);
      toast.show(notificationId ? 'Taslak güncellendi.' : 'Taslak oluşturuldu.', 'success');
      router.push(`/notifications/${response.id}`);
    } catch (error: unknown) {
      if (error instanceof ApiError && error.status === 409) {
        setConflict(true);
        return;
      }
      toast.show(error instanceof ApiError ? error.message : 'Taslak kaydedilemedi.', 'error');
    }
  }
  if (notificationId && detail.isLoading) return <PageSkeleton />;
  if (notificationId && detail.error)
    return <QueryError error={detail.error} retry={() => void detail.refetch()} />;
  return (
    <>
      <PageHeader
        eyebrow="Güvenli içerik üretimi"
        title={notificationId ? 'Bildirimi düzenle' : 'Yeni bildirim'}
        description="İçerik, hedef, teslimat ve güvenlik özetini tek akışta tamamlayın."
        actions={
          <Button
            variant="secondary"
            onClick={() => {
              if (
                !form.formState.isDirty ||
                window.confirm('Kaydedilmemiş değişiklikler silinsin mi?')
              ) {
                router.back();
              }
            }}
          >
            Vazgeç
          </Button>
        }
      />
      {detail.data?.status === 'approved' ? (
        <div className="inline-warning" role="alert">
          Bu içerik onaylıdır. Kaydetmek mevcut onayı geçersiz kılar ve sürümü artırır.
        </div>
      ) : null}
      <form onSubmit={(event) => void form.handleSubmit(submit)(event)} className="stack">
        <Card>
          <span className="eyebrow">01 · İçerik</span>
          <div className="form-grid">
            <Field
              label="Başlık"
              description={`${String(watched.title.length)} / 160`}
              error={form.formState.errors.title?.message}
              required
            >
              <Input {...form.register('title')} maxLength={160} />
            </Field>
            <Field label="Kategori" error={form.formState.errors.category?.message}>
              <Input {...form.register('category')} maxLength={80} />
            </Field>
            <div className="span-two">
              <Field
                label="Bildirim metni"
                description={`${String(watched.body.length)} / 500`}
                error={form.formState.errors.body?.message}
                required
              >
                <Textarea {...form.register('body')} maxLength={500} />
              </Field>
            </div>
            <Field label="Tıklama adresi" error={form.formState.errors.clickUrl?.message}>
              <Input {...form.register('clickUrl')} type="url" />
            </Field>
            <Field label="Görsel adresi" error={form.formState.errors.imageUrl?.message}>
              <Input {...form.register('imageUrl')} type="url" />
            </Field>
            <Field label="Web ikonu" error={form.formState.errors.iconUrl?.message}>
              <Input {...form.register('iconUrl')} type="url" />
            </Field>
            <Field label="Web rozeti" error={form.formState.errors.badgeUrl?.message}>
              <Input {...form.register('badgeUrl')} type="url" />
            </Field>
            <Field label="Dil">
              <Input {...form.register('locale')} />
            </Field>
            <div className="span-two">
              <Field
                label="Özel veri"
                description="Yalnız doğrulanmış JSON nesnesi; sır veya ham abonelik verisi eklemeyin."
                error={form.formState.errors.customDataText?.message}
              >
                <Textarea className="code" {...form.register('customDataText')} />
              </Field>
            </div>
          </div>
        </Card>
        <Card>
          <span className="eyebrow">02 · Hedefleme</span>
          <p className="muted">
            Yalnız yapılandırılmış hedefler kabul edilir. Serbest SQL çalıştırılamaz.
          </p>
          <div className="stack">
            {targets.fields.map((field, index) => {
              const type = watched.targets[index]?.type ?? 'all';
              const targetPath = ['targets', index].join('.') as `targets.${number}`;
              return (
                <div className="target-row" key={field.id}>
                  <Field label="Kural">
                    <Select
                      {...form.register(`${targetPath}.include`)}
                      value={watched.targets[index]?.include ? 'true' : 'false'}
                      onChange={(event) => {
                        form.setValue(`${targetPath}.include`, event.target.value === 'true', {
                          shouldDirty: true,
                        });
                      }}
                    >
                      <option value="true">Dahil et</option>
                      <option value="false">Hariç tut</option>
                    </Select>
                  </Field>
                  <Field label="Hedef türü">
                    <Select {...form.register(`${targetPath}.type`)}>
                      <option value="all">Tüm aktif aboneler</option>
                      <option value="platform">Platform</option>
                      <option value="topic">Konu</option>
                      <option value="segment">Segment kimliği</option>
                      <option value="device">Cihaz kimliği</option>
                      <option value="external_user">Harici kullanıcı kimliği</option>
                      <option value="test_group">Test grubu</option>
                    </Select>
                  </Field>
                  <Field
                    label="Değer"
                    error={form.formState.errors.targets?.[index]?.value?.message}
                  >
                    {type === 'platform' ? (
                      <Select {...form.register(`${targetPath}.value`)}>
                        <option value="">Platform seçin</option>
                        <option value="web">Web</option>
                        <option value="android">Android</option>
                        <option value="ios">iOS</option>
                      </Select>
                    ) : (
                      <Input
                        {...form.register(`${targetPath}.value`)}
                        disabled={type === 'all'}
                        placeholder={type === 'topic' ? 'breaking-news' : 'UUID veya grup adı'}
                      />
                    )}
                  </Field>
                  <Button
                    variant="ghost"
                    disabled={targets.fields.length === 1}
                    onClick={() => {
                      targets.remove(index);
                    }}
                  >
                    Kaldır
                  </Button>
                </div>
              );
            })}
            <Button
              variant="secondary"
              onClick={() => {
                targets.append({ type: 'platform', include: true, value: '' });
              }}
            >
              Hedef kuralı ekle
            </Button>
          </div>
        </Card>
        <Card>
          <span className="eyebrow">03 · Teslimat</span>
          <div className="form-grid">
            <Field label="Öncelik">
              <Select {...form.register('priority')}>
                <option value="low">Düşük</option>
                <option value="normal">Normal</option>
                <option value="high">Yüksek</option>
                <option value="breaking">Son dakika</option>
              </Select>
            </Field>
            <Field label="TTL (saniye)" error={form.formState.errors.ttlSeconds?.message}>
              <Input type="number" {...form.register('ttlSeconds', { valueAsNumber: true })} />
            </Field>
            <Field label="Collapse key">
              <Input {...form.register('collapseKey')} />
            </Field>
            <div className="field">
              <span className="field-label">Platform seçenekleri</span>
              {[
                ['requireInteraction', 'Web: etkileşim iste'],
                ['silent', 'Sessiz bildirim'],
                ['mutableContent', 'iOS: mutable-content'],
                ['contentAvailable', 'iOS: content-available'],
              ].map(([name, label]) => (
                <label key={name}>
                  <input
                    type="checkbox"
                    {...form.register(
                      name as keyof Pick<
                        EditorValues,
                        'requireInteraction' | 'silent' | 'mutableContent' | 'contentAvailable'
                      >,
                    )}
                  />{' '}
                  {label}
                </label>
              ))}
            </div>
          </div>
        </Card>
        <div className="two-column">
          <Card>
            <span className="eyebrow">04 · Önizleme</span>
            <div className="tabs" role="tablist" aria-label="Platform önizlemesi">
              {(['web', 'android', 'ios'] as const).map((platform) => (
                <button
                  key={platform}
                  type="button"
                  role="tab"
                  aria-selected={previewPlatform === platform}
                  className={previewPlatform === platform ? 'tab tab-active' : 'tab'}
                  onClick={() => {
                    setPreviewPlatform(platform);
                  }}
                >
                  {platform}
                </button>
              ))}
            </div>
            <div className="preview" role="tabpanel">
              <div className="preview-notification">
                <small>
                  {previewPlatform.toUpperCase()} · Görünüm işletim sistemine göre değişir
                </small>
                <strong>{watched.title || 'Bildirim başlığı'}</strong>
                <span>{watched.body || 'Bildirim metni burada görünür.'}</span>
              </div>
            </div>
          </Card>
          <Card>
            <span className="eyebrow">05 · Güvenlik özeti</span>
            <div className="safety-summary">
              <span>
                Öncelik <strong>{watched.priority}</strong>
              </span>
              <span>
                Tahmini kitle <strong>{estimate || 'Gönderimde kesinleşecek'}</strong>
              </span>
              <span>
                Dahil <strong>{summary.included || '—'}</strong>
              </span>
              <span>
                Hariç <strong>{summary.excluded}</strong>
              </span>
              <span>
                Onay{' '}
                <strong>
                  {watched.priority === 'breaking' ? 'Zorunlu çift kontrol' : 'Politikaya bağlı'}
                </strong>
              </span>
              <span>
                Gönderim <strong>Bu ekranda sağlayıcı çağrısı yok</strong>
              </span>
            </div>
            <Button
              type="submit"
              disabled={form.formState.isSubmitting}
              style={{ marginTop: '1rem' }}
            >
              {form.formState.isSubmitting
                ? 'Kaydediliyor…'
                : notificationId
                  ? 'Değişiklikleri kaydet'
                  : 'Taslağı oluştur'}
            </Button>
          </Card>
        </div>
      </form>
      <Dialog
        open={conflict}
        title="Sürüm çakışması"
        description="Başka bir editör bu taslağı güncelledi. Değişiklikler sessizce üzerine yazılmadı."
        onClose={() => {
          setConflict(false);
        }}
      >
        <div className="dialog-body form-stack">
          <div className="inline-warning">
            Sunucudaki güncel sürüm yeniden yüklenmeden kayıt yapılamaz. Kendi değişikliklerinizi
            başka bir yere kopyalayıp güncel değeri karşılaştırın.
          </div>
          <div className="inline-actions">
            <Button
              onClick={() => {
                setConflict(false);
                void detail.refetch();
              }}
            >
              Sunucu sürümünü yükle
            </Button>
            <Button
              variant="secondary"
              onClick={() => {
                setConflict(false);
              }}
            >
              Formda kal
            </Button>
          </div>
        </div>
      </Dialog>
    </>
  );
}
