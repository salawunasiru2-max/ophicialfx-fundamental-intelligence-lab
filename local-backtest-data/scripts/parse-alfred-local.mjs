#!/usr/bin/env node
/**
 * Phase 5 -> Stage 4 -> Step 4.4
 * Thin local-only Node.js ES2022 CLI wrapper for `scripts/lib/alfredNormalizer.ts`.
 * - Zero network requests, zero automatic downloads, zero Date.now(), zero Firestore.
 * - Never treats ALFRED vintage dates as exact sourcePublishedUtc timestamps.
 * - Preserves rev 0 (first_release) and revised vintages separately.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { tsImport } from 'tsx/esm/api';
import {
  analyzeAlfredCsvObservations,
  buildCanonicalAlfredPublicSeriesUrl,
  findDuplicateSourceObservations,
  isPlainObject,
  isSafeNonNegativeInt,
  isSha256Hex,
  isValidRetrievalManifestSchema,
  POINT_IN_TIME_CSV_FILENAME_PATTERN,
  RETRIEVAL_MANIFEST_FILENAME_PATTERN,
  validateRawRetrievalManifestAgainstBound,
  validateRetrievalManifestDocument,
} from './alfredManifestValidation.mjs';
import { resolveRealPathFailClosed } from './symlinkSafety.mjs';

const sha256Hex = (value) => createHash('sha256').update(value).digest('hex');

const USAGE = `Usage:
  node local-backtest-data/scripts/parse-alfred-local.mjs \\
    --input <alfred.csv> \\
    --indicator-id <usd-nfp|...> \\
    --source-name "<name>" \\
    --source-url <https://...> \\
    --output <out.json> \\
    [--start-period <YYYY-MM|YYYY-Qn|YYYY-MM-DD>] \\
    [--end-period <YYYY-MM|YYYY-Qn|YYYY-MM-DD>] \\
    [--precision <decimals>] \\
    [--manifest <series_retrieval_manifest.json>] \\
    [--allow-unsafe-alfred-input]

Notes:
  - Reads local user-supplied CSV files only (headers: observation_date,vintage_date,value).
  - Does not download data, call any network API, or fabricate consensus/timestamps.
  - Rejects *_point_in_time_snapshots.csv by default (Mode B snapshots are NOT first releases).
  - Requires a verifiable *_retrieval_manifest.json (via --manifest or unambiguous sibling
    discovery), verifies CSV SHA-256, canonical seriesId match, COMPLETED_CLEAN status,
    explicitly allowlisted Mode A snapshot mode/semantics, required safe-integer counts,
    empty warnings/rejections, and cross-checks parsed CSV observations against manifest
    claims unless --allow-unsafe-alfred-input is explicitly supplied for diagnostic triage.
  - Outputs produced with --allow-unsafe-alfred-input are tagged diagnosticOnly=true and
    rejected by build-dataset-bundle.mjs and validate-bundle.mjs by default.
  - File modification time (mtime) is recorded strictly as supporting evidence.
`;

function fail(message, issues = null) {
  console.error(`[parse-alfred-local] ERROR: ${message}`);
  if (Array.isArray(issues) && issues.length > 0) {
    for (const issue of issues) {
      console.error(`  - [${issue.severity.toUpperCase()}] ${issue.code} (${issue.entityId ?? 'dataset'}): ${issue.message}`);
    }
  }
  process.exit(1);
}

let parsed;
try {
  parsed = parseArgs({
    options: {
      input: { type: 'string' },
      'indicator-id': { type: 'string' },
      'source-name': { type: 'string' },
      'source-url': { type: 'string' },
      output: { type: 'string' },
      'start-period': { type: 'string' },
      'end-period': { type: 'string' },
      precision: { type: 'string' },
      manifest: { type: 'string' },
      'allow-unsafe-alfred-input': { type: 'boolean', default: false },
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

for (const key of ['input', 'indicator-id', 'source-name', 'source-url', 'output']) {
  if (!args[key] || args[key].trim().length === 0) {
    fail(`Missing required argument --${key}.\n\n${USAGE}`);
  }
}

let derivedPrecisionDecimals;
if (args.precision !== undefined) {
  const n = Number(args.precision);
  if (!Number.isInteger(n) || n < 0 || n > 12) {
    fail(`--precision must be an integer between 0 and 12 (received "${args.precision}").`);
  }
  derivedPrecisionDecimals = n;
}

const inputPath = path.resolve(args.input);
const outputPath = path.resolve(args.output);

const inputRealRes = resolveRealPathFailClosed(inputPath, 'Input CSV');
if (!inputRealRes.ok) {
  fail(`${inputRealRes.code}: ${inputRealRes.message}`);
}
const realInputPath = inputRealRes.realPath;

let rawBuffer;
let fileStat;
try {
  rawBuffer = readFileSync(realInputPath);
  fileStat = statSync(realInputPath);
} catch (err) {
  fail(`Cannot read input file "${inputPath}": ${err.message}`);
}

const rawCsv = rawBuffer.toString('utf8');
const sha256 = sha256Hex(rawBuffer);
const fileMtimeEvidenceUtc = fileStat.mtime.toISOString().replace('.000Z', 'Z');

const indicatorId = args['indicator-id'].trim();
const allowUnsafeAlfredInput = Boolean(args['allow-unsafe-alfred-input']);
const inputBaseName = path.basename(inputPath);
const realInputBaseName = path.basename(realInputPath);
const inputDir = path.dirname(inputPath);
const isPointInTimeFilename =
  POINT_IN_TIME_CSV_FILENAME_PATTERN.test(inputBaseName) ||
  POINT_IN_TIME_CSV_FILENAME_PATTERN.test(realInputBaseName);

if (isPointInTimeFilename && !allowUnsafeAlfredInput) {
  const matchedLabel = POINT_IN_TIME_CSV_FILENAME_PATTERN.test(inputBaseName)
    ? inputBaseName
    : `${inputBaseName} -> ${realInputBaseName}`;
  fail(
    `Refusing "${matchedLabel}": Mode B point-in-time snapshot CSVs are NOT verified first-release vintages. Pass --allow-unsafe-alfred-input only for diagnostic triage.`,
  );
}

let manifestPath = null;
let realManifestPath = null;
let manifestMode = 'none';
if (args.manifest !== undefined) {
  if (args.manifest.trim().length === 0) {
    fail('--manifest cannot be empty when specified.');
  }
  manifestPath = path.resolve(args.manifest.trim());
  manifestMode = 'explicit';
  const manifestRealRes = resolveRealPathFailClosed(manifestPath, 'Explicit --manifest');
  if (!manifestRealRes.ok) {
    if (manifestRealRes.code === 'PATH_NOT_FOUND') {
      fail(`Manifest file not found: "${manifestPath}".`);
    }
    fail(`${manifestRealRes.code}: ${manifestRealRes.message}`);
  }
  realManifestPath = manifestRealRes.realPath;
  if (
    !RETRIEVAL_MANIFEST_FILENAME_PATTERN.test(path.basename(manifestPath)) ||
    !RETRIEVAL_MANIFEST_FILENAME_PATTERN.test(path.basename(realManifestPath))
  ) {
    fail(
      `Explicit --manifest "${manifestPath}" must resolve to a *_retrieval_manifest.json file.`,
    );
  }
} else {
  const seriesMatch = /^([A-Za-z0-9_-]+)_(?:vintages|point_in_time_snapshots)\.csv$/i.exec(inputBaseName);
  if (seriesMatch) {
    const candidate = path.join(inputDir, `${seriesMatch[1]}_retrieval_manifest.json`);
    if (existsSync(candidate)) {
      manifestPath = candidate;
      manifestMode = 'auto_discovered';
    }
  }
  // Always inspect sibling *_retrieval_manifest.json files during auto-discovery
  // (even after a direct filename match) so malformed sibling manifests are never
  // silently skipped, and fallback SHA-256 scanning catches renamed CSVs.
  {
    let siblings = [];
    try {
      siblings = readdirSync(inputDir).filter((name) => RETRIEVAL_MANIFEST_FILENAME_PATTERN.test(name)).sort();
    } catch (err) {
      fail(`Cannot inspect directory "${inputDir}" for sibling retrieval manifests: ${err.message}`);
    }
    const malformedSiblings = [];
    const shaMatches = [];
    for (const name of siblings) {
      const candidate = path.join(inputDir, name);
      if (manifestPath && candidate === manifestPath) {
        continue;
      }
      let parsedCandidate;
      const candRealRes = resolveRealPathFailClosed(candidate, `Sibling manifest "${name}"`);
      if (!candRealRes.ok) {
        malformedSiblings.push(`${name} (${candRealRes.code}: ${candRealRes.message})`);
        continue;
      }
      if (!RETRIEVAL_MANIFEST_FILENAME_PATTERN.test(path.basename(candRealRes.realPath))) {
        malformedSiblings.push(`${name} (symlink target is not a *_retrieval_manifest.json file)`);
        continue;
      }
      try {
        parsedCandidate = JSON.parse(readFileSync(candRealRes.realPath, 'utf8'));
      } catch (err) {
        malformedSiblings.push(`${name} (${err.message})`);
        continue;
      }
      if (!isValidRetrievalManifestSchema(parsedCandidate)) {
        malformedSiblings.push(
          `${name} (invalid retrieval manifest schema: expected object with non-empty seriesId, non-empty status, outputCsv object, and boolean outputCsv.written)`,
        );
        continue;
      }
      if (parsedCandidate.outputCsv.written === true) {
        const candidateSha = parsedCandidate.outputCsv.sha256;
        if (!isSha256Hex(candidateSha)) {
          malformedSiblings.push(
            `${name} (missing or invalid outputCsv.sha256 for written CSV)`,
          );
          continue;
        }
        if (candidateSha.toLowerCase() === sha256.toLowerCase()) {
          shaMatches.push(candidate);
        }
      }
    }
    if (malformedSiblings.length > 0) {
      fail(
        `Malformed sibling retrieval manifest(s) detected in "${inputDir}": ${malformedSiblings.join('; ')}. Pass an explicit valid --manifest.`,
      );
    }
    if (!manifestPath) {
      if (shaMatches.length > 1) {
        fail(
          `Ambiguous sibling retrieval manifests matched SHA-256 ${sha256}: ${shaMatches.map((p) => path.basename(p)).join(', ')}. Pass an explicit --manifest.`,
        );
      }
      if (shaMatches.length === 1) {
        manifestPath = shaMatches[0];
        manifestMode = 'auto_discovered_by_sha256';
      }
    }
  }
}

const manifestWarnings = [];
let manifestSha256 = null;
let csvSha256Matches = null;
let manifestSeriesId = null;
let seriesIdMatches = null;
let manifestDocRef = null;
let manifestNormConfigSha256 = null;
let indicatorCadence = null;

const requestedNormOptions = {
  startPeriod: args['start-period']?.trim() || null,
  endPeriod: args['end-period']?.trim() || null,
  derivedPrecisionDecimals: derivedPrecisionDecimals ?? null,
  sourceName: args['source-name'].trim(),
  sourceUrl: args['source-url'].trim(),
};

if (!manifestPath) {
  if (!allowUnsafeAlfredInput) {
    fail(
      `Refusing "${inputPath}": no verifiable *_retrieval_manifest.json found (pass --manifest <path>). Unmanifested CSVs cannot enter automatic first-release normalization because copied/renamed Mode B or incomplete snapshots cannot be distinguished from headers alone. Pass --allow-unsafe-alfred-input only for diagnostic triage.`,
    );
  }
  manifestWarnings.push(
    'NO_VERIFIABLE_MANIFEST: input has no verified retrieval manifest; output is diagnostic-only.',
  );
} else {
  if (!realManifestPath) {
    const manifestRealRes = resolveRealPathFailClosed(manifestPath, 'Retrieval manifest');
    if (!manifestRealRes.ok) {
      fail(`${manifestRealRes.code}: ${manifestRealRes.message}`);
    }
    realManifestPath = manifestRealRes.realPath;
    if (!RETRIEVAL_MANIFEST_FILENAME_PATTERN.test(path.basename(realManifestPath))) {
      fail(`Retrieval manifest "${manifestPath}" must resolve to a *_retrieval_manifest.json file.`);
    }
  }

  let manifestRaw;
  try {
    manifestRaw = readFileSync(realManifestPath);
  } catch (err) {
    fail(`Cannot read manifest file "${manifestPath}": ${err.message}`);
  }
  manifestSha256 = sha256Hex(manifestRaw);

  let manifestDoc;
  try {
    manifestDoc = JSON.parse(manifestRaw.toString('utf8'));
  } catch (err) {
    fail(`Invalid JSON in retrieval manifest "${manifestPath}": ${err.message}`);
  }
  if (!isPlainObject(manifestDoc) || !isPlainObject(manifestDoc.outputCsv)) {
    fail(`Invalid retrieval manifest schema in "${manifestPath}": missing outputCsv metadata.`);
  }

  // Validate manifest seriesId against canonical indicator mapping (always enforced).
  const { getOfficialSeriesMapping } = await tsImport(
    '../../src/config/officialSeriesMap.ts',
    import.meta.url,
  );
  const { USD_INDICATOR_REGISTRY } = await tsImport(
    '../../src/data/usdIndicatorRegistry.ts',
    import.meta.url,
  );
  const officialMapping = getOfficialSeriesMapping(indicatorId);
  if (
    !officialMapping ||
    officialMapping.verificationStatus !== 'verified' ||
    !officialMapping.alfredVintageSupported ||
    !officialMapping.fredSeriesId
  ) {
    fail(
      `Indicator "${indicatorId}" does not have a verified ALFRED series mapping for manifest cross-checking.`,
    );
  }
  indicatorCadence = USD_INDICATOR_REGISTRY.find((r) => r.id === indicatorId)?.cadence ?? null;
  const expectedSeriesId = officialMapping.fredSeriesId.toUpperCase();
  const canonicalPublicSeriesUrl = buildCanonicalAlfredPublicSeriesUrl(expectedSeriesId);
  if (!canonicalPublicSeriesUrl) {
    fail(`Cannot derive canonical ALFRED publicSeriesUrl for seriesId "${expectedSeriesId}".`);
  }

  let expectedRawManifestSha256 = null;
  let expectedRawManifestFileName = null;
  let rawManifestPendingContentCheck = null;
  const rawSourceMeta = manifestDoc?.normalizationBinding?.sourceRetrievalManifest;
  const rawRefRel = rawSourceMeta?.relativePath;
  const rawRefClaimedFileName = rawSourceMeta?.fileName;
  if (typeof rawRefRel === 'string' && rawRefRel.length > 0 && rawRefRel.trim() === rawRefRel) {
    const rawRefCandidate = path.resolve(rawRefRel);
    const rawRefRes = resolveRealPathFailClosed(rawRefCandidate, 'Source raw retrieval manifest');
    if (!rawRefRes.ok) {
      fail(`${rawRefRes.code}: ${rawRefRes.message}`);
    }
    const resolvedRawBaseName = path.basename(rawRefRes.realPath);
    if (!RETRIEVAL_MANIFEST_FILENAME_PATTERN.test(resolvedRawBaseName)) {
      fail(
        `Source raw retrieval manifest "${rawRefRel}" must resolve to a *_retrieval_manifest.json file (resolved "${resolvedRawBaseName}").`,
      );
    }
    if (
      typeof rawRefClaimedFileName !== 'string' ||
      rawRefClaimedFileName.length === 0 ||
      resolvedRawBaseName !== rawRefClaimedFileName
    ) {
      fail(
        `Source raw retrieval manifest resolved basename mismatch: "${rawRefRel}" resolved to "${resolvedRawBaseName}", expected sourceRetrievalManifest.fileName "${String(rawRefClaimedFileName)}".`,
      );
    }
    let rawManifestFileBytes;
    try {
      rawManifestFileBytes = readFileSync(rawRefRes.realPath);
    } catch (err) {
      fail(`Cannot read source raw retrieval manifest "${rawRefRel}": ${err.message}`);
    }
    expectedRawManifestSha256 = sha256Hex(rawManifestFileBytes);
    expectedRawManifestFileName = resolvedRawBaseName;
    // Defer parsing and cross-checking until after bound manifest integrity validation
    // so missing/malformed bound fields report their own integrity errors first.
    rawManifestPendingContentCheck = { rawRefRel, rawManifestFileBytes };
  }

  const { integrityFailures, safetyFailures, normalizedSeriesId } =
    validateRetrievalManifestDocument(manifestDoc, {
      expectedSeriesId,
      expectedCsvSha256: sha256,
      expectedRawManifestSha256,
      expectedRawManifestFileName,
      requireSourceRetrievalManifestVerification: true,
      sha256Hex,
      requirePublicSeriesUrl: true,
      expectedNormalization: {
        expectedIndicatorId: indicatorId,
        expectedStartPeriod: requestedNormOptions.startPeriod,
        expectedEndPeriod: requestedNormOptions.endPeriod,
        expectedDerivedPrecisionDecimals: requestedNormOptions.derivedPrecisionDecimals,
        expectedSourceName: requestedNormOptions.sourceName,
        expectedSourceUrl: requestedNormOptions.sourceUrl,
        canonicalPublicSeriesUrl,
      },
    });

  manifestSeriesId = normalizedSeriesId || null;
  manifestNormConfigSha256 =
    typeof manifestDoc.normalizationConfigSha256 === 'string' &&
    isSha256Hex(manifestDoc.normalizationConfigSha256)
      ? manifestDoc.normalizationConfigSha256
      : null;
  csvSha256Matches =
    isSha256Hex(manifestDoc.outputCsv.sha256) &&
    manifestDoc.outputCsv.sha256.toLowerCase() === sha256.toLowerCase();
  seriesIdMatches = normalizedSeriesId === expectedSeriesId;

  // Integrity checks always enforced even when --allow-unsafe-alfred-input is supplied.
  if (integrityFailures.length > 0) {
    fail(
      `Manifest "${manifestPath}" failed integrity validation for "${inputPath}": ${integrityFailures.join('; ')}.`,
    );
  }

  // Raw retrieval manifest content verification is also an integrity check and
  // runs strictly before any --allow-unsafe-alfred-input handling.
  if (rawManifestPendingContentCheck !== null) {
    const { rawRefRel: checkedRawRefRel, rawManifestFileBytes } = rawManifestPendingContentCheck;
    const rawManifestFileText = rawManifestFileBytes.toString('utf8');
    if (rawManifestFileText.trim().length === 0) {
      fail(`Source raw retrieval manifest "${checkedRawRefRel}" is empty.`);
    }
    let parsedRawManifestDoc;
    try {
      parsedRawManifestDoc = JSON.parse(rawManifestFileText);
    } catch (err) {
      fail(
        `Source raw retrieval manifest "${checkedRawRefRel}" contains invalid JSON: ${err.message}`,
      );
    }
    const rawContentCheck = validateRawRetrievalManifestAgainstBound(
      parsedRawManifestDoc,
      manifestDoc,
      {
        expectedSeriesId,
        expectedCsvSha256: sha256,
        sha256Hex,
      },
    );
    if (!rawContentCheck.valid) {
      fail(
        `Source raw retrieval manifest "${checkedRawRefRel}" failed content/provenance verification: ${rawContentCheck.issues.join('; ')}.`,
      );
    }
  }

  manifestDocRef = manifestDoc;
  if (safetyFailures.length > 0) {
    const summary = safetyFailures.join('; ');
    if (!allowUnsafeAlfredInput) {
      fail(
        `Refusing "${inputPath}" based on retrieval manifest "${manifestPath}": ${summary}. Pass --allow-unsafe-alfred-input only for diagnostic triage.`,
      );
    }
    manifestWarnings.push(`UNSAFE_MANIFEST_OVERRIDE: ${summary}`);
  }
}

const { parseAlfredVintageCsv, normalizeAlfredVintages } = await tsImport(
  './lib/alfredNormalizer.ts',
  import.meta.url,
);
const { parseStrictNullableNumber } = await tsImport(
  '../../src/services/backtestDataLoader.ts',
  import.meta.url,
);

const csvRes = parseAlfredVintageCsv(rawCsv);
if (!csvRes.ok) {
  fail('ALFRED CSV parsing failed.', csvRes.issues);
}

// Independently cross-check actual parsed CSV observations against manifest claims.
const csvObservationCheck = analyzeAlfredCsvObservations(
  csvRes.observations,
  parseStrictNullableNumber,
);
const {
  rowCount: actualRowCount,
  usableNumericObservationCount: actualUsableNumericCount,
  missingValueCount: actualMissingCount,
  invalidValueCount: actualInvalidCount,
  dotMissingTokenCount: actualDotMissingCount,
  isEmptyDataset: actualIsEmpty,
  allValuesMissing: actualAllValuesMissing,
  hasUsableNumericObservation: actualHasUsableNumeric,
} = csvObservationCheck;

const csvSafetyFailures = [];
if (actualInvalidCount > 0) {
  const dotDetail =
    actualDotMissingCount > 0
      ? ` including ${actualDotMissingCount} raw ALFRED "." token(s) which must be normalized to empty string`
      : '';
  csvSafetyFailures.push(
    `CSV contains ${actualInvalidCount} invalid numeric value(s)${dotDetail}`,
  );
}
if (actualIsEmpty) {
  csvSafetyFailures.push('CSV contains 0 observation rows (empty dataset)');
} else if (actualAllValuesMissing) {
  csvSafetyFailures.push(
    `CSV contains ${actualRowCount} observation row(s) but 0 usable numeric observations (all values missing)`,
  );
} else if (!actualHasUsableNumeric) {
  csvSafetyFailures.push('CSV contains no usable numeric observations');
}
if (manifestDocRef) {
  if (manifestDocRef.isEmptyDataset === false && actualIsEmpty) {
    csvSafetyFailures.push('manifest claims isEmptyDataset=false but parsed CSV is empty');
  }
  if (manifestDocRef.allValuesMissing === false && actualAllValuesMissing) {
    csvSafetyFailures.push('manifest claims allValuesMissing=false but all parsed CSV values are missing');
  }
  if (manifestDocRef.hasUsableNumericObservation === true && !actualHasUsableNumeric) {
    csvSafetyFailures.push('manifest claims hasUsableNumericObservation=true but parsed CSV has 0 usable numeric observations');
  }
}
if (csvSafetyFailures.length > 0) {
  const summary = csvSafetyFailures.join('; ');
  if (!allowUnsafeAlfredInput) {
    fail(
      `Refusing "${inputPath}": ${summary}. Pass --allow-unsafe-alfred-input only for diagnostic triage.`,
    );
  }
  manifestWarnings.push(`CSV_CONTENT_SAFETY_FAILURE: ${summary}`);
}

if (manifestDocRef) {
  const countMismatches = [];
  if (isSafeNonNegativeInt(manifestDocRef.outputCsv.rowCount)) {
    if (manifestDocRef.outputCsv.rowCount !== actualRowCount) {
      countMismatches.push(
        `rowCount mismatch (manifest claims ${manifestDocRef.outputCsv.rowCount}, CSV has ${actualRowCount})`,
      );
    }
  } else if (!allowUnsafeAlfredInput) {
    countMismatches.push(
      `outputCsv.rowCount=${String(manifestDocRef.outputCsv.rowCount)} (expected required safe integer >= 0)`,
    );
  }

  if (isSafeNonNegativeInt(manifestDocRef.outputCsv.missingValueCount)) {
    if (manifestDocRef.outputCsv.missingValueCount !== actualMissingCount) {
      countMismatches.push(
        `missingValueCount mismatch (manifest claims ${manifestDocRef.outputCsv.missingValueCount}, CSV has ${actualMissingCount})`,
      );
    }
  } else if (!allowUnsafeAlfredInput) {
    countMismatches.push(
      `outputCsv.missingValueCount=${String(manifestDocRef.outputCsv.missingValueCount)} (expected required safe integer >= 0)`,
    );
  }

  if (isSafeNonNegativeInt(manifestDocRef.usableNumericObservationCount)) {
    if (manifestDocRef.usableNumericObservationCount !== actualUsableNumericCount) {
      countMismatches.push(
        `usableNumericObservationCount mismatch (manifest claims ${manifestDocRef.usableNumericObservationCount}, CSV has ${actualUsableNumericCount})`,
      );
    }
  } else if (!allowUnsafeAlfredInput) {
    countMismatches.push(
      `usableNumericObservationCount=${String(manifestDocRef.usableNumericObservationCount)} (expected required safe integer >= 0)`,
    );
  }

  if (countMismatches.length > 0) {
    if (!allowUnsafeAlfredInput) {
      fail(
        `Manifest count consistency check failed in "${manifestPath}": ${countMismatches.join('; ')}.`,
      );
    }
    manifestWarnings.push(`MANIFEST_COUNT_MISMATCH: ${countMismatches.join('; ')}`);
  }
}

const duplicateSourceIssues = findDuplicateSourceObservations(
  csvRes.observations,
  indicatorCadence,
);
if (duplicateSourceIssues.length > 0) {
  const dupSummary = `DUPLICATE_SOURCE_OBSERVATION: ${duplicateSourceIssues.join('; ')}`;
  if (!allowUnsafeAlfredInput) {
    fail(
      `Refusing "${inputPath}": ${dupSummary}. Pass --allow-unsafe-alfred-input only for diagnostic triage.`,
    );
  }
  manifestWarnings.push(dupSummary);
}

const isDiagnosticOnly =
  allowUnsafeAlfredInput || !manifestPath || manifestWarnings.length > 0;
const safeForAutomaticFirstReleaseNormalization =
  !isDiagnosticOnly &&
  Boolean(manifestPath) &&
  csvSha256Matches === true &&
  seriesIdMatches === true &&
  actualHasUsableNumeric;

if (allowUnsafeAlfredInput) {
  const reason = isPointInTimeFilename
    ? 'point-in-time snapshot filename'
    : manifestWarnings.length > 0
      ? manifestWarnings.join(' | ')
      : 'explicit diagnostic override';
  console.error(
    `[parse-alfred-local] WARNING: --allow-unsafe-alfred-input enabled (${reason}). Output is tagged diagnosticOnly=true and will be rejected by build-dataset-bundle.mjs and validate-bundle.mjs by default.`,
  );
}

const normRes = normalizeAlfredVintages({
  indicatorId,
  observations: csvRes.observations,
  sourceName: requestedNormOptions.sourceName,
  sourceUrl: requestedNormOptions.sourceUrl,
  startPeriod: requestedNormOptions.startPeriod ?? undefined,
  endPeriod: requestedNormOptions.endPeriod ?? undefined,
  derivedPrecisionDecimals: requestedNormOptions.derivedPrecisionDecimals ?? undefined,
});

if (!normRes.ok) {
  fail('ALFRED vintage normalization failed.', [...csvRes.issues, ...normRes.issues]);
}

const payload = {
  indicatorId,
  inputFile: {
    relativePath: path.relative(process.cwd(), inputPath).replaceAll('\\', '/'),
    sha256,
    fileMtimeEvidenceUtc,
    note: 'fileMtimeEvidenceUtc is supporting evidence only; not a publication or confirmed download timestamp.',
  },
  manifestVerification: {
    verified: Boolean(manifestPath) && csvSha256Matches === true && seriesIdMatches === true,
    safeForAutomaticFirstReleaseNormalization,
    diagnosticOnly: isDiagnosticOnly,
    mode: manifestMode,
    manifestPath: manifestPath ? path.relative(process.cwd(), manifestPath).replaceAll('\\', '/') : null,
    manifestSeriesId,
    manifestSha256,
    normalizationConfigSha256: manifestNormConfigSha256,
    csvSha256Matches,
    seriesIdMatches,
    allowUnsafeAlfredInputUsed: allowUnsafeAlfredInput,
    csvObservationCheck,
    warnings: manifestWarnings,
  },
  normalizationOptions: requestedNormOptions,
  releases: normRes.releases,
  issues: [...csvRes.issues, ...normRes.issues],
};

try {
  mkdirSync(path.dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
} catch (err) {
  fail(`Cannot write output file "${outputPath}": ${err.message}`);
}

console.log(
  `[parse-alfred-local] OK: normalized ${normRes.releases.length} vintage release draft(s) for ${args['indicator-id']} -> ${outputPath}`,
);
