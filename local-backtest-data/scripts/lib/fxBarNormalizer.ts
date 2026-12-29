import {
  classifyUsdMarketInstrument,
  parseStrictNullableNumber,
} from '../../../src/services/backtestDataLoader';
import type {
  AnchorPriceSidecarEntry,
  FxAnchorRequest,
  FxNormalizationResult,
  FxSourceKind,
  NormalizedFxBar,
  NormalizedMarketSnapshotDraft,
  OperatorConfirmedDownloadTimestamp,
  PipelineIssue,
  RawFxBar,
} from './types';

/**
 * Pure ES2022 FX 1-minute bar normalizer (Phase 5 -> Stage 4 -> Step 4.2).
 * - Dukascopy: preserves UTC-Z timestamps (0h offset); rejects non-Z offsets.
 * - HistData: converts fixed EST (UTC-5, NO DST) via +5h; rejects rollover dates.
 * - Maps P_pre (last completed bar close strictly before T) -> priceAtRelease.
 * - Stores 1m bar-open P_rel solely in sidecar labelled 'bar_open_proxy'.
 * - Never interpolates missing/stale post-event horizon bars (emits null).
 * - Enforces explicit operator confirmation on archive download timestamps.
 * - Enforces collectedAtUtc <= evaluationAsOfUtcMs (with explicit replay omit flag).
 */

const ISO_UTC_Z_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const ISO_LOCAL_NO_ZONE_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/;
const ONE_MINUTE_MS = 60_000;

export function parseStrictUtcZ(iso: string): number | null {
  const trimmed = iso.trim();
  if (!ISO_UTC_Z_PATTERN.test(trimmed)) return null;
  const ms = Date.parse(trimmed);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString().replace('.000Z', 'Z') === trimmed ? ms : null;
}

export function convertHistDataFixedEstToUtc(localIsoNoZone: string): {
  ok: true;
  utcMs: number;
  utcIso: string;
} | {
  ok: false;
  code: string;
  message: string;
} {
  const trimmed = localIsoNoZone.trim();
  if (!ISO_LOCAL_NO_ZONE_PATTERN.test(trimmed)) {
    return {
      ok: false,
      code: 'INVALID_HISTDATA_TIMESTAMP_FORMAT',
      message: `Expected HistData fixed-EST timestamp "YYYY-MM-DDTHH:MM:SS" (received "${localIsoNoZone}").`,
    };
  }
  const strictMs = parseStrictUtcZ(`${trimmed}Z`);
  if (strictMs === null) {
    return {
      ok: false,
      code: 'INVALID_CALENDAR_DATE',
      message: `Invalid HistData calendar date/time "${localIsoNoZone}".`,
    };
  }
  const adjustedMs = strictMs + 5 * 60 * 60 * 1000;
  return {
    ok: true,
    utcMs: adjustedMs,
    utcIso: new Date(adjustedMs).toISOString().replace('.000Z', 'Z'),
  };
}

function parseSourceTimestamp(
  raw: string,
  source: FxSourceKind,
): { ok: true; utcMs: number; utcIso: string } | { ok: false; code: string; message: string } {
  if (source === 'dukascopy') {
    const ms = parseStrictUtcZ(raw);
    if (ms === null) {
      return {
        ok: false,
        code: 'INVALID_DUKASCOPY_UTC_TIMESTAMP',
        message: `Dukascopy timestamp must be strict UTC-Z "YYYY-MM-DDTHH:MM:SSZ" (received "${raw}").`,
      };
    }
    return { ok: true, utcMs: ms, utcIso: raw.trim() };
  }
  return convertHistDataFixedEstToUtc(raw);
}

