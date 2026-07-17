'use client';

import {
  Button,
  DataTable,
  Dialog,
  EmptyState,
  Field,
  Input,
  Select,
  StatusBadge,
  Textarea,
} from '@pulse/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type SyntheticEvent } from 'react';
import { apiClient } from '@/lib/api-client';
import { useAuth } from '@/lib/auth';
import { fingerprintPrefix, hasPermission, redactSensitive } from '@/lib/policy';
import type {
  CursorPage,
  DeviceRecord,
  SegmentRecord,
  SubscriptionRecord,
  TopicRecord,
} from '@/lib/types';
import {
  formatDate,
  formatNumber,
  PageHeader,
  PageSkeleton,
  QueryError,
  RefreshButton,
} from './common';
import { useToast } from './toast';

export function DevicesScreen() {
  const { user } = useAuth();
  const [platform, setPlatform] = useState('');
  const [cursor, setCursor] = useState<string | null>(null);
  const query = useQuery({
    queryKey: ['devices', platform, cursor],
    queryFn: ({ signal }) => {
      const params = new URLSearchParams({ limit: '50' });
      if (platform) params.set('platform', platform);
      if (cursor) params.set('cursor', cursor);
      return apiClient.get<CursorPage<DeviceRecord>>(`/devices?${params.toString()}`, { signal });
    },
  });
  if (query.isLoading) return <PageSkeleton />;
  if (query.error) return <QueryError error={query.error} retry={() => void query.refetch()} />;
  const devices = query.data?.data ?? [];
  return (
    <>
      <PageHeader
        eyebrow="Kitle envanteri"
        title="Cihazlar"
        description="Kurulum kimliği ve uygulama bilgileri maskeli, ham abonelik verileri görünmeden listelenir."
        actions={<RefreshButton onClick={() => void query.refetch()} />}
      />
      <div className="filters">
        <Field label="Platform">
          <Select
            value={platform}
            onChange={(event) => {
              setPlatform(event.target.value);
            }}
          >
            <option value="">Tümü</option>
            <option value="web">Web</option>
            <option value="android">Android</option>
            <option value="ios">iOS</option>
          </Select>
        </Field>
      </div>
      {devices.length === 0 ? (
        <EmptyState title="Cihaz bulunamadı" description="Seçili filtrede kayıt yok." />
      ) : (
        <DataTable
          caption="Cihaz listesi"
          headers={[
            'Kurulum kimliği',
            'Platform',
            'Ortam',
            'Harici kullanıcı',
            'İlk görülme',
            'Son görülme',
            'Durum',
          ]}
        >
          {devices.map((device) => (
            <tr key={device.id}>
              <td>
                <span className="code">{fingerprintPrefix(device.installationId)}</span>
              </td>
              <td>
                <StatusBadge status={device.platform}>{device.platform}</StatusBadge>
              </td>
              <td>{device.environment}</td>
              <td>{device.externalUserId ? fingerprintPrefix(device.externalUserId) : 'Anonim'}</td>
              <td>{formatDate(device.firstSeenAt)}</td>
              <td>{formatDate(device.lastSeenAt)}</td>
              <td>
                <StatusBadge status="active">aktif</StatusBadge>
              </td>
            </tr>
          ))}
        </DataTable>
      )}
      <div className="page-actions" style={{ marginTop: '1rem' }}>
        <Button
          variant="secondary"
          disabled={!cursor}
          onClick={() => {
            setCursor(null);
          }}
        >
          Başa dön
        </Button>
        <Button
          variant="secondary"
          disabled={!query.data?.nextCursor}
          onClick={() => {
            setCursor(query.data?.nextCursor ?? null);
          }}
        >
          Sonraki
        </Button>
        {!hasPermission(user?.permissions ?? [], 'devices.manage') ? (
          <small className="muted">Değişiklik işlemleri için devices.manage yetkisi gerekir.</small>
        ) : null}
      </div>
    </>
  );
}

