import { describe, expect, it } from 'vitest';
import {
  buildDeterministicForecastId,
  buildDraftForecastCreatePayload,
  buildDraftForecastUpdatePayload,
  buildDraftReleaseLinkPayload,
  buildLockedForecastCreatePayload,
  buildPreReleaseLockPatchPayload,
  FORECAST_DRAFT_EDIT_MUTATED_FIELDS,
  FORECAST_LINK_RELEASE_MUTATED_FIELDS,
  FORECAST_LOCK_MUTATED_FIELDS,
  PRE_RELEASE_FORECAST_SCHEMA_FIELDS,
  validateForecastPredictionFields,
  validatePreReleaseLockWindow,
  type ExistingForecastSnapshot,
  type ScheduledReleaseWindowSnapshot,
} from '../forecastPayloadBuilder';

const RELEASE_UTC_MS = Date.UTC(2026, 10, 6, 13, 30, 0);
const BEFORE_RELEASE_MS = Date.UTC(2026, 10, 6, 13, 25, 0);
const AFTER_RELEASE_MS = Date.UTC(2026, 10, 6, 13, 31, 0);

const SAMPLE_SCHEDULED_RELEASE: ScheduledReleaseWindowSnapshot = {
  id: 'usd-nfp__2026-10',
  indicatorId: 'usd-nfp',
  referencePeriod: '2026-10',
  scheduledReleaseUtcMs: RELEASE_UTC_MS,
  actualValue: null,
  releaseStatus: 'scheduled',
};

const SAMPLE_DRAFT_SNAPSHOT: ExistingForecastSnapshot = {
  id: 'user-1__usd-nfp__2026-10',
  ownerUid: 'user-1',
  indicatorId: 'usd-nfp',
  releaseId: null,
  referencePeriod: '2026-10',
  forecastValue: 185,
  forecastRangeLow: 165,
  forecastRangeHigh: 205,
  economicBias: 'above_consensus',
  usdDirectionPrediction: 'bullish',
  usdPairScope: 'DXY',
  confidenceNote: 'Pre-NFP labor trend.',
  lockState: 'draft',
  createdAtMs: Date.UTC(2026, 10, 5, 12, 0, 0),
  updatedAtMs: Date.UTC(2026, 10, 5, 12, 0, 0),
  lockedAtMs: null,
};

