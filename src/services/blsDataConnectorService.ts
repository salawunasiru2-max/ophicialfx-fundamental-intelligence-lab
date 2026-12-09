import {
  OFFICIAL_SERIES_MAP,
  type ObservationTransformKind,
} from '../config/officialSeriesMap';
import { USD_INDICATOR_REGISTRY } from '../data/usdIndicatorRegistry';
import type {
  NormalizedOfficialObservation,
  OfficialAgency,
  OfficialObservationFootnote,
} from '../types/macro';

/**
 * Stage 3, Step 3A: Read-only Official BLS Public Data API v1 Connector.
 *
 * - Uses unregistered BLS v1 endpoint strictly via POST JSON (zero API keys).
 * - Enforces all official BLS v1 quotas/limits (25/day, 25 series/req, 10 yrs/req, 50 req/10s).
 * - Validates HTTP status, BLS envelope status, requested/returned series ID parity,
 *   year/period/numeric values, footnotes, and missing vs real zero distinction.
 * - Never writes to Firestore and never fabricates fallback data.
 */

export const BLS_API_V1_ENDPOINT =
  'https://api.bls.gov/publicAPI/v1/timeseries/data/';

export const BLS_SOURCE_AGENCY: OfficialAgency =
  'Bureau of Labor Statistics (BLS)';

export const BLS_GET_THREE_YEAR_LIMIT_NOTE =
  'BLS Public Data API v1 GET returns only the latest 3 calendar years per series (1 series per request) and ignores startyear/endyear query parameters.';

export const BLS_NON_REALTIME_ATTRIBUTION =
  'Bureau of Labor Statistics (BLS) Public Data API v1 (Unregistered GET — Scheduled/Historical Release Data, Not Real-Time)';

export const BLS_V1_LIMITS = {
  maxDailyQueries: 25,
  maxSeriesPerRequest: 25,
  maxYearsPerRequest: 10,
  maxRequestsPer10Seconds: 50,
  rateLimitWindowMs: 10_000,
  defaultMinRequestIntervalMs: 250,
  defaultTimeoutMs: 12_000,
  defaultMaxRetries: 1,
  defaultRetryDelayMs: 500,
  defaultGetCacheTtlMs: 30 * 60 * 1000,
} as const;

const VALID_BLS_YEAR_PATTERN = /^\d{4}$/;
const VALID_BLS_PERIOD_PATTERN = /^(M(0[1-9]|1[0-3])|Q0[1-4]|S0[1-2]|A01)$/;
const STRICT_NUMERIC_PATTERN = /^[+-]?(\d+(\.\d+)?|\.\d+)$/;

/**
 * Verified raw observation units directly reported by BLS for each verified series ID.
 * Derived indicators (e.g. MoM payroll change for NFP or % change for CPI/PPI/AHE)
 * are intentionally NOT calculated here; original raw BLS values and units are preserved.
 * Note: For ECI (usd-eci), CIS1010000000000Q directly reports 3-month % change (QoQ, SA)
 * and is never recalculated from the companion index CIS1010000000000I.
 */
export const VERIFIED_BLS_RAW_UNITS: Readonly<Record<string, string>> = {
  CES0000000001: 'Thousands of Persons (Level, SA)',
  LNS14000000: 'Percent (%, SA)',
  CES0500000003: 'USD per Hour ($, SA)',
  LNS11300000: 'Percent (%, SA)',
  JTS000000000000000JOL: 'Thousands of Openings (SA)',
  JTS000000000000000HIL: 'Thousands of Hires (SA)',
  JTS000000000000000QUL: 'Thousands of Quits (SA)',
  CIS1010000000000Q: '3-Month Percent Change (QoQ %, SA)',
  CIS1010000000000I: 'Index (Dec 2005 = 100, SA)',
  CUSR0000SA0: 'Index (1982-84 = 100, SA)',
  CUSR0000SA0L1E: 'Index (1982-84 = 100, SA)',
  WPSFD4: 'Index (Nov 2009 = 100, SA)',
  WPSFD49104: 'Index (Apr 2010 = 100, SA)',
};

export interface VerifiedBlsSeriesTarget {
  indicatorId: string;
  code: string;
  indicatorName: string;
  blsSeriesId: string;
  blsCompanionSeriesId: string | null;
  seriesRole: 'primary' | 'companion';
  observationTransform: ObservationTransformKind;
  officialReleaseUrl: string;
  rawUnit: string;
}

export type BlsConnectorErrorCode =
  | 'INVALID_SERIES_ID'
  | 'REQUEST_LIMIT_EXCEEDED'
  | 'DAILY_LIMIT_EXCEEDED'
  | 'RATE_LIMIT_WINDOW_EXCEEDED'
  | 'RATE_LIMITED'
  | 'TIMEOUT'
  | 'ABORTED'
  | 'NETWORK_ERROR'
  | 'HTTP_ERROR'
  | 'BLS_API_ERROR'
  | 'SERIES_MISMATCH'
  | 'MALFORMED_RESPONSE';

export interface BlsConnectorError {
  code: BlsConnectorErrorCode;
  message: string;
  occurredAt: string;
  httpStatus?: number;
  blsStatus?: string;
  blsMessages?: string[];
  retryAfterSeconds?: number | null;
  isBrowserCorsSuspected?: boolean;
}

export interface BlsSeriesFetchResult {
  indicatorId: string;
  code: string;
  officialSeriesId: string;
  rawUnit: string;
  sourceUrl: string;
  observations: NormalizedOfficialObservation[];
  validCount: number;
  missingValueCount: number;
  isEmpty: boolean;
}

export interface BlsBatchFetchSuccess {
  ok: true;
  retrievedAt: string;
  startYear: number;
  endYear: number;
  requestedSeriesIds: string[];
  blsStatus: 'REQUEST_SUCCEEDED';
  blsMessages: string[];
  observations: NormalizedOfficialObservation[];
  seriesResults: BlsSeriesFetchResult[];
  coalesced: boolean;
}

export interface BlsBatchFetchFailure {
  ok: false;
  error: BlsConnectorError;
  coalesced: boolean;
}

export type BlsBatchFetchResult = BlsBatchFetchSuccess | BlsBatchFetchFailure;

export interface FetchBlsObservationsParams {
  /** Verified BLS series IDs (e.g., ['LNS14000000']) */
  seriesIds?: string[];
  /** Registry indicator IDs mapped to verified BLS series (e.g., ['usd-unrate']) */
  indicatorIds?: string[];
  startYear: number;
  endYear: number;
}

export interface BlsConnectorOptions {
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  maxRetries?: number;
  retryDelayMs?: number;
  minRequestIntervalMs?: number;
  nowFn?: () => number;
  signal?: AbortSignal;
}

export interface BlsConnectorStatus {
  endpoint: string;
  apiVersion: 'v1-unregistered';
  verifiedSeriesCount: number;
  queriesUsedToday: number;
  dailyQueryLimit: number;
  queriesRemainingToday: number;
  quotaDayKey: string;
  requestsInCurrent10sWindow: number;
  maxRequestsPer10Seconds: number;
  inFlightCount: number;
  lastSuccessfulFetchAt: string | null;
  lastSuccessfulSeriesIds: string[];
  lastError: BlsConnectorError | null;
}

export interface FetchBlsBrowserGetParams {
  /** Verified BLS series ID (e.g., 'LNS14000000') */
  seriesId?: string;
  /** Registry indicator ID mapped to a verified BLS series (e.g., 'usd-unrate') */
  indicatorId?: string;
}

