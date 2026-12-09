import {
  getApp,
  getApps,
  initializeApp,
  type FirebaseApp,
  type FirebaseOptions,
} from 'firebase/app';
import {
  GoogleAuthProvider,
  getAuth,
  onIdTokenChanged,
  signInWithPopup,
  signOut,
  type Auth,
  type Unsubscribe,
  type User,
} from 'firebase/auth';
import {
  doc,
  getDocFromServer,
  getFirestore,
  type Firestore,
} from 'firebase/firestore';

export const DEFAULT_FIREBASE_PROJECT_ID = 'ophicialfx--fundermental-news';
export const DEFAULT_FIRESTORE_DATABASE_ID = '(default)';

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: Array<{
      providerId?: string | null;
      email?: string | null;
    }>;
  };
}

export interface FirebaseConfigStatus {
  isConfigured: boolean;
  missingKeys: string[];
}

export interface FirebaseClientServices {
  app: FirebaseApp;
  auth: Auth;
  db: Firestore;
  googleProvider: GoogleAuthProvider;
}

export type AdminMarkerReadResult =
  | { status: 'admin' }
  | { status: 'missing' }
  | { status: 'permission_denied'; message: string }
  | { status: 'error'; message: string };

const VALID_DOC_ID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;

function readPublicEnv(value: string | undefined): string {
  if (!value) return '';
  const trimmed = value.trim();
  if (!trimmed || trimmed.startsWith('MY_')) return '';
  return trimmed;
}

const apiKey = readPublicEnv(import.meta.env.VITE_FIREBASE_API_KEY);
const authDomain = readPublicEnv(import.meta.env.VITE_FIREBASE_AUTH_DOMAIN);
const projectId =
  readPublicEnv(import.meta.env.VITE_FIREBASE_PROJECT_ID) ||
  DEFAULT_FIREBASE_PROJECT_ID;
const appId = readPublicEnv(import.meta.env.VITE_FIREBASE_APP_ID);
const firestoreDatabaseId =
  readPublicEnv(import.meta.env.VITE_FIREBASE_DATABASE_ID) ||
  DEFAULT_FIRESTORE_DATABASE_ID;

const missingKeys: string[] = [];
if (!apiKey) missingKeys.push('VITE_FIREBASE_API_KEY');
if (!authDomain) missingKeys.push('VITE_FIREBASE_AUTH_DOMAIN');
if (!projectId) missingKeys.push('VITE_FIREBASE_PROJECT_ID');
if (!appId) missingKeys.push('VITE_FIREBASE_APP_ID');
if (!firestoreDatabaseId) missingKeys.push('VITE_FIREBASE_DATABASE_ID');

export const firebaseConfigStatus: FirebaseConfigStatus = {
  isConfigured: missingKeys.length === 0,
  missingKeys,
};

let initializedApp: FirebaseApp | null = null;
let initializedAuth: Auth | null = null;
let initializedDb: Firestore | null = null;
let initializedGoogleProvider: GoogleAuthProvider | null = null;

if (firebaseConfigStatus.isConfigured) {
  const options: FirebaseOptions = {
    apiKey,
    authDomain,
    projectId,
    appId,
  };

  initializedApp = getApps().length > 0 ? getApp() : initializeApp(options);
  initializedAuth = getAuth(initializedApp);
  initializedDb = getFirestore(initializedApp, firestoreDatabaseId);
  initializedGoogleProvider = new GoogleAuthProvider();
  initializedGoogleProvider.setCustomParameters({
    prompt: 'select_account',
  });
}

export const firebaseApp: FirebaseApp | null = initializedApp;
export const auth: Auth | null = initializedAuth;
export const db: Firestore | null = initializedDb;
export const googleProvider: GoogleAuthProvider | null =
  initializedGoogleProvider;

export function getFirebaseServices(): FirebaseClientServices | null {
  if (
    !initializedApp ||
    !initializedAuth ||
    !initializedDb ||
    !initializedGoogleProvider
  ) {
    return null;
  }

  return {
    app: initializedApp,
    auth: initializedAuth,
    db: initializedDb,
    googleProvider: initializedGoogleProvider,
  };
}

export function subscribeToAuthState(
  callback: (user: User | null) => void,
): Unsubscribe {
  if (!initializedAuth) {
    callback(null);
    return () => {};
  }

  return onIdTokenChanged(initializedAuth, callback);
}

export async function signInWithGoogle(): Promise<User | null> {
  if (!initializedAuth || !initializedGoogleProvider) {
    return null;
  }

  const credential = await signInWithPopup(
    initializedAuth,
    initializedGoogleProvider,
  );
  return credential.user;
}

export async function signOutUser(): Promise<void> {
  if (!initializedAuth) {
    return;
  }

  await signOut(initializedAuth);
}

export async function reloadCurrentUser(): Promise<User | null> {
  const currentUser = initializedAuth?.currentUser ?? null;
  if (!currentUser) {
    return null;
  }

  await currentUser.reload();
  await currentUser.getIdToken(true);
  return initializedAuth?.currentUser ?? currentUser;
}

export function buildFirestoreErrorInfo(
  error: unknown,
  operationType: OperationType,
  path: string | null,
): FirestoreErrorInfo {
  const currentUser = initializedAuth?.currentUser ?? null;
  return {
    error: error instanceof Error ? error.message : String(error),
    operationType,
    path,
    authInfo: {
      userId: currentUser?.uid ?? null,
      email: currentUser?.email ?? null,
      emailVerified: currentUser?.emailVerified ?? null,
      isAnonymous: currentUser?.isAnonymous ?? null,
      tenantId: currentUser?.tenantId ?? null,
      providerInfo:
        currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) ?? [],
    },
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null,
): never {
  const errInfo = buildFirestoreErrorInfo(error, operationType, path);
  console.error('Firestore Error:', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export async function readCurrentUserAdminMarker(
  uid: string,
): Promise<AdminMarkerReadResult> {
  if (!initializedDb || !VALID_DOC_ID_PATTERN.test(uid)) {
    return {
      status: 'error',
      message: 'Firestore client or user identifier is not ready.',
    };
  }

  const adminDocRef = doc(initializedDb, 'admins', uid);

  try {
    const snapshot = await getDocFromServer(adminDocRef);
    if (snapshot.exists()) {
      return { status: 'admin' };
    }
    return { status: 'missing' };
  } catch (error) {
    const code =
      typeof error === 'object' && error !== null && 'code' in error
        ? String((error as { code?: unknown }).code)
        : '';
    const message = error instanceof Error ? error.message : String(error);
    const resolvedErrorCode =
      code || (message.includes('the client is offline') ? 'unavailable' : 'unknown');

    console.error(
      'Firestore Admin Read Error:',
      JSON.stringify({
        operationType: OperationType.GET,
        path: 'admins/{uid}',
        code: resolvedErrorCode,
      }),
    );

    if (
      code === 'permission-denied' ||
      message.includes('Missing or insufficient permissions') ||
      message.includes('PERMISSION_DENIED')
    ) {
      return {
        status: 'permission_denied',
        message:
          'Firestore denied access to /admins/{uid}. Ensure your email is verified and rules are published.',
      };
    }

    if (code === 'unavailable' || message.includes('the client is offline')) {
      return {
        status: 'error',
        message: 'Firestore is currently offline or unreachable.',
      };
    }

    return {
      status: 'error',
      message: 'Unable to verify admin marker document right now.',
    };
  }
}
