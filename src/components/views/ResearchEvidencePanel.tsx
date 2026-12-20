import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  ExternalLink,
  RefreshCw,
  ShieldAlert,
  WifiOff,
} from 'lucide-react';
import type { Timestamp } from 'firebase/firestore';
import { USD_INDICATOR_REGISTRY } from '../../data/usdIndicatorRegistry';
import { classifyResearchSourceUrl } from '../../services/adminReleasePayloadBuilder';
import type { ReadFailureStatus } from '../../services/firestoreMacroReadService';
import {
  formatUtcMsToEasternReleaseTime,
  getDaysInCalendarMonth,
} from '../../services/releaseTimezoneService';
import {
  buildResearchEvidenceCreatePayload,
  generateResearchEvidenceId,
  MAX_RESEARCH_EVIDENCE_EXCERPT_LENGTH,
  MAX_RESEARCH_EVIDENCE_SOURCE_NAME_LENGTH,
  MAX_RESEARCH_EVIDENCE_TITLE_LENGTH,
} from '../../services/researchEvidencePayloadBuilder';
import type {
  CreateResearchEvidenceInput,
  CreateResearchEvidenceResult,
} from '../../services/researchEvidenceService';
import type {
  EconomicReleaseDoc,
  PreReleaseForecastDoc,
  ResearchEvidenceDoc,
  UsdIndicatorDefinition,
} from '../../types/macro';

export type ResearchEvidenceLoadState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready'; data: ResearchEvidenceDoc[]; fetchedAtIso: string }
  | { status: 'empty'; data: []; fetchedAtIso: string }
  | {
      status: 'error';
      reason: ReadFailureStatus;
      message: string;
    };

export interface ResearchEvidencePanelProps {
  currentUid: string;
  releases: EconomicReleaseDoc[];
  forecasts: PreReleaseForecastDoc[];
  evidenceState: ResearchEvidenceLoadState;
  isSubmitting: boolean;
  onRefreshEvidence: () => void;
  onCreateEvidence: (
    input: CreateResearchEvidenceInput,
  ) => Promise<CreateResearchEvidenceResult>;
}

const INDICATOR_BY_ID = new Map<string, UsdIndicatorDefinition>(
  USD_INDICATOR_REGISTRY.map((entry) => [entry.id, entry]),
);

const UTC_TIMESTAMP_INPUT_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?(Z|[+-]\d{2}:\d{2})?$/i;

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

function formatDualTimestamp(ms: number | null): {
  utcIso: string;
  easternLabel: string;
} {
  if (ms === null) {
    return {
      utcIso: 'null (Unknown)',
      easternLabel: 'Unknown (null)',
    };
  }
  const formatted = formatUtcMsToEasternReleaseTime(ms);
  if (!formatted.ok) {
    return {
      utcIso: new Date(ms).toISOString(),
      easternLabel: 'UTC Timestamp',
    };
  }
  const pad = (n: number) => String(n).padStart(2, '0');
  const { components, abbreviation, utcOffset, utcIso } = formatted;
  return {
    utcIso,
    easternLabel: `${components.year}-${pad(components.month)}-${pad(components.day)} ${pad(components.hour)}:${pad(components.minute)} ${abbreviation} (${utcOffset})`,
  };
}

function parseOptionalUtcTimestampInput(
  raw: string,
):
  | {
      ok: true;
      utcMs: number | null;
      utcIso: string;
      easternLabel: string;
    }
  | { ok: false; message: string } {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return {
      ok: true,
      utcMs: null,
      utcIso: 'null (Unknown)',
      easternLabel: 'Unknown (null)',
    };
  }

  const match = UTC_TIMESTAMP_INPUT_PATTERN.exec(trimmed);
  if (!match) {
    return {
      ok: false,
      message:
        'Optional publication timestamp must use UTC format "YYYY-MM-DDTHH:mm:ssZ" or "YYYY-MM-DD HH:mm" (or leave blank for null).',
    };
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = match[6] !== undefined ? Number(match[6]) : 0;
  const suffix = match[7];

  if (month < 1 || month > 12) {
    return {
      ok: false,
      message: 'Source publication timestamp has an invalid calendar month.',
    };
  }
  const maxDay = getDaysInCalendarMonth(year, month);
  if (day < 1 || day > maxDay) {
    return {
      ok: false,
      message: `Source publication day ${day} is invalid for ${year}-${String(month).padStart(2, '0')} (max ${maxDay}).`,
    };
  }
  if (hour > 23 || minute > 59 || second > 59) {
    return {
      ok: false,
      message: 'Source publication time-of-day is out of range.',
    };
  }

  let utcMs: number;
  if (!suffix || suffix.toUpperCase() === 'Z') {
    utcMs = Date.UTC(year, month - 1, day, hour, minute, second);
  } else {
    const normalizedIso = `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${String(second).padStart(2, '0')}${suffix}`;
    utcMs = Date.parse(normalizedIso);
  }

  if (!Number.isFinite(utcMs)) {
    return {
      ok: false,
      message: 'Unable to parse optional source publication timestamp.',
    };
  }

  const formatted = formatDualTimestamp(utcMs);
  return {
    ok: true,
    utcMs,
    utcIso: formatted.utcIso,
    easternLabel: formatted.easternLabel,
  };
}

