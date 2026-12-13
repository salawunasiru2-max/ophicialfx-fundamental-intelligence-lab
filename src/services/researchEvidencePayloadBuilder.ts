import { USD_INDICATOR_REGISTRY } from '../data/usdIndicatorRegistry';
import type { UsdIndicatorDefinition } from '../types/macro';
import {
  validateHttpsSourceUrl,
  type ServerTimeSentinel,
  type UtcTimestampValue,
} from './adminReleasePayloadBuilder';

/**
 * Pure domain validation & payload builder for `/research_evidence/{evidenceId}`.
 *
 * Strictly enforces:
 * - Zero Firebase imports, network calls, or wall-clock reads (`Date.now()` / `new Date()`).
 * - Exact 12-field schema alignment with `firestore.rules` `isValidResearchEvidence(data)`
 *   and `ResearchEvidenceDoc`.
 * - Preservation of `sourcePublishedUtc: null` when publication timestamp is unknown
 *   (never substituting collection time or wall-clock time).
 * - Valid unique Firestore document ID generation (`^[a-zA-Z0-9_-]{1,128}$`).
 */

export const RESEARCH_EVIDENCE_COLLECTION = 'research_evidence' as const;

export const VALID_RESEARCH_EVIDENCE_ID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;

export const MIN_RESEARCH_EVIDENCE_TITLE_LENGTH = 1;
export const MAX_RESEARCH_EVIDENCE_TITLE_LENGTH = 200;
export const MIN_RESEARCH_EVIDENCE_SOURCE_NAME_LENGTH = 1;
export const MAX_RESEARCH_EVIDENCE_SOURCE_NAME_LENGTH = 120;
export const MIN_RESEARCH_EVIDENCE_EXCERPT_LENGTH = 1;
export const MAX_RESEARCH_EVIDENCE_EXCERPT_LENGTH = 2000;
export const MAX_RESEARCH_EVIDENCE_ID_LENGTH = 128;

export const RESEARCH_EVIDENCE_SCHEMA_FIELDS = [
  'id',
  'ownerUid',
  'indicatorId',
  'releaseId',
  'forecastId',
  'title',
  'sourceName',
  'sourceUrl',
  'sourcePublishedUtc',
  'collectedUtc',
  'excerpt',
  'createdAt',
] as const;

export type ResearchEvidenceBuilderErrorCode =
  | 'INVALID_EVIDENCE_ID'
  | 'INVALID_OWNER_UID'
  | 'UNKNOWN_INDICATOR'
  | 'INVALID_RELEASE_ID'
  | 'INVALID_FORECAST_ID'
  | 'INVALID_TITLE'
  | 'INVALID_SOURCE_NAME'
  | 'INVALID_HTTPS_URL'
  | 'INVALID_SOURCE_PUBLISHED_UTC'
  | 'INVALID_EXCERPT';

export interface ResearchEvidenceBuilderError {
  code: ResearchEvidenceBuilderErrorCode;
  message: string;
}

export type ResearchEvidenceBuilderResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: ResearchEvidenceBuilderError };

export interface BuildResearchEvidenceInput {
  ownerUid: string;
  indicatorId: string;
  releaseId?: string | null;
  forecastId?: string | null;
  title: string;
  sourceName: string;
  sourceUrl: string;
  sourcePublishedUtcMs?: number | null;
  excerpt: string;
  /** Optional pre-validated explicit document ID; otherwise a unique valid ID is generated. */
  evidenceId?: string;
}

export interface ResearchEvidenceCreatePayload {
  id: string;
  ownerUid: string;
  indicatorId: string;
  releaseId: string | null;
  forecastId: string | null;
  title: string;
  sourceName: string;
  sourceUrl: string;
  sourcePublishedUtc: UtcTimestampValue | null;
  collectedUtc: ServerTimeSentinel;
  excerpt: string;
  createdAt: ServerTimeSentinel;
}

export interface ResearchEvidenceBuildOutput {
  evidenceId: string;
  docPath: string;
  documentKeys: readonly string[];
  payload: ResearchEvidenceCreatePayload;
}

const REGISTRY_BY_ID = new Map<string, UsdIndicatorDefinition>(
  USD_INDICATOR_REGISTRY.map((entry) => [entry.id, entry]),
);

let fallbackSequenceCounter = 0;

function fail(
  code: ResearchEvidenceBuilderErrorCode,
  message: string,
): ResearchEvidenceBuilderResult<never> {
  return {
    ok: false,
    error: { code, message },
  };
}

function sanitizeIdSegment(raw: string, maxLength: number): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '_');
  const trimmed = cleaned.slice(0, maxLength);
  return trimmed.length > 0 ? trimmed : 'item';
}

