import { describe, expect, it } from 'vitest';
import {
  assessPublicationTimestampPlausibility,
  convertEasternWallClockToUtc,
  formatUtcMsToEasternReleaseTime,
  parseExplicitUtcOrOffsetTimestamp,
  RELEASE_TIMEZONE_IANA,
} from '../releaseTimezoneService';

describe('releaseTimezoneService — IANA America/New_York Safety', () => {
  it('converts EST (UTC-5) winter economic release times accurately', () => {
    // January 2026 NFP release: 08:30:00 EST => 13:30:00Z
    const nfpWinter = convertEasternWallClockToUtc('2026-01-09 08:30:00');
    expect(nfpWinter.ok).toBe(true);
    if (nfpWinter.ok) {
      expect(nfpWinter.timezone).toBe(RELEASE_TIMEZONE_IANA);
      expect(nfpWinter.abbreviation).toBe('EST');
      expect(nfpWinter.utcOffset).toBe('-05:00');
      expect(nfpWinter.utcOffsetMinutes).toBe(-300);
      expect(nfpWinter.utcIso).toBe('2026-01-09T13:30:00.000Z');
      expect(nfpWinter.easternIso).toBe('2026-01-09T08:30:00-05:00');
    }

    // FOMC January meeting: 14:00 EST => 19:00Z
    const fomcWinter = convertEasternWallClockToUtc('2026-01-28T14:00');
    expect(fomcWinter.ok).toBe(true);
    if (fomcWinter.ok) {
      expect(fomcWinter.abbreviation).toBe('EST');
      expect(fomcWinter.utcIso).toBe('2026-01-28T19:00:00.000Z');
    }
  });

  it('converts EDT (UTC-4) summer economic release times accurately', () => {
    // July 2026 CPI release: 08:30:00 EDT => 12:30:00Z
    const cpiSummer = convertEasternWallClockToUtc('2026-07-15 08:30:00');
    expect(cpiSummer.ok).toBe(true);
    if (cpiSummer.ok) {
      expect(cpiSummer.abbreviation).toBe('EDT');
      expect(cpiSummer.utcOffset).toBe('-04:00');
      expect(cpiSummer.utcOffsetMinutes).toBe(-240);
      expect(cpiSummer.utcIso).toBe('2026-07-15T12:30:00.000Z');
      expect(cpiSummer.easternIso).toBe('2026-07-15T08:30:00-04:00');
    }
  });

  it('handles exact spring-forward and fall-back DST transition days accurately', () => {
    // US Spring Forward 2026: Sunday March 8 at 02:00 EST -> 03:00 EDT
    // 01:59:59 is EST (-05:00 => 06:59:59Z)
    const beforeSpring = convertEasternWallClockToUtc('2026-03-08 01:59:59');
    expect(beforeSpring.ok).toBe(true);
    if (beforeSpring.ok) {
      expect(beforeSpring.abbreviation).toBe('EST');
      expect(beforeSpring.utcIso).toBe('2026-03-08T06:59:59.000Z');
    }

    // 03:00:00 is EDT (-04:00 => 07:00:00Z)
    const atSpringJump = convertEasternWallClockToUtc('2026-03-08 03:00:00');
    expect(atSpringJump.ok).toBe(true);
    if (atSpringJump.ok) {
      expect(atSpringJump.abbreviation).toBe('EDT');
      expect(atSpringJump.utcIso).toBe('2026-03-08T07:00:00.000Z');
    }

    // 02:30:00 on 2026-03-08 NEVER EXISTED in America/New_York -> must reject
    const springGap = convertEasternWallClockToUtc('2026-03-08 02:30:00');
    expect(springGap.ok).toBe(false);
    if (!springGap.ok) {
      expect(springGap.code).toBe('NON_EXISTENT_DST_TIME');
    }

    // US Fall Back 2026: Sunday November 1 at 02:00 EDT -> 01:00 EST
    // 01:30:00 occurs twice -> reject by default
    const ambiguousFall = convertEasternWallClockToUtc('2026-11-01 01:30:00');
    expect(ambiguousFall.ok).toBe(false);
    if (!ambiguousFall.ok) {
      expect(ambiguousFall.code).toBe('AMBIGUOUS_DST_TIME');
    }

    // Explicit disambiguation resolves exact first (EDT) or second (EST) occurrence
    const fallEdt = convertEasternWallClockToUtc('2026-11-01 01:30:00', {
      disambiguation: 'prefer_edt',
    });
    expect(fallEdt.ok).toBe(true);
    if (fallEdt.ok) {
      expect(fallEdt.abbreviation).toBe('EDT');
      expect(fallEdt.utcIso).toBe('2026-11-01T05:30:00.000Z');
    }

    const fallEst = convertEasternWallClockToUtc('2026-11-01 01:30:00', {
      disambiguation: 'prefer_est',
    });
    expect(fallEst.ok).toBe(true);
    if (fallEst.ok) {
      expect(fallEst.abbreviation).toBe('EST');
      expect(fallEst.utcIso).toBe('2026-11-01T06:30:00.000Z');
    }
  });

  it('rejects invalid calendar dates, impossible times, and strings with conflicting timezone suffixes', () => {
    // 2026 is not a leap year; 2024 is a leap year
    const invalidFeb29 = convertEasternWallClockToUtc('2026-02-29 08:30:00');
    expect(invalidFeb29.ok).toBe(false);
    if (!invalidFeb29.ok) {
      expect(invalidFeb29.code).toBe('INVALID_CALENDAR_DATE');
    }

    const validLeap2024 = convertEasternWallClockToUtc('2024-02-29 08:30:00');
    expect(validLeap2024.ok).toBe(true);
    if (validLeap2024.ok) {
      expect(validLeap2024.abbreviation).toBe('EST');
      expect(validLeap2024.utcIso).toBe('2024-02-29T13:30:00.000Z');
    }

    const invalidHour = convertEasternWallClockToUtc({
      year: 2026,
      month: 5,
      day: 10,
      hour: 24,
      minute: 0,
    });
    expect(invalidHour.ok).toBe(false);
    if (!invalidHour.ok) {
      expect(invalidHour.code).toBe('INVALID_TIME_OF_DAY');
    }

    const trailingZRejected = convertEasternWallClockToUtc(
      '2026-07-15T08:30:00Z',
    );
    expect(trailingZRejected.ok).toBe(false);
    if (!trailingZRejected.ok) {
      expect(trailingZRejected.code).toBe('INVALID_FORMAT');
    }
  });

  it('formats UTC epoch milliseconds back to Eastern time accurately across EST/EDT boundaries', () => {
    const winterEastern = formatUtcMsToEasternReleaseTime(
      Date.UTC(2026, 10, 6, 13, 30, 0),
    );
    expect(winterEastern.ok).toBe(true);
    if (winterEastern.ok) {
      expect(winterEastern.abbreviation).toBe('EST');
      expect(winterEastern.easternIso).toBe('2026-11-06T08:30:00-05:00');
    }

    const summerEastern = formatUtcMsToEasternReleaseTime(
      Date.UTC(2026, 6, 15, 12, 30, 0),
    );
    expect(summerEastern.ok).toBe(true);
    if (summerEastern.ok) {
      expect(summerEastern.abbreviation).toBe('EDT');
      expect(summerEastern.easternIso).toBe('2026-07-15T08:30:00-04:00');
    }

    const invalidUtc = formatUtcMsToEasternReleaseTime(Number.NaN);
    expect(invalidUtc.ok).toBe(false);
    if (!invalidUtc.ok) {
      expect(invalidUtc.code).toBe('INVALID_UTC_TIMESTAMP');
    }
  });

  it('accepts valid UTC ISO timestamps with and without fractional seconds', () => {
    const wholeSecond = parseExplicitUtcOrOffsetTimestamp('2026-10-02T12:30:00Z');
    expect(wholeSecond.ok).toBe(true);
    if (wholeSecond.ok) {
      expect(wholeSecond.utcMs).toBe(Date.UTC(2026, 9, 2, 12, 30, 0));
      expect(wholeSecond.utcIso).toBe('2026-10-02T12:30:00.000Z');
      expect(wholeSecond.abbreviation).toBe('EDT');
      expect(wholeSecond.easternLabel).toBe('2026-10-02 08:30 EDT (-04:00)');
    }

    const zeroMillis = parseExplicitUtcOrOffsetTimestamp('2026-10-02T12:30:00.000Z');
    expect(zeroMillis.ok).toBe(true);
    if (zeroMillis.ok) {
      expect(zeroMillis.utcMs).toBe(Date.UTC(2026, 9, 2, 12, 30, 0, 0));
      expect(zeroMillis.utcIso).toBe('2026-10-02T12:30:00.000Z');
    }

    const subSecond = parseExplicitUtcOrOffsetTimestamp('2026-11-12T13:30:00.25z');
    expect(subSecond.ok).toBe(true);
    if (subSecond.ok) {
      expect(subSecond.utcMs).toBe(Date.UTC(2026, 10, 12, 13, 30, 0, 250));
      expect(subSecond.utcIso).toBe('2026-11-12T13:30:00.250Z');
      expect(subSecond.abbreviation).toBe('EST');
      expect(subSecond.easternLabel).toBe('2026-11-12 08:30 EST (-05:00)');
    }

    const minutePrecision = parseExplicitUtcOrOffsetTimestamp('2026-11-12T13:30Z');
    expect(minutePrecision.ok).toBe(true);
    if (minutePrecision.ok) {
      expect(minutePrecision.utcMs).toBe(Date.UTC(2026, 10, 12, 13, 30, 0));
    }
  });

  it('accepts valid positive and negative numeric timezone offsets and converts to UTC', () => {
    const negativeEdt = parseExplicitUtcOrOffsetTimestamp(
      '2026-07-15T08:30:00-04:00',
    );
    expect(negativeEdt.ok).toBe(true);
    if (negativeEdt.ok) {
      expect(negativeEdt.utcMs).toBe(Date.UTC(2026, 6, 15, 12, 30, 0));
      expect(negativeEdt.utcIso).toBe('2026-07-15T12:30:00.000Z');
      expect(negativeEdt.abbreviation).toBe('EDT');
      expect(negativeEdt.sourceOffsetMinutes).toBe(-240);
    }

    const negativeEst = parseExplicitUtcOrOffsetTimestamp(
      '2026-11-06T08:30:00-05:00',
    );
    expect(negativeEst.ok).toBe(true);
    if (negativeEst.ok) {
      expect(negativeEst.utcMs).toBe(Date.UTC(2026, 10, 6, 13, 30, 0));
      expect(negativeEst.utcIso).toBe('2026-11-06T13:30:00.000Z');
      expect(negativeEst.abbreviation).toBe('EST');
      expect(negativeEst.sourceOffsetMinutes).toBe(-300);
    }

    const positiveHalfHour = parseExplicitUtcOrOffsetTimestamp(
      '2026-10-02T18:00:00.500+05:30',
    );
    expect(positiveHalfHour.ok).toBe(true);
    if (positiveHalfHour.ok) {
      expect(positiveHalfHour.utcMs).toBe(Date.UTC(2026, 9, 2, 12, 30, 0, 500));
      expect(positiveHalfHour.utcIso).toBe('2026-10-02T12:30:00.500Z');
      expect(positiveHalfHour.sourceOffsetMinutes).toBe(330);
    }

    const maxPositiveOffset = parseExplicitUtcOrOffsetTimestamp(
      '2026-10-03T02:30:00+14:00',
    );
    expect(maxPositiveOffset.ok).toBe(true);
    if (maxPositiveOffset.ok) {
      expect(maxPositiveOffset.utcMs).toBe(Date.UTC(2026, 9, 2, 12, 30, 0));
    }

    const negativeTwelve = parseExplicitUtcOrOffsetTimestamp(
      '2026-10-02T00:30:00-12:00',
    );
    expect(negativeTwelve.ok).toBe(true);
    if (negativeTwelve.ok) {
      expect(negativeTwelve.utcMs).toBe(Date.UTC(2026, 9, 2, 12, 30, 0));
    }
  });

  it('rejects timestamps missing explicit timezone suffixes so Eastern times are never treated as UTC', () => {
    for (const bareInput of [
      '2026-10-02 08:30',
      '2026-10-02 08:30:00',
      '2026-10-02T08:30:00',
      '2026-10-02T12:30:00.000',
    ]) {
      const result = parseExplicitUtcOrOffsetTimestamp(bareInput);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe('MISSING_TIMEZONE');
      }
    }
  });

  it('rejects invalid calendar dates, out-of-range times, malformed strings, and out-of-range offsets', () => {
    const nonLeapFeb29 = parseExplicitUtcOrOffsetTimestamp(
      '2026-02-29T12:00:00Z',
    );
    expect(nonLeapFeb29.ok).toBe(false);
    if (!nonLeapFeb29.ok) {
      expect(nonLeapFeb29.code).toBe('INVALID_CALENDAR_DATE');
    }

    const invalidApril31 = parseExplicitUtcOrOffsetTimestamp(
      '2026-04-31T12:00:00Z',
    );
    expect(invalidApril31.ok).toBe(false);
    if (!invalidApril31.ok) {
      expect(invalidApril31.code).toBe('INVALID_CALENDAR_DATE');
    }

    const invalidHour = parseExplicitUtcOrOffsetTimestamp(
      '2026-10-02T24:00:00Z',
    );
    expect(invalidHour.ok).toBe(false);
    if (!invalidHour.ok) {
      expect(invalidHour.code).toBe('INVALID_TIME_OF_DAY');
    }

    for (const badOffset of [
      '2026-10-02T12:30:00+15:00',
      '2026-10-02T12:30:00-15:00',
      '2026-10-02T12:30:00+14:30',
      '2026-10-02T12:30:00+05:60',
      '2026-10-02T12:30:00+25:00',
    ]) {
      const res = parseExplicitUtcOrOffsetTimestamp(badOffset);
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.code).toBe('INVALID_UTC_OFFSET');
      }
    }

    for (const malformed of [
      '2026-10-02T12:30:00.Z',
      '2026-10-02 08:30 ET',
      '2026-10-02T12:30:00+05',
      'not-a-timestamp',
    ]) {
      const res = parseExplicitUtcOrOffsetTimestamp(malformed);
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.code).toBe('INVALID_FORMAT');
      }
    }

    const empty = parseExplicitUtcOrOffsetTimestamp('   ');
    expect(empty.ok).toBe(false);
    if (!empty.ok) {
      expect(empty.code).toBe('EMPTY_TIMESTAMP');
    }
  });

  describe('assessPublicationTimestampPlausibility', () => {
    it('returns no warnings for valid timestamps within expected tolerance', () => {
      const scheduledEdt = Date.UTC(2026, 9, 2, 12, 30, 0); // 08:30 EDT
      const nowUtc = Date.UTC(2026, 9, 2, 12, 40, 0);

      const exact = assessPublicationTimestampPlausibility({
        sourcePublishedUtcMs: scheduledEdt,
        scheduledReleaseUtcMs: scheduledEdt,
        nowUtcMs: nowUtc,
        workflowType: 'initial_publish',
      });
      expect(exact.hasWarnings).toBe(false);
      expect(exact.hasHighSeverityWarnings).toBe(false);
      expect(exact.requiresAcknowledgment).toBe(false);
      expect(exact.acknowledgmentSignature).toBeNull();
      expect(exact.warnings).toEqual([]);

      // 15 minutes late (right at boundary, not > 15m) and +60s clock skew (right at boundary)
      const boundary = assessPublicationTimestampPlausibility({
        sourcePublishedUtcMs: scheduledEdt + 15 * 60_000,
        scheduledReleaseUtcMs: scheduledEdt,
        nowUtcMs: scheduledEdt + 15 * 60_000 - 60_000,
        workflowType: 'initial_publish',
      });
      expect(boundary.hasWarnings).toBe(false);
      expect(boundary.requiresAcknowledgment).toBe(false);
    });

    it('flags 4-hour and 5-hour early timestamps as high-severity ET-as-UTC mistakes', () => {
      // EDT example: 08:30 EDT = 12:30Z, mistakenly entered as 08:30Z (-4h)
      const scheduledEdt = Date.UTC(2026, 6, 15, 12, 30, 0);
      const nowEdt = Date.UTC(2026, 6, 15, 13, 0, 0);
      const edtAsUtc = assessPublicationTimestampPlausibility({
        sourcePublishedUtcMs: Date.UTC(2026, 6, 15, 8, 30, 0),
        scheduledReleaseUtcMs: scheduledEdt,
        nowUtcMs: nowEdt,
        workflowType: 'initial_publish',
      });
      expect(edtAsUtc.hasHighSeverityWarnings).toBe(true);
      expect(edtAsUtc.requiresAcknowledgment).toBe(true);
      expect(edtAsUtc.warnings.map((w) => w.code)).toContain(
        'ET_AS_UTC_OFFSET_SUSPECTED',
      );
      expect(edtAsUtc.warnings.map((w) => w.code)).toContain(
        'BEFORE_SCHEDULED_RELEASE',
      );
      expect(
        edtAsUtc.warnings.find((w) => w.code === 'ET_AS_UTC_OFFSET_SUSPECTED')
          ?.severity,
      ).toBe('high');

      // EST example: 08:30 EST = 13:30Z, mistakenly entered as 08:30Z (-5h)
      const scheduledEst = Date.UTC(2026, 10, 12, 13, 30, 0);
      const nowEst = Date.UTC(2026, 10, 12, 14, 0, 0);
      const estAsUtc = assessPublicationTimestampPlausibility({
        sourcePublishedUtcMs: Date.UTC(2026, 10, 12, 8, 30, 0),
        scheduledReleaseUtcMs: scheduledEst,
        nowUtcMs: nowEst,
        workflowType: 'initial_publish',
      });
      expect(estAsUtc.hasHighSeverityWarnings).toBe(true);
      expect(estAsUtc.requiresAcknowledgment).toBe(true);
      expect(estAsUtc.warnings.map((w) => w.code)).toContain(
        'ET_AS_UTC_OFFSET_SUSPECTED',
      );
      expect(estAsUtc.warnings.map((w) => w.code)).toContain(
        'BEFORE_SCHEDULED_RELEASE',
      );
    });

    it('flags other timestamps earlier than scheduledReleaseUtc as high-severity without ET-as-UTC false positive', () => {
      const scheduled = Date.UTC(2026, 10, 12, 13, 30, 0);
      const nowUtc = Date.UTC(2026, 10, 12, 14, 0, 0);

      const earlyFiveMin = assessPublicationTimestampPlausibility({
        sourcePublishedUtcMs: scheduled - 5 * 60_000,
        scheduledReleaseUtcMs: scheduled,
        nowUtcMs: nowUtc,
        workflowType: 'initial_publish',
      });

      expect(earlyFiveMin.hasHighSeverityWarnings).toBe(true);
      expect(earlyFiveMin.requiresAcknowledgment).toBe(true);
      expect(earlyFiveMin.warnings.map((w) => w.code)).toEqual([
        'BEFORE_SCHEDULED_RELEASE',
      ]);
      expect(earlyFiveMin.warnings[0].severity).toBe('high');
    });

    it('flags initial publications > 15 minutes after scheduled time as advisory warning without blocking acknowledgment', () => {
      const scheduled = Date.UTC(2026, 10, 12, 13, 30, 0);
      const delayed22m = scheduled + 22 * 60_000;
      const nowUtc = Date.UTC(2026, 10, 12, 14, 30, 0);

      const assessment = assessPublicationTimestampPlausibility({
        sourcePublishedUtcMs: delayed22m,
        scheduledReleaseUtcMs: scheduled,
        nowUtcMs: nowUtc,
        workflowType: 'initial_publish',
      });

      expect(assessment.hasWarnings).toBe(true);
      expect(assessment.hasHighSeverityWarnings).toBe(false);
      expect(assessment.requiresAcknowledgment).toBe(false);
      expect(assessment.acknowledgmentSignature).toBeNull();
      expect(assessment.warnings).toHaveLength(1);
      expect(assessment.warnings[0].code).toBe('DELAYED_INITIAL_PUBLICATION');
      expect(assessment.warnings[0].severity).toBe('warning');
    });

    it('flags publication timestamps > 60 seconds in the future as high-severity', () => {
      const scheduled = Date.UTC(2026, 10, 12, 13, 30, 0);
      const nowUtc = Date.UTC(2026, 10, 12, 13, 35, 0);
      const futureTs = nowUtc + 90_000;

      const assessment = assessPublicationTimestampPlausibility({
        sourcePublishedUtcMs: futureTs,
        scheduledReleaseUtcMs: scheduled,
        nowUtcMs: nowUtc,
        workflowType: 'initial_publish',
      });

      expect(assessment.hasHighSeverityWarnings).toBe(true);
      expect(assessment.requiresAcknowledgment).toBe(true);
      expect(assessment.warnings.map((w) => w.code)).toContain(
        'FUTURE_PUBLICATION_TIMESTAMP',
      );
      expect(
        assessment.warnings.find(
          (w) => w.code === 'FUTURE_PUBLICATION_TIMESTAMP',
        )?.severity,
      ).toBe('high');
    });

    it('applies revision rules without expecting proximity to scheduledReleaseUtc while still catching future and pre-schedule timestamps', () => {
      const scheduled = Date.UTC(2026, 9, 2, 12, 30, 0); // Oct 2
      const revision4hLaterSameDay = scheduled + 4 * 60 * 60_000;
      const revisionTwoMonthsLater = Date.UTC(2026, 11, 4, 13, 30, 0); // Dec 4
      const nowUtc = Date.UTC(2026, 11, 16, 15, 0, 0);

      // +4h and +2 months revisions produce NO warnings
      const sameDayRev = assessPublicationTimestampPlausibility({
        sourcePublishedUtcMs: revision4hLaterSameDay,
        scheduledReleaseUtcMs: scheduled,
        nowUtcMs: nowUtc,
        workflowType: 'revision',
      });
      expect(sameDayRev.hasWarnings).toBe(false);
      expect(sameDayRev.requiresAcknowledgment).toBe(false);

      const benchmarkRev = assessPublicationTimestampPlausibility({
        sourcePublishedUtcMs: revisionTwoMonthsLater,
        scheduledReleaseUtcMs: scheduled,
        nowUtcMs: nowUtc,
        workflowType: 'revision',
      });
      expect(benchmarkRev.hasWarnings).toBe(false);
      expect(benchmarkRev.requiresAcknowledgment).toBe(false);

      // Future revision -> high severity
      const futureRev = assessPublicationTimestampPlausibility({
        sourcePublishedUtcMs: nowUtc + 120_000,
        scheduledReleaseUtcMs: scheduled,
        nowUtcMs: nowUtc,
        workflowType: 'revision',
      });
      expect(futureRev.requiresAcknowledgment).toBe(true);
      expect(futureRev.warnings.map((w) => w.code)).toEqual([
        'FUTURE_PUBLICATION_TIMESTAMP',
      ]);

      // Pre-schedule (-4h) revision -> high severity
      const earlyRev = assessPublicationTimestampPlausibility({
        sourcePublishedUtcMs: scheduled - 4 * 60 * 60_000,
        scheduledReleaseUtcMs: scheduled,
        nowUtcMs: nowUtc,
        workflowType: 'revision',
      });
      expect(earlyRev.requiresAcknowledgment).toBe(true);
      expect(earlyRev.warnings.map((w) => w.code)).toContain(
        'ET_AS_UTC_OFFSET_SUSPECTED',
      );
      expect(earlyRev.warnings.map((w) => w.code)).toContain(
        'BEFORE_SCHEDULED_RELEASE',
      );
    });
  });
});
