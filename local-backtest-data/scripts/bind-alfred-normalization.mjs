#!/usr/bin/env node
/**
 * Phase 5 -> Stage 4 -> Step 4.7.3.16
 * Dedicated local-only CLI helper that binds an explicit, operator-confirmed
 * canonical `normalizationConfig` + `normalizationConfigSha256` to a verified
 * raw ALFRED retrieval manifest WITHOUT overwriting the original raw evidence.
 *
 * - Zero network requests, zero Date.now(), zero Math.random(), zero Firestore.
 * - Never infers precision, date window, transformation, or source URL silently.
 * - Verifies indicator/series mapping against `officialSeriesMap.ts`, canonical
 *   ALFRED `publicSeriesUrl`, CSV SHA-256, observation counts, and canonical duplicates.
 * - Records `normalizationBinding` tracing back to the untouched raw fetch manifest.
 */
import { createHash } from 'node:crypto';
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  writeSync,
} from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { tsImport } from 'tsx/esm/api';
import {
  analyzeAlfredCsvObservations,
  buildCanonicalAlfredPublicSeriesUrl,
  CANONICAL_NORMALIZATION_CONFIG_KEYS,
  EXPECTED_BINDING_TOOL,
  findDuplicateSourceObservations,
  isPlainObject,
  isSafeSingleSegmentFileName,
  isValidPeriodBoundary,
  isValidStrictUtcZTimestamp,
  MODE_A_CSV_FILENAME_PATTERN,
  NORMALIZATION_BINDING_VERSION,
  NORMALIZATION_CONFIG_VERSION,
  POINT_IN_TIME_CSV_FILENAME_PATTERN,
  RETRIEVAL_MANIFEST_FILENAME_PATTERN,
  serializeCanonicalNormalizationConfig,
  validateNormalizationConfigObject,
  validatePeriodWindow,
  validateRetrievalManifestDocument,
} from './alfredManifestValidation.mjs';
import {
  assertInsideWorkspaceNoSymlinkEscape,
  resolveRealPathFailClosed,
} from './symlinkSafety.mjs';

const sha256Hex = (value) => createHash('sha256').update(value).digest('hex');

const USAGE = `Usage:
  # Option A: explicit JSON config containing exact 8 canonical keys
  node local-backtest-data/scripts/bind-alfred-normalization.mjs \\
    --manifest <raw_series_retrieval_manifest.json> \\
    --config <normalization_config.json> \\
    --output <bound_series_retrieval_manifest.json> \\
    --operator-confirmed \\
    --operator-id <operator_name> \\
    --bound-at <YYYY-MM-DDTHH:MM:SSZ> \\
    [--csv <series_vintages.csv>] \\
    [--workspace-root <dir>]

  # Option B: all explicit CLI normalization flags (none inferred silently)
  node local-backtest-data/scripts/bind-alfred-normalization.mjs \\
    --manifest <raw_series_retrieval_manifest.json> \\
    --indicator-id <usd-nfp|usd-cpi-headline|...> \\
    --series-id <PAYEMS|CPIAUCSL|...> \\
    --start-period <YYYY-MM|YYYY-Qn|YYYY-MM-DD|none> \\
    --end-period <YYYY-MM|YYYY-Qn|YYYY-MM-DD|none> \\
    --precision <0..12|none> \\
    --source-name "<name>" \\
    --source-url <https://alfred.stlouisfed.org/series?id=SERIES> \\
    --output <bound_series_retrieval_manifest.json> \\
    --operator-confirmed \\
    --operator-id <operator_name> \\
    --bound-at <YYYY-MM-DDTHH:MM:SSZ> \\
    [--csv <series_vintages.csv>] \\
    [--workspace-root <dir>]
`;

function fail(message, issues = null) {
  console.error(`[bind-alfred-normalization] ERROR: ${message}`);
  if (Array.isArray(issues) && issues.length > 0) {
    for (const issue of issues) {
      console.error(`  - [${issue.severity?.toUpperCase() ?? 'ERROR'}] ${issue.code ?? 'ISSUE'}: ${issue.message}`);
    }
  }
  process.exit(1);
}

