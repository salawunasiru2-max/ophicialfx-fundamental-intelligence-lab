import {
  collection,
  doc,
  getDocFromServer,
  getDocsFromServer,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type FieldValue,
} from 'firebase/firestore';
import {
  firebaseConfigStatus,
  getFirebaseServices,
  readCurrentUserAdminMarker,
} from '../lib/firebase';
import type {
  AccuracyMetricScope,
  AccuracySummaryDoc,
  EconomicReleaseDoc,
  EconomicReleaseStatus,
  EvaluationOutcome,
  EvaluationRecordDoc,
  EvaluationSnapshotSource,
  EvaluationSource,
  ForecastEconomicBias,
  ForecastLockState,
  MarketSnapshotVerificationStatus,
  PreReleaseForecastDoc,
  UsdDirectionPrediction,
  UsdReactionHorizon,
  VerificationTier,
} from '../types/macro';
import { normalizeNumericZero } from './adminReleasePayloadBuilder';
import {
  buildAccuracySummaryBatchPayloads,
  buildAccuracySummaryUpdatePayload,
  buildEvaluationRecordCreatePayload,
  PERSONAL_ACCURACY_SUMMARIES_COLLECTION,
  PERSONAL_EVALUATIONS_COLLECTION,
  PERSONAL_MARKET_SNAPSHOTS_COLLECTION,
  SHARED_MARKET_SNAPSHOTS_COLLECTION,
  VERIFIED_ACCURACY_SUMMARIES_COLLECTION,
  VERIFIED_OUTCOMES_COLLECTION,
  type AccuracySummaryBuildEntry,
  type EvaluationBuilderErrorCode,
  type EvaluationForecastInput,
  type EvaluationOverallStatus,
  type EvaluationReleaseInput,
  type EvaluationSnapshotInput,
  type ExistingAccuracySummarySnapshot,
} from './evaluationPayloadBuilder';
import { preserveNullableNumber } from './firestoreMacroReadService';
import {
  aggregateAccuracySummariesWithDiagnostics,
  type EvaluableRecordInput,
  type RevisionAggregationPolicy,
  type UsdPairQuoteConvention,
  type EconomicScoringMode,
} from './forecastScoringEngine';

/**
 * Stage 11 (Step E1-B): Firestore Forecast Evaluation & Accuracy Summary Service.
 *
 * Security & correctness guarantees:
 * - Admin evaluation queries `/pre_release_forecasts` with `where('lockState', '==', 'locked')`
 *   via `getDocsFromServer` so rules (`allow list: if isAdmin() && resource.data.lockState == 'locked'`)
 *   succeed and draft forecasts are never returned.
 * - Evaluates ONLY compatible locked forecasts against published or revised releases
 *   (`releaseStatus in ['released', 'revised']` with non-null `actualValue`).
 * - Admin-verified outcomes (`/verified_outcomes`) strictly enforce `shared_market_snapshots`
 *   only; personal snapshots are unconditionally rejected (`personal_snapshot_forbidden`).
 * - Personal evaluations (`/personal_evaluations`) support owned `personal_market_snapshots`
 *   or `shared_market_snapshots` and strictly scope ownership to `auth.uid`.
 * - Enforces deterministic revision-aware IDs (`{forecastId}__rev{revisionNumber}__{horizon}`),
 *   create-only semantics (`duplicate_evaluation` on existing doc), `serverTimestamp()`,
 *   and server readback verification of all 17 fields.
 * - Never modifies `/pre_release_forecasts` or `/economic_releases`.
 * - Recomputes personal and verified accuracy summaries idempotently using
 *   `aggregateAccuracySummaries` via `evaluationPayloadBuilder.ts`, keeping
 *   `personal_unverified` vs `admin_verified`, `economic_forecast` vs `usd_reaction`,
 *   and horizon-specific buckets strictly separated, and reporting partial failures explicitly.
 */

export const PRE_RELEASE_FORECASTS_COLLECTION =
  'pre_release_forecasts' as const;
export const ECONOMIC_RELEASES_COLLECTION = 'economic_releases' as const;
export {
  PERSONAL_ACCURACY_SUMMARIES_COLLECTION,
  PERSONAL_EVALUATIONS_COLLECTION,
  PERSONAL_MARKET_SNAPSHOTS_COLLECTION,
  SHARED_MARKET_SNAPSHOTS_COLLECTION,
  VERIFIED_ACCURACY_SUMMARIES_COLLECTION,
  VERIFIED_OUTCOMES_COLLECTION,
};

const VALID_DOC_ID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;

export type EvaluationServiceFailureReason =
  | 'confirmation_required'
  | 'unconfigured'
  | 'unauthenticated'
  | 'unverified_email'
  | 'not_admin'
  | 'ownership_mismatch'
  | 'validation_error'
  | 'not_found'
  | 'forecast_not_locked'
  | 'release_not_found'
  | 'release_not_published'
  | 'snapshot_not_found'
  | 'personal_snapshot_forbidden'
  | 'compatibility_mismatch'
  | 'duplicate_evaluation'
  | 'tier_isolation_violation'
  | 'immutable_field_mutation'
  | 'partial_failure'
  | 'permission_denied'
  | 'firestore_unavailable'
  | 'firestore_error'
  | 'verification_failed';

export interface EvaluationServiceFailure {
  ok: false;
  committed: false | 'unverified';
  reason: EvaluationServiceFailureReason;
  message: string;
  evaluationId: string | null;
  errorCode?: string;
}

export interface EvaluationMutationSuccess {
  ok: true;
  committed: true;
  verifiedByServerRead: true;
  collection:
    | typeof PERSONAL_EVALUATIONS_COLLECTION
    | typeof VERIFIED_OUTCOMES_COLLECTION;
  evaluationId: string;
  docPath: string;
  authorizedByUid: string;
  revisionNumber: number;
  overallStatus: EvaluationOverallStatus;
  economicScoringDowngradedToInconclusive: boolean;
  economicDowngradeReason: string | null;
  document: EvaluationRecordDoc;
}

export type EvaluationMutationResult =
  | EvaluationMutationSuccess
  | EvaluationServiceFailure;

export type EvaluationAdminAuthorizationResult =
  | {
      authorized: true;
      uid: string;
    }
  | {
      authorized: false;
      reason:
        | 'unconfigured'
        | 'unauthenticated'
        | 'unverified_email'
        | 'not_admin'
        | 'ownership_mismatch'
        | 'permission_denied'
        | 'firestore_unavailable'
        | 'firestore_error';
      message: string;
    };

export type EvaluationUserAuthorizationResult =
  | {
      authorized: true;
      uid: string;
    }
  | {
      authorized: false;
      reason:
        | 'unconfigured'
        | 'unauthenticated'
        | 'unverified_email'
        | 'ownership_mismatch';
      message: string;
    };

export interface FetchAdminLockedForecastsOptions {
  indicatorId?: string;
  releaseId?: string;
  ownerUid?: string;
}

export type LockedForecastListReadResult =
  | {
      status: 'ready';
      data: PreReleaseForecastDoc[];
      fetchedAtIso: string;
    }
  | {
      status: 'empty';
      data: [];
      fetchedAtIso: string;
    }
  | {
      status:
        | 'unconfigured'
        | 'unauthenticated'
        | 'unverified_email'
        | 'not_admin'
        | 'validation_error'
        | 'permission_denied'
        | 'firestore_unavailable'
        | 'firestore_error';
      data: null;
      message: string;
    };

export type LockedForecastSingleReadResult =
  | {
      status: 'ready';
      data: PreReleaseForecastDoc;
    }
  | {
      status: 'not_found' | 'not_locked';
      data: null;
      message: string;
    }
  | {
      status:
        | 'unconfigured'
        | 'unauthenticated'
        | 'unverified_email'
        | 'not_admin'
        | 'validation_error'
        | 'permission_denied'
        | 'firestore_unavailable'
        | 'firestore_error';
      data: null;
      message: string;
    };

export interface EvaluatePersonalForecastInput {
  /** Optional explicit owner check; defaults to authenticated UID and rejects mismatches */
  expectedOwnerUid?: string;
  forecastId: string;
  releaseId: string;
  horizon: UsdReactionHorizon;
  snapshotSource?: EvaluationSnapshotSource;
  snapshotId?: string | null;
  evaluationAsOfUtcMs?: number;
  economicMode?: EconomicScoringMode;
  economicPointTolerance?: number;
  usdNeutralDeadbandPct?: number;
  usdQuoteConvention?: UsdPairQuoteConvention;
  confirmWrite: boolean;
}

export interface EvaluateVerifiedOutcomeInput {
  forecastId: string;
  releaseId: string;
  horizon: UsdReactionHorizon;
  /** Admins may only pass 'shared' or omit; passing 'personal' is unconditionally rejected */
  snapshotSource?: EvaluationSnapshotSource;
  snapshotId?: string | null;
  evaluationAsOfUtcMs?: number;
  economicMode?: EconomicScoringMode;
  economicPointTolerance?: number;
  usdNeutralDeadbandPct?: number;
  usdQuoteConvention?: UsdPairQuoteConvention;
  confirmWrite: boolean;
}

export interface FetchEvaluationsOptions {
  indicatorId?: string;
  releaseId?: string;
  forecastId?: string;
  horizon?: UsdReactionHorizon;
}

export type EvaluationListReadResult =
  | {
      status: 'ready';
      data: EvaluationRecordDoc[];
      fetchedAtIso: string;
      excludedMalformedCount?: number;
      excludedMalformedIds?: string[];
    }
  | {
      status: 'empty';
      data: [];
      fetchedAtIso: string;
      excludedMalformedCount?: number;
      excludedMalformedIds?: string[];
    }
  | {
      status:
        | 'unconfigured'
        | 'unauthenticated'
        | 'unverified_email'
        | 'validation_error'
        | 'permission_denied'
        | 'firestore_unavailable'
        | 'firestore_error';
      data: null;
      message: string;
    };

export interface RecomputeAccuracySummariesInput {
  /** Optional explicit owner check for personal summary recomputation */
  expectedOwnerUid?: string;
  revisionPolicy?: RevisionAggregationPolicy;
  includeAllUsdRollup?: boolean;
  /** Used only for admin verified summary recomputation; defaults to false (global shared summaries) */
  groupByOwner?: boolean;
  confirmWrite: boolean;
}

export interface AccuracySummaryWriteItemResult {
  summaryId: string;
  docPath: string;
  operation: 'created' | 'updated';
  document: AccuracySummaryDoc;
}

export interface AccuracySummaryWriteItemFailure {
  summaryId: string;
  docPath: string;
  committed: false | 'unverified';
  reason: EvaluationServiceFailureReason;
  message: string;
  errorCode?: string;
}

export interface AccuracySummaryDiagnosticsFields {
  revisionPolicy?: RevisionAggregationPolicy;
  validEvaluationCount?: number;
  economicAggregatedCount?: number;
  usdAggregatedCount?: number;
  excludedEvaluationCount?: number;
  skippedMalformedCount?: number;
  skippedMalformedIds?: string[];
  skippedByRevisionPolicyCount?: number;
  staleSummaryIds?: string[];
  zeroedStaleSummaryIds?: string[];
}

export interface AccuracySummaryRecomputeSuccess
  extends AccuracySummaryDiagnosticsFields {
  ok: true;
  committed: true;
  verifiedByServerRead: true;
  status: 'ready' | 'empty';
  collection:
    | typeof PERSONAL_ACCURACY_SUMMARIES_COLLECTION
    | typeof VERIFIED_ACCURACY_SUMMARIES_COLLECTION;
  authorizedByUid: string;
  sourceEvaluationCount: number;
  summaryCount: number;
  summaries: AccuracySummaryWriteItemResult[];
}

export interface AccuracySummaryRecomputeFailure
  extends AccuracySummaryDiagnosticsFields {
  ok: false;
  committed: false | 'unverified';
  partialSuccess: boolean;
  reason: EvaluationServiceFailureReason;
  message: string;
  collection:
    | typeof PERSONAL_ACCURACY_SUMMARIES_COLLECTION
    | typeof VERIFIED_ACCURACY_SUMMARIES_COLLECTION;
  sourceEvaluationCount: number;
  committedCount: number;
  failedCount: number;
  succeededSummaries: AccuracySummaryWriteItemResult[];
  failedSummaries: AccuracySummaryWriteItemFailure[];
}

