import type {
  EconomicReleaseStatus,
  EvaluationOutcome,
  UsdDirectionPrediction,
  UsdReactionHorizon,
} from './macro';

/**
 * Isolated Historical Backtesting Contracts (Phase 5 — Stage 1).
 *
 * Strictly separate from live Firestore forward-test schemas in `src/types/macro.ts`.
 * Uses plain UTC epoch millisecond numbers (never Firestore Timestamp objects)
 * so backtests run deterministically with zero Firestore or network dependencies.
 */

export type BacktestRunType = 'historical_backtest';

export type BacktestVerificationTag = 'unverified_historical_backtest';

export type BacktestRevisionPolicy =
  | 'initial_release_only'
  | 'latest_revision';

export type BacktestReleaseVintageStatus =
  | 'first_release'
  | 'revised'
  | 'unknown_vintage';

export type BacktestAnchorSource = 'source_published' | 'scheduled_fallback';

export type BacktestHorizon = UsdReactionHorizon;

export type BacktestUsdQuoteConvention =
  | 'usd_strengthens_with_price'
  | 'usd_weakens_with_price';

export type BacktestRejectionCode =
  | 'invalid_evaluation_timestamp'
  | 'invalid_release_timestamp'
  | 'invalid_forecast_timestamp'
  | 'invalid_snapshot_timestamp'
  | 'invalid_id'
  | 'invalid_revision_number'
  | 'invalid_vintage_consistency'
  | 'invalid_price'
  | 'invalid_numeric_value'
  | 'invalid_range'
  | 'unknown_pair_symbol'
  | 'duplicate_release_revision'
  | 'duplicate_forecast'
  | 'duplicate_market_snapshot'
  | 'missing_release_reference'
  | 'indicator_mismatch'
  | 'reference_period_mismatch'
  | 'look_ahead_forecast_after_release'
  | 'look_ahead_forecast_after_actual_publication'
  | 'look_ahead_information_cutoff'
  | 'future_release_after_evaluation'
  | 'future_snapshot_after_evaluation'
  | 'missing_provenance_source';

export interface BacktestValidationError {
  code: BacktestRejectionCode;
  entityType: 'config' | 'release' | 'forecast' | 'market_snapshot';
  entityId: string;
  message: string;
}

export interface HistoricalReleaseRevisionInfo {
  /** Non-negative integer: 0 for initial release, >= 1 for subsequent revisions. */
  revisionNumber: number;
  vintageStatus: BacktestReleaseVintageStatus;
  revisedFromValue: number | null;
  sourcePublishedUtcMs: number | null;
  sourceName: string | null;
  sourceUrl: string | null;
}

/**
 * Isolated historical economic release record (never written to /economic_releases).
 * `consensusValue` and `previousPeriodValue` are optional baseline fields absent from live schemas.
 */
export interface HistoricalReleaseRecord {
  releaseId: string;
  indicatorId: string;
  indicatorCode: string;
  referencePeriod: string;
  scheduledReleaseUtcMs: number;
  sourcePublishedUtcMs: number | null;
  actualValue: number | null;
  previousPeriodValue: number | null;
  consensusValue: number | null;
  unitLabel: string;
  releaseStatus: EconomicReleaseStatus;
  revision: HistoricalReleaseRevisionInfo;
  sourceUrl: string | null;
}

/**
 * Isolated historical pre-release forecast input (never written to /pre_release_forecasts).
 * Both `submittedAtUtcMs` and `informationCutoffUtcMs` are mandatory for anti-look-ahead enforcement.
 */
export interface HistoricalForecastInput {
  forecastId: string;
  ownerId: string;
  indicatorId: string;
  releaseId: string;
  referencePeriod: string;
  /** Timestamp when the forecast was frozen/submitted (must be strictly before release). */
  submittedAtUtcMs: number;
  /** Timestamp of the newest data point available to the forecast (must be <= submittedAtUtcMs and < release). */
  informationCutoffUtcMs: number;
  forecastValue: number | null;
  forecastRangeLow: number | null;
  forecastRangeHigh: number | null;
  usdDirectionPrediction: UsdDirectionPrediction;
  usdPairScope: string;
  sourceNote: string | null;
}

/**
 * Isolated historical FX/DXY reaction prices (never written to market snapshot collections).
 * Missing prices must be null — never imputed or synthesized.
 */
export interface HistoricalMarketReactionPrices {
  snapshotId: string;
  releaseId: string;
  indicatorId: string;
  pairSymbol: string;
  releaseTimestampUtcMs: number;
  collectedAtUtcMs: number | null;
  sourceName: string | null;
  sourceUrl: string | null;
  priceAtRelease: number | null;
  priceAt15m: number | null;
  priceAt30m: number | null;
  priceAt1h: number | null;
  priceAt4h: number | null;
}