export interface BlsBrowserGetOptions {
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  maxRetries?: number;
  retryDelayMs?: number;
  minRequestIntervalMs?: number;
  cacheTtlMs?: number;
  forceRefresh?: boolean;
  nowFn?: () => number;
  signal?: AbortSignal;
}

export interface BlsBrowserGetSuccess {
  ok: true;
  transport: 'browser-get-v1';
  requestUrl: string;
  indicatorId: string;
  code: string;
  officialSeriesId: string;
  sourceAgency: OfficialAgency;
  sourceUrl: string;
  sourceAttribution: string;
  retrievedAt: string;
  cachedAt: string;
  expiresAt: string;
  fromCache: boolean;
  coalesced: boolean;
  threeYearWindowOnly: true;
  historyLimitNote: string;
  yearsCovered: number[];
  blsStatus: 'REQUEST_SUCCEEDED';
  blsMessages: string[];
  observations: NormalizedOfficialObservation[];
  validCount: number;
  missingValueCount: number;
  isEmpty: boolean;
}

export interface BlsBrowserGetFailure {
  ok: false;
  transport: 'browser-get-v1';
  error: BlsConnectorError;
  coalesced: boolean;
}

export type BlsBrowserGetResult = BlsBrowserGetSuccess | BlsBrowserGetFailure;

export interface BlsGetCacheEntrySummary {
  officialSeriesId: string;
  indicatorId: string;
  cachedAt: string;
  expiresAt: string;
  isFresh: boolean;
  observationCount: number;
  yearsCovered: number[];
}

interface InternalRawBlsPayload {
  status?: unknown;
  responseTime?: unknown;
  message?: unknown;
  Results?: unknown;
}

const REGISTRY_BY_ID = new Map(
  USD_INDICATOR_REGISTRY.map((item) => [item.id, item]),
);

function buildVerifiedCatalog(): {
  primaryCatalog: VerifiedBlsSeriesTarget[];
  companionTargets: VerifiedBlsSeriesTarget[];
} {
  const primaryCatalog: VerifiedBlsSeriesTarget[] = [];
  const companionTargets: VerifiedBlsSeriesTarget[] = [];

  for (const mapping of OFFICIAL_SERIES_MAP) {
    if (
      mapping.verificationStatus !== 'verified' ||
      mapping.blsSeriesId === null
    ) {
      continue;
    }
    const rawUnit = VERIFIED_BLS_RAW_UNITS[mapping.blsSeriesId];
    if (!rawUnit) {
      throw new Error(
        `Missing verified rawUnit metadata for BLS series ${mapping.blsSeriesId} (${mapping.indicatorId}).`,
      );
    }
    const companionId = mapping.blsCompanionSeriesId ?? null;
    if (companionId !== null && !VERIFIED_BLS_RAW_UNITS[companionId]) {
      throw new Error(
        `Missing verified rawUnit metadata for companion BLS series ${companionId} (${mapping.indicatorId}).`,
      );
    }

    const indicatorDef = REGISTRY_BY_ID.get(mapping.indicatorId);
    const indicatorName = indicatorDef?.name ?? mapping.code;

    primaryCatalog.push({
      indicatorId: mapping.indicatorId,
      code: mapping.code,
      indicatorName,
      blsSeriesId: mapping.blsSeriesId,
      blsCompanionSeriesId: companionId,
      seriesRole: 'primary',
      observationTransform: mapping.observationTransform,
      officialReleaseUrl: mapping.officialReleaseUrl,
      rawUnit,
    });

    if (companionId !== null) {
      companionTargets.push({
        indicatorId: mapping.indicatorId,
        code: mapping.code,
        indicatorName: `${indicatorName} (Supporting Companion Level)`,
        blsSeriesId: companionId,
        blsCompanionSeriesId: null,
        seriesRole: 'companion',
        observationTransform: 'direct_reported',
        officialReleaseUrl: mapping.officialReleaseUrl,
        rawUnit: VERIFIED_BLS_RAW_UNITS[companionId],
      });
    }
  }

  return { primaryCatalog, companionTargets };
}

const BUILT_BLS_CATALOG = buildVerifiedCatalog();

const VERIFIED_BLS_CATALOG: readonly VerifiedBlsSeriesTarget[] =
  BUILT_BLS_CATALOG.primaryCatalog;

const VERIFIED_BLS_COMPANION_TARGETS: readonly VerifiedBlsSeriesTarget[] =
  BUILT_BLS_CATALOG.companionTargets;

const VERIFIED_BY_SERIES_ID = new Map<string, VerifiedBlsSeriesTarget>(
  [...VERIFIED_BLS_CATALOG, ...VERIFIED_BLS_COMPANION_TARGETS].map((item) => [
    item.blsSeriesId,
    item,
  ]),
);

const VERIFIED_BY_INDICATOR_ID = new Map(
  VERIFIED_BLS_CATALOG.map((item) => [item.indicatorId, item]),
);

const VERIFIED_COMPANION_BY_INDICATOR_ID = new Map(
  VERIFIED_BLS_COMPANION_TARGETS.map((item) => [item.indicatorId, item]),
);

// Stateful quota, throttling, coalescing, and health tracking (in-memory only, zero Firestore writes)
let quotaDayKey = '';
let queriesUsedToday = 0;
let recentRequestTimestampsMs: number[] = [];
let nextAllowedDispatchAtMs = 0;
let throttleChain: Promise<void> = Promise.resolve();
let lastSuccessfulFetchAt: string | null = null;
let lastSuccessfulSeriesIds: string[] = [];
let lastError: BlsConnectorError | null = null;

const GET_CACHE_STORAGE_PREFIX = 'ophicialfx:bls:get:v1:';
const QUOTA_STORAGE_KEY = 'ophicialfx:bls:quota:v1';

interface CachedBlsGetEntry {
  result: Omit<BlsBrowserGetSuccess, 'fromCache' | 'coalesced'>;
  cachedAtMs: number;
  expiresAtMs: number;
}

const inFlightRequests = new Map<string, Promise<BlsBatchFetchResult>>();
const inFlightGetRequests = new Map<string, Promise<BlsBrowserGetResult>>();
const getResponseCache = new Map<string, CachedBlsGetEntry>();

function getSafeSessionStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      return window.sessionStorage;
    }
  } catch {
    // Ignore storage access errors in restricted browser contexts
  }
  return null;
}

function persistDailyCounter(dayKey: string, count: number): void {
  const storage = getSafeSessionStorage();
  if (!storage) return;
  try {
    storage.setItem(QUOTA_STORAGE_KEY, JSON.stringify({ dayKey, count }));
  } catch {
    // Ignore storage quota errors
  }
}

function readPersistedDailyCounter(dayKey: string): number {
  const storage = getSafeSessionStorage();
  if (!storage) return 0;
  try {
    const raw = storage.getItem(QUOTA_STORAGE_KEY);
    if (!raw) return 0;
    const parsed = JSON.parse(raw) as { dayKey?: unknown; count?: unknown };
    if (
      parsed.dayKey === dayKey &&
      typeof parsed.count === 'number' &&
      Number.isInteger(parsed.count) &&
      parsed.count >= 0
    ) {
      return parsed.count;
    }
  } catch {
    // Ignore corrupted quota storage
  }
  return 0;
}

