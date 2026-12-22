import { USD_INDICATOR_REGISTRY } from '../data/usdIndicatorRegistry';
import type {
  AccuracyMetricScope,
  EconomicReleaseStatus,
  EvaluationOutcome,
  EvaluationSnapshotSource,
  EvaluationSource,
  ForecastLockState,
  MarketSnapshotVerificationStatus,
  UsdDirectionPrediction,
  UsdIndicatorDefinition,
  UsdReactionHorizon,
  VerificationTier,
} from '../types/macro';
import {
  normalizeNumericZero,
  validateHttpsSourceUrl,
  type ServerTimeSentinel,
  type UtcTimestampValue,
} from './adminReleasePayloadBuilder';
import {
  aggregateAccuracySummaries,
  buildAccuracySummaryId,
  buildRevisionAwareEvaluationId,
  DEFAULT_USD_NEUTRAL_DEADBAND_PCT,
  extractSnapshotPriceForHorizon,
  normalizePairSymbol,
  resolveUsdPairQuoteConvention,
  scoreEconomicForecast,
  scoreUsdMarketReaction,
  USD_REACTION_HORIZON_MS,
  USD_REACTION_HORIZONS,
  type AccuracyAggregationOptions,
  type AggregatedAccuracyBucket,
  type EconomicScoringMode,
  type EconomicScoreResult,
  type EvaluableRecordInput,
  type UsdPairQuoteConvention,
  type UsdReactionScoreResult,
} from './forecastScoringEngine';

/**
 * Stage 11 (Step E1-A): Pure Stage E Payload Builders & Validators.
 *
 * Strictly enforces:
 * - Zero Firebase/Firestore imports, zero network calls, no non-deterministic wall-clock reads.
 * - Exact schema alignment with `firestore.rules`:
 *   - `shared_market_snapshots` / `personal_market_snapshots` (isValidMarketSnapshot + hasImmutableExistingPrices)
 *   - `personal_evaluations` / `verified_outcomes` (isValidEvaluationRecord + hasValidEvaluationSources + hasValidSnapshotHorizon)
 *   - `personal_accuracy_summaries` / `verified_accuracy_summaries` (isValidAccuracySummary)
 * - Preservation of numeric zero where valid (forecastValue, actualValue, error/pct deltas, counts),
 *   while strictly rejecting zero/negative market prices (`price > 0` or `null`).
 * - Range-only locked forecasts (`forecastValue === null`) are never persisted as
 *   'correct'/'incorrect' economicOutcome because firestore.rules requires non-null
 *   forecastValue and economicErrorAmount.
 */

export const SHARED_MARKET_SNAPSHOTS_COLLECTION =
  'shared_market_snapshots' as const;
export const PERSONAL_MARKET_SNAPSHOTS_COLLECTION =
  'personal_market_snapshots' as const;
export const PERSONAL_EVALUATIONS_COLLECTION = 'personal_evaluations' as const;
export const VERIFIED_OUTCOMES_COLLECTION = 'verified_outcomes' as const;
export const PERSONAL_ACCURACY_SUMMARIES_COLLECTION =
  'personal_accuracy_summaries' as const;
export const VERIFIED_ACCURACY_SUMMARIES_COLLECTION =
  'verified_accuracy_summaries' as const;

export const MAX_DOC_ID_LENGTH = 128;
export const MAX_PAIR_SYMBOL_LENGTH = 24;
export const MAX_SOURCE_NAME_LENGTH = 120;

const VALID_DOC_ID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;

export const MARKET_SNAPSHOT_SCHEMA_FIELDS = [
  'id',
  'ownerUid',
  'releaseId',
  'indicatorId',
  'pairSymbol',
  'verificationStatus',
  'sourceName',
  'sourceUrl',
  'releaseTimestampUtc',
  'collectedUtc',
  'priceAtRelease',
  'priceAt15m',
  'priceAt30m',
  'priceAt1h',
  'priceAt4h',
  'createdAt',
  'updatedAt',
] as const;

export const MARKET_SNAPSHOT_PRICE_FIELDS = [
  'priceAtRelease',
  'priceAt15m',
  'priceAt30m',
  'priceAt1h',
  'priceAt4h',
] as const;

export type MarketSnapshotPriceField =
  (typeof MARKET_SNAPSHOT_PRICE_FIELDS)[number];

export const EVALUATION_RECORD_SCHEMA_FIELDS = [
  'id',
  'ownerUid',
  'forecastId',
  'releaseId',
  'snapshotSource',
  'snapshotId',
  'indicatorId',
  'evaluationHorizon',
  'economicOutcome',
  'usdReactionOutcome',
  'economicErrorAmount',
  'usdHorizonChangePct',
  'verificationTier',
  'evaluationSource',
  'evaluatedAt',
  'createdAt',
  'updatedAt',
] as const;

export const ACCURACY_SUMMARY_SCHEMA_FIELDS = [
  'id',
  'ownerUid',
  'indicatorScope',
  'metricScope',
  'verificationTier',
  'totalEvaluated',
  'correctCount',
  'incorrectCount',
  'inconclusiveCount',
  'accuracyRate',
  'lastComputedUtc',
  'updatedAt',
] as const;

export const ACCURACY_SUMMARY_UPDATE_MUTATED_FIELDS = [
  'totalEvaluated',
  'correctCount',
  'incorrectCount',
  'inconclusiveCount',
  'accuracyRate',
  'lastComputedUtc',
  'updatedAt',
] as const;

export type EvaluationBuilderErrorCode =
  | 'INVALID_OWNER_UID'
  | 'UNKNOWN_INDICATOR'
  | 'INVALID_RELEASE_ID'
  | 'INVALID_FORECAST_ID'
  | 'INVALID_SNAPSHOT_ID'
  | 'INVALID_EVALUATION_ID'
  | 'INVALID_SUMMARY_ID'
  | 'INVALID_PAIR_SYMBOL'
  | 'INVALID_SOURCE_NAME'
  | 'INVALID_HTTPS_URL'
  | 'INVALID_TIMESTAMP'
  | 'INVALID_PRICE'
  | 'IMMUTABLE_SNAPSHOT_PRICE'
  | 'NO_BACKFILL_CHANGES'
  | 'IMMUTABLE_FIELD_MUTATION'
  | 'FORECAST_NOT_LOCKED'
  | 'FORECAST_RELEASE_MISMATCH'
  | 'FORECAST_OWNERSHIP_MISMATCH'
  | 'SNAPSHOT_COMPATIBILITY_MISMATCH'
  | 'PERSONAL_SNAPSHOT_FORBIDDEN'
  | 'INVALID_HORIZON'
  | 'INVALID_REVISION_NUMBER'
  | 'INVALID_VERIFICATION_TIER'
  | 'INVALID_INDICATOR_SCOPE'
  | 'INVALID_SUMMARY_METRICS'
  | 'INVALID_SCORING_PARAMETER';

export interface EvaluationBuilderError {
  code: EvaluationBuilderErrorCode;
  message: string;
}

export type EvaluationBuilderResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: EvaluationBuilderError };

export type SnapshotTargetKind = 'shared' | 'personal';

export interface SnapshotPriceSlotsInput {
  priceAtRelease?: number | null;
  priceAt15m?: number | null;
  priceAt30m?: number | null;
  priceAt1h?: number | null;
  priceAt4h?: number | null;
}

export interface SnapshotReleaseReference {
  id: string;
  indicatorId: string;
  scheduledReleaseUtcMs: number;
  sourcePublishedUtcMs?: number | null;
}

