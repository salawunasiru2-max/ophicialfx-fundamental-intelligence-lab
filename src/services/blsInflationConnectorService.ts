import {
  getOfficialSeriesMapping,
  type ObservationTransformKind,
} from '../config/officialSeriesMap';
import { USD_INDICATOR_REGISTRY } from '../data/usdIndicatorRegistry';
import type {
  NormalizedOfficialObservation,
  OfficialAgency,
  OfficialObservationFootnote,
  OfficialObservationValidationStatus,
} from '../types/macro';
import {
  BLS_GET_THREE_YEAR_LIMIT_NOTE,
  BLS_NON_REALTIME_ATTRIBUTION,
  BLS_SOURCE_AGENCY,
  clearBlsGetCache,
  fetchVerifiedBlsSeriesViaBrowserGet,
  getBlsConnectorStatus,
  getBlsGetCacheEntrySummary,
  getVerifiedBlsTargetByIndicatorId,
  VERIFIED_BLS_RAW_UNITS,
  type BlsBrowserGetOptions,
  type BlsConnectorError,
  type BlsConnectorErrorCode,
  type BlsConnectorStatus,
  type BlsGetCacheEntrySummary,
} from './blsDataConnectorService';

/**
 * Stage 3, Step 10 (Stage A): Read-only Official BLS CPI & PPI Normalization Service.
 *
 * - Wraps `fetchVerifiedBlsSeriesViaBrowserGet` strictly for the 4 verified CPI & PPI
 *   series in `officialSeriesMap.ts` (`CUSR0000SA0`, `CUSR0000SA0L1E`, `WPSFD4`, `WPSFD49104`).
 * - Strictly enforces monthly (`M01`–`M12`) period validation, rejects `M13` / non-monthly
 *   periods and duplicate calendar months, and sorts chronologically.
 * - Derives Month-over-Month (`momPct`) and 12-Month (`yoyPct`) percentage changes strictly
 *   via exact calendar `YYYY-MM` lookup (`t - 1` and `t - 12`), never by array index offset.
 * - Preserves valid numeric `0` (including `0.0%` changes), `null` / missing observations,
 *   and `P` (Preliminary) / `X` (Unavailable) BLS footnotes.
 * - Explicitly distinguishes Seasonally Adjusted (SA) derived 12-month changes from
 *   BLS published Not Seasonally Adjusted (NSA) headline 12-month rates.
 * - Uses sequential/throttled fetching across all 4 indicators, respects the shared BLS
 *   daily quota, and never imports or calls Firestore.
 */

export type BlsInflationIndicatorId =
  | 'usd-cpi-headline'
  | 'usd-cpi-core'
  | 'usd-ppi-headline'
  | 'usd-ppi-core';

export type BlsInflationCode =
  | 'CPI-HEADLINE'
  | 'CPI-CORE'
  | 'PPI-HEADLINE'
  | 'PPI-CORE';

export type BlsInflationSeriesId =
  | 'CUSR0000SA0'
  | 'CUSR0000SA0L1E'
  | 'WPSFD4'
  | 'WPSFD49104';

export type BlsInflationCategory = 'CPI' | 'PPI';

export const BLS_INFLATION_INDICATOR_ORDER: readonly BlsInflationIndicatorId[] =
  [
    'usd-cpi-headline',
    'usd-cpi-core',
    'usd-ppi-headline',
    'usd-ppi-core',
  ] as const;

export const BLS_INFLATION_DERIVED_MOM_UNIT =
  'Derived Month-over-Month % Change (SA)' as const;

export const BLS_INFLATION_DERIVED_YOY_UNIT =
  'Derived 12-Month % Change (from SA Index)' as const;

export const BLS_INFLATION_SA_CONVENTION_NOTICE =
  'Official BLS CPI & PPI series mapped here (CUSR0000SA0, CUSR0000SA0L1E, WPSFD4, WPSFD49104) are Seasonally Adjusted (SA) index levels. Month-over-Month (%) aligns with SA headline conventions, whereas derived 12-Month (%) reflects SA index growth rather than BLS published NSA 12-month headline rates. PPI Final Demand observations carry BLS Preliminary (P) status for up to 4 months.';

