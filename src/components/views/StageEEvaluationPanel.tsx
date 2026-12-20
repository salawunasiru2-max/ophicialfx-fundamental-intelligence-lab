import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardCheck,
  RefreshCw,
  ShieldAlert,
} from 'lucide-react';
import type { Timestamp } from 'firebase/firestore';
import { USD_INDICATOR_REGISTRY } from '../../data/usdIndicatorRegistry';
import { normalizeNumericZero } from '../../services/adminReleasePayloadBuilder';
import {
  buildEvaluationRecordCreatePayload,
  type EvaluationForecastInput,
  type EvaluationReleaseInput,
  type EvaluationSnapshotInput,
} from '../../services/evaluationPayloadBuilder';
import { preserveNullableNumber } from '../../services/firestoreMacroReadService';
import type {
  EvaluatePersonalForecastInput,
  EvaluateVerifiedOutcomeInput,
  EvaluationMutationResult,
} from '../../services/forecastEvaluationService';
import {
  DEFAULT_POINT_FORECAST_TOLERANCE,
  DEFAULT_USD_NEUTRAL_DEADBAND_PCT,
  parseRevisionAwareEvaluationId,
  resolveUsdPairQuoteConvention,
  USD_NEUTRAL_DEADBAND_RATIONALE,
  USD_REACTION_HORIZONS,
  type UsdPairQuoteConvention,
} from '../../services/forecastScoringEngine';
import { formatUtcMsToEasternReleaseTime } from '../../services/releaseTimezoneService';
import type {
  EconomicReleaseDoc,
  EvaluationOutcome,
  EvaluationRecordDoc,
  MarketSnapshotDoc,
  PreReleaseForecastDoc,
  UsdIndicatorDefinition,
  UsdReactionHorizon,
} from '../../types/macro';

export type EvaluationListState =
  | { status: 'idle' }
  | { status: 'loading' }
  | {
      status: 'ready';
      data: EvaluationRecordDoc[];
      fetchedAtIso: string;
      excludedMalformedCount?: number;
      excludedMalformedIds?: string[];
    }
  | {
      status: 'empty';
      data: [];
      fetchedAtIso: string;
      excludedMalformedCount?: number;
      excludedMalformedIds?: string[];
    }
  | { status: 'error'; message: string };

const INDICATOR_BY_ID = new Map<string, UsdIndicatorDefinition>(
  USD_INDICATOR_REGISTRY.map((entry) => [entry.id, entry]),
);

const STRICT_NON_NEGATIVE_NUMBER = /^(?:\d+\.?\d*|\.\d+)$/;

