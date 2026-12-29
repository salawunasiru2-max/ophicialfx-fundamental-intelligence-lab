import type {
  BacktestDatasetInput,
  BacktestRunType,
  BacktestUsdQuoteConvention,
  BacktestVerificationTag,
} from './backtest';

/**
 * Isolated Historical Backtest Import Contracts (Phase 5 — Stage 2, Step 1).
 *
 * Pure schema constants and strict TypeScript types only.
 * Zero parsing logic, zero validation logic, zero Firestore imports,
 * zero network calls, and zero external dependencies.
 *
 * Strictly preserves isolation tags from `src/types/backtest.ts`:
 * - `runType: 'historical_backtest'`
 * - `verificationTag: 'unverified_historical_backtest'`
 */

export const BACKTEST_IMPORT_SCHEMA_VERSION = '1.0' as const;

export const SUPPORTED_BACKTEST_IMPORT_SCHEMA_VERSIONS: readonly string[] = [
  BACKTEST_IMPORT_SCHEMA_VERSION,
] as const;

export type BacktestImportSchemaVersion =
  typeof BACKTEST_IMPORT_SCHEMA_VERSION;

export type BacktestImportFormat = 'json' | 'csv';

export type BacktestImportMode = 'strict' | 'quarantine';

export type BacktestCsvTableKind =
  | 'releases'
  | 'forecasts'
  | 'market_snapshots';

export const BACKTEST_CSV_TABLE_KINDS: readonly BacktestCsvTableKind[] = [
  'releases',
  'forecasts',
  'market_snapshots',
] as const;

export const BACKTEST_CSV_REQUIRED_COLUMNS: Readonly<
  Record<BacktestCsvTableKind, readonly string[]>
> = {
  releases: [
    'releaseId',
    'indicatorId',
    'indicatorCode',
    'referencePeriod',
    'scheduledReleaseUtc',
    'sourcePublishedUtc',
    'actualValue',
    'previousPeriodValue',
    'consensusValue',
    'unitLabel',
    'releaseStatus',
    'revisionNumber',
    'vintageStatus',
    'revisedFromValue',
    'revisionSourcePublishedUtc',
    'sourceName',
    'sourceUrl',
  ],
  forecasts: [
    'forecastId',
    'ownerId',
    'indicatorId',
    'releaseId',
    'referencePeriod',
    'submittedAtUtc',
    'informationCutoffUtc',
    'forecastValue',
    'forecastRangeLow',
    'forecastRangeHigh',
    'usdDirectionPrediction',
    'usdPairScope',
    'sourceNote',
  ],
  market_snapshots: [
    'snapshotId',
    'releaseId',
    'indicatorId',
    'pairSymbol',
    'releaseTimestampUtc',
    'collectedAtUtc',
    'sourceName',
    'sourceUrl',
    'priceAtRelease',
    'priceAt15m',
    'priceAt30m',
    'priceAt1h',
    'priceAt4h',
  ],
} as const;

export type BacktestImportEntityType =
  | 'dataset'
  | 'config'
  | 'release'
  | 'forecast'
  | 'market_snapshot';

export type BacktestInstrumentKind =
  | 'usd_index'
  | 'fx_pair_direct'
  | 'fx_pair_inverse';

export interface BacktestInstrumentDescriptor {
  symbol: string;
  instrumentKind: BacktestInstrumentKind;
  quoteConvention: BacktestUsdQuoteConvention;
}

export interface BacktestInstrumentBreakdown {
  usdIndexCount: number;
  fxDirectCount: number;
  fxInverseCount: number;
  distinctSymbols: readonly string[];
  bySymbol: readonly BacktestInstrumentDescriptor[];
}

export type BacktestDuplicateKind = 'exact' | 'conflicting';

export interface BacktestDuplicateFieldDiff {
  field: string;
  firstValue: string;
  conflictingValue: string;
}

export interface BacktestDuplicateRecordEntry {
  kind: BacktestDuplicateKind;
  entityType: Exclude<BacktestImportEntityType, 'dataset' | 'config'>;
  dedupKey: string;
  primaryRowOrPath: string;
  duplicateRowOrPath: string;
  /** Empty array when `kind === 'exact'`. */
  fieldDiffs: readonly BacktestDuplicateFieldDiff[];
  /** True when both colliding records were excluded deterministically due to conflict. */
  bothRecordsExcluded: boolean;
}

