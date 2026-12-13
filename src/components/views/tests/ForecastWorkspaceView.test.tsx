// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Timestamp } from 'firebase/firestore';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdminAccessStatus } from '../../../contexts/AuthContext';
import type {
  EconomicReleaseDoc,
  PreReleaseForecastDoc,
} from '../../../types/macro';
import { ForecastWorkspaceView } from '../ForecastWorkspaceView';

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
      uid: 'researcher-uid-1',
      email: 'researcher@example.com',
      displayName: 'Macro Researcher',
    },
    isAuthReady: true,
    isAuthenticated: true,
    isEmailVerified: true,
    isAdmin: false,
    adminStatus: 'missing',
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
    mockFetchMyForecasts: vi.fn(),
    mockCreateForecastDraft: vi.fn(),
    mockCreateLockedForecast: vi.fn(),
    mockUpdateForecastDraft: vi.fn(),
    mockLinkForecastToScheduledRelease: vi.fn(),
    mockLockPreReleaseForecast: vi.fn(),
    mockDeleteForecastDraft: vi.fn(),
    mockFetchEconomicReleasesReadOnly: vi.fn(),
    mockFetchPersonalMarketSnapshots: vi.fn(),
    mockFetchSharedMarketSnapshots: vi.fn(),
    mockCreatePersonalMarketSnapshot: vi.fn(),
    mockBackfillPersonalMarketSnapshot: vi.fn(),
    mockFetchPersonalEvaluations: vi.fn(),
    mockFetchVerifiedOutcomes: vi.fn(),
    mockEvaluateAndPersistPersonalForecast: vi.fn(),
    mockFetchPersonalAccuracySummaries: vi.fn(),
    mockFetchVerifiedAccuracySummaries: vi.fn(),
    mockRecomputePersonalAccuracySummaries: vi.fn(),
    mockFetchResearchEvidenceReadOnly: vi.fn(),
    mockCreateResearchEvidence: vi.fn(),
  };
});

vi.mock('../../../contexts/AuthContext', () => ({
  useAuth: () => hoisted.authState,
}));

vi.mock('../../../services/forecastLifecycleService', () => ({
  fetchMyForecasts: hoisted.mockFetchMyForecasts,
  createForecastDraft: hoisted.mockCreateForecastDraft,
  createLockedForecast: hoisted.mockCreateLockedForecast,
  updateForecastDraft: hoisted.mockUpdateForecastDraft,
  linkForecastToScheduledRelease: hoisted.mockLinkForecastToScheduledRelease,
  lockPreReleaseForecast: hoisted.mockLockPreReleaseForecast,
  deleteForecastDraft: hoisted.mockDeleteForecastDraft,
}));

vi.mock('../../../services/firestoreMacroReadService', async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import('../../../services/firestoreMacroReadService')
    >();
  return {
    ...actual,
    fetchEconomicReleasesReadOnly: hoisted.mockFetchEconomicReleasesReadOnly,
    fetchResearchEvidenceReadOnly: hoisted.mockFetchResearchEvidenceReadOnly,
  };
});

vi.mock('../../../services/researchEvidenceService', () => ({
  createResearchEvidence: hoisted.mockCreateResearchEvidence,
}));

vi.mock('../../../services/marketSnapshotService', () => ({
  fetchPersonalMarketSnapshots: hoisted.mockFetchPersonalMarketSnapshots,
  fetchSharedMarketSnapshots: hoisted.mockFetchSharedMarketSnapshots,
  createPersonalMarketSnapshot: hoisted.mockCreatePersonalMarketSnapshot,
  backfillPersonalMarketSnapshot: hoisted.mockBackfillPersonalMarketSnapshot,
}));

vi.mock('../../../services/forecastEvaluationService', () => ({
  fetchPersonalEvaluations: hoisted.mockFetchPersonalEvaluations,
  fetchVerifiedOutcomes: hoisted.mockFetchVerifiedOutcomes,
  evaluateAndPersistPersonalForecast:
    hoisted.mockEvaluateAndPersistPersonalForecast,
  fetchPersonalAccuracySummaries: hoisted.mockFetchPersonalAccuracySummaries,
  fetchVerifiedAccuracySummaries: hoisted.mockFetchVerifiedAccuracySummaries,
  recomputePersonalAccuracySummaries:
    hoisted.mockRecomputePersonalAccuracySummaries,
}));

