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
  getVerifiedBlsTargetByIndicatorId,
  VERIFIED_BLS_RAW_UNITS,
  type BlsConnectorError,
  type BlsConnectorErrorCode,
} from './blsDataConnectorService';

/**
 * Pure normalization & derivation engine for verified BLS monthly labor headline series:
 * - Non-Farm Payrolls (`usd-nfp` -> `CES0000000001`, Thousands of Persons Level SA -> Derived MoM Jobs Change)
 * - Average Hourly Earnings (`usd-ahe` -> `CES0500000003`, USD per Hour Level SA -> Derived MoM/YoY % & $/hr Change)
 *
 * Strictly pure: zero network calls, zero Firestore access, zero synthetic values.
 */

export type PayrollEarningsIndicatorId = 'usd-nfp' | 'usd-ahe';

export type PayrollEarningsCode = 'NFP' | 'AHE';

export type PayrollEarningsSeriesId = 'CES0000000001' | 'CES0500000003';

export type DerivedMetricStatus =
  | 'computed'
  | 'missing_current'
  | 'missing_prior_period'
  | 'non_positive_base';

export const BLS_NFP_DERIVED_MOM_CHANGE_UNIT =
  'Derived Month-over-Month Change (Thousands of Jobs, SA)' as const;

export const BLS_AHE_DERIVED_MOM_DOLLAR_UNIT =
  'Derived Month-over-Month Change (USD per Hour, SA)' as const;

export const BLS_AHE_DERIVED_MOM_PCT_UNIT =
  'Derived Month-over-Month % Change (SA)' as const;

export const BLS_AHE_DERIVED_YOY_PCT_UNIT =
  'Derived 12-Month % Change (SA)' as const;

const STRICT_MONTHLY_PERIOD_PATTERN = /^M(0[1-9]|1[0-2])$/;

export interface VerifiedPayrollEarningsTarget {
  indicatorId: PayrollEarningsIndicatorId;
  code: PayrollEarningsCode;
  indicatorName: string;
  blsSeriesId: PayrollEarningsSeriesId;
  seasonalAdjustment: 'SA';
  isIndexSeries: false;
  rawValueKind: 'thousands_of_persons_level' | 'usd_per_hour_level';
  rawUnit: string;
  derivedUnits: readonly string[];
  observationTransform: ObservationTransformKind;
  officialReleaseUrl: string;
  historyLimitNote: string;
  sourceAgency: OfficialAgency;
  sourceAttribution: string;
}

const REGISTRY_BY_ID = new Map(
  USD_INDICATOR_REGISTRY.map((entry) => [entry.id, entry]),
);

function buildVerifiedTarget(
  indicatorId: PayrollEarningsIndicatorId,
  expectedCode: PayrollEarningsCode,
  expectedSeriesId: PayrollEarningsSeriesId,
  expectedTransform: ObservationTransformKind,
  rawValueKind: 'thousands_of_persons_level' | 'usd_per_hour_level',
  derivedUnits: readonly string[],
): VerifiedPayrollEarningsTarget {
  const mapping = getOfficialSeriesMapping(indicatorId);
  const blsTarget = getVerifiedBlsTargetByIndicatorId(indicatorId);
  const registryDef = REGISTRY_BY_ID.get(indicatorId);
  const rawUnit = VERIFIED_BLS_RAW_UNITS[expectedSeriesId];

  if (
    !mapping ||
    mapping.verificationStatus !== 'verified' ||
    mapping.blsSeriesId !== expectedSeriesId ||
    mapping.code !== expectedCode ||
    mapping.observationTransform !== expectedTransform
  ) {
    throw new Error(
      `Official series mapping mismatch for "${indicatorId}" (${expectedSeriesId}).`,
    );
  }

  if (!blsTarget || blsTarget.blsSeriesId !== expectedSeriesId || !rawUnit) {
    throw new Error(
      `BLS connector target mismatch for "${indicatorId}" (${expectedSeriesId}).`,
    );
  }

  return {
    indicatorId,
    code: expectedCode,
    indicatorName: registryDef?.name ?? blsTarget.indicatorName,
    blsSeriesId: expectedSeriesId,
    seasonalAdjustment: 'SA',
    isIndexSeries: false,
    rawValueKind,
    rawUnit,
    derivedUnits,
    observationTransform: mapping.observationTransform,
    officialReleaseUrl: mapping.officialReleaseUrl,
    historyLimitNote: BLS_GET_THREE_YEAR_LIMIT_NOTE,
    sourceAgency: BLS_SOURCE_AGENCY,
    sourceAttribution: BLS_NON_REALTIME_ATTRIBUTION,
  };
}

