import {
  collection,
  doc,
  getDocFromServer,
  getDocsFromServer,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  where,
  type FieldValue,
} from 'firebase/firestore';
import {
  firebaseConfigStatus,
  getFirebaseServices,
} from '../lib/firebase';
import type { ResearchEvidenceDoc } from '../types/macro';
import { clearMacroReadSessionCache } from './firestoreMacroReadService';
import {
  buildResearchEvidenceCreatePayload,
  RESEARCH_EVIDENCE_COLLECTION,
  type ResearchEvidenceBuilderErrorCode,
} from './researchEvidencePayloadBuilder';

/**
 * Firestore write service for `/research_evidence/{evidenceId}`.
 *
 * Security & data-integrity guarantees:
 * - Requires configured Firebase, authenticated user, and verified email (`emailVerified`
 *   AND ID token claim `claims.email_verified === true`).
 * - Strictly enforces `ownerUid === currentUser.uid` before any Firestore write.
 * - Verifies indicator existence in `/indicators` via `getDocFromServer`.
 * - Verifies optional `releaseId` existence in `/economic_releases` via `getDocFromServer`.
 * - Verifies optional `forecastId` existence AND ownership (`ownerUid === currentUser.uid`)
 *   in `/pre_release_forecasts` via an `ownerUid` equality query (`getDocsFromServer`).
 * - Uses `serverTimestamp()` for `collectedUtc` and `createdAt`; preserves
 *   `sourcePublishedUtc: null` when unknown.
 * - Confirms persistence via server readback (`getDocFromServer`) and clears the macro
 *   read cache only on verified success.
 * - Never retries failed writes automatically.
 */

export const INDICATORS_COLLECTION = 'indicators' as const;
export const ECONOMIC_RELEASES_COLLECTION = 'economic_releases' as const;
export const PRE_RELEASE_FORECASTS_COLLECTION = 'pre_release_forecasts' as const;

export type ResearchEvidenceFailureReason =
  | 'unconfigured'
  | 'unauthenticated'
  | 'unverified_email'
  | 'ownership_mismatch'
  | 'validation_error'
  | 'indicator_not_found'
  | 'release_not_found'
  | 'forecast_not_found'
  | 'duplicate_evidence'
  | 'permission_denied'
  | 'firestore_unavailable'
  | 'firestore_error'
  | 'verification_failed';

export interface ResearchEvidenceFailure {
  ok: false;
  committed: false | 'unverified';
  reason: ResearchEvidenceFailureReason;
  message: string;
  evidenceId: string | null;
  errorCode?: string;
}

export interface ResearchEvidenceCreateSuccess {
  ok: true;
  committed: true;
  verifiedByServerRead: true;
  evidenceId: string;
  docPath: string;
  ownerUid: string;
  document: ResearchEvidenceDoc;
}

export type CreateResearchEvidenceResult =
  | ResearchEvidenceCreateSuccess
  | ResearchEvidenceFailure;

export interface CreateResearchEvidenceInput {
  /** Optional explicit owner check; defaults to signed-in user UID and rejects mismatches */
  ownerUid?: string;
  indicatorId: string;
  releaseId?: string | null;
  forecastId?: string | null;
  title: string;
  sourceName: string;
  sourceUrl: string;
  sourcePublishedUtcMs?: number | null;
  excerpt: string;
  /** Optional explicit evidence document ID; otherwise a unique valid ID is generated */
  evidenceId?: string;
}

type ResearchEvidenceUserAuthResult =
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

interface FirestoreResearchEvidenceWriteDoc {
  id: string;
  ownerUid: string;
  indicatorId: string;
  releaseId: string | null;
  forecastId: string | null;
  title: string;
  sourceName: string;
  sourceUrl: string;
  sourcePublishedUtc: Timestamp | null;
  collectedUtc: FieldValue;
  excerpt: string;
  createdAt: FieldValue;
}