export interface BuildMarketSnapshotCreateInput extends SnapshotPriceSlotsInput {
  target: SnapshotTargetKind;
  ownerUid?: string | null;
  verificationStatus?: MarketSnapshotVerificationStatus;
  releaseId: string;
  indicatorId: string;
  pairSymbol: string;
  sourceName: string;
  sourceUrl: string;
  releaseTimestampUtcMs: number;
}

export interface ExistingMarketSnapshotState {
  id: string;
  ownerUid: string | null;
  releaseId: string;
  indicatorId: string;
  pairSymbol: string;
  verificationStatus: MarketSnapshotVerificationStatus;
  sourceName: string;
  sourceUrl: string;
  releaseTimestampUtcMs: number;
  priceAtRelease: number | null;
  priceAt15m: number | null;
  priceAt30m: number | null;
  priceAt1h: number | null;
  priceAt4h: number | null;
}

export interface BuildMarketSnapshotBackfillInput extends SnapshotPriceSlotsInput {
  id?: string;
  ownerUid?: string | null;
  releaseId?: string;
  indicatorId?: string;
  pairSymbol?: string;
  verificationStatus?: MarketSnapshotVerificationStatus;
}

export interface MarketSnapshotCreatePayload {
  id: string;
  ownerUid: string | null;
  releaseId: string;
  indicatorId: string;
  pairSymbol: string;
  verificationStatus: MarketSnapshotVerificationStatus;
  sourceName: string;
  sourceUrl: string;
  releaseTimestampUtc: UtcTimestampValue;
  collectedUtc: ServerTimeSentinel;
  priceAtRelease: number | null;
  priceAt15m: number | null;
  priceAt30m: number | null;
  priceAt1h: number | null;
  priceAt4h: number | null;
  createdAt: ServerTimeSentinel;
  updatedAt: ServerTimeSentinel;
}

export interface MarketSnapshotCreateBuildOutput {
  collection:
    | typeof SHARED_MARKET_SNAPSHOTS_COLLECTION
    | typeof PERSONAL_MARKET_SNAPSHOTS_COLLECTION;
  snapshotId: string;
  docPath: string;
  documentKeys: readonly string[];
  payload: MarketSnapshotCreatePayload;
}

export interface MarketSnapshotBackfillPatchPayload {
  priceAtRelease?: number;
  priceAt15m?: number;
  priceAt30m?: number;
  priceAt1h?: number;
  priceAt4h?: number;
  updatedAt: ServerTimeSentinel;
}

export interface MarketSnapshotBackfillBuildOutput {
  collection:
    | typeof SHARED_MARKET_SNAPSHOTS_COLLECTION
    | typeof PERSONAL_MARKET_SNAPSHOTS_COLLECTION;
  snapshotId: string;
  docPath: string;
  mutatedFields: readonly string[];
  backfilledPriceFields: readonly MarketSnapshotPriceField[];
  preservedPrices: {
    priceAtRelease: number | null;
    priceAt15m: number | null;
    priceAt30m: number | null;
    priceAt1h: number | null;
    priceAt4h: number | null;
  };
  patch: MarketSnapshotBackfillPatchPayload;
}

export interface EvaluationForecastInput {
  id: string;
  ownerUid: string;
  indicatorId: string;
  releaseId: string | null;
  referencePeriod: string;
  forecastValue: number | null;
  forecastRangeLow: number | null;
  forecastRangeHigh: number | null;
  usdDirectionPrediction: UsdDirectionPrediction;
  lockState: ForecastLockState;
}

export interface EvaluationReleaseInput {
  id: string;
  indicatorId: string;
  referencePeriod: string;
  releaseStatus: EconomicReleaseStatus;
  actualValue: number | null;
  revisionNumber: number;
  scheduledReleaseUtcMs: number;
  sourcePublishedUtcMs?: number | null;
}

export interface EvaluationSnapshotInput {
  id: string;
  ownerUid: string | null;
  releaseId: string;
  indicatorId: string;
  pairSymbol: string;
  verificationStatus: MarketSnapshotVerificationStatus;
  releaseTimestampUtcMs: number;
  priceAtRelease: number | null;
  priceAt15m: number | null;
  priceAt30m: number | null;
  priceAt1h: number | null;
  priceAt4h: number | null;
}

export type EvaluationMode = 'personal' | 'admin_verified';

export interface BuildEvaluationPayloadInput {
  mode: EvaluationMode;
  evaluatorUid: string;
  horizon: UsdReactionHorizon;
  forecast: EvaluationForecastInput;
  release: EvaluationReleaseInput;
  snapshot: EvaluationSnapshotInput | null;
  snapshotSource?: EvaluationSnapshotSource;
  evaluationAsOfUtcMs: number;
  economicMode?: EconomicScoringMode;
  economicPointTolerance?: number;
  usdNeutralDeadbandPct?: number;
  usdQuoteConvention?: UsdPairQuoteConvention;
}

export interface EvaluationRecordCreatePayload {
  id: string;
  ownerUid: string;
  forecastId: string;
  releaseId: string;
  snapshotSource: EvaluationSnapshotSource;
  snapshotId: string | null;
  indicatorId: string;
  evaluationHorizon: UsdReactionHorizon;
  economicOutcome: EvaluationOutcome;
  usdReactionOutcome: EvaluationOutcome;
  economicErrorAmount: number | null;
  usdHorizonChangePct: number | null;
  verificationTier: VerificationTier;
  evaluationSource: EvaluationSource;
  evaluatedAt: ServerTimeSentinel;
  createdAt: ServerTimeSentinel;
  updatedAt: ServerTimeSentinel;
}

export type EvaluationOverallStatus =
  | 'fully_scored'
  | 'partial_pending'
  | 'pending'
  | 'inconclusive'
  | 'mixed_inconclusive';

export interface EvaluationPayloadBuildOutput {
  collection:
    | typeof PERSONAL_EVALUATIONS_COLLECTION
    | typeof VERIFIED_OUTCOMES_COLLECTION;
  evaluationId: string;
  docPath: string;
  documentKeys: readonly string[];
  revisionNumber: number;
  overallStatus: EvaluationOverallStatus;
  hasPendingDimension: boolean;
  economicScoringDowngradedToInconclusive: boolean;
  economicDowngradeReason: string | null;
  economicScore: EconomicScoreResult;
  usdReactionScore: UsdReactionScoreResult | null;
  payload: EvaluationRecordCreatePayload;
}

export interface AccuracySummaryDocumentPayload {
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
  lastComputedUtc: ServerTimeSentinel;
  updatedAt: ServerTimeSentinel;
}

export interface AccuracySummaryUpdatePatchPayload {
  totalEvaluated: number;
  correctCount: number;
  incorrectCount: number;
  inconclusiveCount: number;
  accuracyRate: number | null;
  lastComputedUtc: ServerTimeSentinel;
  updatedAt: ServerTimeSentinel;
}

export interface AccuracySummaryBuildEntry {
  collection:
    | typeof PERSONAL_ACCURACY_SUMMARIES_COLLECTION
    | typeof VERIFIED_ACCURACY_SUMMARIES_COLLECTION;
  summaryId: string;
  docPath: string;
  documentKeys: readonly string[];
  horizonScope: UsdReactionHorizon | 'release';
  pendingCountExcluded: number;
  resolvedCount: number;
  payload: AccuracySummaryDocumentPayload;
}

