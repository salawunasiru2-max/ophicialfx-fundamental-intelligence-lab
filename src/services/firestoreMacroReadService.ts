import {
  collection,
  getDocs,
  query,
  where,
  type QueryConstraint,
} from 'firebase/firestore';
import {
  firebaseConfigStatus,
  getFirebaseServices,
  subscribeToAuthState,
} from '../lib/firebase';
import type {
  EconomicReleaseDoc,
  EconomicReleaseStatus,
  FirestoreIndicatorDoc,
  ReleaseRevisionDoc,
  ResearchEvidenceDoc,
} from '../types/macro';

/**
 * Read-only Firestore service with UID-isolated in-memory session caching for:
 * - indicators
 * - economic_releases
 * - economic_releases/{releaseId}/revisions
 * - research_evidence (strictly scoped by ownerUid == auth.uid per firestore.rules)
 *
 * Never writes to Firestore and never converts null/missing observations into 0.
 */

const VALID_DOC_ID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;

function hasMatchingDocumentId(raw: unknown, docId: string): boolean {
  return (
    typeof raw === 'object' &&
    raw !== null &&
    typeof (raw as { id?: unknown }).id === 'string' &&
    (raw as { id: string }).id === docId
  );
}

export type ReadFailureStatus =
  | 'unconfigured'
  | 'unauthenticated'
  | 'unverified'
  | 'offline'
  | 'permission_denied'
  | 'invalid_argument'
  | 'error';

export type FirestoreCollectionReadResult<T> =
  | {
      status: 'ready';
      data: T[];
      source: 'cache' | 'firestore';
      fetchedAtIso: string;
    }
  | {
      status: 'empty';
      data: [];
      source: 'cache' | 'firestore';
      fetchedAtIso: string;
    }
  | {
      status: ReadFailureStatus;
      data: null;
      message: string;
    };

export type AsyncMacroReadState<T> =
  | { status: 'idle'; data: null }
  | { status: 'loading'; data: null }
  | {
      status: 'ready';
      data: T[];
      source: 'cache' | 'firestore';
      fetchedAtIso: string;
    }
  | {
      status: 'empty';
      data: [];
      source: 'cache' | 'firestore';
      fetchedAtIso: string;
    }
  | {
      status: ReadFailureStatus;
      data: null;
      message: string;
    };

export interface ReadQueryOptions {
  forceRefresh?: boolean;
}

export interface ReadReleasesOptions extends ReadQueryOptions {
  indicatorId?: string;
}

export interface ReadResearchOptions extends ReadQueryOptions {
  indicatorId?: string;
  releaseId?: string;
  forecastId?: string;
}

export interface ClassifiedEconomicRelease {
  release: EconomicReleaseDoc;
  status: EconomicReleaseStatus;
  statusLabel: 'Scheduled' | 'Missing' | 'Released' | 'Revised';
  hasOfficialValue: boolean;
  /** Strictly preserves null for scheduled/missing observations; never defaults to 0 */
  officialValue: number | null;
  revisedFromValue: number | null;
  revisionNumber: number;
}

interface CacheEntry<T> {
  uid: string;
  data: T[];
  fetchedAtMs: number;
  fetchedAtIso: string;
}

const DEFAULT_SESSION_CACHE_TTL_MS = 5 * 60 * 1000;

let cachedSessionUid: string | null = null;
let cacheSessionEpoch = 0;
let requestSequence = 0;
let authObserverAttached = false;
let authObserverUnsubscribe: (() => void) | null = null;

const sessionCache = new Map<string, CacheEntry<unknown>>();
const inFlightQueries = new Map<
  string,
  Promise<FirestoreCollectionReadResult<unknown>>
>();
const minCacheableSeqByKey = new Map<string, number>();
const lastWrittenSeqByKey = new Map<string, number>();

function buildScopedCacheKey(uid: string, resourceKey: string): string {
  return `${uid}:${resourceKey}`;
}

export function syncMacroReadCacheSession(uid: string | null): void {
  if (cachedSessionUid !== uid) {
    sessionCache.clear();
    inFlightQueries.clear();
    minCacheableSeqByKey.clear();
    lastWrittenSeqByKey.clear();
    cachedSessionUid = uid;
    cacheSessionEpoch += 1;
  }
}