describe('forecastPayloadBuilder (Stage D1)', () => {
  describe('deterministic forecast IDs & registry/period validation', () => {
    it('builds {ownerUid}__{indicatorId}__{referencePeriod} deterministically across Monthly, Weekly, Quarterly, and Scheduled Cycle cadences', () => {
      const monthly = buildDeterministicForecastId('user-1', 'usd-nfp', '2026-10');
      const weekly = buildDeterministicForecastId('user-1', 'usd-iclaims', '2026-10-29');
      const quarterly = buildDeterministicForecastId('user-1', 'usd-gdp', '2026-Q3');
      const fomc = buildDeterministicForecastId('user-1', 'usd-fomc', '2026-11-05');

      expect(monthly).toEqual({
        ok: true,
        data: 'user-1__usd-nfp__2026-10',
      });
      expect(weekly).toEqual({
        ok: true,
        data: 'user-1__usd-iclaims__2026-10-29',
      });
      expect(quarterly).toEqual({
        ok: true,
        data: 'user-1__usd-gdp__2026-Q3',
      });
      expect(fomc).toEqual({
        ok: true,
        data: 'user-1__usd-fomc__2026-11-05',
      });
    });

    it('rejects unknown indicators, malformed UIDs, invalid periods, and oversized IDs', () => {
      const unknown = buildDeterministicForecastId('user-1', 'usd-unknown', '2026-10');
      expect(unknown.ok).toBe(false);
      if (!unknown.ok) expect(unknown.error.code).toBe('UNKNOWN_INDICATOR');

      const badUid = buildDeterministicForecastId('bad/uid', 'usd-nfp', '2026-10');
      expect(badUid.ok).toBe(false);
      if (!badUid.ok) expect(badUid.error.code).toBe('INVALID_OWNER_UID');

      const badPeriod = buildDeterministicForecastId('user-1', 'usd-nfp', '2026-Q3');
      expect(badPeriod.ok).toBe(false);
      if (!badPeriod.ok) expect(badPeriod.error.code).toBe('INVALID_REFERENCE_PERIOD');

      const longUid = 'u'.repeat(105);
      const tooLong = buildDeterministicForecastId(longUid, 'usd-nfp', '2026-10');
      expect(tooLong.ok).toBe(false);
      if (!tooLong.ok) expect(tooLong.error.code).toBe('INVALID_FORECAST_ID');
    });
  });

  describe('numeric zero preservation & prediction field validation', () => {
    it('preserves numeric 0 and normalizes -0 to +0 for point and range forecasts', () => {
      const zeroPoint = validateForecastPredictionFields({
        forecastValue: -0,
        forecastRangeLow: null,
        forecastRangeHigh: null,
        economicBias: 'inline',
        usdDirectionPrediction: 'neutral',
        usdPairScope: ' dxy ',
        confidenceNote: '   ',
      });

      expect(zeroPoint.ok).toBe(true);
      if (zeroPoint.ok) {
        expect(Object.is(zeroPoint.data.forecastValue, 0)).toBe(true);
        expect(zeroPoint.data.forecastRangeLow).toBeNull();
        expect(zeroPoint.data.forecastRangeHigh).toBeNull();
        expect(zeroPoint.data.usdPairScope).toBe('DXY');
        expect(zeroPoint.data.confidenceNote).toBeNull();
      }

      const zeroRange = validateForecastPredictionFields({
        forecastValue: null,
        forecastRangeLow: -0,
        forecastRangeHigh: 0,
        economicBias: 'inline',
        usdDirectionPrediction: 'neutral',
        usdPairScope: 'EURUSD',
      });

      expect(zeroRange.ok).toBe(true);
      if (zeroRange.ok) {
        expect(zeroRange.data.forecastValue).toBeNull();
        expect(Object.is(zeroRange.data.forecastRangeLow, 0)).toBe(true);
        expect(Object.is(zeroRange.data.forecastRangeHigh, 0)).toBe(true);
      }
    });

    it('rejects all-null predictions, half-ranges, inverted ranges, and out-of-range point forecasts', () => {
      const allNull = validateForecastPredictionFields({
        forecastValue: null,
        forecastRangeLow: null,
        forecastRangeHigh: null,
        economicBias: 'inline',
        usdDirectionPrediction: 'neutral',
        usdPairScope: 'DXY',
      });
      expect(allNull.ok).toBe(false);
      if (!allNull.ok) expect(allNull.error.code).toBe('MISSING_REQUIRED_PREDICTION');

      const halfRange = validateForecastPredictionFields({
        forecastValue: 0,
        forecastRangeLow: -0.2,
        forecastRangeHigh: null,
        economicBias: 'below_consensus',
        usdDirectionPrediction: 'bearish',
        usdPairScope: 'DXY',
      });
      expect(halfRange.ok).toBe(false);
      if (!halfRange.ok) expect(halfRange.error.code).toBe('INCOMPLETE_FORECAST_RANGE');

      const invertedRange = validateForecastPredictionFields({
        forecastValue: null,
        forecastRangeLow: 0.5,
        forecastRangeHigh: 0.2,
        economicBias: 'above_consensus',
        usdDirectionPrediction: 'bullish',
        usdPairScope: 'DXY',
      });
      expect(invertedRange.ok).toBe(false);
      if (!invertedRange.ok) expect(invertedRange.error.code).toBe('INVALID_FORECAST_RANGE');

      const outsideRange = validateForecastPredictionFields({
        forecastValue: 220,
        forecastRangeLow: 160,
        forecastRangeHigh: 200,
        economicBias: 'above_consensus',
        usdDirectionPrediction: 'bullish',
        usdPairScope: 'DXY',
      });
      expect(outsideRange.ok).toBe(false);
      if (!outsideRange.ok) expect(outsideRange.error.code).toBe('POINT_OUTSIDE_RANGE');

      const nonFinite = validateForecastPredictionFields({
        forecastValue: Number.NaN,
        economicBias: 'inline',
        usdDirectionPrediction: 'neutral',
        usdPairScope: 'DXY',
      });
      expect(nonFinite.ok).toBe(false);
      if (!nonFinite.ok) expect(nonFinite.error.code).toBe('INVALID_NUMERIC_VALUE');
    });

    it('rejects invalid economicBias, usdDirectionPrediction, usdPairScope length/emptiness, and oversized confidenceNote', () => {
      const badBias = validateForecastPredictionFields({
        forecastValue: 185,
        economicBias: 'super_hawkish' as never,
        usdDirectionPrediction: 'bullish',
        usdPairScope: 'DXY',
      });
      expect(badBias.ok).toBe(false);
      if (!badBias.ok) expect(badBias.error.code).toBe('INVALID_ECONOMIC_BIAS');

      const badDirection = validateForecastPredictionFields({
        forecastValue: 185,
        economicBias: 'above_consensus',
        usdDirectionPrediction: 'sideways' as never,
        usdPairScope: 'DXY',
      });
      expect(badDirection.ok).toBe(false);
      if (!badDirection.ok) expect(badDirection.error.code).toBe('INVALID_USD_DIRECTION');

      const emptyPair = validateForecastPredictionFields({
        forecastValue: 185,
        economicBias: 'above_consensus',
        usdDirectionPrediction: 'bullish',
        usdPairScope: '   ',
      });
      expect(emptyPair.ok).toBe(false);
      if (!emptyPair.ok) expect(emptyPair.error.code).toBe('INVALID_USD_PAIR_SCOPE');

      const longPair = validateForecastPredictionFields({
        forecastValue: 185,
        economicBias: 'above_consensus',
        usdDirectionPrediction: 'bullish',
        usdPairScope: 'DXY_'.repeat(15),
      });
      expect(longPair.ok).toBe(false);
      if (!longPair.ok) expect(longPair.error.code).toBe('INVALID_USD_PAIR_SCOPE');

      const longNote = validateForecastPredictionFields({
        forecastValue: 185,
        economicBias: 'above_consensus',
        usdDirectionPrediction: 'bullish',
        usdPairScope: 'DXY',
        confidenceNote: 'x'.repeat(1501),
      });
      expect(longNote.ok).toBe(false);
      if (!longNote.ok) expect(longNote.error.code).toBe('INVALID_CONFIDENCE_NOTE');
    });
  });

  describe('draft creation, locked creation & pre-release lock window checks', () => {
    it('builds exact 16-key draft forecast create payload', () => {
      const res = buildDraftForecastCreatePayload({
        ownerUid: 'user-1',
        indicatorId: 'usd-cpi-core',
        referencePeriod: '2026-10',
        releaseId: null,
        forecastValue: 0,
        forecastRangeLow: -0.1,
        forecastRangeHigh: 0.2,
        economicBias: 'inline',
        usdDirectionPrediction: 'neutral',
        usdPairScope: 'dxy',
        confidenceNote: 'Core services cooling slightly.',
      });

      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.data.forecastId).toBe('user-1__usd-cpi-core__2026-10');
        expect(res.data.docPath).toBe('pre_release_forecasts/user-1__usd-cpi-core__2026-10');
        expect(Object.keys(res.data.payload).sort()).toEqual(
          [...PRE_RELEASE_FORECAST_SCHEMA_FIELDS].sort(),
        );
        expect(res.data.payload.lockState).toBe('draft');
        expect(res.data.payload.lockedAt).toBeNull();
        expect(res.data.payload.forecastValue).toBe(0);
        expect(res.data.payload.createdAt).toEqual({ kind: 'server_time' });
        expect(res.data.payload.updatedAt).toEqual({ kind: 'server_time' });
      }
    });

    it('builds locked create payload strictly before scheduledReleaseUtc and rejects at/after release time', () => {
      const validLock = buildLockedForecastCreatePayload(
        {
          ownerUid: 'user-1',
          indicatorId: 'usd-nfp',
          referencePeriod: '2026-10',
          releaseId: 'usd-nfp__2026-10',
          forecastValue: 185,
          economicBias: 'above_consensus',
          usdDirectionPrediction: 'bullish',
          usdPairScope: 'DXY',
        },
        SAMPLE_SCHEDULED_RELEASE,
        BEFORE_RELEASE_MS,
      );
      expect(validLock.ok).toBe(true);
      if (validLock.ok) {
        expect(validLock.data.payload.lockState).toBe('locked');
        expect(validLock.data.payload.lockedAt).toEqual({ kind: 'server_time' });
      }

      const atBoundary = buildLockedForecastCreatePayload(
        {
          ownerUid: 'user-1',
          indicatorId: 'usd-nfp',
          referencePeriod: '2026-10',
          releaseId: 'usd-nfp__2026-10',
          forecastValue: 185,
          economicBias: 'above_consensus',
          usdDirectionPrediction: 'bullish',
          usdPairScope: 'DXY',
        },
        SAMPLE_SCHEDULED_RELEASE,
        RELEASE_UTC_MS,
      );
      expect(atBoundary.ok).toBe(false);
      if (!atBoundary.ok) expect(atBoundary.error.code).toBe('LOCK_WINDOW_CLOSED');

      const postRelease = validatePreReleaseLockWindow(
        {
          indicatorId: 'usd-nfp',
          referencePeriod: '2026-10',
          releaseId: 'usd-nfp__2026-10',
        },
        { ...SAMPLE_SCHEDULED_RELEASE, releaseStatus: 'released', actualValue: 192 },
        BEFORE_RELEASE_MS,
      );
      expect(postRelease.ok).toBe(false);
      if (!postRelease.ok) expect(postRelease.error.code).toBe('RELEASE_NOT_SCHEDULED');
    });

    it('enforces indicator/period match between forecast and linked release', () => {
      const mismatchPeriod = validatePreReleaseLockWindow(
        {
          indicatorId: 'usd-nfp',
          referencePeriod: '2026-11',
          releaseId: 'usd-nfp__2026-10',
        },
        SAMPLE_SCHEDULED_RELEASE,
        BEFORE_RELEASE_MS,
      );
      expect(mismatchPeriod.ok).toBe(false);
      if (!mismatchPeriod.ok) expect(mismatchPeriod.error.code).toBe('RELEASE_PERIOD_MISMATCH');

      const mismatchInd = validatePreReleaseLockWindow(
        {
          indicatorId: 'usd-cpi-core',
          referencePeriod: '2026-10',
          releaseId: 'usd-nfp__2026-10',
        },
        SAMPLE_SCHEDULED_RELEASE,
        BEFORE_RELEASE_MS,
      );
      expect(mismatchInd.ok).toBe(false);
      if (!mismatchInd.ok) expect(mismatchInd.error.code).toBe('RELEASE_INDICATOR_MISMATCH');

      const scheduledWithActual = validatePreReleaseLockWindow(
        {
          indicatorId: 'usd-nfp',
          referencePeriod: '2026-10',
          releaseId: 'usd-nfp__2026-10',
        },
        { ...SAMPLE_SCHEDULED_RELEASE, releaseStatus: 'scheduled', actualValue: 0 },
        BEFORE_RELEASE_MS,
      );
      expect(scheduledWithActual.ok).toBe(false);
      if (!scheduledWithActual.ok) {
        expect(scheduledWithActual.error.code).toBe('RELEASE_ALREADY_HAS_ACTUAL');
      }

      const mismatchedSnapshotId = validatePreReleaseLockWindow(
        {
          indicatorId: 'usd-nfp',
          referencePeriod: '2026-10',
          releaseId: 'usd-nfp__2026-10',
        },
        { ...SAMPLE_SCHEDULED_RELEASE, id: 'usd-nfp__2026-11' },
        BEFORE_RELEASE_MS,
      );
      expect(mismatchedSnapshotId.ok).toBe(false);
      if (!mismatchedSnapshotId.ok) {
        expect(mismatchedSnapshotId.error.code).toBe('INVALID_RELEASE_ID');
      }
    });

    it('rejects draft create when linkedReleaseSnapshot mismatches releaseId, indicatorId, or referencePeriod', () => {
      const badInd = buildDraftForecastCreatePayload(
        {
          ownerUid: 'user-1',
          indicatorId: 'usd-cpi-core',
          referencePeriod: '2026-10',
          releaseId: 'usd-nfp__2026-10',
          forecastValue: 0.2,
          economicBias: 'inline',
          usdDirectionPrediction: 'neutral',
          usdPairScope: 'DXY',
        },
        SAMPLE_SCHEDULED_RELEASE,
      );
      expect(badInd.ok).toBe(false);
      if (!badInd.ok) expect(badInd.error.code).toBe('RELEASE_INDICATOR_MISMATCH');

      const badPeriod = buildDraftForecastCreatePayload(
        {
          ownerUid: 'user-1',
          indicatorId: 'usd-nfp',
          referencePeriod: '2026-11',
          releaseId: 'usd-nfp__2026-10',
          forecastValue: 185,
          economicBias: 'inline',
          usdDirectionPrediction: 'neutral',
          usdPairScope: 'DXY',
        },
        SAMPLE_SCHEDULED_RELEASE,
      );
      expect(badPeriod.ok).toBe(false);
      if (!badPeriod.ok) expect(badPeriod.error.code).toBe('RELEASE_PERIOD_MISMATCH');

      const badId = buildDraftForecastCreatePayload(
        {
          ownerUid: 'user-1',
          indicatorId: 'usd-nfp',
          referencePeriod: '2026-10',
          releaseId: 'usd-nfp__2026-11',
          forecastValue: 185,
          economicBias: 'inline',
          usdDirectionPrediction: 'neutral',
          usdPairScope: 'DXY',
        },
        SAMPLE_SCHEDULED_RELEASE,
      );
      expect(badId.ok).toBe(false);
      if (!badId.ok) expect(badId.error.code).toBe('INVALID_RELEASE_ID');
    });
  });

  describe('disjoint update patch builders (edit, link, lock)', () => {
    it('produces exact 8-key draft edit patch and rejects immutable mutations or locked forecasts', () => {
      const editRes = buildDraftForecastUpdatePayload(SAMPLE_DRAFT_SNAPSHOT, {
        forecastValue: 0,
        forecastRangeLow: null,
        forecastRangeHigh: null,
        usdPairScope: 'usdjpy',
      });
      expect(editRes.ok).toBe(true);
      if (editRes.ok) {
        expect(Object.keys(editRes.data.patch).sort()).toEqual(
          [...FORECAST_DRAFT_EDIT_MUTATED_FIELDS].sort(),
        );
        expect(editRes.data.patch.forecastValue).toBe(0);
        expect(editRes.data.patch.usdPairScope).toBe('USDJPY');
      }

      const relinkAttempt = buildDraftForecastUpdatePayload(SAMPLE_DRAFT_SNAPSHOT, {
        releaseId: 'usd-nfp__2026-10',
      });
      expect(relinkAttempt.ok).toBe(false);
      if (!relinkAttempt.ok) expect(relinkAttempt.error.code).toBe('RELEASE_LINK_IMMUTABLE');

      const lockViaEdit = buildDraftForecastUpdatePayload(SAMPLE_DRAFT_SNAPSHOT, {
        lockState: 'locked',
      });
      expect(lockViaEdit.ok).toBe(false);
      if (!lockViaEdit.ok) expect(lockViaEdit.error.code).toBe('IMMUTABLE_FIELD_MUTATION');

      const lockedAttempt = buildDraftForecastUpdatePayload(
        {
          ...SAMPLE_DRAFT_SNAPSHOT,
          lockState: 'locked',
          releaseId: 'usd-nfp__2026-10',
          lockedAtMs: BEFORE_RELEASE_MS,
        },
        { forecastValue: 200 },
      );
      expect(lockedAttempt.ok).toBe(false);
      if (!lockedAttempt.ok) expect(lockedAttempt.error.code).toBe('ALREADY_LOCKED');

      const mutateOwner = buildDraftForecastUpdatePayload(SAMPLE_DRAFT_SNAPSHOT, {
        ownerUid: 'user-2',
      });
      expect(mutateOwner.ok).toBe(false);
      if (!mutateOwner.ok) expect(mutateOwner.error.code).toBe('IMMUTABLE_FIELD_MUTATION');

      const mutateIndicator = buildDraftForecastUpdatePayload(SAMPLE_DRAFT_SNAPSHOT, {
        indicatorId: 'usd-cpi-core',
      });
      expect(mutateIndicator.ok).toBe(false);
      if (!mutateIndicator.ok) expect(mutateIndicator.error.code).toBe('IMMUTABLE_FIELD_MUTATION');

      const mutatePeriod = buildDraftForecastUpdatePayload(SAMPLE_DRAFT_SNAPSHOT, {
        referencePeriod: '2026-11',
      });
      expect(mutatePeriod.ok).toBe(false);
      if (!mutatePeriod.ok) expect(mutatePeriod.error.code).toBe('IMMUTABLE_FIELD_MUTATION');

      const invalidPartialRange = buildDraftForecastUpdatePayload(SAMPLE_DRAFT_SNAPSHOT, {
        forecastRangeLow: 250,
      });
      expect(invalidPartialRange.ok).toBe(false);
      if (!invalidPartialRange.ok) {
        expect(invalidPartialRange.error.code).toBe('INVALID_FORECAST_RANGE');
      }
    });

    it('produces exact 2-key one-time release link patch and rejects re-linking already linked drafts', () => {
      const linkRes = buildDraftReleaseLinkPayload(
        SAMPLE_DRAFT_SNAPSHOT,
        SAMPLE_SCHEDULED_RELEASE,
        BEFORE_RELEASE_MS,
      );
      expect(linkRes.ok).toBe(true);
      if (linkRes.ok) {
        expect(Object.keys(linkRes.data.patch).sort()).toEqual(
          [...FORECAST_LINK_RELEASE_MUTATED_FIELDS].sort(),
        );
        expect(linkRes.data.patch.releaseId).toBe('usd-nfp__2026-10');
      }

      const alreadyLinked = buildDraftReleaseLinkPayload(
        { ...SAMPLE_DRAFT_SNAPSHOT, releaseId: 'usd-nfp__2026-10' },
        SAMPLE_SCHEDULED_RELEASE,
        BEFORE_RELEASE_MS,
      );
      expect(alreadyLinked.ok).toBe(false);
      if (!alreadyLinked.ok) expect(alreadyLinked.error.code).toBe('RELEASE_LINK_IMMUTABLE');
    });

    it('produces exact 3-key lock patch when draft is linked and pre-release window is open', () => {
      const linkedDraft: ExistingForecastSnapshot = {
        ...SAMPLE_DRAFT_SNAPSHOT,
        releaseId: 'usd-nfp__2026-10',
      };

      const lockRes = buildPreReleaseLockPatchPayload(
        linkedDraft,
        SAMPLE_SCHEDULED_RELEASE,
        BEFORE_RELEASE_MS,
      );
      expect(lockRes.ok).toBe(true);
      if (lockRes.ok) {
        expect(Object.keys(lockRes.data.patch).sort()).toEqual(
          [...FORECAST_LOCK_MUTATED_FIELDS].sort(),
        );
        expect(lockRes.data.patch.lockState).toBe('locked');
        expect(lockRes.data.patch.lockedAt).toEqual({ kind: 'server_time' });
      }

      const unlinkedLock = buildPreReleaseLockPatchPayload(
        SAMPLE_DRAFT_SNAPSHOT,
        SAMPLE_SCHEDULED_RELEASE,
        BEFORE_RELEASE_MS,
      );
      expect(unlinkedLock.ok).toBe(false);
      if (!unlinkedLock.ok) expect(unlinkedLock.error.code).toBe('INVALID_RELEASE_ID');

      const expiredLock = buildPreReleaseLockPatchPayload(
        linkedDraft,
        SAMPLE_SCHEDULED_RELEASE,
        AFTER_RELEASE_MS,
      );
      expect(expiredLock.ok).toBe(false);
      if (!expiredLock.ok) expect(expiredLock.error.code).toBe('LOCK_WINDOW_CLOSED');
    });
  });
});
