'use client';

import { Button, Card, DataTable, Dialog, EmptyState, Field, Input, StatusBadge } from '@pulse/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { QRCodeSVG } from 'qrcode.react';
import { useState, type SyntheticEvent } from 'react';
import { apiClient } from '@/lib/api-client';
import { useAuth } from '@/lib/auth';
import type { ApiKeyRecord } from '@/lib/types';
import { formatDate, PageHeader, PageSkeleton, QueryError, RefreshButton } from './common';
import { StepUpDialog } from './step-up';
import { useToast } from './toast';

interface SessionRecord {
  readonly id: string;
  readonly userAgent: string | null;
  readonly ipAddress: string | null;
  readonly createdAt: string;
  readonly lastUsedAt: string | null;
  readonly expiresAt: string;
  readonly current: boolean;
}

export function AccountScreen() {
  const { user } = useAuth();
  return (
    <>
      <PageHeader
        eyebrow="Kişisel alan"
        title="Hesabım"
        description="Kimlik ve yetki özeti. Rol değişiklikleri bu ekrandan yapılamaz."
      />
      <Card>
        <dl className="detail-grid">
          <div>
            <dt>Ad</dt>
            <dd>{user?.displayName}</dd>
          </div>
          <div>
            <dt>E-posta</dt>
            <dd>{user?.email}</dd>
          </div>
          <div>
            <dt>Roller</dt>
            <dd>{user?.roles.join(', ')}</dd>
          </div>
          <div>
            <dt>MFA oturumu</dt>
            <dd>{user?.mfaAuthenticatedAt ? 'Doğrulanmış' : 'Doğrulanmamış'}</dd>
          </div>
        </dl>
      </Card>
    </>
  );
}

export function SessionsScreen() {
  const client = useQueryClient();
  const { logoutAll } = useAuth();
  const toast = useToast();
  const [revoke, setRevoke] = useState<SessionRecord | null>(null);
  const query = useQuery({
    queryKey: ['sessions'],
    queryFn: ({ signal }) =>
      apiClient.get<{ readonly data: readonly SessionRecord[] }>('/auth/sessions', { signal }),
  });
  async function revokeOne() {
    if (!revoke) return;
    await apiClient.delete(`/auth/sessions/${revoke.id}`);
    setRevoke(null);
    toast.show('Oturum sonlandırıldı.', 'success');
    await client.invalidateQueries({ queryKey: ['sessions'] });
  }
  if (query.isLoading) return <PageSkeleton />;
  if (query.error) return <QueryError error={query.error} retry={() => void query.refetch()} />;
  const rows = query.data?.data ?? [];
  return (
    <>
      <PageHeader
        eyebrow="Hesap güvenliği"
        title="Aktif oturumlar"
        description="Tanımadığınız oturumları sonlandırın. Yenileme tokenları hiçbir zaman tarayıcı uygulama durumuna alınmaz."
        actions={
          <Button variant="danger" onClick={() => void logoutAll()}>
            Tüm oturumları kapat
          </Button>
        }
      />
      <DataTable
        caption="Aktif oturumlar"
        headers={['İstemci', 'IP', 'Başlangıç', 'Son kullanım', 'Bitiş', 'İşlem']}
        rows={rows.map((row) => [
          <span key="client">
            {row.userAgent ?? 'Bilinmeyen istemci'}{' '}
            {row.current ? <strong>(bu oturum)</strong> : null}
          </span>,
          row.ipAddress ?? '—',
          formatDate(row.createdAt),
          formatDate(row.lastUsedAt),
          formatDate(row.expiresAt),
          row.current ? (
            'Geçerli oturum'
          ) : (
            <Button
              key="revoke"
              variant="secondary"
              onClick={() => {
                setRevoke(row);
              }}
            >
              Sonlandır
            </Button>
          ),
        ])}
      />
      <Dialog
        open={revoke !== null}
        title="Oturumu sonlandır"
        description="Seçili istemci bir sonraki istekte yeniden giriş yapmak zorunda kalacak."
        onClose={() => {
          setRevoke(null);
        }}
      >
        <Button variant="danger" onClick={() => void revokeOne()}>
          Oturumu sonlandır
        </Button>
      </Dialog>
    </>
  );
}