function ensureAuthCacheObserver(): void {
  if (authObserverAttached || !firebaseConfigStatus.isConfigured) {
    return;
  }

  const services = getFirebaseServices();
  if (!services) {
    return;
  }

  authObserverAttached = true;
  authObserverUnsubscribe = subscribeToAuthState((nextUser) => {
    syncMacroReadCacheSession(nextUser?.uid ?? null);
  });
}

export function clearMacroReadSessionCache(): void {
  sessionCache.clear();
  inFlightQueries.clear();
  minCacheableSeqByKey.clear();
  lastWrittenSeqByKey.clear();
  cacheSessionEpoch += 1;
}

export function resetMacroReadAuthObserverForTesting(): void {
  if (authObserverUnsubscribe) {
    authObserverUnsubscribe();
    authObserverUnsubscribe = null;
  }
  authObserverAttached = false;
  cachedSessionUid = null;
  clearMacroReadSessionCache();
}

export function getMacroReadSessionCacheSize(): number {
  return sessionCache.size;
}

export function getMacroReadInFlightCount(): number {
  return inFlightQueries.size;
}

export function getMacroReadCachedSessionUid(): string | null {
  return cachedSessionUid;
}

export function createInitialAsyncReadState<T>(): AsyncMacroReadState<T> {
  return { status: 'idle', data: null };
}

export function createLoadingAsyncReadState<T>(): AsyncMacroReadState<T> {
  return { status: 'loading', data: null };
}

export function toAsyncReadState<T>(
  result: FirestoreCollectionReadResult<T>,
): AsyncMacroReadState<T> {
  return result;
}

/**
 * Preserves null / NaN / undefined as null; never substitutes 0 for missing observations.
 */
export function preserveNullableNumber(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return null;
  }
  return value;
}

export function classifyEconomicRelease(
  release: EconomicReleaseDoc,
): ClassifiedEconomicRelease {
  const safeActual = preserveNullableNumber(release.actualValue);
  const safeRevisedFrom = preserveNullableNumber(release.revisedFromValue);

  if (release.releaseStatus === 'scheduled') {
    return {
      release,
      status: 'scheduled',
      statusLabel: 'Scheduled',
      hasOfficialValue: false,
      officialValue: null,
      revisedFromValue: null,
      revisionNumber: release.revisionNumber,
    };
  }

  if (release.releaseStatus === 'missing') {
    return {
      release,
      status: 'missing',
      statusLabel: 'Missing',
      hasOfficialValue: false,
      officialValue: null,
      revisedFromValue: safeRevisedFrom,
      revisionNumber: release.revisionNumber,
    };
  }

  if (release.releaseStatus === 'revised') {
    return {
      release,
      status: 'revised',
      statusLabel: 'Revised',
      hasOfficialValue: safeActual !== null,
      officialValue: safeActual,
      revisedFromValue: safeRevisedFrom,
      revisionNumber: release.revisionNumber,
    };
  }

  return {
    release,
    status: 'released',
    statusLabel: 'Released',
    hasOfficialValue: safeActual !== null,
    officialValue: safeActual,
    revisedFromValue: safeRevisedFrom,
    revisionNumber: release.revisionNumber,
  };
}

type VerifiedSessionResolution =
  | {
      ok: true;
      uid: string;
    }
  | {
      ok: false;
      failure: Extract<FirestoreCollectionReadResult<never>, { data: null }>;
    };

async function resolveVerifiedReadSession(): Promise<VerifiedSessionResolution> {
  ensureAuthCacheObserver();

  if (!firebaseConfigStatus.isConfigured) {
    syncMacroReadCacheSession(null);
    return {
      ok: false,
      failure: {
        status: 'unconfigured',
        data: null,
        message: 'Firebase client configuration is incomplete.',
      },
    };
  }

  const services = getFirebaseServices();
  if (!services) {
    syncMacroReadCacheSession(null);
    return {
      ok: false,
      failure: {
        status: 'unconfigured',
        data: null,
        message: 'Firebase client services are not initialized.',
      },
    };
  }

  const currentUser = services.auth.currentUser;
  if (!currentUser) {
    syncMacroReadCacheSession(null);
    return {
      ok: false,
      failure: {
        status: 'unauthenticated',
        data: null,
        message: 'Sign in with Google to read persisted Firestore records.',
      },
    };
  }

  const capturedUid = currentUser.uid;
  syncMacroReadCacheSession(capturedUid);

  let verified = false;
  try {
    const tokenResult = await currentUser.getIdTokenResult();
    verified =
      Boolean(currentUser.emailVerified) &&
      tokenResult.claims.email_verified === true;
  } catch {
    verified = false;
  }

  // Re-check active auth user after async token inspection to catch mid-flight logout/switch
  const liveUidAfterCheck = getFirebaseServices()?.auth.currentUser?.uid ?? null;
  if (liveUidAfterCheck !== capturedUid) {
    syncMacroReadCacheSession(liveUidAfterCheck);
    return {
      ok: false,
      failure: {
        status: liveUidAfterCheck === null ? 'unauthenticated' : 'error',
        data: null,
        message:
          liveUidAfterCheck === null
            ? 'Signed out while verifying Firestore read session.'
            : 'Authenticated account changed while verifying Firestore read session.',
      },
    };
  }

  if (!verified) {
    return {
      ok: false,
      failure: {
        status: 'unverified',
        data: null,
        message:
          'Verified email is required by Firestore rules before reading macro records.',
      },
    };
  }

  return { ok: true, uid: capturedUid };
}

