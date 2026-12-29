#!/usr/bin/env node
/**
 * Phase 5 -> Stage 4 -> Step 4.7.3
 * Local-only FRED/ALFRED historical vintage acquisition tool.
 *
 * Security & Integrity Guarantees:
 * - Reads FRED_API_KEY exclusively from local-backtest-data/.env (or explicit
 *   --env-file inside local-backtest-data/) or non-VITE_ process.env fallback.
 * - Never reads any VITE_* variable and never prints, logs, or stores API keys.
 * - Redacts credentials from all errors, stderr messages, manifests, and paths.
 * - Refuses HTTP redirects (redirect: 'error') so credentials never follow redirects.
 * - Enforces all outputs remain strictly inside local-backtest-data/.
 * - Preserves raw API JSON pages verbatim with SHA-256 fingerprints.
 * - Keeps first-release and revised vintages strictly separate; never fabricates
 *   missing values, consensus, or publication clock timestamps.
 */
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { assertInsideWorkspaceNoSymlinkEscape } from './symlinkSafety.mjs';

const ALLOWED_SERIES = new Set(['PAYEMS', 'CPIAUCSL', 'CPILFESL', 'ICSA']);
const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const DEFAULT_API_ORIGIN = 'https://api.stlouisfed.org';

const USAGE = `Usage:
  # Mode A: Real-time range with interval expansion (complete vintage snapshots)
  node local-backtest-data/scripts/fetch-alfred-local.mjs \\
    --series <PAYEMS|CPIAUCSL|CPILFESL|ICSA> \\
    --observation-start <YYYY-MM-DD> \\
    --observation-end <YYYY-MM-DD> \\
    --realtime-start <YYYY-MM-DD> \\
    --realtime-end <YYYY-MM-DD> \\
    --output-dir <local-backtest-data/raw/alfred/...> \\
    [options]

  # Mode B: Explicit vintage dates (one clean realtime_start=V&realtime_end=V snapshot per date)
  node local-backtest-data/scripts/fetch-alfred-local.mjs \\
    --series <PAYEMS|CPIAUCSL|CPILFESL|ICSA> \\
    --observation-start <YYYY-MM-DD> \\
    --observation-end <YYYY-MM-DD> \\
    --vintage-dates <YYYY-MM-DD,YYYY-MM-DD,...> \\
    --output-dir <local-backtest-data/raw/alfred/...> \\
    [options]

Options:
  [--env-file <local-backtest-data/.env>]
  [--limit <1..100000>]
  [--timeout-ms <100..120000>]
  [--max-retries <0..5>]
  [--retry-base-delay-ms <0..30000>]
  [--page-delay-ms <0..60000>]
  [--api-base-url <https://api.stlouisfed.org>]
  [--allow-loopback-test-url]
  [--allow-rejected-observations]

Notes:
  - Requires FRED_API_KEY in local-backtest-data/.env (never VITE_*).
  - Never logs or writes FRED_API_KEY into outputs, logs, or manifests.
  - Fails closed (exit 1, no CSV written) if any observations are rejected unless
    --allow-rejected-observations is explicitly supplied for diagnostic triage.
  - Mode A emits <series>_vintages.csv; Mode B emits <series>_point_in_time_snapshots.csv
    (point-in-time as-of snapshots, NOT verified first-release vintages).
  - Emits raw API pages and <series>_retrieval_manifest.json.
`;

