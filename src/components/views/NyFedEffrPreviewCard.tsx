import { useRef, useState } from 'react';
import {
  AlertTriangle,
  Database,
  ExternalLink,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import {
  NY_FED_EFFR_SOURCE_URL,
  NY_FED_EFFR_TERMS_URL,
  NY_FED_EFFR_TIMING_NOTICE,
  buildNyFedEffrLastUrl,
  buildNyFedEffrSearchUrl,
  clearNyFedEffrCache,
  fetchNyFedEffrLast,
  fetchNyFedEffrSearch,
  getNyFedEffrCacheEntrySummary,
  type NormalizedNyFedEffrObservation,
  type NyFedEffrFetchFailure,
  type NyFedEffrFetchSuccess,
} from '../../services/nyFedRatesConnectorService';

type NyFedPresetId = 'latest-1' | 'latest-5' | 'historical-2008-transition';

interface NyFedPresetOption {
  id: NyFedPresetId;
  label: string;
  requestUrl: string;
}

const NY_FED_PRESET_OPTIONS: readonly NyFedPresetOption[] = [
  {
    id: 'latest-1',
    label: 'Latest Available EFFR Record (/last/1.json)',
    requestUrl: buildNyFedEffrLastUrl(1),
  },
  {
    id: 'latest-5',
    label: 'Latest 5 Business Days (/last/5.json)',
    requestUrl: buildNyFedEffrLastUrl(5),
  },
  {
    id: 'historical-2008-transition',
    label: 'Historical Pre-2008 & Zero-Bound Transition (2008-12-12 to 2008-12-22)',
    requestUrl: buildNyFedEffrSearchUrl({
      startDate: '2008-12-12',
      endDate: '2008-12-22',
    }),
  },
];

type PreviewState =
  | { status: 'idle' }
  | { status: 'loading'; presetId: NyFedPresetId }
  | { status: 'ready'; data: NyFedEffrFetchSuccess }
  | { status: 'error'; failure: NyFedEffrFetchFailure };

function formatRatePercent(value: number | null): string {
  if (value === null) {
    return 'Absent';
  }
  return `${value.toFixed(2)}%`;
}

function formatTargetRangeDisplay(obs: NormalizedNyFedEffrObservation): string {
  if (obs.targetRateTo === null) {
    return `${formatRatePercent(obs.targetRateFrom)} (Single Target)`;
  }
  return `${formatRatePercent(obs.targetRateFrom)} – ${formatRatePercent(obs.targetRateTo)}`;
}

function formatRevisionBadge(obs: NormalizedNyFedEffrObservation): string {
  return obs.isRevised
    ? `Revised (${obs.revisionIndicator})`
    : 'Unrevised (Official)';
}

/**
 * Temporary read-only NY Fed Markets Data API browser verification card.
 * Never auto-fetches on mount, never writes to Firestore, and strictly separates
 * realized EFFR (percentRate) from FOMC target bounds (targetRateFrom / targetRateTo).
 */
export function NyFedEffrPreviewCard() {
  const [selectedPresetId, setSelectedPresetId] =
    useState<NyFedPresetId>('latest-1');
  const [previewState, setPreviewState] = useState<PreviewState>({
    status: 'idle',
  });
  const [cacheSummary, setCacheSummary] = useState(() =>
    getNyFedEffrCacheEntrySummary(NY_FED_PRESET_OPTIONS[0].requestUrl),
  );
  const lockRef = useRef(false);

  const selectedPreset =
    NY_FED_PRESET_OPTIONS.find((item) => item.id === selectedPresetId) ??
    NY_FED_PRESET_OPTIONS[0];

  const syncCacheSummary = (requestUrl: string) => {
    setCacheSummary(getNyFedEffrCacheEntrySummary(requestUrl));
  };

  const handleSelectPreset = (nextId: NyFedPresetId) => {
    setSelectedPresetId(nextId);
    const preset =
      NY_FED_PRESET_OPTIONS.find((item) => item.id === nextId) ??
      NY_FED_PRESET_OPTIONS[0];
    syncCacheSummary(preset.requestUrl);
    setPreviewState({ status: 'idle' });
  };

  const handleFetch = async (forceRefresh: boolean) => {
    if (lockRef.current || previewState.status === 'loading') {
      return;
    }

    lockRef.current = true;
    setPreviewState({ status: 'loading', presetId: selectedPreset.id });

    try {
      const result =
        selectedPreset.id === 'latest-1'
          ? await fetchNyFedEffrLast({ count: 1 }, { forceRefresh })
          : selectedPreset.id === 'latest-5'
            ? await fetchNyFedEffrLast({ count: 5 }, { forceRefresh })
            : await fetchNyFedEffrSearch(
                { startDate: '2008-12-12', endDate: '2008-12-22' },
                { forceRefresh },
              );

      if (result.ok) {
        setPreviewState({ status: 'ready', data: result });
      } else {
        setPreviewState({ status: 'error', failure: result });
      }
    } finally {
      lockRef.current = false;
      syncCacheSummary(selectedPreset.requestUrl);
    }
  };

  const handleClearCache = () => {
    if (previewState.status === 'loading') {
      return;
    }
    clearNyFedEffrCache(selectedPreset.requestUrl);
    syncCacheSummary(selectedPreset.requestUrl);
    if (
      previewState.status === 'ready' &&
      previewState.data.requestUrl === selectedPreset.requestUrl
    ) {
      setPreviewState({ status: 'idle' });
    }
  };

  const isLoading = previewState.status === 'loading';
  const primaryObservation =
    previewState.status === 'ready' && previewState.data.observations.length > 0
      ? previewState.data.observations[0]
      : null;

  return (
    <section
      aria-label="Temporary Read-Only NY Fed EFFR Browser Verification"
      className="rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900"
    >
      <div className="flex flex-col justify-between gap-4 border-b border-slate-200 px-6 py-4 lg:flex-row lg:items-center dark:border-slate-800">
        <div>
          <p className="font-mono text-xs font-semibold tracking-wide text-blue-700 uppercase dark:text-blue-400">
            TEMPORARY READ-ONLY VERIFICATION · NY FED MARKETS DATA API
          </p>
          <h3 className="mt-1 font-display text-lg font-semibold text-slate-900 dark:text-slate-100">
            Official NY Fed EFFR &amp; Target Range Browser Reader
          </h3>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Manual simple-CORS GET check against the official Federal Reserve Bank of New York API. Read-only; zero API keys and zero Firestore writes.
          </p>
        </div>

        <div className="shrink-0 rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2 text-xs dark:border-slate-800 dark:bg-slate-950/60">
          <p className="text-slate-500 dark:text-slate-400">Request Status</p>
          <p className="mt-0.5 font-mono font-semibold text-slate-900 dark:text-slate-100">
            {previewState.status === 'idle'
              ? 'Idle (Manual Trigger)'
              : previewState.status === 'loading'
                ? 'Fetching NY Fed...'
                : previewState.status === 'ready'
                  ? `HTTP ${previewState.data.httpStatus} · ${previewState.data.fromCache ? 'Session Cache' : 'Live GET'}`
                  : `Failed (${previewState.failure.error.code})`}
          </p>
        </div>
      </div>

      <div className="space-y-5 px-6 py-5">
        <div className="rounded-lg border border-amber-200 bg-amber-50/70 px-4 py-3 text-xs leading-relaxed text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/20 dark:text-amber-200">
          <span className="font-semibold">
            Daily Post-Effective Verification Notice:
          </span>{' '}
          {NY_FED_EFFR_TIMING_NOTICE}
        </div>

        <div className="flex flex-col gap-3 lg:flex-row lg:items-end">
          <div className="min-w-0 flex-1">
            <label
              htmlFor="nyfed-effr-preset-select"
              className="block text-xs font-medium text-slate-700 dark:text-slate-300"
            >
              NY Fed Endpoint Scope
            </label>
            <select
              id="nyfed-effr-preset-select"
              value={selectedPreset.id}
              onChange={(e) =>
                handleSelectPreset(e.target.value as NyFedPresetId)
              }
              disabled={isLoading}
              className="mt-1.5 h-11 w-full rounded-lg border border-slate-200 bg-slate-50 px-3 text-sm text-slate-900 focus:border-blue-600 focus:bg-white focus:outline-none disabled:opacity-60 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:focus:border-blue-500 dark:focus:bg-slate-900"
            >
              {NY_FED_PRESET_OPTIONS.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={() => void handleFetch(false)}
              disabled={isLoading}
              aria-busy={isLoading}
              className="inline-flex min-h-[44px] items-center justify-center gap-2 whitespace-nowrap rounded-lg bg-blue-700 px-4 py-2.5 text-sm font-medium text-white transition-colors duration-150 hover:bg-blue-800 focus-visible:outline-2 focus-visible:outline-blue-600 disabled:cursor-not-allowed disabled:opacity-60 dark:bg-blue-600 dark:hover:bg-blue-500"
            >
              {isLoading ? (
                <RefreshCw className="h-4 w-4 shrink-0 animate-spin" />
              ) : (
                <Database className="h-4 w-4 shrink-0" />
              )}
              <span>{isLoading ? 'Fetching...' : 'Fetch EFFR'}</span>
            </button>

            <button
              type="button"
              onClick={() => void handleFetch(true)}
              disabled={isLoading}
              className="inline-flex min-h-[44px] items-center justify-center gap-2 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-3.5 py-2.5 text-sm font-medium text-slate-700 transition-colors duration-150 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-blue-600 disabled:cursor-not-allowed disabled:opacity-60 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              <RefreshCw className="h-4 w-4 shrink-0" />
              <span>Force Refresh</span>
            </button>

            {cacheSummary && (
              <button
                type="button"
                onClick={handleClearCache}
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
            Cached session snapshot available ({cacheSummary.observationCount}{' '}
            record{cacheSummary.observationCount === 1 ? '' : 's'} cached at{' '}
            {cacheSummary.cachedAt}). Click{' '}
            <span className="font-medium">Fetch EFFR</span> to read from cache
            or <span className="font-medium">Force Refresh</span> for a live
            request.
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
                  NY Fed EFFR Request Failed ({previewState.failure.error.code}
                  {previewState.failure.error.httpStatus !== undefined
                    ? ` · HTTP ${previewState.failure.error.httpStatus}`
                    : ''}
                  )
                </p>
                <p className="mt-1 text-xs leading-relaxed">
                  {previewState.failure.error.message}
                </p>
                <p className="mt-1 font-mono text-xs text-rose-700 dark:text-rose-400">
                  Failed at: {previewState.failure.error.occurredAt}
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
                <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
                  <a
                    href={NY_FED_EFFR_SOURCE_URL}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-blue-700 hover:underline dark:text-blue-400"
                  >
                    <span>EFFR Reference Page</span>
                    <ExternalLink className="h-3 w-3 shrink-0" />
                  </a>
                  <a
                    href={NY_FED_EFFR_TERMS_URL}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-blue-700 hover:underline dark:text-blue-400"
                  >
                    <span>Terms of Use</span>
                    <ExternalLink className="h-3 w-3 shrink-0" />
                  </a>
                </div>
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
                    ? 'Served from session cache'
                    : 'Live NY Fed CORS GET'}
                </span>
              </div>

              <div>
                <span className="block text-slate-500 dark:text-slate-400">
                  Latest Observation Date
                </span>
                <span className="mt-0.5 block font-mono font-medium text-slate-900 dark:text-slate-100">
                  {primaryObservation
                    ? primaryObservation.observationDate
                    : 'None returned'}
                </span>
                <span className="mt-0.5 block text-slate-500 dark:text-slate-400">
                  {previewState.data.observations.length} record
                  {previewState.data.observations.length === 1 ? '' : 's'} ·{' '}
                  {previewState.data.revisedCount} revised
                </span>
              </div>

              <div>
                <span className="block text-slate-500 dark:text-slate-400">
                  Verification Scope
                </span>
                <span className="mt-0.5 block font-medium text-slate-900 dark:text-slate-100">
                  Daily Post-Effective (~09:00 ET T+1)
                </span>
                <span className="mt-0.5 block text-slate-500 dark:text-slate-400">
                  Not immediate 14:00 ET FOMC capture
                </span>
              </div>
            </div>

            {primaryObservation ? (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div className="rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-950/40">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="font-mono text-xs font-semibold tracking-wide text-blue-700 uppercase dark:text-blue-400">
                        Effective Federal Funds Rate (EFFR)
                      </p>
                      <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                        Realized overnight volume-weighted median market rate (
                        <span className="font-mono">percentRate</span>)
                      </p>
                    </div>
                    <span
                      className={`shrink-0 font-mono text-xs font-medium ${
                        primaryObservation.isRevised
                          ? 'text-amber-700 dark:text-amber-400'
                          : 'text-emerald-700 dark:text-emerald-400'
                      }`}
                    >
                      {formatRevisionBadge(primaryObservation)}
                    </span>
                  </div>

                  <p className="mt-3 font-mono text-3xl font-bold text-slate-900 tabular-nums dark:text-slate-100">
                    {formatRatePercent(primaryObservation.percentRate)}
                  </p>

                  <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-slate-200 pt-2.5 text-xs text-slate-600 dark:border-slate-800 dark:text-slate-300">
                    <span>
                      Observation:{' '}
                      <span className="font-mono font-medium text-slate-900 dark:text-slate-100">
                        {primaryObservation.observationDate}
                      </span>
                    </span>
                    {primaryObservation.volumeInBillions !== null && (
                      <span>
                        Volume:{' '}
                        <span className="font-mono font-medium text-slate-900 dark:text-slate-100">
                          ${primaryObservation.volumeInBillions}B
                        </span>
                      </span>
                    )}
                    {primaryObservation.intradayStats !== null && (
                      <span>
                        Intraday:{' '}
                        <span className="font-mono font-medium text-slate-900 dark:text-slate-100">
                          {formatRatePercent(
                            primaryObservation.intradayStats.low,
                          )}{' '}
                          –{' '}
                          {formatRatePercent(
                            primaryObservation.intradayStats.high,
                          )}
                        </span>
                      </span>
                    )}
                  </div>
                </div>

                <div className="rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-950/40">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="font-mono text-xs font-semibold tracking-wide text-slate-700 uppercase dark:text-slate-300">
                        Federal Funds Target Range
                      </p>
                      <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                        FOMC policy target bounds (
                        <span className="font-mono">targetRateFrom</span> /{' '}
                        <span className="font-mono">targetRateTo</span>)
                      </p>
                    </div>
                    <span className="shrink-0 font-mono text-xs text-slate-500 dark:text-slate-400">
                      {primaryObservation.fomcTargetBounds.regime ===
                      'target_range'
                        ? 'Target Range'
                        : 'Pre-2008 Single Target'}
                    </span>
                  </div>

                  <p className="mt-3 font-mono text-3xl font-bold text-slate-900 tabular-nums dark:text-slate-100">
                    {formatTargetRangeDisplay(primaryObservation)}
                  </p>

                  <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-slate-200 pt-2.5 text-xs text-slate-600 dark:border-slate-800 dark:text-slate-300">
                    <span>
                      Lower (<span className="font-mono">targetRateFrom</span>):{' '}
                      <span className="font-mono font-medium text-slate-900 dark:text-slate-100">
                        {formatRatePercent(primaryObservation.targetRateFrom)}
                      </span>
                    </span>
                    <span>
                      Upper (<span className="font-mono">targetRateTo</span>):{' '}
                      <span className="font-mono font-medium text-slate-900 dark:text-slate-100">
                        {primaryObservation.targetRateTo === null
                          ? 'Absent (Pre-2008-12-16 Single Target)'
                          : formatRatePercent(primaryObservation.targetRateTo)}
                      </span>
                    </span>
                  </div>
                </div>
              </div>
            ) : (
              <div className="rounded-lg border border-slate-200 px-4 py-6 text-center text-xs text-slate-600 dark:border-slate-800 dark:text-slate-300">
                NY Fed returned zero EFFR observations for this request.
              </div>
            )}

            {previewState.data.observations.length > 0 && (
              <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-800">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-slate-500 dark:border-slate-800 dark:bg-slate-950/60 dark:text-slate-400">
                      <th className="px-3.5 py-2.5 font-medium">
                        Observation Date
                      </th>
                      <th className="px-3.5 py-2.5 text-right font-medium">
                        EFFR (percentRate)
                      </th>
                      <th className="px-3.5 py-2.5 text-right font-medium">
                        Target Lower (targetRateFrom)
                      </th>
                      <th className="px-3.5 py-2.5 text-right font-medium">
                        Target Upper (targetRateTo)
                      </th>
                      <th className="px-3.5 py-2.5 font-medium">
                        Revision Status
                      </th>
                      <th className="px-3.5 py-2.5 font-medium">
                        Schema / Detail
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                    {previewState.data.observations.map((obs) => (
                      <tr
                        key={obs.observationDate}
                        className="bg-white dark:bg-slate-900"
                      >
                        <td className="px-3.5 py-2 font-mono text-slate-900 tabular-nums dark:text-slate-100">
                          {obs.observationDate}
                        </td>
                        <td className="px-3.5 py-2 text-right font-mono font-semibold text-blue-700 tabular-nums dark:text-blue-400">
                          {formatRatePercent(obs.percentRate)}
                        </td>
                        <td className="px-3.5 py-2 text-right font-mono text-slate-900 tabular-nums dark:text-slate-100">
                          {formatRatePercent(obs.targetRateFrom)}
                        </td>
                        <td className="px-3.5 py-2 text-right font-mono tabular-nums">
                          {obs.targetRateTo === null ? (
                            <span className="text-slate-500 dark:text-slate-400">
                              Absent (Single Target)
                            </span>
                          ) : (
                            <span className="text-slate-900 dark:text-slate-100">
                              {formatRatePercent(obs.targetRateTo)}
                            </span>
                          )}
                        </td>
                        <td className="px-3.5 py-2 font-mono">
                          <span
                            className={
                              obs.isRevised
                                ? 'font-medium text-amber-700 dark:text-amber-400'
                                : 'text-slate-600 dark:text-slate-300'
                            }
                          >
                            {formatRevisionBadge(obs)}
                          </span>
                        </td>
                        <td className="px-3.5 py-2 text-slate-600 dark:text-slate-300">
                          {obs.methodologyEra === 'post-2016-volume-percentiles'
                            ? obs.volumeInBillions !== null
                              ? `Post-2016 · Vol $${obs.volumeInBillions}B`
                              : 'Post-2016'
                            : obs.intradayStats
                              ? `Pre-2016 · Low ${formatRatePercent(obs.intradayStats.low)} / High ${formatRatePercent(obs.intradayStats.high)}`
                              : 'Pre-2016'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
