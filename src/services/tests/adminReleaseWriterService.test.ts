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
    serverNowMs: Date.UTC(2026, 10, 6, 13, 31, 0),
    nextSetError: null as Error | null,
    nextUpdateError: null as Error | null,
    nextBatchCommitError: null as Error | null,
    nextReadbackOverride: null as
      | ((path: string) => Record<string, unknown> | null | undefined)
      | null,
    callLog: [] as string[],
  };

  return { SERVER_TIMESTAMP_SENTINEL, MockTimestamp, docs, state };
});

const { SERVER_TIMESTAMP_SENTINEL, MockTimestamp, docs, state } = hoistedMocks;
const mockStore = { docs, state };

interface MockDocRef {
  path: string;
  id: string;
}

function resolveSentinels(obj: Record<string, unknown>): Record<string, unknown> {
  const resolved: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (
      v &&
      typeof v === 'object' &&
      '__mockServerTimestamp' in v
    ) {
      resolved[k] = MockTimestamp.fromMillis(mockStore.state.serverNowMs);
    } else {
      resolved[k] = v;
    }
  }
  return resolved;
}

const mockClearMacroReadSessionCache = vi.fn(() => {
  mockStore.state.callLog.push('clearMacroReadSessionCache');
});

const mockSetDoc = vi.fn(
  async (ref: MockDocRef, data: Record<string, unknown>) => {
    mockStore.state.callLog.push(`setDoc:${ref.path}`);
    if (mockStore.state.nextSetError) {
      const err = mockStore.state.nextSetError;
      mockStore.state.nextSetError = null;
      throw err;
    }
    mockStore.docs.set(ref.path, resolveSentinels(data));
  },
);

const mockUpdateDoc = vi.fn(
  async (ref: MockDocRef, patch: Record<string, unknown>) => {
    mockStore.state.callLog.push(`updateDoc:${ref.path}`);
    if (mockStore.state.nextUpdateError) {
      const err = mockStore.state.nextUpdateError;
      mockStore.state.nextUpdateError = null;
      throw err;
    }
    const existing = mockStore.docs.get(ref.path);
    if (!existing) {
      const err = new Error('No document to update');
      (err as Error & { code: string }).code = 'not-found';
      throw err;
    }
    mockStore.docs.set(ref.path, {
      ...existing,
      ...resolveSentinels(patch),
    });
  },
);

const mockGetDocFromServer = vi.fn(async (ref: MockDocRef) => {
  mockStore.state.callLog.push(`getDocFromServer:${ref.path}`);
  if (mockStore.state.nextReadbackOverride) {
    const override = mockStore.state.nextReadbackOverride(ref.path);
    if (override !== undefined) {
      return {
        id: ref.id,
        exists: () => override !== null,
        data: () => (override ? { ...override } : undefined),
      };
    }
  }
  const found = mockStore.docs.get(ref.path);
  return {
    id: ref.id,
    exists: () => found !== undefined,
    data: () => (found ? { ...found } : undefined),
  };
});

const mockBatchOps: Array<{
  kind: 'update' | 'set';
  path: string;
  data: Record<string, unknown>;
}> = [];

const mockWriteBatchCommit = vi.fn(async () => {
  mockStore.state.callLog.push('batch.commit');
  if (mockStore.state.nextBatchCommitError) {
    const err = mockStore.state.nextBatchCommitError;
    mockStore.state.nextBatchCommitError = null;
    mockBatchOps.length = 0;
    throw err;
  }
  const pending = [...mockBatchOps];
  mockBatchOps.length = 0;

  // Apply atomically in mock memory, enforcing create-only on revisions/*
  const staged = new Map(mockStore.docs);
  for (const op of pending) {
    if (op.kind === 'update') {
      const existing = staged.get(op.path);
      if (!existing) {
        const err = new Error('Parent doc missing');
        (err as Error & { code: string }).code = 'not-found';
        throw err;
      }
      staged.set(op.path, { ...existing, ...resolveSentinels(op.data) });
    } else {
      if (op.path.includes('/revisions/') && staged.has(op.path)) {
        const err = new Error('PERMISSION_DENIED: revision cannot be overwritten');
        (err as Error & { code: string }).code = 'permission-denied';
        throw err;
      }
      staged.set(op.path, resolveSentinels(op.data));
    }
  }
  mockStore.docs.clear();
  for (const [k, v] of staged.entries()) {
    mockStore.docs.set(k, v);
  }
});