function redactSecrets(text, secret) {
  let out = String(text ?? '');
  if (secret && secret.length > 0) {
    out = out.split(secret).join('[REDACTED]');
    const encoded = encodeURIComponent(secret);
    if (encoded !== secret) {
      out = out.split(encoded).join('[REDACTED]');
    }
  }
  out = out.replace(/([?&]api_key=)[^&\s"'<>]+/gi, '$1[REDACTED]');
  out = out.replace(/(api_key\s*[:=]\s*["']?)[^\s"'&,;}]+/gi, '$1[REDACTED]');
  return out;
}

function fail(message, secret = '') {
  console.error(`[fetch-alfred-local] ERROR: ${redactSecrets(message, secret)}`);
  process.exit(1);
}

function isValidIsoDate(value) {
  const m = ISO_DATE_PATTERN.exec(value);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const ms = Date.UTC(year, month - 1, day);
  const dt = new Date(ms);
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

function parseIntInRange(flagName, raw, defaultValue, min, max) {
  if (raw === undefined) return defaultValue;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    fail(`--${flagName} must be an integer between ${min} and ${max} (received "${raw}").`);
  }
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    fail(`--${flagName} must be an integer between ${min} and ${max} (received "${raw}").`);
  }
  return value;
}

function resolveInsideLocalWorkspace(targetPath, workspaceRoot, label) {
  const res = assertInsideWorkspaceNoSymlinkEscape(targetPath, workspaceRoot, label);
  if (!res.ok) {
    fail(`${res.code}: ${res.message}`);
  }
  return res.resolvedTarget;
}

function readFredApiKeyFromEnvFile(envFilePath) {
  if (!existsSync(envFilePath)) {
    return null;
  }
  const raw = readFileSync(envFilePath, 'utf8').replace(/^\uFEFF/, '');
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx <= 0) continue;
    let key = trimmed.slice(0, eqIdx).trim();
    if (key.startsWith('export ')) {
      key = key.slice(7).trim();
    }
    if (key !== 'FRED_API_KEY') continue; // Explicitly ignores VITE_* and all other keys
    let val = trimmed.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"') && val.length >= 2) ||
      (val.startsWith("'") && val.endsWith("'") && val.length >= 2)
    ) {
      val = val.slice(1, -1).trim();
    }
    return val.length > 0 ? val : null;
  }
  return null;
}

function resolveFredApiKey(envFilePath) {
  const fromFile = readFredApiKeyFromEnvFile(envFilePath);
  if (fromFile) return fromFile;
  const fromEnv = typeof process.env.FRED_API_KEY === 'string' ? process.env.FRED_API_KEY.trim() : '';
  return fromEnv.length > 0 ? fromEnv : null;
}

function validateApiBaseUrl(rawUrl, allowLoopbackTestUrl) {
  let parsedUrl;
  try {
    parsedUrl = new URL(rawUrl);
  } catch {
    fail(`Invalid --api-base-url "${rawUrl}".`);
  }
  if (parsedUrl.username || parsedUrl.password) {
    fail('--api-base-url must not embed credentials.');
  }
  if (parsedUrl.origin === DEFAULT_API_ORIGIN && parsedUrl.protocol === 'https:') {
    return parsedUrl.origin;
  }
  if (
    allowLoopbackTestUrl &&
    parsedUrl.protocol === 'http:' &&
    (parsedUrl.hostname === '127.0.0.1' || parsedUrl.hostname === 'localhost')
  ) {
    return parsedUrl.origin;
  }
  fail(
    `--api-base-url must be "${DEFAULT_API_ORIGIN}" (received "${rawUrl}"). Loopback test servers require --allow-loopback-test-url.`,
  );
}

function sleep(ms) {
  return ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();
}

function csvCell(value) {
  const s = String(value ?? '');
  if (/[",\r\n]/.test(s)) {
    return `"${s.replaceAll('"', '""')}"`;
  }
  return s;
}

function writeFileAtomically(filePath, content) {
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

function sha256Hex(bufferOrString) {
  return createHash('sha256').update(bufferOrString).digest('hex');
}

function isStrictNumericString(raw) {
  return /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(raw) && Number.isFinite(Number(raw));
}

function parseStrictNonNegativeInt(raw) {
  if (typeof raw === 'number') {
    return Number.isSafeInteger(raw) && raw >= 0 ? raw : null;
  }
  if (typeof raw === 'string' && /^(?:0|[1-9]\d*)$/.test(raw)) {
    const parsed = Number(raw);
    return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
  }
  return null;
}

function parseRetryAfterMs(headerValue) {
  if (!headerValue) return null;
  const trimmed = headerValue.trim();
  if (/^\d+$/.test(trimmed)) {
    return Math.min(Number(trimmed) * 1000, 30_000);
  }
  return null;
}

const RETRYABLE_NETWORK_CODES = new Set([
  'ECONNRESET',
  'ETIMEDOUT',
  'ECONNREFUSED',
  'EAI_AGAIN',
  'EPIPE',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_SOCKET',
]);

function makeNonRetryableError(message) {
  const err = new Error(message);
  err.retryable = false;
  return err;
}

async function fetchJsonWithRetries(url, options, secret) {
  const { timeoutMs, maxRetries, retryBaseDelayMs } = options;
  let lastError = null;
  let retryCount = 0;

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error(`Request timed out after ${timeoutMs}ms`)), timeoutMs);
    let response;
    try {
      try {
        response = await fetch(url, {
          method: 'GET',
          redirect: 'error',
          headers: {
            Accept: 'application/json',
            'User-Agent': 'OPHICIALFX-LocalResearch/1.0',
          },
          signal: controller.signal,
        });
      } catch (networkErr) {
        const isTimeout = networkErr?.name === 'AbortError' || controller.signal.aborted;
        const causeCode = networkErr?.cause?.code;
        const causeMsg = String(networkErr?.cause?.message ?? '');
        const errMsg = String(networkErr?.message ?? '');
        const isRedirectRefusal =
          causeCode === 'UND_ERR_REDIRECT' ||
          (networkErr?.name === 'TypeError' && /^unexpected redirect$/i.test(causeMsg.trim())) ||
          /redirect mode is set to error/i.test(errMsg) ||
          /redirect mode is set to error/i.test(causeMsg) ||
          /^unexpected redirect$/i.test(errMsg.trim());
        const isInvalidUrl = /invalid url/i.test(errMsg) || causeCode === 'ERR_INVALID_URL';
        const isTransportRetryable =
          !isRedirectRefusal &&
          !isInvalidUrl &&
          (isTimeout ||
            (typeof causeCode === 'string' && RETRYABLE_NETWORK_CODES.has(causeCode)) ||
            (!causeCode && networkErr?.name === 'TypeError' && /^fetch failed$/i.test(errMsg)));
        const safeMsg = isTimeout
          ? `Request timed out after ${timeoutMs}ms`
          : isRedirectRefusal
            ? 'Refused HTTP redirect from FRED/ALFRED API (credentials are never forwarded across redirects).'
            : redactSecrets(errMsg || String(networkErr), secret);
        const wrapped = new Error(safeMsg);
        wrapped.retryable = isTransportRetryable;
        throw wrapped;
      }

      const rawText = await response.text();
      if (response.status === 429 || (response.status >= 500 && response.status <= 599)) {
        lastError = makeNonRetryableError(
          `HTTP ${response.status} from FRED/ALFRED API: ${redactSecrets(rawText, secret).slice(0, 240)}`,
        );
        if (attempt < maxRetries) {
          retryCount += 1;
          const retryAfterMs = parseRetryAfterMs(response.headers.get('retry-after'));
          const backoffMs = retryAfterMs ?? Math.min(retryBaseDelayMs * 2 ** attempt, 30_000);
          await sleep(backoffMs);
          continue;
        }
        throw lastError;
      }

      if (!response.ok) {
        throw makeNonRetryableError(
          `HTTP ${response.status} from FRED/ALFRED API: ${redactSecrets(rawText, secret).slice(0, 240)}`,
        );
      }

      let json;
      try {
        json = JSON.parse(rawText);
      } catch (err) {
        throw makeNonRetryableError(`Invalid JSON payload from FRED/ALFRED API: ${err.message}`);
      }

      if (json && typeof json === 'object' && json.error_code !== undefined) {
        throw makeNonRetryableError(
          `FRED API error ${json.error_code}: ${redactSecrets(json.error_message ?? 'Unknown error', secret)}`,
        );
      }

      return {
        rawText,
        json,
        status: response.status,
        retryCount,
        retrievedAtUtc: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
      };
    } catch (err) {
      const safeMessage = redactSecrets(err?.message ?? String(err), secret);
      const isRetryable = err?.retryable === true;
      lastError = makeNonRetryableError(safeMessage);
      if (isRetryable && attempt < maxRetries) {
        retryCount += 1;
        await sleep(Math.min(retryBaseDelayMs * 2 ** attempt, 30_000));
        continue;
      }
      throw lastError;
    } finally {
      clearTimeout(timer);
    }
  }

  throw lastError ?? new Error('Unknown fetch failure.');
}