function toUtcDayKey(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

function syncDailyCounter(nowMs: number): void {
  const today = toUtcDayKey(nowMs);
  if (quotaDayKey !== today) {
    quotaDayKey = today;
    queriesUsedToday = readPersistedDailyCounter(today);
    recentRequestTimestampsMs = [];
  } else {
    const persistedCount = readPersistedDailyCounter(today);
    if (persistedCount > queriesUsedToday) {
      queriesUsedToday = persistedCount;
    }
  }
}

function pruneSlidingWindow(nowMs: number): void {
  const cutoff = nowMs - BLS_V1_LIMITS.rateLimitWindowMs;
  recentRequestTimestampsMs = recentRequestTimestampsMs.filter(
    (ts) => ts > cutoff,
  );
}

function sleep(ms: number): Promise<void> {
  if (ms <= 0) {
    return Promise.resolve();
  }
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function recordError(error: BlsConnectorError): BlsConnectorError {
  lastError = error;
  return error;
}

function buildError(
  code: BlsConnectorErrorCode,
  message: string,
  nowMs: number,
  extra?: Partial<Omit<BlsConnectorError, 'code' | 'message' | 'occurredAt'>>,
): BlsConnectorError {
  return {
    code,
    message,
    occurredAt: new Date(nowMs).toISOString(),
    ...extra,
  };
}

export function getVerifiedBlsSeriesCatalog(): readonly VerifiedBlsSeriesTarget[] {
  return VERIFIED_BLS_CATALOG;
}

export function getVerifiedBlsTargetBySeriesId(
  blsSeriesId: string,
): VerifiedBlsSeriesTarget | null {
  return VERIFIED_BY_SERIES_ID.get(blsSeriesId) ?? null;
}

export function getVerifiedBlsTargetByIndicatorId(
  indicatorId: string,
): VerifiedBlsSeriesTarget | null {
  return VERIFIED_BY_INDICATOR_ID.get(indicatorId) ?? null;
}

export function getVerifiedBlsCompanionTargetByIndicatorId(
  indicatorId: string,
): VerifiedBlsSeriesTarget | null {
  return VERIFIED_COMPANION_BY_INDICATOR_ID.get(indicatorId) ?? null;
}

export function getBlsConnectorStatus(
  nowFn: () => number = Date.now,
): BlsConnectorStatus {
  const nowMs = nowFn();
  syncDailyCounter(nowMs);
  pruneSlidingWindow(nowMs);

  return {
    endpoint: BLS_API_V1_ENDPOINT,
    apiVersion: 'v1-unregistered',
    verifiedSeriesCount: VERIFIED_BLS_CATALOG.length,
    queriesUsedToday,
    dailyQueryLimit: BLS_V1_LIMITS.maxDailyQueries,
    queriesRemainingToday: Math.max(
      0,
      BLS_V1_LIMITS.maxDailyQueries - queriesUsedToday,
    ),
    quotaDayKey,
    requestsInCurrent10sWindow: recentRequestTimestampsMs.length,
    maxRequestsPer10Seconds: BLS_V1_LIMITS.maxRequestsPer10Seconds,
    inFlightCount: inFlightRequests.size + inFlightGetRequests.size,
    lastSuccessfulFetchAt,
    lastSuccessfulSeriesIds: [...lastSuccessfulSeriesIds],
    lastError,
  };
}

export function buildBlsV1GetSeriesUrl(blsSeriesId: string): string {
  return `${BLS_API_V1_ENDPOINT}${encodeURIComponent(blsSeriesId)}`;
}

export function clearBlsGetCache(seriesId?: string): void {
  const storage = getSafeSessionStorage();
  if (seriesId !== undefined) {
    const trimmed = seriesId.trim();
    getResponseCache.delete(trimmed);
    try {
      storage?.removeItem(`${GET_CACHE_STORAGE_PREFIX}${trimmed}`);
    } catch {
      // Ignore storage errors
    }
    return;
  }

  getResponseCache.clear();
  if (storage) {
    try {
      for (const seriesId of VERIFIED_BY_SERIES_ID.keys()) {
        storage.removeItem(`${GET_CACHE_STORAGE_PREFIX}${seriesId}`);
      }
    } catch {
      // Ignore storage errors
    }
  }
}

/**
 * Resets module quota, throttling, coalescing, cache, and status state for deterministic testing.
 */
export function resetBlsConnectorStateForTesting(): void {
  quotaDayKey = '';
  queriesUsedToday = 0;
  recentRequestTimestampsMs = [];
  nextAllowedDispatchAtMs = 0;
  throttleChain = Promise.resolve();
  lastSuccessfulFetchAt = null;
  lastSuccessfulSeriesIds = [];
  lastError = null;
  inFlightRequests.clear();
  inFlightGetRequests.clear();
  clearBlsGetCache();
  try {
    getSafeSessionStorage()?.removeItem(QUOTA_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeBlsFootnotes(
  rawFootnotes: unknown,
  seriesId: string,
): OfficialObservationFootnote[] {
  if (rawFootnotes === undefined) {
    return [];
  }
  if (!Array.isArray(rawFootnotes)) {
    throw new Error(
      `Malformed footnotes field for BLS series ${seriesId}: expected array.`,
    );
  }

  const normalized: OfficialObservationFootnote[] = [];
  for (const item of rawFootnotes) {
    if (!isPlainObject(item)) {
      throw new Error(
        `Malformed footnote entry for BLS series ${seriesId}: expected object.`,
      );
    }

    const rawCode = item.code;
    const rawText = item.text;
    if (
      rawCode !== undefined &&
      rawCode !== null &&
      typeof rawCode !== 'string'
    ) {
      throw new Error(
        `Malformed footnote code for BLS series ${seriesId}: expected string.`,
      );
    }
    if (
      rawText !== undefined &&
      rawText !== null &&
      typeof rawText !== 'string'
    ) {
      throw new Error(
        `Malformed footnote text for BLS series ${seriesId}: expected string.`,
      );
    }

    const code = typeof rawCode === 'string' && rawCode.trim() !== ''
      ? rawCode.trim()
      : null;
    const text = typeof rawText === 'string' && rawText.trim() !== ''
      ? rawText.trim()
      : null;

    // BLS includes [{}] on observations without footnotes; keep only non-empty entries
    if (code !== null || text !== null) {
      normalized.push({ code, text });
    }
  }

  return normalized;
}

function parseBlsObservationValue(
  rawInput: unknown,
  seriesId: string,
): {
  rawValue: number | null;
  validationStatus: 'valid' | 'missing_value';
} {
  if (rawInput === undefined || rawInput === null) {
    return { rawValue: null, validationStatus: 'missing_value' };
  }

  if (typeof rawInput === 'number') {
    if (!Number.isFinite(rawInput)) {
      throw new Error(
        `Non-finite numeric value for BLS series ${seriesId}.`,
      );
    }
    return {
      rawValue: Object.is(rawInput, -0) ? 0 : rawInput,
      validationStatus: 'valid',
    };
  }

  if (typeof rawInput !== 'string') {
    throw new Error(
      `Unexpected observation value type (${typeof rawInput}) for BLS series ${seriesId}.`,
    );
  }

  const trimmed = rawInput.trim();
  const upper = trimmed.toUpperCase();
  if (
    trimmed === '' ||
    trimmed === '-' ||
    trimmed === '.' ||
    upper === 'NA' ||
    upper === 'N/A'
  ) {
    return { rawValue: null, validationStatus: 'missing_value' };
  }

  if (!STRICT_NUMERIC_PATTERN.test(trimmed)) {
    throw new Error(
      `Malformed non-numeric observation value "${trimmed}" for BLS series ${seriesId}.`,
    );
  }

  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) {
    throw new Error(
      `Out-of-range numeric observation value "${trimmed}" for BLS series ${seriesId}.`,
    );
  }

  return {
    rawValue: Object.is(parsed, -0) ? 0 : parsed,
    validationStatus: 'valid',
  };
}

function normalizeMessages(rawMessages: unknown): string[] {
  if (rawMessages === undefined || rawMessages === null) {
    return [];
  }
  if (!Array.isArray(rawMessages)) {
    return [String(rawMessages)];
  }
  return rawMessages
    .map((msg) => (typeof msg === 'string' ? msg.trim() : String(msg)))
    .filter((msg) => msg.length > 0);
}

function validateAndNormalizeBlsPayload(
  payload: unknown,
  requestedTargets: VerifiedBlsSeriesTarget[],
  startYear: number,
  endYear: number,
  retrievedAt: string,
  nowMs: number,
):
  | { ok: true; data: Omit<BlsBatchFetchSuccess, 'ok' | 'coalesced'> }
  | { ok: false; error: BlsConnectorError } {
  if (!isPlainObject(payload)) {
    return {
      ok: false,
      error: buildError(
        'MALFORMED_RESPONSE',
        'BLS API response root must be a JSON object.',
        nowMs,
      ),
    };
  }

  const envelope = payload as InternalRawBlsPayload;
  if (typeof envelope.status !== 'string' || envelope.status.trim() === '') {
    return {
      ok: false,
      error: buildError(
        'MALFORMED_RESPONSE',
        'BLS API response missing required string status field.',
        nowMs,
      ),
    };
  }

  const blsMessages = normalizeMessages(envelope.message);

  if (envelope.status !== 'REQUEST_SUCCEEDED') {
    const joined = blsMessages.join(' | ');
    const isQuotaMessage = /daily threshold|exceeded|too many/i.test(joined);
    return {
      ok: false,
      error: buildError(
        isQuotaMessage ? 'RATE_LIMITED' : 'BLS_API_ERROR',
        `BLS API returned status "${envelope.status}"${joined ? `: ${joined}` : '.'}`,
        nowMs,
        {
          blsStatus: envelope.status,
          blsMessages,
        },
      ),
    };
  }

  // Flag explicit invalid-series warnings returned in BLS message array
  const invalidSeriesMessage = blsMessages.find((msg) =>
    /(does not exist|invalid series|unable to process series)/i.test(msg),
  );
  if (invalidSeriesMessage) {
    return {
      ok: false,
      error: buildError(
        'INVALID_SERIES_ID',
        `BLS API rejected series in request: ${invalidSeriesMessage}`,
        nowMs,
        {
          blsStatus: 'REQUEST_SUCCEEDED',
          blsMessages,
        },
      ),
    };
  }

  if (!isPlainObject(envelope.Results) || !Array.isArray(envelope.Results.series)) {
    return {
      ok: false,
      error: buildError(
        'MALFORMED_RESPONSE',
        'BLS API response missing Results.series array.',
        nowMs,
        {
          blsStatus: 'REQUEST_SUCCEEDED',
          blsMessages,
        },
      ),
    };
  }

  const requestedById = new Map(
    requestedTargets.map((target) => [target.blsSeriesId, target]),
  );
  const seenReturnedIds = new Set<string>();
  const seriesResultsById = new Map<string, BlsSeriesFetchResult>();

  for (const rawSeries of envelope.Results.series) {
    if (!isPlainObject(rawSeries)) {
      return {
        ok: false,
        error: buildError(
          'MALFORMED_RESPONSE',
          'BLS API Results.series contains a non-object entry.',
          nowMs,
        ),
      };
    }

    if (typeof rawSeries.seriesID !== 'string' || rawSeries.seriesID.trim() === '') {
      return {
        ok: false,
        error: buildError(
          'MALFORMED_RESPONSE',
          'BLS API series entry missing seriesID string.',
          nowMs,
        ),
      };
    }

    const seriesId = rawSeries.seriesID.trim();
    const target = requestedById.get(seriesId);
    if (!target) {
      return {
        ok: false,
        error: buildError(
          'SERIES_MISMATCH',
          `BLS API returned unexpected seriesID "${seriesId}" not present in request.`,
          nowMs,
          { blsStatus: 'REQUEST_SUCCEEDED', blsMessages },
        ),
      };
    }

    if (seenReturnedIds.has(seriesId)) {
      return {
        ok: false,
        error: buildError(
          'MALFORMED_RESPONSE',
          `BLS API returned duplicate entries for seriesID "${seriesId}".`,
          nowMs,
        ),
      };
    }
    seenReturnedIds.add(seriesId);

    if (!Array.isArray(rawSeries.data)) {
      return {
        ok: false,
        error: buildError(
          'MALFORMED_RESPONSE',
          `BLS API series "${seriesId}" missing observations data array.`,
          nowMs,
        ),
      };
    }

    const normalizedObservations: NormalizedOfficialObservation[] = [];
    let validCount = 0;
    let missingValueCount = 0;

    for (const rawPoint of rawSeries.data) {
      if (!isPlainObject(rawPoint)) {
        return {
          ok: false,
          error: buildError(
            'MALFORMED_RESPONSE',
            `BLS series "${seriesId}" contains a non-object observation item.`,
            nowMs,
          ),
        };
      }

      if (
        typeof rawPoint.year !== 'string' ||
        !VALID_BLS_YEAR_PATTERN.test(rawPoint.year.trim())
      ) {
        return {
          ok: false,
          error: buildError(
            'MALFORMED_RESPONSE',
            `BLS series "${seriesId}" contains invalid observation year "${String(rawPoint.year)}".`,
            nowMs,
          ),
        };
      }

      const observationYear = Number(rawPoint.year.trim());
      if (observationYear < 1900 || observationYear > 2100) {
        return {
          ok: false,
          error: buildError(
            'MALFORMED_RESPONSE',
            `BLS series "${seriesId}" observation year ${observationYear} out of valid range.`,
            nowMs,
          ),
        };
      }

      if (
        typeof rawPoint.period !== 'string' ||
        !VALID_BLS_PERIOD_PATTERN.test(rawPoint.period.trim())
      ) {
        return {
          ok: false,
          error: buildError(
            'MALFORMED_RESPONSE',
            `BLS series "${seriesId}" contains invalid observation period "${String(rawPoint.period)}".`,
            nowMs,
          ),
        };
      }

      const observationPeriod = rawPoint.period.trim();

      let parsedValue: {
        rawValue: number | null;
        validationStatus: 'valid' | 'missing_value';
      };
      let footnotes: OfficialObservationFootnote[];
      try {
        parsedValue = parseBlsObservationValue(rawPoint.value, seriesId);
        footnotes = normalizeBlsFootnotes(rawPoint.footnotes, seriesId);
      } catch (err) {
        return {
          ok: false,
          error: buildError(
            'MALFORMED_RESPONSE',
            err instanceof Error ? err.message : String(err),
            nowMs,
          ),
        };
      }

      if (parsedValue.validationStatus === 'valid') {
        validCount += 1;
      } else {
        missingValueCount += 1;
      }

      normalizedObservations.push({
        indicatorId: target.indicatorId,
        officialSeriesId: target.blsSeriesId,
        sourceAgency: BLS_SOURCE_AGENCY,
        observationYear,
        observationPeriod,
        rawValue: parsedValue.rawValue,
        unit: target.rawUnit,
        sourceUrl: target.officialReleaseUrl,
        retrievedAt,
        validationStatus: parsedValue.validationStatus,
        footnotes,
      });
    }

    seriesResultsById.set(seriesId, {
      indicatorId: target.indicatorId,
      code: target.code,
      officialSeriesId: target.blsSeriesId,
      rawUnit: target.rawUnit,
      sourceUrl: target.officialReleaseUrl,
      observations: normalizedObservations,
      validCount,
      missingValueCount,
      isEmpty: normalizedObservations.length === 0,
    });
  }

  for (const target of requestedTargets) {
    if (!seenReturnedIds.has(target.blsSeriesId)) {
      return {
        ok: false,
        error: buildError(
          'SERIES_MISMATCH',
          `BLS API response omitted requested seriesID "${target.blsSeriesId}".`,
          nowMs,
          { blsStatus: 'REQUEST_SUCCEEDED', blsMessages },
        ),
      };
    }
  }

  const orderedSeriesResults = requestedTargets.map(
    (target) => seriesResultsById.get(target.blsSeriesId)!,
  );
  const allObservations = orderedSeriesResults.flatMap(
    (entry) => entry.observations,
  );

  return {
    ok: true,
    data: {
      retrievedAt,
      startYear,
      endYear,
      requestedSeriesIds: requestedTargets.map((t) => t.blsSeriesId),
      blsStatus: 'REQUEST_SUCCEEDED',
      blsMessages,
      observations: allObservations,
      seriesResults: orderedSeriesResults,
    },
  };
}

function resolveRequestedTargets(
  params: FetchBlsObservationsParams,
  nowMs: number,
):
  | { ok: true; targets: VerifiedBlsSeriesTarget[] }
  | { ok: false; error: BlsConnectorError } {
  const dedupedTargets: VerifiedBlsSeriesTarget[] = [];
  const seenSeriesIds = new Set<string>();

  const rawIndicatorIds = params.indicatorIds ?? [];
  const rawSeriesIds = params.seriesIds ?? [];

  if (
    rawIndicatorIds.length + rawSeriesIds.length >
    BLS_V1_LIMITS.maxSeriesPerRequest
  ) {
    return {
      ok: false,
      error: buildError(
        'REQUEST_LIMIT_EXCEEDED',
        `BLS API v1 supports at most ${BLS_V1_LIMITS.maxSeriesPerRequest} series per request (requested ${rawIndicatorIds.length + rawSeriesIds.length}).`,
        nowMs,
      ),
    };
  }

  for (const indicatorId of rawIndicatorIds) {
    const trimmed = indicatorId.trim();
    const target = VERIFIED_BY_INDICATOR_ID.get(trimmed);
    if (!target) {
      return {
        ok: false,
        error: buildError(
          'INVALID_SERIES_ID',
          `Indicator "${trimmed}" has no verified BLS series mapping in officialSeriesMap.`,
          nowMs,
        ),
      };
    }
    if (!seenSeriesIds.has(target.blsSeriesId)) {
      seenSeriesIds.add(target.blsSeriesId);
      dedupedTargets.push(target);
    }
  }

  for (const seriesId of rawSeriesIds) {
    const trimmed = seriesId.trim();
    const target = VERIFIED_BY_SERIES_ID.get(trimmed);
    if (!target) {
      return {
        ok: false,
        error: buildError(
          'INVALID_SERIES_ID',
          `BLS series ID "${trimmed}" is not present and verified in officialSeriesMap.`,
          nowMs,
        ),
      };
    }
    if (!seenSeriesIds.has(target.blsSeriesId)) {
      seenSeriesIds.add(target.blsSeriesId);
      dedupedTargets.push(target);
    }
  }

  if (dedupedTargets.length === 0) {
    return {
      ok: false,
      error: buildError(
        'INVALID_SERIES_ID',
        'At least one verified BLS series ID or indicator ID is required.',
        nowMs,
      ),
    };
  }

  if (dedupedTargets.length > BLS_V1_LIMITS.maxSeriesPerRequest) {
    return {
      ok: false,
      error: buildError(
        'REQUEST_LIMIT_EXCEEDED',
        `BLS API v1 supports at most ${BLS_V1_LIMITS.maxSeriesPerRequest} series per request (requested ${dedupedTargets.length}).`,
        nowMs,
      ),
    };
  }

  if (
    !Number.isInteger(params.startYear) ||
    !Number.isInteger(params.endYear) ||
    params.startYear < 1900 ||
    params.endYear > 2100 ||
    params.startYear > params.endYear
  ) {
    return {
      ok: false,
      error: buildError(
        'REQUEST_LIMIT_EXCEEDED',
        `Invalid BLS year range ${String(params.startYear)}–${String(params.endYear)}.`,
        nowMs,
      ),
    };
  }

  const yearSpan = params.endYear - params.startYear + 1;
  if (yearSpan > BLS_V1_LIMITS.maxYearsPerRequest) {
    return {
      ok: false,
      error: buildError(
        'REQUEST_LIMIT_EXCEEDED',
        `BLS API v1 supports at most ${BLS_V1_LIMITS.maxYearsPerRequest} calendar years per request (requested ${yearSpan} years: ${params.startYear}–${params.endYear}).`,
        nowMs,
      ),
    };
  }

  return { ok: true, targets: dedupedTargets };
}

function parseRetryAfterSeconds(headers: Headers | undefined): number | null {
  const raw = headers?.get?.('retry-after');
  if (!raw) {
    return null;
  }
  const numeric = Number(raw);
  if (Number.isFinite(numeric) && numeric >= 0) {
    return numeric;
  }
  return null;
}

function reserveQuotaAndThrottle<T>(
  minIntervalMs: number,
  nowFn: () => number,
  task: () => Promise<T>,
): Promise<
  | { reserved: true; result: T }
  | { reserved: false; error: BlsConnectorError }
> {
  const run = throttleChain.then(async () => {
    const startNow = nowFn();
    const waitMs = Math.max(0, nextAllowedDispatchAtMs - startNow);
    if (waitMs > 0) {
      await sleep(waitMs);
    }

    const nowMs = nowFn();
    syncDailyCounter(nowMs);
    pruneSlidingWindow(nowMs);

    if (queriesUsedToday >= BLS_V1_LIMITS.maxDailyQueries) {
      return {
        reserved: false as const,
        error: buildError(
          'DAILY_LIMIT_EXCEEDED',
          `BLS API v1 daily query limit (${BLS_V1_LIMITS.maxDailyQueries}/day) reached for ${quotaDayKey}.`,
          nowMs,
        ),
      };
    }

    if (
      recentRequestTimestampsMs.length >= BLS_V1_LIMITS.maxRequestsPer10Seconds
    ) {
      return {
        reserved: false as const,
        error: buildError(
          'RATE_LIMIT_WINDOW_EXCEEDED',
          `BLS API v1 rate window limit (${BLS_V1_LIMITS.maxRequestsPer10Seconds} requests per 10 seconds) reached.`,
          nowMs,
        ),
      };
    }

    queriesUsedToday += 1;
    persistDailyCounter(quotaDayKey, queriesUsedToday);
    recentRequestTimestampsMs.push(nowMs);
    nextAllowedDispatchAtMs = nowMs + minIntervalMs;

    const result = await task();
    return { reserved: true as const, result };
  });

  throttleChain = run.then(
    () => undefined,
    () => undefined,
  );

  return run;
}

function combineAbortSignals(
  externalSignal: AbortSignal | undefined,
  timeoutMs: number,
): {
  signal: AbortSignal;
  didTimeout: () => boolean;
  cleanup: () => void;
} {
  const controller = new AbortController();
  let timedOut = false;

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error(`Request timed out after ${timeoutMs}ms`));
  }, timeoutMs);

  const onExternalAbort = () => {
    controller.abort(externalSignal?.reason);
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason);
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    cleanup: () => {
      clearTimeout(timer);
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
    },
  };
}

