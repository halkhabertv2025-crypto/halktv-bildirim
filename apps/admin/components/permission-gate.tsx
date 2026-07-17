'use client';

import { EmptyState } from '@pulse/ui';
import type { ReactNode } from 'react';
import { useAuth } from '@/lib/auth';
import { hasPermission } from '@/lib/policy';
import type { Permission } from '@/lib/types';

export function PermissionGate({
  permission,
  children,
  fallback,
}: {
  readonly permission?: Permission | readonly Permission[];
  readonly children: ReactNode;
  readonly fallback?: ReactNode;
}) {
  const { user } = useAuth();
  if (!user || !hasPermission(user.permissions, permission)) {
    return (
      fallback ?? (
        <EmptyState
          title="Bu alan için yetkiniz yok"
          description="Erişim sunucu tarafında da denetlenir. Rol yöneticinizle iletişime geçin."
        />
      )
    );
  }
  return children;
}
