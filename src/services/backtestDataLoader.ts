import { USD_INDICATOR_REGISTRY } from '../data/usdIndicatorRegistry';
import type {
  BacktestDatasetInput,
  BacktestReleaseVintageStatus,
  HistoricalForecastInput,
  HistoricalMarketReactionPrices,
  HistoricalReleaseRecord,
} from '../types/backtest';
import type {
  BacktestCsvBundleInput,
  BacktestDatasetProvenanceInput,
  BacktestDiagnosticCollection,
  BacktestDuplicateFieldDiff,
  BacktestDuplicateRecordEntry,
  BacktestEasternDstPolicy,
  BacktestForecastEntityImportCounts,
  BacktestImportDiagnosticEntry,
  BacktestImportEntityType,
  BacktestImportError,
  BacktestImportErrorCode,
  BacktestImportFormat,
  BacktestImportLimits,
  BacktestImportMode,
  BacktestImportOptions,
  BacktestImportReport,
  BacktestImportResult,
  BacktestImportWarning,
  BacktestImportWarningCode,
  BacktestInstrumentBreakdown,
  BacktestInstrumentDescriptor,
  BacktestMarketSnapshotEntityImportCounts,
  BacktestMultiOwnerDiagnostics,
  BacktestProvenanceInheritanceMode,
  BacktestReleaseEntityImportCounts,
} from '../types/backtestImport';
import {
  BACKTEST_CSV_REQUIRED_COLUMNS,
  BACKTEST_IMPORT_SCHEMA_VERSION,
  DEFAULT_BACKTEST_IMPORT_LIMITS,
  SUPPORTED_BACKTEST_IMPORT_SCHEMA_VERSIONS,
} from '../types/backtestImport';
import type {
  EconomicReleaseStatus,
  UsdDirectionPrediction,
  UsdIndicatorDefinition,
} from '../types/macro';
import {
  MAX_HTTPS_URL_LENGTH,
  MIN_HTTPS_URL_LENGTH,
  validateReferencePeriod,
} from './adminReleasePayloadBuilder';
import {
  normalizePairSymbol,
  normalizeZero,
  resolveUsdPairQuoteConvention,
  VALID_DOC_ID_PATTERN,
} from './forecastScoringEngine';
import {
  assessPublicationTimestampPlausibility,
  convertEasternWallClockToUtc,
  formatUtcMsToEasternReleaseTime,
  parseExplicitUtcOrOffsetTimestamp,
  type EasternConversionErrorCode,
  type ExplicitUtcParseErrorCode,
} from './releaseTimezoneService';

/**
 * Pure Parsing, Validation & Local Assembly for Historical Backtest Import
 * (Phase 5 — Stage 2, Steps 2–3).
 *
 * Guarantees:
 * - Zero Firestore imports, reads, or writes.
 * - Zero network calls and zero external dependencies.
 * - Zero Date.now() or Math.random() calls.
 * - Zero automatic imputation of missing values into zero.
 * - Deterministic locale-independent code-unit ordering.
 * - Defensive resource limits and prototype-pollution guards.
 */

export const FORBIDDEN_OBJECT_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

/** 2000-01-01T00:00:00Z — numeric epoch values below this trigger probable epoch-seconds rejection. */
export const EPOCH_SECONDS_HEURISTIC_CUTOFF_MS = Date.UTC(2000, 0, 1, 0, 0, 0);

const DEFAULT_MAX_CSV_COLUMNS = 64;

const STRICT_NUMBER_PATTERN = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

const MISSING_STRING_TOKENS: ReadonlySet<string> = new Set([
  '',
  'null',
  'n/a',
  'na',
]);

// Matches ASCII control characters C0 (0x00-0x1F) and DEL (0x7F)
const CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F]/;

// ============================================================================
// 1. Deterministic Ordering & Bounded Diagnostic Collectors
// ============================================================================

/**
 * Strictly locale-independent UTF-16 code-unit string comparison.
 */
export function compareCodeUnits(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/**
 * Code-unit comparator for import errors and warnings.
 */
export function compareImportDiagnostics<TCode extends string>(
  a: BacktestImportDiagnosticEntry<TCode>,
  b: BacktestImportDiagnosticEntry<TCode>,
): number {
  const byEntity = compareCodeUnits(a.entityType, b.entityType);
  if (byEntity !== 0) return byEntity;
  const byCode = compareCodeUnits(a.code, b.code);
  if (byCode !== 0) return byCode;
  const byId = compareCodeUnits(a.entityId ?? '', b.entityId ?? '');
  if (byId !== 0) return byId;
  const byPath = compareCodeUnits(a.rowOrPath, b.rowOrPath);
  if (byPath !== 0) return byPath;
  const byField = compareCodeUnits(a.field ?? '', b.field ?? '');
  if (byField !== 0) return byField;
  return compareCodeUnits(a.message, b.message);
}

/**
 * Deterministically sorts import errors or warnings by entityType, code,
 * entityId, rowOrPath, field, and message using code-unit comparisons.
 */
export function sortImportDiagnostics<TCode extends string>(
  entries: readonly BacktestImportDiagnosticEntry<TCode>[],
): BacktestImportDiagnosticEntry<TCode>[] {
  return [...entries].sort(compareImportDiagnostics);
}

export function createImportError(
  code: BacktestImportErrorCode,
  entityType: BacktestImportEntityType,
  entityId: string | null,
  rowOrPath: string,
  field: string | null,
  message: string,
): BacktestImportError {
  return { code, entityType, entityId, rowOrPath, field, message };
}

export function createImportWarning(
  code: BacktestImportWarningCode,
  entityType: BacktestImportEntityType,
  entityId: string | null,
  rowOrPath: string,
  field: string | null,
  message: string,
): BacktestImportWarning {
  return { code, entityType, entityId, rowOrPath, field, message };
}

/**
 * Truncates an ordered diagnostic list to `maxRetained` while preserving the
 * exact `totalCount` and `truncated` flag.
 */
export function finalizeDiagnosticCollection<TEntry>(
  entries: readonly TEntry[],
  maxRetained: number,
): BacktestDiagnosticCollection<TEntry> {
  const safeCap =
    Number.isInteger(maxRetained) && maxRetained >= 0 ? maxRetained : 0;
  const totalCount = entries.length;
  const truncated = totalCount > safeCap;
  return {
    totalCount,
    truncated,
    maxRetained: safeCap,
    entries: truncated ? entries.slice(0, safeCap) : [...entries],
  };
}

export interface BoundedDiagnosticCollector<TEntry> {
  push(entry: TEntry): void;
  addOmittedCount(count: number): void;
  getTotalCount(): number;
  isTruncated(): boolean;
  finalize(
    comparator?: (a: TEntry, b: TEntry) => number,
  ): BacktestDiagnosticCollection<TEntry>;
}

/**
 * Creates a memory-bounded diagnostic accumulator that retains at most
 * `maxRetained` entries while always counting every emitted entry accurately.
 *
 * When `comparator` is passed to `finalize()`, retained entries are sorted
 * deterministically without allocating beyond the cap.
 */
export function createBoundedDiagnosticCollector<TEntry>(
  maxRetained: number,
): BoundedDiagnosticCollector<TEntry> {
  const safeCap =
    Number.isInteger(maxRetained) && maxRetained >= 0 ? maxRetained : 0;
  const retained: TEntry[] = [];
  let totalCount = 0;

  return {
    push(entry: TEntry): void {
      totalCount += 1;
      if (retained.length < safeCap) {
        retained.push(entry);
      }
    },
    addOmittedCount(count: number): void {
      if (Number.isInteger(count) && count > 0) {
        totalCount += count;
      }
    },
    getTotalCount(): number {
      return totalCount;
    },
    isTruncated(): boolean {
      return totalCount > retained.length;
    },
    finalize(
      comparator?: (a: TEntry, b: TEntry) => number,
    ): BacktestDiagnosticCollection<TEntry> {
      const ordered = comparator ? [...retained].sort(comparator) : [...retained];
      return {
        totalCount,
        truncated: totalCount > retained.length,
        maxRetained: safeCap,
        entries: ordered,
      };
    },
  };
}

// ============================================================================
// 2. Resource Limits, Byte-Size, Field-Length, Row-Count & Fingerprint Guards
// ============================================================================

export type ResolveLimitsResult =
  | { ok: true; limits: Readonly<BacktestImportLimits> }
  | { ok: false; error: BacktestImportError };

const POSITIVE_LIMIT_KEYS: readonly (keyof BacktestImportLimits)[] = [
  'maxFileBytes',
  'warnFileBytes',
  'maxRowsPerTable',
  'maxTotalRows',
  'maxJsonDepth',
  'maxFieldLength',
];

const NON_NEGATIVE_LIMIT_KEYS: readonly (keyof BacktestImportLimits)[] = [
  'maxErrors',
  'maxWarnings',
  'maxDuplicates',
];

function describeDiagnosticValue(value: unknown): string {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (typeof value === 'string') return JSON.stringify(value);
  if (
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    typeof value === 'bigint'
  ) {
    return String(value);
  }
  if (typeof value === 'symbol') {
    return value.description ? `Symbol(${value.description})` : 'Symbol()';
  }
  if (typeof value === 'function') {
    return value.name ? `[function ${value.name}]` : '[function]';
  }
  try {
    const proto = Object.getPrototypeOf(value);
    if (proto === null) return '[null-prototype object]';
    return Object.prototype.toString.call(value);
  } catch {
    return '[unprintable object]';
  }
}

/**
 * Merges caller limit overrides onto `DEFAULT_BACKTEST_IMPORT_LIMITS` and
 * validates every field strictly as a finite safe integer.
 */
export function resolveImportLimits(
  overrides?: Partial<BacktestImportLimits>,
): ResolveLimitsResult {
  const merged: BacktestImportLimits = {
    ...DEFAULT_BACKTEST_IMPORT_LIMITS,
    ...(overrides ?? {}),
  };

  for (const key of POSITIVE_LIMIT_KEYS) {
    const val = merged[key];
    if (
      typeof val !== 'number' ||
      !Number.isFinite(val) ||
      !Number.isSafeInteger(val) ||
      val <= 0
    ) {
      return {
        ok: false,
        error: createImportError(
          'INVALID_CONFIG',
          'config',
          null,
          'options.limits',
          key,
          `Limit "${key}" must be a positive safe integer (received ${describeDiagnosticValue(val)}).`,
        ),
      };
    }
  }

  for (const key of NON_NEGATIVE_LIMIT_KEYS) {
    const val = merged[key];
    if (
      typeof val !== 'number' ||
      !Number.isFinite(val) ||
      !Number.isSafeInteger(val) ||
      val < 0
    ) {
      return {
        ok: false,
        error: createImportError(
          'INVALID_CONFIG',
          'config',
          null,
          'options.limits',
          key,
          `Limit "${key}" must be a non-negative safe integer (received ${describeDiagnosticValue(val)}).`,
        ),
      };
    }
  }

  if (merged.warnFileBytes > merged.maxFileBytes) {
    return {
      ok: false,
      error: createImportError(
        'INVALID_CONFIG',
        'config',
        null,
        'options.limits',
        'warnFileBytes',
        `Limit "warnFileBytes" (${merged.warnFileBytes}) cannot exceed "maxFileBytes" (${merged.maxFileBytes}).`,
      ),
    };
  }

  if (merged.maxRowsPerTable > merged.maxTotalRows) {
    return {
      ok: false,
      error: createImportError(
        'INVALID_CONFIG',
        'config',
        null,
        'options.limits',
        'maxRowsPerTable',
        `Limit "maxRowsPerTable" (${merged.maxRowsPerTable}) cannot exceed "maxTotalRows" (${merged.maxTotalRows}).`,
      ),
    };
  }

  return { ok: true, limits: Object.freeze(merged) };
}

/**
 * Strips a single leading UTF-8 BOM (`\uFEFF`) if present.
 */
export function stripUtf8Bom(input: string): string {
  return input.length > 0 && input.charCodeAt(0) === 0xfeff
    ? input.slice(1)
    : input;
}

/**
 * Pure UTF-8 byte length calculation supporting BMP and surrogate pairs
 * without Node `Buffer` or `TextEncoder` heap allocation.
 */
export function measureUtf8ByteLength(input: string): number {
  let bytes = 0;
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < input.length ? input.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        // Unpaired high surrogate encoded as 3-byte replacement char
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

/**
 * Pure, deterministic dual-32-bit FNV-1a hex fingerprint for local content
 * attribution without async Web Crypto or external dependencies.
 */
export function computeContentFingerprint(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x050c5d1f;
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    h1 ^= code & 0xff;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= (code >>> 8) & 0xff;
    h2 = Math.imul(h2, 0x01000193);
    h2 ^= code & 0xff;
    h2 = Math.imul(h2, 0x01000193);
  }
  const hex1 = (h1 >>> 0).toString(16).padStart(8, '0');
  const hex2 = (h2 >>> 0).toString(16).padStart(8, '0');
  return `fnv1a64:${hex1}${hex2}`;
}

export type ByteSizeCheckResult =
  | { ok: true; byteLength: number; warning: BacktestImportWarning | null }
  | { ok: false; byteLength: number; error: BacktestImportError };

export function checkInputByteSize(
  rawText: string,
  limits: Readonly<BacktestImportLimits>,
  sourceLabel: string,
): ByteSizeCheckResult {
  const byteLength = measureUtf8ByteLength(rawText);
  if (byteLength > limits.maxFileBytes) {
    return {
      ok: false,
      byteLength,
      error: createImportError(
        'INPUT_SIZE_LIMIT_EXCEEDED',
        'dataset',
        null,
        sourceLabel,
        null,
        `Input "${sourceLabel}" is ${byteLength} bytes, exceeding maximum allowed size of ${limits.maxFileBytes} bytes.`,
      ),
    };
  }
  const warning =
    byteLength > limits.warnFileBytes
      ? createImportWarning(
          'LARGE_INPUT_WARNING',
          'dataset',
          null,
          sourceLabel,
          null,
          `Input "${sourceLabel}" is ${byteLength} bytes (above ${limits.warnFileBytes}-byte mobile warning threshold). Large files may increase memory usage on mobile devices.`,
        )
      : null;
  return { ok: true, byteLength, warning };
}

export function checkFieldLength(
  value: string,
  maxFieldLength: number,
  entityType: BacktestImportEntityType,
  rowOrPath: string,
  field: string | null,
): BacktestImportError | null {
  if (value.length > maxFieldLength) {
    return createImportError(
      'FIELD_LENGTH_LIMIT_EXCEEDED',
      entityType,
      null,
      rowOrPath,
      field,
      `Field length ${value.length} exceeds maximum allowed length of ${maxFieldLength} characters.`,
    );
  }
  return null;
}

export function checkRowCountLimit(
  rowCount: number,
  maxRows: number,
  sourceLabel: string,
  scopeLabel: string,
): BacktestImportError | null {
  if (rowCount > maxRows) {
    return createImportError(
      'ROW_LIMIT_EXCEEDED',
      'dataset',
      null,
      sourceLabel,
      null,
      `${scopeLabel} count (${rowCount}) exceeds maximum allowed limit of ${maxRows} rows.`,
    );
  }
  return null;
}

// ============================================================================
// 3. Safe JSON Parser (Depth, Size, Field-Length & Prototype-Pollution Guards)
// ============================================================================

export type SafeJsonParseResult =
  | {
      ok: true;
      value: unknown;
      byteLength: number;
      warnings: BacktestImportWarning[];
    }
  | {
      ok: false;
      byteLength: number;
      errors: BacktestImportError[];
      warnings: BacktestImportWarning[];
    };

/**
 * Single-pass non-recursive scanner that validates JSON nesting depth before
 * calling `JSON.parse`, preventing call-stack exhaustion on deeply nested input.
 */
function checkJsonNestingDepth(
  text: string,
  maxDepth: number,
  sourceLabel: string,
): BacktestImportError | null {
  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charCodeAt(i);

    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === 0x5c /* \ */) {
        escaped = true;
      } else if (ch === 0x22 /* " */) {
        inString = false;
      }
      continue;
    }

    if (ch === 0x22 /* " */) {
      inString = true;
    } else if (ch === 0x7b /* { */ || ch === 0x5b /* [ */) {
      depth += 1;
      if (depth > maxDepth) {
        return createImportError(
          'JSON_NESTING_DEPTH_EXCEEDED',
          'dataset',
          null,
          `${sourceLabel}:offset:${i}`,
          null,
          `JSON nesting depth exceeds maximum allowed depth of ${maxDepth}.`,
        );
      }
    } else if (ch === 0x7d /* } */ || ch === 0x5d /* ] */) {
      if (depth > 0) {
        depth -= 1;
      }
    }
  }

  return null;
}

/**
 * Iterative (stack-based) inspector that verifies plain-JSON shape, rejects
 * forbidden prototype-pollution keys (`__proto__`, `constructor`, `prototype`),
 * rejects non-finite numbers, and enforces `maxFieldLength` on every string.
 */
function inspectParsedJsonSafety(
  root: unknown,
  limits: Readonly<BacktestImportLimits>,
  sourceLabel: string,
): BacktestImportError | null {
  interface StackFrame {
    value: unknown;
    path: string;
    depth: number;
  }

  const stack: StackFrame[] = [{ value: root, path: sourceLabel, depth: 0 }];

  while (stack.length > 0) {
    const frame = stack.pop()!;
    const { value, path, depth } = frame;

    if (value === null || typeof value === 'boolean') {
      continue;
    }

    if (typeof value === 'number') {
      if (!Number.isFinite(value)) {
        return createImportError(
          'INVALID_NUMERIC_VALUE',
          'dataset',
          null,
          path,
          null,
          `Non-finite numeric value found at "${path}".`,
        );
      }
      continue;
    }

    if (typeof value === 'string') {
      const lengthErr = checkFieldLength(
        value,
        limits.maxFieldLength,
        'dataset',
        path,
        null,
      );
      if (lengthErr) {
        return lengthErr;
      }
      continue;
    }

    if (Array.isArray(value)) {
      if (depth + 1 > limits.maxJsonDepth) {
        return createImportError(
          'JSON_NESTING_DEPTH_EXCEEDED',
          'dataset',
          null,
          path,
          null,
          `JSON nesting depth exceeds maximum allowed depth of ${limits.maxJsonDepth}.`,
        );
      }
      for (let i = value.length - 1; i >= 0; i -= 1) {
        stack.push({
          value: value[i],
          path: `${path}[${i}]`,
          depth: depth + 1,
        });
      }
      continue;
    }

    if (typeof value === 'object') {
      const proto = Object.getPrototypeOf(value);
      if (proto !== Object.prototype && proto !== null) {
        return createImportError(
          'JSON_INVALID_ROOT',
          'dataset',
          null,
          path,
          null,
          `Unexpected non-plain object encountered at "${path}".`,
        );
      }
      if (depth + 1 > limits.maxJsonDepth) {
        return createImportError(
          'JSON_NESTING_DEPTH_EXCEEDED',
          'dataset',
          null,
          path,
          null,
          `JSON nesting depth exceeds maximum allowed depth of ${limits.maxJsonDepth}.`,
        );
      }
      const record = value as Record<string, unknown>;
      const keys = Object.keys(record).sort(compareCodeUnits);
      for (let i = keys.length - 1; i >= 0; i -= 1) {
        const key = keys[i];
        if (FORBIDDEN_OBJECT_KEYS.has(key)) {
          return createImportError(
            'FORBIDDEN_OBJECT_KEY',
            'dataset',
            null,
            `${path}.${key}`,
            key,
            `Forbidden object key "${key}" rejected to prevent prototype pollution.`,
          );
        }
        const keyLengthErr = checkFieldLength(
          key,
          limits.maxFieldLength,
          'dataset',
          `${path}.${key}`,
          key,
        );
        if (keyLengthErr) {
          return keyLengthErr;
        }
        stack.push({
          value: record[key],
          path: `${path}.${key}`,
          depth: depth + 1,
        });
      }
    }
  }

  return null;
}

/**
 * Safely parses raw JSON text with UTF-8 BOM stripping, byte-size guards,
 * pre-parse nesting-depth protection, prototype-pollution key rejection,
 * and per-field length enforcement. Never throws.
 */
export function parseJsonSafely(
  rawText: string,
  limits: Readonly<BacktestImportLimits>,
  sourceLabel = 'json',
): SafeJsonParseResult {
  if (typeof rawText !== 'string') {
    return {
      ok: false,
      byteLength: 0,
      errors: [
        createImportError(
          'JSON_SYNTAX_ERROR',
          'dataset',
          null,
          sourceLabel,
          null,
          `JSON input "${sourceLabel}" must be a string.`,
        ),
      ],
      warnings: [],
    };
  }

  const sizeCheck = checkInputByteSize(rawText, limits, sourceLabel);
  const warnings: BacktestImportWarning[] = sizeCheck.ok && sizeCheck.warning
    ? [sizeCheck.warning]
    : [];

  if (!sizeCheck.ok) {
    return {
      ok: false,
      byteLength: sizeCheck.byteLength,
      errors: [sizeCheck.error],
      warnings,
    };
  }

  const cleaned = stripUtf8Bom(rawText);
  if (cleaned.trim().length === 0) {
    return {
      ok: false,
      byteLength: sizeCheck.byteLength,
      errors: [
        createImportError(
          'JSON_SYNTAX_ERROR',
          'dataset',
          null,
          sourceLabel,
          null,
          `JSON input "${sourceLabel}" is empty.`,
        ),
      ],
      warnings,
    };
  }

  const depthErr = checkJsonNestingDepth(cleaned, limits.maxJsonDepth, sourceLabel);
  if (depthErr) {
    return {
      ok: false,
      byteLength: sizeCheck.byteLength,
      errors: [depthErr],
      warnings,
    };
  }

  let parsed: unknown;
  let forbiddenKeyInReviver: string | null = null;
  try {
    parsed = JSON.parse(cleaned, (key, value) => {
      if (FORBIDDEN_OBJECT_KEYS.has(key)) {
        forbiddenKeyInReviver = key;
      }
      return value;
    });
  } catch (err) {
    const detail = err instanceof Error ? err.message : 'Invalid JSON syntax.';
    return {
      ok: false,
      byteLength: sizeCheck.byteLength,
      errors: [
        createImportError(
          'JSON_SYNTAX_ERROR',
          'dataset',
          null,
          sourceLabel,
          null,
          `Failed to parse JSON "${sourceLabel}": ${detail}`,
        ),
      ],
      warnings,
    };
  }

  if (forbiddenKeyInReviver !== null) {
    return {
      ok: false,
      byteLength: sizeCheck.byteLength,
      errors: [
        createImportError(
          'FORBIDDEN_OBJECT_KEY',
          'dataset',
          null,
          `${sourceLabel}.${forbiddenKeyInReviver}`,
          forbiddenKeyInReviver,
          `Forbidden object key "${forbiddenKeyInReviver}" rejected to prevent prototype pollution.`,
        ),
      ],
      warnings,
    };
  }

  const safetyErr = inspectParsedJsonSafety(parsed, limits, sourceLabel);
  if (safetyErr) {
    return {
      ok: false,
      byteLength: sizeCheck.byteLength,
      errors: [safetyErr],
      warnings,
    };
  }

  return {
    ok: true,
    value: parsed,
    byteLength: sizeCheck.byteLength,
    warnings,
  };
}

