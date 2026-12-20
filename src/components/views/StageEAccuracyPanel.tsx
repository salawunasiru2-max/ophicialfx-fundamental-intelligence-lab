import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  Info,
  RefreshCw,
} from 'lucide-react';
import { USD_INDICATOR_REGISTRY } from '../../data/usdIndicatorRegistry';
import { normalizeNumericZero } from '../../services/adminReleasePayloadBuilder';
import type {
  AccuracySummaryRecomputeResult,
  RecomputeAccuracySummariesInput,
} from '../../services/forecastEvaluationService';
import {
  aggregateAccuracySummariesWithDiagnostics,
  compareCachedSummariesToLive,
  type AggregatedAccuracyBucket,
  type RevisionAggregationPolicy,
} from '../../services/forecastScoringEngine';
import type {
  AccuracySummaryDoc,
  EvaluationRecordDoc,
  UsdIndicatorDefinition,
  UsdReactionHorizon,
} from '../../types/macro';
import type { EvaluationListState } from './StageEEvaluationPanel';

export type AccuracySummaryListState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready'; data: AccuracySummaryDoc[]; fetchedAtIso: string }
  | { status: 'empty'; data: []; fetchedAtIso: string }
  | { status: 'error'; message: string };

const INDICATOR_BY_ID = new Map<string, UsdIndicatorDefinition>(
  USD_INDICATOR_REGISTRY.map((entry) => [entry.id, entry]),
);

export function parseSummaryHorizonScope(
  summary: Pick<AccuracySummaryDoc, 'id' | 'metricScope'>,
): UsdReactionHorizon | 'release' | 'unknown' {
  if (summary.metricScope === 'economic_forecast') {
    return 'release';
  }
  const match = /__usd_reaction__(15m|30m|1h|4h)$/.exec(summary.id);
  if (match) {
    return match[1] as UsdReactionHorizon;
  }
  return 'unknown';
}

function formatAccuracyRate(rate: number | null): string {
  if (rate === null || !Number.isFinite(rate)) {
    return 'N/A';
  }
  const pct = normalizeNumericZero(Number((rate * 100).toFixed(2)));
  return `${pct}%`;
}

function formatIndicatorScopeLabel(indicatorScope: string): string {
  if (indicatorScope === 'ALL_USD') {
    return 'ALL_USD (Rollup)';
  }
  const def = INDICATOR_BY_ID.get(indicatorScope);
  return def ? `${def.code} (${def.name})` : indicatorScope;
}

function formatRevisionPolicyLabel(policy: RevisionAggregationPolicy): string {
  return policy === 'latest_revision'
    ? 'Latest Revision per Forecast & Horizon'
    : 'Initial Release Only (rev0)';
}

function formatTimestampUtc(ts: unknown): string {
  if (ts === null || ts === undefined) {
    return 'Unknown';
  }
  let ms: number | null = null;
  if (
    typeof ts === 'object' &&
    'toMillis' in ts &&
    typeof (ts as { toMillis?: unknown }).toMillis === 'function'
  ) {
    const candidate = (ts as { toMillis: () => number }).toMillis();
    ms = Number.isFinite(candidate) ? candidate : null;
  } else if (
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
    const candidate = secs * 1000 + Math.floor(nanos / 1_000_000);
    ms = Number.isFinite(candidate) ? candidate : null;
  }
  if (ms === null) {
    return 'Unknown';
  }
  return new Date(ms).toISOString();
}

function getLatestComputedUtcIso(
  summaries: readonly AccuracySummaryDoc[],
): string | null {
  let latestMs: number | null = null;
  for (const summary of summaries) {
    const iso = formatTimestampUtc(summary.lastComputedUtc);
    if (iso === 'Unknown') continue;
    const ms = Date.parse(iso);
    if (Number.isFinite(ms) && (latestMs === null || ms > latestMs)) {
      latestMs = ms;
    }
  }
  return latestMs === null ? null : new Date(latestMs).toISOString();
}

interface SummaryTableProps {
  title: string;
  subtitle: string;
  tierNotice: string;
  state: AccuracySummaryListState;
}