const mockBatchUpdate = vi.fn((ref: MockDocRef, data: Record<string, unknown>) => {
  mockStore.state.callLog.push(`batch.update:${ref.path}`);
  mockBatchOps.push({ kind: 'update', path: ref.path, data });
});

const mockBatchSet = vi.fn((ref: MockDocRef, data: Record<string, unknown>) => {
  mockStore.state.callLog.push(`batch.set:${ref.path}`);
  mockBatchOps.push({ kind: 'set', path: ref.path, data });
});

vi.mock('firebase/firestore', () => ({
  doc: (_db: unknown, ...segments: string[]): MockDocRef => ({
    path: segments.join('/'),
    id: segments[segments.length - 1],
  }),
  getDocFromServer: (ref: MockDocRef) => mockGetDocFromServer(ref),
  setDoc: (ref: MockDocRef, data: Record<string, unknown>) =>
    mockSetDoc(ref, data),
  updateDoc: (ref: MockDocRef, data: Record<string, unknown>) =>
    mockUpdateDoc(ref, data),
  writeBatch: () => ({
    update: mockBatchUpdate,
    set: mockBatchSet,
    commit: mockWriteBatchCommit,
  }),
  serverTimestamp: () => hoistedMocks.SERVER_TIMESTAMP_SENTINEL,
  Timestamp: hoistedMocks.MockTimestamp,
}));

vi.mock('../../lib/firebase', () => ({
  get firebaseConfigStatus() {
    return {
      isConfigured: mockStore.state.configured,
      missingKeys: mockStore.state.configured ? [] : ['VITE_FIREBASE_API_KEY'],
    };
  },
  getFirebaseServices: () =>
    mockStore.state.configured
      ? {
          app: {},
          auth: {
            get currentUser() {
              return mockStore.state.currentUser;
            },
          },
          db: {},
          googleProvider: {},
        }
      : null,
  readCurrentUserAdminMarker: vi.fn(async () => mockStore.state.adminMarkerStatus),
}));

vi.mock('../firestoreMacroReadService', () => ({
  clearMacroReadSessionCache: () => mockClearMacroReadSessionCache(),
}));

import {
  createScheduledRelease,
  markReleaseMissing,
  publishInitialRelease,
  publishInitialReleaseFromPrefill,
  recordOfficialRevision,
} from '../adminReleaseWriterService';
import type { OfficialReleasePrefillResult } from '../officialReleasePrefillAdapter';

