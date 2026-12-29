import {
  importHistoricalBacktestCsv,
  importHistoricalBacktestJson,
  measureUtf8ByteLength,
} from '../../../src/services/backtestDataLoader';
import { runHistoricalBacktest } from '../../../src/services/backtestEngine';
import {
  BACKTEST_IMPORT_SCHEMA_VERSION,
  DEFAULT_BACKTEST_IMPORT_LIMITS,
} from '../../../src/types/backtestImport';
import { parseStrictUtcZ } from './fxBarNormalizer';
import type {
  BundleValidationInput,
  BundleValidationResult,
  PipelineIssue,
  ValidationRuleCheck,
  ValidationReport,
} from './types';

/**
 * Pure ES2022 pre-import validation gate (Phase 5 -> Stage 4 -> Step 4.2).
 * Validates generated bundles against the REAL `importHistoricalBacktestJson`
 * and `importHistoricalBacktestCsv` functions, plus local sidecar integrity,
 * operator download-timestamp confirmation, P_pre/P_rel separation, and
 * explicit `allowScheduledAnchorFallback` engine dry-run parity.
 */

export function validateBundle(input: BundleValidationInput): BundleValidationResult {
  const allowFallback = input.allowScheduledAnchorFallback ?? false;
  const strictUnitLabelCheck = input.strictUnitLabelCheck ?? true;
  const errors: PipelineIssue[] = [];
  const warnings: PipelineIssue[] = [];
  const blockers: string[] = [];

  const importOptions = {
    evaluationAsOfUtcMs: input.evaluationAsOfUtcMs,
    mode: 'strict' as const,
    requireProvenance: true,
    requireSourcePublishedUtc: !allowFallback,
    strictUnitLabelCheck,
  };

  // 1. Real JSON importer check
  const jsonBytes = measureUtf8ByteLength(input.jsonString);
  if (jsonBytes > DEFAULT_BACKTEST_IMPORT_LIMITS.maxFileBytes) {
    errors.push({
      severity: 'error',
      code: 'INPUT_SIZE_LIMIT_EXCEEDED',
      entityId: input.datasetId,
      message: `JSON bundle (${jsonBytes} bytes) exceeds 10 MiB limit (${DEFAULT_BACKTEST_IMPORT_LIMITS.maxFileBytes} bytes).`,
    });
  } else if (jsonBytes > DEFAULT_BACKTEST_IMPORT_LIMITS.warnFileBytes) {
    warnings.push({
      severity: 'warning',
      code: 'LARGE_INPUT_WARNING',
      entityId: input.datasetId,
      message: `JSON bundle (${jsonBytes} bytes) exceeds 2 MiB mobile warning threshold.`,
    });
  }

  const jsonImportResult = importHistoricalBacktestJson(input.jsonString, importOptions);
  for (const e of jsonImportResult.report.errors.entries) {
    errors.push({
      severity: 'error',
      code: e.code,
      entityId: e.entityId,
      message: e.message,
    });
  }
  for (const w of jsonImportResult.report.warnings.entries) {
    warnings.push({
      severity: 'warning',
      code: w.code,
      entityId: w.entityId,
      message: w.message,
    });
  }

  // 2. Real CSV bundle importer check (when supplied)
  const csvImportResult = input.csvBundle
    ? importHistoricalBacktestCsv(input.csvBundle, importOptions)
    : null;
  if (csvImportResult) {
    for (const e of csvImportResult.report.errors.entries) {
      errors.push({
        severity: 'error',
        code: `CSV:${e.code}`,
        entityId: e.entityId,
        message: e.message,
      });
    }
    for (const w of csvImportResult.report.warnings.entries) {
      warnings.push({
        severity: 'warning',
        code: `CSV:${w.code}`,
        entityId: w.entityId,
        message: w.message,
      });
    }
  }

  // 3. Operator-confirmed archive download timestamps & strict UTC-Z format (F2)
  const pmObj =
    input.provenanceManifest &&
    typeof input.provenanceManifest === 'object' &&
    !Array.isArray(input.provenanceManifest)
      ? input.provenanceManifest
      : null;
  if (!pmObj) {
    errors.push({
      severity: 'error',
      code: 'INVALID_PROVENANCE_MANIFEST',
      entityId: input.datasetId,
      message: 'Provenance manifest must be a JSON object.',
    });
  }
  const rawSourceFiles = pmObj && Array.isArray(pmObj.rawSourceFiles) ? pmObj.rawSourceFiles : [];
  if (pmObj && !Array.isArray(pmObj.rawSourceFiles)) {
    errors.push({
      severity: 'error',
      code: 'INVALID_PROVENANCE_MANIFEST',
      entityId: input.datasetId,
      message: 'Provenance manifest rawSourceFiles must be an array.',
    });
  }
  const anchorPriceSidecar =
    pmObj && Array.isArray(pmObj.anchorPriceSidecar) ? pmObj.anchorPriceSidecar : [];
  if (pmObj && !Array.isArray(pmObj.anchorPriceSidecar)) {
    errors.push({
      severity: 'error',
      code: 'INVALID_PROVENANCE_MANIFEST',
      entityId: input.datasetId,
      message: 'Provenance manifest anchorPriceSidecar must be an array.',
    });
  }

  const isPlainObj = (v: unknown): v is Record<string, unknown> =>
    Boolean(v) && typeof v === 'object' && !Array.isArray(v);

  let allDownloadsConfirmed = pmObj !== null && Array.isArray(pmObj.rawSourceFiles);
  for (let i = 0; i < rawSourceFiles.length; i += 1) {
    const file: unknown = rawSourceFiles[i];
    if (!isPlainObj(file)) {
      allDownloadsConfirmed = false;
      errors.push({
        severity: 'error',
        code: 'INVALID_RAW_SOURCE_FILE_ENTRY',
        entityId: `rawSourceFiles[${i}]`,
        message: `Manifest rawSourceFiles[${i}] must be a non-null object (received ${file === null ? 'null' : Array.isArray(file) ? 'array' : typeof file}).`,
      });
      continue;
    }
    const relPathLabel =
      typeof file.relativePath === 'string' && file.relativePath.trim().length > 0
        ? file.relativePath
        : `rawSourceFiles[${i}]`;
    if (file.downloadConfirmedByOperator !== true) {
      allDownloadsConfirmed = false;
      errors.push({
        severity: 'error',
        code: 'UNCONFIRMED_DOWNLOAD_TIMESTAMP',
        entityId: relPathLabel,
        message: `Manifest raw source file "${relPathLabel}" lacks explicit operator confirmation for archiveDownloadedAtUtc.`,
      });
    }
    if (typeof file.archiveDownloadedAtUtc !== 'string' || parseStrictUtcZ(file.archiveDownloadedAtUtc) === null) {
      allDownloadsConfirmed = false;
      errors.push({
        severity: 'error',
        code: 'INVALID_DOWNLOAD_TIMESTAMP',
        entityId: relPathLabel,
        message: `Manifest raw source file "${relPathLabel}" has invalid archiveDownloadedAtUtc "${String(file.archiveDownloadedAtUtc)}". Expected strict UTC-Z.`,
      });
    }
  }

  // 4. Sidecar P_pre vs P_rel integrity (includes N2-A orphan/duplicate checks and N2-B null P_pre bounds check)
  let sidecarOk = pmObj !== null && Array.isArray(pmObj.anchorPriceSidecar);
  const sidecarBySnapshot = new Map<string, (typeof anchorPriceSidecar)[number]>();
  const seenSidecarIds = new Set<string>();

  for (let i = 0; i < anchorPriceSidecar.length; i += 1) {
    const sc: unknown = anchorPriceSidecar[i];
    if (!isPlainObj(sc)) {
      sidecarOk = false;
      errors.push({
        severity: 'error',
        code: 'INVALID_SIDECAR_ENTRY',
        entityId: `anchorPriceSidecar[${i}]`,
        message: `Sidecar entry anchorPriceSidecar[${i}] must be a non-null object (received ${sc === null ? 'null' : Array.isArray(sc) ? 'array' : typeof sc}).`,
      });
      continue;
    }
    if (typeof sc.snapshotId !== 'string' || sc.snapshotId.trim().length === 0) {
      sidecarOk = false;
      errors.push({
        severity: 'error',
        code: 'INVALID_SIDECAR_SNAPSHOT_ID',
        entityId: String(sc.snapshotId ?? `anchorPriceSidecar[${i}]`),
        message: `Sidecar entry anchorPriceSidecar[${i}] must specify a non-empty snapshotId.`,
      });
      continue;
    }

    if (seenSidecarIds.has(sc.snapshotId)) {
      sidecarOk = false;
      errors.push({
        severity: 'error',
        code: 'DUPLICATE_SIDECAR_ENTRY',
        entityId: sc.snapshotId,
        message: `Duplicate anchorPriceSidecar entry for snapshot "${sc.snapshotId}".`,
      });
      continue;
    }

    seenSidecarIds.add(sc.snapshotId);
    sidecarBySnapshot.set(sc.snapshotId, sc as unknown as (typeof anchorPriceSidecar)[number]);
  }

  if (jsonImportResult.dataset) {
    const validSnapshotsById = new Map(
      jsonImportResult.dataset.marketSnapshots.map((snap) => [snap.snapshotId, snap]),
    );

    // N2-A: Reject any sidecar entry that does not reference a valid snapshot in the imported dataset.
    for (const [snapshotId, sc] of sidecarBySnapshot.entries()) {
      const matchedSnap = validSnapshotsById.get(snapshotId);
      if (!matchedSnap) {
        sidecarOk = false;
        errors.push({
          severity: 'error',
          code: 'ORPHAN_SIDECAR_ENTRY',
          entityId: snapshotId,
          message: `Sidecar entry "${snapshotId}" does not reference any valid market snapshot in the imported dataset.`,
        });
        continue;
      }

      if (sc.releaseId !== matchedSnap.releaseId) {
        sidecarOk = false;
        errors.push({
          severity: 'error',
          code: 'SIDECAR_RELEASE_ID_MISMATCH',
          entityId: snapshotId,
          message: `Sidecar entry "${snapshotId}" releaseId "${sc.releaseId}" does not match snapshot releaseId "${matchedSnap.releaseId}".`,
        });
      }
    }

    for (const snap of jsonImportResult.dataset.marketSnapshots) {
      const sc = sidecarBySnapshot.get(snap.snapshotId);
      if (!sc) {
        sidecarOk = false;
        errors.push({
          severity: 'error',
          code: 'MISSING_SIDECAR_ENTRY',
          entityId: snap.snapshotId,
          message: `Snapshot "${snap.snapshotId}" has no matching anchorPriceSidecar entry in provenance manifest.`,
        });
        continue;
      }

      if (sc.mappedToSchemaField !== 'priceAtRelease') {
        sidecarOk = false;
        errors.push({
          severity: 'error',
          code: 'INVALID_P_PRE_MAPPING',
          entityId: snap.snapshotId,
          message: `Sidecar mappedToSchemaField must be "priceAtRelease".`,
        });
      }

      if (sc.preReleaseReferencePrice_P_pre !== snap.priceAtRelease) {
        sidecarOk = false;
        errors.push({
          severity: 'error',
          code: 'P_PRE_MISMATCH',
          entityId: snap.snapshotId,
          message: `Snapshot priceAtRelease (${String(snap.priceAtRelease)}) does not match sidecar P_pre (${String(sc.preReleaseReferencePrice_P_pre)}).`,
        });
      }

      // N2-B & F2: Reject null P_pre with populated bar bounds, half-null windows, invalid ordering, and non-preceding windows.
      const hasPreStart = sc.preReleaseBarStartUtc !== null;
      const hasPreEnd = sc.preReleaseBarEndUtc !== null;
      if (sc.preReleaseReferencePrice_P_pre === null) {
        if (hasPreStart || hasPreEnd) {
          sidecarOk = false;
          errors.push({
            severity: 'error',
            code: 'INVALID_PRE_RELEASE_BAR_WINDOW',
            entityId: snap.snapshotId,
            message: `Null preReleaseReferencePrice_P_pre cannot have populated pre-release bar bounds [${String(sc.preReleaseBarStartUtc)}, ${String(sc.preReleaseBarEndUtc)}); both bounds must be null.`,
          });
        }
      } else if (hasPreStart !== hasPreEnd) {
        sidecarOk = false;
        errors.push({
          severity: 'error',
          code: 'INVALID_PRE_RELEASE_BAR_WINDOW',
          entityId: snap.snapshotId,
          message: `Half-null pre-release bar window [${String(sc.preReleaseBarStartUtc)}, ${String(sc.preReleaseBarEndUtc)}) is invalid; both bounds must be present or both null.`,
        });
      } else if (hasPreStart && hasPreEnd) {
        const anchorMs = parseStrictUtcZ(sc.anchorTimestampUtc);
        const startMs = parseStrictUtcZ(sc.preReleaseBarStartUtc!);
        const endMs = parseStrictUtcZ(sc.preReleaseBarEndUtc!);
        if (
          anchorMs === null ||
          startMs === null ||
          endMs === null ||
          !(startMs < endMs && startMs < anchorMs && endMs <= anchorMs)
        ) {
          sidecarOk = false;
          errors.push({
            severity: 'error',
            code: 'INVALID_PRE_RELEASE_BAR_WINDOW',
            entityId: snap.snapshotId,
            message: `Pre-release bar [${sc.preReleaseBarStartUtc}, ${sc.preReleaseBarEndUtc}) is not a valid interval strictly before anchor ${sc.anchorTimestampUtc}.`,
          });
        }
      }

      // F2: Reject both non-null P_rel missing bar_open_proxy AND null P_rel labelled bar_open_proxy.
      if (sc.releaseTimePrice_P_rel !== null && sc.releaseTimePriceKind !== 'bar_open_proxy') {
        sidecarOk = false;
        errors.push({
          severity: 'error',
          code: 'INVALID_P_REL_KIND_LABEL',
          entityId: snap.snapshotId,
          message: `1-minute P_rel must be explicitly labelled "bar_open_proxy".`,
        });
      } else if (sc.releaseTimePrice_P_rel === null && sc.releaseTimePriceKind === 'bar_open_proxy') {
        sidecarOk = false;
        errors.push({
          severity: 'error',
          code: 'INVALID_P_REL_KIND_LABEL',
          entityId: snap.snapshotId,
          message: `Null releaseTimePrice_P_rel cannot be labelled "bar_open_proxy"; use "unavailable".`,
        });
      }

      // F2: Independently validate sidecar download confirmation and timestamp format.
      if (sc.downloadConfirmedByOperator !== true) {
        allDownloadsConfirmed = false;
        sidecarOk = false;
        errors.push({
          severity: 'error',
          code: 'UNCONFIRMED_DOWNLOAD_TIMESTAMP',
          entityId: snap.snapshotId,
          message: `Sidecar entry "${snap.snapshotId}" lacks explicit operator confirmation for archiveDownloadedAtUtc.`,
        });
      }
      if (parseStrictUtcZ(sc.archiveDownloadedAtUtc) === null) {
        allDownloadsConfirmed = false;
        sidecarOk = false;
        errors.push({
          severity: 'error',
          code: 'INVALID_DOWNLOAD_TIMESTAMP',
          entityId: snap.snapshotId,
          message: `Sidecar entry "${snap.snapshotId}" has invalid archiveDownloadedAtUtc "${sc.archiveDownloadedAtUtc}". Expected strict UTC-Z.`,
        });
      }
    }
  } else {
    sidecarOk = false;
  }

  // 4b. Inspect actual imported release records for fabricated non-null consensus values (F1)
  const inspectedConsensusIds = new Set<string>();
  const importedReleaseLists = [
    jsonImportResult.dataset?.releases ?? [],
    csvImportResult?.dataset?.releases ?? [],
  ];
  for (const list of importedReleaseLists) {
    for (const rel of list) {
      const entityId = `${rel.releaseId}__rev${rel.revision.revisionNumber}`;
      if (inspectedConsensusIds.has(entityId)) continue;
      if (rel.consensusValue !== null) {
        inspectedConsensusIds.add(entityId);
        errors.push({
          severity: 'error',
          code: 'FABRICATED_CONSENSUS_DETECTED',
          entityId,
          message: `Release "${entityId}" contains non-null consensusValue (${String(rel.consensusValue)}); verified free historical consensus is unavailable and must remain null.`,
        });
      }
    }
  }

  // 4c. Mandatory verified first-release provenance verification (M5 + Step 4.7.3.12 Finding #1).
  // All four provenance fields are REQUIRED by default. Deleting any field fails closed.
  // Legacy pre-4.7.3.6 manifests omitting ALL four fields are accepted only under explicit
  // allowLegacyMissingProvenance=true, and NEVER receive VERIFIED_FIRST_RELEASE or safeForFirstReleaseBacktest=true.
  const allowLegacyMissingProvenance = input.allowLegacyMissingProvenance === true;
  const pm = pmObj;
  const hasOwnProp = (obj: Record<string, unknown>, key: string) =>
    Object.prototype.hasOwnProperty.call(obj, key) && obj[key] !== undefined;

  let legacyProvenanceModeUsed = false;
  let reportProvenanceStatus:
    | 'VERIFIED_FIRST_RELEASE'
    | 'UNSAFE_DIAGNOSTIC_ONLY'
    | 'LEGACY_UNVERIFIED_PROVENANCE'
    | 'INVALID_PROVENANCE' = 'INVALID_PROVENANCE';
  let reportSafeForFirstReleaseBacktest = false;

  if (pm) {
    const pmRec = pm as unknown as Record<string, unknown>;
    const hasStatus = hasOwnProp(pmRec, 'releaseProvenanceStatus');
    const hasSafeFlag = hasOwnProp(pmRec, 'safeForFirstReleaseBacktest');
    const hasOptInFlag = hasOwnProp(pmRec, 'allowUnsafeDiagnosticReleasesUsed');
    const hasUnsafeInputs = hasOwnProp(pmRec, 'unsafeDiagnosticReleaseInputs');
    const allFourAbsent = !hasStatus && !hasSafeFlag && !hasOptInFlag && !hasUnsafeInputs;

    if (allFourAbsent && allowLegacyMissingProvenance) {
      legacyProvenanceModeUsed = true;
      reportProvenanceStatus = 'LEGACY_UNVERIFIED_PROVENANCE';
      reportSafeForFirstReleaseBacktest = false;
      warnings.push({
        severity: 'warning',
        code: 'LEGACY_MISSING_PROVENANCE_OPT_IN',
        entityId: input.datasetId,
        message:
          'Legacy manifest omits all four release provenance fields; accepted only under explicit allowLegacyMissingProvenance opt-in. Never treated as VERIFIED_FIRST_RELEASE or safeForFirstReleaseBacktest=true.',
      });
    } else {
      const missingFields: string[] = [];
      if (!hasStatus) missingFields.push('releaseProvenanceStatus');
      if (!hasSafeFlag) missingFields.push('safeForFirstReleaseBacktest');
      if (!hasOptInFlag) missingFields.push('allowUnsafeDiagnosticReleasesUsed');
      if (!hasUnsafeInputs) missingFields.push('unsafeDiagnosticReleaseInputs');

      if (missingFields.length > 0) {
        errors.push({
          severity: 'error',
          code: 'MISSING_REQUIRED_PROVENANCE_FIELDS',
          entityId: input.datasetId,
          message: `Provenance manifest is missing required field(s): ${missingFields.join(', ')}. Omitting provenance metadata fails closed.`,
        });
      }

      if (hasStatus && pm.releaseProvenanceStatus !== 'VERIFIED_FIRST_RELEASE') {
        errors.push({
          severity: 'error',
          code:
            pm.releaseProvenanceStatus === 'UNSAFE_DIAGNOSTIC_ONLY'
              ? 'UNSAFE_DIAGNOSTIC_PROVENANCE'
              : 'INVALID_RELEASE_PROVENANCE_STATUS',
          entityId: input.datasetId,
          message: `Bundle provenance manifest has releaseProvenanceStatus="${String(pm.releaseProvenanceStatus)}"; only "VERIFIED_FIRST_RELEASE" is allowed for standard validation.`,
        });
      }
      if (hasSafeFlag && pm.safeForFirstReleaseBacktest !== true) {
        errors.push({
          severity: 'error',
          code: 'UNSAFE_FIRST_RELEASE_BACKTEST',
          entityId: input.datasetId,
          message: `Bundle provenance manifest reports safeForFirstReleaseBacktest=${String(pm.safeForFirstReleaseBacktest)}; refusing to pass unsafe or non-boolean flag.`,
        });
      }
      if (hasOptInFlag && pm.allowUnsafeDiagnosticReleasesUsed !== false) {
        errors.push({
          severity: 'error',
          code: 'UNSAFE_DIAGNOSTIC_OPT_IN_USED',
          entityId: input.datasetId,
          message: `Bundle provenance manifest has allowUnsafeDiagnosticReleasesUsed=${String(pm.allowUnsafeDiagnosticReleasesUsed)}; must be explicitly false.`,
        });
      }
      if (
        hasUnsafeInputs &&
        (!Array.isArray(pm.unsafeDiagnosticReleaseInputs) || pm.unsafeDiagnosticReleaseInputs.length > 0)
      ) {
        errors.push({
          severity: 'error',
          code: 'UNSAFE_DIAGNOSTIC_INPUTS_PRESENT',
          entityId: input.datasetId,
          message: 'Bundle provenance manifest must record an empty unsafeDiagnosticReleaseInputs array.',
        });
      }

      if (pm.releaseProvenanceStatus === 'UNSAFE_DIAGNOSTIC_ONLY') {
        reportProvenanceStatus = 'UNSAFE_DIAGNOSTIC_ONLY';
      } else if (
        missingFields.length === 0 &&
        pm.releaseProvenanceStatus === 'VERIFIED_FIRST_RELEASE' &&
        pm.safeForFirstReleaseBacktest === true &&
        pm.allowUnsafeDiagnosticReleasesUsed === false &&
        Array.isArray(pm.unsafeDiagnosticReleaseInputs) &&
        pm.unsafeDiagnosticReleaseInputs.length === 0
      ) {
        reportProvenanceStatus = 'VERIFIED_FIRST_RELEASE';
        reportSafeForFirstReleaseBacktest = true;
      }
    }
  }

  const inspectedUnsafeMarkers = new Set<string>();
  for (const list of importedReleaseLists) {
    for (const rel of list) {
      const entityId = `${rel.releaseId}__rev${rel.revision.revisionNumber}`;
      if (inspectedUnsafeMarkers.has(entityId)) continue;
      if (
        typeof rel.revision.sourceName === 'string' &&
        rel.revision.sourceName.includes('[UNSAFE_DIAGNOSTIC_ONLY]')
      ) {
        inspectedUnsafeMarkers.add(entityId);
        legacyProvenanceModeUsed = false;
        reportProvenanceStatus = 'UNSAFE_DIAGNOSTIC_ONLY';
        reportSafeForFirstReleaseBacktest = false;
        errors.push({
          severity: 'error',
          code: 'UNSAFE_DIAGNOSTIC_RELEASE_MARKER',
          entityId,
          message: `Release "${entityId}" revision.sourceName carries [UNSAFE_DIAGNOSTIC_ONLY] marker and cannot pass standard validation.`,
        });
      }
    }
  }
  if (
    input.jsonString.includes('[UNSAFE_DIAGNOSTIC_ONLY]') ||
    (input.csvBundle?.releasesCsv && input.csvBundle.releasesCsv.includes('[UNSAFE_DIAGNOSTIC_ONLY]'))
  ) {
    if (!inspectedUnsafeMarkers.has('__RAW_BUNDLE__') && inspectedUnsafeMarkers.size === 0) {
      inspectedUnsafeMarkers.add('__RAW_BUNDLE__');
      legacyProvenanceModeUsed = false;
      reportProvenanceStatus = 'UNSAFE_DIAGNOSTIC_ONLY';
      reportSafeForFirstReleaseBacktest = false;
      errors.push({
        severity: 'error',
        code: 'UNSAFE_DIAGNOSTIC_RELEASE_MARKER',
        entityId: input.datasetId,
        message: 'Bundle JSON or releases CSV contains [UNSAFE_DIAGNOSTIC_ONLY] marker.',
      });
    }
  }

  // 5. Optional real backtest engine dry-run (explicit allowScheduledAnchorFallback & configurable revisionPolicy, F6)
  const engineRevisionPolicy = input.engineRevisionPolicy ?? 'initial_release_only';
  let engineDryRunResult = null;
  if (input.runEngineDryRun && jsonImportResult.ok && jsonImportResult.dataset) {
    engineDryRunResult = runHistoricalBacktest(jsonImportResult.dataset, {
      evaluationAsOfUtcMs: input.evaluationAsOfUtcMs,
      revisionPolicy: engineRevisionPolicy,
      requireProvenance: true,
      allowScheduledAnchorFallback: allowFallback,
    });
    if (!engineDryRunResult.ok) {
      for (const r of engineDryRunResult.rejectedRecords) {
        errors.push({
          severity: 'error',
          code: `ENGINE:${r.code}`,
          entityId: r.entityId,
          message: r.message,
        });
      }
    }
  }

  // 6. Local-only attestation check
  const att =
    pmObj && pmObj.localOnlyAttestation && typeof pmObj.localOnlyAttestation === 'object'
      ? pmObj.localOnlyAttestation
      : {
          noFabricatedConsensusValues: false,
          noInterpolatedMarketPrices: false,
          noFabricatedPublicationTimestamps: false,
        };
  if (
    !att.noFabricatedConsensusValues ||
    !att.noInterpolatedMarketPrices ||
    !att.noFabricatedPublicationTimestamps
  ) {
    errors.push({
      severity: 'error',
      code: 'MISSING_INTEGRITY_ATTESTATION',
      entityId: input.datasetId,
      message: 'Manifest integrity attestation flags must all be true.',
    });
  }

  const hasErrorCode = (prefixes: readonly string[]) =>
    errors.some((e) => prefixes.some((p) => e.code.includes(p)));

  const ruleChecks: ValidationRuleCheck[] = [
    {
      ruleId: 'R01_VINTAGE_SEPARATION',
      status: hasErrorCode([
        'INVALID_VINTAGE_CONSISTENCY',
        'INVALID_REVISION_NUMBER',
        'INVALID_VINTAGE_STATUS',
        'INVALID_RELEASE_STATUS',
      ])
        ? 'FAIL'
        : 'PASS',
      details: 'Validated by real backtestDataLoader vintage consistency and status rules.',
    },
    {
      ruleId: 'R02_NO_REVISED_OVER_FIRST_RELEASE',
      status: hasErrorCode([
        'INVALID_VINTAGE_CONSISTENCY',
        'INVALID_VINTAGE_STATUS',
        'INVALID_RELEASE_STATUS',
      ])
        ? 'FAIL'
        : 'PASS',
      details: 'Separate rev 0 and revised rows with valid statuses enforced.',
    },
    {
      ruleId: 'R03_NO_FABRICATED_CONSENSUS',
      status:
        !att.noFabricatedConsensusValues || hasErrorCode(['FABRICATED_CONSENSUS_DETECTED'])
          ? 'FAIL'
          : 'PASS',
      details: 'Imported release records scanned; consensusValue must remain null.',
    },
    {
      ruleId: 'R04_VERIFIED_RELEASE_TIMESTAMPS',
      status: hasErrorCode([
        'MISSING_SOURCE_PUBLISHED_TIMESTAMP',
        'CONFLICTING_RELEASE_TIMESTAMPS',
        'INVALID_TIMESTAMP_FORMAT',
      ])
        ? 'FAIL'
        : allowFallback
          ? 'WARN'
          : 'PASS',
      details: allowFallback
        ? 'Scheduled fallback explicitly enabled.'
        : 'Strict verified sourcePublishedUtc enforced.',
    },
    {
      ruleId: 'R05_HISTDATA_FIXED_EST_NO_DST',
      status: rawSourceFiles.some(
        (f) => isPlainObj(f) && f.sourceProvider === 'HistData' && f.dstApplied === true,
      )
        ? 'FAIL'
        : 'PASS',
      details: 'HistData raw source files must record dstApplied: false.',
    },
    {
      ruleId: 'R06_DUKASCOPY_UTC',
      status: rawSourceFiles.some(
        (f) => isPlainObj(f) && f.sourceProvider === 'Dukascopy' && f.rawTimezone !== 'UTC',
      )
        ? 'FAIL'
        : 'PASS',
      details: 'Dukascopy raw source files must record rawTimezone: UTC.',
    },
    {
      ruleId: 'R07_P_PRE_MAPPED_TO_PRICE_AT_RELEASE',
      status: sidecarOk ? 'PASS' : 'FAIL',
      details: 'Sidecar P_pre matches snapshot priceAtRelease and precedes anchor T.',
    },
    {
      ruleId: 'R08_COMPLETED_POST_EVENT_BARS',
      status: sidecarOk ? 'PASS' : 'FAIL',
      details: 'Completed bars required; P_rel explicitly labelled bar_open_proxy.',
    },
    {
      ruleId: 'R09_NO_INTERPOLATED_PRICES',
      status: att.noInterpolatedMarketPrices ? 'PASS' : 'FAIL',
      details: 'Missing/stale prices remain null.',
    },
    {
      ruleId: 'R10_COLLECTED_AT_UTC_AND_EVAL_CLOCK',
      status:
        !allDownloadsConfirmed ||
        hasErrorCode(['COLLECTED_BEFORE_RELEASE', 'FUTURE_SNAPSHOT_AFTER_EVALUATION'])
          ? 'FAIL'
          : 'PASS',
      details: 'Operator confirmation and evaluation-clock window enforced.',
    },
    {
      ruleId: 'R11_PROVENANCE_AND_JSON_REVISION_SOURCE_NAME',
      status: hasErrorCode(['MISSING_PROVENANCE_SOURCE', 'INVALID_PROVENANCE_URL'])
        ? 'FAIL'
        : 'PASS',
      details: 'Validated by real JSON/CSV importers (revision.sourceName populated).',
    },
    {
      ruleId: 'R12_CANONICAL_IDS_AND_SYMBOLS_ONLY',
      status: hasErrorCode(['INVALID_INDICATOR_ID', 'INVALID_PAIR_SYMBOL', 'INVALID_ID'])
        ? 'FAIL'
        : 'PASS',
      details: 'Canonical registry IDs and 14 supported FX/index symbols enforced.',
    },
    {
      ruleId: 'R13_VERIFIED_FIRST_RELEASE_PROVENANCE',
      status:
        hasErrorCode([
          'INVALID_PROVENANCE_MANIFEST',
          'MISSING_REQUIRED_PROVENANCE_FIELDS',
          'UNSAFE_DIAGNOSTIC_PROVENANCE',
          'INVALID_RELEASE_PROVENANCE_STATUS',
          'UNSAFE_FIRST_RELEASE_BACKTEST',
          'UNSAFE_DIAGNOSTIC_OPT_IN_USED',
          'UNSAFE_DIAGNOSTIC_INPUTS_PRESENT',
          'UNSAFE_DIAGNOSTIC_RELEASE_MARKER',
        ]) || !pm
          ? 'FAIL'
          : legacyProvenanceModeUsed
            ? 'WARN'
            : reportProvenanceStatus === 'VERIFIED_FIRST_RELEASE' &&
                reportSafeForFirstReleaseBacktest
              ? 'PASS'
              : 'FAIL',
      details: legacyProvenanceModeUsed
        ? 'Explicit legacy opt-in used for manifest missing all four provenance fields; never treated as VERIFIED_FIRST_RELEASE.'
        : 'Requires explicit VERIFIED_FIRST_RELEASE provenance, safeForFirstReleaseBacktest=true, allowUnsafeDiagnosticReleasesUsed=false, empty unsafeDiagnosticReleaseInputs, and zero [UNSAFE_DIAGNOSTIC_ONLY] markers.',
    },
  ];

  const hasFailRule = ruleChecks.some((r) => r.status === 'FAIL');
  const ok = errors.length === 0 && !hasFailRule && jsonImportResult.ok && (csvImportResult ? csvImportResult.ok : true);

  // Never allow VERIFIED_FIRST_RELEASE, safeForFirstReleaseBacktest=true, legacyProvenanceModeUsed=true,
  // or a passing/warning R13 check to coexist with a failed validation outcome.
  let finalProvenanceStatus = reportProvenanceStatus;
  let finalLegacyProvenanceModeUsed = legacyProvenanceModeUsed;
  if (!ok) {
    finalLegacyProvenanceModeUsed = false;
    if (finalProvenanceStatus !== 'UNSAFE_DIAGNOSTIC_ONLY') {
      finalProvenanceStatus = 'INVALID_PROVENANCE';
    }
    const r13Check = ruleChecks.find((r) => r.ruleId === 'R13_VERIFIED_FIRST_RELEASE_PROVENANCE');
    if (r13Check && r13Check.status !== 'FAIL') {
      r13Check.status = 'FAIL';
      r13Check.details =
        'Overall bundle validation failed; provenance cannot be certified as VERIFIED_FIRST_RELEASE or accepted under legacy opt-in.';
    }
    blockers.push(`Validation failed with ${errors.length} error(s). Do not import into workbench.`);
  }

  const c = jsonImportResult.report.counts;
  const report: ValidationReport = {
    templateOnly: false,
    containsRealObservations: Boolean(pmObj?.containsRealObservations),
    schemaVersion: BACKTEST_IMPORT_SCHEMA_VERSION,
    datasetId: input.datasetId,
    generatedAtUtc: input.generatedAtUtc,
    evaluationAsOfUtc: new Date(input.evaluationAsOfUtcMs).toISOString().replace('.000Z', 'Z'),
    importOptions: {
      requireSourcePublishedUtc: !allowFallback,
      allowScheduledAnchorFallback: allowFallback,
      strictUnitLabelCheck,
      allowLegacyMissingProvenance,
    },
    releaseProvenanceStatus: finalProvenanceStatus,
    safeForFirstReleaseBacktest: ok ? reportSafeForFirstReleaseBacktest : false,
    legacyProvenanceModeUsed: finalLegacyProvenanceModeUsed,
    overallStatus: !ok ? 'FAIL' : warnings.length > 0 ? 'PASS_WITH_WARNINGS' : 'PASS',
    counts: {
      releases: {
        input: c.releases.totalInput,
        accepted: c.releases.accepted,
        rejected: c.releases.rejected,
        warnings: jsonImportResult.report.warnings.entries.filter((w) => w.entityType === 'release').length,
      },
      forecasts: {
        input: c.forecasts.totalInput,
        accepted: c.forecasts.accepted,
        rejected: c.forecasts.rejected,
        warnings: jsonImportResult.report.warnings.entries.filter((w) => w.entityType === 'forecast').length,
      },
      marketSnapshots: {
        input: c.marketSnapshots.totalInput,
        accepted: c.marketSnapshots.accepted,
        rejected: c.marketSnapshots.rejected,
        warnings: jsonImportResult.report.warnings.entries.filter((w) => w.entityType === 'market_snapshot').length,
      },
    },
    ruleChecks,
    warnings,
    errors,
    blockers,
  };

  return {
    ok,
    report,
    jsonImportResult,
    csvImportResult,
    engineDryRunResult,
  };
}
