import { describe, expect, it, vi } from 'vitest';
import {
  buildResearchEvidenceCreatePayload,
  generateResearchEvidenceId,
  MAX_RESEARCH_EVIDENCE_EXCERPT_LENGTH,
  MAX_RESEARCH_EVIDENCE_ID_LENGTH,
  MAX_RESEARCH_EVIDENCE_SOURCE_NAME_LENGTH,
  MAX_RESEARCH_EVIDENCE_TITLE_LENGTH,
  RESEARCH_EVIDENCE_SCHEMA_FIELDS,
  VALID_RESEARCH_EVIDENCE_ID_PATTERN,
} from '../researchEvidencePayloadBuilder';

const VALID_INPUT = {
  ownerUid: 'researcher-uid-01',
  indicatorId: 'usd-nfp',
  releaseId: 'usd-nfp__2026-10',
  forecastId: 'researcher-uid-01__usd-nfp__2026-10',
  title: 'BLS Shelter & Core Services Pre-Release Notes',
  sourceName: 'Bureau of Labor Statistics',
  sourceUrl: 'https://www.bls.gov/news.release/cpi.nr0.htm',
  sourcePublishedUtcMs: Date.UTC(2026, 10, 10, 13, 30, 0),
  excerpt: 'OER deceleration and core goods disinflation point to a softer print.',
};