export type AccuracySummaryRecomputeResult =
  | AccuracySummaryRecomputeSuccess
  | AccuracySummaryRecomputeFailure;

export interface FetchAccuracySummariesOptions {
  indicatorScope?: string;
  metricScope?: AccuracyMetricScope;
}

export type AccuracySummaryListReadResult =
  | {
      status: 'ready';
      data: AccuracySummaryDoc[];
      fetchedAtIso: string;
    }
  | {
      status: 'empty';
      data: [];
      fetchedAtIso: string;
    }
  | {
      status:
        | 'unconfigured'
        | 'unauthenticated'
        | 'unverified_email'
        | 'validation_error'
        | 'permission_denied'
        | 'firestore_unavailable'
        | 'firestore_error';
      data: null;
      message: string;
    };

interface FirestoreEvaluationWriteDoc {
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
  evaluatedAt: FieldValue;
  createdAt: FieldValue;
  updatedAt: FieldValue;
}

interface FirestoreAccuracySummaryCreateDoc {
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
  lastComputedUtc: FieldValue;
  updatedAt: FieldValue;
}

interface FirestoreAccuracySummaryUpdatePatch {
  totalEvaluated: number;
  correctCount: number;
  incorrectCount: number;
  inconclusiveCount: number;
  accuracyRate: number | null;
  lastComputedUtc: FieldValue;
  updatedAt: FieldValue;
}

function evalFailure(
  reason: EvaluationServiceFailureReason,
  message: string,
  evaluationId: string | null,
  options?: {
    committed?: false | 'unverified';
    errorCode?: string;
  },
): EvaluationServiceFailure {
  return {
    ok: false,
    committed: options?.committed ?? false,
    reason,
    message,
    evaluationId,
    ...(options?.errorCode !== undefined
      ? { errorCode: options.errorCode }
      : {}),
  };
}

function mapBuilderErrorToReason(
  code: EvaluationBuilderErrorCode,
): EvaluationServiceFailureReason {
  switch (code) {
    case 'FORECAST_NOT_LOCKED':
      return 'forecast_not_locked';
    case 'FORECAST_OWNERSHIP_MISMATCH':
      return 'ownership_mismatch';
    case 'FORECAST_RELEASE_MISMATCH':
    case 'SNAPSHOT_COMPATIBILITY_MISMATCH':
      return 'compatibility_mismatch';
    case 'PERSONAL_SNAPSHOT_FORBIDDEN':
      return 'personal_snapshot_forbidden';
    case 'IMMUTABLE_FIELD_MUTATION':
      return 'immutable_field_mutation';
    default:
      return 'validation_error';
  }
}

function extractFirestoreErrorCode(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    return String((error as { code?: unknown }).code ?? '');
  }
  return '';
}

function classifyFirestoreEvalError(
  error: unknown,
  evaluationId: string | null,
  committed: false | 'unverified' = false,
): EvaluationServiceFailure {
  const code = extractFirestoreErrorCode(error);
  const rawMessage = error instanceof Error ? error.message : String(error);

  if (
    code === 'permission-denied' ||
    rawMessage.includes('Missing or insufficient permissions') ||
    rawMessage.includes('PERMISSION_DENIED')
  ) {
    return evalFailure(
      'permission_denied',
      'Firestore denied access to evaluation or summary data under security rules. No retry was attempted.',
      evaluationId,
      { committed, errorCode: code || 'permission-denied' },
    );
  }

  if (code === 'already-exists') {
    return evalFailure(
      'duplicate_evaluation',
      'Evaluation record already exists on Firestore; evaluations are create-only and cannot be overwritten.',
      evaluationId,
      { committed, errorCode: code },
    );
  }

  if (code === 'not-found') {
    return evalFailure(
      'not_found',
      'Target Firestore document was not found on the server.',
      evaluationId,
      { committed, errorCode: code },
    );
  }

  if (
    code === 'unavailable' ||
    code === 'deadline-exceeded' ||
    rawMessage.includes('the client is offline') ||
    rawMessage.includes('Failed to get document') ||
    rawMessage.includes('Failed to get documents') ||
    /network|fetch failed|timed out|offline/i.test(rawMessage)
  ) {
    return evalFailure(
      'firestore_unavailable',
      'Firestore server is offline or unreachable; evaluation operation could not be confirmed.',
      evaluationId,
      { committed, errorCode: code || 'unavailable' },
    );
  }

  if (code === 'unauthenticated') {
    return evalFailure(
      'unauthenticated',
      'Firebase authentication session is missing or expired.',
      evaluationId,
      { committed, errorCode: code },
    );
  }

  return evalFailure(
    committed === 'unverified' ? 'verification_failed' : 'firestore_error',
    committed === 'unverified'
      ? 'Write completed on client, but server readback verification failed.'
      : 'Firestore rejected or failed to confirm the evaluation operation.',
    evaluationId,
    { committed, errorCode: code || 'unknown' },
  );
}

