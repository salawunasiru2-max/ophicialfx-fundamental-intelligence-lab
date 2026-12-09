import type { ObservationTransformKind } from '../config/officialSeriesMap';
import type {
  NormalizedOfficialObservation,
  OfficialAgency,
} from '../types/macro';

/**
 * Stage 3, Step 5E (Step 1): Read-only Official BEA Public Snapshot Connector.
 *
 * - Consumes pre-built, sanitized public BEA JSON snapshots hosted on GitHub Pages
 *   using browser-compatible simple CORS GET (no custom headers, no request body).
 * - Strictly validates snapshot structure, indicatorId, indicatorCode, sourceTable,
 *   seriesCode, resolvedLine, frequency, metricName, calculationType, period format,
 *   and finite numeric values.
 * - Preserves exact BEA units and strictly distinguishes annualized quarterly GDP growth
 *   (A191RL, QoQ SAAR %) from non-annualized monthly PCE price changes (DPCERGM /
 *   DPCCRGM, MoM %) and chained-dollar GDP levels (A191RX, Millions of 2017 Dollars).
 * - Uses isolated in-memory + sessionStorage caching and in-flight request coalescing.
 * - Never imports or calls Firestore and never fabricates missing data.
 */

export const BEA_SOURCE_AGENCY: OfficialAgency =
  'Bureau of Economic Analysis (BEA)';

export const BEA_SNAPSHOT_BASE_URL =
  'https://salawunasiru2-max.github.io/ophicialfx-bea-snapshots/bea/latest';

export const BEA_SNAPSHOT_URLS = {
  gdp: `${BEA_SNAPSHOT_BASE_URL}/gdp.json`,
  pceHeadline: `${BEA_SNAPSHOT_BASE_URL}/pce-headline.json`,
  pceCore: `${BEA_SNAPSHOT_BASE_URL}/pce-core.json`,
} as const;

export const BEA_ANNUALIZATION_NOTICE =
  'Real GDP growth (A191RL) is reported as an annualized quarter-over-quarter rate (QoQ SAAR %), Real GDP level (A191RX) is reported in millions of chained (2017) dollars (DefaultScale -6), and Headline/Core PCE monthly changes (DPCERGM, DPCCRGM) are non-annualized month-over-month percent changes (MoM %, SA).';

export const BEA_SNAPSHOT_LIMITS = {
  defaultTimeoutMs: 12_000,
  defaultMaxRetries: 1,
  defaultRetryDelayMs: 500,
  /** Aligned with GitHub Pages fixed Cache-Control: max-age=600 (10 minutes) */
  defaultCacheTtlMs: 10 * 60 * 1000,
  /** Flag snapshot as stale if generatedAtUtc is older than 14 days without pipeline refresh */
  defaultMaxAgeHours: 14 * 24,
} as const;

export type BeaSnapshotIndicatorId =
  | 'usd-gdp'
  | 'usd-pce-headline'
  | 'usd-pce-core';

export type BeaSnapshotIndicatorCode = 'GDP' | 'PCE_HEADLINE' | 'PCE_CORE';

export type BeaRegistryCode = 'GDP-QOQ' | 'PCE-HEADLINE' | 'PCE-CORE';

export type BeaSeriesCode =
  | 'A191RL'
  | 'A191RX'
  | 'DPCERG'
  | 'DPCERGM'
  | 'DPCCRG'
  | 'DPCCRGM';

export type BeaSourceTable = 'T10101' | 'T10106' | 'T20804' | 'T20807';

export type BeaSourceFile = 'NipaDataQ.txt' | 'NipaDataM.txt';

export type BeaSeriesFrequency = 'Quarterly' | 'Monthly';

export type BeaSeasonalAdjustment = 'SAAR' | 'SA';

export type BeaSnapshotFreshnessStatus = 'fresh' | 'stale';

export interface VerifiedBeaSeriesSpec {
  seriesCode: BeaSeriesCode;
  seriesRole: 'primary' | 'companion';
  expectedTable: BeaSourceTable;
  expectedLine: number;
  allowDynamicLineDrift: boolean;
  expectedFrequency: BeaSeriesFrequency;
  expectedMetricName: string;
  expectedCalculationType: string;
  seasonalAdjustment: BeaSeasonalAdjustment;
  isAnnualizedRate: boolean;
  defaultScale: number;
  unit: string;
  observationTransform: ObservationTransformKind;
}

export interface VerifiedBeaSnapshotTarget {
  indicatorId: BeaSnapshotIndicatorId;
  registryCode: BeaRegistryCode;
  expectedSnapshotIndicatorCode: BeaSnapshotIndicatorCode;
  indicatorName: string;
  snapshotUrl: string;
  expectedSourceFile: BeaSourceFile;
  officialReleaseUrl: string;
  primarySeriesCode: BeaSeriesCode;
  seriesSpecs: Readonly<Record<string, VerifiedBeaSeriesSpec>>;
}

export const VERIFIED_BEA_SNAPSHOT_TARGETS: Readonly<
  Record<BeaSnapshotIndicatorId, VerifiedBeaSnapshotTarget>
