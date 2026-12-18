import { getOfficialSeriesMapping } from '../config/officialSeriesMap';
import { USD_INDICATOR_REGISTRY } from '../data/usdIndicatorRegistry';
import type {
  OfficialAgency,
  OfficialObservationFootnote,
  UsdIndicatorDefinition,
} from '../types/macro';
import type {
  BeaSeriesCode,
  BeaSnapshotFetchSuccess,
  BeaSnapshotFreshnessStatus,
  NormalizedBeaSeriesData,
} from './beaSnapshotConnectorService';
import type { BlsBrowserGetSuccess } from './blsDataConnectorService';
import type {
  BlsInflationFetchSuccess,
  BlsInflationIndicatorId,
  BlsInflationObservation,
} from './blsInflationConnectorService';
import {
  normalizeAheObservations,
  normalizeNfpObservations,
  type AheNormalizationResult,
  type AheNormalizedObservation,
  type NfpNormalizationResult,
  type NfpNormalizedObservation,
} from './blsPayrollEarningsNormalizer';
import type {
  NormalizedNyFedEffrObservation,
  NyFedEffrFetchSuccess,
  NyFedEffrFomcTargetBounds,
  NyFedMethodologyEra,
} from './nyFedRatesConnectorService';
import {
  buildCanonicalReleaseId,
  normalizeNumericZero,
} from './adminReleasePayloadBuilder';

/**
 * Pure adapter converting verified read-only official connector outputs into
 * Admin release-prefill candidates without inventing values, masking missing `X`
 * observations, dropping `P` preliminary flags, or conflating annualized/raw units.
 *
 * Strictly pure: zero Firestore imports or network/database writes.
 */

export type PrefillConnectorAdapterKind =
  | 'bls_payroll_nfp'
  | 'bls_earnings_ahe'
  | 'bls_inflation_cpi_ppi'
  | 'bls_direct_reported'
  | 'bls_jolts_thousands_to_millions'
  | 'bea_public_snapshot'
  | 'manual_required';

export type ManualRequiredReasonCode =
  | 'REQUIRES_OFF_BROWSER_FRED_OR_FEDERAL_API'
  | 'ADP_MANUAL_RELEASE_ENTRY'
  | 'ISM_UNSUPPORTED_PUBLIC_API'
  | 'IMMEDIATE_FOMC_ANNOUNCEMENT_REQUIRES_MANUAL_ENTRY';

export interface IndicatorPrefillSupportClassification {
  indicatorId: string;
  code: string;
  indicatorName: string;
  unitLabel: string;
  adapterKind: PrefillConnectorAdapterKind;
  canAutoPrefill: boolean;
  requiresManualEntry: boolean;
  manualReasonCode: ManualRequiredReasonCode | null;
  postEffectiveVerificationSource: 'nyfed_effr_t_plus_1' | null;
  officialReleaseUrl: string;
  rationale: string;
}

export interface PrefillReadyCandidate<TMeta = Record<string, unknown>> {
  status: 'ready';
  canUseAsPublishCandidate: true;
  indicatorId: string;
  code: string;
  indicatorName: string;
  canonicalReleaseId: string;
  referencePeriod: string;
  actualValueCandidate: number;
  unitLabel: string;
  sourceAgency: OfficialAgency;
  sourceUrl: string;
  sourceAttribution: string;
  suggestedCollectedUtcIso: string;
  isPreliminary: boolean;
  footnoteCodes: string[];
  footnotes: OfficialObservationFootnote[];
  warnings: string[];
  supportingMetadata: TMeta;
}

export interface PrefillUnavailableOrMissing {
  status: 'unavailable_or_missing';
  canUseAsPublishCandidate: false;
  indicatorId: string;
  code: string;
  canonicalReleaseId: string | null;
  referencePeriod: string | null;
  actualValueCandidate: null;
  isPreliminary: boolean;
  isUnavailable: boolean;
  footnoteCodes: string[];
  footnotes: OfficialObservationFootnote[];
  reason: string;
  supportingMetadata?: Record<string, unknown>;
}

export interface PrefillManualRequired {
  status: 'manual_required';
  canUseAsPublishCandidate: false;
  indicatorId: string;
  code: string;
  indicatorName: string;
  unitLabel: string;
  actualValueCandidate: null;
  manualReasonCode: ManualRequiredReasonCode;
  postEffectiveVerificationAvailable: boolean;
  officialReleaseUrl: string;
  reason: string;
}

export interface PrefillAdapterError {
  status: 'error';
  canUseAsPublishCandidate: false;
  indicatorId: string;
  errorCode: string;
  message: string;
}

export type OfficialReleasePrefillResult<TMeta = Record<string, unknown>> =
  | PrefillReadyCandidate<TMeta>
  | PrefillUnavailableOrMissing
  | PrefillManualRequired
  | PrefillAdapterError;

export interface BlsNfpSupportingMetadata {
  officialSeriesId: 'CES0000000001';
  rawUnit: string;
  derivedMomUnit: string;
  rawLevelThousands: number;
  momBasePeriod: string;
  momBaseLevelThousands: number;
}

export interface BlsAheSupportingMetadata {
  officialSeriesId: 'CES0500000003';
  isIndexSeries: false;
  rawUnit: string;
  derivedMomPctUnit: string;
  derivedYoyPctUnit: string;
  derivedMomDollarUnit: string;
  rawHourlyEarningsUsd: number;
  derivedMomDollarChange: number | null;
  derivedYoyPct: number | null;
  momBasePeriod: string;
  momBaseUsd: number;
  yoyBasePeriod: string | null;
  yoyBaseUsd: number | null;
}

export interface BlsInflationSupportingMetadata {
  officialSeriesId: BlsInflationObservation['officialSeriesId'];
  seasonalAdjustment: 'SA';
  seasonalAdjustmentNote: string;
  basePeriodLabel: string;
  rawUnit: string;
  derivedMomUnit: string;
  derivedYoyUnit: string;
  indexValue: number;
  momBasePeriod: string | null;
  momBaseValue: number | null;
  derivedYoyPctFromSaIndex: number | null;
  yoyBasePeriod: string | null;
  yoyBaseValue: number | null;
  preliminaryRevisionWindowMonths: number;
}

export interface BlsDirectSupportingMetadata {
  officialSeriesId: string;
  rawUnit: string;
  rawValue: number;
  scaleFactorApplied: number;
  registryUnitLabel: string;
}

export interface BeaCompanionSeriesSummary {
  seriesCode: BeaSeriesCode;
  sourceTable: NormalizedBeaSeriesData['sourceTable'];
  resolvedLine: number;
  unit: string;
  isAnnualizedRate: boolean;
  latestPeriod: string;
  latestValue: number;
}

export interface BeaSnapshotSupportingMetadata {
  snapshotIndicatorCode: BeaSnapshotFetchSuccess['snapshotIndicatorCode'];
  primarySeriesCode: BeaSeriesCode;
  sourceTable: NormalizedBeaSeriesData['sourceTable'];
  sourceFile: BeaSnapshotFetchSuccess['sourceFile'];
  expectedLine: number;
  resolvedLine: number;
  lineMatchesExpected: boolean;
  isAnnualizedRate: boolean;
  primaryUnit: string;
  annualizationNotice: string;
  freshnessStatus: BeaSnapshotFreshnessStatus;
  snapshotAgeHours: number;
  generatedAtUtc: string;
  sha256: string;
  companionSeries: BeaCompanionSeriesSummary[];
}

