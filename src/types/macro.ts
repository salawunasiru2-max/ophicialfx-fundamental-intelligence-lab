import type { Timestamp } from 'firebase/firestore';

export type MacroPillar =
  | 'Labor Market'
  | 'Inflation & Prices'
  | 'Monetary Policy'
  | 'Growth & Demand';

export type OfficialAgency =
  | 'Bureau of Labor Statistics (BLS)'
  | 'Bureau of Economic Analysis (BEA)'
  | 'Federal Reserve Board (FOMC)'
  | 'U.S. Census Bureau'
  | 'Institute for Supply Management (ISM)'
  | 'Department of Labor (DOL)'
  | 'ADP Research';

export type ReleaseCadence = 'Weekly' | 'Monthly' | 'Quarterly' | 'Scheduled Cycle';

export type IndicatorRole = 'Direct Release' | 'Supporting Research Indicator';

export type WorkspaceSectionId =
  | 'overview'
  | 'indicators'
  | 'forecast-scaffold'
  | 'historical-backtest'
  | 'architecture'
  | 'admin-releases';

export type UsdIndicatorFeedStatus =
  | 'Automated Prefill (BLS Public API v1)'
  | 'Automated Prefill (Public BEA Snapshot)'
  | 'Manual Release Entry (Post-Effective NY Fed EFFR)'
  | 'Manual Entry (Requires Off-Browser FRED/Federal API)'
  | 'Manual Entry (No Free Public API)'
  | 'Manual Entry Only (Unsupported Public API)';

export interface UsdIndicatorDefinition {
  id: string;
  code: string;
  name: string;
  pillar: MacroPillar;
  agency: OfficialAgency;
  cadence: ReleaseCadence;
  unitLabel: string;
  typicalReleaseEt: string;
  indicatorRole: IndicatorRole;
  releaseContext?: string;
  summary: string;
  /**
   * Client-side indicator feed status reflecting active browser connector vs.
   * manual entry support (excluded from Firestore /indicators documents).
   */
  feedStatus: UsdIndicatorFeedStatus;
}

export type StageState =
  | 'Completed'
  | 'Active'
  | 'Active Foundation'
  | 'Deferred'
  | 'Planned';

export interface StageMilestone {
  stageNumber: string;
  title: string;
  state: StageState;
  scopeSummary: string;
  dependenciesNote: string;
}

export interface ArchitectureLayer {
  id: string;
  layerName: string;
  responsibility: string;
  directoryPath: string;
  secretBoundary: 'Public Client Bundle' | 'Server Proxy Boundary (/api/*)';
}

export interface FreeTierGuardrail {
  id: string;
  domain: string;
  selectedFreeOption: string;
  quotaStrategy: string;
}

export type AdapterResult<T> =
  | {
      status: 'ready';
      data: T;
    }
  | {
      status: 'unconfigured_stage_1';
      message: string;
    };

/**
 * Firestore document contracts aligned strictly with firestore.rules validation helpers.
 */

export type EconomicReleaseStatus = 'scheduled' | 'released' | 'revised' | 'missing';

/** Matches isValidIndicator(data) in firestore.rules */
export interface FirestoreIndicatorDoc {
  id: string;
  code: string;
  name: string;
  pillar: MacroPillar;
  agency: OfficialAgency;
  cadence: ReleaseCadence;
  unitLabel: string;
  typicalReleaseEt: string;
  indicatorRole: IndicatorRole;
  releaseContext?: string | null;
  summary: string;
  updatedAt: Timestamp;
}

/**
 * Matches isValidEconomicRelease(data) in firestore.rules.
 * Rule invariant:
 * - releaseStatus in ['scheduled', 'missing'] => actualValue === null
 * - releaseStatus in ['released', 'revised'] => actualValue !== null
 */
