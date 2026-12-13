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

  it('1. exposes exact UsdPairQuoteConvention values (usd_strengthens_with_price / usd_weakens_with_price) and applies them in preview & submit', async () => {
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

    const { onPersistEvaluation } = renderPanel({
      sharedSnapshots: [eurSnap, dxySnap],
    });

    const conventionSelect = screen.getByLabelText(
      /Pair Quote Convention/i,
    ) as HTMLSelectElement;
    const optionValues = Array.from(conventionSelect.options).map(
      (opt) => opt.value,
    );
    expect(optionValues).toEqual([
      'auto',
      'usd_strengthens_with_price',
      'usd_weakens_with_price',
    ]);
    expect(optionValues).not.toContain('usd_base');
    expect(optionValues).not.toContain('usd_quote');

    // Attach EURUSD rising from 1.08 -> 1.09 while forecast is USD bullish.
    // Under auto (usd_weakens_with_price), price up => USD weakened => Incorrect.
    await user.selectOptions(
      screen.getByLabelText(/Market Snapshot Reference/i),
      'shared:usd-nfp__2026-09__EURUSD',
    );
    const previewRegion = screen.getByText(/Pure Deterministic Scoring Preview/i)
      .closest('div.rounded-lg') as HTMLElement;
    const usdReactionCol = within(previewRegion)
      .getByText(/USD Reaction \(/i)
      .closest('div') as HTMLElement;
    expect(within(usdReactionCol).getByText('Incorrect')).toBeInTheDocument();

    // Override to usd_strengthens_with_price => price up => USD strengthened => Correct.
    await user.selectOptions(conventionSelect, 'usd_strengthens_with_price');
    expect(within(usdReactionCol).getByText('Correct')).toBeInTheDocument();

    await user.click(
      screen.getByRole('button', { name: /Review Personal Evaluation/i }),
    );
    await user.click(
      screen.getByRole('button', { name: /Confirm & Persist Evaluation/i }),
    );

    expect(onPersistEvaluation).toHaveBeenCalledWith(
      expect.objectContaining({
        snapshotId: 'usd-nfp__2026-09__EURUSD',
        usdQuoteConvention: 'usd_strengthens_with_price',
        confirmWrite: true,
      }),
    );

    // Switch to DXY (rising 103 -> 104) and override to usd_weakens_with_price => Incorrect
    await user.selectOptions(
      screen.getByLabelText(/Market Snapshot Reference/i),
      'shared:usd-nfp__2026-09__DXY',
    );
    await user.selectOptions(conventionSelect, 'usd_weakens_with_price');
    expect(within(usdReactionCol).getByText('Incorrect')).toBeInTheDocument();

    await user.click(
      screen.getByRole('button', { name: /Review Personal Evaluation/i }),
    );
    await user.click(
      screen.getByRole('button', { name: /Confirm & Persist Evaluation/i }),
    );

    expect(onPersistEvaluation).toHaveBeenLastCalledWith(
      expect.objectContaining({
        snapshotId: 'usd-nfp__2026-09__DXY',
        usdQuoteConvention: 'usd_weakens_with_price',
        confirmWrite: true,
      }),
    );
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
    const previewRegion = screen.getByText(/Pure Deterministic Scoring Preview/i)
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
      /status "scheduled" \(actualValue: null\)/i,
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
});