/**
 * Fetches verified official BLS series observations using the unregistered v1 POST JSON endpoint.
 * Includes in-flight request coalescing, conservative throttling, daily/10s quota enforcement,
 * bounded transient retry, and strict schema validation without Firestore writes.
 */
export async function fetchVerifiedBlsObservations(
  params: FetchBlsObservationsParams,
  options: BlsConnectorOptions = {},
): Promise<BlsBatchFetchResult> {
  const nowFn = options.nowFn ?? Date.now;
  const startNowMs = nowFn();

  if (options.signal?.aborted) {
    const err = recordError(
      buildError('ABORTED', 'BLS request aborted before execution.', startNowMs),
    );
    return { ok: false, error: err, coalesced: false };
  }

  const targetResolution = resolveRequestedTargets(params, startNowMs);
  if (!targetResolution.ok) {
    const err = recordError(targetResolution.error);
    return { ok: false, error: err, coalesced: false };
  }

  const targets = targetResolution.targets;
  const canonicalSeriesKey = [...targets]
    .map((t) => t.blsSeriesId)
    .sort()
    .join(',');
  const coalescingKey = `${canonicalSeriesKey}:${params.startYear}:${params.endYear}`;

  const existingInFlight = inFlightRequests.get(coalescingKey);
  if (existingInFlight) {
    const sharedResult = await existingInFlight;
    if (sharedResult.ok) {
      return { ...sharedResult, coalesced: true };
    }
    return { ...sharedResult, coalesced: true };
  }

  const fetchImpl = options.fetchFn ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    const err = recordError(
      buildError(
        'NETWORK_ERROR',
        'Fetch API is unavailable in the current runtime environment.',
        startNowMs,
      ),
    );
    return { ok: false, error: err, coalesced: false };
  }

  const timeoutMs = options.timeoutMs ?? BLS_V1_LIMITS.defaultTimeoutMs;
  const maxRetries = Math.max(
    0,
    options.maxRetries ?? BLS_V1_LIMITS.defaultMaxRetries,
  );
  const retryDelayMs = Math.max(
    0,
    options.retryDelayMs ?? BLS_V1_LIMITS.defaultRetryDelayMs,
  );
  const minRequestIntervalMs = Math.max(
    0,
    options.minRequestIntervalMs ?? BLS_V1_LIMITS.defaultMinRequestIntervalMs,
  );

  const requestBody = JSON.stringify({
    seriesid: targets.map((t) => t.blsSeriesId),
    startyear: String(params.startYear),
    endyear: String(params.endYear),
  });

  const executeAttemptedFetch = async (): Promise<BlsBatchFetchResult> => {
    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      if (attempt > 0 && retryDelayMs > 0) {
        await sleep(retryDelayMs * attempt);
      }

      const scheduled = await reserveQuotaAndThrottle(
        minRequestIntervalMs,
        nowFn,
        async (): Promise<
          | { retryable: false; outcome: BlsBatchFetchResult }
          | { retryable: true; outcome: BlsBatchFetchFailure }
        > => {
          const { signal, didTimeout, cleanup } = combineAbortSignals(
            options.signal,
            timeoutMs,
          );

          try {
            const response = await fetchImpl(BLS_API_V1_ENDPOINT, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Accept: 'application/json',
              },
              body: requestBody,
              signal,
            });

            const attemptNowMs = nowFn();

            if (response.status === 429) {
              const retryAfterSeconds = parseRetryAfterSeconds(response.headers);
              const err = recordError(
                buildError(
                  'RATE_LIMITED',
                  'BLS API returned HTTP 429 Too Many Requests. No automatic retry was executed to preserve daily quota.',
                  attemptNowMs,
                  {
                    httpStatus: 429,
                    retryAfterSeconds,
                  },
                ),
              );
              return {
                retryable: false,
                outcome: { ok: false, error: err, coalesced: false },
              };
            }

            if (!response.ok) {
              const transientHttp =
                response.status === 502 ||
                response.status === 503 ||
                response.status === 504;
              const err = buildError(
                'HTTP_ERROR',
                `BLS API returned HTTP ${response.status} ${response.statusText || ''}`.trim(),
                attemptNowMs,
                { httpStatus: response.status },
              );
              return {
                retryable: transientHttp,
                outcome: { ok: false, error: err, coalesced: false },
              };
            }

            let jsonPayload: unknown;
            try {
              jsonPayload = await response.json();
            } catch {
              const err = recordError(
                buildError(
                  'MALFORMED_RESPONSE',
                  'BLS API returned invalid JSON body.',
                  attemptNowMs,
                  { httpStatus: response.status },
                ),
              );
              return {
                retryable: false,
                outcome: { ok: false, error: err, coalesced: false },
              };
            }

            const retrievedAt = new Date(attemptNowMs).toISOString();
            const validated = validateAndNormalizeBlsPayload(
              jsonPayload,
              targets,
              params.startYear,
              params.endYear,
              retrievedAt,
              attemptNowMs,
            );

            if (!validated.ok) {
              const err = recordError(validated.error);
              return {
                retryable: false,
                outcome: { ok: false, error: err, coalesced: false },
              };
            }

            lastSuccessfulFetchAt = retrievedAt;
            lastSuccessfulSeriesIds = [...validated.data.requestedSeriesIds];
            lastError = null;

            return {
              retryable: false,
              outcome: {
                ok: true,
                ...validated.data,
                coalesced: false,
              },
            };
          } catch (rawError) {
            const failNowMs = nowFn();
            if (didTimeout()) {
              const err = buildError(
                'TIMEOUT',
                `BLS API request timed out after ${timeoutMs}ms.`,
                failNowMs,
              );
              return {
                retryable: true,
                outcome: { ok: false, error: err, coalesced: false },
              };
            }

            if (options.signal?.aborted) {
              const err = recordError(
                buildError(
                  'ABORTED',
                  'BLS API request was cancelled.',
                  failNowMs,
                ),
              );
              return {
                retryable: false,
                outcome: { ok: false, error: err, coalesced: false },
              };
            }

            const rawMessage =
              rawError instanceof Error ? rawError.message : String(rawError);
            const isBrowserRuntime = typeof window !== 'undefined';
            const isCorsSuspected =
              isBrowserRuntime &&
              rawError instanceof TypeError &&
              /fetch|cors|network/i.test(rawMessage);

            const err = buildError(
              'NETWORK_ERROR',
              isCorsSuspected
                ? `Browser fetch to ${BLS_API_V1_ENDPOINT} failed (likely CORS preflight rejection: api.bls.gov requires Content-Type: application/json on POST and returns HTTP 405 without CORS preflight headers on OPTIONS): ${rawMessage}`
                : `BLS API network error: ${rawMessage}`,
              failNowMs,
              { isBrowserCorsSuspected: isCorsSuspected },
            );

            return {
              retryable: !isCorsSuspected,
              outcome: { ok: false, error: err, coalesced: false },
            };
          } finally {
            cleanup();
          }
        },
      );

      if (!scheduled.reserved) {
        const err = recordError(scheduled.error);
        return { ok: false, error: err, coalesced: false };
      }

      if (!scheduled.result.retryable || attempt >= maxRetries) {
        if (!scheduled.result.outcome.ok) {
          recordError(scheduled.result.outcome.error);
        }
        return scheduled.result.outcome;
      }
    }

    const fallbackErr = recordError(
      buildError(
        'NETWORK_ERROR',
        'BLS API request exhausted retry budget.',
        nowFn(),
      ),
    );
    return { ok: false, error: fallbackErr, coalesced: false };
  };

  const promise = executeAttemptedFetch().finally(() => {
    if (inFlightRequests.get(coalescingKey) === promise) {
      inFlightRequests.delete(coalescingKey);
    }
  });

  inFlightRequests.set(coalescingKey, promise);
  return promise;
}

