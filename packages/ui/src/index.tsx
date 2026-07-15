import type { ReactNode } from 'react';
export interface EnvironmentBadgeProps {
  readonly children: ReactNode;
}
export function EnvironmentBadge({ children }: EnvironmentBadgeProps) {
  return <strong aria-label="Çalışma ortamı">{children}</strong>;
}
