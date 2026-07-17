'use client';

import { useRouter } from 'next/navigation';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { apiClient, ApiError } from './api-client';
import type { AuthResponse, CurrentUser } from './types';

interface LoginInput {
  readonly email: string;
  readonly password: string;
  readonly mfaCode?: string;
  readonly recoveryCode?: string;
}

interface AuthContextValue {
  readonly user: CurrentUser | null;
  readonly loading: boolean;
  readonly login: (input: LoginInput) => Promise<AuthResponse>;
  readonly restore: () => Promise<boolean>;
  readonly logout: () => Promise<void>;
  readonly logoutAll: () => Promise<void>;
  readonly setAssuredAccessToken: (token: string) => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

async function markSession(active: boolean): Promise<void> {
  await fetch('/api/session', {
    method: active ? 'POST' : 'DELETE',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
  });
}

export function AuthProvider({ children }: { readonly children: ReactNode }) {
  const router = useRouter();
  const [user, setUser] = useState<CurrentUser | null>(null);
  const [loading, setLoading] = useState(true);

  const clearSession = useCallback(async () => {
    apiClient.clear();
    setUser(null);
    await markSession(false).catch(() => undefined);
  }, []);

  const loadMe = useCallback(async () => {
    const me = await apiClient.get<CurrentUser>('/auth/me', { skipRefresh: true });
    setUser(me);
    return me;
  }, []);

  const restore = useCallback(async () => {
    setLoading(true);
    try {
      const refreshed = await apiClient.post<AuthResponse>('/auth/refresh', undefined, {
        skipRefresh: true,
      });
      apiClient.setAccessToken(refreshed.accessToken);
      await loadMe();
      await markSession(true);
      return true;
    } catch {
      await clearSession();
      return false;
    } finally {
      setLoading(false);
    }
  }, [clearSession, loadMe]);

  useEffect(() => {
    apiClient.onAuthLoss(() => {
      void clearSession().then(() => {
        router.replace('/login?reason=session');
      });
    });
    void restore();
  }, [clearSession, restore, router]);

  const login = useCallback(
    async (input: LoginInput) => {
      const response = await apiClient.post<AuthResponse>('/auth/login', input, {
        skipRefresh: true,
      });
      apiClient.setAccessToken(response.accessToken);
      await loadMe();
      await markSession(true);
      return response;
    },
    [loadMe],
  );

  const logout = useCallback(async () => {
    try {
      await apiClient.post('/auth/logout');
    } catch (error: unknown) {
      if (!(error instanceof ApiError) || error.status !== 401) throw error;
    } finally {
      await clearSession();
      router.replace('/login');
    }
  }, [clearSession, router]);

  const logoutAll = useCallback(async () => {
    await apiClient.post('/auth/logout-all');
    await clearSession();
    router.replace('/login');
  }, [clearSession, router]);

  const setAssuredAccessToken = useCallback(
    async (token: string) => {
      apiClient.setAccessToken(token);
      await loadMe();
    },
    [loadMe],
  );

  const value = useMemo<AuthContextValue>(
    () => ({ user, loading, login, restore, logout, logoutAll, setAssuredAccessToken }),
    [user, loading, login, restore, logout, logoutAll, setAssuredAccessToken],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used inside AuthProvider.');
  return context;
}