> = {
  'usd-gdp': {
    indicatorId: 'usd-gdp',
    registryCode: 'GDP-QOQ',
    expectedSnapshotIndicatorCode: 'GDP',
    indicatorName: 'Real Gross Domestic Product (Advance / Second / Third)',
    snapshotUrl: BEA_SNAPSHOT_URLS.gdp,
    expectedSourceFile: 'NipaDataQ.txt',
    officialReleaseUrl: 'https://www.bea.gov/data/gdp/gross-domestic-product',
    primarySeriesCode: 'A191RL',
    seriesSpecs: {
      A191RL: {
        seriesCode: 'A191RL',
        seriesRole: 'primary',
        expectedTable: 'T10101',
        expectedLine: 1,
        allowDynamicLineDrift: false,
        expectedFrequency: 'Quarterly',
        expectedMetricName: 'Fisher Quantity Index',
        expectedCalculationType: 'Percent change, annual rate',
        seasonalAdjustment: 'SAAR',
        isAnnualizedRate: true,
        defaultScale: 0,
        unit: 'Percent change, annual rate (QoQ SAAR %)',
        observationTransform: 'direct_reported',
      },
      A191RX: {
        seriesCode: 'A191RX',
        seriesRole: 'companion',
        expectedTable: 'T10106',
        expectedLine: 1,
        allowDynamicLineDrift: false,
        expectedFrequency: 'Quarterly',
        expectedMetricName: 'Chained Dollars',
        expectedCalculationType: 'Level',
        seasonalAdjustment: 'SA',
        isAnnualizedRate: false,
        defaultScale: -6,
        unit: 'Millions of Chained (2017) Dollars (SA)',
        observationTransform: 'direct_reported',
      },
    },
  },
  'usd-pce-headline': {
    indicatorId: 'usd-pce-headline',
    registryCode: 'PCE-HEADLINE',
    expectedSnapshotIndicatorCode: 'PCE_HEADLINE',
    indicatorName: 'Personal Consumption Expenditures Price Index — Headline',
    snapshotUrl: BEA_SNAPSHOT_URLS.pceHeadline,
    expectedSourceFile: 'NipaDataM.txt',
    officialReleaseUrl: 'https://www.bea.gov/data/income-saving/personal-income',
    primarySeriesCode: 'DPCERGM',
    seriesSpecs: {
      DPCERG: {
        seriesCode: 'DPCERG',
        seriesRole: 'companion',
        expectedTable: 'T20804',
        expectedLine: 1,
        allowDynamicLineDrift: false,
        expectedFrequency: 'Monthly',
        expectedMetricName: 'Fisher Price Index',
        expectedCalculationType: 'Level',
        seasonalAdjustment: 'SA',
        isAnnualizedRate: false,
        defaultScale: 0,
        unit: 'Fisher Price Index (2017 = 100, SA)',
        observationTransform: 'percent_change_from_index_or_level',
      },
      DPCERGM: {
        seriesCode: 'DPCERGM',
        seriesRole: 'primary',
        expectedTable: 'T20807',
        expectedLine: 1,
        allowDynamicLineDrift: false,
        expectedFrequency: 'Monthly',
        expectedMetricName: 'Fisher Price Index',
        expectedCalculationType: 'Percent change',
        seasonalAdjustment: 'SA',
        isAnnualizedRate: false,
        defaultScale: 0,
        unit: 'Monthly Percent Change (MoM %, non-annualized, SA)',
        observationTransform: 'direct_reported',
      },
    },
  },
  'usd-pce-core': {
    indicatorId: 'usd-pce-core',
    registryCode: 'PCE-CORE',
    expectedSnapshotIndicatorCode: 'PCE_CORE',
    indicatorName:
      'Core Personal Consumption Expenditures Price Index (Ex Food & Energy)',
    snapshotUrl: BEA_SNAPSHOT_URLS.pceCore,
    expectedSourceFile: 'NipaDataM.txt',
    officialReleaseUrl: 'https://www.bea.gov/data/income-saving/personal-income',
    primarySeriesCode: 'DPCCRGM',
    seriesSpecs: {
      DPCCRG: {
        seriesCode: 'DPCCRG',
        seriesRole: 'companion',
        expectedTable: 'T20804',
        expectedLine: 25,
        allowDynamicLineDrift: true,
        expectedFrequency: 'Monthly',
        expectedMetricName: 'Fisher Price Index',
        expectedCalculationType: 'Level',
        seasonalAdjustment: 'SA',
        isAnnualizedRate: false,
        defaultScale: 0,
        unit: 'Fisher Price Index (2017 = 100, SA)',
        observationTransform: 'percent_change_from_index_or_level',
      },
      DPCCRGM: {
        seriesCode: 'DPCCRGM',
        seriesRole: 'primary',
        expectedTable: 'T20807',
        expectedLine: 25,
        allowDynamicLineDrift: true,
        expectedFrequency: 'Monthly',
        expectedMetricName: 'Fisher Price Index',
        expectedCalculationType: 'Percent change',
        seasonalAdjustment: 'SA',
        isAnnualizedRate: false,
        defaultScale: 0,
        unit: 'Monthly Percent Change (MoM %, non-annualized, SA)',
        observationTransform: 'direct_reported',
      },
    },
  },
};

const VALID_QUARTERLY_PERIOD_PATTERN = /^(\d{4})(Q[1-4])$/;
const VALID_MONTHLY_PERIOD_PATTERN = /^(\d{4})(M(?:0[1-9]|1[0-2]))$/;
const VALID_SHA256_HEX_PATTERN = /^[a-f0-9]{64}$/i;

export interface BeaObservationPoint {
  period: string;
  observationYear: number;
  subPeriod: string;
  value: number;
}