export interface ExistingAccuracySummarySnapshot {
  id: string;
  ownerUid: string | null;
  indicatorScope: string;
  metricScope: AccuracyMetricScope;
  verificationTier: VerificationTier;
}

export interface AccuracySummaryUpdateBuildOutput {
  collection:
    | typeof PERSONAL_ACCURACY_SUMMARIES_COLLECTION
    | typeof VERIFIED_ACCURACY_SUMMARIES_COLLECTION;
  summaryId: string;
  docPath: string;
  mutatedFields: readonly string[];
  patch: AccuracySummaryUpdatePatchPayload;
}

export interface AccuracySummaryBatchBuildOutput {
  personalSummaries: AccuracySummaryBuildEntry[];
  verifiedSummaries: AccuracySummaryBuildEntry[];
  allSummaries: AccuracySummaryBuildEntry[];
}

const REGISTRY_BY_ID = new Map<string, UsdIndicatorDefinition>(
  USD_INDICATOR_REGISTRY.map((entry) => [entry.id, entry]),
);

function fail(
  code: EvaluationBuilderErrorCode,
  message: string,
): EvaluationBuilderResult<never> {
  return {
    ok: false,
    error: { code, message },
  };
}

function toUtcTimestampValue(
  utcMs: number,
  fieldName: string,
): EvaluationBuilderResult<UtcTimestampValue> {
  if (typeof utcMs !== 'number' || !Number.isFinite(utcMs)) {
    return fail(
      'INVALID_TIMESTAMP',
      `${fieldName} must be a valid finite UTC millisecond timestamp.`,
    );
  }
  const truncated = Math.trunc(utcMs);
  const iso = new Date(truncated).toISOString();
  return {
    ok: true,
    data: {
      kind: 'utc_ms',
      utcMs: truncated,
      utcIso: iso,
    },
  };
}

function validateNullablePositivePrice(
  value: number | null | undefined,
  fieldName: string,
): EvaluationBuilderResult<number | null> {
  if (value === null || value === undefined) {
    return { ok: true, data: null };
  }
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return fail(
      'INVALID_PRICE',
      `${fieldName} must be null or a strictly positive finite number (> 0); zero and negative prices are rejected.`,
    );
  }
  return { ok: true, data: normalizeNumericZero(value) };
}

function validateRegisteredIndicator(
  indicatorId: string,
): EvaluationBuilderResult<UsdIndicatorDefinition> {
  if (typeof indicatorId !== 'string' || !VALID_DOC_ID_PATTERN.test(indicatorId)) {
    return fail(
      'UNKNOWN_INDICATOR',
      `Invalid indicatorId "${String(indicatorId)}".`,
    );
  }
  const def = REGISTRY_BY_ID.get(indicatorId);
  if (!def) {
    return fail(
      'UNKNOWN_INDICATOR',
      `Indicator "${indicatorId}" does not exist in the canonical 22-indicator registry.`,
    );
  }
  return { ok: true, data: def };
}

function validateNormalizedPairSymbol(
  pairSymbol: string,
): EvaluationBuilderResult<string> {
  if (typeof pairSymbol !== 'string') {
    return fail('INVALID_PAIR_SYMBOL', 'pairSymbol must be a non-empty string.');
  }
  const normalized = normalizePairSymbol(pairSymbol);
  if (
    normalized.length === 0 ||
    normalized.length > MAX_PAIR_SYMBOL_LENGTH ||
    !/^[A-Z0-9]+$/.test(normalized)
  ) {
    return fail(
      'INVALID_PAIR_SYMBOL',
      `pairSymbol must normalize to 1-${MAX_PAIR_SYMBOL_LENGTH} alphanumeric characters (e.g. DXY, EURUSD, USDJPY).`,
    );
  }
  return { ok: true, data: normalized };
}

export function buildMarketSnapshotId(params: {
  target: SnapshotTargetKind;
  ownerUid: string | null;
  releaseId: string;
  pairSymbol: string;
}): EvaluationBuilderResult<string> {
  if (
    typeof params.releaseId !== 'string' ||
    !VALID_DOC_ID_PATTERN.test(params.releaseId)
  ) {
    return fail(
      'INVALID_RELEASE_ID',
      `Invalid releaseId "${String(params.releaseId)}" for market snapshot ID.`,
    );
  }

  const pairRes = validateNormalizedPairSymbol(params.pairSymbol);
  if (!pairRes.ok) {
    return pairRes;
  }

  let candidateId: string;
  if (params.target === 'shared') {
    if (params.ownerUid !== null) {
      return fail(
        'INVALID_OWNER_UID',
        'Shared market snapshots must have ownerUid === null.',
      );
    }
    candidateId = `${params.releaseId}__${pairRes.data}`;
  } else {
    if (
      typeof params.ownerUid !== 'string' ||
      !VALID_DOC_ID_PATTERN.test(params.ownerUid)
    ) {
      return fail(
        'INVALID_OWNER_UID',
        'Personal market snapshots require a valid ownerUid matching Firestore ID rules.',
      );
    }
    candidateId = `${params.ownerUid}__${params.releaseId}__${pairRes.data}`;
  }

  if (
    candidateId.length > MAX_DOC_ID_LENGTH ||
    !VALID_DOC_ID_PATTERN.test(candidateId)
  ) {
    return fail(
      'INVALID_SNAPSHOT_ID',
      `Generated snapshot ID exceeds Firestore ${MAX_DOC_ID_LENGTH}-character ID limit (${candidateId.length} chars).`,
    );
  }

  return { ok: true, data: candidateId };
}

/**
 * Pure builder for creating a document in `/shared_market_snapshots/{snapshotId}`
 * or `/personal_market_snapshots/{snapshotId}`.
 */