export interface NyFedEffrPostEffectiveVerificationResult {
  status: 'post_effective_verification_ready' | 'error';
  verificationRole: 'post_effective_t_plus_1_verification';
  isImmediateFomcAnnouncementCapture: false;
  canAutoPublishImmediateFomcRelease: false;
  indicatorId: 'usd-fomc';
  code: 'FOMC-RATE';
  observationDate: string | null;
  fomcTargetBounds: NyFedEffrFomcTargetBounds | null;
  /** Realized market transaction EFFR (%), strictly separated from policy target bounds */
  realizedEffrPercentRate: number | null;
  revisionIndicator: string | null;
  isRevised: boolean;
  methodologyEra: NyFedMethodologyEra | null;
  sourceAgency: string;
  sourceUrl: string;
  sourceAttribution: string;
  timingNotice: string;
  retrievedAt: string | null;
  errorMessage?: string;
}

const REGISTRY_BY_ID = new Map<string, UsdIndicatorDefinition>(
  USD_INDICATOR_REGISTRY.map((def) => [def.id, def]),
);

const BLS_DIRECT_OR_JOLTS_SPEC: Readonly<
  Record<
    string,
    {
      expectedSeriesId: string;
      cadence: 'Monthly' | 'Quarterly';
      adapterKind: 'bls_direct_reported' | 'bls_jolts_thousands_to_millions';
    }
  >
> = {
  'usd-unrate': {
    expectedSeriesId: 'LNS14000000',
    cadence: 'Monthly',
    adapterKind: 'bls_direct_reported',
  },
  'usd-civpart': {
    expectedSeriesId: 'LNS11300000',
    cadence: 'Monthly',
    adapterKind: 'bls_direct_reported',
  },
  'usd-eci': {
    expectedSeriesId: 'CIS1010000000000Q',
    cadence: 'Quarterly',
    adapterKind: 'bls_direct_reported',
  },
  'usd-jolts-open': {
    expectedSeriesId: 'JTS000000000000000JOL',
    cadence: 'Monthly',
    adapterKind: 'bls_jolts_thousands_to_millions',
  },
  'usd-jolts-hires': {
    expectedSeriesId: 'JTS000000000000000HIL',
    cadence: 'Monthly',
    adapterKind: 'bls_jolts_thousands_to_millions',
  },
  'usd-jolts-quits': {
    expectedSeriesId: 'JTS000000000000000QUL',
    cadence: 'Monthly',
    adapterKind: 'bls_jolts_thousands_to_millions',
  },
};

const STRICT_BLS_MONTH_PATTERN = /^M(0[1-9]|1[0-2])$/;
const STRICT_BLS_QUARTER_PATTERN = /^Q0([1-4])$/;
const BEA_QUARTERLY_PATTERN = /^(\d{4})(Q[1-4])$/;
const BEA_MONTHLY_PATTERN = /^(\d{4})M(0[1-9]|1[0-2])$/;

/**
 * Classifies how each canonical indicator in the 22-indicator registry is supported
 * for Admin official prefill vs mandatory manual verification.
 */
export function classifyIndicatorPrefillSupport(
  indicatorId: string,
): IndicatorPrefillSupportClassification | null {
  const def = REGISTRY_BY_ID.get(indicatorId);
  const mapping = getOfficialSeriesMapping(indicatorId);
  if (!def || !mapping) {
    return null;
  }

  if (indicatorId === 'usd-nfp') {
    return {
      indicatorId: def.id,
      code: def.code,
      indicatorName: def.name,
      unitLabel: def.unitLabel,
      adapterKind: 'bls_payroll_nfp',
      canAutoPrefill: true,
      requiresManualEntry: false,
      manualReasonCode: null,
      postEffectiveVerificationSource: null,
      officialReleaseUrl: mapping.officialReleaseUrl,
      rationale:
        'Prefills from BLS CES0000000001 via derived month-over-month payroll change in thousands (SA).',
    };
  }

  if (indicatorId === 'usd-ahe') {
    return {
      indicatorId: def.id,
      code: def.code,
      indicatorName: def.name,
      unitLabel: def.unitLabel,
      adapterKind: 'bls_earnings_ahe',
      canAutoPrefill: true,
      requiresManualEntry: false,
      manualReasonCode: null,
      postEffectiveVerificationSource: null,
      officialReleaseUrl: mapping.officialReleaseUrl,
      rationale:
        'Prefills canonical MoM % change from BLS CES0500000003 while preserving YoY % and nominal USD/hr level metadata.',
    };
  }

  if (
    indicatorId === 'usd-cpi-headline' ||
    indicatorId === 'usd-cpi-core' ||
    indicatorId === 'usd-ppi-headline' ||
    indicatorId === 'usd-ppi-core'
  ) {
    return {
      indicatorId: def.id,
      code: def.code,
      indicatorName: def.name,
      unitLabel: def.unitLabel,
      adapterKind: 'bls_inflation_cpi_ppi',
      canAutoPrefill: true,
      requiresManualEntry: false,
      manualReasonCode: null,
      postEffectiveVerificationSource: null,
      officialReleaseUrl: mapping.officialReleaseUrl,
      rationale:
        'Prefills derived MoM % change (SA) from BLS inflation connector while preserving SA 12-month % and raw index metadata.',
    };
  }

  if (
    indicatorId === 'usd-unrate' ||
    indicatorId === 'usd-civpart' ||
    indicatorId === 'usd-eci'
  ) {
    return {
      indicatorId: def.id,
      code: def.code,
      indicatorName: def.name,
      unitLabel: def.unitLabel,
      adapterKind: 'bls_direct_reported',
      canAutoPrefill: true,
      requiresManualEntry: false,
      manualReasonCode: null,
      postEffectiveVerificationSource: null,
      officialReleaseUrl: mapping.officialReleaseUrl,
      rationale:
        indicatorId === 'usd-eci'
          ? 'Prefills direct-reported 3-month % change (QoQ SA) from BLS CIS1010000000000Q (never from companion index).'
          : 'Prefills directly reported SA percentage rate from verified BLS series.',
    };
  }

  if (
    indicatorId === 'usd-jolts-open' ||
    indicatorId === 'usd-jolts-hires' ||
    indicatorId === 'usd-jolts-quits'
  ) {
    return {
      indicatorId: def.id,
      code: def.code,
      indicatorName: def.name,
      unitLabel: def.unitLabel,
      adapterKind: 'bls_jolts_thousands_to_millions',
      canAutoPrefill: true,
      requiresManualEntry: false,
      manualReasonCode: null,
      postEffectiveVerificationSource: null,
      officialReleaseUrl: mapping.officialReleaseUrl,
      rationale:
        'Converts BLS JOLTS raw thousands level to Millions (/ 1,000) to match canonical registry unitLabel.',
    };
  }

  if (
    indicatorId === 'usd-gdp' ||
    indicatorId === 'usd-pce-headline' ||
    indicatorId === 'usd-pce-core'
  ) {
    return {
      indicatorId: def.id,
      code: def.code,
      indicatorName: def.name,
      unitLabel: def.unitLabel,
      adapterKind: 'bea_public_snapshot',
      canAutoPrefill: true,
      requiresManualEntry: false,
      manualReasonCode: null,
      postEffectiveVerificationSource: null,
      officialReleaseUrl: mapping.officialReleaseUrl,
      rationale:
        'Prefills from official public BEA snapshot primary series while preserving companion levels/indices, annualization metadata, and freshness status.',
    };
  }

  if (indicatorId === 'usd-fomc') {
    return {
      indicatorId: def.id,
      code: def.code,
      indicatorName: def.name,
      unitLabel: def.unitLabel,
      adapterKind: 'manual_required',
      canAutoPrefill: false,
      requiresManualEntry: true,
      manualReasonCode: 'IMMEDIATE_FOMC_ANNOUNCEMENT_REQUIRES_MANUAL_ENTRY',
      postEffectiveVerificationSource: 'nyfed_effr_t_plus_1',
      officialReleaseUrl: mapping.officialReleaseUrl,
      rationale:
        'Immediate 14:00 ET FOMC decision release requires manual Admin entry from Federal Reserve Board announcement; NY Fed EFFR is strictly T+1 post-effective verification.',
    };
  }

  if (indicatorId === 'usd-adp') {
    return {
      indicatorId: def.id,
      code: def.code,
      indicatorName: def.name,
      unitLabel: def.unitLabel,
      adapterKind: 'manual_required',
      canAutoPrefill: false,
      requiresManualEntry: true,
      manualReasonCode: 'ADP_MANUAL_RELEASE_ENTRY',
      postEffectiveVerificationSource: null,
      officialReleaseUrl: mapping.officialReleaseUrl,
      rationale:
        'ADP Research provides no free public browser API; ADP monthly methodology is verified, and ADP/FRED licensing, API-key, and browser CORS restrictions prevent automated browser ingestion (manual Admin entry required).',
    };
  }

  if (indicatorId === 'usd-ism-mfg' || indicatorId === 'usd-ism-svc') {
    return {
      indicatorId: def.id,
      code: def.code,
      indicatorName: def.name,
      unitLabel: def.unitLabel,
      adapterKind: 'manual_required',
      canAutoPrefill: false,
      requiresManualEntry: true,
      manualReasonCode: 'ISM_UNSUPPORTED_PUBLIC_API',
      postEffectiveVerificationSource: null,
      officialReleaseUrl: mapping.officialReleaseUrl,
      rationale:
        'ISM provides no free public REST API and was removed from FRED; requires verified manual Admin entry.',
    };
  }

  // Remaining FRED / DOL / Census indicators without keyless browser connector (usd-iclaims, usd-cclaims, usd-retail)
  return {
    indicatorId: def.id,
    code: def.code,
    indicatorName: def.name,
    unitLabel: def.unitLabel,
    adapterKind: 'manual_required',
    canAutoPrefill: false,
    requiresManualEntry: true,
    manualReasonCode: 'REQUIRES_OFF_BROWSER_FRED_OR_FEDERAL_API',
    postEffectiveVerificationSource: null,
    officialReleaseUrl: mapping.officialReleaseUrl,
    rationale:
      'Requires off-browser API key or verified manual Admin entry; no free browser-compatible keyless connector is enabled.',
  };
}

