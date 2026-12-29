// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { BACKTEST_CSV_REQUIRED_COLUMNS } from '../../types/backtestImport';
import {
  BACKTEST_MAX_CSV_BUNDLE_BYTES,
  BACKTEST_MAX_FILE_BYTES,
  BACKTEST_WARN_FILE_BYTES,
  BACKTEST_WORKBENCH_RUN_TYPE,
  BACKTEST_WORKBENCH_VERIFICATION_TAG,
  useBacktestWorkbench,
} from '../useBacktestWorkbench';

const EVAL_ISO = '2025-05-15T18:00:00Z';
const EVAL_MS = Date.UTC(2025, 4, 15, 18, 0, 0);
const EVAL_ISO_2 = '2025-05-16T00:00:00Z';

function csvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) {
    return '';
  }
  const str = String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function buildCsv(
  headers: readonly string[],
  rows: readonly Record<string, string | number | null | undefined>[],
): string {
  const lines = [headers.join(',')];
  for (const row of rows) {
    lines.push(headers.map((h) => csvCell(row[h])).join(','));
  }
  return lines.join('\n');
}

function makeValidJsonPayload(overrides?: {
  datasetId?: string;
  owners?: string[];
  includeInvalidRelease?: boolean;
}) {
  const datasetId = overrides?.datasetId ?? 'ds_hook_test';
  const owners = overrides?.owners ?? ['owner_a'];
  const releases: Record<string, unknown>[] = [
    {
      releaseId: 'rel_nfp_2025_04',
      indicatorId: 'usd-nfp',
      indicatorCode: 'NFP',
      referencePeriod: '2025-04',
      scheduledReleaseUtc: '2025-05-13T12:30:00Z',
      sourcePublishedUtc: '2025-05-13T12:30:00Z',
      actualValue: 175,
      previousPeriodValue: 180,
      consensusValue: 170,
      unitLabel: 'Thousands of Jobs (MoM)',
      releaseStatus: 'released',
      revision: {
        revisionNumber: 0,
        vintageStatus: 'first_release',
        revisedFromValue: null,
        sourcePublishedUtc: '2025-05-13T12:30:00Z',
        sourceName: 'BLS',
        sourceUrl: 'https://www.bls.gov/ces/',
      },
      sourceUrl: 'https://www.bls.gov/ces/',
    },
  ];

  if (overrides?.includeInvalidRelease) {
    releases.push({
      releaseId: 'rel_bad_indicator',
      indicatorId: 'not_a_real_indicator',
      indicatorCode: 'BAD',
      referencePeriod: '2025-04',
      scheduledReleaseUtc: '2025-05-13T12:30:00Z',
      sourcePublishedUtc: '2025-05-13T12:30:00Z',
      actualValue: 1.0,
      previousPeriodValue: null,
      consensusValue: null,
      unitLabel: '%',
      releaseStatus: 'released',
      revision: {
        revisionNumber: 0,
        vintageStatus: 'first_release',
        revisedFromValue: null,
        sourcePublishedUtc: '2025-05-13T12:30:00Z',
        sourceName: 'BLS',
        sourceUrl: 'https://www.bls.gov/ces/',
      },
      sourceUrl: 'https://www.bls.gov/ces/',
    });
  }

  const forecasts = owners.map((ownerId, idx) => ({
    forecastId: `fc_${idx + 1}`,
    ownerId,
    indicatorId: 'usd-nfp',
    releaseId: 'rel_nfp_2025_04',
    referencePeriod: '2025-04',
    submittedAtUtc: '2025-05-12T12:00:00Z',
    informationCutoffUtc: '2025-05-12T10:00:00Z',
    forecastValue: 175 + idx * 5,
    forecastRangeLow: null,
    forecastRangeHigh: null,
    usdDirectionPrediction: idx % 2 === 0 ? 'bullish' : 'bearish',
    usdPairScope: 'DXY',
    sourceNote: `Forecast by ${ownerId}`,
  }));

  const marketSnapshots = [
    {
      snapshotId: 'snap_dxy_1',
      releaseId: 'rel_nfp_2025_04',
      indicatorId: 'usd-nfp',
      pairSymbol: 'DXY',
      releaseTimestampUtc: '2025-05-13T12:30:00Z',
      collectedAtUtc: '2025-05-13T17:00:00Z',
      sourceName: 'Market Data Feed',
      sourceUrl: 'https://example.org/dxy',
      priceAtRelease: 101.0,
      priceAt15m: 101.2,
      priceAt30m: 101.1,
      priceAt1h: 101.3,
      priceAt4h: 101.4,
    },
  ];

  return JSON.stringify({
    schemaVersion: '1.0',
    datasetId,
    provenance: {
      sourceName: 'Unit Test Fixture',
      sourceUrl: 'https://example.org/fixture',
      notes: 'Synthetic test fixture only',
    },
    releases,
    forecasts,
    marketSnapshots,
  });
}

