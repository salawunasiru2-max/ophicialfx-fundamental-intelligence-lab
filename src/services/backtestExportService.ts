import type {
  BacktestEvaluatedRecord,
  BacktestHorizon,
  BacktestIndicatorSummary,
  BacktestRevisionPolicy,
  BacktestRunResult,
  BacktestRunType,
  BacktestVerificationTag,
  EconomicForecastMetrics,
  SampleSizeWarning,
  UsdDirectionMetrics,
} from '../types/backtest';
import type {
  BacktestDiagnosticCollection,
  BacktestDuplicateRecordEntry,
  BacktestImportDiagnosticEntry,
  BacktestImportResult,
} from '../types/backtestImport';

/**
 * Pure Historical Backtest Export & Formatting Service (Phase 5 — Stage 3, Step 2).
 *
 * Strictly isolated from Firebase/Firestore, live scoring services, network calls,
 * ambient clocks (Date.now), randomness (Math.random), and browser storage APIs.
 *
 * Pure serialization helpers are separated from `downloadExportedFile`.
 */

export const BACKTEST_EXPORT_SCHEMA_VERSION = '1.0' as const;
export const BACKTEST_EXPORT_TAG = 'local_unverified_export' as const;
export const BACKTEST_EXPORT_RUN_TYPE: BacktestRunType = 'historical_backtest';
export const BACKTEST_EXPORT_VERIFICATION_TAG: BacktestVerificationTag =
  'unverified_historical_backtest';

export const DEFAULT_MAX_SERIALIZATION_WARNINGS = 500;

const CANONICAL_HORIZON_ORDER: Readonly<Record<string, number>> = {
  release: 0,
  '15m': 1,
  '30m': 2,
  '1h': 3,
  '4h': 4,
};

const FORMULA_INJECTION_PREFIX_RE = /^[=+\-@\t\r]/;
const CSV_NEEDS_QUOTING_RE = /[",\r\n]/;

export type BacktestSerializationWarningCode =
  | 'NON_FINITE_NUMBER_NAN'
  | 'NON_FINITE_NUMBER_INFINITY'
  | 'NON_FINITE_NUMBER_NEGATIVE_INFINITY'
  | 'NEGATIVE_ZERO_NORMALIZED'
  | 'INVALID_EVALUATION_TIMESTAMP'
  | 'MISSING_OPTIONAL_FIELD'
  | 'CIRCULAR_REFERENCE_OMITTED'
  | 'NON_JSON_VALUE_NORMALIZED';

export interface BacktestSerializationWarning {
  code: BacktestSerializationWarningCode;
  path: string;
  originalValue: string;
  normalizedValue: string;
  message: string;
}

export interface BacktestSerializationOptions {
  /** Maximum retained serialization warnings (exact total always reported). Default: 500. */
  maxSerializationWarnings?: number;
  /** Whether to include `importResult.dataset` inside JSON exports. Default: true. */
  includeImportDataset?: boolean;
  /** Pretty-print JSON indentation spaces (0 for compact). Default: 2. */
  jsonIndent?: number;
}

export interface BacktestJsonExportInput {
  importResult?: BacktestImportResult | null;
  runResult?: BacktestRunResult | null;
  options?: BacktestSerializationOptions;
}

export interface BacktestJsonExportEnvelope {
  exportSchemaVersion: typeof BACKTEST_EXPORT_SCHEMA_VERSION;
  exportTag: typeof BACKTEST_EXPORT_TAG;
  runType: BacktestRunType;
  verificationTag: BacktestVerificationTag;
  datasetId: string;
  revisionPolicy: BacktestRevisionPolicy | null;
  evaluationAsOfUtcMs: number | null;
  evaluationAsOfIsoUtc: string | null;
  importDatasetIncluded: boolean;
  hasNonFiniteValues: boolean;
  serializationWarningCount: number;
  serializationWarningsTruncated: boolean;
  serializationWarnings: readonly BacktestSerializationWarning[];
  importResult: unknown | null;
  runResult: unknown | null;
}

export interface BacktestSerializedFile {
  content: string;
  mimeType: string;
  suggestedFilename: string;
  byteLength: number;
  hasNonFiniteValues: boolean;
  serializationWarningCount: number;
  serializationWarningsTruncated: boolean;
  warnings: readonly BacktestSerializationWarning[];
}

export interface BrowserDownloadDependencies {
  createObjectURL?: (blob: Blob) => string;
  revokeObjectURL?: (url: string) => void;
  createAnchor?: () => HTMLAnchorElement;
  appendAnchor?: (anchor: HTMLAnchorElement) => void;
  removeAnchor?: (anchor: HTMLAnchorElement) => void;
}

interface WarningCollector {
  add: (warning: BacktestSerializationWarning) => void;
  getTotalCount: () => number;
  isTruncated: () => boolean;
  getEntries: () => readonly BacktestSerializationWarning[];
  hasNonFinite: () => boolean;
}

function compareCodeUnits(a: string, b: string): number {
  if (a < b) {
    return -1;
  }
  if (a > b) {
    return 1;
  }
  return 0;
}

function createWarningCollector(maxRetainedRaw: number): WarningCollector {
  const maxRetained =
    typeof maxRetainedRaw === 'number' &&
    Number.isFinite(maxRetainedRaw) &&
    Number.isInteger(maxRetainedRaw) &&
    maxRetainedRaw >= 0
      ? maxRetainedRaw
      : DEFAULT_MAX_SERIALIZATION_WARNINGS;

  const entries: BacktestSerializationWarning[] = [];
  let totalCount = 0;
  let nonFiniteSeen = false;

  return {
    add(warning: BacktestSerializationWarning) {
      totalCount += 1;
      if (
        warning.code === 'NON_FINITE_NUMBER_NAN' ||
        warning.code === 'NON_FINITE_NUMBER_INFINITY' ||
        warning.code === 'NON_FINITE_NUMBER_NEGATIVE_INFINITY'
      ) {
        nonFiniteSeen = true;
      }
      if (entries.length < maxRetained) {
        entries.push(warning);
      }
    },
    getTotalCount() {
      return totalCount;
    },
    isTruncated() {
      return entries.length < totalCount;
    },
    getEntries() {
      return entries;
    },
    hasNonFinite() {
      return nonFiniteSeen;
    },
  };
}

function computeUtf8ByteLength(text: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(text).byteLength;
  }
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= 0x7f) {
      bytes += 1;
    } else if (code <= 0x7ff) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

