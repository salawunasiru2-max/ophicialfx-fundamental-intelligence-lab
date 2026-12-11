import { USD_INDICATOR_REGISTRY } from '../data/usdIndicatorRegistry';
import type {
  EconomicReleaseStatus,
  ForecastEconomicBias,
  ForecastLockState,
  UsdDirectionPrediction,
  UsdIndicatorDefinition,
} from '../types/macro';
import {
  normalizeNumericZero,
  validateReferencePeriod,
} from './adminReleasePayloadBuilder';

/**
 * Stage 11 (Stage D1): Pure Pre-Release Forecast Payload Builder & Validator.
 *
 * Strictly enforces:
 * - Zero Firestore imports, zero network calls, zero Date.now() reads, zero fabricated data.
 * - Exact 16-field schema parity with `isValidPreReleaseForecast(data)` in `firestore.rules`
 *   and `PreReleaseForecastDoc` in `src/types/macro.ts`.
 * - Preservation of valid numeric zero (`0`, normalizing `-0` -> `0`).
 * - Exact `isPreReleaseLockWindow` validation against an authoritative scheduled release record.
 * - Isolated update patch shapes matching the 3 mutually exclusive `allow update` branches
 *   in `firestore.rules` (draft content edit, one-time release link, one-way pre-release lock).
 */

export const PRE_RELEASE_FORECASTS_COLLECTION = 'pre_release_forecasts' as const;

export const MAX_FORECAST_ID_LENGTH = 128;
export const MAX_EVALUATION_DOC_ID_SUFFIX_RESERVE = 14; // "__rev0__15m" .. "__rev999__15m"
export const MAX_USD_PAIR_SCOPE_LENGTH = 40;
export const MAX_CONFIDENCE_NOTE_LENGTH = 1500;

const VALID_DOC_ID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;

export const PERMITTED_ECONOMIC_BIASES: readonly ForecastEconomicBias[] = [
  'above_consensus',
  'inline',
  'below_consensus',
  'unspecified',
] as const;

export const PERMITTED_USD_DIRECTIONS: readonly UsdDirectionPrediction[] = [
  'bullish',
  'bearish',
  'neutral',
] as const;

export const PRE_RELEASE_FORECAST_SCHEMA_FIELDS = [
  'id',
  'ownerUid',
  'indicatorId',
  'releaseId',
  'referencePeriod',
  'forecastValue',
  'forecastRangeLow',
  'forecastRangeHigh',
  'economicBias',
  'usdDirectionPrediction',
  'usdPairScope',
  'confidenceNote',
  'lockState',
  'createdAt',
  'updatedAt',
  'lockedAt',
] as const;

export const FORECAST_DRAFT_EDIT_MUTATED_FIELDS = [
  'forecastValue',
  'forecastRangeLow',
  'forecastRangeHigh',
  'economicBias',
  'usdDirectionPrediction',
  'usdPairScope',
  'confidenceNote',
  'updatedAt',
] as const;

export const FORECAST_LINK_RELEASE_MUTATED_FIELDS = [
  'releaseId',
  'updatedAt',
] as const;

export const FORECAST_LOCK_MUTATED_FIELDS = [
  'lockState',
  'lockedAt',
  'updatedAt',
] as const;

export type ForecastBuilderErrorCode =
  | 'INVALID_OWNER_UID'
  | 'UNKNOWN_INDICATOR'
  | 'INVALID_REFERENCE_PERIOD'
  | 'INVALID_FORECAST_ID'
  | 'INVALID_RELEASE_ID'
  | 'RELEASE_INDICATOR_MISMATCH'
  | 'RELEASE_PERIOD_MISMATCH'
  | 'LOCK_WINDOW_CLOSED'
  | 'RELEASE_NOT_SCHEDULED'
  | 'RELEASE_ALREADY_HAS_ACTUAL'
  | 'RELEASE_LINK_IMMUTABLE'
  | 'IMMUTABLE_FIELD_MUTATION'
  | 'ALREADY_LOCKED'
  | 'MISSING_REQUIRED_PREDICTION'
  | 'INVALID_NUMERIC_VALUE'
  | 'INCOMPLETE_FORECAST_RANGE'
  | 'INVALID_FORECAST_RANGE'
  | 'POINT_OUTSIDE_RANGE'
  | 'INVALID_ECONOMIC_BIAS'
  | 'INVALID_USD_DIRECTION'
  | 'INVALID_USD_PAIR_SCOPE'
  | 'INVALID_CONFIDENCE_NOTE';