function makeValidCsvFiles(datasetId = 'ds_csv_test') {
  const releasesCsv = buildCsv(BACKTEST_CSV_REQUIRED_COLUMNS.releases, [
    {
      releaseId: 'rel_nfp_2025_04',
      indicatorId: 'usd-nfp',
      indicatorCode: 'NFP',
      referencePeriod: '2025-04',
      scheduledReleaseUtc: '2025-05-13T12:30:00Z',
      sourcePublishedUtc: '2025-05-13T12:30:00Z',
      actualValue: 175,
      previousPeriodValue: 180,
      consensusValue: 170,
      unitLabel: 'Thousands of Jobs (MoM)',
      releaseStatus: 'released',
      revisionNumber: 0,
      vintageStatus: 'first_release',
      revisedFromValue: '',
      revisionSourcePublishedUtc: '2025-05-13T12:30:00Z',
      sourceName: 'BLS',
      sourceUrl: 'https://www.bls.gov/ces/',
    },
  ]);

  const forecastsCsv = buildCsv(BACKTEST_CSV_REQUIRED_COLUMNS.forecasts, [
    {
      forecastId: 'fc_csv_1',
      ownerId: 'owner_a',
      indicatorId: 'usd-nfp',
      releaseId: 'rel_nfp_2025_04',
      referencePeriod: '2025-04',
      submittedAtUtc: '2025-05-12T12:00:00Z',
      informationCutoffUtc: '2025-05-12T10:00:00Z',
      forecastValue: 175,
      forecastRangeLow: '',
      forecastRangeHigh: '',
      usdDirectionPrediction: 'bullish',
      usdPairScope: 'DXY',
      sourceNote: 'CSV test forecast',
    },
  ]);

  const marketSnapshotsCsv = buildCsv(
    BACKTEST_CSV_REQUIRED_COLUMNS.market_snapshots,
    [
      {
        snapshotId: 'snap_csv_1',
        releaseId: 'rel_nfp_2025_04',
        indicatorId: 'usd-nfp',
        pairSymbol: 'DXY',
        releaseTimestampUtc: '2025-05-13T12:30:00Z',
        collectedAtUtc: '2025-05-13T17:00:00Z',
        sourceName: 'Market Data Feed',
        sourceUrl: 'https://example.org/dxy',
        priceAtRelease: 101.0,
        priceAt15m: 101.2,
        priceAt30m: 101.1,
        priceAt1h: 101.3,
        priceAt4h: 101.4,
      },
    ],
  );

  const makeFile = (content: string, name: string) =>
    new File([content], name, { type: 'text/csv' });

  return {
    datasetId,
    releasesFile: makeFile(releasesCsv, 'releases.csv'),
    forecastsFile: makeFile(forecastsCsv, 'forecasts.csv'),
    marketSnapshotsFile: makeFile(marketSnapshotsCsv, 'market_snapshots.csv'),
  };
}

function makeFakeSizedFile(
  name: string,
  size: number,
  textFn: () => Promise<string>,
  type = 'application/json',
): File {
  return {
    name,
    size,
    type,
    text: textFn,
  } as unknown as File;
}

function createDeferred<T>() {
  let resolvePromise!: (value: T) => void;
  let rejectPromise!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolvePromise = res;
    rejectPromise = rej;
  });
  return { promise, resolve: resolvePromise, reject: rejectPromise };
}

