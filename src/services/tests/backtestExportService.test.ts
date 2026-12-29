import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type {
  BacktestEvaluatedRecord,
  BacktestIndicatorSummary,
  BacktestRunResult,
  EconomicForecastMetrics,
  UsdDirectionMetrics,
} from '../../types/backtest';
import { DEFAULT_BACKTEST_IMPORT_LIMITS } from '../../types/backtestImport';
import type { BacktestImportResult } from '../../types/backtestImport';
import {
  BACKTEST_EXPORT_RUN_TYPE,
  BACKTEST_EXPORT_SCHEMA_VERSION,
  BACKTEST_EXPORT_TAG,
  BACKTEST_EXPORT_VERIFICATION_TAG,
  downloadExportedFile,
  neutralizeCsvFormulaInjection,
  serializeBacktestJsonExport,
  serializeEvaluatedRecordsCsv,
  serializeImportDiagnosticsCsv,
  serializeIndicatorSummariesCsv,
} from '../backtestExportService';

const EVAL_MS = Date.UTC(2025, 4, 15, 18, 0, 0);

function makeEmptyEconomicMetrics(
  overrides?: Partial<EconomicForecastMetrics>,
): EconomicForecastMetrics {
  return {
    totalEvaluated: 0,
    resolvedCount: 0,
    correctCount: 0,
    incorrectCount: 0,
    inconclusiveCount: 0,
    pendingCount: 0,
    hitRate: null,
    hitRateWilson95: null,
    errorSampleCount: 0,
    mae: null,
    rmse: null,
    medianAbsoluteError: null,
    meanBias: null,
    sampleSizeWarning: null,
    ...overrides,
  };
}

function makeEmptyUsdMetrics(
  overrides?: Partial<UsdDirectionMetrics>,
): UsdDirectionMetrics {
  const zeroRow = { bullish: 0, bearish: 0, neutral: 0 };
  return {
    totalEvaluated: 0,
    resolvedCount: 0,
    correctCount: 0,
    incorrectCount: 0,
    inconclusiveCount: 0,
    pendingCount: 0,
    hitRate: null,
    hitRateWilson95: null,
    confusionMatrix: {
      labels: ['bullish', 'bearish', 'neutral'],
      orientation: 'actual_row_predicted_col',
      byActualAndPredicted: {
        bullish: { ...zeroRow },
        bearish: { ...zeroRow },
        neutral: { ...zeroRow },
      },
      totalCount: 0,
    },
    perClass: {
      bullish: {
        direction: 'bullish',
        truePositives: 0,
        falsePositives: 0,
        falseNegatives: 0,
        support: 0,
        precision: null,
        recall: null,
        f1: null,
      },
      bearish: {
        direction: 'bearish',
        truePositives: 0,
        falsePositives: 0,
        falseNegatives: 0,
        support: 0,
        precision: null,
        recall: null,
        f1: null,
      },
      neutral: {
        direction: 'neutral',
        truePositives: 0,
        falsePositives: 0,
        falseNegatives: 0,
        support: 0,
        precision: null,
        recall: null,
        f1: null,
      },
    },
    macroF1: null,
    balancedAccuracy: null,
    sampleSizeWarning: null,
    ...overrides,
  };
}

