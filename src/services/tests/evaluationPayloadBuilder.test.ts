import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ACCURACY_SUMMARY_SCHEMA_FIELDS,
  ACCURACY_SUMMARY_UPDATE_MUTATED_FIELDS,
  buildAccuracySummaryBatchPayloads,
  buildAccuracySummaryCreatePayloadFromBucket,
  buildAccuracySummaryUpdatePayload,
  buildEvaluationRecordCreatePayload,
  buildMarketSnapshotBackfillPayload,
  buildMarketSnapshotCreatePayload,
  buildMarketSnapshotId,
  EVALUATION_RECORD_SCHEMA_FIELDS,
  MARKET_SNAPSHOT_SCHEMA_FIELDS,
  PERSONAL_ACCURACY_SUMMARIES_COLLECTION,
  PERSONAL_EVALUATIONS_COLLECTION,
  PERSONAL_MARKET_SNAPSHOTS_COLLECTION,
  SHARED_MARKET_SNAPSHOTS_COLLECTION,
  VERIFIED_ACCURACY_SUMMARIES_COLLECTION,
  VERIFIED_OUTCOMES_COLLECTION,
  type EvaluationForecastInput,
  type EvaluationReleaseInput,
  type EvaluationSnapshotInput,
  type ExistingMarketSnapshotState,
} from '../evaluationPayloadBuilder';
import type { EvaluableRecordInput } from '../forecastScoringEngine';

const RELEASE_UTC_MS = Date.UTC(2026, 10, 6, 13, 30, 0); // 2026-11-06T13:30:00Z

function makeLockedForecast(
  overrides: Partial<EvaluationForecastInput> = {},
): EvaluationForecastInput {
  return {
    id: 'researcher_a__usd-nfp__2026-11',
    ownerUid: 'researcher_a',
    indicatorId: 'usd-nfp',
    releaseId: 'usd-nfp__2026-11',
    referencePeriod: '2026-11',
    forecastValue: 205,
    forecastRangeLow: 185,
    forecastRangeHigh: 225,
    usdDirectionPrediction: 'bullish',
    lockState: 'locked',
    ...overrides,
  };
}

function makePublishedRelease(
  overrides: Partial<EvaluationReleaseInput> = {},
): EvaluationReleaseInput {
  return {
    id: 'usd-nfp__2026-11',
    indicatorId: 'usd-nfp',
    referencePeriod: '2026-11',
    releaseStatus: 'released',
    actualValue: 215,
    revisionNumber: 0,
    scheduledReleaseUtcMs: RELEASE_UTC_MS,
    sourcePublishedUtcMs: RELEASE_UTC_MS,
    ...overrides,
  };
}

function makeSharedSnapshot(
  overrides: Partial<EvaluationSnapshotInput> = {},
): EvaluationSnapshotInput {
  return {
    id: 'usd-nfp__2026-11__DXY',
    ownerUid: null,
    releaseId: 'usd-nfp__2026-11',
    indicatorId: 'usd-nfp',
    pairSymbol: 'DXY',
    verificationStatus: 'admin_verified',
    releaseTimestampUtcMs: RELEASE_UTC_MS,
    priceAtRelease: 104.0,
    priceAt15m: 104.52,
    priceAt30m: 104.6,
    priceAt1h: 104.4,
    priceAt4h: 104.8,
    ...overrides,
  };
}

function makePersonalSnapshot(
  overrides: Partial<EvaluationSnapshotInput> = {},
): EvaluationSnapshotInput {
  return {
    id: 'researcher_a__usd-nfp__2026-11__EURUSD',
    ownerUid: 'researcher_a',
    releaseId: 'usd-nfp__2026-11',
    indicatorId: 'usd-nfp',
    pairSymbol: 'EURUSD',
    verificationStatus: 'personal_unverified',
    releaseTimestampUtcMs: RELEASE_UTC_MS,
    priceAtRelease: 1.08,
    priceAt15m: 1.0746,
    priceAt30m: 1.074,
    priceAt1h: null,
    priceAt4h: null,
    ...overrides,
  };
}