export function buildMarketSnapshotCreatePayload(
  input: BuildMarketSnapshotCreateInput,
  releaseRef?: SnapshotReleaseReference | null,
): EvaluationBuilderResult<MarketSnapshotCreateBuildOutput> {
  const expectedTier: MarketSnapshotVerificationStatus =
    input.target === 'shared' ? 'admin_verified' : 'personal_unverified';

  if (
    input.verificationStatus !== undefined &&
    input.verificationStatus !== expectedTier
  ) {
    return fail(
      'INVALID_VERIFICATION_TIER',
      `${input.target === 'shared' ? 'shared_market_snapshots' : 'personal_market_snapshots'} requires verificationStatus "${expectedTier}".`,
    );
  }

  const normalizedOwnerUid: string | null =
    input.target === 'shared' ? null : (input.ownerUid ?? null);

  if (input.target === 'shared' && input.ownerUid !== undefined && input.ownerUid !== null) {
    return fail(
      'INVALID_OWNER_UID',
      'Shared admin_verified market snapshots must have ownerUid === null.',
    );
  }

  if (
    input.target === 'personal' &&
    (typeof normalizedOwnerUid !== 'string' ||
      !VALID_DOC_ID_PATTERN.test(normalizedOwnerUid))
  ) {
    return fail(
      'INVALID_OWNER_UID',
      'Personal market snapshots require a valid ownerUid.',
    );
  }

  const indicatorRes = validateRegisteredIndicator(input.indicatorId);
  if (!indicatorRes.ok) {
    return indicatorRes;
  }

  if (
    typeof input.releaseId !== 'string' ||
    !VALID_DOC_ID_PATTERN.test(input.releaseId)
  ) {
    return fail(
      'INVALID_RELEASE_ID',
      `Invalid releaseId "${String(input.releaseId)}".`,
    );
  }

  if (releaseRef) {
    if (releaseRef.id !== input.releaseId) {
      return fail(
        'SNAPSHOT_COMPATIBILITY_MISMATCH',
        `Snapshot releaseId "${input.releaseId}" does not match target release "${releaseRef.id}".`,
      );
    }
    if (releaseRef.indicatorId !== indicatorRes.data.id) {
      return fail(
        'SNAPSHOT_COMPATIBILITY_MISMATCH',
        `Snapshot indicatorId "${indicatorRes.data.id}" does not match release indicatorId "${releaseRef.indicatorId}".`,
      );
    }
  }

  const pairRes = validateNormalizedPairSymbol(input.pairSymbol);
  if (!pairRes.ok) {
    return pairRes;
  }

  const idRes = buildMarketSnapshotId({
    target: input.target,
    ownerUid: normalizedOwnerUid,
    releaseId: input.releaseId,
    pairSymbol: pairRes.data,
  });
  if (!idRes.ok) {
    return idRes;
  }

  if (typeof input.sourceName !== 'string') {
    return fail('INVALID_SOURCE_NAME', 'sourceName must be a non-empty string.');
  }
  const trimmedSourceName = input.sourceName.trim();
  if (
    trimmedSourceName.length === 0 ||
    trimmedSourceName.length > MAX_SOURCE_NAME_LENGTH
  ) {
    return fail(
      'INVALID_SOURCE_NAME',
      `sourceName must be 1-${MAX_SOURCE_NAME_LENGTH} characters.`,
    );
  }

  const urlRes = validateHttpsSourceUrl(input.sourceUrl);
  if (!urlRes.ok) {
    return fail('INVALID_HTTPS_URL', urlRes.error.message);
  }

  const releaseTsRes = toUtcTimestampValue(
    input.releaseTimestampUtcMs,
    'releaseTimestampUtcMs',
  );
  if (!releaseTsRes.ok) {
    return releaseTsRes;
  }

  const priceAtReleaseRes = validateNullablePositivePrice(
    input.priceAtRelease,
    'priceAtRelease',
  );
  if (!priceAtReleaseRes.ok) return priceAtReleaseRes;

  const priceAt15mRes = validateNullablePositivePrice(
    input.priceAt15m,
    'priceAt15m',
  );
  if (!priceAt15mRes.ok) return priceAt15mRes;

  const priceAt30mRes = validateNullablePositivePrice(
    input.priceAt30m,
    'priceAt30m',
  );
  if (!priceAt30mRes.ok) return priceAt30mRes;

  const priceAt1hRes = validateNullablePositivePrice(
    input.priceAt1h,
    'priceAt1h',
  );
  if (!priceAt1hRes.ok) return priceAt1hRes;

  const priceAt4hRes = validateNullablePositivePrice(
    input.priceAt4h,
    'priceAt4h',
  );
  if (!priceAt4hRes.ok) return priceAt4hRes;

  const collection =
    input.target === 'shared'
      ? SHARED_MARKET_SNAPSHOTS_COLLECTION
      : PERSONAL_MARKET_SNAPSHOTS_COLLECTION;

  const payload: MarketSnapshotCreatePayload = {
    id: idRes.data,
    ownerUid: normalizedOwnerUid,
    releaseId: input.releaseId,
    indicatorId: indicatorRes.data.id,
    pairSymbol: pairRes.data,
    verificationStatus: expectedTier,
    sourceName: trimmedSourceName,
    sourceUrl: urlRes.data,
    releaseTimestampUtc: releaseTsRes.data,
    collectedUtc: { kind: 'server_time' },
    priceAtRelease: priceAtReleaseRes.data,
    priceAt15m: priceAt15mRes.data,
    priceAt30m: priceAt30mRes.data,
    priceAt1h: priceAt1hRes.data,
    priceAt4h: priceAt4hRes.data,
    createdAt: { kind: 'server_time' },
    updatedAt: { kind: 'server_time' },
  };

  return {
    ok: true,
    data: {
      collection,
      snapshotId: idRes.data,
      docPath: `${collection}/${idRes.data}`,
      documentKeys: MARKET_SNAPSHOT_SCHEMA_FIELDS,
      payload,
    },
  };
}

/**
 * Pure builder for null-only horizon backfills on existing shared or personal snapshots.
 * Strictly preserves all existing non-null prices (`hasImmutableExistingPrices` in firestore.rules)
 * and rejects attempts to modify identity/tier fields or set prices to 0/negative/null.
 */
export function buildMarketSnapshotBackfillPayload(
  existing: ExistingMarketSnapshotState,
  input: BuildMarketSnapshotBackfillInput,
): EvaluationBuilderResult<MarketSnapshotBackfillBuildOutput> {
  if (!VALID_DOC_ID_PATTERN.test(existing.id)) {
    return fail(
      'INVALID_SNAPSHOT_ID',
      `Invalid existing snapshot ID "${existing.id}".`,
    );
  }

  const target: SnapshotTargetKind =
    existing.verificationStatus === 'admin_verified' ? 'shared' : 'personal';

  if (target === 'shared' && existing.ownerUid !== null) {
    return fail(
      'INVALID_OWNER_UID',
      'Existing shared admin_verified snapshot must have ownerUid === null.',
    );
  }
  if (
    target === 'personal' &&
    (!existing.ownerUid || !VALID_DOC_ID_PATTERN.test(existing.ownerUid))
  ) {
    return fail(
      'INVALID_OWNER_UID',
      'Existing personal_unverified snapshot must have a valid ownerUid.',
    );
  }

  if (input.id !== undefined && input.id !== existing.id) {
    return fail('IMMUTABLE_FIELD_MUTATION', 'Snapshot id cannot be changed.');
  }
  if (input.ownerUid !== undefined && input.ownerUid !== existing.ownerUid) {
    return fail(
      'IMMUTABLE_FIELD_MUTATION',
      'Snapshot ownerUid cannot be changed.',
    );
  }
  if (input.releaseId !== undefined && input.releaseId !== existing.releaseId) {
    return fail(
      'IMMUTABLE_FIELD_MUTATION',
      'Snapshot releaseId cannot be changed.',
    );
  }
  if (
    input.indicatorId !== undefined &&
    input.indicatorId !== existing.indicatorId
  ) {
    return fail(
      'IMMUTABLE_FIELD_MUTATION',
      'Snapshot indicatorId cannot be changed.',
    );
  }
  if (input.pairSymbol !== undefined) {
    const pairCheck = validateNormalizedPairSymbol(input.pairSymbol);
    if (!pairCheck.ok) {
      return pairCheck;
    }
    if (pairCheck.data !== existing.pairSymbol) {
      return fail(
        'IMMUTABLE_FIELD_MUTATION',
        'Snapshot pairSymbol cannot be changed.',
      );
    }
  }
  if (
    input.verificationStatus !== undefined &&
    input.verificationStatus !== existing.verificationStatus
  ) {
    return fail(
      'IMMUTABLE_FIELD_MUTATION',
      'Snapshot verificationStatus cannot be changed.',
    );
  }

  const patch: MarketSnapshotBackfillPatchPayload = {
    updatedAt: { kind: 'server_time' },
  };
  const backfilledFields: MarketSnapshotPriceField[] = [];

  for (const field of MARKET_SNAPSHOT_PRICE_FIELDS) {
    const existingVal = existing[field];
    const incomingRaw = input[field];

    if (incomingRaw === undefined) {
      continue;
    }

    const validatedIncoming = validateNullablePositivePrice(incomingRaw, field);
    if (!validatedIncoming.ok) {
      return validatedIncoming;
    }
    const incomingVal = validatedIncoming.data;

    if (existingVal !== null) {
      if (incomingVal === null) {
        return fail(
          'IMMUTABLE_SNAPSHOT_PRICE',
          `Cannot revert non-null ${field} (${existingVal}) back to null; existing prices are immutable.`,
        );
      }
      if (incomingVal !== existingVal) {
        return fail(
          'IMMUTABLE_SNAPSHOT_PRICE',
          `Cannot overwrite existing non-null ${field} (${existingVal}) with ${incomingVal}; only null horizon slots may be backfilled.`,
        );
      }
      continue;
    }

    if (incomingVal !== null) {
      patch[field] = incomingVal;
      backfilledFields.push(field);
    }
  }

  if (backfilledFields.length === 0) {
    return fail(
      'NO_BACKFILL_CHANGES',
      'Provide at least one positive price (> 0) for a previously null snapshot price slot.',
    );
  }

  const preservedPrices = {
    priceAtRelease: patch.priceAtRelease ?? existing.priceAtRelease,
    priceAt15m: patch.priceAt15m ?? existing.priceAt15m,
    priceAt30m: patch.priceAt30m ?? existing.priceAt30m,
    priceAt1h: patch.priceAt1h ?? existing.priceAt1h,
    priceAt4h: patch.priceAt4h ?? existing.priceAt4h,
  };

  const collection =
    target === 'shared'
      ? SHARED_MARKET_SNAPSHOTS_COLLECTION
      : PERSONAL_MARKET_SNAPSHOTS_COLLECTION;

  return {
    ok: true,
    data: {
      collection,
      snapshotId: existing.id,
      docPath: `${collection}/${existing.id}`,
      mutatedFields: [...backfilledFields, 'updatedAt'],
      backfilledPriceFields: backfilledFields,
      preservedPrices,
      patch,
    },
  };
}

