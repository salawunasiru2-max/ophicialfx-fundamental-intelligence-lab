import type {
  AccuracyMetricScope,
  EconomicReleaseStatus,
  EvaluationOutcome,
  ForecastLockState,
  MarketSnapshotDoc,
  UsdDirectionPrediction,
  UsdReactionHorizon,
  VerificationTier,
} from '../types/macro';

/**
 * Pure, deterministic Forecast & USD Market Reaction Scoring Engine.
 *
 * Strictly zero Firestore writes, zero network calls, zero synthetic prices,
 * and zero Date.now() reads (callers supply explicit evaluationAsOfUtcMs).
 */

export const VALID_DOC_ID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;

export const USD_REACTION_HORIZONS: readonly UsdReactionHorizon[] = [
  '15m',
  '30m',
  '1h',
  '4h',
] as const;

export const USD_REACTION_HORIZON_MS: Readonly<
  Record<UsdReactionHorizon, number>
> = {
  '15m': 15 * 60 * 1000,
  '30m': 30 * 60 * 1000,
  '1h': 60 * 60 * 1000,
  '4h': 240 * 60 * 1000,
};

/**
 * Explicit inclusive tolerance around 0% for USD reaction direction classification.
 * Moves within [-0.05%, +0.05%] (5 basis points) reflect spread/microstructure noise
 * rather than sustained macro follow-through and classify as 'neutral'.
 */
export const DEFAULT_USD_NEUTRAL_DEADBAND_PCT = 0.05;

export const USD_NEUTRAL_DEADBAND_RATIONALE =
  'Moves with |usdEffectiveChangePct| <= 0.05% (5 basis points) are classified as neutral (noise/spread band); moves strictly > +0.05% are bullish USD and moves strictly < -0.05% are bearish USD.';

/**
 * Default tolerance for standalone point forecasts when no range bounds are specified.
 * Exact point match (0) unless the caller supplies an explicit non-negative tolerance.
 */
export const DEFAULT_POINT_FORECAST_TOLERANCE = 0;

export type UsdPairQuoteConvention =
  | 'usd_strengthens_with_price'
  | 'usd_weakens_with_price';

export const USD_PAIR_DIRECTION_CONVENTIONS: Readonly<
  Record<string, UsdPairQuoteConvention>
> = {
  DXY: 'usd_strengthens_with_price',
  USDJPY: 'usd_strengthens_with_price',
  USDCAD: 'usd_strengthens_with_price',
  USDCHF: 'usd_strengthens_with_price',
  USDMXN: 'usd_strengthens_with_price',
  USDSGD: 'usd_strengthens_with_price',
  USDNOK: 'usd_strengthens_with_price',
  USDSEK: 'usd_strengthens_with_price',
  USDTRY: 'usd_strengthens_with_price',
  USDZAR: 'usd_strengthens_with_price',
  EURUSD: 'usd_weakens_with_price',
  GBPUSD: 'usd_weakens_with_price',
  AUDUSD: 'usd_weakens_with_price',
  NZDUSD: 'usd_weakens_with_price',
};

export type TimestampLike =
  | number
  | Date
  | { toMillis(): number }
  | null
  | undefined;

export function normalizeZero(value: number): number {
  return Object.is(value, -0) ? 0 : value;
}

export function toFiniteNullableNumber(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return null;
  }
  return normalizeZero(value);
}

export function timestampLikeToMs(value: TimestampLike): number | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? Math.trunc(value) : null;
  }
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (
    typeof value === 'object' &&
    'toMillis' in value &&
    typeof value.toMillis === 'function'
  ) {
    const ms = value.toMillis();
    return typeof ms === 'number' && Number.isFinite(ms) ? ms : null;
  }
  return null;
}

