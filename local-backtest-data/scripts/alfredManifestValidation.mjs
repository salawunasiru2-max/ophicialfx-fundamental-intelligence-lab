/**
 * Shared pure validation helpers for ALFRED retrieval manifests and CSV observation checks.
 * Used identically by `parse-alfred-local.mjs` and `build-dataset-bundle.mjs` so provenance
 * rules cannot drift between ingestion and bundle assembly.
 *
 * - Zero Node fs/network imports, zero Date.now(), zero Math.random(), zero Firestore.
 */

export const ALLOWED_VINTAGE_SNAPSHOT_MODES = new Set([
  'interval_expanded_from_output_type_1',
]);

export const ALLOWED_SNAPSHOT_SEMANTICS = new Set([
  'interval_expanded_history',
]);

export const ALLOWED_MANIFEST_DISCOVERY_MODES = new Set([
  'explicit',
  'auto_discovered',
  'auto_discovered_by_sha256',
]);

export const NORMALIZATION_CONFIG_VERSION = '1.0';

export const CANONICAL_NORMALIZATION_CONFIG_KEYS = [
  'version',
  'indicatorId',
  'seriesId',
  'startPeriod',
  'endPeriod',
  'derivedPrecisionDecimals',
  'sourceName',
  'sourceUrl',
];

export const DRAFT_NORMALIZATION_OPTIONS_KEYS = [
  'startPeriod',
  'endPeriod',
  'derivedPrecisionDecimals',
  'sourceName',
  'sourceUrl',
];

const CANONICAL_NORMALIZATION_CONFIG_KEY_SET = new Set(CANONICAL_NORMALIZATION_CONFIG_KEYS);
const DRAFT_NORMALIZATION_OPTIONS_KEY_SET = new Set(DRAFT_NORMALIZATION_OPTIONS_KEYS);

const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const MONTH_PERIOD_PATTERN = /^(\d{4})-(0[1-9]|1[0-2])$/;
const QUARTER_PERIOD_PATTERN = /^(\d{4})-Q([1-4])$/;

export const RETRIEVAL_MANIFEST_FILENAME_PATTERN = /_retrieval_manifest\.json$/i;
export const MODE_A_CSV_FILENAME_PATTERN = /^[A-Za-z0-9_-]+_vintages\.csv$/i;
export const POINT_IN_TIME_CSV_FILENAME_PATTERN = /_point_in_time_snapshots\.csv$/i;
export const SHA256_HEX_PATTERN = /^[a-f0-9]{64}$/i;
export const ALFRED_SERIES_ID_PATTERN = /^[A-Z0-9_-]+$/;
export const NORMALIZATION_BINDING_VERSION = '1.0';
export const EXPECTED_BINDING_TOOL = 'bind-alfred-normalization.mjs';
export const STRICT_UTC_Z_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

export const SOURCE_RETRIEVAL_MANIFEST_KEYS = ['fileName', 'relativePath', 'sha256'];
export const SOURCE_CSV_BINDING_KEYS = ['fileName', 'sha256'];

export const NORMALIZATION_BINDING_REQUIRED_KEYS = [
  'bindingVersion',
  'boundByTool',
  'operatorConfirmed',
  'operatorId',
  'boundAtUtc',
  'sourceRetrievalManifest',
  'sourceCsv',
  'canonicalPublicSeriesUrl',
  'officialIndicatorId',
  'officialSeriesId',
  'officialObservationTransform',
  'normalizationConfigSha256',
];
const NORMALIZATION_BINDING_KEY_SET = new Set(NORMALIZATION_BINDING_REQUIRED_KEYS);

/**
 * Returns the canonical ALFRED public series URL for a verified FRED/ALFRED series ID.
 */
export function buildCanonicalAlfredPublicSeriesUrl(seriesId) {
  const normalized = typeof seriesId === 'string' ? seriesId.trim().toUpperCase() : '';
  if (!normalized || !ALFRED_SERIES_ID_PATTERN.test(normalized)) return null;
  return `https://alfred.stlouisfed.org/series?id=${normalized}`;
}

/**
 * Extracts the basename of a filename using pure string operations (supports / and \).
 */
function pureBasename(value) {
  const parts = value.split(/[\\/]/);
  return parts[parts.length - 1] ?? '';
}

/**
 * Returns true if `fileName` is a safe single-segment filename without traversal or separators.
 */
export function isSafeSingleSegmentFileName(fileName) {
  if (typeof fileName !== 'string') return false;
  const trimmed = fileName.trim();
  if (!trimmed || trimmed !== fileName) return false;
  if (trimmed === '.' || trimmed === '..') return false;
  if (trimmed.startsWith('/') || trimmed.startsWith('\\') || /^[A-Za-z]:/.test(trimmed)) return false;
  if (trimmed.includes('/') || trimmed.includes('\\') || trimmed.includes('\0')) return false;
  return true;
}

/**
 * Validates strict UTC-Z timestamp format AND calendar round-trip validity
 * (rejects impossible dates such as `2024-02-30T00:00:00Z`).
 */
export function isValidStrictUtcZTimestamp(value) {
  if (typeof value !== 'string' || value.trim() !== value) return false;
  if (!STRICT_UTC_Z_PATTERN.test(value)) return false;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return false;
  return new Date(ms).toISOString().replace('.000Z', 'Z') === value;
}

/**
 * Classifies a valid period boundary string into `'month' | 'quarter' | 'day' | 'unknown'`.
 */
export function getPeriodBoundaryKind(value) {
  if (typeof value !== 'string') return 'unknown';
  if (MONTH_PERIOD_PATTERN.test(value)) return 'month';
  if (QUARTER_PERIOD_PATTERN.test(value)) return 'quarter';
  if (isValidIsoCalendarDate(value)) return 'day';
  return 'unknown';
}

/**
 * Validates an optional normalization period boundary (`YYYY-MM`, `YYYY-Qn`, or valid `YYYY-MM-DD`).
 */
export function isValidPeriodBoundary(value) {
  if (value === null) return true;
  if (typeof value !== 'string' || value.length === 0 || value.trim() !== value) return false;
  if (MONTH_PERIOD_PATTERN.test(value)) return true;
  if (QUARTER_PERIOD_PATTERN.test(value)) return true;
  return isValidIsoCalendarDate(value);
}

/**
 * Validates a `startPeriod` / `endPeriod` window:
 * - Both must be valid boundaries (or `null` for unbounded).
 * - When both are non-null, they must share the same canonical period kind
 *   (no mixed monthly-to-daily, quarterly-to-monthly, etc.) and `startPeriod <= endPeriod`.
 */
export function validatePeriodWindow(startPeriod, endPeriod) {
  const issues = [];
  if (!isValidPeriodBoundary(startPeriod)) {
    issues.push(`startPeriod invalid (${String(startPeriod)})`);
  }
  if (!isValidPeriodBoundary(endPeriod)) {
    issues.push(`endPeriod invalid (${String(endPeriod)})`);
  }
  if (
    issues.length === 0 &&
    startPeriod !== null &&
    endPeriod !== null &&
    typeof startPeriod === 'string' &&
    typeof endPeriod === 'string'
  ) {
    const startKind = getPeriodBoundaryKind(startPeriod);
    const endKind = getPeriodBoundaryKind(endPeriod);
    if (startKind === 'unknown' || endKind === 'unknown') {
      issues.push(
        `invalid normalization period kind (startPeriod="${startPeriod}" kind=${startKind}, endPeriod="${endPeriod}" kind=${endKind})`,
      );
    } else if (startKind !== endKind) {
      issues.push(
        `mixed-format normalization period window rejected (startPeriod="${startPeriod}" is ${startKind}, endPeriod="${endPeriod}" is ${endKind})`,
      );
    } else if (startPeriod > endPeriod) {
      issues.push(
        `inverted normalization period window (startPeriod="${startPeriod}" is after endPeriod="${endPeriod}")`,
      );
    }
  }
  return { valid: issues.length === 0, issues };
}

/**
 * Validates a `normalizationBinding` provenance block produced by `bind-alfred-normalization.mjs`.
 *
 * NOTE: `operatorId` is recorded strictly as a non-empty audit label, NOT cryptographic
 * identity verification. When `expected.requireSourceRetrievalManifestVerification === true`,
 * callers MUST supply on-disk `expected.sourceRetrievalManifestSha256` and
 * `expected.sourceRetrievalManifestResolvedFileName` computed from the physically resolved
 * raw retrieval manifest file; missing or mismatched values fail closed.
 */