// ============================================================================
// 4. Pure RFC 4180 CSV Parser (BOM, CRLF/LF/CR, Quotes, Embedded Newlines)
// ============================================================================

export interface ParsedCsvRow {
  /** 1-based starting line number of this logical record in the source text. */
  lineNumber: number;
  /** 1-based data row index (excluding the header row). */
  rowIndex: number;
  /** Plain object mapping trimmed header name -> raw un-coerced cell string. */
  values: Record<string, string>;
}

export interface ParseCsvOptions {
  sourceLabel: string;
  requiredColumns?: readonly string[];
  maxColumns?: number;
}

export interface ParseCsvResult {
  ok: boolean;
  byteLength: number;
  headers: readonly string[];
  rows: readonly ParsedCsvRow[];
  errors: BacktestDiagnosticCollection<BacktestImportError>;
  warnings: BacktestDiagnosticCollection<BacktestImportWarning>;
}

interface RawCsvTokenRow {
  lineNumber: number;
  cells: string[];
}

/**
 * Low-level single-pass RFC 4180 tokenizer.
 * Supports UTF-8 BOM stripping (caller or internal), `\r\n`, `\n`, `\r`,
 * quoted commas, embedded newlines inside quotes, and escaped `""`.
 * Never throws on malformed quoting or oversized fields/rows.
 *
 * Guarantees:
 * - Corrupt header rows abort immediately (`headerRowRejected: true`) so row 2
 *   is never promoted to become the header.
 * - Rows containing any cell exceeding `maxFieldLength` are rejected as a whole
 *   so silently truncated values are never emitted in `rows`.
 */
function tokenizeRfc4180Csv(
  text: string,
  limits: Readonly<BacktestImportLimits>,
  sourceLabel: string,
  maxColumns: number,
  errorCollector: BoundedDiagnosticCollector<BacktestImportError>,
): { rows: RawCsvTokenRow[]; fatal: boolean; headerRowRejected: boolean } {
  const rows: RawCsvTokenRow[] = [];
  let cells: string[] = [];
  let field = '';
  let inQuotes = false;
  let fieldStartedQuoted = false;
  let afterClosingQuote = false;
  let fieldTooLongReported = false;
  let rowHasFieldTooLong = false;
  let rowColumnLimitExceeded = false;
  let rowHasMalformedQuote = false;
  let headerRowRejected = false;
  let currentLine = 1;
  let recordStartLine = 1;
  let rowHasAnyContent = false;
  let dataRowCount = 0;

  const resetRowState = (): void => {
    cells = [];
    field = '';
    inQuotes = false;
    fieldStartedQuoted = false;
    afterClosingQuote = false;
    fieldTooLongReported = false;
    rowHasFieldTooLong = false;
    rowColumnLimitExceeded = false;
    rowHasMalformedQuote = false;
    recordStartLine = currentLine;
    rowHasAnyContent = false;
  };

  const pushCell = (): void => {
    if (cells.length >= maxColumns) {
      if (!rowColumnLimitExceeded) {
        rowColumnLimitExceeded = true;
        errorCollector.push(
          createImportError(
            'CSV_COLUMN_COUNT_MISMATCH',
            'dataset',
            null,
            `${sourceLabel}:line:${recordStartLine}`,
            null,
            `Row starting at line ${recordStartLine} exceeds maximum allowed column count (${maxColumns}).`,
          ),
        );
      }
      field = '';
      fieldStartedQuoted = false;
      afterClosingQuote = false;
      fieldTooLongReported = false;
      return;
    }

    if (field.length > 0 || fieldStartedQuoted) {
      rowHasAnyContent = true;
    }
    cells.push(field);
    field = '';
    fieldStartedQuoted = false;
    afterClosingQuote = false;
    fieldTooLongReported = false;
  };

  const commitRow = (): boolean => {
    pushCell();
    const isBlankRow =
      cells.length === 1 && cells[0].trim().length === 0 && !rowHasAnyContent;
    if (!isBlankRow) {
      const isRowInvalid =
        rowHasMalformedQuote || rowColumnLimitExceeded || rowHasFieldTooLong;
      if (isRowInvalid) {
        if (rows.length === 0) {
          headerRowRejected = true;
          resetRowState();
          return true; // fatal stop: never promote row 2 to become header
        }
        resetRowState();
        return false;
      }

      if (rows.length > 0) {
        dataRowCount += 1;
        const rowErr = checkRowCountLimit(
          dataRowCount,
          limits.maxRowsPerTable,
          `${sourceLabel}:line:${recordStartLine}`,
          'CSV data row',
        );
        if (rowErr) {
          errorCollector.push(rowErr);
          return true; // fatal stop to cap memory
        }
      }
      rows.push({ lineNumber: recordStartLine, cells });
    }
    resetRowState();
    return false;
  };

  const appendChar = (ch: string): void => {
    if (field.length >= limits.maxFieldLength) {
      rowHasFieldTooLong = true;
      if (!fieldTooLongReported) {
        fieldTooLongReported = true;
        errorCollector.push(
          createImportError(
            'FIELD_LENGTH_LIMIT_EXCEEDED',
            'dataset',
            null,
            `${sourceLabel}:line:${recordStartLine}`,
            `col:${cells.length + 1}`,
            `CSV field at line ${recordStartLine}, column ${cells.length + 1} exceeds maximum length of ${limits.maxFieldLength} characters.`,
          ),
        );
      }
      return;
    }
    field += ch;
  };

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];

    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < text.length && text[i + 1] === '"') {
          appendChar('"');
          i += 1;
        } else {
          inQuotes = false;
          afterClosingQuote = true;
        }
      } else if (ch === '\r') {
        if (i + 1 < text.length && text[i + 1] === '\n') {
          appendChar('\n');
          i += 1;
        } else {
          appendChar('\n');
        }
        currentLine += 1;
      } else if (ch === '\n') {
        appendChar('\n');
        currentLine += 1;
      } else {
        appendChar(ch);
      }
      continue;
    }

    if (afterClosingQuote) {
      if (ch === ',') {
        pushCell();
      } else if (ch === '\r') {
        if (i + 1 < text.length && text[i + 1] === '\n') {
          i += 1;
        }
        currentLine += 1;
        if (commitRow()) {
          return { rows, fatal: true, headerRowRejected };
        }
      } else if (ch === '\n') {
        currentLine += 1;
        if (commitRow()) {
          return { rows, fatal: true, headerRowRejected };
        }
      } else {
        if (!rowHasMalformedQuote) {
          rowHasMalformedQuote = true;
          errorCollector.push(
            createImportError(
              'CSV_MALFORMED_QUOTE',
              'dataset',
              null,
              `${sourceLabel}:line:${recordStartLine}`,
              `col:${cells.length + 1}`,
              `Unexpected character "${ch}" after closing quote at line ${currentLine}, column ${cells.length + 1}.`,
            ),
          );
        }
        // Keep scanning until end-of-line to recover cleanly
      }
      continue;
    }

    if (ch === '"') {
      if (field.length === 0 && !fieldStartedQuoted) {
        inQuotes = true;
        fieldStartedQuoted = true;
        rowHasAnyContent = true;
      } else {
        if (!rowHasMalformedQuote) {
          rowHasMalformedQuote = true;
          errorCollector.push(
            createImportError(
              'CSV_MALFORMED_QUOTE',
              'dataset',
              null,
              `${sourceLabel}:line:${recordStartLine}`,
              `col:${cells.length + 1}`,
              `Unexpected double quote inside unquoted CSV field at line ${currentLine}, column ${cells.length + 1}.`,
            ),
          );
        }
      }
    } else if (ch === ',') {
      pushCell();
    } else if (ch === '\r') {
      if (i + 1 < text.length && text[i + 1] === '\n') {
        i += 1;
      }
      currentLine += 1;
      if (commitRow()) {
        return { rows, fatal: true, headerRowRejected };
      }
    } else if (ch === '\n') {
      currentLine += 1;
      if (commitRow()) {
        return { rows, fatal: true, headerRowRejected };
      }
    } else {
      appendChar(ch);
    }
  }

  if (inQuotes) {
    errorCollector.push(
      createImportError(
        'CSV_MALFORMED_QUOTE',
        'dataset',
        null,
        `${sourceLabel}:line:${recordStartLine}`,
        `col:${cells.length + 1}`,
        `Unclosed quoted CSV field starting at line ${recordStartLine}, column ${cells.length + 1}.`,
      ),
    );
    if (rows.length === 0) {
      headerRowRejected = true;
    }
    return { rows, fatal: true, headerRowRejected };
  }

  // Commit final row if text did not end with a newline
  if (
    cells.length > 0 ||
    field.length > 0 ||
    fieldStartedQuoted ||
    afterClosingQuote ||
    rowHasAnyContent
  ) {
    if (commitRow()) {
      return { rows, fatal: true, headerRowRejected };
    }
  }

  return { rows, fatal: false, headerRowRejected };
}

/**
 * Pure RFC 4180 CSV table parser supporting UTF-8 BOM, CRLF/LF/CR endings,
 * quoted commas, embedded newlines, escaped quotes (`""`), header validation,
 * prototype-pollution guards, and byte/row/column/field-length limits.
 */
export function parseCsvTable(
  rawText: string,
  limits: Readonly<BacktestImportLimits>,
  options: ParseCsvOptions,
): ParseCsvResult {
  const { sourceLabel, requiredColumns } = options;
  const maxColumns =
    options.maxColumns ??
    Math.max((requiredColumns?.length ?? 0) * 4, DEFAULT_MAX_CSV_COLUMNS);

  const errorCollector = createBoundedDiagnosticCollector<BacktestImportError>(
    limits.maxErrors,
  );
  const warningCollector =
    createBoundedDiagnosticCollector<BacktestImportWarning>(limits.maxWarnings);

  if (typeof rawText !== 'string') {
    errorCollector.push(
      createImportError(
        'CSV_MALFORMED_QUOTE',
        'dataset',
        null,
        sourceLabel,
        null,
        `CSV input "${sourceLabel}" must be a string.`,
      ),
    );
    return {
      ok: false,
      byteLength: 0,
      headers: [],
      rows: [],
      errors: errorCollector.finalize(compareImportDiagnostics),
      warnings: warningCollector.finalize(compareImportDiagnostics),
    };
  }

  const sizeCheck = checkInputByteSize(rawText, limits, sourceLabel);
  if (sizeCheck.ok && sizeCheck.warning) {
    warningCollector.push(sizeCheck.warning);
  }

  if (!sizeCheck.ok) {
    errorCollector.push(sizeCheck.error);
    return {
      ok: false,
      byteLength: sizeCheck.byteLength,
      headers: [],
      rows: [],
      errors: errorCollector.finalize(compareImportDiagnostics),
      warnings: warningCollector.finalize(compareImportDiagnostics),
    };
  }

  const cleaned = stripUtf8Bom(rawText);
  if (cleaned.trim().length === 0) {
    if (requiredColumns && requiredColumns.length > 0) {
      errorCollector.push(
        createImportError(
          'CSV_MISSING_HEADER',
          'dataset',
          null,
          sourceLabel,
          null,
          `CSV input "${sourceLabel}" is empty and missing required header row.`,
        ),
      );
    }
    const finalizedErrors = errorCollector.finalize(compareImportDiagnostics);
    return {
      ok: finalizedErrors.totalCount === 0,
      byteLength: sizeCheck.byteLength,
      headers: [],
      rows: [],
      errors: finalizedErrors,
      warnings: warningCollector.finalize(compareImportDiagnostics),
    };
  }

  const tokenized = tokenizeRfc4180Csv(
    cleaned,
    limits,
    sourceLabel,
    maxColumns,
    errorCollector,
  );

  if (tokenized.headerRowRejected || tokenized.rows.length === 0) {
    if (
      !tokenized.headerRowRejected &&
      errorCollector.getTotalCount() === 0 &&
      requiredColumns &&
      requiredColumns.length > 0
    ) {
      errorCollector.push(
        createImportError(
          'CSV_MISSING_HEADER',
          'dataset',
          null,
          sourceLabel,
          null,
          `CSV input "${sourceLabel}" has no valid header row.`,
        ),
      );
    }
    const finalizedErrors = errorCollector.finalize(compareImportDiagnostics);
    return {
      ok: finalizedErrors.totalCount === 0,
      byteLength: sizeCheck.byteLength,
      headers: [],
      rows: [],
      errors: finalizedErrors,
      warnings: warningCollector.finalize(compareImportDiagnostics),
    };
  }

  const headerRow = tokenized.rows[0];
  const headers: string[] = [];
  const seenHeaders = new Set<string>();
  let hasFatalHeaderError = false;

  for (let colIdx = 0; colIdx < headerRow.cells.length; colIdx += 1) {
    const header = headerRow.cells[colIdx].trim();
    if (header.length === 0) {
      errorCollector.push(
        createImportError(
          'CSV_MISSING_HEADER',
          'dataset',
          null,
          `${sourceLabel}:line:${headerRow.lineNumber}`,
          `col:${colIdx + 1}`,
          `Empty CSV header name at column ${colIdx + 1}.`,
        ),
      );
      hasFatalHeaderError = true;
      continue;
    }
    if (FORBIDDEN_OBJECT_KEYS.has(header)) {
      errorCollector.push(
        createImportError(
          'FORBIDDEN_OBJECT_KEY',
          'dataset',
          null,
          `${sourceLabel}:line:${headerRow.lineNumber}`,
          header,
          `Forbidden CSV header name "${header}" rejected to prevent prototype pollution.`,
        ),
      );
      hasFatalHeaderError = true;
      continue;
    }
    if (seenHeaders.has(header)) {
      errorCollector.push(
        createImportError(
          'CSV_DUPLICATE_HEADER',
          'dataset',
          null,
          `${sourceLabel}:line:${headerRow.lineNumber}`,
          header,
          `Duplicate CSV header column "${header}".`,
        ),
      );
      hasFatalHeaderError = true;
      continue;
    }
    seenHeaders.add(header);
    headers.push(header);
  }

  if (requiredColumns && requiredColumns.length > 0) {
    const requiredSet = new Set(requiredColumns);
    const missing = requiredColumns.filter((col) => !seenHeaders.has(col));
    if (missing.length > 0) {
      for (const col of missing) {
        errorCollector.push(
          createImportError(
            'CSV_MISSING_HEADER',
            'dataset',
            null,
            `${sourceLabel}:line:${headerRow.lineNumber}`,
            col,
            `Required CSV column "${col}" is missing from header row.`,
          ),
        );
      }
      hasFatalHeaderError = true;
    }

    for (const col of headers) {
      if (!requiredSet.has(col)) {
        warningCollector.push(
          createImportWarning(
            'CSV_UNKNOWN_COLUMN',
            'dataset',
            null,
            `${sourceLabel}:line:${headerRow.lineNumber}`,
            col,
            `Unknown CSV column "${col}" will be ignored.`,
          ),
        );
      }
    }
  }

  const parsedRows: ParsedCsvRow[] = [];
  if (!hasFatalHeaderError && !tokenized.fatal) {
    for (let i = 1; i < tokenized.rows.length; i += 1) {
      const tokenRow = tokenized.rows[i];
      if (tokenRow.cells.length !== headers.length) {
        errorCollector.push(
          createImportError(
            'CSV_COLUMN_COUNT_MISMATCH',
            'dataset',
            null,
            `${sourceLabel}:line:${tokenRow.lineNumber}`,
            null,
            `CSV row at line ${tokenRow.lineNumber} has ${tokenRow.cells.length} column(s); expected ${headers.length}.`,
          ),
        );
        continue;
      }

      const values: Record<string, string> = {};
      for (let colIdx = 0; colIdx < headers.length; colIdx += 1) {
        values[headers[colIdx]] = tokenRow.cells[colIdx];
      }

      parsedRows.push({
        lineNumber: tokenRow.lineNumber,
        rowIndex: i,
        values,
      });
    }
  }

  const finalizedErrors = errorCollector.finalize(compareImportDiagnostics);
  const finalizedWarnings = warningCollector.finalize(compareImportDiagnostics);

  return {
    ok: finalizedErrors.totalCount === 0,
    byteLength: sizeCheck.byteLength,
    headers,
    rows: parsedRows,
    errors: finalizedErrors,
    warnings: finalizedWarnings,
  };
}

// ============================================================================
// 5. Strict Numeric Parsing (Zero-Preserving, Zero Imputation)
// ============================================================================

export interface ParseStrictNumberOptions {
  /** Reject values <= 0 with `INVALID_PRICE` (used for market prices). */
  positiveOnly?: boolean;
  /** Reject negative values with `INVALID_NUMERIC_VALUE`. */
  nonNegativeOnly?: boolean;
  /** Reject non-integer values with `INVALID_NUMERIC_VALUE`. */
  integerOnly?: boolean;
}

export type ParseStrictNumberResult =
  | { ok: true; value: number | null }
  | {
      ok: false;
      code: 'INVALID_NUMERIC_VALUE' | 'INVALID_PRICE';
      message: string;
    };

/**
 * Strictly parses a numeric value while preserving `0` (normalizing `-0` -> `0`)
 * and keeping missing inputs (`null`, `undefined`, `""`, `"null"`, `"N/A"`, `"NA"`)
 * strictly as `null` — never converting missing values into `0`.
 *
 * Rejects booleans, objects, comma-grouped strings (`"1,234"`), currency/percent
 * suffixes (`"$1.10"`, `"2.3%"`), `"NaN"`, `"Infinity"`, and lone hyphens (`"-"`).
 */
export function parseStrictNullableNumber(
  raw: unknown,
  options: ParseStrictNumberOptions = {},
): ParseStrictNumberResult {
  const { positiveOnly = false, nonNegativeOnly = false, integerOnly = false } =
    options;

  if (raw === null || raw === undefined) {
    return { ok: true, value: null };
  }

  let parsed: number;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) {
      return {
        ok: false,
        code: positiveOnly ? 'INVALID_PRICE' : 'INVALID_NUMERIC_VALUE',
        message: `Non-finite numeric value "${String(raw)}" is not allowed.`,
      };
    }
    parsed = normalizeZero(raw);
  } else if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (MISSING_STRING_TOKENS.has(trimmed.toLowerCase())) {
      return { ok: true, value: null };
    }
    if (!STRICT_NUMBER_PATTERN.test(trimmed)) {
      return {
        ok: false,
        code: positiveOnly ? 'INVALID_PRICE' : 'INVALID_NUMERIC_VALUE',
        message: `Invalid numeric value "${trimmed}". Expected a plain decimal or scientific number without commas, currency symbols, or unit suffixes.`,
      };
    }
    parsed = normalizeZero(Number(trimmed));
    if (!Number.isFinite(parsed)) {
      return {
        ok: false,
        code: positiveOnly ? 'INVALID_PRICE' : 'INVALID_NUMERIC_VALUE',
        message: `Numeric value "${trimmed}" overflows finite IEEE 754 precision.`,
      };
    }
  } else {
    return {
      ok: false,
      code: positiveOnly ? 'INVALID_PRICE' : 'INVALID_NUMERIC_VALUE',
      message: `Expected numeric or numeric-string value, received type "${typeof raw}".`,
    };
  }

  if (positiveOnly && parsed <= 0) {
    return {
      ok: false,
      code: 'INVALID_PRICE',
      message: `Price must be strictly positive (> 0), received "${parsed}".`,
    };
  }

  if (nonNegativeOnly && parsed < 0) {
    return {
      ok: false,
      code: 'INVALID_NUMERIC_VALUE',
      message: `Value must be non-negative (>= 0), received "${parsed}".`,
    };
  }

  if (integerOnly && !Number.isInteger(parsed)) {
    return {
      ok: false,
      code: 'INVALID_NUMERIC_VALUE',
      message: `Value must be an integer, received "${parsed}".`,
    };
  }

  return { ok: true, value: parsed };
}

// ============================================================================
// 6. Provenance URL Validation (URL API + Scheme & Length Restrictions)
// ============================================================================

export interface ValidateProvenanceUrlOptions {
  /** Allow `http:` with a non-fatal warning. Defaults to true for parity with backtestEngine.ts. */
  allowHttp?: boolean;
}

