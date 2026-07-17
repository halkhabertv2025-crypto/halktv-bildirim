'use client';

import { Button, Card, EnvironmentBadge, Field, Input } from '@pulse/ui';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useState, type SyntheticEvent } from 'react';
import { ApiError } from '@/lib/api-client';
import { useAuth } from '@/lib/auth';
import { publicConfig } from '@/lib/config';

function LoginContent() {
  const router = useRouter();
  const params = useSearchParams();
  const { login } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  async function submit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await login({ email, password });
      router.replace(params.get('returnTo') ?? '/dashboard');
    } catch (caught: unknown) {
      if (caught instanceof ApiError && caught.code === 'AUTH_MFA_REQUIRED') {
        sessionStorage.setItem('pulse_pending_email', email);
        router.push('/mfa');
        return;
      }
      setError(
        caught instanceof ApiError
          ? caught
          : new ApiError(0, 'NETWORK_ERROR', 'Sunucuya bağlanılamadı. Bağlantınızı kontrol edin.'),
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="auth-page">
      <div className="auth-brand">
        <span className="brand-mark" aria-hidden="true">
          P
        </span>
        <div>
          <strong>{publicConfig.appName}</strong>
          <p>Haber merkezi bildirim operasyonları</p>
        </div>
      </div>
      <Card className="auth-card">
        <EnvironmentBadge environment={publicConfig.environment}>
          {publicConfig.environment === 'production' ? 'CANLI ORTAM' : 'GELİŞTİRME · MOCK'}
        </EnvironmentBadge>
        <h1>Güvenli giriş</h1>
        <p>Kurumsal hesabınızla devam edin. Başarısız giriş mesajları hesap varlığını açıklamaz.</p>
        {params.get('reason') === 'session' ? (
          <div className="inline-warning" role="status">
            Oturumunuz sona erdi. Lütfen yeniden giriş yapın.
          </div>
        ) : null}
        {error ? (
          <div className="inline-error" role="alert">
            <strong>
              {error.status === 429
                ? 'Çok fazla deneme yapıldı. Bir süre sonra tekrar deneyin.'
                : 'E-posta veya parola doğrulanamadı.'}
            </strong>
            {error.requestId ? <small>Destek istek kimliği: {error.requestId}</small> : null}
          </div>
        ) : null}
        <form onSubmit={(event) => void submit(event)} className="form-stack">
          <Field label="E-posta" required>
            <Input
              type="email"
              autoComplete="username"
              value={email}
              onChange={(event) => {
                setEmail(event.target.value);
              }}
              required
              disabled={busy}
            />
          </Field>
          <Field label="Parola" required>
            <Input
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(event) => {
                setPassword(event.target.value);
              }}
              required
              disabled={busy}
            />
          </Field>
          <Button type="submit" disabled={busy}>
            {busy ? 'Doğrulanıyor…' : 'Giriş yap'}
          </Button>
        </form>
        <small className="security-note">
          Erişim anahtarı yalnızca tarayıcı belleğinde tutulur.
        </small>
      </Card>
    </main>
  );
}

export default function LoginPage() {
  return (
    <Suspense fallback={<main className="auth-page">Giriş hazırlanıyor…</main>}>
      <LoginContent />
    </Suspense>
  );
}
