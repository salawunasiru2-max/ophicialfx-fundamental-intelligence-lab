import { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, XCircle } from 'lucide-react';
import type {
  BacktestWorkbenchStatus,
  ParsedEvaluationClockState,
  PreClockInspectionSummary,
} from '../../../hooks/useBacktestWorkbench';
import type { BacktestImportResult } from '../../../types/backtestImport';

type DiagnosticTabId = 'errors' | 'warnings' | 'duplicates';

const DIAGNOSTICS_PAGE_SIZE = 25;

export interface BacktestDiagnosticsPanelProps {
  status: BacktestWorkbenchStatus;
  evaluationClock: ParsedEvaluationClockState;
  awaitingEvaluationClock: boolean;
  requiresReimport: boolean;
  preClockInspection: PreClockInspectionSummary | null;
  importResult: BacktestImportResult | null;
  ownerFilter: string | null;
  requiresQuarantineAcknowledgement: boolean;
  quarantineAcknowledged: boolean;
  onApplyOwnerFilter: (ownerId: string | null) => boolean;
  onSetQuarantineAcknowledged: (acknowledged: boolean) => void;
}

function formatInstrumentKindLabel(
  kind: 'usd_index' | 'fx_pair_direct' | 'fx_pair_inverse',
): string {
  switch (kind) {
    case 'usd_index':
      return 'USD Index';
    case 'fx_pair_direct':
      return 'FX Direct';
    case 'fx_pair_inverse':
      return 'FX Inverse';
  }
}

function formatQuoteConventionLabel(
  conv: 'usd_strengthens_with_price' | 'usd_weakens_with_price',
): string {
  return conv === 'usd_strengthens_with_price'
    ? 'USD strengthens with price'
    : 'USD weakens with price';
}

