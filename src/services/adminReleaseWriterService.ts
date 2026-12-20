import {
  doc,
  getDocFromServer,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  writeBatch,
  type FieldValue,
} from 'firebase/firestore';
import {
  firebaseConfigStatus,
  getFirebaseServices,
  readCurrentUserAdminMarker,
} from '../lib/firebase';
import type {
  EconomicReleaseDoc,
  EconomicReleaseStatus,
  ReleaseRevisionDoc,
} from '../types/macro';
import {
  buildCanonicalReleaseId,
  buildInitialPublicationPayload,
  buildMissingReleasePayload,
  buildOfficialRevisionPayloads,
  buildScheduledReleasePayload,
  INITIAL_PUBLICATION_MUTATED_FIELDS,
  MISSING_TRANSITION_MUTATED_FIELDS,
  normalizeNumericZero,
  REVISION_PARENT_MUTATED_FIELDS,
  type ExistingReleaseSnapshot,
  type PayloadBuilderErrorCode,
} from './adminReleasePayloadBuilder';
import { clearMacroReadSessionCache } from './firestoreMacroReadService';
import type { OfficialReleasePrefillResult } from './officialReleasePrefillAdapter';
import type {
  DstDisambiguationPolicy,
  EasternWallClockComponents,
} from './releaseTimezoneService';

/**
 * Stage 11 (Stage C2-B): Admin-Only Firestore Economic Release Writer Service.
 *
 * Security & write-safety guarantees:
 * - Requires authenticated Firebase user + verified email in live ID token claims
 *   + verified `/admins/{uid}` server marker + explicit `confirmWrite === true`.
 * - Never trusts any client-supplied role flag and never modifies `firestore.rules`.
 * - Reads authoritative server state (`getDocFromServer`) before every write.
 * - Uses `serverTimestamp()` for server-controlled timestamps (`createdAt`, `updatedAt`,
 *   `collectedUtc`) and never uses client clocks as proof of official publication time.
 * - Uses Stage C2-A pure builders (`adminReleasePayloadBuilder.ts`) and prefill adapter
 *   (`officialReleasePrefillAdapter.ts`).
 * - Preserves numeric zero (`0`), never converts `null` / `missing` to `0`, and keeps
 *   `scheduledReleaseUtc` strictly immutable across all updates.
 * - Commits parent update and `rev-{n}` revision creation atomically in one `writeBatch`,
 *   enforcing create-only non-overwrite semantics via server pre-check AND
 *   `firestore.rules` (`allow update, delete: if false` on `/revisions/{revisionId}`).
 * - Never retries failed, duplicate, permission-denied, or stale writes automatically.
 * - Verifies committed documents with server readback before invalidating session cache
 *   (`clearMacroReadSessionCache()`) and reporting success.
 */

export const ECONOMIC_RELEASES_COLLECTION = 'economic_releases' as const;
export const INDICATORS_COLLECTION = 'indicators' as const;
export const REVISIONS_SUBCOLLECTION = 'revisions' as const;

export type AdminReleaseWriteFailureReason =
  | 'confirmation_required'
  | 'unconfigured'
  | 'unauthenticated'
  | 'unverified_email'
  | 'not_admin'
  | 'validation_error'
  | 'duplicate_release'
  | 'release_not_found'
  | 'invalid_state_transition'
  | 'duplicate_revision'
  | 'stale_revision'
  | 'noop_revision'
  | 'permission_denied'
  | 'firestore_unavailable'
  | 'firestore_error'
  | 'verification_failed';

export interface AdminReleaseWriteFailure {
  ok: false;
  committed: false | 'unverified';
  reason: AdminReleaseWriteFailureReason;
  message: string;
  releaseId: string | null;
  revisionId?: string | null;
  errorCode?: string;
}

export interface CreateScheduledReleaseInput {
  indicatorId: string;
  referencePeriod: string;
  easternReleaseTime?: string | EasternWallClockComponents;
  disambiguation?: DstDisambiguationPolicy;
  scheduledReleaseUtcMs?: number;
  confirmWrite: boolean;
}

export interface CreateScheduledReleaseSuccess {
  ok: true;
  committed: true;
  verifiedByServerRead: true;
  releaseId: string;
  docPath: string;
  authorizedByUid: string;
  document: EconomicReleaseDoc;
}

export type CreateScheduledReleaseResult =
  | CreateScheduledReleaseSuccess
  | AdminReleaseWriteFailure;

export interface PublishInitialReleaseInput {
  indicatorId: string;
  referencePeriod: string;
  actualValue: number;
  sourcePublishedUtcMs: number;
  sourceUrl: string;
  scheduledReleaseUtcMsAttempt?: number;
  confirmWrite: boolean;
}

export interface PublishInitialReleaseFromPrefillInput {
  prefillResult: OfficialReleasePrefillResult;
  sourcePublishedUtcMs: number;
  scheduledReleaseUtcMsAttempt?: number;
  confirmWrite: boolean;
}