interface MfaStatus {
  readonly enabled: boolean;
  readonly method: Readonly<Record<string, unknown>> | null;
  readonly recoveryCodesAvailable: number;
}
interface MfaSetup {
  readonly methodId: string;
  readonly secret: string;
  readonly uri: string;
}

export function SecurityScreen() {
  const { setAssuredAccessToken } = useAuth();
  const toast = useToast();
  const client = useQueryClient();
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [setup, setSetup] = useState<MfaSetup | null>(null);
  const [recovery, setRecovery] = useState<readonly string[] | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  const query = useQuery({
    queryKey: ['mfa-status'],
    queryFn: ({ signal }) => apiClient.get<MfaStatus>('/auth/mfa/status', { signal }),
  });
  async function beginSetup(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    setSetup(await apiClient.post<MfaSetup>('/auth/mfa/totp/setup', { password }));
    setPassword('');
  }
  async function verify() {
    const response = await apiClient.post<{
      readonly accessToken: string;
      readonly recoveryCodes: readonly string[];
    }>('/auth/mfa/totp/verify', { code });
    await setAssuredAccessToken(response.accessToken);
    setRecovery(response.recoveryCodes);
    setSetup(null);
    setCode('');
    await client.invalidateQueries({ queryKey: ['mfa-status'] });
  }
  async function regenerate() {
    const response = await apiClient.post<{ readonly recoveryCodes: readonly string[] }>(
      '/auth/mfa/recovery-codes/regenerate',
      { password },
    );
    setRecovery(response.recoveryCodes);
    setPassword('');
    setAcknowledged(false);
  }
  async function disable() {
    await apiClient.post('/auth/mfa/totp/disable', { password });
    setPassword('');
    toast.show('MFA devre dışı bırakıldı.', 'success');
    await client.invalidateQueries({ queryKey: ['mfa-status'] });
  }
  if (query.isLoading) return <PageSkeleton />;
  if (query.error) return <QueryError error={query.error} retry={() => void query.refetch()} />;
  const status = query.data;
  return (
    <>
      <PageHeader
        eyebrow="Hesap güvenliği"
        title="Çok faktörlü doğrulama"
        description="TOTP sırrı ve kurtarma kodları yalnızca oluşturuldukları anda bellekte gösterilir."
      />
      <Card>
        <h2>Durum</h2>
        <p>
          <StatusBadge status={status?.enabled ? 'enabled' : 'disabled'} /> · Kullanılabilir
          kurtarma kodu: {status?.recoveryCodesAvailable ?? 0}
        </p>
        {!status?.enabled ? (
          <form onSubmit={(event) => void beginSetup(event)} className="form-stack">
            <Field label="Mevcut parola" required>
              <Input
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(event) => {
                  setPassword(event.target.value);
                }}
              />
            </Field>
            <Button type="submit" disabled={!password}>
              TOTP kurulumunu başlat
            </Button>
          </form>
        ) : (
          <div className="form-stack">
            <Field label="Mevcut parola" description="Kod yenileme veya MFA kapatma için gerekir.">
              <Input
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(event) => {
                  setPassword(event.target.value);
                }}
              />
            </Field>
            <div className="inline-actions">
              <Button
                variant="secondary"
                onClick={() => {
                  void regenerate();
                }}
                disabled={!password}
              >
                Kurtarma kodlarını yenile
              </Button>
              <Button variant="danger" onClick={() => void disable()} disabled={!password}>
                MFA'yı kapat
              </Button>
            </div>
          </div>
        )}
      </Card>
      <Dialog
        open={setup !== null}
        title="Doğrulayıcıyı bağla"
        description="Bu sır yalnızca şimdi gösterilir. QR kodunu taratın ve üretilen kodu doğrulayın."
        onClose={() => {
          setSetup(null);
        }}
      >
        {setup ? (
          <>
            <div className="qr-wrap">
              <QRCodeSVG value={setup.uri} title="TOTP kurulum QR kodu" />
            </div>
            <code className="one-time-secret">{setup.secret}</code>
            <Field label="Tek kullanımlık kod" required>
              <Input
                inputMode="numeric"
                autoComplete="one-time-code"
                value={code}
                onChange={(event) => {
                  setCode(event.target.value);
                }}
              />
            </Field>
            <Button disabled={code.length < 6} onClick={() => void verify()}>
              Kurulumu doğrula
            </Button>
          </>
        ) : null}
      </Dialog>
      <OneTimeSecretDialog
        title="Kurtarma kodları"
        values={recovery}
        acknowledged={acknowledged}
        onAcknowledge={setAcknowledged}
        onClose={() => {
          setRecovery(null);
          setAcknowledged(false);
        }}
      />
    </>
  );
}

