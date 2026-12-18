// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Timestamp } from 'firebase/firestore';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdminAccessStatus } from '../../../contexts/AuthContext';
import type { EconomicReleaseDoc, ReleaseRevisionDoc } from '../../../types/macro';
import { Sidebar } from '../../layout/Sidebar';
import { AdminReleaseManagementView } from '../AdminReleaseManagementView';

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
    mockFetchEconomicReleasesReadOnly: vi.fn(),
    mockFetchReleaseRevisionsReadOnly: vi.fn(),
    mockCreateScheduledRelease: vi.fn(),
    mockPublishInitialRelease: vi.fn(),
    mockMarkReleaseMissing: vi.fn(),
    mockRecordOfficialRevision: vi.fn(),
    mockFetchSharedMarketSnapshots: vi.fn(),
    mockCreateSharedMarketSnapshot: vi.fn(),
    mockBackfillSharedMarketSnapshot: vi.fn(),
    mockFetchLockedForecastsForAdminEvaluation: vi.fn(),
    mockFetchVerifiedOutcomes: vi.fn(),
    mockEvaluateAndPersistVerifiedOutcome: vi.fn(),
    mockFetchVerifiedAccuracySummaries: vi.fn(),
    mockRecomputeVerifiedAccuracySummaries: vi.fn(),
    mockFetchVerifiedBlsSeriesViaBrowserGet: vi.fn(),
    mockGetBlsConnectorStatus: vi.fn(),
    mockFetchBlsInflationIndicator: vi.fn(),
    mockFetchBeaIndicatorSnapshot: vi.fn(),
    mockFetchNyFedEffrLast: vi.fn(),
  };
});

vi.mock('../../../contexts/AuthContext', () => ({
  useAuth: () => hoisted.authState,
}));

vi.mock('../../../services/firestoreMacroReadService', async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import('../../../services/firestoreMacroReadService')
    >();
  return {
    ...actual,
    fetchEconomicReleasesReadOnly: hoisted.mockFetchEconomicReleasesReadOnly,
    fetchReleaseRevisionsReadOnly: hoisted.mockFetchReleaseRevisionsReadOnly,
  };
});

vi.mock('../../../services/adminReleaseWriterService', () => ({
  createScheduledRelease: hoisted.mockCreateScheduledRelease,
  publishInitialRelease: hoisted.mockPublishInitialRelease,
  markReleaseMissing: hoisted.mockMarkReleaseMissing,
  recordOfficialRevision: hoisted.mockRecordOfficialRevision,
}));

vi.mock('../../../services/marketSnapshotService', () => ({
  fetchSharedMarketSnapshots: hoisted.mockFetchSharedMarketSnapshots,
  createSharedMarketSnapshot: hoisted.mockCreateSharedMarketSnapshot,
  backfillSharedMarketSnapshot: hoisted.mockBackfillSharedMarketSnapshot,
}));

vi.mock('../../../services/forecastEvaluationService', () => ({
  fetchLockedForecastsForAdminEvaluation:
    hoisted.mockFetchLockedForecastsForAdminEvaluation,
  fetchVerifiedOutcomes: hoisted.mockFetchVerifiedOutcomes,
  evaluateAndPersistVerifiedOutcome:
    hoisted.mockEvaluateAndPersistVerifiedOutcome,
  fetchVerifiedAccuracySummaries: hoisted.mockFetchVerifiedAccuracySummaries,
  recomputeVerifiedAccuracySummaries:
    hoisted.mockRecomputeVerifiedAccuracySummaries,
}));

vi.mock('../../../services/blsDataConnectorService', async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import('../../../services/blsDataConnectorService')
    >();
  return {
    ...actual,
    fetchVerifiedBlsSeriesViaBrowserGet:
      hoisted.mockFetchVerifiedBlsSeriesViaBrowserGet,
    getBlsConnectorStatus: hoisted.mockGetBlsConnectorStatus,
  };
});

vi.mock(
  '../../../services/blsInflationConnectorService',
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import('../../../services/blsInflationConnectorService')
      >();
    return {
      ...actual,
      fetchBlsInflationIndicator: hoisted.mockFetchBlsInflationIndicator,
    };
  },
);

vi.mock(
  '../../../services/beaSnapshotConnectorService',
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import('../../../services/beaSnapshotConnectorService')
      >();
    return {
      ...actual,
      fetchBeaIndicatorSnapshot: hoisted.mockFetchBeaIndicatorSnapshot,
    };
  },
);

vi.mock('../../../services/nyFedRatesConnectorService', async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import('../../../services/nyFedRatesConnectorService')
    >();
  return {
    ...actual,
    fetchNyFedEffrLast: hoisted.mockFetchNyFedEffrLast,
  };
});

function makeTimestamp(iso: string): Timestamp {
  const ms = Date.parse(iso);
  return {
    seconds: Math.floor(ms / 1000),
    nanoseconds: (ms % 1000) * 1_000_000,
    toMillis: () => ms,
    toDate: () => new Date(ms),
    isEqual: () => false,
    toJSON: () => ({ seconds: Math.floor(ms / 1000), nanoseconds: 0, type: 'timestamp' }),
    valueOf: () => String(ms),
  } as unknown as Timestamp;
}

function makeSampleReleases(): EconomicReleaseDoc[] {
  return [
    {
      id: 'usd-cpi-headline__2026-10',
      indicatorId: 'usd-cpi-headline',
      indicatorCode: 'CPI-HEADLINE',
      referencePeriod: '2026-10',
      scheduledReleaseUtc: makeTimestamp('2026-11-12T13:30:00Z'),
      sourcePublishedUtc: null,
      collectedUtc: null,
      actualValue: null,
      revisedFromValue: null,
      revisionNumber: 0,
      latestRevisionId: null,
      unitLabel: 'Derived MoM % Change (SA)',
      releaseStatus: 'scheduled',
      sourceUrl: null,
      createdAt: makeTimestamp('2026-10-01T12:00:00Z'),
      updatedAt: makeTimestamp('2026-10-01T12:00:00Z'),
    },
    {
      id: 'usd-nfp__2026-09',
      indicatorId: 'usd-nfp',
      indicatorCode: 'NFP',
      referencePeriod: '2026-09',
      scheduledReleaseUtc: makeTimestamp('2026-10-02T12:30:00Z'),
      sourcePublishedUtc: makeTimestamp('2026-10-02T12:30:00Z'),
      collectedUtc: makeTimestamp('2026-10-02T12:30:05Z'),
      actualValue: 210,
      revisedFromValue: null,
      revisionNumber: 0,
      latestRevisionId: null,
      unitLabel: 'Thousands of Jobs (MoM)',
      releaseStatus: 'released',
      sourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
      createdAt: makeTimestamp('2026-09-15T12:00:00Z'),
      updatedAt: makeTimestamp('2026-10-02T12:30:05Z'),
    },
    {
      id: 'usd-ppi-core__2026-09',
      indicatorId: 'usd-ppi-core',
      indicatorCode: 'PPI-CORE',
      referencePeriod: '2026-09',
      scheduledReleaseUtc: makeTimestamp('2026-10-14T12:30:00Z'),
      sourcePublishedUtc: makeTimestamp('2026-10-14T12:30:00Z'),
      collectedUtc: makeTimestamp('2026-10-14T12:30:04Z'),
      actualValue: 0,
      revisedFromValue: 0.1,
      revisionNumber: 1,
      latestRevisionId: 'rev-1',
      unitLabel: 'Derived MoM % Change (SA)',
      releaseStatus: 'revised',
      sourceUrl: 'https://www.bls.gov/news.release/ppi.nr0.htm',
      createdAt: makeTimestamp('2026-09-20T12:00:00Z'),
      updatedAt: makeTimestamp('2026-10-14T12:30:04Z'),
    },
  ];
}

