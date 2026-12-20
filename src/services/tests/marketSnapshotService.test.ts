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
    nextGetDocsOverride: null as
      | ((
          collectionPath: string,
        ) => Array<{ id: string; data: () => Record<string, unknown> }> | null)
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
  if (ref.path.startsWith('personal_market_snapshots/') && docs.has(ref.path)) {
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
  if (
    ref.path.startsWith('personal_market_snapshots/') &&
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
    const override = state.nextGetDocsOverride(q.collectionPath);
    if (override !== null) {
      return { docs: override };
    }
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
    state.nextGetDocsOverride = null;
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

    // Switch to researcher_b: backfillPersonalMarketSnapshot excludes foreign docs cleanly via ownerUid query
    setResearcherUser('researcher_b', true);
    const crossBackfill = await backfillPersonalMarketSnapshot({
      snapshotId: 'researcher_a__usd-nfp__2026-11__EURUSD',
      priceAt15m: 1.075,
      confirmWrite: true,
    });
    expect(crossBackfill.ok).toBe(false);
    if (!crossBackfill.ok) {
      expect(crossBackfill.reason).toBe('not_found');
    }

    // fetchMarketSnapshotById remains an untouched P2 getDocFromServer read path, so strict rules deny foreign access
    const crossRead = await fetchMarketSnapshotById(
      'personal',
      'researcher_a__usd-nfp__2026-11__EURUSD',
    );
    expect(crossRead.status).toBe('permission_denied');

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

  it('creates personal snapshots via ownerUid query without pre-write getDocFromServer, preserves shared check, and blocks duplicates without retrying', async () => {
    setResearcherUser('researcher_a', true);
    state.callLog = [];

    const createdPersonal = await createPersonalMarketSnapshot({
      releaseId: 'usd-nfp__2026-11',
      indicatorId: 'usd-nfp',
      pairSymbol: 'USDJPY',
      sourceName: 'Broker Terminal',
      sourceUrl: 'https://example.org/usdjpy',
      priceAtRelease: 152.35,
      confirmWrite: true,
    });
    expect(createdPersonal.ok).toBe(true);
    if (!createdPersonal.ok) return;

    const personalPath =
      'personal_market_snapshots/researcher_a__usd-nfp__2026-11__USDJPY';
    expect(state.callLog).toEqual([
      'getDocFromServer:economic_releases/usd-nfp__2026-11',
      'getDocsFromServer:personal_market_snapshots',
      `setDoc:${personalPath}`,
      `getDocFromServer:${personalPath}`,
    ]);

    const existingDoc = { ...docs.get(personalPath) };
    state.callLog = [];
    const dupPersonal = await createPersonalMarketSnapshot({
      releaseId: 'usd-nfp__2026-11',
      indicatorId: 'usd-nfp',
      pairSymbol: 'USDJPY',
      sourceName: 'Broker Terminal',
      sourceUrl: 'https://example.org/usdjpy',
      priceAtRelease: 153.0,
      confirmWrite: true,
    });
    expect(dupPersonal.ok).toBe(false);
    if (!dupPersonal.ok) {
      expect(dupPersonal.committed).toBe(false);
      expect(dupPersonal.reason).toBe('duplicate_snapshot');
    }
    expect(docs.get(personalPath)).toEqual(existingDoc);
    expect(state.callLog).toEqual([
      'getDocFromServer:economic_releases/usd-nfp__2026-11',
      'getDocsFromServer:personal_market_snapshots',
    ]);

    // Shared snapshots keep their existing getDocFromServer duplicate check
    setAdminUser();
    state.callLog = [];
    const createdShared = await createSharedMarketSnapshot({
      releaseId: 'usd-nfp__2026-11',
      indicatorId: 'usd-nfp',
      pairSymbol: 'USDJPY',
      sourceName: 'Official Feed',
      sourceUrl: 'https://example.org/shared-usdjpy',
      priceAtRelease: 152.35,
      confirmWrite: true,
    });
    expect(createdShared.ok).toBe(true);
    const sharedPath = 'shared_market_snapshots/usd-nfp__2026-11__USDJPY';
    expect(state.callLog).toEqual([
      'getDocFromServer:economic_releases/usd-nfp__2026-11',
      `getDocFromServer:${sharedPath}`,
      `setDoc:${sharedPath}`,
      `getDocFromServer:${sharedPath}`,
    ]);

    // Personal snapshot setDoc failure does not retry
    setResearcherUser('researcher_a', true);
    state.nextSetError = Object.assign(
      new Error('Missing or insufficient permissions.'),
      { code: 'permission-denied' },
    );
    const callsBefore = mockSetDoc.mock.calls.length;
    const failedPersonal = await createPersonalMarketSnapshot({
      releaseId: 'usd-nfp__2026-11',
      indicatorId: 'usd-nfp',
      pairSymbol: 'GBPUSD',
      sourceName: 'Broker Terminal',
      sourceUrl: 'https://example.org/gbpusd',
      priceAtRelease: 1.27,
      confirmWrite: true,
    });
    expect(failedPersonal.ok).toBe(false);
    if (!failedPersonal.ok) {
      expect(failedPersonal.committed).toBe(false);
      expect(failedPersonal.reason).toBe('permission_denied');
    }
    expect(mockSetDoc).toHaveBeenCalledTimes(callsBefore + 1);
  });

  it('backfills personal snapshots via ownerUid query without pre-write getDocFromServer and preserves shared snapshot behavior', async () => {
    setResearcherUser('researcher_a', true);
    const created = await createPersonalMarketSnapshot({
      releaseId: 'usd-nfp__2026-11',
      indicatorId: 'usd-nfp',
      pairSymbol: 'EURUSD',
      sourceName: 'Broker Feed',
      sourceUrl: 'https://example.org/eurusd',
      priceAtRelease: 1.081,
      confirmWrite: true,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const personalPath = `personal_market_snapshots/${created.snapshotId}`;

    // 1. Missing personal snapshot returns not_found with zero personal getDocFromServer or updateDoc calls
    state.callLog = [];
    vi.clearAllMocks();
    const missingBackfill = await backfillPersonalMarketSnapshot({
      snapshotId: 'researcher_a__usd-nfp__2099-01__EURUSD',
      priceAt15m: 1.082,
      confirmWrite: true,
    });
    expect(missingBackfill.ok).toBe(false);
    if (!missingBackfill.ok) {
      expect(missingBackfill.committed).toBe(false);
      expect(missingBackfill.reason).toBe('not_found');
    }
    expect(state.callLog).toEqual(['getDocsFromServer:personal_market_snapshots']);
    expect(mockGetDocFromServer).not.toHaveBeenCalled();
    expect(mockUpdateDoc).not.toHaveBeenCalled();

    // 2. Foreign personal snapshot returns not_found for another researcher without probing getDocFromServer
    setResearcherUser('researcher_b', true);
    state.callLog = [];
    vi.clearAllMocks();
    const foreignBackfill = await backfillPersonalMarketSnapshot({
      snapshotId: created.snapshotId,
      priceAt15m: 1.082,
      confirmWrite: true,
    });
    expect(foreignBackfill.ok).toBe(false);
    if (!foreignBackfill.ok) {
      expect(foreignBackfill.committed).toBe(false);
      expect(foreignBackfill.reason).toBe('not_found');
    }
    expect(state.callLog).toEqual(['getDocsFromServer:personal_market_snapshots']);
    expect(mockGetDocFromServer).not.toHaveBeenCalled();
    expect(mockUpdateDoc).not.toHaveBeenCalled();

    // Defense-in-depth: mismatched ownerUid injected via query is rejected before updateDoc
    state.nextGetDocsOverride = () => [
      { id: created.snapshotId, data: () => ({ ...docs.get(personalPath)! }) },
    ];
    const forgedBackfill = await backfillPersonalMarketSnapshot({
      snapshotId: created.snapshotId,
      priceAt15m: 1.082,
      confirmWrite: true,
    });
    state.nextGetDocsOverride = null;
    expect(forgedBackfill.ok).toBe(false);
    if (!forgedBackfill.ok) {
      expect(forgedBackfill.committed).toBe(false);
      expect(forgedBackfill.reason).toBe('ownership_mismatch');
    }
    expect(mockUpdateDoc).not.toHaveBeenCalled();

    // 3. Valid owned personal snapshot backfill succeeds, preserves non-null prices, and enforces conflict protection
    setResearcherUser('researcher_a', true);
    state.callLog = [];
    vi.clearAllMocks();
    const conflictBackfill = await backfillPersonalMarketSnapshot({
      snapshotId: created.snapshotId,
      expectedUpdatedAtMs: state.serverNowMs - 10_000,
      priceAt15m: 1.0825,
      confirmWrite: true,
    });
    expect(conflictBackfill.ok).toBe(false);
    if (!conflictBackfill.ok) {
      expect(conflictBackfill.reason).toBe('conflict');
    }
    expect(mockUpdateDoc).not.toHaveBeenCalled();

    state.callLog = [];
    vi.clearAllMocks();
    const validBackfill = await backfillPersonalMarketSnapshot({
      snapshotId: created.snapshotId,
      expectedUpdatedAtMs: state.serverNowMs,
      priceAt15m: 1.0825,
      confirmWrite: true,
    });
    expect(validBackfill.ok).toBe(true);
    if (validBackfill.ok) {
      expect(validBackfill.document.priceAtRelease).toBe(1.081);
      expect(validBackfill.document.priceAt15m).toBe(1.0825);
      expect(validBackfill.verifiedByServerRead).toBe(true);
    }
    expect(state.callLog).toEqual([
      'getDocsFromServer:personal_market_snapshots',
      `updateDoc:${personalPath}`,
      `getDocFromServer:${personalPath}`,
    ]);
    expect(mockGetDocsFromServer.mock.calls[0][0].filters).toEqual([
      { field: 'ownerUid', value: 'researcher_a' },
    ]);

    // 4. Shared snapshot backfill keeps its existing getDocFromServer pre-write check
    setAdminUser();
    state.callLog = [];
    vi.clearAllMocks();
    const missingSharedBackfill = await backfillSharedMarketSnapshot({
      snapshotId: 'usd-nfp__2099-01__DXY',
      priceAt15m: 105.2,
      confirmWrite: true,
    });
    expect(missingSharedBackfill.ok).toBe(false);
    if (!missingSharedBackfill.ok) {
      expect(missingSharedBackfill.reason).toBe('not_found');
    }
    expect(state.callLog).toEqual([
      'getDocFromServer:shared_market_snapshots/usd-nfp__2099-01__DXY',
    ]);
    expect(mockUpdateDoc).not.toHaveBeenCalled();
  });

  it('rejects missing or mismatched raw.id in snapshot reads, release lookups, and backfill state lookups (F-20)', async () => {
    setAdminUser();
    const validShared = await createSharedMarketSnapshot({
      releaseId: 'usd-nfp__2026-11',
      indicatorId: 'usd-nfp',
      pairSymbol: 'DXY',
      sourceName: 'Official Feed',
      sourceUrl: 'https://example.org/dxy',
      priceAtRelease: 104.2,
      confirmWrite: true,
    });
    expect(validShared.ok).toBe(true);
    if (!validShared.ok) return;

    const baseShared = { ...docs.get(`shared_market_snapshots/${validShared.snapshotId}`)! };
    const missingSharedKey = 'usd-nfp__2026-11__USDCHF';
    const missingSharedDoc: Record<string, unknown> = { ...baseShared, pairSymbol: 'USDCHF' };
    delete missingSharedDoc.id;
    docs.set(`shared_market_snapshots/${missingSharedKey}`, missingSharedDoc);
    docs.set('shared_market_snapshots/usd-nfp__2026-11__USDCAD', {
      ...baseShared,
      id: 'usd-nfp__2026-11__SPOOFED',
      pairSymbol: 'USDCAD',
    });

    const sharedList = await fetchSharedMarketSnapshots();
    expect(sharedList.status).toBe('ready');
    if (sharedList.status === 'ready') {
      expect(sharedList.data.map((d) => d.id)).toEqual([validShared.snapshotId]);
    }

    const byIdMissing = await fetchMarketSnapshotById('shared', missingSharedKey);
    expect(byIdMissing.status).toBe('validation_error');
    const byIdMismatch = await fetchMarketSnapshotById(
      'shared',
      'usd-nfp__2026-11__USDCAD',
    );
    expect(byIdMismatch.status).toBe('validation_error');

    const backfillBadId = await backfillSharedMarketSnapshot({
      snapshotId: missingSharedKey,
      priceAt15m: 0.9,
      confirmWrite: true,
    });
    expect(backfillBadId.ok).toBe(false);
    if (!backfillBadId.ok) {
      expect(backfillBadId.reason).toBe('validation_error');
    }

    // Personal snapshot list read rejects missing & mismatched raw.id
    setResearcherUser('researcher_a', true);
    const validPersonal = await createPersonalMarketSnapshot({
      releaseId: 'usd-nfp__2026-11',
      indicatorId: 'usd-nfp',
      pairSymbol: 'EURUSD',
      sourceName: 'Broker Feed',
      sourceUrl: 'https://example.org/eurusd',
      priceAtRelease: 1.08,
      confirmWrite: true,
    });
    expect(validPersonal.ok).toBe(true);
    if (!validPersonal.ok) return;

    const basePersonal = {
      ...docs.get(`personal_market_snapshots/${validPersonal.snapshotId}`)!,
    };
    const missingPersonalDoc: Record<string, unknown> = {
      ...basePersonal,
      pairSymbol: 'GBPUSD',
    };
    delete missingPersonalDoc.id;
    docs.set(
      'personal_market_snapshots/researcher_a__usd-nfp__2026-11__GBPUSD',
      missingPersonalDoc,
    );
    docs.set('personal_market_snapshots/researcher_a__usd-nfp__2026-11__AUDUSD', {
      ...basePersonal,
      id: 'researcher_a__usd-nfp__2026-11__OTHER',
      pairSymbol: 'AUDUSD',
    });

    const personalList = await fetchPersonalMarketSnapshots();
    expect(personalList.status).toBe('ready');
    if (personalList.status === 'ready') {
      expect(personalList.data.map((d) => d.id)).toEqual([validPersonal.snapshotId]);
    }

    // Release doc with mismatched id is rejected before creating snapshot
    docs.set('economic_releases/usd-nfp__2026-12', {
      ...docs.get('economic_releases/usd-nfp__2026-11')!,
      id: 'usd-nfp__2026-WRONG',
    });
    const badRelSnap = await createPersonalMarketSnapshot({
      releaseId: 'usd-nfp__2026-12',
      indicatorId: 'usd-nfp',
      pairSymbol: 'DXY',
      sourceName: 'Broker Feed',
      sourceUrl: 'https://example.org/dxy',
      priceAtRelease: 104,
      confirmWrite: true,
    });
    expect(badRelSnap.ok).toBe(false);
    if (!badRelSnap.ok) {
      expect(badRelSnap.reason).toBe('validation_error');
    }
  });
});
