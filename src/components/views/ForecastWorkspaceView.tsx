import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  Database,
  Edit3,
  Link2,
  Lock,
  LogIn,
  RefreshCw,
  ShieldAlert,
  Trash2,
  WifiOff,
} from 'lucide-react';
import type { Timestamp } from 'firebase/firestore';
import { useAuth } from '../../contexts/AuthContext';
import { USD_INDICATOR_REGISTRY } from '../../data/usdIndicatorRegistry';
import { normalizeNumericZero, validateReferencePeriod } from '../../services/adminReleasePayloadBuilder';
import {
  createForecastDraft,
  createLockedForecast,
  deleteForecastDraft,
  fetchMyForecasts,
  linkForecastToScheduledRelease,
  lockPreReleaseForecast,
  updateForecastDraft,
  type ForecastLifecycleFailureReason,
} from '../../services/forecastLifecycleService';
import {
  buildDraftForecastCreatePayload,
  buildDraftForecastUpdatePayload,
  MAX_CONFIDENCE_NOTE_LENGTH,
  MAX_USD_PAIR_SCOPE_LENGTH,
  validatePreReleaseLockWindow,
  type ExistingForecastSnapshot,
  type ScheduledReleaseWindowSnapshot,
} from '../../services/forecastPayloadBuilder';
import {
  fetchEconomicReleasesReadOnly,
  fetchResearchEvidenceReadOnly,
  preserveNullableNumber,
} from '../../services/firestoreMacroReadService';
import {
  createResearchEvidence,
  type CreateResearchEvidenceInput,
  type CreateResearchEvidenceResult,
} from '../../services/researchEvidenceService';
import {
  evaluateAndPersistPersonalForecast,
  fetchPersonalAccuracySummaries,
  fetchPersonalEvaluations,
  fetchVerifiedAccuracySummaries,
  fetchVerifiedOutcomes,
  recomputePersonalAccuracySummaries,
  type AccuracySummaryRecomputeResult,
  type EvaluatePersonalForecastInput,
  type EvaluationMutationResult,
  type RecomputeAccuracySummariesInput,
} from '../../services/forecastEvaluationService';
import { parseRevisionAwareEvaluationId } from '../../services/forecastScoringEngine';
import {
  backfillPersonalMarketSnapshot,
  createPersonalMarketSnapshot,
  fetchPersonalMarketSnapshots,
  fetchSharedMarketSnapshots,
  type BackfillPersonalMarketSnapshotInput,
  type CreatePersonalMarketSnapshotInput,
  type MarketSnapshotMutationResult,
} from '../../services/marketSnapshotService';
import { formatUtcMsToEasternReleaseTime } from '../../services/releaseTimezoneService';
import type {
  EconomicReleaseDoc,
  EvaluationRecordDoc,
  ForecastEconomicBias,
  PreReleaseForecastDoc,
  ReleaseCadence,
  UsdDirectionPrediction,
  UsdIndicatorDefinition,
  WorkspaceSectionId,
} from '../../types/macro';
import {
  ResearchEvidencePanel,
  type ResearchEvidenceLoadState,
} from './ResearchEvidencePanel';
import {
  StageEAccuracyPanel,
  type AccuracySummaryListState,
} from './StageEAccuracyPanel';
import {
  StageEEvaluationPanel,
  type EvaluationListState,
} from './StageEEvaluationPanel';
import {
  StageESnapshotPanel,
  type SnapshotLoadState,
} from './StageESnapshotPanel';

type WorkspaceStageTab = 'forecasts' | 'evidence' | 'snapshots' | 'evaluate';

interface ForecastWorkspaceViewProps {
  onNavigate: (section: WorkspaceSectionId) => void;
}

type ForecastsLoadState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready'; data: PreReleaseForecastDoc[]; fetchedAtIso: string }
  | { status: 'empty'; data: []; fetchedAtIso: string }
  | {
      status: 'error';
      reason:
        | 'unconfigured'
        | 'unauthenticated'
        | 'unverified_email'
        | 'validation_error'
        | 'permission_denied'
        | 'firestore_unavailable'
        | 'firestore_error';
      message: string;
    };

type ReleasesLoadState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready'; data: EconomicReleaseDoc[]; fetchedAtIso: string }
  | { status: 'empty'; data: []; fetchedAtIso: string }
  | { status: 'error'; isOffline: boolean; message: string };

type ActionFeedback =
  | { kind: 'idle' }
  | { kind: 'success'; title: string; detail: string }
  | { kind: 'error'; title: string; reason: string; message: string };

interface DraftEditFormValues {
  forecastValue: string;
  forecastRangeLow: string;
  forecastRangeHigh: string;
  economicBias: ForecastEconomicBias;
  usdDirectionPrediction: UsdDirectionPrediction;
  usdPairScope: string;
  confidenceNote: string;
}

const INDICATOR_BY_ID = new Map<string, UsdIndicatorDefinition>(
  USD_INDICATOR_REGISTRY.map((entry) => [entry.id, entry]),
);

function formatIndicatorDisplayLabel(indicatorId: string): string {
  const def = INDICATOR_BY_ID.get(indicatorId);
  return def ? `${def.code} — ${def.name}` : indicatorId;
}

const STRICT_NUMBER_PATTERN = /^[+-]?(?:\d+\.?\d*|\.\d+)$/;

const ECONOMIC_BIAS_LABELS: Record<ForecastEconomicBias, string> = {
  above_consensus: 'Above Consensus',
  inline: 'In-Line with Consensus',
  below_consensus: 'Below Consensus',
  unspecified: 'Unspecified',
};

const USD_DIRECTION_LABELS: Record<UsdDirectionPrediction, string> = {
  bullish: 'Bullish USD',
  bearish: 'Bearish USD',
  neutral: 'Neutral USD',
};

function timestampToMillis(ts: Timestamp | null | undefined): number | null {
  if (!ts) {
    return null;
  }
  if (typeof ts.toMillis === 'function') {
    const ms = ts.toMillis();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof ts === 'object' && 'seconds' in ts && typeof ts.seconds === 'number') {
    const nanos =
      'nanoseconds' in ts && typeof ts.nanoseconds === 'number'
        ? ts.nanoseconds
        : 0;
    const ms = ts.seconds * 1000 + Math.floor(nanos / 1_000_000);
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

function formatDualTimezoneLabel(ms: number | null): {
  easternLabel: string;
  utcIso: string;
} {
  if (ms === null) {
    return { easternLabel: 'Pending server timestamp', utcIso: '—' };
  }
  const formatted = formatUtcMsToEasternReleaseTime(ms);
  if (!formatted.ok) {
    return {
      easternLabel: 'UTC Timestamp',
      utcIso: new Date(ms).toISOString(),
    };
  }
  const pad = (n: number) => String(n).padStart(2, '0');
  const { components, abbreviation, utcOffset, utcIso } = formatted;
  return {
    easternLabel: `${components.year}-${pad(components.month)}-${pad(components.day)} ${pad(components.hour)}:${pad(components.minute)} ${abbreviation} (${utcOffset})`,
    utcIso,
  };
}

function getCadencePeriodHint(cadence: ReleaseCadence): string {
  if (cadence === 'Monthly') {
    return 'Monthly format: YYYY-MM (e.g. 2026-11)';
  }
  if (cadence === 'Quarterly') {
    return 'Quarterly format: YYYY-Qn (e.g. 2026-Q4)';
  }
  return 'Weekly / Scheduled format: YYYY-MM-DD (e.g. 2026-11-12)';
}

function parseOptionalNumericInput(
  raw: string,
  fieldLabel: string,
): { ok: true; value: number | null } | { ok: false; message: string } {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { ok: true, value: null };
  }
  if (!STRICT_NUMBER_PATTERN.test(trimmed)) {
    return {
      ok: false,
      message: `${fieldLabel} must be a valid finite number (e.g. 0, 2.4, -0.3).`,
    };
  }
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) {
    return {
      ok: false,
      message: `${fieldLabel} must be a finite number (NaN/Infinity is not permitted).`,
    };
  }
  return { ok: true, value: normalizeNumericZero(parsed) };
}

function formatNumericDisplay(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return '—';
  }
  return String(normalizeNumericZero(value));
}

function toNumericInputString(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return '';
  }
  return String(normalizeNumericZero(value));
}

function toScheduledReleaseWindowSnapshot(
  release: EconomicReleaseDoc,
): ScheduledReleaseWindowSnapshot | null {
  const scheduledReleaseUtcMs = timestampToMillis(release.scheduledReleaseUtc);
  if (scheduledReleaseUtcMs === null) {
    return null;
  }
  return {
    id: release.id,
    indicatorId: release.indicatorId,
    referencePeriod: release.referencePeriod,
    scheduledReleaseUtcMs,
    actualValue: preserveNullableNumber(release.actualValue),
    releaseStatus: release.releaseStatus,
  };
}

function toExistingForecastSnapshot(
  doc: PreReleaseForecastDoc,
): ExistingForecastSnapshot | null {
  const createdAtMs = timestampToMillis(doc.createdAt) ?? 0;
  const updatedAtMs = timestampToMillis(doc.updatedAt) ?? 0;
  const lockedAtMs = doc.lockedAt === null ? null : timestampToMillis(doc.lockedAt);
  return {
    id: doc.id,
    ownerUid: doc.ownerUid,
    indicatorId: doc.indicatorId,
    releaseId: doc.releaseId,
    referencePeriod: doc.referencePeriod,
    forecastValue: preserveNullableNumber(doc.forecastValue),
    forecastRangeLow: preserveNullableNumber(doc.forecastRangeLow),
    forecastRangeHigh: preserveNullableNumber(doc.forecastRangeHigh),
    economicBias: doc.economicBias,
    usdDirectionPrediction: doc.usdDirectionPrediction,
    usdPairScope: doc.usdPairScope,
    confidenceNote: doc.confidenceNote,
    lockState: doc.lockState,
    createdAtMs,
    updatedAtMs,
    lockedAtMs,
  };
}

function isReleaseEligibleForPreReleaseLock(
  release: EconomicReleaseDoc,
  nowMs: number,
): boolean {
  const snapshot = toScheduledReleaseWindowSnapshot(release);
  if (!snapshot) {
    return false;
  }
  return (
    snapshot.releaseStatus === 'scheduled' &&
    snapshot.actualValue === null &&
    nowMs < snapshot.scheduledReleaseUtcMs
  );
}

function describeLockIneligibilityReason(
  indicatorId: string,
  referencePeriod: string,
  releases: EconomicReleaseDoc[],
  nowMs: number,
): string {
  const matching = releases.filter(
    (r) =>
      r.indicatorId === indicatorId && r.referencePeriod === referencePeriod,
  );
  if (matching.length === 0) {
    return `No scheduled economic release is registered yet for ${indicatorId} (${referencePeriod}).`;
  }
  const rel = matching[0];
  const scheduledMs = timestampToMillis(rel.scheduledReleaseUtc);
  if (rel.releaseStatus !== 'scheduled' || preserveNullableNumber(rel.actualValue) !== null) {
    return `Release ${rel.id} has status "${rel.releaseStatus}"; pre-release locking is only permitted while status is "scheduled" with no official actual.`;
  }
  if (scheduledMs !== null && nowMs >= scheduledMs) {
    const formatted = formatDualTimezoneLabel(scheduledMs);
    return `Pre-release lock window for ${rel.id} closed at ${formatted.easternLabel} (${formatted.utcIso}).`;
  }
  return `Release ${rel.id} is not eligible for pre-release locking.`;
}

function formatFailureReasonLabel(reason: ForecastLifecycleFailureReason): string {
  switch (reason) {
    case 'permission_denied':
      return 'Permission Denied';
    case 'firestore_unavailable':
      return 'Offline / Network Error';
    case 'lock_window_closed':
      return 'Lock Window Closed';
    case 'duplicate_forecast':
      return 'Duplicate Forecast';
    case 'already_locked':
      return 'Already Locked';
    case 'immutable_release_link':
      return 'Release Link Immutable';
    case 'ownership_mismatch':
      return 'Ownership Mismatch';
    case 'verification_failed':
      return 'Server Verification Unconfirmed';
    case 'conflict':
      return 'Server Conflict';
    default:
      return reason;
  }
}