export function SubscriptionsScreen() {
  const { user } = useAuth();
  const toast = useToast();
  const client = useQueryClient();
  const [selected, setSelected] = useState<SubscriptionRecord | null>(null);
  const [operation, setOperation] = useState<'validate' | 'deactivate' | null>(null);
  const query = useQuery({
    queryKey: ['subscriptions'],
    queryFn: ({ signal }) =>
      apiClient.get<{ readonly data: readonly SubscriptionRecord[] }>('/subscriptions', { signal }),
  });
  async function mutate() {
    if (!selected || !operation) return;
    try {
      await apiClient.post(`/subscriptions/${selected.id}/${operation}`);
      toast.show(
        operation === 'validate' ? 'Abonelik doğrulama zamanı güncellendi.' : 'Abonelik kapatıldı.',
        'success',
      );
      setSelected(null);
      setOperation(null);
      await client.invalidateQueries({ queryKey: ['subscriptions'] });
    } catch {
      toast.show('Abonelik işlemi tamamlanamadı.', 'error');
    }
  }
  if (query.isLoading) return <PageSkeleton />;
  if (query.error) return <QueryError error={query.error} retry={() => void query.refetch()} />;
  const subscriptions = query.data?.data ?? [];
  return (
    <>
      <PageHeader
        eyebrow="Güvenli hedefler"
        title="Push abonelikleri"
        description="Uç nokta, anahtar ve şifreli token değerleri hiçbir zaman yönetim yanıtında gösterilmez."
        actions={<RefreshButton onClick={() => void query.refetch()} />}
      />
      {subscriptions.length === 0 ? (
        <EmptyState title="Abonelik bulunamadı" description="Henüz kayıtlı push hedefi yok." />
      ) : (
        <DataTable
          caption="Push abonelikleri"
          headers={[
            'Kimlik',
            'Platform',
            'Sağlayıcı',
            'Durum',
            'Kaydolma',
            'Son doğrulama',
            'Son başarı',
            'Hata',
            'İşlem',
          ]}
        >
          {subscriptions.map((subscription) => (
            <tr key={subscription.id}>
              <td>
                <span className="code">{fingerprintPrefix(subscription.id)}</span>
              </td>
              <td>{subscription.platform}</td>
              <td>
                {fingerprintPrefix(
                  subscription.providerConfigId ?? subscription.provider_config_id,
                )}
              </td>
              <td>
                <StatusBadge status={subscription.status}>{subscription.status}</StatusBadge>
              </td>
              <td>{formatDate(subscription.subscribedAt ?? subscription.subscribed_at)}</td>
              <td>{formatDate(subscription.lastValidatedAt ?? subscription.last_validated_at)}</td>
              <td>{formatDate(subscription.lastSuccessAt ?? subscription.last_success_at)}</td>
              <td>{subscription.failureCount ?? subscription.failure_count ?? 0}</td>
              <td>
                {hasPermission(user?.permissions ?? [], 'devices.manage') ? (
                  <div className="inline-actions">
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => {
                        setSelected(subscription);
                        setOperation('validate');
                      }}
                    >
                      Doğrula
                    </Button>
                    {subscription.status === 'active' ? (
                      <Button
                        size="sm"
                        variant="danger"
                        onClick={() => {
                          setSelected(subscription);
                          setOperation('deactivate');
                        }}
                      >
                        Devre dışı bırak
                      </Button>
                    ) : null}
                  </div>
                ) : (
                  'Salt okunur'
                )}
              </td>
            </tr>
          ))}
        </DataTable>
      )}
      <Dialog
        open={selected !== null}
        title={operation === 'deactivate' ? 'Aboneliği devre dışı bırak' : 'Aboneliği doğrula'}
        description={
          operation === 'deactivate'
            ? 'Bu hedef gelecek kitle çözümlemelerinden çıkarılır. Ham token silinmez veya görüntülenmez.'
            : 'Bu işlem sağlayıcıya toplu gönderim yapmaz; kayıtlı hedefin doğrulama zamanını günceller.'
        }
        onClose={() => {
          setSelected(null);
        }}
      >
        <div className="dialog-body inline-actions">
          <Button
            variant={operation === 'deactivate' ? 'danger' : 'primary'}
            onClick={() => void mutate()}
          >
            İşlemi onayla
          </Button>
          <Button
            variant="secondary"
            onClick={() => {
              setSelected(null);
            }}
          >
            Vazgeç
          </Button>
        </div>
      </Dialog>
    </>
  );
}