function evidenceFailure(
  reason: ResearchEvidenceFailureReason,
  message: string,
  evidenceId: string | null,
  options?: {
    committed?: false | 'unverified';
    errorCode?: string;
  },
): ResearchEvidenceFailure {
  return {
    ok: false,
    committed: options?.committed ?? false,
    reason,
    message,
    evidenceId,
    ...(options?.errorCode !== undefined
      ? { errorCode: options.errorCode }
      : {}),
  };
}

function mapBuilderErrorReason(
  _code: ResearchEvidenceBuilderErrorCode,
): ResearchEvidenceFailureReason {
  return 'validation_error';
}

function extractFirestoreErrorCode(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    return String((error as { code?: unknown }).code ?? '');
  }
  return '';
}

function classifyFirestoreEvidenceError(
  error: unknown,
  evidenceId: string | null,
  committed: false | 'unverified' = false,
): ResearchEvidenceFailure {
  const code = extractFirestoreErrorCode(error);
  const rawMessage = error instanceof Error ? error.message : String(error);

  if (
    code === 'permission-denied' ||
    rawMessage.includes('Missing or insufficient permissions') ||
    rawMessage.includes('PERMISSION_DENIED')
  ) {
    return evidenceFailure(
      'permission_denied',
      'Firestore denied access to /research_evidence under security rules. No retry was attempted.',
      evidenceId,
      { committed, errorCode: code || 'permission-denied' },
    );
  }

  if (code === 'already-exists') {
    return evidenceFailure(
      'duplicate_evidence',
      'Research evidence document already exists on Firestore; overwrite was aborted.',
      evidenceId,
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
    return evidenceFailure(
      'firestore_unavailable',
      'Firestore server is offline or unreachable over the network; research evidence write could not be confirmed.',
      evidenceId,
      { committed, errorCode: code || 'unavailable' },
    );
  }

  if (code === 'unauthenticated') {
    return evidenceFailure(
      'unauthenticated',
      'Firebase authentication session is missing or expired.',
      evidenceId,
      { committed, errorCode: code },
    );
  }

  return evidenceFailure(
    committed === 'unverified' ? 'verification_failed' : 'firestore_error',
    committed === 'unverified'
      ? 'Research evidence write completed on client, but server readback verification failed.'
      : 'Firestore rejected or failed to confirm the research evidence write.',
    evidenceId,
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

async function verifyResearchEvidenceUserAuthorization(
  expectedOwnerUid?: string,
): Promise<ResearchEvidenceUserAuthResult> {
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
      message: 'Sign in with Google before saving research evidence.',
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
          ? 'Signed out while verifying research evidence session.'
          : 'Authenticated account changed while verifying research evidence session.',
    };
  }

  if (!claimsVerified) {
    return {
      authorized: false,
      reason: 'unverified_email',
      message:
        'Verified email is required in Firebase ID token claims before saving research evidence.',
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
        'Research evidence documents are strictly scoped to the authenticated owner UID.',
    };
  }

  return {
    authorized: true,
    uid: capturedUid,
  };
}

function doesReadbackMatchExpectedEvidence(
  readback: ResearchEvidenceDoc,
  expected: {
    id: string;
    ownerUid: string;
    indicatorId: string;
    releaseId: string | null;
    forecastId: string | null;
    title: string;
    sourceName: string;
    sourceUrl: string;
    sourcePublishedUtcMs: number | null;
    excerpt: string;
  },
): boolean {
  const collectedUtcMs = timestampToMillis(readback.collectedUtc);
  const createdAtMs = timestampToMillis(readback.createdAt);
  if (collectedUtcMs === null || createdAtMs === null) {
    return false;
  }

  if (expected.sourcePublishedUtcMs === null) {
    if (readback.sourcePublishedUtc !== null) {
      return false;
    }
  } else {
    const publishedMs = timestampToMillis(readback.sourcePublishedUtc);
    if (publishedMs !== expected.sourcePublishedUtcMs) {
      return false;
    }
  }

  return (
    readback.id === expected.id &&
    readback.ownerUid === expected.ownerUid &&
    readback.indicatorId === expected.indicatorId &&
    (readback.releaseId ?? null) === expected.releaseId &&
    (readback.forecastId ?? null) === expected.forecastId &&
    readback.title === expected.title &&
    readback.sourceName === expected.sourceName &&
    readback.sourceUrl === expected.sourceUrl &&
    readback.excerpt === expected.excerpt
  );
}

/**
 * Creates a new immutable private research evidence record in `/research_evidence/{evidenceId}`.
 * Verifies user session, indicator existence, optional release existence, optional forecast
 * existence + ownership, writes once with server timestamps, and confirms via server readback.
 */
export async function createResearchEvidence(
  input: CreateResearchEvidenceInput,
): Promise<CreateResearchEvidenceResult> {
  const authCheck = await verifyResearchEvidenceUserAuthorization(
    input.ownerUid,
  );
  if (!authCheck.authorized) {
    return evidenceFailure(authCheck.reason, authCheck.message, null);
  }

  const ownerUid = authCheck.uid;
  const services = getFirebaseServices();
  if (!services) {
    return evidenceFailure(
      'unconfigured',
      'Firebase services are unavailable.',
      null,
    );
  }

  const built = buildResearchEvidenceCreatePayload({
    ownerUid,
    indicatorId: input.indicatorId,
    releaseId: input.releaseId,
    forecastId: input.forecastId,
    title: input.title,
    sourceName: input.sourceName,
    sourceUrl: input.sourceUrl,
    sourcePublishedUtcMs: input.sourcePublishedUtcMs,
    excerpt: input.excerpt,
    evidenceId: input.evidenceId,
  });

  if (!built.ok) {
    return evidenceFailure(
      mapBuilderErrorReason(built.error.code),
      built.error.message,
      null,
      { errorCode: built.error.code },
    );
  }

  const { evidenceId, docPath, payload } = built.data;
  const evidenceRef = doc(
    services.db,
    RESEARCH_EVIDENCE_COLLECTION,
    evidenceId,
  );
  const indicatorRef = doc(
    services.db,
    INDICATORS_COLLECTION,
    payload.indicatorId,
  );

  try {
    const indicatorSnap = await getDocFromServer(indicatorRef);
    if (!indicatorSnap.exists()) {
      return evidenceFailure(
        'indicator_not_found',
        `Canonical indicator "${payload.indicatorId}" does not exist in /indicators.`,
        evidenceId,
      );
    }

    if (payload.releaseId !== null) {
      const releaseRef = doc(
        services.db,
        ECONOMIC_RELEASES_COLLECTION,
        payload.releaseId,
      );
      const releaseSnap = await getDocFromServer(releaseRef);
      if (!releaseSnap.exists()) {
        return evidenceFailure(
          'release_not_found',
          `Economic release "${payload.releaseId}" was not found on the server.`,
          evidenceId,
        );
      }
      const releaseData = releaseSnap.data() as
        | { indicatorId?: unknown }
        | undefined;
      if (releaseData?.indicatorId !== payload.indicatorId) {
        return evidenceFailure(
          'validation_error',
          `Economic release "${payload.releaseId}" does not match indicator "${payload.indicatorId}".`,
          evidenceId,
        );
      }
    }

    if (payload.forecastId !== null) {
      const ownerForecastsSnap = await getDocsFromServer(
        query(
          collection(services.db, PRE_RELEASE_FORECASTS_COLLECTION),
          where('ownerUid', '==', ownerUid),
        ),
      );
      const matchedForecastDoc = ownerForecastsSnap.docs.find(
        (d) => d.id === payload.forecastId,
      );
      if (!matchedForecastDoc) {
        return evidenceFailure(
          'forecast_not_found',
          `Pre-release forecast "${payload.forecastId}" was not found on the server.`,
          evidenceId,
        );
      }
      const forecastData = matchedForecastDoc.data() as
        | { ownerUid?: unknown; indicatorId?: unknown; releaseId?: unknown }
        | undefined;
      if (forecastData?.ownerUid !== ownerUid) {
        return evidenceFailure(
          'ownership_mismatch',
          `Pre-release forecast "${payload.forecastId}" does not belong to the authenticated researcher.`,
          evidenceId,
        );
      }
      if (forecastData?.indicatorId !== payload.indicatorId) {
        return evidenceFailure(
          'validation_error',
          `Pre-release forecast "${payload.forecastId}" does not match indicator "${payload.indicatorId}".`,
          evidenceId,
        );
      }
      if (
        payload.releaseId !== null &&
        forecastData?.releaseId !== payload.releaseId
      ) {
        return evidenceFailure(
          'validation_error',
          `Pre-release forecast "${payload.forecastId}" is linked to a different release than "${payload.releaseId}".`,
          evidenceId,
        );
      }
    }
  } catch (error) {
    return classifyFirestoreEvidenceError(error, evidenceId);
  }

  const liveUidBeforeWrite =
    getFirebaseServices()?.auth.currentUser?.uid ?? null;
  if (liveUidBeforeWrite !== ownerUid) {
    return evidenceFailure(
      liveUidBeforeWrite === null ? 'unauthenticated' : 'ownership_mismatch',
      liveUidBeforeWrite === null
        ? 'Signed out before committing research evidence.'
        : 'Authenticated account changed before committing research evidence.',
      evidenceId,
    );
  }

  const expectedSourcePublishedMs = payload.sourcePublishedUtc
    ? payload.sourcePublishedUtc.utcMs
    : null;

  const firestoreDoc: FirestoreResearchEvidenceWriteDoc = {
    id: payload.id,
    ownerUid: payload.ownerUid,
    indicatorId: payload.indicatorId,
    releaseId: payload.releaseId,
    forecastId: payload.forecastId,
    title: payload.title,
    sourceName: payload.sourceName,
    sourceUrl: payload.sourceUrl,
    sourcePublishedUtc:
      expectedSourcePublishedMs === null
        ? null
        : Timestamp.fromMillis(expectedSourcePublishedMs),
    collectedUtc: serverTimestamp(),
    excerpt: payload.excerpt,
    createdAt: serverTimestamp(),
  };

  try {
    await setDoc(evidenceRef, firestoreDoc);
  } catch (error) {
    return classifyFirestoreEvidenceError(error, evidenceId);
  }

  try {
    const readbackSnap = await getDocFromServer(evidenceRef);
    if (!readbackSnap.exists()) {
      return evidenceFailure(
        'verification_failed',
        `Server readback could not confirm saved research evidence "${evidenceId}".`,
        evidenceId,
        { committed: 'unverified' },
      );
    }

    const readbackRaw = readbackSnap.data() as ResearchEvidenceDoc;
    if (typeof readbackRaw.id !== 'string' || readbackRaw.id !== evidenceId) {
      return evidenceFailure(
        'verification_failed',
        `Server readback returned missing or mismatched document id for research evidence "${evidenceId}".`,
        evidenceId,
        { committed: 'unverified' },
      );
    }
    const readbackDoc: ResearchEvidenceDoc = {
      ...readbackRaw,
      id: readbackRaw.id,
      releaseId: readbackRaw.releaseId ?? null,
      forecastId: readbackRaw.forecastId ?? null,
      sourcePublishedUtc: readbackRaw.sourcePublishedUtc ?? null,
    };

    if (
      !doesReadbackMatchExpectedEvidence(readbackDoc, {
        id: evidenceId,
        ownerUid,
        indicatorId: payload.indicatorId,
        releaseId: payload.releaseId,
        forecastId: payload.forecastId,
        title: payload.title,
        sourceName: payload.sourceName,
        sourceUrl: payload.sourceUrl,
        sourcePublishedUtcMs: expectedSourcePublishedMs,
        excerpt: payload.excerpt,
      })
    ) {
      return evidenceFailure(
        'verification_failed',
        `Server readback detected mismatched state on saved research evidence "${evidenceId}".`,
        evidenceId,
        { committed: 'unverified' },
      );
    }

    clearMacroReadSessionCache();

    return {
      ok: true,
      committed: true,
      verifiedByServerRead: true,
      evidenceId,
      docPath,
      ownerUid,
      document: readbackDoc,
    };
  } catch (error) {
    return classifyFirestoreEvidenceError(error, evidenceId, 'unverified');
  }
}