export function ForecastWorkspaceView({ onNavigate }: ForecastWorkspaceViewProps) {
  const {
    user,
    isAuthReady,
    isAuthenticated,
    isEmailVerified,
    isConfigured,
    isSigningIn,
    isRefreshingAccess,
    signIn,
    refreshAccessStatus,
  } = useAuth();

  const canUseWorkspace =
    isConfigured && isAuthReady && isAuthenticated && isEmailVerified && Boolean(user?.uid);

  const activeUid = canUseWorkspace ? (user?.uid ?? null) : null;
  const activeUidRef = useRef<string | null>(activeUid);
  const workspaceEpochRef = useRef<number>(0);
  const loadRequestSeqRef = useRef<number>(0);

  const [workspaceTab, setWorkspaceTab] =
    useState<WorkspaceStageTab>('forecasts');
  const [evaluateTargetForecastId, setEvaluateTargetForecastId] = useState<
    string | null
  >(null);

  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [forecastsState, setForecastsState] = useState<ForecastsLoadState>({
    status: 'idle',
  });
  const [releasesState, setReleasesState] = useState<ReleasesLoadState>({
    status: 'idle',
  });
  const [personalSnapshotsState, setPersonalSnapshotsState] =
    useState<SnapshotLoadState>({ status: 'idle' });
  const [sharedSnapshotsState, setSharedSnapshotsState] =
    useState<SnapshotLoadState>({ status: 'idle' });
  const [personalEvaluationsState, setPersonalEvaluationsState] =
    useState<EvaluationListState>({ status: 'idle' });
  const [verifiedOutcomesState, setVerifiedOutcomesState] =
    useState<EvaluationListState>({ status: 'idle' });
  const [personalSummariesState, setPersonalSummariesState] =
    useState<AccuracySummaryListState>({ status: 'idle' });
  const [verifiedSummariesState, setVerifiedSummariesState] =
    useState<AccuracySummaryListState>({ status: 'idle' });
  const [researchEvidenceState, setResearchEvidenceState] =
    useState<ResearchEvidenceLoadState>({ status: 'idle' });
  const [feedback, setFeedback] = useState<ActionFeedback>({ kind: 'idle' });
  const [isSubmitting, setIsSubmitting] = useState(false);
  const submitLockRef = useRef(false);

  // Filter controls
  const [indicatorFilter, setIndicatorFilter] = useState<string>('all');

  // Create Forecast Form State
  const [createIndicatorId, setCreateIndicatorId] = useState<string>(
    USD_INDICATOR_REGISTRY[0]?.id ?? 'usd-nfp',
  );
  const [createReferencePeriod, setCreateReferencePeriod] = useState<string>('');
  const [createReleaseId, setCreateReleaseId] = useState<string>('');
  const [createForecastValue, setCreateForecastValue] = useState<string>('');
  const [createRangeLow, setCreateRangeLow] = useState<string>('');
  const [createRangeHigh, setCreateRangeHigh] = useState<string>('');
  const [createEconomicBias, setCreateEconomicBias] =
    useState<ForecastEconomicBias>('unspecified');
  const [createUsdDirection, setCreateUsdDirection] =
    useState<UsdDirectionPrediction>('neutral');
  const [createPairScope, setCreatePairScope] = useState<string>('DXY');
  const [createConfidenceNote, setCreateConfidenceNote] = useState<string>('');
  const [createSubmitted, setCreateSubmitted] = useState<boolean>(false);
  const [createLockConfirmOpen, setCreateLockConfirmOpen] = useState<boolean>(false);

  // Draft card interactive state
  const [editingForecastId, setEditingForecastId] = useState<string | null>(null);
  const [editFormValues, setEditFormValues] = useState<DraftEditFormValues | null>(null);
  const [editSubmitted, setEditSubmitted] = useState<boolean>(false);
  const [confirmLockForecastId, setConfirmLockForecastId] = useState<string | null>(null);
  const [confirmDeleteForecastId, setConfirmDeleteForecastId] = useState<string | null>(null);
  const [linkReleaseChoiceByForecastId, setLinkReleaseChoiceByForecastId] = useState<
    Record<string, string>
  >({});

  // Immediately invalidate stale session epoch/lock synchronously when activeUid transitions
  if (activeUidRef.current !== activeUid) {
    activeUidRef.current = activeUid;
    workspaceEpochRef.current += 1;
    submitLockRef.current = false;
  }

  // Periodically refresh deadline clock every 30s
  useEffect(() => {
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const resetCreateForm = useCallback(() => {
    setCreateReferencePeriod('');
    setCreateReleaseId('');
    setCreateForecastValue('');
    setCreateRangeLow('');
    setCreateRangeHigh('');
    setCreateEconomicBias('unspecified');
    setCreateUsdDirection('neutral');
    setCreatePairScope('DXY');
    setCreateConfidenceNote('');
    setCreateSubmitted(false);
    setCreateLockConfirmOpen(false);
  }, []);

  const clearWorkspaceForSessionChange = useCallback(() => {
    submitLockRef.current = false;
    setIsSubmitting(false);
    setWorkspaceTab('forecasts');
    setEvaluateTargetForecastId(null);
    setForecastsState({ status: 'idle' });
    setReleasesState({ status: 'idle' });
    setPersonalSnapshotsState({ status: 'idle' });
    setSharedSnapshotsState({ status: 'idle' });
    setPersonalEvaluationsState({ status: 'idle' });
    setVerifiedOutcomesState({ status: 'idle' });
    setPersonalSummariesState({ status: 'idle' });
    setVerifiedSummariesState({ status: 'idle' });
    setResearchEvidenceState({ status: 'idle' });
    setFeedback({ kind: 'idle' });
    setIndicatorFilter('all');
    setCreateIndicatorId(USD_INDICATOR_REGISTRY[0]?.id ?? 'usd-nfp');
    resetCreateForm();
    setEditingForecastId(null);
    setEditFormValues(null);
    setEditSubmitted(false);
    setConfirmLockForecastId(null);
    setConfirmDeleteForecastId(null);
    setLinkReleaseChoiceByForecastId({});
  }, [resetCreateForm]);

  const loadWorkspaceData = useCallback(
    async (options?: {
      forceRefreshReleases?: boolean;
      forceRefreshEvidence?: boolean;
      preserveForecastsOnError?: boolean;
      expectedUid?: string | null;
      expectedEpoch?: number;
    }) => {
      const capturedUid = options?.expectedUid ?? activeUidRef.current;
      const capturedEpoch = options?.expectedEpoch ?? workspaceEpochRef.current;
      if (!capturedUid) {
        return;
      }

      const loadSeq = ++loadRequestSeqRef.current;
      const isStaleLoad = () =>
        activeUidRef.current !== capturedUid ||
        workspaceEpochRef.current !== capturedEpoch ||
        loadSeq !== loadRequestSeqRef.current;

      setNowMs(Date.now());
      if (!options?.preserveForecastsOnError) {
        setForecastsState({ status: 'loading' });
        setPersonalSnapshotsState({ status: 'loading' });
        setSharedSnapshotsState({ status: 'loading' });
        setPersonalEvaluationsState({ status: 'loading' });
        setVerifiedOutcomesState({ status: 'loading' });
        setPersonalSummariesState({ status: 'loading' });
        setVerifiedSummariesState({ status: 'loading' });
        setResearchEvidenceState({ status: 'loading' });
      }
      setReleasesState((prev) =>
        prev.status === 'ready' || prev.status === 'empty'
          ? prev
          : { status: 'loading' },
      );

      const [
        forecastsRes,
        releasesRes,
        personalSnapsRes,
        sharedSnapsRes,
        personalEvalRes,
        verifiedOutcomeRes,
        personalSumRes,
        verifiedSumRes,
        evidenceRes,
      ] = await Promise.all([
        fetchMyForecasts(),
        fetchEconomicReleasesReadOnly({
          forceRefresh: options?.forceRefreshReleases ?? false,
        }),
        fetchPersonalMarketSnapshots(),
        fetchSharedMarketSnapshots(),
        fetchPersonalEvaluations(),
        fetchVerifiedOutcomes(),
        fetchPersonalAccuracySummaries(),
        fetchVerifiedAccuracySummaries(),
        fetchResearchEvidenceReadOnly({
          forceRefresh:
            options?.forceRefreshEvidence ??
            options?.forceRefreshReleases ??
            false,
        }),
      ]);

      if (isStaleLoad()) {
        return;
      }

      if (forecastsRes.status === 'ready') {
        if (forecastsRes.ownerUid !== capturedUid) {
          return;
        }
        setForecastsState({
          status: 'ready',
          data: forecastsRes.data,
          fetchedAtIso: forecastsRes.fetchedAtIso,
        });
      } else if (forecastsRes.status === 'empty') {
        if (forecastsRes.ownerUid !== capturedUid) {
          return;
        }
        setForecastsState({
          status: 'empty',
          data: [],
          fetchedAtIso: forecastsRes.fetchedAtIso,
        });
      } else if (!options?.preserveForecastsOnError) {
        setForecastsState({
          status: 'error',
          reason: forecastsRes.status,
          message: forecastsRes.message,
        });
      }

      if (releasesRes.status === 'ready') {
        setReleasesState({
          status: 'ready',
          data: releasesRes.data,
          fetchedAtIso: releasesRes.fetchedAtIso,
        });
      } else if (releasesRes.status === 'empty') {
        setReleasesState({
          status: 'empty',
          data: [],
          fetchedAtIso: releasesRes.fetchedAtIso,
        });
      } else {
        setReleasesState({
          status: 'error',
          isOffline: releasesRes.status === 'offline',
          message: releasesRes.message,
        });
      }

      if (personalSnapsRes.status === 'ready') {
        setPersonalSnapshotsState({
          status: 'ready',
          data: personalSnapsRes.data.filter(
            (item) => item.ownerUid === capturedUid,
          ),
          fetchedAtIso: personalSnapsRes.fetchedAtIso,
        });
      } else if (personalSnapsRes.status === 'empty') {
        setPersonalSnapshotsState({
          status: 'empty',
          data: [],
          fetchedAtIso: personalSnapsRes.fetchedAtIso,
        });
      } else {
        setPersonalSnapshotsState({
          status: 'error',
          message: personalSnapsRes.message,
        });
      }

      if (sharedSnapsRes.status === 'ready') {
        setSharedSnapshotsState({
          status: 'ready',
          data: sharedSnapsRes.data,
          fetchedAtIso: sharedSnapsRes.fetchedAtIso,
        });
      } else if (sharedSnapsRes.status === 'empty') {
        setSharedSnapshotsState({
          status: 'empty',
          data: [],
          fetchedAtIso: sharedSnapsRes.fetchedAtIso,
        });
      } else {
        setSharedSnapshotsState({
          status: 'error',
          message: sharedSnapsRes.message,
        });
      }

      if (personalEvalRes.status === 'ready') {
        setPersonalEvaluationsState({
          status: 'ready',
          data: personalEvalRes.data.filter(
            (item) => item.ownerUid === capturedUid,
          ),
          fetchedAtIso: personalEvalRes.fetchedAtIso,
          excludedMalformedCount: personalEvalRes.excludedMalformedCount,
          excludedMalformedIds: personalEvalRes.excludedMalformedIds,
        });
      } else if (personalEvalRes.status === 'empty') {
        setPersonalEvaluationsState({
          status: 'empty',
          data: [],
          fetchedAtIso: personalEvalRes.fetchedAtIso,
          excludedMalformedCount: personalEvalRes.excludedMalformedCount,
          excludedMalformedIds: personalEvalRes.excludedMalformedIds,
        });
      } else {
        setPersonalEvaluationsState({
          status: 'error',
          message: personalEvalRes.message,
        });
      }

      if (verifiedOutcomeRes.status === 'ready') {
        setVerifiedOutcomesState({
          status: 'ready',
          data: verifiedOutcomeRes.data.filter(
            (item) => item.ownerUid === capturedUid,
          ),
          fetchedAtIso: verifiedOutcomeRes.fetchedAtIso,
        });
      } else if (verifiedOutcomeRes.status === 'empty') {
        setVerifiedOutcomesState({
          status: 'empty',
          data: [],
          fetchedAtIso: verifiedOutcomeRes.fetchedAtIso,
        });
      } else {
        setVerifiedOutcomesState({
          status: 'error',
          message: verifiedOutcomeRes.message,
        });
      }

      if (personalSumRes.status === 'ready') {
        setPersonalSummariesState({
          status: 'ready',
          data: personalSumRes.data.filter(
            (item) => item.ownerUid === capturedUid,
          ),
          fetchedAtIso: personalSumRes.fetchedAtIso,
        });
      } else if (personalSumRes.status === 'empty') {
        setPersonalSummariesState({
          status: 'empty',
          data: [],
          fetchedAtIso: personalSumRes.fetchedAtIso,
        });
      } else {
        setPersonalSummariesState({
          status: 'error',
          message: personalSumRes.message,
        });
      }

      if (verifiedSumRes.status === 'ready') {
        setVerifiedSummariesState({
          status: 'ready',
          data: verifiedSumRes.data,
          fetchedAtIso: verifiedSumRes.fetchedAtIso,
        });
      } else if (verifiedSumRes.status === 'empty') {
        setVerifiedSummariesState({
          status: 'empty',
          data: [],
          fetchedAtIso: verifiedSumRes.fetchedAtIso,
        });
      } else {
        setVerifiedSummariesState({
          status: 'error',
          message: verifiedSumRes.message,
        });
      }

      if (evidenceRes.status === 'ready') {
        setResearchEvidenceState({
          status: 'ready',
          data: evidenceRes.data.filter(
            (item) => item.ownerUid === capturedUid,
          ),
          fetchedAtIso: evidenceRes.fetchedAtIso,
        });
      } else if (evidenceRes.status === 'empty') {
        setResearchEvidenceState({
          status: 'empty',
          data: [],
          fetchedAtIso: evidenceRes.fetchedAtIso,
        });
      } else {
        setResearchEvidenceState({
          status: 'error',
          reason: evidenceRes.status,
          message: evidenceRes.message,
        });
      }
    },
    [],
  );

  useEffect(() => {
    activeUidRef.current = activeUid;
    clearWorkspaceForSessionChange();

    if (activeUid) {
      const capturedEpoch = workspaceEpochRef.current;
      void loadWorkspaceData({
        forceRefreshReleases: true,
        expectedUid: activeUid,
        expectedEpoch: capturedEpoch,
      });
    }

    return () => {
      workspaceEpochRef.current += 1;
      submitLockRef.current = false;
    };
  }, [activeUid, clearWorkspaceForSessionChange, loadWorkspaceData]);

  const allForecasts = useMemo(
    () => (forecastsState.status === 'ready' ? forecastsState.data : []),
    [forecastsState],
  );

  const allReleases = useMemo(
    () => (releasesState.status === 'ready' ? releasesState.data : []),
    [releasesState],
  );

  const releaseById = useMemo(
    () => new Map<string, EconomicReleaseDoc>(allReleases.map((r) => [r.id, r])),
    [allReleases],
  );

  // Schedule an exact cutoff refresh when any scheduled release deadline is imminent
  useEffect(() => {
    let soonestMs: number | null = null;
    for (const rel of allReleases) {
      if (rel.releaseStatus !== 'scheduled') {
        continue;
      }
      const schedMs = timestampToMillis(rel.scheduledReleaseUtc);
      if (schedMs !== null && schedMs > nowMs) {
        if (soonestMs === null || schedMs < soonestMs) {
          soonestMs = schedMs;
        }
      }
    }
    if (soonestMs === null) {
      return;
    }
    const deltaMs = soonestMs - nowMs;
    if (deltaMs > 5 * 60 * 1000) {
      return;
    }
    const timeoutId = window.setTimeout(() => {
      setNowMs(Date.now());
    }, Math.max(10, deltaMs + 10));
    return () => window.clearTimeout(timeoutId);
  }, [allReleases, nowMs]);

  const eligibleScheduledReleases = useMemo(
    () => allReleases.filter((r) => isReleaseEligibleForPreReleaseLock(r, nowMs)),
    [allReleases, nowMs],
  );

  const eligibleReleasesForCreateIndicator = useMemo(() => {
    const trimmedPeriod = createReferencePeriod.trim();
    return eligibleScheduledReleases.filter((r) => {
      if (r.indicatorId !== createIndicatorId) {
        return false;
      }
      if (trimmedPeriod.length > 0) {
        return r.referencePeriod === trimmedPeriod;
      }
      return true;
    });
  }, [eligibleScheduledReleases, createIndicatorId, createReferencePeriod]);

  // Clear stale createReleaseId if user changes indicator/period away from selected release
  // (keep open create-lock confirmation box visible if release expired so user sees expired alert)
  useEffect(() => {
    if (!createReleaseId) {
      return;
    }
    const stillValid = eligibleReleasesForCreateIndicator.some(
      (r) => r.id === createReleaseId,
    );
    if (stillValid) {
      return;
    }
    const selectedRelease = releaseById.get(createReleaseId);
    const trimmedPeriod = createReferencePeriod.trim();
    const matchesCurrentSelectionContext =
      Boolean(selectedRelease) &&
      selectedRelease!.indicatorId === createIndicatorId &&
      (trimmedPeriod.length === 0 ||
        selectedRelease!.referencePeriod === trimmedPeriod);
    if (createLockConfirmOpen && matchesCurrentSelectionContext) {
      return;
    }
    setCreateReleaseId('');
    setCreateLockConfirmOpen(false);
  }, [
    createReleaseId,
    eligibleReleasesForCreateIndicator,
    releaseById,
    createIndicatorId,
    createReferencePeriod,
    createLockConfirmOpen,
  ]);

  const selectedCreateIndicator = useMemo(
    () => INDICATOR_BY_ID.get(createIndicatorId) ?? USD_INDICATOR_REGISTRY[0],
    [createIndicatorId],
  );

  const createPeriodCheck = useMemo(() => {
    if (!selectedCreateIndicator) {
      return null;
    }
    const trimmed = createReferencePeriod.trim();
    if (!trimmed) {
      return null;
    }
    return validateReferencePeriod(trimmed, selectedCreateIndicator.cadence);
  }, [createReferencePeriod, selectedCreateIndicator]);

  const createValidation = useMemo(() => {
    const uid = user?.uid ?? '';
    const trimmedPeriod = createReferencePeriod.trim();
    if (!trimmedPeriod) {
      return {
        ok: false as const,
        message: 'Reference period is required.',
      };
    }

    const pointCheck = parseOptionalNumericInput(
      createForecastValue,
      'Forecast value',
    );
    if (!pointCheck.ok) {
      return { ok: false as const, message: pointCheck.message };
    }

    const lowCheck = parseOptionalNumericInput(
      createRangeLow,
      'Range low',
    );
    if (!lowCheck.ok) {
      return { ok: false as const, message: lowCheck.message };
    }

    const highCheck = parseOptionalNumericInput(
      createRangeHigh,
      'Range high',
    );
    if (!highCheck.ok) {
      return { ok: false as const, message: highCheck.message };
    }

    const selectedRelease = createReleaseId
      ? releaseById.get(createReleaseId) ?? null
      : null;
    const releaseSnapshot = selectedRelease
      ? toScheduledReleaseWindowSnapshot(selectedRelease)
      : null;

    if (createReleaseId && (!selectedRelease || !releaseSnapshot)) {
      return {
        ok: false as const,
        message:
          'Selected scheduled release is unavailable or invalid. Refresh schedules before proceeding.',
      };
    }

    const draftBuild = buildDraftForecastCreatePayload(
      {
        ownerUid: uid,
        indicatorId: createIndicatorId,
        referencePeriod: trimmedPeriod,
        releaseId: createReleaseId || null,
        forecastValue: pointCheck.value,
        forecastRangeLow: lowCheck.value,
        forecastRangeHigh: highCheck.value,
        economicBias: createEconomicBias,
        usdDirectionPrediction: createUsdDirection,
        usdPairScope: createPairScope,
        confidenceNote: createConfidenceNote,
      },
      releaseSnapshot,
    );

    if (!draftBuild.ok) {
      return {
        ok: false as const,
        message: draftBuild.error.message,
      };
    }

    let canLockDirectly = false;
    let lockWindowMessage: string | null = null;
    if (releaseSnapshot) {
      const windowCheck = validatePreReleaseLockWindow(
        {
          indicatorId: draftBuild.data.payload.indicatorId,
          referencePeriod: draftBuild.data.payload.referencePeriod,
          releaseId: releaseSnapshot.id,
        },
        releaseSnapshot,
        nowMs,
      );
      if (windowCheck.ok) {
        canLockDirectly = true;
      } else {
        lockWindowMessage = windowCheck.error.message;
      }
    }

    return {
      ok: true as const,
      payload: draftBuild.data.payload,
      forecastId: draftBuild.data.forecastId,
      canLockDirectly,
      lockWindowMessage,
    };
  }, [
    user?.uid,
    createIndicatorId,
    createReferencePeriod,
    createReleaseId,
    createForecastValue,
    createRangeLow,
    createRangeHigh,
    createEconomicBias,
    createUsdDirection,
    createPairScope,
    createConfidenceNote,
    releaseById,
    nowMs,
  ]);

  const filteredForecasts = useMemo(() => {
    if (indicatorFilter === 'all') {
      return allForecasts;
    }
    return allForecasts.filter((f) => f.indicatorId === indicatorFilter);
  }, [allForecasts, indicatorFilter]);

  const draftForecasts = useMemo(
    () => filteredForecasts.filter((f) => f.lockState === 'draft'),
    [filteredForecasts],
  );

  const lockedForecasts = useMemo(
    () => filteredForecasts.filter((f) => f.lockState === 'locked'),
    [filteredForecasts],
  );

  const upsertVerifiedDocument = useCallback((docItem: PreReleaseForecastDoc) => {
    setForecastsState((prev) => {
      const existing = prev.status === 'ready' ? prev.data : [];
      const nextList = [
        docItem,
        ...existing.filter((item) => item.id !== docItem.id),
      ];
      return {
        status: 'ready',
        data: nextList,
        fetchedAtIso: new Date().toISOString(),
      };
    });
  }, []);

  const removeDeletedDocument = useCallback((forecastId: string) => {
    setForecastsState((prev) => {
      if (prev.status !== 'ready') {
        return prev;
      }
      const nextList = prev.data.filter((item) => item.id !== forecastId);
      if (nextList.length === 0) {
        return {
          status: 'empty',
          data: [],
          fetchedAtIso: new Date().toISOString(),
        };
      }
      return {
        status: 'ready',
        data: nextList,
        fetchedAtIso: new Date().toISOString(),
      };
    });
  }, []);

  const handleSaveCreateDraft = async () => {
    const capturedUid = activeUid;
    const capturedEpoch = workspaceEpochRef.current;
    if (!canUseWorkspace || !capturedUid || submitLockRef.current || isSubmitting) {
      return;
    }

    const isStaleSession = () =>
      activeUidRef.current !== capturedUid ||
      workspaceEpochRef.current !== capturedEpoch;

    setCreateSubmitted(true);
    setFeedback({ kind: 'idle' });
    if (!createValidation.ok) {
      return;
    }

    submitLockRef.current = true;
    setIsSubmitting(true);
    try {
      const { payload } = createValidation;
      const res = await createForecastDraft({
        ownerUid: capturedUid,
        indicatorId: payload.indicatorId,
        referencePeriod: payload.referencePeriod,
        releaseId: payload.releaseId,
        forecastValue: payload.forecastValue,
        forecastRangeLow: payload.forecastRangeLow,
        forecastRangeHigh: payload.forecastRangeHigh,
        economicBias: payload.economicBias,
        usdDirectionPrediction: payload.usdDirectionPrediction,
        usdPairScope: payload.usdPairScope,
        confidenceNote: payload.confidenceNote,
      });

      if (isStaleSession()) {
        return;
      }

      if (!res.ok) {
        setFeedback({
          kind: 'error',
          title: 'Could not save forecast draft',
          reason: formatFailureReasonLabel(res.reason),
          message:
            res.committed === 'unverified'
              ? `${res.message} Please refresh from server before trying again.`
              : res.message,
        });
        if (res.reason === 'duplicate_forecast' || res.reason === 'conflict') {
          await loadWorkspaceData({
            forceRefreshReleases: true,
            preserveForecastsOnError: true,
            expectedUid: capturedUid,
            expectedEpoch: capturedEpoch,
          });
        }
        return;
      }

      if (res.committed !== true || res.verifiedByServerRead !== true) {
        setFeedback({
          kind: 'error',
          title: 'Could not save forecast draft',
          reason: formatFailureReasonLabel('verification_failed'),
          message: 'Server readback verification could not confirm the saved draft.',
        });
        return;
      }

      upsertVerifiedDocument(res.document);
      resetCreateForm();
      setFeedback({
        kind: 'success',
        title: `Forecast draft saved (${formatIndicatorDisplayLabel(res.document.indicatorId)} · ${res.document.referencePeriod})`,
        detail: 'Saved and verified on server as an editable draft.',
      });
      await loadWorkspaceData({
        preserveForecastsOnError: true,
        expectedUid: capturedUid,
        expectedEpoch: capturedEpoch,
      });
    } finally {
      if (!isStaleSession()) {
        submitLockRef.current = false;
        setIsSubmitting(false);
      }
    }
  };

  const handleConfirmCreateLocked = async () => {
    const capturedUid = activeUid;
    const capturedEpoch = workspaceEpochRef.current;
    if (
      !canUseWorkspace ||
      !capturedUid ||
      submitLockRef.current ||
      isSubmitting ||
      !createLockConfirmOpen
    ) {
      return;
    }

    const isStaleSession = () =>
      activeUidRef.current !== capturedUid ||
      workspaceEpochRef.current !== capturedEpoch;

    setCreateSubmitted(true);
    setFeedback({ kind: 'idle' });
    if (
      !createValidation.ok ||
      !createValidation.canLockDirectly ||
      !createValidation.payload.releaseId
    ) {
      return;
    }

    submitLockRef.current = true;
    setIsSubmitting(true);
    try {
      const { payload } = createValidation;
      const res = await createLockedForecast({
        ownerUid: capturedUid,
        indicatorId: payload.indicatorId,
        referencePeriod: payload.referencePeriod,
        releaseId: payload.releaseId as string,
        forecastValue: payload.forecastValue,
        forecastRangeLow: payload.forecastRangeLow,
        forecastRangeHigh: payload.forecastRangeHigh,
        economicBias: payload.economicBias,
        usdDirectionPrediction: payload.usdDirectionPrediction,
        usdPairScope: payload.usdPairScope,
        confidenceNote: payload.confidenceNote,
      });

      if (isStaleSession()) {
        return;
      }

      if (!res.ok) {
        setCreateLockConfirmOpen(false);
        setFeedback({
          kind: 'error',
          title: 'Could not create locked forecast',
          reason: formatFailureReasonLabel(res.reason),
          message:
            res.committed === 'unverified'
              ? `${res.message} Please refresh from server before trying again.`
              : res.message,
        });
        if (
          res.reason === 'duplicate_forecast' ||
          res.reason === 'lock_window_closed' ||
          res.reason === 'conflict'
        ) {
          await loadWorkspaceData({
            forceRefreshReleases: true,
            preserveForecastsOnError: true,
            expectedUid: capturedUid,
            expectedEpoch: capturedEpoch,
          });
        }
        return;
      }

      if (res.committed !== true || res.verifiedByServerRead !== true) {
        setCreateLockConfirmOpen(false);
        setFeedback({
          kind: 'error',
          title: 'Could not create locked forecast',
          reason: formatFailureReasonLabel('verification_failed'),
          message: 'Server readback verification could not confirm the locked forecast.',
        });
        return;
      }

      upsertVerifiedDocument(res.document);
      resetCreateForm();
      setFeedback({
        kind: 'success',
        title: `Pre-release forecast locked (${formatIndicatorDisplayLabel(res.document.indicatorId)} · ${res.document.referencePeriod})`,
        detail: 'Permanently locked on server against its scheduled release.',
      });
      await loadWorkspaceData({
        preserveForecastsOnError: true,
        expectedUid: capturedUid,
        expectedEpoch: capturedEpoch,
      });
    } finally {
      if (!isStaleSession()) {
        submitLockRef.current = false;
        setIsSubmitting(false);
      }
    }
  };

  const beginEditDraft = (forecast: PreReleaseForecastDoc) => {
    if (forecast.lockState !== 'draft' || isSubmitting) {
      return;
    }
    setConfirmLockForecastId(null);
    setConfirmDeleteForecastId(null);
    setEditingForecastId(forecast.id);
    setEditSubmitted(false);
    setEditFormValues({
      forecastValue: toNumericInputString(forecast.forecastValue),
      forecastRangeLow: toNumericInputString(forecast.forecastRangeLow),
      forecastRangeHigh: toNumericInputString(forecast.forecastRangeHigh),
      economicBias: forecast.economicBias,
      usdDirectionPrediction: forecast.usdDirectionPrediction,
      usdPairScope: forecast.usdPairScope,
      confidenceNote: forecast.confidenceNote ?? '',
    });
  };

  const editingValidation = useMemo(() => {
    if (!editingForecastId || !editFormValues) {
      return null;
    }
    const target = allForecasts.find((f) => f.id === editingForecastId);
    if (!target || target.lockState !== 'draft') {
      return {
        ok: false as const,
        message: 'Target draft forecast is no longer editable.',
      };
    }

    const pointCheck = parseOptionalNumericInput(
      editFormValues.forecastValue,
      'Forecast value',
    );
    if (!pointCheck.ok) {
      return { ok: false as const, message: pointCheck.message };
    }
    const lowCheck = parseOptionalNumericInput(
      editFormValues.forecastRangeLow,
      'Range low',
    );
    if (!lowCheck.ok) {
      return { ok: false as const, message: lowCheck.message };
    }
    const highCheck = parseOptionalNumericInput(
      editFormValues.forecastRangeHigh,
      'Range high',
    );
    if (!highCheck.ok) {
      return { ok: false as const, message: highCheck.message };
    }

    const snapshot = toExistingForecastSnapshot(target);
    if (!snapshot) {
      return { ok: false as const, message: 'Invalid draft snapshot.' };
    }

    const built = buildDraftForecastUpdatePayload(snapshot, {
      forecastValue: pointCheck.value,
      forecastRangeLow: lowCheck.value,
      forecastRangeHigh: highCheck.value,
      economicBias: editFormValues.economicBias,
      usdDirectionPrediction: editFormValues.usdDirectionPrediction,
      usdPairScope: editFormValues.usdPairScope,
      confidenceNote: editFormValues.confidenceNote,
    });

    if (!built.ok) {
      return { ok: false as const, message: built.error.message };
    }

    return {
      ok: true as const,
      patch: built.data.patch,
      forecast: target,
    };
  }, [editingForecastId, editFormValues, allForecasts]);

  const handleSaveDraftEdit = async (forecast: PreReleaseForecastDoc) => {
    const capturedUid = activeUid;
    const capturedEpoch = workspaceEpochRef.current;
    if (
      !canUseWorkspace ||
      !capturedUid ||
      submitLockRef.current ||
      isSubmitting ||
      forecast.lockState !== 'draft'
    ) {
      return;
    }

    const isStaleSession = () =>
      activeUidRef.current !== capturedUid ||
      workspaceEpochRef.current !== capturedEpoch;

    setEditSubmitted(true);
    setFeedback({ kind: 'idle' });
    if (!editingValidation || !editingValidation.ok) {
      return;
    }

    submitLockRef.current = true;
    setIsSubmitting(true);
    try {
      const updatedAtMs = timestampToMillis(forecast.updatedAt) ?? undefined;
      const res = await updateForecastDraft({
        forecastId: forecast.id,
        patch: {
          forecastValue: editingValidation.patch.forecastValue,
          forecastRangeLow: editingValidation.patch.forecastRangeLow,
          forecastRangeHigh: editingValidation.patch.forecastRangeHigh,
          economicBias: editingValidation.patch.economicBias,
          usdDirectionPrediction: editingValidation.patch.usdDirectionPrediction,
          usdPairScope: editingValidation.patch.usdPairScope,
          confidenceNote: editingValidation.patch.confidenceNote,
        },
        expectedUpdatedAtMs: updatedAtMs,
      });

      if (isStaleSession()) {
        return;
      }

      if (!res.ok) {
        setFeedback({
          kind: 'error',
          title: 'Could not update draft',
          reason: formatFailureReasonLabel(res.reason),
          message:
            res.committed === 'unverified'
              ? `${res.message} Please refresh from server.`
              : res.message,
        });
        if (res.reason === 'conflict' || res.reason === 'already_locked') {
          setEditingForecastId(null);
          setEditFormValues(null);
          setEditSubmitted(false);
          await loadWorkspaceData({
            preserveForecastsOnError: true,
            expectedUid: capturedUid,
            expectedEpoch: capturedEpoch,
          });
        }
        return;
      }

      if (res.committed !== true || res.verifiedByServerRead !== true) {
        setFeedback({
          kind: 'error',
          title: 'Could not update draft',
          reason: formatFailureReasonLabel('verification_failed'),
          message: 'Server readback verification could not confirm the draft update.',
        });
        return;
      }

      upsertVerifiedDocument(res.document);
      setEditingForecastId(null);
      setEditFormValues(null);
      setEditSubmitted(false);
      setFeedback({
        kind: 'success',
        title: `Draft updated (${formatIndicatorDisplayLabel(res.document.indicatorId)} · ${res.document.referencePeriod})`,
        detail: 'Verified updated prediction fields on server.',
      });
      await loadWorkspaceData({
        preserveForecastsOnError: true,
        expectedUid: capturedUid,
        expectedEpoch: capturedEpoch,
      });
    } finally {
      if (!isStaleSession()) {
        submitLockRef.current = false;
        setIsSubmitting(false);
      }
    }
  };

  const handleLinkScheduledRelease = async (
    forecast: PreReleaseForecastDoc,
    releaseId: string,
  ) => {
    const capturedUid = activeUid;
    const capturedEpoch = workspaceEpochRef.current;
    if (
      !canUseWorkspace ||
      !capturedUid ||
      submitLockRef.current ||
      isSubmitting ||
      forecast.lockState !== 'draft' ||
      forecast.releaseId !== null ||
      !releaseId
    ) {
      return;
    }

    const isStaleSession = () =>
      activeUidRef.current !== capturedUid ||
      workspaceEpochRef.current !== capturedEpoch;

    submitLockRef.current = true;
    setIsSubmitting(true);
    setFeedback({ kind: 'idle' });
    try {
      const updatedAtMs = timestampToMillis(forecast.updatedAt) ?? undefined;
      const res = await linkForecastToScheduledRelease({
        forecastId: forecast.id,
        releaseId,
        expectedUpdatedAtMs: updatedAtMs,
      });

      if (isStaleSession()) {
        return;
      }

      if (!res.ok) {
        setFeedback({
          kind: 'error',
          title: 'Could not link scheduled release',
          reason: formatFailureReasonLabel(res.reason),
          message:
            res.committed === 'unverified'
              ? `${res.message} Refresh from server to check link state.`
              : res.message,
        });
        if (
          res.reason === 'lock_window_closed' ||
          res.reason === 'immutable_release_link' ||
          res.reason === 'already_locked' ||
          res.reason === 'conflict'
        ) {
          await loadWorkspaceData({
            forceRefreshReleases: true,
            preserveForecastsOnError: true,
            expectedUid: capturedUid,
            expectedEpoch: capturedEpoch,
          });
        }
        return;
      }

      if (res.committed !== true || res.verifiedByServerRead !== true) {
        setFeedback({
          kind: 'error',
          title: 'Could not link scheduled release',
          reason: formatFailureReasonLabel('verification_failed'),
          message: 'Server readback verification could not confirm the release link.',
        });
        return;
      }

      upsertVerifiedDocument(res.document);
      setFeedback({
        kind: 'success',
        title: `Draft linked to ${releaseId}`,
        detail: `One-time release link verified on server. You can now lock this forecast before the scheduled release.`,
      });
      await loadWorkspaceData({
        preserveForecastsOnError: true,
        expectedUid: capturedUid,
        expectedEpoch: capturedEpoch,
      });
    } finally {
      if (!isStaleSession()) {
        submitLockRef.current = false;
        setIsSubmitting(false);
      }
    }
  };

  const handleConfirmLockDraft = async (forecast: PreReleaseForecastDoc) => {
    const capturedUid = activeUid;
    const capturedEpoch = workspaceEpochRef.current;
    if (
      !canUseWorkspace ||
      !capturedUid ||
      submitLockRef.current ||
      isSubmitting ||
      forecast.lockState !== 'draft' ||
      !forecast.releaseId
    ) {
      return;
    }

    const linkedRelease = releaseById.get(forecast.releaseId) ?? null;
    const linkedSnapshot = linkedRelease
      ? toScheduledReleaseWindowSnapshot(linkedRelease)
      : null;
    if (!linkedSnapshot) {
      return;
    }
    const localWindowCheck = validatePreReleaseLockWindow(
      {
        indicatorId: forecast.indicatorId,
        referencePeriod: forecast.referencePeriod,
        releaseId: forecast.releaseId,
      },
      linkedSnapshot,
      nowMs,
    );
    if (!localWindowCheck.ok) {
      return;
    }

    const isStaleSession = () =>
      activeUidRef.current !== capturedUid ||
      workspaceEpochRef.current !== capturedEpoch;

    submitLockRef.current = true;
    setIsSubmitting(true);
    setFeedback({ kind: 'idle' });
    try {
      const updatedAtMs = timestampToMillis(forecast.updatedAt) ?? undefined;
      const res = await lockPreReleaseForecast({
        forecastId: forecast.id,
        expectedReleaseId: forecast.releaseId,
        expectedUpdatedAtMs: updatedAtMs,
      });

      if (isStaleSession()) {
        return;
      }

      if (!res.ok) {
        setConfirmLockForecastId(null);
        setFeedback({
          kind: 'error',
          title: 'Pre-release lock rejected',
          reason: formatFailureReasonLabel(res.reason),
          message:
            res.committed === 'unverified'
              ? `${res.message} Refresh from server to check lock state.`
              : res.message,
        });
        if (
          res.reason === 'lock_window_closed' ||
          res.reason === 'already_locked' ||
          res.reason === 'conflict'
        ) {
          await loadWorkspaceData({
            forceRefreshReleases: true,
            preserveForecastsOnError: true,
            expectedUid: capturedUid,
            expectedEpoch: capturedEpoch,
          });
        }
        return;
      }

      if (res.committed !== true || res.verifiedByServerRead !== true) {
        setConfirmLockForecastId(null);
        setFeedback({
          kind: 'error',
          title: 'Pre-release lock rejected',
          reason: formatFailureReasonLabel('verification_failed'),
          message: 'Server readback verification could not confirm permanent lock.',
        });
        return;
      }

      setConfirmLockForecastId(null);
      setEditingForecastId((curr) => (curr === forecast.id ? null : curr));
      setConfirmDeleteForecastId((curr) => (curr === forecast.id ? null : curr));
      upsertVerifiedDocument(res.document);
      setFeedback({
        kind: 'success',
        title: `Forecast permanently locked (${formatIndicatorDisplayLabel(res.document.indicatorId)} · ${res.document.referencePeriod})`,
        detail: 'Locked with server timestamp against its linked release. Editing and deletion are now permanently disabled.',
      });
      await loadWorkspaceData({
        preserveForecastsOnError: true,
        expectedUid: capturedUid,
        expectedEpoch: capturedEpoch,
      });
    } finally {
      if (!isStaleSession()) {
        submitLockRef.current = false;
        setIsSubmitting(false);
      }
    }
  };

  const handleConfirmDeleteDraft = async (forecast: PreReleaseForecastDoc) => {
    const capturedUid = activeUid;
    const capturedEpoch = workspaceEpochRef.current;
    if (
      !canUseWorkspace ||
      !capturedUid ||
      submitLockRef.current ||
      isSubmitting ||
      forecast.lockState !== 'draft'
    ) {
      return;
    }

    const isStaleSession = () =>
      activeUidRef.current !== capturedUid ||
      workspaceEpochRef.current !== capturedEpoch;

    submitLockRef.current = true;
    setIsSubmitting(true);
    setFeedback({ kind: 'idle' });
    try {
      const updatedAtMs = timestampToMillis(forecast.updatedAt) ?? undefined;
      const res = await deleteForecastDraft({
        forecastId: forecast.id,
        expectedUpdatedAtMs: updatedAtMs,
      });

      if (isStaleSession()) {
        return;
      }

      if (!res.ok) {
        setConfirmDeleteForecastId(null);
        setFeedback({
          kind: 'error',
          title: 'Could not delete draft',
          reason: formatFailureReasonLabel(res.reason),
          message:
            res.committed === 'unverified'
              ? `${res.message} Refresh from server to confirm status.`
              : res.message,
        });
        if (res.reason === 'already_locked' || res.reason === 'conflict') {
          await loadWorkspaceData({
            preserveForecastsOnError: true,
            expectedUid: capturedUid,
            expectedEpoch: capturedEpoch,
          });
        }
        return;
      }

      if (res.committed !== true || res.verifiedByServerRead !== true) {
        setConfirmDeleteForecastId(null);
        setFeedback({
          kind: 'error',
          title: 'Could not delete draft',
          reason: formatFailureReasonLabel('verification_failed'),
          message: 'Server readback verification could not confirm draft deletion.',
        });
        return;
      }

      setConfirmDeleteForecastId(null);
      setEditingForecastId((curr) => (curr === forecast.id ? null : curr));
      removeDeletedDocument(forecast.id);
      setFeedback({
        kind: 'success',
        title: `Draft deleted (${formatIndicatorDisplayLabel(forecast.indicatorId)} · ${forecast.referencePeriod})`,
        detail: 'Confirmed draft removal on server.',
      });
      await loadWorkspaceData({
        preserveForecastsOnError: true,
        expectedUid: capturedUid,
        expectedEpoch: capturedEpoch,
      });
    } finally {
      if (!isStaleSession()) {
        submitLockRef.current = false;
        setIsSubmitting(false);
      }
    }
  };

  const handleCreatePersonalSnapshot = async (
    input: CreatePersonalMarketSnapshotInput,
  ): Promise<MarketSnapshotMutationResult> => {
    const capturedUid = activeUid;
    const capturedEpoch = workspaceEpochRef.current;
    if (!canUseWorkspace || !capturedUid || submitLockRef.current || isSubmitting) {
      return {
        ok: false,
        committed: false,
        reason: 'conflict',
        message: 'Workspace session busy or unauthenticated.',
        snapshotId: null,
      };
    }
    const isStaleSession = () =>
      activeUidRef.current !== capturedUid ||
      workspaceEpochRef.current !== capturedEpoch;

    submitLockRef.current = true;
    setIsSubmitting(true);
    try {
      const res = await createPersonalMarketSnapshot({
        ...input,
        ownerUid: capturedUid,
      });
      if (isStaleSession()) {
        return {
          ok: false,
          committed: 'unverified',
          reason: 'conflict',
          message: 'Account changed during snapshot save.',
          snapshotId: null,
        };
      }
      if (res.ok) {
        await loadWorkspaceData({
          preserveForecastsOnError: true,
          expectedUid: capturedUid,
          expectedEpoch: capturedEpoch,
        });
      }
      return res;
    } finally {
      if (!isStaleSession()) {
        submitLockRef.current = false;
        setIsSubmitting(false);
      }
    }
  };

  const handleBackfillPersonalSnapshot = async (
    input: BackfillPersonalMarketSnapshotInput,
  ): Promise<MarketSnapshotMutationResult> => {
    const capturedUid = activeUid;
    const capturedEpoch = workspaceEpochRef.current;
    if (!canUseWorkspace || !capturedUid || submitLockRef.current || isSubmitting) {
      return {
        ok: false,
        committed: false,
        reason: 'conflict',
        message: 'Workspace session busy or unauthenticated.',
        snapshotId: input.snapshotId,
      };
    }
    const isStaleSession = () =>
      activeUidRef.current !== capturedUid ||
      workspaceEpochRef.current !== capturedEpoch;

    submitLockRef.current = true;
    setIsSubmitting(true);
    try {
      const res = await backfillPersonalMarketSnapshot({
        ...input,
        expectedOwnerUid: capturedUid,
      });
      if (isStaleSession()) {
        return {
          ok: false,
          committed: 'unverified',
          reason: 'conflict',
          message: 'Account changed during snapshot backfill.',
          snapshotId: input.snapshotId,
        };
      }
      if (res.ok || res.reason === 'conflict') {
        await loadWorkspaceData({
          preserveForecastsOnError: true,
          expectedUid: capturedUid,
          expectedEpoch: capturedEpoch,
        });
      }
      return res;
    } finally {
      if (!isStaleSession()) {
        submitLockRef.current = false;
        setIsSubmitting(false);
      }
    }
  };

  const handlePersistPersonalEvaluation = async (
    input: EvaluatePersonalForecastInput,
  ): Promise<EvaluationMutationResult> => {
    const capturedUid = activeUid;
    const capturedEpoch = workspaceEpochRef.current;
    if (!canUseWorkspace || !capturedUid || submitLockRef.current || isSubmitting) {
      return {
        ok: false,
        committed: false,
        reason: 'validation_error',
        message: 'Workspace session busy or unauthenticated.',
        evaluationId: null,
      };
    }
    const isStaleSession = () =>
      activeUidRef.current !== capturedUid ||
      workspaceEpochRef.current !== capturedEpoch;

    submitLockRef.current = true;
    setIsSubmitting(true);
    try {
      const res = await evaluateAndPersistPersonalForecast({
        ...input,
        expectedOwnerUid: capturedUid,
      });
      if (isStaleSession()) {
        return {
          ok: false,
          committed: 'unverified',
          reason: 'verification_failed',
          message: 'Account changed during evaluation write.',
          evaluationId: null,
        };
      }
      if (res.ok || res.reason === 'duplicate_evaluation') {
        await loadWorkspaceData({
          preserveForecastsOnError: true,
          expectedUid: capturedUid,
          expectedEpoch: capturedEpoch,
        });
      }
      return res;
    } finally {
      if (!isStaleSession()) {
        submitLockRef.current = false;
        setIsSubmitting(false);
      }
    }
  };

  const handleRecomputePersonalSummaries = async (
    input: RecomputeAccuracySummariesInput,
  ): Promise<AccuracySummaryRecomputeResult> => {
    const capturedUid = activeUid;
    const capturedEpoch = workspaceEpochRef.current;
    if (!canUseWorkspace || !capturedUid || submitLockRef.current || isSubmitting) {
      return {
        ok: false,
        committed: false,
        partialSuccess: false,
        reason: 'validation_error',
        message: 'Workspace session busy or unauthenticated.',
        collection: 'personal_accuracy_summaries',
        sourceEvaluationCount: 0,
        committedCount: 0,
        failedCount: 0,
        succeededSummaries: [],
        failedSummaries: [],
      };
    }
    const isStaleSession = () =>
      activeUidRef.current !== capturedUid ||
      workspaceEpochRef.current !== capturedEpoch;

    submitLockRef.current = true;
    setIsSubmitting(true);
    try {
      const res = await recomputePersonalAccuracySummaries({
        ...input,
        expectedOwnerUid: capturedUid,
      });
      if (isStaleSession()) {
        return {
          ok: false,
          committed: 'unverified',
          partialSuccess: false,
          reason: 'verification_failed',
          message: 'Account changed during accuracy recomputation.',
          collection: 'personal_accuracy_summaries',
          sourceEvaluationCount: 0,
          committedCount: 0,
          failedCount: 0,
          succeededSummaries: [],
          failedSummaries: [],
        };
      }
      await loadWorkspaceData({
        preserveForecastsOnError: true,
        expectedUid: capturedUid,
        expectedEpoch: capturedEpoch,
      });
      return res;
    } finally {
      if (!isStaleSession()) {
        submitLockRef.current = false;
        setIsSubmitting(false);
      }
    }
  };

  const handleCreateResearchEvidence = async (
    input: CreateResearchEvidenceInput,
  ): Promise<CreateResearchEvidenceResult> => {
    const capturedUid = activeUid;
    const capturedEpoch = workspaceEpochRef.current;
    if (!canUseWorkspace || !capturedUid || submitLockRef.current || isSubmitting) {
      return {
        ok: false,
        committed: false,
        reason: 'validation_error',
        message: 'Workspace session busy or unauthenticated.',
        evidenceId: null,
      };
    }
    const isStaleSession = () =>
      activeUidRef.current !== capturedUid ||
      workspaceEpochRef.current !== capturedEpoch;

    submitLockRef.current = true;
    setIsSubmitting(true);
    try {
      const res = await createResearchEvidence({
        ...input,
        ownerUid: capturedUid,
      });
      if (isStaleSession()) {
        return {
          ok: false,
          committed: 'unverified',
          reason: 'verification_failed',
          message: 'Account changed while saving research evidence.',
          evidenceId: null,
        };
      }
      if (res.ok) {
        await loadWorkspaceData({
          forceRefreshEvidence: true,
          preserveForecastsOnError: true,
          expectedUid: capturedUid,
          expectedEpoch: capturedEpoch,
        });
      }
      return res;
    } finally {
      if (!isStaleSession()) {
        submitLockRef.current = false;
        setIsSubmitting(false);
      }
    }
  };

  // Unauthorized / Unverified / Unconfigured Access Gates
  if (!canUseWorkspace) {
    return (
      <div className="space-y-6">
        <section
          aria-label="Pre-Release Forecast Authentication Gate"
          className="rounded-xl border border-neutral-200 bg-white p-6 sm:p-8 dark:border-neutral-800 dark:bg-neutral-950"
        >
          <div className="flex items-start gap-3">
            <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-amber-600 dark:text-amber-400" />
            <div className="min-w-0 flex-1 space-y-3">
              <p className="font-mono text-xs font-semibold tracking-wider text-amber-700 uppercase dark:text-amber-400">
                OPHICIALFX FUNDAMENTAL LAB · PRE-RELEASE ACCESS
              </p>
              <h2 className="font-display text-xl font-bold text-neutral-950 sm:text-2xl dark:text-white">
                Pre-Release Forecast Workspace
              </h2>
              <p className="max-w-2xl text-sm leading-relaxed text-neutral-700 dark:text-neutral-300">
                {!isConfigured
                  ? 'Firebase client configuration is incomplete in this environment. Forecasts cannot be loaded or saved until Firebase Web configuration is active.'
                  : !isAuthReady
                    ? 'Checking your Firebase authentication session...'
                    : !isAuthenticated
                      ? 'Sign in with Google to create, edit, and lock owner-isolated USD pre-release forecasts before official economic release deadlines.'
                      : 'Email verification is required in your active Firebase ID token before accessing or locking pre-release forecasts.'}
              </p>

              <div className="flex flex-wrap items-center gap-3 pt-2">
                {isConfigured && isAuthReady && !isAuthenticated && (
                  <button
                    type="button"
                    onClick={() => void signIn()}
                    disabled={isSigningIn}
                    className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg bg-neutral-950 px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-neutral-800 focus-visible:outline-2 focus-visible:outline-amber-500 disabled:opacity-60 dark:bg-amber-500 dark:text-neutral-950 dark:hover:bg-amber-400"
                  >
                    <LogIn className="h-4 w-4 shrink-0" />
                    <span>{isSigningIn ? 'Signing in...' : 'Sign in with Google'}</span>
                  </button>
                )}

                {isConfigured && isAuthReady && isAuthenticated && !isEmailVerified && (
                  <button
                    type="button"
                    onClick={() => void refreshAccessStatus()}
                    disabled={isRefreshingAccess}
                    className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg bg-neutral-950 px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-neutral-800 focus-visible:outline-2 focus-visible:outline-amber-500 disabled:opacity-60 dark:bg-amber-500 dark:text-neutral-950 dark:hover:bg-amber-400"
                  >
                    <RefreshCw
                      className={`h-4 w-4 shrink-0 ${isRefreshingAccess ? 'animate-spin' : ''}`}
                    />
                    <span>
                      {isRefreshingAccess ? 'Checking...' : 'Re-check Verification'}
                    </span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => onNavigate('indicators')}
                  className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg border border-neutral-300 bg-white px-4 py-2.5 text-sm font-medium text-neutral-900 transition-colors hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-amber-500 dark:border-neutral-700 dark:bg-neutral-900 dark:text-white dark:hover:bg-neutral-800"
                >
                  <Database className="h-4 w-4 shrink-0" />
                  <span>Browse USD Indicator Registry</span>
                </button>
              </div>
            </div>
          </div>
        </section>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Workspace Header & Summary */}
      <section
        aria-label="Pre-Release Forecast Workspace Header"
        className="rounded-xl border border-neutral-200 bg-white p-5 sm:p-6 dark:border-neutral-800 dark:bg-neutral-950"
      >
        <div className="flex flex-col justify-between gap-4 border-b border-neutral-200 pb-5 sm:flex-row sm:items-center dark:border-neutral-800">
          <div className="min-w-0">
            <p className="font-mono text-xs font-semibold tracking-wider text-amber-700 uppercase dark:text-amber-400">
              OPHICIALFX FUNDAMENTAL LAB · PRE-RELEASE FORECASTS
            </p>
            <h2 className="mt-1 font-display text-xl font-bold text-neutral-950 sm:text-2xl dark:text-white">
              Pre-Release Forecast Workspace
            </h2>
            <p className="mt-1 text-sm text-neutral-600 dark:text-neutral-300">
              Draft USD macro predictions, link scheduled releases, and lock forecasts before publication cutoffs.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={() => onNavigate('indicators')}
              className="inline-flex min-h-[44px] shrink-0 items-center justify-center gap-2 rounded-lg border border-neutral-300 bg-white px-3.5 py-2 text-xs font-medium text-neutral-900 transition-colors hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-amber-500 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100 dark:hover:bg-neutral-800"
            >
              <Database className="h-4 w-4 shrink-0" />
              <span>Indicators</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setFeedback({ kind: 'idle' });
                void loadWorkspaceData({ forceRefreshReleases: true });
              }}
              disabled={forecastsState.status === 'loading' || isSubmitting}
              className="inline-flex min-h-[44px] shrink-0 items-center justify-center gap-2 rounded-lg border border-neutral-300 bg-white px-4 py-2 text-sm font-medium text-neutral-900 transition-colors hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-amber-500 disabled:cursor-not-allowed disabled:opacity-60 dark:border-neutral-700 dark:bg-neutral-900 dark:text-white dark:hover:bg-neutral-800"
            >
              <RefreshCw
                className={`h-4 w-4 shrink-0 ${
                  forecastsState.status === 'loading' ? 'animate-spin' : ''
                }`}
              />
              <span>Refresh</span>
            </button>
          </div>
        </div>

        {/* Unboxed tabular summary metrics */}
        <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-3 sm:divide-x sm:divide-neutral-200 dark:sm:divide-neutral-800">
          <div className="sm:pr-4">
            <p className="text-xs text-neutral-500 dark:text-neutral-400">
              Editable Drafts
            </p>
            <p className="mt-0.5 font-mono text-lg font-bold text-neutral-950 tabular-nums dark:text-white">
              {draftForecasts.length}
            </p>
          </div>
          <div className="sm:px-4">
            <p className="text-xs text-neutral-500 dark:text-neutral-400">
              Locked Forecasts
            </p>
            <p className="mt-0.5 font-mono text-lg font-bold text-amber-700 tabular-nums dark:text-amber-400">
              {lockedForecasts.length}
            </p>
          </div>
          <div className="sm:pl-4">
            <p className="text-xs text-neutral-500 dark:text-neutral-400">
              Open Scheduled Releases
            </p>
            <p className="mt-0.5 font-mono text-lg font-bold text-neutral-950 tabular-nums dark:text-white">
              {releasesState.status === 'loading'
                ? 'Loading...'
                : eligibleScheduledReleases.length}
            </p>
          </div>
        </div>

        {/* Workspace Section Tabs */}
        <div
          role="tablist"
          aria-label="Forecast Lab Sections"
          className="mt-4 grid grid-cols-1 gap-2 border-t border-neutral-200 pt-4 sm:grid-cols-2 lg:grid-cols-4 dark:border-neutral-800"
        >
          {(
            [
              {
                id: 'forecasts',
                label: 'Pre-Release Forecasts',
                countLabel: `${draftForecasts.length} drafts · ${lockedForecasts.length} locked`,
              },
              {
                id: 'evidence',
                label: 'Research Evidence',
                countLabel:
                  researchEvidenceState.status === 'ready'
                    ? `${researchEvidenceState.data.length} evidence notes`
                    : '0 evidence notes',
              },
              {
                id: 'snapshots',
                label: 'Market Snapshots',
                countLabel:
                  personalSnapshotsState.status === 'ready'
                    ? `${personalSnapshotsState.data.length} personal snapshots`
                    : '0 personal snapshots',
              },
              {
                id: 'evaluate',
                label: 'Evaluations & Accuracy',
                countLabel:
                  personalEvaluationsState.status === 'ready'
                    ? `${personalEvaluationsState.data.length} personal evaluations`
                    : '0 personal evaluations',
              },
            ] as const
          ).map((tab) => {
            const isSelected = workspaceTab === tab.id;
            return (
              <button
                key={tab.id}
                role="tab"
                type="button"
                aria-selected={isSelected}
                onClick={() => setWorkspaceTab(tab.id)}
                className={`flex min-h-[44px] flex-col items-start justify-center rounded-lg border px-3.5 py-2 text-left transition-colors focus-visible:outline-2 focus-visible:outline-amber-500 ${
                  isSelected
                    ? 'border-amber-500 bg-neutral-950 text-white dark:border-amber-400 dark:bg-amber-400/10 dark:text-amber-300'
                    : 'border-neutral-200 bg-neutral-50 text-neutral-800 hover:bg-neutral-100 dark:border-neutral-800 dark:bg-neutral-900 dark:text-neutral-200 dark:hover:bg-neutral-800'
                }`}
              >
                <span className="text-sm font-semibold leading-tight">
                  {tab.label}
                </span>
                <span
                  className={`mt-0.5 font-mono text-[11px] tabular-nums ${
                    isSelected
                      ? 'text-amber-300 dark:text-amber-400'
                      : 'text-neutral-500 dark:text-neutral-400'
                  }`}
                >
                  {tab.countLabel}
                </span>
              </button>
            );
          })}
        </div>
      </section>

      {/* Action Feedback Banners */}
      {feedback.kind === 'success' && (
        <div
          role="status"
          className="rounded-xl border border-amber-400 bg-amber-50/70 p-4 text-sm text-neutral-950 dark:border-amber-500/60 dark:bg-amber-950/30 dark:text-neutral-100"
        >
          <div className="flex items-start gap-2.5">
            <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-amber-700 dark:text-amber-400" />
            <div className="min-w-0 flex-1 space-y-1">
              <p className="break-words font-semibold">{feedback.title}</p>
              <p className="break-words text-xs leading-relaxed text-neutral-700 dark:text-neutral-300">
                {feedback.detail}
              </p>
            </div>
          </div>
        </div>
      )}

      {feedback.kind === 'error' && (
        <div
          role="alert"
          className="rounded-xl border border-rose-300 bg-rose-50 p-4 text-sm text-rose-950 dark:border-rose-800 dark:bg-rose-950/30 dark:text-rose-100"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-rose-700 dark:text-rose-400" />
            <div className="min-w-0 flex-1 space-y-1">
              <p className="break-words font-semibold">
                {feedback.title} · {feedback.reason}
              </p>
              <p className="break-words text-xs leading-relaxed text-rose-900 dark:text-rose-200">
                {feedback.message}
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Releases Offline / Error Notice */}
      {releasesState.status === 'error' && (
        <div
          role="alert"
          className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-neutral-950 dark:border-amber-700/70 dark:bg-amber-950/20 dark:text-neutral-100"
        >
          <div className="flex items-start gap-2.5">
            {releasesState.isOffline ? (
              <WifiOff className="mt-0.5 h-5 w-5 shrink-0 text-amber-700 dark:text-amber-400" />
            ) : (
              <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-700 dark:text-amber-400" />
            )}
            <div className="min-w-0 flex-1 space-y-1">
              <p className="font-semibold">
                {releasesState.isOffline
                  ? 'Economic release schedule offline'
                  : 'Unable to load scheduled economic releases'}
              </p>
              <p className="break-words text-xs text-neutral-700 dark:text-neutral-300">
                {releasesState.message} Pre-release locking requires verified schedule availability from Firestore.
              </p>
            </div>
          </div>
        </div>
      )}

      {workspaceTab === 'evidence' && activeUid && (
        <ResearchEvidencePanel
          currentUid={activeUid}
          releases={allReleases}
          forecasts={allForecasts}
          evidenceState={researchEvidenceState}
          isSubmitting={isSubmitting}
          onRefreshEvidence={() =>
            void loadWorkspaceData({
              forceRefreshEvidence: true,
              preserveForecastsOnError: true,
              expectedUid: activeUid,
              expectedEpoch: workspaceEpochRef.current,
            })
          }
          onCreateEvidence={handleCreateResearchEvidence}
        />
      )}

      {workspaceTab === 'snapshots' && activeUid && (
        <StageESnapshotPanel
          mode="researcher"
          currentUid={activeUid}
          releases={allReleases}
          primarySnapshotsState={personalSnapshotsState}
          sharedReferenceSnapshotsState={sharedSnapshotsState}
          isSubmitting={isSubmitting}
          onRefreshSnapshots={() =>
            void loadWorkspaceData({
              preserveForecastsOnError: true,
              expectedUid: activeUid,
              expectedEpoch: workspaceEpochRef.current,
            })
          }
          onCreateSnapshot={(input) =>
            handleCreatePersonalSnapshot(
              input as CreatePersonalMarketSnapshotInput,
            )
          }
          onBackfillSnapshot={(input) =>
            handleBackfillPersonalSnapshot(
              input as BackfillPersonalMarketSnapshotInput,
            )
          }
        />
      )}

      {workspaceTab === 'evaluate' && activeUid && (
        <div className="space-y-6">
          <StageEEvaluationPanel
            mode="researcher"
            currentUid={activeUid}
            lockedForecasts={lockedForecasts}
            releases={allReleases}
            sharedSnapshots={
              sharedSnapshotsState.status === 'ready'
                ? sharedSnapshotsState.data
                : []
            }
            personalSnapshots={
              personalSnapshotsState.status === 'ready'
                ? personalSnapshotsState.data
                : []
            }
            evaluationsState={personalEvaluationsState}
            initialForecastId={evaluateTargetForecastId}
            isSubmitting={isSubmitting}
            onRefreshEvaluations={() =>
              void loadWorkspaceData({
                preserveForecastsOnError: true,
                expectedUid: activeUid,
                expectedEpoch: workspaceEpochRef.current,
              })
            }
            onPersistEvaluation={(input) =>
              handlePersistPersonalEvaluation(
                input as EvaluatePersonalForecastInput,
              )
            }
          />

          <StageEAccuracyPanel
            mode="researcher"
            currentUid={activeUid}
            primarySummariesState={personalSummariesState}
            personalEvaluationsState={personalEvaluationsState}
            secondaryVerifiedSummariesState={verifiedSummariesState}
            isSubmitting={isSubmitting}
            onRefreshSummaries={() =>
              void loadWorkspaceData({
                preserveForecastsOnError: true,
                expectedUid: activeUid,
                expectedEpoch: workspaceEpochRef.current,
              })
            }
            onRecomputeSummaries={handleRecomputePersonalSummaries}
          />
        </div>
      )}

      {/* Main Responsive Layout */}
      {workspaceTab === 'forecasts' && (
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left Column: Create Pre-Release Forecast Form */}
        <section
          aria-label="Create Pre-Release Forecast"
          className="min-w-0 rounded-xl border border-neutral-200 bg-white p-5 sm:p-6 lg:col-span-5 dark:border-neutral-800 dark:bg-neutral-950"
        >
          <div className="border-b border-neutral-200 pb-3 dark:border-neutral-800">
            <div className="flex items-center gap-2">
              <CalendarClock className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
              <h3 className="font-display text-base font-bold text-neutral-950 dark:text-white">
                Create Forecast
              </h3>
            </div>
            <p className="mt-1 text-xs leading-relaxed text-neutral-600 dark:text-neutral-300">
              Save an editable draft or lock immediately against an eligible scheduled release before its cutoff.
            </p>
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleSaveCreateDraft();
            }}
            noValidate
            className="mt-4 space-y-4"
          >
            <div>
              <label
                htmlFor="create-indicator"
                className="block text-xs font-semibold text-neutral-800 dark:text-neutral-200"
              >
                USD Indicator
              </label>
              <select
                id="create-indicator"
                value={createIndicatorId}
                disabled={isSubmitting}
                onChange={(e) => {
                  setCreateIndicatorId(e.target.value);
                  setCreateReleaseId('');
                  setCreateLockConfirmOpen(false);
                }}
                className="mt-1.5 min-h-[44px] w-full min-w-0 rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm text-neutral-950 focus-visible:outline-2 focus-visible:outline-amber-500 dark:border-neutral-700 dark:bg-neutral-900 dark:text-white"
              >
                {USD_INDICATOR_REGISTRY.map((ind) => (
                  <option key={ind.id} value={ind.id}>
                    {ind.code} — {ind.name}
                  </option>
                ))}
              </select>
              {selectedCreateIndicator && (
                <p className="mt-1 break-words font-mono text-[11px] text-neutral-500 dark:text-neutral-400">
                  {selectedCreateIndicator.cadence} ·{' '}
                  {selectedCreateIndicator.typicalReleaseEt} · Unit:{' '}
                  {selectedCreateIndicator.unitLabel}
                </p>
              )}
            </div>

            <div>
              <label
                htmlFor="create-release-select"
                className="block text-xs font-semibold text-neutral-800 dark:text-neutral-200"
              >
                Eligible Scheduled Release (Optional for Draft)
              </label>
              <select
                id="create-release-select"
                value={createReleaseId}
                disabled={isSubmitting}
                onChange={(e) => {
                  const nextReleaseId = e.target.value;
                  setCreateReleaseId(nextReleaseId);
                  setCreateLockConfirmOpen(false);
                  if (nextReleaseId) {
                    const rel = releaseById.get(nextReleaseId);
                    if (rel) {
                      setCreateReferencePeriod(rel.referencePeriod);
                    }
                  }
                }}
                className="mt-1.5 min-h-[44px] w-full min-w-0 rounded-lg border border-neutral-300 bg-white px-3 py-2 font-mono text-xs text-neutral-950 focus-visible:outline-2 focus-visible:outline-amber-500 dark:border-neutral-700 dark:bg-neutral-900 dark:text-white"
              >
                <option value="">
                  {eligibleReleasesForCreateIndicator.length > 0
                    ? '— Save unlinked draft (link later) —'
                    : '— No open scheduled releases available —'}
                </option>
                {eligibleReleasesForCreateIndicator.map((rel) => {
                  const schedMs = timestampToMillis(rel.scheduledReleaseUtc);
                  const label = formatDualTimezoneLabel(schedMs);
                  return (
                    <option key={rel.id} value={rel.id}>
                      {rel.id} · Cutoff: {label.easternLabel}
                    </option>
                  );
                })}
              </select>
              {createReferencePeriod.trim().length > 0 &&
                eligibleReleasesForCreateIndicator.length === 0 && (
                  <p className="mt-1 break-words text-[11px] text-neutral-500 dark:text-neutral-400">
                    {describeLockIneligibilityReason(
                      createIndicatorId,
                      createReferencePeriod.trim(),
                      allReleases,
                      nowMs,
                    )}
                  </p>
                )}
            </div>

            <div>
              <label
                htmlFor="create-reference-period"
                className="block text-xs font-semibold text-neutral-800 dark:text-neutral-200"
              >
                Reference Period
              </label>
              <input
                id="create-reference-period"
                type="text"
                value={createReferencePeriod}
                disabled={isSubmitting}
                onChange={(e) => {
                  setCreateReferencePeriod(e.target.value);
                  setCreateLockConfirmOpen(false);
                }}
                placeholder={
                  selectedCreateIndicator?.cadence === 'Quarterly'
                    ? '2026-Q4'
                    : selectedCreateIndicator?.cadence === 'Monthly'
                      ? '2026-11'
                      : '2026-11-12'
                }
                className="mt-1.5 min-h-[44px] w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 font-mono text-sm text-neutral-950 focus-visible:outline-2 focus-visible:outline-amber-500 dark:border-neutral-700 dark:bg-neutral-900 dark:text-white"
              />
              {selectedCreateIndicator && (
                <p className="mt-1 text-[11px] text-neutral-500 dark:text-neutral-400">
                  {getCadencePeriodHint(selectedCreateIndicator.cadence)}
                </p>
              )}
              {createPeriodCheck && !createPeriodCheck.ok && (
                <p className="mt-1 text-xs text-rose-700 dark:text-rose-400">
                  {createPeriodCheck.error.message}
                </p>
              )}
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <label
                  htmlFor="create-forecast-value"
                  className="block text-xs font-semibold text-neutral-800 dark:text-neutral-200"
                >
                  Forecast Value
                </label>
                <input
                  id="create-forecast-value"
                  type="text"
                  inputMode="decimal"
                  value={createForecastValue}
                  disabled={isSubmitting}
                  onChange={(e) => {
                    setCreateForecastValue(e.target.value);
                    setCreateLockConfirmOpen(false);
                  }}
                  placeholder="e.g. 0 or 2.4"
                  className="mt-1.5 min-h-[44px] w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 font-mono text-sm text-neutral-950 tabular-nums focus-visible:outline-2 focus-visible:outline-amber-500 dark:border-neutral-700 dark:bg-neutral-900 dark:text-white"
                />
              </div>

              <div>
                <label
                  htmlFor="create-range-low"
                  className="block text-xs font-semibold text-neutral-800 dark:text-neutral-200"
                >
                  Range Low
                </label>
                <input
                  id="create-range-low"
                  type="text"
                  inputMode="decimal"
                  value={createRangeLow}
                  disabled={isSubmitting}
                  onChange={(e) => {
                    setCreateRangeLow(e.target.value);
                    setCreateLockConfirmOpen(false);
                  }}
                  placeholder="Optional"
                  className="mt-1.5 min-h-[44px] w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 font-mono text-sm text-neutral-950 tabular-nums focus-visible:outline-2 focus-visible:outline-amber-500 dark:border-neutral-700 dark:bg-neutral-900 dark:text-white"
                />
              </div>

              <div>
                <label
                  htmlFor="create-range-high"
                  className="block text-xs font-semibold text-neutral-800 dark:text-neutral-200"
                >
                  Range High
                </label>
                <input
                  id="create-range-high"
                  type="text"
                  inputMode="decimal"
                  value={createRangeHigh}
                  disabled={isSubmitting}
                  onChange={(e) => {
                    setCreateRangeHigh(e.target.value);
                    setCreateLockConfirmOpen(false);
                  }}
                  placeholder="Optional"
                  className="mt-1.5 min-h-[44px] w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 font-mono text-sm text-neutral-950 tabular-nums focus-visible:outline-2 focus-visible:outline-amber-500 dark:border-neutral-700 dark:bg-neutral-900 dark:text-white"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="create-economic-bias"
                  className="block text-xs font-semibold text-neutral-800 dark:text-neutral-200"
                >
                  Economic Bias
                </label>
                <select
                  id="create-economic-bias"
                  value={createEconomicBias}
                  disabled={isSubmitting}
                  onChange={(e) =>
                    setCreateEconomicBias(e.target.value as ForecastEconomicBias)
                  }
                  className="mt-1.5 min-h-[44px] w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm text-neutral-950 focus-visible:outline-2 focus-visible:outline-amber-500 dark:border-neutral-700 dark:bg-neutral-900 dark:text-white"
                >
                  <option value="unspecified">Unspecified</option>
                  <option value="above_consensus">Above Consensus</option>
                  <option value="inline">In-Line with Consensus</option>
                  <option value="below_consensus">Below Consensus</option>
                </select>
              </div>

              <div>
                <label
                  htmlFor="create-usd-direction"
                  className="block text-xs font-semibold text-neutral-800 dark:text-neutral-200"
                >
                  USD Direction
                </label>
                <select
                  id="create-usd-direction"
                  value={createUsdDirection}
                  disabled={isSubmitting}
                  onChange={(e) =>
                    setCreateUsdDirection(e.target.value as UsdDirectionPrediction)
                  }
                  className="mt-1.5 min-h-[44px] w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm text-neutral-950 focus-visible:outline-2 focus-visible:outline-amber-500 dark:border-neutral-700 dark:bg-neutral-900 dark:text-white"
                >
                  <option value="neutral">Neutral USD</option>
                  <option value="bullish">Bullish USD</option>
                  <option value="bearish">Bearish USD</option>
                </select>
              </div>
            </div>

            <div>
              <label
                htmlFor="create-pair-scope"
                className="block text-xs font-semibold text-neutral-800 dark:text-neutral-200"
              >
                USD Pair Scope
              </label>
              <input
                id="create-pair-scope"
                type="text"
                maxLength={MAX_USD_PAIR_SCOPE_LENGTH}
                value={createPairScope}
                disabled={isSubmitting}
                onChange={(e) => setCreatePairScope(e.target.value)}
                placeholder="DXY, EURUSD, USDJPY"
                className="mt-1.5 min-h-[44px] w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 font-mono text-sm text-neutral-950 focus-visible:outline-2 focus-visible:outline-amber-500 dark:border-neutral-700 dark:bg-neutral-900 dark:text-white"
              />
            </div>

            <div>
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="create-confidence-note"
                  className="block text-xs font-semibold text-neutral-800 dark:text-neutral-200"
                >
                  Confidence &amp; Rationale Note (Optional)
                </label>
                <span className="font-mono text-[11px] text-neutral-500 tabular-nums dark:text-neutral-400">
                  {createConfidenceNote.trim().length} / {MAX_CONFIDENCE_NOTE_LENGTH}
                </span>
              </div>
              <textarea
                id="create-confidence-note"
                rows={3}
                maxLength={MAX_CONFIDENCE_NOTE_LENGTH}
                value={createConfidenceNote}
                disabled={isSubmitting}
                onChange={(e) => setCreateConfidenceNote(e.target.value)}
                placeholder="Key drivers, dispersion triggers, or invalidation notes..."
                className="mt-1.5 w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm text-neutral-950 focus-visible:outline-2 focus-visible:outline-amber-500 dark:border-neutral-700 dark:bg-neutral-900 dark:text-white"
              />
            </div>

            {createSubmitted && !createValidation.ok && (
              <p
                role="alert"
                className="break-words rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-xs text-rose-900 dark:border-rose-800 dark:bg-rose-950/30 dark:text-rose-200"
              >
                {createValidation.message}
              </p>
            )}

            <div className="space-y-2.5 pt-1">
              <button
                type="submit"
                disabled={isSubmitting}
                aria-busy={isSubmitting}
                className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg bg-neutral-950 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-neutral-800 focus-visible:outline-2 focus-visible:outline-amber-500 disabled:cursor-not-allowed disabled:opacity-60 dark:bg-white dark:text-neutral-950 dark:hover:bg-neutral-200"
              >
                <span>{isSubmitting ? 'Saving...' : 'Save Forecast Draft'}</span>
              </button>

              {!createLockConfirmOpen ? (
                <button
                  type="button"
                  disabled={
                    isSubmitting ||
                    !createValidation.ok ||
                    !createValidation.canLockDirectly
                  }
                  onClick={() => {
                    setCreateSubmitted(true);
                    if (createValidation.ok && createValidation.canLockDirectly) {
                      setCreateLockConfirmOpen(true);
                      setFeedback({ kind: 'idle' });
                    }
                  }}
                  className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg border border-amber-500 bg-amber-50 px-4 py-2.5 text-sm font-semibold text-neutral-950 transition-colors hover:bg-amber-100 focus-visible:outline-2 focus-visible:outline-amber-500 disabled:cursor-not-allowed disabled:opacity-45 dark:border-amber-500/70 dark:bg-amber-500/15 dark:text-amber-300 dark:hover:bg-amber-500/25"
                >
                  <Lock className="h-4 w-4 shrink-0" />
                  <span>Create &amp; Lock Pre-Release</span>
                </button>
              ) : (
                <div className="space-y-2.5 rounded-lg border border-neutral-900 bg-neutral-950 p-3.5 text-white dark:border-amber-500/70">
                  <p className="text-xs font-semibold text-amber-300">
                    Confirm Irreversible Pre-Release Lock
                  </p>
                  <p className="break-words text-[11px] leading-relaxed text-neutral-300">
                    Locking links to {createReleaseId} with a permanent server timestamp. Locked forecasts cannot be edited or deleted.
                  </p>
                  {(!createValidation.ok || !createValidation.canLockDirectly) && (
                    <p
                      role="alert"
                      className="break-words rounded border border-rose-400/60 bg-rose-950/60 px-2.5 py-2 text-[11px] leading-relaxed text-rose-200"
                    >
                      {createValidation.ok
                        ? (createValidation.lockWindowMessage ??
                          'Pre-release lock window has expired. Permanent locking is no longer permitted.')
                        : createValidation.message}
                    </p>
                  )}
                  <div className="flex flex-col gap-2 sm:flex-row">
                    <button
                      type="button"
                      disabled={
                        isSubmitting ||
                        !createValidation.ok ||
                        !createValidation.canLockDirectly
                      }
                      aria-busy={isSubmitting}
                      onClick={() => void handleConfirmCreateLocked()}
                      className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded-lg bg-amber-500 px-3 py-2 text-xs font-bold text-neutral-950 transition-colors hover:bg-amber-400 focus-visible:outline-2 focus-visible:outline-amber-500 disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      <Lock className="h-3.5 w-3.5 shrink-0" />
                      <span>{isSubmitting ? 'Locking...' : 'Confirm Permanent Lock'}</span>
                    </button>
                    <button
                      type="button"
                      disabled={isSubmitting}
                      onClick={() => setCreateLockConfirmOpen(false)}
                      className="inline-flex min-h-[44px] items-center justify-center rounded-lg border border-neutral-600 px-3 py-2 text-xs font-medium text-neutral-200 hover:bg-neutral-800 focus-visible:outline-2 focus-visible:outline-amber-500 disabled:opacity-60"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}
            </div>
          </form>
        </section>

        {/* Right Column: Saved Forecasts Directory (Editable Drafts + Locked Pre-Release Forecasts) */}
        <section
          aria-label="Saved Forecasts Ledger"
          className="min-w-0 space-y-6 lg:col-span-7"
        >
          {/* Filter Header */}
          <div className="flex flex-col justify-between gap-3 rounded-xl border border-neutral-200 bg-white p-4 sm:flex-row sm:items-center dark:border-neutral-800 dark:bg-neutral-950">
            <div>
              <h3 className="font-display text-base font-bold text-neutral-950 dark:text-white">
                Your Forecasts
              </h3>
              <p className="text-xs text-neutral-500 dark:text-neutral-400">
                Separated cleanly between editable drafts and immutable locked records.
              </p>
            </div>

            <div className="w-full sm:w-64">
              <label htmlFor="filter-forecasts-indicator" className="sr-only">
                Filter forecasts by indicator
              </label>
              <select
                id="filter-forecasts-indicator"
                value={indicatorFilter}
                onChange={(e) => setIndicatorFilter(e.target.value)}
                className="min-h-[44px] w-full min-w-0 rounded-lg border border-neutral-300 bg-white px-3 py-2 text-xs text-neutral-950 focus-visible:outline-2 focus-visible:outline-amber-500 dark:border-neutral-700 dark:bg-neutral-900 dark:text-white"
              >
                <option value="all">All USD Indicators ({allForecasts.length})</option>
                {USD_INDICATOR_REGISTRY.map((ind) => (
                  <option key={ind.id} value={ind.id}>
                    {ind.code} — {ind.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Loading State */}
          {forecastsState.status === 'loading' && (
            <div
              role="status"
              aria-label="Loading forecasts"
              className="space-y-3 rounded-xl border border-neutral-200 bg-white p-6 dark:border-neutral-800 dark:bg-neutral-950"
            >
              <p className="font-mono text-xs font-semibold text-amber-700 dark:text-amber-400">
                Loading your pre-release forecasts from Firestore...
              </p>
              <div className="h-16 animate-pulse rounded-lg bg-neutral-100 dark:bg-neutral-900" />
              <div className="h-16 animate-pulse rounded-lg bg-neutral-100 dark:bg-neutral-900" />
            </div>
          )}

          {/* Error / Offline State */}
          {forecastsState.status === 'error' && (
            <div
              role="alert"
              className="rounded-xl border border-rose-300 bg-rose-50 p-6 text-sm text-rose-950 dark:border-rose-800 dark:bg-rose-950/30 dark:text-rose-100"
            >
              <div className="flex items-start gap-3">
                {forecastsState.reason === 'firestore_unavailable' ? (
                  <WifiOff className="mt-0.5 h-5 w-5 shrink-0 text-rose-700 dark:text-rose-400" />
                ) : (
                  <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-rose-700 dark:text-rose-400" />
                )}
                <div className="min-w-0 flex-1 space-y-2">
                  <p className="font-semibold">
                    {forecastsState.reason === 'firestore_unavailable'
                      ? 'Offline or Firestore unreachable'
                      : forecastsState.reason === 'permission_denied'
                        ? 'Firestore permission denied'
                        : 'Unable to load your forecasts'}
                  </p>
                  <p className="break-words text-xs leading-relaxed text-rose-900 dark:text-rose-200">
                    {forecastsState.message}
                  </p>
                  <button
                    type="button"
                    onClick={() => void loadWorkspaceData({ forceRefreshReleases: true })}
                    className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg border border-rose-400 bg-white px-4 py-2 text-xs font-semibold text-rose-900 hover:bg-rose-100 focus-visible:outline-2 focus-visible:outline-amber-500 dark:border-rose-700 dark:bg-neutral-900 dark:text-rose-200 dark:hover:bg-rose-950"
                  >
                    <RefreshCw className="h-3.5 w-3.5 shrink-0" />
                    <span>Retry Load</span>
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Empty State */}
          {forecastsState.status === 'empty' && (
            <div className="rounded-xl border border-neutral-200 bg-white p-6 text-center dark:border-neutral-800 dark:bg-neutral-950">
              <p className="font-display text-base font-semibold text-neutral-950 dark:text-white">
                No pre-release forecasts saved yet
              </p>
              <p className="mx-auto mt-1.5 max-w-md text-xs leading-relaxed text-neutral-600 dark:text-neutral-300">
                Use the Create Forecast form to save an editable draft or lock a prediction against an upcoming scheduled USD economic release.
              </p>
            </div>
          )}

          {/* Populated Draft & Locked Sections */}
          {forecastsState.status === 'ready' && (
            <>
              {/* EDITABLE DRAFTS SECTION */}
              <section
                aria-label="Editable Forecast Drafts"
                className="rounded-xl border border-neutral-200 bg-white dark:border-neutral-800 dark:bg-neutral-950"
              >
                <div className="flex items-center justify-between gap-2 border-b border-neutral-200 px-5 py-3.5 dark:border-neutral-800">
                  <h4 className="font-display text-sm font-bold tracking-wide text-neutral-950 uppercase dark:text-white">
                    Editable Drafts
                  </h4>
                  <span className="font-mono text-xs font-semibold text-neutral-600 tabular-nums dark:text-neutral-400">
                    {draftForecasts.length} draft{draftForecasts.length === 1 ? '' : 's'}
                  </span>
                </div>

                {draftForecasts.length === 0 ? (
                  <p className="px-5 py-5 text-xs text-neutral-500 dark:text-neutral-400">
                    No editable drafts match the current filter.
                  </p>
                ) : (
                  <div className="divide-y divide-neutral-200 dark:divide-neutral-800">
                    {draftForecasts.map((forecast) => {
                      const indicatorDef = INDICATOR_BY_ID.get(forecast.indicatorId);
                      const isEditing = editingForecastId === forecast.id;
                      const isConfirmingLock = confirmLockForecastId === forecast.id;
                      const isConfirmingDelete = confirmDeleteForecastId === forecast.id;

                      const linkedRelease = forecast.releaseId
                        ? releaseById.get(forecast.releaseId) ?? null
                        : null;
                      const linkedReleaseSnapshot = linkedRelease
                        ? toScheduledReleaseWindowSnapshot(linkedRelease)
                        : null;

                      const lockWindowCheck =
                        forecast.releaseId && linkedReleaseSnapshot
                          ? validatePreReleaseLockWindow(
                              {
                                indicatorId: forecast.indicatorId,
                                referencePeriod: forecast.referencePeriod,
                                releaseId: forecast.releaseId,
                              },
                              linkedReleaseSnapshot,
                              nowMs,
                            )
                          : null;

                      const eligibleForDraft = eligibleScheduledReleases.filter(
                        (r) =>
                          r.indicatorId === forecast.indicatorId &&
                          r.referencePeriod === forecast.referencePeriod,
                      );

                      const chosenLinkId =
                        linkReleaseChoiceByForecastId[forecast.id] ??
                        eligibleForDraft[0]?.id ??
                        '';

                      const updatedLabels = formatDualTimezoneLabel(
                        timestampToMillis(forecast.updatedAt),
                      );

                      const isDraftLockWindowOpen = Boolean(
                        forecast.releaseId && lockWindowCheck?.ok,
                      );

                      return (
                        <article
                          key={forecast.id}
                          aria-label={`Draft forecast ${forecast.id}`}
                          className="min-w-0 space-y-4 p-5"
                        >
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-mono text-sm font-bold text-neutral-950 dark:text-white">
                                  {indicatorDef?.code ?? forecast.indicatorId}
                                </span>
                                <span className="text-xs text-neutral-500 dark:text-neutral-400">
                                  ·
                                </span>
                                <span className="font-mono text-sm font-semibold text-neutral-800 tabular-nums dark:text-neutral-200">
                                  {forecast.referencePeriod}
                                </span>
                              </div>
                              <p className="mt-0.5 break-words text-xs text-neutral-500 dark:text-neutral-400">
                                {indicatorDef?.name ?? forecast.indicatorId} ·{' '}
                                {indicatorDef?.unitLabel ?? 'Macro Unit'}
                              </p>
                            </div>

                            <span className="font-mono text-[11px] font-semibold tracking-wider text-neutral-700 uppercase dark:text-neutral-300">
                              Draft · Editable
                            </span>
                          </div>

                          {/* Metrics Row */}
                          <div className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-4">
                            <div className="min-w-0">
                              <p className="text-neutral-500 dark:text-neutral-400">
                                Forecast Value
                              </p>
                              <p className="mt-0.5 font-mono text-sm font-bold text-neutral-950 tabular-nums dark:text-white">
                                {formatNumericDisplay(forecast.forecastValue)}
                              </p>
                            </div>
                            <div className="min-w-0">
                              <p className="text-neutral-500 dark:text-neutral-400">
                                Range
                              </p>
                              <p className="mt-0.5 font-mono text-sm font-semibold text-neutral-900 tabular-nums dark:text-neutral-100">
                                {forecast.forecastRangeLow !== null &&
                                forecast.forecastRangeHigh !== null
                                  ? `${formatNumericDisplay(forecast.forecastRangeLow)} to ${formatNumericDisplay(forecast.forecastRangeHigh)}`
                                  : '—'}
                              </p>
                            </div>
                            <div className="min-w-0">
                              <p className="text-neutral-500 dark:text-neutral-400">
                                Economic Bias
                              </p>
                              <p className="mt-0.5 font-medium text-neutral-900 dark:text-neutral-100">
                                {ECONOMIC_BIAS_LABELS[forecast.economicBias]}
                              </p>
                            </div>
                            <div className="min-w-0">
                              <p className="text-neutral-500 dark:text-neutral-400">
                                USD Direction
                              </p>
                              <p className="mt-0.5 break-words font-medium text-neutral-900 dark:text-neutral-100">
                                {USD_DIRECTION_LABELS[forecast.usdDirectionPrediction]}{' '}
                                <span className="font-mono text-[11px] text-neutral-500 dark:text-neutral-400">
                                  ({forecast.usdPairScope})
                                </span>
                              </p>
                            </div>
                          </div>

                          {forecast.confidenceNote && (
                            <p className="break-words text-xs leading-relaxed text-neutral-700 dark:text-neutral-300">
                              <span className="font-semibold text-neutral-900 dark:text-neutral-100">
                                Note:{' '}
                              </span>
                              {forecast.confidenceNote}
                            </p>
                          )}

                          {/* Release Link Status */}
                          <div className="min-w-0 border-t border-neutral-100 pt-3 text-xs dark:border-neutral-800/80">
                            {forecast.releaseId ? (
                              <div className="min-w-0 space-y-1">
                                <p className="break-words font-mono text-neutral-900 dark:text-neutral-100">
                                  Linked Release:{' '}
                                  <span className="font-semibold">
                                    {forecast.releaseId}
                                  </span>
                                </p>
                                {linkedReleaseSnapshot ? (
                                  <p className="break-words text-[11px] text-neutral-600 dark:text-neutral-400">
                                    Cutoff:{' '}
                                    {
                                      formatDualTimezoneLabel(
                                        linkedReleaseSnapshot.scheduledReleaseUtcMs,
                                      ).easternLabel
                                    }{' '}
                                    ·{' '}
                                    {lockWindowCheck?.ok
                                      ? 'Pre-release lock window open'
                                      : lockWindowCheck && !lockWindowCheck.ok
                                        ? lockWindowCheck.error.message
                                        : 'Locking unavailable'}
                                  </p>
                                ) : (
                                  <p className="break-words text-[11px] text-amber-700 dark:text-amber-400">
                                    {releasesState.status === 'error'
                                      ? 'Schedule unavailable offline; cannot verify lock deadline.'
                                      : 'Release details not currently loaded; refresh to verify lock window.'}
                                  </p>
                                )}
                              </div>
                            ) : (
                              <div className="min-w-0 space-y-2">
                                <p className="font-medium text-neutral-700 dark:text-neutral-300">
                                  Unlinked Draft — link an eligible scheduled release before locking
                                </p>
                                {eligibleForDraft.length > 0 ? (
                                  <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center">
                                    <select
                                      aria-label={`Select scheduled release for ${forecast.id}`}
                                      value={chosenLinkId}
                                      disabled={isSubmitting}
                                      onChange={(e) =>
                                        setLinkReleaseChoiceByForecastId((prev) => ({
                                          ...prev,
                                          [forecast.id]: e.target.value,
                                        }))
                                      }
                                      className="min-h-[44px] w-full min-w-0 flex-1 rounded-lg border border-neutral-300 bg-white px-3 py-2 font-mono text-xs text-neutral-950 focus-visible:outline-2 focus-visible:outline-amber-500 dark:border-neutral-700 dark:bg-neutral-900 dark:text-white"
                                    >
                                      {eligibleForDraft.map((rel) => {
                                        const sched = formatDualTimezoneLabel(
                                          timestampToMillis(rel.scheduledReleaseUtc),
                                        );
                                        return (
                                          <option key={rel.id} value={rel.id}>
                                            {rel.id} · Cutoff: {sched.easternLabel}
                                          </option>
                                        );
                                      })}
                                    </select>
                                    <button
                                      type="button"
                                      disabled={isSubmitting || !chosenLinkId}
                                      onClick={() =>
                                        void handleLinkScheduledRelease(
                                          forecast,
                                          chosenLinkId,
                                        )
                                      }
                                      className="inline-flex min-h-[44px] shrink-0 items-center justify-center gap-1.5 rounded-lg border border-neutral-300 bg-white px-3.5 py-2 text-xs font-semibold text-neutral-950 transition-colors hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-amber-500 disabled:opacity-50 dark:border-neutral-700 dark:bg-neutral-900 dark:text-white dark:hover:bg-neutral-800"
                                    >
                                      <Link2 className="h-3.5 w-3.5 shrink-0" />
                                      <span>Link Release</span>
                                    </button>
                                  </div>
                                ) : (
                                  <p className="break-words text-[11px] text-neutral-500 dark:text-neutral-400">
                                    {describeLockIneligibilityReason(
                                      forecast.indicatorId,
                                      forecast.referencePeriod,
                                      allReleases,
                                      nowMs,
                                    )}
                                  </p>
                                )}
                              </div>
                            )}
                          </div>

                          {/* Inline Draft Editor */}
                          {isEditing && editFormValues && (
                            <div
                              aria-label={`Edit draft ${forecast.id}`}
                              className="space-y-3 rounded-lg border border-neutral-300 bg-neutral-50 p-4 dark:border-neutral-700 dark:bg-neutral-900"
                            >
                              <p className="font-mono text-xs font-semibold text-neutral-900 dark:text-amber-300">
                                EDIT DRAFT PREDICTIONS
                              </p>

                              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                                <div>
                                  <label
                                    htmlFor={`edit-value-${forecast.id}`}
                                    className="block text-[11px] font-semibold text-neutral-700 dark:text-neutral-300"
                                  >
                                    Forecast Value
                                  </label>
                                  <input
                                    id={`edit-value-${forecast.id}`}
                                    type="text"
                                    inputMode="decimal"
                                    value={editFormValues.forecastValue}
                                    disabled={isSubmitting}
                                    onChange={(e) =>
                                      setEditFormValues((prev) =>
                                        prev
                                          ? { ...prev, forecastValue: e.target.value }
                                          : prev,
                                      )
                                    }
                                    className="mt-1 min-h-[44px] w-full rounded-lg border border-neutral-300 bg-white px-2.5 py-1.5 font-mono text-xs text-neutral-950 tabular-nums focus-visible:outline-2 focus-visible:outline-amber-500 dark:border-neutral-700 dark:bg-neutral-950 dark:text-white"
                                  />
                                </div>
                                <div>
                                  <label
                                    htmlFor={`edit-low-${forecast.id}`}
                                    className="block text-[11px] font-semibold text-neutral-700 dark:text-neutral-300"
                                  >
                                    Range Low
                                  </label>
                                  <input
                                    id={`edit-low-${forecast.id}`}
                                    type="text"
                                    inputMode="decimal"
                                    value={editFormValues.forecastRangeLow}
                                    disabled={isSubmitting}
                                    onChange={(e) =>
                                      setEditFormValues((prev) =>
                                        prev
                                          ? {
                                              ...prev,
                                              forecastRangeLow: e.target.value,
                                            }
                                          : prev,
                                      )
                                    }
                                    className="mt-1 min-h-[44px] w-full rounded-lg border border-neutral-300 bg-white px-2.5 py-1.5 font-mono text-xs text-neutral-950 tabular-nums focus-visible:outline-2 focus-visible:outline-amber-500 dark:border-neutral-700 dark:bg-neutral-950 dark:text-white"
                                  />
                                </div>
                                <div>
                                  <label
                                    htmlFor={`edit-high-${forecast.id}`}
                                    className="block text-[11px] font-semibold text-neutral-700 dark:text-neutral-300"
                                  >
                                    Range High
                                  </label>
                                  <input
                                    id={`edit-high-${forecast.id}`}
                                    type="text"
                                    inputMode="decimal"
                                    value={editFormValues.forecastRangeHigh}
                                    disabled={isSubmitting}
                                    onChange={(e) =>
                                      setEditFormValues((prev) =>
                                        prev
                                          ? {
                                              ...prev,
                                              forecastRangeHigh: e.target.value,
                                            }
                                          : prev,
                                      )
                                    }
                                    className="mt-1 min-h-[44px] w-full rounded-lg border border-neutral-300 bg-white px-2.5 py-1.5 font-mono text-xs text-neutral-950 tabular-nums focus-visible:outline-2 focus-visible:outline-amber-500 dark:border-neutral-700 dark:bg-neutral-950 dark:text-white"
                                  />
                                </div>
                              </div>

                              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                                <div>
                                  <label
                                    htmlFor={`edit-bias-${forecast.id}`}
                                    className="block text-[11px] font-semibold text-neutral-700 dark:text-neutral-300"
                                  >
                                    Economic Bias
                                  </label>
                                  <select
                                    id={`edit-bias-${forecast.id}`}
                                    value={editFormValues.economicBias}
                                    disabled={isSubmitting}
                                    onChange={(e) =>
                                      setEditFormValues((prev) =>
                                        prev
                                          ? {
                                              ...prev,
                                              economicBias: e.target
                                                .value as ForecastEconomicBias,
                                            }
                                          : prev,
                                      )
                                    }
                                    className="mt-1 min-h-[44px] w-full min-w-0 rounded-lg border border-neutral-300 bg-white px-2.5 py-1.5 text-xs text-neutral-950 focus-visible:outline-2 focus-visible:outline-amber-500 dark:border-neutral-700 dark:bg-neutral-950 dark:text-white"
                                  >
                                    <option value="unspecified">Unspecified</option>
                                    <option value="above_consensus">Above Consensus</option>
                                    <option value="inline">In-Line with Consensus</option>
                                    <option value="below_consensus">Below Consensus</option>
                                  </select>
                                </div>
                                <div>
                                  <label
                                    htmlFor={`edit-direction-${forecast.id}`}
                                    className="block text-[11px] font-semibold text-neutral-700 dark:text-neutral-300"
                                  >
                                    USD Direction
                                  </label>
                                  <select
                                    id={`edit-direction-${forecast.id}`}
                                    value={editFormValues.usdDirectionPrediction}
                                    disabled={isSubmitting}
                                    onChange={(e) =>
                                      setEditFormValues((prev) =>
                                        prev
                                          ? {
                                              ...prev,
                                              usdDirectionPrediction: e.target
                                                .value as UsdDirectionPrediction,
                                            }
                                          : prev,
                                      )
                                    }
                                    className="mt-1 min-h-[44px] w-full min-w-0 rounded-lg border border-neutral-300 bg-white px-2.5 py-1.5 text-xs text-neutral-950 focus-visible:outline-2 focus-visible:outline-amber-500 dark:border-neutral-700 dark:bg-neutral-950 dark:text-white"
                                  >
                                    <option value="neutral">Neutral USD</option>
                                    <option value="bullish">Bullish USD</option>
                                    <option value="bearish">Bearish USD</option>
                                  </select>
                                </div>
                                <div>
                                  <label
                                    htmlFor={`edit-scope-${forecast.id}`}
                                    className="block text-[11px] font-semibold text-neutral-700 dark:text-neutral-300"
                                  >
                                    Pair Scope
                                  </label>
                                  <input
                                    id={`edit-scope-${forecast.id}`}
                                    type="text"
                                    maxLength={MAX_USD_PAIR_SCOPE_LENGTH}
                                    value={editFormValues.usdPairScope}
                                    disabled={isSubmitting}
                                    onChange={(e) =>
                                      setEditFormValues((prev) =>
                                        prev
                                          ? { ...prev, usdPairScope: e.target.value }
                                          : prev,
                                      )
                                    }
                                    className="mt-1 min-h-[44px] w-full rounded-lg border border-neutral-300 bg-white px-2.5 py-1.5 font-mono text-xs text-neutral-950 focus-visible:outline-2 focus-visible:outline-amber-500 dark:border-neutral-700 dark:bg-neutral-950 dark:text-white"
                                  />
                                </div>
                              </div>

                              <div>
                                <label
                                  htmlFor={`edit-note-${forecast.id}`}
                                  className="block text-[11px] font-semibold text-neutral-700 dark:text-neutral-300"
                                >
                                  Confidence Note
                                </label>
                                <textarea
                                  id={`edit-note-${forecast.id}`}
                                  rows={2}
                                  maxLength={MAX_CONFIDENCE_NOTE_LENGTH}
                                  value={editFormValues.confidenceNote}
                                  disabled={isSubmitting}
                                  onChange={(e) =>
                                    setEditFormValues((prev) =>
                                      prev
                                        ? { ...prev, confidenceNote: e.target.value }
                                        : prev,
                                    )
                                  }
                                  className="mt-1 w-full rounded-lg border border-neutral-300 bg-white px-2.5 py-1.5 text-xs text-neutral-950 focus-visible:outline-2 focus-visible:outline-amber-500 dark:border-neutral-700 dark:bg-neutral-950 dark:text-white"
                                />
                              </div>

                              {editSubmitted && editingValidation && !editingValidation.ok && (
                                <p
                                  role="alert"
                                  className="break-words rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-xs text-rose-900 dark:border-rose-800 dark:bg-rose-950/30 dark:text-rose-200"
                                >
                                  {editingValidation.message}
                                </p>
                              )}

                              <div className="flex flex-wrap gap-2">
                                <button
                                  type="button"
                                  disabled={isSubmitting}
                                  aria-busy={isSubmitting}
                                  onClick={() => void handleSaveDraftEdit(forecast)}
                                  className="inline-flex min-h-[44px] items-center justify-center rounded-lg bg-neutral-950 px-4 py-2 text-xs font-semibold text-white hover:bg-neutral-800 focus-visible:outline-2 focus-visible:outline-amber-500 disabled:opacity-60 dark:bg-amber-500 dark:text-neutral-950 dark:hover:bg-amber-400"
                                >
                                  {isSubmitting ? 'Saving...' : 'Save Changes'}
                                </button>
                                <button
                                  type="button"
                                  disabled={isSubmitting}
                                  onClick={() => {
                                    setEditingForecastId(null);
                                    setEditFormValues(null);
                                    setEditSubmitted(false);
                                  }}
                                  className="inline-flex min-h-[44px] items-center justify-center rounded-lg border border-neutral-300 bg-white px-4 py-2 text-xs font-medium text-neutral-800 hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-amber-500 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-200 dark:hover:bg-neutral-800"
                                >
                                  Cancel Edit
                                </button>
                              </div>
                            </div>
                          )}

                          {/* Confirmation Box: Irreversible Lock */}
                          {isConfirmingLock && (
                            <div
                              role="region"
                              aria-label="Confirm permanent forecast lock"
                              className="space-y-2.5 rounded-lg border border-neutral-900 bg-neutral-950 p-3.5 text-white dark:border-amber-500/70"
                            >
                              <p className="text-xs font-semibold text-amber-300">
                                Permanent Pre-Release Lock Warning
                              </p>
                              <p className="break-words text-[11px] leading-relaxed text-neutral-300">
                                Locking {formatIndicatorDisplayLabel(forecast.indicatorId)} ({forecast.referencePeriod}) against its scheduled release is permanent and irreversible. Once locked, prediction fields and release links cannot be edited or deleted.
                              </p>
                              {!isDraftLockWindowOpen && (
                                <p
                                  role="alert"
                                  className="break-words rounded border border-rose-400/60 bg-rose-950/60 px-2.5 py-2 text-[11px] leading-relaxed text-rose-200"
                                >
                                  {lockWindowCheck && !lockWindowCheck.ok
                                    ? lockWindowCheck.error.message
                                    : releasesState.status === 'error'
                                      ? 'Economic release schedule is unavailable; pre-release lock window cannot be confirmed.'
                                      : 'Pre-release lock window has expired. Locking is no longer permitted.'}
                                </p>
                              )}
                              <div className="flex flex-wrap gap-2">
                                <button
                                  type="button"
                                  disabled={isSubmitting || !isDraftLockWindowOpen}
                                  aria-busy={isSubmitting}
                                  onClick={() => void handleConfirmLockDraft(forecast)}
                                  className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg bg-amber-500 px-4 py-2 text-xs font-bold text-neutral-950 hover:bg-amber-400 focus-visible:outline-2 focus-visible:outline-amber-500 disabled:cursor-not-allowed disabled:opacity-45"
                                >
                                  <Lock className="h-3.5 w-3.5 shrink-0" />
                                  <span>
                                    {isSubmitting ? 'Locking...' : 'Confirm Permanent Lock'}
                                  </span>
                                </button>
                                <button
                                  type="button"
                                  disabled={isSubmitting}
                                  onClick={() => setConfirmLockForecastId(null)}
                                  className="inline-flex min-h-[44px] items-center justify-center rounded-lg border border-neutral-600 px-3 py-2 text-xs font-medium text-neutral-200 hover:bg-neutral-800 focus-visible:outline-2 focus-visible:outline-amber-500 disabled:opacity-60"
                                >
                                  Cancel Lock
                                </button>
                              </div>
                            </div>
                          )}

                          {/* Confirmation Box: Delete Draft */}
                          {isConfirmingDelete && (
                            <div
                              role="region"
                              aria-label="Confirm draft deletion"
                              className="space-y-2.5 rounded-lg border border-rose-300 bg-rose-50 p-3.5 dark:border-rose-800 dark:bg-rose-950/30"
                            >
                              <p className="text-xs font-semibold text-rose-950 dark:text-rose-200">
                                Delete this editable draft permanently?
                              </p>
                              <div className="flex flex-wrap gap-2">
                                <button
                                  type="button"
                                  disabled={isSubmitting}
                                  aria-busy={isSubmitting}
                                  onClick={() => void handleConfirmDeleteDraft(forecast)}
                                  className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg bg-rose-700 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-800 focus-visible:outline-2 focus-visible:outline-rose-500 disabled:opacity-60"
                                >
                                  <Trash2 className="h-3.5 w-3.5 shrink-0" />
                                  <span>
                                    {isSubmitting ? 'Deleting...' : 'Confirm Delete'}
                                  </span>
                                </button>
                                <button
                                  type="button"
                                  disabled={isSubmitting}
                                  onClick={() => setConfirmDeleteForecastId(null)}
                                  className="inline-flex min-h-[44px] items-center justify-center rounded-lg border border-neutral-300 bg-white px-3 py-2 text-xs font-medium text-neutral-800 hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-amber-500 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-200 dark:hover:bg-neutral-800"
                                >
                                  Cancel Delete
                                </button>
                              </div>
                            </div>
                          )}

                          {/* Draft Card Actions Footer */}
                          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-neutral-100 pt-3 dark:border-neutral-800/80">
                            <p className="min-w-0 break-words font-mono text-[11px] text-neutral-500 tabular-nums dark:text-neutral-400">
                              Updated: {updatedLabels.easternLabel}
                            </p>

                            <div className="flex flex-wrap items-center gap-2">
                              {!isEditing && (
                                <button
                                  type="button"
                                  disabled={isSubmitting}
                                  onClick={() => beginEditDraft(forecast)}
                                  className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg border border-neutral-300 bg-white px-3 py-2 text-xs font-medium text-neutral-900 hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-amber-500 disabled:opacity-50 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100 dark:hover:bg-neutral-800"
                                >
                                  <Edit3 className="h-3.5 w-3.5 shrink-0" />
                                  <span>Edit Draft</span>
                                </button>
                              )}

                              <button
                                type="button"
                                disabled={isSubmitting || !isDraftLockWindowOpen}
                                onClick={() => {
                                  setConfirmDeleteForecastId(null);
                                  setConfirmLockForecastId(forecast.id);
                                }}
                                className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg bg-amber-500 px-3.5 py-2 text-xs font-bold text-neutral-950 transition-colors hover:bg-amber-400 focus-visible:outline-2 focus-visible:outline-amber-500 disabled:cursor-not-allowed disabled:opacity-40"
                              >
                                <Lock className="h-3.5 w-3.5 shrink-0" />
                                <span>Lock Forecast</span>
                              </button>

                              <button
                                type="button"
                                disabled={isSubmitting}
                                onClick={() => {
                                  setConfirmLockForecastId(null);
                                  setConfirmDeleteForecastId(forecast.id);
                                }}
                                className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg border border-rose-300 bg-white px-3 py-2 text-xs font-medium text-rose-800 hover:bg-rose-50 focus-visible:outline-2 focus-visible:outline-rose-500 disabled:opacity-50 dark:border-rose-800 dark:bg-neutral-900 dark:text-rose-300 dark:hover:bg-rose-950/40"
                              >
                                <Trash2 className="h-3.5 w-3.5 shrink-0" />
                                <span>Delete Draft</span>
                              </button>
                            </div>
                          </div>
                        </article>
                      );
                    })}
                  </div>
                )}
              </section>

              {/* LOCKED FORECASTS SECTION */}
              <section
                aria-label="Locked Pre-Release Forecasts"
                className="rounded-xl border border-neutral-200 bg-white dark:border-neutral-800 dark:bg-neutral-950"
              >
                <div className="flex items-center justify-between gap-2 border-b border-neutral-200 px-5 py-3.5 dark:border-neutral-800">
                  <div className="flex items-center gap-2">
                    <Lock className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
                    <h4 className="font-display text-sm font-bold tracking-wide text-neutral-950 uppercase dark:text-white">
                      Locked Forecasts (Immutable)
                    </h4>
                  </div>
                  <span className="font-mono text-xs font-semibold text-amber-700 tabular-nums dark:text-amber-400">
                    {lockedForecasts.length} locked
                  </span>
                </div>

                {lockedForecasts.length === 0 ? (
                  <p className="px-5 py-5 text-xs text-neutral-500 dark:text-neutral-400">
                    No permanently locked pre-release forecasts yet.
                  </p>
                ) : (
                  <div className="divide-y divide-neutral-200 dark:divide-neutral-800">
                    {lockedForecasts.map((forecast) => {
                      const indicatorDef = INDICATOR_BY_ID.get(forecast.indicatorId);
                      const lockedLabels = formatDualTimezoneLabel(
                        timestampToMillis(forecast.lockedAt),
                      );
                      const linkedRelease = forecast.releaseId
                        ? releaseById.get(forecast.releaseId) ?? null
                        : null;
                      const releaseScheduleLabels = linkedRelease
                        ? formatDualTimezoneLabel(
                            timestampToMillis(linkedRelease.scheduledReleaseUtc),
                          )
                        : null;

                      return (
                        <article
                          key={forecast.id}
                          aria-label={`Locked forecast ${forecast.id}`}
                          className="min-w-0 space-y-3 p-5"
                        >
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-mono text-sm font-bold text-neutral-950 dark:text-white">
                                  {indicatorDef?.code ?? forecast.indicatorId}
                                </span>
                                <span className="text-xs text-neutral-500 dark:text-neutral-400">
                                  ·
                                </span>
                                <span className="font-mono text-sm font-semibold text-neutral-800 tabular-nums dark:text-neutral-200">
                                  {forecast.referencePeriod}
                                </span>
                              </div>
                              <p className="mt-0.5 break-words text-xs text-neutral-500 dark:text-neutral-400">
                                {indicatorDef?.name ?? forecast.indicatorId} ·{' '}
                                {indicatorDef?.unitLabel ?? 'Macro Unit'}
                              </p>
                            </div>

                            <span className="inline-flex items-center gap-1 font-mono text-[11px] font-bold tracking-wider text-amber-700 uppercase dark:text-amber-400">
                              <Lock className="h-3.5 w-3.5 shrink-0" />
                              <span>Locked · Immutable</span>
                            </span>
                          </div>

                          <div className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-4">
                            <div className="min-w-0">
                              <p className="text-neutral-500 dark:text-neutral-400">
                                Forecast Value
                              </p>
                              <p className="mt-0.5 font-mono text-sm font-bold text-neutral-950 tabular-nums dark:text-white">
                                {formatNumericDisplay(forecast.forecastValue)}
                              </p>
                            </div>
                            <div className="min-w-0">
                              <p className="text-neutral-500 dark:text-neutral-400">
                                Range
                              </p>
                              <p className="mt-0.5 font-mono text-sm font-semibold text-neutral-900 tabular-nums dark:text-neutral-100">
                                {forecast.forecastRangeLow !== null &&
                                forecast.forecastRangeHigh !== null
                                  ? `${formatNumericDisplay(forecast.forecastRangeLow)} to ${formatNumericDisplay(forecast.forecastRangeHigh)}`
                                  : '—'}
                              </p>
                            </div>
                            <div className="min-w-0">
                              <p className="text-neutral-500 dark:text-neutral-400">
                                Economic Bias
                              </p>
                              <p className="mt-0.5 font-medium text-neutral-900 dark:text-neutral-100">
                                {ECONOMIC_BIAS_LABELS[forecast.economicBias]}
                              </p>
                            </div>
                            <div className="min-w-0">
                              <p className="text-neutral-500 dark:text-neutral-400">
                                USD Direction
                              </p>
                              <p className="mt-0.5 break-words font-medium text-neutral-900 dark:text-neutral-100">
                                {USD_DIRECTION_LABELS[forecast.usdDirectionPrediction]}{' '}
                                <span className="font-mono text-[11px] text-neutral-500 dark:text-neutral-400">
                                  ({forecast.usdPairScope})
                                </span>
                              </p>
                            </div>
                          </div>

                          {forecast.confidenceNote && (
                            <p className="break-words text-xs leading-relaxed text-neutral-700 dark:text-neutral-300">
                              <span className="font-semibold text-neutral-900 dark:text-neutral-100">
                                Note:{' '}
                              </span>
                              {forecast.confidenceNote}
                            </p>
                          )}

                          <div className="min-w-0 space-y-1 border-t border-neutral-100 pt-3 font-mono text-[11px] text-neutral-600 tabular-nums dark:border-neutral-800/80 dark:text-neutral-400">
                            <p className="break-words">
                              Linked Release: {forecast.releaseId ?? '—'}
                              {releaseScheduleLabels
                                ? ` · Scheduled: ${releaseScheduleLabels.easternLabel}`
                                : ''}
                            </p>
                            <p className="break-words">
                              Locked At: {lockedLabels.easternLabel} · UTC:{' '}
                              {lockedLabels.utcIso}
                            </p>
                          </div>

                          {(() => {
                            const matchingRelease =
                              linkedRelease ??
                              allReleases.find(
                                (rel) =>
                                  rel.indicatorId === forecast.indicatorId &&
                                  rel.referencePeriod ===
                                    forecast.referencePeriod &&
                                  (rel.releaseStatus === 'released' ||
                                    rel.releaseStatus === 'revised') &&
                                  rel.actualValue !== null,
                              ) ??
                              null;

                            const isReleased =
                              matchingRelease !== null &&
                              (matchingRelease.releaseStatus === 'released' ||
                                matchingRelease.releaseStatus === 'revised') &&
                              matchingRelease.actualValue !== null;

                            const personalForForecast: EvaluationRecordDoc[] =
                              personalEvaluationsState.status === 'ready'
                                ? personalEvaluationsState.data.filter(
                                    (e) => e.forecastId === forecast.id,
                                  )
                                : [];

                            const verifiedForForecast: EvaluationRecordDoc[] =
                              verifiedOutcomesState.status === 'ready'
                                ? verifiedOutcomesState.data.filter(
                                    (e) => e.forecastId === forecast.id,
                                  )
                                : [];

                            const hasCurrentRevPersonal =
                              isReleased &&
                              personalForForecast.some((e) => {
                                const parsed = parseRevisionAwareEvaluationId(
                                  e.id,
                                );
                                return (
                                  parsed !== null &&
                                  parsed.forecastId === e.forecastId &&
                                  parsed.horizon === e.evaluationHorizon &&
                                  parsed.revisionNumber ===
                                    matchingRelease.revisionNumber
                                );
                              });

                            return (
                              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-neutral-100 pt-3 text-xs dark:border-neutral-800/80">
                                <div className="min-w-0 space-y-0.5 text-[11px] text-neutral-600 dark:text-neutral-400">
                                  <p>
                                    Personal Evaluations:{' '}
                                    <span className="font-mono font-semibold text-neutral-900 dark:text-neutral-100">
                                      {personalForForecast.length}
                                    </span>{' '}
                                    · Admin Verified:{' '}
                                    <span className="font-mono font-semibold text-neutral-900 dark:text-neutral-100">
                                      {verifiedForForecast.length}
                                    </span>
                                  </p>
                                  {isReleased &&
                                    matchingRelease.actualValue !== null &&
                                    !hasCurrentRevPersonal && (
                                    <p className="font-mono text-amber-700 dark:text-amber-400">
                                      Release rev #{matchingRelease.revisionNumber}{' '}
                                      published ({String(normalizeNumericZero(matchingRelease.actualValue))}{' '}
                                      {matchingRelease.unitLabel}) — ready for evaluation
                                    </p>
                                  )}
                                </div>

                                {isReleased && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setEvaluateTargetForecastId(forecast.id);
                                      setWorkspaceTab('evaluate');
                                    }}
                                    className="inline-flex min-h-[44px] shrink-0 items-center justify-center rounded-lg border border-amber-500 bg-amber-50 px-3.5 py-2 text-xs font-semibold text-neutral-950 transition-colors hover:bg-amber-100 focus-visible:outline-2 focus-visible:outline-amber-500 dark:border-amber-500/70 dark:bg-amber-950/30 dark:text-amber-200 dark:hover:bg-amber-950/50"
                                  >
                                    Evaluate Forecast
                                  </button>
                                )}
                              </div>
                            );
                          })()}
                        </article>
                      );
                    })}
                  </div>
                )}
              </section>
            </>
          )}
        </section>
      </div>
      )}
    </div>
  );
}
