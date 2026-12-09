import type { OfficialAgency } from '../types/macro';

/**
 * Static official source mapping for all 22 USD indicators in USD_INDICATOR_REGISTRY.
 *
 * Kept out of Firestore /indicators documents so existing firestore.rules
 * (isValidIndicator strict hasOnly schema) remain unchanged.
 * Contains zero API keys, zero network calls, and zero synthetic data.
 */

export type OfficialSourceSupportStatus =
  | 'api_supported'
  | 'manual_verification'
  | 'unsupported_api';

export type MappingVerificationStatus =
  | 'verified'
  | 'pending_verification'
  | 'unsupported';

export type ObservationTransformKind =
  | 'direct_reported'
  | 'period_over_period_change'
  | 'percent_change_from_index_or_level'
  | 'target_range_bounds'
  | 'manual_release_entry';

export interface OfficialIndicatorSourceMapping {
  indicatorId: string;
  code: string;
  primaryAgency: OfficialAgency;
  supportStatus: OfficialSourceSupportStatus;
  /**
   * Indicates whether automated ingestion requires an off-browser secret key
   * (e.g., FRED_API_KEY, BEA_API_KEY, or optional BLS v2 registrationKey).
   */
  requiresOffBrowserApiKey: boolean;
  /** Verified FRED series identifier (also usable with ALFRED vintage params when supported) */
  fredSeriesId: string | null;
  /** Secondary/companion FRED series ID (e.g., level vs percent change, or range lower bound) */
  fredCompanionSeriesId: string | null;
  alfredVintageSupported: boolean;
  /** Official Bureau of Labor Statistics (BLS) Public Data API series ID */
  blsSeriesId: string | null;
  /** Optional supporting/companion BLS series ID (e.g., ECI index level alongside primary % change) */
  blsCompanionSeriesId?: string | null;
  /** Official Bureau of Economic Analysis (BEA) NIPA TableName (e.g., T10101, T20804, T20807) */
  beaTableName: string | null;
  /** Verified BEA NIPA LineNumber within beaTableName, or null when pending line verification */
  beaLineNumber: number | null;
  /** Exact BEA LineDescription used to resolve LineNumber dynamically via GetParameterValuesFiltered */
  beaLineDescription?: string | null;
  /** Official Federal Reserve Board publication / calendar URL when applicable */
  federalReserveUrl: string | null;
  /** Primary official government or publishing institution release URL */
  officialReleaseUrl: string;
  observationTransform: ObservationTransformKind;
  verificationStatus: MappingVerificationStatus;
  /** Explicit documentation of any identifier, unit scaling, or line mapping still pending verification */
  verificationNotes: string | null;
}