function generateRandomHexToken(): string {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi && typeof cryptoApi.randomUUID === 'function') {
    return cryptoApi.randomUUID().replace(/-/g, '');
  }
  if (cryptoApi && typeof cryptoApi.getRandomValues === 'function') {
    const bytes = new Uint8Array(16);
    cryptoApi.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  fallbackSequenceCounter += 1;
  return `seq${fallbackSequenceCounter.toString(36)}`;
}

/**
 * Pure unique evidence ID generator without wall-clock reads.
 * Produces an ID matching `^[a-zA-Z0-9_-]{1,128}$`.
 */
export function generateResearchEvidenceId(
  ownerUid: string,
  indicatorId: string,
): ResearchEvidenceBuilderResult<string> {
  if (
    typeof ownerUid !== 'string' ||
    !VALID_RESEARCH_EVIDENCE_ID_PATTERN.test(ownerUid)
  ) {
    return fail(
      'INVALID_OWNER_UID',
      `Invalid ownerUid "${String(ownerUid)}". Must match Firestore document ID constraints.`,
    );
  }

  if (
    typeof indicatorId !== 'string' ||
    !VALID_RESEARCH_EVIDENCE_ID_PATTERN.test(indicatorId) ||
    !REGISTRY_BY_ID.has(indicatorId)
  ) {
    return fail(
      'UNKNOWN_INDICATOR',
      `Indicator "${String(indicatorId)}" is missing or not in the canonical 22-indicator registry.`,
    );
  }

  const ownerSegment = sanitizeIdSegment(ownerUid, 18);
  const indicatorSegment = sanitizeIdSegment(indicatorId, 32);
  const token = generateRandomHexToken();
  const candidate = `ev__${indicatorSegment}__${ownerSegment}__${token}`.slice(
    0,
    MAX_RESEARCH_EVIDENCE_ID_LENGTH,
  );

  if (!VALID_RESEARCH_EVIDENCE_ID_PATTERN.test(candidate)) {
    return fail(
      'INVALID_EVIDENCE_ID',
      `Generated evidence ID "${candidate}" violates Firestore ID constraints.`,
    );
  }

  return { ok: true, data: candidate };
}

function validateNonEmptyBoundedText(
  raw: string,
  fieldName: string,
  minLen: number,
  maxLen: number,
  errorCode: ResearchEvidenceBuilderErrorCode,
): ResearchEvidenceBuilderResult<string> {
  if (typeof raw !== 'string') {
    return fail(errorCode, `${fieldName} must be a string.`);
  }
  const trimmed = raw.trim();
  if (trimmed.length < minLen || trimmed.length > maxLen) {
    return fail(
      errorCode,
      `${fieldName} must be ${minLen}-${maxLen} characters after trimming (received ${trimmed.length}).`,
    );
  }
  return { ok: true, data: trimmed };
}

function validateOptionalForeignId(
  raw: string | null | undefined,
  fieldName: 'releaseId' | 'forecastId',
  errorCode: 'INVALID_RELEASE_ID' | 'INVALID_FORECAST_ID',
): ResearchEvidenceBuilderResult<string | null> {
  if (raw === undefined || raw === null) {
    return { ok: true, data: null };
  }
  if (typeof raw !== 'string') {
    return fail(errorCode, `${fieldName} must be a string or null.`);
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return fail(
      errorCode,
      `${fieldName} cannot be an empty string; pass null or omit when unlinked.`,
    );
  }
  if (!VALID_RESEARCH_EVIDENCE_ID_PATTERN.test(trimmed)) {
    return fail(
      errorCode,
      `Invalid ${fieldName} "${trimmed}". Must be 1-${MAX_RESEARCH_EVIDENCE_ID_LENGTH} safe ID characters.`,
    );
  }
  return { ok: true, data: trimmed };
}

function validateSourcePublishedUtc(
  sourcePublishedUtcMs: number | null | undefined,
): ResearchEvidenceBuilderResult<UtcTimestampValue | null> {
  if (sourcePublishedUtcMs === undefined || sourcePublishedUtcMs === null) {
    return { ok: true, data: null };
  }
  if (
    typeof sourcePublishedUtcMs !== 'number' ||
    !Number.isFinite(sourcePublishedUtcMs)
  ) {
    return fail(
      'INVALID_SOURCE_PUBLISHED_UTC',
      'sourcePublishedUtcMs must be a finite UTC epoch millisecond number or null.',
    );
  }

  const normalizedMs = Object.is(sourcePublishedUtcMs, -0)
    ? 0
    : sourcePublishedUtcMs;

  return {
    ok: true,
    data: {
      kind: 'utc_ms',
      utcMs: normalizedMs,
      utcIso: new Date(normalizedMs).toISOString(),
    },
  };
}