export type ValidateProvenanceUrlResult =
  | {
      ok: true;
      url: string;
      protocol: 'https:' | 'http:';
      warningCode: 'HTTP_PROVENANCE_URL' | null;
    }
  | {
      ok: false;
      code:
        | 'MISSING_PROVENANCE_SOURCE'
        | 'INVALID_PROVENANCE_URL'
        | 'PROVENANCE_URL_TOO_LONG';
      message: string;
    };

/**
 * Validates an official provenance URL using the standard `URL` API.
 * Rejects dangerous schemes (`javascript:`, `data:`, `blob:`, `file:`, `ftp:`),
 * embedded credentials (`user:pass@`), control characters, embedded whitespace,
 * empty/dotless/local/private hostnames, raw IPv4/IPv6 literals (including
 * integer/hex forms normalized by `URL`), and URLs outside
 * `[MIN_HTTPS_URL_LENGTH, MAX_HTTPS_URL_LENGTH]`.
 *
 * Deliberate exception: `http:` remains accepted when `allowHttp` is true
 * (default) so legacy official archive links (e.g. older BLS/BEA pages) are
 * preserved, while always emitting an `HTTP_PROVENANCE_URL` warning.
 */
export function validateProvenanceUrl(
  raw: unknown,
  options: ValidateProvenanceUrlOptions = {},
): ValidateProvenanceUrlResult {
  const allowHttp = options.allowHttp ?? true;

  if (typeof raw !== 'string') {
    return {
      ok: false,
      code: 'MISSING_PROVENANCE_SOURCE',
      message: 'Provenance sourceUrl must be a non-empty http(s) URL string.',
    };
  }

  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return {
      ok: false,
      code: 'MISSING_PROVENANCE_SOURCE',
      message: 'Provenance sourceUrl is required and cannot be empty.',
    };
  }

  if (trimmed.length > MAX_HTTPS_URL_LENGTH) {
    return {
      ok: false,
      code: 'PROVENANCE_URL_TOO_LONG',
      message: `Provenance sourceUrl length (${trimmed.length}) exceeds maximum allowed length of ${MAX_HTTPS_URL_LENGTH} characters.`,
    };
  }

  if (
    trimmed.length < MIN_HTTPS_URL_LENGTH ||
    CONTROL_CHAR_PATTERN.test(trimmed) ||
    /\s/.test(trimmed)
  ) {
    return {
      ok: false,
      code: 'INVALID_PROVENANCE_URL',
      message: `Provenance sourceUrl "${trimmed}" is malformed or contains invalid whitespace/control characters.`,
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      ok: false,
      code: 'INVALID_PROVENANCE_URL',
      message: `Provenance sourceUrl "${trimmed}" is not a valid absolute URL.`,
    };
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return {
      ok: false,
      code: 'INVALID_PROVENANCE_URL',
      message: `Provenance sourceUrl scheme "${parsed.protocol}" is forbidden. Only "https:"${allowHttp ? ' or "http:"' : ''} URLs are allowed.`,
    };
  }

  if (parsed.protocol === 'http:' && !allowHttp) {
    return {
      ok: false,
      code: 'INVALID_PROVENANCE_URL',
      message: 'Provenance sourceUrl must use "https:" (insecure "http:" is disallowed).',
    };
  }

  if (parsed.username.length > 0 || parsed.password.length > 0) {
    return {
      ok: false,
      code: 'INVALID_PROVENANCE_URL',
      message: 'Provenance sourceUrl must not contain embedded user credentials.',
    };
  }

  const host = parsed.hostname.trim().toLowerCase();
  if (host.length === 0) {
    return {
      ok: false,
      code: 'INVALID_PROVENANCE_URL',
      message: `Provenance sourceUrl "${trimmed}" must include a valid hostname.`,
    };
  }

  if (host.startsWith('[') || host.includes(':')) {
    return {
      ok: false,
      code: 'INVALID_PROVENANCE_URL',
      message: `Provenance sourceUrl host "${host}" cannot be a raw IPv6 literal.`,
    };
  }

  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    !host.includes('.') ||
    host.startsWith('.') ||
    host.endsWith('.') ||
    host.includes('..') ||
    /\.\d+$/.test(host)
  ) {
    return {
      ok: false,
      code: 'INVALID_PROVENANCE_URL',
      message: `Provenance sourceUrl host "${host}" must be a public DNS domain name (localhost, dotless hosts, local/internal domains, and IP literals are disallowed).`,
    };
  }

  return {
    ok: true,
    url: parsed.toString(),
    protocol: parsed.protocol,
    warningCode: parsed.protocol === 'http:' ? 'HTTP_PROVENANCE_URL' : null,
  };
}

// ============================================================================
// 7. Strict UTC & Eastern Wall-Clock Timestamp Parsing
//    (Reuses `releaseTimezoneService.ts` exclusively)
// ============================================================================

export interface ParseTimestampOptions {
  /** Return `{ ok: true, utcMs: null }` for null/undefined/empty inputs. Defaults to false. */
  allowEmpty?: boolean;
  /** Reject numeric epoch timestamps below 2000-01-01T00:00:00Z. Defaults to true. */
  rejectProbableEpochSeconds?: boolean;
}

export type ParseTimestampResult =
  | {
      ok: true;
      utcMs: number | null;
      utcIso: string | null;
      sourceKind: 'iso_string' | 'epoch_ms' | 'missing';
    }
  | {
      ok: false;
      code:
        | 'INVALID_TIMESTAMP_FORMAT'
        | 'MISSING_TIMEZONE_SUFFIX'
        | 'INVALID_CALENDAR_DATE'
        | 'NON_EXISTENT_DST_TIME'
        | 'AMBIGUOUS_DST_TIME'
        | 'SUSPECTED_EPOCH_SECONDS';
      message: string;
    };

function mapExplicitUtcErrorCode(
  code: ExplicitUtcParseErrorCode,
):
  | 'INVALID_TIMESTAMP_FORMAT'
  | 'MISSING_TIMEZONE_SUFFIX'
  | 'INVALID_CALENDAR_DATE' {
  switch (code) {
    case 'MISSING_TIMEZONE':
      return 'MISSING_TIMEZONE_SUFFIX';
    case 'INVALID_CALENDAR_DATE':
      return 'INVALID_CALENDAR_DATE';
    default:
      return 'INVALID_TIMESTAMP_FORMAT';
  }
}

function mapEasternConversionErrorCode(
  code: EasternConversionErrorCode,
):
  | 'INVALID_TIMESTAMP_FORMAT'
  | 'INVALID_CALENDAR_DATE'
  | 'NON_EXISTENT_DST_TIME'
  | 'AMBIGUOUS_DST_TIME' {
  switch (code) {
    case 'NON_EXISTENT_DST_TIME':
      return 'NON_EXISTENT_DST_TIME';
    case 'AMBIGUOUS_DST_TIME':
      return 'AMBIGUOUS_DST_TIME';
    case 'INVALID_CALENDAR_DATE':
      return 'INVALID_CALENDAR_DATE';
    default:
      return 'INVALID_TIMESTAMP_FORMAT';
  }
}

/**
 * Parses an explicit UTC ISO-8601 string (`Z` or `±HH:MM`) or safe non-negative
 * epoch millisecond integer by delegating all calendar/timezone math to
 * `releaseTimezoneService.ts`.
 *
 * Bare timestamp strings without a timezone suffix are rejected so Eastern
 * wall-clock times are never silently treated as UTC.
 */
export function parseBacktestUtcTimestamp(
  raw: unknown,
  options: ParseTimestampOptions = {},
): ParseTimestampResult {
  const { allowEmpty = false, rejectProbableEpochSeconds = true } = options;

  if (
    raw === null ||
    raw === undefined ||
    (typeof raw === 'string' &&
      MISSING_STRING_TOKENS.has(raw.trim().toLowerCase()))
  ) {
    if (allowEmpty) {
      return { ok: true, utcMs: null, utcIso: null, sourceKind: 'missing' };
    }
    return {
      ok: false,
      code: 'INVALID_TIMESTAMP_FORMAT',
      message: 'Explicit UTC timestamp is required (ISO-8601 with "Z"/offset or epoch ms).',
    };
  }

  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || !Number.isSafeInteger(raw) || raw < 0) {
      return {
        ok: false,
        code: 'INVALID_TIMESTAMP_FORMAT',
        message: `Epoch millisecond timestamp must be a non-negative safe integer (received "${String(raw)}").`,
      };
    }
    const normalizedRaw = normalizeZero(raw);
    if (
      rejectProbableEpochSeconds &&
      normalizedRaw > 0 &&
      normalizedRaw < EPOCH_SECONDS_HEURISTIC_CUTOFF_MS
    ) {
      return {
        ok: false,
        code: 'SUSPECTED_EPOCH_SECONDS',
        message: `Numeric timestamp "${normalizedRaw}" is earlier than 2000-01-01T00:00:00Z and looks like Unix epoch seconds instead of milliseconds.`,
      };
    }
    const formatted = formatUtcMsToEasternReleaseTime(normalizedRaw);
    if (!formatted.ok) {
      return {
        ok: false,
        code: mapEasternConversionErrorCode(formatted.code),
        message: formatted.message,
      };
    }
    return {
      ok: true,
      utcMs: normalizeZero(formatted.utcMs),
      utcIso: formatted.utcIso,
      sourceKind: 'epoch_ms',
    };
  }

  if (typeof raw === 'string') {
    const parsed = parseExplicitUtcOrOffsetTimestamp(raw);
    if (!parsed.ok) {
      return {
        ok: false,
        code: mapExplicitUtcErrorCode(parsed.code),
        message: parsed.message,
      };
    }
    return {
      ok: true,
      utcMs: parsed.utcMs,
      utcIso: parsed.utcIso,
      sourceKind: 'iso_string',
    };
  }

  return {
    ok: false,
    code: 'INVALID_TIMESTAMP_FORMAT',
    message: `Expected UTC ISO-8601 string or epoch ms integer, received type "${typeof raw}".`,
  };
}

export interface ParseEasternWallClockOptions {
  allowEmpty?: boolean;
  disambiguation?: BacktestEasternDstPolicy;
}

/**
 * Explicitly converts an America/New_York wall-clock string into UTC ms using
 * `releaseTimezoneService.convertEasternWallClockToUtc`.
 * Rejects spring-forward gap times and un-disambiguated fall-back repeated hours.
 */
export function parseBacktestEasternWallClockTimestamp(
  raw: unknown,
  options: ParseEasternWallClockOptions = {},
): ParseTimestampResult {
  const { allowEmpty = false, disambiguation = 'reject' } = options;

  if (
    raw === null ||
    raw === undefined ||
    (typeof raw === 'string' &&
      MISSING_STRING_TOKENS.has(raw.trim().toLowerCase()))
  ) {
    if (allowEmpty) {
      return { ok: true, utcMs: null, utcIso: null, sourceKind: 'missing' };
    }
    return {
      ok: false,
      code: 'INVALID_TIMESTAMP_FORMAT',
      message: 'America/New_York wall-clock timestamp is required.',
    };
  }

  if (typeof raw !== 'string') {
    return {
      ok: false,
      code: 'INVALID_TIMESTAMP_FORMAT',
      message: `Expected America/New_York wall-clock string, received type "${typeof raw}".`,
    };
  }

  const converted = convertEasternWallClockToUtc(raw, { disambiguation });
  if (!converted.ok) {
    return {
      ok: false,
      code: mapEasternConversionErrorCode(converted.code),
      message: converted.message,
    };
  }

  return {
    ok: true,
    utcMs: converted.utcMs,
    utcIso: converted.utcIso,
    sourceKind: 'iso_string',
  };
}

// ============================================================================
// 8. Canonical Registry & Instrument Classification (Step 3)
// ============================================================================

const INDICATOR_BY_ID: ReadonlyMap<string, UsdIndicatorDefinition> = new Map(
  USD_INDICATOR_REGISTRY.map((indicator) => [indicator.id, indicator]),
);

const VALID_RELEASE_STATUSES: ReadonlySet<EconomicReleaseStatus> = new Set([
  'scheduled',
  'released',
  'revised',
  'missing',
]);

const VALID_VINTAGE_STATUSES: ReadonlySet<BacktestReleaseVintageStatus> =
  new Set(['first_release', 'revised', 'unknown_vintage']);

const VALID_USD_DIRECTIONS: ReadonlySet<UsdDirectionPrediction> = new Set([
  'bullish',
  'bearish',
  'neutral',
]);

// Accept canonical 3-letter index ("DXY") or 6-letter FX pair optionally slash-delimited ("EUR/USD").
const CLEAN_INSTRUMENT_SYMBOL_PATTERN = /^[A-Za-z]{3}(?:\/?[A-Za-z]{3})?$/;

const MULTI_OWNER_AGGREGATION_NOTE =
  'Dataset contains multiple owners. F-03 scoringEngineBuckets remain strictly isolated per ownerUid (personal_unverified tier), whereas top-level economicMetrics, usdMetricsByHorizon, baselines, and indicatorSummaries aggregate across all accepted owners.';

const SINGLE_OWNER_AGGREGATION_NOTE =
  'Single-owner dataset: top-level metrics and F-03 scoringEngineBuckets represent the same owner scope.';

const NO_OWNER_AGGREGATION_NOTE =
  'No accepted forecasts remain after validation/filtering.';

export type ClassifyInstrumentResult =
  | { ok: true; instrument: BacktestInstrumentDescriptor }
  | {
      ok: false;
      code: 'INVALID_PAIR_SYMBOL';
      message: string;
    };

/**
 * Classifies a supported USD market reaction symbol into `usd_index` (`DXY`),
 * `fx_pair_direct`, or `fx_pair_inverse` using canonical scoring conventions
 * without modifying or extending the canonical 14-symbol registry.
 *
 * Rejects wrapper noise (`"$DXY"`, `"D-X-Y"`, `"ICE:DXY"`, `"DX-Y.NYB"`)
 * before invoking `normalizePairSymbol`.
 */
export function classifyUsdMarketInstrument(
  rawSymbol: unknown,
): ClassifyInstrumentResult {
  if (typeof rawSymbol !== 'string') {
    return {
      ok: false,
      code: 'INVALID_PAIR_SYMBOL',
      message: `Market instrument symbol must be a non-empty string (received ${describeDiagnosticValue(rawSymbol)}).`,
    };
  }

  const trimmed = rawSymbol.trim();
  if (trimmed.length === 0) {
    return {
      ok: false,
      code: 'INVALID_PAIR_SYMBOL',
      message: 'Market instrument symbol is required and cannot be empty.',
    };
  }

  if (!CLEAN_INSTRUMENT_SYMBOL_PATTERN.test(trimmed)) {
    return {
      ok: false,
      code: 'INVALID_PAIR_SYMBOL',
      message: `Malformed market instrument symbol "${trimmed}". Expected a clean canonical symbol such as "DXY", "EURUSD", "EUR/USD", or "USDJPY".`,
    };
  }

  const normalized = normalizePairSymbol(trimmed);
  const convention = resolveUsdPairQuoteConvention(normalized);
  if (!convention) {
    return {
      ok: false,
      code: 'INVALID_PAIR_SYMBOL',
      message: `Unsupported USD market instrument symbol "${trimmed}". Only DXY and the 13 canonical USD FX pairs are supported.`,
    };
  }

  if (normalized === 'DXY') {
    return {
      ok: true,
      instrument: {
        symbol: normalized,
        instrumentKind: 'usd_index',
        quoteConvention: convention,
      },
    };
  }

  return {
    ok: true,
    instrument: {
      symbol: normalized,
      instrumentKind:
        convention === 'usd_strengthens_with_price'
          ? 'fx_pair_direct'
          : 'fx_pair_inverse',
      quoteConvention: convention,
    },
  };
}

function compareDuplicateEntries(
  a: BacktestDuplicateRecordEntry,
  b: BacktestDuplicateRecordEntry,
): number {
  const byEntity = compareCodeUnits(a.entityType, b.entityType);
  if (byEntity !== 0) return byEntity;
  const byKind = compareCodeUnits(a.kind, b.kind);
  if (byKind !== 0) return byKind;
  const byKey = compareCodeUnits(a.dedupKey, b.dedupKey);
  if (byKey !== 0) return byKey;
  const byPrimary = compareCodeUnits(a.primaryRowOrPath, b.primaryRowOrPath);
  if (byPrimary !== 0) return byPrimary;
  return compareCodeUnits(a.duplicateRowOrPath, b.duplicateRowOrPath);
}

function compareInstrumentDescriptors(
  a: BacktestInstrumentDescriptor,
  b: BacktestInstrumentDescriptor,
): number {
  return compareCodeUnits(a.symbol, b.symbol);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function readOptionalTrimmedText(
  value: unknown,
): { ok: true; value: string | null } | { ok: false; message: string } {
  if (value === null || value === undefined) {
    return { ok: true, value: null };
  }
  if (typeof value !== 'string') {
    return {
      ok: false,
      message: `Expected string or null, received ${describeDiagnosticValue(value)}.`,
    };
  }
  const trimmed = value.trim();
  if (MISSING_STRING_TOKENS.has(trimmed.toLowerCase())) {
    return { ok: true, value: null };
  }
  return { ok: true, value: trimmed };
}

function readRequiredTrimmedText(
  value: unknown,
  fieldName: string,
): { ok: true; value: string } | { ok: false; message: string } {
  const res = readOptionalTrimmedText(value);
  if (!res.ok) {
    return { ok: false, message: `Field "${fieldName}": ${res.message}` };
  }
  if (res.value === null) {
    return {
      ok: false,
      message: `Required field "${fieldName}" is missing or empty.`,
    };
  }
  return { ok: true, value: res.value };
}

function readFirstPresent(
  record: Record<string, unknown>,
  keys: readonly string[],
): unknown {
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(record, key)) {
      return record[key];
    }
  }
  return undefined;
}

function canonicalFieldValueString(value: unknown): string {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (typeof value === 'number') return String(normalizeZero(value));
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (isPlainRecord(value)) {
    const keys = Object.keys(value).sort(compareCodeUnits);
    return `{${keys
      .map((k) => `${JSON.stringify(k)}:${canonicalFieldValueString(value[k])}`)
      .join(',')}}`;
  }
  return describeDiagnosticValue(value);
}

function computeRecordFieldDiffs(
  first: Record<string, unknown>,
  second: Record<string, unknown>,
  prefix = '',
): BacktestDuplicateFieldDiff[] {
  const allKeys = Array.from(
    new Set([...Object.keys(first), ...Object.keys(second)]),
  ).sort(compareCodeUnits);
  const diffs: BacktestDuplicateFieldDiff[] = [];

  for (const key of allKeys) {
    const fullKey = prefix ? `${prefix}.${key}` : key;
    const v1 = first[key];
    const v2 = second[key];
    if (isPlainRecord(v1) && isPlainRecord(v2)) {
      diffs.push(...computeRecordFieldDiffs(v1, v2, fullKey));
      continue;
    }
    const s1 = canonicalFieldValueString(v1);
    const s2 = canonicalFieldValueString(v2);
    if (s1 !== s2) {
      diffs.push({
        field: fullKey,
        firstValue: s1,
        conflictingValue: s2,
      });
    }
  }

  return diffs;
}

function createEmptyReleaseCounts(): BacktestReleaseEntityImportCounts {
  return {
    totalInput: 0,
    accepted: 0,
    rejected: 0,
    exactDuplicates: 0,
    conflictingDuplicates: 0,
    incomplete: 0,
    filteredOutByOwner: 0,
    firstReleaseCount: 0,
    revisedCount: 0,
    unknownVintageCount: 0,
    orphanRevisionCount: 0,
    missingActualCount: 0,
    missingPreviousPeriodCount: 0,
    missingConsensusCount: 0,
    missingSourcePublishedCount: 0,
    scheduledCount: 0,
  };
}

function createEmptyForecastCounts(): BacktestForecastEntityImportCounts {
  return {
    totalInput: 0,
    accepted: 0,
    rejected: 0,
    exactDuplicates: 0,
    conflictingDuplicates: 0,
    incomplete: 0,
    filteredOutByOwner: 0,
    missingPointAndRangeCount: 0,
    pointForecastCount: 0,
    rangeForecastCount: 0,
  };
}

function createEmptySnapshotCounts(): BacktestMarketSnapshotEntityImportCounts {
  return {
    totalInput: 0,
    accepted: 0,
    rejected: 0,
    exactDuplicates: 0,
    conflictingDuplicates: 0,
    incomplete: 0,
    filteredOutByOwner: 0,
    missingReleasePriceCount: 0,
    missingHorizonPriceCount: 0,
    missingCollectedAtCount: 0,
  };
}

function createEmptyInstrumentBreakdown(): BacktestInstrumentBreakdown {
  return {
    usdIndexCount: 0,
    fxDirectCount: 0,
    fxInverseCount: 0,
    distinctSymbols: [],
    bySymbol: [],
  };
}

function createEmptyMultiOwnerDiagnostics(
  requestedOwners: readonly string[] = [],
  applied = false,
): BacktestMultiOwnerDiagnostics {
  return {
    distinctOwnersInInput: [],
    distinctOwnersAccepted: [],
    isMultiOwnerInput: false,
    isMultiOwnerAccepted: false,
    aggregationNote: NO_OWNER_AGGREGATION_NOTE,
    ownerFilter: {
      applied,
      requestedOwners,
      matchedOwners: [],
      excludedOwners: [],
      filteredOutForecastCount: 0,
      filteredOutUnreferencedReleaseCount: 0,
      filteredOutUnreferencedSnapshotCount: 0,
    },
  };
}

// ============================================================================
// 9. Config, Provenance & Record Normalizers (Step 3)
// ============================================================================