export function listAllIndicatorPrefillSupport(): IndicatorPrefillSupportClassification[] {
  return USD_INDICATOR_REGISTRY.map(
    (def) => classifyIndicatorPrefillSupport(def.id)!,
  );
}

/**
 * Classifies manual-required indicators (FRED/DOL/Census, ADP, ISM, and immediate FOMC).
 */
export function adaptManualRequiredIndicatorPrefill(
  indicatorId: string,
): PrefillManualRequired | PrefillAdapterError {
  const classification = classifyIndicatorPrefillSupport(indicatorId);
  if (!classification) {
    return {
      status: 'error',
      canUseAsPublishCandidate: false,
      indicatorId,
      errorCode: 'UNKNOWN_INDICATOR',
      message: `Indicator "${indicatorId}" does not exist in USD_INDICATOR_REGISTRY.`,
    };
  }

  if (!classification.requiresManualEntry || !classification.manualReasonCode) {
    return {
      status: 'error',
      canUseAsPublishCandidate: false,
      indicatorId,
      errorCode: 'NOT_MANUAL_REQUIRED',
      message: `Indicator "${indicatorId}" supports automated connector prefill (${classification.adapterKind}) and is not manual_required.`,
    };
  }

  return {
    status: 'manual_required',
    canUseAsPublishCandidate: false,
    indicatorId: classification.indicatorId,
    code: classification.code,
    indicatorName: classification.indicatorName,
    unitLabel: classification.unitLabel,
    actualValueCandidate: null,
    manualReasonCode: classification.manualReasonCode,
    postEffectiveVerificationAvailable:
      classification.postEffectiveVerificationSource !== null,
    officialReleaseUrl: classification.officialReleaseUrl,
    reason: classification.rationale,
  };
}

function isBlsBrowserGetSuccess(
  input: BlsBrowserGetSuccess | NfpNormalizationResult | AheNormalizationResult,
): input is BlsBrowserGetSuccess {
  return 'transport' in input && input.transport === 'browser-get-v1';
}

function buildFootnoteMetadata(footnotes: readonly OfficialObservationFootnote[]): {
  footnoteCodes: string[];
  footnotes: OfficialObservationFootnote[];
  isPreliminary: boolean;
  isUnavailable: boolean;
} {
  const copied = footnotes.map((fn) => ({ code: fn.code, text: fn.text }));
  const codes = copied
    .map((fn) => (fn.code ? fn.code.trim() : ''))
    .filter((code) => code.length > 0);
  return {
    footnoteCodes: codes,
    footnotes: copied,
    isPreliminary: codes.some((code) => code.toUpperCase() === 'P'),
    isUnavailable: codes.some((code) => code.toUpperCase() === 'X'),
  };
}

/**
 * Pure prefill adapter for Non-Farm Payrolls (`usd-nfp`, BLS `CES0000000001`).
 * Uses `normalizeNfpObservations`, preserves numeric 0 and `P` flags, and rejects `X`/missing.
 */
