import { USD_INDICATOR_REGISTRY } from '../data/usdIndicatorRegistry';
import type {
  EconomicReleaseStatus,
  ReleaseCadence,
  UsdIndicatorDefinition,
} from '../types/macro';
import {
  convertEasternWallClockToUtc,
  formatUtcMsToEasternReleaseTime,
  getDaysInCalendarMonth,
  type DstDisambiguationPolicy,
  type EasternReleaseTimeConversionSuccess,
  type EasternWallClockComponents,
} from './releaseTimezoneService';

/**
 * Pure domain builders & state-transition validators for `/economic_releases/{releaseId}`
 * and `/economic_releases/{releaseId}/revisions/{revisionId}`.
 *
 * Strictly enforces:
 * - Zero Firestore imports or network/database writes.
 * - Exact schema alignment with `firestore.rules` (lines 105-175, 428-519).
 * - Immutability of `scheduledReleaseUtc` across all updates.
 * - Preservation of numeric zero (`0`, normalizing `-0` -> `0`).
 * - Strict separation of `missing` (`actualValue: null`) vs numeric publication.
 * - Mandatory HTTPS `sourceUrl` and non-null `sourcePublishedUtc` on publish & revisions.
 */

const VALID_DOC_ID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;
const VALID_REFERENCE_PERIOD_CHARS_PATTERN = /^[a-zA-Z0-9_-]{1,40}$/;
const MONTHLY_PERIOD_PATTERN = /^(\d{4})-(0[1-9]|1[0-2])$/;
const QUARTERLY_PERIOD_PATTERN = /^(\d{4})-Q([1-4])$/;
const DATE_PERIOD_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

export const MAX_DOC_ID_LENGTH = 128;
export const MAX_INDICATOR_CODE_LENGTH = 32;
export const MAX_REFERENCE_PERIOD_LENGTH = 40;
export const MAX_UNIT_LABEL_LENGTH = 100;
export const MIN_HTTPS_URL_LENGTH = 8;
export const MAX_HTTPS_URL_LENGTH = 512;
export const MAX_REVISION_NOTE_LENGTH = 500;

export const ECONOMIC_RELEASE_SCHEMA_FIELDS = [
  'id',
  'indicatorId',
  'indicatorCode',
  'referencePeriod',
  'scheduledReleaseUtc',
  'sourcePublishedUtc',
  'collectedUtc',
  'actualValue',
  'revisedFromValue',
  'revisionNumber',
  'latestRevisionId',
  'unitLabel',
  'releaseStatus',
  'sourceUrl',
  'createdAt',
  'updatedAt',
] as const;

export const INITIAL_PUBLICATION_MUTATED_FIELDS = [
  'actualValue',
  'sourcePublishedUtc',
  'collectedUtc',
  'releaseStatus',
  'sourceUrl',
  'updatedAt',
] as const;

export const MISSING_TRANSITION_MUTATED_FIELDS = [
  'releaseStatus',
  'collectedUtc',
  'updatedAt',
] as const;

export const REVISION_PARENT_MUTATED_FIELDS = [
  'actualValue',
  'revisedFromValue',
  'revisionNumber',
  'latestRevisionId',
  'sourcePublishedUtc',
  'collectedUtc',
  'releaseStatus',
  'sourceUrl',
  'updatedAt',
] as const;

export const RELEASE_REVISION_SCHEMA_FIELDS = [
  'id',
  'releaseId',
  'indicatorId',
  'revisionNumber',
  'previousValue',
  'newValue',
  'sourcePublishedUtc',
  'collectedUtc',
  'sourceUrl',
  'revisionNote',
  'createdAt',
] as const;

export interface UtcTimestampValue {
  kind: 'utc_ms';
  utcMs: number;
  utcIso: string;
}

export interface ServerTimeSentinel {
  kind: 'server_time';
}

export type PayloadTimestampField = UtcTimestampValue;
export type PayloadServerTimestampField = ServerTimeSentinel;

export type PayloadBuilderErrorCode =
  | 'UNKNOWN_INDICATOR'
  | 'INVALID_INDICATOR_METADATA'
  | 'INVALID_REFERENCE_PERIOD'
  | 'INVALID_RELEASE_ID'
  | 'INVALID_REVISION_ID'
  | 'INVALID_SCHEDULED_TIME'
  | 'SCHEDULED_TIME_IMMUTABLE'
  | 'INVALID_STATE_TRANSITION'
  | 'INVALID_NUMERIC_VALUE'
  | 'NO_VALUE_CHANGE'
  | 'REVISION_SEQUENCE_MISMATCH'
  | 'INVALID_TIMESTAMP'
  | 'INVALID_HTTPS_URL'
  | 'INVALID_REVISION_NOTE';

export interface PayloadBuilderError {
  code: PayloadBuilderErrorCode;
  message: string;
}

export type PayloadBuilderResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: PayloadBuilderError };

export interface ScheduledReleaseDocumentPayload {
  id: string;
  indicatorId: string;
  indicatorCode: string;
  referencePeriod: string;
  scheduledReleaseUtc: UtcTimestampValue;
  sourcePublishedUtc: null;
  collectedUtc: null;
  actualValue: null;
  revisedFromValue: null;
  revisionNumber: 0;
  latestRevisionId: null;
  unitLabel: string;
  releaseStatus: 'scheduled';
  sourceUrl: null;
  createdAt: ServerTimeSentinel;
  updatedAt: ServerTimeSentinel;
}