interface ResolvedImportConfig {
  datasetId: string;
  evaluationAsOfUtcMs: number;
  mode: BacktestImportMode;
  requireProvenance: boolean;
  requireSourcePublishedUtc: boolean;
  provenanceInheritance: BacktestProvenanceInheritanceMode;
  datasetSourceName: string | null;
  datasetSourceUrl: string | null;
  datasetNotes: string | null;
  strictUnitLabelCheck: boolean;
  rejectProbableEpochSeconds: boolean;
  ownerFilterApplied: boolean;
  requestedOwners: readonly string[];
  requestedOwnerSet: ReadonlySet<string>;
  limits: Readonly<BacktestImportLimits>;
}

interface ValidatedProvenanceResolution {
  ok: true;
  sourceName: string | null;
  sourceUrl: string | null;
  usedInherited: boolean;
  httpWarning: boolean;
}

interface CandidateRecord<T> {
  record: T;
  rowOrPath: string;
  entityId: string;
  serialized: string;
}

function validateAndResolveDatasetProvenance(
  raw: BacktestDatasetProvenanceInput | unknown,
  rowOrPath: string,
  errorCollector: BoundedDiagnosticCollector<BacktestImportError>,
  warningCollector: BoundedDiagnosticCollector<BacktestImportWarning>,
): {
  ok: boolean;
  sourceName: string | null;
  sourceUrl: string | null;
  notes: string | null;
} {
  if (raw === null || raw === undefined) {
    return { ok: true, sourceName: null, sourceUrl: null, notes: null };
  }
  if (!isPlainRecord(raw)) {
    errorCollector.push(
      createImportError(
        'INVALID_RECORD_SHAPE',
        'dataset',
        null,
        rowOrPath,
        'provenance',
        'Dataset provenance must be a plain object with sourceName and sourceUrl.',
      ),
    );
    return { ok: false, sourceName: null, sourceUrl: null, notes: null };
  }

  const nameRes = readRequiredTrimmedText(raw.sourceName, 'provenance.sourceName');
  const urlRes = validateProvenanceUrl(raw.sourceUrl, { allowHttp: true });
  const notesRes = readOptionalTrimmedText(raw.notes);

  let ok = true;
  if (!nameRes.ok) {
    ok = false;
    errorCollector.push(
      createImportError(
        'MISSING_PROVENANCE_SOURCE',
        'dataset',
        null,
        rowOrPath,
        'provenance.sourceName',
        nameRes.message,
      ),
    );
  }
  if (!urlRes.ok) {
    ok = false;
    errorCollector.push(
      createImportError(
        urlRes.code,
        'dataset',
        null,
        rowOrPath,
        'provenance.sourceUrl',
        urlRes.message,
      ),
    );
  } else if (urlRes.warningCode === 'HTTP_PROVENANCE_URL') {
    warningCollector.push(
      createImportWarning(
        'HTTP_PROVENANCE_URL',
        'dataset',
        null,
        rowOrPath,
        'provenance.sourceUrl',
        `Dataset provenance URL uses insecure "http:" instead of "https:": ${urlRes.url}.`,
      ),
    );
  }
  if (!notesRes.ok) {
    ok = false;
    errorCollector.push(
      createImportError(
        'INVALID_RECORD_SHAPE',
        'dataset',
        null,
        rowOrPath,
        'provenance.notes',
        notesRes.message,
      ),
    );
  }

  return {
    ok,
    sourceName: nameRes.ok ? nameRes.value : null,
    sourceUrl: urlRes.ok ? urlRes.url : null,
    notes: notesRes.ok ? notesRes.value : null,
  };
}

function resolveImportConfig(
  options: BacktestImportOptions,
  fallbackDatasetId: string | null,
  rawEnvelopeProvenance: unknown,
  errorCollector: BoundedDiagnosticCollector<BacktestImportError>,
  warningCollector: BoundedDiagnosticCollector<BacktestImportWarning>,
): { ok: boolean; fatalConfigError: boolean; config: ResolvedImportConfig } {
  let fatalConfigError = false;
  const limitsRes = resolveImportLimits(options?.limits);
  const limits = limitsRes.ok ? limitsRes.limits : DEFAULT_BACKTEST_IMPORT_LIMITS;
  if (!limitsRes.ok) {
    fatalConfigError = true;
    errorCollector.push(limitsRes.error);
  }

  const mode: BacktestImportMode = options?.mode ?? 'quarantine';
  if (mode !== 'strict' && mode !== 'quarantine') {
    fatalConfigError = true;
    errorCollector.push(
      createImportError(
        'INVALID_CONFIG',
        'config',
        null,
        'options.mode',
        'mode',
        `Invalid import mode ${describeDiagnosticValue(options?.mode)}. Expected "strict" or "quarantine".`,
      ),
    );
  }

  const provenanceInheritance: BacktestProvenanceInheritanceMode =
    options?.provenanceInheritance ?? 'record_only';
  if (
    provenanceInheritance !== 'record_only' &&
    provenanceInheritance !== 'allow_dataset_fallback'
  ) {
    fatalConfigError = true;
    errorCollector.push(
      createImportError(
        'INVALID_CONFIG',
        'config',
        null,
        'options.provenanceInheritance',
        'provenanceInheritance',
        `Invalid provenanceInheritance ${describeDiagnosticValue(options?.provenanceInheritance)}. Expected "record_only" or "allow_dataset_fallback".`,
      ),
    );
  }

  const rejectProbableEpochSeconds = options?.rejectProbableEpochSeconds ?? true;
  const requireProvenance = options?.requireProvenance ?? true;
  const requireSourcePublishedUtc = options?.requireSourcePublishedUtc ?? false;
  const strictUnitLabelCheck = options?.strictUnitLabelCheck ?? false;

  const evalTsRes =
    typeof options?.evaluationAsOfUtcMs === 'number'
      ? parseBacktestUtcTimestamp(options.evaluationAsOfUtcMs, {
          allowEmpty: false,
          rejectProbableEpochSeconds,
        })
      : {
          ok: false as const,
          code: 'INVALID_TIMESTAMP_FORMAT' as const,
          message:
            'evaluationAsOfUtcMs must be an explicit finite non-negative safe integer UTC millisecond timestamp.',
        };

  let evaluationAsOfUtcMs = Number.NaN;
  if (!evalTsRes.ok || evalTsRes.utcMs === null) {
    fatalConfigError = true;
    errorCollector.push(
      createImportError(
        'INVALID_EVALUATION_TIMESTAMP',
        'config',
        null,
        'options.evaluationAsOfUtcMs',
        'evaluationAsOfUtcMs',
        evalTsRes.ok ? 'evaluationAsOfUtcMs is required.' : evalTsRes.message,
      ),
    );
  } else {
    evaluationAsOfUtcMs = evalTsRes.utcMs;
  }

  const rawDatasetId = options?.datasetId ?? fallbackDatasetId;
  const datasetIdRes = readRequiredTrimmedText(rawDatasetId, 'datasetId');
  let datasetId = '';
  if (!datasetIdRes.ok || !VALID_DOC_ID_PATTERN.test(datasetIdRes.value)) {
    fatalConfigError = true;
    errorCollector.push(
      createImportError(
        'INVALID_ID',
        'config',
        datasetIdRes.ok ? datasetIdRes.value : null,
        'datasetId',
        'datasetId',
        datasetIdRes.ok
          ? `Invalid datasetId "${datasetIdRes.value}". Must match ${VALID_DOC_ID_PATTERN.source}.`
          : datasetIdRes.message,
      ),
    );
  } else {
    datasetId = datasetIdRes.value;
  }

  let ownerFilterApplied = false;
  const requestedOwnerSet = new Set<string>();
  if (options?.ownerFilter !== undefined && options?.ownerFilter !== null) {
    ownerFilterApplied = true;
    const rawList = Array.isArray(options.ownerFilter)
      ? options.ownerFilter
      : [options.ownerFilter];
    if (rawList.length === 0) {
      fatalConfigError = true;
      errorCollector.push(
        createImportError(
          'INVALID_OWNER_FILTER',
          'config',
          null,
          'options.ownerFilter',
          'ownerFilter',
          'ownerFilter array cannot be empty when supplied.',
        ),
      );
    } else {
      for (let i = 0; i < rawList.length; i += 1) {
        const entry = rawList[i];
        if (typeof entry !== 'string' || !VALID_DOC_ID_PATTERN.test(entry.trim())) {
          fatalConfigError = true;
          errorCollector.push(
            createImportError(
              'INVALID_OWNER_FILTER',
              'config',
              null,
              `options.ownerFilter[${i}]`,
              'ownerFilter',
              `Invalid ownerFilter entry ${describeDiagnosticValue(entry)}. Must match ${VALID_DOC_ID_PATTERN.source}.`,
            ),
          );
          continue;
        }
        requestedOwnerSet.add(entry.trim());
      }
    }
  }

  const provenanceSource =
    options?.datasetProvenance !== undefined
      ? options.datasetProvenance
      : rawEnvelopeProvenance;
  const provenanceRowOrPath =
    options?.datasetProvenance !== undefined
      ? 'options.datasetProvenance'
      : 'provenance';
  const datasetProvRes = validateAndResolveDatasetProvenance(
    provenanceSource,
    provenanceRowOrPath,
    errorCollector,
    warningCollector,
  );

  const requestedOwners = Array.from(requestedOwnerSet).sort(compareCodeUnits);

  return {
    ok: errorCollector.getTotalCount() === 0,
    fatalConfigError,
    config: {
      datasetId,
      evaluationAsOfUtcMs,
      mode: mode === 'strict' ? 'strict' : 'quarantine',
      requireProvenance,
      requireSourcePublishedUtc,
      provenanceInheritance:
        provenanceInheritance === 'allow_dataset_fallback'
          ? 'allow_dataset_fallback'
          : 'record_only',
      datasetSourceName: datasetProvRes.sourceName,
      datasetSourceUrl: datasetProvRes.sourceUrl,
      datasetNotes: datasetProvRes.notes,
      strictUnitLabelCheck,
      rejectProbableEpochSeconds,
      ownerFilterApplied,
      requestedOwners,
      requestedOwnerSet,
      limits,
    },
  };
}

function validateIndicatorAndPeriod(
  rawIndicatorId: unknown,
  rawIndicatorCode: unknown,
  rawReferencePeriod: unknown,
  rawUnitLabel: unknown,
  entityType: 'release' | 'forecast' | 'market_snapshot',
  entityId: string | null,
  rowOrPath: string,
  config: ResolvedImportConfig,
  errorCollector: BoundedDiagnosticCollector<BacktestImportError>,
  warningCollector: BoundedDiagnosticCollector<BacktestImportWarning>,
): {
  ok: boolean;
  indicator: UsdIndicatorDefinition | null;
  referencePeriod: string | null;
  unitLabel: string | null;
} {
  let ok = true;
  let indicator: UsdIndicatorDefinition | null = null;
  let referencePeriod: string | null = null;
  let unitLabel: string | null = null;

  const indIdRes = readRequiredTrimmedText(rawIndicatorId, 'indicatorId');
  if (!indIdRes.ok) {
    ok = false;
    errorCollector.push(
      createImportError(
        'INVALID_INDICATOR_ID',
        entityType,
        entityId,
        rowOrPath,
        'indicatorId',
        indIdRes.message,
      ),
    );
  } else if (indIdRes.value.toUpperCase() === 'DXY') {
    ok = false;
    errorCollector.push(
      createImportError(
        'INVALID_INSTRUMENT_DOMAIN',
        entityType,
        entityId,
        rowOrPath,
        'indicatorId',
        '"DXY" is a USD market reaction instrument (pairSymbol / usdPairScope), not an economic release indicatorId.',
      ),
    );
  } else if (!VALID_DOC_ID_PATTERN.test(indIdRes.value)) {
    ok = false;
    errorCollector.push(
      createImportError(
        'INVALID_ID',
        entityType,
        entityId,
        rowOrPath,
        'indicatorId',
        `Invalid indicatorId "${indIdRes.value}".`,
      ),
    );
  } else {
    const found = INDICATOR_BY_ID.get(indIdRes.value);
    if (!found) {
      ok = false;
      errorCollector.push(
        createImportError(
          'INVALID_INDICATOR_ID',
          entityType,
          entityId,
          rowOrPath,
          'indicatorId',
          `Indicator "${indIdRes.value}" is not present in the canonical 22-indicator USD_INDICATOR_REGISTRY.`,
        ),
      );
    } else {
      indicator = found;
    }
  }

  if (entityType === 'release') {
    const codeRes = readOptionalTrimmedText(rawIndicatorCode);
    if (!codeRes.ok) {
      ok = false;
      errorCollector.push(
        createImportError(
          'INVALID_RECORD_SHAPE',
          entityType,
          entityId,
          rowOrPath,
          'indicatorCode',
          codeRes.message,
        ),
      );
    } else if (indicator) {
      if (codeRes.value !== null && codeRes.value !== indicator.code) {
        ok = false;
        errorCollector.push(
          createImportError(
            'INDICATOR_CODE_MISMATCH',
            entityType,
            entityId,
            rowOrPath,
            'indicatorCode',
            `indicatorCode "${codeRes.value}" does not match canonical code "${indicator.code}" for "${indicator.id}".`,
          ),
        );
      } else if (codeRes.value === null) {
        ok = false;
        errorCollector.push(
          createImportError(
            'INVALID_RECORD_SHAPE',
            entityType,
            entityId,
            rowOrPath,
            'indicatorCode',
            `Release requires non-empty indicatorCode (canonical code for "${indicator.id}" is "${indicator.code}").`,
          ),
        );
      }
    }

    const unitRes = readRequiredTrimmedText(rawUnitLabel, 'unitLabel');
    if (!unitRes.ok) {
      ok = false;
      errorCollector.push(
        createImportError(
          'INVALID_RECORD_SHAPE',
          entityType,
          entityId,
          rowOrPath,
          'unitLabel',
          unitRes.message,
        ),
      );
    } else {
      unitLabel = unitRes.value;
      if (indicator && unitRes.value !== indicator.unitLabel) {
        if (config.strictUnitLabelCheck) {
          ok = false;
          errorCollector.push(
            createImportError(
              'INVALID_RECORD_SHAPE',
              entityType,
              entityId,
              rowOrPath,
              'unitLabel',
              `unitLabel "${unitRes.value}" does not match canonical unitLabel "${indicator.unitLabel}" for "${indicator.id}".`,
            ),
          );
        } else {
          warningCollector.push(
            createImportWarning(
              'UNIT_LABEL_MISMATCH',
              entityType,
              entityId,
              rowOrPath,
              'unitLabel',
              `unitLabel "${unitRes.value}" differs from canonical "${indicator.unitLabel}" for "${indicator.id}".`,
            ),
          );
        }
      }
    }
  }

  if (entityType !== 'market_snapshot') {
    const periodTextRes = readRequiredTrimmedText(
      rawReferencePeriod,
      'referencePeriod',
    );
    if (!periodTextRes.ok) {
      ok = false;
      errorCollector.push(
        createImportError(
          'INVALID_REFERENCE_PERIOD',
          entityType,
          entityId,
          rowOrPath,
          'referencePeriod',
          periodTextRes.message,
        ),
      );
    } else {
      const periodCheck = validateReferencePeriod(
        periodTextRes.value,
        indicator?.cadence,
      );
      if (!periodCheck.ok) {
        ok = false;
        errorCollector.push(
          createImportError(
            'INVALID_REFERENCE_PERIOD',
            entityType,
            entityId,
            rowOrPath,
            'referencePeriod',
            periodCheck.error.message,
          ),
        );
      } else {
        referencePeriod = periodCheck.data;
      }
    }
  }

  return { ok, indicator, referencePeriod, unitLabel };
}

function resolveRecordProvenance(params: {
  rawSourceName: unknown;
  rawSourceUrl: unknown;
  config: ResolvedImportConfig;
  entityType: 'release' | 'market_snapshot';
  entityId: string | null;
  rowOrPath: string;
  requireSourceName: boolean;
  errorCollector: BoundedDiagnosticCollector<BacktestImportError>;
  warningCollector: BoundedDiagnosticCollector<BacktestImportWarning>;
}): ValidatedProvenanceResolution | null {
  const {
    rawSourceName,
    rawSourceUrl,
    config,
    entityType,
    entityId,
    rowOrPath,
    requireSourceName,
    errorCollector,
    warningCollector,
  } = params;

  const nameRes = readOptionalTrimmedText(rawSourceName);
  const urlRes = readOptionalTrimmedText(rawSourceUrl);
  let hasShapeError = false;

  if (!nameRes.ok) {
    hasShapeError = true;
    errorCollector.push(
      createImportError(
        'MISSING_PROVENANCE_SOURCE',
        entityType,
        entityId,
        rowOrPath,
        'sourceName',
        nameRes.message,
      ),
    );
  }
  if (!urlRes.ok) {
    hasShapeError = true;
    errorCollector.push(
      createImportError(
        'INVALID_PROVENANCE_URL',
        entityType,
        entityId,
        rowOrPath,
        'sourceUrl',
        urlRes.message,
      ),
    );
  }
  if (hasShapeError) {
    return null;
  }

  let sourceName = nameRes.ok ? nameRes.value : null;
  let sourceUrl = urlRes.ok ? urlRes.value : null;
  let usedInherited = false;

  if (config.provenanceInheritance === 'allow_dataset_fallback') {
    if (sourceName === null && config.datasetSourceName !== null) {
      sourceName = config.datasetSourceName;
      usedInherited = true;
    }
    if (sourceUrl === null && config.datasetSourceUrl !== null) {
      sourceUrl = config.datasetSourceUrl;
      usedInherited = true;
    }
  }

  let httpWarning = false;
  let ok = true;

  if (sourceUrl !== null) {
    const validatedUrl = validateProvenanceUrl(sourceUrl, { allowHttp: true });
    if (!validatedUrl.ok) {
      ok = false;
      errorCollector.push(
        createImportError(
          validatedUrl.code,
          entityType,
          entityId,
          rowOrPath,
          'sourceUrl',
          validatedUrl.message,
        ),
      );
    } else {
      sourceUrl = validatedUrl.url;
      if (validatedUrl.warningCode === 'HTTP_PROVENANCE_URL') {
        httpWarning = true;
        warningCollector.push(
          createImportWarning(
            'HTTP_PROVENANCE_URL',
            entityType,
            entityId,
            rowOrPath,
            'sourceUrl',
            `Provenance URL uses insecure "http:" instead of "https:": ${validatedUrl.url}.`,
          ),
        );
      }
    }
  } else if (config.requireProvenance) {
    ok = false;
    errorCollector.push(
      createImportError(
        'MISSING_PROVENANCE_SOURCE',
        entityType,
        entityId,
        rowOrPath,
        'sourceUrl',
        `Missing required provenance sourceUrl on ${entityType} "${entityId ?? rowOrPath}".`,
      ),
    );
  }

  if (config.requireProvenance && requireSourceName && sourceName === null) {
    ok = false;
    errorCollector.push(
      createImportError(
        'MISSING_PROVENANCE_SOURCE',
        entityType,
        entityId,
        rowOrPath,
        'sourceName',
        `Missing required provenance sourceName on ${entityType} "${entityId ?? rowOrPath}".`,
      ),
    );
  }

  if (!ok) {
    return null;
  }

  if (usedInherited) {
    warningCollector.push(
      createImportWarning(
        'INHERITED_DATASET_PROVENANCE',
        entityType,
        entityId,
        rowOrPath,
        'provenance',
        `Inherited dataset-level provenance attribution on ${entityType} "${entityId ?? rowOrPath}".`,
      ),
    );
  }

  return {
    ok: true,
    sourceName,
    sourceUrl,
    usedInherited,
    httpWarning,
  };
}