export function adaptBlsNfpPrefill(
  input: BlsBrowserGetSuccess | NfpNormalizationResult,
  options?: {
    targetIsoMonth?: string;
    retrievedAtIso?: string;
    sourceUrl?: string;
    sourceAttribution?: string;
  },
): OfficialReleasePrefillResult<BlsNfpSupportingMetadata> {
  const def = REGISTRY_BY_ID.get('usd-nfp')!;
  const mapping = getOfficialSeriesMapping('usd-nfp')!;

  let normalized: NfpNormalizationResult;
  let sourceUrl = options?.sourceUrl ?? mapping.officialReleaseUrl;
  let sourceAttribution =
    options?.sourceAttribution ??
    'Bureau of Labor Statistics (BLS) Public Data API v1';
  let retrievedAtIso = options?.retrievedAtIso ?? '';

  if (isBlsBrowserGetSuccess(input)) {
    if (
      input.indicatorId !== 'usd-nfp' ||
      input.officialSeriesId !== 'CES0000000001'
    ) {
      return {
        status: 'error',
        canUseAsPublishCandidate: false,
        indicatorId: 'usd-nfp',
        errorCode: 'SERIES_MISMATCH',
        message: `Expected usd-nfp / CES0000000001, got ${input.indicatorId} / ${input.officialSeriesId}.`,
      };
    }
    normalized = normalizeNfpObservations(input.observations);
    sourceUrl = input.sourceUrl;
    sourceAttribution = input.sourceAttribution;
    retrievedAtIso = input.retrievedAt;
  } else {
    normalized = input;
    sourceUrl =
      options?.sourceUrl ??
      (normalized.ok ? normalized.target.officialReleaseUrl : sourceUrl);
    sourceAttribution =
      options?.sourceAttribution ??
      (normalized.ok ? normalized.target.sourceAttribution : sourceAttribution);
  }

  if (!normalized.ok) {
    return {
      status: 'error',
      canUseAsPublishCandidate: false,
      indicatorId: 'usd-nfp',
      errorCode: normalized.error.code,
      message: normalized.error.message,
    };
  }

  const targetObs: NfpNormalizedObservation | null = options?.targetIsoMonth
    ? (normalized.observations.find(
        (obs) => obs.isoMonth === options.targetIsoMonth,
      ) ?? null)
    : normalized.latestObservation;

  if (!targetObs) {
    return {
      status: 'unavailable_or_missing',
      canUseAsPublishCandidate: false,
      indicatorId: 'usd-nfp',
      code: def.code,
      canonicalReleaseId: options?.targetIsoMonth
        ? `usd-nfp__${options.targetIsoMonth}`
        : null,
      referencePeriod: options?.targetIsoMonth ?? null,
      actualValueCandidate: null,
      isPreliminary: false,
      isUnavailable: true,
      footnoteCodes: [],
      footnotes: [],
      reason: options?.targetIsoMonth
        ? `No NFP observation found for ${options.targetIsoMonth}.`
        : 'No NFP observations available.',
    };
  }

  const releaseIdRes = buildCanonicalReleaseId('usd-nfp', targetObs.isoMonth);
  const canonicalReleaseId = releaseIdRes.ok ? releaseIdRes.data : null;

  if (
    targetObs.isUnavailable ||
    targetObs.rawLevelThousands === null ||
    targetObs.validationStatus !== 'valid' ||
    targetObs.derivedMomStatus !== 'computed' ||
    targetObs.derivedMomChangeThousands === null ||
    targetObs.momBasePeriod === null ||
    targetObs.momBaseLevelThousands === null
  ) {
    return {
      status: 'unavailable_or_missing',
      canUseAsPublishCandidate: false,
      indicatorId: 'usd-nfp',
      code: def.code,
      canonicalReleaseId,
      referencePeriod: targetObs.isoMonth,
      actualValueCandidate: null,
      isPreliminary: targetObs.isPreliminary,
      isUnavailable: true,
      footnoteCodes: [...targetObs.footnoteCodes],
      footnotes: targetObs.footnotes.map((fn) => ({ ...fn })),
      reason: `NFP observation ${targetObs.isoMonth} cannot produce a verified MoM change (${targetObs.isUnavailable ? 'marked unavailable / X' : targetObs.derivedMomStatus}).`,
    };
  }

  if (!canonicalReleaseId) {
    return {
      status: 'error',
      canUseAsPublishCandidate: false,
      indicatorId: 'usd-nfp',
      errorCode: 'INVALID_RELEASE_ID',
      message: releaseIdRes.ok ? 'Invalid release ID' : releaseIdRes.error.message,
    };
  }

  const warnings: string[] = [];
  if (targetObs.isPreliminary) {
    warnings.push(
      `BLS marks ${targetObs.isoMonth} NFP as Preliminary (P) and subject to revision in subsequent Employment Situation releases.`,
    );
  }

  return {
    status: 'ready',
    canUseAsPublishCandidate: true,
    indicatorId: 'usd-nfp',
    code: def.code,
    indicatorName: def.name,
    canonicalReleaseId,
    referencePeriod: targetObs.isoMonth,
    actualValueCandidate: normalizeNumericZero(targetObs.derivedMomChangeThousands),
    unitLabel: def.unitLabel,
    sourceAgency: def.agency,
    sourceUrl,
    sourceAttribution,
    suggestedCollectedUtcIso: retrievedAtIso,
    isPreliminary: targetObs.isPreliminary,
    footnoteCodes: [...targetObs.footnoteCodes],
    footnotes: targetObs.footnotes.map((fn) => ({ ...fn })),
    warnings,
    supportingMetadata: {
      officialSeriesId: 'CES0000000001',
      rawUnit: targetObs.rawUnit,
      derivedMomUnit: targetObs.derivedMomUnit,
      rawLevelThousands: targetObs.rawLevelThousands,
      momBasePeriod: targetObs.momBasePeriod,
      momBaseLevelThousands: targetObs.momBaseLevelThousands,
    },
  };
}

/**
 * Pure prefill adapter for Average Hourly Earnings (`usd-ahe`, BLS `CES0500000003`).
 * Selects derived MoM % change as canonical scalar, preserves YoY % and nominal USD/hr level.
 */
export function adaptBlsAhePrefill(
  input: BlsBrowserGetSuccess | AheNormalizationResult,
  options?: {
    targetIsoMonth?: string;
    retrievedAtIso?: string;
    sourceUrl?: string;
    sourceAttribution?: string;
  },
): OfficialReleasePrefillResult<BlsAheSupportingMetadata> {
  const def = REGISTRY_BY_ID.get('usd-ahe')!;
  const mapping = getOfficialSeriesMapping('usd-ahe')!;

  let normalized: AheNormalizationResult;
  let sourceUrl = options?.sourceUrl ?? mapping.officialReleaseUrl;
  let sourceAttribution =
    options?.sourceAttribution ??
    'Bureau of Labor Statistics (BLS) Public Data API v1';
  let retrievedAtIso = options?.retrievedAtIso ?? '';

  if (isBlsBrowserGetSuccess(input)) {
    if (
      input.indicatorId !== 'usd-ahe' ||
      input.officialSeriesId !== 'CES0500000003'
    ) {
      return {
        status: 'error',
        canUseAsPublishCandidate: false,
        indicatorId: 'usd-ahe',
        errorCode: 'SERIES_MISMATCH',
        message: `Expected usd-ahe / CES0500000003, got ${input.indicatorId} / ${input.officialSeriesId}.`,
      };
    }
    normalized = normalizeAheObservations(input.observations);
    sourceUrl = input.sourceUrl;
    sourceAttribution = input.sourceAttribution;
    retrievedAtIso = input.retrievedAt;
  } else {
    normalized = input;
    sourceUrl =
      options?.sourceUrl ??
      (normalized.ok ? normalized.target.officialReleaseUrl : sourceUrl);
    sourceAttribution =
      options?.sourceAttribution ??
      (normalized.ok ? normalized.target.sourceAttribution : sourceAttribution);
  }

  if (!normalized.ok) {
    return {
      status: 'error',
      canUseAsPublishCandidate: false,
      indicatorId: 'usd-ahe',
      errorCode: normalized.error.code,
      message: normalized.error.message,
    };
  }

  const targetObs: AheNormalizedObservation | null = options?.targetIsoMonth
    ? (normalized.observations.find(
        (obs) => obs.isoMonth === options.targetIsoMonth,
      ) ?? null)
    : normalized.latestObservation;

  if (!targetObs) {
    return {
      status: 'unavailable_or_missing',
      canUseAsPublishCandidate: false,
      indicatorId: 'usd-ahe',
      code: def.code,
      canonicalReleaseId: options?.targetIsoMonth
        ? `usd-ahe__${options.targetIsoMonth}`
        : null,
      referencePeriod: options?.targetIsoMonth ?? null,
      actualValueCandidate: null,
      isPreliminary: false,
      isUnavailable: true,
      footnoteCodes: [],
      footnotes: [],
      reason: options?.targetIsoMonth
        ? `No AHE observation found for ${options.targetIsoMonth}.`
        : 'No AHE observations available.',
    };
  }

  const releaseIdRes = buildCanonicalReleaseId('usd-ahe', targetObs.isoMonth);
  const canonicalReleaseId = releaseIdRes.ok ? releaseIdRes.data : null;

  if (
    targetObs.isUnavailable ||
    targetObs.rawHourlyEarningsUsd === null ||
    targetObs.validationStatus !== 'valid' ||
    targetObs.momPctStatus !== 'computed' ||
    targetObs.derivedMomPct === null ||
    targetObs.momBasePeriod === null ||
    targetObs.momBaseUsd === null
  ) {
    return {
      status: 'unavailable_or_missing',
      canUseAsPublishCandidate: false,
      indicatorId: 'usd-ahe',
      code: def.code,
      canonicalReleaseId,
      referencePeriod: targetObs.isoMonth,
      actualValueCandidate: null,
      isPreliminary: targetObs.isPreliminary,
      isUnavailable: true,
      footnoteCodes: [...targetObs.footnoteCodes],
      footnotes: targetObs.footnotes.map((fn) => ({ ...fn })),
      reason: `AHE observation ${targetObs.isoMonth} cannot produce a verified MoM % change (${targetObs.isUnavailable ? 'marked unavailable / X' : targetObs.momPctStatus}).`,
    };
  }

  if (!canonicalReleaseId) {
    return {
      status: 'error',
      canUseAsPublishCandidate: false,
      indicatorId: 'usd-ahe',
      errorCode: 'INVALID_RELEASE_ID',
      message: releaseIdRes.ok ? 'Invalid release ID' : releaseIdRes.error.message,
    };
  }

  const warnings: string[] = [];
  if (targetObs.isPreliminary) {
    warnings.push(
      `BLS marks ${targetObs.isoMonth} AHE as Preliminary (P).`,
    );
  }
  if (targetObs.yoyPctStatus !== 'computed') {
    warnings.push(
      `12-month YoY % change is unavailable (${targetObs.yoyPctStatus}); MoM % remains valid.`,
    );
  }

  return {
    status: 'ready',
    canUseAsPublishCandidate: true,
    indicatorId: 'usd-ahe',
    code: def.code,
    indicatorName: def.name,
    canonicalReleaseId,
    referencePeriod: targetObs.isoMonth,
    actualValueCandidate: normalizeNumericZero(targetObs.derivedMomPct),
    unitLabel: def.unitLabel,
    sourceAgency: def.agency,
    sourceUrl,
    sourceAttribution,
    suggestedCollectedUtcIso: retrievedAtIso,
    isPreliminary: targetObs.isPreliminary,
    footnoteCodes: [...targetObs.footnoteCodes],
    footnotes: targetObs.footnotes.map((fn) => ({ ...fn })),
    warnings,
    supportingMetadata: {
      officialSeriesId: 'CES0500000003',
      isIndexSeries: false,
      rawUnit: targetObs.rawUnit,
      derivedMomPctUnit: targetObs.derivedMomPctUnit,
      derivedYoyPctUnit: targetObs.derivedYoyPctUnit,
      derivedMomDollarUnit: targetObs.derivedMomDollarUnit,
      rawHourlyEarningsUsd: targetObs.rawHourlyEarningsUsd,
      derivedMomDollarChange: targetObs.derivedMomDollarChange,
      derivedYoyPct: targetObs.derivedYoyPct,
      momBasePeriod: targetObs.momBasePeriod,
      momBaseUsd: targetObs.momBaseUsd,
      yoyBasePeriod: targetObs.yoyBasePeriod,
      yoyBaseUsd: targetObs.yoyBaseUsd,
    },
  };
}

