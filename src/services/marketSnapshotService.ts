import {
  collection,
  doc,
  getDocFromServer,
  getDocsFromServer,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  type FieldValue,
} from 'firebase/firestore';
import {
  firebaseConfigStatus,
  getFirebaseServices,
  readCurrentUserAdminMarker,
} from '../lib/firebase';
import type {
  EconomicReleaseStatus,
  MarketSnapshotDoc,
  MarketSnapshotVerificationStatus,
} from '../types/macro';
import { normalizeNumericZero } from './adminReleasePayloadBuilder';
import {
  buildMarketSnapshotBackfillPayload,
  buildMarketSnapshotCreatePayload,
  MARKET_SNAPSHOT_PRICE_FIELDS,
  PERSONAL_MARKET_SNAPSHOTS_COLLECTION,
  SHARED_MARKET_SNAPSHOTS_COLLECTION,
  type BuildMarketSnapshotBackfillInput,
  type EvaluationBuilderErrorCode,
  type ExistingMarketSnapshotState,
  type MarketSnapshotPriceField,
  type SnapshotReleaseReference,
} from './evaluationPayloadBuilder';
import { preserveNullableNumber } from './firestoreMacroReadService';

/**
 * Stage 11 (Step E1-B): Firestore Market Snapshot Service.
 *
 * Security & data-integrity guarantees:
 * - Admin-only creation and backfill for `/shared_market_snapshots` (verified email
 *   + live `/admins/{uid}` marker + `confirmWrite === true`).
 * - Verified-owner-only creation and backfill for `/personal_market_snapshots`
 *   (`ownerUid === auth.uid` + verified email claims + `confirmWrite === true`).
 * - All payloads and backfills validated strictly via `evaluationPayloadBuilder.ts`.
 * - Authoritative server reads (`getDocFromServer` / `getDocsFromServer`) before mutations
 *   and for all list/single reads.
 * - Strictly enforces null-only horizon price backfills; existing non-null prices
 *   can never be overwritten or reverted to null.
 * - Uses `serverTimestamp()` for `collectedUtc`, `createdAt`, and `updatedAt`.
 * - Verifies every create and backfill write with server readback before reporting success.
 * - Never automatically retries failed, duplicate, permission-denied, or conflicted writes.
 */

export const ECONOMIC_RELEASES_COLLECTION = 'economic_releases' as const;
export {
  PERSONAL_MARKET_SNAPSHOTS_COLLECTION,
  SHARED_MARKET_SNAPSHOTS_COLLECTION,
};

const VALID_DOC_ID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;

export type MarketSnapshotFailureReason =
  | 'confirmation_required'
  | 'unconfigured'
  | 'unauthenticated'
  | 'unverified_email'
  | 'not_admin'
  | 'ownership_mismatch'
  | 'validation_error'
  | 'release_not_found'
  | 'duplicate_snapshot'
  | 'not_found'
  | 'immutable_price'
  | 'noop_backfill'
  | 'conflict'
  | 'permission_denied'
  | 'firestore_unavailable'
  | 'firestore_error'
  | 'verification_failed';

export interface MarketSnapshotFailure {
  ok: false;
  committed: false | 'unverified';
  reason: MarketSnapshotFailureReason;
  message: string;
  snapshotId: string | null;
  errorCode?: string;
}

export interface MarketSnapshotMutationSuccess {
  ok: true;
  committed: true;
  verifiedByServerRead: true;
  collection:
    | typeof SHARED_MARKET_SNAPSHOTS_COLLECTION
    | typeof PERSONAL_MARKET_SNAPSHOTS_COLLECTION;
  snapshotId: string;
  docPath: string;
  authorizedByUid: string;
  document: MarketSnapshotDoc;
}

export type MarketSnapshotMutationResult =
  | MarketSnapshotMutationSuccess
  | MarketSnapshotFailure;

export type SnapshotAdminAuthorizationResult =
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

export type SnapshotOwnerAuthorizationResult =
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

export interface CreateSharedMarketSnapshotInput {
  releaseId: string;
  indicatorId: string;
  pairSymbol: string;
  sourceName: string;
  sourceUrl: string;
  /** Optional explicit release UTC ms; defaults to server release sourcePublishedUtc ?? scheduledReleaseUtc */
  releaseTimestampUtcMs?: number;
  priceAtRelease?: number | null;
  priceAt15m?: number | null;
  priceAt30m?: number | null;
  priceAt1h?: number | null;
  priceAt4h?: number | null;
  confirmWrite: boolean;
}

export interface CreatePersonalMarketSnapshotInput {
  /** Optional explicit owner check; defaults to signed-in UID and rejects cross-user attempts */
  ownerUid?: string;
  releaseId: string;
  indicatorId: string;
  pairSymbol: string;
  sourceName: string;
  sourceUrl: string;
  /** Optional explicit release UTC ms; defaults to server release sourcePublishedUtc ?? scheduledReleaseUtc */
  releaseTimestampUtcMs?: number;
  priceAtRelease?: number | null;
  priceAt15m?: number | null;
  priceAt30m?: number | null;
  priceAt1h?: number | null;
  priceAt4h?: number | null;
  confirmWrite: boolean;
}

export interface BackfillSharedMarketSnapshotInput
  extends BuildMarketSnapshotBackfillInput {
  snapshotId: string;
  expectedUpdatedAtMs?: number;
  confirmWrite: boolean;
}

