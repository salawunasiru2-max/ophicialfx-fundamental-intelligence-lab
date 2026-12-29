// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BacktestImportPanel } from '../backtest/BacktestImportPanel';
import { BacktestDiagnosticsPanel } from '../backtest/BacktestDiagnosticsPanel';
import { BacktestRunConfigPanel } from '../backtest/BacktestRunConfigPanel';
import {
  DEFAULT_BACKTEST_HORIZONS,
  useBacktestWorkbench,
  type BacktestWorkbenchImportSettings,
  type BacktestWorkbenchRunSettings,
  type ParsedEvaluationClockState,
  type PreClockInspectionSummary,
} from '../../../hooks/useBacktestWorkbench';
import {
  DEFAULT_BACKTEST_IMPORT_LIMITS,
  type BacktestImportResult,
} from '../../../types/backtestImport';

afterEach(() => {
  cleanup();
});

const BASE_IMPORT_SETTINGS: BacktestWorkbenchImportSettings = {
  mode: 'strict',
  datasetId: '',
  requireProvenance: true,
  requireSourcePublishedUtc: false,
  provenanceInheritance: 'record_only',
  datasetProvenance: null,
  strictUnitLabelCheck: false,
  rejectProbableEpochSeconds: true,
  easternDstPolicy: 'reject',
};

const BASE_RUN_SETTINGS: BacktestWorkbenchRunSettings = {
  revisionPolicy: 'initial_release_only',
  horizons: [...DEFAULT_BACKTEST_HORIZONS],
  requireProvenance: true,
  allowScheduledAnchorFallback: false,
  minSampleSize: 10,
  includeAllUsdRollup: true,
};

const EMPTY_CLOCK: ParsedEvaluationClockState = {
  raw: '',
  isEmpty: true,
  ok: false,
  utcMs: null,
  utcIso: null,
  errorMessage:
    'Enter an explicit UTC evaluation timestamp (ISO-8601 with Z/±HH:MM or epoch ms).',
};

const INVALID_CLOCK: ParsedEvaluationClockState = {
  raw: '2025-05-15 18:00:00',
  isEmpty: false,
  ok: false,
  utcMs: null,
  utcIso: null,
  errorMessage: 'Timestamp must include explicit UTC offset (Z or ±HH:MM).',
};

const VALID_CLOCK_MS = Date.UTC(2025, 4, 15, 18, 0, 0);
const VALID_CLOCK: ParsedEvaluationClockState = {
  raw: '2025-05-15T18:00:00Z',
  isEmpty: false,
  ok: true,
  utcMs: VALID_CLOCK_MS,
  utcIso: '2025-05-15T18:00:00.000Z',
  errorMessage: null,
};

