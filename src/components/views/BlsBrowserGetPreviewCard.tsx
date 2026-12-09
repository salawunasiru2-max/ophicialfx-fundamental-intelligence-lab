import { useRef, useState } from 'react';
import {
  AlertTriangle,
  Database,
  ExternalLink,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import {
  BLS_GET_THREE_YEAR_LIMIT_NOTE,
  clearBlsGetCache,
  fetchVerifiedBlsSeriesViaBrowserGet,
  getBlsConnectorStatus,
  getBlsGetCacheEntrySummary,
  getVerifiedBlsSeriesCatalog,
  type BlsBrowserGetFailure,
  type BlsBrowserGetSuccess,
} from '../../services/blsDataConnectorService';

const VERIFIED_BLS_SERIES = getVerifiedBlsSeriesCatalog();

type PreviewState =
  | { status: 'idle' }
  | { status: 'loading'; seriesId: string }
  | { status: 'ready'; data: BlsBrowserGetSuccess }
  | { status: 'error'; failure: BlsBrowserGetFailure };

/**
 * Read-only manual BLS API v1 simple GET inspector (browser CORS compatible).
 * Never auto-fetches on mount, never batches all 11 series, and never writes to Firestore.
 */
export function BlsBrowserGetPreviewCard() {
  const [selectedSeriesId, setSelectedSeriesId] = useState<string>(
    VERIFIED_BLS_SERIES[0]?.blsSeriesId ?? '',
  );
  const [previewState, setPreviewState] = useState<PreviewState>({
    status: 'idle',
  });
  const [quotaSnapshot, setQuotaSnapshot] = useState(() =>
    getBlsConnectorStatus(),
  );
  const [cacheSummary, setCacheSummary] = useState(() =>
    selectedSeriesId ? getBlsGetCacheEntrySummary(selectedSeriesId) : null,
  );
  const lockRef = useRef(false);

  const selectedTarget =
    VERIFIED_BLS_SERIES.find((item) => item.blsSeriesId === selectedSeriesId) ??
    VERIFIED_BLS_SERIES[0];

  const syncMetadata = (seriesId: string) => {
    setQuotaSnapshot(getBlsConnectorStatus());
    setCacheSummary(seriesId ? getBlsGetCacheEntrySummary(seriesId) : null);
  };

  const handleSelectSeries = (nextSeriesId: string) => {
    setSelectedSeriesId(nextSeriesId);
    setCacheSummary(getBlsGetCacheEntrySummary(nextSeriesId));
    setPreviewState({ status: 'idle' });
  };

  const handleFetchSelected = async (forceRefresh: boolean) => {
    if (!selectedTarget || lockRef.current || previewState.status === 'loading') {
      return;
    }

    lockRef.current = true;
    setPreviewState({ status: 'loading', seriesId: selectedTarget.blsSeriesId });

    try {
      const result = await fetchVerifiedBlsSeriesViaBrowserGet(
        { seriesId: selectedTarget.blsSeriesId },
        { forceRefresh },
      );

      if (result.ok) {
        setPreviewState({ status: 'ready', data: result });
      } else {
        setPreviewState({ status: 'error', failure: result });
      }
    } finally {
      lockRef.current = false;
      syncMetadata(selectedTarget.blsSeriesId);
    }
  };

  const handleClearSeriesCache = () => {
    if (!selectedTarget || previewState.status === 'loading') {
      return;
    }
    clearBlsGetCache(selectedTarget.blsSeriesId);
    syncMetadata(selectedTarget.blsSeriesId);
    if (
      previewState.status === 'ready' &&
      previewState.data.officialSeriesId === selectedTarget.blsSeriesId
    ) {
      setPreviewState({ status: 'idle' });
    }
  };

  const isLoading = previewState.status === 'loading';
  const latestObservations =
    previewState.status === 'ready'
      ? previewState.data.observations.slice(0, 12)
      : [];

  return (
    <section
      aria-label="Official BLS Browser GET Reader"
      className="rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900"
    >
      <div className="flex flex-col justify-between gap-4 border-b border-slate-200 px-6 py-4 lg:flex-row lg:items-center dark:border-slate-800">
        <div>
          <p className="font-mono text-xs font-semibold tracking-wide text-blue-700 uppercase dark:text-blue-400">
            READ-ONLY BLS API v1 · BROWSER SIMPLE GET
          </p>
          <h3 className="mt-1 font-display text-lg font-semibold text-slate-900 dark:text-slate-100">
            Official BLS Series Reader (1 Series / Request · Latest 3 Years Only)
          </h3>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Manual on-demand fetch using verified BLS series IDs only. Data reflects scheduled historical BLS releases (not real-time) and is not written to Firestore.
          </p>
        </div>

        <div className="shrink-0 rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2 text-xs dark:border-slate-800 dark:bg-slate-950/60">
          <p className="text-slate-500 dark:text-slate-400">
            Session Daily Query Budget
          </p>
          <p className="mt-0.5 font-mono font-semibold text-slate-900 tabular-nums dark:text-slate-100">
            {quotaSnapshot.queriesRemainingToday} / {quotaSnapshot.dailyQueryLimit} remaining
          </p>
        </div>
      </div>

      <div className="space-y-5 px-6 py-5">
        <div className="rounded-lg border border-amber-200 bg-amber-50/70 px-4 py-3 text-xs leading-relaxed text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/20 dark:text-amber-200">
          <span className="font-semibold">Scope &amp; Window Notice:</span>{' '}
          {BLS_GET_THREE_YEAR_LIMIT_NOTE}
        </div>

        <div className="flex flex-col gap-3 lg:flex-row lg:items-end">
          <div className="min-w-0 flex-1">
            <label
              htmlFor="bls-verified-series-select"
              className="block text-xs font-medium text-slate-700 dark:text-slate-300"
            >
              Verified BLS Series ({VERIFIED_BLS_SERIES.length} available)
            </label>
            <select
              id="bls-verified-series-select"
              value={selectedSeriesId}
              onChange={(e) => handleSelectSeries(e.target.value)}
              disabled={isLoading}
              className="mt-1.5 h-11 w-full rounded-lg border border-slate-200 bg-slate-50 px-3 text-sm text-slate-900 focus:border-blue-600 focus:bg-white focus:outline-none disabled:opacity-60 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:focus:border-blue-500 dark:focus:bg-slate-900"
            >
              {VERIFIED_BLS_SERIES.map((item) => (
                <option key={item.blsSeriesId} value={item.blsSeriesId}>
                  {item.code} — {item.indicatorName} ({item.blsSeriesId})
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={() => void handleFetchSelected(false)}
              disabled={isLoading || !selectedTarget}
              aria-busy={isLoading}
              className="inline-flex min-h-[44px] items-center justify-center gap-2 whitespace-nowrap rounded-lg bg-blue-700 px-4 py-2.5 text-sm font-medium text-white transition-colors duration-150 hover:bg-blue-800 focus-visible:outline-2 focus-visible:outline-blue-600 disabled:cursor-not-allowed disabled:opacity-60 dark:bg-blue-600 dark:hover:bg-blue-500"
            >
              {isLoading ? (
                <RefreshCw className="h-4 w-4 shrink-0 animate-spin" />
              ) : (
                <Database className="h-4 w-4 shrink-0" />
              )}
              <span>{isLoading ? 'Fetching...' : 'Fetch Selected Series'}</span>
            </button>

            <button
              type="button"
              onClick={() => void handleFetchSelected(true)}
              disabled={
                isLoading ||
                !selectedTarget ||
                quotaSnapshot.queriesRemainingToday <= 0
              }
              className="inline-flex min-h-[44px] items-center justify-center gap-2 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-3.5 py-2.5 text-sm font-medium text-slate-700 transition-colors duration-150 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-blue-600 disabled:cursor-not-allowed disabled:opacity-60 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              <RefreshCw className="h-4 w-4 shrink-0" />
              <span>Force Refresh</span>
            </button>

            {cacheSummary && (
              <button
                type="button"
                onClick={handleClearSeriesCache}
                disabled={isLoading}
                className="inline-flex min-h-[44px] items-center justify-center gap-2 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-3.5 py-2.5 text-sm font-medium text-slate-700 transition-colors duration-150 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                <Trash2 className="h-4 w-4 shrink-0" />
                <span>Clear Cache</span>
              </button>
            )}
          </div>
        </div>

        {cacheSummary && previewState.status === 'idle' && (
          <p className="text-xs text-slate-600 dark:text-slate-300">
            Cached session snapshot available for{' '}
            <span className="font-mono font-medium">{cacheSummary.officialSeriesId}</span>{' '}
            ({cacheSummary.observationCount} observations cached at {cacheSummary.cachedAt}). Click{' '}
            <span className="font-medium">Fetch Selected Series</span> to read from cache without using daily quota.
          </p>
        )}

        {previewState.status === 'error' && (
          <div
            role="alert"
            className="rounded-lg border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800 dark:border-rose-900/60 dark:bg-rose-950/30 dark:text-rose-300"
          >
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <div className="min-w-0 flex-1">
                <p className="font-semibold">
                  BLS GET Request Failed ({previewState.failure.error.code})
                </p>
                <p className="mt-1 text-xs leading-relaxed">
                  {previewState.failure.error.message}
                </p>
              </div>
            </div>
          </div>
        )}

        {previewState.status === 'ready' && (
          <div className="space-y-4">
            <div className="grid grid-cols-1 gap-3 rounded-lg border border-slate-200 bg-slate-50 p-4 text-xs sm:grid-cols-2 lg:grid-cols-4 dark:border-slate-800 dark:bg-slate-950/50">
              <div>
                <span className="block text-slate-500 dark:text-slate-400">
                  Official Source
                </span>
                <span className="mt-0.5 block font-medium text-slate-900 dark:text-slate-100">
                  {previewState.data.sourceAgency}
                </span>
                <a
                  href={previewState.data.sourceUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="mt-1 inline-flex items-center gap-1 text-blue-700 hover:underline dark:text-blue-400"
                >
                  <span>Official Release Page</span>
                  <ExternalLink className="h-3 w-3 shrink-0" />
                </a>
              </div>

              <div>
                <span className="block text-slate-500 dark:text-slate-400">
                  Retrieval Timestamp
                </span>
                <span className="mt-0.5 block font-mono text-slate-900 dark:text-slate-100">
                  {previewState.data.retrievedAt}
                </span>
                <span className="mt-0.5 block text-slate-500 dark:text-slate-400">
                  {previewState.data.fromCache
                    ? 'Served from session cache (0 quota used)'
                    : 'Live BLS API v1 GET'}
                </span>
              </div>

              <div>
                <span className="block text-slate-500 dark:text-slate-400">
                  Years Covered (3-Yr Max)
                </span>
                <span className="mt-0.5 block font-mono font-medium text-slate-900 dark:text-slate-100">
                  {previewState.data.yearsCovered.length > 0
                    ? previewState.data.yearsCovered.join(', ')
                    : 'None'}
                </span>
                <span className="mt-0.5 block text-slate-500 dark:text-slate-400">
                  Not real-time · Historical / scheduled
                </span>
              </div>

              <div>
                <span className="block text-slate-500 dark:text-slate-400">
                  Validation Summary
                </span>
                <span className="mt-0.5 block font-mono font-medium text-slate-900 tabular-nums dark:text-slate-100">
                  {previewState.data.validCount} valid ·{' '}
                  {previewState.data.missingValueCount} missing
                </span>
                <span className="mt-0.5 block text-slate-500 dark:text-slate-400">
                  Series: {previewState.data.officialSeriesId}
                </span>
              </div>
            </div>

            {previewState.data.isEmpty ? (
              <div className="rounded-lg border border-slate-200 px-4 py-6 text-center text-xs text-slate-600 dark:border-slate-800 dark:text-slate-300">
                BLS returned zero observations for {previewState.data.officialSeriesId}.
              </div>
            ) : (
              <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-800">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-slate-500 dark:border-slate-800 dark:bg-slate-950/60 dark:text-slate-400">
                      <th className="px-3.5 py-2.5 font-medium">Year</th>
                      <th className="px-3.5 py-2.5 font-medium">Period</th>
                      <th className="px-3.5 py-2.5 text-right font-medium">
                        Raw Value
                      </th>
                      <th className="px-3.5 py-2.5 font-medium">Raw Unit</th>
                      <th className="px-3.5 py-2.5 font-medium">Status</th>
                      <th className="px-3.5 py-2.5 font-medium">Footnotes</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                    {latestObservations.map((obs) => (
                      <tr
                        key={`${obs.officialSeriesId}-${obs.observationYear}-${obs.observationPeriod}`}
                        className="bg-white dark:bg-slate-900"
                      >
                        <td className="px-3.5 py-2 font-mono text-slate-900 tabular-nums dark:text-slate-100">
                          {obs.observationYear}
                        </td>
                        <td className="px-3.5 py-2 font-mono text-slate-700 dark:text-slate-300">
                          {obs.observationPeriod}
                        </td>
                        <td className="px-3.5 py-2 text-right font-mono font-medium tabular-nums">
                          {obs.rawValue === null ? (
                            <span className="text-rose-700 dark:text-rose-400">
                              Missing (null)
                            </span>
                          ) : (
                            <span className="text-slate-900 dark:text-slate-100">
                              {obs.rawValue}
                            </span>
                          )}
                        </td>
                        <td className="px-3.5 py-2 text-slate-600 dark:text-slate-300">
                          {obs.unit}
                        </td>
                        <td className="px-3.5 py-2 font-mono text-slate-700 dark:text-slate-300">
                          {obs.validationStatus}
                        </td>
                        <td className="px-3.5 py-2 text-slate-600 dark:text-slate-300">
                          {obs.footnotes.length === 0
                            ? '—'
                            : obs.footnotes
                                .map((fn) =>
                                  [fn.code, fn.text].filter(Boolean).join(': '),
                                )
                                .join(' | ')}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {previewState.data.observations.length > latestObservations.length && (
                  <p className="border-t border-slate-200 bg-slate-50 px-3.5 py-2 text-xs text-slate-500 dark:border-slate-800 dark:bg-slate-950/60 dark:text-slate-400">
                    Showing latest {latestObservations.length} of{' '}
                    {previewState.data.observations.length} validated observations.
                  </p>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