export interface ForecastBuilderError {
  code: ForecastBuilderErrorCode;
  message: string;
}

export type ForecastBuilderResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: ForecastBuilderError };

export interface ServerTimeSentinel {
  kind: 'server_time';
}

export interface ForecastPredictionFieldsInput {
  forecastValue?: number | null;
  forecastRangeLow?: number | null;
  forecastRangeHigh?: number | null;
  economicBias: ForecastEconomicBias;
  usdDirectionPrediction: UsdDirectionPrediction;
  usdPairScope: string;
  confidenceNote?: string | null;
}

export interface BuildDraftForecastInput extends ForecastPredictionFieldsInput {
  ownerUid: string;
  indicatorId: string;
  referencePeriod: string;
  releaseId?: string | null;
}

export interface ScheduledReleaseWindowSnapshot {
  id: string;
  indicatorId: string;
  referencePeriod: string;
  scheduledReleaseUtcMs: number;
  actualValue: number | null;
  releaseStatus: EconomicReleaseStatus;
}

export interface ExistingForecastSnapshot {
  id: string;
  ownerUid: string;
  indicatorId: string;
  releaseId: string | null;
  referencePeriod: string;
  forecastValue: number | null;
  forecastRangeLow: number | null;
  forecastRangeHigh: number | null;
  economicBias: ForecastEconomicBias;
  usdDirectionPrediction: UsdDirectionPrediction;
  usdPairScope: string;
  confidenceNote: string | null;
  lockState: ForecastLockState;
  createdAtMs: number;
  updatedAtMs: number;
  lockedAtMs: number | null;
}

export interface ForecastCreateDocumentPayload {
  id: string;
  ownerUid: string;
  indicatorId: string;
  releaseId: string | null;
  referencePeriod: string;
  forecastValue: number | null;
  forecastRangeLow: number | null;
  forecastRangeHigh: number | null;
  economicBias: ForecastEconomicBias;
  usdDirectionPrediction: UsdDirectionPrediction;
  usdPairScope: string;
  confidenceNote: string | null;
  lockState: ForecastLockState;
  createdAt: ServerTimeSentinel;
  updatedAt: ServerTimeSentinel;
  lockedAt: ServerTimeSentinel | null;
}

export interface ForecastCreateBuildOutput {
  forecastId: string;
  docPath: string;
  documentKeys: readonly string[];
  payload: ForecastCreateDocumentPayload;
}

export interface ForecastDraftEditPatchPayload {
  forecastValue: number | null;
  forecastRangeLow: number | null;
  forecastRangeHigh: number | null;
  economicBias: ForecastEconomicBias;
  usdDirectionPrediction: UsdDirectionPrediction;
  usdPairScope: string;
  confidenceNote: string | null;
  updatedAt: ServerTimeSentinel;
}

export interface ForecastDraftEditBuildOutput {
  forecastId: string;
  docPath: string;
  mutatedFields: readonly string[];
  patch: ForecastDraftEditPatchPayload;
}

export interface ForecastReleaseLinkPatchPayload {
  releaseId: string;
  updatedAt: ServerTimeSentinel;
}

export interface ForecastReleaseLinkBuildOutput {
  forecastId: string;
  docPath: string;
  mutatedFields: readonly string[];
  patch: ForecastReleaseLinkPatchPayload;
}

export interface ForecastLockPatchPayload {
  lockState: 'locked';
  lockedAt: ServerTimeSentinel;
  updatedAt: ServerTimeSentinel;
}

export interface ForecastLockBuildOutput {
  forecastId: string;
  docPath: string;
  mutatedFields: readonly string[];
  patch: ForecastLockPatchPayload;
}

