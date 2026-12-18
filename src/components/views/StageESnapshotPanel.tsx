import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  ExternalLink,
  Lock,
  Plus,
  RefreshCw,
  ShieldAlert,
} from 'lucide-react';
import type { Timestamp } from 'firebase/firestore';
import { USD_INDICATOR_REGISTRY } from '../../data/usdIndicatorRegistry';
import {
  normalizeNumericZero,
  validateHttpsSourceUrl,
} from '../../services/adminReleasePayloadBuilder';
import {
  buildMarketSnapshotBackfillPayload,
  buildMarketSnapshotCreatePayload,
  MARKET_SNAPSHOT_PRICE_FIELDS,
  MAX_SOURCE_NAME_LENGTH,
  type ExistingMarketSnapshotState,
  type MarketSnapshotPriceField,
} from '../../services/evaluationPayloadBuilder';
import { preserveNullableNumber } from '../../services/firestoreMacroReadService';
import {
  normalizePairSymbol,
  USD_PAIR_DIRECTION_CONVENTIONS,
} from '../../services/forecastScoringEngine';
import type {
  BackfillPersonalMarketSnapshotInput,
  BackfillSharedMarketSnapshotInput,
  CreatePersonalMarketSnapshotInput,
  CreateSharedMarketSnapshotInput,
  MarketSnapshotMutationResult,
} from '../../services/marketSnapshotService';
import { formatUtcMsToEasternReleaseTime } from '../../services/releaseTimezoneService';
import type {
  EconomicReleaseDoc,
  MarketSnapshotDoc,
  UsdIndicatorDefinition,
} from '../../types/macro';

export type SnapshotLoadState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready'; data: MarketSnapshotDoc[]; fetchedAtIso: string }
  | { status: 'empty'; data: []; fetchedAtIso: string }
  | { status: 'error'; message: string };

interface PriceSlotDrafts {
  priceAtRelease: string;
  priceAt15m: string;
  priceAt30m: string;
  priceAt1h: string;
  priceAt4h: string;
}

const EMPTY_PRICE_DRAFTS: PriceSlotDrafts = {
  priceAtRelease: '',
  priceAt15m: '',
  priceAt30m: '',
  priceAt1h: '',
  priceAt4h: '',
};

const PRICE_FIELD_LABELS: Record<MarketSnapshotPriceField, string> = {
  priceAtRelease: 'Release (T0)',
  priceAt15m: '+15m Horizon',
  priceAt30m: '+30m Horizon',
  priceAt1h: '+1h Horizon',
  priceAt4h: '+4h Horizon',
};

const STRICT_NUMBER_PATTERN = /^[+-]?(?:\d+\.?\d*|\.\d+)$/;
const STANDARD_PAIR_SYMBOLS = Object.keys(USD_PAIR_DIRECTION_CONVENTIONS);

const INDICATOR_BY_ID = new Map<string, UsdIndicatorDefinition>(
  USD_INDICATOR_REGISTRY.map((entry) => [entry.id, entry]),
);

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

function formatDualTime(ms: number | null): {
  easternLabel: string;
  utcIso: string;
} {
  if (ms === null) {
    return { easternLabel: 'Pending timestamp', utcIso: '—' };
  }
  const res = formatUtcMsToEasternReleaseTime(ms);
  if (!res.ok) {
    return { easternLabel: 'UTC', utcIso: new Date(ms).toISOString() };
  }
  const pad = (n: number) => String(n).padStart(2, '0');
  const { components, abbreviation, utcOffset, utcIso } = res;
  return {
    easternLabel: `${components.year}-${pad(components.month)}-${pad(components.day)} ${pad(components.hour)}:${pad(components.minute)} ${abbreviation} (${utcOffset})`,
    utcIso,
  };
}

function parsePositiveOptionalPrice(
  raw: string,
  label: string,
): { ok: true; value: number | null } | { ok: false; message: string } {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { ok: true, value: null };
  }
  if (!STRICT_NUMBER_PATTERN.test(trimmed)) {
    return {
      ok: false,
      message: `${label} must be a valid finite number greater than 0 (or leave blank if unavailable).`,
    };
  }
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return {
      ok: false,
      message: `${label} must be strictly greater than 0 (zero and negative market prices are rejected).`,
    };
  }
  return { ok: true, value: parsed };
}

function formatPriceValue(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return 'Awaiting';
  }
  return String(normalizeNumericZero(value));
}

function formatSnapshotTierLabel(status: string): string {
  return status === 'admin_verified' ? 'Admin Verified' : 'Personal (Unverified)';
}

function toExistingSnapshotState(
  doc: MarketSnapshotDoc,
): ExistingMarketSnapshotState | null {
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
    sourceName: doc.sourceName,
    sourceUrl: doc.sourceUrl,
    releaseTimestampUtcMs,
    priceAtRelease: preserveNullableNumber(doc.priceAtRelease),
    priceAt15m: preserveNullableNumber(doc.priceAt15m),
    priceAt30m: preserveNullableNumber(doc.priceAt30m),
    priceAt1h: preserveNullableNumber(doc.priceAt1h),
    priceAt4h: preserveNullableNumber(doc.priceAt4h),
  };
}

export interface StageESnapshotPanelProps {
  mode: 'admin' | 'researcher';
  currentUid: string;
  releases: EconomicReleaseDoc[];
  primarySnapshotsState: SnapshotLoadState;
  sharedReferenceSnapshotsState?: SnapshotLoadState;
  isSubmitting: boolean;
  onRefreshSnapshots: () => void;
  onCreateSnapshot: (
    input:
      | CreateSharedMarketSnapshotInput
      | CreatePersonalMarketSnapshotInput,
  ) => Promise<MarketSnapshotMutationResult>;
  onBackfillSnapshot: (
    input:
      | BackfillSharedMarketSnapshotInput
      | BackfillPersonalMarketSnapshotInput,
  ) => Promise<MarketSnapshotMutationResult>;
}