const NFP_TARGET = buildVerifiedTarget(
  'usd-nfp',
  'NFP',
  'CES0000000001',
  'period_over_period_change',
  'thousands_of_persons_level',
  [BLS_NFP_DERIVED_MOM_CHANGE_UNIT],
);

const AHE_TARGET = buildVerifiedTarget(
  'usd-ahe',
  'AHE',
  'CES0500000003',
  'percent_change_from_index_or_level',
  'usd_per_hour_level',
  [
    BLS_AHE_DERIVED_MOM_DOLLAR_UNIT,
    BLS_AHE_DERIVED_MOM_PCT_UNIT,
    BLS_AHE_DERIVED_YOY_PCT_UNIT,
  ],
);

const TARGET_CATALOG: readonly VerifiedPayrollEarningsTarget[] = [
  NFP_TARGET,
  AHE_TARGET,
];

export function getVerifiedPayrollEarningsCatalog(): readonly VerifiedPayrollEarningsTarget[] {
  return TARGET_CATALOG;
}

export function getVerifiedPayrollEarningsTarget(
  indicatorId: PayrollEarningsIndicatorId,
): VerifiedPayrollEarningsTarget {
  return indicatorId === 'usd-nfp' ? NFP_TARGET : AHE_TARGET;
}

interface ParsedMonthlyPoint {
  period: string;
  isoMonth: string;
  observationYear: number;
  observationMonth: number;
  observationPeriod: string;
  monthIndex: number;
  rawValue: number | null;
  validationStatus: OfficialObservationValidationStatus;
  footnoteCodes: string[];
  footnotes: OfficialObservationFootnote[];
  isPreliminary: boolean;
  isUnavailable: boolean;
}

function normalizeZero(value: number): number {
  return Object.is(value, -0) ? 0 : value;
}

function buildNormalizerError(
  code: BlsConnectorErrorCode,
  message: string,
  nowMs: number,
): BlsConnectorError {
  return {
    code,
    message,
    occurredAt: new Date(nowMs).toISOString(),
  };
}