/**
 * Pure builder integrating `forecastScoringEngine.ts` to produce create-only,
 * revision-aware evaluation payloads for `/personal_evaluations` or `/verified_outcomes`.
 */
export function buildEvaluationRecordCreatePayload(
  input: BuildEvaluationPayloadInput,
): EvaluationBuilderResult<EvaluationPayloadBuildOutput> {
  if (!USD_REACTION_HORIZONS.includes(input.horizon)) {
    return fail(
      'INVALID_HORIZON',
      `Invalid evaluationHorizon "${String(input.horizon)}". Expected 15m, 30m, 1h, or 4h.`,
    );
  }

  if (
    typeof input.evaluatorUid !== 'string' ||
    !VALID_DOC_ID_PATTERN.test(input.evaluatorUid)
  ) {
    return fail(
      'INVALID_OWNER_UID',
      'evaluatorUid must be a valid authenticated user ID.',
    );
  }

  const { forecast, release, snapshot } = input;

  if (!VALID_DOC_ID_PATTERN.test(forecast.id)) {
    return fail(
      'INVALID_FORECAST_ID',
      `Invalid forecast.id "${forecast.id}".`,
    );
  }
  if (!VALID_DOC_ID_PATTERN.test(forecast.ownerUid)) {
    return fail(
      'INVALID_OWNER_UID',
      `Invalid forecast.ownerUid "${forecast.ownerUid}".`,
    );
  }
  if (!VALID_DOC_ID_PATTERN.test(release.id)) {
    return fail(
      'INVALID_RELEASE_ID',
      `Invalid release.id "${release.id}".`,
    );
  }

  const indicatorRes = validateRegisteredIndicator(forecast.indicatorId);
  if (!indicatorRes.ok) {
    return indicatorRes;
  }

  if (forecast.lockState !== 'locked') {
    return fail(
      'FORECAST_NOT_LOCKED',
      `Forecast "${forecast.id}" has lockState "${forecast.lockState}"; only locked pre-release forecasts can be evaluated.`,
    );
  }

  if (input.mode === 'personal' && forecast.ownerUid !== input.evaluatorUid) {
    return fail(
      'FORECAST_OWNERSHIP_MISMATCH',
      `Personal evaluation evaluator "${input.evaluatorUid}" does not own forecast "${forecast.id}".`,
    );
  }

  if (release.indicatorId !== forecast.indicatorId) {
    return fail(
      'FORECAST_RELEASE_MISMATCH',
      `Release "${release.id}" indicator "${release.indicatorId}" does not match forecast indicator "${forecast.indicatorId}".`,
    );
  }

  if (release.referencePeriod !== forecast.referencePeriod) {
    return fail(
      'FORECAST_RELEASE_MISMATCH',
      `Release "${release.id}" period "${release.referencePeriod}" does not match forecast period "${forecast.referencePeriod}".`,
    );
  }

  if (forecast.releaseId !== null && forecast.releaseId !== release.id) {
    return fail(
      'FORECAST_RELEASE_MISMATCH',
      `Forecast "${forecast.id}" is linked to release "${forecast.releaseId}", not "${release.id}".`,
    );
  }

  if (!Number.isInteger(release.revisionNumber) || release.revisionNumber < 0) {
    return fail(
      'INVALID_REVISION_NUMBER',
      `Invalid release revisionNumber "${String(release.revisionNumber)}".`,
    );
  }

  if (
    typeof input.evaluationAsOfUtcMs !== 'number' ||
    !Number.isFinite(input.evaluationAsOfUtcMs)
  ) {
    return fail(
      'INVALID_TIMESTAMP',
      'evaluationAsOfUtcMs must be a finite UTC millisecond timestamp.',
    );
  }

  if (
    input.economicMode !== undefined &&
    input.economicMode !== 'auto' &&
    input.economicMode !== 'point' &&
    input.economicMode !== 'range'
  ) {
    return fail(
      'INVALID_SCORING_PARAMETER',
      `Invalid economicMode "${String(input.economicMode)}". Expected auto, point, or range.`,
    );
  }

  if (
    input.economicPointTolerance !== undefined &&
    (typeof input.economicPointTolerance !== 'number' ||
      !Number.isFinite(input.economicPointTolerance) ||
      input.economicPointTolerance < 0)
  ) {
    return fail(
      'INVALID_SCORING_PARAMETER',
      `economicPointTolerance must be a finite non-negative number, received "${String(input.economicPointTolerance)}".`,
    );
  }

  if (
    input.usdNeutralDeadbandPct !== undefined &&
    (typeof input.usdNeutralDeadbandPct !== 'number' ||
      !Number.isFinite(input.usdNeutralDeadbandPct) ||
      input.usdNeutralDeadbandPct !== DEFAULT_USD_NEUTRAL_DEADBAND_PCT)
  ) {
    return fail(
      'INVALID_SCORING_PARAMETER',
      `usdNeutralDeadbandPct must match canonical DEFAULT_USD_NEUTRAL_DEADBAND_PCT (${DEFAULT_USD_NEUTRAL_DEADBAND_PCT}), received "${String(input.usdNeutralDeadbandPct)}".`,
    );
  }

  if (
    input.usdQuoteConvention !== undefined &&
    input.usdQuoteConvention !== 'usd_strengthens_with_price' &&
    input.usdQuoteConvention !== 'usd_weakens_with_price'
  ) {
    return fail(
      'INVALID_SCORING_PARAMETER',
      `Invalid usdQuoteConvention "${String(input.usdQuoteConvention)}".`,
    );
  }

  if (input.usdQuoteConvention !== undefined && snapshot !== null) {
    const canonicalConvention = resolveUsdPairQuoteConvention(
      snapshot.pairSymbol,
    );
    if (canonicalConvention === null) {
      return fail(
        'INVALID_SCORING_PARAMETER',
        `Cannot apply explicit usdQuoteConvention "${input.usdQuoteConvention}" to unknown pair "${snapshot.pairSymbol}".`,
      );
    }
    if (input.usdQuoteConvention !== canonicalConvention) {
      return fail(
        'INVALID_SCORING_PARAMETER',
        `usdQuoteConvention "${input.usdQuoteConvention}" does not match canonical convention "${canonicalConvention}" for pair "${snapshot.pairSymbol}".`,
      );
    }
  }

  let resolvedSnapshotSource: EvaluationSnapshotSource;
  if (snapshot !== null) {
    resolvedSnapshotSource =
      snapshot.verificationStatus === 'admin_verified' ? 'shared' : 'personal';

    if (
      input.snapshotSource !== undefined &&
      input.snapshotSource !== resolvedSnapshotSource
    ) {
      return fail(
        'SNAPSHOT_COMPATIBILITY_MISMATCH',
        `Provided snapshotSource "${input.snapshotSource}" disagrees with snapshot verificationStatus "${snapshot.verificationStatus}".`,
      );
    }

    if (!VALID_DOC_ID_PATTERN.test(snapshot.id)) {
      return fail(
        'INVALID_SNAPSHOT_ID',
        `Invalid snapshot.id "${snapshot.id}".`,
      );
    }
    if (snapshot.releaseId !== release.id) {
      return fail(
        'SNAPSHOT_COMPATIBILITY_MISMATCH',
        `Snapshot "${snapshot.id}" releaseId "${snapshot.releaseId}" does not match release "${release.id}".`,
      );
    }
    if (snapshot.indicatorId !== release.indicatorId) {
      return fail(
        'SNAPSHOT_COMPATIBILITY_MISMATCH',
        `Snapshot "${snapshot.id}" indicatorId "${snapshot.indicatorId}" does not match "${release.indicatorId}".`,
      );
    }
    if (
      resolvedSnapshotSource === 'personal' &&
      snapshot.ownerUid !== forecast.ownerUid
    ) {
      return fail(
        'FORECAST_OWNERSHIP_MISMATCH',
        `Personal snapshot "${snapshot.id}" does not belong to forecast owner "${forecast.ownerUid}".`,
      );
    }
    if (
      resolvedSnapshotSource === 'shared' &&
      snapshot.ownerUid !== null
    ) {
      return fail(
        'SNAPSHOT_COMPATIBILITY_MISMATCH',
        `Shared snapshot "${snapshot.id}" must have ownerUid === null.`,
      );
    }
  } else {
    resolvedSnapshotSource = input.snapshotSource ?? 'shared';
  }

  if (input.mode === 'admin_verified' && resolvedSnapshotSource !== 'shared') {
    return fail(
      'PERSONAL_SNAPSHOT_FORBIDDEN',
      'Admin-verified outcomes (/verified_outcomes) must never use personal_unverified market snapshots; only shared_market_snapshots are permitted.',
    );
  }

  let evaluationId: string;
  try {
    evaluationId = buildRevisionAwareEvaluationId({
      forecastId: forecast.id,
      releaseId: release.id,
      revisionNumber: release.revisionNumber,
      horizon: input.horizon,
    });
  } catch (error) {
    return fail(
      'INVALID_EVALUATION_ID',
      error instanceof Error
        ? error.message
        : 'Unable to construct revision-aware evaluation ID.',
    );
  }

  // 1) Pure economic forecast scoring
  const economicScore = scoreEconomicForecast(
    {
      lockState: forecast.lockState,
      forecastValue: forecast.forecastValue,
      forecastRangeLow: forecast.forecastRangeLow,
      forecastRangeHigh: forecast.forecastRangeHigh,
      actualValue: release.actualValue,
      releaseStatus: release.releaseStatus,
      scheduledReleaseUtcMs: release.scheduledReleaseUtcMs,
      evaluationAsOfUtcMs: input.evaluationAsOfUtcMs,
    },
    {
      mode: input.economicMode ?? 'auto',
      pointTolerance: input.economicPointTolerance,
      allowRangeWithoutPointValue: true,
    },
  );

  let persistedEconomicOutcome: EvaluationOutcome = economicScore.outcome;
  let persistedEconomicErrorAmount: number | null =
    economicScore.economicErrorAmount;
  let economicScoringDowngradedToInconclusive = false;
  let economicDowngradeReason: string | null = null;

  // Enforce firestore.rules invariant: economicOutcome in ['correct', 'incorrect']
  // requires BOTH non-null forecastValue AND non-null economicErrorAmount.
  if (
    (persistedEconomicOutcome === 'correct' ||
      persistedEconomicOutcome === 'incorrect') &&
    (!economicScore.firestoreRulesPersistableAsScored ||
      forecast.forecastValue === null ||
      persistedEconomicErrorAmount === null)
  ) {
    persistedEconomicOutcome = 'inconclusive';
    persistedEconomicErrorAmount = null;
    economicScoringDowngradedToInconclusive = true;
    economicDowngradeReason =
      economicScore.firestoreRulesNote ??
      'Range-only locked forecasts (forecastValue === null) cannot persist correct/incorrect economicOutcome under firestore.rules.';
  }

  if (persistedEconomicErrorAmount !== null) {
    persistedEconomicErrorAmount = normalizeNumericZero(
      persistedEconomicErrorAmount,
    );
  }

  // 2) Pure USD market reaction scoring
  let usdReactionScore: UsdReactionScoreResult | null = null;
  let persistedUsdOutcome: EvaluationOutcome;
  let persistedUsdHorizonChangePct: number | null;

  if (snapshot !== null) {
    if (
      typeof snapshot.releaseTimestampUtcMs !== 'number' ||
      !Number.isFinite(snapshot.releaseTimestampUtcMs)
    ) {
      return fail(
        'INVALID_TIMESTAMP',
        'snapshot.releaseTimestampUtcMs must be a finite UTC millisecond timestamp.',
      );
    }

    const releaseFloorUtcMs =
      release.revisionNumber === 0 &&
      typeof release.sourcePublishedUtcMs === 'number' &&
      Number.isFinite(release.sourcePublishedUtcMs)
        ? Math.max(release.scheduledReleaseUtcMs, release.sourcePublishedUtcMs)
        : release.scheduledReleaseUtcMs;
    const effectiveSnapshotReleaseUtcMs = Number.isFinite(releaseFloorUtcMs)
      ? Math.max(snapshot.releaseTimestampUtcMs, releaseFloorUtcMs)
      : snapshot.releaseTimestampUtcMs;

    const prices = extractSnapshotPriceForHorizon(snapshot, input.horizon);
    usdReactionScore = scoreUsdMarketReaction(
      {
        lockState: forecast.lockState,
        usdDirectionPrediction: forecast.usdDirectionPrediction,
        pairSymbol: snapshot.pairSymbol,
        horizon: input.horizon,
        releaseTimestampUtcMs: effectiveSnapshotReleaseUtcMs,
        evaluationAsOfUtcMs: input.evaluationAsOfUtcMs,
        priceAtRelease: prices.priceAtRelease,
        priceAtHorizon: prices.priceAtHorizon,
      },
      {
        neutralDeadbandPct: input.usdNeutralDeadbandPct,
        quoteConvention: input.usdQuoteConvention,
      },
    );
    persistedUsdOutcome = usdReactionScore.outcome;
    persistedUsdHorizonChangePct =
      usdReactionScore.usdHorizonChangePct !== null
        ? normalizeNumericZero(usdReactionScore.usdHorizonChangePct)
        : null;
  } else {
    const referenceReleaseMs =
      release.sourcePublishedUtcMs ?? release.scheduledReleaseUtcMs;
    const horizonElapsedAtMs =
      Number.isFinite(referenceReleaseMs)
        ? Math.trunc(referenceReleaseMs) + USD_REACTION_HORIZON_MS[input.horizon]
        : null;
    const isHorizonStillPending =
      horizonElapsedAtMs !== null &&
      input.evaluationAsOfUtcMs < horizonElapsedAtMs;
    persistedUsdOutcome = isHorizonStillPending ? 'pending' : 'inconclusive';
    persistedUsdHorizonChangePct = null;
  }

  // Defense-in-depth parity with firestore.rules line 339
  if (
    (persistedUsdOutcome === 'correct' || persistedUsdOutcome === 'incorrect') &&
    persistedUsdHorizonChangePct === null
  ) {
    persistedUsdOutcome = 'inconclusive';
  }

  const verificationTier: VerificationTier =
    input.mode === 'admin_verified' ? 'admin_verified' : 'personal_unverified';
  const evaluationSource: EvaluationSource =
    input.mode === 'admin_verified' ? 'admin_audit' : 'client_browser';
  const collection =
    input.mode === 'admin_verified'
      ? VERIFIED_OUTCOMES_COLLECTION
      : PERSONAL_EVALUATIONS_COLLECTION;

  const hasPendingDimension =
    persistedEconomicOutcome === 'pending' || persistedUsdOutcome === 'pending';

  const isEconomicScored =
    persistedEconomicOutcome === 'correct' ||
    persistedEconomicOutcome === 'incorrect';
  const isUsdScored =
    persistedUsdOutcome === 'correct' || persistedUsdOutcome === 'incorrect';

  let overallStatus: EvaluationOverallStatus;
  if (isEconomicScored && isUsdScored) {
    overallStatus = 'fully_scored';
  } else if (persistedEconomicOutcome === 'pending' && persistedUsdOutcome === 'pending') {
    overallStatus = 'pending';
  } else if (hasPendingDimension) {
    overallStatus = 'partial_pending';
  } else if (
    persistedEconomicOutcome === 'inconclusive' &&
    persistedUsdOutcome === 'inconclusive'
  ) {
    overallStatus = 'inconclusive';
  } else {
    overallStatus = 'mixed_inconclusive';
  }

  const payload: EvaluationRecordCreatePayload = {
    id: evaluationId,
    ownerUid: forecast.ownerUid,
    forecastId: forecast.id,
    releaseId: release.id,
    snapshotSource: resolvedSnapshotSource,
    snapshotId: snapshot ? snapshot.id : null,
    indicatorId: release.indicatorId,
    evaluationHorizon: input.horizon,
    economicOutcome: persistedEconomicOutcome,
    usdReactionOutcome: persistedUsdOutcome,
    economicErrorAmount: persistedEconomicErrorAmount,
    usdHorizonChangePct: persistedUsdHorizonChangePct,
    verificationTier,
    evaluationSource,
    evaluatedAt: { kind: 'server_time' },
    createdAt: { kind: 'server_time' },
    updatedAt: { kind: 'server_time' },
  };

  return {
    ok: true,
    data: {
      collection,
      evaluationId,
      docPath: `${collection}/${evaluationId}`,
      documentKeys: EVALUATION_RECORD_SCHEMA_FIELDS,
      revisionNumber: release.revisionNumber,
      overallStatus,
      hasPendingDimension,
      economicScoringDowngradedToInconclusive,
      economicDowngradeReason,
      economicScore,
      usdReactionScore,
      payload,
    },
  };
}