function SummaryBucketTable({
  title,
  subtitle,
  tierNotice,
  state,
}: SummaryTableProps) {
  const summaries = state.status === 'ready' ? state.data : [];
  const economicSummaries = summaries.filter(
    (s) => s.metricScope === 'economic_forecast',
  );
  const usdSummaries = summaries.filter(
    (s) => s.metricScope === 'usd_reaction',
  );

  return (
    <section
      aria-label={title}
      className="rounded-xl border border-neutral-200 bg-white dark:border-neutral-800 dark:bg-neutral-950"
    >
      <div className="border-b border-neutral-200 px-5 py-4 dark:border-neutral-800">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="font-display text-base font-bold text-neutral-950 dark:text-white">
            {title}
          </h4>
          <span className="font-mono text-[11px] font-semibold text-neutral-600 dark:text-neutral-400">
            {tierNotice}
          </span>
        </div>
        <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
          {subtitle}
        </p>
      </div>

      {state.status === 'loading' && (
        <p
          role="status"
          className="px-5 py-5 text-xs text-neutral-600 dark:text-neutral-300"
        >
          Loading accuracy summaries from Firestore...
        </p>
      )}

      {state.status === 'error' && (
        <p
          role="alert"
          className="m-5 rounded-lg border border-rose-300 bg-rose-50 p-3 text-xs text-rose-900 dark:border-rose-800 dark:bg-rose-950/30 dark:text-rose-200"
        >
          {state.message}
        </p>
      )}

      {state.status === 'empty' && (
        <p className="px-5 py-5 text-xs text-neutral-500 dark:text-neutral-400">
          No accuracy summary documents computed yet in this tier.
        </p>
      )}

      {state.status === 'ready' && (
        <div className="space-y-6 p-5">
          {[
            {
              heading: 'Economic Forecast Accuracy (Release Horizon)',
              rows: economicSummaries,
            },
            {
              heading: 'USD Market Reaction Accuracy (15m / 30m / 1h / 4h)',
              rows: usdSummaries,
            },
          ].map((group) => (
            <div key={group.heading} className="space-y-2">
              <h5 className="text-xs font-bold tracking-wide text-neutral-800 uppercase dark:text-neutral-200">
                {group.heading}
              </h5>
              {group.rows.length === 0 ? (
                <p className="text-xs text-neutral-500 dark:text-neutral-400">
                  No summary buckets in this metric scope.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="min-w-full border-collapse text-left text-xs">
                    <thead>
                      <tr className="border-b border-neutral-200 text-[11px] text-neutral-500 dark:border-neutral-800 dark:text-neutral-400">
                        <th className="py-2 pr-3 font-semibold">Scope</th>
                        <th className="py-2 pr-3 font-semibold">Horizon</th>
                        <th className="py-2 pr-3 font-semibold">Owner</th>
                        <th className="py-2 pr-3 text-right font-semibold">
                          Evaluated
                        </th>
                        <th className="py-2 pr-3 text-right font-semibold">
                          Correct
                        </th>
                        <th className="py-2 pr-3 text-right font-semibold">
                          Incorrect
                        </th>
                        <th className="py-2 pr-3 text-right font-semibold">
                          Inconclusive
                        </th>
                        <th className="py-2 text-right font-semibold">
                          Accuracy
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-neutral-100 dark:divide-neutral-800/70">
                      {group.rows.map((summary) => {
                        const horizon = parseSummaryHorizonScope(summary);
                        return (
                          <tr key={summary.id}>
                            <td className="py-2.5 pr-3 font-medium text-neutral-950 dark:text-white">
                              {formatIndicatorScopeLabel(
                                summary.indicatorScope,
                              )}
                            </td>
                            <td className="py-2.5 pr-3 font-mono text-neutral-700 dark:text-neutral-300">
                              {horizon}
                            </td>
                            <td className="py-2.5 pr-3 font-mono text-[11px] text-neutral-600 dark:text-neutral-400">
                              {summary.ownerUid ?? 'Shared (All Verified)'}
                            </td>
                            <td className="py-2.5 pr-3 text-right font-mono tabular-nums text-neutral-900 dark:text-neutral-100">
                              {normalizeNumericZero(summary.totalEvaluated)}
                            </td>
                            <td className="py-2.5 pr-3 text-right font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                              {normalizeNumericZero(summary.correctCount)}
                            </td>
                            <td className="py-2.5 pr-3 text-right font-mono tabular-nums text-rose-700 dark:text-rose-400">
                              {normalizeNumericZero(summary.incorrectCount)}
                            </td>
                            <td className="py-2.5 pr-3 text-right font-mono tabular-nums text-neutral-600 dark:text-neutral-400">
                              {normalizeNumericZero(summary.inconclusiveCount)}
                            </td>
                            <td className="py-2.5 text-right font-mono font-bold tabular-nums text-neutral-950 dark:text-white">
                              {formatAccuracyRate(summary.accuracyRate)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

interface LivePersonalDerivedData {
  status: 'idle' | 'loading' | 'error' | 'empty' | 'ready';
  errorMessage?: string;
  buckets: AggregatedAccuracyBucket[];
  rawDocCount: number;
  validRecordCount: number;
  economicAggregatedCount: number;
  usdAggregatedCount: number;
  excludedPolicyCount: number;
  supersededEconomicCount: number;
  supersededUsdCount: number;
  skippedMalformedCount: number;
  skippedMalformedIds: string[];
  fetchedAtIso: string | null;
}

export function computeLivePersonalDerivedData(
  evaluationsState: EvaluationListState | undefined,
  currentUid: string,
  revisionPolicy: RevisionAggregationPolicy,
): LivePersonalDerivedData {
  if (!evaluationsState || evaluationsState.status === 'idle') {
    return {
      status: 'idle',
      buckets: [],
      rawDocCount: 0,
      validRecordCount: 0,
      economicAggregatedCount: 0,
      usdAggregatedCount: 0,
      excludedPolicyCount: 0,
      supersededEconomicCount: 0,
      supersededUsdCount: 0,
      skippedMalformedCount: 0,
      skippedMalformedIds: [],
      fetchedAtIso: null,
    };
  }
  if (evaluationsState.status === 'loading') {
    return {
      status: 'loading',
      buckets: [],
      rawDocCount: 0,
      validRecordCount: 0,
      economicAggregatedCount: 0,
      usdAggregatedCount: 0,
      excludedPolicyCount: 0,
      supersededEconomicCount: 0,
      supersededUsdCount: 0,
      skippedMalformedCount: 0,
      skippedMalformedIds: [],
      fetchedAtIso: null,
    };
  }
  if (evaluationsState.status === 'error') {
    return {
      status: 'error',
      errorMessage: evaluationsState.message,
      buckets: [],
      rawDocCount: 0,
      validRecordCount: 0,
      economicAggregatedCount: 0,
      usdAggregatedCount: 0,
      excludedPolicyCount: 0,
      supersededEconomicCount: 0,
      supersededUsdCount: 0,
      skippedMalformedCount: 0,
      skippedMalformedIds: [],
      fetchedAtIso: null,
    };
  }

  const upstreamMalformedCount = evaluationsState.excludedMalformedCount ?? 0;
  const upstreamMalformedIds = evaluationsState.excludedMalformedIds ?? [];
  const rawDocs: readonly EvaluationRecordDoc[] =
    evaluationsState.status === 'ready' ? evaluationsState.data : [];

  const isolatedValidRecords: EvaluationRecordDoc[] = [];
  const localSkippedIds: string[] = [];

  for (const record of rawDocs) {
    if (
      typeof record.id !== 'string' ||
      record.id.length === 0 ||
      record.ownerUid !== currentUid ||
      record.verificationTier !== 'personal_unverified'
    ) {
      localSkippedIds.push(
        typeof record.id === 'string' && record.id.length > 0
          ? record.id
          : '(missing-id)',
      );
      continue;
    }
    isolatedValidRecords.push(record);
  }

  const agg = aggregateAccuracySummariesWithDiagnostics(
    isolatedValidRecords.map((docData) => ({
      id: docData.id,
      ownerUid: docData.ownerUid,
      forecastId: docData.forecastId,
      releaseId: docData.releaseId,
      indicatorId: docData.indicatorId,
      evaluationHorizon: docData.evaluationHorizon,
      economicOutcome: docData.economicOutcome,
      usdReactionOutcome: docData.usdReactionOutcome,
      verificationTier: docData.verificationTier,
    })),
    {
      revisionPolicy,
      includeAllUsdRollup: true,
      groupByOwner: false,
    },
  );

  const personalBuckets = agg.buckets.filter(
    (b) => b.verificationTier === 'personal_unverified' && b.ownerUid === currentUid,
  );
  const skippedMalformedIds = [
    ...upstreamMalformedIds,
    ...localSkippedIds,
    ...agg.diagnostics.economic.skippedMalformedIds,
  ];
  const skippedMalformedCount =
    upstreamMalformedCount +
    localSkippedIds.length +
    agg.diagnostics.economic.skippedMalformedCount;

  return {
    status: personalBuckets.length === 0 ? 'empty' : 'ready',
    buckets: personalBuckets,
    rawDocCount: rawDocs.length + upstreamMalformedCount,
    validRecordCount: Math.max(
      0,
      isolatedValidRecords.length -
        agg.diagnostics.economic.skippedMalformedCount,
    ),
    economicAggregatedCount: agg.diagnostics.economic.selectedCount,
    usdAggregatedCount: agg.diagnostics.usdReaction.selectedCount,
    excludedPolicyCount: agg.diagnostics.economic.skippedByRevisionPolicyCount,
    supersededEconomicCount:
      agg.diagnostics.economic.supersededByNewerRevisionCount,
    supersededUsdCount:
      agg.diagnostics.usdReaction.supersededByNewerRevisionCount,
    skippedMalformedCount,
    skippedMalformedIds,
    fetchedAtIso: evaluationsState.fetchedAtIso,
  };
}

export interface StageEAccuracyPanelProps {
  mode: 'admin' | 'researcher';
  currentUid: string;
  primarySummariesState: AccuracySummaryListState;
  personalEvaluationsState?: EvaluationListState;
  secondaryVerifiedSummariesState?: AccuracySummaryListState;
  isSubmitting: boolean;
  onRefreshSummaries: () => void;
  onRecomputeSummaries: (
    input: RecomputeAccuracySummariesInput,
  ) => Promise<AccuracySummaryRecomputeResult>;
}

export function StageEAccuracyPanel({
  mode,
  currentUid,
  primarySummariesState,
  personalEvaluationsState,
  secondaryVerifiedSummariesState,
  isSubmitting,
  onRefreshSummaries,
  onRecomputeSummaries,
}: StageEAccuracyPanelProps) {
  const isAdminMode = mode === 'admin';

  const [revisionPolicy, setRevisionPolicy] =
    useState<RevisionAggregationPolicy>('latest_revision');
  const [groupByOwner, setGroupByOwner] = useState(false);
  const [confirmRecomputeLocked, setConfirmRecomputeLocked] = useState(false);

  const [recomputeFeedback, setRecomputeFeedback] = useState<
    | { kind: 'idle' }
    | { kind: 'success'; message: string }
    | {
        kind: 'error';
        message: string;
        partialDetails?: Array<{ summaryId: string; message: string }>;
      }
  >({ kind: 'idle' });

  useEffect(() => {
    setRevisionPolicy('latest_revision');
    setGroupByOwner(false);
    setConfirmRecomputeLocked(false);
    setRecomputeFeedback({ kind: 'idle' });
  }, [currentUid, mode]);

  const liveDerived = useMemo(
    () =>
      isAdminMode
        ? null
        : computeLivePersonalDerivedData(
            personalEvaluationsState,
            currentUid,
            revisionPolicy,
          ),
    [isAdminMode, personalEvaluationsState, currentUid, revisionPolicy],
  );

  const cachedPersonalSummaries = useMemo(
    () =>
      !isAdminMode && primarySummariesState.status === 'ready'
        ? primarySummariesState.data.filter(
            (s) =>
              s.ownerUid === currentUid &&
              s.verificationTier === 'personal_unverified',
          )
        : [],
    [isAdminMode, primarySummariesState, currentUid],
  );

  const cacheComparison = useMemo(() => {
    if (
      isAdminMode ||
      !liveDerived ||
      (liveDerived.status !== 'ready' && liveDerived.status !== 'empty') ||
      (primarySummariesState.status !== 'ready' &&
        primarySummariesState.status !== 'empty')
    ) {
      return null;
    }
    return compareCachedSummariesToLive({
      liveBuckets: liveDerived.buckets,
      cachedSummaries: cachedPersonalSummaries,
      revisionPolicy,
    });
  }, [
    isAdminMode,
    liveDerived,
    primarySummariesState.status,
    cachedPersonalSummaries,
    revisionPolicy,
  ]);

  const latestCachedComputedIso = useMemo(
    () => getLatestComputedUtcIso(cachedPersonalSummaries),
    [cachedPersonalSummaries],
  );

  const handleRecompute = async () => {
    if (isSubmitting) {
      return;
    }
    setRecomputeFeedback({ kind: 'idle' });

    if (!confirmRecomputeLocked) {
      setConfirmRecomputeLocked(true);
      return;
    }

    const input: RecomputeAccuracySummariesInput = isAdminMode
      ? {
          revisionPolicy,
          includeAllUsdRollup: true,
          groupByOwner,
          confirmWrite: true,
        }
      : {
          expectedOwnerUid: currentUid,
          revisionPolicy,
          includeAllUsdRollup: true,
          confirmWrite: true,
        };

    const result = await onRecomputeSummaries(input);
    setConfirmRecomputeLocked(false);

    if (!result.ok) {
      setRecomputeFeedback({
        kind: 'error',
        message: result.partialSuccess
          ? `Partial accuracy summary update: ${result.committedCount} succeeded, ${result.failedCount} failed. ${result.message}`
          : result.message,
        partialDetails: result.failedSummaries.map((f) => ({
          summaryId: f.summaryId,
          message: f.message,
        })),
      });
      return;
    }

    if (isAdminMode) {
      setRecomputeFeedback({
        kind: 'success',
        message:
          result.status === 'empty'
            ? 'No evaluations found to summarize; summary ledger verified empty.'
            : `Recomputed ${result.summaryCount} admin-verified accuracy summaries from ${result.sourceEvaluationCount} evaluation records.`,
      });
      return;
    }

    const econCount = result.economicAggregatedCount ?? 0;
    const usdCount = result.usdAggregatedCount ?? 0;
    const excludedCount = result.excludedEvaluationCount ?? 0;
    const skippedCount = result.skippedMalformedCount ?? 0;
    const zeroedStaleCount = result.zeroedStaleSummaryIds?.length ?? 0;
    const staleSummaryCount = result.staleSummaryIds?.length ?? 0;

    const detailParts: string[] = [];
    if (
      result.economicAggregatedCount !== undefined ||
      result.usdAggregatedCount !== undefined
    ) {
      detailParts.push(`aggregated ${econCount} economic / ${usdCount} USD`);
    }
    if (result.excludedEvaluationCount !== undefined) {
      detailParts.push(`excluded ${excludedCount}`);
    }
    if (result.skippedMalformedCount !== undefined) {
      detailParts.push(`skipped ${skippedCount} malformed`);
    }
    if (zeroedStaleCount > 0) {
      detailParts.push(`zeroed ${zeroedStaleCount} stale cached bucket(s)`);
    } else if (staleSummaryCount > 0) {
      detailParts.push(`${staleSummaryCount} stale cached bucket(s) already zeroed`);
    }

    const detailsSuffix =
      detailParts.length > 0 ? ` (${detailParts.join(', ')}).` : '.';

    setRecomputeFeedback({
      kind: 'success',
      message:
        result.status === 'empty'
          ? `Cached personal summary snapshot refreshed for empty evaluation set${zeroedStaleCount > 0 ? `; zeroed ${zeroedStaleCount} stale bucket(s)` : ''}${skippedCount > 0 ? `; skipped ${skippedCount} malformed record(s)` : ''}. Client-computed, not independently server-verified.`
          : `Updated ${result.summaryCount} personal cached summary snapshot(s) using ${formatRevisionPolicyLabel(revisionPolicy)}${detailsSuffix} Client-computed, not independently server-verified.`,
    });
  };

  const liveEconomicBuckets =
    liveDerived?.buckets.filter((b) => b.metricScope === 'economic_forecast') ??
    [];
  const liveUsdBuckets =
    liveDerived?.buckets.filter((b) => b.metricScope === 'usd_reaction') ?? [];

  return (
    <div className="space-y-6">
      {/* Controls & Confirmation */}
      <section
        aria-label={
          isAdminMode
            ? 'Verified Accuracy Summary Controls'
            : 'Personal Accuracy Summary Controls'
        }
        className="rounded-xl border border-neutral-200 bg-white p-5 sm:p-6 dark:border-neutral-800 dark:bg-neutral-950"
      >
        <div className="flex flex-col justify-between gap-4 border-b border-neutral-200 pb-4 sm:flex-row sm:items-center dark:border-neutral-800">
          <div className="flex min-w-0 items-start gap-2.5">
            <BarChart3 className="mt-0.5 h-5 w-5 shrink-0 text-amber-700 dark:text-amber-400" />
            <div className="min-w-0">
              <h3 className="font-display text-base font-bold text-neutral-950 dark:text-white">
                {isAdminMode
                  ? 'Verified Accuracy Summary Recomputation'
                  : 'Accuracy Summary Center (Personal vs. Admin Verified)'}
              </h3>
              <p className="text-xs text-neutral-600 dark:text-neutral-400">
                {isAdminMode
                  ? 'Separates economic forecast outcomes from USD reaction horizons (15m, 30m, 1h, 4h) and isolates personal unverified records from admin-verified outcomes.'
                  : 'Personal accuracy is client-computed live from your personal evaluations and is not independently verified by the server. Stored personal summary documents are optional cached snapshots only.'}
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={isSubmitting || primarySummariesState.status === 'loading'}
            onClick={onRefreshSummaries}
            className="inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-lg border border-neutral-300 bg-white px-3.5 py-2 text-xs font-medium text-neutral-900 hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-amber-500 disabled:opacity-50 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100 dark:hover:bg-neutral-800"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 shrink-0 ${
                primarySummariesState.status === 'loading'
                  ? 'animate-spin'
                  : ''
              }`}
            />
            <span>Refresh Summaries</span>
          </button>
        </div>

        <div className="mt-4 flex flex-wrap items-end gap-4">
          <div className="space-y-1">
            <label
              htmlFor={`accuracy-rev-policy-${mode}`}
              className="block text-xs font-semibold text-neutral-800 dark:text-neutral-200"
            >
              Revision Policy
            </label>
            <select
              id={`accuracy-rev-policy-${mode}`}
              value={revisionPolicy}
              disabled={isSubmitting}
              onChange={(e) => {
                setRevisionPolicy(
                  e.target.value as RevisionAggregationPolicy,
                );
                setConfirmRecomputeLocked(false);
              }}
              className="min-h-[44px] rounded-lg border border-neutral-300 bg-white px-3 py-2 text-xs text-neutral-950 focus-visible:outline-2 focus-visible:outline-amber-500 dark:border-neutral-700 dark:bg-neutral-900 dark:text-white"
            >
              <option value="latest_revision">
                Latest Revision per Forecast &amp; Horizon
              </option>
              <option value="initial_release_only">
                Initial Release Only (rev0)
              </option>
            </select>
          </div>

          {isAdminMode && (
            <label className="inline-flex min-h-[44px] cursor-pointer items-center gap-2 rounded-lg border border-neutral-200 bg-neutral-50 px-3 py-2 text-xs font-medium text-neutral-900 dark:border-neutral-800 dark:bg-neutral-900 dark:text-neutral-100">
              <input
                type="checkbox"
                checked={groupByOwner}
                disabled={isSubmitting}
                onChange={(e) => {
                  setGroupByOwner(e.target.checked);
                  setConfirmRecomputeLocked(false);
                }}
                className="h-4 w-4 accent-amber-500"
              />
              <span>Group verified summaries by researcher UID</span>
            </label>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={isSubmitting}
              onClick={() => void handleRecompute()}
              className="inline-flex min-h-[44px] items-center justify-center rounded-lg bg-amber-500 px-4 py-2 text-xs font-bold text-neutral-950 hover:bg-amber-400 focus-visible:outline-2 focus-visible:outline-amber-500 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {confirmRecomputeLocked
                ? isAdminMode
                  ? 'Confirm Recompute Verified Summaries'
                  : 'Confirm Recompute Personal Summaries'
                : isAdminMode
                  ? 'Recompute Verified Accuracy'
                  : 'Recompute Personal Accuracy'}
            </button>

            {confirmRecomputeLocked && (
              <button
                type="button"
                disabled={isSubmitting}
                onClick={() => setConfirmRecomputeLocked(false)}
                className="inline-flex min-h-[44px] items-center justify-center rounded-lg border border-neutral-300 bg-white px-3 py-2 text-xs font-medium text-neutral-900 hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-amber-500 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100"
              >
                Cancel
              </button>
            )}
          </div>
        </div>

        {!isAdminMode && (
          <div className="mt-4 rounded-lg border border-amber-300 bg-amber-50 p-3.5 text-xs text-amber-950 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-100">
            <div className="flex items-start gap-2">
              <Info className="mt-0.5 h-4 w-4 shrink-0 text-amber-700 dark:text-amber-400" />
              <div className="min-w-0 space-y-1">
                <p className="font-semibold">
                  Client-computed personal accuracy — not independently verified by the server
                </p>
                <p className="leading-relaxed">
                  Displayed personal rates are derived live in your browser from your immutable personal evaluations using{' '}
                  <span className="font-mono font-semibold">
                    {formatRevisionPolicyLabel(revisionPolicy)}
                  </span>
                  . Cached Firestore summary snapshots are never treated as authoritative and can be modified directly via the Firebase SDK.
                </p>
                <div className="flex flex-wrap gap-x-4 gap-y-1 pt-1 font-mono text-[11px] text-amber-900 dark:text-amber-200">
                  <span>
                    Active Policy: {revisionPolicy}
                  </span>
                  <span>
                    Evaluations Fetched:{' '}
                    {liveDerived?.fetchedAtIso ?? 'Not loaded'}
                  </span>
                  <span>
                    Cached Snapshot Updated:{' '}
                    {latestCachedComputedIso ?? 'None'}
                  </span>
                </div>
              </div>
            </div>
          </div>
        )}

        {recomputeFeedback.kind === 'success' && (
          <div
            role="status"
            className="mt-4 rounded-lg border border-emerald-300 bg-emerald-50 p-3.5 text-xs text-emerald-950 dark:border-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-100"
          >
            <div className="flex items-start gap-2">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-700 dark:text-emerald-400" />
              <p>{recomputeFeedback.message}</p>
            </div>
          </div>
        )}

        {recomputeFeedback.kind === 'error' && (
          <div
            role="alert"
            className="mt-4 space-y-2 rounded-lg border border-rose-300 bg-rose-50 p-3.5 text-xs text-rose-950 dark:border-rose-800 dark:bg-rose-950/30 dark:text-rose-100"
          >
            <div className="flex items-start gap-2">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-700 dark:text-rose-400" />
              <p className="font-medium">{recomputeFeedback.message}</p>
            </div>
            {recomputeFeedback.partialDetails &&
              recomputeFeedback.partialDetails.length > 0 && (
                <ul className="list-disc space-y-1 pl-6 font-mono text-[11px]">
                  {recomputeFeedback.partialDetails.map((item) => (
                    <li key={item.summaryId} className="break-words">
                      {item.summaryId}: {item.message}
                    </li>
                  ))}
                </ul>
              )}
          </div>
        )}
      </section>

      {isAdminMode ? (
        <SummaryBucketTable
          title="Admin Verified Accuracy Summaries"
          subtitle="Computed strictly from Admin Verified outcomes and shared market snapshots."
          tierNotice="Admin Verified"
          state={primarySummariesState}
        />
      ) : (
        <>
          {/* Live-Derived Personal Accuracy Table + Honest Count Breakdown */}
          <section
            aria-label="Personal Accuracy Summaries (Personal — Unverified)"
            className="rounded-xl border border-neutral-200 bg-white dark:border-neutral-800 dark:bg-neutral-950"
          >
            <div className="border-b border-neutral-200 px-5 py-4 dark:border-neutral-800">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="font-display text-base font-bold text-neutral-950 dark:text-white">
                  Personal Accuracy Summaries (Personal — Unverified)
                </h4>
                <span className="font-mono text-[11px] font-semibold text-neutral-600 dark:text-neutral-400">
                  Live-Derived · Client-Computed · Not Server-Verified
                </span>
              </div>
              <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
                Derived live in-browser from your fetched personal evaluation records under {formatRevisionPolicyLabel(revisionPolicy)}. Never promoted to Admin Verified.
              </p>
            </div>

            {liveDerived &&
              (liveDerived.status === 'ready' ||
                liveDerived.status === 'empty') && (
                <div className="grid grid-cols-2 gap-3 border-b border-neutral-200 px-5 py-4 sm:grid-cols-3 lg:grid-cols-5 dark:border-neutral-800">
                  <div className="rounded-lg border border-neutral-200 bg-neutral-50 p-3 dark:border-neutral-800 dark:bg-neutral-900">
                    <p className="text-[11px] font-medium text-neutral-600 dark:text-neutral-400">
                      Raw Records Read
                    </p>
                    <p className="mt-0.5 font-mono text-sm font-bold tabular-nums text-neutral-950 dark:text-white">
                      {liveDerived.rawDocCount}
                    </p>
                  </div>
                  <div className="rounded-lg border border-neutral-200 bg-neutral-50 p-3 dark:border-neutral-800 dark:bg-neutral-900">
                    <p className="text-[11px] font-medium text-neutral-600 dark:text-neutral-400">
                      Aggregated (Economic)
                    </p>
                    <p className="mt-0.5 font-mono text-sm font-bold tabular-nums text-neutral-950 dark:text-white">
                      {liveDerived.economicAggregatedCount}
                    </p>
                  </div>
                  <div className="rounded-lg border border-neutral-200 bg-neutral-50 p-3 dark:border-neutral-800 dark:bg-neutral-900">
                    <p className="text-[11px] font-medium text-neutral-600 dark:text-neutral-400">
                      Aggregated (USD)
                    </p>
                    <p className="mt-0.5 font-mono text-sm font-bold tabular-nums text-neutral-950 dark:text-white">
                      {liveDerived.usdAggregatedCount}
                    </p>
                  </div>
                  <div className="rounded-lg border border-neutral-200 bg-neutral-50 p-3 dark:border-neutral-800 dark:bg-neutral-900">
                    <p className="text-[11px] font-medium text-neutral-600 dark:text-neutral-400">
                      Excluded (Policy / Rev)
                    </p>
                    <p className="mt-0.5 font-mono text-sm font-bold tabular-nums text-neutral-950 dark:text-white">
                      {liveDerived.excludedPolicyCount +
                        liveDerived.supersededEconomicCount}
                    </p>
                    <p className="font-mono text-[10px] text-neutral-500 dark:text-neutral-400">
                      {liveDerived.excludedPolicyCount} policy ·{' '}
                      {liveDerived.supersededEconomicCount} econ superseded ·{' '}
                      {liveDerived.supersededUsdCount} USD superseded
                    </p>
                  </div>
                  <div className="rounded-lg border border-neutral-200 bg-neutral-50 p-3 dark:border-neutral-800 dark:bg-neutral-900">
                    <p className="text-[11px] font-medium text-neutral-600 dark:text-neutral-400">
                      Skipped (Malformed)
                    </p>
                    <p
                      className={`mt-0.5 font-mono text-sm font-bold tabular-nums ${
                        liveDerived.skippedMalformedCount > 0
                          ? 'text-rose-700 dark:text-rose-400'
                          : 'text-neutral-950 dark:text-white'
                      }`}
                    >
                      {liveDerived.skippedMalformedCount}
                    </p>
                  </div>
                </div>
              )}

            {liveDerived && liveDerived.skippedMalformedCount > 0 && (
              <div
                role="alert"
                className="mx-5 mt-4 rounded-lg border border-rose-300 bg-rose-50 p-3 text-xs text-rose-950 dark:border-rose-800 dark:bg-rose-950/30 dark:text-rose-100"
              >
                <p className="font-semibold">
                  {liveDerived.skippedMalformedCount} malformed, mismatched-ID, or isolated evaluation record(s) skipped from aggregation.
                </p>
                {liveDerived.skippedMalformedIds.length > 0 && (
                  <p className="mt-1 break-all font-mono text-[11px]">
                    Skipped IDs: {liveDerived.skippedMalformedIds.join(', ')}
                  </p>
                )}
              </div>
            )}

            {(!liveDerived || liveDerived.status === 'idle') && (
              <p className="px-5 py-5 text-xs text-neutral-500 dark:text-neutral-400">
                Personal evaluations have not been loaded yet. Refresh to compute live-derived personal accuracy.
              </p>
            )}

            {liveDerived?.status === 'loading' && (
              <p
                role="status"
                className="px-5 py-5 text-xs text-neutral-600 dark:text-neutral-300"
              >
                Loading personal evaluations to compute live accuracy...
              </p>
            )}

            {liveDerived?.status === 'error' && (
              <p
                role="alert"
                className="m-5 rounded-lg border border-rose-300 bg-rose-50 p-3 text-xs text-rose-900 dark:border-rose-800 dark:bg-rose-950/30 dark:text-rose-200"
              >
                {liveDerived.errorMessage ??
                  'Unable to load personal evaluations for live accuracy calculation.'}
              </p>
            )}

            {liveDerived?.status === 'empty' && (
              <p className="px-5 py-5 text-xs text-neutral-500 dark:text-neutral-400">
                No valid personal evaluation records match {formatRevisionPolicyLabel(revisionPolicy)}. Live-derived personal accuracy is empty.
              </p>
            )}

            {liveDerived?.status === 'ready' && (
              <div className="space-y-6 p-5">
                {[
                  {
                    heading: 'Economic Forecast Accuracy (Release Horizon)',
                    rows: liveEconomicBuckets,
                  },
                  {
                    heading: 'USD Market Reaction Accuracy (15m / 30m / 1h / 4h)',
                    rows: liveUsdBuckets,
                  },
                ].map((group) => (
                  <div key={group.heading} className="space-y-2">
                    <h5 className="text-xs font-bold tracking-wide text-neutral-800 uppercase dark:text-neutral-200">
                      {group.heading}
                    </h5>
                    {group.rows.length === 0 ? (
                      <p className="text-xs text-neutral-500 dark:text-neutral-400">
                        No live-derived buckets in this metric scope.
                      </p>
                    ) : (
                      <div className="overflow-x-auto">
                        <table className="min-w-full border-collapse text-left text-xs">
                          <thead>
                            <tr className="border-b border-neutral-200 text-[11px] text-neutral-500 dark:border-neutral-800 dark:text-neutral-400">
                              <th className="py-2 pr-3 font-semibold">Scope</th>
                              <th className="py-2 pr-3 font-semibold">Horizon</th>
                              <th className="py-2 pr-3 font-semibold">Owner</th>
                              <th className="py-2 pr-3 text-right font-semibold">
                                Evaluated
                              </th>
                              <th className="py-2 pr-3 text-right font-semibold">
                                Correct
                              </th>
                              <th className="py-2 pr-3 text-right font-semibold">
                                Incorrect
                              </th>
                              <th className="py-2 pr-3 text-right font-semibold">
                                Inconclusive
                              </th>
                              <th className="py-2 pr-3 text-right font-semibold">
                                Pending
                              </th>
                              <th className="py-2 text-right font-semibold">
                                Live Accuracy
                              </th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-neutral-100 dark:divide-neutral-800/70">
                            {group.rows.map((bucket) => (
                              <tr key={bucket.summaryId}>
                                <td className="py-2.5 pr-3 font-medium text-neutral-950 dark:text-white">
                                  {formatIndicatorScopeLabel(
                                    bucket.indicatorScope,
                                  )}
                                </td>
                                <td className="py-2.5 pr-3 font-mono text-neutral-700 dark:text-neutral-300">
                                  {bucket.horizonScope}
                                </td>
                                <td className="py-2.5 pr-3 font-mono text-[11px] text-neutral-600 dark:text-neutral-400">
                                  {bucket.ownerUid ?? currentUid}
                                </td>
                                <td className="py-2.5 pr-3 text-right font-mono tabular-nums text-neutral-900 dark:text-neutral-100">
                                  {normalizeNumericZero(bucket.totalEvaluated)}
                                </td>
                                <td className="py-2.5 pr-3 text-right font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                                  {normalizeNumericZero(bucket.correctCount)}
                                </td>
                                <td className="py-2.5 pr-3 text-right font-mono tabular-nums text-rose-700 dark:text-rose-400">
                                  {normalizeNumericZero(bucket.incorrectCount)}
                                </td>
                                <td className="py-2.5 pr-3 text-right font-mono tabular-nums text-neutral-600 dark:text-neutral-400">
                                  {normalizeNumericZero(bucket.inconclusiveCount)}
                                </td>
                                <td className="py-2.5 pr-3 text-right font-mono tabular-nums text-neutral-500 dark:text-neutral-400">
                                  {normalizeNumericZero(bucket.pendingCount)}
                                </td>
                                <td className="py-2.5 text-right font-mono font-bold tabular-nums text-neutral-950 dark:text-white">
                                  {formatAccuracyRate(bucket.accuracyRate)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Cached Snapshot Comparison & Integrity Flags */}
          <section
            aria-label="Cached Personal Summary Snapshot Comparison"
            className="rounded-xl border border-neutral-200 bg-white dark:border-neutral-800 dark:bg-neutral-950"
          >
            <div className="border-b border-neutral-200 px-5 py-4 dark:border-neutral-800">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="font-display text-sm font-bold text-neutral-950 dark:text-white">
                  Cached Personal Summary Snapshots (Optional · Unverified)
                </h4>
                <span className="font-mono text-[11px] font-semibold text-neutral-600 dark:text-neutral-400">
                  {cacheComparison === null
                    ? 'Awaiting comparison'
                    : cacheComparison.hasIntegrityIssues
                      ? 'Integrity Mismatch Detected'
                      : `${cacheComparison.matchedCount} Matched`}
                </span>
              </div>
              <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
                Stored summary snapshots compared against live-derived buckets for {formatRevisionPolicyLabel(revisionPolicy)}. Any discrepancy, missing bucket, or stale/orphaned bucket is flagged below.
              </p>
            </div>

            {primarySummariesState.status === 'loading' && (
              <p
                role="status"
                className="px-5 py-4 text-xs text-neutral-600 dark:text-neutral-300"
              >
                Loading cached personal summary snapshots...
              </p>
            )}

            {primarySummariesState.status === 'error' && (
              <p
                role="alert"
                className="m-5 rounded-lg border border-rose-300 bg-rose-50 p-3 text-xs text-rose-900 dark:border-rose-800 dark:bg-rose-950/30 dark:text-rose-200"
              >
                {primarySummariesState.message}
              </p>
            )}

            {cacheComparison && !cacheComparison.hasIntegrityIssues && (
              <div className="px-5 py-4 text-xs text-emerald-800 dark:text-emerald-300">
                {cacheComparison.matchedCount === 0
                  ? 'No cached summary snapshots exist and no live-derived buckets were produced.'
                  : `All ${cacheComparison.matchedCount} cached personal summary snapshot(s) currently match the live-derived buckets for ${revisionPolicy}.`}
              </div>
            )}

            {cacheComparison && cacheComparison.hasIntegrityIssues && (
              <div className="space-y-4 p-5">
                {cacheComparison.mismatched.length > 0 && (
                  <div
                    role="alert"
                    className="space-y-2 rounded-lg border border-rose-300 bg-rose-50 p-3.5 text-xs text-rose-950 dark:border-rose-800 dark:bg-rose-950/30 dark:text-rose-100"
                  >
                    <p className="font-semibold">
                      Cached Summary Mismatch ({cacheComparison.mismatched.length}) — cached values disagree with live-derived evaluations
                    </p>
                    <div className="overflow-x-auto">
                      <table className="min-w-full border-collapse text-left text-xs">
                        <thead>
                          <tr className="border-b border-rose-200 text-[11px] text-rose-900 dark:border-rose-800 dark:text-rose-200">
                            <th className="py-1.5 pr-3 font-semibold">Bucket</th>
                            <th className="py-1.5 pr-3 font-semibold">
                              Differing Fields
                            </th>
                            <th className="py-1.5 pr-3 text-right font-semibold">
                              Live Rate
                            </th>
                            <th className="py-1.5 pr-3 text-right font-semibold">
                              Cached Rate
                            </th>
                            <th className="py-1.5 font-semibold">
                              Cached Computed UTC
                            </th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-rose-200/70 dark:divide-rose-800/60">
                          {cacheComparison.mismatched.map((item) => (
                            <tr key={item.summaryId}>
                              <td className="py-2 pr-3 font-mono text-[11px] break-all">
                                {item.summaryId}
                              </td>
                              <td className="py-2 pr-3 font-mono text-[11px]">
                                {item.mismatchedFields.join(', ')}
                              </td>
                              <td className="py-2 pr-3 text-right font-mono font-bold tabular-nums">
                                {formatAccuracyRate(item.live.accuracyRate)} (
                                {item.live.correctCount}/{item.live.incorrectCount}/
                                {item.live.inconclusiveCount})
                              </td>
                              <td className="py-2 pr-3 text-right font-mono tabular-nums">
                                {formatAccuracyRate(item.cached.accuracyRate)} (
                                {item.cached.correctCount}/
                                {item.cached.incorrectCount}/
                                {item.cached.inconclusiveCount})
                              </td>
                              <td className="py-2 font-mono text-[11px]">
                                {formatTimestampUtc(item.cached.lastComputedUtc)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                {cacheComparison.missingCached.length > 0 && (
                  <div
                    role="alert"
                    className="space-y-1.5 rounded-lg border border-amber-300 bg-amber-50 p-3.5 text-xs text-amber-950 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-100"
                  >
                    <p className="font-semibold">
                      Missing Cached Summary Buckets ({cacheComparison.missingCached.length})
                    </p>
                    <p>
                      These live-derived buckets exist under {revisionPolicy} but are not saved in the cached snapshot collection yet. Click Recompute Personal Accuracy to refresh cached snapshots.
                    </p>
                    <ul className="list-disc space-y-0.5 pl-5 font-mono text-[11px]">
                      {cacheComparison.missingCached.map((bucket) => (
                        <li key={bucket.summaryId} className="break-all">
                          {bucket.summaryId} — {formatAccuracyRate(bucket.accuracyRate)}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {cacheComparison.staleOrphaned.length > 0 && (
                  <div
                    role="alert"
                    className="space-y-2 rounded-lg border border-amber-300 bg-amber-50 p-3.5 text-xs text-amber-950 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-100"
                  >
                    <p className="font-semibold">
                      Stale / Orphaned Cached Summary Buckets ({cacheComparison.staleOrphaned.length})
                    </p>
                    <p>
                      These cached documents were not produced by your live personal evaluations under {revisionPolicy} (they may belong to another revision policy, an empty evaluation set, or a direct SDK write).
                    </p>
                    <div className="overflow-x-auto">
                      <table className="min-w-full border-collapse text-left text-xs">
                        <thead>
                          <tr className="border-b border-amber-200 text-[11px] text-amber-900 dark:border-amber-800 dark:text-amber-200">
                            <th className="py-1.5 pr-3 font-semibold">Bucket</th>
                            <th className="py-1.5 pr-3 text-right font-semibold">
                              Evaluated
                            </th>
                            <th className="py-1.5 pr-3 text-right font-semibold">
                              Cached Rate
                            </th>
                            <th className="py-1.5 font-semibold">
                              Cached Computed UTC
                            </th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-amber-200/70 dark:divide-amber-800/60">
                          {cacheComparison.staleOrphaned.map((stale) => (
                            <tr key={stale.id}>
                              <td className="py-2 pr-3 font-mono text-[11px] break-all">
                                {stale.id}
                              </td>
                              <td className="py-2 pr-3 text-right font-mono tabular-nums">
                                {normalizeNumericZero(stale.totalEvaluated)}
                              </td>
                              <td className="py-2 pr-3 text-right font-mono font-bold tabular-nums">
                                {formatAccuracyRate(stale.accuracyRate)}
                              </td>
                              <td className="py-2 font-mono text-[11px]">
                                {formatTimestampUtc(stale.lastComputedUtc)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </div>
            )}
          </section>
        </>
      )}

      {!isAdminMode && secondaryVerifiedSummariesState && (
        <SummaryBucketTable
          title="Admin Verified Accuracy Summaries (Official Read-Only)"
          subtitle="Published Admin Verified accuracy benchmarks."
          tierNotice="Admin Verified · Read-Only"
          state={secondaryVerifiedSummariesState}
        />
      )}
    </div>
  );
}
