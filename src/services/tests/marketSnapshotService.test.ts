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
      uid: 'admin-uid-1',
      email: 'admin@example.com',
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
    adminMarkerStatus: { status: 'admin' } as
      | { status: 'admin' }
      | { status: 'missing' }
      | { status: 'permission_denied'; message: string }
      | { status: 'error'; message: string },
    serverNowMs: Date.UTC(2026, 10, 6, 14, 0, 0),
    nextSetError: null as Error | null,
    nextUpdateError: null as Error | null,
    nextGetDocError: null as Error | null,
    nextGetDocsError: null as Error | null,
    nextReadbackOverride: null as
      | ((path: string) => Record<string, unknown> | null | undefined)
      | null,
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

const mockGetDocFromServer = vi.fn(async (ref: MockDocRef) => {
  state.callLog.push(`getDocFromServer:${ref.path}`);
  if (state.nextGetDocError) {
    const err = state.nextGetDocError;
    state.nextGetDocError = null;
    throw err;
  }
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
  const matched: Array<{ id: string; data: () => Record<string, unknown> }> = [];
  const prefix = `${q.collectionPath}/`;
  for (const [path, val] of docs.entries()) {
    if (!path.startsWith(prefix)) continue;
    const docId = path.slice(prefix.length);
    if (docId.includes('/')) continue;
    const passesFilters = q.filters.every((f) => val[f.field] === f.value);
    if (!passesFilters) continue;
    matched.push({
      id: docId,
      data: () => ({ ...val }),
    });
  }
  return { docs: matched };
});

vi.mock('firebase/firestore', () => ({
  Timestamp: hoistedMocks.MockTimestamp,
  collection: (_db: unknown, collectionPath: string): MockQueryRef => ({
    collectionPath,
    filters: [],
  }),
  query: (
    base: MockQueryRef,
    ...constraints: Array<{ field: string; value: unknown }>
  ): MockQueryRef => ({
    collectionPath: base.collectionPath,
    filters: [...base.filters, ...constraints],
  }),
  where: (field: string, _op: string, value: unknown) => ({ field, value }),
  doc: (_db: unknown, collectionPath: string, id: string): MockDocRef => ({
    path: `${collectionPath}/${id}`,
    id,
  }),
  getDocFromServer: (ref: MockDocRef) => mockGetDocFromServer(ref),
  getDocsFromServer: (q: MockQueryRef) => mockGetDocsFromServer(q),
  setDoc: (ref: MockDocRef, data: Record<string, unknown>) =>
    mockSetDoc(ref, data),
  updateDoc: (ref: MockDocRef, patch: Record<string, unknown>) =>
    mockUpdateDoc(ref, patch),
  serverTimestamp: () => hoistedMocks.SERVER_TIMESTAMP_SENTINEL,
}));

vi.mock('../../lib/firebase', () => ({
  firebaseConfigStatus: {
    get isConfigured() {
      return hoistedMocks.state.configured;
    },
    missingKeys: [],
  },
  getFirebaseServices: () =>
    hoistedMocks.state.configured
      ? {
          app: {},
          db: { __mockDb: true },
          auth: {
            get currentUser() {
              return hoistedMocks.state.currentUser;
            },
          },
          googleProvider: {},
        }
      : null,
  readCurrentUserAdminMarker: async () => hoistedMocks.state.adminMarkerStatus,
}));

import {
  backfillPersonalMarketSnapshot,
  backfillSharedMarketSnapshot,
  createPersonalMarketSnapshot,
  createSharedMarketSnapshot,
  fetchMarketSnapshotById,
  fetchPersonalMarketSnapshots,
  fetchSharedMarketSnapshots,
} from '../marketSnapshotService';

const RELEASE_UTC_MS = Date.UTC(2026, 10, 6, 13, 30, 0);

function seedReleasedNfp(): void {
  docs.set('economic_releases/usd-nfp__2026-11', {
    id: 'usd-nfp__2026-11',
    indicatorId: 'usd-nfp',
    indicatorCode: 'NFP',
    referencePeriod: '2026-11',
    scheduledReleaseUtc: MockTimestamp.fromMillis(RELEASE_UTC_MS),
    sourcePublishedUtc: MockTimestamp.fromMillis(RELEASE_UTC_MS),
    collectedUtc: MockTimestamp.fromMillis(RELEASE_UTC_MS + 30_000),
    actualValue: 215,
    revisedFromValue: null,
    revisionNumber: 0,
    latestRevisionId: null,
    unitLabel: 'Thousands of jobs (MoM change)',
    releaseStatus: 'released',
    sourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
    createdAt: MockTimestamp.fromMillis(RELEASE_UTC_MS - 86_400_000),
    updatedAt: MockTimestamp.fromMillis(RELEASE_UTC_MS + 30_000),
  });
}

