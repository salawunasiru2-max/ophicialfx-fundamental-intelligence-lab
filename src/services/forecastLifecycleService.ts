import {
  collection,
  deleteDoc,
  doc,
  getDocFromServer,
  getDocsFromServer,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  type FieldValue,
} from 'firebase/firestore';
import {
  firebaseConfigStatus,
  getFirebaseServices,
} from '../lib/firebase';
import type {
  EconomicReleaseStatus,
  ForecastEconomicBias,
  ForecastLockState,
  PreReleaseForecastDoc,
  UsdDirectionPrediction,
} from '../types/macro';
import { normalizeNumericZero } from './adminReleasePayloadBuilder';
import {
  buildDeterministicForecastId,
  buildDraftForecastCreatePayload,
  buildDraftForecastUpdatePayload,
  buildDraftReleaseLinkPayload,
  buildLockedForecastCreatePayload,
  buildPreReleaseLockPatchPayload,
  FORECAST_DRAFT_EDIT_MUTATED_FIELDS,
  FORECAST_LINK_RELEASE_MUTATED_FIELDS,
  FORECAST_LOCK_MUTATED_FIELDS,
  PRE_RELEASE_FORECASTS_COLLECTION,
  type ExistingForecastSnapshot,
  type ForecastBuilderErrorCode,
  type ForecastPredictionFieldsInput,
  type ScheduledReleaseWindowSnapshot,
} from './forecastPayloadBuilder';
import { preserveNullableNumber } from './firestoreMacroReadService';

/**
 * Stage 11 (Stage D1): Secure Pre-Release Forecast Lifecycle Service.
 *
 * Security & lifecycle guarantees:
 * - Enforces signed-in user + verified email (`emailVerified` and live ID token
 *   `claims.email_verified === true`) before any Firestore read or write.
 * - Strictly enforces ownership (`ownerUid === currentUser.uid`) on all writes, deletes,
 *   and personal queries; rejects cross-user attempts before issuing mutations.
 * - Reads authoritative server state (`getDocFromServer`) prior to every mutation and
 *   verifies every create, update, link, lock, and delete with server readback.
 * - Uses `serverTimestamp()` for `createdAt`, `updatedAt`, and `lockedAt`; never allows
 *   client-spoofed lock timestamps or immutable field mutations.
 * - Preserves numeric zero (`0`, normalizing `-0` -> `0`) across validation, writes, and reads.
 * - Never retries failed, duplicate, permission-denied, or stale writes automatically.
 */

export const INDICATORS_COLLECTION = 'indicators' as const;
export const ECONOMIC_RELEASES_COLLECTION = 'economic_releases' as const;

const VALID_DOC_ID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;

export type ForecastLifecycleFailureReason =
  | 'unconfigured'
  | 'unauthenticated'
  | 'unverified_email'
  | 'ownership_mismatch'
  | 'validation_error'
  | 'duplicate_forecast'
  | 'not_found'
  | 'release_not_found'
  | 'already_locked'
  | 'immutable_release_link'
  | 'lock_window_closed'
  | 'conflict'
  | 'permission_denied'
  | 'firestore_unavailable'
  | 'firestore_error'
  | 'verification_failed';

export interface ForecastLifecycleFailure {
  ok: false;
  committed: false | 'unverified';
  reason: ForecastLifecycleFailureReason;
  message: string;
  forecastId: string | null;
  errorCode?: string;
}

export interface ForecastMutationSuccess {
  ok: true;
  committed: true;
  verifiedByServerRead: true;
  forecastId: string;
  docPath: string;
  ownerUid: string;
  document: PreReleaseForecastDoc;
}

export type ForecastMutationResult =
  | ForecastMutationSuccess
  | ForecastLifecycleFailure;

export interface ForecastDeleteSuccess {
  ok: true;
  committed: true;
  verifiedByServerRead: true;
  forecastId: string;
  docPath: string;
  ownerUid: string;
}

export type ForecastDeleteResult =
  | ForecastDeleteSuccess
  | ForecastLifecycleFailure;

export type ForecastUserAuthorizationResult =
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

export interface CreateForecastDraftInput extends ForecastPredictionFieldsInput {
  /** Optional explicit owner check; defaults to signed-in user UID and rejects mismatches */
  ownerUid?: string;
  indicatorId: string;
  referencePeriod: string;
  releaseId?: string | null;
}

export interface CreateLockedForecastInput extends ForecastPredictionFieldsInput {
  /** Optional explicit owner check; defaults to signed-in user UID and rejects mismatches */
  ownerUid?: string;
  indicatorId: string;
  referencePeriod: string;
  releaseId: string;
  /** Optional clock override for deterministic lock-window pre-check; server write always uses serverTimestamp() */
  referenceNowUtcMs?: number;
}

export interface UpdateForecastDraftInput {
  forecastId: string;
  patch: Partial<ForecastPredictionFieldsInput> & {
    indicatorId?: string;
    referencePeriod?: string;
    releaseId?: string | null;
    ownerUid?: string;
    lockState?: ForecastLockState;
  };
  /** Optional optimistic concurrency guard matching server `updatedAt` millis */
  expectedUpdatedAtMs?: number;
}

export interface LinkForecastReleaseInput {
  forecastId: string;
  releaseId: string;
  /** Optional clock override for deterministic lock-window pre-check */
  referenceNowUtcMs?: number;
  expectedUpdatedAtMs?: number;
}

export interface LockPreReleaseForecastInput {
  forecastId: string;
  /** Optional expected releaseId safety check against server document */
  expectedReleaseId?: string;
  /** Optional clock override for deterministic lock-window pre-check; server write always uses serverTimestamp() */
  referenceNowUtcMs?: number;
  expectedUpdatedAtMs?: number;
}

export interface DeleteForecastDraftInput {
  forecastId: string;
  expectedUpdatedAtMs?: number;
}

export interface FetchMyForecastsOptions {
  indicatorId?: string;
  releaseId?: string;
  lockState?: ForecastLockState;
}