/**
 * Pure prefill adapter for CPI & PPI (`blsInflationConnectorService.ts`).
 * Uses derived SA MoM % as scalar `actualValueCandidate`, preserves `0.0%` and `P` flags,
 * rejects `X`/missing observations, and distinguishes SA 12-month growth from NSA headline.
 */
export function adaptBlsInflationPrefill(
  input: BlsInflationFetchSuccess,
  options?: { targetIsoMonth?: string },
): OfficialReleasePrefillResult<BlsInflationSupportingMetadata> {
  const def = REGISTRY_BY_ID.get(input.indicatorId);
  const mapping = getOfficialSeriesMapping(input.indicatorId);
  if (!def || !mapping) {
    return {
      status: 'error',
      canUseAsPublishCandidate: false,
      indicatorId: input.indicatorId,
      errorCode: 'UNKNOWN_INDICATOR',
      message: `Unknown inflation indicator "${input.indicatorId}".`,
    };
  }

  const allowedIds: ReadonlySet<BlsInflationIndicatorId> = new Set([
    'usd-cpi-headline',
    'usd-cpi-core',
    'usd-ppi-headline',
    'usd-ppi-core',
  ]);
  if (!allowedIds.has(input.indicatorId) || input.officialSeriesId !== mapping.blsSeriesId) {
    return {
      status: 'error',
      canUseAsPublishCandidate: false,
      indicatorId: input.indicatorId,
      errorCode: 'SERIES_MISMATCH',
      message: `Inflation connector series "${input.officialSeriesId}" does not match mapping "${mapping.blsSeriesId}".`,
    };
  }

  const targetObs: BlsInflationObservation | null = options?.targetIsoMonth
    ? (input.observations.find((obs) => obs.isoMonth === options.targetIsoMonth) ??
        null)
    : input.latestObservation;

  if (!targetObs) {
    return {
      status: 'unavailable_or_missing',
      canUseAsPublishCandidate: false,
      indicatorId: input.indicatorId,
      code: def.code,
      canonicalReleaseId: options?.targetIsoMonth
        ? `${input.indicatorId}__${options.targetIsoMonth}`
        : null,
      referencePeriod: options?.targetIsoMonth ?? null,
      actualValueCandidate: null,
      isPreliminary: false,
      isUnavailable: true,
      footnoteCodes: [],
      footnotes: [],
      reason: options?.targetIsoMonth
        ? `No inflation observation found for ${options.targetIsoMonth}.`
        : 'No inflation observations available.',
    };
  }

  const releaseIdRes = buildCanonicalReleaseId(
    input.indicatorId,
    targetObs.isoMonth,
  );
  const canonicalReleaseId = releaseIdRes.ok ? releaseIdRes.data : null;

  if (
    targetObs.isUnavailable ||
    targetObs.indexValue === null ||
    targetObs.validationStatus !== 'valid' ||
    targetObs.momStatus !== 'computed' ||
    targetObs.momPct === null
  ) {
    return {
      status: 'unavailable_or_missing',
      canUseAsPublishCandidate: false,
      indicatorId: input.indicatorId,
      code: def.code,
      canonicalReleaseId,
      referencePeriod: targetObs.isoMonth,
      actualValueCandidate: null,
      isPreliminary: targetObs.isPreliminary,
      isUnavailable: true,
      footnoteCodes: [...targetObs.footnoteCodes],
      footnotes: targetObs.footnotes.map((fn) => ({ ...fn })),
      reason: `${input.code} observation ${targetObs.isoMonth} cannot become a numeric publish candidate (${targetObs.isUnavailable ? 'marked unavailable / X' : targetObs.momStatus}).`,
    };
  }

  if (!canonicalReleaseId) {
    return {
      status: 'error',
      canUseAsPublishCandidate: false,
      indicatorId: input.indicatorId,
      errorCode: 'INVALID_RELEASE_ID',
      message: releaseIdRes.ok ? 'Invalid release ID' : releaseIdRes.error.message,
    };
  }

  const warnings: string[] = [];
  if (targetObs.isPreliminary) {
    warnings.push(
      `BLS marks ${targetObs.isoMonth} ${input.code} as Preliminary (P)${input.preliminaryRevisionWindowMonths > 0 ? ` (up to ${input.preliminaryRevisionWindowMonths}-month revision window)` : ''}.`,
    );
  }
  if (targetObs.yoyStatus !== 'computed') {
    warnings.push(
      `Derived 12-month SA index % change is unavailable (${targetObs.yoyStatus}).`,
    );
  }

  return {
    status: 'ready',
    canUseAsPublishCandidate: true,
    indicatorId: input.indicatorId,
    code: def.code,
    indicatorName: def.name,
    canonicalReleaseId,
    referencePeriod: targetObs.isoMonth,
    actualValueCandidate: normalizeNumericZero(targetObs.momPct),
    unitLabel: def.unitLabel,
    sourceAgency: input.sourceAgency,
    sourceUrl: input.sourceUrl,
    sourceAttribution: input.sourceAttribution,
    suggestedCollectedUtcIso: input.retrievedAt,
    isPreliminary: targetObs.isPreliminary,
    footnoteCodes: [...targetObs.footnoteCodes],
    footnotes: targetObs.footnotes.map((fn) => ({ ...fn })),
    warnings,
    supportingMetadata: {
      officialSeriesId: targetObs.officialSeriesId,
      seasonalAdjustment: 'SA',
      seasonalAdjustmentNote: input.seasonalAdjustmentNote,
      basePeriodLabel: input.basePeriodLabel,
      rawUnit: input.rawUnit,
      derivedMomUnit: input.derivedMomUnit,
      derivedYoyUnit: input.derivedYoyUnit,
      indexValue: targetObs.indexValue,
      momBasePeriod: targetObs.momBasePeriod,
      momBaseValue: targetObs.momBaseValue,
      derivedYoyPctFromSaIndex: targetObs.yoyPct,
      yoyBasePeriod: targetObs.yoyBasePeriod,
      yoyBaseValue: targetObs.yoyBaseValue,
      preliminaryRevisionWindowMonths: input.preliminaryRevisionWindowMonths,
    },
  };
}

