import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  ExternalLink,
  FileCheck2,
  History,
  Lock,
  RefreshCw,
  ShieldAlert,
  Upload,
} from 'lucide-react';
import type { Timestamp } from 'firebase/firestore';
import { useAuth } from '../../contexts/AuthContext';
import { USD_INDICATOR_REGISTRY } from '../../data/usdIndicatorRegistry';
import {
  buildInitialPublicationPayload,
  buildMissingReleasePayload,
  buildOfficialRevisionPayloads,
  buildScheduledReleasePayload,
  MAX_REVISION_NOTE_LENGTH,
  normalizeNumericZero,
  validateHttpsSourceUrl,
  type ExistingReleaseSnapshot,
} from '../../services/adminReleasePayloadBuilder';
import {
  createScheduledRelease,
  markReleaseMissing,
  publishInitialRelease,
  recordOfficialRevision,
  type AdminReleaseWriteFailure,
} from '../../services/adminReleaseWriterService';
import {
  classifyEconomicRelease,
  fetchEconomicReleasesReadOnly,
  fetchReleaseRevisionsReadOnly,
  preserveNullableNumber,
} from '../../services/firestoreMacroReadService';
import {
  evaluateAndPersistVerifiedOutcome,
  fetchLockedForecastsForAdminEvaluation,
  fetchVerifiedAccuracySummaries,
  fetchVerifiedOutcomes,
  recomputeVerifiedAccuracySummaries,
  type AccuracySummaryRecomputeResult,
  type EvaluateVerifiedOutcomeInput,
  type EvaluationMutationResult,
  type RecomputeAccuracySummariesInput,
} from '../../services/forecastEvaluationService';
import {
  backfillSharedMarketSnapshot,
  createSharedMarketSnapshot,
  fetchSharedMarketSnapshots,
  type BackfillSharedMarketSnapshotInput,
  type CreateSharedMarketSnapshotInput,
  type MarketSnapshotMutationResult,
} from '../../services/marketSnapshotService';
import {
  assessPublicationTimestampPlausibility,
  convertEasternWallClockToUtc,
  formatEasternReleaseLabel,
  formatUtcMsToEasternReleaseTime,
  parseExplicitUtcOrOffsetTimestamp,
  type DstDisambiguationPolicy,
  type EasternZoneAbbreviation,
  type EasternUtcOffsetLabel,
  type TimestampPlausibilityAssessment,
} from '../../services/releaseTimezoneService';
import type {
  EconomicReleaseDoc,
  PreReleaseForecastDoc,
  ReleaseCadence,
  ReleaseRevisionDoc,
  UsdIndicatorDefinition,
} from '../../types/macro';
import { AdminIndicatorSeedDryRunCard } from './AdminIndicatorSeedDryRunCard';
import {
  AdminOfficialPrefillPanel,
  type AdminOfficialPrefillApplyPayload,
} from './AdminOfficialPrefillPanel';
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

type AdminWorkflowMode =
  | 'schedule'
  | 'publish'
  | 'missing'
  | 'revise'
  | 'snapshots'
  | 'evaluate';

type LoadState<T> =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready'; data: T[]; fetchedAtIso: string }
  | { status: 'empty'; data: []; fetchedAtIso: string }
  | { status: 'error'; message: string };

type WriteFeedback =
  | { kind: 'idle' }
  | {
      kind: 'success';
      actionLabel: string;
      releaseId: string;
      revisionId?: string;
      detail: string;
    }
  | {
      kind: 'error';
      actionLabel: string;
      reason: string;
      message: string;
    };

const INDICATOR_BY_ID = new Map<string, UsdIndicatorDefinition>(
  USD_INDICATOR_REGISTRY.map((entry) => [entry.id, entry]),
);

const STRICT_NUMBER_PATTERN = /^[+-]?(?:\d+\.?\d*|\.\d+)$/;

type PublicationTimestampInputMode = 'eastern' | 'utc';

type ResolvedPublicationTimestamp =
  | {
      ok: true;
      utcMs: number;
      utcIso: string;
      easternIso: string;
      easternLabel: string;
      abbreviation: EasternZoneAbbreviation;
      utcOffset: EasternUtcOffsetLabel;
    }
  | { ok: false; message: string };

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

function formatReleaseTimestamps(ms: number | null): {
  utcIso: string;
  easternLabel: string;
} {
  if (ms === null) {
    return {
      utcIso: 'Unpublished',
      easternLabel: 'Unpublished',
    };
  }
  const formatted = formatUtcMsToEasternReleaseTime(ms);
  if (!formatted.ok) {
    return {
      utcIso: new Date(ms).toISOString(),
      easternLabel: 'Invalid timestamp',
    };
  }
  const { components, abbreviation, utcOffset, utcIso } = formatted;
  const pad = (n: number) => String(n).padStart(2, '0');
  const easternLabel = `${components.year}-${pad(components.month)}-${pad(components.day)} ${pad(components.hour)}:${pad(components.minute)} ${abbreviation} (${utcOffset})`;
  return { utcIso, easternLabel };
}

function parseStrictNumericInput(
  raw: string,
  fieldLabel: string,
): { ok: true; value: number } | { ok: false; message: string } {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return {
      ok: false,
      message: `${fieldLabel} is required (enter a finite number; numeric 0 is valid).`,
    };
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
      message: `${fieldLabel} must be finite (NaN/Infinity is not permitted).`,
    };
  }
  return { ok: true, value: normalizeNumericZero(parsed) };
}

function resolveEasternPublicationTimestamp(
  dateRaw: string,
  timeRaw: string,
  disambiguation: DstDisambiguationPolicy,
  contextLabel: string,
): ResolvedPublicationTimestamp {
  const dateTrimmed = dateRaw.trim();
  const timeTrimmed = timeRaw.trim();

  if (dateTrimmed.length === 0 && timeTrimmed.length === 0) {
    return {
      ok: false,
      message: `${contextLabel} date and time (America/New_York) are required (e.g. 2026-10-02 and 08:30).`,
    };
  }
  if (dateTrimmed.length === 0) {
    return {
      ok: false,
      message: `${contextLabel} date (ET, YYYY-MM-DD) is required.`,
    };
  }
  if (timeTrimmed.length === 0) {
    return {
      ok: false,
      message: `${contextLabel} time (America/New_York, HH:mm or HH:mm:ss) is required.`,
    };
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateTrimmed)) {
    return {
      ok: false,
      message: `${contextLabel} date (ET) must use format "YYYY-MM-DD" (e.g. 2026-10-02).`,
    };
  }
  if (/\s/.test(timeTrimmed)) {
    return {
      ok: false,
      message: `${contextLabel} time (America/New_York) must use "HH:mm" or "HH:mm:ss" without spaces or timezone suffixes.`,
    };
  }

  const converted = convertEasternWallClockToUtc(
    `${dateTrimmed} ${timeTrimmed}`,
    { disambiguation },
  );
  if (!converted.ok) {
    return { ok: false, message: converted.message };
  }

  return {
    ok: true,
    utcMs: converted.utcMs,
    utcIso: converted.utcIso,
    easternIso: converted.easternIso,
    easternLabel: formatEasternReleaseLabel(converted),
    abbreviation: converted.abbreviation,
    utcOffset: converted.utcOffset,
  };
}

function resolveStrictUtcPublicationTimestamp(
  rawInput: string,
): ResolvedPublicationTimestamp {
  const parsed = parseExplicitUtcOrOffsetTimestamp(rawInput);
  if (!parsed.ok) {
    return { ok: false, message: parsed.message };
  }
  return {
    ok: true,
    utcMs: parsed.utcMs,
    utcIso: parsed.utcIso,
    easternIso: parsed.easternIso,
    easternLabel: parsed.easternLabel,
    abbreviation: parsed.abbreviation,
    utcOffset: parsed.utcOffset,
  };
}

function toExistingReleaseSnapshot(
  release: EconomicReleaseDoc,
): ExistingReleaseSnapshot | null {
  const scheduledMs = timestampToMillis(release.scheduledReleaseUtc);
  if (scheduledMs === null) {
    return null;
  }
  return {
    id: release.id,
    indicatorId: release.indicatorId,
    indicatorCode: release.indicatorCode,
    referencePeriod: release.referencePeriod,
    scheduledReleaseUtcMs: scheduledMs,
    actualValue: preserveNullableNumber(release.actualValue),
    revisionNumber: release.revisionNumber,
    unitLabel: release.unitLabel,
    releaseStatus: release.releaseStatus,
  };
}

function getCadencePeriodHint(cadence: ReleaseCadence): string {
  if (cadence === 'Monthly') {
    return 'Monthly format: YYYY-MM (example: 2026-10)';
  }
  if (cadence === 'Quarterly') {
    return 'Quarterly format: YYYY-Qn (example: 2026-Q3)';
  }
  return 'Scheduled/Weekly ISO date format: YYYY-MM-DD (example: 2026-10-29)';
}

function getDefaultEasternTimeHint(def: UsdIndicatorDefinition): string {
  const match = /(\d{2}:\d{2})\s*ET/.exec(def.typicalReleaseEt);
  return match ? match[1] : '08:30';
}

function isSafeHttpsUrl(value: string | null | undefined): value is string {
  if (!value) {
    return false;
  }
  return validateHttpsSourceUrl(value).ok;
}

function formatWriteFailureMessage(failure: AdminReleaseWriteFailure): string {
  if (failure.reason === 'permission_denied') {
    return 'Firestore denied write permission under security rules or Admin marker checks. Verify email verification and Admin role; no retry was executed.';
  }
  if (failure.reason === 'stale_revision') {
    return `${failure.message} Latest releases have been refreshed from Firestore.`;
  }
  return failure.message;
}

function formatReleaseValue(value: number | null, unitLabel: string): string {
  if (value === null) {
    return 'Missing / N/A';
  }
  return `${String(normalizeNumericZero(value))} ${unitLabel}`;
}

interface PublicationPlausibilityPanelProps {
  assessment: TimestampPlausibilityAssessment;
  utcIso: string;
  easternLabel: string;
  checkboxId: string;
  isAcknowledged: boolean;
  isDisabled: boolean;
  variant: 'draft' | 'confirm';
  onToggleAcknowledgment?: (checked: boolean) => void;
}

function PublicationPlausibilityPanel({
  assessment,
  utcIso,
  easternLabel,
  checkboxId,
  isAcknowledged,
  isDisabled,
  variant,
  onToggleAcknowledgment,
}: PublicationPlausibilityPanelProps) {
  if (!assessment.hasWarnings) {
    return null;
  }

  const isHigh = assessment.hasHighSeverityWarnings;

  if (variant === 'confirm') {
    return (
      <div
        role="region"
        aria-label="Commit timestamp plausibility confirmation summary"
        className={`space-y-1.5 rounded-md border p-2.5 text-[11px] ${
          isHigh
            ? 'border-rose-500/70 bg-rose-950/60 text-rose-100'
            : 'border-amber-500/60 bg-amber-950/50 text-amber-100'
        }`}
      >
        <p className="font-semibold">
          {isHigh
            ? 'High-Severity Timestamp Warning Active'
            : 'Advisory Timestamp Notice'}
        </p>
        <p className="font-mono text-neutral-100">
          UTC: {utcIso} | ET: {easternLabel}
        </p>
        <ul className="list-disc space-y-1 pl-4 text-neutral-200">
          {assessment.warnings.map((warning) => (
            <li key={warning.code}>
              <span className="font-semibold">{warning.title}:</span>{' '}
              {warning.message}
            </li>
          ))}
        </ul>
        {assessment.requiresAcknowledgment && (
          <p className="font-semibold text-amber-200">
            {isAcknowledged
              ? `Acknowledged for ${utcIso} (ET: ${easternLabel}).`
              : 'Explicit high-severity warning acknowledgment is required before committing.'}
          </p>
        )}
      </div>
    );
  }

  return (
    <div
      role="region"
      aria-label="Publication timestamp plausibility warnings"
      className={`space-y-2.5 rounded-lg border p-3 text-xs ${
        isHigh
          ? 'border-rose-300 bg-rose-50 text-rose-950 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-100'
          : 'border-amber-300 bg-amber-50 text-amber-950 dark:border-amber-700/70 dark:bg-amber-950/30 dark:text-amber-100'
      }`}
    >
      <div className="flex items-start gap-2">
        {isHigh ? (
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-rose-700 dark:text-rose-300" />
        ) : (
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700 dark:text-amber-300" />
        )}
        <div className="min-w-0 flex-1 space-y-1">
          <p className="font-semibold">
            {isHigh
              ? 'High-Severity Publication Timestamp Warning'
              : 'Publication Timestamp Plausibility Notice'}
          </p>
          <p className="font-mono text-[11px] opacity-90">
            Timestamp under review — UTC: {utcIso} | ET: {easternLabel}
          </p>
        </div>
      </div>

      <ul className="space-y-1.5">
        {assessment.warnings.map((warning) => (
          <li
            key={warning.code}
            className="rounded-md border border-current/15 bg-white/70 px-2.5 py-2 dark:bg-neutral-950/50"
          >
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-mono text-[10px] font-bold uppercase tracking-wider">
                {warning.severity === 'high' ? 'High Severity' : 'Advisory'} ·{' '}
                {warning.code}
              </span>
              <span className="font-semibold">{warning.title}</span>
            </div>
            <p className="mt-1 text-[11px] leading-relaxed opacity-90">
              {warning.message}
            </p>
          </li>
        ))}
      </ul>

      {assessment.requiresAcknowledgment && onToggleAcknowledgment && (
        <label
          htmlFor={checkboxId}
          className="flex min-h-[44px] cursor-pointer items-start gap-2.5 rounded-md border border-rose-400/70 bg-white/85 px-2.5 py-2 text-[11px] font-medium leading-relaxed text-neutral-950 dark:border-rose-700 dark:bg-neutral-950/70 dark:text-neutral-100"
        >
          <input
            id={checkboxId}
            type="checkbox"
            checked={isAcknowledged}
            disabled={isDisabled}
            onChange={(e) => onToggleAcknowledgment(e.target.checked)}
            className="mt-0.5 h-4 w-4 shrink-0 accent-rose-700"
          />
          <span>
            I acknowledge the high-severity warning(s) above and confirm that{' '}
            <span className="font-mono font-semibold">{utcIso}</span> (
            <span className="font-mono font-semibold">{easternLabel}</span>) is
            the genuine official source publication timestamp.
          </span>
        </label>
      )}
    </div>
  );
}

