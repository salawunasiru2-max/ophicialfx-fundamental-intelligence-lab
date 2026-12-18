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
  | 'off_browser_api_required'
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
  /** True when an active keyless browser connector supports automated release prefill */
  browserAutoPrefillSupported: boolean;
  /**
   * Indicates whether automated ingestion requires an off-browser secret key
   * (e.g., FRED_API_KEY, BEA_API_KEY, Census API key, or optional BLS v2 registrationKey).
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
  /** Official Bureau of Economic Analysis (BEA) primary NIPA TableName (e.g., T10101, T20807) */
  beaTableName: string | null;
  /** Verified BEA NIPA LineNumber within beaTableName, or null when pending line verification */
  beaLineNumber: number | null;
  /** Exact BEA LineDescription used to resolve LineNumber dynamically via GetParameterValuesFiltered */
  beaLineDescription?: string | null;
  /** Primary BEA snapshot series code consumed by beaSnapshotConnectorService (e.g., A191RL, DPCERGM, DPCCRGM) */
  beaPrimarySeriesCode?: string | null;
  /** Companion BEA NIPA TableName when different from primary snapshot table (e.g., T10106, T20804) */
  beaCompanionTableName?: string | null;
  /** Companion BEA snapshot series code (e.g., A191RX, DPCERG, DPCCRG) */
  beaCompanionSeriesCode?: string | null;
  /** Public sanitized BEA snapshot JSON URL consumed by beaSnapshotConnectorService */
  beaSnapshotUrl?: string | null;
  /** Official Federal Reserve Board publication / calendar URL when applicable */
  federalReserveUrl: string | null;
  /** Keyless NY Fed Markets Data API EFFR endpoint for T+1 post-effective verification */
  nyFedEffrApiUrl?: string | null;
  /** Multiplicative unit scaling factor converting raw series units to canonical unitLabel (e.g., 0.001 for JOLTS thousands -> millions) */
  unitScaleFactor?: number;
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
    browserAutoPrefillSupported: true,
    requiresOffBrowserApiKey: false,
    fredSeriesId: 'PAYEMS',
    fredCompanionSeriesId: null,
    alfredVintageSupported: true,
    blsSeriesId: 'CES0000000001',
    beaTableName: null,
    beaLineNumber: null,
    federalReserveUrl: null,
    unitScaleFactor: 1,
    officialReleaseUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
    observationTransform: 'period_over_period_change',
    verificationStatus: 'verified',
    verificationNotes:
      'PAYEMS and CES0000000001 report total nonfarm payroll level (thousands); monthly NFP change equals current minus prior observation. Browser prefill uses keyless BLS Public Data API v1.',
  },
  {
    indicatorId: 'usd-unrate',
    code: 'UNRATE',
    primaryAgency: 'Bureau of Labor Statistics (BLS)',
    supportStatus: 'api_supported',
    browserAutoPrefillSupported: true,
    requiresOffBrowserApiKey: false,
    fredSeriesId: 'UNRATE',
    fredCompanionSeriesId: null,
    alfredVintageSupported: true,
    blsSeriesId: 'LNS14000000',
    beaTableName: null,
    beaLineNumber: null,
    federalReserveUrl: null,
    unitScaleFactor: 1,
    officialReleaseUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
    observationTransform: 'direct_reported',
    verificationStatus: 'verified',
    verificationNotes:
      'Browser prefill uses keyless BLS Public Data API v1 (LNS14000000).',
  },
  {
    indicatorId: 'usd-ahe',
    code: 'AHE',
    primaryAgency: 'Bureau of Labor Statistics (BLS)',
    supportStatus: 'api_supported',
    browserAutoPrefillSupported: true,
    requiresOffBrowserApiKey: false,
    fredSeriesId: 'CES0500000003',
    fredCompanionSeriesId: null,
    alfredVintageSupported: true,
    blsSeriesId: 'CES0500000003',
    beaTableName: null,
    beaLineNumber: null,
    federalReserveUrl: null,
    unitScaleFactor: 1,
    officialReleaseUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
    observationTransform: 'percent_change_from_index_or_level',
    verificationStatus: 'verified',
    verificationNotes:
      'CES0500000003 reports average hourly earnings in USD; MoM and YoY % changes are computed from consecutive observations via keyless BLS Public Data API v1.',
  },
  {
    indicatorId: 'usd-civpart',
    code: 'CIVPART',
    primaryAgency: 'Bureau of Labor Statistics (BLS)',
    supportStatus: 'api_supported',
    browserAutoPrefillSupported: true,
    requiresOffBrowserApiKey: false,
    fredSeriesId: 'CIVPART',
    fredCompanionSeriesId: null,
    alfredVintageSupported: true,
    blsSeriesId: 'LNS11300000',
    beaTableName: null,
    beaLineNumber: null,
    federalReserveUrl: null,
    unitScaleFactor: 1,
    officialReleaseUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
    observationTransform: 'direct_reported',
    verificationStatus: 'verified',
    verificationNotes:
      'Browser prefill uses keyless BLS Public Data API v1 (LNS11300000).',
  },
  {
    indicatorId: 'usd-adp',
    code: 'ADP-EMP',
    primaryAgency: 'ADP Research',
    supportStatus: 'manual_verification',
    browserAutoPrefillSupported: false,
    requiresOffBrowserApiKey: false,
    fredSeriesId: 'ADPMNUSNERSA',
    fredCompanionSeriesId: null,
    alfredVintageSupported: false,
    blsSeriesId: null,
    beaTableName: null,
    beaLineNumber: null,
    federalReserveUrl: null,
    unitScaleFactor: 1,
    officialReleaseUrl: 'https://adpemploymentreport.com',
    observationTransform: 'manual_release_entry',
    verificationStatus: 'verified',
    verificationNotes:
      'Official ADP monthly private employment change verified against 7 historical observations (Aug 2025 and Jun-Nov 2026) across official ADP National Employment Report releases, ADP_NER_history.csv (NER_SAM), ALFRED first-release vintages, and FRED ADPMNUSNERSA. Measures seasonally adjusted monthly change in thousands of jobs (while ADPMNUSNERSA / NER_SAM reports SA employment level in persons). Subject to monthly prior-period revisions and annual February QCEW benchmark revisions. Tracks Monthly NER (distinct from weekly Tuesday ADP NER Pulse) on the official ADP calendar. ADP/FRED licensing, API, and CORS limitations prevent approved automatic ingestion (no stable documented ADP public API; ADP Terms/license prohibit public/commercial reuse and recurring automated access; FRED/ALFRED CSVs fail browser CORS, api.stlouisfed.org requires an API key, and FRED Terms prohibit database archiving without owner consent). ALFRED historical vintages exist for ADPMNUSNERSA, but are not enabled for automatic ingestion.',
  },
  {
    indicatorId: 'usd-iclaims',
    code: 'ICSA',
    primaryAgency: 'Department of Labor (DOL)',
    supportStatus: 'off_browser_api_required',
    browserAutoPrefillSupported: false,
    requiresOffBrowserApiKey: true,
    fredSeriesId: 'ICSA',
    fredCompanionSeriesId: null,
    alfredVintageSupported: true,
    blsSeriesId: null,
    beaTableName: null,
    beaLineNumber: null,
    federalReserveUrl: null,
    unitScaleFactor: 1,
    officialReleaseUrl: 'https://www.dol.gov/ui/data.pdf',
    observationTransform: 'direct_reported',
    verificationStatus: 'verified',
    verificationNotes:
      'FRED series ICSA (DOL Weekly Claims) is verified; raw observations report exact person counts (SA) and are stored directly without thousands scaling. No keyless browser connector is active, so Admin release entry requires off-browser API or manual entry.',
  },
  {
    indicatorId: 'usd-cclaims',
    code: 'CCSA',
    primaryAgency: 'Department of Labor (DOL)',
    supportStatus: 'off_browser_api_required',
    browserAutoPrefillSupported: false,
    requiresOffBrowserApiKey: true,
    fredSeriesId: 'CCSA',
    fredCompanionSeriesId: null,
    alfredVintageSupported: true,
    blsSeriesId: null,
    beaTableName: null,
    beaLineNumber: null,
    federalReserveUrl: null,
    unitScaleFactor: 1,
    officialReleaseUrl: 'https://www.dol.gov/ui/data.pdf',
    observationTransform: 'direct_reported',
    verificationStatus: 'verified',
    verificationNotes:
      'FRED series CCSA (DOL Weekly Claims) is verified; raw observations report exact person counts (SA) and are stored directly without thousands scaling. No keyless browser connector is active, so Admin release entry requires off-browser API or manual entry.',
  },
  {
    indicatorId: 'usd-jolts-open',
    code: 'JOLTS-OPEN',
    primaryAgency: 'Bureau of Labor Statistics (BLS)',
    supportStatus: 'api_supported',
    browserAutoPrefillSupported: true,
    requiresOffBrowserApiKey: false,
    fredSeriesId: 'JTSJOL',
    fredCompanionSeriesId: null,
    alfredVintageSupported: true,
    blsSeriesId: 'JTS000000000000000JOL',
    beaTableName: null,
    beaLineNumber: null,
    federalReserveUrl: null,
    unitScaleFactor: 0.001,
    officialReleaseUrl: 'https://www.bls.gov/jlt/',
    observationTransform: 'direct_reported',
    verificationStatus: 'verified',
    verificationNotes:
      'JTSJOL and JTS000000000000000JOL report openings level in thousands; officialReleasePrefillAdapter applies unitScaleFactor 0.001 (divide by 1,000) to store canonical Millions via keyless BLS Public Data API v1.',
  },
  {
    indicatorId: 'usd-jolts-hires',
    code: 'JOLTS-HIRES',
    primaryAgency: 'Bureau of Labor Statistics (BLS)',
    supportStatus: 'api_supported',
    browserAutoPrefillSupported: true,
    requiresOffBrowserApiKey: false,
    fredSeriesId: 'JTSHIL',
    fredCompanionSeriesId: null,
    alfredVintageSupported: true,
    blsSeriesId: 'JTS000000000000000HIL',
    beaTableName: null,
    beaLineNumber: null,
    federalReserveUrl: null,
    unitScaleFactor: 0.001,
    officialReleaseUrl: 'https://www.bls.gov/jlt/',
    observationTransform: 'direct_reported',
    verificationStatus: 'verified',
    verificationNotes:
      'JTSHIL and JTS000000000000000HIL report hires level in thousands (not rate %); officialReleasePrefillAdapter applies unitScaleFactor 0.001 (divide by 1,000) to store canonical Millions via keyless BLS Public Data API v1.',
  },
  {
    indicatorId: 'usd-jolts-quits',
    code: 'JOLTS-QUITS',
    primaryAgency: 'Bureau of Labor Statistics (BLS)',
    supportStatus: 'api_supported',
    browserAutoPrefillSupported: true,
    requiresOffBrowserApiKey: false,
    fredSeriesId: 'JTSQUL',
    fredCompanionSeriesId: null,
    alfredVintageSupported: true,
    blsSeriesId: 'JTS000000000000000QUL',
    beaTableName: null,
    beaLineNumber: null,
    federalReserveUrl: null,
    unitScaleFactor: 0.001,
    officialReleaseUrl: 'https://www.bls.gov/jlt/',
    observationTransform: 'direct_reported',
    verificationStatus: 'verified',
    verificationNotes:
      'JTSQUL and JTS000000000000000QUL report quits level in thousands (not rate %); officialReleasePrefillAdapter applies unitScaleFactor 0.001 (divide by 1,000) to store canonical Millions via keyless BLS Public Data API v1.',
  },
  {
    indicatorId: 'usd-eci',
    code: 'ECI',
    primaryAgency: 'Bureau of Labor Statistics (BLS)',
    supportStatus: 'api_supported',
    browserAutoPrefillSupported: true,
    requiresOffBrowserApiKey: false,
    fredSeriesId: 'ECIALLCIV',
    fredCompanionSeriesId: null,
    alfredVintageSupported: true,
    blsSeriesId: 'CIS1010000000000Q',
    blsCompanionSeriesId: 'CIS1010000000000I',
    beaTableName: null,
    beaLineNumber: null,
    federalReserveUrl: null,
    unitScaleFactor: 1,
    officialReleaseUrl: 'https://www.bls.gov/eci/',
    observationTransform: 'direct_reported',
    verificationStatus: 'verified',
    verificationNotes:
      'Primary BLS series CIS1010000000000Q reports 3-month % change (QoQ, SA) directly (direct_reported; never recalculated from the index) via keyless BLS Public Data API v1. Companion BLS series CIS1010000000000I provides the supporting civilian total-compensation index level (Dec 2005 = 100, SA). Existing FRED series ECIALLCIV is retained untouched pending FRED removal.',
  },
  {
    indicatorId: 'usd-cpi-headline',
    code: 'CPI-HEADLINE',
    primaryAgency: 'Bureau of Labor Statistics (BLS)',
    supportStatus: 'api_supported',
    browserAutoPrefillSupported: true,
    requiresOffBrowserApiKey: false,
    fredSeriesId: 'CPIAUCSL',
    fredCompanionSeriesId: null,
    alfredVintageSupported: true,
    blsSeriesId: 'CUSR0000SA0',
    beaTableName: null,
    beaLineNumber: null,
    federalReserveUrl: null,
    unitScaleFactor: 1,
    officialReleaseUrl: 'https://www.bls.gov/cpi/',
    observationTransform: 'percent_change_from_index_or_level',
    verificationStatus: 'verified',
    verificationNotes:
      'CPIAUCSL and CUSR0000SA0 report CPI-U All Items index levels; MoM and YoY % changes are computed from index series via keyless BLS Public Data API v1.',
  },
  {
    indicatorId: 'usd-cpi-core',
    code: 'CPI-CORE',
    primaryAgency: 'Bureau of Labor Statistics (BLS)',
    supportStatus: 'api_supported',
    browserAutoPrefillSupported: true,
    requiresOffBrowserApiKey: false,
    fredSeriesId: 'CPILFESL',
    fredCompanionSeriesId: null,
    alfredVintageSupported: true,
    blsSeriesId: 'CUSR0000SA0L1E',
    beaTableName: null,
    beaLineNumber: null,
    federalReserveUrl: null,
    unitScaleFactor: 1,
    officialReleaseUrl: 'https://www.bls.gov/cpi/',
    observationTransform: 'percent_change_from_index_or_level',
    verificationStatus: 'verified',
    verificationNotes:
      'CPILFESL and CUSR0000SA0L1E report Core CPI-U index levels; MoM and YoY % changes are computed from index series via keyless BLS Public Data API v1.',
  },
  {
    indicatorId: 'usd-ppi-headline',
    code: 'PPI-HEADLINE',
    primaryAgency: 'Bureau of Labor Statistics (BLS)',
    supportStatus: 'api_supported',
    browserAutoPrefillSupported: true,
    requiresOffBrowserApiKey: false,
    fredSeriesId: 'PPIFIS',
    fredCompanionSeriesId: null,
    alfredVintageSupported: true,
    blsSeriesId: 'WPSFD4',
    beaTableName: null,
    beaLineNumber: null,
    federalReserveUrl: null,
    unitScaleFactor: 1,
    officialReleaseUrl: 'https://www.bls.gov/ppi/',
    observationTransform: 'percent_change_from_index_or_level',
    verificationStatus: 'verified',
    verificationNotes:
      'PPIFIS and WPSFD4 report Final Demand PPI index levels; MoM and YoY % changes are computed from index series via keyless BLS Public Data API v1.',
  },
  {
    indicatorId: 'usd-ppi-core',
    code: 'PPI-CORE',
    primaryAgency: 'Bureau of Labor Statistics (BLS)',
    supportStatus: 'api_supported',
    browserAutoPrefillSupported: true,
    requiresOffBrowserApiKey: false,
    fredSeriesId: 'PPIFES',
    fredCompanionSeriesId: null,
    alfredVintageSupported: true,
    blsSeriesId: 'WPSFD49104',
    beaTableName: null,
    beaLineNumber: null,
    federalReserveUrl: null,
    unitScaleFactor: 1,
    officialReleaseUrl: 'https://www.bls.gov/ppi/',
    observationTransform: 'percent_change_from_index_or_level',
    verificationStatus: 'verified',
    verificationNotes:
      'PPIFES and WPSFD49104 report Core Final Demand PPI index levels; MoM and YoY % changes are computed from index series via keyless BLS Public Data API v1.',
  },
  {
    indicatorId: 'usd-pce-headline',
    code: 'PCE-HEADLINE',
    primaryAgency: 'Bureau of Economic Analysis (BEA)',
    supportStatus: 'api_supported',
    browserAutoPrefillSupported: true,
    requiresOffBrowserApiKey: false,
    fredSeriesId: 'PCEPI',
    fredCompanionSeriesId: null,
    alfredVintageSupported: true,
    blsSeriesId: null,
    beaTableName: 'T20807',
    beaLineNumber: 1,
    beaPrimarySeriesCode: 'DPCERGM',
    beaCompanionTableName: 'T20804',
    beaCompanionSeriesCode: 'DPCERG',
    beaSnapshotUrl:
      'https://salawunasiru2-max.github.io/ophicialfx-bea-snapshots/bea/latest/pce-headline.json',
    federalReserveUrl: null,
    unitScaleFactor: 1,
    officialReleaseUrl: 'https://www.bea.gov/data/income-saving/personal-income',
    observationTransform: 'direct_reported',
    verificationStatus: 'verified',
    verificationNotes:
      'Browser prefill uses keyless public BEA snapshot (pce-headline.json): primary series DPCERGM on NIPA Table T20807 Line 1 (direct non-annualized MoM %, SA) with companion index series DPCERG on T20804 Line 1; FRED PCEPI retained for reference.',
  },
  {
    indicatorId: 'usd-pce-core',
    code: 'PCE-CORE',
    primaryAgency: 'Bureau of Economic Analysis (BEA)',
    supportStatus: 'api_supported',
    browserAutoPrefillSupported: true,
    requiresOffBrowserApiKey: false,
    fredSeriesId: 'PCEPILFE',
    fredCompanionSeriesId: null,
    alfredVintageSupported: true,
    blsSeriesId: null,
    beaTableName: 'T20807',
    beaLineNumber: 25,
    beaLineDescription: 'PCE excluding food and energy',
    beaPrimarySeriesCode: 'DPCCRGM',
    beaCompanionTableName: 'T20804',
    beaCompanionSeriesCode: 'DPCCRG',
    beaSnapshotUrl:
      'https://salawunasiru2-max.github.io/ophicialfx-bea-snapshots/bea/latest/pce-core.json',
    federalReserveUrl: null,
    unitScaleFactor: 1,
    officialReleaseUrl: 'https://www.bea.gov/data/income-saving/personal-income',
    observationTransform: 'direct_reported',
    verificationStatus: 'verified',
    verificationNotes:
      'Browser prefill uses keyless public BEA snapshot (pce-core.json): primary series DPCCRGM on NIPA Table T20807 Line 25 (non-annualized MoM %, SA) with companion index series DPCCRG on T20804 Line 25; FRED PCEPILFE retained. Verified against live BEA SeriesRegister.txt, BEA iTable NIPA Table 2.8.7/2.8.4 metadata (Line 25), and NipaDataM.txt observations; authenticated api.bea.gov GetParameterValuesFiltered REST check remains unverified without BEA_API_KEY, and dynamic line drift checks remain enabled.',
  },
  {
    indicatorId: 'usd-fomc',
    code: 'FOMC-RATE',
    primaryAgency: 'Federal Reserve Board (FOMC)',
    supportStatus: 'manual_verification',
    browserAutoPrefillSupported: false,
    requiresOffBrowserApiKey: true,
    fredSeriesId: 'DFEDTARU',
    fredCompanionSeriesId: 'DFEDTARL',
    alfredVintageSupported: false,
    blsSeriesId: null,
    beaTableName: null,
    beaLineNumber: null,
    federalReserveUrl: 'https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm',
    nyFedEffrApiUrl:
      'https://markets.newyorkfed.org/api/rates/unsecured/effr/last/1.json',
    unitScaleFactor: 1,
    officialReleaseUrl: 'https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm',
    observationTransform: 'target_range_bounds',
    verificationStatus: 'verified',
    verificationNotes:
      'Nine historical FOMC decisions (2008-12-16 through 2026-12-09) were cross-checked against official Federal Reserve statements and implementation notes. The scalar actualValue convention correctly stores the upper target bound for target-range decisions and the single target rate before December 16, 2008, while both lower and upper bounds must remain preserved in supporting evidence. Federal Reserve announcement dates must be distinguished from effective dates (such as post-2015 T+1 effective directives and the July 10, 2024 openmarket.htm effective-date correction for March 4, 2020). Immediate 14:00 ET and unscheduled FOMC decision capture remains manual because official Board sources lack browser CORS support and structured numeric target fields. Keyless NY Fed Markets Data API EFFR (nyFedEffrApiUrl) is only a T+1 post-effective verification aid, not a substitute for the immediate FOMC decision, and NY Fed source attribution requirements must be preserved. Existing FRED target range bounds DFEDTARU (upper) and DFEDTARL (lower) are preserved untouched pending FRED removal.',
  },
  {
    indicatorId: 'usd-gdp',
    code: 'GDP-QOQ',
    primaryAgency: 'Bureau of Economic Analysis (BEA)',
    supportStatus: 'api_supported',
    browserAutoPrefillSupported: true,
    requiresOffBrowserApiKey: false,
    fredSeriesId: 'A191RL1Q225SBEA',
    fredCompanionSeriesId: 'GDPC1',
    alfredVintageSupported: true,
    blsSeriesId: null,
    beaTableName: 'T10101',
    beaLineNumber: 1,
    beaPrimarySeriesCode: 'A191RL',
    beaCompanionTableName: 'T10106',
    beaCompanionSeriesCode: 'A191RX',
    beaSnapshotUrl:
      'https://salawunasiru2-max.github.io/ophicialfx-bea-snapshots/bea/latest/gdp.json',
    federalReserveUrl: null,
    unitScaleFactor: 1,
    officialReleaseUrl: 'https://www.bea.gov/data/gdp/gross-domestic-product',
    observationTransform: 'direct_reported',
    verificationStatus: 'verified',
    verificationNotes:
      'Browser prefill uses keyless public BEA snapshot (gdp.json): primary series A191RL on NIPA Table T10101 Line 1 (annualized QoQ SAAR %) with companion chained-dollar level series A191RX on T10106 Line 1; FRED A191RL1Q225SBEA and GDPC1 retained for ALFRED revision reference.',
  },
  {
    indicatorId: 'usd-retail',
    code: 'RSAFS',
    primaryAgency: 'U.S. Census Bureau',
    supportStatus: 'off_browser_api_required',
    browserAutoPrefillSupported: false,
    requiresOffBrowserApiKey: true,
    fredSeriesId: 'RSAFS',
    fredCompanionSeriesId: null,
    alfredVintageSupported: true,
    blsSeriesId: null,
    beaTableName: null,
    beaLineNumber: null,
    federalReserveUrl: null,
    unitScaleFactor: 1,
    officialReleaseUrl: 'https://www.census.gov/retail/index.html',
    observationTransform: 'percent_change_from_index_or_level',
    verificationStatus: 'verified',
    verificationNotes:
      'Official source: US Census Bureau Advance Monthly Sales for Retail and Food Services (MARTS), category 44X72 (Retail and Food Services total), seasonally adjusted monthly sales in millions of USD. Nine historical observations (2024-09 through 2026-10) were cross-checked against Census MARTS snapshots and adv44X72.txt; the application stores derived MoM percentage change in EconomicReleaseDoc.actualValue. Census uses advance estimates followed by subsequent MRTS revisions, and annual benchmarking can revise historical levels. Census EITS data queries require an API key, and static files lack browser CORS; FRED RSAFS is a cross-check, not an approved automatic ingestion source. Manual entry remains the approved workflow.',
  },
  {
    indicatorId: 'usd-ism-mfg',
    code: 'ISM-MFG',
    primaryAgency: 'Institute for Supply Management (ISM)',
    supportStatus: 'unsupported_api',
    browserAutoPrefillSupported: false,
    requiresOffBrowserApiKey: false,
    fredSeriesId: null,
    fredCompanionSeriesId: null,
    alfredVintageSupported: false,
    blsSeriesId: null,
    beaTableName: null,
    beaLineNumber: null,
    federalReserveUrl: null,
    unitScaleFactor: 1,
    officialReleaseUrl:
      'https://www.ismworld.org/supply-management-news-and-reports/reports/ism-pmi-reports/',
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
    browserAutoPrefillSupported: false,
    requiresOffBrowserApiKey: false,
    fredSeriesId: null,
    fredCompanionSeriesId: null,
    alfredVintageSupported: false,
    blsSeriesId: null,
    beaTableName: null,
    beaLineNumber: null,
    federalReserveUrl: null,
    unitScaleFactor: 1,
    officialReleaseUrl:
      'https://www.ismworld.org/supply-management-news-and-reports/reports/ism-pmi-reports/',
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
