'use client';

import { Card, DataTable, MetricCard, StatusBadge } from '@pulse/ui';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { apiClient } from '@/lib/api-client';
import type { DashboardData } from '@/lib/types';
import { formatDate, formatNumber, PageHeader, PageSkeleton, QueryError } from './common';

export function DashboardScreen() {
  const query = useQuery({
    queryKey: ['dashboard'],
    queryFn: ({ signal }) => apiClient.get<DashboardData>('/dashboard', { signal }),
  });
  if (query.isLoading) return <PageSkeleton />;
  if (query.error) return <QueryError error={query.error} retry={() => void query.refetch()} />;
  const data = query.data;
  if (!data) return null;
  const acceptedRate =
    data.delivery.attempted > 0 ? (data.delivery.accepted / data.delivery.attempted) * 100 : 0;
  return (
    <>
      <PageHeader
        eyebrow="Operasyon merkezi"
        title="Bugünün yayın görünümü"
        description="Kitle, teslimat ve güvenlik sinyalleri tek yerde. Kabul ile teslim ayrı ölçülür."
        actions={
          <Link className="button button-primary" href="/notifications/new">
            Yeni bildirim
          </Link>
        }
      />
      <div className="metric-grid">
        <MetricCard
          label="Aktif abonelik"
          value={formatNumber(data.audience.active)}
          detail={`Web ${formatNumber(data.audience.web)} · Android ${formatNumber(data.audience.android)} · iOS ${formatNumber(data.audience.ios)}`}
        />
        <MetricCard
          label="Sağlayıcı kabul oranı"
          value={`%${acceptedRate.toFixed(1)}`}
          detail={`${formatNumber(data.delivery.accepted)} / ${formatNumber(data.delivery.attempted)} deneme`}
        />
        <MetricCard
          label="Doğrulanmış teslim"
          value={formatNumber(data.delivery.delivered)}
          detail="Sağlayıcı kabulünden farklı bir metriktir"
        />
        <MetricCard
          label="Açılma / tıklama"
          value={`${formatNumber(data.delivery.opened)} / ${formatNumber(data.delivery.clicked)}`}
          detail="İstemci olaylarından hesaplanır"
        />
        <MetricCard
          label="Planlanmış"
          value={formatNumber(data.scheduled)}
          detail="Gönderim zamanını bekliyor"
        />
        <MetricCard
          label="Onay bekleyen"
          value={formatNumber(data.pendingApprovals)}
          detail="Çift kontrol kuyruğu"
        />
        <MetricCard
          label="Geçersiz abonelik"
          value={formatNumber(data.audience.invalid)}
          detail="Gelecek çözümlemelerde dışlanır"
        />
        <MetricCard
          label="Açık dead-letter"
          value={formatNumber(data.unresolvedDeadLetters)}
          detail="Operasyon müdahalesi gerekebilir"
        />
      </div>
      <div className="dashboard-grid">
        <Card>
          <div className="page-header">
            <div>
              <h2>Son bildirimler</h2>
              <p>Durum geçişleri ve alıcı sayıları</p>
            </div>
            <Link href="/notifications">Tümünü görüntüle</Link>
          </div>
          <DataTable
            caption="Son bildirimlerin durum ve alıcı sayıları"
            headers={['Başlık', 'Durum', 'Öncelik', 'Alıcı', 'Oluşturma']}
          >
            {data.recentNotifications.map((notification) => (
              <tr key={notification.id}>
                <td>
                  <Link href={`/notifications/${notification.id}`}>{notification.title}</Link>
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
                <td>{formatDate(notification.createdAt)}</td>
              </tr>
            ))}
          </DataTable>
        </Card>
        <div className="stack">
          <Card>
            <h2>Operasyon özeti</h2>
            <ul className="timeline">
              <li>
                <strong>Kuyruklar API üzerinden izlenir</strong>
                <small>Tarayıcı Redis'e doğrudan bağlanmaz.</small>
              </li>
              <li>
                <strong>Sağlayıcı testleri tek alıcıyla sınırlıdır</strong>
                <small>Toplu test çağrısı panelden üretilemez.</small>
              </li>
              <li>
                <strong>Gönderim geçmişi PostgreSQL kaynaklıdır</strong>
                <small>Redis kalıcı kaynak olarak kullanılmaz.</small>
              </li>
            </ul>
          </Card>
          <Card>
            <h2>Metriğin anlamı</h2>
            <p>
              <strong>Hedeflenen</strong> çözümleme sonucudur; <strong>denenen</strong> sağlayıcı
              çağrısıdır; <strong>kabul edilen</strong> sağlayıcının isteği aldığı anlamına gelir.
              Yalnızca doğrulanabilen olaylar <strong>teslim</strong> olarak gösterilir.
            </p>
          </Card>
        </div>
      </div>
    </>
  );
}
