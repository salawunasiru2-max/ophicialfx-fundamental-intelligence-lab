/**
 * Stage 3, Step 4A: Read-only Federal Reserve Bank of New York Markets Data API Connector (EFFR).
 *
 * - Official keyless endpoints:
 *   - GET https://markets.newyorkfed.org/api/rates/unsecured/effr/last/{number}.json
 *   - GET https://markets.newyorkfed.org/api/rates/unsecured/effr/search.json
 * - Uses browser-compatible simple CORS GET (no custom headers, no request body).
 * - Preserves EFFR (percentRate) strictly separate from FOMC policy target bounds
 *   (targetRateFrom / targetRateTo).
 * - Preserves numeric zero (0), pre-2008-12-16 missing targetRateTo (single-target regime),
 *   the 2016-03-01 methodology schema transition, non-empty trimmed revisionIndicator
 *   detection (e.g. "r" or "Y"), observationDate, and the original raw payload.
 * - Clearly labeled as daily post-effective verification (~09:00 ET T+1), NOT immediate
 *   14:00 ET FOMC announcement capture.
 * - Never writes to Firestore and never fabricates data.
 */

export const NY_FED_MARKETS_API_BASE_URL = 'https://markets.newyorkfed.org';
export const NY_FED_EFFR_LAST_PATH_PREFIX = '/api/rates/unsecured/effr/last';
export const NY_FED_EFFR_SEARCH_PATH = '/api/rates/unsecured/effr/search.json';
export const NY_FED_EFFR_SOURCE_URL =
  'https://www.newyorkfed.org/markets/reference-rates/effr';
export const NY_FED_EFFR_TERMS_URL =
  'https://www.newyorkfed.org/privacy/termsofuse';

/** First effective date where the FOMC switched from a single target rate to a target range */
export const NY_FED_FOMC_TARGET_RANGE_START_DATE = '2008-12-16';

/** Effective date when NY Fed EFFR moved from intraday low/high/stdDev to volume & percentiles */
export const NY_FED_EFFR_METHODOLOGY_CHANGE_DATE = '2016-03-01';

export const NY_FED_SOURCE_AGENCY = 'Federal Reserve Bank of New York' as const;

export const NY_FED_EFFR_POST_EFFECTIVE_ATTRIBUTION =
  'Federal Reserve Bank of New York Markets Data API (EFFR) — Daily Business-Day Post-Effective Verification (~09:00 ET T+1), Not Immediate 14:00 ET FOMC Announcement Capture';

export const NY_FED_EFFR_TIMING_NOTICE =
  'NY Fed publishes EFFR on business days around 09:00 ET for the prior business day (T+1). Target bound changes appear only after market effect, so this feed provides daily post-effective verification rather than immediate 14:00 ET FOMC announcement capture.';

export const NY_FED_EFFR_LIMITS = {
  maxLastCount: 1000,
  defaultTimeoutMs: 12_000,
  defaultMaxRetries: 1,
  defaultRetryDelayMs: 500,
  defaultCacheTtlMs: 15 * 60 * 1000,
} as const;

const STRICT_ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export type NyFedMethodologyEra =
  | 'pre-2016-intraday-range'
  | 'post-2016-volume-percentiles';

export type NyFedFomcTargetRegime =
  | 'target_range'
  | 'single_target_pre_2008_12_16';

export interface NyFedEffrFomcTargetBounds {
  regime: NyFedFomcTargetRegime;
  lowerBound: number;
  upperBound: number | null;
  singleTargetRate: number | null;
  /**
   * Scalar value aligned with usd-fomc (target range upper bound from 2008-12-16 onward;
   * single FOMC target rate prior to 2008-12-16). Distinct from realized market EFFR (percentRate).
   */
  effectivePolicyScalarValue: number;
}

export interface NyFedEffrPercentiles {
  p1: number | null;
  p25: number | null;
  p75: number | null;
  p99: number | null;
}

export interface NyFedEffrPre2016IntradayStats {
  low: number | null;
  high: number | null;
  stdDeviation: number | null;
}

