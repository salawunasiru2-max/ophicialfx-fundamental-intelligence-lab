import type { UsdDirectionPrediction } from '../types/macro';
import type {
  BacktestAnchorSource,
  BacktestBaselineSuite,
  BacktestConfig,
  BacktestConfusionMatrix,
  BacktestDatasetInput,
  BacktestEvaluatedRecord,
  BacktestHorizon,
  BacktestIndicatorSummary,
  BacktestMissingDataCounts,
  BacktestRejectionCode,
  BacktestRevisionPolicy,
  BacktestRunResult,
  BacktestValidationError,
  ClassClassificationMetrics,
  EconomicForecastMetrics,
  EconomicRandomWalkBaselineResult,
  HistoricalForecastInput,
  HistoricalMarketReactionPrices,
  HistoricalReleaseRecord,
  SampleSizeWarning,
  UsdBaselineResult,
  UsdDirectionMetrics,
  WilsonConfidenceInterval,
} from '../types/backtest';
import {
  aggregateAccuracySummariesWithDiagnostics,
  buildRevisionAwareEvaluationId,
  DEFAULT_POINT_FORECAST_TOLERANCE,
  DEFAULT_USD_NEUTRAL_DEADBAND_PCT,
  extractSnapshotPriceForHorizon,
  normalizePairSymbol,
  normalizeZero,
  resolveUsdPairQuoteConvention,
  scoreEconomicForecast,
  scoreUsdMarketReaction,
  USD_REACTION_HORIZONS,
  VALID_DOC_ID_PATTERN,
  type EvaluableRecordInput,
} from './forecastScoringEngine';

/**
 * Isolated, Pure, Deterministic Historical Backtesting Engine (Phase 5 — Stage 1).
 *
 * Guarantees:
 * - Zero Firestore imports, writes, or reads.
 * - Zero network calls and zero external dependencies.
 * - Zero Date.now() or Math.random() calls (explicit evaluationAsOfUtcMs required).
 * - Strictly reuses canonical F-01, F-02, and F-03 functions from forecastScoringEngine.ts.
 * - Rejects look-ahead leakage, future timestamps, duplicates, invalid prices, and vintage mismatches.
 * - Never fabricates or imputes missing observations.
 * - Never mixes initial_release_only and latest_revision actual values.
 */

export const DEFAULT_MIN_SAMPLE_SIZE = 30;
export const WILSON_95_Z_SCORE = 1.959963984540054;
const USD_DIRECTION_LABELS: readonly UsdDirectionPrediction[] = [
  'bullish',
  'bearish',
  'neutral',
] as const;
const MAJORITY_TIE_BREAK_ORDER: readonly UsdDirectionPrediction[] = [
  'bearish',
  'bullish',
  'neutral',
] as const;

const BACKTEST_LIMITATIONS: readonly string[] = [
  'Results are tagged unverified_historical_backtest and never touch live Firestore evaluation records.',
  'Stage 1 contains no historical dataset importer or market-price feed; metrics are valid only on real, point-in-time verified input datasets.',
  'Backtest metrics do not constitute proof of live predictive edge, especially when N < 30 or when vintage status is unknown_vintage.',
];

function isValidUtcMs(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    Number.isSafeInteger(value) &&
    value >= 0
  );
}

function isValidDocId(value: unknown): value is string {
  return typeof value === 'string' && VALID_DOC_ID_PATTERN.test(value);
}

function isValidNonEmptyText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isValidProvenanceUrl(value: unknown): boolean {
  if (typeof value !== 'string') {
    return false;
  }
  const trimmed = value.trim();
  return /^https?:\/\/\S+$/i.test(trimmed);
}

function isValidOptionalFiniteNumber(value: unknown): value is number | null {
  if (value === null) {
    return true;
  }
  return typeof value === 'number' && Number.isFinite(value);
}