function makeSampleImportResult(
  overrides?: Partial<BacktestImportResult>,
): BacktestImportResult {
  const emptyCounts = {
    totalInput: 0,
    accepted: 0,
    rejected: 0,
    exactDuplicates: 0,
    conflictingDuplicates: 0,
    incomplete: 0,
    filteredOutByOwner: 0,
  };
  return {
    runType: 'historical_backtest',
    verificationTag: 'unverified_historical_backtest',
    mode: 'strict',
    ok: true,
    dataset: {
      datasetId: 'ds_test_01',
      releases: [],
      forecasts: [],
      marketSnapshots: [],
    },
    report: {
      runType: 'historical_backtest',
      verificationTag: 'unverified_historical_backtest',
      mode: 'strict',
      evaluationAsOfUtcMs: EVAL_MS,
      provenance: {
        datasetId: 'ds_test_01',
        format: 'json',
        schemaVersion: '1.0',
        datasetSourceName: 'Unit Test Source',
        datasetSourceUrl: 'https://example.org/data',
        datasetNotes: null,
        inheritanceMode: 'record_only',
        recordsUsingInheritedProvenance: 0,
        contentFingerprint: 'abc123',
        inputByteLength: 100,
      },
      counts: {
        releases: {
          ...emptyCounts,
          firstReleaseCount: 0,
          revisedCount: 0,
          unknownVintageCount: 0,
          orphanRevisionCount: 0,
          missingActualCount: 0,
          missingPreviousPeriodCount: 0,
          missingConsensusCount: 0,
          missingSourcePublishedCount: 0,
          scheduledCount: 0,
        },
        forecasts: {
          ...emptyCounts,
          missingPointAndRangeCount: 0,
          pointForecastCount: 0,
          rangeForecastCount: 0,
        },
        marketSnapshots: {
          ...emptyCounts,
          missingReleasePriceCount: 0,
          missingHorizonPriceCount: 0,
          missingCollectedAtCount: 0,
        },
        totals: { ...emptyCounts },
      },
      multiOwner: {
        distinctOwnersInInput: [],
        distinctOwnersAccepted: [],
        isMultiOwnerInput: false,
        isMultiOwnerAccepted: false,
        aggregationNote: 'Single or zero owners.',
        ownerFilter: {
          applied: false,
          requestedOwners: [],
          matchedOwners: [],
          excludedOwners: [],
          filteredOutForecastCount: 0,
          filteredOutUnreferencedReleaseCount: 0,
          filteredOutUnreferencedSnapshotCount: 0,
        },
      },
      instruments: {
        usdIndexCount: 0,
        fxDirectCount: 0,
        fxInverseCount: 0,
        distinctSymbols: [],
        bySymbol: [],
      },
      appliedLimits: { ...DEFAULT_BACKTEST_IMPORT_LIMITS },
      duplicates: {
        totalCount: 0,
        truncated: false,
        maxRetained: 500,
        entries: [],
      },
      errors: {
        totalCount: 0,
        truncated: false,
        maxRetained: 500,
        entries: [],
      },
      warnings: {
        totalCount: 0,
        truncated: false,
        maxRetained: 500,
        entries: [],
      },
    },
    ...overrides,
  };
}

function makeSampleEvaluatedRecord(
  overrides?: Partial<BacktestEvaluatedRecord>,
): BacktestEvaluatedRecord {
  return {
    evaluationId: 'eval_001',
    runType: 'historical_backtest',
    verificationTag: 'unverified_historical_backtest',
    forecastId: 'fc_001',
    ownerId: 'owner_a',
    releaseId: 'rel_001',
    indicatorId: 'cpi_headline_yoy',
    referencePeriod: '2025-04',
    revisionNumber: 0,
    vintageStatus: 'first_release',
    horizon: '15m',
    pairSymbol: 'DXY',
    snapshotId: 'snap_001',
    anchorSource: 'source_published',
    anchorTimestampUtcMs: EVAL_MS - 3_600_000,
    economicOutcome: 'correct',
    economicReason: 'Exact hit',
    economicErrorAmount: -0.1,
    absoluteErrorAmount: 0.1,
    rangeBoundaryDistance: null,
    usdReactionOutcome: 'incorrect',
    usdReactionReason: 'Moved lower',
    usdHorizonChangePct: -0.25,
    usdEffectiveChangePct: -0.25,
    predictedUsdDirection: 'bullish',
    observedUsdDirection: 'bearish',
    forecastValue: 2.5,
    actualValue: 2.4,
    previousPeriodValue: 2.6,
    consensusValue: 2.5,
    appliedPointTolerance: 0.01,
    appliedNeutralDeadbandPct: 0.05,
    appliedQuoteConvention: 'usd_strengthens_with_price',
    ...overrides,
  };
}