export interface EconomicReleaseDoc {
  id: string;
  indicatorId: string;
  indicatorCode: string;
  referencePeriod: string;
  scheduledReleaseUtc: Timestamp;
  sourcePublishedUtc: Timestamp | null;
  collectedUtc: Timestamp | null;
  actualValue: number | null;
  revisedFromValue: number | null;
  revisionNumber: number;
  latestRevisionId: string | null;
  unitLabel: string;
  releaseStatus: EconomicReleaseStatus;
  sourceUrl: string | null;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

/** Matches isValidReleaseRevision(data) in firestore.rules */
export interface ReleaseRevisionDoc {
  id: string;
  releaseId: string;
  indicatorId: string;
  revisionNumber: number;
  previousValue: number | null;
  newValue: number;
  sourcePublishedUtc: Timestamp;
  collectedUtc: Timestamp;
  sourceUrl: string;
  revisionNote: string | null;
  createdAt: Timestamp;
}

/** Matches isValidResearchEvidence(data) in firestore.rules */
export interface ResearchEvidenceDoc {
  id: string;
  ownerUid: string;
  indicatorId: string;
  releaseId?: string | null;
  forecastId?: string | null;
  title: string;
  sourceName: string;
  sourceUrl: string;
  sourcePublishedUtc: Timestamp | null;
  collectedUtc: Timestamp;
  excerpt: string;
  createdAt: Timestamp;
}

/** Matches isValidUserProfile(data) in firestore.rules */
export interface UserProfileDoc {
  uid: string;
  email: string;
  displayName: string | null;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export type ForecastEconomicBias =
  | 'above_consensus'
  | 'inline'
  | 'below_consensus'
  | 'unspecified';

export type UsdDirectionPrediction = 'bullish' | 'bearish' | 'neutral';

export type ForecastLockState = 'draft' | 'locked';

/** Matches isValidPreReleaseForecast(data) in firestore.rules */
export interface PreReleaseForecastDoc {
  id: string;
  ownerUid: string;
  indicatorId: string;
  releaseId: string | null;
  referencePeriod: string;
  forecastValue: number | null;
  forecastRangeLow: number | null;
  forecastRangeHigh: number | null;
  economicBias: ForecastEconomicBias;
  usdDirectionPrediction: UsdDirectionPrediction;
  usdPairScope: string;
  confidenceNote: string | null;
  lockState: ForecastLockState;
  createdAt: Timestamp;
  updatedAt: Timestamp;
  lockedAt: Timestamp | null;
}

export type MarketSnapshotVerificationStatus =
  | 'admin_verified'
  | 'personal_unverified';

/** Matches isValidMarketSnapshot(data, expectedTier) in firestore.rules */
export interface MarketSnapshotDoc {
  id: string;
  ownerUid: string | null;
  releaseId: string;
  indicatorId: string;
  pairSymbol: string;
  verificationStatus: MarketSnapshotVerificationStatus;
  sourceName: string;
  sourceUrl: string;
  releaseTimestampUtc: Timestamp;
  collectedUtc: Timestamp;
  priceAtRelease: number | null;
  priceAt15m: number | null;
  priceAt30m: number | null;
  priceAt1h: number | null;
  priceAt4h: number | null;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export type EvaluationSnapshotSource = 'shared' | 'personal';

export type UsdReactionHorizon = '15m' | '30m' | '1h' | '4h';

export type EvaluationOutcome =
  | 'correct'
  | 'incorrect'
  | 'inconclusive'
  | 'pending';

export type VerificationTier = 'admin_verified' | 'personal_unverified';

export type EvaluationSource = 'admin_audit' | 'client_browser';

/** Matches isValidEvaluationRecord(data, expectedTier, expectedSource) in firestore.rules */
export interface EvaluationRecordDoc {
  id: string;
  ownerUid: string;
  forecastId: string;
  releaseId: string;
  snapshotSource: EvaluationSnapshotSource;
  snapshotId: string | null;
  indicatorId: string;
  evaluationHorizon: UsdReactionHorizon;
  economicOutcome: EvaluationOutcome;
  usdReactionOutcome: EvaluationOutcome;
  economicErrorAmount: number | null;
  usdHorizonChangePct: number | null;
  verificationTier: VerificationTier;
  evaluationSource: EvaluationSource;
  evaluatedAt: Timestamp;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export type AccuracyMetricScope = 'economic_forecast' | 'usd_reaction';

/** Matches isValidAccuracySummary(data, expectedTier) in firestore.rules */
export interface AccuracySummaryDoc {
  id: string;
  ownerUid: string | null;
  indicatorScope: string;
  metricScope: AccuracyMetricScope;
  verificationTier: VerificationTier;
  totalEvaluated: number;
  correctCount: number;
  incorrectCount: number;
  inconclusiveCount: number;
  accuracyRate: number | null;
  lastComputedUtc: Timestamp;
  updatedAt: Timestamp;
}

/**
 * Stage 3 normalized external observation contract (read-only connector output).
 * Preserves raw agency values without silent 0 substitution or derived calculation.
 */
export interface OfficialObservationFootnote {
  code: string | null;
  text: string | null;
}

export type OfficialObservationValidationStatus = 'valid' | 'missing_value';

export interface NormalizedOfficialObservation {
  indicatorId: string;
  officialSeriesId: string;
  sourceAgency: OfficialAgency;
  observationYear: number;
  observationPeriod: string;
  rawValue: number | null;
  unit: string;
  sourceUrl: string;
  retrievedAt: string;
  validationStatus: OfficialObservationValidationStatus;
  footnotes: OfficialObservationFootnote[];
}

