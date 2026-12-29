import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type {
  BacktestCsvBundleInput,
  BacktestImportLimits,
  BacktestJsonDatasetEnvelope,
} from '../../types/backtestImport';
import {
  BACKTEST_CSV_REQUIRED_COLUMNS,
  BACKTEST_IMPORT_SCHEMA_VERSION,
  DEFAULT_BACKTEST_IMPORT_LIMITS,
} from '../../types/backtestImport';
import { runHistoricalBacktest } from '../backtestEngine';
import {
  classifyUsdMarketInstrument,
  computeContentFingerprint,
  createBoundedDiagnosticCollector,
  importHistoricalBacktestCsv,
  importHistoricalBacktestJson,
  measureUtf8ByteLength,
  parseBacktestEasternWallClockTimestamp,
  parseBacktestUtcTimestamp,
  parseCsvTable,
  parseJsonSafely,
  parseStrictNullableNumber,
  resolveImportLimits,
  stripUtf8Bom,
  validateProvenanceUrl,
} from '../backtestDataLoader';

const SCHED_ISO = '2026-01-09T13:30:00Z';
const SCHED_MS = Date.parse(SCHED_ISO);
const REV1_PUB_ISO = '2026-02-06T13:30:00Z';
const REV1_PUB_MS = Date.parse(REV1_PUB_ISO);
const FC_SUBMIT_ISO = '2026-01-09T12:00:00Z';
const FC_SUBMIT_MS = Date.parse(FC_SUBMIT_ISO);
const FC_CUTOFF_ISO = '2026-01-09T11:30:00Z';
const FC_CUTOFF_MS = Date.parse(FC_CUTOFF_ISO);
const SNAP_COLLECTED_ISO = '2026-01-09T18:00:00Z';
const SNAP_COLLECTED_MS = Date.parse(SNAP_COLLECTED_ISO);
const EVAL_AS_OF_MS = Date.parse('2026-03-01T00:00:00Z');

const BLS_URL = 'https://www.bls.gov/news.release/empsit.nr0.htm';
const FRED_URL = 'https://fred.stlouisfed.org/series/PAYEMS';
const FED_URL = 'https://www.federalreserve.gov/monetarypolicy.htm';

const VALID_LIMITS: Readonly<BacktestImportLimits> = DEFAULT_BACKTEST_IMPORT_LIMITS;

