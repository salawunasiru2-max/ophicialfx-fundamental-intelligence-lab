#!/usr/bin/env node
/**
 * Phase 5 -> Stage 4 -> Step 4.7.3
 * Offline local-only HistData M1 ZIP/CSV converter.
 *
 * Security & Integrity Guarantees:
 * - ZERO network access (no fetch, http, https, net, tls, dns).
 * - Never modifies original ZIP archives or extracted CSV files.
 * - Safe in-memory ZIP extraction (node:zlib inflateRawSync, CRC-32 verified,
 *   zip-slip prevented, encrypted entries rejected, uncompressed size guarded).
 * - Enforces all outputs reside strictly inside local-backtest-data/.
 * - Converts HistData headerless semicolon M1 rows strictly as fixed EST (UTC-5)
 *   with NO DST adjustment year-round.
 * - Produces exact 60,000ms bars with approved headers:
 *   barStartRaw,barEndRaw,open,close,high,low
 * - Never fabricates missing candles; preserves gaps and reports them explicitly.
 * - Records every rejected row with 1-based line number, code, and reason.
 * - Records input/extracted/output SHA-256 fingerprints and operator-confirmed
 *   UTC-Z download timestamps (file mtime is supporting evidence only).
 */
import { createHash } from 'node:crypto';
import {
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { inflateRawSync } from 'node:zlib';
import { assertInsideWorkspaceNoSymlinkEscape } from './symlinkSafety.mjs';

const DEFAULT_MAX_UNCOMPRESSED_BYTES = 200 * 1024 * 1024; // 200 MiB
const ONE_MINUTE_MS = 60_000;
const EST_FIXED_OFFSET_MS = 5 * 60 * 60 * 1000; // UTC-5 year-round, NO DST
const MAX_REPORTED_GAPS = 100;
const MAX_RAW_LINE_CHARS = 200;

const ISO_UTC_Z_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const HISTDATA_DT_PATTERN = /^(\d{4})(\d{2})(\d{2}) (\d{2})(\d{2})(\d{2})$/;
const STRICT_DECIMAL_PATTERN = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
const PAIR_SYMBOL_PATTERN = /^[A-Z0-9]{3,12}$/;

const USAGE = `Usage:
  node local-backtest-data/scripts/convert-histdata-local.mjs \\
    --input <local-backtest-data/raw/fx/histdata/file.zip|file.csv> \\
    --pair <EURUSD|USDJPY|...> \\
    --output-csv <local-backtest-data/raw/fx/histdata/converted/out.csv> \\
    --report <local-backtest-data/reports/histdata_conversion_report.json> \\
    --download-confirmed-utc <YYYY-MM-DDTHH:MM:SSZ> \\
    --confirm-download-timestamp \\
    [--max-uncompressed-bytes <bytes>]

Notes:
  - Offline only; zero network calls.
  - Preserves original ZIP/CSV untouched.
  - Parses headerless semicolon M1 rows: YYYYMMDD HHMMSS;open;high;low;close;volume.
  - Fixed EST (UTC-5) year-round; no DST applied.
  - Emits headers: barStartRaw,barEndRaw,open,close,high,low (exact 60,000ms bars).
`;

function fail(message) {
  console.error(`[convert-histdata-local] ERROR: ${message}`);
  process.exit(1);
}

function sha256Hex(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

function parseStrictUtcZ(iso) {
  const trimmed = String(iso ?? '').trim();
  if (!ISO_UTC_Z_PATTERN.test(trimmed)) return null;
  const ms = Date.parse(trimmed);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString().replace('.000Z', 'Z') === trimmed ? ms : null;
}

function resolveInsideLocalWorkspace(targetPath, workspaceRoot, label) {
  const res = assertInsideWorkspaceNoSymlinkEscape(targetPath, workspaceRoot, label);
  if (!res.ok) {
    fail(`${res.code}: ${res.message}`);
  }
  return res.resolvedTarget;
}

function writeFileAtomically(filePath, content) {
  mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp-${process.pid}`;
  try {
    writeFileSync(tmpPath, content, 'utf8');
    renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      rmSync(tmpPath, { force: true });
    } catch {
      // Best-effort cleanup.
    }
    throw err;
  }
}

// Standard IEEE 802.3 CRC-32 lookup table (avoids version-specific zlib.crc32 assumptions)
const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i += 1) {
  let c = i;
  for (let k = 0; k < 8; k += 1) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC32_TABLE[i] = c >>> 0;
}

function crc32(buffer) {
  let c = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    c = CRC32_TABLE[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function extractCsvEntriesFromZip(zipBuffer, maxUncompressedBytes) {
  // Find End of Central Directory (EOCD) signature PK\x05\x06 within trailing 65,557 bytes
  const minEocdOffset = Math.max(0, zipBuffer.length - (22 + 65_535));
  let eocdOffset = -1;
  for (let i = zipBuffer.length - 22; i >= minEocdOffset; i -= 1) {
    if (zipBuffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error('Invalid ZIP archive: End of Central Directory record not found.');
  }

  const totalEntries = zipBuffer.readUInt16LE(eocdOffset + 10);
  const cdSize = zipBuffer.readUInt32LE(eocdOffset + 12);
  const cdOffset = zipBuffer.readUInt32LE(eocdOffset + 16);

  if (cdOffset + cdSize > eocdOffset) {
    throw new Error('Invalid ZIP archive: Central Directory extends past EOCD.');
  }

  const csvEntries = [];
  let cursor = cdOffset;
  let totalExtractedBytes = 0;

  for (let i = 0; i < totalEntries; i += 1) {
    if (cursor + 46 > zipBuffer.length || zipBuffer.readUInt32LE(cursor) !== 0x02014b50) {
      throw new Error(`Invalid ZIP archive: corrupt Central Directory entry at index ${i}.`);
    }
    const flags = zipBuffer.readUInt16LE(cursor + 8);
    const method = zipBuffer.readUInt16LE(cursor + 10);
    const expectedCrc = zipBuffer.readUInt32LE(cursor + 16);
    const compressedSize = zipBuffer.readUInt32LE(cursor + 20);
    const uncompressedSize = zipBuffer.readUInt32LE(cursor + 24);
    const fileNameLen = zipBuffer.readUInt16LE(cursor + 28);
    const extraLen = zipBuffer.readUInt16LE(cursor + 30);
    const commentLen = zipBuffer.readUInt16LE(cursor + 32);
    const localHeaderOffset = zipBuffer.readUInt32LE(cursor + 42);

    const rawName = zipBuffer.subarray(cursor + 46, cursor + 46 + fileNameLen).toString('utf8');
    cursor += 46 + fileNameLen + extraLen + commentLen;

    // Reject path traversal entries (zip-slip protection) even though we extract in memory only.
    if (
      rawName.includes('..') ||
      rawName.startsWith('/') ||
      rawName.startsWith('\\') ||
      /^[A-Za-z]:/.test(rawName)
    ) {
      throw new Error(`Unsafe ZIP entry path rejected: "${rawName}".`);
    }

    // Skip directories and non-CSV helper files (e.g., HistData .txt readme files).
    if (rawName.endsWith('/') || !rawName.toLowerCase().endsWith('.csv')) {
      continue;
    }

    if ((flags & 0x01) !== 0) {
      throw new Error(`Encrypted ZIP entry is not supported: "${rawName}".`);
    }
    if (method !== 0 && method !== 8) {
      throw new Error(`Unsupported ZIP compression method ${method} in "${rawName}" (expected 0=store or 8=deflate).`);
    }
    if (totalExtractedBytes + uncompressedSize > maxUncompressedBytes) {
      throw new Error(`ZIP entry "${rawName}" exceeds uncompressed size limit (${maxUncompressedBytes} bytes).`);
    }

    if (localHeaderOffset + 30 > zipBuffer.length || zipBuffer.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      throw new Error(`Corrupt local file header for ZIP entry "${rawName}".`);
    }
    const localNameLen = zipBuffer.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = zipBuffer.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > zipBuffer.length) {
      throw new Error(`Truncated compressed payload for ZIP entry "${rawName}".`);
    }

    const compressedSlice = zipBuffer.subarray(dataStart, dataEnd);
    let dataBuffer;
    if (method === 0) {
      dataBuffer = Buffer.from(compressedSlice);
    } else {
      dataBuffer = inflateRawSync(compressedSlice, {
        maxOutputLength: Math.max(1, maxUncompressedBytes - totalExtractedBytes),
      });
    }

    if (dataBuffer.length !== uncompressedSize) {
      throw new Error(
        `ZIP size mismatch in "${rawName}": declared ${uncompressedSize} bytes, extracted ${dataBuffer.length} bytes.`,
      );
    }
    const actualCrc = crc32(dataBuffer);
    if (actualCrc !== expectedCrc) {
      throw new Error(
        `ZIP CRC-32 checksum mismatch in "${rawName}": expected 0x${expectedCrc.toString(16)}, got 0x${actualCrc.toString(16)}.`,
      );
    }

    totalExtractedBytes += dataBuffer.length;
    csvEntries.push({
      entryName: rawName,
      byteLength: dataBuffer.length,
      sha256: sha256Hex(dataBuffer),
      buffer: dataBuffer,
    });
  }

  if (csvEntries.length === 0) {
    throw new Error('ZIP archive contains no .csv data entries.');
  }
  return csvEntries;
}

function parseFixedEstTimestamp(raw) {
  const m = HISTDATA_DT_PATTERN.exec(raw);
  if (!m) {
    return {
      ok: false,
      code: 'INVALID_TIMESTAMP_FORMAT',
      reason: `Expected HistData timestamp "YYYYMMDD HHMMSS" (received "${raw}").`,
    };
  }
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = Number(m[6]);

  // Use Date.UTC purely as a calendar validator in fixed-EST clock space (zero host DST/TZ drift).
  const estClockMs = Date.UTC(year, month - 1, day, hour, minute, second);
  const check = new Date(estClockMs);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day ||
    check.getUTCHours() !== hour ||
    check.getUTCMinutes() !== minute ||
    check.getUTCSeconds() !== second
  ) {
    return {
      ok: false,
      code: 'INVALID_CALENDAR_DATE',
      reason: `Invalid calendar date/time "${raw}".`,
    };
  }

  if (second !== 0) {
    return {
      ok: false,
      code: 'NON_MINUTE_ALIGNED_TIMESTAMP',
      reason: `M1 bar timestamp must end in ":00" seconds (received "${raw}").`,
    };
  }

  const endEstClockMs = estClockMs + ONE_MINUTE_MS;
  const barStartRaw = new Date(estClockMs).toISOString().slice(0, 19); // YYYY-MM-DDTHH:MM:SS (no Z)
  const barEndRaw = new Date(endEstClockMs).toISOString().slice(0, 19);
  const barStartUtc = new Date(estClockMs + EST_FIXED_OFFSET_MS).toISOString().replace('.000Z', 'Z');
  const barEndUtc = new Date(endEstClockMs + EST_FIXED_OFFSET_MS).toISOString().replace('.000Z', 'Z');

  return {
    ok: true,
    estClockMs,
    endEstClockMs,
    barStartRaw,
    barEndRaw,
    barStartUtc,
    barEndUtc,
  };
}

function parsePositiveDecimal(raw, fieldName) {
  if (!STRICT_DECIMAL_PATTERN.test(raw)) {
    return { ok: false, reason: `${fieldName} "${raw}" is not a valid decimal number.` };
  }
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) {
    return { ok: false, reason: `${fieldName} "${raw}" must be a finite number strictly > 0.` };
  }
  return { ok: true, value: num, text: raw };
}

function parseNonNegativeDecimal(raw, fieldName) {
  if (!STRICT_DECIMAL_PATTERN.test(raw)) {
    return { ok: false, reason: `${fieldName} "${raw}" is not a valid decimal number.` };
  }
  const num = Number(raw);
  if (!Number.isFinite(num) || num < 0) {
    return { ok: false, reason: `${fieldName} "${raw}" must be a finite number >= 0.` };
  }
  return { ok: true, value: num };
}

// === CLI ENTRYPOINT ===
let parsed;
try {
  parsed = parseArgs({
    options: {
      input: { type: 'string' },
      pair: { type: 'string' },
      'output-csv': { type: 'string' },
      report: { type: 'string' },
      'download-confirmed-utc': { type: 'string' },
      'confirm-download-timestamp': { type: 'boolean', default: false },
      'max-uncompressed-bytes': { type: 'string' },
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

for (const key of ['input', 'pair', 'output-csv', 'report', 'download-confirmed-utc']) {
  if (!args[key] || args[key].trim().length === 0) {
    fail(`Missing required argument --${key}.\n\n${USAGE}`);
  }
}

if (!args['confirm-download-timestamp']) {
  fail(
    'Explicit operator confirmation is required via --confirm-download-timestamp. File modification time (mtime) is supporting evidence only.',
  );
}

const pairSymbol = args.pair.trim().toUpperCase();
if (!PAIR_SYMBOL_PATTERN.test(pairSymbol)) {
  fail(`Invalid --pair "${args.pair}". Expected uppercase alphanumeric symbol such as EURUSD or USDJPY.`);
}

const confirmedDownloadUtc = args['download-confirmed-utc'].trim();
if (parseStrictUtcZ(confirmedDownloadUtc) === null) {
  fail(`--download-confirmed-utc must be strict UTC-Z "YYYY-MM-DDTHH:MM:SSZ" (received "${confirmedDownloadUtc}").`);
}

let maxUncompressedBytes = DEFAULT_MAX_UNCOMPRESSED_BYTES;
if (args['max-uncompressed-bytes'] !== undefined) {
  const rawMax = args['max-uncompressed-bytes'].trim();
  if (!/^\d+$/.test(rawMax) || Number(rawMax) < 1) {
    fail(`--max-uncompressed-bytes must be a positive integer (received "${rawMax}").`);
  }
  maxUncompressedBytes = Number(rawMax);
}

const localWorkspaceRoot = path.resolve(process.cwd(), 'local-backtest-data');
const inputPath = resolveInsideLocalWorkspace(args.input.trim(), localWorkspaceRoot, '--input');
const outputCsvPath = resolveInsideLocalWorkspace(args['output-csv'].trim(), localWorkspaceRoot, '--output-csv');
const reportPath = resolveInsideLocalWorkspace(args.report.trim(), localWorkspaceRoot, '--report');

if (path.resolve(inputPath) === outputCsvPath || path.resolve(inputPath) === reportPath) {
  fail('Output paths must never overwrite the original input file.');
}

let inputBuffer;
let inputStat;
try {
  inputBuffer = readFileSync(inputPath);
  inputStat = statSync(inputPath);
} catch (err) {
  fail(`Cannot read input file "${inputPath}": ${err.message}`);
}

const inputSha256 = sha256Hex(inputBuffer);
const fileMtimeEvidenceUtc = inputStat.mtime.toISOString().replace(/\.\d{3}Z$/, 'Z');
const lowerExt = path.extname(inputPath).toLowerCase();

let sourceEntries = [];
let inputFormat = 'csv';
try {
  if (lowerExt === '.zip') {
    inputFormat = 'zip';
    sourceEntries = extractCsvEntriesFromZip(inputBuffer, maxUncompressedBytes);
  } else if (lowerExt === '.csv' || lowerExt === '.txt') {
    inputFormat = 'csv';
    sourceEntries = [
      {
        entryName: path.basename(inputPath),
        byteLength: inputBuffer.length,
        sha256: inputSha256,
        buffer: inputBuffer,
      },
    ];
  } else {
    fail(`Unsupported input file extension "${lowerExt}". Expected .zip or .csv.`);
  }
} catch (err) {
  fail(`Failed to read input archive/CSV "${inputPath}": ${err.message}`);
}

const acceptedByStart = new Map();
const rejections = [];
let totalLines = 0;
let blankLines = 0;
let duplicateRows = 0;

for (const entry of sourceEntries) {
  const rawText = entry.buffer.toString('utf8').replace(/^\uFEFF/, '');
  const lines = rawText.split(/\r?\n/);

  for (let i = 0; i < lines.length; i += 1) {
    const lineNumber = i + 1;
    const rawLine = lines[i];
    totalLines += 1;

    if (rawLine.trim().length === 0) {
      blankLines += 1;
      continue;
    }

    const reject = (code, reason) => {
      rejections.push({
        sourceEntry: entry.entryName,
        lineNumber,
        code,
        reason,
        rawLine: rawLine.slice(0, MAX_RAW_LINE_CHARS),
      });
    };

    const cols = rawLine.split(';');
    if (cols.length !== 6) {
      reject('MALFORMED_COLUMN_COUNT', `Expected 6 semicolon-delimited columns; found ${cols.length}.`);
      continue;
    }

    const tsRaw = cols[0].trim();
    const openRaw = cols[1].trim();
    const highRaw = cols[2].trim();
    const lowRaw = cols[3].trim();
    const closeRaw = cols[4].trim();
    const volRaw = cols[5].trim();

    const tsRes = parseFixedEstTimestamp(tsRaw);
    if (!tsRes.ok) {
      reject(tsRes.code, tsRes.reason);
      continue;
    }

    const openRes = parsePositiveDecimal(openRaw, 'open');
    const highRes = parsePositiveDecimal(highRaw, 'high');
    const lowRes = parsePositiveDecimal(lowRaw, 'low');
    const closeRes = parsePositiveDecimal(closeRaw, 'close');
    const volRes = parseNonNegativeDecimal(volRaw, 'volume');

    if (!openRes.ok) { reject('INVALID_OHLC_NUMBER', openRes.reason); continue; }
    if (!highRes.ok) { reject('INVALID_OHLC_NUMBER', highRes.reason); continue; }
    if (!lowRes.ok) { reject('INVALID_OHLC_NUMBER', lowRes.reason); continue; }
    if (!closeRes.ok) { reject('INVALID_OHLC_NUMBER', closeRes.reason); continue; }
    if (!volRes.ok) { reject('INVALID_VOLUME', volRes.reason); continue; }

    if (highRes.value < lowRes.value) {
      reject('HIGH_BELOW_LOW', `high (${highRes.text}) is less than low (${lowRes.text}).`);
      continue;
    }
    if (highRes.value < openRes.value || highRes.value < closeRes.value) {
      reject(
        'HIGH_BELOW_OPEN_OR_CLOSE',
        `high (${highRes.text}) must be >= open (${openRes.text}) and close (${closeRes.text}).`,
      );
      continue;
    }
    if (lowRes.value > openRes.value || lowRes.value > closeRes.value) {
      reject(
        'LOW_ABOVE_OPEN_OR_CLOSE',
        `low (${lowRes.text}) must be <= open (${openRes.text}) and close (${closeRes.text}).`,
      );
      continue;
    }

    const existing = acceptedByStart.get(tsRes.barStartRaw);
    if (existing) {
      duplicateRows += 1;
      const sameOhlc =
        existing.open === openRes.text &&
        existing.high === highRes.text &&
        existing.low === lowRes.text &&
        existing.close === closeRes.text;
      reject(
        sameOhlc ? 'DUPLICATE_TIMESTAMP' : 'DUPLICATE_TIMESTAMP_CONFLICT',
        sameOhlc
          ? `Duplicate bar timestamp "${tsRes.barStartRaw}" (first seen at ${existing.sourceEntry}:${existing.lineNumber}).`
          : `Conflicting duplicate bar timestamp "${tsRes.barStartRaw}" (first seen at ${existing.sourceEntry}:${existing.lineNumber}).`,
      );
      continue;
    }

    acceptedByStart.set(tsRes.barStartRaw, {
      estClockMs: tsRes.estClockMs,
      endEstClockMs: tsRes.endEstClockMs,
      barStartRaw: tsRes.barStartRaw,
      barEndRaw: tsRes.barEndRaw,
      barStartUtc: tsRes.barStartUtc,
      barEndUtc: tsRes.barEndUtc,
      open: openRes.text,
      close: closeRes.text,
      high: highRes.text,
      low: lowRes.text,
      sourceEntry: entry.entryName,
      lineNumber,
    });
  }
}

const sortedBars = Array.from(acceptedByStart.values()).sort((a, b) => a.estClockMs - b.estClockMs);

// Detect missing minute gaps WITHOUT fabricating any bars
let missingMinuteGaps = 0;
let totalMissingMinutes = 0;
const sampleMissingGaps = [];
for (let i = 1; i < sortedBars.length; i += 1) {
  const prev = sortedBars[i - 1];
  const curr = sortedBars[i];
  const diffMs = curr.estClockMs - prev.endEstClockMs;
  if (diffMs > 0) {
    const missingMins = Math.round(diffMs / ONE_MINUTE_MS);
    missingMinuteGaps += 1;
    totalMissingMinutes += missingMins;
    if (sampleMissingGaps.length < MAX_REPORTED_GAPS) {
      sampleMissingGaps.push({
        fromBarEndRaw: prev.barEndRaw,
        toBarStartRaw: curr.barStartRaw,
        missingMinutes: missingMins,
      });
    }
  }
}

const hasValidBars = sortedBars.length > 0;
let outputCsvSha256 = null;
let outputCsvBytes = 0;

if (hasValidBars) {
  const csvLines = ['barStartRaw,barEndRaw,open,close,high,low'];
  for (const bar of sortedBars) {
    csvLines.push(`${bar.barStartRaw},${bar.barEndRaw},${bar.open},${bar.close},${bar.high},${bar.low}`);
  }
  const csvContent = `${csvLines.join('\n')}\n`;
  const csvBuffer = Buffer.from(csvContent, 'utf8');
  outputCsvSha256 = sha256Hex(csvBuffer);
  outputCsvBytes = csvBuffer.length;
  try {
    writeFileAtomically(outputCsvPath, csvContent);
  } catch (err) {
    fail(`Cannot write output CSV "${outputCsvPath}": ${err.message}`);
  }
}

const report = {
  schemaVersion: '1.0',
  tool: 'convert-histdata-local.mjs',
  pairSymbol,
  status: hasValidBars ? (rejections.length > 0 ? 'CONVERTED_WITH_REJECTIONS' : 'CONVERTED_CLEAN') : 'FAILED_NO_VALID_BARS',
  inputFile: {
    relativePath: path.relative(process.cwd(), inputPath).replaceAll('\\', '/'),
    format: inputFormat,
    byteLength: inputBuffer.length,
    sha256: inputSha256,
    fileMtimeEvidenceUtc,
    preservedUnchanged: true,
    extractedEntries: sourceEntries.map((e) => ({
      entryName: e.entryName,
      byteLength: e.byteLength,
      sha256: e.sha256,
    })),
  },
  archiveDownload: {
    confirmedUtc: confirmedDownloadUtc,
    confirmedByOperator: true,
    fileMtimeEvidenceUtc,
    note: 'fileMtimeEvidenceUtc is supporting evidence only; archiveDownload.confirmedUtc is operator-confirmed.',
  },
  timezone: {
    source: 'EST_FIXED_NO_DST',
    utcOffsetHours: -5,
    dstApplied: false,
    outputCsvBarDurationMs: ONE_MINUTE_MS,
    barStartFormat: 'YYYY-MM-DDTHH:MM:SS',
    barEndFormat: 'YYYY-MM-DDTHH:MM:SS',
  },
  coverage: hasValidBars
    ? {
        firstBarStartRaw: sortedBars[0].barStartRaw,
        lastBarEndRaw: sortedBars[sortedBars.length - 1].barEndRaw,
        firstBarStartUtc: sortedBars[0].barStartUtc,
        lastBarEndUtc: sortedBars[sortedBars.length - 1].barEndUtc,
      }
    : null,
  outputCsv: hasValidBars
    ? {
        relativePath: path.relative(localWorkspaceRoot, outputCsvPath).replaceAll('\\', '/'),
        headers: ['barStartRaw', 'barEndRaw', 'open', 'close', 'high', 'low'],
        byteLength: outputCsvBytes,
        sha256: outputCsvSha256,
        rowCount: sortedBars.length,
      }
    : null,
  counts: {
    totalLines,
    blankLines,
    acceptedRows: sortedBars.length,
    rejectedRows: rejections.length,
    duplicateRows,
    missingMinuteGaps,
    totalMissingMinutes,
  },
  integrityFlags: {
    networkAccessUsed: false,
    missingCandlesFabricated: false,
    dstAdjustmentApplied: false,
    originalInputModified: false,
  },
  sampleMissingGaps,
  rejections,
};

try {
  writeFileAtomically(reportPath, `${JSON.stringify(report, null, 2)}\n`);
} catch (err) {
  fail(`Cannot write rejection/provenance report "${reportPath}": ${err.message}`);
}

if (!hasValidBars) {
  console.error(
    `[convert-histdata-local] ERROR: no valid HistData M1 bars accepted (rejected=${rejections.length}). Report -> ${reportPath}`,
  );
  process.exit(1);
}

console.log(
  `[convert-histdata-local] OK: ${pairSymbol} accepted=${sortedBars.length} rejected=${rejections.length} gaps=${missingMinuteGaps} -> ${outputCsvPath}`,
);