export function validateNormalizationBindingObject(binding, expected = {}) {
  const issues = [];
  if (!isPlainObject(binding)) {
    return { valid: false, issues: ['invalid normalizationBinding (expected plain object)'] };
  }
  const missingKeys = NORMALIZATION_BINDING_REQUIRED_KEYS.filter(
    (k) => !Object.prototype.hasOwnProperty.call(binding, k),
  );
  const extraKeys = Object.keys(binding).filter((k) => !NORMALIZATION_BINDING_KEY_SET.has(k));
  if (missingKeys.length > 0) {
    issues.push(`normalizationBinding missing required field(s): ${missingKeys.join(', ')}`);
  }
  if (extraKeys.length > 0) {
    issues.push(`normalizationBinding contains unexpected extra field(s): ${extraKeys.join(', ')}`);
  }
  if (binding.bindingVersion !== NORMALIZATION_BINDING_VERSION) {
    issues.push(
      `normalizationBinding.bindingVersion=${String(binding.bindingVersion)} (expected "${NORMALIZATION_BINDING_VERSION}")`,
    );
  }
  if (binding.boundByTool !== EXPECTED_BINDING_TOOL) {
    issues.push(
      `normalizationBinding.boundByTool=${String(binding.boundByTool)} (expected exact "${EXPECTED_BINDING_TOOL}")`,
    );
  }
  if (binding.operatorConfirmed !== true) {
    issues.push(`normalizationBinding.operatorConfirmed=${String(binding.operatorConfirmed)} (must be true)`);
  }
  if (
    typeof binding.operatorId !== 'string' ||
    binding.operatorId.length === 0 ||
    binding.operatorId.trim() !== binding.operatorId
  ) {
    issues.push(`normalizationBinding.operatorId invalid (${String(binding.operatorId)})`);
  }
  if (!isValidStrictUtcZTimestamp(binding.boundAtUtc)) {
    issues.push(
      `normalizationBinding.boundAtUtc invalid (${String(binding.boundAtUtc)}; must be valid calendar UTC-Z "YYYY-MM-DDTHH:MM:SSZ")`,
    );
  }
  if (!isPlainObject(binding.sourceRetrievalManifest)) {
    issues.push('normalizationBinding.sourceRetrievalManifest must be an object');
  } else {
    const sm = binding.sourceRetrievalManifest;
    const smMissing = SOURCE_RETRIEVAL_MANIFEST_KEYS.filter(
      (k) => !Object.prototype.hasOwnProperty.call(sm, k),
    );
    const smExtra = Object.keys(sm).filter((k) => !SOURCE_RETRIEVAL_MANIFEST_KEYS.includes(k));
    if (smMissing.length > 0) {
      issues.push(
        `normalizationBinding.sourceRetrievalManifest missing field(s): ${smMissing.join(', ')}`,
      );
    }
    if (smExtra.length > 0) {
      issues.push(
        `normalizationBinding.sourceRetrievalManifest contains unexpected field(s): ${smExtra.join(', ')}`,
      );
    }
    if (
      !isSafeSingleSegmentFileName(sm.fileName) ||
      !RETRIEVAL_MANIFEST_FILENAME_PATTERN.test(sm.fileName)
    ) {
      issues.push(
        `normalizationBinding.sourceRetrievalManifest.fileName invalid (${String(sm.fileName)})`,
      );
    } else if (
      typeof expected.sourceRetrievalManifestResolvedFileName === 'string' &&
      expected.sourceRetrievalManifestResolvedFileName.length > 0 &&
      sm.fileName !== expected.sourceRetrievalManifestResolvedFileName
    ) {
      issues.push(
        `normalizationBinding.sourceRetrievalManifest.fileName ("${sm.fileName}") does not match resolved raw retrieval manifest basename ("${expected.sourceRetrievalManifestResolvedFileName}")`,
      );
    } else if (
      expected.requireSourceRetrievalManifestVerification === true &&
      (typeof expected.sourceRetrievalManifestResolvedFileName !== 'string' ||
        expected.sourceRetrievalManifestResolvedFileName.length === 0)
    ) {
      issues.push(
        'normalizationBinding.sourceRetrievalManifest resolved physical filename is required for verification',
      );
    }
    if (
      typeof sm.relativePath !== 'string' ||
      sm.relativePath.length === 0 ||
      sm.relativePath.trim() !== sm.relativePath ||
      sm.relativePath.includes('\0')
    ) {
      issues.push(
        `normalizationBinding.sourceRetrievalManifest.relativePath invalid (${String(sm.relativePath)})`,
      );
    }
    if (typeof sm.sha256 !== 'string' || sm.sha256.trim() !== sm.sha256 || !isSha256Hex(sm.sha256)) {
      issues.push(
        `normalizationBinding.sourceRetrievalManifest.sha256 invalid format (${String(sm.sha256)}; expected 64-char hex digest)`,
      );
    } else if (isSha256Hex(expected.sourceRetrievalManifestSha256)) {
      if (sm.sha256.toLowerCase() !== expected.sourceRetrievalManifestSha256.toLowerCase()) {
        issues.push(
          `normalizationBinding.sourceRetrievalManifest.sha256 (${sm.sha256}) does not match raw retrieval manifest file hash (${expected.sourceRetrievalManifestSha256})`,
        );
      }
    } else if (expected.requireSourceRetrievalManifestVerification === true) {
      issues.push(
        'normalizationBinding.sourceRetrievalManifest SHA-256 could not be verified on disk (missing raw retrieval manifest hash)',
      );
    }
  }
  if (!isPlainObject(binding.sourceCsv)) {
    issues.push('normalizationBinding.sourceCsv must be an object');
  } else {
    const sc = binding.sourceCsv;
    const scMissing = SOURCE_CSV_BINDING_KEYS.filter(
      (k) => !Object.prototype.hasOwnProperty.call(sc, k),
    );
    const scExtra = Object.keys(sc).filter((k) => !SOURCE_CSV_BINDING_KEYS.includes(k));
    if (scMissing.length > 0) {
      issues.push(`normalizationBinding.sourceCsv missing field(s): ${scMissing.join(', ')}`);
    }
    if (scExtra.length > 0) {
      issues.push(`normalizationBinding.sourceCsv contains unexpected field(s): ${scExtra.join(', ')}`);
    }
    if (!isSafeSingleSegmentFileName(sc.fileName)) {
      issues.push(`normalizationBinding.sourceCsv.fileName invalid (${String(sc.fileName)})`);
    } else if (POINT_IN_TIME_CSV_FILENAME_PATTERN.test(sc.fileName)) {
      issues.push(
        `normalizationBinding.sourceCsv.fileName "${sc.fileName}" is a Mode B point-in-time snapshot filename`,
      );
    } else if (!MODE_A_CSV_FILENAME_PATTERN.test(sc.fileName)) {
      issues.push(
        `normalizationBinding.sourceCsv.fileName "${sc.fileName}" does not match Mode A "<SERIES>_vintages.csv" convention`,
      );
    }
    if (typeof sc.sha256 !== 'string' || sc.sha256.trim() !== sc.sha256 || !isSha256Hex(sc.sha256)) {
      issues.push(
        `normalizationBinding.sourceCsv.sha256 invalid format (${String(sc.sha256)}; expected 64-char hex digest)`,
      );
    } else if (
      isSha256Hex(expected.csvSha256) &&
      sc.sha256.toLowerCase() !== expected.csvSha256.toLowerCase()
    ) {
      issues.push(
        `normalizationBinding.sourceCsv.sha256 (${sc.sha256}) does not match outputCsv.sha256 (${expected.csvSha256})`,
      );
    }
    if (
      typeof expected.csvFileName === 'string' &&
      expected.csvFileName.length > 0 &&
      sc.fileName !== expected.csvFileName
    ) {
      issues.push(
        `normalizationBinding.sourceCsv.fileName ("${String(sc.fileName)}") does not match outputCsv.fileName ("${expected.csvFileName}")`,
      );
    }
  }
  if (
    typeof binding.canonicalPublicSeriesUrl !== 'string' ||
    binding.canonicalPublicSeriesUrl.trim() !== binding.canonicalPublicSeriesUrl ||
    binding.canonicalPublicSeriesUrl.length === 0
  ) {
    issues.push(
      `normalizationBinding.canonicalPublicSeriesUrl invalid (${String(binding.canonicalPublicSeriesUrl)})`,
    );
  } else if (
    expected.canonicalPublicSeriesUrl &&
    binding.canonicalPublicSeriesUrl !== expected.canonicalPublicSeriesUrl
  ) {
    issues.push(
      `normalizationBinding.canonicalPublicSeriesUrl mismatch (binding="${String(binding.canonicalPublicSeriesUrl)}", expected="${expected.canonicalPublicSeriesUrl}")`,
    );
  }
  if (
    typeof binding.officialIndicatorId !== 'string' ||
    binding.officialIndicatorId.length === 0 ||
    binding.officialIndicatorId.trim() !== binding.officialIndicatorId
  ) {
    issues.push(
      `normalizationBinding.officialIndicatorId invalid (${String(binding.officialIndicatorId)})`,
    );
  } else if (expected.indicatorId && binding.officialIndicatorId !== expected.indicatorId) {
    issues.push(
      `normalizationBinding.officialIndicatorId mismatch (binding="${String(binding.officialIndicatorId)}", expected="${expected.indicatorId}")`,
    );
  }
  if (
    typeof binding.officialSeriesId !== 'string' ||
    binding.officialSeriesId.length === 0 ||
    binding.officialSeriesId.trim() !== binding.officialSeriesId
  ) {
    issues.push(
      `normalizationBinding.officialSeriesId invalid (${String(binding.officialSeriesId)})`,
    );
  } else if (expected.seriesId && binding.officialSeriesId !== expected.seriesId) {
    issues.push(
      `normalizationBinding.officialSeriesId mismatch (binding="${String(binding.officialSeriesId)}", expected="${expected.seriesId}")`,
    );
  }
  if (
    typeof binding.officialObservationTransform !== 'string' ||
    binding.officialObservationTransform.length === 0 ||
    binding.officialObservationTransform.trim() !== binding.officialObservationTransform
  ) {
    issues.push(
      `normalizationBinding.officialObservationTransform invalid (${String(binding.officialObservationTransform)})`,
    );
  }
  if (
    typeof binding.normalizationConfigSha256 !== 'string' ||
    binding.normalizationConfigSha256.trim() !== binding.normalizationConfigSha256 ||
    !isSha256Hex(binding.normalizationConfigSha256) ||
    (isSha256Hex(expected.normalizationConfigSha256) &&
      binding.normalizationConfigSha256.toLowerCase() !==
        expected.normalizationConfigSha256.toLowerCase())
  ) {
    issues.push(
      `normalizationBinding.normalizationConfigSha256 mismatch (binding="${String(binding.normalizationConfigSha256)}", expected="${String(expected.normalizationConfigSha256)}")`,
    );
  }
  return { valid: issues.length === 0, issues };
}

