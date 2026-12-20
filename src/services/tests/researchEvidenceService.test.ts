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
      uid: 'researcher-uid-1',
      email: 'researcher@example.com',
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
    serverNowMs: Date.UTC(2026, 10, 12, 14, 0, 0),
    nextSetError: null as Error | null,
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

function resolveSentinels(
  obj: Record<string, unknown>,
): Record<string, unknown> {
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

const mockSetDoc = vi.fn(
  async (ref: MockDocRef, data: Record<string, unknown>) => {
    state.callLog.push(`setDoc:${ref.path}`);
    if (state.nextSetError) {
      const err = state.nextSetError;
      state.nextSetError = null;
      throw err;
    }
    if (ref.path.startsWith('research_evidence/') && docs.has(ref.path)) {
      const ruleErr = new Error('Missing or insufficient permissions');
      (ruleErr as Error & { code: string }).code = 'permission-denied';
      throw ruleErr;
    }
    docs.set(ref.path, resolveSentinels(data));
  },
);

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
    (ref.path.startsWith('research_evidence/') ||
      ref.path.startsWith('pre_release_forecasts/')) &&
    (!found || found.ownerUid !== state.currentUser?.uid)
  ) {
    const ruleErr = new Error('Missing or insufficient permissions');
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
    if (!q.filters.every((f) => val[f.field] === f.value)) continue;
    matched.push({
      id: docId,
      data: () => ({ ...val }),
    });
  }
  return { docs: matched };
});

const mockClearMacroReadSessionCache = vi.fn();

vi.mock('firebase/firestore', () => ({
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
  doc: (_db: unknown, ...segments: string[]): MockDocRef => ({
    path: segments.join('/'),
    id: segments[segments.length - 1] ?? '',
  }),
  getDocFromServer: (ref: MockDocRef) => mockGetDocFromServer(ref),
  getDocsFromServer: (q: MockQueryRef) => mockGetDocsFromServer(q),
  setDoc: (ref: MockDocRef, data: Record<string, unknown>) =>
    mockSetDoc(ref, data),
  serverTimestamp: () => hoistedMocks.SERVER_TIMESTAMP_SENTINEL,
  Timestamp: hoistedMocks.MockTimestamp,
}));

vi.mock('../../lib/firebase', () => ({
  get firebaseConfigStatus() {
    return {
      isConfigured: state.configured,
      missingEnvVars: state.configured ? [] : ['VITE_FIREBASE_API_KEY'],
    };
  },
  getFirebaseServices: () =>
    state.configured
      ? {
          app: { name: 'mock-app' },
          auth: {
            get currentUser() {
              return state.currentUser;
            },
          },
          db: { name: 'mock-db' },
        }
      : null,
}));

vi.mock('../firestoreMacroReadService', () => ({
  clearMacroReadSessionCache: () => mockClearMacroReadSessionCache(),
}));

import { createResearchEvidence } from '../researchEvidenceService';

function seedBaseReferences(): void {
  docs.set('indicators/usd-nfp', {
    id: 'usd-nfp',
    code: 'CPI_MOM',
    name: 'CPI Headline MoM',
  });
  docs.set('economic_releases/usd-nfp__2026-10', {
    id: 'usd-nfp__2026-10',
    indicatorId: 'usd-nfp',
    referencePeriod: '2026-10',
    releaseStatus: 'scheduled',
  });
  docs.set('pre_release_forecasts/researcher-uid-1__usd-nfp__2026-10', {
    id: 'researcher-uid-1__usd-nfp__2026-10',
    ownerUid: 'researcher-uid-1',
    indicatorId: 'usd-nfp',
    releaseId: 'usd-nfp__2026-10',
    referencePeriod: '2026-10',
    lockState: 'draft',
  });
}

