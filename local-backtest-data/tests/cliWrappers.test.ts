import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getOfficialSeriesMapping } from '../../src/config/officialSeriesMap.ts';
import {
  buildCanonicalAlfredPublicSeriesUrl,
  buildCanonicalNormalizationConfig,
  EXPECTED_BINDING_TOOL,
  findDuplicateSourceObservations,
  MODE_A_CSV_FILENAME_PATTERN,
  NORMALIZATION_BINDING_VERSION,
  serializeCanonicalNormalizationConfig,
  validateNormalizationBindingObject,
  validatePeriodWindow,
  validateRawRetrievalManifestAgainstBound,
  validateRetrievalManifestDocument,
} from '../scripts/alfredManifestValidation.mjs';
import {
  assertInsideWorkspaceNoSymlinkEscape,
  resolveRealPathFailClosed,
} from '../scripts/symlinkSafety.mjs';

let activeRawFixtureDir: string | null = null;

function withNormConfig<T extends Record<string, unknown>>(
  manifest: T,
  cfgInput: {
    indicatorId: string;
    seriesId: string;
    startPeriod?: string | null;
    endPeriod?: string | null;
    derivedPrecisionDecimals?: number | null;
    sourceName: string;
    sourceUrl: string;
  },
): T & {
  publicSeriesUrl?: string;
  normalizationConfig: Record<string, unknown>;
  normalizationConfigSha256: string;
  normalizationBinding: Record<string, unknown>;
} {
  const normalizationConfig = buildCanonicalNormalizationConfig({
    indicatorId: cfgInput.indicatorId,
    seriesId: cfgInput.seriesId,
    startPeriod: cfgInput.startPeriod ?? null,
    endPeriod: cfgInput.endPeriod ?? null,
    derivedPrecisionDecimals: cfgInput.derivedPrecisionDecimals ?? null,
    sourceName: cfgInput.sourceName,
    sourceUrl: cfgInput.sourceUrl,
  });
  const normalizationConfigSha256 = createHash('sha256')
    .update(serializeCanonicalNormalizationConfig(normalizationConfig), 'utf8')
    .digest('hex');
  const hasPublicUrl = Object.prototype.hasOwnProperty.call(manifest, 'publicSeriesUrl');
  const canonicalUrl = buildCanonicalAlfredPublicSeriesUrl(cfgInput.seriesId);
  const officialMapping = getOfficialSeriesMapping(cfgInput.indicatorId);
  const outCsvObj =
    manifest.outputCsv && typeof manifest.outputCsv === 'object' && !Array.isArray(manifest.outputCsv)
      ? (manifest.outputCsv as Record<string, unknown>)
      : {};
  const rawSeriesUpper = cfgInput.seriesId.trim().toUpperCase();
  const csvFileName =
    typeof outCsvObj.fileName === 'string' && outCsvObj.fileName.length > 0
      ? outCsvObj.fileName
      : `${rawSeriesUpper}_vintages.csv`;
  const csvSha =
    typeof outCsvObj.sha256 === 'string' && /^[a-f0-9]{64}$/i.test(outCsvObj.sha256)
      ? outCsvObj.sha256
      : '0'.repeat(64);
  const rawDoc = hasPublicUrl || !canonicalUrl ? manifest : { ...manifest, publicSeriesUrl: canonicalUrl };
  const rawBytes = `${JSON.stringify(rawDoc, null, 2)}\n`;
  const rawManifestSha = createHash('sha256').update(rawBytes, 'utf8').digest('hex');
  const rawFileName = `${rawSeriesUpper}_raw_retrieval_manifest.json`;
  let rawRelPath = `synthetic-raw-unmaterialized/${rawFileName}`;
  if (activeRawFixtureDir) {
    const rawSubDir = path.join(activeRawFixtureDir, rawManifestSha.slice(0, 16));
    mkdirSync(rawSubDir, { recursive: true });
    const rawFullPath = path.join(rawSubDir, rawFileName);
    writeFileSync(rawFullPath, rawBytes, 'utf8');
    rawRelPath = path.relative(process.cwd(), rawFullPath).replaceAll('\\', '/');
  }
  const normalizationBinding: Record<string, unknown> = {
    bindingVersion: NORMALIZATION_BINDING_VERSION,
    boundByTool: EXPECTED_BINDING_TOOL,
    operatorConfirmed: true,
    operatorId: 'synthetic-test-fixture',
    boundAtUtc: '2024-08-01T00:00:00Z',
    sourceRetrievalManifest: {
      fileName: rawFileName,
      relativePath: rawRelPath,
      sha256: rawManifestSha,
    },
    sourceCsv: {
      fileName: MODE_A_CSV_FILENAME_PATTERN.test(csvFileName)
        ? csvFileName
        : `${rawSeriesUpper}_vintages.csv`,
      sha256: csvSha,
    },
    canonicalPublicSeriesUrl:
      canonicalUrl ?? `https://alfred.stlouisfed.org/series?id=${rawSeriesUpper}`,
    officialIndicatorId: officialMapping?.indicatorId ?? cfgInput.indicatorId,
    officialSeriesId: officialMapping?.fredSeriesId?.toUpperCase() ?? rawSeriesUpper,
    officialObservationTransform: officialMapping?.observationTransform ?? 'level',
    normalizationConfigSha256,
  };
  return {
    ...(hasPublicUrl || !canonicalUrl ? manifest : { ...manifest, publicSeriesUrl: canonicalUrl }),
    normalizationConfig,
    normalizationConfigSha256,
    normalizationBinding,
  };
}

/**
 * Phase 5 -> Stage 4 -> Step 4.6.1
 * Focused CLI wrapper regression tests covering C1, C2, and C3 using synthetic
 * fixtures strictly inside isolated temporary directories.
 */

const SCRIPTS_DIR = path.resolve('local-backtest-data/scripts');
const BIND_ALFRED = path.join(SCRIPTS_DIR, 'bind-alfred-normalization.mjs');
const PARSE_ALFRED = path.join(SCRIPTS_DIR, 'parse-alfred-local.mjs');
const PARSE_FX = path.join(SCRIPTS_DIR, 'parse-fx-local.mjs');
const BUILD_BUNDLE = path.join(SCRIPTS_DIR, 'build-dataset-bundle.mjs');
const VALIDATE_BUNDLE = path.join(SCRIPTS_DIR, 'validate-bundle.mjs');

function runCli(scriptPath: string, args: string[], nodeArgs: string[] = []) {
  return spawnSync(process.execPath, [...nodeArgs, scriptPath, ...args], {
    encoding: 'utf8',
    timeout: 20_000,
  });
}

function writeBaseFixtures(dir: string) {
  mkdirSync(dir, { recursive: true });
  const nfpCsv = path.join(dir, 'nfp.csv');
  writeFileSync(
    nfpCsv,
    [
      'observation_date,vintage_date,value',
      '2023-11-01,2024-01-05,156850',
      '2023-12-01,2024-01-05,157000',
      '2023-11-01,2024-02-02,156850',
      '2023-12-01,2024-02-02,157020',
      '2024-01-01,2024-02-02,157220',
    ].join('\n'),
    'utf8',
  );

  const fxCsv = path.join(dir, 'eurusd.csv');
  writeFileSync(
    fxCsv,
    [
      'barStartRaw,barEndRaw,open,close',
      '2024-02-02T13:29:00Z,2024-02-02T13:30:00Z,1.0940,1.0942',
      '2024-02-02T13:30:00Z,2024-02-02T13:31:00Z,1.0943,1.0948',
      '2024-02-02T13:44:00Z,2024-02-02T13:45:00Z,1.0962,1.0965',
      '2024-02-02T13:59:00Z,2024-02-02T14:00:00Z,1.0968,1.0970',
      '2024-02-02T14:29:00Z,2024-02-02T14:30:00Z,1.0980,1.0981',
      '2024-02-02T17:29:00Z,2024-02-02T17:30:00Z,1.0992,1.0994',
    ].join('\n'),
    'utf8',
  );

  const anchorsPath = path.join(dir, 'anchors.json');
  writeFileSync(
    anchorsPath,
    JSON.stringify([
      {
        releaseId: 'usd-nfp__2024-01',
        indicatorId: 'usd-nfp',
        anchorTimestampUtc: '2024-02-02T13:30:00Z',
        anchorSource: 'source_published',
      },
    ]),
    'utf8',
  );

  const schedulesPath = path.join(dir, 'schedules.json');
  writeFileSync(
    schedulesPath,
    JSON.stringify([
      {
        releaseId: 'usd-nfp__2024-01',
        revisionNumber: 0,
        scheduledReleaseLocalEt: '2024-02-02T08:30:00',
        verifiedSourcePublishedUtc: '2024-02-02T13:30:00Z',
        verificationSourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
      },
    ]),
    'utf8',
  );

  return { nfpCsv, fxCsv, anchorsPath, schedulesPath };
}

function buildValidInputs(dir: string) {
  const { nfpCsv, fxCsv, anchorsPath, schedulesPath } = writeBaseFixtures(dir);
  const releasesJson = path.join(dir, 'nfp_drafts.json');
  const fxJson = path.join(dir, 'fx_eurusd.json');

  // Provide a clean verified retrieval manifest matching nfp.csv for end-to-end wrapper tests
  const nfpManifestPath = path.join(dir, 'PAYEMS_retrieval_manifest.json');
  const nfpSha = createHash('sha256').update(readFileSync(nfpCsv)).digest('hex');
  writeFileSync(
    nfpManifestPath,
    JSON.stringify(
      withNormConfig(
        {
          schemaVersion: '1.1',
          status: 'COMPLETED_CLEAN',
          seriesId: 'PAYEMS',
          vintageSnapshotMode: 'interval_expanded_from_output_type_1',
          snapshotSemantics: 'interval_expanded_history',
          isIncompleteDataset: false,
          isEmptyDataset: false,
          allValuesMissing: false,
          hasUsableNumericObservation: true,
          usableNumericObservationCount: 5,
          allowRejectedObservationsUsed: false,
          firstReleaseDatingVerified: true,
          safeForAutomaticFirstReleaseNormalization: true,
          warnings: [],
          rejectedObservations: [],
          outputCsv: {
            written: true,
            fileName: 'PAYEMS_vintages.csv',
            sha256: nfpSha,
            rowCount: 5,
            missingValueCount: 0,
            rejectedObservationCount: 0,
          },
        },
        {
          indicatorId: 'usd-nfp',
          seriesId: 'PAYEMS',
          startPeriod: '2024-01',
          endPeriod: '2024-01',
          sourceName: 'ALFRED Synthetic PAYEMS',
          sourceUrl: 'https://alfred.stlouisfed.org/series?id=PAYEMS',
        },
      ),
    ),
    'utf8',
  );

  const r1 = runCli(PARSE_ALFRED, [
    '--input', nfpCsv,
    '--manifest', nfpManifestPath,
    '--indicator-id', 'usd-nfp',
    '--source-name', 'ALFRED Synthetic PAYEMS',
    '--source-url', 'https://alfred.stlouisfed.org/series?id=PAYEMS',
    '--start-period', '2024-01',
    '--end-period', '2024-01',
    '--output', releasesJson,
  ]);
  expect(r1.status, r1.stderr).toBe(0);

  const r2 = runCli(PARSE_FX, [
    '--input', fxCsv,
    '--source', 'dukascopy',
    '--pair', 'EURUSD',
    '--source-name', 'Dukascopy Synthetic 1m',
    '--source-url', 'https://www.dukascopy.com/swiss/english/marketwatch/historical/',
    '--anchors', anchorsPath,
    '--download-confirmed-utc', '2024-07-15T12:00:00Z',
    '--confirm-download-timestamp',
    '--evaluation-as-of', '2024-08-01T00:00:00Z',
    '--output', fxJson,
  ]);
  expect(r2.status).toBe(0);

  return { nfpCsv, fxCsv, anchorsPath, schedulesPath, releasesJson, fxJson };
}

