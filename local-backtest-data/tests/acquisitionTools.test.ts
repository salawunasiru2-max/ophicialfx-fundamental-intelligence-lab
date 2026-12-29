import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { deflateRawSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const ROOT = process.cwd();
const LOCAL_ROOT = path.join(ROOT, 'local-backtest-data');
const FETCH_SCRIPT = path.join(LOCAL_ROOT, 'scripts', 'fetch-alfred-local.mjs');
const CONVERT_SCRIPT = path.join(LOCAL_ROOT, 'scripts', 'convert-histdata-local.mjs');
const PARSE_ALFRED_SCRIPT = path.join(LOCAL_ROOT, 'scripts', 'parse-alfred-local.mjs');
const PARSE_FX_SCRIPT = path.join(LOCAL_ROOT, 'scripts', 'parse-fx-local.mjs');

const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i += 1) {
  let c = i;
  for (let k = 0; k < 8; k += 1) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC32_TABLE[i] = c >>> 0;
}

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function sha256(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

function buildZip(entries: Array<{ name: string; content: string; deflate?: boolean }>): Buffer {
  const localParts: Buffer[] = [];
  const cdParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const rawBuf = Buffer.from(entry.content, 'utf8');
    const useDeflate = entry.deflate ?? true;
    const compBuf = useDeflate ? deflateRawSync(rawBuf) : rawBuf;
    const method = useDeflate ? 8 : 0;
    const checksum = crc32(rawBuf);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(compBuf.length, 18);
    localHeader.writeUInt32LE(rawBuf.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, compBuf);

    const cdHeader = Buffer.alloc(46);
    cdHeader.writeUInt32LE(0x02014b50, 0);
    cdHeader.writeUInt16LE(20, 4);
    cdHeader.writeUInt16LE(20, 6);
    cdHeader.writeUInt16LE(0, 8);
    cdHeader.writeUInt16LE(method, 10);
    cdHeader.writeUInt16LE(0, 12);
    cdHeader.writeUInt16LE(0, 14);
    cdHeader.writeUInt32LE(checksum, 16);
    cdHeader.writeUInt32LE(compBuf.length, 20);
    cdHeader.writeUInt32LE(rawBuf.length, 24);
    cdHeader.writeUInt16LE(nameBuf.length, 28);
    cdHeader.writeUInt16LE(0, 30);
    cdHeader.writeUInt16LE(0, 32);
    cdHeader.writeUInt16LE(0, 34);
    cdHeader.writeUInt16LE(0, 36);
    cdHeader.writeUInt32LE(0, 38);
    cdHeader.writeUInt32LE(offset, 42);

    cdParts.push(cdHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compBuf.length;
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

function runNode(script: string, args: string[], envOverrides: Record<string, string | undefined> = {}) {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.FRED_API_KEY;
  delete env.VITE_FRED_API_KEY;
  for (const [k, v] of Object.entries(envOverrides)) {
    if (v === undefined) delete env[k];
    else env[k] = v;
  }
  return spawnSync(process.execPath, [script, ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    env,
  });
}

function runNodeAsync(
  script: string,
  args: string[],
  envOverrides: Record<string, string | undefined> = {},
  nodeArgs: string[] = [],
): Promise<{ status: number | null; stdout: string; stderr: string }> {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.FRED_API_KEY;
  delete env.VITE_FRED_API_KEY;
  for (const [k, v] of Object.entries(envOverrides)) {
    if (v === undefined) delete env[k];
    else env[k] = v;
  }
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [...nodeArgs, script, ...args], { cwd: ROOT, env });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += String(chunk); });
    child.stderr.on('data', (chunk) => { stderr += String(chunk); });
    child.on('error', reject);
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}