async function fetchPaginatedWindow({
  apiBaseUrl,
  seriesId,
  obsStart,
  obsEnd,
  rtStart,
  rtEnd,
  limit,
  timeoutMs,
  maxRetries,
  retryBaseDelayMs,
  pageDelayMs,
  apiKey,
  outputDir,
  rawFilePrefix,
  vintageDateLabel,
  pages,
  rejectedObservations,
  acceptedIntervalStats,
  rawReceivedCounter,
  onRetries,
}) {
  const intervals = [];
  let offset = 0;
  let expectedCount = null;

  while (true) {
    const query = new URLSearchParams({
      series_id: seriesId,
      observation_start: obsStart,
      observation_end: obsEnd,
      realtime_start: rtStart,
      realtime_end: rtEnd,
      output_type: '1',
      file_type: 'json',
      sort_order: 'asc',
      limit: String(limit),
      offset: String(offset),
    });

    const sanitizedUrl = `${apiBaseUrl}/fred/series/observations?${query.toString()}`;
    const requestQuery = new URLSearchParams(query);
    requestQuery.set('api_key', apiKey);
    const requestUrl = `${apiBaseUrl}/fred/series/observations?${requestQuery.toString()}`;

    const pageRes = await fetchJsonWithRetries(
      requestUrl,
      { timeoutMs, maxRetries, retryBaseDelayMs },
      apiKey,
    );
    onRetries(pageRes.retryCount);

    const body = pageRes.json;
    if (!body || typeof body !== 'object' || !Array.isArray(body.observations)) {
      throw new Error('Incomplete API response: missing "observations" array.');
    }

    if (body.count !== undefined) {
      const parsedCount = parseStrictNonNegativeInt(body.count);
      if (parsedCount === null) {
        throw new Error(`Invalid API response count: "${String(body.count)}".`);
      }
      if (expectedCount === null) {
        expectedCount = parsedCount;
      } else if (expectedCount !== parsedCount) {
        throw new Error(
          `Inconsistent pagination count across pages (expected ${expectedCount}, received ${parsedCount}).`,
        );
      }
    }

    if (body.limit !== undefined) {
      const serverLimit = parseStrictNonNegativeInt(body.limit);
      if (serverLimit === null || serverLimit <= 0) {
        throw new Error(`Invalid API response limit: "${String(body.limit)}".`);
      }
    }

    const rawBytes = Buffer.from(pageRes.rawText, 'utf8');
    const rawFileName = `${rawFilePrefix}_page_${String(offset).padStart(6, '0')}.raw.json`;
    const rawFilePath = path.join(outputDir, rawFileName);
    writeFileAtomically(rawFilePath, rawBytes);

    pages.push({
      vintageDate: vintageDateLabel,
      offset,
      returnedRows: body.observations.length,
      reportedTotalCount: expectedCount,
      fileName: rawFileName,
      byteLength: rawBytes.length,
      sha256: sha256Hex(rawBytes),
      httpStatus: pageRes.status,
      retryCount: pageRes.retryCount,
      retrievedAtUtc: pageRes.retrievedAtUtc,
      sourceUrlSanitized: sanitizedUrl,
    });

    for (let i = 0; i < body.observations.length; i += 1) {
      rawReceivedCounter.count += 1;
      const obs = body.observations[i];
      if (!obs || typeof obs !== 'object') {
        rejectedObservations.push({
          vintageDate: vintageDateLabel,
          offset,
          index: i,
          code: 'INVALID_OBSERVATION_ENTRY',
          reason: 'Observation entry is not an object.',
        });
        continue;
      }

      const obsDate = typeof obs.date === 'string' ? obs.date.trim() : '';
      const realtimeStart = typeof obs.realtime_start === 'string' ? obs.realtime_start.trim() : '';
      const realtimeEnd = typeof obs.realtime_end === 'string' ? obs.realtime_end.trim() : '';

      if (!isValidIsoDate(obsDate)) {
        rejectedObservations.push({
          vintageDate: vintageDateLabel,
          offset,
          index: i,
          code: 'INVALID_OBSERVATION_DATE',
          reason: `Invalid observation date "${obsDate}".`,
        });
        continue;
      }
      if (obsDate < obsStart || obsDate > obsEnd) {
        rejectedObservations.push({
          vintageDate: vintageDateLabel,
          offset,
          index: i,
          obsDate,
          realtimeStart: realtimeStart || null,
          realtimeEnd: realtimeEnd || null,
          code: 'OUT_OF_RANGE_OBSERVATION_DATE',
          reason: `Observation date "${obsDate}" is outside requested observation window ${obsStart}..${obsEnd}.`,
        });
        continue;
      }
      if (!isValidIsoDate(realtimeStart)) {
        rejectedObservations.push({
          vintageDate: vintageDateLabel,
          offset,
          index: i,
          code: 'INVALID_VINTAGE_DATE',
          reason: `Invalid realtime_start date "${realtimeStart}".`,
        });
        continue;
      }
      if (!isValidIsoDate(realtimeEnd)) {
        rejectedObservations.push({
          vintageDate: vintageDateLabel,
          offset,
          index: i,
          code: 'INVALID_REALTIME_END',
          reason: `Missing or invalid realtime_end date "${realtimeEnd}" for (${obsDate}, realtime_start ${realtimeStart}).`,
        });
        continue;
      }
      if (realtimeEnd < realtimeStart) {
        rejectedObservations.push({
          vintageDate: vintageDateLabel,
          offset,
          index: i,
          code: 'INVERTED_REALTIME_INTERVAL',
          reason: `realtime_end (${realtimeEnd}) precedes realtime_start (${realtimeStart}) for observation date "${obsDate}".`,
        });
        continue;
      }
      // Enforce realtime interval coverage BEFORE counting accepted intervals so mid-run
      // forensic manifests never classify disjoint/out-of-range rows as usable observations.
      if (vintageDateLabel !== null) {
        if (!(realtimeStart <= vintageDateLabel && vintageDateLabel <= realtimeEnd)) {
          rejectedObservations.push({
            vintageDate: vintageDateLabel,
            offset,
            index: i,
            obsDate,
            realtimeStart,
            realtimeEnd,
            code: 'OUT_OF_RANGE_REALTIME_INTERVAL',
            reason: `Returned interval ${realtimeStart}..${realtimeEnd} for "${obsDate}" does not cover requested vintage date ${vintageDateLabel}.`,
          });
          continue;
        }
      } else if (realtimeEnd < rtStart || realtimeStart > rtEnd) {
        rejectedObservations.push({
          vintageDate: null,
          offset,
          index: i,
          obsDate,
          realtimeStart,
          realtimeEnd,
          code: 'OUT_OF_RANGE_REALTIME_INTERVAL',
          reason: `Interval ${realtimeStart}..${realtimeEnd} for "${obsDate}" is completely outside requested realtime window ${rtStart}..${rtEnd}.`,
        });
        continue;
      }

      let csvValue = '';
      let isMissing = false;
      if (obs.value === undefined || obs.value === null) {
        csvValue = '';
        isMissing = true;
      } else if (typeof obs.value === 'string') {
        const rawVal = obs.value.trim();
        if (rawVal === '' || rawVal === '.') {
          csvValue = '';
          isMissing = true;
        } else if (!isStrictNumericString(rawVal)) {
          rejectedObservations.push({
            vintageDate: vintageDateLabel,
            offset,
            index: i,
            code: 'INVALID_OBSERVATION_VALUE',
            reason: `Non-numeric observation value "${redactSecrets(rawVal, apiKey)}" for (${obsDate}, ${realtimeStart}).`,
          });
          continue;
        } else {
          csvValue = rawVal;
        }
      } else if (typeof obs.value === 'number' && Number.isFinite(obs.value)) {
        csvValue = String(obs.value);
      } else {
        rejectedObservations.push({
          vintageDate: vintageDateLabel,
          offset,
          index: i,
          code: 'INVALID_OBSERVATION_VALUE',
          reason: `Non-scalar observation value of type "${Array.isArray(obs.value) ? 'array' : typeof obs.value}" for (${obsDate}, ${realtimeStart}).`,
        });
        continue;
      }

      intervals.push({
        obsDate,
        realtimeStart,
        realtimeEnd,
        value: csvValue,
        isMissing,
        offset,
        index: i,
      });
      acceptedIntervalStats.count += 1;
      if (isMissing) {
        acceptedIntervalStats.missingCount += 1;
      } else {
        acceptedIntervalStats.usableNumericCount += 1;
      }
    }

    const returned = body.observations.length;
    if (expectedCount !== null) {
      const nextOffset = offset + returned;
      if (nextOffset > expectedCount) {
        throw new Error(
          `Incomplete or inconsistent API response: received more rows (${nextOffset}) than reported count (${expectedCount}).`,
        );
      }
      if (returned === 0 && nextOffset < expectedCount) {
        throw new Error(
          `Incomplete API pagination: stopped at offset ${offset} of ${expectedCount} reported rows.`,
        );
      }
      offset = nextOffset;
      if (offset >= expectedCount) break;
    } else {
      if (returned === 0 || returned < limit) break;
      offset += returned;
    }

    await sleep(pageDelayMs);
  }

  return { intervals, expectedCount };
}

