'use client';

import { Button, DataTable, EmptyState, Field, Input, Select, StatusBadge } from '@pulse/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useMemo, useState } from 'react';
import { apiClient, createIdempotencyKey } from '@/lib/api-client';
import { useAuth } from '@/lib/auth';
import { hasPermission } from '@/lib/policy';
import type { CursorPage, NotificationRecord } from '@/lib/types';
import { useToast } from './toast';
import {
  formatDate,
  formatNumber,
  PageHeader,
  PageSkeleton,
  QueryError,
  RefreshButton,
} from './common';

export function NotificationsScreen({
  approvalsOnly = false,
}: {
  readonly approvalsOnly?: boolean;
}) {
  const { user } = useAuth();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [status, setStatus] = useState(approvalsOnly ? 'pending_approval' : '');
  const [priority, setPriority] = useState('');
  const [search, setSearch] = useState('');
  const [createdFrom, setCreatedFrom] = useState('');
  const [scheduledOnly, setScheduledOnly] = useState(false);
  const [after, setAfter] = useState<string | null>(null);
  const params = useMemo(() => {
    const values = new URLSearchParams({ limit: '25' });
    if (status) values.set('status', status);
    if (priority) values.set('priority', priority);
    if (search) values.set('search', search);
    if (createdFrom) values.set('createdFrom', new Date(createdFrom).toISOString());
    if (scheduledOnly) values.set('scheduledFrom', new Date(0).toISOString());
    if (after) values.set('after', after);
    return values.toString();
  }, [after, createdFrom, priority, scheduledOnly, search, status]);
  const query = useQuery({
    queryKey: ['notifications', params],
    queryFn: ({ signal }) =>
      apiClient.get<CursorPage<NotificationRecord>>(`/notifications?${params}`, { signal }),
  });
  async function action(
    notification: NotificationRecord,
    operation: 'duplicate' | 'submit-approval',
  ) {
    try {
      const response = await apiClient.post<NotificationRecord>(
        `/notifications/${notification.id}/${operation}`,
        undefined,
        operation === 'duplicate'
          ? { idempotencyKey: createIdempotencyKey('admin-duplicate') }
          : {},
      );
      toast.show(
        operation === 'duplicate'
          ? 'Bildirim yeni bir taslak olarak çoğaltıldı.'
          : 'Bildirim onaya gönderildi.',
        'success',
      );
      await queryClient.invalidateQueries({ queryKey: ['notifications'] });
      await queryClient.invalidateQueries({ queryKey: ['notification', notification.id] });
      if (operation === 'duplicate') window.location.assign(`/notifications/${response.id}/edit`);
    } catch {
      toast.show('İşlem tamamlanamadı.', 'error');
    }
  }
  if (query.isLoading) return <PageSkeleton />;
  if (query.error) return <QueryError error={query.error} retry={() => void query.refetch()} />;
  const records = query.data?.data ?? [];
  return (
    <>
      <PageHeader
        eyebrow={approvalsOnly ? 'Çift kontrol' : 'Yayın akışı'}
        title={approvalsOnly ? 'Onay bekleyen bildirimler' : 'Bildirimler'}
        description={
          approvalsOnly
            ? 'İçerik, hedef ve sürüm değişikliklerini bağımsız olarak inceleyin.'
            : 'Taslak, planlanan ve tamamlanan gönderimleri durumlarıyla yönetin.'
        }
        actions={
          <>
            <RefreshButton onClick={() => void query.refetch()} />
            {hasPermission(user?.permissions ?? [], 'notifications.create') ? (
              <Link className="button button-primary" href="/notifications/new">
                Yeni bildirim
              </Link>
            ) : null}
          </>
        }
      />
      {!approvalsOnly ? (
        <div className="filters" aria-label="Bildirim filtreleri">
          <Field label="Durum">
            <Select
              value={status}
              onChange={(event) => {
                setStatus(event.target.value);
                setAfter(null);
              }}
            >
              <option value="">Tümü</option>
              {[
                'draft',
                'pending_approval',
                'approved',
                'scheduled',
                'queued',
                'sending',
                'completed',
                'partially_failed',
                'failed',
                'cancelled',
              ].map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Öncelik">
            <Select
              value={priority}
              onChange={(event) => {
                setPriority(event.target.value);
              }}
            >
              <option value="">Tümü</option>
              <option value="breaking">Son dakika</option>
              <option value="high">Yüksek</option>
              <option value="normal">Normal</option>
              <option value="low">Düşük</option>
            </Select>
          </Field>
          <Field label="Arama">
            <Input
              value={search}
              onChange={(event) => {
                setSearch(event.target.value);
              }}
            />
          </Field>
          <Field label="Başlangıç tarihi">
            <Input
              type="date"
              value={createdFrom}
              onChange={(event) => {
                setCreatedFrom(event.target.value);
              }}
            />
          </Field>
          <label className="field">
            <span className="field-label">Planlı gönderim</span>
            <span>
              <input
                type="checkbox"
                checked={scheduledOnly}
                onChange={(event) => {
                  setScheduledOnly(event.target.checked);
                }}
              />{' '}
              Yalnız planlananlar
            </span>
          </label>
        </div>
      ) : null}
      {records.length === 0 ? (
        <EmptyState
          title={approvalsOnly ? 'Onay bekleyen bildirim yok' : 'Bildirim bulunamadı'}
          description="Filtreleri değiştirin veya yeni bir taslak oluşturun."
        />
      ) : (
        <DataTable
          caption="Bildirimler ve kullanılabilir işlemler"
          headers={[
            'Başlık',
            'Durum',
            'Öncelik',
            'Alıcı',
            'Oluşturan',
            'Planlanan',
            'Oluşturma',
            'Sürüm',
            'İşlemler',
          ]}
        >
          {records.map((notification) => (
            <tr key={notification.id}>
              <td>
                <div className="table-title">
                  <Link href={`/notifications/${notification.id}`}>
                    <strong>{notification.title}</strong>
                  </Link>
                  <small>{notification.body.slice(0, 80)}</small>
                </div>
              </td>
              <td>
                <StatusBadge status={notification.status}>{notification.status}</StatusBadge>
              </td>
              <td>
                <StatusBadge status={notification.priority}>{notification.priority}</StatusBadge>
              </td>
              <td>
                {formatNumber(
                  notification.finalRecipientCount ?? notification.expectedRecipientCount,
                )}
              </td>
              <td>
                <span className="code">{notification.createdByUserId.slice(0, 8)}…</span>
              </td>
              <td>{formatDate(notification.scheduledAt)}</td>
              <td>{formatDate(notification.createdAt)}</td>
              <td>v{notification.version}</td>
              <td>
                <div className="inline-actions">
                  <Link
                    className="button button-secondary button-sm"
                    href={`/notifications/${notification.id}`}
                  >
                    İncele
                  </Link>
                  {notification.status === 'draft' &&
                  hasPermission(user?.permissions ?? [], 'notifications.create') ? (
                    <>
                      <Link
                        className="button button-secondary button-sm"
                        href={`/notifications/${notification.id}/edit`}
                      >
                        Düzenle
                      </Link>
                      <Button
                        size="sm"
                        onClick={() => void action(notification, 'submit-approval')}
                      >
                        Onaya gönder
                      </Button>
                    </>
                  ) : null}
                  {hasPermission(user?.permissions ?? [], 'notifications.create') ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => void action(notification, 'duplicate')}
                    >
                      Çoğalt
                    </Button>
                  ) : null}
                </div>
              </td>
            </tr>
          ))}
        </DataTable>
      )}
      {query.data?.page ? (
        <div className="page-actions" style={{ marginTop: '1rem' }}>
          <Button
            variant="secondary"
            disabled={!after}
            onClick={() => {
              setAfter(null);
            }}
            aria-label="İlk sayfaya dön"
          >
            Başa dön
          </Button>
          <Button
            variant="secondary"
            disabled={!query.data.page.hasMore}
            onClick={() => {
              setAfter(query.data.page?.nextCursor ?? null);
            }}
          >
            Sonraki
          </Button>
        </div>
      ) : null}
    </>
  );
}