function isSessionStillActive(expectedUid: string, expectedEpoch: number): boolean {
  const liveUid = getFirebaseServices()?.auth.currentUser?.uid ?? null;
  return (
    liveUid === expectedUid &&
    cachedSessionUid === expectedUid &&
    cacheSessionEpoch === expectedEpoch
  );
}

function mapFirestoreReadFailure(
  error: unknown,
  collectionLabel: string,
): Extract<FirestoreCollectionReadResult<never>, { data: null }> {
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: unknown }).code)
      : '';
  const message = error instanceof Error ? error.message : String(error);

  if (
    code === 'permission-denied' ||
    message.includes('Missing or insufficient permissions') ||
    message.includes('PERMISSION_DENIED')
  ) {
    return {
      status: 'permission_denied',
      data: null,
      message: `Firestore denied read access to ${collectionLabel}.`,
    };
  }

  if (
    code === 'unavailable' ||
    message.includes('the client is offline') ||
    message.includes('Failed to get document because the client is offline')
  ) {
    return {
      status: 'offline',
      data: null,
      message: 'Firestore is offline or unreachable right now.',
    };
  }

  return {
    status: 'error',
    data: null,
    message: `Unable to load ${collectionLabel} from Firestore.`,
  };
}

async function runCachedCollectionQuery<T>(
  resourceKey: string,
  collectionLabel: string,
  options: ReadQueryOptions | undefined,
  fetcher: (uid: string) => Promise<T[]>,
): Promise<FirestoreCollectionReadResult<T>> {
  const session = await resolveVerifiedReadSession();
  if (!session.ok) {
    return session.failure;
  }

  const scopedCacheKey = buildScopedCacheKey(session.uid, resourceKey);
  const capturedEpoch = cacheSessionEpoch;
  const forceRefresh = Boolean(options?.forceRefresh);

  if (!forceRefresh) {
    const cached = sessionCache.get(scopedCacheKey) as CacheEntry<T> | undefined;
    if (
      cached &&
      cached.uid === session.uid &&
      Date.now() - cached.fetchedAtMs < DEFAULT_SESSION_CACHE_TTL_MS
    ) {
      if (cached.data.length === 0) {
        return {
          status: 'empty',
          data: [],
          source: 'cache',
          fetchedAtIso: cached.fetchedAtIso,
        };
      }
      return {
        status: 'ready',
        data: cached.data,
        source: 'cache',
        fetchedAtIso: cached.fetchedAtIso,
      };
    }

    const existingInFlight = inFlightQueries.get(scopedCacheKey) as
      | Promise<FirestoreCollectionReadResult<T>>
      | undefined;
    if (existingInFlight) {
      return existingInFlight;
    }
  }

  const reqSeq = ++requestSequence;
  if (forceRefresh) {
    minCacheableSeqByKey.set(scopedCacheKey, reqSeq);
  }

  let finished = false;
  let queryPromise: Promise<FirestoreCollectionReadResult<T>> | null = null;

  queryPromise = (async (): Promise<FirestoreCollectionReadResult<T>> => {
    try {
      const records = await fetcher(session.uid);

      if (!isSessionStillActive(session.uid, capturedEpoch)) {
        const liveUid = getFirebaseServices()?.auth.currentUser?.uid ?? null;
        syncMacroReadCacheSession(liveUid);
        return {
          status: liveUid === null ? 'unauthenticated' : 'error',
          data: null,
          message:
            liveUid === null
              ? 'Signed out before Firestore read completed.'
              : 'Authenticated account changed before Firestore read completed.',
        };
      }

      const fetchedAtMs = Date.now();
      const fetchedAtIso = new Date(fetchedAtMs).toISOString();

      const minSeq = minCacheableSeqByKey.get(scopedCacheKey) ?? 0;
      const lastSeq = lastWrittenSeqByKey.get(scopedCacheKey) ?? 0;
      if (reqSeq >= minSeq && reqSeq > lastSeq) {
        sessionCache.set(scopedCacheKey, {
          uid: session.uid,
          data: records,
          fetchedAtMs,
          fetchedAtIso,
        });
        lastWrittenSeqByKey.set(scopedCacheKey, reqSeq);
      }

      if (records.length === 0) {
        return {
          status: 'empty',
          data: [],
          source: 'firestore',
          fetchedAtIso,
        };
      }

      return {
        status: 'ready',
        data: records,
        source: 'firestore',
        fetchedAtIso,
      };
    } catch (error) {
      if (!isSessionStillActive(session.uid, capturedEpoch)) {
        const liveUid = getFirebaseServices()?.auth.currentUser?.uid ?? null;
        syncMacroReadCacheSession(liveUid);
        return {
          status: liveUid === null ? 'unauthenticated' : 'error',
          data: null,
          message:
            liveUid === null
              ? 'Signed out while reading Firestore.'
              : 'Authenticated account changed while reading Firestore.',
        };
      }
      return mapFirestoreReadFailure(error, collectionLabel);
    } finally {
      finished = true;
      if (inFlightQueries.get(scopedCacheKey) === queryPromise) {
        inFlightQueries.delete(scopedCacheKey);
      }
    }
  })();

  if (!finished && isSessionStillActive(session.uid, capturedEpoch)) {
    inFlightQueries.set(
      scopedCacheKey,
      queryPromise as Promise<FirestoreCollectionReadResult<unknown>>,
    );
  }

  return queryPromise;
}

