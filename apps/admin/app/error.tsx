'use client';

import { ErrorState } from '@pulse/ui';
import { useEffect } from 'react';

export default function ErrorPage({
  error,
  reset,
}: {
  readonly error: Error & { readonly digest?: string };
  readonly reset: () => void;
}) {
  useEffect(() => {
    // Only the opaque digest is suitable for correlation; error bodies may contain input.
    if (error.digest) console.error('Admin error digest', error.digest);
  }, [error.digest]);
  return (
    <main className="auth-page">
      <ErrorState
        title="Sayfa tamamlanamadı"
        message="Beklenmeyen bir hata oluştu. Tekrar deneyin veya destek ekibine başvurun."
        requestId={error.digest}
        onRetry={reset}
      />
    </main>
  );
}