function validateSummaryIndicatorScope(
  indicatorScope: string,
): EvaluationBuilderResult<string> {
  if (
    typeof indicatorScope !== 'string' ||
    !VALID_DOC_ID_PATTERN.test(indicatorScope)
  ) {
    return fail(
      'INVALID_INDICATOR_SCOPE',
      `Invalid indicatorScope "${String(indicatorScope)}".`,
    );
  }
  if (indicatorScope !== 'ALL_USD' && !REGISTRY_BY_ID.has(indicatorScope)) {
    return fail(
      'INVALID_INDICATOR_SCOPE',
      `indicatorScope "${indicatorScope}" must be "ALL_USD" or a canonical USD indicator ID.`,
    );
  }
  return { ok: true, data: indicatorScope };
}

/**
 * Validates and converts a single aggregated bucket into an exact 12-field
 * Firestore document matching `isValidAccuracySummary` in `firestore.rules`.
 * Strips non-schema properties (`horizonScope`, `pendingCount`, `resolvedCount`, `summaryId`).
 */
export function buildAccuracySummaryCreatePayloadFromBucket(
  bucket: AggregatedAccuracyBucket,
): EvaluationBuilderResult<AccuracySummaryBuildEntry> {
  const scopeCheck = validateSummaryIndicatorScope(bucket.indicatorScope);
  if (!scopeCheck.ok) {
    return scopeCheck;
  }

  if (
    bucket.verificationTier !== 'personal_unverified' &&
    bucket.verificationTier !== 'admin_verified'
  ) {
    return fail(
      'INVALID_VERIFICATION_TIER',
      `Unsupported verificationTier "${String(bucket.verificationTier)}".`,
    );
  }

  if (bucket.verificationTier === 'personal_unverified') {
    if (
      typeof bucket.ownerUid !== 'string' ||
      !VALID_DOC_ID_PATTERN.test(bucket.ownerUid)
    ) {
      return fail(
        'INVALID_OWNER_UID',
        'personal_accuracy_summaries requires a valid non-null ownerUid.',
      );
    }
  } else if (
    bucket.ownerUid !== null &&
    !VALID_DOC_ID_PATTERN.test(bucket.ownerUid)
  ) {
    return fail(
      'INVALID_OWNER_UID',
      `Invalid ownerUid "${String(bucket.ownerUid)}" on verified accuracy summary.`,
    );
  }

  let canonicalSummaryId: string;
  try {
    canonicalSummaryId = buildAccuracySummaryId({
      verificationTier: bucket.verificationTier,
      ownerUid: bucket.ownerUid,
      indicatorScope: bucket.indicatorScope,
      metricScope: bucket.metricScope,
      horizonScope: bucket.horizonScope,
    });
  } catch (error) {
    return fail(
      'INVALID_SUMMARY_ID',
      error instanceof Error
        ? error.message
        : 'Unable to construct accuracy summary document ID.',
    );
  }

  if (canonicalSummaryId !== bucket.summaryId) {
    return fail(
      'INVALID_SUMMARY_ID',
      `Bucket summaryId "${bucket.summaryId}" does not match canonical ID "${canonicalSummaryId}".`,
    );
  }

  const counts = [
    bucket.totalEvaluated,
    bucket.correctCount,
    bucket.incorrectCount,
    bucket.inconclusiveCount,
  ];
  if (counts.some((n) => !Number.isInteger(n) || n < 0)) {
    return fail(
      'INVALID_SUMMARY_METRICS',
      'Accuracy summary counts must be non-negative integers.',
    );
  }

  const expectedTotal =
    bucket.correctCount + bucket.incorrectCount + bucket.inconclusiveCount;
  if (bucket.totalEvaluated !== expectedTotal) {
    return fail(
      'INVALID_SUMMARY_METRICS',
      `totalEvaluated (${bucket.totalEvaluated}) must equal correct + incorrect + inconclusive (${expectedTotal}).`,
    );
  }

  const resolvedCount = bucket.correctCount + bucket.incorrectCount;
  let normalizedAccuracyRate: number | null;
  if (resolvedCount === 0) {
    if (bucket.accuracyRate !== null) {
      return fail(
        'INVALID_SUMMARY_METRICS',
        `accuracyRate must be null when resolvedCount is 0 (received ${String(bucket.accuracyRate)}).`,
      );
    }
    normalizedAccuracyRate = null;
  } else {
    if (
      typeof bucket.accuracyRate !== 'number' ||
      !Number.isFinite(bucket.accuracyRate) ||
      bucket.accuracyRate < 0 ||
      bucket.accuracyRate > 1
    ) {
      return fail(
        'INVALID_SUMMARY_METRICS',
        `accuracyRate must be a finite number in [0, 1] when resolvedCount > 0 (received ${String(bucket.accuracyRate)}).`,
      );
    }
    const expectedRate = bucket.correctCount / resolvedCount;
    if (Math.abs(bucket.accuracyRate - expectedRate) > 1e-9) {
      return fail(
        'INVALID_SUMMARY_METRICS',
        `accuracyRate (${bucket.accuracyRate}) must equal correctCount / resolvedCount (${expectedRate}) within 1e-9.`,
      );
    }
    normalizedAccuracyRate = normalizeNumericZero(bucket.accuracyRate);
  }

  const collection =
    bucket.verificationTier === 'admin_verified'
      ? VERIFIED_ACCURACY_SUMMARIES_COLLECTION
      : PERSONAL_ACCURACY_SUMMARIES_COLLECTION;

  const payload: AccuracySummaryDocumentPayload = {
    id: canonicalSummaryId,
    ownerUid: bucket.ownerUid,
    indicatorScope: scopeCheck.data,
    metricScope: bucket.metricScope,
    verificationTier: bucket.verificationTier,
    totalEvaluated: bucket.totalEvaluated,
    correctCount: bucket.correctCount,
    incorrectCount: bucket.incorrectCount,
    inconclusiveCount: bucket.inconclusiveCount,
    accuracyRate: normalizedAccuracyRate,
    lastComputedUtc: { kind: 'server_time' },
    updatedAt: { kind: 'server_time' },
  };

  return {
    ok: true,
    data: {
      collection,
      summaryId: canonicalSummaryId,
      docPath: `${collection}/${canonicalSummaryId}`,
      documentKeys: ACCURACY_SUMMARY_SCHEMA_FIELDS,
      horizonScope: bucket.horizonScope,
      pendingCountExcluded: bucket.pendingCount,
      resolvedCount,
      payload,
    },
  };
}

