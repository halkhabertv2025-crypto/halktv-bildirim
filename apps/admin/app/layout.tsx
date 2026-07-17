import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { AppProviders } from '@/components/providers';
import { publicConfig } from '@/lib/config';
import './globals.css';

export const metadata: Metadata = {
  title: {
    default: publicConfig.appName,
    template: `%s · ${publicConfig.appName}`,
  },
  description: 'Halk TV bildirim operasyonları, onay ve güvenlik yönetim paneli',
};

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="tr">
      <body>
        <AppProviders>{children}</AppProviders>
      </body>
    </html>
  );
}