/**
 * Pure prefill adapter for directly supported BLS series (`usd-unrate`, `usd-civpart`, `usd-eci`)
 * and JOLTS thousands-to-millions series (`usd-jolts-open`, `usd-jolts-hires`, `usd-jolts-quits`).
 *
 * Strictly rejects companion ECI index series `CIS1010000000000I` and BLS annual `M13` rows.
 */
export function adaptBlsDirectSeriesPrefill(
  input: BlsBrowserGetSuccess,
  options?: { targetReferencePeriod?: string },
): OfficialReleasePrefillResult<BlsDirectSupportingMetadata> {
  const spec = BLS_DIRECT_OR_JOLTS_SPEC[input.indicatorId];
  const def = REGISTRY_BY_ID.get(input.indicatorId);
  const mapping = getOfficialSeriesMapping(input.indicatorId);

  if (!spec || !def || !mapping) {
    return {
      status: 'error',
      canUseAsPublishCandidate: false,
      indicatorId: input.indicatorId,
      errorCode: 'UNSUPPORTED_DIRECT_BLS_INDICATOR',
      message: `Indicator "${input.indicatorId}" is not handled by adaptBlsDirectSeriesPrefill.`,
    };
  }

  const scaleFactor = mapping.unitScaleFactor;
  if (
    typeof scaleFactor !== 'number' ||
    !Number.isFinite(scaleFactor) ||
    scaleFactor <= 0
  ) {
    return {
      status: 'error',
      canUseAsPublishCandidate: false,
      indicatorId: input.indicatorId,
      errorCode: 'INVALID_UNIT_SCALE_FACTOR',
      message: `Indicator "${input.indicatorId}" has invalid or missing unitScaleFactor (${String(scaleFactor)}).`,
    };
  }

  if (input.officialSeriesId !== spec.expectedSeriesId) {
    return {
      status: 'error',
      canUseAsPublishCandidate: false,
      indicatorId: input.indicatorId,
      errorCode: 'SERIES_MISMATCH',
      message: `Series "${input.officialSeriesId}" rejected for "${input.indicatorId}"; expected primary series "${spec.expectedSeriesId}".`,
    };
  }

  const parsedEntries: Array<{
    referencePeriod: string;
    sortKey: number;
    obs: BlsBrowserGetSuccess['observations'][number];
  }> = [];
  const seenPeriods = new Set<string>();

  for (const obs of input.observations) {
    if (obs.officialSeriesId !== spec.expectedSeriesId) {
      return {
        status: 'error',
        canUseAsPublishCandidate: false,
        indicatorId: input.indicatorId,
        errorCode: 'SERIES_MISMATCH',
        message: `Observation series "${obs.officialSeriesId}" does not match expected "${spec.expectedSeriesId}".`,
      };
    }

    const period = obs.observationPeriod.trim();
    if (period === 'M13') {
      return {
        status: 'error',
        canUseAsPublishCandidate: false,
        indicatorId: input.indicatorId,
        errorCode: 'INVALID_PERIOD_M13',
        message: `BLS annual period "M13" (${obs.observationYear}) is rejected for "${input.indicatorId}".`,
      };
    }

    let referencePeriod: string;
    let sortKey: number;

    if (spec.cadence === 'Monthly') {
      const monthMatch = STRICT_BLS_MONTH_PATTERN.exec(period);
      if (!monthMatch) {
        return {
          status: 'error',
          canUseAsPublishCandidate: false,
          indicatorId: input.indicatorId,
          errorCode: 'INVALID_PERIOD',
          message: `Monthly series "${spec.expectedSeriesId}" requires M01-M12 period (got "${period}").`,
        };
      }
      const monthNum = Number(monthMatch[1]);
      referencePeriod = `${obs.observationYear}-${monthMatch[1]}`;
      sortKey = obs.observationYear * 12 + monthNum;
    } else {
      const qtrMatch = STRICT_BLS_QUARTER_PATTERN.exec(period);
      if (!qtrMatch) {
        return {
          status: 'error',
          canUseAsPublishCandidate: false,
          indicatorId: input.indicatorId,
          errorCode: 'INVALID_PERIOD',
          message: `Quarterly series "${spec.expectedSeriesId}" requires Q01-Q04 period (got "${period}").`,
        };
      }
      const qNum = Number(qtrMatch[1]);
      referencePeriod = `${obs.observationYear}-Q${qtrMatch[1]}`;
      sortKey = obs.observationYear * 4 + qNum;
    }

    if (seenPeriods.has(referencePeriod)) {
      return {
        status: 'error',
        canUseAsPublishCandidate: false,
        indicatorId: input.indicatorId,
        errorCode: 'DUPLICATE_PERIOD',
        message: `Duplicate period "${referencePeriod}" in "${spec.expectedSeriesId}".`,
      };
    }
    seenPeriods.add(referencePeriod);

    parsedEntries.push({ referencePeriod, sortKey, obs });
  }

  parsedEntries.sort((a, b) => a.sortKey - b.sortKey);

  const selected = options?.targetReferencePeriod
    ? (parsedEntries.find(
        (entry) => entry.referencePeriod === options.targetReferencePeriod,
      ) ?? null)
    : parsedEntries.length > 0
      ? parsedEntries[parsedEntries.length - 1]
      : null;

  if (!selected) {
    return {
      status: 'unavailable_or_missing',
      canUseAsPublishCandidate: false,
      indicatorId: input.indicatorId,
      code: def.code,
      canonicalReleaseId: options?.targetReferencePeriod
        ? `${input.indicatorId}__${options.targetReferencePeriod}`
        : null,
      referencePeriod: options?.targetReferencePeriod ?? null,
      actualValueCandidate: null,
      isPreliminary: false,
      isUnavailable: true,
      footnoteCodes: [],
      footnotes: [],
      reason: options?.targetReferencePeriod
        ? `No observation found for ${options.targetReferencePeriod}.`
        : `No observations available for ${input.indicatorId}.`,
    };
  }

  const footnoteInfo = buildFootnoteMetadata(selected.obs.footnotes);
  const releaseIdRes = buildCanonicalReleaseId(
    input.indicatorId,
    selected.referencePeriod,
  );
  const canonicalReleaseId = releaseIdRes.ok ? releaseIdRes.data : null;

  if (
    footnoteInfo.isUnavailable ||
    selected.obs.validationStatus !== 'valid' ||
    selected.obs.rawValue === null ||
    !Number.isFinite(selected.obs.rawValue)
  ) {
    return {
      status: 'unavailable_or_missing',
      canUseAsPublishCandidate: false,
      indicatorId: input.indicatorId,
      code: def.code,
      canonicalReleaseId,
      referencePeriod: selected.referencePeriod,
      actualValueCandidate: null,
      isPreliminary: footnoteInfo.isPreliminary,
      isUnavailable: true,
      footnoteCodes: footnoteInfo.footnoteCodes,
      footnotes: footnoteInfo.footnotes,
      reason: `${input.code} observation ${selected.referencePeriod} is unavailable or missing (${footnoteInfo.isUnavailable ? 'BLS footnote X / missing_value' : 'null rawValue'}).`,
    };
  }

  if (!canonicalReleaseId) {
    return {
      status: 'error',
      canUseAsPublishCandidate: false,
      indicatorId: input.indicatorId,
      errorCode: 'INVALID_RELEASE_ID',
      message: releaseIdRes.ok ? 'Invalid release ID' : releaseIdRes.error.message,
    };
  }

  const rawValue = normalizeNumericZero(selected.obs.rawValue);
  const scaledValue = normalizeNumericZero(rawValue * scaleFactor);

  const warnings: string[] = [];
  if (footnoteInfo.isPreliminary) {
    warnings.push(
      `BLS marks ${selected.referencePeriod} ${input.code} as Preliminary (P).`,
    );
  }

  return {
    status: 'ready',
    canUseAsPublishCandidate: true,
    indicatorId: input.indicatorId,
    code: def.code,
    indicatorName: def.name,
    canonicalReleaseId,
    referencePeriod: selected.referencePeriod,
    actualValueCandidate: scaledValue,
    unitLabel: def.unitLabel,
    sourceAgency: input.sourceAgency,
    sourceUrl: input.sourceUrl,
    sourceAttribution: input.sourceAttribution,
    suggestedCollectedUtcIso: input.retrievedAt,
    isPreliminary: footnoteInfo.isPreliminary,
    footnoteCodes: footnoteInfo.footnoteCodes,
    footnotes: footnoteInfo.footnotes,
    warnings,
    supportingMetadata: {
      officialSeriesId: spec.expectedSeriesId,
      rawUnit: selected.obs.unit,
      rawValue,
      scaleFactorApplied: scaleFactor,
      registryUnitLabel: def.unitLabel,
    },
  };
}