const STRICT_MONTHLY_PERIOD_PATTERN = /^M(0[1-9]|1[0-2])$/;

export interface VerifiedBlsInflationTarget {
  indicatorId: BlsInflationIndicatorId;
  code: BlsInflationCode;
  indicatorName: string;
  category: BlsInflationCategory;
  blsSeriesId: BlsInflationSeriesId;
  seasonalAdjustment: 'SA';
  basePeriodLabel: string;
  rawUnit: string;
  derivedMomUnit: string;
  derivedYoyUnit: string;
  observationTransform: ObservationTransformKind;
  officialReleaseUrl: string;
  preliminaryRevisionWindowMonths: number;
  seasonalAdjustmentNote: string;
}

interface StaticInflationSpec {
  indicatorId: BlsInflationIndicatorId;
  code: BlsInflationCode;
  category: BlsInflationCategory;
  blsSeriesId: BlsInflationSeriesId;
  basePeriodLabel: string;
  preliminaryRevisionWindowMonths: number;
  seasonalAdjustmentNote: string;
}

const STATIC_INFLATION_SPECS: readonly StaticInflationSpec[] = [
  {
    indicatorId: 'usd-cpi-headline',
    code: 'CPI-HEADLINE',
    category: 'CPI',
    blsSeriesId: 'CUSR0000SA0',
    basePeriodLabel: '1982-84 = 100',
    preliminaryRevisionWindowMonths: 0,
    seasonalAdjustmentNote:
      'Seasonally Adjusted (SA) CPI-U All Items index. Derived 12-month % change reflects the SA index series rather than BLS published NSA 12-month headline CPI (CUUR0000SA0).',
  },
  {
    indicatorId: 'usd-cpi-core',
    code: 'CPI-CORE',
    category: 'CPI',
    blsSeriesId: 'CUSR0000SA0L1E',
    basePeriodLabel: '1982-84 = 100',
    preliminaryRevisionWindowMonths: 0,
    seasonalAdjustmentNote:
      'Seasonally Adjusted (SA) Core CPI-U (ex food & energy) index. Derived 12-month % change reflects the SA index series rather than BLS published NSA 12-month Core CPI (CUUR0000SA0L1E).',
  },
  {
    indicatorId: 'usd-ppi-headline',
    code: 'PPI-HEADLINE',
    category: 'PPI',
    blsSeriesId: 'WPSFD4',
    basePeriodLabel: 'Nov 2009 = 100',
    preliminaryRevisionWindowMonths: 4,
    seasonalAdjustmentNote:
      'Seasonally Adjusted (SA) Final Demand PPI index. BLS marks the latest 4 months as Preliminary (P) pending monthly revisions; derived 12-month % reflects the SA index.',
  },
  {
    indicatorId: 'usd-ppi-core',
    code: 'PPI-CORE',
    category: 'PPI',
    blsSeriesId: 'WPSFD49104',
    basePeriodLabel: 'Apr 2010 = 100',
    preliminaryRevisionWindowMonths: 4,
    seasonalAdjustmentNote:
      'Seasonally Adjusted (SA) Final Demand ex Foods & Energy PPI index. BLS marks the latest 4 months as Preliminary (P) pending monthly revisions; derived 12-month % reflects the SA index.',
  },
];

const REGISTRY_BY_ID = new Map(
  USD_INDICATOR_REGISTRY.map((entry) => [entry.id, entry]),
);

