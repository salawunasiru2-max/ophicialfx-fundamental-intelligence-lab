import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Timestamp } from 'firebase/firestore';
import type { User } from 'firebase/auth';

type AuthListener = (user: User | null) => void;

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeTimestamp(ms: number): Timestamp {
  return {
    seconds: Math.floor(ms / 1000),
    nanoseconds: (ms % 1000) * 1_000_000,
    toDate: () => new Date(ms),
    toMillis: () => ms,
    isEqual: () => false,
    toJSON: () => ({ seconds: Math.floor(ms / 1000), nanoseconds: 0, type: 'timestamp' }),
    valueOf: () => String(ms),
  } as unknown as Timestamp;
}

function makeMockUser(
  uid: string,
  options: { emailVerified?: boolean; tokenEmailVerified?: boolean; email?: string } = {},
): User {
  const emailVerified = options.emailVerified ?? true;
  const tokenEmailVerified = options.tokenEmailVerified ?? emailVerified;
  return {
    uid,
    email: options.email ?? `${uid}@example.com`,
    emailVerified,
    getIdTokenResult: vi.fn(async () => ({
      claims: { email_verified: tokenEmailVerified },
    })),
  } as unknown as User;
}

const mockState = vi.hoisted(() => {
  return {
    currentUser: null as User | null,
    authListeners: new Set<AuthListener>(),
    getDocsImpl: vi.fn(),
    collectionCalls: [] as Array<{ pathSegments: string[] }>,
    whereCalls: [] as Array<{ field: string; op: string; value: unknown }>,
    batchSetCalls: [] as Array<{ docPath: string; data: Record<string, unknown> }>,
    batchUpdateCalls: [] as Array<{ docPath: string; data: Record<string, unknown> }>,
    batchCommitImpl: vi.fn(async () => undefined),
    adminMarkerImpl: vi.fn(async () => ({ status: 'admin' as const })),
    serverTimestampSentinel: { __type: 'serverTimestamp' },
    mockDb: { __type: 'mockDb' },
  };
});

vi.mock('../../lib/firebase', () => {
  return {
    firebaseConfigStatus: { isConfigured: true, missingKeys: [] },
    getFirebaseServices: () => ({
      app: {},
      auth: {
        get currentUser() {
          return mockState.currentUser;
        },
      },
      db: mockState.mockDb,
      googleProvider: {},
    }),
    subscribeToAuthState: (cb: AuthListener) => {
      mockState.authListeners.add(cb);
      return () => {
        mockState.authListeners.delete(cb);
      };
    },
    readCurrentUserAdminMarker: (...args: unknown[]) =>
      mockState.adminMarkerImpl(...(args as [])),
  };
});

vi.mock('firebase/firestore', () => {
  return {
    collection: (_db: unknown, ...pathSegments: string[]) => {
      mockState.collectionCalls.push({ pathSegments });
      return { __kind: 'collection', pathSegments };
    },
    doc: (_db: unknown, ...pathSegments: string[]) => ({
      __kind: 'doc',
      id: pathSegments[pathSegments.length - 1],
      path: pathSegments.join('/'),
    }),
    query: (target: unknown, ...constraints: unknown[]) => ({
      __kind: 'query',
      target,
      constraints,
    }),
    where: (field: string, op: string, value: unknown) => {
      const constraint = { __kind: 'where', field, op, value };
      mockState.whereCalls.push({ field, op, value });
      return constraint;
    },
    getDocs: (target: unknown) => mockState.getDocsImpl(target),
    getDocsFromServer: (target: unknown) => mockState.getDocsImpl(target),
    serverTimestamp: () => mockState.serverTimestampSentinel,
    writeBatch: () => ({
      set: (docRef: { path: string }, data: Record<string, unknown>) => {
        mockState.batchSetCalls.push({ docPath: docRef.path, data });
      },
      update: (docRef: { path: string }, data: Record<string, unknown>) => {
        mockState.batchUpdateCalls.push({ docPath: docRef.path, data });
      },
      commit: () => mockState.batchCommitImpl(),
    }),
  };
});

