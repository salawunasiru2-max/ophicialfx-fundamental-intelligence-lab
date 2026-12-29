import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type {
  BacktestDatasetInput,
  HistoricalForecastInput,
  HistoricalMarketReactionPrices,
  HistoricalReleaseRecord,
} from '../../types/backtest';
import {
  computeClassificationMetrics,
  computeWilsonConfidenceInterval,
  DEFAULT_MIN_SAMPLE_SIZE,
  runHistoricalBacktest,
  WILSON_95_Z_SCORE,
} from '../backtestEngine';
import {
  aggregateAccuracySummariesWithDiagnostics,
  DEFAULT_POINT_FORECAST_TOLERANCE,
  DEFAULT_USD_NEUTRAL_DEADBAND_PCT,
  scoreEconomicForecast,
  scoreUsdMarketReaction,
} from '../forecastScoringEngine';

const BASE_MS = Date.UTC(2026, 0, 10, 13, 30, 0); // 2026-01-10 13:30:00 UTC
const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const EVAL_AS_OF_MS = BASE_MS + 24 * HOUR;

function makeRelease(
  overrides: Partial<HistoricalReleaseRecord> = {},
): HistoricalReleaseRecord {
  const revisionNumber = overrides.revision?.revisionNumber ?? 0;
  return {
    releaseId: 'rel_nfp_2026_01',
    indicatorId: 'usd-nfp',
    indicatorCode: 'NFP',
    referencePeriod: '2026-01',
    scheduledReleaseUtcMs: BASE_MS,
    sourcePublishedUtcMs: BASE_MS,
    actualValue: 200,
    previousPeriodValue: 180,
    consensusValue: 190,
    unitLabel: 'K',
    releaseStatus: revisionNumber === 0 ? 'released' : 'revised',
    sourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
    ...overrides,
    revision: {
      revisionNumber,
      vintageStatus: revisionNumber === 0 ? 'first_release' : 'revised',
      revisedFromValue: revisionNumber === 0 ? null : 200,
      sourcePublishedUtcMs:
        revisionNumber === 0 ? BASE_MS : BASE_MS + 30 * 24 * HOUR,
      sourceName: 'BLS',
      sourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
      ...overrides.revision,
    },
  };
}

function makeForecast(
  overrides: Partial<HistoricalForecastInput> = {},
): HistoricalForecastInput {
  return {
    forecastId: 'fc_nfp_2026_01',
    ownerId: 'analyst_1',
    indicatorId: 'usd-nfp',
    releaseId: 'rel_nfp_2026_01',
    referencePeriod: '2026-01',
    submittedAtUtcMs: BASE_MS - HOUR,
    informationCutoffUtcMs: BASE_MS - 2 * HOUR,
    forecastValue: 200,
    forecastRangeLow: null,
    forecastRangeHigh: null,
    usdDirectionPrediction: 'bullish',
    usdPairScope: 'USDJPY',
    sourceNote: 'Pre-release backtest note',
    ...overrides,
  };
}

function makeSnapshot(
  overrides: Partial<HistoricalMarketReactionPrices> = {},
): HistoricalMarketReactionPrices {
  return {
    snapshotId: 'snap_nfp_2026_01_usdjpy',
    releaseId: 'rel_nfp_2026_01',
    indicatorId: 'usd-nfp',
    pairSymbol: 'USDJPY',
    releaseTimestampUtcMs: BASE_MS,
    collectedAtUtcMs: BASE_MS + 5 * HOUR,
    sourceName: 'Test FX Archive',
    sourceUrl: 'https://example.com/fx-archive',
    priceAtRelease: 150.0,
    priceAt15m: 150.3, // +0.20% -> bullish USD
    priceAt30m: 150.075, // +0.05% exactly -> neutral USD (inclusive deadband)
    priceAt1h: 149.7, // -0.20% -> bearish USD
    priceAt4h: 150.6, // +0.40% -> bullish USD
    ...overrides,
  };
}