function buildVerifiedInflationCatalog(): readonly VerifiedBlsInflationTarget[] {
  return STATIC_INFLATION_SPECS.map((spec) => {
    const mapping = getOfficialSeriesMapping(spec.indicatorId);
    const blsTarget = getVerifiedBlsTargetByIndicatorId(spec.indicatorId);
    const registryDef = REGISTRY_BY_ID.get(spec.indicatorId);
    const rawUnit = VERIFIED_BLS_RAW_UNITS[spec.blsSeriesId];

    if (
      !mapping ||
      mapping.verificationStatus !== 'verified' ||
      mapping.blsSeriesId !== spec.blsSeriesId ||
      mapping.code !== spec.code ||
      mapping.observationTransform !== 'percent_change_from_index_or_level'
    ) {
      throw new Error(
        `Official series mapping mismatch for inflation indicator "${spec.indicatorId}".`,
      );
    }

    if (!blsTarget || blsTarget.blsSeriesId !== spec.blsSeriesId || !rawUnit) {
      throw new Error(
        `BLS connector target mismatch for inflation series "${spec.blsSeriesId}".`,
      );
    }

    return {
      indicatorId: spec.indicatorId,
      code: spec.code,
      indicatorName: registryDef?.name ?? blsTarget.indicatorName,
      category: spec.category,
      blsSeriesId: spec.blsSeriesId,
      seasonalAdjustment: 'SA',
      basePeriodLabel: spec.basePeriodLabel,
      rawUnit,
      derivedMomUnit: BLS_INFLATION_DERIVED_MOM_UNIT,
      derivedYoyUnit: BLS_INFLATION_DERIVED_YOY_UNIT,
      observationTransform: mapping.observationTransform,
      officialReleaseUrl: mapping.officialReleaseUrl,
      preliminaryRevisionWindowMonths: spec.preliminaryRevisionWindowMonths,
      seasonalAdjustmentNote: spec.seasonalAdjustmentNote,
    };
  });
}

const VERIFIED_INFLATION_CATALOG = buildVerifiedInflationCatalog();

const INFLATION_TARGET_BY_ID = new Map<
  string,
  VerifiedBlsInflationTarget
>(VERIFIED_INFLATION_CATALOG.map((item) => [item.indicatorId, item]));

export type DerivedCalculationStatus =
  | 'computed'
  | 'missing_current'
  | 'missing_prior_period'
  | 'non_positive_base';

export interface BlsInflationObservation {
  indicatorId: BlsInflationIndicatorId;
  officialSeriesId: BlsInflationSeriesId;
  period: string;
  isoMonth: string;
  observationYear: number;
  observationMonth: number;
  observationPeriod: string;
  monthIndex: number;
  indexValue: number | null;
  validationStatus: OfficialObservationValidationStatus;
  momPct: number | null;
  momStatus: DerivedCalculationStatus;
  momBasePeriod: string | null;
  momBaseValue: number | null;
  yoyPct: number | null;
  yoyStatus: DerivedCalculationStatus;
  yoyBasePeriod: string | null;
  yoyBaseValue: number | null;
  isPreliminary: boolean;
  isUnavailable: boolean;
  footnoteCodes: string[];
  footnotes: OfficialObservationFootnote[];
}

export interface BlsInflationFetchSuccess {
  ok: true;
  indicatorId: BlsInflationIndicatorId;
  code: BlsInflationCode;
  indicatorName: string;
  category: BlsInflationCategory;
  officialSeriesId: BlsInflationSeriesId;
  sourceAgency: OfficialAgency;
  sourceUrl: string;
  requestUrl: string;
  sourceAttribution: string;
  historyLimitNote: string;
  threeYearWindowOnly: true;
  seasonalAdjustment: 'SA';
  seasonalAdjustmentNote: string;
  basePeriodLabel: string;
  rawUnit: string;
  derivedMomUnit: string;
  derivedYoyUnit: string;
  preliminaryRevisionWindowMonths: number;
  retrievedAt: string;
  cachedAt: string;
  expiresAt: string;
  fromCache: boolean;
  coalesced: boolean;
  yearsCovered: number[];
  blsStatus: 'REQUEST_SUCCEEDED';
  blsMessages: string[];
  observationCount: number;
  validCount: number;
  missingValueCount: number;
  isEmpty: boolean;
  preliminaryPeriods: string[];
  unavailablePeriods: string[];
  earliestObservation: BlsInflationObservation | null;
  latestObservation: BlsInflationObservation | null;
  latestValidObservation: BlsInflationObservation | null;
  previousMonthObservation: BlsInflationObservation | null;
  priorYearMonthObservation: BlsInflationObservation | null;
  observations: BlsInflationObservation[];
  rawObservations: NormalizedOfficialObservation[];
  quotaStatus: BlsConnectorStatus;
}