function makeImportResult(
  overrides: Partial<BacktestImportResult> = {},
): BacktestImportResult {
  const base: BacktestImportResult = {
    runType: 'historical_backtest',
    verificationTag: 'unverified_historical_backtest',
    mode: 'quarantine',
    ok: false,
    dataset: {
      datasetId: 'nfp_hist_test',
      releases: [],
      forecasts: [],
      marketSnapshots: [],
    },
    report: {
      runType: 'historical_backtest',
      verificationTag: 'unverified_historical_backtest',
      mode: 'quarantine',
      evaluationAsOfUtcMs: VALID_CLOCK_MS,
      provenance: {
        datasetId: 'nfp_hist_test',
        format: 'json',
        schemaVersion: '1.0',
        datasetSourceName: 'BLS Archive',
        datasetSourceUrl: 'https://www.bls.gov/ces/',
        datasetNotes: null,
        inheritanceMode: 'record_only',
        recordsUsingInheritedProvenance: 0,
        contentFingerprint: 'fnv1a:deadbeef',
        inputByteLength: 2048,
      },
      counts: {
        releases: {
          totalInput: 3,
          accepted: 2,
          rejected: 1,
          exactDuplicates: 0,
          conflictingDuplicates: 0,
          incomplete: 1,
          filteredOutByOwner: 0,
          firstReleaseCount: 2,
          revisedCount: 0,
          unknownVintageCount: 1,
          orphanRevisionCount: 0,
          missingActualCount: 0,
          missingPreviousPeriodCount: 1,
          missingConsensusCount: 1,
          missingSourcePublishedCount: 0,
          scheduledCount: 0,
        },
        forecasts: {
          totalInput: 3,
          accepted: 2,
          rejected: 0,
          exactDuplicates: 1,
          conflictingDuplicates: 0,
          incomplete: 0,
          filteredOutByOwner: 0,
          missingPointAndRangeCount: 0,
          pointForecastCount: 2,
          rangeForecastCount: 0,
        },
        marketSnapshots: {
          totalInput: 2,
          accepted: 2,
          rejected: 0,
          exactDuplicates: 0,
          conflictingDuplicates: 0,
          incomplete: 0,
          filteredOutByOwner: 0,
          missingReleasePriceCount: 0,
          missingHorizonPriceCount: 1,
          missingCollectedAtCount: 0,
        },
        totals: {
          totalInput: 8,
          accepted: 6,
          rejected: 1,
          exactDuplicates: 1,
          conflictingDuplicates: 1,
          incomplete: 1,
          filteredOutByOwner: 0,
        },
      },
      multiOwner: {
        distinctOwnersInInput: ['analyst-alpha', 'analyst-beta'],
        distinctOwnersAccepted: ['analyst-alpha', 'analyst-beta'],
        isMultiOwnerInput: true,
        isMultiOwnerAccepted: true,
        aggregationNote:
          'Multiple forecast owners are present; metrics will aggregate across owners unless filtered.',
        ownerFilter: {
          applied: false,
          requestedOwners: [],
          matchedOwners: ['analyst-alpha', 'analyst-beta'],
          excludedOwners: [],
          filteredOutForecastCount: 0,
          filteredOutUnreferencedReleaseCount: 0,
          filteredOutUnreferencedSnapshotCount: 0,
        },
      },
      instruments: {
        usdIndexCount: 1,
        fxDirectCount: 1,
        fxInverseCount: 0,
        distinctSymbols: ['DXY', 'USDJPY'],
        bySymbol: [
          {
            symbol: 'DXY',
            instrumentKind: 'usd_index',
            quoteConvention: 'usd_strengthens_with_price',
          },
          {
            symbol: 'USDJPY',
            instrumentKind: 'fx_pair_direct',
            quoteConvention: 'usd_strengthens_with_price',
          },
        ],
      },
      appliedLimits: { ...DEFAULT_BACKTEST_IMPORT_LIMITS },
      duplicates: {
        totalCount: 2,
        truncated: true,
        maxRetained: 1,
        entries: [
          {
            kind: 'conflicting',
            entityType: 'forecast',
            dedupKey: 'fc-dup-1',
            primaryRowOrPath: 'forecasts[0]',
            duplicateRowOrPath: 'forecasts[2]',
            fieldDiffs: [
              {
                field: 'forecastValue',
                firstValue: '180',
                conflictingValue: '210',
              },
            ],
            bothRecordsExcluded: true,
          },
        ],
      },
      errors: {
        totalCount: 1,
        truncated: false,
        maxRetained: 500,
        entries: [
          {
            code: 'INVALID_PRICE',
            entityType: 'market_snapshot',
            entityId: 'snap-bad',
            rowOrPath: 'marketSnapshots[1].priceAt15m',
            field: 'priceAt15m',
            message: 'Price must be a finite positive number.',
          },
        ],
      },
      warnings: {
        totalCount: 1,
        truncated: false,
        maxRetained: 500,
        entries: [
          {
            code: 'HTTP_PROVENANCE_URL',
            entityType: 'release',
            entityId: 'rel-1',
            rowOrPath: 'releases[0].sourceUrl',
            field: 'sourceUrl',
            message: 'Source URL uses http:// instead of https://.',
          },
        ],
      },
    },
  };
  return { ...base, ...overrides };
}

const PRE_CLOCK_SUMMARY: PreClockInspectionSummary = {
  format: 'json',
  ok: true,
  datasetId: 'unclocked_preview_ds',
  schemaVersion: '1.0',
  contentFingerprint: 'fnv1a:cafe1234',
  byteLength: 1024,
  counts: {
    releases: 2,
    forecasts: 3,
    marketSnapshots: 2,
  },
  distinctOwners: ['analyst-alpha'],
  errors: [],
  warnings: [],
};

