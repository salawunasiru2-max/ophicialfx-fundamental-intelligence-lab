// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdminAccessStatus } from '../../../contexts/AuthContext';
import { USD_INDICATOR_REGISTRY } from '../../../data/usdIndicatorRegistry';

interface MockAuthState {
  user: { uid: string; email: string; displayName: string } | null;
  isAuthReady: boolean;
  isAuthenticated: boolean;
  isEmailVerified: boolean;
  isAdmin: boolean;
  adminStatus: AdminAccessStatus;
  adminError: string | null;
  authError: string | null;
  isConfigured: boolean;
  isSigningIn: boolean;
  isRefreshingAccess: boolean;
  signIn: ReturnType<typeof vi.fn>;
  signOut: ReturnType<typeof vi.fn>;
  refreshAccessStatus: ReturnType<typeof vi.fn>;
}

const hoisted = vi.hoisted(() => {
  const defaultAuth: MockAuthState = {
    user: {
      uid: 'admin-uid-1',
      email: 'admin@example.com',
      displayName: 'Lead Admin',
    },
    isAuthReady: true,
    isAuthenticated: true,
    isEmailVerified: true,
    isAdmin: true,
    adminStatus: 'admin',
    adminError: null,
    authError: null,
    isConfigured: true,
    isSigningIn: false,
    isRefreshingAccess: false,
    signIn: vi.fn(),
    signOut: vi.fn(),
    refreshAccessStatus: vi.fn(),
  };

  return {
    authState: { ...defaultAuth },
    defaultAuth,
    mockFetchNyFedEffrLast: vi.fn(),
    mockFetchNyFedEffrSearch: vi.fn(),
    mockPlanIndicatorSeedDiffs: vi.fn(),
    mockExecuteIndicatorSeedPlan: vi.fn(),
    mockExecuteControlledUnitLabelSync: vi.fn(),
    mockFetchEconomicReleasesReadOnly: vi.fn(),
    mockFetchSharedMarketSnapshots: vi.fn(),
    mockFetchLockedForecastsForAdminEvaluation: vi.fn(),
    mockFetchVerifiedOutcomes: vi.fn(),
    mockFetchVerifiedAccuracySummaries: vi.fn(),
  };
});

vi.mock('../../../contexts/AuthContext', () => ({
  useAuth: () => hoisted.authState,
}));

vi.mock('../../../lib/firebase', () => ({
  firebaseConfigStatus: { isConfigured: true, missingKeys: [] },
  getFirebaseServices: () => null,
}));

vi.mock('../../../services/nyFedRatesConnectorService', async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import('../../../services/nyFedRatesConnectorService')
    >();
  return {
    ...actual,
    fetchNyFedEffrLast: hoisted.mockFetchNyFedEffrLast,
    fetchNyFedEffrSearch: hoisted.mockFetchNyFedEffrSearch,
    getNyFedEffrCacheEntrySummary: vi.fn(() => null),
    clearNyFedEffrCache: vi.fn(),
  };
});

vi.mock('../../../services/adminIndicatorSeedService', async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import('../../../services/adminIndicatorSeedService')
    >();
  return {
    ...actual,
    planIndicatorSeedDiffs: hoisted.mockPlanIndicatorSeedDiffs,
    executeIndicatorSeedPlan: hoisted.mockExecuteIndicatorSeedPlan,
    executeControlledUnitLabelSync: hoisted.mockExecuteControlledUnitLabelSync,
  };
});

vi.mock('../../../services/firestoreMacroReadService', async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import('../../../services/firestoreMacroReadService')
    >();
  return {
    ...actual,
    fetchEconomicReleasesReadOnly: hoisted.mockFetchEconomicReleasesReadOnly,
  };
});

vi.mock('../../../services/marketSnapshotService', () => ({
  fetchSharedMarketSnapshots: hoisted.mockFetchSharedMarketSnapshots,
  createSharedMarketSnapshot: vi.fn(),
  backfillSharedMarketSnapshot: vi.fn(),
}));

vi.mock('../../../services/forecastEvaluationService', () => ({
  fetchLockedForecastsForAdminEvaluation:
    hoisted.mockFetchLockedForecastsForAdminEvaluation,
  fetchVerifiedOutcomes: hoisted.mockFetchVerifiedOutcomes,
  evaluateAndPersistVerifiedOutcome: vi.fn(),
  fetchVerifiedAccuracySummaries: hoisted.mockFetchVerifiedAccuracySummaries,
  recomputeVerifiedAccuracySummaries: vi.fn(),
}));

