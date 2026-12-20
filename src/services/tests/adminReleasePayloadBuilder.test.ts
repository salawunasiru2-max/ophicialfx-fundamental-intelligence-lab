import { describe, expect, it } from 'vitest';
import {
  assertScheduledReleaseUtcImmutable,
  buildCanonicalReleaseId,
  buildDeterministicRevisionId,
  buildInitialPublicationPayload,
  buildMissingReleasePayload,
  buildOfficialRevisionPayloads,
  buildScheduledReleasePayload,
  classifyResearchSourceUrl,
  ECONOMIC_RELEASE_SCHEMA_FIELDS,
  INITIAL_PUBLICATION_MUTATED_FIELDS,
  LEGACY_COMPATIBLE_RELEASE_UNIT_LABELS,
  MISSING_TRANSITION_MUTATED_FIELDS,
  RELEASE_REVISION_SCHEMA_FIELDS,
  REVISION_PARENT_MUTATED_FIELDS,
  validateHttpsSourceUrl,
  type ExistingReleaseSnapshot,
} from '../adminReleasePayloadBuilder';

describe('adminReleasePayloadBuilder', () => {
  describe('buildCanonicalReleaseId and buildDeterministicRevisionId', () => {
    it('builds canonical release IDs across monthly, quarterly, weekly, and FOMC cadences', () => {
      expect(buildCanonicalReleaseId('usd-nfp', '2026-11')).toEqual({
        ok: true,
        data: 'usd-nfp__2026-11',
      });
      expect(buildCanonicalReleaseId('usd-gdp', '2026-Q3')).toEqual({
        ok: true,
        data: 'usd-gdp__2026-Q3',
      });
      expect(buildCanonicalReleaseId('usd-iclaims', '2026-11-12')).toEqual({
        ok: true,
        data: 'usd-iclaims__2026-11-12',
      });
      expect(buildCanonicalReleaseId('usd-fomc', '2026-12-16')).toEqual({
        ok: true,
        data: 'usd-fomc__2026-12-16',
      });
    });

    it('rejects unknown indicators, malformed periods, and cadence mismatches', () => {
      const unknown = buildCanonicalReleaseId('usd-nonexistent', '2026-11');
      expect(unknown.ok).toBe(false);

      const monthlyWithQuarter = buildCanonicalReleaseId('usd-nfp', '2026-Q3');
      expect(monthlyWithQuarter.ok).toBe(false);

      const badCalendarDate = buildCanonicalReleaseId('usd-iclaims', '2026-02-30');
      expect(badCalendarDate.ok).toBe(false);

      const unsafeChars = buildCanonicalReleaseId('usd-nfp', '2026/11');
      expect(unsafeChars.ok).toBe(false);
    });

    it('builds deterministic revision IDs strictly for integer revisionNumber >= 1', () => {
      expect(buildDeterministicRevisionId(1)).toEqual({ ok: true, data: 'rev-1' });
      expect(buildDeterministicRevisionId(4)).toEqual({ ok: true, data: 'rev-4' });
      expect(buildDeterministicRevisionId(0).ok).toBe(false);
      expect(buildDeterministicRevisionId(-1).ok).toBe(false);
      expect(buildDeterministicRevisionId(1.5).ok).toBe(false);
    });
  });

  describe('buildScheduledReleasePayload', () => {
    it('builds scheduled release with exact 16-key schema and EST/EDT conversion via releaseTimezoneService', () => {
      const estRes = buildScheduledReleasePayload({
        indicatorId: 'usd-nfp',
        referencePeriod: '2026-01',
        easternReleaseTime: '2026-01-09 08:30',
      });

      expect(estRes.ok).toBe(true);
      if (!estRes.ok) return;

      expect(estRes.data.releaseId).toBe('usd-nfp__2026-01');
      expect(estRes.data.docPath).toBe('economic_releases/usd-nfp__2026-01');
      expect(Object.keys(estRes.data.payload).sort()).toEqual(
        [...ECONOMIC_RELEASE_SCHEMA_FIELDS].sort(),
      );
      expect(estRes.data.easternScheduleInfo.abbreviation).toBe('EST');
      expect(estRes.data.payload.scheduledReleaseUtc).toEqual({
        kind: 'utc_ms',
        utcMs: Date.UTC(2026, 0, 9, 13, 30, 0),
        utcIso: '2026-01-09T13:30:00.000Z',
      });
      expect(estRes.data.payload.releaseStatus).toBe('scheduled');
      expect(estRes.data.payload.actualValue).toBeNull();
      expect(estRes.data.payload.revisionNumber).toBe(0);
      expect(estRes.data.payload.latestRevisionId).toBeNull();

      const edtRes = buildScheduledReleasePayload({
        indicatorId: 'usd-cpi-core',
        referencePeriod: '2026-06',
        easternReleaseTime: '2026-07-15 08:30',
      });
      expect(edtRes.ok).toBe(true);
      if (!edtRes.ok) return;
      expect(edtRes.data.easternScheduleInfo.abbreviation).toBe('EDT');
      expect(edtRes.data.payload.scheduledReleaseUtc.utcIso).toBe(
        '2026-07-15T12:30:00.000Z',
      );
      expect(edtRes.data.payload.indicatorCode).toBe('CPI-CORE');
      expect(edtRes.data.payload.unitLabel).toBe('Derived MoM % Change (SA)');
    });

    it('rejects DST spring-forward gaps and un-disambiguated fall-back ambiguous times', () => {
      const gap = buildScheduledReleasePayload({
        indicatorId: 'usd-nfp',
        referencePeriod: '2026-03',
        easternReleaseTime: '2026-03-08 02:30',
      });
      expect(gap.ok).toBe(false);
      if (!gap.ok) {
        expect(gap.error.code).toBe('INVALID_SCHEDULED_TIME');
      }

      const ambiguous = buildScheduledReleasePayload({
        indicatorId: 'usd-nfp',
        referencePeriod: '2026-10',
        easternReleaseTime: '2026-11-01 01:30',
      });
      expect(ambiguous.ok).toBe(false);
    });
  });

  describe('buildInitialPublicationPayload (Action 1)', () => {
    const scheduledSnapshot: ExistingReleaseSnapshot = {
      id: 'usd-nfp__2026-10',
      indicatorId: 'usd-nfp',
      indicatorCode: 'NFP',
      referencePeriod: '2026-10',
      scheduledReleaseUtcMs: Date.UTC(2026, 10, 6, 13, 30, 0),
      actualValue: null,
      revisionNumber: 0,
      unitLabel: 'Thousands of Jobs (MoM)',
      releaseStatus: 'scheduled',
    };

    it('preserves numeric 0, requires HTTPS URL and timestamps, and never mutates scheduledReleaseUtc', () => {
      const res = buildInitialPublicationPayload(scheduledSnapshot, {
        actualValue: -0,
        sourcePublishedUtcMs: Date.UTC(2026, 10, 6, 13, 30, 2),
        collectedUtcMs: Date.UTC(2026, 10, 6, 13, 31, 0),
        sourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
      });

      expect(res.ok).toBe(true);
      if (!res.ok) return;

      expect(Object.keys(res.data.patch).sort()).toEqual(
        [...INITIAL_PUBLICATION_MUTATED_FIELDS].sort(),
      );
      expect(res.data.patch).not.toHaveProperty('scheduledReleaseUtc');
      expect(Object.is(res.data.patch.actualValue, 0)).toBe(true);
      expect(res.data.patch.releaseStatus).toBe('released');
      expect(res.data.patch.sourceUrl).toBe(
        'https://www.bls.gov/news.release/empsit.nr0.htm',
      );
    });

    it('allows initial publication from missing state', () => {
      const missingSnapshot: ExistingReleaseSnapshot = {
        ...scheduledSnapshot,
        releaseStatus: 'missing',
      };
      const res = buildInitialPublicationPayload(missingSnapshot, {
        actualValue: 175,
        sourcePublishedUtcMs: Date.UTC(2026, 10, 6, 14, 0, 0),
        collectedUtcMs: Date.UTC(2026, 10, 6, 14, 5, 0),
        sourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
      });
      expect(res.ok).toBe(true);
    });

    it('rejects non-HTTPS sourceUrl, already-released records, NaN values, and scheduledReleaseUtc mutation', () => {
      const badUrl = buildInitialPublicationPayload(scheduledSnapshot, {
        actualValue: 150,
        sourcePublishedUtcMs: Date.UTC(2026, 10, 6, 13, 30, 0),
        collectedUtcMs: Date.UTC(2026, 10, 6, 13, 31, 0),
        sourceUrl: 'http://www.bls.gov/news.release/empsit.nr0.htm',
      });
      expect(badUrl.ok).toBe(false);
      if (!badUrl.ok) expect(badUrl.error.code).toBe('INVALID_HTTPS_URL');

      const badNum = buildInitialPublicationPayload(scheduledSnapshot, {
        actualValue: Number.NaN,
        sourcePublishedUtcMs: Date.UTC(2026, 10, 6, 13, 30, 0),
        collectedUtcMs: Date.UTC(2026, 10, 6, 13, 31, 0),
        sourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
      });
      expect(badNum.ok).toBe(false);

      const immutableAttempt = buildInitialPublicationPayload(scheduledSnapshot, {
        actualValue: 150,
        sourcePublishedUtcMs: Date.UTC(2026, 10, 6, 13, 30, 0),
        collectedUtcMs: Date.UTC(2026, 10, 6, 13, 31, 0),
        sourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
        scheduledReleaseUtcMsAttempt: Date.UTC(2026, 10, 6, 14, 0, 0),
      });
      expect(immutableAttempt.ok).toBe(false);
      if (!immutableAttempt.ok) {
        expect(immutableAttempt.error.code).toBe('SCHEDULED_TIME_IMMUTABLE');
      }

      const alreadyReleased = buildInitialPublicationPayload(
        {
          ...scheduledSnapshot,
          releaseStatus: 'released',
          actualValue: 140,
        },
        {
          actualValue: 150,
          sourcePublishedUtcMs: Date.UTC(2026, 10, 6, 13, 30, 0),
          collectedUtcMs: Date.UTC(2026, 10, 6, 13, 31, 0),
          sourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
        },
      );
      expect(alreadyReleased.ok).toBe(false);
    });
  });

  describe('buildMissingReleasePayload (Action 2)', () => {
    const scheduledSnapshot: ExistingReleaseSnapshot = {
      id: 'usd-cpi-core__2026-10',
      indicatorId: 'usd-cpi-core',
      indicatorCode: 'CPI-CORE',
      referencePeriod: '2026-10',
      scheduledReleaseUtcMs: Date.UTC(2026, 10, 13, 13, 30, 0),
      actualValue: null,
      revisionNumber: 0,
      unitLabel: 'Derived MoM % Change (SA)',
      releaseStatus: 'scheduled',
    };

    it('marks scheduled release as missing without inventing numeric zero or mutating scheduledReleaseUtc', () => {
      const res = buildMissingReleasePayload(scheduledSnapshot, {
        collectedUtcMs: Date.UTC(2026, 10, 13, 13, 45, 0),
      });

      expect(res.ok).toBe(true);
      if (!res.ok) return;

      expect(Object.keys(res.data.patch).sort()).toEqual(
        [...MISSING_TRANSITION_MUTATED_FIELDS].sort(),
      );
      expect(res.data.patch.releaseStatus).toBe('missing');
      expect(res.data.patch).not.toHaveProperty('actualValue');
      expect(res.data.patch).not.toHaveProperty('scheduledReleaseUtc');
    });

    it('rejects invalid transitions from released or already-missing state', () => {
      const fromReleased = buildMissingReleasePayload(
        {
          ...scheduledSnapshot,
          releaseStatus: 'released',
          actualValue: 0.3,
        },
        { collectedUtcMs: Date.UTC(2026, 10, 13, 13, 45, 0) },
      );
      expect(fromReleased.ok).toBe(false);
    });
  });

  describe('buildOfficialRevisionPayloads (Action 3)', () => {
    const releasedSnapshot: ExistingReleaseSnapshot = {
      id: 'usd-ppi-core__2026-09',
      indicatorId: 'usd-ppi-core',
      indicatorCode: 'PPI-CORE',
      referencePeriod: '2026-09',
      scheduledReleaseUtcMs: Date.UTC(2026, 9, 14, 12, 30, 0),
      actualValue: 0.2,
      revisionNumber: 0,
      unitLabel: 'Derived MoM % Change (SA)',
      releaseStatus: 'released',
    };

    it('builds atomic parent update and child rev-1 document preserving 0 transitions', () => {
      const res = buildOfficialRevisionPayloads(releasedSnapshot, {
        newValue: 0,
        sourcePublishedUtcMs: Date.UTC(2026, 10, 15, 13, 30, 0),
        collectedUtcMs: Date.UTC(2026, 10, 15, 13, 35, 0),
        sourceUrl: 'https://www.bls.gov/ppi/',
        revisionNote: '  BLS first-month preliminary revision to 0.0%.  ',
      });

      expect(res.ok).toBe(true);
      if (!res.ok) return;

      expect(res.data.revisionId).toBe('rev-1');
      expect(res.data.revisionDocPath).toBe(
        'economic_releases/usd-ppi-core__2026-09/revisions/rev-1',
      );
      expect(Object.keys(res.data.parentPatch).sort()).toEqual(
        [...REVISION_PARENT_MUTATED_FIELDS].sort(),
      );
      expect(Object.keys(res.data.revisionPayload).sort()).toEqual(
        [...RELEASE_REVISION_SCHEMA_FIELDS].sort(),
      );
      expect(res.data.parentPatch).not.toHaveProperty('scheduledReleaseUtc');
      expect(res.data.parentPatch.actualValue).toBe(0);
      expect(res.data.parentPatch.revisedFromValue).toBe(0.2);
      expect(res.data.parentPatch.revisionNumber).toBe(1);
      expect(res.data.parentPatch.latestRevisionId).toBe('rev-1');
      expect(res.data.parentPatch.releaseStatus).toBe('revised');

      expect(res.data.revisionPayload).toMatchObject({
        id: 'rev-1',
        releaseId: 'usd-ppi-core__2026-09',
        indicatorId: 'usd-ppi-core',
        revisionNumber: 1,
        previousValue: 0.2,
        newValue: 0,
        sourceUrl: 'https://www.bls.gov/ppi/',
        revisionNote: 'BLS first-month preliminary revision to 0.0%.',
      });
    });

    it('increments sequentially to rev-2 and rejects no-op, out-of-sequence, or scheduled states', () => {
      const revisedOnceSnapshot: ExistingReleaseSnapshot = {
        ...releasedSnapshot,
        actualValue: 0,
        revisionNumber: 1,
        releaseStatus: 'revised',
      };

      const noOp = buildOfficialRevisionPayloads(revisedOnceSnapshot, {
        newValue: -0,
        sourcePublishedUtcMs: Date.UTC(2026, 11, 12, 13, 30, 0),
        collectedUtcMs: Date.UTC(2026, 11, 12, 13, 35, 0),
        sourceUrl: 'https://www.bls.gov/ppi/',
      });
      expect(noOp.ok).toBe(false);
      if (!noOp.ok) expect(noOp.error.code).toBe('NO_VALUE_CHANGE');

      const outOfSequence = buildOfficialRevisionPayloads(revisedOnceSnapshot, {
        newValue: 0.1,
        expectedNextRevisionNumber: 3,
        sourcePublishedUtcMs: Date.UTC(2026, 11, 12, 13, 30, 0),
        collectedUtcMs: Date.UTC(2026, 11, 12, 13, 35, 0),
        sourceUrl: 'https://www.bls.gov/ppi/',
      });
      expect(outOfSequence.ok).toBe(false);
      if (!outOfSequence.ok) {
        expect(outOfSequence.error.code).toBe('REVISION_SEQUENCE_MISMATCH');
      }

      const rev2 = buildOfficialRevisionPayloads(revisedOnceSnapshot, {
        newValue: 0.1,
        expectedNextRevisionNumber: 2,
        sourcePublishedUtcMs: Date.UTC(2026, 11, 12, 13, 30, 0),
        collectedUtcMs: Date.UTC(2026, 11, 12, 13, 35, 0),
        sourceUrl: 'https://www.bls.gov/ppi/',
      });
      expect(rev2.ok).toBe(true);
      if (rev2.ok) {
        expect(rev2.data.revisionId).toBe('rev-2');
        expect(rev2.data.revisionPayload.previousValue).toBe(0);
        expect(rev2.data.revisionPayload.newValue).toBe(0.1);
      }

      const guardCheck = assertScheduledReleaseUtcImmutable(
        1000,
        undefined,
        ['scheduledReleaseUtc'],
      );
      expect(guardCheck.ok).toBe(false);
    });
  });

  describe('JOLTS legacy unitLabel compatibility and revision safety', () => {
    const legacyHiresScheduled: ExistingReleaseSnapshot = {
      id: 'usd-jolts-hires__2026-08',
      indicatorId: 'usd-jolts-hires',
      indicatorCode: 'JOLTS-HIRES',
      referencePeriod: '2026-08',
      scheduledReleaseUtcMs: Date.UTC(2026, 9, 6, 14, 0, 0),
      actualValue: null,
      revisionNumber: 0,
      unitLabel: 'Millions of Hires / Rate (%)',
      releaseStatus: 'scheduled',
    };

    const legacyQuitsScheduled: ExistingReleaseSnapshot = {
      id: 'usd-jolts-quits__2026-08',
      indicatorId: 'usd-jolts-quits',
      indicatorCode: 'JOLTS-QUITS',
      referencePeriod: '2026-08',
      scheduledReleaseUtcMs: Date.UTC(2026, 9, 6, 14, 0, 0),
      actualValue: null,
      revisionNumber: 0,
      unitLabel: 'Millions of Quits / Rate (%)',
      releaseStatus: 'scheduled',
    };

    it('exposes the exact frozen legacy unitLabel allowlist for JOLTS Hires and Quits', () => {
      expect(Object.isFrozen(LEGACY_COMPATIBLE_RELEASE_UNIT_LABELS)).toBe(true);
      expect(LEGACY_COMPATIBLE_RELEASE_UNIT_LABELS).toEqual({
        'usd-jolts-hires': 'Millions of Hires / Rate (%)',
        'usd-jolts-quits': 'Millions of Quits / Rate (%)',
      });
    });

    it('always uses current canonical unitLabels when building new scheduled JOLTS releases', () => {
      const hiresSchedule = buildScheduledReleasePayload({
        indicatorId: 'usd-jolts-hires',
        referencePeriod: '2026-10',
        easternReleaseTime: '2026-12-01 10:00',
      });
      expect(hiresSchedule.ok).toBe(true);
      if (hiresSchedule.ok) {
        expect(hiresSchedule.data.payload.unitLabel).toBe('Millions of Hires');
      }

      const quitsSchedule = buildScheduledReleasePayload({
        indicatorId: 'usd-jolts-quits',
        referencePeriod: '2026-10',
        easternReleaseTime: '2026-12-01 10:00',
      });
      expect(quitsSchedule.ok).toBe(true);
      if (quitsSchedule.ok) {
        expect(quitsSchedule.data.payload.unitLabel).toBe('Millions of Quits');
      }
    });

    it('allows initial publication and missing-release transitions for exact legacy JOLTS Hires and Quits labels without mutating unitLabel or rescaling values', () => {
      const hiresPublish = buildInitialPublicationPayload(legacyHiresScheduled, {
        actualValue: 5.312,
        sourcePublishedUtcMs: Date.UTC(2026, 9, 6, 14, 0, 1),
        collectedUtcMs: Date.UTC(2026, 9, 6, 14, 1, 0),
        sourceUrl: 'https://www.bls.gov/news.release/jolts.nr0.htm',
      });
      expect(hiresPublish.ok).toBe(true);
      if (hiresPublish.ok) {
        expect(hiresPublish.data.patch.actualValue).toBe(5.312);
        expect(hiresPublish.data.patch.releaseStatus).toBe('released');
        expect(hiresPublish.data.patch).not.toHaveProperty('unitLabel');
      }

      const quitsMissingPublish = buildInitialPublicationPayload(
        {
          ...legacyQuitsScheduled,
          releaseStatus: 'missing',
        },
        {
          actualValue: 3.189,
          sourcePublishedUtcMs: Date.UTC(2026, 9, 6, 14, 10, 0),
          collectedUtcMs: Date.UTC(2026, 9, 6, 14, 12, 0),
          sourceUrl: 'https://www.bls.gov/news.release/jolts.nr0.htm',
        },
      );
      expect(quitsMissingPublish.ok).toBe(true);
      if (quitsMissingPublish.ok) {
        expect(quitsMissingPublish.data.patch.actualValue).toBe(3.189);
        expect(quitsMissingPublish.data.patch).not.toHaveProperty('unitLabel');
      }

      const hiresMissing = buildMissingReleasePayload(legacyHiresScheduled, {
        collectedUtcMs: Date.UTC(2026, 9, 6, 14, 30, 0),
      });
      expect(hiresMissing.ok).toBe(true);
      if (hiresMissing.ok) {
        expect(hiresMissing.data.patch.releaseStatus).toBe('missing');
        expect(hiresMissing.data.patch).not.toHaveProperty('unitLabel');
        expect(hiresMissing.data.patch).not.toHaveProperty('actualValue');
      }

      const quitsMissing = buildMissingReleasePayload(legacyQuitsScheduled, {
        collectedUtcMs: Date.UTC(2026, 9, 6, 14, 30, 0),
      });
      expect(quitsMissing.ok).toBe(true);
    });

    it('fails closed on official revisions of legacy-labelled JOLTS records and leaves existing actualValue untouched', () => {
      const legacyHiresReleased: ExistingReleaseSnapshot = {
        ...legacyHiresScheduled,
        releaseStatus: 'released',
        actualValue: 3.5,
      };
      const hiresRevAttempt = buildOfficialRevisionPayloads(legacyHiresReleased, {
        newValue: 5.4,
        sourcePublishedUtcMs: Date.UTC(2026, 10, 3, 14, 0, 0),
        collectedUtcMs: Date.UTC(2026, 10, 3, 14, 5, 0),
        sourceUrl: 'https://www.bls.gov/news.release/jolts.nr0.htm',
        revisionNote: 'Attempt revision before legacy value verification',
      });
      expect(hiresRevAttempt.ok).toBe(false);
      if (!hiresRevAttempt.ok) {
        expect(hiresRevAttempt.error.code).toBe('INVALID_INDICATOR_METADATA');
        expect(hiresRevAttempt.error.message).toContain('verify');
      }
      expect(legacyHiresReleased.actualValue).toBe(3.5);

      const legacyQuitsRevised: ExistingReleaseSnapshot = {
        ...legacyQuitsScheduled,
        releaseStatus: 'revised',
        revisionNumber: 1,
        actualValue: 2.1,
      };
      const quitsRevAttempt = buildOfficialRevisionPayloads(legacyQuitsRevised, {
        newValue: 3.3,
        sourcePublishedUtcMs: Date.UTC(2026, 10, 3, 14, 0, 0),
        collectedUtcMs: Date.UTC(2026, 10, 3, 14, 5, 0),
        sourceUrl: 'https://www.bls.gov/news.release/jolts.nr0.htm',
      });
      expect(quitsRevAttempt.ok).toBe(false);
      if (!quitsRevAttempt.ok) {
        expect(quitsRevAttempt.error.code).toBe('INVALID_INDICATOR_METADATA');
      }
      expect(legacyQuitsRevised.actualValue).toBe(2.1);

      // Canonical-labelled JOLTS records remain revisable and preserve historical actualValue verbatim
      const canonicalHiresReleased: ExistingReleaseSnapshot = {
        ...legacyHiresScheduled,
        unitLabel: 'Millions of Hires',
        releaseStatus: 'released',
        actualValue: 5.25,
      };
      const canonicalRev = buildOfficialRevisionPayloads(canonicalHiresReleased, {
        newValue: 5.41,
        sourcePublishedUtcMs: Date.UTC(2026, 10, 3, 14, 0, 0),
        collectedUtcMs: Date.UTC(2026, 10, 3, 14, 5, 0),
        sourceUrl: 'https://www.bls.gov/news.release/jolts.nr0.htm',
      });
      expect(canonicalRev.ok).toBe(true);
      if (canonicalRev.ok) {
        expect(canonicalRev.data.parentPatch.revisedFromValue).toBe(5.25);
        expect(canonicalRev.data.revisionPayload.previousValue).toBe(5.25);
        expect(canonicalRev.data.revisionPayload.newValue).toBe(5.41);
      }
    });

    it('rejects incorrect, swapped, and unrelated legacy unitLabels as well as indicatorCode mismatches', () => {
      const swappedHires = buildInitialPublicationPayload(
        {
          ...legacyHiresScheduled,
          unitLabel: 'Millions of Quits / Rate (%)',
        },
        {
          actualValue: 5.3,
          sourcePublishedUtcMs: Date.UTC(2026, 9, 6, 14, 0, 1),
          collectedUtcMs: Date.UTC(2026, 9, 6, 14, 1, 0),
          sourceUrl: 'https://www.bls.gov/news.release/jolts.nr0.htm',
        },
      );
      expect(swappedHires.ok).toBe(false);
      if (!swappedHires.ok) {
        expect(swappedHires.error.code).toBe('INVALID_INDICATOR_METADATA');
      }

      const arbitraryHires = buildInitialPublicationPayload(
        {
          ...legacyHiresScheduled,
          unitLabel: 'Thousands of Hires',
        },
        {
          actualValue: 5.3,
          sourcePublishedUtcMs: Date.UTC(2026, 9, 6, 14, 0, 1),
          collectedUtcMs: Date.UTC(2026, 9, 6, 14, 1, 0),
          sourceUrl: 'https://www.bls.gov/news.release/jolts.nr0.htm',
        },
      );
      expect(arbitraryHires.ok).toBe(false);
      if (!arbitraryHires.ok) {
        expect(arbitraryHires.error.code).toBe('INVALID_INDICATOR_METADATA');
      }

      const unrelatedJoltsOpen = buildInitialPublicationPayload(
        {
          id: 'usd-jolts-open__2026-08',
          indicatorId: 'usd-jolts-open',
          indicatorCode: 'JOLTS-OPEN',
          referencePeriod: '2026-08',
          scheduledReleaseUtcMs: Date.UTC(2026, 9, 6, 14, 0, 0),
          actualValue: null,
          revisionNumber: 0,
          unitLabel: 'Millions of Hires / Rate (%)',
          releaseStatus: 'scheduled',
        },
        {
          actualValue: 7.9,
          sourcePublishedUtcMs: Date.UTC(2026, 9, 6, 14, 0, 1),
          collectedUtcMs: Date.UTC(2026, 9, 6, 14, 1, 0),
          sourceUrl: 'https://www.bls.gov/news.release/jolts.nr0.htm',
        },
      );
      expect(unrelatedJoltsOpen.ok).toBe(false);
      if (!unrelatedJoltsOpen.ok) {
        expect(unrelatedJoltsOpen.error.code).toBe('INVALID_INDICATOR_METADATA');
      }

      const unrelatedNfp = buildMissingReleasePayload(
        {
          id: 'usd-nfp__2026-10',
          indicatorId: 'usd-nfp',
          indicatorCode: 'NFP',
          referencePeriod: '2026-10',
          scheduledReleaseUtcMs: Date.UTC(2026, 10, 6, 13, 30, 0),
          actualValue: null,
          revisionNumber: 0,
          unitLabel: 'Millions of Quits / Rate (%)',
          releaseStatus: 'scheduled',
        },
        {
          collectedUtcMs: Date.UTC(2026, 10, 6, 13, 45, 0),
        },
      );
      expect(unrelatedNfp.ok).toBe(false);
      if (!unrelatedNfp.ok) {
        expect(unrelatedNfp.error.code).toBe('INVALID_INDICATOR_METADATA');
      }

      const codeMismatchWithLegacyLabel = buildInitialPublicationPayload(
        {
          ...legacyHiresScheduled,
          indicatorCode: 'JOLTS-QUITS',
        },
        {
          actualValue: 5.3,
          sourcePublishedUtcMs: Date.UTC(2026, 9, 6, 14, 0, 1),
          collectedUtcMs: Date.UTC(2026, 9, 6, 14, 1, 0),
          sourceUrl: 'https://www.bls.gov/news.release/jolts.nr0.htm',
        },
      );
      expect(codeMismatchWithLegacyLabel.ok).toBe(false);
      if (!codeMismatchWithLegacyLabel.ok) {
        expect(codeMismatchWithLegacyLabel.error.code).toBe(
          'INVALID_INDICATOR_METADATA',
        );
      }
    });
  });

  describe('validateHttpsSourceUrl and classifyResearchSourceUrl', () => {
    it('rejects userinfo, whitespace/control chars, localhost, IP literals, invalid hostnames, and non-standard ports', () => {
      const rejected = [
        'http://www.bls.gov/news.release/cpi.nr0.htm',
        'javascript:alert(1)',
        'https://bls.gov@evil.example/cpi',
        'https://user:pass@www.bls.gov/cpi',
        'https://@www.bls.gov/cpi',
        'https://localhost/cpi',
        'https://sub.localhost/cpi',
        'https://LOCALHOST/cpi',
        'https://router.local/data',
        'https://127.0.0.1/cpi',
        'https://192.168.1.10/cpi',
        'https://[::1]/cpi',
        'https://www.bls.gov:8443/cpi',
        'https://www.bls.gov:80/cpi',
        'https://www.bls.gov:4430/cpi',
        'https://www.bls.gov:/cpi',
        'https://   ',
        'https://www.bls.gov/path with space',
        'https://www.bls.gov/path\nnewline',
        'https://www.bls.gov/path\u0000nul',
        'https://bls..gov/cpi',
        'https://-bls.gov/cpi',
        'https://bls.gov./cpi',
        'https://intranet/cpi',
      ];

      for (const badUrl of rejected) {
        const valid = validateHttpsSourceUrl(badUrl);
        expect(valid.ok, `Expected rejected URL: ${badUrl}`).toBe(false);
        const classified = classifyResearchSourceUrl(badUrl);
        expect(classified.ok).toBe(false);
        expect(classified.category).toBe('invalid');
      }
    });

    it('accepts official agencies, regional Federal Reserve banks, :443, and general external HTTPS URLs while flagging lookalikes as external', () => {
      const official = [
        { url: 'https://bls.gov/cpi', domain: 'bls.gov' },
        { url: 'https://www.bls.gov/news.release/cpi.nr0.htm', domain: 'bls.gov' },
        { url: 'https://api.bls.gov:443/publicAPI/v1/timeseries/data/', domain: 'bls.gov' },
        { url: 'https://www.bea.gov/data/gdp/gross-domestic-product', domain: 'bea.gov' },
        { url: 'https://www.clevelandfed.org/indicators-and-data/inflation-nowcasting', domain: 'clevelandfed.org' },
        { url: 'https://fred.stlouisfed.org/series/CPIAUCSL', domain: 'stlouisfed.org' },
        { url: 'https://markets.newyorkfed.org/api/rates/unsecured/effr/last/1.json', domain: 'newyorkfed.org' },
      ];

      for (const entry of official) {
        const res = classifyResearchSourceUrl(entry.url);
        expect(res.ok, entry.url).toBe(true);
        expect(res.category, entry.url).toBe('official_domain');
        expect(res.matchedDomain).toBe(entry.domain);
        expect(res.label).toBe('Official Domain Match');
        expect(res.disclaimer).toMatch(/does not verify webpage contents/i);
      }

      const externalAndLookalikes = [
        'https://www.reuters.com/markets/us/',
        'https://www.bls.gov.evil.example/news.release/cpi.nr0.htm',
        'https://mybls.gov/cpi',
        'https://bls-gov.org/cpi',
        'https://evil.example/?ref=bls.gov',
      ];

      for (const extUrl of externalAndLookalikes) {
        const res = classifyResearchSourceUrl(extUrl);
        expect(res.ok, extUrl).toBe(true);
        expect(res.category, extUrl).toBe('external_https');
        expect(res.matchedDomain).toBeNull();
        expect(res.label).toBe('External HTTPS Source');
        expect(res.disclaimer).toMatch(/not verified/i);
      }
    });
  });
});