/**
 * Read-only query for `/indicators` with UID-isolated session caching.
 */
export async function fetchOfficialIndicatorsReadOnly(
  options?: ReadQueryOptions,
): Promise<FirestoreCollectionReadResult<FirestoreIndicatorDoc>> {
  return runCachedCollectionQuery<FirestoreIndicatorDoc>(
    'indicators:all',
    '/indicators',
    options,
    async () => {
      const services = getFirebaseServices();
      if (!services) {
        throw new Error('Firebase services unavailable');
      }

      const snapshot = await getDocs(collection(services.db, 'indicators'));
      return snapshot.docs
        .filter((docSnap) => hasMatchingDocumentId(docSnap.data(), docSnap.id))
        .map((docSnap) => {
          const raw = docSnap.data() as FirestoreIndicatorDoc;
          return {
            ...raw,
            id: raw.id,
          };
        })
        .sort((a, b) => (a.code ?? '').localeCompare(b.code ?? ''));
    },
  );
}

/**
 * Read-only query for `/economic_releases` (all or filtered by single indicatorId).
 * Strictly preserves null values for scheduled/missing observations.
 */
export async function fetchEconomicReleasesReadOnly(
  options?: ReadReleasesOptions,
): Promise<FirestoreCollectionReadResult<EconomicReleaseDoc>> {
  const indicatorId = options?.indicatorId;
  if (indicatorId !== undefined && !VALID_DOC_ID_PATTERN.test(indicatorId)) {
    return {
      status: 'invalid_argument',
      data: null,
      message: 'Invalid indicatorId format for /economic_releases query.',
    };
  }

  const resourceKey = indicatorId
    ? `economic_releases:indicator:${indicatorId}`
    : 'economic_releases:all';

  return runCachedCollectionQuery<EconomicReleaseDoc>(
    resourceKey,
    '/economic_releases',
    options,
    async () => {
      const services = getFirebaseServices();
      if (!services) {
        throw new Error('Firebase services unavailable');
      }

      const baseRef = collection(services.db, 'economic_releases');
      const targetQuery = indicatorId
        ? query(baseRef, where('indicatorId', '==', indicatorId))
        : baseRef;

      const snapshot = await getDocs(targetQuery);
      return snapshot.docs
        .filter((docSnap) => hasMatchingDocumentId(docSnap.data(), docSnap.id))
        .map((docSnap) => {
          const raw = docSnap.data() as EconomicReleaseDoc;
          return {
            ...raw,
            id: raw.id,
            actualValue: preserveNullableNumber(raw.actualValue),
            revisedFromValue: preserveNullableNumber(raw.revisedFromValue),
          };
        })
        .sort((a, b) => {
          const aMs = a.scheduledReleaseUtc?.toMillis?.() ?? 0;
          const bMs = b.scheduledReleaseUtc?.toMillis?.() ?? 0;
          return bMs - aMs;
        });
    },
  );
}