/**
 * Pure builder integrating `aggregateAccuracySummaries` across evaluation records,
 * strictly separating personal_unverified vs admin_verified, economic_forecast vs
 * usd_reaction, and horizon-specific summary document IDs.
 */
export function buildAccuracySummaryBatchPayloads(
  records: readonly EvaluableRecordInput[],
  options: AccuracyAggregationOptions = {},
): EvaluationBuilderResult<AccuracySummaryBatchBuildOutput> {
  let buckets: AggregatedAccuracyBucket[];
  try {
    buckets = aggregateAccuracySummaries(records, options);
  } catch (error) {
    return fail(
      'INVALID_SUMMARY_METRICS',
      error instanceof Error
        ? error.message
        : 'Unable to aggregate evaluation records into accuracy summaries.',
    );
  }

  const personalSummaries: AccuracySummaryBuildEntry[] = [];
  const verifiedSummaries: AccuracySummaryBuildEntry[] = [];

  for (const bucket of buckets) {
    const built = buildAccuracySummaryCreatePayloadFromBucket(bucket);
    if (!built.ok) {
      return built;
    }
    if (built.data.payload.verificationTier === 'personal_unverified') {
      personalSummaries.push(built.data);
    } else {
      verifiedSummaries.push(built.data);
    }
  }

  return {
    ok: true,
    data: {
      personalSummaries,
      verifiedSummaries,
      allSummaries: [...personalSummaries, ...verifiedSummaries],
    },
  };
}