export function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function isSafeNonNegativeInt(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

export function isSha256Hex(value) {
  return typeof value === 'string' && SHA256_HEX_PATTERN.test(value);
}

function normalizeOptionalString(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeOptionalPrecision(value) {
  if (value === undefined || value === null) return null;
  return value;
}

/**
 * Builds the canonical, deterministic normalizationConfig object with exact key ordering.
 * Throws only on programmer/invalid inputs; callers normally validate first or check via
 * `validateNormalizationConfigObject`.
 */
export function buildCanonicalNormalizationConfig(raw) {
  return {
    version: NORMALIZATION_CONFIG_VERSION,
    indicatorId: typeof raw?.indicatorId === 'string' ? raw.indicatorId.trim() : raw?.indicatorId,
    seriesId: typeof raw?.seriesId === 'string' ? raw.seriesId.trim().toUpperCase() : raw?.seriesId,
    startPeriod: normalizeOptionalString(raw?.startPeriod),
    endPeriod: normalizeOptionalString(raw?.endPeriod),
    derivedPrecisionDecimals: normalizeOptionalPrecision(raw?.derivedPrecisionDecimals),
    sourceName: typeof raw?.sourceName === 'string' ? raw.sourceName.trim() : raw?.sourceName,
    sourceUrl: typeof raw?.sourceUrl === 'string' ? raw.sourceUrl.trim() : raw?.sourceUrl,
  };
}

/**
 * Serializes a canonical normalizationConfig deterministically for SHA-256 binding.
 */
export function serializeCanonicalNormalizationConfig(config) {
  return JSON.stringify({
    version: config.version,
    indicatorId: config.indicatorId,
    seriesId: config.seriesId,
    startPeriod: config.startPeriod,
    endPeriod: config.endPeriod,
    derivedPrecisionDecimals: config.derivedPrecisionDecimals,
    sourceName: config.sourceName,
    sourceUrl: config.sourceUrl,
  });
}

function isValidHttpOrHttpsUrl(value) {
  if (typeof value !== 'string' || value.trim().length === 0) return false;
  try {
    const parsed = new URL(value.trim());
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

/**
 * Strictly validates a canonical `normalizationConfig` object:
 * - Rejects non-objects, missing keys, and any extra/unexpected keys.
 * - Requires exact `version === NORMALIZATION_CONFIG_VERSION`.
 * - Enforces exact field types and non-empty trimmed strings (no hidden whitespace drift).
 * - Cross-checks against optional `expected` fields (seriesId, indicatorId, startPeriod,
 *   endPeriod, derivedPrecisionDecimals, sourceName, sourceUrl, publicSeriesUrl).
 */
export function validateNormalizationConfigObject(cfg, expected = {}) {
  const issues = [];
  if (!isPlainObject(cfg)) {
    return { valid: false, issues: ['missing or invalid normalizationConfig (expected plain object)'] };
  }

  const keys = Object.keys(cfg);
  const missingKeys = CANONICAL_NORMALIZATION_CONFIG_KEYS.filter(
    (k) => !Object.prototype.hasOwnProperty.call(cfg, k),
  );
  const extraKeys = keys.filter((k) => !CANONICAL_NORMALIZATION_CONFIG_KEY_SET.has(k));
  if (missingKeys.length > 0) {
    issues.push(`normalizationConfig missing required field(s): ${missingKeys.join(', ')}`);
  }
  if (extraKeys.length > 0) {
    issues.push(`normalizationConfig contains unexpected extra field(s): ${extraKeys.join(', ')}`);
  }

  if (cfg.version !== NORMALIZATION_CONFIG_VERSION) {
    issues.push(
      `normalizationConfig.version=${String(cfg.version)} (expected "${NORMALIZATION_CONFIG_VERSION}")`,
    );
  }
  if (typeof cfg.indicatorId !== 'string' || cfg.indicatorId.length === 0 || cfg.indicatorId.trim() !== cfg.indicatorId) {
    issues.push(`normalizationConfig.indicatorId invalid (${String(cfg.indicatorId)})`);
  }
  if (
    typeof cfg.seriesId !== 'string' ||
    cfg.seriesId.length === 0 ||
    cfg.seriesId.trim().toUpperCase() !== cfg.seriesId
  ) {
    issues.push(`normalizationConfig.seriesId invalid (${String(cfg.seriesId)})`);
  }
  const windowCheck = validatePeriodWindow(cfg.startPeriod, cfg.endPeriod);
  if (!windowCheck.valid) {
    for (const msg of windowCheck.issues) {
      issues.push(`normalizationConfig.${msg}`);
    }
  }
  if (
    cfg.derivedPrecisionDecimals !== null &&
    (!Number.isInteger(cfg.derivedPrecisionDecimals) ||
      cfg.derivedPrecisionDecimals < 0 ||
      cfg.derivedPrecisionDecimals > 12)
  ) {
    issues.push(
      `normalizationConfig.derivedPrecisionDecimals invalid (${String(cfg.derivedPrecisionDecimals)})`,
    );
  }
  if (typeof cfg.sourceName !== 'string' || cfg.sourceName.length === 0 || cfg.sourceName.trim() !== cfg.sourceName) {
    issues.push(`normalizationConfig.sourceName invalid (${String(cfg.sourceName)})`);
  }
  if (
    typeof cfg.sourceUrl !== 'string' ||
    cfg.sourceUrl.trim() !== cfg.sourceUrl ||
    !isValidHttpOrHttpsUrl(cfg.sourceUrl)
  ) {
    issues.push(`normalizationConfig.sourceUrl invalid (${String(cfg.sourceUrl)})`);
  }

  if (expected.expectedSeriesId !== undefined && expected.expectedSeriesId !== null) {
    const expSeries = String(expected.expectedSeriesId).trim().toUpperCase();
    if (cfg.seriesId !== expSeries) {
      issues.push(
        `normalizationConfig.seriesId mismatch (manifest config has "${String(cfg.seriesId)}", expected "${expSeries}")`,
      );
    }
  }
  if (expected.expectedIndicatorId !== undefined && expected.expectedIndicatorId !== null) {
    if (cfg.indicatorId !== expected.expectedIndicatorId) {
      issues.push(
        `normalizationConfig.indicatorId mismatch (manifest config has "${String(cfg.indicatorId)}", expected "${expected.expectedIndicatorId}")`,
      );
    }
  }
  if (expected.canonicalPublicSeriesUrl !== undefined && expected.canonicalPublicSeriesUrl !== null) {
    if (cfg.sourceUrl !== expected.canonicalPublicSeriesUrl) {
      issues.push(
        `normalizationConfig.sourceUrl does not match canonical ALFRED publicSeriesUrl (config="${String(cfg.sourceUrl)}", canonical="${expected.canonicalPublicSeriesUrl}")`,
      );
    }
  }
  if (expected.publicSeriesUrl !== undefined && expected.publicSeriesUrl !== null) {
    if (!isValidHttpOrHttpsUrl(expected.publicSeriesUrl)) {
      issues.push(`manifest publicSeriesUrl is invalid (${String(expected.publicSeriesUrl)})`);
    } else if (cfg.sourceUrl !== expected.publicSeriesUrl.trim()) {
      issues.push(
        `normalizationConfig.sourceUrl mismatch against manifest publicSeriesUrl (config="${String(cfg.sourceUrl)}", publicSeriesUrl="${expected.publicSeriesUrl.trim()}")`,
      );
    }
  }
  if (Object.prototype.hasOwnProperty.call(expected, 'expectedStartPeriod')) {
    if (cfg.startPeriod !== expected.expectedStartPeriod) {
      issues.push(
        `normalizationConfig.startPeriod mismatch (manifest config="${String(cfg.startPeriod)}", requested="${String(expected.expectedStartPeriod)}")`,
      );
    }
  }
  if (Object.prototype.hasOwnProperty.call(expected, 'expectedEndPeriod')) {
    if (cfg.endPeriod !== expected.expectedEndPeriod) {
      issues.push(
        `normalizationConfig.endPeriod mismatch (manifest config="${String(cfg.endPeriod)}", requested="${String(expected.expectedEndPeriod)}")`,
      );
    }
  }
  if (Object.prototype.hasOwnProperty.call(expected, 'expectedDerivedPrecisionDecimals')) {
    if (cfg.derivedPrecisionDecimals !== expected.expectedDerivedPrecisionDecimals) {
      issues.push(
        `normalizationConfig.derivedPrecisionDecimals mismatch (manifest config=${String(cfg.derivedPrecisionDecimals)}, requested=${String(expected.expectedDerivedPrecisionDecimals)})`,
      );
    }
  }
  if (Object.prototype.hasOwnProperty.call(expected, 'expectedSourceName')) {
    if (cfg.sourceName !== expected.expectedSourceName) {
      issues.push(
        `normalizationConfig.sourceName mismatch (manifest config="${String(cfg.sourceName)}", requested="${String(expected.expectedSourceName)}")`,
      );
    }
  }
  if (Object.prototype.hasOwnProperty.call(expected, 'expectedSourceUrl')) {
    if (cfg.sourceUrl !== expected.expectedSourceUrl) {
      issues.push(
        `normalizationConfig.sourceUrl mismatch (manifest config="${String(cfg.sourceUrl)}", requested="${String(expected.expectedSourceUrl)}")`,
      );
    }
  }

  return { valid: issues.length === 0, issues };
}

/**
 * Strictly validates that draft JSON `normalizationOptions` contains the exact 5 canonical
 * keys (no missing or extra keys) and matches the manifest-bound `normalizationConfig` 1-to-1.
 */
export function validateDraftNormalizationOptionsMatch(draftNormOpts, manifestConfig, draftIndicatorId = null) {
  const issues = [];
  if (!isPlainObject(draftNormOpts)) {
    return { valid: false, issues: ['missing or invalid normalizationOptions metadata in draft JSON'] };
  }
  const missingKeys = DRAFT_NORMALIZATION_OPTIONS_KEYS.filter(
    (k) => !Object.prototype.hasOwnProperty.call(draftNormOpts, k),
  );
  const extraKeys = Object.keys(draftNormOpts).filter(
    (k) => !DRAFT_NORMALIZATION_OPTIONS_KEY_SET.has(k),
  );
  if (missingKeys.length > 0) {
    issues.push(`normalizationOptions missing required field(s): ${missingKeys.join(', ')}`);
  }
  if (extraKeys.length > 0) {
    issues.push(`normalizationOptions contains unexpected extra field(s): ${extraKeys.join(', ')}`);
  }
  if (draftIndicatorId !== null && draftIndicatorId !== manifestConfig.indicatorId) {
    issues.push(
      `draft indicatorId ("${String(draftIndicatorId)}") does not match manifest normalizationConfig.indicatorId ("${manifestConfig.indicatorId}")`,
    );
  }
  for (const field of DRAFT_NORMALIZATION_OPTIONS_KEYS) {
    if (draftNormOpts[field] !== manifestConfig[field]) {
      issues.push(
        `normalizationOptions.${field} mismatch (draft=${JSON.stringify(draftNormOpts[field])}, manifest=${JSON.stringify(manifestConfig[field])})`,
      );
    }
  }
  return { valid: issues.length === 0, issues };
}

/**
 * Checks whether a parsed JSON document found during sibling discovery is structurally
 * recognizable as an ALFRED retrieval manifest.
 */
export function isValidRetrievalManifestSchema(doc) {
  return (
    isPlainObject(doc) &&
    isPlainObject(doc.outputCsv) &&
    typeof doc.seriesId === 'string' &&
    doc.seriesId.trim().length > 0 &&
    typeof doc.status === 'string' &&
    doc.status.trim().length > 0 &&
    typeof doc.outputCsv.written === 'boolean'
  );
}

/**
 * Validates an ALFRED retrieval manifest JSON document into:
 * - `integrityFailures`: always fatal even under diagnostic override flags.
 * - `safetyFailures`: fatal for clean first-release ingestion/bundling.
 *
 * Enforces explicit allowlists, required safe-integer counts, internal count consistency,
 * zero warnings/rejections, seriesId match, CSV SHA-256 match, and canonical
 * normalizationConfig + normalizationConfigSha256 provenance binding.
 */
export function validateRetrievalManifestDocument(
  manifestDoc,
  options = {},
) {
  const {
    expectedSeriesId = null,
    expectedCsvSha256 = null,
    expectedRawManifestSha256 = null,
    expectedRawManifestFileName = null,
    requireSourceRetrievalManifestVerification = undefined,
    sha256Hex = null,
    expectedNormalization = null,
    requireNormalizationConfig = true,
    requirePublicSeriesUrl = true,
  } = options;
  const mustVerifyRawManifest =
    requireSourceRetrievalManifestVerification !== undefined
      ? Boolean(requireSourceRetrievalManifestVerification)
      : requireNormalizationConfig;
  const integrityFailures = [];
  const safetyFailures = [];

  if (!isPlainObject(manifestDoc) || !isPlainObject(manifestDoc.outputCsv)) {
    integrityFailures.push('invalid retrieval manifest schema (missing object root or outputCsv metadata)');
    return { integrityFailures, safetyFailures, normalizedSeriesId: null };
  }

  const outCsv = manifestDoc.outputCsv;
  if (outCsv.written !== true) {
    integrityFailures.push(
      `outputCsv.written=${String(outCsv.written)} (status=${String(manifestDoc.status)})`,
    );
  }

  // L3: outputCsv.fileName is mandatory, non-null, single-segment, and Mode A convention.
  if (
    !Object.prototype.hasOwnProperty.call(outCsv, 'fileName') ||
    outCsv.fileName === null ||
    outCsv.fileName === undefined
  ) {
    integrityFailures.push('missing required outputCsv.fileName');
  } else if (typeof outCsv.fileName !== 'string' || outCsv.fileName.trim().length === 0) {
    integrityFailures.push(`invalid outputCsv.fileName (${String(outCsv.fileName)})`);
  } else {
    const rawFileName = outCsv.fileName;
    if (!isSafeSingleSegmentFileName(rawFileName)) {
      integrityFailures.push(
        `unsafe outputCsv.fileName "${rawFileName}" (must be a single filename without whitespace padding, path traversal, absolute path, or separators)`,
      );
    } else {
      const fileBase = pureBasename(rawFileName);
      if (POINT_IN_TIME_CSV_FILENAME_PATTERN.test(fileBase)) {
        safetyFailures.push(
          `outputCsv.fileName "${rawFileName}" is a Mode B point-in-time snapshot CSV filename and cannot be used for first-release normalization`,
        );
      } else if (!MODE_A_CSV_FILENAME_PATTERN.test(fileBase)) {
        safetyFailures.push(
          `outputCsv.fileName "${rawFileName}" does not match required Mode A "<SERIES>_vintages.csv" filename convention`,
        );
      }
    }
  }

  if (!isSha256Hex(outCsv.sha256)) {
    integrityFailures.push(`missing or invalid outputCsv.sha256 (${String(outCsv.sha256)})`);
  } else if (expectedCsvSha256 !== null) {
    if (!isSha256Hex(expectedCsvSha256)) {
      integrityFailures.push(`invalid expected CSV SHA-256 (${String(expectedCsvSha256)})`);
    } else if (outCsv.sha256.toLowerCase() !== expectedCsvSha256.toLowerCase()) {
      integrityFailures.push(
        `CSV SHA-256 mismatch (manifest expects ${outCsv.sha256}, actual ${expectedCsvSha256})`,
      );
    }
  }

  const normalizedSeriesId =
    typeof manifestDoc.seriesId === 'string' ? manifestDoc.seriesId.trim().toUpperCase() : '';
  if (!normalizedSeriesId) {
    integrityFailures.push(
      expectedSeriesId
        ? `missing required seriesId (expected "${expectedSeriesId.toUpperCase()}")`
        : 'missing required seriesId',
    );
  } else if (expectedSeriesId !== null && normalizedSeriesId !== expectedSeriesId.toUpperCase()) {
    integrityFailures.push(
      `seriesId mismatch (manifest has "${normalizedSeriesId}", expected "${expectedSeriesId.toUpperCase()}")`,
    );
  }

  // Strict clean first-release safety checks (allowlists + exact types + safe integers).
  if (manifestDoc.status !== 'COMPLETED_CLEAN') {
    safetyFailures.push(`status=${String(manifestDoc.status)} (expected "COMPLETED_CLEAN")`);
  }
  if (
    typeof manifestDoc.vintageSnapshotMode !== 'string' ||
    !ALLOWED_VINTAGE_SNAPSHOT_MODES.has(manifestDoc.vintageSnapshotMode)
  ) {
    safetyFailures.push(
      `vintageSnapshotMode=${String(manifestDoc.vintageSnapshotMode)} (expected allowlisted Mode A "interval_expanded_from_output_type_1")`,
    );
  }
  if (
    typeof manifestDoc.snapshotSemantics !== 'string' ||
    !ALLOWED_SNAPSHOT_SEMANTICS.has(manifestDoc.snapshotSemantics)
  ) {
    safetyFailures.push(
      `snapshotSemantics=${String(manifestDoc.snapshotSemantics)} (expected allowlisted "interval_expanded_history")`,
    );
  }
  if (manifestDoc.isIncompleteDataset !== false) {
    safetyFailures.push(`isIncompleteDataset=${String(manifestDoc.isIncompleteDataset)}`);
  }
  if (manifestDoc.isEmptyDataset !== false) {
    safetyFailures.push(`isEmptyDataset=${String(manifestDoc.isEmptyDataset)}`);
  }
  if (manifestDoc.allValuesMissing !== false) {
    safetyFailures.push(`allValuesMissing=${String(manifestDoc.allValuesMissing)}`);
  }
  if (manifestDoc.hasUsableNumericObservation !== true) {
    safetyFailures.push(`hasUsableNumericObservation=${String(manifestDoc.hasUsableNumericObservation)}`);
  }
  if (manifestDoc.allowRejectedObservationsUsed !== false) {
    safetyFailures.push(`allowRejectedObservationsUsed=${String(manifestDoc.allowRejectedObservationsUsed)}`);
  }
  if (manifestDoc.safeForAutomaticFirstReleaseNormalization !== true) {
    safetyFailures.push(
      `safeForAutomaticFirstReleaseNormalization=${String(manifestDoc.safeForAutomaticFirstReleaseNormalization)}`,
    );
  }
  if (manifestDoc.firstReleaseDatingVerified !== true) {
    safetyFailures.push(`firstReleaseDatingVerified=${String(manifestDoc.firstReleaseDatingVerified)}`);
  }
  if (!isSafeNonNegativeInt(outCsv.rowCount)) {
    safetyFailures.push(
      `outputCsv.rowCount=${String(outCsv.rowCount)} (expected required safe integer >= 0)`,
    );
  }
  if (!isSafeNonNegativeInt(outCsv.missingValueCount)) {
    safetyFailures.push(
      `outputCsv.missingValueCount=${String(outCsv.missingValueCount)} (expected required safe integer >= 0)`,
    );
  }
  if (!isSafeNonNegativeInt(manifestDoc.usableNumericObservationCount)) {
    safetyFailures.push(
      `usableNumericObservationCount=${String(manifestDoc.usableNumericObservationCount)} (expected required safe integer >= 0)`,
    );
  } else if (manifestDoc.usableNumericObservationCount <= 0) {
    safetyFailures.push(
      `usableNumericObservationCount=${String(manifestDoc.usableNumericObservationCount)} (expected > 0)`,
    );
  }
  if (
    isSafeNonNegativeInt(outCsv.rowCount) &&
    isSafeNonNegativeInt(outCsv.missingValueCount) &&
    isSafeNonNegativeInt(manifestDoc.usableNumericObservationCount) &&
    manifestDoc.usableNumericObservationCount + outCsv.missingValueCount !== outCsv.rowCount
  ) {
    safetyFailures.push(
      `manifest count inconsistency (usableNumericObservationCount=${manifestDoc.usableNumericObservationCount} + outputCsv.missingValueCount=${outCsv.missingValueCount} !== outputCsv.rowCount=${outCsv.rowCount})`,
    );
  }
  if (
    !isSafeNonNegativeInt(outCsv.rejectedObservationCount) ||
    outCsv.rejectedObservationCount !== 0
  ) {
    safetyFailures.push(
      `outputCsv.rejectedObservationCount=${String(outCsv.rejectedObservationCount)}`,
    );
  }
  if (
    !Array.isArray(manifestDoc.rejectedObservations) ||
    manifestDoc.rejectedObservations.length > 0
  ) {
    safetyFailures.push(
      `rejectedObservations=${Array.isArray(manifestDoc.rejectedObservations) ? `length:${manifestDoc.rejectedObservations.length}` : String(manifestDoc.rejectedObservations)}`,
    );
  }
  if (!Array.isArray(manifestDoc.warnings) || manifestDoc.warnings.length > 0) {
    safetyFailures.push(
      `warnings=${Array.isArray(manifestDoc.warnings) ? manifestDoc.warnings.map((w) => (isPlainObject(w) ? w.code ?? w.message : String(w))).join(',') : String(manifestDoc.warnings)}`,
    );
  }

  // Mandatory canonical publicSeriesUrl identity verification (Step 4.7.3.16).
  const canonicalSeriesForUrl =
    expectedSeriesId ? expectedSeriesId.trim().toUpperCase() : normalizedSeriesId;
  const canonicalPublicSeriesUrl = buildCanonicalAlfredPublicSeriesUrl(canonicalSeriesForUrl);
  const hasPublicSeriesUrl =
    Object.prototype.hasOwnProperty.call(manifestDoc, 'publicSeriesUrl') &&
    manifestDoc.publicSeriesUrl !== null &&
    manifestDoc.publicSeriesUrl !== undefined;
  if (!hasPublicSeriesUrl) {
    if (requirePublicSeriesUrl) {
      integrityFailures.push(
        `missing required publicSeriesUrl (expected "${canonicalPublicSeriesUrl ?? 'https://alfred.stlouisfed.org/series?id=<SERIES>'}")`,
      );
    }
  } else if (typeof manifestDoc.publicSeriesUrl !== 'string' || manifestDoc.publicSeriesUrl.trim().length === 0) {
    integrityFailures.push(`invalid publicSeriesUrl (${String(manifestDoc.publicSeriesUrl)})`);
  } else if (manifestDoc.publicSeriesUrl.trim() !== manifestDoc.publicSeriesUrl) {
    integrityFailures.push(
      `publicSeriesUrl must not contain leading/trailing whitespace ("${manifestDoc.publicSeriesUrl}")`,
    );
  } else if (!canonicalPublicSeriesUrl || manifestDoc.publicSeriesUrl !== canonicalPublicSeriesUrl) {
    integrityFailures.push(
      `publicSeriesUrl mismatch (manifest has "${manifestDoc.publicSeriesUrl}", expected canonical "${String(canonicalPublicSeriesUrl)}")`,
    );
  }

  const hasNormConfig = Object.prototype.hasOwnProperty.call(manifestDoc, 'normalizationConfig');
  const hasNormConfigSha = Object.prototype.hasOwnProperty.call(manifestDoc, 'normalizationConfigSha256');
  const hasBinding = Object.prototype.hasOwnProperty.call(manifestDoc, 'normalizationBinding');
  const claimsNormalizationBound = hasNormConfig || hasNormConfigSha || hasBinding;

  // M1: Any manifest claiming to be normalization-bound MUST include a valid normalizationBinding.
  // Omitting/nulling/malforming normalizationBinding on a bound manifest is an integrity failure
  // so it can never be silently downgraded or bypassed even with diagnostic override flags.
  if (claimsNormalizationBound && !hasBinding) {
    integrityFailures.push(
      'missing required normalizationBinding on normalization-bound manifest (cannot omit operator binding provenance)',
    );
  }

  if (requireNormalizationConfig) {
    // Mandatory canonical normalizationConfig + SHA-256 provenance binding (Step 4.7.3.14/16/18).
    const expectedCfgChecks = {
      expectedSeriesId: expectedSeriesId || normalizedSeriesId || null,
      ...(canonicalPublicSeriesUrl ? { canonicalPublicSeriesUrl } : {}),
      ...(hasPublicSeriesUrl && typeof manifestDoc.publicSeriesUrl === 'string'
        ? { publicSeriesUrl: manifestDoc.publicSeriesUrl }
        : {}),
      ...(isPlainObject(expectedNormalization) ? expectedNormalization : {}),
    };
    const normCfgCheck = validateNormalizationConfigObject(
      manifestDoc.normalizationConfig,
      expectedCfgChecks,
    );
    if (!normCfgCheck.valid) {
      for (const msg of normCfgCheck.issues) {
        safetyFailures.push(msg);
      }
    }
    if (!isSha256Hex(manifestDoc.normalizationConfigSha256)) {
      safetyFailures.push(
        `missing or invalid normalizationConfigSha256 (${String(manifestDoc.normalizationConfigSha256)})`,
      );
    } else if (normCfgCheck.valid && typeof sha256Hex === 'function') {
      const expectedCfgSha = sha256Hex(
        serializeCanonicalNormalizationConfig(manifestDoc.normalizationConfig),
      );
      if (manifestDoc.normalizationConfigSha256.toLowerCase() !== expectedCfgSha.toLowerCase()) {
        safetyFailures.push(
          `normalizationConfigSha256 mismatch (manifest expects ${manifestDoc.normalizationConfigSha256}, actual ${expectedCfgSha})`,
        );
      }
    }

    if (!hasBinding) {
      if (!claimsNormalizationBound) {
        safetyFailures.push('missing required normalizationBinding');
      }
    } else {
      const bindingCheck = validateNormalizationBindingObject(manifestDoc.normalizationBinding, {
        csvSha256: outCsv.sha256,
        csvFileName: typeof outCsv.fileName === 'string' ? outCsv.fileName : undefined,
        canonicalPublicSeriesUrl,
        indicatorId: normCfgCheck.valid ? manifestDoc.normalizationConfig.indicatorId : null,
        seriesId: expectedSeriesId || normalizedSeriesId || null,
        normalizationConfigSha256: manifestDoc.normalizationConfigSha256,
        sourceRetrievalManifestSha256: expectedRawManifestSha256,
        sourceRetrievalManifestResolvedFileName: expectedRawManifestFileName,
        requireSourceRetrievalManifestVerification: mustVerifyRawManifest,
      });
      if (!bindingCheck.valid) {
        for (const msg of bindingCheck.issues) {
          integrityFailures.push(msg);
        }
      }
    }
  } else if (hasBinding) {
    // Even when requireNormalizationConfig is false (e.g. raw manifest verification),
    // reject any present malformed/forged normalizationBinding as an integrity failure.
    const bindingCheck = validateNormalizationBindingObject(manifestDoc.normalizationBinding, {
      csvSha256: outCsv.sha256,
      csvFileName: typeof outCsv.fileName === 'string' ? outCsv.fileName : undefined,
      canonicalPublicSeriesUrl,
      indicatorId:
        isPlainObject(manifestDoc.normalizationConfig) &&
        typeof manifestDoc.normalizationConfig.indicatorId === 'string'
          ? manifestDoc.normalizationConfig.indicatorId
          : null,
      seriesId: expectedSeriesId || normalizedSeriesId || null,
      normalizationConfigSha256: manifestDoc.normalizationConfigSha256,
      sourceRetrievalManifestSha256: expectedRawManifestSha256,
      sourceRetrievalManifestResolvedFileName: expectedRawManifestFileName,
      requireSourceRetrievalManifestVerification:
        requireSourceRetrievalManifestVerification !== undefined
          ? Boolean(requireSourceRetrievalManifestVerification)
          : false,
    });
    if (!bindingCheck.valid) {
      for (const msg of bindingCheck.issues) {
        integrityFailures.push(msg);
      }
    }
  }

  return { integrityFailures, safetyFailures, normalizedSeriesId };
}

const RAW_MANIFEST_FORBIDDEN_BOUND_KEYS = [
  'normalizationConfig',
  'normalizationConfigSha256',
  'normalizationBinding',
];

const RAW_MANIFEST_SAFETY_FLAG_KEYS = [
  'isIncompleteDataset',
  'isEmptyDataset',
  'allValuesMissing',
  'hasUsableNumericObservation',
  'allowRejectedObservationsUsed',
  'safeForAutomaticFirstReleaseNormalization',
  'firstReleaseDatingVerified',
];

/**
 * Validates a parsed raw retrieval manifest JSON object (already read from disk)
 * using the existing `validateRetrievalManifestDocument` rules (with
 * `requireNormalizationConfig: false`, `requirePublicSeriesUrl: true`), rejects
 * any embedded normalization/binding keys, and cross-checks its fetch metadata
 * against the bound manifest document and its `normalizationBinding`.
 */
export function validateRawRetrievalManifestAgainstBound(
  rawManifestDoc,
  boundManifestDoc,
  options = {},
) {
  const {
    expectedSeriesId = null,
    expectedCsvSha256 = null,
    sha256Hex = null,
  } = options;
  const issues = [];

  if (!isPlainObject(rawManifestDoc) || !isPlainObject(rawManifestDoc.outputCsv)) {
    return {
      valid: false,
      issues: [
        'raw retrieval manifest must be a plain JSON object with an outputCsv metadata object',
      ],
    };
  }

  for (const forbiddenKey of RAW_MANIFEST_FORBIDDEN_BOUND_KEYS) {
    if (Object.prototype.hasOwnProperty.call(rawManifestDoc, forbiddenKey)) {
      issues.push(
        `raw retrieval manifest must not contain embedded binding key "${forbiddenKey}"`,
      );
    }
  }

  const rawValidation = validateRetrievalManifestDocument(rawManifestDoc, {
    expectedSeriesId,
    expectedCsvSha256,
    sha256Hex,
    requireNormalizationConfig: false,
    requirePublicSeriesUrl: true,
  });
  for (const msg of rawValidation.integrityFailures) {
    issues.push(`raw retrieval manifest integrity failure: ${msg}`);
  }
  for (const msg of rawValidation.safetyFailures) {
    issues.push(`raw retrieval manifest safety failure: ${msg}`);
  }

  // Cross-check validated raw fetch metadata against the bound manifest document.
  if (isPlainObject(boundManifestDoc)) {
    const rawSeriesUpper =
      typeof rawManifestDoc.seriesId === 'string'
        ? rawManifestDoc.seriesId.trim().toUpperCase()
        : '';
    const boundSeriesUpper =
      typeof boundManifestDoc.seriesId === 'string'
        ? boundManifestDoc.seriesId.trim().toUpperCase()
        : '';
    if (rawSeriesUpper && boundSeriesUpper && rawSeriesUpper !== boundSeriesUpper) {
      issues.push(
        `raw retrieval manifest seriesId ("${rawSeriesUpper}") does not match bound manifest seriesId ("${boundSeriesUpper}")`,
      );
    }

    if (rawManifestDoc.publicSeriesUrl !== boundManifestDoc.publicSeriesUrl) {
      issues.push(
        `raw retrieval manifest publicSeriesUrl ("${String(rawManifestDoc.publicSeriesUrl)}") does not match bound manifest publicSeriesUrl ("${String(boundManifestDoc.publicSeriesUrl)}")`,
      );
    }
    if (rawManifestDoc.status !== boundManifestDoc.status) {
      issues.push(
        `raw retrieval manifest status ("${String(rawManifestDoc.status)}") does not match bound manifest status ("${String(boundManifestDoc.status)}")`,
      );
    }
    if (rawManifestDoc.vintageSnapshotMode !== boundManifestDoc.vintageSnapshotMode) {
      issues.push(
        `raw retrieval manifest vintageSnapshotMode ("${String(rawManifestDoc.vintageSnapshotMode)}") does not match bound manifest vintageSnapshotMode ("${String(boundManifestDoc.vintageSnapshotMode)}")`,
      );
    }
    if (rawManifestDoc.snapshotSemantics !== boundManifestDoc.snapshotSemantics) {
      issues.push(
        `raw retrieval manifest snapshotSemantics ("${String(rawManifestDoc.snapshotSemantics)}") does not match bound manifest snapshotSemantics ("${String(boundManifestDoc.snapshotSemantics)}")`,
      );
    }
    for (const flagKey of RAW_MANIFEST_SAFETY_FLAG_KEYS) {
      if (rawManifestDoc[flagKey] !== boundManifestDoc[flagKey]) {
        issues.push(
          `raw retrieval manifest ${flagKey} (${String(rawManifestDoc[flagKey])}) does not match bound manifest ${flagKey} (${String(boundManifestDoc[flagKey])})`,
        );
      }
    }
    if (
      rawManifestDoc.usableNumericObservationCount !==
      boundManifestDoc.usableNumericObservationCount
    ) {
      issues.push(
        `raw retrieval manifest usableNumericObservationCount (${String(rawManifestDoc.usableNumericObservationCount)}) does not match bound manifest (${String(boundManifestDoc.usableNumericObservationCount)})`,
      );
    }

    const boundCsv = isPlainObject(boundManifestDoc.outputCsv) ? boundManifestDoc.outputCsv : null;
    const rawCsv = rawManifestDoc.outputCsv;
    if (boundCsv) {
      if (rawCsv.written !== boundCsv.written) {
        issues.push(
          `raw retrieval manifest outputCsv.written (${String(rawCsv.written)}) does not match bound manifest (${String(boundCsv.written)})`,
        );
      }
      if (rawCsv.fileName !== boundCsv.fileName) {
        issues.push(
          `raw retrieval manifest outputCsv.fileName ("${String(rawCsv.fileName)}") does not match bound manifest ("${String(boundCsv.fileName)}")`,
        );
      }
      if (
        !isSha256Hex(rawCsv.sha256) ||
        !isSha256Hex(boundCsv.sha256) ||
        rawCsv.sha256.toLowerCase() !== boundCsv.sha256.toLowerCase()
      ) {
        issues.push(
          `raw retrieval manifest outputCsv.sha256 (${String(rawCsv.sha256)}) does not match bound manifest (${String(boundCsv.sha256)})`,
        );
      }
      for (const countKey of ['rowCount', 'missingValueCount', 'rejectedObservationCount']) {
        if (rawCsv[countKey] !== boundCsv[countKey]) {
          issues.push(
            `raw retrieval manifest outputCsv.${countKey} (${String(rawCsv[countKey])}) does not match bound manifest (${String(boundCsv[countKey])})`,
          );
        }
      }
    }

    const bindingSourceCsv = isPlainObject(boundManifestDoc?.normalizationBinding?.sourceCsv)
      ? boundManifestDoc.normalizationBinding.sourceCsv
      : null;
    if (bindingSourceCsv) {
      if (rawCsv.fileName !== bindingSourceCsv.fileName) {
        issues.push(
          `raw retrieval manifest outputCsv.fileName ("${String(rawCsv.fileName)}") does not match normalizationBinding.sourceCsv.fileName ("${String(bindingSourceCsv.fileName)}")`,
        );
      }
      if (
        !isSha256Hex(rawCsv.sha256) ||
        !isSha256Hex(bindingSourceCsv.sha256) ||
        rawCsv.sha256.toLowerCase() !== bindingSourceCsv.sha256.toLowerCase()
      ) {
        issues.push(
          `raw retrieval manifest outputCsv.sha256 (${String(rawCsv.sha256)}) does not match normalizationBinding.sourceCsv.sha256 (${String(bindingSourceCsv.sha256)})`,
        );
      }
    }
  }

  return { valid: issues.length === 0, issues };
}

/**
 * Counts parsed ALFRED CSV observations using the exact same `parseStrictNullableNumber`
 * semantics as `alfredNormalizer.ts` and `backtestDataLoader.ts`.
 * Numeric zero (`0`) is counted as a valid usable numeric observation.
 * Invalid tokens (including ALFRED raw `.` which must be normalized to empty string by fetch)
 * are counted explicitly instead of silently skipped.
 */
export function analyzeAlfredCsvObservations(observations, parseStrictNullableNumber) {
  const rowCount = observations.length;
  let usableNumericObservationCount = 0;
  let missingValueCount = 0;
  let invalidValueCount = 0;
  let dotMissingTokenCount = 0;

  for (const obs of observations) {
    const raw = obs?.rawValue;
    const numRes = parseStrictNullableNumber(raw);
    if (!numRes.ok) {
      invalidValueCount += 1;
      if (typeof raw === 'string' && raw.trim() === '.') {
        dotMissingTokenCount += 1;
      }
      continue;
    }
    if (numRes.value === null) {
      missingValueCount += 1;
    } else {
      usableNumericObservationCount += 1;
    }
  }

  return {
    rowCount,
    usableNumericObservationCount,
    missingValueCount,
    invalidValueCount,
    dotMissingTokenCount,
    isEmptyDataset: rowCount === 0,
    allValuesMissing: rowCount > 0 && usableNumericObservationCount === 0,
    hasUsableNumericObservation: usableNumericObservationCount > 0,
  };
}

/**
 * Strictly validates a `csvObservationCheck` object with ALL required safe-integer fields,
 * including `invalidValueCount === 0` and `dotMissingTokenCount === 0`.
 */
export function validateCsvObservationCheck(chk) {
  const issues = [];
  if (!isPlainObject(chk)) {
    return { valid: false, issues: ['missing or invalid csvObservationCheck metadata'] };
  }
  if (chk.isEmptyDataset !== false) {
    issues.push(`isEmptyDataset=${String(chk.isEmptyDataset)}`);
  }
  if (chk.allValuesMissing !== false) {
    issues.push(`allValuesMissing=${String(chk.allValuesMissing)}`);
  }
  if (chk.hasUsableNumericObservation !== true) {
    issues.push(`hasUsableNumericObservation=${String(chk.hasUsableNumericObservation)}`);
  }
  if (!isSafeNonNegativeInt(chk.rowCount) || chk.rowCount <= 0) {
    issues.push(`rowCount=${String(chk.rowCount)}`);
  }
  if (
    !isSafeNonNegativeInt(chk.usableNumericObservationCount) ||
    chk.usableNumericObservationCount <= 0
  ) {
    issues.push(`usableNumericObservationCount=${String(chk.usableNumericObservationCount)}`);
  }
  if (!isSafeNonNegativeInt(chk.missingValueCount)) {
    issues.push(`missingValueCount=${String(chk.missingValueCount)}`);
  }
  if (!isSafeNonNegativeInt(chk.invalidValueCount) || chk.invalidValueCount !== 0) {
    issues.push(`invalidValueCount=${String(chk.invalidValueCount)} (required safe integer 0)`);
  }
  if (!isSafeNonNegativeInt(chk.dotMissingTokenCount) || chk.dotMissingTokenCount !== 0) {
    issues.push(`dotMissingTokenCount=${String(chk.dotMissingTokenCount)} (required safe integer 0)`);
  }
  if (
    isSafeNonNegativeInt(chk.rowCount) &&
    isSafeNonNegativeInt(chk.usableNumericObservationCount) &&
    isSafeNonNegativeInt(chk.missingValueCount) &&
    chk.usableNumericObservationCount + chk.missingValueCount !== chk.rowCount
  ) {
    issues.push('usableNumericObservationCount + missingValueCount !== rowCount');
  }
  return { valid: issues.length === 0, issues };
}

function isValidIsoCalendarDate(dateStr) {
  const m = ISO_DATE_PATTERN.exec(dateStr);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const check = new Date(Date.UTC(year, month - 1, day));
  return (
    check.getUTCFullYear() === year &&
    check.getUTCMonth() === month - 1 &&
    check.getUTCDate() === day
  );
}

/**
 * Maps an observation date or period string to its canonical dedup key according to
 * indicator cadence (`Monthly`, `Quarterly`, `Weekly`, `Scheduled Cycle`).
 * Mirrors `alfredNormalizer.ts#toCanonicalReferencePeriod`.
 */
export function toCanonicalPeriodKeyForDedup(rawDateOrPeriod, cadence = null) {
  if (typeof rawDateOrPeriod !== 'string') return '';
  const trimmed = rawDateOrPeriod.trim();
  if (!trimmed) return '';
  if (cadence === 'Monthly') {
    if (MONTH_PERIOD_PATTERN.test(trimmed)) return trimmed;
    if (isValidIsoCalendarDate(trimmed)) return trimmed.slice(0, 7);
    return trimmed;
  }
  if (cadence === 'Quarterly') {
    if (QUARTER_PERIOD_PATTERN.test(trimmed)) return trimmed;
    if (isValidIsoCalendarDate(trimmed)) {
      const month = Number(trimmed.slice(5, 7));
      const quarter = Math.floor((month - 1) / 3) + 1;
      return `${trimmed.slice(0, 4)}-Q${quarter}`;
    }
    return trimmed;
  }
  return trimmed;
}

/**
 * Detects duplicate `(canonicalPeriod, vintageDate)` observations inside a parsed source CSV.
 * When `cadence` is supplied (`'Monthly' | 'Quarterly' | 'Weekly' | 'Scheduled Cycle'`),
 * canonically equivalent dates (e.g., `2024-01-01` and `2024-01-15` for Monthly, or
 * `2024-01-01` and `2024-03-15` for Quarterly) are detected as duplicates within the same
 * vintage while keeping distinct vintages separate.
 * @param {Array<Record<string, unknown>>} observations
 * @param {string | null} [cadence]
 */
export function findDuplicateSourceObservations(observations, cadence = null) {
  const seen = new Map();
  const duplicates = [];
  if (!Array.isArray(observations)) {
    return ['observations must be an array'];
  }
  for (let i = 0; i < observations.length; i += 1) {
    const obs = observations[i];
    const refRaw = typeof obs?.referencePeriod === 'string' ? obs.referencePeriod.trim() : '';
    const refCanonical = cadence ? toCanonicalPeriodKeyForDedup(refRaw, cadence) : refRaw;
    const vin = typeof obs?.vintageDate === 'string' ? obs.vintageDate.trim() : '';
    const key = `${refCanonical}::${vin}`;
    if (seen.has(key)) {
      const prior = seen.get(key);
      if (refRaw !== prior.refRaw) {
        duplicates.push(
          `duplicate source observation for canonical period "${refCanonical}" (raw "${refRaw}" duplicates "${prior.refRaw}" at row ${prior.row}, vintage ${vin}) at row ${i + 2}`,
        );
      } else {
        duplicates.push(`duplicate source observation (${refRaw}, vintage ${vin}) at row ${i + 2}`);
      }
    } else {
      seen.set(key, { refRaw, row: i + 2 });
    }
  }
  return duplicates;
}

function equalFiniteOrNull(a, b) {
  if (a === null && b === null) return true;
  if (typeof a === 'number' && typeof b === 'number') {
    if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
    return a === b;
  }
  return false;
}

const RELEASE_STRING_FIELDS = [
  'releaseId',
  'indicatorId',
  'indicatorCode',
  'referencePeriod',
  'unitLabel',
  'releaseStatus',
  'vintageStatus',
  'vintageDate',
  'sourceName',
  'sourceUrl',
];

/**
 * Deterministically verifies that every draft release matches 1-to-1 with the releases
 * freshly re-normalized from the verified source CSV (catches forged actualValue, altered
 * referencePeriod/observationDate, wrong revision identity, missing/extra/duplicated records).
 */
export function verifyReleasesAgainstNormalizedSource(draftReleases, expectedReleases) {
  const issues = [];
  if (!Array.isArray(draftReleases) || draftReleases.length === 0) {
    return ['draft releases array is empty or invalid'];
  }
  if (!Array.isArray(expectedReleases) || expectedReleases.length === 0) {
    return ['re-normalized source releases array is empty'];
  }

  const expectedByKey = new Map();
  for (const exp of expectedReleases) {
    expectedByKey.set(`${exp.releaseId}::rev-${exp.revisionNumber}`, exp);
  }

  const seenDraftKeys = new Set();
  for (let i = 0; i < draftReleases.length; i += 1) {
    const rel = draftReleases[i];
    if (!isPlainObject(rel)) {
      issues.push(`releases[${i}] must be a non-null object`);
      continue;
    }
    const relId = typeof rel.releaseId === 'string' ? rel.releaseId : '';
    const revNum = rel.revisionNumber;
    if (!relId || !isSafeNonNegativeInt(revNum)) {
      issues.push(
        `releases[${i}] has invalid release identity (releaseId=${String(rel.releaseId)}, revisionNumber=${String(revNum)})`,
      );
      continue;
    }
    const key = `${relId}::rev-${revNum}`;
    if (seenDraftKeys.has(key)) {
      issues.push(`duplicate release record "${key}" in draft releases`);
      continue;
    }
    seenDraftKeys.add(key);

    const expected = expectedByKey.get(key);
    if (!expected) {
      issues.push(
        `untraceable or mismatched release "${key}" has no matching observation derived from the verified source CSV`,
      );
      continue;
    }

    for (const field of RELEASE_STRING_FIELDS) {
      if (rel[field] !== expected[field]) {
        issues.push(
          `release "${key}" field "${field}" mismatch (draft="${String(rel[field])}", source="${String(expected[field])}")`,
        );
      }
    }
    if (rel.revisionNumber !== expected.revisionNumber) {
      issues.push(
        `release "${key}" field "revisionNumber" mismatch (draft=${String(rel.revisionNumber)}, source=${String(expected.revisionNumber)})`,
      );
    }
    if (!equalFiniteOrNull(rel.actualValue, expected.actualValue)) {
      issues.push(
        `release "${key}" actualValue mismatch (draft=${String(rel.actualValue)}, source=${String(expected.actualValue)})`,
      );
    }
    if (!equalFiniteOrNull(rel.previousPeriodValue, expected.previousPeriodValue)) {
      issues.push(
        `release "${key}" previousPeriodValue mismatch (draft=${String(rel.previousPeriodValue)}, source=${String(expected.previousPeriodValue)})`,
      );
    }
    if (rel.consensusValue !== null) {
      issues.push(
        `release "${key}" consensusValue must be null (received ${String(rel.consensusValue)})`,
      );
    }
    if (!equalFiniteOrNull(rel.revisedFromValue, expected.revisedFromValue)) {
      issues.push(
        `release "${key}" revisedFromValue mismatch (draft=${String(rel.revisedFromValue)}, source=${String(expected.revisedFromValue)})`,
      );
    }
  }

  for (const key of expectedByKey.keys()) {
    if (!seenDraftKeys.has(key)) {
      issues.push(
        `missing expected release "${key}" derived from the verified source CSV (silently omitted observation or revision)`,
      );
    }
  }

  return issues;
}

