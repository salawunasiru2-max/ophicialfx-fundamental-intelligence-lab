import { beforeEach, describe, expect, it, vi } from 'vitest';

const hoistedMocks = vi.hoisted(() => {
  const SERVER_TIMESTAMP_SENTINEL = { __mockServerTimestamp: true } as const;

  class MockTimestamp {
    readonly seconds: number;
    readonly nanoseconds: number;

    private constructor(ms: number) {
      this.seconds = Math.floor(ms / 1000);
      this.nanoseconds = (ms % 1000) * 1_000_000;
    }

    static fromMillis(ms: number): MockTimestamp {
      return new MockTimestamp(ms);
    }

    toMillis(): number {
      return this.seconds * 1000 + Math.floor(this.nanoseconds / 1_000_000);
    }
  }

  const docs = new Map<string, Record<string, unknown>>();
  const state = {
    configured: true,
    currentUser: {
      uid: 'trader-uid-1',
      email: 'trader@example.com',
      emailVerified: true,
      getIdTokenResult: async () => ({
        claims: { email_verified: true },
      }),
    } as {
      uid: string;
      email: string | null;
      emailVerified: boolean;
      getIdTokenResult: () => Promise<{ claims: Record<string, unknown> }>;
    } | null,
    serverNowMs: Date.UTC(2026, 10, 6, 13, 0, 0),
    nextSetError: null as Error | null,
    nextUpdateError: null as Error | null,
    nextDeleteError: null as Error | null,
    nextGetDocsError: null as Error | null,
    nextReadbackOverride: null as
      | ((path: string) => Record<string, unknown> | null | undefined)
      | null,
    nextGetDocsOverride: null as
      | ((
          q: MockQueryRef,
        ) => Array<{ id: string; data: () => Record<string, unknown> }> | undefined)
      | null,
    simulateMissingForecastPermissionDenied: true,
    callLog: [] as string[],
  };

  return { SERVER_TIMESTAMP_SENTINEL, MockTimestamp, docs, state };
});

const { SERVER_TIMESTAMP_SENTINEL, MockTimestamp, docs, state } = hoistedMocks;

interface MockDocRef {
  path: string;
  id: string;
}

interface MockQueryRef {
  collectionPath: string;
  filters: Array<{ field: string; value: unknown }>;
}

function resolveSentinels(obj: Record<string, unknown>): Record<string, unknown> {
  const resolved: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(obj)) {
    if (val && typeof val === 'object' && '__mockServerTimestamp' in val) {
      resolved[key] = MockTimestamp.fromMillis(state.serverNowMs);
    } else {
      resolved[key] = val;
    }
  }
  return resolved;
}

const mockSetDoc = vi.fn(async (ref: MockDocRef, data: Record<string, unknown>) => {
  state.callLog.push(`setDoc:${ref.path}`);
  if (state.nextSetError) {
    const err = state.nextSetError;
    state.nextSetError = null;
    throw err;
  }
  if (ref.path.startsWith('pre_release_forecasts/') && docs.has(ref.path)) {
    const ruleErr = new Error('Missing or insufficient permissions.');
    (ruleErr as Error & { code: string }).code = 'permission-denied';
    throw ruleErr;
  }
  docs.set(ref.path, resolveSentinels(data));
});

const mockUpdateDoc = vi.fn(
  async (ref: MockDocRef, patch: Record<string, unknown>) => {
    state.callLog.push(`updateDoc:${ref.path}`);
    if (state.nextUpdateError) {
      const err = state.nextUpdateError;
      state.nextUpdateError = null;
      throw err;
    }
    const existing = docs.get(ref.path);
    if (!existing) {
      const err = new Error('No document to update');
      (err as Error & { code: string }).code = 'not-found';
      throw err;
    }
    docs.set(ref.path, {
      ...existing,
      ...resolveSentinels(patch),
    });
  },
);

const mockDeleteDoc = vi.fn(async (ref: MockDocRef) => {
  state.callLog.push(`deleteDoc:${ref.path}`);
  if (state.nextDeleteError) {
    const err = state.nextDeleteError;
    state.nextDeleteError = null;
    throw err;
  }
  docs.delete(ref.path);
});

const mockGetDocFromServer = vi.fn(async (ref: MockDocRef) => {
  state.callLog.push(`getDocFromServer:${ref.path}`);
  if (state.nextReadbackOverride) {
    const override = state.nextReadbackOverride(ref.path);
    if (override !== undefined) {
      return {
        id: ref.id,
        exists: () => override !== null,
        data: () => (override ? { ...override } : undefined),
      };
    }
  }
  const found = docs.get(ref.path);
  if (
    state.simulateMissingForecastPermissionDenied &&
    ref.path.startsWith('pre_release_forecasts/') &&
    (!found || found.ownerUid !== state.currentUser?.uid)
  ) {
    const ruleErr = new Error('Missing or insufficient permissions.');
    (ruleErr as Error & { code: string }).code = 'permission-denied';
    throw ruleErr;
  }
  return {
    id: ref.id,
    exists: () => found !== undefined,
    data: () => (found ? { ...found } : undefined),
  };
});

const mockGetDocsFromServer = vi.fn(async (q: MockQueryRef) => {
  state.callLog.push(`getDocsFromServer:${q.collectionPath}`);
  if (state.nextGetDocsError) {
    const err = state.nextGetDocsError;
    state.nextGetDocsError = null;
    throw err;
  }
  if (state.nextGetDocsOverride) {
    const override = state.nextGetDocsOverride(q);
    if (override !== undefined) {
      return { docs: override };
    }
  }
  const prefix = `${q.collectionPath}/`;
  const matched: Array<{ id: string; data: () => Record<string, unknown> }> = [];
  for (const [path, data] of docs.entries()) {
    if (!path.startsWith(prefix)) continue;
    const remainder = path.slice(prefix.length);
    if (remainder.includes('/')) continue;
    const passesFilters = q.filters.every((f) => data[f.field] === f.value);
    if (passesFilters) {
      matched.push({
        id: remainder,
        data: () => ({ ...data }),
      });
    }
  }
  return { docs: matched };
});

vi.mock('firebase/firestore', () => ({
  Timestamp: hoistedMocks.MockTimestamp,
  serverTimestamp: () => hoistedMocks.SERVER_TIMESTAMP_SENTINEL,
  doc: (_db: unknown, ...segments: string[]): MockDocRef => ({
    path: segments.join('/'),
    id: segments[segments.length - 1],
  }),
  collection: (_db: unknown, collectionPath: string): MockQueryRef => ({
    collectionPath,
    filters: [],
  }),
  where: (field: string, _op: string, value: unknown) => ({ field, value }),
  query: (
    base: MockQueryRef,
    ...constraints: Array<{ field: string; value: unknown }>
  ): MockQueryRef => ({
    collectionPath: base.collectionPath,
    filters: [...base.filters, ...constraints],
  }),
  getDocFromServer: (ref: MockDocRef) => mockGetDocFromServer(ref),
  getDocsFromServer: (q: MockQueryRef) => mockGetDocsFromServer(q),
  setDoc: (ref: MockDocRef, data: Record<string, unknown>) =>
    mockSetDoc(ref, data),
  updateDoc: (ref: MockDocRef, patch: Record<string, unknown>) =>
    mockUpdateDoc(ref, patch),
  deleteDoc: (ref: MockDocRef) => mockDeleteDoc(ref),
}));