export function normalizePairSymbol(pairSymbol: string): string {
  return pairSymbol
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

export function resolveUsdPairQuoteConvention(
  pairSymbol: string,
  explicitConvention?: UsdPairQuoteConvention,
): UsdPairQuoteConvention | null {
  if (explicitConvention !== undefined) {
    return explicitConvention;
  }
  const normalized = normalizePairSymbol(pairSymbol);
  return USD_PAIR_DIRECTION_CONVENTIONS[normalized] ?? null;
}

export interface RevisionAwareEvaluationIdInput {
  forecastId: string;
  releaseId: string;
  revisionNumber: number;
  horizon: UsdReactionHorizon;
}

export interface ParsedRevisionAwareEvaluationId {
  forecastId: string;
  revisionNumber: number;
  horizon: UsdReactionHorizon;
}

/**
 * Builds an immutable, revision-scoped and horizon-scoped document identifier
 * compliant with firestore.rules isValidId() (`^[a-zA-Z0-9_-]{1,128}$`).
 */
export function buildRevisionAwareEvaluationId(
  input: RevisionAwareEvaluationIdInput,
): string {
  const { forecastId, releaseId, revisionNumber, horizon } = input;

  if (!VALID_DOC_ID_PATTERN.test(forecastId)) {
    throw new Error(
      `Invalid forecastId "${forecastId}" for evaluation identifier.`,
    );
  }
  if (!VALID_DOC_ID_PATTERN.test(releaseId)) {
    throw new Error(
      `Invalid releaseId "${releaseId}" for evaluation identifier.`,
    );
  }
  if (!Number.isInteger(revisionNumber) || revisionNumber < 0) {
    throw new Error(
      `Invalid revisionNumber "${String(revisionNumber)}"; expected a non-negative integer.`,
    );
  }
  if (!USD_REACTION_HORIZONS.includes(horizon)) {
    throw new Error(`Invalid USD reaction horizon "${String(horizon)}".`);
  }

  const candidateId = `${forecastId}__rev${revisionNumber}__${horizon}`;
  if (candidateId.length > 128) {
    throw new Error(
      `Generated evaluation ID exceeds Firestore 128-character limit (${candidateId.length} chars): "${candidateId}".`,
    );
  }

  return candidateId;
}

export function parseRevisionAwareEvaluationId(
  evaluationId: string,
): ParsedRevisionAwareEvaluationId | null {
  if (
    typeof evaluationId !== 'string' ||
    !VALID_DOC_ID_PATTERN.test(evaluationId)
  ) {
    return null;
  }
  const match = /^([a-zA-Z0-9_-]+)__rev(0|[1-9]\d*)__(15m|30m|1h|4h)$/.exec(
    evaluationId,
  );
  if (!match) {
    return null;
  }
  const revisionNumber = Number(match[2]);
  if (
    !Number.isSafeInteger(revisionNumber) ||
    revisionNumber < 0 ||
    String(revisionNumber) !== match[2]
  ) {
    return null;
  }
  return {
    forecastId: match[1],
    revisionNumber,
    horizon: match[3] as UsdReactionHorizon,
  };
}

export interface AccuracySummaryIdInput {
  verificationTier: VerificationTier;
  ownerUid: string | null;
  indicatorScope: string;
  metricScope: AccuracyMetricScope;
  horizonScope: UsdReactionHorizon | 'release';
}

export function buildAccuracySummaryId(
  input: AccuracySummaryIdInput,
): string {
  const tierPrefix =
    input.verificationTier === 'admin_verified' ? 'verified' : 'personal';
  const ownerSegment = input.ownerUid ?? 'shared';

  if (!VALID_DOC_ID_PATTERN.test(ownerSegment)) {
    throw new Error(`Invalid ownerUid "${String(input.ownerUid)}" for summary ID.`);
  }
  if (!VALID_DOC_ID_PATTERN.test(input.indicatorScope)) {
    throw new Error(
      `Invalid indicatorScope "${input.indicatorScope}" for summary ID.`,
    );
  }
  if (input.metricScope === 'economic_forecast' && input.horizonScope !== 'release') {
    throw new Error(
      `economic_forecast accuracy summary must use horizonScope "release", got "${input.horizonScope}".`,
    );
  }
  if (input.metricScope === 'usd_reaction' && input.horizonScope === 'release') {
    throw new Error(
      'usd_reaction accuracy summary must specify an explicit reaction horizon (15m, 30m, 1h, or 4h).',
    );
  }

  const suffix =
    input.metricScope === 'economic_forecast'
      ? 'economic_forecast'
      : `usd_reaction__${input.horizonScope}`;
  const candidateId = `${tierPrefix}__${ownerSegment}__${input.indicatorScope}__${suffix}`;

  if (candidateId.length > 128) {
    throw new Error(
      `Generated summary ID exceeds Firestore 128-character limit (${candidateId.length} chars).`,
    );
  }
  return candidateId;
}

export type EconomicScoringMode = 'auto' | 'point' | 'range';

export type EconomicScoringReason =
  | 'scored_point_exact_or_tolerance'
  | 'scored_range_inclusive'
  | 'forecast_not_locked'
  | 'release_pending'
  | 'missing_actual_value'
  | 'missing_forecast_value'
  | 'incomplete_forecast_range'
  | 'invalid_forecast_range';

export interface EconomicScoreInput {
  lockState: ForecastLockState;
  forecastValue: number | null;
  forecastRangeLow: number | null;
  forecastRangeHigh: number | null;
  actualValue: number | null;
  releaseStatus: EconomicReleaseStatus;
  scheduledReleaseUtcMs?: number | null;
  evaluationAsOfUtcMs?: number | null;
}

export interface EconomicScoreOptions {
  mode?: EconomicScoringMode;
  pointTolerance?: number;
  allowRangeWithoutPointValue?: boolean;
}

export interface EconomicScoreResult {
  outcome: EvaluationOutcome;
  scoringModeUsed: 'point' | 'range' | 'none';
  reason: EconomicScoringReason;
  /** Signed release surprise: actualValue - forecastValue (null if either is missing) */
  economicErrorAmount: number | null;
  /** Unsigned magnitude: |actualValue - forecastValue| (null if either is missing) */
  absoluteErrorAmount: number | null;
  /** Signed distance outside [low, high]: 0 if inside inclusive range, <0 below low, >0 above high */
  rangeBoundaryDistance: number | null;
  appliedPointTolerance: number | null;
  firestoreRulesPersistableAsScored: boolean;
  firestoreRulesNote: string | null;
}

/**
 * Deterministic Economic Forecast Scorer.
 *
 * Rules:
 * - Forecast must be locked before scoring; drafts return 'inconclusive'.
 * - Scheduled releases with null actualValue return 'pending'.
 * - Missing actualValue (or missing forecast inputs) returns 'inconclusive' with null error;
 *   never converts null to 0.
 * - Range scoring uses explicit inclusive bounds [forecastRangeLow, forecastRangeHigh].
 * - Point scoring uses inclusive tolerance |actualValue - forecastValue| <= pointTolerance.
 * - Valid numeric 0 values for forecastValue, actualValue, or range bounds are preserved.
 */
export function scoreEconomicForecast(
  input: EconomicScoreInput,
  options: EconomicScoreOptions = {},
): EconomicScoreResult {
  const mode = options.mode ?? 'auto';
  const pointTolerance = options.pointTolerance ?? DEFAULT_POINT_FORECAST_TOLERANCE;
  const allowRangeWithoutPointValue =
    options.allowRangeWithoutPointValue ?? true;

  if (!Number.isFinite(pointTolerance) || pointTolerance < 0) {
    throw new Error(
      `pointTolerance must be a finite non-negative number, received "${String(pointTolerance)}".`,
    );
  }

  const forecastValue = toFiniteNullableNumber(input.forecastValue);
  const rangeLow = toFiniteNullableNumber(input.forecastRangeLow);
  const rangeHigh = toFiniteNullableNumber(input.forecastRangeHigh);
  const actualValue = toFiniteNullableNumber(input.actualValue);

  if (input.lockState !== 'locked') {
    return {
      outcome: 'inconclusive',
      scoringModeUsed: 'none',
      reason: 'forecast_not_locked',
      economicErrorAmount: null,
      absoluteErrorAmount: null,
      rangeBoundaryDistance: null,
      appliedPointTolerance: null,
      firestoreRulesPersistableAsScored: false,
      firestoreRulesNote:
        'Only locked pre-release forecasts can be scored as correct or incorrect.',
    };
  }

  if (input.releaseStatus === 'scheduled') {
    return {
      outcome: 'pending',
      scoringModeUsed: 'none',
      reason: 'release_pending',
      economicErrorAmount: null,
      absoluteErrorAmount: null,
      rangeBoundaryDistance: null,
      appliedPointTolerance: null,
      firestoreRulesPersistableAsScored: false,
      firestoreRulesNote: null,
    };
  }

  if (actualValue === null || input.releaseStatus === 'missing') {
    return {
      outcome: 'inconclusive',
      scoringModeUsed: 'none',
      reason: 'missing_actual_value',
      economicErrorAmount: null,
      absoluteErrorAmount: null,
      rangeBoundaryDistance: null,
      appliedPointTolerance: null,
      firestoreRulesPersistableAsScored: false,
      firestoreRulesNote: null,
    };
  }

  const signedError =
    forecastValue !== null ? normalizeZero(actualValue - forecastValue) : null;
  const absoluteError =
    signedError !== null ? normalizeZero(Math.abs(signedError)) : null;

  const hasLow = rangeLow !== null;
  const hasHigh = rangeHigh !== null;
  const hasCompleteRange = hasLow && hasHigh;
  const hasHalfRange = hasLow !== hasHigh;

  if (mode === 'point') {
    if (forecastValue === null) {
      return {
        outcome: 'inconclusive',
        scoringModeUsed: 'none',
        reason: 'missing_forecast_value',
        economicErrorAmount: null,
        absoluteErrorAmount: null,
        rangeBoundaryDistance: null,
        appliedPointTolerance: pointTolerance,
        firestoreRulesPersistableAsScored: false,
        firestoreRulesNote: null,
      };
    }

    const isCorrect = (absoluteError as number) <= pointTolerance;
    const outcome: EvaluationOutcome = isCorrect ? 'correct' : 'incorrect';
    const canonicalOutcome: EvaluationOutcome | null =
      hasHalfRange || (hasCompleteRange && rangeLow > rangeHigh)
        ? null
        : hasCompleteRange
          ? actualValue >= rangeLow && actualValue <= rangeHigh
            ? 'correct'
            : 'incorrect'
          : actualValue === forecastValue
            ? 'correct'
            : 'incorrect';
    return {
      outcome,
      scoringModeUsed: 'point',
      reason: 'scored_point_exact_or_tolerance',
      economicErrorAmount: signedError,
      absoluteErrorAmount: absoluteError,
      rangeBoundaryDistance: null,
      appliedPointTolerance: pointTolerance,
      firestoreRulesPersistableAsScored: canonicalOutcome === outcome,
      firestoreRulesNote:
        canonicalOutcome === outcome
          ? null
          : 'Explicit point mode or non-zero pointTolerance diverges from canonical Firestore scoring rules.',
    };
  }

  if (hasHalfRange) {
    return {
      outcome: 'inconclusive',
      scoringModeUsed: 'none',
      reason: 'incomplete_forecast_range',
      economicErrorAmount: signedError,
      absoluteErrorAmount: absoluteError,
      rangeBoundaryDistance: null,
      appliedPointTolerance: null,
      firestoreRulesPersistableAsScored: false,
      firestoreRulesNote:
        'Both forecastRangeLow and forecastRangeHigh are required when range bounds are provided.',
    };
  }

  if (hasCompleteRange) {
    if (rangeLow > rangeHigh) {
      return {
        outcome: 'inconclusive',
        scoringModeUsed: 'none',
        reason: 'invalid_forecast_range',
        economicErrorAmount: signedError,
        absoluteErrorAmount: absoluteError,
        rangeBoundaryDistance: null,
        appliedPointTolerance: null,
        firestoreRulesPersistableAsScored: false,
        firestoreRulesNote: `Invalid forecast range: forecastRangeLow (${rangeLow}) exceeds forecastRangeHigh (${rangeHigh}).`,
      };
    }

    if (forecastValue === null && !allowRangeWithoutPointValue) {
      return {
        outcome: 'inconclusive',
        scoringModeUsed: 'none',
        reason: 'missing_forecast_value',
        economicErrorAmount: null,
        absoluteErrorAmount: null,
        rangeBoundaryDistance: null,
        appliedPointTolerance: null,
        firestoreRulesPersistableAsScored: false,
        firestoreRulesNote:
          'firestore.rules requires non-null forecastValue and economicErrorAmount to persist correct/incorrect outcomes.',
      };
    }

    const insideRange = actualValue >= rangeLow && actualValue <= rangeHigh;
    const rangeDistance = insideRange
      ? 0
      : actualValue < rangeLow
        ? normalizeZero(actualValue - rangeLow)
        : normalizeZero(actualValue - rangeHigh);

    return {
      outcome: insideRange ? 'correct' : 'incorrect',
      scoringModeUsed: 'range',
      reason: 'scored_range_inclusive',
      economicErrorAmount: signedError,
      absoluteErrorAmount: absoluteError,
      rangeBoundaryDistance: rangeDistance,
      appliedPointTolerance: null,
      firestoreRulesPersistableAsScored: forecastValue !== null,
      firestoreRulesNote:
        forecastValue === null
          ? 'Range scored mathematically; persisting correct/incorrect to Firestore requires non-null forecastValue and economicErrorAmount.'
          : null,
    };
  }

  if (mode === 'range') {
    return {
      outcome: 'inconclusive',
      scoringModeUsed: 'none',
      reason: 'incomplete_forecast_range',
      economicErrorAmount: signedError,
      absoluteErrorAmount: absoluteError,
      rangeBoundaryDistance: null,
      appliedPointTolerance: null,
      firestoreRulesPersistableAsScored: false,
      firestoreRulesNote: null,
    };
  }

  // Auto mode fallback to point forecast when no range bounds were given
  if (forecastValue === null) {
    return {
      outcome: 'inconclusive',
      scoringModeUsed: 'none',
      reason: 'missing_forecast_value',
      economicErrorAmount: null,
      absoluteErrorAmount: null,
      rangeBoundaryDistance: null,
      appliedPointTolerance: null,
      firestoreRulesPersistableAsScored: false,
      firestoreRulesNote: null,
    };
  }

  const isCorrect = (absoluteError as number) <= pointTolerance;
  const canonicalMatches = isCorrect === (actualValue === forecastValue);
  return {
    outcome: isCorrect ? 'correct' : 'incorrect',
    scoringModeUsed: 'point',
    reason: 'scored_point_exact_or_tolerance',
    economicErrorAmount: signedError,
    absoluteErrorAmount: absoluteError,
    rangeBoundaryDistance: null,
    appliedPointTolerance: pointTolerance,
    firestoreRulesPersistableAsScored: canonicalMatches,
    firestoreRulesNote: canonicalMatches
      ? null
      : 'Non-zero pointTolerance diverges from canonical exact-equality Firestore rules.',
  };
}

export type UsdReactionScoringReason =
  | 'scored_usd_reaction'
  | 'forecast_not_locked'
  | 'missing_release_timestamp'
  | 'invalid_evaluation_timestamp'
  | 'horizon_not_elapsed'
  | 'missing_release_price'
  | 'non_positive_reference_price'
  | 'missing_horizon_price'
  | 'non_positive_horizon_price'
  | 'unknown_pair_convention';

export interface UsdReactionScoreInput {
  lockState: ForecastLockState;
  usdDirectionPrediction: UsdDirectionPrediction;
  pairSymbol: string;
  horizon: UsdReactionHorizon;
  releaseTimestampUtcMs: number | null;
  evaluationAsOfUtcMs: number;
  priceAtRelease: number | null;
  priceAtHorizon: number | null;
}

export interface UsdReactionScoreOptions {
  neutralDeadbandPct?: number;
  quoteConvention?: UsdPairQuoteConvention;
}

export interface UsdReactionScoreResult {
  outcome: EvaluationOutcome;
  horizon: UsdReactionHorizon;
  reason: UsdReactionScoringReason;
  /** Raw snapshot change: ((priceAtHorizon - priceAtRelease) / priceAtRelease) * 100 */
  usdHorizonChangePct: number | null;
  /** USD-directional change (+ = USD stronger, - = USD weaker after pair convention adjustment) */
  usdEffectiveChangePct: number | null;
  observedUsdDirection: UsdDirectionPrediction | null;
  appliedNeutralDeadbandPct: number;
  appliedQuoteConvention: UsdPairQuoteConvention | null;
  horizonElapsedAtUtcMs: number | null;
}

export function extractSnapshotPriceForHorizon(
  snapshot: Pick<
    MarketSnapshotDoc,
    'priceAtRelease' | 'priceAt15m' | 'priceAt30m' | 'priceAt1h' | 'priceAt4h'
  >,
  horizon: UsdReactionHorizon,
): { priceAtRelease: number | null; priceAtHorizon: number | null } {
  const priceAtRelease = toFiniteNullableNumber(snapshot.priceAtRelease);
  let rawHorizonPrice: number | null;
  switch (horizon) {
    case '15m':
      rawHorizonPrice = snapshot.priceAt15m;
      break;
    case '30m':
      rawHorizonPrice = snapshot.priceAt30m;
      break;
    case '1h':
      rawHorizonPrice = snapshot.priceAt1h;
      break;
    case '4h':
      rawHorizonPrice = snapshot.priceAt4h;
      break;
  }
  return {
    priceAtRelease,
    priceAtHorizon: toFiniteNullableNumber(rawHorizonPrice),
  };
}

/**
 * Deterministic USD Market Reaction Scorer for 15m, 30m, 1h, and 4h horizons.
 *
 * Rules:
 * - Returns 'pending' whenever evaluationAsOfUtcMs < releaseTimestampUtcMs + horizonDurationMs.
 * - Rejects zero or non-positive priceAtRelease (never divides by 0).
 * - Rejects missing prices without fabricating 0 prices or moves.
 * - Classifies observed USD direction using inclusive deadband |usdEffectiveChangePct| <= neutralDeadbandPct
 *   (default 0.05%) and adjusts inverse USD-quote pairs (EURUSD, GBPUSD, AUDUSD, NZDUSD).
 */
export function scoreUsdMarketReaction(
  input: UsdReactionScoreInput,
  options: UsdReactionScoreOptions = {},
): UsdReactionScoreResult {
  const neutralDeadbandPct =
    options.neutralDeadbandPct ?? DEFAULT_USD_NEUTRAL_DEADBAND_PCT;

  if (!Number.isFinite(neutralDeadbandPct) || neutralDeadbandPct < 0) {
    throw new Error(
      `neutralDeadbandPct must be a finite non-negative number, received "${String(neutralDeadbandPct)}".`,
    );
  }

  const horizonDurationMs = USD_REACTION_HORIZON_MS[input.horizon];
  const releaseMs =
    input.releaseTimestampUtcMs !== null &&
    Number.isFinite(input.releaseTimestampUtcMs)
      ? Math.trunc(input.releaseTimestampUtcMs)
      : null;
  const horizonElapsedAtUtcMs =
    releaseMs !== null ? releaseMs + horizonDurationMs : null;

  if (input.lockState !== 'locked') {
    return {
      outcome: 'inconclusive',
      horizon: input.horizon,
      reason: 'forecast_not_locked',
      usdHorizonChangePct: null,
      usdEffectiveChangePct: null,
      observedUsdDirection: null,
      appliedNeutralDeadbandPct: neutralDeadbandPct,
      appliedQuoteConvention: null,
      horizonElapsedAtUtcMs,
    };
  }

  if (releaseMs === null || horizonElapsedAtUtcMs === null) {
    return {
      outcome: 'inconclusive',
      horizon: input.horizon,
      reason: 'missing_release_timestamp',
      usdHorizonChangePct: null,
      usdEffectiveChangePct: null,
      observedUsdDirection: null,
      appliedNeutralDeadbandPct: neutralDeadbandPct,
      appliedQuoteConvention: null,
      horizonElapsedAtUtcMs: null,
    };
  }

  if (!Number.isFinite(input.evaluationAsOfUtcMs)) {
    return {
      outcome: 'inconclusive',
      horizon: input.horizon,
      reason: 'invalid_evaluation_timestamp',
      usdHorizonChangePct: null,
      usdEffectiveChangePct: null,
      observedUsdDirection: null,
      appliedNeutralDeadbandPct: neutralDeadbandPct,
      appliedQuoteConvention: null,
      horizonElapsedAtUtcMs,
    };
  }

  if (input.evaluationAsOfUtcMs < horizonElapsedAtUtcMs) {
    return {
      outcome: 'pending',
      horizon: input.horizon,
      reason: 'horizon_not_elapsed',
      usdHorizonChangePct: null,
      usdEffectiveChangePct: null,
      observedUsdDirection: null,
      appliedNeutralDeadbandPct: neutralDeadbandPct,
      appliedQuoteConvention: null,
      horizonElapsedAtUtcMs,
    };
  }

  const priceAtRelease = toFiniteNullableNumber(input.priceAtRelease);
  const priceAtHorizon = toFiniteNullableNumber(input.priceAtHorizon);

  if (priceAtRelease === null) {
    return {
      outcome: 'inconclusive',
      horizon: input.horizon,
      reason: 'missing_release_price',
      usdHorizonChangePct: null,
      usdEffectiveChangePct: null,
      observedUsdDirection: null,
      appliedNeutralDeadbandPct: neutralDeadbandPct,
      appliedQuoteConvention: null,
      horizonElapsedAtUtcMs,
    };
  }

  if (priceAtRelease <= 0) {
    return {
      outcome: 'inconclusive',
      horizon: input.horizon,
      reason: 'non_positive_reference_price',
      usdHorizonChangePct: null,
      usdEffectiveChangePct: null,
      observedUsdDirection: null,
      appliedNeutralDeadbandPct: neutralDeadbandPct,
      appliedQuoteConvention: null,
      horizonElapsedAtUtcMs,
    };
  }

  if (priceAtHorizon === null) {
    return {
      outcome: 'inconclusive',
      horizon: input.horizon,
      reason: 'missing_horizon_price',
      usdHorizonChangePct: null,
      usdEffectiveChangePct: null,
      observedUsdDirection: null,
      appliedNeutralDeadbandPct: neutralDeadbandPct,
      appliedQuoteConvention: null,
      horizonElapsedAtUtcMs,
    };
  }

  if (priceAtHorizon <= 0) {
    return {
      outcome: 'inconclusive',
      horizon: input.horizon,
      reason: 'non_positive_horizon_price',
      usdHorizonChangePct: null,
      usdEffectiveChangePct: null,
      observedUsdDirection: null,
      appliedNeutralDeadbandPct: neutralDeadbandPct,
      appliedQuoteConvention: null,
      horizonElapsedAtUtcMs,
    };
  }

  const quoteConvention = resolveUsdPairQuoteConvention(
    input.pairSymbol,
    options.quoteConvention,
  );
  if (!quoteConvention) {
    return {
      outcome: 'inconclusive',
      horizon: input.horizon,
      reason: 'unknown_pair_convention',
      usdHorizonChangePct: null,
      usdEffectiveChangePct: null,
      observedUsdDirection: null,
      appliedNeutralDeadbandPct: neutralDeadbandPct,
      appliedQuoteConvention: null,
      horizonElapsedAtUtcMs,
    };
  }

  const usdHorizonChangePct = normalizeZero(
    ((priceAtHorizon - priceAtRelease) / priceAtRelease) * 100,
  );
  const usdEffectiveChangePct =
    quoteConvention === 'usd_strengthens_with_price'
      ? usdHorizonChangePct
      : normalizeZero(-usdHorizonChangePct);

  let observedUsdDirection: UsdDirectionPrediction;
  if (Math.abs(usdEffectiveChangePct) <= neutralDeadbandPct) {
    observedUsdDirection = 'neutral';
  } else if (usdEffectiveChangePct > neutralDeadbandPct) {
    observedUsdDirection = 'bullish';
  } else {
    observedUsdDirection = 'bearish';
  }

  const outcome: EvaluationOutcome =
    observedUsdDirection === input.usdDirectionPrediction
      ? 'correct'
      : 'incorrect';

  return {
    outcome,
    horizon: input.horizon,
    reason: 'scored_usd_reaction',
    usdHorizonChangePct,
    usdEffectiveChangePct,
    observedUsdDirection,
    appliedNeutralDeadbandPct: neutralDeadbandPct,
    appliedQuoteConvention: quoteConvention,
    horizonElapsedAtUtcMs,
  };
}

export interface EvaluableRecordInput {
  id: string;
  ownerUid: string;
  forecastId: string;
  releaseId: string;
  indicatorId: string;
  evaluationHorizon: UsdReactionHorizon;
  economicOutcome: EvaluationOutcome;
  usdReactionOutcome: EvaluationOutcome;
  verificationTier: VerificationTier;
  revisionNumber?: number;
}

export type RevisionAggregationPolicy =
  | 'latest_revision'
  | 'initial_release_only';

export interface AccuracyAggregationOptions {
  revisionPolicy?: RevisionAggregationPolicy;
  includeAllUsdRollup?: boolean;
  groupByOwner?: boolean;
}

export interface AggregatedAccuracyBucket {
  summaryId: string;
  ownerUid: string | null;
  indicatorScope: string;
  metricScope: AccuracyMetricScope;
  horizonScope: UsdReactionHorizon | 'release';
  verificationTier: VerificationTier;
  /** Matches firestore.rules: correctCount + incorrectCount + inconclusiveCount */
  totalEvaluated: number;
  correctCount: number;
  incorrectCount: number;
  inconclusiveCount: number;
  /** Tracked separately outside totalEvaluated so pending items never distort inconclusiveCount or accuracyRate */
  pendingCount: number;
  resolvedCount: number;
  /** null when resolvedCount === 0, otherwise correctCount / resolvedCount in [0, 1] */
  accuracyRate: number | null;
}

export function resolveRevisionNumber(
  record: EvaluableRecordInput,
): number | null {
  if (
    !VALID_DOC_ID_PATTERN.test(record.id) ||
    !VALID_DOC_ID_PATTERN.test(record.ownerUid) ||
    !VALID_DOC_ID_PATTERN.test(record.forecastId) ||
    !VALID_DOC_ID_PATTERN.test(record.releaseId) ||
    !VALID_DOC_ID_PATTERN.test(record.indicatorId) ||
    !USD_REACTION_HORIZONS.includes(record.evaluationHorizon)
  ) {
    return null;
  }

  const parsed = parseRevisionAwareEvaluationId(record.id);
  if (!parsed) {
    return null;
  }

  if (
    parsed.forecastId !== record.forecastId ||
    parsed.horizon !== record.evaluationHorizon
  ) {
    return null;
  }

  const expectedCanonicalId = `${record.forecastId}__rev${parsed.revisionNumber}__${record.evaluationHorizon}`;
  if (record.id !== expectedCanonicalId) {
    return null;
  }

  if (record.revisionNumber !== undefined) {
    if (
      !Number.isInteger(record.revisionNumber) ||
      record.revisionNumber < 0 ||
      record.revisionNumber !== parsed.revisionNumber
    ) {
      return null;
    }
  }

  return parsed.revisionNumber;
}

export interface DeduplicationDiagnostics {
  inputCount: number;
  selectedCount: number;
  skippedMalformedCount: number;
  skippedByRevisionPolicyCount: number;
  supersededByNewerRevisionCount: number;
  skippedMalformedIds: string[];
}

export interface DeduplicationResult {
  selected: EvaluableRecordInput[];
  diagnostics: DeduplicationDiagnostics;
}

export function selectDeduplicatedRecordsWithDiagnostics(
  records: readonly EvaluableRecordInput[],
  metricScope: AccuracyMetricScope,
  revisionPolicy: RevisionAggregationPolicy,
): DeduplicationResult {
  const byDedupKey = new Map<
    string,
    { record: EvaluableRecordInput; revisionNumber: number }
  >();

  let skippedMalformedCount = 0;
  let skippedByRevisionPolicyCount = 0;
  let supersededByNewerRevisionCount = 0;
  const skippedMalformedIds: string[] = [];

  for (const record of records) {
    const rev = resolveRevisionNumber(record);
    if (rev === null) {
      skippedMalformedCount += 1;
      if (typeof record.id === 'string' && record.id.length > 0) {
        skippedMalformedIds.push(record.id);
      } else {
        skippedMalformedIds.push('(missing-id)');
      }
      continue;
    }
    if (revisionPolicy === 'initial_release_only' && rev !== 0) {
      skippedByRevisionPolicyCount += 1;
      continue;
    }

    const dedupKey =
      metricScope === 'economic_forecast'
        ? `${record.verificationTier}::${record.ownerUid}::${record.forecastId}::${record.releaseId}`
        : `${record.verificationTier}::${record.ownerUid}::${record.forecastId}::${record.releaseId}::${record.evaluationHorizon}`;

    const existing = byDedupKey.get(dedupKey);
    if (!existing) {
      byDedupKey.set(dedupKey, { record, revisionNumber: rev });
    } else if (rev > existing.revisionNumber) {
      supersededByNewerRevisionCount += 1;
      byDedupKey.set(dedupKey, { record, revisionNumber: rev });
    } else {
      supersededByNewerRevisionCount += 1;
    }
  }

  const selected = Array.from(byDedupKey.values(), (entry) => entry.record);
  return {
    selected,
    diagnostics: {
      inputCount: records.length,
      selectedCount: selected.length,
      skippedMalformedCount,
      skippedByRevisionPolicyCount,
      supersededByNewerRevisionCount,
      skippedMalformedIds,
    },
  };
}

export function selectDeduplicatedRecords(
  records: readonly EvaluableRecordInput[],
  metricScope: AccuracyMetricScope,
  revisionPolicy: RevisionAggregationPolicy,
): EvaluableRecordInput[] {
  return selectDeduplicatedRecordsWithDiagnostics(
    records,
    metricScope,
    revisionPolicy,
  ).selected;
}

function computeBucketMetrics(
  params: Omit<
    AggregatedAccuracyBucket,
    | 'summaryId'
    | 'totalEvaluated'
    | 'correctCount'
    | 'incorrectCount'
    | 'inconclusiveCount'
    | 'pendingCount'
    | 'resolvedCount'
    | 'accuracyRate'
  >,
  outcomes: readonly EvaluationOutcome[],
): AggregatedAccuracyBucket {
  let correctCount = 0;
  let incorrectCount = 0;
  let inconclusiveCount = 0;
  let pendingCount = 0;

  for (const outcome of outcomes) {
    switch (outcome) {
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
  }

  const totalEvaluated = correctCount + incorrectCount + inconclusiveCount;
  const resolvedCount = correctCount + incorrectCount;
  const accuracyRate =
    resolvedCount === 0 ? null : normalizeZero(correctCount / resolvedCount);

  return {
    summaryId: buildAccuracySummaryId({
      verificationTier: params.verificationTier,
      ownerUid: params.ownerUid,
      indicatorScope: params.indicatorScope,
      metricScope: params.metricScope,
      horizonScope: params.horizonScope,
    }),
    ownerUid: params.ownerUid,
    indicatorScope: params.indicatorScope,
    metricScope: params.metricScope,
    horizonScope: params.horizonScope,
    verificationTier: params.verificationTier,
    totalEvaluated,
    correctCount,
    incorrectCount,
    inconclusiveCount,
    pendingCount,
    resolvedCount,
    accuracyRate,
  };
}

export interface AccuracyAggregationDiagnostics {
  revisionPolicy: RevisionAggregationPolicy;
  totalInputCount: number;
  economic: DeduplicationDiagnostics;
  usdReaction: DeduplicationDiagnostics;
}

export interface AccuracyAggregationWithDiagnosticsResult {
  buckets: AggregatedAccuracyBucket[];
  diagnostics: AccuracyAggregationDiagnostics;
}

/**
 * Aggregates evaluated forecasts into accuracy buckets strictly separated by:
 * 1. verificationTier ('personal_unverified' vs 'admin_verified')
 * 2. metricScope ('economic_forecast' vs 'usd_reaction')
 * 3. horizonScope ('release' for economic, vs '15m'/'30m'/'1h'/'4h' for USD)
 * 4. indicatorScope (individual indicatorId + optional 'ALL_USD' rollup)
 *
 * Also returns explicit diagnostics for malformed, policy-excluded, and superseded records.
 */
export function aggregateAccuracySummariesWithDiagnostics(
  records: readonly EvaluableRecordInput[],
  options: AccuracyAggregationOptions = {},
): AccuracyAggregationWithDiagnosticsResult {
  const revisionPolicy = options.revisionPolicy ?? 'latest_revision';
  const includeAllUsdRollup = options.includeAllUsdRollup ?? true;
  const groupByOwner = options.groupByOwner ?? false;

  const buckets: AggregatedAccuracyBucket[] = [];

  const collectBucketsForMetric = (
    metricScope: AccuracyMetricScope,
  ): DeduplicationDiagnostics => {
    const { selected: deduped, diagnostics } =
      selectDeduplicatedRecordsWithDiagnostics(
        records,
        metricScope,
        revisionPolicy,
      );

    const grouped = new Map<
      string,
      {
        verificationTier: VerificationTier;
        ownerUid: string | null;
        indicatorScope: string;
        horizonScope: UsdReactionHorizon | 'release';
        outcomes: EvaluationOutcome[];
      }
    >();

    const appendToGroup = (
      verificationTier: VerificationTier,
      ownerUid: string | null,
      indicatorScope: string,
      horizonScope: UsdReactionHorizon | 'release',
      outcome: EvaluationOutcome,
    ) => {
      const key = `${verificationTier}::${ownerUid ?? 'shared'}::${indicatorScope}::${metricScope}::${horizonScope}`;
      const existing = grouped.get(key);
      if (existing) {
        existing.outcomes.push(outcome);
      } else {
        grouped.set(key, {
          verificationTier,
          ownerUid,
          indicatorScope,
          horizonScope,
          outcomes: [outcome],
        });
      }
    };

    for (const item of deduped) {
      const ownerForBucket =
        item.verificationTier === 'personal_unverified'
          ? item.ownerUid
          : groupByOwner
            ? item.ownerUid
            : null;
      const horizonScope: UsdReactionHorizon | 'release' =
        metricScope === 'economic_forecast' ? 'release' : item.evaluationHorizon;
      const outcome =
        metricScope === 'economic_forecast'
          ? item.economicOutcome
          : item.usdReactionOutcome;

      appendToGroup(
        item.verificationTier,
        ownerForBucket,
        item.indicatorId,
        horizonScope,
        outcome,
      );

      if (includeAllUsdRollup) {
        appendToGroup(
          item.verificationTier,
          ownerForBucket,
          'ALL_USD',
          horizonScope,
          outcome,
        );
      }
    }

    for (const group of grouped.values()) {
      buckets.push(
        computeBucketMetrics(
          {
            ownerUid: group.ownerUid,
            indicatorScope: group.indicatorScope,
            metricScope,
            horizonScope: group.horizonScope,
            verificationTier: group.verificationTier,
          },
          group.outcomes,
        ),
      );
    }

    return diagnostics;
  };

  const economic = collectBucketsForMetric('economic_forecast');
  const usdReaction = collectBucketsForMetric('usd_reaction');

  return {
    buckets: buckets.sort((a, b) => a.summaryId.localeCompare(b.summaryId)),
    diagnostics: {
      revisionPolicy,
      totalInputCount: records.length,
      economic,
      usdReaction,
    },
  };
}

export function aggregateAccuracySummaries(
  records: readonly EvaluableRecordInput[],
  options: AccuracyAggregationOptions = {},
): AggregatedAccuracyBucket[] {
  return aggregateAccuracySummariesWithDiagnostics(records, options).buckets;
}

export interface CachedSummaryComparable {
  id: string;
  ownerUid: string | null;
  indicatorScope: string;
  metricScope: AccuracyMetricScope;
  verificationTier: VerificationTier;
  totalEvaluated: number;
  correctCount: number;
  incorrectCount: number;
  inconclusiveCount: number;
  accuracyRate: number | null;
}

export interface SummaryMismatchEntry<TCached extends CachedSummaryComparable> {
  summaryId: string;
  live: AggregatedAccuracyBucket;
  cached: TCached;
  mismatchedFields: string[];
}

export interface SummaryComparisonResult<TCached extends CachedSummaryComparable> {
  revisionPolicy: RevisionAggregationPolicy;
  matchedCount: number;
  mismatched: SummaryMismatchEntry<TCached>[];
  missingCached: AggregatedAccuracyBucket[];
  staleOrphaned: TCached[];
  hasIntegrityIssues: boolean;
}

const ACCURACY_RATE_COMPARISON_TOLERANCE = 1e-9;

function areAccuracyRatesEqual(a: number | null, b: number | null): boolean {
  if (a === null || b === null) {
    return a === b;
  }
  if (!Number.isFinite(a) || !Number.isFinite(b)) {
    return false;
  }
  return Math.abs(a - b) <= ACCURACY_RATE_COMPARISON_TOLERANCE;
}

/**
 * Compares live-derived accuracy buckets (computed directly from immutable evaluation records)
 * against cached summary documents stored in Firestore. Flags value mismatches, missing cached
 * buckets, and stale/orphaned cached buckets (including fabricated or wrong-policy entries).
 */
export function compareCachedSummariesToLive<
  TCached extends CachedSummaryComparable,
>(params: {
  liveBuckets: readonly AggregatedAccuracyBucket[];
  cachedSummaries: readonly TCached[];
  revisionPolicy: RevisionAggregationPolicy;
}): SummaryComparisonResult<TCached> {
  const cachedById = new Map<string, TCached>();
  for (const cached of params.cachedSummaries) {
    cachedById.set(cached.id, cached);
  }

  const seenCachedIds = new Set<string>();
  const mismatched: SummaryMismatchEntry<TCached>[] = [];
  const missingCached: AggregatedAccuracyBucket[] = [];
  let matchedCount = 0;

  for (const live of params.liveBuckets) {
    const cached = cachedById.get(live.summaryId);
    if (!cached) {
      missingCached.push(live);
      continue;
    }

    seenCachedIds.add(live.summaryId);
    const mismatchedFields: string[] = [];

    if (cached.ownerUid !== live.ownerUid) mismatchedFields.push('ownerUid');
    if (cached.indicatorScope !== live.indicatorScope) {
      mismatchedFields.push('indicatorScope');
    }
    if (cached.metricScope !== live.metricScope) {
      mismatchedFields.push('metricScope');
    }
    if (cached.verificationTier !== live.verificationTier) {
      mismatchedFields.push('verificationTier');
    }
    if (cached.totalEvaluated !== live.totalEvaluated) {
      mismatchedFields.push('totalEvaluated');
    }
    if (cached.correctCount !== live.correctCount) {
      mismatchedFields.push('correctCount');
    }
    if (cached.incorrectCount !== live.incorrectCount) {
      mismatchedFields.push('incorrectCount');
    }
    if (cached.inconclusiveCount !== live.inconclusiveCount) {
      mismatchedFields.push('inconclusiveCount');
    }
    if (!areAccuracyRatesEqual(cached.accuracyRate, live.accuracyRate)) {
      mismatchedFields.push('accuracyRate');
    }

    if (mismatchedFields.length > 0) {
      mismatched.push({
        summaryId: live.summaryId,
        live,
        cached,
        mismatchedFields,
      });
    } else {
      matchedCount += 1;
    }
  }

  const staleOrphaned: TCached[] = [];
  for (const cached of params.cachedSummaries) {
    if (!seenCachedIds.has(cached.id)) {
      staleOrphaned.push(cached);
    }
  }

  staleOrphaned.sort((a, b) => a.id.localeCompare(b.id));

  return {
    revisionPolicy: params.revisionPolicy,
    matchedCount,
    mismatched,
    missingCached,
    staleOrphaned,
    hasIntegrityIssues:
      mismatched.length > 0 ||
      missingCached.length > 0 ||
      staleOrphaned.length > 0,
  };
}