export interface InitialPublicationPatchPayload {
  actualValue: number;
  sourcePublishedUtc: UtcTimestampValue;
  collectedUtc: UtcTimestampValue;
  releaseStatus: 'released';
  sourceUrl: string;
  updatedAt: ServerTimeSentinel;
}

export interface MissingReleasePatchPayload {
  releaseStatus: 'missing';
  collectedUtc: UtcTimestampValue;
  updatedAt: ServerTimeSentinel;
}

export interface OfficialRevisionParentPatchPayload {
  actualValue: number;
  revisedFromValue: number;
  revisionNumber: number;
  latestRevisionId: string;
  sourcePublishedUtc: UtcTimestampValue;
  collectedUtc: UtcTimestampValue;
  releaseStatus: 'revised';
  sourceUrl: string;
  updatedAt: ServerTimeSentinel;
}

export interface ReleaseRevisionCreatePayload {
  id: string;
  releaseId: string;
  indicatorId: string;
  revisionNumber: number;
  previousValue: number;
  newValue: number;
  sourcePublishedUtc: UtcTimestampValue;
  collectedUtc: UtcTimestampValue;
  sourceUrl: string;
  revisionNote: string | null;
  createdAt: ServerTimeSentinel;
}

export interface ScheduledReleaseBuildOutput {
  releaseId: string;
  docPath: string;
  documentKeys: readonly string[];
  payload: ScheduledReleaseDocumentPayload;
  easternScheduleInfo: EasternReleaseTimeConversionSuccess;
}

export interface InitialPublicationBuildOutput {
  releaseId: string;
  docPath: string;
  mutatedFields: readonly string[];
  patch: InitialPublicationPatchPayload;
}

export interface MissingReleaseBuildOutput {
  releaseId: string;
  docPath: string;
  mutatedFields: readonly string[];
  patch: MissingReleasePatchPayload;
}

export interface OfficialRevisionBuildOutput {
  releaseId: string;
  revisionId: string;
  parentDocPath: string;
  revisionDocPath: string;
  mutatedParentFields: readonly string[];
  revisionDocumentKeys: readonly string[];
  parentPatch: OfficialRevisionParentPatchPayload;
  revisionPayload: ReleaseRevisionCreatePayload;
}

export interface ExistingReleaseSnapshot {
  id: string;
  indicatorId: string;
  indicatorCode: string;
  referencePeriod: string;
  scheduledReleaseUtcMs: number;
  actualValue: number | null;
  revisionNumber: number;
  unitLabel: string;
  releaseStatus: EconomicReleaseStatus;
}

export interface BuildScheduledReleaseInput {
  indicatorId: string;
  referencePeriod: string;
  easternReleaseTime?: string | EasternWallClockComponents;
  disambiguation?: DstDisambiguationPolicy;
  scheduledReleaseUtcMs?: number;
}

export interface BuildInitialPublicationInput {
  actualValue: number;
  sourcePublishedUtcMs: number;
  collectedUtcMs: number;
  sourceUrl: string;
  /** Optional explicit attempt value to reject any mutation of scheduledReleaseUtc */
  scheduledReleaseUtcMsAttempt?: number;
}

export interface BuildMissingReleaseInput {
  collectedUtcMs: number;
  /** Optional explicit attempt value to reject any mutation of scheduledReleaseUtc */
  scheduledReleaseUtcMsAttempt?: number;
}

export interface BuildOfficialRevisionInput {
  newValue: number;
  sourcePublishedUtcMs: number;
  collectedUtcMs: number;
  sourceUrl: string;
  revisionNote?: string | null;
  expectedNextRevisionNumber?: number;
  /** Optional explicit attempt value to reject any mutation of scheduledReleaseUtc */
  scheduledReleaseUtcMsAttempt?: number;
}

const REGISTRY_BY_ID = new Map<string, UsdIndicatorDefinition>(
  USD_INDICATOR_REGISTRY.map((entry) => [entry.id, entry]),
);

/**
 * Exact frozen allowlist of legacy `unitLabel` values accepted on pre-existing
 * JOLTS Hires/Quits release snapshots for initial publication and missing-release
 * transitions. New scheduled releases always use canonical registry labels, and
 * official revisions on legacy-labelled JOLTS records fail closed until historical
 * `actualValue` units are independently verified.
 */
export const LEGACY_COMPATIBLE_RELEASE_UNIT_LABELS: Readonly<
  Record<string, string>
> = Object.freeze({
  'usd-jolts-hires': 'Millions of Hires / Rate (%)',
  'usd-jolts-quits': 'Millions of Quits / Rate (%)',
});

function getLegacyCompatibleUnitLabel(indicatorId: string): string | null {
  return Object.prototype.hasOwnProperty.call(
    LEGACY_COMPATIBLE_RELEASE_UNIT_LABELS,
    indicatorId,
  )
    ? LEGACY_COMPATIBLE_RELEASE_UNIT_LABELS[indicatorId]
    : null;
}

