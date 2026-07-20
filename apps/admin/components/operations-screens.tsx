'use client';

import {
  Button,
  Card,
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
import { useState } from 'react';
import { apiClient } from '@/lib/api-client';
import { useAuth } from '@/lib/auth';
import { hasPermission, redactSensitive } from '@/lib/policy';
import { formatDate, PageHeader, PageSkeleton, QueryError, RefreshButton } from './common';
import { StepUpDialog } from './step-up';
import { useToast } from './toast';

interface ProviderRow {
  readonly id: string;
  readonly provider: string;
  readonly name: string;
  readonly environment: string;
  readonly enabled: boolean;
  readonly project_identifier?: string | null;
  readonly public_key?: string | null;
  readonly version: number;
  readonly updated_at: string;
}

export function ProvidersScreen() {
  const { user } = useAuth();
  const toast = useToast();
  const [testing, setTesting] = useState<ProviderRow | null>(null);
  const [recipient, setRecipient] = useState('');
  const [stepUp, setStepUp] = useState(false);
  const [busy, setBusy] = useState(false);
  const query = useQuery({
    queryKey: ['providers'],
    queryFn: ({ signal }) =>
      apiClient.get<{ readonly data: readonly ProviderRow[] }>('/providers', { signal }),
  });
  async function runTest(token: string) {
    if (!testing || !recipient) return;
    setBusy(true);
    try {
      const result = await apiClient.post<{
        readonly status: string;
        readonly testRequestId: string;
      }>(`/providers/${testing.id}/test`, { subscriptionId: recipient }, { stepUpToken: token });
      setStepUp(false);
      setTesting(null);
      setRecipient('');
      toast.show(`Test kuyruğa alındı · ${result.testRequestId.slice(0, 8)}…`, 'success');
    } finally {
      setBusy(false);
    }
  }
  if (query.isLoading) return <PageSkeleton />;
  if (query.error) return <QueryError error={query.error} retry={() => void query.refetch()} />;
  const rows = query.data?.data ?? [];
  return (
    <>
      <PageHeader
        eyebrow="Teslimat altyapısı"
        title="Sağlayıcılar"
        description="Yapılandırma yalnızca güvenli özet olarak gösterilir; özel anahtarlar ve sır referansları tarayıcıya gönderilmez."
        actions={<RefreshButton onClick={() => void query.refetch()} />}
      />
      {rows.length === 0 ? (
        <EmptyState
          title="Sağlayıcı yok"
          description="Bu organizasyonda yapılandırma bulunamadı."
        />
      ) : (
        <DataTable
          caption="Sağlayıcı yapılandırmaları"
          headers={['Ad', 'Tür', 'Ortam', 'Durum', 'Proje', 'Sürüm', 'İşlem']}
          rows={rows.map((row) => [
            row.name,
            row.provider,
            row.environment,
            <StatusBadge key="status" status={row.enabled ? 'active' : 'disabled'} />,
            row.project_identifier ?? '—',
            String(row.version),
            hasPermission(user?.permissions ?? [], 'operations.manage') ? (
              <Button
                key="test"
                variant="secondary"
                onClick={() => {
                  setTesting(row);
                }}
              >
                Tek alıcı testi
              </Button>
            ) : (
              '—'
            ),
          ])}
        />
      )}
      <Dialog
        open={testing !== null}
        title="Sağlayıcı testi"
        description="Bu işlem yayın yapamaz. Yalnızca önceden kayıtlı bir test aboneliği kabul edilir."
        onClose={() => {
          setTesting(null);
        }}
      >
        <Field label="Test aboneliği kimliği" required>
          <Input
            value={recipient}
            onChange={(event) => {
              setRecipient(event.target.value);
            }}
          />
        </Field>
        <p className="safety-note">
          Alıcı sayısı: 1 · Sağlayıcı yanıtı yalnızca temizlenmiş özetle gösterilir.
        </p>
        <Button
          disabled={!recipient || busy}
          onClick={() => {
            setStepUp(true);
          }}
        >
          Onayla ve doğrula
        </Button>
      </Dialog>
      {testing ? (
        <StepUpDialog
          open={stepUp}
          binding={{ action: 'provider.test', resourceId: testing.id, recipientCount: 1 }}
          onClose={() => {
            setStepUp(false);
          }}
          onComplete={(token) => void runTest(token)}
        />
      ) : null}
    </>
  );
}

interface QueueRow {
  readonly name: string;
  readonly counts: Readonly<Record<'waiting' | 'active' | 'delayed' | 'failed', number>>;
}
interface DeadLetterRow {
  readonly id: string;
  readonly source_queue: string;
  readonly job_name: string;
  readonly error_code: string;
  readonly error_message: string;
  readonly attempts: number;
  readonly failed_at: string;
  readonly resolved_at: string | null;
}

interface MigrationOverview {
  readonly environment: string;
  readonly mode: string;
  readonly cohortPercentage: number;
  readonly emergencyPaused: boolean;
  readonly totalLegacyRecords: number;
  readonly reconciledRecords: number;
  readonly activeNewSubscriptions: number;
  readonly mobileReregistrationRequired: number;
  readonly webResubscriptionRequired: number;
  readonly webReconciled: number;
  readonly invalidOrDuplicate: number;
  readonly unresolvedMigrationErrors: number;
  readonly newPlatformAccepted: number;
  readonly newPlatformFailed: number;
  readonly semantics: Readonly<Record<string, string>>;
}

export function OperationsScreen() {
  const toast = useToast();
  const client = useQueryClient();
  const [selected, setSelected] = useState<DeadLetterRow | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [stepUp, setStepUp] = useState(false);
  const queue = useQuery({
    queryKey: ['operations', 'queues'],
    queryFn: ({ signal }) =>
      apiClient.get<{ readonly data: readonly QueueRow[] }>('/operations/queues', { signal }),
  });
  const dead = useQuery({
    queryKey: ['operations', 'dead-letters'],
    queryFn: ({ signal }) =>
      apiClient.get<{ readonly data: readonly DeadLetterRow[] }>('/operations/dead-letters', {
        signal,
      }),
  });
  const migration = useQuery({
    queryKey: ['operations', 'migration'],
    queryFn: ({ signal }) => apiClient.get<MigrationOverview>('/migration/overview', { signal }),
  });
  async function requeue(token: string) {
    if (!selected || reason.trim().length < 3) return;
    setBusy(true);
    try {
      await apiClient.post(
        `/operations/dead-letters/${selected.id}/requeue`,
        { reason },
        { stepUpToken: token },
      );
      toast.show('Kurtarma isteği kaydedildi.', 'success');
      setSelected(null);
      setStepUp(false);
      setReason('');
      await client.invalidateQueries({ queryKey: ['operations'] });
    } finally {
      setBusy(false);
    }
  }
  if (queue.isLoading || dead.isLoading || migration.isLoading) return <PageSkeleton />;
  const error = queue.error ?? dead.error ?? migration.error;
  if (error)
    return (
      <QueryError
        error={error}
        retry={() => void Promise.all([queue.refetch(), dead.refetch(), migration.refetch()])}
      />
    );
  const queues = queue.data?.data ?? [];
  const deadLetters = dead.data?.data ?? [];
  const migrationData = migration.data;
  return (
    <>
      <PageHeader
        eyebrow="Dayanıklılık"
        title="Operasyonlar"
        description="Kuyruklar salt-okunur izlenir; kurtarma talepleri denetimli API ve kalıcı outbox üzerinden yürür."
        actions={
          <RefreshButton
            onClick={() => void Promise.all([queue.refetch(), dead.refetch(), migration.refetch()])}
          />
        }
      />
      {migrationData ? (
        <>
          <h2>OneSignal geçiş durumu</h2>
          {migrationData.environment === 'production' ? (
            <div className="inline-warning" role="alert">
              Üretim yönlendirmesi · {migrationData.mode} · %{migrationData.cohortPercentage}
              {migrationData.emergencyPaused ? ' · ACİL DURDURMA ETKİN' : ''}
            </div>
          ) : null}
          <section className="metric-grid" aria-label="Geçiş kapsamı">
            <Card>
              <h3>Eski kayıt / içe aktarılan</h3>
              <strong>
                {migrationData.reconciledRecords} / {migrationData.totalLegacyRecords}
              </strong>
            </Card>
            <Card>
              <h3>Aktif yeni abonelik</h3>
              <strong>{migrationData.activeNewSubscriptions}</strong>
            </Card>
            <Card>
              <h3>Mobil yeniden kayıt gerekli</h3>
              <strong>{migrationData.mobileReregistrationRequired}</strong>
            </Card>
            <Card>
              <h3>Web yeniden abonelik gerekli</h3>
              <strong>{migrationData.webResubscriptionRequired}</strong>
            </Card>
            <Card>
              <h3>Web uzlaştırılan</h3>
              <strong>{migrationData.webReconciled}</strong>
            </Card>
            <Card>
              <h3>Geçersiz / mükerrer / hata</h3>
              <strong>
                {migrationData.invalidOrDuplicate} / {migrationData.unresolvedMigrationErrors}
              </strong>
            </Card>
            <Card>
              <h3>Yeni platform kabul / hata</h3>
              <strong>
                {migrationData.newPlatformAccepted} / {migrationData.newPlatformFailed}
              </strong>
              <small>{migrationData.semantics.accepted}</small>
            </Card>
          </section>
        </>
      ) : null}
      <section className="metric-grid" aria-label="Kuyruk sağlığı">
        {queues.map((item) => (
          <Card key={item.name}>
            <h2>{item.name}</h2>
            <dl className="compact-dl">
              <div>
                <dt>Bekleyen</dt>
                <dd>{item.counts.waiting}</dd>
              </div>
              <div>
                <dt>Aktif</dt>
                <dd>{item.counts.active}</dd>
              </div>
              <div>
                <dt>Gecikmiş</dt>
                <dd>{item.counts.delayed}</dd>
              </div>
              <div>
                <dt>Başarısız</dt>
                <dd>{item.counts.failed}</dd>
              </div>
            </dl>
          </Card>
        ))}
      </section>
      <h2>Çözümlenmemiş dead-letter kayıtları</h2>
      {deadLetters.length === 0 ? (
        <EmptyState title="Açık kayıt yok" description="Kurtarma bekleyen iş bulunmuyor." />
      ) : (
        <DataTable
          caption="Dead-letter kayıtları"
          headers={['Kuyruk', 'İş', 'Hata', 'Deneme', 'Zaman', 'İşlem']}
          rows={deadLetters.map((row) => [
            row.source_queue,
            row.job_name,
            `${row.error_code}: ${row.error_message}`,
            String(row.attempts),
            formatDate(row.failed_at),
            row.resolved_at ? (
              <StatusBadge key="resolved" status="resolved" />
            ) : (
              <Button
                key="requeue"
                variant="secondary"
                onClick={() => {
                  setSelected(row);
                }}
              >
                İncele / yeniden kuyruğa al
              </Button>
            ),
          ])}
        />
      )}
      <Dialog
        open={selected !== null}
        title="Dead-letter kurtarma"
        description="Aynı düğmeye tekrar basılması engellenir. İş doğrudan Redis'e yazılmaz; denetimli kurtarma olayı oluşturulur."
        onClose={() => {
          setSelected(null);
        }}
      >
        <pre className="safe-json">{JSON.stringify(redactSensitive(selected ?? {}), null, 2)}</pre>
        <Field label="Kurtarma nedeni" required>
          <Textarea
            value={reason}
            onChange={(event) => {
              setReason(event.target.value);
            }}
          />
        </Field>
        <Button
          disabled={busy || reason.trim().length < 3}
          onClick={() => {
            setStepUp(true);
          }}
        >
          {busy ? 'Kaydediliyor…' : 'Kurtarma isteği oluştur'}
        </Button>
      </Dialog>
      {selected ? (
        <StepUpDialog
          open={stepUp}
          binding={{ action: 'deadletter.requeue', resourceId: selected.id }}
          onClose={() => {
            setStepUp(false);
          }}
          onComplete={(token) => void requeue(token)}
        />
      ) : null}
    </>
  );
}

export function SecurityEventsScreen() {
  const toast = useToast();
  const client = useQueryClient();
  const [severity, setSeverity] = useState('');
  const [acknowledged, setAcknowledged] = useState('');
  const query = useQuery({
    queryKey: ['security-events'],
    queryFn: ({ signal }) =>
      apiClient.get<{ readonly data: readonly Record<string, unknown>[] }>(
        '/security-events?limit=100',
        { signal },
      ),
  });
  if (query.isLoading) return <PageSkeleton />;
  if (query.error) return <QueryError error={query.error} retry={() => void query.refetch()} />;
  const rows = (query.data?.data ?? []).filter((row) => {
    const severityMatch = !severity || row.severity === severity;
    const ack = row.acknowledgedAt ?? row.acknowledged_at;
    return severityMatch && (!acknowledged || (acknowledged === 'yes' ? Boolean(ack) : !ack));
  });
  async function acknowledge(id: string) {
    await apiClient.post(`/security-events/${id}/acknowledge`);
    toast.show('Olay kabul edildi.', 'success');
    await client.invalidateQueries({ queryKey: ['security-events'] });
  }
  return (
    <>
      <PageHeader
        eyebrow="Güvenlik görünürlüğü"
        title="Güvenlik olayları"
        description="Olay ayrıntıları sır, token ve kimlik bilgisi alanları temizlenerek gösterilir."
        actions={<RefreshButton onClick={() => void query.refetch()} />}
      />
      <div className="filters">
        <Field label="Önem">
          <Select
            value={severity}
            onChange={(event) => {
              setSeverity(event.target.value);
            }}
          >
            <option value="">Tümü</option>
            <option value="critical">Kritik</option>
            <option value="high">Yüksek</option>
            <option value="medium">Orta</option>
            <option value="low">Düşük</option>
          </Select>
        </Field>
        <Field label="Kabul durumu">
          <Select
            value={acknowledged}
            onChange={(event) => {
              setAcknowledged(event.target.value);
            }}
          >
            <option value="">Tümü</option>
            <option value="no">Açık</option>
            <option value="yes">Kabul edilmiş</option>
          </Select>
        </Field>
      </div>
      <DataTable
        caption="Güvenlik olayları"
        headers={['Önem', 'Tür', 'Zaman', 'Temizlenmiş ayrıntı', 'Durum']}
        rows={rows.map((row) => {
          const id = String(row.id);
          const ack = row.acknowledgedAt ?? row.acknowledged_at;
          return [
            <StatusBadge key="severity" status={String(row.severity)} />,
            String(row.eventType ?? row.event_type),
            formatDate(String(row.occurredAt ?? row.occurred_at)),
            <code key="details">{JSON.stringify(redactSensitive(row.details ?? {}))}</code>,
            ack ? (
              <StatusBadge key="ack" status="acknowledged" />
            ) : (
              <Button key="ack" variant="secondary" onClick={() => void acknowledge(id)}>
                Kabul et
              </Button>
            ),
          ];
        })}
      />
    </>
  );
}
