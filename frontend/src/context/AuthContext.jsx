import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import {
  authApi,
  getToken,
  setToken,
  clearToken,
  setUnauthorizedHandler,
} from '../services/api';

const AuthContext = createContext(null);

const ADMIN_ROLES = ['super_admin', 'hr_admin'];

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  // `loading` covers the initial token-revalidation only. Without it the app
  // would flash the sign-in page on every refresh for a logged-in user.
  const [loading, setLoading] = useState(Boolean(getToken()));
  const [sessionNotice, setSessionNotice] = useState('');

  const signOut = useCallback(
    async ({ notify = '' } = {}) => {
      // Tell the server for the audit log, but never block sign-out on it.
      if (getToken()) await authApi.logout().catch(() => {});
      clearToken();
      setUser(null);
      if (notify) setSessionNotice(notify);
    },
    []
  );

  // A 401 from anywhere in the app lands here.
  useEffect(() => {
    setUnauthorizedHandler((code) => {
      setUser(null);
      const messages = {
        TOKEN_EXPIRED: 'Your session expired. Please sign in again.',
        TOKEN_REVOKED: 'Your session is no longer valid. Please sign in again.',
        ACCOUNT_INACTIVE: 'This account has been deactivated. Contact your administrator.',
      };
      setSessionNotice(messages[code] || 'Please sign in to continue.');
    });
    return () => setUnauthorizedHandler(null);
  }, []);

  // Revalidate a stored token on boot: the token may be expired, or the
  // account may have been deactivated since it was issued.
  useEffect(() => {
    let cancelled = false;
    if (!getToken()) {
      setLoading(false);
      return () => {
        cancelled = true;
      };
    }

    (async () => {
      try {
        const res = await authApi.me();
        if (!cancelled) setUser(res.data);
      } catch {
        if (!cancelled) {
          clearToken();
          setUser(null);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  const signIn = useCallback(async (email, password) => {
    const res = await authApi.login(email, password);
    setToken(res.data.token);
    setUser(res.data.user);
    setSessionNotice('');
    return res.data.user;
  }, []);

  const refresh = useCallback(async () => {
    const res = await authApi.me();
    setUser(res.data);
    return res.data;
  }, []);

  const value = useMemo(
    () => ({
      user,
      loading,
      sessionNotice,
      clearSessionNotice: () => setSessionNotice(''),
      signIn,
      signOut,
      refresh,
      isAuthenticated: Boolean(user),
      isAdmin: ADMIN_ROLES.includes(user?.role),
      isSuperAdmin: user?.role === 'super_admin',
      isEmployee: user?.role === 'employee',
      employee: user?.employee || null,
      // Where this user belongs after sign-in.
      homePath: ADMIN_ROLES.includes(user?.role) ? '/admin' : '/employee',
    }),
    [user, loading, sessionNotice, signIn, signOut, refresh]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside an <AuthProvider>');
  return ctx;
}

export { ADMIN_ROLES };
