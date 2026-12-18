import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Database,
  ExternalLink,
  Info,
  RefreshCw,
} from 'lucide-react';
import {
  normalizeNumericZero,
  validateHttpsSourceUrl,
} from '../../services/adminReleasePayloadBuilder';
import {
  fetchBeaIndicatorSnapshot,
  type BeaSnapshotIndicatorId,
} from '../../services/beaSnapshotConnectorService';
import {
  fetchVerifiedBlsSeriesViaBrowserGet,
  getBlsConnectorStatus,
  type BlsConnectorStatus,
} from '../../services/blsDataConnectorService';
import {
  fetchBlsInflationIndicator,
  type BlsInflationIndicatorId,
} from '../../services/blsInflationConnectorService';
import { fetchNyFedEffrLast } from '../../services/nyFedRatesConnectorService';
import {
  adaptBeaSnapshotPrefill,
  adaptBlsAhePrefill,
  adaptBlsDirectSeriesPrefill,
  adaptBlsInflationPrefill,
  adaptBlsNfpPrefill,
  adaptManualRequiredIndicatorPrefill,
  adaptNyFedEffrPostEffectiveVerification,
  classifyIndicatorPrefillSupport,
  type BeaSnapshotSupportingMetadata,
  type BlsAheSupportingMetadata,
  type BlsDirectSupportingMetadata,
  type BlsInflationSupportingMetadata,
  type BlsNfpSupportingMetadata,
  type IndicatorPrefillSupportClassification,
  type NyFedEffrPostEffectiveVerificationResult,
  type OfficialReleasePrefillResult,
} from '../../services/officialReleasePrefillAdapter';
import type { EconomicReleaseDoc } from '../../types/macro';

export interface AdminOfficialPrefillApplyPayload {
  releaseId: string;
  actualValueText: string;
  sourceUrl: string;
}

export interface AdminOfficialPrefillPanelProps {
  selectedRelease: EconomicReleaseDoc;
  activeUid: string | null;
  workspaceEpoch: number;
  isDisabled: boolean;
  onApplyPrefill: (payload: AdminOfficialPrefillApplyPayload) => void;
}

type PrefillSupportingMeta =
  | BlsNfpSupportingMetadata
  | BlsAheSupportingMetadata
  | BlsInflationSupportingMetadata
  | BlsDirectSupportingMetadata
  | BeaSnapshotSupportingMetadata;

type PrefillFetchUiState =
  | { status: 'idle' }
  | { status: 'loading' }
  | {
      status: 'loaded';
      releaseId: string;
      referencePeriod: string;
      fromCache: boolean;
      retrievedAt: string;
      result: OfficialReleasePrefillResult<PrefillSupportingMeta>;
    }
  | {
      status: 'fetch_error';
      releaseId: string;
      message: string;
      errorCode?: string;
    };

type NyFedVerificationUiState =
  | { status: 'idle' }
  | { status: 'loading' }
  | {
      status: 'loaded';
      releaseId: string;
      fromCache: boolean;
      verification: NyFedEffrPostEffectiveVerificationResult;
    }
  | {
      status: 'fetch_error';
      releaseId: string;
      message: string;
    };

function isBlsAdapterKind(
  adapterKind: IndicatorPrefillSupportClassification['adapterKind'],
): boolean {
  return (
    adapterKind === 'bls_payroll_nfp' ||
    adapterKind === 'bls_earnings_ahe' ||
    adapterKind === 'bls_inflation_cpi_ppi' ||
    adapterKind === 'bls_direct_reported' ||
    adapterKind === 'bls_jolts_thousands_to_millions'
  );
}

function isBlsNfpMeta(
  adapterKind: IndicatorPrefillSupportClassification['adapterKind'],
  _meta: PrefillSupportingMeta,
): _meta is BlsNfpSupportingMetadata {
  return adapterKind === 'bls_payroll_nfp';
}

function isBlsAheMeta(
  adapterKind: IndicatorPrefillSupportClassification['adapterKind'],
  _meta: PrefillSupportingMeta,
): _meta is BlsAheSupportingMetadata {
  return adapterKind === 'bls_earnings_ahe';
}

function isBlsInflationMeta(
  adapterKind: IndicatorPrefillSupportClassification['adapterKind'],
  _meta: PrefillSupportingMeta,
): _meta is BlsInflationSupportingMetadata {
  return adapterKind === 'bls_inflation_cpi_ppi';
}