export type BacktestImportErrorCode =
  | 'INPUT_SIZE_LIMIT_EXCEEDED'
  | 'ROW_LIMIT_EXCEEDED'
  | 'JSON_SYNTAX_ERROR'
  | 'JSON_NESTING_DEPTH_EXCEEDED'
  | 'JSON_INVALID_ROOT'
  | 'UNSUPPORTED_SCHEMA_VERSION'
  | 'FORBIDDEN_OBJECT_KEY'
  | 'FIELD_LENGTH_LIMIT_EXCEEDED'
  | 'CSV_MALFORMED_QUOTE'
  | 'CSV_MISSING_HEADER'
  | 'CSV_DUPLICATE_HEADER'
  | 'CSV_COLUMN_COUNT_MISMATCH'
  | 'INVALID_CONFIG'
  | 'INVALID_EVALUATION_TIMESTAMP'
  | 'INVALID_OWNER_FILTER'
  | 'INVALID_RECORD_SHAPE'
  | 'INVALID_ID'
  | 'INVALID_INDICATOR_ID'
  | 'INDICATOR_CODE_MISMATCH'
  | 'INVALID_REFERENCE_PERIOD'
  | 'INVALID_PAIR_SYMBOL'
  | 'INVALID_INSTRUMENT_DOMAIN'
  | 'INVALID_TIMESTAMP_FORMAT'
  | 'MISSING_TIMEZONE_SUFFIX'
  | 'INVALID_CALENDAR_DATE'
  | 'NON_EXISTENT_DST_TIME'
  | 'AMBIGUOUS_DST_TIME'
  | 'SUSPECTED_EPOCH_SECONDS'
  | 'CONFLICTING_RELEASE_TIMESTAMPS'
  | 'MISSING_SOURCE_PUBLISHED_TIMESTAMP'
  | 'INVALID_REVISION_NUMBER'
  | 'INVALID_VINTAGE_STATUS'
  | 'INVALID_VINTAGE_CONSISTENCY'
  | 'INVALID_RELEASE_STATUS'
  | 'RELEASE_STATUS_ACTUAL_MISMATCH'
  | 'INVALID_USD_DIRECTION_PREDICTION'
  | 'INVALID_NUMERIC_VALUE'
  | 'INVALID_PRICE'
  | 'INVALID_RANGE'
  | 'MISSING_PROVENANCE_SOURCE'
  | 'INVALID_PROVENANCE_URL'
  | 'PROVENANCE_URL_TOO_LONG'
  | 'DUPLICATE_CONFLICT'
  | 'MISSING_RELEASE_REFERENCE'
  | 'INDICATOR_MISMATCH'
  | 'REFERENCE_PERIOD_MISMATCH'
  | 'SNAPSHOT_TIMESTAMP_MISMATCH'
  | 'COLLECTED_BEFORE_RELEASE'
  | 'LOOK_AHEAD_FORECAST_AFTER_RELEASE'
  | 'LOOK_AHEAD_FORECAST_AFTER_ACTUAL_PUBLICATION'
  | 'LOOK_AHEAD_INFORMATION_CUTOFF'
  | 'FUTURE_RELEASE_AFTER_EVALUATION'
  | 'FUTURE_SNAPSHOT_AFTER_EVALUATION'
  | 'FUTURE_FORECAST_AFTER_EVALUATION';

export type BacktestImportWarningCode =
  | 'LARGE_INPUT_WARNING'
  | 'CSV_UNKNOWN_COLUMN'
  | 'DIAGNOSTICS_TRUNCATED'
  | 'HTTP_PROVENANCE_URL'
  | 'UNIT_LABEL_MISMATCH'
  | 'UNKNOWN_VINTAGE_DETECTED'
  | 'SCHEDULED_ANCHOR_FALLBACK_USED'
  | 'ET_AS_UTC_OFFSET_SUSPECTED'
  | 'PUBLICATION_BEFORE_SCHEDULED_RELEASE'
  | 'DELAYED_INITIAL_PUBLICATION'
  | 'EXACT_DUPLICATE_SKIPPED'
  | 'INCOMPLETE_RECORD_ACCEPTED'
  | 'MULTI_OWNER_DATASET'
  | 'OWNER_FILTER_APPLIED'
  | 'OWNER_FILTER_NO_MATCHES'
  | 'ORPHAN_REVISION_WITHOUT_REV0'
  | 'UNUSED_RELEASE_OR_SNAPSHOT_EXCLUDED_BY_OWNER_FILTER'
  | 'INHERITED_DATASET_PROVENANCE';