function parseExplicitPeriod(flagName, rawValue) {
  if (typeof rawValue !== 'string' || rawValue.trim().length === 0) {
    fail(`Missing required explicit ${flagName} (use "none" for unbounded window).`);
  }
  const trimmed = rawValue.trim();
  if (trimmed === 'none' || trimmed === 'null') return null;
  if (!isValidPeriodBoundary(trimmed)) {
    fail(
      `${flagName}="${rawValue}" is invalid (expected YYYY-MM, YYYY-Qn, valid YYYY-MM-DD, or "none").`,
    );
  }
  return trimmed;
}

function parseExplicitPrecision(rawValue) {
  if (typeof rawValue !== 'string' || rawValue.trim().length === 0) {
    fail('Missing required explicit --precision (use "none" when no derived rounding applies).');
  }
  const trimmed = rawValue.trim();
  if (trimmed === 'none' || trimmed === 'null') return null;
  if (!/^\d+$/.test(trimmed)) {
    fail(`--precision must be an integer 0..12 or "none" (received "${rawValue}").`);
  }
  const num = Number(trimmed);
  if (!Number.isInteger(num) || num < 0 || num > 12) {
    fail(`--precision must be an integer 0..12 or "none" (received "${rawValue}").`);
  }
  return num;
}

let parsed;
try {
  parsed = parseArgs({
    options: {
      manifest: { type: 'string' },
      config: { type: 'string' },
      csv: { type: 'string' },
      output: { type: 'string' },
      'workspace-root': { type: 'string' },
      'indicator-id': { type: 'string' },
      'series-id': { type: 'string' },
      'start-period': { type: 'string' },
      'end-period': { type: 'string' },
      precision: { type: 'string' },
      'source-name': { type: 'string' },
      'source-url': { type: 'string' },
      'operator-confirmed': { type: 'boolean', default: false },
      'operator-id': { type: 'string' },
      'bound-at': { type: 'string' },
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

for (const key of ['manifest', 'output', 'operator-id', 'bound-at']) {
  if (!args[key] || args[key].trim().length === 0) {
    fail(`Missing required argument --${key}.\n\n${USAGE}`);
  }
}

if (args['operator-confirmed'] !== true) {
  fail('Explicit operator confirmation is required: pass --operator-confirmed.');
}

const operatorId = args['operator-id'].trim();
if (!operatorId) {
  fail('--operator-id must be a non-empty string.');
}

const boundAtUtc = args['bound-at'].trim();
if (!isValidStrictUtcZTimestamp(boundAtUtc)) {
  fail(
    `--bound-at must be a valid calendar strict UTC-Z timestamp "YYYY-MM-DDTHH:MM:SSZ" (received "${args['bound-at']}").`,
  );
}

const configFlagKeys = [
  'indicator-id',
  'series-id',
  'start-period',
  'end-period',
  'precision',
  'source-name',
  'source-url',
];
const hasConfigFile = args.config !== undefined;
const suppliedIndividualFlags = configFlagKeys.filter((k) => args[k] !== undefined);
if (hasConfigFile && suppliedIndividualFlags.length > 0) {
  fail(
    `Ambiguous configuration: do not combine --config with individual flag(s): ${suppliedIndividualFlags.map((k) => `--${k}`).join(', ')}.`,
  );
}
if (!hasConfigFile && suppliedIndividualFlags.length < configFlagKeys.length) {
  const missing = configFlagKeys.filter((k) => args[k] === undefined);
  fail(
    `Incomplete explicit normalization configuration. Supply --config <json> or ALL flags. Missing: ${missing.map((k) => `--${k}`).join(', ')}.`,
  );
}

const workspaceRoot = args['workspace-root'] ? path.resolve(args['workspace-root'].trim()) : null;
const manifestPath = path.resolve(args.manifest.trim());
const outputPath = path.resolve(args.output.trim());

if (workspaceRoot) {
  const mWsRes = assertInsideWorkspaceNoSymlinkEscape(manifestPath, workspaceRoot, 'Input --manifest');
  if (!mWsRes.ok) fail(`${mWsRes.code}: ${mWsRes.message}`);
  const oWsRes = assertInsideWorkspaceNoSymlinkEscape(outputPath, workspaceRoot, 'Output --output');
  if (!oWsRes.ok) fail(`${oWsRes.code}: ${oWsRes.message}`);
}

const manifestRealRes = resolveRealPathFailClosed(manifestPath, 'Raw retrieval manifest');
if (!manifestRealRes.ok) {
  fail(`${manifestRealRes.code}: ${manifestRealRes.message}`);
}
const realManifestPath = manifestRealRes.realPath;

if (
  !RETRIEVAL_MANIFEST_FILENAME_PATTERN.test(path.basename(manifestPath)) ||
  !RETRIEVAL_MANIFEST_FILENAME_PATTERN.test(path.basename(realManifestPath))
) {
  fail(`Input --manifest "${manifestPath}" must resolve to a *_retrieval_manifest.json file.`);
}
if (!RETRIEVAL_MANIFEST_FILENAME_PATTERN.test(path.basename(outputPath))) {
  fail(`Output --output "${outputPath}" must end with "_retrieval_manifest.json".`);
}
if (outputPath === manifestPath || outputPath === realManifestPath) {
  fail('Refusing to overwrite the original raw retrieval manifest. Write the bound manifest to a distinct --output path.');
}
if (existsSync(outputPath)) {
  let st = null;
  try {
    st = lstatSync(outputPath);
  } catch (err) {
    fail(`Cannot inspect output path "${outputPath}": ${err.message}`);
  }
  if (st.isSymbolicLink()) {
    fail(`Refusing to write to symlink output path "${outputPath}".`);
  }
  fail(
    `Refusing to overwrite existing output file "${outputPath}". Supply a new --output path to preserve prior evidence.`,
  );
} else {
  // Also catch a dangling symlink at outputPath.
  try {
    const st = lstatSync(outputPath);
    if (st.isSymbolicLink()) {
      fail(`Refusing to write to dangling symlink output path "${outputPath}".`);
    }
  } catch (err) {
    if (!err || err.code !== 'ENOENT') {
      fail(`Cannot inspect output path "${outputPath}": ${err?.message ?? String(err)}`);
    }
  }
}

let rawManifestBytes;
try {
  rawManifestBytes = readFileSync(realManifestPath);
} catch (err) {
  fail(`Cannot read raw retrieval manifest "${manifestPath}": ${err.message}`);
}
const rawManifestSha256 = sha256Hex(rawManifestBytes);

let rawManifestDoc;
try {
  rawManifestDoc = JSON.parse(rawManifestBytes.toString('utf8'));
} catch (err) {
  fail(`Invalid JSON in raw retrieval manifest "${manifestPath}": ${err.message}`);
}
if (!isPlainObject(rawManifestDoc) || !isPlainObject(rawManifestDoc.outputCsv)) {
  fail('Invalid raw retrieval manifest schema: expected object root with outputCsv object.');
}
for (const alreadyBoundKey of [
  'normalizationConfig',
  'normalizationConfigSha256',
  'normalizationBinding',
]) {
  if (Object.prototype.hasOwnProperty.call(rawManifestDoc, alreadyBoundKey)) {
    fail(
      `Input manifest already contains "${alreadyBoundKey}". Bind only from an untouched raw retrieval manifest to preserve original fetch traceability.`,
    );
  }
}

let candidateConfig;
if (hasConfigFile) {
  const cfgPath = path.resolve(args.config.trim());
  if (workspaceRoot) {
    const cWsRes = assertInsideWorkspaceNoSymlinkEscape(cfgPath, workspaceRoot, 'Input --config');
    if (!cWsRes.ok) fail(`${cWsRes.code}: ${cWsRes.message}`);
  }
  const cfgRealRes = resolveRealPathFailClosed(cfgPath, 'Normalization --config');
  if (!cfgRealRes.ok) {
    fail(`${cfgRealRes.code}: ${cfgRealRes.message}`);
  }
  let parsedCfg;
  try {
    parsedCfg = JSON.parse(readFileSync(cfgRealRes.realPath, 'utf8'));
  } catch (err) {
    fail(`Invalid JSON in --config "${cfgPath}": ${err.message}`);
  }
  if (!isPlainObject(parsedCfg)) {
    fail('--config must contain a plain JSON object with exact canonical keys.');
  }
  candidateConfig = parsedCfg;
} else {
  candidateConfig = {
    version: NORMALIZATION_CONFIG_VERSION,
    indicatorId: args['indicator-id'].trim(),
    seriesId: args['series-id'].trim(),
    startPeriod: parseExplicitPeriod('--start-period', args['start-period']),
    endPeriod: parseExplicitPeriod('--end-period', args['end-period']),
    derivedPrecisionDecimals: parseExplicitPrecision(args.precision),
    sourceName: args['source-name'].trim(),
    sourceUrl: args['source-url'].trim(),
  };
}

// Enforce exact key set on supplied config object before mapping checks.
if (!isPlainObject(candidateConfig)) {
  fail('Supplied normalization configuration must be a plain object.');
}
const missingCfgKeys = CANONICAL_NORMALIZATION_CONFIG_KEYS.filter(
  (k) => !Object.prototype.hasOwnProperty.call(candidateConfig, k),
);
const extraCfgKeys = Object.keys(candidateConfig).filter(
  (k) => !CANONICAL_NORMALIZATION_CONFIG_KEYS.includes(k),
);
if (missingCfgKeys.length > 0 || extraCfgKeys.length > 0) {
  const details = [];
  if (missingCfgKeys.length > 0) details.push(`missing key(s): ${missingCfgKeys.join(', ')}`);
  if (extraCfgKeys.length > 0) details.push(`unexpected extra key(s): ${extraCfgKeys.join(', ')}`);
  fail(`Invalid normalization configuration keys (${details.join('; ')}).`);
}

const periodWindowCheck = validatePeriodWindow(candidateConfig.startPeriod, candidateConfig.endPeriod);
if (!periodWindowCheck.valid) {
  fail(`Invalid normalization period window: ${periodWindowCheck.issues.join('; ')}.`);
}

const { getOfficialSeriesMapping } = await tsImport(
  '../../src/config/officialSeriesMap.ts',
  import.meta.url,
);
const { USD_INDICATOR_REGISTRY } = await tsImport(
  '../../src/data/usdIndicatorRegistry.ts',
  import.meta.url,
);
const { parseAlfredVintageCsv } = await tsImport(
  './lib/alfredNormalizer.ts',
  import.meta.url,
);
const { parseStrictNullableNumber } = await tsImport(
  '../../src/services/backtestDataLoader.ts',
  import.meta.url,
);

const indicatorId =
  typeof candidateConfig.indicatorId === 'string' ? candidateConfig.indicatorId.trim() : '';
const officialMapping = indicatorId ? getOfficialSeriesMapping(indicatorId) : null;
if (
  !officialMapping ||
  officialMapping.verificationStatus !== 'verified' ||
  !officialMapping.alfredVintageSupported ||
  !officialMapping.fredSeriesId
) {
  fail(
    `Indicator "${String(candidateConfig.indicatorId)}" does not have a verified ALFRED-supported mapping in officialSeriesMap.ts.`,
  );
}

const expectedSeriesId = officialMapping.fredSeriesId.toUpperCase();
const canonicalPublicSeriesUrl = buildCanonicalAlfredPublicSeriesUrl(expectedSeriesId);
if (!canonicalPublicSeriesUrl) {
  fail(`Cannot derive canonical ALFRED URL for seriesId "${expectedSeriesId}".`);
}

const normCfgCheck = validateNormalizationConfigObject(candidateConfig, {
  expectedIndicatorId: indicatorId,
  expectedSeriesId,
  canonicalPublicSeriesUrl,
  publicSeriesUrl: rawManifestDoc.publicSeriesUrl,
});
if (!normCfgCheck.valid) {
  fail(`Normalization configuration rejected: ${normCfgCheck.issues.join('; ')}.`);
}

// Validate raw retrieval manifest (strictly enforcing all Mode A, clean status, counts, and canonical publicSeriesUrl).
const rawManifestVal = validateRetrievalManifestDocument(rawManifestDoc, {
  expectedSeriesId,
  sha256Hex,
  requireNormalizationConfig: false,
  requirePublicSeriesUrl: true,
});
if (rawManifestVal.integrityFailures.length > 0 || rawManifestVal.safetyFailures.length > 0) {
  const allFailures = [...rawManifestVal.integrityFailures, ...rawManifestVal.safetyFailures];
  fail(`Raw retrieval manifest is not eligible for verified binding: ${allFailures.join('; ')}.`);
}

// Resolve and verify the referenced source CSV on disk.
const manifestCsvFileName = rawManifestDoc.outputCsv.fileName;
if (!isSafeSingleSegmentFileName(manifestCsvFileName)) {
  fail(
    `Raw retrieval manifest must specify a safe single-segment outputCsv.fileName (received "${String(manifestCsvFileName)}").`,
  );
}
if (POINT_IN_TIME_CSV_FILENAME_PATTERN.test(manifestCsvFileName)) {
  fail(
    `Refusing Mode B outputCsv.fileName "${manifestCsvFileName}": point-in-time snapshots cannot be bound for first-release normalization.`,
  );
}
if (!MODE_A_CSV_FILENAME_PATTERN.test(manifestCsvFileName)) {
  fail(
    `Raw retrieval manifest outputCsv.fileName "${manifestCsvFileName}" does not match required Mode A "<SERIES>_vintages.csv" filename convention.`,
  );
}

const csvPath = args.csv
  ? path.resolve(args.csv.trim())
  : path.join(path.dirname(realManifestPath), manifestCsvFileName);
if (workspaceRoot) {
  const csvWsRes = assertInsideWorkspaceNoSymlinkEscape(csvPath, workspaceRoot, 'Source CSV');
  if (!csvWsRes.ok) fail(`${csvWsRes.code}: ${csvWsRes.message}`);
}
const csvRealRes = resolveRealPathFailClosed(csvPath, 'Source CSV');
if (!csvRealRes.ok) {
  fail(`${csvRealRes.code}: ${csvRealRes.message}`);
}
const realCsvPath = csvRealRes.realPath;
if (
  POINT_IN_TIME_CSV_FILENAME_PATTERN.test(path.basename(csvPath)) ||
  POINT_IN_TIME_CSV_FILENAME_PATTERN.test(path.basename(realCsvPath))
) {
  fail(`Refusing Mode B source CSV "${csvPath}".`);
}
if (path.basename(realCsvPath) !== manifestCsvFileName) {
  fail(
    `Source CSV filename "${path.basename(realCsvPath)}" does not match manifest outputCsv.fileName "${manifestCsvFileName}".`,
  );
}

let rawCsvBytes;
try {
  rawCsvBytes = readFileSync(realCsvPath);
} catch (err) {
  fail(`Cannot read source CSV "${csvPath}": ${err.message}`);
}
const actualCsvSha256 = sha256Hex(rawCsvBytes);
if (actualCsvSha256.toLowerCase() !== rawManifestDoc.outputCsv.sha256.toLowerCase()) {
  fail(
    `Source CSV SHA-256 mismatch (manifest expects ${rawManifestDoc.outputCsv.sha256}, actual ${actualCsvSha256}).`,
  );
}

const csvRes = parseAlfredVintageCsv(rawCsvBytes.toString('utf8'));
if (!csvRes.ok) {
  fail('Source CSV parsing failed.', csvRes.issues);
}
const csvCheck = analyzeAlfredCsvObservations(csvRes.observations, parseStrictNullableNumber);
if (csvCheck.isEmptyDataset || csvCheck.allValuesMissing || !csvCheck.hasUsableNumericObservation) {
  fail('Source CSV contains empty or all-missing observations and cannot be bound for first-release use.');
}
if (csvCheck.invalidValueCount !== 0 || csvCheck.dotMissingTokenCount !== 0) {
  fail(
    `Source CSV contains invalid numeric value(s) (invalidValueCount=${csvCheck.invalidValueCount}, dotMissingTokenCount=${csvCheck.dotMissingTokenCount}).`,
  );
}
if (
  csvCheck.rowCount !== rawManifestDoc.outputCsv.rowCount ||
  csvCheck.missingValueCount !== rawManifestDoc.outputCsv.missingValueCount ||
  csvCheck.usableNumericObservationCount !== rawManifestDoc.usableNumericObservationCount
) {
  fail(
    `Source CSV observation counts do not match raw manifest (CSV row=${csvCheck.rowCount}, usable=${csvCheck.usableNumericObservationCount}, missing=${csvCheck.missingValueCount}; manifest row=${rawManifestDoc.outputCsv.rowCount}, usable=${rawManifestDoc.usableNumericObservationCount}, missing=${rawManifestDoc.outputCsv.missingValueCount}).`,
  );
}

const indicatorCadence = USD_INDICATOR_REGISTRY.find((r) => r.id === indicatorId)?.cadence ?? null;
const duplicateIssues = findDuplicateSourceObservations(csvRes.observations, indicatorCadence);
if (duplicateIssues.length > 0) {
  fail(`Source CSV contains canonical duplicate observation(s): ${duplicateIssues.join('; ')}.`);
}

// Build canonical config with exact key ordering and deterministic SHA-256.
const canonicalConfig = {
  version: NORMALIZATION_CONFIG_VERSION,
  indicatorId: candidateConfig.indicatorId,
  seriesId: candidateConfig.seriesId,
  startPeriod: candidateConfig.startPeriod,
  endPeriod: candidateConfig.endPeriod,
  derivedPrecisionDecimals: candidateConfig.derivedPrecisionDecimals,
  sourceName: candidateConfig.sourceName,
  sourceUrl: candidateConfig.sourceUrl,
};
const normalizationConfigSha256 = sha256Hex(serializeCanonicalNormalizationConfig(canonicalConfig));

const boundManifest = {
  ...rawManifestDoc,
  normalizationConfig: canonicalConfig,
  normalizationConfigSha256,
  normalizationBinding: {
    bindingVersion: NORMALIZATION_BINDING_VERSION,
    boundByTool: EXPECTED_BINDING_TOOL,
    operatorConfirmed: true,
    operatorId,
    boundAtUtc,
    sourceRetrievalManifest: {
      fileName: path.basename(realManifestPath),
      relativePath: path.relative(process.cwd(), realManifestPath).replaceAll('\\', '/'),
      sha256: rawManifestSha256,
    },
    sourceCsv: {
      fileName: manifestCsvFileName,
      sha256: actualCsvSha256,
    },
    canonicalPublicSeriesUrl,
    officialIndicatorId: officialMapping.indicatorId,
    officialSeriesId: expectedSeriesId,
    officialObservationTransform: officialMapping.observationTransform,
    normalizationConfigSha256,
  },
};

try {
  mkdirSync(path.dirname(outputPath), { recursive: true });
  // Exclusive write (`wx`) guarantees we never clobber an existing file or follow a pre-planted symlink.
  const fd = openSync(outputPath, 'wx');
  try {
    writeSync(fd, `${JSON.stringify(boundManifest, null, 2)}\n`, 0, 'utf8');
  } finally {
    closeSync(fd);
  }
} catch (err) {
  fail(`Cannot write bound manifest "${outputPath}": ${err.message}`);
}

console.log(
  `[bind-alfred-normalization] OK: bound ${indicatorId} (${expectedSeriesId}, precision=${String(canonicalConfig.derivedPrecisionDecimals)}, configSha256=${normalizationConfigSha256}) -> ${outputPath}`,
);