export function BacktestDiagnosticsPanel({
  status,
  evaluationClock,
  awaitingEvaluationClock,
  requiresReimport,
  preClockInspection,
  importResult,
  ownerFilter,
  requiresQuarantineAcknowledgement,
  quarantineAcknowledged,
  onApplyOwnerFilter,
  onSetQuarantineAcknowledged,
}: BacktestDiagnosticsPanelProps) {
  const [activeTab, setActiveTab] = useState<DiagnosticTabId>('errors');
  const [page, setPage] = useState(0);

  useEffect(() => {
    setPage(0);
  }, [importResult]);

  const report = importResult?.report ?? null;
  const hasFullValidation =
    importResult !== null &&
    importResult.dataset !== null &&
    !awaitingEvaluationClock &&
    evaluationClock.ok;

  const hasAnyData = preClockInspection !== null || importResult !== null;

  const switchTab = (tab: DiagnosticTabId) => {
    setActiveTab(tab);
    setPage(0);
  };

  if (!hasAnyData) {
    return (
      <section
        aria-labelledby="backtest-diagnostics-heading"
        className="rounded-lg border border-[#8B929E]/25 bg-[#22262D] p-4 text-[#F2F3F5] sm:p-6"
      >
        <p className="text-xs text-[#8B929E]">
          02. Import Diagnostics
          <span aria-hidden="true"> · </span>
          Unverified historical backtest
        </p>
        <h2
          id="backtest-diagnostics-heading"
          className="mt-1 font-display text-lg font-semibold text-[#F2F3F5] sm:text-xl"
        >
          Import Diagnostics
        </h2>
        <p className="mt-4 text-sm text-[#8B929E]">
          Import a local JSON file or CSV bundle above to inspect dataset
          structure, validation errors, warnings, duplicates, missing fields,
          owners, and FX/DXY instrument conventions.
        </p>
      </section>
    );
  }

  const errorsCount = report?.errors.totalCount ?? preClockInspection?.errors.length ?? 0;
  const warningsCount =
    report?.warnings.totalCount ?? preClockInspection?.warnings.length ?? 0;
  const duplicatesCount = report?.duplicates.totalCount ?? 0;

  const activeCollection =
    report === null
      ? null
      : activeTab === 'errors'
        ? report.errors
        : activeTab === 'warnings'
          ? report.warnings
          : report.duplicates;

  const totalEntries = activeCollection?.entries.length ?? 0;
  const totalPages = Math.max(1, Math.ceil(totalEntries / DIAGNOSTICS_PAGE_SIZE));
  const safePage = Math.min(page, totalPages - 1);
  const pageStart = safePage * DIAGNOSTICS_PAGE_SIZE;
  const pageEntries =
    activeCollection?.entries.slice(pageStart, pageStart + DIAGNOSTICS_PAGE_SIZE) ??
    [];

  const dxyInstrument = report?.instruments.bySymbol.find(
    (item) => item.symbol.toUpperCase() === 'DXY',
  );

  return (
    <section
      aria-labelledby="backtest-diagnostics-heading"
      className="rounded-lg border border-[#8B929E]/25 bg-[#22262D] p-4 text-[#F2F3F5] sm:p-6"
    >
      <div className="flex flex-col gap-2 border-b border-[#8B929E]/20 pb-4 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <p className="text-xs text-[#8B929E]">
            02. Import Diagnostics
            <span aria-hidden="true"> · </span>
            Unverified historical backtest
          </p>
          <h2
            id="backtest-diagnostics-heading"
            className="mt-1 font-display text-lg font-semibold text-[#F2F3F5] sm:text-xl"
          >
            Import Diagnostics
          </h2>
        </div>

        <div className="flex items-center gap-2 text-xs font-medium">
          {awaitingEvaluationClock ? (
            <>
              <AlertTriangle className="h-4 w-4 text-[#D4AF68]" aria-hidden="true" />
              <span className="text-[#D4AF68]">Structural inspection only</span>
            </>
          ) : hasFullValidation && !requiresReimport ? (
            <>
              <CheckCircle2 className="h-4 w-4 text-emerald-400" aria-hidden="true" />
              <span className="text-emerald-300">
                Validated ({importResult.mode})
              </span>
            </>
          ) : status === 'failed' || importResult?.dataset === null ? (
            <>
              <XCircle className="h-4 w-4 text-red-400" aria-hidden="true" />
              <span className="text-red-300">Not runnable</span>
            </>
          ) : (
            <span className="text-[#D4AF68]">Re-validation required</span>
          )}
        </div>
      </div>

      {/* Prominent Awaiting Evaluation Clock Notice */}
      {awaitingEvaluationClock && (
        <div
          role="status"
          className="mt-4 rounded-md border border-[#D4AF68]/50 bg-[#101216] p-4"
        >
          <div className="flex items-start gap-3">
            <AlertTriangle
              className="mt-0.5 h-5 w-5 shrink-0 text-[#D4AF68]"
              aria-hidden="true"
            />
            <div className="space-y-1">
              <h3 className="font-display text-sm font-semibold tracking-wide text-[#D4AF68]">
                AWAITING EVALUATION CLOCK
              </h3>
              <p className="text-sm text-[#F2F3F5]">
                Structural inspection is available, but full timestamp
                validation, anti-lookahead checks, and backtest execution have
                not completed.
              </p>
              <p className="text-xs text-[#8B929E]">
                Enter an explicit UTC evaluation timestamp in Run Configuration
                below, then re-validate to produce a runnable dataset.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Re-import notice when clock or import settings changed after validation */}
      {!awaitingEvaluationClock && requiresReimport && (
        <div
          role="status"
          className="mt-4 rounded-md border border-[#D4AF68]/40 bg-[#101216] px-4 py-3 text-sm text-[#D4AF68]"
        >
          Import settings, owner filter, or evaluation clock changed. Re-validate
          the dataset before running a backtest.
        </div>
      )}

      {/* Pre-Clock Structural Preview */}
      {preClockInspection && awaitingEvaluationClock && (
        <div className="mt-5 space-y-4">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="rounded-md bg-[#101216] p-3">
              <p className="text-xs text-[#8B929E]">Releases parsed</p>
              <p className="mt-1 font-mono text-lg font-semibold text-[#F2F3F5] tabular-nums">
                {preClockInspection.counts.releases}
              </p>
            </div>
            <div className="rounded-md bg-[#101216] p-3">
              <p className="text-xs text-[#8B929E]">Forecasts parsed</p>
              <p className="mt-1 font-mono text-lg font-semibold text-[#F2F3F5] tabular-nums">
                {preClockInspection.counts.forecasts}
              </p>
            </div>
            <div className="rounded-md bg-[#101216] p-3">
              <p className="text-xs text-[#8B929E]">Snapshots parsed</p>
              <p className="mt-1 font-mono text-lg font-semibold text-[#F2F3F5] tabular-nums">
                {preClockInspection.counts.marketSnapshots}
              </p>
            </div>
            <div className="rounded-md bg-[#101216] p-3">
              <p className="text-xs text-[#8B929E]">Distinct owners</p>
              <p className="mt-1 font-mono text-lg font-semibold text-[#F2F3F5] tabular-nums">
                {preClockInspection.distinctOwners.length}
              </p>
            </div>
          </div>

          <p className="font-mono text-xs text-[#8B929E] tabular-nums">
            Format: {preClockInspection.format.toUpperCase()}
            <span aria-hidden="true"> · </span>
            Dataset: {preClockInspection.datasetId || 'Unspecified'}
            <span aria-hidden="true"> · </span>
            Schema: {preClockInspection.schemaVersion ?? 'Unknown'}
            <span aria-hidden="true"> · </span>
            Fingerprint: {preClockInspection.contentFingerprint}
          </p>

          {preClockInspection.distinctOwners.length > 0 && (
            <p className="text-xs text-[#8B929E]">
              Owners seen:{' '}
              <span className="font-mono text-[#F2F3F5]">
                {preClockInspection.distinctOwners.join(', ')}
              </span>
            </p>
          )}
        </div>
      )}

      {/* Full Validation Counts & Breakdown */}
      {report && !awaitingEvaluationClock && (
        <div className="mt-5 space-y-6">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="rounded-md bg-[#101216] p-3">
              <p className="text-xs text-[#8B929E]">Accepted rows</p>
              <p className="mt-1 font-mono text-lg font-semibold text-[#F2F3F5] tabular-nums">
                {report.counts.totals.accepted}
              </p>
            </div>
            <div className="rounded-md bg-[#101216] p-3">
              <p className="text-xs text-[#8B929E]">Rejected rows</p>
              <p className="mt-1 font-mono text-lg font-semibold text-red-300 tabular-nums">
                {report.counts.totals.rejected}
              </p>
            </div>
            <div className="rounded-md bg-[#101216] p-3">
              <p className="text-xs text-[#8B929E]">Exact duplicates</p>
              <p className="mt-1 font-mono text-lg font-semibold text-[#F2F3F5] tabular-nums">
                {report.counts.totals.exactDuplicates}
              </p>
            </div>
            <div className="rounded-md bg-[#101216] p-3">
              <p className="text-xs text-[#8B929E]">Conflicting duplicates</p>
              <p className="mt-1 font-mono text-lg font-semibold text-[#D4AF68] tabular-nums">
                {report.counts.totals.conflictingDuplicates}
              </p>
            </div>
          </div>

          {/* Entity & Missing-Data Table */}
          <div className="overflow-x-auto border-t border-[#8B929E]/20 pt-4">
            <h3 className="text-sm font-semibold text-[#F2F3F5]">
              Row counts & missing data
            </h3>
            <table className="mt-2 w-full min-w-[480px] text-left text-xs">
              <thead>
                <tr className="border-b border-[#8B929E]/25 text-[#8B929E]">
                  <th className="py-2 pr-3 font-medium">Entity</th>
                  <th className="py-2 px-2 text-right font-medium">Input</th>
                  <th className="py-2 px-2 text-right font-medium">Accepted</th>
                  <th className="py-2 px-2 text-right font-medium">Rejected</th>
                  <th className="py-2 px-2 text-right font-medium">Incomplete</th>
                  <th className="py-2 pl-2 text-right font-medium">Filtered</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#8B929E]/15 font-mono tabular-nums">
                {(
                  [
                    ['Releases', report.counts.releases],
                    ['Forecasts', report.counts.forecasts],
                    ['Market snapshots', report.counts.marketSnapshots],
                  ] as const
                ).map(([label, counts]) => (
                  <tr key={label}>
                    <td className="py-2 pr-3 font-sans text-[#F2F3F5]">
                      {label}
                    </td>
                    <td className="py-2 px-2 text-right text-[#F2F3F5]">
                      {counts.totalInput}
                    </td>
                    <td className="py-2 px-2 text-right text-[#F2F3F5]">
                      {counts.accepted}
                    </td>
                    <td className="py-2 px-2 text-right text-red-300">
                      {counts.rejected}
                    </td>
                    <td className="py-2 px-2 text-right text-[#D4AF68]">
                      {counts.incomplete}
                    </td>
                    <td className="py-2 pl-2 text-right text-[#8B929E]">
                      {counts.filteredOutByOwner}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>

            <div className="mt-3 grid grid-cols-2 gap-x-6 gap-y-1.5 font-mono text-xs text-[#8B929E] tabular-nums sm:grid-cols-3">
              <span>Missing actuals: {report.counts.releases.missingActualCount}</span>
              <span>
                Missing previous: {report.counts.releases.missingPreviousPeriodCount}
              </span>
              <span>
                Missing consensus: {report.counts.releases.missingConsensusCount}
              </span>
              <span>
                Missing published UTC:{' '}
                {report.counts.releases.missingSourcePublishedCount}
              </span>
              <span>
                Missing forecast values:{' '}
                {report.counts.forecasts.missingPointAndRangeCount}
              </span>
              <span>
                Missing release prices:{' '}
                {report.counts.marketSnapshots.missingReleasePriceCount}
              </span>
              <span>
                Missing horizon prices:{' '}
                {report.counts.marketSnapshots.missingHorizonPriceCount}
              </span>
              <span>
                Unknown vintage: {report.counts.releases.unknownVintageCount}
              </span>
              <span>
                Orphan revisions: {report.counts.releases.orphanRevisionCount}
              </span>
            </div>
          </div>

          {/* Owners & Multi-Owner Aggregation Warning */}
          <div className="space-y-3 border-t border-[#8B929E]/20 pt-4">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
              <div className="space-y-1">
                <h3 className="text-sm font-semibold text-[#F2F3F5]">
                  Owners & scope
                </h3>
                <p className="text-xs text-[#8B929E]">
                  In input:{' '}
                  <span className="font-mono text-[#F2F3F5]">
                    {report.multiOwner.distinctOwnersInInput.length > 0
                      ? report.multiOwner.distinctOwnersInInput.join(', ')
                      : 'None'}
                  </span>
                  <span aria-hidden="true"> · </span>
                  Accepted:{' '}
                  <span className="font-mono text-[#F2F3F5]">
                    {report.multiOwner.distinctOwnersAccepted.length > 0
                      ? report.multiOwner.distinctOwnersAccepted.join(', ')
                      : 'None'}
                  </span>
                </p>
              </div>

              {report.multiOwner.distinctOwnersInInput.length > 1 && (
                <div className="space-y-1 sm:w-64">
                  <label
                    htmlFor="backtest-owner-filter"
                    className="block text-xs font-medium text-[#8B929E]"
                  >
                    Filter to single owner
                  </label>
                  <select
                    id="backtest-owner-filter"
                    value={ownerFilter ?? ''}
                    onChange={(e) =>
                      onApplyOwnerFilter(
                        e.target.value.length > 0 ? e.target.value : null,
                      )
                    }
                    className="min-h-[44px] w-full rounded-md border border-[#8B929E]/30 bg-[#101216] px-3 text-sm text-[#F2F3F5] focus-visible:outline-2 focus-visible:outline-[#D4AF68]"
                  >
                    <option value="">All owners in dataset</option>
                    {report.multiOwner.distinctOwnersInInput.map((owner) => (
                      <option key={owner} value={owner}>
                        {owner}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>

            {(report.multiOwner.isMultiOwnerInput ||
              report.multiOwner.isMultiOwnerAccepted) && (
              <div
                role="note"
                className="rounded-md border border-[#D4AF68]/40 bg-[#101216] px-3 py-2.5 text-xs text-[#D4AF68]"
              >
                <p className="font-semibold">Multi-owner dataset warning</p>
                <p className="mt-1 text-[#F2F3F5]">
                  {report.multiOwner.aggregationNote}
                </p>
              </div>
            )}
          </div>

          {/* Instrument Classification & DXY Identification */}
          <div className="space-y-2 border-t border-[#8B929E]/20 pt-4">
            <h3 className="text-sm font-semibold text-[#F2F3F5]">
              Instrument classification
            </h3>
            <p className="font-mono text-xs text-[#8B929E] tabular-nums">
              USD Index: {report.instruments.usdIndexCount}
              <span aria-hidden="true"> · </span>
              FX Direct: {report.instruments.fxDirectCount}
              <span aria-hidden="true"> · </span>
              FX Inverse: {report.instruments.fxInverseCount}
              {dxyInstrument ? (
                <>
                  <span aria-hidden="true"> · </span>
                  <span className="text-[#D4AF68]">
                    DXY identified ({formatQuoteConventionLabel(dxyInstrument.quoteConvention)})
                  </span>
                </>
              ) : (
                <>
                  <span aria-hidden="true"> · </span>
                  <span>DXY not present</span>
                </>
              )}
            </p>
            {report.instruments.bySymbol.length > 0 && (
              <div className="overflow-x-auto">
                <table className="mt-2 w-full min-w-[400px] text-left text-xs">
                  <thead>
                    <tr className="border-b border-[#8B929E]/25 text-[#8B929E]">
                      <th className="py-1.5 pr-3 font-medium">Symbol</th>
                      <th className="py-1.5 px-2 font-medium">Kind</th>
                      <th className="py-1.5 pl-2 font-medium">Quote convention</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#8B929E]/15">
                    {report.instruments.bySymbol.map((inst) => (
                      <tr key={inst.symbol}>
                        <td className="py-1.5 pr-3 font-mono font-medium text-[#F2F3F5]">
                          {inst.symbol}
                        </td>
                        <td className="py-1.5 px-2 text-[#8B929E]">
                          {formatInstrumentKindLabel(inst.instrumentKind)}
                        </td>
                        <td className="py-1.5 pl-2 text-[#8B929E]">
                          {formatQuoteConventionLabel(inst.quoteConvention)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Diagnostics Tabbed Viewer */}
      {report && (
        <div className="mt-6 border-t border-[#8B929E]/20 pt-4">
          <div
            role="tablist"
            aria-label="Diagnostic categories"
            className="flex flex-wrap items-center gap-1 rounded-md border border-[#8B929E]/25 bg-[#101216] p-1"
          >
            {(
              [
                ['errors', `Errors (${errorsCount})`],
                ['warnings', `Warnings (${warningsCount})`],
                ['duplicates', `Duplicates (${duplicatesCount})`],
              ] as const
            ).map(([tabId, label]) => (
              <button
                key={tabId}
                type="button"
                role="tab"
                onClick={() => switchTab(tabId)}
                aria-selected={activeTab === tabId}
                className={`min-h-[44px] flex-1 rounded px-3 text-xs font-medium transition-colors whitespace-nowrap shrink-0 tabular-nums sm:flex-none ${
                  activeTab === tabId
                    ? 'bg-[#22262D] text-[#D4AF68]'
                    : 'text-[#8B929E] hover:text-[#F2F3F5]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {activeCollection?.truncated && (
            <p className="mt-2 font-mono text-xs text-[#D4AF68] tabular-nums">
              Showing first {activeCollection.entries.length} of{' '}
              {activeCollection.totalCount} emitted entries (max{' '}
              {activeCollection.maxRetained} retained).
            </p>
          )}

          {pageEntries.length === 0 ? (
            <p className="mt-3 text-xs text-[#8B929E]">
              No {activeTab} reported for this import.
            </p>
          ) : (
            <div className="mt-3 overflow-x-auto">
              <table className="w-full min-w-[520px] text-left text-xs">
                <thead>
                  <tr className="border-b border-[#8B929E]/25 text-[#8B929E]">
                    <th className="py-2 pr-3 font-medium">Code</th>
                    <th className="py-2 px-2 font-medium">Location</th>
                    <th className="py-2 pl-2 font-medium">Details</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#8B929E]/15">
                  {activeTab === 'duplicates'
                    ? (
                        pageEntries as typeof report.duplicates.entries
                      ).map((dup, idx) => (
                        <tr key={`${dup.dedupKey}-${idx}`}>
                          <td className="py-2 pr-3 font-mono text-[#D4AF68]">
                            {dup.kind === 'conflicting'
                              ? 'DUPLICATE_CONFLICT'
                              : 'EXACT_DUPLICATE'}
                          </td>
                          <td className="py-2 px-2 font-mono text-[#8B929E]">
                            {dup.duplicateRowOrPath}
                          </td>
                          <td className="py-2 pl-2 text-[#F2F3F5]">
                            {dup.entityType}: {dup.dedupKey}
                            {dup.bothRecordsExcluded
                              ? ' (both excluded)'
                              : ''}
                          </td>
                        </tr>
                      ))
                    : (
                        pageEntries as typeof report.errors.entries
                      ).map((entry, idx) => (
                        <tr key={`${entry.code}-${entry.rowOrPath}-${idx}`}>
                          <td
                            className={`py-2 pr-3 font-mono ${
                              activeTab === 'errors'
                                ? 'text-red-300'
                                : 'text-[#D4AF68]'
                            }`}
                          >
                            {entry.code}
                          </td>
                          <td className="py-2 px-2 font-mono text-[#8B929E]">
                            {entry.rowOrPath}
                          </td>
                          <td className="py-2 pl-2 text-[#F2F3F5]">
                            {entry.message}
                          </td>
                        </tr>
                      ))}
                </tbody>
              </table>

              {totalPages > 1 && (
                <div className="mt-3 flex items-center justify-between text-xs text-[#8B929E]">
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
                      onClick={() =>
                        setPage((p) => Math.min(totalPages - 1, p + 1))
                      }
                      className="min-h-[44px] rounded border border-[#8B929E]/30 px-3 text-xs text-[#F2F3F5] disabled:opacity-40"
                    >
                      Next
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Quarantine Acknowledgement Control */}
      {requiresQuarantineAcknowledgement && (
        <div className="mt-6 rounded-md border border-[#D4AF68]/50 bg-[#101216] p-4">
          <label
            className={`flex min-h-[44px] items-start gap-3 text-sm text-[#F2F3F5] ${
              requiresReimport || awaitingEvaluationClock
                ? 'cursor-not-allowed opacity-60'
                : 'cursor-pointer'
            }`}
          >
            <input
              type="checkbox"
              checked={quarantineAcknowledged}
              disabled={requiresReimport || awaitingEvaluationClock}
              onChange={(e) => onSetQuarantineAcknowledged(e.target.checked)}
              className="mt-1 h-4 w-4 shrink-0 accent-[#D4AF68]"
            />
            <span>
              I acknowledge that this quarantine import contains{' '}
              <span className="font-mono font-semibold text-[#D4AF68] tabular-nums">
                {report?.errors.totalCount ?? 0}
              </span>{' '}
              rejected error(s). Running the backtest will evaluate only the
              accepted partial dataset and remains unverified.
            </span>
          </label>
          {(requiresReimport || awaitingEvaluationClock) && (
            <p className="mt-2 text-xs text-[#D4AF68]">
              Re-validate the imported dataset before acknowledging quarantine
              errors.
            </p>
          )}
        </div>
      )}
    </section>
  );
}