export interface BlsInflationFetchFailure {
  ok: false;
  indicatorId: string;
  officialSeriesId: string | null;
  error: BlsConnectorError;
  coalesced: boolean;
  quotaStatus: BlsConnectorStatus;
}

export type BlsInflationFetchResult =
  | BlsInflationFetchSuccess
  | BlsInflationFetchFailure;

export interface FetchBlsInflationIndicatorParams {
  indicatorId: BlsInflationIndicatorId;
}

export type BlsInflationConnectorOptions = BlsBrowserGetOptions;

export interface BlsInflationBatchResult {
  results: Record<BlsInflationIndicatorId, BlsInflationFetchResult>;
  orderedResults: BlsInflationFetchResult[];
  readyCount: number;
  errorCount: number;
  allSucceeded: boolean;
  quotaStatus: BlsConnectorStatus;
}

interface ParsedMonthlyPoint {
  period: string;
  isoMonth: string;
  observationYear: number;
  observationMonth: number;
  observationPeriod: string;
  monthIndex: number;
  indexValue: number | null;
  validationStatus: OfficialObservationValidationStatus;
  footnotes: OfficialObservationFootnote[];
}

function normalizeZero(value: number): number {
  return Object.is(value, -0) ? 0 : value;
}

function buildConnectorError(
  code: BlsConnectorErrorCode,
  message: string,
  nowMs: number,
  extra?: Partial<Omit<BlsConnectorError, 'code' | 'message' | 'occurredAt'>>,
): BlsConnectorError {
  return {
    code,
    message,
    occurredAt: new Date(nowMs).toISOString(),
    ...extra,
  };
}

export function getVerifiedBlsInflationCatalog(): readonly VerifiedBlsInflationTarget[] {
  return VERIFIED_INFLATION_CATALOG;
}

export function getVerifiedBlsInflationTarget(
  indicatorId: string,
): VerifiedBlsInflationTarget | null {
  return INFLATION_TARGET_BY_ID.get(indicatorId.trim()) ?? null;
}

export function getBlsInflationQuotaStatus(
  nowFn: () => number = Date.now,
): BlsConnectorStatus {
  return getBlsConnectorStatus(nowFn);
}

export function getBlsInflationCacheEntrySummary(
  indicatorId: BlsInflationIndicatorId,
  nowFn: () => number = Date.now,
): BlsGetCacheEntrySummary | null {
  const target = getVerifiedBlsInflationTarget(indicatorId);
  if (!target) {
    return null;
  }
  return getBlsGetCacheEntrySummary(target.blsSeriesId, nowFn);
}

export function clearBlsInflationCache(
  indicatorId?: BlsInflationIndicatorId,
): void {
  if (indicatorId !== undefined) {
    const target = getVerifiedBlsInflationTarget(indicatorId);
    if (target) {
      clearBlsGetCache(target.blsSeriesId);
    }
    return;
  }

  for (const target of VERIFIED_INFLATION_CATALOG) {
    clearBlsGetCache(target.blsSeriesId);
  }
}

/**
 * Pure normalization & derivation engine for verified monthly CPI/PPI observations.
 *
 * - Rejects `M13` (annual average), non-monthly periods, out-of-range years,
 *   non-finite numeric values, and duplicate `YYYY-MM` entries.
 * - Sorts chronologically (`monthIndex` ascending).
 * - Computes MoM and 12-month YoY percentage changes strictly by exact calendar lookup
 *   (`monthIndex - 1` and `monthIndex - 12`), returning `null` when either endpoint is missing
 *   or non-positive, while preserving real numeric `0` (`0.0%`).
 */
