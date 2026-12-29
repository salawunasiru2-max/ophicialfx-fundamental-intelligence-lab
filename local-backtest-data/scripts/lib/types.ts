import type {
  BacktestAnchorSource,
  BacktestReleaseVintageStatus,
  BacktestRevisionPolicy,
  BacktestRunResult,
} from '../../../src/types/backtest';
import type {
  BacktestImportResult,
  BacktestImportSchemaVersion,
} from '../../../src/types/backtestImport';
import type {
  EconomicReleaseStatus,
  UsdDirectionPrediction,
} from '../../../src/types/macro';

/**
 * Pure ES2022 types for the Phase 5 -> Stage 4 local historical data pipeline.
 * Zero Node imports, zero filesystem, zero network, zero Firestore, zero Date.now().
 */

export type PipelineIssueSeverity = 'error' | 'warning';

export interface PipelineIssue {
  severity: PipelineIssueSeverity;
  code: string;
  entityId: string | null;
  message: string;
}

export type RawSourceProvider =
  | 'ALFRED'
  | 'Dukascopy'
  | 'HistData'
  | 'BLS'
  | 'BEA'
  | 'Census'
  | 'DOL'
  | 'FederalReserve'
  | 'ManualLocal';

export type RawTimezoneKind =
  | 'UTC'
  | 'EST_FIXED_NO_DST'
  | 'America/New_York'
  | 'DATE_ONLY';

/**
 * Approved Step 4 clarification:
 * Archive download timestamps require explicit operator confirmation.
 * File modification time (`mtime`) is supporting evidence only.
 */
export interface OperatorConfirmedDownloadTimestamp {
  confirmedUtc: string;
  confirmedByOperator: boolean;
  fileMtimeEvidenceUtc: string | null;
}

export interface RawSourceFileMetadata {
  relativePath: string;
  sourceProvider: RawSourceProvider;
  archiveDownload: OperatorConfirmedDownloadTimestamp;
  rawTimezone: RawTimezoneKind;
  dstApplied: boolean;
  sha256: string;
  licensingNote: string;
}

export interface AlfredVintageObservation {
  referencePeriod: string;
  vintageDate: string;
  rawValue: string | number | null;
}

export interface NormalizedVintageReleaseDraft {
  releaseId: string;
  indicatorId: string;
  indicatorCode: string;
  referencePeriod: string;
  unitLabel: string;
  releaseStatus: EconomicReleaseStatus;
  revisionNumber: number;
  vintageStatus: BacktestReleaseVintageStatus;
  actualValue: number;
  previousPeriodValue: number | null;
  consensusValue: null;
  revisedFromValue: number | null;
  vintageDate: string;
  sourceName: string;
  sourceUrl: string;
}

export interface AlfredNormalizationResult {
  ok: boolean;
  releases: NormalizedVintageReleaseDraft[];
  issues: PipelineIssue[];
}

export interface ReleaseScheduleRow {
  releaseId: string;
  revisionNumber?: number;
  scheduledReleaseLocalEt?: string | null;
  scheduledReleaseUtc?: string | null;
  verifiedSourcePublishedUtc?: string | null;
  verificationSourceUrl?: string | null;
  verificationMethod?: string | null;
}

export interface MatchedReleaseTimestamp {
  releaseId: string;
  revisionNumber: number;
  scheduledReleaseUtc: string;
  sourcePublishedUtc: string | null;
  anchorTimestampUtc: string;
  anchorSource: BacktestAnchorSource;
  verificationSourceUrl: string | null;
  scheduledFallbackUsed: boolean;
}

export interface TimestampMatchOptions {
  evaluationAsOfUtcMs: number;
  allowScheduledAnchorFallback?: boolean;
  requireProvenance?: boolean;
}

export interface TimestampMatchResult {
  ok: boolean;
  matched: MatchedReleaseTimestamp[];
  issues: PipelineIssue[];
}

export type FxSourceKind = 'dukascopy' | 'histdata';

export interface RawFxBar {
  /** Dukascopy: UTC ISO-8601 ending in 'Z'. HistData: fixed EST 'YYYY-MM-DDTHH:MM:SS'. */
  barStartRaw: string;
  barEndRaw: string;
  open: string | number;
  close: string | number;
  high?: string | number | null;
  low?: string | number | null;
}

export interface NormalizedFxBar {
  barStartUtc: string;
  barStartUtcMs: number;
  barEndUtc: string;
  barEndUtcMs: number;
  open: number;
  close: number;
  high: number | null;
  low: number | null;
}