function normalizeReleaseRecord(
  raw: unknown,
  format: BacktestImportFormat,
  rowOrPath: string,
  config: ResolvedImportConfig,
  errorCollector: BoundedDiagnosticCollector<BacktestImportError>,
  warningCollector: BoundedDiagnosticCollector<BacktestImportWarning>,
): {
  record: HistoricalReleaseRecord | null;
  usedInheritedProvenance: boolean;
} {
  if (!isPlainRecord(raw)) {
    errorCollector.push(
      createImportError(
        'INVALID_RECORD_SHAPE',
        'release',
        null,
        rowOrPath,
        null,
        'Release record must be a plain object.',
      ),
    );
    return { record: null, usedInheritedProvenance: false };
  }

  let ok = true;
  const relIdRes = readRequiredTrimmedText(raw.releaseId, 'releaseId');
  let releaseId: string | null = null;
  if (!relIdRes.ok || !VALID_DOC_ID_PATTERN.test(relIdRes.value)) {
    ok = false;
    errorCollector.push(
      createImportError(
        'INVALID_ID',
        'release',
        relIdRes.ok ? relIdRes.value : null,
        rowOrPath,
        'releaseId',
        relIdRes.ok
          ? `Invalid releaseId "${relIdRes.value}".`
          : relIdRes.message,
      ),
    );
  } else {
    releaseId = relIdRes.value;
  }

  const indRes = validateIndicatorAndPeriod(
    raw.indicatorId,
    raw.indicatorCode,
    raw.referencePeriod,
    raw.unitLabel,
    'release',
    releaseId,
    rowOrPath,
    config,
    errorCollector,
    warningCollector,
  );
  if (!indRes.ok) ok = false;

  // Handle nested JSON revision object vs flat CSV row
  let rawRevisionObj: Record<string, unknown> | null = null;
  if (format === 'json') {
    if (!isPlainRecord(raw.revision)) {
      ok = false;
      errorCollector.push(
        createImportError(
          'INVALID_RECORD_SHAPE',
          'release',
          releaseId,
          `${rowOrPath}.revision`,
          'revision',
          'JSON release record requires a nested plain "revision" object.',
        ),
      );
    } else {
      rawRevisionObj = raw.revision;
    }
  } else {
    rawRevisionObj = raw;
  }

  const revNumRaw = rawRevisionObj?.revisionNumber;
  const revNumRes = parseStrictNullableNumber(revNumRaw, {
    integerOnly: true,
    nonNegativeOnly: true,
  });
  let revisionNumber: number | null = null;
  if (!revNumRes.ok || revNumRes.value === null) {
    ok = false;
    errorCollector.push(
      createImportError(
        'INVALID_REVISION_NUMBER',
        'release',
        releaseId,
        rowOrPath,
        'revision.revisionNumber',
        revNumRes.ok
          ? 'revisionNumber is required and must be a non-negative integer.'
          : revNumRes.message,
      ),
    );
  } else {
    revisionNumber = revNumRes.value;
  }

  const entityKey =
    releaseId !== null && revisionNumber !== null
      ? `${releaseId}__rev${revisionNumber}`
      : releaseId;

  const vintageRes = readRequiredTrimmedText(
    rawRevisionObj?.vintageStatus,
    'revision.vintageStatus',
  );
  let vintageStatus: BacktestReleaseVintageStatus | null = null;
  if (
    !vintageRes.ok ||
    !VALID_VINTAGE_STATUSES.has(vintageRes.value as BacktestReleaseVintageStatus)
  ) {
    ok = false;
    errorCollector.push(
      createImportError(
        'INVALID_VINTAGE_STATUS',
        'release',
        entityKey,
        rowOrPath,
        'revision.vintageStatus',
        vintageRes.ok
          ? `Invalid vintageStatus "${vintageRes.value}". Expected "first_release", "revised", or "unknown_vintage".`
          : vintageRes.message,
      ),
    );
  } else {
    vintageStatus = vintageRes.value as BacktestReleaseVintageStatus;
  }

  if (revisionNumber !== null && vintageStatus !== null) {
    if (revisionNumber === 0 && vintageStatus === 'revised') {
      ok = false;
      errorCollector.push(
        createImportError(
          'INVALID_VINTAGE_CONSISTENCY',
          'release',
          entityKey,
          rowOrPath,
          'revision.vintageStatus',
          `Release "${entityKey}" revision 0 cannot have vintageStatus="revised".`,
        ),
      );
    }
    if (revisionNumber > 0 && vintageStatus === 'first_release') {
      ok = false;
      errorCollector.push(
        createImportError(
          'INVALID_VINTAGE_CONSISTENCY',
          'release',
          entityKey,
          rowOrPath,
          'revision.vintageStatus',
          `Release "${entityKey}" revision ${revisionNumber} cannot have vintageStatus="first_release".`,
        ),
      );
    }
  }

  const statusRes = readRequiredTrimmedText(raw.releaseStatus, 'releaseStatus');
  let releaseStatus: EconomicReleaseStatus | null = null;
  if (
    !statusRes.ok ||
    !VALID_RELEASE_STATUSES.has(statusRes.value as EconomicReleaseStatus)
  ) {
    ok = false;
    errorCollector.push(
      createImportError(
        'INVALID_RELEASE_STATUS',
        'release',
        entityKey,
        rowOrPath,
        'releaseStatus',
        statusRes.ok
          ? `Invalid releaseStatus "${statusRes.value}". Expected "scheduled", "released", "revised", or "missing".`
          : statusRes.message,
      ),
    );
  } else {
    releaseStatus = statusRes.value as EconomicReleaseStatus;
  }

  const actualRes = parseStrictNullableNumber(raw.actualValue);
  const prevRes = parseStrictNullableNumber(raw.previousPeriodValue);
  const consRes = parseStrictNullableNumber(raw.consensusValue);
  const revFromRes = parseStrictNullableNumber(rawRevisionObj?.revisedFromValue);

  if (!actualRes.ok) {
    ok = false;
    errorCollector.push(
      createImportError(
        actualRes.code,
        'release',
        entityKey,
        rowOrPath,
        'actualValue',
        actualRes.message,
      ),
    );
  }
  if (!prevRes.ok) {
    ok = false;
    errorCollector.push(
      createImportError(
        prevRes.code,
        'release',
        entityKey,
        rowOrPath,
        'previousPeriodValue',
        prevRes.message,
      ),
    );
  }
  if (!consRes.ok) {
    ok = false;
    errorCollector.push(
      createImportError(
        consRes.code,
        'release',
        entityKey,
        rowOrPath,
        'consensusValue',
        consRes.message,
      ),
    );
  }
  if (!revFromRes.ok) {
    ok = false;
    errorCollector.push(
      createImportError(
        revFromRes.code,
        'release',
        entityKey,
        rowOrPath,
        'revision.revisedFromValue',
        revFromRes.message,
      ),
    );
  }

  if (releaseStatus !== null && actualRes.ok) {
    if (
      (releaseStatus === 'scheduled' || releaseStatus === 'missing') &&
      actualRes.value !== null
    ) {
      ok = false;
      errorCollector.push(
        createImportError(
          'RELEASE_STATUS_ACTUAL_MISMATCH',
          'release',
          entityKey,
          rowOrPath,
          'actualValue',
          `Release with releaseStatus="${releaseStatus}" must have actualValue=null (received ${actualRes.value}).`,
        ),
      );
    }
    if (
      (releaseStatus === 'released' || releaseStatus === 'revised') &&
      actualRes.value === null
    ) {
      ok = false;
      errorCollector.push(
        createImportError(
          'RELEASE_STATUS_ACTUAL_MISMATCH',
          'release',
          entityKey,
          rowOrPath,
          'actualValue',
          `Release with releaseStatus="${releaseStatus}" requires a finite numeric actualValue.`,
        ),
      );
    }
  }

  const schedRaw =
    format === 'json'
      ? readFirstPresent(raw, ['scheduledReleaseUtcMs', 'scheduledReleaseUtc'])
      : raw.scheduledReleaseUtc;
  const pubRaw =
    format === 'json'
      ? readFirstPresent(raw, ['sourcePublishedUtcMs', 'sourcePublishedUtc'])
      : raw.sourcePublishedUtc;
  const revPubRaw =
    format === 'json' && rawRevisionObj
      ? readFirstPresent(rawRevisionObj, [
          'sourcePublishedUtcMs',
          'sourcePublishedUtc',
        ])
      : raw.revisionSourcePublishedUtc;

  const schedRes = parseBacktestUtcTimestamp(schedRaw, {
    allowEmpty: false,
    rejectProbableEpochSeconds: config.rejectProbableEpochSeconds,
  });
  const pubRes = parseBacktestUtcTimestamp(pubRaw, {
    allowEmpty: true,
    rejectProbableEpochSeconds: config.rejectProbableEpochSeconds,
  });
  const revPubRes = parseBacktestUtcTimestamp(revPubRaw, {
    allowEmpty: true,
    rejectProbableEpochSeconds: config.rejectProbableEpochSeconds,
  });

  if (!schedRes.ok || schedRes.utcMs === null) {
    ok = false;
    errorCollector.push(
      createImportError(
        schedRes.ok ? 'INVALID_TIMESTAMP_FORMAT' : schedRes.code,
        'release',
        entityKey,
        rowOrPath,
        'scheduledReleaseUtc',
        schedRes.ok
          ? 'scheduledReleaseUtc is required.'
          : schedRes.message,
      ),
    );
  }
  if (!pubRes.ok) {
    ok = false;
    errorCollector.push(
      createImportError(
        pubRes.code,
        'release',
        entityKey,
        rowOrPath,
        'sourcePublishedUtc',
        pubRes.message,
      ),
    );
  }
  if (!revPubRes.ok) {
    ok = false;
    errorCollector.push(
      createImportError(
        revPubRes.code,
        'release',
        entityKey,
        rowOrPath,
        format === 'json'
          ? 'revision.sourcePublishedUtc'
          : 'revisionSourcePublishedUtc',
        revPubRes.message,
      ),
    );
  }

  const releasePubMs = pubRes.ok ? pubRes.utcMs : null;
  const revisionPubMs = revPubRes.ok ? revPubRes.utcMs : null;
  const effectivePubMs = releasePubMs ?? revisionPubMs;

  if (
    releasePubMs !== null &&
    revisionPubMs !== null &&
    releasePubMs !== revisionPubMs
  ) {
    ok = false;
    errorCollector.push(
      createImportError(
        'CONFLICTING_RELEASE_TIMESTAMPS',
        'release',
        entityKey,
        rowOrPath,
        'sourcePublishedUtc',
        `Conflicting publication timestamps on release "${entityKey ?? rowOrPath}": sourcePublishedUtc (${releasePubMs}) != revision.sourcePublishedUtc (${revisionPubMs}).`,
      ),
    );
  }

  if (releasePubMs !== null && releasePubMs > config.evaluationAsOfUtcMs) {
    ok = false;
    errorCollector.push(
      createImportError(
        'FUTURE_RELEASE_AFTER_EVALUATION',
        'release',
        entityKey,
        rowOrPath,
        'sourcePublishedUtc',
        `Release sourcePublishedUtc (${releasePubMs}) exceeds evaluationAsOfUtcMs (${config.evaluationAsOfUtcMs}).`,
      ),
    );
  }
  if (revisionPubMs !== null && revisionPubMs > config.evaluationAsOfUtcMs) {
    ok = false;
    errorCollector.push(
      createImportError(
        'FUTURE_RELEASE_AFTER_EVALUATION',
        'release',
        entityKey,
        rowOrPath,
        'revision.sourcePublishedUtc',
        `Release revision sourcePublishedUtc (${revisionPubMs}) exceeds evaluationAsOfUtcMs (${config.evaluationAsOfUtcMs}).`,
      ),
    );
  }

  if (
    effectivePubMs === null &&
    (releaseStatus === 'released' || releaseStatus === 'revised')
  ) {
    if (config.requireSourcePublishedUtc) {
      ok = false;
      errorCollector.push(
        createImportError(
          'MISSING_SOURCE_PUBLISHED_TIMESTAMP',
          'release',
          entityKey,
          rowOrPath,
          'sourcePublishedUtc',
          `Release "${entityKey ?? rowOrPath}" is missing explicit sourcePublishedUtc (required when requireSourcePublishedUtc=true).`,
        ),
      );
    } else if (
      schedRes.ok &&
      schedRes.utcMs !== null &&
      schedRes.utcMs > config.evaluationAsOfUtcMs
    ) {
      ok = false;
      errorCollector.push(
        createImportError(
          'FUTURE_RELEASE_AFTER_EVALUATION',
          'release',
          entityKey,
          rowOrPath,
          'scheduledReleaseUtc',
          `Release "${entityKey ?? rowOrPath}" carries an actualValue before scheduledReleaseUtc relative to evaluationAsOfUtcMs.`,
        ),
      );
    } else {
      warningCollector.push(
        createImportWarning(
          'SCHEDULED_ANCHOR_FALLBACK_USED',
          'release',
          entityKey,
          rowOrPath,
          'sourcePublishedUtc',
          `Release "${entityKey ?? rowOrPath}" has no sourcePublishedUtc; engine fallback to scheduledReleaseUtc will apply if enabled.`,
        ),
      );
    }
  }

  let rawProvSourceUrl: unknown = raw.sourceUrl;
  let releaseUrlTextForCheck: ReturnType<typeof readOptionalTrimmedText> | null =
    null;
  if (format === 'json') {
    const revUrlText = readOptionalTrimmedText(rawRevisionObj?.sourceUrl);
    releaseUrlTextForCheck = readOptionalTrimmedText(raw.sourceUrl);
    // Only fall back from revision.sourceUrl to release.sourceUrl when the
    // revision URL is missing/empty/a missing-value token (never swallow non-strings).
    rawProvSourceUrl =
      !revUrlText.ok || revUrlText.value !== null
        ? rawRevisionObj?.sourceUrl
        : raw.sourceUrl;
  }

  const rawProvSourceName = rawRevisionObj?.sourceName;
  const provRes = resolveRecordProvenance({
    rawSourceName: rawProvSourceName,
    rawSourceUrl: rawProvSourceUrl,
    config,
    entityType: 'release',
    entityId: entityKey,
    rowOrPath,
    requireSourceName: true,
    errorCollector,
    warningCollector,
  });
  if (!provRes) {
    ok = false;
  }

  // Also validate release-level sourceUrl independently in JSON so invalid
  // non-strings or insecure http: URLs on raw.sourceUrl are never silently ignored.
  let normalizedReleaseUrl: string | null = provRes?.sourceUrl ?? null;
  if (format === 'json' && raw.sourceUrl !== undefined && raw.sourceUrl !== null) {
    const relUrlText =
      releaseUrlTextForCheck ?? readOptionalTrimmedText(raw.sourceUrl);
    if (!relUrlText.ok) {
      ok = false;
      errorCollector.push(
        createImportError(
          'INVALID_PROVENANCE_URL',
          'release',
          entityKey,
          rowOrPath,
          'sourceUrl',
          relUrlText.message,
        ),
      );
    } else if (relUrlText.value !== null) {
      const relUrlCheck = validateProvenanceUrl(relUrlText.value, {
        allowHttp: true,
      });
      if (!relUrlCheck.ok) {
        ok = false;
        errorCollector.push(
          createImportError(
            relUrlCheck.code,
            'release',
            entityKey,
            rowOrPath,
            'sourceUrl',
            relUrlCheck.message,
          ),
        );
      } else {
        normalizedReleaseUrl = relUrlCheck.url;
        const alreadyWarnedSameUrl =
          provRes?.httpWarning === true &&
          provRes.sourceUrl === relUrlCheck.url;
        if (
          relUrlCheck.warningCode === 'HTTP_PROVENANCE_URL' &&
          !alreadyWarnedSameUrl
        ) {
          warningCollector.push(
            createImportWarning(
              'HTTP_PROVENANCE_URL',
              'release',
              entityKey,
              rowOrPath,
              'sourceUrl',
              `Release provenance URL uses insecure "http:" instead of "https:": ${relUrlCheck.url}.`,
            ),
          );
        }
      }
    }
  }

  if (
    !ok ||
    releaseId === null ||
    !indRes.indicator ||
    indRes.referencePeriod === null ||
    indRes.unitLabel === null ||
    !schedRes.ok ||
    schedRes.utcMs === null ||
    releaseStatus === null ||
    revisionNumber === null ||
    vintageStatus === null ||
    !actualRes.ok ||
    !prevRes.ok ||
    !consRes.ok ||
    !revFromRes.ok ||
    !provRes
  ) {
    return { record: null, usedInheritedProvenance: false };
  }

  // Non-fatal plausibility assessment reusing releaseTimezoneService.ts
  if (effectivePubMs !== null) {
    const plausibility = assessPublicationTimestampPlausibility({
      sourcePublishedUtcMs: effectivePubMs,
      scheduledReleaseUtcMs: schedRes.utcMs,
      nowUtcMs: config.evaluationAsOfUtcMs,
      workflowType: revisionNumber === 0 ? 'initial_publish' : 'revision',
    });
    for (const warn of plausibility.warnings) {
      if (warn.code === 'ET_AS_UTC_OFFSET_SUSPECTED') {
        warningCollector.push(
          createImportWarning(
            'ET_AS_UTC_OFFSET_SUSPECTED',
            'release',
            entityKey,
            rowOrPath,
            'sourcePublishedUtc',
            warn.message,
          ),
        );
      } else if (warn.code === 'BEFORE_SCHEDULED_RELEASE') {
        warningCollector.push(
          createImportWarning(
            'PUBLICATION_BEFORE_SCHEDULED_RELEASE',
            'release',
            entityKey,
            rowOrPath,
            'sourcePublishedUtc',
            warn.message,
          ),
        );
      } else if (warn.code === 'DELAYED_INITIAL_PUBLICATION') {
        warningCollector.push(
          createImportWarning(
            'DELAYED_INITIAL_PUBLICATION',
            'release',
            entityKey,
            rowOrPath,
            'sourcePublishedUtc',
            warn.message,
          ),
        );
      }
    }
  }

  if (vintageStatus === 'unknown_vintage') {
    warningCollector.push(
      createImportWarning(
        'UNKNOWN_VINTAGE_DETECTED',
        'release',
        entityKey,
        rowOrPath,
        'revision.vintageStatus',
        `Release "${entityKey}" is labeled vintageStatus="unknown_vintage". Treat backtest conclusions cautiously.`,
      ),
    );
  }

  return {
    record: {
      releaseId,
      indicatorId: indRes.indicator.id,
      indicatorCode: indRes.indicator.code,
      referencePeriod: indRes.referencePeriod,
      scheduledReleaseUtcMs: schedRes.utcMs,
      sourcePublishedUtcMs: releasePubMs,
      actualValue: actualRes.value,
      previousPeriodValue: prevRes.value,
      consensusValue: consRes.value,
      unitLabel: indRes.unitLabel,
      releaseStatus,
      sourceUrl: normalizedReleaseUrl,
      revision: {
        revisionNumber,
        vintageStatus,
        revisedFromValue: revFromRes.value,
        sourcePublishedUtcMs: revisionPubMs,
        sourceName: provRes.sourceName,
        sourceUrl: provRes.sourceUrl,
      },
    },
    usedInheritedProvenance: provRes.usedInherited,
  };
}

function normalizeMarketSnapshotRecord(
  raw: unknown,
  format: BacktestImportFormat,
  rowOrPath: string,
  config: ResolvedImportConfig,
  errorCollector: BoundedDiagnosticCollector<BacktestImportError>,
  warningCollector: BoundedDiagnosticCollector<BacktestImportWarning>,
): {
  record: HistoricalMarketReactionPrices | null;
  instrument: BacktestInstrumentDescriptor | null;
  usedInheritedProvenance: boolean;
} {
  if (!isPlainRecord(raw)) {
    errorCollector.push(
      createImportError(
        'INVALID_RECORD_SHAPE',
        'market_snapshot',
        null,
        rowOrPath,
        null,
        'Market snapshot record must be a plain object.',
      ),
    );
    return { record: null, instrument: null, usedInheritedProvenance: false };
  }

  let ok = true;
  const snapIdRes = readRequiredTrimmedText(raw.snapshotId, 'snapshotId');
  let snapshotId: string | null = null;
  if (!snapIdRes.ok || !VALID_DOC_ID_PATTERN.test(snapIdRes.value)) {
    ok = false;
    errorCollector.push(
      createImportError(
        'INVALID_ID',
        'market_snapshot',
        snapIdRes.ok ? snapIdRes.value : null,
        rowOrPath,
        'snapshotId',
        snapIdRes.ok
          ? `Invalid snapshotId "${snapIdRes.value}".`
          : snapIdRes.message,
      ),
    );
  } else {
    snapshotId = snapIdRes.value;
  }

  const relIdRes = readRequiredTrimmedText(raw.releaseId, 'releaseId');
  let releaseId: string | null = null;
  if (!relIdRes.ok || !VALID_DOC_ID_PATTERN.test(relIdRes.value)) {
    ok = false;
    errorCollector.push(
      createImportError(
        'INVALID_ID',
        'market_snapshot',
        snapshotId,
        rowOrPath,
        'releaseId',
        relIdRes.ok
          ? `Invalid releaseId "${relIdRes.value}".`
          : relIdRes.message,
      ),
    );
  } else {
    releaseId = relIdRes.value;
  }

  const indRes = validateIndicatorAndPeriod(
    raw.indicatorId,
    undefined,
    undefined,
    undefined,
    'market_snapshot',
    snapshotId,
    rowOrPath,
    config,
    errorCollector,
    warningCollector,
  );
  if (!indRes.ok) ok = false;

  const instRes = classifyUsdMarketInstrument(raw.pairSymbol);
  if (!instRes.ok) {
    ok = false;
    errorCollector.push(
      createImportError(
        instRes.code,
        'market_snapshot',
        snapshotId,
        rowOrPath,
        'pairSymbol',
        instRes.message,
      ),
    );
  }

  const relTsRaw =
    format === 'json'
      ? readFirstPresent(raw, ['releaseTimestampUtcMs', 'releaseTimestampUtc'])
      : raw.releaseTimestampUtc;
  const colTsRaw =
    format === 'json'
      ? readFirstPresent(raw, ['collectedAtUtcMs', 'collectedAtUtc'])
      : raw.collectedAtUtc;

  const relTsRes = parseBacktestUtcTimestamp(relTsRaw, {
    allowEmpty: false,
    rejectProbableEpochSeconds: config.rejectProbableEpochSeconds,
  });
  const colTsRes = parseBacktestUtcTimestamp(colTsRaw, {
    allowEmpty: true,
    rejectProbableEpochSeconds: config.rejectProbableEpochSeconds,
  });

  if (!relTsRes.ok || relTsRes.utcMs === null) {
    ok = false;
    errorCollector.push(
      createImportError(
        relTsRes.ok ? 'INVALID_TIMESTAMP_FORMAT' : relTsRes.code,
        'market_snapshot',
        snapshotId,
        rowOrPath,
        'releaseTimestampUtc',
        relTsRes.ok
          ? 'releaseTimestampUtc is required.'
          : relTsRes.message,
      ),
    );
  } else if (relTsRes.utcMs > config.evaluationAsOfUtcMs) {
    ok = false;
    errorCollector.push(
      createImportError(
        'FUTURE_SNAPSHOT_AFTER_EVALUATION',
        'market_snapshot',
        snapshotId,
        rowOrPath,
        'releaseTimestampUtc',
        `Snapshot releaseTimestampUtc (${relTsRes.utcMs}) exceeds evaluationAsOfUtcMs (${config.evaluationAsOfUtcMs}).`,
      ),
    );
  }

  if (!colTsRes.ok) {
    ok = false;
    errorCollector.push(
      createImportError(
        colTsRes.code,
        'market_snapshot',
        snapshotId,
        rowOrPath,
        'collectedAtUtc',
        colTsRes.message,
      ),
    );
  } else if (colTsRes.utcMs !== null) {
    if (relTsRes.ok && relTsRes.utcMs !== null && colTsRes.utcMs < relTsRes.utcMs) {
      ok = false;
      errorCollector.push(
        createImportError(
          'COLLECTED_BEFORE_RELEASE',
          'market_snapshot',
          snapshotId,
          rowOrPath,
          'collectedAtUtc',
          `Snapshot collectedAtUtc (${colTsRes.utcMs}) is earlier than releaseTimestampUtc (${relTsRes.utcMs}).`,
        ),
      );
    }
    if (colTsRes.utcMs > config.evaluationAsOfUtcMs) {
      ok = false;
      errorCollector.push(
        createImportError(
          'FUTURE_SNAPSHOT_AFTER_EVALUATION',
          'market_snapshot',
          snapshotId,
          rowOrPath,
          'collectedAtUtc',
          `Snapshot collectedAtUtc (${colTsRes.utcMs}) exceeds evaluationAsOfUtcMs (${config.evaluationAsOfUtcMs}).`,
        ),
      );
    }
  }

  const pRel = parseStrictNullableNumber(raw.priceAtRelease, { positiveOnly: true });
  const p15m = parseStrictNullableNumber(raw.priceAt15m, { positiveOnly: true });
  const p30m = parseStrictNullableNumber(raw.priceAt30m, { positiveOnly: true });
  const p1h = parseStrictNullableNumber(raw.priceAt1h, { positiveOnly: true });
  const p4h = parseStrictNullableNumber(raw.priceAt4h, { positiveOnly: true });

  const priceChecks: readonly [string, ParseStrictNumberResult][] = [
    ['priceAtRelease', pRel],
    ['priceAt15m', p15m],
    ['priceAt30m', p30m],
    ['priceAt1h', p1h],
    ['priceAt4h', p4h],
  ];
  for (const [field, res] of priceChecks) {
    if (!res.ok) {
      ok = false;
      errorCollector.push(
        createImportError(
          res.code,
          'market_snapshot',
          snapshotId,
          rowOrPath,
          field,
          res.message,
        ),
      );
    }
  }

  const provRes = resolveRecordProvenance({
    rawSourceName: raw.sourceName,
    rawSourceUrl: raw.sourceUrl,
    config,
    entityType: 'market_snapshot',
    entityId: snapshotId,
    rowOrPath,
    requireSourceName: true,
    errorCollector,
    warningCollector,
  });
  if (!provRes) {
    ok = false;
  }

  if (
    !ok ||
    snapshotId === null ||
    releaseId === null ||
    !indRes.indicator ||
    !instRes.ok ||
    !relTsRes.ok ||
    relTsRes.utcMs === null ||
    !colTsRes.ok ||
    !pRel.ok ||
    !p15m.ok ||
    !p30m.ok ||
    !p1h.ok ||
    !p4h.ok ||
    !provRes
  ) {
    return { record: null, instrument: null, usedInheritedProvenance: false };
  }

  return {
    record: {
      snapshotId,
      releaseId,
      indicatorId: indRes.indicator.id,
      pairSymbol: instRes.instrument.symbol,
      releaseTimestampUtcMs: relTsRes.utcMs,
      collectedAtUtcMs: colTsRes.utcMs,
      sourceName: provRes.sourceName,
      sourceUrl: provRes.sourceUrl,
      priceAtRelease: pRel.value,
      priceAt15m: p15m.value,
      priceAt30m: p30m.value,
      priceAt1h: p1h.value,
      priceAt4h: p4h.value,
    },
    instrument: instRes.instrument,
    usedInheritedProvenance: provRes.usedInherited,
  };
}