function timestampToMillis(ts: unknown): number | null {
  if (ts === null || ts === undefined) {
    return null;
  }
  if (
    typeof ts === 'object' &&
    'toMillis' in ts &&
    typeof (ts as { toMillis?: unknown }).toMillis === 'function'
  ) {
    const ms = (ts as { toMillis: () => number }).toMillis();
    return Number.isFinite(ms) ? ms : null;
  }
  if (
    typeof ts === 'object' &&
    'seconds' in ts &&
    typeof (ts as { seconds?: unknown }).seconds === 'number'
  ) {
    const secs = (ts as { seconds: number }).seconds;
    const nanos =
      'nanoseconds' in ts &&
      typeof (ts as { nanoseconds?: unknown }).nanoseconds === 'number'
        ? (ts as { nanoseconds: number }).nanoseconds
        : 0;
    const ms = secs * 1000 + Math.floor(nanos / 1_000_000);
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

function parseOptionalFiniteNumber(
  value: unknown,
): { ok: true; value: number | null } | { ok: false } {
  if (value === null) {
    return { ok: true, value: null };
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return { ok: true, value: normalizeNumericZero(value) };
  }
  return { ok: false };
}

function parseOptionalPositivePrice(
  value: unknown,
): { ok: true; value: number | null } | { ok: false } {
  if (value === null) {
    return { ok: true, value: null };
  }
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return { ok: true, value: normalizeNumericZero(value) };
  }
  return { ok: false };
}

function normalizeForecastDoc(
  raw: PreReleaseForecastDoc,
  docId: string,
): PreReleaseForecastDoc {
  const point = preserveNullableNumber(raw.forecastValue);
  const low = preserveNullableNumber(raw.forecastRangeLow);
  const high = preserveNullableNumber(raw.forecastRangeHigh);
  return {
    ...raw,
    id: raw.id || docId,
    forecastValue: point === null ? null : normalizeNumericZero(point),
    forecastRangeLow: low === null ? null : normalizeNumericZero(low),
    forecastRangeHigh: high === null ? null : normalizeNumericZero(high),
    confidenceNote:
      typeof raw.confidenceNote === 'string' ? raw.confidenceNote : null,
  };
}

function toEvaluationForecastInput(
  raw: Record<string, unknown>,
  docId: string,
): EvaluationForecastInput | null {
  const pointRes = parseOptionalFiniteNumber(raw.forecastValue);
  const lowRes = parseOptionalFiniteNumber(raw.forecastRangeLow);
  const highRes = parseOptionalFiniteNumber(raw.forecastRangeHigh);
  if (!pointRes.ok || !lowRes.ok || !highRes.ok) {
    return null;
  }

  if (
    typeof raw.ownerUid !== 'string' ||
    typeof raw.indicatorId !== 'string' ||
    typeof raw.referencePeriod !== 'string' ||
    (raw.releaseId !== null && typeof raw.releaseId !== 'string') ||
    (raw.lockState !== 'draft' && raw.lockState !== 'locked') ||
    (raw.usdDirectionPrediction !== 'bullish' &&
      raw.usdDirectionPrediction !== 'bearish' &&
      raw.usdDirectionPrediction !== 'neutral')
  ) {
    return null;
  }

  return {
    id: typeof raw.id === 'string' ? raw.id : docId,
    ownerUid: raw.ownerUid,
    indicatorId: raw.indicatorId,
    releaseId: raw.releaseId,
    referencePeriod: raw.referencePeriod,
    forecastValue: pointRes.value,
    forecastRangeLow: lowRes.value,
    forecastRangeHigh: highRes.value,
    usdDirectionPrediction: raw.usdDirectionPrediction as UsdDirectionPrediction,
    lockState: raw.lockState as ForecastLockState,
  };
}

function toEvaluationReleaseInput(
  raw: Record<string, unknown>,
  docId: string,
): EvaluationReleaseInput | null {
  const scheduledMs = timestampToMillis(raw.scheduledReleaseUtc);
  if (scheduledMs === null) {
    return null;
  }

  const releaseStatus = raw.releaseStatus as EconomicReleaseStatus;
  if (
    releaseStatus !== 'scheduled' &&
    releaseStatus !== 'released' &&
    releaseStatus !== 'revised' &&
    releaseStatus !== 'missing'
  ) {
    return null;
  }

  const actualRes = parseOptionalFiniteNumber(raw.actualValue);
  if (!actualRes.ok) {
    return null;
  }

  const sourcePublishedMs =
    raw.sourcePublishedUtc === null || raw.sourcePublishedUtc === undefined
      ? null
      : timestampToMillis(raw.sourcePublishedUtc);
  if (
    raw.sourcePublishedUtc !== null &&
    raw.sourcePublishedUtc !== undefined &&
    sourcePublishedMs === null
  ) {
    return null;
  }

  if (
    typeof raw.indicatorId !== 'string' ||
    typeof raw.referencePeriod !== 'string' ||
    typeof raw.revisionNumber !== 'number' ||
    !Number.isInteger(raw.revisionNumber)
  ) {
    return null;
  }

  return {
    id: typeof raw.id === 'string' ? raw.id : docId,
    indicatorId: raw.indicatorId,
    referencePeriod: raw.referencePeriod,
    releaseStatus,
    actualValue: actualRes.value,
    revisionNumber: raw.revisionNumber,
    scheduledReleaseUtcMs: scheduledMs,
    sourcePublishedUtcMs: sourcePublishedMs,
  };
}

function toEvaluationSnapshotInput(
  raw: Record<string, unknown>,
  docId: string,
): EvaluationSnapshotInput | null {
  const releaseTsMs = timestampToMillis(raw.releaseTimestampUtc);
  if (releaseTsMs === null) {
    return null;
  }

  if (
    typeof raw.releaseId !== 'string' ||
    typeof raw.indicatorId !== 'string' ||
    typeof raw.pairSymbol !== 'string' ||
    (raw.ownerUid !== null && typeof raw.ownerUid !== 'string') ||
    (raw.verificationStatus !== 'admin_verified' &&
      raw.verificationStatus !== 'personal_unverified')
  ) {
    return null;
  }

  const pRel = parseOptionalPositivePrice(raw.priceAtRelease);
  const p15m = parseOptionalPositivePrice(raw.priceAt15m);
  const p30m = parseOptionalPositivePrice(raw.priceAt30m);
  const p1h = parseOptionalPositivePrice(raw.priceAt1h);
  const p4h = parseOptionalPositivePrice(raw.priceAt4h);
  if (!pRel.ok || !p15m.ok || !p30m.ok || !p1h.ok || !p4h.ok) {
    return null;
  }

  return {
    id: typeof raw.id === 'string' ? raw.id : docId,
    ownerUid: raw.ownerUid,
    releaseId: raw.releaseId,
    indicatorId: raw.indicatorId,
    pairSymbol: raw.pairSymbol,
    verificationStatus: raw.verificationStatus as MarketSnapshotVerificationStatus,
    releaseTimestampUtcMs: releaseTsMs,
    priceAtRelease: pRel.value,
    priceAt15m: p15m.value,
    priceAt30m: p30m.value,
    priceAt1h: p1h.value,
    priceAt4h: p4h.value,
  };
}

function normalizeEvaluationReadDoc(
  raw: EvaluationRecordDoc,
): EvaluationRecordDoc {
  const errNum = preserveNullableNumber(raw.economicErrorAmount);
  const pctNum = preserveNullableNumber(raw.usdHorizonChangePct);
  return {
    ...raw,
    id: typeof raw.id === 'string' ? raw.id : '',
    snapshotId: typeof raw.snapshotId === 'string' ? raw.snapshotId : null,
    economicErrorAmount: errNum === null ? null : normalizeNumericZero(errNum),
    usdHorizonChangePct: pctNum === null ? null : normalizeNumericZero(pctNum),
  };
}

function doesEvaluationReadbackMatch(
  readback: EvaluationRecordDoc,
  expected: {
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
  },
): boolean {
  if (
    timestampToMillis(readback.evaluatedAt) === null ||
    timestampToMillis(readback.createdAt) === null ||
    timestampToMillis(readback.updatedAt) === null
  ) {
    return false;
  }

  return (
    readback.id === expected.id &&
    readback.ownerUid === expected.ownerUid &&
    readback.forecastId === expected.forecastId &&
    readback.releaseId === expected.releaseId &&
    readback.snapshotSource === expected.snapshotSource &&
    readback.snapshotId === expected.snapshotId &&
    readback.indicatorId === expected.indicatorId &&
    readback.evaluationHorizon === expected.evaluationHorizon &&
    readback.economicOutcome === expected.economicOutcome &&
    readback.usdReactionOutcome === expected.usdReactionOutcome &&
    readback.economicErrorAmount === expected.economicErrorAmount &&
    readback.usdHorizonChangePct === expected.usdHorizonChangePct &&
    readback.verificationTier === expected.verificationTier &&
    readback.evaluationSource === expected.evaluationSource
  );
}

function normalizeSummaryReadDoc(raw: AccuracySummaryDoc): AccuracySummaryDoc {
  const accRate = preserveNullableNumber(raw.accuracyRate);
  return {
    ...raw,
    id: typeof raw.id === 'string' ? raw.id : '',
    ownerUid: typeof raw.ownerUid === 'string' ? raw.ownerUid : null,
    totalEvaluated: normalizeNumericZero(raw.totalEvaluated),
    correctCount: normalizeNumericZero(raw.correctCount),
    incorrectCount: normalizeNumericZero(raw.incorrectCount),
    inconclusiveCount: normalizeNumericZero(raw.inconclusiveCount),
    accuracyRate: accRate === null ? null : normalizeNumericZero(accRate),
  };
}

function toExistingSummarySnapshot(
  raw: Record<string, unknown>,
  docId: string,
): ExistingAccuracySummarySnapshot | null {
  if (
    typeof raw.id !== 'string' ||
    raw.id !== docId ||
    typeof raw.indicatorScope !== 'string' ||
    (raw.ownerUid !== null && typeof raw.ownerUid !== 'string') ||
    (raw.metricScope !== 'economic_forecast' &&
      raw.metricScope !== 'usd_reaction') ||
    (raw.verificationTier !== 'personal_unverified' &&
      raw.verificationTier !== 'admin_verified')
  ) {
    return null;
  }

  return {
    id: raw.id,
    ownerUid: raw.ownerUid,
    indicatorScope: raw.indicatorScope,
    metricScope: raw.metricScope,
    verificationTier: raw.verificationTier,
  };
}

function doesSummaryReadbackMatch(
  readback: AccuracySummaryDoc,
  expected: AccuracySummaryBuildEntry['payload'],
): boolean {
  if (
    timestampToMillis(readback.lastComputedUtc) === null ||
    timestampToMillis(readback.updatedAt) === null
  ) {
    return false;
  }

  return (
    readback.id === expected.id &&
    readback.ownerUid === expected.ownerUid &&
    readback.indicatorScope === expected.indicatorScope &&
    readback.metricScope === expected.metricScope &&
    readback.verificationTier === expected.verificationTier &&
    readback.totalEvaluated === expected.totalEvaluated &&
    readback.correctCount === expected.correctCount &&
    readback.incorrectCount === expected.incorrectCount &&
    readback.inconclusiveCount === expected.inconclusiveCount &&
    readback.accuracyRate === expected.accuracyRate
  );
}

/**
 * Verifies signed-in Firebase user, verified email claims, session stability,
 * and `/admins/{uid}` marker before Admin evaluation / verified-summary operations.
 */
export async function verifyEvaluationAdminAuthorization(): Promise<EvaluationAdminAuthorizationResult> {
  if (!firebaseConfigStatus.isConfigured) {
    return {
      authorized: false,
      reason: 'unconfigured',
      message: 'Firebase client configuration is incomplete.',
    };
  }

  const services = getFirebaseServices();
  if (!services) {
    return {
      authorized: false,
      reason: 'unconfigured',
      message: 'Firebase services are not initialized.',
    };
  }

  const currentUser = services.auth.currentUser;
  if (!currentUser) {
    return {
      authorized: false,
      reason: 'unauthenticated',
      message:
        'Authentication is required before executing Admin evaluation operations.',
    };
  }

  const capturedUid = currentUser.uid;
  let claimsVerified = false;
  try {
    const tokenResult = await currentUser.getIdTokenResult();
    claimsVerified =
      Boolean(currentUser.emailVerified) &&
      tokenResult.claims.email_verified === true;
  } catch {
    claimsVerified = false;
  }

  const liveUidAfterClaims =
    getFirebaseServices()?.auth.currentUser?.uid ?? null;
  if (liveUidAfterClaims !== capturedUid) {
    return {
      authorized: false,
      reason:
        liveUidAfterClaims === null ? 'unauthenticated' : 'ownership_mismatch',
      message:
        liveUidAfterClaims === null
          ? 'Signed out while verifying Admin evaluation session.'
          : 'Authenticated account changed while verifying Admin evaluation session.',
    };
  }

  if (!claimsVerified) {
    return {
      authorized: false,
      reason: 'unverified_email',
      message:
        'Verified email is required in Firebase ID token claims before Admin evaluation operations.',
    };
  }

  const adminMarker = await readCurrentUserAdminMarker(capturedUid);
  const liveUidAfterMarker =
    getFirebaseServices()?.auth.currentUser?.uid ?? null;
  if (liveUidAfterMarker !== capturedUid) {
    return {
      authorized: false,
      reason:
        liveUidAfterMarker === null ? 'unauthenticated' : 'ownership_mismatch',
      message:
        liveUidAfterMarker === null
          ? 'Signed out while verifying Admin marker.'
          : 'Authenticated account changed while verifying Admin marker.',
    };
  }

  if (adminMarker.status === 'admin') {
    return { authorized: true, uid: capturedUid };
  }

  if (adminMarker.status === 'missing') {
    return {
      authorized: false,
      reason: 'not_admin',
      message:
        'Only recognized Admin accounts (/admins/{uid}) may perform Admin-verified evaluations or read all locked forecasts.',
    };
  }

  if (adminMarker.status === 'permission_denied') {
    return {
      authorized: false,
      reason: 'permission_denied',
      message: adminMarker.message,
    };
  }

  const isOffline = adminMarker.message.toLowerCase().includes('offline');
  return {
    authorized: false,
    reason: isOffline ? 'firestore_unavailable' : 'firestore_error',
    message: adminMarker.message,
  };
}

/**
 * Verifies signed-in Firebase user, verified email claims, session stability,
 * and optional expected UID ownership match for personal evaluation / summary operations.
 */
export async function verifyEvaluationUserAuthorization(
  expectedOwnerUid?: string,
): Promise<EvaluationUserAuthorizationResult> {
  if (!firebaseConfigStatus.isConfigured) {
    return {
      authorized: false,
      reason: 'unconfigured',
      message: 'Firebase client configuration is incomplete.',
    };
  }

  const services = getFirebaseServices();
  if (!services) {
    return {
      authorized: false,
      reason: 'unconfigured',
      message: 'Firebase services are not initialized.',
    };
  }

  const currentUser = services.auth.currentUser;
  if (!currentUser) {
    return {
      authorized: false,
      reason: 'unauthenticated',
      message: 'Sign in with Google before running forecast evaluations.',
    };
  }

  const capturedUid = currentUser.uid;
  let claimsVerified = false;
  try {
    const tokenResult = await currentUser.getIdTokenResult();
    claimsVerified =
      Boolean(currentUser.emailVerified) &&
      tokenResult.claims.email_verified === true;
  } catch {
    claimsVerified = false;
  }

  const liveUidAfterCheck =
    getFirebaseServices()?.auth.currentUser?.uid ?? null;
  if (liveUidAfterCheck !== capturedUid) {
    return {
      authorized: false,
      reason:
        liveUidAfterCheck === null ? 'unauthenticated' : 'ownership_mismatch',
      message:
        liveUidAfterCheck === null
          ? 'Signed out while verifying evaluation session.'
          : 'Authenticated account changed while verifying evaluation session.',
    };
  }

  if (!claimsVerified) {
    return {
      authorized: false,
      reason: 'unverified_email',
      message:
        'Verified email is required in Firebase ID token claims before evaluating forecasts.',
    };
  }

  if (expectedOwnerUid !== undefined && expectedOwnerUid !== capturedUid) {
    return {
      authorized: false,
      reason: 'ownership_mismatch',
      message:
        'Personal evaluation and summary operations are strictly scoped to the authenticated owner UID.',
    };
  }

  return { authorized: true, uid: capturedUid };
}

/**
 * Admin-only server read of locked pre-release forecasts (`where('lockState', '==', 'locked')`)
 * so Admin audit workflows never receive draft forecasts and satisfy `firestore.rules`.
 */
export async function fetchLockedForecastsForAdminEvaluation(
  options?: FetchAdminLockedForecastsOptions,
): Promise<LockedForecastListReadResult> {
  if (
    options?.indicatorId !== undefined &&
    !VALID_DOC_ID_PATTERN.test(options.indicatorId)
  ) {
    return {
      status: 'validation_error',
      data: null,
      message: 'Invalid indicatorId filter for locked forecast query.',
    };
  }
  if (
    options?.releaseId !== undefined &&
    !VALID_DOC_ID_PATTERN.test(options.releaseId)
  ) {
    return {
      status: 'validation_error',
      data: null,
      message: 'Invalid releaseId filter for locked forecast query.',
    };
  }
  if (
    options?.ownerUid !== undefined &&
    !VALID_DOC_ID_PATTERN.test(options.ownerUid)
  ) {
    return {
      status: 'validation_error',
      data: null,
      message: 'Invalid ownerUid filter for locked forecast query.',
    };
  }

  const authCheck = await verifyEvaluationAdminAuthorization();
  if (!authCheck.authorized) {
    return {
      status:
        authCheck.reason === 'ownership_mismatch'
          ? 'permission_denied'
          : authCheck.reason,
      data: null,
      message: authCheck.message,
    };
  }

  const services = getFirebaseServices();
  if (!services) {
    return {
      status: 'unconfigured',
      data: null,
      message: 'Firebase services are unavailable.',
    };
  }

  try {
    const snap = await getDocsFromServer(
      query(
        collection(services.db, PRE_RELEASE_FORECASTS_COLLECTION),
        where('lockState', '==', 'locked'),
      ),
    );

    const records = snap.docs
      .map((d) =>
        normalizeForecastDoc(d.data() as PreReleaseForecastDoc, d.id),
      )
      .filter((item) => item.lockState === 'locked')
      .filter((item) => {
        if (options?.indicatorId && item.indicatorId !== options.indicatorId) {
          return false;
        }
        if (options?.releaseId && item.releaseId !== options.releaseId) {
          return false;
        }
        if (options?.ownerUid && item.ownerUid !== options.ownerUid) {
          return false;
        }
        return true;
      })
      .sort((a, b) => a.id.localeCompare(b.id));

    const fetchedAtIso = new Date().toISOString();
    if (records.length === 0) {
      return { status: 'empty', data: [], fetchedAtIso };
    }
    return { status: 'ready', data: records, fetchedAtIso };
  } catch (error) {
    const classified = classifyFirestoreEvalError(error, null);
    return {
      status:
        classified.reason === 'permission_denied'
          ? 'permission_denied'
          : classified.reason === 'firestore_unavailable'
            ? 'firestore_unavailable'
            : classified.reason === 'unauthenticated'
              ? 'unauthenticated'
              : 'firestore_error',
      data: null,
      message: classified.message,
    };
  }
}

/**
 * Admin-only server read of a single `/pre_release_forecasts/{forecastId}` document,
 * enforcing `lockState === 'locked'`.
 */
export async function fetchLockedForecastByIdForAdmin(
  forecastId: string,
): Promise<LockedForecastSingleReadResult> {
  if (typeof forecastId !== 'string' || !VALID_DOC_ID_PATTERN.test(forecastId)) {
    return {
      status: 'validation_error',
      data: null,
      message: 'Invalid forecastId format.',
    };
  }

  const authCheck = await verifyEvaluationAdminAuthorization();
  if (!authCheck.authorized) {
    return {
      status:
        authCheck.reason === 'ownership_mismatch'
          ? 'permission_denied'
          : authCheck.reason,
      data: null,
      message: authCheck.message,
    };
  }

  const services = getFirebaseServices();
  if (!services) {
    return {
      status: 'unconfigured',
      data: null,
      message: 'Firebase services are unavailable.',
    };
  }

  try {
    const snap = await getDocFromServer(
      doc(services.db, PRE_RELEASE_FORECASTS_COLLECTION, forecastId),
    );
    if (!snap.exists()) {
      return {
        status: 'not_found',
        data: null,
        message: `Forecast "${forecastId}" was not found on the server.`,
      };
    }

    const record = normalizeForecastDoc(
      snap.data() as PreReleaseForecastDoc,
      forecastId,
    );
    if (record.lockState !== 'locked') {
      return {
        status: 'not_locked',
        data: null,
        message: `Forecast "${forecastId}" is still a draft and cannot be evaluated by Admin.`,
      };
    }

    return { status: 'ready', data: record };
  } catch (error) {
    const classified = classifyFirestoreEvalError(error, forecastId);
    return {
      status:
        classified.reason === 'permission_denied'
          ? 'permission_denied'
          : classified.reason === 'firestore_unavailable'
            ? 'firestore_unavailable'
            : classified.reason === 'unauthenticated'
              ? 'unauthenticated'
              : 'firestore_error',
      data: null,
      message: classified.message,
    };
  }
}

async function evaluateAndPersistInternal(params: {
  mode: 'personal' | 'admin_verified';
  authorizedByUid: string;
  forecastId: string;
  releaseId: string;
  horizon: UsdReactionHorizon;
  snapshotSource?: EvaluationSnapshotSource;
  snapshotId?: string | null;
  evaluationAsOfUtcMs?: number;
  economicMode?: EconomicScoringMode;
  economicPointTolerance?: number;
  usdNeutralDeadbandPct?: number;
  usdQuoteConvention?: UsdPairQuoteConvention;
}): Promise<EvaluationMutationResult> {
  if (
    typeof params.forecastId !== 'string' ||
    !VALID_DOC_ID_PATTERN.test(params.forecastId)
  ) {
    return evalFailure(
      'validation_error',
      `Invalid forecastId "${String(params.forecastId)}".`,
      null,
    );
  }
  if (
    typeof params.releaseId !== 'string' ||
    !VALID_DOC_ID_PATTERN.test(params.releaseId)
  ) {
    return evalFailure(
      'validation_error',
      `Invalid releaseId "${String(params.releaseId)}".`,
      null,
    );
  }
  if (
    params.snapshotId !== undefined &&
    params.snapshotId !== null &&
    (typeof params.snapshotId !== 'string' ||
      !VALID_DOC_ID_PATTERN.test(params.snapshotId))
  ) {
    return evalFailure(
      'validation_error',
      `Invalid snapshotId "${String(params.snapshotId)}".`,
      null,
    );
  }

  if (params.mode === 'admin_verified' && params.snapshotSource === 'personal') {
    return evalFailure(
      'personal_snapshot_forbidden',
      'Admin-verified outcomes (/verified_outcomes) cannot use personal_market_snapshots; only shared_market_snapshots are allowed.',
      null,
    );
  }

  const currentNowMs = Date.now();
  if (params.mode === 'personal' && params.evaluationAsOfUtcMs !== undefined) {
    if (
      typeof params.evaluationAsOfUtcMs !== 'number' ||
      !Number.isFinite(params.evaluationAsOfUtcMs)
    ) {
      return evalFailure(
        'validation_error',
        'evaluationAsOfUtcMs must be a finite UTC millisecond timestamp.',
        null,
      );
    }
    if (params.evaluationAsOfUtcMs > currentNowMs) {
      return evalFailure(
        'validation_error',
        'Personal evaluation cannot accept a future evaluationAsOfUtcMs beyond current time; horizon elapsed checks require real elapsed time.',
        null,
      );
    }
  }

  const services = getFirebaseServices();
  if (!services) {
    return evalFailure(
      'unconfigured',
      'Firebase services are unavailable.',
      null,
    );
  }

  let forecastInput: EvaluationForecastInput;
  let releaseInput: EvaluationReleaseInput;
  let snapshotInput: EvaluationSnapshotInput | null = null;

  try {
    // 1) Read authoritative server forecast
    let rawForecastData: Record<string, unknown>;
    if (params.mode === 'personal') {
      const ownerForecastsSnap = await getDocsFromServer(
        query(
          collection(services.db, PRE_RELEASE_FORECASTS_COLLECTION),
          where('ownerUid', '==', params.authorizedByUid),
        ),
      );
      const matchedForecastDoc = ownerForecastsSnap.docs.find(
        (d) => d.id === params.forecastId,
      );
      if (!matchedForecastDoc) {
        return evalFailure(
          'not_found',
          `Forecast "${params.forecastId}" was not found on the server.`,
          null,
        );
      }
      rawForecastData = matchedForecastDoc.data() as Record<string, unknown>;
    } else {
      const forecastSnap = await getDocFromServer(
        doc(services.db, PRE_RELEASE_FORECASTS_COLLECTION, params.forecastId),
      );
      if (!forecastSnap.exists()) {
        return evalFailure(
          'not_found',
          `Forecast "${params.forecastId}" was not found on the server.`,
          null,
        );
      }
      rawForecastData = forecastSnap.data() as Record<string, unknown>;
    }

    const parsedForecast = toEvaluationForecastInput(
      rawForecastData,
      params.forecastId,
    );
    if (!parsedForecast) {
      return evalFailure(
        'validation_error',
        `Forecast "${params.forecastId}" failed server schema validation.`,
        null,
      );
    }
    if (
      params.mode === 'personal' &&
      parsedForecast.ownerUid !== params.authorizedByUid
    ) {
      return evalFailure(
        'ownership_mismatch',
        `Forecast "${params.forecastId}" belongs to another researcher.`,
        null,
      );
    }
    if (parsedForecast.lockState !== 'locked') {
      return evalFailure(
        'forecast_not_locked',
        `Forecast "${params.forecastId}" is a draft; only locked pre-release forecasts may be evaluated.`,
        null,
      );
    }
    forecastInput = parsedForecast;

    // 2) Read authoritative server economic release & require published/revised status
    const releaseSnap = await getDocFromServer(
      doc(services.db, ECONOMIC_RELEASES_COLLECTION, params.releaseId),
    );
    if (!releaseSnap.exists()) {
      return evalFailure(
        'release_not_found',
        `Economic release "${params.releaseId}" was not found on the server.`,
        null,
      );
    }
    const parsedRelease = toEvaluationReleaseInput(
      releaseSnap.data() as Record<string, unknown>,
      params.releaseId,
    );
    if (!parsedRelease) {
      return evalFailure(
        'validation_error',
        `Economic release "${params.releaseId}" failed server schema validation.`,
        null,
      );
    }
    if (
      (parsedRelease.releaseStatus !== 'released' &&
        parsedRelease.releaseStatus !== 'revised') ||
      parsedRelease.actualValue === null
    ) {
      return evalFailure(
        'release_not_published',
        `Economic release "${params.releaseId}" has status "${parsedRelease.releaseStatus}" and cannot be evaluated until an official value is published or revised.`,
        null,
      );
    }
    releaseInput = parsedRelease;

    // 3) Read optional market snapshot strictly enforcing collection rules
    const requestedSnapshotId = params.snapshotId ?? null;
    if (requestedSnapshotId !== null) {
      const targetSnapshotSource: EvaluationSnapshotSource =
        params.mode === 'admin_verified'
          ? 'shared'
          : (params.snapshotSource ?? 'shared');

      const snapCollection =
        targetSnapshotSource === 'shared'
          ? SHARED_MARKET_SNAPSHOTS_COLLECTION
          : PERSONAL_MARKET_SNAPSHOTS_COLLECTION;

      let rawSnapshotData: Record<string, unknown>;
      if (targetSnapshotSource === 'personal') {
        const ownerSnapshotsSnap = await getDocsFromServer(
          query(
            collection(services.db, PERSONAL_MARKET_SNAPSHOTS_COLLECTION),
            where('ownerUid', '==', params.authorizedByUid),
          ),
        );
        const matchedSnapshotDoc = ownerSnapshotsSnap.docs.find(
          (d) => d.id === requestedSnapshotId,
        );
        if (!matchedSnapshotDoc) {
          return evalFailure(
            'snapshot_not_found',
            `Market snapshot "${requestedSnapshotId}" was not found in /${snapCollection}.`,
            null,
          );
        }
        rawSnapshotData = matchedSnapshotDoc.data() as Record<string, unknown>;
      } else {
        const snapshotSnap = await getDocFromServer(
          doc(services.db, snapCollection, requestedSnapshotId),
        );
        if (!snapshotSnap.exists()) {
          return evalFailure(
            'snapshot_not_found',
            `Market snapshot "${requestedSnapshotId}" was not found in /${snapCollection}.`,
            null,
          );
        }
        rawSnapshotData = snapshotSnap.data() as Record<string, unknown>;
      }

      const parsedSnapshot = toEvaluationSnapshotInput(
        rawSnapshotData,
        requestedSnapshotId,
      );
      if (!parsedSnapshot) {
        return evalFailure(
          'validation_error',
          `Market snapshot "${requestedSnapshotId}" failed server schema validation.`,
          null,
        );
      }

      if (
        params.mode === 'admin_verified' &&
        (parsedSnapshot.verificationStatus !== 'admin_verified' ||
          parsedSnapshot.ownerUid !== null)
      ) {
        return evalFailure(
          'personal_snapshot_forbidden',
          'Admin-verified outcomes require an admin_verified shared snapshot with ownerUid === null.',
          null,
        );
      }

      if (
        targetSnapshotSource === 'personal' &&
        parsedSnapshot.ownerUid !== params.authorizedByUid
      ) {
        return evalFailure(
          'ownership_mismatch',
          `Personal market snapshot "${requestedSnapshotId}" belongs to another researcher.`,
          null,
        );
      }

      snapshotInput = parsedSnapshot;
    }
  } catch (error) {
    return classifyFirestoreEvalError(error, null);
  }

  const evalClockNowMs = Date.now();
  const effectiveAsOfUtcMs =
    params.mode === 'personal'
      ? Math.min(params.evaluationAsOfUtcMs ?? evalClockNowMs, evalClockNowMs)
      : (params.evaluationAsOfUtcMs ?? evalClockNowMs);
  const resolvedSourceParam: EvaluationSnapshotSource | undefined =
    params.mode === 'admin_verified'
      ? 'shared'
      : (params.snapshotSource ?? (snapshotInput ? undefined : 'shared'));

  const built = buildEvaluationRecordCreatePayload({
    mode: params.mode,
    evaluatorUid: params.authorizedByUid,
    horizon: params.horizon,
    forecast: forecastInput,
    release: releaseInput,
    snapshot: snapshotInput,
    snapshotSource: resolvedSourceParam,
    evaluationAsOfUtcMs: effectiveAsOfUtcMs,
    economicMode: params.economicMode,
    economicPointTolerance: params.economicPointTolerance,
    usdNeutralDeadbandPct: params.usdNeutralDeadbandPct,
    usdQuoteConvention: params.usdQuoteConvention,
  });

  if (!built.ok) {
    return evalFailure(
      mapBuilderErrorToReason(built.error.code),
      built.error.message,
      null,
      { errorCode: built.error.code },
    );
  }

  const {
    collection: targetCollection,
    evaluationId,
    docPath,
    revisionNumber,
    overallStatus,
    economicScoringDowngradedToInconclusive,
    economicDowngradeReason,
    payload,
  } = built.data;

  const evalRef = doc(services.db, targetCollection, evaluationId);

  // Enforce create-only duplicate guard via authoritative server read
  try {
    if (params.mode === 'personal') {
      const existingPersonalEvalsSnap = await getDocsFromServer(
        query(
          collection(services.db, PERSONAL_EVALUATIONS_COLLECTION),
          where('ownerUid', '==', params.authorizedByUid),
        ),
      );
      if (existingPersonalEvalsSnap.docs.some((d) => d.id === evaluationId)) {
        return evalFailure(
          'duplicate_evaluation',
          `Evaluation "${evaluationId}" already exists in /${targetCollection}; evaluation records are create-only and cannot be overwritten.`,
          evaluationId,
        );
      }
    } else {
      const existingSnap = await getDocFromServer(evalRef);
      if (existingSnap.exists()) {
        return evalFailure(
          'duplicate_evaluation',
          `Evaluation "${evaluationId}" already exists in /${targetCollection}; evaluation records are create-only and cannot be overwritten.`,
          evaluationId,
        );
      }
    }
  } catch (error) {
    return classifyFirestoreEvalError(error, evaluationId);
  }

  const firestoreDoc: FirestoreEvaluationWriteDoc = {
    id: payload.id,
    ownerUid: payload.ownerUid,
    forecastId: payload.forecastId,
    releaseId: payload.releaseId,
    snapshotSource: payload.snapshotSource,
    snapshotId: payload.snapshotId,
    indicatorId: payload.indicatorId,
    evaluationHorizon: payload.evaluationHorizon,
    economicOutcome: payload.economicOutcome,
    usdReactionOutcome: payload.usdReactionOutcome,
    economicErrorAmount: payload.economicErrorAmount,
    usdHorizonChangePct: payload.usdHorizonChangePct,
    verificationTier: payload.verificationTier,
    evaluationSource: payload.evaluationSource,
    evaluatedAt: serverTimestamp(),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  try {
    await setDoc(evalRef, firestoreDoc);
  } catch (error) {
    return classifyFirestoreEvalError(error, evaluationId);
  }

  try {
    const readbackSnap = await getDocFromServer(evalRef);
    if (!readbackSnap.exists()) {
      return evalFailure(
        'verification_failed',
        `Server readback could not confirm created evaluation "${evaluationId}".`,
        evaluationId,
        { committed: 'unverified' },
      );
    }

    const readbackDoc = normalizeEvaluationReadDoc(
      readbackSnap.data() as EvaluationRecordDoc,
    );

    if (!doesEvaluationReadbackMatch(readbackDoc, payload)) {
      return evalFailure(
        'verification_failed',
        `Server readback detected mismatched fields on evaluation "${evaluationId}".`,
        evaluationId,
        { committed: 'unverified' },
      );
    }

    return {
      ok: true,
      committed: true,
      verifiedByServerRead: true,
      collection: targetCollection,
      evaluationId,
      docPath,
      authorizedByUid: params.authorizedByUid,
      revisionNumber,
      overallStatus,
      economicScoringDowngradedToInconclusive,
      economicDowngradeReason,
      document: readbackDoc,
    };
  } catch (error) {
    return classifyFirestoreEvalError(error, evaluationId, 'unverified');
  }
}

/**
 * Evaluates a user's own locked forecast against a published/revised release and
 * optional shared or owned personal snapshot, persisting create-only into `/personal_evaluations`.
 */
export async function evaluateAndPersistPersonalForecast(
  input: EvaluatePersonalForecastInput,
): Promise<EvaluationMutationResult> {
  if (input.confirmWrite !== true) {
    return evalFailure(
      'confirmation_required',
      'Explicit confirmWrite === true is required before persisting a personal evaluation.',
      null,
    );
  }

  const authCheck = await verifyEvaluationUserAuthorization(
    input.expectedOwnerUid,
  );
  if (!authCheck.authorized) {
    return evalFailure(authCheck.reason, authCheck.message, null);
  }

  return evaluateAndPersistInternal({
    mode: 'personal',
    authorizedByUid: authCheck.uid,
    forecastId: input.forecastId,
    releaseId: input.releaseId,
    horizon: input.horizon,
    snapshotSource: input.snapshotSource,
    snapshotId: input.snapshotId,
    evaluationAsOfUtcMs: input.evaluationAsOfUtcMs,
    economicMode: input.economicMode,
    economicPointTolerance: input.economicPointTolerance,
    usdNeutralDeadbandPct: input.usdNeutralDeadbandPct,
    usdQuoteConvention: input.usdQuoteConvention,
  });
}

/**
 * Admin-only evaluation of a locked pre-release forecast against a published/revised release
 * and optional `shared_market_snapshots` document, persisting create-only into `/verified_outcomes`.
 */
export async function evaluateAndPersistVerifiedOutcome(
  input: EvaluateVerifiedOutcomeInput,
): Promise<EvaluationMutationResult> {
  if (input.confirmWrite !== true) {
    return evalFailure(
      'confirmation_required',
      'Explicit confirmWrite === true is required before persisting a verified outcome.',
      null,
    );
  }

  if (input.snapshotSource === 'personal') {
    return evalFailure(
      'personal_snapshot_forbidden',
      'Admin-verified outcomes (/verified_outcomes) cannot use personal_market_snapshots; only shared_market_snapshots are allowed.',
      null,
    );
  }

  const authCheck = await verifyEvaluationAdminAuthorization();
  if (!authCheck.authorized) {
    return evalFailure(authCheck.reason, authCheck.message, null);
  }

  return evaluateAndPersistInternal({
    mode: 'admin_verified',
    authorizedByUid: authCheck.uid,
    forecastId: input.forecastId,
    releaseId: input.releaseId,
    horizon: input.horizon,
    snapshotSource: 'shared',
    snapshotId: input.snapshotId,
    evaluationAsOfUtcMs: input.evaluationAsOfUtcMs,
    economicMode: input.economicMode,
    economicPointTolerance: input.economicPointTolerance,
    usdNeutralDeadbandPct: input.usdNeutralDeadbandPct,
    usdQuoteConvention: input.usdQuoteConvention,
  });
}

function validateEvaluationFilters(
  options?: FetchEvaluationsOptions,
): string | null {
  if (
    options?.indicatorId !== undefined &&
    !VALID_DOC_ID_PATTERN.test(options.indicatorId)
  ) {
    return 'Invalid indicatorId filter for evaluations query.';
  }
  if (
    options?.releaseId !== undefined &&
    !VALID_DOC_ID_PATTERN.test(options.releaseId)
  ) {
    return 'Invalid releaseId filter for evaluations query.';
  }
  if (
    options?.forecastId !== undefined &&
    !VALID_DOC_ID_PATTERN.test(options.forecastId)
  ) {
    return 'Invalid forecastId filter for evaluations query.';
  }
  if (
    options?.horizon !== undefined &&
    options.horizon !== '15m' &&
    options.horizon !== '30m' &&
    options.horizon !== '1h' &&
    options.horizon !== '4h'
  ) {
    return 'Invalid horizon filter for evaluations query.';
  }
  return null;
}

function mapReadErrorStatus(
  reason: EvaluationServiceFailureReason,
):
  | 'permission_denied'
  | 'firestore_unavailable'
  | 'unauthenticated'
  | 'firestore_error' {
  if (reason === 'permission_denied') return 'permission_denied';
  if (reason === 'firestore_unavailable') return 'firestore_unavailable';
  if (reason === 'unauthenticated') return 'unauthenticated';
  return 'firestore_error';
}

/**
 * Fetches `/personal_evaluations` owned by the authenticated verified user from server.
 */
export async function fetchPersonalEvaluations(
  options?: FetchEvaluationsOptions,
): Promise<EvaluationListReadResult> {
  const filterErr = validateEvaluationFilters(options);
  if (filterErr) {
    return { status: 'validation_error', data: null, message: filterErr };
  }

  const authCheck = await verifyEvaluationUserAuthorization();
  if (!authCheck.authorized) {
    return {
      status:
        authCheck.reason === 'ownership_mismatch'
          ? 'permission_denied'
          : authCheck.reason,
      data: null,
      message: authCheck.message,
    };
  }

  const services = getFirebaseServices();
  if (!services) {
    return {
      status: 'unconfigured',
      data: null,
      message: 'Firebase services are unavailable.',
    };
  }

  try {
    const snap = await getDocsFromServer(
      query(
        collection(services.db, PERSONAL_EVALUATIONS_COLLECTION),
        where('ownerUid', '==', authCheck.uid),
      ),
    );
    const excludedMalformedIds: string[] = [];
    const records = snap.docs
      .filter((d) => {
        const raw = d.data() as Record<string, unknown>;
        if (typeof raw.id !== 'string' || raw.id !== d.id) {
          excludedMalformedIds.push(d.id);
          return false;
        }
        return true;
      })
      .map((d) =>
        normalizeEvaluationReadDoc(d.data() as EvaluationRecordDoc),
      )
      .filter(
        (item) =>
          item.ownerUid === authCheck.uid &&
          item.verificationTier === 'personal_unverified',
      )
      .filter((item) => {
        if (options?.indicatorId && item.indicatorId !== options.indicatorId) {
          return false;
        }
        if (options?.releaseId && item.releaseId !== options.releaseId) {
          return false;
        }
        if (options?.forecastId && item.forecastId !== options.forecastId) {
          return false;
        }
        if (options?.horizon && item.evaluationHorizon !== options.horizon) {
          return false;
        }
        return true;
      })
      .sort((a, b) => a.id.localeCompare(b.id));

    const fetchedAtIso = new Date().toISOString();
    const exclusionMeta = {
      excludedMalformedCount: excludedMalformedIds.length,
      excludedMalformedIds,
    };
    if (records.length === 0) {
      return { status: 'empty', data: [], fetchedAtIso, ...exclusionMeta };
    }
    return { status: 'ready', data: records, fetchedAtIso, ...exclusionMeta };
  } catch (error) {
    const classified = classifyFirestoreEvalError(error, null);
    return {
      status: mapReadErrorStatus(classified.reason),
      data: null,
      message: classified.message,
    };
  }
}

/**
 * Fetches `/verified_outcomes` directly from server (readable by verified users per rules).
 */
export async function fetchVerifiedOutcomes(
  options?: FetchEvaluationsOptions,
): Promise<EvaluationListReadResult> {
  const filterErr = validateEvaluationFilters(options);
  if (filterErr) {
    return { status: 'validation_error', data: null, message: filterErr };
  }

  const authCheck = await verifyEvaluationUserAuthorization();
  if (!authCheck.authorized) {
    return {
      status:
        authCheck.reason === 'ownership_mismatch'
          ? 'permission_denied'
          : authCheck.reason,
      data: null,
      message: authCheck.message,
    };
  }

  const services = getFirebaseServices();
  if (!services) {
    return {
      status: 'unconfigured',
      data: null,
      message: 'Firebase services are unavailable.',
    };
  }

  try {
    const snap = await getDocsFromServer(
      collection(services.db, VERIFIED_OUTCOMES_COLLECTION),
    );
    const excludedMalformedIds: string[] = [];
    const records = snap.docs
      .filter((d) => {
        const raw = d.data() as Record<string, unknown>;
        if (typeof raw.id !== 'string' || raw.id !== d.id) {
          excludedMalformedIds.push(d.id);
          return false;
        }
        return true;
      })
      .map((d) =>
        normalizeEvaluationReadDoc(d.data() as EvaluationRecordDoc),
      )
      .filter((item) => item.verificationTier === 'admin_verified')
      .filter((item) => {
        if (options?.indicatorId && item.indicatorId !== options.indicatorId) {
          return false;
        }
        if (options?.releaseId && item.releaseId !== options.releaseId) {
          return false;
        }
        if (options?.forecastId && item.forecastId !== options.forecastId) {
          return false;
        }
        if (options?.horizon && item.evaluationHorizon !== options.horizon) {
          return false;
        }
        return true;
      })
      .sort((a, b) => a.id.localeCompare(b.id));

    const fetchedAtIso = new Date().toISOString();
    const exclusionMeta = {
      excludedMalformedCount: excludedMalformedIds.length,
      excludedMalformedIds,
    };
    if (records.length === 0) {
      return { status: 'empty', data: [], fetchedAtIso, ...exclusionMeta };
    }
    return { status: 'ready', data: records, fetchedAtIso, ...exclusionMeta };
  } catch (error) {
    const classified = classifyFirestoreEvalError(error, null);
    return {
      status: mapReadErrorStatus(classified.reason),
      data: null,
      message: classified.message,
    };
  }
}

const FIRESTORE_WRITE_BATCH_LIMIT = 500;

type PlannedSummaryWriteOp =
  | {
      kind: 'create';
      summaryId: string;
      docPath: string;
      ref: ReturnType<typeof doc>;
      data: FirestoreAccuracySummaryCreateDoc;
      expectedPayload: AccuracySummaryBuildEntry['payload'];
    }
  | {
      kind: 'update';
      summaryId: string;
      docPath: string;
      ref: ReturnType<typeof doc>;
      patch: FirestoreAccuracySummaryUpdatePatch;
      expectedPayload: AccuracySummaryBuildEntry['payload'];
    }
  | {
      kind: 'zero_stale';
      summaryId: string;
      docPath: string;
      ref: ReturnType<typeof doc>;
      patch: FirestoreAccuracySummaryUpdatePatch;
      expectedPayload: AccuracySummaryBuildEntry['payload'];
    };

async function persistAccuracySummaryEntries(params: {
  collectionName:
    | typeof PERSONAL_ACCURACY_SUMMARIES_COLLECTION
    | typeof VERIFIED_ACCURACY_SUMMARIES_COLLECTION;
  authorizedByUid: string;
  sourceEvaluationCount: number;
  entries: readonly AccuracySummaryBuildEntry[];
  diagnostics?: AccuracySummaryDiagnosticsFields;
}): Promise<AccuracySummaryRecomputeResult> {
  const {
    collectionName,
    authorizedByUid,
    sourceEvaluationCount,
    entries,
    diagnostics,
  } = params;

  const services = getFirebaseServices();
  if (!services) {
    return {
      ok: false,
      committed: false,
      partialSuccess: false,
      reason: 'unconfigured',
      message: 'Firebase services are unavailable.',
      collection: collectionName,
      sourceEvaluationCount,
      committedCount: 0,
      failedCount: entries.length,
      succeededSummaries: [],
      failedSummaries: entries.map((e) => ({
        summaryId: e.summaryId,
        docPath: e.docPath,
        committed: false,
        reason: 'unconfigured',
        message: 'Firebase services are unavailable.',
      })),
      ...diagnostics,
    };
  }

  const isPersonalCollection =
    collectionName === PERSONAL_ACCURACY_SUMMARIES_COLLECTION;

  if (entries.length === 0 && !isPersonalCollection) {
    return {
      ok: true,
      committed: true,
      verifiedByServerRead: true,
      status: 'empty',
      collection: collectionName,
      authorizedByUid,
      sourceEvaluationCount,
      summaryCount: 0,
      summaries: [],
      ...diagnostics,
    };
  }

  let existingPersonalSummaryMap: Map<string, Record<string, unknown>> | null =
    null;

  if (isPersonalCollection) {
    try {
      const existingSummariesSnap = await getDocsFromServer(
        query(
          collection(services.db, PERSONAL_ACCURACY_SUMMARIES_COLLECTION),
          where('ownerUid', '==', authorizedByUid),
        ),
      );
      existingPersonalSummaryMap = new Map<string, Record<string, unknown>>();
      for (const summaryDoc of existingSummariesSnap.docs) {
        existingPersonalSummaryMap.set(
          summaryDoc.id,
          summaryDoc.data() as Record<string, unknown>,
        );
      }
    } catch (error) {
      const classified = classifyFirestoreEvalError(error, null);
      return {
        ok: false,
        committed: false,
        partialSuccess: false,
        reason: classified.reason,
        message: classified.message,
        collection: collectionName,
        sourceEvaluationCount,
        committedCount: 0,
        failedCount: 0,
        succeededSummaries: [],
        failedSummaries: [],
        ...diagnostics,
      };
    }
  }

  const producedSummaryIds = new Set(entries.map((entry) => entry.summaryId));
  const staleSummaryIds: string[] = [];
  const stalePersonalEntriesToZero: Array<{
    summaryId: string;
    raw: Record<string, unknown>;
  }> = [];

  if (existingPersonalSummaryMap !== null) {
    for (const [summaryId, raw] of existingPersonalSummaryMap.entries()) {
      if (producedSummaryIds.has(summaryId)) {
        continue;
      }
      staleSummaryIds.push(summaryId);
      const isAlreadyZeroed =
        raw.totalEvaluated === 0 &&
        raw.correctCount === 0 &&
        raw.incorrectCount === 0 &&
        raw.inconclusiveCount === 0 &&
        raw.accuracyRate === null;
      if (!isAlreadyZeroed) {
        stalePersonalEntriesToZero.push({ summaryId, raw });
      }
    }
    staleSummaryIds.sort((a, b) => a.localeCompare(b));
    stalePersonalEntriesToZero.sort((a, b) =>
      a.summaryId.localeCompare(b.summaryId),
    );
  }

  if (entries.length === 0 && stalePersonalEntriesToZero.length === 0) {
    return {
      ok: true,
      committed: true,
      verifiedByServerRead: true,
      status: 'empty',
      collection: collectionName,
      authorizedByUid,
      sourceEvaluationCount,
      summaryCount: 0,
      summaries: [],
      ...diagnostics,
      staleSummaryIds,
      zeroedStaleSummaryIds: [],
    };
  }

  // Phase 1: Prepare and validate all writes before committing any batch.
  // For registered USD indicators (22 + ALL_USD = 23 scopes × 5 buckets = 115 max docs),
  // all personal summary creates, updates, and stale-bucket zeroing fit in a single
  // atomic 500-op Firestore writeBatch. Larger admin groupByOwner recomputations
  // (or >99 indicators) are split across <=500-op batches (atomic per batch only).
  const plannedOps: PlannedSummaryWriteOp[] = [];
  const prepFailures: AccuracySummaryWriteItemFailure[] = [];

  for (const entry of entries) {
    const summaryRef = doc(services.db, collectionName, entry.summaryId);

    try {
      let existingSummaryRaw: Record<string, unknown> | null = null;
      if (existingPersonalSummaryMap !== null) {
        existingSummaryRaw =
          existingPersonalSummaryMap.get(entry.summaryId) ?? null;
      } else {
        const existingSnap = await getDocFromServer(summaryRef);
        if (existingSnap.exists()) {
          existingSummaryRaw = existingSnap.data() as Record<string, unknown>;
        }
      }

      if (existingSummaryRaw !== null) {
        const existingParsed = toExistingSummarySnapshot(
          existingSummaryRaw,
          entry.summaryId,
        );
        if (!existingParsed) {
          prepFailures.push({
            summaryId: entry.summaryId,
            docPath: entry.docPath,
            committed: false,
            reason: 'validation_error',
            message: `Existing summary "${entry.summaryId}" failed schema validation.`,
          });
          continue;
        }

        const updateBuilt = buildAccuracySummaryUpdatePayload(
          existingParsed,
          entry,
        );
        if (!updateBuilt.ok) {
          prepFailures.push({
            summaryId: entry.summaryId,
            docPath: entry.docPath,
            committed: false,
            reason: mapBuilderErrorToReason(updateBuilt.error.code),
            message: updateBuilt.error.message,
            errorCode: updateBuilt.error.code,
          });
          continue;
        }

        const firestorePatch: FirestoreAccuracySummaryUpdatePatch = {
          totalEvaluated: updateBuilt.data.patch.totalEvaluated,
          correctCount: updateBuilt.data.patch.correctCount,
          incorrectCount: updateBuilt.data.patch.incorrectCount,
          inconclusiveCount: updateBuilt.data.patch.inconclusiveCount,
          accuracyRate: updateBuilt.data.patch.accuracyRate,
          lastComputedUtc: serverTimestamp(),
          updatedAt: serverTimestamp(),
        };

        plannedOps.push({
          kind: 'update',
          summaryId: entry.summaryId,
          docPath: entry.docPath,
          ref: summaryRef,
          patch: firestorePatch,
          expectedPayload: entry.payload,
        });
      } else {
        const firestoreDoc: FirestoreAccuracySummaryCreateDoc = {
          id: entry.payload.id,
          ownerUid: entry.payload.ownerUid,
          indicatorScope: entry.payload.indicatorScope,
          metricScope: entry.payload.metricScope,
          verificationTier: entry.payload.verificationTier,
          totalEvaluated: entry.payload.totalEvaluated,
          correctCount: entry.payload.correctCount,
          incorrectCount: entry.payload.incorrectCount,
          inconclusiveCount: entry.payload.inconclusiveCount,
          accuracyRate: entry.payload.accuracyRate,
          lastComputedUtc: serverTimestamp(),
          updatedAt: serverTimestamp(),
        };

        plannedOps.push({
          kind: 'create',
          summaryId: entry.summaryId,
          docPath: entry.docPath,
          ref: summaryRef,
          data: firestoreDoc,
          expectedPayload: entry.payload,
        });
      }
    } catch (error) {
      const classified = classifyFirestoreEvalError(error, entry.summaryId);
      prepFailures.push({
        summaryId: entry.summaryId,
        docPath: entry.docPath,
        committed: classified.committed,
        reason: classified.reason,
        message: classified.message,
        errorCode: classified.errorCode,
      });
    }
  }

  for (const stale of stalePersonalEntriesToZero) {
    const staleDocPath = `${PERSONAL_ACCURACY_SUMMARIES_COLLECTION}/${stale.summaryId}`;
    const staleRef = doc(
      services.db,
      PERSONAL_ACCURACY_SUMMARIES_COLLECTION,
      stale.summaryId,
    );
    const existingParsed = toExistingSummarySnapshot(
      stale.raw,
      stale.summaryId,
    );
    if (
      !existingParsed ||
      existingParsed.verificationTier !== 'personal_unverified' ||
      existingParsed.ownerUid !== authorizedByUid
    ) {
      prepFailures.push({
        summaryId: stale.summaryId,
        docPath: staleDocPath,
        committed: false,
        reason: 'validation_error',
        message: `Stale personal summary "${stale.summaryId}" failed ownership or schema validation before zeroing.`,
      });
      continue;
    }

    const zeroPatch: FirestoreAccuracySummaryUpdatePatch = {
      totalEvaluated: 0,
      correctCount: 0,
      incorrectCount: 0,
      inconclusiveCount: 0,
      accuracyRate: null,
      lastComputedUtc: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };

    const expectedZeroed: AccuracySummaryBuildEntry['payload'] = {
      id: existingParsed.id,
      ownerUid: existingParsed.ownerUid,
      indicatorScope: existingParsed.indicatorScope,
      metricScope: existingParsed.metricScope,
      verificationTier: existingParsed.verificationTier,
      totalEvaluated: 0,
      correctCount: 0,
      incorrectCount: 0,
      inconclusiveCount: 0,
      accuracyRate: null,
      lastComputedUtc: { kind: 'server_time' },
      updatedAt: { kind: 'server_time' },
    };

    plannedOps.push({
      kind: 'zero_stale',
      summaryId: stale.summaryId,
      docPath: staleDocPath,
      ref: staleRef,
      patch: zeroPatch,
      expectedPayload: expectedZeroed,
    });
  }

  const finalDiagnostics: AccuracySummaryDiagnosticsFields = {
    ...diagnostics,
    ...(isPersonalCollection ? { staleSummaryIds, zeroedStaleSummaryIds: [] } : {}),
  };

  if (prepFailures.length > 0) {
    return {
      ok: false,
      committed: false,
      partialSuccess: false,
      reason: prepFailures[0].reason,
      message: prepFailures[0].message,
      collection: collectionName,
      sourceEvaluationCount,
      committedCount: 0,
      failedCount: prepFailures.length,
      succeededSummaries: [],
      failedSummaries: prepFailures,
      ...finalDiagnostics,
    };
  }

  // Phase 2: Commit writes in Firestore writeBatch chunks of <= 500 ops.
  const committedOps: PlannedSummaryWriteOp[] = [];
  const failedSummaries: AccuracySummaryWriteItemFailure[] = [];

  for (
    let offset = 0;
    offset < plannedOps.length;
    offset += FIRESTORE_WRITE_BATCH_LIMIT
  ) {
    const chunk = plannedOps.slice(offset, offset + FIRESTORE_WRITE_BATCH_LIMIT);
    const batch = writeBatch(services.db);

    for (const op of chunk) {
      if (op.kind === 'create') {
        batch.set(op.ref, op.data);
      } else {
        batch.update(
          op.ref,
          op.patch as unknown as Record<string, FieldValue | number | null>,
        );
      }
    }

    try {
      await batch.commit();
      committedOps.push(...chunk);
    } catch (error) {
      const classified = classifyFirestoreEvalError(
        error,
        chunk[0]?.summaryId ?? null,
      );
      const remainingOps = plannedOps.slice(offset);
      for (const op of remainingOps) {
        failedSummaries.push({
          summaryId: op.summaryId,
          docPath: op.docPath,
          committed: false,
          reason: classified.reason,
          message: classified.message,
          errorCode: classified.errorCode,
        });
      }
      break;
    }
  }

  // Phase 3: Server readback verification for every committed operation.
  const succeededSummaries: AccuracySummaryWriteItemResult[] = [];
  const zeroedStaleSummaryIds: string[] = [];

  for (const op of committedOps) {
    try {
      const readbackSnap = await getDocFromServer(op.ref);
      if (!readbackSnap.exists()) {
        failedSummaries.push({
          summaryId: op.summaryId,
          docPath: op.docPath,
          committed: 'unverified',
          reason: 'verification_failed',
          message:
            op.kind === 'zero_stale'
              ? `Server readback could not confirm zeroed stale summary "${op.summaryId}".`
              : `Server readback could not find accuracy summary "${op.summaryId}" after write.`,
        });
        continue;
      }

      const readbackDoc = normalizeSummaryReadDoc(
        readbackSnap.data() as AccuracySummaryDoc,
      );

      if (!doesSummaryReadbackMatch(readbackDoc, op.expectedPayload)) {
        failedSummaries.push({
          summaryId: op.summaryId,
          docPath: op.docPath,
          committed: 'unverified',
          reason: 'verification_failed',
          message:
            op.kind === 'zero_stale'
              ? `Server readback detected mismatched fields after zeroing stale summary "${op.summaryId}".`
              : `Server readback detected mismatched accuracy metrics on summary "${op.summaryId}".`,
        });
        continue;
      }

      if (op.kind === 'zero_stale') {
        zeroedStaleSummaryIds.push(op.summaryId);
      } else {
        succeededSummaries.push({
          summaryId: op.summaryId,
          docPath: op.docPath,
          operation: op.kind === 'create' ? 'created' : 'updated',
          document: readbackDoc,
        });
      }
    } catch (error) {
      const classified = classifyFirestoreEvalError(
        error,
        op.summaryId,
        'unverified',
      );
      failedSummaries.push({
        summaryId: op.summaryId,
        docPath: op.docPath,
        committed: 'unverified',
        reason: classified.reason,
        message: classified.message,
        errorCode: classified.errorCode,
      });
    }
  }

  const completedDiagnostics: AccuracySummaryDiagnosticsFields = {
    ...diagnostics,
    ...(isPersonalCollection ? { staleSummaryIds, zeroedStaleSummaryIds } : {}),
  };

  if (failedSummaries.length > 0) {
    const partialSuccess =
      succeededSummaries.length > 0 || zeroedStaleSummaryIds.length > 0;
    const primaryReason: EvaluationServiceFailureReason = partialSuccess
      ? 'partial_failure'
      : failedSummaries[0].reason;

    return {
      ok: false,
      committed: failedSummaries.some((f) => f.committed === 'unverified')
        ? 'unverified'
        : false,
      partialSuccess,
      reason: primaryReason,
      message: partialSuccess
        ? `Recomputed ${succeededSummaries.length} summary(s), zeroed ${zeroedStaleSummaryIds.length} stale bucket(s), but ${failedSummaries.length} summary(s) failed verification or persistence.`
        : failedSummaries[0].message,
      collection: collectionName,
      sourceEvaluationCount,
      committedCount: succeededSummaries.length,
      failedCount: failedSummaries.length,
      succeededSummaries,
      failedSummaries,
      ...completedDiagnostics,
    };
  }

  return {
    ok: true,
    committed: true,
    verifiedByServerRead: true,
    status: entries.length === 0 ? 'empty' : 'ready',
    collection: collectionName,
    authorizedByUid,
    sourceEvaluationCount,
    summaryCount: succeededSummaries.length,
    summaries: succeededSummaries,
    ...completedDiagnostics,
  };
}

function toEvaluableRecordInput(
  docData: EvaluationRecordDoc,
): EvaluableRecordInput {
  return {
    id: docData.id,
    ownerUid: docData.ownerUid,
    forecastId: docData.forecastId,
    releaseId: docData.releaseId,
    indicatorId: docData.indicatorId,
    evaluationHorizon: docData.evaluationHorizon,
    economicOutcome: docData.economicOutcome,
    usdReactionOutcome: docData.usdReactionOutcome,
    verificationTier: docData.verificationTier,
  };
}

/**
 * Idempotently recomputes `/personal_accuracy_summaries` from the signed-in owner's
 * `/personal_evaluations` server records. Strictly separates `personal_unverified`
 * from `admin_verified` and never reports success on partial failures.
 */
export async function recomputePersonalAccuracySummaries(
  input: RecomputeAccuracySummariesInput,
): Promise<AccuracySummaryRecomputeResult> {
  if (input.confirmWrite !== true) {
    return {
      ok: false,
      committed: false,
      partialSuccess: false,
      reason: 'confirmation_required',
      message:
        'Explicit confirmWrite === true is required before recomputing personal accuracy summaries.',
      collection: PERSONAL_ACCURACY_SUMMARIES_COLLECTION,
      sourceEvaluationCount: 0,
      committedCount: 0,
      failedCount: 0,
      succeededSummaries: [],
      failedSummaries: [],
    };
  }

  const authCheck = await verifyEvaluationUserAuthorization(
    input.expectedOwnerUid,
  );
  if (!authCheck.authorized) {
    return {
      ok: false,
      committed: false,
      partialSuccess: false,
      reason: authCheck.reason,
      message: authCheck.message,
      collection: PERSONAL_ACCURACY_SUMMARIES_COLLECTION,
      sourceEvaluationCount: 0,
      committedCount: 0,
      failedCount: 0,
      succeededSummaries: [],
      failedSummaries: [],
    };
  }

  const ownerUid = authCheck.uid;
  const services = getFirebaseServices();
  if (!services) {
    return {
      ok: false,
      committed: false,
      partialSuccess: false,
      reason: 'unconfigured',
      message: 'Firebase services are unavailable.',
      collection: PERSONAL_ACCURACY_SUMMARIES_COLLECTION,
      sourceEvaluationCount: 0,
      committedCount: 0,
      failedCount: 0,
      succeededSummaries: [],
      failedSummaries: [],
    };
  }

  const revisionPolicy: RevisionAggregationPolicy =
    input.revisionPolicy ?? 'latest_revision';

  let rawEntries: Array<{
    docId: string;
    doc: EvaluationRecordDoc;
    hasMatchingDocId: boolean;
  }>;
  try {
    const snap = await getDocsFromServer(
      query(
        collection(services.db, PERSONAL_EVALUATIONS_COLLECTION),
        where('ownerUid', '==', ownerUid),
      ),
    );
    rawEntries = snap.docs.map((d) => {
      const rawData = d.data() as Record<string, unknown>;
      const hasMatchingDocId =
        typeof rawData.id === 'string' && rawData.id === d.id;
      return {
        docId: d.id,
        doc: normalizeEvaluationReadDoc(rawData as unknown as EvaluationRecordDoc),
        hasMatchingDocId,
      };
    });
  } catch (error) {
    const classified = classifyFirestoreEvalError(error, null);
    return {
      ok: false,
      committed: false,
      partialSuccess: false,
      reason: classified.reason,
      message: classified.message,
      collection: PERSONAL_ACCURACY_SUMMARIES_COLLECTION,
      sourceEvaluationCount: 0,
      committedCount: 0,
      failedCount: 0,
      succeededSummaries: [],
      failedSummaries: [],
      revisionPolicy,
    };
  }

  const rawDocs = rawEntries.map((entry) => entry.doc);

  // Strict tier & ownership isolation guard
  for (const record of rawDocs) {
    if (record.verificationTier !== 'personal_unverified') {
      return {
        ok: false,
        committed: false,
        partialSuccess: false,
        reason: 'tier_isolation_violation',
        message: `Refusing to aggregate non-personal record "${record.id}" (${record.verificationTier}) into personal_accuracy_summaries.`,
        collection: PERSONAL_ACCURACY_SUMMARIES_COLLECTION,
        sourceEvaluationCount: rawDocs.length,
        committedCount: 0,
        failedCount: 0,
        succeededSummaries: [],
        failedSummaries: [],
        revisionPolicy,
      };
    }
    if (record.ownerUid !== ownerUid) {
      return {
        ok: false,
        committed: false,
        partialSuccess: false,
        reason: 'ownership_mismatch',
        message: `Refusing to aggregate cross-user record "${record.id}" into personal_accuracy_summaries.`,
        collection: PERSONAL_ACCURACY_SUMMARIES_COLLECTION,
        sourceEvaluationCount: rawDocs.length,
        committedCount: 0,
        failedCount: 0,
        succeededSummaries: [],
        failedSummaries: [],
        revisionPolicy,
      };
    }
  }

  const docIdMismatchIds = rawEntries
    .filter((entry) => !entry.hasMatchingDocId)
    .map((entry) => entry.docId);
  const consistentDocs = rawEntries
    .filter((entry) => entry.hasMatchingDocId)
    .map((entry) => entry.doc);
  const evaluableInputs = consistentDocs.map(toEvaluableRecordInput);

  const aggregationResult = aggregateAccuracySummariesWithDiagnostics(
    evaluableInputs,
    {
      revisionPolicy,
      includeAllUsdRollup: input.includeAllUsdRollup ?? true,
      groupByOwner: false,
    },
  );
  const skippedMalformedIds = [
    ...docIdMismatchIds,
    ...aggregationResult.diagnostics.economic.skippedMalformedIds,
  ];
  const skippedMalformedCount = skippedMalformedIds.length;
  const skippedByRevisionPolicyCount =
    aggregationResult.diagnostics.economic.skippedByRevisionPolicyCount;
  const diagnostics: AccuracySummaryDiagnosticsFields = {
    revisionPolicy,
    validEvaluationCount: Math.max(
      0,
      consistentDocs.length -
        aggregationResult.diagnostics.economic.skippedMalformedCount,
    ),
    economicAggregatedCount: aggregationResult.diagnostics.economic.selectedCount,
    usdAggregatedCount: aggregationResult.diagnostics.usdReaction.selectedCount,
    excludedEvaluationCount:
      skippedMalformedCount + skippedByRevisionPolicyCount,
    skippedMalformedCount,
    skippedMalformedIds,
    skippedByRevisionPolicyCount,
  };

  const batchBuilt = buildAccuracySummaryBatchPayloads(evaluableInputs, {
    revisionPolicy,
    includeAllUsdRollup: input.includeAllUsdRollup ?? true,
    groupByOwner: false,
  });

  if (!batchBuilt.ok) {
    return {
      ok: false,
      committed: false,
      partialSuccess: false,
      reason: mapBuilderErrorToReason(batchBuilt.error.code),
      message: batchBuilt.error.message,
      collection: PERSONAL_ACCURACY_SUMMARIES_COLLECTION,
      sourceEvaluationCount: rawDocs.length,
      committedCount: 0,
      failedCount: 0,
      succeededSummaries: [],
      failedSummaries: [],
      ...diagnostics,
    };
  }

  if (batchBuilt.data.verifiedSummaries.length > 0) {
    return {
      ok: false,
      committed: false,
      partialSuccess: false,
      reason: 'tier_isolation_violation',
      message:
        'Unexpected admin_verified summary buckets produced during personal accuracy recomputation.',
      collection: PERSONAL_ACCURACY_SUMMARIES_COLLECTION,
      sourceEvaluationCount: rawDocs.length,
      committedCount: 0,
      failedCount: 0,
      succeededSummaries: [],
      failedSummaries: [],
      ...diagnostics,
    };
  }

  return persistAccuracySummaryEntries({
    collectionName: PERSONAL_ACCURACY_SUMMARIES_COLLECTION,
    authorizedByUid: ownerUid,
    sourceEvaluationCount: rawDocs.length,
    entries: batchBuilt.data.personalSummaries,
    diagnostics,
  });
}

/**
 * Admin-only idempotent recomputation of `/verified_accuracy_summaries` from
 * `/verified_outcomes` server records. Never mixes `personal_unverified` records
 * and reports partial failures explicitly.
 */
export async function recomputeVerifiedAccuracySummaries(
  input: RecomputeAccuracySummariesInput,
): Promise<AccuracySummaryRecomputeResult> {
  if (input.confirmWrite !== true) {
    return {
      ok: false,
      committed: false,
      partialSuccess: false,
      reason: 'confirmation_required',
      message:
        'Explicit confirmWrite === true is required before recomputing verified accuracy summaries.',
      collection: VERIFIED_ACCURACY_SUMMARIES_COLLECTION,
      sourceEvaluationCount: 0,
      committedCount: 0,
      failedCount: 0,
      succeededSummaries: [],
      failedSummaries: [],
    };
  }

  const authCheck = await verifyEvaluationAdminAuthorization();
  if (!authCheck.authorized) {
    return {
      ok: false,
      committed: false,
      partialSuccess: false,
      reason: authCheck.reason,
      message: authCheck.message,
      collection: VERIFIED_ACCURACY_SUMMARIES_COLLECTION,
      sourceEvaluationCount: 0,
      committedCount: 0,
      failedCount: 0,
      succeededSummaries: [],
      failedSummaries: [],
    };
  }

  const adminUid = authCheck.uid;
  const services = getFirebaseServices();
  if (!services) {
    return {
      ok: false,
      committed: false,
      partialSuccess: false,
      reason: 'unconfigured',
      message: 'Firebase services are unavailable.',
      collection: VERIFIED_ACCURACY_SUMMARIES_COLLECTION,
      sourceEvaluationCount: 0,
      committedCount: 0,
      failedCount: 0,
      succeededSummaries: [],
      failedSummaries: [],
    };
  }

  let rawEntries: Array<{ doc: EvaluationRecordDoc; hasMatchingDocId: boolean }>;
  try {
    const snap = await getDocsFromServer(
      collection(services.db, VERIFIED_OUTCOMES_COLLECTION),
    );
    rawEntries = snap.docs.map((d) => {
      const rawData = d.data() as EvaluationRecordDoc;
      return {
        doc: normalizeEvaluationReadDoc(rawData),
        hasMatchingDocId:
          typeof rawData.id === 'string' && rawData.id === d.id,
      };
    });
  } catch (error) {
    const classified = classifyFirestoreEvalError(error, null);
    return {
      ok: false,
      committed: false,
      partialSuccess: false,
      reason: classified.reason,
      message: classified.message,
      collection: VERIFIED_ACCURACY_SUMMARIES_COLLECTION,
      sourceEvaluationCount: 0,
      committedCount: 0,
      failedCount: 0,
      succeededSummaries: [],
      failedSummaries: [],
    };
  }

  const rawDocs = rawEntries.map((entry) => entry.doc);

  // Strict tier isolation guard
  for (const record of rawDocs) {
    if (record.verificationTier !== 'admin_verified') {
      return {
        ok: false,
        committed: false,
        partialSuccess: false,
        reason: 'tier_isolation_violation',
        message: `Refusing to aggregate non-verified record "${record.id}" (${record.verificationTier}) into verified_accuracy_summaries.`,
        collection: VERIFIED_ACCURACY_SUMMARIES_COLLECTION,
        sourceEvaluationCount: rawDocs.length,
        committedCount: 0,
        failedCount: 0,
        succeededSummaries: [],
        failedSummaries: [],
      };
    }
  }

  const consistentDocs = rawEntries
    .filter((entry) => entry.hasMatchingDocId)
    .map((entry) => entry.doc);

  const batchBuilt = buildAccuracySummaryBatchPayloads(
    consistentDocs.map(toEvaluableRecordInput),
    {
      revisionPolicy: input.revisionPolicy ?? 'latest_revision',
      includeAllUsdRollup: input.includeAllUsdRollup ?? true,
      groupByOwner: input.groupByOwner ?? false,
    },
  );

  if (!batchBuilt.ok) {
    return {
      ok: false,
      committed: false,
      partialSuccess: false,
      reason: mapBuilderErrorToReason(batchBuilt.error.code),
      message: batchBuilt.error.message,
      collection: VERIFIED_ACCURACY_SUMMARIES_COLLECTION,
      sourceEvaluationCount: rawDocs.length,
      committedCount: 0,
      failedCount: 0,
      succeededSummaries: [],
      failedSummaries: [],
    };
  }

  if (batchBuilt.data.personalSummaries.length > 0) {
    return {
      ok: false,
      committed: false,
      partialSuccess: false,
      reason: 'tier_isolation_violation',
      message:
        'Unexpected personal_unverified summary buckets produced during verified accuracy recomputation.',
      collection: VERIFIED_ACCURACY_SUMMARIES_COLLECTION,
      sourceEvaluationCount: rawDocs.length,
      committedCount: 0,
      failedCount: 0,
      succeededSummaries: [],
      failedSummaries: [],
    };
  }

  return persistAccuracySummaryEntries({
    collectionName: VERIFIED_ACCURACY_SUMMARIES_COLLECTION,
    authorizedByUid: adminUid,
    sourceEvaluationCount: rawDocs.length,
    entries: batchBuilt.data.verifiedSummaries,
  });
}

function validateSummaryQueryFilters(
  options?: FetchAccuracySummariesOptions,
): string | null {
  if (
    options?.indicatorScope !== undefined &&
    !VALID_DOC_ID_PATTERN.test(options.indicatorScope)
  ) {
    return 'Invalid indicatorScope filter for accuracy summaries query.';
  }
  if (
    options?.metricScope !== undefined &&
    options.metricScope !== 'economic_forecast' &&
    options.metricScope !== 'usd_reaction'
  ) {
    return 'Invalid metricScope filter for accuracy summaries query.';
  }
  return null;
}

/**
 * Fetches `/personal_accuracy_summaries` owned by the authenticated verified user from server.
 */
export async function fetchPersonalAccuracySummaries(
  options?: FetchAccuracySummariesOptions,
): Promise<AccuracySummaryListReadResult> {
  const filterErr = validateSummaryQueryFilters(options);
  if (filterErr) {
    return { status: 'validation_error', data: null, message: filterErr };
  }

  const authCheck = await verifyEvaluationUserAuthorization();
  if (!authCheck.authorized) {
    return {
      status:
        authCheck.reason === 'ownership_mismatch'
          ? 'permission_denied'
          : authCheck.reason,
      data: null,
      message: authCheck.message,
    };
  }

  const services = getFirebaseServices();
  if (!services) {
    return {
      status: 'unconfigured',
      data: null,
      message: 'Firebase services are unavailable.',
    };
  }

  try {
    const snap = await getDocsFromServer(
      query(
        collection(services.db, PERSONAL_ACCURACY_SUMMARIES_COLLECTION),
        where('ownerUid', '==', authCheck.uid),
      ),
    );
    const records = snap.docs
      .filter((d) => {
        const raw = d.data() as Record<string, unknown>;
        return typeof raw.id === 'string' && raw.id === d.id;
      })
      .map((d) => normalizeSummaryReadDoc(d.data() as AccuracySummaryDoc))
      .filter(
        (item) =>
          item.ownerUid === authCheck.uid &&
          item.verificationTier === 'personal_unverified',
      )
      .filter((item) => {
        if (
          options?.indicatorScope &&
          item.indicatorScope !== options.indicatorScope
        ) {
          return false;
        }
        if (options?.metricScope && item.metricScope !== options.metricScope) {
          return false;
        }
        return true;
      })
      .sort((a, b) => a.id.localeCompare(b.id));

    const fetchedAtIso = new Date().toISOString();
    if (records.length === 0) {
      return { status: 'empty', data: [], fetchedAtIso };
    }
    return { status: 'ready', data: records, fetchedAtIso };
  } catch (error) {
    const classified = classifyFirestoreEvalError(error, null);
    return {
      status: mapReadErrorStatus(classified.reason),
      data: null,
      message: classified.message,
    };
  }
}

/**
 * Fetches `/verified_accuracy_summaries` directly from server (readable by verified users per rules).
 */
export async function fetchVerifiedAccuracySummaries(
  options?: FetchAccuracySummariesOptions,
): Promise<AccuracySummaryListReadResult> {
  const filterErr = validateSummaryQueryFilters(options);
  if (filterErr) {
    return { status: 'validation_error', data: null, message: filterErr };
  }

  const authCheck = await verifyEvaluationUserAuthorization();
  if (!authCheck.authorized) {
    return {
      status:
        authCheck.reason === 'ownership_mismatch'
          ? 'permission_denied'
          : authCheck.reason,
      data: null,
      message: authCheck.message,
    };
  }

  const services = getFirebaseServices();
  if (!services) {
    return {
      status: 'unconfigured',
      data: null,
      message: 'Firebase services are unavailable.',
    };
  }

  try {
    const snap = await getDocsFromServer(
      collection(services.db, VERIFIED_ACCURACY_SUMMARIES_COLLECTION),
    );
    const records = snap.docs
      .filter((d) => {
        const raw = d.data() as Record<string, unknown>;
        return typeof raw.id === 'string' && raw.id === d.id;
      })
      .map((d) => normalizeSummaryReadDoc(d.data() as AccuracySummaryDoc))
      .filter((item) => item.verificationTier === 'admin_verified')
      .filter((item) => {
        if (
          options?.indicatorScope &&
          item.indicatorScope !== options.indicatorScope
        ) {
          return false;
        }
        if (options?.metricScope && item.metricScope !== options.metricScope) {
          return false;
        }
        return true;
      })
      .sort((a, b) => a.id.localeCompare(b.id));

    const fetchedAtIso = new Date().toISOString();
    if (records.length === 0) {
      return { status: 'empty', data: [], fetchedAtIso };
    }
    return { status: 'ready', data: records, fetchedAtIso };
  } catch (error) {
    const classified = classifyFirestoreEvalError(error, null);
    return {
      status: mapReadErrorStatus(classified.reason),
      data: null,
      message: classified.message,
    };
  }
}
