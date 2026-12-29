#!/usr/bin/env node
/**
 * Phase 5 -> Stage 4 -> Step 4.4
 * Thin local-only Node.js ES2022 CLI wrapper for `scripts/lib/fxBarNormalizer.ts`.
 * - Zero network requests, zero automatic downloads, zero Date.now(), zero Firestore.
 * - Requires explicit operator confirmation (--confirm-download-timestamp) and
 *   explicit --download-confirmed-utc and --evaluation-as-of timestamps.
 * - Keeps P_pre mapped to priceAtRelease and 1-minute P_rel strictly sidecar-only
 *   labelled 'bar_open_proxy'.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { tsImport } from 'tsx/esm/api';

const USAGE = `Usage:
  node local-backtest-data/scripts/parse-fx-local.mjs \\
    --input <bars.csv> \\
    --source <dukascopy|histdata> \\
    --pair <EURUSD|DXY|...> \\
    --source-name "<name>" \\
    --source-url <https://...> \\
    --anchors <anchors.json> \\
    --download-confirmed-utc <YYYY-MM-DDTHH:MM:SSZ> \\
    --confirm-download-timestamp \\
    --evaluation-as-of <YYYY-MM-DDTHH:MM:SSZ> \\
    --output <out.json> \\
    [--staleness-minutes <5>] \\
    [--horizon-tolerance-minutes <0>] \\
    [--omit-collected-at-for-replay] \\
    [--licensing-note "<note>"]

Notes:
  - CSV headers: barStartRaw,barEndRaw,open,close[,high,low] (exact 1-minute bars required).
  - dukascopy timestamps must be strict UTC-Z; histdata must be fixed EST (UTC-5, no DST).
  - --confirm-download-timestamp is mandatory; file mtime is supporting evidence only.
`;

function fail(message, issues = null) {
  console.error(`[parse-fx-local] ERROR: ${message}`);
  if (Array.isArray(issues) && issues.length > 0) {
    for (const issue of issues) {
      console.error(`  - [${issue.severity.toUpperCase()}] ${issue.code} (${issue.entityId ?? 'fx'}): ${issue.message}`);
    }
  }
  process.exit(1);
}

function parseSimpleCsv(rawText) {
  const clean = rawText.charCodeAt(0) === 0xfeff ? rawText.slice(1) : rawText;
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      if (field.length > 0) {
        throw new Error(`Unexpected quote inside unquoted CSV field at index ${i}.`);
      }
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (clean[i + 1] === '\n') i += 1;
      row.push(field);
      field = '';
      if (row.some((c) => c.length > 0)) rows.push(row);
      row = [];
    } else if (ch === '\n') {
      row.push(field);
      field = '';
      if (row.some((c) => c.length > 0)) rows.push(row);
      row = [];
    } else {
      field += ch;
    }
  }
  if (inQuotes) {
    throw new Error('Unterminated quoted field in FX CSV input.');
  }
  row.push(field);
  if (row.some((c) => c.length > 0)) rows.push(row);
  return rows;
}

let parsed;
try {
  parsed = parseArgs({
    options: {
      input: { type: 'string' },
      source: { type: 'string' },
      pair: { type: 'string' },
      'source-name': { type: 'string' },
      'source-url': { type: 'string' },
      anchors: { type: 'string' },
      'download-confirmed-utc': { type: 'string' },
      'confirm-download-timestamp': { type: 'boolean', default: false },
      'evaluation-as-of': { type: 'string' },
      output: { type: 'string' },
      'staleness-minutes': { type: 'string' },
      'horizon-tolerance-minutes': { type: 'string' },
      'omit-collected-at-for-replay': { type: 'boolean', default: false },
      'licensing-note': { type: 'string' },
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

for (const key of [
  'input',
  'source',
  'pair',
  'source-name',
  'source-url',
  'anchors',
  'download-confirmed-utc',
  'evaluation-as-of',
  'output',
]) {
  if (!args[key] || args[key].trim().length === 0) {
    fail(`Missing required argument --${key}.\n\n${USAGE}`);
  }
}

const source = args.source.trim().toLowerCase();
if (source !== 'dukascopy' && source !== 'histdata') {
  fail(`--source must be "dukascopy" or "histdata" (received "${args.source}").`);
}

if (!args['confirm-download-timestamp']) {
  fail(
    'Explicit operator confirmation is required via --confirm-download-timestamp. File modification time (mtime) is supporting evidence only.',
  );
}

function parseNonNegativeNumericArg(flagName, rawValue, defaultValue) {
  if (rawValue === undefined) {
    return defaultValue;
  }
  const trimmed = rawValue.trim();
  if (trimmed.length === 0) {
    fail(
      `--${flagName} cannot be empty; provide a non-negative finite number or omit the flag.`,
    );
  }
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(trimmed)) {
    fail(`--${flagName} must be a non-negative finite number (received "${rawValue}").`);
  }
  const value = Number(trimmed);
  if (!Number.isFinite(value) || value < 0) {
    fail(`--${flagName} must be a non-negative finite number (received "${rawValue}").`);
  }
  return value === 0 ? 0 : value;
}

const stalenessMinutes = parseNonNegativeNumericArg(
  'staleness-minutes',
  args['staleness-minutes'],
  5,
);
const horizonToleranceMinutes = parseNonNegativeNumericArg(
  'horizon-tolerance-minutes',
  args['horizon-tolerance-minutes'],
  0,
);

const inputPath = path.resolve(args.input);
const anchorsPath = path.resolve(args.anchors);
const outputPath = path.resolve(args.output);

let rawBuffer;
let fileStat;
let anchorsRaw;
try {
  rawBuffer = readFileSync(inputPath);
  fileStat = statSync(inputPath);
  anchorsRaw = JSON.parse(readFileSync(anchorsPath, 'utf8'));
} catch (err) {
  fail(`Cannot read input or anchors file: ${err.message}`);
}

const rawAnchors = Array.isArray(anchorsRaw) ? anchorsRaw : anchorsRaw?.anchors;
if (!Array.isArray(rawAnchors) || rawAnchors.length === 0) {
  fail(`Anchors file "${anchorsPath}" must contain a non-empty JSON array (or { "anchors": [...] }).`);
}

let csvRows;
try {
  csvRows = parseSimpleCsv(rawBuffer.toString('utf8'));
} catch (err) {
  fail(`FX CSV parse error: ${err.message}`);
}
if (csvRows.length < 2) {
  fail('FX CSV must contain a header row and at least one bar row.');
}

const header = csvRows[0].map((h) => h.trim());
const idxStart = header.indexOf('barStartRaw');
const idxEnd = header.indexOf('barEndRaw');
const idxOpen = header.indexOf('open');
const idxClose = header.indexOf('close');
const idxHigh = header.indexOf('high');
const idxLow = header.indexOf('low');

if (idxStart < 0 || idxEnd < 0 || idxOpen < 0 || idxClose < 0) {
  fail('FX CSV requires headers: barStartRaw,barEndRaw,open,close (optional: high,low).');
}

const rawBars = [];
for (let i = 1; i < csvRows.length; i += 1) {
  const row = csvRows[i];
  if (row.length !== header.length) {
    fail(`FX CSV row ${i + 1} has ${row.length} columns; expected ${header.length}.`);
  }
  rawBars.push({
    barStartRaw: row[idxStart].trim(),
    barEndRaw: row[idxEnd].trim(),
    open: row[idxOpen].trim(),
    close: row[idxClose].trim(),
    high: idxHigh >= 0 && row[idxHigh].trim() !== '' ? row[idxHigh].trim() : null,
    low: idxLow >= 0 && row[idxLow].trim() !== '' ? row[idxLow].trim() : null,
  });
}

const { parseStrictUtcZ, normalizeRawFxBars, normalizeFxMarketSnapshots } = await tsImport(
  './lib/fxBarNormalizer.ts',
  import.meta.url,
);

const evalAsOfMs = parseStrictUtcZ(args['evaluation-as-of'].trim());
if (evalAsOfMs === null) {
  fail(`--evaluation-as-of must be strict UTC-Z "YYYY-MM-DDTHH:MM:SSZ" (received "${args['evaluation-as-of']}").`);
}

const barRes = normalizeRawFxBars(rawBars, source);
if (!barRes.ok) {
  fail('FX bar normalization failed.', barRes.issues);
}

const fileMtimeEvidenceUtc = fileStat.mtime.toISOString().replace('.000Z', 'Z');
const archiveDownload = {
  confirmedUtc: args['download-confirmed-utc'].trim(),
  confirmedByOperator: true,
  fileMtimeEvidenceUtc,
};

const snapRes = normalizeFxMarketSnapshots({
  pairSymbol: args.pair.trim(),
  source,
  sourceName: args['source-name'].trim(),
  sourceUrl: args['source-url'].trim(),
  bars: barRes.bars,
  anchors: rawAnchors,
  archiveDownload,
  evaluationAsOfUtcMs: evalAsOfMs,
  stalenessToleranceMinutes: stalenessMinutes,
  horizonToleranceMinutes,
  omitCollectedAtForReplay: args['omit-collected-at-for-replay'],
});

if (!snapRes.ok) {
  fail('FX market snapshot normalization failed.', [...barRes.issues, ...snapRes.issues]);
}

const sha256 = createHash('sha256').update(rawBuffer).digest('hex');
const rawSourceFile = {
  relativePath: path.relative(process.cwd(), inputPath).replaceAll('\\', '/'),
  sourceProvider: source === 'dukascopy' ? 'Dukascopy' : 'HistData',
  archiveDownload,
  rawTimezone: source === 'dukascopy' ? 'UTC' : 'EST_FIXED_NO_DST',
  dstApplied: false,
  sha256,
  licensingNote:
    args['licensing-note']?.trim() ||
    'Local-only personal historical backtest archive; excluded from public GitHub.',
};

const payload = {
  pairSymbol: args.pair.trim().toUpperCase(),
  source,
  evaluationAsOfUtc: args['evaluation-as-of'].trim(),
  rawSourceFile,
  snapshots: snapRes.snapshots,
  sidecarEntries: snapRes.sidecarEntries,
  issues: [...barRes.issues, ...snapRes.issues],
};

try {
  mkdirSync(path.dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
} catch (err) {
  fail(`Cannot write output file "${outputPath}": ${err.message}`);
}

console.log(
  `[parse-fx-local] OK: normalized ${snapRes.snapshots.length} snapshot(s) for ${payload.pairSymbol} -> ${outputPath}`,
);