describe('Step 4.7.3 Local Acquisition Tools (Synthetic Only)', () => {
  let tmpRoot = '';
  let tmpExternal = '';
  let tmpGit = '';
  let mockServer: http.Server;
  let mockOrigin = '';
  let mockHandler: (req: http.IncomingMessage, res: http.ServerResponse, url: URL) => void = (_, res) => {
    res.writeHead(404);
    res.end('not configured');
  };

  beforeAll(async () => {
    const tmpBase = path.join(LOCAL_ROOT, 'tmp');
    mkdirSync(tmpBase, { recursive: true });
    tmpRoot = mkdtempSync(path.join(tmpBase, 'acq-suite-'));
    tmpExternal = mkdtempSync(path.join(os.tmpdir(), 'acq-ext-'));

    mockServer = http.createServer((req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      mockHandler(req, res, url);
    });
    await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', () => resolve()));
    const addr = mockServer.address() as { port: number };
    mockOrigin = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    if (mockServer) {
      mockServer.closeAllConnections?.();
      await new Promise<void>((resolve) => mockServer.close(() => resolve()));
    }
    if (tmpRoot && existsSync(tmpRoot)) {
      rmSync(tmpRoot, { recursive: true, force: true });
      const tmpParent = path.join(LOCAL_ROOT, 'tmp');
      try {
        rmSync(tmpParent, { recursive: false });
      } catch {
        // Keep if non-empty.
      }
    }
    if (tmpExternal && existsSync(tmpExternal)) {
      rmSync(tmpExternal, { recursive: true, force: true });
    }
    if (tmpGit && existsSync(tmpGit)) {
      rmSync(tmpGit, { recursive: true, force: true });
    }
  });

  it('expands sparse paginated output_type=1 ALFRED intervals into complete vintage snapshots, preserves missing ".", redacts key, and feeds parse-alfred-local.mjs', async () => {
    const secretKey = 'SYNTHETIC_SECRET_KEY_ABC123456789';
    const envFile = path.join(tmpRoot, 'fred-valid.env');
    writeFileSync(envFile, `FRED_API_KEY=${secretKey}\nVITE_FRED_API_KEY=SHOULD_BE_IGNORED\n`, 'utf8');

    // True sparse FRED output_type=1 payload: unchanged rows are NOT repeated on later vintages.
    const allObs = [
      { realtime_start: '2025-02-07', realtime_end: '9999-12-31', date: '2024-12-01', value: '1000.0' },
      { realtime_start: '2025-02-07', realtime_end: '2025-03-06', date: '2025-01-01', value: '1100.0' },
      { realtime_start: '2025-03-07', realtime_end: '9999-12-31', date: '2025-01-01', value: '1120.0' },
      { realtime_start: '2025-03-07', realtime_end: '9999-12-31', date: '2025-02-01', value: '1270.0' },
      { realtime_start: '2025-04-04', realtime_end: '9999-12-31', date: '2025-03-01', value: '1495.0' },
      { realtime_start: '2025-04-04', realtime_end: '9999-12-31', date: '2025-04-01', value: '.' },
    ];

    const seenOffsets: number[] = [];
    mockHandler = (_, res, url) => {
      expect(url.searchParams.get('api_key')).toBe(secretKey);
      expect(url.searchParams.get('output_type')).toBe('1');
      expect(url.searchParams.has('vintage_dates')).toBe(false);
      const limit = Number(url.searchParams.get('limit'));
      const offset = Number(url.searchParams.get('offset'));
      seenOffsets.push(offset);
      const slice = allObs.slice(offset, offset + limit);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          count: allObs.length,
          offset,
          limit,
          observations: slice,
        }),
      );
    };

    const outDir = path.join(tmpRoot, 'alfred_valid');
    const res = await runNodeAsync(FETCH_SCRIPT, [
      '--series', 'PAYEMS',
      '--observation-start', '2024-12-01',
      '--observation-end', '2025-04-01',
      '--realtime-start', '2025-02-07',
      '--realtime-end', '2025-04-04',
      '--limit', '2',
      '--page-delay-ms', '0',
      '--env-file', envFile,
      '--output-dir', outDir,
      '--api-base-url', mockOrigin,
      '--allow-loopback-test-url',
    ]);

    expect(res.status, res.stderr).toBe(0);
    expect(seenOffsets).toEqual([0, 2, 4]);
    expect(res.stdout).not.toContain(secretKey);
    expect(res.stderr).not.toContain(secretKey);

    const manifestText = readFileSync(path.join(outDir, 'PAYEMS_retrieval_manifest.json'), 'utf8');
    expect(manifestText).not.toContain(secretKey);
    expect(manifestText).not.toContain('api_key=');

    const manifest = JSON.parse(manifestText);
    expect(manifest.schemaVersion).toBe('1.1');
    expect(manifest.status).toBe('COMPLETED_WITH_WARNINGS');
    expect(manifest.vintageSnapshotMode).toBe('interval_expanded_from_output_type_1');
    expect(manifest.snapshotSemantics).toBe('interval_expanded_history');
    expect(manifest.isIncompleteDataset).toBe(false);
    expect(manifest.firstReleaseDatingVerified).toBe(false);
    expect(manifest.safeForAutomaticFirstReleaseNormalization).toBe(false);
    expect(manifest.intradayPublicationTimingVerified).toBe(false);
    expect(manifest.pagination.pageCount).toBe(3);
    expect(manifest.pagination.reportedTotalCount).toBe(6);
    expect(manifest.snapshotDiagnostics.rawAcceptedIntervalCount).toBe(6);
    expect(manifest.snapshotDiagnostics.duplicateRawIntervalCount).toBe(0);
    expect(manifest.snapshotDiagnostics.rawIntervalCount).toBe(6);
    expect(manifest.snapshotDiagnostics.deduplicatedIntervalCount).toBe(6);
    expect(manifest.snapshotDiagnostics.deduplicatedMissingIntervalCount).toBe(1);
    expect(manifest.snapshotDiagnostics.expandedRowCount).toBe(10);
    expect(manifest.snapshotDiagnostics.expandedRowCount).toBeGreaterThan(
      manifest.snapshotDiagnostics.rawIntervalCount,
    );
    expect(manifest.snapshotDiagnostics.rawMissingValueCount).toBe(1);
    expect(manifest.snapshotDiagnostics.missingValueCount).toBe(1);
    expect(manifest.snapshotDiagnostics.clampedStartBoundaryRowCount).toBe(2);
    expect(manifest.snapshotDiagnostics.preWindowStartClampedCount).toBe(0);
    expect(manifest.snapshotDiagnostics.firstReleaseDatingVerified).toBe(false);
    expect(manifest.snapshotDiagnostics.safeForAutomaticFirstReleaseNormalization).toBe(false);
    expect(manifest.snapshotDiagnostics.intradayPublicationTimingVerified).toBe(false);
    expect(manifest.snapshotDiagnostics.note).toMatch(/clamped/i);
    expect(manifest.warnings).toHaveLength(1);
    expect(manifest.warnings[0]).toMatchObject({
      code: 'CLAMPED_START_BOUNDARY',
      severity: 'warning',
      count: 2,
    });
    expect(res.stdout).toContain('OK_WITH_WARNINGS');
    expect(res.stderr).toContain('WARNING: CLAMPED_START_BOUNDARY (2)');
    expect(manifest.outputCsv.written).toBe(true);
    expect(manifest.outputCsv.rowCount).toBe(10);
    expect(manifest.outputCsv.missingValueCount).toBe(1);
    expect(manifest.outputCsv.uniqueVintageCount).toBe(3);
    expect(manifest.securityAndIntegrity.containsCredentials).toBe(false);
    expect(manifest.securityAndIntegrity.apiKeyLoggedOrStored).toBe(false);
    expect(manifest.securityAndIntegrity.viteVariablesUsed).toBe(false);
    expect(manifest.securityAndIntegrity.intradayPublicationTimingVerified).toBe(false);
    expect(manifest.securityAndIntegrity.firstReleaseDatingVerified).toBe(false);
    expect(manifest.securityAndIntegrity.safeForAutomaticFirstReleaseNormalization).toBe(false);

    // Independently verify SHA-256 of raw pages and output CSV
    for (const page of manifest.rawPages) {
      const buf = readFileSync(path.join(outDir, page.fileName));
      expect(sha256(buf)).toBe(page.sha256);
    }
    const csvPath = path.join(outDir, 'PAYEMS_vintages.csv');
    const csvBuf = readFileSync(csvPath);
    expect(sha256(csvBuf)).toBe(manifest.outputCsv.sha256);
    expect(csvBuf.toString('utf8')).toContain('2025-04-01,2025-04-04,');

    // Feed directly into parse-alfred-local.mjs: must fail closed by default (H1) on clamped Mode A manifest
    const draftsOut = path.join(tmpRoot, 'payems_drafts.json');
    const parseBlocked = runNode(PARSE_ALFRED_SCRIPT, [
      '--input', csvPath,
      '--indicator-id', 'usd-nfp',
      '--source-name', 'ALFRED Synthetic Mock',
      '--source-url', 'https://alfred.stlouisfed.org/series?id=PAYEMS',
      '--start-period', '2025-02',
      '--end-period', '2025-03',
      '--output', draftsOut,
    ]);
    expect(parseBlocked.status).toBe(1);
    expect(parseBlocked.stderr).toMatch(/safeForAutomaticFirstReleaseNormalization=false/i);

    // Explicit diagnostic opt-in allows verifying downstream parser compatibility
    const parseRes = runNode(PARSE_ALFRED_SCRIPT, [
      '--input', csvPath,
      '--indicator-id', 'usd-nfp',
      '--source-name', 'ALFRED Synthetic Mock',
      '--source-url', 'https://alfred.stlouisfed.org/series?id=PAYEMS',
      '--start-period', '2025-02',
      '--end-period', '2025-03',
      '--allow-unsafe-alfred-input',
      '--output', draftsOut,
    ]);
    expect(parseRes.status, parseRes.stderr).toBe(0);
    expect(parseRes.stderr).toContain('--allow-unsafe-alfred-input enabled');
    const drafts = JSON.parse(readFileSync(draftsOut, 'utf8'));
    expect(drafts.manifestVerification.verified).toBe(true);
    expect(drafts.manifestVerification.allowUnsafeAlfredInputUsed).toBe(true);
    const feb0 = drafts.releases.find((r: { referencePeriod: string; revisionNumber: number }) => r.referencePeriod === '2025-02' && r.revisionNumber === 0);
    const mar0 = drafts.releases.find((r: { referencePeriod: string; revisionNumber: number }) => r.referencePeriod === '2025-03' && r.revisionNumber === 0);
    expect(feb0).toBeDefined();
    expect(feb0.actualValue).toBe(150);
    expect(feb0.previousPeriodValue).toBe(120);
    expect(feb0.consensusValue).toBeNull();
    // Crucial regression proof: 2025-03 is NOT dropped despite sparse output_type=1 payload
    expect(mar0).toBeDefined();
    expect(mar0.actualValue).toBe(225);
    expect(mar0.previousPeriodValue).toBe(150);
    expect(mar0.consensusValue).toBeNull();
  });

  it('captures prior-period-only revision as a separate revision under sparse output_type=1 expansion', async () => {
    const envFile = path.join(tmpRoot, 'fred-prior-rev.env');
    writeFileSync(envFile, 'FRED_API_KEY=SYNTH_PRIOR_REV_KEY\n', 'utf8');

    // On 2025-04-04 only 2025-01 is revised (1120 -> 1125); 2025-02 remains 1270 unchanged.
    const allObs = [
      { realtime_start: '2025-02-07', realtime_end: '9999-12-31', date: '2024-12-01', value: '1000.0' },
      { realtime_start: '2025-02-07', realtime_end: '2025-03-06', date: '2025-01-01', value: '1100.0' },
      { realtime_start: '2025-03-07', realtime_end: '2025-04-03', date: '2025-01-01', value: '1120.0' },
      { realtime_start: '2025-04-04', realtime_end: '9999-12-31', date: '2025-01-01', value: '1125.0' },
      { realtime_start: '2025-03-07', realtime_end: '9999-12-31', date: '2025-02-01', value: '1270.0' },
    ];

    mockHandler = (_, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ count: allObs.length, observations: allObs }));
    };

    const outDir = path.join(tmpRoot, 'alfred_prior_rev');
    const res = await runNodeAsync(FETCH_SCRIPT, [
      '--series', 'PAYEMS',
      '--observation-start', '2024-12-01',
      '--observation-end', '2025-02-01',
      '--realtime-start', '2025-02-07',
      '--realtime-end', '2025-04-04',
      '--env-file', envFile,
      '--output-dir', outDir,
      '--api-base-url', mockOrigin,
      '--allow-loopback-test-url',
    ]);
    expect(res.status, res.stderr).toBe(0);

    const draftsOut = path.join(tmpRoot, 'payems_prior_rev_drafts.json');
    const parseRes = runNode(PARSE_ALFRED_SCRIPT, [
      '--input', path.join(outDir, 'PAYEMS_vintages.csv'),
      '--indicator-id', 'usd-nfp',
      '--source-name', 'ALFRED Synthetic Mock',
      '--source-url', 'https://alfred.stlouisfed.org/series?id=PAYEMS',
      '--start-period', '2025-02',
      '--end-period', '2025-02',
      '--allow-unsafe-alfred-input',
      '--output', draftsOut,
    ]);
    expect(parseRes.status, parseRes.stderr).toBe(0);
    const drafts = JSON.parse(readFileSync(draftsOut, 'utf8'));
    const feb0 = drafts.releases.find((r: { referencePeriod: string; revisionNumber: number }) => r.referencePeriod === '2025-02' && r.revisionNumber === 0);
    const feb1 = drafts.releases.find((r: { referencePeriod: string; revisionNumber: number }) => r.referencePeriod === '2025-02' && r.revisionNumber === 1);
    expect(feb0.actualValue).toBe(150);
    expect(feb0.consensusValue).toBeNull();
    expect(feb1).toBeDefined();
    expect(feb1.actualValue).toBe(145);
    expect(feb1.revisedFromValue).toBe(150);
    expect(feb1.consensusValue).toBeNull();
  });

  it('rejects missing/invalid/inverted realtime_end intervals and fails loudly on conflicting overlapping intervals', async () => {
    const envFile = path.join(tmpRoot, 'fred-rtend.env');
    writeFileSync(envFile, 'FRED_API_KEY=SYNTH_RTEND_KEY\n', 'utf8');

    // Mix valid rows with missing, invalid, and inverted realtime_end values
    const mixedObs = [
      { realtime_start: '2025-03-01', realtime_end: '9999-12-31', date: '2025-02-01', value: '300.1' },
      { realtime_start: '2025-03-01', date: '2025-01-01', value: '299.0' }, // missing realtime_end
      { realtime_start: '2025-03-01', realtime_end: '2025-02-29', date: '2024-12-01', value: '298.0' }, // invalid calendar date
      { realtime_start: '2025-03-01', realtime_end: '2025-02-28', date: '2024-11-01', value: '297.0' }, // inverted interval
    ];
    mockHandler = (_, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ count: mixedObs.length, observations: mixedObs }));
    };

    const badEndDir = path.join(tmpRoot, 'alfred_bad_rtend');
    const badEndRes = await runNodeAsync(FETCH_SCRIPT, [
      '--series', 'CPIAUCSL',
      '--observation-start', '2024-11-01',
      '--observation-end', '2025-02-01',
      '--realtime-start', '2025-03-01',
      '--realtime-end', '2025-04-01',
      '--env-file', envFile,
      '--output-dir', badEndDir,
      '--api-base-url', mockOrigin,
      '--allow-loopback-test-url',
    ]);
    // Fail-closed by default: incomplete dataset exits 1 and writes NO CSV.
    expect(badEndRes.status).toBe(1);
    expect(badEndRes.stderr).toMatch(/Dataset incomplete: 3 rejected observation/i);
    expect(existsSync(path.join(badEndDir, 'CPIAUCSL_vintages.csv'))).toBe(false);
    const manifest = JSON.parse(readFileSync(path.join(badEndDir, 'CPIAUCSL_retrieval_manifest.json'), 'utf8'));
    expect(manifest.status).toBe('FAILED_WITH_REJECTED_OBSERVATIONS');
    expect(manifest.isIncompleteDataset).toBe(true);
    expect(manifest.firstReleaseDatingVerified).toBe(false);
    expect(manifest.safeForAutomaticFirstReleaseNormalization).toBe(false);
    expect(manifest.intradayPublicationTimingVerified).toBe(false);
    expect(manifest.outputCsv.written).toBe(false);
    expect(manifest.outputCsv.sha256).toBeNull();
    expect(manifest.outputCsv.rowCount).toBe(0);
    expect(manifest.outputCsv.rejectedObservationCount).toBe(3);
    expect(manifest.outputCsv.rejectionCountsByCode).toEqual({
      INVALID_REALTIME_END: 2,
      INVERTED_REALTIME_INTERVAL: 1,
    });
    expect(manifest.rejectedObservations.map((r: { code: string }) => r.code)).toEqual([
      'INVALID_REALTIME_END',
      'INVALID_REALTIME_END',
      'INVERTED_REALTIME_INTERVAL',
    ]);

    // Explicit opt-in triage mode writes partial CSV with loud warning & unsafe flag
    const triageDir = path.join(tmpRoot, 'alfred_bad_rtend_triage');
    const triageRes = await runNodeAsync(FETCH_SCRIPT, [
      '--series', 'CPIAUCSL',
      '--observation-start', '2024-11-01',
      '--observation-end', '2025-02-01',
      '--realtime-start', '2025-03-01',
      '--realtime-end', '2025-04-01',
      '--allow-rejected-observations',
      '--env-file', envFile,
      '--output-dir', triageDir,
      '--api-base-url', mockOrigin,
      '--allow-loopback-test-url',
    ]);
    expect(triageRes.status, triageRes.stderr).toBe(0);
    expect(triageRes.stdout).toContain('OK_WITH_WARNINGS');
    expect(triageRes.stderr).toContain('WARNING: REJECTED_OBSERVATIONS_PRESENT (3)');
    expect(existsSync(path.join(triageDir, 'CPIAUCSL_vintages.csv'))).toBe(true);
    const triageManifest = JSON.parse(readFileSync(path.join(triageDir, 'CPIAUCSL_retrieval_manifest.json'), 'utf8'));
    expect(triageManifest.status).toBe('COMPLETED_WITH_REJECTIONS');
    expect(triageManifest.isIncompleteDataset).toBe(true);
    expect(triageManifest.allowRejectedObservationsUsed).toBe(true);
    expect(triageManifest.firstReleaseDatingVerified).toBe(false);
    expect(triageManifest.safeForAutomaticFirstReleaseNormalization).toBe(false);
    expect(triageManifest.outputCsv.written).toBe(true);
    expect(triageManifest.outputCsv.rowCount).toBe(1);
    expect(triageManifest.warnings.map((w: { code: string }) => w.code)).toContain('REJECTED_OBSERVATIONS_PRESENT');

    // Overlapping intervals with conflicting values for the same (date, vintage_date) must fail loudly
    const conflictObs = [
      { realtime_start: '2025-02-01', realtime_end: '2025-04-01', date: '2025-01-01', value: '100.0' },
      { realtime_start: '2025-03-01', realtime_end: '2025-04-01', date: '2025-01-01', value: '105.0' },
    ];
    mockHandler = (_, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ count: conflictObs.length, observations: conflictObs }));
    };

    const conflictRes = await runNodeAsync(FETCH_SCRIPT, [
      '--series', 'CPIAUCSL',
      '--observation-start', '2025-01-01',
      '--observation-end', '2025-01-01',
      '--realtime-start', '2025-02-01',
      '--realtime-end', '2025-04-01',
      '--env-file', envFile,
      '--output-dir', path.join(tmpRoot, 'alfred_conflict'),
      '--api-base-url', mockOrigin,
      '--allow-loopback-test-url',
    ]);
    expect(conflictRes.status).toBe(1);
    expect(conflictRes.stderr).toMatch(/Conflicting overlapping observations/i);
  });

  it('enforces Mode A realtime boundaries and reports clean unclamped Mode A without claiming intraday timing', async () => {
    const envFile = path.join(tmpRoot, 'fred-bounds.env');
    writeFileSync(envFile, 'FRED_API_KEY=SYNTH_BOUNDS_KEY\n', 'utf8');

    // 1. Disjoint intervals (before rtStart or after rtEnd) must be rejected & fail closed
    const disjointObs = [
      { realtime_start: '2025-02-01', realtime_end: '2025-02-15', date: '2025-01-01', value: '100.0' }, // completely before rtStart
      { realtime_start: '2025-03-01', realtime_end: '2025-04-01', date: '2025-02-01', value: '101.0' }, // valid
      { realtime_start: '2025-05-01', realtime_end: '9999-12-31', date: '2025-03-01', value: '102.0' }, // completely after rtEnd
    ];
    mockHandler = (_, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ count: disjointObs.length, observations: disjointObs }));
    };

    const disjointDir = path.join(tmpRoot, 'alfred_modea_disjoint');
    const disjointRes = await runNodeAsync(FETCH_SCRIPT, [
      '--series', 'CPIAUCSL',
      '--observation-start', '2025-01-01',
      '--observation-end', '2025-03-01',
      '--realtime-start', '2025-03-01',
      '--realtime-end', '2025-04-01',
      '--env-file', envFile,
      '--output-dir', disjointDir,
      '--api-base-url', mockOrigin,
      '--allow-loopback-test-url',
    ]);
    expect(disjointRes.status).toBe(1);
    expect(existsSync(path.join(disjointDir, 'CPIAUCSL_vintages.csv'))).toBe(false);
    const disjointManifest = JSON.parse(readFileSync(path.join(disjointDir, 'CPIAUCSL_retrieval_manifest.json'), 'utf8'));
    expect(disjointManifest.outputCsv.rejectionCountsByCode).toEqual({
      OUT_OF_RANGE_REALTIME_INTERVAL: 2,
    });
    expect(disjointManifest.safeForAutomaticFirstReleaseNormalization).toBe(false);

    // 2. Pre-window spanning interval clamps to rtStart without inventing < rtStart vintage date; open-ended 9999-12-31 creates no > rtEnd vintage
    const spanObs = [
      { realtime_start: '2025-01-15', realtime_end: '9999-12-31', date: '2024-12-01', value: '100.0' },
      { realtime_start: '2025-03-10', realtime_end: '9999-12-31', date: '2025-02-01', value: '105.0' },
    ];
    mockHandler = (_, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ count: spanObs.length, observations: spanObs }));
    };

    const spanDir = path.join(tmpRoot, 'alfred_modea_span');
    const spanRes = await runNodeAsync(FETCH_SCRIPT, [
      '--series', 'CPIAUCSL',
      '--observation-start', '2024-12-01',
      '--observation-end', '2025-02-01',
      '--realtime-start', '2025-03-01',
      '--realtime-end', '2025-04-01',
      '--env-file', envFile,
      '--output-dir', spanDir,
      '--api-base-url', mockOrigin,
      '--allow-loopback-test-url',
    ]);
    expect(spanRes.status, spanRes.stderr).toBe(0);
    expect(spanRes.stdout).toContain('OK_WITH_WARNINGS');
    expect(spanRes.stderr).toContain('WARNING: CLAMPED_START_BOUNDARY (1)');
    const spanCsv = readFileSync(path.join(spanDir, 'CPIAUCSL_vintages.csv'), 'utf8');
    expect(spanCsv).not.toContain('2025-01-15');
    expect(spanCsv).toContain('2024-12-01,2025-03-01,100.0');
    expect(spanCsv).toContain('2024-12-01,2025-03-10,100.0');
    expect(spanCsv).toContain('2025-02-01,2025-03-10,105.0');
    const spanManifest = JSON.parse(readFileSync(path.join(spanDir, 'CPIAUCSL_retrieval_manifest.json'), 'utf8'));
    expect(spanManifest.snapshotDiagnostics.clampedStartBoundaryRowCount).toBe(1);
    expect(spanManifest.snapshotDiagnostics.preWindowStartClampedCount).toBe(1);
    expect(spanManifest.firstReleaseDatingVerified).toBe(false);
    expect(spanManifest.safeForAutomaticFirstReleaseNormalization).toBe(false);
    expect(spanManifest.intradayPublicationTimingVerified).toBe(false);

    // 3. Clean unclamped Mode A (all rows strictly inside (rtStart, rtEnd])
    const cleanObs = [
      { realtime_start: '2025-03-07', realtime_end: '9999-12-31', date: '2025-02-01', value: '1270.0' },
    ];
    mockHandler = (_, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ count: cleanObs.length, observations: cleanObs }));
    };

    const cleanDir = path.join(tmpRoot, 'alfred_modea_clean');
    const cleanRes = await runNodeAsync(FETCH_SCRIPT, [
      '--series', 'PAYEMS',
      '--observation-start', '2025-02-01',
      '--observation-end', '2025-02-01',
      '--realtime-start', '2025-03-01',
      '--realtime-end', '2025-04-01',
      '--env-file', envFile,
      '--output-dir', cleanDir,
      '--api-base-url', mockOrigin,
      '--allow-loopback-test-url',
    ]);
    expect(cleanRes.status, cleanRes.stderr).toBe(0);
    expect(cleanRes.stdout).toMatch(/^\[fetch-alfred-local\] OK:/);
    expect(cleanRes.stderr).toBe('');
    const cleanManifest = JSON.parse(readFileSync(path.join(cleanDir, 'PAYEMS_retrieval_manifest.json'), 'utf8'));
    expect(cleanManifest.status).toBe('COMPLETED_CLEAN');
    expect(cleanManifest.warnings).toEqual([]);
    expect(cleanManifest.snapshotDiagnostics.clampedStartBoundaryRowCount).toBe(0);
    expect(cleanManifest.firstReleaseDatingVerified).toBe(true);
    expect(cleanManifest.safeForAutomaticFirstReleaseNormalization).toBe(true);
    expect(cleanManifest.intradayPublicationTimingVerified).toBe(false);
    expect(cleanManifest.securityAndIntegrity.intradayPublicationTimingVerified).toBe(false);
    expect(cleanManifest.securityAndIntegrity.sourcePublishedClockTimestampsIncluded).toBe(false);
  });

  it('supports clean --vintage-dates Mode B snapshots without mixing realtime_start/end or sending vintage_dates query param', async () => {
    const envFile = path.join(tmpRoot, 'fred-modeb.env');
    writeFileSync(envFile, 'FRED_API_KEY=SYNTH_MODEB_KEY\n', 'utf8');

    // Reject mixing --vintage-dates with --realtime-start or --realtime-end
    const mixStartRes = runNode(FETCH_SCRIPT, [
      '--series', 'PAYEMS',
      '--observation-start', '2024-12-01',
      '--observation-end', '2025-03-01',
      '--vintage-dates', '2025-03-07,2025-04-04',
      '--realtime-start', '2025-03-07',
      '--env-file', envFile,
      '--output-dir', path.join(tmpRoot, 'alfred_mix_start'),
      '--api-base-url', mockOrigin,
      '--allow-loopback-test-url',
    ]);
    expect(mixStartRes.status).toBe(1);
    expect(mixStartRes.stderr).toMatch(/Do not combine --vintage-dates/i);

    const mixEndRes = runNode(FETCH_SCRIPT, [
      '--series', 'PAYEMS',
      '--observation-start', '2024-12-01',
      '--observation-end', '2025-03-01',
      '--vintage-dates', '2025-03-07,2025-04-04',
      '--realtime-end', '2025-04-04',
      '--env-file', envFile,
      '--output-dir', path.join(tmpRoot, 'alfred_mix_end'),
      '--api-base-url', mockOrigin,
      '--allow-loopback-test-url',
    ]);
    expect(mixEndRes.status).toBe(1);
    expect(mixEndRes.stderr).toMatch(/Do not combine --vintage-dates/i);

    // Valid Mode B: unsorted input with duplicate date -> deduplicated & sorted
    const byVintage: Record<string, Array<{ realtime_start: string; realtime_end: string; date: string; value: string }>> = {
      '2025-03-07': [
        { realtime_start: '2025-03-07', realtime_end: '2025-03-07', date: '2024-12-01', value: '1000.0' },
        { realtime_start: '2025-03-07', realtime_end: '2025-03-07', date: '2025-01-01', value: '1120.0' },
        { realtime_start: '2025-03-07', realtime_end: '2025-03-07', date: '2025-02-01', value: '1270.0' },
      ],
      '2025-04-04': [
        { realtime_start: '2025-04-04', realtime_end: '2025-04-04', date: '2024-12-01', value: '1000.0' },
        { realtime_start: '2025-04-04', realtime_end: '2025-04-04', date: '2025-01-01', value: '1120.0' },
        { realtime_start: '2025-04-04', realtime_end: '2025-04-04', date: '2025-02-01', value: '1270.0' },
        { realtime_start: '2025-04-04', realtime_end: '2025-04-04', date: '2025-03-01', value: '1495.0' },
        { realtime_start: '2025-04-04', realtime_end: '2025-04-04', date: '2025-04-01', value: '.' },
      ],
    };

    const seenRequests: Array<{ rtStart: string | null; rtEnd: string | null; outputType: string | null; hasVintageDates: boolean }> = [];
    mockHandler = (_, res, url) => {
      const rtS = url.searchParams.get('realtime_start');
      const rtE = url.searchParams.get('realtime_end');
      seenRequests.push({
        rtStart: rtS,
        rtEnd: rtE,
        outputType: url.searchParams.get('output_type'),
        hasVintageDates: url.searchParams.has('vintage_dates'),
      });
      const rows = (rtS && byVintage[rtS]) || [];
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ count: rows.length, observations: rows }));
    };

    const outDir = path.join(tmpRoot, 'alfred_modeb');
    const okRes = await runNodeAsync(FETCH_SCRIPT, [
      '--series', 'PAYEMS',
      '--observation-start', '2024-12-01',
      '--observation-end', '2025-04-01',
      '--vintage-dates', '2025-04-04,2025-03-07,2025-04-04',
      '--page-delay-ms', '0',
      '--env-file', envFile,
      '--output-dir', outDir,
      '--api-base-url', mockOrigin,
      '--allow-loopback-test-url',
    ]);
    expect(okRes.status, okRes.stderr).toBe(0);
    expect(okRes.stdout).toContain('OK_WITH_WARNINGS');
    expect(okRes.stderr).toContain('WARNING: POINT_IN_TIME_CLAMPED_VINTAGES (8)');
    expect(seenRequests).toEqual([
      { rtStart: '2025-03-07', rtEnd: '2025-03-07', outputType: '1', hasVintageDates: false },
      { rtStart: '2025-04-04', rtEnd: '2025-04-04', outputType: '1', hasVintageDates: false },
    ]);

    const manifest = JSON.parse(readFileSync(path.join(outDir, 'PAYEMS_retrieval_manifest.json'), 'utf8'));
    expect(manifest.status).toBe('COMPLETED_WITH_WARNINGS');
    expect(manifest.vintageSnapshotMode).toBe('per_vintage_output_type_1');
    expect(manifest.snapshotSemantics).toBe('point_in_time_as_of_vintage_not_first_release');
    expect(manifest.firstReleaseDatingVerified).toBe(false);
    expect(manifest.safeForAutomaticFirstReleaseNormalization).toBe(false);
    expect(manifest.intradayPublicationTimingVerified).toBe(false);
    expect(manifest.snapshotDiagnostics.clampedStartBoundaryRowCount).toBe(8);
    expect(manifest.snapshotDiagnostics.firstReleaseDatingVerified).toBe(false);
    expect(manifest.snapshotDiagnostics.safeForAutomaticFirstReleaseNormalization).toBe(false);
    expect(manifest.warnings).toHaveLength(1);
    expect(manifest.warnings[0].code).toBe('POINT_IN_TIME_CLAMPED_VINTAGES');
    expect(manifest.requestedRange.vintageDates).toEqual(['2025-03-07', '2025-04-04']);
    expect(manifest.pagination.pageCount).toBe(2);
    expect(manifest.pagination.reportedTotalCount).toBe(8);
    expect(manifest.outputCsv.written).toBe(true);
    expect(manifest.outputCsv.fileName).toBe('PAYEMS_point_in_time_snapshots.csv');
    expect(manifest.outputCsv.rowCount).toBe(8);
    expect(manifest.outputCsv.uniqueVintageCount).toBe(2);
    expect(manifest.outputCsv.missingValueCount).toBe(1);
    expect(manifest.rawPages.map((p: { fileName: string; vintageDate: string }) => [p.vintageDate, p.fileName])).toEqual([
      ['2025-03-07', 'PAYEMS_vintage_2025-03-07_page_000000.raw.json'],
      ['2025-04-04', 'PAYEMS_vintage_2025-04-04_page_000000.raw.json'],
    ]);
    for (const page of manifest.rawPages) {
      const buf = readFileSync(path.join(outDir, page.fileName));
      expect(sha256(buf)).toBe(page.sha256);
    }

    // Mode B restricts handoff filename so it cannot silently masquerade as PAYEMS_vintages.csv
    expect(existsSync(path.join(outDir, 'PAYEMS_vintages.csv'))).toBe(false);
    const csvPath = path.join(outDir, 'PAYEMS_point_in_time_snapshots.csv');
    const csvText = readFileSync(csvPath, 'utf8');
    expect(csvText.startsWith('observation_date,vintage_date,value\n')).toBe(true);
    expect(csvText).toContain('2025-04-01,2025-04-04,');

    // Mode B must reject returned intervals that do not cover the requested vintage date
    mockHandler = (_, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          count: 2,
          observations: [
            { realtime_start: '2025-03-07', realtime_end: '2025-03-07', date: '2025-01-01', value: '1120.0' },
            { realtime_start: '2025-04-04', realtime_end: '2025-04-04', date: '2025-02-01', value: '1270.0' }, // does not cover 2025-03-07
          ],
        }),
      );
    };
    const badCovDir = path.join(tmpRoot, 'alfred_modeb_badcov');
    const badCovRes = await runNodeAsync(FETCH_SCRIPT, [
      '--series', 'PAYEMS',
      '--observation-start', '2025-01-01',
      '--observation-end', '2025-02-01',
      '--vintage-dates', '2025-03-07',
      '--env-file', envFile,
      '--output-dir', badCovDir,
      '--api-base-url', mockOrigin,
      '--allow-loopback-test-url',
    ]);
    expect(badCovRes.status).toBe(1);
    expect(existsSync(path.join(badCovDir, 'PAYEMS_point_in_time_snapshots.csv'))).toBe(false);
    const badCovManifest = JSON.parse(readFileSync(path.join(badCovDir, 'PAYEMS_retrieval_manifest.json'), 'utf8'));
    expect(badCovManifest.outputCsv.rejectionCountsByCode).toEqual({
      OUT_OF_RANGE_REALTIME_INTERVAL: 1,
    });
    expect(badCovManifest.firstReleaseDatingVerified).toBe(false);
    expect(badCovManifest.safeForAutomaticFirstReleaseNormalization).toBe(false);
  });

  it('computes diagnostic counts strictly after deduplicating identical raw intervals in Mode A and Mode B', async () => {
    const envFile = path.join(tmpRoot, 'fred-dedup.env');
    writeFileSync(envFile, 'FRED_API_KEY=SYNTH_DEDUP_KEY\n', 'utf8');

    const dupObs = [
      { realtime_start: '2025-03-01', realtime_end: '9999-12-31', date: '2025-01-01', value: '.' },
      { realtime_start: '2025-03-01', realtime_end: '9999-12-31', date: '2025-01-01', value: '.' }, // exact duplicate clamped + missing
      { realtime_start: '2025-03-07', realtime_end: '9999-12-31', date: '2025-02-01', value: '120.0' },
      { realtime_start: '2025-03-07', realtime_end: '9999-12-31', date: '2025-02-01', value: '120.0' }, // exact duplicate normal
    ];
    mockHandler = (_, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ count: dupObs.length, observations: dupObs }));
    };

    const modeADir = path.join(tmpRoot, 'alfred_dedup_modea');
    const modeARes = await runNodeAsync(FETCH_SCRIPT, [
      '--series', 'CPIAUCSL',
      '--observation-start', '2025-01-01',
      '--observation-end', '2025-02-01',
      '--realtime-start', '2025-03-01',
      '--realtime-end', '2025-04-01',
      '--env-file', envFile,
      '--output-dir', modeADir,
      '--api-base-url', mockOrigin,
      '--allow-loopback-test-url',
    ]);
    expect(modeARes.status, modeARes.stderr).toBe(0);
    const modeAManifest = JSON.parse(readFileSync(path.join(modeADir, 'CPIAUCSL_retrieval_manifest.json'), 'utf8'));
    expect(modeAManifest.snapshotDiagnostics.rawAcceptedIntervalCount).toBe(4);
    expect(modeAManifest.snapshotDiagnostics.duplicateRawIntervalCount).toBe(2);
    expect(modeAManifest.snapshotDiagnostics.deduplicatedIntervalCount).toBe(2);
    expect(modeAManifest.snapshotDiagnostics.deduplicatedMissingIntervalCount).toBe(1);
    expect(modeAManifest.snapshotDiagnostics.rawMissingValueCount).toBe(1);
    expect(modeAManifest.snapshotDiagnostics.clampedStartBoundaryRowCount).toBe(1);
    expect(modeAManifest.outputCsv.missingValueCount).toBe(2); // missing row present across 2 expanded vintages (2025-03-01, 2025-03-07)

    const dupModeBObs = [
      { realtime_start: '2025-03-07', realtime_end: '2025-03-07', date: '2025-01-01', value: '.' },
      { realtime_start: '2025-03-07', realtime_end: '2025-03-07', date: '2025-01-01', value: '.' },
    ];
    mockHandler = (_, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ count: dupModeBObs.length, observations: dupModeBObs }));
    };

    const modeBDir = path.join(tmpRoot, 'alfred_dedup_modeb');
    const modeBRes = await runNodeAsync(FETCH_SCRIPT, [
      '--series', 'CPIAUCSL',
      '--observation-start', '2025-01-01',
      '--observation-end', '2025-01-01',
      '--vintage-dates', '2025-03-07',
      '--env-file', envFile,
      '--output-dir', modeBDir,
      '--api-base-url', mockOrigin,
      '--allow-loopback-test-url',
    ]);
    expect(modeBRes.status, modeBRes.stderr).toBe(0);
    const modeBManifest = JSON.parse(readFileSync(path.join(modeBDir, 'CPIAUCSL_retrieval_manifest.json'), 'utf8'));
    expect(modeBManifest.snapshotDiagnostics.rawAcceptedIntervalCount).toBe(2);
    expect(modeBManifest.snapshotDiagnostics.duplicateRawIntervalCount).toBe(1);
    expect(modeBManifest.snapshotDiagnostics.deduplicatedIntervalCount).toBe(1);
    expect(modeBManifest.snapshotDiagnostics.deduplicatedMissingIntervalCount).toBe(1);
    expect(modeBManifest.snapshotDiagnostics.clampedStartBoundaryRowCount).toBe(1);
    expect(modeBManifest.outputCsv.missingValueCount).toBe(1);
  });

  it('covers Step 4.7.3.4 adversarial regressions (M1 stale CSV, M2 empty Mode A, M3 dedup/conflict/bounds/count/limit, L1 non-scalar value, L2 4xx retry, L3 forensic manifest)', async () => {
    const envFile = path.join(tmpRoot, 'fred-adv.env');
    writeFileSync(envFile, 'FRED_API_KEY=SYNTH_ADV_KEY\n', 'utf8');

    // 1. Conflicting identical-interval duplicate fails loudly in both Mode A and Mode B
    const dupConflictModeA = [
      { realtime_start: '2025-03-07', realtime_end: '9999-12-31', date: '2025-02-01', value: '100.0' },
      { realtime_start: '2025-03-07', realtime_end: '9999-12-31', date: '2025-02-01', value: '101.0' },
    ];
    mockHandler = (_, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ count: 2, observations: dupConflictModeA }));
    };
    const conflictDupARes = await runNodeAsync(FETCH_SCRIPT, [
      '--series', 'CPIAUCSL',
      '--observation-start', '2025-02-01',
      '--observation-end', '2025-02-01',
      '--realtime-start', '2025-03-01',
      '--realtime-end', '2025-04-01',
      '--env-file', envFile,
      '--output-dir', path.join(tmpRoot, 'adv_dup_conflict_a'),
      '--api-base-url', mockOrigin,
      '--allow-loopback-test-url',
    ]);
    expect(conflictDupARes.status).toBe(1);
    expect(conflictDupARes.stderr).toMatch(/Conflicting duplicate interval/i);

    const dupConflictModeB = [
      { realtime_start: '2025-03-07', realtime_end: '2025-03-07', date: '2025-02-01', value: '100.0' },
      { realtime_start: '2025-03-07', realtime_end: '2025-03-07', date: '2025-02-01', value: '102.0' },
    ];
    mockHandler = (_, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ count: 2, observations: dupConflictModeB }));
    };
    const conflictDupBRes = await runNodeAsync(FETCH_SCRIPT, [
      '--series', 'CPIAUCSL',
      '--observation-start', '2025-02-01',
      '--observation-end', '2025-02-01',
      '--vintage-dates', '2025-03-07',
      '--env-file', envFile,
      '--output-dir', path.join(tmpRoot, 'adv_dup_conflict_b'),
      '--api-base-url', mockOrigin,
      '--allow-loopback-test-url',
    ]);
    expect(conflictDupBRes.status).toBe(1);
    expect(conflictDupBRes.stderr).toMatch(/Conflicting duplicate interval/i);

    // 2. Cross-page duplicates + out-of-range exclusion before dedup counting + --allow-rejected-observations
    const crossPageObs = [
      { realtime_start: '2025-03-07', realtime_end: '9999-12-31', date: '2025-02-01', value: '100.0' }, // page 0
      { realtime_start: '2025-02-01', realtime_end: '2025-02-15', date: '2025-01-01', value: '99.0' },  // page 0 out-of-range
      { realtime_start: '2025-03-07', realtime_end: '9999-12-31', date: '2025-02-01', value: '100.0' }, // page 1 cross-page dup
    ];
    mockHandler = (_, res, url) => {
      const offset = Number(url.searchParams.get('offset'));
      const limit = Number(url.searchParams.get('limit'));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ count: crossPageObs.length, observations: crossPageObs.slice(offset, offset + limit) }));
    };
    const crossPageDir = path.join(tmpRoot, 'adv_cross_page');
    const crossPageRes = await runNodeAsync(FETCH_SCRIPT, [
      '--series', 'CPIAUCSL',
      '--observation-start', '2025-01-01',
      '--observation-end', '2025-02-01',
      '--realtime-start', '2025-03-01',
      '--realtime-end', '2025-04-01',
      '--limit', '2',
      '--page-delay-ms', '0',
      '--allow-rejected-observations',
      '--env-file', envFile,
      '--output-dir', crossPageDir,
      '--api-base-url', mockOrigin,
      '--allow-loopback-test-url',
    ]);
    expect(crossPageRes.status, crossPageRes.stderr).toBe(0);
    const crossPageManifest = JSON.parse(readFileSync(path.join(crossPageDir, 'CPIAUCSL_retrieval_manifest.json'), 'utf8'));
    expect(crossPageManifest.status).toBe('COMPLETED_WITH_REJECTIONS');
    expect(crossPageManifest.snapshotDiagnostics.rawAcceptedIntervalCount).toBe(2); // out-of-range excluded BEFORE counting
    expect(crossPageManifest.snapshotDiagnostics.duplicateRawIntervalCount).toBe(1);
    expect(crossPageManifest.snapshotDiagnostics.deduplicatedIntervalCount).toBe(1);
    expect(crossPageManifest.outputCsv.rejectionCountsByCode).toEqual({ OUT_OF_RANGE_REALTIME_INTERVAL: 1 });
    expect(crossPageManifest.safeForAutomaticFirstReleaseNormalization).toBe(false);

    // 3. Mode B --allow-rejected-observations with OUT_OF_RANGE_REALTIME_INTERVAL
    mockHandler = (_, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          count: 2,
          observations: [
            { realtime_start: '2025-03-07', realtime_end: '2025-03-07', date: '2025-01-01', value: '1120.0' },
            { realtime_start: '2025-04-04', realtime_end: '2025-04-04', date: '2025-02-01', value: '1270.0' },
          ],
        }),
      );
    };
    const modeBTriageDir = path.join(tmpRoot, 'adv_modeb_triage');
    const modeBTriageRes = await runNodeAsync(FETCH_SCRIPT, [
      '--series', 'PAYEMS',
      '--observation-start', '2025-01-01',
      '--observation-end', '2025-02-01',
      '--vintage-dates', '2025-03-07',
      '--allow-rejected-observations',
      '--env-file', envFile,
      '--output-dir', modeBTriageDir,
      '--api-base-url', mockOrigin,
      '--allow-loopback-test-url',
    ]);
    expect(modeBTriageRes.status, modeBTriageRes.stderr).toBe(0);
    const modeBTriageManifest = JSON.parse(readFileSync(path.join(modeBTriageDir, 'PAYEMS_retrieval_manifest.json'), 'utf8'));
    expect(modeBTriageManifest.status).toBe('COMPLETED_WITH_REJECTIONS');
    expect(modeBTriageManifest.outputCsv.rejectionCountsByCode).toEqual({ OUT_OF_RANGE_REALTIME_INTERVAL: 1 });
    expect(modeBTriageManifest.outputCsv.rowCount).toBe(1);
    expect(modeBTriageManifest.firstReleaseDatingVerified).toBe(false);
    expect(modeBTriageManifest.safeForAutomaticFirstReleaseNormalization).toBe(false);

    // 4. Pre-window spanning interval ending strictly before rtEnd (no snapshot rows after realtime_end)
    mockHandler = (_, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          count: 2,
          observations: [
            { realtime_start: '2025-01-15', realtime_end: '2025-03-05', date: '2024-12-01', value: '100.0' },
            { realtime_start: '2025-03-10', realtime_end: '9999-12-31', date: '2025-02-01', value: '105.0' },
          ],
        }),
      );
    };
    const earlyEndDir = path.join(tmpRoot, 'adv_early_end');
    const earlyEndRes = await runNodeAsync(FETCH_SCRIPT, [
      '--series', 'CPIAUCSL',
      '--observation-start', '2024-12-01',
      '--observation-end', '2025-02-01',
      '--realtime-start', '2025-03-01',
      '--realtime-end', '2025-04-01',
      '--env-file', envFile,
      '--output-dir', earlyEndDir,
      '--api-base-url', mockOrigin,
      '--allow-loopback-test-url',
    ]);
    expect(earlyEndRes.status, earlyEndRes.stderr).toBe(0);
    const earlyEndCsv = readFileSync(path.join(earlyEndDir, 'CPIAUCSL_vintages.csv'), 'utf8');
    expect(earlyEndCsv).toContain('2024-12-01,2025-03-01,100.0');
    expect(earlyEndCsv).not.toContain('2024-12-01,2025-03-10'); // interval ended 2025-03-05
    expect(earlyEndCsv).toContain('2025-02-01,2025-03-10,105.0');

    // 5. Mode B allHaveCount = false -> reportedTotalCount must be null
    mockHandler = (_, res, url) => {
      const rtS = url.searchParams.get('realtime_start');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (rtS === '2025-03-07') {
        res.end(JSON.stringify({ count: 1, observations: [{ realtime_start: '2025-03-07', realtime_end: '2025-03-07', date: '2025-02-01', value: '1270.0' }] }));
      } else {
        res.end(JSON.stringify({ observations: [{ realtime_start: '2025-04-04', realtime_end: '2025-04-04', date: '2025-03-01', value: '1495.0' }] }));
      }
    };
    const noCountBDir = path.join(tmpRoot, 'adv_modeb_nocount');
    const noCountBRes = await runNodeAsync(FETCH_SCRIPT, [
      '--series', 'PAYEMS',
      '--observation-start', '2025-02-01',
      '--observation-end', '2025-03-01',
      '--vintage-dates', '2025-03-07,2025-04-04',
      '--page-delay-ms', '0',
      '--env-file', envFile,
      '--output-dir', noCountBDir,
      '--api-base-url', mockOrigin,
      '--allow-loopback-test-url',
    ]);
    expect(noCountBRes.status, noCountBRes.stderr).toBe(0);
    const noCountBManifest = JSON.parse(readFileSync(path.join(noCountBDir, 'PAYEMS_retrieval_manifest.json'), 'utf8'));
    expect(noCountBManifest.pagination.reportedTotalCount).toBeNull();

    // 6. M1: Stale CSV removed when a subsequent run into the same outputDir fails closed
    const staleDir = path.join(tmpRoot, 'adv_stale_csv');
    mockHandler = (_, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ count: 1, observations: [{ realtime_start: '2025-03-07', realtime_end: '9999-12-31', date: '2025-02-01', value: '1270.0' }] }));
    };
    const seedRes = await runNodeAsync(FETCH_SCRIPT, [
      '--series', 'PAYEMS',
      '--observation-start', '2025-02-01',
      '--observation-end', '2025-02-01',
      '--realtime-start', '2025-03-01',
      '--realtime-end', '2025-04-01',
      '--env-file', envFile,
      '--output-dir', staleDir,
      '--api-base-url', mockOrigin,
      '--allow-loopback-test-url',
    ]);
    expect(seedRes.status, seedRes.stderr).toBe(0);
    expect(existsSync(path.join(staleDir, 'PAYEMS_vintages.csv'))).toBe(true);

    mockHandler = (_, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ count: 1, observations: [{ realtime_start: '2025-03-07', date: '2025-02-01', value: '1270.0' }] })); // missing realtime_end
    };
    const failRerunRes = await runNodeAsync(FETCH_SCRIPT, [
      '--series', 'PAYEMS',
      '--observation-start', '2025-02-01',
      '--observation-end', '2025-02-01',
      '--realtime-start', '2025-03-01',
      '--realtime-end', '2025-04-01',
      '--env-file', envFile,
      '--output-dir', staleDir,
      '--api-base-url', mockOrigin,
      '--allow-loopback-test-url',
    ]);
    expect(failRerunRes.status).toBe(1);
    expect(existsSync(path.join(staleDir, 'PAYEMS_vintages.csv'))).toBe(false);
    expect(failRerunRes.stderr).toContain('WARNING: STALE_CSV_REMOVED');
    const staleManifest = JSON.parse(readFileSync(path.join(staleDir, 'PAYEMS_retrieval_manifest.json'), 'utf8'));
    expect(staleManifest.status).toBe('FAILED_WITH_REJECTED_OBSERVATIONS');
    expect(staleManifest.outputCsv.written).toBe(false);
    expect(staleManifest.outputCsv.staleCsvRemoved).toBe(true);

    // 7. M2: Empty Mode A dataset must NOT claim firstReleaseDatingVerified or safeForAutomaticFirstReleaseNormalization
    mockHandler = (_, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ count: 0, observations: [] }));
    };
    const emptyDir = path.join(tmpRoot, 'adv_empty_modea');
    const emptyRes = await runNodeAsync(FETCH_SCRIPT, [
      '--series', 'ICSA',
      '--observation-start', '2025-01-01',
      '--observation-end', '2025-01-31',
      '--realtime-start', '2025-01-01',
      '--realtime-end', '2025-02-01',
      '--env-file', envFile,
      '--output-dir', emptyDir,
      '--api-base-url', mockOrigin,
      '--allow-loopback-test-url',
    ]);
    expect(emptyRes.status, emptyRes.stderr).toBe(0);
    expect(emptyRes.stdout).toContain('OK_WITH_WARNINGS');
    const emptyManifest = JSON.parse(readFileSync(path.join(emptyDir, 'ICSA_retrieval_manifest.json'), 'utf8'));
    expect(emptyManifest.status).toBe('COMPLETED_WITH_WARNINGS');
    expect(emptyManifest.isEmptyDataset).toBe(true);
    expect(emptyManifest.firstReleaseDatingVerified).toBe(false);
    expect(emptyManifest.safeForAutomaticFirstReleaseNormalization).toBe(false);
    expect(emptyManifest.warnings.map((w: { code: string }) => w.code)).toContain('EMPTY_DATASET');

    // 8. L1: Non-scalar obs.value ([], {}, true, false) must be rejected as INVALID_OBSERVATION_VALUE, NOT missing
    mockHandler = (_, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          count: 4,
          observations: [
            { realtime_start: '2025-03-07', realtime_end: '9999-12-31', date: '2025-01-01', value: [] },
            { realtime_start: '2025-03-07', realtime_end: '9999-12-31', date: '2025-01-02', value: {} },
            { realtime_start: '2025-03-07', realtime_end: '9999-12-31', date: '2025-01-03', value: true },
            { realtime_start: '2025-03-07', realtime_end: '9999-12-31', date: '2025-01-04', value: false },
          ],
        }),
      );
    };
    const nonScalarDir = path.join(tmpRoot, 'adv_nonscalar');
    const nonScalarRes = await runNodeAsync(FETCH_SCRIPT, [
      '--series', 'ICSA',
      '--observation-start', '2025-01-01',
      '--observation-end', '2025-01-31',
      '--realtime-start', '2025-03-01',
      '--realtime-end', '2025-04-01',
      '--env-file', envFile,
      '--output-dir', nonScalarDir,
      '--api-base-url', mockOrigin,
      '--allow-loopback-test-url',
    ]);
    expect(nonScalarRes.status).toBe(1);
    const nonScalarManifest = JSON.parse(readFileSync(path.join(nonScalarDir, 'ICSA_retrieval_manifest.json'), 'utf8'));
    expect(nonScalarManifest.outputCsv.rejectionCountsByCode).toEqual({ INVALID_OBSERVATION_VALUE: 4 });

    // 9. L2: HTTP 400 body containing retry keywords must NOT trigger retries
    let calls400 = 0;
    mockHandler = (_, res) => {
      calls400 += 1;
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error_message: 'Bad param mentioning HTTP 500 HTTP 429 ECONNRESET ETIMEDOUT timed out fetch failed' }));
    };
    const noRetryRes = await runNodeAsync(FETCH_SCRIPT, [
      '--series', 'ICSA',
      '--observation-start', '2025-01-01',
      '--observation-end', '2025-01-31',
      '--realtime-start', '2025-03-01',
      '--realtime-end', '2025-04-01',
      '--max-retries', '2',
      '--retry-base-delay-ms', '0',
      '--env-file', envFile,
      '--output-dir', path.join(tmpRoot, 'adv_400_noretry'),
      '--api-base-url', mockOrigin,
      '--allow-loopback-test-url',
    ]);
    expect(noRetryRes.status).toBe(1);
    expect(calls400).toBe(1);

    // 10. L3: Inconsistent multi-page count fails loudly AND writes forensic manifest beside persisted page 0
    mockHandler = (_, res, url) => {
      const offset = Number(url.searchParams.get('offset'));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (offset === 0) {
        res.end(JSON.stringify({ count: 2, observations: [{ realtime_start: '2025-03-07', realtime_end: '9999-12-31', date: '2025-02-01', value: '1270.0' }] }));
      } else {
        res.end(JSON.stringify({ count: 3, observations: [{ realtime_start: '2025-03-07', realtime_end: '9999-12-31', date: '2025-03-01', value: '1300.0' }] }));
      }
    };
    const incCountDir = path.join(tmpRoot, 'adv_inconsistent_count');
    const incCountRes = await runNodeAsync(FETCH_SCRIPT, [
      '--series', 'PAYEMS',
      '--observation-start', '2025-02-01',
      '--observation-end', '2025-03-01',
      '--realtime-start', '2025-03-01',
      '--realtime-end', '2025-04-01',
      '--limit', '1',
      '--page-delay-ms', '0',
      '--env-file', envFile,
      '--output-dir', incCountDir,
      '--api-base-url', mockOrigin,
      '--allow-loopback-test-url',
    ]);
    expect(incCountRes.status).toBe(1);
    expect(incCountRes.stderr).toMatch(/Inconsistent pagination count/i);
    const incManifest = JSON.parse(readFileSync(path.join(incCountDir, 'PAYEMS_retrieval_manifest.json'), 'utf8'));
    expect(incManifest.status).toBe('FAILED_FETCH_ERROR');
    expect(incManifest.rawPages).toHaveLength(1);
    expect(incManifest.outputCsv.written).toBe(false);
    expect(incManifest.safeForAutomaticFirstReleaseNormalization).toBe(false);
  }, 15_000);

  it('covers Step 4.7.3.6 safety regressions (R3 all-missing/mixed/zero, page-0 & cross-mode stale CSV cleanup, forensic rejectionCountsByCode, redirect refusal no-retry)', async () => {
    const envFile = path.join(tmpRoot, 'fred-4736.env');
    writeFileSync(envFile, 'FRED_API_KEY=SYNTH_4736_KEY\n', 'utf8');

    // 1. R3: All-missing non-empty Mode A dataset MUST NOT set firstReleaseDatingVerified or safeForAutomaticFirstReleaseNormalization
    mockHandler = (_, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          count: 2,
          observations: [
            { realtime_start: '2025-03-07', realtime_end: '9999-12-31', date: '2025-02-01', value: '.' },
            { realtime_start: '2025-03-07', realtime_end: '9999-12-31', date: '2025-02-02', value: null },
          ],
        }),
      );
    };
    const allMissDir = path.join(tmpRoot, 's4736_all_missing');
    const allMissRes = await runNodeAsync(FETCH_SCRIPT, [
      '--series', 'ICSA',
      '--observation-start', '2025-02-01',
      '--observation-end', '2025-02-28',
      '--realtime-start', '2025-03-01',
      '--realtime-end', '2025-04-01',
      '--env-file', envFile,
      '--output-dir', allMissDir,
      '--api-base-url', mockOrigin,
      '--allow-loopback-test-url',
    ]);
    expect(allMissRes.status, allMissRes.stderr).toBe(0);
    expect(allMissRes.stdout).toContain('OK_WITH_WARNINGS');
    const allMissManifest = JSON.parse(readFileSync(path.join(allMissDir, 'ICSA_retrieval_manifest.json'), 'utf8'));
    expect(allMissManifest.status).toBe('COMPLETED_WITH_WARNINGS');
    expect(allMissManifest.isEmptyDataset).toBe(false);
    expect(allMissManifest.allValuesMissing).toBe(true);
    expect(allMissManifest.hasUsableNumericObservation).toBe(false);
    expect(allMissManifest.usableNumericObservationCount).toBe(0);
    expect(allMissManifest.firstReleaseDatingVerified).toBe(false);
    expect(allMissManifest.safeForAutomaticFirstReleaseNormalization).toBe(false);
    expect(allMissManifest.warnings.map((w: { code: string }) => w.code)).toContain('ALL_VALUES_MISSING');

    // 2. R3: Mixed valid + missing Mode A (unclamped) -> safe=true, usable=1, missing=1
    mockHandler = (_, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          count: 2,
          observations: [
            { realtime_start: '2025-03-07', realtime_end: '9999-12-31', date: '2025-02-01', value: '.' },
            { realtime_start: '2025-03-07', realtime_end: '9999-12-31', date: '2025-02-08', value: '215000' },
          ],
        }),
      );
    };
    const mixedDir = path.join(tmpRoot, 's4736_mixed');
    const mixedRes = await runNodeAsync(FETCH_SCRIPT, [
      '--series', 'ICSA',
      '--observation-start', '2025-02-01',
      '--observation-end', '2025-02-28',
      '--realtime-start', '2025-03-01',
      '--realtime-end', '2025-04-01',
      '--env-file', envFile,
      '--output-dir', mixedDir,
      '--api-base-url', mockOrigin,
      '--allow-loopback-test-url',
    ]);
    expect(mixedRes.status, mixedRes.stderr).toBe(0);
    const mixedManifest = JSON.parse(readFileSync(path.join(mixedDir, 'ICSA_retrieval_manifest.json'), 'utf8'));
    expect(mixedManifest.status).toBe('COMPLETED_CLEAN');
    expect(mixedManifest.allValuesMissing).toBe(false);
    expect(mixedManifest.hasUsableNumericObservation).toBe(true);
    expect(mixedManifest.usableNumericObservationCount).toBe(1);
    expect(mixedManifest.snapshotDiagnostics.missingValueCount).toBe(1);
    expect(mixedManifest.firstReleaseDatingVerified).toBe(true);
    expect(mixedManifest.safeForAutomaticFirstReleaseNormalization).toBe(true);

    // 3. R3: Zero-valued observation ("0" and numeric 0) counts as a VALID numeric observation
    mockHandler = (_, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          count: 2,
          observations: [
            { realtime_start: '2025-03-07', realtime_end: '9999-12-31', date: '2025-02-01', value: '0' },
            { realtime_start: '2025-03-07', realtime_end: '9999-12-31', date: '2025-02-08', value: 0 },
          ],
        }),
      );
    };
    const zeroValDir = path.join(tmpRoot, 's4736_zero_val');
    const zeroValRes = await runNodeAsync(FETCH_SCRIPT, [
      '--series', 'ICSA',
      '--observation-start', '2025-02-01',
      '--observation-end', '2025-02-28',
      '--realtime-start', '2025-03-01',
      '--realtime-end', '2025-04-01',
      '--env-file', envFile,
      '--output-dir', zeroValDir,
      '--api-base-url', mockOrigin,
      '--allow-loopback-test-url',
    ]);
    expect(zeroValRes.status, zeroValRes.stderr).toBe(0);
    const zeroValManifest = JSON.parse(readFileSync(path.join(zeroValDir, 'ICSA_retrieval_manifest.json'), 'utf8'));
    expect(zeroValManifest.status).toBe('COMPLETED_CLEAN');
    expect(zeroValManifest.allValuesMissing).toBe(false);
    expect(zeroValManifest.hasUsableNumericObservation).toBe(true);
    expect(zeroValManifest.usableNumericObservationCount).toBe(2);
    expect(zeroValManifest.snapshotDiagnostics.missingValueCount).toBe(0);
    expect(zeroValManifest.firstReleaseDatingVerified).toBe(true);
    expect(zeroValManifest.safeForAutomaticFirstReleaseNormalization).toBe(true);

    // 4. Page-zero failure removes stale CSV (both modes) AND leaves unrelated files untouched
    const page0Dir = path.join(tmpRoot, 's4736_page0_stale');
    mkdirSync(page0Dir, { recursive: true });
    writeFileSync(path.join(page0Dir, 'PAYEMS_vintages.csv'), 'stale mode A\n', 'utf8');
    writeFileSync(path.join(page0Dir, 'PAYEMS_point_in_time_snapshots.csv'), 'stale mode B\n', 'utf8');
    writeFileSync(path.join(page0Dir, 'CPIAUCSL_vintages.csv'), 'unrelated series\n', 'utf8');
    writeFileSync(path.join(page0Dir, 'operator_notes.txt'), 'keep me\n', 'utf8');

    mockHandler = (_, res) => {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error_message: 'Bad request on page 0' }));
    };
    const page0Res = await runNodeAsync(FETCH_SCRIPT, [
      '--series', 'PAYEMS',
      '--observation-start', '2025-02-01',
      '--observation-end', '2025-02-01',
      '--vintage-dates', '2025-03-07',
      '--env-file', envFile,
      '--output-dir', page0Dir,
      '--api-base-url', mockOrigin,
      '--allow-loopback-test-url',
    ]);
    expect(page0Res.status).toBe(1);
    expect(existsSync(path.join(page0Dir, 'PAYEMS_vintages.csv'))).toBe(false);
    expect(existsSync(path.join(page0Dir, 'PAYEMS_point_in_time_snapshots.csv'))).toBe(false);
    expect(existsSync(path.join(page0Dir, 'CPIAUCSL_vintages.csv'))).toBe(true);
    expect(existsSync(path.join(page0Dir, 'operator_notes.txt'))).toBe(true);
    expect(page0Res.stderr).toContain('WARNING: STALE_CSV_REMOVED');
    const page0Manifest = JSON.parse(readFileSync(path.join(page0Dir, 'PAYEMS_retrieval_manifest.json'), 'utf8'));
    expect(page0Manifest.status).toBe('FAILED_FETCH_ERROR');
    expect(page0Manifest.rawPages).toHaveLength(0);
    expect(page0Manifest.outputCsv.staleCsvRemoved).toBe(true);
    expect(page0Manifest.outputCsv.staleCsvRemovedFiles.sort()).toEqual([
      'PAYEMS_point_in_time_snapshots.csv',
      'PAYEMS_vintages.csv',
    ]);
    expect(page0Manifest.warnings.map((w: { code: string }) => w.code)).toContain('FETCH_ERROR_PAGE_ZERO');

    // 5. Cross-mode stale CSV cleanup on fail-closed rejection (Mode A CSV present, Mode B run fails closed)
    const crossModeDir = path.join(tmpRoot, 's4736_cross_mode');
    mkdirSync(crossModeDir, { recursive: true });
    writeFileSync(path.join(crossModeDir, 'PAYEMS_vintages.csv'), 'old mode A\n', 'utf8');
    writeFileSync(path.join(crossModeDir, 'CPIAUCSL_vintages.csv'), 'keep unrelated\n', 'utf8');
    mockHandler = (_, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ count: 1, observations: [{ realtime_start: '2025-03-07', date: '2025-02-01', value: '1270.0' }] }));
    };
    const crossModeRes = await runNodeAsync(FETCH_SCRIPT, [
      '--series', 'PAYEMS',
      '--observation-start', '2025-02-01',
      '--observation-end', '2025-02-01',
      '--vintage-dates', '2025-03-07',
      '--env-file', envFile,
      '--output-dir', crossModeDir,
      '--api-base-url', mockOrigin,
      '--allow-loopback-test-url',
    ]);
    expect(crossModeRes.status).toBe(1);
    expect(existsSync(path.join(crossModeDir, 'PAYEMS_vintages.csv'))).toBe(false);
    expect(existsSync(path.join(crossModeDir, 'CPIAUCSL_vintages.csv'))).toBe(true);
    const crossModeManifest = JSON.parse(readFileSync(path.join(crossModeDir, 'PAYEMS_retrieval_manifest.json'), 'utf8'));
    expect(crossModeManifest.status).toBe('FAILED_WITH_REJECTED_OBSERVATIONS');
    expect(crossModeManifest.outputCsv.staleCsvRemovedFiles).toEqual(['PAYEMS_vintages.csv']);

    // 6. Mid-run failure AFTER page 0 recorded a rejected row accurately populates rejectionCountsByCode & isEmptyDataset
    mockHandler = (_, res, url) => {
      const offset = Number(url.searchParams.get('offset'));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (offset === 0) {
        res.end(
          JSON.stringify({
            count: 3,
            observations: [
              { realtime_start: '2025-03-07', realtime_end: '9999-12-31', date: '2025-02-01', value: '1270.0' },
              { realtime_start: '2025-03-07', date: '2025-02-02', value: '1275.0' }, // INVALID_REALTIME_END
            ],
          }),
        );
      } else {
        res.end(JSON.stringify({ count: 99, observations: [] })); // inconsistent count triggers mid-run throw
      }
    };
    const midRejDir = path.join(tmpRoot, 's4736_midrun_rej');
    const midRejRes = await runNodeAsync(FETCH_SCRIPT, [
      '--series', 'PAYEMS',
      '--observation-start', '2025-02-01',
      '--observation-end', '2025-02-28',
      '--realtime-start', '2025-03-01',
      '--realtime-end', '2025-04-01',
      '--limit', '2',
      '--page-delay-ms', '0',
      '--env-file', envFile,
      '--output-dir', midRejDir,
      '--api-base-url', mockOrigin,
      '--allow-loopback-test-url',
    ]);
    expect(midRejRes.status).toBe(1);
    const midRejManifest = JSON.parse(readFileSync(path.join(midRejDir, 'PAYEMS_retrieval_manifest.json'), 'utf8'));
    expect(midRejManifest.status).toBe('FAILED_FETCH_ERROR');
    expect(midRejManifest.isEmptyDataset).toBe(false);
    expect(midRejManifest.allValuesMissing).toBe(false);
    expect(midRejManifest.hasUsableNumericObservation).toBe(true);
    expect(midRejManifest.usableNumericObservationCount).toBe(1);
    expect(midRejManifest.acceptedDiagnostics).toMatchObject({
      acceptedIntervalCount: 1,
      acceptedUsableNumericIntervalCount: 1,
      acceptedMissingIntervalCount: 0,
      partialExpandedRowCount: 0,
    });
    expect(midRejManifest.outputCsv.rowCount).toBe(0);
    expect(midRejManifest.outputCsv.acceptedObservationCount).toBe(1);
    expect(midRejManifest.outputCsv.rejectedObservationCount).toBe(1);
    expect(midRejManifest.outputCsv.rejectionCountsByCode).toEqual({ INVALID_REALTIME_END: 1 });
    expect(midRejManifest.rawPages).toHaveLength(1);

    // 7. Redirect refusal (HTTP 302) fails immediately with ZERO retries (never forwards credentials)
    let redirectCalls = 0;
    mockHandler = (_, res) => {
      redirectCalls += 1;
      res.writeHead(302, { Location: `${mockOrigin}/redirected` });
      res.end();
    };
    const redirectRes = await runNodeAsync(FETCH_SCRIPT, [
      '--series', 'PAYEMS',
      '--observation-start', '2025-02-01',
      '--observation-end', '2025-02-01',
      '--realtime-start', '2025-03-01',
      '--realtime-end', '2025-04-01',
      '--max-retries', '3',
      '--retry-base-delay-ms', '0',
      '--env-file', envFile,
      '--output-dir', path.join(tmpRoot, 's4736_redirect'),
      '--api-base-url', mockOrigin,
      '--allow-loopback-test-url',
    ]);
    expect(redirectRes.status).toBe(1);
    expect(redirectCalls).toBe(1);
    expect(redirectRes.stderr).toMatch(/Refused HTTP redirect/i);
  }, 15_000);

  it('covers Step 4.7.3.8 M3/M4/L1/L2/L4/L5 regressions (Mode B partial forensics, real rmSync failure, manifest write rollback, truncated secret redaction, obs-date bounds, redirect & 4xx classification)', async () => {
    const envFile = path.join(tmpRoot, 'fred-4738.env');
    const truncSecret = 'TRUNC_BOUNDARY_SECRET_TOKEN_XYZ123456';
    writeFileSync(envFile, `FRED_API_KEY=${truncSecret}\n`, 'utf8');

    // M3: Mode B partial failure after vintage 1 succeeded (1 valid + 1 missing) and vintage 2 returns HTTP 500
    mockHandler = (_, res, url) => {
      const rtS = url.searchParams.get('realtime_start');
      if (rtS === '2025-03-07') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            count: 2,
            observations: [
              { realtime_start: '2025-03-07', realtime_end: '2025-03-07', date: '2025-01-01', value: '1120.0' },
              { realtime_start: '2025-03-07', realtime_end: '2025-03-07', date: '2025-02-01', value: '.' },
            ],
          }),
        );
        return;
      }
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error_message: 'Synthetic upstream failure' }));
    };
    const modeBPartialDir = path.join(tmpRoot, 's4738_modeb_partial');
    const modeBPartialRes = await runNodeAsync(FETCH_SCRIPT, [
      '--series', 'PAYEMS',
      '--observation-start', '2025-01-01',
      '--observation-end', '2025-02-01',
      '--vintage-dates', '2025-03-07,2025-04-04',
      '--max-retries', '0',
      '--page-delay-ms', '0',
      '--env-file', envFile,
      '--output-dir', modeBPartialDir,
      '--api-base-url', mockOrigin,
      '--allow-loopback-test-url',
    ]);
    expect(modeBPartialRes.status).toBe(1);
    const modeBPartialManifest = JSON.parse(readFileSync(path.join(modeBPartialDir, 'PAYEMS_retrieval_manifest.json'), 'utf8'));
    expect(modeBPartialManifest.status).toBe('FAILED_FETCH_ERROR');
    expect(modeBPartialManifest.isEmptyDataset).toBe(false);
    expect(modeBPartialManifest.allValuesMissing).toBe(false);
    expect(modeBPartialManifest.hasUsableNumericObservation).toBe(true);
    expect(modeBPartialManifest.usableNumericObservationCount).toBe(1);
    expect(modeBPartialManifest.acceptedDiagnostics).toMatchObject({
      acceptedIntervalCount: 2,
      acceptedUsableNumericIntervalCount: 1,
      acceptedMissingIntervalCount: 1,
      partialExpandedRowCount: 2,
      partialExpandedUsableRowCount: 1,
      partialExpandedMissingRowCount: 1,
      partialExpandedUniqueVintageCount: 1,
    });
    expect(modeBPartialManifest.outputCsv.written).toBe(false);
    expect(modeBPartialManifest.outputCsv.rowCount).toBe(0);
    expect(modeBPartialManifest.outputCsv.acceptedObservationCount).toBe(2);

    // M4: Real rmSync failure simulated via ESM loader hook (both catch path & non-catch fail-closed path)
    const fsKeys = Object.keys(await import('node:fs')).filter(
      (k) => k !== 'default' && k !== 'rmSync' && k !== 'renameSync' && /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k),
    );
    const reExports = fsKeys.map((k) => `export const ${k} = realFs.${k};`).join('\n');
    const rmHookPath = path.join(tmpRoot, 'rm-fail-hook.mjs');
    const rmRegPath = path.join(tmpRoot, 'rm-fail-reg.mjs');
    writeFileSync(
      rmHookPath,
      `export async function load(url, context, nextLoad) {
        if (url === 'node:fs') {
          return {
            format: 'module',
            shortCircuit: true,
            source: \`
              const realFs = process.getBuiltinModule('node:fs');
              ${reExports}
              export function rmSync(target, opts) {
                if (typeof target === 'string' && target.endsWith('PAYEMS_vintages.csv')) {
                  throw new Error('Simulated EACCES removing stale CSV');
                }
                return realFs.rmSync(target, opts);
              }
              export function renameSync(src, dest) {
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
      rmRegPath,
      `import { register } from 'node:module';
      register(${JSON.stringify(pathToFileURL(rmHookPath).href)});\n`,
      'utf8',
    );

    const rmErrCatchDir = path.join(tmpRoot, 's4738_rm_err_catch');
    mkdirSync(rmErrCatchDir, { recursive: true });
    writeFileSync(path.join(rmErrCatchDir, 'PAYEMS_vintages.csv'), 'locked stale\n', 'utf8');
    mockHandler = (_, res) => {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error_message: 'Page 0 error with locked stale CSV' }));
    };
    const rmErrCatchRes = await runNodeAsync(
      FETCH_SCRIPT,
      [
        '--series', 'PAYEMS',
        '--observation-start', '2025-02-01',
        '--observation-end', '2025-02-01',
        '--realtime-start', '2025-03-01',
        '--realtime-end', '2025-04-01',
        '--env-file', envFile,
        '--output-dir', rmErrCatchDir,
        '--api-base-url', mockOrigin,
        '--allow-loopback-test-url',
      ],
      {},
      ['--import', pathToFileURL(rmRegPath).href],
    );
    expect(rmErrCatchRes.status).toBe(1);
    expect(rmErrCatchRes.stderr).toContain('Simulated EACCES removing stale CSV');
    const rmErrCatchManifest = JSON.parse(readFileSync(path.join(rmErrCatchDir, 'PAYEMS_retrieval_manifest.json'), 'utf8'));
    expect(rmErrCatchManifest.status).toBe('FAILED_FETCH_ERROR');
    expect(rmErrCatchManifest.outputCsv.staleCsvCleanupErrors).toHaveLength(1);
    expect(rmErrCatchManifest.outputCsv.staleCsvCleanupErrors[0]).toContain('Simulated EACCES');
    expect(rmErrCatchManifest.warnings.map((w: { code: string }) => w.code)).toContain('STALE_CSV_CLEANUP_FAILED');

    const rmErrNonCatchDir = path.join(tmpRoot, 's4738_rm_err_noncatch');
    mkdirSync(rmErrNonCatchDir, { recursive: true });
    writeFileSync(path.join(rmErrNonCatchDir, 'PAYEMS_vintages.csv'), 'locked stale noncatch\n', 'utf8');
    mockHandler = (_, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ count: 1, observations: [{ realtime_start: '2025-03-07', date: '2025-02-01', value: '100' }] }));
    };
    const rmErrNonCatchRes = await runNodeAsync(
      FETCH_SCRIPT,
      [
        '--series', 'PAYEMS',
        '--observation-start', '2025-02-01',
        '--observation-end', '2025-02-01',
        '--realtime-start', '2025-03-01',
        '--realtime-end', '2025-04-01',
        '--env-file', envFile,
        '--output-dir', rmErrNonCatchDir,
        '--api-base-url', mockOrigin,
        '--allow-loopback-test-url',
      ],
      {},
      ['--import', pathToFileURL(rmRegPath).href],
    );
    expect(rmErrNonCatchRes.status).toBe(1);
    expect(rmErrNonCatchRes.stderr).toContain('Simulated EACCES removing stale CSV');
    const rmErrNonCatchManifest = JSON.parse(readFileSync(path.join(rmErrNonCatchDir, 'PAYEMS_retrieval_manifest.json'), 'utf8'));
    expect(rmErrNonCatchManifest.status).toBe('FAILED_STALE_CSV_CLEANUP');
    expect(rmErrNonCatchManifest.outputCsv.staleCsvCleanupErrors).toHaveLength(1);
    expect(rmErrNonCatchManifest.warnings.map((w: { code: string }) => w.code)).toContain('STALE_CSV_CLEANUP_FAILED');

    // L1: Manifest write failure after CSV write MUST roll back (delete) the newly written CSV
    const manifestFailHookPath = path.join(tmpRoot, 'manifest-write-fail-hook.mjs');
    const manifestFailRegPath = path.join(tmpRoot, 'manifest-write-fail-reg.mjs');
    writeFileSync(
      manifestFailHookPath,
      `export async function load(url, context, nextLoad) {
        if (url === 'node:fs') {
          return {
            format: 'module',
            shortCircuit: true,
            source: \`
              const realFs = process.getBuiltinModule('node:fs');
              ${reExports}
              export function rmSync(target, opts) {
                return realFs.rmSync(target, opts);
              }
              export function renameSync(src, dest) {
                if (typeof dest === 'string' && dest.endsWith('PAYEMS_retrieval_manifest.json')) {
                  throw new Error('Simulated ENOSPC writing manifest');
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
      manifestFailRegPath,
      `import { register } from 'node:module';
      register(${JSON.stringify(pathToFileURL(manifestFailHookPath).href)});\n`,
      'utf8',
    );
    const l1Dir = path.join(tmpRoot, 's4738_l1_rollback');
    mockHandler = (_, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ count: 1, observations: [{ realtime_start: '2025-03-07', realtime_end: '9999-12-31', date: '2025-02-01', value: '1270.0' }] }));
    };
    const l1Res = await runNodeAsync(
      FETCH_SCRIPT,
      [
        '--series', 'PAYEMS',
        '--observation-start', '2025-02-01',
        '--observation-end', '2025-02-01',
        '--realtime-start', '2025-03-01',
        '--realtime-end', '2025-04-01',
        '--env-file', envFile,
        '--output-dir', l1Dir,
        '--api-base-url', mockOrigin,
        '--allow-loopback-test-url',
      ],
      {},
      ['--import', pathToFileURL(manifestFailRegPath).href],
    );
    expect(l1Res.status).toBe(1);
    expect(l1Res.stderr).toContain('Rolled back newly written CSV');
    expect(existsSync(path.join(l1Dir, 'PAYEMS_vintages.csv'))).toBe(false);

    // L2: Secret spanning the 240-char truncation boundary MUST be redacted BEFORE slicing
    const padding = 'x'.repeat(230 - 'HTTP 400 from FRED/ALFRED API: '.length);
    mockHandler = (_, res) => {
      res.writeHead(400, { 'Content-Type': 'text/plain' });
      res.end(`${padding}${truncSecret}_trailing`);
    };
    const l2Dir = path.join(tmpRoot, 's4738_l2_trunc');
    const l2Res = await runNodeAsync(FETCH_SCRIPT, [
      '--series', 'PAYEMS',
      '--observation-start', '2025-02-01',
      '--observation-end', '2025-02-01',
      '--realtime-start', '2025-03-01',
      '--realtime-end', '2025-04-01',
      '--max-retries', '0',
      '--env-file', envFile,
      '--output-dir', l2Dir,
      '--api-base-url', mockOrigin,
      '--allow-loopback-test-url',
    ]);
    expect(l2Res.status).toBe(1);
    const l2ManifestText = readFileSync(path.join(l2Dir, 'PAYEMS_retrieval_manifest.json'), 'utf8');
    expect(l2Res.stderr).not.toContain(truncSecret.slice(0, 12));
    expect(l2ManifestText).not.toContain(truncSecret.slice(0, 12));
    expect(l2Res.stderr).toContain('[REDACTED]');

    // L4: Observation dates outside [--observation-start, --observation-end] are rejected
    mockHandler = (_, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          count: 3,
          observations: [
            { realtime_start: '2025-03-07', realtime_end: '9999-12-31', date: '2025-01-31', value: '100' }, // before obsStart
            { realtime_start: '2025-03-07', realtime_end: '9999-12-31', date: '2025-02-01', value: '101' }, // valid
            { realtime_start: '2025-03-07', realtime_end: '9999-12-31', date: '2025-03-01', value: '102' }, // after obsEnd
          ],
        }),
      );
    };
    const l4Dir = path.join(tmpRoot, 's4738_l4_obs_bounds');
    const l4Res = await runNodeAsync(FETCH_SCRIPT, [
      '--series', 'PAYEMS',
      '--observation-start', '2025-02-01',
      '--observation-end', '2025-02-28',
      '--realtime-start', '2025-03-01',
      '--realtime-end', '2025-04-01',
      '--env-file', envFile,
      '--output-dir', l4Dir,
      '--api-base-url', mockOrigin,
      '--allow-loopback-test-url',
    ]);
    expect(l4Res.status).toBe(1);
    const l4Manifest = JSON.parse(readFileSync(path.join(l4Dir, 'PAYEMS_retrieval_manifest.json'), 'utf8'));
    expect(l4Manifest.outputCsv.rejectionCountsByCode).toEqual({
      OUT_OF_RANGE_OBSERVATION_DATE: 2,
    });

    // L5: HTTP 301/307/308 redirects & HTTP 401/403/404/422 errors never retry
    for (const statusCode of [301, 307, 308, 401, 403, 404, 422]) {
      let countCalls = 0;
      mockHandler = (_, res) => {
        countCalls += 1;
        if (statusCode >= 300 && statusCode < 400) {
          res.writeHead(statusCode, { Location: `${mockOrigin}/elsewhere` });
          res.end();
        } else {
          res.writeHead(statusCode, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error_message: 'HTTP 500 ECONNRESET timed out' }));
        }
      };
      const res = await runNodeAsync(FETCH_SCRIPT, [
        '--series', 'PAYEMS',
        '--observation-start', '2025-02-01',
        '--observation-end', '2025-02-01',
        '--realtime-start', '2025-03-01',
        '--realtime-end', '2025-04-01',
        '--max-retries', '2',
        '--retry-base-delay-ms', '0',
        '--env-file', envFile,
        '--output-dir', path.join(tmpRoot, `s4738_l5_${statusCode}`),
        '--api-base-url', mockOrigin,
        '--allow-loopback-test-url',
      ]);
      expect(res.status, `Expected exit 1 for HTTP ${statusCode}`).toBe(1);
      expect(countCalls, `Expected 1 call (no retry) for HTTP ${statusCode}`).toBe(1);
      if (statusCode >= 300 && statusCode < 400) {
        expect(res.stderr).toMatch(/Refused HTTP redirect/i);
      }
    }
  }, 20_000);

  it('covers Step 4.7.3.10 M2/L2/L5/legacyAliasNote regressions (disjoint-only mid-run failure, active CSV removal on alt-mode rmSync error, fetch cause classification)', async () => {
    const envFile = path.join(tmpRoot, 'fred-47310.env');
    writeFileSync(envFile, 'FRED_API_KEY=SYNTH_47310_KEY\n', 'utf8');

    // M2: Mode A page 0 contains ONLY a disjoint out-of-range realtime interval; page 1 throws HTTP 500
    mockHandler = (_, res, url) => {
      const offset = Number(url.searchParams.get('offset'));
      if (offset === 0) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            count: 2,
            observations: [
              { realtime_start: '2020-01-01', realtime_end: '2020-01-02', date: '2025-02-01', value: '999.0' },
            ],
          }),
        );
        return;
      }
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error_message: 'Page 1 synthetic HTTP 500' }));
    };
    const m2DisjointDir = path.join(tmpRoot, 's47310_m2_disjoint_midrun');
    const m2Res = await runNodeAsync(FETCH_SCRIPT, [
      '--series', 'PAYEMS',
      '--observation-start', '2025-02-01',
      '--observation-end', '2025-02-28',
      '--realtime-start', '2025-03-01',
      '--realtime-end', '2025-04-01',
      '--limit', '1',
      '--max-retries', '0',
      '--page-delay-ms', '0',
      '--env-file', envFile,
      '--output-dir', m2DisjointDir,
      '--api-base-url', mockOrigin,
      '--allow-loopback-test-url',
    ]);
    expect(m2Res.status).toBe(1);
    const m2Manifest = JSON.parse(readFileSync(path.join(m2DisjointDir, 'PAYEMS_retrieval_manifest.json'), 'utf8'));
    expect(m2Manifest.status).toBe('FAILED_FETCH_ERROR');
    expect(m2Manifest.isEmptyDataset).toBe(true);
    expect(m2Manifest.allValuesMissing).toBe(false);
    expect(m2Manifest.hasUsableNumericObservation).toBe(false);
    expect(m2Manifest.usableNumericObservationCount).toBe(0);
    expect(m2Manifest.acceptedDiagnostics).toMatchObject({
      rawReceivedObservationCount: 1,
      validInRangeIntervalCount: 0,
      deduplicatedIntervalCount: 0,
      acceptedIntervalCount: 0,
      acceptedUsableNumericIntervalCount: 0,
      acceptedMissingIntervalCount: 0,
    });
    expect(m2Manifest.outputCsv.rawReceivedObservationCount).toBe(1);
    expect(m2Manifest.outputCsv.acceptedObservationCount).toBe(0);
    expect(m2Manifest.outputCsv.rejectedObservationCount).toBe(1);
    expect(m2Manifest.outputCsv.rejectionCountsByCode).toEqual({
      OUT_OF_RANGE_REALTIME_INTERVAL: 1,
    });

    // L2: Non-catch alternate-mode rmSync failure with shouldWriteCsv=true MUST also remove pre-existing active CSV
    const fsKeys = Object.keys(await import('node:fs')).filter(
      (k) => k !== 'default' && k !== 'rmSync' && /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k),
    );
    const reExports = fsKeys.map((k) => `export const ${k} = realFs.${k};`).join('\n');
    const altRmHookPath = path.join(tmpRoot, 'alt-rm-fail-hook.mjs');
    const altRmRegPath = path.join(tmpRoot, 'alt-rm-fail-reg.mjs');
    writeFileSync(
      altRmHookPath,
      `export async function load(url, context, nextLoad) {
        if (url === 'node:fs') {
          return {
            format: 'module',
            shortCircuit: true,
            source: \`
              const realFs = process.getBuiltinModule('node:fs');
              ${reExports}
              export function rmSync(target, opts) {
                if (typeof target === 'string' && target.endsWith('PAYEMS_point_in_time_snapshots.csv')) {
                  throw new Error('Simulated EACCES removing alternate Mode B CSV');
                }
                return realFs.rmSync(target, opts);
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
      altRmRegPath,
      `import { register } from 'node:module';
      register(${JSON.stringify(pathToFileURL(altRmHookPath).href)});\n`,
      'utf8',
    );
    const l2AltDir = path.join(tmpRoot, 's47310_l2_alt_rm');
    mkdirSync(l2AltDir, { recursive: true });
    writeFileSync(path.join(l2AltDir, 'PAYEMS_vintages.csv'), 'prior active mode A\n', 'utf8');
    writeFileSync(path.join(l2AltDir, 'PAYEMS_point_in_time_snapshots.csv'), 'locked mode B\n', 'utf8');
    mockHandler = (_, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          count: 1,
          observations: [
            { realtime_start: '2025-03-07', realtime_end: '9999-12-31', date: '2025-02-01', value: '1270.0' },
          ],
        }),
      );
    };
    const l2AltRes = await runNodeAsync(
      FETCH_SCRIPT,
      [
        '--series', 'PAYEMS',
        '--observation-start', '2025-02-01',
        '--observation-end', '2025-02-01',
        '--realtime-start', '2025-03-01',
        '--realtime-end', '2025-04-01',
        '--env-file', envFile,
        '--output-dir', l2AltDir,
        '--api-base-url', mockOrigin,
        '--allow-loopback-test-url',
      ],
      {},
      ['--import', pathToFileURL(altRmRegPath).href],
    );
    expect(l2AltRes.status).toBe(1);
    expect(existsSync(path.join(l2AltDir, 'PAYEMS_vintages.csv'))).toBe(false);
    expect(existsSync(path.join(l2AltDir, 'PAYEMS_point_in_time_snapshots.csv'))).toBe(true);
    const l2AltManifest = JSON.parse(readFileSync(path.join(l2AltDir, 'PAYEMS_retrieval_manifest.json'), 'utf8'));
    expect(l2AltManifest.status).toBe('FAILED_STALE_CSV_CLEANUP');
    expect(l2AltManifest.outputCsv.written).toBe(false);
    expect(l2AltManifest.outputCsv.staleCsvRemovedFiles).toContain('PAYEMS_vintages.csv');
    expect(l2AltManifest.outputCsv.staleCsvCleanupErrors).toHaveLength(1);
    expect(l2AltManifest.warnings.map((w: { code: string }) => w.code)).toEqual(
      expect.arrayContaining(['STALE_CSV_CLEANUP_FAILED', 'STALE_CSV_REMOVED']),
    );

    // L5: Structured fetch cause classification (no false positive on message mentioning "redirect", no false negative on UND_ERR_REDIRECT)
    const econnHookPath = path.join(tmpRoot, 'fetch-econn-hook.mjs');
    const econnCounterPath = path.join(tmpRoot, 'econn-calls.txt');
    writeFileSync(
      econnHookPath,
      `import { writeFileSync, readFileSync, existsSync } from 'node:fs';
      const origFetch = globalThis.fetch;
      const counterPath = ${JSON.stringify(econnCounterPath)};
      globalThis.fetch = async (...args) => {
        const prev = existsSync(counterPath) ? Number(readFileSync(counterPath, 'utf8')) : 0;
        const next = prev + 1;
        writeFileSync(counterPath, String(next), 'utf8');
        if (next === 1) {
          const cause = Object.assign(new Error('proxy redirect cache cold'), { code: 'ECONNRESET' });
          throw new TypeError('fetch failed', { cause });
        }
        return origFetch(...args);
      };\n`,
      'utf8',
    );
    mockHandler = (_, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          count: 1,
          observations: [
            { realtime_start: '2025-03-07', realtime_end: '9999-12-31', date: '2025-02-01', value: '1270.0' },
          ],
        }),
      );
    };
    const econnDir = path.join(tmpRoot, 's47310_l5_econn');
    const econnRes = await runNodeAsync(
      FETCH_SCRIPT,
      [
        '--series', 'PAYEMS',
        '--observation-start', '2025-02-01',
        '--observation-end', '2025-02-01',
        '--realtime-start', '2025-03-01',
        '--realtime-end', '2025-04-01',
        '--max-retries', '2',
        '--retry-base-delay-ms', '0',
        '--env-file', envFile,
        '--output-dir', econnDir,
        '--api-base-url', mockOrigin,
        '--allow-loopback-test-url',
      ],
      {},
      ['--import', pathToFileURL(econnHookPath).href],
    );
    expect(econnRes.status, econnRes.stderr).toBe(0);
    expect(Number(readFileSync(econnCounterPath, 'utf8'))).toBe(2);
    const econnManifest = JSON.parse(readFileSync(path.join(econnDir, 'PAYEMS_retrieval_manifest.json'), 'utf8'));
    expect(econnManifest.snapshotDiagnostics.legacyAliasNote).toMatch(/legacy compatibility aliases/i);

    const redirHookPath = path.join(tmpRoot, 'fetch-redir-hook.mjs');
    const redirCounterPath = path.join(tmpRoot, 'redir-calls.txt');
    writeFileSync(
      redirHookPath,
      `import { writeFileSync, readFileSync, existsSync } from 'node:fs';
      const counterPath = ${JSON.stringify(redirCounterPath)};
      globalThis.fetch = async () => {
        const prev = existsSync(counterPath) ? Number(readFileSync(counterPath, 'utf8')) : 0;
        writeFileSync(counterPath, String(prev + 1), 'utf8');
        const cause = Object.assign(new Error('redirect count exceeded'), { code: 'UND_ERR_REDIRECT' });
        throw new TypeError('fetch failed', { cause });
      };\n`,
      'utf8',
    );
    const redirDir = path.join(tmpRoot, 's47310_l5_redir');
    const redirRes = await runNodeAsync(
      FETCH_SCRIPT,
      [
        '--series', 'PAYEMS',
        '--observation-start', '2025-02-01',
        '--observation-end', '2025-02-01',
        '--realtime-start', '2025-03-01',
        '--realtime-end', '2025-04-01',
        '--max-retries', '2',
        '--retry-base-delay-ms', '0',
        '--env-file', envFile,
        '--output-dir', redirDir,
        '--api-base-url', mockOrigin,
        '--allow-loopback-test-url',
      ],
      {},
      ['--import', pathToFileURL(redirHookPath).href],
    );
    expect(redirRes.status).toBe(1);
    expect(Number(readFileSync(redirCounterPath, 'utf8'))).toBe(1);
  }, 20_000);


  it('strictly validates API count and limit fields against null, empty, whitespace, boolean, array, object, and malformed values', async () => {
    const envFile = path.join(tmpRoot, 'fred-strict-count.env');
    writeFileSync(envFile, 'FRED_API_KEY=SYNTH_COUNT_KEY\n', 'utf8');

    const badCounts: unknown[] = [null, '', '   ', ' 1', '1 ', '+1', '01', false, true, [], {}, -1, 1.5, '1e2', 9007199254740992];
    for (let i = 0; i < badCounts.length; i += 1) {
      const badCount = badCounts[i];
      mockHandler = (_, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ count: badCount, observations: [] }));
      };
      const r = await runNodeAsync(FETCH_SCRIPT, [
        '--series', 'ICSA',
        '--observation-start', '2025-01-01',
        '--observation-end', '2025-01-31',
        '--realtime-start', '2025-01-01',
        '--realtime-end', '2025-02-01',
        '--env-file', envFile,
        '--output-dir', path.join(tmpRoot, `alfred_badcount_${i}`),
        '--api-base-url', mockOrigin,
        '--allow-loopback-test-url',
      ]);
      expect(r.status, `Expected exit 1 for count=${JSON.stringify(badCount)}`).toBe(1);
      expect(r.stderr).toMatch(/Invalid API response count/i);
    }

    const badLimits: unknown[] = [0, -1, 1.5, '0', null, '', '   ', false, [], {}];
    for (let i = 0; i < badLimits.length; i += 1) {
      const badLimit = badLimits[i];
      mockHandler = (_, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ count: 0, limit: badLimit, observations: [] }));
      };
      const r = await runNodeAsync(FETCH_SCRIPT, [
        '--series', 'ICSA',
        '--observation-start', '2025-01-01',
        '--observation-end', '2025-01-31',
        '--realtime-start', '2025-01-01',
        '--realtime-end', '2025-02-01',
        '--env-file', envFile,
        '--output-dir', path.join(tmpRoot, `alfred_badlimit_${i}`),
        '--api-base-url', mockOrigin,
        '--allow-loopback-test-url',
      ]);
      expect(r.status, `Expected exit 1 for limit=${JSON.stringify(badLimit)}`).toBe(1);
      expect(r.stderr).toMatch(/Invalid API response limit/i);
    }

    // Valid integer count: 0, stringified "0", and stringified "1"
    mockHandler = (_, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ count: '0', limit: '10', observations: [] }));
    };
    const zeroRes = await runNodeAsync(FETCH_SCRIPT, [
      '--series', 'ICSA',
      '--observation-start', '2025-01-01',
      '--observation-end', '2025-01-31',
      '--realtime-start', '2025-01-01',
      '--realtime-end', '2025-02-01',
      '--env-file', envFile,
      '--output-dir', path.join(tmpRoot, 'alfred_count_zero'),
      '--api-base-url', mockOrigin,
      '--allow-loopback-test-url',
    ]);
    expect(zeroRes.status, zeroRes.stderr).toBe(0);

    mockHandler = (_, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          count: '1',
          observations: [{ realtime_start: '2025-01-16', realtime_end: '9999-12-31', date: '2025-01-11', value: '210000' }],
        }),
      );
    };
    const strCountRes = await runNodeAsync(FETCH_SCRIPT, [
      '--series', 'ICSA',
      '--observation-start', '2025-01-01',
      '--observation-end', '2025-01-31',
      '--realtime-start', '2025-01-01',
      '--realtime-end', '2025-02-01',
      '--env-file', envFile,
      '--output-dir', path.join(tmpRoot, 'alfred_count_str'),
      '--api-base-url', mockOrigin,
      '--allow-loopback-test-url',
    ]);
    expect(strCountRes.status, strCountRes.stderr).toBe(0);
    const strCountManifest = JSON.parse(readFileSync(path.join(tmpRoot, 'alfred_count_str', 'ICSA_retrieval_manifest.json'), 'utf8'));
    expect(strCountManifest.pagination.reportedTotalCount).toBe(1);
    expect(strCountManifest.outputCsv.rowCount).toBe(1);
  }, 15_000);

  it('fails safely when FRED_API_KEY is missing and ignores VITE_FRED_API_KEY', () => {
    const envFile = path.join(tmpRoot, 'fred-missing.env');
    writeFileSync(envFile, 'VITE_FRED_API_KEY=NEVER_USE_THIS_KEY\n', 'utf8');

    const res = runNode(
      FETCH_SCRIPT,
      [
        '--series', 'CPIAUCSL',
        '--observation-start', '2025-01-01',
        '--observation-end', '2025-02-01',
        '--realtime-start', '2025-02-01',
        '--realtime-end', '2025-03-01',
        '--env-file', envFile,
        '--output-dir', path.join(tmpRoot, 'alfred_nokey'),
        '--api-base-url', mockOrigin,
        '--allow-loopback-test-url',
      ],
      { VITE_FRED_API_KEY: 'ENV_VITE_KEY_MUST_BE_IGNORED' },
    );

    expect(res.status).toBe(1);
    expect(res.stderr).toMatch(/FRED_API_KEY is not configured/);
    expect(res.stderr).not.toContain('NEVER_USE_THIS_KEY');
    expect(res.stderr).not.toContain('ENV_VITE_KEY_MUST_BE_IGNORED');
  });

  it('handles HTTP 429 rate-limit retry and redacts leaked credentials in error bodies', async () => {
    const secretKey = 'SECRET_LEAK_TEST_987654321';
    const envFile = path.join(tmpRoot, 'fred-429.env');
    writeFileSync(envFile, `FRED_API_KEY="${secretKey}"\n`, 'utf8');

    let calls = 0;
    mockHandler = (_, res) => {
      calls += 1;
      if (calls === 1) {
        res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '0' });
        res.end(JSON.stringify({ error_message: `Rate limit for api_key=${secretKey}` }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          count: 1,
          observations: [{ realtime_start: '2025-03-01', realtime_end: '2025-03-01', date: '2025-02-01', value: '300.1' }],
        }),
      );
    };

    const outDir = path.join(tmpRoot, 'alfred_429_ok');
    const okRes = await runNodeAsync(FETCH_SCRIPT, [
      '--series', 'CPIAUCSL',
      '--observation-start', '2025-02-01',
      '--observation-end', '2025-02-01',
      '--realtime-start', '2025-03-01',
      '--realtime-end', '2025-03-01',
      '--max-retries', '2',
      '--retry-base-delay-ms', '10',
      '--env-file', envFile,
      '--output-dir', outDir,
      '--api-base-url', mockOrigin,
      '--allow-loopback-test-url',
    ]);
    expect(okRes.status, okRes.stderr).toBe(0);
    expect(calls).toBe(2);
    const manifest = JSON.parse(readFileSync(path.join(outDir, 'CPIAUCSL_retrieval_manifest.json'), 'utf8'));
    expect(manifest.pagination.totalRetries).toBe(1);
    expect(manifest.status).toBe('COMPLETED_WITH_WARNINGS');
    expect(manifest.firstReleaseDatingVerified).toBe(false);
    expect(manifest.safeForAutomaticFirstReleaseNormalization).toBe(false);
    expect(manifest.intradayPublicationTimingVerified).toBe(false);

    // Now test hard 400 error echoing the secret key -> must fail & redact!
    mockHandler = (_, res) => {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error_code: 400, error_message: `Bad key ${secretKey} at ?api_key=${secretKey}` }));
    };
    const errRes = await runNodeAsync(FETCH_SCRIPT, [
      '--series', 'CPILFESL',
      '--observation-start', '2025-02-01',
      '--observation-end', '2025-02-01',
      '--realtime-start', '2025-03-01',
      '--realtime-end', '2025-03-01',
      '--max-retries', '0',
      '--env-file', envFile,
      '--output-dir', path.join(tmpRoot, 'alfred_400_err'),
      '--api-base-url', mockOrigin,
      '--allow-loopback-test-url',
    ]);
    expect(errRes.status).toBe(1);
    expect(errRes.stderr).toContain('[REDACTED]');
    expect(errRes.stderr).not.toContain(secretKey);
    expect(errRes.stdout).not.toContain(secretKey);
  });

  it('rejects malformed/incomplete API responses, timeouts, and out-of-workspace outputs', async () => {
    const envFile = path.join(tmpRoot, 'fred-err.env');
    writeFileSync(envFile, 'FRED_API_KEY=TEST_KEY_FOR_ERRORS_ONLY\n', 'utf8');

    // Timeout
    mockHandler = () => {
      // Intentionally never respond
    };
    const timeoutRes = await runNodeAsync(FETCH_SCRIPT, [
      '--series', 'ICSA',
      '--observation-start', '2025-01-01',
      '--observation-end', '2025-01-31',
      '--realtime-start', '2025-01-01',
      '--realtime-end', '2025-02-01',
      '--timeout-ms', '150',
      '--max-retries', '0',
      '--env-file', envFile,
      '--output-dir', path.join(tmpRoot, 'alfred_timeout'),
      '--api-base-url', mockOrigin,
      '--allow-loopback-test-url',
    ]);
    expect(timeoutRes.status).toBe(1);
    expect(timeoutRes.stderr).toMatch(/timed out/i);

    // Invalid JSON
    mockHandler = (_, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{not-json');
    };
    const badJsonRes = await runNodeAsync(FETCH_SCRIPT, [
      '--series', 'ICSA',
      '--observation-start', '2025-01-01',
      '--observation-end', '2025-01-31',
      '--realtime-start', '2025-01-01',
      '--realtime-end', '2025-02-01',
      '--env-file', envFile,
      '--output-dir', path.join(tmpRoot, 'alfred_badjson'),
      '--api-base-url', mockOrigin,
      '--allow-loopback-test-url',
    ]);
    expect(badJsonRes.status).toBe(1);
    expect(badJsonRes.stderr).toMatch(/Invalid JSON/i);

    // Incomplete pagination (count=5, returns 0 rows)
    mockHandler = (_, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ count: 5, observations: [] }));
    };
    const stallRes = await runNodeAsync(FETCH_SCRIPT, [
      '--series', 'ICSA',
      '--observation-start', '2025-01-01',
      '--observation-end', '2025-01-31',
      '--realtime-start', '2025-01-01',
      '--realtime-end', '2025-02-01',
      '--env-file', envFile,
      '--output-dir', path.join(tmpRoot, 'alfred_stall'),
      '--api-base-url', mockOrigin,
      '--allow-loopback-test-url',
    ]);
    expect(stallRes.status).toBe(1);
    expect(stallRes.stderr).toMatch(/Incomplete API pagination/i);

    // Output outside local-backtest-data/ rejected
    const escapeRes = runNode(FETCH_SCRIPT, [
      '--series', 'PAYEMS',
      '--observation-start', '2025-01-01',
      '--observation-end', '2025-01-31',
      '--realtime-start', '2025-01-01',
      '--realtime-end', '2025-02-01',
      '--env-file', envFile,
      '--output-dir', path.join(tmpExternal, 'escape'),
      '--api-base-url', mockOrigin,
      '--allow-loopback-test-url',
    ]);
    expect(escapeRes.status).toBe(1);
    expect(escapeRes.stderr).toMatch(/must reside inside/i);
  });

  it('converts HistData ZIP (deflate) with fixed UTC-5 no DST, preserves gaps, verifies SHA-256, and feeds parse-fx-local.mjs', () => {
    // Winter (2025-03-07 08:29 EST = 13:29Z) AND summer (2025-07-04 08:29 EST = 13:29Z, NO DST!)
    const histCsvText = [
      '20250307 082900;1.08400;1.08460;1.08390;1.08450;0',
      '20250307 083000;1.08455;1.08520;1.08450;1.08510;0',
      // Gap: 08:31, 08:32, 08:33 missing (3 missing minutes)
      '20250307 083400;1.08550;1.08580;1.08540;1.08560;0',
      '20250704 082900;1.17000;1.17050;1.16990;1.17020;0',
      '',
    ].join('\n');

    const zipBuf = buildZip([
      { name: 'README.txt', content: 'HistData synthetic note' },
      { name: 'DAT_ASCII_EURUSD_M1_SYNTH.csv', content: histCsvText, deflate: true },
    ]);
    const zipPath = path.join(tmpRoot, 'hist_eurusd.zip');
    writeFileSync(zipPath, zipBuf);
    const origZipSha = sha256(zipBuf);

    const outCsv = path.join(tmpRoot, 'converted', 'eurusd_m1.csv');
    const reportPath = path.join(tmpRoot, 'reports', 'eurusd_conv_report.json');
    const convRes = runNode(CONVERT_SCRIPT, [
      '--input', zipPath,
      '--pair', 'EURUSD',
      '--output-csv', outCsv,
      '--report', reportPath,
      '--download-confirmed-utc', '2025-08-01T00:00:00Z',
      '--confirm-download-timestamp',
    ]);

    expect(convRes.status, convRes.stderr).toBe(0);
    // Original archive untouched
    expect(sha256(readFileSync(zipPath))).toBe(origZipSha);

    const csvText = readFileSync(outCsv, 'utf8');
    const lines = csvText.trimEnd().split('\n');
    expect(lines[0]).toBe('barStartRaw,barEndRaw,open,close,high,low');
    expect(lines).toHaveLength(5); // Header + 4 real rows (NO fabricated gap bars!)
    expect(lines[1]).toBe('2025-03-07T08:29:00,2025-03-07T08:30:00,1.08400,1.08450,1.08460,1.08390');
    expect(lines[4]).toBe('2025-07-04T08:29:00,2025-07-04T08:30:00,1.17000,1.17020,1.17050,1.16990');

    const report = JSON.parse(readFileSync(reportPath, 'utf8'));
    expect(report.status).toBe('CONVERTED_CLEAN');
    expect(report.inputFile.sha256).toBe(origZipSha);
    expect(report.inputFile.extractedEntries).toHaveLength(1);
    expect(report.inputFile.extractedEntries[0].sha256).toBe(sha256(Buffer.from(histCsvText, 'utf8')));
    expect(report.outputCsv.sha256).toBe(sha256(readFileSync(outCsv)));
    expect(report.timezone).toMatchObject({ source: 'EST_FIXED_NO_DST', utcOffsetHours: -5, dstApplied: false, outputCsvBarDurationMs: 60000 });
    expect(report.coverage.firstBarStartUtc).toBe('2025-03-07T13:29:00Z');
    // Summer 2025-07-04 08:29 EST + 5h = 13:29Z (NOT 12:29Z EDT!)
    expect(report.coverage.lastBarEndUtc).toBe('2025-07-04T13:30:00Z');
    expect(report.counts.acceptedRows).toBe(4);
    expect(report.counts.rejectedRows).toBe(0);
    expect(report.counts.missingMinuteGaps).toBe(2); // 08:30->08:34 (3m) + Mar->Jul
    expect(report.sampleMissingGaps[0]).toMatchObject({
      fromBarEndRaw: '2025-03-07T08:31:00',
      toBarStartRaw: '2025-03-07T08:34:00',
      missingMinutes: 3,
    });
    expect(report.integrityFlags).toEqual({
      networkAccessUsed: false,
      missingCandlesFabricated: false,
      dstAdjustmentApplied: false,
      originalInputModified: false,
    });

    // Feed converted CSV straight into existing approved parse-fx-local.mjs wrapper
    const anchorsPath = path.join(tmpRoot, 'hist_anchors.json');
    writeFileSync(
      anchorsPath,
      JSON.stringify([
        {
          releaseId: 'usd-nfp__2025-02',
          indicatorId: 'usd-nfp',
          anchorTimestampUtc: '2025-03-07T13:30:00Z',
          anchorSource: 'source_published',
        },
        {
          releaseId: 'usd-nfp__2025-06',
          indicatorId: 'usd-nfp',
          anchorTimestampUtc: '2025-07-04T13:30:00Z',
          anchorSource: 'source_published',
        },
      ]),
      'utf8',
    );
    const fxOut = path.join(tmpRoot, 'eurusd_norm.json');
    const fxRes = runNode(PARSE_FX_SCRIPT, [
      '--input', outCsv,
      '--source', 'histdata',
      '--pair', 'EURUSD',
      '--source-name', 'HistData Synthetic Test',
      '--source-url', 'https://www.histdata.com/',
      '--anchors', anchorsPath,
      '--download-confirmed-utc', '2025-08-01T00:00:00Z',
      '--confirm-download-timestamp',
      '--evaluation-as-of', '2025-09-01T00:00:00Z',
      '--output', fxOut,
    ]);
    expect(fxRes.status, fxRes.stderr).toBe(0);
    const fxDoc = JSON.parse(readFileSync(fxOut, 'utf8'));
    expect(fxDoc.snapshots[0].priceAtRelease).toBe(1.0845);
    expect(fxDoc.snapshots[1].priceAtRelease).toBe(1.1702);
    expect(fxDoc.sidecarEntries[0].releaseTimePrice_P_rel).toBe(1.08455);
    expect(fxDoc.sidecarEntries[0].releaseTimePriceKind).toBe('bar_open_proxy');
  });

  it('rejects malformed rows, duplicates, invalid OHLC relationships, non-minute timestamps, and reports exact line numbers', () => {
    const dirtyCsv = [
      '20250307 082900;1.08400;1.08460;1.08390;1.08450;0', // 1: valid
      '20250307 082900;1.08400;1.08460;1.08390;1.08450;0', // 2: duplicate exact
      '20250307 082900;1.08410;1.08460;1.08390;1.08450;0', // 3: duplicate conflict
      '20250307 083000;1.08400;1.08300;1.08450;1.08420;0', // 4: high < low
      '20250307 083100;1.08500;1.08480;1.08400;1.08420;0', // 5: high < open
      '20250307 083200;1.08400;1.08480;1.08430;1.08450;0', // 6: low > open
      '20250229 083300;1.08400;1.08460;1.08390;1.08450;0', // 7: invalid calendar date
      '20250307 083415;1.08400;1.08460;1.08390;1.08450;0', // 8: non-minute seconds
      '20250307 083500;abc;1.08460;1.08390;1.08450;0',     // 9: invalid price
      '20250307 083600;1.08400;1.08460',                    // 10: bad column count
      '20250307 083700;1.08400;1.08460;1.08390;1.08450;-1',// 11: negative volume
    ].join('\n') + '\n';
    const dirtyPath = path.join(tmpRoot, 'dirty.csv');
    writeFileSync(dirtyPath, dirtyCsv, 'utf8');

    const outCsv = path.join(tmpRoot, 'dirty_out.csv');
    const reportPath = path.join(tmpRoot, 'dirty_report.json');
    const res = runNode(CONVERT_SCRIPT, [
      '--input', dirtyPath,
      '--pair', 'USDJPY',
      '--output-csv', outCsv,
      '--report', reportPath,
      '--download-confirmed-utc', '2025-08-01T00:00:00Z',
      '--confirm-download-timestamp',
    ]);

    expect(res.status).toBe(0);
    const report = JSON.parse(readFileSync(reportPath, 'utf8'));
    expect(report.status).toBe('CONVERTED_WITH_REJECTIONS');
    expect(report.counts.acceptedRows).toBe(1);
    expect(report.counts.rejectedRows).toBe(10);
    expect(report.counts.duplicateRows).toBe(2);
    expect(report.rejections.map((r: { lineNumber: number; code: string }) => [r.lineNumber, r.code])).toEqual([
      [2, 'DUPLICATE_TIMESTAMP'],
      [3, 'DUPLICATE_TIMESTAMP_CONFLICT'],
      [4, 'HIGH_BELOW_LOW'],
      [5, 'HIGH_BELOW_OPEN_OR_CLOSE'],
      [6, 'LOW_ABOVE_OPEN_OR_CLOSE'],
      [7, 'INVALID_CALENDAR_DATE'],
      [8, 'NON_MINUTE_ALIGNED_TIMESTAMP'],
      [9, 'INVALID_OHLC_NUMBER'],
      [10, 'MALFORMED_COLUMN_COUNT'],
      [11, 'INVALID_VOLUME'],
    ]);
  });

  it('rejects zip-slip entries, unconfirmed download timestamps, all-invalid inputs, and out-of-workspace outputs', () => {
    const evilZip = buildZip([{ name: '../escape.csv', content: '20250307 082900;1;2;1;1;0\n' }]);
    const evilZipPath = path.join(tmpRoot, 'evil.zip');
    writeFileSync(evilZipPath, evilZip);
    const slipRes = runNode(CONVERT_SCRIPT, [
      '--input', evilZipPath,
      '--pair', 'EURUSD',
      '--output-csv', path.join(tmpRoot, 'evil_out.csv'),
      '--report', path.join(tmpRoot, 'evil_rep.json'),
      '--download-confirmed-utc', '2025-08-01T00:00:00Z',
      '--confirm-download-timestamp',
    ]);
    expect(slipRes.status).toBe(1);
    expect(slipRes.stderr).toMatch(/Unsafe ZIP entry path/i);

    const noConfirmRes = runNode(CONVERT_SCRIPT, [
      '--input', evilZipPath,
      '--pair', 'EURUSD',
      '--output-csv', path.join(tmpRoot, 'nc_out.csv'),
      '--report', path.join(tmpRoot, 'nc_rep.json'),
      '--download-confirmed-utc', '2025-08-01T00:00:00Z',
    ]);
    expect(noConfirmRes.status).toBe(1);
    expect(noConfirmRes.stderr).toMatch(/--confirm-download-timestamp/);

    const allBadPath = path.join(tmpRoot, 'all_bad.csv');
    writeFileSync(allBadPath, 'bad;row\n', 'utf8');
    const allBadOut = path.join(tmpRoot, 'all_bad_out.csv');
    const allBadRep = path.join(tmpRoot, 'all_bad_rep.json');
    const allBadRes = runNode(CONVERT_SCRIPT, [
      '--input', allBadPath,
      '--pair', 'EURUSD',
      '--output-csv', allBadOut,
      '--report', allBadRep,
      '--download-confirmed-utc', '2025-08-01T00:00:00Z',
      '--confirm-download-timestamp',
    ]);
    expect(allBadRes.status).toBe(1);
    expect(existsSync(allBadOut)).toBe(false);
    expect(JSON.parse(readFileSync(allBadRep, 'utf8')).status).toBe('FAILED_NO_VALID_BARS');

    const escRes = runNode(CONVERT_SCRIPT, [
      '--input', allBadPath,
      '--pair', 'EURUSD',
      '--output-csv', path.join(tmpExternal, 'out.csv'),
      '--report', path.join(tmpRoot, 'esc_rep.json'),
      '--download-confirmed-utc', '2025-08-01T00:00:00Z',
      '--confirm-download-timestamp',
    ]);
    expect(escRes.status).toBe(1);
    expect(escRes.stderr).toMatch(/must reside inside/i);
  });

  it('preserves gitignore isolation for raw outputs, .env, archives, and allows new tool scripts & test', () => {
    tmpGit = mkdtempSync(path.join(os.tmpdir(), 'acq-gitiso-'));
    mkdirSync(path.join(tmpGit, 'local-backtest-data'), { recursive: true });
    writeFileSync(
      path.join(tmpGit, 'local-backtest-data', '.gitignore'),
      readFileSync(path.join(LOCAL_ROOT, '.gitignore'), 'utf8'),
      'utf8',
    );
    execFileSync('git', ['init', '-q'], { cwd: tmpGit });

    const mustIgnore = [
      'local-backtest-data/.env',
      'local-backtest-data/raw/alfred/PAYEMS_vintages.csv',
      'local-backtest-data/raw/alfred/PAYEMS_point_in_time_snapshots.csv',
      'local-backtest-data/raw/alfred/PAYEMS_page_000000.raw.json',
      'local-backtest-data/raw/alfred/PAYEMS_retrieval_manifest.json',
      'local-backtest-data/raw/fx/histdata/DAT_ASCII_EURUSD_M1_202503.zip',
      'local-backtest-data/raw/fx/histdata/converted/eurusd_m1.csv',
      'local-backtest-data/reports/eurusd_conv_report.json',
    ];
    for (const rel of mustIgnore) {
      const r = spawnSync('git', ['check-ignore', '-q', rel], { cwd: tmpGit });
      expect(r.status, `Expected ignored: ${rel}`).toBe(0);
    }

    const mustAllow = [
      'local-backtest-data/scripts/fetch-alfred-local.mjs',
      'local-backtest-data/scripts/convert-histdata-local.mjs',
      'local-backtest-data/tests/acquisitionTools.test.ts',
    ];
    for (const rel of mustAllow) {
      const r = spawnSync('git', ['check-ignore', '-q', rel], { cwd: tmpGit });
      expect(r.status, `Expected allowed: ${rel}`).toBe(1);
    }
  });

  it('Step 4.7.3.12: blocks symlink escapes, avoids retrying unknown cause.code on TypeError fetch failed, and includes acceptedDiagnostics/rawReceivedObservationCount in FAILED_STALE_CSV_CLEANUP manifests', async () => {
    const { symlinkSync } = await import('node:fs');
    const localDataDir = path.join(LOCAL_ROOT, 'raw');
    const envFile = path.join(LOCAL_ROOT, '.env');
    const symlinkTmp = mkdtempSync(path.join(os.tmpdir(), 's47312-ext-'));
    const linkName = `s47312_esc_link_${process.pid}`;
    const linkPath = path.join(localDataDir, linkName);
    const createdRawDir = !existsSync(localDataDir);
    const createdEnvFile = !existsSync(envFile);
    let mockServer: ReturnType<typeof import('node:http').createServer> | null = null;
    try {
      mkdirSync(localDataDir, { recursive: true });
      if (createdEnvFile) {
        writeFileSync(envFile, 'FRED_API_KEY=SYNTHETIC_S47312_TEST_KEY\n', 'utf8');
      }

      // Existing symlink escaping local-backtest-data/
      symlinkSync(symlinkTmp, linkPath);
      const escRes = runNode(FETCH_SCRIPT, [
        '--series', 'PAYEMS',
        '--observation-start', '2025-02-01',
        '--observation-end', '2025-02-01',
        '--realtime-start', '2025-03-01',
        '--realtime-end', '2025-04-01',
        '--env-file', envFile,
        '--output-dir', path.join(linkPath, 'nested'),
      ]);
      expect(escRes.status).toBe(1);
      expect(escRes.stderr).toMatch(/escapes.*via symlink/i);
      rmSync(linkPath, { force: true });

      // Dangling symlink pointing outside local-backtest-data/
      symlinkSync(path.join(symlinkTmp, 'does_not_exist'), linkPath);
      const danglingRes = runNode(FETCH_SCRIPT, [
        '--series', 'PAYEMS',
        '--observation-start', '2025-02-01',
        '--observation-end', '2025-02-01',
        '--realtime-start', '2025-03-01',
        '--realtime-end', '2025-04-01',
        '--env-file', envFile,
        '--output-dir', path.join(linkPath, 'sub'),
      ]);
      expect(danglingRes.status).toBe(1);
      expect(danglingRes.stderr).toMatch(/escapes.*via symlink/i);
      rmSync(linkPath, { force: true });

      // Bare TypeError('fetch failed') with unknown non-retryable cause.code must NOT retry
      const unknownHookPath = path.join(symlinkTmp, 'unknown-cause-hook.mjs');
      const unknownCounterPath = path.join(symlinkTmp, 'unknown-calls.txt');
      writeFileSync(
        unknownHookPath,
        `import { writeFileSync, readFileSync, existsSync } from 'node:fs';
        const counterPath = ${JSON.stringify(unknownCounterPath)};
        globalThis.fetch = async () => {
          const prev = existsSync(counterPath) ? Number(readFileSync(counterPath, 'utf8')) : 0;
          writeFileSync(counterPath, String(prev + 1), 'utf8');
          const cause = Object.assign(new Error('tls pin mismatch'), { code: 'ERR_UNKNOWN_NON_RETRYABLE' });
          throw new TypeError('fetch failed', { cause });
        };\n`,
        'utf8',
      );
      const noRetryDir = path.join(localDataDir, `s47312_noretry_${process.pid}`);
      const noRetryRes = await runNodeAsync(
        FETCH_SCRIPT,
        [
          '--series', 'PAYEMS',
          '--observation-start', '2025-02-01',
          '--observation-end', '2025-02-01',
          '--realtime-start', '2025-03-01',
          '--realtime-end', '2025-04-01',
          '--max-retries', '2',
          '--retry-base-delay-ms', '0',
          '--env-file', envFile,
          '--output-dir', noRetryDir,
          '--api-base-url', 'http://127.0.0.1:9',
          '--allow-loopback-test-url',
        ],
        {},
        ['--import', pathToFileURL(unknownHookPath).href],
      );
      expect(noRetryRes.status).toBe(1);
      expect(Number(readFileSync(unknownCounterPath, 'utf8'))).toBe(1);
      rmSync(noRetryDir, { recursive: true, force: true });

      // FAILED_STALE_CSV_CLEANUP manifest includes acceptedDiagnostics & outputCsv.rawReceivedObservationCount
      const http = await import('node:http');
      mockServer = http.createServer((_, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            count: 2,
            observations: [
              { realtime_start: '2025-03-07', realtime_end: '9999-12-31', date: '2025-02-01', value: '1270.0' },
              { realtime_start: '2025-03-07', realtime_end: '9999-12-31', date: '2025-01-01', value: 'bad-val' },
            ],
          }),
        );
      });
      await new Promise<void>((resolve) => mockServer!.listen(0, '127.0.0.1', resolve));
      const addr = mockServer.address() as { port: number };
      const cleanupDir = path.join(localDataDir, `s47312_cleanup_${process.pid}`);
      mkdirSync(cleanupDir, { recursive: true });
      // Make stale alt-mode CSV a non-empty directory so rmSync({ force: true }) fails cleanly!
      mkdirSync(path.join(cleanupDir, 'PAYEMS_point_in_time_snapshots.csv', 'blocker'), { recursive: true });
      const cleanupRes = await runNodeAsync(FETCH_SCRIPT, [
        '--series', 'PAYEMS',
        '--observation-start', '2025-01-01',
        '--observation-end', '2025-02-01',
        '--realtime-start', '2025-03-01',
        '--realtime-end', '2025-04-01',
        '--env-file', envFile,
        '--output-dir', cleanupDir,
        '--api-base-url', `http://127.0.0.1:${addr.port}`,
        '--allow-loopback-test-url',
      ]);
      expect(cleanupRes.status).toBe(1);
      const cleanupManifest = JSON.parse(
        readFileSync(path.join(cleanupDir, 'PAYEMS_retrieval_manifest.json'), 'utf8'),
      );
      expect(cleanupManifest.status).toBe('FAILED_STALE_CSV_CLEANUP');
      expect(cleanupManifest.acceptedDiagnostics).toMatchObject({
        rawReceivedObservationCount: 2,
        validInRangeIntervalCount: 1,
        acceptedIntervalCount: 1,
        acceptedUsableNumericIntervalCount: 1,
        acceptedMissingIntervalCount: 0,
      });
      expect(cleanupManifest.outputCsv.rawReceivedObservationCount).toBe(2);
      expect(cleanupManifest.outputCsv.written).toBe(false);
      rmSync(cleanupDir, { recursive: true, force: true });
    } finally {
      if (mockServer) {
        await new Promise<void>((resolve) => mockServer!.close(() => resolve()));
      }
      rmSync(linkPath, { force: true });
      rmSync(symlinkTmp, { recursive: true, force: true });
      if (createdEnvFile && existsSync(envFile)) {
        rmSync(envFile, { force: true });
      }
      if (createdRawDir && existsSync(localDataDir)) {
        rmSync(localDataDir, { recursive: true, force: true });
      }
    }
  }, 20_000);

  it('Step 4.7.3.14: rejects symlink cycles and symlink escapes in fetch-alfred-local.mjs and convert-histdata-local.mjs with structured errors', () => {
    const localDataDir = path.join(LOCAL_ROOT, 'raw');
    const createdRawDir = !existsSync(localDataDir);
    const workSubDir = path.join(localDataDir, `s47314_sym_${process.pid}`);
    const outsideDir = mkdtempSync(path.join(os.tmpdir(), 's47314-outside-'));
    const envFile = path.join(LOCAL_ROOT, '.env');
    const createdEnvFile = !existsSync(envFile);

    try {
      mkdirSync(workSubDir, { recursive: true });
      if (createdEnvFile) {
        writeFileSync(envFile, 'FRED_API_KEY=SYNTH_47314_KEY\n', 'utf8');
      }

      // 1. Symlink cycle in fetch-alfred-local.mjs --output-dir
      const cycleA = path.join(workSubDir, 'cycle_a');
      const cycleB = path.join(workSubDir, 'cycle_b');
      symlinkSync(cycleB, cycleA);
      symlinkSync(cycleA, cycleB);
      const fetchCycleRes = runNode(FETCH_SCRIPT, [
        '--series', 'PAYEMS',
        '--observation-start', '2025-02-01',
        '--observation-end', '2025-02-01',
        '--realtime-start', '2025-03-01',
        '--realtime-end', '2025-04-01',
        '--env-file', envFile,
        '--output-dir', cycleA,
      ]);
      expect(fetchCycleRes.status).toBe(1);
      expect(fetchCycleRes.stderr).toMatch(/SYMLINK_CYCLE/i);

      // 2. Symlink escape (ancestor symlink pointing outside workspace) in fetch-alfred-local.mjs
      const escapeLink = path.join(workSubDir, 'escape_dir');
      symlinkSync(outsideDir, escapeLink);
      const fetchEscapeRes = runNode(FETCH_SCRIPT, [
        '--series', 'PAYEMS',
        '--observation-start', '2025-02-01',
        '--observation-end', '2025-02-01',
        '--realtime-start', '2025-03-01',
        '--realtime-end', '2025-04-01',
        '--env-file', envFile,
        '--output-dir', path.join(escapeLink, 'nested_out'),
      ]);
      expect(fetchEscapeRes.status).toBe(1);
      expect(fetchEscapeRes.stderr).toMatch(/SYMLINK_ESCAPE|outside local-backtest-data/i);

      // 3. Symlink cycle & escape in convert-histdata-local.mjs
      const zipCycleA = path.join(workSubDir, 'zip_cycle_a.zip');
      const zipCycleB = path.join(workSubDir, 'zip_cycle_b.zip');
      symlinkSync(zipCycleB, zipCycleA);
      symlinkSync(zipCycleA, zipCycleB);
      const convCycleRes = runNode(CONVERT_SCRIPT, [
        '--input', zipCycleA,
        '--pair', 'EURUSD',
        '--output-csv', path.join(workSubDir, 'out_eurusd.csv'),
        '--report', path.join(workSubDir, 'out_eurusd_report.json'),
        '--download-confirmed-utc', '2024-07-15T12:00:00Z',
        '--confirm-download-timestamp',
      ]);
      expect(convCycleRes.status).toBe(1);
      expect(convCycleRes.stderr).toMatch(/SYMLINK_CYCLE/i);

      const outsideZip = path.join(outsideDir, 'outside.zip');
      writeFileSync(outsideZip, buildZip([{ name: 'HISTDATA.csv', content: '20240101 000000;1.1;1.1;1.1;1.1;0\n' }]));
      const convEscapeRes = runNode(CONVERT_SCRIPT, [
        '--input', path.join(escapeLink, 'outside.zip'),
        '--pair', 'EURUSD',
        '--output-csv', path.join(workSubDir, 'out_eurusd.csv'),
        '--report', path.join(workSubDir, 'out_eurusd_report.json'),
        '--download-confirmed-utc', '2024-07-15T12:00:00Z',
        '--confirm-download-timestamp',
      ]);
      expect(convEscapeRes.status).toBe(1);
      expect(convEscapeRes.stderr).toMatch(/SYMLINK_ESCAPE|outside local-backtest-data/i);
    } finally {
      rmSync(workSubDir, { recursive: true, force: true });
      rmSync(outsideDir, { recursive: true, force: true });
      if (createdEnvFile && existsSync(envFile)) {
        rmSync(envFile, { force: true });
      }
      if (createdRawDir && existsSync(localDataDir)) {
        rmSync(localDataDir, { recursive: true, force: true });
      }
    }
  });
});