export interface ValidatedForecastPredictions {
  forecastValue: number | null;
  forecastRangeLow: number | null;
  forecastRangeHigh: number | null;
  economicBias: ForecastEconomicBias;
  usdDirectionPrediction: UsdDirectionPrediction;
  usdPairScope: string;
  confidenceNote: string | null;
}

const REGISTRY_BY_ID = new Map<string, UsdIndicatorDefinition>(
  USD_INDICATOR_REGISTRY.map((entry) => [entry.id, entry]),
);

function fail(
  code: ForecastBuilderErrorCode,
  message: string,
): ForecastBuilderResult<never> {
  return {
    ok: false,
    error: { code, message },
  };
}

function validateNullableFiniteNumber(
  value: number | null | undefined,
  fieldName: string,
): ForecastBuilderResult<number | null> {
  if (value === null || value === undefined) {
    return { ok: true, data: null };
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fail(
      'INVALID_NUMERIC_VALUE',
      `${fieldName} must be null or a finite number (NaN/Infinity is not permitted).`,
    );
  }
  return { ok: true, data: normalizeNumericZero(value) };
}

export function validateForecastOwnerUid(
  ownerUid: string,
): ForecastBuilderResult<string> {
  if (typeof ownerUid !== 'string' || !VALID_DOC_ID_PATTERN.test(ownerUid)) {
    return fail(
      'INVALID_OWNER_UID',
      'ownerUid must match Firestore document ID rules (1-128 alphanumeric, underscore, or hyphen characters).',
    );
  }
  return { ok: true, data: ownerUid };
}

export function validateForecastIndicator(
  indicatorId: string,
): ForecastBuilderResult<UsdIndicatorDefinition> {
  if (typeof indicatorId !== 'string' || !VALID_DOC_ID_PATTERN.test(indicatorId)) {
    return fail('UNKNOWN_INDICATOR', `Invalid indicatorId "${String(indicatorId)}".`);
  }
  const found = REGISTRY_BY_ID.get(indicatorId);
  if (!found) {
    return fail(
      'UNKNOWN_INDICATOR',
      `Indicator "${indicatorId}" does not exist in the canonical 22-indicator registry.`,
    );
  }
  return { ok: true, data: found };
}

/**
 * Builds deterministic user-scoped forecast ID: `{ownerUid}__{indicatorId}__{referencePeriod}`.
 * Enforces Firestore 128-character doc limit and reserves headroom for evaluation IDs.
 */
export function buildDeterministicForecastId(
  ownerUid: string,
  indicatorId: string,
  referencePeriod: string,
): ForecastBuilderResult<string> {
  const ownerRes = validateForecastOwnerUid(ownerUid);
  if (!ownerRes.ok) {
    return ownerRes;
  }

  const indicatorRes = validateForecastIndicator(indicatorId);
  if (!indicatorRes.ok) {
    return indicatorRes;
  }

  const periodRes = validateReferencePeriod(
    referencePeriod,
    indicatorRes.data.cadence,
  );
  if (!periodRes.ok) {
    return fail('INVALID_REFERENCE_PERIOD', periodRes.error.message);
  }

  const forecastId = `${ownerRes.data}__${indicatorRes.data.id}__${periodRes.data}`;
  if (
    forecastId.length > MAX_FORECAST_ID_LENGTH ||
    !VALID_DOC_ID_PATTERN.test(forecastId)
  ) {
    return fail(
      'INVALID_FORECAST_ID',
      `Constructed forecastId "${forecastId}" violates Firestore 128-character document ID rules.`,
    );
  }

  if (
    forecastId.length + MAX_EVALUATION_DOC_ID_SUFFIX_RESERVE >
    MAX_FORECAST_ID_LENGTH
  ) {
    return fail(
      'INVALID_FORECAST_ID',
      `Constructed forecastId (${forecastId.length} chars) leaves insufficient room for downstream evaluation IDs.`,
    );
  }

  return { ok: true, data: forecastId };
}

/**
 * Validates forecast values (preserving numeric 0), range consistency, direction,
 * bias, pair scope, and optional confidence note strictly per `firestore.rules`.
 */
