import { describe, expect, it } from 'vitest';
import type {
  AccuracySummaryDoc,
  EvaluationRecordDoc,
  MarketSnapshotDoc,
  PreReleaseForecastDoc,
  UserProfileDoc,
} from '../../types/macro';
import {
  aggregateAccuracySummaries,
  aggregateAccuracySummariesWithDiagnostics,
  buildAccuracySummaryId,
  buildRevisionAwareEvaluationId,
  compareCachedSummariesToLive,
  DEFAULT_USD_NEUTRAL_DEADBAND_PCT,
  extractSnapshotPriceForHorizon,
  parseRevisionAwareEvaluationId,
  resolveRevisionNumber,
  scoreEconomicForecast,
  scoreUsdMarketReaction,
  selectDeduplicatedRecords,
  selectDeduplicatedRecordsWithDiagnostics,
  USD_REACTION_HORIZON_MS,
} from '../forecastScoringEngine';

const RELEASE_UTC_MS = Date.UTC(2026, 10, 6, 13, 30, 0); // 2026-11-06T13:30:00Z

describe('forecastScoringEngine — Domain Contracts & Pure Scoring', () => {
  describe('Firestore contract type parity', () => {
    it('supports all required schema fields on UserProfileDoc, PreReleaseForecastDoc, MarketSnapshotDoc, EvaluationRecordDoc, and AccuracySummaryDoc', () => {
      const mockTs = { toMillis: () => RELEASE_UTC_MS } as unknown as PreReleaseForecastDoc['createdAt'];

      const profile: UserProfileDoc = {
        uid: 'user_1',
        email: 'researcher@example.com',
        displayName: 'Macro Researcher',
        createdAt: mockTs,
        updatedAt: mockTs,
      };
      const forecast: PreReleaseForecastDoc = {
        id: 'user_1__usd-nfp__2026-11',
        ownerUid: 'user_1',
        indicatorId: 'usd-nfp',
        releaseId: 'usd-nfp__2026-11',
        referencePeriod: '2026-11',
        forecastValue: 205,
        forecastRangeLow: 185,
        forecastRangeHigh: 225,
        economicBias: 'above_consensus',
        usdDirectionPrediction: 'bullish',
        usdPairScope: 'DXY',
        confidenceNote: 'Claims supportive.',
        lockState: 'locked',
        createdAt: mockTs,
        updatedAt: mockTs,
        lockedAt: mockTs,
      };
      const snapshot: MarketSnapshotDoc = {
        id: 'usd-nfp__2026-11__DXY',
        ownerUid: null,
        releaseId: 'usd-nfp__2026-11',
        indicatorId: 'usd-nfp',
        pairSymbol: 'DXY',
        verificationStatus: 'admin_verified',
        sourceName: 'Verified Reference Feed',
        sourceUrl: 'https://example.org/dxy',
        releaseTimestampUtc: mockTs,
        collectedUtc: mockTs,
        priceAtRelease: 104.25,
        priceAt15m: 104.62,
        priceAt30m: 104.7,
        priceAt1h: 104.58,
        priceAt4h: 104.81,
        createdAt: mockTs,
        updatedAt: mockTs,
      };
      const evalDoc: EvaluationRecordDoc = {
        id: 'user_1__usd-nfp__2026-11__rev0__15m',
        ownerUid: 'user_1',
        forecastId: forecast.id,
        releaseId: 'usd-nfp__2026-11',
        snapshotSource: 'shared',
        snapshotId: snapshot.id,
        indicatorId: 'usd-nfp',
        evaluationHorizon: '15m',
        economicOutcome: 'correct',
        usdReactionOutcome: 'correct',
        economicErrorAmount: 10,
        usdHorizonChangePct: 0.3549,
        verificationTier: 'admin_verified',
        evaluationSource: 'admin_audit',
        evaluatedAt: mockTs,
        createdAt: mockTs,
        updatedAt: mockTs,
      };
      const summaryDoc: AccuracySummaryDoc = {
        id: 'verified__shared__usd-nfp__economic_forecast',
        ownerUid: null,
        indicatorScope: 'usd-nfp',
        metricScope: 'economic_forecast',
        verificationTier: 'admin_verified',
        totalEvaluated: 1,
        correctCount: 1,
        incorrectCount: 0,
        inconclusiveCount: 0,
        accuracyRate: 1,
        lastComputedUtc: mockTs,
        updatedAt: mockTs,
      };

      expect(profile.uid).toBe('user_1');
      expect(forecast.lockState).toBe('locked');
      expect(snapshot.verificationStatus).toBe('admin_verified');
      expect(evalDoc.evaluationHorizon).toBe('15m');
      expect(summaryDoc.accuracyRate).toBe(1);
    });
  });

  describe('Point and range economic forecast scoring', () => {
    it('scores point forecasts using exact match and explicit positive tolerance', () => {
      const exactHit = scoreEconomicForecast({
        lockState: 'locked',
        forecastValue: 5.25,
        forecastRangeLow: null,
        forecastRangeHigh: null,
        actualValue: 5.25,
        releaseStatus: 'released',
      });
      expect(exactHit.outcome).toBe('correct');
      expect(exactHit.scoringModeUsed).toBe('point');
      expect(exactHit.economicErrorAmount).toBe(0);
      expect(exactHit.absoluteErrorAmount).toBe(0);

      const exactMiss = scoreEconomicForecast({
        lockState: 'locked',
        forecastValue: 205,
        forecastRangeLow: null,
        forecastRangeHigh: null,
        actualValue: 215,
        releaseStatus: 'released',
      });
      expect(exactMiss.outcome).toBe('incorrect');
      expect(exactMiss.economicErrorAmount).toBe(10);
      expect(exactMiss.absoluteErrorAmount).toBe(10);

      const toleranceBoundaryHit = scoreEconomicForecast(
        {
          lockState: 'locked',
          forecastValue: 205,
          forecastRangeLow: null,
          forecastRangeHigh: null,
          actualValue: 215,
          releaseStatus: 'released',
        },
        { mode: 'point', pointTolerance: 10 },
      );
      expect(toleranceBoundaryHit.outcome).toBe('correct');
      expect(toleranceBoundaryHit.appliedPointTolerance).toBe(10);
    });

    it('scores range forecasts inclusively at lower and upper bounds and strictly outside bounds', () => {
      const base = {
        lockState: 'locked' as const,
        forecastValue: 205,
        forecastRangeLow: 185,
        forecastRangeHigh: 225,
        releaseStatus: 'released' as const,
      };

      const lowEdge = scoreEconomicForecast({ ...base, actualValue: 185 });
      expect(lowEdge.outcome).toBe('correct');
      expect(lowEdge.scoringModeUsed).toBe('range');
      expect(lowEdge.rangeBoundaryDistance).toBe(0);
      expect(lowEdge.economicErrorAmount).toBe(-20);

      const highEdge = scoreEconomicForecast({ ...base, actualValue: 225 });
      expect(highEdge.outcome).toBe('correct');
      expect(highEdge.rangeBoundaryDistance).toBe(0);
      expect(highEdge.economicErrorAmount).toBe(20);

      const belowLow = scoreEconomicForecast({ ...base, actualValue: 184.9 });
      expect(belowLow.outcome).toBe('incorrect');
      expect(belowLow.rangeBoundaryDistance).toBeCloseTo(-0.1, 8);

      const aboveHigh = scoreEconomicForecast({ ...base, actualValue: 225.1 });
      expect(aboveHigh.outcome).toBe('incorrect');
      expect(aboveHigh.rangeBoundaryDistance).toBeCloseTo(0.1, 8);
    });

    it('supports pure range forecasts without point forecastValue while flagging Firestore rule compatibility', () => {
      const pureRangeHit = scoreEconomicForecast({
        lockState: 'locked',
        forecastValue: null,
        forecastRangeLow: 185,
        forecastRangeHigh: 225,
        actualValue: 200,
        releaseStatus: 'released',
      });
      expect(pureRangeHit.outcome).toBe('correct');
      expect(pureRangeHit.economicErrorAmount).toBeNull();
      expect(pureRangeHit.firestoreRulesPersistableAsScored).toBe(false);

      const strictRuleMode = scoreEconomicForecast(
        {
          lockState: 'locked',
          forecastValue: null,
          forecastRangeLow: 185,
          forecastRangeHigh: 225,
          actualValue: 200,
          releaseStatus: 'released',
        },
        { allowRangeWithoutPointValue: false },
      );
      expect(strictRuleMode.outcome).toBe('inconclusive');
      expect(strictRuleMode.reason).toBe('missing_forecast_value');
    });

    it('preserves valid numeric 0 forecasts, actuals, and range bounds without treating 0 as missing', () => {
      const zeroCpi = scoreEconomicForecast({
        lockState: 'locked',
        forecastValue: 0,
        forecastRangeLow: -0.1,
        forecastRangeHigh: 0.1,
        actualValue: 0,
        releaseStatus: 'released',
      });
      expect(zeroCpi.outcome).toBe('correct');
      expect(zeroCpi.economicErrorAmount).toBe(0);
      expect(zeroCpi.absoluteErrorAmount).toBe(0);
      expect(zeroCpi.rangeBoundaryDistance).toBe(0);

      const zeroLowerBoundMiss = scoreEconomicForecast({
        lockState: 'locked',
        forecastValue: 0.1,
        forecastRangeLow: 0,
        forecastRangeHigh: 0.2,
        actualValue: 0,
        releaseStatus: 'released',
      });
      expect(zeroLowerBoundMiss.outcome).toBe('correct');
      expect(zeroLowerBoundMiss.economicErrorAmount).toBe(-0.1);
    });

    it('keeps pending scheduled releases pending and missing actual/forecast/draft records inconclusive', () => {
      const pendingScheduled = scoreEconomicForecast({
        lockState: 'locked',
        forecastValue: 205,
        forecastRangeLow: 185,
        forecastRangeHigh: 225,
        actualValue: null,
        releaseStatus: 'scheduled',
      });
      expect(pendingScheduled.outcome).toBe('pending');
      expect(pendingScheduled.economicErrorAmount).toBeNull();

      const missingActual = scoreEconomicForecast({
        lockState: 'locked',
        forecastValue: 0,
        forecastRangeLow: null,
        forecastRangeHigh: null,
        actualValue: null,
        releaseStatus: 'missing',
      });
      expect(missingActual.outcome).toBe('inconclusive');
      expect(missingActual.reason).toBe('missing_actual_value');
      expect(missingActual.economicErrorAmount).toBeNull();

      const missingForecast = scoreEconomicForecast({
        lockState: 'locked',
        forecastValue: null,
        forecastRangeLow: null,
        forecastRangeHigh: null,
        actualValue: 0,
        releaseStatus: 'released',
      });
      expect(missingForecast.outcome).toBe('inconclusive');
      expect(missingForecast.reason).toBe('missing_forecast_value');
      expect(missingForecast.economicErrorAmount).toBeNull();

      const unlockedDraft = scoreEconomicForecast({
        lockState: 'draft',
        forecastValue: 215,
        forecastRangeLow: 200,
        forecastRangeHigh: 230,
        actualValue: 215,
        releaseStatus: 'released',
      });
      expect(unlockedDraft.outcome).toBe('inconclusive');
      expect(unlockedDraft.reason).toBe('forecast_not_locked');

      const invertedRange = scoreEconomicForecast({
        lockState: 'locked',
        forecastValue: 200,
        forecastRangeLow: 225,
        forecastRangeHigh: 185,
        actualValue: 205,
        releaseStatus: 'released',
      });
      expect(invertedRange.outcome).toBe('inconclusive');
      expect(invertedRange.reason).toBe('invalid_forecast_range');
    });

    it('enforces F-02 canonical parity for mode overrides, scheduled releases, near-exact decimals, float subtraction, and negative values', () => {
      // Explicit point mode overriding complete range => not persistable when disagreeing with range
      const pointOverridesRange = scoreEconomicForecast(
        {
          lockState: 'locked',
          forecastValue: 205,
          forecastRangeLow: 185,
          forecastRangeHigh: 225,
          actualValue: 215,
          releaseStatus: 'released',
        },
        { mode: 'point', pointTolerance: 0 },
      );
      expect(pointOverridesRange.outcome).toBe('incorrect');
      expect(pointOverridesRange.firestoreRulesPersistableAsScored).toBe(false);

      // Non-zero tolerance flipping point-only miss => not persistable in auto or point mode
      const nonZeroTolPoint = scoreEconomicForecast(
        {
          lockState: 'locked',
          forecastValue: 205,
          forecastRangeLow: null,
          forecastRangeHigh: null,
          actualValue: 215,
          releaseStatus: 'released',
        },
        { mode: 'point', pointTolerance: 10 },
      );
      expect(nonZeroTolPoint.outcome).toBe('correct');
      expect(nonZeroTolPoint.firestoreRulesPersistableAsScored).toBe(false);

      const nonZeroTolAuto = scoreEconomicForecast(
        {
          lockState: 'locked',
          forecastValue: 205,
          forecastRangeLow: null,
          forecastRangeHigh: null,
          actualValue: 215,
          releaseStatus: 'released',
        },
        { mode: 'auto', pointTolerance: 10 },
      );
      expect(nonZeroTolAuto.outcome).toBe('correct');
      expect(nonZeroTolAuto.firestoreRulesPersistableAsScored).toBe(false);

      // Explicit range mode on point-only forecast => not persistable
      const rangeOnPointOnly = scoreEconomicForecast(
        {
          lockState: 'locked',
          forecastValue: 205,
          forecastRangeLow: null,
          forecastRangeHigh: null,
          actualValue: 215,
          releaseStatus: 'released',
        },
        { mode: 'range' },
      );
      expect(rangeOnPointOnly.outcome).toBe('inconclusive');
      expect(rangeOnPointOnly.firestoreRulesPersistableAsScored).toBe(false);

      // Scheduled release with stray actualValue stays pending
      const scheduledWithStrayActual = scoreEconomicForecast({
        lockState: 'locked',
        forecastValue: 205,
        forecastRangeLow: 185,
        forecastRangeHigh: 225,
        actualValue: 215,
        releaseStatus: 'scheduled',
      });
      expect(scheduledWithStrayActual.outcome).toBe('pending');
      expect(scheduledWithStrayActual.economicErrorAmount).toBeNull();
      expect(scheduledWithStrayActual.firestoreRulesPersistableAsScored).toBe(false);

      // Near-exact decimal difference (0.1 vs 0.1000005) is strictly incorrect
      const nearExactMiss = scoreEconomicForecast({
        lockState: 'locked',
        forecastValue: 0.1,
        forecastRangeLow: null,
        forecastRangeHigh: null,
        actualValue: 0.1000005,
        releaseStatus: 'released',
      });
      expect(nearExactMiss.outcome).toBe('incorrect');
      expect(nearExactMiss.firestoreRulesPersistableAsScored).toBe(true);

      // Floating-point subtraction 0.3 - 0.1
      const floatSub = scoreEconomicForecast({
        lockState: 'locked',
        forecastValue: 0.1,
        forecastRangeLow: null,
        forecastRangeHigh: null,
        actualValue: 0.3,
        releaseStatus: 'released',
      });
      expect(floatSub.outcome).toBe('incorrect');
      expect(floatSub.economicErrorAmount).toBeCloseTo(0.2, 8);

      // Negative point & range values
      const negExact = scoreEconomicForecast({
        lockState: 'locked',
        forecastValue: -0.2,
        forecastRangeLow: null,
        forecastRangeHigh: null,
        actualValue: -0.2,
        releaseStatus: 'released',
      });
      expect(negExact.outcome).toBe('correct');
      expect(negExact.economicErrorAmount).toBe(0);

      const negRangeEdge = scoreEconomicForecast({
        lockState: 'locked',
        forecastValue: -0.2,
        forecastRangeLow: -0.3,
        forecastRangeHigh: -0.1,
        actualValue: -0.1,
        releaseStatus: 'revised',
      });
      expect(negRangeEdge.outcome).toBe('correct');
      expect(negRangeEdge.economicErrorAmount).toBeCloseTo(0.1, 8);
    });
  });

  describe('USD market reaction scoring across 15m, 30m, 1h, and 4h horizons', () => {
    const snapshotPrices = {
      priceAtRelease: 100,
      priceAt15m: 100.35, // +0.35% (bullish USD)
      priceAt30m: 99.8, // -0.20% (bearish USD)
      priceAt1h: 100.05, // +0.05% (exactly at default neutral deadband)
      priceAt4h: 100.051, // +0.051% (strictly above neutral deadband => bullish USD)
    };

    it('scores bullish, bearish, and neutral classifications across all 4 horizons on DXY', () => {
      const elapsedAfter4h = RELEASE_UTC_MS + USD_REACTION_HORIZON_MS['4h'];

      const r15m = scoreUsdMarketReaction({
        lockState: 'locked',
        usdDirectionPrediction: 'bullish',
        pairSymbol: 'DXY',
        horizon: '15m',
        releaseTimestampUtcMs: RELEASE_UTC_MS,
        evaluationAsOfUtcMs: elapsedAfter4h,
        ...extractSnapshotPriceForHorizon(snapshotPrices, '15m'),
      });
      expect(r15m.outcome).toBe('correct');
      expect(r15m.observedUsdDirection).toBe('bullish');
      expect(r15m.usdHorizonChangePct).toBeCloseTo(0.35, 8);
      expect(r15m.appliedNeutralDeadbandPct).toBe(
        DEFAULT_USD_NEUTRAL_DEADBAND_PCT,
      );

      const r30m = scoreUsdMarketReaction({
        lockState: 'locked',
        usdDirectionPrediction: 'bearish',
        pairSymbol: 'DXY',
        horizon: '30m',
        releaseTimestampUtcMs: RELEASE_UTC_MS,
        evaluationAsOfUtcMs: elapsedAfter4h,
        ...extractSnapshotPriceForHorizon(snapshotPrices, '30m'),
      });
      expect(r30m.outcome).toBe('correct');
      expect(r30m.observedUsdDirection).toBe('bearish');
      expect(r30m.usdHorizonChangePct).toBeCloseTo(-0.2, 8);

      const r1hBoundaryNeutral = scoreUsdMarketReaction({
        lockState: 'locked',
        usdDirectionPrediction: 'neutral',
        pairSymbol: 'DXY',
        horizon: '1h',
        releaseTimestampUtcMs: RELEASE_UTC_MS,
        evaluationAsOfUtcMs: elapsedAfter4h,
        ...extractSnapshotPriceForHorizon(snapshotPrices, '1h'),
      });
      expect(r1hBoundaryNeutral.outcome).toBe('correct');
      expect(r1hBoundaryNeutral.observedUsdDirection).toBe('neutral');
      expect(r1hBoundaryNeutral.usdHorizonChangePct).toBeCloseTo(0.05, 8);

      const r4hAboveDeadband = scoreUsdMarketReaction({
        lockState: 'locked',
        usdDirectionPrediction: 'neutral',
        pairSymbol: 'DXY',
        horizon: '4h',
        releaseTimestampUtcMs: RELEASE_UTC_MS,
        evaluationAsOfUtcMs: elapsedAfter4h,
        ...extractSnapshotPriceForHorizon(snapshotPrices, '4h'),
      });
      expect(r4hAboveDeadband.outcome).toBe('incorrect');
      expect(r4hAboveDeadband.observedUsdDirection).toBe('bullish');
    });

    it('correctly inverts USD direction for USD-quote pairs like EURUSD while keeping raw pair change accurate', () => {
      const elapsedAfter15m = RELEASE_UTC_MS + USD_REACTION_HORIZON_MS['15m'];

      // EURUSD drops from 1.0800 to 1.0746 (-0.50%) => USD strengthened => bullish USD
      const eurusdDrop = scoreUsdMarketReaction({
        lockState: 'locked',
        usdDirectionPrediction: 'bullish',
        pairSymbol: 'EURUSD',
        horizon: '15m',
        releaseTimestampUtcMs: RELEASE_UTC_MS,
        evaluationAsOfUtcMs: elapsedAfter15m,
        priceAtRelease: 1.08,
        priceAtHorizon: 1.0746,
      });
      expect(eurusdDrop.outcome).toBe('correct');
      expect(eurusdDrop.observedUsdDirection).toBe('bullish');
      expect(eurusdDrop.usdHorizonChangePct).toBeCloseTo(-0.5, 8);
      expect(eurusdDrop.usdEffectiveChangePct).toBeCloseTo(0.5, 8);
      expect(eurusdDrop.appliedQuoteConvention).toBe('usd_weakens_with_price');
    });

    it('returns pending when a horizon has not elapsed yet', () => {
      // Only 20 minutes after release => 15m elapsed, 30m/1h/4h still pending
      const at20m = RELEASE_UTC_MS + 20 * 60 * 1000;

      const elapsed15m = scoreUsdMarketReaction({
        lockState: 'locked',
        usdDirectionPrediction: 'bullish',
        pairSymbol: 'DXY',
        horizon: '15m',
        releaseTimestampUtcMs: RELEASE_UTC_MS,
        evaluationAsOfUtcMs: at20m,
        priceAtRelease: 100,
        priceAtHorizon: 100.4,
      });
      expect(elapsed15m.outcome).toBe('correct');

      for (const pendingHorizon of ['30m', '1h', '4h'] as const) {
        const res = scoreUsdMarketReaction({
          lockState: 'locked',
          usdDirectionPrediction: 'bullish',
          pairSymbol: 'DXY',
          horizon: pendingHorizon,
          releaseTimestampUtcMs: RELEASE_UTC_MS,
          evaluationAsOfUtcMs: at20m,
          priceAtRelease: 100,
          priceAtHorizon: null,
        });
        expect(res.outcome).toBe('pending');
        expect(res.reason).toBe('horizon_not_elapsed');
        expect(res.usdHorizonChangePct).toBeNull();
      }
    });

    it('never uses zero reference price as denominator and never fabricates missing prices', () => {
      const elapsedAfter15m = RELEASE_UTC_MS + USD_REACTION_HORIZON_MS['15m'];

      const zeroReleasePrice = scoreUsdMarketReaction({
        lockState: 'locked',
        usdDirectionPrediction: 'bullish',
        pairSymbol: 'DXY',
        horizon: '15m',
        releaseTimestampUtcMs: RELEASE_UTC_MS,
        evaluationAsOfUtcMs: elapsedAfter15m,
        priceAtRelease: 0,
        priceAtHorizon: 104.5,
      });
      expect(zeroReleasePrice.outcome).toBe('inconclusive');
      expect(zeroReleasePrice.reason).toBe('non_positive_reference_price');
      expect(zeroReleasePrice.usdHorizonChangePct).toBeNull();

      const missingHorizonPrice = scoreUsdMarketReaction({
        lockState: 'locked',
        usdDirectionPrediction: 'bullish',
        pairSymbol: 'DXY',
        horizon: '15m',
        releaseTimestampUtcMs: RELEASE_UTC_MS,
        evaluationAsOfUtcMs: elapsedAfter15m,
        priceAtRelease: 104.25,
        priceAtHorizon: null,
      });
      expect(missingHorizonPrice.outcome).toBe('inconclusive');
      expect(missingHorizonPrice.reason).toBe('missing_horizon_price');
      expect(missingHorizonPrice.usdHorizonChangePct).toBeNull();

      const unknownSymbol = scoreUsdMarketReaction({
        lockState: 'locked',
        usdDirectionPrediction: 'bullish',
        pairSymbol: 'BTCXYZ',
        horizon: '15m',
        releaseTimestampUtcMs: RELEASE_UTC_MS,
        evaluationAsOfUtcMs: elapsedAfter15m,
        priceAtRelease: 100,
        priceAtHorizon: 101,
      });
      expect(unknownSymbol.outcome).toBe('inconclusive');
      expect(unknownSymbol.reason).toBe('unknown_pair_convention');
      expect(unknownSymbol.usdHorizonChangePct).toBeNull();
    });
  });

  describe('Revision-aware IDs & separated accuracy aggregation', () => {
    it('creates distinct valid Firestore IDs per revision and horizon and parses them back', () => {
      const idRev0 = buildRevisionAwareEvaluationId({
        forecastId: 'userA__usd-nfp__2026-11',
        releaseId: 'usd-nfp__2026-11',
        revisionNumber: 0,
        horizon: '15m',
      });
      const idRev1 = buildRevisionAwareEvaluationId({
        forecastId: 'userA__usd-nfp__2026-11',
        releaseId: 'usd-nfp__2026-11',
        revisionNumber: 1,
        horizon: '15m',
      });
      const idRev1_1h = buildRevisionAwareEvaluationId({
        forecastId: 'userA__usd-nfp__2026-11',
        releaseId: 'usd-nfp__2026-11',
        revisionNumber: 1,
        horizon: '1h',
      });

      expect(idRev0).toBe('userA__usd-nfp__2026-11__rev0__15m');
      expect(idRev1).toBe('userA__usd-nfp__2026-11__rev1__15m');
      expect(idRev1).not.toBe(idRev0);
      expect(idRev1_1h).not.toBe(idRev1);

      expect(parseRevisionAwareEvaluationId(idRev1_1h)).toEqual({
        forecastId: 'userA__usd-nfp__2026-11',
        revisionNumber: 1,
        horizon: '1h',
      });

      expect(() =>
        buildRevisionAwareEvaluationId({
          forecastId: 'bad/id',
          releaseId: 'usd-nfp__2026-11',
          revisionNumber: 0,
          horizon: '15m',
        }),
      ).toThrow();
      expect(() =>
        buildRevisionAwareEvaluationId({
          forecastId: 'userA__usd-nfp__2026-11',
          releaseId: 'usd-nfp__2026-11',
          revisionNumber: -1,
          horizon: '15m',
        }),
      ).toThrow();
    });

    it('separates economic vs USD accuracy by indicator, horizon, and tier, deduplicates multi-horizon/revised evaluations, and excludes pending/inconclusive from rate denominator', () => {
      const summaries = aggregateAccuracySummaries([
        // Same forecast evaluated at 15m and 30m in rev0, then revised in rev1 at 15m
        {
          id: 'userA__usd-nfp__2026-11__rev0__15m',
          ownerUid: 'userA',
          forecastId: 'userA__usd-nfp__2026-11',
          releaseId: 'usd-nfp__2026-11',
          indicatorId: 'usd-nfp',
          evaluationHorizon: '15m',
          economicOutcome: 'correct',
          usdReactionOutcome: 'incorrect',
          verificationTier: 'admin_verified',
        },
        {
          id: 'userA__usd-nfp__2026-11__rev0__30m',
          ownerUid: 'userA',
          forecastId: 'userA__usd-nfp__2026-11',
          releaseId: 'usd-nfp__2026-11',
          indicatorId: 'usd-nfp',
          evaluationHorizon: '30m',
          economicOutcome: 'correct',
          usdReactionOutcome: 'correct',
          verificationTier: 'admin_verified',
        },
        // Revision 1 flips NFP economic outcome from correct -> incorrect at 15m
        {
          id: 'userA__usd-nfp__2026-11__rev1__15m',
          ownerUid: 'userA',
          forecastId: 'userA__usd-nfp__2026-11',
          releaseId: 'usd-nfp__2026-11',
          indicatorId: 'usd-nfp',
          evaluationHorizon: '15m',
          economicOutcome: 'incorrect',
          usdReactionOutcome: 'correct',
          verificationTier: 'admin_verified',
        },
        // Pending scheduled forecast (must not distort inconclusiveCount or accuracyRate)
        {
          id: 'userA__usd-cpi-core__2026-12__rev0__15m',
          ownerUid: 'userA',
          forecastId: 'userA__usd-cpi-core__2026-12',
          releaseId: 'usd-cpi-core__2026-12',
          indicatorId: 'usd-cpi-core',
          evaluationHorizon: '15m',
          economicOutcome: 'pending',
          usdReactionOutcome: 'pending',
          verificationTier: 'admin_verified',
        },
        // Personal unverified tier (must never mix with admin_verified)
        {
          id: 'userA__usd-nfp__2026-10__rev0__15m',
          ownerUid: 'userA',
          forecastId: 'userA__usd-nfp__2026-10',
          releaseId: 'usd-nfp__2026-10',
          indicatorId: 'usd-nfp',
          evaluationHorizon: '15m',
          economicOutcome: 'inconclusive',
          usdReactionOutcome: 'inconclusive',
          verificationTier: 'personal_unverified',
        },
      ]);

      const verifiedNfpEcon = summaries.find(
        (b) =>
          b.summaryId ===
          buildAccuracySummaryId({
            verificationTier: 'admin_verified',
            ownerUid: null,
            indicatorScope: 'usd-nfp',
            metricScope: 'economic_forecast',
            horizonScope: 'release',
          }),
      );
      expect(verifiedNfpEcon).toBeDefined();
      // Only 1 forecast for usd-nfp__2026-11, latest rev1 => incorrect
      expect(verifiedNfpEcon?.totalEvaluated).toBe(1);
      expect(verifiedNfpEcon?.correctCount).toBe(0);
      expect(verifiedNfpEcon?.incorrectCount).toBe(1);
      expect(verifiedNfpEcon?.accuracyRate).toBe(0);

      const verifiedNfp15mUsd = summaries.find(
        (b) =>
          b.summaryId === 'verified__shared__usd-nfp__usd_reaction__15m',
      );
      expect(verifiedNfp15mUsd?.totalEvaluated).toBe(1);
      expect(verifiedNfp15mUsd?.correctCount).toBe(1); // rev1 15m was correct
      expect(verifiedNfp15mUsd?.accuracyRate).toBe(1);

      const verifiedNfp30mUsd = summaries.find(
        (b) =>
          b.summaryId === 'verified__shared__usd-nfp__usd_reaction__30m',
      );
      expect(verifiedNfp30mUsd?.totalEvaluated).toBe(1);
      expect(verifiedNfp30mUsd?.correctCount).toBe(1);

      const verifiedCpiPending = summaries.find(
        (b) =>
          b.summaryId ===
          'verified__shared__usd-cpi-core__economic_forecast',
      );
      expect(verifiedCpiPending?.totalEvaluated).toBe(0);
      expect(verifiedCpiPending?.pendingCount).toBe(1);
      expect(verifiedCpiPending?.inconclusiveCount).toBe(0);
      expect(verifiedCpiPending?.accuracyRate).toBeNull();

      const personalNfpEcon = summaries.find(
        (b) =>
          b.summaryId === 'personal__userA__usd-nfp__economic_forecast',
      );
      expect(personalNfpEcon?.totalEvaluated).toBe(1);
      expect(personalNfpEcon?.inconclusiveCount).toBe(1);
      expect(personalNfpEcon?.accuracyRate).toBeNull();
    });

    it('rejects non-canonical, forged-revision, leading-zero, and internally inconsistent records during resolveRevisionNumber, selectDeduplicatedRecords, and aggregation', () => {
      expect(parseRevisionAwareEvaluationId('userA__usd-nfp__2026-11__rev01__15m')).toBeNull();
      expect(parseRevisionAwareEvaluationId('a'.repeat(120) + '__rev0__15m')).toBeNull();

      const validRev0 = {
        id: 'userA__usd-nfp__2026-11__rev0__15m',
        ownerUid: 'userA',
        forecastId: 'userA__usd-nfp__2026-11',
        releaseId: 'usd-nfp__2026-11',
        indicatorId: 'usd-nfp',
        evaluationHorizon: '15m' as const,
        economicOutcome: 'incorrect' as const,
        usdReactionOutcome: 'incorrect' as const,
        verificationTier: 'personal_unverified' as const,
      };

      const forgedRev99WrongForecast = {
        ...validRev0,
        id: 'otherForecast__rev99__15m',
        economicOutcome: 'correct' as const,
        usdReactionOutcome: 'correct' as const,
      };

      const forgedRev99WrongHorizon = {
        ...validRev0,
        id: 'userA__usd-nfp__2026-11__rev99__4h',
        economicOutcome: 'correct' as const,
        usdReactionOutcome: 'correct' as const,
      };

      const arbitraryId = {
        ...validRev0,
        id: 'arbitrary-legacy-doc-id',
        economicOutcome: 'correct' as const,
        usdReactionOutcome: 'correct' as const,
      };

      const leadingZeroId = {
        ...validRev0,
        id: 'userA__usd-nfp__2026-11__rev01__15m',
        economicOutcome: 'correct' as const,
        usdReactionOutcome: 'correct' as const,
      };

      const explicitRevMismatch = {
        ...validRev0,
        revisionNumber: 99,
        economicOutcome: 'correct' as const,
        usdReactionOutcome: 'correct' as const,
      };

      expect(resolveRevisionNumber(validRev0)).toBe(0);
      expect(resolveRevisionNumber(forgedRev99WrongForecast)).toBeNull();
      expect(resolveRevisionNumber(forgedRev99WrongHorizon)).toBeNull();
      expect(resolveRevisionNumber(arbitraryId)).toBeNull();
      expect(resolveRevisionNumber(leadingZeroId)).toBeNull();
      expect(resolveRevisionNumber(explicitRevMismatch)).toBeNull();

      const deduped = selectDeduplicatedRecords(
        [
          validRev0,
          forgedRev99WrongForecast,
          forgedRev99WrongHorizon,
          arbitraryId,
          leadingZeroId,
          explicitRevMismatch,
        ],
        'economic_forecast',
        'latest_revision',
      );
      expect(deduped).toEqual([validRev0]);

      const summaries = aggregateAccuracySummaries([
        validRev0,
        forgedRev99WrongForecast,
        forgedRev99WrongHorizon,
        arbitraryId,
        leadingZeroId,
        explicitRevMismatch,
      ]);
      const nfpEcon = summaries.find(
        (b) => b.summaryId === 'personal__userA__usd-nfp__economic_forecast',
      );
      expect(nfpEcon?.totalEvaluated).toBe(1);
      expect(nfpEcon?.correctCount).toBe(0);
      expect(nfpEcon?.incorrectCount).toBe(1);
      expect(nfpEcon?.accuracyRate).toBe(0);

      const allUsd15m = summaries.find(
        (b) => b.summaryId === 'personal__userA__ALL_USD__usd_reaction__15m',
      );
      expect(allUsd15m?.totalEvaluated).toBe(1);
      expect(allUsd15m?.correctCount).toBe(0);
      expect(allUsd15m?.incorrectCount).toBe(1);
      expect(allUsd15m?.accuracyRate).toBe(0);
    });
  });

  describe('Priority 5 — diagnostics & cached-vs-live comparison', () => {
    it('tracks malformed, policy-excluded, and superseded record counts in deduplication and aggregation diagnostics', () => {
      const records = [
        {
          id: 'userA__usd-nfp__2026-11__rev0__15m',
          ownerUid: 'userA',
          forecastId: 'userA__usd-nfp__2026-11',
          releaseId: 'usd-nfp__2026-11',
          indicatorId: 'usd-nfp',
          evaluationHorizon: '15m' as const,
          economicOutcome: 'incorrect' as const,
          usdReactionOutcome: 'incorrect' as const,
          verificationTier: 'personal_unverified' as const,
        },
        {
          id: 'userA__usd-nfp__2026-11__rev1__15m',
          ownerUid: 'userA',
          forecastId: 'userA__usd-nfp__2026-11',
          releaseId: 'usd-nfp__2026-11',
          indicatorId: 'usd-nfp',
          evaluationHorizon: '15m' as const,
          economicOutcome: 'correct' as const,
          usdReactionOutcome: 'correct' as const,
          verificationTier: 'personal_unverified' as const,
        },
        {
          id: 'userA__usd-nfp__2026-11__rev1__30m',
          ownerUid: 'userA',
          forecastId: 'userA__usd-nfp__2026-11',
          releaseId: 'usd-nfp__2026-11',
          indicatorId: 'usd-nfp',
          evaluationHorizon: '30m' as const,
          economicOutcome: 'correct' as const,
          usdReactionOutcome: 'incorrect' as const,
          verificationTier: 'personal_unverified' as const,
        },
        {
          id: 'arbitrary-malformed-id',
          ownerUid: 'userA',
          forecastId: 'userA__usd-nfp__2026-11',
          releaseId: 'usd-nfp__2026-11',
          indicatorId: 'usd-nfp',
          evaluationHorizon: '15m' as const,
          economicOutcome: 'correct' as const,
          usdReactionOutcome: 'correct' as const,
          verificationTier: 'personal_unverified' as const,
        },
        {
          id: '',
          ownerUid: 'userA',
          forecastId: 'userA__usd-cpi-core__2026-11',
          releaseId: 'usd-cpi-core__2026-11',
          indicatorId: 'usd-cpi-core',
          evaluationHorizon: '15m' as const,
          economicOutcome: 'correct' as const,
          usdReactionOutcome: 'correct' as const,
          verificationTier: 'personal_unverified' as const,
        },
      ];

      const latestDedup = selectDeduplicatedRecordsWithDiagnostics(
        records,
        'economic_forecast',
        'latest_revision',
      );
      expect(latestDedup.selected).toHaveLength(1);
      expect(latestDedup.diagnostics).toEqual({
        inputCount: 5,
        selectedCount: 1,
        skippedMalformedCount: 2,
        skippedByRevisionPolicyCount: 0,
        supersededByNewerRevisionCount: 2,
        skippedMalformedIds: ['arbitrary-malformed-id', '(missing-id)'],
      });

      const initialAgg = aggregateAccuracySummariesWithDiagnostics(records, {
        revisionPolicy: 'initial_release_only',
      });
      expect(initialAgg.diagnostics.revisionPolicy).toBe('initial_release_only');
      expect(initialAgg.diagnostics.totalInputCount).toBe(5);
      expect(initialAgg.diagnostics.economic.selectedCount).toBe(1);
      expect(initialAgg.diagnostics.economic.skippedMalformedCount).toBe(2);
      expect(initialAgg.diagnostics.economic.skippedByRevisionPolicyCount).toBe(2);
      expect(initialAgg.diagnostics.usdReaction.selectedCount).toBe(1);
      expect(initialAgg.diagnostics.usdReaction.skippedByRevisionPolicyCount).toBe(2);

      const nfpEcon = initialAgg.buckets.find(
        (b) => b.summaryId === 'personal__userA__usd-nfp__economic_forecast',
      );
      expect(nfpEcon?.accuracyRate).toBe(0);
    });

    it('compares cached summaries against live buckets with 1e-9 tolerance, strict null vs 0 equality, mismatches, missing, and stale/orphaned detection', () => {
      const liveBuckets = aggregateAccuracySummaries([
        {
          id: 'userA__usd-nfp__2026-11__rev0__15m',
          ownerUid: 'userA',
          forecastId: 'userA__usd-nfp__2026-11',
          releaseId: 'usd-nfp__2026-11',
          indicatorId: 'usd-nfp',
          evaluationHorizon: '15m',
          economicOutcome: 'correct',
          usdReactionOutcome: 'inconclusive',
          verificationTier: 'personal_unverified',
        },
        {
          id: 'userA__usd-cpi-core__2026-11__rev0__15m',
          ownerUid: 'userA',
          forecastId: 'userA__usd-cpi-core__2026-11',
          releaseId: 'usd-cpi-core__2026-11',
          indicatorId: 'usd-cpi-core',
          evaluationHorizon: '15m',
          economicOutcome: 'incorrect',
          usdReactionOutcome: 'inconclusive',
          verificationTier: 'personal_unverified',
        },
        {
          id: 'userA__usd-ppi-core__2026-11__rev0__15m',
          ownerUid: 'userA',
          forecastId: 'userA__usd-ppi-core__2026-11',
          releaseId: 'usd-ppi-core__2026-11',
          indicatorId: 'usd-ppi-core',
          evaluationHorizon: '15m',
          economicOutcome: 'correct',
          usdReactionOutcome: 'inconclusive',
          verificationTier: 'personal_unverified',
        },
      ]);

      const nfpLive = liveBuckets.find(
        (b) => b.summaryId === 'personal__userA__usd-nfp__economic_forecast',
      )!;
      const allUsdEconLive = liveBuckets.find(
        (b) => b.summaryId === 'personal__userA__ALL_USD__economic_forecast',
      )!;
      const nfpUsd15mLive = liveBuckets.find(
        (b) => b.summaryId === 'personal__userA__usd-nfp__usd_reaction__15m',
      )!;

      // Matched within 1e-9 tolerance, mismatched fabricated counts/rate, null-vs-0 mismatch, missing cached buckets, and stale orphan
      const result = compareCachedSummariesToLive({
        revisionPolicy: 'latest_revision',
        liveBuckets,
        cachedSummaries: [
          {
            id: nfpLive.summaryId,
            ownerUid: 'userA',
            indicatorScope: 'usd-nfp',
            metricScope: 'economic_forecast',
            verificationTier: 'personal_unverified',
            totalEvaluated: 1,
            correctCount: 1,
            incorrectCount: 0,
            inconclusiveCount: 0,
            accuracyRate: 1 - 5e-10,
          },
          {
            id: allUsdEconLive.summaryId,
            ownerUid: 'userA',
            indicatorScope: 'ALL_USD',
            metricScope: 'economic_forecast',
            verificationTier: 'personal_unverified',
            totalEvaluated: 3,
            correctCount: 3,
            incorrectCount: 0,
            inconclusiveCount: 0,
            accuracyRate: 1,
          },
          {
            id: nfpUsd15mLive.summaryId,
            ownerUid: 'userA',
            indicatorScope: 'usd-nfp',
            metricScope: 'usd_reaction',
            verificationTier: 'personal_unverified',
            totalEvaluated: 1,
            correctCount: 0,
            incorrectCount: 0,
            inconclusiveCount: 1,
            accuracyRate: 0, // must NOT match null
          },
          {
            id: 'personal__userA__usd-gdp__economic_forecast',
            ownerUid: 'userA',
            indicatorScope: 'usd-gdp',
            metricScope: 'economic_forecast',
            verificationTier: 'personal_unverified',
            totalEvaluated: 2,
            correctCount: 2,
            incorrectCount: 0,
            inconclusiveCount: 0,
            accuracyRate: 1,
          },
        ],
      });

      expect(result.hasIntegrityIssues).toBe(true);
      expect(result.matchedCount).toBe(1);
      expect(result.mismatched).toHaveLength(2);
      const allUsdMismatch = result.mismatched.find(
        (m) => m.summaryId === allUsdEconLive.summaryId,
      );
      expect(allUsdMismatch?.mismatchedFields).toEqual([
        'correctCount',
        'incorrectCount',
        'accuracyRate',
      ]);
      const nullVsZeroMismatch = result.mismatched.find(
        (m) => m.summaryId === nfpUsd15mLive.summaryId,
      );
      expect(nullVsZeroMismatch?.mismatchedFields).toEqual(['accuracyRate']);
      expect(result.staleOrphaned.map((s) => s.id)).toEqual([
        'personal__userA__usd-gdp__economic_forecast',
      ]);
      expect(result.missingCached.length).toBe(liveBuckets.length - 3);

      // Empty live evaluation set flags all existing cached summaries as stale/orphaned
      const emptyComparison = compareCachedSummariesToLive({
        revisionPolicy: 'initial_release_only',
        liveBuckets: [],
        cachedSummaries: [
          {
            id: 'personal__userA__usd-nfp__economic_forecast',
            ownerUid: 'userA',
            indicatorScope: 'usd-nfp',
            metricScope: 'economic_forecast',
            verificationTier: 'personal_unverified',
            totalEvaluated: 1,
            correctCount: 1,
            incorrectCount: 0,
            inconclusiveCount: 0,
            accuracyRate: 1,
          },
        ],
      });
      expect(emptyComparison.hasIntegrityIssues).toBe(true);
      expect(emptyComparison.matchedCount).toBe(0);
      expect(emptyComparison.staleOrphaned).toHaveLength(1);
    });
  });
});