export interface PublishInitialReleaseSuccess {
  ok: true;
  committed: true;
  verifiedByServerRead: true;
  releaseId: string;
  docPath: string;
  authorizedByUid: string;
  document: EconomicReleaseDoc;
}

export type PublishInitialReleaseResult =
  | PublishInitialReleaseSuccess
  | AdminReleaseWriteFailure;

export interface MarkReleaseMissingInput {
  indicatorId: string;
  referencePeriod: string;
  scheduledReleaseUtcMsAttempt?: number;
  confirmWrite: boolean;
}

export interface MarkReleaseMissingSuccess {
  ok: true;
  committed: true;
  verifiedByServerRead: true;
  releaseId: string;
  docPath: string;
  authorizedByUid: string;
  document: EconomicReleaseDoc;
}

export type MarkReleaseMissingResult =
  | MarkReleaseMissingSuccess
  | AdminReleaseWriteFailure;

export interface RecordOfficialRevisionInput {
  indicatorId: string;
  referencePeriod: string;
  newValue: number;
  sourcePublishedUtcMs: number;
  sourceUrl: string;
  revisionNote?: string | null;
  /** Optional optimistic check matching server existing.revisionNumber */
  expectedCurrentRevisionNumber?: number;
  /** Optional explicit check matching next revisionNumber */
  expectedNextRevisionNumber?: number;
  scheduledReleaseUtcMsAttempt?: number;
  confirmWrite: boolean;
}

export interface RecordOfficialRevisionSuccess {
  ok: true;
  committed: true;
  verifiedByServerRead: true;
  releaseId: string;
  revisionId: string;
  parentDocPath: string;
  revisionDocPath: string;
  authorizedByUid: string;
  parentDocument: EconomicReleaseDoc;
  revisionDocument: ReleaseRevisionDoc;
}

export type RecordOfficialRevisionResult =
  | RecordOfficialRevisionSuccess
  | AdminReleaseWriteFailure;

export type AdminReleaseWriteAuthorizationResult =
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
        | 'permission_denied'
        | 'firestore_unavailable'
        | 'firestore_error';
      message: string;
    };

interface FirestoreScheduledReleaseWriteDoc {
  id: string;
  indicatorId: string;
  indicatorCode: string;
  referencePeriod: string;
  scheduledReleaseUtc: Timestamp;
  sourcePublishedUtc: null;
  collectedUtc: null;
  actualValue: null;
  revisedFromValue: null;
  revisionNumber: 0;
  latestRevisionId: null;
  unitLabel: string;
  releaseStatus: 'scheduled';
  sourceUrl: null;
  createdAt: FieldValue;
  updatedAt: FieldValue;
}

interface FirestoreInitialPublishUpdateDoc {
  actualValue: number;
  sourcePublishedUtc: Timestamp;
  collectedUtc: FieldValue;
  releaseStatus: 'released';
  sourceUrl: string;
  updatedAt: FieldValue;
}

interface FirestoreMissingUpdateDoc {
  releaseStatus: 'missing';
  collectedUtc: FieldValue;
  updatedAt: FieldValue;
}

interface FirestoreRevisionParentUpdateDoc {
  actualValue: number;
  revisedFromValue: number;
  revisionNumber: number;
  latestRevisionId: string;
  sourcePublishedUtc: Timestamp;
  collectedUtc: FieldValue;
  releaseStatus: 'revised';
  sourceUrl: string;
  updatedAt: FieldValue;
}

interface FirestoreReleaseRevisionCreateDoc {
  id: string;
  releaseId: string;
  indicatorId: string;
  revisionNumber: number;
  previousValue: number;
  newValue: number;
  sourcePublishedUtc: Timestamp;
  collectedUtc: FieldValue;
  sourceUrl: string;
  revisionNote: string | null;
  createdAt: FieldValue;
}

function writeFailure(
  reason: AdminReleaseWriteFailureReason,
  message: string,
  releaseId: string | null,
  options?: {
    committed?: false | 'unverified';
    revisionId?: string | null;
    errorCode?: string;
  },
): AdminReleaseWriteFailure {
  return {
    ok: false,
    committed: options?.committed ?? false,
    reason,
    message,
    releaseId,
    ...(options?.revisionId !== undefined
      ? { revisionId: options.revisionId }
      : {}),
    ...(options?.errorCode !== undefined
      ? { errorCode: options.errorCode }
      : {}),
  };
}