function makeCsvCell(value: string): string {
  if (
    value.includes(',') ||
    value.includes('"') ||
    value.includes('\n') ||
    value.includes('\r')
  ) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

function makeCsv(
  headers: readonly string[],
  rows: readonly (readonly string[])[],
  lineEnding = '\n',
): string {
  return [
    headers.map(makeCsvCell).join(','),
    ...rows.map((r) => r.map(makeCsvCell).join(',')),
  ].join(lineEnding);
}

function makeValidReleaseJson(overrides: Record<string, unknown> = {}) {
  const revOverrides =
    typeof overrides.revision === 'object' && overrides.revision !== null
      ? (overrides.revision as Record<string, unknown>)
      : {};
  return {
    releaseId: 'rel_nfp_2026_01',
    indicatorId: 'usd-nfp',
    indicatorCode: 'NFP',
    referencePeriod: '2026-01',
    scheduledReleaseUtc: SCHED_ISO,
    sourcePublishedUtc: SCHED_ISO,
    actualValue: 205,
    previousPeriodValue: 185,
    consensusValue: 190,
    unitLabel: 'Thousands of Jobs (MoM)',
    releaseStatus: 'released',
    sourceUrl: BLS_URL,
    ...overrides,
    revision: {
      revisionNumber: 0,
      vintageStatus: 'first_release',
      revisedFromValue: null,
      sourcePublishedUtc: SCHED_ISO,
      sourceName: 'BLS',
      sourceUrl: BLS_URL,
      ...revOverrides,
    },
  };
}

function makeValidForecastJson(overrides: Record<string, unknown> = {}) {
  return {
    forecastId: 'fc_alice_nfp_eurusd',
    ownerId: 'owner_alice',
    indicatorId: 'usd-nfp',
    releaseId: 'rel_nfp_2026_01',
    referencePeriod: '2026-01',
    submittedAtUtc: FC_SUBMIT_ISO,
    informationCutoffUtc: FC_CUTOFF_ISO,
    forecastValue: 200,
    forecastRangeLow: 180,
    forecastRangeHigh: 220,
    usdDirectionPrediction: 'bullish',
    usdPairScope: 'EURUSD',
    sourceNote: 'Pre-release baseline model',
    ...overrides,
  };
}

function makeValidSnapshotJson(overrides: Record<string, unknown> = {}) {
  return {
    snapshotId: 'snap_nfp_eurusd',
    releaseId: 'rel_nfp_2026_01',
    indicatorId: 'usd-nfp',
    pairSymbol: 'EURUSD',
    releaseTimestampUtc: SCHED_ISO,
    collectedAtUtc: SNAP_COLLECTED_ISO,
    sourceName: 'FRED',
    sourceUrl: FRED_URL,
    priceAtRelease: 1.095,
    priceAt15m: 1.092,
    priceAt30m: 1.091,
    priceAt1h: 1.09,
    priceAt4h: 1.088,
    ...overrides,
  };
}

function makeJsonEnvelope(
  overrides: Partial<BacktestJsonDatasetEnvelope> & Record<string, unknown> = {},
): string {
  return JSON.stringify({
    schemaVersion: BACKTEST_IMPORT_SCHEMA_VERSION,
    datasetId: 'ds_nfp_2026_q1',
    provenance: {
      sourceName: 'BLS Archive',
      sourceUrl: BLS_URL,
      notes: 'Synthetic test fixture',
    },
    releases: [makeValidReleaseJson()],
    forecasts: [makeValidForecastJson()],
    marketSnapshots: [makeValidSnapshotJson()],
    ...overrides,
  });
}

function makeReleaseCsvRow(overrides: Partial<Record<string, string>> = {}): string[] {
  const row: Record<string, string> = {
    releaseId: 'rel_nfp_2026_01',
    indicatorId: 'usd-nfp',
    indicatorCode: 'NFP',
    referencePeriod: '2026-01',
    scheduledReleaseUtc: SCHED_ISO,
    sourcePublishedUtc: SCHED_ISO,
    actualValue: '205',
    previousPeriodValue: '185',
    consensusValue: '190',
    unitLabel: 'Thousands of Jobs (MoM)',
    releaseStatus: 'released',
    revisionNumber: '0',
    vintageStatus: 'first_release',
    revisedFromValue: '',
    revisionSourcePublishedUtc: SCHED_ISO,
    sourceName: 'BLS',
    sourceUrl: BLS_URL,
    ...overrides,
  };
  return BACKTEST_CSV_REQUIRED_COLUMNS.releases.map((col) => row[col] ?? '');
}

function makeForecastCsvRow(overrides: Partial<Record<string, string>> = {}): string[] {
  const row: Record<string, string> = {
    forecastId: 'fc_alice_nfp_eurusd',
    ownerId: 'owner_alice',
    indicatorId: 'usd-nfp',
    releaseId: 'rel_nfp_2026_01',
    referencePeriod: '2026-01',
    submittedAtUtc: FC_SUBMIT_ISO,
    informationCutoffUtc: FC_CUTOFF_ISO,
    forecastValue: '200',
    forecastRangeLow: '180',
    forecastRangeHigh: '220',
    usdDirectionPrediction: 'bullish',
    usdPairScope: 'EURUSD',
    sourceNote: 'Pre-release baseline model',
    ...overrides,
  };
  return BACKTEST_CSV_REQUIRED_COLUMNS.forecasts.map((col) => row[col] ?? '');
}

function makeSnapshotCsvRow(overrides: Partial<Record<string, string>> = {}): string[] {
  const row: Record<string, string> = {
    snapshotId: 'snap_nfp_eurusd',
    releaseId: 'rel_nfp_2026_01',
    indicatorId: 'usd-nfp',
    pairSymbol: 'EURUSD',
    releaseTimestampUtc: SCHED_ISO,
    collectedAtUtc: SNAP_COLLECTED_ISO,
    sourceName: 'FRED',
    sourceUrl: FRED_URL,
    priceAtRelease: '1.095',
    priceAt15m: '1.092',
    priceAt30m: '1.091',
    priceAt1h: '1.09',
    priceAt4h: '1.088',
    ...overrides,
  };
  return BACKTEST_CSV_REQUIRED_COLUMNS.market_snapshots.map((col) => row[col] ?? '');
}

describe('backtestDataLoader — Step 2 & Step 3 Regression Suite', () => {
  describe('1. CSV RFC 4180 parsing, safety & diagnostic truncation', () => {
    it('strips UTF-8 BOM and parses CRLF, LF, and bare CR endings identically', () => {
      const headers = ['id', 'note', 'val'];
      const rows = [
        ['r1', 'alpha, beta', '10'],
        ['r2', 'line1\nline2', '0'],
        ['r3', 'quoted "word"', '2.5'],
      ];

      const csvCrlf = '\uFEFF' + makeCsv(headers, rows, '\r\n');
      const csvLf = makeCsv(headers, rows, '\n');
      const csvCr = makeCsv(headers, rows, '\r');

      const parsedCrlf = parseCsvTable(csvCrlf, VALID_LIMITS, { sourceLabel: 'test.csv' });
      const parsedLf = parseCsvTable(csvLf, VALID_LIMITS, { sourceLabel: 'test.csv' });
      const parsedCr = parseCsvTable(csvCr, VALID_LIMITS, { sourceLabel: 'test.csv' });

      expect(parsedCrlf.ok).toBe(true);
      expect(parsedLf.ok).toBe(true);
      expect(parsedCr.ok).toBe(true);
      expect(parsedCrlf.headers).toEqual(['id', 'note', 'val']);
      expect(parsedCrlf.rows.map((r) => r.values)).toEqual(
        parsedLf.rows.map((r) => r.values),
      );
      expect(parsedCr.rows.map((r) => r.values)).toEqual(
        parsedLf.rows.map((r) => r.values),
      );
      expect(parsedLf.rows[0].values.note).toBe('alpha, beta');
      expect(parsedLf.rows[1].values.note).toBe('line1\nline2');
      expect(parsedLf.rows[2].values.note).toBe('quoted "word"');
      expect(parsedLf.rows[2].lineNumber).toBe(5);
      expect(stripUtf8Bom('\uFEFFhello')).toBe('hello');
    });

    it('rejects malformed header rows without promoting row 2 to become the header', () => {
      const corruptHeader = 'a"b,c\nr1,r2\n';
      const parsed = parseCsvTable(corruptHeader, VALID_LIMITS, {
        sourceLabel: 'bad.csv',
      });
      expect(parsed.ok).toBe(false);
      expect(parsed.headers).toEqual([]);
      expect(parsed.rows).toEqual([]);
      expect(parsed.errors.entries[0]?.code).toBe('CSV_MALFORMED_QUOTE');

      const unclosedHeader = '"col1,col2\nr1,r2';
      const parsedUnclosed = parseCsvTable(unclosedHeader, VALID_LIMITS, {
        sourceLabel: 'unclosed.csv',
      });
      expect(parsedUnclosed.ok).toBe(false);
      expect(parsedUnclosed.headers).toEqual([]);
      expect(parsedUnclosed.rows).toEqual([]);
      expect(parsedUnclosed.errors.entries[0]?.code).toBe('CSV_MALFORMED_QUOTE');
    });

    it('rejects duplicate, empty, missing required, and forbidden prototype headers and warns on unknown columns', () => {
      expect(
        parseCsvTable('a,a\n1,2', VALID_LIMITS, { sourceLabel: 'dup.csv' }).errors
          .entries[0]?.code,
      ).toBe('CSV_DUPLICATE_HEADER');
      expect(
        parseCsvTable('a,\n1,2', VALID_LIMITS, { sourceLabel: 'empty.csv' }).errors
          .entries[0]?.code,
      ).toBe('CSV_MISSING_HEADER');
      expect(
        parseCsvTable('__proto__,b\n1,2', VALID_LIMITS, { sourceLabel: 'proto.csv' })
          .errors.entries[0]?.code,
      ).toBe('FORBIDDEN_OBJECT_KEY');
      expect(
        parseCsvTable('constructor,b\n1,2', VALID_LIMITS, { sourceLabel: 'ctor.csv' })
          .errors.entries[0]?.code,
      ).toBe('FORBIDDEN_OBJECT_KEY');

      const extraAndMissing = parseCsvTable('a,extraCol\n1,2', VALID_LIMITS, {
        sourceLabel: 'cols.csv',
        requiredColumns: ['a', 'requiredB'],
      });
      expect(extraAndMissing.ok).toBe(false);
      expect(extraAndMissing.errors.entries.map((e) => e.code)).toContain(
        'CSV_MISSING_HEADER',
      );
      expect(extraAndMissing.warnings.entries.map((w) => w.code)).toContain(
        'CSV_UNKNOWN_COLUMN',
      );
    });

    it('rejects entire CSV rows containing overlong fields including EOF rows without trailing newline', () => {
      const limits: BacktestImportLimits = { ...VALID_LIMITS, maxFieldLength: 8 };
      const csv = 'id,note\ngood,ok\nbad1,123456789\ngood2,fine\nbadEof,abcdefghi';
      const parsed = parseCsvTable(csv, limits, { sourceLabel: 'long.csv' });

      expect(parsed.ok).toBe(false);
      expect(parsed.rows.map((r) => r.values.id)).toEqual(['good', 'good2']);
      expect(
        parsed.errors.entries.filter((e) => e.code === 'FIELD_LENGTH_LIMIT_EXCEEDED'),
      ).toHaveLength(2);
    });

    it('enforces row count, column count, and byte-size limits and emits LARGE_INPUT_WARNING', () => {
      const rowLimits: BacktestImportLimits = { ...VALID_LIMITS, maxRowsPerTable: 1 };
      const tooManyRows = parseCsvTable('id\n1\n2\n', rowLimits, {
        sourceLabel: 'rows.csv',
      });
      expect(tooManyRows.ok).toBe(false);
      expect(tooManyRows.errors.entries.map((e) => e.code)).toContain(
        'ROW_LIMIT_EXCEEDED',
      );

      const mismatch = parseCsvTable('a,b\n1,2,3\n', VALID_LIMITS, {
        sourceLabel: 'cols.csv',
      });
      expect(mismatch.ok).toBe(false);
      expect(mismatch.errors.entries[0]?.code).toBe('CSV_COLUMN_COUNT_MISMATCH');

      const byteLimits: BacktestImportLimits = {
        ...VALID_LIMITS,
        warnFileBytes: 10,
        maxFileBytes: 20,
      };
      const warned = parseCsvTable('a,b\n1234,5678', byteLimits, {
        sourceLabel: 'warn.csv',
      });
      expect(warned.ok).toBe(true);
      expect(warned.warnings.entries[0]?.code).toBe('LARGE_INPUT_WARNING');

      const rejected = parseCsvTable('a,b\n1234567890,1234567890', byteLimits, {
        sourceLabel: 'huge.csv',
      });
      expect(rejected.ok).toBe(false);
      expect(rejected.errors.entries[0]?.code).toBe('INPUT_SIZE_LIMIT_EXCEEDED');
    });

    it('propagates truncated CSV error and warning counts in O(1) without fabricating entries and respects maxErrors=0', () => {
      const extraCols = ['x1', 'x2', 'x3', 'x4', 'x5'];
      const relHeaders = [...BACKTEST_CSV_REQUIRED_COLUMNS.releases, ...extraCols];
      const badRelRows = [
        ['bad_col_count'],
        ['bad_col_count_2'],
        ['bad_col_count_3'],
        ['bad_col_count_4'],
      ];
      const bundle: BacktestCsvBundleInput = {
        datasetId: 'ds_trunc_test',
        releasesCsv: makeCsv(relHeaders, badRelRows),
        forecastsCsv: makeCsv(BACKTEST_CSV_REQUIRED_COLUMNS.forecasts, []),
        marketSnapshotsCsv: makeCsv(BACKTEST_CSV_REQUIRED_COLUMNS.market_snapshots, []),
      };

      const res = importHistoricalBacktestCsv(bundle, {
        evaluationAsOfUtcMs: EVAL_AS_OF_MS,
        mode: 'strict',
        limits: { maxErrors: 1, maxWarnings: 1 },
      });

      expect(res.ok).toBe(false);
      expect(res.dataset).toBeNull();
      expect(res.report.errors.totalCount).toBe(4);
      expect(res.report.errors.truncated).toBe(true);
      expect(res.report.errors.entries).toHaveLength(1);
      expect(res.report.errors.entries[0]?.code).toBe('CSV_COLUMN_COUNT_MISMATCH');

      // 5 CSV_UNKNOWN_COLUMN warnings + 1 DIAGNOSTICS_TRUNCATED warning
      expect(res.report.warnings.totalCount).toBe(6);
      expect(res.report.warnings.truncated).toBe(true);
      expect(res.report.warnings.entries).toHaveLength(1);

      const zeroCap = importHistoricalBacktestCsv(bundle, {
        evaluationAsOfUtcMs: EVAL_AS_OF_MS,
        mode: 'strict',
        limits: { maxErrors: 0, maxWarnings: 0 },
      });
      expect(zeroCap.ok).toBe(false);
      expect(zeroCap.report.errors.totalCount).toBe(4);
      expect(zeroCap.report.errors.entries).toHaveLength(0);
      expect(zeroCap.report.errors.truncated).toBe(true);
      expect(zeroCap.report.warnings.totalCount).toBe(6);
      expect(zeroCap.report.warnings.entries).toHaveLength(0);
      expect(zeroCap.report.warnings.truncated).toBe(true);

      const collector = createBoundedDiagnosticCollector<string>(2);
      collector.push('a');
      collector.addOmittedCount(50);
      expect(collector.getTotalCount()).toBe(51);
      expect(collector.isTruncated()).toBe(true);
      expect(collector.finalize()).toEqual({
        totalCount: 51,
        truncated: true,
        maxRetained: 2,
        entries: ['a'],
      });
    });

    it('safely formats unusual limit override values without throwing', () => {
      const nullProto = Object.create(null);
      const throwingObj = {
        toString() {
          throw new Error('boom');
        },
      };
      for (const bad of [
        nullProto,
        Symbol('s'),
        BigInt(12),
        () => 1,
        throwingObj,
      ]) {
        const res = resolveImportLimits({
          maxFileBytes: bad as unknown as number,
        });
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.error.code).toBe('INVALID_CONFIG');
        }
      }
      expect(measureUtf8ByteLength('€')).toBe(3);
      expect(computeContentFingerprint('abc')).toBe(computeContentFingerprint('abc'));
      expect(computeContentFingerprint('abc')).not.toBe(
        computeContentFingerprint('abd'),
      );
    });
  });

  describe('2. JSON safety, forbidden keys, nesting depth & invalid root collections', () => {
    it('strips UTF-8 BOM and parses valid JSON cleanly', () => {
      const parsed = parseJsonSafely('\uFEFF{"ok":true,"n":0}', VALID_LIMITS);
      expect(parsed.ok).toBe(true);
      if (parsed.ok) {
        expect(parsed.value).toEqual({ ok: true, n: 0 });
      }
    });

    it('rejects empty JSON, syntax errors, forbidden prototype keys, nesting depth, field length, and byte limits', () => {
      const empty = parseJsonSafely('   ', VALID_LIMITS);
      expect(empty.ok).toBe(false);
      if (!empty.ok) expect(empty.errors[0]?.code).toBe('JSON_SYNTAX_ERROR');

      const syntax = parseJsonSafely('{bad json', VALID_LIMITS);
      expect(syntax.ok).toBe(false);
      if (!syntax.ok) expect(syntax.errors[0]?.code).toBe('JSON_SYNTAX_ERROR');

      for (const key of ['__proto__', 'constructor', 'prototype']) {
        const res = parseJsonSafely(`{"nested":{"${key}":{"polluted":true}}}`, VALID_LIMITS);
        expect(res.ok).toBe(false);
        if (!res.ok) expect(res.errors[0]?.code).toBe('FORBIDDEN_OBJECT_KEY');
      }

      const deep = parseJsonSafely('{"a":{"b":{"c":1}}}', {
        ...VALID_LIMITS,
        maxJsonDepth: 2,
      });
      expect(deep.ok).toBe(false);
      if (!deep.ok) expect(deep.errors[0]?.code).toBe('JSON_NESTING_DEPTH_EXCEEDED');

      const longVal = parseJsonSafely('{"k":"123456789"}', {
        ...VALID_LIMITS,
        maxFieldLength: 5,
      });
      expect(longVal.ok).toBe(false);
      if (!longVal.ok) expect(longVal.errors[0]?.code).toBe('FIELD_LENGTH_LIMIT_EXCEEDED');

      const bigPayload = parseJsonSafely('{"a":"0123456789"}', {
        ...VALID_LIMITS,
        warnFileBytes: 5,
        maxFileBytes: 10,
      });
      expect(bigPayload.ok).toBe(false);
      if (!bigPayload.ok) expect(bigPayload.errors[0]?.code).toBe('INPUT_SIZE_LIMIT_EXCEEDED');
    });

    it('returns dataset: null for unsupported schemaVersion, non-object roots, and missing/null/non-array collections in BOTH strict and quarantine modes', () => {
      const badRoots = [
        '[]',
        '"hello"',
        '42',
        'null',
        JSON.stringify({ schemaVersion: '9.9', datasetId: 'ds_ok', releases: [], forecasts: [], marketSnapshots: [] }),
        JSON.stringify({ schemaVersion: '1.0', datasetId: 'ds_ok', forecasts: [], marketSnapshots: [] }),
        JSON.stringify({ schemaVersion: '1.0', datasetId: 'ds_ok', releases: null, forecasts: [], marketSnapshots: [] }),
        JSON.stringify({ schemaVersion: '1.0', datasetId: 'ds_ok', releases: [], forecasts: 'bad', marketSnapshots: [] }),
        JSON.stringify({ schemaVersion: '1.0', datasetId: 'ds_ok', releases: [], forecasts: [], marketSnapshots: {} }),
      ];

      for (const mode of ['strict', 'quarantine'] as const) {
        for (const payload of badRoots) {
          const res = importHistoricalBacktestJson(payload, {
            evaluationAsOfUtcMs: EVAL_AS_OF_MS,
            mode,
          });
          expect(res.ok).toBe(false);
          expect(res.dataset).toBeNull();
          expect(
            res.report.errors.entries.some(
              (e) =>
                e.code === 'JSON_INVALID_ROOT' ||
                e.code === 'UNSUPPORTED_SCHEMA_VERSION',
            ),
          ).toBe(true);
        }
      }
    });
  });

  describe('3. Strict numeric & UTC / Eastern timestamp validation', () => {
    it('preserves zero, normalizes -0 to +0, never imputes missing tokens, and rejects invalid numeric formats', () => {
      const zero = parseStrictNullableNumber(0);
      expect(zero.ok).toBe(true);
      if (zero.ok) expect(Object.is(zero.value, 0)).toBe(true);

      const negZeroNum = parseStrictNullableNumber(-0);
      expect(negZeroNum.ok).toBe(true);
      if (negZeroNum.ok) expect(Object.is(negZeroNum.value, 0)).toBe(true);

      const negZeroStr = parseStrictNullableNumber('-0.0');
      expect(negZeroStr.ok).toBe(true);
      if (negZeroStr.ok) expect(Object.is(negZeroStr.value, 0)).toBe(true);

      for (const missing of [null, undefined, '', '   ', 'null', 'N/A', 'na']) {
        const res = parseStrictNullableNumber(missing);
        expect(res).toEqual({ ok: true, value: null });
      }

      expect(parseStrictNullableNumber('1.5e2')).toEqual({ ok: true, value: 150 });
      expect(parseStrictNullableNumber('-2.5e-2')).toEqual({ ok: true, value: -0.025 });

      for (const bad of ['1,234', '$1.10', '2.3%', '-', 'NaN', 'Infinity', NaN, Infinity, true, {}]) {
        const res = parseStrictNullableNumber(bad);
        expect(res.ok).toBe(false);
        if (!res.ok) expect(res.code).toBe('INVALID_NUMERIC_VALUE');
      }

      const priceZero = parseStrictNullableNumber(0, { positiveOnly: true });
      expect(priceZero.ok).toBe(false);
      if (!priceZero.ok) expect(priceZero.code).toBe('INVALID_PRICE');

      const priceNeg = parseStrictNullableNumber('-1.08', { positiveOnly: true });
      expect(priceNeg.ok).toBe(false);
      if (!priceNeg.ok) expect(priceNeg.code).toBe('INVALID_PRICE');

      const revNeg = parseStrictNullableNumber(-1, { nonNegativeOnly: true, integerOnly: true });
      expect(revNeg.ok).toBe(false);
      const revFrac = parseStrictNullableNumber(1.5, { nonNegativeOnly: true, integerOnly: true });
      expect(revFrac.ok).toBe(false);
    });

    it('validates explicit UTC offsets, epoch ms, -0 normalization, seconds heuristic, and bare timestamps', () => {
      const z = parseBacktestUtcTimestamp('2026-01-09T13:30:00Z');
      const offset = parseBacktestUtcTimestamp('2026-01-09T08:30:00-05:00');
      expect(z.ok && offset.ok).toBe(true);
      if (z.ok && offset.ok) {
        expect(z.utcMs).toBe(SCHED_MS);
        expect(offset.utcMs).toBe(SCHED_MS);
      }

      // 0 / -0 UTC (1970-01-01T00:00:00Z) formats to 1969-12-31T19:00:00-05:00 in America/New_York,
      // which falls below MIN_SUPPORTED_YEAR (1970) in releaseTimezoneService.ts.
      const zeroEpoch = parseBacktestUtcTimestamp(0);
      const negZeroEpoch = parseBacktestUtcTimestamp(-0);
      expect(negZeroEpoch).toEqual(zeroEpoch);
      expect(negZeroEpoch.ok).toBe(false);
      if (!negZeroEpoch.ok) {
        expect(negZeroEpoch.code).toBe('INVALID_CALENDAR_DATE');
        expect(negZeroEpoch.message).toContain('1969');
        expect(negZeroEpoch.message).not.toContain('-0');
      }

      const epochSec = parseBacktestUtcTimestamp(1_767_965_400);
      expect(epochSec.ok).toBe(false);
      if (!epochSec.ok) expect(epochSec.code).toBe('SUSPECTED_EPOCH_SECONDS');

      const epochSecDisabled = parseBacktestUtcTimestamp(1_767_965_400, {
        rejectProbableEpochSeconds: false,
      });
      expect(epochSecDisabled.ok).toBe(true);

      const bare = parseBacktestUtcTimestamp('2026-01-09T08:30:00');
      expect(bare.ok).toBe(false);
      if (!bare.ok) expect(bare.code).toBe('MISSING_TIMEZONE_SUFFIX');

      const badLeap = parseBacktestUtcTimestamp('2026-02-29T12:00:00Z');
      expect(badLeap.ok).toBe(false);
      if (!badLeap.ok) expect(badLeap.code).toBe('INVALID_CALENDAR_DATE');

      expect(parseBacktestUtcTimestamp('', { allowEmpty: true })).toEqual({
        ok: true,
        utcMs: null,
        utcIso: null,
        sourceKind: 'missing',
      });
    });

    it('detects Eastern DST spring-forward gaps and fall-back ambiguity', () => {
      const springGap = parseBacktestEasternWallClockTimestamp('2026-03-08 02:30:00');
      expect(springGap.ok).toBe(false);
      if (!springGap.ok) expect(springGap.code).toBe('NON_EXISTENT_DST_TIME');

      const fallAmbiguous = parseBacktestEasternWallClockTimestamp('2026-11-01 01:30:00');
      expect(fallAmbiguous.ok).toBe(false);
      if (!fallAmbiguous.ok) expect(fallAmbiguous.code).toBe('AMBIGUOUS_DST_TIME');

      const preferEdt = parseBacktestEasternWallClockTimestamp('2026-11-01 01:30:00', {
        disambiguation: 'prefer_edt',
      });
      const preferEst = parseBacktestEasternWallClockTimestamp('2026-11-01 01:30:00', {
        disambiguation: 'prefer_est',
      });
      expect(preferEdt.ok && preferEst.ok).toBe(true);
      if (preferEdt.ok && preferEst.ok && preferEdt.utcMs !== null && preferEst.utcMs !== null) {
        expect(preferEst.utcMs - preferEdt.utcMs).toBe(60 * 60 * 1000);
      }
    });
  });

  describe('4. Provenance URL validation, inheritance & JSON release fallback', () => {
    it('accepts official DNS URLs, warns on http:, and rejects dangerous schemes, credentials, and unsafe hosts', () => {
      expect(validateProvenanceUrl(BLS_URL)).toMatchObject({
        ok: true,
        protocol: 'https:',
        warningCode: null,
      });
      expect(validateProvenanceUrl(FRED_URL)).toMatchObject({ ok: true });
      expect(validateProvenanceUrl(FED_URL)).toMatchObject({ ok: true });

      const httpUrl = validateProvenanceUrl('http://www.bls.gov/news.release/empsit.nr0.htm');
      expect(httpUrl).toMatchObject({
        ok: true,
        protocol: 'http:',
        warningCode: 'HTTP_PROVENANCE_URL',
      });
      const httpDisallowed = validateProvenanceUrl(
        'http://www.bls.gov/news.release/empsit.nr0.htm',
        { allowHttp: false },
      );
      expect(httpDisallowed.ok).toBe(false);
      if (!httpDisallowed.ok) expect(httpDisallowed.code).toBe('INVALID_PROVENANCE_URL');

      for (const bad of [
        'javascript:alert(1)',
        'data:text/html,<script>1</script>',
        'ftp://www.bls.gov/file.csv',
        'file:///etc/passwd',
        'https://user:pass@www.bls.gov/news.release',
        'https://localhost/news.release',
        'http://127.0.0.1/news.release',
        'http://2130706433/news.release',
        'http://0x7f.1/news.release',
        'https://[::1]/news.release',
        'https://service.internal/data',
        'https://printer.local/data',
        'https://intranet/data',
        'https://www.bls.gov./data',
        'https://www..bls.gov/data',
      ]) {
        const res = validateProvenanceUrl(bad);
        expect(res.ok, `Expected "${bad}" to be rejected`).toBe(false);
        if (!res.ok) expect(res.code).toBe('INVALID_PROVENANCE_URL');
      }

      const tooLong = validateProvenanceUrl(`https://www.bls.gov/${'a'.repeat(2100)}`);
      expect(tooLong.ok).toBe(false);
      if (!tooLong.ok) expect(tooLong.code).toBe('PROVENANCE_URL_TOO_LONG');
    });

    it('enforces record_only by default and inherits dataset provenance only when allow_dataset_fallback is set', () => {
      const payload = makeJsonEnvelope({
        releases: [makeValidReleaseJson({ sourceUrl: null, revision: { sourceName: '', sourceUrl: null } })],
      });

      const strictDefault = importHistoricalBacktestJson(payload, {
        evaluationAsOfUtcMs: EVAL_AS_OF_MS,
        mode: 'strict',
      });
      expect(strictDefault.ok).toBe(false);
      expect(strictDefault.dataset).toBeNull();
      expect(
        strictDefault.report.errors.entries.map((e) => e.code),
      ).toContain('MISSING_PROVENANCE_SOURCE');

      const inherited = importHistoricalBacktestJson(payload, {
        evaluationAsOfUtcMs: EVAL_AS_OF_MS,
        mode: 'strict',
        provenanceInheritance: 'allow_dataset_fallback',
      });
      expect(inherited.ok).toBe(true);
      expect(inherited.report.provenance.recordsUsingInheritedProvenance).toBe(1);
      expect(
        inherited.report.warnings.entries.map((w) => w.code),
      ).toContain('INHERITED_DATASET_PROVENANCE');
      expect(inherited.dataset?.releases[0].revision.sourceName).toBe('BLS Archive');
      expect(inherited.dataset?.releases[0].revision.sourceUrl).toBe(BLS_URL);
    });

    it('falls back from empty/N/A revision.sourceUrl to raw.sourceUrl, warns on http: once for same URL, and rejects non-string release sourceUrl', () => {
      const httpArchive = 'http://www.bls.gov/archive/empsit.htm';
      const fallbackRes = importHistoricalBacktestJson(
        makeJsonEnvelope({
          releases: [
            makeValidReleaseJson({
              sourceUrl: httpArchive,
              revision: { sourceUrl: 'N/A' },
            }),
          ],
        }),
        { evaluationAsOfUtcMs: EVAL_AS_OF_MS, mode: 'strict' },
      );
      expect(fallbackRes.ok).toBe(true);
      expect(fallbackRes.dataset?.releases[0].sourceUrl).toBe(httpArchive);
      expect(fallbackRes.dataset?.releases[0].revision.sourceUrl).toBe(httpArchive);
      const httpWarnings = fallbackRes.report.warnings.entries.filter(
        (w) => w.code === 'HTTP_PROVENANCE_URL',
      );
      expect(httpWarnings).toHaveLength(1);

      const distinctHttpRes = importHistoricalBacktestJson(
        makeJsonEnvelope({
          releases: [
            makeValidReleaseJson({
              sourceUrl: httpArchive,
              revision: { sourceUrl: BLS_URL },
            }),
          ],
        }),
        { evaluationAsOfUtcMs: EVAL_AS_OF_MS, mode: 'strict' },
      );
      expect(distinctHttpRes.ok).toBe(true);
      expect(
        distinctHttpRes.report.warnings.entries.filter(
          (w) => w.code === 'HTTP_PROVENANCE_URL',
        ),
      ).toHaveLength(1);

      const nonStringReleaseUrl = importHistoricalBacktestJson(
        makeJsonEnvelope({
          releases: [
            makeValidReleaseJson({
              sourceUrl: 12345,
              revision: { sourceUrl: BLS_URL },
            }),
          ],
        }),
        { evaluationAsOfUtcMs: EVAL_AS_OF_MS, mode: 'strict' },
      );
      expect(nonStringReleaseUrl.ok).toBe(false);
      expect(nonStringReleaseUrl.report.errors.entries.map((e) => e.code)).toContain(
        'INVALID_PROVENANCE_URL',
      );
    });
  });

  describe('5. Dataset integrity: revisions, anchors, orphans, anti-lookahead & duplicates', () => {
    it('validates rev0 + rev1 revisions, flags orphan rev1 without rev0, and enforces vintage/status/timestamp consistency', () => {
      const validWithRev1 = importHistoricalBacktestJson(
        makeJsonEnvelope({
          releases: [
            makeValidReleaseJson(),
            makeValidReleaseJson({
              releaseStatus: 'revised',
              actualValue: 215,
              sourcePublishedUtc: REV1_PUB_ISO,
              revision: {
                revisionNumber: 1,
                vintageStatus: 'revised',
                revisedFromValue: 205,
                sourcePublishedUtc: REV1_PUB_ISO,
              },
            }),
          ],
        }),
        { evaluationAsOfUtcMs: EVAL_AS_OF_MS, mode: 'strict' },
      );
      expect(validWithRev1.ok).toBe(true);
      expect(validWithRev1.report.counts.releases.firstReleaseCount).toBe(1);
      expect(validWithRev1.report.counts.releases.revisedCount).toBe(1);
      expect(validWithRev1.report.counts.releases.orphanRevisionCount).toBe(0);

      const orphanRev = importHistoricalBacktestJson(
        makeJsonEnvelope({
          releases: [
            makeValidReleaseJson({
              releaseStatus: 'revised',
              sourcePublishedUtc: REV1_PUB_ISO,
              revision: {
                revisionNumber: 1,
                vintageStatus: 'revised',
                revisedFromValue: 205,
                sourcePublishedUtc: REV1_PUB_ISO,
              },
            }),
          ],
          marketSnapshots: [
            makeValidSnapshotJson({ releaseTimestampUtc: SCHED_ISO }),
          ],
        }),
        { evaluationAsOfUtcMs: EVAL_AS_OF_MS, mode: 'strict' },
      );
      expect(orphanRev.ok).toBe(true);
      expect(orphanRev.report.counts.releases.orphanRevisionCount).toBe(1);
      expect(orphanRev.report.warnings.entries.map((w) => w.code)).toContain(
        'ORPHAN_REVISION_WITHOUT_REV0',
      );

      const badCombo = importHistoricalBacktestJson(
        makeJsonEnvelope({
          releases: [
            makeValidReleaseJson({
              releaseStatus: 'scheduled',
              actualValue: 200,
              sourcePublishedUtc: '2026-01-09T13:35:00Z',
              revision: {
                revisionNumber: 0,
                vintageStatus: 'revised',
                sourcePublishedUtc: '2026-01-09T13:40:00Z',
              },
            }),
          ],
        }),
        { evaluationAsOfUtcMs: EVAL_AS_OF_MS, mode: 'strict' },
      );
      const codes = badCombo.report.errors.entries.map((e) => e.code);
      expect(codes).toContain('INVALID_VINTAGE_CONSISTENCY');
      expect(codes).toContain('RELEASE_STATUS_ACTUAL_MISMATCH');
      expect(codes).toContain('CONFLICTING_RELEASE_TIMESTAMPS');
    });

    it('rejects orphan snapshots, mismatched snapshot anchors, and collectedAt before release', () => {
      const res = importHistoricalBacktestJson(
        makeJsonEnvelope({
          marketSnapshots: [
            makeValidSnapshotJson({
              snapshotId: 'snap_orphan',
              releaseId: 'rel_missing',
            }),
            makeValidSnapshotJson({
              snapshotId: 'snap_bad_anchor',
              pairSymbol: 'USDJPY',
              releaseTimestampUtc: '2026-01-09T13:31:00Z',
            }),
            makeValidSnapshotJson({
              snapshotId: 'snap_early_collect',
              pairSymbol: 'DXY',
              collectedAtUtc: '2026-01-09T13:29:00Z',
            }),
          ],
        }),
        { evaluationAsOfUtcMs: EVAL_AS_OF_MS, mode: 'strict' },
      );
      expect(res.ok).toBe(false);
      expect(res.report.counts.marketSnapshots.rejected).toBe(3);
      const codes = res.report.errors.entries.map((e) => e.code);
      expect(codes).toContain('MISSING_RELEASE_REFERENCE');
      expect(codes).toContain('SNAPSHOT_TIMESTAMP_MISMATCH');
      expect(codes).toContain('COLLECTED_BEFORE_RELEASE');
    });

    it('enforces anti-lookahead on submittedAtUtc, informationCutoffUtc, and future evaluation clocks', () => {
      const lookAhead = importHistoricalBacktestJson(
        makeJsonEnvelope({
          forecasts: [
            makeValidForecastJson({
              forecastId: 'fc_after_rel',
              submittedAtUtc: SCHED_ISO,
            }),
            makeValidForecastJson({
              forecastId: 'fc_cutoff_after_submit',
              usdPairScope: 'DXY',
              informationCutoffUtc: '2026-01-09T12:30:00Z',
            }),
            makeValidForecastJson({
              forecastId: 'fc_future',
              usdPairScope: 'USDJPY',
              submittedAtUtc: '2026-04-01T00:00:00Z',
            }),
          ],
        }),
        { evaluationAsOfUtcMs: EVAL_AS_OF_MS, mode: 'strict' },
      );
      expect(lookAhead.ok).toBe(false);
      const codes = lookAhead.report.errors.entries.map((e) => e.code);
      expect(codes).toContain('LOOK_AHEAD_FORECAST_AFTER_RELEASE');
      expect(codes).toContain('LOOK_AHEAD_INFORMATION_CUTOFF');
      expect(codes).toContain('FUTURE_FORECAST_AFTER_EVALUATION');

      const missingPubRequired = importHistoricalBacktestJson(
        makeJsonEnvelope({
          releases: [
            makeValidReleaseJson({
              sourcePublishedUtc: null,
              revision: { sourcePublishedUtc: null },
            }),
          ],
        }),
        {
          evaluationAsOfUtcMs: EVAL_AS_OF_MS,
          mode: 'strict',
          requireSourcePublishedUtc: true,
        },
      );
      expect(missingPubRequired.ok).toBe(false);
      expect(missingPubRequired.report.errors.entries.map((e) => e.code)).toContain(
        'MISSING_SOURCE_PUBLISHED_TIMESTAMP',
      );
    });

    it('handles exact duplicates, conflicting duplicates, order invariance, and cross-key conflict reconciliation without double counting', () => {
      const snapA = makeValidSnapshotJson({ snapshotId: 'snap_1', pairSymbol: 'EURUSD' });
      const snapACopy = makeValidSnapshotJson({ snapshotId: 'snap_1', pairSymbol: 'EURUSD' });
      const snapBConflict = makeValidSnapshotJson({
        snapshotId: 'snap_2',
        pairSymbol: 'EURUSD',
        priceAt1h: 1.085,
      });

      const forward = importHistoricalBacktestJson(
        makeJsonEnvelope({ marketSnapshots: [snapA, snapACopy, snapBConflict] }),
        { evaluationAsOfUtcMs: EVAL_AS_OF_MS, mode: 'quarantine' },
      );
      const reversed = importHistoricalBacktestJson(
        makeJsonEnvelope({ marketSnapshots: [snapBConflict, snapACopy, snapA] }),
        { evaluationAsOfUtcMs: EVAL_AS_OF_MS, mode: 'quarantine' },
      );

      expect(forward.ok).toBe(false);
      expect(forward.report.counts.marketSnapshots.exactDuplicates).toBe(0);
      expect(forward.report.counts.marketSnapshots.rejected).toBe(3);
      expect(forward.report.counts.marketSnapshots.accepted).toBe(0);
      expect(forward.report.duplicates.entries.every((d) => d.kind === 'conflicting')).toBe(true);
      expect(forward.report.duplicates.entries.every((d) => d.bothRecordsExcluded)).toBe(true);
      expect(reversed.report.counts.marketSnapshots).toEqual(
        forward.report.counts.marketSnapshots,
      );
      expect(reversed.dataset).toEqual(forward.dataset);

      const pureExact = importHistoricalBacktestJson(
        makeJsonEnvelope({ marketSnapshots: [snapA, snapACopy] }),
        { evaluationAsOfUtcMs: EVAL_AS_OF_MS, mode: 'strict' },
      );
      expect(pureExact.ok).toBe(true);
      expect(pureExact.report.counts.marketSnapshots.exactDuplicates).toBe(1);
      expect(pureExact.report.counts.marketSnapshots.accepted).toBe(1);
      expect(pureExact.report.warnings.entries.map((w) => w.code)).toContain(
        'EXACT_DUPLICATE_SKIPPED',
      );
    });
  });

  describe('6. Owner filtering, multi-owner diagnostics & DXY/FX instruments', () => {
    it('classifies all 14 canonical symbols and rejects invalid wrappers and DXY as indicatorId', () => {
      expect(classifyUsdMarketInstrument('DXY')).toEqual({
        ok: true,
        instrument: {
          symbol: 'DXY',
          instrumentKind: 'usd_index',
          quoteConvention: 'usd_strengthens_with_price',
        },
      });
      expect(classifyUsdMarketInstrument('eur/usd')).toEqual({
        ok: true,
        instrument: {
          symbol: 'EURUSD',
          instrumentKind: 'fx_pair_inverse',
          quoteConvention: 'usd_weakens_with_price',
        },
      });
      for (const direct of [
        'USDJPY',
        'USDCAD',
        'USDCHF',
        'USDMXN',
        'USDSGD',
        'USDNOK',
        'USDSEK',
        'USDTRY',
        'USDZAR',
      ]) {
        const res = classifyUsdMarketInstrument(direct);
        expect(res.ok && res.instrument.instrumentKind === 'fx_pair_direct').toBe(true);
      }
      for (const inverse of ['EURUSD', 'GBPUSD', 'AUDUSD', 'NZDUSD']) {
        const res = classifyUsdMarketInstrument(inverse);
        expect(res.ok && res.instrument.instrumentKind === 'fx_pair_inverse').toBe(true);
      }
      for (const bad of ['$DXY', 'D-X-Y', 'DX-Y.NYB', 'ICE:DXY', 'EUR_USD', 'EURGBP', '']) {
        expect(classifyUsdMarketInstrument(bad).ok).toBe(false);
      }

      const dxyAsIndicator = importHistoricalBacktestJson(
        makeJsonEnvelope({
          releases: [makeValidReleaseJson({ indicatorId: 'DXY' })],
        }),
        { evaluationAsOfUtcMs: EVAL_AS_OF_MS, mode: 'strict' },
      );
      expect(dxyAsIndicator.ok).toBe(false);
      expect(dxyAsIndicator.report.errors.entries.map((e) => e.code)).toContain(
        'INVALID_INSTRUMENT_DOMAIN',
      );
    });

    it('tracks distinctOwnersInInput across rejected forecasts and slices unreferenced releases/snapshots under ownerFilter', () => {
      const payload = makeJsonEnvelope({
        releases: [
          makeValidReleaseJson({ releaseId: 'rel_1' }),
          makeValidReleaseJson({ releaseId: 'rel_2', referencePeriod: '2026-02' }),
        ],
        forecasts: [
          makeValidForecastJson({
            forecastId: 'fc_alice',
            ownerId: 'owner_alice',
            releaseId: 'rel_1',
            usdPairScope: 'EURUSD',
          }),
          makeValidForecastJson({
            forecastId: 'fc_bob',
            ownerId: 'owner_bob',
            releaseId: 'rel_2',
            referencePeriod: '2026-02',
            usdPairScope: 'DXY',
          }),
          makeValidForecastJson({
            forecastId: 'fc_charlie_bad',
            ownerId: 'owner_charlie',
            releaseId: 'rel_1',
            submittedAtUtc: 'invalid',
          }),
        ],
        marketSnapshots: [
          makeValidSnapshotJson({
            snapshotId: 'snap_1',
            releaseId: 'rel_1',
            pairSymbol: 'EURUSD',
          }),
          makeValidSnapshotJson({
            snapshotId: 'snap_2',
            releaseId: 'rel_2',
            pairSymbol: 'DXY',
          }),
        ],
      });

      const filtered = importHistoricalBacktestJson(payload, {
        evaluationAsOfUtcMs: EVAL_AS_OF_MS,
        mode: 'quarantine',
        ownerFilter: ['owner_alice'],
      });
      expect(filtered.report.multiOwner.distinctOwnersInInput).toEqual([
        'owner_alice',
        'owner_bob',
        'owner_charlie',
      ]);
      expect(filtered.report.multiOwner.distinctOwnersAccepted).toEqual([
        'owner_alice',
      ]);
      expect(filtered.report.multiOwner.ownerFilter.matchedOwners).toEqual([
        'owner_alice',
      ]);
      expect(filtered.report.multiOwner.ownerFilter.excludedOwners).toEqual([
        'owner_bob',
        'owner_charlie',
      ]);
      expect(filtered.report.multiOwner.ownerFilter.filteredOutForecastCount).toBe(1);
      expect(
        filtered.report.multiOwner.ownerFilter.filteredOutUnreferencedReleaseCount,
      ).toBe(1);
      expect(
        filtered.report.multiOwner.ownerFilter.filteredOutUnreferencedSnapshotCount,
      ).toBe(1);
      expect(filtered.dataset?.releases.map((r) => r.releaseId)).toEqual(['rel_1']);
      expect(filtered.dataset?.marketSnapshots.map((s) => s.snapshotId)).toEqual([
        'snap_1',
      ]);
      expect(filtered.report.warnings.entries.map((w) => w.code)).toContain(
        'UNUSED_RELEASE_OR_SNAPSHOT_EXCLUDED_BY_OWNER_FILTER',
      );
    });
  });

  describe('7. Strict vs quarantine, fatal config, zero imputation & isolation', () => {
    it('returns dataset: null in both strict and quarantine modes for invalid evaluationAsOfUtcMs, datasetId, or ownerFilter', () => {
      const payload = makeJsonEnvelope();
      for (const mode of ['strict', 'quarantine'] as const) {
        const badEval = importHistoricalBacktestJson(payload, {
          evaluationAsOfUtcMs: Number.NaN,
          mode,
        });
        expect(badEval.ok).toBe(false);
        expect(badEval.dataset).toBeNull();
        expect(Number.isNaN(badEval.report.evaluationAsOfUtcMs)).toBe(true);
        expect(badEval.report.errors.entries.map((e) => e.code)).toContain(
          'INVALID_EVALUATION_TIMESTAMP',
        );

        const badId = importHistoricalBacktestJson(payload, {
          evaluationAsOfUtcMs: EVAL_AS_OF_MS,
          datasetId: 'bad id with spaces!',
          mode,
        });
        expect(badId.ok).toBe(false);
        expect(badId.dataset).toBeNull();
        expect(badId.report.provenance.datasetId).toBe('');
        expect(badId.report.errors.entries.map((e) => e.code)).toContain(
          'INVALID_ID',
        );

        const emptyOwnerFilter = importHistoricalBacktestJson(payload, {
          evaluationAsOfUtcMs: EVAL_AS_OF_MS,
          ownerFilter: [],
          mode,
        });
        expect(emptyOwnerFilter.ok).toBe(false);
        expect(emptyOwnerFilter.dataset).toBeNull();
        expect(emptyOwnerFilter.report.errors.entries.map((e) => e.code)).toContain(
          'INVALID_OWNER_FILTER',
        );
      }
    });

    it('isolates recoverable row errors in quarantine mode, preserves nulls without imputation, and feeds cleanly into runHistoricalBacktest', () => {
      const payload = makeJsonEnvelope({
        releases: [
          makeValidReleaseJson({
            previousPeriodValue: null,
            consensusValue: null,
          }),
        ],
        forecasts: [
          makeValidForecastJson({ forecastId: 'fc_ok', forecastValue: null, forecastRangeLow: null, forecastRangeHigh: null }),
          makeValidForecastJson({ forecastId: 'fc_bad', usdPairScope: 'EURGBP' }),
        ],
        marketSnapshots: [
          makeValidSnapshotJson({ priceAt4h: null, collectedAtUtc: null }),
        ],
      });

      const strictRes = importHistoricalBacktestJson(payload, {
        evaluationAsOfUtcMs: EVAL_AS_OF_MS,
        mode: 'strict',
      });
      expect(strictRes.ok).toBe(false);
      expect(strictRes.dataset).toBeNull();

      const quarantineRes = importHistoricalBacktestJson(payload, {
        evaluationAsOfUtcMs: EVAL_AS_OF_MS,
        mode: 'quarantine',
      });
      expect(quarantineRes.ok).toBe(false);
      expect(quarantineRes.runType).toBe('historical_backtest');
      expect(quarantineRes.verificationTag).toBe('unverified_historical_backtest');
      expect(quarantineRes.dataset).not.toBeNull();
      expect(quarantineRes.dataset?.forecasts).toHaveLength(1);
      expect(quarantineRes.dataset?.releases[0].previousPeriodValue).toBeNull();
      expect(quarantineRes.dataset?.releases[0].consensusValue).toBeNull();
      expect(quarantineRes.dataset?.forecasts[0].forecastValue).toBeNull();
      expect(quarantineRes.dataset?.marketSnapshots[0].priceAt4h).toBeNull();
      expect(quarantineRes.dataset?.marketSnapshots[0].collectedAtUtcMs).toBeNull();
      expect(quarantineRes.report.warnings.entries.map((w) => w.code)).toContain(
        'INCOMPLETE_RECORD_ACCEPTED',
      );

      const bt = runHistoricalBacktest(quarantineRes.dataset!, {
        evaluationAsOfUtcMs: EVAL_AS_OF_MS,
        revisionPolicy: 'initial_release_only',
      });
      expect(bt.runType).toBe('historical_backtest');
      expect(bt.verificationTag).toBe('unverified_historical_backtest');
      expect(bt.rejectedRecords).toEqual([]);
    });
  });

  describe('8. CSV / JSON import parity & static isolation check', () => {
    it('produces equivalent normalized datasets, counts, owner metadata, and instrument breakdowns across CSV and JSON', () => {
      const jsonRes = importHistoricalBacktestJson(
        makeJsonEnvelope({
          datasetId: 'ds_parity_2026',
          releases: [
            makeValidReleaseJson(),
            makeValidReleaseJson({
              releaseStatus: 'revised',
              actualValue: 215,
              sourcePublishedUtc: REV1_PUB_ISO,
              revision: {
                revisionNumber: 1,
                vintageStatus: 'revised',
                revisedFromValue: 205,
                sourcePublishedUtc: REV1_PUB_ISO,
              },
            }),
          ],
          forecasts: [
            makeValidForecastJson({ forecastId: 'fc_1', ownerId: 'owner_a', usdPairScope: 'EURUSD' }),
            makeValidForecastJson({ forecastId: 'fc_2', ownerId: 'owner_b', usdPairScope: 'DXY' }),
          ],
          marketSnapshots: [
            makeValidSnapshotJson({ snapshotId: 'snap_1', pairSymbol: 'EURUSD' }),
            makeValidSnapshotJson({
              snapshotId: 'snap_2',
              pairSymbol: 'DXY',
              priceAtRelease: 103.5,
              priceAt15m: 103.8,
              priceAt30m: 103.9,
              priceAt1h: 104.0,
              priceAt4h: null,
            }),
          ],
        }),
        { evaluationAsOfUtcMs: EVAL_AS_OF_MS, mode: 'strict' },
      );

      const csvRes = importHistoricalBacktestCsv(
        {
          datasetId: 'ds_parity_2026',
          releasesCsv: makeCsv(BACKTEST_CSV_REQUIRED_COLUMNS.releases, [
            makeReleaseCsvRow(),
            makeReleaseCsvRow({
              releaseStatus: 'revised',
              actualValue: '215',
              sourcePublishedUtc: REV1_PUB_ISO,
              revisionNumber: '1',
              vintageStatus: 'revised',
              revisedFromValue: '205',
              revisionSourcePublishedUtc: REV1_PUB_ISO,
            }),
          ]),
          forecastsCsv: makeCsv(BACKTEST_CSV_REQUIRED_COLUMNS.forecasts, [
            makeForecastCsvRow({ forecastId: 'fc_1', ownerId: 'owner_a', usdPairScope: 'EURUSD' }),
            makeForecastCsvRow({ forecastId: 'fc_2', ownerId: 'owner_b', usdPairScope: 'DXY' }),
          ]),
          marketSnapshotsCsv: makeCsv(BACKTEST_CSV_REQUIRED_COLUMNS.market_snapshots, [
            makeSnapshotCsvRow({ snapshotId: 'snap_1', pairSymbol: 'EURUSD' }),
            makeSnapshotCsvRow({
              snapshotId: 'snap_2',
              pairSymbol: 'DXY',
              priceAtRelease: '103.5',
              priceAt15m: '103.8',
              priceAt30m: '103.9',
              priceAt1h: '104.0',
              priceAt4h: '',
            }),
          ]),
        },
        { evaluationAsOfUtcMs: EVAL_AS_OF_MS, mode: 'strict' },
      );

      expect(jsonRes.ok).toBe(true);
      expect(csvRes.ok).toBe(true);
      expect(csvRes.dataset).toEqual(jsonRes.dataset);
      expect(csvRes.report.counts).toEqual(jsonRes.report.counts);
      expect(csvRes.report.multiOwner).toEqual(jsonRes.report.multiOwner);
      expect(csvRes.report.instruments).toEqual(jsonRes.report.instruments);
      expect(csvRes.dataset?.releases[1].revision.sourcePublishedUtcMs).toBe(REV1_PUB_MS);
      expect(csvRes.dataset?.forecasts[0].submittedAtUtcMs).toBe(FC_SUBMIT_MS);
      expect(csvRes.dataset?.forecasts[0].informationCutoffUtcMs).toBe(FC_CUTOFF_MS);
      expect(csvRes.dataset?.marketSnapshots[0].collectedAtUtcMs).toBe(SNAP_COLLECTED_MS);
    });

    it('contains zero runtime Firestore, network, Date.now, or Math.random usage in backtestDataLoader.ts', () => {
      const source = readFileSync(
        resolve(process.cwd(), 'src/services/backtestDataLoader.ts'),
        'utf8',
      );
      const codeOnly = source
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/.*$/gm, '');
      expect(codeOnly).not.toMatch(/firebase|firestore|\bfetch\b|XMLHttpRequest|Date\.now|Math\.random|\beval\b|innerHTML/);
    });
  });
});
