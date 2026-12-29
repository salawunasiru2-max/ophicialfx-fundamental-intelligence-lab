import {
  parseBacktestEasternWallClockTimestamp,
  parseBacktestUtcTimestamp,
} from '../../../src/services/backtestDataLoader';
import type {
  MatchedReleaseTimestamp,
  NormalizedVintageReleaseDraft,
  PipelineIssue,
  ReleaseScheduleRow,
  TimestampMatchOptions,
  TimestampMatchResult,
} from './types';

/**
 * Pure ES2022 release publication timestamp matcher (Phase 5 -> Stage 4 -> Step 4.2).
 * - Never fabricates `sourcePublishedUtc` from ALFRED vintage dates or scheduled times.
 * - Strict mode rejects missing `verifiedSourcePublishedUtc`.
 * - Explicit opt-in fallback keeps `sourcePublishedUtc: null` and emits
 *   `SCHEDULED_ANCHOR_FALLBACK_USED` with `anchorSource: 'scheduled_fallback'`.
 * - Uses real `parseBacktestEasternWallClockTimestamp` (`disambiguation: 'reject'`)
 *   for America/New_York schedule conversion.
 */

function toCompactUtcIso(utcMs: number): string {
  return new Date(utcMs).toISOString().replace('.000Z', 'Z');
}

function makeScheduleKey(releaseId: string, revisionNumber: number): string {
  return `${releaseId}::rev-${revisionNumber}`;
}

export function resolveScheduledReleaseUtcMs(
  row: ReleaseScheduleRow,
): { ok: true; utcMs: number; utcIso: string } | { ok: false; code: string; message: string } {
  const hasUtc =
    typeof row.scheduledReleaseUtc === 'string' &&
    row.scheduledReleaseUtc.trim().length > 0;
  const hasEt =
    typeof row.scheduledReleaseLocalEt === 'string' &&
    row.scheduledReleaseLocalEt.trim().length > 0;

  if (hasUtc) {
    const parsed = parseBacktestUtcTimestamp(row.scheduledReleaseUtc!.trim(), {
      allowEmpty: false,
    });
    if (!parsed.ok || parsed.utcMs === null) {
      return {
        ok: false,
        code: parsed.ok ? 'INVALID_TIMESTAMP_FORMAT' : parsed.code,
        message: parsed.ok
          ? `Missing scheduledReleaseUtc on "${row.releaseId}".`
          : parsed.message,
      };
    }
    return { ok: true, utcMs: parsed.utcMs, utcIso: toCompactUtcIso(parsed.utcMs) };
  }

  if (hasEt) {
    const parsedEt = parseBacktestEasternWallClockTimestamp(
      row.scheduledReleaseLocalEt!.trim(),
      { allowEmpty: false, disambiguation: 'reject' },
    );
    if (!parsedEt.ok || parsedEt.utcMs === null) {
      return {
        ok: false,
        code: parsedEt.ok ? 'INVALID_TIMESTAMP_FORMAT' : parsedEt.code,
        message: parsedEt.ok
          ? `Missing scheduledReleaseLocalEt on "${row.releaseId}".`
          : parsedEt.message,
      };
    }
    return {
      ok: true,
      utcMs: parsedEt.utcMs,
      utcIso: toCompactUtcIso(parsedEt.utcMs),
    };
  }

  return {
    ok: false,
    code: 'MISSING_SCHEDULED_RELEASE_TIME',
    message: `Release "${row.releaseId}" has neither scheduledReleaseUtc nor scheduledReleaseLocalEt.`,
  };
}