function normalizeForecastRecord(
  raw: unknown,
  format: BacktestImportFormat,
  rowOrPath: string,
  config: ResolvedImportConfig,
  errorCollector: BoundedDiagnosticCollector<BacktestImportError>,
  warningCollector: BoundedDiagnosticCollector<BacktestImportWarning>,
): {
  record: HistoricalForecastInput | null;
  instrument: BacktestInstrumentDescriptor | null;
} {
  if (!isPlainRecord(raw)) {
    errorCollector.push(
      createImportError(
        'INVALID_RECORD_SHAPE',
        'forecast',
        null,
        rowOrPath,
        null,
        'Forecast record must be a plain object.',
      ),
    );
    return { record: null, instrument: null };
  }

  let ok = true;
  const fcIdRes = readRequiredTrimmedText(raw.forecastId, 'forecastId');
  let forecastId: string | null = null;
  if (!fcIdRes.ok || !VALID_DOC_ID_PATTERN.test(fcIdRes.value)) {
    ok = false;
    errorCollector.push(
      createImportError(
        'INVALID_ID',
        'forecast',
        fcIdRes.ok ? fcIdRes.value : null,
        rowOrPath,
        'forecastId',
        fcIdRes.ok
          ? `Invalid forecastId "${fcIdRes.value}".`
          : fcIdRes.message,
      ),
    );
  } else {
    forecastId = fcIdRes.value;
  }

  const ownerRes = readRequiredTrimmedText(raw.ownerId, 'ownerId');
  let ownerId: string | null = null;
  if (!ownerRes.ok || !VALID_DOC_ID_PATTERN.test(ownerRes.value)) {
    ok = false;
    errorCollector.push(
      createImportError(
        'INVALID_ID',
        'forecast',
        forecastId,
        rowOrPath,
        'ownerId',
        ownerRes.ok ? `Invalid ownerId "${ownerRes.value}".` : ownerRes.message,
      ),
    );
  } else {
    ownerId = ownerRes.value;
  }

  const relIdRes = readRequiredTrimmedText(raw.releaseId, 'releaseId');
  let releaseId: string | null = null;
  if (!relIdRes.ok || !VALID_DOC_ID_PATTERN.test(relIdRes.value)) {
    ok = false;
    errorCollector.push(
      createImportError(
        'INVALID_ID',
        'forecast',
        forecastId,
        rowOrPath,
        'releaseId',
        relIdRes.ok
          ? `Invalid releaseId "${relIdRes.value}".`
          : relIdRes.message,
      ),
    );
  } else {
    releaseId = relIdRes.value;
  }

  const indRes = validateIndicatorAndPeriod(
    raw.indicatorId,
    undefined,
    raw.referencePeriod,
    undefined,
    'forecast',
    forecastId,
    rowOrPath,
    config,
    errorCollector,
    warningCollector,
  );
  if (!indRes.ok) ok = false;

  const instRes = classifyUsdMarketInstrument(raw.usdPairScope);
  if (!instRes.ok) {
    ok = false;
    errorCollector.push(
      createImportError(
        instRes.code,
        'forecast',
        forecastId,
        rowOrPath,
        'usdPairScope',
        instRes.message,
      ),
    );
  }

  const dirRes = readRequiredTrimmedText(
    raw.usdDirectionPrediction,
    'usdDirectionPrediction',
  );
  let direction: UsdDirectionPrediction | null = null;
  if (
    !dirRes.ok ||
    !VALID_USD_DIRECTIONS.has(dirRes.value.toLowerCase() as UsdDirectionPrediction)
  ) {
    ok = false;
    errorCollector.push(
      createImportError(
        'INVALID_USD_DIRECTION_PREDICTION',
        'forecast',
        forecastId,
        rowOrPath,
        'usdDirectionPrediction',
        dirRes.ok
          ? `Invalid usdDirectionPrediction "${dirRes.value}". Expected "bullish", "bearish", or "neutral".`
          : dirRes.message,
      ),
    );
  } else {
    direction = dirRes.value.toLowerCase() as UsdDirectionPrediction;
  }

  const submitRaw =
    format === 'json'
      ? readFirstPresent(raw, ['submittedAtUtcMs', 'submittedAtUtc'])
      : raw.submittedAtUtc;
  const cutoffRaw =
    format === 'json'
      ? readFirstPresent(raw, ['informationCutoffUtcMs', 'informationCutoffUtc'])
      : raw.informationCutoffUtc;

  const submitRes = parseBacktestUtcTimestamp(submitRaw, {
    allowEmpty: false,
    rejectProbableEpochSeconds: config.rejectProbableEpochSeconds,
  });
  const cutoffRes = parseBacktestUtcTimestamp(cutoffRaw, {
    allowEmpty: false,
    rejectProbableEpochSeconds: config.rejectProbableEpochSeconds,
  });

  if (!submitRes.ok || submitRes.utcMs === null) {
    ok = false;
    errorCollector.push(
      createImportError(
        submitRes.ok ? 'INVALID_TIMESTAMP_FORMAT' : submitRes.code,
        'forecast',
        forecastId,
        rowOrPath,
        'submittedAtUtc',
        submitRes.ok ? 'submittedAtUtc is required.' : submitRes.message,
      ),
    );
  } else if (submitRes.utcMs > config.evaluationAsOfUtcMs) {
    ok = false;
    errorCollector.push(
      createImportError(
        'FUTURE_FORECAST_AFTER_EVALUATION',
        'forecast',
        forecastId,
        rowOrPath,
        'submittedAtUtc',
        `Forecast submittedAtUtc (${submitRes.utcMs}) exceeds evaluationAsOfUtcMs (${config.evaluationAsOfUtcMs}).`,
      ),
    );
  }

  if (!cutoffRes.ok || cutoffRes.utcMs === null) {
    ok = false;
    errorCollector.push(
      createImportError(
        cutoffRes.ok ? 'INVALID_TIMESTAMP_FORMAT' : cutoffRes.code,
        'forecast',
        forecastId,
        rowOrPath,
        'informationCutoffUtc',
        cutoffRes.ok ? 'informationCutoffUtc is required.' : cutoffRes.message,
      ),
    );
  }

  if (
    submitRes.ok &&
    submitRes.utcMs !== null &&
    cutoffRes.ok &&
    cutoffRes.utcMs !== null &&
    cutoffRes.utcMs > submitRes.utcMs
  ) {
    ok = false;
    errorCollector.push(
      createImportError(
        'LOOK_AHEAD_INFORMATION_CUTOFF',
        'forecast',
        forecastId,
        rowOrPath,
        'informationCutoffUtc',
        `Look-ahead violation: informationCutoffUtc (${cutoffRes.utcMs}) exceeds submittedAtUtc (${submitRes.utcMs}).`,
      ),
    );
  }

  const valRes = parseStrictNullableNumber(raw.forecastValue);
  const lowRes = parseStrictNullableNumber(raw.forecastRangeLow);
  const highRes = parseStrictNullableNumber(raw.forecastRangeHigh);

  if (!valRes.ok) {
    ok = false;
    errorCollector.push(
      createImportError(
        valRes.code,
        'forecast',
        forecastId,
        rowOrPath,
        'forecastValue',
        valRes.message,
      ),
    );
  }
  if (!lowRes.ok) {
    ok = false;
    errorCollector.push(
      createImportError(
        lowRes.code,
        'forecast',
        forecastId,
        rowOrPath,
        'forecastRangeLow',
        lowRes.message,
      ),
    );
  }
  if (!highRes.ok) {
    ok = false;
    errorCollector.push(
      createImportError(
        highRes.code,
        'forecast',
        forecastId,
        rowOrPath,
        'forecastRangeHigh',
        highRes.message,
      ),
    );
  }

  if (
    lowRes.ok &&
    highRes.ok &&
    lowRes.value !== null &&
    highRes.value !== null &&
    lowRes.value > highRes.value
  ) {
    ok = false;
    errorCollector.push(
      createImportError(
        'INVALID_RANGE',
        'forecast',
        forecastId,
        rowOrPath,
        'forecastRangeLow',
        `Invalid forecast range: forecastRangeLow (${lowRes.value}) exceeds forecastRangeHigh (${highRes.value}).`,
      ),
    );
  }

  const noteRes = readOptionalTrimmedText(raw.sourceNote);
  if (!noteRes.ok) {
    ok = false;
    errorCollector.push(
      createImportError(
        'INVALID_RECORD_SHAPE',
        'forecast',
        forecastId,
        rowOrPath,
        'sourceNote',
        noteRes.message,
      ),
    );
  }

  if (
    !ok ||
    forecastId === null ||
    ownerId === null ||
    releaseId === null ||
    !indRes.indicator ||
    indRes.referencePeriod === null ||
    !instRes.ok ||
    direction === null ||
    !submitRes.ok ||
    submitRes.utcMs === null ||
    !cutoffRes.ok ||
    cutoffRes.utcMs === null ||
    !valRes.ok ||
    !lowRes.ok ||
    !highRes.ok ||
    !noteRes.ok
  ) {
    return { record: null, instrument: null };
  }

  return {
    record: {
      forecastId,
      ownerId,
      indicatorId: indRes.indicator.id,
      releaseId,
      referencePeriod: indRes.referencePeriod,
      submittedAtUtcMs: submitRes.utcMs,
      informationCutoffUtcMs: cutoffRes.utcMs,
      forecastValue: valRes.value,
      forecastRangeLow: lowRes.value,
      forecastRangeHigh: highRes.value,
      usdDirectionPrediction: direction,
      usdPairScope: instRes.instrument.symbol,
      sourceNote: noteRes.value,
    },
    instrument: instRes.instrument,
  };
}

// ============================================================================
// 10. Deterministic Duplicate/Conflict Resolution & Dataset Assembly (Step 3)
// ============================================================================

/**
 * Resolves exact and conflicting duplicates across one or more uniqueness keys
 * deterministically regardless of input order.
 *
 * - Exact duplicates: keep one canonical entry, count as `exactDuplicates`.
 * - Conflicting duplicates: exclude EVERY colliding member so input order can
 *   never silently select a winner.
 */
function deduplicateCandidates<T extends object>(params: {
  entityType: 'release' | 'forecast' | 'market_snapshot';
  candidates: readonly CandidateRecord<T>[];
  keyExtractors: readonly ((record: T) => string)[];
  duplicateCollector: BoundedDiagnosticCollector<BacktestDuplicateRecordEntry>;
  errorCollector: BoundedDiagnosticCollector<BacktestImportError>;
  warningCollector: BoundedDiagnosticCollector<BacktestImportWarning>;
}): {
  accepted: CandidateRecord<T>[];
  exactDuplicates: number;
  conflictingDuplicates: number;
  rejectedCount: number;
} {
  const {
    entityType,
    candidates,
    keyExtractors,
    duplicateCollector,
    errorCollector,
    warningCollector,
  } = params;

  const ordered = [...candidates].sort((a, b) => {
    const byId = compareCodeUnits(a.entityId, b.entityId);
    if (byId !== 0) return byId;
    const bySer = compareCodeUnits(a.serialized, b.serialized);
    if (bySer !== 0) return bySer;
    return compareCodeUnits(a.rowOrPath, b.rowOrPath);
  });

  const excludedIndices = new Set<number>();
  const exactDuplicateIndices = new Set<number>();
  let exactDuplicates = 0;
  let conflictingDuplicates = 0;

  const keyGroupsList: { dedupKey: string; indices: number[] }[][] = [];
  for (const extractKey of keyExtractors) {
    const groups = new Map<string, number[]>();
    for (let i = 0; i < ordered.length; i += 1) {
      const key = extractKey(ordered[i].record);
      const list = groups.get(key);
      if (list) {
        list.push(i);
      } else {
        groups.set(key, [i]);
      }
    }

    const sortedKeys = Array.from(groups.keys()).sort(compareCodeUnits);
    const keyEntries: { dedupKey: string; indices: number[] }[] = [];
    for (const dedupKey of sortedKeys) {
      const indices = groups.get(dedupKey)!;
      if (indices.length > 1) {
        keyEntries.push({ dedupKey, indices });
      }
    }
    keyGroupsList.push(keyEntries);
  }

  // Pass 1: detect ALL conflicting groups across ALL uniqueness keys first so
  // no record is ever counted as both an accepted exact duplicate and a rejected conflict.
  for (const keyEntries of keyGroupsList) {
    for (const { dedupKey, indices } of keyEntries) {
      const uniqueSerializations = new Set(
        indices.map((idx) => ordered[idx].serialized),
      );
      if (uniqueSerializations.size <= 1) {
        continue;
      }

      const primary = ordered[indices[0]];
      for (let k = 1; k < indices.length; k += 1) {
        const dup = ordered[indices[k]];
        const diffs = computeRecordFieldDiffs(
          primary.record as Record<string, unknown>,
          dup.record as Record<string, unknown>,
        );
        if (diffs.length === 0 && primary.serialized === dup.serialized) {
          continue;
        }
        conflictingDuplicates += 1;
        duplicateCollector.push({
          kind: 'conflicting',
          entityType,
          dedupKey,
          primaryRowOrPath: primary.rowOrPath,
          duplicateRowOrPath: dup.rowOrPath,
          fieldDiffs: diffs,
          bothRecordsExcluded: true,
        });
      }
      for (const idx of indices) {
        if (!excludedIndices.has(idx)) {
          excludedIndices.add(idx);
          const member = ordered[idx];
          errorCollector.push(
            createImportError(
              'DUPLICATE_CONFLICT',
              entityType,
              member.entityId,
              member.rowOrPath,
              null,
              `Conflicting duplicate ${entityType} for key "${dedupKey}". All colliding records are excluded deterministically.`,
            ),
          );
        }
      }
    }
  }

  // Pass 2: record exact duplicates only among non-conflicting surviving records.
  for (const keyEntries of keyGroupsList) {
    for (const { dedupKey, indices } of keyEntries) {
      const activeIndices = indices.filter((idx) => !excludedIndices.has(idx));
      if (activeIndices.length <= 1) {
        continue;
      }
      const uniqueSerializations = new Set(
        activeIndices.map((idx) => ordered[idx].serialized),
      );
      if (uniqueSerializations.size !== 1) {
        continue;
      }

      const primary = ordered[activeIndices[0]];
      for (let k = 1; k < activeIndices.length; k += 1) {
        const dupIdx = activeIndices[k];
        if (exactDuplicateIndices.has(dupIdx)) {
          continue;
        }
        const dup = ordered[dupIdx];
        exactDuplicateIndices.add(dupIdx);
        exactDuplicates += 1;
        duplicateCollector.push({
          kind: 'exact',
          entityType,
          dedupKey,
          primaryRowOrPath: primary.rowOrPath,
          duplicateRowOrPath: dup.rowOrPath,
          fieldDiffs: [],
          bothRecordsExcluded: false,
        });
        warningCollector.push(
          createImportWarning(
            'EXACT_DUPLICATE_SKIPPED',
            entityType,
            dup.entityId,
            dup.rowOrPath,
            null,
            `Exact duplicate ${entityType} skipped for key "${dedupKey}" (matches ${primary.rowOrPath}).`,
          ),
        );
      }
    }
  }

  const accepted: CandidateRecord<T>[] = [];
  for (let i = 0; i < ordered.length; i += 1) {
    if (!excludedIndices.has(i) && !exactDuplicateIndices.has(i)) {
      accepted.push(ordered[i]);
    }
  }

  return {
    accepted,
    exactDuplicates,
    conflictingDuplicates,
    rejectedCount: excludedIndices.size,
  };
}

function resolveReleaseAnchorForCrossCheck(
  revisionsAscending: readonly HistoricalReleaseRecord[],
): number | null {
  const earliest = revisionsAscending[0];
  if (!earliest) return null;
  const pubMs =
    earliest.sourcePublishedUtcMs ?? earliest.revision.sourcePublishedUtcMs;
  if (pubMs !== null) return pubMs;
  return earliest.scheduledReleaseUtcMs;
}

interface RawBundleInput {
  format: BacktestImportFormat;
  schemaVersion: string;
  fallbackDatasetId: string | null;
  rawEnvelopeProvenance: unknown;
  contentFingerprint: string;
  inputByteLength: number;
  rawReleases: { raw: unknown; rowOrPath: string }[];
  rawForecasts: { raw: unknown; rowOrPath: string }[];
  rawSnapshots: { raw: unknown; rowOrPath: string }[];
}

function buildEmptyImportResult(params: {
  mode: BacktestImportMode;
  evaluationAsOfUtcMs: number;
  datasetId: string;
  format: BacktestImportFormat;
  schemaVersion: string;
  contentFingerprint: string;
  inputByteLength: number;
  limits: Readonly<BacktestImportLimits>;
  errorCollector: BoundedDiagnosticCollector<BacktestImportError>;
  warningCollector: BoundedDiagnosticCollector<BacktestImportWarning>;
  duplicateCollector: BoundedDiagnosticCollector<BacktestDuplicateRecordEntry>;
  requestedOwners?: readonly string[];
  ownerFilterApplied?: boolean;
}): BacktestImportResult {
  const errors = params.errorCollector.finalize(compareImportDiagnostics);
  const duplicates = params.duplicateCollector.finalize(compareDuplicateEntries);
  if (
    errors.truncated ||
    duplicates.truncated ||
    params.warningCollector.isTruncated()
  ) {
    params.warningCollector.push(
      createImportWarning(
        'DIAGNOSTICS_TRUNCATED',
        'dataset',
        params.datasetId || null,
        'report',
        null,
        `One or more diagnostic collections exceeded retention caps (errors=${errors.totalCount}/${errors.maxRetained}, warnings=${params.warningCollector.getTotalCount()}/${params.limits.maxWarnings}, duplicates=${duplicates.totalCount}/${duplicates.maxRetained}). Exact totalCount values are preserved.`,
      ),
    );
  }
  const warnings = params.warningCollector.finalize(compareImportDiagnostics);
  const releaseCounts = createEmptyReleaseCounts();
  const forecastCounts = createEmptyForecastCounts();
  const snapshotCounts = createEmptySnapshotCounts();
  const report: BacktestImportReport = {
    runType: 'historical_backtest',
    verificationTag: 'unverified_historical_backtest',
    mode: params.mode,
    evaluationAsOfUtcMs: params.evaluationAsOfUtcMs,
    provenance: {
      datasetId: params.datasetId,
      format: params.format,
      schemaVersion: params.schemaVersion,
      datasetSourceName: null,
      datasetSourceUrl: null,
      datasetNotes: null,
      inheritanceMode: 'record_only',
      recordsUsingInheritedProvenance: 0,
      contentFingerprint: params.contentFingerprint,
      inputByteLength: params.inputByteLength,
    },
    counts: {
      releases: releaseCounts,
      forecasts: forecastCounts,
      marketSnapshots: snapshotCounts,
      totals: {
        totalInput: 0,
        accepted: 0,
        rejected: 0,
        exactDuplicates: 0,
        conflictingDuplicates: 0,
        incomplete: 0,
        filteredOutByOwner: 0,
      },
    },
    multiOwner: createEmptyMultiOwnerDiagnostics(
      params.requestedOwners ?? [],
      params.ownerFilterApplied ?? false,
    ),
    instruments: createEmptyInstrumentBreakdown(),
    appliedLimits: params.limits,
    duplicates,
    errors,
    warnings,
  };

  return {
    runType: 'historical_backtest',
    verificationTag: 'unverified_historical_backtest',
    mode: params.mode,
    ok: errors.totalCount === 0,
    dataset: null,
    report,
  };
}

