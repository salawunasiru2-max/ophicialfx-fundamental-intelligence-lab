import { useEffect, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import type {
  BacktestHorizon,
  BacktestRunResult,
} from '../../../types/backtest';
import { BacktestConfusionMatrixSection } from './BacktestConfusionMatrixSection';
import { BacktestEvaluationRecordsSection } from './BacktestEvaluationRecordsSection';
import {
  formatMetricNumber,
  formatPct,
  formatSignedMetricNumber,
  formatUtcTimestamp,
  formatWilsonCi,
} from './backtestFormatters';

export interface BacktestResultsPanelProps {
  runResult: BacktestRunResult;
  multiOwnerWarning?: string | null;
}

export function BacktestResultsPanel({
  runResult,
  multiOwnerWarning,
}: BacktestResultsPanelProps) {
  const horizons = runResult.horizonsEvaluated;
  const [selectedHorizon, setSelectedHorizon] = useState<BacktestHorizon>(
    horizons[0] ?? '15m',
  );

  useEffect(() => {
    if (horizons.length > 0 && !horizons.includes(selectedHorizon)) {
      setSelectedHorizon(horizons[0]);
    }
  }, [horizons, selectedHorizon]);

  const activeHorizon = horizons.includes(selectedHorizon)
    ? selectedHorizon
    : horizons[0];

  const econ = runResult.economicMetrics;
  const rw = runResult.randomWalkEconomicBaseline;
  const usdMetrics = activeHorizon
    ? runResult.usdMetricsByHorizon[activeHorizon]
    : null;
  const usdBaselines = activeHorizon
    ? runResult.baselinesByHorizon[activeHorizon]
    : null;

  return (
    <section
      aria-labelledby="backtest-results-heading"
      className="space-y-6 rounded-lg border border-[#8B929E]/25 bg-[#22262D] p-4 text-[#F2F3F5] sm:p-6"
    >
      {/* 1. Backtest Summary Header */}
      <div className="space-y-3 border-b border-[#8B929E]/20 pb-4">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <p className="text-xs text-[#8B929E]">
              04. Backtest Results
              <span aria-hidden="true"> · </span>
              {runResult.runType}
              <span aria-hidden="true"> · </span>
              {runResult.verificationTag}
            </p>
            <h2
              id="backtest-results-heading"
              className="mt-1 font-display text-lg font-semibold text-[#F2F3F5] sm:text-xl"
            >
              Historical Backtest Summary
            </h2>
          </div>

          <p
            className={`font-mono text-xs font-medium ${
              runResult.ok ? 'text-emerald-300' : 'text-[#D4AF68]'
            }`}
          >
            {runResult.ok
              ? 'Run status: Completed (unverified)'
              : `Completed with ${runResult.rejectedRecords.length} rejection(s)`}
          </p>
        </div>

        <p className="font-mono text-xs text-[#8B929E] tabular-nums">
          Dataset: {runResult.datasetId}
          <span aria-hidden="true"> · </span>
          Policy: {runResult.revisionPolicy}
          <span aria-hidden="true"> · </span>
          As of: {formatUtcTimestamp(runResult.evaluationAsOfUtcMs)}
          <span aria-hidden="true"> · </span>
          Min n={runResult.minSampleSize}
          <span aria-hidden="true"> · </span>
          Tolerance: {formatMetricNumber(runResult.appliedPointTolerance, 4)}
          <span aria-hidden="true"> · </span>
          Deadband: {formatMetricNumber(runResult.appliedNeutralDeadbandPct, 4)}%
        </p>

        <div
          role="note"
          className="rounded-md border border-[#D4AF68]/40 bg-[#101216] px-3 py-2.5 text-xs text-[#D4AF68]"
        >
          <span className="font-semibold">Unverified historical backtest.</span>{' '}
          <span className="text-[#F2F3F5]">
            Local-only diagnostic output. Never written to Firestore or live
            scoring summaries.
          </span>
        </div>

        {multiOwnerWarning && (
          <div
            role="note"
            className="flex items-start gap-2 rounded-md border border-[#D4AF68]/40 bg-[#101216] px-3 py-2.5 text-xs text-[#F2F3F5]"
          >
            <AlertTriangle
              className="mt-0.5 h-4 w-4 shrink-0 text-[#D4AF68]"
              aria-hidden="true"
            />
            <div>
              <p className="font-semibold text-[#D4AF68]">
                Multi-owner aggregation warning
              </p>
              <p className="mt-0.5">{multiOwnerWarning}</p>
            </div>
          </div>
        )}
      </div>

      {/* 2. Economic Forecast Metrics & Random-Walk Baseline */}
      <div className="space-y-4">
        <h3 className="text-base font-semibold text-[#F2F3F5]">
          Economic forecast metrics
        </h3>

        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="rounded-md bg-[#101216] p-3">
            <p className="text-xs text-[#8B929E]">Hit rate</p>
            <p className="mt-1 font-mono text-lg font-semibold text-[#F2F3F5] tabular-nums">
              {formatPct(econ.hitRate)}
            </p>
            <p className="mt-0.5 font-mono text-[11px] text-[#8B929E] tabular-nums">
              {formatWilsonCi(econ.hitRateWilson95)}
            </p>
          </div>
          <div className="rounded-md bg-[#101216] p-3">
            <p className="text-xs text-[#8B929E]">Evaluated / Resolved</p>
            <p className="mt-1 font-mono text-lg font-semibold text-[#F2F3F5] tabular-nums">
              {econ.totalEvaluated} / {econ.resolvedCount}
            </p>
            <p className="mt-0.5 font-mono text-[11px] text-[#8B929E] tabular-nums">
              +{econ.correctCount} / −{econ.incorrectCount} / ?
              {econ.inconclusiveCount} / p{econ.pendingCount}
            </p>
          </div>
          <div className="rounded-md bg-[#101216] p-3">
            <p className="text-xs text-[#8B929E]">MAE / RMSE</p>
            <p className="mt-1 font-mono text-lg font-semibold text-[#F2F3F5] tabular-nums">
              {formatMetricNumber(econ.mae)} / {formatMetricNumber(econ.rmse)}
            </p>
            <p className="mt-0.5 font-mono text-[11px] text-[#8B929E] tabular-nums">
              Error sample n={econ.errorSampleCount}
            </p>
          </div>
          <div className="rounded-md bg-[#101216] p-3">
            <p className="text-xs text-[#8B929E]">Median AE / Mean bias</p>
            <p className="mt-1 font-mono text-lg font-semibold text-[#F2F3F5] tabular-nums">
              {formatMetricNumber(econ.medianAbsoluteError)} /{' '}
              {formatSignedMetricNumber(econ.meanBias)}
            </p>
            <p className="mt-0.5 text-[11px] text-[#8B929E]">
              forecast − actual
            </p>
          </div>
        </div>

        {econ.sampleSizeWarning?.isInsufficient && (
          <p
            role="note"
            className="rounded-md border border-[#D4AF68]/40 bg-[#101216] px-3 py-2 text-xs text-[#D4AF68]"
          >
            {econ.sampleSizeWarning.message}
          </p>
        )}

        {/* Random-Walk Economic Baseline */}
        <div className="space-y-1.5 rounded-md bg-[#101216] p-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <p className="text-xs font-semibold text-[#F2F3F5]">
              Baseline: Random-walk previous period
            </p>
            <p className="font-mono text-xs text-[#8B929E] tabular-nums">
              {rw.available ? `n=${rw.sampleSize}` : 'Unavailable'}
            </p>
          </div>
          {rw.available ? (
            <>
              <p className="font-mono text-xs text-[#F2F3F5] tabular-nums">
                Exact hit rate: {formatPct(rw.exactHitRate)} (
                {rw.exactHitCount ?? '—'}) · MAE: {formatMetricNumber(rw.mae)} ·
                RMSE: {formatMetricNumber(rw.rmse)} · Median AE:{' '}
                {formatMetricNumber(rw.medianAbsoluteError)} · Mean bias (previous
                − actual): {formatSignedMetricNumber(rw.meanBias)}
              </p>
              <p className="font-mono text-[11px] text-[#8B929E] tabular-nums">
                {formatWilsonCi(rw.exactHitRateWilson95)}
              </p>
              {rw.sampleSizeWarning?.isInsufficient && (
                <p className="text-[11px] text-[#D4AF68]">
                  {rw.sampleSizeWarning.message}
                </p>
              )}
            </>
          ) : (
            <p className="text-xs text-[#8B929E]">
              {rw.unavailableReason ?? 'Previous-period baseline unavailable.'}
            </p>
          )}
        </div>
      </div>

      {/* 3. USD Reaction Metrics, Horizon Switcher, Confusion Matrix & Baselines */}
      <div className="space-y-4 border-t border-[#8B929E]/20 pt-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <h3 className="text-base font-semibold text-[#F2F3F5]">
            USD reaction metrics & horizon breakdown
          </h3>

          {horizons.length > 0 && (
            <div
              role="tablist"
              aria-label="USD reaction horizons"
              className="inline-flex flex-wrap gap-1 rounded-md border border-[#8B929E]/25 bg-[#101216] p-1"
            >
              {horizons.map((horizon) => {
                const isActive = horizon === activeHorizon;
                return (
                  <button
                    key={horizon}
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    onClick={() => setSelectedHorizon(horizon)}
                    className={`min-h-[44px] min-w-[52px] rounded px-3 font-mono text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                      isActive
                        ? 'bg-[#D4AF68] text-[#101216]'
                        : 'text-[#8B929E] hover:text-[#F2F3F5]'
                    }`}
                  >
                    {horizon}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {!usdMetrics || !usdBaselines ? (
          <p className="rounded-md bg-[#101216] px-4 py-3 text-xs text-[#8B929E]">
            No USD reaction horizons are available for this run.
          </p>
        ) : (
          <div className="space-y-5">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div className="rounded-md bg-[#101216] p-3">
                <p className="text-xs text-[#8B929E]">
                  Hit rate ({activeHorizon})
                </p>
                <p className="mt-1 font-mono text-lg font-semibold text-[#F2F3F5] tabular-nums">
                  {formatPct(usdMetrics.hitRate)}
                </p>
                <p className="mt-0.5 font-mono text-[11px] text-[#8B929E] tabular-nums">
                  {formatWilsonCi(usdMetrics.hitRateWilson95)}
                </p>
              </div>
              <div className="rounded-md bg-[#101216] p-3">
                <p className="text-xs text-[#8B929E]">Evaluated / Resolved</p>
                <p className="mt-1 font-mono text-lg font-semibold text-[#F2F3F5] tabular-nums">
                  {usdMetrics.totalEvaluated} / {usdMetrics.resolvedCount}
                </p>
                <p className="mt-0.5 font-mono text-[11px] text-[#8B929E] tabular-nums">
                  +{usdMetrics.correctCount} / −{usdMetrics.incorrectCount} / ?
                  {usdMetrics.inconclusiveCount} / p{usdMetrics.pendingCount}
                </p>
              </div>
              <div className="rounded-md bg-[#101216] p-3">
                <p className="text-xs text-[#8B929E]">Macro F1</p>
                <p className="mt-1 font-mono text-lg font-semibold text-[#F2F3F5] tabular-nums">
                  {formatPct(usdMetrics.macroF1)}
                </p>
              </div>
              <div className="rounded-md bg-[#101216] p-3">
                <p className="text-xs text-[#8B929E]">Balanced accuracy</p>
                <p className="mt-1 font-mono text-lg font-semibold text-[#F2F3F5] tabular-nums">
                  {formatPct(usdMetrics.balancedAccuracy)}
                </p>
              </div>
            </div>

            {usdMetrics.sampleSizeWarning?.isInsufficient && (
              <p
                role="note"
                className="rounded-md border border-[#D4AF68]/40 bg-[#101216] px-3 py-2 text-xs text-[#D4AF68]"
              >
                {usdMetrics.sampleSizeWarning.message}
              </p>
            )}

            <BacktestConfusionMatrixSection
              confusionMatrix={usdMetrics.confusionMatrix}
              perClass={usdMetrics.perClass}
              baselines={usdBaselines}
            />
          </div>
        )}
      </div>

      {/* 4. Indicator Summaries */}
      <div className="space-y-3 border-t border-[#8B929E]/20 pt-5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="text-base font-semibold text-[#F2F3F5]">
            Indicator summaries
          </h3>
          {activeHorizon && (
            <p className="text-xs text-[#8B929E]">
              USD columns reflect selected horizon ({activeHorizon})
            </p>
          )}
        </div>

        {runResult.indicatorSummaries.length === 0 ? (
          <p className="rounded-md bg-[#101216] px-4 py-3 text-xs text-[#8B929E]">
            No indicator summaries generated for this run.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[700px] text-left text-xs">
              <thead>
                <tr className="border-b border-[#8B929E]/25 text-[#8B929E]">
                  <th className="py-2 pr-3 font-medium">Indicator</th>
                  <th className="py-2 px-2 text-right font-medium">
                    Econ (res / tot)
                  </th>
                  <th className="py-2 px-2 text-right font-medium">Econ hit</th>
                  <th className="py-2 px-2 text-right font-medium">MAE</th>
                  <th className="py-2 px-2 text-right font-medium">
                    USD (res / tot)
                  </th>
                  <th className="py-2 px-2 text-right font-medium">USD hit</th>
                  <th className="py-2 px-2 text-right font-medium">Macro F1</th>
                  <th className="py-2 pl-2 font-medium">Sample check</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#8B929E]/15 font-mono tabular-nums">
                {runResult.indicatorSummaries.map((summary) => {
                  const usd = activeHorizon
                    ? summary.usdMetricsByHorizon[activeHorizon]
                    : null;
                  const hasInsufficient =
                    summary.sampleSizeWarnings.some((w) => w.isInsufficient) ||
                    summary.economicMetrics.sampleSizeWarning?.isInsufficient ||
                    usd?.sampleSizeWarning?.isInsufficient;
                  return (
                    <tr key={summary.indicatorId}>
                      <td className="py-2 pr-3 font-sans font-medium text-[#F2F3F5]">
                        {summary.indicatorId}
                      </td>
                      <td className="py-2 px-2 text-right text-[#F2F3F5]">
                        {summary.economicMetrics.resolvedCount} /{' '}
                        {summary.economicMetrics.totalEvaluated}
                      </td>
                      <td className="py-2 px-2 text-right text-[#F2F3F5]">
                        {formatPct(summary.economicMetrics.hitRate)}
                      </td>
                      <td className="py-2 px-2 text-right text-[#8B929E]">
                        {formatMetricNumber(summary.economicMetrics.mae)}
                      </td>
                      <td className="py-2 px-2 text-right text-[#F2F3F5]">
                        {usd
                          ? `${usd.resolvedCount} / ${usd.totalEvaluated}`
                          : '—'}
                      </td>
                      <td className="py-2 px-2 text-right text-[#F2F3F5]">
                        {usd ? formatPct(usd.hitRate) : '—'}
                      </td>
                      <td className="py-2 px-2 text-right text-[#8B929E]">
                        {usd ? formatPct(usd.macroF1) : '—'}
                      </td>
                      <td
                        className={`py-2 pl-2 font-sans ${
                          hasInsufficient ? 'text-[#D4AF68]' : 'text-emerald-300'
                        }`}
                      >
                        {hasInsufficient ? 'Insufficient' : 'OK'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* 5. Missing Data & Warnings / Limitations */}
      <div className="space-y-3 border-t border-[#8B929E]/20 pt-5">
        <h3 className="text-sm font-semibold text-[#F2F3F5]">
          Missing data, warnings & limitations
        </h3>
        <div className="grid grid-cols-2 gap-x-6 gap-y-1.5 font-mono text-xs text-[#8B929E] tabular-nums sm:grid-cols-3">
          <span>
            Missing actuals: {runResult.missingDataCounts.missingActualValues}
          </span>
          <span>
            Missing forecasts:{' '}
            {runResult.missingDataCounts.missingForecastValues}
          </span>
          <span>
            Missing snapshots:{' '}
            {runResult.missingDataCounts.missingMarketSnapshots}
          </span>
          <span>
            Missing release prices:{' '}
            {runResult.missingDataCounts.missingReleasePrices}
          </span>
          <span>
            Scheduled anchor fallback:{' '}
            {runResult.missingDataCounts.scheduledAnchorFallbackCount}
          </span>
          <span>
            Unknown vintage: {runResult.missingDataCounts.unknownVintageCount}
          </span>
          <span>
            Engine rejected records:{' '}
            {runResult.missingDataCounts.totalRejectedRecords}
          </span>
          <span>
            Pending economic:{' '}
            {runResult.missingDataCounts.pendingEconomicReleases}
          </span>
          <span>
            Scoring inputs:{' '}
            {runResult.scoringEngineDiagnostics.totalInputCount}
          </span>
        </div>

        {runResult.limitations.length > 0 && (
          <ul className="list-disc space-y-1 pl-4 text-xs text-[#8B929E]">
            {runResult.limitations.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        )}
      </div>

      {/* 6. Detailed Evaluation Records */}
      <BacktestEvaluationRecordsSection
        records={runResult.evaluatedRecords}
        horizonsEvaluated={runResult.horizonsEvaluated}
      />
    </section>
  );
}
