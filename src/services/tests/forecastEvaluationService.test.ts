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
    serverNowMs: Date.UTC(2026, 10, 6, 18, 0, 0),
    nextSetError: null as ((path: string) => Error | null) | Error | null,
    nextUpdateError: null as ((path: string) => Error | null) | Error | null,
    nextBatchCommitError: null as
      | ((commitIndex: number, opPaths: string[]) => Error | null)
      | Error
      | null,
    batchCommitSizes: [] as number[],
    batchCommitCount: 0,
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
    if (typeof state.nextSetError === 'function') {
      const err = state.nextSetError(ref.path);
      if (err) throw err;
    } else {
      const err = state.nextSetError;
      state.nextSetError = null;
      throw err;
    }
  }
  if (ref.path.startsWith('personal_evaluations/') && docs.has(ref.path)) {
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
      if (typeof state.nextUpdateError === 'function') {
        const err = state.nextUpdateError(ref.path);
        if (err) throw err;
      } else {
        const err = state.nextUpdateError;
        state.nextUpdateError = null;
        throw err;
      }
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
  const currentUid = state.currentUser?.uid;
  const isAdmin = state.adminMarkerStatus.status === 'admin';
  if (
    (ref.path.startsWith('personal_evaluations/') ||
      ref.path.startsWith('personal_accuracy_summaries/') ||
      ref.path.startsWith('personal_market_snapshots/')) &&
    (!found || found.ownerUid !== currentUid)
  ) {
    const ruleErr = new Error('Missing or insufficient permissions.');
    (ruleErr as Error & { code: string }).code = 'permission-denied';
    throw ruleErr;
  }
  if (
    ref.path.startsWith('pre_release_forecasts/') &&
    (!found ||
      (found.ownerUid !== currentUid &&
        !(isAdmin && found.lockState === 'locked')))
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

const mockWriteBatch = vi.fn(() => {
  const ops: Array<
    | { kind: 'set'; ref: MockDocRef; data: Record<string, unknown> }
    | { kind: 'update'; ref: MockDocRef; patch: Record<string, unknown> }
  > = [];

  return {
    set(ref: MockDocRef, data: Record<string, unknown>) {
      ops.push({ kind: 'set', ref, data });
    },
    update(ref: MockDocRef, patch: Record<string, unknown>) {
      ops.push({ kind: 'update', ref, patch });
    },
    async commit() {
      const commitIndex = state.batchCommitCount;
      state.batchCommitCount += 1;
      state.batchCommitSizes.push(ops.length);
      const opPaths = ops.map((op) => op.ref.path);
      state.callLog.push(`batchCommit:${ops.length}`);

      if (state.nextBatchCommitError) {
        if (typeof state.nextBatchCommitError === 'function') {
          const err = state.nextBatchCommitError(commitIndex, opPaths);
          if (err) throw err;
        } else {
          const err = state.nextBatchCommitError;
          state.nextBatchCommitError = null;
          throw err;
        }
      }

      // Atomic validation across all staged ops before mutating docs
      for (const op of ops) {
        if (op.kind === 'set') {
          if (state.nextSetError) {
            if (typeof state.nextSetError === 'function') {
              const err = state.nextSetError(op.ref.path);
              if (err) throw err;
            } else {
              const err = state.nextSetError;
              state.nextSetError = null;
              throw err;
            }
          }
        } else {
          if (state.nextUpdateError) {
            if (typeof state.nextUpdateError === 'function') {
              const err = state.nextUpdateError(op.ref.path);
              if (err) throw err;
            } else {
              const err = state.nextUpdateError;
              state.nextUpdateError = null;
              throw err;
            }
          }
          if (!docs.has(op.ref.path)) {
            const err = new Error('No document to update');
            (err as Error & { code: string }).code = 'not-found';
            throw err;
          }
        }
      }

      // Apply all staged writes atomically
      for (const op of ops) {
        if (op.kind === 'set') {
          state.callLog.push(`batchSet:${op.ref.path}`);
          docs.set(op.ref.path, resolveSentinels(op.data));
        } else {
          state.callLog.push(`batchUpdate:${op.ref.path}`);
          const existing = docs.get(op.ref.path)!;
          docs.set(op.ref.path, {
            ...existing,
            ...resolveSentinels(op.patch),
          });
        }
      }
    },
  };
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
  writeBatch: () => mockWriteBatch(),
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
  evaluateAndPersistPersonalForecast,
  evaluateAndPersistVerifiedOutcome,
  fetchLockedForecastsForAdminEvaluation,
  fetchPersonalAccuracySummaries,
  fetchPersonalEvaluations,
  fetchVerifiedAccuracySummaries,
  fetchVerifiedOutcomes,
  recomputePersonalAccuracySummaries,
  recomputeVerifiedAccuracySummaries,
} from '../forecastEvaluationService';
import {
  aggregateAccuracySummaries,
  compareCachedSummariesToLive,
} from '../forecastScoringEngine';

const RELEASE_UTC_MS = Date.UTC(2026, 10, 6, 13, 30, 0);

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

function seedCoreFixtures(): void {
  // Published NFP release (rev0)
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
    unitLabel: 'Thousands',
    releaseStatus: 'released',
    sourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
    createdAt: MockTimestamp.fromMillis(RELEASE_UTC_MS - 86_400_000),
    updatedAt: MockTimestamp.fromMillis(RELEASE_UTC_MS + 30_000),
  });

  // Scheduled release (not yet published -> rejected for evaluation)
  docs.set('economic_releases/usd-nfp__2026-12', {
    id: 'usd-nfp__2026-12',
    indicatorId: 'usd-nfp',
    indicatorCode: 'NFP',
    referencePeriod: '2026-12',
    scheduledReleaseUtc: MockTimestamp.fromMillis(RELEASE_UTC_MS + 30 * 86_400_000),
    sourcePublishedUtc: null,
    collectedUtc: null,
    actualValue: null,
    revisedFromValue: null,
    revisionNumber: 0,
    latestRevisionId: null,
    unitLabel: 'Thousands',
    releaseStatus: 'scheduled',
    sourceUrl: null,
    createdAt: MockTimestamp.fromMillis(RELEASE_UTC_MS),
    updatedAt: MockTimestamp.fromMillis(RELEASE_UTC_MS),
  });

  // Released zero-value CPI release (actualValue: 0)
  docs.set('economic_releases/usd-cpi-headline__2026-11', {
    id: 'usd-cpi-headline__2026-11',
    indicatorId: 'usd-cpi-headline',
    indicatorCode: 'CPI-HEADLINE',
    referencePeriod: '2026-11',
    scheduledReleaseUtc: MockTimestamp.fromMillis(RELEASE_UTC_MS),
    sourcePublishedUtc: MockTimestamp.fromMillis(RELEASE_UTC_MS),
    collectedUtc: MockTimestamp.fromMillis(RELEASE_UTC_MS + 30_000),
    actualValue: 0,
    revisedFromValue: null,
    revisionNumber: 0,
    latestRevisionId: null,
    unitLabel: 'Percent (MoM)',
    releaseStatus: 'released',
    sourceUrl: 'https://www.bls.gov/news.release/cpi.nr0.htm',
    createdAt: MockTimestamp.fromMillis(RELEASE_UTC_MS - 86_400_000),
    updatedAt: MockTimestamp.fromMillis(RELEASE_UTC_MS + 30_000),
  });

  // Locked forecast owned by researcher_a
  docs.set('pre_release_forecasts/researcher_a__usd-nfp__2026-11', {
    id: 'researcher_a__usd-nfp__2026-11',
    ownerUid: 'researcher_a',
    indicatorId: 'usd-nfp',
    releaseId: 'usd-nfp__2026-11',
    referencePeriod: '2026-11',
    forecastValue: 205,
    forecastRangeLow: 195,
    forecastRangeHigh: 225,
    economicBias: 'above_consensus',
    usdDirectionPrediction: 'bullish',
    usdPairScope: 'DXY',
    confidenceNote: 'Locked before NFP',
    lockState: 'locked',
    createdAt: MockTimestamp.fromMillis(RELEASE_UTC_MS - 100_000),
    updatedAt: MockTimestamp.fromMillis(RELEASE_UTC_MS - 50_000),
    lockedAt: MockTimestamp.fromMillis(RELEASE_UTC_MS - 50_000),
  });

  // Locked zero-point forecast owned by researcher_a
  docs.set('pre_release_forecasts/researcher_a__usd-cpi-headline__2026-11', {
    id: 'researcher_a__usd-cpi-headline__2026-11',
    ownerUid: 'researcher_a',
    indicatorId: 'usd-cpi-headline',
    releaseId: 'usd-cpi-headline__2026-11',
    referencePeriod: '2026-11',
    forecastValue: 0,
    forecastRangeLow: null,
    forecastRangeHigh: null,
    economicBias: 'inline',
    usdDirectionPrediction: 'neutral',
    usdPairScope: 'DXY',
    confidenceNote: 'Exact zero print call',
    lockState: 'locked',
    createdAt: MockTimestamp.fromMillis(RELEASE_UTC_MS - 100_000),
    updatedAt: MockTimestamp.fromMillis(RELEASE_UTC_MS - 50_000),
    lockedAt: MockTimestamp.fromMillis(RELEASE_UTC_MS - 50_000),
  });

  // Draft forecast (must NOT be returned to admin evaluation or evaluated)
  docs.set('pre_release_forecasts/researcher_b__usd-nfp__2026-11', {
    id: 'researcher_b__usd-nfp__2026-11',
    ownerUid: 'researcher_b',
    indicatorId: 'usd-nfp',
    releaseId: 'usd-nfp__2026-11',
    referencePeriod: '2026-11',
    forecastValue: 180,
    forecastRangeLow: 170,
    forecastRangeHigh: 190,
    economicBias: 'below_consensus',
    usdDirectionPrediction: 'bearish',
    usdPairScope: 'DXY',
    confidenceNote: 'Draft only',
    lockState: 'draft',
    createdAt: MockTimestamp.fromMillis(RELEASE_UTC_MS - 100_000),
    updatedAt: MockTimestamp.fromMillis(RELEASE_UTC_MS - 50_000),
    lockedAt: null,
  });

  // Locked forecast for scheduled release (not published yet)
  docs.set('pre_release_forecasts/researcher_a__usd-nfp__2026-12', {
    id: 'researcher_a__usd-nfp__2026-12',
    ownerUid: 'researcher_a',
    indicatorId: 'usd-nfp',
    releaseId: 'usd-nfp__2026-12',
    referencePeriod: '2026-12',
    forecastValue: 200,
    forecastRangeLow: null,
    forecastRangeHigh: null,
    economicBias: 'inline',
    usdDirectionPrediction: 'neutral',
    usdPairScope: 'DXY',
    confidenceNote: 'Scheduled release',
    lockState: 'locked',
    createdAt: MockTimestamp.fromMillis(RELEASE_UTC_MS),
    updatedAt: MockTimestamp.fromMillis(RELEASE_UTC_MS),
    lockedAt: MockTimestamp.fromMillis(RELEASE_UTC_MS),
  });

  // Shared market snapshot (admin_verified)
  docs.set('shared_market_snapshots/usd-nfp__2026-11__DXY', {
    id: 'usd-nfp__2026-11__DXY',
    ownerUid: null,
    releaseId: 'usd-nfp__2026-11',
    indicatorId: 'usd-nfp',
    pairSymbol: 'DXY',
    verificationStatus: 'admin_verified',
    sourceName: 'Official Feed',
    sourceUrl: 'https://example.org/dxy',
    releaseTimestampUtc: MockTimestamp.fromMillis(RELEASE_UTC_MS),
    collectedUtc: MockTimestamp.fromMillis(RELEASE_UTC_MS + 14_400_000),
    priceAtRelease: 104.0,
    priceAt15m: 104.52,
    priceAt30m: 104.6,
    priceAt1h: 104.4,
    priceAt4h: 104.8,
    createdAt: MockTimestamp.fromMillis(RELEASE_UTC_MS + 1000),
    updatedAt: MockTimestamp.fromMillis(RELEASE_UTC_MS + 14_400_000),
  });

  // Shared market snapshot with flat prices (0% move -> neutral) for CPI zero release
  docs.set('shared_market_snapshots/usd-cpi-headline__2026-11__DXY', {
    id: 'usd-cpi-headline__2026-11__DXY',
    ownerUid: null,
    releaseId: 'usd-cpi-headline__2026-11',
    indicatorId: 'usd-cpi-headline',
    pairSymbol: 'DXY',
    verificationStatus: 'admin_verified',
    sourceName: 'Official Feed',
    sourceUrl: 'https://example.org/dxy-cpi',
    releaseTimestampUtc: MockTimestamp.fromMillis(RELEASE_UTC_MS),
    collectedUtc: MockTimestamp.fromMillis(RELEASE_UTC_MS + 3_600_000),
    priceAtRelease: 104.0,
    priceAt15m: 104.0,
    priceAt30m: 104.0,
    priceAt1h: null,
    priceAt4h: null,
    createdAt: MockTimestamp.fromMillis(RELEASE_UTC_MS + 1000),
    updatedAt: MockTimestamp.fromMillis(RELEASE_UTC_MS + 3_600_000),
  });

  // Personal market snapshot owned by researcher_a
  docs.set(
    'personal_market_snapshots/researcher_a__usd-nfp__2026-11__EURUSD',
    {
      id: 'researcher_a__usd-nfp__2026-11__EURUSD',
      ownerUid: 'researcher_a',
      releaseId: 'usd-nfp__2026-11',
      indicatorId: 'usd-nfp',
      pairSymbol: 'EURUSD',
      verificationStatus: 'personal_unverified',
      sourceName: 'Personal Broker',
      sourceUrl: 'https://example.org/eurusd',
      releaseTimestampUtc: MockTimestamp.fromMillis(RELEASE_UTC_MS),
      collectedUtc: MockTimestamp.fromMillis(RELEASE_UTC_MS + 1_800_000),
      priceAtRelease: 1.08,
      priceAt15m: 1.0746,
      priceAt30m: 1.074,
      priceAt1h: null,
      priceAt4h: null,
      createdAt: MockTimestamp.fromMillis(RELEASE_UTC_MS + 1000),
      updatedAt: MockTimestamp.fromMillis(RELEASE_UTC_MS + 1_800_000),
    },
  );
}

describe('forecastEvaluationService (Step E1-B)', () => {
  beforeEach(() => {
    docs.clear();
    state.configured = true;
    state.nextSetError = null;
    state.nextUpdateError = null;
    state.nextBatchCommitError = null;
    state.batchCommitSizes = [];
    state.batchCommitCount = 0;
    state.nextGetDocError = null;
    state.nextGetDocsError = null;
    state.nextReadbackOverride = null;
    state.nextGetDocsOverride = null;
    state.callLog = [];
    setAdminUser();
    seedCoreFixtures();
    vi.clearAllMocks();
  });

  it('fetches only locked forecasts for admin evaluation and rejects non-admin/unauthenticated callers', async () => {
    const adminRes = await fetchLockedForecastsForAdminEvaluation();
    expect(adminRes.status).toBe('ready');
    if (adminRes.status === 'ready') {
      expect(adminRes.data.every((f) => f.lockState === 'locked')).toBe(true);
      expect(
        adminRes.data.some((f) => f.id === 'researcher_b__usd-nfp__2026-11'),
      ).toBe(false);
    }

    setResearcherUser('researcher_a', true);
    const researcherFetch = await fetchLockedForecastsForAdminEvaluation();
    expect(researcherFetch.status).toBe('not_admin');

    state.currentUser = null;
    const unauthFetch = await fetchLockedForecastsForAdminEvaluation();
    expect(unauthFetch.status).toBe('unauthenticated');
  });

  it('enforces admin/owner permissions, blocks researchers from verified outcomes, and blocks admins from personal snapshots', async () => {
    setResearcherUser('researcher_a', true);
    const researcherVerifiedAttempt = await evaluateAndPersistVerifiedOutcome({
      forecastId: 'researcher_a__usd-nfp__2026-11',
      releaseId: 'usd-nfp__2026-11',
      horizon: '15m',
      snapshotSource: 'shared',
      snapshotId: 'usd-nfp__2026-11__DXY',
      evaluationAsOfUtcMs: RELEASE_UTC_MS + 30 * 60_000,
      confirmWrite: true,
    });
    expect(researcherVerifiedAttempt.ok).toBe(false);
    if (!researcherVerifiedAttempt.ok) {
      expect(researcherVerifiedAttempt.reason).toBe('not_admin');
    }

    setAdminUser();
    const adminPersonalSnapAttempt = await evaluateAndPersistVerifiedOutcome({
      forecastId: 'researcher_a__usd-nfp__2026-11',
      releaseId: 'usd-nfp__2026-11',
      horizon: '15m',
      snapshotSource: 'personal',
      snapshotId: 'researcher_a__usd-nfp__2026-11__EURUSD',
      evaluationAsOfUtcMs: RELEASE_UTC_MS + 30 * 60_000,
      confirmWrite: true,
    });
    expect(adminPersonalSnapAttempt.ok).toBe(false);
    if (!adminPersonalSnapAttempt.ok) {
      expect(adminPersonalSnapAttempt.reason).toBe('personal_snapshot_forbidden');
    }

    // Cross-user personal evaluation excludes foreign forecast via ownerUid query cleanly
    setResearcherUser('researcher_b', true);
    const crossOwnerEval = await evaluateAndPersistPersonalForecast({
      forecastId: 'researcher_a__usd-nfp__2026-11',
      releaseId: 'usd-nfp__2026-11',
      horizon: '15m',
      snapshotSource: 'shared',
      snapshotId: 'usd-nfp__2026-11__DXY',
      evaluationAsOfUtcMs: RELEASE_UTC_MS + 30 * 60_000,
      confirmWrite: true,
    });
    expect(crossOwnerEval.ok).toBe(false);
    if (!crossOwnerEval.ok) {
      expect(crossOwnerEval.reason).toBe('not_found');
    }
  });

  it('evaluates only published/revised releases & locked forecasts across all 4 horizons without modifying locked forecasts', async () => {
    const forecastBefore = {
      ...docs.get('pre_release_forecasts/researcher_a__usd-nfp__2026-11'),
    };

    // Scheduled release must be rejected
    const scheduledReject = await evaluateAndPersistVerifiedOutcome({
      forecastId: 'researcher_a__usd-nfp__2026-12',
      releaseId: 'usd-nfp__2026-12',
      horizon: '15m',
      snapshotId: null,
      evaluationAsOfUtcMs: RELEASE_UTC_MS + 60_000,
      confirmWrite: true,
    });
    expect(scheduledReject.ok).toBe(false);
    if (!scheduledReject.ok) {
      expect(scheduledReject.reason).toBe('release_not_published');
    }

    // Draft forecast belonging to another user remains hidden from Admin under draft-secrecy rules
    const draftReject = await evaluateAndPersistVerifiedOutcome({
      forecastId: 'researcher_b__usd-nfp__2026-11',
      releaseId: 'usd-nfp__2026-11',
      horizon: '15m',
      snapshotId: 'usd-nfp__2026-11__DXY',
      evaluationAsOfUtcMs: RELEASE_UTC_MS + 30 * 60_000,
      confirmWrite: true,
    });
    expect(draftReject.ok).toBe(false);
    if (!draftReject.ok) {
      expect(draftReject.reason).toBe('permission_denied');
    }

    // Admin's own draft forecast is rejected with forecast_not_locked
    docs.set('pre_release_forecasts/admin-uid-1__usd-nfp__2026-11', {
      id: 'admin-uid-1__usd-nfp__2026-11',
      ownerUid: 'admin-uid-1',
      indicatorId: 'usd-nfp',
      releaseId: 'usd-nfp__2026-11',
      referencePeriod: '2026-11',
      forecastValue: 205,
      forecastRangeLow: null,
      forecastRangeHigh: null,
      economicBias: 'above_consensus',
      usdDirectionPrediction: 'bullish',
      usdPairScope: 'DXY',
      confidenceNote: null,
      lockState: 'draft',
      createdAt: MockTimestamp.fromMillis(RELEASE_UTC_MS - 120_000),
      updatedAt: MockTimestamp.fromMillis(RELEASE_UTC_MS - 120_000),
      lockedAt: null,
    });
    const ownDraftReject = await evaluateAndPersistVerifiedOutcome({
      forecastId: 'admin-uid-1__usd-nfp__2026-11',
      releaseId: 'usd-nfp__2026-11',
      horizon: '15m',
      snapshotId: 'usd-nfp__2026-11__DXY',
      evaluationAsOfUtcMs: RELEASE_UTC_MS + 30 * 60_000,
      confirmWrite: true,
    });
    expect(ownDraftReject.ok).toBe(false);
    if (!ownDraftReject.ok) {
      expect(ownDraftReject.reason).toBe('forecast_not_locked');
    }

    // All 4 supported horizons succeed with deterministic rev0 IDs
    const horizons = ['15m', '30m', '1h', '4h'] as const;
    for (const horizon of horizons) {
      const res = await evaluateAndPersistVerifiedOutcome({
        forecastId: 'researcher_a__usd-nfp__2026-11',
        releaseId: 'usd-nfp__2026-11',
        horizon,
        snapshotId: 'usd-nfp__2026-11__DXY',
        evaluationAsOfUtcMs: RELEASE_UTC_MS + 5 * 3_600_000,
        confirmWrite: true,
      });
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.evaluationId).toBe(
        `researcher_a__usd-nfp__2026-11__rev0__${horizon}`,
      );
      expect(res.document.verificationTier).toBe('admin_verified');
      expect(res.document.economicOutcome).toBe('correct');
      expect(res.document.usdReactionOutcome).toBe('correct');
    }

    // Duplicate evaluation rejected without overwriting
    const duplicate = await evaluateAndPersistVerifiedOutcome({
      forecastId: 'researcher_a__usd-nfp__2026-11',
      releaseId: 'usd-nfp__2026-11',
      horizon: '15m',
      snapshotId: 'usd-nfp__2026-11__DXY',
      evaluationAsOfUtcMs: RELEASE_UTC_MS + 5 * 3_600_000,
      confirmWrite: true,
    });
    expect(duplicate.ok).toBe(false);
    if (!duplicate.ok) expect(duplicate.reason).toBe('duplicate_evaluation');

    // Locked forecast document remained completely untouched
    expect(
      docs.get('pre_release_forecasts/researcher_a__usd-nfp__2026-11'),
    ).toEqual(forecastBefore);
  });

  it('preserves pending, inconclusive, and numeric zero outcomes across personal and verified evaluations', async () => {
    setResearcherUser('researcher_a', true);

    // Numeric 0 forecast & actual + 0% flat price reaction
    const zeroEval = await evaluateAndPersistPersonalForecast({
      forecastId: 'researcher_a__usd-cpi-headline__2026-11',
      releaseId: 'usd-cpi-headline__2026-11',
      horizon: '15m',
      snapshotSource: 'shared',
      snapshotId: 'usd-cpi-headline__2026-11__DXY',
      evaluationAsOfUtcMs: RELEASE_UTC_MS + 20 * 60_000,
      confirmWrite: true,
    });
    expect(zeroEval.ok).toBe(true);
    if (!zeroEval.ok) return;
    expect(zeroEval.document.economicOutcome).toBe('correct');
    expect(zeroEval.document.economicErrorAmount).toBe(0);
    expect(zeroEval.document.usdReactionOutcome).toBe('correct');
    expect(zeroEval.document.usdHorizonChangePct).toBe(0);

    // 4h horizon evaluated at T+20m -> pending USD outcome + scored economic
    const pendingEval = await evaluateAndPersistPersonalForecast({
      forecastId: 'researcher_a__usd-nfp__2026-11',
      releaseId: 'usd-nfp__2026-11',
      horizon: '4h',
      snapshotSource: 'personal',
      snapshotId: 'researcher_a__usd-nfp__2026-11__EURUSD',
      evaluationAsOfUtcMs: RELEASE_UTC_MS + 20 * 60_000,
      confirmWrite: true,
    });
    expect(pendingEval.ok).toBe(true);
    if (!pendingEval.ok) return;
    expect(pendingEval.document.economicOutcome).toBe('correct');
    expect(pendingEval.document.usdReactionOutcome).toBe('pending');
    expect(pendingEval.document.usdHorizonChangePct).toBeNull();

    // 1h horizon evaluated after 1h with null priceAt1h -> inconclusive USD outcome
    const inconclusiveEval = await evaluateAndPersistPersonalForecast({
      forecastId: 'researcher_a__usd-nfp__2026-11',
      releaseId: 'usd-nfp__2026-11',
      horizon: '1h',
      snapshotSource: 'personal',
      snapshotId: 'researcher_a__usd-nfp__2026-11__EURUSD',
      evaluationAsOfUtcMs: RELEASE_UTC_MS + 2 * 3_600_000,
      confirmWrite: true,
    });
    expect(inconclusiveEval.ok).toBe(true);
    if (!inconclusiveEval.ok) return;
    expect(inconclusiveEval.document.usdReactionOutcome).toBe('inconclusive');
    expect(inconclusiveEval.document.usdHorizonChangePct).toBeNull();
  });

  it('recomputes personal and verified summaries idempotently with strict tier, metric, and horizon isolation', async () => {
    // 1) Admin creates verified outcomes for rev0 and rev1 (revised release supersedes rev0)
    await evaluateAndPersistVerifiedOutcome({
      forecastId: 'researcher_a__usd-nfp__2026-11',
      releaseId: 'usd-nfp__2026-11',
      horizon: '15m',
      snapshotId: 'usd-nfp__2026-11__DXY',
      evaluationAsOfUtcMs: RELEASE_UTC_MS + 5 * 3_600_000,
      confirmWrite: true,
    });

    // Revise release to rev1 with actual=240 (outside forecast range [195, 225])
    docs.set('economic_releases/usd-nfp__2026-11', {
      ...docs.get('economic_releases/usd-nfp__2026-11'),
      actualValue: 240,
      revisedFromValue: 215,
      revisionNumber: 1,
      releaseStatus: 'revised',
      latestRevisionId: 'rev-1',
    });

    await evaluateAndPersistVerifiedOutcome({
      forecastId: 'researcher_a__usd-nfp__2026-11',
      releaseId: 'usd-nfp__2026-11',
      horizon: '15m',
      snapshotId: 'usd-nfp__2026-11__DXY',
      evaluationAsOfUtcMs: RELEASE_UTC_MS + 6 * 3_600_000,
      confirmWrite: true,
    });

    // 2) Researcher creates personal evaluations (completely separate tier!)
    setResearcherUser('researcher_a', true);
    await evaluateAndPersistPersonalForecast({
      forecastId: 'researcher_a__usd-nfp__2026-11',
      releaseId: 'usd-nfp__2026-11',
      horizon: '15m',
      snapshotSource: 'personal',
      snapshotId: 'researcher_a__usd-nfp__2026-11__EURUSD',
      evaluationAsOfUtcMs: RELEASE_UTC_MS + 6 * 3_600_000,
      confirmWrite: true,
    });
    await evaluateAndPersistPersonalForecast({
      forecastId: 'researcher_a__usd-cpi-headline__2026-11',
      releaseId: 'usd-cpi-headline__2026-11',
      horizon: '30m',
      snapshotSource: 'shared',
      snapshotId: 'usd-cpi-headline__2026-11__DXY',
      evaluationAsOfUtcMs: RELEASE_UTC_MS + 6 * 3_600_000,
      confirmWrite: true,
    });

    // Recompute personal summaries (first run creates, second run updates idempotently)
    const pRun1 = await recomputePersonalAccuracySummaries({ confirmWrite: true });
    expect(pRun1.ok).toBe(true);
    if (!pRun1.ok) return;
    expect(pRun1.collection).toBe('personal_accuracy_summaries');
    expect(pRun1.summaries.every((s) => s.operation === 'created')).toBe(true);
    expect(
      pRun1.summaries.every(
        (s) => s.document.verificationTier === 'personal_unverified',
      ),
    ).toBe(true);

    // Verify economic_forecast vs usd_reaction vs horizon separation
    const pEconAll = pRun1.summaries.find(
      (s) => s.summaryId === 'personal__researcher_a__ALL_USD__economic_forecast',
    );
    const pUsd15m = pRun1.summaries.find(
      (s) => s.summaryId === 'personal__researcher_a__ALL_USD__usd_reaction__15m',
    );
    const pUsd30m = pRun1.summaries.find(
      (s) => s.summaryId === 'personal__researcher_a__ALL_USD__usd_reaction__30m',
    );
    expect(pEconAll?.document.totalEvaluated).toBe(2);
    expect(pEconAll?.document.correctCount).toBe(1);
    expect(pEconAll?.document.incorrectCount).toBe(1);
    expect(pEconAll?.document.accuracyRate).toBe(0.5);
    expect(pUsd15m?.document.totalEvaluated).toBe(1);
    expect(pUsd30m?.document.totalEvaluated).toBe(1);

    const pRun2 = await recomputePersonalAccuracySummaries({ confirmWrite: true });
    expect(pRun2.ok).toBe(true);
    if (!pRun2.ok) return;
    expect(pRun2.summaries.every((s) => s.operation === 'updated')).toBe(true);
    expect(
      pRun2.summaries.map((s) => s.document),
    ).toEqual(pRun1.summaries.map((s) => s.document));

    // Recompute verified summaries as admin -> rev1 supersedes rev0 (1 evaluated, 0/1 incorrect economic)
    setAdminUser();
    const vRun1 = await recomputeVerifiedAccuracySummaries({ confirmWrite: true });
    expect(vRun1.ok).toBe(true);
    if (!vRun1.ok) return;
    expect(vRun1.collection).toBe('verified_accuracy_summaries');
    const vEconAll = vRun1.summaries.find(
      (s) => s.summaryId === 'verified__shared__ALL_USD__economic_forecast',
    );
    expect(vEconAll?.document.totalEvaluated).toBe(1);
    expect(vEconAll?.document.incorrectCount).toBe(1);
    expect(vEconAll?.document.accuracyRate).toBe(0);

    // Read APIs return isolated tiers
    setResearcherUser('researcher_a', true);
    const readPersonalEvals = await fetchPersonalEvaluations();
    const readPersonalSums = await fetchPersonalAccuracySummaries();
    const readVerifiedOutcomes = await fetchVerifiedOutcomes();
    const readVerifiedSums = await fetchVerifiedAccuracySummaries();

    expect(readPersonalEvals.status).toBe('ready');
    expect(readPersonalSums.status).toBe('ready');
    expect(readVerifiedOutcomes.status).toBe('ready');
    expect(readVerifiedSums.status).toBe('ready');
  });

  it('rejects cross-tier contamination and reports partial summary failures explicitly without reporting success', async () => {
    setResearcherUser('researcher_a', true);
    await evaluateAndPersistPersonalForecast({
      forecastId: 'researcher_a__usd-nfp__2026-11',
      releaseId: 'usd-nfp__2026-11',
      horizon: '15m',
      snapshotSource: 'personal',
      snapshotId: 'researcher_a__usd-nfp__2026-11__EURUSD',
      evaluationAsOfUtcMs: RELEASE_UTC_MS + 30 * 60_000,
      confirmWrite: true,
    });

    // Simulate a failure on one summary document inside the atomic writeBatch:
    // none of the summary writes in the batch may persist.
    state.nextSetError = (path) => {
      if (path.endsWith('__usd_reaction__15m')) {
        const err = new Error('Simulated permission failure on 15m summary');
        (err as Error & { code: string }).code = 'permission-denied';
        return err;
      }
      return null;
    };

    const atomicFailRes = await recomputePersonalAccuracySummaries({
      confirmWrite: true,
    });
    expect(atomicFailRes.ok).toBe(false);
    if (!atomicFailRes.ok) {
      expect(atomicFailRes.committed).toBe(false);
      expect(atomicFailRes.partialSuccess).toBe(false);
      expect(atomicFailRes.reason).toBe('permission_denied');
      expect(atomicFailRes.committedCount).toBe(0);
      expect(atomicFailRes.failedCount).toBeGreaterThan(0);
    }
    expect(
      Array.from(docs.keys()).filter((k) =>
        k.startsWith('personal_accuracy_summaries/'),
      ),
    ).toEqual([]);

    // Corrupt cross-tier document injected into personal_evaluations triggers tier_isolation_violation
    state.nextSetError = null;
    docs.set('personal_evaluations/corrupt-tier-doc', {
      id: 'corrupt-tier-doc',
      ownerUid: 'researcher_a',
      forecastId: 'f1',
      releaseId: 'r1',
      snapshotSource: 'shared',
      snapshotId: null,
      indicatorId: 'usd-nfp',
      evaluationHorizon: '15m',
      economicOutcome: 'correct',
      usdReactionOutcome: 'correct',
      economicErrorAmount: 0,
      usdHorizonChangePct: 0,
      verificationTier: 'admin_verified',
      evaluationSource: 'admin_audit',
      evaluatedAt: MockTimestamp.fromMillis(RELEASE_UTC_MS),
      createdAt: MockTimestamp.fromMillis(RELEASE_UTC_MS),
      updatedAt: MockTimestamp.fromMillis(RELEASE_UTC_MS),
    });

    const tierCheck = await recomputePersonalAccuracySummaries({
      confirmWrite: true,
    });
    expect(tierCheck.ok).toBe(false);
    if (!tierCheck.ok) {
      expect(tierCheck.reason).toBe('tier_isolation_violation');
    }
  });

  it('handles evaluation server readback failures and offline errors cleanly', async () => {
    setAdminUser();
    state.nextReadbackOverride = (path) =>
      path.startsWith('verified_outcomes/') && docs.has(path)
        ? null
        : undefined;

    const readbackMissing = await evaluateAndPersistVerifiedOutcome({
      forecastId: 'researcher_a__usd-nfp__2026-11',
      releaseId: 'usd-nfp__2026-11',
      horizon: '15m',
      snapshotId: 'usd-nfp__2026-11__DXY',
      evaluationAsOfUtcMs: RELEASE_UTC_MS + 30 * 60_000,
      confirmWrite: true,
    });
    expect(readbackMissing.ok).toBe(false);
    if (!readbackMissing.ok) {
      expect(readbackMissing.committed).toBe('unverified');
      expect(readbackMissing.reason).toBe('verification_failed');
    }

    // Offline network failure during evaluation
    docs.clear();
    seedCoreFixtures();
    state.nextReadbackOverride = null;
    const offlineErr = new Error('the client is offline');
    (offlineErr as Error & { code: string }).code = 'unavailable';
    state.nextSetError = offlineErr;

    const offlineEval = await evaluateAndPersistVerifiedOutcome({
      forecastId: 'researcher_a__usd-nfp__2026-11',
      releaseId: 'usd-nfp__2026-11',
      horizon: '30m',
      snapshotId: 'usd-nfp__2026-11__DXY',
      evaluationAsOfUtcMs: RELEASE_UTC_MS + 40 * 60_000,
      confirmWrite: true,
    });
    expect(offlineEval.ok).toBe(false);
    if (!offlineEval.ok) {
      expect(offlineEval.committed).toBe(false);
      expect(offlineEval.reason).toBe('firestore_unavailable');
    }
  });

  it('creates personal evaluations without pre-write getDocFromServer, detects duplicates without overwriting, and preserves verified_outcomes check', async () => {
    setResearcherUser('researcher_a', true);
    state.callLog = [];

    const firstPersonal = await evaluateAndPersistPersonalForecast({
      forecastId: 'researcher_a__usd-nfp__2026-11',
      releaseId: 'usd-nfp__2026-11',
      horizon: '15m',
      snapshotSource: 'personal',
      snapshotId: 'researcher_a__usd-nfp__2026-11__EURUSD',
      evaluationAsOfUtcMs: RELEASE_UTC_MS + 30 * 60_000,
      confirmWrite: true,
    });
    expect(firstPersonal.ok).toBe(true);
    if (!firstPersonal.ok) return;

    const evalPath =
      'personal_evaluations/researcher_a__usd-nfp__2026-11__rev0__15m';
    expect(state.callLog).toEqual([
      'getDocsFromServer:pre_release_forecasts',
      'getDocFromServer:economic_releases/usd-nfp__2026-11',
      'getDocsFromServer:personal_market_snapshots',
      'getDocsFromServer:personal_evaluations',
      `setDoc:${evalPath}`,
      `getDocFromServer:${evalPath}`,
    ]);

    const existingEval = { ...docs.get(evalPath) };
    state.callLog = [];
    const setCallsBeforeDup = mockSetDoc.mock.calls.length;
    const dupPersonal = await evaluateAndPersistPersonalForecast({
      forecastId: 'researcher_a__usd-nfp__2026-11',
      releaseId: 'usd-nfp__2026-11',
      horizon: '15m',
      snapshotSource: 'personal',
      snapshotId: 'researcher_a__usd-nfp__2026-11__EURUSD',
      evaluationAsOfUtcMs: RELEASE_UTC_MS + 30 * 60_000,
      confirmWrite: true,
    });
    expect(dupPersonal.ok).toBe(false);
    if (!dupPersonal.ok) {
      expect(dupPersonal.committed).toBe(false);
      expect(dupPersonal.reason).toBe('duplicate_evaluation');
    }
    expect(mockSetDoc).toHaveBeenCalledTimes(setCallsBeforeDup);
    expect(docs.get(evalPath)).toEqual(existingEval);

    // Verified outcomes retain their existing pre-write getDocFromServer check
    setAdminUser();
    state.callLog = [];
    const verifiedRes = await evaluateAndPersistVerifiedOutcome({
      forecastId: 'researcher_a__usd-nfp__2026-11',
      releaseId: 'usd-nfp__2026-11',
      horizon: '15m',
      snapshotId: 'usd-nfp__2026-11__DXY',
      evaluationAsOfUtcMs: RELEASE_UTC_MS + 30 * 60_000,
      confirmWrite: true,
    });
    expect(verifiedRes.ok).toBe(true);
    const verifiedPath =
      'verified_outcomes/researcher_a__usd-nfp__2026-11__rev0__15m';
    expect(state.callLog).toEqual([
      'getDocFromServer:pre_release_forecasts/researcher_a__usd-nfp__2026-11',
      'getDocFromServer:economic_releases/usd-nfp__2026-11',
      'getDocFromServer:shared_market_snapshots/usd-nfp__2026-11__DXY',
      `getDocFromServer:${verifiedPath}`,
      `setDoc:${verifiedPath}`,
      `getDocFromServer:${verifiedPath}`,
    ]);
  });

  it('handles mixed existing and new personal accuracy summary buckets via single up-front list query and aborts before writing if initial query fails', async () => {
    setResearcherUser('researcher_a', true);

    // Step 1: Persist evaluation only for NFP (15m) -> recompute creates initial summary buckets
    await evaluateAndPersistPersonalForecast({
      forecastId: 'researcher_a__usd-nfp__2026-11',
      releaseId: 'usd-nfp__2026-11',
      horizon: '15m',
      snapshotSource: 'personal',
      snapshotId: 'researcher_a__usd-nfp__2026-11__EURUSD',
      evaluationAsOfUtcMs: RELEASE_UTC_MS + 30 * 60_000,
      confirmWrite: true,
    });

    state.callLog = [];
    const run1 = await recomputePersonalAccuracySummaries({ confirmWrite: true });
    expect(run1.ok).toBe(true);
    if (!run1.ok) return;
    expect(run1.summaries.every((s) => s.operation === 'created')).toBe(true);
    expect(
      state.callLog.filter((c) => c === 'getDocsFromServer:personal_accuracy_summaries'),
    ).toHaveLength(1);
    expect(
      state.callLog.some(
        (c) =>
          c.startsWith('getDocFromServer:personal_accuracy_summaries/') &&
          state.callLog.indexOf(c) <
            state.callLog.findIndex((x) => x.startsWith('batchCommit:')),
      ),
    ).toBe(false);

    // Step 2: Add a new CPI (30m) evaluation -> recompute updates existing buckets and creates new CPI/30m buckets
    await evaluateAndPersistPersonalForecast({
      forecastId: 'researcher_a__usd-cpi-headline__2026-11',
      releaseId: 'usd-cpi-headline__2026-11',
      horizon: '30m',
      snapshotSource: 'shared',
      snapshotId: 'usd-cpi-headline__2026-11__DXY',
      evaluationAsOfUtcMs: RELEASE_UTC_MS + 45 * 60_000,
      confirmWrite: true,
    });

    state.callLog = [];
    const run2 = await recomputePersonalAccuracySummaries({ confirmWrite: true });
    expect(run2.ok).toBe(true);
    if (!run2.ok) return;

    const allUsdEcon = run2.summaries.find(
      (s) => s.summaryId === 'personal__researcher_a__ALL_USD__economic_forecast',
    );
    const nfpEcon = run2.summaries.find(
      (s) => s.summaryId === 'personal__researcher_a__usd-nfp__economic_forecast',
    );
    const cpiEcon = run2.summaries.find(
      (s) =>
        s.summaryId ===
        'personal__researcher_a__usd-cpi-headline__economic_forecast',
    );
    const allUsd30m = run2.summaries.find(
      (s) => s.summaryId === 'personal__researcher_a__ALL_USD__usd_reaction__30m',
    );

    expect(allUsdEcon?.operation).toBe('updated');
    expect(allUsdEcon?.document.totalEvaluated).toBe(2);
    expect(nfpEcon?.operation).toBe('updated');
    expect(cpiEcon?.operation).toBe('created');
    expect(allUsd30m?.operation).toBe('created');
    expect(
      state.callLog.filter((c) => c === 'getDocsFromServer:personal_accuracy_summaries'),
    ).toHaveLength(1);
    expect(
      state.callLog.some((c) =>
        c.startsWith('batchSet:personal_accuracy_summaries/personal__researcher_a__usd-cpi-headline__economic_forecast'),
      ),
    ).toBe(true);
    expect(
      state.callLog.some((c) =>
        c.startsWith('batchUpdate:personal_accuracy_summaries/personal__researcher_a__ALL_USD__economic_forecast'),
      ),
    ).toBe(true);
    expect(
      state.callLog.filter((c) => c.startsWith('batchCommit:')),
    ).toHaveLength(1);

    // Step 3: If initial personal_accuracy_summaries list query fails, abort before any writeBatch commit
    const batchCommitsBeforeAbort = state.batchCommitCount;
    const origGetDocsImpl = mockGetDocsFromServer.getMockImplementation();
    let getDocsCount = 0;
    mockGetDocsFromServer.mockImplementation(async (q: MockQueryRef) => {
      getDocsCount += 1;
      if (
        getDocsCount === 2 &&
        q.collectionPath === 'personal_accuracy_summaries'
      ) {
        const permErr = new Error('Missing or insufficient permissions.');
        (permErr as Error & { code: string }).code = 'permission-denied';
        throw permErr;
      }
      if (origGetDocsImpl) {
        return origGetDocsImpl(q);
      }
      return { docs: [] };
    });

    const abortedRun = await recomputePersonalAccuracySummaries({
      confirmWrite: true,
    });
    expect(abortedRun.ok).toBe(false);
    if (!abortedRun.ok) {
      expect(abortedRun.committed).toBe(false);
      expect(abortedRun.partialSuccess).toBe(false);
      expect(abortedRun.reason).toBe('permission_denied');
      expect(abortedRun.committedCount).toBe(0);
    }
    expect(state.batchCommitCount).toBe(batchCommitsBeforeAbort);
  });

  it('uses ownerUid queries for personal forecast and personal snapshot reference reads without exposing foreign or missing docs', async () => {
    setResearcherUser('researcher_b', true);

    // 1. Missing personal forecast returns not_found without pre_release_forecasts getDocFromServer or setDoc
    state.callLog = [];
    vi.clearAllMocks();
    const missingForecast = await evaluateAndPersistPersonalForecast({
      forecastId: 'researcher_b__usd-nfp__2099-01',
      releaseId: 'usd-nfp__2026-11',
      horizon: '15m',
      snapshotSource: 'shared',
      snapshotId: 'usd-nfp__2026-11__DXY',
      evaluationAsOfUtcMs: RELEASE_UTC_MS + 30 * 60_000,
      confirmWrite: true,
    });
    expect(missingForecast.ok).toBe(false);
    if (!missingForecast.ok) {
      expect(missingForecast.committed).toBe(false);
      expect(missingForecast.reason).toBe('not_found');
    }
    expect(state.callLog).toEqual(['getDocsFromServer:pre_release_forecasts']);
    expect(mockSetDoc).not.toHaveBeenCalled();

    // 2. Foreign forecast returns not_found without getDocFromServer; forged ownerUid triggers ownership_mismatch
    state.callLog = [];
    vi.clearAllMocks();
    const foreignForecast = await evaluateAndPersistPersonalForecast({
      forecastId: 'researcher_a__usd-nfp__2026-11',
      releaseId: 'usd-nfp__2026-11',
      horizon: '15m',
      snapshotSource: 'shared',
      snapshotId: 'usd-nfp__2026-11__DXY',
      evaluationAsOfUtcMs: RELEASE_UTC_MS + 30 * 60_000,
      confirmWrite: true,
    });
    expect(foreignForecast.ok).toBe(false);
    if (!foreignForecast.ok) {
      expect(foreignForecast.committed).toBe(false);
      expect(foreignForecast.reason).toBe('not_found');
    }
    expect(
      state.callLog.some((c) => c.startsWith('getDocFromServer:pre_release_forecasts/')),
    ).toBe(false);
    expect(mockSetDoc).not.toHaveBeenCalled();

    state.nextGetDocsOverride = (col) =>
      col === 'pre_release_forecasts'
        ? [
            {
              id: 'researcher_a__usd-nfp__2026-11',
              data: () => ({
                ...docs.get('pre_release_forecasts/researcher_a__usd-nfp__2026-11')!,
              }),
            },
          ]
        : null;
    const forgedForecast = await evaluateAndPersistPersonalForecast({
      forecastId: 'researcher_a__usd-nfp__2026-11',
      releaseId: 'usd-nfp__2026-11',
      horizon: '15m',
      snapshotSource: 'shared',
      snapshotId: 'usd-nfp__2026-11__DXY',
      evaluationAsOfUtcMs: RELEASE_UTC_MS + 30 * 60_000,
      confirmWrite: true,
    });
    state.nextGetDocsOverride = null;
    expect(forgedForecast.ok).toBe(false);
    if (!forgedForecast.ok) {
      expect(forgedForecast.reason).toBe('ownership_mismatch');
    }
    expect(mockSetDoc).not.toHaveBeenCalled();

    // 3. Missing or foreign personal snapshot returns snapshot_not_found without personal_market_snapshots getDocFromServer or setDoc
    setResearcherUser('researcher_a', true);
    state.callLog = [];
    vi.clearAllMocks();
    const missingPersonalSnap = await evaluateAndPersistPersonalForecast({
      forecastId: 'researcher_a__usd-nfp__2026-11',
      releaseId: 'usd-nfp__2026-11',
      horizon: '15m',
      snapshotSource: 'personal',
      snapshotId: 'researcher_a__usd-nfp__2099-01__EURUSD',
      evaluationAsOfUtcMs: RELEASE_UTC_MS + 30 * 60_000,
      confirmWrite: true,
    });
    expect(missingPersonalSnap.ok).toBe(false);
    if (!missingPersonalSnap.ok) {
      expect(missingPersonalSnap.committed).toBe(false);
      expect(missingPersonalSnap.reason).toBe('snapshot_not_found');
    }
    expect(state.callLog).toEqual([
      'getDocsFromServer:pre_release_forecasts',
      'getDocFromServer:economic_releases/usd-nfp__2026-11',
      'getDocsFromServer:personal_market_snapshots',
    ]);
    expect(mockSetDoc).not.toHaveBeenCalled();

    // Foreign personal snapshot belonging to researcher_b is excluded cleanly with snapshot_not_found
    docs.set('personal_market_snapshots/researcher_b__usd-nfp__2026-11__GBPUSD', {
      ...docs.get('personal_market_snapshots/researcher_a__usd-nfp__2026-11__EURUSD')!,
      id: 'researcher_b__usd-nfp__2026-11__GBPUSD',
      ownerUid: 'researcher_b',
      pairSymbol: 'GBPUSD',
    });
    state.callLog = [];
    vi.clearAllMocks();
    const foreignPersonalSnap = await evaluateAndPersistPersonalForecast({
      forecastId: 'researcher_a__usd-nfp__2026-11',
      releaseId: 'usd-nfp__2026-11',
      horizon: '15m',
      snapshotSource: 'personal',
      snapshotId: 'researcher_b__usd-nfp__2026-11__GBPUSD',
      evaluationAsOfUtcMs: RELEASE_UTC_MS + 30 * 60_000,
      confirmWrite: true,
    });
    expect(foreignPersonalSnap.ok).toBe(false);
    if (!foreignPersonalSnap.ok) {
      expect(foreignPersonalSnap.committed).toBe(false);
      expect(foreignPersonalSnap.reason).toBe('snapshot_not_found');
    }
    expect(
      state.callLog.some((c) =>
        c.startsWith('getDocFromServer:personal_market_snapshots/'),
      ),
    ).toBe(false);
    expect(mockSetDoc).not.toHaveBeenCalled();

    // Defense-in-depth: forged ownerUid on personal snapshot query is rejected with ownership_mismatch
    state.nextGetDocsOverride = (col) =>
      col === 'personal_market_snapshots'
        ? [
            {
              id: 'researcher_b__usd-nfp__2026-11__GBPUSD',
              data: () => ({
                ...docs.get(
                  'personal_market_snapshots/researcher_b__usd-nfp__2026-11__GBPUSD',
                )!,
              }),
            },
          ]
        : null;
    const forgedPersonalSnap = await evaluateAndPersistPersonalForecast({
      forecastId: 'researcher_a__usd-nfp__2026-11',
      releaseId: 'usd-nfp__2026-11',
      horizon: '15m',
      snapshotSource: 'personal',
      snapshotId: 'researcher_b__usd-nfp__2026-11__GBPUSD',
      evaluationAsOfUtcMs: RELEASE_UTC_MS + 30 * 60_000,
      confirmWrite: true,
    });
    state.nextGetDocsOverride = null;
    expect(forgedPersonalSnap.ok).toBe(false);
    if (!forgedPersonalSnap.ok) {
      expect(forgedPersonalSnap.reason).toBe('ownership_mismatch');
    }
    expect(mockSetDoc).not.toHaveBeenCalled();

    // 4. Shared snapshot reference read still uses getDocFromServer and returns snapshot_not_found when missing
    state.callLog = [];
    vi.clearAllMocks();
    const missingSharedSnap = await evaluateAndPersistPersonalForecast({
      forecastId: 'researcher_a__usd-nfp__2026-11',
      releaseId: 'usd-nfp__2026-11',
      horizon: '15m',
      snapshotSource: 'shared',
      snapshotId: 'usd-nfp__2099-01__DXY',
      evaluationAsOfUtcMs: RELEASE_UTC_MS + 30 * 60_000,
      confirmWrite: true,
    });
    expect(missingSharedSnap.ok).toBe(false);
    if (!missingSharedSnap.ok) {
      expect(missingSharedSnap.reason).toBe('snapshot_not_found');
    }
    expect(state.callLog).toEqual([
      'getDocsFromServer:pre_release_forecasts',
      'getDocFromServer:economic_releases/usd-nfp__2026-11',
      'getDocFromServer:shared_market_snapshots/usd-nfp__2099-01__DXY',
    ]);
  });

  it('rejects future caller-supplied evaluationAsOfUtcMs, invalid scoring parameters, and prevents backdated snapshots from bypassing horizon timing', async () => {
    setResearcherUser('researcher_a', true);
    vi.clearAllMocks();

    // 1. Direct call attempting to pass a future evaluationAsOfUtcMs is rejected immediately
    const futureAsOfAttempt = await evaluateAndPersistPersonalForecast({
      forecastId: 'researcher_a__usd-nfp__2026-11',
      releaseId: 'usd-nfp__2026-11',
      horizon: '4h',
      snapshotSource: 'shared',
      snapshotId: 'usd-nfp__2026-11__DXY',
      evaluationAsOfUtcMs: Date.now() + 5 * 3_600_000,
      confirmWrite: true,
    });
    expect(futureAsOfAttempt.ok).toBe(false);
    if (!futureAsOfAttempt.ok) {
      expect(futureAsOfAttempt.committed).toBe(false);
      expect(futureAsOfAttempt.reason).toBe('validation_error');
    }
    expect(mockSetDoc).not.toHaveBeenCalled();

    // 2. Invalid negative tolerance is rejected with validation_error instead of throwing
    const badToleranceAttempt = await evaluateAndPersistPersonalForecast({
      forecastId: 'researcher_a__usd-nfp__2026-11',
      releaseId: 'usd-nfp__2026-11',
      horizon: '15m',
      snapshotSource: 'shared',
      snapshotId: 'usd-nfp__2026-11__DXY',
      evaluationAsOfUtcMs: RELEASE_UTC_MS + 30 * 60_000,
      economicPointTolerance: -1,
      confirmWrite: true,
    });
    expect(badToleranceAttempt.ok).toBe(false);
    if (!badToleranceAttempt.ok) {
      expect(badToleranceAttempt.reason).toBe('validation_error');
    }
    expect(mockSetDoc).not.toHaveBeenCalled();

    // 3. Backdated personal snapshot cannot claim 4h elapsed before release scheduled time + 4h
    const liveReleaseMs = Date.now() - 10 * 60_000; // released 10 minutes ago
    const liveReleaseId = 'usd-nfp__2026-12-live';
    const liveForecastId = 'researcher_a__usd-nfp__2026-12-live';
    const backdatedPersonalSnapId = 'researcher_a__usd-nfp__2026-12-live__EURUSD';
    docs.set(`economic_releases/${liveReleaseId}`, {
      id: liveReleaseId,
      indicatorId: 'usd-nfp',
      indicatorCode: 'NFP',
      referencePeriod: '2026-12-live',
      scheduledReleaseUtc: MockTimestamp.fromMillis(liveReleaseMs),
      sourcePublishedUtc: MockTimestamp.fromMillis(liveReleaseMs),
      collectedUtc: MockTimestamp.fromMillis(liveReleaseMs + 5_000),
      actualValue: 220,
      revisedFromValue: null,
      revisionNumber: 0,
      latestRevisionId: null,
      unitLabel: 'Thousands',
      releaseStatus: 'released',
      sourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
      createdAt: MockTimestamp.fromMillis(liveReleaseMs - 86_400_000),
      updatedAt: MockTimestamp.fromMillis(liveReleaseMs + 5_000),
    });
    docs.set(`pre_release_forecasts/${liveForecastId}`, {
      id: liveForecastId,
      ownerUid: 'researcher_a',
      indicatorId: 'usd-nfp',
      releaseId: liveReleaseId,
      referencePeriod: '2026-12-live',
      forecastValue: 210,
      forecastRangeLow: 195,
      forecastRangeHigh: 225,
      economicBias: 'above_consensus',
      usdDirectionPrediction: 'bullish',
      usdPairScope: 'EURUSD',
      confidenceNote: 'Live release test.',
      lockState: 'locked',
      createdAt: MockTimestamp.fromMillis(liveReleaseMs - 60_000),
      updatedAt: MockTimestamp.fromMillis(liveReleaseMs - 30_000),
      lockedAt: MockTimestamp.fromMillis(liveReleaseMs - 30_000),
    });
    docs.set(`personal_market_snapshots/${backdatedPersonalSnapId}`, {
      id: backdatedPersonalSnapId,
      ownerUid: 'researcher_a',
      releaseId: liveReleaseId,
      indicatorId: 'usd-nfp',
      pairSymbol: 'EURUSD',
      verificationStatus: 'personal_unverified',
      sourceName: 'Manual Feed',
      sourceUrl: 'https://example.org/eurusd-live',
      releaseTimestampUtc: MockTimestamp.fromMillis(RELEASE_UTC_MS), // artificially backdated
      collectedUtc: MockTimestamp.fromMillis(liveReleaseMs),
      priceAtRelease: 1.08,
      priceAt15m: 1.07,
      priceAt30m: 1.07,
      priceAt1h: 1.07,
      priceAt4h: 1.07,
      createdAt: MockTimestamp.fromMillis(liveReleaseMs),
      updatedAt: MockTimestamp.fromMillis(liveReleaseMs),
    });

    const backdatedRes = await evaluateAndPersistPersonalForecast({
      forecastId: liveForecastId,
      releaseId: liveReleaseId,
      horizon: '4h',
      snapshotSource: 'personal',
      snapshotId: backdatedPersonalSnapId,
      confirmWrite: true,
    });
    expect(backdatedRes.ok).toBe(true);
    if (!backdatedRes.ok) return;
    expect(backdatedRes.document.usdReactionOutcome).toBe('pending');
    expect(backdatedRes.document.usdHorizonChangePct).toBeNull();
  });

  it('excludes malformed, arbitrary-ID, and doc-key-mismatched records during recomputePersonalAccuracySummaries without replacing legitimate evaluations', async () => {
    setResearcherUser('researcher_a', true);

    // Persist a legitimate personal evaluation at rev0 and ensure forged or mismatched records cannot supersede it.
    const validEval = await evaluateAndPersistPersonalForecast({
      forecastId: 'researcher_a__usd-cpi-headline__2026-11',
      releaseId: 'usd-cpi-headline__2026-11',
      horizon: '15m',
      snapshotSource: 'shared',
      snapshotId: 'usd-cpi-headline__2026-11__DXY',
      evaluationAsOfUtcMs: RELEASE_UTC_MS + 30 * 60_000,
      confirmWrite: true,
    });
    expect(validEval.ok).toBe(true);
    if (!validEval.ok) return;

    const baseDoc = { ...docs.get(`personal_evaluations/${validEval.evaluationId}`)! };

    // 1. Doc with arbitrary key + spoofed canonical payload.id claiming rev99 correct
    docs.set('personal_evaluations/arbitrary-key-spoof', {
      ...baseDoc,
      id: 'researcher_a__usd-cpi-headline__2026-11__rev99__15m',
      economicOutcome: 'correct',
      usdReactionOutcome: 'correct',
    });

    // 2. Doc with forged __rev99__ ID belonging to another forecastId
    docs.set('personal_evaluations/other_forecast__rev99__15m', {
      ...baseDoc,
      id: 'other_forecast__rev99__15m',
      economicOutcome: 'correct',
      usdReactionOutcome: 'correct',
    });

    // 3. Doc with horizon mismatch between ID (__4h) and record (15m)
    docs.set('personal_evaluations/researcher_a__usd-cpi-headline__2026-11__rev99__4h', {
      ...baseDoc,
      id: 'researcher_a__usd-cpi-headline__2026-11__rev99__4h',
      economicOutcome: 'correct',
      usdReactionOutcome: 'correct',
    });

    const recompute = await recomputePersonalAccuracySummaries({ confirmWrite: true });
    expect(recompute.ok).toBe(true);
    if (!recompute.ok) return;

    const cpiEcon = recompute.summaries.find(
      (s) =>
        s.summaryId ===
        'personal__researcher_a__usd-cpi-headline__economic_forecast',
    );
    expect(cpiEcon?.document.totalEvaluated).toBe(1);
    expect(cpiEcon?.document.correctCount).toBe(
      validEval.document.economicOutcome === 'correct' ? 1 : 0,
    );
    expect(cpiEcon?.document.incorrectCount).toBe(
      validEval.document.economicOutcome === 'incorrect' ? 1 : 0,
    );
  });

  it('rejects missing rawData.id in fetchPersonalEvaluations and recomputePersonalAccuracySummaries and exposes separate diagnostics counts', async () => {
    setResearcherUser('researcher_a', true);

    const validEval = await evaluateAndPersistPersonalForecast({
      forecastId: 'researcher_a__usd-cpi-headline__2026-11',
      releaseId: 'usd-cpi-headline__2026-11',
      horizon: '15m',
      snapshotSource: 'shared',
      snapshotId: 'usd-cpi-headline__2026-11__DXY',
      evaluationAsOfUtcMs: RELEASE_UTC_MS + 30 * 60_000,
      confirmWrite: true,
    });
    expect(validEval.ok).toBe(true);
    if (!validEval.ok) return;

    const validDoc = { ...docs.get(`personal_evaluations/${validEval.evaluationId}`)! };

    // Inject document whose raw payload is missing `id`
    const missingIdKey = 'researcher_a__usd-nfp__2026-11__rev0__15m';
    const docWithoutId: Record<string, unknown> = { ...validDoc, forecastId: 'researcher_a__usd-nfp__2026-11', indicatorId: 'usd-nfp' };
    delete docWithoutId.id;
    docs.set(`personal_evaluations/${missingIdKey}`, docWithoutId);

    // Inject document with mismatched id
    docs.set('personal_evaluations/wrong-key-doc', {
      ...validDoc,
      id: 'researcher_a__usd-nfp__2026-11__rev9__15m',
      economicOutcome: 'correct',
      usdReactionOutcome: 'correct',
    });

    const fetched = await fetchPersonalEvaluations();
    expect(fetched.status).toBe('ready');
    if (fetched.status === 'ready') {
      expect(fetched.data).toHaveLength(1);
      expect(fetched.data[0].id).toBe(validEval.evaluationId);
      expect(fetched.excludedMalformedCount).toBe(2);
      expect(fetched.excludedMalformedIds).toEqual(
        expect.arrayContaining([missingIdKey, 'wrong-key-doc']),
      );
    }

    const recompute = await recomputePersonalAccuracySummaries({
      confirmWrite: true,
      revisionPolicy: 'latest_revision',
    });
    expect(recompute.ok).toBe(true);
    if (!recompute.ok) return;
    expect(recompute.sourceEvaluationCount).toBe(3);
    expect(recompute.validEvaluationCount).toBe(1);
    expect(recompute.economicAggregatedCount).toBe(1);
    expect(recompute.usdAggregatedCount).toBe(1);
    expect(recompute.skippedMalformedCount).toBe(2);
    expect(recompute.skippedMalformedIds).toEqual(
      expect.arrayContaining([missingIdKey, 'wrong-key-doc']),
    );
    expect(recompute.excludedEvaluationCount).toBe(2);
  });

  it('detects and zeroes stale personal summary buckets when switching revision policies or when evaluations become empty without deleting immutable records', async () => {
    setResearcherUser('researcher_a', true);

    // Revise NFP release to rev1 and persist a rev1-only evaluation
    docs.set('economic_releases/usd-nfp__2026-11', {
      ...docs.get('economic_releases/usd-nfp__2026-11')!,
      actualValue: 215,
      revisedFromValue: 205,
      revisionNumber: 1,
      releaseStatus: 'revised',
      latestRevisionId: 'rev-1',
    });

    const rev1Eval = await evaluateAndPersistPersonalForecast({
      forecastId: 'researcher_a__usd-nfp__2026-11',
      releaseId: 'usd-nfp__2026-11',
      horizon: '15m',
      snapshotSource: 'personal',
      snapshotId: 'researcher_a__usd-nfp__2026-11__EURUSD',
      evaluationAsOfUtcMs: RELEASE_UTC_MS + 30 * 60_000,
      confirmWrite: true,
    });
    expect(rev1Eval.ok).toBe(true);
    if (!rev1Eval.ok) return;

    // 1. Recompute under latest_revision creates non-zero buckets
    const latestRun = await recomputePersonalAccuracySummaries({
      confirmWrite: true,
      revisionPolicy: 'latest_revision',
    });
    expect(latestRun.ok).toBe(true);
    if (!latestRun.ok) return;
    expect(latestRun.summaryCount).toBeGreaterThan(0);

    const nfpSummaryPath =
      'personal_accuracy_summaries/personal__researcher_a__usd-nfp__economic_forecast';
    expect(docs.get(nfpSummaryPath)?.totalEvaluated).toBe(1);
    expect(docs.get(nfpSummaryPath)?.accuracyRate).toBe(1);

    // 2. Switch to initial_release_only -> rev1 is excluded, leaving stale non-zero summaries that must be detected & zeroed
    state.callLog = [];
    const initialOnlyRun = await recomputePersonalAccuracySummaries({
      confirmWrite: true,
      revisionPolicy: 'initial_release_only',
    });
    expect(initialOnlyRun.ok).toBe(true);
    if (!initialOnlyRun.ok) return;

    expect(initialOnlyRun.status).toBe('empty');
    expect(initialOnlyRun.summaryCount).toBe(0);
    expect(initialOnlyRun.economicAggregatedCount).toBe(0);
    expect(initialOnlyRun.skippedByRevisionPolicyCount).toBe(1);
    expect(initialOnlyRun.excludedEvaluationCount).toBe(1);
    expect(initialOnlyRun.staleSummaryIds).toContain(
      'personal__researcher_a__usd-nfp__economic_forecast',
    );
    expect(initialOnlyRun.zeroedStaleSummaryIds).toContain(
      'personal__researcher_a__usd-nfp__economic_forecast',
    );
    // Single list query on personal_accuracy_summaries
    expect(
      state.callLog.filter((c) => c === 'getDocsFromServer:personal_accuracy_summaries'),
    ).toHaveLength(1);
    // Stale doc is zeroed cleanly with null accuracyRate
    expect(docs.get(nfpSummaryPath)?.totalEvaluated).toBe(0);
    expect(docs.get(nfpSummaryPath)?.correctCount).toBe(0);
    expect(docs.get(nfpSummaryPath)?.incorrectCount).toBe(0);
    expect(docs.get(nfpSummaryPath)?.inconclusiveCount).toBe(0);
    expect(docs.get(nfpSummaryPath)?.accuracyRate).toBeNull();
    // Immutable evaluation record was NOT deleted
    expect(docs.has(`personal_evaluations/${rev1Eval.evaluationId}`)).toBe(true);

    // 3. Re-running when stale buckets are already zeroed reports staleSummaryIds but does not redundantly update
    state.callLog = [];
    const secondEmptyRun = await recomputePersonalAccuracySummaries({
      confirmWrite: true,
      revisionPolicy: 'initial_release_only',
    });
    expect(secondEmptyRun.ok).toBe(true);
    if (!secondEmptyRun.ok) return;
    expect(secondEmptyRun.staleSummaryIds).toContain(
      'personal__researcher_a__usd-nfp__economic_forecast',
    );
    expect(secondEmptyRun.zeroedStaleSummaryIds).toEqual([]);
    expect(
      state.callLog.some((c) => c.startsWith('batchUpdate:personal_accuracy_summaries/')),
    ).toBe(false);
  });

  it('zeroes stale personal summary documents on a completely empty personal_evaluations set', async () => {
    setResearcherUser('researcher_a', true);
    const staleId = 'personal__researcher_a__usd-nfp__economic_forecast';
    docs.set(`personal_accuracy_summaries/${staleId}`, {
      id: staleId,
      ownerUid: 'researcher_a',
      indicatorScope: 'usd-nfp',
      metricScope: 'economic_forecast',
      verificationTier: 'personal_unverified',
      totalEvaluated: 4,
      correctCount: 4,
      incorrectCount: 0,
      inconclusiveCount: 0,
      accuracyRate: 1,
      lastComputedUtc: MockTimestamp.fromMillis(RELEASE_UTC_MS),
      updatedAt: MockTimestamp.fromMillis(RELEASE_UTC_MS),
    });

    const emptyRun = await recomputePersonalAccuracySummaries({ confirmWrite: true });
    expect(emptyRun.ok).toBe(true);
    if (!emptyRun.ok) return;
    expect(emptyRun.status).toBe('empty');
    expect(emptyRun.staleSummaryIds).toEqual([staleId]);
    expect(emptyRun.zeroedStaleSummaryIds).toEqual([staleId]);
    expect(docs.get(`personal_accuracy_summaries/${staleId}`)?.totalEvaluated).toBe(0);
    expect(docs.get(`personal_accuracy_summaries/${staleId}`)?.accuracyRate).toBeNull();
  });

  it('excludes aggregation-stage malformed canonical IDs from validEvaluationCount without double-counting', async () => {
    setResearcherUser('researcher_a', true);

    const validEval = await evaluateAndPersistPersonalForecast({
      forecastId: 'researcher_a__usd-cpi-headline__2026-11',
      releaseId: 'usd-cpi-headline__2026-11',
      horizon: '15m',
      snapshotSource: 'shared',
      snapshotId: 'usd-cpi-headline__2026-11__DXY',
      evaluationAsOfUtcMs: RELEASE_UTC_MS + 30 * 60_000,
      confirmWrite: true,
    });
    expect(validEval.ok).toBe(true);
    if (!validEval.ok) return;

    const validDoc = { ...docs.get(`personal_evaluations/${validEval.evaluationId}`)! };

    // 1. Doc key matches raw.id, so it passes hasMatchingDocId, but ID itself is non-canonical/malformed
    const arbitraryMatchingId = 'arbitrary-noncanonical-id';
    docs.set(`personal_evaluations/${arbitraryMatchingId}`, {
      ...validDoc,
      id: arbitraryMatchingId,
      economicOutcome: 'correct',
      usdReactionOutcome: 'correct',
    });

    // 2. Doc key matches raw.id, but ID references wrong forecastId (forged rev99)
    const forgedRevId = 'other_forecast__rev99__15m';
    docs.set(`personal_evaluations/${forgedRevId}`, {
      ...validDoc,
      id: forgedRevId,
      economicOutcome: 'correct',
      usdReactionOutcome: 'correct',
    });

    // 3. Doc key mismatches raw.id (caught earlier by hasMatchingDocId)
    docs.set('personal_evaluations/mismatch-key', {
      ...validDoc,
      id: 'researcher_a__usd-cpi-headline__2026-11__rev77__15m',
      economicOutcome: 'correct',
      usdReactionOutcome: 'correct',
    });

    const recompute = await recomputePersonalAccuracySummaries({
      confirmWrite: true,
      revisionPolicy: 'latest_revision',
    });
    expect(recompute.ok).toBe(true);
    if (!recompute.ok) return;

    expect(recompute.sourceEvaluationCount).toBe(4);
    expect(recompute.validEvaluationCount).toBe(1);
    expect(recompute.economicAggregatedCount).toBe(1);
    expect(recompute.usdAggregatedCount).toBe(1);
    expect(recompute.skippedMalformedCount).toBe(3);
    expect(recompute.excludedEvaluationCount).toBe(3);
    expect(recompute.skippedMalformedIds).toEqual(
      expect.arrayContaining([
        'mismatch-key',
        arbitraryMatchingId,
        forgedRevId,
      ]),
    );
  });

  it('rejects cached personal accuracy summaries with missing or mismatched raw.id in fetchPersonalAccuracySummaries', async () => {
    setResearcherUser('researcher_a', true);

    const validId = 'personal__researcher_a__usd-nfp__economic_forecast';
    const mismatchedKey = 'personal__researcher_a__usd-cpi-core__economic_forecast';
    const missingIdKey = 'personal__researcher_a__usd-ppi-core__economic_forecast';
    const baseSummary = {
      ownerUid: 'researcher_a',
      indicatorScope: 'usd-nfp',
      metricScope: 'economic_forecast',
      verificationTier: 'personal_unverified',
      totalEvaluated: 1,
      correctCount: 1,
      incorrectCount: 0,
      inconclusiveCount: 0,
      accuracyRate: 1,
      lastComputedUtc: MockTimestamp.fromMillis(RELEASE_UTC_MS),
      updatedAt: MockTimestamp.fromMillis(RELEASE_UTC_MS),
    };

    docs.set(`personal_accuracy_summaries/${validId}`, {
      ...baseSummary,
      id: validId,
    });
    docs.set(`personal_accuracy_summaries/${mismatchedKey}`, {
      ...baseSummary,
      indicatorScope: 'usd-cpi-core',
      id: 'personal__researcher_a__spoofed__economic_forecast',
    });
    const missingIdDoc: Record<string, unknown> = {
      ...baseSummary,
      indicatorScope: 'usd-ppi-core',
    };
    delete missingIdDoc.id;
    docs.set(`personal_accuracy_summaries/${missingIdKey}`, missingIdDoc);

    const fetched = await fetchPersonalAccuracySummaries();
    expect(fetched.status).toBe('ready');
    if (fetched.status === 'ready') {
      expect(fetched.data.map((d) => d.id)).toEqual([validId]);
    }

    // When only missing/mismatched summary docs exist, result is empty (never falls back to doc.id)
    docs.delete(`personal_accuracy_summaries/${validId}`);
    const fetchedEmpty = await fetchPersonalAccuracySummaries();
    expect(fetchedEmpty.status).toBe('empty');
    if (fetchedEmpty.status === 'empty') {
      expect(fetchedEmpty.data).toEqual([]);
    }
  });

  it('rejects missing or mismatched raw.id in fetchVerifiedOutcomes, recomputeVerifiedAccuracySummaries, and fetchVerifiedAccuracySummaries (F-14)', async () => {
    setAdminUser();

    const validEval = await evaluateAndPersistVerifiedOutcome({
      forecastId: 'researcher_a__usd-cpi-headline__2026-11',
      releaseId: 'usd-cpi-headline__2026-11',
      horizon: '15m',
      snapshotSource: 'shared',
      snapshotId: 'usd-cpi-headline__2026-11__DXY',
      evaluationAsOfUtcMs: RELEASE_UTC_MS + 30 * 60_000,
      confirmWrite: true,
    });
    expect(validEval.ok).toBe(true);
    if (!validEval.ok) return;

    const validOutcome = { ...docs.get(`verified_outcomes/${validEval.evaluationId}`)! };

    const missingOutcomeKey = 'researcher_a__usd-nfp__2026-11__rev0__15m';
    const missingOutcomeDoc: Record<string, unknown> = {
      ...validOutcome,
      forecastId: 'researcher_a__usd-nfp__2026-11',
      indicatorId: 'usd-nfp',
      economicOutcome: 'correct',
      usdReactionOutcome: 'correct',
    };
    delete missingOutcomeDoc.id;
    docs.set(`verified_outcomes/${missingOutcomeKey}`, missingOutcomeDoc);

    const mismatchedOutcomeKey = 'verified-wrong-key';
    docs.set(`verified_outcomes/${mismatchedOutcomeKey}`, {
      ...validOutcome,
      id: 'researcher_a__usd-nfp__2026-11__rev9__15m',
      indicatorId: 'usd-nfp',
      economicOutcome: 'correct',
      usdReactionOutcome: 'correct',
    });

    const fetchedOutcomes = await fetchVerifiedOutcomes();
    expect(fetchedOutcomes.status).toBe('ready');
    if (fetchedOutcomes.status === 'ready') {
      expect(fetchedOutcomes.data.map((d) => d.id)).toEqual([validEval.evaluationId]);
      expect(fetchedOutcomes.excludedMalformedCount).toBe(2);
      expect(fetchedOutcomes.excludedMalformedIds).toEqual(
        expect.arrayContaining([missingOutcomeKey, mismatchedOutcomeKey]),
      );
    }

    const recompute = await recomputeVerifiedAccuracySummaries({ confirmWrite: true });
    expect(recompute.ok).toBe(true);
    if (!recompute.ok) return;
    expect(
      recompute.summaries.some((s) => s.document.indicatorScope === 'usd-nfp'),
    ).toBe(false);
    const cpiSummary = recompute.summaries.find(
      (s) => s.summaryId === 'verified__shared__usd-cpi-headline__economic_forecast',
    );
    expect(cpiSummary?.document.totalEvaluated).toBe(1);

    // Verified accuracy summaries read check
    const validSumId = 'verified__shared__usd-cpi-headline__economic_forecast';
    const missingSumKey = 'verified__shared__usd-ppi-core__economic_forecast';
    const mismatchedSumKey = 'verified__shared__usd-cpi-core__economic_forecast';
    const baseVerifiedSummary = { ...docs.get(`verified_accuracy_summaries/${validSumId}`)! };

    const missingSumDoc: Record<string, unknown> = {
      ...baseVerifiedSummary,
      indicatorScope: 'usd-ppi-core',
    };
    delete missingSumDoc.id;
    docs.set(`verified_accuracy_summaries/${missingSumKey}`, missingSumDoc);

    docs.set(`verified_accuracy_summaries/${mismatchedSumKey}`, {
      ...baseVerifiedSummary,
      indicatorScope: 'usd-cpi-core',
      id: 'verified__shared__spoofed__economic_forecast',
    });

    const fetchedSummaries = await fetchVerifiedAccuracySummaries();
    expect(fetchedSummaries.status).toBe('ready');
    if (fetchedSummaries.status === 'ready') {
      const ids = fetchedSummaries.data.map((d) => d.id);
      expect(ids).toEqual([
        'verified__shared__ALL_USD__economic_forecast',
        'verified__shared__ALL_USD__usd_reaction__15m',
        validSumId,
        'verified__shared__usd-cpi-headline__usd_reaction__15m',
      ]);
      expect(ids).not.toContain(missingSumKey);
      expect(ids).not.toContain(mismatchedSumKey);
      expect(ids).not.toContain('verified__shared__spoofed__economic_forecast');
    }
  });

  it('aborts before committing any writeBatch when an existing summary fails validation, and chunks >500 ops reporting honest multi-batch partial failure (F-03)', async () => {
    setResearcherUser('researcher_a', true);

    // 1. Seed one valid evaluation and one corrupted existing summary -> zero batch commits allowed
    const validEval = await evaluateAndPersistPersonalForecast({
      forecastId: 'researcher_a__usd-nfp__2026-11',
      releaseId: 'usd-nfp__2026-11',
      horizon: '15m',
      snapshotSource: 'personal',
      snapshotId: 'researcher_a__usd-nfp__2026-11__EURUSD',
      evaluationAsOfUtcMs: RELEASE_UTC_MS + 30 * 60_000,
      confirmWrite: true,
    });
    expect(validEval.ok).toBe(true);

    const corruptStaleId = 'personal__researcher_a__usd-cpi-core__economic_forecast';
    docs.set(`personal_accuracy_summaries/${corruptStaleId}`, {
      id: 'mismatched-corrupt-id',
      ownerUid: 'researcher_a',
      indicatorScope: 'usd-cpi-core',
      metricScope: 'economic_forecast',
      verificationTier: 'personal_unverified',
      totalEvaluated: 3,
      correctCount: 3,
      incorrectCount: 0,
      inconclusiveCount: 0,
      accuracyRate: 1,
      lastComputedUtc: MockTimestamp.fromMillis(RELEASE_UTC_MS),
      updatedAt: MockTimestamp.fromMillis(RELEASE_UTC_MS),
    });

    state.batchCommitCount = 0;
    const prepAbortRes = await recomputePersonalAccuracySummaries({
      confirmWrite: true,
    });
    expect(prepAbortRes.ok).toBe(false);
    if (!prepAbortRes.ok) {
      expect(prepAbortRes.committed).toBe(false);
      expect(prepAbortRes.partialSuccess).toBe(false);
      expect(prepAbortRes.reason).toBe('validation_error');
      expect(prepAbortRes.committedCount).toBe(0);
    }
    expect(state.batchCommitCount).toBe(0);
    expect(
      docs.has('personal_accuracy_summaries/personal__researcher_a__ALL_USD__economic_forecast'),
    ).toBe(false);

    // 2. Remove corrupt doc and seed 505 stale non-zero personal summaries -> chunks into 500 + (4 active + 505 stale = 509 -> 500 + 9)
    docs.delete(`personal_accuracy_summaries/${corruptStaleId}`);
    for (let i = 0; i < 505; i += 1) {
      const scope = `usd-legacy-${String(i).padStart(3, '0')}`;
      const staleId = `personal__researcher_a__${scope}__economic_forecast`;
      docs.set(`personal_accuracy_summaries/${staleId}`, {
        id: staleId,
        ownerUid: 'researcher_a',
        indicatorScope: scope,
        metricScope: 'economic_forecast',
        verificationTier: 'personal_unverified',
        totalEvaluated: 1,
        correctCount: 1,
        incorrectCount: 0,
        inconclusiveCount: 0,
        accuracyRate: 1,
        lastComputedUtc: MockTimestamp.fromMillis(RELEASE_UTC_MS),
        updatedAt: MockTimestamp.fromMillis(RELEASE_UTC_MS),
      });
    }

    state.batchCommitCount = 0;
    state.batchCommitSizes = [];
    state.nextBatchCommitError = (commitIndex) => {
      if (commitIndex === 1) {
        const err = new Error('Simulated failure on second batch chunk');
        (err as Error & { code: string }).code = 'unavailable';
        return err;
      }
      return null;
    };

    const chunkedFailRes = await recomputePersonalAccuracySummaries({
      confirmWrite: true,
    });
    expect(state.batchCommitSizes).toEqual([500, 9]);
    expect(chunkedFailRes.ok).toBe(false);
    if (!chunkedFailRes.ok) {
      expect(chunkedFailRes.committed).toBe(false);
      expect(chunkedFailRes.partialSuccess).toBe(true);
      expect(chunkedFailRes.reason).toBe('partial_failure');
      expect(chunkedFailRes.failedCount).toBe(9);
      expect(chunkedFailRes.committedCount).toBe(4);
      expect(chunkedFailRes.zeroedStaleSummaryIds).toHaveLength(496);
    }
  });

  it('integrates F-01 inverse EURUSD deadband, F-02 inclusive range & zero-point scoring, rev0/rev1 coexistence, F-03 recompute/stale zeroing, and live-vs-cached mismatch detection (Phase 4)', async () => {
    setResearcherUser('researcher_a', true);

    // Inline fixture adjustments on seeded EURUSD snapshot & NFP release (upper range boundary 225)
    docs.set('economic_releases/usd-nfp__2026-11', {
      ...docs.get('economic_releases/usd-nfp__2026-11')!,
      actualValue: 225,
      revisionNumber: 0,
      releaseStatus: 'released',
    });
    docs.set(
      'personal_market_snapshots/researcher_a__usd-nfp__2026-11__EURUSD',
      {
        ...docs.get(
          'personal_market_snapshots/researcher_a__usd-nfp__2026-11__EURUSD',
        )!,
        priceAtRelease: 1.0,
        priceAt15m: 0.995, // -0.5% raw -> +0.5% USD effective (bullish, beyond +0.05% deadband)
        priceAt30m: 0.9995, // -0.05% raw -> +0.05% USD effective (inside inclusive ±0.05% deadband -> neutral)
      },
    );

    const asOfMs = RELEASE_UTC_MS + 45 * 60_000;

    // 1. NFP rev0 (15m): inclusive upper range boundary (225 == forecastRangeHigh) + inverse EURUSD bullish -> correct/correct
    const nfpRev0_15m = await evaluateAndPersistPersonalForecast({
      forecastId: 'researcher_a__usd-nfp__2026-11',
      releaseId: 'usd-nfp__2026-11',
      horizon: '15m',
      snapshotSource: 'personal',
      snapshotId: 'researcher_a__usd-nfp__2026-11__EURUSD',
      evaluationAsOfUtcMs: asOfMs,
      confirmWrite: true,
    });
    expect(nfpRev0_15m.ok).toBe(true);
    if (!nfpRev0_15m.ok) return;
    expect(nfpRev0_15m.evaluationId).toBe(
      'researcher_a__usd-nfp__2026-11__rev0__15m',
    );
    expect(nfpRev0_15m.document.economicOutcome).toBe('correct');
    expect(nfpRev0_15m.document.economicErrorAmount).toBe(20);
    expect(nfpRev0_15m.document.usdReactionOutcome).toBe('correct');
    expect(nfpRev0_15m.document.usdHorizonChangePct).toBeCloseTo(-0.5, 6);

    // 2. NFP rev0 (30m): inclusive ±0.05% deadband on inverse EURUSD -> neutral observed vs bullish predicted -> incorrect
    const nfpRev0_30m = await evaluateAndPersistPersonalForecast({
      forecastId: 'researcher_a__usd-nfp__2026-11',
      releaseId: 'usd-nfp__2026-11',
      horizon: '30m',
      snapshotSource: 'personal',
      snapshotId: 'researcher_a__usd-nfp__2026-11__EURUSD',
      evaluationAsOfUtcMs: asOfMs,
      confirmWrite: true,
    });
    expect(nfpRev0_30m.ok).toBe(true);
    if (!nfpRev0_30m.ok) return;
    expect(nfpRev0_30m.evaluationId).toBe(
      'researcher_a__usd-nfp__2026-11__rev0__30m',
    );
    expect(nfpRev0_30m.document.economicOutcome).toBe('correct');
    expect(nfpRev0_30m.document.usdReactionOutcome).toBe('incorrect');
    expect(nfpRev0_30m.document.usdHorizonChangePct).toBeCloseTo(-0.05, 6);

    // 3. CPI rev0 (15m): exact zero-value point forecast (actualValue: 0, forecastValue: 0) + flat DXY -> correct/correct
    const cpiRev0_15m = await evaluateAndPersistPersonalForecast({
      forecastId: 'researcher_a__usd-cpi-headline__2026-11',
      releaseId: 'usd-cpi-headline__2026-11',
      horizon: '15m',
      snapshotSource: 'shared',
      snapshotId: 'usd-cpi-headline__2026-11__DXY',
      evaluationAsOfUtcMs: asOfMs,
      confirmWrite: true,
    });
    expect(cpiRev0_15m.ok).toBe(true);
    if (!cpiRev0_15m.ok) return;
    expect(cpiRev0_15m.evaluationId).toBe(
      'researcher_a__usd-cpi-headline__2026-11__rev0__15m',
    );
    expect(cpiRev0_15m.document.economicOutcome).toBe('correct');
    expect(cpiRev0_15m.document.economicErrorAmount).toBe(0);
    expect(cpiRev0_15m.document.usdReactionOutcome).toBe('correct');
    expect(cpiRev0_15m.document.usdHorizonChangePct).toBe(0);

    // 4. Revise NFP release to rev1 (actualValue: 230 outside [195, 225]) -> rev0 and rev1 coexist immutably
    docs.set('economic_releases/usd-nfp__2026-11', {
      ...docs.get('economic_releases/usd-nfp__2026-11')!,
      actualValue: 230,
      revisedFromValue: 225,
      revisionNumber: 1,
      releaseStatus: 'revised',
    });

    const nfpRev1_15m = await evaluateAndPersistPersonalForecast({
      forecastId: 'researcher_a__usd-nfp__2026-11',
      releaseId: 'usd-nfp__2026-11',
      horizon: '15m',
      snapshotSource: 'personal',
      snapshotId: 'researcher_a__usd-nfp__2026-11__EURUSD',
      evaluationAsOfUtcMs: asOfMs,
      confirmWrite: true,
    });
    expect(nfpRev1_15m.ok).toBe(true);
    if (!nfpRev1_15m.ok) return;
    expect(nfpRev1_15m.evaluationId).toBe(
      'researcher_a__usd-nfp__2026-11__rev1__15m',
    );
    expect(nfpRev1_15m.document.economicOutcome).toBe('incorrect');
    expect(nfpRev1_15m.document.economicErrorAmount).toBe(25);
    expect(nfpRev1_15m.document.usdReactionOutcome).toBe('correct');

    expect(
      docs.has('personal_evaluations/researcher_a__usd-nfp__2026-11__rev0__15m'),
    ).toBe(true);
    expect(
      docs.has('personal_evaluations/researcher_a__usd-nfp__2026-11__rev0__30m'),
    ).toBe(true);
    expect(
      docs.has('personal_evaluations/researcher_a__usd-nfp__2026-11__rev1__15m'),
    ).toBe(true);

    // Seed a stale non-zero summary bucket to verify atomic zeroing inside the same writeBatch
    const staleId = 'personal__researcher_a__usd-fomc__economic_forecast';
    docs.set(`personal_accuracy_summaries/${staleId}`, {
      id: staleId,
      ownerUid: 'researcher_a',
      indicatorScope: 'usd-fomc',
      metricScope: 'economic_forecast',
      verificationTier: 'personal_unverified',
      totalEvaluated: 3,
      correctCount: 3,
      incorrectCount: 0,
      inconclusiveCount: 0,
      accuracyRate: 1,
      lastComputedUtc: MockTimestamp.fromMillis(RELEASE_UTC_MS),
      updatedAt: MockTimestamp.fromMillis(RELEASE_UTC_MS),
    });

    // 5. Recompute under latest_revision -> selects NFP rev1 (incorrect) + CPI rev0 (correct) = 50% ALL_USD economic
    state.callLog = [];
    state.batchCommitCount = 0;
    state.batchCommitSizes = [];
    const latestRun = await recomputePersonalAccuracySummaries({
      confirmWrite: true,
      revisionPolicy: 'latest_revision',
    });
    expect(latestRun.ok).toBe(true);
    if (!latestRun.ok) return;
    expect(state.batchCommitCount).toBe(1);
    expect(latestRun.staleSummaryIds).toEqual([staleId]);
    expect(latestRun.zeroedStaleSummaryIds).toEqual([staleId]);
    expect(docs.get(`personal_accuracy_summaries/${staleId}`)?.totalEvaluated).toBe(0);
    expect(docs.get(`personal_accuracy_summaries/${staleId}`)?.accuracyRate).toBeNull();

    const latestAllUsdEcon = latestRun.summaries.find(
      (s) => s.summaryId === 'personal__researcher_a__ALL_USD__economic_forecast',
    );
    const latestNfpEcon = latestRun.summaries.find(
      (s) => s.summaryId === 'personal__researcher_a__usd-nfp__economic_forecast',
    );
    const latestAllUsd15m = latestRun.summaries.find(
      (s) => s.summaryId === 'personal__researcher_a__ALL_USD__usd_reaction__15m',
    );
    const latestAllUsd30m = latestRun.summaries.find(
      (s) => s.summaryId === 'personal__researcher_a__ALL_USD__usd_reaction__30m',
    );
    expect(latestAllUsdEcon?.document.totalEvaluated).toBe(2);
    expect(latestAllUsdEcon?.document.correctCount).toBe(1);
    expect(latestAllUsdEcon?.document.incorrectCount).toBe(1);
    expect(latestAllUsdEcon?.document.accuracyRate).toBe(0.5);
    expect(latestNfpEcon?.document.incorrectCount).toBe(1);
    expect(latestNfpEcon?.document.accuracyRate).toBe(0);
    expect(latestAllUsd15m?.document.totalEvaluated).toBe(2);
    expect(latestAllUsd15m?.document.accuracyRate).toBe(1);
    expect(latestAllUsd30m?.document.totalEvaluated).toBe(1);
    expect(latestAllUsd30m?.document.incorrectCount).toBe(1);
    expect(latestAllUsd30m?.document.accuracyRate).toBe(0);

    // 6. Recompute under initial_release_only -> selects NFP rev0 (correct inclusive boundary) + CPI rev0 (correct) = 100% ALL_USD economic
    state.batchCommitCount = 0;
    const initialRun = await recomputePersonalAccuracySummaries({
      confirmWrite: true,
      revisionPolicy: 'initial_release_only',
    });
    expect(initialRun.ok).toBe(true);
    if (!initialRun.ok) return;
    expect(state.batchCommitCount).toBe(1);
    expect(initialRun.skippedByRevisionPolicyCount).toBe(1);
    const initialAllUsdEcon = initialRun.summaries.find(
      (s) => s.summaryId === 'personal__researcher_a__ALL_USD__economic_forecast',
    );
    const initialNfpEcon = initialRun.summaries.find(
      (s) => s.summaryId === 'personal__researcher_a__usd-nfp__economic_forecast',
    );
    expect(initialAllUsdEcon?.document.totalEvaluated).toBe(2);
    expect(initialAllUsdEcon?.document.correctCount).toBe(2);
    expect(initialAllUsdEcon?.document.incorrectCount).toBe(0);
    expect(initialAllUsdEcon?.document.accuracyRate).toBe(1);
    expect(initialNfpEcon?.document.correctCount).toBe(1);
    expect(initialNfpEcon?.document.accuracyRate).toBe(1);

    // 7. Live-derived vs fabricated self-consistent cached summary comparison
    const allUsdEconId = 'personal__researcher_a__ALL_USD__economic_forecast';
    docs.set(`personal_accuracy_summaries/${allUsdEconId}`, {
      ...docs.get(`personal_accuracy_summaries/${allUsdEconId}`)!,
      totalEvaluated: 100,
      correctCount: 100,
      incorrectCount: 0,
      inconclusiveCount: 0,
      accuracyRate: 1,
    });

    const evalsRead = await fetchPersonalEvaluations();
    const cachedRead = await fetchPersonalAccuracySummaries();
    expect(evalsRead.status).toBe('ready');
    expect(cachedRead.status).toBe('ready');
    if (evalsRead.status !== 'ready' || cachedRead.status !== 'ready') return;

    const liveBuckets = aggregateAccuracySummaries(evalsRead.data, {
      revisionPolicy: 'latest_revision',
      includeAllUsdRollup: true,
      groupByOwner: false,
    });
    const comparison = compareCachedSummariesToLive({
      liveBuckets,
      cachedSummaries: cachedRead.data,
      revisionPolicy: 'latest_revision',
    });
    expect(comparison.hasIntegrityIssues).toBe(true);
    const allUsdMismatch = comparison.mismatched.find(
      (m) => m.summaryId === allUsdEconId,
    );
    expect(allUsdMismatch).toBeDefined();
    expect(allUsdMismatch?.live.totalEvaluated).toBe(2);
    expect(allUsdMismatch?.live.accuracyRate).toBe(0.5);
    expect(allUsdMismatch?.cached.totalEvaluated).toBe(100);
    expect(allUsdMismatch?.cached.accuracyRate).toBe(1);
    expect(allUsdMismatch?.mismatchedFields).toEqual(
      expect.arrayContaining([
        'totalEvaluated',
        'correctCount',
        'incorrectCount',
        'accuracyRate',
      ]),
    );
  });
});