describe('Phase 5 Stage 1 — Isolated Historical Backtesting Engine', () => {
  it('1. maintains exact F-01, F-02, and F-03 parity (direct, inverse, ±0.05% boundary, exact zero, inclusive range)', () => {
    const eurRelease = makeRelease({
      releaseId: 'rel_eur_test',
      indicatorId: 'usd-cpi-core',
      indicatorCode: 'CPI-CORE',
      actualValue: 0,
      previousPeriodValue: 0.2,
    });
    const eurForecast = makeForecast({
      forecastId: 'fc_eur_test',
      indicatorId: 'usd-cpi-core',
      releaseId: 'rel_eur_test',
      forecastValue: 0,
      usdDirectionPrediction: 'bullish',
      usdPairScope: 'EURUSD', // inverse: price drop = USD bullish
    });
    const eurSnapshot = makeSnapshot({
      snapshotId: 'snap_eur_test',
      releaseId: 'rel_eur_test',
      indicatorId: 'usd-cpi-core',
      pairSymbol: 'EURUSD',
      priceAtRelease: 2.0,
      priceAt15m: 1.998, // -0.10% raw -> +0.10% USD effective -> bullish
      priceAt30m: 1.999, // -0.05% raw -> +0.05% USD effective -> neutral (inclusive)
      priceAt1h: 2.002, // +0.10% raw -> -0.10% USD effective -> bearish
      priceAt4h: 1.996, // -0.20% raw -> +0.20% USD effective -> bullish
    });

    const rangeRelease = makeRelease({
      releaseId: 'rel_range_test',
      indicatorId: 'usd-unrate',
      indicatorCode: 'UNRATE',
      actualValue: 4.1,
      previousPeriodValue: 4.0,
    });
    const rangeForecast = makeForecast({
      forecastId: 'fc_range_test',
      indicatorId: 'usd-unrate',
      releaseId: 'rel_range_test',
      forecastValue: 4.0,
      forecastRangeLow: 3.9,
      forecastRangeHigh: 4.1, // inclusive upper boundary
      usdDirectionPrediction: 'neutral',
      usdPairScope: 'USDJPY',
    });
    const rangeSnapshot = makeSnapshot({
      snapshotId: 'snap_range_test',
      releaseId: 'rel_range_test',
      indicatorId: 'usd-unrate',
      pairSymbol: 'USDJPY',
      priceAtRelease: 100,
      priceAt15m: 100.05, // exactly +0.05% -> neutral
      priceAt30m: 100.06, // +0.06% -> bullish
      priceAt1h: 99.95, // exactly -0.05% -> neutral
      priceAt4h: 99.94, // -0.06% -> bearish
    });

    const result = runHistoricalBacktest(
      {
        datasetId: 'parity_dataset',
        releases: [eurRelease, rangeRelease],
        forecasts: [eurForecast, rangeForecast],
        marketSnapshots: [eurSnapshot, rangeSnapshot],
      },
      {
        evaluationAsOfUtcMs: EVAL_AS_OF_MS,
        revisionPolicy: 'initial_release_only',
      },
    );

    expect(result.ok).toBe(true);
    expect(result.runType).toBe('historical_backtest');
    expect(result.verificationTag).toBe('unverified_historical_backtest');
    expect(result.appliedPointTolerance).toBe(DEFAULT_POINT_FORECAST_TOLERANCE);
    expect(result.appliedNeutralDeadbandPct).toBe(
      DEFAULT_USD_NEUTRAL_DEADBAND_PCT,
    );

    // Direct parity check against forecastScoringEngine functions
    const eur15m = result.evaluatedRecords.find(
      (r) => r.forecastId === 'fc_eur_test' && r.horizon === '15m',
    )!;
    const directF02 = scoreEconomicForecast({
      lockState: 'locked',
      forecastValue: 0,
      forecastRangeLow: null,
      forecastRangeHigh: null,
      actualValue: 0,
      releaseStatus: 'released',
    });
    const directF01 = scoreUsdMarketReaction({
      lockState: 'locked',
      usdDirectionPrediction: 'bullish',
      pairSymbol: 'EURUSD',
      horizon: '15m',
      releaseTimestampUtcMs: BASE_MS,
      evaluationAsOfUtcMs: EVAL_AS_OF_MS,
      priceAtRelease: 2.0,
      priceAtHorizon: 1.998,
    });
    expect(eur15m.economicOutcome).toBe(directF02.outcome);
    expect(eur15m.economicErrorAmount).toBe(0);
    expect(eur15m.usdReactionOutcome).toBe(directF01.outcome);
    expect(eur15m.observedUsdDirection).toBe(directF01.observedUsdDirection);
    expect(eur15m.appliedQuoteConvention).toBe('usd_weakens_with_price');

    const eur30m = result.evaluatedRecords.find(
      (r) => r.forecastId === 'fc_eur_test' && r.horizon === '30m',
    )!;
    expect(eur30m.observedUsdDirection).toBe('neutral');
    expect(eur30m.usdReactionOutcome).toBe('incorrect');

    const range15m = result.evaluatedRecords.find(
      (r) => r.forecastId === 'fc_range_test' && r.horizon === '15m',
    )!;
    expect(range15m.economicOutcome).toBe('correct');
    expect(range15m.rangeBoundaryDistance).toBe(0);
    expect(range15m.observedUsdDirection).toBe('neutral');
    expect(range15m.usdReactionOutcome).toBe('correct');

    // Direct F-03 parity check against aggregateAccuracySummariesWithDiagnostics
    const directF03 = aggregateAccuracySummariesWithDiagnostics(
      result.evaluatedRecords.map((row) => ({
        id: row.evaluationId,
        ownerUid: row.ownerId,
        forecastId: row.forecastId,
        releaseId: row.releaseId,
        indicatorId: row.indicatorId,
        evaluationHorizon: row.horizon,
        economicOutcome: row.economicOutcome,
        usdReactionOutcome: row.usdReactionOutcome,
        verificationTier: 'personal_unverified',
        revisionNumber: row.revisionNumber,
      })),
      { revisionPolicy: 'initial_release_only', includeAllUsdRollup: true },
    );
    expect(result.scoringEngineBuckets).toEqual(directF03.buckets);
    const allUsdEconBucket = result.scoringEngineBuckets.find(
      (b) =>
        b.indicatorScope === 'ALL_USD' &&
        b.metricScope === 'economic_forecast',
    )!;
    expect(allUsdEconBucket.correctCount).toBe(
      result.economicMetrics.correctCount,
    );
    expect(allUsdEconBucket.accuracyRate).toBe(result.economicMetrics.hitRate);
  });

  it('2. keeps initial_release_only and latest_revision strictly separated and never promotes rev1 when rev0 is missing', () => {
    const rev0 = makeRelease({
      releaseId: 'rel_rev_pair',
      actualValue: 200,
      sourcePublishedUtcMs: BASE_MS,
      revision: {
        revisionNumber: 0,
        vintageStatus: 'first_release',
        revisedFromValue: null,
        sourcePublishedUtcMs: BASE_MS,
        sourceName: 'BLS',
        sourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
      },
    });
    const rev1 = makeRelease({
      releaseId: 'rel_rev_pair',
      actualValue: 170,
      releaseStatus: 'revised',
      sourcePublishedUtcMs: BASE_MS + 30 * 24 * HOUR,
      revision: {
        revisionNumber: 1,
        vintageStatus: 'revised',
        revisedFromValue: 200,
        sourcePublishedUtcMs: BASE_MS + 30 * 24 * HOUR,
        sourceName: 'BLS',
        sourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
      },
    });
    const orphanRev1 = makeRelease({
      releaseId: 'rel_orphan_rev1',
      actualValue: 150,
      releaseStatus: 'revised',
      sourcePublishedUtcMs: BASE_MS + 30 * 24 * HOUR,
      revision: {
        revisionNumber: 1,
        vintageStatus: 'revised',
        revisedFromValue: 140,
        sourcePublishedUtcMs: BASE_MS + 30 * 24 * HOUR,
        sourceName: 'BLS',
        sourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
      },
    });

    const fcPair = makeForecast({
      forecastId: 'fc_rev_pair',
      releaseId: 'rel_rev_pair',
      forecastValue: 200, // exact match on rev0, miss (-30) on rev1
    });
    const fcOrphan = makeForecast({
      forecastId: 'fc_orphan_rev1',
      releaseId: 'rel_orphan_rev1',
      forecastValue: 150,
    });

    const evalAfterRev = BASE_MS + 45 * 24 * HOUR;
    const dataset: BacktestDatasetInput = {
      datasetId: 'revision_sep',
      releases: [rev0, rev1, orphanRev1],
      forecasts: [fcPair, fcOrphan],
      marketSnapshots: [
        makeSnapshot({ releaseId: 'rel_rev_pair' }),
        makeSnapshot({
          snapshotId: 'snap_orphan',
          releaseId: 'rel_orphan_rev1',
        }),
      ],
    };

    const initialRun = runHistoricalBacktest(dataset, {
      evaluationAsOfUtcMs: evalAfterRev,
      revisionPolicy: 'initial_release_only',
    });
    expect(initialRun.ok).toBe(true);
    // Only rev0 of rel_rev_pair is included; orphan rev1 is never promoted!
    expect(initialRun.economicMetrics.resolvedCount).toBe(1);
    expect(initialRun.economicMetrics.correctCount).toBe(1);
    expect(
      initialRun.evaluatedRecords.every((r) => r.revisionNumber === 0),
    ).toBe(true);
    expect(
      initialRun.scoringEngineDiagnostics.economic.skippedByRevisionPolicyCount,
    ).toBeGreaterThan(0);

    const latestRun = runHistoricalBacktest(dataset, {
      evaluationAsOfUtcMs: evalAfterRev,
      revisionPolicy: 'latest_revision',
    });
    expect(latestRun.ok).toBe(true);
    expect(latestRun.economicMetrics.resolvedCount).toBe(2);
    expect(
      latestRun.evaluatedRecords.every((r) => r.revisionNumber === 1),
    ).toBe(true);
    const revPairEcon = latestRun.evaluatedRecords.find(
      (r) => r.forecastId === 'fc_rev_pair' && r.horizon === '15m',
    )!;
    expect(revPairEcon.economicOutcome).toBe('incorrect');
    expect(revPairEcon.actualValue).toBe(170);
    expect(revPairEcon.economicErrorAmount).toBe(-30);
    expect(
      latestRun.scoringEngineDiagnostics.economic.supersededByNewerRevisionCount,
    ).toBeGreaterThan(0);

    // Reject contradictory vintage labels
    const badVintage = runHistoricalBacktest(
      {
        datasetId: 'bad_vintage',
        releases: [
          makeRelease({
            releaseId: 'rel_bad_v0',
            revision: {
              revisionNumber: 0,
              vintageStatus: 'revised',
              revisedFromValue: null,
              sourcePublishedUtcMs: BASE_MS,
              sourceName: 'BLS',
              sourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
            },
          }),
          makeRelease({
            releaseId: 'rel_bad_v1',
            revision: {
              revisionNumber: 1,
              vintageStatus: 'first_release',
              revisedFromValue: 190,
              sourcePublishedUtcMs: BASE_MS + 30 * 24 * HOUR,
              sourceName: 'BLS',
              sourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
            },
          }),
        ],
        forecasts: [],
        marketSnapshots: [],
      },
      {
        evaluationAsOfUtcMs: evalAfterRev,
        revisionPolicy: 'latest_revision',
      },
    );
    expect(badVintage.ok).toBe(false);
    expect(
      badVintage.rejectedRecords.filter(
        (r) => r.code === 'invalid_vintage_consistency',
      ),
    ).toHaveLength(2);
  });

  it('3. rejects future information and look-ahead leakage', () => {
    const validRelease = makeRelease();
    const earlyRelease = makeRelease({
      releaseId: 'rel_early',
      scheduledReleaseUtcMs: BASE_MS,
      sourcePublishedUtcMs: BASE_MS - 30 * MIN, // published 30m early!
      revision: {
        revisionNumber: 0,
        vintageStatus: 'first_release',
        revisedFromValue: null,
        sourcePublishedUtcMs: BASE_MS - 30 * MIN,
        sourceName: 'BLS',
        sourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
      },
    });
    const futureRelease = makeRelease({
      releaseId: 'rel_future',
      scheduledReleaseUtcMs: EVAL_AS_OF_MS + HOUR,
      sourcePublishedUtcMs: EVAL_AS_OF_MS + HOUR,
      revision: {
        revisionNumber: 0,
        vintageStatus: 'first_release',
        revisedFromValue: null,
        sourcePublishedUtcMs: EVAL_AS_OF_MS + HOUR,
        sourceName: 'BLS',
        sourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
      },
    });

    const result = runHistoricalBacktest(
      {
        datasetId: 'lookahead_test',
        releases: [validRelease, earlyRelease, futureRelease],
        forecasts: [
          makeForecast({
            forecastId: 'fc_after_sched',
            ownerId: 'analyst_1',
            submittedAtUtcMs: BASE_MS, // equal to release = look-ahead
            informationCutoffUtcMs: BASE_MS - MIN,
          }),
          makeForecast({
            forecastId: 'fc_cutoff_after_submit',
            ownerId: 'analyst_2',
            submittedAtUtcMs: BASE_MS - 2 * HOUR,
            informationCutoffUtcMs: BASE_MS - HOUR, // info newer than submission
          }),
          makeForecast({
            forecastId: 'fc_after_early_pub',
            ownerId: 'analyst_3',
            releaseId: 'rel_early',
            submittedAtUtcMs: BASE_MS - 15 * MIN, // before scheduled, AFTER actual publication!
            informationCutoffUtcMs: BASE_MS - HOUR,
          }),
        ],
        marketSnapshots: [
          makeSnapshot({
            snapshotId: 'snap_future_collected',
            collectedAtUtcMs: EVAL_AS_OF_MS + MIN,
          }),
        ],
      },
      {
        evaluationAsOfUtcMs: EVAL_AS_OF_MS,
        revisionPolicy: 'initial_release_only',
      },
    );

    expect(result.ok).toBe(false);
    const codes = result.rejectedRecords.map((r) => r.code);
    expect(codes).toContain('future_release_after_evaluation');
    expect(codes).toContain('future_snapshot_after_evaluation');
    expect(codes).toContain('look_ahead_forecast_after_release');
    expect(codes).toContain('look_ahead_information_cutoff');
    expect(codes).toContain('look_ahead_forecast_after_actual_publication');
    expect(result.evaluatedRecords).toHaveLength(0);

    // Invalid evaluationAsOfUtcMs rejected immediately
    const badClock = runHistoricalBacktest(
      {
        datasetId: 'bad_clock',
        releases: [],
        forecasts: [],
        marketSnapshots: [],
      },
      {
        evaluationAsOfUtcMs: Number.NaN,
        revisionPolicy: 'initial_release_only',
      },
    );
    expect(badClock.ok).toBe(false);
    expect(badClock.rejectedRecords[0].code).toBe(
      'invalid_evaluation_timestamp',
    );
  });

  it('4. rejects invalid timestamps, duplicate records, invalid prices, unknown pairs, and missing provenance', () => {
    const rel = makeRelease();
    const dupRel = makeRelease();

    const result = runHistoricalBacktest(
      {
        datasetId: 'invalid_records',
        releases: [
          rel,
          dupRel,
          makeRelease({
            releaseId: 'rel_no_url',
            sourceUrl: null,
            revision: {
              revisionNumber: 0,
              vintageStatus: 'first_release',
              revisedFromValue: null,
              sourcePublishedUtcMs: BASE_MS,
              sourceName: 'BLS',
              sourceUrl: null,
            },
          }),
        ],
        forecasts: [
          makeForecast({ forecastId: 'fc_1' }),
          makeForecast({ forecastId: 'fc_1' }), // duplicate ID
          makeForecast({
            forecastId: 'fc_dup_owner_pair',
            ownerId: 'analyst_1',
          }), // duplicate owner/release/pair
          makeForecast({
            forecastId: 'fc_bad_range',
            ownerId: 'analyst_2',
            forecastRangeLow: 250,
            forecastRangeHigh: 200,
          }),
          makeForecast({
            forecastId: 'fc_bad_pair',
            ownerId: 'analyst_3',
            usdPairScope: 'FOOBAR',
          }),
          makeForecast({
            forecastId: 'fc_bad_indicator',
            ownerId: 'analyst_4',
            indicatorId: 'usd-cpi-headline',
          }),
          makeForecast({
            forecastId: 'fc_bad_period',
            ownerId: 'analyst_5',
            referencePeriod: '2026-02',
          }),
          makeForecast({
            forecastId: 'fc_missing_rel',
            ownerId: 'analyst_6',
            releaseId: 'rel_does_not_exist',
          }),
        ],
        marketSnapshots: [
          makeSnapshot({
            snapshotId: 'snap_bad_price',
            priceAtRelease: 0,
          }),
          makeSnapshot({
            snapshotId: 'snap_neg_price',
            pairSymbol: 'EURUSD',
            priceAt15m: -1.08,
          }),
          makeSnapshot({
            snapshotId: 'snap_ok',
            pairSymbol: 'GBPUSD',
          }),
          makeSnapshot({
            snapshotId: 'snap_dup_pair',
            pairSymbol: 'GBPUSD',
          }),
          makeSnapshot({
            snapshotId: 'snap_unknown_pair',
            pairSymbol: 'BTCUSD',
          }),
          makeSnapshot({
            snapshotId: 'snap_no_prov',
            pairSymbol: 'AUDUSD',
            sourceName: '',
            sourceUrl: 'ftp://invalid',
          }),
        ],
      },
      {
        evaluationAsOfUtcMs: EVAL_AS_OF_MS,
        revisionPolicy: 'initial_release_only',
      },
    );

    expect(result.ok).toBe(false);
    const codes = new Set(result.rejectedRecords.map((r) => r.code));
    expect(codes.has('duplicate_release_revision')).toBe(true);
    expect(codes.has('missing_provenance_source')).toBe(true);
    expect(codes.has('duplicate_forecast')).toBe(true);
    expect(codes.has('invalid_range')).toBe(true);
    expect(codes.has('unknown_pair_symbol')).toBe(true);
    expect(codes.has('indicator_mismatch')).toBe(true);
    expect(codes.has('reference_period_mismatch')).toBe(true);
    expect(codes.has('missing_release_reference')).toBe(true);
    expect(codes.has('invalid_price')).toBe(true);
    expect(codes.has('duplicate_market_snapshot')).toBe(true);
    expect(result.missingDataCounts.totalRejectedRecords).toBe(
      result.rejectedRecords.length,
    );
  });

  it('5. excludes missing market prices and missing actuals without fabricating zeros', () => {
    const relNoActual = makeRelease({
      releaseId: 'rel_no_actual',
      actualValue: null,
      releaseStatus: 'missing',
      previousPeriodValue: null,
      consensusValue: null,
    });
    const relNoSnap = makeRelease({
      releaseId: 'rel_no_snap',
      actualValue: 205,
    });
    const relPartialSnap = makeRelease({
      releaseId: 'rel_partial_snap',
      actualValue: 210,
    });

    const result = runHistoricalBacktest(
      {
        datasetId: 'missing_prices',
        releases: [relNoActual, relNoSnap, relPartialSnap],
        forecasts: [
          makeForecast({
            forecastId: 'fc_no_actual',
            releaseId: 'rel_no_actual',
            forecastValue: null,
          }),
          makeForecast({
            forecastId: 'fc_no_snap',
            releaseId: 'rel_no_snap',
            forecastValue: 205,
          }),
          makeForecast({
            forecastId: 'fc_partial_snap',
            releaseId: 'rel_partial_snap',
            forecastValue: 200,
          }),
        ],
        marketSnapshots: [
          makeSnapshot({
            snapshotId: 'snap_partial',
            releaseId: 'rel_partial_snap',
            priceAtRelease: 150,
            priceAt15m: 150.3,
            priceAt30m: null,
            priceAt1h: 149.7,
            priceAt4h: null,
          }),
        ],
      },
      {
        evaluationAsOfUtcMs: EVAL_AS_OF_MS,
        revisionPolicy: 'initial_release_only',
      },
    );

    expect(result.ok).toBe(true);
    expect(result.missingDataCounts.missingActualValues).toBe(1);
    expect(result.missingDataCounts.missingForecastValues).toBe(1);
    expect(result.missingDataCounts.missingPreviousPeriodValues).toBe(1);
    expect(result.missingDataCounts.missingConsensusValues).toBe(1);
    expect(result.missingDataCounts.missingMarketSnapshots).toBe(2);
    expect(result.missingDataCounts.missingHorizonPricesByHorizon['30m']).toBe(
      1,
    );
    expect(result.missingDataCounts.missingHorizonPricesByHorizon['4h']).toBe(
      1,
    );
    expect(result.usdMetricsByHorizon['30m'].resolvedCount).toBe(0);
    expect(result.usdMetricsByHorizon['30m'].inconclusiveCount).toBe(3);
    expect(result.usdMetricsByHorizon['30m'].hitRate).toBeNull();
    // Never fabricates 0 prices or moves
    const partial30m = result.evaluatedRecords.find(
      (r) => r.forecastId === 'fc_partial_snap' && r.horizon === '30m',
    )!;
    expect(partial30m.usdHorizonChangePct).toBeNull();
    expect(partial30m.usdReactionOutcome).toBe('inconclusive');
    expect(partial30m.usdReactionReason).toBe('missing_horizon_price');
  });

  it('6. evaluates all four horizons and keeps unelapsed horizons pending', () => {
    // Only 45 minutes elapsed since release -> 15m & 30m scored, 1h & 4h pending
    const asOf45m = BASE_MS + 45 * MIN;
    const result = runHistoricalBacktest(
      {
        datasetId: 'all_horizons_pending',
        releases: [makeRelease()],
        forecasts: [makeForecast()],
        marketSnapshots: [
          makeSnapshot({
            collectedAtUtcMs: BASE_MS + 40 * MIN,
          }),
        ],
      },
      {
        evaluationAsOfUtcMs: asOf45m,
        revisionPolicy: 'initial_release_only',
      },
    );

    expect(result.horizonsEvaluated).toEqual(['15m', '30m', '1h', '4h']);
    expect(result.usdMetricsByHorizon['15m'].resolvedCount).toBe(1);
    expect(result.usdMetricsByHorizon['30m'].resolvedCount).toBe(1);
    expect(result.usdMetricsByHorizon['1h'].pendingCount).toBe(1);
    expect(result.usdMetricsByHorizon['1h'].totalEvaluated).toBe(0);
    expect(result.usdMetricsByHorizon['4h'].pendingCount).toBe(1);
    expect(result.usdMetricsByHorizon['4h'].totalEvaluated).toBe(0);
    expect(result.missingDataCounts.pendingMarketHorizonsByHorizon['1h']).toBe(
      1,
    );
    expect(result.missingDataCounts.pendingMarketHorizonsByHorizon['4h']).toBe(
      1,
    );
  });

  it('7. computes always-neutral, majority-class, and random-walk baselines and omits unavailable baselines', () => {
    const releases: HistoricalReleaseRecord[] = [
      makeRelease({
        releaseId: 'rel_b1',
        actualValue: 10,
        previousPeriodValue: 10, // exact random-walk hit (err 0)
      }),
      makeRelease({
        releaseId: 'rel_b2',
        actualValue: 12,
        previousPeriodValue: 10, // rw bias -2, abs 2
      }),
      makeRelease({
        releaseId: 'rel_b3',
        actualValue: 8,
        previousPeriodValue: 12, // rw bias +4, abs 4
      }),
    ];
    const forecasts: HistoricalForecastInput[] = [
      makeForecast({
        forecastId: 'fc_b1',
        releaseId: 'rel_b1',
        forecastValue: 11, // bias +1, abs 1
        usdDirectionPrediction: 'bullish',
      }),
      makeForecast({
        forecastId: 'fc_b2',
        releaseId: 'rel_b2',
        forecastValue: 15, // bias +3, abs 3
        usdDirectionPrediction: 'bullish',
      }),
      makeForecast({
        forecastId: 'fc_b3',
        releaseId: 'rel_b3',
        forecastValue: 8, // bias 0, abs 0 (exact hit)
        usdDirectionPrediction: 'bearish',
      }),
    ];
    const snapshots: HistoricalMarketReactionPrices[] = [
      makeSnapshot({
        snapshotId: 'snap_b1',
        releaseId: 'rel_b1',
        priceAtRelease: 100,
        priceAt15m: 100.5, // bullish
      }),
      makeSnapshot({
        snapshotId: 'snap_b2',
        releaseId: 'rel_b2',
        priceAtRelease: 100,
        priceAt15m: 100.5, // bullish (majority class: 2/3)
      }),
      makeSnapshot({
        snapshotId: 'snap_b3',
        releaseId: 'rel_b3',
        priceAtRelease: 100,
        priceAt15m: 100.02, // neutral (1/3)
      }),
    ];

    const result = runHistoricalBacktest(
      {
        datasetId: 'baselines_test',
        releases,
        forecasts,
        marketSnapshots: snapshots,
      },
      {
        evaluationAsOfUtcMs: EVAL_AS_OF_MS,
        revisionPolicy: 'initial_release_only',
      },
    );

    // Economic error metrics: bias = mean(forecast - actual) = (1 + 3 + 0) / 3 = 4/3
    expect(result.economicMetrics.mae).toBeCloseTo(4 / 3, 10);
    expect(result.economicMetrics.rmse).toBeCloseTo(
      Math.sqrt((1 + 9 + 0) / 3),
      10,
    );
    expect(result.economicMetrics.medianAbsoluteError).toBe(1);
    expect(result.economicMetrics.meanBias).toBeCloseTo(4 / 3, 10);

    // USD baselines on 15m (actual: bullish, bullish, neutral)
    const b15m = result.baselinesByHorizon['15m'];
    expect(b15m.alwaysNeutralUsd.available).toBe(true);
    expect(b15m.alwaysNeutralUsd.predictedClass).toBe('neutral');
    expect(b15m.alwaysNeutralUsd.hitRate).toBeCloseTo(1 / 3, 10);

    expect(b15m.majorityClassUsd.available).toBe(true);
    expect(b15m.majorityClassUsd.predictedClass).toBe('bullish');
    expect(b15m.majorityClassUsd.tieBroken).toBe(false);
    expect(b15m.majorityClassUsd.hitRate).toBeCloseTo(2 / 3, 10);

    // Random-walk economic baseline: errors (prev - actual) = [0, -2, +4]
    const rw = result.randomWalkEconomicBaseline;
    expect(rw.available).toBe(true);
    expect(rw.sampleSize).toBe(3);
    expect(rw.exactHitCount).toBe(1);
    expect(rw.exactHitRate).toBeCloseTo(1 / 3, 10);
    expect(rw.mae).toBeCloseTo(2, 10);
    expect(rw.rmse).toBeCloseTo(Math.sqrt(20 / 3), 10);
    expect(rw.medianAbsoluteError).toBe(2);
    expect(rw.meanBias).toBeCloseTo(2 / 3, 10);

    // When previousPeriodValue is missing on all releases, random-walk baseline must be unavailable
    const noPrevResult = runHistoricalBacktest(
      {
        datasetId: 'no_prev',
        releases: [makeRelease({ previousPeriodValue: null })],
        forecasts: [makeForecast()],
        marketSnapshots: [makeSnapshot()],
      },
      {
        evaluationAsOfUtcMs: EVAL_AS_OF_MS,
        revisionPolicy: 'initial_release_only',
      },
    );
    expect(noPrevResult.randomWalkEconomicBaseline.available).toBe(false);
    expect(noPrevResult.randomWalkEconomicBaseline.unavailableReason).toBe(
      'missing_previous_period_values',
    );
    expect(noPrevResult.randomWalkEconomicBaseline.mae).toBeNull();
  });

  it('8. computes exact 3x3 confusion matrix, precision, recall, F1, macro F1, and balanced accuracy', () => {
    const metrics = computeClassificationMetrics([
      { actual: 'bullish', predicted: 'bullish' },
      { actual: 'bullish', predicted: 'bullish' },
      { actual: 'bullish', predicted: 'neutral' },
      { actual: 'bearish', predicted: 'bearish' },
      { actual: 'bearish', predicted: 'bullish' },
      { actual: 'neutral', predicted: 'neutral' },
    ]);

    expect(metrics.confusionMatrix.orientation).toBe(
      'actual_row_predicted_col',
    );
    expect(metrics.confusionMatrix.totalCount).toBe(6);
    expect(metrics.confusionMatrix.byActualAndPredicted.bullish).toEqual({
      bullish: 2,
      bearish: 0,
      neutral: 1,
    });
    expect(metrics.confusionMatrix.byActualAndPredicted.bearish).toEqual({
      bullish: 1,
      bearish: 1,
      neutral: 0,
    });
    expect(metrics.confusionMatrix.byActualAndPredicted.neutral).toEqual({
      bullish: 0,
      bearish: 0,
      neutral: 1,
    });

    // bullish: tp=2, fp=1, fn=1 -> P=2/3, R=2/3, F1=2/3
    expect(metrics.perClass.bullish.precision).toBeCloseTo(2 / 3, 10);
    expect(metrics.perClass.bullish.recall).toBeCloseTo(2 / 3, 10);
    expect(metrics.perClass.bullish.f1).toBeCloseTo(2 / 3, 10);

    // bearish: tp=1, fp=0, fn=1 -> P=1, R=0.5, F1=2/3
    expect(metrics.perClass.bearish.precision).toBe(1);
    expect(metrics.perClass.bearish.recall).toBe(0.5);
    expect(metrics.perClass.bearish.f1).toBeCloseTo(2 / 3, 10);

    // neutral: tp=1, fp=1, fn=0 -> P=0.5, R=1, F1=2/3
    expect(metrics.perClass.neutral.precision).toBe(0.5);
    expect(metrics.perClass.neutral.recall).toBe(1);
    expect(metrics.perClass.neutral.f1).toBeCloseTo(2 / 3, 10);

    expect(metrics.macroF1).toBeCloseTo(2 / 3, 10);
    expect(metrics.balancedAccuracy).toBeCloseTo((2 / 3 + 0.5 + 1) / 3, 10);

    // Never-predicted class with support > 0 gets F1 = 0 (not ignored)
    const missedClass = computeClassificationMetrics([
      { actual: 'bullish', predicted: 'bullish' },
      { actual: 'bearish', predicted: 'bullish' },
    ]);
    expect(missedClass.perClass.bearish.precision).toBeNull();
    expect(missedClass.perClass.bearish.recall).toBe(0);
    expect(missedClass.perClass.bearish.f1).toBe(0);
    expect(missedClass.perClass.neutral.f1).toBeNull();
    expect(missedClass.macroF1).toBeCloseTo(((2 / 3) + 0) / 2, 10);
  });

  it('9. computes accurate Wilson 95% confidence intervals', () => {
    expect(computeWilsonConfidenceInterval(0, 0)).toBeNull();

    const zeroHit = computeWilsonConfidenceInterval(0, 10)!;
    expect(zeroHit.confidenceLevel).toBe(0.95);
    expect(zeroHit.zScore).toBe(WILSON_95_Z_SCORE);
    expect(zeroHit.lower).toBe(0);
    expect(zeroHit.upper).toBeGreaterThan(0.2);
    expect(zeroHit.upper).toBeLessThan(0.35);

    const allHit = computeWilsonConfidenceInterval(10, 10)!;
    expect(allHit.upper).toBe(1);
    expect(allHit.lower).toBeGreaterThan(0.65);

    const ciSmall = computeWilsonConfidenceInterval(15, 20)!;
    const ciLarge = computeWilsonConfidenceInterval(150, 200)!;
    expect(ciSmall.lower).toBeCloseTo(0.5313, 3);
    expect(ciSmall.upper).toBeCloseTo(0.8881, 3);
    expect(ciLarge.upper - ciLarge.lower).toBeLessThan(
      ciSmall.upper - ciSmall.lower,
    );
  });

  it('10. emits sample-size warnings whenever N < 30 and clears them at N >= 30', () => {
    const buildBatch = (count: number): BacktestDatasetInput => {
      const releases: HistoricalReleaseRecord[] = [];
      const forecasts: HistoricalForecastInput[] = [];
      const snapshots: HistoricalMarketReactionPrices[] = [];
      for (let i = 0; i < count; i += 1) {
        const ts = BASE_MS - (count - i) * 30 * 24 * HOUR;
        const releaseId = `rel_n_${String(i).padStart(3, '0')}`;
        releases.push(
          makeRelease({
            releaseId,
            referencePeriod: `2024-${String((i % 12) + 1).padStart(2, '0')}`,
            scheduledReleaseUtcMs: ts,
            sourcePublishedUtcMs: ts,
            revision: {
              revisionNumber: 0,
              vintageStatus: 'first_release',
              revisedFromValue: null,
              sourcePublishedUtcMs: ts,
              sourceName: 'BLS',
              sourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
            },
          }),
        );
        forecasts.push(
          makeForecast({
            forecastId: `fc_n_${String(i).padStart(3, '0')}`,
            releaseId,
            referencePeriod: `2024-${String((i % 12) + 1).padStart(2, '0')}`,
            submittedAtUtcMs: ts - HOUR,
            informationCutoffUtcMs: ts - 2 * HOUR,
          }),
        );
        snapshots.push(
          makeSnapshot({
            snapshotId: `snap_n_${String(i).padStart(3, '0')}`,
            releaseId,
            releaseTimestampUtcMs: ts,
            collectedAtUtcMs: ts + 5 * HOUR,
          }),
        );
      }
      return { datasetId: `n_${count}`, releases, forecasts, marketSnapshots: snapshots };
    };

    const run29 = runHistoricalBacktest(buildBatch(29), {
      evaluationAsOfUtcMs: EVAL_AS_OF_MS,
      revisionPolicy: 'initial_release_only',
    });
    expect(run29.minSampleSize).toBe(DEFAULT_MIN_SAMPLE_SIZE);
    expect(run29.economicMetrics.sampleSizeWarning?.isInsufficient).toBe(true);
    expect(
      run29.usdMetricsByHorizon['15m'].sampleSizeWarning?.isInsufficient,
    ).toBe(true);
    expect(run29.sampleSizeWarnings.length).toBeGreaterThan(0);

    const run30 = runHistoricalBacktest(buildBatch(30), {
      evaluationAsOfUtcMs: EVAL_AS_OF_MS,
      revisionPolicy: 'initial_release_only',
    });
    expect(run30.economicMetrics.sampleSizeWarning).toBeNull();
    expect(run30.usdMetricsByHorizon['15m'].sampleSizeWarning).toBeNull();
    expect(run30.randomWalkEconomicBaseline.sampleSizeWarning).toBeNull();
    expect(run30.sampleSizeWarnings).toHaveLength(0);
  });

  it('11. produces bit-identical deterministic results across repeated runs and shuffled inputs regardless of Date.now()', () => {
    const r1 = makeRelease({ releaseId: 'rel_det_1', actualValue: 180 });
    const r2 = makeRelease({
      releaseId: 'rel_det_2',
      scheduledReleaseUtcMs: BASE_MS + 2 * HOUR,
      sourcePublishedUtcMs: BASE_MS + 2 * HOUR,
      actualValue: 220,
      revision: {
        revisionNumber: 0,
        vintageStatus: 'first_release',
        revisedFromValue: null,
        sourcePublishedUtcMs: BASE_MS + 2 * HOUR,
        sourceName: 'BLS',
        sourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
      },
    });
    const f1 = makeForecast({
      forecastId: 'fc_det_1',
      releaseId: 'rel_det_1',
      forecastValue: 180,
    });
    const f2 = makeForecast({
      forecastId: 'fc_det_2',
      releaseId: 'rel_det_2',
      submittedAtUtcMs: BASE_MS + HOUR,
      informationCutoffUtcMs: BASE_MS + 30 * MIN,
      forecastValue: 210,
      usdDirectionPrediction: 'neutral',
    });
    const s1 = makeSnapshot({ snapshotId: 'snap_det_1', releaseId: 'rel_det_1' });
    const s2 = makeSnapshot({
      snapshotId: 'snap_det_2',
      releaseId: 'rel_det_2',
      releaseTimestampUtcMs: BASE_MS + 2 * HOUR,
      collectedAtUtcMs: BASE_MS + 7 * HOUR,
    });

    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
    const runA = runHistoricalBacktest(
      {
        datasetId: 'det_run',
        releases: [r1, r2],
        forecasts: [f1, f2],
        marketSnapshots: [s1, s2],
      },
      {
        evaluationAsOfUtcMs: EVAL_AS_OF_MS,
        revisionPolicy: 'initial_release_only',
      },
    );
    nowSpy.mockReturnValue(1_999_999_999_999);
    const runB = runHistoricalBacktest(
      {
        datasetId: 'det_run',
        releases: [r2, r1],
        forecasts: [f2, f1],
        marketSnapshots: [s2, s1],
      },
      {
        evaluationAsOfUtcMs: EVAL_AS_OF_MS,
        revisionPolicy: 'initial_release_only',
      },
    );
    nowSpy.mockRestore();

    expect(runA).toEqual(runB);
  });

  it('12. has zero Firestore, network, or Date.now() dependencies', () => {
    const typesSrc = readFileSync(
      resolve('src/types/backtest.ts'),
      'utf8',
    );
    const engineSrc = readFileSync(
      resolve('src/services/backtestEngine.ts'),
      'utf8',
    );
    const combined = `${typesSrc}\n${engineSrc}`
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/[^\n]*/g, '');

    expect(combined).not.toMatch(/firebase\/firestore/);
    expect(combined).not.toMatch(/\bfetch\s*\(/);
    expect(combined).not.toMatch(/Date\.now\s*\(/);
    expect(combined).not.toMatch(/Math\.random\s*\(/);

    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('Network forbidden during backtest'));
    try {
      const result = runHistoricalBacktest(
        {
          datasetId: 'offline_check',
          releases: [makeRelease()],
          forecasts: [makeForecast()],
          marketSnapshots: [makeSnapshot()],
        },
        {
          evaluationAsOfUtcMs: EVAL_AS_OF_MS,
          revisionPolicy: 'initial_release_only',
        },
      );
      expect(result.ok).toBe(true);
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });
});

describe('Phase 5 Stage 1.1 — Targeted Integrity Hardening Regressions', () => {
  it('13. rejects conflicting release-level and revision-level sourcePublishedUtcMs timestamps', () => {
    const conflicting = makeRelease({
      releaseId: 'rel_pub_conflict',
      sourcePublishedUtcMs: BASE_MS,
      revision: {
        revisionNumber: 0,
        vintageStatus: 'first_release',
        revisedFromValue: null,
        sourcePublishedUtcMs: BASE_MS + 10 * MIN,
        sourceName: 'BLS',
        sourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
      },
    });
    const futureRevisionPubOnly = makeRelease({
      releaseId: 'rel_future_rev_pub',
      sourcePublishedUtcMs: null,
      revision: {
        revisionNumber: 0,
        vintageStatus: 'first_release',
        revisedFromValue: null,
        sourcePublishedUtcMs: EVAL_AS_OF_MS + HOUR,
        sourceName: 'BLS',
        sourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
      },
    });

    const result = runHistoricalBacktest(
      {
        datasetId: 'pub_conflict',
        releases: [conflicting, futureRevisionPubOnly],
        forecasts: [],
        marketSnapshots: [],
      },
      {
        evaluationAsOfUtcMs: EVAL_AS_OF_MS,
        revisionPolicy: 'initial_release_only',
      },
    );

    expect(result.ok).toBe(false);
    expect(
      result.rejectedRecords.some(
        (r) =>
          r.entityId === 'rel_pub_conflict__rev0' &&
          r.code === 'invalid_release_timestamp',
      ),
    ).toBe(true);
    expect(
      result.rejectedRecords.some(
        (r) =>
          r.entityId === 'rel_future_rev_pub__rev0' &&
          r.code === 'future_release_after_evaluation',
      ),
    ).toBe(true);
  });

  it('14. rejects matched market snapshots with mismatched indicatorId instead of silently counting them as missing', () => {
    const result = runHistoricalBacktest(
      {
        datasetId: 'snap_ind_mismatch',
        releases: [makeRelease()],
        forecasts: [makeForecast()],
        marketSnapshots: [
          makeSnapshot({
            snapshotId: 'snap_wrong_indicator',
            indicatorId: 'usd-cpi-headline',
          }),
        ],
      },
      {
        evaluationAsOfUtcMs: EVAL_AS_OF_MS,
        revisionPolicy: 'initial_release_only',
      },
    );

    expect(result.ok).toBe(false);
    expect(
      result.rejectedRecords.some(
        (r) =>
          r.entityType === 'market_snapshot' &&
          r.entityId === 'snap_wrong_indicator' &&
          r.code === 'indicator_mismatch',
      ),
    ).toBe(true);
    expect(result.missingDataCounts.missingMarketSnapshots).toBe(0);
    expect(result.usdMetricsByHorizon['15m'].resolvedCount).toBe(0);
  });

  it('15. enforces indicatorId and referencePeriod consistency across revisions of the same release', () => {
    const rev0 = makeRelease({
      releaseId: 'rel_cross_rev',
      indicatorId: 'usd-nfp',
      referencePeriod: '2026-01',
    });
    const badIndicatorRev1 = makeRelease({
      releaseId: 'rel_cross_rev',
      indicatorId: 'usd-unrate',
      referencePeriod: '2026-01',
      sourcePublishedUtcMs: BASE_MS + 30 * 24 * HOUR,
      revision: {
        revisionNumber: 1,
        vintageStatus: 'revised',
        revisedFromValue: 200,
        sourcePublishedUtcMs: BASE_MS + 30 * 24 * HOUR,
        sourceName: 'BLS',
        sourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
      },
    });
    const badPeriodRev2 = makeRelease({
      releaseId: 'rel_cross_rev',
      indicatorId: 'usd-nfp',
      referencePeriod: '2026-02',
      sourcePublishedUtcMs: BASE_MS + 60 * 24 * HOUR,
      revision: {
        revisionNumber: 2,
        vintageStatus: 'revised',
        revisedFromValue: 200,
        sourcePublishedUtcMs: BASE_MS + 60 * 24 * HOUR,
        sourceName: 'BLS',
        sourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
      },
    });

    const result = runHistoricalBacktest(
      {
        datasetId: 'cross_rev_mismatch',
        releases: [badPeriodRev2, badIndicatorRev1, rev0], // shuffled order
        forecasts: [],
        marketSnapshots: [],
      },
      {
        evaluationAsOfUtcMs: BASE_MS + 90 * 24 * HOUR,
        revisionPolicy: 'latest_revision',
      },
    );

    expect(result.ok).toBe(false);
    expect(
      result.rejectedRecords.some(
        (r) =>
          r.entityId === 'rel_cross_rev__rev1' &&
          r.code === 'indicator_mismatch',
      ),
    ).toBe(true);
    expect(
      result.rejectedRecords.some(
        (r) =>
          r.entityId === 'rel_cross_rev__rev2' &&
          r.code === 'reference_period_mismatch',
      ),
    ).toBe(true);
  });

  it('16. validates snapshot releaseTimestampUtcMs against release anchor and rejects collectedAtUtcMs < releaseTimestampUtcMs', () => {
    const result = runHistoricalBacktest(
      {
        datasetId: 'snap_ts_inconsistent',
        releases: [
          makeRelease({ releaseId: 'rel_anchor_a' }),
          makeRelease({ releaseId: 'rel_anchor_b' }),
        ],
        forecasts: [],
        marketSnapshots: [
          makeSnapshot({
            snapshotId: 'snap_bad_anchor',
            releaseId: 'rel_anchor_a',
            releaseTimestampUtcMs: BASE_MS + 5 * MIN, // shifted 5m from anchor
            collectedAtUtcMs: BASE_MS + HOUR,
          }),
          makeSnapshot({
            snapshotId: 'snap_early_collected',
            releaseId: 'rel_anchor_b',
            releaseTimestampUtcMs: BASE_MS,
            collectedAtUtcMs: BASE_MS - MIN, // earlier than release
          }),
        ],
      },
      {
        evaluationAsOfUtcMs: EVAL_AS_OF_MS,
        revisionPolicy: 'initial_release_only',
      },
    );

    expect(result.ok).toBe(false);
    expect(
      result.rejectedRecords.filter(
        (r) =>
          r.entityType === 'market_snapshot' &&
          r.code === 'invalid_snapshot_timestamp',
      ),
    ).toHaveLength(2);
  });

  it('17. deduplicates release-level and snapshot-level missing-data counts across multiple owners and multiple pairs', () => {
    const relMissing = makeRelease({
      releaseId: 'rel_multi_missing',
      actualValue: null,
      releaseStatus: 'missing',
      previousPeriodValue: null,
      consensusValue: null,
    });
    const relValid = makeRelease({
      releaseId: 'rel_multi_valid',
      actualValue: 200,
      previousPeriodValue: 190,
      consensusValue: 195,
    });

    const result = runHistoricalBacktest(
      {
        datasetId: 'multi_owner_pair',
        releases: [relMissing, relValid],
        forecasts: [
          // Owner 1 submits 2 pairs on relMissing (no snapshots exist)
          makeForecast({
            forecastId: 'fc_o1_usd_jpy',
            ownerId: 'owner_alpha',
            releaseId: 'rel_multi_missing',
            usdPairScope: 'USDJPY',
            forecastValue: null,
          }),
          makeForecast({
            forecastId: 'fc_o1_eur_usd',
            ownerId: 'owner_alpha',
            releaseId: 'rel_multi_missing',
            usdPairScope: 'EURUSD',
            forecastValue: 200,
          }),
          // Owner 2 submits same (relMissing, USDJPY) pair
          makeForecast({
            forecastId: 'fc_o2_usd_jpy',
            ownerId: 'owner_beta',
            releaseId: 'rel_multi_missing',
            usdPairScope: 'USDJPY',
            forecastValue: null,
          }),
          // Both owners forecast relValid on USDJPY (1 snapshot with null 30m)
          makeForecast({
            forecastId: 'fc_o1_valid',
            ownerId: 'owner_alpha',
            releaseId: 'rel_multi_valid',
            usdPairScope: 'USDJPY',
            forecastValue: 200,
          }),
          makeForecast({
            forecastId: 'fc_o2_valid',
            ownerId: 'owner_beta',
            releaseId: 'rel_multi_valid',
            usdPairScope: 'USDJPY',
            forecastValue: 195,
          }),
        ],
        marketSnapshots: [
          makeSnapshot({
            snapshotId: 'snap_valid_jpy',
            releaseId: 'rel_multi_valid',
            pairSymbol: 'USDJPY',
            priceAt30m: null,
          }),
        ],
      },
      {
        evaluationAsOfUtcMs: EVAL_AS_OF_MS,
        revisionPolicy: 'initial_release_only',
      },
    );

    expect(result.ok).toBe(true);
    // Release-level missing counts must count rel_multi_missing ONLY ONCE
    expect(result.missingDataCounts.missingActualValues).toBe(1);
    expect(result.missingDataCounts.missingPreviousPeriodValues).toBe(1);
    expect(result.missingDataCounts.missingConsensusValues).toBe(1);
    // Forecast-level missing forecast count counts each missing forecast (2 of 5)
    expect(result.missingDataCounts.missingForecastValues).toBe(2);
    // Snapshot-level missing count deduplicates (rel_multi_missing, USDJPY) + (rel_multi_missing, EURUSD) = 2
    expect(result.missingDataCounts.missingMarketSnapshots).toBe(2);
    expect(result.missingDataCounts.missingHorizonPricesByHorizon['30m']).toBe(
      1,
    );
    // Multi-owner F-03 buckets remain isolated per ownerUid
    const ownerAlphaBucket = result.scoringEngineBuckets.find(
      (b) =>
        b.ownerUid === 'owner_alpha' &&
        b.indicatorScope === 'ALL_USD' &&
        b.metricScope === 'economic_forecast',
    );
    const ownerBetaBucket = result.scoringEngineBuckets.find(
      (b) =>
        b.ownerUid === 'owner_beta' &&
        b.indicatorScope === 'ALL_USD' &&
        b.metricScope === 'economic_forecast',
    );
    expect(ownerAlphaBucket?.correctCount).toBe(1);
    expect(ownerBetaBucket?.incorrectCount).toBe(1);
  });

  it('18. rejects invalid config.minSampleSize values (0, negative, float, NaN, Infinity)', () => {
    const invalidValues = [0, -5, 1.5, Number.NaN, Number.POSITIVE_INFINITY];
    for (const badSize of invalidValues) {
      const result = runHistoricalBacktest(
        {
          datasetId: 'bad_min_sample',
          releases: [makeRelease()],
          forecasts: [makeForecast()],
          marketSnapshots: [makeSnapshot()],
        },
        {
          evaluationAsOfUtcMs: EVAL_AS_OF_MS,
          revisionPolicy: 'initial_release_only',
          minSampleSize: badSize,
        },
      );
      expect(result.ok).toBe(false);
      expect(result.rejectedRecords).toHaveLength(1);
      expect(result.rejectedRecords[0].code).toBe('invalid_numeric_value');
      expect(result.rejectedRecords[0].entityType).toBe('config');
      expect(result.evaluatedRecords).toHaveLength(0);
    }
  });

  it('19. produces bit-identical rejectedRecords and retained records across shuffled duplicate inputs', () => {
    const relValid = makeRelease({
      releaseId: 'rel_dup',
      sourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
    });
    const relInvalidSameId = makeRelease({
      releaseId: 'rel_dup',
      sourceUrl: null,
      revision: {
        revisionNumber: 0,
        vintageStatus: 'first_release',
        revisedFromValue: null,
        sourcePublishedUtcMs: BASE_MS,
        sourceName: 'BLS',
        sourceUrl: null,
      },
    });
    const snapValid = makeSnapshot({
      snapshotId: 'snap_dup',
      releaseId: 'rel_dup',
      priceAtRelease: 150,
    });
    const snapInvalidSameId = makeSnapshot({
      snapshotId: 'snap_dup',
      releaseId: 'rel_dup',
      priceAtRelease: 0,
    });
    const fcValid = makeForecast({
      forecastId: 'fc_dup',
      releaseId: 'rel_dup',
      forecastValue: 200,
    });
    const fcInvalidSameId = makeForecast({
      forecastId: 'fc_dup',
      releaseId: 'rel_dup',
      forecastRangeLow: 300,
      forecastRangeHigh: 100,
    });

    const runOrderA = runHistoricalBacktest(
      {
        datasetId: 'dup_order',
        releases: [relValid, relInvalidSameId],
        forecasts: [fcValid, fcInvalidSameId],
        marketSnapshots: [snapValid, snapInvalidSameId],
      },
      {
        evaluationAsOfUtcMs: EVAL_AS_OF_MS,
        revisionPolicy: 'initial_release_only',
      },
    );
    const runOrderB = runHistoricalBacktest(
      {
        datasetId: 'dup_order',
        releases: [relInvalidSameId, relValid],
        forecasts: [fcInvalidSameId, fcValid],
        marketSnapshots: [snapInvalidSameId, snapValid],
      },
      {
        evaluationAsOfUtcMs: EVAL_AS_OF_MS,
        revisionPolicy: 'initial_release_only',
      },
    );

    expect(runOrderA).toEqual(runOrderB);
    expect(runOrderA.ok).toBe(false);
    expect(runOrderA.rejectedRecords.length).toBeGreaterThanOrEqual(3);
  });

  it('20. excludes pending (scheduled) releases from random-walk baseline even with stray actualValue', () => {
    const scheduledWithStrayActual = makeRelease({
      releaseId: 'rel_pending_rw',
      releaseStatus: 'scheduled',
      actualValue: 200, // stray value must stay pending per F-02
      previousPeriodValue: 200,
      sourcePublishedUtcMs: null,
      revision: {
        revisionNumber: 0,
        vintageStatus: 'first_release',
        revisedFromValue: null,
        sourcePublishedUtcMs: null,
        sourceName: 'BLS',
        sourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
      },
    });
    const releasedRow = makeRelease({
      releaseId: 'rel_released_rw',
      releaseStatus: 'released',
      actualValue: 210,
      previousPeriodValue: 200,
    });

    const result = runHistoricalBacktest(
      {
        datasetId: 'pending_rw_exclusion',
        releases: [scheduledWithStrayActual, releasedRow],
        forecasts: [
          makeForecast({
            forecastId: 'fc_pending_rw',
            releaseId: 'rel_pending_rw',
            forecastValue: 200,
          }),
          makeForecast({
            forecastId: 'fc_released_rw',
            releaseId: 'rel_released_rw',
            forecastValue: 210,
          }),
        ],
        marketSnapshots: [],
      },
      {
        evaluationAsOfUtcMs: EVAL_AS_OF_MS,
        revisionPolicy: 'initial_release_only',
      },
    );

    expect(result.ok).toBe(true);
    expect(result.economicMetrics.pendingCount).toBe(1);
    expect(result.randomWalkEconomicBaseline.available).toBe(true);
    // Only rel_released_rw (err = -10, miss) is counted; rel_pending_rw is excluded
    expect(result.randomWalkEconomicBaseline.sampleSize).toBe(1);
    expect(result.randomWalkEconomicBaseline.exactHitCount).toBe(0);
    expect(result.randomWalkEconomicBaseline.mae).toBe(10);
    expect(result.randomWalkEconomicBaseline.meanBias).toBe(-10);
  });

  it('21. preserves exact canonical F-01 IEEE 754 boundary parity on EURUSD 1.1 -> 1.09945 and USDJPY 151.2 -> 151.2756', () => {
    const eurRel = makeRelease({
      releaseId: 'rel_f01_eur',
      indicatorId: 'usd-nfp',
    });
    const jpyRel = makeRelease({
      releaseId: 'rel_f01_jpy',
      indicatorId: 'usd-nfp',
    });

    const result = runHistoricalBacktest(
      {
        datasetId: 'f01_ieee754_parity',
        releases: [eurRel, jpyRel],
        forecasts: [
          makeForecast({
            forecastId: 'fc_f01_eur',
            releaseId: 'rel_f01_eur',
            usdPairScope: 'EURUSD',
            usdDirectionPrediction: 'neutral',
          }),
          makeForecast({
            forecastId: 'fc_f01_jpy',
            releaseId: 'rel_f01_jpy',
            usdPairScope: 'USDJPY',
            usdDirectionPrediction: 'neutral',
          }),
        ],
        marketSnapshots: [
          makeSnapshot({
            snapshotId: 'snap_f01_eur',
            releaseId: 'rel_f01_eur',
            pairSymbol: 'EURUSD',
            priceAtRelease: 1.1,
            priceAt15m: 1.09945,
          }),
          makeSnapshot({
            snapshotId: 'snap_f01_jpy',
            releaseId: 'rel_f01_jpy',
            pairSymbol: 'USDJPY',
            priceAtRelease: 151.2,
            priceAt15m: 151.2756,
          }),
        ],
      },
      {
        evaluationAsOfUtcMs: EVAL_AS_OF_MS,
        revisionPolicy: 'initial_release_only',
      },
    );

    expect(result.ok).toBe(true);

    const btEur15m = result.evaluatedRecords.find(
      (r) => r.forecastId === 'fc_f01_eur' && r.horizon === '15m',
    )!;
    const directEur15m = scoreUsdMarketReaction({
      lockState: 'locked',
      usdDirectionPrediction: 'neutral',
      pairSymbol: 'EURUSD',
      horizon: '15m',
      releaseTimestampUtcMs: BASE_MS,
      evaluationAsOfUtcMs: EVAL_AS_OF_MS,
      priceAtRelease: 1.1,
      priceAtHorizon: 1.09945,
    });
    expect(btEur15m.usdEffectiveChangePct).toBe(
      directEur15m.usdEffectiveChangePct,
    );
    expect(btEur15m.observedUsdDirection).toBe(
      directEur15m.observedUsdDirection,
    );
    expect(btEur15m.usdReactionOutcome).toBe(directEur15m.outcome);
    expect(btEur15m.observedUsdDirection).toBe('bullish');

    const btJpy15m = result.evaluatedRecords.find(
      (r) => r.forecastId === 'fc_f01_jpy' && r.horizon === '15m',
    )!;
    const directJpy15m = scoreUsdMarketReaction({
      lockState: 'locked',
      usdDirectionPrediction: 'neutral',
      pairSymbol: 'USDJPY',
      horizon: '15m',
      releaseTimestampUtcMs: BASE_MS,
      evaluationAsOfUtcMs: EVAL_AS_OF_MS,
      priceAtRelease: 151.2,
      priceAtHorizon: 151.2756,
    });
    expect(btJpy15m.usdEffectiveChangePct).toBe(
      directJpy15m.usdEffectiveChangePct,
    );
    expect(btJpy15m.observedUsdDirection).toBe(
      directJpy15m.observedUsdDirection,
    );
    expect(btJpy15m.usdReactionOutcome).toBe(directJpy15m.outcome);
    expect(btJpy15m.observedUsdDirection).toBe('bullish');
  });
});