export function validateForecastPredictionFields(
  input: ForecastPredictionFieldsInput,
): ForecastBuilderResult<ValidatedForecastPredictions> {
  const pointRes = validateNullableFiniteNumber(
    input.forecastValue,
    'forecastValue',
  );
  if (!pointRes.ok) {
    return pointRes;
  }

  const lowRes = validateNullableFiniteNumber(
    input.forecastRangeLow,
    'forecastRangeLow',
  );
  if (!lowRes.ok) {
    return lowRes;
  }

  const highRes = validateNullableFiniteNumber(
    input.forecastRangeHigh,
    'forecastRangeHigh',
  );
  if (!highRes.ok) {
    return highRes;
  }

  const forecastValue = pointRes.data;
  const forecastRangeLow = lowRes.data;
  const forecastRangeHigh = highRes.data;

  const hasLow = forecastRangeLow !== null;
  const hasHigh = forecastRangeHigh !== null;
  if (hasLow !== hasHigh) {
    return fail(
      'INCOMPLETE_FORECAST_RANGE',
      'Both forecastRangeLow and forecastRangeHigh must be supplied together when using a range forecast.',
    );
  }

  if (hasLow && hasHigh && forecastRangeLow > forecastRangeHigh) {
    return fail(
      'INVALID_FORECAST_RANGE',
      `forecastRangeLow (${forecastRangeLow}) cannot exceed forecastRangeHigh (${forecastRangeHigh}).`,
    );
  }

  if (
    forecastValue !== null &&
    hasLow &&
    hasHigh &&
    (forecastValue < forecastRangeLow || forecastValue > forecastRangeHigh)
  ) {
    return fail(
      'POINT_OUTSIDE_RANGE',
      `Point forecastValue (${forecastValue}) must fall within [${forecastRangeLow}, ${forecastRangeHigh}].`,
    );
  }

  if (forecastValue === null && (!hasLow || !hasHigh)) {
    return fail(
      'MISSING_REQUIRED_PREDICTION',
      'Provide a point forecastValue or a complete [forecastRangeLow, forecastRangeHigh] range (numeric 0 is valid).',
    );
  }

  if (!PERMITTED_ECONOMIC_BIASES.includes(input.economicBias)) {
    return fail(
      'INVALID_ECONOMIC_BIAS',
      `Invalid economicBias "${String(input.economicBias)}". Expected one of: ${PERMITTED_ECONOMIC_BIASES.join(', ')}.`,
    );
  }

  if (!PERMITTED_USD_DIRECTIONS.includes(input.usdDirectionPrediction)) {
    return fail(
      'INVALID_USD_DIRECTION',
      `Invalid usdDirectionPrediction "${String(input.usdDirectionPrediction)}". Expected bullish, bearish, or neutral.`,
    );
  }

  if (typeof input.usdPairScope !== 'string') {
    return fail('INVALID_USD_PAIR_SCOPE', 'usdPairScope must be a non-empty string.');
  }
  const normalizedPairScope = input.usdPairScope.trim().toUpperCase();
  if (
    normalizedPairScope.length === 0 ||
    normalizedPairScope.length > MAX_USD_PAIR_SCOPE_LENGTH
  ) {
    return fail(
      'INVALID_USD_PAIR_SCOPE',
      `usdPairScope must be 1-${MAX_USD_PAIR_SCOPE_LENGTH} characters (e.g. DXY, EURUSD).`,
    );
  }

  let normalizedNote: string | null = null;
  if (input.confidenceNote !== undefined && input.confidenceNote !== null) {
    if (typeof input.confidenceNote !== 'string') {
      return fail(
        'INVALID_CONFIDENCE_NOTE',
        'confidenceNote must be a string or null.',
      );
    }
    const trimmedNote = input.confidenceNote.trim();
    if (trimmedNote.length > MAX_CONFIDENCE_NOTE_LENGTH) {
      return fail(
        'INVALID_CONFIDENCE_NOTE',
        `confidenceNote exceeds maximum length of ${MAX_CONFIDENCE_NOTE_LENGTH} characters.`,
      );
    }
    normalizedNote = trimmedNote.length > 0 ? trimmedNote : null;
  }

  return {
    ok: true,
    data: {
      forecastValue,
      forecastRangeLow,
      forecastRangeHigh,
      economicBias: input.economicBias,
      usdDirectionPrediction: input.usdDirectionPrediction,
      usdPairScope: normalizedPairScope,
      confidenceNote: normalizedNote,
    },
  };
}