export interface BacktestImportDiagnosticEntry<TCode extends string> {
  code: TCode;
  entityType: BacktestImportEntityType;
  entityId: string | null;
  rowOrPath: string;
  field: string | null;
  message: string;
}

export type BacktestImportError =
  BacktestImportDiagnosticEntry<BacktestImportErrorCode>;

export type BacktestImportWarning =
  BacktestImportDiagnosticEntry<BacktestImportWarningCode>;

export interface BacktestDiagnosticCollection<TEntry> {
  /** Exact total number of emitted diagnostics before truncation. */
  totalCount: number;
  /** True when `entries.length < totalCount` due to `maxDiagnostics`. */
  truncated: boolean;
  /** Configured maximum retained entries. */
  maxRetained: number;
  entries: readonly TEntry[];
}

export interface BacktestImportLimits {
  /** Maximum raw byte size accepted per input file/text payload. Default: 10 MiB. */
  maxFileBytes: number;
  /** Non-fatal warning threshold for mobile memory awareness. Default: 2 MiB. */
  warnFileBytes: number;
  /** Maximum parsed data rows per CSV table or JSON entity array. Default: 25,000. */
  maxRowsPerTable: number;
  /** Maximum combined data rows across releases, forecasts, and snapshots. Default: 50,000. */
  maxTotalRows: number;
  /** Maximum JSON nesting depth. Default: 12. */
  maxJsonDepth: number;
  /** Maximum raw character length allowed for any single CSV cell or JSON string value. Default: 2,048. */
  maxFieldLength: number;
  /** Maximum detailed error entries retained (exact totalCount always preserved). Default: 500. */
  maxErrors: number;
  /** Maximum detailed warning entries retained (exact totalCount always preserved). Default: 500. */
  maxWarnings: number;
  /** Maximum detailed duplicate entries retained (exact totalCount always preserved). Default: 500. */
  maxDuplicates: number;
}

export const DEFAULT_BACKTEST_IMPORT_LIMITS: Readonly<BacktestImportLimits> = {
  maxFileBytes: 10 * 1024 * 1024,
  warnFileBytes: 2 * 1024 * 1024,
  maxRowsPerTable: 25_000,
  maxTotalRows: 50_000,
  maxJsonDepth: 12,
  maxFieldLength: 2_048,
  maxErrors: 500,
  maxWarnings: 500,
  maxDuplicates: 500,
} as const;

export type BacktestProvenanceInheritanceMode =
  | 'record_only'
  | 'allow_dataset_fallback';

export interface BacktestDatasetProvenanceInput {
  sourceName: string;
  sourceUrl: string;
  notes?: string | null;
}

export interface BacktestImportProvenanceEnvelope {
  datasetId: string;
  format: BacktestImportFormat;
  schemaVersion: string;
  datasetSourceName: string | null;
  datasetSourceUrl: string | null;
  datasetNotes: string | null;
  inheritanceMode: BacktestProvenanceInheritanceMode;
  recordsUsingInheritedProvenance: number;
  /** Deterministic local content fingerprint (no async crypto or network required). */
  contentFingerprint: string;
  inputByteLength: number;
}

export type BacktestEasternDstPolicy = 'reject' | 'prefer_edt' | 'prefer_est';

export interface BacktestImportOptions {
  /** Mandatory explicit UTC millisecond evaluation clock; Date.now() is never used. */
  evaluationAsOfUtcMs: number;
  /** Optional explicit dataset identifier override for CSV bundles. */
  datasetId?: string;
  /** `'strict'` aborts output dataset on any error; `'quarantine'` isolates invalid rows. */
  mode?: BacktestImportMode;
  /** Require non-empty source provenance on releases and market snapshots. Defaults to true. */
  requireProvenance?: boolean;
  /** Require explicit `sourcePublishedUtc` on released/revised records (no scheduled fallback). Defaults to false. */
  requireSourcePublishedUtc?: boolean;
  /** Allow explicit dataset-level provenance fallback when a row omits provenance. Defaults to 'record_only'. */
  provenanceInheritance?: BacktestProvenanceInheritanceMode;
  /** Optional dataset-level provenance attribution header. */
  datasetProvenance?: BacktestDatasetProvenanceInput | null;
  /** Reject unitLabel values differing from `USD_INDICATOR_REGISTRY` when true; otherwise warn. Defaults to false. */
  strictUnitLabelCheck?: boolean;
  /** Reject numeric epoch timestamps below 2000-01-01T00:00:00Z as probable epoch-seconds. Defaults to true. */
  rejectProbableEpochSeconds?: boolean;
  /** DST policy when explicit Eastern wall-clock parsing mode is selected. Defaults to 'reject'. */
  easternDstPolicy?: BacktestEasternDstPolicy;
  /** Optional owner slice applied after validation; never modifies underlying engine behavior. */
  ownerFilter?: string | readonly string[] | null;
  /** Optional overrides for default mobile-safe import limits. */
  limits?: Partial<BacktestImportLimits>;
}

