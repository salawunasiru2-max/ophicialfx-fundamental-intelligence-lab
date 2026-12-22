// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Timestamp } from 'firebase/firestore';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  EconomicReleaseDoc,
  MarketSnapshotDoc,
  PreReleaseForecastDoc,
} from '../../../types/macro';
import {
  StageEEvaluationPanel,
  type StageEEvaluationPanelProps,
} from '../StageEEvaluationPanel';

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

function makeLockedForecast(
  overrides: Partial<PreReleaseForecastDoc> = {},
): PreReleaseForecastDoc {
  return {
    id: 'researcher-1__usd-nfp__2026-09',
    ownerUid: 'researcher-1',
    indicatorId: 'usd-nfp',
    releaseId: 'usd-nfp__2026-09',
    referencePeriod: '2026-09',
    forecastValue: 210,
    forecastRangeLow: 200,
    forecastRangeHigh: 220,
    economicBias: 'inline',
    usdDirectionPrediction: 'bullish',
    usdPairScope: 'EURUSD / DXY',
    confidenceNote: 'Tight labor print expected.',
    lockState: 'locked',
    createdAt: makeTimestamp('2026-10-01T10:00:00Z'),
    updatedAt: makeTimestamp('2026-10-01T11:00:00Z'),
    lockedAt: makeTimestamp('2026-10-01T11:00:00Z'),
    ...overrides,
  };
}

function makeReleasedNfp(
  overrides: Partial<EconomicReleaseDoc> = {},
): EconomicReleaseDoc {
  return {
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
    ...overrides,
  };
}

function makeSnapshot(
  overrides: Partial<MarketSnapshotDoc> = {},
): MarketSnapshotDoc {
  return {
    id: 'usd-nfp__2026-09__EURUSD',
    ownerUid: null,
    releaseId: 'usd-nfp__2026-09',
    indicatorId: 'usd-nfp',
    pairSymbol: 'EURUSD',
    verificationStatus: 'admin_verified',
    sourceName: 'ECB Reference',
    sourceUrl: 'https://www.ecb.europa.eu/rates',
    releaseTimestampUtc: makeTimestamp('2026-10-02T12:30:00Z'),
    collectedUtc: makeTimestamp('2026-10-02T12:46:00Z'),
    priceAtRelease: 1.08,
    priceAt15m: 1.09,
    priceAt30m: 1.09,
    priceAt1h: 1.09,
    priceAt4h: 1.09,
    createdAt: makeTimestamp('2026-10-02T12:46:00Z'),
    updatedAt: makeTimestamp('2026-10-02T12:46:00Z'),
    ...overrides,
  };
}

function renderPanel(
  overrides: Partial<StageEEvaluationPanelProps> = {},
) {
  const onPersistEvaluation = vi.fn().mockResolvedValue({
    ok: true,
    committed: true,
    verifiedByServerRead: true,
    collection: 'personal_evaluations',
    evaluationId: 'researcher-1__usd-nfp__2026-09__rev0__15m',
    docPath:
      'personal_evaluations/researcher-1__usd-nfp__2026-09__rev0__15m',
    authorizedByUid: 'researcher-1',
    revisionNumber: 0,
    overallStatus: 'fully_scored',
    economicScoringDowngradedToInconclusive: false,
    economicDowngradeReason: null,
    document: {},
  });

  const props: StageEEvaluationPanelProps = {
    mode: 'researcher',
    currentUid: 'researcher-1',
    lockedForecasts: [makeLockedForecast()],
    releases: [makeReleasedNfp()],
    sharedSnapshots: [makeSnapshot()],
    personalSnapshots: [],
    evaluationsState: {
      status: 'empty',
      data: [],
      fetchedAtIso: '2026-10-02T13:00:00.000Z',
    },
    isSubmitting: false,
    onRefreshEvaluations: vi.fn(),
    onPersistEvaluation,
    ...overrides,
  };

  return {
    onPersistEvaluation,
    ...render(<StageEEvaluationPanel {...props} />),
  };
}