function isBlsDirectMeta(
  adapterKind: IndicatorPrefillSupportClassification['adapterKind'],
  _meta: PrefillSupportingMeta,
): _meta is BlsDirectSupportingMetadata {
  return (
    adapterKind === 'bls_direct_reported' ||
    adapterKind === 'bls_jolts_thousands_to_millions'
  );
}

function isBeaMeta(
  adapterKind: IndicatorPrefillSupportClassification['adapterKind'],
  _meta: PrefillSupportingMeta,
): _meta is BeaSnapshotSupportingMetadata {
  return adapterKind === 'bea_public_snapshot';
}

function isSafeHttps(url: string | null | undefined): url is string {
  if (!url) {
    return false;
  }
  return validateHttpsSourceUrl(url).ok;
}

function readSafeBlsQuotaStatus(): BlsConnectorStatus | null {
  try {
    return getBlsConnectorStatus();
  } catch {
    return null;
  }
}

function formatCandidateScalar(value: number): string {
  const zeroNormalized = normalizeNumericZero(value);
  if (zeroNormalized === 0) {
    return '0';
  }
  return String(normalizeNumericZero(Number(zeroNormalized.toPrecision(12))));
}

export function AdminOfficialPrefillPanel({
  selectedRelease,
  activeUid,
  workspaceEpoch,
  isDisabled,
  onApplyPrefill,
}: AdminOfficialPrefillPanelProps) {
  const classification = useMemo(
    () => classifyIndicatorPrefillSupport(selectedRelease.indicatorId),
    [selectedRelease.indicatorId],
  );

  const manualInfo = useMemo(() => {
    if (!classification || !classification.requiresManualEntry) {
      return null;
    }
    return adaptManualRequiredIndicatorPrefill(selectedRelease.indicatorId);
  }, [classification, selectedRelease.indicatorId]);

  const [prefillState, setPrefillState] = useState<PrefillFetchUiState>({
    status: 'idle',
  });
  const [nyFedState, setNyFedState] = useState<NyFedVerificationUiState>({
    status: 'idle',
  });
  const [appliedReleaseId, setAppliedReleaseId] = useState<string | null>(null);
  const [blsQuota, setBlsQuota] = useState<BlsConnectorStatus | null>(() =>
    readSafeBlsQuotaStatus(),
  );

  const latestContextRef = useRef({
    releaseId: selectedRelease.id,
    activeUid,
    workspaceEpoch,
  });
  latestContextRef.current = {
    releaseId: selectedRelease.id,
    activeUid,
    workspaceEpoch,
  };

  const requestTokenRef = useRef(0);
  const abortControllerRef = useRef<AbortController | null>(null);

  // Abort in-flight connector fetches and discard stale state when release selection or Admin session changes
  useEffect(() => {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    requestTokenRef.current += 1;
    setPrefillState({ status: 'idle' });
    setNyFedState({ status: 'idle' });
    setAppliedReleaseId(null);
    setBlsQuota(readSafeBlsQuotaStatus());
  }, [selectedRelease.id, activeUid, workspaceEpoch]);

  // Abort any in-flight browser GET fetch on unmount
  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
    };
  }, []);

  const isBlsIndicator = classification
    ? isBlsAdapterKind(classification.adapterKind)
    : false;

  const isStaleContext = (
    reqToken: number,
    reqReleaseId: string,
    reqUid: string | null,
    reqEpoch: number,
  ): boolean =>
    requestTokenRef.current !== reqToken ||
    latestContextRef.current.releaseId !== reqReleaseId ||
    latestContextRef.current.activeUid !== reqUid ||
    latestContextRef.current.workspaceEpoch !== reqEpoch;

  const handleFetchOfficialPrefill = async (forceRefresh = false) => {
    if (
      isDisabled ||
      !classification ||
      !classification.canAutoPrefill ||
      !activeUid
    ) {
      return;
    }

    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    const reqToken = ++requestTokenRef.current;
    const reqReleaseId = selectedRelease.id;
    const reqIndicatorId = selectedRelease.indicatorId;
    const reqReferencePeriod = selectedRelease.referencePeriod;
    const reqUid = activeUid;
    const reqEpoch = workspaceEpoch;

    setPrefillState({ status: 'loading' });
    setAppliedReleaseId(null);

    try {
      let fromCache = false;
      let retrievedAt = '';
      let adaptedResult: OfficialReleasePrefillResult<PrefillSupportingMeta>;

      switch (classification.adapterKind) {
        case 'bls_payroll_nfp': {
          const res = await fetchVerifiedBlsSeriesViaBrowserGet(
            { indicatorId: 'usd-nfp', seriesId: 'CES0000000001' },
            { signal: controller.signal, forceRefresh },
          );
          if (isStaleContext(reqToken, reqReleaseId, reqUid, reqEpoch)) {
            return;
          }
          setBlsQuota(readSafeBlsQuotaStatus());
          if (!res.ok) {
            setPrefillState({
              status: 'fetch_error',
              releaseId: reqReleaseId,
              errorCode: res.error.code,
              message: res.error.message,
            });
            return;
          }
          fromCache = res.fromCache;
          retrievedAt = res.retrievedAt;
          adaptedResult = adaptBlsNfpPrefill(res, {
            targetIsoMonth: reqReferencePeriod,
          });
          break;
        }

        case 'bls_earnings_ahe': {
          const res = await fetchVerifiedBlsSeriesViaBrowserGet(
            { indicatorId: 'usd-ahe', seriesId: 'CES0500000003' },
            { signal: controller.signal, forceRefresh },
          );
          if (isStaleContext(reqToken, reqReleaseId, reqUid, reqEpoch)) {
            return;
          }
          setBlsQuota(readSafeBlsQuotaStatus());
          if (!res.ok) {
            setPrefillState({
              status: 'fetch_error',
              releaseId: reqReleaseId,
              errorCode: res.error.code,
              message: res.error.message,
            });
            return;
          }
          fromCache = res.fromCache;
          retrievedAt = res.retrievedAt;
          adaptedResult = adaptBlsAhePrefill(res, {
            targetIsoMonth: reqReferencePeriod,
          });
          break;
        }

        case 'bls_inflation_cpi_ppi': {
          const res = await fetchBlsInflationIndicator(
            { indicatorId: reqIndicatorId as BlsInflationIndicatorId },
            { signal: controller.signal, forceRefresh },
          );
          if (isStaleContext(reqToken, reqReleaseId, reqUid, reqEpoch)) {
            return;
          }
          setBlsQuota(readSafeBlsQuotaStatus());
          if (!res.ok) {
            setPrefillState({
              status: 'fetch_error',
              releaseId: reqReleaseId,
              errorCode: res.error.code,
              message: res.error.message,
            });
            return;
          }
          fromCache = res.fromCache;
          retrievedAt = res.retrievedAt;
          adaptedResult = adaptBlsInflationPrefill(res, {
            targetIsoMonth: reqReferencePeriod,
          });
          break;
        }

        case 'bls_direct_reported':
        case 'bls_jolts_thousands_to_millions': {
          const res = await fetchVerifiedBlsSeriesViaBrowserGet(
            { indicatorId: reqIndicatorId },
            { signal: controller.signal, forceRefresh },
          );
          if (isStaleContext(reqToken, reqReleaseId, reqUid, reqEpoch)) {
            return;
          }
          setBlsQuota(readSafeBlsQuotaStatus());
          if (!res.ok) {
            setPrefillState({
              status: 'fetch_error',
              releaseId: reqReleaseId,
              errorCode: res.error.code,
              message: res.error.message,
            });
            return;
          }
          fromCache = res.fromCache;
          retrievedAt = res.retrievedAt;
          adaptedResult = adaptBlsDirectSeriesPrefill(res, {
            targetReferencePeriod: reqReferencePeriod,
          });
          break;
        }

        case 'bea_public_snapshot': {
          const res = await fetchBeaIndicatorSnapshot(
            { indicatorId: reqIndicatorId as BeaSnapshotIndicatorId },
            { signal: controller.signal, forceRefresh },
          );
          if (isStaleContext(reqToken, reqReleaseId, reqUid, reqEpoch)) {
            return;
          }
          if (!res.ok) {
            setPrefillState({
              status: 'fetch_error',
              releaseId: reqReleaseId,
              errorCode: res.error.code,
              message: res.error.message,
            });
            return;
          }
          fromCache = res.fromCache;
          retrievedAt = res.retrievedAt;
          adaptedResult = adaptBeaSnapshotPrefill(res, {
            targetReferencePeriod: reqReferencePeriod,
          });
          break;
        }

        default: {
          setPrefillState({
            status: 'fetch_error',
            releaseId: reqReleaseId,
            message: `Indicator "${reqIndicatorId}" requires manual Admin entry.`,
          });
          return;
        }
      }

      if (isStaleContext(reqToken, reqReleaseId, reqUid, reqEpoch)) {
        return;
      }

      setPrefillState({
        status: 'loaded',
        releaseId: reqReleaseId,
        referencePeriod: reqReferencePeriod,
        fromCache,
        retrievedAt,
        result: adaptedResult,
      });
    } catch (err) {
      if (isStaleContext(reqToken, reqReleaseId, reqUid, reqEpoch)) {
        return;
      }
      if (isBlsIndicator) {
        setBlsQuota(readSafeBlsQuotaStatus());
      }
      setPrefillState({
        status: 'fetch_error',
        releaseId: reqReleaseId,
        message:
          err instanceof Error
            ? err.message
            : 'Unexpected error while fetching official release prefill.',
      });
    }
  };

  const handleCheckNyFedEffr = async () => {
    if (
      isDisabled ||
      classification?.postEffectiveVerificationSource !== 'nyfed_effr_t_plus_1' ||
      !activeUid
    ) {
      return;
    }

    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    const reqToken = ++requestTokenRef.current;
    const reqReleaseId = selectedRelease.id;
    const reqUid = activeUid;
    const reqEpoch = workspaceEpoch;

    setNyFedState({ status: 'loading' });

    try {
      const res = await fetchNyFedEffrLast(
        { count: 5 },
        { signal: controller.signal },
      );
      if (isStaleContext(reqToken, reqReleaseId, reqUid, reqEpoch)) {
        return;
      }
      if (!res.ok) {
        setNyFedState({
          status: 'fetch_error',
          releaseId: reqReleaseId,
          message: res.error.message,
        });
        return;
      }
      const verification = adaptNyFedEffrPostEffectiveVerification(res);
      setNyFedState({
        status: 'loaded',
        releaseId: reqReleaseId,
        fromCache: res.fromCache,
        verification,
      });
    } catch (err) {
      if (isStaleContext(reqToken, reqReleaseId, reqUid, reqEpoch)) {
        return;
      }
      setNyFedState({
        status: 'fetch_error',
        releaseId: reqReleaseId,
        message:
          err instanceof Error
            ? err.message
            : 'Unexpected error while querying NY Fed EFFR verification.',
      });
    }
  };

  const handleApplyCandidate = () => {
    if (
      isDisabled ||
      prefillState.status !== 'loaded' ||
      prefillState.releaseId !== selectedRelease.id ||
      prefillState.result.status !== 'ready' ||
      !prefillState.result.canUseAsPublishCandidate ||
      prefillState.result.indicatorId !== selectedRelease.indicatorId ||
      prefillState.result.referencePeriod !== selectedRelease.referencePeriod
    ) {
      return;
    }

    const actualValueText = formatCandidateScalar(
      prefillState.result.actualValueCandidate,
    );
    const sourceUrl = isSafeHttps(prefillState.result.sourceUrl)
      ? prefillState.result.sourceUrl
      : '';

    onApplyPrefill({
      releaseId: selectedRelease.id,
      actualValueText,
      sourceUrl,
    });
    setAppliedReleaseId(selectedRelease.id);
  };

  const isLoading =
    prefillState.status === 'loading' || nyFedState.status === 'loading';

  return (
    <section
      aria-label="Official Release Prefill Assistant"
      className="space-y-3 rounded-lg border border-neutral-200 bg-neutral-50/80 p-3.5 text-xs dark:border-neutral-800 dark:bg-neutral-900/70"
    >
      <div className="flex flex-wrap items-start justify-between gap-2 border-b border-neutral-200 pb-2.5 dark:border-neutral-800">
        <div className="space-y-0.5">
          <div className="flex items-center gap-1.5">
            <Database className="h-3.5 w-3.5 shrink-0 text-amber-700 dark:text-amber-400" />
            <h4 className="font-semibold text-neutral-950 dark:text-white">
              Official Release Prefill Assistant (Read-Only)
            </h4>
          </div>
          <p className="font-mono text-[11px] text-neutral-600 dark:text-neutral-300">
            Target: {selectedRelease.indicatorCode} · Period:{' '}
            {selectedRelease.referencePeriod} · Unit: {selectedRelease.unitLabel}
          </p>
        </div>

        {isBlsIndicator && blsQuota && (
          <span
            className={`rounded px-2 py-0.5 font-mono text-[10px] font-semibold ${
              blsQuota.queriesRemainingToday <= 3
                ? 'bg-amber-100 text-amber-900 dark:bg-amber-950/60 dark:text-amber-200'
                : 'bg-neutral-200/80 text-neutral-800 dark:bg-neutral-800 dark:text-neutral-200'
            }`}
          >
            BLS Quota: {blsQuota.queriesRemainingToday}/{blsQuota.dailyQueryLimit}{' '}
            left ({blsQuota.quotaDayKey})
          </span>
        )}
      </div>

      {!classification ? (
        <p className="text-[11px] text-amber-800 dark:text-amber-300">
          Indicator &ldquo;{selectedRelease.indicatorId}&rdquo; has no
          prefill classification. Enter the verified official release manually
          below.
        </p>
      ) : classification.requiresManualEntry ? (
        <div className="space-y-2.5">
          <div className="flex items-start gap-2 rounded-md border border-neutral-200 bg-white p-2.5 dark:border-neutral-800 dark:bg-neutral-950/60">
            <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-neutral-600 dark:text-neutral-300" />
            <div className="space-y-1 text-[11px] leading-relaxed text-neutral-700 dark:text-neutral-300">
              <p className="font-semibold text-neutral-900 dark:text-white">
                Manual Admin Entry Required ({classification.manualReasonCode})
              </p>
              <p>
                {manualInfo?.status === 'manual_required'
                  ? manualInfo.reason
                  : classification.rationale}
              </p>
              {isSafeHttps(classification.officialReleaseUrl) && (
                <a
                  href={classification.officialReleaseUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-mono text-[11px] font-semibold text-amber-800 underline hover:text-amber-700 dark:text-amber-300"
                >
                  <span>Official Agency Release Source</span>
                  <ExternalLink className="h-3 w-3" />
                </a>
              )}
            </div>
          </div>

          {classification.postEffectiveVerificationSource ===
            'nyfed_effr_t_plus_1' && (
            <div className="space-y-2">
              <button
                type="button"
                disabled={isDisabled || isLoading || !activeUid}
                onClick={() => void handleCheckNyFedEffr()}
                className="inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-md border border-neutral-300 bg-white px-3 py-1.5 font-mono text-[11px] font-semibold text-neutral-900 transition-colors hover:bg-neutral-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100 dark:hover:bg-neutral-800"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${
                    nyFedState.status === 'loading' ? 'animate-spin' : ''
                  }`}
                />
                <span>
                  {nyFedState.status === 'loading'
                    ? 'Checking NY Fed EFFR...'
                    : 'Check NY Fed EFFR (T+1 Verification)'}
                </span>
              </button>

              {nyFedState.status === 'fetch_error' &&
                nyFedState.releaseId === selectedRelease.id && (
                  <p
                    role="alert"
                    className="rounded-md border border-rose-300 bg-rose-50 px-2.5 py-2 text-[11px] text-rose-900 dark:border-rose-800 dark:bg-rose-950/30 dark:text-rose-200"
                  >
                    NY Fed EFFR check failed: {nyFedState.message}
                  </p>
                )}

              {nyFedState.status === 'loaded' &&
                nyFedState.releaseId === selectedRelease.id && (
                  <div className="space-y-1.5 rounded-md border border-neutral-200 bg-white p-2.5 text-[11px] dark:border-neutral-800 dark:bg-neutral-950/60">
                    {nyFedState.verification.status ===
                      'post_effective_verification_ready' &&
                    nyFedState.verification.fomcTargetBounds ? (
                      <>
                        <p className="font-mono font-semibold text-neutral-900 dark:text-white">
                          NY Fed T+1 Post-Effective Verification ·{' '}
                          {nyFedState.verification.observationDate}
                          {nyFedState.fromCache ? ' (Cached)' : ''}
                        </p>
                        <p className="font-mono text-neutral-700 dark:text-neutral-300">
                          FOMC Target Bounds:{' '}
                          {nyFedState.verification.fomcTargetBounds.regime ===
                          'target_range'
                            ? `${nyFedState.verification.fomcTargetBounds.lowerBound}% – ${String(nyFedState.verification.fomcTargetBounds.upperBound)}%`
                            : `${nyFedState.verification.fomcTargetBounds.lowerBound}% (Single Target)`}{' '}
                          · Realized EFFR:{' '}
                          {String(
                            nyFedState.verification.realizedEffrPercentRate,
                          )}
                          %{nyFedState.verification.isRevised ? ' (Revised)' : ''}
                        </p>
                        <p className="text-neutral-600 dark:text-neutral-400">
                          {nyFedState.verification.timingNotice} Never
                          auto-populates immediate 14:00 ET FOMC decisions.
                        </p>
                      </>
                    ) : (
                      <p className="text-rose-800 dark:text-rose-300">
                        {nyFedState.verification.errorMessage ??
                          'NY Fed EFFR verification unavailable.'}
                      </p>
                    )}
                  </div>
                )}
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          <p className="text-[11px] leading-relaxed text-neutral-600 dark:text-neutral-300">
            {classification.rationale}
          </p>

          {isBlsIndicator && blsQuota && blsQuota.queriesRemainingToday <= 0 && (
            <p className="flex items-start gap-1.5 rounded-md border border-amber-300 bg-amber-50 px-2.5 py-2 text-[11px] text-amber-900 dark:border-amber-700/70 dark:bg-amber-950/30 dark:text-amber-200">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>
                Shared BLS v1 daily quota (25 queries/day) is currently
                exhausted. Uncached requests will be blocked until UTC day
                rollover; cached observations remain usable.
              </span>
            </p>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={isDisabled || isLoading || !activeUid}
              onClick={() => void handleFetchOfficialPrefill(false)}
              className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-md border border-neutral-300 bg-white px-3 py-1.5 text-xs font-semibold text-neutral-950 transition-colors hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-amber-600 disabled:cursor-not-allowed disabled:opacity-50 dark:border-neutral-700 dark:bg-neutral-950 dark:text-white dark:hover:bg-neutral-800"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${
                  prefillState.status === 'loading' ? 'animate-spin' : ''
                }`}
              />
              <span>
                {prefillState.status === 'loading'
                  ? 'Fetching Official Candidate...'
                  : 'Fetch Official Prefill Candidate'}
              </span>
            </button>

            {prefillState.status === 'loaded' &&
              prefillState.releaseId === selectedRelease.id &&
              prefillState.fromCache && (
                <button
                  type="button"
                  disabled={
                    isDisabled ||
                    isLoading ||
                    !activeUid ||
                    (isBlsIndicator &&
                      blsQuota !== null &&
                      blsQuota.queriesRemainingToday <= 0)
                  }
                  onClick={() => void handleFetchOfficialPrefill(true)}
                  className="inline-flex min-h-[40px] items-center justify-center rounded-md border border-neutral-300 bg-transparent px-2.5 py-1.5 font-mono text-[11px] font-medium text-neutral-700 hover:bg-neutral-200/60 disabled:cursor-not-allowed disabled:opacity-50 dark:border-neutral-700 dark:text-neutral-300 dark:hover:bg-neutral-800"
                >
                  Force Live Refresh
                </button>
              )}
          </div>

          {prefillState.status === 'fetch_error' &&
            prefillState.releaseId === selectedRelease.id && (
              <div
                role="alert"
                className="rounded-md border border-rose-300 bg-rose-50 px-3 py-2 text-[11px] text-rose-900 dark:border-rose-800 dark:bg-rose-950/30 dark:text-rose-200"
              >
                <p className="font-semibold">
                  Official Connector Fetch Error
                  {prefillState.errorCode ? ` (${prefillState.errorCode})` : ''}
                </p>
                <p className="mt-0.5">{prefillState.message}</p>
              </div>
            )}

          {prefillState.status === 'loaded' &&
            prefillState.releaseId === selectedRelease.id && (
              <div className="space-y-2.5 rounded-md border border-neutral-200 bg-white p-3 dark:border-neutral-800 dark:bg-neutral-950/60">
                {prefillState.result.status === 'unavailable_or_missing' && (
                  <div className="space-y-1.5 text-[11px]">
                    <div className="flex items-center gap-1.5 font-semibold text-amber-900 dark:text-amber-300">
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                      <span>
                        Official Observation Unavailable for{' '}
                        {selectedRelease.referencePeriod}
                      </span>
                    </div>
                    <p className="text-neutral-700 dark:text-neutral-300">
                      {prefillState.result.reason}
                    </p>
                    {prefillState.result.footnoteCodes.length > 0 && (
                      <p className="font-mono text-neutral-600 dark:text-neutral-400">
                        Footnotes: {prefillState.result.footnoteCodes.join(', ')}
                      </p>
                    )}
                    <p className="text-neutral-600 dark:text-neutral-400">
                      Unavailable / missing (<code className="font-mono">X</code>{' '}
                      or empty) observations are never converted to numeric{' '}
                      <code className="font-mono">0</code> and never automatically
                      marked missing.
                    </p>
                  </div>
                )}

                {prefillState.result.status === 'error' && (
                  <div role="alert" className="space-y-1 text-[11px] text-rose-800 dark:text-rose-300">
                    <p className="font-semibold">
                      Prefill Adapter Error ({prefillState.result.errorCode})
                    </p>
                    <p>{prefillState.result.message}</p>
                  </div>
                )}

                {prefillState.result.status === 'ready' && (
                  <div className="space-y-2.5 text-[11px]">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-mono font-semibold text-neutral-950 dark:text-white">
                          CANDIDATE · {prefillState.result.canonicalReleaseId}
                        </span>
                        {prefillState.result.isPreliminary && (
                          <span className="rounded bg-amber-100 px-1.5 py-0.5 font-mono text-[10px] font-bold text-amber-900 dark:bg-amber-950/70 dark:text-amber-200">
                            Preliminary (P)
                          </span>
                        )}
                        {prefillState.fromCache && (
                          <span className="rounded bg-neutral-100 px-1.5 py-0.5 font-mono text-[10px] text-neutral-700 dark:bg-neutral-800 dark:text-neutral-300">
                            Cached Response
                          </span>
                        )}
                      </div>
                      <span className="font-mono text-xs font-bold text-neutral-950 dark:text-amber-300">
                        {formatCandidateScalar(
                          prefillState.result.actualValueCandidate,
                        )}{' '}
                        ({prefillState.result.unitLabel})
                      </span>
                    </div>

                    <div className="space-y-1 font-mono text-[11px] text-neutral-700 dark:text-neutral-300">
                      <p>
                        Source: {prefillState.result.sourceAgency} ·{' '}
                        {prefillState.result.sourceAttribution}
                      </p>
                      <p className="break-all">
                        HTTPS URL: {prefillState.result.sourceUrl}
                      </p>
                      <p className="text-neutral-600 dark:text-neutral-400">
                        Client Fetch Time:{' '}
                        {prefillState.result.suggestedCollectedUtcIso ||
                          prefillState.retrievedAt}{' '}
                        (not official sourcePublishedUtc)
                      </p>

                      {isBlsNfpMeta(
                        classification.adapterKind,
                        prefillState.result.supportingMetadata,
                      ) && (
                        <p>
                          Series{' '}
                          {
                            prefillState.result.supportingMetadata
                              .officialSeriesId
                          }{' '}
                          · Raw Level:{' '}
                          {prefillState.result.supportingMetadata.rawLevelThousands.toLocaleString(
                            'en-US',
                          )}{' '}
                          k (prior{' '}
                          {prefillState.result.supportingMetadata.momBasePeriod}:{' '}
                          {prefillState.result.supportingMetadata.momBaseLevelThousands.toLocaleString(
                            'en-US',
                          )}{' '}
                          k) ·{' '}
                          {prefillState.result.supportingMetadata.derivedMomUnit}
                        </p>
                      )}

                      {isBlsAheMeta(
                        classification.adapterKind,
                        prefillState.result.supportingMetadata,
                      ) && (
                        <p>
                          Series{' '}
                          {
                            prefillState.result.supportingMetadata
                              .officialSeriesId
                          }{' '}
                          · Nominal Wage: $
                          {
                            prefillState.result.supportingMetadata
                              .rawHourlyEarningsUsd
                          }
                          /hr (prior{' '}
                          {prefillState.result.supportingMetadata.momBasePeriod}:
                          ${prefillState.result.supportingMetadata.momBaseUsd}
                          /hr) · YoY:{' '}
                          {prefillState.result.supportingMetadata.derivedYoyPct !==
                          null
                            ? `${prefillState.result.supportingMetadata.derivedYoyPct.toFixed(2)}%`
                            : 'N/A'}
                        </p>
                      )}

                      {isBlsInflationMeta(
                        classification.adapterKind,
                        prefillState.result.supportingMetadata,
                      ) && (
                        <div className="space-y-1">
                          <p>
                            Series{' '}
                            {
                              prefillState.result.supportingMetadata
                                .officialSeriesId
                            }{' '}
                            · SA Index:{' '}
                            {
                              prefillState.result.supportingMetadata
                                .indexValue
                            }{' '}
                            (
                            {
                              prefillState.result.supportingMetadata
                                .basePeriodLabel
                            }
                            ) · Derived SA 12m:{' '}
                            {prefillState.result.supportingMetadata
                              .derivedYoyPctFromSaIndex !== null
                              ? `${prefillState.result.supportingMetadata.derivedYoyPctFromSaIndex.toFixed(2)}%`
                              : 'N/A'}
                          </p>
                          <p className="font-sans text-neutral-600 dark:text-neutral-400">
                            {
                              prefillState.result.supportingMetadata
                                .seasonalAdjustmentNote
                            }
                          </p>
                        </div>
                      )}

                      {isBlsDirectMeta(
                        classification.adapterKind,
                        prefillState.result.supportingMetadata,
                      ) && (
                        <p>
                          Series{' '}
                          {
                            prefillState.result.supportingMetadata
                              .officialSeriesId
                          }{' '}
                          · Raw:{' '}
                          {String(
                            prefillState.result.supportingMetadata.rawValue,
                          )}{' '}
                          {prefillState.result.supportingMetadata.rawUnit}
                          {prefillState.result.supportingMetadata
                            .scaleFactorApplied !== 1
                            ? ` (Scaled × ${prefillState.result.supportingMetadata.scaleFactorApplied} → ${prefillState.result.supportingMetadata.registryUnitLabel})`
                            : ''}
                        </p>
                      )}

                      {isBeaMeta(
                        classification.adapterKind,
                        prefillState.result.supportingMetadata,
                      ) && (
                        <div className="space-y-1">
                          <p>
                            BEA{' '}
                            {
                              prefillState.result.supportingMetadata
                                .primarySeriesCode
                            }{' '}
                            ({prefillState.result.supportingMetadata.sourceTable}{' '}
                            line{' '}
                            {
                              prefillState.result.supportingMetadata
                                .resolvedLine
                            }
                            ) ·{' '}
                            {prefillState.result.supportingMetadata
                              .isAnnualizedRate
                              ? 'Annualized QoQ SAAR %'
                              : 'Non-Annualized MoM % (SA)'}{' '}
                            · Snapshot:{' '}
                            {prefillState.result.supportingMetadata.freshnessStatus.toUpperCase()}{' '}
                            (
                            {prefillState.result.supportingMetadata.snapshotAgeHours.toFixed(
                              1,
                            )}
                            h old, generated{' '}
                            {
                              prefillState.result.supportingMetadata
                                .generatedAtUtc
                            }
                            )
                          </p>
                          <p className="font-sans text-neutral-600 dark:text-neutral-400">
                            {
                              prefillState.result.supportingMetadata
                                .annualizationNotice
                            }
                          </p>
                        </div>
                      )}
                    </div>

                    {prefillState.result.warnings.length > 0 && (
                      <div className="space-y-1 rounded-md border border-amber-300 bg-amber-50/80 p-2 text-[11px] text-amber-950 dark:border-amber-700/70 dark:bg-amber-950/30 dark:text-amber-200">
                        {prefillState.result.warnings.map((warning) => (
                          <p key={warning} className="flex items-start gap-1.5">
                            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                            <span>{warning}</span>
                          </p>
                        ))}
                      </div>
                    )}

                    <div className="space-y-1.5 pt-1">
                      <button
                        type="button"
                        disabled={isDisabled}
                        onClick={handleApplyCandidate}
                        className="inline-flex min-h-[40px] w-full items-center justify-center gap-1.5 rounded-md bg-neutral-900 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-neutral-800 focus-visible:outline-2 focus-visible:outline-amber-600 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-amber-500 dark:text-neutral-950 dark:hover:bg-amber-400"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        <span>Apply Value &amp; Source URL to Draft</span>
                      </button>
                      <p className="text-[10px] leading-relaxed text-neutral-600 dark:text-neutral-400">
                        Only updates the draft value and HTTPS source URL. You
                        must manually verify and enter Official Source
                        Publication Timestamp (UTC) below before reviewing.
                      </p>
                      {appliedReleaseId === selectedRelease.id && (
                        <p className="font-mono text-[11px] font-semibold text-emerald-800 dark:text-emerald-300">
                          Draft updated for {selectedRelease.id}. Verify UTC
                          publication timestamp below to proceed.
                        </p>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}
        </div>
      )}
    </section>
  );
}