function validCidr(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  const [address, prefix] = trimmed.split('/');
  if (!address || prefix === undefined || !/^\d{1,3}$/u.test(prefix)) return false;
  const size = Number(prefix);
  if (address.includes(':')) return size >= 0 && size <= 128 && /^[0-9a-f:]+$/iu.test(address);
  const octets = address.split('.');
  return (
    size >= 0 &&
    size <= 32 &&
    octets.length === 4 &&
    octets.every((part) => /^\d{1,3}$/u.test(part) && Number(part) <= 255)
  );
}

export function ApiKeysScreen() {
  const client = useQueryClient();
  const toast = useToast();
  const [name, setName] = useState('');
  const [scopes, setScopes] = useState('notifications.read');
  const [cidrs, setCidrs] = useState('');
  const [pending, setPending] = useState<{
    readonly action: 'create' | 'rotate';
    readonly id?: string;
  } | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  const query = useQuery({
    queryKey: ['api-keys'],
    queryFn: ({ signal }) =>
      apiClient.get<{ readonly data: readonly ApiKeyRecord[] }>('/api-keys', { signal }),
  });
  const allowedIps = cidrs
    .split(/\s|,/u)
    .map((item) => item.trim())
    .filter(Boolean);
  const cidrValid = allowedIps.every(validCidr);
  async function complete(token: string) {
    if (!pending) return;
    const response =
      pending.action === 'create'
        ? await apiClient.post<ApiKeyRecord>(
            '/api-keys',
            {
              name,
              scopes: scopes
                .split(',')
                .map((item) => item.trim())
                .filter(Boolean),
              allowedIps,
            },
            { stepUpToken: token },
          )
        : await apiClient.post<ApiKeyRecord>(`/api-keys/${String(pending.id)}/rotate`, undefined, {
            stepUpToken: token,
          });
    setSecret(response.secret ?? null);
    setPending(null);
    setAcknowledged(false);
    setName('');
    setCidrs('');
    await client.invalidateQueries({ queryKey: ['api-keys'] });
  }
  async function revoke(id: string) {
    await apiClient.post(`/api-keys/${id}/revoke`);
    toast.show('API anahtarı iptal edildi.', 'success');
    await client.invalidateQueries({ queryKey: ['api-keys'] });
  }
  async function remove(id: string) {
    await apiClient.delete(`/api-keys/${id}`);
    toast.show('API anahtarı silindi.', 'success');
    await client.invalidateQueries({ queryKey: ['api-keys'] });
  }
  if (query.isLoading) return <PageSkeleton />;
  if (query.error) return <QueryError error={query.error} retry={() => void query.refetch()} />;
  const rows = query.data?.data ?? [];
  return (
    <>
      <PageHeader
        eyebrow="Makine kimlikleri"
        title="API anahtarları"
        description="Düz metin anahtar yalnızca oluşturma veya döndürme yanıtında bir kez gösterilir; tarayıcı depolamasına yazılmaz."
        actions={<RefreshButton onClick={() => void query.refetch()} />}
      />
      <Card>
        <h2>Yeni anahtar</h2>
        <div className="form-grid">
          <Field label="Ad" required>
            <Input
              value={name}
              onChange={(event) => {
                setName(event.target.value);
              }}
            />
          </Field>
          <Field label="Kapsamlar" description="Virgülle ayırın.">
            <Input
              value={scopes}
              onChange={(event) => {
                setScopes(event.target.value);
              }}
            />
          </Field>
          <Field
            label="IP izin listesi"
            description="Boş liste tüm IP'ler anlamına gelir. IPv4/IPv6 CIDR kullanın."
            error={!cidrValid ? 'Geçersiz CIDR girdisi.' : undefined}
          >
            <Input
              value={cidrs}
              onChange={(event) => {
                setCidrs(event.target.value);
              }}
              placeholder="203.0.113.0/24, 2001:db8::/32"
            />
          </Field>
        </div>
        <Button
          disabled={!name || !cidrValid}
          onClick={() => {
            setPending({ action: 'create' });
          }}
        >
          Oluştur ve doğrula
        </Button>
      </Card>
      {rows.length === 0 ? (
        <EmptyState title="API anahtarı yok" description="Henüz anahtar oluşturulmadı." />
      ) : (
        <DataTable
          caption="API anahtarları"
          headers={['Ad', 'Önek', 'Kapsamlar', 'IP listesi', 'Durum', 'Son kullanım', 'İşlemler']}
          rows={rows.map((row) => [
            row.name,
            row.keyPrefix,
            row.scopes.join(', '),
            row.allowedIps.length ? row.allowedIps.join(', ') : 'Tüm IP’ler',
            <StatusBadge key="status" status={row.status} />,
            formatDate(row.lastUsedAt),
            <div key="actions" className="inline-actions">
              <Button
                variant="secondary"
                onClick={() => {
                  setPending({ action: 'rotate', id: row.id });
                }}
              >
                Döndür
              </Button>
              <Button variant="secondary" onClick={() => void revoke(row.id)}>
                İptal
              </Button>
              <Button variant="danger" onClick={() => void remove(row.id)}>
                Sil
              </Button>
            </div>,
          ])}
        />
      )}
      <StepUpDialog
        open={pending !== null}
        binding={{
          action: pending?.action === 'rotate' ? 'api_keys.rotate' : 'api_keys.create',
          ...(pending?.id ? { resourceId: pending.id } : {}),
        }}
        onClose={() => {
          setPending(null);
        }}
        onComplete={(token) => void complete(token)}
      />
      <OneTimeSecretDialog
        title="API anahtarını şimdi kaydedin"
        values={secret ? [secret] : null}
        acknowledged={acknowledged}
        onAcknowledge={setAcknowledged}
        onClose={() => {
          setSecret(null);
          setAcknowledged(false);
        }}
      />
    </>
  );
}

function OneTimeSecretDialog({
  title,
  values,
  acknowledged,
  onAcknowledge,
  onClose,
}: {
  readonly title: string;
  readonly values: readonly string[] | null;
  readonly acknowledged: boolean;
  readonly onAcknowledge: (value: boolean) => void;
  readonly onClose: () => void;
}) {
  async function copy() {
    if (values) await navigator.clipboard.writeText(values.join('\n'));
  }
  return (
    <Dialog
      open={values !== null}
      title={title}
      description="Pencere kapandıktan sonra bu değerler yeniden gösterilemez ve uygulama belleğinden silinir."
      onClose={() => {
        if (acknowledged) onClose();
      }}
    >
      <pre className="one-time-secret">{values?.join('\n')}</pre>
      <Button variant="secondary" onClick={() => void copy()}>
        Panoya kopyala
      </Button>
      <label className="check-row">
        <input
          type="checkbox"
          checked={acknowledged}
          onChange={(event) => {
            onAcknowledge(event.target.checked);
          }}
        />
        Değerleri güvenli biçimde kaydettiğimi anlıyorum.
      </label>
      <Button disabled={!acknowledged} onClick={onClose}>
        Güvenli biçimde kapat
      </Button>
    </Dialog>
  );
}