export const OFFICIAL_SERIES_MAP: readonly OfficialIndicatorSourceMapping[] = [
  {
    indicatorId: 'usd-nfp',
    code: 'NFP',
    primaryAgency: 'Bureau of Labor Statistics (BLS)',
    supportStatus: 'api_supported',
    requiresOffBrowserApiKey: true,
    fredSeriesId: 'PAYEMS',
    fredCompanionSeriesId: null,
    alfredVintageSupported: true,
    blsSeriesId: 'CES0000000001',
    beaTableName: null,
    beaLineNumber: null,
    federalReserveUrl: null,
    officialReleaseUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
    observationTransform: 'period_over_period_change',
    verificationStatus: 'verified',
    verificationNotes:
      'PAYEMS and CES0000000001 report total nonfarm payroll level (thousands); monthly NFP change equals current minus prior observation.',
  },
  {
    indicatorId: 'usd-unrate',
    code: 'UNRATE',
    primaryAgency: 'Bureau of Labor Statistics (BLS)',
    supportStatus: 'api_supported',
    requiresOffBrowserApiKey: true,
    fredSeriesId: 'UNRATE',
    fredCompanionSeriesId: null,
    alfredVintageSupported: true,
    blsSeriesId: 'LNS14000000',
    beaTableName: null,
    beaLineNumber: null,
    federalReserveUrl: null,
    officialReleaseUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
    observationTransform: 'direct_reported',
    verificationStatus: 'verified',
    verificationNotes: null,
  },
  {
    indicatorId: 'usd-ahe',
    code: 'AHE',
    primaryAgency: 'Bureau of Labor Statistics (BLS)',
    supportStatus: 'api_supported',
    requiresOffBrowserApiKey: true,
    fredSeriesId: 'CES0500000003',
    fredCompanionSeriesId: null,
    alfredVintageSupported: true,
    blsSeriesId: 'CES0500000003',
    beaTableName: null,
    beaLineNumber: null,
    federalReserveUrl: null,
    officialReleaseUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
    observationTransform: 'percent_change_from_index_or_level',
    verificationStatus: 'verified',
    verificationNotes:
      'CES0500000003 reports average hourly earnings in USD; MoM and YoY % changes are computed from consecutive observations.',
  },
  {
    indicatorId: 'usd-civpart',
    code: 'CIVPART',
    primaryAgency: 'Bureau of Labor Statistics (BLS)',
    supportStatus: 'api_supported',
    requiresOffBrowserApiKey: true,
    fredSeriesId: 'CIVPART',
    fredCompanionSeriesId: null,
    alfredVintageSupported: true,
    blsSeriesId: 'LNS11300000',
    beaTableName: null,
    beaLineNumber: null,
    federalReserveUrl: null,
    officialReleaseUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
    observationTransform: 'direct_reported',
    verificationStatus: 'verified',
    verificationNotes: null,
  },
  {
    indicatorId: 'usd-adp',
    code: 'ADP-EMP',
    primaryAgency: 'ADP Research',
    supportStatus: 'manual_verification',
    requiresOffBrowserApiKey: false,
    fredSeriesId: 'ADPMNUSNERSA',
    fredCompanionSeriesId: null,
    alfredVintageSupported: false,
    blsSeriesId: null,
    beaTableName: null,
    beaLineNumber: null,
    federalReserveUrl: null,
    officialReleaseUrl: 'https://adpemploymentreport.com',
    observationTransform: 'manual_release_entry',
    verificationStatus: 'pending_verification',
    verificationNotes:
      'No free public ADP Research JSON API exists. Tracks Monthly ADP National Employment Report (distinct from weekly Tuesday ADP NER Pulse); release dates follow the official ADP calendar rather than a fixed Wednesday-before-NFP rule. FRED ADPMNUSNERSA reports active monthly private payroll level in persons (SA), and MoM thousands change parity against adpemploymentreport.com remains pending verification.',
  },
  {
    indicatorId: 'usd-iclaims',
    code: 'ICSA',
    primaryAgency: 'Department of Labor (DOL)',
    supportStatus: 'api_supported',
    requiresOffBrowserApiKey: true,
    fredSeriesId: 'ICSA',
    fredCompanionSeriesId: null,
    alfredVintageSupported: true,
    blsSeriesId: null,
    beaTableName: null,
    beaLineNumber: null,
    federalReserveUrl: null,
    officialReleaseUrl: 'https://www.dol.gov/ui/data.pdf',
    observationTransform: 'direct_reported',
    verificationStatus: 'verified',
    verificationNotes:
      'FRED series ICSA (DOL Weekly Claims) is verified; raw observations report exact person counts (SA) and are stored directly without thousands scaling.',
  },
  {
    indicatorId: 'usd-cclaims',
    code: 'CCSA',
    primaryAgency: 'Department of Labor (DOL)',
    supportStatus: 'api_supported',
    requiresOffBrowserApiKey: true,
    fredSeriesId: 'CCSA',
    fredCompanionSeriesId: null,
    alfredVintageSupported: true,
    blsSeriesId: null,
    beaTableName: null,
    beaLineNumber: null,
    federalReserveUrl: null,
    officialReleaseUrl: 'https://www.dol.gov/ui/data.pdf',
    observationTransform: 'direct_reported',
    verificationStatus: 'verified',
    verificationNotes:
      'FRED series CCSA (DOL Weekly Claims) is verified; raw observations report exact person counts (SA) and are stored directly without thousands scaling.',
  },
  {
    indicatorId: 'usd-jolts-open',
    code: 'JOLTS-OPEN',
    primaryAgency: 'Bureau of Labor Statistics (BLS)',
    supportStatus: 'api_supported',
    requiresOffBrowserApiKey: true,
    fredSeriesId: 'JTSJOL',
    fredCompanionSeriesId: null,
    alfredVintageSupported: true,
    blsSeriesId: 'JTS000000000000000JOL',
    beaTableName: null,
    beaLineNumber: null,
    federalReserveUrl: null,
    officialReleaseUrl: 'https://www.bls.gov/jlt/',
    observationTransform: 'direct_reported',
    verificationStatus: 'verified',
    verificationNotes:
      'JTSJOL and JTS000000000000000JOL report openings level in thousands (divide by 1,000 when displaying in millions).',
  },
  {
    indicatorId: 'usd-jolts-hires',
    code: 'JOLTS-HIRES',
    primaryAgency: 'Bureau of Labor Statistics (BLS)',
    supportStatus: 'api_supported',
    requiresOffBrowserApiKey: true,
    fredSeriesId: 'JTSHIL',
    fredCompanionSeriesId: null,
    alfredVintageSupported: true,
    blsSeriesId: 'JTS000000000000000HIL',
    beaTableName: null,
    beaLineNumber: null,
    federalReserveUrl: null,
    officialReleaseUrl: 'https://www.bls.gov/jlt/',
    observationTransform: 'direct_reported',
    verificationStatus: 'verified',
    verificationNotes:
      'JTSHIL and JTS000000000000000HIL report hires level in thousands (divide by 1,000 when displaying in millions).',
  },
  {
    indicatorId: 'usd-jolts-quits',
    code: 'JOLTS-QUITS',
    primaryAgency: 'Bureau of Labor Statistics (BLS)',
    supportStatus: 'api_supported',
    requiresOffBrowserApiKey: true,
    fredSeriesId: 'JTSQUL',
    fredCompanionSeriesId: null,
    alfredVintageSupported: true,
    blsSeriesId: 'JTS000000000000000QUL',
    beaTableName: null,
    beaLineNumber: null,
    federalReserveUrl: null,
    officialReleaseUrl: 'https://www.bls.gov/jlt/',
    observationTransform: 'direct_reported',
    verificationStatus: 'verified',
    verificationNotes:
      'JTSQUL and JTS000000000000000QUL report quits level in thousands (divide by 1,000 when displaying in millions).',
  },
  {
    indicatorId: 'usd-eci',
    code: 'ECI',
    primaryAgency: 'Bureau of Labor Statistics (BLS)',
    supportStatus: 'api_supported',
    requiresOffBrowserApiKey: true,
    fredSeriesId: 'ECIALLCIV',
    fredCompanionSeriesId: null,
    alfredVintageSupported: true,
    blsSeriesId: 'CIS1010000000000Q',
    blsCompanionSeriesId: 'CIS1010000000000I',
    beaTableName: null,
    beaLineNumber: null,
    federalReserveUrl: null,
    officialReleaseUrl: 'https://www.bls.gov/eci/',
    observationTransform: 'direct_reported',
    verificationStatus: 'verified',
    verificationNotes:
      'Primary BLS series CIS1010000000000Q reports 3-month % change (QoQ, SA) directly (direct_reported; never recalculated from the index). Companion BLS series CIS1010000000000I provides the supporting civilian total-compensation index level (Dec 2005 = 100, SA). Existing FRED series ECIALLCIV is retained untouched pending FRED removal.',
  },
  {
    indicatorId: 'usd-cpi-headline',
    code: 'CPI-HEADLINE',
    primaryAgency: 'Bureau of Labor Statistics (BLS)',
    supportStatus: 'api_supported',
    requiresOffBrowserApiKey: true,
    fredSeriesId: 'CPIAUCSL',
    fredCompanionSeriesId: null,
    alfredVintageSupported: true,
    blsSeriesId: 'CUSR0000SA0',
    beaTableName: null,
    beaLineNumber: null,
    federalReserveUrl: null,
    officialReleaseUrl: 'https://www.bls.gov/cpi/',
    observationTransform: 'percent_change_from_index_or_level',
    verificationStatus: 'verified',
    verificationNotes:
      'CPIAUCSL and CUSR0000SA0 report CPI-U All Items index levels; MoM and YoY % changes are computed from index series.',
  },
  {
    indicatorId: 'usd-cpi-core',
    code: 'CPI-CORE',
    primaryAgency: 'Bureau of Labor Statistics (BLS)',
    supportStatus: 'api_supported',
    requiresOffBrowserApiKey: true,
    fredSeriesId: 'CPILFESL',
    fredCompanionSeriesId: null,
    alfredVintageSupported: true,
    blsSeriesId: 'CUSR0000SA0L1E',
    beaTableName: null,
    beaLineNumber: null,
    federalReserveUrl: null,
    officialReleaseUrl: 'https://www.bls.gov/cpi/',
    observationTransform: 'percent_change_from_index_or_level',
    verificationStatus: 'verified',
    verificationNotes:
      'CPILFESL and CUSR0000SA0L1E report Core CPI-U index levels; MoM and YoY % changes are computed from index series.',
  },
  {
    indicatorId: 'usd-ppi-headline',
    code: 'PPI-HEADLINE',
    primaryAgency: 'Bureau of Labor Statistics (BLS)',
    supportStatus: 'api_supported',
    requiresOffBrowserApiKey: true,
    fredSeriesId: 'PPIFIS',
    fredCompanionSeriesId: null,
    alfredVintageSupported: true,
    blsSeriesId: 'WPSFD4',
    beaTableName: null,
    beaLineNumber: null,
    federalReserveUrl: null,
    officialReleaseUrl: 'https://www.bls.gov/ppi/',
    observationTransform: 'percent_change_from_index_or_level',
    verificationStatus: 'verified',
    verificationNotes:
      'PPIFIS and WPSFD4 report Final Demand PPI index levels; MoM and YoY % changes are computed from index series.',
  },
  {
    indicatorId: 'usd-ppi-core',
    code: 'PPI-CORE',
    primaryAgency: 'Bureau of Labor Statistics (BLS)',
    supportStatus: 'api_supported',
    requiresOffBrowserApiKey: true,
    fredSeriesId: 'PPIFES',
    fredCompanionSeriesId: null,
    alfredVintageSupported: true,
    blsSeriesId: 'WPSFD49104',
    beaTableName: null,
    beaLineNumber: null,
    federalReserveUrl: null,
    officialReleaseUrl: 'https://www.bls.gov/ppi/',
    observationTransform: 'percent_change_from_index_or_level',
    verificationStatus: 'verified',
    verificationNotes:
      'PPIFES and WPSFD49104 report Core Final Demand PPI index levels; MoM and YoY % changes are computed from index series.',
  },
  {
    indicatorId: 'usd-pce-headline',
    code: 'PCE-HEADLINE',
    primaryAgency: 'Bureau of Economic Analysis (BEA)',
    supportStatus: 'api_supported',
    requiresOffBrowserApiKey: true,
    fredSeriesId: 'PCEPI',
    fredCompanionSeriesId: null,
    alfredVintageSupported: true,
    blsSeriesId: null,
    beaTableName: 'T20804',
    beaLineNumber: 1,
    federalReserveUrl: null,
    officialReleaseUrl: 'https://www.bea.gov/data/income-saving/personal-income',
    observationTransform: 'percent_change_from_index_or_level',
    verificationStatus: 'verified',
    verificationNotes:
      'BEA NIPA Table T20804 Line 1 (price index) and T20807 Line 1 (monthly % change) complement FRED PCEPI.',
  },
  {
    indicatorId: 'usd-pce-core',
    code: 'PCE-CORE',
    primaryAgency: 'Bureau of Economic Analysis (BEA)',
    supportStatus: 'api_supported',
    requiresOffBrowserApiKey: true,
    fredSeriesId: 'PCEPILFE',
    fredCompanionSeriesId: null,
    alfredVintageSupported: true,
    blsSeriesId: null,
    beaTableName: 'T20804',
    beaLineNumber: null,
    beaLineDescription: 'PCE excluding food and energy',
    federalReserveUrl: null,
    officialReleaseUrl: 'https://www.bea.gov/data/income-saving/personal-income',
    observationTransform: 'percent_change_from_index_or_level',
    verificationStatus: 'pending_verification',
    verificationNotes:
      'FRED PCEPILFE and BEA Table T20804/T20807 are verified; BEA LineNumber is never hardcoded or guessed and must be resolved dynamically via BEA GetParameterValuesFiltered matching beaLineDescription ("PCE excluding food and energy").',
  },
  {
    indicatorId: 'usd-fomc',
    code: 'FOMC-RATE',
    primaryAgency: 'Federal Reserve Board (FOMC)',
    supportStatus: 'api_supported',
    requiresOffBrowserApiKey: true,
    fredSeriesId: 'DFEDTARU',
    fredCompanionSeriesId: 'DFEDTARL',
    alfredVintageSupported: false,
    blsSeriesId: null,
    beaTableName: null,
    beaLineNumber: null,
    federalReserveUrl: 'https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm',
    officialReleaseUrl: 'https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm',
    observationTransform: 'target_range_bounds',
    verificationStatus: 'pending_verification',
    verificationNotes:
      'Official FOMC scheduled cycle (8 Scheduled Meetings/Yr, 14:00 ET) is tracked at fomccalendars.htm separately from daily post-effective NY Fed Markets Data API EFFR verification (targetRateFrom / targetRateTo). Existing FRED target range bounds DFEDTARU (upper) and DFEDTARL (lower) are preserved untouched pending FRED removal.',
  },
  {
    indicatorId: 'usd-gdp',
    code: 'GDP-QOQ',
    primaryAgency: 'Bureau of Economic Analysis (BEA)',
    supportStatus: 'api_supported',
    requiresOffBrowserApiKey: true,
    fredSeriesId: 'A191RL1Q225SBEA',
    fredCompanionSeriesId: 'GDPC1',
    alfredVintageSupported: true,
    blsSeriesId: null,
    beaTableName: 'T10101',
    beaLineNumber: 1,
    federalReserveUrl: null,
    officialReleaseUrl: 'https://www.bea.gov/data/gdp/gross-domestic-product',
    observationTransform: 'direct_reported',
    verificationStatus: 'verified',
    verificationNotes:
      'Indicator code GDP-QOQ aligns with primary annualized QoQ % change source (FRED A191RL1Q225SBEA / BEA NIPA Table T10101 Line 1); GDPC1 is retained as companion chained-dollar level series supporting ALFRED Advance/Second/Third release revisions.',
  },
  {
    indicatorId: 'usd-retail',
    code: 'RSAFS',
    primaryAgency: 'U.S. Census Bureau',
    supportStatus: 'api_supported',
    requiresOffBrowserApiKey: true,
    fredSeriesId: 'RSAFS',
    fredCompanionSeriesId: null,
    alfredVintageSupported: true,
    blsSeriesId: null,
    beaTableName: null,
    beaLineNumber: null,
    federalReserveUrl: null,
    officialReleaseUrl: 'https://www.census.gov/retail/index.html',
    observationTransform: 'percent_change_from_index_or_level',
    verificationStatus: 'pending_verification',
    verificationNotes:
      'Source code RSAFS reports raw nominal sales level in Millions of Dollars (SA); EconomicReleaseDoc.actualValue stores derived MoM % change computed from consecutive RSAFS levels. Direct U.S. Census Bureau MARTS API dataset parameters remain pending verification.',
  },
  {
    indicatorId: 'usd-ism-mfg',
    code: 'ISM-MFG',
    primaryAgency: 'Institute for Supply Management (ISM)',
    supportStatus: 'unsupported_api',
    requiresOffBrowserApiKey: false,
    fredSeriesId: null,
    fredCompanionSeriesId: null,
    alfredVintageSupported: false,
    blsSeriesId: null,
    beaTableName: null,
    beaLineNumber: null,
    federalReserveUrl: null,
    officialReleaseUrl: 'https://www.ismworld.org/pmi/',
    observationTransform: 'manual_release_entry',
    verificationStatus: 'unsupported',
    verificationNotes:
      'ISM removed PMI series from FRED in June 2016 and provides no free public REST API; requires verified manual Admin release entry from official ismworld.org publications or remains missing.',
  },
  {
    indicatorId: 'usd-ism-svc',
    code: 'ISM-SVC',
    primaryAgency: 'Institute for Supply Management (ISM)',
    supportStatus: 'unsupported_api',
    requiresOffBrowserApiKey: false,
    fredSeriesId: null,
    fredCompanionSeriesId: null,
    alfredVintageSupported: false,
    blsSeriesId: null,
    beaTableName: null,
    beaLineNumber: null,
    federalReserveUrl: null,
    officialReleaseUrl: 'https://www.ismworld.org/pmi/',
    observationTransform: 'manual_release_entry',
    verificationStatus: 'unsupported',
    verificationNotes:
      'ISM removed Services/Non-Manufacturing PMI series from FRED in June 2016 and provides no free public REST API; requires verified manual Admin release entry from official ismworld.org publications or remains missing.',
  },
];

export const OFFICIAL_SERIES_BY_ID: Readonly<
  Record<string, OfficialIndicatorSourceMapping>
> = Object.fromEntries(
  OFFICIAL_SERIES_MAP.map((entry) => [entry.indicatorId, entry]),
);

export function getOfficialSeriesMapping(
  indicatorId: string,
): OfficialIndicatorSourceMapping | null {
  return OFFICIAL_SERIES_BY_ID[indicatorId] ?? null;
}
