import { buildCanonicalReleaseId } from '../../../src/services/adminReleasePayloadBuilder';
import {
  BACKTEST_CSV_REQUIRED_COLUMNS,
  BACKTEST_IMPORT_SCHEMA_VERSION,
} from '../../../src/types/backtestImport';
import { parseStrictUtcZ } from './fxBarNormalizer';
import type {
  AnchorPriceSidecarEntry,
  BundleBuildResult,
  ExcludedItemEntry,
  ForecastDraft,
  JsonBundleRelease,
  MatchedReleaseTimestamp,
  NormalizedMarketSnapshotDraft,
  NormalizedVintageReleaseDraft,
  PipelineIssue,
  ProvenanceManifest,
  RawSourceFileMetadata,
  SchemaV1CsvBundle,
  SchemaV1JsonBundle,
} from './types';

/**
 * Pure ES2022 schema-v1.0 bundle builder (Phase 5 -> Stage 4 -> Step 4.2).
 * - Uses canonical release IDs via `buildCanonicalReleaseId`.
 * - Always populates `revision.sourceName` on JSON releases.
 * - Never writes undocumented fields into schema-v1.0 JSON/CSV.
 * - Emits exact 17 / 13 / 13 CSV headers matching BACKTEST_CSV_REQUIRED_COLUMNS.
 * - Never fabricates consensus values or publication timestamps.
 */

function escapeCsvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  const str = String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function buildCsvTable(
  headers: readonly string[],
  rows: ReadonlyArray<ReadonlyArray<string | number | null | undefined>>,
): string {
  const lines = [headers.join(',')];
  for (const row of rows) {
    lines.push(row.map(escapeCsvCell).join(','));
  }
  return lines.join('\n');
}

function matchKey(releaseId: string, revisionNumber: number): string {
  return `${releaseId}::rev-${revisionNumber}`;
}

/**
 * Builds deterministic random-walk baseline forecasts using rev 0 `previousPeriodValue`
 * strictly prior to the anchor timestamp (never fabricates consensus).
 */
export function buildRandomWalkBaselines(
  releases: readonly JsonBundleRelease[],
  pairSymbol: string,
  leadMinutesSubmitted = 60,
  leadMinutesCutoff = 61,
): ForecastDraft[] {
  const forecasts: ForecastDraft[] = [];
  for (const rel of releases) {
    if (rel.revision.revisionNumber !== 0) continue;
    if (rel.previousPeriodValue === null) continue;
    const anchorIso = rel.sourcePublishedUtc ?? rel.scheduledReleaseUtc;
    const anchorMs = parseStrictUtcZ(anchorIso);
    if (anchorMs === null) continue;

    const submittedUtc = new Date(anchorMs - leadMinutesSubmitted * 60_000)
      .toISOString()
      .replace('.000Z', 'Z');
    const cutoffUtc = new Date(anchorMs - leadMinutesCutoff * 60_000)
      .toISOString()
      .replace('.000Z', 'Z');

    forecasts.push({
      forecastId: `fc_rw_${rel.releaseId}_${pairSymbol.toLowerCase()}`,
      ownerId: 'baseline-random-walk',
      indicatorId: rel.indicatorId,
      releaseId: rel.releaseId,
      referencePeriod: rel.referencePeriod,
      submittedAtUtc: submittedUtc,
      informationCutoffUtc: cutoffUtc,
      forecastValue: rel.previousPeriodValue,
      forecastRangeLow: null,
      forecastRangeHigh: null,
      usdDirectionPrediction: 'neutral',
      usdPairScope: pairSymbol,
      sourceNote: 'Deterministic random-walk baseline using prior-period vintage value.',
    });
  }
  return forecasts;
}

