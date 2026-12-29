import type {
  BacktestBaselineSuite,
  BacktestConfusionMatrix,
  ClassClassificationMetrics,
  UsdBaselineResult,
} from '../../../types/backtest';
import type { UsdDirectionPrediction } from '../../../types/macro';
import { formatPct, formatWilsonCi } from './backtestFormatters';

export interface BacktestConfusionMatrixSectionProps {
  confusionMatrix: BacktestConfusionMatrix;
  perClass: Record<UsdDirectionPrediction, ClassClassificationMetrics>;
  baselines: BacktestBaselineSuite;
}

function renderBaselineRow(label: string, baseline: UsdBaselineResult) {
  return (
    <div
      key={baseline.baselineId}
      className="space-y-1.5 rounded-md bg-[#101216] p-3"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-xs font-semibold text-[#F2F3F5]">{label}</p>
        <p className="font-mono text-xs text-[#8B929E] tabular-nums">
          {baseline.available
            ? `Predicts: ${baseline.predictedClass ?? '—'}${baseline.tieBroken ? ' (tie-broken)' : ''}`
            : 'Unavailable'}
        </p>
      </div>
      {baseline.available ? (
        <>
          <p className="font-mono text-xs text-[#F2F3F5] tabular-nums">
            Hit rate: {formatPct(baseline.hitRate)}
            <span aria-hidden="true"> · </span>
            Macro F1: {formatPct(baseline.macroF1)}
            <span aria-hidden="true"> · </span>
            Balanced acc: {formatPct(baseline.balancedAccuracy)}
          </p>
          <p className="font-mono text-[11px] text-[#8B929E] tabular-nums">
            n={baseline.sampleSize} · Correct: {baseline.correctCount ?? '—'} ·
            Incorrect: {baseline.incorrectCount ?? '—'} ·{' '}
            {formatWilsonCi(baseline.hitRateWilson95)}
          </p>
          {baseline.sampleSizeWarning?.isInsufficient && (
            <p className="text-[11px] text-[#D4AF68]">
              {baseline.sampleSizeWarning.message}
            </p>
          )}
        </>
      ) : (
        <p className="text-xs text-[#8B929E]">
          {baseline.unavailableReason ?? 'Insufficient resolved observations.'}
        </p>
      )}
    </div>
  );
}

export function BacktestConfusionMatrixSection({
  confusionMatrix,
  perClass,
  baselines,
}: BacktestConfusionMatrixSectionProps) {
  const labels = confusionMatrix.labels;

  return (
    <div className="space-y-5">
      {/* Confusion Matrix */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h4 className="text-sm font-semibold text-[#F2F3F5]">
            Confusion matrix
          </h4>
          <p className="font-mono text-[11px] text-[#8B929E] tabular-nums">
            Rows = Actual · Columns = Predicted · n={confusionMatrix.totalCount}
          </p>
        </div>

        {confusionMatrix.totalCount === 0 && (
          <p
            role="note"
            className="rounded-md bg-[#101216] px-3 py-2 text-xs text-[#8B929E]"
          >
            No resolved directional observations are available for this horizon.
          </p>
        )}

        <div className="overflow-x-auto">
          <table className="w-full min-w-[360px] text-left text-xs">
            <thead>
              <tr className="border-b border-[#8B929E]/25 text-[#8B929E]">
                <th className="py-2 pr-3 font-medium">Actual \ Predicted</th>
                {labels.map((pred) => (
                  <th
                    key={pred}
                    className="py-2 px-3 text-right font-medium capitalize"
                  >
                    {pred}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-[#8B929E]/15 font-mono tabular-nums">
              {labels.map((actual) => (
                <tr key={actual}>
                  <th
                    scope="row"
                    className="py-2 pr-3 font-sans font-medium capitalize text-[#F2F3F5]"
                  >
                    {actual}
                  </th>
                  {labels.map((pred) => {
                    const count =
                      confusionMatrix.byActualAndPredicted[actual]?.[pred] ?? 0;
                    const isDiagonal = actual === pred;
                    return (
                      <td
                        key={`${actual}-${pred}`}
                        className={`py-2 px-3 text-right ${
                          isDiagonal && count > 0
                            ? 'font-semibold text-emerald-300'
                            : count > 0
                              ? 'text-[#F2F3F5]'
                              : 'text-[#8B929E]/60'
                        }`}
                      >
                        {count}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Per-Class Precision / Recall / F1 */}
      <div className="space-y-2 border-t border-[#8B929E]/15 pt-4">
        <h4 className="text-sm font-semibold text-[#F2F3F5]">
          Per-class classification metrics
        </h4>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[520px] text-left text-xs">
            <thead>
              <tr className="border-b border-[#8B929E]/25 text-[#8B929E]">
                <th className="py-2 pr-3 font-medium">Class</th>
                <th className="py-2 px-2 text-right font-medium">Support</th>
                <th className="py-2 px-2 text-right font-medium">TP</th>
                <th className="py-2 px-2 text-right font-medium">FP</th>
                <th className="py-2 px-2 text-right font-medium">FN</th>
                <th className="py-2 px-2 text-right font-medium">Precision</th>
                <th className="py-2 px-2 text-right font-medium">Recall</th>
                <th className="py-2 pl-2 text-right font-medium">F1</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#8B929E]/15 font-mono tabular-nums">
              {labels.map((dir) => {
                const metrics = perClass[dir];
                return (
                  <tr key={dir}>
                    <td className="py-2 pr-3 font-sans font-medium capitalize text-[#F2F3F5]">
                      {dir}
                    </td>
                    <td className="py-2 px-2 text-right text-[#F2F3F5]">
                      {metrics.support}
                    </td>
                    <td className="py-2 px-2 text-right text-emerald-300">
                      {metrics.truePositives}
                    </td>
                    <td className="py-2 px-2 text-right text-[#D4AF68]">
                      {metrics.falsePositives}
                    </td>
                    <td className="py-2 px-2 text-right text-red-300">
                      {metrics.falseNegatives}
                    </td>
                    <td className="py-2 px-2 text-right text-[#F2F3F5]">
                      {formatPct(metrics.precision)}
                    </td>
                    <td className="py-2 px-2 text-right text-[#F2F3F5]">
                      {formatPct(metrics.recall)}
                    </td>
                    <td className="py-2 pl-2 text-right text-[#F2F3F5]">
                      {formatPct(metrics.f1)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* USD Baselines */}
      <div className="space-y-2 border-t border-[#8B929E]/15 pt-4">
        <h4 className="text-sm font-semibold text-[#F2F3F5]">
          USD baseline comparisons
        </h4>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {renderBaselineRow('Always-neutral baseline', baselines.alwaysNeutralUsd)}
          {renderBaselineRow('Majority-class baseline', baselines.majorityClassUsd)}
        </div>
      </div>
    </div>
  );
}