/**
 * Pure mirror of `isPreReleaseLockWindow(forecastData, releaseData)` from `firestore.rules`.
 */
export function validatePreReleaseLockWindow(
  forecastMeta: {
    indicatorId: string;
    referencePeriod: string;
    releaseId: string | null;
  },
  releaseSnapshot: ScheduledReleaseWindowSnapshot,
  referenceNowUtcMs: number,
): ForecastBuilderResult<true> {
  if (!forecastMeta.releaseId || !VALID_DOC_ID_PATTERN.test(forecastMeta.releaseId)) {
    return fail(
      'INVALID_RELEASE_ID',
      'A valid linked scheduled releaseId is required before locking a pre-release forecast.',
    );
  }

  if (releaseSnapshot.id !== forecastMeta.releaseId) {
    return fail(
      'INVALID_RELEASE_ID',
      `Linked releaseId "${forecastMeta.releaseId}" does not match fetched release "${releaseSnapshot.id}".`,
    );
  }

  if (releaseSnapshot.indicatorId !== forecastMeta.indicatorId) {
    return fail(
      'RELEASE_INDICATOR_MISMATCH',
      `Release "${releaseSnapshot.id}" belongs to indicator "${releaseSnapshot.indicatorId}", expected "${forecastMeta.indicatorId}".`,
    );
  }

  if (releaseSnapshot.referencePeriod !== forecastMeta.referencePeriod) {
    return fail(
      'RELEASE_PERIOD_MISMATCH',
      `Release "${releaseSnapshot.id}" referencePeriod "${releaseSnapshot.referencePeriod}" does not match forecast period "${forecastMeta.referencePeriod}".`,
    );
  }

  if (releaseSnapshot.releaseStatus !== 'scheduled') {
    return fail(
      'RELEASE_NOT_SCHEDULED',
      `Forecast can only lock against a "scheduled" release (current releaseStatus: "${releaseSnapshot.releaseStatus}").`,
    );
  }

  if (releaseSnapshot.actualValue !== null) {
    return fail(
      'RELEASE_ALREADY_HAS_ACTUAL',
      `Cannot lock forecast: release "${releaseSnapshot.id}" already has an official actualValue.`,
    );
  }

  if (
    typeof releaseSnapshot.scheduledReleaseUtcMs !== 'number' ||
    !Number.isFinite(releaseSnapshot.scheduledReleaseUtcMs) ||
    typeof referenceNowUtcMs !== 'number' ||
    !Number.isFinite(referenceNowUtcMs)
  ) {
    return fail(
      'LOCK_WINDOW_CLOSED',
      'Invalid timestamp while verifying pre-release lock window.',
    );
  }

  if (referenceNowUtcMs >= releaseSnapshot.scheduledReleaseUtcMs) {
    return fail(
      'LOCK_WINDOW_CLOSED',
      `Pre-release lock window closed at ${new Date(releaseSnapshot.scheduledReleaseUtcMs).toISOString()}; forecasts cannot be locked at or after scheduledReleaseUtc.`,
    );
  }

  return { ok: true, data: true };
}

/**
 * Pure builder for creating a new `draft` document in `/pre_release_forecasts/{forecastId}`.
 */