// === CLI ENTRYPOINT ===
let parsed;
try {
  parsed = parseArgs({
    options: {
      series: { type: 'string' },
      'observation-start': { type: 'string' },
      'observation-end': { type: 'string' },
      'realtime-start': { type: 'string' },
      'realtime-end': { type: 'string' },
      'vintage-dates': { type: 'string' },
      'output-dir': { type: 'string' },
      'env-file': { type: 'string' },
      limit: { type: 'string' },
      'timeout-ms': { type: 'string' },
      'max-retries': { type: 'string' },
      'retry-base-delay-ms': { type: 'string' },
      'page-delay-ms': { type: 'string' },
      'api-base-url': { type: 'string' },
      'allow-loopback-test-url': { type: 'boolean', default: false },
      'allow-rejected-observations': { type: 'boolean', default: false },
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

for (const key of ['series', 'observation-start', 'observation-end', 'output-dir']) {
  if (!args[key] || args[key].trim().length === 0) {
    fail(`Missing required argument --${key}.\n\n${USAGE}`);
  }
}

const seriesId = args.series.trim().toUpperCase();
if (!ALLOWED_SERIES.has(seriesId)) {
  fail(`--series must be one of ${Array.from(ALLOWED_SERIES).join(', ')} (received "${args.series}").`);
}

const obsStart = args['observation-start'].trim();
const obsEnd = args['observation-end'].trim();
for (const [label, value] of [
  ['--observation-start', obsStart],
  ['--observation-end', obsEnd],
]) {
  if (!isValidIsoDate(value)) {
    fail(`${label} must be a valid calendar date YYYY-MM-DD (received "${value}").`);
  }
}
if (obsStart > obsEnd) {
  fail(`--observation-start (${obsStart}) must be <= --observation-end (${obsEnd}).`);
}

let vintageDatesList = null;
if (args['vintage-dates'] !== undefined) {
  const parts = args['vintage-dates']
    .split(',')
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
  if (parts.length === 0) {
    fail('--vintage-dates cannot be empty when specified.');
  }
  for (const vd of parts) {
    if (!isValidIsoDate(vd)) {
      fail(`Invalid date "${vd}" in --vintage-dates; expected YYYY-MM-DD.`);
    }
  }
  vintageDatesList = Array.from(new Set(parts)).sort();
}

let rtStart = null;
let rtEnd = null;
if (vintageDatesList) {
  if (args['realtime-start'] !== undefined || args['realtime-end'] !== undefined) {
    fail('Do not combine --vintage-dates with --realtime-start or --realtime-end; use one mode per invocation.');
  }
  rtStart = vintageDatesList[0];
  rtEnd = vintageDatesList[vintageDatesList.length - 1];
} else {
  for (const key of ['realtime-start', 'realtime-end']) {
    if (!args[key] || args[key].trim().length === 0) {
      fail(`Missing required argument --${key} (required when --vintage-dates is not supplied).\n\n${USAGE}`);
    }
  }
  rtStart = args['realtime-start'].trim();
  rtEnd = args['realtime-end'].trim();
  for (const [label, value] of [
    ['--realtime-start', rtStart],
    ['--realtime-end', rtEnd],
  ]) {
    if (!isValidIsoDate(value)) {
      fail(`${label} must be a valid calendar date YYYY-MM-DD (received "${value}").`);
    }
  }
  if (rtStart > rtEnd) {
    fail(`--realtime-start (${rtStart}) must be <= --realtime-end (${rtEnd}).`);
  }
}

const limit = parseIntInRange('limit', args.limit, 10_000, 1, 100_000);
const timeoutMs = parseIntInRange('timeout-ms', args['timeout-ms'], 15_000, 100, 120_000);
const maxRetries = parseIntInRange('max-retries', args['max-retries'], 3, 0, 5);
const retryBaseDelayMs = parseIntInRange('retry-base-delay-ms', args['retry-base-delay-ms'], 500, 0, 30_000);
const pageDelayMs = parseIntInRange('page-delay-ms', args['page-delay-ms'], 250, 0, 60_000);
const apiBaseUrl = validateApiBaseUrl(args['api-base-url']?.trim() || DEFAULT_API_ORIGIN, args['allow-loopback-test-url']);

const localWorkspaceRoot = path.resolve(process.cwd(), 'local-backtest-data');
const outputDir = resolveInsideLocalWorkspace(args['output-dir'].trim(), localWorkspaceRoot, '--output-dir');
const defaultEnvPath = path.join(localWorkspaceRoot, '.env');
const envFilePath = args['env-file']
  ? resolveInsideLocalWorkspace(args['env-file'].trim(), localWorkspaceRoot, '--env-file')
  : defaultEnvPath;

const apiKey = resolveFredApiKey(envFilePath);
if (!apiKey) {
  fail(
    'FRED_API_KEY is not configured. Add FRED_API_KEY=<your-key> to local-backtest-data/.env (never use VITE_* prefixes or commit .env).',
  );
}
if (/\s/.test(apiKey)) {
  fail('FRED_API_KEY contains whitespace; remove quotes/spaces in local-backtest-data/.env.', apiKey);
}

const allowRejectedObservations = Boolean(args['allow-rejected-observations']);
const isModeB = Boolean(vintageDatesList);
const vintageSnapshotMode = isModeB
  ? 'per_vintage_output_type_1'
  : 'interval_expanded_from_output_type_1';
const snapshotSemantics = isModeB
  ? 'point_in_time_as_of_vintage_not_first_release'
  : 'interval_expanded_history';

const pages = [];
const rejectedObservations = [];
const rawReceivedCounter = { count: 0 };
const acceptedIntervalStats = {
  count: 0,
  usableNumericCount: 0,
  missingCount: 0,
};
const dedupIntervalStats = {
  count: 0,
  usableNumericCount: 0,
  missingCount: 0,
};
const sortedRows = [];
const observationsByKey = new Map();
let totalRetries = 0;
let reportedTotalCount = null;
let rawAcceptedIntervalCount = 0;
let duplicateRawIntervalCount = 0;
let deduplicatedIntervalCount = 0;
let deduplicatedMissingIntervalCount = 0;
let missingValueCount = 0;
let clampedStartBoundaryRowCount = 0;
let preWindowStartClampedCount = 0;

const modeACsvFileName = `${seriesId}_vintages.csv`;
const modeBCsvFileName = `${seriesId}_point_in_time_snapshots.csv`;
const activeCsvFileName = isModeB ? modeBCsvFileName : modeACsvFileName;
const alternateCsvFileName = isModeB ? modeACsvFileName : modeBCsvFileName;
const activeCsvFilePath = path.join(outputDir, activeCsvFileName);
const alternateCsvFilePath = path.join(outputDir, alternateCsvFileName);
const activeManifestFilePath = path.join(outputDir, `${seriesId}_retrieval_manifest.json`);

function computeRejectionCountsByCode(list) {
  const counts = {};
  for (const entry of list) {
    counts[entry.code] = (counts[entry.code] ?? 0) + 1;
  }
  return counts;
}

function removeStaleSeriesCsvs({ includeActive }) {
  const targets = includeActive
    ? [
        { fileName: activeCsvFileName, filePath: activeCsvFilePath },
        { fileName: alternateCsvFileName, filePath: alternateCsvFilePath },
      ]
    : [{ fileName: alternateCsvFileName, filePath: alternateCsvFilePath }];
  const removed = [];
  const errors = [];
  for (const target of targets) {
    if (!existsSync(target.filePath)) continue;
    try {
      rmSync(target.filePath, { force: true });
      removed.push(target.fileName);
    } catch (err) {
      errors.push(`Cannot remove stale CSV "${target.filePath}": ${redactSecrets(err?.message ?? String(err), apiKey)}`);
    }
  }
  return { removed, errors };
}

function recordExpandedRow(obsDate, vintageDate, csvValue, isMissing) {
  const key = `${obsDate}::${vintageDate}`;
  if (observationsByKey.has(key)) {
    const existing = observationsByKey.get(key);
    if (existing.value !== csvValue) {
      throw new Error(
        `Conflicting overlapping observations for (${obsDate}, vintage ${vintageDate}): "${existing.value}" vs "${csvValue}".`,
      );
    }
    return;
  }
  const row = {
    observation_date: obsDate,
    vintage_date: vintageDate,
    value: csvValue,
  };
  observationsByKey.set(key, row);
  sortedRows.push(row);
  if (isMissing) {
    missingValueCount += 1;
  }
}

try {
  mkdirSync(outputDir, { recursive: true });

  if (vintageDatesList) {
    // Mode B: Query each requested vintage date cleanly with realtime_start=V&realtime_end=V (output_type=1).
    let totalCountSum = 0;
    let allHaveCount = true;
    for (let idx = 0; idx < vintageDatesList.length; idx += 1) {
      const vintageDate = vintageDatesList[idx];
      const windowRes = await fetchPaginatedWindow({
        apiBaseUrl,
        seriesId,
        obsStart,
        obsEnd,
        rtStart: vintageDate,
        rtEnd: vintageDate,
        limit,
        timeoutMs,
        maxRetries,
        retryBaseDelayMs,
        pageDelayMs,
        apiKey,
        outputDir,
        rawFilePrefix: `${seriesId}_vintage_${vintageDate}`,
        vintageDateLabel: vintageDate,
        pages,
        rejectedObservations,
        acceptedIntervalStats,
        rawReceivedCounter,
        onRetries: (n) => { totalRetries += n; },
      });
      if (windowRes.expectedCount === null) {
        allHaveCount = false;
      } else {
        totalCountSum += windowRes.expectedCount;
      }
      const dedupVintageIntervals = new Map();
      for (const interval of windowRes.intervals) {
        rawAcceptedIntervalCount += 1;
        const rawKey = `${interval.obsDate}::${interval.realtimeStart}::${interval.realtimeEnd}`;
        if (dedupVintageIntervals.has(rawKey)) {
          const existing = dedupVintageIntervals.get(rawKey);
          if (existing.value !== interval.value) {
            throw new Error(
              `Conflicting duplicate interval for (${interval.obsDate}, ${interval.realtimeStart}..${interval.realtimeEnd}): "${existing.value}" vs "${interval.value}".`,
            );
          }
          duplicateRawIntervalCount += 1;
          continue;
        }
        dedupVintageIntervals.set(rawKey, interval);
      }
      // Compute diagnostic counts strictly after deduplication.
      for (const interval of dedupVintageIntervals.values()) {
        deduplicatedIntervalCount += 1;
        dedupIntervalStats.count += 1;
        if (interval.isMissing) {
          deduplicatedMissingIntervalCount += 1;
          dedupIntervalStats.missingCount += 1;
        } else {
          dedupIntervalStats.usableNumericCount += 1;
        }
        if (interval.realtimeStart === vintageDate) clampedStartBoundaryRowCount += 1;
        recordExpandedRow(interval.obsDate, vintageDate, interval.value, interval.isMissing);
      }
      if (idx + 1 < vintageDatesList.length) {
        await sleep(pageDelayMs);
      }
    }
    reportedTotalCount = allHaveCount ? totalCountSum : null;
  } else {
    // Mode A: Query real-time range with output_type=1 and expand [realtime_start, realtime_end] intervals
    // strictly inside [rtStart, rtEnd] so every snapshot is complete (output_type=2 semantics).
    const windowRes = await fetchPaginatedWindow({
      apiBaseUrl,
      seriesId,
      obsStart,
      obsEnd,
      rtStart,
      rtEnd,
      limit,
      timeoutMs,
      maxRetries,
      retryBaseDelayMs,
      pageDelayMs,
      apiKey,
      outputDir,
      rawFilePrefix: seriesId,
      vintageDateLabel: null,
      pages,
      rejectedObservations,
      acceptedIntervalStats,
      rawReceivedCounter,
      onRetries: (n) => { totalRetries += n; },
    });
    reportedTotalCount = windowRes.expectedCount;

    const dedupRawIntervals = new Map();
    for (const interval of windowRes.intervals) {
      rawAcceptedIntervalCount += 1;
      const rawKey = `${interval.obsDate}::${interval.realtimeStart}::${interval.realtimeEnd}`;
      if (dedupRawIntervals.has(rawKey)) {
        const existing = dedupRawIntervals.get(rawKey);
        if (existing.value !== interval.value) {
          throw new Error(
            `Conflicting duplicate interval for (${interval.obsDate}, ${interval.realtimeStart}..${interval.realtimeEnd}): "${existing.value}" vs "${interval.value}".`,
          );
        }
        duplicateRawIntervalCount += 1;
        continue;
      }
      dedupRawIntervals.set(rawKey, interval);
    }

    // Compute diagnostic counts and snapshot vintage dates strictly after deduplication.
    const activeIntervals = Array.from(dedupRawIntervals.values());
    deduplicatedIntervalCount = activeIntervals.length;
    const vintageDateSet = new Set();
    for (const interval of activeIntervals) {
      dedupIntervalStats.count += 1;
      if (interval.isMissing) {
        deduplicatedMissingIntervalCount += 1;
        dedupIntervalStats.missingCount += 1;
      } else {
        dedupIntervalStats.usableNumericCount += 1;
      }
      if (interval.realtimeStart < rtStart) {
        clampedStartBoundaryRowCount += 1;
        preWindowStartClampedCount += 1;
        vintageDateSet.add(rtStart);
      } else {
        if (interval.realtimeStart === rtStart) {
          clampedStartBoundaryRowCount += 1;
        }
        vintageDateSet.add(interval.realtimeStart);
      }
    }

    const snapshotVintages = Array.from(vintageDateSet).sort();
    for (const vintageDate of snapshotVintages) {
      for (const interval of activeIntervals) {
        if (interval.realtimeStart <= vintageDate && vintageDate <= interval.realtimeEnd) {
          recordExpandedRow(interval.obsDate, vintageDate, interval.value, interval.isMissing);
        }
      }
    }
  }
} catch (err) {
  const safeError = redactSecrets(err?.message ?? String(err), apiKey);
  // Always clean stale tool-owned CSVs (both modes for this seriesId) and persist a forensic
  // FAILED_FETCH_ERROR manifest even for page-zero failures. Never silently swallow I/O errors.
  if (existsSync(outputDir)) {
    const { removed: staleRemovedOnErr, errors: cleanupErrorsOnErr } = removeStaleSeriesCsvs({
      includeActive: true,
    });
    const rejectionCountsOnErr = computeRejectionCountsByCode(rejectedObservations);
    const hasExpandedRowsOnErr = sortedRows.length > 0;
    const hasDedupOnErr = dedupIntervalStats.count > 0;
    const partialUsableOnErr = sortedRows.length - missingValueCount;
    const partialUniqueVintagesOnErr = new Set(sortedRows.map((r) => r.vintage_date)).size;
    const effectiveCountOnErr = hasExpandedRowsOnErr
      ? sortedRows.length
      : hasDedupOnErr
        ? dedupIntervalStats.count
        : acceptedIntervalStats.count;
    const effectiveUsableOnErr = hasExpandedRowsOnErr
      ? partialUsableOnErr
      : hasDedupOnErr
        ? dedupIntervalStats.usableNumericCount
        : acceptedIntervalStats.usableNumericCount;
    const isEmptyOnErr = effectiveCountOnErr === 0;
    const allMissingOnErr = effectiveCountOnErr > 0 && effectiveUsableOnErr === 0;
    const hasUsableOnErr = effectiveUsableOnErr > 0;
    const warningsOnErr = [
      {
        code: pages.length > 0 ? 'FETCH_ERROR_WITH_PARTIAL_RAW_PAGES' : 'FETCH_ERROR_PAGE_ZERO',
        severity: 'error',
        count: pages.length,
        message: `Run aborted after persisting ${pages.length} raw page(s): ${safeError}`,
      },
    ];
    if (staleRemovedOnErr.length > 0) {
      warningsOnErr.push({
        code: 'STALE_CSV_REMOVED',
        severity: 'warning',
        count: staleRemovedOnErr.length,
        message: `Removed pre-existing stale CSV file(s) for ${seriesId}: ${staleRemovedOnErr.join(', ')}.`,
      });
    }
    for (const cleanupErr of cleanupErrorsOnErr) {
      warningsOnErr.push({
        code: 'STALE_CSV_CLEANUP_FAILED',
        severity: 'error',
        count: 1,
        message: cleanupErr,
      });
      console.error(`[fetch-alfred-local] ERROR: ${cleanupErr}`);
    }
    for (const w of warningsOnErr) {
      if (w.code === 'STALE_CSV_REMOVED') {
        console.error(`[fetch-alfred-local] WARNING: ${w.code} (${w.count}): ${w.message}`);
      }
    }
    const forensicManifest = {
      schemaVersion: '1.1',
      tool: 'fetch-alfred-local.mjs',
      status: 'FAILED_FETCH_ERROR',
      error: safeError,
      seriesId,
      publicSeriesUrl: `https://alfred.stlouisfed.org/series?id=${seriesId}`,
      vintageSnapshotMode,
      snapshotSemantics,
      isIncompleteDataset: true,
      isEmptyDataset: isEmptyOnErr,
      allValuesMissing: allMissingOnErr,
      hasUsableNumericObservation: hasUsableOnErr,
      usableNumericObservationCount: effectiveUsableOnErr,
      allowRejectedObservationsUsed: allowRejectedObservations,
      firstReleaseDatingVerified: false,
      safeForAutomaticFirstReleaseNormalization: false,
      intradayPublicationTimingVerified: false,
      requestedRange: {
        observationStart: obsStart,
        observationEnd: obsEnd,
        realtimeStart: rtStart,
        realtimeEnd: rtEnd,
        vintageDates: vintageDatesList,
      },
      pagination: {
        limit,
        pageCount: pages.length,
        reportedTotalCount,
        totalRetries,
      },
      acceptedDiagnostics: {
        rawReceivedObservationCount: rawReceivedCounter.count,
        validInRangeIntervalCount: acceptedIntervalStats.count,
        deduplicatedIntervalCount: dedupIntervalStats.count,
        acceptedIntervalCount: acceptedIntervalStats.count,
        acceptedUsableNumericIntervalCount: acceptedIntervalStats.usableNumericCount,
        acceptedMissingIntervalCount: acceptedIntervalStats.missingCount,
        partialExpandedRowCount: sortedRows.length,
        partialExpandedMissingRowCount: missingValueCount,
        partialExpandedUsableRowCount: partialUsableOnErr,
        partialExpandedUniqueVintageCount: partialUniqueVintagesOnErr,
        note: 'Accepted/partial counts reflect valid in-range observations received before failure; rawReceivedObservationCount includes rejected entries. outputCsv.rowCount is 0 because no CSV was written.',
      },
      warnings: warningsOnErr,
      retrievedAtUtc: pages[pages.length - 1]?.retrievedAtUtc ?? new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
      rawPages: pages,
      outputCsv: {
        written: false,
        staleCsvRemoved: staleRemovedOnErr.length > 0,
        staleCsvRemovedFiles: staleRemovedOnErr,
        staleCsvCleanupErrors: cleanupErrorsOnErr,
        fileName: activeCsvFileName,
        relativePath: path.relative(localWorkspaceRoot, activeCsvFilePath).replaceAll('\\', '/'),
        sha256: null,
        rowCount: 0,
        uniqueVintageCount: 0,
        missingValueCount: 0,
        rawReceivedObservationCount: rawReceivedCounter.count,
        acceptedObservationCount: acceptedIntervalStats.count,
        acceptedUsableNumericObservationCount: acceptedIntervalStats.usableNumericCount,
        acceptedMissingObservationCount: acceptedIntervalStats.missingCount,
        rejectedObservationCount: rejectedObservations.length,
        rejectionCountsByCode: rejectionCountsOnErr,
      },
      rejectedObservations,
      securityAndIntegrity: {
        containsCredentials: false,
        apiKeyLoggedOrStored: false,
        viteVariablesUsed: false,
        consensusValueIncluded: false,
        sourcePublishedClockTimestampsIncluded: false,
        intradayPublicationTimingVerified: false,
        firstReleaseDatingVerified: false,
        safeForAutomaticFirstReleaseNormalization: false,
      },
    };
    try {
      writeFileAtomically(activeManifestFilePath, `${JSON.stringify(forensicManifest, null, 2)}\n`);
    } catch (manifestErr) {
      console.error(
        `[fetch-alfred-local] ERROR: Failed to write forensic manifest "${activeManifestFilePath}": ${redactSecrets(manifestErr?.message ?? String(manifestErr), apiKey)}`,
      );
    }
  }
  fail(safeError, apiKey);
}

sortedRows.sort(
  (a, b) =>
    a.vintage_date.localeCompare(b.vintage_date) ||
    a.observation_date.localeCompare(b.observation_date),
);

const csvLines = ['observation_date,vintage_date,value'];
for (const row of sortedRows) {
  csvLines.push(`${csvCell(row.observation_date)},${csvCell(row.vintage_date)},${csvCell(row.value)}`);
}
const csvContent = `${csvLines.join('\n')}\n`;
const csvFileName = activeCsvFileName;
const csvFilePath = activeCsvFilePath;
const manifestFilePath = activeManifestFilePath;

const rejectionCountsByCode = computeRejectionCountsByCode(rejectedObservations);
const usableNumericObservationCount = sortedRows.length - missingValueCount;
const isIncompleteDataset = rejectedObservations.length > 0;
const isEmptyDataset = sortedRows.length === 0;
const allValuesMissing = sortedRows.length > 0 && usableNumericObservationCount === 0;
const hasUsableNumericObservation = usableNumericObservationCount > 0;
const shouldWriteCsv = !isIncompleteDataset || allowRejectedObservations;
const firstReleaseDatingVerified =
  !isModeB &&
  hasUsableNumericObservation &&
  clampedStartBoundaryRowCount === 0 &&
  !isIncompleteDataset;
const safeForAutomaticFirstReleaseNormalization =
  !isModeB &&
  hasUsableNumericObservation &&
  clampedStartBoundaryRowCount === 0 &&
  !isIncompleteDataset;

const warnings = [];
if (isModeB) {
  warnings.push({
    code: 'POINT_IN_TIME_CLAMPED_VINTAGES',
    severity: 'warning',
    count: clampedStartBoundaryRowCount,
    message: `Mode B queries realtime_start=V&realtime_end=V per date, returning point-in-time as-of snapshots with vintage dates clamped to V (${clampedStartBoundaryRowCount} deduplicated row(s) with realtime_start===V). Do NOT pass ${csvFileName} directly to parse-alfred-local.mjs for first_release normalization.`,
  });
} else if (clampedStartBoundaryRowCount > 0) {
  warnings.push({
    code: 'CLAMPED_START_BOUNDARY',
    severity: 'warning',
    count: clampedStartBoundaryRowCount,
    message: `${clampedStartBoundaryRowCount} deduplicated interval(s) start at or before requestedRange.realtimeStart (${rtStart}) and may be clamped from earlier initial release dates (preWindowStartClampedCount=${preWindowStartClampedCount}). Widen --realtime-start or verify initial release dates independently; do not treat these rows as verified first releases.`,
  });
}
if (isEmptyDataset && !isIncompleteDataset) {
  warnings.push({
    code: 'EMPTY_DATASET',
    severity: 'warning',
    count: 0,
    message: 'No observations returned for the requested window; first-release dating is not verified and automatic first-release normalization is disabled.',
  });
} else if (allValuesMissing && !isIncompleteDataset) {
  warnings.push({
    code: 'ALL_VALUES_MISSING',
    severity: 'warning',
    count: sortedRows.length,
    message: `All ${sortedRows.length} expanded observation row(s) have missing values (no usable numeric observations); first-release dating is not verified and automatic first-release normalization is disabled.`,
  });
}
if (isIncompleteDataset && allowRejectedObservations) {
  warnings.push({
    code: 'REJECTED_OBSERVATIONS_PRESENT',
    severity: 'warning',
    count: rejectedObservations.length,
    message: `${rejectedObservations.length} observation(s) were rejected and excluded because --allow-rejected-observations was supplied. Dataset is INCOMPLETE and unsafe for automatic first-release normalization.`,
  });
}

// Remove stale tool-owned CSVs for THIS series only: both modes when failing closed,
// or the alternate mode file on write so two conflicting mode CSVs never share one manifest.
const { removed: staleCsvRemovedFiles, errors: staleCsvCleanupErrors } = removeStaleSeriesCsvs({
  includeActive: !shouldWriteCsv,
});
if (staleCsvCleanupErrors.length > 0) {
  const cleanupWarnings = staleCsvCleanupErrors.map((cleanupErr) => ({
    code: 'STALE_CSV_CLEANUP_FAILED',
    severity: 'error',
    count: 1,
    message: cleanupErr,
  }));
  // When aborting with FAILED_STALE_CSV_CLEANUP (outputCsv.written=false), also remove any
  // pre-existing active-mode CSV so no stale output lingers beside the failure manifest.
  if (shouldWriteCsv && existsSync(activeCsvFilePath)) {
    try {
      rmSync(activeCsvFilePath, { force: true });
      staleCsvRemovedFiles.push(activeCsvFileName);
      cleanupWarnings.push({
        code: 'STALE_CSV_REMOVED',
        severity: 'warning',
        count: 1,
        message: `Removed pre-existing active-mode CSV "${activeCsvFileName}" while aborting with FAILED_STALE_CSV_CLEANUP.`,
      });
      console.error(
        `[fetch-alfred-local] WARNING: STALE_CSV_REMOVED (1): Removed pre-existing active-mode CSV "${activeCsvFileName}" while aborting with FAILED_STALE_CSV_CLEANUP.`,
      );
    } catch (activeRmErr) {
      const msg = `Cannot remove stale CSV "${activeCsvFilePath}": ${redactSecrets(activeRmErr?.message ?? String(activeRmErr), apiKey)}`;
      staleCsvCleanupErrors.push(msg);
      cleanupWarnings.push({
        code: 'STALE_CSV_CLEANUP_FAILED',
        severity: 'error',
        count: 1,
        message: msg,
      });
      console.error(`[fetch-alfred-local] ERROR: ${msg}`);
    }
  }
  const cleanupForensicManifest = {
    schemaVersion: '1.1',
    tool: 'fetch-alfred-local.mjs',
    status: 'FAILED_STALE_CSV_CLEANUP',
    error: staleCsvCleanupErrors.join('; '),
    seriesId,
    publicSeriesUrl: `https://alfred.stlouisfed.org/series?id=${seriesId}`,
    vintageSnapshotMode,
    snapshotSemantics,
    isIncompleteDataset: true,
    isEmptyDataset,
    allValuesMissing,
    hasUsableNumericObservation,
    usableNumericObservationCount,
    allowRejectedObservationsUsed: allowRejectedObservations,
    firstReleaseDatingVerified: false,
    safeForAutomaticFirstReleaseNormalization: false,
    intradayPublicationTimingVerified: false,
    requestedRange: {
      observationStart: obsStart,
      observationEnd: obsEnd,
      realtimeStart: rtStart,
      realtimeEnd: rtEnd,
      vintageDates: vintageDatesList,
    },
    pagination: {
      limit,
      pageCount: pages.length,
      reportedTotalCount,
      totalRetries,
    },
    acceptedDiagnostics: {
      rawReceivedObservationCount: rawReceivedCounter.count,
      validInRangeIntervalCount: acceptedIntervalStats.count,
      deduplicatedIntervalCount: dedupIntervalStats.count,
      acceptedIntervalCount: acceptedIntervalStats.count,
      acceptedUsableNumericIntervalCount: acceptedIntervalStats.usableNumericCount,
      acceptedMissingIntervalCount: acceptedIntervalStats.missingCount,
      partialExpandedRowCount: sortedRows.length,
      partialExpandedMissingRowCount: missingValueCount,
      partialExpandedUsableRowCount: usableNumericObservationCount,
      partialExpandedUniqueVintageCount: new Set(sortedRows.map((r) => r.vintage_date)).size,
      note: 'Accepted/partial counts reflect valid in-range observations received before cleanup failure; rawReceivedObservationCount includes rejected entries. outputCsv.rowCount is 0 because no CSV was written.',
    },
    warnings: [...warnings, ...cleanupWarnings],
    retrievedAtUtc: pages[pages.length - 1]?.retrievedAtUtc ?? new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
    rawPages: pages,
    outputCsv: {
      written: false,
      staleCsvRemoved: staleCsvRemovedFiles.length > 0,
      staleCsvRemovedFiles,
      staleCsvCleanupErrors,
      fileName: activeCsvFileName,
      relativePath: path.relative(localWorkspaceRoot, activeCsvFilePath).replaceAll('\\', '/'),
      sha256: null,
      rowCount: 0,
      uniqueVintageCount: 0,
      missingValueCount: 0,
      rawReceivedObservationCount: rawReceivedCounter.count,
      acceptedObservationCount: acceptedIntervalStats.count,
      acceptedUsableNumericObservationCount: acceptedIntervalStats.usableNumericCount,
      acceptedMissingObservationCount: acceptedIntervalStats.missingCount,
      rejectedObservationCount: rejectedObservations.length,
      rejectionCountsByCode,
    },
    rejectedObservations,
    securityAndIntegrity: {
      containsCredentials: false,
      apiKeyLoggedOrStored: false,
      viteVariablesUsed: false,
      consensusValueIncluded: false,
      sourcePublishedClockTimestampsIncluded: false,
      intradayPublicationTimingVerified: false,
      firstReleaseDatingVerified: false,
      safeForAutomaticFirstReleaseNormalization: false,
    },
  };
  try {
    writeFileAtomically(manifestFilePath, `${JSON.stringify(cleanupForensicManifest, null, 2)}\n`);
  } catch (manifestErr) {
    console.error(
      `[fetch-alfred-local] ERROR: Failed to write cleanup failure manifest "${manifestFilePath}": ${redactSecrets(manifestErr?.message ?? String(manifestErr), apiKey)}`,
    );
  }
  fail(staleCsvCleanupErrors.join('; '), apiKey);
}
const staleCsvRemoved = staleCsvRemovedFiles.length > 0;
if (staleCsvRemoved) {
  warnings.push({
    code: 'STALE_CSV_REMOVED',
    severity: 'warning',
    count: staleCsvRemovedFiles.length,
    message: `Removed pre-existing stale CSV file(s) for ${seriesId} from "${outputDir}": ${staleCsvRemovedFiles.join(', ')}.`,
  });
}

let status;
if (isIncompleteDataset && !allowRejectedObservations) {
  status = 'FAILED_WITH_REJECTED_OBSERVATIONS';
} else if (isIncompleteDataset && allowRejectedObservations) {
  status = 'COMPLETED_WITH_REJECTIONS';
} else if (warnings.length > 0) {
  status = 'COMPLETED_WITH_WARNINGS';
} else {
  status = 'COMPLETED_CLEAN';
}

const uniqueVintages = new Set(sortedRows.map((r) => r.vintage_date)).size;
const manifest = {
  schemaVersion: '1.1',
  tool: 'fetch-alfred-local.mjs',
  status,
  seriesId,
  publicSeriesUrl: `https://alfred.stlouisfed.org/series?id=${seriesId}`,
  vintageSnapshotMode,
  snapshotSemantics,
  isIncompleteDataset,
  isEmptyDataset,
  allValuesMissing,
  hasUsableNumericObservation,
  usableNumericObservationCount,
  allowRejectedObservationsUsed: allowRejectedObservations,
  firstReleaseDatingVerified,
  safeForAutomaticFirstReleaseNormalization,
  intradayPublicationTimingVerified: false,
  requestedRange: {
    observationStart: obsStart,
    observationEnd: obsEnd,
    realtimeStart: rtStart,
    realtimeEnd: rtEnd,
    vintageDates: vintageDatesList,
  },
  pagination: {
    limit,
    pageCount: pages.length,
    reportedTotalCount,
    totalRetries,
  },
  snapshotDiagnostics: {
    rawReceivedObservationCount: rawReceivedCounter.count,
    rawAcceptedIntervalCount,
    duplicateRawIntervalCount,
    rawIntervalCount: deduplicatedIntervalCount,
    deduplicatedIntervalCount,
    deduplicatedMissingIntervalCount,
    rawMissingValueCount: deduplicatedMissingIntervalCount,
    legacyAliasNote: 'rawIntervalCount and rawMissingValueCount are legacy compatibility aliases for deduplicatedIntervalCount and deduplicatedMissingIntervalCount (post-deduplication).',
    expandedRowCount: sortedRows.length,
    missingValueCount,
    usableNumericObservationCount,
    allValuesMissing,
    hasUsableNumericObservation,
    clampedStartBoundaryRowCount,
    preWindowStartClampedCount,
    firstReleaseDatingVerified,
    safeForAutomaticFirstReleaseNormalization,
    intradayPublicationTimingVerified: false,
    note: warnings.length > 0 ? warnings.map((w) => w.message).join(' ') : null,
  },
  warnings,
  retrievedAtUtc: pages[pages.length - 1]?.retrievedAtUtc ?? new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
  rawPages: pages,
  outputCsv: {
    written: shouldWriteCsv,
    staleCsvRemoved,
    staleCsvRemovedFiles,
    fileName: csvFileName,
    relativePath: path.relative(localWorkspaceRoot, csvFilePath).replaceAll('\\', '/'),
    sha256: shouldWriteCsv ? sha256Hex(Buffer.from(csvContent, 'utf8')) : null,
    rowCount: shouldWriteCsv ? sortedRows.length : 0,
    uniqueVintageCount: shouldWriteCsv ? uniqueVintages : 0,
    missingValueCount: shouldWriteCsv ? missingValueCount : 0,
    rejectedObservationCount: rejectedObservations.length,
    rejectionCountsByCode,
  },
  rejectedObservations,
  securityAndIntegrity: {
    containsCredentials: false,
    apiKeyLoggedOrStored: false,
    viteVariablesUsed: false,
    consensusValueIncluded: false,
    sourcePublishedClockTimestampsIncluded: false,
    intradayPublicationTimingVerified: false,
    firstReleaseDatingVerified,
    safeForAutomaticFirstReleaseNormalization,
    note: 'ALFRED vintage dates (YYYY-MM-DD) carry no intraday release clock time; verify sourcePublishedUtc separately before strict bundle build.',
  },
};

let csvWrittenThisRun = false;
try {
  if (shouldWriteCsv) {
    writeFileAtomically(csvFilePath, csvContent);
    csvWrittenThisRun = true;
  }
  writeFileAtomically(manifestFilePath, `${JSON.stringify(manifest, null, 2)}\n`);
} catch (err) {
  if (csvWrittenThisRun) {
    try {
      rmSync(csvFilePath, { force: true });
      console.error(
        `[fetch-alfred-local] WARNING: Rolled back newly written CSV "${csvFilePath}" after manifest write failure to avoid orphaned unmanifested output.`,
      );
    } catch (rollbackErr) {
      console.error(
        `[fetch-alfred-local] ERROR: Failed to roll back CSV "${csvFilePath}" after manifest write failure: ${redactSecrets(rollbackErr?.message ?? String(rollbackErr), apiKey)}`,
      );
    }
  }
  fail(`Cannot write output files in "${outputDir}": ${err.message}`, apiKey);
}

for (const w of warnings) {
  console.error(`[fetch-alfred-local] WARNING: ${w.code} (${w.count}): ${w.message}`);
}

if (!shouldWriteCsv) {
  const codeSummary = Object.entries(rejectionCountsByCode)
    .map(([code, count]) => `${code}=${count}`)
    .join(', ');
  fail(
    `Dataset incomplete: ${rejectedObservations.length} rejected observation(s) (${codeSummary}). CSV output withheld to prevent silent incomplete ingestion; manifest written to "${manifestFilePath}". Re-run with --allow-rejected-observations only for diagnostic triage.`,
    apiKey,
  );
}

const statusLabel = warnings.length > 0 ? 'OK_WITH_WARNINGS' : 'OK';
console.log(
  `[fetch-alfred-local] ${statusLabel}: ${seriesId} status=${status} mode=${vintageSnapshotMode} pages=${pages.length} dedupIntervals=${deduplicatedIntervalCount} dupRaw=${duplicateRawIntervalCount} rows=${sortedRows.length} vintages=${uniqueVintages} missing=${missingValueCount} usable=${usableNumericObservationCount} clampedStart=${clampedStartBoundaryRowCount} rejected=${rejectedObservations.length} -> ${csvFilePath}`,
);