function makeValidJsonPayload(ownerId = 'analyst-alpha'): string {
  return JSON.stringify({
    schemaVersion: '1.0',
    datasetId: 'nfp_local_integration',
    provenance: {
      sourceName: 'BLS Archive',
      sourceUrl: 'https://www.bls.gov/ces/',
      notes: 'Integration fixture',
    },
    releases: [
      {
        releaseId: 'rel-nfp-2025-04',
        indicatorId: 'usd-nfp',
        indicatorCode: 'NFP',
        referencePeriod: '2025-04',
        scheduledReleaseUtc: '2025-05-02T12:30:00Z',
        sourcePublishedUtc: '2025-05-02T12:30:05Z',
        actualValue: 177,
        previousPeriodValue: 185,
        consensusValue: 138,
        unitLabel: 'Thousands of Jobs (MoM)',
        releaseStatus: 'released',
        revision: {
          revisionNumber: 0,
          vintageStatus: 'first_release',
          revisedFromValue: null,
          sourcePublishedUtc: '2025-05-02T12:30:05Z',
          sourceName: 'BLS Archive',
          sourceUrl: 'https://www.bls.gov/ces/',
        },
        sourceName: 'BLS Archive',
        sourceUrl: 'https://www.bls.gov/ces/',
      },
    ],
    forecasts: [
      {
        forecastId: 'fc-nfp-2025-04',
        ownerId,
        indicatorId: 'usd-nfp',
        releaseId: 'rel-nfp-2025-04',
        referencePeriod: '2025-04',
        submittedAtUtc: '2025-05-01T15:00:00Z',
        informationCutoffUtc: '2025-05-01T14:00:00Z',
        forecastValue: 160,
        forecastRangeLow: 150,
        forecastRangeHigh: 175,
        usdDirectionPrediction: 'bullish',
        usdPairScope: 'DXY',
        sourceNote: 'Pre-release note',
      },
    ],
    marketSnapshots: [
      {
        snapshotId: 'snap-nfp-2025-04',
        releaseId: 'rel-nfp-2025-04',
        indicatorId: 'usd-nfp',
        pairSymbol: 'DXY',
        releaseTimestampUtc: '2025-05-02T12:30:05Z',
        collectedAtUtc: '2025-05-02T17:00:00Z',
        sourceName: 'Archive Feed',
        sourceUrl: 'https://example.org/prices',
        priceAtRelease: 100.0,
        priceAt15m: 100.3,
        priceAt30m: 100.4,
        priceAt1h: 100.5,
        priceAt4h: 100.6,
      },
    ],
  });
}