function isLegacyCompatibleUnitLabel(
  indicatorId: string,
  existingUnitLabel: string,
): boolean {
  const legacyLabel = getLegacyCompatibleUnitLabel(indicatorId);
  return legacyLabel !== null && existingUnitLabel === legacyLabel;
}

function isCompatibleReleaseUnitLabel(
  indicatorId: string,
  existingUnitLabel: string,
  canonicalUnitLabel: string,
): boolean {
  return (
    existingUnitLabel === canonicalUnitLabel ||
    isLegacyCompatibleUnitLabel(indicatorId, existingUnitLabel)
  );
}

function fail(
  code: PayloadBuilderErrorCode,
  message: string,
): PayloadBuilderResult<never> {
  return {
    ok: false,
    error: { code, message },
  };
}

export function normalizeNumericZero(value: number): number {
  return Object.is(value, -0) ? 0 : value;
}

function validateIndicator(
  indicatorId: string,
): PayloadBuilderResult<UsdIndicatorDefinition> {
  if (typeof indicatorId !== 'string' || !VALID_DOC_ID_PATTERN.test(indicatorId)) {
    return fail(
      'UNKNOWN_INDICATOR',
      `Invalid indicatorId "${String(indicatorId)}".`,
    );
  }
  const def = REGISTRY_BY_ID.get(indicatorId);
  if (!def) {
    return fail(
      'UNKNOWN_INDICATOR',
      `Indicator "${indicatorId}" does not exist in the canonical 22-indicator registry.`,
    );
  }
  if (
    def.code.length === 0 ||
    def.code.length > MAX_INDICATOR_CODE_LENGTH ||
    def.unitLabel.length === 0 ||
    def.unitLabel.length > MAX_UNIT_LABEL_LENGTH
  ) {
    return fail(
      'INVALID_INDICATOR_METADATA',
      `Indicator "${indicatorId}" has invalid code or unitLabel constraints.`,
    );
  }
  return { ok: true, data: def };
}

function isCadenceCompatiblePeriod(
  cadence: ReleaseCadence,
  referencePeriod: string,
): { valid: boolean; reason?: string } {
  if (cadence === 'Monthly') {
    if (!MONTHLY_PERIOD_PATTERN.test(referencePeriod)) {
      return {
        valid: false,
        reason: `Monthly indicators require "YYYY-MM" referencePeriod (received "${referencePeriod}").`,
      };
    }
    return { valid: true };
  }

  if (cadence === 'Quarterly') {
    if (!QUARTERLY_PERIOD_PATTERN.test(referencePeriod)) {
      return {
        valid: false,
        reason: `Quarterly indicators require "YYYY-Qn" (Q1-Q4) referencePeriod (received "${referencePeriod}").`,
      };
    }
    return { valid: true };
  }

  // Weekly & Scheduled Cycle (e.g. Initial/Continuing Claims, FOMC) use exact ISO calendar date YYYY-MM-DD
  const dateMatch = DATE_PERIOD_PATTERN.exec(referencePeriod);
  if (!dateMatch) {
    return {
      valid: false,
      reason: `${cadence} indicators require valid ISO date "YYYY-MM-DD" referencePeriod (received "${referencePeriod}").`,
    };
  }
  const year = Number(dateMatch[1]);
  const month = Number(dateMatch[2]);
  const day = Number(dateMatch[3]);
  if (month < 1 || month > 12) {
    return {
      valid: false,
      reason: `Invalid calendar month in referencePeriod "${referencePeriod}".`,
    };
  }
  const maxDay = getDaysInCalendarMonth(year, month);
  if (day < 1 || day > maxDay) {
    return {
      valid: false,
      reason: `Invalid calendar day in referencePeriod "${referencePeriod}" (max ${maxDay}).`,
    };
  }
  return { valid: true };
}

export function validateReferencePeriod(
  referencePeriod: string,
  cadence?: ReleaseCadence,
): PayloadBuilderResult<string> {
  if (typeof referencePeriod !== 'string') {
    return fail(
      'INVALID_REFERENCE_PERIOD',
      'referencePeriod must be a non-empty string.',
    );
  }
  const trimmed = referencePeriod.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > MAX_REFERENCE_PERIOD_LENGTH ||
    !VALID_REFERENCE_PERIOD_CHARS_PATTERN.test(trimmed)
  ) {
    return fail(
      'INVALID_REFERENCE_PERIOD',
      `Invalid referencePeriod "${referencePeriod}". Must be 1-${MAX_REFERENCE_PERIOD_LENGTH} safe ID characters.`,
    );
  }

  if (cadence) {
    const cadenceCheck = isCadenceCompatiblePeriod(cadence, trimmed);
    if (!cadenceCheck.valid) {
      return fail(
        'INVALID_REFERENCE_PERIOD',
        cadenceCheck.reason ?? `Invalid referencePeriod "${trimmed}".`,
      );
    }
  } else {
    const isAnyKnownFormat =
      MONTHLY_PERIOD_PATTERN.test(trimmed) ||
      QUARTERLY_PERIOD_PATTERN.test(trimmed) ||
      isCadenceCompatiblePeriod('Weekly', trimmed).valid;
    if (!isAnyKnownFormat) {
      return fail(
        'INVALID_REFERENCE_PERIOD',
        `referencePeriod "${trimmed}" must match YYYY-MM, YYYY-Qn, or YYYY-MM-DD.`,
      );
    }
  }

  return { ok: true, data: trimmed };
}