vi.mock('../../lib/firebase', () => ({
  firebaseConfigStatus: {
    get isConfigured() {
      return hoistedMocks.state.configured;
    },
    get missingKeys() {
      return hoistedMocks.state.configured ? [] : ['VITE_FIREBASE_API_KEY'];
    },
  },
  getFirebaseServices: () =>
    hoistedMocks.state.configured
      ? {
          app: { name: 'mock-app' },
          auth: {
            get currentUser() {
              return hoistedMocks.state.currentUser;
            },
          },
          db: { type: 'mock-firestore' },
        }
      : null,
  subscribeToAuthState: () => () => {},
}));

import {
  createForecastDraft,
  createLockedForecast,
  deleteForecastDraft,
  fetchMyForecastById,
  fetchMyForecasts,
  linkForecastToScheduledRelease,
  lockPreReleaseForecast,
  updateForecastDraft,
} from '../forecastLifecycleService';

const SCHEDULED_UTC_MS = Date.UTC(2026, 10, 6, 13, 30, 0);

function seedCanonicalIndicator(indicatorId: string): void {
  docs.set(`indicators/${indicatorId}`, {
    id: indicatorId,
    code: indicatorId.toUpperCase(),
  });
}

function seedScheduledRelease(
  releaseId = 'usd-nfp__2026-10',
  overrides: Partial<Record<string, unknown>> = {},
): void {
  docs.set(`economic_releases/${releaseId}`, {
    id: releaseId,
    indicatorId: 'usd-nfp',
    indicatorCode: 'NFP',
    referencePeriod: '2026-10',
    scheduledReleaseUtc: MockTimestamp.fromMillis(SCHEDULED_UTC_MS),
    sourcePublishedUtc: null,
    collectedUtc: null,
    actualValue: null,
    revisedFromValue: null,
    revisionNumber: 0,
    latestRevisionId: null,
    unitLabel: 'Thousands of Jobs (MoM)',
    releaseStatus: 'scheduled',
    sourceUrl: null,
    createdAt: MockTimestamp.fromMillis(Date.UTC(2026, 10, 1, 12, 0, 0)),
    updatedAt: MockTimestamp.fromMillis(Date.UTC(2026, 10, 1, 12, 0, 0)),
    ...overrides,
  });
}