function sanitizeFilenameSegment(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);
  return cleaned.length > 0 ? cleaned : 'backtest';
}

function buildExportFilename(
  datasetId: string,
  suffix: string,
  extension: 'json' | 'csv',
): string {
  const safeId = sanitizeFilenameSegment(datasetId);
  return `${safeId}_unverified_${suffix}.${extension}`;
}

function formatEvaluationTimestampMetadata(
  rawMs: number | undefined,
  sourcePath: string,
  collector: WarningCollector,
): {
  evaluationAsOfUtcMs: number | null;
  evaluationAsOfIsoUtc: string | null;
} {
  if (rawMs === undefined) {
    collector.add({
      code: 'MISSING_OPTIONAL_FIELD',
      path: sourcePath,
      originalValue: 'undefined',
      normalizedValue: 'null',
      message: 'evaluationAsOfUtcMs was not provided; exported explicitly as null.',
    });
    return { evaluationAsOfUtcMs: null, evaluationAsOfIsoUtc: null };
  }

  if (typeof rawMs !== 'number') {
    collector.add({
      code: 'INVALID_EVALUATION_TIMESTAMP',
      path: sourcePath,
      originalValue: String(rawMs),
      normalizedValue: 'null',
      message: `Invalid non-numeric evaluationAsOfUtcMs "${String(rawMs)}"; exported explicitly as null.`,
    });
    return { evaluationAsOfUtcMs: null, evaluationAsOfIsoUtc: null };
  }

  if (Number.isNaN(rawMs)) {
    collector.add({
      code: 'NON_FINITE_NUMBER_NAN',
      path: sourcePath,
      originalValue: 'NaN',
      normalizedValue: 'null',
      message: 'evaluationAsOfUtcMs is NaN; exported explicitly as null.',
    });
    collector.add({
      code: 'INVALID_EVALUATION_TIMESTAMP',
      path: sourcePath,
      originalValue: 'NaN',
      normalizedValue: 'null',
      message: 'Invalid evaluationAsOfUtcMs (NaN); ISO timestamp exported as null.',
    });
    return { evaluationAsOfUtcMs: null, evaluationAsOfIsoUtc: null };
  }

  if (rawMs === Number.POSITIVE_INFINITY) {
    collector.add({
      code: 'NON_FINITE_NUMBER_INFINITY',
      path: sourcePath,
      originalValue: 'Infinity',
      normalizedValue: 'null',
      message: 'evaluationAsOfUtcMs is Infinity; exported explicitly as null.',
    });
    collector.add({
      code: 'INVALID_EVALUATION_TIMESTAMP',
      path: sourcePath,
      originalValue: 'Infinity',
      normalizedValue: 'null',
      message: 'Invalid evaluationAsOfUtcMs (Infinity); ISO timestamp exported as null.',
    });
    return { evaluationAsOfUtcMs: null, evaluationAsOfIsoUtc: null };
  }

  if (rawMs === Number.NEGATIVE_INFINITY) {
    collector.add({
      code: 'NON_FINITE_NUMBER_NEGATIVE_INFINITY',
      path: sourcePath,
      originalValue: '-Infinity',
      normalizedValue: 'null',
      message: 'evaluationAsOfUtcMs is -Infinity; exported explicitly as null.',
    });
    collector.add({
      code: 'INVALID_EVALUATION_TIMESTAMP',
      path: sourcePath,
      originalValue: '-Infinity',
      normalizedValue: 'null',
      message: 'Invalid evaluationAsOfUtcMs (-Infinity); ISO timestamp exported as null.',
    });
    return { evaluationAsOfUtcMs: null, evaluationAsOfIsoUtc: null };
  }

  let normalizedMs = rawMs;
  if (Object.is(rawMs, -0)) {
    normalizedMs = 0;
    collector.add({
      code: 'NEGATIVE_ZERO_NORMALIZED',
      path: sourcePath,
      originalValue: '-0',
      normalizedValue: '0',
      message: 'evaluationAsOfUtcMs was -0; normalized to 0.',
    });
  }

  if (!Number.isInteger(normalizedMs) || normalizedMs < 0) {
    collector.add({
      code: 'INVALID_EVALUATION_TIMESTAMP',
      path: sourcePath,
      originalValue: String(rawMs),
      normalizedValue: 'null',
      message: `Invalid evaluationAsOfUtcMs "${String(rawMs)}"; expected non-negative integer UTC milliseconds.`,
    });
    return { evaluationAsOfUtcMs: null, evaluationAsOfIsoUtc: null };
  }

  const parsedDate = new Date(normalizedMs);
  if (Number.isNaN(parsedDate.getTime())) {
    collector.add({
      code: 'INVALID_EVALUATION_TIMESTAMP',
      path: sourcePath,
      originalValue: String(rawMs),
      normalizedValue: 'null',
      message: `evaluationAsOfUtcMs "${String(rawMs)}" is outside representable Date range.`,
    });
    return { evaluationAsOfUtcMs: null, evaluationAsOfIsoUtc: null };
  }

  return {
    evaluationAsOfUtcMs: normalizedMs,
    evaluationAsOfIsoUtc: parsedDate.toISOString(),
  };
}