describe('Phase 5 -> Stage 4 -> Step 4.6.1: CLI wrapper hardening (C1-C3)', () => {
  let workDir: string;

  beforeEach(() => {
    workDir = mkdtempSync(path.join(tmpdir(), 'cli-step461-'));
    activeRawFixtureDir = path.join(workDir, '__synthetic_raw_manifests');
    mkdirSync(activeRawFixtureDir, { recursive: true });
  });

  afterEach(() => {
    activeRawFixtureDir = null;
    rmSync(workDir, { recursive: true, force: true });
  });

  describe('C2: parse-fx-local.mjs numeric flag validation', () => {
    it('rejects empty, whitespace, non-numeric, and negative values while allowing valid zero and positive values', () => {
      const { fxCsv, anchorsPath } = writeBaseFixtures(workDir);
      const baseArgs = (out: string) => [
        '--input', fxCsv,
        '--source', 'dukascopy',
        '--pair', 'EURUSD',
        '--source-name', 'Dukascopy Synthetic 1m',
        '--source-url', 'https://www.dukascopy.com/swiss/english/marketwatch/historical/',
        '--anchors', anchorsPath,
        '--download-confirmed-utc', '2024-07-15T12:00:00Z',
        '--confirm-download-timestamp',
        '--evaluation-as-of', '2024-08-01T00:00:00Z',
        '--output', out,
      ];

      const invalidValues = ['', '   ', 'abc', 'NaN', 'Infinity', '5m', '-1', '-0.5', '0x10'];
      for (const flag of ['--staleness-minutes', '--horizon-tolerance-minutes']) {
        for (let i = 0; i < invalidValues.length; i += 1) {
          const val = invalidValues[i];
          const out = path.join(workDir, `bad_${flag.slice(2)}_${i}.json`);
          const res = runCli(PARSE_FX, [...baseArgs(out), flag, val]);
          expect(res.status, `expected non-zero for ${flag}="${val}"`).toBe(1);
          expect(res.stderr).toContain(flag);
        }
      }

      // Valid zero for both flags must succeed and stay 0
      const zeroOut = path.join(workDir, 'fx_zero.json');
      const zeroRes = runCli(PARSE_FX, [
        ...baseArgs(zeroOut),
        '--staleness-minutes', '0',
        '--horizon-tolerance-minutes', '0',
      ]);
      expect(zeroRes.status).toBe(0);
      const zeroDoc = JSON.parse(readFileSync(zeroOut, 'utf8'));
      expect(zeroDoc.sidecarEntries[0].stalenessToleranceMinutes).toBe(0);

      // Valid positive decimal values must succeed
      const posOut = path.join(workDir, 'fx_pos.json');
      const posRes = runCli(PARSE_FX, [
        ...baseArgs(posOut),
        '--staleness-minutes', '2.5',
        '--horizon-tolerance-minutes', '1',
      ]);
      expect(posRes.status).toBe(0);
      const posDoc = JSON.parse(readFileSync(posOut, 'utf8'));
      expect(posDoc.sidecarEntries[0].stalenessToleranceMinutes).toBe(2.5);
    }, 15_000);
  });

  describe('C1: validate-bundle.mjs exit status on ok=false with empty errors', () => {
    it('exits 0 on normal warnings and exits 1 when validateBundle returns ok=false with errors=[]', () => {
      const { releasesJson, fxJson, schedulesPath } = buildValidInputs(workDir);
      const bundleDir = path.join(workDir, 'bundle');
      const buildRes = runCli(BUILD_BUNDLE, [
        '--dataset-id', 'cli-c1',
        '--releases', releasesJson,
        '--schedules', schedulesPath,
        '--fx', fxJson,
        '--evaluation-as-of', '2024-08-01T00:00:00Z',
        '--created-at', '2024-08-01T00:00:00Z',
        '--output-dir', bundleDir,
      ]);
      expect(buildRes.status).toBe(0);

      // Normal warning behavior (truthful null consensus -> PASS_WITH_WARNINGS) still exits 0
      const okReport = path.join(workDir, 'report_ok.json');
      const okRes = runCli(VALIDATE_BUNDLE, [
        '--dataset-id', 'cli-c1',
        '--json', path.join(bundleDir, 'dataset.json'),
        '--manifest', path.join(bundleDir, 'provenance_manifest.json'),
        '--evaluation-as-of', '2024-08-01T00:00:00Z',
        '--generated-at', '2024-08-01T00:00:00Z',
        '--output', okReport,
      ]);
      expect(okRes.status).toBe(0);
      expect(okRes.stdout).toContain('PASS_WITH_WARNINGS');
      expect(okRes.stdout).not.toContain('N2 sidecar integrity check');
      const okReportDoc = JSON.parse(readFileSync(okReport, 'utf8'));
      const r13Ok = okReportDoc.ruleChecks.find((c: { ruleId: string }) => c.ruleId === 'R13_VERIFIED_FIRST_RELEASE_PROVENANCE');
      expect(r13Ok?.status).toBe('PASS');

      // Use a temporary ESM loader hook to intercept tsImport('./lib/validator.ts') inside unmodified validate-bundle.mjs
      const mockHookPath = path.join(workDir, 'mock-validator-hook.mjs');
      const mockRegisterPath = path.join(workDir, 'register-mock-validator.mjs');
      const realTsxApiUrl = pathToFileURL(
        path.resolve('node_modules/tsx/dist/esm/api/index.mjs'),
      ).href;
      writeFileSync(
        mockHookPath,
        `export async function load(url, context, nextLoad) {
          if (url === ${JSON.stringify(realTsxApiUrl)}) {
            return {
              format: 'module',
              shortCircuit: true,
              source: \`
                import { tsImport as realTsImport } from ${JSON.stringify(realTsxApiUrl + '?real')};
                export async function tsImport(specifier, parentUrl) {
                  if (specifier === './lib/validator.ts') {
                    return {
                      validateBundle() {
                        return {
                          ok: false,
                          report: {
                            overallStatus: 'FAIL',
                            counts: {
                              releases: { input: 0, accepted: 0, rejected: 0, warnings: 0 },
                              forecasts: { input: 0, accepted: 0, rejected: 0, warnings: 0 },
                              marketSnapshots: { input: 0, accepted: 0, rejected: 0, warnings: 0 },
                            },
                            errors: [],
                            warnings: [],
                          },
                          jsonImportResult: { ok: false },
                          csvImportResult: null,
                          engineDryRunResult: null,
                        };
                      },
                    };
                  }
                  return realTsImport(specifier, parentUrl);
                }
              \`,
            };
          }
          if (url === ${JSON.stringify(realTsxApiUrl + '?real')}) {
            return nextLoad(${JSON.stringify(realTsxApiUrl)}, context);
          }
          return nextLoad(url, context);
        }\n`,
        'utf8',
      );
      writeFileSync(
        mockRegisterPath,
        `import { register } from 'node:module';
        register(${JSON.stringify(pathToFileURL(mockHookPath).href)});\n`,
        'utf8',
      );

      const failReport = path.join(workDir, 'report_c1_fail.json');
      const failRes = runCli(
        VALIDATE_BUNDLE,
        [
          '--dataset-id', 'cli-c1-empty-errors',
          '--json', path.join(bundleDir, 'dataset.json'),
          '--manifest', path.join(bundleDir, 'provenance_manifest.json'),
          '--evaluation-as-of', '2024-08-01T00:00:00Z',
          '--generated-at', '2024-08-01T00:00:00Z',
          '--output', failReport,
        ],
        ['--import', pathToFileURL(mockRegisterPath).href],
      );
      expect(failRes.status).toBe(1);
      expect(failRes.stderr).toContain('VALIDATION_FAILED');
    });
  });

  describe('C3: build-dataset-bundle.mjs staged write, rollback, and cleanup', () => {
    it('writes all 5 bundle files cleanly without leftover staging/backup directories', () => {
      const { releasesJson, fxJson, schedulesPath } = buildValidInputs(workDir);
      const bundleDir = path.join(workDir, 'clean_bundle');
      const res = runCli(BUILD_BUNDLE, [
        '--dataset-id', 'cli-c3-clean',
        '--releases', releasesJson,
        '--schedules', schedulesPath,
        '--fx', fxJson,
        '--evaluation-as-of', '2024-08-01T00:00:00Z',
        '--created-at', '2024-08-01T00:00:00Z',
        '--output-dir', bundleDir,
      ]);
      expect(res.status).toBe(0);
      expect(readdirSync(bundleDir).sort()).toEqual([
        'dataset.json',
        'forecasts.csv',
        'market_snapshots.csv',
        'provenance_manifest.json',
        'releases.csv',
      ]);
    });

    it('refuses directory target before touching existing files and leaves no temp directories', () => {
      const { releasesJson, fxJson, schedulesPath } = buildValidInputs(workDir);
      const bundleDir = path.join(workDir, 'dir_obstacle');
      mkdirSync(bundleDir, { recursive: true });
      writeFileSync(path.join(bundleDir, 'dataset.json'), '{"sentinel":true}\n', 'utf8');
      mkdirSync(path.join(bundleDir, 'releases.csv'));

      const res = runCli(BUILD_BUNDLE, [
        '--dataset-id', 'cli-c3-dir',
        '--releases', releasesJson,
        '--schedules', schedulesPath,
        '--fx', fxJson,
        '--evaluation-as-of', '2024-08-01T00:00:00Z',
        '--created-at', '2024-08-01T00:00:00Z',
        '--output-dir', bundleDir,
      ]);
      expect(res.status).toBe(1);
      expect(res.stderr).toContain('is a directory');
      expect(readFileSync(path.join(bundleDir, 'dataset.json'), 'utf8')).toBe('{"sentinel":true}\n');
      expect(readdirSync(bundleDir).filter((n) => n.startsWith('.bundle-'))).toEqual([]);
    });

    it('rolls back an existing valid bundle and cleans up temp directories if renameSync fails mid-replacement', async () => {
      const { releasesJson, fxJson, schedulesPath } = buildValidInputs(workDir);
      const bundleDir = path.join(workDir, 'rollback_bundle');

      // Initial valid bundle
      const initRes = runCli(BUILD_BUNDLE, [
        '--dataset-id', 'cli-c3-v1',
        '--releases', releasesJson,
        '--schedules', schedulesPath,
        '--fx', fxJson,
        '--evaluation-as-of', '2024-08-01T00:00:00Z',
        '--created-at', '2024-08-01T00:00:00Z',
        '--output-dir', bundleDir,
      ]);
      expect(initRes.status).toBe(0);
      const originalContents = Object.fromEntries(
        readdirSync(bundleDir).map((name) => [
          name,
          readFileSync(path.join(bundleDir, name), 'utf8'),
        ]),
      );

      // Inject a synthetic renameSync failure specifically when installing market_snapshots.csv
      const fsHookPath = path.join(workDir, 'fs-fail-hook.mjs');
      const fsRegisterPath = path.join(workDir, 'register-fs-fail.mjs');
      const fsKeys = Object.keys(await import('node:fs')).filter(
        (k) => k !== 'default' && k !== 'renameSync' && /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k),
      );
      const reExports = fsKeys.map((k) => `export const ${k} = realFs.${k};`).join('\n');
      writeFileSync(
        fsHookPath,
        `export async function load(url, context, nextLoad) {
          if (url === 'node:fs') {
            return {
              format: 'module',
              shortCircuit: true,
              source: \`
                const realFs = process.getBuiltinModule('node:fs');
                ${reExports}
                export function renameSync(src, dest) {
                  if (typeof src === 'string' && src.includes('.bundle-staging-') && typeof dest === 'string' && dest.endsWith('/market_snapshots.csv')) {
                    throw new Error('Simulated EIO during renameSync');
                  }
                  return realFs.renameSync(src, dest);
                }
                export default realFs;
              \`,
            };
          }
          return nextLoad(url, context);
        }\n`,
        'utf8',
      );
      writeFileSync(
        fsRegisterPath,
        `import { register } from 'node:module';
        register(${JSON.stringify(pathToFileURL(fsHookPath).href)});\n`,
        'utf8',
      );

      const failRes = runCli(
        BUILD_BUNDLE,
        [
          '--dataset-id', 'cli-c3-v2-fail',
          '--releases', releasesJson,
          '--schedules', schedulesPath,
          '--fx', fxJson,
          '--evaluation-as-of', '2024-08-01T00:00:00Z',
          '--created-at', '2024-08-01T00:00:00Z',
          '--output-dir', bundleDir,
        ],
        ['--import', pathToFileURL(fsRegisterPath).href],
      );
      expect(failRes.status).toBe(1);
      expect(failRes.stderr).toContain('Simulated EIO');

      // Existing v1 bundle must be fully restored and zero staging/backup dirs may remain
      expect(readdirSync(bundleDir).sort()).toEqual(Object.keys(originalContents).sort());
      for (const [name, content] of Object.entries(originalContents)) {
        expect(readFileSync(path.join(bundleDir, name), 'utf8')).toBe(content);
      }
    });
  });

  describe('H1 / R1 / R2: parse-alfred-local.mjs & build-dataset-bundle.mjs provenance gating', () => {
    function sha256Hex(text: string): string {
      return createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');
    }

    const csvText = [
      'observation_date,vintage_date,value',
      '2023-12-01,2024-02-02,157000',
      '2024-01-01,2024-02-02,157200',
      '',
    ].join('\n');

    it('blocks unmanifested/copied/renamed Mode B CSVs, malformed/ambiguous manifests, seriesId mismatch, unsafe flags, and diagnostic bundle handoff', () => {
      const outJson = path.join(workDir, 'out_h1.json');
      const baseArgs = (input: string, extra: string[] = [], indicatorId = 'usd-nfp') => [
        '--input', input,
        '--indicator-id', indicatorId,
        '--source-name', 'ALFRED Synthetic PAYEMS',
        '--source-url', 'https://alfred.stlouisfed.org/series?id=PAYEMS',
        '--start-period', '2024-01',
        '--end-period', '2024-01',
        '--output', outJson,
        ...extra,
      ];

      // 1. Direct Mode B filename blocked even with no manifest
      const pitPath = path.join(workDir, 'PAYEMS_point_in_time_snapshots.csv');
      writeFileSync(pitPath, csvText, 'utf8');
      const pitBlocked = runCli(PARSE_ALFRED, baseArgs(pitPath));
      expect(pitBlocked.status).toBe(1);
      expect(pitBlocked.stderr).toMatch(/Mode B point-in-time snapshot CSVs/i);

      // 2. R1: Mode B CSV copied to a separate directory and renamed with NO manifest MUST fail closed
      const isolatedCopyDir = path.join(workDir, 'isolated_copy');
      mkdirSync(isolatedCopyDir, { recursive: true });
      const copiedRenamedPath = path.join(isolatedCopyDir, 'totally_innocent.csv');
      writeFileSync(copiedRenamedPath, csvText, 'utf8');
      const copyBlocked = runCli(PARSE_ALFRED, baseArgs(copiedRenamedPath));
      expect(copyBlocked.status).toBe(1);
      expect(copyBlocked.stderr).toMatch(/no verifiable \*_retrieval_manifest\.json found/i);

      // 3. Malformed sibling manifest MUST NOT be silently ignored during fallback discovery
      const badSiblingDir = path.join(workDir, 'bad_sibling');
      mkdirSync(badSiblingDir, { recursive: true });
      const badSiblingCsv = path.join(badSiblingDir, 'renamed.csv');
      writeFileSync(badSiblingCsv, csvText, 'utf8');
      writeFileSync(path.join(badSiblingDir, 'PAYEMS_retrieval_manifest.json'), '{not-json', 'utf8');
      const badSiblingRes = runCli(PARSE_ALFRED, baseArgs(badSiblingCsv));
      expect(badSiblingRes.status).toBe(1);
      expect(badSiblingRes.stderr).toMatch(/Malformed sibling retrieval manifest/i);

      // 4. Ambiguous sibling manifests matching the same SHA-256 MUST fail closed
      const ambigDir = path.join(workDir, 'ambig_siblings');
      mkdirSync(ambigDir, { recursive: true });
      const ambigCsv = path.join(ambigDir, 'renamed.csv');
      writeFileSync(ambigCsv, csvText, 'utf8');
      const cleanBaseManifest = (seriesId = 'PAYEMS', overrides: Record<string, unknown> = {}) =>
        withNormConfig(
          {
            schemaVersion: '1.1',
            status: 'COMPLETED_CLEAN',
            seriesId,
            vintageSnapshotMode: 'interval_expanded_from_output_type_1',
            snapshotSemantics: 'interval_expanded_history',
            isIncompleteDataset: false,
            isEmptyDataset: false,
            allValuesMissing: false,
            hasUsableNumericObservation: true,
            usableNumericObservationCount: 2,
            allowRejectedObservationsUsed: false,
            firstReleaseDatingVerified: true,
            safeForAutomaticFirstReleaseNormalization: true,
            warnings: [],
            rejectedObservations: [],
            outputCsv: {
              written: true,
              fileName: 'PAYEMS_vintages.csv',
              sha256: sha256Hex(csvText),
              rowCount: 2,
              missingValueCount: 0,
              rejectedObservationCount: 0,
            },
            ...overrides,
          },
          {
            indicatorId: seriesId === 'UNRATE' ? 'usd-unrate' : seriesId === 'CPIAUCSL' ? 'usd-cpi-headline' : 'usd-nfp',
            seriesId,
            startPeriod: '2024-01',
            endPeriod: '2024-01',
            sourceName: `ALFRED Synthetic ${seriesId}`,
            sourceUrl: `https://alfred.stlouisfed.org/series?id=${seriesId}`,
          },
        );
      writeFileSync(path.join(ambigDir, 'A_retrieval_manifest.json'), JSON.stringify(cleanBaseManifest()), 'utf8');
      writeFileSync(path.join(ambigDir, 'B_retrieval_manifest.json'), JSON.stringify(cleanBaseManifest()), 'utf8');
      const ambigRes = runCli(PARSE_ALFRED, baseArgs(ambigCsv));
      expect(ambigRes.status).toBe(1);
      expect(ambigRes.stderr).toMatch(/Ambiguous sibling retrieval manifests/i);

      // 5. Renamed Mode B CSV sitting next to its PAYEMS_retrieval_manifest.json blocked via SHA-256 scan
      const renameDir = path.join(workDir, 'rename_bypass');
      mkdirSync(renameDir, { recursive: true });
      const renamedPath = path.join(renameDir, 'harmless_name.csv');
      writeFileSync(renamedPath, csvText, 'utf8');
      const modeBManifest = {
        schemaVersion: '1.1',
        status: 'COMPLETED_WITH_WARNINGS',
        seriesId: 'PAYEMS',
        publicSeriesUrl: 'https://alfred.stlouisfed.org/series?id=PAYEMS',
        vintageSnapshotMode: 'per_vintage_output_type_1',
        snapshotSemantics: 'point_in_time_as_of_vintage_not_first_release',
        isIncompleteDataset: false,
        isEmptyDataset: false,
        allValuesMissing: false,
        hasUsableNumericObservation: true,
        usableNumericObservationCount: 2,
        allowRejectedObservationsUsed: false,
        firstReleaseDatingVerified: false,
        safeForAutomaticFirstReleaseNormalization: false,
        warnings: [],
        rejectedObservations: [],
        outputCsv: {
          written: true,
          fileName: 'PAYEMS_point_in_time_snapshots.csv',
          sha256: sha256Hex(csvText),
          rowCount: 2,
          missingValueCount: 0,
          rejectedObservationCount: 0,
        },
      };
      writeFileSync(path.join(renameDir, 'PAYEMS_retrieval_manifest.json'), JSON.stringify(modeBManifest, null, 2), 'utf8');
      const renameBlocked = runCli(PARSE_ALFRED, baseArgs(renamedPath));
      expect(renameBlocked.status).toBe(1);
      expect(renameBlocked.stderr).toMatch(/vintageSnapshotMode=per_vintage_output_type_1/i);

      // 6. Explicit --manifest with written=false fails closed even with diagnostic opt-in
      const withheldManifestPath = path.join(workDir, 'withheld_retrieval_manifest.json');
      writeFileSync(
        withheldManifestPath,
        JSON.stringify({
          seriesId: 'PAYEMS',
          status: 'FAILED_WITH_REJECTED_OBSERVATIONS',
          isIncompleteDataset: true,
          firstReleaseDatingVerified: false,
          safeForAutomaticFirstReleaseNormalization: false,
          outputCsv: { written: false, sha256: null },
        }),
        'utf8',
      );
      const withheldBlocked = runCli(PARSE_ALFRED, baseArgs(renamedPath, ['--manifest', withheldManifestPath, '--allow-unsafe-alfred-input']));
      expect(withheldBlocked.status).toBe(1);
      expect(withheldBlocked.stderr).toMatch(/outputCsv\.written=false/i);

      // 7. Clean manifest dir for tamper, missing/bad JSON, seriesId mismatch, and individual unsafe flag tests
      const cleanDir = path.join(workDir, 'clean_manifest');
      mkdirSync(cleanDir, { recursive: true });
      const cleanCsvPath = path.join(cleanDir, 'PAYEMS_vintages.csv');
      writeFileSync(cleanCsvPath, csvText, 'utf8');
      const cleanManifestPath = path.join(cleanDir, 'PAYEMS_retrieval_manifest.json');

      // SHA-256 mismatch fails even WITH --allow-unsafe-alfred-input
      writeFileSync(
        cleanManifestPath,
        JSON.stringify(cleanBaseManifest('PAYEMS', {
          outputCsv: { written: true, fileName: 'PAYEMS_vintages.csv', sha256: sha256Hex(`${csvText}tampered`), rowCount: 2, missingValueCount: 0, rejectedObservationCount: 0 },
        })),
        'utf8',
      );
      const tamperedRes = runCli(PARSE_ALFRED, baseArgs(cleanCsvPath, ['--allow-unsafe-alfred-input']));
      expect(tamperedRes.status).toBe(1);
      expect(tamperedRes.stderr).toMatch(/SHA-256 mismatch/i);

      // SeriesId mismatch fails even WITH --allow-unsafe-alfred-input
      writeFileSync(cleanManifestPath, JSON.stringify(cleanBaseManifest('CPIAUCSL')), 'utf8');
      const mismatchSeriesRes = runCli(PARSE_ALFRED, baseArgs(cleanCsvPath, ['--allow-unsafe-alfred-input'], 'usd-nfp'));
      expect(mismatchSeriesRes.status).toBe(1);
      expect(mismatchSeriesRes.stderr).toMatch(/seriesId mismatch/i);

      // Individual unsafe flags each fail closed independently
      const unsafeCases: Array<[string, Record<string, unknown>, RegExp]> = [
        ['isIncompleteDataset', { isIncompleteDataset: true }, /isIncompleteDataset=true/],
        ['isEmptyDataset', { isEmptyDataset: true }, /isEmptyDataset=true/],
        ['allValuesMissing', { allValuesMissing: true }, /allValuesMissing=true/],
        ['hasUsableNumericObservation', { hasUsableNumericObservation: false }, /hasUsableNumericObservation=false/],
        ['firstReleaseDatingVerified', { firstReleaseDatingVerified: false }, /firstReleaseDatingVerified=false/],
        ['safeForAutomaticFirstReleaseNormalization', { safeForAutomaticFirstReleaseNormalization: false }, /safeForAutomaticFirstReleaseNormalization=false/],
      ];
      for (const [label, override, expectedPattern] of unsafeCases) {
        writeFileSync(cleanManifestPath, JSON.stringify(cleanBaseManifest('PAYEMS', override)), 'utf8');
        const res = runCli(PARSE_ALFRED, baseArgs(cleanCsvPath));
        expect(res.status, `Expected exit 1 for unsafe flag ${label}`).toBe(1);
        expect(res.stderr).toMatch(expectedPattern);
      }

      // Missing explicit --manifest or malformed JSON fails loudly
      const missingRes = runCli(PARSE_ALFRED, baseArgs(cleanCsvPath, ['--manifest', path.join(workDir, 'missing_retrieval_manifest.json')]));
      expect(missingRes.status).toBe(1);
      expect(missingRes.stderr).toMatch(/Manifest file not found/i);

      const badJsonManifest = path.join(workDir, 'bad_retrieval_manifest.json');
      writeFileSync(badJsonManifest, '{broken', 'utf8');
      const badJsonRes = runCli(PARSE_ALFRED, baseArgs(cleanCsvPath, ['--manifest', badJsonManifest]));
      expect(badJsonRes.status).toBe(1);
      expect(badJsonRes.stderr).toMatch(/Invalid JSON in retrieval manifest/i);

      // Valid clean manifest passes automatically with full verified provenance
      writeFileSync(cleanManifestPath, JSON.stringify(cleanBaseManifest('PAYEMS')), 'utf8');
      const okClean = runCli(PARSE_ALFRED, baseArgs(cleanCsvPath));
      expect(okClean.status, okClean.stderr).toBe(0);
      const okDoc = JSON.parse(readFileSync(outJson, 'utf8'));
      expect(okDoc.manifestVerification).toMatchObject({
        verified: true,
        safeForAutomaticFirstReleaseNormalization: true,
        diagnosticOnly: false,
        mode: 'auto_discovered',
        manifestSeriesId: 'PAYEMS',
        csvSha256Matches: true,
        seriesIdMatches: true,
        allowUnsafeAlfredInputUsed: false,
        warnings: [],
      });

      // 8. End-to-end R2: diagnostic Mode B parser output MUST be rejected by build-dataset-bundle.mjs by default,
      // and explicit --allow-unsafe-diagnostic-releases permanently marks bundle UNSAFE_DIAGNOSTIC_ONLY.
      const diagOutJson = path.join(workDir, 'diag_modeb_drafts.json');
      const diagOk = runCli(PARSE_ALFRED, [
        '--input', renamedPath,
        '--indicator-id', 'usd-nfp',
        '--source-name', 'ALFRED Synthetic PAYEMS',
        '--source-url', 'https://alfred.stlouisfed.org/series?id=PAYEMS',
        '--start-period', '2024-01',
        '--end-period', '2024-01',
        '--allow-unsafe-alfred-input',
        '--output', diagOutJson,
      ]);
      expect(diagOk.status, diagOk.stderr).toBe(0);
      expect(diagOk.stderr).toContain('diagnosticOnly=true');
      const diagDoc = JSON.parse(readFileSync(diagOutJson, 'utf8'));
      expect(diagDoc.manifestVerification).toMatchObject({
        verified: true,
        safeForAutomaticFirstReleaseNormalization: false,
        diagnosticOnly: true,
        mode: 'auto_discovered_by_sha256',
        allowUnsafeAlfredInputUsed: true,
      });

      const { fxJson, schedulesPath } = buildValidInputs(path.join(workDir, 'bundle_fixtures'));
      const blockedBundleDir = path.join(workDir, 'blocked_diag_bundle');
      const blockedBundleRes = runCli(BUILD_BUNDLE, [
        '--dataset-id', 'r2-blocked',
        '--releases', diagOutJson,
        '--schedules', schedulesPath,
        '--fx', fxJson,
        '--evaluation-as-of', '2024-08-01T00:00:00Z',
        '--created-at', '2024-08-01T00:00:00Z',
        '--output-dir', blockedBundleDir,
      ]);
      expect(blockedBundleRes.status).toBe(1);
      expect(blockedBundleRes.stderr).toMatch(/unverified or diagnostic-only provenance/i);
      expect(readdirSync(workDir)).not.toContain('blocked_diag_bundle');

      // Raw unmanifested release array passed straight to build-dataset-bundle.mjs is also rejected by default
      const bareReleasesPath = path.join(workDir, 'bare_releases.json');
      writeFileSync(bareReleasesPath, JSON.stringify(diagDoc.releases), 'utf8');
      const bareBlockedRes = runCli(BUILD_BUNDLE, [
        '--dataset-id', 'r2-bare-blocked',
        '--releases', bareReleasesPath,
        '--schedules', schedulesPath,
        '--fx', fxJson,
        '--evaluation-as-of', '2024-08-01T00:00:00Z',
        '--created-at', '2024-08-01T00:00:00Z',
        '--output-dir', blockedBundleDir,
      ]);
      expect(bareBlockedRes.status).toBe(1);
      expect(bareBlockedRes.stderr).toMatch(/missing manifestVerification provenance metadata/i);

      // Explicit --allow-unsafe-diagnostic-releases succeeds ONLY as clearly marked UNSAFE_DIAGNOSTIC_ONLY
      const diagBundleDir = path.join(workDir, 'diag_unsafe_bundle');
      const diagBundleRes = runCli(BUILD_BUNDLE, [
        '--dataset-id', 'r2-diag-unsafe',
        '--releases', diagOutJson,
        '--schedules', schedulesPath,
        '--fx', fxJson,
        '--evaluation-as-of', '2024-08-01T00:00:00Z',
        '--created-at', '2024-08-01T00:00:00Z',
        '--allow-unsafe-diagnostic-releases',
        '--output-dir', diagBundleDir,
      ]);
      expect(diagBundleRes.status, diagBundleRes.stderr).toBe(0);
      expect(diagBundleRes.stdout).toContain('OK_UNSAFE_DIAGNOSTIC_ONLY');
      expect(diagBundleRes.stderr).toContain('UNSAFE_DIAGNOSTIC_ONLY');
      const diagProv = JSON.parse(readFileSync(path.join(diagBundleDir, 'provenance_manifest.json'), 'utf8'));
      expect(diagProv.releaseProvenanceStatus).toBe('UNSAFE_DIAGNOSTIC_ONLY');
      expect(diagProv.safeForFirstReleaseBacktest).toBe(false);
      expect(diagProv.allowUnsafeDiagnosticReleasesUsed).toBe(true);
      expect(diagProv.unsafeDiagnosticReleaseInputs).toHaveLength(1);
      const diagDataset = JSON.parse(readFileSync(path.join(diagBundleDir, 'dataset.json'), 'utf8'));
      expect(diagDataset.releases[0].revision.sourceName).toContain('[UNSAFE_DIAGNOSTIC_ONLY]');

      // M5: validate-bundle.mjs & validator.ts MUST reject UNSAFE_DIAGNOSTIC_ONLY bundles end-to-end
      const diagValReport = path.join(workDir, 'diag_val_report.json');
      const diagValRes = runCli(VALIDATE_BUNDLE, [
        '--dataset-id', 'r2-diag-unsafe',
        '--json', path.join(diagBundleDir, 'dataset.json'),
        '--manifest', path.join(diagBundleDir, 'provenance_manifest.json'),
        '--releases-csv', path.join(diagBundleDir, 'releases.csv'),
        '--forecasts-csv', path.join(diagBundleDir, 'forecasts.csv'),
        '--market-snapshots-csv', path.join(diagBundleDir, 'market_snapshots.csv'),
        '--evaluation-as-of', '2024-08-01T00:00:00Z',
        '--generated-at', '2024-08-01T00:00:00Z',
        '--output', diagValReport,
      ]);
      expect(diagValRes.status).toBe(1);
      const diagValDoc = JSON.parse(readFileSync(diagValReport, 'utf8'));
      expect(diagValDoc.overallStatus).toBe('FAIL');
      const r13Fail = diagValDoc.ruleChecks.find((c: { ruleId: string }) => c.ruleId === 'R13_VERIFIED_FIRST_RELEASE_PROVENANCE');
      expect(r13Fail?.status).toBe('FAIL');
      const errCodes = diagValDoc.errors.map((e: { code: string }) => e.code);
      expect(errCodes).toContain('UNSAFE_DIAGNOSTIC_PROVENANCE');
      expect(errCodes).toContain('UNSAFE_FIRST_RELEASE_BACKTEST');
      expect(errCodes).toContain('UNSAFE_DIAGNOSTIC_OPT_IN_USED');
      expect(errCodes).toContain('UNSAFE_DIAGNOSTIC_INPUTS_PRESENT');
      expect(errCodes).toContain('UNSAFE_DIAGNOSTIC_RELEASE_MARKER');

      // M5: Tampering provenance_manifest.json alone while leaving [UNSAFE_DIAGNOSTIC_ONLY] in dataset.json MUST still FAIL
      const cleanStubProv = {
        ...diagProv,
        releaseProvenanceStatus: 'VERIFIED_FIRST_RELEASE',
        safeForFirstReleaseBacktest: true,
        allowUnsafeDiagnosticReleasesUsed: false,
        unsafeDiagnosticReleaseInputs: [],
      };
      const tamperedProvPath = path.join(workDir, 'tampered_clean_prov.json');
      writeFileSync(tamperedProvPath, JSON.stringify(cleanStubProv, null, 2), 'utf8');
      const markerOnlyReport = path.join(workDir, 'marker_only_report.json');
      const markerOnlyRes = runCli(VALIDATE_BUNDLE, [
        '--dataset-id', 'r2-diag-unsafe',
        '--json', path.join(diagBundleDir, 'dataset.json'),
        '--manifest', tamperedProvPath,
        '--evaluation-as-of', '2024-08-01T00:00:00Z',
        '--generated-at', '2024-08-01T00:00:00Z',
        '--output', markerOnlyReport,
      ]);
      expect(markerOnlyRes.status).toBe(1);
      const markerOnlyDoc = JSON.parse(readFileSync(markerOnlyReport, 'utf8'));
      expect(markerOnlyDoc.overallStatus).toBe('FAIL');
      expect(markerOnlyDoc.errors.map((e: { code: string }) => e.code)).toContain('UNSAFE_DIAGNOSTIC_RELEASE_MARKER');
    }, 20_000);

    it('enforces Step 4.7.3.8 M1 allowlists/CSV cross-checks, M2 invalid sibling schemas, and L3 bundle forged manifestVerification rejection', () => {
      const outJson = path.join(workDir, 'out_s4738.json');
      const baseArgs = (input: string, extra: string[] = [], indicatorId = 'usd-nfp') => [
        '--input', input,
        '--indicator-id', indicatorId,
        '--source-name', 'ALFRED Synthetic PAYEMS',
        '--source-url', 'https://alfred.stlouisfed.org/series?id=PAYEMS',
        '--start-period', '2024-01',
        '--end-period', '2024-01',
        '--output', outJson,
        ...extra,
      ];
      const makeCleanManifest = (sha: string, rowCount = 2, overrides: Record<string, unknown> = {}) =>
        withNormConfig(
          {
            schemaVersion: '1.1',
            status: 'COMPLETED_CLEAN',
            seriesId: 'PAYEMS',
            vintageSnapshotMode: 'interval_expanded_from_output_type_1',
            snapshotSemantics: 'interval_expanded_history',
            isIncompleteDataset: false,
            isEmptyDataset: false,
            allValuesMissing: false,
            hasUsableNumericObservation: true,
            usableNumericObservationCount: rowCount,
            allowRejectedObservationsUsed: false,
            firstReleaseDatingVerified: true,
            safeForAutomaticFirstReleaseNormalization: true,
            warnings: [],
            rejectedObservations: [],
            outputCsv: {
              written: true,
              fileName: 'PAYEMS_vintages.csv',
              sha256: sha,
              rowCount,
              missingValueCount: 0,
              rejectedObservationCount: 0,
            },
            ...overrides,
          },
          {
            indicatorId: 'usd-nfp',
            seriesId: 'PAYEMS',
            startPeriod: '2024-01',
            endPeriod: '2024-01',
            sourceName: 'ALFRED Synthetic PAYEMS',
            sourceUrl: 'https://alfred.stlouisfed.org/series?id=PAYEMS',
          },
        );

      // M2: Valid JSON that is NOT a valid retrieval manifest schema must fail closed during sibling discovery
      const badSchemaDir = path.join(workDir, 'm2_bad_schema');
      mkdirSync(badSchemaDir, { recursive: true });
      const m2Csv = path.join(badSchemaDir, 'renamed.csv');
      writeFileSync(m2Csv, csvText, 'utf8');
      for (const [label, body] of [
        ['null', 'null'],
        ['array', '[]'],
        ['empty-object', '{}'],
        ['missing-sha-when-written', JSON.stringify({ seriesId: 'PAYEMS', outputCsv: { written: true } })],
      ] as const) {
        writeFileSync(path.join(badSchemaDir, 'PAYEMS_retrieval_manifest.json'), body, 'utf8');
        const res = runCli(PARSE_ALFRED, baseArgs(m2Csv));
        expect(res.status, `M2 expected exit 1 for ${label}`).toBe(1);
        expect(res.stderr).toMatch(/Malformed sibling retrieval manifest/i);
      }

      // M1: Strict manifest field/allowlist checks fail closed independently
      const m1Dir = path.join(workDir, 'm1_strict');
      mkdirSync(m1Dir, { recursive: true });
      const m1Csv = path.join(m1Dir, 'PAYEMS_vintages.csv');
      writeFileSync(m1Csv, csvText, 'utf8');
      const m1ManifestPath = path.join(m1Dir, 'PAYEMS_retrieval_manifest.json');
      const m1Sha = sha256Hex(csvText);

      const m1Cases: Array<[string, Record<string, unknown>, RegExp]> = [
        ['wrong-status', { status: 'FAILED_FETCH_ERROR' }, /status=FAILED_FETCH_ERROR/],
        ['missing-status', { status: undefined }, /status=undefined/],
        ['unknown-mode', { vintageSnapshotMode: 'custom_mode_v2' }, /vintageSnapshotMode=custom_mode_v2/],
        ['unknown-semantics', { snapshotSemantics: 'mystery_history' }, /snapshotSemantics=mystery_history/],
        ['omitted-isEmptyDataset', { isEmptyDataset: undefined }, /isEmptyDataset=undefined/],
        ['omitted-allValuesMissing', { allValuesMissing: undefined }, /allValuesMissing=undefined/],
        ['omitted-hasUsable', { hasUsableNumericObservation: undefined }, /hasUsableNumericObservation=undefined/],
        ['allowRejected-true', { allowRejectedObservationsUsed: true }, /allowRejectedObservationsUsed=true/],
        ['non-zero-rejectedCount', { outputCsv: { written: true, fileName: 'PAYEMS_vintages.csv', sha256: m1Sha, rowCount: 2, missingValueCount: 0, rejectedObservationCount: 1 } }, /rejectedObservationCount=1/],
        ['non-empty-rejectedObs', { rejectedObservations: [{ code: 'BAD' }] }, /rejectedObservations=length:1/],
        ['non-empty-warnings', { warnings: [{ code: 'CLAMPED_START_BOUNDARY' }] }, /warnings=CLAMPED_START_BOUNDARY/],
        ['rowCount-inconsistent', { outputCsv: { written: true, fileName: 'PAYEMS_vintages.csv', sha256: m1Sha, rowCount: 99, missingValueCount: 0, rejectedObservationCount: 0 } }, /manifest count inconsistency/i],
        ['rowCount-csv-mismatch', { usableNumericObservationCount: 99, outputCsv: { written: true, fileName: 'PAYEMS_vintages.csv', sha256: m1Sha, rowCount: 99, missingValueCount: 0, rejectedObservationCount: 0 } }, /rowCount mismatch/i],
      ];
      for (const [label, override, pattern] of m1Cases) {
        const doc = makeCleanManifest(m1Sha, 2, override);
        for (const [k, v] of Object.entries(doc)) {
          if (v === undefined) delete (doc as Record<string, unknown>)[k];
        }
        writeFileSync(m1ManifestPath, JSON.stringify(doc), 'utf8');
        const res = runCli(PARSE_ALFRED, baseArgs(m1Csv));
        expect(res.status, `M1 expected exit 1 for ${label}`).toBe(1);
        expect(res.stderr, `M1 pattern mismatch for ${label}`).toMatch(pattern);
      }

      // M1: All-missing CSV paired with a forged clean manifest MUST fail closed
      const forgedDir = path.join(workDir, 'm1_forged_all_missing');
      mkdirSync(forgedDir, { recursive: true });
      const forgedCsvText = [
        'observation_date,vintage_date,value',
        '2023-12-01,2024-02-02,',
        '2024-01-01,2024-02-02,.',
        '',
      ].join('\n');
      const forgedCsvPath = path.join(forgedDir, 'PAYEMS_vintages.csv');
      writeFileSync(forgedCsvPath, forgedCsvText, 'utf8');
      writeFileSync(
        path.join(forgedDir, 'PAYEMS_retrieval_manifest.json'),
        JSON.stringify(makeCleanManifest(sha256Hex(forgedCsvText), 2)),
        'utf8',
      );
      const forgedRes = runCli(PARSE_ALFRED, baseArgs(forgedCsvPath));
      expect(forgedRes.status).toBe(1);
      expect(forgedRes.stderr).toMatch(/0 usable numeric observations/i);

      // L3: Forged / incomplete / tampered manifestVerification rejected by build-dataset-bundle.mjs
      const { releasesJson, fxJson, schedulesPath } = buildValidInputs(path.join(workDir, 'l3_fixtures'));
      const cleanDrafts = JSON.parse(readFileSync(releasesJson, 'utf8'));
      const l3BundleDir = path.join(workDir, 'l3_blocked_bundle');
      const l3Cases: Array<[string, Record<string, unknown>, RegExp]> = [
        ['mode-none', { mode: 'none' }, /mode=none/],
        ['missing-manifestSeriesId', { manifestSeriesId: '' }, /manifestSeriesId=/],
        ['bad-manifestSha256', { manifestSha256: 'deadbeef' }, /manifestSha256=deadbeef/],
        ['missing-manifestPath', { manifestPath: '' }, /manifestPath=/],
        ['nonexistent-manifestPath', { manifestPath: path.join(workDir, 'no_such_retrieval_manifest.json') }, /does not exist/],
        ['tampered-manifestSha256', { manifestSha256: '0'.repeat(64) }, /SHA-256 mismatch/],
        ['bad-csvObservationCheck', { csvObservationCheck: { isEmptyDataset: false, allValuesMissing: true, hasUsableNumericObservation: false, usableNumericObservationCount: 0 } }, /csvObservationCheck invalid/i],
      ];
      for (const [label, override, pattern] of l3Cases) {
        const badDraftsPath = path.join(workDir, `l3_drafts_${label}.json`);
        writeFileSync(
          badDraftsPath,
          JSON.stringify({
            ...cleanDrafts,
            manifestVerification: {
              ...cleanDrafts.manifestVerification,
              ...override,
            },
          }),
          'utf8',
        );
        const res = runCli(BUILD_BUNDLE, [
          '--dataset-id', `l3-${label}`,
          '--releases', badDraftsPath,
          '--schedules', schedulesPath,
          '--fx', fxJson,
          '--evaluation-as-of', '2024-08-01T00:00:00Z',
          '--created-at', '2024-08-01T00:00:00Z',
          '--output-dir', l3BundleDir,
        ]);
        expect(res.status, `L3 expected exit 1 for ${label}`).toBe(1);
        expect(res.stderr, `L3 pattern mismatch for ${label}`).toMatch(pattern);
      }
    }, 20_000);

    it('enforces Step 4.7.3.10 consolidated H1/M1/L3/L4 hardening, zero validity, dot token rejection, and mixed clean+diagnostic gating', async () => {
      const outJson = path.join(workDir, 'out_s47310.json');
      const baseArgs = (input: string, extra: string[] = [], indicatorId = 'usd-nfp') => [
        '--input', input,
        '--indicator-id', indicatorId,
        '--source-name', 'ALFRED Synthetic PAYEMS',
        '--source-url', 'https://alfred.stlouisfed.org/series?id=PAYEMS',
        '--start-period', '2024-01',
        '--end-period', '2024-01',
        '--output', outJson,
        ...extra,
      ];
      const makeCleanManifest = (sha: string, rowCount: number, missingValueCount = 0, usable = rowCount - missingValueCount, overrides: Record<string, unknown> = {}) => {
        const sid = typeof overrides.seriesId === 'string' ? overrides.seriesId : 'PAYEMS';
        const indId = sid === 'UNRATE' ? 'usd-unrate' : sid === 'CPIAUCSL' ? 'usd-cpi-headline' : 'usd-nfp';
        return withNormConfig(
          {
            schemaVersion: '1.1',
            status: 'COMPLETED_CLEAN',
            seriesId: 'PAYEMS',
            vintageSnapshotMode: 'interval_expanded_from_output_type_1',
            snapshotSemantics: 'interval_expanded_history',
            isIncompleteDataset: false,
            isEmptyDataset: false,
            allValuesMissing: false,
            hasUsableNumericObservation: true,
            usableNumericObservationCount: usable,
            allowRejectedObservationsUsed: false,
            firstReleaseDatingVerified: true,
            safeForAutomaticFirstReleaseNormalization: true,
            warnings: [],
            rejectedObservations: [],
            outputCsv: {
              written: true,
              fileName: 'PAYEMS_vintages.csv',
              sha256: sha,
              rowCount,
              missingValueCount,
              rejectedObservationCount: 0,
            },
            ...overrides,
          },
          {
            indicatorId: indId,
            seriesId: sid,
            startPeriod: '2024-01',
            endPeriod: '2024-01',
            sourceName: `ALFRED Synthetic ${sid}`,
            sourceUrl: `https://alfred.stlouisfed.org/series?id=${sid}`,
          },
        );
      };

      // L4: Sibling manifest missing required non-empty status MUST fail closed during discovery
      const l4Dir = path.join(workDir, 's47310_l4_sibling');
      mkdirSync(l4Dir, { recursive: true });
      const l4Csv = path.join(l4Dir, 'renamed.csv');
      writeFileSync(l4Csv, csvText, 'utf8');
      writeFileSync(
        path.join(l4Dir, 'PAYEMS_retrieval_manifest.json'),
        JSON.stringify({
          seriesId: 'PAYEMS',
          outputCsv: { written: true, sha256: sha256Hex(csvText) },
        }),
        'utf8',
      );
      const l4Res = runCli(PARSE_ALFRED, baseArgs(l4Csv));
      expect(l4Res.status).toBe(1);
      expect(l4Res.stderr).toMatch(/Malformed sibling retrieval manifest/i);

      // M1: Omitted/forged/fractional/negative counts, non-array warnings/rejectedObservations
      const m1Dir = path.join(workDir, 's47310_m1');
      mkdirSync(m1Dir, { recursive: true });
      const m1Csv = path.join(m1Dir, 'PAYEMS_vintages.csv');
      writeFileSync(m1Csv, csvText, 'utf8');
      const m1Sha = sha256Hex(csvText);
      const m1ManifestPath = path.join(m1Dir, 'PAYEMS_retrieval_manifest.json');
      const m1InvalidCases: Array<[string, Record<string, unknown>, RegExp]> = [
        ['omitted-rowCount', { outputCsv: { written: true, fileName: 'PAYEMS_vintages.csv', sha256: m1Sha, missingValueCount: 0, rejectedObservationCount: 0 } }, /rowCount/i],
        ['omitted-missingValueCount', { outputCsv: { written: true, fileName: 'PAYEMS_vintages.csv', sha256: m1Sha, rowCount: 2, rejectedObservationCount: 0 } }, /missingValueCount/i],
        ['omitted-usableCount', { usableNumericObservationCount: undefined }, /usableNumericObservationCount/i],
        ['forged-usable-999', { usableNumericObservationCount: 999 }, /usableNumericObservationCount/i],
        ['forged-missing-999', { outputCsv: { written: true, fileName: 'PAYEMS_vintages.csv', sha256: m1Sha, rowCount: 2, missingValueCount: 999, rejectedObservationCount: 0 } }, /missingValueCount/i],
        ['fractional-usable', { usableNumericObservationCount: 1.5 }, /usableNumericObservationCount/i],
        ['negative-missing', { outputCsv: { written: true, fileName: 'PAYEMS_vintages.csv', sha256: m1Sha, rowCount: 2, missingValueCount: -1, rejectedObservationCount: 0 } }, /missingValueCount/i],
        ['non-array-warnings', { warnings: 'none' }, /warnings/i],
        ['non-array-rejectedObservations', { rejectedObservations: {} }, /rejectedObservations/i],
      ];
      for (const [label, override, pattern] of m1InvalidCases) {
        const doc = makeCleanManifest(m1Sha, 2, 0, 2, override);
        for (const [k, v] of Object.entries(doc)) {
          if (v === undefined) delete (doc as Record<string, unknown>)[k];
        }
        writeFileSync(m1ManifestPath, JSON.stringify(doc), 'utf8');
        const res = runCli(PARSE_ALFRED, baseArgs(m1Csv));
        expect(res.status, `M1 expected exit 1 for ${label}`).toBe(1);
        expect(res.stderr, `M1 stderr mismatch for ${label}`).toMatch(pattern);
      }

      // M1: Empty 0-row CSV with forged clean manifest MUST fail closed
      const emptyDir = path.join(workDir, 's47310_empty_csv');
      mkdirSync(emptyDir, { recursive: true });
      const emptyCsvText = 'observation_date,vintage_date,value\n';
      const emptyCsvPath = path.join(emptyDir, 'PAYEMS_vintages.csv');
      writeFileSync(emptyCsvPath, emptyCsvText, 'utf8');
      writeFileSync(
        path.join(emptyDir, 'PAYEMS_retrieval_manifest.json'),
        JSON.stringify(makeCleanManifest(sha256Hex(emptyCsvText), 2, 0, 2)),
        'utf8',
      );
      const emptyRes = runCli(PARSE_ALFRED, baseArgs(emptyCsvPath));
      expect(emptyRes.status).toBe(1);
      expect(emptyRes.stderr).toMatch(/empty|0 usable/i);

      // M1 / L1: CSV containing '.' token must fail closed explicitly (not silently skipped)
      const dotDir = path.join(workDir, 's47310_dot_token');
      mkdirSync(dotDir, { recursive: true });
      const dotCsvText = [
        'observation_date,vintage_date,value',
        '2023-12-01,2024-02-02,157000',
        '2024-01-01,2024-02-02,.',
        '',
      ].join('\n');
      const dotCsvPath = path.join(dotDir, 'PAYEMS_vintages.csv');
      writeFileSync(dotCsvPath, dotCsvText, 'utf8');
      writeFileSync(
        path.join(dotDir, 'PAYEMS_retrieval_manifest.json'),
        JSON.stringify(makeCleanManifest(sha256Hex(dotCsvText), 2, 1, 1)),
        'utf8',
      );
      const dotRes = runCli(PARSE_ALFRED, baseArgs(dotCsvPath));
      expect(dotRes.status).toBe(1);
      expect(dotRes.stderr).toMatch(/dotMissingTokenCount|invalid/i);

      // Numeric zero (0) MUST remain a valid numeric observation in clean Mode A ingestion
      const zeroDir = path.join(workDir, 's47310_zero_valid');
      mkdirSync(zeroDir, { recursive: true });
      const zeroCsvText = [
        'observation_date,vintage_date,value',
        '2023-12-01,2024-02-02,0',
        '2024-01-01,2024-02-02,0',
        '',
      ].join('\n');
      const zeroCsvPath = path.join(zeroDir, 'UNRATE_vintages.csv');
      writeFileSync(zeroCsvPath, zeroCsvText, 'utf8');
      writeFileSync(
        path.join(zeroDir, 'UNRATE_retrieval_manifest.json'),
        JSON.stringify(makeCleanManifest(sha256Hex(zeroCsvText), 2, 0, 2, {
          seriesId: 'UNRATE',
          outputCsv: {
            written: true,
            fileName: 'UNRATE_vintages.csv',
            sha256: sha256Hex(zeroCsvText),
            rowCount: 2,
            missingValueCount: 0,
            rejectedObservationCount: 0,
          },
        })),
        'utf8',
      );
      const zeroOutJson = path.join(workDir, 'unrate_zero_drafts.json');
      const zeroRes = runCli(PARSE_ALFRED, [
        '--input', zeroCsvPath,
        '--indicator-id', 'usd-unrate',
        '--source-name', 'ALFRED Synthetic UNRATE',
        '--source-url', 'https://alfred.stlouisfed.org/series?id=UNRATE',
        '--start-period', '2024-01',
        '--end-period', '2024-01',
        '--output', zeroOutJson,
      ]);
      expect(zeroRes.status, zeroRes.stderr).toBe(0);
      const zeroDoc = JSON.parse(readFileSync(zeroOutJson, 'utf8'));
      expect(zeroDoc.releases[0].actualValue).toBe(0);
      expect(zeroDoc.manifestVerification.csvObservationCheck).toMatchObject({
        rowCount: 2,
        usableNumericObservationCount: 2,
        missingValueCount: 0,
        invalidValueCount: 0,
        dotMissingTokenCount: 0,
      });

      // H1: build-dataset-bundle.mjs MUST inspect & fully validate the actual retrieval manifest referenced by manifestPath
      const { releasesJson, fxJson, schedulesPath } = buildValidInputs(path.join(workDir, 'h1_fixtures'));
      const cleanDrafts = JSON.parse(readFileSync(releasesJson, 'utf8'));
      const h1BundleDir = path.join(workDir, 'h1_blocked_bundle');

      // H1-a: Forged manifestVerification pointing at a real Mode B manifest (with and without csvObservationCheck)
      const realModeBManifestPath = path.join(workDir, 'REAL_MODEB_retrieval_manifest.json');
      const modeBText = JSON.stringify({
        schemaVersion: '1.1',
        status: 'COMPLETED_WITH_WARNINGS',
        seriesId: 'PAYEMS',
        vintageSnapshotMode: 'per_vintage_output_type_1',
        snapshotSemantics: 'point_in_time_as_of_vintage_not_first_release',
        isIncompleteDataset: false,
        isEmptyDataset: false,
        allValuesMissing: false,
        hasUsableNumericObservation: true,
        usableNumericObservationCount: 5,
        allowRejectedObservationsUsed: false,
        firstReleaseDatingVerified: false,
        safeForAutomaticFirstReleaseNormalization: false,
        warnings: [{ code: 'POINT_IN_TIME_CLAMPED_VINTAGES' }],
        rejectedObservations: [],
        outputCsv: {
          written: true,
          fileName: 'PAYEMS_point_in_time_snapshots.csv',
          sha256: cleanDrafts.inputFile.sha256,
          rowCount: 5,
          missingValueCount: 0,
          rejectedObservationCount: 0,
        },
      });
      writeFileSync(realModeBManifestPath, modeBText, 'utf8');
      const modeBSha = sha256Hex(modeBText);

      // H1-b: README.md with real SHA-256 and fractional usableNumericObservationCount: 0.5
      const readmePath = path.join(workDir, 'README.md');
      const readmeText = '# Not a manifest\n';
      writeFileSync(readmePath, readmeText, 'utf8');
      const readmeSha = sha256Hex(readmeText);

      // H1-c: Point-in-time CSV filename in inputFile
      const pitCsvCopy = path.join(workDir, 'PAYEMS_point_in_time_snapshots.csv');
      writeFileSync(pitCsvCopy, readFileSync(path.join(workDir, 'h1_fixtures', 'nfp.csv')), 'utf8');

      // H1-d: Tampered CSV copy on disk (SHA mismatch against manifest.outputCsv.sha256)
      const tamperedCsvCopy = path.join(workDir, 'tampered_nfp.csv');
      writeFileSync(tamperedCsvCopy, `${readFileSync(path.join(workDir, 'h1_fixtures', 'nfp.csv'), 'utf8')}\n2024-02-01,2024-02-02,158000\n`, 'utf8');

      const h1Cases: Array<[string, Record<string, unknown>, RegExp]> = [
        [
          'modeb-no-csvCheck',
          {
            manifestVerification: {
              ...cleanDrafts.manifestVerification,
              manifestPath: realModeBManifestPath,
              manifestSha256: modeBSha,
              csvObservationCheck: undefined,
            },
          },
          /csvObservationCheck/i,
        ],
        [
          'modeb-with-csvCheck',
          {
            manifestVerification: {
              ...cleanDrafts.manifestVerification,
              manifestPath: realModeBManifestPath,
              manifestSha256: modeBSha,
            },
          },
          /per_vintage_output_type_1|safeForAutomaticFirstReleaseNormalization/i,
        ],
        [
          'readme-manifest-fractional-count',
          {
            manifestVerification: {
              ...cleanDrafts.manifestVerification,
              manifestPath: readmePath,
              manifestSha256: readmeSha,
              csvObservationCheck: {
                rowCount: 5,
                usableNumericObservationCount: 0.5,
                missingValueCount: 0,
                invalidValueCount: 0,
                dotMissingTokenCount: 0,
                isEmptyDataset: false,
                allValuesMissing: false,
                hasUsableNumericObservation: true,
              },
            },
          },
          /csvObservationCheck|_retrieval_manifest\.json/i,
        ],
        [
          'mismatched-csvObservationCheck-counts',
          {
            manifestVerification: {
              ...cleanDrafts.manifestVerification,
              csvObservationCheck: {
                rowCount: 99,
                usableNumericObservationCount: 99,
                missingValueCount: 0,
                invalidValueCount: 0,
                dotMissingTokenCount: 0,
                isEmptyDataset: false,
                allValuesMissing: false,
                hasUsableNumericObservation: true,
              },
            },
          },
          /rowCount|mismatch/i,
        ],
        [
          'pit-inputFile-filename',
          {
            inputFile: {
              ...cleanDrafts.inputFile,
              relativePath: path.relative(process.cwd(), pitCsvCopy),
            },
          },
          /point_in_time_snapshots|Mode B/i,
        ],
        [
          'tampered-inputFile-on-disk',
          {
            inputFile: {
              ...cleanDrafts.inputFile,
              relativePath: path.relative(process.cwd(), tamperedCsvCopy),
            },
          },
          /SHA-256 mismatch/i,
        ],
        [
          'release-indicator-series-mismatch',
          {
            releases: cleanDrafts.releases.map((r: Record<string, unknown>) => ({
              ...r,
              indicatorId: 'usd-unrate',
            })),
          },
          /maps to.*UNRATE.*PAYEMS|mismatch/i,
        ],
      ];

      for (const [label, patch, pattern] of h1Cases) {
        const draftsObj = { ...cleanDrafts, ...patch };
        if (draftsObj.manifestVerification && 'csvObservationCheck' in draftsObj.manifestVerification && draftsObj.manifestVerification.csvObservationCheck === undefined) {
          delete draftsObj.manifestVerification.csvObservationCheck;
        }
        const draftsPath = path.join(workDir, `h1_drafts_${label}.json`);
        writeFileSync(draftsPath, JSON.stringify(draftsObj), 'utf8');
        const res = runCli(BUILD_BUNDLE, [
          '--dataset-id', `h1-${label}`,
          '--releases', draftsPath,
          '--schedules', schedulesPath,
          '--fx', fxJson,
          '--evaluation-as-of', '2024-08-01T00:00:00Z',
          '--created-at', '2024-08-01T00:00:00Z',
          '--output-dir', h1BundleDir,
        ]);
        expect(res.status, `H1 expected exit 1 for ${label}`).toBe(1);
        expect(res.stderr, `H1 stderr mismatch for ${label}`).toMatch(pattern);
      }

      // L3: validate-bundle.mjs & validator.ts handle null provenanceManifest cleanly without TypeError
      const cleanBundleDir = path.join(workDir, 's47310_clean_bundle');
      const cleanBuildRes = runCli(BUILD_BUNDLE, [
        '--dataset-id', 's47310-clean',
        '--releases', releasesJson,
        '--schedules', schedulesPath,
        '--fx', fxJson,
        '--evaluation-as-of', '2024-08-01T00:00:00Z',
        '--created-at', '2024-08-01T00:00:00Z',
        '--output-dir', cleanBundleDir,
      ]);
      expect(cleanBuildRes.status, cleanBuildRes.stderr).toBe(0);

      const nullManifestPath = path.join(workDir, 'null_prov_manifest.json');
      writeFileSync(nullManifestPath, 'null\n', 'utf8');
      const nullValRes = runCli(VALIDATE_BUNDLE, [
        '--dataset-id', 's47310-null-prov',
        '--json', path.join(cleanBundleDir, 'dataset.json'),
        '--manifest', nullManifestPath,
        '--evaluation-as-of', '2024-08-01T00:00:00Z',
        '--generated-at', '2024-08-01T00:00:00Z',
        '--output', path.join(workDir, 'null_prov_report.json'),
      ]);
      expect(nullValRes.status).toBe(1);
      expect(nullValRes.stderr).not.toMatch(/TypeError/i);
      expect(nullValRes.stderr).toMatch(/provenance/i);

      const { validateBundle } = await import('../scripts/lib/validator.ts');
      const datasetJsonString = readFileSync(path.join(cleanBundleDir, 'dataset.json'), 'utf8');
      const directNullRes = validateBundle({
        datasetId: 's47310-direct-null',
        jsonString: datasetJsonString,
        provenanceManifest: null as unknown as Parameters<typeof validateBundle>[0]['provenanceManifest'],
        evaluationAsOfUtcMs: Date.parse('2024-08-01T00:00:00Z'),
        generatedAtUtc: '2024-08-01T00:00:00Z',
      });
      expect(directNullRes.ok).toBe(false);
      expect(directNullRes.report.errors.map((e) => e.code)).toContain('INVALID_PROVENANCE_MANIFEST');

      // Mixed clean UNRATE + diagnostic Mode B PAYEMS end-to-end gating
      const mixDir = path.join(workDir, 's47310_mixed');
      mkdirSync(mixDir, { recursive: true });
      const mixUnrateCsv = path.join(mixDir, 'UNRATE_vintages.csv');
      const mixUnrateCsvText = [
        'observation_date,vintage_date,value',
        '2023-12-01,2024-01-05,3.7',
        '2024-01-01,2024-02-02,3.7',
        '',
      ].join('\n');
      writeFileSync(mixUnrateCsv, mixUnrateCsvText, 'utf8');
      writeFileSync(
        path.join(mixDir, 'UNRATE_retrieval_manifest.json'),
        JSON.stringify(makeCleanManifest(sha256Hex(mixUnrateCsvText), 2, 0, 2, {
          seriesId: 'UNRATE',
          outputCsv: {
            written: true,
            fileName: 'UNRATE_vintages.csv',
            sha256: sha256Hex(mixUnrateCsvText),
            rowCount: 2,
            missingValueCount: 0,
            rejectedObservationCount: 0,
          },
        })),
        'utf8',
      );
      const mixUnrateOut = path.join(mixDir, 'unrate_clean.json');
      const mixUnrateRes = runCli(PARSE_ALFRED, [
        '--input', mixUnrateCsv,
        '--indicator-id', 'usd-unrate',
        '--source-name', 'ALFRED Synthetic UNRATE',
        '--source-url', 'https://alfred.stlouisfed.org/series?id=UNRATE',
        '--start-period', '2024-01',
        '--end-period', '2024-01',
        '--output', mixUnrateOut,
      ]);
      expect(mixUnrateRes.status, mixUnrateRes.stderr).toBe(0);

      const mixPayemsCsv = path.join(mixDir, 'PAYEMS_point_in_time_snapshots.csv');
      writeFileSync(mixPayemsCsv, csvText, 'utf8');
      writeFileSync(
        path.join(mixDir, 'PAYEMS_retrieval_manifest.json'),
        JSON.stringify({
          schemaVersion: '1.1',
          status: 'COMPLETED_WITH_WARNINGS',
          seriesId: 'PAYEMS',
          publicSeriesUrl: 'https://alfred.stlouisfed.org/series?id=PAYEMS',
          vintageSnapshotMode: 'per_vintage_output_type_1',
          snapshotSemantics: 'point_in_time_as_of_vintage_not_first_release',
          isIncompleteDataset: false,
          isEmptyDataset: false,
          allValuesMissing: false,
          hasUsableNumericObservation: true,
          usableNumericObservationCount: 2,
          allowRejectedObservationsUsed: false,
          firstReleaseDatingVerified: false,
          safeForAutomaticFirstReleaseNormalization: false,
          warnings: [{ code: 'POINT_IN_TIME_CLAMPED_VINTAGES' }],
          rejectedObservations: [],
          outputCsv: {
            written: true,
            fileName: 'PAYEMS_point_in_time_snapshots.csv',
            sha256: sha256Hex(csvText),
            rowCount: 2,
            missingValueCount: 0,
            rejectedObservationCount: 0,
          },
        }),
        'utf8',
      );
      const mixPayemsOut = path.join(mixDir, 'payems_diag.json');
      const mixPayemsRes = runCli(PARSE_ALFRED, [
        '--input', mixPayemsCsv,
        '--indicator-id', 'usd-nfp',
        '--source-name', 'ALFRED Synthetic PAYEMS',
        '--source-url', 'https://alfred.stlouisfed.org/series?id=PAYEMS',
        '--start-period', '2024-01',
        '--end-period', '2024-01',
        '--allow-unsafe-alfred-input',
        '--output', mixPayemsOut,
      ]);
      expect(mixPayemsRes.status, mixPayemsRes.stderr).toBe(0);

      const mixSchedulesPath = path.join(mixDir, 'mix_schedules.json');
      writeFileSync(
        mixSchedulesPath,
        JSON.stringify([
          {
            releaseId: 'usd-nfp__2024-01',
            revisionNumber: 0,
            scheduledReleaseLocalEt: '2024-02-02T08:30:00',
            verifiedSourcePublishedUtc: '2024-02-02T13:30:00Z',
            verificationSourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
          },
          {
            releaseId: 'usd-unrate__2024-01',
            revisionNumber: 0,
            scheduledReleaseLocalEt: '2024-02-02T08:30:00',
            verifiedSourcePublishedUtc: '2024-02-02T13:30:00Z',
            verificationSourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
          },
        ]),
        'utf8',
      );

      // Default mixed build MUST fail closed
      const mixBlockedDir = path.join(mixDir, 'mix_blocked_bundle');
      const mixBlockedRes = runCli(BUILD_BUNDLE, [
        '--dataset-id', 's47310-mix-blocked',
        '--releases', mixUnrateOut,
        '--releases', mixPayemsOut,
        '--schedules', mixSchedulesPath,
        '--fx', fxJson,
        '--evaluation-as-of', '2024-08-01T00:00:00Z',
        '--created-at', '2024-08-01T00:00:00Z',
        '--output-dir', mixBlockedDir,
      ]);
      expect(mixBlockedRes.status).toBe(1);
      expect(mixBlockedRes.stderr).toMatch(/diagnostic-only|unverified/i);

      // Opt-in mixed build MUST taint bundle and ONLY mark diagnostic release
      const mixOptInDir = path.join(mixDir, 'mix_optin_bundle');
      const mixOptInRes = runCli(BUILD_BUNDLE, [
        '--dataset-id', 's47310-mix-optin',
        '--releases', mixUnrateOut,
        '--releases', mixPayemsOut,
        '--schedules', mixSchedulesPath,
        '--fx', fxJson,
        '--evaluation-as-of', '2024-08-01T00:00:00Z',
        '--created-at', '2024-08-01T00:00:00Z',
        '--allow-unsafe-diagnostic-releases',
        '--output-dir', mixOptInDir,
      ]);
      expect(mixOptInRes.status, mixOptInRes.stderr).toBe(0);
      const mixProv = JSON.parse(readFileSync(path.join(mixOptInDir, 'provenance_manifest.json'), 'utf8'));
      expect(mixProv.releaseProvenanceStatus).toBe('UNSAFE_DIAGNOSTIC_ONLY');
      expect(mixProv.safeForFirstReleaseBacktest).toBe(false);
      const mixDataset = JSON.parse(readFileSync(path.join(mixOptInDir, 'dataset.json'), 'utf8'));
      const mixNfp = mixDataset.releases.find((r: { releaseId: string }) => r.releaseId === 'usd-nfp__2024-01');
      const mixUnrate = mixDataset.releases.find((r: { releaseId: string }) => r.releaseId === 'usd-unrate__2024-01');
      expect(mixNfp.revision.sourceName).toContain('[UNSAFE_DIAGNOSTIC_ONLY]');
      expect(mixUnrate.revision.sourceName).not.toContain('[UNSAFE_DIAGNOSTIC_ONLY]');

      const mixReportPath = path.join(mixDir, 'mix_val_report.json');
      const mixValRes = runCli(VALIDATE_BUNDLE, [
        '--dataset-id', 's47310-mix-optin',
        '--json', path.join(mixOptInDir, 'dataset.json'),
        '--manifest', path.join(mixOptInDir, 'provenance_manifest.json'),
        '--evaluation-as-of', '2024-08-01T00:00:00Z',
        '--generated-at', '2024-08-01T00:00:00Z',
        '--output', mixReportPath,
      ]);
      expect(mixValRes.status).toBe(1);
      const mixValDoc = JSON.parse(readFileSync(mixReportPath, 'utf8'));
      expect(mixValDoc.overallStatus).toBe('FAIL');
      const mixR13 = mixValDoc.ruleChecks.find((c: { ruleId: string }) => c.ruleId === 'R13_VERIFIED_FIRST_RELEASE_PROVENANCE');
      expect(mixR13?.status).toBe('FAIL');
    }, 20_000);

    it('Step 4.7.3.12: verifies clean first-release E2E, legitimate revisions, zero validity, CSV-to-release forgery rejection, mandatory/legacy provenance, empty bundles, manifest filename/sibling checks, and synthetic R13 synthesis', () => {
      const s12Dir = path.join(workDir, 's47312_e2e');
      mkdirSync(s12Dir, { recursive: true });
      const { releasesJson, fxJson, schedulesPath } = buildValidInputs(path.join(s12Dir, 'base_fixtures'));
      const cleanDrafts = JSON.parse(readFileSync(releasesJson, 'utf8'));

      // 1. Clean Mode A first-release E2E (build + validate --engine-dry-run)
      const cleanBundleDir = path.join(s12Dir, 'clean_bundle');
      const cleanBuildRes = runCli(BUILD_BUNDLE, [
        '--dataset-id', 's47312-clean-e2e',
        '--releases', releasesJson,
        '--schedules', schedulesPath,
        '--fx', fxJson,
        '--evaluation-as-of', '2024-08-01T00:00:00Z',
        '--created-at', '2024-08-01T00:00:00Z',
        '--output-dir', cleanBundleDir,
      ]);
      expect(cleanBuildRes.status, cleanBuildRes.stderr).toBe(0);
      const cleanProv = JSON.parse(readFileSync(path.join(cleanBundleDir, 'provenance_manifest.json'), 'utf8'));
      expect(cleanProv.releaseProvenanceStatus).toBe('VERIFIED_FIRST_RELEASE');
      expect(cleanProv.safeForFirstReleaseBacktest).toBe(true);
      const cleanReportPath = path.join(s12Dir, 'clean_report.json');
      const cleanValRes = runCli(VALIDATE_BUNDLE, [
        '--dataset-id', 's47312-clean-e2e',
        '--json', path.join(cleanBundleDir, 'dataset.json'),
        '--manifest', path.join(cleanBundleDir, 'provenance_manifest.json'),
        '--releases-csv', path.join(cleanBundleDir, 'releases.csv'),
        '--forecasts-csv', path.join(cleanBundleDir, 'forecasts.csv'),
        '--market-snapshots-csv', path.join(cleanBundleDir, 'market_snapshots.csv'),
        '--evaluation-as-of', '2024-08-01T00:00:00Z',
        '--generated-at', '2024-08-01T00:00:00Z',
        '--engine-dry-run',
        '--output', cleanReportPath,
      ]);
      expect(cleanValRes.status, cleanValRes.stderr).toBe(0);
      const cleanReport = JSON.parse(readFileSync(cleanReportPath, 'utf8'));
      expect(cleanReport.overallStatus).toBe('PASS_WITH_WARNINGS');
      expect(cleanReport.safeForFirstReleaseBacktest).toBe(true);
      expect(cleanReport.releaseProvenanceStatus).toBe('VERIFIED_FIRST_RELEASE');
      expect(cleanReport.ruleChecks.find((c: { ruleId: string }) => c.ruleId === 'R13_VERIFIED_FIRST_RELEASE_PROVENANCE')?.status).toBe('PASS');

      // 2. Legitimate revision E2E (rev 0 + rev 1 preserving revision identity & revisedFromValue)
      const revDir = path.join(s12Dir, 'legit_revision');
      mkdirSync(revDir, { recursive: true });
      const revCsvText = [
        'observation_date,vintage_date,value',
        '2023-12-01,2024-02-02,157000',
        '2024-01-01,2024-02-02,157200',
        '2023-12-01,2024-03-08,157000',
        '2024-01-01,2024-03-08,157225',
        '',
      ].join('\n');
      const revCsvPath = path.join(revDir, 'PAYEMS_vintages.csv');
      writeFileSync(revCsvPath, revCsvText, 'utf8');
      const revCsvSha = sha256Hex(revCsvText);
      writeFileSync(
        path.join(revDir, 'PAYEMS_retrieval_manifest.json'),
        JSON.stringify(
          withNormConfig(
            {
              schemaVersion: '1.1',
              status: 'COMPLETED_CLEAN',
              seriesId: 'PAYEMS',
              vintageSnapshotMode: 'interval_expanded_from_output_type_1',
              snapshotSemantics: 'interval_expanded_history',
              isIncompleteDataset: false,
              isEmptyDataset: false,
              allValuesMissing: false,
              hasUsableNumericObservation: true,
              usableNumericObservationCount: 4,
              allowRejectedObservationsUsed: false,
              firstReleaseDatingVerified: true,
              safeForAutomaticFirstReleaseNormalization: true,
              warnings: [],
              rejectedObservations: [],
              outputCsv: {
                written: true,
                fileName: 'PAYEMS_vintages.csv',
                sha256: revCsvSha,
                rowCount: 4,
                missingValueCount: 0,
                rejectedObservationCount: 0,
              },
            },
            {
              indicatorId: 'usd-nfp',
              seriesId: 'PAYEMS',
              startPeriod: '2024-01',
              endPeriod: '2024-01',
              sourceName: 'ALFRED Synthetic PAYEMS',
              sourceUrl: 'https://alfred.stlouisfed.org/series?id=PAYEMS',
            },
          ),
        ),
        'utf8',
      );
      const revDraftsPath = path.join(revDir, 'rev_drafts.json');
      const revParseRes = runCli(PARSE_ALFRED, [
        '--input', revCsvPath,
        '--indicator-id', 'usd-nfp',
        '--source-name', 'ALFRED Synthetic PAYEMS',
        '--source-url', 'https://alfred.stlouisfed.org/series?id=PAYEMS',
        '--start-period', '2024-01',
        '--end-period', '2024-01',
        '--output', revDraftsPath,
      ]);
      expect(revParseRes.status, revParseRes.stderr).toBe(0);
      const revSchedulesPath = path.join(revDir, 'rev_schedules.json');
      writeFileSync(
        revSchedulesPath,
        JSON.stringify([
          {
            releaseId: 'usd-nfp__2024-01',
            revisionNumber: 0,
            scheduledReleaseLocalEt: '2024-02-02T08:30:00',
            verifiedSourcePublishedUtc: '2024-02-02T13:30:00Z',
            verificationSourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
          },
          {
            releaseId: 'usd-nfp__2024-01',
            revisionNumber: 1,
            scheduledReleaseLocalEt: '2024-03-08T08:30:00',
            verifiedSourcePublishedUtc: '2024-03-08T13:30:00Z',
            verificationSourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
          },
        ]),
        'utf8',
      );
      const revBundleDir = path.join(revDir, 'rev_bundle');
      const revBuildRes = runCli(BUILD_BUNDLE, [
        '--dataset-id', 's47312-legit-rev',
        '--releases', revDraftsPath,
        '--schedules', revSchedulesPath,
        '--fx', fxJson,
        '--evaluation-as-of', '2024-08-01T00:00:00Z',
        '--created-at', '2024-08-01T00:00:00Z',
        '--output-dir', revBundleDir,
      ]);
      expect(revBuildRes.status, revBuildRes.stderr).toBe(0);
      const revBundle = JSON.parse(readFileSync(path.join(revBundleDir, 'dataset.json'), 'utf8'));
      expect(revBundle.releases).toHaveLength(2);
      const rev0 = revBundle.releases.find((r: { revision: { revisionNumber: number } }) => r.revision.revisionNumber === 0);
      const rev1 = revBundle.releases.find((r: { revision: { revisionNumber: number } }) => r.revision.revisionNumber === 1);
      expect(rev0.actualValue).toBe(200);
      expect(rev1.actualValue).toBe(225);
      expect(rev1.revision.revisedFromValue).toBe(200);

      // 3. Deleting any single or all 4 provenance fields fails validate-bundle.mjs
      const provFields = [
        'releaseProvenanceStatus',
        'safeForFirstReleaseBacktest',
        'allowUnsafeDiagnosticReleasesUsed',
        'unsafeDiagnosticReleaseInputs',
      ];
      for (const subset of [...provFields.map((f) => [f]), provFields]) {
        const stripped = { ...cleanProv };
        for (const key of subset) delete stripped[key];
        const strippedPath = path.join(s12Dir, `stripped_${subset.length}_${subset[0]}.json`);
        const reportPath = path.join(s12Dir, `report_stripped_${subset.length}_${subset[0]}.json`);
        writeFileSync(strippedPath, JSON.stringify(stripped), 'utf8');
        const res = runCli(VALIDATE_BUNDLE, [
          '--dataset-id', 's47312-clean-e2e',
          '--json', path.join(cleanBundleDir, 'dataset.json'),
          '--manifest', strippedPath,
          '--evaluation-as-of', '2024-08-01T00:00:00Z',
          '--generated-at', '2024-08-01T00:00:00Z',
          '--output', reportPath,
        ]);
        expect(res.status, `Expected exit 1 when deleting ${subset.join(',')}`).toBe(1);
        const rep = JSON.parse(readFileSync(reportPath, 'utf8'));
        expect(rep.ruleChecks.find((c: { ruleId: string }) => c.ruleId === 'R13_VERIFIED_FIRST_RELEASE_PROVENANCE')?.status).toBe('FAIL');
        expect(rep.errors.some((e: { code: string }) => e.code === 'MISSING_REQUIRED_PROVENANCE_FIELDS')).toBe(true);
      }

      // 4. --allow-legacy-missing-provenance passes only as LEGACY_UNVERIFIED_PROVENANCE (never VERIFIED_FIRST_RELEASE),
      //    fails on partial fields, and fails when [UNSAFE_DIAGNOSTIC_ONLY] marker is present.
      const allStripped = { ...cleanProv };
      for (const key of provFields) delete allStripped[key];
      const allStrippedPath = path.join(s12Dir, 'all_stripped_prov.json');
      writeFileSync(allStrippedPath, JSON.stringify(allStripped), 'utf8');
      const legacyRepPath = path.join(s12Dir, 'legacy_report.json');
      const legacyRes = runCli(VALIDATE_BUNDLE, [
        '--dataset-id', 's47312-clean-e2e',
        '--json', path.join(cleanBundleDir, 'dataset.json'),
        '--manifest', allStrippedPath,
        '--allow-legacy-missing-provenance',
        '--evaluation-as-of', '2024-08-01T00:00:00Z',
        '--generated-at', '2024-08-01T00:00:00Z',
        '--output', legacyRepPath,
      ]);
      expect(legacyRes.status, legacyRes.stderr).toBe(0);
      const legacyRep = JSON.parse(readFileSync(legacyRepPath, 'utf8'));
      expect(legacyRep.releaseProvenanceStatus).toBe('LEGACY_UNVERIFIED_PROVENANCE');
      expect(legacyRep.safeForFirstReleaseBacktest).toBe(false);
      expect(legacyRep.legacyProvenanceModeUsed).toBe(true);
      expect(legacyRep.ruleChecks.find((c: { ruleId: string }) => c.ruleId === 'R13_VERIFIED_FIRST_RELEASE_PROVENANCE')?.status).toBe('WARN');

      const partialStrippedPath = path.join(s12Dir, 'partial_prov.json');
      writeFileSync(partialStrippedPath, JSON.stringify({ ...allStripped, releaseProvenanceStatus: 'VERIFIED_FIRST_RELEASE' }), 'utf8');
      const partialRes = runCli(VALIDATE_BUNDLE, [
        '--dataset-id', 's47312-clean-e2e',
        '--json', path.join(cleanBundleDir, 'dataset.json'),
        '--manifest', partialStrippedPath,
        '--allow-legacy-missing-provenance',
        '--evaluation-as-of', '2024-08-01T00:00:00Z',
        '--generated-at', '2024-08-01T00:00:00Z',
        '--output', path.join(s12Dir, 'partial_report.json'),
      ]);
      expect(partialRes.status).toBe(1);

      const markedDatasetJson = readFileSync(path.join(cleanBundleDir, 'dataset.json'), 'utf8').replace(
        'ALFRED Synthetic PAYEMS',
        'ALFRED Synthetic PAYEMS [UNSAFE_DIAGNOSTIC_ONLY]',
      );
      const markedDatasetPath = path.join(s12Dir, 'marked_dataset.json');
      writeFileSync(markedDatasetPath, markedDatasetJson, 'utf8');
      const legacyMarkedRes = runCli(VALIDATE_BUNDLE, [
        '--dataset-id', 's47312-clean-e2e',
        '--json', markedDatasetPath,
        '--manifest', allStrippedPath,
        '--allow-legacy-missing-provenance',
        '--evaluation-as-of', '2024-08-01T00:00:00Z',
        '--generated-at', '2024-08-01T00:00:00Z',
        '--output', path.join(s12Dir, 'legacy_marked_report.json'),
      ]);
      expect(legacyMarkedRes.status).toBe(1);
      expect(legacyMarkedRes.stderr).toMatch(/UNSAFE_DIAGNOSTIC_RELEASE_MARKER/);

      // 5. Null provenance array elements in validate-bundle.mjs return structured errors (no TypeError)
      const nullElemProvPath = path.join(s12Dir, 'null_elem_prov.json');
      writeFileSync(
        nullElemProvPath,
        JSON.stringify({ ...cleanProv, rawSourceFiles: [null], anchorPriceSidecar: [null] }),
        'utf8',
      );
      const nullElemRepPath = path.join(s12Dir, 'null_elem_report.json');
      const nullElemRes = runCli(VALIDATE_BUNDLE, [
        '--dataset-id', 's47312-clean-e2e',
        '--json', path.join(cleanBundleDir, 'dataset.json'),
        '--manifest', nullElemProvPath,
        '--evaluation-as-of', '2024-08-01T00:00:00Z',
        '--generated-at', '2024-08-01T00:00:00Z',
        '--output', nullElemRepPath,
      ]);
      expect(nullElemRes.status).toBe(1);
      expect(nullElemRes.stderr).not.toMatch(/TypeError/i);
      const nullElemRep = JSON.parse(readFileSync(nullElemRepPath, 'utf8'));
      expect(nullElemRep.errors.some((e: { code: string }) => e.code === 'INVALID_RAW_SOURCE_FILE_ENTRY')).toBe(true);
      expect(nullElemRep.errors.some((e: { code: string }) => e.code === 'INVALID_SIDECAR_ENTRY')).toBe(true);

      // 6. Empty releases: [], missing releases, and non-object releases entry fail without creating output dir
      const emptyOutDir = path.join(s12Dir, 'never_created_empty_bundle');
      const emptyCases: Array<[string, unknown, RegExp]> = [
        ['empty-array', { ...cleanDrafts, releases: [] }, /0 releases|empty release/i],
        ['missing-releases', { indicatorId: 'usd-nfp' }, /must contain an array/i],
        ['null-release-entry', { ...cleanDrafts, releases: [null] }, /must be a non-null object/i],
      ];
      for (const [label, obj, pattern] of emptyCases) {
        const p = path.join(s12Dir, `bad_empty_${label}.json`);
        writeFileSync(p, JSON.stringify(obj), 'utf8');
        const r = runCli(BUILD_BUNDLE, [
          '--dataset-id', `s47312-${label}`,
          '--releases', p,
          '--schedules', schedulesPath,
          '--fx', fxJson,
          '--evaluation-as-of', '2024-08-01T00:00:00Z',
          '--created-at', '2024-08-01T00:00:00Z',
          '--output-dir', emptyOutDir,
        ]);
        expect(r.status, label).toBe(1);
        expect(r.stderr, label).toMatch(pattern);
      }
      expect(existsSync(emptyOutDir)).toBe(false);

      // 7–10. Forged actualValue, altered referencePeriod/vintageDate, missing expected release,
      //       duplicate release draft, and wrong revision identity ALL fail CSV-to-release verification
      const revDrafts = JSON.parse(readFileSync(revDraftsPath, 'utf8'));
      const tamperCases: Array<[string, unknown, RegExp]> = [
        [
          'forged-actualValue',
          {
            ...revDrafts,
            releases: revDrafts.releases.map((r: Record<string, unknown>, i: number) =>
              i === 0 ? { ...r, actualValue: 99999 } : r,
            ),
          },
          /actualValue mismatch/i,
        ],
        [
          'altered-referencePeriod',
          {
            ...revDrafts,
            releases: revDrafts.releases.map((r: Record<string, unknown>, i: number) =>
              i === 0 ? { ...r, referencePeriod: '2023-11' } : r,
            ),
          },
          /referencePeriod.*mismatch/i,
        ],
        [
          'altered-vintageDate',
          {
            ...revDrafts,
            releases: revDrafts.releases.map((r: Record<string, unknown>, i: number) =>
              i === 0 ? { ...r, vintageDate: '2024-02-09' } : r,
            ),
          },
          /vintageDate.*mismatch/i,
        ],
        [
          'missing-expected-release',
          {
            ...revDrafts,
            releases: [revDrafts.releases[0]],
          },
          /missing expected release/i,
        ],
        [
          'duplicate-draft-release',
          {
            ...revDrafts,
            releases: [revDrafts.releases[0], revDrafts.releases[0], revDrafts.releases[1]],
          },
          /duplicate release record/i,
        ],
        [
          'wrong-revision-identity',
          {
            ...revDrafts,
            releases: revDrafts.releases.map((r: Record<string, unknown>, i: number) =>
              i === 1 ? { ...r, revisionNumber: 2, vintageStatus: 'first_release', revisedFromValue: 999 } : r,
            ),
          },
          /untraceable|mismatch/i,
        ],
        [
          'missing-invalidValueCount',
          {
            ...cleanDrafts,
            manifestVerification: {
              ...cleanDrafts.manifestVerification,
              csvObservationCheck: (() => {
                const c = { ...cleanDrafts.manifestVerification.csvObservationCheck };
                delete c.invalidValueCount;
                return c;
              })(),
            },
          },
          /invalidValueCount/i,
        ],
        [
          'nonzero-dotMissingTokenCount',
          {
            ...cleanDrafts,
            manifestVerification: {
              ...cleanDrafts.manifestVerification,
              csvObservationCheck: {
                ...cleanDrafts.manifestVerification.csvObservationCheck,
                dotMissingTokenCount: 1,
              },
            },
          },
          /dotMissingTokenCount/i,
        ],
      ];
      const tamperOutDir = path.join(s12Dir, 'tamper_never_written');
      for (const [label, payload, pattern] of tamperCases) {
        const p = path.join(s12Dir, `tamper_${label}.json`);
        writeFileSync(p, JSON.stringify(payload), 'utf8');
        const r = runCli(BUILD_BUNDLE, [
          '--dataset-id', `s47312-${label}`,
          '--releases', p,
          '--schedules', revSchedulesPath,
          '--fx', fxJson,
          '--evaluation-as-of', '2024-08-01T00:00:00Z',
          '--created-at', '2024-08-01T00:00:00Z',
          '--output-dir', tamperOutDir,
        ]);
        expect(r.status, `Expected exit 1 for ${label}`).toBe(1);
        expect(r.stderr, `Pattern mismatch for ${label}`).toMatch(pattern);
      }
      expect(existsSync(tamperOutDir)).toBe(false);

      // Duplicate (observation_date, vintage_date) row inside verified CSV fails build-dataset-bundle.mjs
      const dupCsvDir = path.join(s12Dir, 'dup_source_csv');
      mkdirSync(dupCsvDir, { recursive: true });
      const dupCsvText = [
        'observation_date,vintage_date,value',
        '2023-12-01,2024-02-02,157000',
        '2024-01-01,2024-02-02,157200',
        '2024-01-01,2024-02-02,157200',
        '',
      ].join('\n');
      const dupCsvPath = path.join(dupCsvDir, 'PAYEMS_vintages.csv');
      writeFileSync(dupCsvPath, dupCsvText, 'utf8');
      writeFileSync(
        path.join(dupCsvDir, 'PAYEMS_retrieval_manifest.json'),
        JSON.stringify(
          withNormConfig(
            {
              schemaVersion: '1.1',
              status: 'COMPLETED_CLEAN',
              seriesId: 'PAYEMS',
              vintageSnapshotMode: 'interval_expanded_from_output_type_1',
              snapshotSemantics: 'interval_expanded_history',
              isIncompleteDataset: false,
              isEmptyDataset: false,
              allValuesMissing: false,
              hasUsableNumericObservation: true,
              usableNumericObservationCount: 3,
              allowRejectedObservationsUsed: false,
              firstReleaseDatingVerified: true,
              safeForAutomaticFirstReleaseNormalization: true,
              warnings: [],
              rejectedObservations: [],
              outputCsv: {
                written: true,
                fileName: 'PAYEMS_vintages.csv',
                sha256: sha256Hex(dupCsvText),
                rowCount: 3,
                missingValueCount: 0,
                rejectedObservationCount: 0,
              },
            },
            {
              indicatorId: 'usd-nfp',
              seriesId: 'PAYEMS',
              startPeriod: '2024-01',
              endPeriod: '2024-01',
              sourceName: 'ALFRED Synthetic PAYEMS',
              sourceUrl: 'https://alfred.stlouisfed.org/series?id=PAYEMS',
            },
          ),
        ),
        'utf8',
      );
      const dupDraftsPath = path.join(dupCsvDir, 'dup_drafts.json');
      const dupParseDefaultRes = runCli(PARSE_ALFRED, [
        '--input', dupCsvPath,
        '--indicator-id', 'usd-nfp',
        '--source-name', 'ALFRED Synthetic PAYEMS',
        '--source-url', 'https://alfred.stlouisfed.org/series?id=PAYEMS',
        '--start-period', '2024-01',
        '--end-period', '2024-01',
        '--output', dupDraftsPath,
      ]);
      expect(dupParseDefaultRes.status).toBe(1);
      expect(dupParseDefaultRes.stderr).toMatch(/DUPLICATE_SOURCE_OBSERVATION/i);

      const dupParseRes = runCli(PARSE_ALFRED, [
        '--input', dupCsvPath,
        '--indicator-id', 'usd-nfp',
        '--source-name', 'ALFRED Synthetic PAYEMS',
        '--source-url', 'https://alfred.stlouisfed.org/series?id=PAYEMS',
        '--start-period', '2024-01',
        '--end-period', '2024-01',
        '--allow-unsafe-alfred-input',
        '--output', dupDraftsPath,
      ]);
      expect(dupParseRes.status, dupParseRes.stderr).toBe(0);
      const dupBuildRes = runCli(BUILD_BUNDLE, [
        '--dataset-id', 's47312-dup-csv',
        '--releases', dupDraftsPath,
        '--schedules', schedulesPath,
        '--fx', fxJson,
        '--evaluation-as-of', '2024-08-01T00:00:00Z',
        '--created-at', '2024-08-01T00:00:00Z',
        '--output-dir', tamperOutDir,
      ]);
      expect(dupBuildRes.status).toBe(1);
      expect(dupBuildRes.stderr).toMatch(/duplicate source observation/i);

      // 11. Numeric zero (0) remains valid end-to-end through build + validate
      const zeroE2eDir = path.join(s12Dir, 'zero_e2e');
      mkdirSync(zeroE2eDir, { recursive: true });
      const zeroCsvText = [
        'observation_date,vintage_date,value',
        '2023-12-01,2024-02-02,0',
        '2024-01-01,2024-02-02,0',
        '',
      ].join('\n');
      const zeroCsvPath = path.join(zeroE2eDir, 'UNRATE_vintages.csv');
      writeFileSync(zeroCsvPath, zeroCsvText, 'utf8');
      writeFileSync(
        path.join(zeroE2eDir, 'UNRATE_retrieval_manifest.json'),
        JSON.stringify(
          withNormConfig(
            {
              schemaVersion: '1.1',
              status: 'COMPLETED_CLEAN',
              seriesId: 'UNRATE',
              vintageSnapshotMode: 'interval_expanded_from_output_type_1',
              snapshotSemantics: 'interval_expanded_history',
              isIncompleteDataset: false,
              isEmptyDataset: false,
              allValuesMissing: false,
              hasUsableNumericObservation: true,
              usableNumericObservationCount: 2,
              allowRejectedObservationsUsed: false,
              firstReleaseDatingVerified: true,
              safeForAutomaticFirstReleaseNormalization: true,
              warnings: [],
              rejectedObservations: [],
              outputCsv: {
                written: true,
                fileName: 'UNRATE_vintages.csv',
                sha256: sha256Hex(zeroCsvText),
                rowCount: 2,
                missingValueCount: 0,
                rejectedObservationCount: 0,
              },
            },
            {
              indicatorId: 'usd-unrate',
              seriesId: 'UNRATE',
              startPeriod: '2024-01',
              endPeriod: '2024-01',
              sourceName: 'ALFRED Synthetic UNRATE',
              sourceUrl: 'https://alfred.stlouisfed.org/series?id=UNRATE',
            },
          ),
        ),
        'utf8',
      );
      const zeroDraftsPath = path.join(zeroE2eDir, 'zero_drafts.json');
      expect(runCli(PARSE_ALFRED, [
        '--input', zeroCsvPath,
        '--indicator-id', 'usd-unrate',
        '--source-name', 'ALFRED Synthetic UNRATE',
        '--source-url', 'https://alfred.stlouisfed.org/series?id=UNRATE',
        '--start-period', '2024-01',
        '--end-period', '2024-01',
        '--output', zeroDraftsPath,
      ]).status).toBe(0);
      const zeroSchedPath = path.join(zeroE2eDir, 'zero_schedules.json');
      writeFileSync(zeroSchedPath, JSON.stringify([{
        releaseId: 'usd-unrate__2024-01',
        revisionNumber: 0,
        scheduledReleaseLocalEt: '2024-02-02T08:30:00',
        verifiedSourcePublishedUtc: '2024-02-02T13:30:00Z',
        verificationSourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
      }]), 'utf8');
      const zeroBundleDir = path.join(zeroE2eDir, 'zero_bundle');
      const zeroBuildRes = runCli(BUILD_BUNDLE, [
        '--dataset-id', 's47312-zero-e2e',
        '--releases', zeroDraftsPath,
        '--schedules', zeroSchedPath,
        '--fx', fxJson,
        '--evaluation-as-of', '2024-08-01T00:00:00Z',
        '--created-at', '2024-08-01T00:00:00Z',
        '--output-dir', zeroBundleDir,
      ]);
      expect(zeroBuildRes.status, zeroBuildRes.stderr).toBe(0);
      const zeroBundle = JSON.parse(readFileSync(path.join(zeroBundleDir, 'dataset.json'), 'utf8'));
      expect(zeroBundle.releases[0].actualValue).toBe(0);

      // 13. Explicit --manifest README.json rejected by parse-alfred-local.mjs;
      //     direct filename match still rejects malformed sibling *_retrieval_manifest.json
      const readmeJson = path.join(s12Dir, 'README.json');
      writeFileSync(readmeJson, '{}', 'utf8');
      const badExpRes = runCli(PARSE_ALFRED, [
        '--input', revCsvPath,
        '--indicator-id', 'usd-nfp',
        '--source-name', 'ALFRED Synthetic PAYEMS',
        '--source-url', 'https://alfred.stlouisfed.org/series?id=PAYEMS',
        '--manifest', readmeJson,
        '--output', path.join(s12Dir, 'should_not_exist.json'),
      ]);
      expect(badExpRes.status).toBe(1);
      expect(badExpRes.stderr).toMatch(/_retrieval_manifest\.json/i);

      const sibDir = path.join(s12Dir, 'direct_plus_bad_sibling');
      mkdirSync(sibDir, { recursive: true });
      const sibCsvPath = path.join(sibDir, 'PAYEMS_vintages.csv');
      writeFileSync(sibCsvPath, revCsvText, 'utf8');
      writeFileSync(
        path.join(sibDir, 'PAYEMS_retrieval_manifest.json'),
        readFileSync(path.join(revDir, 'PAYEMS_retrieval_manifest.json'), 'utf8'),
        'utf8',
      );
      writeFileSync(path.join(sibDir, 'OTHER_retrieval_manifest.json'), '{broken', 'utf8');
      const sibRes = runCli(PARSE_ALFRED, [
        '--input', sibCsvPath,
        '--indicator-id', 'usd-nfp',
        '--source-name', 'ALFRED Synthetic PAYEMS',
        '--source-url', 'https://alfred.stlouisfed.org/series?id=PAYEMS',
        '--output', path.join(sibDir, 'out.json'),
      ]);
      expect(sibRes.status).toBe(1);
      expect(sibRes.stderr).toMatch(/Malformed sibling retrieval manifest/i);

      // 14. Synthetic R13 synthesis in validate-bundle.mjs when a custom validator omits R13
      const mockHookPath = path.join(s12Dir, 'mock-validator-hook.mjs');
      writeFileSync(
        mockHookPath,
        `import { registerHooks } from 'node:module';
        registerHooks({
          load(url, context, nextLoad) {
            if (new URL(url).pathname.endsWith('/scripts/lib/validator.ts')) {
              return {
                format: 'module',
                shortCircuit: true,
                source: \`export function validateBundle() { return { ok: true, report: { overallStatus: 'PASS', counts: { releases: { accepted: 1, input: 1 }, forecasts: { accepted: 0, input: 0 }, marketSnapshots: { accepted: 1, input: 1 } }, errors: [], warnings: [], blockers: [], ruleChecks: [] } }; }\`,
              };
            }
            return nextLoad(url, context);
          },
        });\n`,
        'utf8',
      );
      const synthRepPath = path.join(s12Dir, 'synth_r13_report.json');
      const synthRes = spawnSync(
        process.execPath,
        [
          '--import', pathToFileURL(mockHookPath).href,
          VALIDATE_BUNDLE,
          '--dataset-id', 's47312-synth-r13',
          '--json', path.join(cleanBundleDir, 'dataset.json'),
          '--manifest', allStrippedPath,
          '--evaluation-as-of', '2024-08-01T00:00:00Z',
          '--generated-at', '2024-08-01T00:00:00Z',
          '--output', synthRepPath,
        ],
        { encoding: 'utf8' },
      );
      expect(synthRes.status).toBe(1);
      const synthRep = JSON.parse(readFileSync(synthRepPath, 'utf8'));
      expect(synthRep.overallStatus).toBe('FAIL');
      expect(synthRep.safeForFirstReleaseBacktest).toBe(false);
      expect(synthRep.ruleChecks.find((c: { ruleId: string }) => c.ruleId === 'R13_VERIFIED_FIRST_RELEASE_PROVENANCE')?.status).toBe('FAIL');

      // 15. Prior valid bundle stays byte-for-byte unchanged on validation failure
      const priorDatasetBefore = readFileSync(path.join(cleanBundleDir, 'dataset.json'), 'utf8');
      const overwriteAttempt = runCli(BUILD_BUNDLE, [
        '--dataset-id', 's47312-bad-overwrite',
        '--releases', path.join(s12Dir, 'tamper_forged-actualValue.json'),
        '--schedules', revSchedulesPath,
        '--fx', fxJson,
        '--evaluation-as-of', '2024-08-01T00:00:00Z',
        '--created-at', '2024-08-01T00:00:00Z',
        '--output-dir', cleanBundleDir,
      ]);
      expect(overwriteAttempt.status).toBe(1);
      expect(readFileSync(path.join(cleanBundleDir, 'dataset.json'), 'utf8')).toBe(priorDatasetBefore);
    }, 30_000);

    it('Step 4.7.3.14: binds normalizationOptions to verified provenance, ties releaseProvenanceStatus/R13 to overall validity, detects canonical duplicate periods, closes symlink bypasses, rejects duplicate --releases, and handles invalid sourceName cleanly', async () => {
      const s14Dir = path.join(workDir, 's47314_hardening');
      mkdirSync(s14Dir, { recursive: true });
      const { releasesJson, fxJson, schedulesPath } = buildValidInputs(path.join(s14Dir, 'base_fixtures'));
      const cleanDrafts = JSON.parse(readFileSync(releasesJson, 'utf8'));

      // 1. Original clean normalizationConfig passes end-to-end (build + validate --engine-dry-run)
      const cleanBundleDir = path.join(s14Dir, 'clean_bundle');
      const cleanBuildRes = runCli(BUILD_BUNDLE, [
        '--dataset-id', 's47314-clean',
        '--releases', releasesJson,
        '--schedules', schedulesPath,
        '--fx', fxJson,
        '--evaluation-as-of', '2024-08-01T00:00:00Z',
        '--created-at', '2024-08-01T00:00:00Z',
        '--output-dir', cleanBundleDir,
      ]);
      expect(cleanBuildRes.status, cleanBuildRes.stderr).toBe(0);
      const cleanProv = JSON.parse(readFileSync(path.join(cleanBundleDir, 'provenance_manifest.json'), 'utf8'));
      expect(cleanProv.releaseProvenanceStatus).toBe('VERIFIED_FIRST_RELEASE');
      expect(cleanProv.safeForFirstReleaseBacktest).toBe(true);

      const cleanRepPath = path.join(s14Dir, 'clean_report.json');
      const cleanValRes = runCli(VALIDATE_BUNDLE, [
        '--dataset-id', 's47314-clean',
        '--json', path.join(cleanBundleDir, 'dataset.json'),
        '--manifest', path.join(cleanBundleDir, 'provenance_manifest.json'),
        '--releases-csv', path.join(cleanBundleDir, 'releases.csv'),
        '--forecasts-csv', path.join(cleanBundleDir, 'forecasts.csv'),
        '--market-snapshots-csv', path.join(cleanBundleDir, 'market_snapshots.csv'),
        '--evaluation-as-of', '2024-08-01T00:00:00Z',
        '--generated-at', '2024-08-01T00:00:00Z',
        '--engine-dry-run',
        '--output', cleanRepPath,
      ]);
      expect(cleanValRes.status, cleanValRes.stderr).toBe(0);
      const cleanRep = JSON.parse(readFileSync(cleanRepPath, 'utf8'));
      expect(cleanRep.releaseProvenanceStatus).toBe('VERIFIED_FIRST_RELEASE');
      expect(cleanRep.safeForFirstReleaseBacktest).toBe(true);
      expect(cleanRep.ruleChecks.find((c: { ruleId: string }) => c.ruleId === 'R13_VERIFIED_FIRST_RELEASE_PROVENANCE')?.status).toBe('PASS');

      // 2. Changed derivedPrecisionDecimals (2 -> 0) on CPIAUCSL fails in BOTH parse and build
      const cpiDir = path.join(s14Dir, 'cpi_precision');
      mkdirSync(cpiDir, { recursive: true });
      const cpiCsvText = [
        'observation_date,vintage_date,value',
        '2023-12-01,2024-01-11,306.746',
        '2023-12-01,2024-02-13,306.746',
        '2024-01-01,2024-02-13,308.417',
        '',
      ].join('\n');
      const cpiCsvPath = path.join(cpiDir, 'CPIAUCSL_vintages.csv');
      writeFileSync(cpiCsvPath, cpiCsvText, 'utf8');
      const cpiManifestPath = path.join(cpiDir, 'CPIAUCSL_retrieval_manifest.json');
      const makeCpiManifest = (overrides: Record<string, unknown> = {}, cfgOverrides: Record<string, unknown> = {}) => {
        const base = withNormConfig(
          {
            schemaVersion: '1.1',
            status: 'COMPLETED_CLEAN',
            seriesId: 'CPIAUCSL',
            publicSeriesUrl: 'https://alfred.stlouisfed.org/series?id=CPIAUCSL',
            vintageSnapshotMode: 'interval_expanded_from_output_type_1',
            snapshotSemantics: 'interval_expanded_history',
            isIncompleteDataset: false,
            isEmptyDataset: false,
            allValuesMissing: false,
            hasUsableNumericObservation: true,
            usableNumericObservationCount: 3,
            allowRejectedObservationsUsed: false,
            firstReleaseDatingVerified: true,
            safeForAutomaticFirstReleaseNormalization: true,
            warnings: [],
            rejectedObservations: [],
            outputCsv: {
              written: true,
              fileName: 'CPIAUCSL_vintages.csv',
              sha256: sha256Hex(cpiCsvText),
              rowCount: 3,
              missingValueCount: 0,
              rejectedObservationCount: 0,
            },
            ...overrides,
          },
          {
            indicatorId: 'usd-cpi-headline',
            seriesId: 'CPIAUCSL',
            startPeriod: '2024-01',
            endPeriod: '2024-01',
            derivedPrecisionDecimals: 2,
            sourceName: 'ALFRED Synthetic CPIAUCSL',
            sourceUrl: 'https://alfred.stlouisfed.org/series?id=CPIAUCSL',
            ...cfgOverrides,
          },
        );
        return base;
      };
      writeFileSync(cpiManifestPath, JSON.stringify(makeCpiManifest()), 'utf8');
      const cpiOutValid = path.join(cpiDir, 'cpi_valid.json');
      const cpiParseValid = runCli(PARSE_ALFRED, [
        '--input', cpiCsvPath,
        '--indicator-id', 'usd-cpi-headline',
        '--source-name', 'ALFRED Synthetic CPIAUCSL',
        '--source-url', 'https://alfred.stlouisfed.org/series?id=CPIAUCSL',
        '--start-period', '2024-01',
        '--end-period', '2024-01',
        '--precision', '2',
        '--output', cpiOutValid,
      ]);
      expect(cpiParseValid.status, cpiParseValid.stderr).toBe(0);

      // Parse rejects changed --derived-precision 0
      const cpiParseBadPrec = runCli(PARSE_ALFRED, [
        '--input', cpiCsvPath,
        '--indicator-id', 'usd-cpi-headline',
        '--source-name', 'ALFRED Synthetic CPIAUCSL',
        '--source-url', 'https://alfred.stlouisfed.org/series?id=CPIAUCSL',
        '--start-period', '2024-01',
        '--end-period', '2024-01',
        '--precision', '0',
        '--output', path.join(cpiDir, 'cpi_bad_prec.json'),
      ]);
      expect(cpiParseBadPrec.status).toBe(1);
      expect(cpiParseBadPrec.stderr).toMatch(/derivedPrecisionDecimals mismatch/i);

      // Build rejects tampered normalizationOptions.derivedPrecisionDecimals (even if actualValue rounded to match)
      const cpiValidDrafts = JSON.parse(readFileSync(cpiOutValid, 'utf8'));
      const cpiSchedPath = path.join(cpiDir, 'cpi_sched.json');
      writeFileSync(cpiSchedPath, JSON.stringify([{
        releaseId: 'usd-cpi-headline__2024-01',
        revisionNumber: 0,
        scheduledReleaseLocalEt: '2024-02-13T08:30:00',
        verifiedSourcePublishedUtc: '2024-02-13T13:30:00Z',
        verificationSourceUrl: 'https://www.bls.gov/news.release/cpi.nr0.htm',
      }]), 'utf8');
      const cpiTamperedPrecPath = path.join(cpiDir, 'cpi_tampered_prec.json');
      writeFileSync(cpiTamperedPrecPath, JSON.stringify({
        ...cpiValidDrafts,
        normalizationOptions: { ...cpiValidDrafts.normalizationOptions, derivedPrecisionDecimals: 0 },
        releases: cpiValidDrafts.releases.map((r: Record<string, unknown>) => ({
          ...r,
          actualValue: Math.round(Number(r.actualValue)),
        })),
      }), 'utf8');
      const cpiBuildBadPrec = runCli(BUILD_BUNDLE, [
        '--dataset-id', 's47314-bad-prec',
        '--releases', cpiTamperedPrecPath,
        '--schedules', cpiSchedPath,
        '--fx', fxJson,
        '--evaluation-as-of', '2024-08-01T00:00:00Z',
        '--created-at', '2024-08-01T00:00:00Z',
        '--output-dir', path.join(cpiDir, 'never_created'),
      ]);
      expect(cpiBuildBadPrec.status).toBe(1);
      expect(cpiBuildBadPrec.stderr).toMatch(/derivedPrecisionDecimals mismatch/i);

      // 3. Changed startPeriod fails in BOTH parse and build
      const badStartParse = runCli(PARSE_ALFRED, [
        '--input', cpiCsvPath,
        '--indicator-id', 'usd-cpi-headline',
        '--source-name', 'ALFRED Synthetic CPIAUCSL',
        '--source-url', 'https://alfred.stlouisfed.org/series?id=CPIAUCSL',
        '--start-period', '2024-02',
        '--end-period', '2024-01',
        '--precision', '2',
        '--output', path.join(cpiDir, 'cpi_bad_start.json'),
      ]);
      expect(badStartParse.status).toBe(1);
      expect(badStartParse.stderr).toMatch(/startPeriod mismatch/i);

      const badStartDraftsPath = path.join(cpiDir, 'cpi_tampered_start.json');
      writeFileSync(badStartDraftsPath, JSON.stringify({
        ...cpiValidDrafts,
        normalizationOptions: { ...cpiValidDrafts.normalizationOptions, startPeriod: '2024-02' },
        releases: [],
      }), 'utf8');
      const badStartBuild = runCli(BUILD_BUNDLE, [
        '--dataset-id', 's47314-bad-start',
        '--releases', badStartDraftsPath,
        '--schedules', cpiSchedPath,
        '--fx', fxJson,
        '--evaluation-as-of', '2024-08-01T00:00:00Z',
        '--created-at', '2024-08-01T00:00:00Z',
        '--output-dir', path.join(cpiDir, 'never_created'),
      ]);
      expect(badStartBuild.status).toBe(1);
      expect(badStartBuild.stderr).toMatch(/startPeriod mismatch|0 releases|empty/i);

      // 4. Changed sourceUrl (evil.example AND mismatch against publicSeriesUrl) fails in BOTH parse and build
      const badUrlParse = runCli(PARSE_ALFRED, [
        '--input', cpiCsvPath,
        '--indicator-id', 'usd-cpi-headline',
        '--source-name', 'ALFRED Synthetic CPIAUCSL',
        '--source-url', 'https://evil.example/fake',
        '--start-period', '2024-01',
        '--end-period', '2024-01',
        '--precision', '2',
        '--output', path.join(cpiDir, 'cpi_bad_url.json'),
      ]);
      expect(badUrlParse.status).toBe(1);
      expect(badUrlParse.stderr).toMatch(/sourceUrl mismatch/i);

      const badUrlDraftsPath = path.join(cpiDir, 'cpi_tampered_url.json');
      writeFileSync(badUrlDraftsPath, JSON.stringify({
        ...cpiValidDrafts,
        normalizationOptions: { ...cpiValidDrafts.normalizationOptions, sourceUrl: 'https://evil.example/fake' },
      }), 'utf8');
      const badUrlBuild = runCli(BUILD_BUNDLE, [
        '--dataset-id', 's47314-bad-url',
        '--releases', badUrlDraftsPath,
        '--schedules', cpiSchedPath,
        '--fx', fxJson,
        '--evaluation-as-of', '2024-08-01T00:00:00Z',
        '--created-at', '2024-08-01T00:00:00Z',
        '--output-dir', path.join(cpiDir, 'never_created'),
      ]);
      expect(badUrlBuild.status).toBe(1);
      expect(badUrlBuild.stderr).toMatch(/sourceUrl mismatch/i);

      // Manifest whose normalizationConfig.sourceUrl contradicts manifest.publicSeriesUrl fails closed
      const pubUrlMismatchManifest = path.join(cpiDir, 'pub_url_mismatch_retrieval_manifest.json');
      writeFileSync(
        pubUrlMismatchManifest,
        JSON.stringify(makeCpiManifest({}, { sourceUrl: 'https://evil.example/fake' })),
        'utf8',
      );
      const pubUrlMismatchRes = runCli(PARSE_ALFRED, [
        '--input', cpiCsvPath,
        '--manifest', pubUrlMismatchManifest,
        '--indicator-id', 'usd-cpi-headline',
        '--source-name', 'ALFRED Synthetic CPIAUCSL',
        '--source-url', 'https://evil.example/fake',
        '--start-period', '2024-01',
        '--end-period', '2024-01',
        '--precision', '2',
        '--output', path.join(cpiDir, 'cpi_pub_url_bad.json'),
      ]);
      expect(pubUrlMismatchRes.status).toBe(1);
      expect(pubUrlMismatchRes.stderr).toMatch(/publicSeriesUrl/i);

      // 5. Missing normalizationConfig, missing sha, wrong version, tampered sha, extra/missing keys
      const normFailCases: Array<[string, Record<string, unknown>, RegExp]> = [
        ['missing-normConfig', (() => { const m = makeCpiManifest() as Record<string, unknown>; delete m.normalizationConfig; return m; })(), /normalizationConfig/i],
        ['missing-normSha', (() => { const m = makeCpiManifest() as Record<string, unknown>; delete m.normalizationConfigSha256; return m; })(), /normalizationConfigSha256/i],
        ['wrong-version', (() => { const m = makeCpiManifest(); m.normalizationConfig = { ...m.normalizationConfig, version: '2.0' }; return m; })(), /version/i],
        ['tampered-sha', (() => { const m = makeCpiManifest(); m.normalizationConfigSha256 = 'a'.repeat(64); return m; })(), /normalizationConfigSha256 mismatch/i],
        ['missing-config-key', (() => { const m = makeCpiManifest(); const c = { ...m.normalizationConfig }; delete c.sourceUrl; m.normalizationConfig = c; return m; })(), /missing required field/i],
        ['extra-config-key', (() => { const m = makeCpiManifest(); m.normalizationConfig = { ...m.normalizationConfig, extraFlag: true }; return m; })(), /unexpected extra field/i],
      ];
      for (const [label, manifestObj, pattern] of normFailCases) {
        const mp = path.join(cpiDir, `bad_${label}_retrieval_manifest.json`);
        writeFileSync(mp, JSON.stringify(manifestObj), 'utf8');
        const r = runCli(PARSE_ALFRED, [
          '--input', cpiCsvPath,
          '--manifest', mp,
          '--indicator-id', 'usd-cpi-headline',
          '--source-name', 'ALFRED Synthetic CPIAUCSL',
          '--source-url', 'https://alfred.stlouisfed.org/series?id=CPIAUCSL',
          '--start-period', '2024-01',
          '--end-period', '2024-01',
          '--precision', '2',
          '--output', path.join(cpiDir, `should_fail_${label}.json`),
        ]);
        expect(r.status, `Expected exit 1 for ${label}`).toBe(1);
        expect(r.stderr, `Pattern mismatch for ${label}`).toMatch(pattern);
      }

      // Extra/missing key in draft normalizationOptions rejected by build-dataset-bundle.mjs
      for (const [label, opts, pattern] of [
        ['extra-draft-key', { ...cpiValidDrafts.normalizationOptions, rogueOption: 123 }, /unexpected extra/i],
        ['missing-draft-key', (() => { const o = { ...cpiValidDrafts.normalizationOptions }; delete o.sourceName; return o; })(), /missing required/i],
      ] as const) {
        const p = path.join(cpiDir, `bad_draft_${label}.json`);
        writeFileSync(p, JSON.stringify({ ...cpiValidDrafts, normalizationOptions: opts }), 'utf8');
        const r = runCli(BUILD_BUNDLE, [
          '--dataset-id', `s47314-${label}`,
          '--releases', p,
          '--schedules', cpiSchedPath,
          '--fx', fxJson,
          '--evaluation-as-of', '2024-08-01T00:00:00Z',
          '--created-at', '2024-08-01T00:00:00Z',
          '--output-dir', path.join(cpiDir, 'never_created'),
        ]);
        expect(r.status, label).toBe(1);
        expect(r.stderr, label).toMatch(pattern);
      }

      // 6. Failed validation (noFabricatedConsensusValues: false) CANNOT retain VERIFIED_FIRST_RELEASE
      const badAttestManifest = {
        ...cleanProv,
        localOnlyAttestation: {
          ...cleanProv.localOnlyAttestation,
          noFabricatedConsensusValues: false,
        },
      };
      const badAttestManifestPath = path.join(s14Dir, 'bad_attest_manifest.json');
      writeFileSync(badAttestManifestPath, JSON.stringify(badAttestManifest), 'utf8');
      const badAttestRepPath = path.join(s14Dir, 'bad_attest_report.json');
      const badAttestRes = runCli(VALIDATE_BUNDLE, [
        '--dataset-id', 's47314-bad-attest',
        '--json', path.join(cleanBundleDir, 'dataset.json'),
        '--manifest', badAttestManifestPath,
        '--evaluation-as-of', '2024-08-01T00:00:00Z',
        '--generated-at', '2024-08-01T00:00:00Z',
        '--output', badAttestRepPath,
      ]);
      expect(badAttestRes.status).toBe(1);
      const badAttestRep = JSON.parse(readFileSync(badAttestRepPath, 'utf8'));
      expect(badAttestRep.overallStatus).toBe('FAIL');
      expect(badAttestRep.releaseProvenanceStatus).toBe('INVALID_PROVENANCE');
      expect(badAttestRep.safeForFirstReleaseBacktest).toBe(false);
      expect(badAttestRep.legacyProvenanceModeUsed).toBe(false);
      const badAttestR13 = badAttestRep.ruleChecks.find((c: { ruleId: string }) => c.ruleId === 'R13_VERIFIED_FIRST_RELEASE_PROVENANCE');
      expect(badAttestR13?.status).toBe('FAIL');

      // 7. Custom validator omitting R13 on clean, failed, and legacy modes synthesizes exact { ruleId, status, details } schema
      const assertR13ExactSchema = (rc: Record<string, unknown>, expectedStatus: string) => {
        expect(rc).toBeDefined();
        expect(rc.ruleId).toBe('R13_VERIFIED_FIRST_RELEASE_PROVENANCE');
        expect(rc.status).toBe(expectedStatus);
        expect(typeof rc.details).toBe('string');
        expect(Object.keys(rc).sort()).toEqual(['details', 'ruleId', 'status']);
      };
      const allStripped = { ...cleanProv };
      for (const k of ['releaseProvenanceStatus', 'safeForFirstReleaseBacktest', 'allowUnsafeDiagnosticReleasesUsed', 'unsafeDiagnosticReleaseInputs']) {
        delete allStripped[k];
      }
      const allStrippedPath = path.join(s14Dir, 'legacy_all_stripped.json');
      writeFileSync(allStrippedPath, JSON.stringify(allStripped), 'utf8');

      for (const [modeLabel, okVal, overallVal, manifestPath, extraArgs, expectedExit, expectedProv, expectedR13, expectedSafe, expectedLegacy] of [
        ['clean-omit-r13', true, 'PASS', path.join(cleanBundleDir, 'provenance_manifest.json'), [] as string[], 0, 'VERIFIED_FIRST_RELEASE', 'PASS', true, false],
        ['failed-omit-r13', false, 'FAIL', path.join(cleanBundleDir, 'provenance_manifest.json'), [] as string[], 1, 'INVALID_PROVENANCE', 'FAIL', false, false],
        ['legacy-omit-r13', true, 'PASS', allStrippedPath, ['--allow-legacy-missing-provenance'], 0, 'LEGACY_UNVERIFIED_PROVENANCE', 'WARN', false, true],
      ] as const) {
        const hookFile = path.join(s14Dir, `hook_${modeLabel}.mjs`);
        writeFileSync(
          hookFile,
          `import { registerHooks } from 'node:module';
          registerHooks({
            load(url, context, nextLoad) {
              if (new URL(url).pathname.endsWith('/scripts/lib/validator.ts')) {
                return {
                  format: 'module',
                  shortCircuit: true,
                  source: \`export function validateBundle() { return { ok: ${okVal}, report: { overallStatus: '${overallVal}', counts: { releases: { accepted: 1, input: 1 }, forecasts: { accepted: 0, input: 0 }, marketSnapshots: { accepted: 1, input: 1 } }, errors: ${okVal ? '[]' : "[{ code: 'SIM_FAIL', message: 'simulated failure' }]"}, warnings: [], blockers: [], ruleChecks: [] } }; }\`,
                };
              }
              return nextLoad(url, context);
            },
          });\n`,
          'utf8',
        );
        const repFile = path.join(s14Dir, `rep_${modeLabel}.json`);
        const r = spawnSync(
          process.execPath,
          [
            '--import', pathToFileURL(hookFile).href,
            VALIDATE_BUNDLE,
            '--dataset-id', `s47314-${modeLabel}`,
            '--json', path.join(cleanBundleDir, 'dataset.json'),
            '--manifest', manifestPath,
            ...extraArgs,
            '--evaluation-as-of', '2024-08-01T00:00:00Z',
            '--generated-at', '2024-08-01T00:00:00Z',
            '--output', repFile,
          ],
          { encoding: 'utf8' },
        );
        expect(r.status, `${modeLabel}: ${r.stderr}`).toBe(expectedExit);
        const rep = JSON.parse(readFileSync(repFile, 'utf8'));
        expect(rep.releaseProvenanceStatus).toBe(expectedProv);
        expect(rep.safeForFirstReleaseBacktest).toBe(expectedSafe);
        expect(rep.legacyProvenanceModeUsed).toBe(expectedLegacy);
        expect(rep.ruleChecks).toHaveLength(1);
        const r13 = rep.ruleChecks.find((c: { ruleId: string }) => c.ruleId === 'R13_VERIFIED_FIRST_RELEASE_PROVENANCE');
        assertR13ExactSchema(r13, expectedR13);
      }

      // 8. Legacy + [UNSAFE_DIAGNOSTIC_ONLY] resets legacyProvenanceModeUsed to false
      const markedDatasetPath = path.join(s14Dir, 'marked_dataset.json');
      writeFileSync(
        markedDatasetPath,
        readFileSync(path.join(cleanBundleDir, 'dataset.json'), 'utf8').replace('ALFRED Synthetic PAYEMS', 'ALFRED Synthetic PAYEMS [UNSAFE_DIAGNOSTIC_ONLY]'),
        'utf8',
      );
      const legMarkedRepPath = path.join(s14Dir, 'legacy_marked_rep.json');
      const legMarkedRes = runCli(VALIDATE_BUNDLE, [
        '--dataset-id', 's47314-legacy-marked',
        '--json', markedDatasetPath,
        '--manifest', allStrippedPath,
        '--allow-legacy-missing-provenance',
        '--evaluation-as-of', '2024-08-01T00:00:00Z',
        '--generated-at', '2024-08-01T00:00:00Z',
        '--output', legMarkedRepPath,
      ]);
      expect(legMarkedRes.status).toBe(1);
      const legMarkedRep = JSON.parse(readFileSync(legMarkedRepPath, 'utf8'));
      expect(legMarkedRep.releaseProvenanceStatus).toBe('UNSAFE_DIAGNOSTIC_ONLY');
      expect(legMarkedRep.safeForFirstReleaseBacktest).toBe(false);
      expect(legMarkedRep.legacyProvenanceModeUsed).toBe(false);
      expect(legMarkedRep.ruleChecks.find((c: { ruleId: string }) => c.ruleId === 'R13_VERIFIED_FIRST_RELEASE_PROVENANCE')?.status).toBe('FAIL');

      // 9. Canonical duplicate-period detection (uses referencePeriod contract and asserts exact canonical keys)
      const monthlyDups = findDuplicateSourceObservations(
        [
          { referencePeriod: '2024-01-01', vintageDate: '2024-02-02', rawValue: '100' },
          { referencePeriod: '2024-01-15', vintageDate: '2024-02-02', rawValue: '100' },
        ],
        'Monthly',
      );
      expect(monthlyDups).toHaveLength(1);
      expect(monthlyDups[0]).toMatch(/canonical period "2024-01".*raw "2024-01-15" duplicates "2024-01-01"/i);

      const quarterlyDups = findDuplicateSourceObservations(
        [
          { referencePeriod: '2024-01-01', vintageDate: '2024-04-25', rawValue: '100' },
          { referencePeriod: '2024-03-15', vintageDate: '2024-04-25', rawValue: '100' },
        ],
        'Quarterly',
      );
      expect(quarterlyDups).toHaveLength(1);
      expect(quarterlyDups[0]).toMatch(/canonical period "2024-Q1".*raw "2024-03-15" duplicates "2024-01-01"/i);

      const weeklyDistinct = findDuplicateSourceObservations(
        [
          { referencePeriod: '2024-01-06', vintageDate: '2024-01-11', rawValue: '210' },
          { referencePeriod: '2024-01-13', vintageDate: '2024-01-18', rawValue: '212' },
        ],
        'Weekly',
      );
      expect(weeklyDistinct).toHaveLength(0);
      const weeklySameVintageDistinct = findDuplicateSourceObservations(
        [
          { referencePeriod: '2024-01-06', vintageDate: '2024-01-18', rawValue: '210' },
          { referencePeriod: '2024-01-13', vintageDate: '2024-01-18', rawValue: '212' },
        ],
        'Weekly',
      );
      expect(weeklySameVintageDistinct).toHaveLength(0);
      // Separate vintages remain valid
      expect(
        findDuplicateSourceObservations(
          [
            { referencePeriod: '2024-01-01', vintageDate: '2024-02-02', rawValue: '100' },
            { referencePeriod: '2024-01-15', vintageDate: '2024-03-08', rawValue: '105' },
          ],
          'Monthly',
        ),
      ).toHaveLength(0);

      // E2E canonical monthly duplicate rejected before verified bundle creation
      const canonDupDir = path.join(s14Dir, 'canon_dup_monthly');
      mkdirSync(canonDupDir, { recursive: true });
      const canonDupCsvText = [
        'observation_date,vintage_date,value',
        '2023-12-01,2024-02-02,157000',
        '2024-01-01,2024-02-02,157200',
        '2024-01-15,2024-02-02,157200',
        '',
      ].join('\n');
      const canonDupCsv = path.join(canonDupDir, 'PAYEMS_vintages.csv');
      writeFileSync(canonDupCsv, canonDupCsvText, 'utf8');
      writeFileSync(
        path.join(canonDupDir, 'PAYEMS_retrieval_manifest.json'),
        JSON.stringify(
          withNormConfig(
            {
              schemaVersion: '1.1',
              status: 'COMPLETED_CLEAN',
              seriesId: 'PAYEMS',
              vintageSnapshotMode: 'interval_expanded_from_output_type_1',
              snapshotSemantics: 'interval_expanded_history',
              isIncompleteDataset: false,
              isEmptyDataset: false,
              allValuesMissing: false,
              hasUsableNumericObservation: true,
              usableNumericObservationCount: 3,
              allowRejectedObservationsUsed: false,
              firstReleaseDatingVerified: true,
              safeForAutomaticFirstReleaseNormalization: true,
              warnings: [],
              rejectedObservations: [],
              outputCsv: {
                written: true,
                fileName: 'PAYEMS_vintages.csv',
                sha256: sha256Hex(canonDupCsvText),
                rowCount: 3,
                missingValueCount: 0,
                rejectedObservationCount: 0,
              },
            },
            {
              indicatorId: 'usd-nfp',
              seriesId: 'PAYEMS',
              startPeriod: '2024-01',
              endPeriod: '2024-01',
              sourceName: 'ALFRED Synthetic PAYEMS',
              sourceUrl: 'https://alfred.stlouisfed.org/series?id=PAYEMS',
            },
          ),
        ),
        'utf8',
      );
      const canonDupDrafts = path.join(canonDupDir, 'canon_dup_drafts.json');
      // Default mode MUST fail closed on canonical monthly duplicates (Step 4.7.3.16).
      const canonDupParseDefault = runCli(PARSE_ALFRED, [
        '--input', canonDupCsv,
        '--indicator-id', 'usd-nfp',
        '--source-name', 'ALFRED Synthetic PAYEMS',
        '--source-url', 'https://alfred.stlouisfed.org/series?id=PAYEMS',
        '--start-period', '2024-01',
        '--end-period', '2024-01',
        '--output', canonDupDrafts,
      ]);
      expect(canonDupParseDefault.status).toBe(1);
      expect(canonDupParseDefault.stderr).toMatch(/DUPLICATE_SOURCE_OBSERVATION.*canonical period "2024-01"/i);
      expect(existsSync(canonDupDrafts)).toBe(false);

      // Explicit diagnostic opt-in preserves visibly unsafe output, still rejected by bundle builder.
      const canonDupParseDiag = runCli(PARSE_ALFRED, [
        '--input', canonDupCsv,
        '--indicator-id', 'usd-nfp',
        '--source-name', 'ALFRED Synthetic PAYEMS',
        '--source-url', 'https://alfred.stlouisfed.org/series?id=PAYEMS',
        '--start-period', '2024-01',
        '--end-period', '2024-01',
        '--allow-unsafe-alfred-input',
        '--output', canonDupDrafts,
      ]);
      expect(canonDupParseDiag.status, canonDupParseDiag.stderr).toBe(0);
      expect(canonDupParseDiag.stderr).toMatch(/WARNING:.*--allow-unsafe-alfred-input.*DUPLICATE_SOURCE_OBSERVATION/i);
      const canonDupPayload = JSON.parse(readFileSync(canonDupDrafts, 'utf8'));
      expect(canonDupPayload.manifestVerification.diagnosticOnly).toBe(true);
      expect(canonDupPayload.manifestVerification.safeForAutomaticFirstReleaseNormalization).toBe(false);
      const canonDupBuild = runCli(BUILD_BUNDLE, [
        '--dataset-id', 's47314-canon-dup',
        '--releases', canonDupDrafts,
        '--schedules', schedulesPath,
        '--fx', fxJson,
        '--evaluation-as-of', '2024-08-01T00:00:00Z',
        '--created-at', '2024-08-01T00:00:00Z',
        '--output-dir', path.join(canonDupDir, 'never_created'),
      ]);
      expect(canonDupBuild.status).toBe(1);
      expect(canonDupBuild.stderr).toMatch(/duplicate source observation/i);

      // 11. Mode B symlink alias rejected in BOTH parse-alfred-local.mjs and build-dataset-bundle.mjs
      const symDir = path.join(s14Dir, 'symlink_checks');
      mkdirSync(symDir, { recursive: true });
      const pitRealCsv = path.join(symDir, 'PAYEMS_point_in_time_snapshots.csv');
      writeFileSync(pitRealCsv, readFileSync(path.join(s14Dir, 'base_fixtures', 'nfp.csv')), 'utf8');
      const pitAliasCsv = path.join(symDir, 'PAYEMS_vintages.csv');
      symlinkSync(pitRealCsv, pitAliasCsv);
      const pitAliasParse = runCli(PARSE_ALFRED, [
        '--input', pitAliasCsv,
        '--indicator-id', 'usd-nfp',
        '--source-name', 'ALFRED Synthetic PAYEMS',
        '--source-url', 'https://www.bls.gov/news.release/empsit.nr0.htm',
        '--start-period', '2024-01',
        '--end-period', '2024-01',
        '--output', path.join(symDir, 'should_fail_alias.json'),
      ]);
      expect(pitAliasParse.status).toBe(1);
      expect(pitAliasParse.stderr).toMatch(/point_in_time_snapshots|Mode B/i);

      const pitAliasBuildDrafts = path.join(symDir, 'pit_alias_drafts.json');
      writeFileSync(pitAliasBuildDrafts, JSON.stringify({
        ...cleanDrafts,
        inputFile: {
          ...cleanDrafts.inputFile,
          relativePath: path.relative(process.cwd(), pitAliasCsv),
        },
      }), 'utf8');
      const pitAliasBuild = runCli(BUILD_BUNDLE, [
        '--dataset-id', 's47314-pit-alias',
        '--releases', pitAliasBuildDrafts,
        '--schedules', schedulesPath,
        '--fx', fxJson,
        '--evaluation-as-of', '2024-08-01T00:00:00Z',
        '--created-at', '2024-08-01T00:00:00Z',
        '--output-dir', path.join(symDir, 'never_created'),
      ]);
      expect(pitAliasBuild.status).toBe(1);
      expect(pitAliasBuild.stderr).toMatch(/point_in_time_snapshots|Mode B/i);

      // 12. Duplicate --releases input paths (same path and symlink alias) fail before bundle creation
      const dupRelRes = runCli(BUILD_BUNDLE, [
        '--dataset-id', 's47314-dup-rel',
        '--releases', releasesJson,
        '--releases', releasesJson,
        '--schedules', schedulesPath,
        '--fx', fxJson,
        '--evaluation-as-of', '2024-08-01T00:00:00Z',
        '--created-at', '2024-08-01T00:00:00Z',
        '--output-dir', path.join(symDir, 'never_dup_rel'),
      ]);
      expect(dupRelRes.status).toBe(1);
      expect(dupRelRes.stderr).toMatch(/Duplicate --releases input/i);

      const relSymlink = path.join(symDir, 'releases_alias.json');
      symlinkSync(releasesJson, relSymlink);
      const dupRelSymRes = runCli(BUILD_BUNDLE, [
        '--dataset-id', 's47314-dup-rel-sym',
        '--releases', releasesJson,
        '--releases', relSymlink,
        '--schedules', schedulesPath,
        '--fx', fxJson,
        '--evaluation-as-of', '2024-08-01T00:00:00Z',
        '--created-at', '2024-08-01T00:00:00Z',
        '--output-dir', path.join(symDir, 'never_dup_rel_sym'),
      ]);
      expect(dupRelSymRes.status).toBe(1);
      expect(dupRelSymRes.stderr).toMatch(/Duplicate --releases input/i);

      // 13. Invalid diagnostic sourceName: null returns structured MISSING_REVISION_SOURCE_NAME (no TypeError)
      const { buildSchemaV1Bundle } = await import('../scripts/lib/bundleBuilder.ts');
      const nullSourceRes = buildSchemaV1Bundle({
        datasetId: 's47314-null-source',
        createdAtUtc: '2024-08-01T00:00:00Z',
        evaluationAsOfUtc: '2024-08-01T00:00:00Z',
        containsRealObservations: false,
        releases: cleanDrafts.releases.map((r: Record<string, unknown>) => ({ ...r, sourceName: null })),
        matchedTimestamps: cleanDrafts.releases.map((r: { releaseId: string; revisionNumber: number }) => ({
          releaseId: r.releaseId,
          revisionNumber: r.revisionNumber,
          scheduledReleaseUtc: '2024-02-02T13:30:00Z',
          sourcePublishedUtc: '2024-02-02T13:30:00Z',
          sourcePublishedStatus: 'verified_source_published',
          timestampNote: null,
          verificationSourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
        })),
        forecasts: [],
        marketSnapshots: [],
        sidecarEntries: [],
        rawSourceFiles: [],
      });
      expect(nullSourceRes.ok).toBe(false);
      expect(nullSourceRes.issues.some((e) => e.code === 'MISSING_REVISION_SOURCE_NAME')).toBe(true);

      // 14. Dangling symlink and symlink cycle fail safely in parse-alfred-local.mjs and build-dataset-bundle.mjs
      const danglingCsv = path.join(symDir, 'dangling_vintages.csv');
      symlinkSync(path.join(symDir, 'does_not_exist.csv'), danglingCsv);
      const danglingParse = runCli(PARSE_ALFRED, [
        '--input', danglingCsv,
        '--indicator-id', 'usd-nfp',
        '--source-name', 'ALFRED Synthetic PAYEMS',
        '--source-url', 'https://www.bls.gov/news.release/empsit.nr0.htm',
        '--output', path.join(symDir, 'never_dangling.json'),
      ]);
      expect(danglingParse.status).toBe(1);
      expect(danglingParse.stderr).toMatch(/DANGLING_SYMLINK|dangling/i);

      const cycleA = path.join(symDir, 'cycle_a.csv');
      const cycleB = path.join(symDir, 'cycle_b.csv');
      symlinkSync(cycleB, cycleA);
      symlinkSync(cycleA, cycleB);
      const cycleParse = runCli(PARSE_ALFRED, [
        '--input', cycleA,
        '--indicator-id', 'usd-nfp',
        '--source-name', 'ALFRED Synthetic PAYEMS',
        '--source-url', 'https://www.bls.gov/news.release/empsit.nr0.htm',
        '--output', path.join(symDir, 'never_cycle.json'),
      ]);
      expect(cycleParse.status).toBe(1);
      expect(cycleParse.stderr).toMatch(/SYMLINK_CYCLE|cycle/i);

      const cycleDrafts = path.join(symDir, 'cycle_drafts.json');
      writeFileSync(cycleDrafts, JSON.stringify({
        ...cleanDrafts,
        inputFile: { ...cleanDrafts.inputFile, relativePath: path.relative(process.cwd(), cycleA) },
      }), 'utf8');
      const cycleBuild = runCli(BUILD_BUNDLE, [
        '--dataset-id', 's47314-cycle-build',
        '--releases', cycleDrafts,
        '--schedules', schedulesPath,
        '--fx', fxJson,
        '--evaluation-as-of', '2024-08-01T00:00:00Z',
        '--created-at', '2024-08-01T00:00:00Z',
        '--output-dir', path.join(symDir, 'never_cycle_build'),
      ]);
      expect(cycleBuild.status).toBe(1);
      expect(cycleBuild.stderr).toMatch(/SYMLINK_CYCLE|cycle/i);
    }, 30_000);
  });

  describe('Step 4.7.3.16 final consolidated repair regressions', () => {
    const sha256Hex = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');

    it('supports explicit raw-manifest binding for PAYEMS and CPIAUCSL while failing closed on unbound/tampered/forged inputs', () => {
      const s16Dir = path.join(workDir, 's47316_binding');
      mkdirSync(s16Dir, { recursive: true });

      const makeRawManifest = (seriesId: string, csvFileName: string, csvText: string, rowCount: number, missingValueCount: number) => ({
        schemaVersion: '1.1',
        tool: 'fetch-alfred-local.mjs',
        status: 'COMPLETED_CLEAN',
        seriesId,
        publicSeriesUrl: `https://alfred.stlouisfed.org/series?id=${seriesId}`,
        vintageSnapshotMode: 'interval_expanded_from_output_type_1',
        snapshotSemantics: 'interval_expanded_history',
        isIncompleteDataset: false,
        isEmptyDataset: false,
        allValuesMissing: false,
        hasUsableNumericObservation: true,
        usableNumericObservationCount: rowCount - missingValueCount,
        allowRejectedObservationsUsed: false,
        firstReleaseDatingVerified: true,
        safeForAutomaticFirstReleaseNormalization: true,
        warnings: [],
        rejectedObservations: [],
        outputCsv: {
          written: true,
          fileName: csvFileName,
          sha256: sha256Hex(csvText),
          rowCount,
          missingValueCount,
          rejectedObservationCount: 0,
        },
      });

      // --- 1. PAYEMS (with numeric zero, missing value, and legitimate revision) ---
      const payemsCsvText = [
        'observation_date,vintage_date,value',
        '2023-12-01,2024-02-02,157000',
        '2024-01-01,2024-02-02,157000',
        '2023-12-01,2024-03-08,157000',
        '2024-01-01,2024-03-08,157025',
        '2024-02-01,2024-03-08,',
        '',
      ].join('\n');
      const payemsCsv = path.join(s16Dir, 'PAYEMS_vintages.csv');
      writeFileSync(payemsCsv, payemsCsvText, 'utf8');
      const payemsRawManifest = path.join(s16Dir, 'PAYEMS_raw_retrieval_manifest.json');
      const payemsRawJson = JSON.stringify(
        makeRawManifest('PAYEMS', 'PAYEMS_vintages.csv', payemsCsvText, 5, 1),
        null,
        2,
      );
      writeFileSync(payemsRawManifest, payemsRawJson, 'utf8');

      // Unbound raw manifest fails closed in parse-alfred-local.mjs
      const unboundParse = runCli(PARSE_ALFRED, [
        '--input', payemsCsv,
        '--manifest', payemsRawManifest,
        '--indicator-id', 'usd-nfp',
        '--source-name', 'ALFRED Synthetic PAYEMS',
        '--source-url', 'https://alfred.stlouisfed.org/series?id=PAYEMS',
        '--start-period', '2024-01',
        '--end-period', '2024-01',
        '--output', path.join(s16Dir, 'never_unbound.json'),
      ]);
      expect(unboundParse.status).toBe(1);
      expect(unboundParse.stderr).toMatch(/missing or invalid normalizationConfig/i);

      // Refuses to overwrite the original raw manifest
      const overwriteRaw = runCli(BIND_ALFRED, [
        '--manifest', payemsRawManifest,
        '--indicator-id', 'usd-nfp',
        '--series-id', 'PAYEMS',
        '--start-period', '2024-01',
        '--end-period', '2024-01',
        '--precision', 'none',
        '--source-name', 'ALFRED Synthetic PAYEMS',
        '--source-url', 'https://alfred.stlouisfed.org/series?id=PAYEMS',
        '--operator-confirmed',
        '--operator-id', 'audit-op',
        '--bound-at', '2024-08-01T00:00:00Z',
        '--output', payemsRawManifest,
      ]);
      expect(overwriteRaw.status).toBe(1);
      expect(overwriteRaw.stderr).toMatch(/Refusing to overwrite/i);

      // Refuses missing operator confirmation
      const noConfirm = runCli(BIND_ALFRED, [
        '--manifest', payemsRawManifest,
        '--indicator-id', 'usd-nfp',
        '--series-id', 'PAYEMS',
        '--start-period', '2024-01',
        '--end-period', '2024-01',
        '--precision', 'none',
        '--source-name', 'ALFRED Synthetic PAYEMS',
        '--source-url', 'https://alfred.stlouisfed.org/series?id=PAYEMS',
        '--operator-id', 'audit-op',
        '--bound-at', '2024-08-01T00:00:00Z',
        '--output', path.join(s16Dir, 'never_noconfirm.json'),
      ]);
      expect(noConfirm.status).toBe(1);
      expect(noConfirm.stderr).toMatch(/--operator-confirmed/i);

      // Refuses silent omission of precision
      const missingPrecision = runCli(BIND_ALFRED, [
        '--manifest', payemsRawManifest,
        '--indicator-id', 'usd-nfp',
        '--series-id', 'PAYEMS',
        '--start-period', '2024-01',
        '--end-period', '2024-01',
        '--source-name', 'ALFRED Synthetic PAYEMS',
        '--source-url', 'https://alfred.stlouisfed.org/series?id=PAYEMS',
        '--operator-confirmed',
        '--operator-id', 'audit-op',
        '--bound-at', '2024-08-01T00:00:00Z',
        '--output', path.join(s16Dir, 'never_noprec.json'),
      ]);
      expect(missingPrecision.status).toBe(1);
      expect(missingPrecision.stderr).toMatch(/--precision/i);

      // Legitimate PAYEMS binding succeeds and preserves raw manifest verbatim
      const payemsBoundManifest = path.join(s16Dir, 'PAYEMS_retrieval_manifest.json');
      const bindPayems = runCli(BIND_ALFRED, [
        '--manifest', payemsRawManifest,
        '--indicator-id', 'usd-nfp',
        '--series-id', 'PAYEMS',
        '--start-period', '2024-01',
        '--end-period', '2024-01',
        '--precision', 'none',
        '--source-name', 'ALFRED Synthetic PAYEMS',
        '--source-url', 'https://alfred.stlouisfed.org/series?id=PAYEMS',
        '--operator-confirmed',
        '--operator-id', 'audit-op',
        '--bound-at', '2024-08-01T00:00:00Z',
        '--output', payemsBoundManifest,
      ]);
      expect(bindPayems.status, bindPayems.stderr).toBe(0);
      expect(readFileSync(payemsRawManifest, 'utf8')).toBe(payemsRawJson);
      const boundPayemsDoc = JSON.parse(readFileSync(payemsBoundManifest, 'utf8'));
      expect(boundPayemsDoc.normalizationBinding.operatorConfirmed).toBe(true);
      expect(boundPayemsDoc.normalizationBinding.sourceRetrievalManifest.sha256).toBe(sha256Hex(payemsRawJson));
      expect(boundPayemsDoc.normalizationBinding.sourceCsv.sha256).toBe(sha256Hex(payemsCsvText));
      expect(boundPayemsDoc.normalizationBinding.officialObservationTransform).toBe('period_over_period_change');

      // Re-binding an already-bound manifest is rejected
      const rebind = runCli(BIND_ALFRED, [
        '--manifest', payemsBoundManifest,
        '--indicator-id', 'usd-nfp',
        '--series-id', 'PAYEMS',
        '--start-period', '2024-01',
        '--end-period', '2024-01',
        '--precision', 'none',
        '--source-name', 'ALFRED Synthetic PAYEMS',
        '--source-url', 'https://alfred.stlouisfed.org/series?id=PAYEMS',
        '--operator-confirmed',
        '--operator-id', 'audit-op',
        '--bound-at', '2024-08-01T00:00:00Z',
        '--output', path.join(s16Dir, 'never_rebind_retrieval_manifest.json'),
      ]);
      expect(rebind.status).toBe(1);
      expect(rebind.stderr).toMatch(/already contains/i);

      // Bound PAYEMS parses cleanly, preserves zero (rev 0 = 0) and revision (rev 1 = 25)
      const payemsDrafts = path.join(s16Dir, 'payems_drafts.json');
      const parsePayems = runCli(PARSE_ALFRED, [
        '--input', payemsCsv,
        '--manifest', payemsBoundManifest,
        '--indicator-id', 'usd-nfp',
        '--source-name', 'ALFRED Synthetic PAYEMS',
        '--source-url', 'https://alfred.stlouisfed.org/series?id=PAYEMS',
        '--start-period', '2024-01',
        '--end-period', '2024-01',
        '--output', payemsDrafts,
      ]);
      expect(parsePayems.status, parsePayems.stderr).toBe(0);
      const parsedPayems = JSON.parse(readFileSync(payemsDrafts, 'utf8'));
      expect(parsedPayems.manifestVerification.diagnosticOnly).toBe(false);
      expect(parsedPayems.releases).toHaveLength(2);
      expect(parsedPayems.releases[0].actualValue).toBe(0);
      expect(parsedPayems.releases[0].revisionNumber).toBe(0);
      expect(parsedPayems.releases[1].actualValue).toBe(25);
      expect(parsedPayems.releases[1].revisedFromValue).toBe(0);
      expect(parsedPayems.releases[1].revisionNumber).toBe(1);

      // --- 2. CPIAUCSL bound via explicit JSON --config (precision=2) ---
      const cpiCsvText = [
        'observation_date,vintage_date,value',
        '2023-12-01,2024-02-13,306.746',
        '2024-01-01,2024-02-13,308.417',
        '',
      ].join('\n');
      const cpiCsv = path.join(s16Dir, 'CPIAUCSL_vintages.csv');
      writeFileSync(cpiCsv, cpiCsvText, 'utf8');
      const cpiRawManifest = path.join(s16Dir, 'CPIAUCSL_raw_retrieval_manifest.json');
      writeFileSync(
        cpiRawManifest,
        JSON.stringify(makeRawManifest('CPIAUCSL', 'CPIAUCSL_vintages.csv', cpiCsvText, 2, 0), null, 2),
        'utf8',
      );
      const cpiCfgPath = path.join(s16Dir, 'cpi_config.json');
      writeFileSync(
        cpiCfgPath,
        JSON.stringify({
          version: '1.0',
          indicatorId: 'usd-cpi-headline',
          seriesId: 'CPIAUCSL',
          startPeriod: '2024-01',
          endPeriod: '2024-01',
          derivedPrecisionDecimals: 2,
          sourceName: 'ALFRED Synthetic CPIAUCSL',
          sourceUrl: 'https://alfred.stlouisfed.org/series?id=CPIAUCSL',
        }),
        'utf8',
      );
      const cpiBoundManifest = path.join(s16Dir, 'CPIAUCSL_retrieval_manifest.json');
      const bindCpi = runCli(BIND_ALFRED, [
        '--manifest', cpiRawManifest,
        '--config', cpiCfgPath,
        '--operator-confirmed',
        '--operator-id', 'audit-op',
        '--bound-at', '2024-08-01T00:00:00Z',
        '--output', cpiBoundManifest,
      ]);
      expect(bindCpi.status, bindCpi.stderr).toBe(0);
      const cpiDrafts = path.join(s16Dir, 'cpi_drafts.json');
      const parseCpi = runCli(PARSE_ALFRED, [
        '--input', cpiCsv,
        '--manifest', cpiBoundManifest,
        '--indicator-id', 'usd-cpi-headline',
        '--source-name', 'ALFRED Synthetic CPIAUCSL',
        '--source-url', 'https://alfred.stlouisfed.org/series?id=CPIAUCSL',
        '--start-period', '2024-01',
        '--end-period', '2024-01',
        '--precision', '2',
        '--output', cpiDrafts,
      ]);
      expect(parseCpi.status, parseCpi.stderr).toBe(0);
      const parsedCpi = JSON.parse(readFileSync(cpiDrafts, 'utf8'));
      expect(parsedCpi.releases[0].actualValue).toBe(0.54);

      // Tampering with normalizationConfig fails closed even after binding
      const tamperedManifest = path.join(s16Dir, 'CPIAUCSL_tampered_retrieval_manifest.json');
      const tamperedDoc = JSON.parse(readFileSync(cpiBoundManifest, 'utf8'));
      tamperedDoc.normalizationConfig.derivedPrecisionDecimals = 4;
      writeFileSync(tamperedManifest, JSON.stringify(tamperedDoc), 'utf8');
      const parseTampered = runCli(PARSE_ALFRED, [
        '--input', cpiCsv,
        '--manifest', tamperedManifest,
        '--indicator-id', 'usd-cpi-headline',
        '--source-name', 'ALFRED Synthetic CPIAUCSL',
        '--source-url', 'https://alfred.stlouisfed.org/series?id=CPIAUCSL',
        '--start-period', '2024-01',
        '--end-period', '2024-01',
        '--precision', '4',
        '--output', path.join(s16Dir, 'never_tampered.json'),
      ]);
      expect(parseTampered.status).toBe(1);
      expect(parseTampered.stderr).toMatch(/normalizationConfigSha256 mismatch|normalizationBinding/i);

      // Forged publicSeriesUrl (even with recomputed config SHA-256) fails closed
      const forgedUrlManifest = path.join(s16Dir, 'PAYEMS_forged_url_retrieval_manifest.json');
      writeFileSync(
        forgedUrlManifest,
        JSON.stringify(
          withNormConfig(
            {
              ...makeRawManifest('PAYEMS', 'PAYEMS_vintages.csv', payemsCsvText, 5, 1),
              publicSeriesUrl: 'https://evil.example/forged',
            },
            {
              indicatorId: 'usd-nfp',
              seriesId: 'PAYEMS',
              startPeriod: '2024-01',
              endPeriod: '2024-01',
              sourceName: 'ALFRED Synthetic PAYEMS',
              sourceUrl: 'https://evil.example/forged',
            },
          ),
        ),
        'utf8',
      );
      const parseForgedUrl = runCli(PARSE_ALFRED, [
        '--input', payemsCsv,
        '--manifest', forgedUrlManifest,
        '--indicator-id', 'usd-nfp',
        '--source-name', 'ALFRED Synthetic PAYEMS',
        '--source-url', 'https://evil.example/forged',
        '--start-period', '2024-01',
        '--end-period', '2024-01',
        '--output', path.join(s16Dir, 'never_forged_url.json'),
      ]);
      expect(parseForgedUrl.status).toBe(1);
      expect(parseForgedUrl.stderr).toMatch(/publicSeriesUrl mismatch/i);

      // Omitted publicSeriesUrl (even with recomputed config SHA-256) fails closed
      const omittedUrlManifestObj: Record<string, unknown> = {
        ...withNormConfig(
          makeRawManifest('PAYEMS', 'PAYEMS_vintages.csv', payemsCsvText, 5, 1),
          {
            indicatorId: 'usd-nfp',
            seriesId: 'PAYEMS',
            startPeriod: '2024-01',
            endPeriod: '2024-01',
            sourceName: 'ALFRED Synthetic PAYEMS',
            sourceUrl: 'https://evil.example/forged',
          },
        ),
      };
      delete omittedUrlManifestObj.publicSeriesUrl;
      const omittedUrlManifest = path.join(s16Dir, 'PAYEMS_omitted_url_retrieval_manifest.json');
      writeFileSync(omittedUrlManifest, JSON.stringify(omittedUrlManifestObj), 'utf8');
      const parseOmittedUrl = runCli(PARSE_ALFRED, [
        '--input', payemsCsv,
        '--manifest', omittedUrlManifest,
        '--indicator-id', 'usd-nfp',
        '--source-name', 'ALFRED Synthetic PAYEMS',
        '--source-url', 'https://evil.example/forged',
        '--start-period', '2024-01',
        '--end-period', '2024-01',
        '--output', path.join(s16Dir, 'never_omitted_url.json'),
      ]);
      expect(parseOmittedUrl.status).toBe(1);
      expect(parseOmittedUrl.stderr).toMatch(/missing required publicSeriesUrl/i);

      // Mode B outputCsv.fileName fails closed even when input CSV has a Mode A filename
      const modeBNameManifest = path.join(s16Dir, 'PAYEMS_modeb_name_retrieval_manifest.json');
      writeFileSync(
        modeBNameManifest,
        JSON.stringify(
          makeRawManifest('PAYEMS', 'PAYEMS_point_in_time_snapshots.csv', payemsCsvText, 5, 1),
        ),
        'utf8',
      );
      const parseModeBName = runCli(PARSE_ALFRED, [
        '--input', payemsCsv,
        '--manifest', modeBNameManifest,
        '--indicator-id', 'usd-nfp',
        '--source-name', 'ALFRED Synthetic PAYEMS',
        '--source-url', 'https://alfred.stlouisfed.org/series?id=PAYEMS',
        '--start-period', '2024-01',
        '--end-period', '2024-01',
        '--output', path.join(s16Dir, 'never_modeb_name.json'),
      ]);
      expect(parseModeBName.status).toBe(1);
      expect(parseModeBName.stderr).toMatch(/Mode B point-in-time snapshot CSV filename/i);

      // Quarterly canonical duplicate fails closed by default and warns visibly in diagnostic mode
      const gdpCsvText = [
        'observation_date,vintage_date,value',
        '2023-10-01,2024-04-25,2.5',
        '2024-01-01,2024-04-25,1.6',
        '2024-03-15,2024-04-25,1.6',
        '',
      ].join('\n');
      const gdpCsv = path.join(s16Dir, 'A191RL1Q225SBEA_vintages.csv');
      writeFileSync(gdpCsv, gdpCsvText, 'utf8');
      const gdpManifest = path.join(s16Dir, 'A191RL1Q225SBEA_retrieval_manifest.json');
      writeFileSync(
        gdpManifest,
        JSON.stringify(
          withNormConfig(
            makeRawManifest('A191RL1Q225SBEA', 'A191RL1Q225SBEA_vintages.csv', gdpCsvText, 3, 0),
            {
              indicatorId: 'usd-gdp',
              seriesId: 'A191RL1Q225SBEA',
              startPeriod: '2024-Q1',
              endPeriod: '2024-Q1',
              sourceName: 'ALFRED Synthetic GDP',
              sourceUrl: 'https://alfred.stlouisfed.org/series?id=A191RL1Q225SBEA',
            },
          ),
        ),
        'utf8',
      );
      const qDupDefault = runCli(PARSE_ALFRED, [
        '--input', gdpCsv,
        '--manifest', gdpManifest,
        '--indicator-id', 'usd-gdp',
        '--source-name', 'ALFRED Synthetic GDP',
        '--source-url', 'https://alfred.stlouisfed.org/series?id=A191RL1Q225SBEA',
        '--start-period', '2024-Q1',
        '--end-period', '2024-Q1',
        '--output', path.join(s16Dir, 'never_qdup.json'),
      ]);
      expect(qDupDefault.status).toBe(1);
      expect(qDupDefault.stderr).toMatch(/DUPLICATE_SOURCE_OBSERVATION.*canonical period "2024-Q1"/i);

      const qDupDiagPath = path.join(s16Dir, 'qdup_diag.json');
      const qDupDiag = runCli(PARSE_ALFRED, [
        '--input', gdpCsv,
        '--manifest', gdpManifest,
        '--indicator-id', 'usd-gdp',
        '--source-name', 'ALFRED Synthetic GDP',
        '--source-url', 'https://alfred.stlouisfed.org/series?id=A191RL1Q225SBEA',
        '--start-period', '2024-Q1',
        '--end-period', '2024-Q1',
        '--allow-unsafe-alfred-input',
        '--output', qDupDiagPath,
      ]);
      expect(qDupDiag.status, qDupDiag.stderr).toBe(0);
      expect(qDupDiag.stderr).toMatch(/WARNING:.*DUPLICATE_SOURCE_OBSERVATION/i);
      expect(JSON.parse(readFileSync(qDupDiagPath, 'utf8')).manifestVerification.diagnosticOnly).toBe(true);
    }, 30_000);

    it('resolves relative symlinks via physical parent directory and rejects escapes, cycles, and dangling links', () => {
      const symRoot = path.join(workDir, 's47316_sym');
      const ws = path.join(symRoot, 'ws');
      const nested = path.join(ws, 'raw', 'deep', 'nested');
      const internalDir = path.join(ws, 'internal');
      const outsideDir = path.join(symRoot, 'outside');
      mkdirSync(nested, { recursive: true });
      mkdirSync(internalDir, { recursive: true });
      mkdirSync(outsideDir, { recursive: true });

      const internalFile = path.join(internalDir, 'safe.csv');
      const outsideFile = path.join(outsideDir, 'secret.csv');
      writeFileSync(internalFile, 'ok\n', 'utf8');
      writeFileSync(outsideFile, 'secret\n', 'utf8');

      // Ancestor symlink inside workspace pointing back to workspace root
      const linkRoot = path.join(nested, 'linkroot');
      symlinkSync(ws, linkRoot);

      // Relative symlinks at ws root that escape ws physically
      symlinkSync('../outside/secret.csv', path.join(ws, 'escape_real.csv'));
      symlinkSync('../outside/missing.csv', path.join(ws, 'escape_dangling.csv'));

      // Legitimate internal relative symlink chain through ancestor symlink
      symlinkSync('internal/safe.csv', path.join(ws, 'legit_hop1.csv'));
      symlinkSync('legit_hop1.csv', path.join(ws, 'legit_hop2.csv'));

      // Cycle traversed via ancestor symlink
      symlinkSync('cyc_b.csv', path.join(ws, 'cyc_a.csv'));
      symlinkSync('cyc_a.csv', path.join(ws, 'cyc_b.csv'));

      // 1. Existing outside target via relative symlink through ancestor symlink
      const escRealCheck = assertInsideWorkspaceNoSymlinkEscape(
        path.join(linkRoot, 'escape_real.csv'),
        ws,
        'escape-real',
      );
      expect(escRealCheck.ok).toBe(false);
      if (!escRealCheck.ok) {
        expect(escRealCheck.code).toBe('SYMLINK_ESCAPE');
      }

      const escRealResolve = resolveRealPathFailClosed(
        path.join(linkRoot, 'escape_real.csv'),
        'escape-real',
      );
      expect(escRealResolve.ok).toBe(true);
      if (escRealResolve.ok) {
        expect(escRealResolve.realPath).toBe(outsideFile);
      }

      // 2. Dangling outside target via relative symlink through ancestor symlink
      const escDanglingCheck = assertInsideWorkspaceNoSymlinkEscape(
        path.join(linkRoot, 'escape_dangling.csv'),
        ws,
        'escape-dangling',
      );
      expect(escDanglingCheck.ok).toBe(false);
      if (!escDanglingCheck.ok) {
        expect(escDanglingCheck.code).toBe('SYMLINK_ESCAPE');
      }

      const escDanglingResolve = resolveRealPathFailClosed(
        path.join(linkRoot, 'escape_dangling.csv'),
        'escape-dangling',
      );
      expect(escDanglingResolve.ok).toBe(false);
      if (!escDanglingResolve.ok) {
        expect(escDanglingResolve.code).toBe('DANGLING_SYMLINK');
        expect(escDanglingResolve.message).toContain(path.join(outsideDir, 'missing.csv'));
      }

      // 3. Cycle through ancestor symlink
      const cycCheck = assertInsideWorkspaceNoSymlinkEscape(
        path.join(linkRoot, 'cyc_a.csv'),
        ws,
        'cycle-ancestor',
      );
      expect(cycCheck.ok).toBe(false);
      if (!cycCheck.ok) {
        expect(cycCheck.code).toBe('SYMLINK_CYCLE');
      }

      // 4. Legitimate nested internal relative symlink chain resolves cleanly inside workspace
      const legitCheck = assertInsideWorkspaceNoSymlinkEscape(
        path.join(linkRoot, 'legit_hop2.csv'),
        ws,
        'legit-chain',
      );
      expect(legitCheck.ok).toBe(true);
      const legitResolve = resolveRealPathFailClosed(
        path.join(linkRoot, 'legit_hop2.csv'),
        'legit-chain',
      );
      expect(legitResolve.ok).toBe(true);
      if (legitResolve.ok) {
        expect(legitResolve.realPath).toBe(internalFile);
      }
    });

    it('rejects contradictory PASS + R13:WARN + LEGACY_UNVERIFIED_PROVENANCE output from a custom validator in non-legacy mode', () => {
      const fxDir = path.join(workDir, 's47316_r13_contra');
      const { releasesJson, schedulesPath, fxJson } = buildValidInputs(fxDir);
      const bundleDir = path.join(fxDir, 'bundle');
      const buildRes = runCli(BUILD_BUNDLE, [
        '--dataset-id', 's47316-contra-bundle',
        '--releases', releasesJson,
        '--schedules', schedulesPath,
        '--fx', fxJson,
        '--evaluation-as-of', '2024-08-01T00:00:00Z',
        '--created-at', '2024-08-01T00:00:00Z',
        '--output-dir', bundleDir,
      ]);
      expect(buildRes.status, buildRes.stderr).toBe(0);

      const realTsxApiUrl = pathToFileURL(
        path.resolve('node_modules/tsx/dist/esm/api/index.mjs'),
      ).href;
      const hookPath = path.join(fxDir, 'contradictory_validator_hook.mjs');
      const registerPath = path.join(fxDir, 'register_contradictory_validator.mjs');
      writeFileSync(
        hookPath,
        `export async function load(url, context, nextLoad) {
          if (url === ${JSON.stringify(realTsxApiUrl)}) {
            return {
              format: 'module',
              shortCircuit: true,
              source: \`
                import { tsImport as realTsImport } from ${JSON.stringify(realTsxApiUrl + '?real')};
                export async function tsImport(specifier, parentUrl) {
                  if (specifier === './lib/validator.ts') {
                    return {
                      validateBundle() {
                        return {
                          ok: true,
                          report: {
                            overallStatus: 'PASS',
                            releaseProvenanceStatus: 'LEGACY_UNVERIFIED_PROVENANCE',
                            safeForFirstReleaseBacktest: false,
                            legacyProvenanceModeUsed: true,
                            counts: {
                              releases: { accepted: 1, input: 1 },
                              forecasts: { accepted: 0, input: 0 },
                              marketSnapshots: { accepted: 1, input: 1 },
                            },
                            errors: [],
                            warnings: [],
                            blockers: [],
                            ruleChecks: [
                              {
                                ruleId: 'R13_VERIFIED_FIRST_RELEASE_PROVENANCE',
                                status: 'WARN',
                                details: 'contradictory warn',
                              },
                            ],
                          },
                        };
                      },
                    };
                  }
                  return realTsImport(specifier, parentUrl);
                }
              \`,
            };
          }
          return nextLoad(url, context);
        }\n`,
        'utf8',
      );
      writeFileSync(
        registerPath,
        `import { register } from 'node:module';\nregister(${JSON.stringify(pathToFileURL(hookPath).href)});\n`,
        'utf8',
      );

      const outReport = path.join(fxDir, 'contra_report.json');
      const valRes = runCli(
        VALIDATE_BUNDLE,
        [
          '--dataset-id', 's47316-contra-bundle',
          '--json', path.join(bundleDir, 'dataset.json'),
          '--manifest', path.join(bundleDir, 'provenance_manifest.json'),
          '--evaluation-as-of', '2024-08-01T00:00:00Z',
          '--generated-at', '2024-08-01T00:00:00Z',
          '--output', outReport,
        ],
        ['--import', pathToFileURL(registerPath).href],
      );
      expect(valRes.status).toBe(1);
      const rep = JSON.parse(readFileSync(outReport, 'utf8'));
      expect(rep.overallStatus).toBe('FAIL');
      expect(rep.releaseProvenanceStatus).toBe('INVALID_PROVENANCE');
      expect(rep.safeForFirstReleaseBacktest).toBe(false);
      expect(rep.legacyProvenanceModeUsed).toBe(false);
      expect(rep.errors.some((e: { code: string }) => e.code === 'CONTRADICTORY_PROVENANCE_REPORT')).toBe(true);
      expect(
        rep.ruleChecks.find((c: { ruleId: string }) => c.ruleId === 'R13_VERIFIED_FIRST_RELEASE_PROVENANCE')?.status,
      ).toBe('FAIL');
    });
  });

  describe('Step 4.7.3.18 consolidated security and provenance repair regressions', () => {
    const sha256Hex = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');

    const makeRawManifest = (
      seriesId: string,
      csvFileName: string | null | undefined,
      csvText: string,
      rowCount: number,
      missingValueCount: number,
    ) => {
      const outputCsv: Record<string, unknown> = {
        written: true,
        sha256: sha256Hex(csvText),
        rowCount,
        missingValueCount,
        rejectedObservationCount: 0,
      };
      if (csvFileName !== undefined) {
        outputCsv.fileName = csvFileName;
      }
      return {
        schemaVersion: '1.1',
        tool: 'fetch-alfred-local.mjs',
        status: 'COMPLETED_CLEAN',
        seriesId,
        publicSeriesUrl: `https://alfred.stlouisfed.org/series?id=${seriesId}`,
        vintageSnapshotMode: 'interval_expanded_from_output_type_1',
        snapshotSemantics: 'interval_expanded_history',
        isIncompleteDataset: false,
        isEmptyDataset: false,
        allValuesMissing: false,
        hasUsableNumericObservation: true,
        usableNumericObservationCount: rowCount - missingValueCount,
        allowRejectedObservationsUsed: false,
        firstReleaseDatingVerified: true,
        safeForAutomaticFirstReleaseNormalization: true,
        warnings: [],
        rejectedObservations: [],
        outputCsv,
      };
    };

    it('H1: resolves intermediate symlinks before ".." in POSIX order and rejects escapes without misclassifying as self-cycles', () => {
      const root = path.join(workDir, 's47318_h1');
      const ws = path.join(root, 'ws');
      const outside = path.join(root, 'outside');
      const internalDeep = path.join(ws, 'internal', 'deep');
      mkdirSync(path.join(outside, 'sub'), { recursive: true });
      mkdirSync(internalDeep, { recursive: true });

      const secretFile = path.join(outside, 'secret.csv');
      const safeFile = path.join(ws, 'internal', 'safe.csv');
      writeFileSync(secretFile, 'SECRET\n', 'utf8');
      writeFileSync(safeFile, 'SAFE\n', 'utf8');

      // Exact H1 reproduction: ws/sub -> ../outside/sub, ws/escape_via_sub.csv -> sub/../secret.csv
      symlinkSync('../outside/sub', path.join(ws, 'sub'));
      const escapeLink = path.join(ws, 'escape_via_sub.csv');
      symlinkSync('sub/../secret.csv', escapeLink);

      // Dangling escape variant via intermediate symlink + ".."
      const danglingEscapeLink = path.join(ws, 'dangling_via_sub.csv');
      symlinkSync('sub/../missing.csv', danglingEscapeLink);

      // 1. assertInsideWorkspaceNoSymlinkEscape MUST reject existing escape as SYMLINK_ESCAPE
      const escCheck = assertInsideWorkspaceNoSymlinkEscape(escapeLink, ws, 'h1-escape');
      expect(escCheck.ok).toBe(false);
      if (!escCheck.ok) {
        expect(escCheck.code).toBe('SYMLINK_ESCAPE');
      }

      // 2. Dangling escape variant MUST also be rejected as SYMLINK_ESCAPE
      const dangEscCheck = assertInsideWorkspaceNoSymlinkEscape(
        danglingEscapeLink,
        ws,
        'h1-dangling-escape',
      );
      expect(dangEscCheck.ok).toBe(false);
      if (!dangEscCheck.ok) {
        expect(dangEscCheck.code).toBe('SYMLINK_ESCAPE');
      }

      // 3. resolveRealPathFailClosed follows POSIX semantics to real outside file (not DANGLING/CYCLE)
      const escResolve = resolveRealPathFailClosed(escapeLink, 'h1-escape');
      expect(escResolve.ok).toBe(true);
      if (escResolve.ok) {
        expect(escResolve.realPath).toBe(secretFile);
      }

      // 4. Dangling physical path points to outside/missing.csv (not ws/missing.csv)
      const dangEscResolve = resolveRealPathFailClosed(danglingEscapeLink, 'h1-dangling-escape');
      expect(dangEscResolve.ok).toBe(false);
      if (!dangEscResolve.ok) {
        expect(dangEscResolve.code).toBe('DANGLING_SYMLINK');
        expect(dangEscResolve.message).toContain(path.join(outside, 'missing.csv'));
      }

      // 5. Same-basename symlink escape via sub/../PAYEMS_retrieval_manifest.json reports SYMLINK_ESCAPE (not SYMLINK_CYCLE)
      const csvText = 'observation_date,vintage_date,value\n2023-12-01,2024-02-02,157000\n2024-01-01,2024-02-02,157000\n';
      writeFileSync(path.join(outside, 'PAYEMS_vintages.csv'), csvText, 'utf8');
      writeFileSync(
        path.join(outside, 'PAYEMS_retrieval_manifest.json'),
        JSON.stringify(makeRawManifest('PAYEMS', 'PAYEMS_vintages.csv', csvText, 2, 0)),
        'utf8',
      );
      const sameNameEsc = path.join(ws, 'PAYEMS_retrieval_manifest.json');
      symlinkSync('sub/../PAYEMS_retrieval_manifest.json', sameNameEsc);
      const sameNameCheck = assertInsideWorkspaceNoSymlinkEscape(sameNameEsc, ws, 'same-name-esc');
      expect(sameNameCheck.ok).toBe(false);
      if (!sameNameCheck.ok) {
        expect(sameNameCheck.code).toBe('SYMLINK_ESCAPE');
      }

      const bindEscRes = runCli(BIND_ALFRED, [
        '--workspace-root', ws,
        '--manifest', sameNameEsc,
        '--indicator-id', 'usd-nfp',
        '--series-id', 'PAYEMS',
        '--start-period', '2024-01',
        '--end-period', '2024-01',
        '--precision', 'none',
        '--source-name', 'ALFRED Synthetic PAYEMS',
        '--source-url', 'https://alfred.stlouisfed.org/series?id=PAYEMS',
        '--operator-confirmed',
        '--operator-id', 'auditor',
        '--bound-at', '2024-08-01T00:00:00Z',
        '--output', path.join(ws, 'PAYEMS_bound_retrieval_manifest.json'),
      ]);
      expect(bindEscRes.status).toBe(1);
      expect(bindEscRes.stderr).toMatch(/SYMLINK_ESCAPE/);
      expect(bindEscRes.stderr).not.toMatch(/SYMLINK_CYCLE/);

      // 6. Legitimate internal symlink followed by ".." stays inside ws and passes
      symlinkSync('internal/deep', path.join(ws, 'in_sub'));
      const internalRel = path.join(ws, 'internal_via_sub.csv');
      symlinkSync('in_sub/../safe.csv', internalRel);
      expect(assertInsideWorkspaceNoSymlinkEscape(internalRel, ws, 'internal-rel').ok).toBe(true);
      const internalResolve = resolveRealPathFailClosed(internalRel, 'internal-rel');
      expect(internalResolve.ok).toBe(true);
      if (internalResolve.ok) {
        expect(internalResolve.realPath).toBe(safeFile);
      }

      // 7. Direct and indirect cycles still fail closed as SYMLINK_CYCLE
      const selfLink = path.join(ws, 'self_dir');
      symlinkSync('self_dir', selfLink);
      const selfEscCheck = assertInsideWorkspaceNoSymlinkEscape(path.join(selfLink, 'x.csv'), ws, 'self');
      expect(selfEscCheck.ok).toBe(false);
      if (!selfEscCheck.ok) {
        expect(selfEscCheck.code).toBe('SYMLINK_CYCLE');
      }
      const selfResolve = resolveRealPathFailClosed(path.join(selfLink, 'x.csv'), 'self');
      expect(selfResolve.ok).toBe(false);
      if (!selfResolve.ok) {
        expect(selfResolve.code).toBe('SYMLINK_CYCLE');
      }

      const cyc1 = path.join(ws, 'cyc1.csv');
      const cyc2 = path.join(ws, 'cyc2.csv');
      symlinkSync('cyc2.csv', cyc1);
      symlinkSync('cyc1.csv', cyc2);
      const cyc1Check = assertInsideWorkspaceNoSymlinkEscape(cyc1, ws, 'cyc');
      expect(cyc1Check.ok).toBe(false);
      if (!cyc1Check.ok) {
        expect(cyc1Check.code).toBe('SYMLINK_CYCLE');
      }
      const cyc1Resolve = resolveRealPathFailClosed(cyc1, 'cyc');
      expect(cyc1Resolve.ok).toBe(false);
      if (!cyc1Resolve.ok) {
        expect(cyc1Resolve.code).toBe('SYMLINK_CYCLE');
      }
    });

    it('M1/L1/L2/L3: enforces mandatory normalizationBinding, strict binding/period validation, raw manifest hash check, and mandatory Mode A outputCsv.fileName', () => {
      const s18Dir = path.join(workDir, 's47318_prov');
      mkdirSync(s18Dir, { recursive: true });
      const payemsCsvText = [
        'observation_date,vintage_date,value',
        '2023-12-01,2024-02-02,157000',
        '2024-01-01,2024-02-02,157000',
        '2023-12-01,2024-03-08,157000',
        '2024-01-01,2024-03-08,157025',
        '',
      ].join('\n');
      const payemsCsv = path.join(s18Dir, 'PAYEMS_vintages.csv');
      writeFileSync(payemsCsv, payemsCsvText, 'utf8');
      const rawManifestPath = path.join(s18Dir, 'PAYEMS_raw_retrieval_manifest.json');
      const rawManifestText = JSON.stringify(
        makeRawManifest('PAYEMS', 'PAYEMS_vintages.csv', payemsCsvText, 4, 0),
        null,
        2,
      );
      writeFileSync(rawManifestPath, rawManifestText, 'utf8');

      // L2: mixed-format & inverted period windows rejected with exit 1 and no output written
      const mixedOut = path.join(s18Dir, 'never_mixed_retrieval_manifest.json');
      const mixedRes = runCli(BIND_ALFRED, [
        '--manifest', rawManifestPath,
        '--indicator-id', 'usd-nfp',
        '--series-id', 'PAYEMS',
        '--start-period', '2024-06',
        '--end-period', '2024-01-15',
        '--precision', 'none',
        '--source-name', 'ALFRED Synthetic PAYEMS',
        '--source-url', 'https://alfred.stlouisfed.org/series?id=PAYEMS',
        '--operator-confirmed',
        '--operator-id', 'auditor',
        '--bound-at', '2024-08-01T00:00:00Z',
        '--output', mixedOut,
      ]);
      expect(mixedRes.status).toBe(1);
      expect(mixedRes.stderr).toMatch(/mixed-format/i);
      expect(existsSync(mixedOut)).toBe(false);

      expect(validatePeriodWindow('2024-Q1', '2024-03').valid).toBe(false);
      expect(validatePeriodWindow('2024-06', '2024-01').valid).toBe(false);
      expect(validatePeriodWindow('2024-Q3', '2024-Q1').valid).toBe(false);
      expect(validatePeriodWindow('2024-02-30', '2024-03-01').valid).toBe(false);
      expect(validatePeriodWindow('2024-01', '2024-06').valid).toBe(true);
      expect(validatePeriodWindow('2024-Q1', '2024-Q4').valid).toBe(true);
      expect(validatePeriodWindow('2024-01-06', '2024-01-13').valid).toBe(true);

      // Valid bind produces traceable bound manifest
      const boundManifestPath = path.join(s18Dir, 'PAYEMS_retrieval_manifest.json');
      const bindOk = runCli(BIND_ALFRED, [
        '--manifest', rawManifestPath,
        '--indicator-id', 'usd-nfp',
        '--series-id', 'PAYEMS',
        '--start-period', '2024-01',
        '--end-period', '2024-01',
        '--precision', 'none',
        '--source-name', 'ALFRED Synthetic PAYEMS',
        '--source-url', 'https://alfred.stlouisfed.org/series?id=PAYEMS',
        '--operator-confirmed',
        '--operator-id', 'auditor',
        '--bound-at', '2024-08-01T00:00:00Z',
        '--output', boundManifestPath,
      ]);
      expect(bindOk.status, bindOk.stderr).toBe(0);
      const boundDoc = JSON.parse(readFileSync(boundManifestPath, 'utf8'));

      // L1: direct validateNormalizationBindingObject negative & positive checks
      const expectedBinding = {
        csvSha256: boundDoc.outputCsv.sha256,
        csvFileName: boundDoc.outputCsv.fileName,
        canonicalPublicSeriesUrl: 'https://alfred.stlouisfed.org/series?id=PAYEMS',
        indicatorId: 'usd-nfp',
        seriesId: 'PAYEMS',
        normalizationConfigSha256: boundDoc.normalizationConfigSha256,
        sourceRetrievalManifestSha256: sha256Hex(rawManifestText),
      };
      expect(validateNormalizationBindingObject(boundDoc.normalizationBinding, expectedBinding).valid).toBe(true);
      expect(
        validateNormalizationBindingObject(
          { ...boundDoc.normalizationBinding, boundAtUtc: '2024-02-30T00:00:00Z' },
          expectedBinding,
        ).valid,
      ).toBe(false);
      expect(
        validateNormalizationBindingObject(
          { ...boundDoc.normalizationBinding, boundByTool: 'other-tool.mjs' },
          expectedBinding,
        ).valid,
      ).toBe(false);
      expect(
        validateNormalizationBindingObject(
          {
            ...boundDoc.normalizationBinding,
            sourceRetrievalManifest: {
              ...boundDoc.normalizationBinding.sourceRetrievalManifest,
              sha256: ' ' + boundDoc.normalizationBinding.sourceRetrievalManifest.sha256,
            },
          },
          expectedBinding,
        ).valid,
      ).toBe(false);
      expect(
        validateNormalizationBindingObject(
          {
            ...boundDoc.normalizationBinding,
            sourceCsv: {
              ...boundDoc.normalizationBinding.sourceCsv,
              sha256: 'not-a-sha256',
            },
          },
          expectedBinding,
        ).valid,
      ).toBe(false);
      expect(
        validateNormalizationBindingObject(
          {
            ...boundDoc.normalizationBinding,
            sourceRetrievalManifest: {
              ...boundDoc.normalizationBinding.sourceRetrievalManifest,
              sha256: 'f'.repeat(64),
            },
          },
          expectedBinding,
        ).valid,
      ).toBe(false);

      // M1: omitting/nulling/malforming normalizationBinding on a bound manifest MUST fail closed
      const strippedBinding: Record<string, unknown> = { ...boundDoc };
      delete strippedBinding.normalizationBinding;
      const directStripped = validateRetrievalManifestDocument(strippedBinding, {
        expectedSeriesId: 'PAYEMS',
        sha256Hex,
        requirePublicSeriesUrl: true,
      });
      expect(directStripped.integrityFailures.some((m: string) => /normalizationBinding/i.test(m))).toBe(true);

      const strippedPath = path.join(s18Dir, 'PAYEMS_stripped_retrieval_manifest.json');
      writeFileSync(strippedPath, JSON.stringify(strippedBinding), 'utf8');
      for (const extra of [[], ['--allow-unsafe-alfred-input']]) {
        const res = runCli(PARSE_ALFRED, [
          '--input', payemsCsv,
          '--manifest', strippedPath,
          '--indicator-id', 'usd-nfp',
          '--source-name', 'ALFRED Synthetic PAYEMS',
          '--source-url', 'https://alfred.stlouisfed.org/series?id=PAYEMS',
          '--start-period', '2024-01',
          '--end-period', '2024-01',
          ...extra,
          '--output', path.join(s18Dir, 'never_stripped.json'),
        ]);
        expect(res.status).toBe(1);
        expect(res.stderr).toMatch(/normalizationBinding/i);
      }

      for (const badBinding of [null, 'bad', {}]) {
        const badBindObj = { ...boundDoc, normalizationBinding: badBinding };
        const badVal = validateRetrievalManifestDocument(badBindObj, {
          expectedSeriesId: 'PAYEMS',
          sha256Hex,
          requirePublicSeriesUrl: true,
        });
        expect(badVal.integrityFailures.length).toBeGreaterThan(0);
      }

      // L3: mandatory Mode A outputCsv.fileName checks (missing, null, empty, whitespace, traversal, absolute, separator, non-Mode-A, Mode B)
      const badNames: Array<[string, string | null | undefined]> = [
        ['missing', undefined],
        ['null', null],
        ['empty', ''],
        ['whitespace', '   '],
        ['padded', ' PAYEMS_vintages.csv '],
        ['traversal', '../PAYEMS_vintages.csv'],
        ['absolute', '/tmp/PAYEMS_vintages.csv'],
        ['slash', 'sub/PAYEMS_vintages.csv'],
        ['backslash', 'sub\\PAYEMS_vintages.csv'],
        ['non_mode_a', 'PAYEMS.csv'],
        ['mode_b', 'PAYEMS_point_in_time_snapshots.csv'],
      ];
      for (const [label, fn] of badNames) {
        const mObj = makeRawManifest('PAYEMS', fn, payemsCsvText, 4, 0);
        const val = validateRetrievalManifestDocument(mObj, {
          expectedSeriesId: 'PAYEMS',
          sha256Hex,
          requireNormalizationConfig: false,
          requirePublicSeriesUrl: true,
        });
        expect(
          val.integrityFailures.length + val.safetyFailures.length,
          `expected failure for outputCsv.fileName=${label}`,
        ).toBeGreaterThan(0);
      }

      // Full E2E synthetic workflow: raw -> bind -> parse -> fx -> build -> validate (initial & latest)
      const draftsOut = path.join(s18Dir, 'payems_drafts.json');
      const parseRes = runCli(PARSE_ALFRED, [
        '--input', payemsCsv,
        '--manifest', boundManifestPath,
        '--indicator-id', 'usd-nfp',
        '--source-name', 'ALFRED Synthetic PAYEMS',
        '--source-url', 'https://alfred.stlouisfed.org/series?id=PAYEMS',
        '--start-period', '2024-01',
        '--end-period', '2024-01',
        '--output', draftsOut,
      ]);
      expect(parseRes.status, parseRes.stderr).toBe(0);

      const fxCsv = path.join(s18Dir, 'eurusd.csv');
      writeFileSync(
        fxCsv,
        [
          'barStartRaw,barEndRaw,open,close',
          '2024-02-02T13:29:00Z,2024-02-02T13:30:00Z,1.0940,1.0942',
          '2024-02-02T13:30:00Z,2024-02-02T13:31:00Z,1.0943,1.0948',
          '2024-02-02T13:44:00Z,2024-02-02T13:45:00Z,1.0962,1.0965',
          '2024-02-02T13:59:00Z,2024-02-02T14:00:00Z,1.0968,1.0970',
          '2024-02-02T14:29:00Z,2024-02-02T14:30:00Z,1.0980,1.0981',
          '2024-02-02T17:29:00Z,2024-02-02T17:30:00Z,1.0992,1.0994',
        ].join('\n'),
        'utf8',
      );
      const anchorsPath = path.join(s18Dir, 'anchors.json');
      writeFileSync(
        anchorsPath,
        JSON.stringify([
          {
            releaseId: 'usd-nfp__2024-01',
            indicatorId: 'usd-nfp',
            anchorTimestampUtc: '2024-02-02T13:30:00Z',
            anchorSource: 'source_published',
          },
        ]),
        'utf8',
      );
      const fxOut = path.join(s18Dir, 'fx_eurusd.json');
      const fxRes = runCli(PARSE_FX, [
        '--input', fxCsv,
        '--source', 'dukascopy',
        '--pair', 'EURUSD',
        '--source-name', 'Synthetic FX',
        '--source-url', 'https://example.com/fx',
        '--anchors', anchorsPath,
        '--download-confirmed-utc', '2024-08-01T00:00:00Z',
        '--confirm-download-timestamp',
        '--evaluation-as-of', '2024-08-01T00:00:00Z',
        '--output', fxOut,
      ]);
      expect(fxRes.status, fxRes.stderr).toBe(0);

      const schedulesPath = path.join(s18Dir, 'schedules.json');
      writeFileSync(
        schedulesPath,
        JSON.stringify([
          {
            releaseId: 'usd-nfp__2024-01',
            revisionNumber: 0,
            scheduledReleaseLocalEt: '2024-02-02T08:30:00',
            verifiedSourcePublishedUtc: '2024-02-02T13:30:00Z',
            verificationSourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
          },
          {
            releaseId: 'usd-nfp__2024-01',
            revisionNumber: 1,
            scheduledReleaseLocalEt: '2024-03-08T08:30:00',
            verifiedSourcePublishedUtc: '2024-03-08T13:30:00Z',
            verificationSourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
          },
        ]),
        'utf8',
      );

      const bundleDir = path.join(s18Dir, 'bundle');
      const buildRes = runCli(BUILD_BUNDLE, [
        '--dataset-id', 's47318-e2e',
        '--releases', draftsOut,
        '--schedules', schedulesPath,
        '--fx', fxOut,
        '--evaluation-as-of', '2024-08-01T00:00:00Z',
        '--created-at', '2024-08-01T00:00:00Z',
        '--output-dir', bundleDir,
      ]);
      expect(buildRes.status, buildRes.stderr).toBe(0);

      for (const policy of ['initial_release_only', 'latest_revision']) {
        const repOut = path.join(s18Dir, `val_${policy}.json`);
        const valRes = runCli(VALIDATE_BUNDLE, [
          '--dataset-id', 's47318-e2e',
          '--json', path.join(bundleDir, 'dataset.json'),
          '--manifest', path.join(bundleDir, 'provenance_manifest.json'),
          '--evaluation-as-of', '2024-08-01T00:00:00Z',
          '--generated-at', '2024-08-01T00:00:00Z',
          '--engine-dry-run',
          '--engine-revision-policy', policy,
          '--output', repOut,
        ]);
        expect(valRes.status, valRes.stderr).toBe(0);
        const rep = JSON.parse(readFileSync(repOut, 'utf8'));
        expect(['PASS', 'PASS_WITH_WARNINGS']).toContain(rep.overallStatus);
        expect(rep.releaseProvenanceStatus).toBe('VERIFIED_FIRST_RELEASE');
        expect(rep.safeForFirstReleaseBacktest).toBe(true);
      }

      // L1 on-disk raw manifest hash verification: tampering raw manifest breaks parse AND build
      writeFileSync(rawManifestPath, `${rawManifestText}\n`, 'utf8');
      const parseTamperedRaw = runCli(PARSE_ALFRED, [
        '--input', payemsCsv,
        '--manifest', boundManifestPath,
        '--indicator-id', 'usd-nfp',
        '--source-name', 'ALFRED Synthetic PAYEMS',
        '--source-url', 'https://alfred.stlouisfed.org/series?id=PAYEMS',
        '--start-period', '2024-01',
        '--end-period', '2024-01',
        '--output', path.join(s18Dir, 'never_raw_tampered.json'),
      ]);
      expect(parseTamperedRaw.status).toBe(1);
      expect(parseTamperedRaw.stderr).toMatch(/sourceRetrievalManifest\.sha256.*does not match raw retrieval manifest file hash/i);

      const buildTamperedRaw = runCli(BUILD_BUNDLE, [
        '--dataset-id', 's47318-raw-tampered',
        '--releases', draftsOut,
        '--schedules', schedulesPath,
        '--fx', fxOut,
        '--evaluation-as-of', '2024-08-01T00:00:00Z',
        '--created-at', '2024-08-01T00:00:00Z',
        '--output-dir', path.join(s18Dir, 'never_raw_tampered_bundle'),
      ]);
      expect(buildTamperedRaw.status).toBe(1);
      expect(buildTamperedRaw.stderr).toMatch(/sourceRetrievalManifest\.sha256.*does not match raw retrieval manifest file hash/i);
    }, 30_000);
  });

  describe('Step 4.7.3.20 strict raw manifest provenance verification regressions', () => {
    it('fails closed on missing, deleted, missing-parent, dangling-symlink, tampered, wrong-basename, and post-parse-deleted raw manifests, and prevents diagnostic/hash-recompute bypasses across both engine policies', () => {
      const s20Dir = path.join(workDir, 's47320_strict_raw');
      mkdirSync(s20Dir, { recursive: true });
      const sha256Hex = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex');
      const makeRawManifest = (
        seriesId: string,
        fileName: string,
        csvText: string,
        rowCount: number,
        missingValueCount: number,
      ) => ({
        seriesId,
        status: 'COMPLETED_CLEAN',
        vintageSnapshotMode: 'interval_expanded_from_output_type_1',
        snapshotSemantics: 'interval_expanded_history',
        publicSeriesUrl: `https://alfred.stlouisfed.org/series?id=${seriesId}`,
        isIncompleteDataset: false,
        isEmptyDataset: false,
        allValuesMissing: false,
        hasUsableNumericObservation: true,
        allowRejectedObservationsUsed: false,
        safeForAutomaticFirstReleaseNormalization: true,
        firstReleaseDatingVerified: true,
        usableNumericObservationCount: rowCount - missingValueCount,
        rejectedObservations: [],
        warnings: [],
        outputCsv: {
          written: true,
          fileName,
          sha256: sha256Hex(csvText),
          rowCount,
          missingValueCount,
          rejectedObservationCount: 0,
        },
      });

      const payemsCsvText = [
        'observation_date,vintage_date,value',
        '2023-12-01,2024-02-02,157000',
        '2024-01-01,2024-02-02,157000',
        '2023-12-01,2024-03-08,157000',
        '2024-01-01,2024-03-08,157025',
        '',
      ].join('\n');
      const payemsCsv = path.join(s20Dir, 'PAYEMS_vintages.csv');
      writeFileSync(payemsCsv, payemsCsvText, 'utf8');

      const rawManifestPath = path.join(s20Dir, 'PAYEMS_raw_retrieval_manifest.json');
      const rawManifestText = JSON.stringify(
        makeRawManifest('PAYEMS', 'PAYEMS_vintages.csv', payemsCsvText, 4, 0),
        null,
        2,
      );
      writeFileSync(rawManifestPath, rawManifestText, 'utf8');
      const rawSha = sha256Hex(rawManifestText);

      // Prepare shared valid FX + schedules fixtures
      const fxCsv = path.join(s20Dir, 'eurusd.csv');
      writeFileSync(
        fxCsv,
        [
          'barStartRaw,barEndRaw,open,close',
          '2024-02-02T13:29:00Z,2024-02-02T13:30:00Z,1.0940,1.0942',
          '2024-02-02T13:30:00Z,2024-02-02T13:31:00Z,1.0943,1.0948',
          '2024-02-02T13:44:00Z,2024-02-02T13:45:00Z,1.0962,1.0965',
          '2024-02-02T13:59:00Z,2024-02-02T14:00:00Z,1.0968,1.0970',
          '2024-02-02T14:29:00Z,2024-02-02T14:30:00Z,1.0980,1.0981',
          '2024-02-02T17:29:00Z,2024-02-02T17:30:00Z,1.0992,1.0994',
        ].join('\n'),
        'utf8',
      );
      const anchorsPath = path.join(s20Dir, 'anchors.json');
      writeFileSync(
        anchorsPath,
        JSON.stringify([
          {
            releaseId: 'usd-nfp__2024-01',
            indicatorId: 'usd-nfp',
            anchorTimestampUtc: '2024-02-02T13:30:00Z',
            anchorSource: 'source_published',
          },
        ]),
        'utf8',
      );
      const fxOut = path.join(s20Dir, 'fx_eurusd.json');
      const fxRes = runCli(PARSE_FX, [
        '--input', fxCsv,
        '--source', 'dukascopy',
        '--pair', 'EURUSD',
        '--source-name', 'Synthetic FX',
        '--source-url', 'https://example.com/fx',
        '--anchors', anchorsPath,
        '--download-confirmed-utc', '2024-08-01T00:00:00Z',
        '--confirm-download-timestamp',
        '--evaluation-as-of', '2024-08-01T00:00:00Z',
        '--output', fxOut,
      ]);
      expect(fxRes.status, fxRes.stderr).toBe(0);

      const schedulesPath = path.join(s20Dir, 'schedules.json');
      writeFileSync(
        schedulesPath,
        JSON.stringify([
          {
            releaseId: 'usd-nfp__2024-01',
            revisionNumber: 0,
            scheduledReleaseLocalEt: '2024-02-02T08:30:00',
            verifiedSourcePublishedUtc: '2024-02-02T13:30:00Z',
            verificationSourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
          },
          {
            releaseId: 'usd-nfp__2024-01',
            revisionNumber: 1,
            scheduledReleaseLocalEt: '2024-03-08T08:30:00',
            verifiedSourcePublishedUtc: '2024-03-08T13:30:00Z',
            verificationSourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
          },
        ]),
        'utf8',
      );

      // 1. Valid existing raw manifest with matching SHA-256 and basename passes full E2E
      const boundManifestPath = path.join(s20Dir, 'PAYEMS_retrieval_manifest.json');
      const bindOk = runCli(BIND_ALFRED, [
        '--manifest', rawManifestPath,
        '--indicator-id', 'usd-nfp',
        '--series-id', 'PAYEMS',
        '--start-period', '2024-01',
        '--end-period', '2024-01',
        '--precision', 'none',
        '--source-name', 'ALFRED Synthetic PAYEMS',
        '--source-url', 'https://alfred.stlouisfed.org/series?id=PAYEMS',
        '--operator-confirmed',
        '--operator-id', 'auditor',
        '--bound-at', '2024-08-01T00:00:00Z',
        '--output', boundManifestPath,
      ]);
      expect(bindOk.status, bindOk.stderr).toBe(0);
      const boundDoc = JSON.parse(readFileSync(boundManifestPath, 'utf8'));

      const parseValidOut = path.join(s20Dir, 'drafts_valid.json');
      const parseValidRes = runCli(PARSE_ALFRED, [
        '--input', payemsCsv,
        '--manifest', boundManifestPath,
        '--indicator-id', 'usd-nfp',
        '--source-name', 'ALFRED Synthetic PAYEMS',
        '--source-url', 'https://alfred.stlouisfed.org/series?id=PAYEMS',
        '--start-period', '2024-01',
        '--end-period', '2024-01',
        '--output', parseValidOut,
      ]);
      expect(parseValidRes.status, parseValidRes.stderr).toBe(0);

      const validBundleDir = path.join(s20Dir, 'bundle_valid');
      const buildValidRes = runCli(BUILD_BUNDLE, [
        '--dataset-id', 's47320-valid',
        '--releases', parseValidOut,
        '--schedules', schedulesPath,
        '--fx', fxOut,
        '--evaluation-as-of', '2024-08-01T00:00:00Z',
        '--created-at', '2024-08-01T00:00:00Z',
        '--output-dir', validBundleDir,
      ]);
      expect(buildValidRes.status, buildValidRes.stderr).toBe(0);
      for (const policy of ['initial_release_only', 'latest_revision']) {
        const repOut = path.join(s20Dir, `val_valid_${policy}.json`);
        const valRes = runCli(VALIDATE_BUNDLE, [
          '--dataset-id', 's47320-valid',
          '--json', path.join(validBundleDir, 'dataset.json'),
          '--manifest', path.join(validBundleDir, 'provenance_manifest.json'),
          '--evaluation-as-of', '2024-08-01T00:00:00Z',
          '--generated-at', '2024-08-01T00:00:00Z',
          '--engine-dry-run',
          '--engine-revision-policy', policy,
          '--output', repOut,
        ]);
        expect(valRes.status, valRes.stderr).toBe(0);
        const rep = JSON.parse(readFileSync(repOut, 'utf8'));
        expect(rep.releaseProvenanceStatus).toBe('VERIFIED_FIRST_RELEASE');
        expect(rep.safeForFirstReleaseBacktest).toBe(true);
      }

      // Direct pure validator checks: omitting expected raw SHA-256 / resolved basename MUST fail closed
      const directNoRawHash = validateRetrievalManifestDocument(boundDoc, {
        expectedSeriesId: 'PAYEMS',
        sha256Hex,
        requirePublicSeriesUrl: true,
      });
      expect(
        directNoRawHash.integrityFailures.some((m: string) => /SHA-256 could not be verified on disk/i.test(m)),
      ).toBe(true);
      expect(
        directNoRawHash.integrityFailures.some((m: string) => /resolved physical filename is required/i.test(m)),
      ).toBe(true);

      const directWrongBase = validateRetrievalManifestDocument(boundDoc, {
        expectedSeriesId: 'PAYEMS',
        expectedRawManifestSha256: rawSha,
        expectedRawManifestFileName: 'OTHER_raw_retrieval_manifest.json',
        sha256Hex,
        requirePublicSeriesUrl: true,
      });
      expect(
        directWrongBase.integrityFailures.some((m: string) => /does not match resolved raw retrieval manifest basename/i.test(m)),
      ).toBe(true);

      // Helper to assert parser fails closed (even with --allow-unsafe-alfred-input)
      // AND builder rejects default + refuses VERIFIED_FIRST_RELEASE in diagnostic mode across both policies
      const assertManifestRejected = (
        label: string,
        manifestObj: Record<string, unknown>,
        errPattern: RegExp,
      ) => {
        const caseDir = path.join(s20Dir, label);
        mkdirSync(caseDir, { recursive: true });
        // Recompute normalizationConfigSha256 to prove recomputing the config hash cannot bypass
        const recomputedCfgSha = sha256Hex(
          serializeCanonicalNormalizationConfig(manifestObj.normalizationConfig),
        );
        const bindingObj = manifestObj.normalizationBinding as Record<string, unknown>;
        const patchedManifest = {
          ...manifestObj,
          normalizationConfigSha256: recomputedCfgSha,
          normalizationBinding: {
            ...bindingObj,
            normalizationConfigSha256: recomputedCfgSha,
          },
        };
        const mPath = path.join(caseDir, 'PAYEMS_retrieval_manifest.json');
        const mBytes = `${JSON.stringify(patchedManifest, null, 2)}\n`;
        writeFileSync(mPath, mBytes, 'utf8');

        for (const extra of [[], ['--allow-unsafe-alfred-input']]) {
          const pRes = runCli(PARSE_ALFRED, [
            '--input', payemsCsv,
            '--manifest', mPath,
            '--indicator-id', 'usd-nfp',
            '--source-name', 'ALFRED Synthetic PAYEMS',
            '--source-url', 'https://alfred.stlouisfed.org/series?id=PAYEMS',
            '--start-period', '2024-01',
            '--end-period', '2024-01',
            ...extra,
            '--output', path.join(caseDir, 'never_parsed.json'),
          ]);
          expect(pRes.status, `${label} parse ${extra.join(' ')}`).toBe(1);
          expect(pRes.stderr, `${label} parse stderr`).toMatch(errPattern);
        }

        // Also forge a drafts JSON pointing directly at mPath (simulating a pre-parsed draft)
        const baseDraft = JSON.parse(readFileSync(parseValidOut, 'utf8'));
        const forgedDraftPath = path.join(caseDir, 'forged_drafts.json');
        writeFileSync(
          forgedDraftPath,
          JSON.stringify({
            ...baseDraft,
            manifestVerification: {
              ...baseDraft.manifestVerification,
              manifestPath: path.relative(process.cwd(), mPath).replaceAll('\\', '/'),
              manifestSha256: sha256Hex(mBytes),
              normalizationConfigSha256: recomputedCfgSha,
            },
          }),
          'utf8',
        );

        const bDefault = runCli(BUILD_BUNDLE, [
          '--dataset-id', `s47320-${label}`,
          '--releases', forgedDraftPath,
          '--schedules', schedulesPath,
          '--fx', fxOut,
          '--evaluation-as-of', '2024-08-01T00:00:00Z',
          '--created-at', '2024-08-01T00:00:00Z',
          '--output-dir', path.join(caseDir, 'never_bundle'),
        ]);
        expect(bDefault.status, `${label} build default`).toBe(1);
        expect(bDefault.stderr, `${label} build stderr`).toMatch(errPattern);

        // 9 & 10: Diagnostic mode CANNOT yield VERIFIED_FIRST_RELEASE or safeForFirstReleaseBacktest: true,
        // and BOTH initial_release_only and latest_revision reject the diagnostic bundle.
        const diagDir = path.join(caseDir, 'diag_bundle');
        const bDiag = runCli(BUILD_BUNDLE, [
          '--dataset-id', `s47320-${label}-diag`,
          '--releases', forgedDraftPath,
          '--schedules', schedulesPath,
          '--fx', fxOut,
          '--evaluation-as-of', '2024-08-01T00:00:00Z',
          '--created-at', '2024-08-01T00:00:00Z',
          '--allow-unsafe-diagnostic-releases',
          '--output-dir', diagDir,
        ]);
        expect(bDiag.status, `${label} diag build`).toBe(0);
        const diagProv = JSON.parse(readFileSync(path.join(diagDir, 'provenance_manifest.json'), 'utf8'));
        expect(diagProv.releaseProvenanceStatus).toBe('UNSAFE_DIAGNOSTIC_ONLY');
        expect(diagProv.safeForFirstReleaseBacktest).toBe(false);

        for (const policy of ['initial_release_only', 'latest_revision']) {
          const repOut = path.join(caseDir, `diag_val_${policy}.json`);
          const vRes = runCli(VALIDATE_BUNDLE, [
            '--dataset-id', `s47320-${label}-diag`,
            '--json', path.join(diagDir, 'dataset.json'),
            '--manifest', path.join(diagDir, 'provenance_manifest.json'),
            '--evaluation-as-of', '2024-08-01T00:00:00Z',
            '--generated-at', '2024-08-01T00:00:00Z',
            '--engine-dry-run',
            '--engine-revision-policy', policy,
            '--output', repOut,
          ]);
          expect(vRes.status, `${label} validate ${policy}`).toBe(1);
          const rep = JSON.parse(readFileSync(repOut, 'utf8'));
          expect(rep.overallStatus).toBe('FAIL');
          expect(rep.releaseProvenanceStatus).toBe('UNSAFE_DIAGNOSTIC_ONLY');
          expect(rep.safeForFirstReleaseBacktest).toBe(false);
        }
      };

      // 2. Missing raw manifest (bogus path + bogus all-zero sha256)
      assertManifestRejected(
        'missing_raw',
        {
          ...boundDoc,
          normalizationBinding: {
            ...boundDoc.normalizationBinding,
            sourceRetrievalManifest: {
              fileName: 'PAYEMS_raw_retrieval_manifest.json',
              relativePath: path.relative(process.cwd(), path.join(s20Dir, 'does_not_exist_retrieval_manifest.json')).replaceAll('\\', '/'),
              sha256: '0'.repeat(64),
            },
          },
        },
        /PATH_NOT_FOUND/i,
      );

      // 4. Missing parent directory
      assertManifestRejected(
        'missing_parent',
        {
          ...boundDoc,
          normalizationBinding: {
            ...boundDoc.normalizationBinding,
            sourceRetrievalManifest: {
              fileName: 'PAYEMS_raw_retrieval_manifest.json',
              relativePath: path.relative(process.cwd(), path.join(s20Dir, 'no_such_parent', 'PAYEMS_raw_retrieval_manifest.json')).replaceAll('\\', '/'),
              sha256: rawSha,
            },
          },
        },
        /PATH_NOT_FOUND/i,
      );

      // 5. Dangling symlink raw manifest
      const danglingLink = path.join(s20Dir, 'dangling_PAYEMS_raw_retrieval_manifest.json');
      symlinkSync(path.join(s20Dir, 'vanished_retrieval_manifest.json'), danglingLink);
      assertManifestRejected(
        'dangling_symlink',
        {
          ...boundDoc,
          normalizationBinding: {
            ...boundDoc.normalizationBinding,
            sourceRetrievalManifest: {
              fileName: 'dangling_PAYEMS_raw_retrieval_manifest.json',
              relativePath: path.relative(process.cwd(), danglingLink).replaceAll('\\', '/'),
              sha256: rawSha,
            },
          },
        },
        /DANGLING_SYMLINK/i,
      );

      // 7a. Wrong resolved basename (direct path to OTHER_retrieval_manifest.json)
      const otherRaw = path.join(s20Dir, 'OTHER_retrieval_manifest.json');
      writeFileSync(otherRaw, rawManifestText, 'utf8');
      assertManifestRejected(
        'wrong_basename_direct',
        {
          ...boundDoc,
          normalizationBinding: {
            ...boundDoc.normalizationBinding,
            sourceRetrievalManifest: {
              fileName: 'PAYEMS_raw_retrieval_manifest.json',
              relativePath: path.relative(process.cwd(), otherRaw).replaceAll('\\', '/'),
              sha256: rawSha,
            },
          },
        },
        /resolved basename mismatch/i,
      );

      // 7b. Wrong resolved basename via symlink alias (lexical matches, physical target differs)
      const aliasSub = path.join(s20Dir, 'alias_dir');
      mkdirSync(aliasSub, { recursive: true });
      const aliasLink = path.join(aliasSub, 'PAYEMS_raw_retrieval_manifest.json');
      symlinkSync(otherRaw, aliasLink);
      assertManifestRejected(
        'wrong_basename_symlink',
        {
          ...boundDoc,
          normalizationBinding: {
            ...boundDoc.normalizationBinding,
            sourceRetrievalManifest: {
              fileName: 'PAYEMS_raw_retrieval_manifest.json',
              relativePath: path.relative(process.cwd(), aliasLink).replaceAll('\\', '/'),
              sha256: rawSha,
            },
          },
        },
        /resolved basename mismatch/i,
      );

      // 6. Tampered raw manifest on disk
      writeFileSync(rawManifestPath, `${rawManifestText}\n`, 'utf8');
      assertManifestRejected('tampered_raw', boundDoc, /does not match raw retrieval manifest file hash/i);

      // 3 & 8. Delete raw manifest AFTER parseValidOut was created -> both fresh parse AND build MUST fail
      unlinkSync(rawManifestPath);
      const parseDeleted = runCli(PARSE_ALFRED, [
        '--input', payemsCsv,
        '--manifest', boundManifestPath,
        '--indicator-id', 'usd-nfp',
        '--source-name', 'ALFRED Synthetic PAYEMS',
        '--source-url', 'https://alfred.stlouisfed.org/series?id=PAYEMS',
        '--start-period', '2024-01',
        '--end-period', '2024-01',
        '--output', path.join(s20Dir, 'never_deleted_parsed.json'),
      ]);
      expect(parseDeleted.status).toBe(1);
      expect(parseDeleted.stderr).toMatch(/PATH_NOT_FOUND/i);

      const buildDeletedBetween = runCli(BUILD_BUNDLE, [
        '--dataset-id', 's47320-deleted-between',
        '--releases', parseValidOut,
        '--schedules', schedulesPath,
        '--fx', fxOut,
        '--evaluation-as-of', '2024-08-01T00:00:00Z',
        '--created-at', '2024-08-01T00:00:00Z',
        '--output-dir', path.join(s20Dir, 'never_deleted_between_bundle'),
      ]);
      expect(buildDeletedBetween.status).toBe(1);
      expect(buildDeletedBetween.stderr).toMatch(/PATH_NOT_FOUND/i);

      // Confirm diagnostic bundle for post-parse deletion is rejected under both engine policies
      const delDiagDir = path.join(s20Dir, 'deleted_between_diag');
      const bDelDiag = runCli(BUILD_BUNDLE, [
        '--dataset-id', 's47320-deleted-between-diag',
        '--releases', parseValidOut,
        '--schedules', schedulesPath,
        '--fx', fxOut,
        '--evaluation-as-of', '2024-08-01T00:00:00Z',
        '--created-at', '2024-08-01T00:00:00Z',
        '--allow-unsafe-diagnostic-releases',
        '--output-dir', delDiagDir,
      ]);
      expect(bDelDiag.status).toBe(0);
      for (const policy of ['initial_release_only', 'latest_revision']) {
        const repOut = path.join(s20Dir, `deleted_diag_val_${policy}.json`);
        const vRes = runCli(VALIDATE_BUNDLE, [
          '--dataset-id', 's47320-deleted-between-diag',
          '--json', path.join(delDiagDir, 'dataset.json'),
          '--manifest', path.join(delDiagDir, 'provenance_manifest.json'),
          '--evaluation-as-of', '2024-08-01T00:00:00Z',
          '--generated-at', '2024-08-01T00:00:00Z',
          '--engine-dry-run',
          '--engine-revision-policy', policy,
          '--output', repOut,
        ]);
        expect(vRes.status).toBe(1);
        const rep = JSON.parse(readFileSync(repOut, 'utf8'));
        expect(rep.overallStatus).toBe('FAIL');
        expect(rep.releaseProvenanceStatus).toBe('UNSAFE_DIAGNOSTIC_ONLY');
        expect(rep.safeForFirstReleaseBacktest).toBe(false);
      }
    }, 60_000);
  });

  describe('Step 4.7.3.22 raw retrieval manifest content verification regressions', () => {
    it('parses, validates, and cross-checks raw retrieval manifest contents in both parse-alfred-local.mjs and build-dataset-bundle.mjs across both engine policies', () => {
      const s22Dir = path.join(workDir, 's47322_raw_content');
      mkdirSync(s22Dir, { recursive: true });
      const sha256Hex = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex');

      const payemsCsvText = [
        'observation_date,vintage_date,value',
        '2023-12-01,2024-02-02,157000',
        '2024-01-01,2024-02-02,157000',
        '2023-12-01,2024-03-08,157000',
        '2024-01-01,2024-03-08,157025',
        '',
      ].join('\n');
      const payemsCsv = path.join(s22Dir, 'PAYEMS_vintages.csv');
      writeFileSync(payemsCsv, payemsCsvText, 'utf8');

      const baseRawDoc = {
        seriesId: 'PAYEMS',
        status: 'COMPLETED_CLEAN',
        vintageSnapshotMode: 'interval_expanded_from_output_type_1',
        snapshotSemantics: 'interval_expanded_history',
        publicSeriesUrl: 'https://alfred.stlouisfed.org/series?id=PAYEMS',
        isIncompleteDataset: false,
        isEmptyDataset: false,
        allValuesMissing: false,
        hasUsableNumericObservation: true,
        allowRejectedObservationsUsed: false,
        safeForAutomaticFirstReleaseNormalization: true,
        firstReleaseDatingVerified: true,
        usableNumericObservationCount: 4,
        rejectedObservations: [],
        warnings: [],
        outputCsv: {
          written: true,
          fileName: 'PAYEMS_vintages.csv',
          sha256: sha256Hex(payemsCsvText),
          rowCount: 4,
          missingValueCount: 0,
          rejectedObservationCount: 0,
        },
      };

      const rawManifestPath = path.join(s22Dir, 'PAYEMS_raw_retrieval_manifest.json');
      const rawText = JSON.stringify(baseRawDoc, null, 2);
      writeFileSync(rawManifestPath, rawText, 'utf8');

      // Shared valid FX & schedules fixtures
      const fxCsv = path.join(s22Dir, 'eurusd.csv');
      writeFileSync(
        fxCsv,
        [
          'barStartRaw,barEndRaw,open,close',
          '2024-02-02T13:29:00Z,2024-02-02T13:30:00Z,1.0940,1.0942',
          '2024-02-02T13:30:00Z,2024-02-02T13:31:00Z,1.0943,1.0948',
          '2024-02-02T13:44:00Z,2024-02-02T13:45:00Z,1.0962,1.0965',
          '2024-02-02T13:59:00Z,2024-02-02T14:00:00Z,1.0968,1.0970',
          '2024-02-02T14:29:00Z,2024-02-02T14:30:00Z,1.0980,1.0981',
          '2024-02-02T17:29:00Z,2024-02-02T17:30:00Z,1.0992,1.0994',
        ].join('\n'),
        'utf8',
      );
      const anchorsPath = path.join(s22Dir, 'anchors.json');
      writeFileSync(
        anchorsPath,
        JSON.stringify([
          {
            releaseId: 'usd-nfp__2024-01',
            indicatorId: 'usd-nfp',
            anchorTimestampUtc: '2024-02-02T13:30:00Z',
            anchorSource: 'source_published',
          },
        ]),
        'utf8',
      );
      const fxOut = path.join(s22Dir, 'fx_eurusd.json');
      const fxRes = runCli(PARSE_FX, [
        '--input', fxCsv,
        '--source', 'dukascopy',
        '--pair', 'EURUSD',
        '--source-name', 'Synthetic FX',
        '--source-url', 'https://example.com/fx',
        '--anchors', anchorsPath,
        '--download-confirmed-utc', '2024-08-01T00:00:00Z',
        '--confirm-download-timestamp',
        '--evaluation-as-of', '2024-08-01T00:00:00Z',
        '--output', fxOut,
      ]);
      expect(fxRes.status, fxRes.stderr).toBe(0);

      const schedulesPath = path.join(s22Dir, 'schedules.json');
      writeFileSync(
        schedulesPath,
        JSON.stringify([
          {
            releaseId: 'usd-nfp__2024-01',
            revisionNumber: 0,
            scheduledReleaseLocalEt: '2024-02-02T08:30:00',
            verifiedSourcePublishedUtc: '2024-02-02T13:30:00Z',
            verificationSourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
          },
          {
            releaseId: 'usd-nfp__2024-01',
            revisionNumber: 1,
            scheduledReleaseLocalEt: '2024-03-08T08:30:00',
            verifiedSourcePublishedUtc: '2024-03-08T13:30:00Z',
            verificationSourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
          },
        ]),
        'utf8',
      );

      // 1. Valid Mode A raw manifest passes full bind -> parse -> fx -> build -> validate
      const boundManifestPath = path.join(s22Dir, 'PAYEMS_retrieval_manifest.json');
      const bindOk = runCli(BIND_ALFRED, [
        '--manifest', rawManifestPath,
        '--indicator-id', 'usd-nfp',
        '--series-id', 'PAYEMS',
        '--start-period', '2024-01',
        '--end-period', '2024-01',
        '--precision', 'none',
        '--source-name', 'ALFRED Synthetic PAYEMS',
        '--source-url', 'https://alfred.stlouisfed.org/series?id=PAYEMS',
        '--operator-confirmed',
        '--operator-id', 'auditor',
        '--bound-at', '2024-08-01T00:00:00Z',
        '--output', boundManifestPath,
      ]);
      expect(bindOk.status, bindOk.stderr).toBe(0);
      const boundDoc = JSON.parse(readFileSync(boundManifestPath, 'utf8'));

      const validDrafts = path.join(s22Dir, 'drafts_valid.json');
      const parseOk = runCli(PARSE_ALFRED, [
        '--input', payemsCsv,
        '--manifest', boundManifestPath,
        '--indicator-id', 'usd-nfp',
        '--source-name', 'ALFRED Synthetic PAYEMS',
        '--source-url', 'https://alfred.stlouisfed.org/series?id=PAYEMS',
        '--start-period', '2024-01',
        '--end-period', '2024-01',
        '--output', validDrafts,
      ]);
      expect(parseOk.status, parseOk.stderr).toBe(0);
      const baseDraft = JSON.parse(readFileSync(validDrafts, 'utf8'));

      const validBundleDir = path.join(s22Dir, 'bundle_valid');
      const buildOk = runCli(BUILD_BUNDLE, [
        '--dataset-id', 's47322-valid',
        '--releases', validDrafts,
        '--schedules', schedulesPath,
        '--fx', fxOut,
        '--evaluation-as-of', '2024-08-01T00:00:00Z',
        '--created-at', '2024-08-01T00:00:00Z',
        '--output-dir', validBundleDir,
      ]);
      expect(buildOk.status, buildOk.stderr).toBe(0);
      for (const policy of ['initial_release_only', 'latest_revision']) {
        const repOut = path.join(s22Dir, `val_valid_${policy}.json`);
        const vRes = runCli(VALIDATE_BUNDLE, [
          '--dataset-id', 's47322-valid',
          '--json', path.join(validBundleDir, 'dataset.json'),
          '--manifest', path.join(validBundleDir, 'provenance_manifest.json'),
          '--evaluation-as-of', '2024-08-01T00:00:00Z',
          '--generated-at', '2024-08-01T00:00:00Z',
          '--engine-dry-run',
          '--engine-revision-policy', policy,
          '--output', repOut,
        ]);
        expect(vRes.status, vRes.stderr).toBe(0);
        const rep = JSON.parse(readFileSync(repOut, 'utf8'));
        expect(rep.releaseProvenanceStatus).toBe('VERIFIED_FIRST_RELEASE');
        expect(rep.safeForFirstReleaseBacktest).toBe(true);
      }

      // Direct pure validator check passes for valid Mode A raw manifest
      expect(
        validateRawRetrievalManifestAgainstBound(baseRawDoc, boundDoc, {
          expectedSeriesId: 'PAYEMS',
          expectedCsvSha256: sha256Hex(payemsCsvText),
          sha256Hex,
        }).valid,
      ).toBe(true);

      // Helper: write a bad raw manifest with MATCHING filename and RECOMPUTED binding SHA-256
      // and confirm parser (default & --allow-unsafe-alfred-input), builder (default & diagnostic),
      // and validate-bundle (both initial_release_only & latest_revision) ALL reject it.
      const assertBadRawRejected = (label: string, rawContent: string, errPattern: RegExp) => {
        const caseDir = path.join(s22Dir, label);
        mkdirSync(caseDir, { recursive: true });
        const caseRawPath = path.join(caseDir, 'PAYEMS_raw_retrieval_manifest.json');
        writeFileSync(caseRawPath, rawContent, 'utf8');
        const caseRawSha = sha256Hex(rawContent);

        const caseBound = {
          ...boundDoc,
          normalizationBinding: {
            ...boundDoc.normalizationBinding,
            sourceRetrievalManifest: {
              fileName: 'PAYEMS_raw_retrieval_manifest.json',
              relativePath: path.relative(process.cwd(), caseRawPath).replaceAll('\\', '/'),
              sha256: caseRawSha,
            },
          },
        };
        const caseBoundPath = path.join(caseDir, 'PAYEMS_retrieval_manifest.json');
        const caseBoundText = `${JSON.stringify(caseBound, null, 2)}\n`;
        writeFileSync(caseBoundPath, caseBoundText, 'utf8');

        for (const extra of [[], ['--allow-unsafe-alfred-input']]) {
          const pRes = runCli(PARSE_ALFRED, [
            '--input', payemsCsv,
            '--manifest', caseBoundPath,
            '--indicator-id', 'usd-nfp',
            '--source-name', 'ALFRED Synthetic PAYEMS',
            '--source-url', 'https://alfred.stlouisfed.org/series?id=PAYEMS',
            '--start-period', '2024-01',
            '--end-period', '2024-01',
            ...extra,
            '--output', path.join(caseDir, 'never_parsed.json'),
          ]);
          expect(pRes.status, `${label} parse ${extra.join(' ')}`).toBe(1);
          expect(pRes.stderr, `${label} parse stderr`).toMatch(errPattern);
        }

        const forgedDraftPath = path.join(caseDir, 'forged_drafts.json');
        writeFileSync(
          forgedDraftPath,
          JSON.stringify({
            ...baseDraft,
            manifestVerification: {
              ...baseDraft.manifestVerification,
              manifestPath: path.relative(process.cwd(), caseBoundPath).replaceAll('\\', '/'),
              manifestSha256: sha256Hex(caseBoundText),
            },
          }),
          'utf8',
        );

        const bDefault = runCli(BUILD_BUNDLE, [
          '--dataset-id', `s47322-${label}`,
          '--releases', forgedDraftPath,
          '--schedules', schedulesPath,
          '--fx', fxOut,
          '--evaluation-as-of', '2024-08-01T00:00:00Z',
          '--created-at', '2024-08-01T00:00:00Z',
          '--output-dir', path.join(caseDir, 'never_bundle'),
        ]);
        expect(bDefault.status, `${label} build default`).toBe(1);
        expect(bDefault.stderr, `${label} build stderr`).toMatch(errPattern);

        const diagDir = path.join(caseDir, 'diag_bundle');
        const bDiag = runCli(BUILD_BUNDLE, [
          '--dataset-id', `s47322-${label}-diag`,
          '--releases', forgedDraftPath,
          '--schedules', schedulesPath,
          '--fx', fxOut,
          '--evaluation-as-of', '2024-08-01T00:00:00Z',
          '--created-at', '2024-08-01T00:00:00Z',
          '--allow-unsafe-diagnostic-releases',
          '--output-dir', diagDir,
        ]);
        expect(bDiag.status, `${label} diag build`).toBe(0);
        const diagProv = JSON.parse(readFileSync(path.join(diagDir, 'provenance_manifest.json'), 'utf8'));
        expect(diagProv.releaseProvenanceStatus).toBe('UNSAFE_DIAGNOSTIC_ONLY');
        expect(diagProv.safeForFirstReleaseBacktest).toBe(false);

        for (const policy of ['initial_release_only', 'latest_revision']) {
          const repOut = path.join(caseDir, `diag_val_${policy}.json`);
          const vRes = runCli(VALIDATE_BUNDLE, [
            '--dataset-id', `s47322-${label}-diag`,
            '--json', path.join(diagDir, 'dataset.json'),
            '--manifest', path.join(diagDir, 'provenance_manifest.json'),
            '--evaluation-as-of', '2024-08-01T00:00:00Z',
            '--generated-at', '2024-08-01T00:00:00Z',
            '--engine-dry-run',
            '--engine-revision-policy', policy,
            '--output', repOut,
          ]);
          expect(vRes.status, `${label} validate ${policy}`).toBe(1);
          const rep = JSON.parse(readFileSync(repOut, 'utf8'));
          expect(rep.overallStatus).toBe('FAIL');
          expect(rep.releaseProvenanceStatus).toBe('UNSAFE_DIAGNOSTIC_ONLY');
          expect(rep.safeForFirstReleaseBacktest).toBe(false);
        }
      };

      // 2. Malformed JSON
      assertBadRawRejected('malformed_json', '{NOT VALID JSON!!!', /invalid JSON/i);

      // 3. Empty raw manifest
      assertBadRawRejected('empty_raw', '   \n', /is empty/i);

      // 4. Non-object JSON
      assertBadRawRejected('non_object_array', '[]', /plain JSON object/i);
      assertBadRawRejected('non_object_null', 'null', /plain JSON object/i);

      // 5 & 14. Genuine Mode B raw manifest (matching filename AND recomputed SHA-256)
      assertBadRawRejected(
        'mode_b_raw',
        JSON.stringify({
          ...baseRawDoc,
          vintageSnapshotMode: 'point_in_time_snapshot_from_vintage_dates',
          snapshotSemantics: 'point_in_time_snapshots',
          safeForAutomaticFirstReleaseNormalization: false,
          firstReleaseDatingVerified: false,
          outputCsv: { ...baseRawDoc.outputCsv, fileName: 'PAYEMS_point_in_time_snapshots.csv' },
        }),
        /point_in_time|vintageSnapshotMode|Mode B/i,
      );

      // 6. Embedded normalizationConfig / normalizationConfigSha256 / normalizationBinding
      for (const embeddedKey of ['normalizationConfig', 'normalizationConfigSha256', 'normalizationBinding']) {
        assertBadRawRejected(
          `embedded_${embeddedKey}`,
          JSON.stringify({ ...baseRawDoc, [embeddedKey]: {} }),
          new RegExp(`embedded binding key "${embeddedKey}"`, 'i'),
        );
      }

      // 7. Wrong seriesId
      assertBadRawRejected(
        'wrong_series_id',
        JSON.stringify({ ...baseRawDoc, seriesId: 'CPIAUCSL' }),
        /seriesId mismatch/i,
      );

      // 8. Wrong publicSeriesUrl
      assertBadRawRejected(
        'wrong_public_url',
        JSON.stringify({ ...baseRawDoc, publicSeriesUrl: 'https://example.invalid/series?id=PAYEMS' }),
        /publicSeriesUrl mismatch/i,
      );

      // 9. Wrong CSV filename
      assertBadRawRejected(
        'wrong_csv_filename',
        JSON.stringify({
          ...baseRawDoc,
          outputCsv: { ...baseRawDoc.outputCsv, fileName: 'OTHER_vintages.csv' },
        }),
        /outputCsv\.fileName.*does not match/i,
      );

      // 10. Wrong CSV SHA-256
      assertBadRawRejected(
        'wrong_csv_sha256',
        JSON.stringify({
          ...baseRawDoc,
          outputCsv: { ...baseRawDoc.outputCsv, sha256: 'f'.repeat(64) },
        }),
        /CSV SHA-256 mismatch|outputCsv\.sha256.*does not match/i,
      );

      // 11. Inconsistent retrieval counts
      assertBadRawRejected(
        'inconsistent_counts',
        JSON.stringify({ ...baseRawDoc, usableNumericObservationCount: 3 }),
        /count inconsistency|usableNumericObservationCount/i,
      );

      // 12. Missing required metadata (no status / no outputCsv)
      assertBadRawRejected(
        'missing_status',
        JSON.stringify({ ...baseRawDoc, status: undefined }),
        /status=undefined/i,
      );

      // 13. Unsafe first-release flags
      assertBadRawRejected(
        'unsafe_flags',
        JSON.stringify({
          ...baseRawDoc,
          safeForAutomaticFirstReleaseNormalization: false,
          firstReleaseDatingVerified: false,
        }),
        /safeForAutomaticFirstReleaseNormalization=false/i,
      );

      // 15. Replacing raw manifest between parse and build with Mode B content fails build
      writeFileSync(
        rawManifestPath,
        JSON.stringify({
          ...baseRawDoc,
          vintageSnapshotMode: 'point_in_time_snapshot_from_vintage_dates',
          snapshotSemantics: 'point_in_time_snapshots',
          safeForAutomaticFirstReleaseNormalization: false,
          firstReleaseDatingVerified: false,
          outputCsv: { ...baseRawDoc.outputCsv, fileName: 'PAYEMS_point_in_time_snapshots.csv' },
        }),
        'utf8',
      );
      const buildReplacedBetween = runCli(BUILD_BUNDLE, [
        '--dataset-id', 's47322-replaced-between',
        '--releases', validDrafts,
        '--schedules', schedulesPath,
        '--fx', fxOut,
        '--evaluation-as-of', '2024-08-01T00:00:00Z',
        '--created-at', '2024-08-01T00:00:00Z',
        '--output-dir', path.join(s22Dir, 'never_replaced_between'),
      ]);
      expect(buildReplacedBetween.status).toBe(1);
      expect(buildReplacedBetween.stderr).toMatch(/vintageSnapshotMode|point_in_time|does not match/i);

      // Restore valid text check (confirm unused warning clean)
      expect(rawText.length).toBeGreaterThan(0);
    }, 90_000);
  });
});