describe('forecastLifecycleService (Stage D1)', () => {
  beforeEach(() => {
    docs.clear();
    state.callLog.length = 0;
    state.configured = true;
    state.serverNowMs = Date.UTC(2026, 10, 6, 13, 0, 0); // 30m before scheduled release
    state.nextSetError = null;
    state.nextUpdateError = null;
    state.nextDeleteError = null;
    state.nextGetDocsError = null;
    state.nextReadbackOverride = null;
    state.nextGetDocsOverride = null;
    state.simulateMissingForecastPermissionDenied = true;
    state.currentUser = {
      uid: 'trader-uid-1',
      email: 'trader@example.com',
      emailVerified: true,
      getIdTokenResult: async () => ({
        claims: { email_verified: true },
      }),
    };
    seedCanonicalIndicator('usd-nfp');
    seedCanonicalIndicator('usd-cpi-core');
    seedScheduledRelease('usd-nfp__2026-10');
    seedScheduledRelease('usd-cpi-core__2026-10', {
      indicatorId: 'usd-cpi-core',
      indicatorCode: 'CPI-CORE',
    });
    vi.clearAllMocks();
  });

  it('creates a draft forecast with server readback verification and preserves numeric zero', async () => {
    const res = await createForecastDraft({
      indicatorId: 'usd-cpi-core',
      referencePeriod: '2026-10',
      forecastValue: 0,
      forecastRangeLow: -0.1,
      forecastRangeHigh: 0.1,
      economicBias: 'inline',
      usdDirectionPrediction: 'neutral',
      usdPairScope: 'dxy',
      confidenceNote: 'Flat headline print.',
    });

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.committed).toBe(true);
      expect(res.verifiedByServerRead).toBe(true);
      expect(res.forecastId).toBe('trader-uid-1__usd-cpi-core__2026-10');
      expect(res.document.lockState).toBe('draft');
      expect(res.document.lockedAt).toBeNull();
      expect(res.document.forecastValue).toBe(0);
      expect(res.document.usdPairScope).toBe('DXY');
    }
    expect(mockSetDoc).toHaveBeenCalledTimes(1);
    const expectedPath =
      'pre_release_forecasts/trader-uid-1__usd-cpi-core__2026-10';
    expect(state.callLog).toEqual([
      'getDocsFromServer:pre_release_forecasts',
      'getDocFromServer:indicators/usd-cpi-core',
      `setDoc:${expectedPath}`,
      `getDocFromServer:${expectedPath}`,
    ]);
  });

  it('rejects duplicate forecast creation without overwriting existing draft', async () => {
    await createForecastDraft({
      indicatorId: 'usd-nfp',
      referencePeriod: '2026-10',
      forecastValue: 185,
      economicBias: 'above_consensus',
      usdDirectionPrediction: 'bullish',
      usdPairScope: 'DXY',
    });

    const dup = await createForecastDraft({
      indicatorId: 'usd-nfp',
      referencePeriod: '2026-10',
      forecastValue: 210,
      economicBias: 'above_consensus',
      usdDirectionPrediction: 'bullish',
      usdPairScope: 'DXY',
    });

    expect(dup.ok).toBe(false);
    if (!dup.ok) {
      expect(dup.committed).toBe(false);
      expect(dup.reason).toBe('duplicate_forecast');
    }
    expect(mockSetDoc).toHaveBeenCalledTimes(1);
  });

  it('rejects unauthenticated, unverified-email, and cross-user ownerUid requests before issuing Firestore writes', async () => {
    state.currentUser = null;
    const unauth = await createForecastDraft({
      indicatorId: 'usd-nfp',
      referencePeriod: '2026-10',
      forecastValue: 180,
      economicBias: 'inline',
      usdDirectionPrediction: 'neutral',
      usdPairScope: 'DXY',
    });
    expect(unauth.ok).toBe(false);
    if (!unauth.ok) expect(unauth.reason).toBe('unauthenticated');

    state.currentUser = {
      uid: 'trader-uid-1',
      email: 'trader@example.com',
      emailVerified: false,
      getIdTokenResult: async () => ({ claims: { email_verified: false } }),
    };
    const unverified = await createForecastDraft({
      indicatorId: 'usd-nfp',
      referencePeriod: '2026-10',
      forecastValue: 180,
      economicBias: 'inline',
      usdDirectionPrediction: 'neutral',
      usdPairScope: 'DXY',
    });
    expect(unverified.ok).toBe(false);
    if (!unverified.ok) expect(unverified.reason).toBe('unverified_email');

    state.currentUser = {
      uid: 'trader-uid-1',
      email: 'trader@example.com',
      emailVerified: true,
      getIdTokenResult: async () => ({ claims: { email_verified: true } }),
    };
    const spoofOwner = await createForecastDraft({
      ownerUid: 'other-user-uid',
      indicatorId: 'usd-nfp',
      referencePeriod: '2026-10',
      forecastValue: 180,
      economicBias: 'inline',
      usdDirectionPrediction: 'neutral',
      usdPairScope: 'DXY',
    });
    expect(spoofOwner.ok).toBe(false);
    if (!spoofOwner.ok) expect(spoofOwner.reason).toBe('ownership_mismatch');
    expect(mockSetDoc).not.toHaveBeenCalled();
  });

  it('queries only authenticated owner forecasts and isolates cross-user documents', async () => {
    await createForecastDraft({
      indicatorId: 'usd-nfp',
      referencePeriod: '2026-10',
      forecastValue: 0,
      economicBias: 'inline',
      usdDirectionPrediction: 'neutral',
      usdPairScope: 'DXY',
    });

    docs.set('pre_release_forecasts/other-user__usd-nfp__2026-10', {
      id: 'other-user__usd-nfp__2026-10',
      ownerUid: 'other-user',
      indicatorId: 'usd-nfp',
      releaseId: 'usd-nfp__2026-10',
      referencePeriod: '2026-10',
      forecastValue: 225,
      forecastRangeLow: null,
      forecastRangeHigh: null,
      economicBias: 'above_consensus',
      usdDirectionPrediction: 'bullish',
      usdPairScope: 'DXY',
      confidenceNote: null,
      lockState: 'locked',
      createdAt: MockTimestamp.fromMillis(state.serverNowMs),
      updatedAt: MockTimestamp.fromMillis(state.serverNowMs),
      lockedAt: MockTimestamp.fromMillis(state.serverNowMs),
    });

    const listRes = await fetchMyForecasts({ indicatorId: 'usd-nfp' });
    expect(listRes.status).toBe('ready');
    if (listRes.status === 'ready') {
      expect(listRes.data).toHaveLength(1);
      expect(listRes.data[0].ownerUid).toBe('trader-uid-1');
      expect(listRes.data[0].forecastValue).toBe(0);
    }

    // fetchMyForecastById remains an untouched secondary getDocFromServer read path
    state.simulateMissingForecastPermissionDenied = false;
    const crossSingle = await fetchMyForecastById('other-user__usd-nfp__2026-10');
    expect(crossSingle.status).toBe('ownership_mismatch');
    expect(crossSingle.data).toBeNull();
  });

  it('supports draft edit, optimistic conflict detection, and one-time release linking', async () => {
    const created = await createForecastDraft({
      indicatorId: 'usd-nfp',
      referencePeriod: '2026-10',
      forecastValue: 175,
      economicBias: 'below_consensus',
      usdDirectionPrediction: 'bearish',
      usdPairScope: 'DXY',
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const forecastId = created.forecastId;
    const staleConflict = await updateForecastDraft({
      forecastId,
      patch: { forecastValue: 180 },
      expectedUpdatedAtMs: state.serverNowMs - 5000,
    });
    expect(staleConflict.ok).toBe(false);
    if (!staleConflict.ok) expect(staleConflict.reason).toBe('conflict');

    state.serverNowMs += 5_000;
    const updated = await updateForecastDraft({
      forecastId,
      patch: { forecastValue: 0, usdPairScope: 'eurusd' },
      expectedUpdatedAtMs: created.document.updatedAt.toMillis(),
    });
    expect(updated.ok).toBe(true);
    if (updated.ok) {
      expect(updated.document.forecastValue).toBe(0);
      expect(updated.document.usdPairScope).toBe('EURUSD');
    }

    const linked = await linkForecastToScheduledRelease({
      forecastId,
      releaseId: 'usd-nfp__2026-10',
      referenceNowUtcMs: state.serverNowMs,
    });
    expect(linked.ok).toBe(true);
    if (linked.ok) {
      expect(linked.document.releaseId).toBe('usd-nfp__2026-10');
    }

    // Re-linking once releaseId is non-null must be refused
    const relink = await linkForecastToScheduledRelease({
      forecastId,
      releaseId: 'usd-nfp__2026-10',
      referenceNowUtcMs: state.serverNowMs,
    });
    expect(relink.ok).toBe(false);
    if (!relink.ok) expect(relink.reason).toBe('immutable_release_link');
  });

  it('locks a draft pre-release forecast and blocks post-lock edits and deletes', async () => {
    const created = await createForecastDraft({
      indicatorId: 'usd-nfp',
      referencePeriod: '2026-10',
      releaseId: 'usd-nfp__2026-10',
      forecastValue: 190,
      economicBias: 'above_consensus',
      usdDirectionPrediction: 'bullish',
      usdPairScope: 'DXY',
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    state.serverNowMs = SCHEDULED_UTC_MS - 60_000; // 1 min before release
    const locked = await lockPreReleaseForecast({
      forecastId: created.forecastId,
      expectedReleaseId: 'usd-nfp__2026-10',
      referenceNowUtcMs: state.serverNowMs,
    });
    expect(locked.ok).toBe(true);
    if (locked.ok) {
      expect(locked.document.lockState).toBe('locked');
      expect(locked.document.lockedAt).not.toBeNull();
    }

    const postLockEdit = await updateForecastDraft({
      forecastId: created.forecastId,
      patch: { forecastValue: 220 },
    });
    expect(postLockEdit.ok).toBe(false);
    if (!postLockEdit.ok) expect(postLockEdit.reason).toBe('already_locked');

    const postLockDelete = await deleteForecastDraft({
      forecastId: created.forecastId,
    });
    expect(postLockDelete.ok).toBe(false);
    if (!postLockDelete.ok) expect(postLockDelete.reason).toBe('already_locked');
    expect(mockDeleteDoc).not.toHaveBeenCalled();
  });

  it('supports direct locked forecast creation and rejects locking at/after scheduledReleaseUtc or on released indicators', async () => {
    const direct = await createLockedForecast({
      indicatorId: 'usd-nfp',
      referencePeriod: '2026-10',
      releaseId: 'usd-nfp__2026-10',
      forecastValue: 195,
      economicBias: 'above_consensus',
      usdDirectionPrediction: 'bullish',
      usdPairScope: 'DXY',
      referenceNowUtcMs: SCHEDULED_UTC_MS - 120_000,
    });
    expect(direct.ok).toBe(true);
    if (direct.ok) {
      expect(direct.document.lockState).toBe('locked');
    }

    seedScheduledRelease('usd-cpi-core__2026-10', {
      indicatorId: 'usd-cpi-core',
      indicatorCode: 'CPI-CORE',
      releaseStatus: 'released',
      actualValue: 0.3,
    });

    const lateLock = await createLockedForecast({
      indicatorId: 'usd-cpi-core',
      referencePeriod: '2026-10',
      releaseId: 'usd-cpi-core__2026-10',
      forecastValue: 0.3,
      economicBias: 'inline',
      usdDirectionPrediction: 'neutral',
      usdPairScope: 'DXY',
      referenceNowUtcMs: SCHEDULED_UTC_MS - 120_000,
    });
    expect(lateLock.ok).toBe(false);
    if (!lateLock.ok) expect(lateLock.reason).toBe('lock_window_closed');
  });

  it('deletes an unlocked draft and confirms removal with server readback', async () => {
    const created = await createForecastDraft({
      indicatorId: 'usd-nfp',
      referencePeriod: '2026-10',
      forecastValue: 170,
      economicBias: 'below_consensus',
      usdDirectionPrediction: 'bearish',
      usdPairScope: 'DXY',
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const deleted = await deleteForecastDraft({ forecastId: created.forecastId });
    expect(deleted.ok).toBe(true);
    if (deleted.ok) {
      expect(deleted.verifiedByServerRead).toBe(true);
    }

    // fetchMyForecastById remains an untouched secondary getDocFromServer read path
    state.simulateMissingForecastPermissionDenied = false;
    const fetchAfter = await fetchMyForecastById(created.forecastId);
    expect(fetchAfter.status).toBe('not_found');
  });

  it('surfaces permission-denied and unavailable errors without retrying and detects readback verification mismatch', async () => {
    state.nextSetError = Object.assign(new Error('PERMISSION_DENIED'), {
      code: 'permission-denied',
    });
    const denied = await createForecastDraft({
      indicatorId: 'usd-nfp',
      referencePeriod: '2026-10',
      forecastValue: 185,
      economicBias: 'above_consensus',
      usdDirectionPrediction: 'bullish',
      usdPairScope: 'DXY',
    });
    expect(denied.ok).toBe(false);
    if (!denied.ok) {
      expect(denied.committed).toBe(false);
      expect(denied.reason).toBe('permission_denied');
    }
    expect(mockSetDoc).toHaveBeenCalledTimes(1);

    state.nextReadbackOverride = (path) => {
      if (path.startsWith('pre_release_forecasts/')) {
        const stored = docs.get(path);
        if (stored) {
          return { ...stored, lockState: 'locked', lockedAt: null };
        }
      }
      return undefined;
    };
    const badReadback = await createForecastDraft({
      indicatorId: 'usd-nfp',
      referencePeriod: '2026-10',
      forecastValue: 185,
      economicBias: 'above_consensus',
      usdDirectionPrediction: 'bullish',
      usdPairScope: 'DXY',
    });
    expect(badReadback.ok).toBe(false);
    if (!badReadback.ok) {
      expect(badReadback.committed).toBe('unverified');
      expect(badReadback.reason).toBe('verification_failed');
    }

    state.nextGetDocsError = Object.assign(new Error('the client is offline'), {
      code: 'unavailable',
    });
    const offlineRead = await fetchMyForecasts();
    expect(offlineRead.status).toBe('firestore_unavailable');
    expect(state.callLog).toContain('getDocsFromServer:pre_release_forecasts');

    state.nextGetDocsError = new Error('TypeError: fetch failed due to network interruption');
    const networkRead = await fetchMyForecasts();
    expect(networkRead.status).toBe('firestore_unavailable');
    if (networkRead.status === 'firestore_unavailable') {
      expect(networkRead.message).toMatch(/offline|unreachable/i);
    }
  });

  it('rejects cross-user ownership mismatches on update, link, lock, and delete without issuing writes', async () => {
    docs.set('pre_release_forecasts/other-user__usd-nfp__2026-10', {
      id: 'other-user__usd-nfp__2026-10',
      ownerUid: 'other-user',
      indicatorId: 'usd-nfp',
      releaseId: null,
      referencePeriod: '2026-10',
      forecastValue: 185,
      forecastRangeLow: null,
      forecastRangeHigh: null,
      economicBias: 'above_consensus',
      usdDirectionPrediction: 'bullish',
      usdPairScope: 'DXY',
      confidenceNote: null,
      lockState: 'draft',
      createdAt: MockTimestamp.fromMillis(state.serverNowMs),
      updatedAt: MockTimestamp.fromMillis(state.serverNowMs),
      lockedAt: null,
    });

    const otherId = 'other-user__usd-nfp__2026-10';
    state.callLog.length = 0;
    vi.clearAllMocks();
    const upd = await updateForecastDraft({
      forecastId: otherId,
      patch: { forecastValue: 200 },
    });
    const lnk = await linkForecastToScheduledRelease({
      forecastId: otherId,
      releaseId: 'usd-nfp__2026-10',
      referenceNowUtcMs: state.serverNowMs,
    });
    const lck = await lockPreReleaseForecast({
      forecastId: otherId,
      referenceNowUtcMs: state.serverNowMs,
    });
    const del = await deleteForecastDraft({ forecastId: otherId });

    // All four mutation paths query strictly by ownerUid equality, so foreign docs are excluded cleanly
    for (const res of [upd, lnk, lck, del]) {
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.committed).toBe(false);
        expect(res.reason).toBe('not_found');
      }
    }
    expect(
      state.callLog.some((entry) =>
        entry.startsWith('getDocFromServer:pre_release_forecasts/'),
      ),
    ).toBe(false);
    expect(mockUpdateDoc).not.toHaveBeenCalled();
    expect(mockDeleteDoc).not.toHaveBeenCalled();
  });

  it('rejects immutable field mutations via updateForecastDraft and rejects missing indicators, missing releases, and unlinked locking', async () => {
    const created = await createForecastDraft({
      indicatorId: 'usd-nfp',
      referencePeriod: '2026-10',
      forecastValue: 185,
      economicBias: 'above_consensus',
      usdDirectionPrediction: 'bullish',
      usdPairScope: 'DXY',
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const badIndPatch = await updateForecastDraft({
      forecastId: created.forecastId,
      patch: { indicatorId: 'usd-cpi-core' },
    });
    const badPeriodPatch = await updateForecastDraft({
      forecastId: created.forecastId,
      patch: { referencePeriod: '2026-11' },
    });
    const badRelPatch = await updateForecastDraft({
      forecastId: created.forecastId,
      patch: { releaseId: 'usd-nfp__2026-10' },
    });
    const badLockPatch = await updateForecastDraft({
      forecastId: created.forecastId,
      patch: { lockState: 'locked' },
    });

    expect(badIndPatch.ok).toBe(false);
    expect(badPeriodPatch.ok).toBe(false);
    expect(badRelPatch.ok).toBe(false);
    expect(badLockPatch.ok).toBe(false);
    if (!badRelPatch.ok) expect(badRelPatch.reason).toBe('immutable_release_link');
    if (!badLockPatch.ok) expect(badLockPatch.reason).toBe('validation_error');

    // Locking an unlinked draft (releaseId === null) must fail
    const unlinkedLock = await lockPreReleaseForecast({
      forecastId: created.forecastId,
      referenceNowUtcMs: state.serverNowMs,
    });
    expect(unlinkedLock.ok).toBe(false);
    if (!unlinkedLock.ok) {
      expect(unlinkedLock.reason).toBe('validation_error');
      expect(unlinkedLock.errorCode).toBe('INVALID_RELEASE_ID');
    }

    // Missing /economic_releases/{id} during link & lock
    const missingReleaseLink = await linkForecastToScheduledRelease({
      forecastId: created.forecastId,
      releaseId: 'usd-nfp__2099-12',
      referenceNowUtcMs: state.serverNowMs,
    });
    expect(missingReleaseLink.ok).toBe(false);
    if (!missingReleaseLink.ok) {
      expect(missingReleaseLink.reason).toBe('release_not_found');
    }

    // Missing /indicators/{id} on server during createDraft and createLocked
    docs.delete('indicators/usd-nfp');
    const missingIndDraft = await createForecastDraft({
      indicatorId: 'usd-nfp',
      referencePeriod: '2026-11',
      forecastValue: 190,
      economicBias: 'inline',
      usdDirectionPrediction: 'neutral',
      usdPairScope: 'DXY',
    });
    expect(missingIndDraft.ok).toBe(false);
    if (!missingIndDraft.ok) expect(missingIndDraft.reason).toBe('validation_error');

    const missingIndLocked = await createLockedForecast({
      indicatorId: 'usd-nfp',
      referencePeriod: '2026-11',
      releaseId: 'usd-nfp__2026-10',
      forecastValue: 190,
      economicBias: 'inline',
      usdDirectionPrediction: 'neutral',
      usdPairScope: 'DXY',
      referenceNowUtcMs: state.serverNowMs,
    });
    expect(missingIndLocked.ok).toBe(false);
    if (!missingIndLocked.ok) expect(missingIndLocked.reason).toBe('validation_error');
  });

  it('rejects locking and linking at the exact scheduledReleaseUtc boundary and handles auth state changes cleanly', async () => {
    const created = await createForecastDraft({
      indicatorId: 'usd-nfp',
      referencePeriod: '2026-10',
      forecastValue: 185,
      economicBias: 'above_consensus',
      usdDirectionPrediction: 'bullish',
      usdPairScope: 'DXY',
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    // Exact boundary (referenceNowUtcMs === SCHEDULED_UTC_MS) must reject link and locked create
    const boundaryLink = await linkForecastToScheduledRelease({
      forecastId: created.forecastId,
      releaseId: 'usd-nfp__2026-10',
      referenceNowUtcMs: SCHEDULED_UTC_MS,
    });
    expect(boundaryLink.ok).toBe(false);
    if (!boundaryLink.ok) expect(boundaryLink.reason).toBe('lock_window_closed');

    // Link cleanly before window closes, then test exact boundary on lockPreReleaseForecast
    const linked = await linkForecastToScheduledRelease({
      forecastId: created.forecastId,
      releaseId: 'usd-nfp__2026-10',
      referenceNowUtcMs: SCHEDULED_UTC_MS - 1_000,
    });
    expect(linked.ok).toBe(true);

    const boundaryLock = await lockPreReleaseForecast({
      forecastId: created.forecastId,
      referenceNowUtcMs: SCHEDULED_UTC_MS,
    });
    expect(boundaryLock.ok).toBe(false);
    if (!boundaryLock.ok) expect(boundaryLock.reason).toBe('lock_window_closed');

    // Unconfigured Firebase check
    state.configured = false;
    const unconfigured = await fetchMyForecasts();
    expect(unconfigured.status).toBe('unconfigured');
    state.configured = true;

    // Mid-flight account switch during async token verification
    state.currentUser = {
      uid: 'trader-uid-1',
      email: 'trader@example.com',
      emailVerified: true,
      getIdTokenResult: async () => {
        state.currentUser = {
          uid: 'trader-uid-2',
          email: 'other@example.com',
          emailVerified: true,
          getIdTokenResult: async () => ({ claims: { email_verified: true } }),
        };
        return { claims: { email_verified: true } };
      },
    };
    const switched = await lockPreReleaseForecast({
      forecastId: created.forecastId,
      referenceNowUtcMs: SCHEDULED_UTC_MS - 1_000,
    });
    expect(switched.ok).toBe(false);
    if (!switched.ok) expect(switched.reason).toBe('ownership_mismatch');

    // Mid-flight signout during async token verification
    state.currentUser = {
      uid: 'trader-uid-1',
      email: 'trader@example.com',
      emailVerified: true,
      getIdTokenResult: async () => {
        state.currentUser = null;
        return { claims: { email_verified: true } };
      },
    };
    const signedOut = await deleteForecastDraft({ forecastId: created.forecastId });
    expect(signedOut.ok).toBe(false);
    if (!signedOut.ok) expect(signedOut.reason).toBe('unauthenticated');
  });

  it('detects server readback mismatches on update, lock, and delete operations', async () => {
    const created = await createForecastDraft({
      indicatorId: 'usd-nfp',
      referencePeriod: '2026-10',
      releaseId: 'usd-nfp__2026-10',
      forecastValue: 185,
      economicBias: 'above_consensus',
      usdDirectionPrediction: 'bullish',
      usdPairScope: 'DXY',
      confidenceNote: 'Initial thesis.',
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    // 1. Update readback mismatch when confidenceNote did not persist as expected
    state.nextReadbackOverride = (path) => {
      if (path === `pre_release_forecasts/${created.forecastId}`) {
        const stored = docs.get(path);
        return stored ? { ...stored, confidenceNote: 'Corrupted note' } : undefined;
      }
      return undefined;
    };
    const badUpdateReadback = await updateForecastDraft({
      forecastId: created.forecastId,
      patch: { confidenceNote: 'Updated thesis.' },
    });
    expect(badUpdateReadback.ok).toBe(false);
    if (!badUpdateReadback.ok) {
      expect(badUpdateReadback.committed).toBe('unverified');
      expect(badUpdateReadback.reason).toBe('verification_failed');
    }
    state.nextReadbackOverride = null;

    // Reset back to draft for lock test
    const storedDraft = docs.get(`pre_release_forecasts/${created.forecastId}`);
    if (storedDraft) {
      docs.set(`pre_release_forecasts/${created.forecastId}`, {
        ...storedDraft,
        lockState: 'draft',
        lockedAt: null,
      });
    }

    // 2. Lock readback mismatch when server readback returns late lockedAt (>= scheduledReleaseUtc)
    state.nextReadbackOverride = (path) => {
      if (path === `pre_release_forecasts/${created.forecastId}`) {
        const stored = docs.get(path);
        return stored
          ? {
              ...stored,
              lockedAt: MockTimestamp.fromMillis(SCHEDULED_UTC_MS + 1_000),
            }
          : undefined;
      }
      return undefined;
    };
    const badLockReadback = await lockPreReleaseForecast({
      forecastId: created.forecastId,
      referenceNowUtcMs: SCHEDULED_UTC_MS - 60_000,
    });
    expect(badLockReadback.ok).toBe(false);
    if (!badLockReadback.ok) {
      expect(badLockReadback.committed).toBe('unverified');
      expect(badLockReadback.reason).toBe('verification_failed');
    }
    state.nextReadbackOverride = null;

    // Reset back to draft for delete test
    if (storedDraft) {
      docs.set(`pre_release_forecasts/${created.forecastId}`, {
        ...storedDraft,
        lockState: 'draft',
        lockedAt: null,
      });
    }

    // 3. Delete readback mismatch when post-delete owner query still sees the doc on server
    let deleteQueries = 0;
    state.nextGetDocsOverride = (q) => {
      if (q.collectionPath === 'pre_release_forecasts') {
        deleteQueries += 1;
        if (deleteQueries >= 2 && storedDraft) {
          return [{ id: created.forecastId, data: () => ({ ...storedDraft }) }];
        }
      }
      return undefined;
    };
    const badDeleteReadback = await deleteForecastDraft({
      forecastId: created.forecastId,
    });
    state.nextGetDocsOverride = null;
    expect(badDeleteReadback.ok).toBe(false);
    if (!badDeleteReadback.ok) {
      expect(badDeleteReadback.committed).toBe('unverified');
      expect(badDeleteReadback.reason).toBe('verification_failed');
    }
  });

  it('creates locked forecasts without pre-write getDocFromServer and detects duplicates via ownerUid query without retrying', async () => {
    state.callLog.length = 0;
    const lockedCreate = await createLockedForecast({
      indicatorId: 'usd-nfp',
      referencePeriod: '2026-10',
      releaseId: 'usd-nfp__2026-10',
      forecastValue: 205,
      economicBias: 'above_consensus',
      usdDirectionPrediction: 'bullish',
      usdPairScope: 'DXY',
      referenceNowUtcMs: SCHEDULED_UTC_MS - 120_000,
    });

    expect(lockedCreate.ok).toBe(true);
    if (!lockedCreate.ok) return;

    const docPath = 'pre_release_forecasts/trader-uid-1__usd-nfp__2026-10';
    expect(state.callLog).toEqual([
      'getDocsFromServer:pre_release_forecasts',
      'getDocFromServer:indicators/usd-nfp',
      'getDocFromServer:economic_releases/usd-nfp__2026-10',
      `setDoc:${docPath}`,
      `getDocFromServer:${docPath}`,
    ]);

    const snapshotBeforeDup = { ...docs.get(docPath) };
    state.callLog.length = 0;
    const dupLocked = await createLockedForecast({
      indicatorId: 'usd-nfp',
      referencePeriod: '2026-10',
      releaseId: 'usd-nfp__2026-10',
      forecastValue: 250,
      economicBias: 'above_consensus',
      usdDirectionPrediction: 'bullish',
      usdPairScope: 'DXY',
      referenceNowUtcMs: SCHEDULED_UTC_MS - 120_000,
    });

    expect(dupLocked.ok).toBe(false);
    if (!dupLocked.ok) {
      expect(dupLocked.committed).toBe(false);
      expect(dupLocked.reason).toBe('duplicate_forecast');
    }
    expect(mockSetDoc).toHaveBeenCalledTimes(1);
    expect(docs.get(docPath)).toEqual(snapshotBeforeDup);
    expect(state.callLog).toEqual([
      'getDocsFromServer:pre_release_forecasts',
      'getDocFromServer:indicators/usd-nfp',
      'getDocFromServer:economic_releases/usd-nfp__2026-10',
    ]);
  });

  it('verifies deleteForecastDraft under strict missing-document permission-denied rules without any getDocFromServer call', async () => {
    const created = await createForecastDraft({
      indicatorId: 'usd-nfp',
      referencePeriod: '2026-10',
      forecastValue: 180,
      economicBias: 'inline',
      usdDirectionPrediction: 'neutral',
      usdPairScope: 'DXY',
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const forecastPath = `pre_release_forecasts/${created.forecastId}`;

    // 1. Pre-delete missing document returns not_found without getDocFromServer or deleteDoc
    state.callLog.length = 0;
    vi.clearAllMocks();
    const missingDelete = await deleteForecastDraft({
      forecastId: 'trader-uid-1__usd-nfp__2099-01',
    });
    expect(missingDelete.ok).toBe(false);
    if (!missingDelete.ok) {
      expect(missingDelete.committed).toBe(false);
      expect(missingDelete.reason).toBe('not_found');
    }
    expect(mockDeleteDoc).not.toHaveBeenCalled();
    expect(state.callLog).toEqual(['getDocsFromServer:pre_release_forecasts']);

    // 2. Successful delete under simulateMissingForecastPermissionDenied === true
    state.callLog.length = 0;
    vi.clearAllMocks();
    const successDelete = await deleteForecastDraft({
      forecastId: created.forecastId,
    });
    expect(successDelete.ok).toBe(true);
    if (successDelete.ok) {
      expect(successDelete.committed).toBe(true);
      expect(successDelete.verifiedByServerRead).toBe(true);
      expect(successDelete.forecastId).toBe(created.forecastId);
    }
    expect(docs.has(forecastPath)).toBe(false);
    expect(mockDeleteDoc).toHaveBeenCalledTimes(1);
    expect(mockGetDocFromServer).not.toHaveBeenCalled();
    expect(state.callLog).toEqual([
      'getDocsFromServer:pre_release_forecasts',
      `deleteDoc:${forecastPath}`,
      'getDocsFromServer:pre_release_forecasts',
    ]);
    for (const call of mockGetDocsFromServer.mock.calls) {
      expect(call[0].filters).toEqual([
        { field: 'ownerUid', value: 'trader-uid-1' },
      ]);
    }

    // 3. Failed deleteDoc returns committed: false without retrying or post-delete query
    const recreated = await createForecastDraft({
      indicatorId: 'usd-nfp',
      referencePeriod: '2026-10',
      forecastValue: 182,
      economicBias: 'inline',
      usdDirectionPrediction: 'neutral',
      usdPairScope: 'DXY',
    });
    expect(recreated.ok).toBe(true);
    if (!recreated.ok) return;

    state.callLog.length = 0;
    vi.clearAllMocks();
    state.nextDeleteError = Object.assign(new Error('PERMISSION_DENIED'), {
      code: 'permission-denied',
    });
    const failedDelete = await deleteForecastDraft({
      forecastId: recreated.forecastId,
    });
    expect(failedDelete.ok).toBe(false);
    if (!failedDelete.ok) {
      expect(failedDelete.committed).toBe(false);
      expect(failedDelete.reason).toBe('permission_denied');
    }
    expect(mockDeleteDoc).toHaveBeenCalledTimes(1);
    expect(docs.has(forecastPath)).toBe(true);
    expect(state.callLog).toEqual([
      'getDocsFromServer:pre_release_forecasts',
      `deleteDoc:${forecastPath}`,
    ]);

    // 4. Failed post-delete verification query returns committed: 'unverified' without retrying deleteDoc
    state.callLog.length = 0;
    vi.clearAllMocks();
    let queryCount = 0;
    mockGetDocsFromServer.mockImplementationOnce(async (q: MockQueryRef) => {
      queryCount += 1;
      state.callLog.push(`getDocsFromServer:${q.collectionPath}`);
      const stored = docs.get(forecastPath);
      return {
        docs: stored ? [{ id: recreated.forecastId, data: () => ({ ...stored }) }] : [],
      };
    });
    mockGetDocsFromServer.mockImplementationOnce(async (q: MockQueryRef) => {
      queryCount += 1;
      state.callLog.push(`getDocsFromServer:${q.collectionPath}`);
      throw Object.assign(new Error('the client is offline'), {
        code: 'unavailable',
      });
    });

    const failedVerify = await deleteForecastDraft({
      forecastId: recreated.forecastId,
    });
    expect(queryCount).toBe(2);
    expect(failedVerify.ok).toBe(false);
    if (!failedVerify.ok) {
      expect(failedVerify.committed).toBe('unverified');
      expect(failedVerify.reason).toBe('firestore_unavailable');
    }
    expect(mockDeleteDoc).toHaveBeenCalledTimes(1);
    expect(mockGetDocFromServer).not.toHaveBeenCalled();
    expect(state.callLog).toEqual([
      'getDocsFromServer:pre_release_forecasts',
      `deleteDoc:${forecastPath}`,
      'getDocsFromServer:pre_release_forecasts',
    ]);

    // 5. Defense-in-depth: mismatched ownerUid returned in query results is rejected before deleteDoc
    const storedForMismatch = {
      id: 'forged-doc',
      ownerUid: 'other-user',
      indicatorId: 'usd-nfp',
      releaseId: null,
      referencePeriod: '2026-10',
      forecastValue: 185,
      forecastRangeLow: null,
      forecastRangeHigh: null,
      economicBias: 'inline',
      usdDirectionPrediction: 'neutral',
      usdPairScope: 'DXY',
      confidenceNote: null,
      lockState: 'draft',
      createdAt: MockTimestamp.fromMillis(state.serverNowMs),
      updatedAt: MockTimestamp.fromMillis(state.serverNowMs),
      lockedAt: null,
    };
    state.nextGetDocsOverride = () => [
      { id: 'forged-doc', data: () => ({ ...storedForMismatch }) },
    ];
    vi.clearAllMocks();
    const mismatchDelete = await deleteForecastDraft({
      forecastId: 'forged-doc',
    });
    state.nextGetDocsOverride = null;
    expect(mismatchDelete.ok).toBe(false);
    if (!mismatchDelete.ok) {
      expect(mismatchDelete.committed).toBe(false);
      expect(mismatchDelete.reason).toBe('ownership_mismatch');
    }
    expect(mockDeleteDoc).not.toHaveBeenCalled();
  });

  it('verifies updateForecastDraft, linkForecastToScheduledRelease, and lockPreReleaseForecast under strict pre_release_forecasts rules', async () => {
    const missingId = 'trader-uid-1__usd-nfp__2099-01';
    const foreignId = 'other-user__usd-nfp__2026-10';
    docs.set(`pre_release_forecasts/${foreignId}`, {
      id: foreignId,
      ownerUid: 'other-user',
      indicatorId: 'usd-nfp',
      releaseId: null,
      referencePeriod: '2026-10',
      forecastValue: 195,
      forecastRangeLow: null,
      forecastRangeHigh: null,
      economicBias: 'above_consensus',
      usdDirectionPrediction: 'bullish',
      usdPairScope: 'DXY',
      confidenceNote: null,
      lockState: 'draft',
      createdAt: MockTimestamp.fromMillis(state.serverNowMs),
      updatedAt: MockTimestamp.fromMillis(state.serverNowMs),
      lockedAt: null,
    });

    // 1. Missing forecast returns not_found without pre-write getDocFromServer on pre_release_forecasts or updateDoc
    state.callLog.length = 0;
    vi.clearAllMocks();
    const missingUpd = await updateForecastDraft({
      forecastId: missingId,
      patch: { forecastValue: 210 },
    });
    const missingLink = await linkForecastToScheduledRelease({
      forecastId: missingId,
      releaseId: 'usd-nfp__2026-10',
      referenceNowUtcMs: state.serverNowMs,
    });
    const missingLock = await lockPreReleaseForecast({
      forecastId: missingId,
      referenceNowUtcMs: state.serverNowMs,
    });

    for (const res of [missingUpd, missingLink, missingLock]) {
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.committed).toBe(false);
        expect(res.reason).toBe('not_found');
      }
    }
    expect(
      state.callLog.some((entry) =>
        entry.startsWith('getDocFromServer:pre_release_forecasts/'),
      ),
    ).toBe(false);
    expect(mockUpdateDoc).not.toHaveBeenCalled();

    // 2. Foreign forecast cannot be updated, linked, or locked via query or forged ownerUid
    state.callLog.length = 0;
    vi.clearAllMocks();
    const foreignUpd = await updateForecastDraft({
      forecastId: foreignId,
      patch: { forecastValue: 210 },
    });
    const foreignLink = await linkForecastToScheduledRelease({
      forecastId: foreignId,
      releaseId: 'usd-nfp__2026-10',
      referenceNowUtcMs: state.serverNowMs,
    });
    const foreignLock = await lockPreReleaseForecast({
      forecastId: foreignId,
      referenceNowUtcMs: state.serverNowMs,
    });
    for (const res of [foreignUpd, foreignLink, foreignLock]) {
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.committed).toBe(false);
        expect(res.reason).toBe('not_found');
      }
    }
    expect(
      state.callLog.some((entry) =>
        entry.startsWith('getDocFromServer:pre_release_forecasts/'),
      ),
    ).toBe(false);
    expect(mockUpdateDoc).not.toHaveBeenCalled();

    const forgedDoc = docs.get(`pre_release_forecasts/${foreignId}`)!;
    state.nextGetDocsOverride = () => [
      { id: foreignId, data: () => ({ ...forgedDoc }) },
    ];
    vi.clearAllMocks();
    const mismatchUpd = await updateForecastDraft({
      forecastId: foreignId,
      patch: { forecastValue: 210 },
    });
    const mismatchLink = await linkForecastToScheduledRelease({
      forecastId: foreignId,
      releaseId: 'usd-nfp__2026-10',
      referenceNowUtcMs: state.serverNowMs,
    });
    const mismatchLock = await lockPreReleaseForecast({
      forecastId: foreignId,
      referenceNowUtcMs: state.serverNowMs,
    });
    state.nextGetDocsOverride = null;
    for (const res of [mismatchUpd, mismatchLink, mismatchLock]) {
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.committed).toBe(false);
        expect(res.reason).toBe('ownership_mismatch');
      }
    }
    expect(mockUpdateDoc).not.toHaveBeenCalled();

    // 3. Valid owner draft update, release link, and lock use pre-write ownerUid query + post-write readback
    const created = await createForecastDraft({
      indicatorId: 'usd-nfp',
      referencePeriod: '2026-10',
      forecastValue: 185,
      economicBias: 'above_consensus',
      usdDirectionPrediction: 'bullish',
      usdPairScope: 'DXY',
      confidenceNote: 'Initial thesis.',
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const forecastPath = `pre_release_forecasts/${created.forecastId}`;

    // 3a. Valid updateForecastDraft
    state.callLog.length = 0;
    vi.clearAllMocks();
    const updated = await updateForecastDraft({
      forecastId: created.forecastId,
      patch: { forecastValue: 192, confidenceNote: 'Revised thesis.' },
    });
    expect(updated.ok).toBe(true);
    if (updated.ok) {
      expect(updated.document.forecastValue).toBe(192);
      expect(updated.document.confidenceNote).toBe('Revised thesis.');
      expect(updated.verifiedByServerRead).toBe(true);
    }
    expect(state.callLog).toEqual([
      'getDocsFromServer:pre_release_forecasts',
      `updateDoc:${forecastPath}`,
      `getDocFromServer:${forecastPath}`,
    ]);
    expect(mockGetDocsFromServer.mock.calls[0][0].filters).toEqual([
      { field: 'ownerUid', value: 'trader-uid-1' },
    ]);

    // 3b. Valid linkForecastToScheduledRelease + duplicate link protection
    state.callLog.length = 0;
    vi.clearAllMocks();
    const linked = await linkForecastToScheduledRelease({
      forecastId: created.forecastId,
      releaseId: 'usd-nfp__2026-10',
      referenceNowUtcMs: state.serverNowMs,
    });
    expect(linked.ok).toBe(true);
    if (linked.ok) {
      expect(linked.document.releaseId).toBe('usd-nfp__2026-10');
      expect(linked.verifiedByServerRead).toBe(true);
    }
    expect(state.callLog).toEqual([
      'getDocsFromServer:pre_release_forecasts',
      'getDocFromServer:economic_releases/usd-nfp__2026-10',
      `updateDoc:${forecastPath}`,
      `getDocFromServer:${forecastPath}`,
    ]);

    vi.clearAllMocks();
    const duplicateLink = await linkForecastToScheduledRelease({
      forecastId: created.forecastId,
      releaseId: 'usd-nfp__2026-10',
      referenceNowUtcMs: state.serverNowMs,
    });
    expect(duplicateLink.ok).toBe(false);
    if (!duplicateLink.ok) {
      expect(duplicateLink.committed).toBe(false);
      expect(duplicateLink.reason).toBe('immutable_release_link');
    }
    expect(mockUpdateDoc).not.toHaveBeenCalled();

    // 3c. Valid lockPreReleaseForecast + duplicate lock protection
    state.callLog.length = 0;
    vi.clearAllMocks();
    const locked = await lockPreReleaseForecast({
      forecastId: created.forecastId,
      referenceNowUtcMs: state.serverNowMs,
    });
    expect(locked.ok).toBe(true);
    if (locked.ok) {
      expect(locked.document.lockState).toBe('locked');
      expect(locked.verifiedByServerRead).toBe(true);
    }
    expect(state.callLog).toEqual([
      'getDocsFromServer:pre_release_forecasts',
      'getDocFromServer:economic_releases/usd-nfp__2026-10',
      `updateDoc:${forecastPath}`,
      `getDocFromServer:${forecastPath}`,
    ]);

    vi.clearAllMocks();
    const duplicateLock = await lockPreReleaseForecast({
      forecastId: created.forecastId,
      referenceNowUtcMs: state.serverNowMs,
    });
    expect(duplicateLock.ok).toBe(false);
    if (!duplicateLock.ok) {
      expect(duplicateLock.committed).toBe(false);
      expect(duplicateLock.reason).toBe('already_locked');
    }
    expect(mockUpdateDoc).not.toHaveBeenCalled();

    // 4. Failed updateDoc does not retry or issue post-write readback
    const draftForFailure = await createForecastDraft({
      indicatorId: 'usd-cpi-core',
      referencePeriod: '2026-10',
      forecastValue: 0.3,
      economicBias: 'inline',
      usdDirectionPrediction: 'neutral',
      usdPairScope: 'DXY',
    });
    expect(draftForFailure.ok).toBe(true);
    if (!draftForFailure.ok) return;

    const failPath = `pre_release_forecasts/${draftForFailure.forecastId}`;
    state.callLog.length = 0;
    vi.clearAllMocks();
    state.nextUpdateError = Object.assign(new Error('PERMISSION_DENIED'), {
      code: 'permission-denied',
    });
    const failedUpd = await updateForecastDraft({
      forecastId: draftForFailure.forecastId,
      patch: { forecastValue: 0.4 },
    });
    expect(failedUpd.ok).toBe(false);
    if (!failedUpd.ok) {
      expect(failedUpd.committed).toBe(false);
      expect(failedUpd.reason).toBe('permission_denied');
    }
    expect(mockUpdateDoc).toHaveBeenCalledTimes(1);
    expect(state.callLog).toEqual([
      'getDocsFromServer:pre_release_forecasts',
      `updateDoc:${failPath}`,
    ]);
  });
});