import { AdminIndicatorSeedDryRunCard } from '../AdminIndicatorSeedDryRunCard';
import { AdminReleaseManagementView } from '../AdminReleaseManagementView';
import { NyFedEffrPreviewCard } from '../NyFedEffrPreviewCard';
import { OverviewView } from '../OverviewView';

describe('Phase 3 UI wording cleanup and relocation', () => {
  beforeEach(() => {
    hoisted.authState = { ...hoisted.defaultAuth };
    hoisted.mockFetchNyFedEffrLast.mockReset();
    hoisted.mockFetchNyFedEffrSearch.mockReset();
    hoisted.mockPlanIndicatorSeedDiffs.mockReset();
    hoisted.mockExecuteIndicatorSeedPlan.mockReset();
    hoisted.mockExecuteControlledUnitLabelSync.mockReset();
    hoisted.mockFetchEconomicReleasesReadOnly.mockResolvedValue({
      status: 'empty',
      data: [],
      fetchedAtIso: '2026-12-17T08:40:00.000Z',
    });
    hoisted.mockFetchSharedMarketSnapshots.mockResolvedValue({
      status: 'empty',
      data: [],
      fetchedAtIso: '2026-12-17T08:40:00.000Z',
    });
    hoisted.mockFetchLockedForecastsForAdminEvaluation.mockResolvedValue({
      status: 'empty',
      data: [],
      fetchedAtIso: '2026-12-17T08:40:00.000Z',
    });
    hoisted.mockFetchVerifiedOutcomes.mockResolvedValue({
      status: 'empty',
      data: [],
      fetchedAtIso: '2026-12-17T08:40:00.000Z',
    });
    hoisted.mockFetchVerifiedAccuracySummaries.mockResolvedValue({
      status: 'empty',
      data: [],
      fetchedAtIso: '2026-12-17T08:40:00.000Z',
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('presents NyFedEffrPreviewCard as a permanent read-only reader while retaining timing notice and rate distinctions', async () => {
    const user = userEvent.setup();
    hoisted.mockFetchNyFedEffrLast.mockResolvedValueOnce({
      ok: true,
      endpointKind: 'last',
      requestUrl: 'https://markets.newyorkfed.org/api/rates/unsecured/effr/last/1.json',
      sourceAgency: 'Federal Reserve Bank of New York',
      retrievedAt: '2026-12-17T14:00:00.000Z',
      httpStatus: 200,
      fromCache: false,
      coalesced: false,
      revisedCount: 0,
      observations: [
        {
          observationDate: '2026-12-16',
          percentRate: 4.33,
          targetRateFrom: 4.25,
          targetRateTo: 4.5,
          fomcTargetBounds: {
            lowerPercent: 4.25,
            upperPercent: 4.5,
            regime: 'target_range',
          },
          isRevised: false,
          revisionIndicator: '',
          volumeInBillions: 102,
          percentiles: null,
          intradayStats: null,
          methodologyEra: 'post-2016-volume-percentiles',
        },
      ],
    });

    render(<NyFedEffrPreviewCard />);

    expect(
      screen.getByRole('region', { name: /Official NY Fed EFFR Browser Reader/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/READ-ONLY NY FED MARKETS DATA API · SIMPLE CORS GET/i),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        /Manual on-demand official data retrieval from the Federal Reserve Bank of New York API/i,
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Daily Post-Effective Timing Notice:/i),
    ).toBeInTheDocument();

    expect(screen.queryByText(/TEMPORARY READ-ONLY/i)).not.toBeInTheDocument();
    expect(
      screen.queryByText(/simple-CORS GET check/i),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText(/Verification Notice/i),
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /^Fetch EFFR$/i }));

    expect(await screen.findAllByText('4.33%')).not.toHaveLength(0);
    expect(screen.getByText('4.25% – 4.50%')).toBeInTheDocument();
    expect(screen.getByText('Publication Timing')).toBeInTheDocument();
    expect(screen.queryByText('Verification Scope')).not.toBeInTheDocument();
  });

  it('removes AdminIndicatorSeedDryRunCard and raw /admins/{uid} paths from OverviewView across auth states', () => {
    const authStates: Array<Partial<MockAuthState>> = [
      { isAuthenticated: false, isEmailVerified: false, isAdmin: false, adminStatus: 'signed_out', user: null },
      { isAuthenticated: true, isEmailVerified: true, isAdmin: false, adminStatus: 'missing' },
      { isAuthenticated: true, isEmailVerified: false, isAdmin: false, adminStatus: 'unverified' },
      { isAuthenticated: true, isEmailVerified: true, isAdmin: false, adminStatus: 'permission_denied', adminError: null },
      { isAuthenticated: true, isEmailVerified: true, isAdmin: false, adminStatus: 'error', adminError: null },
      { isAuthReady: true, isAuthenticated: true, isEmailVerified: true, isAdmin: true, adminStatus: 'loading' },
      { isAuthenticated: true, isEmailVerified: true, isAdmin: true, adminStatus: 'admin' },
    ];

    for (const overrides of authStates) {
      hoisted.authState = { ...hoisted.defaultAuth, ...overrides };
      const { container } = render(<OverviewView onNavigate={vi.fn()} />);

      expect(container.textContent).not.toContain('/admins/{uid}');
      expect(
        screen.queryByRole('region', {
          name: /Admin Registry Maintenance and Indicator Synchronization/i,
        }),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: /Preview Indicator Seed/i }),
      ).not.toBeInTheDocument();
      cleanup();
    }

    // Preserves actionable adminError diagnostic message when supplied by Firebase layer
    hoisted.authState = {
      ...hoisted.defaultAuth,
      isAdmin: false,
      adminStatus: 'permission_denied',
      adminError: 'Actionable Firestore permission error message.',
    };
    render(<OverviewView onNavigate={vi.fn()} />);
    expect(
      screen.getByText('Actionable Firestore permission error message.'),
    ).toBeInTheDocument();
  });

  it('mounts AdminIndicatorSeedDryRunCard exclusively inside authorized AdminReleaseManagementView below existing tabs without auto-reads', () => {
    // Non-admin cannot see the seed card or admin tabs
    hoisted.authState = {
      ...hoisted.defaultAuth,
      isAdmin: false,
      adminStatus: 'missing',
    };
    render(<AdminReleaseManagementView />);
    expect(
      screen.getByRole('heading', {
        name: /Official Economic Release Management Restricted/i,
      }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('region', {
        name: /Admin Registry Maintenance and Indicator Synchronization/i,
      }),
    ).not.toBeInTheDocument();
    cleanup();

    // Authorized Admin sees exact 6 workflow tabs plus the relocated maintenance section below
    hoisted.authState = { ...hoisted.defaultAuth };
    render(<AdminReleaseManagementView />);

    const tablist = screen.getByRole('tablist', {
      name: /Admin Release Workflows/i,
    });
    const tabs = within(tablist).getAllByRole('tab');
    expect(tabs).toHaveLength(6);
    expect(tabs.map((t) => t.textContent)).toEqual([
      expect.stringMatching(/Scheduled Releases/i),
      expect.stringMatching(/Publish Official Actual/i),
      expect.stringMatching(/Mark Missing/i),
      expect.stringMatching(/Record Official Revision/i),
      expect.stringMatching(/Shared Market Snapshots/i),
      expect.stringMatching(/Verified Outcomes & Accuracy/i),
    ]);

    const seedSection = screen.getByRole('region', {
      name: /Admin Registry Maintenance and Indicator Synchronization/i,
    });
    expect(seedSection).toBeInTheDocument();

    // Mounting the card must not trigger automatic indicator reads or writes
    expect(hoisted.mockPlanIndicatorSeedDiffs).not.toHaveBeenCalled();
    expect(hoisted.mockExecuteIndicatorSeedPlan).not.toHaveBeenCalled();
    expect(hoisted.mockExecuteControlledUnitLabelSync).not.toHaveBeenCalled();
  });

  it('displays dynamic registry count, Admin Registry Maintenance copy, and no raw /indicators prose in AdminIndicatorSeedDryRunCard', () => {
    const registryCount = USD_INDICATOR_REGISTRY.length;
    const { container } = render(<AdminIndicatorSeedDryRunCard />);

    expect(
      screen.getByText(/ADMIN REGISTRY MAINTENANCE · READ-ONLY DRY RUN & SYNC/i),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', {
        name: new RegExp(`^Create ${registryCount} Indicators$`, 'i'),
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        new RegExp(`seed all ${registryCount} initial documents`, 'i'),
      ),
    ).toBeInTheDocument();

    expect(container.textContent).not.toContain('TEMPORARY ADMIN DIAGNOSTIC');
    expect(container.textContent).not.toContain('/indicators');
  });
});