function makeSampleRevisions(): ReleaseRevisionDoc[] {
  return [
    {
      id: 'rev-1',
      releaseId: 'usd-ppi-core__2026-09',
      indicatorId: 'usd-ppi-core',
      revisionNumber: 1,
      previousValue: 0.1,
      newValue: 0,
      sourcePublishedUtc: makeTimestamp('2026-11-15T13:30:00Z'),
      collectedUtc: makeTimestamp('2026-11-15T13:30:05Z'),
      sourceUrl: 'https://www.bls.gov/news.release/ppi.nr0.htm',
      revisionNote: 'Monthly seasonal adjustment revision to 0.0%.',
      createdAt: makeTimestamp('2026-11-15T13:30:05Z'),
    },
  ];
}

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('AdminReleaseManagementView (Stage C3)', () => {
  beforeEach(() => {
    Object.assign(hoisted.authState, hoisted.defaultAuth);
    hoisted.mockFetchEconomicReleasesReadOnly.mockReset();
    hoisted.mockFetchReleaseRevisionsReadOnly.mockReset();
    hoisted.mockCreateScheduledRelease.mockReset();
    hoisted.mockPublishInitialRelease.mockReset();
    hoisted.mockMarkReleaseMissing.mockReset();
    hoisted.mockRecordOfficialRevision.mockReset();
    hoisted.mockFetchSharedMarketSnapshots.mockReset();
    hoisted.mockCreateSharedMarketSnapshot.mockReset();
    hoisted.mockBackfillSharedMarketSnapshot.mockReset();
    hoisted.mockFetchLockedForecastsForAdminEvaluation.mockReset();
    hoisted.mockFetchVerifiedOutcomes.mockReset();
    hoisted.mockEvaluateAndPersistVerifiedOutcome.mockReset();
    hoisted.mockFetchVerifiedAccuracySummaries.mockReset();
    hoisted.mockRecomputeVerifiedAccuracySummaries.mockReset();
    hoisted.mockFetchVerifiedBlsSeriesViaBrowserGet.mockReset();
    hoisted.mockGetBlsConnectorStatus.mockReset();
    hoisted.mockFetchBlsInflationIndicator.mockReset();
    hoisted.mockFetchBeaIndicatorSnapshot.mockReset();
    hoisted.mockFetchNyFedEffrLast.mockReset();

    hoisted.mockGetBlsConnectorStatus.mockReturnValue({
      endpoint: 'https://api.bls.gov/publicAPI/v1/timeseries/data/',
      apiVersion: 'v1-unregistered',
      verifiedSeriesCount: 12,
      queriesUsedToday: 2,
      dailyQueryLimit: 25,
      queriesRemainingToday: 23,
      quotaDayKey: '2026-11-12',
      requestsInCurrent10sWindow: 0,
      maxRequestsPer10Seconds: 50,
      inFlightCount: 0,
      lastSuccessfulFetchAt: null,
      lastSuccessfulSeriesIds: [],
      lastError: null,
    });

    hoisted.mockFetchEconomicReleasesReadOnly.mockResolvedValue({
      status: 'ready',
      data: makeSampleReleases(),
      source: 'firestore',
      fetchedAtIso: '2026-11-01T12:00:00.000Z',
    });

    hoisted.mockFetchReleaseRevisionsReadOnly.mockResolvedValue({
      status: 'empty',
      data: [],
      source: 'firestore',
      fetchedAtIso: '2026-11-01T12:00:00.000Z',
    });

    hoisted.mockFetchSharedMarketSnapshots.mockResolvedValue({
      status: 'empty',
      data: [],
      fetchedAtIso: '2026-11-01T12:00:00.000Z',
    });

    hoisted.mockFetchLockedForecastsForAdminEvaluation.mockResolvedValue({
      status: 'empty',
      data: [],
      fetchedAtIso: '2026-11-01T12:00:00.000Z',
    });

    hoisted.mockFetchVerifiedOutcomes.mockResolvedValue({
      status: 'empty',
      data: [],
      fetchedAtIso: '2026-11-01T12:00:00.000Z',
    });

    hoisted.mockFetchVerifiedAccuracySummaries.mockResolvedValue({
      status: 'empty',
      data: [],
      fetchedAtIso: '2026-11-01T12:00:00.000Z',
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('1. restricts Admin navigation & view to verified Admins and rejects non-admin, unverified, and signed-out users without Firestore reads or writes', () => {
    // Non-admin verified user
    Object.assign(hoisted.authState, {
      isAuthenticated: true,
      isEmailVerified: true,
      isAdmin: false,
      adminStatus: 'missing',
    });

    const { rerender } = render(
      <>
        <Sidebar
          activeSection="overview"
          onSelectSection={vi.fn()}
          mobileOpen={false}
          onCloseMobile={vi.fn()}
        />
        <AdminReleaseManagementView />
      </>,
    );

    expect(
      screen.queryByRole('button', { name: /Release Management/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByText(/Official Economic Release Management Restricted/i),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('tab', { name: /Scheduled Releases/i }),
    ).not.toBeInTheDocument();
    expect(hoisted.mockFetchEconomicReleasesReadOnly).not.toHaveBeenCalled();

    // Unverified user
    Object.assign(hoisted.authState, {
      isAuthenticated: true,
      isEmailVerified: false,
      isAdmin: false,
      adminStatus: 'unverified',
    });
    rerender(<AdminReleaseManagementView />);
    expect(
      screen.getByText(/Email verification is required/i),
    ).toBeInTheDocument();

    // Signed-out user
    Object.assign(hoisted.authState, {
      user: null,
      isAuthenticated: false,
      isEmailVerified: false,
      isAdmin: false,
      adminStatus: 'signed_out',
    });
    rerender(<AdminReleaseManagementView />);
    expect(
      screen.getByText(/Sign in with an email-verified Admin account/i),
    ).toBeInTheDocument();

    // Verified Admin sees Sidebar nav link & workspace
    Object.assign(hoisted.authState, hoisted.defaultAuth);
    rerender(
      <Sidebar
        activeSection="admin-releases"
        onSelectSection={vi.fn()}
        mobileOpen={false}
        onCloseMobile={vi.fn()}
      />,
    );
    expect(
      screen.getByRole('button', { name: /Release Management/i }),
    ).toBeInTheDocument();
  });

  it('2. renders release ledger data fields cleanly including numeric zero, null missing display, and revision history lookup', async () => {
    const user = userEvent.setup();
    render(<AdminReleaseManagementView />);

    const ppiCard = await screen.findByRole('article', {
      name: /Release usd-ppi-core__2026-09/i,
    });
    expect(
      within(ppiCard).getByText(/0 Derived MoM % Change \(SA\)/),
    ).toBeInTheDocument();
    expect(within(ppiCard).getByText('Revised')).toBeInTheDocument();
    expect(within(ppiCard).getByText('Rev #1')).toBeInTheDocument();

    const cpiCard = screen.getByRole('article', {
      name: /Release usd-cpi-headline__2026-10/i,
    });
    expect(
      within(cpiCard).getByText(/Missing \/ N\/A/),
    ).toBeInTheDocument();
    expect(within(cpiCard).getByText(/2026-11-12 08:30 EST \(-05:00\)/)).toBeInTheDocument();
    expect(within(cpiCard).getByText('2026-11-12T13:30:00.000Z')).toBeInTheDocument();

    hoisted.mockFetchReleaseRevisionsReadOnly.mockResolvedValueOnce({
      status: 'ready',
      data: makeSampleRevisions(),
      source: 'firestore',
      fetchedAtIso: '2026-11-15T14:00:00.000Z',
    });

    await user.click(
      within(ppiCard).getByRole('button', { name: /Inspect Revisions/i }),
    );

    const historySection = screen.getByRole('region', {
      name: /Immutable Revision History/i,
    });
    expect(
      await within(historySection).findByText(/rev-1 \(Revision #1\)/),
    ).toBeInTheDocument();
    expect(
      within(historySection).getByText(
        /Monthly seasonal adjustment revision to 0.0%/,
      ),
    ).toBeInTheDocument();
  });

  it('3. creates a scheduled release with ET->UTC preview, explicit confirmation, confirmWrite: true, and prevents duplicate rapid submission', async () => {
    const user = userEvent.setup();
    const deferred = createDeferred<{
      ok: true;
      committed: true;
      verifiedByServerRead: true;
      releaseId: string;
      docPath: string;
      authorizedByUid: string;
      document: EconomicReleaseDoc;
    }>();

    hoisted.mockCreateScheduledRelease.mockReturnValue(deferred.promise);

    render(<AdminReleaseManagementView />);
    await screen.findByText(/Economic Releases Ledger/i);

    await user.selectOptions(
      screen.getByLabelText(/USD Macro Indicator/i),
      'usd-nfp',
    );
    await user.type(screen.getByLabelText(/Reference Period/i), '2026-10');
    await user.type(
      screen.getByLabelText(/Release Date \(ET\)/i),
      '2026-11-06',
    );

    // Live preview verifies canonical ID + EST (-05:00) -> UTC
    expect(
      screen.getByText(/CANONICAL PREVIEW · usd-nfp__2026-10/i),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/2026-11-06T08:30:00-05:00 \(EST\)/),
    ).toBeInTheDocument();
    expect(screen.getByText(/2026-11-06T13:30:00.000Z/)).toBeInTheDocument();

    await user.click(
      screen.getByRole('button', {
        name: /Review Scheduled Release Confirmation/i,
      }),
    );

    const confirmBtn = screen.getByRole('button', {
      name: /Confirm & Create Scheduled Release/i,
    });
    await user.dblClick(confirmBtn);

    expect(confirmBtn).toBeDisabled();
    expect(confirmBtn).toHaveAttribute('aria-busy', 'true');
    expect(hoisted.mockCreateScheduledRelease).toHaveBeenCalledTimes(1);
    expect(hoisted.mockCreateScheduledRelease).toHaveBeenCalledWith({
      indicatorId: 'usd-nfp',
      referencePeriod: '2026-10',
      easternReleaseTime: '2026-11-06 08:30',
      disambiguation: 'reject',
      confirmWrite: true,
    });

    // Ensure no premature success banner while unresolved
    expect(
      screen.queryByText(/Scheduled Release Created/i),
    ).not.toBeInTheDocument();

    deferred.resolve({
      ok: true,
      committed: true,
      verifiedByServerRead: true,
      releaseId: 'usd-nfp__2026-10',
      docPath: 'economic_releases/usd-nfp__2026-10',
      authorizedByUid: 'admin-uid-1',
      document: makeSampleReleases()[1],
    });

    const successBanner = await screen.findByRole('status');
    expect(successBanner).toHaveTextContent(/Scheduled Release Created/i);
    expect(successBanner).toHaveTextContent(/usd-nfp__2026-10/);
    expect(hoisted.mockFetchEconomicReleasesReadOnly).toHaveBeenLastCalledWith({
      forceRefresh: true,
    });
  });

  it('4. publishes official actual value preserving numeric zero (0) and rejects invalid URLs or missing timestamps', async () => {
    const user = userEvent.setup();
    hoisted.mockPublishInitialRelease.mockResolvedValue({
      ok: true,
      committed: true,
      verifiedByServerRead: true,
      releaseId: 'usd-cpi-headline__2026-10',
      docPath: 'economic_releases/usd-cpi-headline__2026-10',
      authorizedByUid: 'admin-uid-1',
      document: makeSampleReleases()[0],
    });

    render(<AdminReleaseManagementView />);
    await screen.findByRole('article', {
      name: /Release usd-cpi-headline__2026-10/i,
    });

    await user.click(
      screen.getByRole('tab', { name: /Publish Official Actual/i }),
    );

    const valueInput = screen.getByLabelText(/Official Actual Value/i);
    const urlInput = screen.getByLabelText(/Official Source URL/i);

    // Non-HTTPS URL & missing timestamp rejected cleanly before write in default ET mode
    await user.type(valueInput, '0');
    await user.type(urlInput, 'http://www.bls.gov/cpi');
    expect(
      screen.getByText(/Official source publication date and time \(America\/New_York\) are required/i),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /Review Official Publication/i }),
    ).toBeDisabled();

    // Switch to UTC / ISO-8601 mode and verify missing UTC timestamp error
    await user.click(screen.getByRole('button', { name: /UTC \/ ISO-8601/i }));
    const utcInput = screen.getByLabelText(
      /Official Source Publication Timestamp \(UTC\)/i,
    );
    expect(
      screen.getByText(/Official source publication timestamp \(UTC\) is required/i),
    ).toBeInTheDocument();

    await user.type(utcInput, '2026-11-12T13:30:00Z');
    expect(
      screen.getByText(/sourceUrl must start with https:\/\//i),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /Review Official Publication/i }),
    ).toBeDisabled();

    // Fix URL to valid HTTPS while keeping numeric 0
    await user.clear(urlInput);
    await user.type(urlInput, 'https://www.bls.gov/news.release/cpi.nr0.htm');

    expect(
      screen.getByText(/PUBLICATION PREVIEW · usd-cpi-headline__2026-10/i),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Actual Value: 0 Derived MoM % Change \(SA\)/i),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Published UTC: 2026-11-12T13:30:00\.000Z/i),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Eastern Time: 2026-11-12 08:30 EST \(-05:00\)/i),
    ).toBeInTheDocument();

    await user.click(
      screen.getByRole('button', { name: /Review Official Publication/i }),
    );
    await user.click(
      screen.getByRole('button', {
        name: /Confirm & Publish Official Actual/i,
      }),
    );

    expect(hoisted.mockPublishInitialRelease).toHaveBeenCalledTimes(1);
    expect(hoisted.mockPublishInitialRelease).toHaveBeenCalledWith({
      indicatorId: 'usd-cpi-headline',
      referencePeriod: '2026-10',
      actualValue: 0,
      sourcePublishedUtcMs: Date.parse('2026-11-12T13:30:00Z'),
      sourceUrl: 'https://www.bls.gov/news.release/cpi.nr0.htm',
      confirmWrite: true,
    });

    expect(await screen.findByRole('status')).toHaveTextContent(
      /Official Actual Published/i,
    );
  });

  it('5. confirms missing release transition keeping actualValue as null (not 0)', async () => {
    const user = userEvent.setup();
    hoisted.mockMarkReleaseMissing.mockResolvedValue({
      ok: true,
      committed: true,
      verifiedByServerRead: true,
      releaseId: 'usd-cpi-headline__2026-10',
      docPath: 'economic_releases/usd-cpi-headline__2026-10',
      authorizedByUid: 'admin-uid-1',
      document: {
        ...makeSampleReleases()[0],
        releaseStatus: 'missing',
      },
    });

    render(<AdminReleaseManagementView />);
    await screen.findByRole('article', {
      name: /Release usd-cpi-headline__2026-10/i,
    });

    await user.click(screen.getByRole('tab', { name: /Mark Missing/i }));
    expect(
      screen.getByText(
        (_content, element) =>
          element?.tagName === 'P' &&
          /actualValue stays null \(not 0\)/i.test(element.textContent ?? ''),
      ),
    ).toBeInTheDocument();

    await user.click(
      screen.getByRole('button', { name: /Review Missing Transition/i }),
    );
    await user.click(
      screen.getByRole('button', { name: /Confirm & Mark Release Missing/i }),
    );

    expect(hoisted.mockMarkReleaseMissing).toHaveBeenCalledTimes(1);
    expect(hoisted.mockMarkReleaseMissing).toHaveBeenCalledWith({
      indicatorId: 'usd-cpi-headline',
      referencePeriod: '2026-10',
      confirmWrite: true,
    });
    expect(await screen.findByRole('status')).toHaveTextContent(
      /Release Marked Missing/i,
    );
  });

  it('6. records sequential official revision with preview, source note, and expected revision check', async () => {
    const user = userEvent.setup();
    hoisted.mockRecordOfficialRevision.mockResolvedValue({
      ok: true,
      committed: true,
      verifiedByServerRead: true,
      releaseId: 'usd-nfp__2026-09',
      revisionId: 'rev-1',
      parentDocPath: 'economic_releases/usd-nfp__2026-09',
      revisionDocPath: 'economic_releases/usd-nfp__2026-09/revisions/rev-1',
      authorizedByUid: 'admin-uid-1',
      parentDocument: makeSampleReleases()[1],
      revisionDocument: makeSampleRevisions()[0],
    });

    render(<AdminReleaseManagementView />);
    await screen.findByRole('article', {
      name: /Release usd-nfp__2026-09/i,
    });

    await user.click(
      screen.getByRole('tab', { name: /Record Official Revision/i }),
    );

    await user.type(screen.getByLabelText(/Revised Official Value/i), '225');
    await user.type(
      screen.getByLabelText(/Revision Source URL/i),
      'https://www.bls.gov/news.release/empsit.nr0.htm',
    );
    await user.click(screen.getByRole('button', { name: /UTC \/ ISO-8601/i }));
    await user.type(
      screen.getByLabelText(/Revision Publication Timestamp \(UTC\)/i),
      '2026-11-06T13:30:00Z',
    );
    await user.type(
      screen.getByLabelText(/Official Revision Note/i),
      'BLS second monthly payroll estimate.',
    );

    expect(
      screen.getByText(/REVISION PREVIEW · usd-nfp__2026-09 \/ rev-1/i),
    ).toBeInTheDocument();
    expect(screen.getByText(/Change: 210 → 225/i)).toBeInTheDocument();

    await user.click(
      screen.getByRole('button', { name: /Review Official Revision/i }),
    );
    await user.click(
      screen.getByRole('button', {
        name: /Confirm & Record Official Revision/i,
      }),
    );

    expect(hoisted.mockRecordOfficialRevision).toHaveBeenCalledTimes(1);
    expect(hoisted.mockRecordOfficialRevision).toHaveBeenCalledWith({
      indicatorId: 'usd-nfp',
      referencePeriod: '2026-09',
      newValue: 225,
      sourcePublishedUtcMs: Date.parse('2026-11-06T13:30:00Z'),
      sourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
      revisionNote: 'BLS second monthly payroll estimate.',
      expectedCurrentRevisionNumber: 0,
      expectedNextRevisionNumber: 1,
      confirmWrite: true,
    });
    expect(await screen.findByRole('status')).toHaveTextContent(
      /Official Revision Recorded · usd-nfp__2026-09 \(rev-1\)/i,
    );
  });

  it('7. surfaces loading, permission_denied, stale_revision, and duplicate_release errors safely', async () => {
    const user = userEvent.setup();
    const listDeferred = createDeferred<{
      status: 'ready';
      data: EconomicReleaseDoc[];
      source: 'firestore';
      fetchedAtIso: string;
    }>();
    hoisted.mockFetchEconomicReleasesReadOnly.mockReturnValueOnce(
      listDeferred.promise,
    );

    render(<AdminReleaseManagementView />);
    expect(
      screen.getByText(/Loading official releases from Firestore/i),
    ).toBeInTheDocument();

    listDeferred.resolve({
      status: 'ready',
      data: makeSampleReleases(),
      source: 'firestore',
      fetchedAtIso: '2026-11-01T12:00:00.000Z',
    });

    await screen.findByRole('article', {
      name: /Release usd-nfp__2026-09/i,
    });

    // Permission denied error
    hoisted.mockCreateScheduledRelease.mockResolvedValueOnce({
      ok: false,
      committed: false,
      reason: 'permission_denied',
      message: 'Firestore denied permission.',
      releaseId: 'usd-nfp__2026-10',
    });

    await user.selectOptions(
      screen.getByLabelText(/USD Macro Indicator/i),
      'usd-nfp',
    );
    await user.type(screen.getByLabelText(/Reference Period/i), '2026-10');
    await user.type(
      screen.getByLabelText(/Release Date \(ET\)/i),
      '2026-11-06',
    );
    await user.click(
      screen.getByRole('button', {
        name: /Review Scheduled Release Confirmation/i,
      }),
    );
    await user.click(
      screen.getByRole('button', {
        name: /Confirm & Create Scheduled Release/i,
      }),
    );

    const permAlert = await screen.findByRole('alert');
    expect(permAlert).toHaveTextContent(/permission_denied/i);
    expect(permAlert).toHaveTextContent(
      /Firestore denied write permission under security rules/i,
    );

    // Duplicate release error (reuse existing locked draft confirmation)
    hoisted.mockCreateScheduledRelease.mockResolvedValueOnce({
      ok: false,
      committed: false,
      reason: 'duplicate_release',
      message: 'Scheduled release "usd-nfp__2026-10" already exists on the server.',
      releaseId: 'usd-nfp__2026-10',
    });

    await user.click(
      screen.getByRole('button', {
        name: /Confirm & Create Scheduled Release/i,
      }),
    );

    const dupAlert = await screen.findByRole('alert');
    expect(dupAlert).toHaveTextContent(/duplicate_release/i);
    expect(dupAlert).toHaveTextContent(/already exists on the server/i);

    // Permission denied + Stale revision error during revision flow
    await user.click(
      screen.getByRole('tab', { name: /Record Official Revision/i }),
    );
    await user.type(screen.getByLabelText(/Revised Official Value/i), '225');
    await user.type(
      screen.getByLabelText(/Revision Source URL/i),
      'https://www.bls.gov/news.release/empsit.nr0.htm',
    );
    await user.click(screen.getByRole('button', { name: /UTC \/ ISO-8601/i }));
    await user.type(
      screen.getByLabelText(/Revision Publication Timestamp \(UTC\)/i),
      '2026-11-06T13:30:00Z',
    );
    await user.type(
      screen.getByLabelText(/Official Revision Note/i),
      'Audit note',
    );

    hoisted.mockRecordOfficialRevision.mockResolvedValueOnce({
      ok: false,
      committed: false,
      reason: 'stale_revision',
      message: 'Stale revision: server has revisionNumber 1.',
      releaseId: 'usd-nfp__2026-09',
    });

    await user.click(
      screen.getByRole('button', { name: /Review Official Revision/i }),
    );
    await user.click(
      screen.getByRole('button', {
        name: /Confirm & Record Official Revision/i,
      }),
    );

    const staleAlert = await screen.findByRole('alert');
    expect(staleAlert).toHaveTextContent(/stale_revision/i);
    expect(staleAlert).toHaveTextContent(/Latest releases have been refreshed/i);
  });

  it('8. maintains mobile-first responsive layout classes and >=44px touch targets across narrow viewports', async () => {
    const widths = [320, 360, 390];
    const originalInnerWidth = window.innerWidth;

    try {
      const { container } = render(<AdminReleaseManagementView />);
      await screen.findByRole('article', {
        name: /Release usd-nfp__2026-09/i,
      });

      for (const width of widths) {
        Object.defineProperty(window, 'innerWidth', {
          value: width,
          configurable: true,
          writable: true,
        });
        window.dispatchEvent(new Event('resize'));

        const mainGrid = container.querySelector(
          'div.grid.grid-cols-1.gap-6.lg\\:grid-cols-12',
        );
        expect(mainGrid).not.toBeNull();

        const buttons = Array.from(container.querySelectorAll('button'));
        for (const btn of buttons) {
          expect(btn.className).toContain('min-h-[44px]');
        }

        const allElements = Array.from(container.querySelectorAll('*'));
        for (const el of allElements) {
          const classAttr = el.getAttribute('class') ?? '';
          expect(classAttr).not.toMatch(/\bw-\[\d{3,}px\]/);
        }
      }
    } finally {
      Object.defineProperty(window, 'innerWidth', {
        value: originalInnerWidth,
        configurable: true,
        writable: true,
      });
    }
  });

  it('9. Stage E2: Admin creates shared market snapshot, rejects zero prices, and performs null-only horizon backfill', async () => {
    const user = userEvent.setup();

    const initialSharedSnap = {
      id: 'shared__usd-nfp__2026-09__DXY',
      ownerUid: null,
      releaseId: 'usd-nfp__2026-09',
      indicatorId: 'usd-nfp',
      pairSymbol: 'DXY',
      verificationStatus: 'admin_verified' as const,
      sourceName: 'ICE Futures',
      sourceUrl: 'https://www.theice.com/products/194/US-Dollar-Index-Futures',
      releaseTimestampUtc: makeTimestamp('2026-10-02T12:30:00Z'),
      collectedUtc: makeTimestamp('2026-10-02T12:46:00Z'),
      priceAtRelease: 103.5,
      priceAt15m: 103.9,
      priceAt30m: null,
      priceAt1h: null,
      priceAt4h: null,
      createdAt: makeTimestamp('2026-10-02T12:46:00Z'),
      updatedAt: makeTimestamp('2026-10-02T12:46:00Z'),
    };

    hoisted.mockFetchSharedMarketSnapshots.mockResolvedValue({
      status: 'ready',
      data: [initialSharedSnap],
      fetchedAtIso: '2026-11-01T12:00:00.000Z',
    });

    render(<AdminReleaseManagementView />);
    await screen.findByRole('article', {
      name: /Release usd-nfp__2026-09/i,
    });

    await user.click(
      screen.getByRole('tab', { name: /Shared Market Snapshots/i }),
    );

    expect(
      screen.getByText(/Shared Market Snapshots \(Admin Verified\)/i),
    ).toBeInTheDocument();

    // Zero price is rejected in create validation preview
    await user.type(screen.getByLabelText(/Market Data Source Name/i), 'ICE Futures');
    await user.type(
      screen.getByLabelText(/Source HTTPS URL/i),
      'https://www.theice.com/dxy',
    );
    const t0Input = screen.getByLabelText(/Release \(T0\)/i);
    await user.type(t0Input, '0');
    expect(
      screen.getByText(/must be strictly greater than 0/i),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /Review Shared Snapshot/i }),
    ).toBeDisabled();

    // Fix positive price and create shared snapshot
    await user.clear(t0Input);
    await user.type(t0Input, '104.25');

    hoisted.mockCreateSharedMarketSnapshot.mockResolvedValueOnce({
      ok: true,
      committed: true,
      verifiedByServerRead: true,
      collection: 'shared_market_snapshots',
      snapshotId: 'shared__usd-ppi-core__2026-09__DXY',
      docPath: 'shared_market_snapshots/shared__usd-ppi-core__2026-09__DXY',
      authorizedByUid: 'admin-uid-1',
      document: initialSharedSnap,
    });

    await user.click(
      screen.getByRole('button', { name: /Review Shared Snapshot/i }),
    );
    await user.click(
      screen.getByRole('button', { name: /Confirm & Save Snapshot/i }),
    );

    expect(hoisted.mockCreateSharedMarketSnapshot).toHaveBeenCalledWith(
      expect.objectContaining({
        pairSymbol: 'DXY',
        sourceName: 'ICE Futures',
        priceAtRelease: 104.25,
        confirmWrite: true,
      }),
    );

    // Null-only backfill keeps existing non-null prices immutable
    const existingSnapCard = screen.getByRole('article', {
      name: /Snapshot shared__usd-nfp__2026-09__DXY/i,
    });
    await user.click(
      within(existingSnapCard).getByRole('button', {
        name: /Backfill Awaiting Slots/i,
      }),
    );

    expect(
      within(existingSnapCard).getByText(/Release \(T0\) \(Immutable\)/i),
    ).toBeInTheDocument();
    expect(
      within(existingSnapCard).getByText(/\+15m Horizon \(Immutable\)/i),
    ).toBeInTheDocument();

    const backfill30m = within(existingSnapCard).getByLabelText(
      /\+30m Horizon \(Awaiting\)/i,
    );
    await user.type(backfill30m, '104.1');

    hoisted.mockBackfillSharedMarketSnapshot.mockResolvedValueOnce({
      ok: true,
      committed: true,
      verifiedByServerRead: true,
      collection: 'shared_market_snapshots',
      snapshotId: 'shared__usd-nfp__2026-09__DXY',
      docPath: 'shared_market_snapshots/shared__usd-nfp__2026-09__DXY',
      authorizedByUid: 'admin-uid-1',
      document: { ...initialSharedSnap, priceAt30m: 104.1 },
    });

    await user.click(
      within(existingSnapCard).getByRole('button', { name: /Review Backfill/i }),
    );
    await user.click(
      within(existingSnapCard).getByRole('button', {
        name: /Confirm Backfill/i,
      }),
    );

    expect(hoisted.mockBackfillSharedMarketSnapshot).toHaveBeenCalledWith(
      expect.objectContaining({
        snapshotId: 'shared__usd-nfp__2026-09__DXY',
        priceAt30m: 104.1,
        confirmWrite: true,
      }),
    );
  });

  it('10. Stage E2: Admin evaluates verified outcome (range-only downgrade preview) and surfaces partial accuracy recompute failure', async () => {
    const user = userEvent.setup();

    hoisted.mockFetchLockedForecastsForAdminEvaluation.mockResolvedValue({
      status: 'ready',
      data: [
        {
          id: 'researcher-9__usd-nfp__2026-09',
          ownerUid: 'researcher-9',
          indicatorId: 'usd-nfp',
          releaseId: 'usd-nfp__2026-09',
          referencePeriod: '2026-09',
          forecastValue: null,
          forecastRangeLow: 190,
          forecastRangeHigh: 230,
          economicBias: 'inline',
          usdDirectionPrediction: 'bullish',
          usdPairScope: 'DXY',
          confidenceNote: 'Range only.',
          lockState: 'locked',
          createdAt: makeTimestamp('2026-10-01T10:00:00Z'),
          updatedAt: makeTimestamp('2026-10-01T11:00:00Z'),
          lockedAt: makeTimestamp('2026-10-01T11:00:00Z'),
        },
      ],
      fetchedAtIso: '2026-11-01T12:00:00.000Z',
    });

    hoisted.mockFetchVerifiedAccuracySummaries.mockResolvedValue({
      status: 'ready',
      data: [
        {
          id: 'verified__shared__ALL_USD__usd_reaction__15m',
          ownerUid: null,
          indicatorScope: 'ALL_USD',
          metricScope: 'usd_reaction',
          verificationTier: 'admin_verified',
          totalEvaluated: 4,
          correctCount: 0,
          incorrectCount: 4,
          inconclusiveCount: 0,
          accuracyRate: 0,
          lastComputedUtc: makeTimestamp('2026-11-01T12:00:00Z'),
          updatedAt: makeTimestamp('2026-11-01T12:00:00Z'),
        },
      ],
      fetchedAtIso: '2026-11-01T12:00:00.000Z',
    });

    render(<AdminReleaseManagementView />);
    await screen.findByRole('article', {
      name: /Release usd-nfp__2026-09/i,
    });

    await user.click(
      screen.getByRole('tab', { name: /Verified Outcomes & Accuracy/i }),
    );

    // Range-only downgrade preview appears cleanly
    expect(
      screen.getByText(/Range-only forecast \(no point forecast value\)/i),
    ).toBeInTheDocument();
    expect(screen.getByText(/0%/)).toBeInTheDocument();

    hoisted.mockEvaluateAndPersistVerifiedOutcome.mockResolvedValueOnce({
      ok: true,
      committed: true,
      verifiedByServerRead: true,
      collection: 'verified_outcomes',
      evaluationId: 'researcher-9__usd-nfp__2026-09__rev0__15m',
      docPath: 'verified_outcomes/researcher-9__usd-nfp__2026-09__rev0__15m',
      authorizedByUid: 'admin-uid-1',
      revisionNumber: 0,
      overallStatus: 'inconclusive',
      economicScoringDowngradedToInconclusive: true,
      economicDowngradeReason: 'Range-only forecast',
      document: {
        id: 'researcher-9__usd-nfp__2026-09__rev0__15m',
        ownerUid: 'researcher-9',
        forecastId: 'researcher-9__usd-nfp__2026-09',
        releaseId: 'usd-nfp__2026-09',
        snapshotSource: 'shared',
        snapshotId: null,
        indicatorId: 'usd-nfp',
        evaluationHorizon: '15m',
        economicOutcome: 'inconclusive',
        usdReactionOutcome: 'inconclusive',
        economicErrorAmount: null,
        usdHorizonChangePct: null,
        verificationTier: 'admin_verified',
        evaluationSource: 'admin_audit',
        evaluatedAt: makeTimestamp('2026-11-01T12:05:00Z'),
        createdAt: makeTimestamp('2026-11-01T12:05:00Z'),
        updatedAt: makeTimestamp('2026-11-01T12:05:00Z'),
      },
    });

    await user.click(
      screen.getByRole('button', { name: /Review Verified Outcome/i }),
    );
    await user.click(
      screen.getByRole('button', { name: /Confirm & Persist Evaluation/i }),
    );

    expect(hoisted.mockEvaluateAndPersistVerifiedOutcome).toHaveBeenCalledWith(
      expect.objectContaining({
        forecastId: 'researcher-9__usd-nfp__2026-09',
        releaseId: 'usd-nfp__2026-09',
        horizon: '15m',
        snapshotSource: 'shared',
        confirmWrite: true,
      }),
    );

    // Partial failure in recomputeVerifiedAccuracySummaries must surface failed summary IDs
    hoisted.mockRecomputeVerifiedAccuracySummaries.mockResolvedValueOnce({
      ok: false,
      committed: false,
      partialSuccess: true,
      reason: 'partial_failure',
      message: '1 summary failed verification.',
      collection: 'verified_accuracy_summaries',
      sourceEvaluationCount: 1,
      committedCount: 1,
      failedCount: 1,
      succeededSummaries: [],
      failedSummaries: [
        {
          summaryId: 'verified__shared__usd-nfp__economic_forecast',
          docPath:
            'verified_accuracy_summaries/verified__shared__usd-nfp__economic_forecast',
          committed: false,
          reason: 'permission_denied',
          message: 'Rule check rejected stale timestamp.',
        },
      ],
    });

    await user.click(
      screen.getByRole('button', { name: /Recompute Verified Accuracy/i }),
    );
    await user.click(
      screen.getByRole('button', {
        name: /Confirm Recompute Verified Summaries/i,
      }),
    );

    const partialAlert = await screen.findByText(
      /Partial accuracy summary update: 1 succeeded, 1 failed/i,
    );
    expect(partialAlert).toBeInTheDocument();
    expect(
      screen.getByText(
        /verified__shared__usd-nfp__economic_forecast: Rule check rejected stale timestamp\./i,
      ),
    ).toBeInTheDocument();
  });

  it('11. Stage E3: ignores stale Stage E Admin write completions after UID transition without stranding submit lock for the next Admin session', async () => {
    const user = userEvent.setup();
    const firstEvalDeferred = createDeferred<{
      ok: true;
      committed: true;
      verifiedByServerRead: true;
      collection: 'verified_outcomes';
      evaluationId: string;
      docPath: string;
      authorizedByUid: string;
      revisionNumber: number;
      overallStatus: 'inconclusive';
      economicScoringDowngradedToInconclusive: boolean;
      economicDowngradeReason: null;
      document: Record<string, unknown>;
    }>();

    hoisted.mockFetchLockedForecastsForAdminEvaluation.mockResolvedValue({
      status: 'ready',
      data: [
        {
          id: 'researcher-9__usd-nfp__2026-09',
          ownerUid: 'researcher-9',
          indicatorId: 'usd-nfp',
          releaseId: 'usd-nfp__2026-09',
          referencePeriod: '2026-09',
          forecastValue: 210,
          forecastRangeLow: 200,
          forecastRangeHigh: 220,
          economicBias: 'inline',
          usdDirectionPrediction: 'bullish',
          usdPairScope: 'DXY',
          confidenceNote: 'Lock note',
          lockState: 'locked',
          createdAt: makeTimestamp('2026-10-01T10:00:00Z'),
          updatedAt: makeTimestamp('2026-10-01T11:00:00Z'),
          lockedAt: makeTimestamp('2026-10-01T11:00:00Z'),
        },
      ],
      fetchedAtIso: '2026-11-01T12:00:00.000Z',
    });

    hoisted.mockEvaluateAndPersistVerifiedOutcome
      .mockReturnValueOnce(firstEvalDeferred.promise)
      .mockResolvedValueOnce({
        ok: true,
        committed: true,
        verifiedByServerRead: true,
        collection: 'verified_outcomes',
        evaluationId: 'researcher-9__usd-nfp__2026-09__rev0__15m',
        docPath: 'verified_outcomes/researcher-9__usd-nfp__2026-09__rev0__15m',
        authorizedByUid: 'admin-uid-2',
        revisionNumber: 0,
        overallStatus: 'inconclusive',
        economicScoringDowngradedToInconclusive: false,
        economicDowngradeReason: null,
        document: {
          id: 'researcher-9__usd-nfp__2026-09__rev0__15m',
          ownerUid: 'researcher-9',
          forecastId: 'researcher-9__usd-nfp__2026-09',
          releaseId: 'usd-nfp__2026-09',
          snapshotSource: 'shared',
          snapshotId: null,
          indicatorId: 'usd-nfp',
          evaluationHorizon: '15m',
          economicOutcome: 'correct',
          usdReactionOutcome: 'inconclusive',
          economicErrorAmount: 0,
          usdHorizonChangePct: null,
          verificationTier: 'admin_verified',
          evaluationSource: 'admin_audit',
          evaluatedAt: makeTimestamp('2026-11-01T12:05:00Z'),
          createdAt: makeTimestamp('2026-11-01T12:05:00Z'),
          updatedAt: makeTimestamp('2026-11-01T12:05:00Z'),
        },
      });

    const { rerender } = render(<AdminReleaseManagementView />);
    await screen.findByRole('article', {
      name: /Release usd-nfp__2026-09/i,
    });

    await user.click(
      screen.getByRole('tab', { name: /Verified Outcomes & Accuracy/i }),
    );

    // Start mutation under admin-uid-1
    await user.click(
      screen.getByRole('button', { name: /Review Verified Outcome/i }),
    );
    await user.click(
      screen.getByRole('button', { name: /Confirm & Persist Evaluation/i }),
    );
    expect(hoisted.mockEvaluateAndPersistVerifiedOutcome).toHaveBeenCalledTimes(1);

    // Switch authenticated Admin UID to admin-uid-2 while first write is in flight
    Object.assign(hoisted.authState, {
      ...hoisted.defaultAuth,
      user: {
        uid: 'admin-uid-2',
        email: 'admin2@example.com',
        displayName: 'Backup Admin',
      },
    });
    rerender(<AdminReleaseManagementView />);
    await screen.findByRole('button', { name: /Review Verified Outcome/i });

    const fetchCallsBeforeStaleResolve =
      hoisted.mockFetchVerifiedOutcomes.mock.calls.length;

    // Resolving admin-uid-1's deferred promise must be ignored cleanly (no reload, no stale banner)
    firstEvalDeferred.resolve({
      ok: true,
      committed: true,
      verifiedByServerRead: true,
      collection: 'verified_outcomes',
      evaluationId: 'researcher-9__usd-nfp__2026-09__rev0__15m',
      docPath: 'verified_outcomes/researcher-9__usd-nfp__2026-09__rev0__15m',
      authorizedByUid: 'admin-uid-1',
      revisionNumber: 0,
      overallStatus: 'inconclusive',
      economicScoringDowngradedToInconclusive: false,
      economicDowngradeReason: null,
      document: {},
    });
    await Promise.resolve();
    await Promise.resolve();

    expect(hoisted.mockFetchVerifiedOutcomes.mock.calls.length).toBe(
      fetchCallsBeforeStaleResolve,
    );
    expect(
      screen.queryByText(/Persisted create-only evaluation/i),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText(/Admin session changed while evaluation was in progress/i),
    ).not.toBeInTheDocument();

    // admin-uid-2 is NOT locked out and can immediately trigger a fresh evaluation
    await waitFor(() => {
      const btn = screen.getByRole('button', {
        name: /Review Verified Outcome/i,
      });
      expect(btn).not.toBeDisabled();
    });
    const reviewBtn = screen.getByRole('button', {
      name: /Review Verified Outcome/i,
    });
    await user.click(reviewBtn);
    await user.click(
      screen.getByRole('button', { name: /Confirm & Persist Evaluation/i }),
    );

    expect(hoisted.mockEvaluateAndPersistVerifiedOutcome).toHaveBeenCalledTimes(2);
    expect(await screen.findByRole('status')).toHaveTextContent(
      /Persisted create-only evaluation researcher-9__usd-nfp__2026-09__rev0__15m/i,
    );
  });

  it('12. Stage 2 Prefill: never auto-fetches, classifies manual_required + FOMC T+1 check cleanly, and leaves draft empty', async () => {
    const user = userEvent.setup();
    const releases: EconomicReleaseDoc[] = [
      ...makeSampleReleases(),
      {
        id: 'usd-retail__2026-10',
        indicatorId: 'usd-retail',
        indicatorCode: 'RETAIL-SALES',
        referencePeriod: '2026-10',
        scheduledReleaseUtc: makeTimestamp('2026-11-15T13:30:00Z'),
        sourcePublishedUtc: null,
        collectedUtc: null,
        actualValue: null,
        revisedFromValue: null,
        revisionNumber: 0,
        latestRevisionId: null,
        unitLabel: 'MoM % Change',
        releaseStatus: 'scheduled',
        sourceUrl: null,
        createdAt: makeTimestamp('2026-10-01T12:00:00Z'),
        updatedAt: makeTimestamp('2026-10-01T12:00:00Z'),
      },
      {
        id: 'usd-fomc__2026-10-29',
        indicatorId: 'usd-fomc',
        indicatorCode: 'FOMC-RATE',
        referencePeriod: '2026-10-29',
        scheduledReleaseUtc: makeTimestamp('2026-10-29T18:00:00Z'),
        sourcePublishedUtc: null,
        collectedUtc: null,
        actualValue: null,
        revisedFromValue: null,
        revisionNumber: 0,
        latestRevisionId: null,
        unitLabel: 'Percent (%) Upper Bound',
        releaseStatus: 'scheduled',
        sourceUrl: null,
        createdAt: makeTimestamp('2026-10-01T12:00:00Z'),
        updatedAt: makeTimestamp('2026-10-01T12:00:00Z'),
      },
    ];

    hoisted.mockFetchEconomicReleasesReadOnly.mockResolvedValue({
      status: 'ready',
      data: releases,
      source: 'firestore',
      fetchedAtIso: '2026-11-01T12:00:00.000Z',
    });

    hoisted.mockFetchNyFedEffrLast.mockResolvedValue({
      ok: true,
      endpointKind: 'last',
      requestUrl: 'https://markets.newyorkfed.org/api/rates/unsecured/effr/last/5.json',
      httpStatus: 200,
      retrievedAt: '2026-10-31T13:15:00.000Z',
      cachedAt: '2026-10-31T13:15:00.000Z',
      expiresAt: '2026-10-31T13:30:00.000Z',
      fromCache: false,
      sourceAgency: 'Federal Reserve Bank of New York',
      sourceUrl: 'https://www.newyorkfed.org/markets/reference-rates/effr',
      termsUrl: 'https://www.newyorkfed.org/privacy/termsofuse',
      verificationScope: 'daily_post_effective_verification',
      isImmediateFomcAnnouncementCapture: false,
      sourceAttribution: 'NY Fed EFFR',
      timingNotice: 'Daily T+1 post-effective verification (~09:00 ET).',
      observations: [
        {
          observationDate: '2026-10-30',
          rateType: 'EFFR',
          sourceAgency: 'Federal Reserve Bank of New York',
          verificationScope: 'daily_post_effective_verification',
          isImmediateFomcAnnouncementCapture: false,
          sourceAttribution: 'NY Fed EFFR',
          sourceUrl: 'https://www.newyorkfed.org/markets/reference-rates/effr',
          retrievedAt: '2026-10-31T13:15:00.000Z',
          percentRate: 4.58,
          targetRateFrom: 4.5,
          targetRateTo: 4.75,
          fomcTargetBounds: {
            regime: 'target_range',
            lowerBound: 4.5,
            upperBound: 4.75,
            singleTargetRate: null,
            effectivePolicyScalarValue: 4.75,
          },
          methodologyEra: 'post-2016-volume-percentiles',
          revisionIndicator: '',
          isRevised: false,
          volumeInBillions: 98,
          percentiles: { p1: 4.55, p25: 4.57, p75: 4.59, p99: 4.62 },
          intradayStats: null,
          footnoteId: null,
          rawRecord: {},
        },
      ],
      revisedCount: 0,
      isEmpty: false,
      coalesced: false,
      rawResponse: {},
    });

    render(<AdminReleaseManagementView />);
    await screen.findByRole('article', {
      name: /Release usd-retail__2026-10/i,
    });

    await user.click(
      screen.getByRole('tab', { name: /Publish Official Actual/i }),
    );

    // Never auto-fetches on mount or mode switch
    expect(hoisted.mockFetchBlsInflationIndicator).not.toHaveBeenCalled();
    expect(hoisted.mockFetchVerifiedBlsSeriesViaBrowserGet).not.toHaveBeenCalled();
    expect(hoisted.mockFetchBeaIndicatorSnapshot).not.toHaveBeenCalled();
    expect(hoisted.mockFetchNyFedEffrLast).not.toHaveBeenCalled();

    // BLS quota counter renders for BLS indicator
    const prefillRegion = screen.getByRole('region', {
      name: /Official Release Prefill Assistant/i,
    });
    expect(within(prefillRegion).getByText(/BLS Quota: 23\/25 left/i)).toBeInTheDocument();

    // Switch to manual_required retail indicator
    await user.selectOptions(
      screen.getByLabelText(/Eligible Unreleased \/ Missing Release/i),
      'usd-retail__2026-10',
    );
    expect(
      within(prefillRegion).getByText(
        /Manual Admin Entry Required \(REQUIRES_OFF_BROWSER_FRED_OR_FEDERAL_API\)/i,
      ),
    ).toBeInTheDocument();
    expect(
      within(prefillRegion).queryByRole('button', {
        name: /Fetch Official Prefill Candidate/i,
      }),
    ).not.toBeInTheDocument();

    // Switch to FOMC and run explicit T+1 verification check
    await user.selectOptions(
      screen.getByLabelText(/Eligible Unreleased \/ Missing Release/i),
      'usd-fomc__2026-10-29',
    );
    expect(
      within(prefillRegion).getByText(
        /IMMEDIATE_FOMC_ANNOUNCEMENT_REQUIRES_MANUAL_ENTRY/i,
      ),
    ).toBeInTheDocument();

    await user.click(
      within(prefillRegion).getByRole('button', {
        name: /Check NY Fed EFFR \(T\+1 Verification\)/i,
      }),
    );

    expect(hoisted.mockFetchNyFedEffrLast).toHaveBeenCalledTimes(1);
    expect(
      await within(prefillRegion).findByText(
        /NY Fed T\+1 Post-Effective Verification · 2026-10-30/i,
      ),
    ).toBeInTheDocument();
    expect(
      within(prefillRegion).getByText(/FOMC Target Bounds: 4\.5% – 4\.75%/i),
    ).toBeInTheDocument();
    expect(screen.getByLabelText(/Official Actual Value/i)).toHaveValue('');
    expect(screen.getByLabelText(/Publication Date \(ET\)/i)).toHaveValue('');
    expect(
      screen.getByLabelText(/Publication Time \(America\/New_York\)/i),
    ).toHaveValue('');
    await user.click(screen.getByRole('button', { name: /UTC \/ ISO-8601/i }));
    expect(
      screen.getByLabelText(/Official Source Publication Timestamp \(UTC\)/i),
    ).toHaveValue('');
  });

  it('13. Stage 2 Prefill: matches target referencePeriod, preserves numeric zero and P warnings, leaves sourcePublishedUtc blank, and completes 2-step publish', async () => {
    const user = userEvent.setup();
    const releases: EconomicReleaseDoc[] = [
      {
        id: 'usd-nfp__2026-10',
        indicatorId: 'usd-nfp',
        indicatorCode: 'NFP',
        referencePeriod: '2026-10',
        scheduledReleaseUtc: makeTimestamp('2026-11-06T13:30:00Z'),
        sourcePublishedUtc: null,
        collectedUtc: null,
        actualValue: null,
        revisedFromValue: null,
        revisionNumber: 0,
        latestRevisionId: null,
        unitLabel: 'Thousands of Jobs (MoM)',
        releaseStatus: 'scheduled',
        sourceUrl: null,
        createdAt: makeTimestamp('2026-10-01T12:00:00Z'),
        updatedAt: makeTimestamp('2026-10-01T12:00:00Z'),
      },
    ];

    hoisted.mockFetchEconomicReleasesReadOnly.mockResolvedValue({
      status: 'ready',
      data: releases,
      source: 'firestore',
      fetchedAtIso: '2026-11-06T14:00:00.000Z',
    });

    // Feed intentionally includes newer 2026-11 (+250) AND target 2026-10 (0 MoM change with P flag)
    hoisted.mockFetchVerifiedBlsSeriesViaBrowserGet.mockResolvedValue({
      ok: true,
      transport: 'browser-get-v1',
      requestUrl: 'https://api.bls.gov/publicAPI/v1/timeseries/data/CES0000000001',
      indicatorId: 'usd-nfp',
      code: 'NFP',
      officialSeriesId: 'CES0000000001',
      sourceAgency: 'Bureau of Labor Statistics (BLS)',
      sourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
      sourceAttribution: 'BLS Public Data API v1',
      retrievedAt: '2026-12-04T13:35:00.000Z',
      cachedAt: '2026-12-04T13:35:00.000Z',
      expiresAt: '2026-12-04T14:05:00.000Z',
      fromCache: false,
      coalesced: false,
      threeYearWindowOnly: true,
      historyLimitNote: '3y',
      yearsCovered: [2026],
      blsStatus: 'REQUEST_SUCCEEDED',
      blsMessages: [],
      validCount: 3,
      missingValueCount: 0,
      isEmpty: false,
      observations: [
        {
          indicatorId: 'usd-nfp',
          officialSeriesId: 'CES0000000001',
          sourceAgency: 'Bureau of Labor Statistics (BLS)',
          observationYear: 2026,
          observationPeriod: 'M09',
          rawValue: 159000,
          unit: 'Thousands of Persons (Level, SA)',
          sourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
          retrievedAt: '2026-12-04T13:35:00.000Z',
          validationStatus: 'valid',
          footnotes: [],
        },
        {
          indicatorId: 'usd-nfp',
          officialSeriesId: 'CES0000000001',
          sourceAgency: 'Bureau of Labor Statistics (BLS)',
          observationYear: 2026,
          observationPeriod: 'M10',
          rawValue: 159000,
          unit: 'Thousands of Persons (Level, SA)',
          sourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
          retrievedAt: '2026-12-04T13:35:00.000Z',
          validationStatus: 'valid',
          footnotes: [{ code: 'P', text: 'preliminary' }],
        },
        {
          indicatorId: 'usd-nfp',
          officialSeriesId: 'CES0000000001',
          sourceAgency: 'Bureau of Labor Statistics (BLS)',
          observationYear: 2026,
          observationPeriod: 'M11',
          rawValue: 159250,
          unit: 'Thousands of Persons (Level, SA)',
          sourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
          retrievedAt: '2026-12-04T13:35:00.000Z',
          validationStatus: 'valid',
          footnotes: [{ code: 'P', text: 'preliminary' }],
        },
      ],
    });

    hoisted.mockPublishInitialRelease.mockResolvedValue({
      ok: true,
      committed: true,
      verifiedByServerRead: true,
      releaseId: 'usd-nfp__2026-10',
      docPath: 'economic_releases/usd-nfp__2026-10',
      authorizedByUid: 'admin-uid-1',
      document: {
        ...releases[0],
        actualValue: 0,
        releaseStatus: 'released',
      },
    });

    render(<AdminReleaseManagementView />);
    await screen.findByRole('article', { name: /Release usd-nfp__2026-10/i });

    await user.click(
      screen.getByRole('tab', { name: /Publish Official Actual/i }),
    );

    const prefillRegion = screen.getByRole('region', {
      name: /Official Release Prefill Assistant/i,
    });

    await user.click(
      within(prefillRegion).getByRole('button', {
        name: /Fetch Official Prefill Candidate/i,
      }),
    );

    expect(
      await within(prefillRegion).findByText(/CANDIDATE · usd-nfp__2026-10/i),
    ).toBeInTheDocument();
    expect(within(prefillRegion).getByText('Preliminary (P)')).toBeInTheDocument();
    expect(
      within(prefillRegion).getByText(
        /BLS marks 2026-10 NFP as Preliminary \(P\)/i,
      ),
    ).toBeInTheDocument();
    expect(
      within(prefillRegion).getByText(/0 \(Thousands of Jobs \(MoM\)\)/i),
    ).toBeInTheDocument();

    // Must not auto-publish or auto-mark missing
    expect(hoisted.mockPublishInitialRelease).not.toHaveBeenCalled();
    expect(hoisted.mockMarkReleaseMissing).not.toHaveBeenCalled();

    await user.click(
      within(prefillRegion).getByRole('button', {
        name: /Apply Value & Source URL to Draft/i,
      }),
    );

    expect(screen.getByLabelText(/Official Actual Value/i)).toHaveValue('0');
    expect(screen.getByLabelText(/Official Source URL/i)).toHaveValue(
      'https://www.bls.gov/news.release/empsit.nr0.htm',
    );
    // CRITICAL: retrievedAt must never be populated into Official Source Publication Timestamp (ET or UTC)
    expect(screen.getByLabelText(/Publication Date \(ET\)/i)).toHaveValue('');
    expect(
      screen.getByLabelText(/Publication Time \(America\/New_York\)/i),
    ).toHaveValue('');
    expect(
      screen.getByRole('button', { name: /Review Official Publication/i }),
    ).toBeDisabled();

    await user.click(screen.getByRole('button', { name: /UTC \/ ISO-8601/i }));
    const utcInput = screen.getByLabelText(
      /Official Source Publication Timestamp \(UTC\)/i,
    );
    expect(utcInput).toHaveValue('');
    expect(
      screen.getByRole('button', { name: /Review Official Publication/i }),
    ).toBeDisabled();

    // Admin manually verifies and enters official publication UTC, then confirms 2-step publish
    await user.type(utcInput, '2026-11-06T13:30:00Z');
    await user.click(
      screen.getByRole('button', { name: /Review Official Publication/i }),
    );
    await user.click(
      screen.getByRole('button', { name: /Confirm & Publish Official Actual/i }),
    );

    expect(hoisted.mockPublishInitialRelease).toHaveBeenCalledTimes(1);
    expect(hoisted.mockPublishInitialRelease).toHaveBeenCalledWith({
      indicatorId: 'usd-nfp',
      referencePeriod: '2026-10',
      actualValue: 0,
      sourcePublishedUtcMs: Date.parse('2026-11-06T13:30:00Z'),
      sourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
      confirmWrite: true,
    });
  });

  it('14. Stage 2 Prefill: rejects unavailable/X values without filling zero, surfaces BEA stale & line-drift warnings, allows manual override, and discards stale in-flight fetches', async () => {
    const user = userEvent.setup();
    const releases: EconomicReleaseDoc[] = [
      ...makeSampleReleases(),
      {
        id: 'usd-pce-core__2026-09',
        indicatorId: 'usd-pce-core',
        indicatorCode: 'PCE-CORE',
        referencePeriod: '2026-09',
        scheduledReleaseUtc: makeTimestamp('2026-10-30T12:30:00Z'),
        sourcePublishedUtc: null,
        collectedUtc: null,
        actualValue: null,
        revisedFromValue: null,
        revisionNumber: 0,
        latestRevisionId: null,
        unitLabel: 'MoM % Change (SA)',
        releaseStatus: 'scheduled',
        sourceUrl: null,
        createdAt: makeTimestamp('2026-10-01T12:00:00Z'),
        updatedAt: makeTimestamp('2026-10-01T12:00:00Z'),
      },
    ];

    hoisted.mockFetchEconomicReleasesReadOnly.mockResolvedValue({
      status: 'ready',
      data: releases,
      source: 'firestore',
      fetchedAtIso: '2026-11-01T12:00:00.000Z',
    });

    // Deferred CPI inflation response for stale in-flight race check
    const staleCpiDeferred = createDeferred<unknown>();
    hoisted.mockFetchBlsInflationIndicator
      .mockReturnValueOnce(staleCpiDeferred.promise)
      .mockResolvedValueOnce({
        ok: true,
        indicatorId: 'usd-cpi-headline',
        code: 'CPI-HEADLINE',
        indicatorName: 'Consumer Price Index — Headline (CPI-U All Items)',
        category: 'CPI',
        officialSeriesId: 'CUSR0000SA0',
        sourceAgency: 'Bureau of Labor Statistics (BLS)',
        sourceUrl: 'https://www.bls.gov/news.release/cpi.nr0.htm',
        requestUrl: 'https://api.bls.gov/publicAPI/v1/timeseries/data/CUSR0000SA0',
        sourceAttribution: 'BLS',
        historyLimitNote: '3y',
        threeYearWindowOnly: true,
        seasonalAdjustment: 'SA',
        seasonalAdjustmentNote: 'SA index series',
        basePeriodLabel: '1982-84 = 100',
        rawUnit: 'Index (1982-84 = 100, SA)',
        derivedMomUnit: 'Derived Month-over-Month % Change (SA)',
        derivedYoyUnit: 'Derived 12-Month % Change (from SA Index)',
        preliminaryRevisionWindowMonths: 0,
        retrievedAt: '2026-11-12T13:35:00.000Z',
        cachedAt: '2026-11-12T13:35:00.000Z',
        expiresAt: '2026-11-12T14:05:00.000Z',
        fromCache: false,
        coalesced: false,
        yearsCovered: [2026],
        blsStatus: 'REQUEST_SUCCEEDED',
        blsMessages: [],
        observationCount: 1,
        validCount: 0,
        missingValueCount: 1,
        isEmpty: false,
        preliminaryPeriods: [],
        unavailablePeriods: ['2026M10'],
        earliestObservation: null,
        latestObservation: null,
        latestValidObservation: null,
        previousMonthObservation: null,
        priorYearMonthObservation: null,
        observations: [
          {
            indicatorId: 'usd-cpi-headline',
            officialSeriesId: 'CUSR0000SA0',
            period: '2026M10',
            isoMonth: '2026-10',
            observationYear: 2026,
            observationMonth: 10,
            observationPeriod: 'M10',
            monthIndex: 2026 * 12 + 9,
            seasonalAdjustment: 'SA',
            basePeriodLabel: '1982-84 = 100',
            rawUnit: 'Index (1982-84 = 100, SA)',
            derivedMomUnit: 'Derived Month-over-Month % Change (SA)',
            derivedYoyUnit: 'Derived 12-Month % Change (from SA Index)',
            indexValue: null,
            validationStatus: 'missing_value',
            momPct: null,
            momStatus: 'missing_current',
            momBasePeriod: null,
            momBaseValue: null,
            yoyPct: null,
            yoyStatus: 'missing_current',
            yoyBasePeriod: null,
            yoyBaseValue: null,
            isPreliminary: false,
            isUnavailable: true,
            footnoteCodes: ['X'],
            footnotes: [{ code: 'X', text: 'unavailable' }],
          },
        ],
        rawObservations: [],
        quotaStatus: hoisted.mockGetBlsConnectorStatus(),
      });

    hoisted.mockFetchBeaIndicatorSnapshot.mockResolvedValue({
      ok: true,
      indicatorId: 'usd-pce-core',
      registryCode: 'PCE-CORE',
      snapshotIndicatorCode: 'PCE_CORE',
      schemaVersion: '1.0',
      requestUrl:
        'https://salawunasiru2-max.github.io/ophicialfx-bea-snapshots/bea/latest/pce-core.json',
      httpStatus: 200,
      sourceAgency: 'Bureau of Economic Analysis (BEA)',
      sourceFile: 'NipaDataM.txt',
      officialReleaseUrl:
        'https://www.bea.gov/data/income-saving/personal-income',
      generatedAtUtc: '2026-10-01T00:00:00.000Z',
      sourceLastModified: '2026-10-01T00:00:00.000Z',
      sha256: 'abc123',
      retrievedAt: '2026-11-01T12:00:00.000Z',
      cachedAt: '2026-11-01T12:00:00.000Z',
      expiresAt: '2026-11-01T12:10:00.000Z',
      snapshotAgeHours: 756,
      freshnessStatus: 'stale',
      fromCache: false,
      coalesced: false,
      annualizationNotice:
        'Headline/Core PCE monthly changes are non-annualized MoM % (SA).',
      primarySeriesCode: 'DPCCRGM',
      series: [
        {
          seriesCode: 'DPCCRGM',
          seriesRole: 'primary',
          sourceTable: 'T20807',
          expectedLine: 25,
          resolvedLine: 26,
          lineMatchesExpected: false,
          frequency: 'Monthly',
          metricName: 'Fisher Price Index',
          calculationType: 'Percent change',
          seasonalAdjustment: 'SA',
          isAnnualizedRate: false,
          defaultScale: 0,
          unit: 'Monthly Percent Change (MoM %, non-annualized, SA)',
          latestObservation: { period: '2026M09', value: 0.2 },
          observations: [{ period: '2026M09', value: 0.2 }],
        },
      ],
      normalizedObservations: [],
    });

    render(<AdminReleaseManagementView />);
    await screen.findByRole('article', {
      name: /Release usd-pce-core__2026-09/i,
    });

    await user.click(
      screen.getByRole('tab', { name: /Publish Official Actual/i }),
    );

    const prefillRegion = screen.getByRole('region', {
      name: /Official Release Prefill Assistant/i,
    });

    // 1) Start CPI fetch, then immediately switch release to BEA Core PCE before it resolves
    await user.click(
      within(prefillRegion).getByRole('button', {
        name: /Fetch Official Prefill Candidate/i,
      }),
    );

    await user.selectOptions(
      screen.getByLabelText(/Eligible Unreleased \/ Missing Release/i),
      'usd-pce-core__2026-09',
    );

    // Resolve stale CPI fetch after switching release — must be discarded cleanly
    staleCpiDeferred.resolve({
      ok: false,
      indicatorId: 'usd-cpi-headline',
      officialSeriesId: 'CUSR0000SA0',
      error: {
        code: 'NETWORK_ERROR',
        message: 'Stale error that must not appear',
        occurredAt: '2026-11-12T13:35:00.000Z',
      },
      coalesced: false,
      quotaStatus: hoisted.mockGetBlsConnectorStatus(),
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(
      within(prefillRegion).queryByText(/Stale error that must not appear/i),
    ).not.toBeInTheDocument();

    // 2) Switch back to CPI and verify unavailable/X observation never turns into zero or marks missing
    await user.selectOptions(
      screen.getByLabelText(/Eligible Unreleased \/ Missing Release/i),
      'usd-cpi-headline__2026-10',
    );
    await user.click(
      within(prefillRegion).getByRole('button', {
        name: /Fetch Official Prefill Candidate/i,
      }),
    );

    expect(
      await within(prefillRegion).findByText(
        /Official Observation Unavailable for 2026-10/i,
      ),
    ).toBeInTheDocument();
    expect(
      within(prefillRegion).queryByRole('button', {
        name: /Apply Value & Source URL to Draft/i,
      }),
    ).not.toBeInTheDocument();
    expect(screen.getByLabelText(/Official Actual Value/i)).toHaveValue('');
    expect(hoisted.mockMarkReleaseMissing).not.toHaveBeenCalled();
    expect(hoisted.mockPublishInitialRelease).not.toHaveBeenCalled();

    // 3) Switch to BEA Core PCE -> surfaces stale + NIPA line-drift warnings, applies draft, allows manual override
    await user.selectOptions(
      screen.getByLabelText(/Eligible Unreleased \/ Missing Release/i),
      'usd-pce-core__2026-09',
    );
    await user.click(
      within(prefillRegion).getByRole('button', {
        name: /Fetch Official Prefill Candidate/i,
      }),
    );

    expect(
      await within(prefillRegion).findByText(/BEA snapshot is flagged STALE/i),
    ).toBeInTheDocument();
    expect(
      within(prefillRegion).getByText(
        /BEA NIPA line drift detected on T20807 for DPCCRGM/i,
      ),
    ).toBeInTheDocument();

    await user.click(
      within(prefillRegion).getByRole('button', {
        name: /Apply Value & Source URL to Draft/i,
      }),
    );

    const valueInput = screen.getByLabelText(/Official Actual Value/i);
    expect(valueInput).toHaveValue('0.2');
    expect(screen.getByLabelText(/Publication Date \(ET\)/i)).toHaveValue('');
    expect(
      screen.getByLabelText(/Publication Time \(America\/New_York\)/i),
    ).toHaveValue('');
    await user.click(screen.getByRole('button', { name: /UTC \/ ISO-8601/i }));
    expect(
      screen.getByLabelText(/Official Source Publication Timestamp \(UTC\)/i),
    ).toHaveValue('');

    // Manual override remains completely editable
    await user.clear(valueInput);
    await user.type(valueInput, '0.25');
    expect(valueInput).toHaveValue('0.25');
  });

  it('15. Stage 2 Prefill: scales JOLTS thousands to millions, warns when BLS daily quota is 0, and discards stale fetch on Admin session change', async () => {
    const user = userEvent.setup();
    const releases: EconomicReleaseDoc[] = [
      {
        id: 'usd-jolts-open__2026-09',
        indicatorId: 'usd-jolts-open',
        indicatorCode: 'JOLTS-OPEN',
        referencePeriod: '2026-09',
        scheduledReleaseUtc: makeTimestamp('2026-10-29T14:00:00Z'),
        sourcePublishedUtc: null,
        collectedUtc: null,
        actualValue: null,
        revisedFromValue: null,
        revisionNumber: 0,
        latestRevisionId: null,
        unitLabel: 'Millions of Openings',
        releaseStatus: 'scheduled',
        sourceUrl: null,
        createdAt: makeTimestamp('2026-10-01T12:00:00Z'),
        updatedAt: makeTimestamp('2026-10-01T12:00:00Z'),
      },
    ];

    hoisted.mockFetchEconomicReleasesReadOnly.mockResolvedValue({
      status: 'ready',
      data: releases,
      source: 'firestore',
      fetchedAtIso: '2026-11-01T12:00:00.000Z',
    });

    hoisted.mockGetBlsConnectorStatus.mockReturnValue({
      endpoint: 'https://api.bls.gov/publicAPI/v1/timeseries/data/',
      apiVersion: 'v1-unregistered',
      verifiedSeriesCount: 12,
      queriesUsedToday: 25,
      dailyQueryLimit: 25,
      queriesRemainingToday: 0,
      quotaDayKey: '2026-11-12',
      requestsInCurrent10sWindow: 0,
      maxRequestsPer10Seconds: 50,
      inFlightCount: 0,
      lastSuccessfulFetchAt: null,
      lastSuccessfulSeriesIds: [],
      lastError: null,
    });

    const staleJoltsDeferred = createDeferred<unknown>();
    hoisted.mockFetchVerifiedBlsSeriesViaBrowserGet
      .mockReturnValueOnce(staleJoltsDeferred.promise)
      .mockResolvedValueOnce({
        ok: true,
        transport: 'browser-get-v1',
        requestUrl:
          'https://api.bls.gov/publicAPI/v1/timeseries/data/JTS000000000000000JOL',
        indicatorId: 'usd-jolts-open',
        code: 'JOLTS-OPEN',
        officialSeriesId: 'JTS000000000000000JOL',
        sourceAgency: 'Bureau of Labor Statistics (BLS)',
        sourceUrl: 'https://www.bls.gov/news.release/jolts.nr0.htm',
        sourceAttribution: 'BLS Public Data API v1',
        retrievedAt: '2026-10-29T14:05:00.000Z',
        cachedAt: '2026-10-29T14:05:00.000Z',
        expiresAt: '2026-10-29T14:35:00.000Z',
        fromCache: true,
        coalesced: false,
        threeYearWindowOnly: true,
        historyLimitNote: '3y',
        yearsCovered: [2026],
        blsStatus: 'REQUEST_SUCCEEDED',
        blsMessages: [],
        validCount: 1,
        missingValueCount: 0,
        isEmpty: false,
        observations: [
          {
            indicatorId: 'usd-jolts-open',
            officialSeriesId: 'JTS000000000000000JOL',
            sourceAgency: 'Bureau of Labor Statistics (BLS)',
            observationYear: 2026,
            observationPeriod: 'M09',
            rawValue: 8059,
            unit: 'Thousands of Openings (SA)',
            sourceUrl: 'https://www.bls.gov/news.release/jolts.nr0.htm',
            retrievedAt: '2026-10-29T14:05:00.000Z',
            validationStatus: 'valid',
            footnotes: [],
          },
        ],
      });

    const { rerender } = render(<AdminReleaseManagementView />);
    await screen.findByRole('article', {
      name: /Release usd-jolts-open__2026-09/i,
    });

    await user.click(
      screen.getByRole('tab', { name: /Publish Official Actual/i }),
    );

    const prefillRegion = screen.getByRole('region', {
      name: /Official Release Prefill Assistant/i,
    });
    expect(
      within(prefillRegion).getByText(
        /Shared BLS v1 daily quota \(25 queries\/day\) is currently exhausted/i,
      ),
    ).toBeInTheDocument();

    // Start JOLTS fetch under admin-uid-1
    await user.click(
      within(prefillRegion).getByRole('button', {
        name: /Fetch Official Prefill Candidate/i,
      }),
    );

    // Switch Admin UID before deferred promise resolves
    Object.assign(hoisted.authState, {
      ...hoisted.defaultAuth,
      user: {
        uid: 'admin-uid-2',
        email: 'admin2@example.com',
        displayName: 'Backup Admin',
      },
    });
    rerender(<AdminReleaseManagementView />);

    staleJoltsDeferred.resolve({
      ok: false,
      transport: 'browser-get-v1',
      error: {
        code: 'DAILY_LIMIT_EXCEEDED',
        message: 'Stale UID quota error',
        occurredAt: '2026-10-29T14:05:00.000Z',
      },
      coalesced: false,
    });
    await Promise.resolve();
    await Promise.resolve();

    // Wait for admin-uid-2's reloaded prefill region and verify stale error never rendered
    const reloadedPrefillRegion = await screen.findByRole('region', {
      name: /Official Release Prefill Assistant/i,
    });
    expect(
      within(reloadedPrefillRegion).queryByText(/Stale UID quota error/i),
    ).not.toBeInTheDocument();

    // Now fetch cached JOLTS response under admin-uid-2 and verify 8059 -> 8.059 scaling
    await user.click(
      await within(reloadedPrefillRegion).findByRole('button', {
        name: /Fetch Official Prefill Candidate/i,
      }),
    );

    expect(
      await within(reloadedPrefillRegion).findByText(
        /8\.059 \(Millions of Openings\)/i,
      ),
    ).toBeInTheDocument();
    expect(
      within(reloadedPrefillRegion).getByText(/Scaled × 0\.001/i),
    ).toBeInTheDocument();
    expect(
      within(reloadedPrefillRegion).getByText('Cached Response'),
    ).toBeInTheDocument();
  });

  it('16. Publish ET mode converts 08:30 EDT to 12:30 UTC and 08:30 EST to 13:30 UTC with dual preview and exact payload ms', async () => {
    const user = userEvent.setup();
    const releases: EconomicReleaseDoc[] = [
      {
        id: 'usd-cpi-headline__2026-06',
        indicatorId: 'usd-cpi-headline',
        indicatorCode: 'CPI-HEADLINE',
        referencePeriod: '2026-06',
        scheduledReleaseUtc: makeTimestamp('2026-07-15T12:30:00Z'),
        sourcePublishedUtc: null,
        collectedUtc: null,
        actualValue: null,
        revisedFromValue: null,
        revisionNumber: 0,
        latestRevisionId: null,
        unitLabel: 'Derived MoM % Change (SA)',
        releaseStatus: 'scheduled',
        sourceUrl: null,
        createdAt: makeTimestamp('2026-06-01T12:00:00Z'),
        updatedAt: makeTimestamp('2026-06-01T12:00:00Z'),
      },
      ...makeSampleReleases(),
    ];

    hoisted.mockFetchEconomicReleasesReadOnly.mockResolvedValue({
      status: 'ready',
      data: releases,
      source: 'firestore',
      fetchedAtIso: '2026-11-15T12:00:00.000Z',
    });

    hoisted.mockPublishInitialRelease.mockResolvedValue({
      ok: true,
      committed: true,
      verifiedByServerRead: true,
      releaseId: 'usd-cpi-headline__2026-06',
      docPath: 'economic_releases/usd-cpi-headline__2026-06',
      authorizedByUid: 'admin-uid-1',
      document: releases[0],
    });

    render(<AdminReleaseManagementView />);
    await screen.findByRole('article', {
      name: /Release usd-cpi-headline__2026-06/i,
    });

    await user.click(
      screen.getByRole('tab', { name: /Publish Official Actual/i }),
    );

    // 1) Summer EDT release: 2026-07-15 08:30 EDT => 2026-07-15T12:30:00.000Z
    await user.type(screen.getByLabelText(/Official Actual Value/i), '0.3');
    await user.type(
      screen.getByLabelText(/Official Source URL/i),
      'https://www.bls.gov/news.release/cpi.nr0.htm',
    );
    await user.type(screen.getByLabelText(/Publication Date \(ET\)/i), '2026-07-15');
    await user.type(
      screen.getByLabelText(/Publication Time \(America\/New_York\)/i),
      '08:30',
    );

    expect(
      screen.getByText(/Published UTC: 2026-07-15T12:30:00\.000Z/i),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Eastern Time: 2026-07-15 08:30 EDT \(-04:00\)/i),
    ).toBeInTheDocument();

    // 2) Switch date to Winter EST: 2026-11-12 08:30 EST => 2026-11-12T13:30:00.000Z
    const dateInput = screen.getByLabelText(/Publication Date \(ET\)/i);
    await user.clear(dateInput);
    await user.type(dateInput, '2026-11-12');

    expect(
      screen.getByText(/Published UTC: 2026-11-12T13:30:00\.000Z/i),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Eastern Time: 2026-11-12 08:30 EST \(-05:00\)/i),
    ).toBeInTheDocument();

    await user.click(
      screen.getByRole('button', { name: /Review Official Publication/i }),
    );
    expect(
      screen.getByText(
        /2026-11-12T13:30:00\.000Z · 2026-11-12 08:30 EST \(-05:00\)/i,
      ),
    ).toBeInTheDocument();

    await user.click(
      screen.getByRole('button', { name: /Confirm & Publish Official Actual/i }),
    );

    expect(hoisted.mockPublishInitialRelease).toHaveBeenCalledWith({
      indicatorId: 'usd-cpi-headline',
      referencePeriod: '2026-06',
      actualValue: 0.3,
      sourcePublishedUtcMs: Date.UTC(2026, 10, 12, 13, 30, 0),
      sourceUrl: 'https://www.bls.gov/news.release/cpi.nr0.htm',
      confirmWrite: true,
    });
  });

  it('17. Publish and Revise ET modes enforce spring-forward rejection and fall-back DST disambiguation policies', async () => {
    const user = userEvent.setup();
    hoisted.mockRecordOfficialRevision.mockResolvedValue({
      ok: true,
      committed: true,
      verifiedByServerRead: true,
      releaseId: 'usd-nfp__2026-09',
      revisionId: 'rev-1',
      parentDocPath: 'economic_releases/usd-nfp__2026-09',
      revisionDocPath: 'economic_releases/usd-nfp__2026-09/revisions/rev-1',
      authorizedByUid: 'admin-uid-1',
      parentDocument: makeSampleReleases()[1],
      revisionDocument: makeSampleRevisions()[0],
    });

    render(<AdminReleaseManagementView />);
    await screen.findByRole('article', {
      name: /Release usd-cpi-headline__2026-10/i,
    });

    // Publish mode: spring-forward gap 2026-03-08 02:30 must be rejected
    await user.click(
      screen.getByRole('tab', { name: /Publish Official Actual/i }),
    );
    await user.type(screen.getByLabelText(/Official Actual Value/i), '0.2');
    await user.type(
      screen.getByLabelText(/Official Source URL/i),
      'https://www.bls.gov/news.release/cpi.nr0.htm',
    );
    await user.type(screen.getByLabelText(/Publication Date \(ET\)/i), '2026-03-08');
    await user.type(
      screen.getByLabelText(/Publication Time \(America\/New_York\)/i),
      '02:30',
    );

    expect(screen.getByRole('alert')).toHaveTextContent(/DST spring-forward gap/i);
    expect(
      screen.getByRole('button', { name: /Review Official Publication/i }),
    ).toBeDisabled();

    // Revise mode: fall-back ambiguity 2026-11-01 01:30 rejects by default, then resolves via prefer_edt / prefer_est
    await user.click(
      screen.getByRole('tab', { name: /Record Official Revision/i }),
    );
    await user.type(screen.getByLabelText(/Revised Official Value/i), '215');
    await user.type(
      screen.getByLabelText(/Revision Source URL/i),
      'https://www.bls.gov/news.release/empsit.nr0.htm',
    );
    await user.type(
      screen.getByLabelText(/Revision Publication Date \(ET\)/i),
      '2026-11-01',
    );
    await user.type(
      screen.getByLabelText(/Revision Publication Time \(America\/New_York\)/i),
      '01:30',
    );
    await user.type(
      screen.getByLabelText(/Official Revision Note/i),
      'DST fall-back check.',
    );

    expect(screen.getByRole('alert')).toHaveTextContent(/ambiguous in America\/New_York/i);
    expect(
      screen.getByRole('button', { name: /Review Official Revision/i }),
    ).toBeDisabled();

    await user.selectOptions(
      screen.getByLabelText(/Revision DST Fall-Back Ambiguity Handling/i),
      'prefer_edt',
    );
    expect(
      screen.getByText(/Published UTC: 2026-11-01T05:30:00\.000Z/i),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Eastern Time: 2026-11-01 01:30 EDT \(-04:00\)/i),
    ).toBeInTheDocument();

    await user.selectOptions(
      screen.getByLabelText(/Revision DST Fall-Back Ambiguity Handling/i),
      'prefer_est',
    );
    expect(
      screen.getByText(/Published UTC: 2026-11-01T06:30:00\.000Z/i),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Eastern Time: 2026-11-01 01:30 EST \(-05:00\)/i),
    ).toBeInTheDocument();

    await user.click(
      screen.getByRole('button', { name: /Review Official Revision/i }),
    );
    await user.click(
      screen.getByRole('button', {
        name: /Confirm & Record Official Revision/i,
      }),
    );

    expect(hoisted.mockRecordOfficialRevision).toHaveBeenCalledWith({
      indicatorId: 'usd-nfp',
      referencePeriod: '2026-09',
      newValue: 215,
      sourcePublishedUtcMs: Date.UTC(2026, 10, 1, 6, 30, 0),
      sourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
      revisionNote: 'DST fall-back check.',
      expectedCurrentRevisionNumber: 0,
      expectedNextRevisionNumber: 1,
      confirmWrite: true,
    });
  });

  it('18. UTC / ISO-8601 mode rejects bare timestamps without timezone suffixes and accepts fractional .000Z and offsets', async () => {
    const user = userEvent.setup();
    hoisted.mockPublishInitialRelease.mockResolvedValue({
      ok: true,
      committed: true,
      verifiedByServerRead: true,
      releaseId: 'usd-cpi-headline__2026-10',
      docPath: 'economic_releases/usd-cpi-headline__2026-10',
      authorizedByUid: 'admin-uid-1',
      document: makeSampleReleases()[0],
    });

    render(<AdminReleaseManagementView />);
    await screen.findByRole('article', {
      name: /Release usd-cpi-headline__2026-10/i,
    });

    await user.click(
      screen.getByRole('tab', { name: /Publish Official Actual/i }),
    );
    await user.type(screen.getByLabelText(/Official Actual Value/i), '0.4');
    await user.type(
      screen.getByLabelText(/Official Source URL/i),
      'https://www.bls.gov/news.release/cpi.nr0.htm',
    );
    await user.click(screen.getByRole('button', { name: /UTC \/ ISO-8601/i }));

    const utcInput = screen.getByLabelText(
      /Official Source Publication Timestamp \(UTC\)/i,
    );

    // Bare ET wall-clock string without suffix must NEVER silently parse as UTC
    await user.type(utcInput, '2026-11-12 08:30');
    expect(screen.getByRole('alert')).toHaveTextContent(
      /Timestamp must include an explicit timezone suffix/i,
    );
    expect(
      screen.getByRole('button', { name: /Review Official Publication/i }),
    ).toBeDisabled();

    // Invalid calendar date rejected
    await user.clear(utcInput);
    await user.type(utcInput, '2026-02-29T12:00:00Z');
    expect(screen.getByRole('alert')).toHaveTextContent(/invalid for 2026-02/i);

    // Out-of-range offset rejected
    await user.clear(utcInput);
    await user.type(utcInput, '2026-11-12T08:30:00+15:00');
    expect(screen.getByRole('alert')).toHaveTextContent(/out of range/i);

    // Fractional .000Z accepted and accurately converted
    await user.clear(utcInput);
    await user.type(utcInput, '2026-11-12T13:30:00.000Z');
    expect(
      screen.getByText(/Published UTC: 2026-11-12T13:30:00\.000Z/i),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Eastern Time: 2026-11-12 08:30 EST \(-05:00\)/i),
    ).toBeInTheDocument();

    await user.click(
      screen.getByRole('button', { name: /Review Official Publication/i }),
    );
    await user.click(
      screen.getByRole('button', { name: /Confirm & Publish Official Actual/i }),
    );

    expect(hoisted.mockPublishInitialRelease).toHaveBeenCalledWith({
      indicatorId: 'usd-cpi-headline',
      referencePeriod: '2026-10',
      actualValue: 0.4,
      sourcePublishedUtcMs: Date.UTC(2026, 10, 12, 13, 30, 0, 0),
      sourceUrl: 'https://www.bls.gov/news.release/cpi.nr0.htm',
      confirmWrite: true,
    });
  });

  it('19. Publish high-severity warnings block review/commit until acknowledged and reset acknowledgment when timestamp or warning set changes', async () => {
    const nowSpy = vi
      .spyOn(Date, 'now')
      .mockReturnValue(Date.UTC(2026, 10, 12, 14, 0, 0));
    try {
      const user = userEvent.setup();
      hoisted.mockPublishInitialRelease.mockResolvedValue({
        ok: true,
        committed: true,
        verifiedByServerRead: true,
        releaseId: 'usd-cpi-headline__2026-10',
        docPath: 'economic_releases/usd-cpi-headline__2026-10',
        authorizedByUid: 'admin-uid-1',
        document: makeSampleReleases()[0],
      });

      render(<AdminReleaseManagementView />);
      await screen.findByRole('article', {
        name: /Release usd-cpi-headline__2026-10/i,
      });

      await user.click(
        screen.getByRole('tab', { name: /Publish Official Actual/i }),
      );
      await user.type(screen.getByLabelText(/Official Actual Value/i), '0.4');
      await user.type(
        screen.getByLabelText(/Official Source URL/i),
        'https://www.bls.gov/news.release/cpi.nr0.htm',
      );
      await user.click(screen.getByRole('button', { name: /UTC \/ ISO-8601/i }));

      const utcInput = screen.getByLabelText(
        /Official Source Publication Timestamp \(UTC\)/i,
      );

      // 5h early vs 2026-11-12T13:30:00Z => ET-as-UTC suspected + before schedule
      await user.type(utcInput, '2026-11-12T08:30:00Z');

      const draftWarningRegion = screen.getByRole('region', {
        name: /Publication timestamp plausibility warnings/i,
      });
      expect(draftWarningRegion).toHaveTextContent(
        /ET_AS_UTC_OFFSET_SUSPECTED/i,
      );
      expect(draftWarningRegion).toHaveTextContent(/BEFORE_SCHEDULED_RELEASE/i);
      expect(draftWarningRegion).toHaveTextContent(
        /UTC: 2026-11-12T08:30:00\.000Z \| ET: 2026-11-12 03:30 EST \(-05:00\)/i,
      );

      // Review button must be blocked until acknowledged
      const reviewButton = screen.getByRole('button', {
        name: /Review Official Publication/i,
      });
      expect(reviewButton).toBeDisabled();

      const ackCheckbox = screen.getByRole('checkbox', {
        name: /I acknowledge the high-severity warning/i,
      });
      expect(ackCheckbox).not.toBeChecked();

      await user.click(ackCheckbox);
      expect(ackCheckbox).toBeChecked();
      expect(reviewButton).toBeEnabled();

      // Lock preview & verify warning summary is shown inside commit panel
      await user.click(reviewButton);
      const confirmWarningRegion = screen.getByRole('region', {
        name: /Commit timestamp plausibility confirmation summary/i,
      });
      expect(confirmWarningRegion).toHaveTextContent(
        /High-Severity Timestamp Warning Active/i,
      );
      expect(confirmWarningRegion).toHaveTextContent(
        /Acknowledged for 2026-11-12T08:30:00\.000Z/i,
      );

      // Changing the timestamp must reset acknowledgment and re-evaluate warnings
      await user.clear(utcInput);
      await user.type(utcInput, '2026-11-12T15:00:00Z'); // > 60s ahead of 14:00Z now

      const updatedWarningRegion = screen.getByRole('region', {
        name: /Publication timestamp plausibility warnings/i,
      });
      expect(updatedWarningRegion).toHaveTextContent(
        /FUTURE_PUBLICATION_TIMESTAMP/i,
      );
      expect(updatedWarningRegion).not.toHaveTextContent(
        /ET_AS_UTC_OFFSET_SUSPECTED/i,
      );

      const resetCheckbox = screen.getByRole('checkbox', {
        name: /I acknowledge the high-severity warning/i,
      });
      expect(resetCheckbox).not.toBeChecked();
      expect(
        screen.getByRole('button', { name: /Review Official Publication/i }),
      ).toBeDisabled();

      await user.click(resetCheckbox);
      await user.click(
        screen.getByRole('button', { name: /Review Official Publication/i }),
      );
      await user.click(
        screen.getByRole('button', { name: /Confirm & Publish Official Actual/i }),
      );

      // Entered timestamp is preserved without silent modification
      expect(hoisted.mockPublishInitialRelease).toHaveBeenCalledWith({
        indicatorId: 'usd-cpi-headline',
        referencePeriod: '2026-10',
        actualValue: 0.4,
        sourcePublishedUtcMs: Date.UTC(2026, 10, 12, 15, 0, 0),
        sourceUrl: 'https://www.bls.gov/news.release/cpi.nr0.htm',
        confirmWrite: true,
      });
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('20. Publish delayed >15m displays advisory warning before review and during commit without requiring high-severity acknowledgment', async () => {
    const nowSpy = vi
      .spyOn(Date, 'now')
      .mockReturnValue(Date.UTC(2026, 10, 12, 15, 0, 0));
    try {
      const user = userEvent.setup();
      hoisted.mockPublishInitialRelease.mockResolvedValue({
        ok: true,
        committed: true,
        verifiedByServerRead: true,
        releaseId: 'usd-cpi-headline__2026-10',
        docPath: 'economic_releases/usd-cpi-headline__2026-10',
        authorizedByUid: 'admin-uid-1',
        document: makeSampleReleases()[0],
      });

      render(<AdminReleaseManagementView />);
      await screen.findByRole('article', {
        name: /Release usd-cpi-headline__2026-10/i,
      });

      await user.click(
        screen.getByRole('tab', { name: /Publish Official Actual/i }),
      );
      await user.type(screen.getByLabelText(/Official Actual Value/i), '0.3');
      await user.type(
        screen.getByLabelText(/Official Source URL/i),
        'https://www.bls.gov/news.release/cpi.nr0.htm',
      );
      await user.type(
        screen.getByLabelText(/Publication Date \(ET\)/i),
        '2026-11-12',
      );
      await user.type(
        screen.getByLabelText(/Publication Time \(America\/New_York\)/i),
        '08:55',
      ); // +25m after 08:30 EST

      const draftWarningRegion = screen.getByRole('region', {
        name: /Publication timestamp plausibility warnings/i,
      });
      expect(draftWarningRegion).toHaveTextContent(
        /DELAYED_INITIAL_PUBLICATION/i,
      );
      expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();

      const reviewButton = screen.getByRole('button', {
        name: /Review Official Publication/i,
      });
      expect(reviewButton).toBeEnabled();
      await user.click(reviewButton);

      expect(
        screen.getByRole('region', {
          name: /Commit timestamp plausibility confirmation summary/i,
        }),
      ).toHaveTextContent(/Advisory Timestamp Notice/i);

      await user.click(
        screen.getByRole('button', { name: /Confirm & Publish Official Actual/i }),
      );
      expect(hoisted.mockPublishInitialRelease).toHaveBeenCalledWith({
        indicatorId: 'usd-cpi-headline',
        referencePeriod: '2026-10',
        actualValue: 0.3,
        sourcePublishedUtcMs: Date.UTC(2026, 10, 12, 13, 55, 0),
        sourceUrl: 'https://www.bls.gov/news.release/cpi.nr0.htm',
        confirmWrite: true,
      });
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('21. Revise mode allows months-later revisions without warnings while blocking pre-schedule and future revisions until acknowledged', async () => {
    const nowSpy = vi
      .spyOn(Date, 'now')
      .mockReturnValue(Date.UTC(2026, 11, 16, 15, 0, 0));
    try {
      const user = userEvent.setup();
      hoisted.mockRecordOfficialRevision.mockResolvedValue({
        ok: true,
        committed: true,
        verifiedByServerRead: true,
        releaseId: 'usd-nfp__2026-09',
        revisionId: 'rev-1',
        parentDocPath: 'economic_releases/usd-nfp__2026-09',
        revisionDocPath: 'economic_releases/usd-nfp__2026-09/revisions/rev-1',
        authorizedByUid: 'admin-uid-1',
        parentDocument: makeSampleReleases()[1],
        revisionDocument: makeSampleRevisions()[0],
      });

      render(<AdminReleaseManagementView />);
      await screen.findByRole('article', {
        name: /Release usd-nfp__2026-09/i,
      });

      await user.click(
        screen.getByRole('tab', { name: /Record Official Revision/i }),
      );
      await user.type(screen.getByLabelText(/Revised Official Value/i), '225');
      await user.type(
        screen.getByLabelText(/Revision Source URL/i),
        'https://www.bls.gov/news.release/empsit.nr0.htm',
      );
      await user.type(
        screen.getByLabelText(/Official Revision Note/i),
        'Benchmark revision check.',
      );

      // 2 months after 2026-10-02 schedule => zero warnings for revisions
      await user.type(
        screen.getByLabelText(/Revision Publication Date \(ET\)/i),
        '2026-12-04',
      );
      await user.type(
        screen.getByLabelText(/Revision Publication Time \(America\/New_York\)/i),
        '08:30',
      );
      expect(
        screen.queryByRole('region', {
          name: /Publication timestamp plausibility warnings/i,
        }),
      ).not.toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: /Review Official Revision/i }),
      ).toBeEnabled();

      // Switch to UTC mode and enter -4h pre-schedule timestamp (2026-10-02T08:30:00Z vs 12:30:00Z)
      await user.click(screen.getByRole('button', { name: /UTC \/ ISO-8601/i }));
      const reviseUtcInput = screen.getByLabelText(
        /Revision Publication Timestamp \(UTC\)/i,
      );
      await user.type(reviseUtcInput, '2026-10-02T08:30:00Z');

      const draftWarningRegion = screen.getByRole('region', {
        name: /Publication timestamp plausibility warnings/i,
      });
      expect(draftWarningRegion).toHaveTextContent(
        /ET_AS_UTC_OFFSET_SUSPECTED/i,
      );
      expect(draftWarningRegion).toHaveTextContent(/BEFORE_SCHEDULED_RELEASE/i);
      expect(
        screen.getByRole('button', { name: /Review Official Revision/i }),
      ).toBeDisabled();

      const ackCheckbox = screen.getByRole('checkbox', {
        name: /I acknowledge the high-severity warning/i,
      });
      await user.click(ackCheckbox);
      expect(
        screen.getByRole('button', { name: /Review Official Revision/i }),
      ).toBeEnabled();

      // Changing to a future revision timestamp must reset acknowledgment and require fresh ack
      await user.clear(reviseUtcInput);
      await user.type(reviseUtcInput, '2026-12-16T16:00:00Z');

      const futureWarningRegion = screen.getByRole('region', {
        name: /Publication timestamp plausibility warnings/i,
      });
      expect(futureWarningRegion).toHaveTextContent(
        /FUTURE_PUBLICATION_TIMESTAMP/i,
      );
      const resetCheckbox = screen.getByRole('checkbox', {
        name: /I acknowledge the high-severity warning/i,
      });
      expect(resetCheckbox).not.toBeChecked();
      expect(
        screen.getByRole('button', { name: /Review Official Revision/i }),
      ).toBeDisabled();

      await user.click(resetCheckbox);
      await user.click(
        screen.getByRole('button', { name: /Review Official Revision/i }),
      );
      expect(
        screen.getByRole('region', {
          name: /Commit timestamp plausibility confirmation summary/i,
        }),
      ).toHaveTextContent(/Acknowledged for 2026-12-16T16:00:00\.000Z/i);

      await user.click(
        screen.getByRole('button', {
          name: /Confirm & Record Official Revision/i,
        }),
      );

      expect(hoisted.mockRecordOfficialRevision).toHaveBeenCalledWith({
        indicatorId: 'usd-nfp',
        referencePeriod: '2026-09',
        newValue: 225,
        sourcePublishedUtcMs: Date.UTC(2026, 11, 16, 16, 0, 0),
        sourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
        revisionNote: 'Benchmark revision check.',
        expectedCurrentRevisionNumber: 0,
        expectedNextRevisionNumber: 1,
        confirmWrite: true,
      });
    } finally {
      nowSpy.mockRestore();
    }
  });
});
