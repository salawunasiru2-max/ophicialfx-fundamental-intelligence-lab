// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BacktestResultsPanel } from '../backtest/BacktestResultsPanel';
import { BacktestConfusionMatrixSection } from '../backtest/BacktestConfusionMatrixSection';
import { BacktestEvaluationRecordsSection } from '../backtest/BacktestEvaluationRecordsSection';
import { BacktestExportPanel } from '../backtest/BacktestExportPanel';
import { BacktestDiagnosticsPanel } from '../backtest/BacktestDiagnosticsPanel';
import { BacktestRunConfigPanel } from '../backtest/BacktestRunConfigPanel';
import { HistoricalBacktestView } from '../HistoricalBacktestView';
import { LazyLoadErrorBoundary } from '../../common/LazyLoadErrorBoundary';
import { Header } from '../../layout/Header';
import { Sidebar } from '../../layout/Sidebar';
import App from '../../../App';
import {
  DEFAULT_BACKTEST_HORIZONS,
  type BacktestWorkbenchRunSettings,
  type ParsedEvaluationClockState,
} from '../../../hooks/useBacktestWorkbench';
import type {
  BacktestEvaluatedRecord,
  BacktestRunResult,
  UsdDirectionMetrics,
} from '../../../types/backtest';
import {
  DEFAULT_BACKTEST_IMPORT_LIMITS,
  type BacktestImportResult,
} from '../../../types/backtestImport';

