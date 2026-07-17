'use client';

import {
  Button,
  Card,
  DataTable,
  Dialog,
  EmptyState,
  Field,
  Input,
  StatusBadge,
  Textarea,
} from '@pulse/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useMemo, useState, type SyntheticEvent } from 'react';
import { apiClient, ApiError, createIdempotencyKey } from '@/lib/api-client';
import { useAuth } from '@/lib/auth';
import { confirmationPhrase, hasPermission, recipientVarianceExceeded } from '@/lib/policy';
import type { MetricRecord, NotificationRecord } from '@/lib/types';
import { formatDate, formatNumber, PageHeader, PageSkeleton, QueryError } from './common';
import { StepUpDialog } from './step-up';
import { useToast } from './toast';

type Tab =
  | 'overview'
  | 'content'
  | 'targets'
  | 'approval'
  | 'jobs'
  | 'batches'
  | 'deliveries'
  | 'metrics'
  | 'audit';

interface RowResponse {
  readonly data: readonly Readonly<Record<string, unknown>>[];
}

type Action = 'approve' | 'reject' | 'send' | 'schedule' | 'cancel' | 'test-send';

function safeText(value: unknown, fallback = '—'): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return fallback;
}

function keyValueRows(value: Readonly<Record<string, unknown>>): readonly [string, string][] {
  return Object.entries(value)
    .filter(([key]) => !/(token|endpoint|p256dh|auth|secret|cipher|fingerprint)/iu.test(key))
    .map(([key, nested]) => [
      key,
      typeof nested === 'object' ? JSON.stringify(nested) : safeText(nested),
    ]);
}

