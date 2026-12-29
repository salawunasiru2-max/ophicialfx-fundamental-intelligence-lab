import { useEffect, useState } from 'react';
import { Play } from 'lucide-react';
import {
  DEFAULT_BACKTEST_HORIZONS,
  type BacktestWorkbenchRunSettings,
  type BacktestWorkbenchStatus,
  type ParsedEvaluationClockState,
} from '../../../hooks/useBacktestWorkbench';
import type {
  BacktestHorizon,
  BacktestRevisionPolicy,
} from '../../../types/backtest';
import type { BacktestImportResult } from '../../../types/backtestImport';

export interface BacktestRunConfigPanelProps {
  status: BacktestWorkbenchStatus;
  evaluationAsOfInput: string;
  evaluationClock: ParsedEvaluationClockState;
  runSettings: BacktestWorkbenchRunSettings;
  importResult: BacktestImportResult | null;
  awaitingEvaluationClock: boolean;
  requiresReimport: boolean;
  requiresQuarantineAcknowledgement: boolean;
  quarantineAcknowledged: boolean;
  canRunBacktest: boolean;
  hasCompletedRun: boolean;
  onSetEvaluationAsOfInput: (value: string) => void;
  onUpdateRunSettings: (patch: Partial<BacktestWorkbenchRunSettings>) => void;
  onRunBacktest: () => boolean;
}