export function matchReleaseTimestamps(
  releases: readonly NormalizedVintageReleaseDraft[],
  schedules: readonly ReleaseScheduleRow[],
  options: TimestampMatchOptions,
): TimestampMatchResult {
  const issues: PipelineIssue[] = [];
  const allowFallback = options.allowScheduledAnchorFallback ?? false;
  const requireProvenance = options.requireProvenance ?? true;

  if (!Number.isFinite(options.evaluationAsOfUtcMs)) {
    return {
      ok: false,
      matched: [],
      issues: [
        {
          severity: 'error',
          code: 'INVALID_EVALUATION_TIMESTAMP',
          entityId: null,
          message: 'Explicit finite evaluationAsOfUtcMs is required.',
        },
      ],
    };
  }

  const byExact = new Map<string, ReleaseScheduleRow>();
  const byReleaseDefault = new Map<string, ReleaseScheduleRow>();

  for (const row of schedules) {
    const rid = row.releaseId.trim();
    if (row.revisionNumber !== undefined) {
      const key = makeScheduleKey(rid, row.revisionNumber);
      if (byExact.has(key)) {
        issues.push({
          severity: 'error',
          code: 'DUPLICATE_SCHEDULE_ENTRY',
          entityId: key,
          message: `Duplicate schedule entry for "${key}".`,
        });
      } else {
        byExact.set(key, row);
      }
    } else if (byReleaseDefault.has(rid)) {
      issues.push({
        severity: 'error',
        code: 'DUPLICATE_SCHEDULE_ENTRY',
        entityId: rid,
        message: `Duplicate default schedule entry for "${rid}".`,
      });
    } else {
      byReleaseDefault.set(rid, row);
    }
  }

  const matched: MatchedReleaseTimestamp[] = [];
  for (const rel of releases) {
    const key = makeScheduleKey(rel.releaseId, rel.revisionNumber);
    const row =
      byExact.get(key) ??
      (rel.revisionNumber === 0 ? byReleaseDefault.get(rel.releaseId) : undefined);

    if (!row) {
      issues.push({
        severity: 'error',
        code: 'MISSING_SCHEDULE_ENTRY',
        entityId: key,
        message: `No schedule/timestamp verification row found for "${key}".`,
      });
      continue;
    }

    const schedRes = resolveScheduledReleaseUtcMs(row);
    if (!schedRes.ok) {
      issues.push({
        severity: 'error',
        code: schedRes.code,
        entityId: key,
        message: schedRes.message,
      });
      continue;
    }

    if (schedRes.utcMs > options.evaluationAsOfUtcMs) {
      issues.push({
        severity: 'error',
        code: 'FUTURE_RELEASE_AFTER_EVALUATION',
        entityId: key,
        message: `Scheduled release "${schedRes.utcIso}" exceeds evaluationAsOfUtcMs (${toCompactUtcIso(options.evaluationAsOfUtcMs)}).`,
      });
      continue;
    }

    const hasVerifiedPub =
      typeof row.verifiedSourcePublishedUtc === 'string' &&
      row.verifiedSourcePublishedUtc.trim().length > 0;
    const verificationUrl =
      typeof row.verificationSourceUrl === 'string' &&
      row.verificationSourceUrl.trim().length > 0
        ? row.verificationSourceUrl.trim()
        : null;

    if (hasVerifiedPub) {
      const pubRes = parseBacktestUtcTimestamp(row.verifiedSourcePublishedUtc!.trim(), {
        allowEmpty: false,
      });
      if (!pubRes.ok || pubRes.utcMs === null) {
        issues.push({
          severity: 'error',
          code: pubRes.ok ? 'INVALID_TIMESTAMP_FORMAT' : pubRes.code,
          entityId: key,
          message: pubRes.ok
            ? `Invalid verifiedSourcePublishedUtc on "${key}".`
            : pubRes.message,
        });
        continue;
      }

      if (pubRes.utcMs > options.evaluationAsOfUtcMs) {
        issues.push({
          severity: 'error',
          code: 'FUTURE_RELEASE_AFTER_EVALUATION',
          entityId: key,
          message: `Verified publication time "${toCompactUtcIso(pubRes.utcMs)}" exceeds evaluationAsOfUtcMs (${toCompactUtcIso(options.evaluationAsOfUtcMs)}).`,
        });
        continue;
      }

      if (requireProvenance && verificationUrl === null) {
        issues.push({
          severity: 'error',
          code: 'MISSING_VERIFICATION_SOURCE_URL',
          entityId: key,
          message: `Verified sourcePublishedUtc on "${key}" requires verificationSourceUrl.`,
        });
        continue;
      }

      const pubIso = toCompactUtcIso(pubRes.utcMs);
      matched.push({
        releaseId: rel.releaseId,
        revisionNumber: rel.revisionNumber,
        scheduledReleaseUtc: schedRes.utcIso,
        sourcePublishedUtc: pubIso,
        anchorTimestampUtc: pubIso,
        anchorSource: 'source_published',
        verificationSourceUrl: verificationUrl,
        scheduledFallbackUsed: false,
      });
    } else if (allowFallback) {
      issues.push({
        severity: 'warning',
        code: 'SCHEDULED_ANCHOR_FALLBACK_USED',
        entityId: key,
        message: `Release "${key}" lacks verified sourcePublishedUtc; explicit opt-in scheduled fallback (${schedRes.utcIso}) applied while leaving sourcePublishedUtc null.`,
      });
      matched.push({
        releaseId: rel.releaseId,
        revisionNumber: rel.revisionNumber,
        scheduledReleaseUtc: schedRes.utcIso,
        sourcePublishedUtc: null,
        anchorTimestampUtc: schedRes.utcIso,
        anchorSource: 'scheduled_fallback',
        verificationSourceUrl: verificationUrl,
        scheduledFallbackUsed: true,
      });
    } else {
      issues.push({
        severity: 'error',
        code: 'MISSING_SOURCE_PUBLISHED_TIMESTAMP',
        entityId: key,
        message: `Release "${key}" lacks verified sourcePublishedUtc and scheduled fallback is disabled (strict mode).`,
      });
    }
  }

  const hasError = issues.some((i) => i.severity === 'error');
  return { ok: !hasError, matched, issues };
}