function makeSampleRunResult(
  overrides?: Partial<BacktestRunResult>,
): BacktestRunResult {
  const unavailableBaseline = (id: 'always_neutral' | 'majority_class') => ({
    baselineId: id,
    available: false,
    unavailableReason: 'No resolved samples',
    predictedClass: null,
    tieBroken: false,
    sampleSize: 0,
    correctCount: null,
    incorrectCount: null,
    hitRate: null,
    hitRateWilson95: null,
    macroF1: null,
    balancedAccuracy: null,
    sampleSizeWarning: null,
  });

  const suite = {
    alwaysNeutralUsd: unavailableBaseline('always_neutral'),
    majorityClassUsd: unavailableBaseline('majority_class'),
    randomWalkEconomic: {
      baselineId: 'random_walk_previous_period' as const,
      available: false,
      unavailableReason: 'No previousPeriodValue',
      sampleSize: 0,
      exactHitCount: null,
      exactHitRate: null,
      exactHitRateWilson95: null,
      mae: null,
      rmse: null,
      medianAbsoluteError: null,
      meanBias: null,
      sampleSizeWarning: null,
    },
  };

  return {
    runType: 'historical_backtest',
    verificationTag: 'unverified_historical_backtest',
    datasetId: 'ds_test_01',
    revisionPolicy: 'initial_release_only',
    evaluationAsOfUtcMs: EVAL_MS,
    minSampleSize: 30,
    appliedPointTolerance: 0.01,
    appliedNeutralDeadbandPct: 0.05,
    horizonsEvaluated: ['15m', '30m', '1h', '4h'],
    ok: true,
    rejectedRecords: [],
    evaluatedRecords: [],
    economicMetrics: makeEmptyEconomicMetrics(),
    usdMetricsByHorizon: {
      '15m': makeEmptyUsdMetrics(),
      '30m': makeEmptyUsdMetrics(),
      '1h': makeEmptyUsdMetrics(),
      '4h': makeEmptyUsdMetrics(),
    },
    baselinesByHorizon: {
      '15m': suite,
      '30m': suite,
      '1h': suite,
      '4h': suite,
    },
    randomWalkEconomicBaseline: suite.randomWalkEconomic,
    indicatorSummaries: [],
    scoringEngineBuckets: [],
    scoringEngineDiagnostics: {
      revisionPolicy: 'initial_release_only',
      totalInputCount: 0,
      economic: {
        inputCount: 0,
        selectedCount: 0,
        skippedMalformedCount: 0,
        skippedByRevisionPolicyCount: 0,
        supersededByNewerRevisionCount: 0,
        skippedMalformedIds: [],
      },
      usdReaction: {
        inputCount: 0,
        selectedCount: 0,
        skippedMalformedCount: 0,
        skippedByRevisionPolicyCount: 0,
        supersededByNewerRevisionCount: 0,
        skippedMalformedIds: [],
      },
    },
    missingDataCounts: {
      missingActualValues: 0,
      missingForecastValues: 0,
      missingPreviousPeriodValues: 0,
      missingConsensusValues: 0,
      missingMarketSnapshots: 0,
      missingReleasePrices: 0,
      missingHorizonPricesByHorizon: { '15m': 0, '30m': 0, '1h': 0, '4h': 0 },
      pendingEconomicReleases: 0,
      pendingMarketHorizonsByHorizon: { '15m': 0, '30m': 0, '1h': 0, '4h': 0 },
      scheduledAnchorFallbackCount: 0,
      unknownVintageCount: 0,
      totalRejectedRecords: 0,
    },
    sampleSizeWarnings: [],
    limitations: [],
    ...overrides,
  };
}

function parseRfc4180Csv(input: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r' && input[i + 1] === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      i += 1;
    } else {
      field += ch;
    }
  }

  row.push(field);
  rows.push(row);
  return rows;
}

