/**
 * Pure IANA America/New_York release-time conversion utility.
 *
 * Handles EST (UTC-5) and EDT (UTC-4) across DST transitions using
 * Intl.DateTimeFormat without external dependencies or network calls.
 * Rejects invalid calendar dates, non-existent spring-forward gap times,
 * and un-disambiguated fall-back repeated hours.
 */

export const RELEASE_TIMEZONE_IANA = 'America/New_York' as const;

export type EasternZoneAbbreviation = 'EST' | 'EDT';

export type EasternUtcOffsetLabel = '-05:00' | '-04:00';

export type DstDisambiguationPolicy = 'reject' | 'prefer_edt' | 'prefer_est';

export interface EasternWallClockComponents {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second?: number;
}

export interface NormalizedEasternWallClock {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

export interface ConvertEasternTimeOptions {
  disambiguation?: DstDisambiguationPolicy;
}

export type EasternConversionErrorCode =
  | 'INVALID_FORMAT'
  | 'INVALID_CALENDAR_DATE'
  | 'INVALID_TIME_OF_DAY'
  | 'NON_EXISTENT_DST_TIME'
  | 'AMBIGUOUS_DST_TIME'
  | 'INVALID_UTC_TIMESTAMP';

export interface EasternReleaseTimeConversionSuccess {
  ok: true;
  timezone: typeof RELEASE_TIMEZONE_IANA;
  abbreviation: EasternZoneAbbreviation;
  utcOffset: EasternUtcOffsetLabel;
  utcOffsetMinutes: -300 | -240;
  utcMs: number;
  utcIso: string;
  easternIso: string;
  components: NormalizedEasternWallClock;
}

export interface EasternReleaseTimeConversionFailure {
  ok: false;
  code: EasternConversionErrorCode;
  message: string;
}

export type EasternReleaseTimeConversionResult =
  | EasternReleaseTimeConversionSuccess
  | EasternReleaseTimeConversionFailure;

const MIN_SUPPORTED_YEAR = 1970;
const MAX_SUPPORTED_YEAR = 2100;
const EDT_UTC_OFFSET_MINUTES = -240;
const EST_UTC_OFFSET_MINUTES = -300;
const HOUR_MS = 3_600_000;

const EASTERN_WALL_CLOCK_STRING_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/;

const easternFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: RELEASE_TIMEZONE_IANA,
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

export function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

export function getDaysInCalendarMonth(year: number, month: number): number {
  switch (month) {
    case 1:
    case 3:
    case 5:
    case 7:
    case 8:
    case 10:
    case 12:
      return 31;
    case 4:
    case 6:
    case 9:
    case 11:
      return 30;
    case 2:
      return isLeapYear(year) ? 29 : 28;
    default:
      return 0;
  }
}

function formatEasternWallClockParts(
  utcMs: number,
): NormalizedEasternWallClock | null {
  if (!Number.isFinite(utcMs)) {
    return null;
  }

  const parts = easternFormatter.formatToParts(new Date(utcMs));
  const lookup = new Map<string, string>();
  for (const part of parts) {
    if (part.type !== 'literal') {
      lookup.set(part.type, part.value);
    }
  }

  const year = Number(lookup.get('year'));
  const month = Number(lookup.get('month'));
  const day = Number(lookup.get('day'));
  let hour = Number(lookup.get('hour'));
  const minute = Number(lookup.get('minute'));
  const second = Number(lookup.get('second'));

  if (hour === 24) {
    hour = 0;
  }

  if (
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    !Number.isInteger(day) ||
    !Number.isInteger(hour) ||
    !Number.isInteger(minute) ||
    !Number.isInteger(second)
  ) {
    return null;
  }

  return { year, month, day, hour, minute, second };
}

function wallClockEquals(
  a: NormalizedEasternWallClock,
  b: NormalizedEasternWallClock,
): boolean {
  return (
    a.year === b.year &&
    a.month === b.month &&
    a.day === b.day &&
    a.hour === b.hour &&
    a.minute === b.minute &&
    a.second === b.second
  );
}

function formatEasternIso(
  components: NormalizedEasternWallClock,
  utcOffset: EasternUtcOffsetLabel,
): string {
  return `${components.year}-${pad2(components.month)}-${pad2(components.day)}T${pad2(components.hour)}:${pad2(components.minute)}:${pad2(components.second)}${utcOffset}`;
}

export function parseEasternWallClockString(
  rawInput: string,
):
  | { ok: true; components: NormalizedEasternWallClock }
  | EasternReleaseTimeConversionFailure {
  if (typeof rawInput !== 'string') {
    return {
      ok: false,
      code: 'INVALID_FORMAT',
      message: 'Eastern wall-clock release input must be a string.',
    };
  }

  const trimmed = rawInput.trim();
  const match = EASTERN_WALL_CLOCK_STRING_PATTERN.exec(trimmed);
  if (!match) {
    return {
      ok: false,
      code: 'INVALID_FORMAT',
      message: `Invalid America/New_York wall-clock string "${trimmed}". Expected "YYYY-MM-DD HH:mm" or "YYYY-MM-DDTHH:mm[:ss]" without trailing UTC or offset suffixes.`,
    };
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = match[6] !== undefined ? Number(match[6]) : 0;

  return validateEasternWallClockComponents({
    year,
    month,
    day,
    hour,
    minute,
    second,
  });
}

export function validateEasternWallClockComponents(
  input: EasternWallClockComponents,
):
  | { ok: true; components: NormalizedEasternWallClock }
  | EasternReleaseTimeConversionFailure {
  const { year, month, day, hour, minute } = input;
  const second = input.second ?? 0;

  if (
    !Number.isInteger(year) ||
    year < MIN_SUPPORTED_YEAR ||
    year > MAX_SUPPORTED_YEAR
  ) {
    return {
      ok: false,
      code: 'INVALID_CALENDAR_DATE',
      message: `Release year "${String(year)}" is outside the supported range (${MIN_SUPPORTED_YEAR}–${MAX_SUPPORTED_YEAR}).`,
    };
  }

  if (!Number.isInteger(month) || month < 1 || month > 12) {
    return {
      ok: false,
      code: 'INVALID_CALENDAR_DATE',
      message: `Invalid calendar month "${String(month)}" (expected 1–12).`,
    };
  }

  const maxDay = getDaysInCalendarMonth(year, month);
  if (!Number.isInteger(day) || day < 1 || day > maxDay) {
    return {
      ok: false,
      code: 'INVALID_CALENDAR_DATE',
      message: `Invalid calendar day "${String(day)}" for ${year}-${pad2(month)} (max ${maxDay}).`,
    };
  }

  if (
    !Number.isInteger(hour) ||
    hour < 0 ||
    hour > 23 ||
    !Number.isInteger(minute) ||
    minute < 0 ||
    minute > 59 ||
    !Number.isInteger(second) ||
    second < 0 ||
    second > 59
  ) {
    return {
      ok: false,
      code: 'INVALID_TIME_OF_DAY',
      message: `Invalid wall-clock time ${String(hour)}:${String(minute)}:${String(second)} (expected 00:00:00–23:59:59).`,
    };
  }

  return {
    ok: true,
    components: { year, month, day, hour, minute, second },
  };
}

/**
 * Converts an America/New_York wall-clock release date/time to an exact UTC timestamp.
 * Rejects invalid dates, spring-forward gap times, and un-disambiguated fall-back times.
 */
export function convertEasternWallClockToUtc(
  input: string | EasternWallClockComponents,
  options: ConvertEasternTimeOptions = {},
): EasternReleaseTimeConversionResult {
  const validated =
    typeof input === 'string'
      ? parseEasternWallClockString(input)
      : validateEasternWallClockComponents(input);

  if (!validated.ok) {
    return validated;
  }

  const target = validated.components;
  const disambiguation = options.disambiguation ?? 'reject';
  const wallClockAsUtcMs = Date.UTC(
    target.year,
    target.month - 1,
    target.day,
    target.hour,
    target.minute,
    target.second,
  );

  // Check both U.S. Eastern offsets: EDT (UTC-4 => UTC = local + 4h) and EST (UTC-5 => UTC = local + 5h).
  const edtCandidateUtcMs = wallClockAsUtcMs + 4 * HOUR_MS;
  const estCandidateUtcMs = wallClockAsUtcMs + 5 * HOUR_MS;

  const edtRoundTrip = formatEasternWallClockParts(edtCandidateUtcMs);
  const estRoundTrip = formatEasternWallClockParts(estCandidateUtcMs);

  const matchesEdt = edtRoundTrip !== null && wallClockEquals(edtRoundTrip, target);
  const matchesEst = estRoundTrip !== null && wallClockEquals(estRoundTrip, target);

  if (!matchesEdt && !matchesEst) {
    return {
      ok: false,
      code: 'NON_EXISTENT_DST_TIME',
      message: `Wall-clock time ${target.year}-${pad2(target.month)}-${pad2(target.day)} ${pad2(target.hour)}:${pad2(target.minute)}:${pad2(target.second)} does not exist in ${RELEASE_TIMEZONE_IANA} (DST spring-forward gap).`,
    };
  }

  if (matchesEdt && matchesEst) {
    if (disambiguation === 'reject') {
      return {
        ok: false,
        code: 'AMBIGUOUS_DST_TIME',
        message: `Wall-clock time ${target.year}-${pad2(target.month)}-${pad2(target.day)} ${pad2(target.hour)}:${pad2(target.minute)}:${pad2(target.second)} is ambiguous in ${RELEASE_TIMEZONE_IANA} (occurs during both EDT and EST on fall-back transition).`,
      };
    }

    const useEdt = disambiguation === 'prefer_edt';
    const selectedUtcMs = useEdt ? edtCandidateUtcMs : estCandidateUtcMs;
    const abbreviation: EasternZoneAbbreviation = useEdt ? 'EDT' : 'EST';
    const utcOffset: EasternUtcOffsetLabel = useEdt ? '-04:00' : '-05:00';
    const utcOffsetMinutes = useEdt
      ? EDT_UTC_OFFSET_MINUTES
      : EST_UTC_OFFSET_MINUTES;

    return {
      ok: true,
      timezone: RELEASE_TIMEZONE_IANA,
      abbreviation,
      utcOffset,
      utcOffsetMinutes,
      utcMs: selectedUtcMs,
      utcIso: new Date(selectedUtcMs).toISOString(),
      easternIso: formatEasternIso(target, utcOffset),
      components: target,
    };
  }

  const isEdt = matchesEdt;
  const utcMs = isEdt ? edtCandidateUtcMs : estCandidateUtcMs;
  const abbreviation: EasternZoneAbbreviation = isEdt ? 'EDT' : 'EST';
  const utcOffset: EasternUtcOffsetLabel = isEdt ? '-04:00' : '-05:00';
  const utcOffsetMinutes = isEdt
    ? EDT_UTC_OFFSET_MINUTES
    : EST_UTC_OFFSET_MINUTES;

  return {
    ok: true,
    timezone: RELEASE_TIMEZONE_IANA,
    abbreviation,
    utcOffset,
    utcOffsetMinutes,
    utcMs,
    utcIso: new Date(utcMs).toISOString(),
    easternIso: formatEasternIso(target, utcOffset),
    components: target,
  };
}

/**
 * Formats an exact UTC epoch millisecond timestamp into America/New_York
 * wall-clock components with verified EST (-05:00) or EDT (-04:00) offset.
 */
export function formatUtcMsToEasternReleaseTime(
  utcMs: number,
): EasternReleaseTimeConversionResult {
  if (!Number.isFinite(utcMs)) {
    return {
      ok: false,
      code: 'INVALID_UTC_TIMESTAMP',
      message: 'UTC timestamp must be a finite epoch millisecond value.',
    };
  }

  const normalizedUtcMs = Math.trunc(utcMs);
  const parts = formatEasternWallClockParts(normalizedUtcMs);
  if (!parts) {
    return {
      ok: false,
      code: 'INVALID_UTC_TIMESTAMP',
      message: 'Unable to format UTC timestamp into America/New_York.',
    };
  }

  if (parts.year < MIN_SUPPORTED_YEAR || parts.year > MAX_SUPPORTED_YEAR) {
    return {
      ok: false,
      code: 'INVALID_CALENDAR_DATE',
      message: `Formatted year "${parts.year}" is outside the supported range (${MIN_SUPPORTED_YEAR}–${MAX_SUPPORTED_YEAR}).`,
    };
  }

  // Round down utcMs to whole-second boundary to compute exact integer minute offset
  const wholeSecondUtcMs = Math.floor(normalizedUtcMs / 1000) * 1000;
  const wallAsUtcMs = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
  );
  const diffMinutes = Math.round((wallAsUtcMs - wholeSecondUtcMs) / 60_000);

  if (
    diffMinutes !== EDT_UTC_OFFSET_MINUTES &&
    diffMinutes !== EST_UTC_OFFSET_MINUTES
  ) {
    return {
      ok: false,
      code: 'INVALID_UTC_TIMESTAMP',
      message: `Unexpected America/New_York UTC offset (${diffMinutes} minutes) for timestamp ${new Date(normalizedUtcMs).toISOString()}.`,
    };
  }

  const isEdt = diffMinutes === EDT_UTC_OFFSET_MINUTES;
  const abbreviation: EasternZoneAbbreviation = isEdt ? 'EDT' : 'EST';
  const utcOffset: EasternUtcOffsetLabel = isEdt ? '-04:00' : '-05:00';

  return {
    ok: true,
    timezone: RELEASE_TIMEZONE_IANA,
    abbreviation,
    utcOffset,
    utcOffsetMinutes: diffMinutes,
    utcMs: normalizedUtcMs,
    utcIso: new Date(normalizedUtcMs).toISOString(),
    easternIso: formatEasternIso(parts, utcOffset),
    components: parts,
  };
}

export type ExplicitUtcParseErrorCode =
  | 'EMPTY_TIMESTAMP'
  | 'MISSING_TIMEZONE'
  | 'INVALID_FORMAT'
  | 'INVALID_CALENDAR_DATE'
  | 'INVALID_TIME_OF_DAY'
  | 'INVALID_UTC_OFFSET'
  | 'INVALID_UTC_TIMESTAMP';

export interface ExplicitUtcTimestampParseSuccess {
  ok: true;
  utcMs: number;
  utcIso: string;
  easternIso: string;
  easternLabel: string;
  abbreviation: EasternZoneAbbreviation;
  utcOffset: EasternUtcOffsetLabel;
  sourceOffsetLabel: string;
  sourceOffsetMinutes: number;
  easternInfo: EasternReleaseTimeConversionSuccess;
}

export interface ExplicitUtcTimestampParseFailure {
  ok: false;
  code: ExplicitUtcParseErrorCode;
  message: string;
}

export type ExplicitUtcTimestampParseResult =
  | ExplicitUtcTimestampParseSuccess
  | ExplicitUtcTimestampParseFailure;

const MAX_UTC_OFFSET_MINUTES = 14 * 60;

const BARE_ISO_DATETIME_NO_TZ_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})[Tt ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?$/;

const EXPLICIT_UTC_OR_OFFSET_TIMESTAMP_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})[Tt ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?([Zz]|([+-])(\d{2}):?(\d{2}))$/;

export function formatEasternReleaseLabel(
  easternInfo: EasternReleaseTimeConversionSuccess,
): string {
  const { components, abbreviation, utcOffset } = easternInfo;
  const secondsSuffix =
    components.second !== 0 ? `:${pad2(components.second)}` : '';
  return `${components.year}-${pad2(components.month)}-${pad2(components.day)} ${pad2(components.hour)}:${pad2(components.minute)}${secondsSuffix} ${abbreviation} (${utcOffset})`;
}

/**
 * Strictly parses an ISO-8601 timestamp with an explicit 'Z' or numeric UTC offset.
 * Rejects bare timestamps without a timezone suffix so Eastern wall-clock inputs
 * are never silently interpreted as UTC.
 */
export function parseExplicitUtcOrOffsetTimestamp(
  rawInput: string,
): ExplicitUtcTimestampParseResult {
  if (typeof rawInput !== 'string') {
    return {
      ok: false,
      code: 'INVALID_FORMAT',
      message:
        'Publication timestamp must be an ISO-8601 string with explicit "Z" or numeric offset (e.g. 2026-10-02T12:30:00Z).',
    };
  }

  const trimmed = rawInput.trim();
  if (trimmed.length === 0) {
    return {
      ok: false,
      code: 'EMPTY_TIMESTAMP',
      message:
        'Official source publication timestamp (UTC) is required (e.g. 2026-10-02T12:30:00Z).',
    };
  }

  if (BARE_ISO_DATETIME_NO_TZ_PATTERN.test(trimmed)) {
    return {
      ok: false,
      code: 'MISSING_TIMEZONE',
      message:
        'Timestamp must include an explicit timezone suffix ("Z" or "+HH:MM"/"-HH:MM", e.g. 2026-10-02T12:30:00Z). Bare timestamps are rejected so Eastern times are never silently treated as UTC.',
    };
  }

  const match = EXPLICIT_UTC_OR_OFFSET_TIMESTAMP_PATTERN.exec(trimmed);
  if (!match) {
    return {
      ok: false,
      code: 'INVALID_FORMAT',
      message:
        'Use ISO-8601 format with explicit "Z" or numeric offset (e.g. "2026-10-02T12:30:00Z", "2026-10-02T12:30:00.000Z", or "2026-10-02T08:30:00-04:00").',
    };
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = match[6] !== undefined ? Number(match[6]) : 0;
  const fractionalRaw = match[7];
  const millisecond =
    fractionalRaw !== undefined
      ? Number(fractionalRaw.padEnd(3, '0').slice(0, 3))
      : 0;

  if (
    !Number.isInteger(year) ||
    year < MIN_SUPPORTED_YEAR ||
    year > MAX_SUPPORTED_YEAR
  ) {
    return {
      ok: false,
      code: 'INVALID_CALENDAR_DATE',
      message: `Publication year "${match[1]}" is outside the supported range (${MIN_SUPPORTED_YEAR}–${MAX_SUPPORTED_YEAR}).`,
    };
  }

  if (!Number.isInteger(month) || month < 1 || month > 12) {
    return {
      ok: false,
      code: 'INVALID_CALENDAR_DATE',
      message: `Publication timestamp has an invalid month "${match[2]}" (expected 01–12).`,
    };
  }

  const maxDay = getDaysInCalendarMonth(year, month);
  if (!Number.isInteger(day) || day < 1 || day > maxDay) {
    return {
      ok: false,
      code: 'INVALID_CALENDAR_DATE',
      message: `Publication timestamp day ${day} is invalid for ${year}-${pad2(month)} (max ${maxDay}).`,
    };
  }

  if (
    !Number.isInteger(hour) ||
    hour < 0 ||
    hour > 23 ||
    !Number.isInteger(minute) ||
    minute < 0 ||
    minute > 59 ||
    !Number.isInteger(second) ||
    second < 0 ||
    second > 59 ||
    !Number.isInteger(millisecond) ||
    millisecond < 0 ||
    millisecond > 999
  ) {
    return {
      ok: false,
      code: 'INVALID_TIME_OF_DAY',
      message: 'Publication timestamp time-of-day is out of range (expected 00:00:00–23:59:59).',
    };
  }

  const tzToken = match[8];
  let sourceOffsetMinutes = 0;
  let sourceOffsetLabel = 'Z';

  if (tzToken.toUpperCase() !== 'Z') {
    const sign = match[9];
    const offsetHours = Number(match[10]);
    const offsetMins = Number(match[11]);

    if (
      !Number.isInteger(offsetHours) ||
      !Number.isInteger(offsetMins) ||
      offsetHours < 0 ||
      offsetHours > 14 ||
      offsetMins < 0 ||
      offsetMins > 59 ||
      (offsetHours === 14 && offsetMins !== 0)
    ) {
      return {
        ok: false,
        code: 'INVALID_UTC_OFFSET',
        message: `Timezone offset "${tzToken}" is out of range (expected -14:00 to +14:00 with minutes 00–59).`,
      };
    }

    const absOffsetMinutes = offsetHours * 60 + offsetMins;
    if (absOffsetMinutes > MAX_UTC_OFFSET_MINUTES) {
      return {
        ok: false,
        code: 'INVALID_UTC_OFFSET',
        message: `Timezone offset "${tzToken}" exceeds maximum bounds (-14:00 to +14:00).`,
      };
    }

    sourceOffsetMinutes =
      absOffsetMinutes === 0 ? 0 : sign === '-' ? -absOffsetMinutes : absOffsetMinutes;
    sourceOffsetLabel = `${sign}${pad2(offsetHours)}:${pad2(offsetMins)}`;
  }

  const wallAsUtcMs = Date.UTC(
    year,
    month - 1,
    day,
    hour,
    minute,
    second,
    millisecond,
  );
  const utcMs = wallAsUtcMs - sourceOffsetMinutes * 60_000;

  if (!Number.isFinite(utcMs)) {
    return {
      ok: false,
      code: 'INVALID_UTC_TIMESTAMP',
      message: 'Unable to resolve official publication timestamp to valid UTC milliseconds.',
    };
  }

  const easternInfo = formatUtcMsToEasternReleaseTime(utcMs);
  if (!easternInfo.ok) {
    return {
      ok: false,
      code:
        easternInfo.code === 'INVALID_CALENDAR_DATE'
          ? 'INVALID_CALENDAR_DATE'
          : 'INVALID_UTC_TIMESTAMP',
      message: easternInfo.message,
    };
  }

  return {
    ok: true,
    utcMs: easternInfo.utcMs,
    utcIso: easternInfo.utcIso,
    easternIso: easternInfo.easternIso,
    easternLabel: formatEasternReleaseLabel(easternInfo),
    abbreviation: easternInfo.abbreviation,
    utcOffset: easternInfo.utcOffset,
    sourceOffsetLabel,
    sourceOffsetMinutes,
    easternInfo,
  };
}

export type PublicationWorkflowType = 'initial_publish' | 'revision';

export type TimestampPlausibilitySeverity = 'warning' | 'high';

export type TimestampPlausibilityWarningCode =
  | 'ET_AS_UTC_OFFSET_SUSPECTED'
  | 'BEFORE_SCHEDULED_RELEASE'
  | 'DELAYED_INITIAL_PUBLICATION'
  | 'FUTURE_PUBLICATION_TIMESTAMP'
  | 'INVALID_TIMESTAMP_COMPARISON';

export interface TimestampPlausibilityWarning {
  code: TimestampPlausibilityWarningCode;
  severity: TimestampPlausibilitySeverity;
  title: string;
  message: string;
}

export interface AssessPublicationTimestampPlausibilityInput {
  sourcePublishedUtcMs: number;
  scheduledReleaseUtcMs: number;
  nowUtcMs: number;
  workflowType: PublicationWorkflowType;
}

export interface TimestampPlausibilityAssessment {
  workflowType: PublicationWorkflowType;
  sourcePublishedUtcMs: number;
  scheduledReleaseUtcMs: number;
  nowUtcMs: number;
  deltaFromScheduleMs: number;
  deltaFromNowMs: number;
  warnings: TimestampPlausibilityWarning[];
  hasWarnings: boolean;
  hasHighSeverityWarnings: boolean;
  requiresAcknowledgment: boolean;
  acknowledgmentSignature: string | null;
}

const FOUR_HOURS_MS = 4 * 60 * 60 * 1000;
const FIVE_HOURS_MS = 5 * 60 * 60 * 1000;
const ET_OFFSET_MATCH_TOLERANCE_MS = 5 * 60 * 1000;
const DELAYED_INITIAL_PUBLICATION_THRESHOLD_MS = 15 * 60 * 1000;
const FUTURE_TIMESTAMP_TOLERANCE_MS = 60 * 1000;

function formatDurationMagnitude(absMs: number): string {
  const totalSeconds = Math.round(absMs / 1000);
  if (totalSeconds < 60) {
    return `${totalSeconds}s`;
  }
  const totalMinutes = Math.floor(totalSeconds / 60);
  const remainingSeconds = totalSeconds % 60;
  if (totalMinutes < 60) {
    return remainingSeconds > 0
      ? `${totalMinutes}m ${remainingSeconds}s`
      : `${totalMinutes}m`;
  }
  const totalHours = Math.floor(totalMinutes / 60);
  const remainingMinutes = totalMinutes % 60;
  if (totalHours < 48) {
    return remainingMinutes > 0
      ? `${totalHours}h ${remainingMinutes}m`
      : `${totalHours}h`;
  }
  const totalDays = Math.floor(totalHours / 24);
  const remainingHours = totalHours % 24;
  return remainingHours > 0
    ? `${totalDays}d ${remainingHours}h`
    : `${totalDays}d`;
}

function formatUtcAndEtReference(utcMs: number): string {
  const formatted = formatUtcMsToEasternReleaseTime(utcMs);
  if (formatted.ok) {
    return `${formatted.utcIso} (${formatEasternReleaseLabel(formatted)})`;
  }
  return new Date(utcMs).toISOString();
}

/**
 * Assesses plausibility of a candidate official source publication timestamp
 * before Publish or Revise confirmation without mutating or auto-rejecting
 * legitimate early, delayed, or exceptional releases.
 */
export function assessPublicationTimestampPlausibility(
  input: AssessPublicationTimestampPlausibilityInput,
): TimestampPlausibilityAssessment {
  const { sourcePublishedUtcMs, scheduledReleaseUtcMs, nowUtcMs, workflowType } =
    input;

  if (
    !Number.isFinite(sourcePublishedUtcMs) ||
    !Number.isFinite(scheduledReleaseUtcMs) ||
    !Number.isFinite(nowUtcMs)
  ) {
    const invalidWarning: TimestampPlausibilityWarning = {
      code: 'INVALID_TIMESTAMP_COMPARISON',
      severity: 'high',
      title: 'Timestamp comparison unavailable',
      message:
        'Publication, scheduled, or current UTC timestamp is not a finite number; verify timestamp metadata before confirming.',
    };
    return {
      workflowType,
      sourcePublishedUtcMs,
      scheduledReleaseUtcMs,
      nowUtcMs,
      deltaFromScheduleMs: Number.NaN,
      deltaFromNowMs: Number.NaN,
      warnings: [invalidWarning],
      hasWarnings: true,
      hasHighSeverityWarnings: true,
      requiresAcknowledgment: true,
      acknowledgmentSignature: `high:${workflowType}:invalid:INVALID_TIMESTAMP_COMPARISON`,
    };
  }

  const warnings: TimestampPlausibilityWarning[] = [];
  const deltaFromScheduleMs = sourcePublishedUtcMs - scheduledReleaseUtcMs;
  const deltaFromNowMs = sourcePublishedUtcMs - nowUtcMs;

  const publishedRef = formatUtcAndEtReference(sourcePublishedUtcMs);
  const scheduledRef = formatUtcAndEtReference(scheduledReleaseUtcMs);

  const isFourHoursEarly =
    Math.abs(deltaFromScheduleMs + FOUR_HOURS_MS) <=
    ET_OFFSET_MATCH_TOLERANCE_MS;
  const isFiveHoursEarly =
    Math.abs(deltaFromScheduleMs + FIVE_HOURS_MS) <=
    ET_OFFSET_MATCH_TOLERANCE_MS;
  const isFourHoursLate =
    Math.abs(deltaFromScheduleMs - FOUR_HOURS_MS) <=
    ET_OFFSET_MATCH_TOLERANCE_MS;
  const isFiveHoursLate =
    Math.abs(deltaFromScheduleMs - FIVE_HOURS_MS) <=
    ET_OFFSET_MATCH_TOLERANCE_MS;

  if (isFourHoursEarly || isFiveHoursEarly) {
    const matchedHours = isFourHoursEarly ? 4 : 5;
    const matchedZone = isFourHoursEarly ? 'EDT (-04:00)' : 'EST (-05:00)';
    warnings.push({
      code: 'ET_AS_UTC_OFFSET_SUSPECTED',
      severity: 'high',
      title: `Suspected Eastern Time entered as UTC (~${matchedHours}h early)`,
      message: `Entered timestamp ${publishedRef} is ${formatDurationMagnitude(Math.abs(deltaFromScheduleMs))} earlier than scheduled release ${scheduledRef} (~${matchedHours}h ${matchedZone} offset). Check whether an Eastern wall-clock time was mistakenly entered as UTC.`,
    });
  } else if (
    workflowType === 'initial_publish' &&
    (isFourHoursLate || isFiveHoursLate)
  ) {
    const matchedHours = isFourHoursLate ? 4 : 5;
    const matchedZone = isFourHoursLate ? 'EDT (-04:00)' : 'EST (-05:00)';
    warnings.push({
      code: 'ET_AS_UTC_OFFSET_SUSPECTED',
      severity: 'high',
      title: `Suspicious ${matchedHours}-hour offset vs. scheduled release`,
      message: `Entered timestamp ${publishedRef} is ${formatDurationMagnitude(deltaFromScheduleMs)} later than scheduled release ${scheduledRef} (~${matchedHours}h ${matchedZone} shift). Verify UTC/Eastern conversion before publishing.`,
    });
  }

  if (deltaFromScheduleMs < 0) {
    warnings.push({
      code: 'BEFORE_SCHEDULED_RELEASE',
      severity: 'high',
      title:
        workflowType === 'revision'
          ? 'Revision timestamp precedes original scheduled release'
          : 'Publication timestamp is earlier than scheduled release',
      message:
        workflowType === 'revision'
          ? `Revision publication ${publishedRef} is ${formatDurationMagnitude(Math.abs(deltaFromScheduleMs))} earlier than the original scheduled release ${scheduledRef}. Confirm only if verified.`
          : `Official publication ${publishedRef} is ${formatDurationMagnitude(Math.abs(deltaFromScheduleMs))} earlier than scheduledReleaseUtc ${scheduledRef}. Confirm only if this was a verified early official release.`,
    });
  }

  if (
    workflowType === 'initial_publish' &&
    deltaFromScheduleMs > DELAYED_INITIAL_PUBLICATION_THRESHOLD_MS
  ) {
    warnings.push({
      code: 'DELAYED_INITIAL_PUBLICATION',
      severity: 'warning',
      title: 'Delayed initial publication (>15 minutes after schedule)',
      message: `Official publication ${publishedRef} is ${formatDurationMagnitude(deltaFromScheduleMs)} later than scheduledReleaseUtc ${scheduledRef}. Verify date/timezone if unexpected, or proceed if the agency published late.`,
    });
  }

  if (deltaFromNowMs > FUTURE_TIMESTAMP_TOLERANCE_MS) {
    const nowRef = formatUtcAndEtReference(nowUtcMs);
    warnings.push({
      code: 'FUTURE_PUBLICATION_TIMESTAMP',
      severity: 'high',
      title: 'Publication timestamp is in the future (>60s ahead)',
      message: `Entered timestamp ${publishedRef} is ${formatDurationMagnitude(deltaFromNowMs)} ahead of current UTC time ${nowRef}. Verify date, time, and timezone before confirming.`,
    });
  }

  const highCodes = warnings
    .filter((warning) => warning.severity === 'high')
    .map((warning) => warning.code)
    .sort();
  const hasHighSeverityWarnings = highCodes.length > 0;

  return {
    workflowType,
    sourcePublishedUtcMs,
    scheduledReleaseUtcMs,
    nowUtcMs,
    deltaFromScheduleMs,
    deltaFromNowMs,
    warnings,
    hasWarnings: warnings.length > 0,
    hasHighSeverityWarnings,
    requiresAcknowledgment: hasHighSeverityWarnings,
    acknowledgmentSignature: hasHighSeverityWarnings
      ? `high:${workflowType}:${sourcePublishedUtcMs}:${scheduledReleaseUtcMs}:${highCodes.join(',')}`
      : null,
  };
}