export function buildDraftForecastCreatePayload(
  input: BuildDraftForecastInput,
  linkedReleaseSnapshot?: ScheduledReleaseWindowSnapshot | null,
): ForecastBuilderResult<ForecastCreateBuildOutput> {
  const idRes = buildDeterministicForecastId(
    input.ownerUid,
    input.indicatorId,
    input.referencePeriod,
  );
  if (!idRes.ok) {
    return idRes;
  }

  const indicatorRes = validateForecastIndicator(input.indicatorId);
  if (!indicatorRes.ok) {
    return indicatorRes;
  }

  const periodRes = validateReferencePeriod(
    input.referencePeriod,
    indicatorRes.data.cadence,
  );
  if (!periodRes.ok) {
    return fail('INVALID_REFERENCE_PERIOD', periodRes.error.message);
  }

  let normalizedReleaseId: string | null = null;
  if (input.releaseId !== undefined && input.releaseId !== null) {
    if (
      typeof input.releaseId !== 'string' ||
      !VALID_DOC_ID_PATTERN.test(input.releaseId)
    ) {
      return fail(
        'INVALID_RELEASE_ID',
        `Invalid releaseId "${String(input.releaseId)}".`,
      );
    }
    normalizedReleaseId = input.releaseId;
  }

  if (normalizedReleaseId !== null && linkedReleaseSnapshot) {
    if (linkedReleaseSnapshot.id !== normalizedReleaseId) {
      return fail(
        'INVALID_RELEASE_ID',
        `Linked release "${linkedReleaseSnapshot.id}" does not match requested releaseId "${normalizedReleaseId}".`,
      );
    }
    if (linkedReleaseSnapshot.indicatorId !== indicatorRes.data.id) {
      return fail(
        'RELEASE_INDICATOR_MISMATCH',
        `Release "${linkedReleaseSnapshot.id}" indicator "${linkedReleaseSnapshot.indicatorId}" does not match forecast indicator "${indicatorRes.data.id}".`,
      );
    }
    if (linkedReleaseSnapshot.referencePeriod !== periodRes.data) {
      return fail(
        'RELEASE_PERIOD_MISMATCH',
        `Release "${linkedReleaseSnapshot.id}" period "${linkedReleaseSnapshot.referencePeriod}" does not match forecast period "${periodRes.data}".`,
      );
    }
  }

  const predRes = validateForecastPredictionFields(input);
  if (!predRes.ok) {
    return predRes;
  }

  const payload: ForecastCreateDocumentPayload = {
    id: idRes.data,
    ownerUid: input.ownerUid,
    indicatorId: indicatorRes.data.id,
    releaseId: normalizedReleaseId,
    referencePeriod: periodRes.data,
    forecastValue: predRes.data.forecastValue,
    forecastRangeLow: predRes.data.forecastRangeLow,
    forecastRangeHigh: predRes.data.forecastRangeHigh,
    economicBias: predRes.data.economicBias,
    usdDirectionPrediction: predRes.data.usdDirectionPrediction,
    usdPairScope: predRes.data.usdPairScope,
    confidenceNote: predRes.data.confidenceNote,
    lockState: 'draft',
    createdAt: { kind: 'server_time' },
    updatedAt: { kind: 'server_time' },
    lockedAt: null,
  };

  return {
    ok: true,
    data: {
      forecastId: idRes.data,
      docPath: `${PRE_RELEASE_FORECASTS_COLLECTION}/${idRes.data}`,
      documentKeys: PRE_RELEASE_FORECAST_SCHEMA_FIELDS,
      payload,
    },
  };
}

/**
 * Pure builder for direct creation of a `locked` pre-release forecast.
 * Enforces `isPreReleaseLockWindow` against the scheduled economic release.
 */
export function buildLockedForecastCreatePayload(
  input: Omit<BuildDraftForecastInput, 'releaseId'> & { releaseId: string },
  releaseSnapshot: ScheduledReleaseWindowSnapshot,
  referenceNowUtcMs: number,
): ForecastBuilderResult<ForecastCreateBuildOutput> {
  const draftAttempt = buildDraftForecastCreatePayload(input, releaseSnapshot);
  if (!draftAttempt.ok) {
    return draftAttempt;
  }

  const windowCheck = validatePreReleaseLockWindow(
    {
      indicatorId: draftAttempt.data.payload.indicatorId,
      referencePeriod: draftAttempt.data.payload.referencePeriod,
      releaseId: draftAttempt.data.payload.releaseId,
    },
    releaseSnapshot,
    referenceNowUtcMs,
  );
  if (!windowCheck.ok) {
    return windowCheck;
  }

  return {
    ok: true,
    data: {
      ...draftAttempt.data,
      payload: {
        ...draftAttempt.data.payload,
        lockState: 'locked',
        lockedAt: { kind: 'server_time' },
      },
    },
  };
}