export interface NormalizedBeaSeriesData {
  seriesCode: BeaSeriesCode;
  seriesRole: 'primary' | 'companion';
  sourceTable: BeaSourceTable;
  expectedLine: number;
  resolvedLine: number;
  lineMatchesExpected: boolean;
  frequency: BeaSeriesFrequency;
  metricName: string;
  calculationType: string;
  seasonalAdjustment: BeaSeasonalAdjustment;
  isAnnualizedRate: boolean;
  defaultScale: number;
  unit: string;
  observationTransform: ObservationTransformKind;
  observationCount: number;
  earliestObservation: BeaObservationPoint;
  latestObservation: BeaObservationPoint;
  previousObservation: BeaObservationPoint | null;
  observations: BeaObservationPoint[];
  normalizedObservations: NormalizedOfficialObservation[];
}

export type BeaConnectorErrorCode =
  | 'INVALID_INDICATOR_ID'
  | 'RATE_LIMITED'
  | 'TIMEOUT'
  | 'ABORTED'
  | 'NETWORK_ERROR'
  | 'HTTP_ERROR'
  | 'MALFORMED_RESPONSE';

export interface BeaConnectorError {
  code: BeaConnectorErrorCode;
  message: string;
  occurredAt: string;
  httpStatus?: number;
  retryAfterSeconds?: number | null;
  isBrowserCorsSuspected?: boolean;
}

export interface BeaSnapshotFetchSuccess {
  ok: true;
  indicatorId: BeaSnapshotIndicatorId;
  registryCode: BeaRegistryCode;
  snapshotIndicatorCode: BeaSnapshotIndicatorCode;
  schemaVersion: string;
  requestUrl: string;
  httpStatus: number;
  sourceAgency: OfficialAgency;
  sourceFile: BeaSourceFile;
  officialReleaseUrl: string;
  generatedAtUtc: string;
  sourceLastModified: string;
  snapshotAgeHours: number;
  freshnessStatus: BeaSnapshotFreshnessStatus;
  sha256: string;
  retrievedAt: string;
  cachedAt: string;
  expiresAt: string;
  fromCache: boolean;
  coalesced: boolean;
  annualizationNotice: string;
  primarySeriesCode: BeaSeriesCode;
  series: NormalizedBeaSeriesData[];
  normalizedObservations: NormalizedOfficialObservation[];
}

export interface BeaSnapshotFetchFailure {
  ok: false;
  indicatorId: string;
  requestUrl: string | null;
  error: BeaConnectorError;
  coalesced: boolean;
}

export type BeaSnapshotFetchResult =
  | BeaSnapshotFetchSuccess
  | BeaSnapshotFetchFailure;

export interface FetchBeaIndicatorSnapshotParams {
  indicatorId: BeaSnapshotIndicatorId;
}

export interface BeaSnapshotConnectorOptions {
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  maxRetries?: number;
  retryDelayMs?: number;
  cacheTtlMs?: number;
  maxSnapshotAgeHours?: number;
  forceRefresh?: boolean;
  nowFn?: () => number;
  signal?: AbortSignal;
}

export interface BeaSnapshotCacheEntrySummary {
  indicatorId: BeaSnapshotIndicatorId;
  requestUrl: string;
  cachedAt: string;
  expiresAt: string;
  generatedAtUtc: string;
  sourceLastModified: string;
  sha256: string;
  isFresh: boolean;
  seriesCount: number;
  totalObservations: number;
}

interface CachedBeaSnapshotEntry {
  result: Omit<
    BeaSnapshotFetchSuccess,
    'fromCache' | 'coalesced' | 'snapshotAgeHours' | 'freshnessStatus'
  >;
  cachedAtMs: number;
  expiresAtMs: number;
}

const BEA_CACHE_STORAGE_PREFIX = 'ophicialfx:bea:snapshot:v1:';
const inFlightRequests = new Map<string, Promise<BeaSnapshotFetchResult>>();
const responseCache = new Map<string, CachedBeaSnapshotEntry>();

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeZero(value: number): number {
  return Object.is(value, -0) ? 0 : value;
}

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