export function normalizeRawFxBars(
  rawBars: readonly RawFxBar[],
  source: FxSourceKind,
): { ok: boolean; bars: NormalizedFxBar[]; issues: PipelineIssue[] } {
  const issues: PipelineIssue[] = [];
  const bars: NormalizedFxBar[] = [];

  for (let i = 0; i < rawBars.length; i += 1) {
    const raw = rawBars[i];
    const rowId = `fxBar:${i + 1}`;
    const startRes = parseSourceTimestamp(raw.barStartRaw, source);
    const endRes = parseSourceTimestamp(raw.barEndRaw, source);
    if (!startRes.ok) {
      issues.push({ severity: 'error', code: startRes.code, entityId: rowId, message: startRes.message });
      continue;
    }
    if (!endRes.ok) {
      issues.push({ severity: 'error', code: endRes.code, entityId: rowId, message: endRes.message });
      continue;
    }
    if (endRes.utcMs <= startRes.utcMs) {
      issues.push({
        severity: 'error',
        code: 'INVALID_BAR_INTERVAL',
        entityId: rowId,
        message: `barEndUtc (${endRes.utcIso}) must be strictly after barStartUtc (${startRes.utcIso}).`,
      });
      continue;
    }
    if (endRes.utcMs - startRes.utcMs !== ONE_MINUTE_MS) {
      issues.push({
        severity: 'error',
        code: 'INVALID_BAR_DURATION',
        entityId: rowId,
        message: `Expected exact 1-minute bar duration (${ONE_MINUTE_MS}ms); got ${endRes.utcMs - startRes.utcMs}ms.`,
      });
      continue;
    }

    const openRes = parseStrictNullableNumber(raw.open, { positiveOnly: true });
    const closeRes = parseStrictNullableNumber(raw.close, { positiveOnly: true });
    const highRes = parseStrictNullableNumber(raw.high ?? null, { positiveOnly: true });
    const lowRes = parseStrictNullableNumber(raw.low ?? null, { positiveOnly: true });

    if (!openRes.ok || openRes.value === null || !closeRes.ok || closeRes.value === null) {
      issues.push({
        severity: 'error',
        code: 'INVALID_PRICE',
        entityId: rowId,
        message: `Bar open and close must be strictly positive numbers.`,
      });
      continue;
    }
    if (!highRes.ok || !lowRes.ok) {
      issues.push({
        severity: 'error',
        code: 'INVALID_PRICE',
        entityId: rowId,
        message: `Optional bar high/low must be strictly positive numbers when supplied.`,
      });
      continue;
    }

    bars.push({
      barStartUtc: startRes.utcIso,
      barStartUtcMs: startRes.utcMs,
      barEndUtc: endRes.utcIso,
      barEndUtcMs: endRes.utcMs,
      open: openRes.value,
      close: closeRes.value,
      high: highRes.value,
      low: lowRes.value,
    });
  }

  bars.sort((a, b) => a.barEndUtcMs - b.barEndUtcMs || a.barStartUtcMs - b.barStartUtcMs);
  const hasError = issues.some((x) => x.severity === 'error');
  return { ok: !hasError, bars, issues };
}

export interface NormalizeFxSnapshotsParams {
  pairSymbol: string;
  source: FxSourceKind;
  sourceName: string;
  sourceUrl: string;
  bars: readonly NormalizedFxBar[];
  anchors: readonly FxAnchorRequest[];
  archiveDownload: OperatorConfirmedDownloadTimestamp;
  evaluationAsOfUtcMs: number;
  stalenessToleranceMinutes?: number;
  /** Exact completed bar-end tolerance for post-event horizons (default 0m = exact target bar). */
  horizonToleranceMinutes?: number;
  /** Required true when archiveDownloadedAtUtc > evaluationAsOfUtcMs (counterfactual replay). */
  omitCollectedAtForReplay?: boolean;
}

