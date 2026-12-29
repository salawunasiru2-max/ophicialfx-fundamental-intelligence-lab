#!/usr/bin/env node
/**
 * Phase 5 -> Stage 4 -> Step 4.4
 * Thin local-only Node.js ES2022 CLI wrapper for `scripts/lib/validator.ts`.
 * - Validates generated schema-v1.0 JSON/CSV bundles against the REAL existing
 *   backtest importer and optional backtest engine dry-run.
 * - Zero network requests, zero automatic downloads, zero Date.now(), zero Firestore.
 * - Enforces N2-A (orphan/duplicate sidecar entries), N2-B (null P_pre with
 *   populated pre-release bar bounds), and M5 (rejects UNSAFE_DIAGNOSTIC_ONLY
 *   provenance, safeForFirstReleaseBacktest=false, and [UNSAFE_DIAGNOSTIC_ONLY]
 *   source markers) via `scripts/lib/validator.ts` plus CLI defense-in-depth.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { tsImport } from 'tsx/esm/api';

const USAGE = `Usage:
  node local-backtest-data/scripts/validate-bundle.mjs \\
    --dataset-id <id> \\
    --json <dataset.json> \\
    --manifest <provenance_manifest.json> \\
    --evaluation-as-of <YYYY-MM-DDTHH:MM:SSZ> \\
    --generated-at <YYYY-MM-DDTHH:MM:SSZ> \\
    --output <validation_report.json> \\
    [--releases-csv <releases.csv>] \\
    [--forecasts-csv <forecasts.csv>] \\
    [--market-snapshots-csv <market_snapshots.csv>] \\
    [--allow-scheduled-anchor-fallback] \\
    [--allow-legacy-missing-provenance] \\
    [--no-strict-unit-label] \\
    [--engine-dry-run] \\
    [--engine-revision-policy <initial_release_only|latest_revision>]
`;

function fail(message) {
  console.error(`[validate-bundle] ERROR: ${message}`);
  process.exit(1);
}

let parsed;
try {
  parsed = parseArgs({
    options: {
      'dataset-id': { type: 'string' },
      json: { type: 'string' },
      manifest: { type: 'string' },
      'evaluation-as-of': { type: 'string' },
      'generated-at': { type: 'string' },
      output: { type: 'string' },
      'releases-csv': { type: 'string' },
      'forecasts-csv': { type: 'string' },
      'market-snapshots-csv': { type: 'string' },
      'allow-scheduled-anchor-fallback': { type: 'boolean', default: false },
      'allow-legacy-missing-provenance': { type: 'boolean', default: false },
      'no-strict-unit-label': { type: 'boolean', default: false },
      'engine-dry-run': { type: 'boolean', default: false },
      'engine-revision-policy': { type: 'string' },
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

for (const key of ['dataset-id', 'json', 'manifest', 'evaluation-as-of', 'generated-at', 'output']) {
  if (!args[key] || args[key].trim().length === 0) {
    fail(`Missing required argument --${key}.\n\n${USAGE}`);
  }
}

const csvPaths = [args['releases-csv'], args['forecasts-csv'], args['market-snapshots-csv']];
const suppliedCsvCount = csvPaths.filter((p) => p !== undefined).length;
if (suppliedCsvCount > 0 && suppliedCsvCount < 3) {
  fail('Pass all three CSV flags (--releases-csv, --forecasts-csv, --market-snapshots-csv) together, or omit all three.');
}

const engineRevisionPolicy = args['engine-revision-policy']?.trim() || 'initial_release_only';
if (engineRevisionPolicy !== 'initial_release_only' && engineRevisionPolicy !== 'latest_revision') {
  fail(
    `--engine-revision-policy must be "initial_release_only" or "latest_revision" (received "${engineRevisionPolicy}").`,
  );
}

let jsonString;
let provenanceManifest;
let csvBundle = null;
try {
  jsonString = readFileSync(path.resolve(args.json), 'utf8');
  provenanceManifest = JSON.parse(readFileSync(path.resolve(args.manifest), 'utf8'));
  if (suppliedCsvCount === 3) {
    csvBundle = {
      datasetId: args['dataset-id'].trim(),
      releasesCsv: readFileSync(path.resolve(args['releases-csv']), 'utf8'),
      forecastsCsv: readFileSync(path.resolve(args['forecasts-csv']), 'utf8'),
      marketSnapshotsCsv: readFileSync(path.resolve(args['market-snapshots-csv']), 'utf8'),
    };
  }
} catch (err) {
  fail(`Cannot read input bundle file: ${err.message}`);
}
if (!provenanceManifest || typeof provenanceManifest !== 'object' || Array.isArray(provenanceManifest)) {
  fail('Invalid provenance manifest JSON: expected a top-level object.');
}

const { parseStrictUtcZ } = await tsImport('./lib/fxBarNormalizer.ts', import.meta.url);
const { validateBundle } = await tsImport('./lib/validator.ts', import.meta.url);

const evalAsOfMs = parseStrictUtcZ(args['evaluation-as-of'].trim());
if (evalAsOfMs === null) {
  fail(`--evaluation-as-of must be strict UTC-Z "YYYY-MM-DDTHH:MM:SSZ" (received "${args['evaluation-as-of']}").`);
}
if (parseStrictUtcZ(args['generated-at'].trim()) === null) {
  fail(`--generated-at must be strict UTC-Z "YYYY-MM-DDTHH:MM:SSZ" (received "${args['generated-at']}").`);
}

const datasetId = args['dataset-id'].trim();
const allowLegacyMissingProvenance = Boolean(args['allow-legacy-missing-provenance']);
const result = validateBundle({
  datasetId,
  generatedAtUtc: args['generated-at'].trim(),
  evaluationAsOfUtcMs: evalAsOfMs,
  jsonString,
  csvBundle,
  provenanceManifest,
  allowScheduledAnchorFallback: args['allow-scheduled-anchor-fallback'],
  allowLegacyMissingProvenance,
  strictUnitLabelCheck: !args['no-strict-unit-label'],
  runEngineDryRun: args['engine-dry-run'],
  engineRevisionPolicy,
});

// Defense-in-depth CLI check so diagnostic-only or stripped-provenance bundles can
// never exit 0 or report PASS even if a custom/mocked validator implementation omits R13.
const REQUIRED_PROVENANCE_KEYS = [
  'releaseProvenanceStatus',
  'safeForFirstReleaseBacktest',
  'allowUnsafeDiagnosticReleasesUsed',
  'unsafeDiagnosticReleaseInputs',
];
const presentProvenanceKeys = REQUIRED_PROVENANCE_KEYS.filter((k) =>
  Object.prototype.hasOwnProperty.call(provenanceManifest, k),
);
const missingProvenanceKeys = REQUIRED_PROVENANCE_KEYS.filter(
  (k) => !Object.prototype.hasOwnProperty.call(provenanceManifest, k),
);
const allFourProvenanceAbsent = presentProvenanceKeys.length === 0;
const isLegacyModeActive = allowLegacyMissingProvenance && allFourProvenanceAbsent;

const cliProvenanceErrors = [];
if (!isLegacyModeActive) {
  if (missingProvenanceKeys.length > 0) {
    cliProvenanceErrors.push({
      severity: 'error',
      code: 'MISSING_REQUIRED_PROVENANCE_FIELDS',
      entityId: datasetId,
      message: `Manifest is missing required provenance field(s): ${missingProvenanceKeys.join(', ')}.`,
    });
  }
  if (
    Object.prototype.hasOwnProperty.call(provenanceManifest, 'releaseProvenanceStatus') &&
    provenanceManifest.releaseProvenanceStatus !== 'VERIFIED_FIRST_RELEASE'
  ) {
    cliProvenanceErrors.push({
      severity: 'error',
      code:
        provenanceManifest.releaseProvenanceStatus === 'UNSAFE_DIAGNOSTIC_ONLY'
          ? 'UNSAFE_DIAGNOSTIC_PROVENANCE'
          : 'INVALID_RELEASE_PROVENANCE_STATUS',
      entityId: datasetId,
      message: `Manifest releaseProvenanceStatus="${String(provenanceManifest.releaseProvenanceStatus)}" is not allowed for standard bundle validation.`,
    });
  }
  if (
    Object.prototype.hasOwnProperty.call(provenanceManifest, 'safeForFirstReleaseBacktest') &&
    provenanceManifest.safeForFirstReleaseBacktest !== true
  ) {
    cliProvenanceErrors.push({
      severity: 'error',
      code: 'UNSAFE_FIRST_RELEASE_BACKTEST',
      entityId: datasetId,
      message: `Manifest safeForFirstReleaseBacktest=${String(provenanceManifest.safeForFirstReleaseBacktest)} is not allowed for standard bundle validation.`,
    });
  }
  if (
    Object.prototype.hasOwnProperty.call(provenanceManifest, 'allowUnsafeDiagnosticReleasesUsed') &&
    provenanceManifest.allowUnsafeDiagnosticReleasesUsed !== false
  ) {
    cliProvenanceErrors.push({
      severity: 'error',
      code: 'UNSAFE_DIAGNOSTIC_OPT_IN_USED',
      entityId: datasetId,
      message: `Manifest allowUnsafeDiagnosticReleasesUsed=${String(provenanceManifest.allowUnsafeDiagnosticReleasesUsed)} must be false.`,
    });
  }
  if (
    Object.prototype.hasOwnProperty.call(provenanceManifest, 'unsafeDiagnosticReleaseInputs') &&
    (!Array.isArray(provenanceManifest.unsafeDiagnosticReleaseInputs) ||
      provenanceManifest.unsafeDiagnosticReleaseInputs.length > 0)
  ) {
    cliProvenanceErrors.push({
      severity: 'error',
      code: 'UNSAFE_DIAGNOSTIC_INPUTS_PRESENT',
      entityId: datasetId,
      message: 'Manifest records non-empty or invalid unsafeDiagnosticReleaseInputs.',
    });
  }
}

if (
  jsonString.includes('[UNSAFE_DIAGNOSTIC_ONLY]') ||
  (csvBundle?.releasesCsv && csvBundle.releasesCsv.includes('[UNSAFE_DIAGNOSTIC_ONLY]'))
) {
  cliProvenanceErrors.push({
    severity: 'error',
    code: 'UNSAFE_DIAGNOSTIC_RELEASE_MARKER',
    entityId: datasetId,
    message: 'Release input contains [UNSAFE_DIAGNOSTIC_ONLY] marker.',
  });
}

function upsertR13(status, details) {
  if (!Array.isArray(result.report.ruleChecks)) {
    result.report.ruleChecks = [];
  }
  const existing = result.report.ruleChecks.find(
    (c) => c.ruleId === 'R13_VERIFIED_FIRST_RELEASE_PROVENANCE',
  );
  if (existing) {
    existing.status = status;
    existing.details = details;
    delete existing.detail;
    delete existing.name;
  } else {
    result.report.ruleChecks.push({
      ruleId: 'R13_VERIFIED_FIRST_RELEASE_PROVENANCE',
      status,
      details,
    });
  }
}

const hasUnsafeDiagnosticError = cliProvenanceErrors.some(
  (e) =>
    e.code === 'UNSAFE_DIAGNOSTIC_PROVENANCE' ||
    e.code === 'UNSAFE_DIAGNOSTIC_RELEASE_MARKER',
);
const existingErrorsCount = Array.isArray(result.report.errors) ? result.report.errors.length : 0;
const validatorFailed =
  !result.ok ||
  existingErrorsCount > 0 ||
  result.report.overallStatus === 'FAIL' ||
  (Array.isArray(result.report.ruleChecks) &&
    result.report.ruleChecks.some((c) => c.status === 'FAIL'));

if (cliProvenanceErrors.length > 0) {
  if (!Array.isArray(result.report.errors)) {
    result.report.errors = [];
  }
  const existingCodes = new Set(result.report.errors.map((e) => e.code));
  for (const err of cliProvenanceErrors) {
    if (!existingCodes.has(err.code)) {
      result.report.errors.push(err);
    }
  }
  result.report.overallStatus = 'FAIL';
  result.report.safeForFirstReleaseBacktest = false;
  result.report.legacyProvenanceModeUsed = false;
  result.report.releaseProvenanceStatus =
    hasUnsafeDiagnosticError || result.report.releaseProvenanceStatus === 'UNSAFE_DIAGNOSTIC_ONLY'
      ? 'UNSAFE_DIAGNOSTIC_ONLY'
      : 'INVALID_PROVENANCE';
  result.ok = false;
  upsertR13(
    'FAIL',
    cliProvenanceErrors.map((e) => `${e.code}: ${e.message}`).join(' | '),
  );
  if (!Array.isArray(result.report.blockers)) {
    result.report.blockers = [];
  }
  if (!result.report.blockers.some((b) => /diagnostic|provenance/i.test(b))) {
    result.report.blockers.push('Diagnostic-only or unverified release provenance rejected by validate-bundle.mjs.');
  }
} else if (validatorFailed) {
  result.ok = false;
  result.report.overallStatus = 'FAIL';
  result.report.safeForFirstReleaseBacktest = false;
  result.report.legacyProvenanceModeUsed = false;
  if (result.report.releaseProvenanceStatus !== 'UNSAFE_DIAGNOSTIC_ONLY') {
    result.report.releaseProvenanceStatus = 'INVALID_PROVENANCE';
  }
  const existingR13 = Array.isArray(result.report.ruleChecks)
    ? result.report.ruleChecks.find((c) => c.ruleId === 'R13_VERIFIED_FIRST_RELEASE_PROVENANCE')
    : null;
  if (!existingR13 || existingR13.status !== 'FAIL') {
    upsertR13(
      'FAIL',
      'Overall bundle validation failed; provenance cannot be certified as VERIFIED_FIRST_RELEASE or accepted under legacy opt-in.',
    );
  }
} else if (isLegacyModeActive) {
  result.report.releaseProvenanceStatus = 'LEGACY_UNVERIFIED_PROVENANCE';
  result.report.safeForFirstReleaseBacktest = false;
  result.report.legacyProvenanceModeUsed = true;
  if (result.report.overallStatus === 'PASS') {
    result.report.overallStatus = 'PASS_WITH_WARNINGS';
  }
  upsertR13(
    'WARN',
    'Explicit legacy opt-in used for manifest missing all four provenance fields; never treated as VERIFIED_FIRST_RELEASE.',
  );
} else {
  const existingR13 = Array.isArray(result.report.ruleChecks)
    ? result.report.ruleChecks.find((c) => c.ruleId === 'R13_VERIFIED_FIRST_RELEASE_PROVENANCE')
    : null;
  const contradictions = [];
  if (
    result.report.overallStatus !== 'PASS' &&
    result.report.overallStatus !== 'PASS_WITH_WARNINGS'
  ) {
    contradictions.push(
      `overallStatus="${String(result.report.overallStatus)}" is inconsistent with non-legacy passing validation`,
    );
  }
  if (existingR13 && existingR13.status !== 'PASS') {
    contradictions.push(
      `R13_VERIFIED_FIRST_RELEASE_PROVENANCE status="${String(existingR13.status)}" must be "PASS" for non-legacy validation`,
    );
  }
  if (
    result.report.releaseProvenanceStatus !== undefined &&
    result.report.releaseProvenanceStatus !== 'VERIFIED_FIRST_RELEASE'
  ) {
    contradictions.push(
      `releaseProvenanceStatus="${String(result.report.releaseProvenanceStatus)}" must be "VERIFIED_FIRST_RELEASE" for non-legacy validation`,
    );
  }
  if (
    result.report.safeForFirstReleaseBacktest !== undefined &&
    result.report.safeForFirstReleaseBacktest !== true
  ) {
    contradictions.push(
      `safeForFirstReleaseBacktest=${String(result.report.safeForFirstReleaseBacktest)} must be true for non-legacy validation`,
    );
  }
  if (
    result.report.legacyProvenanceModeUsed !== undefined &&
    result.report.legacyProvenanceModeUsed !== false
  ) {
    contradictions.push(
      `legacyProvenanceModeUsed=${String(result.report.legacyProvenanceModeUsed)} must be false for non-legacy validation`,
    );
  }

  if (contradictions.length > 0) {
    if (!Array.isArray(result.report.errors)) {
      result.report.errors = [];
    }
    const detail = contradictions.join('; ');
    result.report.errors.push({
      severity: 'error',
      code: 'CONTRADICTORY_PROVENANCE_REPORT',
      entityId: datasetId,
      message: `Validator returned contradictory provenance state in non-legacy mode: ${detail}.`,
    });
    result.ok = false;
    result.report.overallStatus = 'FAIL';
    result.report.releaseProvenanceStatus =
      result.report.releaseProvenanceStatus === 'UNSAFE_DIAGNOSTIC_ONLY'
        ? 'UNSAFE_DIAGNOSTIC_ONLY'
        : 'INVALID_PROVENANCE';
    result.report.safeForFirstReleaseBacktest = false;
    result.report.legacyProvenanceModeUsed = false;
    upsertR13('FAIL', `CONTRADICTORY_PROVENANCE_REPORT: ${detail}`);
    if (!Array.isArray(result.report.blockers)) {
      result.report.blockers = [];
    }
    if (!result.report.blockers.some((b) => /contradictory|provenance/i.test(b))) {
      result.report.blockers.push(
        'Validator returned contradictory provenance and R13 status fields; rejected by validate-bundle.mjs.',
      );
    }
  } else {
    if (!existingR13) {
      upsertR13(
        'PASS',
        'Requires explicit VERIFIED_FIRST_RELEASE provenance, safeForFirstReleaseBacktest=true, allowUnsafeDiagnosticReleasesUsed=false, empty unsafeDiagnosticReleaseInputs, and zero [UNSAFE_DIAGNOSTIC_ONLY] markers.',
      );
    }
    if (result.report.releaseProvenanceStatus === undefined) {
      result.report.releaseProvenanceStatus = 'VERIFIED_FIRST_RELEASE';
    }
    if (result.report.safeForFirstReleaseBacktest === undefined) {
      result.report.safeForFirstReleaseBacktest = true;
    }
    if (result.report.legacyProvenanceModeUsed === undefined) {
      result.report.legacyProvenanceModeUsed = false;
    }
  }
}

const outputPath = path.resolve(args.output);
try {
  mkdirSync(path.dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, `${JSON.stringify(result.report, null, 2)}\n`, 'utf8');
} catch (err) {
  fail(`Cannot write validation report "${outputPath}": ${err.message}`);
}

const { overallStatus, counts, errors, warnings } = result.report;
console.log(
  `[validate-bundle] ${overallStatus} (releases ${counts.releases.accepted}/${counts.releases.input}, forecasts ${counts.forecasts.accepted}/${counts.forecasts.input}, snapshots ${counts.marketSnapshots.accepted}/${counts.marketSnapshots.input}, errors=${errors.length}, warnings=${warnings.length}) -> ${outputPath}`,
);
if (result.engineDryRunResult) {
  console.log(
    `[validate-bundle] engineDryRun ok=${result.engineDryRunResult.ok} revisionPolicy=${result.engineDryRunResult.revisionPolicy} evaluated=${result.engineDryRunResult.evaluatedRecords.length}`,
  );
}
if (!result.ok || errors.length > 0) {
  for (const e of errors) {
    console.error(`  - [ERROR] ${e.code} (${e.entityId ?? 'dataset'}): ${e.message}`);
  }
  if (!result.ok && errors.length === 0) {
    console.error(
      `  - [ERROR] VALIDATION_FAILED (${args['dataset-id'].trim()}): validateBundle returned ok=false with no error entries.`,
    );
  }
  process.exit(1);
}
