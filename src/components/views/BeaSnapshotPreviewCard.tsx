import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Database,
  ExternalLink,
  Info,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import {
  BEA_ANNUALIZATION_NOTICE,
  clearBeaSnapshotCache,
  fetchBeaIndicatorSnapshot,
  getBeaSnapshotCacheEntrySummary,
  getVerifiedBeaSnapshotCatalog,
  type BeaSnapshotCacheEntrySummary,
  type BeaSnapshotFetchFailure,
  type BeaSnapshotFetchSuccess,
  type BeaSnapshotIndicatorId,
  type NormalizedBeaSeriesData,
  type VerifiedBeaSnapshotTarget,
} from '../../services/beaSnapshotConnectorService';

const BEA_CATALOG: readonly VerifiedBeaSnapshotTarget[] =
  getVerifiedBeaSnapshotCatalog();

const INDICATOR_SHORT_TITLES: Readonly<Record<BeaSnapshotIndicatorId, string>> =
  {
    'usd-gdp': 'Real GDP',
    'usd-pce-headline': 'Headline PCE',
    'usd-pce-core': 'Core PCE',
  };

type IndicatorPreviewState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready'; data: BeaSnapshotFetchSuccess }
  | { status: 'error'; failure: BeaSnapshotFetchFailure };

type PreviewStateMap = Record<BeaSnapshotIndicatorId, IndicatorPreviewState>;
type CacheSummaryMap = Record<
  BeaSnapshotIndicatorId,
  BeaSnapshotCacheEntrySummary | null
>;

function buildInitialStates(): PreviewStateMap {
  return {
    'usd-gdp': { status: 'idle' },
    'usd-pce-headline': { status: 'idle' },
    'usd-pce-core': { status: 'idle' },
  };
}

function readAllCacheSummaries(): CacheSummaryMap {
  return {
    'usd-gdp': getBeaSnapshotCacheEntrySummary('usd-gdp'),
    'usd-pce-headline': getBeaSnapshotCacheEntrySummary('usd-pce-headline'),
    'usd-pce-core': getBeaSnapshotCacheEntrySummary('usd-pce-core'),
  };
}

function formatSeriesObservationValue(
  series: NormalizedBeaSeriesData,
  value: number,
): string {
  if (series.defaultScale === -6) {
    return `${value.toLocaleString('en-US', {
      minimumFractionDigits: 0,
      maximumFractionDigits: 3,
    })}M`;
  }

  if (series.calculationType.toLowerCase().includes('percent change')) {
    return `${value.toLocaleString('en-US', {
      minimumFractionDigits: 1,
      maximumFractionDigits: 3,
    })}%`;
  }

  return value.toLocaleString('en-US', {
    minimumFractionDigits: 3,
    maximumFractionDigits: 3,
  });
}

function getAnnualizationBadgeLabel(series: NormalizedBeaSeriesData): string {
  if (series.isAnnualizedRate) {
    return `Annualized (${series.seasonalAdjustment})`;
  }
  if (series.defaultScale === -6) {
    return `Chained Dollars Level (${series.seasonalAdjustment}, Scale ${series.defaultScale})`;
  }
  if (series.calculationType.toLowerCase().includes('percent change')) {
    return `Non-Annualized MoM % (${series.seasonalAdjustment})`;
  }
  return `Price Index Level (${series.seasonalAdjustment})`;
}

/**
 * Read-only official BEA snapshot verification panel (GDP, Headline PCE, Core PCE).
 * Uses manual refresh triggers only (zero automatic polling and zero Firestore writes).
 */