/**
 * Approved Step 4 clarification:
 * P_rel taken from a 1-minute candle open at [T, T+1m) is a bar-open proxy,
 * never an exact first post-release quote/tick.
 */
export type ReleaseTimePriceKind = 'bar_open_proxy' | 'unavailable';

export interface AnchorPriceSidecarEntry {
  snapshotId: string;
  releaseId: string;
  pairSymbol: string;
  anchorTimestampUtc: string;
  anchorSource: BacktestAnchorSource;
  preReleaseBarStartUtc: string | null;
  preReleaseBarEndUtc: string | null;
  preReleaseReferencePrice_P_pre: number | null;
  mappedToSchemaField: 'priceAtRelease';
  releaseTimeQuoteUtc: string | null;
  releaseTimePrice_P_rel: number | null;
  releaseTimePriceKind: ReleaseTimePriceKind;
  stalenessToleranceMinutes: number;
  archiveDownloadedAtUtc: string;
  downloadConfirmedByOperator: boolean;
  fileMtimeEvidenceUtc: string | null;
  inBundleCollectedAtUtcOmittedForReplay: boolean;
}

export interface NormalizedMarketSnapshotDraft {
  snapshotId: string;
  releaseId: string;
  indicatorId: string;
  pairSymbol: string;
  releaseTimestampUtc: string;
  collectedAtUtc: string | null;
  sourceName: string;
  sourceUrl: string;
  priceAtRelease: number | null;
  priceAt15m: number | null;
  priceAt30m: number | null;
  priceAt1h: number | null;
  priceAt4h: number | null;
}

export interface FxAnchorRequest {
  releaseId: string;
  indicatorId: string;
  anchorTimestampUtc: string;
  anchorSource: BacktestAnchorSource;
}

export interface FxNormalizationResult {
  ok: boolean;
  snapshots: NormalizedMarketSnapshotDraft[];
  sidecarEntries: AnchorPriceSidecarEntry[];
  issues: PipelineIssue[];
}

export interface ForecastDraft {
  forecastId: string;
  ownerId: string;
  indicatorId: string;
  releaseId: string;
  referencePeriod: string;
  submittedAtUtc: string;
  informationCutoffUtc: string;
  forecastValue: number | null;
  forecastRangeLow: number | null;
  forecastRangeHigh: number | null;
  usdDirectionPrediction: UsdDirectionPrediction;
  usdPairScope: string;
  sourceNote: string | null;
}

export interface JsonBundleRelease {
  releaseId: string;
  indicatorId: string;
  indicatorCode: string;
  referencePeriod: string;
  scheduledReleaseUtc: string;
  sourcePublishedUtc: string | null;
  actualValue: number;
  previousPeriodValue: number | null;
  consensusValue: number | null;
  unitLabel: string;
  releaseStatus: EconomicReleaseStatus;
  sourceUrl: string;
  revision: {
    revisionNumber: number;
    vintageStatus: BacktestReleaseVintageStatus;
    revisedFromValue: number | null;
    sourcePublishedUtc: string | null;
    /** Mandatory on JSON releases: backtestDataLoader reads rawRevisionObj?.sourceName only. */
    sourceName: string;
    sourceUrl: string;
  };
}

export interface SchemaV1JsonBundle {
  datasetId: string;
  schemaVersion: BacktestImportSchemaVersion;
  releases: JsonBundleRelease[];
  forecasts: ForecastDraft[];
  marketSnapshots: NormalizedMarketSnapshotDraft[];
}

export interface SchemaV1CsvBundle {
  datasetId: string;
  releasesCsv: string;
  forecastsCsv: string;
  marketSnapshotsCsv: string;
}

export interface ExcludedItemEntry {
  itemType: 'indicator' | 'instrument' | 'release' | 'snapshot';
  identifier: string;
  reason: string;
}

export interface PublicationVerificationEntry {
  releaseId: string;
  revisionNumber: number;
  sourcePublishedUtcVerified: boolean;
  verificationSourceUrl: string | null;
  scheduledFallbackUsed: boolean;
  notes: string;
}