function parseMonthlyObservations(
  rawObservations: readonly NormalizedOfficialObservation[],
  expectedSeriesId: PayrollEarningsSeriesId,
  nowMs: number,
):
  | {
      ok: true;
      points: ParsedMonthlyPoint[];
      byMonthIndex: Map<number, ParsedMonthlyPoint>;
      preliminaryPeriods: string[];
      unavailablePeriods: string[];
    }
  | { ok: false; error: BlsConnectorError } {
  const seenMonths = new Set<string>();
  const points: ParsedMonthlyPoint[] = [];

  for (const obs of rawObservations) {
    if (obs.officialSeriesId !== expectedSeriesId) {
      return {
        ok: false,
        error: buildNormalizerError(
          'SERIES_MISMATCH',
          `Observation series "${obs.officialSeriesId}" does not match expected BLS series "${expectedSeriesId}".`,
          nowMs,
        ),
      };
    }

    const year = obs.observationYear;
    if (!Number.isInteger(year) || year < 1900 || year > 2100) {
      return {
        ok: false,
        error: buildNormalizerError(
          'MALFORMED_RESPONSE',
          `BLS series "${expectedSeriesId}" contains invalid observation year "${String(year)}".`,
          nowMs,
        ),
      };
    }

    const periodTrimmed =
      typeof obs.observationPeriod === 'string'
        ? obs.observationPeriod.trim()
        : '';

    if (periodTrimmed === 'M13') {
      return {
        ok: false,
        error: buildNormalizerError(
          'MALFORMED_RESPONSE',
          `BLS series "${expectedSeriesId}" returned annual period "M13" (${year}), which is rejected for monthly normalization.`,
          nowMs,
        ),
      };
    }

    const monthMatch = STRICT_MONTHLY_PERIOD_PATTERN.exec(periodTrimmed);
    if (!monthMatch) {
      return {
        ok: false,
        error: buildNormalizerError(
          'MALFORMED_RESPONSE',
          `BLS series "${expectedSeriesId}" returned invalid non-monthly period "${periodTrimmed}" (${year}); only M01–M12 are allowed.`,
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
        error: buildNormalizerError(
          'MALFORMED_RESPONSE',
          `BLS series "${expectedSeriesId}" contains duplicate monthly observation "${isoMonth}".`,
          nowMs,
        ),
      };
    }
    seenMonths.add(isoMonth);

    let rawValue: number | null;
    let validationStatus: OfficialObservationValidationStatus;

    if (obs.rawValue === null) {
      if (obs.validationStatus !== 'missing_value') {
        return {
          ok: false,
          error: buildNormalizerError(
            'MALFORMED_RESPONSE',
            `BLS series "${expectedSeriesId}" (${period}) has null rawValue without missing_value status.`,
            nowMs,
          ),
        };
      }
      rawValue = null;
      validationStatus = 'missing_value';
    } else if (
      typeof obs.rawValue === 'number' &&
      Number.isFinite(obs.rawValue)
    ) {
      if (obs.validationStatus !== 'valid') {
        return {
          ok: false,
          error: buildNormalizerError(
            'MALFORMED_RESPONSE',
            `BLS series "${expectedSeriesId}" (${period}) has numeric rawValue without valid status.`,
            nowMs,
          ),
        };
      }
      rawValue = normalizeZero(obs.rawValue);
      validationStatus = 'valid';
    } else {
      return {
        ok: false,
        error: buildNormalizerError(
          'MALFORMED_RESPONSE',
          `BLS series "${expectedSeriesId}" (${period}) contains non-finite numeric observation value.`,
          nowMs,
        ),
      };
    }

    const footnotes: OfficialObservationFootnote[] = obs.footnotes.map((fn) => ({
      code: fn.code,
      text: fn.text,
    }));
    const footnoteCodes = footnotes
      .map((fn) => fn.code?.trim() ?? '')
      .filter((code) => code.length > 0);
    const isPreliminary = footnoteCodes.some(
      (code) => code.toUpperCase() === 'P',
    );
    const hasUnavailableFootnote = footnoteCodes.some(
      (code) => code.toUpperCase() === 'X',
    );
    const isUnavailable =
      validationStatus === 'missing_value' || hasUnavailableFootnote;

    points.push({
      period,
      isoMonth,
      observationYear: year,
      observationMonth,
      observationPeriod: periodTrimmed,
      monthIndex: year * 12 + (observationMonth - 1),
      rawValue,
      validationStatus,
      footnoteCodes,
      footnotes,
      isPreliminary,
      isUnavailable,
    });
  }

  points.sort((a, b) => a.monthIndex - b.monthIndex);

  const preliminaryPeriods: string[] = [];
  const unavailablePeriods: string[] = [];
  for (const pt of points) {
    if (pt.isPreliminary) preliminaryPeriods.push(pt.period);
    if (pt.isUnavailable) unavailablePeriods.push(pt.period);
  }

  const byMonthIndex = new Map<number, ParsedMonthlyPoint>(
    points.map((pt) => [pt.monthIndex, pt]),
  );

  return {
    ok: true,
    points,
    byMonthIndex,
    preliminaryPeriods,
    unavailablePeriods,
  };
}

export interface NfpNormalizedObservation {
  indicatorId: 'usd-nfp';
  officialSeriesId: 'CES0000000001';
  period: string;
  isoMonth: string;
  observationYear: number;
  observationMonth: number;
  observationPeriod: string;
  monthIndex: number;
  rawUnit: string;
  derivedMomUnit: string;
  /** Official BLS level (Thousands of Persons, SA) */
  rawLevelThousands: number | null;
  validationStatus: OfficialObservationValidationStatus;
  /** Derived MoM headline NFP jobs change (Thousands of Jobs, SA): current - prev1m */
  derivedMomChangeThousands: number | null;
  derivedMomStatus: DerivedMetricStatus;
  momBasePeriod: string | null;
  momBaseLevelThousands: number | null;
  isPreliminary: boolean;
  isUnavailable: boolean;
  footnoteCodes: string[];
  footnotes: OfficialObservationFootnote[];
}

export type NfpNormalizationResult =
  | {
      ok: true;
      target: VerifiedPayrollEarningsTarget;
      observations: NfpNormalizedObservation[];
      preliminaryPeriods: string[];
      unavailablePeriods: string[];
      earliestObservation: NfpNormalizedObservation | null;
      latestObservation: NfpNormalizedObservation | null;
      latestValidObservation: NfpNormalizedObservation | null;
      previousMonthObservation: NfpNormalizedObservation | null;
    }
  | { ok: false; error: BlsConnectorError };

/**
 * Pure normalizer for Non-Farm Payrolls (`usd-nfp`, BLS `CES0000000001`).
 * Computes derived monthly payroll change strictly across consecutive `YYYY-MM`
 * calendar months (`monthIndex - 1`), preserving numeric 0 and null observations.
 */
export function normalizeNfpObservations(
  rawObservations: readonly NormalizedOfficialObservation[],
  nowMs = 0,
): NfpNormalizationResult {
  const parsed = parseMonthlyObservations(
    rawObservations,
    NFP_TARGET.blsSeriesId,
    nowMs,
  );
  if (!parsed.ok) {
    return parsed;
  }

  const observations: NfpNormalizedObservation[] = parsed.points.map((pt) => {
    const prev1m = parsed.byMonthIndex.get(pt.monthIndex - 1) ?? null;

    let derivedMomChangeThousands: number | null = null;
    let derivedMomStatus: DerivedMetricStatus;

    if (pt.rawValue === null || pt.validationStatus !== 'valid') {
      derivedMomStatus = 'missing_current';
    } else if (
      !prev1m ||
      prev1m.rawValue === null ||
      prev1m.validationStatus !== 'valid'
    ) {
      derivedMomStatus = 'missing_prior_period';
    } else {
      derivedMomChangeThousands = normalizeZero(pt.rawValue - prev1m.rawValue);
      derivedMomStatus = 'computed';
    }

    return {
      indicatorId: 'usd-nfp',
      officialSeriesId: 'CES0000000001',
      period: pt.period,
      isoMonth: pt.isoMonth,
      observationYear: pt.observationYear,
      observationMonth: pt.observationMonth,
      observationPeriod: pt.observationPeriod,
      monthIndex: pt.monthIndex,
      rawUnit: NFP_TARGET.rawUnit,
      derivedMomUnit: BLS_NFP_DERIVED_MOM_CHANGE_UNIT,
      rawLevelThousands: pt.rawValue,
      validationStatus: pt.validationStatus,
      derivedMomChangeThousands,
      derivedMomStatus,
      momBasePeriod: prev1m ? prev1m.period : null,
      momBaseLevelThousands: prev1m ? prev1m.rawValue : null,
      isPreliminary: pt.isPreliminary,
      isUnavailable: pt.isUnavailable,
      footnoteCodes: pt.footnoteCodes,
      footnotes: pt.footnotes,
    };
  });

  const byDerivedMonth = new Map<number, NfpNormalizedObservation>(
    observations.map((obs) => [obs.monthIndex, obs]),
  );

  const earliestObservation =
    observations.length > 0 ? observations[0] : null;
  const latestObservation =
    observations.length > 0 ? observations[observations.length - 1] : null;

  let latestValidObservation: NfpNormalizedObservation | null = null;
  for (let i = observations.length - 1; i >= 0; i -= 1) {
    if (
      observations[i].validationStatus === 'valid' &&
      observations[i].rawLevelThousands !== null
    ) {
      latestValidObservation = observations[i];
      break;
    }
  }

  const previousMonthObservation = latestObservation
    ? (byDerivedMonth.get(latestObservation.monthIndex - 1) ?? null)
    : null;

  return {
    ok: true,
    target: NFP_TARGET,
    observations,
    preliminaryPeriods: parsed.preliminaryPeriods,
    unavailablePeriods: parsed.unavailablePeriods,
    earliestObservation,
    latestObservation,
    latestValidObservation,
    previousMonthObservation,
  };
}

export interface AheNormalizedObservation {
  indicatorId: 'usd-ahe';
  officialSeriesId: 'CES0500000003';
  period: string;
  isoMonth: string;
  observationYear: number;
  observationMonth: number;
  observationPeriod: string;
  monthIndex: number;
  isIndexSeries: false;
  rawUnit: string;
  derivedMomDollarUnit: string;
  derivedMomPctUnit: string;
  derivedYoyPctUnit: string;
  /** Official BLS nominal level (USD per Hour, SA) — NOT an index */
  rawHourlyEarningsUsd: number | null;
  validationStatus: OfficialObservationValidationStatus;
  /** Derived monthly dollar change (USD/hr): current - prev1m */
  derivedMomDollarChange: number | null;
  momDollarStatus: DerivedMetricStatus;
  /** Derived MoM % change: ((current / prev1m) - 1) * 100 */
  derivedMomPct: number | null;
  momPctStatus: DerivedMetricStatus;
  momBasePeriod: string | null;
  momBaseUsd: number | null;
  /** Derived 12-month % change: ((current / prev12m) - 1) * 100 */
  derivedYoyPct: number | null;
  yoyPctStatus: DerivedMetricStatus;
  yoyBasePeriod: string | null;
  yoyBaseUsd: number | null;
  isPreliminary: boolean;
  isUnavailable: boolean;
  footnoteCodes: string[];
  footnotes: OfficialObservationFootnote[];
}

export type AheNormalizationResult =
  | {
      ok: true;
      target: VerifiedPayrollEarningsTarget;
      observations: AheNormalizedObservation[];
      preliminaryPeriods: string[];
      unavailablePeriods: string[];
      earliestObservation: AheNormalizedObservation | null;
      latestObservation: AheNormalizedObservation | null;
      latestValidObservation: AheNormalizedObservation | null;
      previousMonthObservation: AheNormalizedObservation | null;
      priorYearMonthObservation: AheNormalizedObservation | null;
    }
  | { ok: false; error: BlsConnectorError };

/**
 * Pure normalizer for Average Hourly Earnings (`usd-ahe`, BLS `CES0500000003`).
 * Explicitly preserves raw hourly USD/hr level (`isIndexSeries: false`) separately from
 * derived MoM $/hr change, MoM % change (`monthIndex - 1`), and YoY % change (`monthIndex - 12`).
 */
export function normalizeAheObservations(
  rawObservations: readonly NormalizedOfficialObservation[],
  nowMs = 0,
): AheNormalizationResult {
  const parsed = parseMonthlyObservations(
    rawObservations,
    AHE_TARGET.blsSeriesId,
    nowMs,
  );
  if (!parsed.ok) {
    return parsed;
  }

  const observations: AheNormalizedObservation[] = parsed.points.map((pt) => {
    const prev1m = parsed.byMonthIndex.get(pt.monthIndex - 1) ?? null;
    const prev12m = parsed.byMonthIndex.get(pt.monthIndex - 12) ?? null;

    let derivedMomDollarChange: number | null = null;
    let momDollarStatus: DerivedMetricStatus;
    let derivedMomPct: number | null = null;
    let momPctStatus: DerivedMetricStatus;

    if (pt.rawValue === null || pt.validationStatus !== 'valid') {
      momDollarStatus = 'missing_current';
      momPctStatus = 'missing_current';
    } else if (
      !prev1m ||
      prev1m.rawValue === null ||
      prev1m.validationStatus !== 'valid'
    ) {
      momDollarStatus = 'missing_prior_period';
      momPctStatus = 'missing_prior_period';
    } else {
      derivedMomDollarChange = normalizeZero(pt.rawValue - prev1m.rawValue);
      momDollarStatus = 'computed';

      if (prev1m.rawValue <= 0) {
        momPctStatus = 'non_positive_base';
      } else {
        derivedMomPct = normalizeZero((pt.rawValue / prev1m.rawValue - 1) * 100);
        momPctStatus = 'computed';
      }
    }

    let derivedYoyPct: number | null = null;
    let yoyPctStatus: DerivedMetricStatus;

    if (pt.rawValue === null || pt.validationStatus !== 'valid') {
      yoyPctStatus = 'missing_current';
    } else if (
      !prev12m ||
      prev12m.rawValue === null ||
      prev12m.validationStatus !== 'valid'
    ) {
      yoyPctStatus = 'missing_prior_period';
    } else if (prev12m.rawValue <= 0) {
      yoyPctStatus = 'non_positive_base';
    } else {
      derivedYoyPct = normalizeZero((pt.rawValue / prev12m.rawValue - 1) * 100);
      yoyPctStatus = 'computed';
    }

    return {
      indicatorId: 'usd-ahe',
      officialSeriesId: 'CES0500000003',
      period: pt.period,
      isoMonth: pt.isoMonth,
      observationYear: pt.observationYear,
      observationMonth: pt.observationMonth,
      observationPeriod: pt.observationPeriod,
      monthIndex: pt.monthIndex,
      isIndexSeries: false,
      rawUnit: AHE_TARGET.rawUnit,
      derivedMomDollarUnit: BLS_AHE_DERIVED_MOM_DOLLAR_UNIT,
      derivedMomPctUnit: BLS_AHE_DERIVED_MOM_PCT_UNIT,
      derivedYoyPctUnit: BLS_AHE_DERIVED_YOY_PCT_UNIT,
      rawHourlyEarningsUsd: pt.rawValue,
      validationStatus: pt.validationStatus,
      derivedMomDollarChange,
      momDollarStatus,
      derivedMomPct,
      momPctStatus,
      momBasePeriod: prev1m ? prev1m.period : null,
      momBaseUsd: prev1m ? prev1m.rawValue : null,
      derivedYoyPct,
      yoyPctStatus,
      yoyBasePeriod: prev12m ? prev12m.period : null,
      yoyBaseUsd: prev12m ? prev12m.rawValue : null,
      isPreliminary: pt.isPreliminary,
      isUnavailable: pt.isUnavailable,
      footnoteCodes: pt.footnoteCodes,
      footnotes: pt.footnotes,
    };
  });

  const byDerivedMonth = new Map<number, AheNormalizedObservation>(
    observations.map((obs) => [obs.monthIndex, obs]),
  );

  const earliestObservation =
    observations.length > 0 ? observations[0] : null;
  const latestObservation =
    observations.length > 0 ? observations[observations.length - 1] : null;

  let latestValidObservation: AheNormalizedObservation | null = null;
  for (let i = observations.length - 1; i >= 0; i -= 1) {
    if (
      observations[i].validationStatus === 'valid' &&
      observations[i].rawHourlyEarningsUsd !== null
    ) {
      latestValidObservation = observations[i];
      break;
    }
  }

  const previousMonthObservation = latestObservation
    ? (byDerivedMonth.get(latestObservation.monthIndex - 1) ?? null)
    : null;
  const priorYearMonthObservation = latestObservation
    ? (byDerivedMonth.get(latestObservation.monthIndex - 12) ?? null)
    : null;

  return {
    ok: true,
    target: AHE_TARGET,
    observations,
    preliminaryPeriods: parsed.preliminaryPeriods,
    unavailablePeriods: parsed.unavailablePeriods,
    earliestObservation,
    latestObservation,
    latestValidObservation,
    previousMonthObservation,
    priorYearMonthObservation,
  };
}