function isValidOptionalPositivePrice(value: unknown): value is number | null {
  if (value === null) {
    return true;
  }
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function createEmptyHorizonCounter(): Record<BacktestHorizon, number> {
  return {
    '15m': 0,
    '30m': 0,
    '1h': 0,
    '4h': 0,
  };
}

function stableSerialize(value: unknown): string {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (typeof value === 'number') {
    if (Number.isNaN(value)) return '__NaN__';
    if (value === Number.POSITIVE_INFINITY) return '__Inf__';
    if (value === Number.NEGATIVE_INFINITY) return '__NegInf__';
    return String(normalizeZero(value));
  }
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableSerialize(item)).join(',')}]`;
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort((a, b) => a.localeCompare(b));
    return `{${keys
      .map((k) => `${JSON.stringify(k)}:${stableSerialize(record[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(String(value));
}

function compareStrings(a: unknown, b: unknown): number {
  const sa = typeof a === 'string' ? a : '';
  const sb = typeof b === 'string' ? b : '';
  return sa.localeCompare(sb);
}

function compareOptionalNumbers(a: unknown, b: unknown): number {
  const na = typeof a === 'number' && Number.isFinite(a) ? a : Number.NEGATIVE_INFINITY;
  const nb = typeof b === 'number' && Number.isFinite(b) ? b : Number.NEGATIVE_INFINITY;
  if (na !== nb) return na - nb;
  return 0;
}

function sortReleasesCanonically(
  releases: readonly HistoricalReleaseRecord[],
): HistoricalReleaseRecord[] {
  return [...releases].sort((a, b) => {
    const byId = compareStrings(a.releaseId, b.releaseId);
    if (byId !== 0) return byId;
    const byRev = compareOptionalNumbers(
      a.revision?.revisionNumber,
      b.revision?.revisionNumber,
    );
    if (byRev !== 0) return byRev;
    return stableSerialize(a).localeCompare(stableSerialize(b));
  });
}

function sortSnapshotsCanonically(
  snapshots: readonly HistoricalMarketReactionPrices[],
): HistoricalMarketReactionPrices[] {
  return [...snapshots].sort((a, b) => {
    const byId = compareStrings(a.snapshotId, b.snapshotId);
    if (byId !== 0) return byId;
    const byRel = compareStrings(a.releaseId, b.releaseId);
    if (byRel !== 0) return byRel;
    const byPair = compareStrings(
      typeof a.pairSymbol === 'string' ? normalizePairSymbol(a.pairSymbol) : '',
      typeof b.pairSymbol === 'string' ? normalizePairSymbol(b.pairSymbol) : '',
    );
    if (byPair !== 0) return byPair;
    return stableSerialize(a).localeCompare(stableSerialize(b));
  });
}

function sortForecastsCanonically(
  forecasts: readonly HistoricalForecastInput[],
): HistoricalForecastInput[] {
  return [...forecasts].sort((a, b) => {
    const byId = compareStrings(a.forecastId, b.forecastId);
    if (byId !== 0) return byId;
    const byOwner = compareStrings(a.ownerId, b.ownerId);
    if (byOwner !== 0) return byOwner;
    const byRel = compareStrings(a.releaseId, b.releaseId);
    if (byRel !== 0) return byRel;
    const byPair = compareStrings(
      typeof a.usdPairScope === 'string'
        ? normalizePairSymbol(a.usdPairScope)
        : '',
      typeof b.usdPairScope === 'string'
        ? normalizePairSymbol(b.usdPairScope)
        : '',
    );
    if (byPair !== 0) return byPair;
    return stableSerialize(a).localeCompare(stableSerialize(b));
  });
}

function sortRejectedRecords(
  records: BacktestValidationError[],
): BacktestValidationError[] {
  return [...records].sort((a, b) => {
    const byEntity = a.entityType.localeCompare(b.entityType);
    if (byEntity !== 0) return byEntity;
    const byCode = a.code.localeCompare(b.code);
    if (byCode !== 0) return byCode;
    const byId = a.entityId.localeCompare(b.entityId);
    if (byId !== 0) return byId;
    return a.message.localeCompare(b.message);
  });
}

function createRejection(
  code: BacktestRejectionCode,
  entityType: BacktestValidationError['entityType'],
  entityId: string,
  message: string,
): BacktestValidationError {
  return { code, entityType, entityId, message };
}

function buildSampleSizeWarning(
  scope: string,
  sampleSize: number,
  minimumRequired: number,
): SampleSizeWarning | null {
  if (sampleSize >= minimumRequired) {
    return null;
  }
  return {
    scope,
    sampleSize,
    minimumRequired,
    isInsufficient: true,
    message: `Insufficient sample size for ${scope}: N=${sampleSize} is below minimum threshold ${minimumRequired}. Treat results as exploratory only.`,
  };
}

/**
 * Computes a two-sided Wilson 95% confidence interval for a binomial proportion.
 * Returns null when sampleSize <= 0.
 */
export function computeWilsonConfidenceInterval(
  successes: number,
  sampleSize: number,
): WilsonConfidenceInterval | null {
  if (
    !Number.isInteger(sampleSize) ||
    sampleSize <= 0 ||
    !Number.isInteger(successes) ||
    successes < 0 ||
    successes > sampleSize
  ) {
    return null;
  }

  const z = WILSON_95_Z_SCORE;
  const zSq = z * z;
  const p = successes / sampleSize;
  const denom = 1 + zSq / sampleSize;
  const center = (p + zSq / (2 * sampleSize)) / denom;
  const varianceTerm = (p * (1 - p) + zSq / (4 * sampleSize)) / sampleSize;
  const halfWidth = (z * Math.sqrt(Math.max(0, varianceTerm))) / denom;

  const lower =
    successes === 0
      ? 0
      : normalizeZero(Math.max(0, Math.min(1, center - halfWidth)));
  const upper =
    successes === sampleSize
      ? 1
      : normalizeZero(Math.max(0, Math.min(1, center + halfWidth)));

  return {
    lower,
    upper,
    confidenceLevel: 0.95,
    zScore: z,
    sampleSize,
    successes,
  };
}

function computeMedian(values: readonly number[]): number | null {
  if (values.length === 0) {
    return null;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return normalizeZero(sorted[mid]);
  }
  return normalizeZero((sorted[mid - 1] + sorted[mid]) / 2);
}

function computeErrorStats(
  signedPredictionMinusActualErrors: readonly number[],
): {
  errorSampleCount: number;
  mae: number | null;
  rmse: number | null;
  medianAbsoluteError: number | null;
  meanBias: number | null;
} {
  const n = signedPredictionMinusActualErrors.length;
  if (n === 0) {
    return {
      errorSampleCount: 0,
      mae: null,
      rmse: null,
      medianAbsoluteError: null,
      meanBias: null,
    };
  }

  let sumBias = 0;
  let sumAbs = 0;
  let sumSq = 0;
  const absErrors: number[] = [];

  for (const err of signedPredictionMinusActualErrors) {
    const normalizedErr = normalizeZero(err);
    const absErr = Math.abs(normalizedErr);
    sumBias += normalizedErr;
    sumAbs += absErr;
    sumSq += normalizedErr * normalizedErr;
    absErrors.push(absErr);
  }

  return {
    errorSampleCount: n,
    mae: normalizeZero(sumAbs / n),
    rmse: normalizeZero(Math.sqrt(sumSq / n)),
    medianAbsoluteError: computeMedian(absErrors),
    meanBias: normalizeZero(sumBias / n),
  };
}

function createEmptyConfusionMatrix(): BacktestConfusionMatrix {
  return {
    labels: [...USD_DIRECTION_LABELS],
    orientation: 'actual_row_predicted_col',
    byActualAndPredicted: {
      bullish: { bullish: 0, bearish: 0, neutral: 0 },
      bearish: { bullish: 0, bearish: 0, neutral: 0 },
      neutral: { bullish: 0, bearish: 0, neutral: 0 },
    },
    totalCount: 0,
  };
}

/**
 * Computes USD directional confusion matrix, per-class precision/recall/F1,
 * macro F1, and balanced accuracy from paired (actual, predicted) direction observations.
 */
export function computeClassificationMetrics(
  pairs: readonly {
    actual: UsdDirectionPrediction;
    predicted: UsdDirectionPrediction;
  }[],
): {
  confusionMatrix: BacktestConfusionMatrix;
  perClass: Record<UsdDirectionPrediction, ClassClassificationMetrics>;
  macroF1: number | null;
  balancedAccuracy: number | null;
} {
  const confusionMatrix = createEmptyConfusionMatrix();

  for (const pair of pairs) {
    confusionMatrix.byActualAndPredicted[pair.actual][pair.predicted] += 1;
    confusionMatrix.totalCount += 1;
  }

  const perClass = {} as Record<
    UsdDirectionPrediction,
    ClassClassificationMetrics
  >;
  const definedF1s: number[] = [];
  const definedRecalls: number[] = [];

  for (const dir of USD_DIRECTION_LABELS) {
    const tp = confusionMatrix.byActualAndPredicted[dir][dir];
    let fp = 0;
    let fn = 0;

    for (const other of USD_DIRECTION_LABELS) {
      if (other === dir) continue;
      fp += confusionMatrix.byActualAndPredicted[other][dir];
      fn += confusionMatrix.byActualAndPredicted[dir][other];
    }

    const support = tp + fn;
    const predictedCount = tp + fp;

    const precision =
      predictedCount === 0 ? null : normalizeZero(tp / predictedCount);
    const recall = support === 0 ? null : normalizeZero(tp / support);

    let f1: number | null;
    if (support === 0 && predictedCount === 0) {
      f1 = null;
    } else if (precision === null || recall === null || precision + recall === 0) {
      f1 = 0;
    } else {
      f1 = normalizeZero((2 * precision * recall) / (precision + recall));
    }

    perClass[dir] = {
      direction: dir,
      truePositives: tp,
      falsePositives: fp,
      falseNegatives: fn,
      support,
      precision,
      recall,
      f1,
    };

    if (f1 !== null) {
      definedF1s.push(f1);
    }
    if (recall !== null) {
      definedRecalls.push(recall);
    }
  }

  const macroF1 =
    definedF1s.length === 0
      ? null
      : normalizeZero(
          definedF1s.reduce((acc, v) => acc + v, 0) / definedF1s.length,
        );

  const balancedAccuracy =
    definedRecalls.length === 0
      ? null
      : normalizeZero(
          definedRecalls.reduce((acc, v) => acc + v, 0) / definedRecalls.length,
        );

  return {
    confusionMatrix,
    perClass,
    macroF1,
    balancedAccuracy,
  };
}

function computeUsdBaseline(params: {
  baselineId: 'always_neutral' | 'majority_class';
  scope: string;
  observedDirections: readonly UsdDirectionPrediction[];
  minSampleSize: number;
}): UsdBaselineResult {
  const { baselineId, scope, observedDirections, minSampleSize } = params;
  const n = observedDirections.length;

  if (n === 0) {
    return {
      baselineId,
      available: false,
      unavailableReason: 'no_resolved_usd_reactions',
      predictedClass: null,
      tieBroken: false,
      sampleSize: 0,
      correctCount: null,
      incorrectCount: null,
      hitRate: null,
      hitRateWilson95: null,
      macroF1: null,
      balancedAccuracy: null,
      sampleSizeWarning: buildSampleSizeWarning(scope, 0, minSampleSize),
    };
  }

  let predictedClass: UsdDirectionPrediction;
  let tieBroken = false;

  if (baselineId === 'always_neutral') {
    predictedClass = 'neutral';
  } else {
    const counts: Record<UsdDirectionPrediction, number> = {
      bearish: 0,
      bullish: 0,
      neutral: 0,
    };
    for (const dir of observedDirections) {
      counts[dir] += 1;
    }

    let bestClass: UsdDirectionPrediction = MAJORITY_TIE_BREAK_ORDER[0];
    let bestCount = counts[bestClass];
    let tiedCount = 1;

    for (let i = 1; i < MAJORITY_TIE_BREAK_ORDER.length; i += 1) {
      const candidate = MAJORITY_TIE_BREAK_ORDER[i];
      const count = counts[candidate];
      if (count > bestCount) {
        bestClass = candidate;
        bestCount = count;
        tiedCount = 1;
      } else if (count === bestCount) {
        tiedCount += 1;
      }
    }

    predictedClass = bestClass;
    tieBroken = tiedCount > 1;
  }

  const pairs = observedDirections.map((actual) => ({
    actual,
    predicted: predictedClass,
  }));
  const correctCount = observedDirections.filter(
    (actual) => actual === predictedClass,
  ).length;
  const incorrectCount = n - correctCount;
  const classification = computeClassificationMetrics(pairs);

  return {
    baselineId,
    available: true,
    unavailableReason: null,
    predictedClass,
    tieBroken,
    sampleSize: n,
    correctCount,
    incorrectCount,
    hitRate: normalizeZero(correctCount / n),
    hitRateWilson95: computeWilsonConfidenceInterval(correctCount, n),
    macroF1: classification.macroF1,
    balancedAccuracy: classification.balancedAccuracy,
    sampleSizeWarning: buildSampleSizeWarning(scope, n, minSampleSize),
  };
}

function computeRandomWalkEconomicBaseline(
  records: readonly {
    actualValue: number | null;
    previousPeriodValue: number | null;
    isPending?: boolean;
  }[],
  minSampleSize: number,
  scope: string,
): EconomicRandomWalkBaselineResult {
  const eligible = records.filter(
    (
      item,
    ): item is { actualValue: number; previousPeriodValue: number } =>
      item.isPending !== true &&
      item.actualValue !== null &&
      Number.isFinite(item.actualValue) &&
      item.previousPeriodValue !== null &&
      Number.isFinite(item.previousPeriodValue),
  );

  if (eligible.length === 0) {
    return {
      baselineId: 'random_walk_previous_period',
      available: false,
      unavailableReason: 'missing_previous_period_values',
      sampleSize: 0,
      exactHitCount: null,
      exactHitRate: null,
      exactHitRateWilson95: null,
      mae: null,
      rmse: null,
      medianAbsoluteError: null,
      meanBias: null,
      sampleSizeWarning: buildSampleSizeWarning(scope, 0, minSampleSize),
    };
  }

  let exactHitCount = 0;
  const biasErrors: number[] = [];

  for (const row of eligible) {
    if (row.previousPeriodValue === row.actualValue) {
      exactHitCount += 1;
    }
    biasErrors.push(normalizeZero(row.previousPeriodValue - row.actualValue));
  }

  const errorStats = computeErrorStats(biasErrors);
  const n = eligible.length;

  return {
    baselineId: 'random_walk_previous_period',
    available: true,
    unavailableReason: null,
    sampleSize: n,
    exactHitCount,
    exactHitRate: normalizeZero(exactHitCount / n),
    exactHitRateWilson95: computeWilsonConfidenceInterval(exactHitCount, n),
    mae: errorStats.mae,
    rmse: errorStats.rmse,
    medianAbsoluteError: errorStats.medianAbsoluteError,
    meanBias: errorStats.meanBias,
    sampleSizeWarning: buildSampleSizeWarning(scope, n, minSampleSize),
  };
}

function computeEconomicMetrics(
  records: readonly BacktestEvaluatedRecord[],
  scope: string,
  minSampleSize: number,
): EconomicForecastMetrics {
  let correctCount = 0;
  let incorrectCount = 0;
  let inconclusiveCount = 0;
  let pendingCount = 0;
  const biasErrors: number[] = [];

  for (const row of records) {
    switch (row.economicOutcome) {
      case 'correct':
        correctCount += 1;
        break;
      case 'incorrect':
        incorrectCount += 1;
        break;
      case 'inconclusive':
        inconclusiveCount += 1;
        break;
      case 'pending':
        pendingCount += 1;
        break;
    }

    if (
      row.economicOutcome !== 'pending' &&
      row.actualValue !== null &&
      row.forecastValue !== null
    ) {
      biasErrors.push(normalizeZero(row.forecastValue - row.actualValue));
    }
  }

  const totalEvaluated = correctCount + incorrectCount + inconclusiveCount;
  const resolvedCount = correctCount + incorrectCount;
  const hitRate =
    resolvedCount === 0 ? null : normalizeZero(correctCount / resolvedCount);
  const errorStats = computeErrorStats(biasErrors);

  return {
    totalEvaluated,
    resolvedCount,
    correctCount,
    incorrectCount,
    inconclusiveCount,
    pendingCount,
    hitRate,
    hitRateWilson95: computeWilsonConfidenceInterval(
      correctCount,
      resolvedCount,
    ),
    errorSampleCount: errorStats.errorSampleCount,
    mae: errorStats.mae,
    rmse: errorStats.rmse,
    medianAbsoluteError: errorStats.medianAbsoluteError,
    meanBias: errorStats.meanBias,
    sampleSizeWarning: buildSampleSizeWarning(
      scope,
      resolvedCount,
      minSampleSize,
    ),
  };
}

function computeUsdMetrics(
  records: readonly BacktestEvaluatedRecord[],
  scope: string,
  minSampleSize: number,
): {
  metrics: UsdDirectionMetrics;
  observedDirections: UsdDirectionPrediction[];
} {
  let correctCount = 0;
  let incorrectCount = 0;
  let inconclusiveCount = 0;
  let pendingCount = 0;

  const pairs: {
    actual: UsdDirectionPrediction;
    predicted: UsdDirectionPrediction;
  }[] = [];
  const observedDirections: UsdDirectionPrediction[] = [];

  for (const row of records) {
    switch (row.usdReactionOutcome) {
      case 'correct':
        correctCount += 1;
        break;
      case 'incorrect':
        incorrectCount += 1;
        break;
      case 'inconclusive':
        inconclusiveCount += 1;
        break;
      case 'pending':
        pendingCount += 1;
        break;
    }

    if (
      (row.usdReactionOutcome === 'correct' ||
        row.usdReactionOutcome === 'incorrect') &&
      row.observedUsdDirection !== null
    ) {
      pairs.push({
        actual: row.observedUsdDirection,
        predicted: row.predictedUsdDirection,
      });
      observedDirections.push(row.observedUsdDirection);
    }
  }

  const totalEvaluated = correctCount + incorrectCount + inconclusiveCount;
  const resolvedCount = correctCount + incorrectCount;
  const hitRate =
    resolvedCount === 0 ? null : normalizeZero(correctCount / resolvedCount);
  const classification = computeClassificationMetrics(pairs);

  return {
    observedDirections,
    metrics: {
      totalEvaluated,
      resolvedCount,
      correctCount,
      incorrectCount,
      inconclusiveCount,
      pendingCount,
      hitRate,
      hitRateWilson95: computeWilsonConfidenceInterval(
        correctCount,
        resolvedCount,
      ),
      confusionMatrix: classification.confusionMatrix,
      perClass: classification.perClass,
      macroF1: classification.macroF1,
      balancedAccuracy: classification.balancedAccuracy,
      sampleSizeWarning: buildSampleSizeWarning(
        scope,
        resolvedCount,
        minSampleSize,
      ),
    },
  };
}

function resolveAnchorTimestamp(
  release: HistoricalReleaseRecord,
  allowScheduledAnchorFallback: boolean,
): { anchorTimestampUtcMs: number; anchorSource: BacktestAnchorSource } | null {
  const effectiveSourcePublishedMs =
    release.sourcePublishedUtcMs ?? release.revision.sourcePublishedUtcMs;
  if (effectiveSourcePublishedMs !== null) {
    return {
      anchorTimestampUtcMs: effectiveSourcePublishedMs,
      anchorSource: 'source_published',
    };
  }
  if (allowScheduledAnchorFallback) {
    return {
      anchorTimestampUtcMs: release.scheduledReleaseUtcMs,
      anchorSource: 'scheduled_fallback',
    };
  }
  return null;
}

function buildEmptyResult(params: {
  datasetId: string;
  revisionPolicy: BacktestRevisionPolicy;
  evaluationAsOfUtcMs: number;
  minSampleSize: number;
  horizonsEvaluated: readonly BacktestHorizon[];
  rejectedRecords: BacktestValidationError[];
}): BacktestRunResult {
  const usdMetricsByHorizon = {} as Record<
    BacktestHorizon,
    UsdDirectionMetrics
  >;
  const baselinesByHorizon = {} as Record<
    BacktestHorizon,
    BacktestBaselineSuite
  >;
  const randomWalkEconomic = computeRandomWalkEconomicBaseline(
    [],
    params.minSampleSize,
    'baseline:random_walk_economic',
  );
  const sampleSizeWarnings: SampleSizeWarning[] = [];

  const econMetrics = computeEconomicMetrics(
    [],
    'economic_forecast:ALL_USD',
    params.minSampleSize,
  );
  if (econMetrics.sampleSizeWarning) {
    sampleSizeWarnings.push(econMetrics.sampleSizeWarning);
  }

  for (const horizon of USD_REACTION_HORIZONS) {
    const { metrics } = computeUsdMetrics(
      [],
      `usd_reaction:ALL_USD:${horizon}`,
      params.minSampleSize,
    );
    usdMetricsByHorizon[horizon] = metrics;
    baselinesByHorizon[horizon] = {
      alwaysNeutralUsd: computeUsdBaseline({
        baselineId: 'always_neutral',
        scope: `baseline:always_neutral:${horizon}`,
        observedDirections: [],
        minSampleSize: params.minSampleSize,
      }),
      majorityClassUsd: computeUsdBaseline({
        baselineId: 'majority_class',
        scope: `baseline:majority_class:${horizon}`,
        observedDirections: [],
        minSampleSize: params.minSampleSize,
      }),
      randomWalkEconomic,
    };
    if (params.horizonsEvaluated.includes(horizon) && metrics.sampleSizeWarning) {
      sampleSizeWarnings.push(metrics.sampleSizeWarning);
    }
  }

  return {
    runType: 'historical_backtest',
    verificationTag: 'unverified_historical_backtest',
    datasetId: params.datasetId,
    revisionPolicy: params.revisionPolicy,
    evaluationAsOfUtcMs: params.evaluationAsOfUtcMs,
    minSampleSize: params.minSampleSize,
    appliedPointTolerance: DEFAULT_POINT_FORECAST_TOLERANCE,
    appliedNeutralDeadbandPct: DEFAULT_USD_NEUTRAL_DEADBAND_PCT,
    horizonsEvaluated: [...params.horizonsEvaluated],
    ok: params.rejectedRecords.length === 0,
    rejectedRecords: params.rejectedRecords,
    evaluatedRecords: [],
    economicMetrics: econMetrics,
    usdMetricsByHorizon,
    baselinesByHorizon,
    randomWalkEconomicBaseline: randomWalkEconomic,
    indicatorSummaries: [],
    scoringEngineBuckets: [],
    scoringEngineDiagnostics: {
      revisionPolicy: params.revisionPolicy,
      totalInputCount: 0,
      economic: {
        inputCount: 0,
        selectedCount: 0,
        skippedMalformedCount: 0,
        skippedByRevisionPolicyCount: 0,
        supersededByNewerRevisionCount: 0,
        skippedMalformedIds: [],
      },
      usdReaction: {
        inputCount: 0,
        selectedCount: 0,
        skippedMalformedCount: 0,
        skippedByRevisionPolicyCount: 0,
        supersededByNewerRevisionCount: 0,
        skippedMalformedIds: [],
      },
    },
    missingDataCounts: {
      missingActualValues: 0,
      missingForecastValues: 0,
      missingPreviousPeriodValues: 0,
      missingConsensusValues: 0,
      missingMarketSnapshots: 0,
      missingReleasePrices: 0,
      missingHorizonPricesByHorizon: createEmptyHorizonCounter(),
      pendingEconomicReleases: 0,
      pendingMarketHorizonsByHorizon: createEmptyHorizonCounter(),
      scheduledAnchorFallbackCount: 0,
      unknownVintageCount: 0,
      totalRejectedRecords: params.rejectedRecords.length,
    },
    sampleSizeWarnings,
    limitations: [...BACKTEST_LIMITATIONS],
  };
}

function validateReleaseRecord(
  release: HistoricalReleaseRecord,
  config: {
    evaluationAsOfUtcMs: number;
    requireProvenance: boolean;
  },
  seenReleaseRevKeys: Set<string>,
): BacktestValidationError | null {
  if (!isValidDocId(release.releaseId)) {
    return createRejection(
      'invalid_id',
      'release',
      String(release.releaseId),
      `Invalid releaseId "${String(release.releaseId)}".`,
    );
  }
  if (!isValidDocId(release.indicatorId)) {
    return createRejection(
      'invalid_id',
      'release',
      release.releaseId,
      `Invalid indicatorId "${String(release.indicatorId)}" on release "${release.releaseId}".`,
    );
  }
  if (
    !Number.isInteger(release.revision.revisionNumber) ||
    release.revision.revisionNumber < 0
  ) {
    return createRejection(
      'invalid_revision_number',
      'release',
      release.releaseId,
      `Revision number must be a non-negative integer on release "${release.releaseId}".`,
    );
  }
  if (
    release.revision.revisionNumber === 0 &&
    release.revision.vintageStatus === 'revised'
  ) {
    return createRejection(
      'invalid_vintage_consistency',
      'release',
      release.releaseId,
      `Release "${release.releaseId}" revision 0 cannot be labeled vintageStatus="revised".`,
    );
  }
  if (
    release.revision.revisionNumber > 0 &&
    release.revision.vintageStatus === 'first_release'
  ) {
    return createRejection(
      'invalid_vintage_consistency',
      'release',
      release.releaseId,
      `Release "${release.releaseId}" revision ${release.revision.revisionNumber} cannot be labeled vintageStatus="first_release".`,
    );
  }

  const dedupKey = `${release.releaseId}__rev${release.revision.revisionNumber}`;
  if (seenReleaseRevKeys.has(dedupKey)) {
    return createRejection(
      'duplicate_release_revision',
      'release',
      dedupKey,
      `Duplicate historical release revision "${dedupKey}".`,
    );
  }
  seenReleaseRevKeys.add(dedupKey);

  if (!isValidUtcMs(release.scheduledReleaseUtcMs)) {
    return createRejection(
      'invalid_release_timestamp',
      'release',
      dedupKey,
      `Invalid scheduledReleaseUtcMs on release "${dedupKey}".`,
    );
  }

  if (
    release.sourcePublishedUtcMs !== null &&
    !isValidUtcMs(release.sourcePublishedUtcMs)
  ) {
    return createRejection(
      'invalid_release_timestamp',
      'release',
      dedupKey,
      `Invalid sourcePublishedUtcMs on release "${dedupKey}".`,
    );
  }

  if (
    release.revision.sourcePublishedUtcMs !== null &&
    !isValidUtcMs(release.revision.sourcePublishedUtcMs)
  ) {
    return createRejection(
      'invalid_release_timestamp',
      'release',
      dedupKey,
      `Invalid revision.sourcePublishedUtcMs on release "${dedupKey}".`,
    );
  }

  if (
    !isValidOptionalFiniteNumber(release.actualValue) ||
    !isValidOptionalFiniteNumber(release.previousPeriodValue) ||
    !isValidOptionalFiniteNumber(release.consensusValue) ||
    !isValidOptionalFiniteNumber(release.revision.revisedFromValue)
  ) {
    return createRejection(
      'invalid_numeric_value',
      'release',
      dedupKey,
      `Non-finite numeric value found on release "${dedupKey}".`,
    );
  }

  if (
    release.sourcePublishedUtcMs !== null &&
    release.revision.sourcePublishedUtcMs !== null &&
    release.sourcePublishedUtcMs !== release.revision.sourcePublishedUtcMs
  ) {
    return createRejection(
      'invalid_release_timestamp',
      'release',
      dedupKey,
      `Conflicting publication timestamps on release "${dedupKey}": sourcePublishedUtcMs (${release.sourcePublishedUtcMs}) does not match revision.sourcePublishedUtcMs (${release.revision.sourcePublishedUtcMs}).`,
    );
  }

  if (
    release.sourcePublishedUtcMs !== null &&
    release.sourcePublishedUtcMs > config.evaluationAsOfUtcMs
  ) {
    return createRejection(
      'future_release_after_evaluation',
      'release',
      dedupKey,
      `Release "${dedupKey}" publication timestamp (${release.sourcePublishedUtcMs}) is after evaluationAsOfUtcMs (${config.evaluationAsOfUtcMs}).`,
    );
  }

  if (
    release.revision.sourcePublishedUtcMs !== null &&
    release.revision.sourcePublishedUtcMs > config.evaluationAsOfUtcMs
  ) {
    return createRejection(
      'future_release_after_evaluation',
      'release',
      dedupKey,
      `Release "${dedupKey}" revision publication timestamp (${release.revision.sourcePublishedUtcMs}) is after evaluationAsOfUtcMs (${config.evaluationAsOfUtcMs}).`,
    );
  }

  const effectivePublishedMs =
    release.sourcePublishedUtcMs ?? release.revision.sourcePublishedUtcMs;
  if (
    effectivePublishedMs === null &&
    release.releaseStatus !== 'scheduled' &&
    release.actualValue !== null &&
    release.scheduledReleaseUtcMs > config.evaluationAsOfUtcMs
  ) {
    return createRejection(
      'future_release_after_evaluation',
      'release',
      dedupKey,
      `Release "${dedupKey}" carries an actualValue prior to its scheduledReleaseUtcMs relative to evaluationAsOfUtcMs.`,
    );
  }

  if (config.requireProvenance) {
    const hasUrl =
      isValidProvenanceUrl(release.sourceUrl) ||
      isValidProvenanceUrl(release.revision.sourceUrl);
    if (!hasUrl) {
      return createRejection(
        'missing_provenance_source',
        'release',
        dedupKey,
        `Release "${dedupKey}" is missing a valid http(s) sourceUrl provenance link.`,
      );
    }
  }

  return null;
}

function validateSnapshotRecord(
  snapshot: HistoricalMarketReactionPrices,
  config: {
    evaluationAsOfUtcMs: number;
    requireProvenance: boolean;
    allowScheduledAnchorFallback: boolean;
  },
  revisionsByReleaseId: ReadonlyMap<string, HistoricalReleaseRecord[]>,
  seenSnapshotIds: Set<string>,
  seenReleasePairKeys: Set<string>,
): { error: BacktestValidationError | null; rejectedReleasePairKey: string | null } {
  if (!isValidDocId(snapshot.snapshotId)) {
    return {
      error: createRejection(
        'invalid_id',
        'market_snapshot',
        String(snapshot.snapshotId),
        `Invalid snapshotId "${String(snapshot.snapshotId)}".`,
      ),
      rejectedReleasePairKey: null,
    };
  }
  if (!isValidDocId(snapshot.releaseId) || !isValidDocId(snapshot.indicatorId)) {
    return {
      error: createRejection(
        'invalid_id',
        'market_snapshot',
        snapshot.snapshotId,
        `Invalid releaseId or indicatorId on snapshot "${snapshot.snapshotId}".`,
      ),
      rejectedReleasePairKey: null,
    };
  }

  if (seenSnapshotIds.has(snapshot.snapshotId)) {
    return {
      error: createRejection(
        'duplicate_market_snapshot',
        'market_snapshot',
        snapshot.snapshotId,
        `Duplicate snapshotId "${snapshot.snapshotId}".`,
      ),
      rejectedReleasePairKey: null,
    };
  }
  seenSnapshotIds.add(snapshot.snapshotId);

  const normalizedPair = normalizePairSymbol(snapshot.pairSymbol);
  const convention = resolveUsdPairQuoteConvention(normalizedPair);
  if (!convention) {
    return {
      error: createRejection(
        'unknown_pair_symbol',
        'market_snapshot',
        snapshot.snapshotId,
        `Unknown or unsupported USD pair symbol "${snapshot.pairSymbol}" on snapshot "${snapshot.snapshotId}".`,
      ),
      rejectedReleasePairKey: null,
    };
  }

  const releasePairKey = `${snapshot.releaseId}__${normalizedPair}`;
  if (seenReleasePairKeys.has(releasePairKey)) {
    return {
      error: createRejection(
        'duplicate_market_snapshot',
        'market_snapshot',
        releasePairKey,
        `Duplicate market snapshot for release/pair "${releasePairKey}".`,
      ),
      rejectedReleasePairKey: null,
    };
  }
  seenReleasePairKeys.add(releasePairKey);

  if (!isValidUtcMs(snapshot.releaseTimestampUtcMs)) {
    return {
      error: createRejection(
        'invalid_snapshot_timestamp',
        'market_snapshot',
        snapshot.snapshotId,
        `Invalid releaseTimestampUtcMs on snapshot "${snapshot.snapshotId}".`,
      ),
      rejectedReleasePairKey: releasePairKey,
    };
  }
  if (snapshot.releaseTimestampUtcMs > config.evaluationAsOfUtcMs) {
    return {
      error: createRejection(
        'future_snapshot_after_evaluation',
        'market_snapshot',
        snapshot.snapshotId,
        `Snapshot "${snapshot.snapshotId}" releaseTimestampUtcMs exceeds evaluationAsOfUtcMs.`,
      ),
      rejectedReleasePairKey: releasePairKey,
    };
  }
  if (snapshot.collectedAtUtcMs !== null) {
    if (!isValidUtcMs(snapshot.collectedAtUtcMs)) {
      return {
        error: createRejection(
          'invalid_snapshot_timestamp',
          'market_snapshot',
          snapshot.snapshotId,
          `Invalid collectedAtUtcMs on snapshot "${snapshot.snapshotId}".`,
        ),
        rejectedReleasePairKey: releasePairKey,
      };
    }
    if (snapshot.collectedAtUtcMs < snapshot.releaseTimestampUtcMs) {
      return {
        error: createRejection(
          'invalid_snapshot_timestamp',
          'market_snapshot',
          snapshot.snapshotId,
          `Snapshot "${snapshot.snapshotId}" collectedAtUtcMs (${snapshot.collectedAtUtcMs}) is earlier than releaseTimestampUtcMs (${snapshot.releaseTimestampUtcMs}).`,
        ),
        rejectedReleasePairKey: releasePairKey,
      };
    }
    if (snapshot.collectedAtUtcMs > config.evaluationAsOfUtcMs) {
      return {
        error: createRejection(
          'future_snapshot_after_evaluation',
          'market_snapshot',
          snapshot.snapshotId,
          `Snapshot "${snapshot.snapshotId}" collectedAtUtcMs (${snapshot.collectedAtUtcMs}) exceeds evaluationAsOfUtcMs (${config.evaluationAsOfUtcMs}).`,
        ),
        rejectedReleasePairKey: releasePairKey,
      };
    }
  }

  // Cross-check snapshot indicatorId and releaseTimestampUtcMs against matched release
  const matchedRevisions = revisionsByReleaseId.get(snapshot.releaseId);
  if (matchedRevisions && matchedRevisions.length > 0) {
    const earliestRelease = matchedRevisions[0];
    if (snapshot.indicatorId !== earliestRelease.indicatorId) {
      return {
        error: createRejection(
          'indicator_mismatch',
          'market_snapshot',
          snapshot.snapshotId,
          `Snapshot "${snapshot.snapshotId}" indicatorId "${snapshot.indicatorId}" does not match release "${earliestRelease.releaseId}" indicatorId "${earliestRelease.indicatorId}".`,
        ),
        rejectedReleasePairKey: releasePairKey,
      };
    }

    if (earliestRelease.revision.revisionNumber === 0) {
      const anchor = resolveAnchorTimestamp(
        earliestRelease,
        config.allowScheduledAnchorFallback,
      );
      if (
        anchor &&
        snapshot.releaseTimestampUtcMs !== anchor.anchorTimestampUtcMs
      ) {
        return {
          error: createRejection(
            'invalid_snapshot_timestamp',
            'market_snapshot',
            snapshot.snapshotId,
            `Snapshot "${snapshot.snapshotId}" releaseTimestampUtcMs (${snapshot.releaseTimestampUtcMs}) does not match release "${earliestRelease.releaseId}" rev0 anchor timestamp (${anchor.anchorTimestampUtcMs}).`,
          ),
          rejectedReleasePairKey: releasePairKey,
        };
      }
    } else {
      const pubMs =
        earliestRelease.sourcePublishedUtcMs ??
        earliestRelease.revision.sourcePublishedUtcMs;
      const matchesScheduled =
        snapshot.releaseTimestampUtcMs === earliestRelease.scheduledReleaseUtcMs;
      const matchesPublished =
        pubMs !== null && snapshot.releaseTimestampUtcMs === pubMs;
      if (!matchesScheduled && !matchesPublished) {
        return {
          error: createRejection(
            'invalid_snapshot_timestamp',
            'market_snapshot',
            snapshot.snapshotId,
            `Snapshot "${snapshot.snapshotId}" releaseTimestampUtcMs (${snapshot.releaseTimestampUtcMs}) matches neither scheduledReleaseUtcMs (${earliestRelease.scheduledReleaseUtcMs}) nor publication timestamp (${String(pubMs)}) on release "${earliestRelease.releaseId}".`,
          ),
          rejectedReleasePairKey: releasePairKey,
        };
      }
    }
  }

  const priceFields: readonly (keyof Pick<
    HistoricalMarketReactionPrices,
    'priceAtRelease' | 'priceAt15m' | 'priceAt30m' | 'priceAt1h' | 'priceAt4h'
  >)[] = [
    'priceAtRelease',
    'priceAt15m',
    'priceAt30m',
    'priceAt1h',
    'priceAt4h',
  ];
  for (const field of priceFields) {
    if (!isValidOptionalPositivePrice(snapshot[field])) {
      return {
        error: createRejection(
          'invalid_price',
          'market_snapshot',
          snapshot.snapshotId,
          `Invalid ${field} ("${String(snapshot[field])}") on snapshot "${snapshot.snapshotId}". Prices must be finite and strictly > 0, or null when missing.`,
        ),
        rejectedReleasePairKey: releasePairKey,
      };
    }
  }

  if (config.requireProvenance) {
    if (
      !isValidNonEmptyText(snapshot.sourceName) ||
      !isValidProvenanceUrl(snapshot.sourceUrl)
    ) {
      return {
        error: createRejection(
          'missing_provenance_source',
          'market_snapshot',
          snapshot.snapshotId,
          `Snapshot "${snapshot.snapshotId}" requires non-empty sourceName and valid http(s) sourceUrl.`,
        ),
        rejectedReleasePairKey: releasePairKey,
      };
    }
  }

  return { error: null, rejectedReleasePairKey: null };
}

function validateForecastRecord(
  forecast: HistoricalForecastInput,
  revisionsByReleaseId: ReadonlyMap<string, HistoricalReleaseRecord[]>,
  evaluationAsOfUtcMs: number,
  seenForecastIds: Set<string>,
  seenOwnerReleasePairs: Set<string>,
): BacktestValidationError | null {
  if (
    !isValidDocId(forecast.forecastId) ||
    !isValidDocId(forecast.ownerId) ||
    !isValidDocId(forecast.indicatorId) ||
    !isValidDocId(forecast.releaseId)
  ) {
    return createRejection(
      'invalid_id',
      'forecast',
      String(forecast.forecastId),
      `Invalid identifier(s) on forecast "${String(forecast.forecastId)}".`,
    );
  }

  if (seenForecastIds.has(forecast.forecastId)) {
    return createRejection(
      'duplicate_forecast',
      'forecast',
      forecast.forecastId,
      `Duplicate forecastId "${forecast.forecastId}".`,
    );
  }
  seenForecastIds.add(forecast.forecastId);

  const normalizedPair = normalizePairSymbol(forecast.usdPairScope);
  if (!resolveUsdPairQuoteConvention(normalizedPair)) {
    return createRejection(
      'unknown_pair_symbol',
      'forecast',
      forecast.forecastId,
      `Unknown or unsupported USD pair "${forecast.usdPairScope}" on forecast "${forecast.forecastId}".`,
    );
  }

  const ownerReleasePairKey = `${forecast.ownerId}::${forecast.releaseId}::${normalizedPair}`;
  if (seenOwnerReleasePairs.has(ownerReleasePairKey)) {
    return createRejection(
      'duplicate_forecast',
      'forecast',
      ownerReleasePairKey,
      `Duplicate forecast for owner/release/pair "${ownerReleasePairKey}".`,
    );
  }
  seenOwnerReleasePairs.add(ownerReleasePairKey);

  if (
    !isValidUtcMs(forecast.submittedAtUtcMs) ||
    !isValidUtcMs(forecast.informationCutoffUtcMs)
  ) {
    return createRejection(
      'invalid_forecast_timestamp',
      'forecast',
      forecast.forecastId,
      `Invalid submittedAtUtcMs or informationCutoffUtcMs on forecast "${forecast.forecastId}".`,
    );
  }

  if (forecast.submittedAtUtcMs > evaluationAsOfUtcMs) {
    return createRejection(
      'invalid_forecast_timestamp',
      'forecast',
      forecast.forecastId,
      `Forecast "${forecast.forecastId}" submittedAtUtcMs exceeds evaluationAsOfUtcMs.`,
    );
  }

  if (forecast.informationCutoffUtcMs > forecast.submittedAtUtcMs) {
    return createRejection(
      'look_ahead_information_cutoff',
      'forecast',
      forecast.forecastId,
      `Look-ahead violation on forecast "${forecast.forecastId}": informationCutoffUtcMs (${forecast.informationCutoffUtcMs}) exceeds submittedAtUtcMs (${forecast.submittedAtUtcMs}).`,
    );
  }

  if (
    !isValidOptionalFiniteNumber(forecast.forecastValue) ||
    !isValidOptionalFiniteNumber(forecast.forecastRangeLow) ||
    !isValidOptionalFiniteNumber(forecast.forecastRangeHigh)
  ) {
    return createRejection(
      'invalid_numeric_value',
      'forecast',
      forecast.forecastId,
      `Non-finite numeric value found on forecast "${forecast.forecastId}".`,
    );
  }

  if (
    forecast.forecastRangeLow !== null &&
    forecast.forecastRangeHigh !== null &&
    forecast.forecastRangeLow > forecast.forecastRangeHigh
  ) {
    return createRejection(
      'invalid_range',
      'forecast',
      forecast.forecastId,
      `Invalid forecast range on "${forecast.forecastId}": low (${forecast.forecastRangeLow}) exceeds high (${forecast.forecastRangeHigh}).`,
    );
  }

  const releaseRevisions = revisionsByReleaseId.get(forecast.releaseId);
  if (!releaseRevisions || releaseRevisions.length === 0) {
    return createRejection(
      'missing_release_reference',
      'forecast',
      forecast.forecastId,
      `Forecast "${forecast.forecastId}" references missing or rejected release "${forecast.releaseId}".`,
    );
  }

  const refRelease = releaseRevisions[0];
  if (refRelease.indicatorId !== forecast.indicatorId) {
    return createRejection(
      'indicator_mismatch',
      'forecast',
      forecast.forecastId,
      `Forecast "${forecast.forecastId}" indicatorId "${forecast.indicatorId}" does not match release "${refRelease.releaseId}" indicatorId "${refRelease.indicatorId}".`,
    );
  }

  if (refRelease.referencePeriod !== forecast.referencePeriod) {
    return createRejection(
      'reference_period_mismatch',
      'forecast',
      forecast.forecastId,
      `Forecast "${forecast.forecastId}" referencePeriod "${forecast.referencePeriod}" does not match release "${refRelease.releaseId}" referencePeriod "${refRelease.referencePeriod}".`,
    );
  }

  // Anti-look-ahead checks against all revisions of this release
  for (const rev of releaseRevisions) {
    if (forecast.submittedAtUtcMs >= rev.scheduledReleaseUtcMs) {
      return createRejection(
        'look_ahead_forecast_after_release',
        'forecast',
        forecast.forecastId,
        `Look-ahead violation on forecast "${forecast.forecastId}": submittedAtUtcMs (${forecast.submittedAtUtcMs}) >= scheduledReleaseUtcMs (${rev.scheduledReleaseUtcMs}).`,
      );
    }
    if (forecast.informationCutoffUtcMs >= rev.scheduledReleaseUtcMs) {
      return createRejection(
        'look_ahead_information_cutoff',
        'forecast',
        forecast.forecastId,
        `Look-ahead violation on forecast "${forecast.forecastId}": informationCutoffUtcMs (${forecast.informationCutoffUtcMs}) >= scheduledReleaseUtcMs (${rev.scheduledReleaseUtcMs}).`,
      );
    }
    for (const pubMs of [
      rev.sourcePublishedUtcMs,
      rev.revision.sourcePublishedUtcMs,
    ]) {
      if (pubMs !== null && forecast.submittedAtUtcMs >= pubMs) {
        return createRejection(
          'look_ahead_forecast_after_actual_publication',
          'forecast',
          forecast.forecastId,
          `Look-ahead violation on forecast "${forecast.forecastId}": submittedAtUtcMs (${forecast.submittedAtUtcMs}) >= sourcePublishedUtcMs (${pubMs}).`,
        );
      }
      if (pubMs !== null && forecast.informationCutoffUtcMs >= pubMs) {
        return createRejection(
          'look_ahead_information_cutoff',
          'forecast',
          forecast.forecastId,
          `Look-ahead violation on forecast "${forecast.forecastId}": informationCutoffUtcMs (${forecast.informationCutoffUtcMs}) >= sourcePublishedUtcMs (${pubMs}).`,
        );
      }
    }
  }

  return null;
}

function selectReleaseForPolicy(
  revisions: readonly HistoricalReleaseRecord[],
  policy: BacktestRevisionPolicy,
): HistoricalReleaseRecord | null {
  if (revisions.length === 0) {
    return null;
  }
  if (policy === 'initial_release_only') {
    return revisions.find((r) => r.revision.revisionNumber === 0) ?? null;
  }
  let latest = revisions[0];
  for (let i = 1; i < revisions.length; i += 1) {
    if (revisions[i].revision.revisionNumber > latest.revision.revisionNumber) {
      latest = revisions[i];
    }
  }
  return latest;
}

/**
 * Executes a strictly isolated, deterministic historical backtest over the provided dataset.
 * Never reads Date.now(), never writes to Firestore, never makes network requests,
 * and never mutates caller inputs.
 */
export function runHistoricalBacktest(
  dataset: BacktestDatasetInput,
  config: BacktestConfig,
): BacktestRunResult {
  const rawMinSampleSize = config.minSampleSize ?? DEFAULT_MIN_SAMPLE_SIZE;
  const requireProvenance = config.requireProvenance ?? true;
  const allowScheduledAnchorFallback =
    config.allowScheduledAnchorFallback ?? true;
  const includeAllUsdRollup = config.includeAllUsdRollup ?? true;
  const horizonsEvaluated: readonly BacktestHorizon[] =
    config.horizons && config.horizons.length > 0
      ? USD_REACTION_HORIZONS.filter((h) => config.horizons!.includes(h))
      : USD_REACTION_HORIZONS;

  const rejectedRecords: BacktestValidationError[] = [];

  if (!isValidUtcMs(config.evaluationAsOfUtcMs)) {
    rejectedRecords.push(
      createRejection(
        'invalid_evaluation_timestamp',
        'config',
        dataset.datasetId,
        `Invalid evaluationAsOfUtcMs "${String(config.evaluationAsOfUtcMs)}". Backtesting requires an explicit finite non-negative integer UTC millisecond timestamp.`,
      ),
    );
  }

  if (
    typeof rawMinSampleSize !== 'number' ||
    !Number.isFinite(rawMinSampleSize) ||
    !Number.isInteger(rawMinSampleSize) ||
    rawMinSampleSize <= 0
  ) {
    rejectedRecords.push(
      createRejection(
        'invalid_numeric_value',
        'config',
        dataset.datasetId,
        `Invalid minSampleSize "${String(config.minSampleSize)}". Expected a positive finite integer.`,
      ),
    );
  }

  if (rejectedRecords.length > 0) {
    return buildEmptyResult({
      datasetId: dataset.datasetId,
      revisionPolicy: config.revisionPolicy,
      evaluationAsOfUtcMs: isValidUtcMs(config.evaluationAsOfUtcMs)
        ? config.evaluationAsOfUtcMs
        : 0,
      minSampleSize: DEFAULT_MIN_SAMPLE_SIZE,
      horizonsEvaluated,
      rejectedRecords: sortRejectedRecords(rejectedRecords),
    });
  }

  const minSampleSize = rawMinSampleSize;

  // 1. Sort canonically, validate, enforce cross-revision consistency, and index releases
  const canonicalReleases = sortReleasesCanonically(dataset.releases);
  const seenReleaseRevKeys = new Set<string>();
  const revisionsByReleaseId = new Map<string, HistoricalReleaseRecord[]>();
  const canonicalReleaseMeta = new Map<
    string,
    { indicatorId: string; referencePeriod: string }
  >();

  for (const release of canonicalReleases) {
    const err = validateReleaseRecord(
      release,
      {
        evaluationAsOfUtcMs: config.evaluationAsOfUtcMs,
        requireProvenance,
      },
      seenReleaseRevKeys,
    );
    if (err) {
      rejectedRecords.push(err);
      continue;
    }

    const baseMeta = canonicalReleaseMeta.get(release.releaseId);
    if (!baseMeta) {
      canonicalReleaseMeta.set(release.releaseId, {
        indicatorId: release.indicatorId,
        referencePeriod: release.referencePeriod,
      });
    } else {
      if (release.indicatorId !== baseMeta.indicatorId) {
        rejectedRecords.push(
          createRejection(
            'indicator_mismatch',
            'release',
            `${release.releaseId}__rev${release.revision.revisionNumber}`,
            `Cross-revision indicatorId mismatch on release "${release.releaseId}" rev${release.revision.revisionNumber}: got "${release.indicatorId}", expected "${baseMeta.indicatorId}".`,
          ),
        );
        continue;
      }
      if (release.referencePeriod !== baseMeta.referencePeriod) {
        rejectedRecords.push(
          createRejection(
            'reference_period_mismatch',
            'release',
            `${release.releaseId}__rev${release.revision.revisionNumber}`,
            `Cross-revision referencePeriod mismatch on release "${release.releaseId}" rev${release.revision.revisionNumber}: got "${release.referencePeriod}", expected "${baseMeta.referencePeriod}".`,
          ),
        );
        continue;
      }
    }

    const existing = revisionsByReleaseId.get(release.releaseId);
    if (existing) {
      existing.push(release);
    } else {
      revisionsByReleaseId.set(release.releaseId, [release]);
    }
  }
  // Sort revisions ascending by revisionNumber for deterministic ordering
  for (const revs of revisionsByReleaseId.values()) {
    revs.sort((a, b) => a.revision.revisionNumber - b.revision.revisionNumber);
  }

  // 2. Sort canonically, validate, and index market snapshots deterministically
  const canonicalSnapshots = sortSnapshotsCanonically(dataset.marketSnapshots);
  const seenSnapshotIds = new Set<string>();
  const seenReleasePairKeys = new Set<string>();
  const rejectedSnapshotReleasePairs = new Set<string>();
  const snapshotByReleasePair = new Map<
    string,
    HistoricalMarketReactionPrices
  >();
  for (const snapshot of canonicalSnapshots) {
    const validated = validateSnapshotRecord(
      snapshot,
      {
        evaluationAsOfUtcMs: config.evaluationAsOfUtcMs,
        requireProvenance,
        allowScheduledAnchorFallback,
      },
      revisionsByReleaseId,
      seenSnapshotIds,
      seenReleasePairKeys,
    );
    if (validated.error) {
      rejectedRecords.push(validated.error);
      if (validated.rejectedReleasePairKey) {
        rejectedSnapshotReleasePairs.add(validated.rejectedReleasePairKey);
      }
      continue;
    }
    const normalizedPair = normalizePairSymbol(snapshot.pairSymbol);
    snapshotByReleasePair.set(
      `${snapshot.releaseId}__${normalizedPair}`,
      snapshot,
    );
  }

  // 3. Sort canonically and validate forecasts with strict anti-look-ahead enforcement
  const canonicalForecasts = sortForecastsCanonically(dataset.forecasts);
  const seenForecastIds = new Set<string>();
  const seenOwnerReleasePairs = new Set<string>();
  const validForecasts: HistoricalForecastInput[] = [];
  for (const forecast of canonicalForecasts) {
    const err = validateForecastRecord(
      forecast,
      revisionsByReleaseId,
      config.evaluationAsOfUtcMs,
      seenForecastIds,
      seenOwnerReleasePairs,
    );
    if (err) {
      rejectedRecords.push(err);
      continue;
    }
    validForecasts.push(forecast);
  }

  // Deterministic execution sort of valid forecasts
  validForecasts.sort((a, b) => {
    const bySubmit = a.submittedAtUtcMs - b.submittedAtUtcMs;
    if (bySubmit !== 0) return bySubmit;
    return a.forecastId.localeCompare(b.forecastId);
  });

  // 4. Score all valid revisions for F-03 parity diagnostics,
  //    while keeping evaluatedRecords strictly isolated to the requested revisionPolicy.
  const evaluatedRecords: BacktestEvaluatedRecord[] = [];
  const allRevisionEvaluableInputs: EvaluableRecordInput[] = [];
  const seenReleaseMissingKeys = new Set<string>();
  const seenSnapshotMissingKeys = new Set<string>();
  const seenHorizonMissingKeys = new Set<string>();
  const seenHorizonPendingKeys = new Set<string>();

  const missingDataCounts: BacktestMissingDataCounts = {
    missingActualValues: 0,
    missingForecastValues: 0,
    missingPreviousPeriodValues: 0,
    missingConsensusValues: 0,
    missingMarketSnapshots: 0,
    missingReleasePrices: 0,
    missingHorizonPricesByHorizon: createEmptyHorizonCounter(),
    pendingEconomicReleases: 0,
    pendingMarketHorizonsByHorizon: createEmptyHorizonCounter(),
    scheduledAnchorFallbackCount: 0,
    unknownVintageCount: 0,
    totalRejectedRecords: rejectedRecords.length,
  };

  for (const forecast of validForecasts) {
    const revisions = revisionsByReleaseId.get(forecast.releaseId) ?? [];
    const selectedForPolicy = selectReleaseForPolicy(
      revisions,
      config.revisionPolicy,
    );
    const normalizedPair = normalizePairSymbol(forecast.usdPairScope);
    const releasePairKey = `${forecast.releaseId}__${normalizedPair}`;
    const snapshot = snapshotByReleasePair.get(releasePairKey) ?? null;
    const matchedSnapshot =
      snapshot && snapshot.indicatorId === forecast.indicatorId
        ? snapshot
        : null;
    const snapshotWasRejected =
      !matchedSnapshot && rejectedSnapshotReleasePairs.has(releasePairKey);

    for (const release of revisions) {
      const isSelectedPolicyRevision =
        selectedForPolicy !== null &&
        release.revision.revisionNumber ===
          selectedForPolicy.revision.revisionNumber;

      const anchor = resolveAnchorTimestamp(
        release,
        allowScheduledAnchorFallback,
      );
      if (!anchor) {
        if (isSelectedPolicyRevision) {
          rejectedRecords.push(
            createRejection(
              'invalid_release_timestamp',
              'release',
              `${release.releaseId}__rev${release.revision.revisionNumber}`,
              `Release "${release.releaseId}" has no sourcePublishedUtcMs and scheduled anchor fallback is disabled.`,
            ),
          );
        }
        continue;
      }

      // Canonical F-02 economic forecast scoring (locked tolerance = 0)
      const economicScore = scoreEconomicForecast(
        {
          lockState: 'locked',
          forecastValue: forecast.forecastValue,
          forecastRangeLow: forecast.forecastRangeLow,
          forecastRangeHigh: forecast.forecastRangeHigh,
          actualValue: release.actualValue,
          releaseStatus: release.releaseStatus,
          scheduledReleaseUtcMs: release.scheduledReleaseUtcMs,
          evaluationAsOfUtcMs: config.evaluationAsOfUtcMs,
        },
        {
          mode: 'auto',
          pointTolerance: DEFAULT_POINT_FORECAST_TOLERANCE,
        },
      );

      if (isSelectedPolicyRevision) {
        // Release-level missing/status counts deduplicated by (releaseId, revisionNumber)
        const releaseMissingKey = `${release.releaseId}__rev${release.revision.revisionNumber}`;
        if (!seenReleaseMissingKeys.has(releaseMissingKey)) {
          seenReleaseMissingKeys.add(releaseMissingKey);
          if (release.revision.vintageStatus === 'unknown_vintage') {
            missingDataCounts.unknownVintageCount += 1;
          }
          if (anchor.anchorSource === 'scheduled_fallback') {
            missingDataCounts.scheduledAnchorFallbackCount += 1;
          }
          if (economicScore.outcome === 'pending') {
            missingDataCounts.pendingEconomicReleases += 1;
          }
          if (
            release.actualValue === null &&
            release.releaseStatus !== 'scheduled'
          ) {
            missingDataCounts.missingActualValues += 1;
          }
          if (release.previousPeriodValue === null) {
            missingDataCounts.missingPreviousPeriodValues += 1;
          }
          if (release.consensusValue === null) {
            missingDataCounts.missingConsensusValues += 1;
          }
        }

        // Forecast-level missing forecast input count
        if (
          forecast.forecastValue === null &&
          forecast.forecastRangeLow === null &&
          forecast.forecastRangeHigh === null
        ) {
          missingDataCounts.missingForecastValues += 1;
        }

        // Market-snapshot-level missing counts deduplicated by (releaseId, pairSymbol)
        if (!seenSnapshotMissingKeys.has(releasePairKey)) {
          seenSnapshotMissingKeys.add(releasePairKey);
          if (!matchedSnapshot && !snapshotWasRejected) {
            missingDataCounts.missingMarketSnapshots += 1;
          } else if (matchedSnapshot && matchedSnapshot.priceAtRelease === null) {
            missingDataCounts.missingReleasePrices += 1;
          }
        }
      }

      for (const horizon of horizonsEvaluated) {
        const prices = matchedSnapshot
          ? extractSnapshotPriceForHorizon(matchedSnapshot, horizon)
          : { priceAtRelease: null, priceAtHorizon: null };

        // Canonical F-01 USD market reaction scoring (locked deadband = 0.05%, canonical pair convention)
        const usdScore = scoreUsdMarketReaction(
          {
            lockState: 'locked',
            usdDirectionPrediction: forecast.usdDirectionPrediction,
            pairSymbol: normalizedPair,
            horizon,
            releaseTimestampUtcMs: anchor.anchorTimestampUtcMs,
            evaluationAsOfUtcMs: config.evaluationAsOfUtcMs,
            priceAtRelease: prices.priceAtRelease,
            priceAtHorizon: prices.priceAtHorizon,
          },
          {
            neutralDeadbandPct: DEFAULT_USD_NEUTRAL_DEADBAND_PCT,
          },
        );

        const evaluationId = buildRevisionAwareEvaluationId({
          forecastId: forecast.forecastId,
          releaseId: release.releaseId,
          revisionNumber: release.revision.revisionNumber,
          horizon,
        });

        allRevisionEvaluableInputs.push({
          id: evaluationId,
          ownerUid: forecast.ownerId,
          forecastId: forecast.forecastId,
          releaseId: release.releaseId,
          indicatorId: forecast.indicatorId,
          evaluationHorizon: horizon,
          economicOutcome: economicScore.outcome,
          usdReactionOutcome: usdScore.outcome,
          verificationTier: 'personal_unverified',
          revisionNumber: release.revision.revisionNumber,
        });

        if (!isSelectedPolicyRevision) {
          continue;
        }

        const horizonPairKey = `${releasePairKey}__${horizon}`;
        if (usdScore.outcome === 'pending') {
          if (!seenHorizonPendingKeys.has(horizonPairKey)) {
            seenHorizonPendingKeys.add(horizonPairKey);
            missingDataCounts.pendingMarketHorizonsByHorizon[horizon] += 1;
          }
        } else if (usdScore.reason === 'missing_horizon_price') {
          if (!seenHorizonMissingKeys.has(horizonPairKey)) {
            seenHorizonMissingKeys.add(horizonPairKey);
            missingDataCounts.missingHorizonPricesByHorizon[horizon] += 1;
          }
        }

        evaluatedRecords.push({
          evaluationId,
          runType: 'historical_backtest',
          verificationTag: 'unverified_historical_backtest',
          forecastId: forecast.forecastId,
          ownerId: forecast.ownerId,
          releaseId: release.releaseId,
          indicatorId: forecast.indicatorId,
          referencePeriod: forecast.referencePeriod,
          revisionNumber: release.revision.revisionNumber,
          vintageStatus: release.revision.vintageStatus,
          horizon,
          pairSymbol: normalizedPair,
          snapshotId: matchedSnapshot?.snapshotId ?? null,
          anchorSource: anchor.anchorSource,
          anchorTimestampUtcMs: anchor.anchorTimestampUtcMs,
          economicOutcome: economicScore.outcome,
          economicReason: economicScore.reason,
          economicErrorAmount: economicScore.economicErrorAmount,
          absoluteErrorAmount: economicScore.absoluteErrorAmount,
          rangeBoundaryDistance: economicScore.rangeBoundaryDistance,
          usdReactionOutcome: usdScore.outcome,
          usdReactionReason: usdScore.reason,
          usdHorizonChangePct: usdScore.usdHorizonChangePct,
          usdEffectiveChangePct: usdScore.usdEffectiveChangePct,
          predictedUsdDirection: forecast.usdDirectionPrediction,
          observedUsdDirection: usdScore.observedUsdDirection,
          forecastValue: forecast.forecastValue,
          actualValue: release.actualValue,
          previousPeriodValue: release.previousPeriodValue,
          consensusValue: release.consensusValue,
          appliedPointTolerance: economicScore.appliedPointTolerance,
          appliedNeutralDeadbandPct: usdScore.appliedNeutralDeadbandPct,
          appliedQuoteConvention: usdScore.appliedQuoteConvention,
        });
      }
    }
  }

  const sortedRejectedRecords = sortRejectedRecords(rejectedRecords);
  missingDataCounts.totalRejectedRecords = sortedRejectedRecords.length;

  // Deterministic ordering of evaluated records
  evaluatedRecords.sort((a, b) => a.evaluationId.localeCompare(b.evaluationId));

  // Deduplicate economic rows to 1 per (owner, forecast, release) so multi-horizon loops
  // never inflate economic forecast counts or error metrics.
  const uniqueEconomicRowsMap = new Map<string, BacktestEvaluatedRecord>();
  for (const row of evaluatedRecords) {
    const key = `${row.ownerId}::${row.forecastId}::${row.releaseId}`;
    if (!uniqueEconomicRowsMap.has(key)) {
      uniqueEconomicRowsMap.set(key, row);
    }
  }
  const uniqueEconomicRows = Array.from(uniqueEconomicRowsMap.values());

  // 5. Compute overall economic metrics and random-walk baseline
  const sampleSizeWarnings: SampleSizeWarning[] = [];
  const economicMetrics = computeEconomicMetrics(
    uniqueEconomicRows,
    'economic_forecast:ALL_USD',
    minSampleSize,
  );
  if (economicMetrics.sampleSizeWarning) {
    sampleSizeWarnings.push(economicMetrics.sampleSizeWarning);
  }

  const eligibleRandomWalkRows = uniqueEconomicRows
    .filter((r) => r.economicOutcome !== 'pending')
    .map((r) => ({
      actualValue: r.actualValue,
      previousPeriodValue: r.previousPeriodValue,
      isPending: r.economicOutcome === 'pending',
    }));
  const randomWalkEconomicBaseline = computeRandomWalkEconomicBaseline(
    eligibleRandomWalkRows,
    minSampleSize,
    'baseline:random_walk_economic',
  );
  if (randomWalkEconomicBaseline.sampleSizeWarning) {
    sampleSizeWarnings.push(randomWalkEconomicBaseline.sampleSizeWarning);
  }

  // 6. Compute per-horizon USD metrics & baselines
  const usdMetricsByHorizon = {} as Record<
    BacktestHorizon,
    UsdDirectionMetrics
  >;
  const baselinesByHorizon = {} as Record<
    BacktestHorizon,
    BacktestBaselineSuite
  >;

  for (const horizon of USD_REACTION_HORIZONS) {
    const horizonRows = evaluatedRecords.filter((r) => r.horizon === horizon);
    const { metrics, observedDirections } = computeUsdMetrics(
      horizonRows,
      `usd_reaction:ALL_USD:${horizon}`,
      minSampleSize,
    );
    usdMetricsByHorizon[horizon] = metrics;

    baselinesByHorizon[horizon] = {
      alwaysNeutralUsd: computeUsdBaseline({
        baselineId: 'always_neutral',
        scope: `baseline:always_neutral:${horizon}`,
        observedDirections,
        minSampleSize,
      }),
      majorityClassUsd: computeUsdBaseline({
        baselineId: 'majority_class',
        scope: `baseline:majority_class:${horizon}`,
        observedDirections,
        minSampleSize,
      }),
      randomWalkEconomic: randomWalkEconomicBaseline,
    };

    if (
      horizonsEvaluated.includes(horizon) &&
      metrics.sampleSizeWarning
    ) {
      sampleSizeWarnings.push(metrics.sampleSizeWarning);
    }
  }

  // 7. Compute per-indicator summaries
  const indicatorIds = Array.from(
    new Set(uniqueEconomicRows.map((r) => r.indicatorId)),
  ).sort((a, b) => a.localeCompare(b));

  const indicatorSummaries: BacktestIndicatorSummary[] = indicatorIds.map(
    (indicatorId) => {
      const indWarnings: SampleSizeWarning[] = [];
      const indEconRows = uniqueEconomicRows.filter(
        (r) => r.indicatorId === indicatorId,
      );
      const indEconMetrics = computeEconomicMetrics(
        indEconRows,
        `economic_forecast:${indicatorId}`,
        minSampleSize,
      );
      if (indEconMetrics.sampleSizeWarning) {
        indWarnings.push(indEconMetrics.sampleSizeWarning);
      }

      const indUsdByHorizon = {} as Record<
        BacktestHorizon,
        UsdDirectionMetrics
      >;
      for (const horizon of USD_REACTION_HORIZONS) {
        const indHorizonRows = evaluatedRecords.filter(
          (r) => r.indicatorId === indicatorId && r.horizon === horizon,
        );
        const { metrics } = computeUsdMetrics(
          indHorizonRows,
          `usd_reaction:${indicatorId}:${horizon}`,
          minSampleSize,
        );
        indUsdByHorizon[horizon] = metrics;
        if (
          horizonsEvaluated.includes(horizon) &&
          metrics.sampleSizeWarning
        ) {
          indWarnings.push(metrics.sampleSizeWarning);
        }
      }

      return {
        indicatorId,
        economicMetrics: indEconMetrics,
        usdMetricsByHorizon: indUsdByHorizon,
        sampleSizeWarnings: indWarnings,
      };
    },
  );

  // 8. Delegate to F-03 aggregateAccuracySummariesWithDiagnostics for exact parity
  const { buckets, diagnostics } = aggregateAccuracySummariesWithDiagnostics(
    allRevisionEvaluableInputs,
    {
      revisionPolicy: config.revisionPolicy,
      includeAllUsdRollup,
      groupByOwner: false,
    },
  );

  return {
    runType: 'historical_backtest',
    verificationTag: 'unverified_historical_backtest',
    datasetId: dataset.datasetId,
    revisionPolicy: config.revisionPolicy,
    evaluationAsOfUtcMs: config.evaluationAsOfUtcMs,
    minSampleSize,
    appliedPointTolerance: DEFAULT_POINT_FORECAST_TOLERANCE,
    appliedNeutralDeadbandPct: DEFAULT_USD_NEUTRAL_DEADBAND_PCT,
    horizonsEvaluated: [...horizonsEvaluated],
    ok: sortedRejectedRecords.length === 0,
    rejectedRecords: sortedRejectedRecords,
    evaluatedRecords,
    economicMetrics,
    usdMetricsByHorizon,
    baselinesByHorizon,
    randomWalkEconomicBaseline,
    indicatorSummaries,
    scoringEngineBuckets: buckets,
    scoringEngineDiagnostics: diagnostics,
    missingDataCounts,
    sampleSizeWarnings,
    limitations: [...BACKTEST_LIMITATIONS],
  };
}
