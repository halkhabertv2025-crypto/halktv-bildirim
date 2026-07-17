import { Suspense } from 'react';
import { StepUpPage } from '@/components/step-up';

export default function AuthStepUpPage() {
  return (
    <Suspense fallback={<main className="auth-page">Doğrulama hazırlanıyor…</main>}>
      <StepUpPage />
    </Suspense>
  );
}