/**
 * Pure builder for updating an existing `draft` forecast's prediction fields ONLY.
 * Blocks locked forecasts and blocks mutations of immutable identity/release/lock fields.
 */
export function buildDraftForecastUpdatePayload(
  existingForecast: ExistingForecastSnapshot,
  patchInput: Partial<ForecastPredictionFieldsInput> & {
    indicatorId?: string;
    referencePeriod?: string;
    releaseId?: string | null;
    ownerUid?: string;
    lockState?: ForecastLockState;
  },
): ForecastBuilderResult<ForecastDraftEditBuildOutput> {
  if (existingForecast.lockState !== 'draft') {
    return fail(
      'ALREADY_LOCKED',
      `Forecast "${existingForecast.id}" is locked and cannot be edited.`,
    );
  }

  if (
    patchInput.ownerUid !== undefined &&
    patchInput.ownerUid !== existingForecast.ownerUid
  ) {
    return fail(
      'IMMUTABLE_FIELD_MUTATION',
      'ownerUid cannot be modified after forecast creation.',
    );
  }
  if (
    patchInput.indicatorId !== undefined &&
    patchInput.indicatorId !== existingForecast.indicatorId
  ) {
    return fail(
      'IMMUTABLE_FIELD_MUTATION',
      'indicatorId cannot be modified after forecast creation.',
    );
  }
  if (
    patchInput.referencePeriod !== undefined &&
    patchInput.referencePeriod !== existingForecast.referencePeriod
  ) {
    return fail(
      'IMMUTABLE_FIELD_MUTATION',
      'referencePeriod cannot be modified after forecast creation.',
    );
  }
  if (
    patchInput.releaseId !== undefined &&
    patchInput.releaseId !== existingForecast.releaseId
  ) {
    return fail(
      'RELEASE_LINK_IMMUTABLE',
      'releaseId cannot be modified during a draft prediction update.',
    );
  }
  if (
    patchInput.lockState !== undefined &&
    patchInput.lockState !== 'draft'
  ) {
    return fail(
      'IMMUTABLE_FIELD_MUTATION',
      'Draft content updates cannot transition lockState; use the explicit lock operation.',
    );
  }

  const mergedInput: ForecastPredictionFieldsInput = {
    forecastValue:
      patchInput.forecastValue !== undefined
        ? patchInput.forecastValue
        : existingForecast.forecastValue,
    forecastRangeLow:
      patchInput.forecastRangeLow !== undefined
        ? patchInput.forecastRangeLow
        : existingForecast.forecastRangeLow,
    forecastRangeHigh:
      patchInput.forecastRangeHigh !== undefined
        ? patchInput.forecastRangeHigh
        : existingForecast.forecastRangeHigh,
    economicBias: patchInput.economicBias ?? existingForecast.economicBias,
    usdDirectionPrediction:
      patchInput.usdDirectionPrediction ??
      existingForecast.usdDirectionPrediction,
    usdPairScope: patchInput.usdPairScope ?? existingForecast.usdPairScope,
    confidenceNote:
      patchInput.confidenceNote !== undefined
        ? patchInput.confidenceNote
        : existingForecast.confidenceNote,
  };

  const predRes = validateForecastPredictionFields(mergedInput);
  if (!predRes.ok) {
    return predRes;
  }

  const patch: ForecastDraftEditPatchPayload = {
    forecastValue: predRes.data.forecastValue,
    forecastRangeLow: predRes.data.forecastRangeLow,
    forecastRangeHigh: predRes.data.forecastRangeHigh,
    economicBias: predRes.data.economicBias,
    usdDirectionPrediction: predRes.data.usdDirectionPrediction,
    usdPairScope: predRes.data.usdPairScope,
    confidenceNote: predRes.data.confidenceNote,
    updatedAt: { kind: 'server_time' },
  };

  return {
    ok: true,
    data: {
      forecastId: existingForecast.id,
      docPath: `${PRE_RELEASE_FORECASTS_COLLECTION}/${existingForecast.id}`,
      mutatedFields: FORECAST_DRAFT_EDIT_MUTATED_FIELDS,
      patch,
    },
  };
}