export interface BackfillPersonalMarketSnapshotInput
  extends BuildMarketSnapshotBackfillInput {
  snapshotId: string;
  /** Optional explicit owner check; rejects mismatches against signed-in UID */
  expectedOwnerUid?: string;
  expectedUpdatedAtMs?: number;
  confirmWrite: boolean;
}

export interface FetchMarketSnapshotsOptions {
  releaseId?: string;
  indicatorId?: string;
  pairSymbol?: string;
}

export type MarketSnapshotListReadResult =
  | {
      status: 'ready';
      data: MarketSnapshotDoc[];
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

export type MarketSnapshotSingleReadResult =
  | {
      status: 'ready';
      data: MarketSnapshotDoc;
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

interface FirestoreMarketSnapshotWriteDoc {
  id: string;
  ownerUid: string | null;
  releaseId: string;
  indicatorId: string;
  pairSymbol: string;
  verificationStatus: MarketSnapshotVerificationStatus;
  sourceName: string;
  sourceUrl: string;
  releaseTimestampUtc: Timestamp;
  collectedUtc: FieldValue;
  priceAtRelease: number | null;
  priceAt15m: number | null;
  priceAt30m: number | null;
  priceAt1h: number | null;
  priceAt4h: number | null;
  createdAt: FieldValue;
  updatedAt: FieldValue;
}

interface FirestoreMarketSnapshotBackfillPatch {
  priceAtRelease?: number;
  priceAt15m?: number;
  priceAt30m?: number;
  priceAt1h?: number;
  priceAt4h?: number;
  updatedAt: FieldValue;
}

function snapshotFailure(
  reason: MarketSnapshotFailureReason,
  message: string,
  snapshotId: string | null,
  options?: {
    committed?: false | 'unverified';
    errorCode?: string;
  },
): MarketSnapshotFailure {
  return {
    ok: false,
    committed: options?.committed ?? false,
    reason,
    message,
    snapshotId,
    ...(options?.errorCode !== undefined
      ? { errorCode: options.errorCode }
      : {}),
  };
}

function mapBuilderErrorToReason(
  code: EvaluationBuilderErrorCode,
): MarketSnapshotFailureReason {
  switch (code) {
    case 'IMMUTABLE_SNAPSHOT_PRICE':
      return 'immutable_price';
    case 'NO_BACKFILL_CHANGES':
      return 'noop_backfill';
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

function classifyFirestoreSnapshotError(
  error: unknown,
  snapshotId: string | null,
  committed: false | 'unverified' = false,
): MarketSnapshotFailure {
  const code = extractFirestoreErrorCode(error);
  const rawMessage = error instanceof Error ? error.message : String(error);

  if (
    code === 'permission-denied' ||
    rawMessage.includes('Missing or insufficient permissions') ||
    rawMessage.includes('PERMISSION_DENIED')
  ) {
    return snapshotFailure(
      'permission_denied',
      'Firestore denied access to market snapshots under security rules. No retry was attempted.',
      snapshotId,
      { committed, errorCode: code || 'permission-denied' },
    );
  }

  if (code === 'already-exists') {
    return snapshotFailure(
      'duplicate_snapshot',
      'Market snapshot document already exists on Firestore; overwrite was aborted.',
      snapshotId,
      { committed, errorCode: code },
    );
  }

  if (code === 'not-found') {
    return snapshotFailure(
      'not_found',
      'Target market snapshot document was not found on the server.',
      snapshotId,
      { committed, errorCode: code },
    );
  }

  if (code === 'failed-precondition' || code === 'aborted') {
    return snapshotFailure(
      'conflict',
      'Firestore aborted the market snapshot write due to a concurrent precondition conflict.',
      snapshotId,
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
    return snapshotFailure(
      'firestore_unavailable',
      'Firestore server is offline or unreachable; market snapshot operation could not be confirmed.',
      snapshotId,
      { committed, errorCode: code || 'unavailable' },
    );
  }

  if (code === 'unauthenticated') {
    return snapshotFailure(
      'unauthenticated',
      'Firebase authentication session is missing or expired.',
      snapshotId,
      { committed, errorCode: code },
    );
  }

  return snapshotFailure(
    committed === 'unverified' ? 'verification_failed' : 'firestore_error',
    committed === 'unverified'
      ? 'Market snapshot write completed on client, but server readback verification failed.'
      : 'Firestore rejected or failed to confirm the market snapshot operation.',
    snapshotId,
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

function hasMatchingDocumentId(raw: unknown, docId: string): boolean {
  return (
    typeof raw === 'object' &&
    raw !== null &&
    typeof (raw as { id?: unknown }).id === 'string' &&
    (raw as { id: string }).id === docId
  );
}

function toSnapshotReleaseReference(
  raw: Record<string, unknown>,
  docId: string,
): SnapshotReleaseReference | null {
  if (!hasMatchingDocumentId(raw, docId)) {
    return null;
  }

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

  if (typeof raw.indicatorId !== 'string') {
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

  return {
    id: raw.id as string,
    indicatorId: raw.indicatorId,
    scheduledReleaseUtcMs: scheduledMs,
    sourcePublishedUtcMs: sourcePublishedMs,
  };
}

function toExistingMarketSnapshotState(
  raw: Record<string, unknown>,
  docId: string,
): { state: ExistingMarketSnapshotState; updatedAtMs: number } | null {
  const releaseTsMs = timestampToMillis(raw.releaseTimestampUtc);
  const collectedTsMs = timestampToMillis(raw.collectedUtc);
  const createdAtMs = timestampToMillis(raw.createdAt);
  const updatedAtMs = timestampToMillis(raw.updatedAt);

  if (
    releaseTsMs === null ||
    collectedTsMs === null ||
    createdAtMs === null ||
    updatedAtMs === null
  ) {
    return null;
  }

  if (
    !hasMatchingDocumentId(raw, docId) ||
    typeof raw.releaseId !== 'string' ||
    typeof raw.indicatorId !== 'string' ||
    typeof raw.pairSymbol !== 'string' ||
    typeof raw.sourceName !== 'string' ||
    typeof raw.sourceUrl !== 'string' ||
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
    updatedAtMs,
    state: {
      id: raw.id as string,
      ownerUid: raw.ownerUid,
      releaseId: raw.releaseId,
      indicatorId: raw.indicatorId,
      pairSymbol: raw.pairSymbol,
      verificationStatus: raw.verificationStatus,
      sourceName: raw.sourceName,
      sourceUrl: raw.sourceUrl,
      releaseTimestampUtcMs: releaseTsMs,
      priceAtRelease: pRel.value,
      priceAt15m: p15m.value,
      priceAt30m: p30m.value,
      priceAt1h: p1h.value,
      priceAt4h: p4h.value,
    },
  };
}

function normalizeSnapshotReadDoc(raw: MarketSnapshotDoc): MarketSnapshotDoc {
  const normalizeSlot = (val: unknown): number | null => {
    const num = preserveNullableNumber(val);
    return num === null ? null : normalizeNumericZero(num);
  };

  return {
    ...raw,
    id: typeof raw.id === 'string' ? raw.id : '',
    ownerUid: typeof raw.ownerUid === 'string' ? raw.ownerUid : null,
    priceAtRelease: normalizeSlot(raw.priceAtRelease),
    priceAt15m: normalizeSlot(raw.priceAt15m),
    priceAt30m: normalizeSlot(raw.priceAt30m),
    priceAt1h: normalizeSlot(raw.priceAt1h),
    priceAt4h: normalizeSlot(raw.priceAt4h),
  };
}

function doesSnapshotReadbackMatch(
  readback: MarketSnapshotDoc,
  expected: {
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
  },
): boolean {
  const readbackReleaseTsMs = timestampToMillis(readback.releaseTimestampUtc);
  const collectedTsMs = timestampToMillis(readback.collectedUtc);
  const createdTsMs = timestampToMillis(readback.createdAt);
  const updatedTsMs = timestampToMillis(readback.updatedAt);

  if (
    readbackReleaseTsMs !== expected.releaseTimestampUtcMs ||
    collectedTsMs === null ||
    createdTsMs === null ||
    updatedTsMs === null
  ) {
    return false;
  }

  return (
    readback.id === expected.id &&
    readback.ownerUid === expected.ownerUid &&
    readback.releaseId === expected.releaseId &&
    readback.indicatorId === expected.indicatorId &&
    readback.pairSymbol === expected.pairSymbol &&
    readback.verificationStatus === expected.verificationStatus &&
    readback.sourceName === expected.sourceName &&
    readback.sourceUrl === expected.sourceUrl &&
    readback.priceAtRelease === expected.priceAtRelease &&
    readback.priceAt15m === expected.priceAt15m &&
    readback.priceAt30m === expected.priceAt30m &&
    readback.priceAt1h === expected.priceAt1h &&
    readback.priceAt4h === expected.priceAt4h
  );
}

/**
 * Verifies signed-in Firebase user, verified email claim, session stability,
 * and trusted `/admins/{uid}` server marker before Admin snapshot writes.
 */
export async function verifySnapshotAdminAuthorization(): Promise<SnapshotAdminAuthorizationResult> {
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
        'Authentication is required before managing shared verified market snapshots.',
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
          ? 'Signed out while verifying snapshot admin session.'
          : 'Authenticated account changed while verifying snapshot admin session.',
    };
  }

  if (!claimsVerified) {
    return {
      authorized: false,
      reason: 'unverified_email',
      message:
        'Verified email is required in Firebase ID token claims before writing shared market snapshots.',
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
          ? 'Signed out while verifying admin marker.'
          : 'Authenticated account changed while verifying admin marker.',
    };
  }

  if (adminMarker.status === 'admin') {
    return {
      authorized: true,
      uid: capturedUid,
    };
  }

  if (adminMarker.status === 'missing') {
    return {
      authorized: false,
      reason: 'not_admin',
      message:
        'Only recognized Admin accounts (/admins/{uid}) may create or backfill shared market snapshots.',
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
 * Verifies signed-in Firebase user, verified email claim, session stability,
 * and optional expected UID ownership match for personal snapshots / reads.
 */
export async function verifySnapshotOwnerAuthorization(
  expectedOwnerUid?: string,
): Promise<SnapshotOwnerAuthorizationResult> {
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
      message: 'Sign in with Google before accessing market snapshots.',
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
          ? 'Signed out while verifying snapshot session.'
          : 'Authenticated account changed while verifying snapshot session.',
    };
  }

  if (!claimsVerified) {
    return {
      authorized: false,
      reason: 'unverified_email',
      message:
        'Verified email is required in Firebase ID token claims before accessing market snapshots.',
    };
  }

  if (expectedOwnerUid !== undefined && expectedOwnerUid !== capturedUid) {
    return {
      authorized: false,
      reason: 'ownership_mismatch',
      message:
        'Personal market snapshot operations are strictly scoped to the authenticated owner UID.',
    };
  }

  return {
    authorized: true,
    uid: capturedUid,
  };
}

async function createSnapshotInternal(params: {
  target: 'shared' | 'personal';
  authorizedByUid: string;
  ownerUid: string | null;
  releaseId: string;
  indicatorId: string;
  pairSymbol: string;
  sourceName: string;
  sourceUrl: string;
  releaseTimestampUtcMs?: number;
  priceAtRelease?: number | null;
  priceAt15m?: number | null;
  priceAt30m?: number | null;
  priceAt1h?: number | null;
  priceAt4h?: number | null;
}): Promise<MarketSnapshotMutationResult> {
  const services = getFirebaseServices();
  if (!services) {
    return snapshotFailure(
      'unconfigured',
      'Firebase services are unavailable.',
      null,
    );
  }

  if (
    typeof params.releaseId !== 'string' ||
    !VALID_DOC_ID_PATTERN.test(params.releaseId)
  ) {
    return snapshotFailure(
      'validation_error',
      `Invalid releaseId "${String(params.releaseId)}".`,
      null,
    );
  }

  // Server check for referenced release first so we can verify existence & derive timestamp if omitted
  let releaseRefSnapshot: SnapshotReleaseReference;
  try {
    const releaseDocRef = doc(
      services.db,
      ECONOMIC_RELEASES_COLLECTION,
      params.releaseId,
    );
    const releaseSnap = await getDocFromServer(releaseDocRef);
    if (!releaseSnap.exists()) {
      return snapshotFailure(
        'release_not_found',
        `Economic release "${params.releaseId}" was not found on the server.`,
        null,
      );
    }

    const parsedRelease = toSnapshotReleaseReference(
      releaseSnap.data() as Record<string, unknown>,
      params.releaseId,
    );
    if (!parsedRelease) {
      return snapshotFailure(
        'validation_error',
        `Economic release "${params.releaseId}" failed server schema integrity check.`,
        null,
      );
    }
    releaseRefSnapshot = parsedRelease;
  } catch (error) {
    return classifyFirestoreSnapshotError(error, null);
  }

  const resolvedReleaseTsMs =
    params.releaseTimestampUtcMs ??
    releaseRefSnapshot.sourcePublishedUtcMs ??
    releaseRefSnapshot.scheduledReleaseUtcMs;

  const built = buildMarketSnapshotCreatePayload(
    {
      target: params.target,
      ownerUid: params.ownerUid,
      releaseId: params.releaseId,
      indicatorId: params.indicatorId,
      pairSymbol: params.pairSymbol,
      sourceName: params.sourceName,
      sourceUrl: params.sourceUrl,
      releaseTimestampUtcMs: resolvedReleaseTsMs,
      priceAtRelease: params.priceAtRelease,
      priceAt15m: params.priceAt15m,
      priceAt30m: params.priceAt30m,
      priceAt1h: params.priceAt1h,
      priceAt4h: params.priceAt4h,
    },
    releaseRefSnapshot,
  );

  if (!built.ok) {
    return snapshotFailure(
      mapBuilderErrorToReason(built.error.code),
      built.error.message,
      null,
      { errorCode: built.error.code },
    );
  }

  const { collection: targetCollection, snapshotId, docPath, payload } =
    built.data;
  const snapshotDocRef = doc(services.db, targetCollection, snapshotId);

  try {
    if (params.target === 'personal' && params.ownerUid !== null) {
      const existingPersonalSnap = await getDocsFromServer(
        query(
          collection(services.db, PERSONAL_MARKET_SNAPSHOTS_COLLECTION),
          where('ownerUid', '==', params.ownerUid),
        ),
      );
      if (existingPersonalSnap.docs.some((d) => d.id === snapshotId)) {
        return snapshotFailure(
          'duplicate_snapshot',
          `Market snapshot "${snapshotId}" already exists in /${targetCollection}; use null-only backfill instead of overwriting.`,
          snapshotId,
        );
      }
    } else {
      const existingSnap = await getDocFromServer(snapshotDocRef);
      if (existingSnap.exists()) {
        return snapshotFailure(
          'duplicate_snapshot',
          `Market snapshot "${snapshotId}" already exists in /${targetCollection}; use null-only backfill instead of overwriting.`,
          snapshotId,
        );
      }
    }
  } catch (error) {
    return classifyFirestoreSnapshotError(error, snapshotId);
  }

  const firestoreDoc: FirestoreMarketSnapshotWriteDoc = {
    id: payload.id,
    ownerUid: payload.ownerUid,
    releaseId: payload.releaseId,
    indicatorId: payload.indicatorId,
    pairSymbol: payload.pairSymbol,
    verificationStatus: payload.verificationStatus,
    sourceName: payload.sourceName,
    sourceUrl: payload.sourceUrl,
    releaseTimestampUtc: Timestamp.fromMillis(
      payload.releaseTimestampUtc.utcMs,
    ),
    collectedUtc: serverTimestamp(),
    priceAtRelease: payload.priceAtRelease,
    priceAt15m: payload.priceAt15m,
    priceAt30m: payload.priceAt30m,
    priceAt1h: payload.priceAt1h,
    priceAt4h: payload.priceAt4h,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  try {
    await setDoc(snapshotDocRef, firestoreDoc);
  } catch (error) {
    return classifyFirestoreSnapshotError(error, snapshotId);
  }

  try {
    const readbackSnap = await getDocFromServer(snapshotDocRef);
    if (!readbackSnap.exists()) {
      return snapshotFailure(
        'verification_failed',
        `Server readback could not confirm created snapshot "${snapshotId}".`,
        snapshotId,
        { committed: 'unverified' },
      );
    }

    const readbackDoc = normalizeSnapshotReadDoc(
      readbackSnap.data() as MarketSnapshotDoc,
    );

    if (
      !doesSnapshotReadbackMatch(readbackDoc, {
        id: payload.id,
        ownerUid: payload.ownerUid,
        releaseId: payload.releaseId,
        indicatorId: payload.indicatorId,
        pairSymbol: payload.pairSymbol,
        verificationStatus: payload.verificationStatus,
        sourceName: payload.sourceName,
        sourceUrl: payload.sourceUrl,
        releaseTimestampUtcMs: payload.releaseTimestampUtc.utcMs,
        priceAtRelease: payload.priceAtRelease,
        priceAt15m: payload.priceAt15m,
        priceAt30m: payload.priceAt30m,
        priceAt1h: payload.priceAt1h,
        priceAt4h: payload.priceAt4h,
      })
    ) {
      return snapshotFailure(
        'verification_failed',
        `Server readback detected mismatched persisted fields on snapshot "${snapshotId}".`,
        snapshotId,
        { committed: 'unverified' },
      );
    }

    return {
      ok: true,
      committed: true,
      verifiedByServerRead: true,
      collection: targetCollection,
      snapshotId,
      docPath,
      authorizedByUid: params.authorizedByUid,
      document: readbackDoc,
    };
  } catch (error) {
    return classifyFirestoreSnapshotError(error, snapshotId, 'unverified');
  }
}

async function backfillSnapshotInternal(params: {
  target: 'shared' | 'personal';
  authorizedByUid: string;
  snapshotId: string;
  expectedUpdatedAtMs?: number;
  backfillInput: BuildMarketSnapshotBackfillInput;
}): Promise<MarketSnapshotMutationResult> {
  const { target, authorizedByUid, snapshotId, expectedUpdatedAtMs, backfillInput } =
    params;

  if (!VALID_DOC_ID_PATTERN.test(snapshotId)) {
    return snapshotFailure(
      'validation_error',
      `Invalid snapshotId "${String(snapshotId)}".`,
      null,
    );
  }

  const services = getFirebaseServices();
  if (!services) {
    return snapshotFailure(
      'unconfigured',
      'Firebase services are unavailable.',
      snapshotId,
    );
  }

  const targetCollection =
    target === 'shared'
      ? SHARED_MARKET_SNAPSHOTS_COLLECTION
      : PERSONAL_MARKET_SNAPSHOTS_COLLECTION;
  const snapshotDocRef = doc(services.db, targetCollection, snapshotId);

  let existingState: ExistingMarketSnapshotState;
  let existingUpdatedAtMs: number;
  try {
    let rawExistingData: Record<string, unknown>;
    if (target === 'personal') {
      const ownerSnapshotsSnap = await getDocsFromServer(
        query(
          collection(services.db, PERSONAL_MARKET_SNAPSHOTS_COLLECTION),
          where('ownerUid', '==', authorizedByUid),
        ),
      );
      const matchedSnapshotDoc = ownerSnapshotsSnap.docs.find(
        (d) => d.id === snapshotId,
      );
      if (!matchedSnapshotDoc) {
        return snapshotFailure(
          'not_found',
          `Market snapshot "${snapshotId}" was not found in /${targetCollection}.`,
          snapshotId,
        );
      }
      rawExistingData = matchedSnapshotDoc.data() as Record<string, unknown>;
    } else {
      const existingSnap = await getDocFromServer(snapshotDocRef);
      if (!existingSnap.exists()) {
        return snapshotFailure(
          'not_found',
          `Market snapshot "${snapshotId}" was not found in /${targetCollection}.`,
          snapshotId,
        );
      }
      rawExistingData = existingSnap.data() as Record<string, unknown>;
    }

    const parsed = toExistingMarketSnapshotState(
      rawExistingData,
      snapshotId,
    );
    if (!parsed) {
      return snapshotFailure(
        'validation_error',
        `Existing server snapshot "${snapshotId}" failed schema integrity validation.`,
        snapshotId,
      );
    }
    existingState = parsed.state;
    existingUpdatedAtMs = parsed.updatedAtMs;
  } catch (error) {
    return classifyFirestoreSnapshotError(error, snapshotId);
  }

  if (target === 'shared') {
    if (
      existingState.verificationStatus !== 'admin_verified' ||
      existingState.ownerUid !== null
    ) {
      return snapshotFailure(
        'validation_error',
        `Shared snapshot "${snapshotId}" failed admin_verified ownership invariants.`,
        snapshotId,
      );
    }
  } else {
    if (existingState.ownerUid !== authorizedByUid) {
      return snapshotFailure(
        'ownership_mismatch',
        `Personal market snapshot "${snapshotId}" belongs to another user and cannot be modified.`,
        snapshotId,
      );
    }
    if (existingState.verificationStatus !== 'personal_unverified') {
      return snapshotFailure(
        'validation_error',
        `Personal snapshot "${snapshotId}" failed personal_unverified tier invariants.`,
        snapshotId,
      );
    }
  }

  if (
    expectedUpdatedAtMs !== undefined &&
    existingUpdatedAtMs !== expectedUpdatedAtMs
  ) {
    return snapshotFailure(
      'conflict',
      `Snapshot "${snapshotId}" changed on the server since last load. Refresh before backfilling.`,
      snapshotId,
    );
  }

  const built = buildMarketSnapshotBackfillPayload(existingState, backfillInput);
  if (!built.ok) {
    return snapshotFailure(
      mapBuilderErrorToReason(built.error.code),
      built.error.message,
      snapshotId,
      { errorCode: built.error.code },
    );
  }

  const { docPath, preservedPrices, patch } = built.data;
  const firestorePatch: FirestoreMarketSnapshotBackfillPatch = {
    updatedAt: serverTimestamp(),
  };

  for (const field of MARKET_SNAPSHOT_PRICE_FIELDS as readonly MarketSnapshotPriceField[]) {
    const val = patch[field];
    if (val !== undefined) {
      firestorePatch[field] = val;
    }
  }

  try {
    await updateDoc(snapshotDocRef, firestorePatch as unknown as Record<string, FieldValue | number>);
  } catch (error) {
    return classifyFirestoreSnapshotError(error, snapshotId);
  }

  try {
    const readbackSnap = await getDocFromServer(snapshotDocRef);
    if (!readbackSnap.exists()) {
      return snapshotFailure(
        'verification_failed',
        `Server readback could not locate snapshot "${snapshotId}" after backfill.`,
        snapshotId,
        { committed: 'unverified' },
      );
    }

    const readbackDoc = normalizeSnapshotReadDoc(
      readbackSnap.data() as MarketSnapshotDoc,
    );

    if (
      !doesSnapshotReadbackMatch(readbackDoc, {
        id: existingState.id,
        ownerUid: existingState.ownerUid,
        releaseId: existingState.releaseId,
        indicatorId: existingState.indicatorId,
        pairSymbol: existingState.pairSymbol,
        verificationStatus: existingState.verificationStatus,
        sourceName: existingState.sourceName,
        sourceUrl: existingState.sourceUrl,
        releaseTimestampUtcMs: existingState.releaseTimestampUtcMs,
        priceAtRelease: preservedPrices.priceAtRelease,
        priceAt15m: preservedPrices.priceAt15m,
        priceAt30m: preservedPrices.priceAt30m,
        priceAt1h: preservedPrices.priceAt1h,
        priceAt4h: preservedPrices.priceAt4h,
      })
    ) {
      return snapshotFailure(
        'verification_failed',
        `Server readback detected mismatched prices or metadata after backfill on "${snapshotId}".`,
        snapshotId,
        { committed: 'unverified' },
      );
    }

    return {
      ok: true,
      committed: true,
      verifiedByServerRead: true,
      collection: targetCollection,
      snapshotId,
      docPath,
      authorizedByUid,
      document: readbackDoc,
    };
  } catch (error) {
    return classifyFirestoreSnapshotError(error, snapshotId, 'unverified');
  }
}

/**
 * Admin-only creation of a shared verified market snapshot in `/shared_market_snapshots`.
 * Requires `confirmWrite === true`, verified email, and `/admins/{uid}` marker.
 */
export async function createSharedMarketSnapshot(
  input: CreateSharedMarketSnapshotInput,
): Promise<MarketSnapshotMutationResult> {
  if (input.confirmWrite !== true) {
    return snapshotFailure(
      'confirmation_required',
      'Explicit confirmWrite === true is required before creating a shared market snapshot.',
      null,
    );
  }

  const authCheck = await verifySnapshotAdminAuthorization();
  if (!authCheck.authorized) {
    return snapshotFailure(authCheck.reason, authCheck.message, null);
  }

  return createSnapshotInternal({
    target: 'shared',
    authorizedByUid: authCheck.uid,
    ownerUid: null,
    releaseId: input.releaseId,
    indicatorId: input.indicatorId,
    pairSymbol: input.pairSymbol,
    sourceName: input.sourceName,
    sourceUrl: input.sourceUrl,
    releaseTimestampUtcMs: input.releaseTimestampUtcMs,
    priceAtRelease: input.priceAtRelease,
    priceAt15m: input.priceAt15m,
    priceAt30m: input.priceAt30m,
    priceAt1h: input.priceAt1h,
    priceAt4h: input.priceAt4h,
  });
}

/**
 * Admin-only null-only horizon backfill of an existing `/shared_market_snapshots/{snapshotId}`
 * document. Preserves existing non-null prices and verifies with server readback.
 */
export async function backfillSharedMarketSnapshot(
  input: BackfillSharedMarketSnapshotInput,
): Promise<MarketSnapshotMutationResult> {
  if (input.confirmWrite !== true) {
    return snapshotFailure(
      'confirmation_required',
      'Explicit confirmWrite === true is required before backfilling a shared market snapshot.',
      input.snapshotId ?? null,
    );
  }

  const authCheck = await verifySnapshotAdminAuthorization();
  if (!authCheck.authorized) {
    return snapshotFailure(
      authCheck.reason,
      authCheck.message,
      input.snapshotId ?? null,
    );
  }

  return backfillSnapshotInternal({
    target: 'shared',
    authorizedByUid: authCheck.uid,
    snapshotId: input.snapshotId,
    expectedUpdatedAtMs: input.expectedUpdatedAtMs,
    backfillInput: {
      id: input.id,
      ownerUid: input.ownerUid,
      releaseId: input.releaseId,
      indicatorId: input.indicatorId,
      pairSymbol: input.pairSymbol,
      verificationStatus: input.verificationStatus,
      priceAtRelease: input.priceAtRelease,
      priceAt15m: input.priceAt15m,
      priceAt30m: input.priceAt30m,
      priceAt1h: input.priceAt1h,
      priceAt4h: input.priceAt4h,
    },
  });
}

/**
 * Verified-owner-only creation of a personal unverified market snapshot in
 * `/personal_market_snapshots`. Requires `confirmWrite === true`.
 */
export async function createPersonalMarketSnapshot(
  input: CreatePersonalMarketSnapshotInput,
): Promise<MarketSnapshotMutationResult> {
  if (input.confirmWrite !== true) {
    return snapshotFailure(
      'confirmation_required',
      'Explicit confirmWrite === true is required before creating a personal market snapshot.',
      null,
    );
  }

  const authCheck = await verifySnapshotOwnerAuthorization(input.ownerUid);
  if (!authCheck.authorized) {
    return snapshotFailure(authCheck.reason, authCheck.message, null);
  }

  return createSnapshotInternal({
    target: 'personal',
    authorizedByUid: authCheck.uid,
    ownerUid: authCheck.uid,
    releaseId: input.releaseId,
    indicatorId: input.indicatorId,
    pairSymbol: input.pairSymbol,
    sourceName: input.sourceName,
    sourceUrl: input.sourceUrl,
    releaseTimestampUtcMs: input.releaseTimestampUtcMs,
    priceAtRelease: input.priceAtRelease,
    priceAt15m: input.priceAt15m,
    priceAt30m: input.priceAt30m,
    priceAt1h: input.priceAt1h,
    priceAt4h: input.priceAt4h,
  });
}

/**
 * Verified-owner-only null-only horizon backfill of an existing
 * `/personal_market_snapshots/{snapshotId}` document.
 */
export async function backfillPersonalMarketSnapshot(
  input: BackfillPersonalMarketSnapshotInput,
): Promise<MarketSnapshotMutationResult> {
  if (input.confirmWrite !== true) {
    return snapshotFailure(
      'confirmation_required',
      'Explicit confirmWrite === true is required before backfilling a personal market snapshot.',
      input.snapshotId ?? null,
    );
  }

  const authCheck = await verifySnapshotOwnerAuthorization(
    input.expectedOwnerUid,
  );
  if (!authCheck.authorized) {
    return snapshotFailure(
      authCheck.reason,
      authCheck.message,
      input.snapshotId ?? null,
    );
  }

  return backfillSnapshotInternal({
    target: 'personal',
    authorizedByUid: authCheck.uid,
    snapshotId: input.snapshotId,
    expectedUpdatedAtMs: input.expectedUpdatedAtMs,
    backfillInput: {
      id: input.id,
      ownerUid: input.ownerUid,
      releaseId: input.releaseId,
      indicatorId: input.indicatorId,
      pairSymbol: input.pairSymbol,
      verificationStatus: input.verificationStatus,
      priceAtRelease: input.priceAtRelease,
      priceAt15m: input.priceAt15m,
      priceAt30m: input.priceAt30m,
      priceAt1h: input.priceAt1h,
      priceAt4h: input.priceAt4h,
    },
  });
}

function validateSnapshotQueryFilters(
  options?: FetchMarketSnapshotsOptions,
): string | null {
  if (
    options?.releaseId !== undefined &&
    !VALID_DOC_ID_PATTERN.test(options.releaseId)
  ) {
    return 'Invalid releaseId filter for market snapshots query.';
  }
  if (
    options?.indicatorId !== undefined &&
    !VALID_DOC_ID_PATTERN.test(options.indicatorId)
  ) {
    return 'Invalid indicatorId filter for market snapshots query.';
  }
  if (options?.pairSymbol !== undefined && typeof options.pairSymbol !== 'string') {
    return 'Invalid pairSymbol filter for market snapshots query.';
  }
  return null;
}

function mapSnapshotReadFailureStatus(
  reason: MarketSnapshotFailureReason,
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
 * Fetches `/shared_market_snapshots` directly from the Firestore server (`getDocsFromServer`).
 * Available to all verified signed-in users per `firestore.rules`.
 */
export async function fetchSharedMarketSnapshots(
  options?: FetchMarketSnapshotsOptions,
): Promise<MarketSnapshotListReadResult> {
  const filterErr = validateSnapshotQueryFilters(options);
  if (filterErr) {
    return { status: 'validation_error', data: null, message: filterErr };
  }

  const authCheck = await verifySnapshotOwnerAuthorization();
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
    const normalizedPair = options?.pairSymbol
      ? options.pairSymbol.trim().toUpperCase().replace(/[^A-Z0-9]/g, '')
      : undefined;

    const snap = await getDocsFromServer(
      collection(services.db, SHARED_MARKET_SNAPSHOTS_COLLECTION),
    );
    const records = snap.docs
      .filter((d) => hasMatchingDocumentId(d.data(), d.id))
      .map((d) => normalizeSnapshotReadDoc(d.data() as MarketSnapshotDoc))
      .filter(
        (item) =>
          item.verificationStatus === 'admin_verified' && item.ownerUid === null,
      )
      .filter((item) => {
        if (options?.releaseId && item.releaseId !== options.releaseId) {
          return false;
        }
        if (options?.indicatorId && item.indicatorId !== options.indicatorId) {
          return false;
        }
        if (normalizedPair && item.pairSymbol !== normalizedPair) {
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
    const classified = classifyFirestoreSnapshotError(error, null);
    return {
      status: mapSnapshotReadFailureStatus(classified.reason),
      data: null,
      message: classified.message,
    };
  }
}

/**
 * Fetches `/personal_market_snapshots` owned by the authenticated verified user
 * directly from the Firestore server (`where('ownerUid', '==', uid)` + `getDocsFromServer`).
 */
export async function fetchPersonalMarketSnapshots(
  options?: FetchMarketSnapshotsOptions,
): Promise<MarketSnapshotListReadResult> {
  const filterErr = validateSnapshotQueryFilters(options);
  if (filterErr) {
    return { status: 'validation_error', data: null, message: filterErr };
  }

  const authCheck = await verifySnapshotOwnerAuthorization();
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
    const normalizedPair = options?.pairSymbol
      ? options.pairSymbol.trim().toUpperCase().replace(/[^A-Z0-9]/g, '')
      : undefined;

    const snap = await getDocsFromServer(
      query(
        collection(services.db, PERSONAL_MARKET_SNAPSHOTS_COLLECTION),
        where('ownerUid', '==', ownerUid),
      ),
    );
    const records = snap.docs
      .filter((d) => hasMatchingDocumentId(d.data(), d.id))
      .map((d) => normalizeSnapshotReadDoc(d.data() as MarketSnapshotDoc))
      .filter(
        (item) =>
          item.ownerUid === ownerUid &&
          item.verificationStatus === 'personal_unverified',
      )
      .filter((item) => {
        if (options?.releaseId && item.releaseId !== options.releaseId) {
          return false;
        }
        if (options?.indicatorId && item.indicatorId !== options.indicatorId) {
          return false;
        }
        if (normalizedPair && item.pairSymbol !== normalizedPair) {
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
    const classified = classifyFirestoreSnapshotError(error, null);
    return {
      status: mapSnapshotReadFailureStatus(classified.reason),
      data: null,
      message: classified.message,
    };
  }
}

/**
 * Fetches a single shared or personal market snapshot from the server (`getDocFromServer`).
 */
export async function fetchMarketSnapshotById(
  target: 'shared' | 'personal',
  snapshotId: string,
): Promise<MarketSnapshotSingleReadResult> {
  if (typeof snapshotId !== 'string' || !VALID_DOC_ID_PATTERN.test(snapshotId)) {
    return {
      status: 'validation_error',
      data: null,
      message: 'Invalid snapshotId format.',
    };
  }

  const authCheck = await verifySnapshotOwnerAuthorization();
  if (!authCheck.authorized) {
    return {
      status: authCheck.reason,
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

  const targetCollection =
    target === 'shared'
      ? SHARED_MARKET_SNAPSHOTS_COLLECTION
      : PERSONAL_MARKET_SNAPSHOTS_COLLECTION;

  try {
    const ref = doc(services.db, targetCollection, snapshotId);
    const snap = await getDocFromServer(ref);
    if (!snap.exists()) {
      return {
        status: 'not_found',
        data: null,
        message: `Market snapshot "${snapshotId}" was not found in /${targetCollection}.`,
      };
    }

    const rawSnapshot = snap.data() as MarketSnapshotDoc;
    if (!hasMatchingDocumentId(rawSnapshot, snapshotId)) {
      return {
        status: 'validation_error',
        data: null,
        message: `Market snapshot "${snapshotId}" has a missing or mismatched document id field.`,
      };
    }

    const record = normalizeSnapshotReadDoc(rawSnapshot);

    if (target === 'personal' && record.ownerUid !== authCheck.uid) {
      return {
        status: 'ownership_mismatch',
        data: null,
        message: `Personal market snapshot "${snapshotId}" does not belong to the authenticated user.`,
      };
    }

    if (target === 'shared' && record.ownerUid !== null) {
      return {
        status: 'validation_error',
        data: null,
        message: `Shared market snapshot "${snapshotId}" has unexpected non-null ownerUid.`,
      };
    }

    return {
      status: 'ready',
      data: record,
    };
  } catch (error) {
    const classified = classifyFirestoreSnapshotError(error, snapshotId);
    return {
      status: mapSnapshotReadFailureStatus(classified.reason),
      data: null,
      message: classified.message,
    };
  }
}
