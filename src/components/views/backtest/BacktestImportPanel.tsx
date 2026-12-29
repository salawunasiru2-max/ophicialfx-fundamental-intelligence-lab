import { useRef, useState } from 'react';
import {
  FileJson,
  FileSpreadsheet,
  RotateCcw,
  Upload,
} from 'lucide-react';
import {
  BACKTEST_MAX_CSV_BUNDLE_BYTES,
  BACKTEST_MAX_FILE_BYTES,
  BACKTEST_WARN_FILE_BYTES,
  type BacktestWorkbenchImportSettings,
  type BacktestWorkbenchStatus,
  type CsvBundleFilesInput,
} from '../../../hooks/useBacktestWorkbench';
import type {
  BacktestEasternDstPolicy,
  BacktestImportMode,
  BacktestProvenanceInheritanceMode,
} from '../../../types/backtestImport';

export type BacktestInputFormatMode = 'json' | 'csv';

export interface BacktestImportPanelProps {
  status: BacktestWorkbenchStatus;
  errorMessage: string | null;
  fileSizeWarnings: readonly string[];
  importSettings: BacktestWorkbenchImportSettings;
  hasRetainedSource: boolean;
  requiresReimport: boolean;
  onUpdateImportSettings: (
    patch: Partial<BacktestWorkbenchImportSettings>,
  ) => void;
  onImportJsonFile: (file: File, datasetIdOverride?: string) => Promise<boolean>;
  onImportCsvFiles: (files: CsvBundleFilesInput) => Promise<boolean>;
  onRevalidateImport: () => boolean;
  onReset: () => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KiB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

function formatStatusLabel(status: BacktestWorkbenchStatus): string {
  switch (status) {
    case 'idle':
      return 'Idle — no file imported';
    case 'importing':
      return 'Importing local file(s)...';
    case 'imported':
      return 'Imported in local memory';
    case 'running':
      return 'Running backtest...';
    case 'completed':
      return 'Backtest run completed';
    case 'failed':
      return 'Import or run failed';
  }
}

export function BacktestImportPanel({
  status,
  errorMessage,
  fileSizeWarnings,
  importSettings,
  hasRetainedSource,
  requiresReimport,
  onUpdateImportSettings,
  onImportJsonFile,
  onImportCsvFiles,
  onRevalidateImport,
  onReset,
}: BacktestImportPanelProps) {
  const [formatMode, setFormatMode] = useState<BacktestInputFormatMode>('json');
  const [selectedJsonFile, setSelectedJsonFile] = useState<File | null>(null);
  const [releasesFile, setReleasesFile] = useState<File | null>(null);
  const [forecastsFile, setForecastsFile] = useState<File | null>(null);
  const [marketSnapshotsFile, setMarketSnapshotsFile] = useState<File | null>(
    null,
  );
  const [showProvenanceOptions, setShowProvenanceOptions] = useState(false);

  const jsonInputRef = useRef<HTMLInputElement | null>(null);
  const releasesInputRef = useRef<HTMLInputElement | null>(null);
  const forecastsInputRef = useRef<HTMLInputElement | null>(null);
  const snapshotsInputRef = useRef<HTMLInputElement | null>(null);

  const isBusy = status === 'importing' || status === 'running';

  const selectedCsvCount =
    (releasesFile ? 1 : 0) +
    (forecastsFile ? 1 : 0) +
    (marketSnapshotsFile ? 1 : 0);

  const totalSelectedCsvBytes =
    (releasesFile?.size ?? 0) +
    (forecastsFile?.size ?? 0) +
    (marketSnapshotsFile?.size ?? 0);

  const clearSelectedFiles = () => {
    setSelectedJsonFile(null);
    setReleasesFile(null);
    setForecastsFile(null);
    setMarketSnapshotsFile(null);
    if (jsonInputRef.current) jsonInputRef.current.value = '';
    if (releasesInputRef.current) releasesInputRef.current.value = '';
    if (forecastsInputRef.current) forecastsInputRef.current.value = '';
    if (snapshotsInputRef.current) snapshotsInputRef.current.value = '';
  };

  const handleResetAll = () => {
    clearSelectedFiles();
    onReset();
  };

  const handleImportClick = () => {
    if (formatMode === 'json') {
      if (!selectedJsonFile) {
        return;
      }
      void onImportJsonFile(selectedJsonFile);
      return;
    }
    void onImportCsvFiles({
      datasetId: importSettings.datasetId,
      releasesFile,
      forecastsFile,
      marketSnapshotsFile,
    });
  };

  const handleDatasetProvenanceField = (
    field: 'sourceName' | 'sourceUrl' | 'notes',
    value: string,
  ) => {
    const current = importSettings.datasetProvenance ?? {
      sourceName: '',
      sourceUrl: '',
      notes: '',
    };
    const next = {
      ...current,
      [field]: value,
    };
    const isEmpty =
      next.sourceName.trim() === '' &&
      next.sourceUrl.trim() === '' &&
      (next.notes ?? '').trim() === '';
    onUpdateImportSettings({
      datasetProvenance: isEmpty
        ? null
        : {
            sourceName: next.sourceName,
            sourceUrl: next.sourceUrl,
            notes: next.notes ? next.notes : null,
          },
    });
  };

  const canSubmitImport =
    !isBusy &&
    (formatMode === 'json' ? selectedJsonFile !== null : selectedCsvCount > 0);

  return (
    <section
      aria-labelledby="backtest-import-heading"
      className="rounded-lg border border-[#8B929E]/25 bg-[#22262D] p-4 text-[#F2F3F5] sm:p-6"
    >
      <div className="flex flex-col gap-3 border-b border-[#8B929E]/20 pb-4 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <p className="text-xs text-[#8B929E]">
            01. Local Dataset Import
            <span aria-hidden="true"> · </span>
            Browser memory only
          </p>
          <h2
            id="backtest-import-heading"
            className="mt-1 font-display text-lg font-semibold text-[#F2F3F5] sm:text-xl"
          >
            Dataset Import
          </h2>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs text-[#8B929E]">
          <span>Status:</span>
          <span
            className={
              status === 'failed'
                ? 'font-medium text-red-400'
                : status === 'importing' || status === 'running'
                  ? 'font-medium text-[#D4AF68]'
                  : 'font-medium text-[#F2F3F5]'
            }
          >
            {formatStatusLabel(status)}
          </span>
        </div>
      </div>

      {/* Format Segmented Control */}
      <div className="mt-5 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div
          role="group"
          aria-label="Dataset format"
          className="inline-flex w-full rounded-md border border-[#8B929E]/25 bg-[#101216] p-1 sm:w-auto"
        >
          <button
            type="button"
            disabled={isBusy}
            onClick={() => setFormatMode('json')}
            aria-pressed={formatMode === 'json'}
            className={`inline-flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded px-4 text-sm font-medium transition-colors whitespace-nowrap shrink-0 sm:flex-none ${
              formatMode === 'json'
                ? 'bg-[#D4AF68] text-[#101216]'
                : 'text-[#8B929E] hover:text-[#F2F3F5]'
            } disabled:opacity-50`}
          >
            <FileJson className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>JSON File</span>
          </button>
          <button
            type="button"
            disabled={isBusy}
            onClick={() => setFormatMode('csv')}
            aria-pressed={formatMode === 'csv'}
            className={`inline-flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded px-4 text-sm font-medium transition-colors whitespace-nowrap shrink-0 sm:flex-none ${
              formatMode === 'csv'
                ? 'bg-[#D4AF68] text-[#101216]'
                : 'text-[#8B929E] hover:text-[#F2F3F5]'
            } disabled:opacity-50`}
          >
            <FileSpreadsheet className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>CSV Bundle</span>
          </button>
        </div>

        <p className="font-mono text-xs text-[#8B929E] tabular-nums">
          Limits: {formatBytes(BACKTEST_MAX_FILE_BYTES)}/file ·{' '}
          {formatBytes(BACKTEST_MAX_CSV_BUNDLE_BYTES)} CSV total · warn{' '}
          {formatBytes(BACKTEST_WARN_FILE_BYTES)}
        </p>
      </div>

      {/* File Inputs */}
      <div className="mt-5">
        {formatMode === 'json' ? (
          <div className="space-y-2">
            <label
              htmlFor="backtest-json-file"
              className="block text-sm font-medium text-[#F2F3F5]"
            >
              Historical dataset JSON file
            </label>
            <input
              ref={jsonInputRef}
              id="backtest-json-file"
              type="file"
              accept=".json,application/json"
              disabled={isBusy}
              onChange={(e) => {
                const file = e.target.files?.[0] ?? null;
                setSelectedJsonFile(file);
              }}
              className="block min-h-[44px] w-full rounded-md border border-[#8B929E]/30 bg-[#101216] px-3 py-2 text-sm text-[#F2F3F5] file:mr-3 file:min-h-[32px] file:rounded file:border-0 file:bg-[#22262D] file:px-3 file:py-1 file:text-xs file:font-medium file:text-[#F2F3F5] hover:file:bg-[#D4AF68] hover:file:text-[#101216] focus-visible:outline-2 focus-visible:outline-[#D4AF68] disabled:opacity-50"
            />
            {selectedJsonFile ? (
              <p className="font-mono text-xs text-[#8B929E] tabular-nums">
                Selected: <span className="text-[#F2F3F5]">{selectedJsonFile.name}</span>
                {' · '}
                {formatBytes(selectedJsonFile.size)}
              </p>
            ) : (
              <p className="text-xs text-[#8B929E]">
                No JSON file selected. File size is checked before reading.
              </p>
            )}
          </div>
        ) : (
          <div className="space-y-4">
            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
              <div className="space-y-2">
                <label
                  htmlFor="backtest-csv-releases"
                  className="block text-sm font-medium text-[#F2F3F5]"
                >
                  Releases CSV
                </label>
                <input
                  ref={releasesInputRef}
                  id="backtest-csv-releases"
                  type="file"
                  accept=".csv,text/csv"
                  disabled={isBusy}
                  onChange={(e) => {
                    setReleasesFile(e.target.files?.[0] ?? null);
                  }}
                  className="block min-h-[44px] w-full rounded-md border border-[#8B929E]/30 bg-[#101216] px-3 py-2 text-sm text-[#F2F3F5] file:mr-3 file:min-h-[32px] file:rounded file:border-0 file:bg-[#22262D] file:px-3 file:py-1 file:text-xs file:font-medium file:text-[#F2F3F5] hover:file:bg-[#D4AF68] hover:file:text-[#101216] focus-visible:outline-2 focus-visible:outline-[#D4AF68] disabled:opacity-50"
                />
                <p className="font-mono text-xs text-[#8B929E] tabular-nums">
                  {releasesFile
                    ? `${releasesFile.name} · ${formatBytes(releasesFile.size)}`
                    : 'Not selected'}
                </p>
              </div>

              <div className="space-y-2">
                <label
                  htmlFor="backtest-csv-forecasts"
                  className="block text-sm font-medium text-[#F2F3F5]"
                >
                  Forecasts CSV
                </label>
                <input
                  ref={forecastsInputRef}
                  id="backtest-csv-forecasts"
                  type="file"
                  accept=".csv,text/csv"
                  disabled={isBusy}
                  onChange={(e) => {
                    setForecastsFile(e.target.files?.[0] ?? null);
                  }}
                  className="block min-h-[44px] w-full rounded-md border border-[#8B929E]/30 bg-[#101216] px-3 py-2 text-sm text-[#F2F3F5] file:mr-3 file:min-h-[32px] file:rounded file:border-0 file:bg-[#22262D] file:px-3 file:py-1 file:text-xs file:font-medium file:text-[#F2F3F5] hover:file:bg-[#D4AF68] hover:file:text-[#101216] focus-visible:outline-2 focus-visible:outline-[#D4AF68] disabled:opacity-50"
                />
                <p className="font-mono text-xs text-[#8B929E] tabular-nums">
                  {forecastsFile
                    ? `${forecastsFile.name} · ${formatBytes(forecastsFile.size)}`
                    : 'Not selected'}
                </p>
              </div>

              <div className="space-y-2">
                <label
                  htmlFor="backtest-csv-snapshots"
                  className="block text-sm font-medium text-[#F2F3F5]"
                >
                  Market snapshots CSV
                </label>
                <input
                  ref={snapshotsInputRef}
                  id="backtest-csv-snapshots"
                  type="file"
                  accept=".csv,text/csv"
                  disabled={isBusy}
                  onChange={(e) => {
                    setMarketSnapshotsFile(e.target.files?.[0] ?? null);
                  }}
                  className="block min-h-[44px] w-full rounded-md border border-[#8B929E]/30 bg-[#101216] px-3 py-2 text-sm text-[#F2F3F5] file:mr-3 file:min-h-[32px] file:rounded file:border-0 file:bg-[#22262D] file:px-3 file:py-1 file:text-xs file:font-medium file:text-[#F2F3F5] hover:file:bg-[#D4AF68] hover:file:text-[#101216] focus-visible:outline-2 focus-visible:outline-[#D4AF68] disabled:opacity-50"
                />
                <p className="font-mono text-xs text-[#8B929E] tabular-nums">
                  {marketSnapshotsFile
                    ? `${marketSnapshotsFile.name} · ${formatBytes(marketSnapshotsFile.size)}`
                    : 'Not selected'}
                </p>
              </div>
            </div>

            <p className="font-mono text-xs text-[#8B929E] tabular-nums">
              Selected CSV files: {selectedCsvCount}/3 · Combined size:{' '}
              {formatBytes(totalSelectedCsvBytes)}
            </p>
          </div>
        )}
      </div>

      {/* Import Mode & Dataset ID */}
      <div className="mt-6 grid grid-cols-1 gap-4 border-t border-[#8B929E]/20 pt-5 md:grid-cols-2">
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium text-[#F2F3F5]">
            Import validation mode
          </legend>
          <div className="flex flex-col gap-2 sm:flex-row">
            {(['strict', 'quarantine'] as const).map((mode: BacktestImportMode) => (
              <label
                key={mode}
                className={`flex min-h-[44px] flex-1 cursor-pointer items-center gap-2 rounded-md border px-3 text-sm transition-colors ${
                  importSettings.mode === mode
                    ? 'border-[#D4AF68] bg-[#101216] text-[#F2F3F5]'
                    : 'border-[#8B929E]/25 bg-[#101216]/60 text-[#8B929E] hover:text-[#F2F3F5]'
                }`}
              >
                <input
                  type="radio"
                  name="backtest-import-mode"
                  value={mode}
                  checked={importSettings.mode === mode}
                  disabled={isBusy}
                  onChange={() => onUpdateImportSettings({ mode })}
                  className="h-4 w-4 accent-[#D4AF68]"
                />
                <span className="font-medium capitalize">{mode}</span>
              </label>
            ))}
          </div>
          <p className="text-xs text-[#8B929E]">
            {importSettings.mode === 'strict'
              ? 'Aborts dataset creation on any validation error.'
              : 'Isolates invalid rows and requires explicit acknowledgement before running.'}
          </p>
        </fieldset>

        <div className="space-y-2">
          <label
            htmlFor="backtest-dataset-id"
            className="block text-sm font-medium text-[#F2F3F5]"
          >
            Dataset identifier{' '}
            <span className="font-normal text-[#8B929E]">(optional override)</span>
          </label>
          <input
            id="backtest-dataset-id"
            type="text"
            value={importSettings.datasetId}
            disabled={isBusy}
            placeholder="e.g. nfp_2020_2025_hist"
            onChange={(e) =>
              onUpdateImportSettings({ datasetId: e.target.value })
            }
            className="min-h-[44px] w-full rounded-md border border-[#8B929E]/30 bg-[#101216] px-3 text-sm text-[#F2F3F5] placeholder:text-[#8B929E]/60 focus-visible:outline-2 focus-visible:outline-[#D4AF68] disabled:opacity-50"
          />
          <p className="text-xs text-[#8B929E]">
            Used for CSV bundles or to override the JSON envelope datasetId.
          </p>
        </div>
      </div>

      {/* Provenance & Parser Settings */}
      <div className="mt-5 border-t border-[#8B929E]/20 pt-4">
        <button
          type="button"
          onClick={() => setShowProvenanceOptions((prev) => !prev)}
          aria-expanded={showProvenanceOptions}
          aria-controls="backtest-provenance-options"
          className="inline-flex min-h-[44px] items-center text-sm font-medium text-[#D4AF68] hover:underline focus-visible:outline-2 focus-visible:outline-[#D4AF68]"
        >
          {showProvenanceOptions
            ? 'Hide provenance and parsing settings'
            : 'Show provenance and parsing settings'}
        </button>

        {showProvenanceOptions && (
          <div id="backtest-provenance-options" className="mt-3 space-y-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="flex min-h-[44px] cursor-pointer items-center gap-2.5 text-sm text-[#F2F3F5]">
                <input
                  type="checkbox"
                  checked={importSettings.requireProvenance}
                  disabled={isBusy}
                  onChange={(e) =>
                    onUpdateImportSettings({
                      requireProvenance: e.target.checked,
                    })
                  }
                  className="h-4 w-4 accent-[#D4AF68]"
                />
                <span>Require source provenance</span>
              </label>

              <label className="flex min-h-[44px] cursor-pointer items-center gap-2.5 text-sm text-[#F2F3F5]">
                <input
                  type="checkbox"
                  checked={importSettings.requireSourcePublishedUtc}
                  disabled={isBusy}
                  onChange={(e) =>
                    onUpdateImportSettings({
                      requireSourcePublishedUtc: e.target.checked,
                    })
                  }
                  className="h-4 w-4 accent-[#D4AF68]"
                />
                <span>Require explicit source publication UTC</span>
              </label>

              <label className="flex min-h-[44px] cursor-pointer items-center gap-2.5 text-sm text-[#F2F3F5]">
                <input
                  type="checkbox"
                  checked={importSettings.strictUnitLabelCheck}
                  disabled={isBusy}
                  onChange={(e) =>
                    onUpdateImportSettings({
                      strictUnitLabelCheck: e.target.checked,
                    })
                  }
                  className="h-4 w-4 accent-[#D4AF68]"
                />
                <span>Strict canonical unit-label check</span>
              </label>

              <label className="flex min-h-[44px] cursor-pointer items-center gap-2.5 text-sm text-[#F2F3F5]">
                <input
                  type="checkbox"
                  checked={importSettings.rejectProbableEpochSeconds}
                  disabled={isBusy}
                  onChange={(e) =>
                    onUpdateImportSettings({
                      rejectProbableEpochSeconds: e.target.checked,
                    })
                  }
                  className="h-4 w-4 accent-[#D4AF68]"
                />
                <span>Reject probable epoch-seconds</span>
              </label>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label
                  htmlFor="backtest-provenance-inheritance"
                  className="block text-sm font-medium text-[#F2F3F5]"
                >
                  Provenance inheritance
                </label>
                <select
                  id="backtest-provenance-inheritance"
                  value={importSettings.provenanceInheritance}
                  disabled={isBusy}
                  onChange={(e) =>
                    onUpdateImportSettings({
                      provenanceInheritance: e.target
                        .value as BacktestProvenanceInheritanceMode,
                    })
                  }
                  className="min-h-[44px] w-full rounded-md border border-[#8B929E]/30 bg-[#101216] px-3 text-sm text-[#F2F3F5] focus-visible:outline-2 focus-visible:outline-[#D4AF68] disabled:opacity-50"
                >
                  <option value="record_only">Record-level only (default)</option>
                  <option value="allow_dataset_fallback">
                    Allow dataset-level fallback
                  </option>
                </select>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="backtest-dst-policy"
                  className="block text-sm font-medium text-[#F2F3F5]"
                >
                  Eastern DST ambiguity policy
                </label>
                <select
                  id="backtest-dst-policy"
                  value={importSettings.easternDstPolicy}
                  disabled={isBusy}
                  onChange={(e) =>
                    onUpdateImportSettings({
                      easternDstPolicy: e.target
                        .value as BacktestEasternDstPolicy,
                    })
                  }
                  className="min-h-[44px] w-full rounded-md border border-[#8B929E]/30 bg-[#101216] px-3 text-sm text-[#F2F3F5] focus-visible:outline-2 focus-visible:outline-[#D4AF68] disabled:opacity-50"
                >
                  <option value="reject">Reject ambiguous DST times</option>
                  <option value="prefer_edt">Prefer EDT</option>
                  <option value="prefer_est">Prefer EST</option>
                </select>
              </div>
            </div>

            {importSettings.provenanceInheritance ===
              'allow_dataset_fallback' && (
              <div className="grid grid-cols-1 gap-4 pt-1 md:grid-cols-3">
                <div className="space-y-1.5">
                  <label
                    htmlFor="backtest-prov-source-name"
                    className="block text-xs font-medium text-[#F2F3F5]"
                  >
                    Dataset source name
                  </label>
                  <input
                    id="backtest-prov-source-name"
                    type="text"
                    value={importSettings.datasetProvenance?.sourceName ?? ''}
                    disabled={isBusy}
                    placeholder="e.g. BLS Archive"
                    onChange={(e) =>
                      handleDatasetProvenanceField('sourceName', e.target.value)
                    }
                    className="min-h-[44px] w-full rounded-md border border-[#8B929E]/30 bg-[#101216] px-3 text-sm text-[#F2F3F5] placeholder:text-[#8B929E]/60 focus-visible:outline-2 focus-visible:outline-[#D4AF68] disabled:opacity-50"
                  />
                </div>
                <div className="space-y-1.5">
                  <label
                    htmlFor="backtest-prov-source-url"
                    className="block text-xs font-medium text-[#F2F3F5]"
                  >
                    Dataset source URL
                  </label>
                  <input
                    id="backtest-prov-source-url"
                    type="url"
                    value={importSettings.datasetProvenance?.sourceUrl ?? ''}
                    disabled={isBusy}
                    placeholder="https://example.org/source"
                    onChange={(e) =>
                      handleDatasetProvenanceField('sourceUrl', e.target.value)
                    }
                    className="min-h-[44px] w-full rounded-md border border-[#8B929E]/30 bg-[#101216] px-3 text-sm text-[#F2F3F5] placeholder:text-[#8B929E]/60 focus-visible:outline-2 focus-visible:outline-[#D4AF68] disabled:opacity-50"
                  />
                </div>
                <div className="space-y-1.5">
                  <label
                    htmlFor="backtest-prov-notes"
                    className="block text-xs font-medium text-[#F2F3F5]"
                  >
                    Provenance notes
                  </label>
                  <input
                    id="backtest-prov-notes"
                    type="text"
                    value={importSettings.datasetProvenance?.notes ?? ''}
                    disabled={isBusy}
                    placeholder="Optional notes"
                    onChange={(e) =>
                      handleDatasetProvenanceField('notes', e.target.value)
                    }
                    className="min-h-[44px] w-full rounded-md border border-[#8B929E]/30 bg-[#101216] px-3 text-sm text-[#F2F3F5] placeholder:text-[#8B929E]/60 focus-visible:outline-2 focus-visible:outline-[#D4AF68] disabled:opacity-50"
                  />
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Warnings & Errors */}
      {fileSizeWarnings.length > 0 && (
        <div
          role="status"
          className="mt-4 space-y-1 rounded-md border border-[#D4AF68]/40 bg-[#101216] px-3 py-2.5 text-xs text-[#D4AF68]"
        >
          {fileSizeWarnings.map((warning) => (
            <p key={warning}>{warning}</p>
          ))}
        </div>
      )}

      {errorMessage && (
        <div
          role="alert"
          className="mt-4 rounded-md border border-red-500/40 bg-[#101216] px-3 py-2.5 text-sm text-red-300"
        >
          {errorMessage}
        </div>
      )}

      {/* Actions */}
      <div className="mt-6 flex flex-col gap-2.5 border-t border-[#8B929E]/20 pt-5 sm:flex-row sm:items-center">
        <button
          type="button"
          onClick={handleImportClick}
          disabled={!canSubmitImport}
          className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-md bg-[#D4AF68] px-5 text-sm font-semibold text-[#101216] transition-opacity hover:opacity-90 whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-[#F2F3F5] disabled:cursor-not-allowed disabled:opacity-40"
        >
          <Upload className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>
            {status === 'importing'
              ? 'Importing...'
              : formatMode === 'json'
                ? 'Import JSON'
                : 'Import CSV Bundle'}
          </span>
        </button>

        {hasRetainedSource && requiresReimport && (
          <button
            type="button"
            disabled={isBusy}
            onClick={() => onRevalidateImport()}
            className="inline-flex min-h-[44px] items-center justify-center rounded-md border border-[#D4AF68]/60 bg-[#101216] px-4 text-sm font-medium text-[#D4AF68] transition-colors hover:bg-[#D4AF68]/10 whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-[#D4AF68] disabled:opacity-40"
          >
            Re-validate Imported Data
          </button>
        )}

        <button
          type="button"
          onClick={handleResetAll}
          className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-md border border-[#8B929E]/30 bg-transparent px-4 text-sm font-medium text-[#8B929E] transition-colors hover:text-[#F2F3F5] whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-[#D4AF68] sm:ml-auto"
        >
          <RotateCcw className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>Clear & Reset</span>
        </button>
      </div>
    </section>
  );
}