describe('BacktestImportPanel', () => {
  it('supports JSON selection, displays size, and triggers onImportJsonFile', async () => {
    const user = userEvent.setup();
    const onImportJsonFile = vi.fn().mockResolvedValue(true);

    render(
      <BacktestImportPanel
        status="idle"
        errorMessage={null}
        fileSizeWarnings={[]}
        importSettings={BASE_IMPORT_SETTINGS}
        hasRetainedSource={false}
        requiresReimport={false}
        onUpdateImportSettings={vi.fn()}
        onImportJsonFile={onImportJsonFile}
        onImportCsvFiles={vi.fn()}
        onRevalidateImport={vi.fn()}
        onReset={vi.fn()}
      />,
    );

    const importBtn = screen.getByRole('button', { name: 'Import JSON' });
    expect(importBtn).toBeDisabled();
    expect(importBtn).toHaveClass('min-h-[44px]');

    const jsonInput = screen.getByLabelText('Historical dataset JSON file');
    const jsonFile = new File(['{}'], 'sample_backtest.json', {
      type: 'application/json',
    });
    await user.upload(jsonInput, jsonFile);

    expect(screen.getByText(/sample_backtest\.json/)).toBeInTheDocument();
    expect(screen.getByText(/2 B/)).toBeInTheDocument();
    expect(importBtn).toBeEnabled();

    await user.click(importBtn);
    expect(onImportJsonFile).toHaveBeenCalledTimes(1);
    expect(onImportJsonFile).toHaveBeenCalledWith(jsonFile);
  });

  it('supports 3-file CSV bundle selection and triggers onImportCsvFiles', async () => {
    const user = userEvent.setup();
    const onImportCsvFiles = vi.fn().mockResolvedValue(true);

    render(
      <BacktestImportPanel
        status="idle"
        errorMessage={null}
        fileSizeWarnings={[]}
        importSettings={{ ...BASE_IMPORT_SETTINGS, datasetId: 'csv_bundle_1' }}
        hasRetainedSource={false}
        requiresReimport={false}
        onUpdateImportSettings={vi.fn()}
        onImportJsonFile={vi.fn()}
        onImportCsvFiles={onImportCsvFiles}
        onRevalidateImport={vi.fn()}
        onReset={vi.fn()}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'CSV Bundle' }));

    const relFile = new File(['a,b'], 'releases.csv', { type: 'text/csv' });
    const fcFile = new File(['c,d,e'], 'forecasts.csv', { type: 'text/csv' });
    const snapFile = new File(['f,g,h,i'], 'snapshots.csv', { type: 'text/csv' });

    await user.upload(screen.getByLabelText('Releases CSV'), relFile);
    await user.upload(screen.getByLabelText('Forecasts CSV'), fcFile);
    await user.upload(screen.getByLabelText('Market snapshots CSV'), snapFile);

    expect(screen.getByText(/releases\.csv · 3 B/)).toBeInTheDocument();
    expect(screen.getByText(/forecasts\.csv · 5 B/)).toBeInTheDocument();
    expect(screen.getByText(/snapshots\.csv · 7 B/)).toBeInTheDocument();
    expect(
      screen.getByText(/Selected CSV files: 3\/3 · Combined size: 15 B/),
    ).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Import CSV Bundle' }));
    expect(onImportCsvFiles).toHaveBeenCalledWith({
      datasetId: 'csv_bundle_1',
      releasesFile: relFile,
      forecastsFile: fcFile,
      marketSnapshotsFile: snapFile,
    });
  });

  it('handles mode toggles, provenance drawer, warnings/errors, revalidate, and reset', async () => {
    const user = userEvent.setup();
    const onUpdateImportSettings = vi.fn();
    const onRevalidateImport = vi.fn().mockReturnValue(true);
    const onReset = vi.fn();

    const { rerender } = render(
      <BacktestImportPanel
        status="failed"
        errorMessage="File exceeds 10 MiB limit."
        fileSizeWarnings={['Large file detected (2.40 MiB).']}
        importSettings={BASE_IMPORT_SETTINGS}
        hasRetainedSource={true}
        requiresReimport={true}
        onUpdateImportSettings={onUpdateImportSettings}
        onImportJsonFile={vi.fn()}
        onImportCsvFiles={vi.fn()}
        onRevalidateImport={onRevalidateImport}
        onReset={onReset}
      />,
    );

    expect(screen.getByRole('alert')).toHaveTextContent(
      'File exceeds 10 MiB limit.',
    );
    expect(screen.getByRole('status')).toHaveTextContent(
      'Large file detected (2.40 MiB).',
    );

    await user.click(screen.getByRole('radio', { name: /quarantine/i }));
    expect(onUpdateImportSettings).toHaveBeenCalledWith({ mode: 'quarantine' });

    await user.click(
      screen.getByRole('button', {
        name: 'Show provenance and parsing settings',
      }),
    );
    await user.click(screen.getByLabelText('Require source provenance'));
    expect(onUpdateImportSettings).toHaveBeenCalledWith({
      requireProvenance: false,
    });

    await user.selectOptions(
      screen.getByLabelText('Provenance inheritance'),
      'allow_dataset_fallback',
    );
    expect(onUpdateImportSettings).toHaveBeenCalledWith({
      provenanceInheritance: 'allow_dataset_fallback',
    });

    rerender(
      <BacktestImportPanel
        status="imported"
        errorMessage={null}
        fileSizeWarnings={[]}
        importSettings={{
          ...BASE_IMPORT_SETTINGS,
          provenanceInheritance: 'allow_dataset_fallback',
        }}
        hasRetainedSource={true}
        requiresReimport={true}
        onUpdateImportSettings={onUpdateImportSettings}
        onImportJsonFile={vi.fn()}
        onImportCsvFiles={vi.fn()}
        onRevalidateImport={onRevalidateImport}
        onReset={onReset}
      />,
    );

    expect(screen.getByLabelText('Dataset source name')).toBeInTheDocument();
    expect(screen.getByLabelText('Dataset source URL')).toBeInTheDocument();
    expect(screen.getByLabelText('Provenance notes')).toBeInTheDocument();

    await user.click(
      screen.getByRole('button', { name: 'Re-validate Imported Data' }),
    );
    expect(onRevalidateImport).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: 'Clear & Reset' }));
    expect(onReset).toHaveBeenCalledTimes(1);
  });
});

