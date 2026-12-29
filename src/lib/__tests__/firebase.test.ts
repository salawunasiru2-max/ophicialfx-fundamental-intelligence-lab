import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getApps: vi.fn(() => []),
  getApp: vi.fn(() => ({ name: '[DEFAULT]' })),
  initializeApp: vi.fn(() => ({ name: '[DEFAULT]' })),
  getAuth: vi.fn(() => ({ currentUser: null })),
  onIdTokenChanged: vi.fn(() => () => {}),
  signInWithPopup: vi.fn(),
  signOut: vi.fn(),
  GoogleAuthProvider: vi.fn(function MockGoogleAuthProvider() {
    return {
      setCustomParameters: vi.fn(),
    };
  }),
  initializeFirestore: vi.fn(() => ({ kind: 'firestore-long-polling' })),
  getFirestore: vi.fn(() => ({ kind: 'firestore-fallback' })),
  doc: vi.fn((_db: unknown, collectionName: string, id: string) => ({
    path: `${collectionName}/${id}`,
  })),
  getDocFromServer: vi.fn(),
}));

vi.mock('firebase/app', () => ({
  getApp: mocks.getApp,
  getApps: mocks.getApps,
  initializeApp: mocks.initializeApp,
}));

vi.mock('firebase/auth', () => ({
  GoogleAuthProvider: mocks.GoogleAuthProvider,
  getAuth: mocks.getAuth,
  onIdTokenChanged: mocks.onIdTokenChanged,
  signInWithPopup: mocks.signInWithPopup,
  signOut: mocks.signOut,
}));

vi.mock('firebase/firestore', () => ({
  doc: mocks.doc,
  getDocFromServer: mocks.getDocFromServer,
  getFirestore: mocks.getFirestore,
  initializeFirestore: mocks.initializeFirestore,
}));

async function loadFirebaseModule() {
  vi.resetModules();
  vi.stubEnv('VITE_FIREBASE_API_KEY', 'test-api-key');
  vi.stubEnv('VITE_FIREBASE_AUTH_DOMAIN', 'test-project.firebaseapp.com');
  vi.stubEnv('VITE_FIREBASE_PROJECT_ID', 'test-project');
  vi.stubEnv('VITE_FIREBASE_APP_ID', '1:123:web:abc');
  vi.stubEnv('VITE_FIREBASE_DATABASE_ID', '(default)');
  return import('../firebase');
}

describe('firebase client initialization and admin marker resilience', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getApps.mockReturnValue([]);
    mocks.initializeFirestore.mockReturnValue({ kind: 'firestore-long-polling' });
    mocks.getFirestore.mockReturnValue({ kind: 'firestore-fallback' });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('initializes Firestore with auto-detected long polling and a bounded timeout', async () => {
    const mod = await loadFirebaseModule();

    expect(mod.firebaseConfigStatus.isConfigured).toBe(true);
    expect(mocks.initializeFirestore).toHaveBeenCalledTimes(1);
    expect(mocks.initializeFirestore).toHaveBeenCalledWith(
      { name: '[DEFAULT]' },
      {
        experimentalAutoDetectLongPolling: true,
        experimentalLongPollingOptions: {
          timeoutSeconds: 15,
        },
      },
      '(default)',
    );
    expect(mod.db).toEqual({ kind: 'firestore-long-polling' });
    expect(mocks.getFirestore).not.toHaveBeenCalled();
  });

  it('falls back to getFirestore if initializeFirestore throws because Firestore was already initialized', async () => {
    mocks.initializeFirestore.mockImplementationOnce(() => {
      throw new Error('Firestore has already been started');
    });

    const mod = await loadFirebaseModule();

    expect(mocks.initializeFirestore).toHaveBeenCalledTimes(1);
    expect(mocks.getFirestore).toHaveBeenCalledWith(
      { name: '[DEFAULT]' },
      '(default)',
    );
    expect(mod.db).toEqual({ kind: 'firestore-fallback' });
  });

  it('retries transient unavailable errors and succeeds without logging errors', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const unavailableErr = Object.assign(
      new Error('Failed to get document because the client is offline.'),
      { code: 'unavailable' },
    );

    mocks.getDocFromServer
      .mockRejectedValueOnce(unavailableErr)
      .mockResolvedValueOnce({ exists: () => true });

    const { readCurrentUserAdminMarker } = await loadFirebaseModule();
    const result = await readCurrentUserAdminMarker('admin_user_1', {
      retryDelaysMs: [0, 0],
    });

    expect(result).toEqual({ status: 'admin' });
    expect(mocks.getDocFromServer).toHaveBeenCalledTimes(2);
    expect(errorSpy).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('returns error with a warning after exhausting retries on persistent unavailable errors', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const unavailableErr = Object.assign(
      new Error('The operation could not be completed'),
      { code: 'unavailable' },
    );

    mocks.getDocFromServer.mockRejectedValue(unavailableErr);

    const { readCurrentUserAdminMarker } = await loadFirebaseModule();
    const result = await readCurrentUserAdminMarker('admin_user_1', {
      retryDelaysMs: [0, 0],
    });

    expect(result).toEqual({
      status: 'error',
      message:
        'Firestore is currently offline or unreachable. Check your connection and retry.',
    });
    expect(mocks.getDocFromServer).toHaveBeenCalledTimes(3);
    expect(errorSpy).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });

  it('fails fast without retrying on permission-denied and logs Firestore Admin Read Error', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const permissionErr = Object.assign(
      new Error('Missing or insufficient permissions.'),
      { code: 'permission-denied' },
    );

    mocks.getDocFromServer.mockRejectedValueOnce(permissionErr);

    const { readCurrentUserAdminMarker } = await loadFirebaseModule();
    const result = await readCurrentUserAdminMarker('admin_user_1', {
      retryDelaysMs: [0, 0],
    });

    expect(result).toEqual({
      status: 'permission_denied',
      message:
        'Firestore denied access to /admins/{uid}. Ensure your email is verified and rules are published.',
    });
    expect(mocks.getDocFromServer).toHaveBeenCalledTimes(1);
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy).toHaveBeenCalledWith(
      'Firestore Admin Read Error:',
      JSON.stringify({
        operationType: 'get',
        path: 'admins/{uid}',
        code: 'permission-denied',
      }),
    );
  });

  it('rejects invalid user IDs without querying Firestore', async () => {
    const { readCurrentUserAdminMarker } = await loadFirebaseModule();
    const result = await readCurrentUserAdminMarker('bad/uid');

    expect(result).toEqual({
      status: 'error',
      message: 'Firestore client or user identifier is not ready.',
    });
    expect(mocks.getDocFromServer).not.toHaveBeenCalled();
  });
});
