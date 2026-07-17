'use client';

import { Button, ErrorState, Skeleton } from '@pulse/ui';
import type { ReactNode } from 'react';
import { ApiError } from '@/lib/api-client';

export function PageHeader({
  eyebrow,
  title,
  description,
  actions,
}: {
  readonly eyebrow: string;
  readonly title: string;
  readonly description: string;
  readonly actions?: ReactNode;
}) {
  return (
    <header className="page-header">
      <div>
        <span className="eyebrow">{eyebrow}</span>
        <h1>{title}</h1>
        <p>{description}</p>
      </div>
      {actions ? <div className="page-actions">{actions}</div> : null}
    </header>
  );
}

export function QueryError({
  error,
  retry,
}: {
  readonly error: Error;
  readonly retry: () => void;
}) {
  const apiError = error instanceof ApiError ? error : null;
  return (
    <ErrorState
      title={
        apiError?.status === 403
          ? 'Erişim reddedildi'
          : apiError?.status === 429
            ? 'İstek sınırı aşıldı'
            : 'Veriler alınamadı'
      }
      message={apiError?.message ?? 'Ağ bağlantısını ve API hizmetini kontrol edin.'}
      requestId={apiError?.requestId}
      onRetry={retry}
    />
  );
}

export function PageSkeleton() {
  return (
    <div className="stack" aria-busy="true">
      <Skeleton className="skeleton-large" />
      <Skeleton className="skeleton-large" />
    </div>
  );
}

export function formatDate(value: string | Date | null | undefined): string {
  if (!value) return '—';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('tr-TR', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Europe/Istanbul',
  }).format(date);
}

export function formatNumber(value: string | number | null | undefined): string {
  const numeric = Number(value ?? 0);
  return new Intl.NumberFormat('tr-TR').format(Number.isFinite(numeric) ? numeric : 0);
}

export function RefreshButton({ onClick }: { readonly onClick: () => void }) {
  return (
    <Button variant="secondary" onClick={onClick}>
      Yenile
    </Button>
  );
}