export interface NormalizedNyFedEffrObservation {
  observationDate: string;
  rateType: 'EFFR';
  sourceAgency: typeof NY_FED_SOURCE_AGENCY;
  verificationScope: 'daily_post_effective_verification';
  isImmediateFomcAnnouncementCapture: false;
  sourceAttribution: string;
  sourceUrl: string;
  retrievedAt: string;
  /**
   * Realized daily volume-weighted median Effective Federal Funds Rate (%).
   * Strictly market-transaction rate — never confused with FOMC target bounds.
   */
  percentRate: number;
  /** FOMC target range lower bound (or single target rate prior to 2008-12-16) */
  targetRateFrom: number;
  /** FOMC target range upper bound (null prior to 2008-12-16 single-target regime) */
  targetRateTo: number | null;
  /** Structured FOMC policy target bounds derived strictly from targetRateFrom / targetRateTo */
  fomcTargetBounds: NyFedEffrFomcTargetBounds;
  methodologyEra: NyFedMethodologyEra;
  /** Raw trimmed revisionIndicator string from NY Fed (e.g. "", "r", "Y") */
  revisionIndicator: string;
  /** True when revisionIndicator.trim().length > 0 */
  isRevised: boolean;
  /** Post-2016-03-01 transaction volume in billions USD (null for pre-2016 records) */
  volumeInBillions: number | null;
  /** Post-2016-03-01 rate percentiles (null for pre-2016 records) */
  percentiles: NyFedEffrPercentiles | null;
  /** Pre-2016-03-01 intraday statistics (null for post-2016 records) */
  intradayStats: NyFedEffrPre2016IntradayStats | null;
  footnoteId: number | null;
  /** Exact raw observation object returned by NY Fed refRates[] */
  rawRecord: Record<string, unknown>;
}

export type NyFedConnectorErrorCode =
  | 'INVALID_PARAMETERS'
  | 'RATE_LIMITED'
  | 'TIMEOUT'
  | 'ABORTED'
  | 'NETWORK_ERROR'
  | 'HTTP_ERROR'
  | 'MALFORMED_RESPONSE';

export interface NyFedConnectorError {
  code: NyFedConnectorErrorCode;
  message: string;
  occurredAt: string;
  httpStatus?: number;
  retryAfterSeconds?: number | null;
  isBrowserCorsSuspected?: boolean;
}

export interface NyFedEffrFetchSuccess {
  ok: true;
  endpointKind: 'last' | 'search';
  requestUrl: string;
  httpStatus: number;
  retrievedAt: string;
  cachedAt: string;
  expiresAt: string;
  fromCache: boolean;
  sourceAgency: typeof NY_FED_SOURCE_AGENCY;
  sourceUrl: string;
  termsUrl: string;
  verificationScope: 'daily_post_effective_verification';
  isImmediateFomcAnnouncementCapture: false;
  sourceAttribution: string;
  timingNotice: string;
  observations: NormalizedNyFedEffrObservation[];
  revisedCount: number;
  isEmpty: boolean;
  coalesced: boolean;
  /** Exact original parsed JSON response payload from NY Fed */
  rawResponse: unknown;
}

export interface NyFedEffrFetchFailure {
  ok: false;
  endpointKind: 'last' | 'search';
  requestUrl: string | null;
  error: NyFedConnectorError;
  coalesced: boolean;
}

export type NyFedEffrFetchResult =
  | NyFedEffrFetchSuccess
  | NyFedEffrFetchFailure;

export interface FetchNyFedEffrLastParams {
  count: number;
}

export interface FetchNyFedEffrSearchParams {
  startDate?: string;
  endDate?: string;
}

export interface NyFedConnectorOptions {
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  maxRetries?: number;
  retryDelayMs?: number;
  cacheTtlMs?: number;
  forceRefresh?: boolean;
  nowFn?: () => number;
  signal?: AbortSignal;
}

export interface NyFedEffrCacheEntrySummary {
  requestUrl: string;
  cachedAt: string;
  expiresAt: string;
  isFresh: boolean;
  observationCount: number;
}