function normalizeBeaPeriodToReferencePeriod(
  beaPeriod: string,
  expectedFrequency: 'Quarterly' | 'Monthly',
): string | null {
  const trimmed = beaPeriod.trim();
  if (expectedFrequency === 'Quarterly') {
    const m = BEA_QUARTERLY_PATTERN.exec(trimmed);
    return m ? `${m[1]}-${m[2]}` : null;
  }
  const m = BEA_MONTHLY_PATTERN.exec(trimmed);
  return m ? `${m[1]}-${m[2]}` : null;
}

/**
 * Pure prefill adapter for BEA public snapshot indicators (`usd-gdp`, `usd-pce-headline`, `usd-pce-core`).
 * Selects only the verified primary series, keeps companion series separated, preserves
 * annualized vs non-annualized flags, surfaces Core PCE line drift warnings, and surfaces stale warnings.
 */
export function adaptBeaSnapshotPrefill(
  input: BeaSnapshotFetchSuccess,
  options?: { targetReferencePeriod?: string },
): OfficialReleasePrefillResult<BeaSnapshotSupportingMetadata> {
  const def = REGISTRY_BY_ID.get(input.indicatorId);
  const mapping = getOfficialSeriesMapping(input.indicatorId);
  if (!def || !mapping) {
    return {
      status: 'error',
      canUseAsPublishCandidate: false,
      indicatorId: input.indicatorId,
      errorCode: 'UNKNOWN_INDICATOR',
      message: `Unknown BEA indicator "${input.indicatorId}".`,
    };
  }

  const primarySeries = input.series.find(
    (s) =>
      s.seriesCode === input.primarySeriesCode && s.seriesRole === 'primary',
  );
  if (!primarySeries) {
    return {
      status: 'error',
      canUseAsPublishCandidate: false,
      indicatorId: input.indicatorId,
      errorCode: 'MISSING_PRIMARY_SERIES',
      message: `BEA snapshot for "${input.indicatorId}" does not contain primary series "${input.primarySeriesCode}".`,
    };
  }

  // Enforce explicit distinction: GDP primary is annualized SAAR; PCE primary MoM % is non-annualized
  if (input.indicatorId === 'usd-gdp' && !primarySeries.isAnnualizedRate) {
    return {
      status: 'error',
      canUseAsPublishCandidate: false,
      indicatorId: input.indicatorId,
      errorCode: 'ANNUALIZATION_MISMATCH',
      message: 'Real GDP primary series A191RL must be marked isAnnualizedRate: true.',
    };
  }
  if (
    (input.indicatorId === 'usd-pce-headline' ||
      input.indicatorId === 'usd-pce-core') &&
    primarySeries.isAnnualizedRate
  ) {
    return {
      status: 'error',
      canUseAsPublishCandidate: false,
      indicatorId: input.indicatorId,
      errorCode: 'ANNUALIZATION_MISMATCH',
      message: `PCE monthly % change series "${primarySeries.seriesCode}" must not be marked annualized.`,
    };
  }

  const expectedFrequency =
    input.indicatorId === 'usd-gdp' ? 'Quarterly' : 'Monthly';
  if (primarySeries.frequency !== expectedFrequency) {
    return {
      status: 'error',
      canUseAsPublishCandidate: false,
      indicatorId: input.indicatorId,
      errorCode: 'FREQUENCY_MISMATCH',
      message: `Expected ${expectedFrequency} frequency for ${input.indicatorId}, received ${primarySeries.frequency}.`,
    };
  }

  const matchingPoint = options?.targetReferencePeriod
    ? (primarySeries.observations.find(
        (pt) =>
          normalizeBeaPeriodToReferencePeriod(pt.period, expectedFrequency) ===
          options.targetReferencePeriod,
      ) ?? null)
    : primarySeries.latestObservation;

  if (!matchingPoint) {
    return {
      status: 'unavailable_or_missing',
      canUseAsPublishCandidate: false,
      indicatorId: input.indicatorId,
      code: def.code,
      canonicalReleaseId: options?.targetReferencePeriod
        ? `${input.indicatorId}__${options.targetReferencePeriod}`
        : null,
      referencePeriod: options?.targetReferencePeriod ?? null,
      actualValueCandidate: null,
      isPreliminary: false,
      isUnavailable: true,
      footnoteCodes: [],
      footnotes: [],
      reason: options?.targetReferencePeriod
        ? `No BEA observation found for ${options.targetReferencePeriod}.`
        : `No BEA observations available for ${input.indicatorId}.`,
    };
  }

  const referencePeriod = normalizeBeaPeriodToReferencePeriod(
    matchingPoint.period,
    expectedFrequency,
  );
  if (!referencePeriod) {
    return {
      status: 'error',
      canUseAsPublishCandidate: false,
      indicatorId: input.indicatorId,
      errorCode: 'INVALID_BEA_PERIOD',
      message: `Unable to normalize BEA period "${matchingPoint.period}" for ${expectedFrequency} indicator "${input.indicatorId}".`,
    };
  }

  if (!Number.isFinite(matchingPoint.value)) {
    return {
      status: 'unavailable_or_missing',
      canUseAsPublishCandidate: false,
      indicatorId: input.indicatorId,
      code: def.code,
      canonicalReleaseId: `${input.indicatorId}__${referencePeriod}`,
      referencePeriod,
      actualValueCandidate: null,
      isPreliminary: false,
      isUnavailable: true,
      footnoteCodes: [],
      footnotes: [],
      reason: `BEA observation ${referencePeriod} is non-finite.`,
    };
  }

  const releaseIdRes = buildCanonicalReleaseId(
    input.indicatorId,
    referencePeriod,
  );
  if (!releaseIdRes.ok) {
    return {
      status: 'error',
      canUseAsPublishCandidate: false,
      indicatorId: input.indicatorId,
      errorCode: 'INVALID_RELEASE_ID',
      message: releaseIdRes.error.message,
    };
  }

  const warnings: string[] = [];
  if (input.freshnessStatus === 'stale') {
    warnings.push(
      `BEA snapshot is flagged STALE (age ${input.snapshotAgeHours.toFixed(1)}h, generated ${input.generatedAtUtc}); verify against official BEA release before publishing.`,
    );
  }
  if (!primarySeries.lineMatchesExpected) {
    warnings.push(
      `BEA NIPA line drift detected on ${primarySeries.sourceTable} for ${primarySeries.seriesCode}: expected line ${primarySeries.expectedLine}, resolved line ${primarySeries.resolvedLine}.`,
    );
  }

  const companionSeries: BeaCompanionSeriesSummary[] = input.series
    .filter((s) => s.seriesRole === 'companion')
    .map((s) => ({
      seriesCode: s.seriesCode,
      sourceTable: s.sourceTable,
      resolvedLine: s.resolvedLine,
      unit: s.unit,
      isAnnualizedRate: s.isAnnualizedRate,
      latestPeriod: s.latestObservation.period,
      latestValue: normalizeNumericZero(s.latestObservation.value),
    }));

  return {
    status: 'ready',
    canUseAsPublishCandidate: true,
    indicatorId: input.indicatorId,
    code: def.code,
    indicatorName: def.name,
    canonicalReleaseId: releaseIdRes.data,
    referencePeriod,
    actualValueCandidate: normalizeNumericZero(matchingPoint.value),
    unitLabel: def.unitLabel,
    sourceAgency: input.sourceAgency,
    sourceUrl: input.officialReleaseUrl,
    sourceAttribution: `${input.sourceAgency} Public NIPA Snapshot (${input.sourceFile})`,
    suggestedCollectedUtcIso: input.retrievedAt,
    isPreliminary: false,
    footnoteCodes: [],
    footnotes: [],
    warnings,
    supportingMetadata: {
      snapshotIndicatorCode: input.snapshotIndicatorCode,
      primarySeriesCode: primarySeries.seriesCode,
      sourceTable: primarySeries.sourceTable,
      sourceFile: input.sourceFile,
      expectedLine: primarySeries.expectedLine,
      resolvedLine: primarySeries.resolvedLine,
      lineMatchesExpected: primarySeries.lineMatchesExpected,
      isAnnualizedRate: primarySeries.isAnnualizedRate,
      primaryUnit: primarySeries.unit,
      annualizationNotice: input.annualizationNotice,
      freshnessStatus: input.freshnessStatus,
      snapshotAgeHours: input.snapshotAgeHours,
      generatedAtUtc: input.generatedAtUtc,
      sha256: input.sha256,
      companionSeries,
    },
  };
}