describe('researchEvidenceService', () => {
  beforeEach(() => {
    docs.clear();
    state.configured = true;
    state.currentUser = {
      uid: 'researcher-uid-1',
      email: 'researcher@example.com',
      emailVerified: true,
      getIdTokenResult: async () => ({
        claims: { email_verified: true },
      }),
    };
    state.serverNowMs = Date.UTC(2026, 10, 12, 14, 0, 0);
    state.nextSetError = null;
    state.nextReadbackOverride = null;
    state.nextGetDocsOverride = null;
    state.callLog = [];
    vi.clearAllMocks();
    seedBaseReferences();
  });

  it('rejects unconfigured Firebase, unauthenticated users, and unverified emails', async () => {
    state.configured = false;
    const unconfigured = await createResearchEvidence({
      indicatorId: 'usd-nfp',
      title: 'CPI Research',
      sourceName: 'BLS',
      sourceUrl: 'https://www.bls.gov/cpi',
      excerpt: 'Shelter subindex slowdown.',
    });
    expect(unconfigured.ok).toBe(false);
    if (!unconfigured.ok) {
      expect(unconfigured.reason).toBe('unconfigured');
      expect(unconfigured.committed).toBe(false);
    }

    state.configured = true;
    state.currentUser = null;
    const unauthenticated = await createResearchEvidence({
      indicatorId: 'usd-nfp',
      title: 'CPI Research',
      sourceName: 'BLS',
      sourceUrl: 'https://www.bls.gov/cpi',
      excerpt: 'Shelter subindex slowdown.',
    });
    expect(unauthenticated.ok).toBe(false);
    if (!unauthenticated.ok) {
      expect(unauthenticated.reason).toBe('unauthenticated');
    }

    state.currentUser = {
      uid: 'researcher-uid-1',
      email: 'researcher@example.com',
      emailVerified: false,
      getIdTokenResult: async () => ({
        claims: { email_verified: true },
      }),
    };
    const unverifiedFlag = await createResearchEvidence({
      indicatorId: 'usd-nfp',
      title: 'CPI Research',
      sourceName: 'BLS',
      sourceUrl: 'https://www.bls.gov/cpi',
      excerpt: 'Shelter subindex slowdown.',
    });
    expect(unverifiedFlag.ok).toBe(false);
    if (!unverifiedFlag.ok) {
      expect(unverifiedFlag.reason).toBe('unverified_email');
    }

    state.currentUser = {
      uid: 'researcher-uid-1',
      email: 'researcher@example.com',
      emailVerified: true,
      getIdTokenResult: async () => ({
        claims: { email_verified: false },
      }),
    };
    const unverifiedClaim = await createResearchEvidence({
      indicatorId: 'usd-nfp',
      title: 'CPI Research',
      sourceName: 'BLS',
      sourceUrl: 'https://www.bls.gov/cpi',
      excerpt: 'Shelter subindex slowdown.',
    });
    expect(unverifiedClaim.ok).toBe(false);
    if (!unverifiedClaim.ok) {
      expect(unverifiedClaim.reason).toBe('unverified_email');
    }

    expect(mockSetDoc).not.toHaveBeenCalled();
    expect(mockClearMacroReadSessionCache).not.toHaveBeenCalled();
  });

  it('rejects ownerUid mismatch before any Firestore call', async () => {
    const res = await createResearchEvidence({
      ownerUid: 'other-user-uid',
      indicatorId: 'usd-nfp',
      title: 'CPI Research',
      sourceName: 'BLS',
      sourceUrl: 'https://www.bls.gov/cpi',
      excerpt: 'Shelter subindex slowdown.',
    });

    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.reason).toBe('ownership_mismatch');
      expect(res.committed).toBe(false);
    }
    expect(mockGetDocFromServer).not.toHaveBeenCalled();
    expect(mockSetDoc).not.toHaveBeenCalled();
  });

  it('aborts cleanly if auth account changes during async token verification', async () => {
    state.currentUser = {
      uid: 'researcher-uid-1',
      email: 'researcher@example.com',
      emailVerified: true,
      getIdTokenResult: async () => {
        state.currentUser = {
          uid: 'researcher-uid-2',
          email: 'other@example.com',
          emailVerified: true,
          getIdTokenResult: async () => ({ claims: { email_verified: true } }),
        };
        return { claims: { email_verified: true } };
      },
    };

    const res = await createResearchEvidence({
      indicatorId: 'usd-nfp',
      title: 'CPI Research',
      sourceName: 'BLS',
      sourceUrl: 'https://www.bls.gov/cpi',
      excerpt: 'Shelter subindex slowdown.',
    });

    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.reason).toBe('ownership_mismatch');
    }
    expect(mockSetDoc).not.toHaveBeenCalled();
  });

  it('verifies indicator existence, optional release existence, and optional forecast ownership via getDocFromServer', async () => {
    docs.delete('indicators/usd-nfp');
    const missingIndicator = await createResearchEvidence({
      indicatorId: 'usd-nfp',
      title: 'CPI Research',
      sourceName: 'BLS',
      sourceUrl: 'https://www.bls.gov/cpi',
      excerpt: 'Shelter subindex slowdown.',
    });
    expect(missingIndicator.ok).toBe(false);
    if (!missingIndicator.ok) {
      expect(missingIndicator.reason).toBe('indicator_not_found');
    }

    seedBaseReferences();
    const missingRelease = await createResearchEvidence({
      indicatorId: 'usd-nfp',
      releaseId: 'usd-nfp__2099-01',
      title: 'CPI Research',
      sourceName: 'BLS',
      sourceUrl: 'https://www.bls.gov/cpi',
      excerpt: 'Shelter subindex slowdown.',
    });
    expect(missingRelease.ok).toBe(false);
    if (!missingRelease.ok) {
      expect(missingRelease.reason).toBe('release_not_found');
    }

    const missingForecast = await createResearchEvidence({
      indicatorId: 'usd-nfp',
      forecastId: 'missing-forecast-id',
      title: 'CPI Research',
      sourceName: 'BLS',
      sourceUrl: 'https://www.bls.gov/cpi',
      excerpt: 'Shelter subindex slowdown.',
    });
    expect(missingForecast.ok).toBe(false);
    if (!missingForecast.ok) {
      expect(missingForecast.reason).toBe('forecast_not_found');
    }

    docs.set('pre_release_forecasts/foreign-forecast-1', {
      id: 'foreign-forecast-1',
      ownerUid: 'other-researcher-uid',
      indicatorId: 'usd-nfp',
      referencePeriod: '2026-10',
      lockState: 'locked',
    });
    const foreignForecast = await createResearchEvidence({
      indicatorId: 'usd-nfp',
      forecastId: 'foreign-forecast-1',
      title: 'CPI Research',
      sourceName: 'BLS',
      sourceUrl: 'https://www.bls.gov/cpi',
      excerpt: 'Shelter subindex slowdown.',
    });
    expect(foreignForecast.ok).toBe(false);
    if (!foreignForecast.ok) {
      expect(foreignForecast.reason).toBe('forecast_not_found');
    }

    expect(
      state.callLog.some((entry) =>
        entry.startsWith('getDocFromServer:pre_release_forecasts/'),
      ),
    ).toBe(false);
    expect(mockSetDoc).not.toHaveBeenCalled();
    expect(mockClearMacroReadSessionCache).not.toHaveBeenCalled();
  });

  it('rejects duplicate explicit evidenceId via Firestore immutability rule without overwriting, retrying, or clearing cache', async () => {
    const existingRecord = {
      id: 'existing_ev_1',
      ownerUid: 'researcher-uid-1',
      indicatorId: 'usd-nfp',
      title: 'Original Immutable Note',
    };
    docs.set('research_evidence/existing_ev_1', existingRecord);

    const res = await createResearchEvidence({
      evidenceId: 'existing_ev_1',
      indicatorId: 'usd-nfp',
      title: 'Duplicate Attempt',
      sourceName: 'BLS',
      sourceUrl: 'https://www.bls.gov/cpi',
      excerpt: 'Should never overwrite existing evidence.',
    });

    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.reason).toBe('permission_denied');
      expect(res.committed).toBe(false);
    }
    expect(state.callLog).toEqual([
      'getDocFromServer:indicators/usd-nfp',
      'setDoc:research_evidence/existing_ev_1',
    ]);
    expect(mockSetDoc).toHaveBeenCalledTimes(1);
    expect(docs.get('research_evidence/existing_ev_1')).toEqual(existingRecord);
    expect(mockClearMacroReadSessionCache).not.toHaveBeenCalled();
  });

  it('creates research evidence without pre-write document read, writes before readback verification, and clears cache', async () => {
    const res = await createResearchEvidence({
      evidenceId: 'ev__usd-nfp__null_pub_test',
      indicatorId: 'usd-nfp',
      title: '  BLS Pre-Release Note  ',
      sourceName: '  Federal Reserve Bank of Cleveland  ',
      sourceUrl: 'https://www.clevelandfed.org/indicators-and-data/inflation-nowcasting',
      sourcePublishedUtcMs: null,
      excerpt: '  Nowcast implies core CPI holding near 0.25% MoM.  ',
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.committed).toBe(true);
    expect(res.verifiedByServerRead).toBe(true);
    expect(res.ownerUid).toBe('researcher-uid-1');
    expect(res.document.title).toBe('BLS Pre-Release Note');
    expect(res.document.sourceName).toBe('Federal Reserve Bank of Cleveland');
    expect(res.document.excerpt).toBe(
      'Nowcast implies core CPI holding near 0.25% MoM.',
    );
    expect(res.document.sourcePublishedUtc).toBeNull();
    expect(res.document.releaseId).toBeNull();
    expect(res.document.forecastId).toBeNull();
    expect(res.document.collectedUtc.toMillis()).toBe(state.serverNowMs);
    expect(res.document.createdAt.toMillis()).toBe(state.serverNowMs);

    // No pre-write read of research_evidence; write occurs strictly before post-write readback
    expect(state.callLog).toEqual([
      'getDocFromServer:indicators/usd-nfp',
      'setDoc:research_evidence/ev__usd-nfp__null_pub_test',
      'getDocFromServer:research_evidence/ev__usd-nfp__null_pub_test',
    ]);

    expect(mockSetDoc).toHaveBeenCalledTimes(1);
    const writeArg = mockSetDoc.mock.calls[0]?.[1];
    expect(writeArg.collectedUtc).toBe(SERVER_TIMESTAMP_SENTINEL);
    expect(writeArg.createdAt).toBe(SERVER_TIMESTAMP_SENTINEL);
    expect(writeArg.sourcePublishedUtc).toBeNull();

    expect(mockClearMacroReadSessionCache).toHaveBeenCalledTimes(1);
  });

  it('creates linked research evidence with explicit sourcePublishedUtcMs converted to Timestamp', async () => {
    const publishedMs = Date.UTC(2026, 10, 9, 12, 0, 0);

    const res = await createResearchEvidence({
      indicatorId: 'usd-nfp',
      releaseId: 'usd-nfp__2026-10',
      forecastId: 'researcher-uid-1__usd-nfp__2026-10',
      title: 'Linked Forecast Evidence',
      sourceName: 'BLS',
      sourceUrl: 'https://www.bls.gov/cpi/home.htm',
      sourcePublishedUtcMs: publishedMs,
      excerpt: 'Regional rent indices slowed sequentially in October.',
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.document.releaseId).toBe('usd-nfp__2026-10');
    expect(res.document.forecastId).toBe(
      'researcher-uid-1__usd-nfp__2026-10',
    );
    expect(res.document.sourcePublishedUtc?.toMillis()).toBe(publishedMs);
    expect(mockClearMacroReadSessionCache).toHaveBeenCalledTimes(1);
  });

  it('never retries on setDoc failure and does not clear read cache', async () => {
    const permErr = new Error('Missing or insufficient permissions');
    (permErr as Error & { code: string }).code = 'permission-denied';
    state.nextSetError = permErr;

    const res = await createResearchEvidence({
      indicatorId: 'usd-nfp',
      title: 'Denied Evidence',
      sourceName: 'BLS',
      sourceUrl: 'https://www.bls.gov/cpi',
      excerpt: 'Should fail once with no automatic retry.',
    });

    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.reason).toBe('permission_denied');
      expect(res.committed).toBe(false);
    }
    expect(mockSetDoc).toHaveBeenCalledTimes(1);
    expect(mockClearMacroReadSessionCache).not.toHaveBeenCalled();
  });

  it('returns verification_failed without clearing cache when server readback disagrees or is missing', async () => {
    state.nextReadbackOverride = (path) => {
      if (
        path === 'research_evidence/readback_mismatch_1' &&
        mockSetDoc.mock.calls.length === 1
      ) {
        return {
          id: 'readback_mismatch_1',
          ownerUid: 'researcher-uid-1',
          indicatorId: 'usd-nfp',
          releaseId: null,
          forecastId: null,
          title: 'Corrupted Title',
          sourceName: 'BLS',
          sourceUrl: 'https://www.bls.gov/cpi',
          sourcePublishedUtc: null,
          collectedUtc: MockTimestamp.fromMillis(state.serverNowMs),
          excerpt: 'Actual excerpt',
          createdAt: MockTimestamp.fromMillis(state.serverNowMs),
        };
      }
      if (
        path === 'research_evidence/readback_missing_1' &&
        mockSetDoc.mock.calls.length === 2
      ) {
        return null;
      }
      return undefined;
    };

    const mismatchRes = await createResearchEvidence({
      evidenceId: 'readback_mismatch_1',
      indicatorId: 'usd-nfp',
      title: 'Expected Title',
      sourceName: 'BLS',
      sourceUrl: 'https://www.bls.gov/cpi',
      excerpt: 'Actual excerpt',
    });

    expect(mismatchRes.ok).toBe(false);
    if (!mismatchRes.ok) {
      expect(mismatchRes.reason).toBe('verification_failed');
      expect(mismatchRes.committed).toBe('unverified');
    }

    const missingRes = await createResearchEvidence({
      evidenceId: 'readback_missing_1',
      indicatorId: 'usd-nfp',
      title: 'Expected Title',
      sourceName: 'BLS',
      sourceUrl: 'https://www.bls.gov/cpi',
      excerpt: 'Actual excerpt',
    });

    expect(missingRes.ok).toBe(false);
    if (!missingRes.ok) {
      expect(missingRes.reason).toBe('verification_failed');
      expect(missingRes.committed).toBe('unverified');
    }

    expect(mockClearMacroReadSessionCache).not.toHaveBeenCalled();
  });

  it('validates optional forecastId via ownerUid query without pre_release_forecasts getDocFromServer and preserves defense-in-depth ownership checks', async () => {
    const foreignDraftId = 'other-researcher__usd-nfp__2026-10';
    const foreignLockedId = 'other-researcher__usd-nfp__2026-11';
    docs.set(`pre_release_forecasts/${foreignDraftId}`, {
      id: foreignDraftId,
      ownerUid: 'other-researcher-uid',
      indicatorId: 'usd-nfp',
      referencePeriod: '2026-10',
      lockState: 'draft',
    });
    docs.set(`pre_release_forecasts/${foreignLockedId}`, {
      id: foreignLockedId,
      ownerUid: 'other-researcher-uid',
      indicatorId: 'usd-nfp',
      referencePeriod: '2026-11',
      lockState: 'locked',
    });

    // 1. Missing and foreign forecasts (both draft & locked) return forecast_not_found with zero pre_release_forecasts getDocFromServer calls
    for (const targetForecastId of [
      'researcher-uid-1__usd-nfp__2099-12',
      foreignDraftId,
      foreignLockedId,
    ]) {
      state.callLog = [];
      vi.clearAllMocks();
      const res = await createResearchEvidence({
        indicatorId: 'usd-nfp',
        forecastId: targetForecastId,
        title: 'CPI Research',
        sourceName: 'BLS',
        sourceUrl: 'https://www.bls.gov/cpi',
        excerpt: 'Should abort safely without probing foreign or missing doc.',
      });
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.committed).toBe(false);
        expect(res.reason).toBe('forecast_not_found');
      }
      expect(
        state.callLog.some((entry) =>
          entry.startsWith('getDocFromServer:pre_release_forecasts/'),
        ),
      ).toBe(false);
      expect(mockSetDoc).not.toHaveBeenCalled();
    }

    // 2. Defense-in-depth: forged mismatched ownerUid returned in query results is rejected before setDoc
    state.nextGetDocsOverride = () => [
      {
        id: foreignLockedId,
        data: () => ({ ...docs.get(`pre_release_forecasts/${foreignLockedId}`)! }),
      },
    ];
    vi.clearAllMocks();
    const forgedRes = await createResearchEvidence({
      indicatorId: 'usd-nfp',
      forecastId: foreignLockedId,
      title: 'Forged Owner Forecast Link',
      sourceName: 'BLS',
      sourceUrl: 'https://www.bls.gov/cpi',
      excerpt: 'Must fail ownership check before writing.',
    });
    state.nextGetDocsOverride = null;
    expect(forgedRes.ok).toBe(false);
    if (!forgedRes.ok) {
      expect(forgedRes.committed).toBe(false);
      expect(forgedRes.reason).toBe('ownership_mismatch');
    }
    expect(mockSetDoc).not.toHaveBeenCalled();

    // 3. Valid owned forecast succeeds via ownerUid query + post-write readback, preserving shared indicator/release getDocFromServer reads
    state.callLog = [];
    vi.clearAllMocks();
    const linked = await createResearchEvidence({
      evidenceId: 'ev__owned_forecast_check',
      indicatorId: 'usd-nfp',
      releaseId: 'usd-nfp__2026-10',
      forecastId: 'researcher-uid-1__usd-nfp__2026-10',
      title: 'Owned Forecast Evidence',
      sourceName: 'BLS',
      sourceUrl: 'https://www.bls.gov/cpi',
      excerpt: 'Verified owner forecast link via ownerUid query.',
    });
    expect(linked.ok).toBe(true);
    expect(state.callLog).toEqual([
      'getDocFromServer:indicators/usd-nfp',
      'getDocFromServer:economic_releases/usd-nfp__2026-10',
      'getDocsFromServer:pre_release_forecasts',
      'setDoc:research_evidence/ev__owned_forecast_check',
      'getDocFromServer:research_evidence/ev__owned_forecast_check',
    ]);
    expect(mockGetDocsFromServer.mock.calls[0][0].filters).toEqual([
      { field: 'ownerUid', value: 'researcher-uid-1' },
    ]);
  });

  it('rejects release/forecast indicatorId mismatches and forecast/release mismatches before writing', async () => {
    docs.set('economic_releases/usd-cpi-headline__2026-10', {
      id: 'usd-cpi-headline__2026-10',
      indicatorId: 'usd-cpi-headline',
      referencePeriod: '2026-10',
      releaseStatus: 'scheduled',
    });
    docs.set('pre_release_forecasts/researcher-uid-1__usd-cpi-headline__2026-10', {
      id: 'researcher-uid-1__usd-cpi-headline__2026-10',
      ownerUid: 'researcher-uid-1',
      indicatorId: 'usd-cpi-headline',
      releaseId: 'usd-cpi-headline__2026-10',
      referencePeriod: '2026-10',
      lockState: 'draft',
    });
    docs.set('economic_releases/usd-nfp__2026-11', {
      id: 'usd-nfp__2026-11',
      indicatorId: 'usd-nfp',
      referencePeriod: '2026-11',
      releaseStatus: 'scheduled',
    });

    // Release indicator mismatch
    const relMismatch = await createResearchEvidence({
      indicatorId: 'usd-nfp',
      releaseId: 'usd-cpi-headline__2026-10',
      title: 'Mismatched Release',
      sourceName: 'BLS',
      sourceUrl: 'https://www.bls.gov/cpi',
      excerpt: 'Release belongs to CPI, not NFP.',
    });
    expect(relMismatch.ok).toBe(false);
    if (!relMismatch.ok) {
      expect(relMismatch.reason).toBe('validation_error');
      expect(relMismatch.committed).toBe(false);
    }

    // Forecast indicator mismatch
    const fcIndicatorMismatch = await createResearchEvidence({
      indicatorId: 'usd-nfp',
      forecastId: 'researcher-uid-1__usd-cpi-headline__2026-10',
      title: 'Mismatched Forecast Indicator',
      sourceName: 'BLS',
      sourceUrl: 'https://www.bls.gov/empsit',
      excerpt: 'Forecast belongs to CPI, not NFP.',
    });
    expect(fcIndicatorMismatch.ok).toBe(false);
    if (!fcIndicatorMismatch.ok) {
      expect(fcIndicatorMismatch.reason).toBe('validation_error');
      expect(fcIndicatorMismatch.committed).toBe(false);
    }

    // Both releaseId and forecastId present, but forecast targets a different releaseId
    const fcReleaseMismatch = await createResearchEvidence({
      indicatorId: 'usd-nfp',
      releaseId: 'usd-nfp__2026-11',
      forecastId: 'researcher-uid-1__usd-nfp__2026-10',
      title: 'Mismatched Forecast Release',
      sourceName: 'BLS',
      sourceUrl: 'https://www.bls.gov/empsit',
      excerpt: 'Forecast targets 2026-10, evidence targets 2026-11.',
    });
    expect(fcReleaseMismatch.ok).toBe(false);
    if (!fcReleaseMismatch.ok) {
      expect(fcReleaseMismatch.reason).toBe('validation_error');
      expect(fcReleaseMismatch.committed).toBe(false);
    }

    expect(mockSetDoc).not.toHaveBeenCalled();
  });

  it('rejects missing or mismatched readback document id instead of synthesizing evidenceId (F-20)', async () => {
    state.nextReadbackOverride = (path) => {
      if (path === 'research_evidence/readback_missing_id') {
        const docData: Record<string, unknown> = {
          ownerUid: 'researcher-uid-1',
          indicatorId: 'usd-nfp',
          releaseId: null,
          forecastId: null,
          title: 'Missing ID Readback',
          sourceName: 'BLS',
          sourceUrl: 'https://www.bls.gov/cpi',
          sourcePublishedUtc: null,
          collectedUtc: MockTimestamp.fromMillis(state.serverNowMs),
          excerpt: 'Should fail readback ID check.',
          createdAt: MockTimestamp.fromMillis(state.serverNowMs),
        };
        return docData;
      }
      if (path === 'research_evidence/readback_wrong_id') {
        return {
          id: 'different_evidence_id',
          ownerUid: 'researcher-uid-1',
          indicatorId: 'usd-nfp',
          releaseId: null,
          forecastId: null,
          title: 'Wrong ID Readback',
          sourceName: 'BLS',
          sourceUrl: 'https://www.bls.gov/cpi',
          sourcePublishedUtc: null,
          collectedUtc: MockTimestamp.fromMillis(state.serverNowMs),
          excerpt: 'Should fail readback ID check.',
          createdAt: MockTimestamp.fromMillis(state.serverNowMs),
        };
      }
      return undefined;
    };

    const missingIdRes = await createResearchEvidence({
      evidenceId: 'readback_missing_id',
      indicatorId: 'usd-nfp',
      title: 'Missing ID Readback',
      sourceName: 'BLS',
      sourceUrl: 'https://www.bls.gov/cpi',
      excerpt: 'Should fail readback ID check.',
    });
    expect(missingIdRes.ok).toBe(false);
    if (!missingIdRes.ok) {
      expect(missingIdRes.reason).toBe('verification_failed');
      expect(missingIdRes.committed).toBe('unverified');
    }

    const wrongIdRes = await createResearchEvidence({
      evidenceId: 'readback_wrong_id',
      indicatorId: 'usd-nfp',
      title: 'Wrong ID Readback',
      sourceName: 'BLS',
      sourceUrl: 'https://www.bls.gov/cpi',
      excerpt: 'Should fail readback ID check.',
    });
    expect(wrongIdRes.ok).toBe(false);
    if (!wrongIdRes.ok) {
      expect(wrongIdRes.reason).toBe('verification_failed');
      expect(wrongIdRes.committed).toBe('unverified');
    }

    expect(mockClearMacroReadSessionCache).not.toHaveBeenCalled();
  });
});