export function NotificationDetail({ notificationId }: { readonly notificationId: string }) {
  const { user } = useAuth();
  const toast = useToast();
  const client = useQueryClient();
  const [tab, setTab] = useState<Tab>('overview');
  const [action, setAction] = useState<Action | null>(null);
  const [comment, setComment] = useState('');
  const [expectedCount, setExpectedCount] = useState(0);
  const [phrase, setPhrase] = useState('');
  const [scheduledLocal, setScheduledLocal] = useState('');
  const [stepUpOpen, setStepUpOpen] = useState(false);
  const [pendingStepUpAction, setPendingStepUpAction] = useState<Action | null>(null);
  const detail = useQuery({
    queryKey: ['notification', notificationId],
    queryFn: ({ signal }) =>
      apiClient.get<NotificationRecord>(`/notifications/${notificationId}`, { signal }),
  });
  const related = useQuery({
    queryKey: ['notification-related', notificationId, tab],
    enabled: ['approval', 'jobs', 'batches', 'deliveries', 'audit'].includes(tab),
    queryFn: ({ signal }) => {
      const path = tab === 'approval' ? 'approvals' : tab === 'audit' ? 'audit' : tab;
      return apiClient.get<RowResponse>(`/notifications/${notificationId}/${path}`, { signal });
    },
  });
  const notification = detail.data;
  const audience = Number(
    notification?.finalRecipientCount ?? notification?.expectedRecipientCount ?? 0,
  );
  const phraseRequired = confirmationPhrase(audience, notification?.priority === 'breaking');
  const actions = useMemo(() => {
    if (!notification || !user) return [];
    const allowed: Action[] = [];
    if (
      notification.status === 'pending_approval' &&
      hasPermission(user.permissions, 'notifications.approve')
    ) {
      allowed.push('approve', 'reject');
    }
    if (
      ['draft', 'approved'].includes(notification.status) &&
      hasPermission(user.permissions, 'notifications.send')
    ) {
      allowed.push('send', 'schedule', 'test-send');
    }
    if (
      ['draft', 'pending_approval', 'approved', 'scheduled', 'queued', 'sending'].includes(
        notification.status,
      ) &&
      hasPermission(user.permissions, 'notifications.cancel')
    ) {
      allowed.push('cancel');
    }
    return allowed;
  }, [notification, user]);

  async function mutate(selected: Action, stepUpToken?: string) {
    if (!notification) return;
    try {
      if (selected === 'approve' || selected === 'reject') {
        if (selected === 'reject' && !comment.trim()) {
          toast.show('Reddetme nedeni zorunludur.', 'error');
          return;
        }
        await apiClient.post(`/notifications/${notificationId}/${selected}`, {
          comment: comment.trim() || undefined,
        });
      } else if (selected === 'test-send') {
        await apiClient.post(`/notifications/${notificationId}/test-send`, {
          deviceIds: comment
            .split(',')
            .map((value) => value.trim())
            .filter(Boolean),
          reason: 'Admin panel güvenli test gönderimi',
        });
      } else if (selected === 'cancel') {
        if (!comment.trim()) {
          toast.show('İptal nedeni zorunludur.', 'error');
          return;
        }
        await apiClient.post(`/notifications/${notificationId}/cancel`, {
          reason: comment.trim(),
        });
      } else {
        if (phrase !== phraseRequired) {
          toast.show('Onay ifadesi tam olarak eşleşmelidir.', 'error');
          return;
        }
        if (recipientVarianceExceeded(expectedCount, audience)) {
          toast.show('Alıcı sayısı izin verilen eşiğin üzerinde değişti.', 'error');
          return;
        }
        const body = {
          expectedRecipientCount: expectedCount,
          notificationVersion: notification.version,
          ...(selected === 'schedule'
            ? { scheduledAt: new Date(scheduledLocal).toISOString() }
            : {}),
        };
        await apiClient.post(`/notifications/${notificationId}/${selected}`, body, {
          idempotencyKey: createIdempotencyKey(`admin-${selected}`),
          ...(stepUpToken ? { stepUpToken } : {}),
        });
      }
      toast.show('İşlem başarıyla kaydedildi.', 'success');
      setAction(null);
      setComment('');
      setPhrase('');
      await client.invalidateQueries({ queryKey: ['notification', notificationId] });
      await client.invalidateQueries({ queryKey: ['notifications'] });
    } catch (error: unknown) {
      const message =
        error instanceof ApiError
          ? error.code === 'DUAL_CONTROL_REQUIRED'
            ? 'Kendi son dakika bildiriminizi onaylayamazsınız.'
            : error.message
          : 'İşlem tamamlanamadı.';
      toast.show(message, 'error');
    }
  }

  function beginAction(selected: Action) {
    setComment('');
    setPhrase('');
    setExpectedCount(audience);
    setAction(selected);
  }

  function submitAction(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    if (action === 'send' || action === 'schedule') {
      setPendingStepUpAction(action);
      setStepUpOpen(true);
      return;
    }
    if (action) void mutate(action);
  }

  if (detail.isLoading) return <PageSkeleton />;
  if (detail.error) return <QueryError error={detail.error} retry={() => void detail.refetch()} />;
  if (!notification) return null;
  const tabs: readonly [Tab, string][] = [
    ['overview', 'Genel'],
    ['content', 'İçerik'],
    ['targets', 'Hedefler'],
    ['approval', 'Onay'],
    ['jobs', 'İşler'],
    ['batches', 'Paketler'],
    ['deliveries', 'Teslimatlar'],
    ['metrics', 'Metrikler'],
    ['audit', 'Denetim'],
  ];
  return (
    <>
      <PageHeader
        eyebrow={`Bildirim · v${String(notification.version)}`}
        title={notification.title}
        description={`Oluşturma: ${formatDate(notification.createdAt)} · Kimlik: ${notification.id}`}
        actions={
          <>
            {notification.status === 'draft' &&
            hasPermission(user?.permissions ?? [], 'notifications.create') ? (
              <Link
                className="button button-secondary"
                href={`/notifications/${notification.id}/edit`}
              >
                Düzenle
              </Link>
            ) : null}
            {actions.map((item) => (
              <Button
                key={item}
                variant={item === 'cancel' || item === 'reject' ? 'danger' : 'primary'}
                onClick={() => {
                  beginAction(item);
                }}
              >
                {
                  {
                    approve: 'Onayla',
                    reject: 'Reddet',
                    send: 'Hemen gönder',
                    schedule: 'Planla',
                    cancel: 'İptal et',
                    'test-send': 'Test gönder',
                  }[item]
                }
              </Button>
            ))}
          </>
        }
      />
      <div className="tabs" role="tablist" aria-label="Bildirim detayları">
        {tabs.map(([value, label]) => (
          <button
            type="button"
            role="tab"
            aria-selected={tab === value}
            className={tab === value ? 'tab tab-active' : 'tab'}
            key={value}
            onClick={() => {
              setTab(value);
            }}
          >
            {label}
          </button>
        ))}
      </div>
      <div style={{ marginTop: '1rem' }}>
        {tab === 'overview' ? (
          <div className="two-column">
            <Card>
              <h2>Durum ve hedef</h2>
              <div className="safety-summary">
                <span>
                  Durum{' '}
                  <strong>
                    <StatusBadge status={notification.status}>{notification.status}</StatusBadge>
                  </strong>
                </span>
                <span>
                  Öncelik{' '}
                  <strong>
                    <StatusBadge status={notification.priority}>
                      {notification.priority}
                    </StatusBadge>
                  </strong>
                </span>
                <span>
                  Tahmini alıcı <strong>{formatNumber(notification.expectedRecipientCount)}</strong>
                </span>
                <span>
                  Kesin alıcı <strong>{formatNumber(notification.finalRecipientCount)}</strong>
                </span>
                <span>
                  Plan <strong>{formatDate(notification.scheduledAt)}</strong>
                </span>
                <span>
                  İptal nedeni <strong>{notification.cancellationReason ?? '—'}</strong>
                </span>
              </div>
            </Card>
            <Card>
              <h2>Durum zaman çizgisi</h2>
              <ul className="timeline">
                <li>
                  <strong>Taslak oluşturuldu</strong>
                  <small>{formatDate(notification.createdAt)}</small>
                </li>
                <li>
                  <strong>Mevcut durum: {notification.status}</strong>
                  <small>Sürüm {notification.version}</small>
                </li>
              </ul>
            </Card>
          </div>
        ) : null}
        {tab === 'content' ? (
          <div className="two-column">
            <Card>
              <h2>Gönderim içeriği</h2>
              <h3>{notification.title}</h3>
              <p>{notification.body}</p>
              <dl>
                <dt>Dil</dt>
                <dd>{notification.locale}</dd>
                <dt>Tıklama adresi</dt>
                <dd>{notification.clickUrl ?? '—'}</dd>
              </dl>
            </Card>
            <Card>
              <h2>Özel veri</h2>
              <pre className="code">{JSON.stringify(notification.customData ?? {}, null, 2)}</pre>
            </Card>
          </div>
        ) : null}
        {tab === 'targets' ? (
          <Card>
            <h2>Dahil / hariç hedefler</h2>
            <DataTable caption="Bildirim hedefleri" headers={['Kural', 'Tür', 'Değer']}>
              {(notification.targets ?? []).map((target, index) => (
                <tr key={safeText(target.id, String(index))}>
                  <td>{target.include === false ? 'Hariç tut' : 'Dahil et'}</td>
                  <td>{String(target.target_type ?? target.targetType)}</td>
                  <td>
                    {JSON.stringify(
                      target.platform ??
                        target.topic_id ??
                        target.segment_id ??
                        target.device_id ??
                        target.external_user_id ??
                        target.value ??
                        'tümü',
                    )}
                  </td>
                </tr>
              ))}
            </DataTable>
          </Card>
        ) : null}
        {tab === 'metrics' ? <Metrics metrics={notification.metrics ?? []} /> : null}
        {['approval', 'jobs', 'batches', 'deliveries', 'audit'].includes(tab) ? (
          related.isLoading ? (
            <PageSkeleton />
          ) : related.error ? (
            <QueryError error={related.error} retry={() => void related.refetch()} />
          ) : (
            <RelatedRows
              title={tabs.find(([value]) => value === tab)?.[1] ?? tab}
              rows={related.data?.data ?? []}
            />
          )
        ) : null}
      </div>
      <Dialog
        open={action !== null}
        title={
          action === 'send'
            ? 'İki aşamalı gönderim onayı'
            : action === 'schedule'
              ? 'Gönderimi planla'
              : action === 'cancel'
                ? 'Gönderimi iptal et'
                : action === 'reject'
                  ? 'Onayı reddet'
                  : action === 'approve'
                    ? 'Bildirimi onayla'
                    : 'Tek alıcıya test gönder'
        }
        description={
          action === 'cancel' && notification.status === 'sending'
            ? 'Gönderim başladı. Sağlayıcının kabul ettiği mesajlar geri çağrılamaz; iptal kalan paketlerde en iyi çabayla uygulanır.'
            : 'İşlem sonucu denetim geçmişine kaydedilir.'
        }
        onClose={() => {
          setAction(null);
        }}
      >
        <form onSubmit={submitAction} className="form-stack">
          {action === 'send' || action === 'schedule' ? (
            <>
              <div className="safety-summary">
                <span>
                  Sürüm <strong>v{notification.version}</strong>
                </span>
                <span>
                  Tahmini / kesin kitle <strong>{formatNumber(audience)}</strong>
                </span>
                <span>
                  Öncelik <strong>{notification.priority}</strong>
                </span>
                <span>
                  Sağlayıcı <strong>API sağlık kontrolüne bağlı</strong>
                </span>
              </div>
              <Field label="Onaylanan alıcı sayısı" required>
                <Input
                  type="number"
                  min={0}
                  value={expectedCount}
                  onChange={(event) => {
                    setExpectedCount(Number(event.target.value));
                  }}
                  required
                />
              </Field>
              {expectedCount !== audience ? (
                <div className="inline-warning">
                  Güncel fark: {formatNumber(Math.abs(expectedCount - audience))}. Eşik aşılırsa
                  gönderim yenilenen onay ister.
                </div>
              ) : null}
              {action === 'schedule' ? (
                <Field
                  label="Yerel tarih ve saat"
                  description={`Europe/Istanbul · UTC karşılığı: ${
                    scheduledLocal ? new Date(scheduledLocal).toISOString() : '—'
                  }`}
                  required
                >
                  <Input
                    type="datetime-local"
                    min={new Date(Date.now() + 60_000).toISOString().slice(0, 16)}
                    value={scheduledLocal}
                    onChange={(event) => {
                      setScheduledLocal(event.target.value);
                    }}
                    required
                  />
                </Field>
              ) : null}
              <Field
                label="Güçlü onay ifadesi"
                description={`Tam olarak yazın: ${phraseRequired}`}
                required
              >
                <Input
                  value={phrase}
                  onChange={(event) => {
                    setPhrase(event.target.value);
                  }}
                />
              </Field>
            </>
          ) : null}
          {action === 'reject' || action === 'cancel' ? (
            <Field label="Gerekçe" required>
              <Textarea
                value={comment}
                onChange={(event) => {
                  setComment(event.target.value);
                }}
                required
              />
            </Field>
          ) : null}
          {action === 'approve' ? (
            <Field label="İnceleme notu">
              <Textarea
                value={comment}
                onChange={(event) => {
                  setComment(event.target.value);
                }}
              />
            </Field>
          ) : null}
          {action === 'test-send' ? (
            <Field
              label="Test cihaz kimlikleri"
              description="Virgülle ayırın. Test gönderimleri üretim metriklerine dahil edilmez."
              required
            >
              <Textarea
                value={comment}
                onChange={(event) => {
                  setComment(event.target.value);
                }}
              />
            </Field>
          ) : null}
          <Button type="submit">
            {action === 'send' || action === 'schedule' ? 'Devam et ve doğrula' : 'İşlemi kaydet'}
          </Button>
        </form>
      </Dialog>
      <StepUpDialog
        open={stepUpOpen}
        binding={{
          action:
            pendingStepUpAction === 'schedule' ? 'notifications.schedule' : 'notifications.send',
          resourceId: notificationId,
          recipientCount: expectedCount,
          notificationVersion: notification.version,
        }}
        onClose={() => {
          setStepUpOpen(false);
        }}
        onComplete={(token) => {
          setStepUpOpen(false);
          if (pendingStepUpAction) void mutate(pendingStepUpAction, token);
        }}
      />
    </>
  );
}

