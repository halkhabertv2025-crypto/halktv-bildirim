'use client';

import { Button, Card, Field, Input } from '@pulse/ui';
import { useRouter } from 'next/navigation';
import { useState, type SyntheticEvent } from 'react';
import { ApiError } from '@/lib/api-client';
import { useAuth } from '@/lib/auth';

export default function MfaPage() {
  const router = useRouter();
  const { login } = useAuth();
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [recovery, setRecovery] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    const email = sessionStorage.getItem('pulse_pending_email') ?? '';
    setBusy(true);
    setError(null);
    try {
      await login({
        email,
        password,
        ...(recovery ? { recoveryCode: code } : { mfaCode: code }),
      });
      sessionStorage.removeItem('pulse_pending_email');
      router.replace('/dashboard');
    } catch (caught: unknown) {
      setError(
        caught instanceof ApiError
          ? caught
          : new ApiError(0, 'NETWORK_ERROR', 'Doğrulama tamamlanamadı.'),
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="auth-page">
      <Card className="auth-card">
        <span className="eyebrow">İkinci güvenlik adımı</span>
        <h1>{recovery ? 'Kurtarma kodu' : 'Tek kullanımlık kod'}</h1>
        <p>
          {recovery
            ? 'Daha önce güvenli bir yerde sakladığınız tek kullanımlık kurtarma kodunu girin.'
            : 'Kimlik doğrulama uygulamanızdaki 6 haneli kodu girin.'}
        </p>
        {error ? (
          <div className="inline-error" role="alert">
            Kod doğrulanamadı.
            {error.requestId ? <small>İstek: {error.requestId}</small> : null}
          </div>
        ) : null}
        <form onSubmit={(event) => void submit(event)} className="form-stack">
          <Field label="Parola" required>
            <Input
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(event) => {
                setPassword(event.target.value);
              }}
              required
            />
          </Field>
          <Field label={recovery ? 'Kurtarma kodu' : 'Doğrulama kodu'} required>
            <Input
              className="otp-input"
              inputMode={recovery ? 'text' : 'numeric'}
              autoComplete="one-time-code"
              pattern={recovery ? undefined : '[0-9]{6}'}
              maxLength={recovery ? 64 : 6}
              value={code}
              onChange={(event) => {
                setCode(event.target.value);
              }}
              aria-describedby="mfa-help"
              required
            />
          </Field>
          <small id="mfa-help">Kod değeri günlüklerde veya tarayıcı depolamasında tutulmaz.</small>
          <Button type="submit" disabled={busy}>
            {busy ? 'Kontrol ediliyor…' : 'Doğrula'}
          </Button>
          <Button
            variant="ghost"
            onClick={() => {
              setRecovery((value) => !value);
            }}
          >
            {recovery ? 'Kimlik doğrulama kodu kullan' : 'Kurtarma kodu kullan'}
          </Button>
        </form>
      </Card>
    </main>
  );
}