describe('evaluationPayloadBuilder (Step E1-A)', () => {
  it('remains pure TypeScript with zero Firebase or Firestore imports', () => {
    const source = fs.readFileSync(
      path.resolve(process.cwd(), 'src/services/evaluationPayloadBuilder.ts'),
      'utf8',
    );
    expect(source).not.toMatch(/from\s+['"]firebase\//);
    expect(source).not.toMatch(/from\s+['"]\.\.\/lib\/firebase['"]/);
    expect(source).not.toMatch(/Date\.now\(/);
  });

  describe('1. Snapshot payload builders (shared & personal)', () => {
    it('builds valid shared_market_snapshots create payloads with exact 17 schema keys', () => {
      const res = buildMarketSnapshotCreatePayload(
        {
          target: 'shared',
          ownerUid: null,
          releaseId: 'usd-nfp__2026-11',
          indicatorId: 'usd-nfp',
          pairSymbol: 'dxy',
          sourceName: 'Official Market Feed',
          sourceUrl: 'https://example.org/dxy/2026-11',
          releaseTimestampUtcMs: RELEASE_UTC_MS,
          priceAtRelease: 104.25,
          priceAt15m: 104.62,
          priceAt30m: null,
          priceAt1h: null,
          priceAt4h: null,
        },
        {
          id: 'usd-nfp__2026-11',
          indicatorId: 'usd-nfp',
          scheduledReleaseUtcMs: RELEASE_UTC_MS,
        },
      );

      expect(res.ok).toBe(true);
      if (!res.ok) return;

      expect(res.data.collection).toBe(SHARED_MARKET_SNAPSHOTS_COLLECTION);
      expect(res.data.snapshotId).toBe('usd-nfp__2026-11__DXY');
      expect(res.data.docPath).toBe(
        'shared_market_snapshots/usd-nfp__2026-11__DXY',
      );
      expect(Object.keys(res.data.payload).sort()).toEqual(
        [...MARKET_SNAPSHOT_SCHEMA_FIELDS].sort(),
      );
      expect(res.data.payload.ownerUid).toBeNull();
      expect(res.data.payload.verificationStatus).toBe('admin_verified');
      expect(res.data.payload.pairSymbol).toBe('DXY');
      expect(res.data.payload.priceAtRelease).toBe(104.25);
      expect(res.data.payload.priceAt30m).toBeNull();
      expect(res.data.payload.collectedUtc).toEqual({ kind: 'server_time' });
      expect(res.data.payload.createdAt).toEqual({ kind: 'server_time' });
      expect(res.data.payload.updatedAt).toEqual({ kind: 'server_time' });
    });

    it('builds valid personal_market_snapshots create payloads with owner isolation', () => {
      const res = buildMarketSnapshotCreatePayload({
        target: 'personal',
        ownerUid: 'researcher_a',
        releaseId: 'usd-nfp__2026-11',
        indicatorId: 'usd-nfp',
        pairSymbol: 'EURUSD',
        sourceName: 'Broker Terminal Log',
        sourceUrl: 'https://example.org/eurusd',
        releaseTimestampUtcMs: RELEASE_UTC_MS,
        priceAtRelease: 1.0812,
        priceAt15m: null,
        priceAt30m: null,
        priceAt1h: null,
        priceAt4h: null,
      });

      expect(res.ok).toBe(true);
      if (!res.ok) return;

      expect(res.data.collection).toBe(PERSONAL_MARKET_SNAPSHOTS_COLLECTION);
      expect(res.data.snapshotId).toBe(
        'researcher_a__usd-nfp__2026-11__EURUSD',
      );
      expect(res.data.payload.ownerUid).toBe('researcher_a');
      expect(res.data.payload.verificationStatus).toBe('personal_unverified');
    });

    it('rejects zero prices, negative prices, non-HTTPS URLs, wrong tiers/ownership, and >128-char snapshot IDs', () => {
      const zeroPrice = buildMarketSnapshotCreatePayload({
        target: 'shared',
        ownerUid: null,
        releaseId: 'usd-nfp__2026-11',
        indicatorId: 'usd-nfp',
        pairSymbol: 'DXY',
        sourceName: 'Feed',
        sourceUrl: 'https://example.org/dxy',
        releaseTimestampUtcMs: RELEASE_UTC_MS,
        priceAtRelease: 0,
      });
      expect(zeroPrice.ok).toBe(false);
      if (!zeroPrice.ok) expect(zeroPrice.error.code).toBe('INVALID_PRICE');

      const negPrice = buildMarketSnapshotCreatePayload({
        target: 'personal',
        ownerUid: 'researcher_a',
        releaseId: 'usd-nfp__2026-11',
        indicatorId: 'usd-nfp',
        pairSymbol: 'DXY',
        sourceName: 'Feed',
        sourceUrl: 'https://example.org/dxy',
        releaseTimestampUtcMs: RELEASE_UTC_MS,
        priceAtRelease: 104.1,
        priceAt15m: -1,
      });
      expect(negPrice.ok).toBe(false);
      if (!negPrice.ok) expect(negPrice.error.code).toBe('INVALID_PRICE');

      const httpUrl = buildMarketSnapshotCreatePayload({
        target: 'shared',
        releaseId: 'usd-nfp__2026-11',
        indicatorId: 'usd-nfp',
        pairSymbol: 'DXY',
        sourceName: 'Feed',
        sourceUrl: 'http://example.org/insecure',
        releaseTimestampUtcMs: RELEASE_UTC_MS,
        priceAtRelease: 104.1,
      });
      expect(httpUrl.ok).toBe(false);
      if (!httpUrl.ok) expect(httpUrl.error.code).toBe('INVALID_HTTPS_URL');

      const sharedWithOwner = buildMarketSnapshotCreatePayload({
        target: 'shared',
        ownerUid: 'someone',
        releaseId: 'usd-nfp__2026-11',
        indicatorId: 'usd-nfp',
        pairSymbol: 'DXY',
        sourceName: 'Feed',
        sourceUrl: 'https://example.org/dxy',
        releaseTimestampUtcMs: RELEASE_UTC_MS,
        priceAtRelease: 104.1,
      });
      expect(sharedWithOwner.ok).toBe(false);
      if (!sharedWithOwner.ok)
        expect(sharedWithOwner.error.code).toBe('INVALID_OWNER_UID');

      const personalClaimingAdminTier = buildMarketSnapshotCreatePayload({
        target: 'personal',
        ownerUid: 'researcher_a',
        verificationStatus: 'admin_verified',
        releaseId: 'usd-nfp__2026-11',
        indicatorId: 'usd-nfp',
        pairSymbol: 'DXY',
        sourceName: 'Feed',
        sourceUrl: 'https://example.org/dxy',
        releaseTimestampUtcMs: RELEASE_UTC_MS,
        priceAtRelease: 104.1,
      });
      expect(personalClaimingAdminTier.ok).toBe(false);
      if (!personalClaimingAdminTier.ok)
        expect(personalClaimingAdminTier.error.code).toBe(
          'INVALID_VERIFICATION_TIER',
        );

      const tooLongId = buildMarketSnapshotId({
        target: 'personal',
        ownerUid: 'u'.repeat(110),
        releaseId: 'usd-nfp__2026-11',
        pairSymbol: 'EURUSD',
      });
      expect(tooLongId.ok).toBe(false);
      if (!tooLongId.ok)
        expect(tooLongId.error.code).toBe('INVALID_SNAPSHOT_ID');
    });

    it('enforces null-only horizon backfills while preserving existing non-null prices', () => {
      const existing: ExistingMarketSnapshotState = {
        id: 'usd-nfp__2026-11__DXY',
        ownerUid: null,
        releaseId: 'usd-nfp__2026-11',
        indicatorId: 'usd-nfp',
        pairSymbol: 'DXY',
        verificationStatus: 'admin_verified',
        sourceName: 'Official Market Feed',
        sourceUrl: 'https://example.org/dxy',
        releaseTimestampUtcMs: RELEASE_UTC_MS,
        priceAtRelease: 104.2,
        priceAt15m: 104.5,
        priceAt30m: null,
        priceAt1h: null,
        priceAt4h: null,
      };

      const validBackfill = buildMarketSnapshotBackfillPayload(existing, {
        priceAtRelease: 104.2, // unchanged non-null is preserved safely
        priceAt30m: 104.65,
        priceAt1h: 104.55,
      });
      expect(validBackfill.ok).toBe(true);
      if (!validBackfill.ok) return;

      expect(validBackfill.data.backfilledPriceFields).toEqual([
        'priceAt30m',
        'priceAt1h',
      ]);
      expect(validBackfill.data.patch).toEqual({
        priceAt30m: 104.65,
        priceAt1h: 104.55,
        updatedAt: { kind: 'server_time' },
      });
      expect(validBackfill.data.preservedPrices).toEqual({
        priceAtRelease: 104.2,
        priceAt15m: 104.5,
        priceAt30m: 104.65,
        priceAt1h: 104.55,
        priceAt4h: null,
      });

      const overwriteAttempt = buildMarketSnapshotBackfillPayload(existing, {
        priceAt15m: 105.0,
      });
      expect(overwriteAttempt.ok).toBe(false);
      if (!overwriteAttempt.ok)
        expect(overwriteAttempt.error.code).toBe('IMMUTABLE_SNAPSHOT_PRICE');

      const revertToNullAttempt = buildMarketSnapshotBackfillPayload(existing, {
        priceAt15m: null,
      });
      expect(revertToNullAttempt.ok).toBe(false);
      if (!revertToNullAttempt.ok)
        expect(revertToNullAttempt.error.code).toBe('IMMUTABLE_SNAPSHOT_PRICE');

      const zeroBackfill = buildMarketSnapshotBackfillPayload(existing, {
        priceAt30m: 0,
      });
      expect(zeroBackfill.ok).toBe(false);
      if (!zeroBackfill.ok)
        expect(zeroBackfill.error.code).toBe('INVALID_PRICE');

      const noopBackfill = buildMarketSnapshotBackfillPayload(existing, {
        priceAt15m: 104.5,
      });
      expect(noopBackfill.ok).toBe(false);
      if (!noopBackfill.ok)
        expect(noopBackfill.error.code).toBe('NO_BACKFILL_CHANGES');

      const mutateTierAttempt = buildMarketSnapshotBackfillPayload(existing, {
        verificationStatus: 'personal_unverified',
        priceAt30m: 104.7,
      });
      expect(mutateTierAttempt.ok).toBe(false);
      if (!mutateTierAttempt.ok)
        expect(mutateTierAttempt.error.code).toBe('IMMUTABLE_FIELD_MUTATION');
    });
  });

  describe('2. Evaluation payload builders (personal_evaluations & verified_outcomes)', () => {
    it('builds valid personal_evaluations and verified_outcomes payloads across 15m/30m/1h/4h horizons and revisions', () => {
      const horizons = ['15m', '30m', '1h', '4h'] as const;
      for (const horizon of horizons) {
        const res = buildEvaluationRecordCreatePayload({
          mode: 'admin_verified',
          evaluatorUid: 'admin_1',
          horizon,
          forecast: makeLockedForecast(),
          release: makePublishedRelease({ revisionNumber: 1 }),
          snapshot: makeSharedSnapshot(),
          evaluationAsOfUtcMs: RELEASE_UTC_MS + 5 * 60 * 60 * 1000,
        });

        expect(res.ok).toBe(true);
        if (!res.ok) return;

        expect(res.data.collection).toBe(VERIFIED_OUTCOMES_COLLECTION);
        expect(res.data.evaluationId).toBe(
          `researcher_a__usd-nfp__2026-11__rev1__${horizon}`,
        );
        expect(Object.keys(res.data.payload).sort()).toEqual(
          [...EVALUATION_RECORD_SCHEMA_FIELDS].sort(),
        );
        expect(res.data.payload.verificationTier).toBe('admin_verified');
        expect(res.data.payload.evaluationSource).toBe('admin_audit');
        expect(res.data.payload.snapshotSource).toBe('shared');
        expect(res.data.payload.economicOutcome).toBe('correct');
        expect(res.data.payload.economicErrorAmount).toBe(10);
        expect(res.data.payload.usdReactionOutcome).toBe('correct');
        expect(res.data.payload.usdHorizonChangePct).toBeGreaterThan(0);
        expect(res.data.overallStatus).toBe('fully_scored');
      }

      // Personal evaluation using owned personal snapshot on inverse pair EURUSD
      const personalRes = buildEvaluationRecordCreatePayload({
        mode: 'personal',
        evaluatorUid: 'researcher_a',
        horizon: '15m',
        forecast: makeLockedForecast(),
        release: makePublishedRelease({ revisionNumber: 0 }),
        snapshot: makePersonalSnapshot(),
        evaluationAsOfUtcMs: RELEASE_UTC_MS + 30 * 60 * 1000,
      });

      expect(personalRes.ok).toBe(true);
      if (!personalRes.ok) return;

      expect(personalRes.data.collection).toBe(PERSONAL_EVALUATIONS_COLLECTION);
      expect(personalRes.data.evaluationId).toBe(
        'researcher_a__usd-nfp__2026-11__rev0__15m',
      );
      expect(personalRes.data.payload.verificationTier).toBe(
        'personal_unverified',
      );
      expect(personalRes.data.payload.evaluationSource).toBe('client_browser');
      expect(personalRes.data.payload.snapshotSource).toBe('personal');
      // EURUSD dropped (-0.50%), which is bullish USD
      expect(personalRes.data.payload.usdHorizonChangePct).toBeLessThan(0);
      expect(personalRes.data.payload.usdReactionOutcome).toBe('correct');
    });

    it('enforces locked forecasts, release/snapshot compatibility, shared-only verified outcomes, and <=128 char IDs', () => {
      const draftAttempt = buildEvaluationRecordCreatePayload({
        mode: 'personal',
        evaluatorUid: 'researcher_a',
        horizon: '15m',
        forecast: makeLockedForecast({ lockState: 'draft' }),
        release: makePublishedRelease(),
        snapshot: makeSharedSnapshot(),
        evaluationAsOfUtcMs: RELEASE_UTC_MS + 60 * 60 * 1000,
      });
      expect(draftAttempt.ok).toBe(false);
      if (!draftAttempt.ok)
        expect(draftAttempt.error.code).toBe('FORECAST_NOT_LOCKED');

      const personalSnapInVerified = buildEvaluationRecordCreatePayload({
        mode: 'admin_verified',
        evaluatorUid: 'admin_1',
        horizon: '15m',
        forecast: makeLockedForecast(),
        release: makePublishedRelease(),
        snapshot: makePersonalSnapshot(),
        evaluationAsOfUtcMs: RELEASE_UTC_MS + 60 * 60 * 1000,
      });
      expect(personalSnapInVerified.ok).toBe(false);
      if (!personalSnapInVerified.ok)
        expect(personalSnapInVerified.error.code).toBe(
          'PERSONAL_SNAPSHOT_FORBIDDEN',
        );

      const wrongReleasePeriod = buildEvaluationRecordCreatePayload({
        mode: 'personal',
        evaluatorUid: 'researcher_a',
        horizon: '15m',
        forecast: makeLockedForecast(),
        release: makePublishedRelease({ referencePeriod: '2026-12' }),
        snapshot: makeSharedSnapshot(),
        evaluationAsOfUtcMs: RELEASE_UTC_MS + 60 * 60 * 1000,
      });
      expect(wrongReleasePeriod.ok).toBe(false);
      if (!wrongReleasePeriod.ok)
        expect(wrongReleasePeriod.error.code).toBe(
          'FORECAST_RELEASE_MISMATCH',
        );

      const otherUsersPersonalEval = buildEvaluationRecordCreatePayload({
        mode: 'personal',
        evaluatorUid: 'researcher_b',
        horizon: '15m',
        forecast: makeLockedForecast(),
        release: makePublishedRelease(),
        snapshot: makeSharedSnapshot(),
        evaluationAsOfUtcMs: RELEASE_UTC_MS + 60 * 60 * 1000,
      });
      expect(otherUsersPersonalEval.ok).toBe(false);
      if (!otherUsersPersonalEval.ok)
        expect(otherUsersPersonalEval.error.code).toBe(
          'FORECAST_OWNERSHIP_MISMATCH',
        );

      const longForecastIdRes = buildEvaluationRecordCreatePayload({
        mode: 'personal',
        evaluatorUid: 'researcher_a',
        horizon: '15m',
        forecast: makeLockedForecast({ id: 'f'.repeat(120) }),
        release: makePublishedRelease(),
        snapshot: makeSharedSnapshot(),
        evaluationAsOfUtcMs: RELEASE_UTC_MS + 60 * 60 * 1000,
      });
      expect(longForecastIdRes.ok).toBe(false);
      if (!longForecastIdRes.ok)
        expect(longForecastIdRes.error.code).toBe('INVALID_EVALUATION_ID');
    });

    it('never persists correct/incorrect economicOutcome when forecastValue is null (range-only forecast)', () => {
      const rangeOnlyRes = buildEvaluationRecordCreatePayload({
        mode: 'admin_verified',
        evaluatorUid: 'admin_1',
        horizon: '15m',
        forecast: makeLockedForecast({
          forecastValue: null,
          forecastRangeLow: 190,
          forecastRangeHigh: 230,
        }),
        release: makePublishedRelease({ actualValue: 215 }),
        snapshot: makeSharedSnapshot(),
        evaluationAsOfUtcMs: RELEASE_UTC_MS + 30 * 60 * 1000,
      });

      expect(rangeOnlyRes.ok).toBe(true);
      if (!rangeOnlyRes.ok) return;

      // Engine scores range mathematically as correct, but firestore.rules requires non-null forecastValue
      expect(rangeOnlyRes.data.economicScore.outcome).toBe('correct');
      expect(
        rangeOnlyRes.data.economicScore.firestoreRulesPersistableAsScored,
      ).toBe(false);
      expect(rangeOnlyRes.data.economicScoringDowngradedToInconclusive).toBe(
        true,
      );
      expect(rangeOnlyRes.data.payload.economicOutcome).toBe('inconclusive');
      expect(rangeOnlyRes.data.payload.economicErrorAmount).toBeNull();
      expect(rangeOnlyRes.data.payload.usdReactionOutcome).toBe('correct');
      expect(rangeOnlyRes.data.overallStatus).toBe('mixed_inconclusive');
    });

    it('preserves numeric zero for economic values and neutral zero-pct market reactions', () => {
      const zeroRes = buildEvaluationRecordCreatePayload({
        mode: 'personal',
        evaluatorUid: 'researcher_a',
        horizon: '15m',
        forecast: makeLockedForecast({
          indicatorId: 'usd-cpi-headline',
          releaseId: 'usd-cpi-headline__2026-11',
          forecastValue: -0,
          forecastRangeLow: -0.1,
          forecastRangeHigh: 0.1,
          usdDirectionPrediction: 'neutral',
        }),
        release: makePublishedRelease({
          id: 'usd-cpi-headline__2026-11',
          indicatorId: 'usd-cpi-headline',
          actualValue: 0,
        }),
        snapshot: makeSharedSnapshot({
          id: 'usd-cpi-headline__2026-11__DXY',
          releaseId: 'usd-cpi-headline__2026-11',
          indicatorId: 'usd-cpi-headline',
          priceAtRelease: 104.5,
          priceAt15m: 104.5,
        }),
        evaluationAsOfUtcMs: RELEASE_UTC_MS + 20 * 60 * 1000,
      });

      expect(zeroRes.ok).toBe(true);
      if (!zeroRes.ok) return;

      expect(zeroRes.data.payload.economicOutcome).toBe('correct');
      expect(Object.is(zeroRes.data.payload.economicErrorAmount, 0)).toBe(
        true,
      );
      expect(zeroRes.data.payload.usdReactionOutcome).toBe('correct');
      expect(Object.is(zeroRes.data.payload.usdHorizonChangePct, 0)).toBe(
        true,
      );
      expect(zeroRes.data.overallStatus).toBe('fully_scored');
    });

    it('distinguishes pending before horizon elapses, partial_pending, and inconclusive missing data', () => {
      // Scheduled release & before 1h horizon -> both pending
      const bothPending = buildEvaluationRecordCreatePayload({
        mode: 'personal',
        evaluatorUid: 'researcher_a',
        horizon: '1h',
        forecast: makeLockedForecast(),
        release: makePublishedRelease({
          releaseStatus: 'scheduled',
          actualValue: null,
        }),
        snapshot: null,
        evaluationAsOfUtcMs: RELEASE_UTC_MS + 20 * 60 * 1000,
      });
      expect(bothPending.ok).toBe(true);
      if (bothPending.ok) {
        expect(bothPending.data.payload.economicOutcome).toBe('pending');
        expect(bothPending.data.payload.usdReactionOutcome).toBe('pending');
        expect(bothPending.data.overallStatus).toBe('pending');
        expect(bothPending.data.hasPendingDimension).toBe(true);
      }

      // Published actual but 4h horizon has not elapsed yet -> partial_pending
      const partialPending = buildEvaluationRecordCreatePayload({
        mode: 'admin_verified',
        evaluatorUid: 'admin_1',
        horizon: '4h',
        forecast: makeLockedForecast(),
        release: makePublishedRelease({ actualValue: 215 }),
        snapshot: makeSharedSnapshot(),
        evaluationAsOfUtcMs: RELEASE_UTC_MS + 2 * 60 * 60 * 1000,
      });
      expect(partialPending.ok).toBe(true);
      if (partialPending.ok) {
        expect(partialPending.data.payload.economicOutcome).toBe('correct');
        expect(partialPending.data.payload.usdReactionOutcome).toBe('pending');
        expect(partialPending.data.overallStatus).toBe('partial_pending');
      }

      // Elapsed 1h but release missing and snapshot 1h price null -> inconclusive
      const bothInconclusive = buildEvaluationRecordCreatePayload({
        mode: 'personal',
        evaluatorUid: 'researcher_a',
        horizon: '1h',
        forecast: makeLockedForecast(),
        release: makePublishedRelease({
          releaseStatus: 'missing',
          actualValue: null,
        }),
        snapshot: makePersonalSnapshot({ priceAt1h: null }),
        evaluationAsOfUtcMs: RELEASE_UTC_MS + 3 * 60 * 60 * 1000,
      });
      expect(bothInconclusive.ok).toBe(true);
      if (bothInconclusive.ok) {
        expect(bothInconclusive.data.payload.economicOutcome).toBe(
          'inconclusive',
        );
        expect(bothInconclusive.data.payload.usdReactionOutcome).toBe(
          'inconclusive',
        );
        expect(bothInconclusive.data.overallStatus).toBe('inconclusive');
        expect(bothInconclusive.data.payload.economicErrorAmount).toBeNull();
        expect(bothInconclusive.data.payload.usdHorizonChangePct).toBeNull();
      }
    });

    it('rejects invalid scoring parameters cleanly and floors backdated snapshot release timestamps to the official release timestamp', () => {
      const negTolerance = buildEvaluationRecordCreatePayload({
        mode: 'personal',
        evaluatorUid: 'researcher_a',
        horizon: '15m',
        forecast: makeLockedForecast(),
        release: makePublishedRelease(),
        snapshot: makeSharedSnapshot(),
        evaluationAsOfUtcMs: RELEASE_UTC_MS + 30 * 60 * 1000,
        economicPointTolerance: -0.5,
      });
      expect(negTolerance.ok).toBe(false);
      if (!negTolerance.ok) {
        expect(negTolerance.error.code).toBe('INVALID_SCORING_PARAMETER');
      }

      const nanDeadband = buildEvaluationRecordCreatePayload({
        mode: 'personal',
        evaluatorUid: 'researcher_a',
        horizon: '15m',
        forecast: makeLockedForecast(),
        release: makePublishedRelease(),
        snapshot: makeSharedSnapshot(),
        evaluationAsOfUtcMs: RELEASE_UTC_MS + 30 * 60 * 1000,
        usdNeutralDeadbandPct: Number.NaN,
      });
      expect(nanDeadband.ok).toBe(false);
      if (!nanDeadband.ok) {
        expect(nanDeadband.error.code).toBe('INVALID_SCORING_PARAMETER');
      }

      // Snapshot with artificially backdated releaseTimestampUtcMs (2 hours earlier) cannot
      // make a 15m horizon look elapsed only 5 minutes after official scheduledReleaseUtcMs.
      const backdatedRes = buildEvaluationRecordCreatePayload({
        mode: 'personal',
        evaluatorUid: 'researcher_a',
        horizon: '15m',
        forecast: makeLockedForecast(),
        release: makePublishedRelease(),
        snapshot: makePersonalSnapshot({
          releaseTimestampUtcMs: RELEASE_UTC_MS - 2 * 60 * 60 * 1000,
        }),
        evaluationAsOfUtcMs: RELEASE_UTC_MS + 5 * 60 * 1000,
      });
      expect(backdatedRes.ok).toBe(true);
      if (!backdatedRes.ok) return;
      expect(backdatedRes.data.payload.usdReactionOutcome).toBe('pending');
      expect(backdatedRes.data.payload.usdHorizonChangePct).toBeNull();
    });

    it('enforces canonical USD deadband (0.05%) and canonical 14-pair quote conventions for direct callers (Phase 4)', () => {
      const asOfMs = RELEASE_UTC_MS + 30 * 60 * 1000;

      // 1. Default / omitted canonical parameters succeed with 17-field schema
      const omittedRes = buildEvaluationRecordCreatePayload({
        mode: 'personal',
        evaluatorUid: 'researcher_a',
        horizon: '15m',
        forecast: makeLockedForecast({ usdDirectionPrediction: 'bullish' }),
        release: makePublishedRelease(),
        snapshot: makeSharedSnapshot({
          pairSymbol: 'DXY',
          priceAtRelease: 100,
          priceAt15m: 100.2,
        }),
        evaluationAsOfUtcMs: asOfMs,
      });
      expect(omittedRes.ok).toBe(true);
      if (omittedRes.ok) {
        expect(Object.keys(omittedRes.data.payload)).toHaveLength(17);
        expect(omittedRes.data.payload.usdReactionOutcome).toBe('correct');
        expect(
          omittedRes.data.usdReactionScore?.appliedNeutralDeadbandPct,
        ).toBe(0.05);
        expect(
          omittedRes.data.usdReactionScore?.appliedQuoteConvention,
        ).toBe('usd_strengthens_with_price');
      }

      // 2. Explicit canonical 0.05 deadband succeeds
      const canonicalDeadbandRes = buildEvaluationRecordCreatePayload({
        mode: 'personal',
        evaluatorUid: 'researcher_a',
        horizon: '15m',
        forecast: makeLockedForecast({ usdDirectionPrediction: 'neutral' }),
        release: makePublishedRelease(),
        snapshot: makeSharedSnapshot({
          pairSymbol: 'DXY',
          priceAtRelease: 100,
          priceAt15m: 100.05,
        }),
        evaluationAsOfUtcMs: asOfMs,
        usdNeutralDeadbandPct: 0.05,
      });
      expect(canonicalDeadbandRes.ok).toBe(true);
      if (canonicalDeadbandRes.ok) {
        expect(canonicalDeadbandRes.data.payload.usdReactionOutcome).toBe(
          'correct',
        );
      }

      // 3. Non-canonical deadbands rejected deterministically with INVALID_SCORING_PARAMETER
      for (const badDeadband of [0, 0.01, 0.0499, 0.0501, 0.1, 1, -0.05, Number.POSITIVE_INFINITY]) {
        const res = buildEvaluationRecordCreatePayload({
          mode: 'personal',
          evaluatorUid: 'researcher_a',
          horizon: '15m',
          forecast: makeLockedForecast(),
          release: makePublishedRelease(),
          snapshot: makeSharedSnapshot(),
          evaluationAsOfUtcMs: asOfMs,
          usdNeutralDeadbandPct: badDeadband,
        });
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.error.code).toBe('INVALID_SCORING_PARAMETER');
        }
      }

      // 4. Correct explicit direct-pair convention succeeds
      const directRes = buildEvaluationRecordCreatePayload({
        mode: 'personal',
        evaluatorUid: 'researcher_a',
        horizon: '15m',
        forecast: makeLockedForecast({ usdDirectionPrediction: 'bullish' }),
        release: makePublishedRelease(),
        snapshot: makeSharedSnapshot({
          pairSymbol: 'USDJPY',
          priceAtRelease: 150,
          priceAt15m: 150.3,
        }),
        evaluationAsOfUtcMs: asOfMs,
        usdQuoteConvention: 'usd_strengthens_with_price',
      });
      expect(directRes.ok).toBe(true);
      if (directRes.ok) {
        expect(Object.keys(directRes.data.payload)).toHaveLength(17);
        expect(directRes.data.payload.usdReactionOutcome).toBe('correct');
      }

      // 5. Correct explicit inverse-pair convention succeeds
      const inverseRes = buildEvaluationRecordCreatePayload({
        mode: 'personal',
        evaluatorUid: 'researcher_a',
        horizon: '15m',
        forecast: makeLockedForecast({ usdDirectionPrediction: 'bullish' }),
        release: makePublishedRelease(),
        snapshot: makePersonalSnapshot({
          pairSymbol: 'EURUSD',
          priceAtRelease: 1.08,
          priceAt15m: 1.0746,
        }),
        evaluationAsOfUtcMs: asOfMs,
        usdQuoteConvention: 'usd_weakens_with_price',
      });
      expect(inverseRes.ok).toBe(true);
      if (inverseRes.ok) {
        expect(Object.keys(inverseRes.data.payload)).toHaveLength(17);
        expect(inverseRes.data.payload.usdReactionOutcome).toBe('correct');
        expect(inverseRes.data.payload.usdHorizonChangePct).toBeCloseTo(
          -0.5,
          6,
        );
      }

      // 6. Incorrect explicit convention rejected for both direct and inverse pairs
      const wrongDirectRes = buildEvaluationRecordCreatePayload({
        mode: 'personal',
        evaluatorUid: 'researcher_a',
        horizon: '15m',
        forecast: makeLockedForecast(),
        release: makePublishedRelease(),
        snapshot: makeSharedSnapshot({ pairSymbol: 'DXY' }),
        evaluationAsOfUtcMs: asOfMs,
        usdQuoteConvention: 'usd_weakens_with_price',
      });
      expect(wrongDirectRes.ok).toBe(false);
      if (!wrongDirectRes.ok) {
        expect(wrongDirectRes.error.code).toBe('INVALID_SCORING_PARAMETER');
      }

      const wrongInverseRes = buildEvaluationRecordCreatePayload({
        mode: 'personal',
        evaluatorUid: 'researcher_a',
        horizon: '15m',
        forecast: makeLockedForecast(),
        release: makePublishedRelease(),
        snapshot: makePersonalSnapshot({ pairSymbol: 'EURUSD' }),
        evaluationAsOfUtcMs: asOfMs,
        usdQuoteConvention: 'usd_strengthens_with_price',
      });
      expect(wrongInverseRes.ok).toBe(false);
      if (!wrongInverseRes.ok) {
        expect(wrongInverseRes.error.code).toBe('INVALID_SCORING_PARAMETER');
      }

      // 7. Explicit convention on an unknown pair rejected with INVALID_SCORING_PARAMETER
      const unknownPairRes = buildEvaluationRecordCreatePayload({
        mode: 'personal',
        evaluatorUid: 'researcher_a',
        horizon: '15m',
        forecast: makeLockedForecast(),
        release: makePublishedRelease(),
        snapshot: makePersonalSnapshot({
          id: 'researcher_a__usd-nfp__2026-11__USDBRL',
          pairSymbol: 'USDBRL',
        }),
        evaluationAsOfUtcMs: asOfMs,
        usdQuoteConvention: 'usd_strengthens_with_price',
      });
      expect(unknownPairRes.ok).toBe(false);
      if (!unknownPairRes.ok) {
        expect(unknownPairRes.error.code).toBe('INVALID_SCORING_PARAMETER');
      }
    });
  });

  describe('3. Accuracy summary payload builders (personal & verified)', () => {
    it('separates tiers, separates economic vs usd_reaction, preserves horizon-specific IDs, and strips forbidden fields', () => {
      const records: EvaluableRecordInput[] = [
        // Personal NFP rev0 (incorrect economic) superseded by rev1 (correct economic) across 15m & 1h
        {
          id: 'researcher_a__usd-nfp__2026-11__rev0__15m',
          ownerUid: 'researcher_a',
          forecastId: 'researcher_a__usd-nfp__2026-11',
          releaseId: 'usd-nfp__2026-11',
          indicatorId: 'usd-nfp',
          evaluationHorizon: '15m',
          economicOutcome: 'incorrect',
          usdReactionOutcome: 'correct',
          verificationTier: 'personal_unverified',
        },
        {
          id: 'researcher_a__usd-nfp__2026-11__rev1__15m',
          ownerUid: 'researcher_a',
          forecastId: 'researcher_a__usd-nfp__2026-11',
          releaseId: 'usd-nfp__2026-11',
          indicatorId: 'usd-nfp',
          evaluationHorizon: '15m',
          economicOutcome: 'correct',
          usdReactionOutcome: 'correct',
          verificationTier: 'personal_unverified',
        },
        {
          id: 'researcher_a__usd-nfp__2026-11__rev1__1h',
          ownerUid: 'researcher_a',
          forecastId: 'researcher_a__usd-nfp__2026-11',
          releaseId: 'usd-nfp__2026-11',
          indicatorId: 'usd-nfp',
          evaluationHorizon: '1h',
          economicOutcome: 'correct',
          usdReactionOutcome: 'pending',
          verificationTier: 'personal_unverified',
        },
        // Admin-verified shared record must remain completely isolated from personal tier
        {
          id: 'researcher_a__usd-nfp__2026-11__rev1__15m',
          ownerUid: 'researcher_a',
          forecastId: 'researcher_a__usd-nfp__2026-11',
          releaseId: 'usd-nfp__2026-11',
          indicatorId: 'usd-nfp',
          evaluationHorizon: '15m',
          economicOutcome: 'incorrect',
          usdReactionOutcome: 'incorrect',
          verificationTier: 'admin_verified',
        },
      ];

      const batchRes = buildAccuracySummaryBatchPayloads(records);
      expect(batchRes.ok).toBe(true);
      if (!batchRes.ok) return;

      const { personalSummaries, verifiedSummaries, allSummaries } =
        batchRes.data;

      expect(
        personalSummaries.every(
          (entry) =>
            entry.collection === PERSONAL_ACCURACY_SUMMARIES_COLLECTION &&
            entry.payload.verificationTier === 'personal_unverified' &&
            entry.payload.ownerUid === 'researcher_a',
        ),
      ).toBe(true);

      expect(
        verifiedSummaries.every(
          (entry) =>
            entry.collection === VERIFIED_ACCURACY_SUMMARIES_COLLECTION &&
            entry.payload.verificationTier === 'admin_verified' &&
            entry.payload.ownerUid === null,
        ),
      ).toBe(true);

      // Assert exact 12 Firestore fields and zero forbidden fields (no horizonScope/pendingCount/resolvedCount/summaryId)
      for (const entry of allSummaries) {
        expect(Object.keys(entry.payload).sort()).toEqual(
          [...ACCURACY_SUMMARY_SCHEMA_FIELDS].sort(),
        );
        expect(entry.payload).not.toHaveProperty('horizonScope');
        expect(entry.payload).not.toHaveProperty('pendingCount');
        expect(entry.payload).not.toHaveProperty('resolvedCount');
        expect(entry.payload).not.toHaveProperty('summaryId');
      }

      // Personal NFP economic summary: deduplicated across 15m/1h and rev1 wins -> 1 correct
      const personalNfpEcon = personalSummaries.find(
        (s) => s.summaryId === 'personal__researcher_a__usd-nfp__economic_forecast',
      );
      expect(personalNfpEcon?.payload.totalEvaluated).toBe(1);
      expect(personalNfpEcon?.payload.correctCount).toBe(1);
      expect(personalNfpEcon?.payload.accuracyRate).toBe(1);

      // Personal NFP 1h USD reaction only has 'pending' -> totalEvaluated === 0, accuracyRate === null
      const personalNfp1h = personalSummaries.find(
        (s) => s.summaryId === 'personal__researcher_a__usd-nfp__usd_reaction__1h',
      );
      expect(personalNfp1h?.payload.totalEvaluated).toBe(0);
      expect(personalNfp1h?.payload.inconclusiveCount).toBe(0);
      expect(personalNfp1h?.pendingCountExcluded).toBe(1);
      expect(personalNfp1h?.payload.accuracyRate).toBeNull();

      // Verified NFP 15m USD reaction kept separate with 0% accuracyRate preserved as 0
      const verifiedNfp15m = verifiedSummaries.find(
        (s) => s.summaryId === 'verified__shared__usd-nfp__usd_reaction__15m',
      );
      expect(verifiedNfp15m?.payload.totalEvaluated).toBe(1);
      expect(verifiedNfp15m?.payload.incorrectCount).toBe(1);
      expect(Object.is(verifiedNfp15m?.payload.accuracyRate, 0)).toBe(true);
    });

    it('rejects inconsistent summary metrics, unknown indicatorScope, >128-char summary IDs, and immutable scope mutations on update', () => {
      const badSum = buildAccuracySummaryCreatePayloadFromBucket({
        summaryId: 'verified__shared__ALL_USD__economic_forecast',
        ownerUid: null,
        indicatorScope: 'ALL_USD',
        metricScope: 'economic_forecast',
        horizonScope: 'release',
        verificationTier: 'admin_verified',
        totalEvaluated: 5,
        correctCount: 1,
        incorrectCount: 0,
        inconclusiveCount: 0,
        pendingCount: 0,
        resolvedCount: 1,
        accuracyRate: 1,
      });
      expect(badSum.ok).toBe(false);
      if (!badSum.ok) expect(badSum.error.code).toBe('INVALID_SUMMARY_METRICS');

      const unknownScope = buildAccuracySummaryCreatePayloadFromBucket({
        summaryId: 'verified__shared__not-a-real-indicator__economic_forecast',
        ownerUid: null,
        indicatorScope: 'not-a-real-indicator',
        metricScope: 'economic_forecast',
        horizonScope: 'release',
        verificationTier: 'admin_verified',
        totalEvaluated: 1,
        correctCount: 1,
        incorrectCount: 0,
        inconclusiveCount: 0,
        pendingCount: 0,
        resolvedCount: 1,
        accuracyRate: 1,
      });
      expect(unknownScope.ok).toBe(false);
      if (!unknownScope.ok)
        expect(unknownScope.error.code).toBe('INVALID_INDICATOR_SCOPE');

      const longOwnerBatch = buildAccuracySummaryBatchPayloads([
        {
          id: 'f_1__rev0__15m',
          ownerUid: 'u'.repeat(110),
          forecastId: 'f_1',
          releaseId: 'usd-nfp__2026-11',
          indicatorId: 'usd-nfp',
          evaluationHorizon: '15m',
          economicOutcome: 'correct',
          usdReactionOutcome: 'correct',
          verificationTier: 'personal_unverified',
        },
      ]);
      expect(longOwnerBatch.ok).toBe(false);
      if (!longOwnerBatch.ok)
        expect(longOwnerBatch.error.code).toBe('INVALID_SUMMARY_METRICS');

      const validBatch = buildAccuracySummaryBatchPayloads([
        {
          id: 'f_1__rev0__15m',
          ownerUid: 'researcher_a',
          forecastId: 'f_1',
          releaseId: 'usd-nfp__2026-11',
          indicatorId: 'usd-nfp',
          evaluationHorizon: '15m',
          economicOutcome: 'incorrect',
          usdReactionOutcome: 'incorrect',
          verificationTier: 'personal_unverified',
        },
        {
          // Forged rev99 ID belonging to another forecast must never supersede f_1__rev0__15m
          id: 'other_forecast__rev99__15m',
          ownerUid: 'researcher_a',
          forecastId: 'f_1',
          releaseId: 'usd-nfp__2026-11',
          indicatorId: 'usd-nfp',
          evaluationHorizon: '15m',
          economicOutcome: 'correct',
          usdReactionOutcome: 'correct',
          verificationTier: 'personal_unverified',
        },
      ]);
      expect(validBatch.ok).toBe(true);
      if (!validBatch.ok) return;

      const entry = validBatch.data.personalSummaries.find(
        (s) => s.summaryId === 'personal__researcher_a__usd-nfp__economic_forecast',
      )!;
      expect(entry.payload.totalEvaluated).toBe(1);
      expect(entry.payload.incorrectCount).toBe(1);
      expect(entry.payload.correctCount).toBe(0);
      expect(entry.payload.accuracyRate).toBe(0);

      const validUpdate = buildAccuracySummaryUpdatePayload(
        {
          id: entry.summaryId,
          ownerUid: 'researcher_a',
          indicatorScope: 'usd-nfp',
          metricScope: 'economic_forecast',
          verificationTier: 'personal_unverified',
        },
        entry,
      );
      expect(validUpdate.ok).toBe(true);
      if (validUpdate.ok) {
        expect(validUpdate.data.mutatedFields).toEqual(
          ACCURACY_SUMMARY_UPDATE_MUTATED_FIELDS,
        );
      }

      const immutableScopeUpdate = buildAccuracySummaryUpdatePayload(
        {
          id: entry.summaryId,
          ownerUid: 'researcher_a',
          indicatorScope: 'ALL_USD',
          metricScope: 'economic_forecast',
          verificationTier: 'personal_unverified',
        },
        entry,
      );
      expect(immutableScopeUpdate.ok).toBe(false);
      if (!immutableScopeUpdate.ok)
        expect(immutableScopeUpdate.error.code).toBe(
          'IMMUTABLE_FIELD_MUTATION',
        );
    });

    it('rejects non-null accuracyRate when resolvedCount is 0, rejects inconsistent accuracyRate outside 1e-9, and rejects mismatched existing verificationTier on update', () => {
      // Non-null accuracyRate when resolvedCount === 0 must be rejected (never silently coerced to null)
      const zeroResolvedNonNullRate = buildAccuracySummaryCreatePayloadFromBucket({
        summaryId: 'personal__researcher_a__usd-nfp__economic_forecast',
        ownerUid: 'researcher_a',
        indicatorScope: 'usd-nfp',
        metricScope: 'economic_forecast',
        horizonScope: 'release',
        verificationTier: 'personal_unverified',
        totalEvaluated: 1,
        correctCount: 0,
        incorrectCount: 0,
        inconclusiveCount: 1,
        pendingCount: 0,
        resolvedCount: 0,
        accuracyRate: 0,
      });
      expect(zeroResolvedNonNullRate.ok).toBe(false);
      if (!zeroResolvedNonNullRate.ok) {
        expect(zeroResolvedNonNullRate.error.code).toBe('INVALID_SUMMARY_METRICS');
      }

      // Inconsistent accuracyRate outside 1e-9 tolerance must be rejected
      const badRate = buildAccuracySummaryCreatePayloadFromBucket({
        summaryId: 'personal__researcher_a__usd-nfp__economic_forecast',
        ownerUid: 'researcher_a',
        indicatorScope: 'usd-nfp',
        metricScope: 'economic_forecast',
        horizonScope: 'release',
        verificationTier: 'personal_unverified',
        totalEvaluated: 3,
        correctCount: 1,
        incorrectCount: 2,
        inconclusiveCount: 0,
        pendingCount: 0,
        resolvedCount: 3,
        accuracyRate: 0.5,
      });
      expect(badRate.ok).toBe(false);
      if (!badRate.ok) {
        expect(badRate.error.code).toBe('INVALID_SUMMARY_METRICS');
      }

      // Within 1e-9 tolerance succeeds
      const withinTolerance = buildAccuracySummaryCreatePayloadFromBucket({
        summaryId: 'personal__researcher_a__usd-nfp__economic_forecast',
        ownerUid: 'researcher_a',
        indicatorScope: 'usd-nfp',
        metricScope: 'economic_forecast',
        horizonScope: 'release',
        verificationTier: 'personal_unverified',
        totalEvaluated: 3,
        correctCount: 1,
        incorrectCount: 2,
        inconclusiveCount: 0,
        pendingCount: 0,
        resolvedCount: 3,
        accuracyRate: 1 / 3 + 5e-10,
      });
      expect(withinTolerance.ok).toBe(true);
      if (!withinTolerance.ok) return;

      // Updating a personal summary entry when existing snapshot claims admin_verified must be rejected
      const tierMismatchUpdate = buildAccuracySummaryUpdatePayload(
        {
          id: withinTolerance.data.summaryId,
          ownerUid: 'researcher_a',
          indicatorScope: 'usd-nfp',
          metricScope: 'economic_forecast',
          verificationTier: 'admin_verified',
        },
        withinTolerance.data,
      );
      expect(tierMismatchUpdate.ok).toBe(false);
      if (!tierMismatchUpdate.ok) {
        expect(tierMismatchUpdate.error.code).toBe('IMMUTABLE_FIELD_MUTATION');
      }

      // Target collection disagreeing with existing.verificationTier must be rejected with INVALID_VERIFICATION_TIER
      const collectionMismatchUpdate = buildAccuracySummaryUpdatePayload(
        {
          id: withinTolerance.data.summaryId,
          ownerUid: 'researcher_a',
          indicatorScope: 'usd-nfp',
          metricScope: 'economic_forecast',
          verificationTier: 'personal_unverified',
        },
        {
          ...withinTolerance.data,
          collection: VERIFIED_ACCURACY_SUMMARIES_COLLECTION,
        },
      );
      expect(collectionMismatchUpdate.ok).toBe(false);
      if (!collectionMismatchUpdate.ok) {
        expect(collectionMismatchUpdate.error.code).toBe('INVALID_VERIFICATION_TIER');
      }
    });
  });
});