function Metrics({ metrics }: { readonly metrics: readonly MetricRecord[] }) {
  if (metrics.length === 0)
    return (
      <EmptyState
        title="Henüz terminal metrik yok"
        description="Gönderim tamamlandığında platform kırılımları burada görünür."
      />
    );
  return (
    <Card>
      <h2>Teslimat ve etkileşim metrikleri</h2>
      <DataTable
        caption="Platform bazında hedef, deneme, kabul, teslim ve etkileşim"
        headers={[
          'Platform',
          'Hedeflenen',
          'Denenen',
          'Kabul',
          'Teslim',
          'Başarısız',
          'Açılan',
          'Tıklanan',
        ]}
      >
        {metrics.map((metric) => (
          <tr key={metric.platform}>
            <td>{metric.platform}</td>
            <td>{formatNumber(metric.targetedCount)}</td>
            <td>{formatNumber(metric.attemptedCount)}</td>
            <td>{formatNumber(metric.acceptedCount)}</td>
            <td>{formatNumber(metric.deliveredCount)}</td>
            <td>{formatNumber(metric.failedCount)}</td>
            <td>{formatNumber(metric.openedCount)}</td>
            <td>{formatNumber(metric.clickedCount)}</td>
          </tr>
        ))}
      </DataTable>
    </Card>
  );
}

function RelatedRows({
  title,
  rows,
}: {
  readonly title: string;
  readonly rows: readonly Readonly<Record<string, unknown>>[];
}) {
  if (rows.length === 0)
    return (
      <EmptyState title={`${title} kaydı yok`} description="Bu bildirim için kayıt oluşmadı." />
    );
  return (
    <Card>
      <h2>{title}</h2>
      <div className="stack">
        {rows.map((row, index) => (
          <details key={safeText(row.id, String(index))} className="card">
            <summary>
              <strong>
                {safeText(row.status ?? row.action ?? row.job_type ?? row.id, 'Kayıt')}
              </strong>{' '}
              <span className="muted">
                {formatDate(safeText(row.created_at ?? row.createdAt ?? row.attempted_at, ''))}
              </span>
            </summary>
            <dl>
              {keyValueRows(row).map(([key, value]) => (
                <div key={key}>
                  <dt>{key}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
          </details>
        ))}
      </div>
    </Card>
  );
}