export function ResearchEvidencePanel({
  currentUid,
  releases,
  forecasts,
  evidenceState,
  isSubmitting,
  onRefreshEvidence,
  onCreateEvidence,
}: ResearchEvidencePanelProps) {
  const defaultIndicatorId = USD_INDICATOR_REGISTRY[0]?.id ?? 'usd-nfp';

  // Form state
  const [indicatorId, setIndicatorId] = useState<string>(defaultIndicatorId);
  const [releaseId, setReleaseId] = useState<string>('');
  const [forecastId, setForecastId] = useState<string>('');
  const [title, setTitle] = useState<string>('');
  const [sourceName, setSourceName] = useState<string>('');
  const [sourceUrl, setSourceUrl] = useState<string>('');
  const [sourcePublishedUtcInput, setSourcePublishedUtcInput] =
    useState<string>('');
  const [excerpt, setExcerpt] = useState<string>('');

  // Two-step immutable review state
  const [formAttempted, setFormAttempted] = useState<boolean>(false);
  const [frozenEvidenceId, setFrozenEvidenceId] = useState<string | null>(null);
  const [isReviewConfirmed, setIsReviewConfirmed] = useState<boolean>(false);

  // Feedback banners
  const [localError, setLocalError] = useState<string | null>(null);
  const [localSuccess, setLocalSuccess] = useState<string | null>(null);

  // History filters
  const [filterIndicatorId, setFilterIndicatorId] = useState<string>('all');
  const [filterReleaseId, setFilterReleaseId] = useState<string>('all');
  const [filterForecastId, setFilterForecastId] = useState<string>('all');

  const invalidateReviewState = useCallback(() => {
    setIsReviewConfirmed(false);
    setFrozenEvidenceId(null);
    setLocalError(null);
    setLocalSuccess(null);
  }, []);

  // Account isolation: wipe form, frozen ID, review confirmation, feedback, and filters on UID change
  useEffect(() => {
    setIndicatorId(defaultIndicatorId);
    setReleaseId('');
    setForecastId('');
    setTitle('');
    setSourceName('');
    setSourceUrl('');
    setSourcePublishedUtcInput('');
    setExcerpt('');
    setFormAttempted(false);
    setFrozenEvidenceId(null);
    setIsReviewConfirmed(false);
    setLocalError(null);
    setLocalSuccess(null);
    setFilterIndicatorId('all');
    setFilterReleaseId('all');
    setFilterForecastId('all');
  }, [currentUid, defaultIndicatorId]);

  const sortedReleases = useMemo(() => {
    return [...releases].sort((a, b) => {
      const aMatch = a.indicatorId === indicatorId ? 0 : 1;
      const bMatch = b.indicatorId === indicatorId ? 0 : 1;
      if (aMatch !== bMatch) {
        return aMatch - bMatch;
      }
      return (
        (timestampToMillis(b.scheduledReleaseUtc) ?? 0) -
        (timestampToMillis(a.scheduledReleaseUtc) ?? 0)
      );
    });
  }, [releases, indicatorId]);

  const ownerForecasts = useMemo(() => {
    return forecasts
      .filter((f) => f.ownerUid === currentUid)
      .sort((a, b) => {
        const aMatch = a.indicatorId === indicatorId ? 0 : 1;
        const bMatch = b.indicatorId === indicatorId ? 0 : 1;
        if (aMatch !== bMatch) {
          return aMatch - bMatch;
        }
        return (
          (timestampToMillis(b.updatedAt) ?? 0) -
          (timestampToMillis(a.updatedAt) ?? 0)
        );
      });
  }, [forecasts, currentUid, indicatorId]);

  const validation = useMemo(() => {
    const publishedCheck = parseOptionalUtcTimestampInput(
      sourcePublishedUtcInput,
    );
    if (!publishedCheck.ok) {
      return { ok: false as const, message: publishedCheck.message };
    }

    const previewRes = buildResearchEvidenceCreatePayload({
      ownerUid: currentUid,
      indicatorId,
      releaseId: releaseId || null,
      forecastId: forecastId || null,
      title,
      sourceName,
      sourceUrl,
      sourcePublishedUtcMs: publishedCheck.utcMs,
      excerpt,
      evidenceId: frozenEvidenceId ?? 'pending_review_id',
    });

    if (!previewRes.ok) {
      return { ok: false as const, message: previewRes.error.message };
    }

    return {
      ok: true as const,
      publishedInfo: publishedCheck,
      built: previewRes.data,
    };
  }, [
    currentUid,
    indicatorId,
    releaseId,
    forecastId,
    title,
    sourceName,
    sourceUrl,
    sourcePublishedUtcInput,
    excerpt,
    frozenEvidenceId,
  ]);

  const handleEnterReview = () => {
    if (isSubmitting) {
      return;
    }
    setFormAttempted(true);
    setLocalError(null);
    setLocalSuccess(null);

    if (!validation.ok) {
      setIsReviewConfirmed(false);
      setFrozenEvidenceId(null);
      return;
    }

    const generated = generateResearchEvidenceId(currentUid, indicatorId);
    if (!generated.ok) {
      setLocalError(generated.error.message);
      setIsReviewConfirmed(false);
      setFrozenEvidenceId(null);
      return;
    }

    setFrozenEvidenceId(generated.data);
    setIsReviewConfirmed(true);
  };

  const handleConfirmSave = async () => {
    if (
      isSubmitting ||
      !isReviewConfirmed ||
      !frozenEvidenceId ||
      !validation.ok
    ) {
      return;
    }

    setLocalError(null);
    setLocalSuccess(null);

    const { payload } = validation.built;
    const res = await onCreateEvidence({
      ownerUid: currentUid,
      evidenceId: frozenEvidenceId,
      indicatorId: payload.indicatorId,
      releaseId: payload.releaseId,
      forecastId: payload.forecastId,
      title: payload.title,
      sourceName: payload.sourceName,
      sourceUrl: payload.sourceUrl,
      sourcePublishedUtcMs: payload.sourcePublishedUtc
        ? payload.sourcePublishedUtc.utcMs
        : null,
      excerpt: payload.excerpt,
    });

    if (!res.ok) {
      setLocalError(
        res.committed === 'unverified'
          ? `${res.message} Refresh evidence history to verify status.`
          : res.message,
      );
      setIsReviewConfirmed(false);
      setFrozenEvidenceId(null);
      return;
    }

    setLocalSuccess(
      `Saved immutable research evidence ${res.evidenceId} (${res.document.indicatorId}).`,
    );
    setTitle('');
    setSourceName('');
    setSourceUrl('');
    setSourcePublishedUtcInput('');
    setExcerpt('');
    setReleaseId('');
    setForecastId('');
    setFormAttempted(false);
    setIsReviewConfirmed(false);
    setFrozenEvidenceId(null);
  };

  const evidenceRecords = useMemo(
    () => (evidenceState.status === 'ready' ? evidenceState.data : []),
    [evidenceState],
  );

  const releaseFilterOptions = useMemo(() => {
    const ids = new Map<string, string>();
    for (const rel of releases) {
      ids.set(rel.id, `${rel.indicatorCode} · ${rel.referencePeriod} (${rel.id})`);
    }
    for (const ev of evidenceRecords) {
      if (ev.releaseId && !ids.has(ev.releaseId)) {
        ids.set(ev.releaseId, ev.releaseId);
      }
    }
    return Array.from(ids.entries()).map(([id, label]) => ({ id, label }));
  }, [releases, evidenceRecords]);

  const forecastFilterOptions = useMemo(() => {
    const ids = new Map<string, string>();
    for (const fc of forecasts) {
      if (fc.ownerUid !== currentUid) {
        continue;
      }
      const def = INDICATOR_BY_ID.get(fc.indicatorId);
      ids.set(
        fc.id,
        `${def?.code ?? fc.indicatorId} · ${fc.referencePeriod} (${fc.lockState})`,
      );
    }
    for (const ev of evidenceRecords) {
      if (ev.forecastId && !ids.has(ev.forecastId)) {
        ids.set(ev.forecastId, ev.forecastId);
      }
    }
    return Array.from(ids.entries()).map(([id, label]) => ({ id, label }));
  }, [forecasts, currentUid, evidenceRecords]);

  const filteredEvidence = useMemo(() => {
    return evidenceRecords.filter((item) => {
      if (
        filterIndicatorId !== 'all' &&
        item.indicatorId !== filterIndicatorId
      ) {
        return false;
      }
      if (
        filterReleaseId !== 'all' &&
        (item.releaseId ?? null) !== filterReleaseId
      ) {
        return false;
      }
      if (
        filterForecastId !== 'all' &&
        (item.forecastId ?? null) !== filterForecastId
      ) {
        return false;
      }
      return true;
    });
  }, [
    evidenceRecords,
    filterIndicatorId,
    filterReleaseId,
    filterForecastId,
  ]);

  const hasActiveFilter =
    filterIndicatorId !== 'all' ||
    filterReleaseId !== 'all' ||
    filterForecastId !== 'all';

  return (
    <div className="space-y-6">
      {localSuccess && (
        <div
          role="status"
          className="rounded-xl border border-amber-400 bg-amber-50/70 p-4 text-sm text-neutral-950 dark:border-amber-500/60 dark:bg-amber-950/30 dark:text-neutral-100"
        >
          <div className="flex items-start gap-2.5">
            <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-amber-700 dark:text-amber-400" />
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
        {/* Left Column: Create Research Evidence */}
        <section
          aria-label="Create Research Evidence"
          className="min-w-0 rounded-xl border border-neutral-200 bg-white p-5 sm:p-6 lg:col-span-5 dark:border-neutral-800 dark:bg-neutral-950"
        >
          <div className="border-b border-neutral-200 pb-4 dark:border-neutral-800">
            <div className="flex items-center gap-2">
              <BookOpen className="h-4 w-4 shrink-0 text-amber-700 dark:text-amber-400" />
              <h3 className="font-display text-base font-bold text-neutral-950 dark:text-white">
                Log Research Evidence
              </h3>
            </div>
            <p className="mt-1 text-xs leading-relaxed text-neutral-600 dark:text-neutral-400">
              Record private, immutable supporting research notes with HTTPS source links. Domain matching does not verify webpage contents, and unknown publication timestamps stay null.
            </p>
          </div>

          <div className="mt-4 space-y-4">
            <div>
              <label
                htmlFor="evidence-indicator"
                className="block text-xs font-semibold text-neutral-800 dark:text-neutral-200"
              >
                USD Indicator
              </label>
              <select
                id="evidence-indicator"
                value={indicatorId}
                disabled={isSubmitting}
                onChange={(e) => {
                  const nextIndicatorId = e.target.value;
                  setIndicatorId(nextIndicatorId);
                  invalidateReviewState();
                }}
                className="mt-1.5 min-h-[44px] w-full min-w-0 rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm text-neutral-950 focus-visible:outline-2 focus-visible:outline-amber-500 disabled:opacity-60 dark:border-neutral-700 dark:bg-neutral-900 dark:text-white"
              >
                {USD_INDICATOR_REGISTRY.map((ind) => (
                  <option key={ind.id} value={ind.id}>
                    {ind.code} — {ind.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="evidence-release"
                  className="block text-xs font-semibold text-neutral-800 dark:text-neutral-200"
                >
                  Linked Release (Optional)
                </label>
                <select
                  id="evidence-release"
                  value={releaseId}
                  disabled={isSubmitting}
                  onChange={(e) => {
                    setReleaseId(e.target.value);
                    invalidateReviewState();
                  }}
                  className="mt-1.5 min-h-[44px] w-full min-w-0 rounded-lg border border-neutral-300 bg-white px-3 py-2 font-mono text-xs text-neutral-950 focus-visible:outline-2 focus-visible:outline-amber-500 disabled:opacity-60 dark:border-neutral-700 dark:bg-neutral-900 dark:text-white"
                >
                  <option value="">— No linked release —</option>
                  {sortedReleases.map((rel) => (
                    <option key={rel.id} value={rel.id}>
                      {rel.indicatorCode} · {rel.referencePeriod} ({rel.releaseStatus})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="evidence-forecast"
                  className="block text-xs font-semibold text-neutral-800 dark:text-neutral-200"
                >
                  Linked Forecast (Optional)
                </label>
                <select
                  id="evidence-forecast"
                  value={forecastId}
                  disabled={isSubmitting}
                  onChange={(e) => {
                    setForecastId(e.target.value);
                    invalidateReviewState();
                  }}
                  className="mt-1.5 min-h-[44px] w-full min-w-0 rounded-lg border border-neutral-300 bg-white px-3 py-2 font-mono text-xs text-neutral-950 focus-visible:outline-2 focus-visible:outline-amber-500 disabled:opacity-60 dark:border-neutral-700 dark:bg-neutral-900 dark:text-white"
                >
                  <option value="">— No linked forecast —</option>
                  {ownerForecasts.map((fc) => {
                    const def = INDICATOR_BY_ID.get(fc.indicatorId);
                    return (
                      <option key={fc.id} value={fc.id}>
                        {def?.code ?? fc.indicatorId} · {fc.referencePeriod} ({fc.lockState})
                      </option>
                    );
                  })}
                </select>
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="evidence-title"
                  className="block text-xs font-semibold text-neutral-800 dark:text-neutral-200"
                >
                  Evidence Title
                </label>
                <span className="font-mono text-[11px] text-neutral-500 tabular-nums dark:text-neutral-400">
                  {title.trim().length} / {MAX_RESEARCH_EVIDENCE_TITLE_LENGTH}
                </span>
              </div>
              <input
                id="evidence-title"
                type="text"
                value={title}
                disabled={isSubmitting}
                onChange={(e) => {
                  setTitle(e.target.value);
                  invalidateReviewState();
                }}
                placeholder="e.g. Cleveland Fed Core CPI Nowcast & Shelter Components"
                className="mt-1.5 min-h-[44px] w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm text-neutral-950 focus-visible:outline-2 focus-visible:outline-amber-500 disabled:opacity-60 dark:border-neutral-700 dark:bg-neutral-900 dark:text-white"
              />
            </div>

            <div>
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="evidence-source-name"
                  className="block text-xs font-semibold text-neutral-800 dark:text-neutral-200"
                >
                  Source Name
                </label>
                <span className="font-mono text-[11px] text-neutral-500 tabular-nums dark:text-neutral-400">
                  {sourceName.trim().length} /{' '}
                  {MAX_RESEARCH_EVIDENCE_SOURCE_NAME_LENGTH}
                </span>
              </div>
              <input
                id="evidence-source-name"
                type="text"
                value={sourceName}
                disabled={isSubmitting}
                onChange={(e) => {
                  setSourceName(e.target.value);
                  invalidateReviewState();
                }}
                placeholder="e.g. Bureau of Labor Statistics, Federal Reserve Bank of Cleveland"
                className="mt-1.5 min-h-[44px] w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm text-neutral-950 focus-visible:outline-2 focus-visible:outline-amber-500 disabled:opacity-60 dark:border-neutral-700 dark:bg-neutral-900 dark:text-white"
              />
            </div>

            <div>
              <label
                htmlFor="evidence-source-url"
                className="block text-xs font-semibold text-neutral-800 dark:text-neutral-200"
              >
                Source HTTPS URL
              </label>
              <input
                id="evidence-source-url"
                type="url"
                value={sourceUrl}
                disabled={isSubmitting}
                onChange={(e) => {
                  setSourceUrl(e.target.value);
                  invalidateReviewState();
                }}
                placeholder="https://www.bls.gov/news.release/cpi.nr0.htm"
                className="mt-1.5 min-h-[44px] w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 font-mono text-xs text-neutral-950 focus-visible:outline-2 focus-visible:outline-amber-500 disabled:opacity-60 dark:border-neutral-700 dark:bg-neutral-900 dark:text-white"
              />
            </div>

            <div>
              <label
                htmlFor="evidence-published-utc"
                className="block text-xs font-semibold text-neutral-800 dark:text-neutral-200"
              >
                Source Published UTC (Optional — leave blank if unknown)
              </label>
              <input
                id="evidence-published-utc"
                type="text"
                autoComplete="off"
                value={sourcePublishedUtcInput}
                disabled={isSubmitting}
                onChange={(e) => {
                  setSourcePublishedUtcInput(e.target.value);
                  invalidateReviewState();
                }}
                placeholder="YYYY-MM-DDTHH:mm:ssZ or leave blank for null"
                className="mt-1.5 min-h-[44px] w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 font-mono text-xs text-neutral-950 focus-visible:outline-2 focus-visible:outline-amber-500 disabled:opacity-60 dark:border-neutral-700 dark:bg-neutral-900 dark:text-white"
              />
              <p className="mt-1 text-[11px] text-neutral-500 dark:text-neutral-400">
                Leave empty when source publication time is unverified; stored as explicit null without substitution.
              </p>
            </div>

            <div>
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="evidence-excerpt"
                  className="block text-xs font-semibold text-neutral-800 dark:text-neutral-200"
                >
                  Research Excerpt
                </label>
                <span className="font-mono text-[11px] text-neutral-500 tabular-nums dark:text-neutral-400">
                  {excerpt.trim().length} / {MAX_RESEARCH_EVIDENCE_EXCERPT_LENGTH}
                </span>
              </div>
              <textarea
                id="evidence-excerpt"
                rows={4}
                value={excerpt}
                disabled={isSubmitting}
                onChange={(e) => {
                  setExcerpt(e.target.value);
                  invalidateReviewState();
                }}
                placeholder="Direct quote, data observation, or pre-release thesis note..."
                className="mt-1.5 w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm text-neutral-950 focus-visible:outline-2 focus-visible:outline-amber-500 disabled:opacity-60 dark:border-neutral-700 dark:bg-neutral-900 dark:text-white"
              />
            </div>

            {formAttempted && !validation.ok && (
              <p
                role="alert"
                className="break-words rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-xs text-rose-900 dark:border-rose-800 dark:bg-rose-950/30 dark:text-rose-200"
              >
                {validation.message}
              </p>
            )}

            {/* Preview & Two-Step Confirmation */}
            {isReviewConfirmed && frozenEvidenceId && validation.ok ? (
              <div
                role="region"
                aria-label="Confirm immutable research evidence save"
                className="space-y-3 rounded-lg border border-neutral-900 bg-neutral-950 p-4 text-white dark:border-amber-500/70"
              >
                <p className="text-xs font-semibold text-amber-300">
                  Immutable Research Evidence Review
                </p>
                <p className="text-[11px] leading-relaxed text-neutral-300">
                  Research evidence records cannot be edited or deleted once saved. Verify the fields below before committing.
                </p>

                <dl className="space-y-1.5 border-t border-neutral-800 pt-2.5 font-mono text-[11px] text-neutral-200">
                  <div className="break-all">
                    <dt className="inline text-neutral-400">Doc Path: </dt>
                    <dd className="inline font-semibold text-amber-300">
                      research_evidence/{frozenEvidenceId}
                    </dd>
                  </div>
                  <div className="break-words">
                    <dt className="inline text-neutral-400">Indicator: </dt>
                    <dd className="inline">
                      {validation.built.payload.indicatorId}
                    </dd>
                  </div>
                  <div className="break-words">
                    <dt className="inline text-neutral-400">Release: </dt>
                    <dd className="inline">
                      {validation.built.payload.releaseId ?? 'null'}
                    </dd>
                  </div>
                  <div className="break-words">
                    <dt className="inline text-neutral-400">Forecast: </dt>
                    <dd className="inline">
                      {validation.built.payload.forecastId ?? 'null'}
                    </dd>
                  </div>
                  <div className="break-words">
                    <dt className="inline text-neutral-400">
                      Published UTC:{' '}
                    </dt>
                    <dd className="inline">
                      {validation.built.payload.sourcePublishedUtc?.utcIso ??
                        'null (Unknown)'}
                    </dd>
                  </div>
                  <div className="break-all">
                    <dt className="inline text-neutral-400">Source URL: </dt>
                    <dd className="inline">
                      {validation.built.payload.sourceUrl}
                    </dd>
                  </div>
                  {(() => {
                    const previewClass = classifyResearchSourceUrl(
                      validation.built.payload.sourceUrl,
                    );
                    return (
                      <div className="break-words">
                        <dt className="inline text-neutral-400">
                          Source Class:{' '}
                        </dt>
                        <dd className="inline">
                          {previewClass.label}
                          {previewClass.hostname
                            ? ` (${previewClass.hostname})`
                            : ''}
                          {' — '}
                          {previewClass.disclaimer}
                        </dd>
                      </div>
                    );
                  })()}
                </dl>

                <div className="flex flex-col gap-2 pt-1 sm:flex-row">
                  <button
                    type="button"
                    disabled={isSubmitting}
                    aria-busy={isSubmitting}
                    onClick={() => void handleConfirmSave()}
                    className="inline-flex min-h-[44px] flex-1 items-center justify-center rounded-lg bg-amber-500 px-4 py-2 text-xs font-bold text-neutral-950 transition-colors hover:bg-amber-400 focus-visible:outline-2 focus-visible:outline-amber-500 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {isSubmitting
                      ? 'Saving...'
                      : 'Confirm & Save Immutable Evidence'}
                  </button>
                  <button
                    type="button"
                    disabled={isSubmitting}
                    onClick={() => {
                      setIsReviewConfirmed(false);
                      setFrozenEvidenceId(null);
                    }}
                    className="inline-flex min-h-[44px] items-center justify-center rounded-lg border border-neutral-600 px-3.5 py-2 text-xs font-medium text-neutral-200 hover:bg-neutral-800 focus-visible:outline-2 focus-visible:outline-amber-500 disabled:opacity-50"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                <div className="rounded-lg border border-neutral-200 bg-neutral-50 p-3.5 text-xs dark:border-neutral-800 dark:bg-neutral-900">
                  <p className="font-semibold text-neutral-900 dark:text-neutral-100">
                    Evidence Payload Preview
                  </p>
                  {validation.ok ? (
                    <dl className="mt-2 space-y-1 font-mono text-[11px] text-neutral-700 tabular-nums dark:text-neutral-300">
                      <div>
                        <dt className="inline text-neutral-500">Indicator: </dt>
                        <dd className="inline font-semibold">
                          {validation.built.payload.indicatorId}
                        </dd>
                      </div>
                      <div>
                        <dt className="inline text-neutral-500">
                          Published UTC:{' '}
                        </dt>
                        <dd className="inline">
                          {validation.built.payload.sourcePublishedUtc?.utcIso ??
                            'null (Unknown)'}
                        </dd>
                      </div>
                      <div>
                        <dt className="inline text-neutral-500">
                          Document ID:{' '}
                        </dt>
                        <dd className="inline">
                          Generated &amp; frozen on review
                        </dd>
                      </div>
                    </dl>
                  ) : (
                    <p className="mt-1 text-neutral-600 dark:text-neutral-400">
                      Complete title, source name, valid HTTPS URL, and excerpt to review and save.
                    </p>
                  )}
                </div>

                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={handleEnterReview}
                  className="inline-flex min-h-[44px] w-full items-center justify-center rounded-lg bg-amber-500 px-4 py-2.5 text-xs font-bold text-neutral-950 transition-colors hover:bg-amber-400 focus-visible:outline-2 focus-visible:outline-amber-500 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  Review Research Evidence
                </button>
              </div>
            )}
          </div>
        </section>

        {/* Right Column: Research Evidence History & Filters */}
        <section
          aria-label="Research Evidence History"
          className="min-w-0 space-y-4 lg:col-span-7"
        >
          <div className="rounded-xl border border-neutral-200 bg-white dark:border-neutral-800 dark:bg-neutral-950">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-neutral-200 px-5 py-4 dark:border-neutral-800">
              <div className="min-w-0">
                <h3 className="font-display text-base font-bold text-neutral-950 dark:text-white">
                  Saved Research Evidence
                </h3>
                <p className="text-xs text-neutral-500 dark:text-neutral-400">
                  Private owner-isolated research notes ordered newest first.
                </p>
              </div>

              <button
                type="button"
                disabled={isSubmitting || evidenceState.status === 'loading'}
                onClick={onRefreshEvidence}
                className="inline-flex min-h-[44px] shrink-0 items-center justify-center gap-1.5 rounded-lg border border-neutral-300 bg-white px-3.5 py-2 text-xs font-medium text-neutral-900 transition-colors hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-amber-500 disabled:opacity-50 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100 dark:hover:bg-neutral-800"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 shrink-0 ${
                    evidenceState.status === 'loading' ? 'animate-spin' : ''
                  }`}
                />
                <span>Refresh Evidence</span>
              </button>
            </div>

            {/* Filters */}
            <div className="grid grid-cols-1 gap-3 border-b border-neutral-200 bg-neutral-50/70 px-5 py-3.5 sm:grid-cols-3 dark:border-neutral-800 dark:bg-neutral-900/50">
              <div>
                <label
                  htmlFor="filter-evidence-indicator"
                  className="block text-[11px] font-semibold text-neutral-700 dark:text-neutral-300"
                >
                  Filter Indicator
                </label>
                <select
                  id="filter-evidence-indicator"
                  value={filterIndicatorId}
                  onChange={(e) => setFilterIndicatorId(e.target.value)}
                  className="mt-1 min-h-[44px] w-full min-w-0 rounded-lg border border-neutral-300 bg-white px-2.5 py-1.5 text-xs text-neutral-950 focus-visible:outline-2 focus-visible:outline-amber-500 dark:border-neutral-700 dark:bg-neutral-950 dark:text-white"
                >
                  <option value="all">All Indicators</option>
                  {USD_INDICATOR_REGISTRY.map((ind) => (
                    <option key={ind.id} value={ind.id}>
                      {ind.code} — {ind.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="filter-evidence-release"
                  className="block text-[11px] font-semibold text-neutral-700 dark:text-neutral-300"
                >
                  Filter Release
                </label>
                <select
                  id="filter-evidence-release"
                  value={filterReleaseId}
                  onChange={(e) => setFilterReleaseId(e.target.value)}
                  className="mt-1 min-h-[44px] w-full min-w-0 rounded-lg border border-neutral-300 bg-white px-2.5 py-1.5 font-mono text-xs text-neutral-950 focus-visible:outline-2 focus-visible:outline-amber-500 dark:border-neutral-700 dark:bg-neutral-950 dark:text-white"
                >
                  <option value="all">All Releases</option>
                  {releaseFilterOptions.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="filter-evidence-forecast"
                  className="block text-[11px] font-semibold text-neutral-700 dark:text-neutral-300"
                >
                  Filter Forecast
                </label>
                <select
                  id="filter-evidence-forecast"
                  value={filterForecastId}
                  onChange={(e) => setFilterForecastId(e.target.value)}
                  className="mt-1 min-h-[44px] w-full min-w-0 rounded-lg border border-neutral-300 bg-white px-2.5 py-1.5 font-mono text-xs text-neutral-950 focus-visible:outline-2 focus-visible:outline-amber-500 dark:border-neutral-700 dark:bg-neutral-950 dark:text-white"
                >
                  <option value="all">All Forecasts</option>
                  {forecastFilterOptions.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Loading State */}
            {(evidenceState.status === 'loading' ||
              evidenceState.status === 'idle') && (
              <div
                role="status"
                aria-label="Loading research evidence"
                className="space-y-3 p-5"
              >
                <p className="font-mono text-xs font-semibold text-amber-700 dark:text-amber-400">
                  Loading research evidence from Firestore...
                </p>
                <div className="h-16 animate-pulse rounded-lg bg-neutral-100 dark:bg-neutral-900" />
                <div className="h-16 animate-pulse rounded-lg bg-neutral-100 dark:bg-neutral-900" />
              </div>
            )}

            {/* Offline / Permission Denied / Error State */}
            {evidenceState.status === 'error' && (
              <div
                role="alert"
                className="m-5 rounded-xl border border-rose-300 bg-rose-50 p-5 text-sm text-rose-950 dark:border-rose-800 dark:bg-rose-950/30 dark:text-rose-100"
              >
                <div className="flex items-start gap-3">
                  {evidenceState.reason === 'offline' ? (
                    <WifiOff className="mt-0.5 h-5 w-5 shrink-0 text-rose-700 dark:text-rose-400" />
                  ) : evidenceState.reason === 'permission_denied' ||
                    evidenceState.reason === 'unverified' ||
                    evidenceState.reason === 'unauthenticated' ? (
                    <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-rose-700 dark:text-rose-400" />
                  ) : (
                    <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-rose-700 dark:text-rose-400" />
                  )}
                  <div className="min-w-0 flex-1 space-y-2">
                    <p className="font-semibold">
                      {evidenceState.reason === 'offline'
                        ? 'Offline or Firestore unreachable'
                        : evidenceState.reason === 'permission_denied'
                          ? 'Permission denied reading research evidence'
                          : evidenceState.reason === 'unverified' ||
                              evidenceState.reason === 'unauthenticated'
                            ? 'Verified account session required'
                            : 'Unable to load research evidence'}
                    </p>
                    <p className="break-words text-xs leading-relaxed text-rose-900 dark:text-rose-200">
                      {evidenceState.message}
                    </p>
                    <button
                      type="button"
                      onClick={onRefreshEvidence}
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
            {evidenceState.status === 'empty' && (
              <div className="p-6 text-center">
                <p className="font-display text-base font-semibold text-neutral-950 dark:text-white">
                  No research evidence saved yet
                </p>
                <p className="mx-auto mt-1.5 max-w-md text-xs leading-relaxed text-neutral-600 dark:text-neutral-300">
                  Use the Log Research Evidence form to record verified citations and pre-release notes for your macro indicators.
                </p>
              </div>
            )}

            {/* Populated Evidence List */}
            {evidenceState.status === 'ready' && (
              <>
                {filteredEvidence.length === 0 ? (
                  <div className="space-y-3 p-6 text-center">
                    <p className="text-xs text-neutral-600 dark:text-neutral-300">
                      No research evidence records match the selected filters.
                    </p>
                    {hasActiveFilter && (
                      <button
                        type="button"
                        onClick={() => {
                          setFilterIndicatorId('all');
                          setFilterReleaseId('all');
                          setFilterForecastId('all');
                        }}
                        className="inline-flex min-h-[44px] items-center justify-center rounded-lg border border-neutral-300 bg-white px-4 py-2 text-xs font-medium text-neutral-900 hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-amber-500 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100 dark:hover:bg-neutral-800"
                      >
                        Reset Filters
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="divide-y divide-neutral-200 dark:divide-neutral-800">
                    {filteredEvidence.map((item) => {
                      const ind = INDICATOR_BY_ID.get(item.indicatorId);
                      const publishedFormatted = formatDualTimestamp(
                        timestampToMillis(item.sourcePublishedUtc),
                      );
                      const collectedFormatted = formatDualTimestamp(
                        timestampToMillis(item.collectedUtc),
                      );
                      const urlClassification = classifyResearchSourceUrl(
                        item.sourceUrl,
                      );
                      const safeHref = urlClassification.ok
                        ? urlClassification.normalizedUrl
                        : null;

                      return (
                        <article
                          key={item.id}
                          aria-label={`Research evidence ${item.id}`}
                          className="min-w-0 space-y-2.5 p-5"
                        >
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div className="min-w-0">
                              <h4 className="break-words text-sm font-bold text-neutral-950 dark:text-white">
                                {item.title}
                              </h4>
                              <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-neutral-600 dark:text-neutral-400">
                                <span className="font-mono font-semibold text-neutral-900 dark:text-neutral-200">
                                  {ind?.code ?? item.indicatorId}
                                </span>
                                <span aria-hidden="true">·</span>
                                <span className="break-words">
                                  {item.sourceName}
                                </span>
                              </div>
                            </div>

                            <span className="font-mono text-[11px] font-semibold text-neutral-500 dark:text-neutral-400">
                              Immutable
                            </span>
                          </div>

                          <p className="break-words whitespace-pre-wrap text-xs leading-relaxed text-neutral-800 dark:text-neutral-200">
                            {item.excerpt}
                          </p>

                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-neutral-100 pt-2.5 font-mono text-[11px] text-neutral-600 tabular-nums dark:border-neutral-800/80 dark:text-neutral-400">
                            <span className="break-words">
                              Published:{' '}
                              {item.sourcePublishedUtc === null
                                ? 'null (Unknown)'
                                : publishedFormatted.utcIso}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span className="break-words">
                              Collected: {collectedFormatted.utcIso}
                            </span>
                            {item.releaseId && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="break-all">
                                  Release: {item.releaseId}
                                </span>
                              </>
                            )}
                            {item.forecastId && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="break-all">
                                  Forecast: {item.forecastId}
                                </span>
                              </>
                            )}
                          </div>

                          <div className="space-y-1 pt-0.5 text-xs">
                            {safeHref ? (
                              <>
                                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[11px]">
                                  <span
                                    className={
                                      urlClassification.category ===
                                      'official_domain'
                                        ? 'font-semibold text-amber-800 dark:text-amber-300'
                                        : 'font-semibold text-neutral-700 dark:text-neutral-300'
                                    }
                                  >
                                    {urlClassification.label}
                                  </span>
                                  {urlClassification.hostname && (
                                    <span className="break-all text-neutral-500 dark:text-neutral-400">
                                      ({urlClassification.hostname})
                                    </span>
                                  )}
                                </div>
                                <p className="text-[11px] text-neutral-500 dark:text-neutral-400">
                                  {urlClassification.disclaimer}
                                </p>
                                <a
                                  href={safeHref}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex min-h-[44px] items-center gap-1.5 break-all font-mono text-xs text-amber-700 underline hover:text-amber-800 focus-visible:outline-2 focus-visible:outline-amber-500 dark:text-amber-400 dark:hover:text-amber-300"
                                >
                                  <span>
                                    {urlClassification.category ===
                                    'official_domain'
                                      ? 'Open Official Domain Match'
                                      : 'Open External HTTPS Source'}
                                  </span>
                                  <ExternalLink className="h-3.5 w-3.5 shrink-0" />
                                </a>
                              </>
                            ) : (
                              <span className="font-mono text-[11px] text-rose-700 dark:text-rose-400">
                                Source link blocked (unsafe or invalid HTTPS URL)
                              </span>
                            )}
                          </div>
                        </article>
                      );
                    })}
                  </div>
                )}
              </>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