function finalizeImportPipeline(
  bundle: RawBundleInput,
  config: ResolvedImportConfig,
  errorCollector: BoundedDiagnosticCollector<BacktestImportError>,
  warningCollector: BoundedDiagnosticCollector<BacktestImportWarning>,
  duplicateCollector: BoundedDiagnosticCollector<BacktestDuplicateRecordEntry>,
): BacktestImportResult {
  const releaseCounts = createEmptyReleaseCounts();
  const forecastCounts = createEmptyForecastCounts();
  const snapshotCounts = createEmptySnapshotCounts();

  releaseCounts.totalInput = bundle.rawReleases.length;
  forecastCounts.totalInput = bundle.rawForecasts.length;
  snapshotCounts.totalInput = bundle.rawSnapshots.length;

  const totalInputRows =
    releaseCounts.totalInput +
    forecastCounts.totalInput +
    snapshotCounts.totalInput;

  const relLimitErr = checkRowCountLimit(
    releaseCounts.totalInput,
    config.limits.maxRowsPerTable,
    'releases',
    'Release row',
  );
  const fcLimitErr = checkRowCountLimit(
    forecastCounts.totalInput,
    config.limits.maxRowsPerTable,
    'forecasts',
    'Forecast row',
  );
  const snapLimitErr = checkRowCountLimit(
    snapshotCounts.totalInput,
    config.limits.maxRowsPerTable,
    'marketSnapshots',
    'Market snapshot row',
  );
  const totalLimitErr = checkRowCountLimit(
    totalInputRows,
    config.limits.maxTotalRows,
    'dataset',
    'Total imported row',
  );
  if (relLimitErr) errorCollector.push(relLimitErr);
  if (fcLimitErr) errorCollector.push(fcLimitErr);
  if (snapLimitErr) errorCollector.push(snapLimitErr);
  if (totalLimitErr) errorCollector.push(totalLimitErr);

  if (relLimitErr || fcLimitErr || snapLimitErr || totalLimitErr) {
    return buildEmptyImportResult({
      mode: config.mode,
      evaluationAsOfUtcMs: config.evaluationAsOfUtcMs,
      datasetId: config.datasetId,
      format: bundle.format,
      schemaVersion: bundle.schemaVersion,
      contentFingerprint: bundle.contentFingerprint,
      inputByteLength: bundle.inputByteLength,
      limits: config.limits,
      errorCollector,
      warningCollector,
      duplicateCollector,
      requestedOwners: config.requestedOwners,
      ownerFilterApplied: config.ownerFilterApplied,
    });
  }

  let recordsUsingInheritedProvenance = 0;

  // 1. Validate & normalize releases
  const releaseCandidates: CandidateRecord<HistoricalReleaseRecord>[] = [];
  for (const item of bundle.rawReleases) {
    const res = normalizeReleaseRecord(
      item.raw,
      bundle.format,
      item.rowOrPath,
      config,
      errorCollector,
      warningCollector,
    );
    if (!res.record) {
      releaseCounts.rejected += 1;
      continue;
    }
    if (res.usedInheritedProvenance) {
      recordsUsingInheritedProvenance += 1;
    }
    releaseCandidates.push({
      record: res.record,
      rowOrPath: item.rowOrPath,
      entityId: `${res.record.releaseId}__rev${res.record.revision.revisionNumber}`,
      serialized: canonicalFieldValueString(res.record),
    });
  }

  const dedupedReleases = deduplicateCandidates({
    entityType: 'release',
    candidates: releaseCandidates,
    keyExtractors: [
      (r) => `${r.releaseId}__rev${r.revision.revisionNumber}`,
    ],
    duplicateCollector,
    errorCollector,
    warningCollector,
  });
  releaseCounts.exactDuplicates = dedupedReleases.exactDuplicates;
  releaseCounts.conflictingDuplicates = dedupedReleases.conflictingDuplicates;
  releaseCounts.rejected += dedupedReleases.rejectedCount;

  // Enforce cross-revision indicatorId & referencePeriod consistency
  const canonicalReleaseMeta = new Map<
    string,
    { indicatorId: string; referencePeriod: string }
  >();
  const validReleasesById = new Map<string, HistoricalReleaseRecord[]>();
  const acceptedReleasesPreFilter: CandidateRecord<HistoricalReleaseRecord>[] = [];

  const sortedReleaseCandidates = [...dedupedReleases.accepted].sort((a, b) => {
    const byId = compareCodeUnits(a.record.releaseId, b.record.releaseId);
    if (byId !== 0) return byId;
    return a.record.revision.revisionNumber - b.record.revision.revisionNumber;
  });

  for (const cand of sortedReleaseCandidates) {
    const rel = cand.record;
    const base = canonicalReleaseMeta.get(rel.releaseId);
    if (!base) {
      canonicalReleaseMeta.set(rel.releaseId, {
        indicatorId: rel.indicatorId,
        referencePeriod: rel.referencePeriod,
      });
    } else if (rel.indicatorId !== base.indicatorId) {
      releaseCounts.rejected += 1;
      errorCollector.push(
        createImportError(
          'INDICATOR_MISMATCH',
          'release',
          cand.entityId,
          cand.rowOrPath,
          'indicatorId',
          `Cross-revision indicatorId mismatch on "${cand.entityId}": got "${rel.indicatorId}", expected "${base.indicatorId}".`,
        ),
      );
      continue;
    } else if (rel.referencePeriod !== base.referencePeriod) {
      releaseCounts.rejected += 1;
      errorCollector.push(
        createImportError(
          'REFERENCE_PERIOD_MISMATCH',
          'release',
          cand.entityId,
          cand.rowOrPath,
          'referencePeriod',
          `Cross-revision referencePeriod mismatch on "${cand.entityId}": got "${rel.referencePeriod}", expected "${base.referencePeriod}".`,
        ),
      );
      continue;
    }

    acceptedReleasesPreFilter.push(cand);
    const revList = validReleasesById.get(rel.releaseId);
    if (revList) {
      revList.push(rel);
    } else {
      validReleasesById.set(rel.releaseId, [rel]);
    }
  }

  for (const revs of validReleasesById.values()) {
    revs.sort((a, b) => a.revision.revisionNumber - b.revision.revisionNumber);
  }

  // 2. Validate & normalize market snapshots
  const snapshotCandidates: CandidateRecord<HistoricalMarketReactionPrices>[] = [];
  for (const item of bundle.rawSnapshots) {
    const res = normalizeMarketSnapshotRecord(
      item.raw,
      bundle.format,
      item.rowOrPath,
      config,
      errorCollector,
      warningCollector,
    );
    if (!res.record) {
      snapshotCounts.rejected += 1;
      continue;
    }
    if (res.usedInheritedProvenance) {
      recordsUsingInheritedProvenance += 1;
    }
    snapshotCandidates.push({
      record: res.record,
      rowOrPath: item.rowOrPath,
      entityId: res.record.snapshotId,
      serialized: canonicalFieldValueString(res.record),
    });
  }

  const dedupedSnapshots = deduplicateCandidates({
    entityType: 'market_snapshot',
    candidates: snapshotCandidates,
    keyExtractors: [
      (s) => s.snapshotId,
      (s) => `${s.releaseId}__${s.pairSymbol}`,
    ],
    duplicateCollector,
    errorCollector,
    warningCollector,
  });
  snapshotCounts.exactDuplicates = dedupedSnapshots.exactDuplicates;
  snapshotCounts.conflictingDuplicates = dedupedSnapshots.conflictingDuplicates;
  snapshotCounts.rejected += dedupedSnapshots.rejectedCount;

  // Cross-check snapshots against matched release revisions; reject orphans
  const acceptedSnapshotsPreFilter: CandidateRecord<HistoricalMarketReactionPrices>[] =
    [];
  for (const cand of dedupedSnapshots.accepted) {
    const snap = cand.record;
    const matchedRevs = validReleasesById.get(snap.releaseId);
    if (!matchedRevs || matchedRevs.length === 0) {
      snapshotCounts.rejected += 1;
      errorCollector.push(
        createImportError(
          'MISSING_RELEASE_REFERENCE',
          'market_snapshot',
          snap.snapshotId,
          cand.rowOrPath,
          'releaseId',
          `Market snapshot "${snap.snapshotId}" references missing or rejected release "${snap.releaseId}".`,
        ),
      );
      continue;
    }

    const earliest = matchedRevs[0];
    if (snap.indicatorId !== earliest.indicatorId) {
      snapshotCounts.rejected += 1;
      errorCollector.push(
        createImportError(
          'INDICATOR_MISMATCH',
          'market_snapshot',
          snap.snapshotId,
          cand.rowOrPath,
          'indicatorId',
          `Snapshot "${snap.snapshotId}" indicatorId "${snap.indicatorId}" does not match release "${earliest.releaseId}" indicatorId "${earliest.indicatorId}".`,
        ),
      );
      continue;
    }

    if (earliest.revision.revisionNumber === 0) {
      const expectedAnchor = resolveReleaseAnchorForCrossCheck(matchedRevs);
      if (
        expectedAnchor !== null &&
        snap.releaseTimestampUtcMs !== expectedAnchor
      ) {
        snapshotCounts.rejected += 1;
        errorCollector.push(
          createImportError(
            'SNAPSHOT_TIMESTAMP_MISMATCH',
            'market_snapshot',
            snap.snapshotId,
            cand.rowOrPath,
            'releaseTimestampUtc',
            `Snapshot "${snap.snapshotId}" releaseTimestampUtc (${snap.releaseTimestampUtcMs}) does not match release "${earliest.releaseId}" rev0 anchor (${expectedAnchor}).`,
          ),
        );
        continue;
      }
    } else {
      const pubMs =
        earliest.sourcePublishedUtcMs ?? earliest.revision.sourcePublishedUtcMs;
      const matchesScheduled =
        snap.releaseTimestampUtcMs === earliest.scheduledReleaseUtcMs;
      const matchesPublished =
        pubMs !== null && snap.releaseTimestampUtcMs === pubMs;
      if (!matchesScheduled && !matchesPublished) {
        snapshotCounts.rejected += 1;
        errorCollector.push(
          createImportError(
            'SNAPSHOT_TIMESTAMP_MISMATCH',
            'market_snapshot',
            snap.snapshotId,
            cand.rowOrPath,
            'releaseTimestampUtc',
            `Snapshot "${snap.snapshotId}" releaseTimestampUtc (${snap.releaseTimestampUtcMs}) matches neither scheduledReleaseUtc (${earliest.scheduledReleaseUtcMs}) nor publication timestamp (${String(pubMs)}) on release "${earliest.releaseId}".`,
          ),
        );
        continue;
      }
    }
    acceptedSnapshotsPreFilter.push(cand);
  }

  // 3. Validate & normalize forecasts (collect original validly identified owners)
  const inputOwnerIds = new Set<string>();
  const forecastCandidates: CandidateRecord<HistoricalForecastInput>[] = [];
  for (const item of bundle.rawForecasts) {
    if (isPlainRecord(item.raw)) {
      const rawOwnerCheck = readOptionalTrimmedText(item.raw.ownerId);
      if (
        rawOwnerCheck.ok &&
        rawOwnerCheck.value !== null &&
        VALID_DOC_ID_PATTERN.test(rawOwnerCheck.value)
      ) {
        inputOwnerIds.add(rawOwnerCheck.value);
      }
    }
    const res = normalizeForecastRecord(
      item.raw,
      bundle.format,
      item.rowOrPath,
      config,
      errorCollector,
      warningCollector,
    );
    if (!res.record) {
      forecastCounts.rejected += 1;
      continue;
    }
    forecastCandidates.push({
      record: res.record,
      rowOrPath: item.rowOrPath,
      entityId: res.record.forecastId,
      serialized: canonicalFieldValueString(res.record),
    });
  }

  const dedupedForecasts = deduplicateCandidates({
    entityType: 'forecast',
    candidates: forecastCandidates,
    keyExtractors: [
      (f) => f.forecastId,
      (f) => `${f.ownerId}::${f.releaseId}::${f.usdPairScope}`,
    ],
    duplicateCollector,
    errorCollector,
    warningCollector,
  });
  forecastCounts.exactDuplicates = dedupedForecasts.exactDuplicates;
  forecastCounts.conflictingDuplicates = dedupedForecasts.conflictingDuplicates;
  forecastCounts.rejected += dedupedForecasts.rejectedCount;

  // Cross-check forecasts against matched releases + anti-lookahead checks
  const acceptedForecastsPreFilter: CandidateRecord<HistoricalForecastInput>[] = [];
  for (const cand of dedupedForecasts.accepted) {
    const fc = cand.record;
    const matchedRevs = validReleasesById.get(fc.releaseId);
    if (!matchedRevs || matchedRevs.length === 0) {
      forecastCounts.rejected += 1;
      errorCollector.push(
        createImportError(
          'MISSING_RELEASE_REFERENCE',
          'forecast',
          fc.forecastId,
          cand.rowOrPath,
          'releaseId',
          `Forecast "${fc.forecastId}" references missing or rejected release "${fc.releaseId}".`,
        ),
      );
      continue;
    }

    const refRelease = matchedRevs[0];
    if (refRelease.indicatorId !== fc.indicatorId) {
      forecastCounts.rejected += 1;
      errorCollector.push(
        createImportError(
          'INDICATOR_MISMATCH',
          'forecast',
          fc.forecastId,
          cand.rowOrPath,
          'indicatorId',
          `Forecast "${fc.forecastId}" indicatorId "${fc.indicatorId}" does not match release "${refRelease.releaseId}" indicatorId "${refRelease.indicatorId}".`,
        ),
      );
      continue;
    }

    if (refRelease.referencePeriod !== fc.referencePeriod) {
      forecastCounts.rejected += 1;
      errorCollector.push(
        createImportError(
          'REFERENCE_PERIOD_MISMATCH',
          'forecast',
          fc.forecastId,
          cand.rowOrPath,
          'referencePeriod',
          `Forecast "${fc.forecastId}" referencePeriod "${fc.referencePeriod}" does not match release "${refRelease.releaseId}" referencePeriod "${refRelease.referencePeriod}".`,
        ),
      );
      continue;
    }

    let lookAheadError: BacktestImportError | null = null;
    for (const rev of matchedRevs) {
      if (fc.submittedAtUtcMs >= rev.scheduledReleaseUtcMs) {
        lookAheadError = createImportError(
          'LOOK_AHEAD_FORECAST_AFTER_RELEASE',
          'forecast',
          fc.forecastId,
          cand.rowOrPath,
          'submittedAtUtc',
          `Look-ahead violation: submittedAtUtc (${fc.submittedAtUtcMs}) >= scheduledReleaseUtc (${rev.scheduledReleaseUtcMs}) on release "${rev.releaseId}".`,
        );
        break;
      }
      if (fc.informationCutoffUtcMs >= rev.scheduledReleaseUtcMs) {
        lookAheadError = createImportError(
          'LOOK_AHEAD_INFORMATION_CUTOFF',
          'forecast',
          fc.forecastId,
          cand.rowOrPath,
          'informationCutoffUtc',
          `Look-ahead violation: informationCutoffUtc (${fc.informationCutoffUtcMs}) >= scheduledReleaseUtc (${rev.scheduledReleaseUtcMs}) on release "${rev.releaseId}".`,
        );
        break;
      }
      for (const pubMs of [
        rev.sourcePublishedUtcMs,
        rev.revision.sourcePublishedUtcMs,
      ]) {
        if (pubMs !== null && fc.submittedAtUtcMs >= pubMs) {
          lookAheadError = createImportError(
            'LOOK_AHEAD_FORECAST_AFTER_ACTUAL_PUBLICATION',
            'forecast',
            fc.forecastId,
            cand.rowOrPath,
            'submittedAtUtc',
            `Look-ahead violation: submittedAtUtc (${fc.submittedAtUtcMs}) >= sourcePublishedUtc (${pubMs}) on release "${rev.releaseId}".`,
          );
          break;
        }
        if (pubMs !== null && fc.informationCutoffUtcMs >= pubMs) {
          lookAheadError = createImportError(
            'LOOK_AHEAD_INFORMATION_CUTOFF',
            'forecast',
            fc.forecastId,
            cand.rowOrPath,
            'informationCutoffUtc',
            `Look-ahead violation: informationCutoffUtc (${fc.informationCutoffUtcMs}) >= sourcePublishedUtc (${pubMs}) on release "${rev.releaseId}".`,
          );
          break;
        }
      }
      if (lookAheadError) break;
    }

    if (lookAheadError) {
      forecastCounts.rejected += 1;
      errorCollector.push(lookAheadError);
      continue;
    }

    acceptedForecastsPreFilter.push(cand);
  }

  // 4. Owner filtering & multi-owner diagnostics
  const distinctOwnersInInput = Array.from(inputOwnerIds).sort(compareCodeUnits);

  let finalForecasts: HistoricalForecastInput[];
  let finalReleases: HistoricalReleaseRecord[];
  let finalSnapshots: HistoricalMarketReactionPrices[];
  const matchedOwners: string[] = [];
  const excludedOwners: string[] = [];
  let filteredOutForecastCount = 0;
  let filteredOutUnreferencedReleaseCount = 0;
  let filteredOutUnreferencedSnapshotCount = 0;

  if (config.ownerFilterApplied) {
    const keptForecasts: HistoricalForecastInput[] = [];
    for (const cand of acceptedForecastsPreFilter) {
      if (config.requestedOwnerSet.has(cand.record.ownerId)) {
        keptForecasts.push(cand.record);
      } else {
        filteredOutForecastCount += 1;
      }
    }
    for (const owner of distinctOwnersInInput) {
      if (config.requestedOwnerSet.has(owner)) {
        matchedOwners.push(owner);
      } else {
        excludedOwners.push(owner);
      }
    }

    const keptReleaseIds = new Set(keptForecasts.map((f) => f.releaseId));
    const keptReleasePairs = new Set(
      keptForecasts.map((f) => `${f.releaseId}__${f.usdPairScope}`),
    );

    finalReleases = [];
    for (const cand of acceptedReleasesPreFilter) {
      if (keptReleaseIds.has(cand.record.releaseId)) {
        finalReleases.push(cand.record);
      } else {
        filteredOutUnreferencedReleaseCount += 1;
      }
    }

    finalSnapshots = [];
    for (const cand of acceptedSnapshotsPreFilter) {
      const key = `${cand.record.releaseId}__${cand.record.pairSymbol}`;
      if (keptReleasePairs.has(key)) {
        finalSnapshots.push(cand.record);
      } else {
        filteredOutUnreferencedSnapshotCount += 1;
      }
    }

    finalForecasts = keptForecasts;

    warningCollector.push(
      createImportWarning(
        'OWNER_FILTER_APPLIED',
        'config',
        null,
        'options.ownerFilter',
        'ownerFilter',
        `Owner filter applied for [${config.requestedOwners.join(', ')}]: kept ${finalForecasts.length} forecast(s), excluded ${filteredOutForecastCount} forecast(s).`,
      ),
    );
    if (finalForecasts.length === 0) {
      warningCollector.push(
        createImportWarning(
          'OWNER_FILTER_NO_MATCHES',
          'config',
          null,
          'options.ownerFilter',
          'ownerFilter',
          `Owner filter [${config.requestedOwners.join(', ')}] matched zero accepted forecasts.`,
        ),
      );
    }
    if (
      filteredOutUnreferencedReleaseCount > 0 ||
      filteredOutUnreferencedSnapshotCount > 0
    ) {
      warningCollector.push(
        createImportWarning(
          'UNUSED_RELEASE_OR_SNAPSHOT_EXCLUDED_BY_OWNER_FILTER',
          'dataset',
          null,
          'options.ownerFilter',
          null,
          `Excluded ${filteredOutUnreferencedReleaseCount} unreferenced release revision(s) and ${filteredOutUnreferencedSnapshotCount} unreferenced market snapshot(s) due to ownerFilter.`,
        ),
      );
    }
  } else {
    finalForecasts = acceptedForecastsPreFilter.map((c) => c.record);
    finalReleases = acceptedReleasesPreFilter.map((c) => c.record);
    finalSnapshots = acceptedSnapshotsPreFilter.map((c) => c.record);
    matchedOwners.push(...distinctOwnersInInput);
  }

  forecastCounts.filteredOutByOwner = filteredOutForecastCount;
  releaseCounts.filteredOutByOwner = filteredOutUnreferencedReleaseCount;
  snapshotCounts.filteredOutByOwner = filteredOutUnreferencedSnapshotCount;

  const distinctOwnersAccepted = Array.from(
    new Set(finalForecasts.map((f) => f.ownerId)),
  ).sort(compareCodeUnits);
  const isMultiOwnerInput = distinctOwnersInInput.length > 1;
  const isMultiOwnerAccepted = distinctOwnersAccepted.length > 1;

  if (isMultiOwnerAccepted) {
    warningCollector.push(
      createImportWarning(
        'MULTI_OWNER_DATASET',
        'dataset',
        config.datasetId,
        'forecasts',
        'ownerId',
        `Dataset contains ${distinctOwnersAccepted.length} owners (${distinctOwnersAccepted.join(', ')}). ${MULTI_OWNER_AGGREGATION_NOTE}`,
      ),
    );
  }

  // 5. Compute accepted entity stats, orphan revisions, incomplete flags & instrument breakdown
  const releaseHasRev0 = new Set<string>();
  for (const rel of finalReleases) {
    if (rel.revision.revisionNumber === 0) {
      releaseHasRev0.add(rel.releaseId);
    }
  }

  const orphanReleaseIds = new Set<string>();
  for (const rel of finalReleases) {
    releaseCounts.accepted += 1;
    if (rel.revision.vintageStatus === 'first_release') {
      releaseCounts.firstReleaseCount += 1;
    } else if (rel.revision.vintageStatus === 'revised') {
      releaseCounts.revisedCount += 1;
    } else {
      releaseCounts.unknownVintageCount += 1;
    }

    if (rel.releaseStatus === 'scheduled') {
      releaseCounts.scheduledCount += 1;
    }

    let isIncomplete = false;
    if (rel.actualValue === null && rel.releaseStatus !== 'scheduled') {
      releaseCounts.missingActualCount += 1;
      isIncomplete = true;
    }
    if (rel.previousPeriodValue === null) {
      releaseCounts.missingPreviousPeriodCount += 1;
      isIncomplete = true;
    }
    if (rel.consensusValue === null) {
      releaseCounts.missingConsensusCount += 1;
      isIncomplete = true;
    }
    const pubMs = rel.sourcePublishedUtcMs ?? rel.revision.sourcePublishedUtcMs;
    if (pubMs === null && rel.releaseStatus !== 'scheduled') {
      releaseCounts.missingSourcePublishedCount += 1;
      isIncomplete = true;
    }
    if (isIncomplete) {
      releaseCounts.incomplete += 1;
      warningCollector.push(
        createImportWarning(
          'INCOMPLETE_RECORD_ACCEPTED',
          'release',
          `${rel.releaseId}__rev${rel.revision.revisionNumber}`,
          'releases',
          null,
          `Accepted incomplete release "${rel.releaseId}__rev${rel.revision.revisionNumber}" without imputing missing fields.`,
        ),
      );
    }

    if (
      rel.revision.revisionNumber > 0 &&
      !releaseHasRev0.has(rel.releaseId)
    ) {
      releaseCounts.orphanRevisionCount += 1;
      if (!orphanReleaseIds.has(rel.releaseId)) {
        orphanReleaseIds.add(rel.releaseId);
        warningCollector.push(
          createImportWarning(
            'ORPHAN_REVISION_WITHOUT_REV0',
            'release',
            `${rel.releaseId}__rev${rel.revision.revisionNumber}`,
            'releases',
            'revision.revisionNumber',
            `Release "${rel.releaseId}" has revised record(s) without rev0. Revised records are never promoted to rev0 under initial_release_only.`,
          ),
        );
      }
    }
  }

  for (const fc of finalForecasts) {
    forecastCounts.accepted += 1;
    const hasPoint = fc.forecastValue !== null;
    const hasRange =
      fc.forecastRangeLow !== null || fc.forecastRangeHigh !== null;
    if (hasPoint) forecastCounts.pointForecastCount += 1;
    if (hasRange) forecastCounts.rangeForecastCount += 1;
    if (!hasPoint && !hasRange) {
      forecastCounts.missingPointAndRangeCount += 1;
      forecastCounts.incomplete += 1;
      warningCollector.push(
        createImportWarning(
          'INCOMPLETE_RECORD_ACCEPTED',
          'forecast',
          fc.forecastId,
          'forecasts',
          null,
          `Accepted forecast "${fc.forecastId}" with no point or range economic forecast values (USD direction only).`,
        ),
      );
    }
  }

  for (const snap of finalSnapshots) {
    snapshotCounts.accepted += 1;
    let isIncomplete = false;
    if (snap.priceAtRelease === null) {
      snapshotCounts.missingReleasePriceCount += 1;
      isIncomplete = true;
    }
    const missingHorizonCount = [
      snap.priceAt15m,
      snap.priceAt30m,
      snap.priceAt1h,
      snap.priceAt4h,
    ].filter((p) => p === null).length;
    if (missingHorizonCount > 0) {
      snapshotCounts.missingHorizonPriceCount += missingHorizonCount;
      isIncomplete = true;
    }
    if (snap.collectedAtUtcMs === null) {
      snapshotCounts.missingCollectedAtCount += 1;
      isIncomplete = true;
    }
    if (isIncomplete) {
      snapshotCounts.incomplete += 1;
      warningCollector.push(
        createImportWarning(
          'INCOMPLETE_RECORD_ACCEPTED',
          'market_snapshot',
          snap.snapshotId,
          'marketSnapshots',
          null,
          `Accepted incomplete market snapshot "${snap.snapshotId}" preserving missing prices/timestamps as null.`,
        ),
      );
    }
  }

  // Instrument breakdown across accepted forecasts and market snapshots
  const instrumentBySymbol = new Map<string, BacktestInstrumentDescriptor>();
  let usdIndexCount = 0;
  let fxDirectCount = 0;
  let fxInverseCount = 0;
  const trackInstrument = (symbol: string): void => {
    const res = classifyUsdMarketInstrument(symbol);
    if (!res.ok) return;
    instrumentBySymbol.set(res.instrument.symbol, res.instrument);
    if (res.instrument.instrumentKind === 'usd_index') {
      usdIndexCount += 1;
    } else if (res.instrument.instrumentKind === 'fx_pair_direct') {
      fxDirectCount += 1;
    } else {
      fxInverseCount += 1;
    }
  };
  for (const fc of finalForecasts) {
    trackInstrument(fc.usdPairScope);
  }
  for (const snap of finalSnapshots) {
    trackInstrument(snap.pairSymbol);
  }
  const bySymbol = Array.from(instrumentBySymbol.values()).sort(
    compareInstrumentDescriptors,
  );
  const instruments: BacktestInstrumentBreakdown = {
    usdIndexCount,
    fxDirectCount,
    fxInverseCount,
    distinctSymbols: bySymbol.map((d) => d.symbol),
    bySymbol,
  };

  // Canonical output ordering (plain acyclic objects ready for runHistoricalBacktest)
  finalReleases.sort((a, b) => {
    const byId = compareCodeUnits(a.releaseId, b.releaseId);
    if (byId !== 0) return byId;
    return a.revision.revisionNumber - b.revision.revisionNumber;
  });
  finalForecasts.sort((a, b) => {
    const byOwner = compareCodeUnits(a.ownerId, b.ownerId);
    if (byOwner !== 0) return byOwner;
    return compareCodeUnits(a.forecastId, b.forecastId);
  });
  finalSnapshots.sort((a, b) => {
    const byId = compareCodeUnits(a.snapshotId, b.snapshotId);
    if (byId !== 0) return byId;
    return compareCodeUnits(a.pairSymbol, b.pairSymbol);
  });

  // Finalize diagnostics and note truncation if any collector exceeded its cap
  const errors = errorCollector.finalize(compareImportDiagnostics);
  const duplicates = duplicateCollector.finalize(compareDuplicateEntries);
  if (
    errors.truncated ||
    duplicates.truncated ||
    warningCollector.isTruncated()
  ) {
    warningCollector.push(
      createImportWarning(
        'DIAGNOSTICS_TRUNCATED',
        'dataset',
        config.datasetId || null,
        'report',
        null,
        `One or more diagnostic collections exceeded retention caps (errors=${errors.totalCount}/${errors.maxRetained}, warnings=${warningCollector.getTotalCount()}/${config.limits.maxWarnings}, duplicates=${duplicates.totalCount}/${duplicates.maxRetained}). Exact totalCount values are preserved.`,
      ),
    );
  }
  const warnings = warningCollector.finalize(compareImportDiagnostics);

  const ok = errors.totalCount === 0;
  const dataset: BacktestDatasetInput | null =
    config.mode === 'strict' && !ok
      ? null
      : {
          datasetId: config.datasetId,
          releases: finalReleases,
          forecasts: finalForecasts,
          marketSnapshots: finalSnapshots,
        };

  const report: BacktestImportReport = {
    runType: 'historical_backtest',
    verificationTag: 'unverified_historical_backtest',
    mode: config.mode,
    evaluationAsOfUtcMs: config.evaluationAsOfUtcMs,
    provenance: {
      datasetId: config.datasetId,
      format: bundle.format,
      schemaVersion: bundle.schemaVersion,
      datasetSourceName: config.datasetSourceName,
      datasetSourceUrl: config.datasetSourceUrl,
      datasetNotes: config.datasetNotes,
      inheritanceMode: config.provenanceInheritance,
      recordsUsingInheritedProvenance,
      contentFingerprint: bundle.contentFingerprint,
      inputByteLength: bundle.inputByteLength,
    },
    counts: {
      releases: releaseCounts,
      forecasts: forecastCounts,
      marketSnapshots: snapshotCounts,
      totals: {
        totalInput: totalInputRows,
        accepted:
          releaseCounts.accepted +
          forecastCounts.accepted +
          snapshotCounts.accepted,
        rejected:
          releaseCounts.rejected +
          forecastCounts.rejected +
          snapshotCounts.rejected,
        exactDuplicates:
          releaseCounts.exactDuplicates +
          forecastCounts.exactDuplicates +
          snapshotCounts.exactDuplicates,
        conflictingDuplicates:
          releaseCounts.conflictingDuplicates +
          forecastCounts.conflictingDuplicates +
          snapshotCounts.conflictingDuplicates,
        incomplete:
          releaseCounts.incomplete +
          forecastCounts.incomplete +
          snapshotCounts.incomplete,
        filteredOutByOwner:
          releaseCounts.filteredOutByOwner +
          forecastCounts.filteredOutByOwner +
          snapshotCounts.filteredOutByOwner,
      },
    },
    multiOwner: {
      distinctOwnersInInput,
      distinctOwnersAccepted,
      isMultiOwnerInput,
      isMultiOwnerAccepted,
      aggregationNote:
        distinctOwnersAccepted.length === 0
          ? NO_OWNER_AGGREGATION_NOTE
          : isMultiOwnerAccepted
            ? MULTI_OWNER_AGGREGATION_NOTE
            : SINGLE_OWNER_AGGREGATION_NOTE,
      ownerFilter: {
        applied: config.ownerFilterApplied,
        requestedOwners: config.requestedOwners,
        matchedOwners,
        excludedOwners,
        filteredOutForecastCount,
        filteredOutUnreferencedReleaseCount,
        filteredOutUnreferencedSnapshotCount,
      },
    },
    instruments,
    appliedLimits: config.limits,
    duplicates,
    errors,
    warnings,
  };

  return {
    runType: 'historical_backtest',
    verificationTag: 'unverified_historical_backtest',
    mode: config.mode,
    ok,
    dataset,
    report,
  };
}