describe('adminReleaseWriterService (Stage C2-B)', () => {
  const DEFAULT_PUBLISH_MS = Date.UTC(2026, 10, 6, 13, 30, 0);
  const DEFAULT_BLS_URL = 'https://www.bls.gov/news.release/empsit.nr0.htm';

  beforeEach(() => {
    mockStore.docs.clear();
    mockBatchOps.length = 0;
    mockStore.state.configured = true;
    mockStore.state.currentUser = {
      uid: 'admin-uid-1',
      email: 'admin@example.com',
      emailVerified: true,
      getIdTokenResult: async () => ({
        claims: { email_verified: true },
      }),
    };
    mockStore.state.adminMarkerStatus = { status: 'admin' };
    mockStore.state.serverNowMs = Date.UTC(2026, 10, 6, 13, 31, 0);
    mockStore.state.nextSetError = null;
    mockStore.state.nextUpdateError = null;
    mockStore.state.nextBatchCommitError = null;
    mockStore.state.nextReadbackOverride = null;
    mockStore.state.callLog = [];

    // Seed indicator document required by firestore.rules exists(/indicators/{id})
    mockStore.docs.set('indicators/usd-nfp', { id: 'usd-nfp', code: 'NFP' });
    mockStore.docs.set('indicators/usd-ppi-core', {
      id: 'usd-ppi-core',
      code: 'PPI-CORE',
    });

    vi.clearAllMocks();
  });

  describe('Admin Authorization & Confirmation Guards', () => {
    it('rejects signed-out users without executing any Firestore writes', async () => {
      mockStore.state.currentUser = null;

      const res = await createScheduledRelease({
        indicatorId: 'usd-nfp',
        referencePeriod: '2026-10',
        easternReleaseTime: '2026-11-06 08:30',
        confirmWrite: true,
      });

      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.reason).toBe('unauthenticated');
        expect(res.committed).toBe(false);
      }
      expect(mockSetDoc).not.toHaveBeenCalled();
      expect(mockClearMacroReadSessionCache).not.toHaveBeenCalled();
    });

    it('rejects unverified email accounts (flag or ID token claim) before writes', async () => {
      mockStore.state.currentUser = {
        uid: 'admin-uid-1',
        email: 'admin@example.com',
        emailVerified: true,
        getIdTokenResult: async () => ({
          claims: { email_verified: false },
        }),
      };

      const res = await createScheduledRelease({
        indicatorId: 'usd-nfp',
        referencePeriod: '2026-10',
        easternReleaseTime: '2026-11-06 08:30',
        confirmWrite: true,
      });

      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.reason).toBe('unverified_email');
        expect(res.committed).toBe(false);
      }
      expect(mockSetDoc).not.toHaveBeenCalled();
    });

    it('rejects non-admin users when /admins/{uid} server marker is missing', async () => {
      mockStore.state.adminMarkerStatus = { status: 'missing' };

      const res = await createScheduledRelease({
        indicatorId: 'usd-nfp',
        referencePeriod: '2026-10',
        easternReleaseTime: '2026-11-06 08:30',
        confirmWrite: true,
      });

      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.reason).toBe('not_admin');
        expect(res.committed).toBe(false);
      }
      expect(mockSetDoc).not.toHaveBeenCalled();
    });

    it('rejects confirmWrite === false across all write operations', async () => {
      const a = await createScheduledRelease({
        indicatorId: 'usd-nfp',
        referencePeriod: '2026-10',
        easternReleaseTime: '2026-11-06 08:30',
        confirmWrite: false,
      });
      const b = await publishInitialRelease({
        indicatorId: 'usd-nfp',
        referencePeriod: '2026-10',
        actualValue: 150,
        sourcePublishedUtcMs: DEFAULT_PUBLISH_MS,
        sourceUrl: DEFAULT_BLS_URL,
        confirmWrite: false,
      });
      const c = await markReleaseMissing({
        indicatorId: 'usd-nfp',
        referencePeriod: '2026-10',
        confirmWrite: false,
      });
      const d = await recordOfficialRevision({
        indicatorId: 'usd-nfp',
        referencePeriod: '2026-10',
        newValue: 165,
        sourcePublishedUtcMs: DEFAULT_PUBLISH_MS + 86_400_000,
        sourceUrl: DEFAULT_BLS_URL,
        confirmWrite: false,
      });

      for (const r of [a, b, c, d]) {
        expect(r.ok).toBe(false);
        if (!r.ok) expect(r.reason).toBe('confirmation_required');
      }
      expect(mockSetDoc).not.toHaveBeenCalled();
      expect(mockUpdateDoc).not.toHaveBeenCalled();
      expect(mockWriteBatchCommit).not.toHaveBeenCalled();
      expect(mockClearMacroReadSessionCache).not.toHaveBeenCalled();
    });
  });

  describe('A. createScheduledRelease()', () => {
    it('creates scheduled release with server timestamps, null actualValue, zero revisionNumber, and verifies readback before clearing cache', async () => {
      const res = await createScheduledRelease({
        indicatorId: 'usd-nfp',
        referencePeriod: '2026-10',
        easternReleaseTime: '2026-11-06 08:30',
        confirmWrite: true,
      });

      expect(res.ok).toBe(true);
      if (!res.ok) return;

      expect(res.committed).toBe(true);
      expect(res.verifiedByServerRead).toBe(true);
      expect(res.releaseId).toBe('usd-nfp__2026-10');
      expect(res.document.actualValue).toBeNull();
      expect(res.document.revisionNumber).toBe(0);
      expect(res.document.releaseStatus).toBe('scheduled');

      const setPayload = mockSetDoc.mock.calls[0]?.[1] as Record<
        string,
        unknown
      >;
      expect(setPayload.createdAt).toBe(SERVER_TIMESTAMP_SENTINEL);
      expect(setPayload.updatedAt).toBe(SERVER_TIMESTAMP_SENTINEL);
      expect(setPayload.actualValue).toBeNull();

      // Cache invalidation strictly happened after setDoc + server readback
      const setIdx = mockStore.state.callLog.indexOf(
        'setDoc:economic_releases/usd-nfp__2026-10',
      );
      const readbackIdx = mockStore.state.callLog.lastIndexOf(
        'getDocFromServer:economic_releases/usd-nfp__2026-10',
      );
      const cacheClearIdx = mockStore.state.callLog.indexOf(
        'clearMacroReadSessionCache',
      );
      expect(setIdx).toBeGreaterThan(-1);
      expect(readbackIdx).toBeGreaterThan(setIdx);
      expect(cacheClearIdx).toBeGreaterThan(readbackIdx);
    });

    it('rejects duplicate scheduled release IDs without calling setDoc', async () => {
      await createScheduledRelease({
        indicatorId: 'usd-nfp',
        referencePeriod: '2026-10',
        easternReleaseTime: '2026-11-06 08:30',
        confirmWrite: true,
      });
      vi.clearAllMocks();

      const dup = await createScheduledRelease({
        indicatorId: 'usd-nfp',
        referencePeriod: '2026-10',
        easternReleaseTime: '2026-11-06 08:30',
        confirmWrite: true,
      });

      expect(dup.ok).toBe(false);
      if (!dup.ok) {
        expect(dup.reason).toBe('duplicate_release');
        expect(dup.committed).toBe(false);
      }
      expect(mockSetDoc).not.toHaveBeenCalled();
      expect(mockClearMacroReadSessionCache).not.toHaveBeenCalled();
    });
  });

  describe('B & C. publishInitialRelease() and markReleaseMissing()', () => {
    beforeEach(async () => {
      await createScheduledRelease({
        indicatorId: 'usd-nfp',
        referencePeriod: '2026-10',
        easternReleaseTime: '2026-11-06 08:30',
        confirmWrite: true,
      });
      vi.clearAllMocks();
      mockStore.state.callLog = [];
    });

    it('publishes initial release with numeric 0, serverTimestamp collectedUtc/updatedAt, and immutable scheduledReleaseUtc', async () => {
      const res = await publishInitialRelease({
        indicatorId: 'usd-nfp',
        referencePeriod: '2026-10',
        actualValue: -0,
        sourcePublishedUtcMs: DEFAULT_PUBLISH_MS,
        sourceUrl: DEFAULT_BLS_URL,
        confirmWrite: true,
      });

      expect(res.ok).toBe(true);
      if (!res.ok) return;

      expect(Object.is(res.document.actualValue, 0)).toBe(true);
      expect(res.document.releaseStatus).toBe('released');
      expect(res.document.revisionNumber).toBe(0);

      const updatePatch = mockUpdateDoc.mock.calls[0]?.[1] as Record<
        string,
        unknown
      >;
      expect(updatePatch).not.toHaveProperty('scheduledReleaseUtc');
      expect(updatePatch.collectedUtc).toBe(SERVER_TIMESTAMP_SENTINEL);
      expect(updatePatch.updatedAt).toBe(SERVER_TIMESTAMP_SENTINEL);
      expect(mockClearMacroReadSessionCache).toHaveBeenCalledTimes(1);

      // Cannot publish twice
      const secondAttempt = await publishInitialRelease({
        indicatorId: 'usd-nfp',
        referencePeriod: '2026-10',
        actualValue: 120,
        sourcePublishedUtcMs: DEFAULT_PUBLISH_MS,
        sourceUrl: DEFAULT_BLS_URL,
        confirmWrite: true,
      });
      expect(secondAttempt.ok).toBe(false);
      if (!secondAttempt.ok) {
        expect(secondAttempt.reason).toBe('invalid_state_transition');
      }
    });

    it('transitions scheduled -> missing preserving null actualValue and immutable scheduledReleaseUtc', async () => {
      const res = await markReleaseMissing({
        indicatorId: 'usd-nfp',
        referencePeriod: '2026-10',
        confirmWrite: true,
      });

      expect(res.ok).toBe(true);
      if (!res.ok) return;

      expect(res.document.releaseStatus).toBe('missing');
      expect(res.document.actualValue).toBeNull();
      const patch = mockUpdateDoc.mock.calls[0]?.[1] as Record<string, unknown>;
      expect(Object.keys(patch).sort()).toEqual([
        'collectedUtc',
        'releaseStatus',
        'updatedAt',
      ]);
      expect(patch).not.toHaveProperty('actualValue');
      expect(patch).not.toHaveProperty('scheduledReleaseUtc');
      expect(mockClearMacroReadSessionCache).toHaveBeenCalledTimes(1);

      // Reject transitioning missing -> missing
      const repeat = await markReleaseMissing({
        indicatorId: 'usd-nfp',
        referencePeriod: '2026-10',
        confirmWrite: true,
      });
      expect(repeat.ok).toBe(false);
      if (!repeat.ok) expect(repeat.reason).toBe('invalid_state_transition');
    });

    it('rejects invalid source URLs, missing publication timestamps, and non-publishable prefill candidates', async () => {
      const badUrl = await publishInitialRelease({
        indicatorId: 'usd-nfp',
        referencePeriod: '2026-10',
        actualValue: 150,
        sourcePublishedUtcMs: DEFAULT_PUBLISH_MS,
        sourceUrl: 'http://www.bls.gov/insecure',
        confirmWrite: true,
      });
      expect(badUrl.ok).toBe(false);
      if (!badUrl.ok) expect(badUrl.reason).toBe('validation_error');

      const badTs = await publishInitialRelease({
        indicatorId: 'usd-nfp',
        referencePeriod: '2026-10',
        actualValue: 150,
        sourcePublishedUtcMs: Number.NaN,
        sourceUrl: DEFAULT_BLS_URL,
        confirmWrite: true,
      });
      expect(badTs.ok).toBe(false);
      if (!badTs.ok) expect(badTs.reason).toBe('validation_error');

      const unavailablePrefill: OfficialReleasePrefillResult = {
        status: 'unavailable_or_missing',
        canUseAsPublishCandidate: false,
        indicatorId: 'usd-nfp',
        code: 'NFP',
        canonicalReleaseId: 'usd-nfp__2026-10',
        referencePeriod: '2026-10',
        actualValueCandidate: null,
        isPreliminary: false,
        isUnavailable: true,
        footnoteCodes: ['X'],
        footnotes: [{ code: 'X', text: 'unavailable' }],
        reason: 'BLS X unavailable',
      };
      const prefillReject = await publishInitialReleaseFromPrefill({
        prefillResult: unavailablePrefill,
        sourcePublishedUtcMs: DEFAULT_PUBLISH_MS,
        confirmWrite: true,
      });
      expect(prefillReject.ok).toBe(false);
      expect(mockUpdateDoc).not.toHaveBeenCalled();
    });
  });

  describe('D. recordOfficialRevision(), Atomic WriteBatch & Server Error Safety', () => {
    beforeEach(async () => {
      await createScheduledRelease({
        indicatorId: 'usd-ppi-core',
        referencePeriod: '2026-09',
        easternReleaseTime: '2026-10-14 08:30',
        confirmWrite: true,
      });
    });

    it('rejects revisions on scheduled or missing releases', async () => {
      const fromScheduled = await recordOfficialRevision({
        indicatorId: 'usd-ppi-core',
        referencePeriod: '2026-09',
        newValue: 0.3,
        sourcePublishedUtcMs: Date.UTC(2026, 10, 15, 13, 30, 0),
        sourceUrl: 'https://www.bls.gov/ppi/',
        confirmWrite: true,
      });
      expect(fromScheduled.ok).toBe(false);
      if (!fromScheduled.ok) {
        expect(fromScheduled.reason).toBe('invalid_state_transition');
      }
      expect(mockWriteBatchCommit).not.toHaveBeenCalled();
    });

    it('commits atomic writeBatch, keeps immutable rev-1 when rev-2 is recorded, and rejects no-op, stale, and duplicate revisions', async () => {
      await publishInitialRelease({
        indicatorId: 'usd-ppi-core',
        referencePeriod: '2026-09',
        actualValue: 0.2,
        sourcePublishedUtcMs: Date.UTC(2026, 9, 14, 12, 30, 0),
        sourceUrl: 'https://www.bls.gov/ppi/',
        confirmWrite: true,
      });
      vi.clearAllMocks();

      // No-op rejection
      const noop = await recordOfficialRevision({
        indicatorId: 'usd-ppi-core',
        referencePeriod: '2026-09',
        expectedCurrentRevisionNumber: 0,
        newValue: 0.2,
        sourcePublishedUtcMs: Date.UTC(2026, 10, 15, 13, 30, 0),
        sourceUrl: 'https://www.bls.gov/ppi/',
        confirmWrite: true,
      });
      expect(noop.ok).toBe(false);
      if (!noop.ok) expect(noop.reason).toBe('noop_revision');
      expect(mockWriteBatchCommit).not.toHaveBeenCalled();

      // Successful rev-1 (0.2 -> 0)
      const rev1 = await recordOfficialRevision({
        indicatorId: 'usd-ppi-core',
        referencePeriod: '2026-09',
        expectedCurrentRevisionNumber: 0,
        newValue: 0,
        sourcePublishedUtcMs: Date.UTC(2026, 10, 15, 13, 30, 0),
        sourceUrl: 'https://www.bls.gov/ppi/',
        revisionNote: 'Revised down to 0.0%',
        confirmWrite: true,
      });
      expect(rev1.ok).toBe(true);
      if (!rev1.ok) return;

      expect(rev1.revisionId).toBe('rev-1');
      expect(rev1.parentDocument.revisionNumber).toBe(1);
      expect(rev1.parentDocument.revisedFromValue).toBe(0.2);
      expect(Object.is(rev1.parentDocument.actualValue, 0)).toBe(true);
      expect(rev1.revisionDocument.previousValue).toBe(0.2);
      expect(Object.is(rev1.revisionDocument.newValue, 0)).toBe(true);
      expect(mockBatchUpdate).toHaveBeenCalledTimes(1);
      expect(mockBatchSet).toHaveBeenCalledTimes(1);
      expect(mockWriteBatchCommit).toHaveBeenCalledTimes(1);
      expect(mockClearMacroReadSessionCache).toHaveBeenCalledTimes(1);

      const rev1SnapshotBeforeRev2 = {
        ...mockStore.docs.get(
          'economic_releases/usd-ppi-core__2026-09/revisions/rev-1',
        ),
      };

      // Stale optimistic revision check rejected cleanly
      const stale = await recordOfficialRevision({
        indicatorId: 'usd-ppi-core',
        referencePeriod: '2026-09',
        expectedCurrentRevisionNumber: 0,
        newValue: 0.4,
        sourcePublishedUtcMs: Date.UTC(2026, 11, 15, 13, 30, 0),
        sourceUrl: 'https://www.bls.gov/ppi/',
        confirmWrite: true,
      });
      expect(stale.ok).toBe(false);
      if (!stale.ok) expect(stale.reason).toBe('stale_revision');

      // Sequential rev-2 leaves rev-1 completely immutable
      const rev2 = await recordOfficialRevision({
        indicatorId: 'usd-ppi-core',
        referencePeriod: '2026-09',
        expectedCurrentRevisionNumber: 1,
        newValue: 0.1,
        sourcePublishedUtcMs: Date.UTC(2026, 11, 15, 13, 30, 0),
        sourceUrl: 'https://www.bls.gov/ppi/',
        revisionNote: 'Second BLS revision',
        confirmWrite: true,
      });
      expect(rev2.ok).toBe(true);
      if (!rev2.ok) return;
      expect(rev2.revisionId).toBe('rev-2');
      expect(
        mockStore.docs.get(
          'economic_releases/usd-ppi-core__2026-09/revisions/rev-1',
        ),
      ).toEqual(rev1SnapshotBeforeRev2);

      // Simulate corrupted/duplicate rev-3 already present on server before commit -> duplicate_revision
      mockStore.docs.set(
        'economic_releases/usd-ppi-core__2026-09/revisions/rev-3',
        { id: 'rev-3', newValue: 9.9 },
      );
      vi.clearAllMocks();

      const duplicateRev = await recordOfficialRevision({
        indicatorId: 'usd-ppi-core',
        referencePeriod: '2026-09',
        expectedCurrentRevisionNumber: 2,
        newValue: 0.5,
        sourcePublishedUtcMs: Date.UTC(2027, 0, 15, 13, 30, 0),
        sourceUrl: 'https://www.bls.gov/ppi/',
        confirmWrite: true,
      });
      expect(duplicateRev.ok).toBe(false);
      if (!duplicateRev.ok) {
        expect(duplicateRev.reason).toBe('duplicate_revision');
      }
      expect(mockWriteBatchCommit).not.toHaveBeenCalled();
      expect(mockClearMacroReadSessionCache).not.toHaveBeenCalled();
    });

    it('does not retry failed Firestore commits, handles server readback failures honestly, and never clears cache on error', async () => {
      await publishInitialRelease({
        indicatorId: 'usd-ppi-core',
        referencePeriod: '2026-09',
        actualValue: 0.2,
        sourcePublishedUtcMs: Date.UTC(2026, 9, 14, 12, 30, 0),
        sourceUrl: 'https://www.bls.gov/ppi/',
        confirmWrite: true,
      });
      vi.clearAllMocks();

      const deniedErr = new Error('PERMISSION_DENIED: missing privileges');
      (deniedErr as Error & { code: string }).code = 'permission-denied';
      mockStore.state.nextBatchCommitError = deniedErr;

      const deniedRes = await recordOfficialRevision({
        indicatorId: 'usd-ppi-core',
        referencePeriod: '2026-09',
        newValue: 0.3,
        sourcePublishedUtcMs: Date.UTC(2026, 10, 15, 13, 30, 0),
        sourceUrl: 'https://www.bls.gov/ppi/',
        confirmWrite: true,
      });

      expect(deniedRes.ok).toBe(false);
      if (!deniedRes.ok) {
        expect(deniedRes.reason).toBe('permission_denied');
        expect(deniedRes.committed).toBe(false);
      }
      // Exactly 1 attempt — never automatically retried
      expect(mockWriteBatchCommit).toHaveBeenCalledTimes(1);
      expect(mockClearMacroReadSessionCache).not.toHaveBeenCalled();

      // Server readback failure must never report false success
      mockStore.state.nextReadbackOverride = (path) => {
        if (path === 'economic_releases/usd-ppi-core__2026-09/revisions/rev-1') {
          return null;
        }
        return undefined;
      };

      const unverifiedRes = await recordOfficialRevision({
        indicatorId: 'usd-ppi-core',
        referencePeriod: '2026-09',
        newValue: 0.3,
        sourcePublishedUtcMs: Date.UTC(2026, 10, 15, 13, 30, 0),
        sourceUrl: 'https://www.bls.gov/ppi/',
        confirmWrite: true,
      });

      expect(unverifiedRes.ok).toBe(false);
      if (!unverifiedRes.ok) {
        expect(unverifiedRes.reason).toBe('verification_failed');
        expect(unverifiedRes.committed).toBe('unverified');
      }
      expect(mockClearMacroReadSessionCache).not.toHaveBeenCalled();
    });
  });

  describe('E. JOLTS legacy unitLabel compatibility & revision safety', () => {
    it('publishes and marks missing for legacy JOLTS documents without altering unitLabel, and fails closed on legacy-labelled revisions', async () => {
      const scheduledMs = Date.UTC(2026, 9, 6, 14, 0, 0);
      mockStore.docs.set('economic_releases/usd-jolts-hires__2026-08', {
        id: 'usd-jolts-hires__2026-08',
        indicatorId: 'usd-jolts-hires',
        indicatorCode: 'JOLTS-HIRES',
        referencePeriod: '2026-08',
        scheduledReleaseUtc: MockTimestamp.fromMillis(scheduledMs),
        sourcePublishedUtc: null,
        collectedUtc: null,
        actualValue: null,
        revisedFromValue: null,
        revisionNumber: 0,
        latestRevisionId: null,
        unitLabel: 'Millions of Hires / Rate (%)',
        releaseStatus: 'scheduled',
        sourceUrl: null,
        createdAt: MockTimestamp.fromMillis(scheduledMs - 86_400_000),
        updatedAt: MockTimestamp.fromMillis(scheduledMs - 86_400_000),
      });
      mockStore.docs.set('economic_releases/usd-jolts-quits__2026-08', {
        id: 'usd-jolts-quits__2026-08',
        indicatorId: 'usd-jolts-quits',
        indicatorCode: 'JOLTS-QUITS',
        referencePeriod: '2026-08',
        scheduledReleaseUtc: MockTimestamp.fromMillis(scheduledMs),
        sourcePublishedUtc: null,
        collectedUtc: null,
        actualValue: null,
        revisedFromValue: null,
        revisionNumber: 0,
        latestRevisionId: null,
        unitLabel: 'Millions of Quits / Rate (%)',
        releaseStatus: 'scheduled',
        sourceUrl: null,
        createdAt: MockTimestamp.fromMillis(scheduledMs - 86_400_000),
        updatedAt: MockTimestamp.fromMillis(scheduledMs - 86_400_000),
      });

      const pubRes = await publishInitialRelease({
        indicatorId: 'usd-jolts-hires',
        referencePeriod: '2026-08',
        actualValue: 5.31,
        sourcePublishedUtcMs: scheduledMs,
        sourceUrl: 'https://www.bls.gov/news.release/jolts.nr0.htm',
        confirmWrite: true,
      });
      expect(pubRes.ok).toBe(true);
      if (pubRes.ok) {
        expect(pubRes.document.actualValue).toBe(5.31);
        expect(pubRes.document.unitLabel).toBe('Millions of Hires / Rate (%)');
      }

      const missingRes = await markReleaseMissing({
        indicatorId: 'usd-jolts-quits',
        referencePeriod: '2026-08',
        confirmWrite: true,
      });
      expect(missingRes.ok).toBe(true);
      if (missingRes.ok) {
        expect(missingRes.document.releaseStatus).toBe('missing');
        expect(missingRes.document.actualValue).toBeNull();
      }

      vi.clearAllMocks();

      // Revision of the legacy-labelled JOLTS Hires document must fail closed without touching actualValue
      const revAttempt = await recordOfficialRevision({
        indicatorId: 'usd-jolts-hires',
        referencePeriod: '2026-08',
        newValue: 5.42,
        sourcePublishedUtcMs: Date.UTC(2026, 10, 3, 14, 0, 0),
        sourceUrl: 'https://www.bls.gov/news.release/jolts.nr0.htm',
        confirmWrite: true,
      });
      expect(revAttempt.ok).toBe(false);
      if (!revAttempt.ok) {
        expect(revAttempt.reason).toBe('validation_error');
        expect(revAttempt.errorCode).toBe('INVALID_INDICATOR_METADATA');
        expect(revAttempt.committed).toBe(false);
      }
      expect(mockWriteBatchCommit).not.toHaveBeenCalled();
      expect(
        mockStore.docs.get('economic_releases/usd-jolts-hires__2026-08')
          ?.actualValue,
      ).toBe(5.31);
    });

    it('rejects existing release docs with missing or mismatched id field instead of synthesizing docId (F-20)', async () => {
      const scheduledMs = Date.UTC(2026, 9, 6, 14, 0, 0);
      const baseRelease: Record<string, unknown> = {
        indicatorId: 'usd-ppi-core',
        indicatorCode: 'PPI-CORE',
        referencePeriod: '2026-10',
        scheduledReleaseUtc: MockTimestamp.fromMillis(scheduledMs),
        sourcePublishedUtc: null,
        collectedUtc: null,
        actualValue: null,
        revisedFromValue: null,
        revisionNumber: 0,
        latestRevisionId: null,
        unitLabel: 'Percent MoM (%)',
        releaseStatus: 'scheduled',
        sourceUrl: null,
        createdAt: MockTimestamp.fromMillis(scheduledMs - 86_400_000),
        updatedAt: MockTimestamp.fromMillis(scheduledMs - 86_400_000),
      };

      mockStore.docs.set('economic_releases/usd-ppi-core__2026-10', {
        ...baseRelease,
      });
      const missingIdRes = await publishInitialRelease({
        indicatorId: 'usd-ppi-core',
        referencePeriod: '2026-10',
        actualValue: 0.2,
        sourcePublishedUtcMs: scheduledMs,
        sourceUrl: 'https://www.bls.gov/ppi/',
        confirmWrite: true,
      });
      expect(missingIdRes.ok).toBe(false);
      if (!missingIdRes.ok) {
        expect(missingIdRes.reason).toBe('validation_error');
        expect(missingIdRes.committed).toBe(false);
      }

      mockStore.docs.set('economic_releases/usd-ppi-core__2026-10', {
        ...baseRelease,
        id: 'usd-ppi-core__SPOOFED',
      });
      const mismatchIdRes = await publishInitialRelease({
        indicatorId: 'usd-ppi-core',
        referencePeriod: '2026-10',
        actualValue: 0.2,
        sourcePublishedUtcMs: scheduledMs,
        sourceUrl: 'https://www.bls.gov/ppi/',
        confirmWrite: true,
      });
      expect(mismatchIdRes.ok).toBe(false);
      if (!mismatchIdRes.ok) {
        expect(mismatchIdRes.reason).toBe('validation_error');
        expect(mismatchIdRes.committed).toBe(false);
      }
      expect(mockWriteBatchCommit).not.toHaveBeenCalled();
    });
  });
});