describe('BacktestDiagnosticsPanel', () => {
  it('renders empty state when no dataset is imported', () => {
    render(
      <BacktestDiagnosticsPanel
        status="idle"
        evaluationClock={EMPTY_CLOCK}
        awaitingEvaluationClock={false}
        requiresReimport={false}
        preClockInspection={null}
        importResult={null}
        ownerFilter={null}
        requiresQuarantineAcknowledgement={false}
        quarantineAcknowledged={false}
        onApplyOwnerFilter={vi.fn()}
        onSetQuarantineAcknowledged={vi.fn()}
      />,
    );

    expect(
      screen.getByText(/Import a local JSON file or CSV bundle above/i),
    ).toBeInTheDocument();
  });

  it('shows prominent AWAITING EVALUATION CLOCK notice for unclocked imports', () => {
    render(
      <BacktestDiagnosticsPanel
        status="imported"
        evaluationClock={EMPTY_CLOCK}
        awaitingEvaluationClock={true}
        requiresReimport={false}
        preClockInspection={PRE_CLOCK_SUMMARY}
        importResult={null}
        ownerFilter={null}
        requiresQuarantineAcknowledgement={false}
        quarantineAcknowledged={false}
        onApplyOwnerFilter={vi.fn()}
        onSetQuarantineAcknowledged={vi.fn()}
      />,
    );

    expect(
      screen.getByRole('heading', { name: 'AWAITING EVALUATION CLOCK' }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Structural inspection is available/i),
    ).toBeInTheDocument();
    expect(screen.getByText(/Structural inspection only/i)).toBeInTheDocument();
    expect(screen.getByText(/unclocked_preview_ds/)).toBeInTheDocument();
    expect(screen.getByText('analyst-alpha')).toBeInTheDocument();
    expect(screen.queryByText(/Validated \(/)).not.toBeInTheDocument();
  });

  it('renders full counts, owner filter, DXY identification, tabbed diagnostics, truncation, and quarantine ack', async () => {
    const user = userEvent.setup();
    const onApplyOwnerFilter = vi.fn().mockReturnValue(true);
    const onSetQuarantineAcknowledged = vi.fn();
    const result = makeImportResult();

    render(
      <BacktestDiagnosticsPanel
        status="imported"
        evaluationClock={VALID_CLOCK}
        awaitingEvaluationClock={false}
        requiresReimport={false}
        preClockInspection={null}
        importResult={result}
        ownerFilter={null}
        requiresQuarantineAcknowledgement={true}
        quarantineAcknowledged={false}
        onApplyOwnerFilter={onApplyOwnerFilter}
        onSetQuarantineAcknowledged={onSetQuarantineAcknowledged}
      />,
    );

    expect(screen.getByText('Validated (quarantine)')).toBeInTheDocument();
    expect(screen.getByText(/Missing previous: 1/)).toBeInTheDocument();
    expect(screen.getByText(/Missing consensus: 1/)).toBeInTheDocument();
    expect(screen.getByText(/Missing horizon prices: 1/)).toBeInTheDocument();
    expect(screen.getByText(/Multi-owner dataset warning/i)).toBeInTheDocument();
    expect(
      screen.getByText(/DXY identified \(USD strengthens with price\)/i),
    ).toBeInTheDocument();

    const ownerSelect = screen.getByLabelText('Filter to single owner');
    expect(ownerSelect).toHaveClass('min-h-[44px]');
    await user.selectOptions(ownerSelect, 'analyst-alpha');
    expect(onApplyOwnerFilter).toHaveBeenCalledWith('analyst-alpha');

    // Errors tab active by default
    expect(screen.getByText('INVALID_PRICE')).toBeInTheDocument();

    // Warnings tab
    await user.click(screen.getByRole('tab', { name: 'Warnings (1)' }));
    expect(screen.getByText('HTTP_PROVENANCE_URL')).toBeInTheDocument();

    // Duplicates tab with truncation notice
    await user.click(screen.getByRole('tab', { name: 'Duplicates (2)' }));
    expect(
      screen.getByText(
        /Showing first 1 of 2 emitted entries \(max 1 retained\)\./,
      ),
    ).toBeInTheDocument();
    expect(screen.getByText('DUPLICATE_CONFLICT')).toBeInTheDocument();
    expect(screen.getByText(/\(both excluded\)/)).toBeInTheDocument();

    // Quarantine acknowledgement checkbox
    const ackCheckbox = screen.getByRole('checkbox', {
      name: /I acknowledge that this quarantine import contains/i,
    });
    expect(ackCheckbox).not.toBeChecked();
    await user.click(ackCheckbox);
    expect(onSetQuarantineAcknowledged).toHaveBeenCalledWith(true);
  });
});

describe('BacktestRunConfigPanel', () => {
  it('shows empty and invalid clock states and blocks execution with reasons', async () => {
    const user = userEvent.setup();
    const onSetEvaluationAsOfInput = vi.fn();

    const { rerender } = render(
      <BacktestRunConfigPanel
        status="idle"
        evaluationAsOfInput=""
        evaluationClock={EMPTY_CLOCK}
        runSettings={BASE_RUN_SETTINGS}
        importResult={null}
        awaitingEvaluationClock={false}
        requiresReimport={false}
        requiresQuarantineAcknowledgement={false}
        quarantineAcknowledged={false}
        canRunBacktest={false}
        hasCompletedRun={false}
        onSetEvaluationAsOfInput={onSetEvaluationAsOfInput}
        onUpdateRunSettings={vi.fn()}
        onRunBacktest={vi.fn()}
      />,
    );

    const runBtn = screen.getByRole('button', { name: 'Run Backtest' });
    expect(runBtn).toBeDisabled();
    expect(runBtn).toHaveClass('min-h-[44px]');
    const blockingNote = screen.getByRole('note');
    expect(
      within(blockingNote).getByText(
        /Enter an explicit UTC evaluation timestamp/i,
      ),
    ).toBeInTheDocument();
    expect(
      within(blockingNote).getByText(
        /Import a historical JSON or CSV dataset first/i,
      ),
    ).toBeInTheDocument();

    const clockInput = screen.getByLabelText(
      'Explicit evaluation timestamp (UTC)',
    );
    await user.type(clockInput, '2025');
    expect(onSetEvaluationAsOfInput).toHaveBeenCalled();

    rerender(
      <BacktestRunConfigPanel
        status="imported"
        evaluationAsOfInput="2025-05-15 18:00:00"
        evaluationClock={INVALID_CLOCK}
        runSettings={BASE_RUN_SETTINGS}
        importResult={makeImportResult()}
        awaitingEvaluationClock={false}
        requiresReimport={true}
        requiresQuarantineAcknowledgement={true}
        quarantineAcknowledged={false}
        canRunBacktest={false}
        hasCompletedRun={false}
        onSetEvaluationAsOfInput={onSetEvaluationAsOfInput}
        onUpdateRunSettings={vi.fn()}
        onRunBacktest={vi.fn()}
      />,
    );

    expect(
      screen.getByText(/Timestamp must include explicit UTC offset/i),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Explicitly acknowledge quarantine mode errors/i),
    ).toBeInTheDocument();
    expect(runBtn).toBeDisabled();
  });

  it('allows configuring run settings, enforces at least one horizon, and executes when ready', async () => {
    const user = userEvent.setup();
    const onUpdateRunSettings = vi.fn();
    const onRunBacktest = vi.fn().mockReturnValue(true);

    const { rerender } = render(
      <BacktestRunConfigPanel
        status="imported"
        evaluationAsOfInput="2025-05-15T18:00:00Z"
        evaluationClock={VALID_CLOCK}
        runSettings={BASE_RUN_SETTINGS}
        importResult={makeImportResult({ mode: 'strict', ok: true })}
        awaitingEvaluationClock={false}
        requiresReimport={false}
        requiresQuarantineAcknowledgement={false}
        quarantineAcknowledged={false}
        canRunBacktest={true}
        hasCompletedRun={false}
        onSetEvaluationAsOfInput={vi.fn()}
        onUpdateRunSettings={onUpdateRunSettings}
        onRunBacktest={onRunBacktest}
      />,
    );

    expect(
      screen.getByText(
        `Valid UTC: 2025-05-15T18:00:00.000Z (${VALID_CLOCK_MS} ms)`,
      ),
    ).toBeInTheDocument();

    await user.click(screen.getByRole('radio', { name: 'Latest revision' }));
    expect(onUpdateRunSettings).toHaveBeenCalledWith({
      revisionPolicy: 'latest_revision',
    });

    await user.click(screen.getByLabelText('4h'));
    expect(onUpdateRunSettings).toHaveBeenCalledWith({
      horizons: ['15m', '30m', '1h'],
    });

    await user.click(screen.getByLabelText('Include ALL_USD rollup'));
    expect(onUpdateRunSettings).toHaveBeenCalledWith({
      includeAllUsdRollup: false,
    });

    const runBtn = screen.getByRole('button', { name: 'Run Backtest' });
    expect(runBtn).toBeEnabled();
    await user.click(runBtn);
    expect(onRunBacktest).toHaveBeenCalledTimes(1);

    // Last-horizon guard
    rerender(
      <BacktestRunConfigPanel
        status="completed"
        evaluationAsOfInput="2025-05-15T18:00:00Z"
        evaluationClock={VALID_CLOCK}
        runSettings={{ ...BASE_RUN_SETTINGS, horizons: ['15m'] }}
        importResult={makeImportResult({ mode: 'strict', ok: true })}
        awaitingEvaluationClock={false}
        requiresReimport={false}
        requiresQuarantineAcknowledgement={false}
        quarantineAcknowledged={false}
        canRunBacktest={true}
        hasCompletedRun={true}
        onSetEvaluationAsOfInput={vi.fn()}
        onUpdateRunSettings={onUpdateRunSettings}
        onRunBacktest={onRunBacktest}
      />,
    );

    expect(screen.getByLabelText('15m')).toBeDisabled();
    expect(
      screen.getByText(/Backtest run finished \(unverified historical backtest\)\./),
    ).toBeInTheDocument();
  });
});

