import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Database,
  ExternalLink,
  Info,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import type { BlsConnectorError, BlsConnectorStatus } from '../../services/blsDataConnectorService';
import {
  BLS_INFLATION_SA_CONVENTION_NOTICE,
  clearBlsInflationCache,
  fetchAllBlsInflationIndicators,
  fetchBlsInflationIndicator,
  getBlsInflationCacheEntrySummary,
  getBlsInflationQuotaStatus,
  getVerifiedBlsInflationCatalog,
  type BlsInflationFetchFailure,
  type BlsInflationFetchSuccess,
  type BlsInflationIndicatorId,
  type BlsInflationObservation,
  type DerivedCalculationStatus,
  type VerifiedBlsInflationTarget,
} from '../../services/blsInflationConnectorService';

const INFLATION_CATALOG: readonly VerifiedBlsInflationTarget[] =
  getVerifiedBlsInflationCatalog();

const INDICATOR_SHORT_TITLES: Readonly<
  Record<BlsInflationIndicatorId, string>
> = {
  'usd-cpi-headline': 'Headline CPI',
  'usd-cpi-core': 'Core CPI',
  'usd-ppi-headline': 'Headline PPI',
  'usd-ppi-core': 'Core PPI',
};

type IndicatorPreviewState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready'; data: BlsInflationFetchSuccess }
  | { status: 'error'; failure: BlsInflationFetchFailure };

type PreviewStateMap = Record<BlsInflationIndicatorId, IndicatorPreviewState>;
type CacheSummaryMap = Record<
  BlsInflationIndicatorId,
  ReturnType<typeof getBlsInflationCacheEntrySummary>
>;

function buildInitialStates(): PreviewStateMap {
  return {
    'usd-cpi-headline': { status: 'idle' },
    'usd-cpi-core': { status: 'idle' },
    'usd-ppi-headline': { status: 'idle' },
    'usd-ppi-core': { status: 'idle' },
  };
}

function readAllCacheSummaries(): CacheSummaryMap {
  return {
    'usd-cpi-headline': getBlsInflationCacheEntrySummary('usd-cpi-headline'),
    'usd-cpi-core': getBlsInflationCacheEntrySummary('usd-cpi-core'),
    'usd-ppi-headline': getBlsInflationCacheEntrySummary('usd-ppi-headline'),
    'usd-ppi-core': getBlsInflationCacheEntrySummary('usd-ppi-core'),
  };
}

function formatIndexValue(value: number | null): string {
  if (value === null) {
    return 'Missing / N/A';
  }
  return value.toLocaleString('en-US', {
    minimumFractionDigits: 3,
    maximumFractionDigits: 3,
  });
}

function formatSignedPercent(value: number | null): string {
  if (value === null) {
    return 'Missing / N/A';
  }
  const normalized = Object.is(value, -0) ? 0 : value;
  const prefix = normalized > 0 ? '+' : '';
  return `${prefix}${normalized.toFixed(2)}%`;
}

function formatDerivedMissingReason(
  status: DerivedCalculationStatus,
  periodLabel: 'prior month' | 'prior year',
): string {
  if (status === 'missing_current') {
    return 'Latest observation value is unavailable.';
  }
  if (status === 'missing_prior_period') {
    return `Exact ${periodLabel} observation is absent or unavailable.`;
  }
  if (status === 'non_positive_base') {
    return `Comparison ${periodLabel} index is <= 0.`;
  }
  return '';
}

function explainConnectorError(error: BlsConnectorError): string {
  switch (error.code) {
    case 'DAILY_LIMIT_EXCEEDED':
      return 'Shared daily BLS Public Data API v1 quota (25 requests/day) is exhausted. Cached indicators remain readable until TTL expiry.';
    case 'RATE_LIMITED':
      return 'BLS API rate limit reached (HTTP 429). Wait before retrying to protect remaining daily quota.';
    case 'NETWORK_ERROR':
      return 'Network request failed or was blocked by browser CORS policy before a response could be read.';
    case 'TIMEOUT':
      return 'BLS API v1 request timed out before returning official observations.';
    case 'HTTP_ERROR':
      return `BLS API v1 returned HTTP ${error.httpStatus ?? 'error'}. Verify upstream service availability and retry manually.`;
    case 'MALFORMED_RESPONSE':
    case 'SERIES_MISMATCH':
      return 'Response failed strict monthly CPI/PPI validation (non-monthly period, M13, duplicate month, or invalid value).';
    case 'ABORTED':
      return 'Request was cancelled before completion.';
    default:
      return 'Unable to load verified BLS CPI/PPI data.';
  }
}