export function normalizeAndDeriveInflationObservations(
  rawObservations: readonly NormalizedOfficialObservation[],
  target: VerifiedBlsInflationTarget,
  nowMs: number,
):
  | {
      ok: true;
      observations: BlsInflationObservation[];
      preliminaryPeriods: string[];
      unavailablePeriods: string[];
      earliestObservation: BlsInflationObservation | null;
      latestObservation: BlsInflationObservation | null;
      latestValidObservation: BlsInflationObservation | null;
      previousMonthObservation: BlsInflationObservation | null;
      priorYearMonthObservation: BlsInflationObservation | null;
    }
  | { ok: false; error: BlsConnectorError } {
  const seenMonths = new Set<string>();
  const parsedPoints: ParsedMonthlyPoint[] = [];

  for (const rawObs of rawObservations) {
    if (rawObs.officialSeriesId !== target.blsSeriesId) {
      return {
        ok: false,
        error: buildConnectorError(
          'SERIES_MISMATCH',
          `Observation series "${rawObs.officialSeriesId}" does not match expected BLS series "${target.blsSeriesId}".`,
          nowMs,
        ),
      };
    }

    const year = rawObs.observationYear;
    if (!Number.isInteger(year) || year < 1900 || year > 2100) {
      return {
        ok: false,
        error: buildConnectorError(
          'MALFORMED_RESPONSE',
          `BLS series "${target.blsSeriesId}" contains invalid observation year "${String(year)}".`,
          nowMs,
        ),
      };
    }

    const periodTrimmed =
      typeof rawObs.observationPeriod === 'string'
        ? rawObs.observationPeriod.trim()
        : '';

    if (periodTrimmed === 'M13') {
      return {
        ok: false,
        error: buildConnectorError(
          'MALFORMED_RESPONSE',
          `BLS series "${target.blsSeriesId}" returned annual average period "M13" (${year}), which is rejected for monthly CPI/PPI index normalization.`,
          nowMs,
        ),
      };
    }

    const monthMatch = STRICT_MONTHLY_PERIOD_PATTERN.exec(periodTrimmed);
    if (!monthMatch) {
      return {
        ok: false,
        error: buildConnectorError(
          'MALFORMED_RESPONSE',
          `BLS series "${target.blsSeriesId}" returned non-monthly or invalid period "${periodTrimmed}" (${year}); only M01–M12 are allowed.`,
          nowMs,
        ),
      };
    }

    const observationMonth = Number(monthMatch[1]);
    const monthPadded = monthMatch[1];
    const isoMonth = `${year}-${monthPadded}`;
    const period = `${year}M${monthPadded}`;

    if (seenMonths.has(isoMonth)) {
      return {
        ok: false,
        error: buildConnectorError(
          'MALFORMED_RESPONSE',
          `BLS series "${target.blsSeriesId}" contains duplicate monthly observation "${isoMonth}".`,
          nowMs,
        ),
      };
    }
    seenMonths.add(isoMonth);

    let indexValue: number | null;
    let validationStatus: OfficialObservationValidationStatus;

    if (rawObs.rawValue === null) {
      if (rawObs.validationStatus !== 'missing_value') {
        return {
          ok: false,
          error: buildConnectorError(
            'MALFORMED_RESPONSE',
            `BLS series "${target.blsSeriesId}" (${period}) has null rawValue without missing_value status.`,
            nowMs,
          ),
        };
      }
      indexValue = null;
      validationStatus = 'missing_value';
    } else if (
      typeof rawObs.rawValue === 'number' &&
      Number.isFinite(rawObs.rawValue)
    ) {
      if (rawObs.validationStatus !== 'valid') {
        return {
          ok: false,
          error: buildConnectorError(
            'MALFORMED_RESPONSE',
            `BLS series "${target.blsSeriesId}" (${period}) has numeric rawValue without valid status.`,
            nowMs,
          ),
        };
      }
      indexValue = normalizeZero(rawObs.rawValue);
      validationStatus = 'valid';
    } else {
      return {
        ok: false,
        error: buildConnectorError(
          'MALFORMED_RESPONSE',
          `BLS series "${target.blsSeriesId}" (${period}) contains non-finite numeric observation value.`,
          nowMs,
        ),
      };
    }

    const copiedFootnotes: OfficialObservationFootnote[] = rawObs.footnotes.map(
      (fn) => ({
        code: fn.code,
        text: fn.text,
      }),
    );

    parsedPoints.push({
      period,
      isoMonth,
      observationYear: year,
      observationMonth,
      observationPeriod: periodTrimmed,
      monthIndex: year * 12 + (observationMonth - 1),
      indexValue,
      validationStatus,
      footnotes: copiedFootnotes,
    });
  }

  // Chronological ascending sort
  parsedPoints.sort((a, b) => a.monthIndex - b.monthIndex);

  const byMonthIndex = new Map<number, ParsedMonthlyPoint>(
    parsedPoints.map((pt) => [pt.monthIndex, pt]),
  );

  const preliminaryPeriods: string[] = [];
  const unavailablePeriods: string[] = [];

  const derivedObservations: BlsInflationObservation[] = parsedPoints.map(
    (point) => {
      const footnoteCodes = point.footnotes
        .map((fn) => fn.code?.trim() ?? '')
        .filter((code) => code.length > 0);

      const isPreliminary = footnoteCodes.some(
        (code) => code.toUpperCase() === 'P',
      );
      const hasUnavailableFootnote = footnoteCodes.some(
        (code) => code.toUpperCase() === 'X',
      );
      const isUnavailable =
        point.validationStatus === 'missing_value' || hasUnavailableFootnote;

      if (isPreliminary) {
        preliminaryPeriods.push(point.period);
      }
      if (isUnavailable) {
        unavailablePeriods.push(point.period);
      }

      const prev1m = byMonthIndex.get(point.monthIndex - 1) ?? null;
      const prev12m = byMonthIndex.get(point.monthIndex - 12) ?? null;

      let momPct: number | null = null;
      let momStatus: DerivedCalculationStatus;
      if (point.indexValue === null || point.validationStatus !== 'valid') {
        momStatus = 'missing_current';
      } else if (
        !prev1m ||
        prev1m.indexValue === null ||
        prev1m.validationStatus !== 'valid'
      ) {
        momStatus = 'missing_prior_period';
      } else if (prev1m.indexValue <= 0) {
        momStatus = 'non_positive_base';
      } else {
        momPct = normalizeZero(
          (point.indexValue / prev1m.indexValue - 1) * 100,
        );
        momStatus = 'computed';
      }

      let yoyPct: number | null = null;
      let yoyStatus: DerivedCalculationStatus;
      if (point.indexValue === null || point.validationStatus !== 'valid') {
        yoyStatus = 'missing_current';
      } else if (
        !prev12m ||
        prev12m.indexValue === null ||
        prev12m.validationStatus !== 'valid'
      ) {
        yoyStatus = 'missing_prior_period';
      } else if (prev12m.indexValue <= 0) {
        yoyStatus = 'non_positive_base';
      } else {
        yoyPct = normalizeZero(
          (point.indexValue / prev12m.indexValue - 1) * 100,
        );
        yoyStatus = 'computed';
      }

      return {
        indicatorId: target.indicatorId,
        officialSeriesId: target.blsSeriesId,
        period: point.period,
        isoMonth: point.isoMonth,
        observationYear: point.observationYear,
        observationMonth: point.observationMonth,
        observationPeriod: point.observationPeriod,
        monthIndex: point.monthIndex,
        indexValue: point.indexValue,
        validationStatus: point.validationStatus,
        momPct,
        momStatus,
        momBasePeriod: prev1m ? prev1m.period : null,
        momBaseValue: prev1m ? prev1m.indexValue : null,
        yoyPct,
        yoyStatus,
        yoyBasePeriod: prev12m ? prev12m.period : null,
        yoyBaseValue: prev12m ? prev12m.indexValue : null,
        isPreliminary,
        isUnavailable,
        footnoteCodes,
        footnotes: point.footnotes,
      };
    },
  );

  const byDerivedMonthIndex = new Map<number, BlsInflationObservation>(
    derivedObservations.map((obs) => [obs.monthIndex, obs]),
  );

  const earliestObservation =
    derivedObservations.length > 0 ? derivedObservations[0] : null;
  const latestObservation =
    derivedObservations.length > 0
      ? derivedObservations[derivedObservations.length - 1]
      : null;

  let latestValidObservation: BlsInflationObservation | null = null;
  for (let i = derivedObservations.length - 1; i >= 0; i -= 1) {
    if (
      derivedObservations[i].validationStatus === 'valid' &&
      derivedObservations[i].indexValue !== null
    ) {
      latestValidObservation = derivedObservations[i];
      break;
    }
  }

  const previousMonthObservation = latestObservation
    ? (byDerivedMonthIndex.get(latestObservation.monthIndex - 1) ?? null)
    : null;
  const priorYearMonthObservation = latestObservation
    ? (byDerivedMonthIndex.get(latestObservation.monthIndex - 12) ?? null)
    : null;

  return {
    ok: true,
    observations: derivedObservations,
    preliminaryPeriods,
    unavailablePeriods,
    earliestObservation,
    latestObservation,
    latestValidObservation,
    previousMonthObservation,
    priorYearMonthObservation,
  };
}