function readCachedBlsGetEntry(
  seriesId: string,
  nowMs: number,
): CachedBlsGetEntry | null {
  const inMem = getResponseCache.get(seriesId);
  if (inMem) {
    if (nowMs < inMem.expiresAtMs) {
      return inMem;
    }
    getResponseCache.delete(seriesId);
  }

  const storage = getSafeSessionStorage();
  if (!storage) {
    return null;
  }

  const storageKey = `${GET_CACHE_STORAGE_PREFIX}${seriesId}`;
  try {
    const raw = storage.getItem(storageKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedBlsGetEntry>;
    if (
      !parsed ||
      typeof parsed.cachedAtMs !== 'number' ||
      typeof parsed.expiresAtMs !== 'number' ||
      !isPlainObject(parsed.result) ||
      parsed.result.officialSeriesId !== seriesId ||
      !Array.isArray(parsed.result.observations)
    ) {
      storage.removeItem(storageKey);
      return null;
    }
    if (nowMs >= parsed.expiresAtMs) {
      storage.removeItem(storageKey);
      return null;
    }
    const validEntry = parsed as CachedBlsGetEntry;
    getResponseCache.set(seriesId, validEntry);
    return validEntry;
  } catch {
    try {
      storage.removeItem(storageKey);
    } catch {
      // Ignore storage errors
    }
    return null;
  }
}

function writeCachedBlsGetEntry(entry: CachedBlsGetEntry): void {
  const seriesId = entry.result.officialSeriesId;
  getResponseCache.set(seriesId, entry);
  const storage = getSafeSessionStorage();
  if (!storage) return;
  try {
    storage.setItem(
      `${GET_CACHE_STORAGE_PREFIX}${seriesId}`,
      JSON.stringify(entry),
    );
  } catch {
    // Ignore storage quota errors
  }
}

export function getBlsGetCacheEntrySummary(
  blsSeriesId: string,
  nowFn: () => number = Date.now,
): BlsGetCacheEntrySummary | null {
  const trimmed = blsSeriesId.trim();
  const entry = readCachedBlsGetEntry(trimmed, nowFn());
  if (!entry) {
    return null;
  }
  return {
    officialSeriesId: entry.result.officialSeriesId,
    indicatorId: entry.result.indicatorId,
    cachedAt: entry.result.cachedAt,
    expiresAt: entry.result.expiresAt,
    isFresh: true,
    observationCount: entry.result.observations.length,
    yearsCovered: [...entry.result.yearsCovered],
  };
}

function resolveSingleVerifiedBlsTarget(
  params: FetchBlsBrowserGetParams,
  nowMs: number,
):
  | { ok: true; target: VerifiedBlsSeriesTarget }
  | { ok: false; error: BlsConnectorError } {
  const seriesInput = params.seriesId?.trim();
  const indicatorInput = params.indicatorId?.trim();

  if (!seriesInput && !indicatorInput) {
    return {
      ok: false,
      error: buildError(
        'INVALID_SERIES_ID',
        'A verified BLS seriesId or indicatorId is required for GET transport.',
        nowMs,
      ),
    };
  }

  let bySeries: VerifiedBlsSeriesTarget | undefined;
  let byIndicator: VerifiedBlsSeriesTarget | undefined;

  if (seriesInput) {
    bySeries = VERIFIED_BY_SERIES_ID.get(seriesInput);
    if (!bySeries) {
      return {
        ok: false,
        error: buildError(
          'INVALID_SERIES_ID',
          `BLS series ID "${seriesInput}" is not present and verified in officialSeriesMap.`,
          nowMs,
        ),
      };
    }
  }

  if (indicatorInput) {
    byIndicator = VERIFIED_BY_INDICATOR_ID.get(indicatorInput);
    if (!byIndicator) {
      return {
        ok: false,
        error: buildError(
          'INVALID_SERIES_ID',
          `Indicator "${indicatorInput}" has no verified BLS series mapping in officialSeriesMap.`,
          nowMs,
        ),
      };
    }
  }

  if (bySeries && byIndicator && bySeries.indicatorId !== byIndicator.indicatorId) {
    return {
      ok: false,
      error: buildError(
        'INVALID_SERIES_ID',
        `Provided indicatorId "${indicatorInput}" does not match BLS seriesId "${seriesInput}".`,
        nowMs,
      ),
    };
  }

  return { ok: true, target: (bySeries ?? byIndicator)! };
}

/**
 * Browser-compatible CORS simple-request transport for BLS Public Data API v1.
 *
 * Uses strictly `GET https://api.bls.gov/publicAPI/v1/timeseries/data/{seriesId}`
 * with NO custom request headers and NO request body so browsers do not send an
 * `OPTIONS` preflight (which `api.bls.gov` rejects with HTTP 405).
 *
 * Limitation: Returns one verified series per call and only the latest 3 calendar years.
 * Never writes to Firestore and never treats missing observations as zero.
 */
export async function fetchVerifiedBlsSeriesViaBrowserGet(
  params: FetchBlsBrowserGetParams,
  options: BlsBrowserGetOptions = {},
): Promise<BlsBrowserGetResult> {
  const nowFn = options.nowFn ?? Date.now;
  const startNowMs = nowFn();

  if (options.signal?.aborted) {
    const err = recordError(
      buildError(
        'ABORTED',
        'BLS browser GET request aborted before execution.',
        startNowMs,
      ),
    );
    return { ok: false, transport: 'browser-get-v1', error: err, coalesced: false };
  }

  const targetResolution = resolveSingleVerifiedBlsTarget(params, startNowMs);
  if (!targetResolution.ok) {
    const err = recordError(targetResolution.error);
    return { ok: false, transport: 'browser-get-v1', error: err, coalesced: false };
  }

  const target = targetResolution.target;

  if (!options.forceRefresh) {
    const cached = readCachedBlsGetEntry(target.blsSeriesId, startNowMs);
    if (cached) {
      return {
        ...cached.result,
        fromCache: true,
        coalesced: false,
      };
    }
  }

  const existingInFlight = inFlightGetRequests.get(target.blsSeriesId);
  if (existingInFlight) {
    const shared = await existingInFlight;
    return { ...shared, coalesced: true };
  }

  const fetchImpl = options.fetchFn ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    const err = recordError(
      buildError(
        'NETWORK_ERROR',
        'Fetch API is unavailable in the current runtime environment.',
        startNowMs,
      ),
    );
    return { ok: false, transport: 'browser-get-v1', error: err, coalesced: false };
  }

  const timeoutMs = options.timeoutMs ?? BLS_V1_LIMITS.defaultTimeoutMs;
  const maxRetries = Math.max(
    0,
    options.maxRetries ?? BLS_V1_LIMITS.defaultMaxRetries,
  );
  const retryDelayMs = Math.max(
    0,
    options.retryDelayMs ?? BLS_V1_LIMITS.defaultRetryDelayMs,
  );
  const minRequestIntervalMs = Math.max(
    0,
    options.minRequestIntervalMs ?? BLS_V1_LIMITS.defaultMinRequestIntervalMs,
  );
  const cacheTtlMs = Math.max(
    0,
    options.cacheTtlMs ?? BLS_V1_LIMITS.defaultGetCacheTtlMs,
  );
  const requestUrl = buildBlsV1GetSeriesUrl(target.blsSeriesId);

  const executeGet = async (): Promise<BlsBrowserGetResult> => {
    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      if (attempt > 0 && retryDelayMs > 0) {
        await sleep(retryDelayMs * attempt);
      }

      const scheduled = await reserveQuotaAndThrottle(
        minRequestIntervalMs,
        nowFn,
        async (): Promise<
          | { retryable: false; outcome: BlsBrowserGetResult }
          | { retryable: true; outcome: BlsBrowserGetFailure }
        > => {
          const { signal, didTimeout, cleanup } = combineAbortSignals(
            options.signal,
            timeoutMs,
          );

          try {
            // Simple CORS GET: strictly NO custom headers and NO body (zero OPTIONS preflight)
            const response = await fetchImpl(requestUrl, {
              method: 'GET',
              signal,
            });

            const attemptNowMs = nowFn();

            if (response.status === 429) {
              const retryAfterSeconds = parseRetryAfterSeconds(response.headers);
              const err = recordError(
                buildError(
                  'RATE_LIMITED',
                  'BLS API returned HTTP 429 Too Many Requests on GET. No automatic retry was performed.',
                  attemptNowMs,
                  {
                    httpStatus: 429,
                    retryAfterSeconds,
                  },
                ),
              );
              return {
                retryable: false,
                outcome: {
                  ok: false,
                  transport: 'browser-get-v1',
                  error: err,
                  coalesced: false,
                },
              };
            }

            if (!response.ok) {
              const transientHttp =
                response.status === 502 ||
                response.status === 503 ||
                response.status === 504;
              const err = buildError(
                'HTTP_ERROR',
                `BLS GET API returned HTTP ${response.status} ${response.statusText || ''}`.trim(),
                attemptNowMs,
                { httpStatus: response.status },
              );
              return {
                retryable: transientHttp,
                outcome: {
                  ok: false,
                  transport: 'browser-get-v1',
                  error: err,
                  coalesced: false,
                },
              };
            }

            let jsonPayload: unknown;
            try {
              jsonPayload = await response.json();
            } catch {
              const err = recordError(
                buildError(
                  'MALFORMED_RESPONSE',
                  'BLS GET API returned invalid JSON body.',
                  attemptNowMs,
                  { httpStatus: response.status },
                ),
              );
              return {
                retryable: false,
                outcome: {
                  ok: false,
                  transport: 'browser-get-v1',
                  error: err,
                  coalesced: false,
                },
              };
            }

            const retrievedAt = new Date(attemptNowMs).toISOString();
            const currentYear = new Date(attemptNowMs).getUTCFullYear();
            const validated = validateAndNormalizeBlsPayload(
              jsonPayload,
              [target],
              currentYear - 2,
              currentYear,
              retrievedAt,
              attemptNowMs,
            );

            if (!validated.ok) {
              const err = recordError(validated.error);
              return {
                retryable: false,
                outcome: {
                  ok: false,
                  transport: 'browser-get-v1',
                  error: err,
                  coalesced: false,
                },
              };
            }

            const seriesResult = validated.data.seriesResults[0];
            const yearsCovered = Array.from(
              new Set(
                seriesResult.observations.map((obs) => obs.observationYear),
              ),
            ).sort((a, b) => b - a);

            const expiresAtMs = attemptNowMs + cacheTtlMs;
            const cacheableResult: Omit<
              BlsBrowserGetSuccess,
              'fromCache' | 'coalesced'
            > = {
              ok: true,
              transport: 'browser-get-v1',
              requestUrl,
              indicatorId: target.indicatorId,
              code: target.code,
              officialSeriesId: target.blsSeriesId,
              sourceAgency: BLS_SOURCE_AGENCY,
              sourceUrl: target.officialReleaseUrl,
              sourceAttribution: BLS_NON_REALTIME_ATTRIBUTION,
              retrievedAt,
              cachedAt: retrievedAt,
              expiresAt: new Date(expiresAtMs).toISOString(),
              threeYearWindowOnly: true,
              historyLimitNote: BLS_GET_THREE_YEAR_LIMIT_NOTE,
              yearsCovered,
              blsStatus: 'REQUEST_SUCCEEDED',
              blsMessages: validated.data.blsMessages,
              observations: seriesResult.observations,
              validCount: seriesResult.validCount,
              missingValueCount: seriesResult.missingValueCount,
              isEmpty: seriesResult.isEmpty,
            };

            if (cacheTtlMs > 0) {
              writeCachedBlsGetEntry({
                result: cacheableResult,
                cachedAtMs: attemptNowMs,
                expiresAtMs,
              });
            }

            lastSuccessfulFetchAt = retrievedAt;
            lastSuccessfulSeriesIds = [target.blsSeriesId];
            lastError = null;

            return {
              retryable: false,
              outcome: {
                ...cacheableResult,
                fromCache: false,
                coalesced: false,
              },
            };
          } catch (rawError) {
            const failNowMs = nowFn();
            if (didTimeout()) {
              const err = buildError(
                'TIMEOUT',
                `BLS GET API request timed out after ${timeoutMs}ms.`,
                failNowMs,
              );
              return {
                retryable: true,
                outcome: {
                  ok: false,
                  transport: 'browser-get-v1',
                  error: err,
                  coalesced: false,
                },
              };
            }

            if (options.signal?.aborted) {
              const err = recordError(
                buildError(
                  'ABORTED',
                  'BLS GET API request was cancelled.',
                  failNowMs,
                ),
              );
              return {
                retryable: false,
                outcome: {
                  ok: false,
                  transport: 'browser-get-v1',
                  error: err,
                  coalesced: false,
                },
              };
            }

            const rawMessage =
              rawError instanceof Error ? rawError.message : String(rawError);
            const err = buildError(
              'NETWORK_ERROR',
              `BLS GET API network error: ${rawMessage}`,
              failNowMs,
            );
            return {
              retryable: true,
              outcome: {
                ok: false,
                transport: 'browser-get-v1',
                error: err,
                coalesced: false,
              },
            };
          } finally {
            cleanup();
          }
        },
      );

      if (!scheduled.reserved) {
        const err = recordError(scheduled.error);
        return { ok: false, transport: 'browser-get-v1', error: err, coalesced: false };
      }

      if (!scheduled.result.retryable || attempt >= maxRetries) {
        if (!scheduled.result.outcome.ok) {
          recordError(scheduled.result.outcome.error);
        }
        return scheduled.result.outcome;
      }
    }

    const fallbackErr = recordError(
      buildError(
        'NETWORK_ERROR',
        'BLS GET API request exhausted retry budget.',
        nowFn(),
      ),
    );
    return {
      ok: false,
      transport: 'browser-get-v1',
      error: fallbackErr,
      coalesced: false,
    };
  };

  const promise = executeGet().finally(() => {
    if (inFlightGetRequests.get(target.blsSeriesId) === promise) {
      inFlightGetRequests.delete(target.blsSeriesId);
    }
  });

  inFlightGetRequests.set(target.blsSeriesId, promise);
  return promise;
}