import {
  clearMacroReadSessionCache,
  fetchEconomicReleasesReadOnly,
  fetchOfficialIndicatorsReadOnly,
  fetchReleaseRevisionsReadOnly,
  fetchResearchEvidenceReadOnly,
  getMacroReadCachedSessionUid,
  getMacroReadInFlightCount,
  getMacroReadSessionCacheSize,
  resetMacroReadAuthObserverForTesting,
} from '../firestoreMacroReadService';
import {
  INDICATOR_ALLOWED_UPDATE_FIELDS,
  INDICATOR_IMMUTABLE_FIELDS,
  compareIndicatorWithExisting,
  executeIndicatorSeedPlan,
  planIndicatorSeedDiffs,
  toComparableIndicatorPayload,
  toIndicatorUpdatePayload,
} from '../adminIndicatorSeedService';
import { USD_INDICATOR_REGISTRY } from '../../data/usdIndicatorRegistry';

function emitAuthState(user: User | null): void {
  mockState.currentUser = user;
  for (const listener of mockState.authListeners) {
    listener(user);
  }
}

function makeSnapshot(docs: Array<{ id: string; data: Record<string, unknown> }>) {
  return {
    size: docs.length,
    docs: docs.map((entry) => ({
      id: entry.id,
      data: () => entry.data,
    })),
  };
}