/**
 * Fetches and normalizes a single verified BLS CPI or PPI indicator via simple CORS GET.
 * Uses `fetchVerifiedBlsSeriesViaBrowserGet` directly, preserves shared quota/cache state,
 * rejects M13/non-monthly/duplicate observations, and never accesses Firestore.
 */
export async function fetchBlsInflationIndicator(
  params: FetchBlsInflationIndicatorParams,
  options: BlsInflationConnectorOptions = {},
): Promise<BlsInflationFetchResult> {
  const nowFn = options.nowFn ?? Date.now;
  const startNowMs = nowFn();
  const target = getVerifiedBlsInflationTarget(params.indicatorId);

  if (!target) {
    return {
      ok: false,
      indicatorId: String(params.indicatorId),
      officialSeriesId: null,
      error: buildConnectorError(
        'INVALID_SERIES_ID',
        `Unsupported CPI/PPI indicator "${String(params.indicatorId)}". Expected one of: ${BLS_INFLATION_INDICATOR_ORDER.join(', ')}.`,
        startNowMs,
      ),
      coalesced: false,
      quotaStatus: getBlsConnectorStatus(nowFn),
    };
  }

  const blsResult = await fetchVerifiedBlsSeriesViaBrowserGet(
    {
      indicatorId: target.indicatorId,
      seriesId: target.blsSeriesId,
    },
    options,
  );

  const postFetchNowMs = nowFn();
  const quotaStatus = getBlsConnectorStatus(nowFn);

  if (!blsResult.ok) {
    return {
      ok: false,
      indicatorId: target.indicatorId,
      officialSeriesId: target.blsSeriesId,
      error: blsResult.error,
      coalesced: blsResult.coalesced,
      quotaStatus,
    };
  }

  const normalized = normalizeAndDeriveInflationObservations(
    blsResult.observations,
    target,
    postFetchNowMs,
  );

  if (!normalized.ok) {
    return {
      ok: false,
      indicatorId: target.indicatorId,
      officialSeriesId: target.blsSeriesId,
      error: normalized.error,
      coalesced: blsResult.coalesced,
      quotaStatus,
    };
  }

  return {
    ok: true,
    indicatorId: target.indicatorId,
    code: target.code,
    indicatorName: target.indicatorName,
    category: target.category,
    officialSeriesId: target.blsSeriesId,
    sourceAgency: BLS_SOURCE_AGENCY,
    sourceUrl: target.officialReleaseUrl,
    requestUrl: blsResult.requestUrl,
    sourceAttribution: BLS_NON_REALTIME_ATTRIBUTION,
    historyLimitNote: BLS_GET_THREE_YEAR_LIMIT_NOTE,
    threeYearWindowOnly: true,
    seasonalAdjustment: target.seasonalAdjustment,
    seasonalAdjustmentNote: target.seasonalAdjustmentNote,
    basePeriodLabel: target.basePeriodLabel,
    rawUnit: target.rawUnit,
    derivedMomUnit: target.derivedMomUnit,
    derivedYoyUnit: target.derivedYoyUnit,
    preliminaryRevisionWindowMonths: target.preliminaryRevisionWindowMonths,
    retrievedAt: blsResult.retrievedAt,
    cachedAt: blsResult.cachedAt,
    expiresAt: blsResult.expiresAt,
    fromCache: blsResult.fromCache,
    coalesced: blsResult.coalesced,
    yearsCovered: blsResult.yearsCovered,
    blsStatus: 'REQUEST_SUCCEEDED',
    blsMessages: blsResult.blsMessages,
    observationCount: normalized.observations.length,
    validCount: blsResult.validCount,
    missingValueCount: blsResult.missingValueCount,
    isEmpty: blsResult.isEmpty,
    preliminaryPeriods: normalized.preliminaryPeriods,
    unavailablePeriods: normalized.unavailablePeriods,
    earliestObservation: normalized.earliestObservation,
    latestObservation: normalized.latestObservation,
    latestValidObservation: normalized.latestValidObservation,
    previousMonthObservation: normalized.previousMonthObservation,
    priorYearMonthObservation: normalized.priorYearMonthObservation,
    observations: normalized.observations,
    rawObservations: blsResult.observations,
    quotaStatus,
  };
}

