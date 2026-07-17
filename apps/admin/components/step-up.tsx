'use client';

import { Button, Card, Dialog, Field, Input } from '@pulse/ui';
import { useRouter, useSearchParams } from 'next/navigation';
import { useState, type SyntheticEvent } from 'react';
import { apiClient, ApiError } from '@/lib/api-client';

export interface StepUpBinding {
  readonly action: string;
  readonly resourceId?: string;
  readonly recipientCount?: number;
  readonly notificationVersion?: number;
}

export function StepUpDialog({
  open,
  binding,
  onComplete,
  onClose,
}: {
  readonly open: boolean;
  readonly binding: StepUpBinding;
  readonly onComplete: (token: string) => void;
  readonly onClose: () => void;
}) {
  const [method, setMethod] = useState<'mfa' | 'password'>('mfa');
  const [proof, setProof] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  async function submit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const response = await apiClient.post<{ readonly confirmationToken: string }>(
        `/auth/step-up/${method}`,
        {
          ...binding,
          oneTime: true,
          ...(method === 'mfa' ? { code: proof } : { password: proof }),
        },
      );
      setProof('');
      onComplete(response.confirmationToken);
    } catch (caught: unknown) {
      setError(
        caught instanceof ApiError
          ? caught
          : new ApiError(0, 'STEP_UP_FAILED', 'Ek doğrulama tamamlanamadı.'),
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      open={open}
      title="Hassas işlem doğrulaması"
      description="Bu kanıt işleme, kaynağa ve mevcut oturuma bağlıdır; yalnızca bir kez kullanılabilir."
      onClose={onClose}
    >
      <form onSubmit={(event) => void submit(event)} className="form-stack">
        {error ? (
          <div className="inline-error" role="alert">
            Doğrulama başarısız oldu.
            {error.requestId ? <small>İstek: {error.requestId}</small> : null}
          </div>
        ) : null}
        <Field label="Doğrulama yöntemi">
          <select
            className="select"
            value={method}
            onChange={(event) => {
              setMethod(event.target.value as 'mfa' | 'password');
            }}
          >
            <option value="mfa">MFA kodu</option>
            <option value="password">Parola</option>
          </select>
        </Field>
        <Field label={method === 'mfa' ? 'Tek kullanımlık kod' : 'Parola'} required>
          <Input
            type={method === 'mfa' ? 'text' : 'password'}
            inputMode={method === 'mfa' ? 'numeric' : undefined}
            autoComplete={method === 'mfa' ? 'one-time-code' : 'current-password'}
            value={proof}
            onChange={(event) => {
              setProof(event.target.value);
            }}
            required
          />
        </Field>
        <div className="inline-actions">
          <Button type="submit" disabled={busy}>
            {busy ? 'Doğrulanıyor…' : 'Doğrula ve devam et'}
          </Button>
          <Button variant="secondary" onClick={onClose}>
            Vazgeç
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export function StepUpPage() {
  const router = useRouter();
  const params = useSearchParams();
  const action = params.get('action') ?? 'account.security';
  const returnTo = params.get('returnTo') ?? '/account/security';
  const [token, setToken] = useState<string | null>(null);
  return (
    <main className="auth-page">
      <Card className="auth-card">
        <h1>Ek doğrulama</h1>
        <p>İşlem: {action}. Kanıt yalnızca bellekte tutulur ve sayfa kapandığında temizlenir.</p>
        <Button
          onClick={() => {
            setToken('pending');
          }}
        >
          Doğrulamayı başlat
        </Button>
        <StepUpDialog
          open={token === 'pending'}
          binding={{ action }}
          onClose={() => {
            setToken(null);
          }}
          onComplete={() => {
            router.replace(returnTo);
          }}
        />
      </Card>
    </main>
  );
}
