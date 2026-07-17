'use client';

import { Button, EnvironmentBadge, Skeleton } from '@pulse/ui';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useAuth } from '@/lib/auth';
import { publicConfig } from '@/lib/config';
import { availableNavigation } from '@/lib/policy';

function breadcrumbLabel(part: string): string {
  const labels: Readonly<Record<string, string>> = {
    dashboard: 'Genel Bakış',
    notifications: 'Bildirimler',
    new: 'Yeni',
    edit: 'Düzenle',
    approvals: 'Onaylar',
    devices: 'Cihazlar',
    subscriptions: 'Abonelikler',
    topics: 'Konular',
    segments: 'Segmentler',
    providers: 'Sağlayıcılar',
    operations: 'Operasyonlar',
    'api-keys': 'API Anahtarları',
    'security-events': 'Güvenlik Olayları',
    account: 'Hesabım',
    sessions: 'Oturumlar',
    security: 'Güvenlik',
  };
  return labels[part] ?? 'Detay';
}

export function AppShell({ children }: { readonly children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const { user, loading, logout } = useAuth();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  useEffect(() => {
    setSidebarOpen(false);
  }, [pathname]);
  useEffect(() => {
    if (!loading && !user) router.replace(`/login?returnTo=${encodeURIComponent(pathname)}`);
  }, [loading, pathname, router, user]);
  const navigation = useMemo(
    () => availableNavigation(user?.permissions ?? []),
    [user?.permissions],
  );
  if (loading || !user) {
    return (
      <main className="auth-loading" aria-busy="true">
        <Skeleton className="skeleton-large" />
        <p>Güvenli oturum doğrulanıyor…</p>
      </main>
    );
  }
  const parts = pathname.split('/').filter(Boolean);
  return (
    <div className="app-shell">
      <a href="#main-content" className="skip-link">
        Ana içeriğe geç
      </a>
      <aside className={sidebarOpen ? 'sidebar sidebar-open' : 'sidebar'} aria-label="Ana menü">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            P
          </span>
          <div>
            <strong>Pulse</strong>
            <small>Haber merkezi</small>
          </div>
        </div>
        <nav aria-label="Ana menü">
          {navigation.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              aria-current={pathname.startsWith(item.href) ? 'page' : undefined}
              className={pathname.startsWith(item.href) ? 'nav-link nav-link-active' : 'nav-link'}
            >
              <span aria-hidden="true">{item.shortLabel}</span>
              {item.label}
            </Link>
          ))}
        </nav>
        <div className="sidebar-footer">
          <EnvironmentBadge environment={publicConfig.environment}>
            {publicConfig.environment === 'production'
              ? 'CANLI'
              : publicConfig.environment === 'staging'
                ? 'TEST'
                : 'GELİŞTİRME · MOCK'}
          </EnvironmentBadge>
          <small>Gerçek gönderim yerel ortamda kapalıdır.</small>
        </div>
      </aside>
      {sidebarOpen ? (
        <button
          className="sidebar-backdrop"
          onClick={() => {
            setSidebarOpen(false);
          }}
          aria-label="Menüyü kapat"
        />
      ) : null}
      <div className="shell-main">
        <header className="topbar">
          <Button
            variant="ghost"
            className="mobile-menu"
            onClick={() => {
              setSidebarOpen((open) => !open);
            }}
            aria-expanded={sidebarOpen}
            aria-controls="sidebar"
          >
            Menü
          </Button>
          <div className="organization">
            <small>Organizasyon</small>
            <strong>Halk TV Haber Merkezi</strong>
          </div>
          <div className="health-pill" title="API ve kuyruk sağlık özeti">
            <span aria-hidden="true" className="health-dot" /> Sistem izleniyor
          </div>
          <details className="user-menu">
            <summary>
              <span>{user.displayName.slice(0, 2).toUpperCase()}</span>
              <span className="user-menu-copy">
                <strong>{user.displayName}</strong>
                <small>{user.roles.join(', ')}</small>
              </span>
            </summary>
            <div>
              <Link href="/account">Hesabım</Link>
              <Link href="/account/security">Güvenlik</Link>
              <button onClick={() => void logout()}>Çıkış yap</button>
            </div>
          </details>
        </header>
        <div className="content-wrap">
          <nav className="breadcrumbs" aria-label="Sayfa yolu">
            <Link href="/dashboard">Pulse</Link>
            {parts.map((part, index) => (
              <span key={`${part}-${String(index)}`}>
                <span aria-hidden="true">/</span> {breadcrumbLabel(part)}
              </span>
            ))}
          </nav>
          <main id="main-content" tabIndex={-1}>
            {children}
          </main>
        </div>
      </div>
    </div>
  );
}