interface CachedNyFedEffrEntry {
  result: Omit<NyFedEffrFetchSuccess, 'fromCache' | 'coalesced'>;
  cachedAtMs: number;
  expiresAtMs: number;
}

const NY_FED_CACHE_STORAGE_PREFIX = 'ophicialfx:nyfed:effr:v1:';
const inFlightRequests = new Map<string, Promise<NyFedEffrFetchResult>>();
const responseCache = new Map<string, CachedNyFedEffrEntry>();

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

function readCachedNyFedEntry(
  requestUrl: string,
  nowMs: number,
): CachedNyFedEffrEntry | null {
  const inMem = responseCache.get(requestUrl);
  if (inMem) {
    if (nowMs < inMem.expiresAtMs) {
      return inMem;
    }
    responseCache.delete(requestUrl);
  }

  const storage = getSafeSessionStorage();
  if (!storage) {
    return null;
  }

  const storageKey = `${NY_FED_CACHE_STORAGE_PREFIX}${requestUrl}`;
  try {
    const raw = storage.getItem(storageKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedNyFedEffrEntry>;
    if (
      !parsed ||
      typeof parsed.cachedAtMs !== 'number' ||
      typeof parsed.expiresAtMs !== 'number' ||
      !isPlainObject(parsed.result) ||
      parsed.result.requestUrl !== requestUrl ||
      !Array.isArray(parsed.result.observations)
    ) {
      storage.removeItem(storageKey);
      return null;
    }
    if (nowMs >= parsed.expiresAtMs) {
      storage.removeItem(storageKey);
      return null;
    }
    const validEntry = parsed as CachedNyFedEffrEntry;
    responseCache.set(requestUrl, validEntry);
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

function writeCachedNyFedEntry(entry: CachedNyFedEffrEntry): void {
  const requestUrl = entry.result.requestUrl;
  responseCache.set(requestUrl, entry);
  const storage = getSafeSessionStorage();
  if (!storage) return;
  try {
    storage.setItem(
      `${NY_FED_CACHE_STORAGE_PREFIX}${requestUrl}`,
      JSON.stringify(entry),
    );
  } catch {
    // Ignore storage quota errors
  }
}

export function getNyFedEffrCacheEntrySummary(
  requestUrl: string,
  nowFn: () => number = Date.now,
): NyFedEffrCacheEntrySummary | null {
  const trimmed = requestUrl.trim();
  const entry = readCachedNyFedEntry(trimmed, nowFn());
  if (!entry) {
    return null;
  }
  return {
    requestUrl: entry.result.requestUrl,
    cachedAt: entry.result.cachedAt,
    expiresAt: entry.result.expiresAt,
    isFresh: true,
    observationCount: entry.result.observations.length,
  };
}

export function clearNyFedEffrCache(requestUrl?: string): void {
  const storage = getSafeSessionStorage();
  if (requestUrl !== undefined) {
    const trimmed = requestUrl.trim();
    responseCache.delete(trimmed);
    try {
      storage?.removeItem(`${NY_FED_CACHE_STORAGE_PREFIX}${trimmed}`);
    } catch {
      // Ignore storage errors
    }
    return;
  }

  const knownKeys = Array.from(responseCache.keys());
  responseCache.clear();
  if (storage) {
    try {
      for (const url of knownKeys) {
        storage.removeItem(`${NY_FED_CACHE_STORAGE_PREFIX}${url}`);
      }
      for (let i = storage.length - 1; i >= 0; i -= 1) {
        const key = storage.key(i);
        if (key && key.startsWith(NY_FED_CACHE_STORAGE_PREFIX)) {
          storage.removeItem(key);
        }
      }
    } catch {
      // Ignore storage errors
    }
  }
}

export function resetNyFedConnectorStateForTesting(): void {
  inFlightRequests.clear();
  clearNyFedEffrCache();
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isValidIsoCalendarDate(dateStr: string): boolean {
  if (!STRICT_ISO_DATE_PATTERN.test(dateStr)) {
    return false;
  }
  const [yearStr, monthStr, dayStr] = dateStr.split('-');
  const year = Number(yearStr);
  const month = Number(monthStr);
  const day = Number(dayStr);
  const probe = new Date(Date.UTC(year, month - 1, day));
  return (
    probe.getUTCFullYear() === year &&
    probe.getUTCMonth() === month - 1 &&
    probe.getUTCDate() === day
  );
}

function normalizeZero(value: number): number {
  return Object.is(value, -0) ? 0 : value;
}

function parseRequiredFiniteNumber(
  rawValue: unknown,
  fieldName: string,
  observationDate: string,
): number {
  if (typeof rawValue !== 'number' || !Number.isFinite(rawValue)) {
    throw new Error(
      `NY Fed EFFR record ${observationDate} has invalid or missing numeric field "${fieldName}".`,
    );
  }
  return normalizeZero(rawValue);
}

function parseOptionalFiniteNumber(
  rawValue: unknown,
  fieldName: string,
  observationDate: string,
): number | null {
  if (rawValue === undefined || rawValue === null) {
    return null;
  }
  if (typeof rawValue !== 'number' || !Number.isFinite(rawValue)) {
    throw new Error(
      `NY Fed EFFR record ${observationDate} has invalid optional numeric field "${fieldName}".`,
    );
  }
  return normalizeZero(rawValue);
}

function parseRevisionIndicator(
  rawValue: unknown,
  observationDate: string,
): { revisionIndicator: string; isRevised: boolean } {
  if (rawValue === undefined || rawValue === null) {
    return { revisionIndicator: '', isRevised: false };
  }
  if (typeof rawValue !== 'string') {
    throw new Error(
      `NY Fed EFFR record ${observationDate} has non-string revisionIndicator.`,
    );
  }
  const trimmed = rawValue.trim();
  return {
    revisionIndicator: trimmed,
    isRevised: trimmed.length > 0,
  };
}

function buildError(
  code: NyFedConnectorErrorCode,
  message: string,
  nowMs: number,
  extra?: Partial<Omit<NyFedConnectorError, 'code' | 'message' | 'occurredAt'>>,
): NyFedConnectorError {
  return {
    code,
    message,
    occurredAt: new Date(nowMs).toISOString(),
    ...extra,
  };
}

function parseRetryAfterSeconds(headers: Headers | undefined): number | null {
  const raw = headers?.get?.('retry-after');
  if (!raw) {
    return null;
  }
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function sleep(ms: number): Promise<void> {
  if (ms <= 0) {
    return Promise.resolve();
  }
  return new Promise((resolve) => setTimeout(resolve, ms));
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

export function buildNyFedEffrLastUrl(count: number): string {
  if (
    !Number.isInteger(count) ||
    count < 1 ||
    count > NY_FED_EFFR_LIMITS.maxLastCount
  ) {
    throw new Error(
      `Invalid NY Fed EFFR last count "${String(count)}": expected integer between 1 and ${NY_FED_EFFR_LIMITS.maxLastCount}.`,
    );
  }
  return `${NY_FED_MARKETS_API_BASE_URL}${NY_FED_EFFR_LAST_PATH_PREFIX}/${count}.json`;
}

export function buildNyFedEffrSearchUrl(
  params: FetchNyFedEffrSearchParams = {},
): string {
  const startDate = params.startDate?.trim();
  const endDate = params.endDate?.trim();

  if (startDate !== undefined && !isValidIsoCalendarDate(startDate)) {
    throw new Error(
      `Invalid NY Fed EFFR startDate "${startDate}": expected YYYY-MM-DD calendar date.`,
    );
  }
  if (endDate !== undefined && !isValidIsoCalendarDate(endDate)) {
    throw new Error(
      `Invalid NY Fed EFFR endDate "${endDate}": expected YYYY-MM-DD calendar date.`,
    );
  }
  if (startDate && endDate && startDate > endDate) {
    throw new Error(
      `Invalid NY Fed EFFR search range: startDate (${startDate}) must be <= endDate (${endDate}).`,
    );
  }

  const query = new URLSearchParams();
  if (startDate) {
    query.set('startDate', startDate);
  }
  if (endDate) {
    query.set('endDate', endDate);
  }

  const queryString = query.toString();
  return queryString
    ? `${NY_FED_MARKETS_API_BASE_URL}${NY_FED_EFFR_SEARCH_PATH}?${queryString}`
    : `${NY_FED_MARKETS_API_BASE_URL}${NY_FED_EFFR_SEARCH_PATH}`;
}

export function validateAndNormalizeNyFedEffrPayload(
  payload: unknown,
  retrievedAt: string,
  nowMs: number,
):
  | {
      ok: true;
      observations: NormalizedNyFedEffrObservation[];
      revisedCount: number;
    }
  | { ok: false; error: NyFedConnectorError } {
  if (!isPlainObject(payload)) {
    return {
      ok: false,
      error: buildError(
        'MALFORMED_RESPONSE',
        'NY Fed EFFR API response root must be a JSON object.',
        nowMs,
      ),
    };
  }

  if (!Array.isArray(payload.refRates)) {
    return {
      ok: false,
      error: buildError(
        'MALFORMED_RESPONSE',
        'NY Fed EFFR API response missing refRates array.',
        nowMs,
      ),
    };
  }

  const observations: NormalizedNyFedEffrObservation[] = [];
  let revisedCount = 0;

  for (const rawItem of payload.refRates) {
    if (!isPlainObject(rawItem)) {
      return {
        ok: false,
        error: buildError(
          'MALFORMED_RESPONSE',
          'NY Fed EFFR refRates contains a non-object entry.',
          nowMs,
        ),
      };
    }

    if (
      typeof rawItem.effectiveDate !== 'string' ||
      !isValidIsoCalendarDate(rawItem.effectiveDate.trim())
    ) {
      return {
        ok: false,
        error: buildError(
          'MALFORMED_RESPONSE',
          `NY Fed EFFR record contains invalid effectiveDate "${String(rawItem.effectiveDate)}".`,
          nowMs,
        ),
      };
    }
    const observationDate = rawItem.effectiveDate.trim();

    if (typeof rawItem.type !== 'string' || rawItem.type.trim() !== 'EFFR') {
      return {
        ok: false,
        error: buildError(
          'MALFORMED_RESPONSE',
          `NY Fed EFFR record ${observationDate} returned unexpected rate type "${String(rawItem.type)}".`,
          nowMs,
        ),
      };
    }

    try {
      const percentRate = parseRequiredFiniteNumber(
        rawItem.percentRate,
        'percentRate',
        observationDate,
      );

      const targetRateFrom = parseRequiredFiniteNumber(
        rawItem.targetRateFrom,
        'targetRateFrom',
        observationDate,
      );

      const isPreTargetRangeEra =
        observationDate < NY_FED_FOMC_TARGET_RANGE_START_DATE;

      let targetRateTo: number | null;
      if (isPreTargetRangeEra) {
        targetRateTo = parseOptionalFiniteNumber(
          rawItem.targetRateTo,
          'targetRateTo',
          observationDate,
        );
      } else {
        targetRateTo = parseRequiredFiniteNumber(
          rawItem.targetRateTo,
          'targetRateTo',
          observationDate,
        );
      }

      if (targetRateTo !== null && targetRateTo < targetRateFrom) {
        throw new Error(
          `NY Fed EFFR record ${observationDate} has targetRateTo (${targetRateTo}) < targetRateFrom (${targetRateFrom}).`,
        );
      }

      const fomcTargetBounds: NyFedEffrFomcTargetBounds =
        targetRateTo === null
          ? {
              regime: 'single_target_pre_2008_12_16',
              lowerBound: targetRateFrom,
              upperBound: null,
              singleTargetRate: targetRateFrom,
              effectivePolicyScalarValue: targetRateFrom,
            }
          : {
              regime: 'target_range',
              lowerBound: targetRateFrom,
              upperBound: targetRateTo,
              singleTargetRate: null,
              effectivePolicyScalarValue: targetRateTo,
            };

      const { revisionIndicator, isRevised } = parseRevisionIndicator(
        rawItem.revisionIndicator,
        observationDate,
      );
      if (isRevised) {
        revisedCount += 1;
      }

      const isPre2016 =
        observationDate < NY_FED_EFFR_METHODOLOGY_CHANGE_DATE;
      const methodologyEra: NyFedMethodologyEra = isPre2016
        ? 'pre-2016-intraday-range'
        : 'post-2016-volume-percentiles';

      const footnoteId = parseOptionalFiniteNumber(
        rawItem.footnoteId,
        'footnoteId',
        observationDate,
      );

      let volumeInBillions: number | null = null;
      let percentiles: NyFedEffrPercentiles | null = null;
      let intradayStats: NyFedEffrPre2016IntradayStats | null = null;

      if (isPre2016) {
        intradayStats = {
          low: parseOptionalFiniteNumber(
            rawItem.intraDayLow,
            'intraDayLow',
            observationDate,
          ),
          high: parseOptionalFiniteNumber(
            rawItem.intraDayHigh,
            'intraDayHigh',
            observationDate,
          ),
          stdDeviation: parseOptionalFiniteNumber(
            rawItem.stdDeviation,
            'stdDeviation',
            observationDate,
          ),
        };
      } else {
        volumeInBillions = parseOptionalFiniteNumber(
          rawItem.volumeInBillions,
          'volumeInBillions',
          observationDate,
        );
        percentiles = {
          p1: parseOptionalFiniteNumber(
            rawItem.percentPercentile1,
            'percentPercentile1',
            observationDate,
          ),
          p25: parseOptionalFiniteNumber(
            rawItem.percentPercentile25,
            'percentPercentile25',
            observationDate,
          ),
          p75: parseOptionalFiniteNumber(
            rawItem.percentPercentile75,
            'percentPercentile75',
            observationDate,
          ),
          p99: parseOptionalFiniteNumber(
            rawItem.percentPercentile99,
            'percentPercentile99',
            observationDate,
          ),
        };
      }

      observations.push({
        observationDate,
        rateType: 'EFFR',
        sourceAgency: NY_FED_SOURCE_AGENCY,
        verificationScope: 'daily_post_effective_verification',
        isImmediateFomcAnnouncementCapture: false,
        sourceAttribution: NY_FED_EFFR_POST_EFFECTIVE_ATTRIBUTION,
        sourceUrl: NY_FED_EFFR_SOURCE_URL,
        retrievedAt,
        percentRate,
        targetRateFrom,
        targetRateTo,
        fomcTargetBounds,
        methodologyEra,
        revisionIndicator,
        isRevised,
        volumeInBillions,
        percentiles,
        intradayStats,
        footnoteId,
        rawRecord: rawItem,
      });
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
  }

  return {
    ok: true,
    observations,
    revisedCount,
  };
}

async function executeNyFedEffrGet(
  endpointKind: 'last' | 'search',
  requestUrl: string,
  options: NyFedConnectorOptions = {},
): Promise<NyFedEffrFetchResult> {
  const nowFn = options.nowFn ?? Date.now;
  const startNowMs = nowFn();

  if (options.signal?.aborted) {
    return {
      ok: false,
      endpointKind,
      requestUrl,
      error: buildError(
        'ABORTED',
        'NY Fed EFFR request aborted before execution.',
        startNowMs,
      ),
      coalesced: false,
    };
  }

  if (!options.forceRefresh) {
    const cached = readCachedNyFedEntry(requestUrl, startNowMs);
    if (cached) {
      return {
        ...cached.result,
        fromCache: true,
        coalesced: false,
      };
    }
  }

  const existingInFlight = inFlightRequests.get(requestUrl);
  if (existingInFlight) {
    const shared = await existingInFlight;
    return { ...shared, coalesced: true };
  }

  const fetchImpl = options.fetchFn ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    return {
      ok: false,
      endpointKind,
      requestUrl,
      error: buildError(
        'NETWORK_ERROR',
        'Fetch API is unavailable in the current runtime environment.',
        startNowMs,
      ),
      coalesced: false,
    };
  }

  const timeoutMs = options.timeoutMs ?? NY_FED_EFFR_LIMITS.defaultTimeoutMs;
  const maxRetries = Math.max(
    0,
    options.maxRetries ?? NY_FED_EFFR_LIMITS.defaultMaxRetries,
  );
  const retryDelayMs = Math.max(
    0,
    options.retryDelayMs ?? NY_FED_EFFR_LIMITS.defaultRetryDelayMs,
  );
  const cacheTtlMs = Math.max(
    0,
    options.cacheTtlMs ?? NY_FED_EFFR_LIMITS.defaultCacheTtlMs,
  );

  const runFetch = async (): Promise<NyFedEffrFetchResult> => {
    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      if (attempt > 0 && retryDelayMs > 0) {
        await sleep(retryDelayMs * attempt);
      }

      const { signal, didTimeout, cleanup } = combineAbortSignals(
        options.signal,
        timeoutMs,
      );

      try {
        // Simple CORS GET: no custom headers and no body
        const response = await fetchImpl(requestUrl, {
          method: 'GET',
          signal,
        });

        const attemptNowMs = nowFn();

        if (response.status === 429) {
          const retryAfterSeconds = parseRetryAfterSeconds(response.headers);
          return {
            ok: false,
            endpointKind,
            requestUrl,
            error: buildError(
              'RATE_LIMITED',
              'NY Fed Markets Data API returned HTTP 429 Too Many Requests.',
              attemptNowMs,
              {
                httpStatus: 429,
                retryAfterSeconds,
              },
            ),
            coalesced: false,
          };
        }

        if (!response.ok) {
          const transientHttp =
            response.status === 502 ||
            response.status === 503 ||
            response.status === 504;
          const failure: NyFedEffrFetchFailure = {
            ok: false,
            endpointKind,
            requestUrl,
            error: buildError(
              'HTTP_ERROR',
              `NY Fed Markets Data API returned HTTP ${response.status} ${response.statusText || ''}`.trim(),
              attemptNowMs,
              { httpStatus: response.status },
            ),
            coalesced: false,
          };
          if (!transientHttp || attempt >= maxRetries) {
            return failure;
          }
          continue;
        }

        let jsonPayload: unknown;
        try {
          jsonPayload = await response.json();
        } catch {
          return {
            ok: false,
            endpointKind,
            requestUrl,
            error: buildError(
              'MALFORMED_RESPONSE',
              'NY Fed Markets Data API returned invalid JSON body.',
              attemptNowMs,
              { httpStatus: response.status },
            ),
            coalesced: false,
          };
        }

        const retrievedAt = new Date(attemptNowMs).toISOString();
        const validated = validateAndNormalizeNyFedEffrPayload(
          jsonPayload,
          retrievedAt,
          attemptNowMs,
        );

        if (!validated.ok) {
          return {
            ok: false,
            endpointKind,
            requestUrl,
            error: validated.error,
            coalesced: false,
          };
        }

        const expiresAtMs = attemptNowMs + cacheTtlMs;
        const cacheableResult: Omit<
          NyFedEffrFetchSuccess,
          'fromCache' | 'coalesced'
        > = {
          ok: true,
          endpointKind,
          requestUrl,
          httpStatus: response.status,
          retrievedAt,
          cachedAt: retrievedAt,
          expiresAt: new Date(expiresAtMs).toISOString(),
          sourceAgency: NY_FED_SOURCE_AGENCY,
          sourceUrl: NY_FED_EFFR_SOURCE_URL,
          termsUrl: NY_FED_EFFR_TERMS_URL,
          verificationScope: 'daily_post_effective_verification',
          isImmediateFomcAnnouncementCapture: false,
          sourceAttribution: NY_FED_EFFR_POST_EFFECTIVE_ATTRIBUTION,
          timingNotice: NY_FED_EFFR_TIMING_NOTICE,
          observations: validated.observations,
          revisedCount: validated.revisedCount,
          isEmpty: validated.observations.length === 0,
          rawResponse: jsonPayload,
        };

        if (cacheTtlMs > 0) {
          writeCachedNyFedEntry({
            result: cacheableResult,
            cachedAtMs: attemptNowMs,
            expiresAtMs,
          });
        }

        return {
          ...cacheableResult,
          fromCache: false,
          coalesced: false,
        };
      } catch (rawError) {
        const failNowMs = nowFn();
        if (didTimeout()) {
          const failure: NyFedEffrFetchFailure = {
            ok: false,
            endpointKind,
            requestUrl,
            error: buildError(
              'TIMEOUT',
              `NY Fed EFFR request timed out after ${timeoutMs}ms.`,
              failNowMs,
            ),
            coalesced: false,
          };
          if (attempt >= maxRetries) {
            return failure;
          }
          continue;
        }

        if (options.signal?.aborted) {
          return {
            ok: false,
            endpointKind,
            requestUrl,
            error: buildError(
              'ABORTED',
              'NY Fed EFFR request was cancelled.',
              failNowMs,
            ),
            coalesced: false,
          };
        }

        const rawMessage =
          rawError instanceof Error ? rawError.message : String(rawError);
        const isBrowserRuntime = typeof window !== 'undefined';
        const isCorsSuspected =
          isBrowserRuntime &&
          rawError instanceof TypeError &&
          /fetch|cors|network/i.test(rawMessage);
        const failure: NyFedEffrFetchFailure = {
          ok: false,
          endpointKind,
          requestUrl,
          error: buildError(
            'NETWORK_ERROR',
            `NY Fed EFFR network error: ${rawMessage}`,
            failNowMs,
            { isBrowserCorsSuspected: isCorsSuspected },
          ),
          coalesced: false,
        };
        if (isCorsSuspected || attempt >= maxRetries) {
          return failure;
        }
      } finally {
        cleanup();
      }
    }

    return {
      ok: false,
      endpointKind,
      requestUrl,
      error: buildError(
        'NETWORK_ERROR',
        'NY Fed EFFR request exhausted retry budget.',
        nowFn(),
      ),
      coalesced: false,
    };
  };

  const promise = runFetch().finally(() => {
    if (inFlightRequests.get(requestUrl) === promise) {
      inFlightRequests.delete(requestUrl);
    }
  });

  inFlightRequests.set(requestUrl, promise);
  return promise;
}

/**
 * Fetches the latest N business-day EFFR observations from the official NY Fed Markets Data API.
 * Used for daily post-effective policy rate verification, not immediate 14:00 ET FOMC release capture.
 */
export async function fetchNyFedEffrLast(
  params: FetchNyFedEffrLastParams,
  options: NyFedConnectorOptions = {},
): Promise<NyFedEffrFetchResult> {
  const nowFn = options.nowFn ?? Date.now;
  let requestUrl: string;
  try {
    requestUrl = buildNyFedEffrLastUrl(params.count);
  } catch (err) {
    return {
      ok: false,
      endpointKind: 'last',
      requestUrl: null,
      error: buildError(
        'INVALID_PARAMETERS',
        err instanceof Error ? err.message : String(err),
        nowFn(),
      ),
      coalesced: false,
    };
  }

  return executeNyFedEffrGet('last', requestUrl, options);
}

/**
 * Fetches historical business-day EFFR observations by date range from the official NY Fed Markets Data API.
 * Handles pre-2008-12-16 missing targetRateTo (single target rate), numeric zeros, "r"/"Y" revisions,
 * and pre/post-2016-03-01 schema transitions.
 */
export async function fetchNyFedEffrSearch(
  params: FetchNyFedEffrSearchParams = {},
  options: NyFedConnectorOptions = {},
): Promise<NyFedEffrFetchResult> {
  const nowFn = options.nowFn ?? Date.now;
  let requestUrl: string;
  try {
    requestUrl = buildNyFedEffrSearchUrl(params);
  } catch (err) {
    return {
      ok: false,
      endpointKind: 'search',
      requestUrl: null,
      error: buildError(
        'INVALID_PARAMETERS',
        err instanceof Error ? err.message : String(err),
        nowFn(),
      ),
      coalesced: false,
    };
  }

  return executeNyFedEffrGet('search', requestUrl, options);
}
