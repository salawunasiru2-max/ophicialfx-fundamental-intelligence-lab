#!/usr/bin/env node
/**
 * Phase 5 -> Stage 4 -> Step 4.4
 * Thin local-only Node.js ES2022 CLI wrapper connecting:
 *   - `scripts/lib/releaseTimestampMatcher.ts`
 *   - `scripts/lib/bundleBuilder.ts`
 * - Zero network requests, zero automatic downloads, zero Date.now(), zero Firestore.
 * - Strict verified publication timestamp matching by default.
 * - Keeps P_pre in schema-v1.0 JSON/CSV and P_rel solely in provenance_manifest.json sidecar.
 */
import { createHash } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { tsImport } from 'tsx/esm/api';
import {
  ALLOWED_MANIFEST_DISCOVERY_MODES,
  analyzeAlfredCsvObservations,
  findDuplicateSourceObservations,
  isPlainObject,
  isSha256Hex,
  POINT_IN_TIME_CSV_FILENAME_PATTERN,
  RETRIEVAL_MANIFEST_FILENAME_PATTERN,
  validateCsvObservationCheck,
  validateDraftNormalizationOptionsMatch,
  validateRawRetrievalManifestAgainstBound,
  validateRetrievalManifestDocument,
  verifyReleasesAgainstNormalizedSource,
} from './alfredManifestValidation.mjs';
import { resolveRealPathFailClosed } from './symlinkSafety.mjs';

const sha256Hex = (value) => createHash('sha256').update(value).digest('hex');

const USAGE = `Usage:
  node local-backtest-data/scripts/build-dataset-bundle.mjs \\
    --dataset-id <id> \\
    --releases <alfred_drafts.json> [--releases <more.json> ...] \\
    --schedules <schedules.json> \\
    --fx <fx_normalized.json> [--fx <more.json> ...] \\
    --evaluation-as-of <YYYY-MM-DDTHH:MM:SSZ> \\
    --created-at <YYYY-MM-DDTHH:MM:SSZ> \\
    --output-dir <dir> \\
    [--forecasts <forecasts.json>] \\
    [--include-random-walk-baseline <EURUSD|DXY|...>] \\
    [--allow-scheduled-anchor-fallback] \\
    [--allow-unsafe-diagnostic-releases] \\
    [--real-observations] \\
    [--excluded-items <excluded.json>]

Outputs in --output-dir:
  - dataset.json
  - releases.csv
  - forecasts.csv
  - market_snapshots.csv
  - provenance_manifest.json
`;

function fail(message, issues = null) {
  console.error(`[build-dataset-bundle] ERROR: ${message}`);
  if (Array.isArray(issues) && issues.length > 0) {
    for (const issue of issues) {
      console.error(`  - [${issue.severity.toUpperCase()}] ${issue.code} (${issue.entityId ?? 'bundle'}): ${issue.message}`);
    }
  }
  process.exit(1);
}