function makeTimestamp(iso: string): Timestamp {
  const ms = Date.parse(iso);
  return {
    seconds: Math.floor(ms / 1000),
    nanoseconds: (ms % 1000) * 1_000_000,
    toMillis: () => ms,
    toDate: () => new Date(ms),
    isEqual: () => false,
    toJSON: () => ({
      seconds: Math.floor(ms / 1000),
      nanoseconds: 0,
      type: 'timestamp',
    }),
    valueOf: () => String(ms),
  } as unknown as Timestamp;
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

function makeSampleReleases(): EconomicReleaseDoc[] {
  return [
    // Eligible future scheduled release for NFP 2027-01
    {
      id: 'usd-nfp__2027-01',
      indicatorId: 'usd-nfp',
      indicatorCode: 'NFP',
      referencePeriod: '2027-01',
      scheduledReleaseUtc: makeTimestamp('2027-02-05T13:30:00Z'),
      sourcePublishedUtc: null,
      collectedUtc: null,
      actualValue: null,
      revisedFromValue: null,
      revisionNumber: 0,
      latestRevisionId: null,
      unitLabel: 'Thousands of Jobs (MoM)',
      releaseStatus: 'scheduled',
      sourceUrl: null,
      createdAt: makeTimestamp('2026-12-01T12:00:00Z'),
      updatedAt: makeTimestamp('2026-12-01T12:00:00Z'),
    },
    // Eligible future scheduled release for CPI 2027-01
    {
      id: 'usd-cpi-headline__2027-01',
      indicatorId: 'usd-cpi-headline',
      indicatorCode: 'CPI-HEADLINE',
      referencePeriod: '2027-01',
      scheduledReleaseUtc: makeTimestamp('2027-02-12T13:30:00Z'),
      sourcePublishedUtc: null,
      collectedUtc: null,
      actualValue: null,
      revisedFromValue: null,
      revisionNumber: 0,
      latestRevisionId: null,
      unitLabel: 'Index / % Change (MoM, YoY)',
      releaseStatus: 'scheduled',
      sourceUrl: null,
      createdAt: makeTimestamp('2026-12-01T12:00:00Z'),
      updatedAt: makeTimestamp('2026-12-01T12:00:00Z'),
    },
    // Ineligible: past deadline even though status is scheduled
    {
      id: 'usd-nfp__2026-11',
      indicatorId: 'usd-nfp',
      indicatorCode: 'NFP',
      referencePeriod: '2026-11',
      scheduledReleaseUtc: makeTimestamp('2026-12-04T13:30:00Z'),
      sourcePublishedUtc: null,
      collectedUtc: null,
      actualValue: null,
      revisedFromValue: null,
      revisionNumber: 0,
      latestRevisionId: null,
      unitLabel: 'Thousands of Jobs (MoM)',
      releaseStatus: 'scheduled',
      sourceUrl: null,
      createdAt: makeTimestamp('2026-11-01T12:00:00Z'),
      updatedAt: makeTimestamp('2026-11-01T12:00:00Z'),
    },
    // Ineligible: already released
    {
      id: 'usd-ppi-core__2026-10',
      indicatorId: 'usd-ppi-core',
      indicatorCode: 'PPI-CORE',
      referencePeriod: '2026-10',
      scheduledReleaseUtc: makeTimestamp('2026-11-14T13:30:00Z'),
      sourcePublishedUtc: makeTimestamp('2026-11-14T13:30:00Z'),
      collectedUtc: makeTimestamp('2026-11-14T13:30:05Z'),
      actualValue: 0.2,
      revisedFromValue: null,
      revisionNumber: 0,
      latestRevisionId: null,
      unitLabel: 'Index / % Change (MoM, YoY)',
      releaseStatus: 'released',
      sourceUrl: 'https://www.bls.gov/news.release/ppi.nr0.htm',
      createdAt: makeTimestamp('2026-10-20T12:00:00Z'),
      updatedAt: makeTimestamp('2026-11-14T13:30:05Z'),
    },
  ];
}

function makeSampleDraftZero(): PreReleaseForecastDoc {
  return {
    id: 'researcher-uid-1__usd-cpi-headline__2027-01',
    ownerUid: 'researcher-uid-1',
    indicatorId: 'usd-cpi-headline',
    releaseId: null,
    referencePeriod: '2027-01',
    forecastValue: 0,
    forecastRangeLow: 0,
    forecastRangeHigh: 0.2,
    economicBias: 'inline',
    usdDirectionPrediction: 'neutral',
    usdPairScope: 'DXY',
    confidenceNote: 'Flat headline print expected with energy pullback.',
    lockState: 'draft',
    createdAt: makeTimestamp('2026-12-09T10:00:00Z'),
    updatedAt: makeTimestamp('2026-12-09T11:00:00Z'),
    lockedAt: null,
  };
}

function makeSampleLinkedDraft(): PreReleaseForecastDoc {
  return {
    id: 'researcher-uid-1__usd-nfp__2027-01',
    ownerUid: 'researcher-uid-1',
    indicatorId: 'usd-nfp',
    releaseId: 'usd-nfp__2027-01',
    referencePeriod: '2027-01',
    forecastValue: 185,
    forecastRangeLow: 165,
    forecastRangeHigh: 210,
    economicBias: 'above_consensus',
    usdDirectionPrediction: 'bullish',
    usdPairScope: 'EURUSD',
    confidenceNote: 'Steady payroll trend ahead of January print.',
    lockState: 'draft',
    createdAt: makeTimestamp('2026-12-09T10:00:00Z'),
    updatedAt: makeTimestamp('2026-12-09T12:00:00Z'),
    lockedAt: null,
  };
}

function makeSampleLockedForecast(): PreReleaseForecastDoc {
  return {
    id: 'researcher-uid-1__usd-ppi-core__2026-10',
    ownerUid: 'researcher-uid-1',
    indicatorId: 'usd-ppi-core',
    releaseId: 'usd-ppi-core__2026-10',
    referencePeriod: '2026-10',
    forecastValue: 0.1,
    forecastRangeLow: 0,
    forecastRangeHigh: 0.3,
    economicBias: 'below_consensus',
    usdDirectionPrediction: 'bearish',
    usdPairScope: 'DXY',
    confidenceNote: 'Locked ahead of PPI release.',
    lockState: 'locked',
    createdAt: makeTimestamp('2026-11-10T10:00:00Z'),
    updatedAt: makeTimestamp('2026-11-12T15:00:00Z'),
    lockedAt: makeTimestamp('2026-11-12T15:00:00Z'),
  };
}

describe('ForecastWorkspaceView (Stage D2)', () => {
  beforeEach(() => {
    Object.assign(hoisted.authState, hoisted.defaultAuth);
    hoisted.authState.signIn.mockReset();
    hoisted.authState.signOut.mockReset();
    hoisted.authState.refreshAccessStatus.mockReset();

    hoisted.mockFetchMyForecasts.mockReset();
    hoisted.mockCreateForecastDraft.mockReset();
    hoisted.mockCreateLockedForecast.mockReset();
    hoisted.mockUpdateForecastDraft.mockReset();
    hoisted.mockLinkForecastToScheduledRelease.mockReset();
    hoisted.mockLockPreReleaseForecast.mockReset();
    hoisted.mockDeleteForecastDraft.mockReset();
    hoisted.mockFetchEconomicReleasesReadOnly.mockReset();
    hoisted.mockFetchPersonalMarketSnapshots.mockReset();
    hoisted.mockFetchSharedMarketSnapshots.mockReset();
    hoisted.mockCreatePersonalMarketSnapshot.mockReset();
    hoisted.mockBackfillPersonalMarketSnapshot.mockReset();
    hoisted.mockFetchPersonalEvaluations.mockReset();
    hoisted.mockFetchVerifiedOutcomes.mockReset();
    hoisted.mockEvaluateAndPersistPersonalForecast.mockReset();
    hoisted.mockFetchPersonalAccuracySummaries.mockReset();
    hoisted.mockFetchVerifiedAccuracySummaries.mockReset();
    hoisted.mockRecomputePersonalAccuracySummaries.mockReset();
    hoisted.mockFetchResearchEvidenceReadOnly.mockReset();
    hoisted.mockCreateResearchEvidence.mockReset();

    hoisted.mockFetchEconomicReleasesReadOnly.mockResolvedValue({
      status: 'ready',
      data: makeSampleReleases(),
      source: 'firestore',
      fetchedAtIso: '2026-12-10T12:00:00.000Z',
    });

    hoisted.mockFetchMyForecasts.mockResolvedValue({
      status: 'ready',
      data: [makeSampleDraftZero(), makeSampleLockedForecast()],
      ownerUid: 'researcher-uid-1',
      fetchedAtIso: '2026-12-10T12:00:00.000Z',
    });

    hoisted.mockFetchPersonalMarketSnapshots.mockResolvedValue({
      status: 'empty',
      data: [],
      fetchedAtIso: '2026-12-10T12:00:00.000Z',
    });

    hoisted.mockFetchSharedMarketSnapshots.mockResolvedValue({
      status: 'empty',
      data: [],
      fetchedAtIso: '2026-12-10T12:00:00.000Z',
    });

    hoisted.mockFetchPersonalEvaluations.mockResolvedValue({
      status: 'empty',
      data: [],
      fetchedAtIso: '2026-12-10T12:00:00.000Z',
    });

    hoisted.mockFetchVerifiedOutcomes.mockResolvedValue({
      status: 'empty',
      data: [],
      fetchedAtIso: '2026-12-10T12:00:00.000Z',
    });

    hoisted.mockFetchPersonalAccuracySummaries.mockResolvedValue({
      status: 'empty',
      data: [],
      fetchedAtIso: '2026-12-10T12:00:00.000Z',
    });

    hoisted.mockFetchVerifiedAccuracySummaries.mockResolvedValue({
      status: 'empty',
      data: [],
      fetchedAtIso: '2026-12-10T12:00:00.000Z',
    });

    hoisted.mockFetchResearchEvidenceReadOnly.mockResolvedValue({
      status: 'empty',
      data: [],
      source: 'firestore',
      fetchedAtIso: '2026-12-10T12:00:00.000Z',
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    cleanup();
    vi.restoreAllMocks();
  });

  it('1. restricts unauthenticated, unverified, and unconfigured users without Firestore reads or writes', async () => {
    const user = userEvent.setup();
    const onNavigate = vi.fn();

    // Signed out
    Object.assign(hoisted.authState, {
      user: null,
      isAuthenticated: false,
      isEmailVerified: false,
    });

    const { rerender } = render(<ForecastWorkspaceView onNavigate={onNavigate} />);
    expect(
      screen.getByRole('region', {
        name: /Pre-Release Forecast Authentication Gate/i,
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Sign in with Google to create, edit, and lock/i),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Sign in with Google/i }));
    expect(hoisted.authState.signIn).toHaveBeenCalledTimes(1);
    expect(hoisted.mockFetchMyForecasts).not.toHaveBeenCalled();
    expect(hoisted.mockFetchEconomicReleasesReadOnly).not.toHaveBeenCalled();
    expect(hoisted.mockFetchResearchEvidenceReadOnly).not.toHaveBeenCalled();

    // Unverified email
    Object.assign(hoisted.authState, {
      user: hoisted.defaultAuth.user,
      isAuthenticated: true,
      isEmailVerified: false,
    });
    rerender(<ForecastWorkspaceView onNavigate={onNavigate} />);
    expect(
      screen.getByText(/Email verification is required in your active Firebase ID token/i),
    ).toBeInTheDocument();
    await user.click(
      screen.getByRole('button', { name: /Re-check Verification/i }),
    );
    expect(hoisted.authState.refreshAccessStatus).toHaveBeenCalledTimes(1);
    expect(hoisted.mockFetchMyForecasts).not.toHaveBeenCalled();
    expect(hoisted.mockFetchResearchEvidenceReadOnly).not.toHaveBeenCalled();

    // Unconfigured Firebase
    Object.assign(hoisted.authState, {
      isConfigured: false,
      isAuthenticated: false,
    });
    rerender(<ForecastWorkspaceView onNavigate={onNavigate} />);
    expect(
      screen.getByText(/Firebase client configuration is incomplete/i),
    ).toBeInTheDocument();
    expect(hoisted.mockFetchMyForecasts).not.toHaveBeenCalled();
  });

  it('2. displays loading state cleanly and transitions to empty state when user has no forecasts', async () => {
    const deferredForecasts = createDeferred<{
      status: 'empty';
      data: [];
      ownerUid: string;
      fetchedAtIso: string;
    }>();
    hoisted.mockFetchMyForecasts.mockReturnValueOnce(deferredForecasts.promise);

    render(<ForecastWorkspaceView onNavigate={vi.fn()} />);

    expect(
      screen.getByRole('status', { name: /Loading forecasts/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Loading your pre-release forecasts from Firestore/i),
    ).toBeInTheDocument();

    deferredForecasts.resolve({
      status: 'empty',
      data: [],
      ownerUid: 'researcher-uid-1',
      fetchedAtIso: '2026-12-10T12:00:00.000Z',
    });

    expect(
      await screen.findByText(/No pre-release forecasts saved yet/i),
    ).toBeInTheDocument();
  });

  it('3. separates drafts from locked forecasts, preserves numeric zero, and protects locked forecasts from editing or deletion', async () => {
    render(<ForecastWorkspaceView onNavigate={vi.fn()} />);

    const draftsSection = await screen.findByRole('region', {
      name: /Editable Forecast Drafts/i,
    });
    const lockedSection = screen.getByRole('region', {
      name: /Locked Pre-Release Forecasts/i,
    });

    const draftCard = within(draftsSection).getByRole('article', {
      name: /Draft forecast researcher-uid-1__usd-cpi-headline__2027-01/i,
    });
    expect(within(draftCard).getByText('0')).toBeInTheDocument();
    expect(within(draftCard).getByText('0 to 0.2')).toBeInTheDocument();
    expect(within(draftCard).getByText(/In-Line with Consensus/i)).toBeInTheDocument();
    expect(within(draftCard).getByText(/Neutral USD/i)).toBeInTheDocument();
    expect(
      within(draftCard).getByRole('button', { name: /Edit Draft/i }),
    ).toBeInTheDocument();
    expect(
      within(draftCard).getByRole('button', { name: /Delete Draft/i }),
    ).toBeInTheDocument();

    const lockedCard = within(lockedSection).getByRole('article', {
      name: /Locked forecast researcher-uid-1__usd-ppi-core__2026-10/i,
    });
    expect(within(lockedCard).getByText(/Locked · Immutable/i)).toBeInTheDocument();
    expect(within(lockedCard).getByText('0 to 0.3')).toBeInTheDocument();
    expect(
      within(lockedCard).queryByRole('button', { name: /Edit Draft/i }),
    ).not.toBeInTheDocument();
    expect(
      within(lockedCard).queryByRole('button', { name: /Delete Draft/i }),
    ).not.toBeInTheDocument();
    expect(
      within(lockedCard).queryByRole('button', { name: /Lock Forecast/i }),
    ).not.toBeInTheDocument();
    expect(
      within(lockedCard).queryByRole('button', { name: /Link Release/i }),
    ).not.toBeInTheDocument();
  });

  it('4. validates create form inputs, rejects invalid ranges/periods, and creates a draft preserving numeric 0', async () => {
    const user = userEvent.setup();
    hoisted.mockFetchMyForecasts.mockResolvedValue({
      status: 'empty',
      data: [],
      ownerUid: 'researcher-uid-1',
      fetchedAtIso: '2026-12-10T12:00:00.000Z',
    });

    render(<ForecastWorkspaceView onNavigate={vi.fn()} />);
    await screen.findByText(/No pre-release forecasts saved yet/i);

    const createSection = screen.getByRole('region', {
      name: /Create Pre-Release Forecast/i,
    });

    // Attempt empty submission -> blocked before calling service
    await user.click(
      within(createSection).getByRole('button', { name: /Save Forecast Draft/i }),
    );
    expect(
      within(createSection).getByText(/Reference period is required/i),
    ).toBeInTheDocument();
    expect(hoisted.mockCreateForecastDraft).not.toHaveBeenCalled();

    // Enter invalid range (low > high) -> blocked
    await user.selectOptions(
      within(createSection).getByLabelText(/USD Indicator/i),
      'usd-cpi-headline',
    );
    await user.type(
      within(createSection).getByLabelText(/Reference Period/i),
      '2027-02',
    );
    await user.type(within(createSection).getByLabelText(/Forecast Value/i), '0');
    await user.type(within(createSection).getByLabelText(/Range Low/i), '0.5');
    await user.type(within(createSection).getByLabelText(/Range High/i), '0.1');

    await user.click(
      within(createSection).getByRole('button', { name: /Save Forecast Draft/i }),
    );
    expect(
      within(createSection).getByText(/forecastRangeLow \(0\.5\) cannot exceed forecastRangeHigh \(0\.1\)/i),
    ).toBeInTheDocument();
    expect(hoisted.mockCreateForecastDraft).not.toHaveBeenCalled();

    // Fix range to [0, 0.2] with numeric zero point forecast
    const lowInput = within(createSection).getByLabelText(/Range Low/i);
    const highInput = within(createSection).getByLabelText(/Range High/i);
    await user.clear(lowInput);
    await user.type(lowInput, '0');
    await user.clear(highInput);
    await user.type(highInput, '0.2');
    await user.selectOptions(
      within(createSection).getByLabelText(/Economic Bias/i),
      'inline',
    );
    await user.selectOptions(
      within(createSection).getByLabelText(/USD Direction/i),
      'neutral',
    );
    await user.type(
      within(createSection).getByLabelText(/Confidence & Rationale Note/i),
      'Zero change MoM expected',
    );

    const createdDoc: PreReleaseForecastDoc = {
      ...makeSampleDraftZero(),
      id: 'researcher-uid-1__usd-cpi-headline__2027-02',
      referencePeriod: '2027-02',
      confidenceNote: 'Zero change MoM expected',
    };

    hoisted.mockCreateForecastDraft.mockResolvedValueOnce({
      ok: true,
      committed: true,
      verifiedByServerRead: true,
      forecastId: createdDoc.id,
      docPath: `pre_release_forecasts/${createdDoc.id}`,
      ownerUid: 'researcher-uid-1',
      document: createdDoc,
    });
    hoisted.mockFetchMyForecasts.mockResolvedValueOnce({
      status: 'ready',
      data: [createdDoc],
      ownerUid: 'researcher-uid-1',
      fetchedAtIso: '2026-12-10T12:05:00.000Z',
    });

    await user.click(
      within(createSection).getByRole('button', { name: /Save Forecast Draft/i }),
    );

    expect(hoisted.mockCreateForecastDraft).toHaveBeenCalledTimes(1);
    expect(hoisted.mockCreateForecastDraft).toHaveBeenCalledWith({
      ownerUid: 'researcher-uid-1',
      indicatorId: 'usd-cpi-headline',
      referencePeriod: '2027-02',
      releaseId: null,
      forecastValue: 0,
      forecastRangeLow: 0,
      forecastRangeHigh: 0.2,
      economicBias: 'inline',
      usdDirectionPrediction: 'neutral',
      usdPairScope: 'DXY',
      confidenceNote: 'Zero change MoM expected',
    });

    const statusBanner = await screen.findByRole('status');
    expect(statusBanner).toHaveTextContent(/Forecast draft saved/i);
    expect(
      await screen.findByRole('article', {
        name: /Draft forecast researcher-uid-1__usd-cpi-headline__2027-02/i,
      }),
    ).toBeInTheDocument();
  });

  it('5. supports editing a draft (preserving numeric 0) and deleting a draft with explicit confirmation', async () => {
    const user = userEvent.setup();
    const zeroDraft = makeSampleDraftZero();

    render(<ForecastWorkspaceView onNavigate={vi.fn()} />);

    const draftCard = await screen.findByRole('article', {
      name: `Draft forecast ${zeroDraft.id}`,
    });

    await user.click(within(draftCard).getByRole('button', { name: /Edit Draft/i }));

    const editValueInput = within(draftCard).getByLabelText(/Forecast Value/i);
    // Numeric zero must prefill as '0', never ''
    expect(editValueInput).toHaveValue('0');

    const editNoteInput = within(draftCard).getByLabelText(/Confidence Note/i);
    await user.clear(editNoteInput);
    await user.type(editNoteInput, 'Updated note keeping zero forecast.');

    const updatedDoc: PreReleaseForecastDoc = {
      ...zeroDraft,
      confidenceNote: 'Updated note keeping zero forecast.',
    };
    hoisted.mockUpdateForecastDraft.mockResolvedValueOnce({
      ok: true,
      committed: true,
      verifiedByServerRead: true,
      forecastId: zeroDraft.id,
      docPath: `pre_release_forecasts/${zeroDraft.id}`,
      ownerUid: 'researcher-uid-1',
      document: updatedDoc,
    });
    hoisted.mockFetchMyForecasts.mockResolvedValueOnce({
      status: 'ready',
      data: [updatedDoc, makeSampleLockedForecast()],
      ownerUid: 'researcher-uid-1',
      fetchedAtIso: '2026-12-10T12:10:00.000Z',
    });

    await user.click(
      within(draftCard).getByRole('button', { name: /Save Changes/i }),
    );

    expect(hoisted.mockUpdateForecastDraft).toHaveBeenCalledWith({
      forecastId: zeroDraft.id,
      patch: {
        forecastValue: 0,
        forecastRangeLow: 0,
        forecastRangeHigh: 0.2,
        economicBias: 'inline',
        usdDirectionPrediction: 'neutral',
        usdPairScope: 'DXY',
        confidenceNote: 'Updated note keeping zero forecast.',
      },
      expectedUpdatedAtMs: zeroDraft.updatedAt.toMillis(),
    });

    expect(await screen.findByRole('status')).toHaveTextContent(/Draft updated/i);

    // Now delete the draft via explicit confirmation
    const refreshedDraftCard = screen.getByRole('article', {
      name: `Draft forecast ${zeroDraft.id}`,
    });
    await user.click(
      within(refreshedDraftCard).getByRole('button', { name: /Delete Draft/i }),
    );
    expect(hoisted.mockDeleteForecastDraft).not.toHaveBeenCalled();

    hoisted.mockDeleteForecastDraft.mockResolvedValueOnce({
      ok: true,
      committed: true,
      verifiedByServerRead: true,
      forecastId: zeroDraft.id,
      docPath: `pre_release_forecasts/${zeroDraft.id}`,
      ownerUid: 'researcher-uid-1',
    });
    hoisted.mockFetchMyForecasts.mockResolvedValueOnce({
      status: 'ready',
      data: [makeSampleLockedForecast()],
      ownerUid: 'researcher-uid-1',
      fetchedAtIso: '2026-12-10T12:12:00.000Z',
    });

    await user.click(
      within(refreshedDraftCard).getByRole('button', { name: /Confirm Delete/i }),
    );

    expect(hoisted.mockDeleteForecastDraft).toHaveBeenCalledWith({
      forecastId: zeroDraft.id,
      expectedUpdatedAtMs: updatedDoc.updatedAt.toMillis(),
    });
    expect(
      screen.queryByRole('article', { name: `Draft forecast ${zeroDraft.id}` }),
    ).not.toBeInTheDocument();
  });

  it('6. filters only eligible scheduled releases for linking and executes pre-release locking with confirmation', async () => {
    const user = userEvent.setup();
    const unlinkedCpiDraft = makeSampleDraftZero();
    const linkedNfpDraft = makeSampleLinkedDraft();
    const expiredUnlinkedDraft: PreReleaseForecastDoc = {
      ...makeSampleLinkedDraft(),
      id: 'researcher-uid-1__usd-nfp__2026-11',
      referencePeriod: '2026-11',
      releaseId: null,
    };

    hoisted.mockFetchMyForecasts.mockResolvedValue({
      status: 'ready',
      data: [unlinkedCpiDraft, linkedNfpDraft, expiredUnlinkedDraft],
      ownerUid: 'researcher-uid-1',
      fetchedAtIso: '2026-12-10T12:00:00.000Z',
    });

    render(<ForecastWorkspaceView onNavigate={vi.fn()} />);

    // Verify Create Forecast release dropdown ONLY includes open future scheduled releases
    const createReleaseSelect = await screen.findByLabelText(
      /Eligible Scheduled Release/i,
    );
    const createOptionValues = within(createReleaseSelect)
      .getAllByRole('option')
      .map((opt) => (opt as HTMLOptionElement).value);
    expect(createOptionValues).toContain('usd-nfp__2027-01');
    expect(createOptionValues).not.toContain('usd-nfp__2026-11'); // past deadline
    expect(createOptionValues).not.toContain('usd-ppi-core__2026-10'); // already released

    // Expired draft shows deadline closed & Lock disabled
    const expiredCard = screen.getByRole('article', {
      name: `Draft forecast ${expiredUnlinkedDraft.id}`,
    });
    expect(
      within(expiredCard).getByText(/Pre-release lock window for usd-nfp__2026-11 closed/i),
    ).toBeInTheDocument();
    expect(
      within(expiredCard).getByRole('button', { name: /Lock Forecast/i }),
    ).toBeDisabled();

    // Link unlinked CPI draft to eligible future release usd-cpi-headline__2027-01
    const cpiCard = screen.getByRole('article', {
      name: `Draft forecast ${unlinkedCpiDraft.id}`,
    });
    const linkedCpiDoc: PreReleaseForecastDoc = {
      ...unlinkedCpiDraft,
      releaseId: 'usd-cpi-headline__2027-01',
    };
    hoisted.mockLinkForecastToScheduledRelease.mockResolvedValueOnce({
      ok: true,
      committed: true,
      verifiedByServerRead: true,
      forecastId: unlinkedCpiDraft.id,
      docPath: `pre_release_forecasts/${unlinkedCpiDraft.id}`,
      ownerUid: 'researcher-uid-1',
      document: linkedCpiDoc,
    });
    hoisted.mockFetchMyForecasts.mockResolvedValueOnce({
      status: 'ready',
      data: [linkedCpiDoc, linkedNfpDraft, expiredUnlinkedDraft],
      ownerUid: 'researcher-uid-1',
      fetchedAtIso: '2026-12-10T12:02:00.000Z',
    });

    await user.click(
      within(cpiCard).getByRole('button', { name: /Link Release/i }),
    );
    expect(hoisted.mockLinkForecastToScheduledRelease).toHaveBeenCalledWith({
      forecastId: unlinkedCpiDraft.id,
      releaseId: 'usd-cpi-headline__2027-01',
      expectedUpdatedAtMs: unlinkedCpiDraft.updatedAt.toMillis(),
    });
    expect(await screen.findByRole('status')).toHaveTextContent(
      /Draft linked to usd-cpi-headline__2027-01/i,
    );

    // Lock the linked NFP draft with explicit confirmation
    const nfpCard = screen.getByRole('article', {
      name: `Draft forecast ${linkedNfpDraft.id}`,
    });
    await user.click(
      within(nfpCard).getByRole('button', { name: /Lock Forecast/i }),
    );
    expect(
      within(nfpCard).getByText(/Permanent Pre-Release Lock Warning/i),
    ).toBeInTheDocument();
    expect(hoisted.mockLockPreReleaseForecast).not.toHaveBeenCalled();

    const nowLockedDoc: PreReleaseForecastDoc = {
      ...linkedNfpDraft,
      lockState: 'locked',
      lockedAt: makeTimestamp('2026-12-10T12:05:00Z'),
    };
    hoisted.mockLockPreReleaseForecast.mockResolvedValueOnce({
      ok: true,
      committed: true,
      verifiedByServerRead: true,
      forecastId: linkedNfpDraft.id,
      docPath: `pre_release_forecasts/${linkedNfpDraft.id}`,
      ownerUid: 'researcher-uid-1',
      document: nowLockedDoc,
    });
    hoisted.mockFetchMyForecasts.mockResolvedValueOnce({
      status: 'ready',
      data: [linkedCpiDoc, nowLockedDoc, expiredUnlinkedDraft],
      ownerUid: 'researcher-uid-1',
      fetchedAtIso: '2026-12-10T12:05:00.000Z',
    });

    await user.click(
      within(nfpCard).getByRole('button', { name: /Confirm Permanent Lock/i }),
    );

    expect(hoisted.mockLockPreReleaseForecast).toHaveBeenCalledWith({
      forecastId: linkedNfpDraft.id,
      expectedReleaseId: 'usd-nfp__2027-01',
      expectedUpdatedAtMs: linkedNfpDraft.updatedAt.toMillis(),
    });

    const lockedSection = await screen.findByRole('region', {
      name: /Locked Pre-Release Forecasts/i,
    });
    expect(
      within(lockedSection).getByRole('article', {
        name: `Locked forecast ${linkedNfpDraft.id}`,
      }),
    ).toBeInTheDocument();
  });

  it('7. supports direct Create & Lock Pre-Release confirmation flow', async () => {
    const user = userEvent.setup();
    hoisted.mockFetchMyForecasts.mockResolvedValue({
      status: 'empty',
      data: [],
      ownerUid: 'researcher-uid-1',
      fetchedAtIso: '2026-12-10T12:00:00.000Z',
    });

    render(<ForecastWorkspaceView onNavigate={vi.fn()} />);
    await screen.findByText(/No pre-release forecasts saved yet/i);

    const createSection = screen.getByRole('region', {
      name: /Create Pre-Release Forecast/i,
    });

    // Selecting eligible release auto-fills referencePeriod '2027-01'
    await user.selectOptions(
      within(createSection).getByLabelText(/Eligible Scheduled Release/i),
      'usd-nfp__2027-01',
    );
    expect(
      within(createSection).getByLabelText(/Reference Period/i),
    ).toHaveValue('2027-01');

    await user.type(within(createSection).getByLabelText(/Forecast Value/i), '205');
    await user.selectOptions(
      within(createSection).getByLabelText(/USD Direction/i),
      'bullish',
    );

    await user.click(
      within(createSection).getByRole('button', {
        name: /Create & Lock Pre-Release/i,
      }),
    );

    expect(
      within(createSection).getByText(/Confirm Irreversible Pre-Release Lock/i),
    ).toBeInTheDocument();

    const lockedDoc: PreReleaseForecastDoc = {
      ...makeSampleLinkedDraft(),
      forecastValue: 205,
      forecastRangeLow: null,
      forecastRangeHigh: null,
      economicBias: 'unspecified',
      usdPairScope: 'DXY',
      confidenceNote: null,
      lockState: 'locked',
      lockedAt: makeTimestamp('2026-12-10T12:05:00Z'),
    };
    hoisted.mockCreateLockedForecast.mockResolvedValueOnce({
      ok: true,
      committed: true,
      verifiedByServerRead: true,
      forecastId: lockedDoc.id,
      docPath: `pre_release_forecasts/${lockedDoc.id}`,
      ownerUid: 'researcher-uid-1',
      document: lockedDoc,
    });
    hoisted.mockFetchMyForecasts.mockResolvedValueOnce({
      status: 'ready',
      data: [lockedDoc],
      ownerUid: 'researcher-uid-1',
      fetchedAtIso: '2026-12-10T12:05:00.000Z',
    });

    await user.click(
      within(createSection).getByRole('button', { name: /Confirm Permanent Lock/i }),
    );

    expect(hoisted.mockCreateLockedForecast).toHaveBeenCalledWith({
      ownerUid: 'researcher-uid-1',
      indicatorId: 'usd-nfp',
      referencePeriod: '2027-01',
      releaseId: 'usd-nfp__2027-01',
      forecastValue: 205,
      forecastRangeLow: null,
      forecastRangeHigh: null,
      economicBias: 'unspecified',
      usdDirectionPrediction: 'bullish',
      usdPairScope: 'DXY',
      confidenceNote: null,
    });
    expect(await screen.findByRole('status')).toHaveTextContent(
      /Pre-release forecast locked/i,
    );
  });

  it('8. handles offline, permission_denied, and unverified server readback failures honestly without claiming success', async () => {
    const user = userEvent.setup();

    // Offline error when fetching forecasts
    hoisted.mockFetchMyForecasts.mockResolvedValueOnce({
      status: 'firestore_unavailable',
      data: null,
      message:
        'Firestore server is offline or unreachable over the network; forecast operation could not be confirmed.',
    });
    hoisted.mockFetchEconomicReleasesReadOnly.mockResolvedValueOnce({
      status: 'offline',
      data: null,
      message: 'Firestore is offline or unreachable right now.',
    });

    render(<ForecastWorkspaceView onNavigate={vi.fn()} />);

    expect(
      await screen.findByText(/Offline or Firestore unreachable/i),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Economic release schedule offline/i),
    ).toBeInTheDocument();

    // Retry loads permission_denied cleanly
    hoisted.mockFetchMyForecasts.mockResolvedValueOnce({
      status: 'permission_denied',
      data: null,
      message: 'Firestore denied access to /pre_release_forecasts under security rules.',
    });
    hoisted.mockFetchEconomicReleasesReadOnly.mockResolvedValueOnce({
      status: 'ready',
      data: makeSampleReleases(),
      source: 'firestore',
      fetchedAtIso: '2026-12-10T12:02:00.000Z',
    });

    await user.click(screen.getByRole('button', { name: /Retry Load/i }));
    expect(
      await screen.findByText(/Firestore permission denied/i),
    ).toBeInTheDocument();

    // Retry loads empty so we can test unverified write readback rejection
    hoisted.mockFetchMyForecasts.mockResolvedValueOnce({
      status: 'empty',
      data: [],
      ownerUid: 'researcher-uid-1',
      fetchedAtIso: '2026-12-10T12:03:00.000Z',
    });
    await user.click(screen.getByRole('button', { name: /Retry Load/i }));
    await screen.findByText(/No pre-release forecasts saved yet/i);

    hoisted.mockCreateForecastDraft.mockResolvedValueOnce({
      ok: false,
      committed: 'unverified',
      reason: 'verification_failed',
      message: 'Server readback could not confirm created draft.',
      forecastId: 'researcher-uid-1__usd-nfp__2027-02',
    });

    const createSection = screen.getByRole('region', {
      name: /Create Pre-Release Forecast/i,
    });
    await user.type(
      within(createSection).getByLabelText(/Reference Period/i),
      '2027-02',
    );
    await user.type(within(createSection).getByLabelText(/Forecast Value/i), '175');
    await user.click(
      within(createSection).getByRole('button', { name: /Save Forecast Draft/i }),
    );

    const alertBanner = await screen.findByRole('alert');
    expect(alertBanner).toHaveTextContent(/Server Verification Unconfirmed/i);
    expect(
      screen.queryByText(/Forecast draft saved/i),
    ).not.toBeInTheDocument();
  });

  it('9. blocks rapid duplicate double-click submissions and reports duplicate_forecast rejections cleanly', async () => {
    const user = userEvent.setup();
    const deferredWrite = createDeferred<{
      ok: false;
      committed: false;
      reason: 'duplicate_forecast';
      message: string;
      forecastId: string;
    }>();

    hoisted.mockFetchMyForecasts.mockResolvedValue({
      status: 'empty',
      data: [],
      ownerUid: 'researcher-uid-1',
      fetchedAtIso: '2026-12-10T12:00:00.000Z',
    });
    hoisted.mockCreateForecastDraft.mockReturnValueOnce(deferredWrite.promise);

    render(<ForecastWorkspaceView onNavigate={vi.fn()} />);
    await screen.findByText(/No pre-release forecasts saved yet/i);

    const createSection = screen.getByRole('region', {
      name: /Create Pre-Release Forecast/i,
    });
    await user.type(
      within(createSection).getByLabelText(/Reference Period/i),
      '2027-01',
    );
    await user.type(within(createSection).getByLabelText(/Forecast Value/i), '190');

    const saveButton = within(createSection).getByRole('button', {
      name: /Save Forecast Draft/i,
    });
    await user.dblClick(saveButton);

    expect(saveButton).toBeDisabled();
    expect(saveButton).toHaveAttribute('aria-busy', 'true');
    expect(hoisted.mockCreateForecastDraft).toHaveBeenCalledTimes(1);

    deferredWrite.resolve({
      ok: false,
      committed: false,
      reason: 'duplicate_forecast',
      message:
        'Forecast "researcher-uid-1__usd-nfp__2027-01" already exists; edit the existing draft instead of overwriting.',
      forecastId: 'researcher-uid-1__usd-nfp__2027-01',
    });

    const alertBanner = await screen.findByRole('alert');
    expect(alertBanner).toHaveTextContent(/Duplicate Forecast/i);
    expect(saveButton).not.toBeDisabled();
  });

  it('10. renders auth loading state when isAuthReady is false without any Firestore calls', () => {
    Object.assign(hoisted.authState, {
      user: null,
      isAuthReady: false,
      isAuthenticated: false,
      isEmailVerified: false,
    });

    render(<ForecastWorkspaceView onNavigate={vi.fn()} />);

    expect(
      screen.getByText(/Checking your Firebase authentication session/i),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Sign in with Google/i }),
    ).not.toBeInTheDocument();
    expect(hoisted.mockFetchMyForecasts).not.toHaveBeenCalled();
    expect(hoisted.mockFetchEconomicReleasesReadOnly).not.toHaveBeenCalled();
  });

  it('11. isolates accounts on UID switch and sign-out, clears prior state, and ignores stale async responses', async () => {
    const user = userEvent.setup();

    const uid2Forecast: PreReleaseForecastDoc = {
      id: 'researcher-uid-2__usd-nfp__2027-01',
      ownerUid: 'researcher-uid-2',
      indicatorId: 'usd-nfp',
      releaseId: 'usd-nfp__2027-01',
      referencePeriod: '2027-01',
      forecastValue: 215,
      forecastRangeLow: 195,
      forecastRangeHigh: 235,
      economicBias: 'above_consensus',
      usdDirectionPrediction: 'bullish',
      usdPairScope: 'USDJPY',
      confidenceNote: 'UID2 isolated NFP forecast.',
      lockState: 'draft',
      createdAt: makeTimestamp('2026-12-10T08:00:00Z'),
      updatedAt: makeTimestamp('2026-12-10T08:30:00Z'),
      lockedAt: null,
    };

    const uid1StaleRefresh = createDeferred<{
      status: 'ready';
      data: PreReleaseForecastDoc[];
      ownerUid: string;
      fetchedAtIso: string;
    }>();

    hoisted.mockFetchMyForecasts.mockResolvedValueOnce({
      status: 'ready',
      data: [makeSampleDraftZero()],
      ownerUid: 'researcher-uid-1',
      fetchedAtIso: '2026-12-10T12:00:00.000Z',
    });

    const { rerender } = render(<ForecastWorkspaceView onNavigate={vi.fn()} />);
    await screen.findByLabelText(
      'Draft forecast researcher-uid-1__usd-cpi-headline__2027-01',
    );

    // Populate user-entered form inputs, filter, inline edit, and start a slow write + refresh on UID1
    const createSection = screen.getByRole('region', {
      name: /Create Pre-Release Forecast/i,
    });
    await user.type(
      within(createSection).getByLabelText(/Reference Period/i),
      '2027-03',
    );
    await user.type(within(createSection).getByLabelText(/Forecast Value/i), '99');
    await user.type(
      within(createSection).getByLabelText(/Confidence & Rationale Note/i),
      'Private UID1 thesis',
    );
    await user.selectOptions(
      screen.getByLabelText(/Filter forecasts by indicator/i),
      'usd-cpi-headline',
    );

    hoisted.mockFetchMyForecasts.mockReturnValueOnce(uid1StaleRefresh.promise);
    await user.click(screen.getByRole('button', { name: /^Refresh$/i }));

    const uid1StaleMutation = createDeferred<{
      ok: false;
      committed: false;
      reason: 'permission_denied';
      message: string;
      forecastId: string;
    }>();
    hoisted.mockCreateForecastDraft.mockReturnValueOnce(uid1StaleMutation.promise);
    await user.click(
      within(createSection).getByRole('button', { name: /Save Forecast Draft/i }),
    );

    // Switch account while mounted and while UID1 mutation/refresh are still pending
    hoisted.mockFetchMyForecasts.mockResolvedValueOnce({
      status: 'ready',
      data: [uid2Forecast],
      ownerUid: 'researcher-uid-2',
      fetchedAtIso: '2026-12-10T12:05:00.000Z',
    });
    Object.assign(hoisted.authState, {
      user: {
        uid: 'researcher-uid-2',
        email: 'uid2@example.com',
        displayName: 'Second Researcher',
      },
      isAuthenticated: true,
      isEmailVerified: true,
    });
    rerender(<ForecastWorkspaceView onNavigate={vi.fn()} />);

    expect(
      await screen.findByLabelText('Draft forecast researcher-uid-2__usd-nfp__2027-01'),
    ).toBeInTheDocument();

    // Resolve stale UID1 refresh and stale UID1 mutation AFTER UID2 mounted — must not overwrite UID2 state or show UID1 feedback
    await act(async () => {
      uid1StaleRefresh.resolve({
        status: 'ready',
        data: [makeSampleDraftZero()],
        ownerUid: 'researcher-uid-1',
        fetchedAtIso: '2026-12-10T12:01:00.000Z',
      });
      uid1StaleMutation.resolve({
        ok: false,
        committed: false,
        reason: 'permission_denied',
        message: 'Stale UID1 mutation error must never surface on UID2.',
        forecastId: 'researcher-uid-1__usd-nfp__2027-03',
      });
    });

    expect(
      screen.getByLabelText('Draft forecast researcher-uid-2__usd-nfp__2027-01'),
    ).toBeInTheDocument();
    expect(
      screen.queryByLabelText(
        'Draft forecast researcher-uid-1__usd-cpi-headline__2027-01',
      ),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText(/Stale UID1 mutation error/i),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(
      within(createSection).getByLabelText(/Reference Period/i),
    ).toHaveValue('');
    expect(
      within(createSection).getByLabelText(/Forecast Value/i),
    ).toHaveValue('');
    expect(
      within(createSection).getByLabelText(/Confidence & Rationale Note/i),
    ).toHaveValue('');
    expect(
      screen.getByLabelText(/Filter forecasts by indicator/i),
    ).toHaveValue('all');
    expect(
      screen.queryByRole('button', { name: /Save Changes/i }),
    ).not.toBeInTheDocument();

    // Also verify active confirmation & feedback banners clear on next account switch
    await user.click(screen.getByRole('button', { name: /Delete Draft/i }));
    expect(
      screen.getByText(/Delete this editable draft permanently/i),
    ).toBeInTheDocument();

    // Sign out clears workspace and renders sign-in gate
    Object.assign(hoisted.authState, {
      user: null,
      isAuthenticated: false,
      isEmailVerified: false,
    });
    rerender(<ForecastWorkspaceView onNavigate={vi.fn()} />);

    expect(
      screen.getByRole('region', {
        name: /Pre-Release Forecast Authentication Gate/i,
      }),
    ).toBeInTheDocument();
    expect(
      screen.queryByLabelText('Draft forecast researcher-uid-2__usd-nfp__2027-01'),
    ).not.toBeInTheDocument();
  });

  it('12. handles all Cancel actions (create lock, inline edit, draft lock, and draft delete) without mutating Firestore', async () => {
    const user = userEvent.setup();

    hoisted.mockFetchMyForecasts.mockResolvedValue({
      status: 'ready',
      data: [makeSampleLinkedDraft()],
      ownerUid: 'researcher-uid-1',
      fetchedAtIso: '2026-12-10T12:00:00.000Z',
    });

    render(<ForecastWorkspaceView onNavigate={vi.fn()} />);

    const draftCard = await screen.findByLabelText(
      'Draft forecast researcher-uid-1__usd-nfp__2027-01',
    );

    // 1) Create & Lock Cancel
    const createSection = screen.getByRole('region', {
      name: /Create Pre-Release Forecast/i,
    });
    await user.selectOptions(
      within(createSection).getByLabelText(/Eligible Scheduled Release/i),
      'usd-nfp__2027-01',
    );
    await user.type(within(createSection).getByLabelText(/Forecast Value/i), '180');
    await user.click(
      within(createSection).getByRole('button', {
        name: /Create & Lock Pre-Release/i,
      }),
    );
    expect(
      within(createSection).getByText(/Confirm Irreversible Pre-Release Lock/i),
    ).toBeInTheDocument();
    await user.click(
      within(createSection).getByRole('button', { name: /^Cancel$/i }),
    );
    expect(
      within(createSection).queryByText(/Confirm Irreversible Pre-Release Lock/i),
    ).not.toBeInTheDocument();
    expect(hoisted.mockCreateLockedForecast).not.toHaveBeenCalled();

    // 2) Inline Edit Cancel
    await user.click(within(draftCard).getByRole('button', { name: /Edit Draft/i }));
    expect(
      within(draftCard).getByRole('button', { name: /Save Changes/i }),
    ).toBeInTheDocument();
    await user.click(within(draftCard).getByRole('button', { name: /Cancel Edit/i }));
    expect(
      within(draftCard).queryByRole('button', { name: /Save Changes/i }),
    ).not.toBeInTheDocument();
    expect(hoisted.mockUpdateForecastDraft).not.toHaveBeenCalled();

    // 3) Draft Lock Cancel
    await user.click(within(draftCard).getByRole('button', { name: /Lock Forecast/i }));
    expect(
      within(draftCard).getByText(/Permanent Pre-Release Lock Warning/i),
    ).toBeInTheDocument();
    await user.click(within(draftCard).getByRole('button', { name: /Cancel Lock/i }));
    expect(
      within(draftCard).queryByText(/Permanent Pre-Release Lock Warning/i),
    ).not.toBeInTheDocument();
    expect(hoisted.mockLockPreReleaseForecast).not.toHaveBeenCalled();

    // 4) Draft Delete Cancel
    await user.click(within(draftCard).getByRole('button', { name: /Delete Draft/i }));
    expect(
      within(draftCard).getByText(/Delete this editable draft permanently/i),
    ).toBeInTheDocument();
    await user.click(within(draftCard).getByRole('button', { name: /Cancel Delete/i }));
    expect(
      within(draftCard).queryByText(/Delete this editable draft permanently/i),
    ).not.toBeInTheDocument();
    expect(hoisted.mockDeleteForecastDraft).not.toHaveBeenCalled();
  });

  it('13. rejects invalid inline edit ranges, point outside range, empty prediction fields, and empty pair scope', async () => {
    const user = userEvent.setup();

    hoisted.mockFetchMyForecasts.mockResolvedValue({
      status: 'ready',
      data: [makeSampleLinkedDraft()],
      ownerUid: 'researcher-uid-1',
      fetchedAtIso: '2026-12-10T12:00:00.000Z',
    });

    render(<ForecastWorkspaceView onNavigate={vi.fn()} />);

    const draftCard = await screen.findByLabelText(
      'Draft forecast researcher-uid-1__usd-nfp__2027-01',
    );
    await user.click(within(draftCard).getByRole('button', { name: /Edit Draft/i }));

    const valueInput = within(draftCard).getByLabelText(/Forecast Value/i);
    const lowInput = within(draftCard).getByLabelText(/Range Low/i);
    const highInput = within(draftCard).getByLabelText(/Range High/i);
    const biasSelect = within(draftCard).getByLabelText(/Economic Bias/i);
    const scopeInput = within(draftCard).getByLabelText(/Pair Scope/i);
    const noteInput = within(draftCard).getByLabelText(/Confidence Note/i);
    const saveChangesBtn = within(draftCard).getByRole('button', {
      name: /Save Changes/i,
    });

    // 1) low > high
    await user.clear(lowInput);
    await user.type(lowInput, '230');
    await user.clear(highInput);
    await user.type(highInput, '200');
    await user.click(saveChangesBtn);
    expect(await within(draftCard).findByRole('alert')).toHaveTextContent(
      /forecastRangeLow|range/i,
    );
    expect(hoisted.mockUpdateForecastDraft).not.toHaveBeenCalled();

    // 2) point outside valid range
    await user.clear(lowInput);
    await user.type(lowInput, '160');
    await user.clear(highInput);
    await user.type(highInput, '200');
    await user.clear(valueInput);
    await user.type(valueInput, '250');
    await user.click(saveChangesBtn);
    expect(await within(draftCard).findByRole('alert')).toHaveTextContent(
      /forecastValue|between/i,
    );
    expect(hoisted.mockUpdateForecastDraft).not.toHaveBeenCalled();

    // 3) empty pair scope
    await user.clear(valueInput);
    await user.type(valueInput, '180');
    await user.clear(scopeInput);
    await user.click(saveChangesBtn);
    expect(await within(draftCard).findByRole('alert')).toHaveTextContent(
      /usdPairScope|required/i,
    );
    expect(hoisted.mockUpdateForecastDraft).not.toHaveBeenCalled();

    // 4) clearing all numeric + bias + confidence note fields
    await user.type(scopeInput, 'DXY');
    await user.clear(valueInput);
    await user.clear(lowInput);
    await user.clear(highInput);
    await user.selectOptions(biasSelect, 'unspecified');
    await user.clear(noteInput);
    await user.click(saveChangesBtn);
    expect(await within(draftCard).findByRole('alert')).toHaveTextContent(
      /forecast|prediction/i,
    );
    expect(hoisted.mockUpdateForecastDraft).not.toHaveBeenCalled();
  });

  it('14. prevents duplicate double-click submissions on inline Edit, Link, Lock, and Delete actions', async () => {
    const user = userEvent.setup();

    const linkedDraft = makeSampleLinkedDraft();
    const unlinkedDraft = makeSampleDraftZero();

    hoisted.mockFetchMyForecasts.mockResolvedValue({
      status: 'ready',
      data: [unlinkedDraft, linkedDraft],
      ownerUid: 'researcher-uid-1',
      fetchedAtIso: '2026-12-10T12:00:00.000Z',
    });

    render(<ForecastWorkspaceView onNavigate={vi.fn()} />);
    const linkedCard = await screen.findByLabelText(
      'Draft forecast researcher-uid-1__usd-nfp__2027-01',
    );
    const unlinkedCard = screen.getByLabelText(
      'Draft forecast researcher-uid-1__usd-cpi-headline__2027-01',
    );

    // 1) Save Changes duplicate click guard
    const editDeferred = createDeferred<{
      ok: true;
      committed: true;
      verifiedByServerRead: true;
      forecastId: string;
      docPath: string;
      document: PreReleaseForecastDoc;
    }>();
    hoisted.mockUpdateForecastDraft.mockReturnValueOnce(editDeferred.promise);
    await user.click(within(linkedCard).getByRole('button', { name: /Edit Draft/i }));
    const saveChangesBtn = within(linkedCard).getByRole('button', {
      name: /Save Changes/i,
    });
    await user.dblClick(saveChangesBtn);
    expect(hoisted.mockUpdateForecastDraft).toHaveBeenCalledTimes(1);
    expect(saveChangesBtn).toBeDisabled();
    expect(saveChangesBtn).toHaveAttribute('aria-busy', 'true');
    editDeferred.resolve({
      ok: true,
      committed: true,
      verifiedByServerRead: true,
      forecastId: linkedDraft.id,
      docPath: `pre_release_forecasts/${linkedDraft.id}`,
      document: linkedDraft,
    });
    await screen.findByRole('status');

    // 2) Link Release duplicate click guard
    const linkDeferred = createDeferred<{
      ok: true;
      committed: true;
      verifiedByServerRead: true;
      forecastId: string;
      docPath: string;
      document: PreReleaseForecastDoc;
    }>();
    hoisted.mockLinkForecastToScheduledRelease.mockReturnValueOnce(
      linkDeferred.promise,
    );
    const linkBtn = within(unlinkedCard).getByRole('button', {
      name: /Link Release/i,
    });
    await user.dblClick(linkBtn);
    expect(hoisted.mockLinkForecastToScheduledRelease).toHaveBeenCalledTimes(1);
    expect(linkBtn).toBeDisabled();
    linkDeferred.resolve({
      ok: true,
      committed: true,
      verifiedByServerRead: true,
      forecastId: unlinkedDraft.id,
      docPath: `pre_release_forecasts/${unlinkedDraft.id}`,
      document: { ...unlinkedDraft, releaseId: 'usd-cpi-headline__2027-01' },
    });
    await screen.findByRole('status');

    // 3) Confirm Permanent Lock duplicate click guard
    const lockDeferred = createDeferred<{
      ok: false;
      committed: false;
      reason: 'conflict';
      message: string;
      forecastId: string;
    }>();
    hoisted.mockLockPreReleaseForecast.mockReturnValueOnce(lockDeferred.promise);
    await user.click(
      within(linkedCard).getByRole('button', { name: /Lock Forecast/i }),
    );
    const confirmLockBtn = within(linkedCard).getByRole('button', {
      name: /Confirm Permanent Lock/i,
    });
    await user.dblClick(confirmLockBtn);
    expect(hoisted.mockLockPreReleaseForecast).toHaveBeenCalledTimes(1);
    expect(confirmLockBtn).toBeDisabled();
    expect(confirmLockBtn).toHaveAttribute('aria-busy', 'true');
    lockDeferred.resolve({
      ok: false,
      committed: false,
      reason: 'conflict',
      message: 'Draft modified concurrently.',
      forecastId: linkedDraft.id,
    });
    await screen.findByRole('alert');

    // 4) Confirm Delete duplicate click guard
    const deleteDeferred = createDeferred<{
      ok: true;
      committed: true;
      verifiedByServerRead: true;
      forecastId: string;
      docPath: string;
    }>();
    hoisted.mockDeleteForecastDraft.mockReturnValueOnce(deleteDeferred.promise);
    await user.click(
      within(linkedCard).getByRole('button', { name: /Delete Draft/i }),
    );
    const confirmDeleteBtn = within(linkedCard).getByRole('button', {
      name: /Confirm Delete/i,
    });
    await user.dblClick(confirmDeleteBtn);
    expect(hoisted.mockDeleteForecastDraft).toHaveBeenCalledTimes(1);
    expect(confirmDeleteBtn).toBeDisabled();
    expect(confirmDeleteBtn).toHaveAttribute('aria-busy', 'true');
    deleteDeferred.resolve({
      ok: true,
      committed: true,
      verifiedByServerRead: true,
      forecastId: linkedDraft.id,
      docPath: `pre_release_forecasts/${linkedDraft.id}`,
    });
    await screen.findByRole('status');
  });

  it('15. filters saved forecasts by indicator, triggers forceRefresh on Refresh, and blocks ineligible releases', async () => {
    const user = userEvent.setup();

    const pastLinkedDraft: PreReleaseForecastDoc = {
      id: 'researcher-uid-1__usd-nfp__2026-11',
      ownerUid: 'researcher-uid-1',
      indicatorId: 'usd-nfp',
      releaseId: 'usd-nfp__2026-11',
      referencePeriod: '2026-11',
      forecastValue: 160,
      forecastRangeLow: 140,
      forecastRangeHigh: 180,
      economicBias: 'inline',
      usdDirectionPrediction: 'neutral',
      usdPairScope: 'DXY',
      confidenceNote: 'Past cutoff NFP draft.',
      lockState: 'draft',
      createdAt: makeTimestamp('2026-12-01T10:00:00Z'),
      updatedAt: makeTimestamp('2026-12-01T11:00:00Z'),
      lockedAt: null,
    };

    const unlinkedReleasedDraft: PreReleaseForecastDoc = {
      id: 'researcher-uid-1__usd-ppi-core__2026-10',
      ownerUid: 'researcher-uid-1',
      indicatorId: 'usd-ppi-core',
      releaseId: null,
      referencePeriod: '2026-10',
      forecastValue: 0.2,
      forecastRangeLow: 0.1,
      forecastRangeHigh: 0.3,
      economicBias: 'inline',
      usdDirectionPrediction: 'neutral',
      usdPairScope: 'DXY',
      confidenceNote: 'Unlinked draft for already released period.',
      lockState: 'draft',
      createdAt: makeTimestamp('2026-11-10T10:00:00Z'),
      updatedAt: makeTimestamp('2026-11-10T11:00:00Z'),
      lockedAt: null,
    };

    hoisted.mockFetchMyForecasts.mockResolvedValue({
      status: 'ready',
      data: [
        makeSampleDraftZero(),
        pastLinkedDraft,
        unlinkedReleasedDraft,
        makeSampleLockedForecast(),
      ],
      ownerUid: 'researcher-uid-1',
      fetchedAtIso: '2026-12-10T12:00:00.000Z',
    });

    render(<ForecastWorkspaceView onNavigate={vi.fn()} />);
    await screen.findByLabelText(
      'Draft forecast researcher-uid-1__usd-cpi-headline__2027-01',
    );

    // Filter to usd-nfp only
    await user.selectOptions(
      screen.getByLabelText(/Filter forecasts by indicator/i),
      'usd-nfp',
    );
    expect(
      screen.getByLabelText('Draft forecast researcher-uid-1__usd-nfp__2026-11'),
    ).toBeInTheDocument();
    expect(
      screen.queryByLabelText(
        'Draft forecast researcher-uid-1__usd-cpi-headline__2027-01',
      ),
    ).not.toBeInTheDocument();
    expect(
      screen.getByText(/No permanently locked pre-release forecasts yet/i),
    ).toBeInTheDocument();

    // Filter to indicator with zero forecasts
    await user.selectOptions(
      screen.getByLabelText(/Filter forecasts by indicator/i),
      'usd-gdp',
    );
    expect(
      screen.getByText(/No editable drafts match the current filter/i),
    ).toBeInTheDocument();

    // Reset filter to 'all'
    await user.selectOptions(
      screen.getByLabelText(/Filter forecasts by indicator/i),
      'all',
    );

    // Ineligible create release dropdown must exclude past-deadline & released
    const createSection = screen.getByRole('region', {
      name: /Create Pre-Release Forecast/i,
    });
    const createReleaseOptions = within(createSection)
      .getByLabelText(/Eligible Scheduled Release/i)
      .querySelectorAll('option');
    const optionValues = Array.from(createReleaseOptions).map((o) =>
      o.getAttribute('value'),
    );
    expect(optionValues).toContain('usd-nfp__2027-01');
    expect(optionValues).not.toContain('usd-nfp__2026-11');
    expect(optionValues).not.toContain('usd-ppi-core__2026-10');

    // Unlinked draft for missing release shows missing reason in create form
    await user.type(
      within(createSection).getByLabelText(/Reference Period/i),
      '2028-05',
    );
    expect(
      within(createSection).getByText(
        /No scheduled economic release is registered yet for usd-nfp \(2028-05\)/i,
      ),
    ).toBeInTheDocument();

    // Past-deadline linked draft has Lock Forecast disabled and cannot lock
    const pastDraftCard = screen.getByLabelText(
      'Draft forecast researcher-uid-1__usd-nfp__2026-11',
    );
    expect(
      within(pastDraftCard).getByRole('button', { name: /Lock Forecast/i }),
    ).toBeDisabled();

    // Released unlinked draft shows released status block and no Link Release button
    const releasedUnlinkedCard = screen.getByLabelText(
      'Draft forecast researcher-uid-1__usd-ppi-core__2026-10',
    );
    expect(
      within(releasedUnlinkedCard).getByText(/has status "released"/i),
    ).toBeInTheDocument();
    expect(
      within(releasedUnlinkedCard).queryByRole('button', {
        name: /Link Release/i,
      }),
    ).not.toBeInTheDocument();

    // Manual Refresh calls fetchEconomicReleasesReadOnly({ forceRefresh: true })
    hoisted.mockFetchEconomicReleasesReadOnly.mockClear();
    hoisted.mockFetchMyForecasts.mockClear();
    await user.click(screen.getByRole('button', { name: /^Refresh$/i }));
    expect(hoisted.mockFetchMyForecasts).toHaveBeenCalledTimes(1);
    expect(hoisted.mockFetchEconomicReleasesReadOnly).toHaveBeenCalledWith({
      forceRefresh: true,
    });
  });

  it('16. disables permanent lock confirmation when scheduled deadline passes while open and handles server conflict/rejection errors', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    // 4 seconds before NFP 2027-01 release cutoff (2027-02-05T13:30:00Z)
    vi.setSystemTime(new Date('2027-02-05T13:29:56.000Z'));

    const user = userEvent.setup({
      advanceTimers: (ms) => vi.advanceTimersByTime(ms),
    });

    hoisted.mockFetchMyForecasts.mockResolvedValue({
      status: 'ready',
      data: [makeSampleLinkedDraft()],
      ownerUid: 'researcher-uid-1',
      fetchedAtIso: '2027-02-05T13:29:56.000Z',
    });

    render(<ForecastWorkspaceView onNavigate={vi.fn()} />);

    const draftCard = await screen.findByLabelText(
      'Draft forecast researcher-uid-1__usd-nfp__2027-01',
    );
    const createSection = screen.getByRole('region', {
      name: /Create Pre-Release Forecast/i,
    });

    // Open both Draft Lock confirmation and Create & Lock confirmation right before cutoff
    await user.click(
      within(draftCard).getByRole('button', { name: /Lock Forecast/i }),
    );
    await user.selectOptions(
      within(createSection).getByLabelText(/Eligible Scheduled Release/i),
      'usd-nfp__2027-01',
    );
    await user.type(within(createSection).getByLabelText(/Forecast Value/i), '182');
    await user.click(
      within(createSection).getByRole('button', {
        name: /Create & Lock Pre-Release/i,
      }),
    );

    const draftConfirmBtn = within(draftCard).getByRole('button', {
      name: /Confirm Permanent Lock/i,
    });
    const createConfirmBtn = within(createSection).getByRole('button', {
      name: /Confirm Permanent Lock/i,
    });
    expect(draftConfirmBtn).not.toBeDisabled();
    expect(createConfirmBtn).not.toBeDisabled();

    // Advance past scheduled release cutoff (13:30:00Z)
    await act(async () => {
      vi.advanceTimersByTime(6_000);
    });

    expect(draftConfirmBtn).toBeDisabled();
    expect(createConfirmBtn).toBeDisabled();

    const draftRegion = within(draftCard).getByRole('region', {
      name: /Confirm permanent forecast lock/i,
    });
    expect(within(draftRegion).getByRole('alert')).toHaveTextContent(
      /lock window closed|before the scheduled release/i,
    );
    expect(within(createSection).getByRole('alert')).toHaveTextContent(
      /lock window closed|before the scheduled release/i,
    );
    expect(hoisted.mockLockPreReleaseForecast).not.toHaveBeenCalled();
    expect(hoisted.mockCreateLockedForecast).not.toHaveBeenCalled();

    // Switch back to an open window (real timers in 2026) and verify server error mappings
    vi.useRealTimers();
    const realUser = userEvent.setup();
    cleanup();

    hoisted.mockFetchMyForecasts.mockResolvedValue({
      status: 'ready',
      data: [makeSampleDraftZero(), makeSampleLinkedDraft()],
      ownerUid: 'researcher-uid-1',
      fetchedAtIso: '2026-12-10T12:00:00.000Z',
    });

    render(<ForecastWorkspaceView onNavigate={vi.fn()} />);
    const freshLinkedCard = await screen.findByLabelText(
      'Draft forecast researcher-uid-1__usd-nfp__2027-01',
    );
    const freshUnlinkedCard = screen.getByLabelText(
      'Draft forecast researcher-uid-1__usd-cpi-headline__2027-01',
    );

    // lock_window_closed from server
    hoisted.mockLockPreReleaseForecast.mockResolvedValueOnce({
      ok: false,
      committed: false,
      reason: 'lock_window_closed',
      message: 'Server clock passed cutoff.',
      forecastId: 'researcher-uid-1__usd-nfp__2027-01',
    });
    await realUser.click(
      within(freshLinkedCard).getByRole('button', { name: /Lock Forecast/i }),
    );
    await realUser.click(
      within(freshLinkedCard).getByRole('button', {
        name: /Confirm Permanent Lock/i,
      }),
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /Lock Window Closed/i,
    );

    // immutable_release_link from server
    hoisted.mockLinkForecastToScheduledRelease.mockResolvedValueOnce({
      ok: false,
      committed: false,
      reason: 'immutable_release_link',
      message: 'Release link was already set on server.',
      forecastId: 'researcher-uid-1__usd-cpi-headline__2027-01',
    });
    await realUser.click(
      within(freshUnlinkedCard).getByRole('button', { name: /Link Release/i }),
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /Release Link Immutable/i,
    );

    // unverified readback on update
    hoisted.mockUpdateForecastDraft.mockResolvedValueOnce({
      ok: false,
      committed: 'unverified',
      reason: 'verification_failed',
      message: 'Server readback could not confirm draft edit.',
      forecastId: 'researcher-uid-1__usd-nfp__2027-01',
    });
    await realUser.click(
      within(freshLinkedCard).getByRole('button', { name: /Edit Draft/i }),
    );
    await realUser.click(
      within(freshLinkedCard).getByRole('button', { name: /Save Changes/i }),
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /Server Verification Unconfirmed/i,
    );
    await realUser.click(
      within(freshLinkedCard).getByRole('button', { name: /Cancel Edit/i }),
    );

    // already_locked rejection on delete
    hoisted.mockDeleteForecastDraft.mockResolvedValueOnce({
      ok: false,
      committed: false,
      reason: 'already_locked',
      message: 'Forecast is already locked on server.',
      forecastId: 'researcher-uid-1__usd-nfp__2027-01',
    });
    await realUser.click(
      within(freshLinkedCard).getByRole('button', { name: /Delete Draft/i }),
    );
    await realUser.click(
      within(freshLinkedCard).getByRole('button', { name: /Confirm Delete/i }),
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(/Already Locked/i);

    // unverified readback on link, lock, and delete
    hoisted.mockLinkForecastToScheduledRelease.mockResolvedValueOnce({
      ok: false,
      committed: 'unverified',
      reason: 'verification_failed',
      message: 'Server readback could not confirm release link.',
      forecastId: 'researcher-uid-1__usd-cpi-headline__2027-01',
    });
    await realUser.click(
      within(freshUnlinkedCard).getByRole('button', { name: /Link Release/i }),
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /Server Verification Unconfirmed/i,
    );

    hoisted.mockLockPreReleaseForecast.mockResolvedValueOnce({
      ok: false,
      committed: 'unverified',
      reason: 'verification_failed',
      message: 'Server readback could not confirm lock.',
      forecastId: 'researcher-uid-1__usd-nfp__2027-01',
    });
    await realUser.click(
      within(freshLinkedCard).getByRole('button', { name: /Lock Forecast/i }),
    );
    await realUser.click(
      within(freshLinkedCard).getByRole('button', {
        name: /Confirm Permanent Lock/i,
      }),
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /Server Verification Unconfirmed/i,
    );

    hoisted.mockDeleteForecastDraft.mockResolvedValueOnce({
      ok: false,
      committed: 'unverified',
      reason: 'verification_failed',
      message: 'Server readback could not confirm delete.',
      forecastId: 'researcher-uid-1__usd-nfp__2027-01',
    });
    await realUser.click(
      within(freshLinkedCard).getByRole('button', { name: /Delete Draft/i }),
    );
    await realUser.click(
      within(freshLinkedCard).getByRole('button', { name: /Confirm Delete/i }),
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /Server Verification Unconfirmed/i,
    );
  });

  it('17. enforces mobile accessibility touch targets, min-w-0 flex overflow, break-words, and focus-visible outlines', async () => {
    const user = userEvent.setup();

    hoisted.mockFetchMyForecasts.mockResolvedValue({
      status: 'ready',
      data: [makeSampleDraftZero(), makeSampleLinkedDraft(), makeSampleLockedForecast()],
      ownerUid: 'researcher-uid-1',
      fetchedAtIso: '2026-12-10T12:00:00.000Z',
    });

    render(<ForecastWorkspaceView onNavigate={vi.fn()} />);
    const unlinkedCard = await screen.findByLabelText(
      'Draft forecast researcher-uid-1__usd-cpi-headline__2027-01',
    );
    const linkedCard = screen.getByLabelText(
      'Draft forecast researcher-uid-1__usd-nfp__2027-01',
    );

    // Check 44px touch targets and focus-visible rings on main interactive controls
    expect(screen.getByLabelText(/Confidence & Rationale Note/i)).toHaveClass(
      'focus-visible:outline-2',
    );
    expect(screen.getByRole('button', { name: /^Refresh$/i })).toHaveClass(
      'min-h-[44px]',
      'focus-visible:outline-2',
    );

    // Check inline release selector overflow protection (min-w-0 on select & wrapper)
    const releaseSelect = within(unlinkedCard).getByLabelText(
      /Select scheduled release for researcher-uid-1__usd-cpi-headline__2027-01/i,
    );
    expect(releaseSelect).toHaveClass('min-h-[44px]', 'min-w-0', 'flex-1');
    expect(releaseSelect.parentElement).toHaveClass('min-w-0');

    // Check break-words on cards with long metadata
    expect(linkedCard).toHaveClass('min-w-0');
    expect(within(linkedCard).getByText(/Linked Release:/i)).toHaveClass(
      'break-words',
    );

    // Check inline edit controls have min-h-[44px] & focus-visible:outline-2
    await user.click(
      within(linkedCard).getByRole('button', { name: /Edit Draft/i }),
    );
    const saveChangesBtn = within(linkedCard).getByRole('button', {
      name: /Save Changes/i,
    });
    const cancelEditBtn = within(linkedCard).getByRole('button', {
      name: /Cancel Edit/i,
    });
    expect(saveChangesBtn).toHaveClass(
      'min-h-[44px]',
      'focus-visible:outline-2',
    );
    expect(cancelEditBtn).toHaveClass('min-h-[44px]', 'focus-visible:outline-2');
    expect(within(linkedCard).getByLabelText(/Forecast Value/i)).toHaveClass(
      'min-h-[44px]',
      'focus-visible:outline-2',
    );
    expect(within(linkedCard).getByLabelText(/Confidence Note/i)).toHaveClass(
      'focus-visible:outline-2',
    );
  });

  it('18. Stage E2: Researcher manages personal market snapshots, backfills null slots, and inspects read-only shared snapshots', async () => {
    const user = userEvent.setup();

    const personalSnap = {
      id: 'personal__researcher-uid-1__usd-ppi-core__2026-10__DXY',
      ownerUid: 'researcher-uid-1',
      releaseId: 'usd-ppi-core__2026-10',
      indicatorId: 'usd-ppi-core',
      pairSymbol: 'DXY',
      verificationStatus: 'personal_unverified' as const,
      sourceName: 'TradingView',
      sourceUrl: 'https://www.tradingview.com/symbols/TVC-DXY/',
      releaseTimestampUtc: makeTimestamp('2026-11-14T13:30:00Z'),
      collectedUtc: makeTimestamp('2026-11-14T13:50:00Z'),
      priceAtRelease: 105.0,
      priceAt15m: null,
      priceAt30m: null,
      priceAt1h: null,
      priceAt4h: null,
      createdAt: makeTimestamp('2026-11-14T13:50:00Z'),
      updatedAt: makeTimestamp('2026-11-14T13:50:00Z'),
    };

    const sharedRefSnap = {
      id: 'shared__usd-ppi-core__2026-10__EURUSD',
      ownerUid: null,
      releaseId: 'usd-ppi-core__2026-10',
      indicatorId: 'usd-ppi-core',
      pairSymbol: 'EURUSD',
      verificationStatus: 'admin_verified' as const,
      sourceName: 'ECB Reference',
      sourceUrl: 'https://www.ecb.europa.eu/',
      releaseTimestampUtc: makeTimestamp('2026-11-14T13:30:00Z'),
      collectedUtc: makeTimestamp('2026-11-14T13:50:00Z'),
      priceAtRelease: 1.07,
      priceAt15m: 1.072,
      priceAt30m: null,
      priceAt1h: null,
      priceAt4h: null,
      createdAt: makeTimestamp('2026-11-14T13:50:00Z'),
      updatedAt: makeTimestamp('2026-11-14T13:50:00Z'),
    };

    hoisted.mockFetchPersonalMarketSnapshots.mockResolvedValue({
      status: 'ready',
      data: [personalSnap],
      fetchedAtIso: '2026-12-10T12:00:00.000Z',
    });
    hoisted.mockFetchSharedMarketSnapshots.mockResolvedValue({
      status: 'ready',
      data: [sharedRefSnap],
      fetchedAtIso: '2026-12-10T12:00:00.000Z',
    });

    render(<ForecastWorkspaceView onNavigate={vi.fn()} />);
    await screen.findByLabelText(
      'Locked forecast researcher-uid-1__usd-ppi-core__2026-10',
    );

    await user.click(screen.getByRole('tab', { name: /Market Snapshots/i }));

    expect(
      screen.getByText(/Your Personal Market Snapshots \(Unverified\)/i),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Shared Reference Snapshots \(Admin Verified · Read-Only\)/i),
    ).toBeInTheDocument();
    expect(screen.getByText(/EURUSD · usd-ppi-core__2026-10/i)).toBeInTheDocument();

    // Create new personal snapshot
    await user.type(
      screen.getByLabelText(/Market Data Source Name/i),
      'Broker Feed',
    );
    await user.type(
      screen.getByLabelText(/Source HTTPS URL/i),
      'https://example.com/feed',
    );
    await user.type(screen.getByLabelText(/Release \(T0\)/i), '104.8');

    hoisted.mockCreatePersonalMarketSnapshot.mockResolvedValueOnce({
      ok: true,
      committed: true,
      verifiedByServerRead: true,
      collection: 'personal_market_snapshots',
      snapshotId: personalSnap.id,
      docPath: `personal_market_snapshots/${personalSnap.id}`,
      authorizedByUid: 'researcher-uid-1',
      document: personalSnap,
    });

    await user.click(
      screen.getByRole('button', { name: /Review Personal Snapshot/i }),
    );
    await user.click(
      screen.getByRole('button', { name: /Confirm & Save Snapshot/i }),
    );

    expect(hoisted.mockCreatePersonalMarketSnapshot).toHaveBeenCalledWith(
      expect.objectContaining({
        ownerUid: 'researcher-uid-1',
        sourceName: 'Broker Feed',
        priceAtRelease: 104.8,
        confirmWrite: true,
      }),
    );

    // Null-only backfill on personal snapshot
    const card = screen.getByRole('article', {
      name: `Snapshot ${personalSnap.id}`,
    });
    await user.click(
      within(card).getByRole('button', { name: /Backfill Null Slots/i }),
    );
    await user.type(
      within(card).getByLabelText(/\+15m Horizon \(Currently null\)/i),
      '104.5',
    );

    hoisted.mockBackfillPersonalMarketSnapshot.mockResolvedValueOnce({
      ok: true,
      committed: true,
      verifiedByServerRead: true,
      collection: 'personal_market_snapshots',
      snapshotId: personalSnap.id,
      docPath: `personal_market_snapshots/${personalSnap.id}`,
      authorizedByUid: 'researcher-uid-1',
      document: { ...personalSnap, priceAt15m: 104.5 },
    });

    await user.click(
      within(card).getByRole('button', { name: /Review Backfill/i }),
    );
    await user.click(
      within(card).getByRole('button', { name: /Confirm Backfill/i }),
    );

    expect(hoisted.mockBackfillPersonalMarketSnapshot).toHaveBeenCalledWith(
      expect.objectContaining({
        snapshotId: personalSnap.id,
        expectedOwnerUid: 'researcher-uid-1',
        priceAt15m: 104.5,
        confirmWrite: true,
      }),
    );
  });

  it('19. Stage E2: Researcher evaluates released locked forecast from card CTA, separates Personal vs Verified accuracy, and isolates Stage E state across UID switch', async () => {
    const user = userEvent.setup();

    hoisted.mockFetchPersonalAccuracySummaries.mockResolvedValue({
      status: 'ready',
      data: [
        {
          id: 'personal__researcher-uid-1__ALL_USD__usd_reaction__15m',
          ownerUid: 'researcher-uid-1',
          indicatorScope: 'ALL_USD',
          metricScope: 'usd_reaction',
          verificationTier: 'personal_unverified',
          totalEvaluated: 2,
          correctCount: 1,
          incorrectCount: 1,
          inconclusiveCount: 0,
          accuracyRate: 0.5,
          lastComputedUtc: makeTimestamp('2026-12-10T12:00:00Z'),
          updatedAt: makeTimestamp('2026-12-10T12:00:00Z'),
        },
      ],
      fetchedAtIso: '2026-12-10T12:00:00.000Z',
    });

    hoisted.mockFetchVerifiedAccuracySummaries.mockResolvedValue({
      status: 'ready',
      data: [
        {
          id: 'verified__shared__ALL_USD__economic_forecast',
          ownerUid: null,
          indicatorScope: 'ALL_USD',
          metricScope: 'economic_forecast',
          verificationTier: 'admin_verified',
          totalEvaluated: 3,
          correctCount: 0,
          incorrectCount: 0,
          inconclusiveCount: 3,
          accuracyRate: null,
          lastComputedUtc: makeTimestamp('2026-12-10T12:00:00Z'),
          updatedAt: makeTimestamp('2026-12-10T12:00:00Z'),
        },
      ],
      fetchedAtIso: '2026-12-10T12:00:00.000Z',
    });

    const { rerender } = render(<ForecastWorkspaceView onNavigate={vi.fn()} />);

    const lockedCard = await screen.findByLabelText(
      'Locked forecast researcher-uid-1__usd-ppi-core__2026-10',
    );
    await user.click(
      within(lockedCard).getByRole('button', { name: /Evaluate Forecast/i }),
    );

    // Navigated directly to Evaluations & Accuracy with personal vs verified separation
    expect(
      screen.getByText(/Personal Accuracy Summaries \(Personal — Unverified\)/i),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Admin Verified Accuracy Summaries \(Official Read-Only\)/i),
    ).toBeInTheDocument();
    expect(screen.getByText('50%')).toBeInTheDocument();
    expect(screen.getByText('null (N/A)')).toBeInTheDocument();

    // Persist personal evaluation
    hoisted.mockEvaluateAndPersistPersonalForecast.mockResolvedValueOnce({
      ok: true,
      committed: true,
      verifiedByServerRead: true,
      collection: 'personal_evaluations',
      evaluationId: 'researcher-uid-1__usd-ppi-core__2026-10__rev0__15m',
      docPath:
        'personal_evaluations/researcher-uid-1__usd-ppi-core__2026-10__rev0__15m',
      authorizedByUid: 'researcher-uid-1',
      revisionNumber: 0,
      overallStatus: 'mixed_inconclusive',
      economicScoringDowngradedToInconclusive: false,
      economicDowngradeReason: null,
      document: {
        id: 'researcher-uid-1__usd-ppi-core__2026-10__rev0__15m',
        ownerUid: 'researcher-uid-1',
        forecastId: 'researcher-uid-1__usd-ppi-core__2026-10',
        releaseId: 'usd-ppi-core__2026-10',
        snapshotSource: 'shared',
        snapshotId: null,
        indicatorId: 'usd-ppi-core',
        evaluationHorizon: '15m',
        economicOutcome: 'incorrect',
        usdReactionOutcome: 'inconclusive',
        economicErrorAmount: 0.1,
        usdHorizonChangePct: null,
        verificationTier: 'personal_unverified',
        evaluationSource: 'client_browser',
        evaluatedAt: makeTimestamp('2026-12-10T12:05:00Z'),
        createdAt: makeTimestamp('2026-12-10T12:05:00Z'),
        updatedAt: makeTimestamp('2026-12-10T12:05:00Z'),
      },
    });

    await user.click(
      screen.getByRole('button', { name: /Review Personal Evaluation/i }),
    );
    await user.click(
      screen.getByRole('button', { name: /Confirm & Persist Evaluation/i }),
    );

    expect(hoisted.mockEvaluateAndPersistPersonalForecast).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedOwnerUid: 'researcher-uid-1',
        forecastId: 'researcher-uid-1__usd-ppi-core__2026-10',
        releaseId: 'usd-ppi-core__2026-10',
        horizon: '15m',
        confirmWrite: true,
      }),
    );

    // Switch authenticated user UID while mounted -> clears Stage E tab & prior user's summaries
    hoisted.mockFetchMyForecasts.mockResolvedValue({
      status: 'empty',
      data: [],
      ownerUid: 'researcher-uid-2',
      fetchedAtIso: '2026-12-10T12:10:00.000Z',
    });
    hoisted.mockFetchPersonalAccuracySummaries.mockResolvedValue({
      status: 'empty',
      data: [],
      fetchedAtIso: '2026-12-10T12:10:00.000Z',
    });

    Object.assign(hoisted.authState, {
      user: {
        uid: 'researcher-uid-2',
        email: 'researcher2@example.com',
        displayName: 'Second Researcher',
      },
    });
    rerender(<ForecastWorkspaceView onNavigate={vi.fn()} />);

    expect(
      await screen.findByText(/No pre-release forecasts saved yet/i),
    ).toBeInTheDocument();
    expect(screen.queryByText('50%')).not.toBeInTheDocument();
  });

  it('20. Research Evidence: Verified researcher logs immutable evidence, refreshes cache/history, guards stale saves, and isolates across UID switch', async () => {
    const user = userEvent.setup();

    const savedEvidenceDoc = {
      id: 'ev__usd-nfp__researcher-uid-1__saved',
      ownerUid: 'researcher-uid-1',
      indicatorId: 'usd-nfp',
      releaseId: 'usd-nfp__2027-01',
      forecastId: 'researcher-uid-1__usd-cpi-headline__2027-01',
      title: 'ADP vs Survey Week Divergence Note',
      sourceName: 'Bureau of Labor Statistics',
      sourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
      sourcePublishedUtc: null,
      collectedUtc: makeTimestamp('2026-12-12T01:30:00Z'),
      excerpt: 'Household vs establishment survey spread remains elevated.',
      createdAt: makeTimestamp('2026-12-12T01:30:00Z'),
    };

    const { rerender } = render(<ForecastWorkspaceView onNavigate={vi.fn()} />);
    await screen.findByLabelText(
      'Locked forecast researcher-uid-1__usd-ppi-core__2026-10',
    );

    await user.click(screen.getByRole('tab', { name: /Research Evidence/i }));
    expect(
      screen.getByText(/No research evidence saved yet/i),
    ).toBeInTheDocument();

    await user.selectOptions(
      screen.getByLabelText(/Linked Release \(Optional\)/i),
      'usd-nfp__2027-01',
    );
    await user.selectOptions(
      screen.getByLabelText(/Linked Forecast \(Optional\)/i),
      'researcher-uid-1__usd-cpi-headline__2027-01',
    );
    await user.type(
      screen.getByLabelText(/Evidence Title/i),
      'ADP vs Survey Week Divergence Note',
    );
    await user.type(
      screen.getByLabelText(/Source Name/i),
      'Bureau of Labor Statistics',
    );
    await user.type(
      screen.getByLabelText(/Source HTTPS URL/i),
      'https://www.bls.gov/news.release/empsit.nr0.htm',
    );
    await user.type(
      screen.getByLabelText(/Research Excerpt/i),
      'Household vs establishment survey spread remains elevated.',
    );

    hoisted.mockCreateResearchEvidence.mockResolvedValueOnce({
      ok: true,
      committed: true,
      verifiedByServerRead: true,
      evidenceId: savedEvidenceDoc.id,
      docPath: `research_evidence/${savedEvidenceDoc.id}`,
      ownerUid: 'researcher-uid-1',
      document: savedEvidenceDoc,
    });
    hoisted.mockFetchResearchEvidenceReadOnly.mockResolvedValue({
      status: 'ready',
      data: [savedEvidenceDoc],
      source: 'firestore',
      fetchedAtIso: '2026-12-12T01:30:05.000Z',
    });

    await user.click(
      screen.getByRole('button', { name: /Review Research Evidence/i }),
    );
    await user.click(
      screen.getByRole('button', { name: /Confirm & Save Immutable Evidence/i }),
    );

    expect(hoisted.mockCreateResearchEvidence).toHaveBeenCalledWith(
      expect.objectContaining({
        ownerUid: 'researcher-uid-1',
        indicatorId: 'usd-nfp',
        releaseId: 'usd-nfp__2027-01',
        forecastId: 'researcher-uid-1__usd-cpi-headline__2027-01',
        sourcePublishedUtcMs: null,
      }),
    );

    expect(hoisted.mockFetchResearchEvidenceReadOnly).toHaveBeenLastCalledWith({
      forceRefresh: true,
    });
    expect(
      await screen.findByText('ADP vs Survey Week Divergence Note'),
    ).toBeInTheDocument();

    // Verify stale in-flight save does not pollute new user after UID switch
    const deferredSave = createDeferred<{
      ok: true;
      committed: true;
      verifiedByServerRead: true;
      evidenceId: string;
      docPath: string;
      ownerUid: string;
      document: typeof savedEvidenceDoc;
    }>();
    hoisted.mockCreateResearchEvidence.mockReturnValueOnce(deferredSave.promise);

    await user.type(screen.getByLabelText(/Evidence Title/i), 'In-Flight Note');
    await user.type(screen.getByLabelText(/Source Name/i), 'BLS');
    await user.type(
      screen.getByLabelText(/Source HTTPS URL/i),
      'https://www.bls.gov/cpi',
    );
    await user.type(
      screen.getByLabelText(/Research Excerpt/i),
      'Will be stale after account switch.',
    );
    await user.click(
      screen.getByRole('button', { name: /Review Research Evidence/i }),
    );
    await user.click(
      screen.getByRole('button', { name: /Confirm & Save Immutable Evidence/i }),
    );

    hoisted.mockFetchResearchEvidenceReadOnly.mockResolvedValue({
      status: 'empty',
      data: [],
      source: 'firestore',
      fetchedAtIso: '2026-12-12T01:35:00.000Z',
    });
    hoisted.mockFetchMyForecasts.mockResolvedValue({
      status: 'empty',
      data: [],
      ownerUid: 'researcher-uid-2',
      fetchedAtIso: '2026-12-12T01:35:00.000Z',
    });

    Object.assign(hoisted.authState, {
      user: {
        uid: 'researcher-uid-2',
        email: 'researcher2@example.com',
        displayName: 'Second Researcher',
      },
    });
    rerender(<ForecastWorkspaceView onNavigate={vi.fn()} />);

    await act(async () => {
      deferredSave.resolve({
        ok: true,
        committed: true,
        verifiedByServerRead: true,
        evidenceId: 'ev__stale',
        docPath: 'research_evidence/ev__stale',
        ownerUid: 'researcher-uid-1',
        document: savedEvidenceDoc,
      });
      await Promise.resolve();
    });

    await user.click(screen.getByRole('tab', { name: /Research Evidence/i }));
    expect(
      screen.queryByText('ADP vs Survey Week Divergence Note'),
    ).not.toBeInTheDocument();
    expect(
      screen.getByText(/No research evidence saved yet/i),
    ).toBeInTheDocument();
  });
});
