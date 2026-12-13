import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  RefreshCw,
} from 'lucide-react';
import { USD_INDICATOR_REGISTRY } from '../../data/usdIndicatorRegistry';
import { normalizeNumericZero } from '../../services/adminReleasePayloadBuilder';
import type {
  AccuracySummaryRecomputeResult,
  RecomputeAccuracySummariesInput,
} from '../../services/forecastEvaluationService';
import type { RevisionAggregationPolicy } from '../../services/forecastScoringEngine';
import type {
  AccuracySummaryDoc,
  UsdIndicatorDefinition,
  UsdReactionHorizon,
} from '../../types/macro';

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
  summary: AccuracySummaryDoc,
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
    return 'null (N/A)';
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
                              {summary.ownerUid ?? 'shared (all verified)'}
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

export interface StageEAccuracyPanelProps {
  mode: 'admin' | 'researcher';
  currentUid: string;
  primarySummariesState: AccuracySummaryListState;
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

    setRecomputeFeedback({
      kind: 'success',
      message:
        result.status === 'empty'
          ? 'No evaluations found to summarize; summary ledger verified empty.'
          : `Recomputed ${result.summaryCount} ${isAdminMode ? 'admin-verified' : 'personal unverified'} accuracy summaries from ${result.sourceEvaluationCount} evaluation records.`,
    });
  };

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
          <div className="flex items-start gap-2.5 min-w-0">
            <BarChart3 className="mt-0.5 h-5 w-5 shrink-0 text-amber-700 dark:text-amber-400" />
            <div className="min-w-0">
              <h3 className="font-display text-base font-bold text-neutral-950 dark:text-white">
                {isAdminMode
                  ? 'Verified Accuracy Summary Recomputation'
                  : 'Accuracy Summary Center (Personal vs. Admin Verified)'}
              </h3>
              <p className="text-xs text-neutral-600 dark:text-neutral-400">
                Separates economic forecast outcomes from USD reaction horizons (15m, 30m, 1h, 4h) and isolates personal unverified records from admin-verified outcomes.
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

      <SummaryBucketTable
        title={
          isAdminMode
            ? 'Admin Verified Accuracy Summaries (/verified_accuracy_summaries)'
            : 'Personal Accuracy Summaries (Personal — Unverified)'
        }
        subtitle={
          isAdminMode
            ? 'Computed strictly from /verified_outcomes and shared_market_snapshots.'
            : 'Computed strictly from your /personal_evaluations (never promoted to admin_verified).'
        }
        tierNotice={isAdminMode ? 'admin_verified' : 'personal_unverified'}
        state={primarySummariesState}
      />

      {!isAdminMode && secondaryVerifiedSummariesState && (
        <SummaryBucketTable
          title="Admin Verified Accuracy Summaries (Official Read-Only)"
          subtitle="Published admin-verified accuracy benchmarks from /verified_accuracy_summaries."
          tierNotice="admin_verified · read-only"
          state={secondaryVerifiedSummariesState}
        />
      )}
    </div>
  );
}