function setResearcherUser(uid = 'researcher_a', verified = true): void {
  state.currentUser = {
    uid,
    email: `${uid}@example.com`,
    emailVerified: verified,
    getIdTokenResult: async () => ({
      claims: { email_verified: verified },
    }),
  };
  state.adminMarkerStatus = { status: 'missing' };
}

function setAdminUser(uid = 'admin-uid-1'): void {
  state.currentUser = {
    uid,
    email: 'admin@example.com',
    emailVerified: true,
    getIdTokenResult: async () => ({
      claims: { email_verified: true },
    }),
  };
  state.adminMarkerStatus = { status: 'admin' };
}

describe('marketSnapshotService (Step E1-B)', () => {
  beforeEach(() => {
    docs.clear();
    state.configured = true;
    state.nextSetError = null;
    state.nextUpdateError = null;
    state.nextGetDocError = null;
    state.nextGetDocsError = null;
    state.nextReadbackOverride = null;
    state.callLog = [];
    setAdminUser();
    seedReleasedNfp();
    vi.clearAllMocks();
  });

  it('enforces confirmation, authentication, email verification, and admin authorization on shared snapshots', async () => {
    const noConfirm = await createSharedMarketSnapshot({
      releaseId: 'usd-nfp__2026-11',
      indicatorId: 'usd-nfp',
      pairSymbol: 'DXY',
      sourceName: 'Official Feed',
      sourceUrl: 'https://example.org/dxy',
      priceAtRelease: 104.2,
      confirmWrite: false,
    });
    expect(noConfirm.ok).toBe(false);
    if (!noConfirm.ok) expect(noConfirm.reason).toBe('confirmation_required');

    state.currentUser = null;
    const unauth = await createSharedMarketSnapshot({
      releaseId: 'usd-nfp__2026-11',
      indicatorId: 'usd-nfp',
      pairSymbol: 'DXY',
      sourceName: 'Official Feed',
      sourceUrl: 'https://example.org/dxy',
      priceAtRelease: 104.2,
      confirmWrite: true,
    });
    expect(unauth.ok).toBe(false);
    if (!unauth.ok) expect(unauth.reason).toBe('unauthenticated');

    setResearcherUser('researcher_a', false);
    const unverified = await createPersonalMarketSnapshot({
      releaseId: 'usd-nfp__2026-11',
      indicatorId: 'usd-nfp',
      pairSymbol: 'EURUSD',
      sourceName: 'Personal Desk',
      sourceUrl: 'https://example.org/eurusd',
      priceAtRelease: 1.08,
      confirmWrite: true,
    });
    expect(unverified.ok).toBe(false);
    if (!unverified.ok) expect(unverified.reason).toBe('unverified_email');

    setResearcherUser('researcher_a', true);
    const nonAdmin = await createSharedMarketSnapshot({
      releaseId: 'usd-nfp__2026-11',
      indicatorId: 'usd-nfp',
      pairSymbol: 'DXY',
      sourceName: 'Official Feed',
      sourceUrl: 'https://example.org/dxy',
      priceAtRelease: 104.2,
      confirmWrite: true,
    });
    expect(nonAdmin.ok).toBe(false);
    if (!nonAdmin.ok) expect(nonAdmin.reason).toBe('not_admin');
    expect(mockSetDoc).not.toHaveBeenCalled();
  });

  it('creates shared market snapshots as admin, prevents duplicates, and verifies via server readback', async () => {
    const created = await createSharedMarketSnapshot({
      releaseId: 'usd-nfp__2026-11',
      indicatorId: 'usd-nfp',
      pairSymbol: 'dxy',
      sourceName: 'Market Feed',
      sourceUrl: 'https://example.org/dxy',
      priceAtRelease: 104.25,
      priceAt15m: 104.6,
      priceAt30m: null,
      priceAt1h: null,
      priceAt4h: null,
      confirmWrite: true,
    });

    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(created.verifiedByServerRead).toBe(true);
    expect(created.collection).toBe('shared_market_snapshots');
    expect(created.snapshotId).toBe('usd-nfp__2026-11__DXY');
    expect(created.document.ownerUid).toBeNull();
    expect(created.document.verificationStatus).toBe('admin_verified');
    expect(created.document.priceAtRelease).toBe(104.25);
    expect(created.document.priceAt15m).toBe(104.6);
    expect(created.document.priceAt30m).toBeNull();

    // Duplicate write must fail cleanly without overwriting
    const duplicate = await createSharedMarketSnapshot({
      releaseId: 'usd-nfp__2026-11',
      indicatorId: 'usd-nfp',
      pairSymbol: 'DXY',
      sourceName: 'Market Feed',
      sourceUrl: 'https://example.org/dxy',
      priceAtRelease: 105.0,
      confirmWrite: true,
    });
    expect(duplicate.ok).toBe(false);
    if (!duplicate.ok) expect(duplicate.reason).toBe('duplicate_snapshot');
    expect(mockSetDoc).toHaveBeenCalledTimes(1);
  });

  it('enforces null-only backfill immutability on shared and personal snapshots', async () => {
    await createSharedMarketSnapshot({
      releaseId: 'usd-nfp__2026-11',
      indicatorId: 'usd-nfp',
      pairSymbol: 'DXY',
      sourceName: 'Market Feed',
      sourceUrl: 'https://example.org/dxy',
      priceAtRelease: 104.25,
      priceAt15m: 104.6,
      confirmWrite: true,
    });

    // Attempt to overwrite existing priceAt15m
    const overwriteAttempt = await backfillSharedMarketSnapshot({
      snapshotId: 'usd-nfp__2026-11__DXY',
      priceAt15m: 105.0,
      priceAt30m: 104.7,
      confirmWrite: true,
    });
    expect(overwriteAttempt.ok).toBe(false);
    if (!overwriteAttempt.ok) {
      expect(overwriteAttempt.reason).toBe('immutable_price');
    }

    // Attempt to set priceAt30m to 0
    const zeroPriceAttempt = await backfillSharedMarketSnapshot({
      snapshotId: 'usd-nfp__2026-11__DXY',
      priceAt30m: 0,
      confirmWrite: true,
    });
    expect(zeroPriceAttempt.ok).toBe(false);
    if (!zeroPriceAttempt.ok) {
      expect(zeroPriceAttempt.reason).toBe('validation_error');
    }

    // Valid null-only backfill succeeds and preserves existing non-null prices
    const validBackfill = await backfillSharedMarketSnapshot({
      snapshotId: 'usd-nfp__2026-11__DXY',
      priceAt30m: 104.72,
      priceAt1h: 104.8,
      confirmWrite: true,
    });
    expect(validBackfill.ok).toBe(true);
    if (!validBackfill.ok) return;
    expect(validBackfill.document.priceAtRelease).toBe(104.25);
    expect(validBackfill.document.priceAt15m).toBe(104.6);
    expect(validBackfill.document.priceAt30m).toBe(104.72);
    expect(validBackfill.document.priceAt1h).toBe(104.8);
    expect(validBackfill.document.priceAt4h).toBeNull();
  });

  it('isolates personal market snapshots to verified owner and blocks cross-owner mutations & reads', async () => {
    setResearcherUser('researcher_a', true);
    const created = await createPersonalMarketSnapshot({
      releaseId: 'usd-nfp__2026-11',
      indicatorId: 'usd-nfp',
      pairSymbol: 'EURUSD',
      sourceName: 'Personal Broker',
      sourceUrl: 'https://example.org/eurusd',
      priceAtRelease: 1.08,
      confirmWrite: true,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(created.snapshotId).toBe('researcher_a__usd-nfp__2026-11__EURUSD');

    // Cross-owner explicit ownerUid rejected
    const spoofCreate = await createPersonalMarketSnapshot({
      ownerUid: 'researcher_b',
      releaseId: 'usd-nfp__2026-11',
      indicatorId: 'usd-nfp',
      pairSymbol: 'GBPUSD',
      sourceName: 'Personal Broker',
      sourceUrl: 'https://example.org/gbpusd',
      priceAtRelease: 1.27,
      confirmWrite: true,
    });
    expect(spoofCreate.ok).toBe(false);
    if (!spoofCreate.ok) expect(spoofCreate.reason).toBe('ownership_mismatch');

    // Switch to researcher_b: cannot backfill or read researcher_a's personal snapshot
    setResearcherUser('researcher_b', true);
    const crossBackfill = await backfillPersonalMarketSnapshot({
      snapshotId: 'researcher_a__usd-nfp__2026-11__EURUSD',
      priceAt15m: 1.075,
      confirmWrite: true,
    });
    expect(crossBackfill.ok).toBe(false);
    if (!crossBackfill.ok) {
      expect(crossBackfill.reason).toBe('ownership_mismatch');
    }

    const crossRead = await fetchMarketSnapshotById(
      'personal',
      'researcher_a__usd-nfp__2026-11__EURUSD',
    );
    expect(crossRead.status).toBe('ownership_mismatch');

    // Researcher B list returns empty while researcher A sees their snapshot
    const listB = await fetchPersonalMarketSnapshots();
    expect(listB.status).toBe('empty');

    setResearcherUser('researcher_a', true);
    const listA = await fetchPersonalMarketSnapshots();
    expect(listA.status).toBe('ready');
    if (listA.status === 'ready') {
      expect(listA.data).toHaveLength(1);
    }

    // Verified researcher can read shared snapshots once created by admin
    setAdminUser();
    await createSharedMarketSnapshot({
      releaseId: 'usd-nfp__2026-11',
      indicatorId: 'usd-nfp',
      pairSymbol: 'DXY',
      sourceName: 'Official Feed',
      sourceUrl: 'https://example.org/dxy',
      priceAtRelease: 104.2,
      confirmWrite: true,
    });
    setResearcherUser('researcher_b', true);
    const sharedList = await fetchSharedMarketSnapshots();
    expect(sharedList.status).toBe('ready');
  });

  it('handles server readback failures, offline/network failures, and permission-denied cleanly without retrying', async () => {
    // Missing server readback after write
    state.nextReadbackOverride = (path) =>
      path === 'shared_market_snapshots/usd-nfp__2026-11__DXY' && docs.has(path)
        ? null
        : undefined;

    const readbackMissing = await createSharedMarketSnapshot({
      releaseId: 'usd-nfp__2026-11',
      indicatorId: 'usd-nfp',
      pairSymbol: 'DXY',
      sourceName: 'Official Feed',
      sourceUrl: 'https://example.org/dxy',
      priceAtRelease: 104.2,
      confirmWrite: true,
    });
    expect(readbackMissing.ok).toBe(false);
    if (!readbackMissing.ok) {
      expect(readbackMissing.committed).toBe('unverified');
      expect(readbackMissing.reason).toBe('verification_failed');
    }

    // Mismatched readback fields
    docs.clear();
    seedReleasedNfp();
    state.nextReadbackOverride = (path) =>
      path === 'shared_market_snapshots/usd-nfp__2026-11__DXY' && docs.has(path)
        ? {
            id: 'usd-nfp__2026-11__DXY',
            ownerUid: null,
            releaseId: 'usd-nfp__2026-11',
            indicatorId: 'usd-nfp',
            pairSymbol: 'DXY',
            verificationStatus: 'admin_verified',
            sourceName: 'Official Feed',
            sourceUrl: 'https://example.org/dxy',
            releaseTimestampUtc: MockTimestamp.fromMillis(RELEASE_UTC_MS),
            collectedUtc: MockTimestamp.fromMillis(state.serverNowMs),
            priceAtRelease: 999.99,
            priceAt15m: null,
            priceAt30m: null,
            priceAt1h: null,
            priceAt4h: null,
            createdAt: MockTimestamp.fromMillis(state.serverNowMs),
            updatedAt: MockTimestamp.fromMillis(state.serverNowMs),
          }
        : undefined;

    const readbackMismatch = await createSharedMarketSnapshot({
      releaseId: 'usd-nfp__2026-11',
      indicatorId: 'usd-nfp',
      pairSymbol: 'DXY',
      sourceName: 'Official Feed',
      sourceUrl: 'https://example.org/dxy',
      priceAtRelease: 104.2,
      confirmWrite: true,
    });
    expect(readbackMismatch.ok).toBe(false);
    if (!readbackMismatch.ok) {
      expect(readbackMismatch.committed).toBe('unverified');
      expect(readbackMismatch.reason).toBe('verification_failed');
    }

    // Offline / unavailable failure without retries
    docs.clear();
    seedReleasedNfp();
    state.nextReadbackOverride = null;
    const offlineErr = new Error('Failed to get document because the client is offline.');
    (offlineErr as Error & { code: string }).code = 'unavailable';
    state.nextSetError = offlineErr;

    const callsBefore = mockSetDoc.mock.calls.length;
    const offlineRes = await createSharedMarketSnapshot({
      releaseId: 'usd-nfp__2026-11',
      indicatorId: 'usd-nfp',
      pairSymbol: 'DXY',
      sourceName: 'Official Feed',
      sourceUrl: 'https://example.org/dxy',
      priceAtRelease: 104.2,
      confirmWrite: true,
    });
    expect(offlineRes.ok).toBe(false);
    if (!offlineRes.ok) {
      expect(offlineRes.committed).toBe(false);
      expect(offlineRes.reason).toBe('firestore_unavailable');
    }
    expect(mockSetDoc).toHaveBeenCalledTimes(callsBefore + 1);

    // Permission denied on personal snapshot read
    setResearcherUser('researcher_a', true);
    const permErr = new Error('Missing or insufficient permissions.');
    (permErr as Error & { code: string }).code = 'permission-denied';
    state.nextGetDocsError = permErr;

    const readPermDenied = await fetchPersonalMarketSnapshots();
    expect(readPermDenied.status).toBe('permission_denied');
  });
});
