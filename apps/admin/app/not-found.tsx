import { Card } from '@pulse/ui';
import Link from 'next/link';

export default function NotFound() {
  return (
    <main className="auth-page">
      <Card className="auth-card">
        <span className="eyebrow">404</span>
        <h1>Sayfa bulunamadı</h1>
        <p>Bağlantı artık geçerli olmayabilir veya bu kaynak kaldırılmış olabilir.</p>
        <Link className="button button-primary button-md" href="/dashboard">
          Genel bakışa dön
        </Link>
      </Card>
    </main>
  );
}