/**
 * Read-only query for `/economic_releases/{releaseId}/revisions`.
 */
export async function fetchReleaseRevisionsReadOnly(
  releaseId: string,
  options?: ReadQueryOptions,
): Promise<FirestoreCollectionReadResult<ReleaseRevisionDoc>> {
  if (!VALID_DOC_ID_PATTERN.test(releaseId)) {
    return {
      status: 'invalid_argument',
      data: null,
      message: 'Invalid releaseId format for revisions query.',
    };
  }

  return runCachedCollectionQuery<ReleaseRevisionDoc>(
    `revisions:${releaseId}`,
    `/economic_releases/${releaseId}/revisions`,
    options,
    async () => {
      const services = getFirebaseServices();
      if (!services) {
        throw new Error('Firebase services unavailable');
      }

      const revisionsRef = collection(
        services.db,
        'economic_releases',
        releaseId,
        'revisions',
      );
      const snapshot = await getDocs(revisionsRef);
      return snapshot.docs
        .filter((docSnap) => {
          const raw = docSnap.data() as Record<string, unknown>;
          return (
            hasMatchingDocumentId(raw, docSnap.id) &&
            typeof raw.releaseId === 'string' &&
            raw.releaseId === releaseId
          );
        })
        .map((docSnap) => {
          const raw = docSnap.data() as ReleaseRevisionDoc;
          return {
            ...raw,
            id: raw.id,
            releaseId: raw.releaseId,
            previousValue: preserveNullableNumber(raw.previousValue),
          };
        })
        .sort((a, b) => a.revisionNumber - b.revisionNumber);
    },
  );
}

/**
 * Read-only query for `/research_evidence`.
 * Strictly filters by `ownerUid == currentUid` to satisfy firestore.rules list access.
 */
export async function fetchResearchEvidenceReadOnly(
  options?: ReadResearchOptions,
): Promise<FirestoreCollectionReadResult<ResearchEvidenceDoc>> {
  if (
    options?.indicatorId !== undefined &&
    !VALID_DOC_ID_PATTERN.test(options.indicatorId)
  ) {
    return {
      status: 'invalid_argument',
      data: null,
      message: 'Invalid indicatorId format for /research_evidence query.',
    };
  }

  if (
    options?.releaseId !== undefined &&
    !VALID_DOC_ID_PATTERN.test(options.releaseId)
  ) {
    return {
      status: 'invalid_argument',
      data: null,
      message: 'Invalid releaseId format for /research_evidence query.',
    };
  }

  if (
    options?.forecastId !== undefined &&
    !VALID_DOC_ID_PATTERN.test(options.forecastId)
  ) {
    return {
      status: 'invalid_argument',
      data: null,
      message: 'Invalid forecastId format for /research_evidence query.',
    };
  }

  return runCachedCollectionQuery<ResearchEvidenceDoc>(
    `research_evidence:owner:${options?.indicatorId ?? '*'}:${options?.releaseId ?? '*'}:${options?.forecastId ?? '*'}`,
    '/research_evidence',
    options,
    async (uid) => {
      const services = getFirebaseServices();
      if (!services) {
        throw new Error('Firebase services unavailable');
      }

      // Single-field ownerUid filter satisfies firestore.rules without requiring composite indexes
      const constraints: QueryConstraint[] = [where('ownerUid', '==', uid)];
      const snapshot = await getDocs(
        query(collection(services.db, 'research_evidence'), ...constraints),
      );

      return snapshot.docs
        .filter((docSnap) => hasMatchingDocumentId(docSnap.data(), docSnap.id))
        .map((docSnap) => {
          const raw = docSnap.data() as ResearchEvidenceDoc;
          return {
            ...raw,
            id: raw.id,
          };
        })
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
          return true;
        })
        .sort((a, b) => {
          const aMs = a.collectedUtc?.toMillis?.() ?? 0;
          const bMs = b.collectedUtc?.toMillis?.() ?? 0;
          return bMs - aMs;
        });
    },
  );
}
