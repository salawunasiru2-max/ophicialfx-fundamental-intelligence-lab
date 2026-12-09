import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Timestamp } from 'firebase/firestore';
import type { User } from 'firebase/auth';

function makeTimestamp(ms: number): Timestamp {
  return {
    seconds: Math.floor(ms / 1000),
    nanoseconds: 0,
    toDate: () => new Date(ms),
    toMillis: () => ms,
    isEqual: () => false,
    toJSON: () => ({ seconds: Math.floor(ms / 1000), nanoseconds: 0, type: 'timestamp' }),
    valueOf: () => String(ms),
  } as unknown as Timestamp;
}

function makeMockUser(uid: string): User {
  return {
    uid,
    email: `${uid}@example.com`,
    emailVerified: true,
    getIdTokenResult: vi.fn(async () => ({
      claims: { email_verified: true },
    })),
  } as unknown as User;
}

const mockState = vi.hoisted(() => ({
  currentUser: null as User | null,
  getDocsFromServerImpl: vi.fn(),
  batchSetCalls: [] as Array<{ docPath: string; data: Record<string, unknown> }>,
  batchUpdateCalls: [] as Array<{ docPath: string; data: Record<string, unknown> }>,
  batchCommitImpl: vi.fn(async () => undefined),
  adminMarkerImpl: vi.fn(
    async (): Promise<{ status: 'admin' | 'missing' | 'error' }> => ({
      status: 'admin',
    }),
  ),
  serverTimestampSentinel: { __type: 'serverTimestamp' },
  mockDb: { __type: 'mockDb' },
}));

vi.mock('../../lib/firebase', () => ({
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
  readCurrentUserAdminMarker: (...args: unknown[]) =>
    mockState.adminMarkerImpl(...(args as [])),
}));

vi.mock('firebase/firestore', () => ({
  collection: (_db: unknown, ...pathSegments: string[]) => ({
    __kind: 'collection',
    pathSegments,
  }),
  doc: (_db: unknown, ...pathSegments: string[]) => ({
    __kind: 'doc',
    id: pathSegments[pathSegments.length - 1],
    path: pathSegments.join('/'),
  }),
  getDocsFromServer: (target: unknown) => mockState.getDocsFromServerImpl(target),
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
}));

import { USD_INDICATOR_REGISTRY } from '../../data/usdIndicatorRegistry';
import { toComparableIndicatorPayload } from '../../services/adminIndicatorSeedService';
import {
  runAdminCreate22IndicatorsWorkflow,
  verifySeededIndicatorsFromServer,
} from '../../components/views/AdminIndicatorSeedDryRunCard';

function makeSnapshot(docs: Array<{ id: string; data: Record<string, unknown> }>) {
  return {
    size: docs.length,
    docs: docs.map((entry) => ({
      id: entry.id,
      data: () => entry.data,
    })),
  };
}

