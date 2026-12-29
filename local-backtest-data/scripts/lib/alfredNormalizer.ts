import { OFFICIAL_SERIES_BY_ID } from '../../../src/config/officialSeriesMap';
import { USD_INDICATOR_REGISTRY } from '../../../src/data/usdIndicatorRegistry';
import { buildCanonicalReleaseId } from '../../../src/services/adminReleasePayloadBuilder';
import {
  parseStrictNullableNumber,
  stripUtf8Bom,
} from '../../../src/services/backtestDataLoader';
import type {
  AlfredNormalizationResult,
  AlfredVintageObservation,
  NormalizedVintageReleaseDraft,
  PipelineIssue,
} from './types';

/**
 * Pure ES2022 ALFRED vintage CSV normalizer (Phase 5 -> Stage 4 -> Step 4.2).
 * - Preserves rev 0 (first_release) and revised vintages separately.
 * - Reconstructs previousPeriodValue strictly within the same vintage date.
 * - Never fabricates consensus values (always null).
 * - Never sets sourcePublishedUtc from ALFRED vintage dates.
 * - Zero Node imports, zero network, zero Date.now(), zero Math.random().
 */

const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const MONTH_PERIOD_PATTERN = /^(\d{4})-(0[1-9]|1[0-2])$/;
const QUARTER_PERIOD_PATTERN = /^(\d{4})-Q([1-4])$/;
const VALUE_CHANGE_EPSILON = 1e-12;

function isValidIsoDate(dateStr: string): boolean {
  const m = ISO_DATE_PATTERN.exec(dateStr);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const ms = Date.UTC(year, month - 1, day);
  const check = new Date(ms);
  return (
    check.getUTCFullYear() === year &&
    check.getUTCMonth() === month - 1 &&
    check.getUTCDate() === day
  );
}

function parseCsvRows(rawCsv: string): { ok: true; rows: string[][] } | { ok: false; error: string } {
  const clean = stripUtf8Bom(rawCsv);
  const rows: string[][] = [];
  let row: string[] = [];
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
        return { ok: false, error: `Unexpected quote inside unquoted CSV field at index ${i}.` };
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
    return { ok: false, error: 'Unterminated quoted field in ALFRED CSV input.' };
  }
  row.push(field);
  if (row.some((c) => c.length > 0)) rows.push(row);
  return { ok: true, rows };
}

