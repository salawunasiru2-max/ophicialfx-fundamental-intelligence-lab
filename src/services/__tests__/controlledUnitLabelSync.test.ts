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
    toJSON: () => ({
      seconds: Math.floor(ms / 1000),
      nanoseconds: 0,
      type: 'timestamp',
    }),
    valueOf: () => String(ms),
  } as unknown as Timestamp;
}

function makeMockUser(uid: string, emailVerified = true): User {
  return {
    uid,
    email: `${uid}@example.com`,
    emailVerified,
    getIdTokenResult: vi.fn(async () => ({
      claims: { email_verified: emailVerified },
    })),
  } as unknown as User;
}

const mockState = vi.hoisted(() => ({
  currentUser: null as User | null,
  getDocsFromServerImpl: vi.fn(),
  batchSetCalls: [] as Array<{ docPath: string; data: Record<string, unknown> }>,
  batchUpdateCalls: [] as Array<{
    docPath: string;
    data: Record<string, unknown>;
  }>,
  batchCommitImpl: vi.fn(async () => undefined),
  adminMarkerImpl: vi.fn(
    async (): Promise<{
      status: 'admin' | 'missing' | 'permission_denied' | 'error';
      message?: string;
    }> => ({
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
import {
  CONTROLLED_UNIT_LABEL_SYNC_TARGETS,
  executeControlledUnitLabelSync,
  toComparableIndicatorPayload,
} from '../adminIndicatorSeedService';

function makeSnapshot(
  docs: Array<{ id: string; data: Record<string, unknown> }>,
) {
  return {
    size: docs.length,
    docs: docs.map((entry) => ({
      id: entry.id,
      data: () => entry.data,
    })),
  };
}

const LEGACY_LABEL_BY_ID = new Map(
  CONTROLLED_UNIT_LABEL_SYNC_TARGETS.map((t) => [
    t.indicatorId,
    t.expectedExistingUnitLabel,
  ]),
);

function buildPreSyncDocs(
  overridesById: Record<string, Record<string, unknown>> = {},
): Array<{ id: string; data: Record<string, unknown> }> {
  return USD_INDICATOR_REGISTRY.map((def) => {
    const legacyLabel = LEGACY_LABEL_BY_ID.get(
      def.id as (typeof CONTROLLED_UNIT_LABEL_SYNC_TARGETS)[number]['indicatorId'],
    );
    const baseData: Record<string, unknown> = {
      ...toComparableIndicatorPayload(def),
      ...(legacyLabel ? { unitLabel: legacyLabel } : {}),
      updatedAt: makeTimestamp(1_700_000_000_000),
    };
    return {
      id: def.id,
      data: {
        ...baseData,
        ...(overridesById[def.id] ?? {}),
      },
    };
  });
}

function buildPostSyncDocs(): Array<{
  id: string;
  data: Record<string, unknown>;
}> {
  return USD_INDICATOR_REGISTRY.map((def) => ({
    id: def.id,
    data: {
      ...toComparableIndicatorPayload(def),
      updatedAt: makeTimestamp(1_700_000_999_000),
    },
  }));
}

describe('Controlled Indicator Unit-Label Synchronization Safeguards', () => {
  beforeEach(() => {
    mockState.currentUser = makeMockUser('uid-admin-1', true);
    mockState.getDocsFromServerImpl.mockReset();
    mockState.batchSetCalls = [];
    mockState.batchUpdateCalls = [];
    mockState.batchCommitImpl.mockReset();
    mockState.batchCommitImpl.mockResolvedValue(undefined);
    mockState.adminMarkerImpl.mockReset();
    mockState.adminMarkerImpl.mockResolvedValue({ status: 'admin' });
  });

  it('freezes the exact 9 allowlisted indicators and old -> new unitLabel transitions', () => {
    expect(Object.isFrozen(CONTROLLED_UNIT_LABEL_SYNC_TARGETS)).toBe(true);
    expect(CONTROLLED_UNIT_LABEL_SYNC_TARGETS).toEqual([
      {
        indicatorId: 'usd-jolts-hires',
        expectedExistingUnitLabel: 'Millions of Hires / Rate (%)',
        expectedNewUnitLabel: 'Millions of Hires',
      },
      {
        indicatorId: 'usd-jolts-quits',
        expectedExistingUnitLabel: 'Millions of Quits / Rate (%)',
        expectedNewUnitLabel: 'Millions of Quits',
      },
      {
        indicatorId: 'usd-pce-core',
        expectedExistingUnitLabel: 'Index / % Change (MoM, YoY)',
        expectedNewUnitLabel: 'MoM % Change (Non-Annualized, SA)',
      },
      {
        indicatorId: 'usd-ahe',
        expectedExistingUnitLabel: 'USD / % Change (MoM, YoY)',
        expectedNewUnitLabel: 'Derived MoM % Change (SA)',
      },
      {
        indicatorId: 'usd-cpi-headline',
        expectedExistingUnitLabel: 'Index / % Change (MoM, YoY)',
        expectedNewUnitLabel: 'Derived MoM % Change (SA)',
      },
      {
        indicatorId: 'usd-cpi-core',
        expectedExistingUnitLabel: 'Index / % Change (MoM, YoY)',
        expectedNewUnitLabel: 'Derived MoM % Change (SA)',
      },
      {
        indicatorId: 'usd-ppi-headline',
        expectedExistingUnitLabel: 'Index / % Change (MoM, YoY)',
        expectedNewUnitLabel: 'Derived MoM % Change (SA)',
      },
      {
        indicatorId: 'usd-ppi-core',
        expectedExistingUnitLabel: 'Index / % Change (MoM, YoY)',
        expectedNewUnitLabel: 'Derived MoM % Change (SA)',
      },
      {
        indicatorId: 'usd-pce-headline',
        expectedExistingUnitLabel: 'Index / % Change (MoM, YoY)',
        expectedNewUnitLabel: 'MoM % Change (Non-Annualized, SA)',
      },
    ]);
  });

  it('synchronizes strictly the 9 allowlisted unitLabel fields (+ updatedAt) with pre-read, commit, and server readback verification', async () => {
    mockState.getDocsFromServerImpl
      .mockResolvedValueOnce(makeSnapshot(buildPreSyncDocs()))
      .mockResolvedValueOnce(makeSnapshot(buildPostSyncDocs()));

    const result = await executeControlledUnitLabelSync({ confirmWrite: true });

    expect(result.executed).toBe(true);
    expect(result.aborted).toBe(false);
    expect(result.reason).toBe('success');
    expect(mockState.getDocsFromServerImpl).toHaveBeenCalledTimes(2);
    expect(mockState.batchSetCalls).toHaveLength(0);
    expect(mockState.batchCommitImpl).toHaveBeenCalledTimes(1);

    // Strictly 9 document updates, strictly `unitLabel` and `updatedAt` only
    expect(mockState.batchUpdateCalls).toHaveLength(9);
    expect(mockState.batchUpdateCalls.map((call) => call.docPath)).toEqual([
      'indicators/usd-jolts-hires',
      'indicators/usd-jolts-quits',
      'indicators/usd-pce-core',
      'indicators/usd-ahe',
      'indicators/usd-cpi-headline',
      'indicators/usd-cpi-core',
      'indicators/usd-ppi-headline',
      'indicators/usd-ppi-core',
      'indicators/usd-pce-headline',
    ]);

    for (const call of mockState.batchUpdateCalls) {
      expect(Object.keys(call.data).sort()).toEqual(['unitLabel', 'updatedAt']);
      expect(call.data.updatedAt).toBe(mockState.serverTimestampSentinel);
      expect('id' in call.data).toBe(false);
      expect('code' in call.data).toBe(false);
      expect('summary' in call.data).toBe(false);
      expect('feedStatus' in call.data).toBe(false);
    }

    expect(mockState.batchUpdateCalls.map((c) => c.data.unitLabel)).toEqual([
      'Millions of Hires',
      'Millions of Quits',
      'MoM % Change (Non-Annualized, SA)',
      'Derived MoM % Change (SA)',
      'Derived MoM % Change (SA)',
      'Derived MoM % Change (SA)',
      'Derived MoM % Change (SA)',
      'Derived MoM % Change (SA)',
      'MoM % Change (Non-Annualized, SA)',
    ]);

    expect(result.documentResults).toHaveLength(9);
    expect(
      result.documentResults.every(
        (docRes) => docRes.status === 'updated' && docRes.verifiedOnServer,
      ),
    ).toBe(true);
    expect(result.documentResults[3]).toEqual(
      expect.objectContaining({
        indicatorId: 'usd-ahe',
        code: 'AHE',
        previousUnitLabel: 'USD / % Change (MoM, YoY)',
        newUnitLabel: 'Derived MoM % Change (SA)',
        status: 'updated',
        verifiedOnServer: true,
      }),
    );
    expect(result.documentResults[8]).toEqual(
      expect.objectContaining({
        indicatorId: 'usd-pce-headline',
        code: 'PCE-HEADLINE',
        previousUnitLabel: 'Index / % Change (MoM, YoY)',
        newUnitLabel: 'MoM % Change (Non-Annualized, SA)',
        status: 'updated',
        verifiedOnServer: true,
      }),
    );
  });

  it('safely updates only the 6 newly standardized indicators when the 3 previously synced targets already match Firestore', async () => {
    const partialPreSync = buildPreSyncDocs({
      'usd-jolts-hires': { unitLabel: 'Millions of Hires' },
      'usd-jolts-quits': { unitLabel: 'Millions of Quits' },
      'usd-pce-core': { unitLabel: 'MoM % Change (Non-Annualized, SA)' },
    });

    mockState.getDocsFromServerImpl
      .mockResolvedValueOnce(makeSnapshot(partialPreSync))
      .mockResolvedValueOnce(makeSnapshot(buildPostSyncDocs()));

    const result = await executeControlledUnitLabelSync({ confirmWrite: true });

    expect(result.executed).toBe(true);
    expect(result.aborted).toBe(false);
    expect(result.reason).toBe('success');
    expect(mockState.batchUpdateCalls).toHaveLength(6);
    expect(mockState.batchUpdateCalls.map((call) => call.docPath)).toEqual([
      'indicators/usd-ahe',
      'indicators/usd-cpi-headline',
      'indicators/usd-cpi-core',
      'indicators/usd-ppi-headline',
      'indicators/usd-ppi-core',
      'indicators/usd-pce-headline',
    ]);
    for (const call of mockState.batchUpdateCalls) {
      expect(Object.keys(call.data).sort()).toEqual(['unitLabel', 'updatedAt']);
    }

    expect(result.documentResults.slice(0, 3).every((r) => r.status === 'skipped' && r.verifiedOnServer)).toBe(true);
    expect(result.documentResults.slice(3).every((r) => r.status === 'updated' && r.verifiedOnServer)).toBe(true);
  });

  it('performs zero reads and zero writes when explicit confirmation is absent', async () => {
    const result = await executeControlledUnitLabelSync({
      confirmWrite: false,
    });

    expect(result.executed).toBe(false);
    expect(result.aborted).toBe(true);
    expect(result.reason).toBe('confirmation_required');
    expect(mockState.getDocsFromServerImpl).not.toHaveBeenCalled();
    expect(mockState.batchUpdateCalls).toHaveLength(0);
    expect(mockState.batchCommitImpl).not.toHaveBeenCalled();
    expect(result.documentResults.every((d) => d.status === 'skipped')).toBe(
      true,
    );
  });

  it('rejects unauthenticated, unverified-email, and non-admin users without reading or writing /indicators', async () => {
    mockState.currentUser = null;
    const unauth = await executeControlledUnitLabelSync({ confirmWrite: true });
    expect(unauth.executed).toBe(false);
    expect(unauth.aborted).toBe(true);
    expect(unauth.reason).toBe('unauthorized');

    mockState.currentUser = makeMockUser('uid-unverified', false);
    const unverified = await executeControlledUnitLabelSync({
      confirmWrite: true,
    });
    expect(unverified.executed).toBe(false);
    expect(unverified.aborted).toBe(true);
    expect(unverified.reason).toBe('unauthorized');

    mockState.currentUser = makeMockUser('uid-regular-user', true);
    mockState.adminMarkerImpl.mockResolvedValueOnce({ status: 'missing' });
    const nonAdmin = await executeControlledUnitLabelSync({
      confirmWrite: true,
    });
    expect(nonAdmin.executed).toBe(false);
    expect(nonAdmin.aborted).toBe(true);
    expect(nonAdmin.reason).toBe('unauthorized');

    expect(mockState.getDocsFromServerImpl).not.toHaveBeenCalled();
    expect(mockState.batchUpdateCalls).toHaveLength(0);
    expect(mockState.batchCommitImpl).not.toHaveBeenCalled();
  });

  it('aborts without writing when an existing Firestore label differs from the expected old value', async () => {
    mockState.getDocsFromServerImpl.mockResolvedValueOnce(
      makeSnapshot(
        buildPreSyncDocs({
          'usd-pce-core': { unitLabel: 'MoM % Change (SA)' },
        }),
      ),
    );

    const result = await executeControlledUnitLabelSync({ confirmWrite: true });

    expect(result.executed).toBe(false);
    expect(result.aborted).toBe(true);
    expect(result.reason).toBe('precondition_failed');
    expect(result.message).toContain('usd-pce-core');
    expect(mockState.batchUpdateCalls).toHaveLength(0);
    expect(mockState.batchCommitImpl).not.toHaveBeenCalled();
  });

  it('aborts without writing when current registry unitLabel values have drifted', async () => {
    mockState.getDocsFromServerImpl.mockResolvedValueOnce(
      makeSnapshot(buildPreSyncDocs()),
    );

    const modifiedRegistry = USD_INDICATOR_REGISTRY.map((def) =>
      def.id === 'usd-pce-core'
        ? { ...def, unitLabel: 'Drifted Registry Label (%)' }
        : def,
    );

    const result = await executeControlledUnitLabelSync({
      confirmWrite: true,
      registryOverride: modifiedRegistry,
    });

    expect(result.executed).toBe(false);
    expect(result.aborted).toBe(true);
    expect(result.reason).toBe('invalid_registry');
    expect(result.message).toContain('usd-pce-core');
    expect(mockState.batchUpdateCalls).toHaveLength(0);
    expect(mockState.batchCommitImpl).not.toHaveBeenCalled();
  });

  it('aborts when extra updates, extra field diffs, creates, extra docs, or conflicts exist', async () => {
    // 1) Extra indicator update (usd-nfp has summary diff -> 4 updates total)
    mockState.getDocsFromServerImpl.mockResolvedValueOnce(
      makeSnapshot(
        buildPreSyncDocs({
          'usd-nfp': { summary: 'Outdated NFP summary' },
        }),
      ),
    );
    const extraUpdate = await executeControlledUnitLabelSync({
      confirmWrite: true,
    });
    expect(extraUpdate.executed).toBe(false);
    expect(extraUpdate.reason).toBe('precondition_failed');

    // 2) Extra non-unitLabel diff on one of the 3 target docs
    mockState.getDocsFromServerImpl.mockResolvedValueOnce(
      makeSnapshot(
        buildPreSyncDocs({
          'usd-jolts-hires': {
            unitLabel: 'Millions of Hires / Rate (%)',
            summary: 'Drifted JOLTS hires summary',
          },
        }),
      ),
    );
    const extraFieldDiff = await executeControlledUnitLabelSync({
      confirmWrite: true,
    });
    expect(extraFieldDiff.executed).toBe(false);
    expect(extraFieldDiff.reason).toBe('precondition_failed');

    // 3) Creates present (only 21 docs in Firestore)
    const missingOneDoc = buildPreSyncDocs().filter(
      (doc) => doc.id !== 'usd-cpi-core',
    );
    mockState.getDocsFromServerImpl.mockResolvedValueOnce(
      makeSnapshot(missingOneDoc),
    );
    const withCreates = await executeControlledUnitLabelSync({
      confirmWrite: true,
    });
    expect(withCreates.executed).toBe(false);
    expect(withCreates.reason).toBe('precondition_failed');

    // 4) Extra unexpected document in Firestore (23 docs total)
    const extraUnexpectedDoc = [
      ...buildPreSyncDocs(),
      { id: 'usd-unexpected', data: { id: 'usd-unexpected', code: 'X' } },
    ];
    mockState.getDocsFromServerImpl.mockResolvedValueOnce(
      makeSnapshot(extraUnexpectedDoc),
    );
    const withExtraDoc = await executeControlledUnitLabelSync({
      confirmWrite: true,
    });
    expect(withExtraDoc.executed).toBe(false);
    expect(withExtraDoc.reason).toBe('precondition_failed');

    // 5) Conflict present (immutable code mismatch on another indicator)
    mockState.getDocsFromServerImpl.mockResolvedValueOnce(
      makeSnapshot(
        buildPreSyncDocs({
          'usd-gdp': { code: 'WRONG-CODE' },
        }),
      ),
    );
    const withConflict = await executeControlledUnitLabelSync({
      confirmWrite: true,
    });
    expect(withConflict.executed).toBe(false);
    expect(withConflict.reason).toBe('precondition_failed');

    expect(mockState.batchSetCalls).toHaveLength(0);
    expect(mockState.batchUpdateCalls).toHaveLength(0);
    expect(mockState.batchCommitImpl).not.toHaveBeenCalled();
  });

  it('aborts without writing when all 9 allowlisted documents are already synchronized', async () => {
    mockState.getDocsFromServerImpl.mockResolvedValueOnce(
      makeSnapshot(buildPostSyncDocs()),
    );

    const result = await executeControlledUnitLabelSync({ confirmWrite: true });

    expect(result.executed).toBe(false);
    expect(result.aborted).toBe(true);
    expect(result.reason).toBe('precondition_failed');
    expect(mockState.batchUpdateCalls).toHaveLength(0);
    expect(mockState.batchCommitImpl).not.toHaveBeenCalled();
  });

  it('rejects unapproved unitLabel values on the newly added indicators without writing', async () => {
    mockState.getDocsFromServerImpl.mockResolvedValueOnce(
      makeSnapshot(
        buildPreSyncDocs({
          'usd-ahe': { unitLabel: 'Unexpected AHE Unit' },
        }),
      ),
    );

    const result = await executeControlledUnitLabelSync({ confirmWrite: true });

    expect(result.executed).toBe(false);
    expect(result.aborted).toBe(true);
    expect(result.reason).toBe('precondition_failed');
    expect(result.message).toContain('usd-ahe');
    expect(mockState.batchUpdateCalls).toHaveLength(0);
    expect(mockState.batchCommitImpl).not.toHaveBeenCalled();
  });

  it('does not retry failed batch commits and reports per-document failures clearly', async () => {
    mockState.getDocsFromServerImpl.mockResolvedValueOnce(
      makeSnapshot(buildPreSyncDocs()),
    );
    mockState.batchCommitImpl.mockRejectedValueOnce({
      code: 'permission-denied',
      message: 'Missing or insufficient permissions',
    });

    const result = await executeControlledUnitLabelSync({ confirmWrite: true });

    expect(mockState.batchCommitImpl).toHaveBeenCalledTimes(1);
    expect(result.executed).toBe(false);
    expect(result.aborted).toBe(false);
    expect(result.reason).toBe('write_failed');
    expect(result.documentResults).toHaveLength(9);
    expect(result.documentResults.every((d) => d.status === 'failed')).toBe(
      true,
    );
  });
});