/**
 * Validates and constructs a Firestore-rules-compliant `/research_evidence/{evidenceId}`
 * create payload with zero Firebase imports and zero wall-clock reads.
 */
export function buildResearchEvidenceCreatePayload(
  input: BuildResearchEvidenceInput,
): ResearchEvidenceBuilderResult<ResearchEvidenceBuildOutput> {
  if (
    typeof input.ownerUid !== 'string' ||
    !VALID_RESEARCH_EVIDENCE_ID_PATTERN.test(input.ownerUid)
  ) {
    return fail(
      'INVALID_OWNER_UID',
      `Invalid ownerUid "${String(input.ownerUid)}".`,
    );
  }

  if (
    typeof input.indicatorId !== 'string' ||
    !VALID_RESEARCH_EVIDENCE_ID_PATTERN.test(input.indicatorId) ||
    !REGISTRY_BY_ID.has(input.indicatorId)
  ) {
    return fail(
      'UNKNOWN_INDICATOR',
      `Indicator "${String(input.indicatorId)}" does not exist in the canonical 22-indicator registry.`,
    );
  }

  const releaseIdRes = validateOptionalForeignId(
    input.releaseId,
    'releaseId',
    'INVALID_RELEASE_ID',
  );
  if (!releaseIdRes.ok) {
    return releaseIdRes;
  }

  const forecastIdRes = validateOptionalForeignId(
    input.forecastId,
    'forecastId',
    'INVALID_FORECAST_ID',
  );
  if (!forecastIdRes.ok) {
    return forecastIdRes;
  }

  const titleRes = validateNonEmptyBoundedText(
    input.title,
    'title',
    MIN_RESEARCH_EVIDENCE_TITLE_LENGTH,
    MAX_RESEARCH_EVIDENCE_TITLE_LENGTH,
    'INVALID_TITLE',
  );
  if (!titleRes.ok) {
    return titleRes;
  }

  const sourceNameRes = validateNonEmptyBoundedText(
    input.sourceName,
    'sourceName',
    MIN_RESEARCH_EVIDENCE_SOURCE_NAME_LENGTH,
    MAX_RESEARCH_EVIDENCE_SOURCE_NAME_LENGTH,
    'INVALID_SOURCE_NAME',
  );
  if (!sourceNameRes.ok) {
    return sourceNameRes;
  }

  const sourceUrlRes = validateHttpsSourceUrl(input.sourceUrl);
  if (!sourceUrlRes.ok) {
    return fail('INVALID_HTTPS_URL', sourceUrlRes.error.message);
  }

  const publishedRes = validateSourcePublishedUtc(input.sourcePublishedUtcMs);
  if (!publishedRes.ok) {
    return publishedRes;
  }

  const excerptRes = validateNonEmptyBoundedText(
    input.excerpt,
    'excerpt',
    MIN_RESEARCH_EVIDENCE_EXCERPT_LENGTH,
    MAX_RESEARCH_EVIDENCE_EXCERPT_LENGTH,
    'INVALID_EXCERPT',
  );
  if (!excerptRes.ok) {
    return excerptRes;
  }

  let evidenceId: string;
  if (input.evidenceId !== undefined) {
    if (
      typeof input.evidenceId !== 'string' ||
      !VALID_RESEARCH_EVIDENCE_ID_PATTERN.test(input.evidenceId)
    ) {
      return fail(
        'INVALID_EVIDENCE_ID',
        `Invalid evidenceId "${String(input.evidenceId)}". Must match ${VALID_RESEARCH_EVIDENCE_ID_PATTERN.source}.`,
      );
    }
    evidenceId = input.evidenceId;
  } else {
    const generatedIdRes = generateResearchEvidenceId(
      input.ownerUid,
      input.indicatorId,
    );
    if (!generatedIdRes.ok) {
      return generatedIdRes;
    }
    evidenceId = generatedIdRes.data;
  }

  const payload: ResearchEvidenceCreatePayload = {
    id: evidenceId,
    ownerUid: input.ownerUid,
    indicatorId: input.indicatorId,
    releaseId: releaseIdRes.data,
    forecastId: forecastIdRes.data,
    title: titleRes.data,
    sourceName: sourceNameRes.data,
    sourceUrl: sourceUrlRes.data,
    sourcePublishedUtc: publishedRes.data,
    collectedUtc: { kind: 'server_time' },
    excerpt: excerptRes.data,
    createdAt: { kind: 'server_time' },
  };

  return {
    ok: true,
    data: {
      evidenceId,
      docPath: `${RESEARCH_EVIDENCE_COLLECTION}/${evidenceId}`,
      documentKeys: Object.keys(payload),
      payload,
    },
  };
}