export interface BacktestDatasetInput {
  datasetId: string;
  releases: readonly HistoricalReleaseRecord[];
  forecasts: readonly HistoricalForecastInput[];
  marketSnapshots: readonly HistoricalMarketReactionPrices[];
}

export interface BacktestConfig {
  /** Mandatory explicit UTC millisecond evaluation clock; Date.now() is never used. */
  evaluationAsOfUtcMs: number;
  revisionPolicy: BacktestRevisionPolicy;
  /** Defaults to all four canonical horizons: ['15m', '30m', '1h', '4h']. */
  horizons?: readonly BacktestHorizon[];
  /** Threshold below which sample-size warnings are emitted. Defaults to 30. */
  minSampleSize?: number;
  /** Require non-empty source provenance on releases and snapshots. Defaults to true. */
  requireProvenance?: boolean;
  /** Fall back to scheduledReleaseUtcMs when sourcePublishedUtcMs is null. Defaults to true. */
  allowScheduledAnchorFallback?: boolean;
  /** Include ALL_USD rollup in F-03 scoringEngineBuckets output. Defaults to true. */
  includeAllUsdRollup?: boolean;
}

export interface BacktestEvaluatedRecord {
  evaluationId: string;
  runType: BacktestRunType;
  verificationTag: BacktestVerificationTag;
  forecastId: string;
  ownerId: string;
  releaseId: string;
  indicatorId: string;
  referencePeriod: string;
  revisionNumber: number;
  vintageStatus: BacktestReleaseVintageStatus;
  horizon: BacktestHorizon;
  pairSymbol: string;
  snapshotId: string | null;
  anchorSource: BacktestAnchorSource;
  anchorTimestampUtcMs: number;
  economicOutcome: EvaluationOutcome;
  economicReason: string;
  /** actualValue - forecastValue (signed release surprise; null if unavailable). */
  economicErrorAmount: number | null;
  /** |actualValue - forecastValue| (null if unavailable). */
  absoluteErrorAmount: number | null;
  rangeBoundaryDistance: number | null;
  usdReactionOutcome: EvaluationOutcome;
  usdReactionReason: string;
  usdHorizonChangePct: number | null;
  usdEffectiveChangePct: number | null;
  predictedUsdDirection: UsdDirectionPrediction;
  observedUsdDirection: UsdDirectionPrediction | null;
  forecastValue: number | null;
  actualValue: number | null;
  previousPeriodValue: number | null;
  consensusValue: number | null;
  appliedPointTolerance: number | null;
  appliedNeutralDeadbandPct: number;
  appliedQuoteConvention: BacktestUsdQuoteConvention | null;
}

export interface WilsonConfidenceInterval {
  lower: number;
  upper: number;
  confidenceLevel: 0.95;
  zScore: number;
  sampleSize: number;
  successes: number;
}

export interface SampleSizeWarning {
  scope: string;
  sampleSize: number;
  minimumRequired: number;
  isInsufficient: boolean;
  message: string;
}

export interface BacktestMissingDataCounts {
  missingActualValues: number;
  missingForecastValues: number;
  missingPreviousPeriodValues: number;
  missingConsensusValues: number;
  missingMarketSnapshots: number;
  missingReleasePrices: number;
  missingHorizonPricesByHorizon: Record<BacktestHorizon, number>;
  pendingEconomicReleases: number;
  pendingMarketHorizonsByHorizon: Record<BacktestHorizon, number>;
  scheduledAnchorFallbackCount: number;
  unknownVintageCount: number;
  totalRejectedRecords: number;
}

export interface EconomicForecastMetrics {
  totalEvaluated: number;
  resolvedCount: number;
  correctCount: number;
  incorrectCount: number;
  inconclusiveCount: number;
  pendingCount: number;
  hitRate: number | null;
  hitRateWilson95: WilsonConfidenceInterval | null;
  errorSampleCount: number;
  mae: number | null;
  rmse: number | null;
  medianAbsoluteError: number | null;
  /** Mean(forecastValue - actualValue): > 0 indicates over-prediction; < 0 indicates under-prediction. */
  meanBias: number | null;
  sampleSizeWarning: SampleSizeWarning | null;
}

export interface BacktestConfusionMatrix {
  labels: readonly UsdDirectionPrediction[];
  orientation: 'actual_row_predicted_col';
  /** matrix[actualDirection][predictedDirection] = count. */
  byActualAndPredicted: Record<
    UsdDirectionPrediction,
    Record<UsdDirectionPrediction, number>
  >;
  totalCount: number;
}

export interface ClassClassificationMetrics {
  direction: UsdDirectionPrediction;
  truePositives: number;
  falsePositives: number;
  falseNegatives: number;
  support: number;
  precision: number | null;
  recall: number | null;
  f1: number | null;
}