function timestampToMillis(ts: Timestamp | null | undefined): number | null {
  if (!ts) {
    return null;
  }
  if (typeof ts.toMillis === 'function') {
    const ms = ts.toMillis();
    return Number.isFinite(ms) ? ms : null;
  }
  if (
    typeof ts === 'object' &&
    'seconds' in ts &&
    typeof ts.seconds === 'number'
  ) {
    const nanos =
      'nanoseconds' in ts && typeof ts.nanoseconds === 'number'
        ? ts.nanoseconds
        : 0;
    const ms = ts.seconds * 1000 + Math.floor(nanos / 1_000_000);
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

function formatOutcomeBadgeText(outcome: EvaluationOutcome): string {
  if (outcome === 'correct') {
    return 'Correct';
  }
  if (outcome === 'incorrect') {
    return 'Incorrect';
  }
  if (outcome === 'pending') {
    return 'Pending';
  }
  return 'Inconclusive';
}

function getOutcomeTextClass(outcome: EvaluationOutcome): string {
  if (outcome === 'correct') {
    return 'text-emerald-700 dark:text-emerald-400';
  }
  if (outcome === 'incorrect') {
    return 'text-rose-700 dark:text-rose-400';
  }
  if (outcome === 'pending') {
    return 'text-amber-700 dark:text-amber-400';
  }
  return 'text-neutral-600 dark:text-neutral-400';
}

function formatNullableMetric(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return 'N/A';
  }
  return String(normalizeNumericZero(value));
}

function formatVerificationTierLabel(tier: string): string {
  return tier === 'admin_verified' ? 'Admin Verified' : 'Personal (Unverified)';
}

function formatEvaluationSourceLabel(source: string): string {
  if (source === 'client_browser') {
    return 'Client Browser';
  }
  if (source === 'server_backfill') {
    return 'Server Backfill';
  }
  return source;
}

function formatAsOfDisplay(ms: number): {
  utcIso: string;
  easternLabel: string;
} {
  const res = formatUtcMsToEasternReleaseTime(ms);
  if (!res.ok) {
    return {
      utcIso: new Date(ms).toISOString(),
      easternLabel: 'UTC',
    };
  }
  const pad = (n: number) => String(n).padStart(2, '0');
  const { components, abbreviation, utcOffset, utcIso } = res;
  return {
    utcIso,
    easternLabel: `${components.year}-${pad(components.month)}-${pad(components.day)} ${pad(components.hour)}:${pad(components.minute)} ${abbreviation} (${utcOffset})`,
  };
}

function toEvaluationForecastInput(
  doc: PreReleaseForecastDoc,
): EvaluationForecastInput {
  return {
    id: doc.id,
    ownerUid: doc.ownerUid,
    indicatorId: doc.indicatorId,
    releaseId: doc.releaseId,
    referencePeriod: doc.referencePeriod,
    forecastValue: preserveNullableNumber(doc.forecastValue),
    forecastRangeLow: preserveNullableNumber(doc.forecastRangeLow),
    forecastRangeHigh: preserveNullableNumber(doc.forecastRangeHigh),
    usdDirectionPrediction: doc.usdDirectionPrediction,
    lockState: doc.lockState,
  };
}

function toEvaluationReleaseInput(
  doc: EconomicReleaseDoc,
): EvaluationReleaseInput | null {
  const scheduledReleaseUtcMs = timestampToMillis(doc.scheduledReleaseUtc);
  if (scheduledReleaseUtcMs === null) {
    return null;
  }
  return {
    id: doc.id,
    indicatorId: doc.indicatorId,
    referencePeriod: doc.referencePeriod,
    releaseStatus: doc.releaseStatus,
    actualValue: preserveNullableNumber(doc.actualValue),
    revisionNumber: doc.revisionNumber,
    scheduledReleaseUtcMs,
    sourcePublishedUtcMs: timestampToMillis(doc.sourcePublishedUtc),
  };
}

function toEvaluationSnapshotInput(
  doc: MarketSnapshotDoc,
): EvaluationSnapshotInput | null {
  const releaseTimestampUtcMs = timestampToMillis(doc.releaseTimestampUtc);
  if (releaseTimestampUtcMs === null) {
    return null;
  }
  return {
    id: doc.id,
    ownerUid: doc.ownerUid,
    releaseId: doc.releaseId,
    indicatorId: doc.indicatorId,
    pairSymbol: doc.pairSymbol,
    verificationStatus: doc.verificationStatus,
    releaseTimestampUtcMs,
    priceAtRelease: preserveNullableNumber(doc.priceAtRelease),
    priceAt15m: preserveNullableNumber(doc.priceAt15m),
    priceAt30m: preserveNullableNumber(doc.priceAt30m),
    priceAt1h: preserveNullableNumber(doc.priceAt1h),
    priceAt4h: preserveNullableNumber(doc.priceAt4h),
  };
}

function isCompatibleForecastAndRelease(
  forecast: PreReleaseForecastDoc,
  release: EconomicReleaseDoc,
): boolean {
  if (forecast.lockState !== 'locked') {
    return false;
  }
  if (
    (release.releaseStatus !== 'released' &&
      release.releaseStatus !== 'revised') ||
    release.actualValue === null
  ) {
    return false;
  }
  if (forecast.indicatorId !== release.indicatorId) {
    return false;
  }
  if (forecast.referencePeriod !== release.referencePeriod) {
    return false;
  }
  if (forecast.releaseId !== null && forecast.releaseId !== release.id) {
    return false;
  }
  return true;
}

export interface StageEEvaluationPanelProps {
  mode: 'admin' | 'researcher';
  currentUid: string;
  lockedForecasts: PreReleaseForecastDoc[];
  releases: EconomicReleaseDoc[];
  sharedSnapshots: MarketSnapshotDoc[];
  personalSnapshots?: MarketSnapshotDoc[];
  evaluationsState: EvaluationListState;
  initialForecastId?: string | null;
  isSubmitting: boolean;
  onRefreshEvaluations: () => void;
  onPersistEvaluation: (
    input: EvaluateVerifiedOutcomeInput | EvaluatePersonalForecastInput,
  ) => Promise<EvaluationMutationResult>;
}

export function StageEEvaluationPanel({
  mode,
  currentUid,
  lockedForecasts,
  releases,
  sharedSnapshots,
  personalSnapshots = [],
  evaluationsState,
  initialForecastId = null,
  isSubmitting,
  onRefreshEvaluations,
  onPersistEvaluation,
}: StageEEvaluationPanelProps) {
  const isAdminMode = mode === 'admin';

  const [selectedForecastId, setSelectedForecastId] = useState<string>(
    initialForecastId ?? '',
  );
  const [hasManualSelection, setHasManualSelection] = useState(false);
  const [selectedReleaseId, setSelectedReleaseId] = useState<string>('');
  const [selectedHorizon, setSelectedHorizon] =
    useState<UsdReactionHorizon>('15m');
  const [selectedSnapshotKey, setSelectedSnapshotKey] =
    useState<string>('none');
  const [pointToleranceInput, setPointToleranceInput] = useState<string>(
    String(DEFAULT_POINT_FORECAST_TOLERANCE),
  );
  const [neutralDeadbandInput, setNeutralDeadbandInput] = useState<string>(
    String(DEFAULT_USD_NEUTRAL_DEADBAND_PCT),
  );
  const [quoteConventionOverride, setQuoteConventionOverride] = useState<
    'auto' | UsdPairQuoteConvention
  >('auto');
  const [previewAsOfUtcMs, setPreviewAsOfUtcMs] = useState<number>(() =>
    Date.now(),
  );
  const [confirmPersistLocked, setConfirmPersistLocked] = useState(false);
  const [timestampAckKey, setTimestampAckKey] = useState<string | null>(null);

  const [localError, setLocalError] = useState<string | null>(null);
  const [localSuccess, setLocalSuccess] = useState<string | null>(null);
  const sessionEpochRef = useRef(0);

  useEffect(() => {
    sessionEpochRef.current += 1;
    setSelectedForecastId(initialForecastId ?? '');
    setHasManualSelection(false);
    setSelectedReleaseId('');
    setSelectedHorizon('15m');
    setSelectedSnapshotKey('none');
    setPointToleranceInput(String(DEFAULT_POINT_FORECAST_TOLERANCE));
    setNeutralDeadbandInput(String(DEFAULT_USD_NEUTRAL_DEADBAND_PCT));
    setQuoteConventionOverride('auto');
    setPreviewAsOfUtcMs(Date.now());
    setConfirmPersistLocked(false);
    setTimestampAckKey(null);
    setLocalError(null);
    setLocalSuccess(null);
  }, [currentUid, mode, initialForecastId]);

  const evaluablePairs = useMemo(() => {
    const pairs: Array<{
      forecast: PreReleaseForecastDoc;
      release: EconomicReleaseDoc;
    }> = [];
    for (const forecast of lockedForecasts) {
      for (const release of releases) {
        if (isCompatibleForecastAndRelease(forecast, release)) {
          pairs.push({ forecast, release });
        }
      }
    }
    return pairs;
  }, [lockedForecasts, releases]);

  const compatibleForecasts = useMemo(() => {
    const seen = new Set<string>();
    const list: PreReleaseForecastDoc[] = [];
    for (const pair of evaluablePairs) {
      if (!seen.has(pair.forecast.id)) {
        seen.add(pair.forecast.id);
        list.push(pair.forecast);
      }
    }
    return list;
  }, [evaluablePairs]);

  const initialForecastCompatibilityMessage = useMemo(() => {
    if (!initialForecastId) {
      return null;
    }
    if (compatibleForecasts.some((f) => f.id === initialForecastId)) {
      return null;
    }
    const requestedLocked =
      lockedForecasts.find((f) => f.id === initialForecastId) ?? null;
    if (!requestedLocked) {
      return `Requested forecast "${initialForecastId}" is not eligible for evaluation because it is not locked (editable drafts cannot be evaluated) or is unavailable.`;
    }
    const matchingRelease =
      (requestedLocked.releaseId
        ? releases.find((r) => r.id === requestedLocked.releaseId)
        : releases.find(
            (r) =>
              r.indicatorId === requestedLocked.indicatorId &&
              r.referencePeriod === requestedLocked.referencePeriod,
          )) ?? null;
    if (!matchingRelease) {
      return `Requested forecast "${initialForecastId}" is locked, but no matching official economic release was found yet.`;
    }
    if (
      (matchingRelease.releaseStatus !== 'released' &&
        matchingRelease.releaseStatus !== 'revised') ||
      matchingRelease.actualValue === null
    ) {
      return `Requested forecast "${initialForecastId}" cannot be evaluated yet because release "${matchingRelease.id}" has status "${matchingRelease.releaseStatus}" (no published actual yet).`;
    }
    return `Requested forecast "${initialForecastId}" does not have a compatible published economic release.`;
  }, [initialForecastId, compatibleForecasts, lockedForecasts, releases]);

  useEffect(() => {
    if (initialForecastId) {
      if (compatibleForecasts.some((f) => f.id === initialForecastId)) {
        if (!hasManualSelection && selectedForecastId !== initialForecastId) {
          setSelectedForecastId(initialForecastId);
        }
      } else if (!hasManualSelection && selectedForecastId !== '') {
        setSelectedForecastId('');
      }
      return;
    }

    if (
      compatibleForecasts.length > 0 &&
      !compatibleForecasts.some((f) => f.id === selectedForecastId)
    ) {
      setSelectedForecastId(compatibleForecasts[0].id);
    } else if (
      compatibleForecasts.length === 0 &&
      selectedForecastId !== ''
    ) {
      setSelectedForecastId('');
    }
  }, [
    compatibleForecasts,
    initialForecastId,
    hasManualSelection,
    selectedForecastId,
  ]);

  const selectedForecast = useMemo(
    () =>
      compatibleForecasts.find((f) => f.id === selectedForecastId) ?? null,
    [compatibleForecasts, selectedForecastId],
  );

  const compatibleReleasesForForecast = useMemo(() => {
    if (!selectedForecast) {
      return [];
    }
    return evaluablePairs
      .filter((p) => p.forecast.id === selectedForecast.id)
      .map((p) => p.release);
  }, [evaluablePairs, selectedForecast]);

  useEffect(() => {
    if (
      compatibleReleasesForForecast.length > 0 &&
      !compatibleReleasesForForecast.some((r) => r.id === selectedReleaseId)
    ) {
      setSelectedReleaseId(compatibleReleasesForForecast[0].id);
      setTimestampAckKey(null);
      setConfirmPersistLocked(false);
    } else if (
      compatibleReleasesForForecast.length === 0 &&
      selectedReleaseId !== ''
    ) {
      setSelectedReleaseId('');
      setTimestampAckKey(null);
      setConfirmPersistLocked(false);
    }
  }, [compatibleReleasesForForecast, selectedReleaseId]);

  const selectedRelease = useMemo(
    () =>
      compatibleReleasesForForecast.find((r) => r.id === selectedReleaseId) ??
      null,
    [compatibleReleasesForForecast, selectedReleaseId],
  );

  const availableSnapshots = useMemo(() => {
    if (!selectedRelease) {
      return [];
    }
    const matchingShared = sharedSnapshots
      .filter(
        (s) =>
          s.releaseId === selectedRelease.id &&
          s.indicatorId === selectedRelease.indicatorId &&
          s.verificationStatus === 'admin_verified',
      )
      .map((doc) => ({
        key: `shared:${doc.id}`,
        source: 'shared' as const,
        doc,
      }));

    if (isAdminMode) {
      return matchingShared;
    }

    const matchingPersonal = personalSnapshots
      .filter(
        (s) =>
          s.releaseId === selectedRelease.id &&
          s.indicatorId === selectedRelease.indicatorId &&
          s.verificationStatus === 'personal_unverified' &&
          s.ownerUid === currentUid,
      )
      .map((doc) => ({
        key: `personal:${doc.id}`,
        source: 'personal' as const,
        doc,
      }));

    return [...matchingShared, ...matchingPersonal];
  }, [
    selectedRelease,
    sharedSnapshots,
    personalSnapshots,
    isAdminMode,
    currentUid,
  ]);

  useEffect(() => {
    if (
      selectedSnapshotKey !== 'none' &&
      !availableSnapshots.some((s) => s.key === selectedSnapshotKey)
    ) {
      setSelectedSnapshotKey('none');
      setTimestampAckKey(null);
      setConfirmPersistLocked(false);
    }
  }, [availableSnapshots, selectedSnapshotKey]);

  const selectedSnapshotEntry = useMemo(
    () => availableSnapshots.find((s) => s.key === selectedSnapshotKey) ?? null,
    [availableSnapshots, selectedSnapshotKey],
  );

  const selectedSourcePublishedUtcMs = selectedRelease
    ? timestampToMillis(selectedRelease.sourcePublishedUtc)
    : null;
  const selectedScheduledReleaseUtcMs = selectedRelease
    ? timestampToMillis(selectedRelease.scheduledReleaseUtc)
    : null;
  const selectedSnapshotReleaseUtcMs = selectedSnapshotEntry
    ? timestampToMillis(selectedSnapshotEntry.doc.releaseTimestampUtc)
    : null;

  const hasSnapshotTimestampMismatch =
    selectedSnapshotEntry !== null &&
    selectedSnapshotReleaseUtcMs !== null &&
    selectedSourcePublishedUtcMs !== null &&
    selectedSnapshotReleaseUtcMs !== selectedSourcePublishedUtcMs;

  const hasMissingPublicationWithoutSnapshot =
    selectedSnapshotEntry === null &&
    selectedRelease !== null &&
    selectedSourcePublishedUtcMs === null &&
    selectedScheduledReleaseUtcMs !== null;

  const expectedTimestampAckKey =
    hasSnapshotTimestampMismatch &&
    selectedForecast &&
    selectedRelease &&
    selectedSnapshotEntry
      ? `${selectedForecast.id}|${selectedRelease.id}|rev${selectedRelease.revisionNumber}|${selectedSnapshotEntry.key}|${selectedSnapshotReleaseUtcMs}|${selectedSourcePublishedUtcMs}`
      : null;

  const isTimestampMismatchAcknowledged =
    expectedTimestampAckKey !== null &&
    timestampAckKey === expectedTimestampAckKey;

  const blockedByTimestampAck =
    hasSnapshotTimestampMismatch && !isTimestampMismatchAcknowledged;

  useEffect(() => {
    if (
      timestampAckKey !== null &&
      timestampAckKey !== expectedTimestampAckKey
    ) {
      setTimestampAckKey(null);
      setConfirmPersistLocked(false);
    }
  }, [timestampAckKey, expectedTimestampAckKey]);

  const existingEvaluationIds = useMemo(() => {
    const map = new Map<string, EvaluationRecordDoc>();
    if (evaluationsState.status === 'ready') {
      for (const rec of evaluationsState.data) {
        map.set(rec.id, rec);
      }
    }
    return map;
  }, [evaluationsState]);

  const previewBuildResult = useMemo(() => {
    if (!selectedForecast || !selectedRelease) {
      return {
        ok: false as const,
        message:
          'Select a compatible locked forecast and published/revised release to preview scoring.',
      };
    }

    const tolTrim = pointToleranceInput.trim();
    if (!STRICT_NON_NEGATIVE_NUMBER.test(tolTrim)) {
      return {
        ok: false as const,
        message: 'Economic point tolerance must be a finite number >= 0.',
      };
    }
    const pointTolerance = normalizeNumericZero(Number(tolTrim));
    if (!Number.isFinite(pointTolerance) || pointTolerance < 0) {
      return {
        ok: false as const,
        message: 'Economic point tolerance must be a finite number >= 0.',
      };
    }

    const deadbandTrim = neutralDeadbandInput.trim();
    if (!STRICT_NON_NEGATIVE_NUMBER.test(deadbandTrim)) {
      return {
        ok: false as const,
        message: 'USD neutral deadband (%) must be a finite number >= 0.',
      };
    }
    const neutralDeadbandPct = normalizeNumericZero(Number(deadbandTrim));
    if (!Number.isFinite(neutralDeadbandPct) || neutralDeadbandPct < 0) {
      return {
        ok: false as const,
        message: 'USD neutral deadband (%) must be a finite number >= 0.',
      };
    }

    const releaseInput = toEvaluationReleaseInput(selectedRelease);
    if (!releaseInput) {
      return {
        ok: false as const,
        message: 'Selected release is missing scheduledReleaseUtc.',
      };
    }

    const snapshotInput = selectedSnapshotEntry
      ? toEvaluationSnapshotInput(selectedSnapshotEntry.doc)
      : null;

    if (selectedSnapshotEntry && !snapshotInput) {
      return {
        ok: false as const,
        message: 'Selected market snapshot is missing releaseTimestampUtc.',
      };
    }

    const resolvedAutoConvention = snapshotInput
      ? resolveUsdPairQuoteConvention(snapshotInput.pairSymbol)
      : null;
    const effectiveConvention =
      quoteConventionOverride !== 'auto'
        ? quoteConventionOverride
        : resolvedAutoConvention ?? undefined;

    const built = buildEvaluationRecordCreatePayload({
      mode: isAdminMode ? 'admin_verified' : 'personal',
      evaluatorUid: currentUid,
      horizon: selectedHorizon,
      forecast: toEvaluationForecastInput(selectedForecast),
      release: releaseInput,
      snapshot: snapshotInput,
      snapshotSource: selectedSnapshotEntry
        ? selectedSnapshotEntry.source
        : 'shared',
      evaluationAsOfUtcMs: previewAsOfUtcMs,
      economicMode: 'auto',
      economicPointTolerance: pointTolerance,
      usdNeutralDeadbandPct: neutralDeadbandPct,
      usdQuoteConvention: effectiveConvention,
    });

    if (!built.ok) {
      return { ok: false as const, message: built.error.message };
    }

    const alreadyPersisted = existingEvaluationIds.get(
      built.data.evaluationId,
    );

    return {
      ok: true as const,
      pointTolerance,
      neutralDeadbandPct,
      effectiveConvention,
      resolvedAutoConvention,
      alreadyPersisted: alreadyPersisted ?? null,
      releaseInput,
      snapshotInput,
      asOfDisplay: formatAsOfDisplay(previewAsOfUtcMs),
      output: built.data,
    };
  }, [
    selectedForecast,
    selectedRelease,
    selectedSnapshotEntry,
    selectedHorizon,
    pointToleranceInput,
    neutralDeadbandInput,
    quoteConventionOverride,
    previewAsOfUtcMs,
    isAdminMode,
    currentUid,
    existingEvaluationIds,
  ]);

  const isSnapshotlessPreview =
    previewBuildResult.ok &&
    previewBuildResult.output.payload.snapshotId === null;
  const isPendingPreview =
    previewBuildResult.ok &&
    (previewBuildResult.output.payload.usdReactionOutcome === 'pending' ||
      previewBuildResult.output.payload.economicOutcome === 'pending' ||
      previewBuildResult.output.overallStatus === 'pending' ||
      previewBuildResult.output.overallStatus === 'partial_pending');

  const handleRefreshAsOfPreview = () => {
    setPreviewAsOfUtcMs(Date.now());
    setConfirmPersistLocked(false);
    setLocalError(null);
  };

  const handleCommitEvaluation = async () => {
    if (isSubmitting || !selectedForecast || !selectedRelease) {
      return;
    }
    setLocalError(null);
    setLocalSuccess(null);

    if (!previewBuildResult.ok) {
      setLocalError(previewBuildResult.message);
      return;
    }
    if (previewBuildResult.alreadyPersisted) {
      setLocalError(
        `Evaluation "${previewBuildResult.output.evaluationId}" is already recorded. Evaluation records are create-only.`,
      );
      return;
    }
    if (blockedByTimestampAck) {
      setLocalError(
        'Explicitly acknowledge the high-severity snapshot timestamp mismatch warning before creating this evaluation record.',
      );
      return;
    }
    if (!confirmPersistLocked) {
      setConfirmPersistLocked(true);
      return;
    }

    const commitAsOfUtcMs = Date.now();
    const commitCheck = buildEvaluationRecordCreatePayload({
      mode: isAdminMode ? 'admin_verified' : 'personal',
      evaluatorUid: currentUid,
      horizon: selectedHorizon,
      forecast: toEvaluationForecastInput(selectedForecast),
      release: previewBuildResult.releaseInput,
      snapshot: previewBuildResult.snapshotInput,
      snapshotSource: selectedSnapshotEntry
        ? selectedSnapshotEntry.source
        : 'shared',
      evaluationAsOfUtcMs: commitAsOfUtcMs,
      economicMode: 'auto',
      economicPointTolerance: previewBuildResult.pointTolerance,
      usdNeutralDeadbandPct: previewBuildResult.neutralDeadbandPct,
      usdQuoteConvention: previewBuildResult.effectiveConvention,
    });

    if (!commitCheck.ok) {
      setPreviewAsOfUtcMs(commitAsOfUtcMs);
      setConfirmPersistLocked(false);
      setLocalError(commitCheck.error.message);
      return;
    }

    if (
      commitCheck.data.overallStatus !== previewBuildResult.output.overallStatus ||
      commitCheck.data.payload.economicOutcome !==
        previewBuildResult.output.payload.economicOutcome ||
      commitCheck.data.payload.usdReactionOutcome !==
        previewBuildResult.output.payload.usdReactionOutcome
    ) {
      setPreviewAsOfUtcMs(commitAsOfUtcMs);
      setConfirmPersistLocked(false);
      setLocalError(
        `Horizon timing changed since the preview (${previewBuildResult.asOfDisplay.utcIso}). Preview refreshed to ${formatAsOfDisplay(commitAsOfUtcMs).utcIso}; please review and confirm again.`,
      );
      return;
    }

    const baseInput = {
      forecastId: selectedForecast.id,
      releaseId: selectedRelease.id,
      horizon: selectedHorizon,
      snapshotSource: (selectedSnapshotEntry
        ? selectedSnapshotEntry.source
        : 'shared') as 'shared' | 'personal',
      snapshotId: selectedSnapshotEntry ? selectedSnapshotEntry.doc.id : null,
      evaluationAsOfUtcMs: commitAsOfUtcMs,
      economicMode: 'auto' as const,
      economicPointTolerance: previewBuildResult.pointTolerance,
      usdNeutralDeadbandPct: previewBuildResult.neutralDeadbandPct,
      usdQuoteConvention: previewBuildResult.effectiveConvention,
      confirmWrite: true as const,
    };

    const reqEpoch = sessionEpochRef.current;
    const result = await onPersistEvaluation(
      isAdminMode
        ? baseInput
        : {
            ...baseInput,
            expectedOwnerUid: currentUid,
          },
    );

    if (sessionEpochRef.current !== reqEpoch) {
      return;
    }

    if (!result.ok) {
      setLocalError(result.message);
      setConfirmPersistLocked(false);
      return;
    }

    const downgradeSuffix = result.economicScoringDowngradedToInconclusive
      ? ' Note: range-only economic prediction was persisted as inconclusive under evaluation rules.'
      : '';
    setLocalSuccess(
      `Persisted create-only evaluation ${result.evaluationId} (${result.overallStatus}).${downgradeSuffix}`,
    );
    setTimestampAckKey(null);
    setConfirmPersistLocked(false);
  };

  const evaluations =
    evaluationsState.status === 'ready' ? evaluationsState.data : [];

  return (
    <div className="space-y-6">
      {localSuccess && (
        <div
          role="status"
          className="rounded-xl border border-emerald-300 bg-emerald-50 p-4 text-sm text-emerald-950 dark:border-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-100"
        >
          <div className="flex items-start gap-2.5">
            <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-700 dark:text-emerald-400" />
            <p className="min-w-0 break-words font-medium">{localSuccess}</p>
          </div>
        </div>
      )}

      {localError && (
        <div
          role="alert"
          className="rounded-xl border border-rose-300 bg-rose-50 p-4 text-sm text-rose-950 dark:border-rose-800 dark:bg-rose-950/30 dark:text-rose-100"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-rose-700 dark:text-rose-400" />
            <p className="min-w-0 break-words font-medium">{localError}</p>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left: Scoring Preview & Persistence */}
        <section
          aria-label={
            isAdminMode
              ? 'Run Admin Verified Outcome Evaluation'
              : 'Evaluate Personal Locked Forecast'
          }
          className="rounded-xl border border-neutral-200 bg-white p-5 sm:p-6 lg:col-span-5 dark:border-neutral-800 dark:bg-neutral-950"
        >
          <div className="flex items-center gap-2 border-b border-neutral-200 pb-4 dark:border-neutral-800">
            <ClipboardCheck className="h-5 w-5 shrink-0 text-amber-700 dark:text-amber-400" />
            <div className="min-w-0">
              <h3 className="font-display text-base font-bold text-neutral-950 dark:text-white">
                {isAdminMode
                  ? 'Evaluate Admin Verified Outcome'
                  : 'Evaluate Locked Forecast (Personal)'}
              </h3>
              <p className="text-xs text-neutral-600 dark:text-neutral-400">
                {isAdminMode
                  ? 'Uses Admin Verified shared market snapshots only · Revision-aware create-only outcomes.'
                  : 'Personal (Unverified) record · Uses shared or owned personal snapshots.'}
              </p>
            </div>
          </div>

          {initialForecastCompatibilityMessage && (
            <div
              role="alert"
              className="mt-4 rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs leading-relaxed text-amber-950 dark:border-amber-700/70 dark:bg-amber-950/30 dark:text-amber-200"
            >
              {initialForecastCompatibilityMessage}
            </div>
          )}

          {compatibleForecasts.length === 0 ? (
            <p className="mt-4 text-xs leading-relaxed text-neutral-600 dark:text-neutral-400">
              No compatible locked forecasts match a published or revised economic release yet. A forecast must be permanently locked and match an official release&apos;s indicator and reference period with a published actual value.
            </p>
          ) : (
            <div className="mt-4 space-y-4">
              <div className="space-y-1.5">
                <label
                  htmlFor={`eval-forecast-${mode}`}
                  className="block text-xs font-semibold text-neutral-800 dark:text-neutral-200"
                >
                  Compatible Locked Forecast
                </label>
                <select
                  id={`eval-forecast-${mode}`}
                  value={selectedForecastId}
                  disabled={isSubmitting}
                  onChange={(e) => {
                    setHasManualSelection(true);
                    setSelectedForecastId(e.target.value);
                    setPreviewAsOfUtcMs(Date.now());
                    setTimestampAckKey(null);
                    setConfirmPersistLocked(false);
                    setLocalError(null);
                  }}
                  className="min-h-[44px] w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-xs font-medium text-neutral-950 focus-visible:outline-2 focus-visible:outline-amber-500 dark:border-neutral-700 dark:bg-neutral-900 dark:text-white"
                >
                  {selectedForecastId === '' && (
                    <option value="">
                      — Select an eligible locked forecast —
                    </option>
                  )}
                  {compatibleForecasts.map((fc) => {
                    const def = INDICATOR_BY_ID.get(fc.indicatorId);
                    return (
                      <option key={fc.id} value={fc.id}>
                        {def ? `${def.code} — ${def.name}` : fc.indicatorId} ·{' '}
                        {fc.referencePeriod} · {fc.usdDirectionPrediction}
                      </option>
                    );
                  })}
                </select>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor={`eval-release-${mode}`}
                  className="block text-xs font-semibold text-neutral-800 dark:text-neutral-200"
                >
                  Published / Revised Release
                </label>
                <select
                  id={`eval-release-${mode}`}
                  value={selectedReleaseId}
                  disabled={isSubmitting}
                  onChange={(e) => {
                    setSelectedReleaseId(e.target.value);
                    setTimestampAckKey(null);
                    setConfirmPersistLocked(false);
                    setLocalError(null);
                  }}
                  className="min-h-[44px] w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-xs font-medium text-neutral-950 focus-visible:outline-2 focus-visible:outline-amber-500 dark:border-neutral-700 dark:bg-neutral-900 dark:text-white"
                >
                  {compatibleReleasesForForecast.map((rel) => {
                    const def = INDICATOR_BY_ID.get(rel.indicatorId);
                    return (
                      <option key={rel.id} value={rel.id}>
                        {def ? `${def.code} — ${def.name}` : rel.indicatorCode} ·{' '}
                        {rel.referencePeriod} · Rev #{rel.revisionNumber} · Actual{' '}
                        {formatNullableMetric(rel.actualValue)} {rel.unitLabel} (
                        {rel.releaseStatus})
                      </option>
                    );
                  })}
                </select>
              </div>

              <div className="space-y-1.5">
                <span className="block text-xs font-semibold text-neutral-800 dark:text-neutral-200">
                  USD Reaction Horizon
                </span>
                <div className="grid grid-cols-4 gap-2">
                  {USD_REACTION_HORIZONS.map((h) => {
                    const candidateId =
                      selectedForecast && selectedRelease
                        ? `${selectedForecast.id}__rev${selectedRelease.revisionNumber}__${h}`
                        : null;
                    const isExisting =
                      candidateId !== null &&
                      existingEvaluationIds.has(candidateId);
                    return (
                      <button
                        key={h}
                        type="button"
                        disabled={isSubmitting}
                        onClick={() => {
                          setSelectedHorizon(h);
                          setConfirmPersistLocked(false);
                          setLocalError(null);
                        }}
                        className={`min-h-[44px] rounded-lg border px-2 py-1.5 font-mono text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-amber-500 ${
                          selectedHorizon === h
                            ? 'border-amber-500 bg-neutral-950 text-white dark:bg-amber-400/15 dark:text-amber-300'
                            : 'border-neutral-200 bg-neutral-50 text-neutral-800 hover:bg-neutral-100 dark:border-neutral-800 dark:bg-neutral-900 dark:text-neutral-200'
                        }`}
                      >
                        {h}
                        {isExisting ? ' ✓' : ''}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor={`eval-snapshot-${mode}`}
                  className="block text-xs font-semibold text-neutral-800 dark:text-neutral-200"
                >
                  Market Snapshot Reference
                </label>
                <select
                  id={`eval-snapshot-${mode}`}
                  value={selectedSnapshotKey}
                  disabled={isSubmitting}
                  onChange={(e) => {
                    setSelectedSnapshotKey(e.target.value);
                    setTimestampAckKey(null);
                    setConfirmPersistLocked(false);
                    setLocalError(null);
                  }}
                  className="min-h-[44px] w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-xs font-medium text-neutral-950 focus-visible:outline-2 focus-visible:outline-amber-500 dark:border-neutral-700 dark:bg-neutral-900 dark:text-white"
                >
                  <option value="none">
                    No snapshot attached (score release; mark USD pending/inconclusive)
                  </option>
                  {availableSnapshots.map((entry) => (
                    <option key={entry.key} value={entry.key}>
                      [{entry.source}] {entry.doc.pairSymbol} · {entry.doc.id}
                    </option>
                  ))}
                </select>
                {selectedForecast &&
                  selectedSnapshotEntry &&
                  !selectedForecast.usdPairScope
                    .toUpperCase()
                    .includes(selectedSnapshotEntry.doc.pairSymbol) && (
                    <p className="text-[11px] text-amber-800 dark:text-amber-300">
                      Note: Forecast USD Pair Scope is &ldquo;
                      {selectedForecast.usdPairScope}&rdquo;; snapshot tracks{' '}
                      <span className="font-mono">
                        {selectedSnapshotEntry.doc.pairSymbol}
                      </span>
                      .
                    </p>
                  )}
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="space-y-1">
                  <label
                    htmlFor={`eval-tolerance-${mode}`}
                    className="block text-[11px] font-semibold text-neutral-700 dark:text-neutral-300"
                  >
                    Point Tolerance (&ge; 0)
                  </label>
                  <input
                    id={`eval-tolerance-${mode}`}
                    type="text"
                    inputMode="decimal"
                    value={pointToleranceInput}
                    disabled={isSubmitting}
                    onChange={(e) => {
                      setPointToleranceInput(e.target.value);
                      setConfirmPersistLocked(false);
                    }}
                    className="min-h-[44px] w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 font-mono text-xs text-neutral-950 tabular-nums focus-visible:outline-2 focus-visible:outline-amber-500 dark:border-neutral-700 dark:bg-neutral-900 dark:text-white"
                  />
                </div>

                <div className="space-y-1">
                  <label
                    htmlFor={`eval-deadband-${mode}`}
                    className="block text-[11px] font-semibold text-neutral-700 dark:text-neutral-300"
                  >
                    USD Deadband % (&ge; 0)
                  </label>
                  <input
                    id={`eval-deadband-${mode}`}
                    type="text"
                    inputMode="decimal"
                    value={neutralDeadbandInput}
                    disabled={isSubmitting}
                    onChange={(e) => {
                      setNeutralDeadbandInput(e.target.value);
                      setConfirmPersistLocked(false);
                    }}
                    className="min-h-[44px] w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 font-mono text-xs text-neutral-950 tabular-nums focus-visible:outline-2 focus-visible:outline-amber-500 dark:border-neutral-700 dark:bg-neutral-900 dark:text-white"
                  />
                </div>

                <div className="space-y-1">
                  <label
                    htmlFor={`eval-convention-${mode}`}
                    className="block text-[11px] font-semibold text-neutral-700 dark:text-neutral-300"
                  >
                    Pair Quote Convention
                  </label>
                  <select
                    id={`eval-convention-${mode}`}
                    value={quoteConventionOverride}
                    disabled={isSubmitting}
                    onChange={(e) => {
                      setQuoteConventionOverride(
                        e.target.value as 'auto' | UsdPairQuoteConvention,
                      );
                      setConfirmPersistLocked(false);
                    }}
                    className="min-h-[44px] w-full rounded-lg border border-neutral-300 bg-white px-2.5 py-2 text-xs text-neutral-950 focus-visible:outline-2 focus-visible:outline-amber-500 dark:border-neutral-700 dark:bg-neutral-900 dark:text-white"
                  >
                    <option value="auto">Auto (Standard Registry)</option>
                    <option value="usd_strengthens_with_price">
                      USD Strengthens With Price (DXY, USDJPY)
                    </option>
                    <option value="usd_weakens_with_price">
                      USD Weakens With Price (EURUSD, GBPUSD)
                    </option>
                  </select>
                </div>
              </div>

              <p className="text-[11px] leading-relaxed text-neutral-500 dark:text-neutral-400">
                {USD_NEUTRAL_DEADBAND_RATIONALE}
              </p>

              {/* Deterministic Scoring Preview */}
              <div className="rounded-lg border border-neutral-200 bg-neutral-50 p-3.5 text-xs dark:border-neutral-800 dark:bg-neutral-900">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-semibold text-neutral-900 dark:text-neutral-100">
                    Forecast Scoring Preview
                  </p>
                  <button
                    type="button"
                    disabled={isSubmitting}
                    onClick={handleRefreshAsOfPreview}
                    className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-neutral-300 bg-white px-2.5 py-1.5 text-[11px] font-medium text-neutral-800 hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-amber-500 disabled:opacity-50 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-200 dark:hover:bg-neutral-800"
                  >
                    <RefreshCw className="h-3 w-3 shrink-0" />
                    <span>Refresh As-Of Clock</span>
                  </button>
                </div>

                <p className="mt-1 break-words font-mono text-[11px] text-neutral-600 tabular-nums dark:text-neutral-400">
                  Preview As-Of: {formatAsOfDisplay(previewAsOfUtcMs).utcIso} (
                  {formatAsOfDisplay(previewAsOfUtcMs).easternLabel})
                </p>

                {previewBuildResult.ok ? (
                  <div className="mt-2 space-y-2">
                    <p className="break-words font-mono text-[11px] text-neutral-700 dark:text-neutral-300">
                      ID: {previewBuildResult.output.evaluationId} · rev
                      {previewBuildResult.output.revisionNumber} ·{' '}
                      {previewBuildResult.output.overallStatus}
                    </p>

                    <div className="grid grid-cols-2 gap-3 pt-1">
                      <div>
                        <span className="block text-[11px] text-neutral-500 dark:text-neutral-400">
                          Economic Outcome
                        </span>
                        <span
                          className={`font-mono text-xs font-bold ${getOutcomeTextClass(
                            previewBuildResult.output.payload.economicOutcome,
                          )}`}
                        >
                          {formatOutcomeBadgeText(
                            previewBuildResult.output.payload.economicOutcome,
                          )}
                        </span>
                        <span className="block font-mono text-[11px] text-neutral-600 tabular-nums dark:text-neutral-400">
                          Error:{' '}
                          {formatNullableMetric(
                            previewBuildResult.output.payload
                              .economicErrorAmount,
                          )}
                        </span>
                      </div>

                      <div>
                        <span className="block text-[11px] text-neutral-500 dark:text-neutral-400">
                          USD Reaction ({selectedHorizon})
                        </span>
                        <span
                          className={`font-mono text-xs font-bold ${getOutcomeTextClass(
                            previewBuildResult.output.payload
                              .usdReactionOutcome,
                          )}`}
                        >
                          {formatOutcomeBadgeText(
                            previewBuildResult.output.payload
                              .usdReactionOutcome,
                          )}
                        </span>
                        <span className="block font-mono text-[11px] text-neutral-600 tabular-nums dark:text-neutral-400">
                          Move %:{' '}
                          {formatNullableMetric(
                            previewBuildResult.output.payload
                              .usdHorizonChangePct,
                          )}
                        </span>
                      </div>
                    </div>

                    {previewBuildResult.output
                      .economicScoringDowngradedToInconclusive && (
                      <p className="rounded-md border border-amber-300 bg-amber-50 p-2 text-[11px] text-amber-950 dark:border-amber-700 dark:bg-amber-950/30 dark:text-amber-200">
                        Range-only forecast (no point forecast value): the economic outcome is recorded as &ldquo;inconclusive&rdquo; under evaluation rules.
                      </p>
                    )}

                    {isPendingPreview && (
                      <p className="rounded-md border border-amber-300 bg-amber-50 p-2 text-[11px] text-amber-950 dark:border-amber-700 dark:bg-amber-950/30 dark:text-amber-200">
                        Immutable pending warning: horizon {selectedHorizon} has not fully elapsed as of {previewBuildResult.asOfDisplay.utcIso}. Evaluation records are create-only and cannot be updated once elapsed for rev{previewBuildResult.output.revisionNumber}.
                      </p>
                    )}

                    {isSnapshotlessPreview && (
                      <p className="rounded-md border border-amber-300 bg-amber-50 p-2 text-[11px] text-amber-950 dark:border-amber-700 dark:bg-amber-950/30 dark:text-amber-200">
                        Immutable snapshot-less evaluation warning: no market snapshot is attached, so usdReactionOutcome is permanently stored as &ldquo;{previewBuildResult.output.payload.usdReactionOutcome}&rdquo; for {previewBuildResult.output.evaluationId} and cannot be overwritten later.
                      </p>
                    )}

                    {previewBuildResult.alreadyPersisted && (
                      <p className="rounded-md border border-neutral-300 bg-white p-2 text-[11px] font-medium text-neutral-800 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-200">
                        Already recorded on Firestore ({previewBuildResult.alreadyPersisted.id}). Create-only records cannot be overwritten for the same release revision and horizon.
                      </p>
                    )}
                  </div>
                ) : (
                  <p className="mt-1.5 text-rose-700 dark:text-rose-400">
                    {previewBuildResult.message}
                  </p>
                )}
              </div>

              {hasSnapshotTimestampMismatch &&
                selectedSnapshotReleaseUtcMs !== null &&
                selectedSourcePublishedUtcMs !== null &&
                (() => {
                  const snapshotDisplay = formatAsOfDisplay(
                    selectedSnapshotReleaseUtcMs,
                  );
                  const sourcePublishedDisplay = formatAsOfDisplay(
                    selectedSourcePublishedUtcMs,
                  );
                  return (
                    <div
                      role="region"
                      aria-label="Evaluation timestamp mismatch warning"
                      className="space-y-2.5 rounded-lg border border-rose-300 bg-rose-50 p-3.5 text-xs text-rose-950 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-100"
                    >
                      <div className="flex items-start gap-2">
                        <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-rose-700 dark:text-rose-300" />
                        <div className="min-w-0 flex-1 space-y-1">
                          <p className="font-semibold">
                            High-Severity Warning: Snapshot &amp; Official Publication Timestamps Differ
                          </p>
                          <p className="font-mono text-[11px] leading-relaxed">
                            Snapshot releaseTimestampUtc:{' '}
                            {snapshotDisplay.utcIso} (
                            {snapshotDisplay.easternLabel})
                          </p>
                          <p className="font-mono text-[11px] leading-relaxed">
                            Official sourcePublishedUtc:{' '}
                            {sourcePublishedDisplay.utcIso} (
                            {sourcePublishedDisplay.easternLabel})
                          </p>
                        </div>
                      </div>

                      <ul className="list-disc space-y-1 pl-4 text-[11px] leading-relaxed opacity-95">
                        <li>
                          The selected market snapshot may be anchored to a different publication time from the verified release publication time.
                        </li>
                        <li>
                          15m, 30m, 1h, and 4h USD market reaction measurements (and horizon elapsedness) may therefore be misaligned.
                        </li>
                        <li>
                          Neither timestamp is automatically modified, and evaluation records are create-only and immutable once persisted.
                        </li>
                      </ul>

                      <label
                        htmlFor={`eval-timestamp-mismatch-ack-${mode}`}
                        className="flex min-h-[44px] cursor-pointer items-start gap-2.5 rounded-md border border-rose-400/70 bg-white/85 px-2.5 py-2 text-[11px] font-medium leading-relaxed text-neutral-950 dark:border-rose-700 dark:bg-neutral-950/70 dark:text-neutral-100"
                      >
                        <input
                          id={`eval-timestamp-mismatch-ack-${mode}`}
                          type="checkbox"
                          checked={isTimestampMismatchAcknowledged}
                          disabled={isSubmitting}
                          onChange={(e) => {
                            setTimestampAckKey(
                              e.target.checked ? expectedTimestampAckKey : null,
                            );
                            if (!e.target.checked) {
                              setConfirmPersistLocked(false);
                            }
                          }}
                          className="mt-0.5 h-4 w-4 shrink-0 accent-rose-700"
                        />
                        <span>
                          I acknowledge that snapshot{' '}
                          <span className="font-mono font-semibold">
                            releaseTimestampUtc ({snapshotDisplay.utcIso})
                          </span>{' '}
                          differs from verified{' '}
                          <span className="font-mono font-semibold">
                            sourcePublishedUtc ({sourcePublishedDisplay.utcIso})
                          </span>{' '}
                          and confirm proceeding with this create-only evaluation.
                        </span>
                      </label>
                    </div>
                  );
                })()}

              {hasMissingPublicationWithoutSnapshot &&
                selectedScheduledReleaseUtcMs !== null &&
                (() => {
                  const scheduledDisplay = formatAsOfDisplay(
                    selectedScheduledReleaseUtcMs,
                  );
                  return (
                    <div
                      role="region"
                      aria-label="Evaluation missing publication timestamp warning"
                      className="space-y-2 rounded-lg border border-amber-400 bg-amber-50 p-3.5 text-xs text-amber-950 dark:border-amber-600/70 dark:bg-amber-950/40 dark:text-amber-100"
                    >
                      <div className="flex items-start gap-2">
                        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700 dark:text-amber-300" />
                        <div className="min-w-0 flex-1 space-y-1">
                          <p className="font-semibold">
                            Unverified Publication Timestamp — Evaluation Timing Falls Back to Scheduled Release Time
                          </p>
                          <p className="font-mono text-[11px] leading-relaxed">
                            sourcePublishedUtc: unavailable (null) · Fallback
                            scheduledReleaseUtc: {scheduledDisplay.utcIso} (
                            {scheduledDisplay.easternLabel})
                          </p>
                        </div>
                      </div>

                      <ul className="list-disc space-y-1 pl-4 text-[11px] leading-relaxed opacity-95">
                        <li>
                          Evaluating without a market snapshot while{' '}
                          <span className="font-mono">sourcePublishedUtc</span>{' '}
                          is null causes horizon evaluation timing to fall back to{' '}
                          <span className="font-mono">scheduledReleaseUtc</span>.
                        </li>
                        <li>
                          The actual official publication time has not been verified.
                        </li>
                        <li>
                          15m, 30m, 1h, and 4h horizon elapsedness (pending vs. inconclusive) may be inaccurate.
                        </li>
                      </ul>
                    </div>
                  );
                })()}

              {confirmPersistLocked &&
                previewBuildResult.ok &&
                !previewBuildResult.alreadyPersisted && (
                  <div className="space-y-1.5 rounded-lg border border-amber-400 bg-amber-50/70 p-3 text-xs text-neutral-950 dark:border-amber-500/60 dark:bg-amber-950/30 dark:text-neutral-100">
                    <p className="font-semibold">
                      Confirm create-only evaluation persistence
                    </p>
                    <p className="break-words text-neutral-700 dark:text-neutral-300">
                      Persists an{' '}
                      {formatVerificationTierLabel(
                        previewBuildResult.output.payload.verificationTier,
                      )}{' '}
                      create-only evaluation record.
                    </p>
                    {(isPendingPreview || isSnapshotlessPreview) && (
                      <p
                        role="alert"
                        className="rounded border border-amber-400 bg-white/80 p-2 text-[11px] font-medium text-amber-950 dark:border-amber-600 dark:bg-neutral-950/80 dark:text-amber-200"
                      >
                        Warning: This evaluation is create-only and immutable. Persisting now permanently locks{' '}
                        {isPendingPreview ? 'a pending horizon outcome' : ''}
                        {isPendingPreview && isSnapshotlessPreview ? ' and ' : ''}
                        {isSnapshotlessPreview
                          ? 'a snapshot-less USD outcome (no market snapshot attached)'
                          : ''}
                        {' '}on rev{previewBuildResult.output.revisionNumber} unless a newer official agency revision is later published.
                      </p>
                    )}
                    {hasSnapshotTimestampMismatch &&
                      selectedSnapshotReleaseUtcMs !== null &&
                      selectedSourcePublishedUtcMs !== null && (
                        <p className="rounded border border-rose-400 bg-white/85 p-2 font-mono text-[11px] font-semibold text-rose-950 dark:border-rose-700 dark:bg-neutral-950/80 dark:text-rose-200">
                          Timestamp mismatch acknowledged: Snapshot{' '}
                          {formatAsOfDisplay(selectedSnapshotReleaseUtcMs).utcIso}{' '}
                          vs. Official{' '}
                          {formatAsOfDisplay(selectedSourcePublishedUtcMs).utcIso}
                          .
                        </p>
                      )}
                    {hasMissingPublicationWithoutSnapshot &&
                      selectedScheduledReleaseUtcMs !== null && (
                        <p className="rounded border border-amber-400 bg-white/85 p-2 font-mono text-[11px] font-medium text-amber-950 dark:border-amber-600 dark:bg-neutral-950/80 dark:text-amber-200">
                          Timing fallback notice: Using scheduledReleaseUtc{' '}
                          {formatAsOfDisplay(selectedScheduledReleaseUtcMs).utcIso}{' '}
                          (sourcePublishedUtc unverified; horizon elapsedness may be inaccurate).
                        </p>
                      )}
                  </div>
                )}

              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  disabled={
                    isSubmitting ||
                    !previewBuildResult.ok ||
                    Boolean(previewBuildResult.alreadyPersisted) ||
                    blockedByTimestampAck
                  }
                  onClick={() => void handleCommitEvaluation()}
                  className="inline-flex min-h-[44px] items-center justify-center rounded-lg bg-amber-500 px-4 py-2 text-xs font-bold text-neutral-950 transition-colors hover:bg-amber-400 focus-visible:outline-2 focus-visible:outline-amber-500 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {confirmPersistLocked
                    ? 'Confirm & Persist Evaluation'
                    : isAdminMode
                      ? 'Review Verified Outcome'
                      : 'Review Personal Evaluation'}
                </button>

                {confirmPersistLocked && (
                  <button
                    type="button"
                    disabled={isSubmitting}
                    onClick={() => setConfirmPersistLocked(false)}
                    className="inline-flex min-h-[44px] items-center justify-center rounded-lg border border-neutral-300 bg-white px-3.5 py-2 text-xs font-medium text-neutral-900 hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-amber-500 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100"
                  >
                    Cancel
                  </button>
                )}
              </div>
            </div>
          )}
        </section>

        {/* Right: Persisted Evaluation Records Ledger */}
        <section
          aria-label={
            isAdminMode
              ? 'Admin Verified Outcomes Ledger'
              : 'Personal Evaluation Records Ledger'
          }
          className="rounded-xl border border-neutral-200 bg-white lg:col-span-7 dark:border-neutral-800 dark:bg-neutral-950"
        >
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-neutral-200 px-5 py-4 dark:border-neutral-800">
            <div className="min-w-0">
              <h3 className="font-display text-base font-bold text-neutral-950 dark:text-white">
                {isAdminMode
                  ? 'Admin Verified Outcomes'
                  : 'Your Personal Evaluations'}
              </h3>
              <p className="text-xs text-neutral-500 dark:text-neutral-400">
                Create-only revision-aware records. New official revisions allow separate evaluations per revision.
              </p>
            </div>
            <button
              type="button"
              disabled={isSubmitting || evaluationsState.status === 'loading'}
              onClick={() => {
                setPreviewAsOfUtcMs(Date.now());
                setConfirmPersistLocked(false);
                onRefreshEvaluations();
              }}
              className="inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-lg border border-neutral-300 bg-white px-3.5 py-2 text-xs font-medium text-neutral-900 hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-amber-500 disabled:opacity-50 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100 dark:hover:bg-neutral-800"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 shrink-0 ${
                  evaluationsState.status === 'loading' ? 'animate-spin' : ''
                }`}
              />
              <span>Refresh Evaluations</span>
            </button>
          </div>

          {(evaluationsState.status === 'ready' ||
            evaluationsState.status === 'empty') &&
            (evaluationsState.excludedMalformedCount ?? 0) > 0 && (
              <div
                role="alert"
                className="mx-5 mt-4 rounded-lg border border-rose-300 bg-rose-50 p-3 text-xs text-rose-950 dark:border-rose-800 dark:bg-rose-950/30 dark:text-rose-100"
              >
                <p className="font-semibold">
                  {evaluationsState.excludedMalformedCount} malformed or
                  mismatched-ID evaluation record(s) excluded from this view.
                </p>
                {evaluationsState.excludedMalformedIds &&
                  evaluationsState.excludedMalformedIds.length > 0 && (
                    <p className="mt-1 break-all font-mono text-[11px]">
                      Excluded IDs:{' '}
                      {evaluationsState.excludedMalformedIds.join(', ')}
                    </p>
                  )}
              </div>
            )}

          {evaluationsState.status === 'loading' && (
            <p
              role="status"
              className="px-5 py-6 text-xs text-neutral-600 dark:text-neutral-300"
            >
              Loading evaluation records from Firestore...
            </p>
          )}

          {evaluationsState.status === 'error' && (
            <p
              role="alert"
              className="m-5 rounded-lg border border-rose-300 bg-rose-50 p-3 text-xs text-rose-900 dark:border-rose-800 dark:bg-rose-950/30 dark:text-rose-200"
            >
              {evaluationsState.message}
            </p>
          )}

          {evaluationsState.status === 'empty' && (
            <p className="px-5 py-6 text-xs text-neutral-500 dark:text-neutral-400">
              {isAdminMode
                ? 'No admin-verified outcome evaluations recorded yet.'
                : 'No personal evaluations recorded yet for your locked forecasts.'}
            </p>
          )}

          {evaluationsState.status === 'ready' && (
            <div className="divide-y divide-neutral-200 dark:divide-neutral-800">
              {evaluations.map((rec) => {
                const parsedId = parseRevisionAwareEvaluationId(rec.id);
                const isCanonicalId =
                  parsedId !== null &&
                  parsedId.forecastId === rec.forecastId &&
                  parsedId.horizon === rec.evaluationHorizon;
                const def = INDICATOR_BY_ID.get(rec.indicatorId);
                return (
                  <article
                    key={rec.id}
                    aria-label={`Evaluation ${rec.id}`}
                    className="min-w-0 space-y-2.5 p-5"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="font-mono text-sm font-bold text-neutral-950 dark:text-white">
                          {def ? `${def.code} — ${def.name}` : rec.indicatorId} · Horizon{' '}
                          {rec.evaluationHorizon}
                          {isCanonicalId ? ` · Rev #${parsedId.revisionNumber}` : ''}
                        </p>
                        <p className="mt-0.5 break-words font-mono text-[11px] text-neutral-500 dark:text-neutral-400">
                          {formatVerificationTierLabel(rec.verificationTier)} ·{' '}
                          {formatEvaluationSourceLabel(rec.evaluationSource)}
                        </p>
                      </div>

                      <span className="font-mono text-[11px] text-neutral-600 dark:text-neutral-400">
                        Snapshot: {rec.snapshotSource} (
                        {rec.snapshotId ?? 'none'})
                      </span>
                    </div>

                    <div className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-4">
                      <div>
                        <p className="text-[11px] text-neutral-500 dark:text-neutral-400">
                          Economic Outcome
                        </p>
                        <p
                          className={`mt-0.5 font-mono font-bold ${getOutcomeTextClass(
                            rec.economicOutcome,
                          )}`}
                        >
                          {formatOutcomeBadgeText(rec.economicOutcome)}
                        </p>
                      </div>
                      <div>
                        <p className="text-[11px] text-neutral-500 dark:text-neutral-400">
                          Economic Error
                        </p>
                        <p className="mt-0.5 font-mono font-semibold text-neutral-950 tabular-nums dark:text-white">
                          {formatNullableMetric(rec.economicErrorAmount)}
                        </p>
                      </div>
                      <div>
                        <p className="text-[11px] text-neutral-500 dark:text-neutral-400">
                          USD Reaction
                        </p>
                        <p
                          className={`mt-0.5 font-mono font-bold ${getOutcomeTextClass(
                            rec.usdReactionOutcome,
                          )}`}
                        >
                          {formatOutcomeBadgeText(rec.usdReactionOutcome)}
                        </p>
                      </div>
                      <div>
                        <p className="text-[11px] text-neutral-500 dark:text-neutral-400">
                          USD Move (%)
                        </p>
                        <p className="mt-0.5 font-mono font-semibold text-neutral-950 tabular-nums dark:text-white">
                          {formatNullableMetric(rec.usdHorizonChangePct)}
                        </p>
                      </div>
                    </div>

                    {isAdminMode && (
                      <p className="break-words font-mono text-[11px] text-neutral-500 dark:text-neutral-400">
                        Owner UID: {rec.ownerUid} · Forecast: {rec.forecastId}
                      </p>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