describe('StageEEvaluationPanel (Stage E3 Option 1 Regression Suite)', () => {
  afterEach(() => {
    vi.useRealTimers();
    cleanup();
    vi.restoreAllMocks();
  });

  it('1. locks canonical 0.05% USD neutral deadband and 14-pair registry convention with no user override in preview & submit', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date('2026-10-02T13:00:00.000Z'));

    const user = userEvent.setup({
      advanceTimers: (ms) => vi.advanceTimersByTime(ms),
    });

    const dxySnap = makeSnapshot({
      id: 'usd-nfp__2026-09__DXY',
      pairSymbol: 'DXY',
      priceAtRelease: 103.0,
      priceAt15m: 104.0,
    });
    const eurSnap = makeSnapshot({
      id: 'usd-nfp__2026-09__EURUSD',
      pairSymbol: 'EURUSD',
      priceAtRelease: 1.08,
      priceAt15m: 1.09,
    });
    const unknownSnap = makeSnapshot({
      id: 'usd-nfp__2026-09__USDBRL',
      pairSymbol: 'USDBRL',
      priceAtRelease: 5.0,
      priceAt15m: 5.2,
    });

    const { onPersistEvaluation } = renderPanel({
      sharedSnapshots: [eurSnap, dxySnap, unknownSnap],
    });

    const toleranceInput = screen.getByLabelText(
      /Point Tolerance/i,
    ) as HTMLInputElement;
    expect(toleranceInput).toBeDisabled();
    expect(toleranceInput).toHaveAttribute('readonly');
    expect(toleranceInput.value).toBe('0');

    const deadbandInput = screen.getByLabelText(
      /USD Deadband %/i,
    ) as HTMLInputElement;
    expect(deadbandInput).toBeDisabled();
    expect(deadbandInput).toHaveAttribute('readonly');
    expect(deadbandInput.value).toBe('0.05');

    const conventionSelect = screen.getByLabelText(
      /Pair Quote Convention/i,
    ) as HTMLSelectElement;
    expect(conventionSelect).toBeDisabled();

    // Attach EURUSD rising from 1.08 -> 1.09 while forecast is USD bullish.
    // Canonical convention (usd_weakens_with_price) => price up => USD weakened => Incorrect.
    await user.selectOptions(
      screen.getByLabelText(/Market Snapshot Reference/i),
      'shared:usd-nfp__2026-09__EURUSD',
    );
    expect(conventionSelect.value).toBe('usd_weakens_with_price');
    const previewRegion = screen.getByText(/Forecast Scoring Preview/i)
      .closest('div.rounded-lg') as HTMLElement;
    const usdReactionCol = within(previewRegion)
      .getByText(/USD Reaction \(/i)
      .closest('div') as HTMLElement;
    expect(within(usdReactionCol).getByText('Incorrect')).toBeInTheDocument();

    await user.click(
      screen.getByRole('button', { name: /Review Personal Evaluation/i }),
    );
    await user.click(
      screen.getByRole('button', { name: /Confirm & Persist Evaluation/i }),
    );

    expect(onPersistEvaluation).toHaveBeenCalledWith(
      expect.objectContaining({
        snapshotId: 'usd-nfp__2026-09__EURUSD',
        economicPointTolerance: 0,
        usdNeutralDeadbandPct: 0.05,
        confirmWrite: true,
      }),
    );
    expect(onPersistEvaluation.mock.calls[0][0]).not.toHaveProperty(
      'usdQuoteConvention',
    );

    // Switch to DXY (rising 103 -> 104) => canonical usd_strengthens_with_price => Correct.
    await user.selectOptions(
      screen.getByLabelText(/Market Snapshot Reference/i),
      'shared:usd-nfp__2026-09__DXY',
    );
    expect(conventionSelect.value).toBe('usd_strengthens_with_price');
    expect(within(usdReactionCol).getByText('Correct')).toBeInTheDocument();

    await user.click(
      screen.getByRole('button', { name: /Review Personal Evaluation/i }),
    );
    await user.click(
      screen.getByRole('button', { name: /Confirm & Persist Evaluation/i }),
    );

    expect(onPersistEvaluation).toHaveBeenLastCalledWith(
      expect.objectContaining({
        snapshotId: 'usd-nfp__2026-09__DXY',
        economicPointTolerance: 0,
        usdNeutralDeadbandPct: 0.05,
        confirmWrite: true,
      }),
    );
    expect(onPersistEvaluation.mock.calls[1][0]).not.toHaveProperty(
      'usdQuoteConvention',
    );

    // Switch to unknown pair USDBRL => canonical registry rejects directional scoring (Inconclusive).
    await user.selectOptions(
      screen.getByLabelText(/Market Snapshot Reference/i),
      'shared:usd-nfp__2026-09__USDBRL',
    );
    expect(conventionSelect.value).toBe('unknown');
    expect(within(usdReactionCol).getByText('Inconclusive')).toBeInTheDocument();
  });

  it('2. displays immutable warnings in preview and confirmation before persisting pending or snapshot-less evaluations', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    // Only 5 minutes after 12:30:00Z release => 15m horizon (12:45:00Z) is STILL PENDING.
    vi.setSystemTime(new Date('2026-10-02T12:35:00.000Z'));

    const user = userEvent.setup({
      advanceTimers: (ms) => vi.advanceTimersByTime(ms),
    });

    const { onPersistEvaluation } = renderPanel({
      mode: 'admin',
      currentUid: 'admin-1',
    });

    // Default snapshot is "none" AND horizon 15m is pending at 12:35Z.
    expect(
      screen.getByText(/Immutable pending warning:/i),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Immutable snapshot-less evaluation warning:/i),
    ).toBeInTheDocument();

    await user.click(
      screen.getByRole('button', { name: /Review Verified Outcome/i }),
    );

    const confirmAlert = screen
      .getAllByRole('alert')
      .find((el) =>
        /permanently locks a pending horizon outcome and a snapshot-less USD outcome/i.test(
          el.textContent ?? '',
        ),
      );
    expect(confirmAlert).toBeDefined();

    // Advance past 12:45Z so only snapshot-less warning remains when preview refreshes
    await user.click(
      screen.getByRole('button', { name: /Refresh As-Of Clock/i }),
    );
    await act(async () => {
      vi.advanceTimersByTime(15 * 60 * 1000);
    });
    await user.click(
      screen.getByRole('button', { name: /Refresh As-Of Clock/i }),
    );

    expect(
      screen.queryByText(/Immutable pending warning:/i),
    ).not.toBeInTheDocument();
    expect(
      screen.getByText(/Immutable snapshot-less evaluation warning:/i),
    ).toBeInTheDocument();

    await user.click(
      screen.getByRole('button', { name: /Review Verified Outcome/i }),
    );
    const snapshotlessAlert = screen
      .getAllByRole('alert')
      .find((el) =>
        /permanently locks a snapshot-less USD outcome/i.test(
          el.textContent ?? '',
        ),
      );
    expect(snapshotlessAlert).toBeDefined();

    await user.click(
      screen.getByRole('button', { name: /Confirm & Persist Evaluation/i }),
    );
    expect(onPersistEvaluation).toHaveBeenCalledWith(
      expect.objectContaining({
        snapshotId: null,
        confirmWrite: true,
      }),
    );
  });

  it('3. shows Preview As-Of timestamp, refreshes cleanly via Refresh As-Of Clock, and blocks silent outcome drift on commit', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    // 12:44:50Z is 10 seconds BEFORE 15m horizon elapses (12:45:00Z).
    vi.setSystemTime(new Date('2026-10-02T12:44:50.000Z'));

    const user = userEvent.setup({
      advanceTimers: (ms) => vi.advanceTimersByTime(ms),
    });

    const dxySnap = makeSnapshot({
      id: 'usd-nfp__2026-09__DXY',
      pairSymbol: 'DXY',
      priceAtRelease: 103.0,
      priceAt15m: 104.0,
    });

    const { onPersistEvaluation } = renderPanel({
      sharedSnapshots: [dxySnap],
    });

    await user.selectOptions(
      screen.getByLabelText(/Market Snapshot Reference/i),
      'shared:usd-nfp__2026-09__DXY',
    );

    expect(
      screen.getByText(/Preview As-Of: 2026-10-02T12:44:50\.000Z/i),
    ).toBeInTheDocument();

    // Refresh As-Of button has accessible >=44px touch target
    const refreshAsOfBtn = screen.getByRole('button', {
      name: /Refresh As-Of Clock/i,
    });
    expect(refreshAsOfBtn.className).toContain('min-h-[44px]');

    // Lock confirmation while preview shows USD Pending
    await user.click(
      screen.getByRole('button', { name: /Review Personal Evaluation/i }),
    );
    expect(
      screen.getByRole('button', { name: /Confirm & Persist Evaluation/i }),
    ).toBeInTheDocument();

    // Advance past 12:45:00Z WITHOUT refreshing preview first -> commit must detect outcome drift
    await act(async () => {
      vi.advanceTimersByTime(20_000);
    });

    await user.click(
      screen.getByRole('button', { name: /Confirm & Persist Evaluation/i }),
    );

    expect(onPersistEvaluation).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent(
      /Horizon timing changed since the preview/i,
    );
    // Preview clock updated and preview now shows Correct instead of Pending
    expect(
      screen.getByText(/Preview As-Of: 2026-10-02T12:45:1/i),
    ).toBeInTheDocument();
    const previewRegion = screen.getByText(/Forecast Scoring Preview/i)
      .closest('div.rounded-lg') as HTMLElement;
    expect(within(previewRegion).getAllByText('Correct')).toHaveLength(2);

    // Explicit Refresh As-Of Clock updates preview timestamp without persisting
    await act(async () => {
      vi.advanceTimersByTime(60_000);
    });
    await user.click(
      screen.getByRole('button', { name: /Refresh As-Of Clock/i }),
    );
    expect(
      screen.getByText(/Preview As-Of: 2026-10-02T12:46:/i),
    ).toBeInTheDocument();
    expect(onPersistEvaluation).not.toHaveBeenCalled();
  });

  it('4. prevents silent fallback to compatibleForecasts[0] when initialForecastId is incompatible and shows clear eligibility messages', async () => {
    const user = userEvent.setup();
    const compatibleForecast = makeLockedForecast({
      id: 'researcher-1__usd-nfp__2026-09',
    });
    const scheduledForecast = makeLockedForecast({
      id: 'researcher-1__usd-cpi-headline__2026-10',
      indicatorId: 'usd-cpi-headline',
      releaseId: 'usd-cpi-headline__2026-10',
      referencePeriod: '2026-10',
    });
    const noReleaseForecast = makeLockedForecast({
      id: 'researcher-1__usd-gdp__2026-Q3',
      indicatorId: 'usd-gdp-advance',
      releaseId: 'usd-gdp-advance__2026-Q3',
      referencePeriod: '2026-Q3',
    });
    const scheduledRelease: EconomicReleaseDoc = {
      ...makeReleasedNfp(),
      id: 'usd-cpi-headline__2026-10',
      indicatorId: 'usd-cpi-headline',
      indicatorCode: 'CPI-HEADLINE',
      referencePeriod: '2026-10',
      releaseStatus: 'scheduled',
      actualValue: null,
    };

    // Case A: draft / missing forecast ID
    const { rerender } = render(
      <StageEEvaluationPanel
        mode="researcher"
        currentUid="researcher-1"
        lockedForecasts={[compatibleForecast, scheduledForecast, noReleaseForecast]}
        releases={[makeReleasedNfp(), scheduledRelease]}
        sharedSnapshots={[]}
        evaluationsState={{
          status: 'empty',
          data: [],
          fetchedAtIso: '2026-10-02T13:00:00.000Z',
        }}
        initialForecastId="researcher-1__usd-retail-sales__2026-10"
        isSubmitting={false}
        onRefreshEvaluations={vi.fn()}
        onPersistEvaluation={vi.fn()}
      />,
    );

    const forecastSelect = screen.getByLabelText(
      /Compatible Locked Forecast/i,
    ) as HTMLSelectElement;
    expect(forecastSelect.value).toBe('');
    expect(screen.getByRole('alert')).toHaveTextContent(/not locked/i);
    expect(
      screen.getByRole('button', { name: /Review Personal Evaluation/i }),
    ).toBeDisabled();

    // Case B: locked forecast whose release is scheduled with null actualValue
    rerender(
      <StageEEvaluationPanel
        mode="researcher"
        currentUid="researcher-1"
        lockedForecasts={[compatibleForecast, scheduledForecast, noReleaseForecast]}
        releases={[makeReleasedNfp(), scheduledRelease]}
        sharedSnapshots={[]}
        evaluationsState={{
          status: 'empty',
          data: [],
          fetchedAtIso: '2026-10-02T13:00:00.000Z',
        }}
        initialForecastId="researcher-1__usd-cpi-headline__2026-10"
        isSubmitting={false}
        onRefreshEvaluations={vi.fn()}
        onPersistEvaluation={vi.fn()}
      />,
    );

    expect(forecastSelect.value).toBe('');
    expect(screen.getByRole('alert')).toHaveTextContent(
      /status "scheduled" \(no published actual yet\)/i,
    );

    // Case C: locked forecast without a matching official release
    rerender(
      <StageEEvaluationPanel
        mode="researcher"
        currentUid="researcher-1"
        lockedForecasts={[compatibleForecast, scheduledForecast, noReleaseForecast]}
        releases={[makeReleasedNfp(), scheduledRelease]}
        sharedSnapshots={[]}
        evaluationsState={{
          status: 'empty',
          data: [],
          fetchedAtIso: '2026-10-02T13:00:00.000Z',
        }}
        initialForecastId="researcher-1__usd-gdp__2026-Q3"
        isSubmitting={false}
        onRefreshEvaluations={vi.fn()}
        onPersistEvaluation={vi.fn()}
      />,
    );

    expect(forecastSelect.value).toBe('');
    expect(screen.getByRole('alert')).toHaveTextContent(
      /no matching official economic release was found yet/i,
    );

    // User can still explicitly pick a compatible forecast afterward
    await user.selectOptions(forecastSelect, compatibleForecast.id);
    expect(forecastSelect.value).toBe(compatibleForecast.id);
    expect(
      screen.getByRole('button', { name: /Review Personal Evaluation/i }),
    ).not.toBeDisabled();
  });

  it('5. displays high-severity mismatch warning with both UTC timestamps, requires explicit acknowledgment before evaluation, and preserves timestamps & scoring', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date('2026-10-02T14:00:00.000Z'));

    const user = userEvent.setup({
      advanceTimers: (ms) => vi.advanceTimersByTime(ms),
    });

    const release = makeReleasedNfp({
      scheduledReleaseUtc: makeTimestamp('2026-10-02T12:30:00.000Z'),
      sourcePublishedUtc: makeTimestamp('2026-10-02T12:34:00.000Z'),
    });
    const mismatchedSnap = makeSnapshot({
      id: 'usd-nfp__2026-09__DXY',
      pairSymbol: 'DXY',
      releaseTimestampUtc: makeTimestamp('2026-10-02T12:30:00.000Z'),
      priceAtRelease: 103.0,
      priceAt15m: 104.0,
    });

    const { onPersistEvaluation } = renderPanel({
      mode: 'admin',
      currentUid: 'admin-1',
      releases: [release],
      sharedSnapshots: [mismatchedSnap],
    });

    await user.selectOptions(
      screen.getByLabelText(/Market Snapshot Reference/i),
      'shared:usd-nfp__2026-09__DXY',
    );

    const mismatchWarning = screen.getByRole('region', {
      name: /Evaluation timestamp mismatch warning/i,
    });
    expect(mismatchWarning).toHaveTextContent(
      /Snapshot releaseTimestampUtc: 2026-10-02T12:30:00\.000Z/i,
    );
    expect(mismatchWarning).toHaveTextContent(
      /Official sourcePublishedUtc: 2026-10-02T12:34:00\.000Z/i,
    );
    expect(mismatchWarning).toHaveTextContent(
      /anchored to a different publication time from the verified release publication time/i,
    );
    expect(mismatchWarning).toHaveTextContent(
      /15m, 30m, 1h, and 4h USD market reaction measurements/i,
    );

    // Scoring preview still uses immutable snapshot & release values without altering either timestamp
    const previewRegion = screen.getByText(/Forecast Scoring Preview/i)
      .closest('div.rounded-lg') as HTMLElement;
    expect(within(previewRegion).getAllByText('Correct')).toHaveLength(2);

    const reviewBtn = screen.getByRole('button', {
      name: /Review Verified Outcome/i,
    });
    expect(reviewBtn).toBeDisabled();
    expect(onPersistEvaluation).not.toHaveBeenCalled();

    const ackCheckbox = screen.getByRole('checkbox', {
      name: /I acknowledge that snapshot releaseTimestampUtc \(2026-10-02T12:30:00\.000Z\) differs from verified sourcePublishedUtc \(2026-10-02T12:34:00\.000Z\)/i,
    });
    expect(ackCheckbox).not.toBeChecked();

    await user.click(ackCheckbox);
    expect(ackCheckbox).toBeChecked();
    expect(reviewBtn).toBeEnabled();

    await user.click(reviewBtn);

    // Both warning panel and confirmation summary remain visible during confirmation
    expect(
      screen.getByRole('region', {
        name: /Evaluation timestamp mismatch warning/i,
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        /Timestamp mismatch acknowledged: Snapshot 2026-10-02T12:30:00\.000Z vs\. Official 2026-10-02T12:34:00\.000Z\./i,
      ),
    ).toBeInTheDocument();

    // Unchecking during confirmation cancels confirmation and re-blocks persistence
    await user.click(ackCheckbox);
    expect(
      screen.queryByRole('button', { name: /Confirm & Persist Evaluation/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /Review Verified Outcome/i }),
    ).toBeDisabled();

    // Re-acknowledge, review, and persist
    await user.click(ackCheckbox);
    await user.click(
      screen.getByRole('button', { name: /Review Verified Outcome/i }),
    );
    await user.click(
      screen.getByRole('button', { name: /Confirm & Persist Evaluation/i }),
    );

    expect(onPersistEvaluation).toHaveBeenCalledTimes(1);
    expect(onPersistEvaluation).toHaveBeenCalledWith(
      expect.objectContaining({
        forecastId: 'researcher-1__usd-nfp__2026-09',
        releaseId: 'usd-nfp__2026-09',
        snapshotId: 'usd-nfp__2026-09__DXY',
        confirmWrite: true,
      }),
    );
  });

  it('6. omits mismatch warning when snapshot and sourcePublishedUtc match or when either timestamp is unavailable', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date('2026-10-02T14:00:00.000Z'));

    const user = userEvent.setup({
      advanceTimers: (ms) => vi.advanceTimersByTime(ms),
    });

    const releaseWithPublished = makeReleasedNfp({
      id: 'usd-nfp__2026-09',
      sourcePublishedUtc: makeTimestamp('2026-10-02T12:30:00.000Z'),
    });
    const matchingSnap = makeSnapshot({
      id: 'usd-nfp__2026-09__DXY',
      releaseId: 'usd-nfp__2026-09',
      pairSymbol: 'DXY',
      releaseTimestampUtc: makeTimestamp('2026-10-02T12:30:00.000Z'),
    });

    const forecastUnpublished = makeLockedForecast({
      id: 'researcher-1__usd-cpi-headline__2026-10',
      indicatorId: 'usd-cpi-headline',
      releaseId: 'usd-cpi-headline__2026-10',
      referencePeriod: '2026-10',
    });
    const releaseNullPublished = makeReleasedNfp({
      id: 'usd-cpi-headline__2026-10',
      indicatorId: 'usd-cpi-headline',
      indicatorCode: 'CPI-HEADLINE',
      referencePeriod: '2026-10',
      scheduledReleaseUtc: makeTimestamp('2026-11-12T13:30:00.000Z'),
      sourcePublishedUtc: null,
    });
    const snapForNullPublished = makeSnapshot({
      id: 'usd-cpi-headline__2026-10__DXY',
      releaseId: 'usd-cpi-headline__2026-10',
      indicatorId: 'usd-cpi-headline',
      pairSymbol: 'DXY',
      releaseTimestampUtc: makeTimestamp('2026-11-12T13:35:00.000Z'),
    });

    renderPanel({
      lockedForecasts: [makeLockedForecast(), forecastUnpublished],
      releases: [releaseWithPublished, releaseNullPublished],
      sharedSnapshots: [matchingSnap, snapForNullPublished],
    });

    // No snapshot attached -> no mismatch warning
    expect(
      screen.queryByRole('region', {
        name: /Evaluation timestamp mismatch warning/i,
      }),
    ).not.toBeInTheDocument();

    // Matching snapshot attached -> no mismatch warning and no checkbox blocking
    await user.selectOptions(
      screen.getByLabelText(/Market Snapshot Reference/i),
      'shared:usd-nfp__2026-09__DXY',
    );
    expect(
      screen.queryByRole('region', {
        name: /Evaluation timestamp mismatch warning/i,
      }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /Review Personal Evaluation/i }),
    ).toBeEnabled();

    // Release with null sourcePublishedUtc + attached snapshot -> no mismatch warning and no snapshot-less missing-pub warning
    await user.selectOptions(
      screen.getByLabelText(/Compatible Locked Forecast/i),
      forecastUnpublished.id,
    );
    await user.selectOptions(
      screen.getByLabelText(/Market Snapshot Reference/i),
      'shared:usd-cpi-headline__2026-10__DXY',
    );
    expect(
      screen.queryByRole('region', {
        name: /Evaluation timestamp mismatch warning/i,
      }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('region', {
        name: /Evaluation missing publication timestamp warning/i,
      }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /Review Personal Evaluation/i }),
    ).toBeEnabled();
  });

  it('7. shows missing-publication fallback warning when evaluating without snapshot and sourcePublishedUtc is null, and omits it when sourcePublishedUtc exists', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    // 10m after scheduledReleaseUtc -> 15m snapshot-less horizon is pending
    vi.setSystemTime(new Date('2026-10-02T12:40:00.000Z'));

    const user = userEvent.setup({
      advanceTimers: (ms) => vi.advanceTimersByTime(ms),
    });

    const forecastUnverified = makeLockedForecast({
      id: 'researcher-1__usd-cpi-headline__2026-10',
      indicatorId: 'usd-cpi-headline',
      releaseId: 'usd-cpi-headline__2026-10',
      referencePeriod: '2026-10',
    });
    const releaseNullPub = makeReleasedNfp({
      id: 'usd-cpi-headline__2026-10',
      indicatorId: 'usd-cpi-headline',
      indicatorCode: 'CPI-HEADLINE',
      referencePeriod: '2026-10',
      scheduledReleaseUtc: makeTimestamp('2026-10-02T12:30:00.000Z'),
      sourcePublishedUtc: null,
    });
    const releaseVerifiedPub = makeReleasedNfp({
      id: 'usd-nfp__2026-09',
      scheduledReleaseUtc: makeTimestamp('2026-10-02T12:30:00.000Z'),
      sourcePublishedUtc: makeTimestamp('2026-10-02T12:30:00.000Z'),
    });

    const { onPersistEvaluation } = renderPanel({
      lockedForecasts: [forecastUnverified, makeLockedForecast()],
      releases: [releaseNullPub, releaseVerifiedPub],
      sharedSnapshots: [],
    });

    // Without snapshot and sourcePublishedUtc === null -> missing-publication warning visible before review
    const missingPubWarning = screen.getByRole('region', {
      name: /Evaluation missing publication timestamp warning/i,
    });
    expect(missingPubWarning).toHaveTextContent(
      /Fallback scheduledReleaseUtc: 2026-10-02T12:30:00\.000Z/i,
    );
    expect(missingPubWarning).toHaveTextContent(/fall back to scheduledReleaseUtc/i);
    expect(missingPubWarning).toHaveTextContent(
      /actual official publication time has not been verified/i,
    );
    expect(missingPubWarning).toHaveTextContent(
      /horizon elapsedness \(pending vs\. inconclusive\) may be inaccurate/i,
    );

    // Existing pending behavior remains unchanged (Economic Correct, USD Pending at +10m)
    const previewRegion = screen.getByText(/Forecast Scoring Preview/i)
      .closest('div.rounded-lg') as HTMLElement;
    expect(within(previewRegion).getByText('Pending')).toBeInTheDocument();

    await user.click(
      screen.getByRole('button', { name: /Review Personal Evaluation/i }),
    );
    expect(
      screen.getByText(
        /Timing fallback notice: Using scheduledReleaseUtc 2026-10-02T12:30:00\.000Z/i,
      ),
    ).toBeInTheDocument();

    await user.click(
      screen.getByRole('button', { name: /Confirm & Persist Evaluation/i }),
    );
    expect(onPersistEvaluation).toHaveBeenCalledTimes(1);

    // Switch to forecast whose release has verified sourcePublishedUtc -> missing-publication warning disappears
    await user.selectOptions(
      screen.getByLabelText(/Compatible Locked Forecast/i),
      'researcher-1__usd-nfp__2026-09',
    );
    expect(
      screen.queryByRole('region', {
        name: /Evaluation missing publication timestamp warning/i,
      }),
    ).not.toBeInTheDocument();
  });

  it('8. resets high-severity timestamp mismatch acknowledgment when snapshot, release, or warning timestamps change', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date('2026-10-02T14:00:00.000Z'));

    const user = userEvent.setup({
      advanceTimers: (ms) => vi.advanceTimersByTime(ms),
    });

    const forecastA = makeLockedForecast({
      id: 'researcher-1__usd-nfp__2026-09',
      indicatorId: 'usd-nfp',
      releaseId: 'usd-nfp__2026-09',
      referencePeriod: '2026-09',
    });
    const forecastB = makeLockedForecast({
      id: 'researcher-1__usd-cpi-headline__2026-10',
      indicatorId: 'usd-cpi-headline',
      releaseId: 'usd-cpi-headline__2026-10',
      referencePeriod: '2026-10',
    });

    const releaseA = makeReleasedNfp({
      id: 'usd-nfp__2026-09',
      sourcePublishedUtc: makeTimestamp('2026-10-02T12:34:00.000Z'),
    });
    const releaseB = makeReleasedNfp({
      id: 'usd-cpi-headline__2026-10',
      indicatorId: 'usd-cpi-headline',
      indicatorCode: 'CPI-HEADLINE',
      referencePeriod: '2026-10',
      scheduledReleaseUtc: makeTimestamp('2026-11-12T13:30:00.000Z'),
      sourcePublishedUtc: makeTimestamp('2026-11-12T13:33:00.000Z'),
    });

    const snapADxy = makeSnapshot({
      id: 'usd-nfp__2026-09__DXY',
      releaseId: 'usd-nfp__2026-09',
      pairSymbol: 'DXY',
      releaseTimestampUtc: makeTimestamp('2026-10-02T12:30:00.000Z'),
    });
    const snapAEur = makeSnapshot({
      id: 'usd-nfp__2026-09__EURUSD',
      releaseId: 'usd-nfp__2026-09',
      pairSymbol: 'EURUSD',
      releaseTimestampUtc: makeTimestamp('2026-10-02T12:31:00.000Z'),
    });
    const snapBDxy = makeSnapshot({
      id: 'usd-cpi-headline__2026-10__DXY',
      releaseId: 'usd-cpi-headline__2026-10',
      indicatorId: 'usd-cpi-headline',
      pairSymbol: 'DXY',
      releaseTimestampUtc: makeTimestamp('2026-11-12T13:30:00.000Z'),
    });

    const { rerender } = renderPanel({
      lockedForecasts: [forecastA, forecastB],
      releases: [releaseA, releaseB],
      sharedSnapshots: [snapADxy, snapAEur, snapBDxy],
    });

    // 1) Select mismatched snapshot A (DXY) and acknowledge
    await user.selectOptions(
      screen.getByLabelText(/Market Snapshot Reference/i),
      'shared:usd-nfp__2026-09__DXY',
    );
    await user.click(
      screen.getByRole('checkbox', {
        name: /I acknowledge that snapshot releaseTimestampUtc/i,
      }),
    );
    expect(
      screen.getByRole('button', { name: /Review Personal Evaluation/i }),
    ).toBeEnabled();

    // 2) Switch to another mismatched snapshot (EURUSD) -> acknowledgment resets
    await user.selectOptions(
      screen.getByLabelText(/Market Snapshot Reference/i),
      'shared:usd-nfp__2026-09__EURUSD',
    );
    const ackAfterSnapSwitch = screen.getByRole('checkbox', {
      name: /I acknowledge that snapshot releaseTimestampUtc/i,
    });
    expect(ackAfterSnapSwitch).not.toBeChecked();
    expect(
      screen.getByRole('button', { name: /Review Personal Evaluation/i }),
    ).toBeDisabled();

    // Acknowledge EURUSD, then switch to 'none' and back to EURUSD -> still reset
    await user.click(ackAfterSnapSwitch);
    expect(ackAfterSnapSwitch).toBeChecked();
    await user.selectOptions(
      screen.getByLabelText(/Market Snapshot Reference/i),
      'none',
    );
    await user.selectOptions(
      screen.getByLabelText(/Market Snapshot Reference/i),
      'shared:usd-nfp__2026-09__EURUSD',
    );
    expect(
      screen.getByRole('checkbox', {
        name: /I acknowledge that snapshot releaseTimestampUtc/i,
      }),
    ).not.toBeChecked();

    // 3) Re-acknowledge and switch release/forecast -> resets acknowledgment
    await user.click(
      screen.getByRole('checkbox', {
        name: /I acknowledge that snapshot releaseTimestampUtc/i,
      }),
    );
    await user.selectOptions(
      screen.getByLabelText(/Compatible Locked Forecast/i),
      forecastB.id,
    );
    await user.selectOptions(
      screen.getByLabelText(/Market Snapshot Reference/i),
      'shared:usd-cpi-headline__2026-10__DXY',
    );
    expect(
      screen.getByRole('checkbox', {
        name: /I acknowledge that snapshot releaseTimestampUtc/i,
      }),
    ).not.toBeChecked();

    // 4) Re-acknowledge, then update release sourcePublishedUtc in place (warning condition changes) -> resets acknowledgment
    await user.click(
      screen.getByRole('checkbox', {
        name: /I acknowledge that snapshot releaseTimestampUtc/i,
      }),
    );
    expect(
      screen.getByRole('checkbox', {
        name: /I acknowledge that snapshot releaseTimestampUtc/i,
      }),
    ).toBeChecked();

    const updatedReleaseB = makeReleasedNfp({
      ...releaseB,
      sourcePublishedUtc: makeTimestamp('2026-11-12T13:38:00.000Z'),
    });
    rerender(
      <StageEEvaluationPanel
        mode="researcher"
        currentUid="researcher-1"
        lockedForecasts={[forecastA, forecastB]}
        releases={[releaseA, updatedReleaseB]}
        sharedSnapshots={[snapADxy, snapAEur, snapBDxy]}
        personalSnapshots={[]}
        evaluationsState={{
          status: 'empty',
          data: [],
          fetchedAtIso: '2026-10-02T14:00:00.000Z',
        }}
        isSubmitting={false}
        onRefreshEvaluations={vi.fn()}
        onPersistEvaluation={vi.fn()}
      />,
    );

    expect(
      screen.getByRole('checkbox', {
        name: /I acknowledge that snapshot releaseTimestampUtc/i,
      }),
    ).not.toBeChecked();
    expect(
      screen.getByRole('button', { name: /Review Personal Evaluation/i }),
    ).toBeDisabled();
  });

  it('9. renders accessible malformed-evaluation warning banner when excludedMalformedCount > 0 and omits it when zero (F-15)', () => {
    const { rerender } = render(
      <StageEEvaluationPanel
        mode="researcher"
        currentUid="researcher-1"
        lockedForecasts={[makeLockedForecast()]}
        releases={[makeReleasedNfp()]}
        sharedSnapshots={[]}
        personalSnapshots={[]}
        evaluationsState={{
          status: 'ready',
          data: [],
          fetchedAtIso: '2026-10-02T14:00:00.000Z',
          excludedMalformedCount: 2,
          excludedMalformedIds: ['bad-id-1', 'bad-id-2'],
        }}
        isSubmitting={false}
        onRefreshEvaluations={vi.fn()}
        onPersistEvaluation={vi.fn()}
      />,
    );

    const readyAlert = screen.getByRole('alert');
    expect(readyAlert).toHaveTextContent(
      /2 malformed or mismatched-ID evaluation record\(s\) excluded from this view/i,
    );
    expect(readyAlert).toHaveTextContent(/Excluded IDs: bad-id-1, bad-id-2/i);

    rerender(
      <StageEEvaluationPanel
        mode="researcher"
        currentUid="researcher-1"
        lockedForecasts={[makeLockedForecast()]}
        releases={[makeReleasedNfp()]}
        sharedSnapshots={[]}
        personalSnapshots={[]}
        evaluationsState={{
          status: 'empty',
          data: [],
          fetchedAtIso: '2026-10-02T14:00:00.000Z',
          excludedMalformedCount: 1,
          excludedMalformedIds: ['only-bad-doc'],
        }}
        isSubmitting={false}
        onRefreshEvaluations={vi.fn()}
        onPersistEvaluation={vi.fn()}
      />,
    );
    const emptyAlert = screen.getByRole('alert');
    expect(emptyAlert).toHaveTextContent(
      /1 malformed or mismatched-ID evaluation record\(s\) excluded from this view/i,
    );
    expect(emptyAlert).toHaveTextContent(/Excluded IDs: only-bad-doc/i);

    rerender(
      <StageEEvaluationPanel
        mode="researcher"
        currentUid="researcher-1"
        lockedForecasts={[makeLockedForecast()]}
        releases={[makeReleasedNfp()]}
        sharedSnapshots={[]}
        personalSnapshots={[]}
        evaluationsState={{
          status: 'empty',
          data: [],
          fetchedAtIso: '2026-10-02T14:00:00.000Z',
          excludedMalformedCount: 0,
          excludedMalformedIds: [],
        }}
        isSubmitting={false}
        onRefreshEvaluations={vi.fn()}
        onPersistEvaluation={vi.fn()}
      />,
    );
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