function formatObservationFootnotes(obs: BlsInflationObservation | null): string {
  if (!obs || obs.footnotes.length === 0) {
    return '';
  }
  return obs.footnotes
    .map((fn) => [fn.code, fn.text].filter(Boolean).join(': '))
    .filter(Boolean)
    .join(' | ');
}

/**
 * Read-only official BLS CPI & PPI dashboard panel (Step 10, Stage B).
 * Uses `blsInflationConnectorService.ts` exclusively with manual triggers only.
 * Never auto-fetches, never polls, never invents data, and never writes to Firestore.
 */
export function BlsInflationPreviewCard() {
  const [statesById, setStatesById] =
    useState<PreviewStateMap>(buildInitialStates);
  const [cacheById, setCacheById] =
    useState<CacheSummaryMap>(readAllCacheSummaries);
  const [quotaSnapshot, setQuotaSnapshot] = useState<BlsConnectorStatus>(() =>
    getBlsInflationQuotaStatus(),
  );
  const [isBatchLoading, setIsBatchLoading] = useState(false);

  const activeIndicatorsRef = useRef<Set<BlsInflationIndicatorId>>(new Set());
  const batchLockRef = useRef(false);
  const abortControllersRef = useRef<Set<AbortController>>(new Set());
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    const controllers = abortControllersRef.current;
    return () => {
      isMountedRef.current = false;
      for (const controller of controllers) {
        controller.abort();
      }
      controllers.clear();
    };
  }, []);

  const syncMetadata = (latestQuota?: BlsConnectorStatus) => {
    if (!isMountedRef.current) {
      return;
    }
    setCacheById(readAllCacheSummaries());
    setQuotaSnapshot(latestQuota ?? getBlsInflationQuotaStatus());
  };

  const handleFetchSingle = async (
    indicatorId: BlsInflationIndicatorId,
    forceRefresh: boolean,
  ) => {
    if (
      batchLockRef.current ||
      activeIndicatorsRef.current.has(indicatorId)
    ) {
      return;
    }

    activeIndicatorsRef.current.add(indicatorId);
    const controller = new AbortController();
    abortControllersRef.current.add(controller);

    if (isMountedRef.current) {
      setStatesById((prev) => ({
        ...prev,
        [indicatorId]: { status: 'loading' },
      }));
    }

    try {
      const result = await fetchBlsInflationIndicator(
        { indicatorId },
        {
          forceRefresh,
          signal: controller.signal,
        },
      );

      if (!isMountedRef.current) {
        return;
      }

      setStatesById((prev) => ({
        ...prev,
        [indicatorId]: result.ok
          ? { status: 'ready', data: result }
          : { status: 'error', failure: result },
      }));
      syncMetadata(result.quotaStatus);
    } finally {
      activeIndicatorsRef.current.delete(indicatorId);
      abortControllersRef.current.delete(controller);
      syncMetadata();
    }
  };

  const handleFetchAll = async (forceRefresh: boolean) => {
    if (batchLockRef.current || activeIndicatorsRef.current.size > 0) {
      return;
    }

    batchLockRef.current = true;
    const controller = new AbortController();
    abortControllersRef.current.add(controller);

    if (isMountedRef.current) {
      setIsBatchLoading(true);
      setStatesById({
        'usd-cpi-headline': { status: 'loading' },
        'usd-cpi-core': { status: 'loading' },
        'usd-ppi-headline': { status: 'loading' },
        'usd-ppi-core': { status: 'loading' },
      });
    }

    try {
      const batch = await fetchAllBlsInflationIndicators({
        forceRefresh,
        signal: controller.signal,
      });

      if (!isMountedRef.current) {
        return;
      }

      setStatesById((prev) => {
        const next = { ...prev };
        for (const id of INFLATION_CATALOG.map((item) => item.indicatorId)) {
          const res = batch.results[id];
          next[id] = res.ok
            ? { status: 'ready', data: res }
            : { status: 'error', failure: res };
        }
        return next;
      });
      syncMetadata(batch.quotaStatus);
    } finally {
      batchLockRef.current = false;
      abortControllersRef.current.delete(controller);
      if (isMountedRef.current) {
        setIsBatchLoading(false);
        syncMetadata();
      }
    }
  };

  const handleClearCache = () => {
    if (isAnyLoading) {
      return;
    }
    clearBlsInflationCache();
    syncMetadata();
    setStatesById(buildInitialStates());
  };

  const handleClearSingleCache = (indicatorId: BlsInflationIndicatorId) => {
    if (isAnyLoading) {
      return;
    }
    clearBlsInflationCache(indicatorId);
    syncMetadata();
    if (statesById[indicatorId].status === 'ready') {
      setStatesById((prev) => ({
        ...prev,
        [indicatorId]: { status: 'idle' },
      }));
    }
  };

  const isAnyLoading =
    isBatchLoading ||
    INFLATION_CATALOG.some(
      (item) => statesById[item.indicatorId].status === 'loading',
    );
  const anyCached = INFLATION_CATALOG.some(
    (item) => cacheById[item.indicatorId] !== null,
  );
  const readyCount = INFLATION_CATALOG.filter(
    (item) => statesById[item.indicatorId].status === 'ready',
  ).length;
  const errorCount = INFLATION_CATALOG.filter(
    (item) => statesById[item.indicatorId].status === 'error',
  ).length;

  return (
    <section
      aria-label="Official BLS CPI and PPI Inflation Reader"
      className="rounded-xl border border-neutral-300 bg-white text-neutral-950 dark:border-neutral-800 dark:bg-neutral-950 dark:text-white"
    >
      {/* Header */}
      <div className="flex flex-col justify-between gap-4 border-b border-neutral-200 bg-neutral-950 px-4 py-4 text-white sm:px-6 lg:flex-row lg:items-center dark:border-neutral-800">
        <div className="min-w-0">
          <p className="font-mono text-xs font-semibold tracking-wider text-amber-400">
            OPHICIALFX · OFFICIAL BLS CPI &amp; PPI (READ-ONLY)
          </p>
          <h3 className="mt-1 font-display text-lg font-semibold text-white sm:text-xl">
            US Inflation Benchmarks (Headline CPI · Core CPI · Headline PPI · Core PPI)
          </h3>
          <p className="mt-1 text-sm leading-relaxed text-neutral-300">
            Published BLS monthly index releases retrieved manually via simple CORS GET. Not real-time market pricing and never written to Firestore.
          </p>
        </div>

        <div className="shrink-0 rounded-lg border border-amber-500/40 bg-neutral-900 px-3.5 py-2.5 text-xs">
          <p className="text-neutral-300">Shared BLS Daily Query Budget</p>
          <p
            aria-live="polite"
            className="mt-0.5 font-mono text-sm font-semibold text-amber-400 tabular-nums"
          >
            {quotaSnapshot.queriesRemainingToday} / {quotaSnapshot.dailyQueryLimit} remaining
          </p>
          <p className="mt-0.5 font-mono text-[11px] text-neutral-400 tabular-nums">
            {readyCount}/4 Loaded{errorCount > 0 ? ` · ${errorCount} Error` : ''}
          </p>
        </div>
      </div>

      <div className="space-y-5 px-3.5 py-5 sm:px-6">
        {/* Mandatory Disclosures */}
        <div
          role="note"
          className="rounded-lg border border-amber-300 bg-amber-50/75 p-3.5 text-xs leading-relaxed text-neutral-900 sm:p-4 dark:border-amber-500/35 dark:bg-amber-950/20 dark:text-amber-100"
        >
          <p className="break-words">
            <span className="font-semibold text-neutral-950 dark:text-amber-300">
              Published Economic Releases (Not Real-Time):
            </span>{' '}
            Readings reflect official scheduled Bureau of Labor Statistics monthly publications over a 3-year window, not live streaming market quotes.
          </p>
          <p className="mt-1.5 break-words">
            <span className="font-semibold text-neutral-950 dark:text-amber-300">
              Derived SA vs Official NSA Disclosure:
            </span>{' '}
            {BLS_INFLATION_SA_CONVENTION_NOTICE}
          </p>
        </div>

        {/* Batch Controls */}
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => void handleFetchAll(false)}
            disabled={isAnyLoading}
            aria-busy={isBatchLoading}
            className="inline-flex min-h-[44px] max-w-full items-center justify-center gap-2 rounded-lg bg-neutral-950 px-4 py-2.5 text-xs font-semibold text-white transition-colors duration-150 hover:bg-neutral-800 focus-visible:outline-2 focus-visible:outline-amber-500 disabled:cursor-not-allowed disabled:opacity-60 sm:text-sm dark:bg-amber-500 dark:text-neutral-950 dark:hover:bg-amber-400"
          >
            {isBatchLoading ? (
              <RefreshCw className="h-4 w-4 shrink-0 animate-spin" />
            ) : (
              <Database className="h-4 w-4 shrink-0 text-amber-400 dark:text-neutral-950" />
            )}
            <span>
              {isBatchLoading ? 'Fetching CPI & PPI...' : 'Fetch All 4 CPI & PPI'}
            </span>
          </button>

          <button
            type="button"
            onClick={() => void handleFetchAll(true)}
            disabled={isAnyLoading || quotaSnapshot.queriesRemainingToday <= 0}
            aria-busy={isBatchLoading}
            className="inline-flex min-h-[44px] max-w-full items-center justify-center gap-2 rounded-lg border border-neutral-300 bg-white px-4 py-2.5 text-xs font-medium text-neutral-900 transition-colors duration-150 hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-amber-500 disabled:cursor-not-allowed disabled:opacity-60 sm:text-sm dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100 dark:hover:bg-neutral-800"
          >
            <RefreshCw className="h-4 w-4 shrink-0" />
            <span>Force Refresh</span>
          </button>

          <button
            type="button"
            onClick={handleClearCache}
            disabled={isAnyLoading || !anyCached}
            className="inline-flex min-h-[44px] max-w-full items-center justify-center gap-2 rounded-lg border border-neutral-300 bg-white px-4 py-2.5 text-xs font-medium text-neutral-800 transition-colors duration-150 hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-amber-500 disabled:cursor-not-allowed disabled:opacity-50 sm:text-sm dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-200 dark:hover:bg-neutral-800"
          >
            <Trash2 className="h-4 w-4 shrink-0" />
            <span>Clear CPI/PPI Cache</span>
          </button>
        </div>

        {/* Indicator Grid */}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {INFLATION_CATALOG.map((target) => {
            const state = statesById[target.indicatorId];
            const cacheSummary = cacheById[target.indicatorId];
            const isLoading = state.status === 'loading';
            const shortTitle = INDICATOR_SHORT_TITLES[target.indicatorId];

            const data = state.status === 'ready' ? state.data : null;
            const latestObs = data?.latestObservation ?? null;
            const prevObs = data?.previousMonthObservation ?? null;
            const latestValidObs = data?.latestValidObservation ?? null;
            const latestFootnotesText = formatObservationFootnotes(latestObs);

            const hasPreliminaryOnLatest = Boolean(latestObs?.isPreliminary);
            const hasUnavailableOnLatest = Boolean(
              latestObs?.isUnavailable ||
                (latestObs !== null && latestObs.indexValue === null),
            );
            const hasAnyPreliminaryInSeries =
              (data?.preliminaryPeriods.length ?? 0) > 0;
            const hasAnyUnavailableInSeries =
              (data?.unavailablePeriods.length ?? 0) > 0;

            return (
              <article
                key={target.indicatorId}
                aria-label={`${shortTitle} Inflation Card`}
                className="flex min-w-0 flex-col rounded-xl border border-neutral-200 bg-neutral-50/70 dark:border-neutral-800 dark:bg-neutral-900/70"
              >
                {/* Card Header */}
                <div className="border-b border-neutral-200 px-3.5 py-3.5 sm:px-5 dark:border-neutral-800">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="break-words font-mono text-xs font-semibold text-amber-700 dark:text-amber-400">
                        {target.code} · {target.blsSeriesId} · {target.seasonalAdjustment}
                      </p>
                      <h4 className="mt-0.5 break-words font-display text-base font-semibold text-neutral-950 dark:text-white">
                        {shortTitle}
                      </h4>
                      <p className="mt-0.5 break-words text-xs text-neutral-600 dark:text-neutral-400">
                        Base: {target.basePeriodLabel} · {target.rawUnit}
                      </p>
                    </div>

                    {data && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        {hasPreliminaryOnLatest && (
                          <span className="rounded border border-amber-400 bg-amber-50 px-2 py-0.5 font-mono text-[11px] font-semibold text-amber-900 dark:border-amber-500/50 dark:bg-amber-950/50 dark:text-amber-200">
                            Preliminary (P)
                          </span>
                        )}
                        {hasUnavailableOnLatest && (
                          <span className="rounded border border-rose-400 bg-rose-50 px-2 py-0.5 font-mono text-[11px] font-semibold text-rose-900 dark:border-rose-500/50 dark:bg-rose-950/50 dark:text-rose-200">
                            Missing (X)
                          </span>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Per-indicator actions */}
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        void handleFetchSingle(target.indicatorId, false)
                      }
                      disabled={isAnyLoading}
                      aria-busy={isLoading}
                      className="inline-flex min-h-[40px] max-w-full items-center justify-center gap-1.5 rounded-lg bg-neutral-900 px-3 py-2 text-xs font-semibold text-white transition-colors duration-150 hover:bg-neutral-800 focus-visible:outline-2 focus-visible:outline-amber-500 disabled:cursor-not-allowed disabled:opacity-60 dark:bg-white dark:text-neutral-950 dark:hover:bg-neutral-200"
                    >
                      <RefreshCw
                        className={`h-3.5 w-3.5 shrink-0 ${isLoading ? 'animate-spin' : ''}`}
                      />
                      <span>{isLoading ? 'Fetching...' : `Fetch ${shortTitle}`}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        void handleFetchSingle(target.indicatorId, true)
                      }
                      disabled={
                        isAnyLoading || quotaSnapshot.queriesRemainingToday <= 0
                      }
                      aria-busy={isLoading}
                      className="inline-flex min-h-[40px] max-w-full items-center justify-center gap-1.5 rounded-lg border border-neutral-300 bg-white px-3 py-2 text-xs font-medium text-neutral-800 transition-colors duration-150 hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-amber-500 disabled:cursor-not-allowed disabled:opacity-60 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-200 dark:hover:bg-neutral-800"
                    >
                      <span>Force Refresh</span>
                    </button>

                    {cacheSummary && (
                      <button
                        type="button"
                        onClick={() => handleClearSingleCache(target.indicatorId)}
                        disabled={isAnyLoading}
                        className="inline-flex min-h-[40px] max-w-full items-center justify-center gap-1.5 rounded-lg border border-neutral-300 bg-white px-2.5 py-2 text-xs font-medium text-neutral-700 transition-colors duration-150 hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-amber-500 disabled:cursor-not-allowed disabled:opacity-50 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-300 dark:hover:bg-neutral-800"
                      >
                        <Trash2 className="h-3.5 w-3.5 shrink-0" />
                        <span>Clear</span>
                      </button>
                    )}
                  </div>
                </div>

                {/* Card Body */}
                <div className="min-w-0 flex-1 p-3.5 sm:p-5">
                  {state.status === 'idle' && (
                    <div className="space-y-2 text-xs text-neutral-600 dark:text-neutral-300">
                      <p className="leading-relaxed">
                        Idle — click <span className="font-semibold text-neutral-950 dark:text-white">Fetch {shortTitle}</span> or{' '}
                        <span className="font-semibold text-neutral-950 dark:text-white">Fetch All 4 CPI &amp; PPI</span> to load official BLS observations. No readings are preloaded or simulated.
                      </p>
                      {cacheSummary && (
                        <p className="break-words font-mono text-[11px] text-amber-800 dark:text-amber-300">
                          Fresh session cache ready ({cacheSummary.observationCount} obs cached at {cacheSummary.cachedAt}; 0 daily quota on read).
                        </p>
                      )}
                    </div>
                  )}

                  {state.status === 'loading' && (
                    <div
                      role="status"
                      aria-live="polite"
                      className="flex items-center gap-2.5 py-4 text-xs text-neutral-700 dark:text-neutral-300"
                    >
                      <RefreshCw className="h-4 w-4 shrink-0 animate-spin text-amber-600 dark:text-amber-400" />
                      <span className="min-w-0 break-words">
                        Requesting {shortTitle} ({target.blsSeriesId}) from official BLS API v1...
                      </span>
                    </div>
                  )}

                  {state.status === 'error' && (
                    <div
                      role="alert"
                      className="rounded-lg border border-rose-300 bg-rose-50 p-3.5 text-xs text-rose-900 dark:border-rose-800 dark:bg-rose-950/35 dark:text-rose-200"
                    >
                      <div className="flex items-start gap-2.5">
                        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                        <div className="min-w-0 flex-1 space-y-1">
                          <p className="break-words font-semibold">
                            {shortTitle} Failed ({state.failure.error.code}
                            {state.failure.error.httpStatus !== undefined
                              ? ` · HTTP ${state.failure.error.httpStatus}`
                              : ''}
                            )
                          </p>
                          <p className="break-words leading-relaxed">
                            {explainConnectorError(state.failure.error)}
                          </p>
                          <p className="break-words font-mono text-[11px] text-rose-800 dark:text-rose-300">
                            Detail: {state.failure.error.message}
                          </p>
                          {state.failure.error.retryAfterSeconds !== undefined &&
                            state.failure.error.retryAfterSeconds !== null && (
                              <p className="font-mono text-[11px]">
                                Retry-After: {state.failure.error.retryAfterSeconds}s
                              </p>
                            )}
                          <p className="font-mono text-[11px] text-rose-700 dark:text-rose-400">
                            Occurred at: {state.failure.error.occurredAt}
                          </p>
                        </div>
                      </div>
                    </div>
                  )}

                  {data && (
                    <div className="space-y-4">
                      {data.isEmpty || !latestObs ? (
                        <div
                          role="status"
                          className="rounded-lg border border-neutral-200 bg-white p-4 text-xs text-neutral-700 dark:border-neutral-800 dark:bg-neutral-950 dark:text-neutral-300"
                        >
                          <p className="font-semibold text-neutral-950 dark:text-white">
                            Missing / N/A — Zero Valid Monthly Observations
                          </p>
                          <p className="mt-1 leading-relaxed">
                            BLS returned zero monthly observations for {target.blsSeriesId} in the requested 3-year window.
                          </p>
                        </div>
                      ) : (
                        <>
                          {/* Primary Index & Derived Rates Grid */}
                          <div className="grid grid-cols-1 gap-3 rounded-lg border border-neutral-200 bg-white p-3.5 sm:grid-cols-2 dark:border-neutral-800 dark:bg-neutral-950">
                            {/* Latest Official Index Level */}
                            <div className="min-w-0">
                              <span className="block break-words text-xs text-neutral-500 dark:text-neutral-400">
                                Latest Official Index ({latestObs.isoMonth} · {latestObs.period})
                              </span>
                              <span
                                className={`mt-1 block break-words font-mono text-xl font-bold tabular-nums sm:text-2xl ${
                                  latestObs.indexValue === null
                                    ? 'text-rose-700 dark:text-rose-400'
                                    : 'text-neutral-950 dark:text-white'
                                }`}
                              >
                                {formatIndexValue(latestObs.indexValue)}
                              </span>
                              <span className="mt-0.5 block break-words text-[11px] text-neutral-500 dark:text-neutral-400">
                                {data.rawUnit}
                              </span>
                            </div>

                            {/* Previous Observation */}
                            <div className="min-w-0">
                              <span className="block break-words text-xs text-neutral-500 dark:text-neutral-400">
                                {prevObs
                                  ? `Previous Observation (${prevObs.isoMonth} · ${prevObs.period})`
                                  : 'Previous Observation'}
                              </span>
                              <span
                                className={`mt-1 block break-words font-mono text-xl font-semibold tabular-nums sm:text-2xl ${
                                  !prevObs || prevObs.indexValue === null
                                    ? 'text-rose-700 dark:text-rose-400'
                                    : 'text-neutral-800 dark:text-neutral-200'
                                }`}
                              >
                                {prevObs
                                  ? formatIndexValue(prevObs.indexValue)
                                  : 'Missing / N/A'}
                              </span>
                              {prevObs?.isPreliminary && (
                                <span className="mt-0.5 inline-block font-mono text-[11px] font-semibold text-amber-700 dark:text-amber-400">
                                  Preliminary (P)
                                </span>
                              )}
                              {prevObs?.isUnavailable && (
                                <span className="mt-0.5 inline-block font-mono text-[11px] font-semibold text-rose-700 dark:text-rose-400">
                                  Missing (X)
                                </span>
                              )}
                              {!prevObs && (
                                <span className="mt-0.5 block text-[11px] text-neutral-500 dark:text-neutral-400">
                                  Prior calendar month not present
                                </span>
                              )}
                            </div>

                            {/* Derived MoM % (SA) */}
                            <div className="min-w-0 border-t border-neutral-200 pt-3 dark:border-neutral-800">
                              <span className="block break-words text-xs text-neutral-500 dark:text-neutral-400">
                                {data.derivedMomUnit}
                              </span>
                              <span
                                className={`mt-1 block break-words font-mono text-lg font-bold tabular-nums ${
                                  latestObs.momPct === null
                                    ? 'text-rose-700 dark:text-rose-400'
                                    : 'text-neutral-950 dark:text-amber-300'
                                }`}
                              >
                                {formatSignedPercent(latestObs.momPct)}
                              </span>
                              <span className="mt-0.5 block break-words text-[11px] text-neutral-500 dark:text-neutral-400">
                                {latestObs.momStatus === 'computed' && latestObs.momBasePeriod
                                  ? `Derived from ${latestObs.momBasePeriod} (${formatIndexValue(latestObs.momBaseValue)})`
                                  : formatDerivedMissingReason(latestObs.momStatus, 'prior month')}
                              </span>
                            </div>

                            {/* Derived 12-Month % (SA Index) */}
                            <div className="min-w-0 border-t border-neutral-200 pt-3 dark:border-neutral-800">
                              <span className="block break-words text-xs text-neutral-500 dark:text-neutral-400">
                                {data.derivedYoyUnit}
                              </span>
                              <span
                                className={`mt-1 block break-words font-mono text-lg font-bold tabular-nums ${
                                  latestObs.yoyPct === null
                                    ? 'text-rose-700 dark:text-rose-400'
                                    : 'text-neutral-950 dark:text-amber-300'
                                }`}
                              >
                                {formatSignedPercent(latestObs.yoyPct)}
                              </span>
                              <span className="mt-0.5 block break-words text-[11px] text-neutral-500 dark:text-neutral-400">
                                {latestObs.yoyStatus === 'computed' && latestObs.yoyBasePeriod
                                  ? `Derived SA index vs ${latestObs.yoyBasePeriod} (${formatIndexValue(latestObs.yoyBaseValue)}) · Not official NSA rate`
                                  : `${formatDerivedMissingReason(latestObs.yoyStatus, 'prior year')} Not official NSA rate.`}
                              </span>
                            </div>
                          </div>

                          {/* Latest Missing/Preliminary Footnote Notice */}
                          {(hasUnavailableOnLatest ||
                            hasAnyUnavailableInSeries ||
                            hasPreliminaryOnLatest ||
                            hasAnyPreliminaryInSeries) && (
                            <div className="rounded-lg border border-neutral-200 bg-white p-3 text-xs dark:border-neutral-800 dark:bg-neutral-950">
                              <div className="flex items-start gap-2">
                                <Info className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
                                <div className="min-w-0 flex-1 space-y-1">
                                  {(hasUnavailableOnLatest || hasAnyUnavailableInSeries) && (
                                    <p className="break-words text-rose-800 dark:text-rose-300">
                                      <span className="font-semibold">
                                        Missing (X) Official Notice:
                                      </span>{' '}
                                      Unavailable periods in window:{' '}
                                      <span className="font-mono">
                                        {data.unavailablePeriods.join(', ')}
                                      </span>
                                      {latestValidObs &&
                                        latestObs.indexValue === null &&
                                        ` · Latest valid index: ${latestValidObs.isoMonth} (${formatIndexValue(latestValidObs.indexValue)})`}
                                      .
                                    </p>
                                  )}
                                  {(hasPreliminaryOnLatest || hasAnyPreliminaryInSeries) && (
                                    <p className="break-words text-amber-900 dark:text-amber-200">
                                      <span className="font-semibold">
                                        Preliminary (P) Revision Status:
                                      </span>{' '}
                                      {data.preliminaryRevisionWindowMonths > 0
                                        ? `PPI Final Demand indexes remain subject to BLS revision up to ${data.preliminaryRevisionWindowMonths} months.`
                                        : 'Latest reading marked Preliminary (P) by BLS.'}{' '}
                                      Periods:{' '}
                                      <span className="font-mono">
                                        {data.preliminaryPeriods.join(', ')}
                                      </span>
                                    </p>
                                  )}
                                  {latestFootnotesText && (
                                    <p className="break-words font-mono text-[11px] text-neutral-600 dark:text-neutral-400">
                                      Latest footnote: {latestFootnotesText}
                                    </p>
                                  )}
                                </div>
                              </div>
                            </div>
                          )}

                          {/* Source Attribution, Timestamps & Cache/Freshness Metadata */}
                          <div className="grid grid-cols-1 gap-3 rounded-lg border border-neutral-200 bg-white p-3.5 text-xs sm:grid-cols-2 dark:border-neutral-800 dark:bg-neutral-950">
                            <div className="min-w-0">
                              <span className="block text-neutral-500 dark:text-neutral-400">
                                Official Source Attribution
                              </span>
                              <span className="mt-0.5 block break-words font-medium text-neutral-950 dark:text-white">
                                {data.sourceAgency}
                              </span>
                              <a
                                href={data.sourceUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="mt-1 inline-flex max-w-full items-center gap-1 break-words font-medium text-amber-700 hover:underline dark:text-amber-400"
                              >
                                <span>Official BLS Release ({data.code})</span>
                                <ExternalLink className="h-3 w-3 shrink-0" />
                              </a>
                            </div>

                            <div className="min-w-0">
                              <span className="block text-neutral-500 dark:text-neutral-400">
                                Retrieval Time &amp; Cache Status
                              </span>
                              <span className="mt-0.5 block break-words font-mono text-neutral-950 dark:text-white">
                                {data.retrievedAt}
                              </span>
                              <span className="mt-0.5 block break-words font-mono text-[11px] text-neutral-600 dark:text-neutral-300">
                                {data.fromCache
                                  ? `Fresh · Session Cache (0 quota · expires ${data.expiresAt})`
                                  : `Fresh · Live BLS GET (cached until ${data.expiresAt})`}
                              </span>
                            </div>

                            <div className="min-w-0 sm:col-span-2">
                              <span className="block break-words font-mono text-[11px] text-neutral-500 dark:text-neutral-400">
                                Window: {data.yearsCovered.join(', ') || 'None'} ({data.validCount} valid · {data.missingValueCount} missing) · {target.seasonalAdjustmentNote}
                              </span>
                            </div>
                          </div>
                        </>
                      )}
                    </div>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      </div>
    </section>
  );
}
