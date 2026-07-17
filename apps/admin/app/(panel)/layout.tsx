import type { ReactNode } from 'react';
import { AppShell } from '@/components/app-shell';

export default function PanelLayout({ children }: { readonly children: ReactNode }) {
  return <AppShell>{children}</AppShell>;
}