describe('useBacktestWorkbench', () => {
  it('starts idle with empty evaluation clock and unverified isolation tags', () => {
    const { result } = renderHook(() => useBacktestWorkbench());

    expect(result.current.status).toBe('idle');
    expect(result.current.evaluationAsOfInput).toBe('');
    expect(result.current.evaluationClock.ok).toBe(false);
    expect(result.current.canRunBacktest).toBe(false);
    expect(result.current.awaitingEvaluationClock).toBe(false);
    expect(result.current.requiresReimport).toBe(false);
    expect(result.current.runType).toBe(BACKTEST_WORKBENCH_RUN_TYPE);
    expect(result.current.verificationTag).toBe(
      BACKTEST_WORKBENCH_VERIFICATION_TAG,
    );
    expect(result.current.importResult).toBeNull();
    expect(result.current.preClockInspection).toBeNull();
    expect(result.current.runResult).toBeNull();
  });

  it('allows JSON and CSV imports without a clock for structural inspection while blocking execution', async () => {
    const { result } = renderHook(() => useBacktestWorkbench());
    const jsonFile = new File(
      [makeValidJsonPayload({ owners: ['owner_a', 'owner_b'] })],
      'dataset.json',
      { type: 'application/json' },
    );

    await act(async () => {
      const ok = await result.current.importJsonFile(jsonFile);
      expect(ok).toBe(true);
    });

    expect(result.current.status).toBe('imported');
    expect(result.current.awaitingEvaluationClock).toBe(true);
    expect(result.current.hasRetainedSource).toBe(true);
    expect(result.current.preClockInspection?.ok).toBe(true);
    expect(result.current.preClockInspection?.counts).toEqual({
      releases: 1,
      forecasts: 2,
      marketSnapshots: 1,
    });
    expect(result.current.preClockInspection?.distinctOwners).toEqual([
      'owner_a',
      'owner_b',
    ]);
    // Execution strictly blocked without explicit clock
    expect(result.current.importResult?.dataset).toBeNull();
    expect(result.current.canRunBacktest).toBe(false);
    act(() => {
      expect(result.current.runBacktest()).toBe(false);
    });
    expect(result.current.runResult).toBeNull();

    // CSV import without clock also allows structural inspection
    await act(async () => {
      const ok = await result.current.importCsvFiles(makeValidCsvFiles());
      expect(ok).toBe(true);
    });
    expect(result.current.preClockInspection?.format).toBe('csv');
    expect(result.current.preClockInspection?.counts).toEqual({
      releases: 1,
      forecasts: 1,
      marketSnapshots: 1,
    });
    expect(result.current.canRunBacktest).toBe(false);

    // Entering explicit UTC clock + re-validating unlocks execution
    act(() => {
      result.current.setEvaluationAsOfInput(EVAL_ISO);
    });
    act(() => {
      expect(result.current.revalidateImport()).toBe(true);
    });
    expect(result.current.awaitingEvaluationClock).toBe(false);
    expect(result.current.canRunBacktest).toBe(true);
    act(() => {
      expect(result.current.runBacktest()).toBe(true);
    });
    expect(result.current.status).toBe('completed');
    expect(result.current.runResult?.evaluationAsOfUtcMs).toBe(EVAL_MS);
  });

  it('imports a single JSON file, hands off to runHistoricalBacktest, and builds exports', async () => {
    const { result } = renderHook(() => useBacktestWorkbench());
    const file = new File([makeValidJsonPayload()], 'dataset.json', {
      type: 'application/json',
    });

    act(() => {
      result.current.setEvaluationAsOfInput(EVAL_ISO);
    });

    await act(async () => {
      expect(await result.current.importJsonFile(file)).toBe(true);
    });

    expect(result.current.status).toBe('imported');
    expect(result.current.importResult?.dataset).not.toBeNull();
    expect(result.current.canRunBacktest).toBe(true);

    act(() => {
      expect(result.current.runBacktest()).toBe(true);
    });

    expect(result.current.status).toBe('completed');
    expect(result.current.runResult?.ok).toBe(true);
    expect(result.current.runResult?.runType).toBe('historical_backtest');
    expect(result.current.runResult?.verificationTag).toBe(
      'unverified_historical_backtest',
    );
    expect(result.current.runResult?.evaluationAsOfUtcMs).toBe(EVAL_MS);
    expect(result.current.runResult?.evaluatedRecords.length).toBeGreaterThan(0);

    const jsonExport = result.current.buildJsonExport();
    expect(jsonExport).not.toBeNull();
    expect(JSON.parse(jsonExport!.content).exportTag).toBe(
      'local_unverified_export',
    );
    expect(result.current.buildEvaluatedRecordsCsv()).not.toBeNull();
    expect(result.current.buildImportDiagnosticsCsv()).not.toBeNull();
    expect(result.current.buildIndicatorSummariesCsv()).not.toBeNull();
  });

  it('imports a three-file CSV bundle and rejects zero selected or partial invalid bundles cleanly', async () => {
    const { result } = renderHook(() => useBacktestWorkbench());

    act(() => {
      result.current.setEvaluationAsOfInput(EVAL_ISO);
    });

    // Zero files selected
    await act(async () => {
      expect(await result.current.importCsvFiles({})).toBe(false);
    });
    expect(result.current.status).toBe('failed');
    expect(result.current.hasRetainedSource).toBe(false);
    expect(result.current.errorMessage).toContain('at least one CSV file');

    // Partial bundle with missing forecasts/snapshots reports structure cleanly
    const partial = makeValidCsvFiles('ds_partial_csv');
    await act(async () => {
      expect(
        await result.current.importCsvFiles({
          datasetId: 'ds_partial_csv',
          releasesFile: partial.releasesFile,
        }),
      ).toBe(true);
    });
    expect(result.current.importResult?.report.counts.releases.accepted).toBe(1);
    expect(result.current.importResult?.report.counts.forecasts.totalInput).toBe(
      0,
    );

    // Full three-file bundle
    await act(async () => {
      expect(await result.current.importCsvFiles(makeValidCsvFiles('ds_csv_bundle'))).toBe(
        true,
      );
    });
    expect(result.current.importResult?.report.provenance.format).toBe('csv');
    expect(result.current.importResult?.report.provenance.datasetId).toBe(
      'ds_csv_bundle',
    );

    act(() => {
      expect(result.current.runBacktest()).toBe(true);
    });
    expect(result.current.status).toBe('completed');
  });

  it('enforces 10 MiB per-file and 15 MiB combined CSV limits with zero file.text() calls', async () => {
    const { result } = renderHook(() => useBacktestWorkbench());
    act(() => {
      result.current.setEvaluationAsOfInput(EVAL_ISO);
    });

    // Individual JSON file > 10 MiB
    const jsonTextSpy = vi.fn(async () => makeValidJsonPayload());
    const oversizedJson = makeFakeSizedFile(
      'huge.json',
      BACKTEST_MAX_FILE_BYTES + 1,
      jsonTextSpy,
    );
    await act(async () => {
      expect(await result.current.importJsonFile(oversizedJson)).toBe(false);
    });
    expect(jsonTextSpy).not.toHaveBeenCalled();
    expect(result.current.status).toBe('failed');
    expect(result.current.hasRetainedSource).toBe(false);

    // Second CSV file > 10 MiB -> zero reads across ALL files
    const spy1 = vi.fn(async () => '');
    const spy2 = vi.fn(async () => '');
    const spy3 = vi.fn(async () => '');
    await act(async () => {
      expect(
        await result.current.importCsvFiles({
          datasetId: 'ds_big_single',
          releasesFile: makeFakeSizedFile('r.csv', 1024, spy1, 'text/csv'),
          forecastsFile: makeFakeSizedFile(
            'f.csv',
            BACKTEST_MAX_FILE_BYTES + 1,
            spy2,
            'text/csv',
          ),
          marketSnapshotsFile: makeFakeSizedFile('s.csv', 1024, spy3, 'text/csv'),
        }),
      ).toBe(false);
    });
    expect(spy1).not.toHaveBeenCalled();
    expect(spy2).not.toHaveBeenCalled();
    expect(spy3).not.toHaveBeenCalled();
    expect(result.current.errorMessage).toContain('per-file');

    // Combined CSV bundle > 15 MiB (each file under 10 MiB) -> zero reads across ALL files
    const c1 = vi.fn(async () => '');
    const c2 = vi.fn(async () => '');
    const c3 = vi.fn(async () => '');
    const sixMiB = 6 * 1024 * 1024;
    expect(sixMiB).toBeLessThan(BACKTEST_MAX_FILE_BYTES);
    expect(sixMiB * 3).toBeGreaterThan(BACKTEST_MAX_CSV_BUNDLE_BYTES);
    await act(async () => {
      expect(
        await result.current.importCsvFiles({
          datasetId: 'ds_big_combined',
          releasesFile: makeFakeSizedFile('r.csv', sixMiB, c1, 'text/csv'),
          forecastsFile: makeFakeSizedFile('f.csv', sixMiB, c2, 'text/csv'),
          marketSnapshotsFile: makeFakeSizedFile('s.csv', sixMiB, c3, 'text/csv'),
        }),
      ).toBe(false);
    });
    expect(c1).not.toHaveBeenCalled();
    expect(c2).not.toHaveBeenCalled();
    expect(c3).not.toHaveBeenCalled();
    expect(result.current.errorMessage).toContain('combined');
    expect(result.current.hasRetainedSource).toBe(false);
  });

  it('warns above 2 MiB while still allowing valid import under 10 MiB', async () => {
    const { result } = renderHook(() => useBacktestWorkbench());
    const largeValid = makeFakeSizedFile(
      'medium.json',
      BACKTEST_WARN_FILE_BYTES + 1024,
      async () => makeValidJsonPayload(),
    );

    act(() => {
      result.current.setEvaluationAsOfInput(EVAL_ISO);
    });

    await act(async () => {
      expect(await result.current.importJsonFile(largeValid)).toBe(true);
    });

    expect(result.current.status).toBe('imported');
    expect(result.current.fileSizeWarnings).toHaveLength(1);
    expect(result.current.fileSizeWarnings[0]).toContain('2.00 MiB');
  });

  it('invalidates quarantine acknowledgement on clock change and blocks stale bypass', () => {
    const { result } = renderHook(() => useBacktestWorkbench());
    const payload = makeValidJsonPayload({ includeInvalidRelease: true });

    act(() => {
      result.current.setEvaluationAsOfInput(EVAL_ISO);
      result.current.updateImportSettings({ mode: 'quarantine' });
    });
    act(() => {
      expect(result.current.importJsonText(payload)).toBe(true);
    });
    expect(result.current.requiresQuarantineAcknowledgement).toBe(true);
    expect(result.current.quarantineAcknowledged).toBe(false);
    expect(result.current.canRunBacktest).toBe(false);

    // Acknowledge for T1
    act(() => {
      result.current.setQuarantineAcknowledged(true);
    });
    expect(result.current.quarantineAcknowledged).toBe(true);
    expect(result.current.canRunBacktest).toBe(true);

    // Changing clock to T2 must immediately invalidate acknowledgement and block runBacktest
    act(() => {
      result.current.setEvaluationAsOfInput(EVAL_ISO_2);
    });
    expect(result.current.quarantineAcknowledged).toBe(false);
    expect(result.current.canRunBacktest).toBe(false);
    expect(result.current.requiresReimport).toBe(true);
    act(() => {
      expect(result.current.runBacktest()).toBe(false);
    });
    expect(result.current.runResult).toBeNull();

    // Re-import at T2 must STILL require fresh acknowledgement
    act(() => {
      expect(result.current.revalidateImport()).toBe(true);
    });
    expect(result.current.quarantineAcknowledged).toBe(false);
    expect(result.current.canRunBacktest).toBe(false);
    act(() => {
      expect(result.current.runBacktest()).toBe(false);
    });

    // Fresh acknowledgement for T2 allows run
    act(() => {
      result.current.setQuarantineAcknowledged(true);
    });
    expect(result.current.canRunBacktest).toBe(true);
    act(() => {
      expect(result.current.runBacktest()).toBe(true);
    });
    expect(result.current.status).toBe('completed');
  });

  it('invalidates previous importResult, runResult, and acknowledgement when import settings change', () => {
    const { result } = renderHook(() => useBacktestWorkbench());
    const payload = makeValidJsonPayload({ includeInvalidRelease: true });

    act(() => {
      result.current.setEvaluationAsOfInput(EVAL_ISO);
      result.current.updateImportSettings({ mode: 'quarantine' });
    });
    act(() => {
      expect(result.current.importJsonText(payload)).toBe(true);
    });
    act(() => {
      result.current.setQuarantineAcknowledged(true);
    });
    act(() => {
      expect(result.current.runBacktest()).toBe(true);
    });
    expect(result.current.runResult).not.toBeNull();

    // Switch mode from quarantine to strict -> clears stale importResult, runResult, ack
    act(() => {
      result.current.updateImportSettings({ mode: 'strict' });
    });
    expect(result.current.importResult).toBeNull();
    expect(result.current.runResult).toBeNull();
    expect(result.current.quarantineAcknowledged).toBe(false);
    expect(result.current.requiresReimport).toBe(true);
    expect(result.current.canRunBacktest).toBe(false);

    // Must not allow running under stale settings
    act(() => {
      expect(result.current.runBacktest()).toBe(false);
    });

    // Re-importing under strict now fails and clears retained source
    act(() => {
      expect(result.current.revalidateImport()).toBe(false);
    });
    expect(result.current.status).toBe('failed');
    expect(result.current.importResult?.dataset).toBeNull();
    expect(result.current.hasRetainedSource).toBe(false);
  });

  it('prevents overlapping async imports from overwriting newer imports', async () => {
    const { result } = renderHook(() => useBacktestWorkbench());
    const slowFirst = createDeferred<string>();
    const fastSecond = createDeferred<string>();

    act(() => {
      result.current.setEvaluationAsOfInput(EVAL_ISO);
    });

    let p1!: Promise<boolean>;
    let p2!: Promise<boolean>;
    act(() => {
      p1 = result.current.importJsonFile(
        makeFakeSizedFile('first.json', 100, () => slowFirst.promise),
      );
    });
    expect(result.current.status).toBe('importing');

    // Editing clock or run settings while importing preserves importing status
    act(() => {
      result.current.updateRunSettings({ revisionPolicy: 'latest_revision' });
    });
    expect(result.current.status).toBe('importing');

    act(() => {
      p2 = result.current.importJsonFile(
        makeFakeSizedFile('second.json', 100, () => fastSecond.promise),
      );
    });

    await act(async () => {
      fastSecond.resolve(makeValidJsonPayload({ datasetId: 'ds_second' }));
      expect(await p2).toBe(true);
    });
    expect(result.current.importResult?.report.provenance.datasetId).toBe(
      'ds_second',
    );

    // Now slow first resolves — must be ignored
    await act(async () => {
      slowFirst.resolve(makeValidJsonPayload({ datasetId: 'ds_first_stale' }));
      expect(await p1).toBe(false);
    });
    expect(result.current.importResult?.report.provenance.datasetId).toBe(
      'ds_second',
    );
  });

  it('invalidates pending async import when applyOwnerFilter or resetWorkbench runs', async () => {
    const { result } = renderHook(() => useBacktestWorkbench());
    const pendingOwner = createDeferred<string>();

    act(() => {
      result.current.setEvaluationAsOfInput(EVAL_ISO);
    });
    act(() => {
      expect(
        result.current.importJsonText(
          makeValidJsonPayload({ owners: ['owner_a', 'owner_b'] }),
        ),
      ).toBe(true);
    });

    let pendingPromise!: Promise<boolean>;
    act(() => {
      pendingPromise = result.current.importJsonFile(
        makeFakeSizedFile('slow.json', 100, () => pendingOwner.promise),
      );
    });
    expect(result.current.status).toBe('importing');

    act(() => {
      expect(result.current.applyOwnerFilter('owner_a')).toBe(true);
    });
    expect(result.current.importResult?.report.multiOwner.distinctOwnersAccepted).toEqual(
      ['owner_a'],
    );

    await act(async () => {
      pendingOwner.resolve(
        makeValidJsonPayload({ datasetId: 'ds_should_not_apply' }),
      );
      expect(await pendingPromise).toBe(false);
    });
    expect(result.current.importResult?.report.provenance.datasetId).toBe(
      'ds_hook_test',
    );

    // Reset during pending import prevents state restoration
    const pendingReset = createDeferred<string>();
    let resetPromise!: Promise<boolean>;
    act(() => {
      resetPromise = result.current.importJsonFile(
        makeFakeSizedFile('slow2.json', 100, () => pendingReset.promise),
      );
    });
    expect(result.current.status).toBe('importing');

    act(() => {
      result.current.resetWorkbench();
    });
    expect(result.current.status).toBe('idle');
    expect(result.current.importResult).toBeNull();
    expect(result.current.preClockInspection).toBeNull();
    expect(result.current.runResult).toBeNull();
    expect(result.current.hasRetainedSource).toBe(false);
    expect(result.current.ownerFilter).toBeNull();
    expect(result.current.evaluationAsOfInput).toBe('');
    expect(result.current.importVersion).toBe(0);

    await act(async () => {
      pendingReset.resolve(makeValidJsonPayload({ datasetId: 'ds_after_reset' }));
      expect(await resetPromise).toBe(false);
    });
    expect(result.current.status).toBe('idle');
    expect(result.current.importResult).toBeNull();
  });

  it('clears old importResult when applyOwnerFilter runs with an invalid evaluation clock', () => {
    const { result } = renderHook(() => useBacktestWorkbench());

    act(() => {
      result.current.setEvaluationAsOfInput(EVAL_ISO);
    });
    act(() => {
      expect(
        result.current.importJsonText(
          makeValidJsonPayload({ owners: ['owner_a', 'owner_b'] }),
        ),
      ).toBe(true);
    });
    expect(result.current.importResult).not.toBeNull();

    act(() => {
      result.current.setEvaluationAsOfInput('not-a-timestamp');
    });
    act(() => {
      expect(result.current.applyOwnerFilter('owner_a')).toBe(false);
    });

    expect(result.current.status).toBe('failed');
    expect(result.current.importResult).toBeNull();
    expect(result.current.runResult).toBeNull();
    expect(result.current.ownerFilter).toBe('owner_a');
  });

  it('clears retained source and stale results after failed import or read error', async () => {
    const { result } = renderHook(() => useBacktestWorkbench());
    const failingFile = makeFakeSizedFile('broken.json', 512, async () => {
      throw new Error('Disk read error');
    });

    act(() => {
      result.current.setEvaluationAsOfInput(EVAL_ISO);
    });
    act(() => {
      expect(result.current.importJsonText(makeValidJsonPayload())).toBe(true);
    });
    act(() => {
      expect(result.current.runBacktest()).toBe(true);
    });
    expect(result.current.hasRetainedSource).toBe(true);
    expect(result.current.runResult).not.toBeNull();

    await act(async () => {
      expect(await result.current.importJsonFile(failingFile)).toBe(false);
    });

    expect(result.current.status).toBe('failed');
    expect(result.current.hasRetainedSource).toBe(false);
    expect(result.current.importResult).toBeNull();
    expect(result.current.preClockInspection).toBeNull();
    expect(result.current.runResult).toBeNull();
    expect(result.current.errorMessage).toContain('Disk read error');

    // Fatal JSON parse failure also clears retained source
    act(() => {
      expect(result.current.importJsonText('{ bad json')).toBe(false);
    });
    expect(result.current.status).toBe('failed');
    expect(result.current.hasRetainedSource).toBe(false);
  });

  it('handles export actions and download errors safely without crashing', () => {
    const { result } = renderHook(() => useBacktestWorkbench());

    // Exporting before import fails cleanly
    act(() => {
      expect(result.current.exportJson()).toBe(false);
    });
    expect(result.current.errorMessage).toContain('No data available');

    act(() => {
      result.current.setEvaluationAsOfInput(EVAL_ISO);
    });
    act(() => {
      expect(result.current.importJsonText(makeValidJsonPayload())).toBe(true);
    });
    act(() => {
      expect(result.current.runBacktest()).toBe(true);
    });

    act(() => {
      expect(
        result.current.exportJson(undefined, {
          createObjectURL: () => {
            throw new Error('Blob URL unavailable');
          },
          revokeObjectURL: vi.fn(),
        }),
      ).toBe(false);
    });
    expect(result.current.errorMessage).toContain('Blob URL unavailable');
  });

  it('contains zero Firebase, Firestore, live scoring, network, ambient clock, or browser storage coupling', () => {
    const source = readFileSync(
      resolve(process.cwd(), 'src/hooks/useBacktestWorkbench.ts'),
      'utf8',
    );
    expect(source).not.toMatch(/from\s+['"]firebase/);
    expect(source).not.toMatch(/forecastScoringEngine|forecastEvaluationService/);
    expect(source).not.toMatch(
      /fetch\s*\(|XMLHttpRequest|WebSocket|navigator\.sendBeacon/,
    );
    expect(source).not.toMatch(/Date\.now\s*\(|Math\.random\s*\(|new Date\s*\(/);
    expect(source).not.toMatch(/localStorage|sessionStorage/);
  });
});