export interface ProvenanceManifest {
  templateOnly: false;
  containsRealObservations: boolean;
  schemaVersion: BacktestImportSchemaVersion;
  datasetId: string;
  createdAtUtc: string;
  evaluationAsOfUtc: string;
  bundleFormat: 'json_and_csv_bundle';
  rawSourceFiles: Array<{
    relativePath: string;
    sourceProvider: RawSourceProvider;
    archiveDownloadedAtUtc: string;
    downloadConfirmedByOperator: boolean;
    fileMtimeEvidenceUtc: string | null;
    rawTimezone: RawTimezoneKind;
    dstApplied: boolean;
    sha256: string;
    licensingNote: string;
  }>;
  anchorPriceSidecar: AnchorPriceSidecarEntry[];
  publicationTimestampVerification: PublicationVerificationEntry[];
  excludedItems: ExcludedItemEntry[];
  localOnlyAttestation: {
    rawFxFilesExcludedFromGit: true;
    proprietaryResearchNotesExcludedFromGit: true;
    noFabricatedConsensusValues: true;
    noInterpolatedMarketPrices: true;
    noFabricatedPublicationTimestamps: true;
  };
  releaseProvenanceStatus?:
    | 'VERIFIED_FIRST_RELEASE'
    | 'UNSAFE_DIAGNOSTIC_ONLY'
    | 'UNVERIFIED_DIRECT_BUILDER'
    | 'LEGACY_UNVERIFIED_PROVENANCE'
    | string;
  safeForFirstReleaseBacktest?: boolean;
  allowUnsafeDiagnosticReleasesUsed?: boolean;
  unsafeDiagnosticReleaseInputs?: ReadonlyArray<unknown>;
}

export interface BundleBuildResult {
  ok: boolean;
  jsonBundle: SchemaV1JsonBundle | null;
  jsonString: string | null;
  csvBundle: SchemaV1CsvBundle | null;
  provenanceManifest: ProvenanceManifest | null;
  issues: PipelineIssue[];
}

export type ValidationRuleStatus = 'PASS' | 'WARN' | 'FAIL' | 'SKIPPED';

export interface ValidationRuleCheck {
  ruleId: string;
  status: ValidationRuleStatus;
  details: string;
}

export interface ValidationReport {
  templateOnly: false;
  containsRealObservations: boolean;
  schemaVersion: BacktestImportSchemaVersion;
  datasetId: string;
  generatedAtUtc: string;
  evaluationAsOfUtc: string;
  importOptions: {
    requireSourcePublishedUtc: boolean;
    allowScheduledAnchorFallback: boolean;
    strictUnitLabelCheck: boolean;
    allowLegacyMissingProvenance?: boolean;
  };
  releaseProvenanceStatus?:
    | 'VERIFIED_FIRST_RELEASE'
    | 'UNSAFE_DIAGNOSTIC_ONLY'
    | 'LEGACY_UNVERIFIED_PROVENANCE'
    | 'INVALID_PROVENANCE';
  safeForFirstReleaseBacktest?: boolean;
  legacyProvenanceModeUsed?: boolean;
  overallStatus: 'PASS' | 'PASS_WITH_WARNINGS' | 'FAIL';
  counts: {
    releases: { input: number; accepted: number; rejected: number; warnings: number };
    forecasts: { input: number; accepted: number; rejected: number; warnings: number };
    marketSnapshots: { input: number; accepted: number; rejected: number; warnings: number };
  };
  ruleChecks: ValidationRuleCheck[];
  warnings: PipelineIssue[];
  errors: PipelineIssue[];
  blockers: string[];
}

export interface BundleValidationInput {
  datasetId: string;
  generatedAtUtc: string;
  evaluationAsOfUtcMs: number;
  jsonString: string;
  csvBundle?: SchemaV1CsvBundle | null;
  provenanceManifest: ProvenanceManifest;
  allowScheduledAnchorFallback?: boolean;
  strictUnitLabelCheck?: boolean;
  runEngineDryRun?: boolean;
  /** Engine dry-run revision policy (defaults explicitly to 'initial_release_only'). */
  engineRevisionPolicy?: BacktestRevisionPolicy;
  /**
   * Explicit opt-in for pre-Step-4.7.3.6 legacy manifests that omit all four provenance fields.
   * Legacy mode never produces VERIFIED_FIRST_RELEASE or safeForFirstReleaseBacktest=true.
   */
  allowLegacyMissingProvenance?: boolean;
}

export interface BundleValidationResult {
  ok: boolean;
  report: ValidationReport;
  jsonImportResult: BacktestImportResult;
  csvImportResult: BacktestImportResult | null;
  engineDryRunResult: BacktestRunResult | null;
}