/**
 * Pure canonical release ID constructor: `{indicatorId}__{referencePeriod}`.
 */
export function buildCanonicalReleaseId(
  indicatorId: string,
  referencePeriod: string,
): PayloadBuilderResult<string> {
  const indicatorRes = validateIndicator(indicatorId);
  if (!indicatorRes.ok) {
    return indicatorRes;
  }
  const periodRes = validateReferencePeriod(
    referencePeriod,
    indicatorRes.data.cadence,
  );
  if (!periodRes.ok) {
    return periodRes;
  }

  const releaseId = `${indicatorRes.data.id}__${periodRes.data}`;
  if (releaseId.length > MAX_DOC_ID_LENGTH || !VALID_DOC_ID_PATTERN.test(releaseId)) {
    return fail(
      'INVALID_RELEASE_ID',
      `Constructed release ID "${releaseId}" violates Firestore ID constraints.`,
    );
  }
  return { ok: true, data: releaseId };
}

/**
 * Pure deterministic revision ID constructor: `rev-${revisionNumber}`.
 */
export function buildDeterministicRevisionId(
  revisionNumber: number,
): PayloadBuilderResult<string> {
  if (!Number.isInteger(revisionNumber) || revisionNumber < 1) {
    return fail(
      'INVALID_REVISION_ID',
      `revisionNumber must be an integer >= 1 (received "${String(revisionNumber)}").`,
    );
  }

  const revisionId = `rev-${revisionNumber}`;
  if (
    revisionId.length > MAX_DOC_ID_LENGTH ||
    !VALID_DOC_ID_PATTERN.test(revisionId)
  ) {
    return fail(
      'INVALID_REVISION_ID',
      `Constructed revision ID "${revisionId}" exceeds Firestore ID limits.`,
    );
  }
  return { ok: true, data: revisionId };
}