describe('Stage 3 Step 2 Audit Fixes', () => {
  beforeEach(() => {
    resetMacroReadAuthObserverForTesting();
    mockState.currentUser = null;
    mockState.authListeners.clear();
    mockState.getDocsImpl.mockReset();
    mockState.collectionCalls = [];
    mockState.whereCalls = [];
    mockState.batchSetCalls = [];
    mockState.batchUpdateCalls = [];
    mockState.batchCommitImpl.mockClear();
    mockState.adminMarkerImpl.mockReset();
    mockState.adminMarkerImpl.mockResolvedValue({ status: 'admin' });
  });

  afterEach(() => {
    resetMacroReadAuthObserverForTesting();
  });

  describe('Priority 1: Cache Isolation, Logout, Account Switch, Concurrency & forceRefresh', () => {
    it('isolates cached data across different authenticated UIDs and clears cache on account switch', async () => {
      const userA = makeMockUser('uid-user-a');
      const userB = makeMockUser('uid-user-b');
      emitAuthState(userA);

      mockState.getDocsImpl.mockResolvedValueOnce(
        makeSnapshot([
          {
            id: 'usd-nfp',
            data: { id: 'usd-nfp', code: 'NFP', name: 'User A NFP View' },
          },
        ]),
      );

      const firstA = await fetchOfficialIndicatorsReadOnly();
      expect(firstA.status).toBe('ready');
      if (firstA.status === 'ready') {
        expect(firstA.source).toBe('firestore');
        expect(firstA.data[0].name).toBe('User A NFP View');
      }
      expect(getMacroReadSessionCacheSize()).toBe(1);
      expect(getMacroReadCachedSessionUid()).toBe('uid-user-a');

      // Second read for User A hits cache
      const cachedA = await fetchOfficialIndicatorsReadOnly();
      expect(cachedA.status).toBe('ready');
      if (cachedA.status === 'ready') {
        expect(cachedA.source).toBe('cache');
      }
      expect(mockState.getDocsImpl).toHaveBeenCalledTimes(1);

      // Account switch to User B immediately clears cache and forces fresh read for User B
      mockState.getDocsImpl.mockResolvedValueOnce(
        makeSnapshot([
          {
            id: 'usd-cpi-headline',
            data: { id: 'usd-cpi-headline', code: 'CPI', name: 'User B CPI View' },
          },
        ]),
      );

      emitAuthState(userB);
      expect(getMacroReadSessionCacheSize()).toBe(0);
      expect(getMacroReadCachedSessionUid()).toBe('uid-user-b');

      const firstB = await fetchOfficialIndicatorsReadOnly();
      expect(firstB.status).toBe('ready');
      if (firstB.status === 'ready') {
        expect(firstB.source).toBe('firestore');
        expect(firstB.data).toHaveLength(1);
        expect(firstB.data[0].id).toBe('usd-cpi-headline');
      }
      expect(mockState.getDocsImpl).toHaveBeenCalledTimes(2);
    });

    it('clears cache and in-flight entries immediately on logout and blocks old pending request from repopulating cache', async () => {
      const userA = makeMockUser('uid-logout-a');
      emitAuthState(userA);

      // Seed an unrelated cached entry first
      mockState.getDocsImpl.mockResolvedValueOnce(
        makeSnapshot([{ id: 'usd-gdp', data: { id: 'usd-gdp', code: 'GDP' } }]),
      );
      await fetchOfficialIndicatorsReadOnly();
      expect(getMacroReadSessionCacheSize()).toBe(1);

      // Start an in-flight request that hangs
      const deferredReleases = createDeferred<ReturnType<typeof makeSnapshot>>();
      mockState.getDocsImpl.mockReturnValueOnce(deferredReleases.promise);

      const pendingRead = fetchEconomicReleasesReadOnly();
      await vi.waitFor(() => {
        expect(getMacroReadInFlightCount()).toBe(1);
      });

      // User logs out while query is still pending
      emitAuthState(null);
      expect(getMacroReadSessionCacheSize()).toBe(0);
      expect(getMacroReadInFlightCount()).toBe(0);
      expect(getMacroReadCachedSessionUid()).toBeNull();

      // Pending Firestore response arrives late after logout
      deferredReleases.resolve(
        makeSnapshot([
          {
            id: 'rel-1',
            data: {
              id: 'rel-1',
              indicatorId: 'usd-gdp',
              releaseStatus: 'released',
              actualValue: 2.5,
              revisedFromValue: null,
              revisionNumber: 0,
              scheduledReleaseUtc: makeTimestamp(1_700_000_000_000),
            },
          },
        ]),
      );

      const staleOutcome = await pendingRead;
      expect(staleOutcome.status).toBe('unauthenticated');
      expect(staleOutcome.data).toBeNull();
      expect(getMacroReadSessionCacheSize()).toBe(0);
      expect(getMacroReadInFlightCount()).toBe(0);

      // Subsequent read while signed out remains unauthenticated and never uses stale cache
      const signedOutFollowUp = await fetchEconomicReleasesReadOnly();
      expect(signedOutFollowUp.status).toBe('unauthenticated');
    });

    it('prevents User A in-flight request from repopulating cache or evicting User B in-flight request during account switch', async () => {
      const userA = makeMockUser('uid-switch-a');
      const userB = makeMockUser('uid-switch-b');
      emitAuthState(userA);

      const deferredA = createDeferred<ReturnType<typeof makeSnapshot>>();
      const deferredB = createDeferred<ReturnType<typeof makeSnapshot>>();

      mockState.getDocsImpl
        .mockReturnValueOnce(deferredA.promise)
        .mockReturnValueOnce(deferredB.promise);

      const promiseA = fetchResearchEvidenceReadOnly();
      await vi.waitFor(() => {
        expect(getMacroReadInFlightCount()).toBe(1);
      });

      // Switch directly to User B while User A request is still in-flight
      emitAuthState(userB);
      expect(getMacroReadInFlightCount()).toBe(0);
      expect(getMacroReadSessionCacheSize()).toBe(0);

      const promiseB = fetchResearchEvidenceReadOnly();
      await vi.waitFor(() => {
        expect(getMacroReadInFlightCount()).toBe(1);
      });

      // User A resolves first with User A's private evidence
      deferredA.resolve(
        makeSnapshot([
          {
            id: 'ev-a',
            data: {
              id: 'ev-a',
              ownerUid: 'uid-switch-a',
              indicatorId: 'usd-nfp',
              collectedUtc: makeTimestamp(1_700_000_000_000),
            },
          },
        ]),
      );

      const resultA = await promiseA;
      expect(resultA.status).toBe('error');
      expect(resultA.data).toBeNull();
      // User B's in-flight request must NOT have been deleted by User A's finally block
      expect(getMacroReadInFlightCount()).toBe(1);
      expect(getMacroReadSessionCacheSize()).toBe(0);

      // User B resolves with User B's private evidence
      deferredB.resolve(
        makeSnapshot([
          {
            id: 'ev-b',
            data: {
              id: 'ev-b',
              ownerUid: 'uid-switch-b',
              indicatorId: 'usd-cpi-headline',
              collectedUtc: makeTimestamp(1_700_000_100_000),
            },
          },
        ]),
      );

      const resultB = await promiseB;
      expect(resultB.status).toBe('ready');
      if (resultB.status === 'ready') {
        expect(resultB.source).toBe('firestore');
        expect(resultB.data).toHaveLength(1);
        expect(resultB.data[0].id).toBe('ev-b');
        expect(resultB.data[0].ownerUid).toBe('uid-switch-b');
      }

      // Subsequent cached read for User B returns only User B's data
      const cachedB = await fetchResearchEvidenceReadOnly();
      expect(cachedB.status).toBe('ready');
      if (cachedB.status === 'ready') {
        expect(cachedB.source).toBe('cache');
        expect(cachedB.data.map((item) => item.id)).toEqual(['ev-b']);
      }
      expect(mockState.getDocsImpl).toHaveBeenCalledTimes(2);
    });

    it('coalesces concurrent normal reads for the same user into a single Firestore call', async () => {
      const user = makeMockUser('uid-concurrent');
      emitAuthState(user);

      const deferred = createDeferred<ReturnType<typeof makeSnapshot>>();
      mockState.getDocsImpl.mockReturnValueOnce(deferred.promise);

      const p1 = fetchOfficialIndicatorsReadOnly();
      const p2 = fetchOfficialIndicatorsReadOnly();

      await vi.waitFor(() => {
        expect(mockState.getDocsImpl).toHaveBeenCalledTimes(1);
      });

      deferred.resolve(
        makeSnapshot([
          { id: 'usd-nfp', data: { id: 'usd-nfp', code: 'NFP' } },
          { id: 'usd-cpi-headline', data: { id: 'usd-cpi-headline', code: 'CPI' } },
        ]),
      );

      const [r1, r2] = await Promise.all([p1, p2]);
      expect(r1.status).toBe('ready');
      expect(r2.status).toBe('ready');
      expect(mockState.getDocsImpl).toHaveBeenCalledTimes(1);
      expect(getMacroReadInFlightCount()).toBe(0);
    });

    it('bypasses cache AND older in-flight queries on forceRefresh and prevents older query from overwriting fresher result', async () => {
      const user = makeMockUser('uid-force');
      emitAuthState(user);

      // Populate cache first
      mockState.getDocsImpl.mockResolvedValueOnce(
        makeSnapshot([{ id: 'usd-nfp', data: { id: 'usd-nfp', code: 'NFP', summary: 'v1' } }]),
      );
      const initial = await fetchOfficialIndicatorsReadOnly();
      expect(initial.status).toBe('ready');

      // Start an expired/cleared normal query, then immediately start a forceRefresh query
      clearMacroReadSessionCache();
      const olderDeferred = createDeferred<ReturnType<typeof makeSnapshot>>();
      const forcedDeferred = createDeferred<ReturnType<typeof makeSnapshot>>();
      mockState.getDocsImpl
        .mockReturnValueOnce(olderDeferred.promise)
        .mockReturnValueOnce(forcedDeferred.promise);

      const normalPending = fetchOfficialIndicatorsReadOnly();
      await vi.waitFor(() => {
        expect(mockState.getDocsImpl).toHaveBeenCalledTimes(2);
      });

      const forcePending = fetchOfficialIndicatorsReadOnly({ forceRefresh: true });
      await vi.waitFor(() => {
        expect(mockState.getDocsImpl).toHaveBeenCalledTimes(3);
      });

      // Forced query finishes FIRST with v3
      forcedDeferred.resolve(
        makeSnapshot([{ id: 'usd-nfp', data: { id: 'usd-nfp', code: 'NFP', summary: 'v3-fresh' } }]),
      );
      const forcedRes = await forcePending;
      expect(forcedRes.status).toBe('ready');
      if (forcedRes.status === 'ready') {
        expect(forcedRes.source).toBe('firestore');
        expect(forcedRes.data[0].summary).toBe('v3-fresh');
      }

      // Older non-forced query finishes AFTER forceRefresh with stale v2
      olderDeferred.resolve(
        makeSnapshot([{ id: 'usd-nfp', data: { id: 'usd-nfp', code: 'NFP', summary: 'v2-stale' } }]),
      );
      await normalPending;

      // Cache must still retain v3-fresh, NOT v2-stale
      const cachedAfter = await fetchOfficialIndicatorsReadOnly();
      expect(cachedAfter.status).toBe('ready');
      if (cachedAfter.status === 'ready') {
        expect(cachedAfter.source).toBe('cache');
        expect(cachedAfter.data[0].summary).toBe('v3-fresh');
      }
    });

    it('detects mid-verification logout while getIdTokenResult is pending', async () => {
      const deferredToken = createDeferred<{ claims: { email_verified: boolean } }>();
      const slowUser = {
        uid: 'uid-token-race',
        email: 'race@example.com',
        emailVerified: true,
        getIdTokenResult: () => deferredToken.promise,
      } as unknown as User;

      emitAuthState(slowUser);
      const readPromise = fetchOfficialIndicatorsReadOnly();

      // User logs out before getIdTokenResult settles
      emitAuthState(null);
      deferredToken.resolve({ claims: { email_verified: true } });

      const outcome = await readPromise;
      expect(outcome.status).toBe('unauthenticated');
      expect(mockState.getDocsImpl).not.toHaveBeenCalled();
    });
  });

  describe('Priority 2: Seed Immutability & Allowed Update Fields', () => {
    it('defines exact immutable and allowed update fields aligned with firestore.rules', () => {
      expect(INDICATOR_IMMUTABLE_FIELDS).toEqual(['id', 'code']);
      expect(INDICATOR_ALLOWED_UPDATE_FIELDS).toEqual([
        'name',
        'pillar',
        'agency',
        'cadence',
        'unitLabel',
        'typicalReleaseEt',
        'indicatorRole',
        'releaseContext',
        'summary',
        'updatedAt',
      ]);
    });

    it('excludes immutable id and code from update payloads while preserving mutable fields and serverTimestamp', () => {
      const sample = toComparableIndicatorPayload(USD_INDICATOR_REGISTRY[0]);
      const updatePayload = toIndicatorUpdatePayload(sample) as Record<string, unknown>;

      expect('id' in updatePayload).toBe(false);
      expect('code' in updatePayload).toBe(false);
      expect(updatePayload.updatedAt).toBe(mockState.serverTimestampSentinel);
      for (const key of Object.keys(updatePayload)) {
        expect(
          (INDICATOR_ALLOWED_UPDATE_FIELDS as readonly string[]).includes(key),
        ).toBe(true);
      }

      // Clearing optional releaseContext emits explicit null
      const withoutContext = { ...sample };
      delete withoutContext.releaseContext;
      const clearingPayload = toIndicatorUpdatePayload(withoutContext, true);
      expect(clearingPayload.releaseContext).toBeNull();
    });

    it('flags immutable id, docId, code mismatches and unexpected keys as conflicts', () => {
      const sample = toComparableIndicatorPayload(USD_INDICATOR_REGISTRY[0]);

      const wrongDocId = compareIndicatorWithExisting(
        sample,
        { ...sample },
        'wrong-doc-id',
      );
      expect(wrongDocId.action).toBe('conflict');

      const wrongFieldId = compareIndicatorWithExisting(
        sample,
        { ...sample, id: 'tampered-id' },
        sample.id,
      );
      expect(wrongFieldId.action).toBe('conflict');

      const wrongCode = compareIndicatorWithExisting(
        sample,
        { ...sample, code: 'WRONG_CODE' },
        sample.id,
      );
      expect(wrongCode.action).toBe('conflict');

      const extraKeys = compareIndicatorWithExisting(
        sample,
        { ...sample, rogueField: 'forbidden' } as unknown as typeof sample,
        sample.id,
      );
      expect(extraKeys.action).toBe('conflict');
      expect(extraKeys.conflictReason).toContain('rogueField');
    });

    it('writes creates via batch.set and updates via batch.update with zero immutable fields', async () => {
      const adminUser = makeMockUser('uid-admin-1');
      emitAuthState(adminUser);

      const nfp = USD_INDICATOR_REGISTRY[0];
      const cpi = USD_INDICATOR_REGISTRY.find((d) => d.id === 'usd-cpi-headline')!;

      // Simulate: nfp exists with outdated summary (mutable diff), remaining 21 do not exist yet
      mockState.getDocsImpl.mockResolvedValueOnce(
        makeSnapshot([
          {
            id: nfp.id,
            data: {
              ...toComparableIndicatorPayload(nfp),
              summary: 'Older summary text',
            },
          },
        ]),
      );

      const planResult = await planIndicatorSeedDiffs();
      expect(planResult.status).toBe('ready');
      if (planResult.status !== 'ready') return;

      expect(planResult.plan.conflicts).toHaveLength(0);
      expect(planResult.plan.toUpdate.map((e) => e.indicatorId)).toEqual([nfp.id]);
      expect(planResult.plan.toCreate).toHaveLength(USD_INDICATOR_REGISTRY.length - 1);

      // Test tampered plan rejection (attempting to mutate code inside update entry)
      const tamperedPlan = structuredClone(planResult.plan);
      tamperedPlan.toUpdate[0].proposed.code = 'TAMPERED';
      const tamperedExec = await executeIndicatorSeedPlan(tamperedPlan, {
        confirmWrite: true,
        applyUpdates: true,
      });
      expect(tamperedExec.executed).toBe(false);
      expect(mockState.batchCommitImpl).not.toHaveBeenCalled();

      // Valid plan execution: update payload must omit id & code
      const validExec = await executeIndicatorSeedPlan(planResult.plan, {
        confirmWrite: true,
        applyUpdates: true,
      });
      expect(validExec.executed).toBe(true);
      expect(validExec.createdCount).toBe(USD_INDICATOR_REGISTRY.length - 1);
      expect(validExec.updatedCount).toBe(1);

      expect(mockState.batchUpdateCalls).toHaveLength(1);
      const updatedWrite = mockState.batchUpdateCalls[0];
      expect(updatedWrite.docPath).toBe(`indicators/${nfp.id}`);
      expect('id' in updatedWrite.data).toBe(false);
      expect('code' in updatedWrite.data).toBe(false);
      expect(updatedWrite.data.summary).toBe(nfp.summary);
      expect(updatedWrite.data.updatedAt).toBe(mockState.serverTimestampSentinel);

      // Verify create entries include valid canonical id/code and exclude feedStatus
      const cpiCreate = mockState.batchSetCalls.find(
        (call) => call.docPath === `indicators/${cpi.id}`,
      );
      expect(cpiCreate).toBeDefined();
      expect(cpiCreate?.data.id).toBe(cpi.id);
      expect(cpiCreate?.data.code).toBe(cpi.code);
      expect('feedStatus' in (cpiCreate?.data ?? {})).toBe(false);
    });
  });

  describe('Priority 3: Query Completeness, Schema Preservation & Rule Constraints', () => {
    it('enforces ownerUid == uid security filter on research_evidence and supports indicatorId/releaseId/forecastId filters', async () => {
      const user = makeMockUser('uid-researcher-1');
      emitAuthState(user);

      mockState.getDocsImpl.mockResolvedValueOnce(
        makeSnapshot([
          {
            id: 'ev-1',
            data: {
              id: 'ev-1',
              ownerUid: 'uid-researcher-1',
              indicatorId: 'usd-nfp',
              releaseId: 'rel-nfp-2026-10',
              forecastId: 'fc-1',
              collectedUtc: makeTimestamp(1_700_000_200_000),
            },
          },
          {
            id: 'ev-2',
            data: {
              id: 'ev-2',
              ownerUid: 'uid-researcher-1',
              indicatorId: 'usd-nfp',
              releaseId: null,
              forecastId: null,
              collectedUtc: makeTimestamp(1_700_000_100_000),
            },
          },
        ]),
      );

      const res = await fetchResearchEvidenceReadOnly({
        indicatorId: 'usd-nfp',
        releaseId: 'rel-nfp-2026-10',
        forecastId: 'fc-1',
      });

      expect(mockState.whereCalls).toContainEqual({
        field: 'ownerUid',
        op: '==',
        value: 'uid-researcher-1',
      });
      expect(res.status).toBe('ready');
      if (res.status === 'ready') {
        expect(res.data.map((d) => d.id)).toEqual(['ev-1']);
      }

      const badForecastFilter = await fetchResearchEvidenceReadOnly({
        forecastId: 'invalid/slash',
      });
      expect(badForecastFilter.status).toBe('invalid_argument');
    });

    it('preserves 0 observations cleanly while keeping scheduled/missing actualValue strictly null', async () => {
      const user = makeMockUser('uid-releases-1');
      emitAuthState(user);

      mockState.getDocsImpl.mockResolvedValueOnce(
        makeSnapshot([
          {
            id: 'rel-zero',
            data: {
              id: 'rel-zero',
              indicatorId: 'usd-cpi-headline',
              indicatorCode: 'CPI_YOY',
              releaseStatus: 'released',
              actualValue: 0,
              revisedFromValue: null,
              revisionNumber: 0,
              scheduledReleaseUtc: makeTimestamp(1_700_000_200_000),
            },
          },
          {
            id: 'rel-missing',
            data: {
              id: 'rel-missing',
              indicatorId: 'usd-cpi-headline',
              indicatorCode: 'CPI_YOY',
              releaseStatus: 'missing',
              actualValue: null,
              revisedFromValue: null,
              revisionNumber: 0,
              scheduledReleaseUtc: makeTimestamp(1_700_000_100_000),
            },
          },
        ]),
      );

      const res = await fetchEconomicReleasesReadOnly({
        indicatorId: 'usd-cpi-headline',
      });
      expect(mockState.whereCalls).toContainEqual({
        field: 'indicatorId',
        op: '==',
        value: 'usd-cpi-headline',
      });
      expect(res.status).toBe('ready');
      if (res.status === 'ready') {
        expect(res.data[0].actualValue).toBe(0);
        expect(res.data[1].actualValue).toBeNull();
      }
    });

    it('queries /economic_releases/{releaseId}/revisions parent-child subcollection and sorts by revisionNumber', async () => {
      const user = makeMockUser('uid-revisions-1');
      emitAuthState(user);

      mockState.getDocsImpl.mockResolvedValueOnce(
        makeSnapshot([
          {
            id: 'rev-2',
            data: {
              id: 'rev-2',
              releaseId: 'rel-nfp-1',
              indicatorId: 'usd-nfp',
              revisionNumber: 2,
              previousValue: 0,
              newValue: 185,
            },
          },
          {
            id: 'rev-1',
            data: {
              id: 'rev-1',
              releaseId: 'rel-nfp-1',
              indicatorId: 'usd-nfp',
              revisionNumber: 1,
              previousValue: null,
              newValue: 0,
            },
          },
        ]),
      );

      const res = await fetchReleaseRevisionsReadOnly('rel-nfp-1');
      expect(mockState.collectionCalls).toContainEqual({
        pathSegments: ['economic_releases', 'rel-nfp-1', 'revisions'],
      });
      expect(res.status).toBe('ready');
      if (res.status === 'ready') {
        expect(res.data.map((r) => r.revisionNumber)).toEqual([1, 2]);
        expect(res.data[0].previousValue).toBeNull();
        expect(res.data[1].previousValue).toBe(0);
      }
    });
  });

  describe('Phase 1 Audit Fixes (F-19 & F-20)', () => {
    it('fails closed (status: unverified) when getIdTokenResult throws even if currentUser.emailVerified is true', async () => {
      const user = makeMockUser('uid-token-error', { emailVerified: true });
      (user.getIdTokenResult as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
        new Error('Network error refreshing ID token'),
      );
      emitAuthState(user);

      const res = await fetchOfficialIndicatorsReadOnly();
      expect(res.status).toBe('unverified');
      expect(res.data).toBeNull();
      expect(mockState.getDocsImpl).not.toHaveBeenCalled();
    });

    it('rejects missing or mismatched raw.id across indicators, releases, revisions, and research_evidence while keeping valid matching IDs', async () => {
      const user = makeMockUser('uid-strict-ids');
      emitAuthState(user);

      // Indicators
      mockState.getDocsImpl.mockResolvedValueOnce(
        makeSnapshot([
          { id: 'ind-valid', data: { id: 'ind-valid', code: 'NFP' } },
          { id: 'ind-missing', data: { code: 'CPI' } },
          { id: 'ind-mismatch', data: { id: 'ind-other', code: 'PPI' } },
        ]),
      );
      const indRes = await fetchOfficialIndicatorsReadOnly({ forceRefresh: true });
      expect(indRes.status).toBe('ready');
      if (indRes.status === 'ready') {
        expect(indRes.data.map((d) => d.id)).toEqual(['ind-valid']);
      }

      // Economic releases
      mockState.getDocsImpl.mockResolvedValueOnce(
        makeSnapshot([
          {
            id: 'rel-valid',
            data: {
              id: 'rel-valid',
              indicatorId: 'usd-nfp',
              releaseStatus: 'released',
              actualValue: 150,
              revisedFromValue: null,
              revisionNumber: 0,
              scheduledReleaseUtc: makeTimestamp(1_700_000_000_000),
            },
          },
          {
            id: 'rel-missing',
            data: {
              indicatorId: 'usd-nfp',
              releaseStatus: 'released',
              actualValue: 160,
              revisedFromValue: null,
              revisionNumber: 0,
              scheduledReleaseUtc: makeTimestamp(1_700_000_100_000),
            },
          },
          {
            id: 'rel-mismatch',
            data: {
              id: 'rel-spoofed',
              indicatorId: 'usd-nfp',
              releaseStatus: 'released',
              actualValue: 170,
              revisedFromValue: null,
              revisionNumber: 0,
              scheduledReleaseUtc: makeTimestamp(1_700_000_200_000),
            },
          },
        ]),
      );
      const relRes = await fetchEconomicReleasesReadOnly({ forceRefresh: true });
      expect(relRes.status).toBe('ready');
      if (relRes.status === 'ready') {
        expect(relRes.data.map((d) => d.id)).toEqual(['rel-valid']);
      }

      // Release revisions (also enforces matching releaseId)
      mockState.getDocsImpl.mockResolvedValueOnce(
        makeSnapshot([
          {
            id: 'rev-valid',
            data: {
              id: 'rev-valid',
              releaseId: 'rel-parent',
              revisionNumber: 1,
              previousValue: 100,
              newValue: 110,
            },
          },
          {
            id: 'rev-missing-id',
            data: {
              releaseId: 'rel-parent',
              revisionNumber: 2,
              previousValue: 110,
              newValue: 120,
            },
          },
          {
            id: 'rev-mismatch-id',
            data: {
              id: 'rev-other',
              releaseId: 'rel-parent',
              revisionNumber: 3,
              previousValue: 120,
              newValue: 130,
            },
          },
          {
            id: 'rev-mismatch-release',
            data: {
              id: 'rev-mismatch-release',
              releaseId: 'rel-different',
              revisionNumber: 4,
              previousValue: 130,
              newValue: 140,
            },
          },
        ]),
      );
      const revRes = await fetchReleaseRevisionsReadOnly('rel-parent', {
        forceRefresh: true,
      });
      expect(revRes.status).toBe('ready');
      if (revRes.status === 'ready') {
        expect(revRes.data.map((d) => d.id)).toEqual(['rev-valid']);
      }

      // Research evidence
      mockState.getDocsImpl.mockResolvedValueOnce(
        makeSnapshot([
          {
            id: 'ev-valid',
            data: {
              id: 'ev-valid',
              ownerUid: 'uid-strict-ids',
              collectedUtc: makeTimestamp(1_700_000_000_000),
            },
          },
          {
            id: 'ev-missing',
            data: {
              ownerUid: 'uid-strict-ids',
              collectedUtc: makeTimestamp(1_700_000_100_000),
            },
          },
          {
            id: 'ev-mismatch',
            data: {
              id: 'ev-other',
              ownerUid: 'uid-strict-ids',
              collectedUtc: makeTimestamp(1_700_000_200_000),
            },
          },
        ]),
      );
      const evRes = await fetchResearchEvidenceReadOnly({ forceRefresh: true });
      expect(evRes.status).toBe('ready');
      if (evRes.status === 'ready') {
        expect(evRes.data.map((d) => d.id)).toEqual(['ev-valid']);
      }
    });
  });
});