export interface UsdDirectionMetrics {
  totalEvaluated: number;
  resolvedCount: number;
  correctCount: number;
  incorrectCount: number;
  inconclusiveCount: number;
  pendingCount: number;
  hitRate: number | null;
  hitRateWilson95: WilsonConfidenceInterval | null;
  confusionMatrix: BacktestConfusionMatrix;
  perClass: Record<UsdDirectionPrediction, ClassClassificationMetrics>;
  /** Arithmetic mean of F1 across classes with non-null F1 (excludes classes with zero support and zero predictions). */
  macroF1: number | null;
  /** Arithmetic mean of recall across classes with support > 0. */
  balancedAccuracy: number | null;
  sampleSizeWarning: SampleSizeWarning | null;
}

export interface UsdBaselineResult {
  baselineId: 'always_neutral' | 'majority_class';
  available: boolean;
  unavailableReason: string | null;
  predictedClass: UsdDirectionPrediction | null;
  tieBroken: boolean;
  sampleSize: number;
  correctCount: number | null;
  incorrectCount: number | null;
  hitRate: number | null;
  hitRateWilson95: WilsonConfidenceInterval | null;
  macroF1: number | null;
  balancedAccuracy: number | null;
  sampleSizeWarning: SampleSizeWarning | null;
}

export interface EconomicRandomWalkBaselineResult {
  baselineId: 'random_walk_previous_period';
  available: boolean;
  unavailableReason: string | null;
  sampleSize: number;
  exactHitCount: number | null;
  exactHitRate: number | null;
  exactHitRateWilson95: WilsonConfidenceInterval | null;
  mae: number | null;
  rmse: number | null;
  medianAbsoluteError: number | null;
  /** Mean(previousPeriodValue - actualValue). */
  meanBias: number | null;
  sampleSizeWarning: SampleSizeWarning | null;
}

export interface BacktestBaselineSuite {
  alwaysNeutralUsd: UsdBaselineResult;
  majorityClassUsd: UsdBaselineResult;
  randomWalkEconomic: EconomicRandomWalkBaselineResult;
}

export interface BacktestIndicatorSummary {
  indicatorId: string;
  economicMetrics: EconomicForecastMetrics;
  usdMetricsByHorizon: Record<BacktestHorizon, UsdDirectionMetrics>;
  sampleSizeWarnings: SampleSizeWarning[];
}

export interface BacktestScoringEngineBucketSummary {
  summaryId: string;
  ownerUid: string | null;
  indicatorScope: string;
  metricScope: 'economic_forecast' | 'usd_reaction';
  horizonScope: BacktestHorizon | 'release';
  verificationTier: 'personal_unverified' | 'admin_verified';
  totalEvaluated: number;
  correctCount: number;
  incorrectCount: number;
  inconclusiveCount: number;
  pendingCount: number;
  resolvedCount: number;
  accuracyRate: number | null;
}

export interface BacktestScoringEngineDeduplicationDiagnostics {
  inputCount: number;
  selectedCount: number;
  skippedMalformedCount: number;
  skippedByRevisionPolicyCount: number;
  supersededByNewerRevisionCount: number;
  skippedMalformedIds: string[];
}

export interface BacktestScoringEngineDiagnostics {
  revisionPolicy: BacktestRevisionPolicy;
  totalInputCount: number;
  economic: BacktestScoringEngineDeduplicationDiagnostics;
  usdReaction: BacktestScoringEngineDeduplicationDiagnostics;
}

export interface BacktestRunResult {
  runType: BacktestRunType;
  verificationTag: BacktestVerificationTag;
  datasetId: string;
  revisionPolicy: BacktestRevisionPolicy;
  evaluationAsOfUtcMs: number;
  minSampleSize: number;
  appliedPointTolerance: number;
  appliedNeutralDeadbandPct: number;
  horizonsEvaluated: readonly BacktestHorizon[];
  ok: boolean;
  rejectedRecords: BacktestValidationError[];
  evaluatedRecords: BacktestEvaluatedRecord[];
  economicMetrics: EconomicForecastMetrics;
  usdMetricsByHorizon: Record<BacktestHorizon, UsdDirectionMetrics>;
  baselinesByHorizon: Record<BacktestHorizon, BacktestBaselineSuite>;
  randomWalkEconomicBaseline: EconomicRandomWalkBaselineResult;
  indicatorSummaries: BacktestIndicatorSummary[];
  /** Produced directly by forecastScoringEngine.aggregateAccuracySummariesWithDiagnostics (F-03 parity). */
  scoringEngineBuckets: BacktestScoringEngineBucketSummary[];
  scoringEngineDiagnostics: BacktestScoringEngineDiagnostics;
  missingDataCounts: BacktestMissingDataCounts;
  sampleSizeWarnings: SampleSizeWarning[];
  limitations: string[];
}