export function BacktestRunConfigPanel({
  status,
  evaluationAsOfInput,
  evaluationClock,
  runSettings,
  importResult,
  awaitingEvaluationClock,
  requiresReimport,
  requiresQuarantineAcknowledgement,
  quarantineAcknowledged,
  canRunBacktest,
  hasCompletedRun,
  onSetEvaluationAsOfInput,
  onUpdateRunSettings,
  onRunBacktest,
}: BacktestRunConfigPanelProps) {
  const isBusy = status === 'importing' || status === 'running';
  const [minSampleDraft, setMinSampleDraft] = useState(
    String(runSettings.minSampleSize),
  );
  const [minSampleInvalid, setMinSampleInvalid] = useState(false);

  useEffect(() => {
    setMinSampleDraft(String(runSettings.minSampleSize));
    setMinSampleInvalid(false);
  }, [runSettings.minSampleSize]);

  const blockingReasons: string[] = [];
  if (isBusy) {
    blockingReasons.push('An import or backtest operation is currently in progress.');
  }
  if (!evaluationClock.ok) {
    blockingReasons.push(
      evaluationClock.isEmpty
        ? 'Enter an explicit UTC evaluation timestamp (no default clock is used).'
        : 'Provide a valid explicit UTC timestamp (ISO-8601 with Z/±HH:MM or epoch ms).',
    );
  }
  if (!importResult) {
    blockingReasons.push('Import a historical JSON or CSV dataset first.');
  } else if (awaitingEvaluationClock) {
    blockingReasons.push(
      'Re-validate the imported dataset after entering the evaluation timestamp.',
    );
  } else if (importResult.dataset === null) {
    blockingReasons.push(
      'The imported dataset contains fatal errors and cannot be executed.',
    );
  }
  if (requiresReimport && !awaitingEvaluationClock) {
    blockingReasons.push(
      'Re-validate the dataset under the current clock, owner filter, and import settings.',
    );
  }
  if (requiresQuarantineAcknowledgement && !quarantineAcknowledged) {
    blockingReasons.push(
      'Explicitly acknowledge quarantine mode errors in Import Diagnostics.',
    );
  }
  if (runSettings.horizons.length === 0) {
    blockingReasons.push('Select at least one reaction horizon.');
  }
  if (minSampleInvalid || !Number.isInteger(runSettings.minSampleSize) || runSettings.minSampleSize < 1) {
    blockingReasons.push('Minimum sample size must be an integer >= 1.');
  }

  const toggleHorizon = (horizon: BacktestHorizon) => {
    const exists = runSettings.horizons.includes(horizon);
    if (exists) {
      if (runSettings.horizons.length <= 1) {
        return;
      }
      onUpdateRunSettings({
        horizons: runSettings.horizons.filter((h) => h !== horizon),
      });
      return;
    }
    const next = DEFAULT_BACKTEST_HORIZONS.filter(
      (h) => h === horizon || runSettings.horizons.includes(h),
    );
    onUpdateRunSettings({ horizons: next });
  };

  return (
    <section
      aria-labelledby="backtest-run-config-heading"
      className="rounded-lg border border-[#8B929E]/25 bg-[#22262D] p-4 text-[#F2F3F5] sm:p-6"
    >
      <div className="border-b border-[#8B929E]/20 pb-4">
        <p className="text-xs text-[#8B929E]">
          03. Run Configuration
          <span aria-hidden="true"> · </span>
          Anti-lookahead controls
        </p>
        <h2
          id="backtest-run-config-heading"
          className="mt-1 font-display text-lg font-semibold text-[#F2F3F5] sm:text-xl"
        >
          Backtest Run Configuration
        </h2>
      </div>

      <div className="mt-5 space-y-6">
        {/* Explicit Evaluation Timestamp */}
        <div className="space-y-2">
          <label
            htmlFor="backtest-evaluation-clock"
            className="block text-sm font-medium text-[#F2F3F5]"
          >
            Explicit evaluation timestamp (UTC)
          </label>
          <input
            id="backtest-evaluation-clock"
            type="text"
            value={evaluationAsOfInput}
            disabled={isBusy}
            autoComplete="off"
            aria-invalid={!evaluationClock.isEmpty && !evaluationClock.ok}
            aria-describedby="backtest-evaluation-clock-status"
            placeholder="e.g. 2025-05-15T18:00:00Z or 1747332000000"
            onChange={(e) => onSetEvaluationAsOfInput(e.target.value)}
            className="min-h-[44px] w-full rounded-md border border-[#8B929E]/30 bg-[#101216] px-3 font-mono text-sm text-[#F2F3F5] placeholder:font-sans placeholder:text-[#8B929E]/60 focus-visible:outline-2 focus-visible:outline-[#D4AF68] disabled:opacity-50"
          />
          {evaluationClock.ok && evaluationClock.utcMs !== null ? (
            <p
              id="backtest-evaluation-clock-status"
              className="font-mono text-xs text-emerald-300 tabular-nums"
            >
              Valid UTC: {evaluationClock.utcIso} ({evaluationClock.utcMs} ms)
            </p>
          ) : (
            <p
              id="backtest-evaluation-clock-status"
              className={`text-xs ${
                evaluationClock.isEmpty ? 'text-[#8B929E]' : 'text-red-300'
              }`}
            >
              {evaluationClock.errorMessage}
            </p>
          )}
        </div>

        {/* Revision Policy & Minimum Sample Size */}
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium text-[#F2F3F5]">
              Revision policy
            </legend>
            <div className="flex flex-col gap-2 sm:flex-row">
              {(
                [
                  ['initial_release_only', 'Initial release'],
                  ['latest_revision', 'Latest revision'],
                ] as const
              ).map(([policy, label]: readonly [BacktestRevisionPolicy, string]) => (
                <label
                  key={policy}
                  className={`flex min-h-[44px] flex-1 cursor-pointer items-center gap-2 rounded-md border px-3 text-sm transition-colors ${
                    runSettings.revisionPolicy === policy
                      ? 'border-[#D4AF68] bg-[#101216] text-[#F2F3F5]'
                      : 'border-[#8B929E]/25 bg-[#101216]/60 text-[#8B929E] hover:text-[#F2F3F5]'
                  }`}
                >
                  <input
                    type="radio"
                    name="backtest-revision-policy"
                    value={policy}
                    checked={runSettings.revisionPolicy === policy}
                    disabled={isBusy}
                    onChange={() =>
                      onUpdateRunSettings({ revisionPolicy: policy })
                    }
                    className="h-4 w-4 accent-[#D4AF68]"
                  />
                  <span>{label}</span>
                </label>
              ))}
            </div>
          </fieldset>

          <div className="space-y-2">
            <label
              htmlFor="backtest-min-sample-size"
              className="block text-sm font-medium text-[#F2F3F5]"
            >
              Minimum sample size threshold
            </label>
            <input
              id="backtest-min-sample-size"
              type="number"
              min={1}
              step={1}
              value={minSampleDraft}
              disabled={isBusy}
              aria-invalid={minSampleInvalid}
              onChange={(e) => {
                const raw = e.target.value;
                setMinSampleDraft(raw);
                if (raw.trim() === '' || !/^\d+$/.test(raw.trim())) {
                  setMinSampleInvalid(true);
                  return;
                }
                const parsed = Number.parseInt(raw, 10);
                if (Number.isInteger(parsed) && parsed >= 1) {
                  setMinSampleInvalid(false);
                  onUpdateRunSettings({ minSampleSize: parsed });
                } else {
                  setMinSampleInvalid(true);
                }
              }}
              onBlur={() => {
                if (minSampleInvalid) {
                  setMinSampleDraft(String(runSettings.minSampleSize));
                  setMinSampleInvalid(false);
                }
              }}
              className="min-h-[44px] w-full rounded-md border border-[#8B929E]/30 bg-[#101216] px-3 font-mono text-sm text-[#F2F3F5] tabular-nums focus-visible:outline-2 focus-visible:outline-[#D4AF68] disabled:opacity-50"
            />
            <p
              className={`text-xs ${minSampleInvalid ? 'text-red-300' : 'text-[#8B929E]'}`}
            >
              {minSampleInvalid
                ? 'Enter a whole number of at least 1.'
                : 'Sample-size warnings are flagged below this threshold.'}
            </p>
          </div>
        </div>

        {/* Horizons */}
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium text-[#F2F3F5]">
            USD reaction horizons
          </legend>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {DEFAULT_BACKTEST_HORIZONS.map((horizon) => {
              const checked = runSettings.horizons.includes(horizon);
              const isLastSelected = checked && runSettings.horizons.length <= 1;
              return (
                <label
                  key={horizon}
                  className={`flex min-h-[44px] cursor-pointer items-center justify-center gap-2 rounded-md border px-3 font-mono text-sm transition-colors ${
                    checked
                      ? 'border-[#D4AF68] bg-[#101216] text-[#F2F3F5]'
                      : 'border-[#8B929E]/25 bg-[#101216]/60 text-[#8B929E] hover:text-[#F2F3F5]'
                  } ${isLastSelected ? 'opacity-80' : ''}`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={isBusy || isLastSelected}
                    onChange={() => toggleHorizon(horizon)}
                    className="h-4 w-4 accent-[#D4AF68]"
                  />
                  <span>{horizon}</span>
                </label>
              );
            })}
          </div>
        </fieldset>

        {/* Boolean Engine Controls */}
        <div className="grid grid-cols-1 gap-3 border-t border-[#8B929E]/20 pt-4 sm:grid-cols-3">
          <label className="flex min-h-[44px] cursor-pointer items-center gap-2.5 text-sm text-[#F2F3F5]">
            <input
              type="checkbox"
              checked={runSettings.requireProvenance}
              disabled={isBusy}
              onChange={(e) =>
                onUpdateRunSettings({ requireProvenance: e.target.checked })
              }
              className="h-4 w-4 accent-[#D4AF68]"
            />
            <span>Require provenance</span>
          </label>

          <label className="flex min-h-[44px] cursor-pointer items-center gap-2.5 text-sm text-[#F2F3F5]">
            <input
              type="checkbox"
              checked={runSettings.allowScheduledAnchorFallback}
              disabled={isBusy}
              onChange={(e) =>
                onUpdateRunSettings({
                  allowScheduledAnchorFallback: e.target.checked,
                })
              }
              className="h-4 w-4 accent-[#D4AF68]"
            />
            <span>Scheduled-anchor fallback</span>
          </label>

          <label className="flex min-h-[44px] cursor-pointer items-center gap-2.5 text-sm text-[#F2F3F5]">
            <input
              type="checkbox"
              checked={runSettings.includeAllUsdRollup}
              disabled={isBusy}
              onChange={(e) =>
                onUpdateRunSettings({ includeAllUsdRollup: e.target.checked })
              }
              className="h-4 w-4 accent-[#D4AF68]"
            />
            <span>Include ALL_USD rollup</span>
          </label>
        </div>

        {/* Blocking Explanations */}
        {(!canRunBacktest || blockingReasons.length > 0) &&
          blockingReasons.length > 0 && (
          <div
            role="note"
            className="rounded-md border border-[#8B929E]/25 bg-[#101216] p-3 text-xs text-[#8B929E]"
          >
            <p className="font-semibold text-[#F2F3F5]">
              Execution blocked until resolved:
            </p>
            <ul className="mt-1.5 list-disc space-y-1 pl-4">
              {blockingReasons.map((reason) => (
                <li key={reason}>{reason}</li>
              ))}
            </ul>
          </div>
        )}

        {/* Primary Action */}
        <div className="flex flex-col gap-3 border-t border-[#8B929E]/20 pt-5 sm:flex-row sm:items-center sm:justify-between">
          <button
            type="button"
            disabled={!canRunBacktest || blockingReasons.length > 0}
            onClick={() => onRunBacktest()}
            className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-md bg-[#D4AF68] px-6 text-sm font-semibold text-[#101216] transition-opacity hover:opacity-90 whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-[#F2F3F5] disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Play className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>
              {status === 'running' ? 'Running Backtest...' : 'Run Backtest'}
            </span>
          </button>

          {hasCompletedRun && (
            <p className="text-xs text-emerald-300">
              Backtest run finished (unverified historical backtest).
            </p>
          )}
        </div>
      </div>
    </section>
  );
}