describe('Workbench Stage 3 Step 4.1 hook wiring', () => {
  function MiniWorkbenchHarness() {
    const wb = useBacktestWorkbench();
    return (
      <div>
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
      </div>
    );
  }

  it('connects unclocked JSON import -> explicit UTC clock -> re-validate -> run', async () => {
    const user = userEvent.setup();
    render(<MiniWorkbenchHarness />);

    const jsonInput = screen.getByLabelText('Historical dataset JSON file');
    const validFile = new File([makeValidJsonPayload()], 'nfp_valid.json', {
      type: 'application/json',
    });

    await user.upload(jsonInput, validFile);
    await user.click(screen.getByRole('button', { name: 'Import JSON' }));

    // Unclocked inspection notice appears; Run Backtest stays disabled
    expect(
      await screen.findByRole('heading', { name: 'AWAITING EVALUATION CLOCK' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Run Backtest' })).toBeDisabled();

    // Provide explicit UTC clock
    const clockInput = screen.getByLabelText(
      'Explicit evaluation timestamp (UTC)',
    );
    await user.type(clockInput, '2025-05-15T18:00:00Z');

    // Re-validate button now available
    const revalidateBtn = await screen.findByRole('button', {
      name: 'Re-validate Imported Data',
    });
    await user.click(revalidateBtn);

    const diagnosticsSection = screen.getByRole('region', {
      name: 'Import Diagnostics',
    });
    expect(
      within(diagnosticsSection).getByText('Validated (strict)'),
    ).toBeInTheDocument();

    const runBtn = screen.getByRole('button', { name: 'Run Backtest' });
    expect(runBtn).toBeEnabled();
    await user.click(runBtn);

    expect(
      await screen.findByText(
        /Backtest run finished \(unverified historical backtest\)\./,
      ),
    ).toBeInTheDocument();
  });

  it('enforces quarantine acknowledgement token invalidation when clock changes', async () => {
    const user = userEvent.setup();
    render(<MiniWorkbenchHarness />);

    const clockInput = screen.getByLabelText(
      'Explicit evaluation timestamp (UTC)',
    );
    await user.type(clockInput, '2025-05-15T18:00:00Z');
    await user.click(screen.getByRole('radio', { name: /quarantine/i }));

    const base = JSON.parse(makeValidJsonPayload());
    base.marketSnapshots.push({
      ...base.marketSnapshots[0],
      snapshotId: 'snap-invalid',
      priceAt15m: -5,
    });
    const file = new File([JSON.stringify(base)], 'quarantine.json', {
      type: 'application/json',
    });

    await user.upload(screen.getByLabelText('Historical dataset JSON file'), file);
    await user.click(screen.getByRole('button', { name: 'Import JSON' }));

    const runBtn = screen.getByRole('button', { name: 'Run Backtest' });
    expect(runBtn).toBeDisabled();

    const ackCheckbox = await screen.findByRole('checkbox', {
      name: /I acknowledge that this quarantine import contains/i,
    });
    expect(ackCheckbox).toBeEnabled();
    await user.click(ackCheckbox);
    expect(runBtn).toBeEnabled();

    // Changing the clock invalidates acknowledgement and disables checkbox while re-validation is needed
    await user.type(clockInput, ' ');
    await user.clear(clockInput);
    await user.type(clockInput, '2025-05-16T18:00:00Z');
    expect(runBtn).toBeDisabled();
    expect(ackCheckbox).not.toBeChecked();
    expect(ackCheckbox).toBeDisabled();
  });

  it('imports a 3-file CSV bundle through the real hook and runs cleanly', async () => {
    const user = userEvent.setup();
    render(<MiniWorkbenchHarness />);

    await user.type(
      screen.getByLabelText('Explicit evaluation timestamp (UTC)'),
      '2025-05-15T18:00:00Z',
    );
    await user.type(
      screen.getByLabelText(/Dataset identifier/i),
      'csv_integration_ds',
    );
    await user.click(screen.getByRole('button', { name: 'CSV Bundle' }));

    const releasesCsv = [
      'releaseId,indicatorId,indicatorCode,referencePeriod,scheduledReleaseUtc,sourcePublishedUtc,actualValue,previousPeriodValue,consensusValue,unitLabel,releaseStatus,revisionNumber,vintageStatus,revisedFromValue,revisionSourcePublishedUtc,sourceName,sourceUrl',
      'rel-csv-1,usd-nfp,NFP,2025-04,2025-05-02T12:30:00Z,2025-05-02T12:30:00Z,177,185,138,Thousands of Jobs (MoM),released,0,first_release,,,BLS,https://www.bls.gov/ces/',
    ].join('\n');
    const forecastsCsv = [
      'forecastId,ownerId,indicatorId,releaseId,referencePeriod,submittedAtUtc,informationCutoffUtc,forecastValue,forecastRangeLow,forecastRangeHigh,usdDirectionPrediction,usdPairScope,sourceNote',
      'fc-csv-1,owner-csv,usd-nfp,rel-csv-1,2025-04,2025-05-01T15:00:00Z,2025-05-01T14:00:00Z,160,150,175,bullish,DXY,note',
    ].join('\n');
    const snapshotsCsv = [
      'snapshotId,releaseId,indicatorId,pairSymbol,releaseTimestampUtc,collectedAtUtc,sourceName,sourceUrl,priceAtRelease,priceAt15m,priceAt30m,priceAt1h,priceAt4h',
      'snap-csv-1,rel-csv-1,usd-nfp,DXY,2025-05-02T12:30:00Z,2025-05-02T17:00:00Z,Feed,https://example.org/dxy,100,100.3,100.4,100.5,100.6',
    ].join('\n');

    await user.upload(
      screen.getByLabelText('Releases CSV'),
      new File([releasesCsv], 'releases.csv', { type: 'text/csv' }),
    );
    await user.upload(
      screen.getByLabelText('Forecasts CSV'),
      new File([forecastsCsv], 'forecasts.csv', { type: 'text/csv' }),
    );
    await user.upload(
      screen.getByLabelText('Market snapshots CSV'),
      new File([snapshotsCsv], 'market_snapshots.csv', { type: 'text/csv' }),
    );

    await user.click(screen.getByRole('button', { name: 'Import CSV Bundle' }));
    expect(await screen.findByText('Validated (strict)')).toBeInTheDocument();

    const runBtn = screen.getByRole('button', { name: 'Run Backtest' });
    expect(runBtn).toBeEnabled();
    await user.click(runBtn);
    expect(
      await screen.findByText(
        /Backtest run finished \(unverified historical backtest\)\./,
      ),
    ).toBeInTheDocument();
  });

  it('rejects oversized JSON (>10 MiB) before calling file.text()', async () => {
    const user = userEvent.setup();
    render(<MiniWorkbenchHarness />);

    const bigFile = new File(['{}'], 'too_big.json', {
      type: 'application/json',
    });
    Object.defineProperty(bigFile, 'size', { value: 10 * 1024 * 1024 + 1 });
    const textSpy = vi.spyOn(bigFile, 'text');

    await user.upload(
      screen.getByLabelText('Historical dataset JSON file'),
      bigFile,
    );
    await user.click(screen.getByRole('button', { name: 'Import JSON' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      /rejected before reading/i,
    );
    expect(textSpy).not.toHaveBeenCalled();
  });
});

describe('Step 4.1 static isolation check', () => {
  const panelFiles = [
    'src/components/views/backtest/BacktestImportPanel.tsx',
    'src/components/views/backtest/BacktestDiagnosticsPanel.tsx',
    'src/components/views/backtest/BacktestRunConfigPanel.tsx',
  ];

  const forbiddenPatterns: readonly RegExp[] = [
    /\bfirebase\b/i,
    /\bfirestore\b/i,
    /\bforecastScoringEngine\b/,
    /\bforecastEvaluationService\b/,
    /\bfetch\s*\(/,
    /\bXMLHttpRequest\b/,
    /\bWebSocket\b/,
    /\bsendBeacon\b/,
    /\bDate\.now\s*\(/,
    /\bMath\.random\s*\(/,
    /\blocalStorage\b/,
    /\bsessionStorage\b/,
  ];

  it.each(panelFiles)('keeps %s strictly local and isolated', (relPath) => {
    const content = readFileSync(resolve(process.cwd(), relPath), 'utf8');
    for (const pattern of forbiddenPatterns) {
      expect(content, `${relPath} matched ${pattern}`).not.toMatch(pattern);
    }
  });
});