const HARDENED_HTTPS_URL_PATTERN =
  /^https:\/\/([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}(:443)?([/?#][!-~]*)?$/;
const DISALLOWED_LOCAL_HOST_PATTERN =
  /^https:\/\/([^/?#]*\.)?(localhost|local)(:443)?([/?#].*)?$/i;

export interface OfficialDomainEntry {
  readonly domain: string;
  readonly institution: string;
}

export const OFFICIAL_RESEARCH_DOMAINS: readonly OfficialDomainEntry[] = [
  { domain: 'bls.gov', institution: 'Bureau of Labor Statistics' },
  { domain: 'bea.gov', institution: 'Bureau of Economic Analysis' },
  { domain: 'federalreserve.gov', institution: 'Federal Reserve Board' },
  { domain: 'newyorkfed.org', institution: 'Federal Reserve Bank of New York' },
  { domain: 'census.gov', institution: 'U.S. Census Bureau' },
  { domain: 'dol.gov', institution: 'U.S. Department of Labor' },
  { domain: 'ismworld.org', institution: 'Institute for Supply Management' },
  { domain: 'adpemploymentreport.com', institution: 'ADP Research' },
  { domain: 'bostonfed.org', institution: 'Federal Reserve Bank of Boston' },
  { domain: 'philadelphiafed.org', institution: 'Federal Reserve Bank of Philadelphia' },
  { domain: 'clevelandfed.org', institution: 'Federal Reserve Bank of Cleveland' },
  { domain: 'richmondfed.org', institution: 'Federal Reserve Bank of Richmond' },
  { domain: 'atlantafed.org', institution: 'Federal Reserve Bank of Atlanta' },
  { domain: 'chicagofed.org', institution: 'Federal Reserve Bank of Chicago' },
  { domain: 'stlouisfed.org', institution: 'Federal Reserve Bank of St. Louis' },
  { domain: 'minneapolisfed.org', institution: 'Federal Reserve Bank of Minneapolis' },
  { domain: 'kansascityfed.org', institution: 'Federal Reserve Bank of Kansas City' },
  { domain: 'dallasfed.org', institution: 'Federal Reserve Bank of Dallas' },
  { domain: 'frbsf.org', institution: 'Federal Reserve Bank of San Francisco' },
];

export type SourceUrlTrustCategory =
  | 'official_domain'
  | 'external_https'
  | 'invalid';

export interface SourceUrlClassification {
  ok: boolean;
  category: SourceUrlTrustCategory;
  normalizedUrl: string | null;
  hostname: string | null;
  matchedDomain: string | null;
  matchedInstitution: string | null;
  label: string;
  disclaimer: string;
  errorMessage?: string;
}

export function validateHttpsSourceUrl(
  sourceUrl: string,
): PayloadBuilderResult<string> {
  if (typeof sourceUrl !== 'string') {
    return fail('INVALID_HTTPS_URL', 'sourceUrl must be a string.');
  }
  const trimmed = sourceUrl.trim();
  if (
    trimmed.length < MIN_HTTPS_URL_LENGTH ||
    trimmed.length > MAX_HTTPS_URL_LENGTH ||
    !trimmed.startsWith('https://')
  ) {
    return fail(
      'INVALID_HTTPS_URL',
      `sourceUrl must start with https:// and be ${MIN_HTTPS_URL_LENGTH}-${MAX_HTTPS_URL_LENGTH} characters.`,
    );
  }

  if (!HARDENED_HTTPS_URL_PATTERN.test(trimmed)) {
    return fail(
      'INVALID_HTTPS_URL',
      `sourceUrl "${trimmed}" must use a valid HTTPS DNS hostname without credentials, whitespace, control characters, IP literals, or non-standard ports.`,
    );
  }

  if (DISALLOWED_LOCAL_HOST_PATTERN.test(trimmed)) {
    return fail(
      'INVALID_HTTPS_URL',
      `sourceUrl "${trimmed}" cannot reference localhost or .local domains.`,
    );
  }

  try {
    const parsed = new URL(trimmed);
    const hostname = parsed.hostname.toLowerCase();
    if (
      parsed.protocol !== 'https:' ||
      !hostname ||
      hostname.length > 253 ||
      parsed.username !== '' ||
      parsed.password !== '' ||
      (parsed.port !== '' && parsed.port !== '443')
    ) {
      return fail(
        'INVALID_HTTPS_URL',
        `Invalid HTTPS sourceUrl "${trimmed}".`,
      );
    }
  } catch {
    return fail('INVALID_HTTPS_URL', `Malformed sourceUrl "${trimmed}".`);
  }

  return { ok: true, data: trimmed };
}

/**
 * Classifies a source URL hostname against official agency and regional Federal Reserve
 * domains using exact hostname or genuine subdomain matching.
 * Domain matching never verifies the contents of the linked webpage.
 */
export function classifyResearchSourceUrl(
  sourceUrl: string,
): SourceUrlClassification {
  const validRes = validateHttpsSourceUrl(sourceUrl);
  if (!validRes.ok) {
    return {
      ok: false,
      category: 'invalid',
      normalizedUrl: null,
      hostname: null,
      matchedDomain: null,
      matchedInstitution: null,
      label: 'Blocked URL',
      disclaimer: 'Invalid or unsafe HTTPS URL blocked.',
      errorMessage: validRes.error.message,
    };
  }

  const parsed = new URL(validRes.data);
  const hostname = parsed.hostname.toLowerCase();
  const matched = OFFICIAL_RESEARCH_DOMAINS.find(
    (entry) =>
      hostname === entry.domain || hostname.endsWith(`.${entry.domain}`),
  );

  if (matched) {
    return {
      ok: true,
      category: 'official_domain',
      normalizedUrl: validRes.data,
      hostname,
      matchedDomain: matched.domain,
      matchedInstitution: matched.institution,
      label: 'Official Domain Match',
      disclaimer:
        'Hostname matches a recognized official agency or Federal Reserve domain. Domain matching does not verify webpage contents.',
    };
  }

  return {
    ok: true,
    category: 'external_https',
    normalizedUrl: validRes.data,
    hostname,
    matchedDomain: null,
    matchedInstitution: null,
    label: 'External HTTPS Source',
    disclaimer:
      'External HTTPS link outside the recognized official agency and Federal Reserve domain list. Domain and webpage contents are not verified.',
  };
}

function validateTimestampMs(
  utcMs: number,
  fieldName: string,
): PayloadBuilderResult<UtcTimestampValue> {
  if (typeof utcMs !== 'number' || !Number.isFinite(utcMs)) {
    return fail(
      'INVALID_TIMESTAMP',
      `${fieldName} must be a finite UTC epoch millisecond number.`,
    );
  }

  const checked = formatUtcMsToEasternReleaseTime(utcMs);
  if (!checked.ok) {
    return fail(
      'INVALID_TIMESTAMP',
      `${fieldName} is invalid: ${checked.message}`,
    );
  }

  return {
    ok: true,
    data: {
      kind: 'utc_ms',
      utcMs: checked.utcMs,
      utcIso: checked.utcIso,
    },
  };
}

function validateFiniteNumber(
  value: number,
  fieldName: string,
): PayloadBuilderResult<number> {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fail(
      'INVALID_NUMERIC_VALUE',
      `${fieldName} must be a finite non-null number.`,
    );
  }
  return { ok: true, data: normalizeNumericZero(value) };
}

/**
 * Explicit immutability guard ensuring `scheduledReleaseUtc` is never mutated
 * after initial release creation.
 */
export function assertScheduledReleaseUtcImmutable(
  existingScheduledReleaseUtcMs: number,
  attemptedScheduledReleaseUtcMs: number | undefined,
  mutatedFields: readonly string[],
): PayloadBuilderResult<true> {
  if (mutatedFields.includes('scheduledReleaseUtc')) {
    return fail(
      'SCHEDULED_TIME_IMMUTABLE',
      'scheduledReleaseUtc is strictly immutable after release creation and must not appear in update patches.',
    );
  }
  if (
    attemptedScheduledReleaseUtcMs !== undefined &&
    Math.trunc(attemptedScheduledReleaseUtcMs) !==
      Math.trunc(existingScheduledReleaseUtcMs)
  ) {
    return fail(
      'SCHEDULED_TIME_IMMUTABLE',
      'scheduledReleaseUtc cannot be modified on existing economic releases.',
    );
  }
  return { ok: true, data: true };
}

function validateExistingReleaseSnapshot(
  existing: ExistingReleaseSnapshot,
): PayloadBuilderResult<UsdIndicatorDefinition> {
  const indicatorRes = validateIndicator(existing.indicatorId);
  if (!indicatorRes.ok) {
    return indicatorRes;
  }
  const def = indicatorRes.data;

  if (existing.indicatorCode !== def.code) {
    return fail(
      'INVALID_INDICATOR_METADATA',
      `Existing release indicatorCode "${existing.indicatorCode}" does not match registry code "${def.code}".`,
    );
  }
  if (
    !isCompatibleReleaseUnitLabel(def.id, existing.unitLabel, def.unitLabel)
  ) {
    return fail(
      'INVALID_INDICATOR_METADATA',
      `Existing release unitLabel "${existing.unitLabel}" does not match registry unitLabel "${def.unitLabel}".`,
    );
  }

  const canonicalIdRes = buildCanonicalReleaseId(
    existing.indicatorId,
    existing.referencePeriod,
  );
  if (!canonicalIdRes.ok) {
    return canonicalIdRes;
  }
  if (existing.id !== canonicalIdRes.data) {
    return fail(
      'INVALID_RELEASE_ID',
      `Existing release ID "${existing.id}" does not match canonical ID "${canonicalIdRes.data}".`,
    );
  }

  const scheduledCheck = validateTimestampMs(
    existing.scheduledReleaseUtcMs,
    'existing.scheduledReleaseUtcMs',
  );
  if (!scheduledCheck.ok) {
    return fail(
      'INVALID_SCHEDULED_TIME',
      `Existing release scheduledReleaseUtcMs is invalid: ${scheduledCheck.error.message}`,
    );
  }

  if (!Number.isInteger(existing.revisionNumber) || existing.revisionNumber < 0) {
    return fail(
      'REVISION_SEQUENCE_MISMATCH',
      `Existing release revisionNumber must be an integer >= 0 (received "${String(existing.revisionNumber)}").`,
    );
  }

  return { ok: true, data: def };
}

/**
 * Pure builder for initial `/economic_releases/{releaseId}` document with `releaseStatus: 'scheduled'`.
 * Delegates all America/New_York DST and offset logic exclusively to `releaseTimezoneService.ts`.
 */
export function buildScheduledReleasePayload(
  input: BuildScheduledReleaseInput,
): PayloadBuilderResult<ScheduledReleaseBuildOutput> {
  const indicatorRes = validateIndicator(input.indicatorId);
  if (!indicatorRes.ok) {
    return indicatorRes;
  }
  const def = indicatorRes.data;

  const releaseIdRes = buildCanonicalReleaseId(def.id, input.referencePeriod);
  if (!releaseIdRes.ok) {
    return releaseIdRes;
  }
  const canonicalPeriod = validateReferencePeriod(
    input.referencePeriod,
    def.cadence,
  );
  if (!canonicalPeriod.ok) {
    return canonicalPeriod;
  }

  const hasEasternInput = input.easternReleaseTime !== undefined;
  const hasUtcInput = input.scheduledReleaseUtcMs !== undefined;
  if (hasEasternInput === hasUtcInput) {
    return fail(
      'INVALID_SCHEDULED_TIME',
      'Provide exactly one of easternReleaseTime or scheduledReleaseUtcMs.',
    );
  }

  const conversion = hasEasternInput
    ? convertEasternWallClockToUtc(input.easternReleaseTime!, {
        disambiguation: input.disambiguation ?? 'reject',
      })
    : formatUtcMsToEasternReleaseTime(input.scheduledReleaseUtcMs!);

  if (!conversion.ok) {
    return fail('INVALID_SCHEDULED_TIME', conversion.message);
  }

  const payload: ScheduledReleaseDocumentPayload = {
    id: releaseIdRes.data,
    indicatorId: def.id,
    indicatorCode: def.code,
    referencePeriod: canonicalPeriod.data,
    scheduledReleaseUtc: {
      kind: 'utc_ms',
      utcMs: conversion.utcMs,
      utcIso: conversion.utcIso,
    },
    sourcePublishedUtc: null,
    collectedUtc: null,
    actualValue: null,
    revisedFromValue: null,
    revisionNumber: 0,
    latestRevisionId: null,
    unitLabel: def.unitLabel,
    releaseStatus: 'scheduled',
    sourceUrl: null,
    createdAt: { kind: 'server_time' },
    updatedAt: { kind: 'server_time' },
  };

  return {
    ok: true,
    data: {
      releaseId: releaseIdRes.data,
      docPath: `economic_releases/${releaseIdRes.data}`,
      documentKeys: ECONOMIC_RELEASE_SCHEMA_FIELDS,
      payload,
      easternScheduleInfo: conversion,
    },
  };
}

/**
 * Pure builder for Action 1: initial publication (`scheduled` or `missing` -> `released`).
 * Enforces `actualValue !== null` (preserving numeric `0`), required HTTPS `sourceUrl`,
 * required non-null `sourcePublishedUtc`, and strict immutability of `scheduledReleaseUtc`.
 */
export function buildInitialPublicationPayload(
  existingRelease: ExistingReleaseSnapshot,
  input: BuildInitialPublicationInput,
): PayloadBuilderResult<InitialPublicationBuildOutput> {
  const existingCheck = validateExistingReleaseSnapshot(existingRelease);
  if (!existingCheck.ok) {
    return existingCheck;
  }

  const immutableGuard = assertScheduledReleaseUtcImmutable(
    existingRelease.scheduledReleaseUtcMs,
    input.scheduledReleaseUtcMsAttempt,
    INITIAL_PUBLICATION_MUTATED_FIELDS,
  );
  if (!immutableGuard.ok) {
    return immutableGuard;
  }

  if (
    existingRelease.releaseStatus !== 'scheduled' &&
    existingRelease.releaseStatus !== 'missing'
  ) {
    return fail(
      'INVALID_STATE_TRANSITION',
      `Initial publication requires existing releaseStatus 'scheduled' or 'missing' (current: "${existingRelease.releaseStatus}"). Use official revision flow after release.`,
    );
  }
  if (existingRelease.actualValue !== null) {
    return fail(
      'INVALID_STATE_TRANSITION',
      'Initial publication requires existing actualValue === null.',
    );
  }
  if (existingRelease.revisionNumber !== 0) {
    return fail(
      'REVISION_SEQUENCE_MISMATCH',
      `Initial publication requires revisionNumber === 0 (current: ${existingRelease.revisionNumber}).`,
    );
  }

  const actualRes = validateFiniteNumber(input.actualValue, 'actualValue');
  if (!actualRes.ok) {
    return actualRes;
  }

  const sourcePublishedRes = validateTimestampMs(
    input.sourcePublishedUtcMs,
    'sourcePublishedUtcMs',
  );
  if (!sourcePublishedRes.ok) {
    return sourcePublishedRes;
  }

  const collectedRes = validateTimestampMs(
    input.collectedUtcMs,
    'collectedUtcMs',
  );
  if (!collectedRes.ok) {
    return collectedRes;
  }

  const urlRes = validateHttpsSourceUrl(input.sourceUrl);
  if (!urlRes.ok) {
    return urlRes;
  }

  const patch: InitialPublicationPatchPayload = {
    actualValue: actualRes.data,
    sourcePublishedUtc: sourcePublishedRes.data,
    collectedUtc: collectedRes.data,
    releaseStatus: 'released',
    sourceUrl: urlRes.data,
    updatedAt: { kind: 'server_time' },
  };

  return {
    ok: true,
    data: {
      releaseId: existingRelease.id,
      docPath: `economic_releases/${existingRelease.id}`,
      mutatedFields: INITIAL_PUBLICATION_MUTATED_FIELDS,
      patch,
    },
  };
}

/**
 * Pure builder for Action 2: missing release transition (`scheduled` -> `missing`).
 * Keeps `actualValue: null` and `scheduledReleaseUtc` untouched.
 */
export function buildMissingReleasePayload(
  existingRelease: ExistingReleaseSnapshot,
  input: BuildMissingReleaseInput,
): PayloadBuilderResult<MissingReleaseBuildOutput> {
  const existingCheck = validateExistingReleaseSnapshot(existingRelease);
  if (!existingCheck.ok) {
    return existingCheck;
  }

  const immutableGuard = assertScheduledReleaseUtcImmutable(
    existingRelease.scheduledReleaseUtcMs,
    input.scheduledReleaseUtcMsAttempt,
    MISSING_TRANSITION_MUTATED_FIELDS,
  );
  if (!immutableGuard.ok) {
    return immutableGuard;
  }

  if (existingRelease.releaseStatus !== 'scheduled') {
    return fail(
      'INVALID_STATE_TRANSITION',
      `Missing transition requires existing releaseStatus 'scheduled' (current: "${existingRelease.releaseStatus}").`,
    );
  }
  if (existingRelease.actualValue !== null) {
    return fail(
      'INVALID_STATE_TRANSITION',
      'Missing transition requires existing actualValue === null.',
    );
  }

  const collectedRes = validateTimestampMs(
    input.collectedUtcMs,
    'collectedUtcMs',
  );
  if (!collectedRes.ok) {
    return collectedRes;
  }

  const patch: MissingReleasePatchPayload = {
    releaseStatus: 'missing',
    collectedUtc: collectedRes.data,
    updatedAt: { kind: 'server_time' },
  };

  return {
    ok: true,
    data: {
      releaseId: existingRelease.id,
      docPath: `economic_releases/${existingRelease.id}`,
      mutatedFields: MISSING_TRANSITION_MUTATED_FIELDS,
      patch,
    },
  };
}

/**
 * Pure builder for Action 3: atomic official revision (`released` or `revised` -> `revised`)
 * producing both the parent patch and `/revisions/rev-{revisionNumber}` child document.
 * Rejects no-op revisions where `newValue === existingRelease.actualValue`.
 */
export function buildOfficialRevisionPayloads(
  existingRelease: ExistingReleaseSnapshot,
  input: BuildOfficialRevisionInput,
): PayloadBuilderResult<OfficialRevisionBuildOutput> {
  const existingCheck = validateExistingReleaseSnapshot(existingRelease);
  if (!existingCheck.ok) {
    return existingCheck;
  }

  if (
    isLegacyCompatibleUnitLabel(
      existingCheck.data.id,
      existingRelease.unitLabel,
    )
  ) {
    return fail(
      'INVALID_INDICATOR_METADATA',
      `Official revision blocked for legacy-labelled JOLTS release "${existingRelease.id}" (unitLabel: "${existingRelease.unitLabel}"); independently verify historical actualValue units against "${existingCheck.data.unitLabel}" before recording a revision.`,
    );
  }

  const immutableGuard = assertScheduledReleaseUtcImmutable(
    existingRelease.scheduledReleaseUtcMs,
    input.scheduledReleaseUtcMsAttempt,
    REVISION_PARENT_MUTATED_FIELDS,
  );
  if (!immutableGuard.ok) {
    return immutableGuard;
  }

  if (
    existingRelease.releaseStatus !== 'released' &&
    existingRelease.releaseStatus !== 'revised'
  ) {
    return fail(
      'INVALID_STATE_TRANSITION',
      `Official revision requires existing releaseStatus 'released' or 'revised' (current: "${existingRelease.releaseStatus}").`,
    );
  }
  if (
    existingRelease.actualValue === null ||
    typeof existingRelease.actualValue !== 'number' ||
    !Number.isFinite(existingRelease.actualValue)
  ) {
    return fail(
      'INVALID_STATE_TRANSITION',
      'Official revision requires existing non-null finite actualValue.',
    );
  }

  const previousValue = normalizeNumericZero(existingRelease.actualValue);
  const nextRevisionNumber = existingRelease.revisionNumber + 1;

  if (
    input.expectedNextRevisionNumber !== undefined &&
    input.expectedNextRevisionNumber !== nextRevisionNumber
  ) {
    return fail(
      'REVISION_SEQUENCE_MISMATCH',
      `Expected next revisionNumber ${nextRevisionNumber}, got ${input.expectedNextRevisionNumber}.`,
    );
  }

  const newValueRes = validateFiniteNumber(input.newValue, 'newValue');
  if (!newValueRes.ok) {
    return newValueRes;
  }
  const newValue = newValueRes.data;

  if (newValue === previousValue) {
    return fail(
      'NO_VALUE_CHANGE',
      `Revision newValue (${newValue}) equals existing actualValue (${previousValue}); no-op revisions are rejected.`,
    );
  }

  const revisionIdRes = buildDeterministicRevisionId(nextRevisionNumber);
  if (!revisionIdRes.ok) {
    return revisionIdRes;
  }
  const revisionId = revisionIdRes.data;

  const sourcePublishedRes = validateTimestampMs(
    input.sourcePublishedUtcMs,
    'sourcePublishedUtcMs',
  );
  if (!sourcePublishedRes.ok) {
    return sourcePublishedRes;
  }

  const collectedRes = validateTimestampMs(
    input.collectedUtcMs,
    'collectedUtcMs',
  );
  if (!collectedRes.ok) {
    return collectedRes;
  }

  const urlRes = validateHttpsSourceUrl(input.sourceUrl);
  if (!urlRes.ok) {
    return urlRes;
  }

  let normalizedNote: string | null = null;
  if (input.revisionNote !== undefined && input.revisionNote !== null) {
    if (typeof input.revisionNote !== 'string') {
      return fail(
        'INVALID_REVISION_NOTE',
        'revisionNote must be a string or null.',
      );
    }
    const trimmedNote = input.revisionNote.trim();
    if (trimmedNote.length > MAX_REVISION_NOTE_LENGTH) {
      return fail(
        'INVALID_REVISION_NOTE',
        `revisionNote exceeds maximum length of ${MAX_REVISION_NOTE_LENGTH} characters.`,
      );
    }
    normalizedNote = trimmedNote.length > 0 ? trimmedNote : null;
  }

  const parentPatch: OfficialRevisionParentPatchPayload = {
    actualValue: newValue,
    revisedFromValue: previousValue,
    revisionNumber: nextRevisionNumber,
    latestRevisionId: revisionId,
    sourcePublishedUtc: sourcePublishedRes.data,
    collectedUtc: collectedRes.data,
    releaseStatus: 'revised',
    sourceUrl: urlRes.data,
    updatedAt: { kind: 'server_time' },
  };

  const revisionPayload: ReleaseRevisionCreatePayload = {
    id: revisionId,
    releaseId: existingRelease.id,
    indicatorId: existingRelease.indicatorId,
    revisionNumber: nextRevisionNumber,
    previousValue,
    newValue,
    sourcePublishedUtc: sourcePublishedRes.data,
    collectedUtc: collectedRes.data,
    sourceUrl: urlRes.data,
    revisionNote: normalizedNote,
    createdAt: { kind: 'server_time' },
  };

  return {
    ok: true,
    data: {
      releaseId: existingRelease.id,
      revisionId,
      parentDocPath: `economic_releases/${existingRelease.id}`,
      revisionDocPath: `economic_releases/${existingRelease.id}/revisions/${revisionId}`,
      mutatedParentFields: REVISION_PARENT_MUTATED_FIELDS,
      revisionDocumentKeys: RELEASE_REVISION_SCHEMA_FIELDS,
      parentPatch,
      revisionPayload,
    },
  };
}