describe('Temporary Admin Create 22 Indicators Workflow', () => {
  beforeEach(() => {
    mockState.currentUser = makeMockUser('uid-admin-1');
    mockState.getDocsFromServerImpl.mockReset();
    mockState.batchSetCalls = [];
    mockState.batchUpdateCalls = [];
    mockState.batchCommitImpl.mockReset();
    mockState.batchCommitImpl.mockResolvedValue(undefined);
    mockState.adminMarkerImpl.mockReset();
    mockState.adminMarkerImpl.mockResolvedValue({ status: 'admin' });
  });

  it('aborts without writing when user is unauthenticated or not Admin', async () => {
    mockState.currentUser = null;
    const unauthReport = await runAdminCreate22IndicatorsWorkflow();
    expect(unauthReport.outcome).toBe('aborted');
    expect(unauthReport.createdCount).toBe(0);
    expect(mockState.batchCommitImpl).not.toHaveBeenCalled();

    mockState.currentUser = makeMockUser('uid-non-admin');
    mockState.adminMarkerImpl.mockResolvedValueOnce({ status: 'missing' });
    const nonAdminReport = await runAdminCreate22IndicatorsWorkflow();
    expect(nonAdminReport.outcome).toBe('aborted');
    expect(nonAdminReport.createdCount).toBe(0);
    expect(mockState.batchCommitImpl).not.toHaveBeenCalled();
  });

  it('aborts without writing if recalculated plan is not strictly 22 creates, 0 updates, 0 conflicts', async () => {
    const first = USD_INDICATOR_REGISTRY[0];
    // Simulate 1 existing doc -> 21 creates, 1 unchanged
    mockState.getDocsFromServerImpl.mockResolvedValueOnce(
      makeSnapshot([
        {
          id: first.id,
          data: {
            ...toComparableIndicatorPayload(first),
            updatedAt: makeTimestamp(1_700_000_000_000),
          },
        },
      ]),
    );

    const report = await runAdminCreate22IndicatorsWorkflow();
    expect(report.outcome).toBe('aborted');
    expect(report.createdCount).toBe(0);
    expect(report.remainingCount).toBe(21);
    expect(mockState.batchCommitImpl).not.toHaveBeenCalled();
    expect(mockState.batchSetCalls).toHaveLength(0);
  });

  it('executes confirmWrite=true applyUpdates=false when plan is 22/0/0 and verifies all 22 docs from server', async () => {
    // 1st server read (planIndicatorSeedDiffs): empty /indicators collection -> 22 creates
    mockState.getDocsFromServerImpl.mockResolvedValueOnce(makeSnapshot([]));

    // 2nd server read (verifySeededIndicatorsFromServer): all 22 docs present with server timestamp
    const serverDocs = USD_INDICATOR_REGISTRY.map((def) => ({
      id: def.id,
      data: {
        ...toComparableIndicatorPayload(def),
        updatedAt: makeTimestamp(1_700_000_123_000),
      },
    }));
    mockState.getDocsFromServerImpl.mockResolvedValueOnce(makeSnapshot(serverDocs));

    const phases: string[] = [];
    const report = await runAdminCreate22IndicatorsWorkflow({
      onPhase: (phase) => phases.push(phase),
    });

    expect(phases.length).toBeGreaterThanOrEqual(3);
    expect(mockState.batchCommitImpl).toHaveBeenCalledTimes(1);
    expect(mockState.batchSetCalls).toHaveLength(22);
    expect(mockState.batchUpdateCalls).toHaveLength(0);

    expect(report.outcome).toBe('success');
    expect(report.createdCount).toBe(22);
    expect(report.verifiedCount).toBe(22);
    expect(report.failedCount).toBe(0);
    expect(report.remainingCount).toBe(0);
    expect(report.verifiedIds).toHaveLength(22);
  });

  it('does not retry failed writes and reports failed/remaining counts cleanly', async () => {
    mockState.getDocsFromServerImpl.mockResolvedValueOnce(makeSnapshot([]));
    mockState.batchCommitImpl.mockRejectedValueOnce({
      code: 'permission-denied',
      message: 'Missing or insufficient permissions',
    });

    const report = await runAdminCreate22IndicatorsWorkflow();
    expect(mockState.batchCommitImpl).toHaveBeenCalledTimes(1);
    expect(report.outcome).toBe('error');
    expect(report.createdCount).toBe(0);
    expect(report.verifiedCount).toBe(0);
    expect(report.failedCount).toBe(22);
    expect(report.remainingCount).toBe(22);
  });

  it('detects missing or mismatched documents during server read-back verification', async () => {
    // Only 21 docs returned, and the 1st doc has a summary mismatch
    const partialDocs = USD_INDICATOR_REGISTRY.slice(0, 21).map((def, idx) => ({
      id: def.id,
      data: {
        ...toComparableIndicatorPayload(def),
        ...(idx === 0 ? { summary: 'Mismatched summary' } : {}),
        updatedAt: makeTimestamp(1_700_000_123_000),
      },
    }));
    mockState.getDocsFromServerImpl.mockResolvedValueOnce(makeSnapshot(partialDocs));

    const verification = await verifySeededIndicatorsFromServer();
    expect(verification.verifiedCount).toBe(20);
    expect(verification.failedCount).toBe(2);
    expect(verification.remainingCount).toBe(1);
    expect(verification.issues).toHaveLength(2);
  });
});