export interface BuildSchemaV1BundleParams {
  datasetId: string;
  createdAtUtc: string;
  evaluationAsOfUtc: string;
  containsRealObservations: boolean;
  releases: readonly NormalizedVintageReleaseDraft[];
  matchedTimestamps: readonly MatchedReleaseTimestamp[];
  forecasts: readonly ForecastDraft[];
  marketSnapshots: readonly NormalizedMarketSnapshotDraft[];
  sidecarEntries: readonly AnchorPriceSidecarEntry[];
  rawSourceFiles: readonly RawSourceFileMetadata[];
  excludedItems?: readonly ExcludedItemEntry[];
  /** Explicit provenance metadata from verified CLI ingestion; never silently defaults to verified. */
  releaseProvenance?: {
    releaseProvenanceStatus:
      | 'VERIFIED_FIRST_RELEASE'
      | 'UNSAFE_DIAGNOSTIC_ONLY'
      | 'UNVERIFIED_DIRECT_BUILDER';
    safeForFirstReleaseBacktest: boolean;
    allowUnsafeDiagnosticReleasesUsed: boolean;
    unsafeDiagnosticReleaseInputs: ReadonlyArray<unknown>;
  };
}

export function buildSchemaV1Bundle(
  params: BuildSchemaV1BundleParams,
): BundleBuildResult {
  const issues: PipelineIssue[] = [];

  if (parseStrictUtcZ(params.createdAtUtc) === null) {
    return {
      ok: false,
      jsonBundle: null,
      jsonString: null,
      csvBundle: null,
      provenanceManifest: null,
      issues: [
        {
          severity: 'error',
          code: 'INVALID_CREATED_AT_UTC',
          entityId: params.datasetId,
          message: `createdAtUtc must be strict UTC-Z (received "${params.createdAtUtc}").`,
        },
      ],
    };
  }
  if (parseStrictUtcZ(params.evaluationAsOfUtc) === null) {
    return {
      ok: false,
      jsonBundle: null,
      jsonString: null,
      csvBundle: null,
      provenanceManifest: null,
      issues: [
        {
          severity: 'error',
          code: 'INVALID_EVALUATION_TIMESTAMP',
          entityId: params.datasetId,
          message: `evaluationAsOfUtc must be strict UTC-Z (received "${params.evaluationAsOfUtc}").`,
        },
      ],
    };
  }

  if (!Array.isArray(params.releases) || params.releases.length === 0) {
    return {
      ok: false,
      jsonBundle: null,
      jsonString: null,
      csvBundle: null,
      provenanceManifest: null,
      issues: [
        {
          severity: 'error',
          code: 'EMPTY_RELEASES_COLLECTION',
          entityId: params.datasetId,
          message:
            'Bundle build rejected: releases collection is empty (at least one verified release record is required).',
        },
      ],
    };
  }

  for (const file of params.rawSourceFiles) {
    if (file.archiveDownload.confirmedByOperator !== true) {
      issues.push({
        severity: 'error',
        code: 'UNCONFIRMED_DOWNLOAD_TIMESTAMP',
        entityId: file.relativePath,
        message: `Raw source file "${file.relativePath}" lacks explicit operator confirmation for archiveDownloadedAtUtc.`,
      });
    }
    if (parseStrictUtcZ(file.archiveDownload.confirmedUtc) === null) {
      issues.push({
        severity: 'error',
        code: 'INVALID_DOWNLOAD_TIMESTAMP',
        entityId: file.relativePath,
        message: `Raw source file "${file.relativePath}" has invalid confirmedUtc "${file.archiveDownload.confirmedUtc}".`,
      });
    }
  }

  const tsByKey = new Map<string, MatchedReleaseTimestamp>();
  for (const ts of params.matchedTimestamps) {
    tsByKey.set(matchKey(ts.releaseId, ts.revisionNumber), ts);
  }

  const jsonReleases: JsonBundleRelease[] = [];
  const pubVerification: ProvenanceManifest['publicationTimestampVerification'] = [];

  for (let idx = 0; idx < params.releases.length; idx += 1) {
    const rel = params.releases[idx];
    if (!rel || typeof rel !== 'object' || Array.isArray(rel)) {
      issues.push({
        severity: 'error',
        code: 'INVALID_RELEASE_ENTRY',
        entityId: `releases[${idx}]`,
        message: `Release entry at index ${idx} must be a non-null object.`,
      });
      continue;
    }
    const canonicalCheck = buildCanonicalReleaseId(rel.indicatorId, rel.referencePeriod);
    if (!canonicalCheck.ok || canonicalCheck.data !== rel.releaseId) {
      issues.push({
        severity: 'error',
        code: 'NON_CANONICAL_RELEASE_ID',
        entityId: rel.releaseId,
        message: `Release ID "${rel.releaseId}" does not match canonical ID for (${rel.indicatorId}, ${rel.referencePeriod}).`,
      });
      continue;
    }

    const key = matchKey(rel.releaseId, rel.revisionNumber);
    const ts = tsByKey.get(key);
    if (!ts) {
      issues.push({
        severity: 'error',
        code: 'MISSING_MATCHED_TIMESTAMP',
        entityId: key,
        message: `Missing matched timestamp entry for "${key}".`,
      });
      continue;
    }

    if (typeof rel.sourceName !== 'string' || !rel.sourceName.trim()) {
      issues.push({
        severity: 'error',
        code: 'MISSING_REVISION_SOURCE_NAME',
        entityId: key,
        message: `JSON release "${key}" requires non-empty string revision.sourceName.`,
      });
      continue;
    }

    // Never fabricate consensus or copy scheduledReleaseUtc into sourcePublishedUtc.
    jsonReleases.push({
      releaseId: rel.releaseId,
      indicatorId: rel.indicatorId,
      indicatorCode: rel.indicatorCode,
      referencePeriod: rel.referencePeriod,
      scheduledReleaseUtc: ts.scheduledReleaseUtc,
      sourcePublishedUtc: ts.sourcePublishedUtc,
      actualValue: rel.actualValue,
      previousPeriodValue: rel.previousPeriodValue,
      consensusValue: null,
      unitLabel: rel.unitLabel,
      releaseStatus: rel.releaseStatus,
      sourceUrl: rel.sourceUrl,
      revision: {
        revisionNumber: rel.revisionNumber,
        vintageStatus: rel.vintageStatus,
        revisedFromValue: rel.revisedFromValue,
        sourcePublishedUtc: ts.sourcePublishedUtc,
        sourceName: rel.sourceName.trim(),
        sourceUrl: rel.sourceUrl,
      },
    });

    pubVerification.push({
      releaseId: rel.releaseId,
      revisionNumber: rel.revisionNumber,
      sourcePublishedUtcVerified: ts.sourcePublishedUtc !== null,
      verificationSourceUrl: ts.verificationSourceUrl,
      scheduledFallbackUsed: ts.scheduledFallbackUsed,
      notes: ts.scheduledFallbackUsed
        ? 'Explicit opt-in scheduled_fallback used; sourcePublishedUtc preserved as null.'
        : 'Verified sourcePublishedUtc matched from official schedule record.',
    });
  }

  if (issues.some((i) => i.severity === 'error')) {
    return {
      ok: false,
      jsonBundle: null,
      jsonString: null,
      csvBundle: null,
      provenanceManifest: null,
      issues,
    };
  }

  const jsonBundle: SchemaV1JsonBundle = {
    datasetId: params.datasetId,
    schemaVersion: BACKTEST_IMPORT_SCHEMA_VERSION,
    releases: jsonReleases,
    forecasts: [...params.forecasts],
    marketSnapshots: [...params.marketSnapshots],
  };

  const releasesCsv = buildCsvTable(
    BACKTEST_CSV_REQUIRED_COLUMNS.releases,
    jsonReleases.map((r) => [
      r.releaseId,
      r.indicatorId,
      r.indicatorCode,
      r.referencePeriod,
      r.scheduledReleaseUtc,
      r.sourcePublishedUtc,
      r.actualValue,
      r.previousPeriodValue,
      r.consensusValue,
      r.unitLabel,
      r.releaseStatus,
      r.revision.revisionNumber,
      r.revision.vintageStatus,
      r.revision.revisedFromValue,
      r.revision.sourcePublishedUtc,
      r.revision.sourceName,
      r.sourceUrl,
    ]),
  );

  const forecastsCsv = buildCsvTable(
    BACKTEST_CSV_REQUIRED_COLUMNS.forecasts,
    params.forecasts.map((f) => [
      f.forecastId,
      f.ownerId,
      f.indicatorId,
      f.releaseId,
      f.referencePeriod,
      f.submittedAtUtc,
      f.informationCutoffUtc,
      f.forecastValue,
      f.forecastRangeLow,
      f.forecastRangeHigh,
      f.usdDirectionPrediction,
      f.usdPairScope,
      f.sourceNote,
    ]),
  );

  const marketSnapshotsCsv = buildCsvTable(
    BACKTEST_CSV_REQUIRED_COLUMNS.market_snapshots,
    params.marketSnapshots.map((s) => [
      s.snapshotId,
      s.releaseId,
      s.indicatorId,
      s.pairSymbol,
      s.releaseTimestampUtc,
      s.collectedAtUtc,
      s.sourceName,
      s.sourceUrl,
      s.priceAtRelease,
      s.priceAt15m,
      s.priceAt30m,
      s.priceAt1h,
      s.priceAt4h,
    ]),
  );

  const csvBundle: SchemaV1CsvBundle = {
    datasetId: params.datasetId,
    releasesCsv,
    forecastsCsv,
    marketSnapshotsCsv,
  };

  const provenanceManifest: ProvenanceManifest = {
    templateOnly: false,
    containsRealObservations: params.containsRealObservations,
    schemaVersion: BACKTEST_IMPORT_SCHEMA_VERSION,
    datasetId: params.datasetId,
    createdAtUtc: params.createdAtUtc,
    evaluationAsOfUtc: params.evaluationAsOfUtc,
    bundleFormat: 'json_and_csv_bundle',
    rawSourceFiles: params.rawSourceFiles.map((f) => ({
      relativePath: f.relativePath,
      sourceProvider: f.sourceProvider,
      archiveDownloadedAtUtc: f.archiveDownload.confirmedUtc.trim(),
      downloadConfirmedByOperator: f.archiveDownload.confirmedByOperator,
      fileMtimeEvidenceUtc: f.archiveDownload.fileMtimeEvidenceUtc,
      rawTimezone: f.rawTimezone,
      dstApplied: f.dstApplied,
      sha256: f.sha256,
      licensingNote: f.licensingNote,
    })),
    anchorPriceSidecar: [...params.sidecarEntries],
    publicationTimestampVerification: pubVerification,
    excludedItems: [...(params.excludedItems ?? [])],
    localOnlyAttestation: {
      rawFxFilesExcludedFromGit: true,
      proprietaryResearchNotesExcludedFromGit: true,
      noFabricatedConsensusValues: true,
      noInterpolatedMarketPrices: true,
      noFabricatedPublicationTimestamps: true,
    },
    releaseProvenanceStatus:
      params.releaseProvenance?.releaseProvenanceStatus ?? 'UNVERIFIED_DIRECT_BUILDER',
    safeForFirstReleaseBacktest:
      params.releaseProvenance?.safeForFirstReleaseBacktest ?? false,
    allowUnsafeDiagnosticReleasesUsed:
      params.releaseProvenance?.allowUnsafeDiagnosticReleasesUsed ?? false,
    unsafeDiagnosticReleaseInputs: params.releaseProvenance
      ? [...params.releaseProvenance.unsafeDiagnosticReleaseInputs]
      : [],
  };

  return {
    ok: true,
    jsonBundle,
    jsonString: JSON.stringify(jsonBundle, null, 2),
    csvBundle,
    provenanceManifest,
    issues,
  };
}
