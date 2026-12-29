import { useBacktestWorkbench } from '../../hooks/useBacktestWorkbench';
import { BacktestDiagnosticsPanel } from './backtest/BacktestDiagnosticsPanel';
import { BacktestExportPanel } from './backtest/BacktestExportPanel';
import { BacktestImportPanel } from './backtest/BacktestImportPanel';
import { BacktestResultsPanel } from './backtest/BacktestResultsPanel';
import { BacktestRunConfigPanel } from './backtest/BacktestRunConfigPanel';

/**
 * Local-only Historical Backtesting Workbench (Phase 5 — Stage 3, Step 4.2).
 *
 * Publicly accessible without sign-in. Keeps imported datasets, run results,
 * and exports strictly ephemeral in browser memory — zero Firestore writes,
 * zero network uploads, and zero mutation of live scoring records.
 */
export function HistoricalBacktestView() {
  const wb = useBacktestWorkbench();

  const multiOwnerNote =
    wb.importResult?.report.multiOwner.isMultiOwnerInput ||
    wb.importResult?.report.multiOwner.isMultiOwnerAccepted
      ? wb.importResult.report.multiOwner.aggregationNote
      : null;

  return (
    <div className="space-y-6 rounded-xl bg-[#101216] p-4 text-[#F2F3F5] sm:p-6">
      <header className="border-b border-[#8B929E]/20 pb-4">
        <p className="font-mono text-xs text-[#D4AF68]">
          {wb.runType}
          <span aria-hidden="true"> · </span>
          {wb.verificationTag}
          <span aria-hidden="true"> · </span>
          Local browser memory only
        </p>
        <h1 className="mt-1 font-display text-2xl font-semibold tracking-tight text-[#F2F3F5] sm:text-3xl">
          Historical Backtest Workbench
        </h1>
        <p className="mt-2 max-w-3xl text-sm text-[#8B929E]">
          Import local JSON or CSV historical datasets, validate provenance and
          anti-lookahead constraints with an explicit UTC evaluation clock, run
          the isolated backtest engine, and export unverified local reports.
        </p>
      </header>

      <BacktestImportPanel
        status={wb.status}
        errorMessage={wb.errorMessage}
        fileSizeWarnings={wb.fileSizeWarnings}
        importSettings={wb.importSettings}
        hasRetainedSource={wb.hasRetainedSource}
        requiresReimport={wb.requiresReimport}
        onUpdateImportSettings={wb.updateImportSettings}
        onImportJsonFile={wb.importJsonFile}
        onImportCsvFiles={wb.importCsvFiles}
        onRevalidateImport={wb.revalidateImport}
        onReset={wb.resetWorkbench}
      />

      <BacktestDiagnosticsPanel
        status={wb.status}
        evaluationClock={wb.evaluationClock}
        awaitingEvaluationClock={wb.awaitingEvaluationClock}
        requiresReimport={wb.requiresReimport}
        preClockInspection={wb.preClockInspection}
        importResult={wb.importResult}
        ownerFilter={wb.ownerFilter}
        requiresQuarantineAcknowledgement={wb.requiresQuarantineAcknowledgement}
        quarantineAcknowledged={wb.quarantineAcknowledged}
        onApplyOwnerFilter={wb.applyOwnerFilter}
        onSetQuarantineAcknowledged={wb.setQuarantineAcknowledged}
      />

      <BacktestRunConfigPanel
        status={wb.status}
        evaluationAsOfInput={wb.evaluationAsOfInput}
        evaluationClock={wb.evaluationClock}
        runSettings={wb.runSettings}
        importResult={wb.importResult}
        awaitingEvaluationClock={wb.awaitingEvaluationClock}
        requiresReimport={wb.requiresReimport}
        requiresQuarantineAcknowledgement={wb.requiresQuarantineAcknowledgement}
        quarantineAcknowledged={wb.quarantineAcknowledged}
        canRunBacktest={wb.canRunBacktest}
        hasCompletedRun={wb.runResult !== null}
        onSetEvaluationAsOfInput={wb.setEvaluationAsOfInput}
        onUpdateRunSettings={wb.updateRunSettings}
        onRunBacktest={wb.runBacktest}
      />

      {wb.runResult !== null && (
        <BacktestResultsPanel
          runResult={wb.runResult}
          multiOwnerWarning={multiOwnerNote}
        />
      )}

      <BacktestExportPanel
        importResult={wb.importResult}
        runResult={wb.runResult}
        awaitingEvaluationClock={wb.awaitingEvaluationClock}
        errorMessage={wb.errorMessage}
        onExportJson={wb.exportJson}
        onExportEvaluatedRecordsCsv={wb.exportEvaluatedRecordsCsv}
        onExportImportDiagnosticsCsv={wb.exportImportDiagnosticsCsv}
        onExportIndicatorSummariesCsv={wb.exportIndicatorSummariesCsv}
      />
    </div>
  );
}

export default HistoricalBacktestView;
