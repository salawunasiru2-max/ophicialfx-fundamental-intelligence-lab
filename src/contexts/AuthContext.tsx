import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { User } from 'firebase/auth';
import {
  firebaseConfigStatus,
  getFirebaseServices,
  readCurrentUserAdminMarker,
  reloadCurrentUser,
  signInWithGoogle,
  signOutUser,
  subscribeToAuthState,
} from '../lib/firebase';

export type AdminAccessStatus =
  | 'signed_out'
  | 'loading'
  | 'unverified'
  | 'admin'
  | 'missing'
  | 'permission_denied'
  | 'error';

interface AuthContextValue {
  user: User | null;
  isAuthReady: boolean;
  isAuthenticated: boolean;
  isEmailVerified: boolean;
  isAdmin: boolean;
  adminStatus: AdminAccessStatus;
  adminError: string | null;
  authError: string | null;
  isConfigured: boolean;
  isSigningIn: boolean;
  isRefreshingAccess: boolean;
  signIn: () => Promise<void>;
  signOut: () => Promise<void>;
  refreshAccessStatus: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

async function checkEmailVerification(targetUser: User): Promise<boolean> {
  try {
    const tokenResult = await targetUser.getIdTokenResult();
    return Boolean(targetUser.emailVerified) && tokenResult.claims.email_verified === true;
  } catch {
    return Boolean(targetUser.emailVerified);
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [isAuthReady, setIsAuthReady] = useState(false);
  const [isEmailVerified, setIsEmailVerified] = useState(false);
  const [adminStatus, setAdminStatus] = useState<AdminAccessStatus>('signed_out');
  const [adminError, setAdminError] = useState<string | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [isSigningIn, setIsSigningIn] = useState(false);
  const [isRefreshingAccess, setIsRefreshingAccess] = useState(false);

  const reloadedUnverifiedUidRef = useRef<string | null>(null);
  const requestIdRef = useRef(0);

  const evaluateUserAccess = useCallback(
    async (
      targetUser: User | null,
      options: { forceReload?: boolean; isCancelled?: () => boolean } = {},
    ) => {
      const requestId = ++requestIdRef.current;
      const isStale = () =>
        Boolean(options.isCancelled?.()) || requestId !== requestIdRef.current;

      if (!targetUser) {
        reloadedUnverifiedUidRef.current = null;
        if (!isStale()) {
          setIsEmailVerified(false);
          setAdminStatus('signed_out');
          setAdminError(null);
        }
        return;
      }

      if (!isStale()) {
        setAdminStatus('loading');
        setAdminError(null);
      }

      let activeUser = targetUser;
      let verified = await checkEmailVerification(activeUser);

      if (
        (!verified && reloadedUnverifiedUidRef.current !== activeUser.uid) ||
        options.forceReload
      ) {
        reloadedUnverifiedUidRef.current = activeUser.uid;
        try {
          const reloaded = await reloadCurrentUser();
          if (reloaded) {
            activeUser = reloaded;
            verified = await checkEmailVerification(activeUser);
          }
        } catch {
          // Keep current verification status if reload fails
        }
      }

      if (isStale()) {
        return;
      }

      setUser(activeUser);
      setIsEmailVerified(verified);

      if (!verified) {
        setAdminStatus('unverified');
        setAdminError(
          'Your account email is not verified. Firestore rules require a verified email before checking admin access.',
        );
        return;
      }

      const result = await readCurrentUserAdminMarker(activeUser.uid);
      if (isStale()) {
        return;
      }

      if (result.status === 'admin') {
        setAdminStatus('admin');
        setAdminError(null);
      } else if (result.status === 'missing') {
        setAdminStatus('missing');
        setAdminError(null);
      } else if (result.status === 'permission_denied') {
        setAdminStatus('permission_denied');
        setAdminError(result.message);
      } else {
        setAdminStatus('error');
        setAdminError(result.message);
      }
    },
    [],
  );

  useEffect(() => {
    let cancelled = false;
    const unsubscribe = subscribeToAuthState((nextUser) => {
      setUser(nextUser);
      setIsAuthReady(true);
      void evaluateUserAccess(nextUser, { isCancelled: () => cancelled });
    });

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [evaluateUserAccess]);

  useEffect(() => {
    if (typeof window === 'undefined' || !user || adminStatus !== 'error') {
      return;
    }

    let cancelled = false;
    const handleOnline = () => {
      if (!cancelled) {
        void evaluateUserAccess(user, { isCancelled: () => cancelled });
      }
    };

    window.addEventListener('online', handleOnline);
    return () => {
      cancelled = true;
      window.removeEventListener('online', handleOnline);
    };
  }, [user, adminStatus, evaluateUserAccess]);

  const handleSignIn = useCallback(async () => {
    if (!firebaseConfigStatus.isConfigured || isSigningIn) {
      return;
    }

    setIsSigningIn(true);
    setAuthError(null);
    try {
      await signInWithGoogle();
    } catch (error) {
      const code =
        typeof error === 'object' && error !== null && 'code' in error
          ? String((error as { code?: unknown }).code)
          : '';
      if (
        code !== 'auth/popup-closed-by-user' &&
        code !== 'auth/cancelled-popup-request'
      ) {
        setAuthError(
          code === 'auth/unauthorized-domain'
            ? 'This app domain is not authorized in Firebase Authentication settings.'
            : 'Google sign-in failed. Please try again.',
        );
        console.error('Google authentication failed.', code || 'unknown_error');
      }
    } finally {
      setIsSigningIn(false);
    }
  }, [isSigningIn]);

  const handleSignOut = useCallback(async () => {
    if (!firebaseConfigStatus.isConfigured) {
      return;
    }
    setAuthError(null);
    await signOutUser();
  }, []);

  const refreshAccessStatus = useCallback(async () => {
    const activeUser = getFirebaseServices()?.auth.currentUser ?? user;
    if (!firebaseConfigStatus.isConfigured || !activeUser || isRefreshingAccess) {
      return;
    }
    setIsRefreshingAccess(true);
    try {
      await evaluateUserAccess(activeUser, { forceReload: true });
    } finally {
      setIsRefreshingAccess(false);
    }
  }, [user, isRefreshingAccess, evaluateUserAccess]);

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      isAuthReady,
      isAuthenticated: Boolean(user),
      isEmailVerified,
      isAdmin: adminStatus === 'admin',
      adminStatus,
      adminError,
      authError,
      isConfigured: firebaseConfigStatus.isConfigured,
      isSigningIn,
      isRefreshingAccess,
      signIn: handleSignIn,
      signOut: handleSignOut,
      refreshAccessStatus,
    }),
    [
      user,
      isAuthReady,
      isEmailVerified,
      adminStatus,
      adminError,
      authError,
      isSigningIn,
      isRefreshingAccess,
      handleSignIn,
      handleSignOut,
      refreshAccessStatus,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return ctx;
}