/**
 * Pure builder for updating an existing summary document while preserving immutable
 * scope/tier/ownership fields (`firestore.rules` lines 746-750 and 797-801).
 */
export function buildAccuracySummaryUpdatePayload(
  existing: ExistingAccuracySummarySnapshot,
  nextEntry: AccuracySummaryBuildEntry,
): EvaluationBuilderResult<AccuracySummaryUpdateBuildOutput> {
  if (nextEntry.payload.id !== existing.id) {
    return fail(
      'IMMUTABLE_FIELD_MUTATION',
      `Summary id cannot change from "${existing.id}" to "${nextEntry.payload.id}".`,
    );
  }
  if (nextEntry.payload.ownerUid !== existing.ownerUid) {
    return fail(
      'IMMUTABLE_FIELD_MUTATION',
      `Summary ownerUid cannot change from "${String(existing.ownerUid)}" to "${String(nextEntry.payload.ownerUid)}".`,
    );
  }
  if (nextEntry.payload.indicatorScope !== existing.indicatorScope) {
    return fail(
      'IMMUTABLE_FIELD_MUTATION',
      `Summary indicatorScope cannot change from "${existing.indicatorScope}" to "${nextEntry.payload.indicatorScope}".`,
    );
  }
  if (nextEntry.payload.metricScope !== existing.metricScope) {
    return fail(
      'IMMUTABLE_FIELD_MUTATION',
      `Summary metricScope cannot change from "${existing.metricScope}" to "${nextEntry.payload.metricScope}".`,
    );
  }
  if (nextEntry.payload.verificationTier !== existing.verificationTier) {
    return fail(
      'IMMUTABLE_FIELD_MUTATION',
      `Summary verificationTier cannot change from "${existing.verificationTier}" to "${nextEntry.payload.verificationTier}".`,
    );
  }
  const expectedCollection =
    existing.verificationTier === 'admin_verified'
      ? VERIFIED_ACCURACY_SUMMARIES_COLLECTION
      : PERSONAL_ACCURACY_SUMMARIES_COLLECTION;
  if (nextEntry.collection !== expectedCollection) {
    return fail(
      'INVALID_VERIFICATION_TIER',
      `Existing summary verificationTier "${existing.verificationTier}" does not match target collection "${nextEntry.collection}".`,
    );
  }

  return {
    ok: true,
    data: {
      collection: nextEntry.collection,
      summaryId: existing.id,
      docPath: `${nextEntry.collection}/${existing.id}`,
      mutatedFields: ACCURACY_SUMMARY_UPDATE_MUTATED_FIELDS,
      patch: {
        totalEvaluated: nextEntry.payload.totalEvaluated,
        correctCount: nextEntry.payload.correctCount,
        incorrectCount: nextEntry.payload.incorrectCount,
        inconclusiveCount: nextEntry.payload.inconclusiveCount,
        accuracyRate: nextEntry.payload.accuracyRate,
        lastComputedUtc: { kind: 'server_time' },
        updatedAt: { kind: 'server_time' },
      },
    },
  };
}