/**
 * Pure builder for one-time linking of a draft with `releaseId: null` to a
 * scheduled economic release (`firestore.rules` update branch 2).
 */
export function buildDraftReleaseLinkPayload(
  existingForecast: ExistingForecastSnapshot,
  releaseSnapshot: ScheduledReleaseWindowSnapshot,
  referenceNowUtcMs: number,
): ForecastBuilderResult<ForecastReleaseLinkBuildOutput> {
  if (existingForecast.lockState !== 'draft') {
    return fail(
      'ALREADY_LOCKED',
      `Forecast "${existingForecast.id}" is locked and cannot be re-linked.`,
    );
  }

  if (existingForecast.releaseId !== null) {
    return fail(
      'RELEASE_LINK_IMMUTABLE',
      `Forecast "${existingForecast.id}" is already linked to "${existingForecast.releaseId}"; linked releases cannot be changed.`,
    );
  }

  const windowCheck = validatePreReleaseLockWindow(
    {
      indicatorId: existingForecast.indicatorId,
      referencePeriod: existingForecast.referencePeriod,
      releaseId: releaseSnapshot.id,
    },
    releaseSnapshot,
    referenceNowUtcMs,
  );
  if (!windowCheck.ok) {
    return windowCheck;
  }

  return {
    ok: true,
    data: {
      forecastId: existingForecast.id,
      docPath: `${PRE_RELEASE_FORECASTS_COLLECTION}/${existingForecast.id}`,
      mutatedFields: FORECAST_LINK_RELEASE_MUTATED_FIELDS,
      patch: {
        releaseId: releaseSnapshot.id,
        updatedAt: { kind: 'server_time' },
      },
    },
  };
}

/**
 * Pure builder for irreversible one-way `draft -> locked` transition
 * (`firestore.rules` update branch 3).
 */
export function buildPreReleaseLockPatchPayload(
  existingForecast: ExistingForecastSnapshot,
  releaseSnapshot: ScheduledReleaseWindowSnapshot,
  referenceNowUtcMs: number,
): ForecastBuilderResult<ForecastLockBuildOutput> {
  if (existingForecast.lockState !== 'draft') {
    return fail(
      'ALREADY_LOCKED',
      `Forecast "${existingForecast.id}" is already locked.`,
    );
  }

  // Re-verify prediction validity before permanently sealing forecast
  const predRes = validateForecastPredictionFields({
    forecastValue: existingForecast.forecastValue,
    forecastRangeLow: existingForecast.forecastRangeLow,
    forecastRangeHigh: existingForecast.forecastRangeHigh,
    economicBias: existingForecast.economicBias,
    usdDirectionPrediction: existingForecast.usdDirectionPrediction,
    usdPairScope: existingForecast.usdPairScope,
    confidenceNote: existingForecast.confidenceNote,
  });
  if (!predRes.ok) {
    return predRes;
  }

  const windowCheck = validatePreReleaseLockWindow(
    {
      indicatorId: existingForecast.indicatorId,
      referencePeriod: existingForecast.referencePeriod,
      releaseId: existingForecast.releaseId,
    },
    releaseSnapshot,
    referenceNowUtcMs,
  );
  if (!windowCheck.ok) {
    return windowCheck;
  }

  return {
    ok: true,
    data: {
      forecastId: existingForecast.id,
      docPath: `${PRE_RELEASE_FORECASTS_COLLECTION}/${existingForecast.id}`,
      mutatedFields: FORECAST_LOCK_MUTATED_FIELDS,
      patch: {
        lockState: 'locked',
        lockedAt: { kind: 'server_time' },
        updatedAt: { kind: 'server_time' },
      },
    },
  };
}
