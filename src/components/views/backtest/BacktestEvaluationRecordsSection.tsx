import { useEffect, useState } from 'react';
import type {
  BacktestEvaluatedRecord,
  BacktestHorizon,
  BacktestUsdQuoteConvention,
} from '../../../types/backtest';
import {
  formatMetricNumber,
  formatOutcomeLabel,
  formatSignedMetricNumber,
  formatSignedPctValue,
  formatUtcTimestamp,
  outcomeTextClass,
} from './backtestFormatters';

function formatQuoteConventionShort(
  conv: BacktestUsdQuoteConvention | null,
): string {
  if (conv === 'usd_strengthens_with_price') {
    return 'USD strengthens with price';
  }
  if (conv === 'usd_weakens_with_price') {
    return 'USD weakens with price';
  }
  return '—';
}

const RECORDS_PAGE_SIZE = 25;

export interface BacktestEvaluationRecordsSectionProps {
  records: readonly BacktestEvaluatedRecord[];
  horizonsEvaluated: readonly BacktestHorizon[];
}

export function BacktestEvaluationRecordsSection({
  records,
  horizonsEvaluated,
}: BacktestEvaluationRecordsSectionProps) {
  const [horizonFilter, setHorizonFilter] = useState<'all' | BacktestHorizon>(
    'all',
  );
  const [searchQuery, setSearchQuery] = useState('');
  const [page, setPage] = useState(0);

  useEffect(() => {
    setPage(0);
  }, [records]);

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const filtered = records.filter((rec) => {
    if (horizonFilter !== 'all' && rec.horizon !== horizonFilter) {
      return false;
    }
    if (normalizedQuery.length > 0) {
      const hay =
        `${rec.forecastId} ${rec.ownerId} ${rec.indicatorId} ${rec.releaseId} ${rec.pairSymbol} ${rec.referencePeriod}`.toLowerCase();
      if (!hay.includes(normalizedQuery)) {
        return false;
      }
    }
    return true;
  });

  const totalPages = Math.max(1, Math.ceil(filtered.length / RECORDS_PAGE_SIZE));
  const safePage = Math.min(page, totalPages - 1);
  const pageStart = safePage * RECORDS_PAGE_SIZE;
  const pageRows = filtered.slice(pageStart, pageStart + RECORDS_PAGE_SIZE);

  return (
    <div className="space-y-4 border-t border-[#8B929E]/20 pt-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h3 className="text-base font-semibold text-[#F2F3F5]">
            Detailed evaluation records
          </h3>
          <p className="font-mono text-xs text-[#8B929E] tabular-nums">
            Showing {pageRows.length} of {filtered.length} matching records (
            {records.length} total)
          </p>
        </div>

        <div className="flex flex-col gap-2 sm:flex-row">
          <div className="space-y-1">
            <label
              htmlFor="backtest-records-search"
              className="block text-[11px] font-medium text-[#8B929E]"
            >
              Filter records
            </label>
            <input
              id="backtest-records-search"
              type="search"
              value={searchQuery}
              placeholder="Indicator, owner, pair..."
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setPage(0);
              }}
              className="min-h-[44px] w-full rounded-md border border-[#8B929E]/30 bg-[#101216] px-3 text-xs text-[#F2F3F5] placeholder:text-[#8B929E]/60 focus-visible:outline-2 focus-visible:outline-[#D4AF68] sm:w-52"
            />
          </div>

          <div className="space-y-1">
            <label
              htmlFor="backtest-records-horizon"
              className="block text-[11px] font-medium text-[#8B929E]"
            >
              Horizon
            </label>
            <select
              id="backtest-records-horizon"
              value={horizonFilter}
              onChange={(e) => {
                setHorizonFilter(e.target.value as 'all' | BacktestHorizon);
                setPage(0);
              }}
              className="min-h-[44px] w-full rounded-md border border-[#8B929E]/30 bg-[#101216] px-3 text-xs text-[#F2F3F5] focus-visible:outline-2 focus-visible:outline-[#D4AF68] sm:w-32"
            >
              <option value="all">All horizons</option>
              {horizonsEvaluated.map((h) => (
                <option key={h} value={h}>
                  {h}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {pageRows.length === 0 ? (
        <p className="rounded-md bg-[#101216] px-4 py-3 text-xs text-[#8B929E]">
          No evaluated records match the current filter.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[980px] text-left text-xs">
            <thead>
              <tr className="border-b border-[#8B929E]/25 text-[#8B929E]">
                <th className="py-2 pr-3 font-medium">Indicator / Period</th>
                <th className="py-2 px-2 font-medium">Owner / Pair / Anchor</th>
                <th className="py-2 px-2 font-medium">Horizon</th>
                <th className="py-2 px-2 font-medium">Economic & Reason</th>
                <th className="py-2 px-2 text-right font-medium">
                  Actual / Fcst / Prev / Cons
                </th>
                <th className="py-2 px-2 text-right font-medium">
                  Surprise (act − fcst)
                </th>
                <th className="py-2 px-2 font-medium">USD Reaction & Reason</th>
                <th className="py-2 pl-2 text-right font-medium">
                  Pred / Obs · %
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#8B929E]/15 font-mono tabular-nums">
              {pageRows.map((rec) => (
                <tr key={rec.evaluationId} className="align-top">
                  <td className="py-2 pr-3">
                    <div className="font-sans font-medium text-[#F2F3F5]">
                      {rec.indicatorId}
                    </div>
                    <div className="text-[11px] text-[#8B929E]">
                      {rec.referencePeriod} · r{rec.revisionNumber} (
                      {rec.vintageStatus})
                    </div>
                  </td>
                  <td className="py-2 px-2">
                    <div className="text-[#F2F3F5]">{rec.ownerId}</div>
                    <div className="text-[11px] text-[#8B929E]">
                      {rec.pairSymbol} · {formatQuoteConventionShort(rec.appliedQuoteConvention)}
                    </div>
                    <div className="text-[11px] text-[#8B929E]">
                      {rec.anchorSource} · {formatUtcTimestamp(rec.anchorTimestampUtcMs)}
                    </div>
                  </td>
                  <td className="py-2 px-2 text-[#F2F3F5]">{rec.horizon}</td>
                  <td className="py-2 px-2">
                    <div
                      className={`font-sans font-medium ${outcomeTextClass(
                        rec.economicOutcome,
                      )}`}
                    >
                      {formatOutcomeLabel(rec.economicOutcome)}
                    </div>
                    <div className="text-[11px] text-[#8B929E]">
                      {rec.economicReason || '—'}
                    </div>
                  </td>
                  <td className="py-2 px-2 text-right">
                    <div className="text-[#F2F3F5]">
                      {formatMetricNumber(rec.actualValue, 2)} /{' '}
                      {formatMetricNumber(rec.forecastValue, 2)}
                    </div>
                    <div className="text-[11px] text-[#8B929E]">
                      Prev {formatMetricNumber(rec.previousPeriodValue, 2)} · Cons{' '}
                      {formatMetricNumber(rec.consensusValue, 2)}
                    </div>
                  </td>
                  <td className="py-2 px-2 text-right text-[#8B929E]">
                    {formatSignedMetricNumber(rec.economicErrorAmount, 2)}
                  </td>
                  <td className="py-2 px-2">
                    <div
                      className={`font-sans font-medium ${outcomeTextClass(
                        rec.usdReactionOutcome,
                      )}`}
                    >
                      {formatOutcomeLabel(rec.usdReactionOutcome)}
                    </div>
                    <div className="text-[11px] text-[#8B929E]">
                      {rec.usdReactionReason || '—'}
                    </div>
                  </td>
                  <td className="py-2 pl-2 text-right">
                    <div className="text-[#F2F3F5]">
                      {rec.predictedUsdDirection} /{' '}
                      {rec.observedUsdDirection ?? '—'}
                    </div>
                    <div className="text-[11px] text-[#8B929E]">
                      {formatSignedPctValue(rec.usdEffectiveChangePct, 3)}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {totalPages > 1 && (
        <div className="flex items-center justify-between text-xs text-[#8B929E]">
          <span className="font-mono tabular-nums">
            Page {safePage + 1} of {totalPages}
          </span>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={safePage === 0}
              onClick={() => setPage((p) => Math.max(0, p - 1))}
              className="min-h-[44px] rounded border border-[#8B929E]/30 px-3 text-xs text-[#F2F3F5] disabled:opacity-40"
            >
              Previous
            </button>
            <button
              type="button"
              disabled={safePage >= totalPages - 1}
              onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
              className="min-h-[44px] rounded border border-[#8B929E]/30 px-3 text-xs text-[#F2F3F5] disabled:opacity-40"
            >
              Next
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