function mapPayloadBuilderErrorReason(
  code: PayloadBuilderErrorCode,
): AdminReleaseWriteFailureReason {
  switch (code) {
    case 'INVALID_STATE_TRANSITION':
      return 'invalid_state_transition';
    case 'NO_VALUE_CHANGE':
      return 'noop_revision';
    case 'REVISION_SEQUENCE_MISMATCH':
      return 'stale_revision';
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

function classifyFirestoreOperationError(
  error: unknown,
  releaseId: string | null,
  revisionId?: string | null,
  committed: false | 'unverified' = false,
): AdminReleaseWriteFailure {
  const code = extractFirestoreErrorCode(error);
  const rawMessage = error instanceof Error ? error.message : String(error);

  if (
    code === 'permission-denied' ||
    rawMessage.includes('Missing or insufficient permissions') ||
    rawMessage.includes('PERMISSION_DENIED')
  ) {
    return writeFailure(
      'permission_denied',
      'Firestore denied the operation under security rules or Admin marker requirements. No retry was attempted.',
      releaseId,
      { committed, revisionId, errorCode: code || 'permission-denied' },
    );
  }

  if (code === 'already-exists') {
    return writeFailure(
      revisionId ? 'duplicate_revision' : 'duplicate_release',
      'Target Firestore document already exists; create-only semantics aborted overwrite.',
      releaseId,
      { committed, revisionId, errorCode: code },
    );
  }

  if (code === 'not-found') {
    return writeFailure(
      'release_not_found',
      'Target Firestore release document was not found on the server.',
      releaseId,
      { committed, revisionId, errorCode: code },
    );
  }

  if (code === 'failed-precondition' || code === 'aborted') {
    return writeFailure(
      'stale_revision',
      'Firestore aborted the write due to a concurrent state or precondition conflict. Refresh from server before retrying.',
      releaseId,
      { committed, revisionId, errorCode: code },
    );
  }

  if (
    code === 'unavailable' ||
    rawMessage.includes('the client is offline') ||
    rawMessage.includes('network')
  ) {
    return writeFailure(
      'firestore_unavailable',
      'Firestore server is unreachable or offline; write could not be confirmed.',
      releaseId,
      { committed, revisionId, errorCode: code || 'unavailable' },
    );
  }

  if (code === 'unauthenticated') {
    return writeFailure(
      'unauthenticated',
      'Firebase authentication session is missing or expired.',
      releaseId,
      { committed, revisionId, errorCode: code },
    );
  }

  return writeFailure(
    committed === 'unverified' ? 'verification_failed' : 'firestore_error',
    committed === 'unverified'
      ? 'Commit completed on client, but server readback verification failed.'
      : 'Firestore rejected or failed to confirm the write operation.',
    releaseId,
    { committed, revisionId, errorCode: code || 'unknown' },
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

function toExistingReleaseSnapshot(
  raw: Record<string, unknown>,
  docId: string,
): ExistingReleaseSnapshot | null {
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

  const rawActual = raw.actualValue;
  let actualValue: number | null;
  if (rawActual === null) {
    actualValue = null;
  } else if (typeof rawActual === 'number' && Number.isFinite(rawActual)) {
    actualValue = normalizeNumericZero(rawActual);
  } else {
    return null;
  }

  if (
    typeof raw.id !== 'string' ||
    raw.id !== docId ||
    typeof raw.indicatorId !== 'string' ||
    typeof raw.indicatorCode !== 'string' ||
    typeof raw.referencePeriod !== 'string' ||
    typeof raw.unitLabel !== 'string' ||
    typeof raw.revisionNumber !== 'number' ||
    !Number.isInteger(raw.revisionNumber)
  ) {
    return null;
  }

  return {
    id: raw.id,
    indicatorId: raw.indicatorId,
    indicatorCode: raw.indicatorCode,
    referencePeriod: raw.referencePeriod,
    scheduledReleaseUtcMs: scheduledMs,
    actualValue,
    revisionNumber: raw.revisionNumber,
    unitLabel: raw.unitLabel,
    releaseStatus,
  };
}

/**
 * Verifies signed-in Firebase user, verified email in ID token claims, and
 * trusted server-side `/admins/{uid}` marker before any Admin write executes.
 */
export async function verifyAdminReleaseWriteAuthorization(): Promise<AdminReleaseWriteAuthorizationResult> {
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
      message: 'Authentication is required before executing Admin release writes.',
    };
  }

  let claimsVerified = false;
  try {
    const tokenResult = await currentUser.getIdTokenResult();
    claimsVerified =
      Boolean(currentUser.emailVerified) &&
      tokenResult.claims.email_verified === true;
  } catch {
    claimsVerified = false;
  }

  if (!claimsVerified) {
    return {
      authorized: false,
      reason: 'unverified_email',
      message:
        'Verified email is required in the current Firebase ID token claims before Admin release writes.',
    };
  }

  const adminMarker = await readCurrentUserAdminMarker(currentUser.uid);
  if (adminMarker.status === 'admin') {
    return {
      authorized: true,
      uid: currentUser.uid,
    };
  }

  if (adminMarker.status === 'missing') {
    return {
      authorized: false,
      reason: 'not_admin',
      message:
        'Only recognized Admin accounts (/admins/{uid}) may write official economic releases.',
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
 * Operation A: Creates a new scheduled `/economic_releases/{releaseId}` document
 * with `actualValue: null` and `revisionNumber: 0`. Rejects duplicate release IDs.
 */
export async function createScheduledRelease(
  input: CreateScheduledReleaseInput,
): Promise<CreateScheduledReleaseResult> {
  if (input.confirmWrite !== true) {
    return writeFailure(
      'confirmation_required',
      'Explicit confirmWrite === true is required before writing to Firestore.',
      null,
    );
  }

  const built = buildScheduledReleasePayload({
    indicatorId: input.indicatorId,
    referencePeriod: input.referencePeriod,
    easternReleaseTime: input.easternReleaseTime,
    disambiguation: input.disambiguation,
    scheduledReleaseUtcMs: input.scheduledReleaseUtcMs,
  });

  if (!built.ok) {
    return writeFailure(
      mapPayloadBuilderErrorReason(built.error.code),
      built.error.message,
      null,
      { errorCode: built.error.code },
    );
  }

  const { releaseId, docPath, payload } = built.data;

  const authCheck = await verifyAdminReleaseWriteAuthorization();
  if (!authCheck.authorized) {
    return writeFailure(authCheck.reason, authCheck.message, releaseId);
  }

  const services = getFirebaseServices();
  if (!services) {
    return writeFailure(
      'unconfigured',
      'Firebase client services are unavailable.',
      releaseId,
    );
  }

  const releaseRef = doc(services.db, ECONOMIC_RELEASES_COLLECTION, releaseId);
  const indicatorRef = doc(
    services.db,
    INDICATORS_COLLECTION,
    payload.indicatorId,
  );

  try {
    const existingSnap = await getDocFromServer(releaseRef);
    if (existingSnap.exists()) {
      return writeFailure(
        'duplicate_release',
        `Scheduled release "${releaseId}" already exists on the server; duplicates cannot be overwritten.`,
        releaseId,
      );
    }

    const indicatorSnap = await getDocFromServer(indicatorRef);
    if (!indicatorSnap.exists()) {
      return writeFailure(
        'validation_error',
        `Canonical indicator "${payload.indicatorId}" must exist in /indicators before creating scheduled releases.`,
        releaseId,
      );
    }
  } catch (error) {
    return classifyFirestoreOperationError(error, releaseId);
  }

  const firestoreDoc: FirestoreScheduledReleaseWriteDoc = {
    id: payload.id,
    indicatorId: payload.indicatorId,
    indicatorCode: payload.indicatorCode,
    referencePeriod: payload.referencePeriod,
    scheduledReleaseUtc: Timestamp.fromMillis(payload.scheduledReleaseUtc.utcMs),
    sourcePublishedUtc: null,
    collectedUtc: null,
    actualValue: null,
    revisedFromValue: null,
    revisionNumber: 0,
    latestRevisionId: null,
    unitLabel: payload.unitLabel,
    releaseStatus: 'scheduled',
    sourceUrl: null,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  try {
    await setDoc(releaseRef, firestoreDoc);
  } catch (error) {
    return classifyFirestoreOperationError(error, releaseId);
  }

  try {
    const readbackSnap = await getDocFromServer(releaseRef);
    if (!readbackSnap.exists()) {
      return writeFailure(
        'verification_failed',
        `Server readback could not confirm created scheduled release "${releaseId}".`,
        releaseId,
        { committed: 'unverified' },
      );
    }

    const readbackData = readbackSnap.data() as EconomicReleaseDoc;
    const readbackScheduledMs = timestampToMillis(readbackData.scheduledReleaseUtc);
    if (
      readbackData.id !== releaseId ||
      readbackData.releaseStatus !== 'scheduled' ||
      readbackData.actualValue !== null ||
      readbackData.revisionNumber !== 0 ||
      readbackScheduledMs !== payload.scheduledReleaseUtc.utcMs
    ) {
      return writeFailure(
        'verification_failed',
        `Server readback detected mismatched state on scheduled release "${releaseId}".`,
        releaseId,
        { committed: 'unverified' },
      );
    }

    clearMacroReadSessionCache();

    return {
      ok: true,
      committed: true,
      verifiedByServerRead: true,
      releaseId,
      docPath,
      authorizedByUid: authCheck.uid,
      document: readbackData,
    };
  } catch (error) {
    return classifyFirestoreOperationError(error, releaseId, undefined, 'unverified');
  }
}

/**
 * Operation B: Initial publication (`scheduled` or `missing` -> `released`).
 * Enforces non-null finite numeric `actualValue` (preserving `0`), HTTPS `sourceUrl`,
 * non-null `sourcePublishedUtc`, server-time `collectedUtc` & `updatedAt`, and
 * immutable `scheduledReleaseUtc`. Can publish only once.
 */
export async function publishInitialRelease(
  input: PublishInitialReleaseInput,
): Promise<PublishInitialReleaseResult> {
  if (input.confirmWrite !== true) {
    return writeFailure(
      'confirmation_required',
      'Explicit confirmWrite === true is required before writing to Firestore.',
      null,
    );
  }

  const releaseIdRes = buildCanonicalReleaseId(
    input.indicatorId,
    input.referencePeriod,
  );
  if (!releaseIdRes.ok) {
    return writeFailure(
      'validation_error',
      releaseIdRes.error.message,
      null,
      { errorCode: releaseIdRes.error.code },
    );
  }
  const releaseId = releaseIdRes.data;

  const authCheck = await verifyAdminReleaseWriteAuthorization();
  if (!authCheck.authorized) {
    return writeFailure(authCheck.reason, authCheck.message, releaseId);
  }

  const services = getFirebaseServices();
  if (!services) {
    return writeFailure(
      'unconfigured',
      'Firebase client services are unavailable.',
      releaseId,
    );
  }

  const releaseRef = doc(services.db, ECONOMIC_RELEASES_COLLECTION, releaseId);

  let existingSnapshot: ExistingReleaseSnapshot;
  try {
    const serverSnap = await getDocFromServer(releaseRef);
    if (!serverSnap.exists()) {
      return writeFailure(
        'release_not_found',
        `Economic release "${releaseId}" does not exist on the server; create the scheduled release first.`,
        releaseId,
      );
    }

    const parsed = toExistingReleaseSnapshot(
      serverSnap.data() as Record<string, unknown>,
      releaseId,
    );
    if (!parsed) {
      return writeFailure(
        'validation_error',
        `Existing server document "${releaseId}" failed schema integrity validation.`,
        releaseId,
      );
    }
    existingSnapshot = parsed;
  } catch (error) {
    return classifyFirestoreOperationError(error, releaseId);
  }

  const built = buildInitialPublicationPayload(existingSnapshot, {
    actualValue: input.actualValue,
    sourcePublishedUtcMs: input.sourcePublishedUtcMs,
    // Collected timestamp in Firestore uses serverTimestamp() below; pass valid UTC ms to Stage C2-A validator
    collectedUtcMs: existingSnapshot.scheduledReleaseUtcMs,
    sourceUrl: input.sourceUrl,
    scheduledReleaseUtcMsAttempt: input.scheduledReleaseUtcMsAttempt,
  });

  if (!built.ok) {
    return writeFailure(
      mapPayloadBuilderErrorReason(built.error.code),
      built.error.message,
      releaseId,
      { errorCode: built.error.code },
    );
  }

  const { patch, docPath } = built.data;

  // Enforce exact 6 mutated keys from INITIAL_PUBLICATION_MUTATED_FIELDS
  const firestorePatch: FirestoreInitialPublishUpdateDoc = {
    actualValue: patch.actualValue,
    sourcePublishedUtc: Timestamp.fromMillis(patch.sourcePublishedUtc.utcMs),
    collectedUtc: serverTimestamp(),
    releaseStatus: 'released',
    sourceUrl: patch.sourceUrl,
    updatedAt: serverTimestamp(),
  };

  if (
    Object.keys(firestorePatch).sort().join(',') !==
    [...INITIAL_PUBLICATION_MUTATED_FIELDS].sort().join(',')
  ) {
    return writeFailure(
      'validation_error',
      'Initial publication update keys diverged from permitted schema.',
      releaseId,
    );
  }

  try {
    await updateDoc(releaseRef, { ...firestorePatch });
  } catch (error) {
    return classifyFirestoreOperationError(error, releaseId);
  }

  try {
    const readbackSnap = await getDocFromServer(releaseRef);
    if (!readbackSnap.exists()) {
      return writeFailure(
        'verification_failed',
        `Server readback could not locate published release "${releaseId}".`,
        releaseId,
        { committed: 'unverified' },
      );
    }

    const readbackData = readbackSnap.data() as EconomicReleaseDoc;
    const readbackScheduledMs = timestampToMillis(readbackData.scheduledReleaseUtc);
    if (
      readbackData.releaseStatus !== 'released' ||
      readbackData.actualValue !== patch.actualValue ||
      readbackData.revisionNumber !== 0 ||
      readbackData.sourceUrl !== patch.sourceUrl ||
      readbackScheduledMs !== existingSnapshot.scheduledReleaseUtcMs
    ) {
      return writeFailure(
        'verification_failed',
        `Server readback failed to verify initial publication invariants on "${releaseId}".`,
        releaseId,
        { committed: 'unverified' },
      );
    }

    clearMacroReadSessionCache();

    return {
      ok: true,
      committed: true,
      verifiedByServerRead: true,
      releaseId,
      docPath,
      authorizedByUid: authCheck.uid,
      document: readbackData,
    };
  } catch (error) {
    return classifyFirestoreOperationError(error, releaseId, undefined, 'unverified');
  }
}

/**
 * Convenience bridge connecting Stage C2-A `officialReleasePrefillAdapter` directly
 * to `publishInitialRelease()`. Rejects `unavailable_or_missing`, `manual_required`,
 * and `error` results without fabricating values or calling Firestore.
 */
export async function publishInitialReleaseFromPrefill(
  input: PublishInitialReleaseFromPrefillInput,
): Promise<PublishInitialReleaseResult> {
  if (input.confirmWrite !== true) {
    return writeFailure(
      'confirmation_required',
      'Explicit confirmWrite === true is required before writing to Firestore.',
      null,
    );
  }

  const candidate = input.prefillResult;
  if (candidate.status !== 'ready' || !candidate.canUseAsPublishCandidate) {
    const reasonMessage =
      candidate.status === 'manual_required'
        ? candidate.reason
        : candidate.status === 'unavailable_or_missing'
          ? candidate.reason
          : candidate.message;
    return writeFailure(
      'validation_error',
      `Prefill candidate cannot be published (${candidate.status}): ${reasonMessage}`,
      candidate.status === 'unavailable_or_missing'
        ? (candidate.canonicalReleaseId ?? null)
        : null,
    );
  }

  return publishInitialRelease({
    indicatorId: candidate.indicatorId,
    referencePeriod: candidate.referencePeriod,
    actualValue: candidate.actualValueCandidate,
    sourcePublishedUtcMs: input.sourcePublishedUtcMs,
    sourceUrl: candidate.sourceUrl,
    scheduledReleaseUtcMsAttempt: input.scheduledReleaseUtcMsAttempt,
    confirmWrite: input.confirmWrite,
  });
}

/**
 * Operation C: Marks an existing `scheduled` release with `actualValue: null` as `missing`.
 * Never replaces missing values with `0`, preserves `scheduledReleaseUtc`, and uses
 * `serverTimestamp()` for `collectedUtc` and `updatedAt`.
 */
export async function markReleaseMissing(
  input: MarkReleaseMissingInput,
): Promise<MarkReleaseMissingResult> {
  if (input.confirmWrite !== true) {
    return writeFailure(
      'confirmation_required',
      'Explicit confirmWrite === true is required before writing to Firestore.',
      null,
    );
  }

  const releaseIdRes = buildCanonicalReleaseId(
    input.indicatorId,
    input.referencePeriod,
  );
  if (!releaseIdRes.ok) {
    return writeFailure(
      'validation_error',
      releaseIdRes.error.message,
      null,
      { errorCode: releaseIdRes.error.code },
    );
  }
  const releaseId = releaseIdRes.data;

  const authCheck = await verifyAdminReleaseWriteAuthorization();
  if (!authCheck.authorized) {
    return writeFailure(authCheck.reason, authCheck.message, releaseId);
  }

  const services = getFirebaseServices();
  if (!services) {
    return writeFailure(
      'unconfigured',
      'Firebase client services are unavailable.',
      releaseId,
    );
  }

  const releaseRef = doc(services.db, ECONOMIC_RELEASES_COLLECTION, releaseId);

  let existingSnapshot: ExistingReleaseSnapshot;
  try {
    const serverSnap = await getDocFromServer(releaseRef);
    if (!serverSnap.exists()) {
      return writeFailure(
        'release_not_found',
        `Economic release "${releaseId}" does not exist on the server.`,
        releaseId,
      );
    }

    const parsed = toExistingReleaseSnapshot(
      serverSnap.data() as Record<string, unknown>,
      releaseId,
    );
    if (!parsed) {
      return writeFailure(
        'validation_error',
        `Existing server document "${releaseId}" failed schema integrity validation.`,
        releaseId,
      );
    }
    existingSnapshot = parsed;
  } catch (error) {
    return classifyFirestoreOperationError(error, releaseId);
  }

  const built = buildMissingReleasePayload(existingSnapshot, {
    collectedUtcMs: existingSnapshot.scheduledReleaseUtcMs,
    scheduledReleaseUtcMsAttempt: input.scheduledReleaseUtcMsAttempt,
  });

  if (!built.ok) {
    return writeFailure(
      mapPayloadBuilderErrorReason(built.error.code),
      built.error.message,
      releaseId,
      { errorCode: built.error.code },
    );
  }

  const { docPath } = built.data;

  const firestorePatch: FirestoreMissingUpdateDoc = {
    releaseStatus: 'missing',
    collectedUtc: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  if (
    Object.keys(firestorePatch).sort().join(',') !==
    [...MISSING_TRANSITION_MUTATED_FIELDS].sort().join(',')
  ) {
    return writeFailure(
      'validation_error',
      'Missing transition keys diverged from permitted schema.',
      releaseId,
    );
  }

  try {
    await updateDoc(releaseRef, { ...firestorePatch });
  } catch (error) {
    return classifyFirestoreOperationError(error, releaseId);
  }

  try {
    const readbackSnap = await getDocFromServer(releaseRef);
    if (!readbackSnap.exists()) {
      return writeFailure(
        'verification_failed',
        `Server readback could not confirm missing transition on "${releaseId}".`,
        releaseId,
        { committed: 'unverified' },
      );
    }

    const readbackData = readbackSnap.data() as EconomicReleaseDoc;
    const readbackScheduledMs = timestampToMillis(readbackData.scheduledReleaseUtc);
    if (
      readbackData.releaseStatus !== 'missing' ||
      readbackData.actualValue !== null ||
      readbackScheduledMs !== existingSnapshot.scheduledReleaseUtcMs
    ) {
      return writeFailure(
        'verification_failed',
        `Server readback failed missing-release verification on "${releaseId}".`,
        releaseId,
        { committed: 'unverified' },
      );
    }

    clearMacroReadSessionCache();

    return {
      ok: true,
      committed: true,
      verifiedByServerRead: true,
      releaseId,
      docPath,
      authorizedByUid: authCheck.uid,
      document: readbackData,
    };
  } catch (error) {
    return classifyFirestoreOperationError(error, releaseId, undefined, 'unverified');
  }
}

/**
 * Operation D: Records an atomic official revision updating `/economic_releases/{releaseId}`
 * and creating immutable `/economic_releases/{releaseId}/revisions/rev-{nextRevisionNumber}`
 * inside one `writeBatch`. Never overwrites existing revisions and never retries automatically.
 */
export async function recordOfficialRevision(
  input: RecordOfficialRevisionInput,
): Promise<RecordOfficialRevisionResult> {
  if (input.confirmWrite !== true) {
    return writeFailure(
      'confirmation_required',
      'Explicit confirmWrite === true is required before writing to Firestore.',
      null,
    );
  }

  const releaseIdRes = buildCanonicalReleaseId(
    input.indicatorId,
    input.referencePeriod,
  );
  if (!releaseIdRes.ok) {
    return writeFailure(
      'validation_error',
      releaseIdRes.error.message,
      null,
      { errorCode: releaseIdRes.error.code },
    );
  }
  const releaseId = releaseIdRes.data;

  const authCheck = await verifyAdminReleaseWriteAuthorization();
  if (!authCheck.authorized) {
    return writeFailure(authCheck.reason, authCheck.message, releaseId);
  }

  const services = getFirebaseServices();
  if (!services) {
    return writeFailure(
      'unconfigured',
      'Firebase client services are unavailable.',
      releaseId,
    );
  }

  const parentRef = doc(services.db, ECONOMIC_RELEASES_COLLECTION, releaseId);

  let existingSnapshot: ExistingReleaseSnapshot;
  try {
    const parentSnap = await getDocFromServer(parentRef);
    if (!parentSnap.exists()) {
      return writeFailure(
        'release_not_found',
        `Economic release "${releaseId}" does not exist on the server.`,
        releaseId,
      );
    }

    const parsed = toExistingReleaseSnapshot(
      parentSnap.data() as Record<string, unknown>,
      releaseId,
    );
    if (!parsed) {
      return writeFailure(
        'validation_error',
        `Existing server document "${releaseId}" failed schema integrity validation.`,
        releaseId,
      );
    }
    existingSnapshot = parsed;
  } catch (error) {
    return classifyFirestoreOperationError(error, releaseId);
  }

  if (
    input.expectedCurrentRevisionNumber !== undefined &&
    existingSnapshot.revisionNumber !== input.expectedCurrentRevisionNumber
  ) {
    return writeFailure(
      'stale_revision',
      `Stale revision: expected current revisionNumber ${input.expectedCurrentRevisionNumber}, but server has ${existingSnapshot.revisionNumber}. Refresh before retrying.`,
      releaseId,
    );
  }

  const built = buildOfficialRevisionPayloads(existingSnapshot, {
    newValue: input.newValue,
    sourcePublishedUtcMs: input.sourcePublishedUtcMs,
    collectedUtcMs: existingSnapshot.scheduledReleaseUtcMs,
    sourceUrl: input.sourceUrl,
    revisionNote: input.revisionNote,
    expectedNextRevisionNumber: input.expectedNextRevisionNumber,
    scheduledReleaseUtcMsAttempt: input.scheduledReleaseUtcMsAttempt,
  });

  if (!built.ok) {
    return writeFailure(
      mapPayloadBuilderErrorReason(built.error.code),
      built.error.message,
      releaseId,
      { errorCode: built.error.code },
    );
  }

  const {
    revisionId,
    parentDocPath,
    revisionDocPath,
    parentPatch,
    revisionPayload,
  } = built.data;

  const revisionRef = doc(
    services.db,
    ECONOMIC_RELEASES_COLLECTION,
    releaseId,
    REVISIONS_SUBCOLLECTION,
    revisionId,
  );

  // Server pre-check ensuring create-only semantics prior to batch commit
  try {
    const existingRevSnap = await getDocFromServer(revisionRef);
    if (existingRevSnap.exists()) {
      return writeFailure(
        'duplicate_revision',
        `Revision "${revisionId}" on "${releaseId}" already exists; historical revisions are immutable and cannot be overwritten.`,
        releaseId,
        { revisionId },
      );
    }
  } catch (error) {
    return classifyFirestoreOperationError(error, releaseId, revisionId);
  }

  const parentFirestorePatch: FirestoreRevisionParentUpdateDoc = {
    actualValue: parentPatch.actualValue,
    revisedFromValue: parentPatch.revisedFromValue,
    revisionNumber: parentPatch.revisionNumber,
    latestRevisionId: parentPatch.latestRevisionId,
    sourcePublishedUtc: Timestamp.fromMillis(parentPatch.sourcePublishedUtc.utcMs),
    collectedUtc: serverTimestamp(),
    releaseStatus: 'revised',
    sourceUrl: parentPatch.sourceUrl,
    updatedAt: serverTimestamp(),
  };

  if (
    Object.keys(parentFirestorePatch).sort().join(',') !==
    [...REVISION_PARENT_MUTATED_FIELDS].sort().join(',')
  ) {
    return writeFailure(
      'validation_error',
      'Revision parent update keys diverged from permitted schema.',
      releaseId,
      { revisionId },
    );
  }

  const revisionFirestoreCreate: FirestoreReleaseRevisionCreateDoc = {
    id: revisionPayload.id,
    releaseId: revisionPayload.releaseId,
    indicatorId: revisionPayload.indicatorId,
    revisionNumber: revisionPayload.revisionNumber,
    previousValue: revisionPayload.previousValue,
    newValue: revisionPayload.newValue,
    sourcePublishedUtc: Timestamp.fromMillis(
      revisionPayload.sourcePublishedUtc.utcMs,
    ),
    collectedUtc: serverTimestamp(),
    sourceUrl: revisionPayload.sourceUrl,
    revisionNote: revisionPayload.revisionNote,
    createdAt: serverTimestamp(),
  };

  // Atomic batch commit: parent update + create-only child revision creation.
  // firestore.rules enforces `allow update, delete: if false` on /revisions/{revisionId},
  // so batch.set(revisionRef, ...) fails atomically on the server if revisionId already exists.
  const batch = writeBatch(services.db);
  batch.update(parentRef, { ...parentFirestorePatch });
  batch.set(revisionRef, revisionFirestoreCreate);

  try {
    await batch.commit();
  } catch (error) {
    return classifyFirestoreOperationError(error, releaseId, revisionId);
  }

  try {
    const [parentReadbackSnap, revisionReadbackSnap] = await Promise.all([
      getDocFromServer(parentRef),
      getDocFromServer(revisionRef),
    ]);

    if (!parentReadbackSnap.exists() || !revisionReadbackSnap.exists()) {
      return writeFailure(
        'verification_failed',
        `Server readback failed to confirm parent or child revision "${revisionId}" on "${releaseId}".`,
        releaseId,
        { committed: 'unverified', revisionId },
      );
    }

    const parentData = parentReadbackSnap.data() as EconomicReleaseDoc;
    const revisionData = revisionReadbackSnap.data() as ReleaseRevisionDoc;
    const parentScheduledMs = timestampToMillis(parentData.scheduledReleaseUtc);

    if (
      parentData.releaseStatus !== 'revised' ||
      parentData.actualValue !== parentPatch.actualValue ||
      parentData.revisedFromValue !== parentPatch.revisedFromValue ||
      parentData.revisionNumber !== parentPatch.revisionNumber ||
      parentData.latestRevisionId !== revisionId ||
      parentScheduledMs !== existingSnapshot.scheduledReleaseUtcMs ||
      revisionData.id !== revisionId ||
      revisionData.releaseId !== releaseId ||
      revisionData.revisionNumber !== revisionPayload.revisionNumber ||
      revisionData.previousValue !== revisionPayload.previousValue ||
      revisionData.newValue !== revisionPayload.newValue
    ) {
      return writeFailure(
        'verification_failed',
        `Server readback verification failed invariant checks on revision "${revisionId}" of "${releaseId}".`,
        releaseId,
        { committed: 'unverified', revisionId },
      );
    }

    clearMacroReadSessionCache();

    return {
      ok: true,
      committed: true,
      verifiedByServerRead: true,
      releaseId,
      revisionId,
      parentDocPath,
      revisionDocPath,
      authorizedByUid: authCheck.uid,
      parentDocument: parentData,
      revisionDocument: revisionData,
    };
  } catch (error) {
    return classifyFirestoreOperationError(
      error,
      releaseId,
      revisionId,
      'unverified',
    );
  }
}