function compareCodeUnits(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/**
 * Converts an ISO observation date (`YYYY-MM-DD`) into the indicator's canonical
 * `referencePeriod` format (`YYYY-MM`, `YYYY-Qn`, or `YYYY-MM-DD`).
 */
export function toCanonicalReferencePeriod(
  rawDateOrPeriod: string,
  cadence: 'Monthly' | 'Quarterly' | 'Weekly' | 'Scheduled Cycle',
): string | null {
  const trimmed = rawDateOrPeriod.trim();
  if (cadence === 'Monthly') {
    if (MONTH_PERIOD_PATTERN.test(trimmed)) return trimmed;
    if (isValidIsoDate(trimmed)) return trimmed.slice(0, 7);
    return null;
  }
  if (cadence === 'Quarterly') {
    if (QUARTER_PERIOD_PATTERN.test(trimmed)) return trimmed;
    if (isValidIsoDate(trimmed)) {
      const month = Number(trimmed.slice(5, 7));
      const quarter = Math.floor((month - 1) / 3) + 1;
      return `${trimmed.slice(0, 4)}-Q${quarter}`;
    }
    return null;
  }
  return isValidIsoDate(trimmed) ? trimmed : null;
}

function getPreviousPeriodKey(
  period: string,
  cadence: 'Monthly' | 'Quarterly' | 'Weekly' | 'Scheduled Cycle',
): string | null {
  if (cadence === 'Monthly') {
    const m = MONTH_PERIOD_PATTERN.exec(period);
    if (!m) return null;
    const year = Number(m[1]);
    const month = Number(m[2]);
    const prevYear = month === 1 ? year - 1 : year;
    const prevMonth = month === 1 ? 12 : month - 1;
    return `${prevYear}-${String(prevMonth).padStart(2, '0')}`;
  }
  if (cadence === 'Quarterly') {
    const m = QUARTER_PERIOD_PATTERN.exec(period);
    if (!m) return null;
    const year = Number(m[1]);
    const q = Number(m[2]);
    const prevYear = q === 1 ? year - 1 : year;
    const prevQ = q === 1 ? 4 : q - 1;
    return `${prevYear}-Q${prevQ}`;
  }
  if (cadence === 'Weekly') {
    if (!isValidIsoDate(period)) return null;
    const ms = Date.parse(`${period}T00:00:00Z`) - 7 * 24 * 60 * 60 * 1000;
    return new Date(ms).toISOString().slice(0, 10);
  }
  return null;
}

/**
 * Parses a long-form ALFRED vintage CSV with required headers:
 * `observation_date,vintage_date,value`
 */
export function parseAlfredVintageCsv(rawCsv: string): {
  ok: boolean;
  observations: AlfredVintageObservation[];
  issues: PipelineIssue[];
} {
  const issues: PipelineIssue[] = [];
  const parsed = parseCsvRows(rawCsv);
  if (!parsed.ok) {
    return {
      ok: false,
      observations: [],
      issues: [{ severity: 'error', code: 'CSV_PARSE_ERROR', entityId: null, message: parsed.error }],
    };
  }
  if (parsed.rows.length === 0) {
    return {
      ok: false,
      observations: [],
      issues: [{ severity: 'error', code: 'CSV_EMPTY', entityId: null, message: 'ALFRED CSV contains no rows.' }],
    };
  }

  const header = parsed.rows[0].map((h) => h.trim());
  const obsIdx = header.indexOf('observation_date');
  const vinIdx = header.indexOf('vintage_date');
  const valIdx = header.indexOf('value');

  if (obsIdx < 0 || vinIdx < 0 || valIdx < 0) {
    return {
      ok: false,
      observations: [],
      issues: [
        {
          severity: 'error',
          code: 'CSV_MISSING_HEADER',
          entityId: null,
          message: 'ALFRED CSV requires headers: observation_date, vintage_date, value.',
        },
      ],
    };
  }

  const observations: AlfredVintageObservation[] = [];
  for (let i = 1; i < parsed.rows.length; i += 1) {
    const row = parsed.rows[i];
    if (row.length !== header.length) {
      issues.push({
        severity: 'error',
        code: 'CSV_COLUMN_COUNT_MISMATCH',
        entityId: `row:${i + 1}`,
        message: `Row ${i + 1} has ${row.length} columns; expected ${header.length}.`,
      });
      continue;
    }
    observations.push({
      referencePeriod: row[obsIdx].trim(),
      vintageDate: row[vinIdx].trim(),
      rawValue: row[valIdx].trim(),
    });
  }

  const hasError = issues.some((x) => x.severity === 'error');
  return { ok: !hasError, observations, issues };
}

export interface NormalizeAlfredVintagesParams {
  indicatorId: string;
  observations: readonly AlfredVintageObservation[];
  sourceName: string;
  sourceUrl: string;
  /** Optional lower/upper filter on canonical referencePeriod (inclusive, lexicographic). */
  startPeriod?: string;
  endPeriod?: string;
  /** Optional decimal rounding precision for derived transforms (e.g., 2 for MoM %). */
  derivedPrecisionDecimals?: number;
}

function roundTo(val: number, decimals: number | undefined): number {
  if (decimals === undefined || val === 0 || !Number.isFinite(val)) return val;
  const factor = 10 ** decimals;
  const sign = val < 0 ? -1 : 1;
  const absScaled = Math.abs(val) * factor;
  // Symmetric half-away-from-zero; tolerance bridges IEEE-754 cancellation drift (e.g. (98.995 - 100) / 100 * 100 = -1.0049999999999955).
  const eps = Math.max(1e-10, Number.EPSILON * absScaled * 16);
  const result = sign * (Math.floor(absScaled + 0.5 + eps) / factor);
  return Object.is(result, -0) ? 0 : result;
}

/**
 * Normalizes ALFRED vintage observations into separate first-release and revised
 * release drafts using the indicator's exact canonical transformation.
 */
export function normalizeAlfredVintages(
  params: NormalizeAlfredVintagesParams,
): AlfredNormalizationResult {
  const issues: PipelineIssue[] = [];
  const reg = USD_INDICATOR_REGISTRY.find((r) => r.id === params.indicatorId);
  const off = OFFICIAL_SERIES_BY_ID[params.indicatorId];

  if (!reg || !off) {
    return {
      ok: false,
      releases: [],
      issues: [
        {
          severity: 'error',
          code: 'INVALID_INDICATOR_ID',
          entityId: params.indicatorId,
          message: `Indicator "${params.indicatorId}" is not in the canonical registry.`,
        },
      ],
    };
  }

  if (!off.alfredVintageSupported || !off.fredSeriesId) {
    return {
      ok: false,
      releases: [],
      issues: [
        {
          severity: 'error',
          code: 'ALFRED_VINTAGE_UNSUPPORTED',
          entityId: params.indicatorId,
          message: `Indicator "${params.indicatorId}" is not approved for automatic ALFRED vintage normalization.`,
        },
      ],
    };
  }

  if (
    off.observationTransform !== 'direct_reported' &&
    off.observationTransform !== 'period_over_period_change' &&
    off.observationTransform !== 'percent_change_from_index_or_level'
  ) {
    return {
      ok: false,
      releases: [],
      issues: [
        {
          severity: 'error',
          code: 'UNSUPPORTED_OBSERVATION_TRANSFORM',
          entityId: params.indicatorId,
          message: `Transform "${off.observationTransform}" on "${params.indicatorId}" requires dedicated handling.`,
        },
      ],
    };
  }

  const trimmedSourceName = params.sourceName.trim();
  const trimmedSourceUrl = params.sourceUrl.trim();
  if (!trimmedSourceName || !trimmedSourceUrl) {
    return {
      ok: false,
      releases: [],
      issues: [
        {
          severity: 'error',
          code: 'MISSING_PROVENANCE_SOURCE',
          entityId: params.indicatorId,
          message: 'Both sourceName and sourceUrl are required for ALFRED normalization.',
        },
      ],
    };
  }

  // Group strictly validated raw observations by vintageDate -> referencePeriod -> value
  const byVintage = new Map<string, Map<string, number | null>>();
  for (let i = 0; i < params.observations.length; i += 1) {
    const obs = params.observations[i];
    const rowId = `${params.indicatorId}@row${i + 1}`;

    if (!isValidIsoDate(obs.vintageDate)) {
      issues.push({
        severity: 'error',
        code: 'INVALID_VINTAGE_DATE',
        entityId: rowId,
        message: `Invalid ALFRED vintageDate "${obs.vintageDate}". Expected YYYY-MM-DD.`,
      });
      continue;
    }

    const period = toCanonicalReferencePeriod(obs.referencePeriod, reg.cadence);
    if (!period) {
      issues.push({
        severity: 'error',
        code: 'INVALID_REFERENCE_PERIOD',
        entityId: rowId,
        message: `Cannot map "${obs.referencePeriod}" to canonical ${reg.cadence} referencePeriod.`,
      });
      continue;
    }

    const numRes = parseStrictNullableNumber(obs.rawValue);
    if (!numRes.ok) {
      issues.push({
        severity: 'error',
        code: numRes.code,
        entityId: `${params.indicatorId}__${period}@${obs.vintageDate}`,
        message: numRes.message,
      });
      continue;
    }

    let vintageMap = byVintage.get(obs.vintageDate);
    if (!vintageMap) {
      vintageMap = new Map<string, number | null>();
      byVintage.set(obs.vintageDate, vintageMap);
    }

    if (vintageMap.has(period)) {
      const existing = vintageMap.get(period);
      if (existing !== numRes.value) {
        issues.push({
          severity: 'error',
          code: 'DUPLICATE_VINTAGE_CONFLICT',
          entityId: `${params.indicatorId}__${period}@${obs.vintageDate}`,
          message: `Conflicting values for (${period}, vintage ${obs.vintageDate}): ${String(existing)} vs ${String(numRes.value)}.`,
        });
      }
      continue;
    }
    vintageMap.set(period, numRes.value);
  }

  const sortedVintages = Array.from(byVintage.keys()).sort(compareCodeUnits);

  // Derive transformed values strictly inside each vintage date
  const transformedByPeriod = new Map<
    string,
    Array<{ vintageDate: string; actualValue: number; previousPeriodValue: number | null }>
  >();

  // Keep track of each period's transformed value per vintage so previousPeriodValue
  // reflects what was reported for the preceding period AS-OF that same vintage date.
  for (const vintageDate of sortedVintages) {
    const rawMap = byVintage.get(vintageDate)!;
    const sortedPeriods = Array.from(rawMap.keys()).sort(compareCodeUnits);
    const derivedInVintage = new Map<string, number>();

    for (const period of sortedPeriods) {
      const rawCurrent = rawMap.get(period);
      if (rawCurrent === null || rawCurrent === undefined) continue;

      let derived: number | null = null;
      if (off.observationTransform === 'direct_reported') {
        derived = rawCurrent;
      } else {
        const prevKey = getPreviousPeriodKey(period, reg.cadence);
        const rawPrior = prevKey !== null ? rawMap.get(prevKey) ?? null : null;
        if (rawPrior === null) {
          continue; // Cannot compute change/MoM without prior period in the SAME vintage
        }
        if (off.observationTransform === 'period_over_period_change') {
          derived = rawCurrent - rawPrior;
        } else {
          if (rawPrior === 0) {
            issues.push({
              severity: 'error',
              code: 'DIVISION_BY_ZERO_INDEX',
              entityId: `${params.indicatorId}__${period}@${vintageDate}`,
              message: `Prior index/level is 0 for (${period}, vintage ${vintageDate}); cannot derive % change.`,
            });
            continue;
          }
          derived = ((rawCurrent - rawPrior) / rawPrior) * 100;
        }
      }

      const scaled = roundTo(derived * (off.unitScaleFactor ?? 1), params.derivedPrecisionDecimals);
      if (!Number.isFinite(scaled)) continue;
      derivedInVintage.set(period, scaled);
    }

    for (const period of sortedPeriods) {
      if (params.startPeriod && period < params.startPeriod) continue;
      if (params.endPeriod && period > params.endPeriod) continue;

      const actualValue = derivedInVintage.get(period);
      if (actualValue === undefined) continue;

      const prevKey = getPreviousPeriodKey(period, reg.cadence);
      const previousPeriodValue =
        prevKey !== null ? derivedInVintage.get(prevKey) ?? null : null;

      let list = transformedByPeriod.get(period);
      if (!list) {
        list = [];
        transformedByPeriod.set(period, list);
      }
      list.push({ vintageDate, actualValue, previousPeriodValue });
    }
  }

  const releases: NormalizedVintageReleaseDraft[] = [];
  const allPeriods = Array.from(transformedByPeriod.keys()).sort(compareCodeUnits);

  for (const period of allPeriods) {
    const releaseIdRes = buildCanonicalReleaseId(params.indicatorId, period);
    if (!releaseIdRes.ok) {
      issues.push({
        severity: 'error',
        code: releaseIdRes.error.code,
        entityId: `${params.indicatorId}__${period}`,
        message: releaseIdRes.error.message,
      });
      continue;
    }

    const series = transformedByPeriod.get(period)!;
    let lastEmittedActual: number | null = null;
    let revisionNumber = 0;

    for (const entry of series) {
      if (
        lastEmittedActual !== null &&
        Math.abs(entry.actualValue - lastEmittedActual) <= VALUE_CHANGE_EPSILON
      ) {
        // Unchanged observation repeated in a newer vintage — do not emit spurious revision
        continue;
      }

      const isFirst = revisionNumber === 0;
      releases.push({
        releaseId: releaseIdRes.data,
        indicatorId: reg.id,
        indicatorCode: reg.code,
        referencePeriod: period,
        unitLabel: reg.unitLabel,
        releaseStatus: isFirst ? 'released' : 'revised',
        revisionNumber,
        vintageStatus: isFirst ? 'first_release' : 'revised',
        actualValue: entry.actualValue,
        previousPeriodValue: entry.previousPeriodValue,
        consensusValue: null,
        revisedFromValue: isFirst ? null : lastEmittedActual,
        vintageDate: entry.vintageDate,
        sourceName: `${trimmedSourceName} (vintage ${entry.vintageDate})`,
        sourceUrl: trimmedSourceUrl,
      });

      lastEmittedActual = entry.actualValue;
      revisionNumber += 1;
    }
  }

  const hasError = issues.some((i) => i.severity === 'error');
  return { ok: !hasError, releases, issues };
}