/**
 * Pure verification adapter for NY Fed Markets Data API EFFR (`usd-fomc`).
 * Explicitly classified strictly as T+1 post-effective verification — NEVER
 * as immediate 14:00 ET FOMC announcement capture.
 */
export function adaptNyFedEffrPostEffectiveVerification(
  input: NyFedEffrFetchSuccess,
  options?: { targetObservationDate?: string },
): NyFedEffrPostEffectiveVerificationResult {
  if (
    input.isImmediateFomcAnnouncementCapture !== false ||
    input.verificationScope !== 'daily_post_effective_verification'
  ) {
    return {
      status: 'error',
      verificationRole: 'post_effective_t_plus_1_verification',
      isImmediateFomcAnnouncementCapture: false,
      canAutoPublishImmediateFomcRelease: false,
      indicatorId: 'usd-fomc',
      code: 'FOMC-RATE',
      observationDate: null,
      fomcTargetBounds: null,
      realizedEffrPercentRate: null,
      revisionIndicator: null,
      isRevised: false,
      methodologyEra: null,
      sourceAgency: input.sourceAgency,
      sourceUrl: input.sourceUrl,
      sourceAttribution: input.sourceAttribution,
      timingNotice: input.timingNotice,
      retrievedAt: input.retrievedAt,
      errorMessage:
        'NY Fed EFFR feed violated post-effective verification contract.',
    };
  }

  let selected: NormalizedNyFedEffrObservation | null = null;
  if (options?.targetObservationDate) {
    selected =
      input.observations.find(
        (obs) => obs.observationDate === options.targetObservationDate,
      ) ?? null;
  } else if (input.observations.length > 0) {
    const sorted = [...input.observations].sort((a, b) =>
      a.observationDate.localeCompare(b.observationDate),
    );
    selected = sorted[sorted.length - 1];
  }

  if (!selected) {
    return {
      status: 'error',
      verificationRole: 'post_effective_t_plus_1_verification',
      isImmediateFomcAnnouncementCapture: false,
      canAutoPublishImmediateFomcRelease: false,
      indicatorId: 'usd-fomc',
      code: 'FOMC-RATE',
      observationDate: options?.targetObservationDate ?? null,
      fomcTargetBounds: null,
      realizedEffrPercentRate: null,
      revisionIndicator: null,
      isRevised: false,
      methodologyEra: null,
      sourceAgency: input.sourceAgency,
      sourceUrl: input.sourceUrl,
      sourceAttribution: input.sourceAttribution,
      timingNotice: input.timingNotice,
      retrievedAt: input.retrievedAt,
      errorMessage: options?.targetObservationDate
        ? `No NY Fed EFFR observation found for ${options.targetObservationDate}.`
        : 'NY Fed EFFR response contains zero observations.',
    };
  }

  return {
    status: 'post_effective_verification_ready',
    verificationRole: 'post_effective_t_plus_1_verification',
    isImmediateFomcAnnouncementCapture: false,
    canAutoPublishImmediateFomcRelease: false,
    indicatorId: 'usd-fomc',
    code: 'FOMC-RATE',
    observationDate: selected.observationDate,
    fomcTargetBounds: {
      regime: selected.fomcTargetBounds.regime,
      lowerBound: normalizeNumericZero(selected.fomcTargetBounds.lowerBound),
      upperBound:
        selected.fomcTargetBounds.upperBound !== null
          ? normalizeNumericZero(selected.fomcTargetBounds.upperBound)
          : null,
      singleTargetRate:
        selected.fomcTargetBounds.singleTargetRate !== null
          ? normalizeNumericZero(selected.fomcTargetBounds.singleTargetRate)
          : null,
      effectivePolicyScalarValue: normalizeNumericZero(
        selected.fomcTargetBounds.effectivePolicyScalarValue,
      ),
    },
    realizedEffrPercentRate: normalizeNumericZero(selected.percentRate),
    revisionIndicator: selected.revisionIndicator,
    isRevised: selected.isRevised,
    methodologyEra: selected.methodologyEra,
    sourceAgency: input.sourceAgency,
    sourceUrl: selected.sourceUrl,
    sourceAttribution: input.sourceAttribution,
    timingNotice: input.timingNotice,
    retrievedAt: selected.retrievedAt,
  };
}
