import { Download } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { BacktestSerializationOptions } from '../../../services/backtestExportService';
import type { BacktestRunResult } from '../../../types/backtest';
import type { BacktestImportResult } from '../../../types/backtestImport';

export interface BacktestExportPanelProps {
  importResult: BacktestImportResult | null;
  runResult: BacktestRunResult | null;
  awaitingEvaluationClock: boolean;
  errorMessage?: string | null;
  onExportJson: (options?: BacktestSerializationOptions) => boolean;
  onExportEvaluatedRecordsCsv: () => boolean;
  onExportImportDiagnosticsCsv: () => boolean;
  onExportIndicatorSummariesCsv: () => boolean;
}

export function BacktestExportPanel({
  importResult,
  runResult,
  awaitingEvaluationClock,
  errorMessage,
  onExportJson,
  onExportEvaluatedRecordsCsv,
  onExportImportDiagnosticsCsv,
  onExportIndicatorSummariesCsv,
}: BacktestExportPanelProps) {
  const [includeImportDataset, setIncludeImportDataset] = useState(true);
  const [lastExportNotice, setLastExportNotice] = useState<{
    kind: 'success' | 'error';
    label: string;
  } | null>(null);

  const hasImportResult = importResult !== null;
  const hasCompletedRun = runResult !== null;

  useEffect(() => {
    if (!hasImportResult && !hasCompletedRun) {
      setLastExportNotice(null);
    }
  }, [hasImportResult, hasCompletedRun]);

  const handleExport = (label: string, action: () => boolean) => {
    const ok = action();
    setLastExportNotice({
      kind: ok ? 'success' : 'error',
      label,
    });
  };

  return (
    <section
      aria-labelledby="backtest-export-heading"
      className="rounded-lg border border-[#8B929E]/25 bg-[#22262D] p-4 text-[#F2F3F5] sm:p-6"
    >
      <div className="border-b border-[#8B929E]/20 pb-4">
        <p className="text-xs text-[#8B929E]">
          05. Local Export
          <span aria-hidden="true"> · </span>
          local_unverified_export
          <span aria-hidden="true"> · </span>
          No network uploads
        </p>
        <h2
          id="backtest-export-heading"
          className="mt-1 font-display text-lg font-semibold text-[#F2F3F5] sm:text-xl"
        >
          Export Reports & Diagnostics
        </h2>
      </div>

      <div className="mt-5 grid grid-cols-1 gap-5 lg:grid-cols-2">
        {/* Import Diagnostics Exports */}
        <div className="space-y-3 rounded-md bg-[#101216] p-4">
          <div className="space-y-1">
            <h3 className="text-sm font-semibold text-[#F2F3F5]">
              Import Diagnostics Export
            </h3>
            <p className="text-xs text-[#8B929E]">
              {awaitingEvaluationClock
                ? 'Unclocked structural inspection only — not a completed historical backtest.'
                : hasImportResult
                  ? 'Exports import validation errors, warnings, duplicates, and provenance diagnostics.'
                  : 'Import a dataset above to enable diagnostics exports.'}
            </p>
          </div>

          <label className="flex min-h-[44px] cursor-pointer items-center gap-2.5 text-xs text-[#F2F3F5]">
            <input
              type="checkbox"
              checked={includeImportDataset}
              disabled={!hasImportResult}
              onChange={(e) => setIncludeImportDataset(e.target.checked)}
              className="h-4 w-4 accent-[#D4AF68]"
            />
            <span>Include normalized dataset payload in JSON exports</span>
          </label>

          <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
            <button
              type="button"
              disabled={!hasImportResult}
              onClick={() =>
                handleExport('Import Diagnostics CSV', onExportImportDiagnosticsCsv)
              }
              className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-md border border-[#8B929E]/35 bg-transparent px-4 text-xs font-medium text-[#F2F3F5] transition-colors hover:border-[#D4AF68] hover:text-[#D4AF68] whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-[#D4AF68] disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Download className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>Import Diagnostics CSV</span>
            </button>

            {!hasCompletedRun && (
              <button
                type="button"
                disabled={!hasImportResult}
                onClick={() =>
                  handleExport(
                    awaitingEvaluationClock
                      ? 'Unclocked Import Diagnostics JSON'
                      : 'Import Diagnostics JSON',
                    () => onExportJson({ includeImportDataset }),
                  )
                }
                className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-md border border-[#8B929E]/35 bg-transparent px-4 text-xs font-medium text-[#F2F3F5] transition-colors hover:border-[#D4AF68] hover:text-[#D4AF68] whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-[#D4AF68] disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Download className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>
                  {awaitingEvaluationClock
                    ? 'Import Diagnostics JSON (Unclocked)'
                    : 'Import Diagnostics JSON'}
                </span>
              </button>
            )}
          </div>
        </div>

        {/* Completed Historical Backtest Exports */}
        <div className="space-y-3 rounded-md bg-[#101216] p-4">
          <div className="space-y-1">
            <h3 className="text-sm font-semibold text-[#F2F3F5]">
              Completed Historical Backtest Exports
            </h3>
            <p className="text-xs text-[#8B929E]">
              {hasCompletedRun
                ? 'Exports unverified historical backtest results tagged historical_backtest and unverified_historical_backtest.'
                : awaitingEvaluationClock
                  ? 'Unavailable until an explicit UTC evaluation clock is entered and a backtest run completes.'
                  : 'Run a validated historical backtest above to unlock results exports.'}
            </p>
          </div>

          <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
            <button
              type="button"
              disabled={!hasCompletedRun}
              onClick={() =>
                handleExport('Completed Backtest Report JSON', () =>
                  onExportJson({ includeImportDataset }),
                )
              }
              className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-md bg-[#D4AF68] px-4 text-xs font-semibold text-[#101216] transition-opacity hover:opacity-90 whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-[#F2F3F5] disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Download className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>Full Backtest Report JSON</span>
            </button>

            <button
              type="button"
              disabled={!hasCompletedRun}
              onClick={() =>
                handleExport('Evaluated Records CSV', onExportEvaluatedRecordsCsv)
              }
              className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-md border border-[#8B929E]/35 bg-transparent px-4 text-xs font-medium text-[#F2F3F5] transition-colors hover:border-[#D4AF68] hover:text-[#D4AF68] whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-[#D4AF68] disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Download className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>Evaluated Records CSV</span>
            </button>

            <button
              type="button"
              disabled={!hasCompletedRun}
              onClick={() =>
                handleExport('Indicator Summaries CSV', onExportIndicatorSummariesCsv)
              }
              className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-md border border-[#8B929E]/35 bg-transparent px-4 text-xs font-medium text-[#F2F3F5] transition-colors hover:border-[#D4AF68] hover:text-[#D4AF68] whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-[#D4AF68] disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Download className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>Indicator Summaries CSV</span>
            </button>
          </div>
        </div>
      </div>

      {lastExportNotice && (
        <p
          role={lastExportNotice.kind === 'error' ? 'alert' : 'status'}
          className={`mt-4 rounded-md bg-[#101216] px-3 py-2 text-xs ${
            lastExportNotice.kind === 'error'
              ? 'border border-red-500/40 text-red-300'
              : 'border border-emerald-500/30 text-emerald-300'
          }`}
        >
          {lastExportNotice.kind === 'success'
            ? `Local download triggered: ${lastExportNotice.label} (local_unverified_export).`
            : errorMessage && errorMessage.trim().length > 0
              ? `Export failed (${lastExportNotice.label}): ${errorMessage}`
              : `Export failed for ${lastExportNotice.label}. Verify data availability and browser download support.`}
        </p>
      )}
    </section>
  );
}
