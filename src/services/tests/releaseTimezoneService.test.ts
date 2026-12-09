import { describe, expect, it } from 'vitest';
import {
  convertEasternWallClockToUtc,
  formatUtcMsToEasternReleaseTime,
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
});