export type ForecastListReadResult =
  | {
      status: 'ready';
      data: PreReleaseForecastDoc[];
      ownerUid: string;
      fetchedAtIso: string;
    }
  | {
      status: 'empty';
      data: [];
      ownerUid: string;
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

export type ForecastSingleReadResult =
  | {
      status: 'ready';
      data: PreReleaseForecastDoc;
      ownerUid: string;
    }
  | {
      status: 'not_found';
      data: null;
      message: string;
    }
  | {
      status:
        | 'unconfigured'
        | 'unauthenticated'
        | 'unverified_email'
        | 'ownership_mismatch'
        | 'validation_error'
        | 'permission_denied'
        | 'firestore_unavailable'
        | 'firestore_error';
      data: null;
      message: string;
    };

interface FirestoreForecastWriteDoc {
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
  createdAt: FieldValue;
  updatedAt: FieldValue;
  lockedAt: FieldValue | null;
}

interface FirestoreDraftEditWritePatch {
  forecastValue: number | null;
  forecastRangeLow: number | null;
  forecastRangeHigh: number | null;
  economicBias: ForecastEconomicBias;
  usdDirectionPrediction: UsdDirectionPrediction;
  usdPairScope: string;
  confidenceNote: string | null;
  updatedAt: FieldValue;
}

interface FirestoreReleaseLinkWritePatch {
  releaseId: string;
  updatedAt: FieldValue;
}

interface FirestoreLockWritePatch {
  lockState: 'locked';
  lockedAt: FieldValue;
  updatedAt: FieldValue;
}

function lifecycleFailure(
  reason: ForecastLifecycleFailureReason,
  message: string,
  forecastId: string | null,
  options?: {
    committed?: false | 'unverified';
    errorCode?: string;
  },
): ForecastLifecycleFailure {
  return {
    ok: false,
    committed: options?.committed ?? false,
    reason,
    message,
    forecastId,
    ...(options?.errorCode !== undefined
      ? { errorCode: options.errorCode }
      : {}),
  };
}

function mapBuilderErrorReason(
  code: ForecastBuilderErrorCode,
): ForecastLifecycleFailureReason {
  switch (code) {
    case 'ALREADY_LOCKED':
      return 'already_locked';
    case 'RELEASE_LINK_IMMUTABLE':
      return 'immutable_release_link';
    case 'LOCK_WINDOW_CLOSED':
    case 'RELEASE_NOT_SCHEDULED':
    case 'RELEASE_ALREADY_HAS_ACTUAL':
      return 'lock_window_closed';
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

function classifyFirestoreLifecycleError(
  error: unknown,
  forecastId: string | null,
  committed: false | 'unverified' = false,
): ForecastLifecycleFailure {
  const code = extractFirestoreErrorCode(error);
  const rawMessage = error instanceof Error ? error.message : String(error);

  if (
    code === 'permission-denied' ||
    rawMessage.includes('Missing or insufficient permissions') ||
    rawMessage.includes('PERMISSION_DENIED')
  ) {
    return lifecycleFailure(
      'permission_denied',
      'Firestore denied access to /pre_release_forecasts under security rules. No retry was attempted.',
      forecastId,
      { committed, errorCode: code || 'permission-denied' },
    );
  }

  if (code === 'already-exists') {
    return lifecycleFailure(
      'duplicate_forecast',
      'Forecast document already exists on Firestore; overwrite was aborted.',
      forecastId,
      { committed, errorCode: code },
    );
  }

  if (code === 'not-found') {
    return lifecycleFailure(
      'not_found',
      'Target forecast document was not found on the server.',
      forecastId,
      { committed, errorCode: code },
    );
  }

  if (code === 'failed-precondition' || code === 'aborted') {
    return lifecycleFailure(
      'conflict',
      'Firestore aborted the write due to a concurrent precondition conflict. Refresh from server before retrying.',
      forecastId,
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
    return lifecycleFailure(
      'firestore_unavailable',
      'Firestore server is offline or unreachable over the network; forecast operation could not be confirmed.',
      forecastId,
      { committed, errorCode: code || 'unavailable' },
    );
  }

  if (code === 'unauthenticated') {
    return lifecycleFailure(
      'unauthenticated',
      'Firebase authentication session is missing or expired.',
      forecastId,
      { committed, errorCode: code },
    );
  }

  return lifecycleFailure(
    committed === 'unverified' ? 'verification_failed' : 'firestore_error',
    committed === 'unverified'
      ? 'Forecast mutation completed on client, but server readback verification failed.'
      : 'Firestore rejected or failed to confirm the forecast operation.',
    forecastId,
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

function parseOptionalNullableFiniteNumber(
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

function toScheduledReleaseWindowSnapshot(
  raw: Record<string, unknown>,
  docId: string,
): ScheduledReleaseWindowSnapshot | null {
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

  const actualRes = parseOptionalNullableFiniteNumber(raw.actualValue);
  if (!actualRes.ok) {
    return null;
  }

  if (
    typeof raw.indicatorId !== 'string' ||
    typeof raw.referencePeriod !== 'string'
  ) {
    return null;
  }

  return {
    id: typeof raw.id === 'string' ? raw.id : docId,
    indicatorId: raw.indicatorId,
    referencePeriod: raw.referencePeriod,
    scheduledReleaseUtcMs: scheduledMs,
    actualValue: actualRes.value,
    releaseStatus,
  };
}

function toExistingForecastSnapshot(
  raw: Record<string, unknown>,
  docId: string,
): ExistingForecastSnapshot | null {
  const pointRes = parseOptionalNullableFiniteNumber(raw.forecastValue);
  const lowRes = parseOptionalNullableFiniteNumber(raw.forecastRangeLow);
  const highRes = parseOptionalNullableFiniteNumber(raw.forecastRangeHigh);
  if (!pointRes.ok || !lowRes.ok || !highRes.ok) {
    return null;
  }

  const createdAtMs = timestampToMillis(raw.createdAt);
  const updatedAtMs = timestampToMillis(raw.updatedAt);
  const lockedAtMs =
    raw.lockedAt === null ? null : timestampToMillis(raw.lockedAt);
  if (createdAtMs === null || updatedAtMs === null) {
    return null;
  }
  if (raw.lockedAt !== null && lockedAtMs === null) {
    return null;
  }

  if (
    typeof raw.ownerUid !== 'string' ||
    typeof raw.indicatorId !== 'string' ||
    typeof raw.referencePeriod !== 'string' ||
    (raw.releaseId !== null && typeof raw.releaseId !== 'string') ||
    typeof raw.usdPairScope !== 'string' ||
    (raw.confidenceNote !== null && typeof raw.confidenceNote !== 'string') ||
    (raw.lockState !== 'draft' && raw.lockState !== 'locked')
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
    economicBias: raw.economicBias as ForecastEconomicBias,
    usdDirectionPrediction:
      raw.usdDirectionPrediction as UsdDirectionPrediction,
    usdPairScope: raw.usdPairScope,
    confidenceNote: raw.confidenceNote,
    lockState: raw.lockState,
    createdAtMs,
    updatedAtMs,
    lockedAtMs,
  };
}

function normalizeForecastReadDoc(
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

interface ExpectedPersistedForecastFields {
  id: string;
  ownerUid: string;
  indicatorId: string;
  referencePeriod: string;
  releaseId: string | null;
  forecastValue: number | null;
  forecastRangeLow: number | null;
  forecastRangeHigh: number | null;
  economicBias: ForecastEconomicBias;
  usdDirectionPrediction: UsdDirectionPrediction;
  usdPairScope: string;
  confidenceNote: string | null;
  lockState: ForecastLockState;
}

function doesReadbackMatchExpectedState(
  readback: PreReleaseForecastDoc,
  expected: ExpectedPersistedForecastFields,
): boolean {
  return (
    readback.id === expected.id &&
    readback.ownerUid === expected.ownerUid &&
    readback.indicatorId === expected.indicatorId &&
    readback.referencePeriod === expected.referencePeriod &&
    readback.releaseId === expected.releaseId &&
    readback.forecastValue === expected.forecastValue &&
    readback.forecastRangeLow === expected.forecastRangeLow &&
    readback.forecastRangeHigh === expected.forecastRangeHigh &&
    readback.economicBias === expected.economicBias &&
    readback.usdDirectionPrediction === expected.usdDirectionPrediction &&
    readback.usdPairScope === expected.usdPairScope &&
    readback.confidenceNote === expected.confidenceNote &&
    readback.lockState === expected.lockState
  );
}

/**
 * Verifies signed-in Firebase user, verified email (`emailVerified` and token claim),
 * session stability across async token verification, and optional UID ownership match.
 */
export async function verifyForecastUserAuthorization(
  expectedOwnerUid?: string,
): Promise<ForecastUserAuthorizationResult> {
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
      message: 'Sign in with Google before accessing pre-release forecasts.',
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
          ? 'Signed out while verifying forecast session.'
          : 'Authenticated account changed while verifying forecast session.',
    };
  }

  if (!claimsVerified) {
    return {
      authorized: false,
      reason: 'unverified_email',
      message:
        'Verified email is required in Firebase ID token claims before managing forecasts.',
    };
  }

  if (
    expectedOwnerUid !== undefined &&
    expectedOwnerUid !== capturedUid
  ) {
    return {
      authorized: false,
      reason: 'ownership_mismatch',
      message:
        'Forecast operations are strictly scoped to the authenticated owner UID.',
    };
  }

  return {
    authorized: true,
    uid: capturedUid,
  };
}

/**
 * Creates a new `draft` forecast in `/pre_release_forecasts/{forecastId}` with
 * deterministic ID `{uid}__{indicatorId}__{referencePeriod}`.
 * Rejects duplicates without overwriting and confirms persistence via server readback.
 */
export async function createForecastDraft(
  input: CreateForecastDraftInput,
): Promise<ForecastMutationResult> {
  const authCheck = await verifyForecastUserAuthorization(input.ownerUid);
  if (!authCheck.authorized) {
    return lifecycleFailure(authCheck.reason, authCheck.message, null);
  }

  const ownerUid = authCheck.uid;
  const services = getFirebaseServices();
  if (!services) {
    return lifecycleFailure(
      'unconfigured',
      'Firebase services are unavailable.',
      null,
    );
  }

  const idAttempt = buildDeterministicForecastId(
    ownerUid,
    input.indicatorId,
    input.referencePeriod,
  );
  if (!idAttempt.ok) {
    return lifecycleFailure(
      mapBuilderErrorReason(idAttempt.error.code),
      idAttempt.error.message,
      null,
      { errorCode: idAttempt.error.code },
    );
  }

  const forecastId = idAttempt.data;
  const forecastRef = doc(
    services.db,
    PRE_RELEASE_FORECASTS_COLLECTION,
    forecastId,
  );
  const indicatorRef = doc(
    services.db,
    INDICATORS_COLLECTION,
    input.indicatorId,
  );

  let linkedReleaseSnapshot: ScheduledReleaseWindowSnapshot | null = null;
  try {
    const existingForecastsSnap = await getDocsFromServer(
      query(
        collection(services.db, PRE_RELEASE_FORECASTS_COLLECTION),
        where('ownerUid', '==', ownerUid),
      ),
    );
    if (existingForecastsSnap.docs.some((d) => d.id === forecastId)) {
      return lifecycleFailure(
        'duplicate_forecast',
        `Forecast "${forecastId}" already exists; edit the existing draft instead of overwriting.`,
        forecastId,
      );
    }

    const indicatorSnap = await getDocFromServer(indicatorRef);
    if (!indicatorSnap.exists()) {
      return lifecycleFailure(
        'validation_error',
        `Canonical indicator "${input.indicatorId}" does not exist in /indicators.`,
        forecastId,
      );
    }

    if (input.releaseId !== undefined && input.releaseId !== null) {
      if (!VALID_DOC_ID_PATTERN.test(input.releaseId)) {
        return lifecycleFailure(
          'validation_error',
          `Invalid releaseId "${String(input.releaseId)}".`,
          forecastId,
        );
      }

      const releaseRef = doc(
        services.db,
        ECONOMIC_RELEASES_COLLECTION,
        input.releaseId,
      );
      const releaseSnap = await getDocFromServer(releaseRef);
      if (!releaseSnap.exists()) {
        return lifecycleFailure(
          'release_not_found',
          `Economic release "${input.releaseId}" was not found on the server.`,
          forecastId,
        );
      }

      const parsedRelease = toScheduledReleaseWindowSnapshot(
        releaseSnap.data() as Record<string, unknown>,
        input.releaseId,
      );
      if (!parsedRelease) {
        return lifecycleFailure(
          'validation_error',
          `Economic release "${input.releaseId}" failed schema validation.`,
          forecastId,
        );
      }
      linkedReleaseSnapshot = parsedRelease;
    }
  } catch (error) {
    return classifyFirestoreLifecycleError(error, forecastId);
  }

  const built = buildDraftForecastCreatePayload(
    {
      ownerUid,
      indicatorId: input.indicatorId,
      referencePeriod: input.referencePeriod,
      releaseId: input.releaseId ?? null,
      forecastValue: input.forecastValue,
      forecastRangeLow: input.forecastRangeLow,
      forecastRangeHigh: input.forecastRangeHigh,
      economicBias: input.economicBias,
      usdDirectionPrediction: input.usdDirectionPrediction,
      usdPairScope: input.usdPairScope,
      confidenceNote: input.confidenceNote,
    },
    linkedReleaseSnapshot,
  );

  if (!built.ok) {
    return lifecycleFailure(
      mapBuilderErrorReason(built.error.code),
      built.error.message,
      forecastId,
      { errorCode: built.error.code },
    );
  }

  const { docPath, payload } = built.data;
  const firestoreDoc: FirestoreForecastWriteDoc = {
    id: payload.id,
    ownerUid: payload.ownerUid,
    indicatorId: payload.indicatorId,
    releaseId: payload.releaseId,
    referencePeriod: payload.referencePeriod,
    forecastValue: payload.forecastValue,
    forecastRangeLow: payload.forecastRangeLow,
    forecastRangeHigh: payload.forecastRangeHigh,
    economicBias: payload.economicBias,
    usdDirectionPrediction: payload.usdDirectionPrediction,
    usdPairScope: payload.usdPairScope,
    confidenceNote: payload.confidenceNote,
    lockState: 'draft',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    lockedAt: null,
  };

  try {
    await setDoc(forecastRef, firestoreDoc);
  } catch (error) {
    return classifyFirestoreLifecycleError(error, forecastId);
  }

  try {
    const readbackSnap = await getDocFromServer(forecastRef);
    if (!readbackSnap.exists()) {
      return lifecycleFailure(
        'verification_failed',
        `Server readback could not confirm created draft "${forecastId}".`,
        forecastId,
        { committed: 'unverified' },
      );
    }

    const readbackRaw = readbackSnap.data() as PreReleaseForecastDoc;
    const readbackDoc = normalizeForecastReadDoc(readbackRaw, forecastId);

    if (
      !doesReadbackMatchExpectedState(readbackDoc, {
        id: forecastId,
        ownerUid,
        indicatorId: payload.indicatorId,
        referencePeriod: payload.referencePeriod,
        releaseId: payload.releaseId,
        forecastValue: payload.forecastValue,
        forecastRangeLow: payload.forecastRangeLow,
        forecastRangeHigh: payload.forecastRangeHigh,
        economicBias: payload.economicBias,
        usdDirectionPrediction: payload.usdDirectionPrediction,
        usdPairScope: payload.usdPairScope,
        confidenceNote: payload.confidenceNote,
        lockState: 'draft',
      }) ||
      readbackDoc.lockedAt !== null
    ) {
      return lifecycleFailure(
        'verification_failed',
        `Server readback detected mismatched state on created draft "${forecastId}".`,
        forecastId,
        { committed: 'unverified' },
      );
    }

    return {
      ok: true,
      committed: true,
      verifiedByServerRead: true,
      forecastId,
      docPath,
      ownerUid,
      document: readbackDoc,
    };
  } catch (error) {
    return classifyFirestoreLifecycleError(error, forecastId, 'unverified');
  }
}

/**
 * Directly creates an immediately `locked` pre-release forecast linked to a
 * scheduled `/economic_releases/{releaseId}` document before `scheduledReleaseUtc`.
 * Enforces server-time `lockedAt` and verifies server readback invariants.
 */
export async function createLockedForecast(
  input: CreateLockedForecastInput,
): Promise<ForecastMutationResult> {
  const authCheck = await verifyForecastUserAuthorization(input.ownerUid);
  if (!authCheck.authorized) {
    return lifecycleFailure(authCheck.reason, authCheck.message, null);
  }

  const ownerUid = authCheck.uid;
  const services = getFirebaseServices();
  if (!services) {
    return lifecycleFailure(
      'unconfigured',
      'Firebase services are unavailable.',
      null,
    );
  }

  const idAttempt = buildDeterministicForecastId(
    ownerUid,
    input.indicatorId,
    input.referencePeriod,
  );
  if (!idAttempt.ok) {
    return lifecycleFailure(
      mapBuilderErrorReason(idAttempt.error.code),
      idAttempt.error.message,
      null,
      { errorCode: idAttempt.error.code },
    );
  }

  const forecastId = idAttempt.data;
  if (
    typeof input.releaseId !== 'string' ||
    !VALID_DOC_ID_PATTERN.test(input.releaseId)
  ) {
    return lifecycleFailure(
      'validation_error',
      'A valid releaseId is required to create a locked pre-release forecast.',
      forecastId,
    );
  }

  const forecastRef = doc(
    services.db,
    PRE_RELEASE_FORECASTS_COLLECTION,
    forecastId,
  );
  const indicatorRef = doc(
    services.db,
    INDICATORS_COLLECTION,
    input.indicatorId,
  );
  const releaseRef = doc(
    services.db,
    ECONOMIC_RELEASES_COLLECTION,
    input.releaseId,
  );

  let releaseSnapshot: ScheduledReleaseWindowSnapshot;
  try {
    const [existingForecastsSnap, indicatorSnap, releaseSnap] =
      await Promise.all([
        getDocsFromServer(
          query(
            collection(services.db, PRE_RELEASE_FORECASTS_COLLECTION),
            where('ownerUid', '==', ownerUid),
          ),
        ),
        getDocFromServer(indicatorRef),
        getDocFromServer(releaseRef),
      ]);

    if (existingForecastsSnap.docs.some((d) => d.id === forecastId)) {
      return lifecycleFailure(
        'duplicate_forecast',
        `Forecast "${forecastId}" already exists; duplicates cannot be overwritten.`,
        forecastId,
      );
    }

    if (!indicatorSnap.exists()) {
      return lifecycleFailure(
        'validation_error',
        `Canonical indicator "${input.indicatorId}" does not exist in /indicators.`,
        forecastId,
      );
    }

    if (!releaseSnap.exists()) {
      return lifecycleFailure(
        'release_not_found',
        `Scheduled economic release "${input.releaseId}" was not found on the server.`,
        forecastId,
      );
    }

    const parsedRelease = toScheduledReleaseWindowSnapshot(
      releaseSnap.data() as Record<string, unknown>,
      input.releaseId,
    );
    if (!parsedRelease) {
      return lifecycleFailure(
        'validation_error',
        `Economic release "${input.releaseId}" failed schema validation.`,
        forecastId,
      );
    }
    releaseSnapshot = parsedRelease;
  } catch (error) {
    return classifyFirestoreLifecycleError(error, forecastId);
  }

  const preCheckNowMs =
    input.referenceNowUtcMs !== undefined ? input.referenceNowUtcMs : Date.now();

  const built = buildLockedForecastCreatePayload(
    {
      ownerUid,
      indicatorId: input.indicatorId,
      referencePeriod: input.referencePeriod,
      releaseId: input.releaseId,
      forecastValue: input.forecastValue,
      forecastRangeLow: input.forecastRangeLow,
      forecastRangeHigh: input.forecastRangeHigh,
      economicBias: input.economicBias,
      usdDirectionPrediction: input.usdDirectionPrediction,
      usdPairScope: input.usdPairScope,
      confidenceNote: input.confidenceNote,
    },
    releaseSnapshot,
    preCheckNowMs,
  );

  if (!built.ok) {
    return lifecycleFailure(
      mapBuilderErrorReason(built.error.code),
      built.error.message,
      forecastId,
      { errorCode: built.error.code },
    );
  }

  const { docPath, payload } = built.data;
  const firestoreDoc: FirestoreForecastWriteDoc = {
    id: payload.id,
    ownerUid: payload.ownerUid,
    indicatorId: payload.indicatorId,
    releaseId: payload.releaseId,
    referencePeriod: payload.referencePeriod,
    forecastValue: payload.forecastValue,
    forecastRangeLow: payload.forecastRangeLow,
    forecastRangeHigh: payload.forecastRangeHigh,
    economicBias: payload.economicBias,
    usdDirectionPrediction: payload.usdDirectionPrediction,
    usdPairScope: payload.usdPairScope,
    confidenceNote: payload.confidenceNote,
    lockState: 'locked',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    lockedAt: serverTimestamp(),
  };

  try {
    await setDoc(forecastRef, firestoreDoc);
  } catch (error) {
    return classifyFirestoreLifecycleError(error, forecastId);
  }

  try {
    const readbackSnap = await getDocFromServer(forecastRef);
    if (!readbackSnap.exists()) {
      return lifecycleFailure(
        'verification_failed',
        `Server readback could not confirm locked forecast "${forecastId}".`,
        forecastId,
        { committed: 'unverified' },
      );
    }

    const readbackRaw = readbackSnap.data() as PreReleaseForecastDoc;
    const readbackDoc = normalizeForecastReadDoc(readbackRaw, forecastId);
    const lockedAtMs = timestampToMillis(readbackDoc.lockedAt);

    if (
      !doesReadbackMatchExpectedState(readbackDoc, {
        id: forecastId,
        ownerUid,
        indicatorId: payload.indicatorId,
        referencePeriod: payload.referencePeriod,
        releaseId: input.releaseId,
        forecastValue: payload.forecastValue,
        forecastRangeLow: payload.forecastRangeLow,
        forecastRangeHigh: payload.forecastRangeHigh,
        economicBias: payload.economicBias,
        usdDirectionPrediction: payload.usdDirectionPrediction,
        usdPairScope: payload.usdPairScope,
        confidenceNote: payload.confidenceNote,
        lockState: 'locked',
      }) ||
      lockedAtMs === null ||
      lockedAtMs >= releaseSnapshot.scheduledReleaseUtcMs
    ) {
      return lifecycleFailure(
        'verification_failed',
        `Server readback failed pre-release lock invariants on "${forecastId}".`,
        forecastId,
        { committed: 'unverified' },
      );
    }

    return {
      ok: true,
      committed: true,
      verifiedByServerRead: true,
      forecastId,
      docPath,
      ownerUid,
      document: readbackDoc,
    };
  } catch (error) {
    return classifyFirestoreLifecycleError(error, forecastId, 'unverified');
  }
}

/**
 * Updates editable prediction fields on an existing `draft` forecast belonging
 * to the authenticated user (`firestore.rules` update branch 1).
 * Blocks locked forecasts and immutable field mutations.
 */
export async function updateForecastDraft(
  input: UpdateForecastDraftInput,
): Promise<ForecastMutationResult> {
  if (
    typeof input.forecastId !== 'string' ||
    !VALID_DOC_ID_PATTERN.test(input.forecastId)
  ) {
    return lifecycleFailure(
      'validation_error',
      'Invalid forecastId format.',
      null,
    );
  }

  const authCheck = await verifyForecastUserAuthorization();
  if (!authCheck.authorized) {
    return lifecycleFailure(
      authCheck.reason,
      authCheck.message,
      input.forecastId,
    );
  }

  const ownerUid = authCheck.uid;
  const services = getFirebaseServices();
  if (!services) {
    return lifecycleFailure(
      'unconfigured',
      'Firebase services are unavailable.',
      input.forecastId,
    );
  }

  const forecastRef = doc(
    services.db,
    PRE_RELEASE_FORECASTS_COLLECTION,
    input.forecastId,
  );
  const ownerForecastsQuery = query(
    collection(services.db, PRE_RELEASE_FORECASTS_COLLECTION),
    where('ownerUid', '==', ownerUid),
  );

  let existingSnapshot: ExistingForecastSnapshot;
  try {
    const ownerForecastsSnap = await getDocsFromServer(ownerForecastsQuery);
    const matchedDoc = ownerForecastsSnap.docs.find(
      (d) => d.id === input.forecastId,
    );
    if (!matchedDoc) {
      return lifecycleFailure(
        'not_found',
        `Forecast "${input.forecastId}" does not exist on the server.`,
        input.forecastId,
      );
    }

    const parsed = toExistingForecastSnapshot(
      matchedDoc.data() as Record<string, unknown>,
      input.forecastId,
    );
    if (!parsed) {
      return lifecycleFailure(
        'validation_error',
        `Existing server forecast "${input.forecastId}" failed schema integrity validation.`,
        input.forecastId,
      );
    }
    existingSnapshot = parsed;
  } catch (error) {
    return classifyFirestoreLifecycleError(error, input.forecastId);
  }

  if (existingSnapshot.ownerUid !== ownerUid) {
    return lifecycleFailure(
      'ownership_mismatch',
      `Forecast "${input.forecastId}" belongs to another user and cannot be modified.`,
      input.forecastId,
    );
  }

  if (
    input.expectedUpdatedAtMs !== undefined &&
    existingSnapshot.updatedAtMs !== input.expectedUpdatedAtMs
  ) {
    return lifecycleFailure(
      'conflict',
      `Forecast "${input.forecastId}" changed on the server since last load. Refresh before editing.`,
      input.forecastId,
    );
  }

  const built = buildDraftForecastUpdatePayload(existingSnapshot, input.patch);
  if (!built.ok) {
    return lifecycleFailure(
      mapBuilderErrorReason(built.error.code),
      built.error.message,
      input.forecastId,
      { errorCode: built.error.code },
    );
  }

  const { docPath, patch } = built.data;
  const firestorePatch: FirestoreDraftEditWritePatch = {
    forecastValue: patch.forecastValue,
    forecastRangeLow: patch.forecastRangeLow,
    forecastRangeHigh: patch.forecastRangeHigh,
    economicBias: patch.economicBias,
    usdDirectionPrediction: patch.usdDirectionPrediction,
    usdPairScope: patch.usdPairScope,
    confidenceNote: patch.confidenceNote,
    updatedAt: serverTimestamp(),
  };

  if (
    Object.keys(firestorePatch).sort().join(',') !==
    [...FORECAST_DRAFT_EDIT_MUTATED_FIELDS].sort().join(',')
  ) {
    return lifecycleFailure(
      'validation_error',
      'Draft edit update keys diverged from permitted Firestore rule branch.',
      input.forecastId,
    );
  }

  try {
    await updateDoc(forecastRef, { ...firestorePatch });
  } catch (error) {
    return classifyFirestoreLifecycleError(error, input.forecastId);
  }

  try {
    const readbackSnap = await getDocFromServer(forecastRef);
    if (!readbackSnap.exists()) {
      return lifecycleFailure(
        'verification_failed',
        `Server readback could not confirm updated draft "${input.forecastId}".`,
        input.forecastId,
        { committed: 'unverified' },
      );
    }

    const readbackDoc = normalizeForecastReadDoc(
      readbackSnap.data() as PreReleaseForecastDoc,
      input.forecastId,
    );
    if (
      !doesReadbackMatchExpectedState(readbackDoc, {
        id: existingSnapshot.id,
        ownerUid,
        indicatorId: existingSnapshot.indicatorId,
        referencePeriod: existingSnapshot.referencePeriod,
        releaseId: existingSnapshot.releaseId,
        forecastValue: patch.forecastValue,
        forecastRangeLow: patch.forecastRangeLow,
        forecastRangeHigh: patch.forecastRangeHigh,
        economicBias: patch.economicBias,
        usdDirectionPrediction: patch.usdDirectionPrediction,
        usdPairScope: patch.usdPairScope,
        confidenceNote: patch.confidenceNote,
        lockState: 'draft',
      }) ||
      readbackDoc.lockedAt !== null
    ) {
      return lifecycleFailure(
        'verification_failed',
        `Server readback failed to verify updated draft fields on "${input.forecastId}".`,
        input.forecastId,
        { committed: 'unverified' },
      );
    }

    return {
      ok: true,
      committed: true,
      verifiedByServerRead: true,
      forecastId: input.forecastId,
      docPath,
      ownerUid,
      document: readbackDoc,
    };
  } catch (error) {
    return classifyFirestoreLifecycleError(
      error,
      input.forecastId,
      'unverified',
    );
  }
}

/**
 * One-time release linking on an unlinked `draft` forecast (`releaseId: null -> string`)
 * matching `firestore.rules` update branch 2.
 */
export async function linkForecastToScheduledRelease(
  input: LinkForecastReleaseInput,
): Promise<ForecastMutationResult> {
  if (
    typeof input.forecastId !== 'string' ||
    !VALID_DOC_ID_PATTERN.test(input.forecastId) ||
    typeof input.releaseId !== 'string' ||
    !VALID_DOC_ID_PATTERN.test(input.releaseId)
  ) {
    return lifecycleFailure(
      'validation_error',
      'Valid forecastId and releaseId are required to link a scheduled release.',
      typeof input.forecastId === 'string' ? input.forecastId : null,
    );
  }

  const authCheck = await verifyForecastUserAuthorization();
  if (!authCheck.authorized) {
    return lifecycleFailure(
      authCheck.reason,
      authCheck.message,
      input.forecastId,
    );
  }

  const ownerUid = authCheck.uid;
  const services = getFirebaseServices();
  if (!services) {
    return lifecycleFailure(
      'unconfigured',
      'Firebase services are unavailable.',
      input.forecastId,
    );
  }

  const forecastRef = doc(
    services.db,
    PRE_RELEASE_FORECASTS_COLLECTION,
    input.forecastId,
  );
  const ownerForecastsQuery = query(
    collection(services.db, PRE_RELEASE_FORECASTS_COLLECTION),
    where('ownerUid', '==', ownerUid),
  );
  const releaseRef = doc(
    services.db,
    ECONOMIC_RELEASES_COLLECTION,
    input.releaseId,
  );

  let existingSnapshot: ExistingForecastSnapshot;
  let releaseSnapshot: ScheduledReleaseWindowSnapshot;
  try {
    const [ownerForecastsSnap, releaseSnap] = await Promise.all([
      getDocsFromServer(ownerForecastsQuery),
      getDocFromServer(releaseRef),
    ]);

    const matchedForecastDoc = ownerForecastsSnap.docs.find(
      (d) => d.id === input.forecastId,
    );
    if (!matchedForecastDoc) {
      return lifecycleFailure(
        'not_found',
        `Forecast "${input.forecastId}" does not exist on the server.`,
        input.forecastId,
      );
    }

    const parsedForecast = toExistingForecastSnapshot(
      matchedForecastDoc.data() as Record<string, unknown>,
      input.forecastId,
    );
    if (!parsedForecast) {
      return lifecycleFailure(
        'validation_error',
        `Existing server forecast "${input.forecastId}" failed schema integrity validation.`,
        input.forecastId,
      );
    }
    existingSnapshot = parsedForecast;

    if (existingSnapshot.ownerUid !== ownerUid) {
      return lifecycleFailure(
        'ownership_mismatch',
        `Forecast "${input.forecastId}" belongs to another user and cannot be linked.`,
        input.forecastId,
      );
    }

    if (!releaseSnap.exists()) {
      return lifecycleFailure(
        'release_not_found',
        `Scheduled economic release "${input.releaseId}" was not found on the server.`,
        input.forecastId,
      );
    }

    const parsedRelease = toScheduledReleaseWindowSnapshot(
      releaseSnap.data() as Record<string, unknown>,
      input.releaseId,
    );
    if (!parsedRelease) {
      return lifecycleFailure(
        'validation_error',
        `Economic release "${input.releaseId}" failed schema validation.`,
        input.forecastId,
      );
    }
    releaseSnapshot = parsedRelease;
  } catch (error) {
    return classifyFirestoreLifecycleError(error, input.forecastId);
  }

  if (
    input.expectedUpdatedAtMs !== undefined &&
    existingSnapshot.updatedAtMs !== input.expectedUpdatedAtMs
  ) {
    return lifecycleFailure(
      'conflict',
      `Forecast "${input.forecastId}" changed on the server since last load. Refresh before linking.`,
      input.forecastId,
    );
  }

  const preCheckNowMs =
    input.referenceNowUtcMs !== undefined ? input.referenceNowUtcMs : Date.now();

  const built = buildDraftReleaseLinkPayload(
    existingSnapshot,
    releaseSnapshot,
    preCheckNowMs,
  );
  if (!built.ok) {
    return lifecycleFailure(
      mapBuilderErrorReason(built.error.code),
      built.error.message,
      input.forecastId,
      { errorCode: built.error.code },
    );
  }

  const { docPath, patch } = built.data;
  const firestorePatch: FirestoreReleaseLinkWritePatch = {
    releaseId: patch.releaseId,
    updatedAt: serverTimestamp(),
  };

  if (
    Object.keys(firestorePatch).sort().join(',') !==
    [...FORECAST_LINK_RELEASE_MUTATED_FIELDS].sort().join(',')
  ) {
    return lifecycleFailure(
      'validation_error',
      'Release link patch keys diverged from permitted Firestore rule branch.',
      input.forecastId,
    );
  }

  try {
    await updateDoc(forecastRef, { ...firestorePatch });
  } catch (error) {
    return classifyFirestoreLifecycleError(error, input.forecastId);
  }

  try {
    const readbackSnap = await getDocFromServer(forecastRef);
    if (!readbackSnap.exists()) {
      return lifecycleFailure(
        'verification_failed',
        `Server readback could not confirm linked release on "${input.forecastId}".`,
        input.forecastId,
        { committed: 'unverified' },
      );
    }

    const readbackDoc = normalizeForecastReadDoc(
      readbackSnap.data() as PreReleaseForecastDoc,
      input.forecastId,
    );
    if (
      !doesReadbackMatchExpectedState(readbackDoc, {
        id: existingSnapshot.id,
        ownerUid,
        indicatorId: existingSnapshot.indicatorId,
        referencePeriod: existingSnapshot.referencePeriod,
        releaseId: patch.releaseId,
        forecastValue: existingSnapshot.forecastValue,
        forecastRangeLow: existingSnapshot.forecastRangeLow,
        forecastRangeHigh: existingSnapshot.forecastRangeHigh,
        economicBias: existingSnapshot.economicBias,
        usdDirectionPrediction: existingSnapshot.usdDirectionPrediction,
        usdPairScope: existingSnapshot.usdPairScope,
        confidenceNote: existingSnapshot.confidenceNote,
        lockState: 'draft',
      }) ||
      readbackDoc.lockedAt !== null
    ) {
      return lifecycleFailure(
        'verification_failed',
        `Server readback failed release-link verification on "${input.forecastId}".`,
        input.forecastId,
        { committed: 'unverified' },
      );
    }

    return {
      ok: true,
      committed: true,
      verifiedByServerRead: true,
      forecastId: input.forecastId,
      docPath,
      ownerUid,
      document: readbackDoc,
    };
  } catch (error) {
    return classifyFirestoreLifecycleError(
      error,
      input.forecastId,
      'unverified',
    );
  }
}

/**
 * Irreversible one-way `draft -> locked` transition (`firestore.rules` update branch 3).
 * Enforces server-time `lockedAt` before `release.scheduledReleaseUtc` and never mutates `releaseId`
 * or prediction fields during the lock write.
 */
export async function lockPreReleaseForecast(
  input: LockPreReleaseForecastInput,
): Promise<ForecastMutationResult> {
  if (
    typeof input.forecastId !== 'string' ||
    !VALID_DOC_ID_PATTERN.test(input.forecastId)
  ) {
    return lifecycleFailure(
      'validation_error',
      'Invalid forecastId format.',
      null,
    );
  }

  const authCheck = await verifyForecastUserAuthorization();
  if (!authCheck.authorized) {
    return lifecycleFailure(
      authCheck.reason,
      authCheck.message,
      input.forecastId,
    );
  }

  const ownerUid = authCheck.uid;
  const services = getFirebaseServices();
  if (!services) {
    return lifecycleFailure(
      'unconfigured',
      'Firebase services are unavailable.',
      input.forecastId,
    );
  }

  const forecastRef = doc(
    services.db,
    PRE_RELEASE_FORECASTS_COLLECTION,
    input.forecastId,
  );
  const ownerForecastsQuery = query(
    collection(services.db, PRE_RELEASE_FORECASTS_COLLECTION),
    where('ownerUid', '==', ownerUid),
  );

  let existingSnapshot: ExistingForecastSnapshot;
  try {
    const ownerForecastsSnap = await getDocsFromServer(ownerForecastsQuery);
    const matchedDoc = ownerForecastsSnap.docs.find(
      (d) => d.id === input.forecastId,
    );
    if (!matchedDoc) {
      return lifecycleFailure(
        'not_found',
        `Forecast "${input.forecastId}" does not exist on the server.`,
        input.forecastId,
      );
    }

    const parsed = toExistingForecastSnapshot(
      matchedDoc.data() as Record<string, unknown>,
      input.forecastId,
    );
    if (!parsed) {
      return lifecycleFailure(
        'validation_error',
        `Existing server forecast "${input.forecastId}" failed schema integrity validation.`,
        input.forecastId,
      );
    }
    existingSnapshot = parsed;
  } catch (error) {
    return classifyFirestoreLifecycleError(error, input.forecastId);
  }

  if (existingSnapshot.ownerUid !== ownerUid) {
    return lifecycleFailure(
      'ownership_mismatch',
      `Forecast "${input.forecastId}" belongs to another user and cannot be locked.`,
      input.forecastId,
    );
  }

  if (existingSnapshot.lockState !== 'draft') {
    return lifecycleFailure(
      'already_locked',
      `Forecast "${input.forecastId}" is already permanently locked.`,
      input.forecastId,
    );
  }

  if (
    input.expectedUpdatedAtMs !== undefined &&
    existingSnapshot.updatedAtMs !== input.expectedUpdatedAtMs
  ) {
    return lifecycleFailure(
      'conflict',
      `Forecast "${input.forecastId}" changed on the server since last load. Refresh before locking.`,
      input.forecastId,
    );
  }

  if (
    input.expectedReleaseId !== undefined &&
    existingSnapshot.releaseId !== input.expectedReleaseId
  ) {
    return lifecycleFailure(
      'conflict',
      `Server release link ("${String(existingSnapshot.releaseId)}") does not match expectedReleaseId "${input.expectedReleaseId}".`,
      input.forecastId,
    );
  }

  if (!existingSnapshot.releaseId) {
    return lifecycleFailure(
      'validation_error',
      `Forecast "${input.forecastId}" must be linked to a scheduled release before locking.`,
      input.forecastId,
      { errorCode: 'INVALID_RELEASE_ID' },
    );
  }

  const releaseRef = doc(
    services.db,
    ECONOMIC_RELEASES_COLLECTION,
    existingSnapshot.releaseId,
  );

  let releaseSnapshot: ScheduledReleaseWindowSnapshot;
  try {
    const releaseSnap = await getDocFromServer(releaseRef);
    if (!releaseSnap.exists()) {
      return lifecycleFailure(
        'release_not_found',
        `Linked scheduled release "${existingSnapshot.releaseId}" was not found on the server.`,
        input.forecastId,
      );
    }

    const parsedRelease = toScheduledReleaseWindowSnapshot(
      releaseSnap.data() as Record<string, unknown>,
      existingSnapshot.releaseId,
    );
    if (!parsedRelease) {
      return lifecycleFailure(
        'validation_error',
        `Linked economic release "${existingSnapshot.releaseId}" failed schema validation.`,
        input.forecastId,
      );
    }
    releaseSnapshot = parsedRelease;
  } catch (error) {
    return classifyFirestoreLifecycleError(error, input.forecastId);
  }

  const preCheckNowMs =
    input.referenceNowUtcMs !== undefined ? input.referenceNowUtcMs : Date.now();

  const built = buildPreReleaseLockPatchPayload(
    existingSnapshot,
    releaseSnapshot,
    preCheckNowMs,
  );
  if (!built.ok) {
    return lifecycleFailure(
      mapBuilderErrorReason(built.error.code),
      built.error.message,
      input.forecastId,
      { errorCode: built.error.code },
    );
  }

  const { docPath } = built.data;
  const firestorePatch: FirestoreLockWritePatch = {
    lockState: 'locked',
    lockedAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  if (
    Object.keys(firestorePatch).sort().join(',') !==
    [...FORECAST_LOCK_MUTATED_FIELDS].sort().join(',')
  ) {
    return lifecycleFailure(
      'validation_error',
      'Lock transition keys diverged from permitted Firestore rule branch.',
      input.forecastId,
    );
  }

  try {
    await updateDoc(forecastRef, { ...firestorePatch });
  } catch (error) {
    return classifyFirestoreLifecycleError(error, input.forecastId);
  }

  try {
    const readbackSnap = await getDocFromServer(forecastRef);
    if (!readbackSnap.exists()) {
      return lifecycleFailure(
        'verification_failed',
        `Server readback could not confirm locked forecast "${input.forecastId}".`,
        input.forecastId,
        { committed: 'unverified' },
      );
    }

    const readbackDoc = normalizeForecastReadDoc(
      readbackSnap.data() as PreReleaseForecastDoc,
      input.forecastId,
    );
    const lockedAtMs = timestampToMillis(readbackDoc.lockedAt);

    if (
      !doesReadbackMatchExpectedState(readbackDoc, {
        id: existingSnapshot.id,
        ownerUid,
        indicatorId: existingSnapshot.indicatorId,
        referencePeriod: existingSnapshot.referencePeriod,
        releaseId: existingSnapshot.releaseId,
        forecastValue: existingSnapshot.forecastValue,
        forecastRangeLow: existingSnapshot.forecastRangeLow,
        forecastRangeHigh: existingSnapshot.forecastRangeHigh,
        economicBias: existingSnapshot.economicBias,
        usdDirectionPrediction: existingSnapshot.usdDirectionPrediction,
        usdPairScope: existingSnapshot.usdPairScope,
        confidenceNote: existingSnapshot.confidenceNote,
        lockState: 'locked',
      }) ||
      lockedAtMs === null ||
      lockedAtMs >= releaseSnapshot.scheduledReleaseUtcMs
    ) {
      return lifecycleFailure(
        'verification_failed',
        `Server readback failed pre-release lock verification on "${input.forecastId}".`,
        input.forecastId,
        { committed: 'unverified' },
      );
    }

    return {
      ok: true,
      committed: true,
      verifiedByServerRead: true,
      forecastId: input.forecastId,
      docPath,
      ownerUid,
      document: readbackDoc,
    };
  } catch (error) {
    return classifyFirestoreLifecycleError(
      error,
      input.forecastId,
      'unverified',
    );
  }
}

/**
 * Deletes a `draft` forecast belonging to the authenticated user.
 * Permanently blocks deletion of `locked` forecasts and confirms deletion via server readback.
 */
export async function deleteForecastDraft(
  input: DeleteForecastDraftInput,
): Promise<ForecastDeleteResult> {
  if (
    typeof input.forecastId !== 'string' ||
    !VALID_DOC_ID_PATTERN.test(input.forecastId)
  ) {
    return lifecycleFailure(
      'validation_error',
      'Invalid forecastId format.',
      null,
    );
  }

  const authCheck = await verifyForecastUserAuthorization();
  if (!authCheck.authorized) {
    return lifecycleFailure(
      authCheck.reason,
      authCheck.message,
      input.forecastId,
    );
  }

  const ownerUid = authCheck.uid;
  const services = getFirebaseServices();
  if (!services) {
    return lifecycleFailure(
      'unconfigured',
      'Firebase services are unavailable.',
      input.forecastId,
    );
  }

  const forecastRef = doc(
    services.db,
    PRE_RELEASE_FORECASTS_COLLECTION,
    input.forecastId,
  );
  const ownerForecastsQuery = query(
    collection(services.db, PRE_RELEASE_FORECASTS_COLLECTION),
    where('ownerUid', '==', ownerUid),
  );
  const docPath = `${PRE_RELEASE_FORECASTS_COLLECTION}/${input.forecastId}`;

  let existingSnapshot: ExistingForecastSnapshot;
  try {
    const ownerForecastsSnap = await getDocsFromServer(ownerForecastsQuery);
    const matchedDoc = ownerForecastsSnap.docs.find(
      (d) => d.id === input.forecastId,
    );
    if (!matchedDoc) {
      return lifecycleFailure(
        'not_found',
        `Forecast "${input.forecastId}" does not exist on the server.`,
        input.forecastId,
      );
    }

    const parsed = toExistingForecastSnapshot(
      matchedDoc.data() as Record<string, unknown>,
      input.forecastId,
    );
    if (!parsed) {
      return lifecycleFailure(
        'validation_error',
        `Existing server forecast "${input.forecastId}" failed schema integrity validation.`,
        input.forecastId,
      );
    }
    existingSnapshot = parsed;
  } catch (error) {
    return classifyFirestoreLifecycleError(error, input.forecastId);
  }

  if (existingSnapshot.ownerUid !== ownerUid) {
    return lifecycleFailure(
      'ownership_mismatch',
      `Forecast "${input.forecastId}" belongs to another user and cannot be deleted.`,
      input.forecastId,
    );
  }

  if (existingSnapshot.lockState !== 'draft') {
    return lifecycleFailure(
      'already_locked',
      `Forecast "${input.forecastId}" is locked; locked pre-release forecasts cannot be deleted.`,
      input.forecastId,
    );
  }

  if (
    input.expectedUpdatedAtMs !== undefined &&
    existingSnapshot.updatedAtMs !== input.expectedUpdatedAtMs
  ) {
    return lifecycleFailure(
      'conflict',
      `Forecast "${input.forecastId}" changed on the server since last load. Refresh before deleting.`,
      input.forecastId,
    );
  }

  try {
    await deleteDoc(forecastRef);
  } catch (error) {
    return classifyFirestoreLifecycleError(error, input.forecastId);
  }

  try {
    const verifySnap = await getDocsFromServer(ownerForecastsQuery);
    if (verifySnap.docs.some((d) => d.id === input.forecastId)) {
      return lifecycleFailure(
        'verification_failed',
        `Server readback detected that draft "${input.forecastId}" still exists after deletion.`,
        input.forecastId,
        { committed: 'unverified' },
      );
    }

    return {
      ok: true,
      committed: true,
      verifiedByServerRead: true,
      forecastId: input.forecastId,
      docPath,
      ownerUid,
    };
  } catch (error) {
    return classifyFirestoreLifecycleError(
      error,
      input.forecastId,
      'unverified',
    );
  }
}

/**
 * Fetches all `/pre_release_forecasts` owned by the authenticated verified user.
 * Uses single-field `where('ownerUid', '==', uid)` to satisfy Firestore rules
 * without requiring composite indexes, and applies optional in-memory filters.
 */
export async function fetchMyForecasts(
  options?: FetchMyForecastsOptions,
): Promise<ForecastListReadResult> {
  if (
    options?.indicatorId !== undefined &&
    !VALID_DOC_ID_PATTERN.test(options.indicatorId)
  ) {
    return {
      status: 'validation_error',
      data: null,
      message: 'Invalid indicatorId filter for /pre_release_forecasts query.',
    };
  }

  if (
    options?.releaseId !== undefined &&
    !VALID_DOC_ID_PATTERN.test(options.releaseId)
  ) {
    return {
      status: 'validation_error',
      data: null,
      message: 'Invalid releaseId filter for /pre_release_forecasts query.',
    };
  }

  if (
    options?.lockState !== undefined &&
    options.lockState !== 'draft' &&
    options.lockState !== 'locked'
  ) {
    return {
      status: 'validation_error',
      data: null,
      message: 'Invalid lockState filter for /pre_release_forecasts query.',
    };
  }

  const authCheck = await verifyForecastUserAuthorization();
  if (!authCheck.authorized) {
    const mappedStatus =
      authCheck.reason === 'ownership_mismatch'
        ? 'permission_denied'
        : authCheck.reason;
    return {
      status: mappedStatus,
      data: null,
      message: authCheck.message,
    };
  }

  const ownerUid = authCheck.uid;
  const services = getFirebaseServices();
  if (!services) {
    return {
      status: 'unconfigured',
      data: null,
      message: 'Firebase services are unavailable.',
    };
  }

  try {
    const snapshot = await getDocsFromServer(
      query(
        collection(services.db, PRE_RELEASE_FORECASTS_COLLECTION),
        where('ownerUid', '==', ownerUid),
      ),
    );

    const records = snapshot.docs
      .map((docSnap) =>
        normalizeForecastReadDoc(
          docSnap.data() as PreReleaseForecastDoc,
          docSnap.id,
        ),
      )
      .filter((item) => item.ownerUid === ownerUid)
      .filter((item) => {
        if (options?.indicatorId && item.indicatorId !== options.indicatorId) {
          return false;
        }
        if (options?.releaseId && item.releaseId !== options.releaseId) {
          return false;
        }
        if (options?.lockState && item.lockState !== options.lockState) {
          return false;
        }
        return true;
      })
      .sort((a, b) => {
        const bMs = timestampToMillis(b.updatedAt) ?? 0;
        const aMs = timestampToMillis(a.updatedAt) ?? 0;
        if (bMs !== aMs) {
          return bMs - aMs;
        }
        return a.id.localeCompare(b.id);
      });

    const fetchedAtIso = new Date().toISOString();
    if (records.length === 0) {
      return {
        status: 'empty',
        data: [],
        ownerUid,
        fetchedAtIso,
      };
    }

    return {
      status: 'ready',
      data: records,
      ownerUid,
      fetchedAtIso,
    };
  } catch (error) {
    const classified = classifyFirestoreLifecycleError(error, null);
    const mappedStatus =
      classified.reason === 'permission_denied'
        ? 'permission_denied'
        : classified.reason === 'firestore_unavailable'
          ? 'firestore_unavailable'
          : classified.reason === 'unauthenticated'
            ? 'unauthenticated'
            : 'firestore_error';
    return {
      status: mappedStatus,
      data: null,
      message: classified.message,
    };
  }
}

/**
 * Fetches a single `/pre_release_forecasts/{forecastId}` document from the server
 * and enforces that `ownerUid === currentUser.uid`.
 */
export async function fetchMyForecastById(
  forecastId: string,
): Promise<ForecastSingleReadResult> {
  if (typeof forecastId !== 'string' || !VALID_DOC_ID_PATTERN.test(forecastId)) {
    return {
      status: 'validation_error',
      data: null,
      message: 'Invalid forecastId format.',
    };
  }

  const authCheck = await verifyForecastUserAuthorization();
  if (!authCheck.authorized) {
    return {
      status:
        authCheck.reason === 'ownership_mismatch'
          ? 'ownership_mismatch'
          : authCheck.reason,
      data: null,
      message: authCheck.message,
    };
  }

  const ownerUid = authCheck.uid;
  const services = getFirebaseServices();
  if (!services) {
    return {
      status: 'unconfigured',
      data: null,
      message: 'Firebase services are unavailable.',
    };
  }

  try {
    const forecastRef = doc(
      services.db,
      PRE_RELEASE_FORECASTS_COLLECTION,
      forecastId,
    );
    const snap = await getDocFromServer(forecastRef);
    if (!snap.exists()) {
      return {
        status: 'not_found',
        data: null,
        message: `Forecast "${forecastId}" was not found.`,
      };
    }

    const record = normalizeForecastReadDoc(
      snap.data() as PreReleaseForecastDoc,
      forecastId,
    );
    if (record.ownerUid !== ownerUid) {
      return {
        status: 'ownership_mismatch',
        data: null,
        message: `Forecast "${forecastId}" does not belong to the authenticated user.`,
      };
    }

    return {
      status: 'ready',
      data: record,
      ownerUid,
    };
  } catch (error) {
    const classified = classifyFirestoreLifecycleError(error, forecastId);
    const mappedStatus =
      classified.reason === 'permission_denied'
        ? 'permission_denied'
        : classified.reason === 'firestore_unavailable'
          ? 'firestore_unavailable'
          : classified.reason === 'unauthenticated'
            ? 'unauthenticated'
            : 'firestore_error';
    return {
      status: mappedStatus,
      data: null,
      message: classified.message,
    };
  }
}