export function normalizeFxMarketSnapshots(
  params: NormalizeFxSnapshotsParams,
): FxNormalizationResult {
  const issues: PipelineIssue[] = [];
  const symbolCheck = classifyUsdMarketInstrument(params.pairSymbol);
  if (!symbolCheck.ok) {
    return {
      ok: false,
      snapshots: [],
      sidecarEntries: [],
      issues: [
        {
          severity: 'error',
          code: symbolCheck.code,
          entityId: params.pairSymbol,
          message: symbolCheck.message,
        },
      ],
    };
  }

  const normalizedSymbol = symbolCheck.instrument.symbol;
  if (!Number.isFinite(params.evaluationAsOfUtcMs)) {
    return {
      ok: false,
      snapshots: [],
      sidecarEntries: [],
      issues: [
        {
          severity: 'error',
          code: 'INVALID_EVALUATION_TIMESTAMP',
          entityId: normalizedSymbol,
          message: 'Explicit finite evaluationAsOfUtcMs is required.',
        },
      ],
    };
  }

  // Enforce approved clarification: archive download timestamp requires explicit operator confirmation.
  if (params.archiveDownload.confirmedByOperator !== true) {
    return {
      ok: false,
      snapshots: [],
      sidecarEntries: [],
      issues: [
        {
          severity: 'error',
          code: 'UNCONFIRMED_DOWNLOAD_TIMESTAMP',
          entityId: normalizedSymbol,
          message:
            'Archive download timestamp requires explicit operator confirmation; file mtime is supporting evidence only.',
        },
      ],
    };
  }

  const dlMs = parseStrictUtcZ(params.archiveDownload.confirmedUtc);
  if (dlMs === null) {
    return {
      ok: false,
      snapshots: [],
      sidecarEntries: [],
      issues: [
        {
          severity: 'error',
          code: 'INVALID_DOWNLOAD_TIMESTAMP',
          entityId: normalizedSymbol,
          message: `Confirmed archive download timestamp must be strict UTC-Z (received "${params.archiveDownload.confirmedUtc}").`,
        },
      ],
    };
  }

  const stalenessMinutes = params.stalenessToleranceMinutes ?? 5;
  const maxPreLagMs = stalenessMinutes * 60 * 1000;
  const horizonToleranceMs = (params.horizonToleranceMinutes ?? 0) * 60 * 1000;
  const omitForReplay = params.omitCollectedAtForReplay ?? false;

  // F4: Sort a defensive copy ascending by barEndUtcMs so callers passing unsorted bars still resolve P_pre and horizons accurately.
  const sortedBars = [...params.bars].sort(
    (a, b) => a.barEndUtcMs - b.barEndUtcMs || a.barStartUtcMs - b.barStartUtcMs,
  );

  const findCompletedHorizonClose = (targetEndMs: number): number | null => {
    let best: NormalizedFxBar | null = null;
    for (const bar of sortedBars) {
      if (bar.barEndUtcMs > targetEndMs) break;
      const lag = targetEndMs - bar.barEndUtcMs;
      if (lag >= 0 && lag <= horizonToleranceMs) {
        if (!best || bar.barEndUtcMs > best.barEndUtcMs) {
          best = bar;
        }
      }
    }
    return best ? best.close : null;
  };

  const snapshots: NormalizedMarketSnapshotDraft[] = [];
  const sidecarEntries: AnchorPriceSidecarEntry[] = [];

  for (const anchor of params.anchors) {
    const anchorMs = parseStrictUtcZ(anchor.anchorTimestampUtc);
    const snapshotId = `snap_${anchor.releaseId}_${normalizedSymbol.toLowerCase()}`;

    if (anchorMs === null) {
      issues.push({
        severity: 'error',
        code: 'INVALID_ANCHOR_TIMESTAMP',
        entityId: snapshotId,
        message: `Anchor timestamp must be strict UTC-Z (received "${anchor.anchorTimestampUtc}").`,
      });
      continue;
    }

    if (dlMs < anchorMs) {
      issues.push({
        severity: 'error',
        code: 'COLLECTED_BEFORE_RELEASE',
        entityId: snapshotId,
        message: `Archive download timestamp (${params.archiveDownload.confirmedUtc}) is earlier than release anchor (${anchor.anchorTimestampUtc}).`,
      });
      continue;
    }

    let inBundleCollectedAtUtc: string | null = params.archiveDownload.confirmedUtc.trim();
    let omittedForReplay = false;
    if (dlMs > params.evaluationAsOfUtcMs) {
      if (omitForReplay) {
        inBundleCollectedAtUtc = null;
        omittedForReplay = true;
        issues.push({
          severity: 'warning',
          code: 'COLLECTED_AT_OMITTED_FOR_REPLAY',
          entityId: snapshotId,
          message: `Counterfactual replay clock precedes archive download (${params.archiveDownload.confirmedUtc}); collectedAtUtc omitted (null) in bundle and preserved in provenance manifest.`,
        });
      } else {
        issues.push({
          severity: 'error',
          code: 'FUTURE_SNAPSHOT_AFTER_EVALUATION',
          entityId: snapshotId,
          message: `Archive download timestamp (${params.archiveDownload.confirmedUtc}) exceeds evaluationAsOfUtcMs; pass omitCollectedAtForReplay: true for counterfactual replays.`,
        });
        continue;
      }
    }

    // P_pre: last completed bar strictly before anchor T (barStart < T AND barEnd <= T).
    let preBar: NormalizedFxBar | null = null;
    for (const bar of sortedBars) {
      if (bar.barEndUtcMs > anchorMs) break;
      if (
        bar.barStartUtcMs < anchorMs &&
        bar.barEndUtcMs <= anchorMs &&
        anchorMs - bar.barEndUtcMs <= maxPreLagMs
      ) {
        if (!preBar || bar.barEndUtcMs > preBar.barEndUtcMs) {
          preBar = bar;
        }
      }
    }

    // F5: P_rel requires an exact 60,000ms bar open at [T, T+1m) — never classify non-1m bars as bar_open_proxy.
    const releaseBarCandidate = sortedBars.find((b) => b.barStartUtcMs === anchorMs) ?? null;
    let releaseBar: NormalizedFxBar | null = null;
    if (releaseBarCandidate !== null) {
      const durationMs = releaseBarCandidate.barEndUtcMs - releaseBarCandidate.barStartUtcMs;
      if (durationMs === ONE_MINUTE_MS) {
        releaseBar = releaseBarCandidate;
      } else {
        issues.push({
          severity: 'warning',
          code: 'NON_ONE_MINUTE_RELEASE_BAR',
          entityId: snapshotId,
          message: `Release-time bar [${releaseBarCandidate.barStartUtc}, ${releaseBarCandidate.barEndUtc}) has duration ${durationMs}ms (expected exact ${ONE_MINUTE_MS}ms); P_rel marked unavailable.`,
        });
      }
    }

    const priceAtRelease = preBar ? preBar.close : null;
    const priceAt15m = findCompletedHorizonClose(anchorMs + 15 * 60 * 1000);
    const priceAt30m = findCompletedHorizonClose(anchorMs + 30 * 60 * 1000);
    const priceAt1h = findCompletedHorizonClose(anchorMs + 60 * 60 * 1000);
    const priceAt4h = findCompletedHorizonClose(anchorMs + 240 * 60 * 1000);

    snapshots.push({
      snapshotId,
      releaseId: anchor.releaseId,
      indicatorId: anchor.indicatorId,
      pairSymbol: normalizedSymbol,
      releaseTimestampUtc: anchor.anchorTimestampUtc.trim(),
      collectedAtUtc: inBundleCollectedAtUtc,
      sourceName: params.sourceName.trim(),
      sourceUrl: params.sourceUrl.trim(),
      priceAtRelease,
      priceAt15m,
      priceAt30m,
      priceAt1h,
      priceAt4h,
    });

    sidecarEntries.push({
      snapshotId,
      releaseId: anchor.releaseId,
      pairSymbol: normalizedSymbol,
      anchorTimestampUtc: anchor.anchorTimestampUtc.trim(),
      anchorSource: anchor.anchorSource,
      preReleaseBarStartUtc: preBar ? preBar.barStartUtc : null,
      preReleaseBarEndUtc: preBar ? preBar.barEndUtc : null,
      preReleaseReferencePrice_P_pre: priceAtRelease,
      mappedToSchemaField: 'priceAtRelease',
      releaseTimeQuoteUtc: releaseBar ? releaseBar.barStartUtc : null,
      releaseTimePrice_P_rel: releaseBar ? releaseBar.open : null,
      releaseTimePriceKind: releaseBar ? 'bar_open_proxy' : 'unavailable',
      stalenessToleranceMinutes: stalenessMinutes,
      archiveDownloadedAtUtc: params.archiveDownload.confirmedUtc.trim(),
      downloadConfirmedByOperator: true,
      fileMtimeEvidenceUtc: params.archiveDownload.fileMtimeEvidenceUtc,
      inBundleCollectedAtUtcOmittedForReplay: omittedForReplay,
    });
  }

  const hasError = issues.some((x) => x.severity === 'error');
  return { ok: !hasError, snapshots, sidecarEntries, issues };
}