/**
 * Fetches all 4 verified CPI & PPI indicators sequentially so BLS v1 throttling
 * (`minRequestIntervalMs`) and the shared 25/day quota are respected without burst parallel calls.
 */
export async function fetchAllBlsInflationIndicators(
  options: BlsInflationConnectorOptions = {},
): Promise<BlsInflationBatchResult> {
  const nowFn = options.nowFn ?? Date.now;
  const results = {} as Record<BlsInflationIndicatorId, BlsInflationFetchResult>;
  const orderedResults: BlsInflationFetchResult[] = [];

  for (const indicatorId of BLS_INFLATION_INDICATOR_ORDER) {
    if (options.signal?.aborted) {
      const target = getVerifiedBlsInflationTarget(indicatorId);
      const abortedResult: BlsInflationFetchFailure = {
        ok: false,
        indicatorId,
        officialSeriesId: target?.blsSeriesId ?? null,
        error: buildConnectorError(
          'ABORTED',
          `CPI/PPI batch fetch aborted before requesting ${indicatorId}.`,
          nowFn(),
        ),
        coalesced: false,
        quotaStatus: getBlsConnectorStatus(nowFn),
      };
      results[indicatorId] = abortedResult;
      orderedResults.push(abortedResult);
      continue;
    }

    const itemResult = await fetchBlsInflationIndicator(
      { indicatorId },
      options,
    );
    results[indicatorId] = itemResult;
    orderedResults.push(itemResult);
  }

  const readyCount = orderedResults.filter((item) => item.ok).length;
  const errorCount = orderedResults.length - readyCount;

  return {
    results,
    orderedResults,
    readyCount,
    errorCount,
    allSucceeded: errorCount === 0,
    quotaStatus: getBlsConnectorStatus(nowFn),
  };
}