let parsed;
try {
  parsed = parseArgs({
    options: {
      'dataset-id': { type: 'string' },
      releases: { type: 'string', multiple: true },
      schedules: { type: 'string' },
      fx: { type: 'string', multiple: true },
      forecasts: { type: 'string' },
      'evaluation-as-of': { type: 'string' },
      'created-at': { type: 'string' },
      'output-dir': { type: 'string' },
      'include-random-walk-baseline': { type: 'string' },
      'allow-scheduled-anchor-fallback': { type: 'boolean', default: false },
      'allow-unsafe-diagnostic-releases': { type: 'boolean', default: false },
      'real-observations': { type: 'boolean', default: false },
      'excluded-items': { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
    strict: true,
  });
} catch (err) {
  fail(`${err.message}\n\n${USAGE}`);
}

const args = parsed.values;
if (args.help) {
  console.log(USAGE);
  process.exit(0);
}

for (const key of ['dataset-id', 'schedules', 'evaluation-as-of', 'created-at', 'output-dir']) {
  if (!args[key] || args[key].trim().length === 0) {
    fail(`Missing required argument --${key}.\n\n${USAGE}`);
  }
}
if (!args.releases || args.releases.length === 0) {
  fail(`At least one --releases file is required.\n\n${USAGE}`);
}
if (!args.fx || args.fx.length === 0) {
  fail(`At least one --fx file is required.\n\n${USAGE}`);
}

function readJson(filePath) {
  try {
    return JSON.parse(readFileSync(path.resolve(filePath), 'utf8'));
  } catch (err) {
    fail(`Cannot read JSON file "${filePath}": ${err.message}`);
  }
}

const { getOfficialSeriesMapping } = await tsImport(
  '../../src/config/officialSeriesMap.ts',
  import.meta.url,
);
const { USD_INDICATOR_REGISTRY } = await tsImport(
  '../../src/data/usdIndicatorRegistry.ts',
  import.meta.url,
);
const { parseAlfredVintageCsv, normalizeAlfredVintages } = await tsImport(
  './lib/alfredNormalizer.ts',
  import.meta.url,
);
const { parseStrictNullableNumber } = await tsImport(
  '../../src/services/backtestDataLoader.ts',
  import.meta.url,
);

const allowUnsafeDiagnosticReleases = Boolean(args['allow-unsafe-diagnostic-releases']);
const unsafeDiagnosticReleaseInputs = [];
const seenReleaseFiles = new Set();
const releases = [];
for (const file of args.releases) {
  const relFileRealRes = resolveRealPathFailClosed(file, '--releases file');
  const canonicalReleaseFile = relFileRealRes.ok ? relFileRealRes.realPath : path.resolve(file);
  if (seenReleaseFiles.has(canonicalReleaseFile)) {
    fail(`Duplicate --releases input file rejected: "${file}" resolves to already-loaded "${canonicalReleaseFile}".`);
  }
  seenReleaseFiles.add(canonicalReleaseFile);
  if (!relFileRealRes.ok && relFileRealRes.code !== 'PATH_NOT_FOUND') {
    fail(`${relFileRealRes.code}: ${relFileRealRes.message}`);
  }

  const doc = readJson(file);
  const list = Array.isArray(doc) ? doc : doc?.releases;
  if (!Array.isArray(list)) {
    fail(`Releases file "${file}" must contain an array or { "releases": [...] }.`);
  }
  if (list.length === 0) {
    fail(`Releases file "${file}" contains 0 releases; empty release bundles are rejected.`);
  }
  for (let i = 0; i < list.length; i += 1) {
    if (!isPlainObject(list[i])) {
      fail(`Releases file "${file}" entry releases[${i}] must be a non-null object.`);
    }
  }

  const mv = !Array.isArray(doc) ? doc?.manifestVerification : null;
  const provenanceFailures = [];
  if (!isPlainObject(mv)) {
    provenanceFailures.push('missing manifestVerification provenance metadata');
  } else {
    if (mv.verified !== true) provenanceFailures.push(`verified=${String(mv.verified)}`);
    if (mv.csvSha256Matches !== true) provenanceFailures.push(`csvSha256Matches=${String(mv.csvSha256Matches)}`);
    if (mv.seriesIdMatches !== true) provenanceFailures.push(`seriesIdMatches=${String(mv.seriesIdMatches)}`);
    if (mv.allowUnsafeAlfredInputUsed !== false) {
      provenanceFailures.push(`allowUnsafeAlfredInputUsed=${String(mv.allowUnsafeAlfredInputUsed)}`);
    }
    if (mv.diagnosticOnly !== false) provenanceFailures.push(`diagnosticOnly=${String(mv.diagnosticOnly)}`);
    if (mv.safeForAutomaticFirstReleaseNormalization !== true) {
      provenanceFailures.push(
        `safeForAutomaticFirstReleaseNormalization=${String(mv.safeForAutomaticFirstReleaseNormalization)}`,
      );
    }
    if (!Array.isArray(mv.warnings) || mv.warnings.length > 0) {
      provenanceFailures.push(
        `warnings=${Array.isArray(mv.warnings) ? mv.warnings.join(' | ') : String(mv.warnings)}`,
      );
    }
    if (typeof mv.mode !== 'string' || !ALLOWED_MANIFEST_DISCOVERY_MODES.has(mv.mode)) {
      provenanceFailures.push(`mode=${String(mv.mode)} (must be verified discovery mode)`);
    }
    const claimedSeriesId =
      typeof mv.manifestSeriesId === 'string' ? mv.manifestSeriesId.trim().toUpperCase() : '';
    if (!claimedSeriesId) {
      provenanceFailures.push(`manifestSeriesId=${String(mv.manifestSeriesId)}`);
    }
    if (!isSha256Hex(mv.manifestSha256)) {
      provenanceFailures.push(`manifestSha256=${String(mv.manifestSha256)} (expected 64-char hex)`);
    }

    // Require strict, complete, safe-integer csvObservationCheck (never optional).
    const chk = mv.csvObservationCheck;
    const chkRes = validateCsvObservationCheck(chk);
    const validCsvCheck = chkRes.valid;
    if (!validCsvCheck) {
      provenanceFailures.push(`csvObservationCheck invalid (${chkRes.issues.join(', ')})`);
    }

    // Re-read, hash, parse, and fully validate the ACTUAL retrieval manifest JSON on disk.
    let verifiedManifestDoc = null;
    if (typeof mv.manifestPath !== 'string' || mv.manifestPath.trim().length === 0) {
      provenanceFailures.push(`manifestPath=${String(mv.manifestPath)}`);
    } else {
      const resolvedManifestPath = path.resolve(mv.manifestPath.trim());
      const manifestRealRes = resolveRealPathFailClosed(resolvedManifestPath, 'Referenced manifestPath');
      if (!manifestRealRes.ok) {
        provenanceFailures.push(
          `referenced manifestPath failed path/symlink safety (${manifestRealRes.code}): ${manifestRealRes.message}`,
        );
      } else {
        const realManifestPath = manifestRealRes.realPath;
        if (
          !RETRIEVAL_MANIFEST_FILENAME_PATTERN.test(path.basename(resolvedManifestPath)) ||
          !RETRIEVAL_MANIFEST_FILENAME_PATTERN.test(path.basename(realManifestPath))
        ) {
          provenanceFailures.push(
            `manifestPath "${mv.manifestPath}" does not resolve to a *_retrieval_manifest.json file`,
          );
        } else {
          let rawManifestBytes = null;
          try {
            rawManifestBytes = readFileSync(realManifestPath);
          } catch (err) {
            provenanceFailures.push(`cannot read referenced manifestPath "${mv.manifestPath}": ${err.message}`);
          }
          if (rawManifestBytes !== null) {
            if (isSha256Hex(mv.manifestSha256)) {
              const actualManifestSha = sha256Hex(rawManifestBytes);
              if (actualManifestSha.toLowerCase() !== mv.manifestSha256.toLowerCase()) {
                provenanceFailures.push(
                  `referenced manifestPath SHA-256 mismatch (expected ${mv.manifestSha256}, actual ${actualManifestSha})`,
                );
              }
            }
            let parsedManifestDoc = null;
            try {
              parsedManifestDoc = JSON.parse(rawManifestBytes.toString('utf8'));
            } catch (err) {
              provenanceFailures.push(`referenced manifestPath is not valid JSON: ${err.message}`);
            }
            if (parsedManifestDoc !== null) {
              let expectedRawManifestSha256 = null;
              let expectedRawManifestFileName = null;
              const rawSourceMeta =
                parsedManifestDoc?.normalizationBinding?.sourceRetrievalManifest;
              const rawRefRel = rawSourceMeta?.relativePath;
              const rawRefClaimedFileName = rawSourceMeta?.fileName;
              if (
                typeof rawRefRel === 'string' &&
                rawRefRel.length > 0 &&
                rawRefRel.trim() === rawRefRel
              ) {
                const rawRefCandidate = path.resolve(rawRefRel);
                const rawRefRes = resolveRealPathFailClosed(
                  rawRefCandidate,
                  'Source raw retrieval manifest',
                );
                if (!rawRefRes.ok) {
                  provenanceFailures.push(
                    `source raw retrieval manifest failed path/symlink safety (${rawRefRes.code}): ${rawRefRes.message}`,
                  );
                } else {
                  const resolvedRawBaseName = path.basename(rawRefRes.realPath);
                  if (!RETRIEVAL_MANIFEST_FILENAME_PATTERN.test(resolvedRawBaseName)) {
                    provenanceFailures.push(
                      `source raw retrieval manifest "${rawRefRel}" does not resolve to a *_retrieval_manifest.json file (resolved "${resolvedRawBaseName}")`,
                    );
                  } else if (
                    typeof rawRefClaimedFileName !== 'string' ||
                    rawRefClaimedFileName.length === 0 ||
                    resolvedRawBaseName !== rawRefClaimedFileName
                  ) {
                    provenanceFailures.push(
                      `source raw retrieval manifest resolved basename mismatch: "${rawRefRel}" resolved to "${resolvedRawBaseName}", expected sourceRetrievalManifest.fileName "${String(rawRefClaimedFileName)}"`,
                    );
                  } else {
                    let rawManifestFileBytes = null;
                    try {
                      rawManifestFileBytes = readFileSync(rawRefRes.realPath);
                    } catch (err) {
                      provenanceFailures.push(
                        `cannot read source raw retrieval manifest "${rawRefRel}": ${err.message}`,
                      );
                    }
                    if (rawManifestFileBytes !== null) {
                      expectedRawManifestSha256 = sha256Hex(rawManifestFileBytes);
                      expectedRawManifestFileName = resolvedRawBaseName;

                      const rawManifestFileText = rawManifestFileBytes.toString('utf8');
                      if (rawManifestFileText.trim().length === 0) {
                        provenanceFailures.push(
                          `source raw retrieval manifest "${rawRefRel}" is empty`,
                        );
                      } else {
                        let parsedRawManifestDoc = null;
                        let rawJsonOk = false;
                        try {
                          parsedRawManifestDoc = JSON.parse(rawManifestFileText);
                          rawJsonOk = true;
                        } catch (err) {
                          provenanceFailures.push(
                            `source raw retrieval manifest "${rawRefRel}" contains invalid JSON: ${err.message}`,
                          );
                        }
                        if (rawJsonOk) {
                          const boundCsvSha = parsedManifestDoc?.outputCsv?.sha256;
                          const rawContentCheck = validateRawRetrievalManifestAgainstBound(
                            parsedRawManifestDoc,
                            parsedManifestDoc,
                            {
                              expectedSeriesId: claimedSeriesId || null,
                              expectedCsvSha256: isSha256Hex(boundCsvSha) ? boundCsvSha : null,
                              sha256Hex,
                            },
                          );
                          if (!rawContentCheck.valid) {
                            for (const msg of rawContentCheck.issues) {
                              provenanceFailures.push(msg);
                            }
                          }
                        }
                      }
                    }
                  }
                }
              }

              const { integrityFailures, safetyFailures } = validateRetrievalManifestDocument(
                parsedManifestDoc,
                {
                  expectedSeriesId: claimedSeriesId || null,
                  expectedRawManifestSha256,
                  expectedRawManifestFileName,
                  requireSourceRetrievalManifestVerification: true,
                  sha256Hex,
                  requirePublicSeriesUrl: true,
                },
              );
              for (const msg of integrityFailures) {
                provenanceFailures.push(`referenced manifest integrity failure: ${msg}`);
              }
              for (const msg of safetyFailures) {
                provenanceFailures.push(`referenced manifest safety failure: ${msg}`);
              }
              if (integrityFailures.length === 0 && safetyFailures.length === 0) {
                if (
                  !isSha256Hex(mv.normalizationConfigSha256) ||
                  mv.normalizationConfigSha256.toLowerCase() !==
                    parsedManifestDoc.normalizationConfigSha256.toLowerCase()
                ) {
                  provenanceFailures.push(
                    `manifestVerification.normalizationConfigSha256 (${String(mv.normalizationConfigSha256)}) does not match manifest normalizationConfigSha256 (${String(parsedManifestDoc.normalizationConfigSha256)})`,
                  );
                } else {
                  verifiedManifestDoc = parsedManifestDoc;
                }
              }
            }
          }
        }
      }
    }

    // Cross-check referenced manifest against inputFile CSV and csvObservationCheck.
    if (verifiedManifestDoc) {
      if (validCsvCheck) {
        if (chk.rowCount !== verifiedManifestDoc.outputCsv.rowCount) {
          provenanceFailures.push(
            `csvObservationCheck.rowCount (${chk.rowCount}) !== manifest outputCsv.rowCount (${verifiedManifestDoc.outputCsv.rowCount})`,
          );
        }
        if (chk.usableNumericObservationCount !== verifiedManifestDoc.usableNumericObservationCount) {
          provenanceFailures.push(
            `csvObservationCheck.usableNumericObservationCount (${chk.usableNumericObservationCount}) !== manifest usableNumericObservationCount (${verifiedManifestDoc.usableNumericObservationCount})`,
          );
        }
        if (chk.missingValueCount !== verifiedManifestDoc.outputCsv.missingValueCount) {
          provenanceFailures.push(
            `csvObservationCheck.missingValueCount (${chk.missingValueCount}) !== manifest outputCsv.missingValueCount (${verifiedManifestDoc.outputCsv.missingValueCount})`,
          );
        }
      }

      const inputFile = doc?.inputFile;
      if (
        !isPlainObject(inputFile) ||
        typeof inputFile.relativePath !== 'string' ||
        inputFile.relativePath.trim().length === 0 ||
        !isSha256Hex(inputFile.sha256)
      ) {
        provenanceFailures.push('missing or invalid inputFile metadata (relativePath and sha256 required)');
      } else {
        const resolvedCsvPath = path.resolve(inputFile.relativePath.trim());
        const csvRealRes = resolveRealPathFailClosed(resolvedCsvPath, 'Referenced inputFile CSV');
        if (
          POINT_IN_TIME_CSV_FILENAME_PATTERN.test(path.basename(resolvedCsvPath)) ||
          (csvRealRes.ok &&
            POINT_IN_TIME_CSV_FILENAME_PATTERN.test(path.basename(csvRealRes.realPath)))
        ) {
          provenanceFailures.push(
            `inputFile "${inputFile.relativePath}" resolves to a Mode B point-in-time snapshot CSV`,
          );
        }
        if (inputFile.sha256.toLowerCase() !== verifiedManifestDoc.outputCsv.sha256.toLowerCase()) {
          provenanceFailures.push(
            `inputFile.sha256 (${inputFile.sha256}) does not match referenced manifest outputCsv.sha256 (${verifiedManifestDoc.outputCsv.sha256})`,
          );
        }
        if (!csvRealRes.ok) {
          provenanceFailures.push(
            `referenced inputFile CSV failed path/symlink safety (${csvRealRes.code}): ${csvRealRes.message}`,
          );
        } else {
          let rawCsvBytes = null;
          try {
            rawCsvBytes = readFileSync(csvRealRes.realPath);
          } catch (err) {
            provenanceFailures.push(`cannot read referenced inputFile CSV "${inputFile.relativePath}": ${err.message}`);
          }
          if (rawCsvBytes !== null) {
            const actualCsvSha = createHash('sha256').update(rawCsvBytes).digest('hex');
            if (actualCsvSha.toLowerCase() !== verifiedManifestDoc.outputCsv.sha256.toLowerCase()) {
              provenanceFailures.push(
                `on-disk CSV SHA-256 mismatch for "${inputFile.relativePath}" (manifest expects ${verifiedManifestDoc.outputCsv.sha256}, actual ${actualCsvSha})`,
              );
            } else {
              // Independently re-parse, check counts/duplicates, and re-normalize the
              // verified CSV to confirm every release value matches its source row 1-to-1.
              const csvRes = parseAlfredVintageCsv(rawCsvBytes.toString('utf8'));
              if (!csvRes.ok) {
                const detail = csvRes.issues.map((iss) => `${iss.code}: ${iss.message}`).join(' | ');
                provenanceFailures.push(`on-disk CSV failed parsing: ${detail}`);
              } else {
                const actualCheck = analyzeAlfredCsvObservations(
                  csvRes.observations,
                  parseStrictNullableNumber,
                );
                if (actualCheck.isEmptyDataset) {
                  provenanceFailures.push('on-disk CSV contains 0 observation rows (empty dataset)');
                }
                if (actualCheck.allValuesMissing) {
                  provenanceFailures.push('on-disk CSV has all values missing (0 usable numeric observations)');
                }
                if (!actualCheck.hasUsableNumericObservation) {
                  provenanceFailures.push('on-disk CSV has no usable numeric observations');
                }
                if (actualCheck.invalidValueCount !== 0) {
                  provenanceFailures.push(
                    `on-disk CSV contains ${actualCheck.invalidValueCount} invalid numeric value(s)`,
                  );
                }
                if (actualCheck.dotMissingTokenCount !== 0) {
                  provenanceFailures.push(
                    `on-disk CSV contains ${actualCheck.dotMissingTokenCount} unnormalized "." missing token(s)`,
                  );
                }

                // Cross-check actual CSV counts against both csvObservationCheck and manifest.
                if (actualCheck.rowCount !== verifiedManifestDoc.outputCsv.rowCount) {
                  provenanceFailures.push(
                    `on-disk CSV rowCount (${actualCheck.rowCount}) !== manifest outputCsv.rowCount (${verifiedManifestDoc.outputCsv.rowCount})`,
                  );
                }
                if (
                  actualCheck.usableNumericObservationCount !==
                  verifiedManifestDoc.usableNumericObservationCount
                ) {
                  provenanceFailures.push(
                    `on-disk CSV usableNumericObservationCount (${actualCheck.usableNumericObservationCount}) !== manifest usableNumericObservationCount (${verifiedManifestDoc.usableNumericObservationCount})`,
                  );
                }
                if (
                  actualCheck.missingValueCount !==
                  verifiedManifestDoc.outputCsv.missingValueCount
                ) {
                  provenanceFailures.push(
                    `on-disk CSV missingValueCount (${actualCheck.missingValueCount}) !== manifest outputCsv.missingValueCount (${verifiedManifestDoc.outputCsv.missingValueCount})`,
                  );
                }
                if (validCsvCheck) {
                  if (actualCheck.rowCount !== chk.rowCount) {
                    provenanceFailures.push(
                      `on-disk CSV rowCount (${actualCheck.rowCount}) !== csvObservationCheck.rowCount (${chk.rowCount})`,
                    );
                  }
                  if (actualCheck.usableNumericObservationCount !== chk.usableNumericObservationCount) {
                    provenanceFailures.push(
                      `on-disk CSV usableNumericObservationCount (${actualCheck.usableNumericObservationCount}) !== csvObservationCheck.usableNumericObservationCount (${chk.usableNumericObservationCount})`,
                    );
                  }
                  if (actualCheck.missingValueCount !== chk.missingValueCount) {
                    provenanceFailures.push(
                      `on-disk CSV missingValueCount (${actualCheck.missingValueCount}) !== csvObservationCheck.missingValueCount (${chk.missingValueCount})`,
                    );
                  }
                  if (actualCheck.invalidValueCount !== chk.invalidValueCount) {
                    provenanceFailures.push(
                      `on-disk CSV invalidValueCount (${actualCheck.invalidValueCount}) !== csvObservationCheck.invalidValueCount (${chk.invalidValueCount})`,
                    );
                  }
                  if (actualCheck.dotMissingTokenCount !== chk.dotMissingTokenCount) {
                    provenanceFailures.push(
                      `on-disk CSV dotMissingTokenCount (${actualCheck.dotMissingTokenCount}) !== csvObservationCheck.dotMissingTokenCount (${chk.dotMissingTokenCount})`,
                    );
                  }
                }

                const manifestSeriesUpper = verifiedManifestDoc.seriesId.trim().toUpperCase();
                const docIndicatorId =
                  typeof doc?.indicatorId === 'string' ? doc.indicatorId.trim() : '';
                const docMapping = docIndicatorId ? getOfficialSeriesMapping(docIndicatorId) : null;
                const docCadence = docIndicatorId
                  ? USD_INDICATOR_REGISTRY.find((r) => r.id === docIndicatorId)?.cadence ?? null
                  : null;
                let indicatorOk = true;
                if (
                  !docMapping ||
                  docMapping.verificationStatus !== 'verified' ||
                  !docMapping.alfredVintageSupported ||
                  !docMapping.fredSeriesId
                ) {
                  provenanceFailures.push(
                    `draft indicatorId "${docIndicatorId}" has no verified ALFRED series mapping`,
                  );
                  indicatorOk = false;
                } else if (docMapping.fredSeriesId.toUpperCase() !== manifestSeriesUpper) {
                  provenanceFailures.push(
                    `draft indicatorId "${docIndicatorId}" expects seriesId "${docMapping.fredSeriesId.toUpperCase()}" but manifest has "${manifestSeriesUpper}"`,
                  );
                  indicatorOk = false;
                }

                const dupIssues = findDuplicateSourceObservations(csvRes.observations, docCadence);
                for (const dupMsg of dupIssues) {
                  provenanceFailures.push(dupMsg);
                }

                const trustedNormCfg = verifiedManifestDoc.normalizationConfig;
                const draftMatchRes = validateDraftNormalizationOptionsMatch(
                  doc?.normalizationOptions,
                  trustedNormCfg,
                  docIndicatorId,
                );
                const normOptsOk = draftMatchRes.valid;
                if (!normOptsOk) {
                  for (const msg of draftMatchRes.issues) {
                    provenanceFailures.push(msg);
                  }
                }

                if (
                  indicatorOk &&
                  normOptsOk &&
                  dupIssues.length === 0 &&
                  actualCheck.invalidValueCount === 0 &&
                  actualCheck.dotMissingTokenCount === 0 &&
                  actualCheck.hasUsableNumericObservation
                ) {
                  // Re-normalize strictly from the trusted manifest-bound normalizationConfig.
                  const reNorm = normalizeAlfredVintages({
                    indicatorId: trustedNormCfg.indicatorId,
                    observations: csvRes.observations,
                    sourceName: trustedNormCfg.sourceName,
                    sourceUrl: trustedNormCfg.sourceUrl,
                    startPeriod: trustedNormCfg.startPeriod ?? undefined,
                    endPeriod: trustedNormCfg.endPeriod ?? undefined,
                    derivedPrecisionDecimals: trustedNormCfg.derivedPrecisionDecimals ?? undefined,
                  });
                  if (!reNorm.ok) {
                    const detail = reNorm.issues.map((iss) => `${iss.code}: ${iss.message}`).join(' | ');
                    provenanceFailures.push(`deterministic CSV re-normalization failed: ${detail}`);
                  } else {
                    const verifyIssues = verifyReleasesAgainstNormalizedSource(
                      list,
                      reNorm.releases,
                    );
                    for (const vErr of verifyIssues) {
                      provenanceFailures.push(`CSV-to-release verification failed: ${vErr}`);
                    }
                  }
                }
              }
            }
          }
        }
      }

      // Confirm every release draft's indicatorId maps to the manifest's canonical FRED/ALFRED seriesId.
      const manifestSeriesUpper = verifiedManifestDoc.seriesId.trim().toUpperCase();
      for (const rel of list) {
        const indId = typeof rel?.indicatorId === 'string' ? rel.indicatorId.trim() : '';
        const mapping = indId ? getOfficialSeriesMapping(indId) : null;
        if (
          !mapping ||
          mapping.verificationStatus !== 'verified' ||
          !mapping.alfredVintageSupported ||
          !mapping.fredSeriesId
        ) {
          provenanceFailures.push(`release indicatorId "${indId}" has no verified ALFRED series mapping`);
          break;
        }
        if (mapping.fredSeriesId.toUpperCase() !== manifestSeriesUpper) {
          provenanceFailures.push(
            `release indicatorId "${indId}" expects seriesId "${mapping.fredSeriesId.toUpperCase()}" but manifest has "${manifestSeriesUpper}"`,
          );
          break;
        }
      }
    }
  }

  if (provenanceFailures.length > 0) {
    const summary = provenanceFailures.join('; ');
    if (!allowUnsafeDiagnosticReleases) {
      fail(
        `Refusing releases input "${file}" due to unverified or diagnostic-only provenance: ${summary}. Pass --allow-unsafe-diagnostic-releases only for non-trusted diagnostic bundle inspection.`,
      );
    }
    unsafeDiagnosticReleaseInputs.push({
      file: path.relative(process.cwd(), path.resolve(file)).replaceAll('\\', '/'),
      reasons: provenanceFailures,
      manifestVerification: mv ?? null,
    });
    console.error(
      `[build-dataset-bundle] WARNING: --allow-unsafe-diagnostic-releases enabled for "${file}" (${summary}). Bundle will be marked UNSAFE_DIAGNOSTIC_ONLY.`,
    );
    releases.push(
      ...list.map((rel) => ({
        ...rel,
        sourceName:
          typeof rel?.sourceName === 'string' && !rel.sourceName.includes('[UNSAFE_DIAGNOSTIC_ONLY]')
            ? `${rel.sourceName} [UNSAFE_DIAGNOSTIC_ONLY]`
            : rel?.sourceName,
      })),
    );
  } else {
    releases.push(...list);
  }
}

const schedulesDoc = readJson(args.schedules);
const schedules = Array.isArray(schedulesDoc) ? schedulesDoc : schedulesDoc?.schedules;
if (!Array.isArray(schedules)) {
  fail(`Schedules file "${args.schedules}" must contain an array or { "schedules": [...] }.`);
}

const marketSnapshots = [];
const sidecarEntries = [];
const rawSourceFiles = [];
for (const file of args.fx) {
  const doc = readJson(file);
  if (!Array.isArray(doc?.snapshots) || !Array.isArray(doc?.sidecarEntries) || !doc?.rawSourceFile) {
    fail(
      `FX file "${file}" must be an output from parse-fx-local.mjs ({ rawSourceFile, snapshots, sidecarEntries }).`,
    );
  }
  marketSnapshots.push(...doc.snapshots);
  sidecarEntries.push(...doc.sidecarEntries);
  rawSourceFiles.push(doc.rawSourceFile);
}

const forecasts = [];
if (args.forecasts) {
  const fDoc = readJson(args.forecasts);
  const list = Array.isArray(fDoc) ? fDoc : fDoc?.forecasts;
  if (!Array.isArray(list)) {
    fail(`Forecasts file "${args.forecasts}" must contain an array or { "forecasts": [...] }.`);
  }
  forecasts.push(...list);
}

let excludedItems = [];
if (args['excluded-items']) {
  const eDoc = readJson(args['excluded-items']);
  const list = Array.isArray(eDoc) ? eDoc : eDoc?.excludedItems;
  if (!Array.isArray(list)) {
    fail(`Excluded items file "${args['excluded-items']}" must contain an array.`);
  }
  excludedItems = list;
}

const { parseStrictUtcZ } = await tsImport('./lib/fxBarNormalizer.ts', import.meta.url);
const { matchReleaseTimestamps } = await tsImport('./lib/releaseTimestampMatcher.ts', import.meta.url);
const { buildRandomWalkBaselines, buildSchemaV1Bundle } = await tsImport(
  './lib/bundleBuilder.ts',
  import.meta.url,
);

const evalAsOfUtc = args['evaluation-as-of'].trim();
const evalAsOfMs = parseStrictUtcZ(evalAsOfUtc);
if (evalAsOfMs === null) {
  fail(`--evaluation-as-of must be strict UTC-Z "YYYY-MM-DDTHH:MM:SSZ" (received "${evalAsOfUtc}").`);
}

const matchRes = matchReleaseTimestamps(releases, schedules, {
  evaluationAsOfUtcMs: evalAsOfMs,
  allowScheduledAnchorFallback: args['allow-scheduled-anchor-fallback'],
  requireProvenance: true,
});
if (!matchRes.ok) {
  fail('Release timestamp matching failed (strict mode rejects missing verified sourcePublishedUtc).', matchRes.issues);
}

if (releases.length === 0) {
  fail('Cannot build bundle with 0 releases.');
}

const isUnsafeDiagnosticBundle = unsafeDiagnosticReleaseInputs.length > 0;
const releaseProvenance = {
  releaseProvenanceStatus: isUnsafeDiagnosticBundle
    ? 'UNSAFE_DIAGNOSTIC_ONLY'
    : 'VERIFIED_FIRST_RELEASE',
  safeForFirstReleaseBacktest: !isUnsafeDiagnosticBundle,
  allowUnsafeDiagnosticReleasesUsed: allowUnsafeDiagnosticReleases,
  unsafeDiagnosticReleaseInputs,
};

const baseParams = {
  datasetId: args['dataset-id'].trim(),
  createdAtUtc: args['created-at'].trim(),
  evaluationAsOfUtc: evalAsOfUtc,
  containsRealObservations: args['real-observations'],
  releases,
  matchedTimestamps: matchRes.matched,
  forecasts,
  marketSnapshots,
  sidecarEntries,
  rawSourceFiles,
  excludedItems,
  releaseProvenance,
};

let bundleRes = buildSchemaV1Bundle(baseParams);
if (!bundleRes.ok) {
  fail('Schema-v1.0 bundle build failed.', bundleRes.issues);
}

if (args['include-random-walk-baseline']) {
  const pairSymbol = args['include-random-walk-baseline'].trim().toUpperCase();
  const rwForecasts = buildRandomWalkBaselines(bundleRes.jsonBundle.releases, pairSymbol);
  bundleRes = buildSchemaV1Bundle({
    ...baseParams,
    forecasts: [...forecasts, ...rwForecasts],
  });
  if (!bundleRes.ok) {
    fail('Schema-v1.0 bundle rebuild with random-walk baselines failed.', bundleRes.issues);
  }
}

const outputProvenanceManifest = bundleRes.provenanceManifest;

const outDir = path.resolve(args['output-dir']);
const outputFiles = [
  { name: 'dataset.json', content: `${bundleRes.jsonString}\n` },
  { name: 'releases.csv', content: `${bundleRes.csvBundle.releasesCsv}\n` },
  { name: 'forecasts.csv', content: `${bundleRes.csvBundle.forecastsCsv}\n` },
  { name: 'market_snapshots.csv', content: `${bundleRes.csvBundle.marketSnapshotsCsv}\n` },
  {
    name: 'provenance_manifest.json',
    content: `${JSON.stringify(outputProvenanceManifest, null, 2)}\n`,
  },
];

// Staged multi-file write with backup and best-effort rollback on I/O failure.
// Note: POSIX/Windows per-file renameSync across 5 files protects against normal
// write/replace failures, but is not a true OS-level multi-file atomic transaction.
let stagingDir = null;
let backupDir = null;
const backedUpFiles = [];
const installedFiles = [];
try {
  mkdirSync(outDir, { recursive: true });

  // Refuse to overwrite a non-file target (e.g. a directory) before touching any file.
  for (const file of outputFiles) {
    const targetPath = path.join(outDir, file.name);
    if (existsSync(targetPath) && lstatSync(targetPath).isDirectory()) {
      throw new Error(`Target path "${targetPath}" is a directory, not a file.`);
    }
  }

  stagingDir = mkdtempSync(path.join(outDir, '.bundle-staging-'));
  for (const file of outputFiles) {
    writeFileSync(path.join(stagingDir, file.name), file.content, 'utf8');
  }

  const existingTargets = outputFiles.filter((file) => existsSync(path.join(outDir, file.name)));
  if (existingTargets.length > 0) {
    backupDir = mkdtempSync(path.join(outDir, '.bundle-backup-'));
  }

  for (const file of outputFiles) {
    const targetPath = path.join(outDir, file.name);
    const stagedPath = path.join(stagingDir, file.name);
    if (existsSync(targetPath)) {
      renameSync(targetPath, path.join(backupDir, file.name));
      backedUpFiles.push(file.name);
    }
    renameSync(stagedPath, targetPath);
    installedFiles.push(file.name);
  }
} catch (err) {
  // Best-effort rollback of already-replaced files to preserve the prior valid bundle.
  for (const name of [...installedFiles].reverse()) {
    const targetPath = path.join(outDir, name);
    try {
      rmSync(targetPath, { force: true });
    } catch {
      // Continue attempting to restore remaining backups.
    }
  }
  if (backupDir) {
    for (const name of backedUpFiles) {
      try {
        renameSync(path.join(backupDir, name), path.join(outDir, name));
      } catch {
        // Continue attempting to restore remaining backups.
      }
    }
  }
  if (stagingDir) {
    try {
      rmSync(stagingDir, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup.
    }
  }
  if (backupDir) {
    try {
      rmSync(backupDir, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup.
    }
  }
  fail(`Cannot write bundle output to "${outDir}": ${err.message}`);
} finally {
  if (stagingDir) {
    try {
      rmSync(stagingDir, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup.
    }
  }
  if (backupDir) {
    try {
      rmSync(backupDir, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup.
    }
  }
}

const warnings = [...matchRes.issues, ...bundleRes.issues].filter((i) => i.severity === 'warning');
if (warnings.length > 0) {
  for (const w of warnings) {
    console.warn(`[build-dataset-bundle] WARN ${w.code} (${w.entityId ?? 'bundle'}): ${w.message}`);
  }
}

const statusLabel = isUnsafeDiagnosticBundle ? 'OK_UNSAFE_DIAGNOSTIC_ONLY' : 'OK';
console.log(
  `[build-dataset-bundle] ${statusLabel}: wrote schema-v1.0 bundle (${bundleRes.jsonBundle.releases.length} releases, ${bundleRes.jsonBundle.forecasts.length} forecasts, ${bundleRes.jsonBundle.marketSnapshots.length} snapshots, releaseProvenanceStatus=${outputProvenanceManifest.releaseProvenanceStatus}) -> ${outDir}`,
);