/**
 * Validates, normalizes, deduplicates, and assembles a local JSON backtest
 * dataset envelope into an isolated `BacktestDatasetInput` + `BacktestImportReport`.
 * Never writes to Firestore, never makes network requests, and never imputes data.
 */
export function importHistoricalBacktestJson(
  rawJson: string,
  options: BacktestImportOptions,
): BacktestImportResult {
  const limitsRes = resolveImportLimits(options?.limits);
  const limits = limitsRes.ok ? limitsRes.limits : DEFAULT_BACKTEST_IMPORT_LIMITS;
  const errorCollector = createBoundedDiagnosticCollector<BacktestImportError>(
    limits.maxErrors,
  );
  const warningCollector =
    createBoundedDiagnosticCollector<BacktestImportWarning>(limits.maxWarnings);
  const duplicateCollector =
    createBoundedDiagnosticCollector<BacktestDuplicateRecordEntry>(
      limits.maxDuplicates,
    );

  const fingerprint =
    typeof rawJson === 'string'
      ? computeContentFingerprint(rawJson)
      : 'fnv1a64:0000000000000000';
  const parsedRes = parseJsonSafely(rawJson, limits, 'json');
  for (const w of parsedRes.warnings) {
    warningCollector.push(w);
  }

  if (!parsedRes.ok) {
    for (const err of parsedRes.errors) {
      errorCollector.push(err);
    }
    const configCheck = resolveImportConfig(
      options,
      null,
      null,
      errorCollector,
      warningCollector,
    );
    return buildEmptyImportResult({
      mode: configCheck.config.mode,
      evaluationAsOfUtcMs: configCheck.config.evaluationAsOfUtcMs,
      datasetId: configCheck.config.datasetId,
      format: 'json',
      schemaVersion: BACKTEST_IMPORT_SCHEMA_VERSION,
      contentFingerprint: fingerprint,
      inputByteLength: parsedRes.byteLength,
      limits: configCheck.config.limits,
      errorCollector,
      warningCollector,
      duplicateCollector,
      requestedOwners: configCheck.config.requestedOwners,
      ownerFilterApplied: configCheck.config.ownerFilterApplied,
    });
  }

  if (!isPlainRecord(parsedRes.value)) {
    errorCollector.push(
      createImportError(
        'JSON_INVALID_ROOT',
        'dataset',
        null,
        'json',
        null,
        'JSON backtest dataset root must be a plain object.',
      ),
    );
    const configCheck = resolveImportConfig(
      options,
      null,
      null,
      errorCollector,
      warningCollector,
    );
    return buildEmptyImportResult({
      mode: configCheck.config.mode,
      evaluationAsOfUtcMs: configCheck.config.evaluationAsOfUtcMs,
      datasetId: configCheck.config.datasetId,
      format: 'json',
      schemaVersion: BACKTEST_IMPORT_SCHEMA_VERSION,
      contentFingerprint: fingerprint,
      inputByteLength: parsedRes.byteLength,
      limits: configCheck.config.limits,
      errorCollector,
      warningCollector,
      duplicateCollector,
      requestedOwners: configCheck.config.requestedOwners,
      ownerFilterApplied: configCheck.config.ownerFilterApplied,
    });
  }

  const root = parsedRes.value;
  const schemaVersionRaw = root.schemaVersion;
  const schemaVersion =
    typeof schemaVersionRaw === 'string'
      ? schemaVersionRaw.trim()
      : '';
  if (!SUPPORTED_BACKTEST_IMPORT_SCHEMA_VERSIONS.includes(schemaVersion)) {
    errorCollector.push(
      createImportError(
        'UNSUPPORTED_SCHEMA_VERSION',
        'dataset',
        null,
        'json.schemaVersion',
        'schemaVersion',
        `Unsupported schemaVersion ${describeDiagnosticValue(schemaVersionRaw)}. Supported versions: [${SUPPORTED_BACKTEST_IMPORT_SCHEMA_VERSIONS.join(', ')}].`,
      ),
    );
  }

  const fallbackDatasetId =
    typeof root.datasetId === 'string' ? root.datasetId : null;
  const configRes = resolveImportConfig(
    options,
    fallbackDatasetId,
    root.provenance,
    errorCollector,
    warningCollector,
  );

  let hasFatalCollectionError = false;
  const checkArrayField = (
    key: 'releases' | 'forecasts' | 'marketSnapshots',
  ): { raw: unknown; rowOrPath: string }[] => {
    const val = root[key];
    if (!Array.isArray(val)) {
      hasFatalCollectionError = true;
      errorCollector.push(
        createImportError(
          'JSON_INVALID_ROOT',
          'dataset',
          configRes.config.datasetId || null,
          `json.${key}`,
          key,
          `JSON field "${key}" must be an array.`,
        ),
      );
      return [];
    }
    return val.map((raw, idx) => ({ raw, rowOrPath: `json.${key}[${idx}]` }));
  };

  const rawReleases = checkArrayField('releases');
  const rawForecasts = checkArrayField('forecasts');
  const rawSnapshots = checkArrayField('marketSnapshots');

  if (
    !SUPPORTED_BACKTEST_IMPORT_SCHEMA_VERSIONS.includes(schemaVersion) ||
    !limitsRes.ok ||
    configRes.fatalConfigError ||
    hasFatalCollectionError
  ) {
    return buildEmptyImportResult({
      mode: configRes.config.mode,
      evaluationAsOfUtcMs: configRes.config.evaluationAsOfUtcMs,
      datasetId: configRes.config.datasetId,
      format: 'json',
      schemaVersion: schemaVersion || BACKTEST_IMPORT_SCHEMA_VERSION,
      contentFingerprint: fingerprint,
      inputByteLength: parsedRes.byteLength,
      limits: configRes.config.limits,
      errorCollector,
      warningCollector,
      duplicateCollector,
      requestedOwners: configRes.config.requestedOwners,
      ownerFilterApplied: configRes.config.ownerFilterApplied,
    });
  }

  return finalizeImportPipeline(
    {
      format: 'json',
      schemaVersion,
      fallbackDatasetId,
      rawEnvelopeProvenance: root.provenance,
      contentFingerprint: fingerprint,
      inputByteLength: parsedRes.byteLength,
      rawReleases,
      rawForecasts,
      rawSnapshots,
    },
    configRes.config,
    errorCollector,
    warningCollector,
    duplicateCollector,
  );
}

/**
 * Validates, normalizes, deduplicates, and assembles a local CSV bundle
 * (`releasesCsv`, `forecastsCsv`, `marketSnapshotsCsv`) into an isolated
 * `BacktestDatasetInput` + `BacktestImportReport`.
 * Never writes to Firestore, never makes network requests, and never imputes data.
 */
export function importHistoricalBacktestCsv(
  bundle: BacktestCsvBundleInput,
  options: BacktestImportOptions,
): BacktestImportResult {
  const limitsRes = resolveImportLimits(options?.limits);
  const limits = limitsRes.ok ? limitsRes.limits : DEFAULT_BACKTEST_IMPORT_LIMITS;
  const errorCollector = createBoundedDiagnosticCollector<BacktestImportError>(
    limits.maxErrors,
  );
  const warningCollector =
    createBoundedDiagnosticCollector<BacktestImportWarning>(limits.maxWarnings);
  const duplicateCollector =
    createBoundedDiagnosticCollector<BacktestDuplicateRecordEntry>(
      limits.maxDuplicates,
    );

  const combinedForFingerprint = [
    bundle?.releasesCsv ?? '',
    '\u0000',
    bundle?.forecastsCsv ?? '',
    '\u0000',
    bundle?.marketSnapshotsCsv ?? '',
  ].join('');
  const fingerprint = computeContentFingerprint(combinedForFingerprint);

  const configRes = resolveImportConfig(
    options,
    typeof bundle?.datasetId === 'string' ? bundle.datasetId : null,
    null,
    errorCollector,
    warningCollector,
  );

  let totalByteLength = 0;
  const collectTable = (
    csvText: string | null | undefined,
    tableKind: 'releases' | 'forecasts' | 'market_snapshots',
    sourceLabel: string,
  ): { raw: unknown; rowOrPath: string }[] => {
    if (csvText === null || csvText === undefined) {
      return [];
    }
    const parsed = parseCsvTable(csvText, configRes.config.limits, {
      sourceLabel,
      requiredColumns: BACKTEST_CSV_REQUIRED_COLUMNS[tableKind],
    });
    totalByteLength += parsed.byteLength;
    for (const err of parsed.errors.entries) {
      errorCollector.push(err);
    }
    if (parsed.errors.truncated) {
      const omittedErrors =
        parsed.errors.totalCount - parsed.errors.entries.length;
      errorCollector.addOmittedCount(omittedErrors);
    }
    for (const warn of parsed.warnings.entries) {
      warningCollector.push(warn);
    }
    if (parsed.warnings.truncated) {
      const omittedWarnings =
        parsed.warnings.totalCount - parsed.warnings.entries.length;
      warningCollector.addOmittedCount(omittedWarnings);
    }
    return parsed.rows.map((row) => ({
      raw: row.values,
      rowOrPath: `${sourceLabel}:line:${row.lineNumber}`,
    }));
  };

  const rawReleases = collectTable(
    bundle?.releasesCsv,
    'releases',
    'releases.csv',
  );
  const rawForecasts = collectTable(
    bundle?.forecastsCsv,
    'forecasts',
    'forecasts.csv',
  );
  const rawSnapshots = collectTable(
    bundle?.marketSnapshotsCsv,
    'market_snapshots',
    'market_snapshots.csv',
  );

  if (!limitsRes.ok || configRes.fatalConfigError) {
    return buildEmptyImportResult({
      mode: configRes.config.mode,
      evaluationAsOfUtcMs: configRes.config.evaluationAsOfUtcMs,
      datasetId: configRes.config.datasetId,
      format: 'csv',
      schemaVersion: BACKTEST_IMPORT_SCHEMA_VERSION,
      contentFingerprint: fingerprint,
      inputByteLength: totalByteLength,
      limits: configRes.config.limits,
      errorCollector,
      warningCollector,
      duplicateCollector,
      requestedOwners: configRes.config.requestedOwners,
      ownerFilterApplied: configRes.config.ownerFilterApplied,
    });
  }

  return finalizeImportPipeline(
    {
      format: 'csv',
      schemaVersion: BACKTEST_IMPORT_SCHEMA_VERSION,
      fallbackDatasetId: bundle?.datasetId ?? null,
      rawEnvelopeProvenance: null,
      contentFingerprint: fingerprint,
      inputByteLength: totalByteLength,
      rawReleases,
      rawForecasts,
      rawSnapshots,
    },
    configRes.config,
    errorCollector,
    warningCollector,
    duplicateCollector,
  );
}