function sanitizeNumberForJson(
  value: number,
  path: string,
  collector: WarningCollector,
): number | null {
  if (Number.isNaN(value)) {
    collector.add({
      code: 'NON_FINITE_NUMBER_NAN',
      path,
      originalValue: 'NaN',
      normalizedValue: 'null',
      message: `Value at "${path}" is NaN; exported explicitly as null.`,
    });
    return null;
  }
  if (value === Number.POSITIVE_INFINITY) {
    collector.add({
      code: 'NON_FINITE_NUMBER_INFINITY',
      path,
      originalValue: 'Infinity',
      normalizedValue: 'null',
      message: `Value at "${path}" is Infinity; exported explicitly as null.`,
    });
    return null;
  }
  if (value === Number.NEGATIVE_INFINITY) {
    collector.add({
      code: 'NON_FINITE_NUMBER_NEGATIVE_INFINITY',
      path,
      originalValue: '-Infinity',
      normalizedValue: 'null',
      message: `Value at "${path}" is -Infinity; exported explicitly as null.`,
    });
    return null;
  }
  if (Object.is(value, -0)) {
    collector.add({
      code: 'NEGATIVE_ZERO_NORMALIZED',
      path,
      originalValue: '-0',
      normalizedValue: '0',
      message: `Value at "${path}" was -0; normalized to 0.`,
    });
    return 0;
  }
  return value;
}

function sanitizeValueForJson(
  value: unknown,
  path: string,
  collector: WarningCollector,
  ancestors: WeakSet<object>,
): unknown {
  if (value === null) {
    return null;
  }

  const valueType = typeof value;
  if (valueType === 'number') {
    return sanitizeNumberForJson(value as number, path, collector);
  }
  if (valueType === 'string' || valueType === 'boolean') {
    return value;
  }
  if (valueType === 'undefined') {
    collector.add({
      code: 'NON_JSON_VALUE_NORMALIZED',
      path,
      originalValue: 'undefined',
      normalizedValue: 'null',
      message: `Undefined value at "${path}" normalized explicitly to null.`,
    });
    return null;
  }
  if (valueType === 'bigint' || valueType === 'symbol' || valueType === 'function') {
    collector.add({
      code: 'NON_JSON_VALUE_NORMALIZED',
      path,
      originalValue: valueType === 'function' ? '[function]' : String(value),
      normalizedValue: 'null',
      message: `Non-JSON ${valueType} value at "${path}" normalized explicitly to null.`,
    });
    return null;
  }

  if (typeof value === 'object') {
    const obj = value as object;
    if (ancestors.has(obj)) {
      collector.add({
        code: 'CIRCULAR_REFERENCE_OMITTED',
        path,
        originalValue: '[circular]',
        normalizedValue: 'null',
        message: `Circular reference detected at "${path}"; exported explicitly as null.`,
      });
      return null;
    }

    ancestors.add(obj);
    try {
      if (Array.isArray(obj)) {
        return obj.map((item, idx) =>
          sanitizeValueForJson(item, `${path}[${idx}]`, collector, ancestors),
        );
      }

      if (obj instanceof Date) {
        const ms = obj.getTime();
        if (Number.isNaN(ms)) {
          collector.add({
            code: 'NON_FINITE_NUMBER_NAN',
            path,
            originalValue: 'Invalid Date',
            normalizedValue: 'null',
            message: `Invalid Date at "${path}"; exported explicitly as null.`,
          });
          return null;
        }
        return obj.toISOString();
      }

      const record = obj as Record<string, unknown>;
      const sortedKeys = Object.keys(record).sort(compareCodeUnits);
      const output: Record<string, unknown> = {};
      for (const key of sortedKeys) {
        if (
          key === '__proto__' ||
          key === 'constructor' ||
          key === 'prototype'
        ) {
          continue;
        }
        const propVal = record[key];
        if (propVal === undefined) {
          continue;
        }
        output[key] = sanitizeValueForJson(
          propVal,
          path.length > 0 ? `${path}.${key}` : key,
          collector,
          ancestors,
        );
      }
      return output;
    } finally {
      ancestors.delete(obj);
    }
  }

  return null;
}

/**
 * Neutralizes spreadsheet formula injection for untrusted string cells
 * beginning with `=`, `+`, `-`, `@`, tab (`\t`), or carriage return (`\r`).
 */