export interface BacktestCsvBundleInput {
  datasetId: string;
  releasesCsv?: string | null;
  forecastsCsv?: string | null;
  marketSnapshotsCsv?: string | null;
}

export interface BacktestJsonDatasetEnvelope {
  schemaVersion: BacktestImportSchemaVersion;
  datasetId: string;
  provenance?: BacktestDatasetProvenanceInput | null;
  releases: readonly unknown[];
  forecasts: readonly unknown[];
  marketSnapshots: readonly unknown[];
}

export interface BacktestEntityImportCounts {
  totalInput: number;
  accepted: number;
  rejected: number;
  exactDuplicates: number;
  conflictingDuplicates: number;
  incomplete: number;
  filteredOutByOwner: number;
}

export interface BacktestReleaseEntityImportCounts
  extends BacktestEntityImportCounts {
  firstReleaseCount: number;
  revisedCount: number;
  unknownVintageCount: number;
  orphanRevisionCount: number;
  missingActualCount: number;
  missingPreviousPeriodCount: number;
  missingConsensusCount: number;
  missingSourcePublishedCount: number;
  scheduledCount: number;
}

export interface BacktestForecastEntityImportCounts
  extends BacktestEntityImportCounts {
  missingPointAndRangeCount: number;
  pointForecastCount: number;
  rangeForecastCount: number;
}

export interface BacktestMarketSnapshotEntityImportCounts
  extends BacktestEntityImportCounts {
  missingReleasePriceCount: number;
  missingHorizonPriceCount: number;
  missingCollectedAtCount: number;
}

export interface BacktestImportCountsByEntity {
  releases: BacktestReleaseEntityImportCounts;
  forecasts: BacktestForecastEntityImportCounts;
  marketSnapshots: BacktestMarketSnapshotEntityImportCounts;
  totals: BacktestEntityImportCounts;
}

export interface BacktestOwnerFilterReport {
  applied: boolean;
  requestedOwners: readonly string[];
  matchedOwners: readonly string[];
  excludedOwners: readonly string[];
  filteredOutForecastCount: number;
  filteredOutUnreferencedReleaseCount: number;
  filteredOutUnreferencedSnapshotCount: number;
}

export interface BacktestMultiOwnerDiagnostics {
  distinctOwnersInInput: readonly string[];
  distinctOwnersAccepted: readonly string[];
  isMultiOwnerInput: boolean;
  isMultiOwnerAccepted: boolean;
  /** Documents exact runtime behavior of `backtestEngine.ts` + `forecastScoringEngine.ts`. */
  aggregationNote: string;
  ownerFilter: BacktestOwnerFilterReport;
}

export interface BacktestImportReport {
  runType: BacktestRunType;
  verificationTag: BacktestVerificationTag;
  mode: BacktestImportMode;
  evaluationAsOfUtcMs: number;
  provenance: BacktestImportProvenanceEnvelope;
  counts: BacktestImportCountsByEntity;
  multiOwner: BacktestMultiOwnerDiagnostics;
  instruments: BacktestInstrumentBreakdown;
  appliedLimits: Readonly<BacktestImportLimits>;
  duplicates: BacktestDiagnosticCollection<BacktestDuplicateRecordEntry>;
  errors: BacktestDiagnosticCollection<BacktestImportError>;
  warnings: BacktestDiagnosticCollection<BacktestImportWarning>;
}

export interface BacktestImportResult {
  runType: BacktestRunType;
  verificationTag: BacktestVerificationTag;
  mode: BacktestImportMode;
  /** True when zero hard import errors occurred. */
  ok: boolean;
  /**
   * Populated with normalized, plain acyclic records ready for `runHistoricalBacktest`.
   * Always `null` when `mode === 'strict'` and `ok === false`, or on fatal input/config failure.
   */
  dataset: BacktestDatasetInput | null;
  report: BacktestImportReport;
}