export function StageESnapshotPanel({
  mode,
  currentUid,
  releases,
  primarySnapshotsState,
  sharedReferenceSnapshotsState,
  isSubmitting,
  onRefreshSnapshots,
  onCreateSnapshot,
  onBackfillSnapshot,
}: StageESnapshotPanelProps) {
  const isAdminMode = mode === 'admin';
  const targetKind = isAdminMode ? 'shared' : 'personal';

  const [selectedReleaseId, setSelectedReleaseId] = useState<string>('');
  const [pairSymbolInput, setPairSymbolInput] = useState<string>('DXY');
  const [sourceNameInput, setSourceNameInput] = useState<string>('');
  const [sourceUrlInput, setSourceUrlInput] = useState<string>('');
  const [createPrices, setCreatePrices] =
    useState<PriceSlotDrafts>(EMPTY_PRICE_DRAFTS);
  const [acknowledgedFallbackReleaseId, setAcknowledgedFallbackReleaseId] =
    useState<string | null>(null);
  const [createPreviewConfirmed, setCreatePreviewConfirmed] = useState(false);

  const [editingBackfillId, setEditingBackfillId] = useState<string | null>(
    null,
  );
  const [backfillPrices, setBackfillPrices] =
    useState<PriceSlotDrafts>(EMPTY_PRICE_DRAFTS);
  const [backfillConfirmLocked, setBackfillConfirmLocked] = useState(false);

  const [localError, setLocalError] = useState<string | null>(null);
  const [localSuccess, setLocalSuccess] = useState<string | null>(null);

  // Account isolation: wipe form, confirmation, and inline backfill drafts when UID switches
  useEffect(() => {
    setSelectedReleaseId('');
    setPairSymbolInput('DXY');
    setSourceNameInput('');
    setSourceUrlInput('');
    setCreatePrices(EMPTY_PRICE_DRAFTS);
    setAcknowledgedFallbackReleaseId(null);
    setCreatePreviewConfirmed(false);
    setEditingBackfillId(null);
    setBackfillPrices(EMPTY_PRICE_DRAFTS);
    setBackfillConfirmLocked(false);
    setLocalError(null);
    setLocalSuccess(null);
  }, [currentUid, mode]);

  const sortedReleases = useMemo(() => {
    return [...releases].sort((a, b) => {
      const aReleased =
        a.releaseStatus === 'released' || a.releaseStatus === 'revised' ? 0 : 1;
      const bReleased =
        b.releaseStatus === 'released' || b.releaseStatus === 'revised' ? 0 : 1;
      if (aReleased !== bReleased) {
        return aReleased - bReleased;
      }
      return (
        (timestampToMillis(b.scheduledReleaseUtc) ?? 0) -
        (timestampToMillis(a.scheduledReleaseUtc) ?? 0)
      );
    });
  }, [releases]);

  useEffect(() => {
    if (
      sortedReleases.length > 0 &&
      !sortedReleases.some((r) => r.id === selectedReleaseId)
    ) {
      setSelectedReleaseId(sortedReleases[0].id);
      setAcknowledgedFallbackReleaseId(null);
      setCreatePreviewConfirmed(false);
    } else if (sortedReleases.length === 0 && selectedReleaseId !== '') {
      setSelectedReleaseId('');
      setAcknowledgedFallbackReleaseId(null);
      setCreatePreviewConfirmed(false);
    }
  }, [sortedReleases, selectedReleaseId]);

  const selectedRelease = useMemo(
    () => sortedReleases.find((r) => r.id === selectedReleaseId) ?? null,
    [sortedReleases, selectedReleaseId],
  );

  const selectedSourcePublishedUtcMs = selectedRelease
    ? timestampToMillis(selectedRelease.sourcePublishedUtc)
    : null;
  const selectedScheduledReleaseUtcMs = selectedRelease
    ? timestampToMillis(selectedRelease.scheduledReleaseUtc)
    : null;

  const isUsingScheduledFallback = Boolean(
    selectedRelease &&
      selectedSourcePublishedUtcMs === null &&
      selectedScheduledReleaseUtcMs !== null,
  );
  const isScheduledFallbackAcknowledged =
    isUsingScheduledFallback &&
    selectedRelease !== null &&
    acknowledgedFallbackReleaseId === selectedRelease.id;
  const blockedByScheduledFallbackAck =
    isUsingScheduledFallback && !isScheduledFallbackAcknowledged;

  const createParsedValidation = useMemo(() => {
    if (!selectedRelease) {
      return {
        ok: false as const,
        message: 'Select an economic release first.',
      };
    }

    const releaseTimestampUtcMs =
      selectedSourcePublishedUtcMs ?? selectedScheduledReleaseUtcMs;

    if (releaseTimestampUtcMs === null) {
      return {
        ok: false as const,
        message: 'Selected release is missing a valid UTC timestamp.',
      };
    }

    const parsedSlots: Partial<Record<MarketSnapshotPriceField, number | null>> =
      {};
    for (const field of MARKET_SNAPSHOT_PRICE_FIELDS) {
      const res = parsePositiveOptionalPrice(
        createPrices[field],
        PRICE_FIELD_LABELS[field],
      );
      if (!res.ok) {
        return res;
      }
      parsedSlots[field] = res.value;
    }

    const built = buildMarketSnapshotCreatePayload({
      target: targetKind,
      ownerUid: isAdminMode ? null : currentUid,
      verificationStatus: isAdminMode
        ? 'admin_verified'
        : 'personal_unverified',
      releaseId: selectedRelease.id,
      indicatorId: selectedRelease.indicatorId,
      pairSymbol: pairSymbolInput,
      sourceName: sourceNameInput,
      sourceUrl: sourceUrlInput,
      releaseTimestampUtcMs,
      priceAtRelease: parsedSlots.priceAtRelease ?? null,
      priceAt15m: parsedSlots.priceAt15m ?? null,
      priceAt30m: parsedSlots.priceAt30m ?? null,
      priceAt1h: parsedSlots.priceAt1h ?? null,
      priceAt4h: parsedSlots.priceAt4h ?? null,
    });

    if (!built.ok) {
      return { ok: false as const, message: built.error.message };
    }

    return {
      ok: true as const,
      releaseTimestampUtcMs,
      usingScheduledFallback: isUsingScheduledFallback,
      parsedSlots,
      preview: built.data,
    };
  }, [
    selectedRelease,
    selectedSourcePublishedUtcMs,
    selectedScheduledReleaseUtcMs,
    isUsingScheduledFallback,
    targetKind,
    isAdminMode,
    currentUid,
    pairSymbolInput,
    sourceNameInput,
    sourceUrlInput,
    createPrices,
  ]);

  const activeBackfillSnapshot = useMemo(() => {
    if (
      !editingBackfillId ||
      primarySnapshotsState.status !== 'ready'
    ) {
      return null;
    }
    return (
      primarySnapshotsState.data.find((s) => s.id === editingBackfillId) ?? null
    );
  }, [editingBackfillId, primarySnapshotsState]);

  const backfillPreviewResult = useMemo(() => {
    if (!activeBackfillSnapshot) {
      return null;
    }
    const existingState = toExistingSnapshotState(activeBackfillSnapshot);
    if (!existingState) {
      return {
        ok: false as const,
        message: 'Existing snapshot is missing a valid releaseTimestampUtc.',
      };
    }

    const inputSlots: Partial<Record<MarketSnapshotPriceField, number | null>> =
      {};
    for (const field of MARKET_SNAPSHOT_PRICE_FIELDS) {
      if (existingState[field] !== null) {
        continue;
      }
      const res = parsePositiveOptionalPrice(
        backfillPrices[field],
        PRICE_FIELD_LABELS[field],
      );
      if (!res.ok) {
        return res;
      }
      if (res.value !== null) {
        inputSlots[field] = res.value;
      }
    }

    const built = buildMarketSnapshotBackfillPayload(existingState, {
      id: existingState.id,
      ownerUid: existingState.ownerUid,
      releaseId: existingState.releaseId,
      indicatorId: existingState.indicatorId,
      pairSymbol: existingState.pairSymbol,
      verificationStatus: existingState.verificationStatus,
      ...inputSlots,
    });

    if (!built.ok) {
      return { ok: false as const, message: built.error.message };
    }

    return {
      ok: true as const,
      inputSlots,
      preview: built.data,
    };
  }, [activeBackfillSnapshot, backfillPrices]);

  const handleCreateSubmit = async () => {
    if (isSubmitting || !selectedRelease) {
      return;
    }
    setLocalError(null);
    setLocalSuccess(null);

    if (!createParsedValidation.ok) {
      setLocalError(createParsedValidation.message);
      return;
    }
    if (blockedByScheduledFallbackAck) {
      setLocalError(
        'Explicitly acknowledge the scheduledReleaseUtc fallback warning before creating a snapshot while sourcePublishedUtc is unavailable.',
      );
      return;
    }
    if (!createPreviewConfirmed) {
      setCreatePreviewConfirmed(true);
      return;
    }

    const { parsedSlots, releaseTimestampUtcMs } = createParsedValidation;
    const basePayload = {
      releaseId: selectedRelease.id,
      indicatorId: selectedRelease.indicatorId,
      pairSymbol: normalizePairSymbol(pairSymbolInput),
      sourceName: sourceNameInput.trim(),
      sourceUrl: sourceUrlInput.trim(),
      releaseTimestampUtcMs,
      priceAtRelease: parsedSlots.priceAtRelease ?? null,
      priceAt15m: parsedSlots.priceAt15m ?? null,
      priceAt30m: parsedSlots.priceAt30m ?? null,
      priceAt1h: parsedSlots.priceAt1h ?? null,
      priceAt4h: parsedSlots.priceAt4h ?? null,
      confirmWrite: true as const,
    };

    const result = await onCreateSnapshot(
      isAdminMode
        ? basePayload
        : {
            ...basePayload,
            ownerUid: currentUid,
          },
    );

    if (!result.ok) {
      setLocalError(result.message);
      setCreatePreviewConfirmed(false);
      return;
    }

    setLocalSuccess(
      `Saved ${isAdminMode ? 'Admin Verified shared' : 'Personal (Unverified)'} market snapshot ${result.snapshotId}.`,
    );
    setCreatePrices(EMPTY_PRICE_DRAFTS);
    setAcknowledgedFallbackReleaseId(null);
    setCreatePreviewConfirmed(false);
  };

  const handleBackfillCommit = async () => {
    if (isSubmitting || !activeBackfillSnapshot) {
      return;
    }
    setLocalError(null);
    setLocalSuccess(null);

    if (!backfillPreviewResult || !backfillPreviewResult.ok) {
      setLocalError(
        backfillPreviewResult?.message ??
          'Provide at least one positive price for an awaiting slot.',
      );
      return;
    }

    if (!backfillConfirmLocked) {
      setBackfillConfirmLocked(true);
      return;
    }

    const expectedUpdatedAtMs = timestampToMillis(
      activeBackfillSnapshot.updatedAt,
    );
    const { inputSlots } = backfillPreviewResult;

    const common = {
      snapshotId: activeBackfillSnapshot.id,
      expectedUpdatedAtMs: expectedUpdatedAtMs ?? undefined,
      confirmWrite: true as const,
      ...inputSlots,
    };

    const result = await onBackfillSnapshot(
      isAdminMode
        ? common
        : {
            ...common,
            expectedOwnerUid: currentUid,
          },
    );

    if (!result.ok) {
      setLocalError(result.message);
      setBackfillConfirmLocked(false);
      return;
    }

    setLocalSuccess(
      `Backfilled empty price slots on ${result.snapshotId}. Existing recorded prices remained immutable.`,
    );
    setEditingBackfillId(null);
    setBackfillPrices(EMPTY_PRICE_DRAFTS);
    setBackfillConfirmLocked(false);
  };

  const primarySnapshots =
    primarySnapshotsState.status === 'ready' ? primarySnapshotsState.data : [];
  const sharedReferenceSnapshots =
    sharedReferenceSnapshotsState?.status === 'ready'
      ? sharedReferenceSnapshotsState.data
      : [];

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
        {/* Left: Create Market Snapshot */}
        <section
          aria-label={
            isAdminMode
              ? 'Create Shared Market Snapshot'
              : 'Create Personal Market Snapshot'
          }
          className="rounded-xl border border-neutral-200 bg-white p-5 sm:p-6 lg:col-span-5 dark:border-neutral-800 dark:bg-neutral-950"
        >
          <div className="flex items-center gap-2 border-b border-neutral-200 pb-4 dark:border-neutral-800">
            <Camera className="h-5 w-5 shrink-0 text-amber-700 dark:text-amber-400" />
            <div className="min-w-0">
              <h3 className="font-display text-base font-bold text-neutral-950 dark:text-white">
                {isAdminMode
                  ? 'Create Shared Market Snapshot'
                  : 'Create Personal Market Snapshot'}
              </h3>
              <p className="text-xs text-neutral-600 dark:text-neutral-400">
                {isAdminMode
                  ? 'Admin Verified shared reference · Positive prices or awaiting slots only.'
                  : 'Personal (Unverified) · Private to your account.'}
              </p>
            </div>
          </div>

          <div className="mt-4 space-y-4">
            <div className="space-y-1.5">
              <label
                htmlFor={`snapshot-release-${mode}`}
                className="block text-xs font-semibold text-neutral-800 dark:text-neutral-200"
              >
                Economic Release
              </label>
              <select
                id={`snapshot-release-${mode}`}
                value={selectedReleaseId}
                disabled={isSubmitting || sortedReleases.length === 0}
                onChange={(e) => {
                  setSelectedReleaseId(e.target.value);
                  setAcknowledgedFallbackReleaseId(null);
                  setCreatePreviewConfirmed(false);
                  setLocalError(null);
                }}
                className="min-h-[44px] w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-xs font-medium text-neutral-950 focus-visible:outline-2 focus-visible:outline-amber-500 disabled:opacity-60 dark:border-neutral-700 dark:bg-neutral-900 dark:text-white"
              >
                {sortedReleases.length === 0 ? (
                  <option value="">No persisted economic releases available</option>
                ) : (
                  sortedReleases.map((rel) => {
                    const def = INDICATOR_BY_ID.get(rel.indicatorId);
                    return (
                      <option key={rel.id} value={rel.id}>
                        {def ? `${def.code} — ${def.name}` : rel.indicatorCode} ·{' '}
                        {rel.referencePeriod} · {rel.releaseStatus}
                      </option>
                    );
                  })
                )}
              </select>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor={`snapshot-pair-${mode}`}
                className="block text-xs font-semibold text-neutral-800 dark:text-neutral-200"
              >
                USD Pair Symbol
              </label>
              <input
                id={`snapshot-pair-${mode}`}
                type="text"
                maxLength={24}
                value={pairSymbolInput}
                disabled={isSubmitting}
                onChange={(e) => {
                  setPairSymbolInput(e.target.value);
                  setCreatePreviewConfirmed(false);
                }}
                placeholder="e.g. DXY, EURUSD, USDJPY"
                className="min-h-[44px] w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 font-mono text-sm text-neutral-950 uppercase focus-visible:outline-2 focus-visible:outline-amber-500 dark:border-neutral-700 dark:bg-neutral-900 dark:text-white"
              />
              <div className="flex flex-wrap gap-1.5 pt-1">
                {STANDARD_PAIR_SYMBOLS.slice(0, 6).map((sym) => (
                  <button
                    key={sym}
                    type="button"
                    disabled={isSubmitting}
                    onClick={() => {
                      setPairSymbolInput(sym);
                      setCreatePreviewConfirmed(false);
                    }}
                    className={`min-h-[36px] rounded-md border px-2.5 py-1 font-mono text-[11px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-amber-500 ${
                      normalizePairSymbol(pairSymbolInput) === sym
                        ? 'border-amber-500 bg-amber-50 text-amber-900 dark:bg-amber-950/40 dark:text-amber-300'
                        : 'border-neutral-200 bg-neutral-50 text-neutral-700 hover:bg-neutral-100 dark:border-neutral-800 dark:bg-neutral-900 dark:text-neutral-300'
                    }`}
                  >
                    {sym}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label
                  htmlFor={`snapshot-source-name-${mode}`}
                  className="block text-xs font-semibold text-neutral-800 dark:text-neutral-200"
                >
                  Market Data Source Name
                </label>
                <input
                  id={`snapshot-source-name-${mode}`}
                  type="text"
                  maxLength={MAX_SOURCE_NAME_LENGTH}
                  value={sourceNameInput}
                  disabled={isSubmitting}
                  onChange={(e) => {
                    setSourceNameInput(e.target.value);
                    setCreatePreviewConfirmed(false);
                  }}
                  placeholder="e.g. ICE Futures / TradingView"
                  className="min-h-[44px] w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-xs text-neutral-950 focus-visible:outline-2 focus-visible:outline-amber-500 dark:border-neutral-700 dark:bg-neutral-900 dark:text-white"
                />
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor={`snapshot-source-url-${mode}`}
                  className="block text-xs font-semibold text-neutral-800 dark:text-neutral-200"
                >
                  Source HTTPS URL
                </label>
                <input
                  id={`snapshot-source-url-${mode}`}
                  type="url"
                  value={sourceUrlInput}
                  disabled={isSubmitting}
                  onChange={(e) => {
                    setSourceUrlInput(e.target.value);
                    setCreatePreviewConfirmed(false);
                  }}
                  placeholder="https://..."
                  className="min-h-[44px] w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 font-mono text-xs text-neutral-950 focus-visible:outline-2 focus-visible:outline-amber-500 dark:border-neutral-700 dark:bg-neutral-900 dark:text-white"
                />
              </div>
            </div>

            <div className="space-y-2 border-t border-neutral-200 pt-3 dark:border-neutral-800">
              <p className="text-xs font-semibold text-neutral-800 dark:text-neutral-200">
                Horizon Prices (&gt; 0, leave blank if unavailable)
              </p>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                {MARKET_SNAPSHOT_PRICE_FIELDS.map((field) => (
                  <div key={field} className="space-y-1">
                    <label
                      htmlFor={`snapshot-${mode}-${field}`}
                      className="block text-[11px] font-medium text-neutral-600 dark:text-neutral-400"
                    >
                      {PRICE_FIELD_LABELS[field]}
                    </label>
                    <input
                      id={`snapshot-${mode}-${field}`}
                      type="text"
                      inputMode="decimal"
                      value={createPrices[field]}
                      disabled={isSubmitting}
                      onChange={(e) => {
                        const value = e.target.value;
                        setCreatePrices((prev) => ({
                          ...prev,
                          [field]: value,
                        }));
                        setCreatePreviewConfirmed(false);
                      }}
                      placeholder="Optional (> 0)"
                      className="min-h-[44px] w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 font-mono text-xs text-neutral-950 tabular-nums focus-visible:outline-2 focus-visible:outline-amber-500 dark:border-neutral-700 dark:bg-neutral-900 dark:text-white"
                    />
                  </div>
                ))}
              </div>
            </div>

            {/* Pure Payload Preview */}
            <div className="rounded-lg border border-neutral-200 bg-neutral-50 p-3.5 text-xs dark:border-neutral-800 dark:bg-neutral-900">
              <p className="font-semibold text-neutral-900 dark:text-neutral-100">
                Snapshot Record Preview
              </p>
              {createParsedValidation.ok ? (
                <dl className="mt-2 space-y-1 font-mono text-[11px] text-neutral-700 tabular-nums dark:text-neutral-300">
                  <div className="break-words">
                    <dt className="inline text-neutral-500">Scope: </dt>
                    <dd className="inline font-semibold">
                      {isAdminMode ? 'Shared Reference Snapshot' : 'Personal Snapshot'}
                    </dd>
                  </div>
                  <div>
                    <dt className="inline text-neutral-500">Tier: </dt>
                    <dd className="inline">
                      {formatSnapshotTierLabel(
                        createParsedValidation.preview.payload.verificationStatus,
                      )}
                    </dd>
                  </div>
                  <div>
                    <dt className="inline text-neutral-500">
                      Release UTC (
                      {createParsedValidation.usingScheduledFallback
                        ? 'scheduledReleaseUtc fallback'
                        : 'sourcePublishedUtc'}
                      ):{' '}
                    </dt>
                    <dd className="inline">
                      {
                        formatDualTime(
                          createParsedValidation.releaseTimestampUtcMs,
                        ).utcIso
                      }
                    </dd>
                  </div>
                </dl>
              ) : (
                <p className="mt-1.5 text-neutral-600 dark:text-neutral-400">
                  {createParsedValidation.message}
                </p>
              )}
            </div>

            {selectedRelease &&
              isUsingScheduledFallback &&
              selectedScheduledReleaseUtcMs !== null && (() => {
                const scheduledDual = formatDualTime(
                  selectedScheduledReleaseUtcMs,
                );
                return (
                  <div
                    role="region"
                    aria-label="Scheduled release timestamp fallback warning"
                    className="space-y-2.5 rounded-lg border border-amber-400 bg-amber-50 p-3.5 text-xs text-amber-950 dark:border-amber-600/70 dark:bg-amber-950/40 dark:text-amber-100"
                  >
                    <div className="flex items-start gap-2">
                      <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-700 dark:text-amber-300" />
                      <div className="min-w-0 flex-1 space-y-1">
                        <p className="font-semibold">
                          Actual Publication Timestamp Unavailable — Falling Back
                          to Scheduled Release Time
                        </p>
                        <p className="font-mono text-[11px] leading-relaxed">
                          sourcePublishedUtc: unavailable (null) · Fallback
                          scheduledReleaseUtc: {scheduledDual.utcIso} (
                          {scheduledDual.easternLabel})
                        </p>
                      </div>
                    </div>

                    <ul className="list-disc space-y-1 pl-4 text-[11px] leading-relaxed opacity-95">
                      <li>
                        Because <span className="font-mono">sourcePublishedUtc</span>{' '}
                        is null on <span className="font-mono">{selectedRelease.id}</span>,
                        snapshot <span className="font-mono">releaseTimestampUtc</span>{' '}
                        will fall back to <span className="font-mono">scheduledReleaseUtc</span>.
                      </li>
                      <li>
                        <span className="font-mono">releaseTimestampUtc</span>{' '}
                        is immutable after snapshot creation through the current
                        backfill workflow (only null horizon prices can be
                        backfilled).
                      </li>
                      <li>
                        If the actual publication time differs from the scheduled
                        time, the 15m, 30m, 1h, and 4h market reaction
                        measurements may be misaligned.
                      </li>
                    </ul>

                    <label
                      htmlFor={`snapshot-fallback-ack-${mode}`}
                      className="flex min-h-[44px] cursor-pointer items-start gap-2.5 rounded-md border border-amber-400/80 bg-white/85 px-2.5 py-2 text-[11px] font-medium leading-relaxed text-neutral-950 dark:border-amber-700 dark:bg-neutral-950/70 dark:text-neutral-100"
                    >
                      <input
                        id={`snapshot-fallback-ack-${mode}`}
                        type="checkbox"
                        checked={isScheduledFallbackAcknowledged}
                        disabled={isSubmitting}
                        onChange={(e) => {
                          setAcknowledgedFallbackReleaseId(
                            e.target.checked ? selectedRelease.id : null,
                          );
                          if (!e.target.checked) {
                            setCreatePreviewConfirmed(false);
                          }
                        }}
                        className="mt-0.5 h-4 w-4 shrink-0 accent-amber-600"
                      />
                      <span>
                        I acknowledge that actual{' '}
                        <span className="font-mono font-semibold">
                          sourcePublishedUtc
                        </span>{' '}
                        is unavailable and confirm creating this snapshot using{' '}
                        <span className="font-mono font-semibold">
                          scheduledReleaseUtc ({scheduledDual.utcIso})
                        </span>
                        .
                      </span>
                    </label>
                  </div>
                );
              })()}

            {createPreviewConfirmed && createParsedValidation.ok && (
              <div className="rounded-lg border border-amber-400 bg-amber-50/70 p-3 text-xs text-neutral-950 dark:border-amber-500/60 dark:bg-amber-950/30 dark:text-neutral-100">
                <p className="font-semibold">
                  Confirm create-only snapshot write
                </p>
                <p className="mt-1 break-words text-neutral-700 dark:text-neutral-300">
                  Entered prices become immutable on{' '}
                  <span className="font-mono">
                    {createParsedValidation.preview.snapshotId}
                  </span>
                  . Awaiting slots can be backfilled later.
                </p>
                {createParsedValidation.usingScheduledFallback && (
                  <p className="mt-1.5 font-mono text-[11px] font-semibold text-amber-900 dark:text-amber-300">
                    Immutable fallback timestamp:{' '}
                    {
                      formatDualTime(
                        createParsedValidation.releaseTimestampUtcMs,
                      ).utcIso
                    }{' '}
                    (scheduledReleaseUtc acknowledged)
                  </p>
                )}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                disabled={
                  isSubmitting ||
                  !createParsedValidation.ok ||
                  blockedByScheduledFallbackAck
                }
                onClick={() => void handleCreateSubmit()}
                className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg bg-amber-500 px-4 py-2 text-xs font-bold text-neutral-950 transition-colors hover:bg-amber-400 focus-visible:outline-2 focus-visible:outline-amber-500 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Plus className="h-4 w-4 shrink-0" />
                <span>
                  {createPreviewConfirmed
                    ? 'Confirm & Save Snapshot'
                    : isAdminMode
                      ? 'Review Shared Snapshot'
                      : 'Review Personal Snapshot'}
                </span>
              </button>

              {createPreviewConfirmed && (
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => setCreatePreviewConfirmed(false)}
                  className="inline-flex min-h-[44px] items-center justify-center rounded-lg border border-neutral-300 bg-white px-3.5 py-2 text-xs font-medium text-neutral-900 hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-amber-500 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100 dark:hover:bg-neutral-800"
                >
                  Cancel
                </button>
              )}
            </div>
          </div>
        </section>

        {/* Right: Existing Snapshots & Null-Only Backfill */}
        <section
          aria-label={
            isAdminMode
              ? 'Shared Market Snapshots Ledger'
              : 'Personal and Shared Market Snapshots Ledger'
          }
          className="space-y-6 lg:col-span-7"
        >
          <div className="rounded-xl border border-neutral-200 bg-white dark:border-neutral-800 dark:bg-neutral-950">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-neutral-200 px-5 py-4 dark:border-neutral-800">
              <div className="min-w-0">
                <h3 className="font-display text-base font-bold text-neutral-950 dark:text-white">
                  {isAdminMode
                    ? 'Shared Market Snapshots (Admin Verified)'
                    : 'Your Personal Market Snapshots (Unverified)'}
                </h3>
                <p className="text-xs text-neutral-500 dark:text-neutral-400">
                  Existing recorded prices are locked; only awaiting slots can be filled.
                </p>
              </div>
              <button
                type="button"
                disabled={
                  isSubmitting || primarySnapshotsState.status === 'loading'
                }
                onClick={onRefreshSnapshots}
                className="inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-lg border border-neutral-300 bg-white px-3.5 py-2 text-xs font-medium text-neutral-900 hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-amber-500 disabled:opacity-50 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100 dark:hover:bg-neutral-800"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 shrink-0 ${
                    primarySnapshotsState.status === 'loading'
                      ? 'animate-spin'
                      : ''
                  }`}
                />
                <span>Refresh Snapshots</span>
              </button>
            </div>

            {primarySnapshotsState.status === 'loading' && (
              <p
                role="status"
                className="px-5 py-6 text-xs text-neutral-600 dark:text-neutral-300"
              >
                Loading market snapshots from Firestore...
              </p>
            )}

            {primarySnapshotsState.status === 'error' && (
              <p
                role="alert"
                className="m-5 rounded-lg border border-rose-300 bg-rose-50 p-3 text-xs text-rose-900 dark:border-rose-800 dark:bg-rose-950/30 dark:text-rose-200"
              >
                {primarySnapshotsState.message}
              </p>
            )}

            {primarySnapshotsState.status === 'empty' && (
              <p className="px-5 py-6 text-xs text-neutral-500 dark:text-neutral-400">
                {isAdminMode
                  ? 'No shared market snapshots recorded yet.'
                  : 'No personal market snapshots recorded yet for this account.'}
              </p>
            )}

            {primarySnapshotsState.status === 'ready' && (
              <div className="divide-y divide-neutral-200 dark:divide-neutral-800">
                {primarySnapshots.map((snapshot) => {
                  const hasNullSlot = MARKET_SNAPSHOT_PRICE_FIELDS.some(
                    (f) => snapshot[f] === null,
                  );
                  const isEditingThis = editingBackfillId === snapshot.id;
                  const timeDisplay = formatDualTime(
                    timestampToMillis(snapshot.releaseTimestampUtc),
                  );
                  const safeUrl = validateHttpsSourceUrl(snapshot.sourceUrl).ok
                    ? snapshot.sourceUrl
                    : null;

                  const indDef = INDICATOR_BY_ID.get(snapshot.indicatorId);
                  return (
                    <article
                      key={snapshot.id}
                      aria-label={`Snapshot ${snapshot.id}`}
                      className="min-w-0 space-y-3 p-5"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2 text-xs">
                            <span className="font-mono text-sm font-bold text-neutral-950 dark:text-white">
                              {snapshot.pairSymbol}
                            </span>
                            <span aria-hidden="true" className="text-neutral-400">
                              ·
                            </span>
                            <span className="font-medium text-neutral-700 dark:text-neutral-300">
                              {indDef
                                ? `${indDef.code} — ${indDef.name}`
                                : snapshot.indicatorId}
                            </span>
                          </div>
                          <p className="mt-0.5 break-words font-mono text-[11px] text-neutral-500 dark:text-neutral-400">
                            {snapshot.releaseId} ·{' '}
                            {formatSnapshotTierLabel(snapshot.verificationStatus)}
                          </p>
                        </div>

                        {hasNullSlot ? (
                          <button
                            type="button"
                            disabled={isSubmitting}
                            onClick={() => {
                              setLocalError(null);
                              setLocalSuccess(null);
                              setBackfillConfirmLocked(false);
                              setBackfillPrices(EMPTY_PRICE_DRAFTS);
                              setEditingBackfillId(
                                isEditingThis ? null : snapshot.id,
                              );
                            }}
                            className="inline-flex min-h-[44px] shrink-0 items-center rounded-lg border border-neutral-300 bg-white px-3 py-1.5 text-xs font-medium text-neutral-900 hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-amber-500 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100 dark:hover:bg-neutral-800"
                          >
                            {isEditingThis
                              ? 'Close Backfill'
                              : 'Backfill Awaiting Slots'}
                          </button>
                        ) : (
                          <span className="inline-flex items-center gap-1 font-mono text-[11px] font-semibold text-neutral-500 dark:text-neutral-400">
                            <Lock className="h-3.5 w-3.5 shrink-0" />
                            <span>All slots populated (immutable)</span>
                          </span>
                        )}
                      </div>

                      <div className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-5">
                        {MARKET_SNAPSHOT_PRICE_FIELDS.map((field) => (
                          <div key={field} className="min-w-0">
                            <p className="text-[11px] text-neutral-500 dark:text-neutral-400">
                              {PRICE_FIELD_LABELS[field]}
                            </p>
                            <p
                              className={`mt-0.5 font-mono text-xs font-semibold tabular-nums ${
                                snapshot[field] === null
                                  ? 'text-amber-700 dark:text-amber-400'
                                  : 'text-neutral-950 dark:text-white'
                              }`}
                            >
                              {formatPriceValue(snapshot[field])}
                            </p>
                          </div>
                        ))}
                      </div>

                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-neutral-600 dark:text-neutral-400">
                        <span>Source: {snapshot.sourceName}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">
                          Release UTC: {timeDisplay.utcIso}
                        </span>
                        {safeUrl && (
                          <>
                            <span aria-hidden="true">·</span>
                            <a
                              href={safeUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 break-all font-mono text-amber-700 underline dark:text-amber-400"
                            >
                              <span>Verify Source</span>
                              <ExternalLink className="h-3 w-3 shrink-0" />
                            </a>
                          </>
                        )}
                      </div>

                      {isEditingThis && (
                        <div className="space-y-3 rounded-lg border border-neutral-200 bg-neutral-50 p-4 dark:border-neutral-800 dark:bg-neutral-900">
                          <p className="text-xs font-semibold text-neutral-900 dark:text-neutral-100">
                            Empty-Slot Price Backfill · {snapshot.id}
                          </p>
                          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                            {MARKET_SNAPSHOT_PRICE_FIELDS.map((field) => {
                              const existingVal = snapshot[field];
                              if (existingVal !== null) {
                                return (
                                  <div
                                    key={field}
                                    className="rounded-md border border-neutral-200 bg-white/70 px-3 py-2 text-xs dark:border-neutral-800 dark:bg-neutral-950/60"
                                  >
                                    <span className="block text-[11px] text-neutral-500 dark:text-neutral-400">
                                      {PRICE_FIELD_LABELS[field]} (Immutable)
                                    </span>
                                    <span className="font-mono font-bold text-neutral-900 tabular-nums dark:text-neutral-100">
                                      {String(normalizeNumericZero(existingVal))}
                                    </span>
                                  </div>
                                );
                              }
                              return (
                                <div key={field} className="space-y-1">
                                  <label
                                    htmlFor={`backfill-${snapshot.id}-${field}`}
                                    className="block text-[11px] font-medium text-neutral-700 dark:text-neutral-300"
                                  >
                                    {PRICE_FIELD_LABELS[field]} (Awaiting)
                                  </label>
                                  <input
                                    id={`backfill-${snapshot.id}-${field}`}
                                    type="text"
                                    inputMode="decimal"
                                    value={backfillPrices[field]}
                                    disabled={isSubmitting}
                                    onChange={(e) => {
                                      const val = e.target.value;
                                      setBackfillPrices((prev) => ({
                                        ...prev,
                                        [field]: val,
                                      }));
                                      setBackfillConfirmLocked(false);
                                    }}
                                    placeholder="Positive price > 0"
                                    className="min-h-[44px] w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 font-mono text-xs text-neutral-950 tabular-nums focus-visible:outline-2 focus-visible:outline-amber-500 dark:border-neutral-700 dark:bg-neutral-950 dark:text-white"
                                  />
                                </div>
                              );
                            })}
                          </div>

                          {backfillPreviewResult && !backfillPreviewResult.ok && (
                            <p className="text-xs text-rose-700 dark:text-rose-400">
                              {backfillPreviewResult.message}
                            </p>
                          )}

                          {backfillConfirmLocked &&
                            backfillPreviewResult?.ok && (
                              <p className="text-xs font-medium text-amber-800 dark:text-amber-300">
                                Confirm backfill of{' '}
                                <span className="font-mono">
                                  {backfillPreviewResult.preview.backfilledPriceFields.join(
                                    ', ',
                                  )}
                                </span>
                                . Once written, these prices become immutable.
                              </p>
                            )}

                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              disabled={
                                isSubmitting ||
                                !backfillPreviewResult ||
                                !backfillPreviewResult.ok
                              }
                              onClick={() => void handleBackfillCommit()}
                              className="inline-flex min-h-[44px] items-center justify-center rounded-lg bg-amber-500 px-3.5 py-2 text-xs font-bold text-neutral-950 hover:bg-amber-400 focus-visible:outline-2 focus-visible:outline-amber-500 disabled:cursor-not-allowed disabled:opacity-50"
                            >
                              {backfillConfirmLocked
                                ? 'Confirm Backfill'
                                : 'Review Backfill'}
                            </button>

                            <button
                              type="button"
                              disabled={isSubmitting}
                              onClick={() => {
                                setEditingBackfillId(null);
                                setBackfillPrices(EMPTY_PRICE_DRAFTS);
                                setBackfillConfirmLocked(false);
                              }}
                              className="inline-flex min-h-[44px] items-center justify-center rounded-lg border border-neutral-300 bg-white px-3 py-2 text-xs font-medium text-neutral-900 hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-amber-500 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
                            >
                              Cancel
                            </button>
                          </div>
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
            )}
          </div>

          {!isAdminMode && sharedReferenceSnapshotsState && (
            <div className="rounded-xl border border-neutral-200 bg-white dark:border-neutral-800 dark:bg-neutral-950">
              <div className="border-b border-neutral-200 px-5 py-3.5 dark:border-neutral-800">
                <h4 className="font-display text-sm font-bold text-neutral-950 dark:text-white">
                  Shared Reference Snapshots (Admin Verified · Read-Only)
                </h4>
                <p className="text-xs text-neutral-500 dark:text-neutral-400">
                  Available alongside your personal snapshots when scoring your locked forecasts.
                </p>
              </div>

              {sharedReferenceSnapshotsState.status === 'loading' && (
                <p
                  role="status"
                  className="px-5 py-4 text-xs text-neutral-600 dark:text-neutral-300"
                >
                  Loading shared reference snapshots...
                </p>
              )}

              {sharedReferenceSnapshotsState.status === 'error' && (
                <p
                  role="alert"
                  className="m-4 rounded-lg border border-rose-300 bg-rose-50 p-3 text-xs text-rose-900 dark:border-rose-800 dark:bg-rose-950/30 dark:text-rose-200"
                >
                  {sharedReferenceSnapshotsState.message}
                </p>
              )}

              {sharedReferenceSnapshotsState.status === 'empty' && (
                <p className="px-5 py-4 text-xs text-neutral-500 dark:text-neutral-400">
                  No shared reference snapshots published by Admin yet.
                </p>
              )}

              {sharedReferenceSnapshotsState.status === 'ready' && (
                <div className="divide-y divide-neutral-200 dark:divide-neutral-800">
                  {sharedReferenceSnapshots.map((snap) => (
                    <div
                      key={snap.id}
                      className="min-w-0 space-y-1.5 px-5 py-3.5 text-xs"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-mono font-bold text-neutral-950 dark:text-white">
                          {snap.pairSymbol} · {snap.releaseId}
                        </span>
                        <span className="font-mono text-[11px] font-semibold text-emerald-700 dark:text-emerald-400">
                          {formatSnapshotTierLabel(snap.verificationStatus)}
                        </span>
                      </div>
                      <div className="grid grid-cols-2 gap-2 font-mono text-[11px] text-neutral-700 tabular-nums sm:grid-cols-5 dark:text-neutral-300">
                        <span>T0: {formatPriceValue(snap.priceAtRelease)}</span>
                        <span>15m: {formatPriceValue(snap.priceAt15m)}</span>
                        <span>30m: {formatPriceValue(snap.priceAt30m)}</span>
                        <span>1h: {formatPriceValue(snap.priceAt1h)}</span>
                        <span>4h: {formatPriceValue(snap.priceAt4h)}</span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