export function TopicsScreen() {
  const { user } = useAuth();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [description, setDescription] = useState('');
  const query = useQuery({
    queryKey: ['topics'],
    queryFn: ({ signal }) =>
      apiClient.get<{ readonly data: readonly TopicRecord[] }>('/topics', { signal }),
  });
  async function create(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    try {
      await apiClient.post('/topics', { name, slug, description, isPublic: true });
      toast.show('Konu oluşturuldu.', 'success');
      setOpen(false);
      setName('');
      setSlug('');
      setDescription('');
      await queryClient.invalidateQueries({ queryKey: ['topics'] });
    } catch {
      toast.show('Konu oluşturulamadı.', 'error');
    }
  }
  if (query.isLoading) return <PageSkeleton />;
  if (query.error) return <QueryError error={query.error} retry={() => void query.refetch()} />;
  return (
    <>
      <PageHeader
        eyebrow="Kitle tercihleri"
        title="Konular"
        description="Abonelerin seçebildiği yayın kategorileri ve aktif üyelik sayıları."
        actions={
          <>
            <RefreshButton onClick={() => void query.refetch()} />
            {hasPermission(user?.permissions ?? [], 'segments.manage') ? (
              <Button
                onClick={() => {
                  setOpen(true);
                }}
              >
                Konu ekle
              </Button>
            ) : null}
          </>
        }
      />
      <DataTable
        caption="Konu listesi"
        headers={['Ad', 'Slug', 'Görünürlük', 'Varsayılan', 'Aktif abone', 'Güncelleme']}
      >
        {(query.data?.data ?? []).map((topic) => (
          <tr key={topic.id}>
            <td>
              <strong>{topic.name}</strong>
              <small className="muted">{topic.description}</small>
            </td>
            <td>
              <span className="code">{topic.slug}</span>
            </td>
            <td>{topic.isPublic ? 'Herkese açık' : 'Dahili'}</td>
            <td>{topic.isDefault ? 'Evet' : 'Hayır'}</td>
            <td>{formatNumber(topic.subscriberCount)}</td>
            <td>{formatDate(topic.updatedAt)}</td>
          </tr>
        ))}
      </DataTable>
      <Dialog
        open={open}
        title="Yeni konu"
        onClose={() => {
          setOpen(false);
        }}
      >
        <form onSubmit={(event) => void create(event)} className="form-stack">
          <Field label="Ad" required>
            <Input
              value={name}
              onChange={(event) => {
                setName(event.target.value);
              }}
              required
            />
          </Field>
          <Field label="Slug" description="Küçük harf, sayı ve tire" required>
            <Input
              value={slug}
              pattern="[a-z0-9-]+"
              onChange={(event) => {
                setSlug(event.target.value);
              }}
              required
            />
          </Field>
          <Field label="Açıklama">
            <Textarea
              value={description}
              onChange={(event) => {
                setDescription(event.target.value);
              }}
            />
          </Field>
          <Button type="submit">Oluştur</Button>
        </form>
      </Dialog>
    </>
  );
}