export function BeaSnapshotPreviewCard() {
  const [statesById, setStatesById] =
    useState<PreviewStateMap>(buildInitialStates);
  const [cacheById, setCacheById] =
    useState<CacheSummaryMap>(readAllCacheSummaries);
  const inFlightLockRef = useRef<Set<BeaSnapshotIndicatorId>>(new Set());
  const abortControllersRef = useRef<
    Map<BeaSnapshotIndicatorId, AbortController>
  >(new Map());
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    const controllers = abortControllersRef.current;
    return () => {
      isMountedRef.current = false;
      for (const controller of controllers.values()) {
        controller.abort();
      }
      controllers.clear();
    };
  }, []);

  const syncCaches = () => {
    if (isMountedRef.current) {
      setCacheById(readAllCacheSummaries());
    }
  };

  const fetchSingleIndicator = async (
    indicatorId: BeaSnapshotIndicatorId,
    forceRefresh: boolean,
  ) => {
    if (inFlightLockRef.current.has(indicatorId)) {
      return;
    }

    inFlightLockRef.current.add(indicatorId);
    const controller = new AbortController();
    abortControllersRef.current.set(indicatorId, controller);

    if (isMountedRef.current) {
      setStatesById((prev) => ({
        ...prev,
        [indicatorId]: { status: 'loading' },
      }));
    }

    try {
      const result = await fetchBeaIndicatorSnapshot(
        { indicatorId },
        {
          forceRefresh,
          signal: controller.signal,
        },
      );

      if (!isMountedRef.current) {
        return;
      }

      if (result.ok) {
        setStatesById((prev) => ({
          ...prev,
          [indicatorId]: { status: 'ready', data: result },
        }));
      } else {
        setStatesById((prev) => ({
          ...prev,
          [indicatorId]: { status: 'error', failure: result },
        }));
      }
    } finally {
      inFlightLockRef.current.delete(indicatorId);
      if (abortControllersRef.current.get(indicatorId) === controller) {
        abortControllersRef.current.delete(indicatorId);
      }
      syncCaches();
    }
  };

  const handleFetchAll = async (forceRefresh: boolean) => {
    await Promise.all(
      BEA_CATALOG.map((target) =>
        fetchSingleIndicator(target.indicatorId, forceRefresh),
      ),
    );
  };

  const handleClearSingleCache = (indicatorId: BeaSnapshotIndicatorId) => {
    if (statesById[indicatorId].status === 'loading') {
      return;
    }
    clearBeaSnapshotCache(indicatorId);
    syncCaches();
    if (statesById[indicatorId].status === 'ready') {
      setStatesById((prev) => ({
        ...prev,
        [indicatorId]: { status: 'idle' },
      }));
    }
  };

  const handleClearAllCaches = () => {
    if (anyLoading) {
      return;
    }
    clearBeaSnapshotCache();
    syncCaches();
    setStatesById(buildInitialStates());
  };

  const anyLoading = BEA_CATALOG.some(
    (item) => statesById[item.indicatorId].status === 'loading',
  );
  const anyCached = BEA_CATALOG.some(
    (item) => cacheById[item.indicatorId] !== null,
  );
  const readyCount = BEA_CATALOG.filter(
    (item) => statesById[item.indicatorId].status === 'ready',
  ).length;
  const errorCount = BEA_CATALOG.filter(
    (item) => statesById[item.indicatorId].status === 'error',
  ).length;

  return (
    <section
      aria-label="Official BEA Public Snapshot Reader"
      className="rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900"
    >
      <div className="flex flex-col justify-between gap-4 border-b border-slate-200 px-4 py-4 sm:px-6 lg:flex-row lg:items-center dark:border-slate-800">
        <div className="min-w-0">
          <p className="font-mono text-xs font-semibold tracking-wide text-blue-700 uppercase dark:text-blue-400">
            READ-ONLY OFFICIAL BEA SNAPSHOTS · SIMPLE CORS GET
          </p>
          <h3 className="mt-1 font-display text-lg font-semibold text-slate-900 dark:text-slate-100">
            Official BEA GDP &amp; PCE Snapshot Reader (GDP · Headline PCE · Core PCE)
          </h3>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Manual on-demand retrieval from sanitized public BEA NIPA JSON snapshots. Reflects published economic releases (not real-time market feeds) and never writes to Firestore.
          </p>
        </div>

        <div className="shrink-0 rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2 text-xs dark:border-slate-800 dark:bg-slate-950/60">
          <p className="text-slate-500 dark:text-slate-400">Snapshot Status</p>
          <p className="mt-0.5 font-mono font-semibold text-slate-900 tabular-nums dark:text-slate-100">
            {anyLoading
              ? 'Fetching BEA...'
              : readyCount === 0 && errorCount === 0
                ? 'Idle (Manual Refresh Only)'
                : `${readyCount}/3 Ready${errorCount > 0 ? ` · ${errorCount} Error` : ''}`}
          </p>
        </div>
      </div>

      <div className="space-y-5 px-4 py-5 sm:px-6">
        <div className="rounded-lg border border-amber-200 bg-amber-50/70 px-4 py-3 text-xs leading-relaxed text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/20 dark:text-amber-200">
          <p>
            <span className="font-semibold">
              Published Economic Data (Not Real-Time):
            </span>{' '}
            Snapshots originate from official BEA NIPA flat files refreshed on release cadence via scheduled automation, not streaming market ticks.
          </p>
          <p className="mt-1">
            <span className="font-semibold">Rate &amp; Unit Distinction:</span>{' '}
            {BEA_ANNUALIZATION_NOTICE}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => void handleFetchAll(false)}
            disabled={anyLoading}
            aria-busy={anyLoading}
            className="inline-flex min-h-[44px] items-center justify-center gap-2 whitespace-nowrap rounded-lg bg-blue-700 px-4 py-2.5 text-sm font-medium text-white transition-colors duration-150 hover:bg-blue-800 focus-visible:outline-2 focus-visible:outline-blue-600 disabled:cursor-not-allowed disabled:opacity-60 dark:bg-blue-600 dark:hover:bg-blue-500"
          >
            {anyLoading ? (
              <RefreshCw className="h-4 w-4 shrink-0 animate-spin" />
            ) : (
              <Database className="h-4 w-4 shrink-0" />
            )}
            <span>
              {anyLoading ? 'Fetching BEA Snapshots...' : 'Fetch All 3 BEA Snapshots'}
            </span>
          </button>

          <button
            type="button"
            onClick={() => void handleFetchAll(true)}
            disabled={anyLoading}
            className="inline-flex min-h-[44px] items-center justify-center gap-2 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-3.5 py-2.5 text-sm font-medium text-slate-700 transition-colors duration-150 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-blue-600 disabled:cursor-not-allowed disabled:opacity-60 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            <RefreshCw className="h-4 w-4 shrink-0" />
            <span>Force Refresh All</span>
          </button>

          {anyCached && (
            <button
              type="button"
              onClick={handleClearAllCaches}
              disabled={anyLoading}
              className="inline-flex min-h-[44px] items-center justify-center gap-2 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-3.5 py-2.5 text-sm font-medium text-slate-700 transition-colors duration-150 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              <Trash2 className="h-4 w-4 shrink-0" />
              <span>Clear All BEA Cache</span>
            </button>
          )}
        </div>

        <div className="space-y-4">
          {BEA_CATALOG.map((target) => {
            const state = statesById[target.indicatorId];
            const cacheSummary = cacheById[target.indicatorId];
            const isLoading = state.status === 'loading';
            const shortTitle = INDICATOR_SHORT_TITLES[target.indicatorId];

            const driftedCoreLines =
              state.status === 'ready' &&
              target.indicatorId === 'usd-pce-core'
                ? state.data.series.filter((s) => !s.lineMatchesExpected)
                : [];

            return (
              <article
                key={target.indicatorId}
                aria-label={`${shortTitle} BEA Snapshot`}
                className="rounded-xl border border-slate-200 bg-slate-50/50 dark:border-slate-800 dark:bg-slate-950/40"
              >
                <div className="flex flex-col justify-between gap-3 border-b border-slate-200 px-4 py-3.5 sm:flex-row sm:items-center sm:px-5 dark:border-slate-800">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs font-semibold text-blue-700 dark:text-blue-400">
                        {target.registryCode}
                      </span>
                      <span aria-hidden="true" className="text-slate-400">
                        ·
                      </span>
                      <span className="font-mono text-xs text-slate-500 dark:text-slate-400">
                        {target.expectedSourceFile} · Primary {target.primarySeriesCode}
                      </span>
                    </div>
                    <h4 className="mt-0.5 font-display text-base font-semibold text-slate-900 dark:text-slate-100">
                      {shortTitle} — {target.indicatorName}
                    </h4>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        void fetchSingleIndicator(target.indicatorId, false)
                      }
                      disabled={isLoading}
                      aria-busy={isLoading}
                      className="inline-flex min-h-[38px] items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 transition-colors duration-150 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-blue-600 disabled:cursor-not-allowed disabled:opacity-60 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:hover:bg-slate-800"
                    >
                      <RefreshCw
                        className={`h-3.5 w-3.5 shrink-0 ${isLoading ? 'animate-spin' : ''}`}
                      />
                      <span>{isLoading ? 'Loading...' : `Fetch ${shortTitle}`}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        void fetchSingleIndicator(target.indicatorId, true)
                      }
                      disabled={isLoading}
                      className="inline-flex min-h-[38px] items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors duration-150 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-blue-600 disabled:cursor-not-allowed disabled:opacity-60 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
                    >
                      <span>Force Refresh</span>
                    </button>

                    {cacheSummary && (
                      <button
                        type="button"
                        onClick={() => handleClearSingleCache(target.indicatorId)}
                        disabled={isLoading}
                        className="inline-flex min-h-[38px] items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-600 transition-colors duration-150 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800"
                      >
                        <Trash2 className="h-3.5 w-3.5 shrink-0" />
                        <span>Clear Cache</span>
                      </button>
                    )}
                  </div>
                </div>

                <div className="p-4 sm:p-5">
                  {state.status === 'idle' && (
                    <div className="space-y-1.5 text-xs text-slate-600 dark:text-slate-300">
                      <p>
                        Idle — click <span className="font-medium">Fetch {shortTitle}</span> or{' '}
                        <span className="font-medium">Fetch All 3 BEA Snapshots</span> to load official BEA data. No figures are preloaded or simulated.
                      </p>
                      {cacheSummary && (
                        <p className="min-w-0 break-words font-mono text-slate-500 dark:text-slate-400">
                          Cached session entry available ({cacheSummary.totalObservations} observations cached at {cacheSummary.cachedAt}; source generated {cacheSummary.generatedAtUtc}).
                        </p>
                      )}
                    </div>
                  )}

                  {state.status === 'loading' && (
                    <div className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
                      <RefreshCw className="h-4 w-4 shrink-0 animate-spin text-blue-700 dark:text-blue-400" />
                      <span>
                        Fetching and validating {shortTitle} snapshot from official GitHub Pages endpoint...
                      </span>
                    </div>
                  )}

                  {state.status === 'error' && (
                    <div
                      role="alert"
                      className="rounded-lg border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800 dark:border-rose-900/60 dark:bg-rose-950/30 dark:text-rose-300"
                    >
                      <div className="flex items-start gap-2.5">
                        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                        <div className="min-w-0 flex-1">
                          <p className="font-semibold">
                            {shortTitle} Snapshot Request Failed ({state.failure.error.code}
                            {state.failure.error.httpStatus !== undefined
                              ? ` · HTTP ${state.failure.error.httpStatus}`
                              : ''}
                            )
                          </p>
                          <p className="mt-1 text-xs leading-relaxed">
                            {state.failure.error.message}
                          </p>
                          {state.failure.error.retryAfterSeconds !== undefined &&
                            state.failure.error.retryAfterSeconds !== null && (
                              <p className="mt-1 font-mono text-xs">
                                Retry-After header: {state.failure.error.retryAfterSeconds}s
                              </p>
                            )}
                          {state.failure.error.isBrowserCorsSuspected && (
                            <p className="mt-1 text-xs">
                              Browser CORS check blocked or lost connection before reading the response.
                            </p>
                          )}
                          <p className="mt-1 font-mono text-xs text-rose-700 dark:text-rose-400">
                            Failed at: {state.failure.error.occurredAt}
                          </p>
                        </div>
                      </div>
                    </div>
                  )}

                  {state.status === 'ready' && (
                    <div className="space-y-4">
                      {state.data.freshnessStatus === 'stale' && (
                        <div
                          role="status"
                          className="flex items-start gap-2.5 rounded-lg border border-amber-300 bg-amber-50 p-3.5 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200"
                        >
                          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                          <div>
                            <p className="font-semibold">
                              Stale Snapshot Warning ({state.data.snapshotAgeHours} hours old)
                            </p>
                            <p className="mt-0.5 leading-relaxed">
                              This snapshot was generated at {state.data.generatedAtUtc} and exceeds the freshness window. Data may lag recent scheduled BEA releases until the upstream pipeline publishes a newer snapshot.
                            </p>
                          </div>
                        </div>
                      )}

                      {driftedCoreLines.length > 0 && (
                        <div className="flex items-start gap-2.5 rounded-lg border border-blue-200 bg-blue-50/70 p-3.5 text-xs text-blue-900 dark:border-blue-900/60 dark:bg-blue-950/30 dark:text-blue-200">
                          <Info className="mt-0.5 h-4 w-4 shrink-0" />
                          <div>
                            <p className="font-semibold">
                              Core PCE NIPA Line Resolution Notice
                            </p>
                            <p className="mt-0.5 leading-relaxed">
                              {driftedCoreLines
                                .map(
                                  (s) =>
                                    `${s.seriesCode} (${s.sourceTable}) dynamically resolved on NIPA line ${s.resolvedLine} instead of expected line ${s.expectedLine}.`,
                                )
                                .join(' ')}
                            </p>
                          </div>
                        </div>
                      )}

                      <div className="grid grid-cols-1 gap-3 rounded-lg border border-slate-200 bg-white p-4 text-xs sm:grid-cols-2 lg:grid-cols-4 dark:border-slate-800 dark:bg-slate-900">
                        <div className="min-w-0">
                          <span className="block text-slate-500 dark:text-slate-400">
                            Official Attribution
                          </span>
                          <span className="mt-0.5 block break-words font-medium text-slate-900 dark:text-slate-100">
                            {state.data.sourceAgency}
                          </span>
                          <a
                            href={state.data.officialReleaseUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="mt-1 inline-flex max-w-full items-center gap-1 break-words text-blue-700 hover:underline dark:text-blue-400"
                          >
                            <span>Official BEA Release ({state.data.sourceFile})</span>
                            <ExternalLink className="h-3 w-3 shrink-0" />
                          </a>
                        </div>

                        <div className="min-w-0">
                          <span className="block text-slate-500 dark:text-slate-400">
                            Source Last Modified (BEA)
                          </span>
                          <span className="mt-0.5 block break-words font-mono text-slate-900 dark:text-slate-100">
                            {state.data.sourceLastModified}
                          </span>
                          <span className="mt-0.5 block break-words text-slate-500 dark:text-slate-400">
                            Code: {state.data.snapshotIndicatorCode} · Schema {state.data.schemaVersion}
                          </span>
                        </div>

                        <div className="min-w-0">
                          <span className="block text-slate-500 dark:text-slate-400">
                            Snapshot Generated &amp; Freshness
                          </span>
                          <span className="mt-0.5 block break-words font-mono text-slate-900 dark:text-slate-100">
                            {state.data.generatedAtUtc}
                          </span>
                          <span
                            className={`mt-0.5 inline-block break-words font-mono font-medium ${
                              state.data.freshnessStatus === 'fresh'
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : 'text-amber-700 dark:text-amber-400'
                            }`}
                          >
                            {state.data.freshnessStatus === 'fresh' ? 'Fresh' : 'Stale'} ·{' '}
                            {state.data.snapshotAgeHours}h old
                          </span>
                        </div>

                        <div className="min-w-0">
                          <span className="block text-slate-500 dark:text-slate-400">
                            Browser Retrieval
                          </span>
                          <span className="mt-0.5 block break-words font-mono text-slate-900 dark:text-slate-100">
                            {state.data.retrievedAt}
                          </span>
                          <span className="mt-0.5 block break-words text-slate-500 dark:text-slate-400">
                            HTTP {state.data.httpStatus} ·{' '}
                            {state.data.fromCache
                              ? 'Session Cache'
                              : 'Live CORS GET'}
                          </span>
                        </div>
                      </div>

                      {state.data.series.length === 0 ? (
                        <div className="rounded-lg border border-slate-200 bg-white px-4 py-5 text-center text-xs text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300">
                          Snapshot contained zero series observations for {shortTitle}.
                        </div>
                      ) : (
                        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                          {state.data.series.map((series) => (
                            <div
                              key={series.seriesCode}
                              className="min-w-0 rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900"
                            >
                              <div className="flex flex-wrap items-start justify-between gap-2">
                                <div className="min-w-0">
                                  <p className="font-mono text-xs font-semibold tracking-wide text-blue-700 uppercase dark:text-blue-400">
                                    {series.seriesRole === 'primary'
                                      ? `Primary · ${series.seriesCode}`
                                      : `Companion · ${series.seriesCode}`}
                                  </p>
                                  <p className="mt-0.5 break-words text-xs font-medium text-slate-700 dark:text-slate-300">
                                    {series.unit}
                                  </p>
                                </div>
                                <span
                                  className={`max-w-full shrink-0 break-words font-mono text-xs font-medium ${
                                    series.isAnnualizedRate
                                      ? 'text-blue-700 dark:text-blue-400'
                                      : 'text-slate-600 dark:text-slate-300'
                                  }`}
                                >
                                  {getAnnualizationBadgeLabel(series)}
                                </span>
                              </div>

                              <div className="mt-3 grid grid-cols-1 gap-3 border-t border-slate-200 pt-3 sm:grid-cols-2 dark:border-slate-800">
                                <div className="min-w-0">
                                  <span className="block text-xs text-slate-500 dark:text-slate-400">
                                    Latest ({series.latestObservation.period})
                                  </span>
                                  <span className="mt-0.5 block break-words font-mono text-xl font-bold text-slate-900 tabular-nums sm:text-2xl dark:text-slate-100">
                                    {formatSeriesObservationValue(
                                      series,
                                      series.latestObservation.value,
                                    )}
                                  </span>
                                  {series.defaultScale === -6 && (
                                    <span className="mt-0.5 block break-words font-mono text-xs text-slate-500 dark:text-slate-400">
                                      ≈ $
                                      {(
                                        series.latestObservation.value /
                                        1_000_000
                                      ).toFixed(2)}
                                      T chained (2017)
                                    </span>
                                  )}
                                </div>

                                <div className="min-w-0">
                                  <span className="block text-xs text-slate-500 dark:text-slate-400">
                                    {series.previousObservation
                                      ? `Previous (${series.previousObservation.period})`
                                      : 'Previous Observation'}
                                  </span>
                                  <span className="mt-0.5 block break-words font-mono text-xl font-semibold text-slate-700 tabular-nums sm:text-2xl dark:text-slate-300">
                                    {series.previousObservation
                                      ? formatSeriesObservationValue(
                                          series,
                                          series.previousObservation.value,
                                        )
                                      : 'Missing / N/A'}
                                  </span>
                                  {series.previousObservation &&
                                    series.defaultScale === -6 && (
                                      <span className="mt-0.5 block break-words font-mono text-xs text-slate-500 dark:text-slate-400">
                                        ≈ $
                                        {(
                                          series.previousObservation.value /
                                          1_000_000
                                        ).toFixed(2)}
                                        T chained (2017)
                                      </span>
                                    )}
                                </div>
                              </div>

                              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 pt-2.5 font-mono text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
                                <span>
                                  Table {series.sourceTable} · Line {series.resolvedLine}
                                  {!series.lineMatchesExpected
                                    ? ` (Expected ${series.expectedLine})`
                                    : ''}
                                </span>
                                <span>
                                  {series.observationCount} obs ({series.earliestObservation.period}–{series.latestObservation.period})
                                </span>
                              </div>
                            </div>
                          ))}
                        </div>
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