export function AdminReleaseManagementView() {
  const {
    user,
    isConfigured,
    isAuthReady,
    isAuthenticated,
    isEmailVerified,
    isAdmin,
    adminStatus,
  } = useAuth();

  const isAuthorizedAdmin =
    isConfigured &&
    isAuthReady &&
    isAuthenticated &&
    isEmailVerified &&
    isAdmin;

  const activeUid =
    isAuthorizedAdmin && typeof user?.uid === 'string' && user.uid.length > 0
      ? user.uid
      : null;

  const activeUidRef = useRef<string | null>(activeUid);
  const workspaceEpochRef = useRef<number>(0);

  if (activeUidRef.current !== activeUid) {
    activeUidRef.current = activeUid;
    workspaceEpochRef.current += 1;
  }

  const isStaleAdminSession = useCallback(
    (expectedUid: string | null, expectedEpoch: number) =>
      activeUidRef.current !== expectedUid ||
      workspaceEpochRef.current !== expectedEpoch,
    [],
  );

  const [activeMode, setActiveMode] = useState<AdminWorkflowMode>('schedule');
  const [releasesState, setReleasesState] = useState<
    LoadState<EconomicReleaseDoc>
  >({ status: 'idle' });
  const [indicatorFilter, setIndicatorFilter] = useState<string>('all');

  const [inspectedReleaseId, setInspectedReleaseId] = useState<string | null>(
    null,
  );
  const [revisionsState, setRevisionsState] = useState<
    LoadState<ReleaseRevisionDoc>
  >({ status: 'idle' });

  // Stage E Admin States
  const [sharedSnapshotsState, setSharedSnapshotsState] =
    useState<SnapshotLoadState>({ status: 'idle' });
  const [lockedForecastsState, setLockedForecastsState] = useState<
    LoadState<PreReleaseForecastDoc>
  >({ status: 'idle' });
  const [verifiedOutcomesState, setVerifiedOutcomesState] =
    useState<EvaluationListState>({ status: 'idle' });
  const [verifiedSummariesState, setVerifiedSummariesState] =
    useState<AccuracySummaryListState>({ status: 'idle' });

  const [writeFeedback, setWriteFeedback] = useState<WriteFeedback>({
    kind: 'idle',
  });
  const [isSubmitting, setIsSubmitting] = useState(false);
  const submitLockRef = useRef(false);

  // Workflow A: Scheduled Release inputs
  const [scheduleIndicatorId, setScheduleIndicatorId] = useState<string>(
    USD_INDICATOR_REGISTRY[0]?.id ?? 'usd-nfp',
  );
  const [schedulePeriod, setSchedulePeriod] = useState<string>('');
  const [scheduleDate, setScheduleDate] = useState<string>('');
  const [scheduleTimeEt, setScheduleTimeEt] = useState<string>('08:30');
  const [scheduleDstPolicy, setScheduleDstPolicy] =
    useState<DstDisambiguationPolicy>('reject');
  const [schedulePreviewLocked, setSchedulePreviewLocked] = useState(false);

  // Workflow B: Publish Initial Actual inputs
  const [publishReleaseId, setPublishReleaseId] = useState<string>('');
  const [publishActualInput, setPublishActualInput] = useState<string>('');
  const [publishSourceUrlInput, setPublishSourceUrlInput] =
    useState<string>('');
  const [publishTimestampMode, setPublishTimestampMode] =
    useState<PublicationTimestampInputMode>('eastern');
  const [publishDateEt, setPublishDateEt] = useState<string>('');
  const [publishTimeEt, setPublishTimeEt] = useState<string>('');
  const [publishDstPolicy, setPublishDstPolicy] =
    useState<DstDisambiguationPolicy>('reject');
  const [publishSourceUtcInput, setPublishSourceUtcInput] =
    useState<string>('');
  const [publishWarningAckKey, setPublishWarningAckKey] = useState<
    string | null
  >(null);
  const [publishPreviewLocked, setPublishPreviewLocked] = useState(false);

  // Workflow C: Mark Missing selection
  const [missingReleaseId, setMissingReleaseId] = useState<string>('');
  const [missingPreviewLocked, setMissingPreviewLocked] = useState(false);

  // Workflow D: Record Official Revision inputs
  const [reviseReleaseId, setReviseReleaseId] = useState<string>('');
  const [reviseNewValueInput, setReviseNewValueInput] = useState<string>('');
  const [reviseSourceUrlInput, setReviseSourceUrlInput] = useState<string>('');
  const [reviseTimestampMode, setReviseTimestampMode] =
    useState<PublicationTimestampInputMode>('eastern');
  const [reviseDateEt, setReviseDateEt] = useState<string>('');
  const [reviseTimeEt, setReviseTimeEt] = useState<string>('');
  const [reviseDstPolicy, setReviseDstPolicy] =
    useState<DstDisambiguationPolicy>('reject');
  const [reviseSourceUtcInput, setReviseSourceUtcInput] = useState<string>('');
  const [reviseWarningAckKey, setReviseWarningAckKey] = useState<
    string | null
  >(null);
  const [reviseNoteInput, setReviseNoteInput] = useState<string>('');
  const [revisePreviewLocked, setRevisePreviewLocked] = useState(false);

  const loadReleases = useCallback(
    async (options?: { forceRefresh?: boolean }) => {
      if (!isAuthorizedAdmin) {
        return;
      }
      const reqUid = activeUidRef.current;
      const reqEpoch = workspaceEpochRef.current;
      setReleasesState({ status: 'loading' });
      const res = await fetchEconomicReleasesReadOnly({
        forceRefresh: options?.forceRefresh ?? false,
      });

      if (isStaleAdminSession(reqUid, reqEpoch)) {
        return;
      }

      if (res.status === 'ready') {
        setReleasesState({
          status: 'ready',
          data: res.data,
          fetchedAtIso: res.fetchedAtIso,
        });
      } else if (res.status === 'empty') {
        setReleasesState({
          status: 'empty',
          data: [],
          fetchedAtIso: res.fetchedAtIso,
        });
      } else {
        setReleasesState({
          status: 'error',
          message: res.message,
        });
      }
    },
    [isAuthorizedAdmin, isStaleAdminSession],
  );

  const loadRevisionsForRelease = useCallback(
    async (releaseId: string, options?: { forceRefresh?: boolean }) => {
      if (!isAuthorizedAdmin) {
        return;
      }
      const reqUid = activeUidRef.current;
      const reqEpoch = workspaceEpochRef.current;
      setInspectedReleaseId(releaseId);
      setRevisionsState({ status: 'loading' });
      const res = await fetchReleaseRevisionsReadOnly(releaseId, {
        forceRefresh: options?.forceRefresh ?? false,
      });

      if (isStaleAdminSession(reqUid, reqEpoch)) {
        return;
      }

      if (res.status === 'ready') {
        setRevisionsState({
          status: 'ready',
          data: res.data,
          fetchedAtIso: res.fetchedAtIso,
        });
      } else if (res.status === 'empty') {
        setRevisionsState({
          status: 'empty',
          data: [],
          fetchedAtIso: res.fetchedAtIso,
        });
      } else {
        setRevisionsState({
          status: 'error',
          message: res.message,
        });
      }
    },
    [isAuthorizedAdmin, isStaleAdminSession],
  );

  const loadSharedSnapshots = useCallback(async () => {
    if (!isAuthorizedAdmin) {
      return;
    }
    const reqUid = activeUidRef.current;
    const reqEpoch = workspaceEpochRef.current;
    setSharedSnapshotsState({ status: 'loading' });
    const res = await fetchSharedMarketSnapshots();
    if (isStaleAdminSession(reqUid, reqEpoch)) {
      return;
    }
    if (res.status === 'ready') {
      setSharedSnapshotsState({
        status: 'ready',
        data: res.data,
        fetchedAtIso: res.fetchedAtIso,
      });
    } else if (res.status === 'empty') {
      setSharedSnapshotsState({
        status: 'empty',
        data: [],
        fetchedAtIso: res.fetchedAtIso,
      });
    } else {
      setSharedSnapshotsState({
        status: 'error',
        message: res.message,
      });
    }
  }, [isAuthorizedAdmin, isStaleAdminSession]);

  const loadLockedForecastsForAdmin = useCallback(async () => {
    if (!isAuthorizedAdmin) {
      return;
    }
    const reqUid = activeUidRef.current;
    const reqEpoch = workspaceEpochRef.current;
    setLockedForecastsState({ status: 'loading' });
    const res = await fetchLockedForecastsForAdminEvaluation();
    if (isStaleAdminSession(reqUid, reqEpoch)) {
      return;
    }
    if (res.status === 'ready') {
      setLockedForecastsState({
        status: 'ready',
        data: res.data,
        fetchedAtIso: res.fetchedAtIso,
      });
    } else if (res.status === 'empty') {
      setLockedForecastsState({
        status: 'empty',
        data: [],
        fetchedAtIso: res.fetchedAtIso,
      });
    } else {
      setLockedForecastsState({
        status: 'error',
        message: res.message,
      });
    }
  }, [isAuthorizedAdmin, isStaleAdminSession]);

  const loadVerifiedOutcomes = useCallback(async () => {
    if (!isAuthorizedAdmin) {
      return;
    }
    const reqUid = activeUidRef.current;
    const reqEpoch = workspaceEpochRef.current;
    setVerifiedOutcomesState({ status: 'loading' });
    const res = await fetchVerifiedOutcomes();
    if (isStaleAdminSession(reqUid, reqEpoch)) {
      return;
    }
    if (res.status === 'ready') {
      setVerifiedOutcomesState({
        status: 'ready',
        data: res.data,
        fetchedAtIso: res.fetchedAtIso,
      });
    } else if (res.status === 'empty') {
      setVerifiedOutcomesState({
        status: 'empty',
        data: [],
        fetchedAtIso: res.fetchedAtIso,
      });
    } else {
      setVerifiedOutcomesState({
        status: 'error',
        message: res.message,
      });
    }
  }, [isAuthorizedAdmin, isStaleAdminSession]);

  const loadVerifiedSummaries = useCallback(async () => {
    if (!isAuthorizedAdmin) {
      return;
    }
    const reqUid = activeUidRef.current;
    const reqEpoch = workspaceEpochRef.current;
    setVerifiedSummariesState({ status: 'loading' });
    const res = await fetchVerifiedAccuracySummaries();
    if (isStaleAdminSession(reqUid, reqEpoch)) {
      return;
    }
    if (res.status === 'ready') {
      setVerifiedSummariesState({
        status: 'ready',
        data: res.data,
        fetchedAtIso: res.fetchedAtIso,
      });
    } else if (res.status === 'empty') {
      setVerifiedSummariesState({
        status: 'empty',
        data: [],
        fetchedAtIso: res.fetchedAtIso,
      });
    } else {
      setVerifiedSummariesState({
        status: 'error',
        message: res.message,
      });
    }
  }, [isAuthorizedAdmin, isStaleAdminSession]);

  useEffect(() => {
    submitLockRef.current = false;
    setIsSubmitting(false);
    if (isAuthorizedAdmin) {
      void loadReleases();
      void loadSharedSnapshots();
      void loadLockedForecastsForAdmin();
      void loadVerifiedOutcomes();
      void loadVerifiedSummaries();
    } else {
      setReleasesState({ status: 'idle' });
      setRevisionsState({ status: 'idle' });
      setInspectedReleaseId(null);
      setSharedSnapshotsState({ status: 'idle' });
      setLockedForecastsState({ status: 'idle' });
      setVerifiedOutcomesState({ status: 'idle' });
      setVerifiedSummariesState({ status: 'idle' });
      setWriteFeedback({ kind: 'idle' });
    }
    return () => {
      workspaceEpochRef.current += 1;
      submitLockRef.current = false;
    };
  }, [
    isAuthorizedAdmin,
    activeUid,
    loadReleases,
    loadSharedSnapshots,
    loadLockedForecastsForAdmin,
    loadVerifiedOutcomes,
    loadVerifiedSummaries,
  ]);

  const allReleases = useMemo(
    () => (releasesState.status === 'ready' ? releasesState.data : []),
    [releasesState],
  );

  const filteredReleases = useMemo(() => {
    if (indicatorFilter === 'all') {
      return allReleases;
    }
    return allReleases.filter((r) => r.indicatorId === indicatorFilter);
  }, [allReleases, indicatorFilter]);

  const publishEligibleReleases = useMemo(
    () =>
      allReleases.filter(
        (r) =>
          (r.releaseStatus === 'scheduled' || r.releaseStatus === 'missing') &&
          preserveNullableNumber(r.actualValue) === null &&
          r.revisionNumber === 0,
      ),
    [allReleases],
  );

  const missingEligibleReleases = useMemo(
    () =>
      allReleases.filter(
        (r) =>
          r.releaseStatus === 'scheduled' &&
          preserveNullableNumber(r.actualValue) === null,
      ),
    [allReleases],
  );

  const reviseEligibleReleases = useMemo(
    () =>
      allReleases.filter(
        (r) =>
          (r.releaseStatus === 'released' || r.releaseStatus === 'revised') &&
          preserveNullableNumber(r.actualValue) !== null,
      ),
    [allReleases],
  );

  // Auto-select first eligible release when none is selected or selection becomes stale
  useEffect(() => {
    if (
      publishEligibleReleases.length > 0 &&
      !publishEligibleReleases.some((r) => r.id === publishReleaseId)
    ) {
      setPublishReleaseId(publishEligibleReleases[0].id);
      setPublishPreviewLocked(false);
      setPublishWarningAckKey(null);
    } else if (publishEligibleReleases.length === 0 && publishReleaseId !== '') {
      setPublishReleaseId('');
      setPublishPreviewLocked(false);
      setPublishWarningAckKey(null);
    }
  }, [publishEligibleReleases, publishReleaseId]);

  useEffect(() => {
    if (
      missingEligibleReleases.length > 0 &&
      !missingEligibleReleases.some((r) => r.id === missingReleaseId)
    ) {
      setMissingReleaseId(missingEligibleReleases[0].id);
      setMissingPreviewLocked(false);
    } else if (missingEligibleReleases.length === 0 && missingReleaseId !== '') {
      setMissingReleaseId('');
      setMissingPreviewLocked(false);
    }
  }, [missingEligibleReleases, missingReleaseId]);

  useEffect(() => {
    if (
      reviseEligibleReleases.length > 0 &&
      !reviseEligibleReleases.some((r) => r.id === reviseReleaseId)
    ) {
      setReviseReleaseId(reviseEligibleReleases[0].id);
      setRevisePreviewLocked(false);
      setReviseWarningAckKey(null);
    } else if (reviseEligibleReleases.length === 0 && reviseReleaseId !== '') {
      setReviseReleaseId('');
      setRevisePreviewLocked(false);
      setReviseWarningAckKey(null);
    }
  }, [reviseEligibleReleases, reviseReleaseId]);

  // Automatically fetch revision history when inspecting/selecting a release in Revision mode
  useEffect(() => {
    if (isAuthorizedAdmin && activeMode === 'revise' && reviseReleaseId) {
      void loadRevisionsForRelease(reviseReleaseId);
    }
  }, [isAuthorizedAdmin, activeMode, reviseReleaseId, loadRevisionsForRelease]);

  // Derived Schedule Draft Preview via Stage C2-A pure builder
  const selectedScheduleIndicator = useMemo(
    () =>
      INDICATOR_BY_ID.get(scheduleIndicatorId) ?? USD_INDICATOR_REGISTRY[0],
    [scheduleIndicatorId],
  );

  const scheduleValidation = useMemo(() => {
    if (!schedulePeriod.trim() || !scheduleDate.trim() || !scheduleTimeEt.trim()) {
      return null;
    }
    return buildScheduledReleasePayload({
      indicatorId: scheduleIndicatorId,
      referencePeriod: schedulePeriod.trim(),
      easternReleaseTime: `${scheduleDate.trim()} ${scheduleTimeEt.trim()}`,
      disambiguation: scheduleDstPolicy,
    });
  }, [
    scheduleIndicatorId,
    schedulePeriod,
    scheduleDate,
    scheduleTimeEt,
    scheduleDstPolicy,
  ]);

  // Derived Publish Draft Preview via Stage C2-A pure builder
  const selectedPublishRelease = useMemo(
    () => publishEligibleReleases.find((r) => r.id === publishReleaseId) ?? null,
    [publishEligibleReleases, publishReleaseId],
  );

  const publishTimestampResolution = useMemo(() => {
    if (publishTimestampMode === 'eastern') {
      return resolveEasternPublicationTimestamp(
        publishDateEt,
        publishTimeEt,
        publishDstPolicy,
        'Official source publication',
      );
    }
    return resolveStrictUtcPublicationTimestamp(publishSourceUtcInput);
  }, [
    publishTimestampMode,
    publishDateEt,
    publishTimeEt,
    publishDstPolicy,
    publishSourceUtcInput,
  ]);

  const currentUtcMs = Date.now();

  const publishScheduledMs = selectedPublishRelease
    ? timestampToMillis(selectedPublishRelease.scheduledReleaseUtc)
    : null;

  const publishPlausibility = useMemo(() => {
    if (!publishTimestampResolution.ok || publishScheduledMs === null) {
      return null;
    }
    return assessPublicationTimestampPlausibility({
      sourcePublishedUtcMs: publishTimestampResolution.utcMs,
      scheduledReleaseUtcMs: publishScheduledMs,
      nowUtcMs: currentUtcMs,
      workflowType: 'initial_publish',
    });
  }, [publishTimestampResolution, publishScheduledMs, currentUtcMs]);

  const publishExpectedAckKey =
    selectedPublishRelease && publishPlausibility?.acknowledgmentSignature
      ? `${selectedPublishRelease.id}|${publishPlausibility.acknowledgmentSignature}`
      : null;

  const publishWarningsAcknowledged =
    publishExpectedAckKey !== null &&
    publishWarningAckKey === publishExpectedAckKey;

  const publishBlockedByWarningAck = Boolean(
    publishPlausibility?.requiresAcknowledgment && !publishWarningsAcknowledged,
  );

  const publishValidation = useMemo(() => {
    if (!selectedPublishRelease) {
      return null;
    }
    const snapshot = toExistingReleaseSnapshot(selectedPublishRelease);
    if (!snapshot) {
      return {
        ok: false as const,
        message: 'Selected release has invalid scheduledReleaseUtc metadata.',
      };
    }
    const numericCheck = parseStrictNumericInput(
      publishActualInput,
      'Official actual value',
    );
    if (!numericCheck.ok) {
      return { ok: false as const, message: numericCheck.message };
    }
    if (!publishTimestampResolution.ok) {
      return { ok: false as const, message: publishTimestampResolution.message };
    }
    const built = buildInitialPublicationPayload(snapshot, {
      actualValue: numericCheck.value,
      sourcePublishedUtcMs: publishTimestampResolution.utcMs,
      collectedUtcMs: snapshot.scheduledReleaseUtcMs,
      sourceUrl: publishSourceUrlInput,
    });
    if (!built.ok) {
      return { ok: false as const, message: built.error.message };
    }
    return {
      ok: true as const,
      build: built.data,
      parsedUtc: publishTimestampResolution,
      release: selectedPublishRelease,
    };
  }, [
    selectedPublishRelease,
    publishActualInput,
    publishSourceUrlInput,
    publishTimestampResolution,
  ]);

  // Derived Missing Draft Preview via Stage C2-A pure builder
  const selectedMissingRelease = useMemo(
    () => missingEligibleReleases.find((r) => r.id === missingReleaseId) ?? null,
    [missingEligibleReleases, missingReleaseId],
  );

  const missingValidation = useMemo(() => {
    if (!selectedMissingRelease) {
      return null;
    }
    const snapshot = toExistingReleaseSnapshot(selectedMissingRelease);
    if (!snapshot) {
      return {
        ok: false as const,
        message: 'Selected release has invalid scheduledReleaseUtc metadata.',
      };
    }
    const built = buildMissingReleasePayload(snapshot, {
      collectedUtcMs: snapshot.scheduledReleaseUtcMs,
    });
    if (!built.ok) {
      return { ok: false as const, message: built.error.message };
    }
    return {
      ok: true as const,
      build: built.data,
      release: selectedMissingRelease,
    };
  }, [selectedMissingRelease]);

  // Derived Revision Draft Preview via Stage C2-A pure builder
  const selectedReviseRelease = useMemo(
    () => reviseEligibleReleases.find((r) => r.id === reviseReleaseId) ?? null,
    [reviseEligibleReleases, reviseReleaseId],
  );

  const reviseTimestampResolution = useMemo(() => {
    if (reviseTimestampMode === 'eastern') {
      return resolveEasternPublicationTimestamp(
        reviseDateEt,
        reviseTimeEt,
        reviseDstPolicy,
        'Revision publication',
      );
    }
    return resolveStrictUtcPublicationTimestamp(reviseSourceUtcInput);
  }, [
    reviseTimestampMode,
    reviseDateEt,
    reviseTimeEt,
    reviseDstPolicy,
    reviseSourceUtcInput,
  ]);

  const reviseScheduledMs = selectedReviseRelease
    ? timestampToMillis(selectedReviseRelease.scheduledReleaseUtc)
    : null;

  const revisePlausibility = useMemo(() => {
    if (!reviseTimestampResolution.ok || reviseScheduledMs === null) {
      return null;
    }
    return assessPublicationTimestampPlausibility({
      sourcePublishedUtcMs: reviseTimestampResolution.utcMs,
      scheduledReleaseUtcMs: reviseScheduledMs,
      nowUtcMs: currentUtcMs,
      workflowType: 'revision',
    });
  }, [reviseTimestampResolution, reviseScheduledMs, currentUtcMs]);

  const reviseExpectedAckKey =
    selectedReviseRelease && revisePlausibility?.acknowledgmentSignature
      ? `${selectedReviseRelease.id}|${revisePlausibility.acknowledgmentSignature}`
      : null;

  const reviseWarningsAcknowledged =
    reviseExpectedAckKey !== null &&
    reviseWarningAckKey === reviseExpectedAckKey;

  const reviseBlockedByWarningAck = Boolean(
    revisePlausibility?.requiresAcknowledgment && !reviseWarningsAcknowledged,
  );

  const reviseValidation = useMemo(() => {
    if (!selectedReviseRelease) {
      return null;
    }
    const snapshot = toExistingReleaseSnapshot(selectedReviseRelease);
    if (!snapshot) {
      return {
        ok: false as const,
        message: 'Selected release has invalid scheduledReleaseUtc metadata.',
      };
    }
    const numericCheck = parseStrictNumericInput(
      reviseNewValueInput,
      'Revised official value',
    );
    if (!numericCheck.ok) {
      return { ok: false as const, message: numericCheck.message };
    }
    if (!reviseTimestampResolution.ok) {
      return { ok: false as const, message: reviseTimestampResolution.message };
    }
    const trimmedNote = reviseNoteInput.trim();
    if (trimmedNote.length === 0) {
      return {
        ok: false as const,
        message:
          'Official revision note is required for the immutable audit log.',
      };
    }
    if (trimmedNote.length > MAX_REVISION_NOTE_LENGTH) {
      return {
        ok: false as const,
        message: `Revision note must not exceed ${MAX_REVISION_NOTE_LENGTH} characters.`,
      };
    }

    const built = buildOfficialRevisionPayloads(snapshot, {
      newValue: numericCheck.value,
      sourcePublishedUtcMs: reviseTimestampResolution.utcMs,
      collectedUtcMs: snapshot.scheduledReleaseUtcMs,
      sourceUrl: reviseSourceUrlInput,
      revisionNote: trimmedNote,
      expectedNextRevisionNumber: snapshot.revisionNumber + 1,
    });
    if (!built.ok) {
      return { ok: false as const, message: built.error.message };
    }
    return {
      ok: true as const,
      build: built.data,
      parsedUtc: reviseTimestampResolution,
      release: selectedReviseRelease,
    };
  }, [
    selectedReviseRelease,
    reviseNewValueInput,
    reviseSourceUrlInput,
    reviseTimestampResolution,
    reviseNoteInput,
  ]);

  const handleConfirmCreateSchedule = async () => {
    if (
      !isAuthorizedAdmin ||
      submitLockRef.current ||
      isSubmitting ||
      !schedulePreviewLocked ||
      !scheduleValidation?.ok
    ) {
      return;
    }

    submitLockRef.current = true;
    setIsSubmitting(true);
    setWriteFeedback({ kind: 'idle' });

    try {
      const result = await createScheduledRelease({
        indicatorId: scheduleIndicatorId,
        referencePeriod: schedulePeriod.trim(),
        easternReleaseTime: `${scheduleDate.trim()} ${scheduleTimeEt.trim()}`,
        disambiguation: scheduleDstPolicy,
        confirmWrite: true,
      });

      if (!result.ok || result.committed !== true) {
        setWriteFeedback({
          kind: 'error',
          actionLabel: 'Create Scheduled Release',
          reason: result.reason,
          message: formatWriteFailureMessage(result),
        });
        return;
      }

      setSchedulePreviewLocked(false);
      setSchedulePeriod('');
      setScheduleDate('');
      setWriteFeedback({
        kind: 'success',
        actionLabel: 'Scheduled Release Created',
        releaseId: result.releaseId,
        detail:
          'Verified on server with status "scheduled", no published actual yet, and revision #0.',
      });
      await loadReleases({ forceRefresh: true });
    } finally {
      submitLockRef.current = false;
      setIsSubmitting(false);
    }
  };

  const handleConfirmPublishInitial = async () => {
    if (
      !isAuthorizedAdmin ||
      submitLockRef.current ||
      isSubmitting ||
      !publishPreviewLocked ||
      !publishValidation?.ok ||
      publishBlockedByWarningAck
    ) {
      return;
    }

    submitLockRef.current = true;
    setIsSubmitting(true);
    setWriteFeedback({ kind: 'idle' });

    try {
      const { build, parsedUtc, release } = publishValidation;
      const result = await publishInitialRelease({
        indicatorId: release.indicatorId,
        referencePeriod: release.referencePeriod,
        actualValue: build.patch.actualValue,
        sourcePublishedUtcMs: parsedUtc.utcMs,
        sourceUrl: build.patch.sourceUrl,
        confirmWrite: true,
      });

      if (!result.ok || result.committed !== true) {
        setWriteFeedback({
          kind: 'error',
          actionLabel: 'Publish Official Actual',
          reason: result.reason,
          message: formatWriteFailureMessage(result),
        });
        if (result.reason === 'stale_revision') {
          await loadReleases({ forceRefresh: true });
        }
        return;
      }

      setPublishPreviewLocked(false);
      setPublishWarningAckKey(null);
      setPublishActualInput('');
      setPublishSourceUrlInput('');
      setPublishDateEt('');
      setPublishTimeEt('');
      setPublishDstPolicy('reject');
      setPublishSourceUtcInput('');
      setWriteFeedback({
        kind: 'success',
        actionLabel: 'Official Actual Published',
        releaseId: result.releaseId,
        detail: `Verified on server: ${String(normalizeNumericZero(build.patch.actualValue))} ${release.unitLabel}, status "released", scheduled release timestamp preserved.`,
      });
      await loadReleases({ forceRefresh: true });
    } finally {
      submitLockRef.current = false;
      setIsSubmitting(false);
    }
  };

  const handleApplyPublishPrefill = useCallback(
    (payload: AdminOfficialPrefillApplyPayload) => {
      if (
        !isAuthorizedAdmin ||
        isSubmitting ||
        submitLockRef.current ||
        !selectedPublishRelease ||
        selectedPublishRelease.id !== payload.releaseId
      ) {
        return;
      }
      setPublishActualInput(payload.actualValueText);
      setPublishSourceUrlInput(payload.sourceUrl);
      setPublishPreviewLocked(false);
      setWriteFeedback({ kind: 'idle' });
    },
    [isAuthorizedAdmin, isSubmitting, selectedPublishRelease],
  );

  const handleConfirmMarkMissing = async () => {
    if (
      !isAuthorizedAdmin ||
      submitLockRef.current ||
      isSubmitting ||
      !missingPreviewLocked ||
      !missingValidation?.ok
    ) {
      return;
    }

    submitLockRef.current = true;
    setIsSubmitting(true);
    setWriteFeedback({ kind: 'idle' });

    try {
      const { release } = missingValidation;
      const result = await markReleaseMissing({
        indicatorId: release.indicatorId,
        referencePeriod: release.referencePeriod,
        confirmWrite: true,
      });

      if (!result.ok || result.committed !== true) {
        setWriteFeedback({
          kind: 'error',
          actionLabel: 'Mark Release Missing',
          reason: result.reason,
          message: formatWriteFailureMessage(result),
        });
        if (result.reason === 'stale_revision') {
          await loadReleases({ forceRefresh: true });
        }
        return;
      }

      setMissingPreviewLocked(false);
      setWriteFeedback({
        kind: 'success',
        actionLabel: 'Release Marked Missing',
        releaseId: result.releaseId,
        detail:
          'Verified on server: status updated to "missing", no numeric actual recorded, and scheduled release timestamp preserved.',
      });
      await loadReleases({ forceRefresh: true });
    } finally {
      submitLockRef.current = false;
      setIsSubmitting(false);
    }
  };

  const handleConfirmRecordRevision = async () => {
    if (
      !isAuthorizedAdmin ||
      submitLockRef.current ||
      isSubmitting ||
      !revisePreviewLocked ||
      !reviseValidation?.ok ||
      reviseBlockedByWarningAck
    ) {
      return;
    }

    submitLockRef.current = true;
    setIsSubmitting(true);
    setWriteFeedback({ kind: 'idle' });

    try {
      const { build, parsedUtc, release } = reviseValidation;
      const result = await recordOfficialRevision({
        indicatorId: release.indicatorId,
        referencePeriod: release.referencePeriod,
        newValue: build.revisionPayload.newValue,
        sourcePublishedUtcMs: parsedUtc.utcMs,
        sourceUrl: build.revisionPayload.sourceUrl,
        revisionNote: build.revisionPayload.revisionNote,
        expectedCurrentRevisionNumber: release.revisionNumber,
        expectedNextRevisionNumber: build.revisionPayload.revisionNumber,
        confirmWrite: true,
      });

      if (!result.ok || result.committed !== true) {
        setWriteFeedback({
          kind: 'error',
          actionLabel: 'Record Official Revision',
          reason: result.reason,
          message: formatWriteFailureMessage(result),
        });
        if (
          result.reason === 'stale_revision' ||
          result.reason === 'duplicate_revision'
        ) {
          await loadReleases({ forceRefresh: true });
          await loadRevisionsForRelease(release.id, { forceRefresh: true });
        }
        return;
      }

      setRevisePreviewLocked(false);
      setReviseWarningAckKey(null);
      setReviseNewValueInput('');
      setReviseSourceUrlInput('');
      setReviseDateEt('');
      setReviseTimeEt('');
      setReviseDstPolicy('reject');
      setReviseSourceUtcInput('');
      setReviseNoteInput('');
      setWriteFeedback({
        kind: 'success',
        actionLabel: 'Official Revision Recorded',
        releaseId: result.releaseId,
        revisionId: result.revisionId,
        detail: `Verified atomic revision (${result.revisionId}): ${String(normalizeNumericZero(build.revisionPayload.previousValue))} -> ${String(normalizeNumericZero(build.revisionPayload.newValue))} ${release.unitLabel}.`,
      });
      await loadReleases({ forceRefresh: true });
      await loadRevisionsForRelease(result.releaseId, { forceRefresh: true });
    } finally {
      submitLockRef.current = false;
      setIsSubmitting(false);
    }
  };

  const handleCreateSharedSnapshot = async (
    input: CreateSharedMarketSnapshotInput,
  ): Promise<MarketSnapshotMutationResult> => {
    if (submitLockRef.current) {
      return {
        ok: false,
        committed: false,
        reason: 'conflict',
        message: 'Another admin mutation is currently in progress.',
        snapshotId: null,
      };
    }
    submitLockRef.current = true;
    setIsSubmitting(true);
    const reqUid = activeUidRef.current;
    const reqEpoch = workspaceEpochRef.current;
    try {
      const result = await createSharedMarketSnapshot(input);
      if (isStaleAdminSession(reqUid, reqEpoch)) {
        return {
          ok: false,
          committed: 'unverified',
          reason: 'conflict',
          message: 'Admin session changed while snapshot write was in progress.',
          snapshotId: null,
        };
      }
      if (result.ok) {
        await loadSharedSnapshots();
      }
      return result;
    } finally {
      if (!isStaleAdminSession(reqUid, reqEpoch)) {
        submitLockRef.current = false;
        setIsSubmitting(false);
      }
    }
  };

  const handleBackfillSharedSnapshot = async (
    input: BackfillSharedMarketSnapshotInput,
  ): Promise<MarketSnapshotMutationResult> => {
    if (submitLockRef.current) {
      return {
        ok: false,
        committed: false,
        reason: 'conflict',
        message: 'Another admin mutation is currently in progress.',
        snapshotId: input.snapshotId,
      };
    }
    submitLockRef.current = true;
    setIsSubmitting(true);
    const reqUid = activeUidRef.current;
    const reqEpoch = workspaceEpochRef.current;
    try {
      const result = await backfillSharedMarketSnapshot(input);
      if (isStaleAdminSession(reqUid, reqEpoch)) {
        return {
          ok: false,
          committed: 'unverified',
          reason: 'conflict',
          message: 'Admin session changed while backfill was in progress.',
          snapshotId: input.snapshotId,
        };
      }
      if (result.ok || result.reason === 'conflict') {
        await loadSharedSnapshots();
      }
      return result;
    } finally {
      if (!isStaleAdminSession(reqUid, reqEpoch)) {
        submitLockRef.current = false;
        setIsSubmitting(false);
      }
    }
  };

  const handlePersistVerifiedOutcome = async (
    input: EvaluateVerifiedOutcomeInput,
  ): Promise<EvaluationMutationResult> => {
    if (submitLockRef.current) {
      return {
        ok: false,
        committed: false,
        reason: 'validation_error',
        message: 'Another admin mutation is currently in progress.',
        evaluationId: null,
      };
    }
    submitLockRef.current = true;
    setIsSubmitting(true);
    const reqUid = activeUidRef.current;
    const reqEpoch = workspaceEpochRef.current;
    try {
      const result = await evaluateAndPersistVerifiedOutcome(input);
      if (isStaleAdminSession(reqUid, reqEpoch)) {
        return {
          ok: false,
          committed: 'unverified',
          reason: 'verification_failed',
          message: 'Admin session changed while evaluation was in progress.',
          evaluationId: null,
        };
      }
      if (result.ok || result.reason === 'duplicate_evaluation') {
        await loadVerifiedOutcomes();
      }
      return result;
    } finally {
      if (!isStaleAdminSession(reqUid, reqEpoch)) {
        submitLockRef.current = false;
        setIsSubmitting(false);
      }
    }
  };

  const handleRecomputeVerifiedSummaries = async (
    input: RecomputeAccuracySummariesInput,
  ): Promise<AccuracySummaryRecomputeResult> => {
    if (submitLockRef.current) {
      return {
        ok: false,
        committed: false,
        partialSuccess: false,
        reason: 'validation_error',
        message: 'Another admin mutation is currently in progress.',
        collection: 'verified_accuracy_summaries',
        sourceEvaluationCount: 0,
        committedCount: 0,
        failedCount: 0,
        succeededSummaries: [],
        failedSummaries: [],
      };
    }
    submitLockRef.current = true;
    setIsSubmitting(true);
    const reqUid = activeUidRef.current;
    const reqEpoch = workspaceEpochRef.current;
    try {
      const result = await recomputeVerifiedAccuracySummaries(input);
      if (isStaleAdminSession(reqUid, reqEpoch)) {
        return {
          ok: false,
          committed: 'unverified',
          partialSuccess: false,
          reason: 'verification_failed',
          message: 'Admin session changed while summary recomputation ran.',
          collection: 'verified_accuracy_summaries',
          sourceEvaluationCount: 0,
          committedCount: 0,
          failedCount: 0,
          succeededSummaries: [],
          failedSummaries: [],
        };
      }
      await loadVerifiedSummaries();
      return result;
    } finally {
      if (!isStaleAdminSession(reqUid, reqEpoch)) {
        submitLockRef.current = false;
        setIsSubmitting(false);
      }
    }
  };

  // Strict authorization gate inside view: non-admins never see write controls or trigger Firestore writes
  if (!isAuthorizedAdmin) {
    return (
      <section
        aria-label="Admin Release Management Access Control"
        className="rounded-xl border border-neutral-200 bg-white p-6 dark:border-neutral-800 dark:bg-neutral-950"
      >
        <div className="flex items-start gap-3">
          <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-amber-700 dark:text-amber-400" />
          <div className="min-w-0 space-y-2">
            <p className="font-mono text-xs font-semibold tracking-wider text-amber-700 uppercase dark:text-amber-400">
              ADMIN ACCESS REQUIRED
            </p>
            <h2 className="font-display text-lg font-bold text-neutral-950 dark:text-white">
              Official Economic Release Management Restricted
            </h2>
            <p className="text-sm leading-relaxed text-neutral-700 dark:text-neutral-300">
              {!isConfigured
                ? 'Firebase client configuration is not active in this environment.'
                : !isAuthReady
                  ? 'Verifying Firebase authentication and Admin status...'
                  : !isAuthenticated
                    ? 'Sign in with an email-verified Admin account to view and manage official economic releases.'
                    : !isEmailVerified
                      ? 'Email verification is required in your active Firebase ID token before accessing Admin release tools.'
                      : `Current account status (${adminStatus}) does not grant Admin write authorization for official economic releases.`}
            </p>
          </div>
        </div>
      </section>
    );
  }

  return (
    <div className="space-y-6">
      {/* Admin Header & Mode Navigation */}
      <section
        aria-label="Admin Economic Release Management Header"
        className="rounded-xl border border-neutral-200 bg-white p-5 sm:p-6 dark:border-neutral-800 dark:bg-neutral-950"
      >
        <div className="flex flex-col justify-between gap-4 border-b border-neutral-200 pb-5 sm:flex-row sm:items-center dark:border-neutral-800">
          <div className="min-w-0">
            <p className="font-mono text-xs font-semibold tracking-wider text-amber-700 uppercase dark:text-amber-400">
              OPHICIALFX ADMIN CONSOLE · ECONOMIC RELEASES
            </p>
            <h2 className="mt-1 font-display text-xl font-bold text-neutral-950 sm:text-2xl dark:text-white">
              Economic Release Management
            </h2>
            <p className="mt-1 text-sm text-neutral-600 dark:text-neutral-300">
              Schedule ET-to-UTC windows, publish official observations, mark missing releases without zero substitution, and record immutable revisions.
            </p>
          </div>

          <button
            type="button"
            onClick={() => {
              void loadReleases({ forceRefresh: true });
              if (inspectedReleaseId) {
                void loadRevisionsForRelease(inspectedReleaseId, {
                  forceRefresh: true,
                });
              }
            }}
            disabled={releasesState.status === 'loading' || isSubmitting}
            className="inline-flex min-h-[44px] shrink-0 items-center justify-center gap-2 rounded-lg border border-neutral-300 bg-white px-4 py-2.5 text-sm font-medium text-neutral-900 transition-colors hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-amber-600 disabled:cursor-not-allowed disabled:opacity-60 dark:border-neutral-700 dark:bg-neutral-900 dark:text-white dark:hover:bg-neutral-800"
          >
            <RefreshCw
              className={`h-4 w-4 shrink-0 ${
                releasesState.status === 'loading' ? 'animate-spin' : ''
              }`}
            />
            <span>Refresh Releases</span>
          </button>
        </div>

        {/* Workflow Mode Tabs (4 Stage C Release Tabs + 2 Stage E Snapshot & Evaluation Tabs) */}
        <div
          role="tablist"
          aria-label="Admin Release Workflows"
          className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6"
        >
          {(
            [
              {
                id: 'schedule',
                label: 'Scheduled Releases',
                countLabel: `${allReleases.filter((r) => r.releaseStatus === 'scheduled').length} scheduled`,
              },
              {
                id: 'publish',
                label: 'Publish Official Actual',
                countLabel: `${publishEligibleReleases.length} awaiting`,
              },
              {
                id: 'missing',
                label: 'Mark Missing',
                countLabel: `${missingEligibleReleases.length} eligible`,
              },
              {
                id: 'revise',
                label: 'Record Official Revision',
                countLabel: `${reviseEligibleReleases.length} released`,
              },
              {
                id: 'snapshots',
                label: 'Shared Market Snapshots',
                countLabel:
                  sharedSnapshotsState.status === 'ready'
                    ? `${sharedSnapshotsState.data.length} snapshots`
                    : '0 snapshots',
              },
              {
                id: 'evaluate',
                label: 'Verified Outcomes & Accuracy',
                countLabel:
                  verifiedOutcomesState.status === 'ready'
                    ? `${verifiedOutcomesState.data.length} outcomes`
                    : '0 outcomes',
              },
            ] as const
          ).map((tab) => {
            const isSelected = activeMode === tab.id;
            return (
              <button
                key={tab.id}
                role="tab"
                type="button"
                aria-selected={isSelected}
                onClick={() => {
                  setActiveMode(tab.id);
                  setWriteFeedback({ kind: 'idle' });
                }}
                className={`flex min-h-[44px] flex-col items-start justify-center rounded-lg border px-3.5 py-2 text-left transition-colors focus-visible:outline-2 focus-visible:outline-amber-600 ${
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

      {/* Write Status Feedback Banner */}
      {writeFeedback.kind === 'success' && (
        <div
          role="status"
          className="rounded-xl border border-emerald-300 bg-emerald-50 p-4 text-sm text-emerald-950 dark:border-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-100"
        >
          <div className="flex items-start gap-2.5">
            <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-700 dark:text-emerald-400" />
            <div className="min-w-0 flex-1 space-y-1">
              <p className="font-semibold">
                {writeFeedback.actionLabel} ·{' '}
                <span className="font-mono">{writeFeedback.releaseId}</span>
                {writeFeedback.revisionId
                  ? ` (${writeFeedback.revisionId})`
                  : ''}
              </p>
              <p className="text-xs leading-relaxed text-emerald-900 dark:text-emerald-200">
                {writeFeedback.detail}
              </p>
            </div>
          </div>
        </div>
      )}

      {writeFeedback.kind === 'error' && (
        <div
          role="alert"
          className="rounded-xl border border-rose-300 bg-rose-50 p-4 text-sm text-rose-950 dark:border-rose-800 dark:bg-rose-950/30 dark:text-rose-100"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-rose-700 dark:text-rose-400" />
            <div className="min-w-0 flex-1 space-y-1">
              <p className="font-semibold">
                {writeFeedback.actionLabel} Blocked ({writeFeedback.reason})
              </p>
              <p className="text-xs leading-relaxed text-rose-900 dark:text-rose-200">
                {writeFeedback.message}
              </p>
            </div>
          </div>
        </div>
      )}

      {activeMode === 'snapshots' && activeUid && (
        <StageESnapshotPanel
          mode="admin"
          currentUid={activeUid}
          releases={allReleases}
          primarySnapshotsState={sharedSnapshotsState}
          isSubmitting={isSubmitting}
          onRefreshSnapshots={() => void loadSharedSnapshots()}
          onCreateSnapshot={(input) =>
            handleCreateSharedSnapshot(input as CreateSharedMarketSnapshotInput)
          }
          onBackfillSnapshot={(input) =>
            handleBackfillSharedSnapshot(
              input as BackfillSharedMarketSnapshotInput,
            )
          }
        />
      )}

      {activeMode === 'evaluate' && activeUid && (
        <div className="space-y-6">
          {lockedForecastsState.status === 'error' && (
            <div
              role="alert"
              className="rounded-xl border border-rose-300 bg-rose-50 p-4 text-xs text-rose-900 dark:border-rose-800 dark:bg-rose-950/30 dark:text-rose-200"
            >
              {lockedForecastsState.message}
            </div>
          )}

          <StageEEvaluationPanel
            mode="admin"
            currentUid={activeUid}
            lockedForecasts={
              lockedForecastsState.status === 'ready'
                ? lockedForecastsState.data
                : []
            }
            releases={allReleases}
            sharedSnapshots={
              sharedSnapshotsState.status === 'ready'
                ? sharedSnapshotsState.data
                : []
            }
            evaluationsState={verifiedOutcomesState}
            isSubmitting={isSubmitting}
            onRefreshEvaluations={() => {
              void loadLockedForecastsForAdmin();
              void loadSharedSnapshots();
              void loadVerifiedOutcomes();
            }}
            onPersistEvaluation={(input) =>
              handlePersistVerifiedOutcome(
                input as EvaluateVerifiedOutcomeInput,
              )
            }
          />

          <StageEAccuracyPanel
            mode="admin"
            currentUid={activeUid}
            primarySummariesState={verifiedSummariesState}
            isSubmitting={isSubmitting}
            onRefreshSummaries={() => void loadVerifiedSummaries()}
            onRecomputeSummaries={handleRecomputeVerifiedSummaries}
          />
        </div>
      )}

      {/* Main Responsive Workspace Grid: Action Form + Release Directory */}
      {(activeMode === 'schedule' ||
        activeMode === 'publish' ||
        activeMode === 'missing' ||
        activeMode === 'revise') && (
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left/Top Column: Active Admin Workflow Panel */}
        <section
          aria-label="Admin Release Action Workspace"
          className="min-w-0 rounded-xl border border-neutral-200 bg-white p-5 sm:p-6 lg:col-span-5 dark:border-neutral-800 dark:bg-neutral-950"
        >
          {/* WORKFLOW A: CREATE SCHEDULED RELEASE */}
          {activeMode === 'schedule' && (
            <div className="space-y-4">
              <div className="border-b border-neutral-200 pb-3 dark:border-neutral-800">
                <div className="flex items-center gap-2">
                  <CalendarClock className="h-4 w-4 shrink-0 text-amber-700 dark:text-amber-400" />
                  <h3 className="font-display text-base font-bold text-neutral-950 dark:text-white">
                    Create Scheduled Release
                  </h3>
                </div>
                <p className="mt-1 text-xs leading-relaxed text-neutral-600 dark:text-neutral-300">
                  Converts U.S. Eastern wall-clock time (EST/EDT) into immutable UTC and initializes the release as unpublished (revision #0).
                </p>
              </div>

              <div className="space-y-3.5">
                <div>
                  <label
                    htmlFor="schedule-indicator"
                    className="block text-xs font-semibold text-neutral-800 dark:text-neutral-200"
                  >
                    USD Macro Indicator ({USD_INDICATOR_REGISTRY.length}-Indicator Registry)
                  </label>
                  <select
                    id="schedule-indicator"
                    value={scheduleIndicatorId}
                    disabled={isSubmitting}
                    onChange={(e) => {
                      const nextId = e.target.value;
                      setScheduleIndicatorId(nextId);
                      setSchedulePreviewLocked(false);
                      const def = INDICATOR_BY_ID.get(nextId);
                      if (def) {
                        setScheduleTimeEt(getDefaultEasternTimeHint(def));
                      }
                    }}
                    className="mt-1.5 min-h-[44px] w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm text-neutral-950 focus-visible:outline-2 focus-visible:outline-amber-600 dark:border-neutral-700 dark:bg-neutral-900 dark:text-white"
                  >
                    {USD_INDICATOR_REGISTRY.map((ind) => (
                      <option key={ind.id} value={ind.id}>
                        {ind.code} — {ind.name}
                      </option>
                    ))}
                  </select>
                  {selectedScheduleIndicator && (
                    <p className="mt-1 font-mono text-[11px] text-neutral-500 dark:text-neutral-400">
                      {selectedScheduleIndicator.cadence} ·{' '}
                      {selectedScheduleIndicator.typicalReleaseEt} · Unit:{' '}
                      {selectedScheduleIndicator.unitLabel}
                    </p>
                  )}
                </div>

                <div>
                  <label
                    htmlFor="schedule-period"
                    className="block text-xs font-semibold text-neutral-800 dark:text-neutral-200"
                  >
                    Reference Period
                  </label>
                  <input
                    id="schedule-period"
                    type="text"
                    value={schedulePeriod}
                    disabled={isSubmitting}
                    onChange={(e) => {
                      setSchedulePeriod(e.target.value);
                      setSchedulePreviewLocked(false);
                    }}
                    placeholder={
                      selectedScheduleIndicator?.cadence === 'Quarterly'
                        ? '2026-Q3'
                        : selectedScheduleIndicator?.cadence === 'Monthly'
                          ? '2026-10'
                          : '2026-10-29'
                    }
                    className="mt-1.5 min-h-[44px] w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 font-mono text-sm text-neutral-950 focus-visible:outline-2 focus-visible:outline-amber-600 dark:border-neutral-700 dark:bg-neutral-900 dark:text-white"
                  />
                  {selectedScheduleIndicator && (
                    <p className="mt-1 text-[11px] text-neutral-500 dark:text-neutral-400">
                      {getCadencePeriodHint(selectedScheduleIndicator.cadence)}
                    </p>
                  )}
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label
                      htmlFor="schedule-date-et"
                      className="block text-xs font-semibold text-neutral-800 dark:text-neutral-200"
                    >
                      Release Date (ET)
                    </label>
                    <input
                      id="schedule-date-et"
                      type="text"
                      value={scheduleDate}
                      disabled={isSubmitting}
                      onChange={(e) => {
                        setScheduleDate(e.target.value);
                        setSchedulePreviewLocked(false);
                      }}
                      placeholder="YYYY-MM-DD"
                      className="mt-1.5 min-h-[44px] w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 font-mono text-sm text-neutral-950 focus-visible:outline-2 focus-visible:outline-amber-600 dark:border-neutral-700 dark:bg-neutral-900 dark:text-white"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="schedule-time-et"
                      className="block text-xs font-semibold text-neutral-800 dark:text-neutral-200"
                    >
                      Release Time (America/New_York)
                    </label>
                    <input
                      id="schedule-time-et"
                      type="text"
                      value={scheduleTimeEt}
                      disabled={isSubmitting}
                      onChange={(e) => {
                        setScheduleTimeEt(e.target.value);
                        setSchedulePreviewLocked(false);
                      }}
                      placeholder="08:30"
                      className="mt-1.5 min-h-[44px] w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 font-mono text-sm text-neutral-950 focus-visible:outline-2 focus-visible:outline-amber-600 dark:border-neutral-700 dark:bg-neutral-900 dark:text-white"
                    />
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="schedule-dst-policy"
                    className="block text-xs font-semibold text-neutral-800 dark:text-neutral-200"
                  >
                    DST Fall-Back Ambiguity Handling
                  </label>
                  <select
                    id="schedule-dst-policy"
                    value={scheduleDstPolicy}
                    disabled={isSubmitting}
                    onChange={(e) => {
                      setScheduleDstPolicy(
                        e.target.value as DstDisambiguationPolicy,
                      );
                      setSchedulePreviewLocked(false);
                    }}
                    className="mt-1.5 min-h-[44px] w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm text-neutral-950 focus-visible:outline-2 focus-visible:outline-amber-600 dark:border-neutral-700 dark:bg-neutral-900 dark:text-white"
                  >
                    <option value="reject">
                      Reject ambiguous 01:xx fall-back times (Recommended)
                    </option>
                    <option value="prefer_edt">Prefer EDT (-04:00)</option>
                    <option value="prefer_est">Prefer EST (-05:00)</option>
                  </select>
                </div>

                {/* Live Validation & Stage C2-A Preview */}
                {scheduleValidation && !scheduleValidation.ok && (
                  <p
                    role="alert"
                    className="rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-xs text-rose-900 dark:border-rose-800 dark:bg-rose-950/30 dark:text-rose-200"
                  >
                    {scheduleValidation.error.message}
                  </p>
                )}

                {scheduleValidation?.ok && (
                  <div className="space-y-1.5 rounded-lg border border-amber-300 bg-amber-50/70 p-3 text-xs dark:border-amber-700/60 dark:bg-amber-950/20">
                    <p className="font-mono font-semibold text-amber-900 dark:text-amber-300">
                      CANONICAL PREVIEW · {scheduleValidation.data.releaseId}
                    </p>
                    <p className="font-mono text-neutral-800 dark:text-neutral-200">
                      Eastern:{' '}
                      {scheduleValidation.data.easternScheduleInfo.easternIso} (
                      {scheduleValidation.data.easternScheduleInfo.abbreviation})
                    </p>
                    <p className="font-mono text-neutral-800 dark:text-neutral-200">
                      UTC: {scheduleValidation.data.easternScheduleInfo.utcIso}
                    </p>
                    <p className="text-neutral-700 dark:text-neutral-300">
                      Initial Status: scheduled · No actual published yet ·
                      Revision #0
                    </p>
                  </div>
                )}

                {/* Two-step explicit write confirmation */}
                {!schedulePreviewLocked ? (
                  <button
                    type="button"
                    disabled={isSubmitting || !scheduleValidation?.ok}
                    onClick={() => {
                      if (scheduleValidation?.ok) {
                        setSchedulePreviewLocked(true);
                        setWriteFeedback({ kind: 'idle' });
                      }
                    }}
                    className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg bg-neutral-950 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-neutral-800 focus-visible:outline-2 focus-visible:outline-amber-600 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-amber-500 dark:text-neutral-950 dark:hover:bg-amber-400"
                  >
                    <span>Review Scheduled Release Confirmation</span>
                  </button>
                ) : (
                  <div className="space-y-2.5 rounded-lg border border-neutral-900 bg-neutral-950 p-3.5 text-white dark:border-amber-500/70">
                    <p className="text-xs font-semibold text-amber-300">
                      Confirm Firestore Creation ({scheduleValidation?.ok ? scheduleValidation.data.releaseId : ''})
                    </p>
                    <p className="text-[11px] leading-relaxed text-neutral-300">
                      Once created, the scheduled release timestamp is immutable and duplicate releases cannot be overwritten.
                    </p>
                    <div className="flex flex-col gap-2 sm:flex-row">
                      <button
                        type="button"
                        disabled={isSubmitting}
                        aria-busy={isSubmitting}
                        onClick={() => void handleConfirmCreateSchedule()}
                        className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded-lg bg-amber-500 px-3 py-2 text-xs font-bold text-neutral-950 transition-colors hover:bg-amber-400 disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        {isSubmitting ? 'Writing...' : 'Confirm & Create Scheduled Release'}
                      </button>
                      <button
                        type="button"
                        disabled={isSubmitting}
                        onClick={() => setSchedulePreviewLocked(false)}
                        className="inline-flex min-h-[44px] items-center justify-center rounded-lg border border-neutral-600 px-3 py-2 text-xs font-medium text-neutral-200 hover:bg-neutral-800 disabled:opacity-60"
                      >
                        Edit Draft
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* WORKFLOW B: PUBLISH OFFICIAL ACTUAL */}
          {activeMode === 'publish' && (
            <div className="space-y-4">
              <div className="border-b border-neutral-200 pb-3 dark:border-neutral-800">
                <div className="flex items-center gap-2">
                  <Upload className="h-4 w-4 shrink-0 text-amber-700 dark:text-amber-400" />
                  <h3 className="font-display text-base font-bold text-neutral-950 dark:text-white">
                    Publish Official Actual
                  </h3>
                </div>
                <p className="mt-1 text-xs leading-relaxed text-neutral-600 dark:text-neutral-300">
                  Transitions a scheduled or missing release to released once with a verified HTTPS agency URL and publication timestamp (valid zero readings are supported).
                </p>
              </div>

              {publishEligibleReleases.length === 0 ? (
                <p className="rounded-lg border border-neutral-200 bg-neutral-50 p-4 text-xs leading-relaxed text-neutral-700 dark:border-neutral-800 dark:bg-neutral-900 dark:text-neutral-300">
                  No scheduled or missing releases without an actual value are currently awaiting initial publication. Create a scheduled release first.
                </p>
              ) : (
                <div className="space-y-3.5">
                  <div>
                    <label
                      htmlFor="publish-release-select"
                      className="block text-xs font-semibold text-neutral-800 dark:text-neutral-200"
                    >
                      Eligible Unreleased / Missing Release
                    </label>
                    <select
                      id="publish-release-select"
                      value={publishReleaseId}
                      disabled={isSubmitting}
                      onChange={(e) => {
                        setPublishReleaseId(e.target.value);
                        setPublishPreviewLocked(false);
                        setPublishWarningAckKey(null);
                      }}
                      className="mt-1.5 min-h-[44px] w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 font-mono text-xs text-neutral-950 focus-visible:outline-2 focus-visible:outline-amber-600 dark:border-neutral-700 dark:bg-neutral-900 dark:text-white"
                    >
                      {publishEligibleReleases.map((rel) => {
                        const def = INDICATOR_BY_ID.get(rel.indicatorId);
                        return (
                          <option key={rel.id} value={rel.id}>
                            {def ? `${def.code} — ${def.name}` : rel.indicatorCode} ·{' '}
                            {rel.referencePeriod} ({rel.releaseStatus})
                          </option>
                        );
                      })}
                    </select>
                    {selectedPublishRelease && (
                      <p className="mt-1 text-[11px] text-neutral-500 dark:text-neutral-400">
                        Unit: {selectedPublishRelease.unitLabel} · Immutable Schedule:{' '}
                        {
                          formatReleaseTimestamps(
                            timestampToMillis(
                              selectedPublishRelease.scheduledReleaseUtc,
                            ),
                          ).easternLabel
                        }
                      </p>
                    )}
                  </div>

                  {selectedPublishRelease && (
                    <AdminOfficialPrefillPanel
                      selectedRelease={selectedPublishRelease}
                      activeUid={activeUid}
                      workspaceEpoch={workspaceEpochRef.current}
                      isDisabled={isSubmitting}
                      onApplyPrefill={handleApplyPublishPrefill}
                    />
                  )}

                  <div>
                    <label
                      htmlFor="publish-actual-value"
                      className="block text-xs font-semibold text-neutral-800 dark:text-neutral-200"
                    >
                      Official Actual Value ({selectedPublishRelease?.unitLabel ?? 'Numeric'})
                    </label>
                    <input
                      id="publish-actual-value"
                      type="text"
                      inputMode="decimal"
                      value={publishActualInput}
                      disabled={isSubmitting}
                      onChange={(e) => {
                        setPublishActualInput(e.target.value);
                        setPublishPreviewLocked(false);
                      }}
                      placeholder="e.g. 0 or 2.4"
                      className="mt-1.5 min-h-[44px] w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 font-mono text-sm text-neutral-950 focus-visible:outline-2 focus-visible:outline-amber-600 dark:border-neutral-700 dark:bg-neutral-900 dark:text-white"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="publish-source-url"
                      className="block text-xs font-semibold text-neutral-800 dark:text-neutral-200"
                    >
                      Official Source URL (HTTPS required)
                    </label>
                    <input
                      id="publish-source-url"
                      type="url"
                      value={publishSourceUrlInput}
                      disabled={isSubmitting}
                      onChange={(e) => {
                        setPublishSourceUrlInput(e.target.value);
                        setPublishPreviewLocked(false);
                      }}
                      placeholder="https://www.bls.gov/..."
                      className="mt-1.5 min-h-[44px] w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 font-mono text-xs text-neutral-950 focus-visible:outline-2 focus-visible:outline-amber-600 dark:border-neutral-700 dark:bg-neutral-900 dark:text-white"
                    />
                  </div>

                  <div className="space-y-2.5">
                    <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:justify-between">
                      <span className="block text-xs font-semibold text-neutral-800 dark:text-neutral-200">
                        Official Source Publication Timestamp
                      </span>
                      <div
                        role="group"
                        aria-label="Publish timestamp input mode"
                        className="inline-flex rounded-lg border border-neutral-300 bg-neutral-100 p-0.5 dark:border-neutral-700 dark:bg-neutral-900"
                      >
                        <button
                          type="button"
                          aria-pressed={publishTimestampMode === 'eastern'}
                          disabled={isSubmitting}
                          onClick={() => {
                            setPublishTimestampMode('eastern');
                            setPublishPreviewLocked(false);
                            setPublishWarningAckKey(null);
                          }}
                          className={`min-h-[44px] rounded-md px-2.5 py-1.5 text-xs font-semibold transition-colors ${
                            publishTimestampMode === 'eastern'
                              ? 'bg-neutral-950 text-white dark:bg-amber-500 dark:text-neutral-950'
                              : 'text-neutral-700 hover:text-neutral-950 dark:text-neutral-300 dark:hover:text-white'
                          }`}
                        >
                          America/New_York (ET)
                        </button>
                        <button
                          type="button"
                          aria-pressed={publishTimestampMode === 'utc'}
                          disabled={isSubmitting}
                          onClick={() => {
                            setPublishTimestampMode('utc');
                            setPublishPreviewLocked(false);
                            setPublishWarningAckKey(null);
                          }}
                          className={`min-h-[44px] rounded-md px-2.5 py-1.5 text-xs font-semibold transition-colors ${
                            publishTimestampMode === 'utc'
                              ? 'bg-neutral-950 text-white dark:bg-amber-500 dark:text-neutral-950'
                              : 'text-neutral-700 hover:text-neutral-950 dark:text-neutral-300 dark:hover:text-white'
                          }`}
                        >
                          UTC / ISO-8601
                        </button>
                      </div>
                    </div>

                    {publishTimestampMode === 'eastern' ? (
                      <div className="space-y-3">
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                          <div>
                            <label
                              htmlFor="publish-date-et"
                              className="block text-xs font-semibold text-neutral-800 dark:text-neutral-200"
                            >
                              Publication Date (ET)
                            </label>
                            <input
                              id="publish-date-et"
                              type="text"
                              value={publishDateEt}
                              disabled={isSubmitting}
                              onChange={(e) => {
                                setPublishDateEt(e.target.value);
                                setPublishPreviewLocked(false);
                                setPublishWarningAckKey(null);
                              }}
                              placeholder="YYYY-MM-DD"
                              className="mt-1.5 min-h-[44px] w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 font-mono text-sm text-neutral-950 focus-visible:outline-2 focus-visible:outline-amber-600 dark:border-neutral-700 dark:bg-neutral-900 dark:text-white"
                            />
                          </div>

                          <div>
                            <label
                              htmlFor="publish-time-et"
                              className="block text-xs font-semibold text-neutral-800 dark:text-neutral-200"
                            >
                              Publication Time (America/New_York)
                            </label>
                            <input
                              id="publish-time-et"
                              type="text"
                              value={publishTimeEt}
                              disabled={isSubmitting}
                              onChange={(e) => {
                                setPublishTimeEt(e.target.value);
                                setPublishPreviewLocked(false);
                                setPublishWarningAckKey(null);
                              }}
                              placeholder="08:30 or 08:30:00"
                              className="mt-1.5 min-h-[44px] w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 font-mono text-sm text-neutral-950 focus-visible:outline-2 focus-visible:outline-amber-600 dark:border-neutral-700 dark:bg-neutral-900 dark:text-white"
                            />
                          </div>
                        </div>

                        <div>
                          <label
                            htmlFor="publish-dst-policy"
                            className="block text-xs font-semibold text-neutral-800 dark:text-neutral-200"
                          >
                            Publication DST Fall-Back Ambiguity Handling
                          </label>
                          <select
                            id="publish-dst-policy"
                            value={publishDstPolicy}
                            disabled={isSubmitting}
                            onChange={(e) => {
                              setPublishDstPolicy(
                                e.target.value as DstDisambiguationPolicy,
                              );
                              setPublishPreviewLocked(false);
                              setPublishWarningAckKey(null);
                            }}
                            className="mt-1.5 min-h-[44px] w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm text-neutral-950 focus-visible:outline-2 focus-visible:outline-amber-600 dark:border-neutral-700 dark:bg-neutral-900 dark:text-white"
                          >
                            <option value="reject">
                              Reject ambiguous 01:xx fall-back times (Recommended)
                            </option>
                            <option value="prefer_edt">Prefer EDT (-04:00)</option>
                            <option value="prefer_est">Prefer EST (-05:00)</option>
                          </select>
                        </div>
                      </div>
                    ) : (
                      <div>
                        <label
                          htmlFor="publish-source-utc"
                          className="block text-xs font-semibold text-neutral-800 dark:text-neutral-200"
                        >
                          Official Source Publication Timestamp (UTC)
                        </label>
                        <input
                          id="publish-source-utc"
                          type="text"
                          value={publishSourceUtcInput}
                          disabled={isSubmitting}
                          onChange={(e) => {
                            setPublishSourceUtcInput(e.target.value);
                            setPublishPreviewLocked(false);
                            setPublishWarningAckKey(null);
                          }}
                          placeholder="2026-10-02T12:30:00Z"
                          className="mt-1.5 min-h-[44px] w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 font-mono text-xs text-neutral-950 focus-visible:outline-2 focus-visible:outline-amber-600 dark:border-neutral-700 dark:bg-neutral-900 dark:text-white"
                        />
                        <p className="mt-1 text-[11px] text-neutral-500 dark:text-neutral-400">
                          Requires explicit &quot;Z&quot; or numeric offset (e.g. .000Z or -04:00). Bare wall-clock times are rejected.
                        </p>
                      </div>
                    )}

                    {publishTimestampResolution.ok && (
                      <p className="rounded-md border border-neutral-200 bg-neutral-50 px-2.5 py-1.5 font-mono text-[11px] text-neutral-700 dark:border-neutral-800 dark:bg-neutral-900 dark:text-neutral-300">
                        Resolved UTC: {publishTimestampResolution.utcIso} · Eastern:{' '}
                        {publishTimestampResolution.easternLabel}
                      </p>
                    )}

                    {publishTimestampResolution.ok &&
                      publishPlausibility?.hasWarnings && (
                        <PublicationPlausibilityPanel
                          assessment={publishPlausibility}
                          utcIso={publishTimestampResolution.utcIso}
                          easternLabel={publishTimestampResolution.easternLabel}
                          checkboxId="publish-plausibility-ack"
                          isAcknowledged={publishWarningsAcknowledged}
                          isDisabled={isSubmitting}
                          variant="draft"
                          onToggleAcknowledgment={(checked) => {
                            setPublishWarningAckKey(
                              checked ? publishExpectedAckKey : null,
                            );
                            if (!checked) {
                              setPublishPreviewLocked(false);
                            }
                          }}
                        />
                      )}
                  </div>

                  {(publishActualInput.length > 0 ||
                    publishSourceUrlInput.length > 0 ||
                    publishDateEt.length > 0 ||
                    publishTimeEt.length > 0 ||
                    publishSourceUtcInput.length > 0) &&
                    publishValidation &&
                    !publishValidation.ok && (
                      <p
                        role="alert"
                        className="rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-xs text-rose-900 dark:border-rose-800 dark:bg-rose-950/30 dark:text-rose-200"
                      >
                        {publishValidation.message}
                      </p>
                    )}

                  {publishValidation?.ok && (
                    <div className="space-y-1.5 rounded-lg border border-amber-300 bg-amber-50/70 p-3 text-xs dark:border-amber-700/60 dark:bg-amber-950/20">
                      <p className="font-mono font-semibold text-amber-900 dark:text-amber-300">
                        PUBLICATION PREVIEW · {publishValidation.release.id}
                      </p>
                      <p className="font-mono text-neutral-900 dark:text-white">
                        Actual Value:{' '}
                        {String(publishValidation.build.patch.actualValue)}{' '}
                        {publishValidation.release.unitLabel}
                      </p>
                      <p className="font-mono text-neutral-700 dark:text-neutral-300">
                        Published UTC: {publishValidation.parsedUtc.utcIso}
                      </p>
                      <p className="font-mono text-neutral-700 dark:text-neutral-300">
                        Eastern Time: {publishValidation.parsedUtc.easternLabel}
                      </p>
                      <p className="break-all font-mono text-neutral-700 dark:text-neutral-300">
                        Source: {publishValidation.build.patch.sourceUrl}
                      </p>
                    </div>
                  )}

                  {!publishPreviewLocked ? (
                    <button
                      type="button"
                      disabled={
                        isSubmitting ||
                        !publishValidation?.ok ||
                        publishBlockedByWarningAck
                      }
                      onClick={() => {
                        if (
                          publishValidation?.ok &&
                          !publishBlockedByWarningAck
                        ) {
                          setPublishPreviewLocked(true);
                          setWriteFeedback({ kind: 'idle' });
                        }
                      }}
                      className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg bg-neutral-950 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-neutral-800 focus-visible:outline-2 focus-visible:outline-amber-600 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-amber-500 dark:text-neutral-950 dark:hover:bg-amber-400"
                    >
                      <span>Review Official Publication</span>
                    </button>
                  ) : (
                    <div className="space-y-2.5 rounded-lg border border-neutral-900 bg-neutral-950 p-3.5 text-white dark:border-amber-500/70">
                      <p className="text-xs font-semibold text-amber-300">
                        Confirm Official Initial Publication
                      </p>
                      {publishValidation?.ok && (
                        <p className="font-mono text-[11px] text-neutral-200">
                          {publishValidation.parsedUtc.utcIso} ·{' '}
                          {publishValidation.parsedUtc.easternLabel}
                        </p>
                      )}
                      {publishTimestampResolution.ok &&
                        publishPlausibility?.hasWarnings && (
                          <PublicationPlausibilityPanel
                            assessment={publishPlausibility}
                            utcIso={publishTimestampResolution.utcIso}
                            easternLabel={
                              publishTimestampResolution.easternLabel
                            }
                            checkboxId="publish-plausibility-ack-confirm"
                            isAcknowledged={publishWarningsAcknowledged}
                            isDisabled={isSubmitting}
                            variant="confirm"
                          />
                        )}
                      <p className="text-[11px] leading-relaxed text-neutral-300">
                        Subsequent corrections require an append-only official revision record.
                      </p>
                      <div className="flex flex-col gap-2 sm:flex-row">
                        <button
                          type="button"
                          disabled={
                            isSubmitting ||
                            !publishValidation?.ok ||
                            publishBlockedByWarningAck
                          }
                          aria-busy={isSubmitting}
                          onClick={() => void handleConfirmPublishInitial()}
                          className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded-lg bg-amber-500 px-3 py-2 text-xs font-bold text-neutral-950 transition-colors hover:bg-amber-400 disabled:cursor-not-allowed disabled:opacity-60"
                        >
                          {isSubmitting
                            ? 'Publishing...'
                            : 'Confirm & Publish Official Actual'}
                        </button>
                        <button
                          type="button"
                          disabled={isSubmitting}
                          onClick={() => setPublishPreviewLocked(false)}
                          className="inline-flex min-h-[44px] items-center justify-center rounded-lg border border-neutral-600 px-3 py-2 text-xs font-medium text-neutral-200 hover:bg-neutral-800 disabled:opacity-60"
                        >
                          Edit Draft
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* WORKFLOW C: MARK MISSING */}
          {activeMode === 'missing' && (
            <div className="space-y-4">
              <div className="border-b border-neutral-200 pb-3 dark:border-neutral-800">
                <div className="flex items-center gap-2">
                  <AlertTriangle className="h-4 w-4 shrink-0 text-amber-700 dark:text-amber-400" />
                  <h3 className="font-display text-base font-bold text-neutral-950 dark:text-white">
                    Mark Scheduled Release Missing
                  </h3>
                </div>
                <p className="mt-1 text-xs leading-relaxed text-neutral-600 dark:text-neutral-300">
                  Transitions an unreleased scheduled entry to missing. Missing releases keep no numeric actual rather than substituting 0.
                </p>
              </div>

              {missingEligibleReleases.length === 0 ? (
                <p className="rounded-lg border border-neutral-200 bg-neutral-50 p-4 text-xs leading-relaxed text-neutral-700 dark:border-neutral-800 dark:bg-neutral-900 dark:text-neutral-300">
                  No scheduled releases without an actual value are available to mark as missing.
                </p>
              ) : (
                <div className="space-y-3.5">
                  <div>
                    <label
                      htmlFor="missing-release-select"
                      className="block text-xs font-semibold text-neutral-800 dark:text-neutral-200"
                    >
                      Scheduled Release
                    </label>
                    <select
                      id="missing-release-select"
                      value={missingReleaseId}
                      disabled={isSubmitting}
                      onChange={(e) => {
                        setMissingReleaseId(e.target.value);
                        setMissingPreviewLocked(false);
                      }}
                      className="mt-1.5 min-h-[44px] w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 font-mono text-xs text-neutral-950 focus-visible:outline-2 focus-visible:outline-amber-600 dark:border-neutral-700 dark:bg-neutral-900 dark:text-white"
                    >
                      {missingEligibleReleases.map((rel) => {
                        const def = INDICATOR_BY_ID.get(rel.indicatorId);
                        return (
                          <option key={rel.id} value={rel.id}>
                            {def ? `${def.code} — ${def.name}` : rel.indicatorCode} ·{' '}
                            {rel.referencePeriod}
                          </option>
                        );
                      })}
                    </select>
                  </div>

                  {selectedMissingRelease && (
                    <div className="space-y-1.5 rounded-lg border border-amber-300 bg-amber-50/70 p-3 text-xs dark:border-amber-700/60 dark:bg-amber-950/20">
                      <p className="font-mono font-semibold text-amber-900 dark:text-amber-300">
                        MISSING TRANSITION PREVIEW · {selectedMissingRelease.id}
                      </p>
                      <p className="text-neutral-800 dark:text-neutral-200">
                        New status: <span className="font-mono font-semibold">missing</span> · actualValue stays{' '}
                        <span className="font-mono font-semibold">null</span> (not 0)
                      </p>
                      <p className="font-mono text-neutral-700 dark:text-neutral-300">
                        Immutable Schedule:{' '}
                        {
                          formatReleaseTimestamps(
                            timestampToMillis(
                              selectedMissingRelease.scheduledReleaseUtc,
                            ),
                          ).utcIso
                        }
                      </p>
                    </div>
                  )}

                  {!missingPreviewLocked ? (
                    <button
                      type="button"
                      disabled={isSubmitting || !missingValidation?.ok}
                      onClick={() => {
                        if (missingValidation?.ok) {
                          setMissingPreviewLocked(true);
                          setWriteFeedback({ kind: 'idle' });
                        }
                      }}
                      className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg bg-neutral-950 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-neutral-800 focus-visible:outline-2 focus-visible:outline-amber-600 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-amber-500 dark:text-neutral-950 dark:hover:bg-amber-400"
                    >
                      <span>Review Missing Transition</span>
                    </button>
                  ) : (
                    <div className="space-y-2.5 rounded-lg border border-neutral-900 bg-neutral-950 p-3.5 text-white dark:border-amber-500/70">
                      <p className="text-xs font-semibold text-amber-300">
                        Confirm Missing Status ({selectedMissingRelease?.id})
                      </p>
                      <p className="text-[11px] leading-relaxed text-neutral-300">
                        The actual value remains empty (never converted to 0) and official actual publication remains possible later.
                      </p>
                      <div className="flex flex-col gap-2 sm:flex-row">
                        <button
                          type="button"
                          disabled={isSubmitting}
                          aria-busy={isSubmitting}
                          onClick={() => void handleConfirmMarkMissing()}
                          className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded-lg bg-amber-500 px-3 py-2 text-xs font-bold text-neutral-950 transition-colors hover:bg-amber-400 disabled:cursor-not-allowed disabled:opacity-60"
                        >
                          {isSubmitting
                            ? 'Updating...'
                            : 'Confirm & Mark Release Missing'}
                        </button>
                        <button
                          type="button"
                          disabled={isSubmitting}
                          onClick={() => setMissingPreviewLocked(false)}
                          className="inline-flex min-h-[44px] items-center justify-center rounded-lg border border-neutral-600 px-3 py-2 text-xs font-medium text-neutral-200 hover:bg-neutral-800 disabled:opacity-60"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* WORKFLOW D: RECORD OFFICIAL REVISION */}
          {activeMode === 'revise' && (
            <div className="space-y-4">
              <div className="border-b border-neutral-200 pb-3 dark:border-neutral-800">
                <div className="flex items-center gap-2">
                  <FileCheck2 className="h-4 w-4 shrink-0 text-amber-700 dark:text-amber-400" />
                  <h3 className="font-display text-base font-bold text-neutral-950 dark:text-white">
                    Record Official Revision
                  </h3>
                </div>
                <p className="mt-1 text-xs leading-relaxed text-neutral-600 dark:text-neutral-300">
                  Atomically updates the release and appends an immutable revision record. Historical revisions cannot be edited or deleted.
                </p>
              </div>

              {reviseEligibleReleases.length === 0 ? (
                <p className="rounded-lg border border-neutral-200 bg-neutral-50 p-4 text-xs leading-relaxed text-neutral-700 dark:border-neutral-800 dark:bg-neutral-900 dark:text-neutral-300">
                  No published (released or revised) releases exist yet to revise.
                </p>
              ) : (
                <div className="space-y-3.5">
                  <div>
                    <label
                      htmlFor="revise-release-select"
                      className="block text-xs font-semibold text-neutral-800 dark:text-neutral-200"
                    >
                      Published Release to Revise
                    </label>
                    <select
                      id="revise-release-select"
                      value={reviseReleaseId}
                      disabled={isSubmitting}
                      onChange={(e) => {
                        setReviseReleaseId(e.target.value);
                        setRevisePreviewLocked(false);
                        setReviseWarningAckKey(null);
                      }}
                      className="mt-1.5 min-h-[44px] w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 font-mono text-xs text-neutral-950 focus-visible:outline-2 focus-visible:outline-amber-600 dark:border-neutral-700 dark:bg-neutral-900 dark:text-white"
                    >
                      {reviseEligibleReleases.map((rel) => {
                        const def = INDICATOR_BY_ID.get(rel.indicatorId);
                        return (
                          <option key={rel.id} value={rel.id}>
                            {def ? `${def.code} — ${def.name}` : rel.indicatorCode} ·{' '}
                            {rel.referencePeriod} (Current:{' '}
                            {formatReleaseValue(rel.actualValue, rel.unitLabel)} ·
                            Rev #{rel.revisionNumber})
                          </option>
                        );
                      })}
                    </select>
                    {selectedReviseRelease && (
                      <p className="mt-1 font-mono text-[11px] text-neutral-600 dark:text-neutral-300">
                        Previous Value:{' '}
                        {formatReleaseValue(
                          selectedReviseRelease.actualValue,
                          selectedReviseRelease.unitLabel,
                        )}{' '}
                        · Next ID: rev-{selectedReviseRelease.revisionNumber + 1}
                      </p>
                    )}
                  </div>

                  <div>
                    <label
                      htmlFor="revise-new-value"
                      className="block text-xs font-semibold text-neutral-800 dark:text-neutral-200"
                    >
                      Revised Official Value ({selectedReviseRelease?.unitLabel ?? 'Numeric'})
                    </label>
                    <input
                      id="revise-new-value"
                      type="text"
                      inputMode="decimal"
                      value={reviseNewValueInput}
                      disabled={isSubmitting}
                      onChange={(e) => {
                        setReviseNewValueInput(e.target.value);
                        setRevisePreviewLocked(false);
                      }}
                      placeholder="New official number (distinct from current)"
                      className="mt-1.5 min-h-[44px] w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 font-mono text-sm text-neutral-950 focus-visible:outline-2 focus-visible:outline-amber-600 dark:border-neutral-700 dark:bg-neutral-900 dark:text-white"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="revise-source-url"
                      className="block text-xs font-semibold text-neutral-800 dark:text-neutral-200"
                    >
                      Revision Source URL (HTTPS required)
                    </label>
                    <input
                      id="revise-source-url"
                      type="url"
                      value={reviseSourceUrlInput}
                      disabled={isSubmitting}
                      onChange={(e) => {
                        setReviseSourceUrlInput(e.target.value);
                        setRevisePreviewLocked(false);
                      }}
                      placeholder="https://www.bls.gov/..."
                      className="mt-1.5 min-h-[44px] w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 font-mono text-xs text-neutral-950 focus-visible:outline-2 focus-visible:outline-amber-600 dark:border-neutral-700 dark:bg-neutral-900 dark:text-white"
                    />
                  </div>

                  <div className="space-y-2.5">
                    <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:justify-between">
                      <span className="block text-xs font-semibold text-neutral-800 dark:text-neutral-200">
                        Revision Publication Timestamp
                      </span>
                      <div
                        role="group"
                        aria-label="Revision timestamp input mode"
                        className="inline-flex rounded-lg border border-neutral-300 bg-neutral-100 p-0.5 dark:border-neutral-700 dark:bg-neutral-900"
                      >
                        <button
                          type="button"
                          aria-pressed={reviseTimestampMode === 'eastern'}
                          disabled={isSubmitting}
                          onClick={() => {
                            setReviseTimestampMode('eastern');
                            setRevisePreviewLocked(false);
                            setReviseWarningAckKey(null);
                          }}
                          className={`min-h-[44px] rounded-md px-2.5 py-1.5 text-xs font-semibold transition-colors ${
                            reviseTimestampMode === 'eastern'
                              ? 'bg-neutral-950 text-white dark:bg-amber-500 dark:text-neutral-950'
                              : 'text-neutral-700 hover:text-neutral-950 dark:text-neutral-300 dark:hover:text-white'
                          }`}
                        >
                          America/New_York (ET)
                        </button>
                        <button
                          type="button"
                          aria-pressed={reviseTimestampMode === 'utc'}
                          disabled={isSubmitting}
                          onClick={() => {
                            setReviseTimestampMode('utc');
                            setRevisePreviewLocked(false);
                            setReviseWarningAckKey(null);
                          }}
                          className={`min-h-[44px] rounded-md px-2.5 py-1.5 text-xs font-semibold transition-colors ${
                            reviseTimestampMode === 'utc'
                              ? 'bg-neutral-950 text-white dark:bg-amber-500 dark:text-neutral-950'
                              : 'text-neutral-700 hover:text-neutral-950 dark:text-neutral-300 dark:hover:text-white'
                          }`}
                        >
                          UTC / ISO-8601
                        </button>
                      </div>
                    </div>

                    {reviseTimestampMode === 'eastern' ? (
                      <div className="space-y-3">
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                          <div>
                            <label
                              htmlFor="revise-date-et"
                              className="block text-xs font-semibold text-neutral-800 dark:text-neutral-200"
                            >
                              Revision Publication Date (ET)
                            </label>
                            <input
                              id="revise-date-et"
                              type="text"
                              value={reviseDateEt}
                              disabled={isSubmitting}
                              onChange={(e) => {
                                setReviseDateEt(e.target.value);
                                setRevisePreviewLocked(false);
                                setReviseWarningAckKey(null);
                              }}
                              placeholder="YYYY-MM-DD"
                              className="mt-1.5 min-h-[44px] w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 font-mono text-sm text-neutral-950 focus-visible:outline-2 focus-visible:outline-amber-600 dark:border-neutral-700 dark:bg-neutral-900 dark:text-white"
                            />
                          </div>

                          <div>
                            <label
                              htmlFor="revise-time-et"
                              className="block text-xs font-semibold text-neutral-800 dark:text-neutral-200"
                            >
                              Revision Publication Time (America/New_York)
                            </label>
                            <input
                              id="revise-time-et"
                              type="text"
                              value={reviseTimeEt}
                              disabled={isSubmitting}
                              onChange={(e) => {
                                setReviseTimeEt(e.target.value);
                                setRevisePreviewLocked(false);
                                setReviseWarningAckKey(null);
                              }}
                              placeholder="08:30 or 08:30:00"
                              className="mt-1.5 min-h-[44px] w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 font-mono text-sm text-neutral-950 focus-visible:outline-2 focus-visible:outline-amber-600 dark:border-neutral-700 dark:bg-neutral-900 dark:text-white"
                            />
                          </div>
                        </div>

                        <div>
                          <label
                            htmlFor="revise-dst-policy"
                            className="block text-xs font-semibold text-neutral-800 dark:text-neutral-200"
                          >
                            Revision DST Fall-Back Ambiguity Handling
                          </label>
                          <select
                            id="revise-dst-policy"
                            value={reviseDstPolicy}
                            disabled={isSubmitting}
                            onChange={(e) => {
                              setReviseDstPolicy(
                                e.target.value as DstDisambiguationPolicy,
                              );
                              setRevisePreviewLocked(false);
                              setReviseWarningAckKey(null);
                            }}
                            className="mt-1.5 min-h-[44px] w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm text-neutral-950 focus-visible:outline-2 focus-visible:outline-amber-600 dark:border-neutral-700 dark:bg-neutral-900 dark:text-white"
                          >
                            <option value="reject">
                              Reject ambiguous 01:xx fall-back times (Recommended)
                            </option>
                            <option value="prefer_edt">Prefer EDT (-04:00)</option>
                            <option value="prefer_est">Prefer EST (-05:00)</option>
                          </select>
                        </div>
                      </div>
                    ) : (
                      <div>
                        <label
                          htmlFor="revise-source-utc"
                          className="block text-xs font-semibold text-neutral-800 dark:text-neutral-200"
                        >
                          Revision Publication Timestamp (UTC)
                        </label>
                        <input
                          id="revise-source-utc"
                          type="text"
                          value={reviseSourceUtcInput}
                          disabled={isSubmitting}
                          onChange={(e) => {
                            setReviseSourceUtcInput(e.target.value);
                            setRevisePreviewLocked(false);
                            setReviseWarningAckKey(null);
                          }}
                          placeholder="2026-11-06T13:30:00Z"
                          className="mt-1.5 min-h-[44px] w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 font-mono text-xs text-neutral-950 focus-visible:outline-2 focus-visible:outline-amber-600 dark:border-neutral-700 dark:bg-neutral-900 dark:text-white"
                        />
                        <p className="mt-1 text-[11px] text-neutral-500 dark:text-neutral-400">
                          Requires explicit &quot;Z&quot; or numeric offset (e.g. .000Z or -05:00). Bare wall-clock times are rejected.
                        </p>
                      </div>
                    )}

                    {reviseTimestampResolution.ok && (
                      <p className="rounded-md border border-neutral-200 bg-neutral-50 px-2.5 py-1.5 font-mono text-[11px] text-neutral-700 dark:border-neutral-800 dark:bg-neutral-900 dark:text-neutral-300">
                        Resolved UTC: {reviseTimestampResolution.utcIso} · Eastern:{' '}
                        {reviseTimestampResolution.easternLabel}
                      </p>
                    )}

                    {reviseTimestampResolution.ok &&
                      revisePlausibility?.hasWarnings && (
                        <PublicationPlausibilityPanel
                          assessment={revisePlausibility}
                          utcIso={reviseTimestampResolution.utcIso}
                          easternLabel={reviseTimestampResolution.easternLabel}
                          checkboxId="revise-plausibility-ack"
                          isAcknowledged={reviseWarningsAcknowledged}
                          isDisabled={isSubmitting}
                          variant="draft"
                          onToggleAcknowledgment={(checked) => {
                            setReviseWarningAckKey(
                              checked ? reviseExpectedAckKey : null,
                            );
                            if (!checked) {
                              setRevisePreviewLocked(false);
                            }
                          }}
                        />
                      )}
                  </div>

                  <div>
                    <label
                      htmlFor="revise-note"
                      className="block text-xs font-semibold text-neutral-800 dark:text-neutral-200"
                    >
                      Official Revision Note (Required, max 500 chars)
                    </label>
                    <textarea
                      id="revise-note"
                      rows={3}
                      maxLength={MAX_REVISION_NOTE_LENGTH}
                      value={reviseNoteInput}
                      disabled={isSubmitting}
                      onChange={(e) => {
                        setReviseNoteInput(e.target.value);
                        setRevisePreviewLocked(false);
                      }}
                      placeholder="Benchmark or second-estimate revision published by issuing agency."
                      className="mt-1.5 w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-xs text-neutral-950 focus-visible:outline-2 focus-visible:outline-amber-600 dark:border-neutral-700 dark:bg-neutral-900 dark:text-white"
                    />
                  </div>

                  {(reviseNewValueInput.length > 0 ||
                    reviseSourceUrlInput.length > 0 ||
                    reviseDateEt.length > 0 ||
                    reviseTimeEt.length > 0 ||
                    reviseSourceUtcInput.length > 0 ||
                    reviseNoteInput.length > 0) &&
                    reviseValidation &&
                    !reviseValidation.ok && (
                      <p
                        role="alert"
                        className="rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-xs text-rose-900 dark:border-rose-800 dark:bg-rose-950/30 dark:text-rose-200"
                      >
                        {reviseValidation.message}
                      </p>
                    )}

                  {reviseValidation?.ok && (
                    <div className="space-y-1.5 rounded-lg border border-amber-300 bg-amber-50/70 p-3 text-xs dark:border-amber-700/60 dark:bg-amber-950/20">
                      <p className="font-mono font-semibold text-amber-900 dark:text-amber-300">
                        REVISION PREVIEW · {reviseValidation.release.id} /{' '}
                        {reviseValidation.build.revisionId}
                      </p>
                      <p className="font-mono text-neutral-900 dark:text-white">
                        Change:{' '}
                        {String(reviseValidation.build.revisionPayload.previousValue)}{' '}
                        &rarr;{' '}
                        {String(reviseValidation.build.revisionPayload.newValue)}{' '}
                        {reviseValidation.release.unitLabel}
                      </p>
                      <p className="font-mono text-neutral-700 dark:text-neutral-300">
                        Published UTC: {reviseValidation.parsedUtc.utcIso}
                      </p>
                      <p className="font-mono text-neutral-700 dark:text-neutral-300">
                        Eastern Time: {reviseValidation.parsedUtc.easternLabel}
                      </p>
                      <p className="text-neutral-700 dark:text-neutral-300">
                        Note: {reviseValidation.build.revisionPayload.revisionNote}
                      </p>
                    </div>
                  )}

                  {!revisePreviewLocked ? (
                    <button
                      type="button"
                      disabled={
                        isSubmitting ||
                        !reviseValidation?.ok ||
                        reviseBlockedByWarningAck
                      }
                      onClick={() => {
                        if (
                          reviseValidation?.ok &&
                          !reviseBlockedByWarningAck
                        ) {
                          setRevisePreviewLocked(true);
                          setWriteFeedback({ kind: 'idle' });
                        }
                      }}
                      className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg bg-neutral-950 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-neutral-800 focus-visible:outline-2 focus-visible:outline-amber-600 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-amber-500 dark:text-neutral-950 dark:hover:bg-amber-400"
                    >
                      <span>Review Official Revision</span>
                    </button>
                  ) : (
                    <div className="space-y-2.5 rounded-lg border border-neutral-900 bg-neutral-950 p-3.5 text-white dark:border-amber-500/70">
                      <div className="flex items-center gap-2 text-xs font-semibold text-amber-300">
                        <Lock className="h-3.5 w-3.5 shrink-0" />
                        <span>
                          Confirm Immutable Revision ({reviseValidation?.ok ? reviseValidation.build.revisionId : ''})
                        </span>
                      </div>
                      {reviseValidation?.ok && (
                        <p className="font-mono text-[11px] text-neutral-200">
                          {reviseValidation.parsedUtc.utcIso} ·{' '}
                          {reviseValidation.parsedUtc.easternLabel}
                        </p>
                      )}
                      {reviseTimestampResolution.ok &&
                        revisePlausibility?.hasWarnings && (
                          <PublicationPlausibilityPanel
                            assessment={revisePlausibility}
                            utcIso={reviseTimestampResolution.utcIso}
                            easternLabel={reviseTimestampResolution.easternLabel}
                            checkboxId="revise-plausibility-ack-confirm"
                            isAcknowledged={reviseWarningsAcknowledged}
                            isDisabled={isSubmitting}
                            variant="confirm"
                          />
                        )}
                      <p className="text-[11px] leading-relaxed text-neutral-300">
                        Historical revision documents are append-only and never overwritten or deleted.
                      </p>
                      <div className="flex flex-col gap-2 sm:flex-row">
                        <button
                          type="button"
                          disabled={
                            isSubmitting ||
                            !reviseValidation?.ok ||
                            reviseBlockedByWarningAck
                          }
                          aria-busy={isSubmitting}
                          onClick={() => void handleConfirmRecordRevision()}
                          className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded-lg bg-amber-500 px-3 py-2 text-xs font-bold text-neutral-950 transition-colors hover:bg-amber-400 disabled:cursor-not-allowed disabled:opacity-60"
                        >
                          {isSubmitting
                            ? 'Recording...'
                            : 'Confirm & Record Official Revision'}
                        </button>
                        <button
                          type="button"
                          disabled={isSubmitting}
                          onClick={() => setRevisePreviewLocked(false)}
                          className="inline-flex min-h-[44px] items-center justify-center rounded-lg border border-neutral-600 px-3 py-2 text-xs font-medium text-neutral-200 hover:bg-neutral-800 disabled:opacity-60"
                        >
                          Edit Draft
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </section>

        {/* Right/Bottom Column: Persisted Releases Directory & Revision History */}
        <section
          aria-label="Persisted Economic Releases and Revision History"
          className="min-w-0 space-y-5 lg:col-span-7"
        >
          <div className="rounded-xl border border-neutral-200 bg-white p-5 sm:p-6 dark:border-neutral-800 dark:bg-neutral-950">
            <div className="flex flex-col justify-between gap-3 border-b border-neutral-200 pb-4 sm:flex-row sm:items-center dark:border-neutral-800">
              <div>
                <h3 className="font-display text-base font-bold text-neutral-950 dark:text-white">
                  Economic Releases Ledger
                </h3>
                <p className="mt-0.5 text-xs text-neutral-600 dark:text-neutral-300">
                  Read-only ledger of persisted official economic releases.
                </p>
              </div>

              <div className="w-full sm:w-56">
                <label htmlFor="filter-indicator" className="sr-only">
                  Filter releases by indicator
                </label>
                <select
                  id="filter-indicator"
                  value={indicatorFilter}
                  onChange={(e) => setIndicatorFilter(e.target.value)}
                  className="min-h-[44px] w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-xs text-neutral-950 focus-visible:outline-2 focus-visible:outline-amber-600 dark:border-neutral-700 dark:bg-neutral-900 dark:text-white"
                >
                  <option value="all">All Indicators ({allReleases.length})</option>
                  {USD_INDICATOR_REGISTRY.map((ind) => (
                    <option key={ind.id} value={ind.id}>
                      {ind.code}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {releasesState.status === 'loading' && (
              <div
                role="status"
                className="flex items-center gap-2.5 py-6 text-sm text-neutral-700 dark:text-neutral-300"
              >
                <RefreshCw className="h-4 w-4 shrink-0 animate-spin text-amber-600 dark:text-amber-400" />
                <span>Loading official releases from Firestore...</span>
              </div>
            )}

            {releasesState.status === 'error' && (
              <div
                role="alert"
                className="mt-4 rounded-lg border border-rose-300 bg-rose-50 p-4 text-xs text-rose-900 dark:border-rose-800 dark:bg-rose-950/30 dark:text-rose-200"
              >
                {releasesState.message}
              </div>
            )}

            {(releasesState.status === 'empty' ||
              (releasesState.status === 'ready' &&
                filteredReleases.length === 0)) && (
              <p className="py-6 text-sm text-neutral-600 dark:text-neutral-300">
                No persisted economic releases found for the current filter. Use Create Scheduled Release to initialize one.
              </p>
            )}

            {releasesState.status === 'ready' && filteredReleases.length > 0 && (
              <div className="mt-4 divide-y divide-neutral-200 dark:divide-neutral-800">
                {filteredReleases.map((release) => {
                  const def = INDICATOR_BY_ID.get(release.indicatorId);
                  const classified = classifyEconomicRelease(release);
                  const scheduledDisplay = formatReleaseTimestamps(
                    timestampToMillis(release.scheduledReleaseUtc),
                  );
                  const publishedDisplay = formatReleaseTimestamps(
                    timestampToMillis(release.sourcePublishedUtc),
                  );
                  const safeUrl = isSafeHttpsUrl(release.sourceUrl)
                    ? release.sourceUrl
                    : null;

                  return (
                    <article
                      key={release.id}
                      aria-label={`Release ${release.id}`}
                      className="min-w-0 py-4 first:pt-0 last:pb-0"
                    >
                      <div className="flex flex-col justify-between gap-2 sm:flex-row sm:items-start">
                        <div className="min-w-0">
                          <p className="text-sm font-bold text-neutral-950 dark:text-white">
                            {def?.name ?? release.indicatorCode}
                          </p>
                          <p className="mt-0.5 font-mono text-xs text-neutral-600 dark:text-neutral-400">
                            {release.indicatorCode} · {release.referencePeriod} ·{' '}
                            <span className="break-all">{release.id}</span>
                          </p>
                        </div>

                        <div className="flex shrink-0 items-center gap-2 font-mono text-xs font-semibold tabular-nums">
                          <span
                            className={
                              classified.status === 'released'
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : classified.status === 'revised'
                                  ? 'text-amber-700 dark:text-amber-400'
                                  : classified.status === 'missing'
                                    ? 'text-rose-700 dark:text-rose-400'
                                    : 'text-neutral-700 dark:text-neutral-300'
                            }
                          >
                            {classified.statusLabel}
                          </span>
                          <span aria-hidden="true" className="text-neutral-400">
                            ·
                          </span>
                          <span className="text-neutral-800 dark:text-neutral-200">
                            Rev #{classified.revisionNumber}
                          </span>
                        </div>
                      </div>

                      <dl className="mt-3 grid grid-cols-1 gap-x-4 gap-y-2 text-xs sm:grid-cols-2">
                        <div className="min-w-0">
                          <dt className="text-neutral-500 dark:text-neutral-400">
                            Actual Value &amp; Unit
                          </dt>
                          <dd className="mt-0.5 font-mono font-semibold text-neutral-950 tabular-nums dark:text-white">
                            {formatReleaseValue(
                              classified.officialValue,
                              release.unitLabel,
                            )}
                          </dd>
                          {classified.revisedFromValue !== null && (
                            <dd className="mt-0.5 font-mono text-[11px] text-neutral-500 tabular-nums dark:text-neutral-400">
                              Revised from:{' '}
                              {String(normalizeNumericZero(classified.revisedFromValue))}{' '}
                              {release.unitLabel}
                            </dd>
                          )}
                        </div>

                        <div className="min-w-0">
                          <dt className="text-neutral-500 dark:text-neutral-400">
                            Scheduled Time (ET / UTC)
                          </dt>
                          <dd className="mt-0.5 font-mono text-neutral-900 tabular-nums dark:text-neutral-100">
                            {scheduledDisplay.easternLabel}
                          </dd>
                          <dd className="font-mono text-[11px] text-neutral-500 tabular-nums dark:text-neutral-400">
                            {scheduledDisplay.utcIso}
                          </dd>
                        </div>

                        <div className="min-w-0">
                          <dt className="text-neutral-500 dark:text-neutral-400">
                            Source Publication Timestamp
                          </dt>
                          <dd className="mt-0.5 font-mono text-neutral-900 tabular-nums dark:text-neutral-100">
                            {publishedDisplay.utcIso}
                          </dd>
                          {publishedDisplay.utcIso !== 'Unpublished' && (
                            <dd className="font-mono text-[11px] text-neutral-500 tabular-nums dark:text-neutral-400">
                              {publishedDisplay.easternLabel}
                            </dd>
                          )}
                        </div>

                        <div className="min-w-0">
                          <dt className="text-neutral-500 dark:text-neutral-400">
                            Official Source Link
                          </dt>
                          <dd className="mt-0.5 break-all font-mono">
                            {safeUrl ? (
                              <a
                                href={safeUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 text-amber-700 underline hover:text-amber-800 dark:text-amber-400 dark:hover:text-amber-300"
                              >
                                <span className="break-all">{safeUrl}</span>
                                <ExternalLink className="h-3 w-3 shrink-0" />
                              </a>
                            ) : (
                              <span className="text-neutral-500 dark:text-neutral-400">
                                None
                              </span>
                            )}
                          </dd>
                        </div>
                      </dl>

                      <div className="mt-3 flex flex-wrap gap-2">
                        {(classified.status === 'scheduled' ||
                          classified.status === 'missing') && (
                          <button
                            type="button"
                            onClick={() => {
                              setPublishReleaseId(release.id);
                              setPublishPreviewLocked(false);
                              setActiveMode('publish');
                            }}
                            className="inline-flex min-h-[44px] items-center rounded-lg border border-neutral-300 px-3 py-1.5 text-xs font-medium text-neutral-900 hover:bg-neutral-100 dark:border-neutral-700 dark:text-neutral-100 dark:hover:bg-neutral-800"
                          >
                            Publish Actual
                          </button>
                        )}

                        {classified.status === 'scheduled' && (
                          <button
                            type="button"
                            onClick={() => {
                              setMissingReleaseId(release.id);
                              setMissingPreviewLocked(false);
                              setActiveMode('missing');
                            }}
                            className="inline-flex min-h-[44px] items-center rounded-lg border border-neutral-300 px-3 py-1.5 text-xs font-medium text-neutral-900 hover:bg-neutral-100 dark:border-neutral-700 dark:text-neutral-100 dark:hover:bg-neutral-800"
                          >
                            Mark Missing
                          </button>
                        )}

                        {(classified.status === 'released' ||
                          classified.status === 'revised') && (
                          <button
                            type="button"
                            onClick={() => {
                              setReviseReleaseId(release.id);
                              setRevisePreviewLocked(false);
                              setActiveMode('revise');
                            }}
                            className="inline-flex min-h-[44px] items-center rounded-lg border border-neutral-300 px-3 py-1.5 text-xs font-medium text-neutral-900 hover:bg-neutral-100 dark:border-neutral-700 dark:text-neutral-100 dark:hover:bg-neutral-800"
                          >
                            Record Revision
                          </button>
                        )}

                        <button
                          type="button"
                          onClick={() => void loadRevisionsForRelease(release.id)}
                          className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-neutral-300 px-3 py-1.5 text-xs font-medium text-neutral-900 hover:bg-neutral-100 dark:border-neutral-700 dark:text-neutral-100 dark:hover:bg-neutral-800"
                        >
                          <History className="h-3.5 w-3.5 shrink-0" />
                          <span>Inspect Revisions</span>
                        </button>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </div>

          {/* Immutable Revision History Panel */}
          <section
            aria-label="Immutable Revision History"
            className="rounded-xl border border-neutral-200 bg-white p-5 sm:p-6 dark:border-neutral-800 dark:bg-neutral-950"
          >
            <div className="flex items-center justify-between gap-2 border-b border-neutral-200 pb-3 dark:border-neutral-800">
              <div className="flex items-center gap-2">
                <History className="h-4 w-4 shrink-0 text-amber-700 dark:text-amber-400" />
                <h3 className="font-display text-base font-bold text-neutral-950 dark:text-white">
                  Immutable Revision History
                  {inspectedReleaseId ? ` · ${inspectedReleaseId}` : ''}
                </h3>
              </div>
            </div>

            {!inspectedReleaseId && (
              <p className="mt-3 text-xs text-neutral-600 dark:text-neutral-400">
                Select &ldquo;Inspect Revisions&rdquo; or open a release in Record Official Revision to audit immutable revision entries.
              </p>
            )}

            {inspectedReleaseId && revisionsState.status === 'loading' && (
              <p role="status" className="mt-3 text-xs text-neutral-600 dark:text-neutral-300">
                Loading immutable revision records...
              </p>
            )}

            {inspectedReleaseId && revisionsState.status === 'error' && (
              <p
                role="alert"
                className="mt-3 rounded-lg border border-rose-300 bg-rose-50 p-3 text-xs text-rose-900 dark:border-rose-800 dark:bg-rose-950/30 dark:text-rose-200"
              >
                {revisionsState.message}
              </p>
            )}

            {inspectedReleaseId && revisionsState.status === 'empty' && (
              <p className="mt-3 text-xs text-neutral-600 dark:text-neutral-400">
                No revisions recorded yet for {inspectedReleaseId} (revision #0).
              </p>
            )}

            {inspectedReleaseId && revisionsState.status === 'ready' && (
              <div className="mt-3 divide-y divide-neutral-200 dark:divide-neutral-800">
                {revisionsState.data.map((rev) => {
                  const pubDisplay = formatReleaseTimestamps(
                    timestampToMillis(rev.sourcePublishedUtc),
                  );
                  const revSafeUrl = isSafeHttpsUrl(rev.sourceUrl)
                    ? rev.sourceUrl
                    : null;
                  const inspectedUnit =
                    allReleases.find((r) => r.id === inspectedReleaseId)
                      ?.unitLabel ?? '';
                  return (
                    <div
                      key={rev.id}
                      className="space-y-1.5 py-3 text-xs first:pt-0 last:pb-0"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-mono font-bold text-amber-800 dark:text-amber-400">
                          {rev.id} (Revision #{rev.revisionNumber})
                        </span>
                        <span className="font-mono text-neutral-950 tabular-nums dark:text-white">
                          {rev.previousValue === null
                            ? 'None'
                            : `${String(normalizeNumericZero(rev.previousValue))}${inspectedUnit ? ` ${inspectedUnit}` : ''}`}{' '}
                          &rarr; {String(normalizeNumericZero(rev.newValue))}
                          {inspectedUnit ? ` ${inspectedUnit}` : ''}
                        </span>
                      </div>
                      <p className="font-mono text-[11px] text-neutral-600 dark:text-neutral-400">
                        Published: {pubDisplay.utcIso} · {pubDisplay.easternLabel}
                      </p>
                      {rev.revisionNote && (
                        <p className="text-neutral-800 dark:text-neutral-200">
                          {rev.revisionNote}
                        </p>
                      )}
                      {revSafeUrl && (
                        <a
                          href={revSafeUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 break-all font-mono text-[11px] text-amber-700 underline dark:text-amber-400"
                        >
                          <span>{revSafeUrl}</span>
                          <ExternalLink className="h-3 w-3 shrink-0" />
                        </a>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </section>
      </div>
      )}

      <AdminIndicatorSeedDryRunCard />
    </div>
  );
}