describe('backtestExportService', () => {
  describe('JSON export', () => {
    it('exports isolation metadata, tags, datasetId, revisionPolicy, and evaluationAsOfUtcMs', () => {
      const importResult = makeSampleImportResult();
      const runResult = makeSampleRunResult();
      const file = serializeBacktestJsonExport({ importResult, runResult });
      const parsed = JSON.parse(file.content);

      expect(file.mimeType).toBe('application/json;charset=utf-8');
      expect(file.suggestedFilename).toBe('ds_test_01_unverified_report.json');
      expect(parsed.exportSchemaVersion).toBe(BACKTEST_EXPORT_SCHEMA_VERSION);
      expect(parsed.exportTag).toBe(BACKTEST_EXPORT_TAG);
      expect(parsed.runType).toBe(BACKTEST_EXPORT_RUN_TYPE);
      expect(parsed.verificationTag).toBe(BACKTEST_EXPORT_VERIFICATION_TAG);
      expect(parsed.datasetId).toBe('ds_test_01');
      expect(parsed.revisionPolicy).toBe('initial_release_only');
      expect(parsed.evaluationAsOfUtcMs).toBe(EVAL_MS);
      expect(parsed.evaluationAsOfIsoUtc).toBe('2025-05-15T18:00:00.000Z');
      expect(parsed.importDatasetIncluded).toBe(true);
      expect(parsed.hasNonFiniteValues).toBe(false);
      expect(parsed.serializationWarningCount).toBe(0);
      expect(parsed.importResult.report.provenance.datasetId).toBe('ds_test_01');
      expect(parsed.runResult.datasetId).toBe('ds_test_01');
    });

    it('explicitly warns and never hides NaN, Infinity, -Infinity, or invalid evaluationAsOfUtcMs', () => {
      const importResult = makeSampleImportResult();
      importResult.report.evaluationAsOfUtcMs = Number.NaN;
      const runResult = makeSampleRunResult({
        evaluationAsOfUtcMs: Number.NaN,
        economicMetrics: makeEmptyEconomicMetrics({
          mae: Number.POSITIVE_INFINITY,
          rmse: Number.NEGATIVE_INFINITY,
          meanBias: Number.NaN,
        }),
      });

      const file = serializeBacktestJsonExport({ importResult, runResult });
      const parsed = JSON.parse(file.content);

      expect(parsed.evaluationAsOfUtcMs).toBeNull();
      expect(parsed.evaluationAsOfIsoUtc).toBeNull();
      expect(parsed.hasNonFiniteValues).toBe(true);
      expect(parsed.runResult.economicMetrics.mae).toBeNull();
      expect(parsed.runResult.economicMetrics.rmse).toBeNull();
      expect(parsed.runResult.economicMetrics.meanBias).toBeNull();

      const codes = parsed.serializationWarnings.map(
        (w: { code: string }) => w.code,
      );
      expect(codes).toContain('NON_FINITE_NUMBER_NAN');
      expect(codes).toContain('NON_FINITE_NUMBER_INFINITY');
      expect(codes).toContain('NON_FINITE_NUMBER_NEGATIVE_INFINITY');
      expect(codes).toContain('INVALID_EVALUATION_TIMESTAMP');
    });

    it('normalizes negative zero (-0) to 0 and records a warning', () => {
      const runResult = makeSampleRunResult({
        economicMetrics: makeEmptyEconomicMetrics({
          meanBias: -0,
        }),
        appliedNeutralDeadbandPct: -0,
      });

      const file = serializeBacktestJsonExport({ runResult });
      const parsed = JSON.parse(file.content);

      expect(Object.is(parsed.runResult.economicMetrics.meanBias, 0)).toBe(true);
      expect(Object.is(parsed.runResult.appliedNeutralDeadbandPct, 0)).toBe(true);
      expect(parsed.hasNonFiniteValues).toBe(false);
      expect(
        parsed.serializationWarnings.some(
          (w: { code: string; originalValue: string; normalizedValue: string }) =>
            w.code === 'NEGATIVE_ZERO_NORMALIZED' &&
            w.originalValue === '-0' &&
            w.normalizedValue === '0',
        ),
      ).toBe(true);
    });

    it('handles missing optional fields and omitted importResult cleanly', () => {
      const file = serializeBacktestJsonExport({});
      const parsed = JSON.parse(file.content);

      expect(parsed.datasetId).toBe('');
      expect(parsed.revisionPolicy).toBeNull();
      expect(parsed.evaluationAsOfUtcMs).toBeNull();
      expect(parsed.importResult).toBeNull();
      expect(parsed.runResult).toBeNull();
      expect(file.suggestedFilename).toBe('backtest_unverified_report.json');
      expect(
        parsed.serializationWarnings.filter(
          (w: { code: string }) => w.code === 'MISSING_OPTIONAL_FIELD',
        ).length,
      ).toBe(3);
    });

    it('produces deterministic JSON output regardless of object key insertion order', () => {
      const runA = makeSampleRunResult();
      const runB = makeSampleRunResult();
      const fileA = serializeBacktestJsonExport({
        runResult: {
          ...runA,
          economicMetrics: {
            mae: 0.25,
            rmse: 0.5,
            meanBias: -0.1,
            totalEvaluated: 4,
            resolvedCount: 4,
            correctCount: 3,
            incorrectCount: 1,
            inconclusiveCount: 0,
            pendingCount: 0,
            hitRate: 0.75,
            hitRateWilson95: null,
            errorSampleCount: 4,
            medianAbsoluteError: 0.2,
            sampleSizeWarning: null,
          },
        },
      });
      const fileB = serializeBacktestJsonExport({
        runResult: {
          ...runB,
          economicMetrics: {
            sampleSizeWarning: null,
            medianAbsoluteError: 0.2,
            errorSampleCount: 4,
            hitRateWilson95: null,
            hitRate: 0.75,
            pendingCount: 0,
            inconclusiveCount: 0,
            incorrectCount: 1,
            correctCount: 3,
            resolvedCount: 4,
            totalEvaluated: 4,
            meanBias: -0.1,
            rmse: 0.5,
            mae: 0.25,
          },
        },
      });

      expect(fileA.content).toBe(fileB.content);
      expect(fileA.byteLength).toBe(fileB.byteLength);
    });

    it('omits circular references safely with an explicit warning', () => {
      const runResult = makeSampleRunResult() as unknown as Record<string, unknown>;
      const cyclic: Record<string, unknown> = { label: 'self' };
      cyclic.self = cyclic;
      runResult.customCyclic = cyclic;

      const file = serializeBacktestJsonExport({
        runResult: runResult as unknown as BacktestRunResult,
      });
      const parsed = JSON.parse(file.content);
      expect(parsed.runResult.customCyclic.self).toBeNull();
      expect(
        parsed.serializationWarnings.some(
          (w: { code: string }) => w.code === 'CIRCULAR_REFERENCE_OMITTED',
        ),
      ).toBe(true);
    });

    it('caps serialization warnings when maxSerializationWarnings is exceeded and preserves total count', () => {
      const runResult = makeSampleRunResult({
        evaluatedRecords: [
          makeSampleEvaluatedRecord({
            economicErrorAmount: Number.NaN,
            absoluteErrorAmount: Number.POSITIVE_INFINITY,
            usdHorizonChangePct: Number.NEGATIVE_INFINITY,
            usdEffectiveChangePct: -0,
          }),
        ],
      });

      const file = serializeBacktestJsonExport({
        runResult,
        options: { maxSerializationWarnings: 2 },
      });
      const parsed = JSON.parse(file.content);

      expect(parsed.serializationWarningCount).toBe(4);
      expect(parsed.serializationWarningsTruncated).toBe(true);
      expect(parsed.serializationWarnings).toHaveLength(2);
    });
  });

  describe('CSV export', () => {
    it('neutralizes formula injection on untrusted strings beginning with =, +, -, @, tab, or CR', () => {
      expect(neutralizeCsvFormulaInjection('=SUM(A1:A2)')).toBe("'=SUM(A1:A2)");
      expect(neutralizeCsvFormulaInjection('+1+2')).toBe("'+1+2");
      expect(neutralizeCsvFormulaInjection('-CMD()')).toBe("'-CMD()");
      expect(neutralizeCsvFormulaInjection('@IMPORTXML')).toBe("'@IMPORTXML");
      expect(neutralizeCsvFormulaInjection('\tfoo')).toBe("'\tfoo");
      expect(neutralizeCsvFormulaInjection('\rbar')).toBe("'\rbar");
      expect(neutralizeCsvFormulaInjection('normal text')).toBe('normal text');
    });

    it('escapes RFC 4180 commas, quotes, CRLF, and embedded newlines while preserving finite negative numbers', () => {
      const runResult = makeSampleRunResult({
        evaluatedRecords: [
          makeSampleEvaluatedRecord({
            economicReason: 'Contains, comma and "quotes"\nline2\r\nline3',
            usdReactionReason: '=HYPERLINK("https://evil.example","click")',
            ownerId: '-admin_spoof',
            economicErrorAmount: -0.1,
            usdHorizonChangePct: -0.25,
            usdEffectiveChangePct: -0,
            forecastValue: Number.NaN,
            actualValue: Number.POSITIVE_INFINITY,
            previousPeriodValue: Number.NEGATIVE_INFINITY,
          }),
        ],
      });

      const file = serializeEvaluatedRecordsCsv(runResult);
      expect(file.mimeType).toBe('text/csv;charset=utf-8');
      expect(file.content).toContain('\r\n');
      expect(file.hasNonFiniteValues).toBe(true);

      const rows = parseRfc4180Csv(file.content);
      expect(rows).toHaveLength(2);

      const header = rows[0];
      const data = rows[1];
      const col = (name: string) => data[header.indexOf(name)];

      expect(col('exportTag')).toBe('local_unverified_export');
      expect(col('runType')).toBe('historical_backtest');
      expect(col('verificationTag')).toBe('unverified_historical_backtest');
      expect(col('economicReason')).toBe(
        'Contains, comma and "quotes"\nline2\r\nline3',
      );
      expect(col('usdReactionReason')).toBe(
        '\'=HYPERLINK("https://evil.example","click")',
      );
      expect(col('ownerId')).toBe("'-admin_spoof");
      // Legitimate finite negative numbers remain raw numeric text
      expect(col('economicErrorAmount')).toBe('-0.1');
      expect(col('usdHorizonChangePct')).toBe('-0.25');
      // -0 normalized to 0
      expect(col('usdEffectiveChangePct')).toBe('0');
      // Non-finite numbers never silently become 0 or blank
      expect(col('forecastValue')).toBe('NaN');
      expect(col('actualValue')).toBe('Infinity');
      expect(col('previousPeriodValue')).toBe("'-Infinity");
    });

    it('exports empty evaluated records CSV with headers only', () => {
      const file = serializeEvaluatedRecordsCsv(makeSampleRunResult());
      const rows = parseRfc4180Csv(file.content);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toContain('evaluationId');
      expect(file.warnings).toHaveLength(0);
    });

    it('exports truncated import diagnostics explicitly even when maxRetained is 0', () => {
      const importResult = makeSampleImportResult();
      importResult.mode = 'quarantine';
      importResult.ok = false;
      importResult.report.errors = {
        totalCount: 5,
        truncated: true,
        maxRetained: 0,
        entries: [],
      };
      importResult.report.warnings = {
        totalCount: 3,
        truncated: true,
        maxRetained: 1,
        entries: [
          {
            code: 'HTTP_PROVENANCE_URL',
            entityType: 'release',
            entityId: 'rel_1',
            rowOrPath: 'releases.csv:2',
            field: 'sourceUrl',
            message: '=untrusted warning',
          },
        ],
      };
      importResult.report.duplicates = {
        totalCount: 2,
        truncated: true,
        maxRetained: 1,
        entries: [
          {
            kind: 'conflicting',
            entityType: 'forecast',
            dedupKey: 'fc_dup',
            primaryRowOrPath: 'forecasts.csv:2',
            duplicateRowOrPath: 'forecasts.csv:5',
            fieldDiffs: [
              {
                field: 'forecastValue',
                firstValue: '2.1',
                conflictingValue: '2.5',
              },
            ],
            bothRecordsExcluded: true,
          },
        ],
      };

      const file = serializeImportDiagnosticsCsv(importResult);
      const rows = parseRfc4180Csv(file.content);
      const header = rows[0];
      const get = (r: string[], name: string) => r[header.indexOf(name)];

      const codes = rows.slice(1).map((r) => get(r, 'code'));
      expect(codes).toContain('DIAGNOSTICS_COLLECTION_TRUNCATED');
      expect(codes).toContain('DUPLICATES_COLLECTION_TRUNCATED');
      expect(codes).toContain('HTTP_PROVENANCE_URL');
      expect(codes).toContain('DUPLICATE_CONFLICT');

      const errorMeta = rows
        .slice(1)
        .find((r) => get(r, 'rowOrPath') === 'report.errors');
      expect(errorMeta).toBeDefined();
      expect(get(errorMeta!, 'collectionTotalCount')).toBe('5');
      expect(get(errorMeta!, 'collectionTruncated')).toBe('true');
      expect(get(errorMeta!, 'collectionMaxRetained')).toBe('0');

      const warningRow = rows
        .slice(1)
        .find((r) => get(r, 'code') === 'HTTP_PROVENANCE_URL');
      expect(get(warningRow!, 'message')).toBe("'=untrusted warning");
    });

    it('exports indicator summaries in deterministic tidy order', () => {
      const summaryB: BacktestIndicatorSummary = {
        indicatorId: 'nfp_headline',
        economicMetrics: makeEmptyEconomicMetrics({
          totalEvaluated: 10,
          resolvedCount: 10,
          correctCount: 6,
          incorrectCount: 4,
          hitRate: 0.6,
          mae: 12.5,
          rmse: 15,
          medianAbsoluteError: 10,
          meanBias: -2.5,
        }),
        usdMetricsByHorizon: {
          '15m': makeEmptyUsdMetrics({ hitRate: 0.5, macroF1: 0.45 }),
          '30m': makeEmptyUsdMetrics(),
          '1h': makeEmptyUsdMetrics(),
          '4h': makeEmptyUsdMetrics(),
        },
        sampleSizeWarnings: [],
      };
      const summaryA: BacktestIndicatorSummary = {
        indicatorId: 'cpi_headline_yoy',
        economicMetrics: makeEmptyEconomicMetrics({
          totalEvaluated: 5,
          resolvedCount: 5,
          sampleSizeWarning: {
            scope: 'economic:cpi_headline_yoy',
            sampleSize: 5,
            minimumRequired: 30,
            isInsufficient: true,
            message: 'Sample size 5 < 30',
          },
        }),
        usdMetricsByHorizon: {
          '15m': makeEmptyUsdMetrics(),
          '30m': makeEmptyUsdMetrics(),
          '1h': makeEmptyUsdMetrics(),
          '4h': makeEmptyUsdMetrics(),
        },
        sampleSizeWarnings: [],
      };

      const runResult = makeSampleRunResult({
        horizonsEvaluated: ['1h', '15m'],
        indicatorSummaries: [summaryB, summaryA],
      });

      const file = serializeIndicatorSummariesCsv(runResult);
      const rows = parseRfc4180Csv(file.content);
      const header = rows[0];
      const get = (r: string[], name: string) => r[header.indexOf(name)];

      // 2 indicators * (1 economic + 2 evaluated horizons) = 6 data rows
      expect(rows).toHaveLength(7);
      expect(get(rows[1], 'indicatorId')).toBe('cpi_headline_yoy');
      expect(get(rows[1], 'metricScope')).toBe('economic_forecast');
      expect(get(rows[1], 'horizon')).toBe('release');
      expect(get(rows[1], 'sampleSizeInsufficient')).toBe('true');
      expect(get(rows[2], 'horizon')).toBe('15m');
      expect(get(rows[3], 'horizon')).toBe('1h');
      expect(get(rows[4], 'indicatorId')).toBe('nfp_headline');
      expect(get(rows[4], 'meanBias')).toBe('-2.5');
      expect(get(rows[5], 'horizon')).toBe('15m');
      expect(get(rows[5], 'macroF1')).toBe('0.45');
    });
  });

  describe('browser download helper', () => {
    it('creates a Blob URL, triggers anchor download, removes anchor, and revokes URL', () => {
      const file = serializeBacktestJsonExport({
        runResult: makeSampleRunResult(),
      });
      const click = vi.fn();
      const fakeAnchor = {
        href: '',
        download: '',
        rel: '',
        style: { display: '' },
        click,
        parentNode: null,
        remove: vi.fn(),
      } as unknown as HTMLAnchorElement;

      const createObjectURL = vi.fn<(blob: Blob) => string>(
        () => 'blob:local-test-123',
      );
      const revokeObjectURL = vi.fn();
      const appendAnchor = vi.fn();
      const removeAnchor = vi.fn();

      downloadExportedFile(file, {
        createObjectURL,
        revokeObjectURL,
        createAnchor: () => fakeAnchor,
        appendAnchor,
        removeAnchor,
      });

      expect(createObjectURL).toHaveBeenCalledTimes(1);
      expect(createObjectURL.mock.calls[0][0]).toBeInstanceOf(Blob);
      expect(fakeAnchor.href).toBe('blob:local-test-123');
      expect(fakeAnchor.download).toBe(file.suggestedFilename);
      expect(fakeAnchor.rel).toBe('noopener');
      expect(appendAnchor).toHaveBeenCalledWith(fakeAnchor);
      expect(click).toHaveBeenCalledTimes(1);
      expect(removeAnchor).toHaveBeenCalledWith(fakeAnchor);
      expect(revokeObjectURL).toHaveBeenCalledWith('blob:local-test-123');
    });

    it('always revokes the object URL even if anchor click throws', () => {
      const file = serializeEvaluatedRecordsCsv(makeSampleRunResult());
      const fakeAnchor = {
        href: '',
        download: '',
        rel: '',
        style: { display: '' },
        click: () => {
          throw new Error('click failed');
        },
        parentNode: null,
        remove: vi.fn(),
      } as unknown as HTMLAnchorElement;

      const revokeObjectURL = vi.fn();
      const removeAnchor = vi.fn();

      expect(() =>
        downloadExportedFile(file, {
          createObjectURL: () => 'blob:local-err',
          revokeObjectURL,
          createAnchor: () => fakeAnchor,
          appendAnchor: vi.fn(),
          removeAnchor,
        }),
      ).toThrow('click failed');

      expect(removeAnchor).toHaveBeenCalledWith(fakeAnchor);
      expect(revokeObjectURL).toHaveBeenCalledWith('blob:local-err');
    });
  });

  describe('static isolation guarantees', () => {
    it('contains zero Firebase, Firestore, live scoring, network, ambient clock, randomness, or localStorage references', () => {
      const source = readFileSync(
        resolve(process.cwd(), 'src/services/backtestExportService.ts'),
        'utf8',
      );
      expect(source).not.toMatch(/from\s+['"]firebase/);
      expect(source).not.toMatch(/forecastScoringEngine|forecastEvaluationService/);
      expect(source).not.toMatch(/fetch\s*\(|XMLHttpRequest|WebSocket|navigator\.sendBeacon/);
      expect(source).not.toMatch(/Date\.now\s*\(|Math\.random\s*\(|new Date\(\s*\)/);
      expect(source).not.toMatch(/localStorage|sessionStorage/);
      expect(source).not.toMatch(/backtestEngine|backtestDataLoader/);
    });
  });
});