describe('researchEvidencePayloadBuilder', () => {
  it('builds a valid 12-field payload matching firestore.rules schema and server timestamps', () => {
    const res = buildResearchEvidenceCreatePayload(VALID_INPUT);
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.data.documentKeys).toEqual([...RESEARCH_EVIDENCE_SCHEMA_FIELDS]);
    expect(res.data.docPath).toBe(`research_evidence/${res.data.evidenceId}`);
    expect(res.data.evidenceId).toMatch(VALID_RESEARCH_EVIDENCE_ID_PATTERN);
    expect(res.data.evidenceId.length).toBeLessThanOrEqual(
      MAX_RESEARCH_EVIDENCE_ID_LENGTH,
    );

    expect(res.data.payload).toEqual({
      id: res.data.evidenceId,
      ownerUid: 'researcher-uid-01',
      indicatorId: 'usd-nfp',
      releaseId: 'usd-nfp__2026-10',
      forecastId: 'researcher-uid-01__usd-nfp__2026-10',
      title: 'BLS Shelter & Core Services Pre-Release Notes',
      sourceName: 'Bureau of Labor Statistics',
      sourceUrl: 'https://www.bls.gov/news.release/cpi.nr0.htm',
      sourcePublishedUtc: {
        kind: 'utc_ms',
        utcMs: Date.UTC(2026, 10, 10, 13, 30, 0),
        utcIso: '2026-11-10T13:30:00.000Z',
      },
      collectedUtc: { kind: 'server_time' },
      excerpt:
        'OER deceleration and core goods disinflation point to a softer print.',
      createdAt: { kind: 'server_time' },
    });
  });

  it('preserves sourcePublishedUtc as null when unknown and never calls Date.now()', () => {
    const dateNowSpy = vi.spyOn(Date, 'now');
    try {
      const omittedRes = buildResearchEvidenceCreatePayload({
        ownerUid: VALID_INPUT.ownerUid,
        indicatorId: VALID_INPUT.indicatorId,
        title: VALID_INPUT.title,
        sourceName: VALID_INPUT.sourceName,
        sourceUrl: VALID_INPUT.sourceUrl,
        excerpt: VALID_INPUT.excerpt,
      });

      expect(omittedRes.ok).toBe(true);
      if (omittedRes.ok) {
        expect(omittedRes.data.payload.sourcePublishedUtc).toBeNull();
        expect(omittedRes.data.payload.releaseId).toBeNull();
        expect(omittedRes.data.payload.forecastId).toBeNull();
      }

      const explicitNullRes = buildResearchEvidenceCreatePayload({
        ...VALID_INPUT,
        sourcePublishedUtcMs: null,
      });

      expect(explicitNullRes.ok).toBe(true);
      if (explicitNullRes.ok) {
        expect(explicitNullRes.data.payload.sourcePublishedUtc).toBeNull();
      }

      expect(dateNowSpy).not.toHaveBeenCalled();
    } finally {
      dateNowSpy.mockRestore();
    }
  });

  it('rejects non-finite sourcePublishedUtcMs and preserves numeric 0 epoch', () => {
    const nanRes = buildResearchEvidenceCreatePayload({
      ...VALID_INPUT,
      sourcePublishedUtcMs: Number.NaN,
    });
    expect(nanRes.ok).toBe(false);
    if (!nanRes.ok) {
      expect(nanRes.error.code).toBe('INVALID_SOURCE_PUBLISHED_UTC');
    }

    const zeroEpochRes = buildResearchEvidenceCreatePayload({
      ...VALID_INPUT,
      sourcePublishedUtcMs: -0,
    });
    expect(zeroEpochRes.ok).toBe(true);
    if (zeroEpochRes.ok) {
      expect(zeroEpochRes.data.payload.sourcePublishedUtc).toEqual({
        kind: 'utc_ms',
        utcMs: 0,
        utcIso: '1970-01-01T00:00:00.000Z',
      });
    }
  });

  it('validates title length strictly within 1..200 characters after trimming', () => {
    const emptyRes = buildResearchEvidenceCreatePayload({
      ...VALID_INPUT,
      title: '   ',
    });
    expect(emptyRes.ok).toBe(false);
    if (!emptyRes.ok) expect(emptyRes.error.code).toBe('INVALID_TITLE');

    const minRes = buildResearchEvidenceCreatePayload({
      ...VALID_INPUT,
      title: 'A',
    });
    expect(minRes.ok).toBe(true);

    const maxRes = buildResearchEvidenceCreatePayload({
      ...VALID_INPUT,
      title: 'T'.repeat(MAX_RESEARCH_EVIDENCE_TITLE_LENGTH),
    });
    expect(maxRes.ok).toBe(true);

    const overRes = buildResearchEvidenceCreatePayload({
      ...VALID_INPUT,
      title: 'T'.repeat(MAX_RESEARCH_EVIDENCE_TITLE_LENGTH + 1),
    });
    expect(overRes.ok).toBe(false);
    if (!overRes.ok) expect(overRes.error.code).toBe('INVALID_TITLE');
  });

  it('validates sourceName length strictly within 1..120 characters after trimming', () => {
    const emptyRes = buildResearchEvidenceCreatePayload({
      ...VALID_INPUT,
      sourceName: '\n\t ',
    });
    expect(emptyRes.ok).toBe(false);
    if (!emptyRes.ok) expect(emptyRes.error.code).toBe('INVALID_SOURCE_NAME');

    const minRes = buildResearchEvidenceCreatePayload({
      ...VALID_INPUT,
      sourceName: 'X',
    });
    expect(minRes.ok).toBe(true);

    const maxRes = buildResearchEvidenceCreatePayload({
      ...VALID_INPUT,
      sourceName: 'S'.repeat(MAX_RESEARCH_EVIDENCE_SOURCE_NAME_LENGTH),
    });
    expect(maxRes.ok).toBe(true);

    const overRes = buildResearchEvidenceCreatePayload({
      ...VALID_INPUT,
      sourceName: 'S'.repeat(MAX_RESEARCH_EVIDENCE_SOURCE_NAME_LENGTH + 1),
    });
    expect(overRes.ok).toBe(false);
    if (!overRes.ok) expect(overRes.error.code).toBe('INVALID_SOURCE_NAME');
  });

  it('validates excerpt length strictly within 1..2000 characters after trimming', () => {
    const emptyRes = buildResearchEvidenceCreatePayload({
      ...VALID_INPUT,
      excerpt: '   ',
    });
    expect(emptyRes.ok).toBe(false);
    if (!emptyRes.ok) expect(emptyRes.error.code).toBe('INVALID_EXCERPT');

    const minRes = buildResearchEvidenceCreatePayload({
      ...VALID_INPUT,
      excerpt: '1',
    });
    expect(minRes.ok).toBe(true);

    const maxRes = buildResearchEvidenceCreatePayload({
      ...VALID_INPUT,
      excerpt: 'E'.repeat(MAX_RESEARCH_EVIDENCE_EXCERPT_LENGTH),
    });
    expect(maxRes.ok).toBe(true);

    const overRes = buildResearchEvidenceCreatePayload({
      ...VALID_INPUT,
      excerpt: 'E'.repeat(MAX_RESEARCH_EVIDENCE_EXCERPT_LENGTH + 1),
    });
    expect(overRes.ok).toBe(false);
    if (!overRes.ok) expect(overRes.error.code).toBe('INVALID_EXCERPT');
  });

  it('requires valid HTTPS sourceUrl between 8 and 512 characters', () => {
    const badUrls = [
      'http://www.bls.gov/cpi',
      'javascript:alert(1)',
      'https://',
      'https:/',
      'not-a-url',
      `https://www.bls.gov/${'a'.repeat(500)}`,
    ];

    for (const sourceUrl of badUrls) {
      const res = buildResearchEvidenceCreatePayload({
        ...VALID_INPUT,
        sourceUrl,
      });
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error.code).toBe('INVALID_HTTPS_URL');
      }
    }

    const shortHttps = buildResearchEvidenceCreatePayload({
      ...VALID_INPUT,
      sourceUrl: 'https://a.co',
    });
    expect(shortHttps.ok).toBe(true);
  });

  it('validates indicatorId and optional releaseId/forecastId', () => {
    const unknownInd = buildResearchEvidenceCreatePayload({
      ...VALID_INPUT,
      indicatorId: 'non_existent_indicator',
    });
    expect(unknownInd.ok).toBe(false);
    if (!unknownInd.ok) expect(unknownInd.error.code).toBe('UNKNOWN_INDICATOR');

    const badRelease = buildResearchEvidenceCreatePayload({
      ...VALID_INPUT,
      releaseId: 'bad/slash/id',
    });
    expect(badRelease.ok).toBe(false);
    if (!badRelease.ok) expect(badRelease.error.code).toBe('INVALID_RELEASE_ID');

    const emptyRelease = buildResearchEvidenceCreatePayload({
      ...VALID_INPUT,
      releaseId: '   ',
    });
    expect(emptyRelease.ok).toBe(false);
    if (!emptyRelease.ok) {
      expect(emptyRelease.error.code).toBe('INVALID_RELEASE_ID');
    }

    const badForecast = buildResearchEvidenceCreatePayload({
      ...VALID_INPUT,
      forecastId: 'bad forecast id with spaces',
    });
    expect(badForecast.ok).toBe(false);
    if (!badForecast.ok) {
      expect(badForecast.error.code).toBe('INVALID_FORECAST_ID');
    }
  });

  it('generates distinct valid Firestore document IDs without reading wall clock', () => {
    const dateNowSpy = vi.spyOn(Date, 'now');
    try {
      const ids = new Set<string>();
      for (let i = 0; i < 20; i += 1) {
        const res = generateResearchEvidenceId(
          'researcher-uid-01',
          'usd-nfp',
        );
        expect(res.ok).toBe(true);
        if (res.ok) {
          expect(res.data).toMatch(VALID_RESEARCH_EVIDENCE_ID_PATTERN);
          expect(res.data.length).toBeLessThanOrEqual(
            MAX_RESEARCH_EVIDENCE_ID_LENGTH,
          );
          ids.add(res.data);
        }
      }
      expect(ids.size).toBe(20);
      expect(dateNowSpy).not.toHaveBeenCalled();
    } finally {
      dateNowSpy.mockRestore();
    }
  });

  it('validates explicit evidenceId if supplied', () => {
    const invalidExplicit = buildResearchEvidenceCreatePayload({
      ...VALID_INPUT,
      evidenceId: 'bad/id',
    });
    expect(invalidExplicit.ok).toBe(false);
    if (!invalidExplicit.ok) {
      expect(invalidExplicit.error.code).toBe('INVALID_EVIDENCE_ID');
    }

    const validExplicit = buildResearchEvidenceCreatePayload({
      ...VALID_INPUT,
      evidenceId: 'custom_evidence_id_01',
    });
    expect(validExplicit.ok).toBe(true);
    if (validExplicit.ok) {
      expect(validExplicit.data.evidenceId).toBe('custom_evidence_id_01');
      expect(validExplicit.data.payload.id).toBe('custom_evidence_id_01');
    }
  });

  it('preserves exact 2026-12-04T13:30:00.000Z timestamp and keeps omitted/null timestamps null without calling Date.now()', () => {
    const dateNowSpy = vi.spyOn(Date, 'now');
    try {
      const exactMs = Date.UTC(2026, 11, 4, 13, 30, 0);
      const exactRes = buildResearchEvidenceCreatePayload({
        ...VALID_INPUT,
        sourcePublishedUtcMs: exactMs,
      });

      expect(exactRes.ok).toBe(true);
      if (exactRes.ok) {
        expect(exactRes.data.payload.sourcePublishedUtc).toEqual({
          kind: 'utc_ms',
          utcMs: 1796391000000,
          utcIso: '2026-12-04T13:30:00.000Z',
        });
      }

      const nullRes = buildResearchEvidenceCreatePayload({
        ...VALID_INPUT,
        sourcePublishedUtcMs: null,
      });
      expect(nullRes.ok).toBe(true);
      if (nullRes.ok) {
        expect(nullRes.data.payload.sourcePublishedUtc).toBeNull();
      }

      expect(dateNowSpy).not.toHaveBeenCalled();
    } finally {
      dateNowSpy.mockRestore();
    }
  });
});