export function neutralizeCsvFormulaInjection(value: string): string {
  if (FORMULA_INJECTION_PREFIX_RE.test(value)) {
    return `'${value}`;
  }
  return value;
}

function escapeCsvString(raw: string): string {
  const safe = neutralizeCsvFormulaInjection(raw);
  if (CSV_NEEDS_QUOTING_RE.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

function formatCsvCell(
  value: unknown,
  path: string,
  collector: WarningCollector,
): string {
  if (value === null || value === undefined) {
    return '';
  }

  if (typeof value === 'boolean') {
    return value ? 'true' : 'false';
  }

  if (typeof value === 'number') {
    if (Number.isNaN(value)) {
      collector.add({
        code: 'NON_FINITE_NUMBER_NAN',
        path,
        originalValue: 'NaN',
        normalizedValue: 'NaN',
        message: `CSV cell "${path}" contains NaN; emitted explicitly as "NaN".`,
      });
      return 'NaN';
    }
    if (value === Number.POSITIVE_INFINITY) {
      collector.add({
        code: 'NON_FINITE_NUMBER_INFINITY',
        path,
        originalValue: 'Infinity',
        normalizedValue: 'Infinity',
        message: `CSV cell "${path}" contains Infinity; emitted explicitly as "Infinity".`,
      });
      return 'Infinity';
    }
    if (value === Number.NEGATIVE_INFINITY) {
      collector.add({
        code: 'NON_FINITE_NUMBER_NEGATIVE_INFINITY',
        path,
        originalValue: '-Infinity',
        normalizedValue: "'-Infinity",
        message: `CSV cell "${path}" contains -Infinity; emitted explicitly and formula-safely as "'-Infinity".`,
      });
      return "'-Infinity";
    }
    if (Object.is(value, -0)) {
      collector.add({
        code: 'NEGATIVE_ZERO_NORMALIZED',
        path,
        originalValue: '-0',
        normalizedValue: '0',
        message: `CSV cell "${path}" was -0; normalized to "0".`,
      });
      return '0';
    }
    return String(value);
  }

  if (typeof value === 'string') {
    return escapeCsvString(value);
  }

  collector.add({
    code: 'NON_JSON_VALUE_NORMALIZED',
    path,
    originalValue: typeof value,
    normalizedValue: String(value),
    message: `CSV cell "${path}" had non-primitive value; serialized safely as string.`,
  });
  return escapeCsvString(String(value));
}

function buildCsvDocument(
  headers: readonly string[],
  rows: readonly (readonly unknown[])[],
  rowPrefix: string,
  collector: WarningCollector,
): string {
  const lines: string[] = [headers.map((h) => escapeCsvString(h)).join(',')];
  for (let r = 0; r < rows.length; r += 1) {
    const row = rows[r];
    const cells: string[] = new Array(headers.length);
    for (let c = 0; c < headers.length; c += 1) {
      cells[c] = formatCsvCell(row[c], `${rowPrefix}[${r}].${headers[c]}`, collector);
    }
    lines.push(cells.join(','));
  }
  return lines.join('\r\n');
}

function formatIsoOrEmpty(
  ms: number | undefined,
  path: string,
  collector: WarningCollector,
): string | number {
  if (ms === undefined) {
    return '';
  }
  if (typeof ms !== 'number') {
    return String(ms);
  }
  if (Number.isNaN(ms) || !Number.isFinite(ms)) {
    return ms;
  }
  if (Object.is(ms, -0)) {
    collector.add({
      code: 'NEGATIVE_ZERO_NORMALIZED',
      path,
      originalValue: '-0',
      normalizedValue: '0',
      message: `Timestamp at "${path}" was -0; normalized to 0.`,
    });
    return 0;
  }
  return ms;
}

/**
 * Pure JSON serializer exporting complete `BacktestImportResult` and/or `BacktestRunResult`
 * reports wrapped in a deterministic `local_unverified_export` envelope.
 */
export function serializeBacktestJsonExport(
  input: BacktestJsonExportInput,
): BacktestSerializedFile {
  const opts = input.options ?? {};
  const includeImportDataset = opts.includeImportDataset ?? true;
  const maxWarnings =
    opts.maxSerializationWarnings ?? DEFAULT_MAX_SERIALIZATION_WARNINGS;
  const indent =
    typeof opts.jsonIndent === 'number' &&
    Number.isInteger(opts.jsonIndent) &&
    opts.jsonIndent >= 0 &&
    opts.jsonIndent <= 8
      ? opts.jsonIndent
      : 2;

  const collector = createWarningCollector(maxWarnings);
  const importResult = input.importResult ?? null;
  const runResult = input.runResult ?? null;

  const rawDatasetId =
    runResult?.datasetId ?? importResult?.report?.provenance?.datasetId;
  const datasetId =
    typeof rawDatasetId === 'string' && rawDatasetId.trim().length > 0
      ? rawDatasetId
      : '';
  if (datasetId.length === 0) {
    collector.add({
      code: 'MISSING_OPTIONAL_FIELD',
      path: 'datasetId',
      originalValue: rawDatasetId === undefined ? 'undefined' : String(rawDatasetId),
      normalizedValue: '""',
      message: 'datasetId is missing or empty.',
    });
  }

  const revisionPolicy: BacktestRevisionPolicy | null =
    runResult?.revisionPolicy ?? null;
  if (revisionPolicy === null) {
    collector.add({
      code: 'MISSING_OPTIONAL_FIELD',
      path: 'revisionPolicy',
      originalValue: 'undefined',
      normalizedValue: 'null',
      message: 'revisionPolicy is unavailable (no backtest run result provided).',
    });
  }

  const evalSourcePath =
    runResult !== null
      ? 'runResult.evaluationAsOfUtcMs'
      : 'importResult.report.evaluationAsOfUtcMs';
  const rawEvalMs =
    runResult !== null
      ? runResult.evaluationAsOfUtcMs
      : importResult?.report?.evaluationAsOfUtcMs;

  const evalMeta = formatEvaluationTimestampMetadata(
    rawEvalMs,
    evalSourcePath,
    collector,
  );

  const ancestors = new WeakSet<object>();

  let sanitizedImport: unknown | null = null;
  if (importResult !== null) {
    const effectiveImport: BacktestImportResult = includeImportDataset
      ? importResult
      : {
          ...importResult,
          dataset: null,
        };
    sanitizedImport = sanitizeValueForJson(
      effectiveImport,
      'importResult',
      collector,
      ancestors,
    );
  }

  const sanitizedRun =
    runResult !== null
      ? sanitizeValueForJson(runResult, 'runResult', collector, ancestors)
      : null;

  const envelope: BacktestJsonExportEnvelope = {
    exportSchemaVersion: BACKTEST_EXPORT_SCHEMA_VERSION,
    exportTag: BACKTEST_EXPORT_TAG,
    runType: BACKTEST_EXPORT_RUN_TYPE,
    verificationTag: BACKTEST_EXPORT_VERIFICATION_TAG,
    datasetId,
    revisionPolicy,
    evaluationAsOfUtcMs: evalMeta.evaluationAsOfUtcMs,
    evaluationAsOfIsoUtc: evalMeta.evaluationAsOfIsoUtc,
    importDatasetIncluded: importResult !== null ? includeImportDataset : false,
    hasNonFiniteValues: collector.hasNonFinite(),
    serializationWarningCount: collector.getTotalCount(),
    serializationWarningsTruncated: collector.isTruncated(),
    serializationWarnings: collector.getEntries(),
    importResult: sanitizedImport,
    runResult: sanitizedRun,
  };

  const content = JSON.stringify(envelope, null, indent);
  const warnings = collector.getEntries();

  return {
    content,
    mimeType: 'application/json;charset=utf-8',
    suggestedFilename: buildExportFilename(datasetId, 'report', 'json'),
    byteLength: computeUtf8ByteLength(content),
    hasNonFiniteValues: collector.hasNonFinite(),
    serializationWarningCount: collector.getTotalCount(),
    serializationWarningsTruncated: collector.isTruncated(),
    warnings,
  };
}

const EVALUATED_RECORDS_HEADERS = [
  'exportTag',
  'runType',
  'verificationTag',
  'datasetId',
  'revisionPolicy',
  'evaluationAsOfUtcMs',
  'evaluationId',
  'forecastId',
  'ownerId',
  'releaseId',
  'indicatorId',
  'referencePeriod',
  'revisionNumber',
  'vintageStatus',
  'horizon',
  'pairSymbol',
  'snapshotId',
  'anchorSource',
  'anchorTimestampUtcMs',
  'economicOutcome',
  'economicReason',
  'economicErrorAmount',
  'absoluteErrorAmount',
  'rangeBoundaryDistance',
  'usdReactionOutcome',
  'usdReactionReason',
  'usdHorizonChangePct',
  'usdEffectiveChangePct',
  'predictedUsdDirection',
  'observedUsdDirection',
  'forecastValue',
  'actualValue',
  'previousPeriodValue',
  'consensusValue',
  'appliedPointTolerance',
  'appliedNeutralDeadbandPct',
  'appliedQuoteConvention',
] as const;

/**
 * Pure RFC 4180 CSV serializer for `BacktestRunResult.evaluatedRecords`.
 */
export function serializeEvaluatedRecordsCsv(
  runResult: BacktestRunResult,
  options?: Pick<BacktestSerializationOptions, 'maxSerializationWarnings'>,
): BacktestSerializedFile {
  const collector = createWarningCollector(
    options?.maxSerializationWarnings ?? DEFAULT_MAX_SERIALIZATION_WARNINGS,
  );
  const evalMsCell = formatIsoOrEmpty(
    runResult.evaluationAsOfUtcMs,
    'runResult.evaluationAsOfUtcMs',
    collector,
  );

  const sortedRecords: BacktestEvaluatedRecord[] = [
    ...runResult.evaluatedRecords,
  ].sort((a, b) => compareCodeUnits(a.evaluationId ?? '', b.evaluationId ?? ''));

  const rows = sortedRecords.map((rec) => [
    BACKTEST_EXPORT_TAG,
    BACKTEST_EXPORT_RUN_TYPE,
    BACKTEST_EXPORT_VERIFICATION_TAG,
    runResult.datasetId ?? '',
    runResult.revisionPolicy ?? '',
    evalMsCell,
    rec.evaluationId,
    rec.forecastId,
    rec.ownerId,
    rec.releaseId,
    rec.indicatorId,
    rec.referencePeriod,
    rec.revisionNumber,
    rec.vintageStatus,
    rec.horizon,
    rec.pairSymbol,
    rec.snapshotId,
    rec.anchorSource,
    rec.anchorTimestampUtcMs,
    rec.economicOutcome,
    rec.economicReason,
    rec.economicErrorAmount,
    rec.absoluteErrorAmount,
    rec.rangeBoundaryDistance,
    rec.usdReactionOutcome,
    rec.usdReactionReason,
    rec.usdHorizonChangePct,
    rec.usdEffectiveChangePct,
    rec.predictedUsdDirection,
    rec.observedUsdDirection,
    rec.forecastValue,
    rec.actualValue,
    rec.previousPeriodValue,
    rec.consensusValue,
    rec.appliedPointTolerance,
    rec.appliedNeutralDeadbandPct,
    rec.appliedQuoteConvention,
  ]);

  const content = buildCsvDocument(
    EVALUATED_RECORDS_HEADERS,
    rows,
    'evaluatedRecords',
    collector,
  );

  return {
    content,
    mimeType: 'text/csv;charset=utf-8',
    suggestedFilename: buildExportFilename(
      runResult.datasetId ?? '',
      'evaluated_records',
      'csv',
    ),
    byteLength: computeUtf8ByteLength(content),
    hasNonFiniteValues: collector.hasNonFinite(),
    serializationWarningCount: collector.getTotalCount(),
    serializationWarningsTruncated: collector.isTruncated(),
    warnings: collector.getEntries(),
  };
}

const IMPORT_DIAGNOSTICS_HEADERS = [
  'exportTag',
  'runType',
  'verificationTag',
  'datasetId',
  'mode',
  'evaluationAsOfUtcMs',
  'severity',
  'code',
  'entityType',
  'entityId',
  'rowOrPath',
  'field',
  'message',
  'dedupKey',
  'primaryRowOrPath',
  'duplicateRowOrPath',
  'bothRecordsExcluded',
  'fieldDiffs',
  'collectionTotalCount',
  'collectionTruncated',
  'collectionMaxRetained',
] as const;

function appendDiagnosticEntries(
  rows: (readonly unknown[])[],
  severity: 'error' | 'warning',
  collection: BacktestDiagnosticCollection<BacktestImportDiagnosticEntry<string>>,
  baseCols: readonly unknown[],
): void {
  const sorted = [...collection.entries].sort(
    (a, b) =>
      compareCodeUnits(a.rowOrPath ?? '', b.rowOrPath ?? '') ||
      compareCodeUnits(a.code ?? '', b.code ?? '') ||
      compareCodeUnits(a.entityType ?? '', b.entityType ?? '') ||
      compareCodeUnits(a.entityId ?? '', b.entityId ?? '') ||
      compareCodeUnits(a.field ?? '', b.field ?? '') ||
      compareCodeUnits(a.message ?? '', b.message ?? ''),
  );

  for (const entry of sorted) {
    rows.push([
      ...baseCols,
      severity,
      entry.code,
      entry.entityType,
      entry.entityId,
      entry.rowOrPath,
      entry.field,
      entry.message,
      '',
      '',
      '',
      '',
      '',
      collection.totalCount,
      collection.truncated,
      collection.maxRetained,
    ]);
  }

  if (collection.truncated) {
    const omittedCount = Math.max(
      0,
      collection.totalCount - collection.entries.length,
    );
    rows.push([
      ...baseCols,
      'meta',
      'DIAGNOSTICS_COLLECTION_TRUNCATED',
      'dataset',
      null,
      `report.${severity}s`,
      null,
      `${severity} collection truncated: retained ${collection.entries.length} of ${collection.totalCount} (${omittedCount} omitted).`,
      '',
      '',
      '',
      '',
      '',
      collection.totalCount,
      collection.truncated,
      collection.maxRetained,
    ]);
  }
}

function appendDuplicateEntries(
  rows: (readonly unknown[])[],
  collection: BacktestDiagnosticCollection<BacktestDuplicateRecordEntry>,
  baseCols: readonly unknown[],
): void {
  const sorted = [...collection.entries].sort(
    (a, b) =>
      compareCodeUnits(a.entityType ?? '', b.entityType ?? '') ||
      compareCodeUnits(a.dedupKey ?? '', b.dedupKey ?? '') ||
      compareCodeUnits(a.primaryRowOrPath ?? '', b.primaryRowOrPath ?? '') ||
      compareCodeUnits(a.duplicateRowOrPath ?? '', b.duplicateRowOrPath ?? ''),
  );

  for (const entry of sorted) {
    const formattedDiffs =
      entry.fieldDiffs && entry.fieldDiffs.length > 0
        ? entry.fieldDiffs
            .map((d) => `${d.field}: ${d.firstValue} != ${d.conflictingValue}`)
            .join(' | ')
        : '';
    rows.push([
      ...baseCols,
      'duplicate',
      entry.kind === 'conflicting'
        ? 'DUPLICATE_CONFLICT'
        : 'EXACT_DUPLICATE_SKIPPED',
      entry.entityType,
      entry.dedupKey,
      entry.duplicateRowOrPath,
      null,
      entry.kind === 'conflicting'
        ? `Conflicting duplicate for "${entry.dedupKey}"`
        : `Exact duplicate for "${entry.dedupKey}"`,
      entry.dedupKey,
      entry.primaryRowOrPath,
      entry.duplicateRowOrPath,
      entry.bothRecordsExcluded,
      formattedDiffs,
      collection.totalCount,
      collection.truncated,
      collection.maxRetained,
    ]);
  }

  if (collection.truncated) {
    const omittedCount = Math.max(
      0,
      collection.totalCount - collection.entries.length,
    );
    rows.push([
      ...baseCols,
      'meta',
      'DUPLICATES_COLLECTION_TRUNCATED',
      'dataset',
      null,
      'report.duplicates',
      null,
      `duplicate collection truncated: retained ${collection.entries.length} of ${collection.totalCount} (${omittedCount} omitted).`,
      '',
      '',
      '',
      '',
      '',
      collection.totalCount,
      collection.truncated,
      collection.maxRetained,
    ]);
  }
}

/**
 * Pure RFC 4180 CSV serializer for `BacktestImportResult` errors, warnings, and duplicates.
 * Always emits explicit truncation meta-rows when any diagnostic collection is truncated
 * (even when `maxRetained === 0`).
 */
export function serializeImportDiagnosticsCsv(
  importResult: BacktestImportResult,
  options?: Pick<BacktestSerializationOptions, 'maxSerializationWarnings'>,
): BacktestSerializedFile {
  const collector = createWarningCollector(
    options?.maxSerializationWarnings ?? DEFAULT_MAX_SERIALIZATION_WARNINGS,
  );
  const report = importResult.report;
  const datasetId = report?.provenance?.datasetId ?? '';
  const evalMsCell = formatIsoOrEmpty(
    report?.evaluationAsOfUtcMs,
    'importResult.report.evaluationAsOfUtcMs',
    collector,
  );

  const baseCols = [
    BACKTEST_EXPORT_TAG,
    BACKTEST_EXPORT_RUN_TYPE,
    BACKTEST_EXPORT_VERIFICATION_TAG,
    datasetId,
    importResult.mode ?? '',
    evalMsCell,
  ];

  const rows: (readonly unknown[])[] = [];

  if (report?.errors) {
    appendDiagnosticEntries(rows, 'error', report.errors, baseCols);
  }
  if (report?.warnings) {
    appendDiagnosticEntries(rows, 'warning', report.warnings, baseCols);
  }
  if (report?.duplicates) {
    appendDuplicateEntries(rows, report.duplicates, baseCols);
  }

  const content = buildCsvDocument(
    IMPORT_DIAGNOSTICS_HEADERS,
    rows,
    'importDiagnostics',
    collector,
  );

  return {
    content,
    mimeType: 'text/csv;charset=utf-8',
    suggestedFilename: buildExportFilename(
      datasetId,
      'import_diagnostics',
      'csv',
    ),
    byteLength: computeUtf8ByteLength(content),
    hasNonFiniteValues: collector.hasNonFinite(),
    serializationWarningCount: collector.getTotalCount(),
    serializationWarningsTruncated: collector.isTruncated(),
    warnings: collector.getEntries(),
  };
}

const INDICATOR_SUMMARIES_HEADERS = [
  'exportTag',
  'runType',
  'verificationTag',
  'datasetId',
  'revisionPolicy',
  'evaluationAsOfUtcMs',
  'indicatorId',
  'metricScope',
  'horizon',
  'totalEvaluated',
  'resolvedCount',
  'correctCount',
  'incorrectCount',
  'inconclusiveCount',
  'pendingCount',
  'hitRate',
  'wilson95Lower',
  'wilson95Upper',
  'errorSampleCount',
  'mae',
  'rmse',
  'medianAbsoluteError',
  'meanBias',
  'macroF1',
  'balancedAccuracy',
  'sampleSizeInsufficient',
  'sampleSizeMinimumRequired',
  'sampleSizeWarningMessage',
] as const;

function buildEconomicSummaryRow(
  baseCols: readonly unknown[],
  indicatorId: string,
  metrics: EconomicForecastMetrics,
): readonly unknown[] {
  const warning: SampleSizeWarning | null = metrics.sampleSizeWarning ?? null;
  return [
    ...baseCols,
    indicatorId,
    'economic_forecast',
    'release',
    metrics.totalEvaluated,
    metrics.resolvedCount,
    metrics.correctCount,
    metrics.incorrectCount,
    metrics.inconclusiveCount,
    metrics.pendingCount,
    metrics.hitRate,
    metrics.hitRateWilson95?.lower ?? null,
    metrics.hitRateWilson95?.upper ?? null,
    metrics.errorSampleCount,
    metrics.mae,
    metrics.rmse,
    metrics.medianAbsoluteError,
    metrics.meanBias,
    null,
    null,
    warning?.isInsufficient ?? false,
    warning?.minimumRequired ?? null,
    warning?.message ?? '',
  ];
}

function buildUsdSummaryRow(
  baseCols: readonly unknown[],
  indicatorId: string,
  horizon: BacktestHorizon,
  metrics: UsdDirectionMetrics,
): readonly unknown[] {
  const warning: SampleSizeWarning | null = metrics.sampleSizeWarning ?? null;
  return [
    ...baseCols,
    indicatorId,
    'usd_reaction',
    horizon,
    metrics.totalEvaluated,
    metrics.resolvedCount,
    metrics.correctCount,
    metrics.incorrectCount,
    metrics.inconclusiveCount,
    metrics.pendingCount,
    metrics.hitRate,
    metrics.hitRateWilson95?.lower ?? null,
    metrics.hitRateWilson95?.upper ?? null,
    null,
    null,
    null,
    null,
    null,
    metrics.macroF1,
    metrics.balancedAccuracy,
    warning?.isInsufficient ?? false,
    warning?.minimumRequired ?? null,
    warning?.message ?? '',
  ];
}

/**
 * Pure RFC 4180 CSV serializer for `BacktestRunResult.indicatorSummaries`.
 * Uses a tidy one-row-per-`(indicatorId, metricScope, horizon)` layout.
 */
export function serializeIndicatorSummariesCsv(
  runResult: BacktestRunResult,
  options?: Pick<BacktestSerializationOptions, 'maxSerializationWarnings'>,
): BacktestSerializedFile {
  const collector = createWarningCollector(
    options?.maxSerializationWarnings ?? DEFAULT_MAX_SERIALIZATION_WARNINGS,
  );
  const evalMsCell = formatIsoOrEmpty(
    runResult.evaluationAsOfUtcMs,
    'runResult.evaluationAsOfUtcMs',
    collector,
  );

  const baseCols = [
    BACKTEST_EXPORT_TAG,
    BACKTEST_EXPORT_RUN_TYPE,
    BACKTEST_EXPORT_VERIFICATION_TAG,
    runResult.datasetId ?? '',
    runResult.revisionPolicy ?? '',
    evalMsCell,
  ];

  const sortedSummaries: BacktestIndicatorSummary[] = [
    ...runResult.indicatorSummaries,
  ].sort((a, b) => compareCodeUnits(a.indicatorId ?? '', b.indicatorId ?? ''));

  const evaluatedHorizons =
    runResult.horizonsEvaluated && runResult.horizonsEvaluated.length > 0
      ? [...runResult.horizonsEvaluated].sort(
          (a, b) =>
            (CANONICAL_HORIZON_ORDER[a] ?? 99) -
            (CANONICAL_HORIZON_ORDER[b] ?? 99),
        )
      : [];

  const rows: (readonly unknown[])[] = [];
  for (const summary of sortedSummaries) {
    rows.push(
      buildEconomicSummaryRow(
        baseCols,
        summary.indicatorId,
        summary.economicMetrics,
      ),
    );
    for (const horizon of evaluatedHorizons) {
      const usdMetrics = summary.usdMetricsByHorizon?.[horizon];
      if (!usdMetrics) {
        continue;
      }
      rows.push(
        buildUsdSummaryRow(baseCols, summary.indicatorId, horizon, usdMetrics),
      );
    }
  }

  const content = buildCsvDocument(
    INDICATOR_SUMMARIES_HEADERS,
    rows,
    'indicatorSummaries',
    collector,
  );

  return {
    content,
    mimeType: 'text/csv;charset=utf-8',
    suggestedFilename: buildExportFilename(
      runResult.datasetId ?? '',
      'indicator_summaries',
      'csv',
    ),
    byteLength: computeUtf8ByteLength(content),
    hasNonFiniteValues: collector.hasNonFinite(),
    serializationWarningCount: collector.getTotalCount(),
    serializationWarningsTruncated: collector.isTruncated(),
    warnings: collector.getEntries(),
  };
}

/**
 * Triggers a local-only browser file download via `Blob` and `URL.createObjectURL`.
 * Always revokes the created object URL inside `finally`.
 * Never uploads files or performs network requests.
 */
export function downloadExportedFile(
  file: BacktestSerializedFile,
  deps?: BrowserDownloadDependencies,
): void {
  const createObjectURL =
    deps?.createObjectURL ??
    (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
      ? (blob: Blob) => URL.createObjectURL(blob)
      : null);
  const revokeObjectURL =
    deps?.revokeObjectURL ??
    (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function'
      ? (url: string) => URL.revokeObjectURL(url)
      : null);

  if (!createObjectURL || !revokeObjectURL) {
    throw new Error('Browser Blob URL APIs are unavailable for local export.');
  }

  const createAnchor =
    deps?.createAnchor ??
    (() => {
      if (typeof document === 'undefined') {
        throw new Error('Document is unavailable for local export.');
      }
      return document.createElement('a');
    });
  const appendAnchor =
    deps?.appendAnchor ??
    ((anchor: HTMLAnchorElement) => {
      document.body.appendChild(anchor);
    });
  const removeAnchor =
    deps?.removeAnchor ??
    ((anchor: HTMLAnchorElement) => {
      if (anchor.parentNode) {
        anchor.parentNode.removeChild(anchor);
      } else {
        anchor.remove();
      }
    });

  const blob = new Blob([file.content], { type: file.mimeType });
  const objectUrl = createObjectURL(blob);
  let anchor: HTMLAnchorElement | null = null;
  let appended = false;

  try {
    anchor = createAnchor();
    anchor.href = objectUrl;
    anchor.download = file.suggestedFilename;
    anchor.rel = 'noopener';
    anchor.style.display = 'none';
    appendAnchor(anchor);
    appended = true;
    anchor.click();
  } finally {
    if (anchor && appended) {
      removeAnchor(anchor);
    }
    revokeObjectURL(objectUrl);
  }
}