vi.mock('../../../contexts/AuthContext', () => ({
  useAuth: () => ({
    user: null,
    isConfigured: false,
    isAuthReady: true,
    isAuthenticated: false,
    isEmailVerified: false,
    isAdmin: false,
    adminStatus: 'unauthenticated',
    isSigningIn: false,
    signIn: vi.fn(),
    signOut: vi.fn(),
  }),
  AuthProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

afterEach(() => {
  cleanup();
});

function makeUsdMetrics(
  hitRate: number | null,
  correctCount: number,
  incorrectCount: number,
  macroF1: number | null,
  balancedAccuracy: number | null,
  isInsufficient = true,
): UsdDirectionMetrics {
  const resolvedCount = correctCount + incorrectCount;
  return {
    totalEvaluated: resolvedCount,
    resolvedCount,
    correctCount,
    incorrectCount,
    inconclusiveCount: 0,
    pendingCount: 0,
    hitRate,
    hitRateWilson95:
      hitRate !== null && resolvedCount > 0
        ? {
            lower: Math.max(0, hitRate - 0.15),
            upper: Math.min(1, hitRate + 0.15),
            confidenceLevel: 0.95,
            zScore: 1.96,
            sampleSize: resolvedCount,
            successes: correctCount,
          }
        : null,
    confusionMatrix: {
      labels: ['bullish', 'bearish', 'neutral'],
      orientation: 'actual_row_predicted_col',
      byActualAndPredicted: {
        bullish: { bullish: correctCount, bearish: 1, neutral: 0 },
        bearish: { bullish: 0, bearish: Math.max(0, incorrectCount - 1), neutral: 0 },
        neutral: { bullish: 0, bearish: 0, neutral: 0 },
      },
      totalCount: resolvedCount,
    },
    perClass: {
      bullish: {
        direction: 'bullish',
        truePositives: correctCount,
        falsePositives: 0,
        falseNegatives: 1,
        support: correctCount + 1,
        precision: resolvedCount > 0 ? 1 : null,
        recall: resolvedCount > 0 ? 0.8 : null,
        f1: resolvedCount > 0 ? 0.889 : null,
      },
      bearish: {
        direction: 'bearish',
        truePositives: 0,
        falsePositives: 1,
        falseNegatives: 0,
        support: 0,
        precision: 0,
        recall: null,
        f1: 0,
      },
      neutral: {
        direction: 'neutral',
        truePositives: 0,
        falsePositives: 0,
        falseNegatives: 0,
        support: 0,
        precision: null,
        recall: null,
        f1: null,
      },
    },
    macroF1,
    balancedAccuracy,
    sampleSizeWarning: isInsufficient
      ? {
          scope: 'usd_reaction',
          sampleSize: resolvedCount,
          minimumRequired: 30,
          isInsufficient: true,
          message: `Insufficient sample size (${resolvedCount} < 30).`,
        }
      : null,
  };
}

function makeEvaluatedRecord(idx: number): BacktestEvaluatedRecord {
  const horizon = DEFAULT_BACKTEST_HORIZONS[idx % DEFAULT_BACKTEST_HORIZONS.length];
  return {
    evaluationId: `eval_${idx}`,
    runType: 'historical_backtest',
    verificationTag: 'unverified_historical_backtest',
    forecastId: `fc_${idx}`,
    ownerId: idx % 2 === 0 ? 'owner-a' : 'owner-b',
    releaseId: `rel_${idx}`,
    indicatorId: idx % 3 === 0 ? 'usd-cpi' : 'usd-nfp',
    referencePeriod: `2025-0${(idx % 9) + 1}`,
    revisionNumber: 0,
    vintageStatus: 'first_release',
    horizon,
    pairSymbol: 'DXY',
    snapshotId: `snap_${idx}`,
    anchorSource: 'source_published',
    anchorTimestampUtcMs: Date.UTC(2025, 4, 2, 12, 30, 5),
    economicOutcome: idx % 2 === 0 ? 'correct' : 'incorrect',
    economicReason: 'point_tolerance',
    economicErrorAmount: idx % 2 === 0 ? 5 : -12,
    absoluteErrorAmount: idx % 2 === 0 ? 5 : 12,
    rangeBoundaryDistance: null,
    usdReactionOutcome: idx % 3 === 0 ? 'correct' : 'incorrect',
    usdReactionReason: 'direction_match',
    usdHorizonChangePct: idx % 2 === 0 ? 0.25 : -0.18,
    usdEffectiveChangePct: idx % 2 === 0 ? 0.25 : -0.18,
    predictedUsdDirection: 'bullish',
    observedUsdDirection: idx % 2 === 0 ? 'bullish' : 'bearish',
    forecastValue: 170,
    actualValue: idx % 2 === 0 ? 175 : 158,
    previousPeriodValue: 165,
    consensusValue: 168,
    appliedPointTolerance: 5,
    appliedNeutralDeadbandPct: 0.05,
    appliedQuoteConvention: 'usd_strengthens_with_price',
  };
}

function makeRunResult(recordCount = 28): BacktestRunResult {
  const evaluatedRecords = Array.from({ length: recordCount }, (_, i) =>
    makeEvaluatedRecord(i),
  );
  const makeBaseline = (hitRate: number, predictedClass: 'neutral' | 'bullish') => ({
    alwaysNeutralUsd: {
      baselineId: 'always_neutral' as const,
      available: true,
      unavailableReason: null,
      predictedClass: 'neutral' as const,
      tieBroken: false,
      sampleSize: recordCount,
      correctCount: 0,
      incorrectCount: recordCount,
      hitRate: 0.1,
      hitRateWilson95: null,
      macroF1: 0.05,
      balancedAccuracy: 0.333,
      sampleSizeWarning: null,
    },
    majorityClassUsd: {
      baselineId: 'majority_class' as const,
      available: true,
      unavailableReason: null,
      predictedClass,
      tieBroken: true,
      sampleSize: recordCount,
      correctCount: Math.round(recordCount * hitRate),
      incorrectCount: recordCount - Math.round(recordCount * hitRate),
      hitRate,
      hitRateWilson95: null,
      macroF1: hitRate * 0.8,
      balancedAccuracy: 0.5,
      sampleSizeWarning: null,
    },
    randomWalkEconomic: {
      baselineId: 'random_walk_previous_period' as const,
      available: true,
      unavailableReason: null,
      sampleSize: recordCount,
      exactHitCount: 1,
      exactHitRate: 0.25,
      exactHitRateWilson95: null,
      mae: 9.5,
      rmse: 11.2,
      medianAbsoluteError: 8.0,
      meanBias: -2.0,
      sampleSizeWarning: null,
    },
  });

  return {
    runType: 'historical_backtest',
    verificationTag: 'unverified_historical_backtest',
    datasetId: 'ds_step42_test',
    revisionPolicy: 'initial_release_only',
    evaluationAsOfUtcMs: Date.UTC(2025, 4, 15, 18, 0, 0),
    minSampleSize: 30,
    appliedPointTolerance: 0.01,
    appliedNeutralDeadbandPct: 0.05,
    horizonsEvaluated: ['15m', '30m', '1h', '4h'],
    ok: true,
    rejectedRecords: [],
    evaluatedRecords,
    economicMetrics: {
      totalEvaluated: 10,
      resolvedCount: 10,
      correctCount: 6,
      incorrectCount: 4,
      inconclusiveCount: 0,
      pendingCount: 0,
      hitRate: 0.6,
      hitRateWilson95: {
        lower: 0.313,
        upper: 0.832,
        confidenceLevel: 0.95,
        zScore: 1.96,
        sampleSize: 10,
        successes: 6,
      },
      errorSampleCount: 10,
      mae: 7.25,
      rmse: 9.8,
      medianAbsoluteError: 6.5,
      meanBias: 1.25,
      sampleSizeWarning: {
        scope: 'economic_forecast',
        sampleSize: 10,
        minimumRequired: 30,
        isInsufficient: true,
        message: 'Economic sample size (10) is below minimum threshold (30).',
      },
    },
    usdMetricsByHorizon: {
      '15m': makeUsdMetrics(0.75, 6, 2, 0.612, 0.65),
      '30m': makeUsdMetrics(0.5, 4, 4, 0.444, 0.5),
      '1h': makeUsdMetrics(0.625, 5, 3, 0.52, 0.58),
      '4h': makeUsdMetrics(0.25, 2, 6, 0.2, 0.3),
    },
    baselinesByHorizon: {
      '15m': makeBaseline(0.6, 'bullish'),
      '30m': makeBaseline(0.55, 'bullish'),
      '1h': makeBaseline(0.5, 'bullish'),
      '4h': makeBaseline(0.45, 'bullish'),
    },
    randomWalkEconomicBaseline: {
      baselineId: 'random_walk_previous_period',
      available: true,
      unavailableReason: null,
      sampleSize: 10,
      exactHitCount: 2,
      exactHitRate: 0.2,
      exactHitRateWilson95: {
        lower: 0.057,
        upper: 0.51,
        confidenceLevel: 0.95,
        zScore: 1.96,
        sampleSize: 10,
        successes: 2,
      },
      mae: 10.4,
      rmse: 13.1,
      medianAbsoluteError: 9.0,
      meanBias: -1.5,
      sampleSizeWarning: null,
    },
    indicatorSummaries: [
      {
        indicatorId: 'usd-nfp',
        economicMetrics: {
          totalEvaluated: 6,
          resolvedCount: 6,
          correctCount: 4,
          incorrectCount: 2,
          inconclusiveCount: 0,
          pendingCount: 0,
          hitRate: 0.667,
          hitRateWilson95: null,
          errorSampleCount: 6,
          mae: 6.1,
          rmse: 8.2,
          medianAbsoluteError: 5.5,
          meanBias: 0.5,
          sampleSizeWarning: null,
        },
        usdMetricsByHorizon: {
          '15m': makeUsdMetrics(0.8, 4, 1, 0.72, 0.75),
          '30m': makeUsdMetrics(0.6, 3, 2, 0.55, 0.6),
          '1h': makeUsdMetrics(0.6, 3, 2, 0.55, 0.6),
          '4h': makeUsdMetrics(0.4, 2, 3, 0.35, 0.4),
        },
        sampleSizeWarnings: [
          {
            scope: 'usd-nfp',
            sampleSize: 6,
            minimumRequired: 30,
            isInsufficient: true,
            message: 'Insufficient sample size for usd-nfp.',
          },
        ],
      },
    ],
    scoringEngineBuckets: [],
    scoringEngineDiagnostics: {
      revisionPolicy: 'initial_release_only',
      totalInputCount: 10,
      economic: {
        inputCount: 10,
        selectedCount: 10,
        skippedMalformedCount: 0,
        skippedByRevisionPolicyCount: 0,
        supersededByNewerRevisionCount: 0,
        skippedMalformedIds: [],
      },
      usdReaction: {
        inputCount: 10,
        selectedCount: 10,
        skippedMalformedCount: 0,
        skippedByRevisionPolicyCount: 0,
        supersededByNewerRevisionCount: 0,
        skippedMalformedIds: [],
      },
    },
    missingDataCounts: {
      missingActualValues: 1,
      missingForecastValues: 0,
      missingPreviousPeriodValues: 2,
      missingConsensusValues: 3,
      missingMarketSnapshots: 0,
      missingReleasePrices: 0,
      missingHorizonPricesByHorizon: { '15m': 0, '30m': 0, '1h': 0, '4h': 0 },
      pendingEconomicReleases: 0,
      pendingMarketHorizonsByHorizon: { '15m': 0, '30m': 0, '1h': 0, '4h': 0 },
      scheduledAnchorFallbackCount: 0,
      unknownVintageCount: 0,
      totalRejectedRecords: 0,
    },
    sampleSizeWarnings: [],
    limitations: ['Historical results are unverified and local-only.'],
  };
}

function makeStubImportResult(errorCount = 0): BacktestImportResult {
  const entries = Array.from({ length: errorCount }, (_, idx) => ({
    code: 'INVALID_PRICE' as const,
    entityType: 'market_snapshot' as const,
    entityId: `snap_${idx}`,
    rowOrPath: `marketSnapshots[${idx}]`,
    field: 'priceAt15m',
    message: `Bad price #${idx}`,
  }));
  return {
    runType: 'historical_backtest',
    verificationTag: 'unverified_historical_backtest',
    mode: errorCount > 0 ? 'quarantine' : 'strict',
    ok: errorCount === 0,
    dataset: {
      datasetId: 'ds_step42_test',
      releases: [],
      forecasts: [],
      marketSnapshots: [],
    },
    report: {
      runType: 'historical_backtest',
      verificationTag: 'unverified_historical_backtest',
      mode: errorCount > 0 ? 'quarantine' : 'strict',
      evaluationAsOfUtcMs: Date.UTC(2025, 4, 15, 18, 0, 0),
      provenance: {
        datasetId: 'ds_step42_test',
        format: 'json',
        schemaVersion: '1.0',
        datasetSourceName: 'BLS',
        datasetSourceUrl: 'https://www.bls.gov/ces/',
        datasetNotes: null,
        inheritanceMode: 'record_only',
        recordsUsingInheritedProvenance: 0,
        contentFingerprint: 'fnv1a:1234',
        inputByteLength: 512,
      },
      counts: {
        releases: {
          totalInput: 1,
          accepted: 1,
          rejected: 0,
          exactDuplicates: 0,
          conflictingDuplicates: 0,
          incomplete: 0,
          filteredOutByOwner: 0,
          firstReleaseCount: 1,
          revisedCount: 0,
          unknownVintageCount: 0,
          orphanRevisionCount: 0,
          missingActualCount: 0,
          missingPreviousPeriodCount: 0,
          missingConsensusCount: 0,
          missingSourcePublishedCount: 0,
          scheduledCount: 0,
        },
        forecasts: {
          totalInput: 1,
          accepted: 1,
          rejected: 0,
          exactDuplicates: 0,
          conflictingDuplicates: 0,
          incomplete: 0,
          filteredOutByOwner: 0,
          missingPointAndRangeCount: 0,
          pointForecastCount: 1,
          rangeForecastCount: 0,
        },
        marketSnapshots: {
          totalInput: 1,
          accepted: 1,
          rejected: 0,
          exactDuplicates: 0,
          conflictingDuplicates: 0,
          incomplete: 0,
          filteredOutByOwner: 0,
          missingReleasePriceCount: 0,
          missingHorizonPriceCount: 0,
          missingCollectedAtCount: 0,
        },
        totals: {
          totalInput: 3,
          accepted: 3,
          rejected: 0,
          exactDuplicates: 0,
          conflictingDuplicates: 0,
          incomplete: 0,
          filteredOutByOwner: 0,
        },
      },
      multiOwner: {
        distinctOwnersInInput: ['owner-a'],
        distinctOwnersAccepted: ['owner-a'],
        isMultiOwnerInput: false,
        isMultiOwnerAccepted: false,
        aggregationNote: '',
        ownerFilter: {
          applied: false,
          requestedOwners: [],
          matchedOwners: ['owner-a'],
          excludedOwners: [],
          filteredOutForecastCount: 0,
          filteredOutUnreferencedReleaseCount: 0,
          filteredOutUnreferencedSnapshotCount: 0,
        },
      },
      instruments: {
        usdIndexCount: 1,
        fxDirectCount: 0,
        fxInverseCount: 0,
        distinctSymbols: ['DXY'],
        bySymbol: [
          {
            symbol: 'DXY',
            instrumentKind: 'usd_index',
            quoteConvention: 'usd_strengthens_with_price',
          },
        ],
      },
      appliedLimits: { ...DEFAULT_BACKTEST_IMPORT_LIMITS },
      duplicates: {
        totalCount: 0,
        truncated: false,
        maxRetained: 500,
        entries: [],
      },
      errors: {
        totalCount: errorCount,
        truncated: false,
        maxRetained: 500,
        entries,
      },
      warnings: {
        totalCount: 0,
        truncated: false,
        maxRetained: 500,
        entries: [],
      },
    },
  };
}

describe('BacktestResultsPanel', () => {
  it('renders economic metrics, baselines, confusion matrix, horizon switching, indicator summaries, and pagination', async () => {
    const user = userEvent.setup();
    const runResult = makeRunResult(28);

    render(
      <BacktestResultsPanel
        runResult={runResult}
        multiOwnerWarning="Multiple owners aggregated."
      />,
    );

    expect(
      screen.getByRole('heading', { name: 'Historical Backtest Summary' }),
    ).toBeInTheDocument();
    expect(screen.getByText(/Unverified historical backtest\./)).toBeInTheDocument();
    expect(screen.getByText('Multiple owners aggregated.')).toBeInTheDocument();

    // Economic metrics & random-walk baseline
    expect(screen.getByText('60.0%')).toBeInTheDocument();
    expect(screen.getByText(/7\.250 \/ 9\.800/)).toBeInTheDocument();
    expect(screen.getByText(/6\.500 \/ \+1\.250/)).toBeInTheDocument();
    expect(
      screen.getByText('Economic sample size (10) is below minimum threshold (30).'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('Baseline: Random-walk previous period'),
    ).toBeInTheDocument();

    // Default 15m horizon USD metrics & confusion matrix
    expect(screen.getByText('Hit rate (15m)')).toBeInTheDocument();
    expect(screen.getByText('75.0%')).toBeInTheDocument();
    expect(screen.getByText(/Rows = Actual · Columns = Predicted/)).toBeInTheDocument();
    expect(screen.getByText('Always-neutral baseline')).toBeInTheDocument();
    expect(screen.getByText('Majority-class baseline')).toBeInTheDocument();

    // Horizon switching updates USD reaction metrics
    await user.click(screen.getByRole('tab', { name: '30m' }));
    const hitRate30Label = screen.getByText('Hit rate (30m)');
    expect(hitRate30Label).toBeInTheDocument();
    expect(
      within(hitRate30Label.parentElement as HTMLElement).getByText('50.0%'),
    ).toBeInTheDocument();

    // Detailed evaluation records pagination (28 rows -> 2 pages of 25 & 3)
    expect(screen.getByText('Page 1 of 2')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByText('Page 2 of 2')).toBeInTheDocument();
    expect(
      screen.getByText('Showing 3 of 28 matching records (28 total)'),
    ).toBeInTheDocument();

    // Search filter resets back to matching rows
    await user.type(screen.getByLabelText('Filter records'), 'usd-cpi');
    expect(screen.queryByText('Page 2 of 2')).not.toBeInTheDocument();
  });

  it('hides results panel inside HistoricalBacktestView before a run completes', () => {
    render(<HistoricalBacktestView />);
    expect(
      screen.queryByRole('heading', { name: 'Historical Backtest Summary' }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Full Backtest Report JSON' }),
    ).toBeDisabled();
  });

  it('handles empty evaluated records and unavailable baselines cleanly', () => {
    const emptyRun = makeRunResult(0);
    emptyRun.indicatorSummaries = [];
    emptyRun.randomWalkEconomicBaseline = {
      ...emptyRun.randomWalkEconomicBaseline,
      available: false,
      unavailableReason: 'No previous period values supplied.',
    };
    emptyRun.usdMetricsByHorizon['15m'] = makeUsdMetrics(
      null,
      0,
      0,
      null,
      null,
      true,
    );

    render(<BacktestResultsPanel runResult={emptyRun} />);
    expect(
      screen.getByText('No previous period values supplied.'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('No indicator summaries generated for this run.'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('No evaluated records match the current filter.'),
    ).toBeInTheDocument();
  });
});

describe('BacktestExportPanel', () => {
  it('distinguishes unclocked import diagnostics export from completed backtest exports', async () => {
    const user = userEvent.setup();
    const onExportJson = vi.fn().mockReturnValue(true);
    const onExportDiagnostics = vi.fn().mockReturnValue(false);

    render(
      <BacktestExportPanel
        importResult={makeStubImportResult()}
        runResult={null}
        awaitingEvaluationClock={true}
        onExportJson={onExportJson}
        onExportEvaluatedRecordsCsv={vi.fn()}
        onExportImportDiagnosticsCsv={onExportDiagnostics}
        onExportIndicatorSummariesCsv={vi.fn()}
      />,
    );

    expect(
      screen.getByText(/Unclocked structural inspection only/i),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Full Backtest Report JSON' }),
    ).toBeDisabled();
    expect(
      screen.getByRole('button', { name: 'Evaluated Records CSV' }),
    ).toBeDisabled();
    expect(
      screen.getByRole('button', { name: 'Indicator Summaries CSV' }),
    ).toBeDisabled();

    const unclockedJsonBtn = screen.getByRole('button', {
      name: 'Import Diagnostics JSON (Unclocked)',
    });
    expect(unclockedJsonBtn).toBeEnabled();
    await user.click(unclockedJsonBtn);
    expect(onExportJson).toHaveBeenCalledWith({ includeImportDataset: true });
    expect(screen.getByRole('status')).toHaveTextContent(
      /local_unverified_export/,
    );

    // Failed export surfaces explicit error alert
    await user.click(
      screen.getByRole('button', { name: 'Import Diagnostics CSV' }),
    );
    expect(screen.getByRole('alert')).toHaveTextContent(/Export failed/);
  });

  it('enables all completed-run export buttons when runResult is present', async () => {
    const user = userEvent.setup();
    const onExportJson = vi.fn().mockReturnValue(true);
    const onExportEvaluated = vi.fn().mockReturnValue(true);
    const onExportIndicators = vi.fn().mockReturnValue(true);

    render(
      <BacktestExportPanel
        importResult={makeStubImportResult()}
        runResult={makeRunResult(2)}
        awaitingEvaluationClock={false}
        onExportJson={onExportJson}
        onExportEvaluatedRecordsCsv={onExportEvaluated}
        onExportImportDiagnosticsCsv={vi.fn().mockReturnValue(true)}
        onExportIndicatorSummariesCsv={onExportIndicators}
      />,
    );

    await user.click(
      screen.getByLabelText('Include normalized dataset payload in JSON exports'),
    );
    await user.click(
      screen.getByRole('button', { name: 'Full Backtest Report JSON' }),
    );
    expect(onExportJson).toHaveBeenCalledWith({ includeImportDataset: false });

    await user.click(
      screen.getByRole('button', { name: 'Evaluated Records CSV' }),
    );
    expect(onExportEvaluated).toHaveBeenCalledTimes(1);

    await user.click(
      screen.getByRole('button', { name: 'Indicator Summaries CSV' }),
    );
    expect(onExportIndicators).toHaveBeenCalledTimes(1);
  });
});

describe('Step 4.1.1 UX cleanup regressions', () => {
  const validClock: ParsedEvaluationClockState = {
    raw: '2025-05-15T18:00:00Z',
    isEmpty: false,
    ok: true,
    utcMs: Date.UTC(2025, 4, 15, 18, 0, 0),
    utcIso: '2025-05-15T18:00:00.000Z',
    errorMessage: null,
  };

  it('disables quarantine acknowledgement when requiresReimport is true and resets pagination on new importResult', async () => {
    const user = userEvent.setup();
    const firstImport = makeStubImportResult(28);
    const secondImport = makeStubImportResult(3);

    const { rerender } = render(
      <BacktestDiagnosticsPanel
        status="imported"
        evaluationClock={validClock}
        awaitingEvaluationClock={false}
        requiresReimport={true}
        preClockInspection={null}
        importResult={firstImport}
        ownerFilter={null}
        requiresQuarantineAcknowledgement={true}
        quarantineAcknowledged={false}
        onApplyOwnerFilter={vi.fn()}
        onSetQuarantineAcknowledged={vi.fn()}
      />,
    );

    const ackCheckbox = screen.getByRole('checkbox', {
      name: /I acknowledge that this quarantine import contains/i,
    });
    expect(ackCheckbox).toBeDisabled();
    expect(
      screen.getByText(/Re-validate the imported dataset before acknowledging/),
    ).toBeInTheDocument();

    // Advance to page 2 of errors
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByText('Page 2 of 2')).toBeInTheDocument();

    // Deliver a new importResult -> pagination resets cleanly
    rerender(
      <BacktestDiagnosticsPanel
        status="imported"
        evaluationClock={validClock}
        awaitingEvaluationClock={false}
        requiresReimport={false}
        preClockInspection={null}
        importResult={secondImport}
        ownerFilter={null}
        requiresQuarantineAcknowledgement={true}
        quarantineAcknowledged={false}
        onApplyOwnerFilter={vi.fn()}
        onSetQuarantineAcknowledged={vi.fn()}
      />,
    );

    expect(screen.queryByText('Page 2 of 2')).not.toBeInTheDocument();
  });

  it('allows clearing and retyping minSampleSize and wires clock aria-invalid/aria-describedby', async () => {
    const user = userEvent.setup();
    const onUpdateRunSettings = vi.fn();
    const runSettings: BacktestWorkbenchRunSettings = {
      revisionPolicy: 'initial_release_only',
      horizons: [...DEFAULT_BACKTEST_HORIZONS],
      minSampleSize: 30,
      requireProvenance: true,
      allowScheduledAnchorFallback: false,
      includeAllUsdRollup: true,
    };

    render(
      <BacktestRunConfigPanel
        status="idle"
        evaluationAsOfInput="bad-clock"
        evaluationClock={{
          raw: 'bad-clock',
          isEmpty: false,
          ok: false,
          utcMs: null,
          utcIso: null,
          errorMessage: 'Invalid UTC clock.',
        }}
        runSettings={runSettings}
        importResult={null}
        awaitingEvaluationClock={false}
        requiresReimport={false}
        requiresQuarantineAcknowledgement={false}
        quarantineAcknowledged={false}
        canRunBacktest={false}
        hasCompletedRun={false}
        onSetEvaluationAsOfInput={vi.fn()}
        onUpdateRunSettings={onUpdateRunSettings}
        onRunBacktest={vi.fn()}
      />,
    );

    const clockInput = screen.getByLabelText(
      'Explicit evaluation timestamp (UTC)',
    );
    expect(clockInput).toHaveAttribute('aria-invalid', 'true');
    expect(clockInput).toHaveAttribute(
      'aria-describedby',
      'backtest-evaluation-clock-status',
    );

    const minInput = screen.getByLabelText('Minimum sample size threshold');
    await user.clear(minInput);
    expect(
      screen.getByText('Enter a whole number of at least 1.'),
    ).toBeInTheDocument();
    await user.type(minInput, '12');
    expect(onUpdateRunSettings).toHaveBeenCalledWith({ minSampleSize: 12 });
  });
});

describe('Public navigation & isolation', () => {
  it('exposes Historical Backtest publicly in Sidebar without login while keeping admin link hidden', async () => {
    const user = userEvent.setup();
    const onSelectSection = vi.fn();

    render(
      <Sidebar
        activeSection="overview"
        onSelectSection={onSelectSection}
        mobileOpen={false}
        onCloseMobile={vi.fn()}
      />,
    );

    const nav = screen.getByRole('navigation', {
      name: 'Primary workspace navigation',
    });
    const backtestBtn = within(nav).getByRole('button', {
      name: 'Historical Backtest',
    });
    expect(backtestBtn).toBeInTheDocument();
    expect(
      within(nav).queryByRole('button', { name: 'Release Management' }),
    ).not.toBeInTheDocument();

    await user.click(backtestBtn);
    expect(onSelectSection).toHaveBeenCalledWith('historical-backtest');
  });

  it('displays Historical Backtest Workbench title in Header', () => {
    render(
      <Header
        activeSection="historical-backtest"
        onOpenMobileMenu={vi.fn()}
        theme="dark"
        onToggleTheme={vi.fn()}
      />,
    );
    expect(
      screen.getByRole('heading', { name: 'Historical Backtest Workbench' }),
    ).toBeInTheDocument();
  });

  it.each([
    'src/components/common/LazyLoadErrorBoundary.tsx',
    'src/components/views/backtest/backtestFormatters.ts',
    'src/components/views/backtest/BacktestConfusionMatrixSection.tsx',
    'src/components/views/backtest/BacktestEvaluationRecordsSection.tsx',
    'src/components/views/backtest/BacktestResultsPanel.tsx',
    'src/components/views/backtest/BacktestExportPanel.tsx',
    'src/components/views/HistoricalBacktestView.tsx',
  ])('keeps %s strictly isolated from Firebase, network, storage, and ambient clocks', (relPath) => {
    const content = readFileSync(resolve(process.cwd(), relPath), 'utf8');
    const forbidden: readonly RegExp[] = [
      /from\s+['"]firebase/,
      /\b(getFirestore|collection|setDoc|addDoc|updateDoc|deleteDoc|getDoc|getDocs|onSnapshot)\s*\(/,
      /\bforecastScoringEngine\b/,
      /\bforecastEvaluationService\b/,
      /\bfetch\s*\(/,
      /\bXMLHttpRequest\b/,
      /\bWebSocket\b/,
      /\bsendBeacon\b/,
      /\bDate\.now\s*\(/,
      /\bMath\.random\s*\(/,
      /\blocalStorage\b/,
      /\bsessionStorage\b/,
    ];
    for (const pattern of forbidden) {
      expect(content, `${relPath} matched ${pattern}`).not.toMatch(pattern);
    }
  });
});

describe('Step 4.3 targeted UI polish & regressions', () => {
  it('clears lastExportNotice on Clear & Reset and surfaces hook errorMessage on export failure', async () => {
    const user = userEvent.setup();
    const onExportJson = vi.fn().mockReturnValue(true);
    const onExportDiagnostics = vi.fn().mockReturnValue(false);

    const { rerender } = render(
      <BacktestExportPanel
        importResult={makeStubImportResult()}
        runResult={null}
        awaitingEvaluationClock={false}
        errorMessage={null}
        onExportJson={onExportJson}
        onExportEvaluatedRecordsCsv={vi.fn()}
        onExportImportDiagnosticsCsv={onExportDiagnostics}
        onExportIndicatorSummariesCsv={vi.fn()}
      />,
    );

    await user.click(
      screen.getByRole('button', { name: 'Import Diagnostics JSON' }),
    );
    expect(screen.getByRole('status')).toHaveTextContent(
      /Local download triggered: Import Diagnostics JSON/,
    );

    // Failed export surfaces specific hook errorMessage after re-render
    await user.click(
      screen.getByRole('button', { name: 'Import Diagnostics CSV' }),
    );
    rerender(
      <BacktestExportPanel
        importResult={makeStubImportResult()}
        runResult={null}
        awaitingEvaluationClock={false}
        errorMessage="Browser Blob URL APIs are unavailable for local export."
        onExportJson={onExportJson}
        onExportEvaluatedRecordsCsv={vi.fn()}
        onExportImportDiagnosticsCsv={onExportDiagnostics}
        onExportIndicatorSummariesCsv={vi.fn()}
      />,
    );
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Browser Blob URL APIs are unavailable for local export.',
    );

    // Clear & Reset empties importResult and runResult -> clears export notice
    rerender(
      <BacktestExportPanel
        importResult={null}
        runResult={null}
        awaitingEvaluationClock={false}
        errorMessage={null}
        onExportJson={onExportJson}
        onExportEvaluatedRecordsCsv={vi.fn()}
        onExportImportDiagnosticsCsv={onExportDiagnostics}
        onExportIndicatorSummariesCsv={vi.fn()}
      />,
    );
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('verifies confusion matrix cell orientation (non-transposed), per-class P/R/F1, and zero-count empty state', () => {
    const { rerender } = render(
      <BacktestConfusionMatrixSection
        confusionMatrix={{
          labels: ['bullish', 'bearish', 'neutral'],
          orientation: 'actual_row_predicted_col',
          byActualAndPredicted: {
            bullish: { bullish: 5, bearish: 2, neutral: 1 },
            bearish: { bullish: 0, bearish: 3, neutral: 0 },
            neutral: { bullish: 1, bearish: 0, neutral: 0 },
          },
          totalCount: 12,
        }}
        perClass={{
          bullish: {
            direction: 'bullish',
            truePositives: 5,
            falsePositives: 1,
            falseNegatives: 3,
            support: 8,
            precision: 0.833,
            recall: 0.625,
            f1: 0.714,
          },
          bearish: {
            direction: 'bearish',
            truePositives: 3,
            falsePositives: 2,
            falseNegatives: 0,
            support: 3,
            precision: 0.6,
            recall: 1,
            f1: 0.75,
          },
          neutral: {
            direction: 'neutral',
            truePositives: 0,
            falsePositives: 1,
            falseNegatives: 1,
            support: 1,
            precision: 0,
            recall: 0,
            f1: 0,
          },
        }}
        baselines={{
          alwaysNeutralUsd: {
            baselineId: 'always_neutral',
            available: false,
            unavailableReason: 'Not enough rows.',
            predictedClass: null,
            tieBroken: false,
            sampleSize: 0,
            correctCount: null,
            incorrectCount: null,
            hitRate: null,
            hitRateWilson95: null,
            macroF1: null,
            balancedAccuracy: null,
            sampleSizeWarning: null,
          },
          majorityClassUsd: {
            baselineId: 'majority_class',
            available: false,
            unavailableReason: 'Not enough rows.',
            predictedClass: null,
            tieBroken: false,
            sampleSize: 0,
            correctCount: null,
            incorrectCount: null,
            hitRate: null,
            hitRateWilson95: null,
            macroF1: null,
            balancedAccuracy: null,
            sampleSizeWarning: null,
          },
          randomWalkEconomic: {
            baselineId: 'random_walk_previous_period',
            available: false,
            unavailableReason: 'Not enough rows.',
            sampleSize: 0,
            exactHitCount: null,
            exactHitRate: null,
            exactHitRateWilson95: null,
            mae: null,
            rmse: null,
            medianAbsoluteError: null,
            meanBias: null,
            sampleSizeWarning: null,
          },
        }}
      />,
    );

    const tables = screen.getAllByRole('table');
    const matrixRows = within(tables[0]).getAllByRole('row');
    // Row 1 = Actual 'bullish' => predicted [bullish=5, bearish=2, neutral=1]
    const bullishCells = within(matrixRows[1]).getAllByRole('cell');
    expect(bullishCells.map((c) => c.textContent)).toEqual(['5', '2', '1']);
    // Row 2 = Actual 'bearish' => predicted [bullish=0, bearish=3, neutral=0]
    const bearishCells = within(matrixRows[2]).getAllByRole('cell');
    expect(bearishCells.map((c) => c.textContent)).toEqual(['0', '3', '0']);

    // Per-class table checks precision, recall, F1 for bullish row
    const perClassRows = within(tables[1]).getAllByRole('row');
    expect(perClassRows[1]).toHaveTextContent('83.3%');
    expect(perClassRows[1]).toHaveTextContent('62.5%');
    expect(perClassRows[1]).toHaveTextContent('71.4%');

    // Zero-count empty state
    rerender(
      <BacktestConfusionMatrixSection
        confusionMatrix={{
          labels: ['bullish', 'bearish', 'neutral'],
          orientation: 'actual_row_predicted_col',
          byActualAndPredicted: {
            bullish: { bullish: 0, bearish: 0, neutral: 0 },
            bearish: { bullish: 0, bearish: 0, neutral: 0 },
            neutral: { bullish: 0, bearish: 0, neutral: 0 },
          },
          totalCount: 0,
        }}
        perClass={{
          bullish: {
            direction: 'bullish',
            truePositives: 0,
            falsePositives: 0,
            falseNegatives: 0,
            support: 0,
            precision: null,
            recall: null,
            f1: null,
          },
          bearish: {
            direction: 'bearish',
            truePositives: 0,
            falsePositives: 0,
            falseNegatives: 0,
            support: 0,
            precision: null,
            recall: null,
            f1: null,
          },
          neutral: {
            direction: 'neutral',
            truePositives: 0,
            falsePositives: 0,
            falseNegatives: 0,
            support: 0,
            precision: null,
            recall: null,
            f1: null,
          },
        }}
        baselines={{
          alwaysNeutralUsd: {
            baselineId: 'always_neutral',
            available: false,
            unavailableReason: 'Empty.',
            predictedClass: null,
            tieBroken: false,
            sampleSize: 0,
            correctCount: null,
            incorrectCount: null,
            hitRate: null,
            hitRateWilson95: null,
            macroF1: null,
            balancedAccuracy: null,
            sampleSizeWarning: null,
          },
          majorityClassUsd: {
            baselineId: 'majority_class',
            available: false,
            unavailableReason: 'Empty.',
            predictedClass: null,
            tieBroken: false,
            sampleSize: 0,
            correctCount: null,
            incorrectCount: null,
            hitRate: null,
            hitRateWilson95: null,
            macroF1: null,
            balancedAccuracy: null,
            sampleSizeWarning: null,
          },
          randomWalkEconomic: {
            baselineId: 'random_walk_previous_period',
            available: false,
            unavailableReason: 'Empty.',
            sampleSize: 0,
            exactHitCount: null,
            exactHitRate: null,
            exactHitRateWilson95: null,
            mae: null,
            rmse: null,
            medianAbsoluteError: null,
            meanBias: null,
            sampleSizeWarning: null,
          },
        }}
      />,
    );
    expect(
      screen.getByText(
        'No resolved directional observations are available for this horizon.',
      ),
    ).toBeInTheDocument();
  });

  it('displays audit fields, formats non-finite values safely, filters by horizon, and resets pagination on new records', async () => {
    const user = userEvent.setup();
    const records = Array.from({ length: 27 }, (_, i) => makeEvaluatedRecord(i));
    records[0] = {
      ...records[0],
      actualValue: Number.NaN,
      forecastValue: Number.POSITIVE_INFINITY,
      previousPeriodValue: Number.NEGATIVE_INFINITY,
      consensusValue: 168.5,
      economicErrorAmount: Number.NaN,
      usdEffectiveChangePct: Number.POSITIVE_INFINITY,
      economicReason: 'missing_actual_value',
      usdReactionReason: 'price_out_of_domain',
      appliedQuoteConvention: 'usd_weakens_with_price',
    };

    const { rerender } = render(
      <BacktestEvaluationRecordsSection
        records={records}
        horizonsEvaluated={['15m', '30m', '1h', '4h']}
      />,
    );

    expect(
      screen.getAllByText(/2025-05-02T12:30:05\.000Z/).length,
    ).toBeGreaterThan(0);
    expect(screen.getByText(/USD weakens with price/)).toBeInTheDocument();
    expect(screen.getByText(/Prev — · Cons 168\.50/)).toBeInTheDocument();
    expect(screen.getByText('missing_actual_value')).toBeInTheDocument();
    expect(screen.getByText('price_out_of_domain')).toBeInTheDocument();
    expect(screen.getByText('Surprise (act − fcst)')).toBeInTheDocument();

    // Advance to page 2 then pass new records -> resets to page 1
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByText('Page 2 of 2')).toBeInTheDocument();
    rerender(
      <BacktestEvaluationRecordsSection
        records={[makeEvaluatedRecord(0), makeEvaluatedRecord(1)]}
        horizonsEvaluated={['15m', '30m', '1h', '4h']}
      />,
    );
    expect(screen.queryByText('Page 2 of 2')).not.toBeInTheDocument();

    // Horizon select filtering
    await user.selectOptions(screen.getByLabelText('Horizon'), '30m');
    expect(
      screen.getByText('Showing 1 of 1 matching records (2 total)'),
    ).toBeInTheDocument();
  });

  it('shows previous − actual hint and resolved/total counts in BacktestResultsPanel', () => {
    render(<BacktestResultsPanel runResult={makeRunResult(3)} />);
    expect(
      screen.getByText(/Mean bias \(previous − actual\): -1\.500/),
    ).toBeInTheDocument();
    expect(screen.getByText('Econ (res / tot)')).toBeInTheDocument();
    expect(screen.getByText('USD (res / tot)')).toBeInTheDocument();
    expect(screen.getByText('6 / 6')).toBeInTheDocument();
    expect(screen.getByText('5 / 5')).toBeInTheDocument();
  });

  it('propagates multi-owner warning into BacktestResultsPanel via real HistoricalBacktestView', async () => {
    const user = userEvent.setup();
    render(<HistoricalBacktestView />);

    await user.type(
      screen.getByLabelText('Explicit evaluation timestamp (UTC)'),
      '2025-05-15T18:00:00Z',
    );
    const payload = JSON.stringify({
      schemaVersion: '1.0',
      datasetId: 'multi_owner_step43',
      provenance: {
        sourceName: 'BLS Archive',
        sourceUrl: 'https://www.bls.gov/ces/',
        notes: null,
      },
      releases: [
        {
          releaseId: 'rel-1',
          indicatorId: 'usd-nfp',
          indicatorCode: 'NFP',
          referencePeriod: '2025-04',
          scheduledReleaseUtc: '2025-05-02T12:30:00Z',
          sourcePublishedUtc: '2025-05-02T12:30:00Z',
          actualValue: 177,
          previousPeriodValue: 185,
          consensusValue: 138,
          unitLabel: 'Thousands of Jobs (MoM)',
          releaseStatus: 'released',
          revision: {
            revisionNumber: 0,
            vintageStatus: 'first_release',
            revisedFromValue: null,
            sourcePublishedUtc: '2025-05-02T12:30:00Z',
            sourceName: 'BLS Archive',
            sourceUrl: 'https://www.bls.gov/ces/',
          },
          sourceName: 'BLS Archive',
          sourceUrl: 'https://www.bls.gov/ces/',
        },
      ],
      forecasts: [
        {
          forecastId: 'fc-1',
          ownerId: 'owner-alpha',
          indicatorId: 'usd-nfp',
          releaseId: 'rel-1',
          referencePeriod: '2025-04',
          submittedAtUtc: '2025-05-01T15:00:00Z',
          informationCutoffUtc: '2025-05-01T14:00:00Z',
          forecastValue: 160,
          forecastRangeLow: null,
          forecastRangeHigh: null,
          usdDirectionPrediction: 'bullish',
          usdPairScope: 'DXY',
          sourceNote: null,
        },
        {
          forecastId: 'fc-2',
          ownerId: 'owner-beta',
          indicatorId: 'usd-nfp',
          releaseId: 'rel-1',
          referencePeriod: '2025-04',
          submittedAtUtc: '2025-05-01T16:00:00Z',
          informationCutoffUtc: '2025-05-01T14:00:00Z',
          forecastValue: 180,
          forecastRangeLow: null,
          forecastRangeHigh: null,
          usdDirectionPrediction: 'bearish',
          usdPairScope: 'DXY',
          sourceNote: null,
        },
      ],
      marketSnapshots: [
        {
          snapshotId: 'snap-1',
          releaseId: 'rel-1',
          indicatorId: 'usd-nfp',
          pairSymbol: 'DXY',
          releaseTimestampUtc: '2025-05-02T12:30:00Z',
          collectedAtUtc: '2025-05-02T17:00:00Z',
          sourceName: 'Feed',
          sourceUrl: 'https://example.org/dxy',
          priceAtRelease: 100,
          priceAt15m: 100.2,
          priceAt30m: 100.3,
          priceAt1h: 100.4,
          priceAt4h: 100.5,
        },
      ],
    });

    await user.upload(
      screen.getByLabelText('Historical dataset JSON file'),
      new File([payload], 'multi.json', { type: 'application/json' }),
    );
    await user.click(screen.getByRole('button', { name: 'Import JSON' }));
    await user.click(screen.getByRole('button', { name: 'Run Backtest' }));

    const resultsRegion = await screen.findByRole('region', {
      name: 'Historical Backtest Summary',
    });
    expect(
      within(resultsRegion).getByText('Multi-owner aggregation warning'),
    ).toBeInTheDocument();
  });

  it('closes mobile navigation drawer when Historical Backtest is selected', async () => {
    const user = userEvent.setup();
    const onSelectSection = vi.fn();
    const onCloseMobile = vi.fn();

    render(
      <Sidebar
        activeSection="overview"
        onSelectSection={onSelectSection}
        mobileOpen={true}
        onCloseMobile={onCloseMobile}
      />,
    );

    const dialog = screen.getByRole('dialog');
    await user.click(
      within(dialog).getByRole('button', { name: 'Historical Backtest' }),
    );
    expect(onSelectSection).toHaveBeenCalledWith('historical-backtest');
    expect(onCloseMobile).toHaveBeenCalledTimes(1);
  });

  it('lazy-loads HistoricalBacktestView publicly inside App and catches render errors with LazyLoadErrorBoundary', async () => {
    const originalMatchMedia = window.matchMedia;
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});

    try {
      const user = userEvent.setup();
      render(<App />);

      const nav = screen.getByRole('navigation', {
        name: 'Primary workspace navigation',
      });
      await user.click(
        within(nav).getByRole('button', { name: 'Historical Backtest' }),
      );

      expect(
        await screen
          .findByRole(
            'heading',
            {
              name: 'Historical Backtest Workbench',
              level: 1,
            },
            { timeout: 5000 },
          )
          .catch(() => screen.findByRole('button', { name: 'Import JSON' })),
      ).toBeInTheDocument();
      expect(
        within(nav).queryByRole('button', { name: 'Release Management' }),
      ).not.toBeInTheDocument();

      // Verify switching back to Lab Overview succeeds
      await user.click(
        within(nav).getByRole('button', { name: 'Lab Overview' }),
      );
      expect(
        screen.getByRole('heading', { name: 'Lab Overview' }),
      ).toBeInTheDocument();

      // Verify LazyLoadErrorBoundary catches errors cleanly
      let shouldThrow = true;
      function FlakyChild() {
        if (shouldThrow) {
          throw new Error('Chunk failed to load');
        }
        return <p>Recovered view</p>;
      }
      const { rerender } = render(
        <LazyLoadErrorBoundary fallbackTitle="Lazy load failed">
          <FlakyChild />
        </LazyLoadErrorBoundary>,
      );
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Chunk failed to load',
      );
      shouldThrow = false;
      await user.click(screen.getByRole('button', { name: 'Try Again' }));
      rerender(
        <LazyLoadErrorBoundary fallbackTitle="Lazy load failed">
          <FlakyChild />
        </LazyLoadErrorBoundary>,
      );
      expect(screen.getByText('Recovered view')).toBeInTheDocument();
    } finally {
      spy.mockRestore();
      Object.defineProperty(window, 'matchMedia', {
        writable: true,
        configurable: true,
        value: originalMatchMedia,
      });
    }
  });
});