export function SegmentsScreen({ newSegment = false }: { readonly newSegment?: boolean }) {
  const { user } = useAuth();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(newSegment);
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [field, setField] = useState<'platform' | 'topic' | 'last_seen_at'>('platform');
  const [value, setValue] = useState('android');
  const query = useQuery({
    queryKey: ['segments'],
    queryFn: ({ signal }) =>
      apiClient.get<{ readonly data: readonly SegmentRecord[] }>('/segments', { signal }),
  });
  async function create(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    const rule =
      field === 'platform'
        ? { field, operator: 'in', value: value.split(',').map((item) => item.trim()) }
        : field === 'topic'
          ? { field, operator: 'contains', value }
          : { field, operator: 'gte', value };
    try {
      await apiClient.post('/segments', {
        name,
        slug,
        isDynamic: true,
        ruleTree: { version: 1, operator: 'and', rules: [rule] },
      });
      toast.show('Güvenli segment kaydedildi.', 'success');
      setOpen(false);
      await queryClient.invalidateQueries({ queryKey: ['segments'] });
    } catch {
      toast.show('Segment doğrulanamadı veya kaydedilemedi.', 'error');
    }
  }
  if (query.isLoading) return <PageSkeleton />;
  if (query.error) return <QueryError error={query.error} retry={() => void query.refetch()} />;
  return (
    <>
      <PageHeader
        eyebrow="Yapılandırılmış DSL"
        title="Segmentler"
        description="Platform, konu ve son görülme koşullarını kullanın. Serbest SQL hiçbir zaman kabul edilmez."
        actions={
          <>
            <RefreshButton onClick={() => void query.refetch()} />
            {hasPermission(user?.permissions ?? [], 'segments.manage') ? (
              <Button
                onClick={() => {
                  setOpen(true);
                }}
              >
                Segment oluştur
              </Button>
            ) : null}
          </>
        }
      />
      {(query.data?.data ?? []).length === 0 ? (
        <EmptyState
          title="Segment bulunamadı"
          description="Yeni bir yapılandırılmış kitle oluşturun."
        />
      ) : (
        <DataTable
          caption="Segment listesi"
          headers={['Ad', 'Slug', 'Kural', 'Tahmin', 'Dinamik', 'Sürüm', 'Güncelleme']}
        >
          {(query.data?.data ?? []).map((segment) => (
            <tr key={segment.id}>
              <td>{segment.name}</td>
              <td>
                <span className="code">{segment.slug}</span>
              </td>
              <td>
                <code>{JSON.stringify(redactSensitive(segment.ruleTree))}</code>
              </td>
              <td>{formatNumber(segment.estimatedCount)}</td>
              <td>{segment.isDynamic ? 'Evet' : 'Hayır'}</td>
              <td>v{segment.version}</td>
              <td>{formatDate(segment.updatedAt)}</td>
            </tr>
          ))}
        </DataTable>
      )}
      <Dialog
        open={open}
        title="Güvenli segment oluştur"
        description="Koşullar belgelenmiş allowlist ile sınırlıdır."
        onClose={() => {
          setOpen(false);
        }}
      >
        <form onSubmit={(event) => void create(event)} className="form-stack">
          <Field label="Ad" required>
            <Input
              value={name}
              onChange={(event) => {
                setName(event.target.value);
              }}
              required
            />
          </Field>
          <Field label="Slug" required>
            <Input
              value={slug}
              pattern="[a-z0-9-]+"
              onChange={(event) => {
                setSlug(event.target.value);
              }}
              required
            />
          </Field>
          <Field label="Koşul alanı">
            <Select
              value={field}
              onChange={(event) => {
                setField(event.target.value as 'platform' | 'topic' | 'last_seen_at');
              }}
            >
              <option value="platform">Platform</option>
              <option value="topic">Konu</option>
              <option value="last_seen_at">Son görülme</option>
            </Select>
          </Field>
          <Field
            label="Değer"
            description={
              field === 'platform'
                ? 'web, android, ios değerlerinden biri veya virgüllü liste'
                : field === 'last_seen_at'
                  ? 'Örnek: P30D'
                  : 'Konu slug değeri'
            }
            required
          >
            <Input
              value={value}
              onChange={(event) => {
                setValue(event.target.value);
              }}
              required
            />
          </Field>
          <Button type="submit">Doğrula ve kaydet</Button>
        </form>
      </Dialog>
    </>
  );
}