function readCachedBeaEntry(
  cacheKey: string,
  nowMs: number,
): CachedBeaSnapshotEntry | null {
  const inMem = responseCache.get(cacheKey);
  if (inMem) {
    if (nowMs < inMem.expiresAtMs) {
      return inMem;
    }
    responseCache.delete(cacheKey);
  }

  const storage = getSafeSessionStorage();
  if (!storage) {
    return null;
  }

  const storageKey = `${BEA_CACHE_STORAGE_PREFIX}${cacheKey}`;
  try {
    const raw = storage.getItem(storageKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedBeaSnapshotEntry>;
    if (
      !parsed ||
      typeof parsed.cachedAtMs !== 'number' ||
      typeof parsed.expiresAtMs !== 'number' ||
      !isPlainObject(parsed.result) ||
      parsed.result.indicatorId !== cacheKey ||
      !Array.isArray(parsed.result.series) ||
      !Array.isArray(parsed.result.normalizedObservations)
    ) {
      storage.removeItem(storageKey);
      return null;
    }

    if (nowMs >= parsed.expiresAtMs) {
      storage.removeItem(storageKey);
      return null;
    }

    const validEntry = parsed as CachedBeaSnapshotEntry;
    responseCache.set(cacheKey, validEntry);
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

function writeCachedBeaEntry(
  cacheKey: string,
  entry: CachedBeaSnapshotEntry,
): void {
  responseCache.set(cacheKey, entry);
  const storage = getSafeSessionStorage();
  if (!storage) return;

  try {
    storage.setItem(
      `${BEA_CACHE_STORAGE_PREFIX}${cacheKey}`,
      JSON.stringify(entry),
    );
  } catch {
    // Ignore storage quota errors
  }
}

export function getVerifiedBeaSnapshotCatalog(): VerifiedBeaSnapshotTarget[] {
  return Object.values(VERIFIED_BEA_SNAPSHOT_TARGETS);
}

export function getBeaSnapshotTarget(
  indicatorId: string,
): VerifiedBeaSnapshotTarget | null {
  if (indicatorId in VERIFIED_BEA_SNAPSHOT_TARGETS) {
    return VERIFIED_BEA_SNAPSHOT_TARGETS[
      indicatorId as BeaSnapshotIndicatorId
    ];
  }
  return null;
}

export function getBeaSnapshotCacheEntrySummary(
  indicatorId: BeaSnapshotIndicatorId,
  nowFn: () => number = Date.now,
): BeaSnapshotCacheEntrySummary | null {
  const entry = readCachedBeaEntry(indicatorId, nowFn());
  if (!entry) {
    return null;
  }
  return {
    indicatorId,
    requestUrl: entry.result.requestUrl,
    cachedAt: entry.result.cachedAt,
    expiresAt: entry.result.expiresAt,
    generatedAtUtc: entry.result.generatedAtUtc,
    sourceLastModified: entry.result.sourceLastModified,
    sha256: entry.result.sha256,
    isFresh: true,
    seriesCount: entry.result.series.length,
    totalObservations: entry.result.normalizedObservations.length,
  };
}

export function clearBeaSnapshotCache(
  indicatorId?: BeaSnapshotIndicatorId,
): void {
  const storage = getSafeSessionStorage();
  if (indicatorId !== undefined) {
    responseCache.delete(indicatorId);
    try {
      storage?.removeItem(`${BEA_CACHE_STORAGE_PREFIX}${indicatorId}`);
    } catch {
      // Ignore storage errors
    }
    return;
  }

  const knownKeys = Array.from(responseCache.keys());
  responseCache.clear();
  if (storage) {
    try {
      for (const key of knownKeys) {
        storage.removeItem(`${BEA_CACHE_STORAGE_PREFIX}${key}`);
      }
      for (let i = storage.length - 1; i >= 0; i -= 1) {
        const storageKey = storage.key(i);
        if (storageKey && storageKey.startsWith(BEA_CACHE_STORAGE_PREFIX)) {
          storage.removeItem(storageKey);
        }
      }
    } catch {
      // Ignore storage errors
    }
  }
}

export function resetBeaConnectorStateForTesting(): void {
  inFlightRequests.clear();
  clearBeaSnapshotCache();
}

function buildError(
  code: BeaConnectorErrorCode,
  message: string,
  nowMs: number,
  extra?: Partial<Omit<BeaConnectorError, 'code' | 'message' | 'occurredAt'>>,
): BeaConnectorError {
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

function parseBeaPeriod(
  rawPeriod: unknown,
  expectedFrequency: BeaSeriesFrequency,
  seriesCode: string,
): {
  period: string;
  observationYear: number;
  subPeriod: string;
} {
  if (typeof rawPeriod !== 'string') {
    throw new Error(
      `BEA series ${seriesCode} observation contains non-string period.`,
    );
  }

  const trimmed = rawPeriod.trim();
  const pattern =
    expectedFrequency === 'Quarterly'
      ? VALID_QUARTERLY_PERIOD_PATTERN
      : VALID_MONTHLY_PERIOD_PATTERN;

  const match = pattern.exec(trimmed);
  if (!match) {
    throw new Error(
      `BEA series ${seriesCode} observation period "${trimmed}" does not match expected ${expectedFrequency} format.`,
    );
  }

  const observationYear = Number(match[1]);
  if (!Number.isInteger(observationYear) || observationYear < 1900) {
    throw new Error(
      `BEA series ${seriesCode} observation year "${match[1]}" is invalid.`,
    );
  }

  return {
    period: trimmed,
    observationYear,
    subPeriod: match[2],
  };
}

function parseRequiredFiniteValue(
  rawValue: unknown,
  seriesCode: string,
  period: string,
): number {
  if (typeof rawValue !== 'number' || !Number.isFinite(rawValue)) {
    throw new Error(
      `BEA series ${seriesCode} (${period}) contains missing or non-finite numeric value.`,
    );
  }
  return normalizeZero(rawValue);
}

function computeFreshness(
  generatedAtUtc: string,
  nowMs: number,
  maxSnapshotAgeHours: number,
): {
  snapshotAgeHours: number;
  freshnessStatus: BeaSnapshotFreshnessStatus;
} {
  const generatedMs = Date.parse(generatedAtUtc);
  const rawAgeHours = Math.max(0, (nowMs - generatedMs) / 3_600_000);
  const snapshotAgeHours = Math.round(rawAgeHours * 10) / 10;
  return {
    snapshotAgeHours,
    freshnessStatus: rawAgeHours > maxSnapshotAgeHours ? 'stale' : 'fresh',
  };
}

function hasValidJsonContentType(headers: Headers | undefined): boolean {
  const contentType = headers?.get?.('content-type');
  if (!contentType) {
    return true;
  }
  const normalized = contentType.toLowerCase();
  return (
    normalized.includes('application/json') || normalized.includes('+json')
  );
}

export function validateAndNormalizeBeaSnapshotPayload(
  payload: unknown,
  target: VerifiedBeaSnapshotTarget,
  retrievedAt: string,
  nowMs: number,
):
  | {
      ok: true;
      schemaVersion: string;
      generatedAtUtc: string;
      sourceLastModified: string;
      sha256: string;
      series: NormalizedBeaSeriesData[];
      normalizedObservations: NormalizedOfficialObservation[];
    }
  | { ok: false; error: BeaConnectorError } {
  if (!isPlainObject(payload)) {
    return {
      ok: false,
      error: buildError(
        'MALFORMED_RESPONSE',
        `BEA snapshot root for ${target.indicatorId} must be a JSON object.`,
        nowMs,
      ),
    };
  }

  if (
    typeof payload.schemaVersion !== 'string' ||
    payload.schemaVersion.trim().length === 0
  ) {
    return {
      ok: false,
      error: buildError(
        'MALFORMED_RESPONSE',
        `BEA snapshot for ${target.indicatorId} is missing schemaVersion.`,
        nowMs,
      ),
    };
  }
  const schemaVersion = payload.schemaVersion.trim();

  if (payload.indicatorId !== target.indicatorId) {
    return {
      ok: false,
      error: buildError(
        'MALFORMED_RESPONSE',
        `BEA snapshot indicatorId "${String(payload.indicatorId)}" does not match expected "${target.indicatorId}".`,
        nowMs,
      ),
    };
  }

  if (payload.indicatorCode !== target.expectedSnapshotIndicatorCode) {
    return {
      ok: false,
      error: buildError(
        'MALFORMED_RESPONSE',
        `BEA snapshot indicatorCode "${String(payload.indicatorCode)}" does not match expected "${target.expectedSnapshotIndicatorCode}".`,
        nowMs,
      ),
    };
  }

  if (payload.sourceAgency !== BEA_SOURCE_AGENCY) {
    return {
      ok: false,
      error: buildError(
        'MALFORMED_RESPONSE',
        `BEA snapshot sourceAgency "${String(payload.sourceAgency)}" does not match "${BEA_SOURCE_AGENCY}".`,
        nowMs,
      ),
    };
  }

  if (payload.sourceFile !== target.expectedSourceFile) {
    return {
      ok: false,
      error: buildError(
        'MALFORMED_RESPONSE',
        `BEA snapshot sourceFile "${String(payload.sourceFile)}" does not match expected "${target.expectedSourceFile}".`,
        nowMs,
      ),
    };
  }

  if (payload.validationStatus !== 'valid') {
    return {
      ok: false,
      error: buildError(
        'MALFORMED_RESPONSE',
        `BEA snapshot validationStatus is "${String(payload.validationStatus)}", expected "valid".`,
        nowMs,
      ),
    };
  }

  if (
    typeof payload.generatedAtUtc !== 'string' ||
    !Number.isFinite(Date.parse(payload.generatedAtUtc.trim()))
  ) {
    return {
      ok: false,
      error: buildError(
        'MALFORMED_RESPONSE',
        `BEA snapshot for ${target.indicatorId} has invalid generatedAtUtc timestamp.`,
        nowMs,
      ),
    };
  }
  const generatedAtUtc = payload.generatedAtUtc.trim();

  if (
    typeof payload.sourceLastModified !== 'string' ||
    !Number.isFinite(Date.parse(payload.sourceLastModified.trim()))
  ) {
    return {
      ok: false,
      error: buildError(
        'MALFORMED_RESPONSE',
        `BEA snapshot for ${target.indicatorId} has invalid sourceLastModified timestamp.`,
        nowMs,
      ),
    };
  }
  const sourceLastModified = payload.sourceLastModified.trim();

  if (
    typeof payload.sha256 !== 'string' ||
    !VALID_SHA256_HEX_PATTERN.test(payload.sha256.trim())
  ) {
    return {
      ok: false,
      error: buildError(
        'MALFORMED_RESPONSE',
        `BEA snapshot for ${target.indicatorId} has invalid or missing sha256 digest.`,
        nowMs,
      ),
    };
  }
  const sha256 = payload.sha256.trim().toLowerCase();

  if (!Array.isArray(payload.series)) {
    return {
      ok: false,
      error: buildError(
        'MALFORMED_RESPONSE',
        `BEA snapshot for ${target.indicatorId} is missing series array.`,
        nowMs,
      ),
    };
  }

  const expectedSeriesCodes = Object.keys(target.seriesSpecs);
  const seenSeriesCodes = new Set<string>();
  const normalizedSeries: NormalizedBeaSeriesData[] = [];
  const allNormalizedObservations: NormalizedOfficialObservation[] = [];

  for (const rawSeries of payload.series) {
    if (!isPlainObject(rawSeries)) {
      return {
        ok: false,
        error: buildError(
          'MALFORMED_RESPONSE',
          `BEA snapshot for ${target.indicatorId} contains a non-object series entry.`,
          nowMs,
        ),
      };
    }

    if (typeof rawSeries.seriesCode !== 'string') {
      return {
        ok: false,
        error: buildError(
          'MALFORMED_RESPONSE',
          `BEA snapshot for ${target.indicatorId} contains missing seriesCode.`,
          nowMs,
        ),
      };
    }

    const seriesCode = rawSeries.seriesCode.trim();
    const spec = target.seriesSpecs[seriesCode];
    if (!spec) {
      return {
        ok: false,
        error: buildError(
          'MALFORMED_RESPONSE',
          `BEA snapshot for ${target.indicatorId} returned unexpected seriesCode "${seriesCode}".`,
          nowMs,
        ),
      };
    }

    if (seenSeriesCodes.has(seriesCode)) {
      return {
        ok: false,
        error: buildError(
          'MALFORMED_RESPONSE',
          `BEA snapshot for ${target.indicatorId} returned duplicate seriesCode "${seriesCode}".`,
          nowMs,
        ),
      };
    }
    seenSeriesCodes.add(seriesCode);

    if (rawSeries.sourceTable !== spec.expectedTable) {
      return {
        ok: false,
        error: buildError(
          'MALFORMED_RESPONSE',
          `BEA series ${seriesCode} returned sourceTable "${String(rawSeries.sourceTable)}", expected "${spec.expectedTable}".`,
          nowMs,
        ),
      };
    }

    if (
      typeof rawSeries.resolvedLine !== 'number' ||
      !Number.isInteger(rawSeries.resolvedLine) ||
      rawSeries.resolvedLine < 1
    ) {
      return {
        ok: false,
        error: buildError(
          'MALFORMED_RESPONSE',
          `BEA series ${seriesCode} has invalid resolvedLine "${String(rawSeries.resolvedLine)}".`,
          nowMs,
        ),
      };
    }

    if (
      !spec.allowDynamicLineDrift &&
      rawSeries.resolvedLine !== spec.expectedLine
    ) {
      return {
        ok: false,
        error: buildError(
          'MALFORMED_RESPONSE',
          `BEA series ${seriesCode} resolvedLine ${rawSeries.resolvedLine} does not match expected line ${spec.expectedLine}.`,
          nowMs,
        ),
      };
    }

    if (rawSeries.frequency !== spec.expectedFrequency) {
      return {
        ok: false,
        error: buildError(
          'MALFORMED_RESPONSE',
          `BEA series ${seriesCode} frequency "${String(rawSeries.frequency)}" does not match expected "${spec.expectedFrequency}".`,
          nowMs,
        ),
      };
    }

    if (rawSeries.metricName !== spec.expectedMetricName) {
      return {
        ok: false,
        error: buildError(
          'MALFORMED_RESPONSE',
          `BEA series ${seriesCode} metricName "${String(rawSeries.metricName)}" does not match expected "${spec.expectedMetricName}".`,
          nowMs,
        ),
      };
    }

    if (rawSeries.calculationType !== spec.expectedCalculationType) {
      return {
        ok: false,
        error: buildError(
          'MALFORMED_RESPONSE',
          `BEA series ${seriesCode} calculationType "${String(rawSeries.calculationType)}" does not match expected "${spec.expectedCalculationType}".`,
          nowMs,
        ),
      };
    }

    if (!Array.isArray(rawSeries.observations) || rawSeries.observations.length === 0) {
      return {
        ok: false,
        error: buildError(
          'MALFORMED_RESPONSE',
          `BEA series ${seriesCode} must contain a non-empty observations array.`,
          nowMs,
        ),
      };
    }

    try {
      const seenPeriods = new Set<string>();
      const parsedObservations: BeaObservationPoint[] = [];

      for (const rawObs of rawSeries.observations) {
        if (!isPlainObject(rawObs)) {
          throw new Error(
            `BEA series ${seriesCode} contains a non-object observation entry.`,
          );
        }

        const { period, observationYear, subPeriod } = parseBeaPeriod(
          rawObs.period,
          spec.expectedFrequency,
          seriesCode,
        );

        if (seenPeriods.has(period)) {
          throw new Error(
            `BEA series ${seriesCode} contains duplicate observation period "${period}".`,
          );
        }
        seenPeriods.add(period);

        const value = parseRequiredFiniteValue(rawObs.value, seriesCode, period);

        parsedObservations.push({
          period,
          observationYear,
          subPeriod,
          value,
        });
      }

      parsedObservations.sort((a, b) => a.period.localeCompare(b.period));

      const normalizedForSeries: NormalizedOfficialObservation[] =
        parsedObservations.map((obs) => ({
          indicatorId: target.indicatorId,
          officialSeriesId: spec.seriesCode,
          sourceAgency: BEA_SOURCE_AGENCY,
          observationYear: obs.observationYear,
          observationPeriod: obs.subPeriod,
          rawValue: obs.value,
          unit: spec.unit,
          sourceUrl: target.officialReleaseUrl,
          retrievedAt,
          validationStatus: 'valid',
          footnotes: [],
        }));

      const latestObservation =
        parsedObservations[parsedObservations.length - 1];
      const previousObservation =
        parsedObservations.length >= 2
          ? parsedObservations[parsedObservations.length - 2]
          : null;

      normalizedSeries.push({
        seriesCode: spec.seriesCode,
        seriesRole: spec.seriesRole,
        sourceTable: spec.expectedTable,
        expectedLine: spec.expectedLine,
        resolvedLine: rawSeries.resolvedLine,
        lineMatchesExpected: rawSeries.resolvedLine === spec.expectedLine,
        frequency: spec.expectedFrequency,
        metricName: spec.expectedMetricName,
        calculationType: spec.expectedCalculationType,
        seasonalAdjustment: spec.seasonalAdjustment,
        isAnnualizedRate: spec.isAnnualizedRate,
        defaultScale: spec.defaultScale,
        unit: spec.unit,
        observationTransform: spec.observationTransform,
        observationCount: parsedObservations.length,
        earliestObservation: parsedObservations[0],
        latestObservation,
        previousObservation,
        observations: parsedObservations,
        normalizedObservations: normalizedForSeries,
      });

      allNormalizedObservations.push(...normalizedForSeries);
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

  for (const requiredCode of expectedSeriesCodes) {
    if (!seenSeriesCodes.has(requiredCode)) {
      return {
        ok: false,
        error: buildError(
          'MALFORMED_RESPONSE',
          `BEA snapshot for ${target.indicatorId} is missing required series "${requiredCode}".`,
          nowMs,
        ),
      };
    }
  }

  // Primary series appears first for predictable display/consumer ordering
  normalizedSeries.sort((a, b) => {
    if (a.seriesRole === b.seriesRole) {
      return a.seriesCode.localeCompare(b.seriesCode);
    }
    return a.seriesRole === 'primary' ? -1 : 1;
  });

  return {
    ok: true,
    schemaVersion,
    generatedAtUtc,
    sourceLastModified,
    sha256,
    series: normalizedSeries,
    normalizedObservations: allNormalizedObservations,
  };
}

/**
 * Fetches and validates one official BEA indicator snapshot via browser simple CORS GET.
 * Never imports or accesses Firestore and never adds custom request headers.
 */
export async function fetchBeaIndicatorSnapshot(
  params: FetchBeaIndicatorSnapshotParams,
  options: BeaSnapshotConnectorOptions = {},
): Promise<BeaSnapshotFetchResult> {
  const nowFn = options.nowFn ?? Date.now;
  const startNowMs = nowFn();
  const target = getBeaSnapshotTarget(params.indicatorId);

  if (!target) {
    return {
      ok: false,
      indicatorId: String(params.indicatorId),
      requestUrl: null,
      error: buildError(
        'INVALID_INDICATOR_ID',
        `Unsupported BEA indicatorId "${String(params.indicatorId)}". Expected one of: usd-gdp, usd-pce-headline, usd-pce-core.`,
        startNowMs,
      ),
      coalesced: false,
    };
  }

  const maxSnapshotAgeHours = Math.max(
    1,
    options.maxSnapshotAgeHours ?? BEA_SNAPSHOT_LIMITS.defaultMaxAgeHours,
  );

  if (options.signal?.aborted) {
    return {
      ok: false,
      indicatorId: target.indicatorId,
      requestUrl: target.snapshotUrl,
      error: buildError(
        'ABORTED',
        `BEA snapshot request for ${target.indicatorId} aborted before execution.`,
        startNowMs,
      ),
      coalesced: false,
    };
  }

  if (!options.forceRefresh) {
    const cached = readCachedBeaEntry(target.indicatorId, startNowMs);
    if (cached) {
      const freshness = computeFreshness(
        cached.result.generatedAtUtc,
        startNowMs,
        maxSnapshotAgeHours,
      );
      return {
        ...cached.result,
        snapshotAgeHours: freshness.snapshotAgeHours,
        freshnessStatus: freshness.freshnessStatus,
        fromCache: true,
        coalesced: false,
      };
    }
  }

  const existingInFlight = inFlightRequests.get(target.snapshotUrl);
  if (existingInFlight) {
    const shared = await existingInFlight;
    return { ...shared, coalesced: true };
  }

  const fetchImpl = options.fetchFn ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    return {
      ok: false,
      indicatorId: target.indicatorId,
      requestUrl: target.snapshotUrl,
      error: buildError(
        'NETWORK_ERROR',
        'Fetch API is unavailable in the current runtime environment.',
        startNowMs,
      ),
      coalesced: false,
    };
  }

  const timeoutMs = options.timeoutMs ?? BEA_SNAPSHOT_LIMITS.defaultTimeoutMs;
  const maxRetries = Math.max(
    0,
    options.maxRetries ?? BEA_SNAPSHOT_LIMITS.defaultMaxRetries,
  );
  const retryDelayMs = Math.max(
    0,
    options.retryDelayMs ?? BEA_SNAPSHOT_LIMITS.defaultRetryDelayMs,
  );
  const cacheTtlMs = Math.max(
    0,
    options.cacheTtlMs ?? BEA_SNAPSHOT_LIMITS.defaultCacheTtlMs,
  );

  const runFetch = async (): Promise<BeaSnapshotFetchResult> => {
    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      if (attempt > 0 && retryDelayMs > 0) {
        await sleep(retryDelayMs * attempt);
      }

      const { signal, didTimeout, cleanup } = combineAbortSignals(
        options.signal,
        timeoutMs,
      );

      try {
        // Simple CORS GET: no custom headers and no request body (GitHub Pages returns HTTP 405 on OPTIONS preflight)
        const response = await fetchImpl(target.snapshotUrl, {
          method: 'GET',
          signal,
        });

        const attemptNowMs = nowFn();

        if (response.status === 429) {
          const retryAfterSeconds = parseRetryAfterSeconds(response.headers);
          return {
            ok: false,
            indicatorId: target.indicatorId,
            requestUrl: target.snapshotUrl,
            error: buildError(
              'RATE_LIMITED',
              'BEA snapshot endpoint returned HTTP 429 Too Many Requests.',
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
          const failure: BeaSnapshotFetchFailure = {
            ok: false,
            indicatorId: target.indicatorId,
            requestUrl: target.snapshotUrl,
            error: buildError(
              'HTTP_ERROR',
              `BEA snapshot endpoint returned HTTP ${response.status} ${response.statusText || ''}`.trim(),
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

        if (!hasValidJsonContentType(response.headers)) {
          const rawContentType = response.headers?.get?.('content-type') ?? '';
          return {
            ok: false,
            indicatorId: target.indicatorId,
            requestUrl: target.snapshotUrl,
            error: buildError(
              'MALFORMED_RESPONSE',
              `BEA snapshot endpoint returned unexpected Content-Type "${rawContentType}" instead of application/json.`,
              attemptNowMs,
              { httpStatus: response.status },
            ),
            coalesced: false,
          };
        }

        let jsonPayload: unknown;
        try {
          jsonPayload = await response.json();
        } catch {
          return {
            ok: false,
            indicatorId: target.indicatorId,
            requestUrl: target.snapshotUrl,
            error: buildError(
              'MALFORMED_RESPONSE',
              `BEA snapshot endpoint returned invalid JSON for ${target.indicatorId}.`,
              attemptNowMs,
              { httpStatus: response.status },
            ),
            coalesced: false,
          };
        }

        const retrievedAt = new Date(attemptNowMs).toISOString();
        const validated = validateAndNormalizeBeaSnapshotPayload(
          jsonPayload,
          target,
          retrievedAt,
          attemptNowMs,
        );

        if (!validated.ok) {
          return {
            ok: false,
            indicatorId: target.indicatorId,
            requestUrl: target.snapshotUrl,
            error: validated.error,
            coalesced: false,
          };
        }

        const expiresAtMs = attemptNowMs + cacheTtlMs;
        const baseCacheable: CachedBeaSnapshotEntry['result'] = {
          ok: true,
          indicatorId: target.indicatorId,
          registryCode: target.registryCode,
          snapshotIndicatorCode: target.expectedSnapshotIndicatorCode,
          schemaVersion: validated.schemaVersion,
          requestUrl: target.snapshotUrl,
          httpStatus: response.status,
          sourceAgency: BEA_SOURCE_AGENCY,
          sourceFile: target.expectedSourceFile,
          officialReleaseUrl: target.officialReleaseUrl,
          generatedAtUtc: validated.generatedAtUtc,
          sourceLastModified: validated.sourceLastModified,
          sha256: validated.sha256,
          retrievedAt,
          cachedAt: retrievedAt,
          expiresAt: new Date(expiresAtMs).toISOString(),
          annualizationNotice: BEA_ANNUALIZATION_NOTICE,
          primarySeriesCode: target.primarySeriesCode,
          series: validated.series,
          normalizedObservations: validated.normalizedObservations,
        };

        if (cacheTtlMs > 0) {
          writeCachedBeaEntry(target.indicatorId, {
            result: baseCacheable,
            cachedAtMs: attemptNowMs,
            expiresAtMs,
          });
        }

        const freshness = computeFreshness(
          validated.generatedAtUtc,
          attemptNowMs,
          maxSnapshotAgeHours,
        );

        return {
          ...baseCacheable,
          snapshotAgeHours: freshness.snapshotAgeHours,
          freshnessStatus: freshness.freshnessStatus,
          fromCache: false,
          coalesced: false,
        };
      } catch (rawError) {
        const failNowMs = nowFn();
        if (didTimeout()) {
          const failure: BeaSnapshotFetchFailure = {
            ok: false,
            indicatorId: target.indicatorId,
            requestUrl: target.snapshotUrl,
            error: buildError(
              'TIMEOUT',
              `BEA snapshot request timed out after ${timeoutMs}ms.`,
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
            indicatorId: target.indicatorId,
            requestUrl: target.snapshotUrl,
            error: buildError(
              'ABORTED',
              `BEA snapshot request for ${target.indicatorId} was cancelled.`,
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
        const failure: BeaSnapshotFetchFailure = {
          ok: false,
          indicatorId: target.indicatorId,
          requestUrl: target.snapshotUrl,
          error: buildError(
            'NETWORK_ERROR',
            `BEA snapshot network error: ${rawMessage}`,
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
      indicatorId: target.indicatorId,
      requestUrl: target.snapshotUrl,
      error: buildError(
        'NETWORK_ERROR',
        `BEA snapshot request for ${target.indicatorId} exhausted retry budget.`,
        nowFn(),
      ),
      coalesced: false,
    };
  };

  const promise = runFetch().finally(() => {
    if (inFlightRequests.get(target.snapshotUrl) === promise) {
      inFlightRequests.delete(target.snapshotUrl);
    }
  });

  inFlightRequests.set(target.snapshotUrl, promise);
  return promise;
}

/**
 * Fetches all 3 verified BEA indicator snapshots (GDP, Headline PCE, Core PCE) in parallel.
 */
export async function fetchAllBeaIndicatorSnapshots(
  options: BeaSnapshotConnectorOptions = {},
): Promise<Record<BeaSnapshotIndicatorId, BeaSnapshotFetchResult>> {
  const [gdp, pceHeadline, pceCore] = await Promise.all([
    fetchBeaIndicatorSnapshot({ indicatorId: 'usd-gdp' }, options),
    fetchBeaIndicatorSnapshot({ indicatorId: 'usd-pce-headline' }, options),
    fetchBeaIndicatorSnapshot({ indicatorId: 'usd-pce-core' }, options),
  ]);

  return {
    'usd-gdp': gdp,
    'usd-pce-headline': pceHeadline,
    'usd-pce-core': pceCore,
  };
}
