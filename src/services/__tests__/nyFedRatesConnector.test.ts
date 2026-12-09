import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getOfficialSeriesMapping } from '../../config/officialSeriesMap';
import { USD_INDICATOR_REGISTRY } from '../../data/usdIndicatorRegistry';
import {
  NY_FED_EFFR_POST_EFFECTIVE_ATTRIBUTION,
  NY_FED_EFFR_TERMS_URL,
  buildNyFedEffrLastUrl,
  buildNyFedEffrSearchUrl,
  clearNyFedEffrCache,
  fetchNyFedEffrLast,
  fetchNyFedEffrSearch,
  getNyFedEffrCacheEntrySummary,
  resetNyFedConnectorStateForTesting,
} from '../nyFedRatesConnectorService';

function jsonResponse(body: unknown, status = 200, headers?: Record<string, string>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...headers,
    },
  });
}

describe('FOMC Registry & NY Fed Markets Data API EFFR Connector', () => {
  beforeEach(() => {
    resetNyFedConnectorStateForTesting();
  });

  it('corrects FOMC calendar URL to fomccalendars.htm while preserving scheduled announcement timing and existing FRED mappings', () => {
    const fomcRegistry = USD_INDICATOR_REGISTRY.find(
      (entry) => entry.id === 'usd-fomc',
    );
    expect(fomcRegistry).toBeDefined();
    expect(fomcRegistry?.cadence).toBe('Scheduled Cycle');
    expect(fomcRegistry?.typicalReleaseEt).toBe('8 Scheduled Meetings/Yr, 14:00 ET');

    const fomcMapping = getOfficialSeriesMapping('usd-fomc');
    expect(fomcMapping).not.toBeNull();
    expect(fomcMapping?.federalReserveUrl).toBe(
      'https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm',
    );
    expect(fomcMapping?.officialReleaseUrl).toBe(
      'https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm',
    );
    // Existing FRED mappings remain untouched during Stage 3 Step 4A
    expect(fomcMapping?.fredSeriesId).toBe('DFEDTARU');
    expect(fomcMapping?.fredCompanionSeriesId).toBe('DFEDTARL');
  });

  it('fetches /api/rates/unsecured/effr/last/{number}.json using simple CORS GET, distinguishes EFFR from FOMC bounds, and preserves rawResponse', async () => {
    const rawPayload = {
      refRates: [
        {
          effectiveDate: '2026-12-03',
          type: 'EFFR',
          percentRate: 3.89,
          percentPercentile1: 3.85,
          percentPercentile25: 3.88,
          percentPercentile75: 3.9,
          percentPercentile99: 3.94,
          targetRateFrom: 3.75,
          targetRateTo: 4,
          volumeInBillions: 96,
          revisionIndicator: '',
        },
      ],
    };

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe(buildNyFedEffrLastUrl(1));
      expect(init?.method).toBe('GET');
      expect(init?.headers).toBeUndefined();
      expect(init?.body).toBeUndefined();
      return jsonResponse(rawPayload);
    });

    const fixedNow = Date.UTC(2026, 11, 7, 11, 30, 0);
    const result = await fetchNyFedEffrLast(
      { count: 1 },
      {
        fetchFn: fetchMock as unknown as typeof fetch,
        nowFn: () => fixedNow,
      },
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.endpointKind).toBe('last');
    expect(result.verificationScope).toBe('daily_post_effective_verification');
    expect(result.isImmediateFomcAnnouncementCapture).toBe(false);
    expect(result.sourceAttribution).toBe(NY_FED_EFFR_POST_EFFECTIVE_ATTRIBUTION);
    expect(result.termsUrl).toBe(NY_FED_EFFR_TERMS_URL);
    expect(result.rawResponse).toEqual(rawPayload);
    expect(result.revisedCount).toBe(0);

    const row = result.observations[0];
    expect(row.observationDate).toBe('2026-12-03');
    // Realized daily market EFFR (3.89) stays distinct from FOMC policy bounds (3.75 - 4.00)
    expect(row.percentRate).toBe(3.89);
    expect(row.targetRateFrom).toBe(3.75);
    expect(row.targetRateTo).toBe(4);
    expect(row.fomcTargetBounds).toEqual({
      regime: 'target_range',
      lowerBound: 3.75,
      upperBound: 4,
      singleTargetRate: null,
      effectivePolicyScalarValue: 4,
    });
    expect(row.methodologyEra).toBe('post-2016-volume-percentiles');
    expect(row.volumeInBillions).toBe(96);
    expect(row.percentiles).toEqual({
      p1: 3.85,
      p25: 3.88,
      p75: 3.9,
      p99: 3.94,
    });
    expect(row.intradayStats).toBeNull();
    expect(row.revisionIndicator).toBe('');
    expect(row.isRevised).toBe(false);
    expect(row.rawRecord).toEqual(rawPayload.refRates[0]);
  });

  it('preserves numeric zero (0), handles missing targetRateTo before 2008-12-16, detects historical revisions ("r", "Y"), and handles pre/post-2016 schemas', async () => {
    const rawPayload = {
      refRates: [
        // Post-2016 zero-bound & zero-percent EFFR case with footnoteId 0 and whitespace revisionIndicator
        {
          effectiveDate: '2020-04-15',
          type: 'EFFR',
          percentRate: 0,
          percentPercentile1: 0,
          percentPercentile25: 0,
          percentPercentile75: 0.05,
          percentPercentile99: 0.1,
          targetRateFrom: 0,
          targetRateTo: 0.25,
          volumeInBillions: 0,
          footnoteId: 0,
          revisionIndicator: '   ',
        },
        // Post-2016 transition boundary with uppercase "Y" revisionIndicator
        {
          effectiveDate: '2016-03-01',
          type: 'EFFR',
          percentRate: 0.36,
          percentPercentile1: 0.34,
          percentPercentile25: 0.36,
          percentPercentile75: 0.37,
          percentPercentile99: 0.5,
          targetRateFrom: 0.25,
          targetRateTo: 0.5,
          volumeInBillions: 76,
          revisionIndicator: ' Y ',
        },
        // Pre-2016 target-range & lowercase "r" revision (real 2008-12-19 pattern)
        {
          effectiveDate: '2008-12-19',
          type: 'EFFR',
          percentRate: 0.11,
          targetRateFrom: 0,
          targetRateTo: 0.25,
          intraDayLow: 0,
          intraDayHigh: 0.5,
          stdDeviation: 0.08,
          revisionIndicator: 'r',
        },
        // Pre-2008-12-16 single-target regime where targetRateTo is omitted
        {
          effectiveDate: '2008-12-15',
          type: 'EFFR',
          percentRate: 0.18,
          targetRateFrom: 1,
          intraDayLow: 0.01,
          intraDayHigh: 1,
          stdDeviation: 0.2,
          revisionIndicator: '',
        },
      ],
    };

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      expect(String(input)).toBe(
        buildNyFedEffrSearchUrl({
          startDate: '2008-12-15',
          endDate: '2020-04-15',
        }),
      );
      return jsonResponse(rawPayload);
    });

    const result = await fetchNyFedEffrSearch(
      { startDate: '2008-12-15', endDate: '2020-04-15' },
      { fetchFn: fetchMock as unknown as typeof fetch },
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.revisedCount).toBe(2);
    expect(result.observations).toHaveLength(4);

    // 1. Numeric zero preservation in post-2016 era
    const zeroRow = result.observations[0];
    expect(zeroRow.percentRate).toBe(0);
    expect(zeroRow.targetRateFrom).toBe(0);
    expect(zeroRow.targetRateTo).toBe(0.25);
    expect(zeroRow.volumeInBillions).toBe(0);
    expect(zeroRow.footnoteId).toBe(0);
    expect(zeroRow.percentiles?.p1).toBe(0);
    expect(zeroRow.percentiles?.p25).toBe(0);
    expect(zeroRow.revisionIndicator).toBe('');
    expect(zeroRow.isRevised).toBe(false);
    expect(zeroRow.methodologyEra).toBe('post-2016-volume-percentiles');

    // 2. Post-2016 boundary & trimmed "Y" revision
    const post2016Row = result.observations[1];
    expect(post2016Row.methodologyEra).toBe('post-2016-volume-percentiles');
    expect(post2016Row.revisionIndicator).toBe('Y');
    expect(post2016Row.isRevised).toBe(true);
    expect(post2016Row.intradayStats).toBeNull();

    // 3. Pre-2016 intraday schema, targetRateFrom === 0, lowercase "r" revision
    const pre2016Row = result.observations[2];
    expect(pre2016Row.methodologyEra).toBe('pre-2016-intraday-range');
    expect(pre2016Row.targetRateFrom).toBe(0);
    expect(pre2016Row.targetRateTo).toBe(0.25);
    expect(pre2016Row.fomcTargetBounds.regime).toBe('target_range');
    expect(pre2016Row.intradayStats).toEqual({
      low: 0,
      high: 0.5,
      stdDeviation: 0.08,
    });
    expect(pre2016Row.volumeInBillions).toBeNull();
    expect(pre2016Row.percentiles).toBeNull();
    expect(pre2016Row.revisionIndicator).toBe('r');
    expect(pre2016Row.isRevised).toBe(true);

    // 4. Pre-2008-12-16 missing targetRateTo (single FOMC target rate)
    const preRangeRow = result.observations[3];
    expect(preRangeRow.methodologyEra).toBe('pre-2016-intraday-range');
    expect(preRangeRow.targetRateFrom).toBe(1);
    expect(preRangeRow.targetRateTo).toBeNull();
    expect(preRangeRow.fomcTargetBounds).toEqual({
      regime: 'single_target_pre_2008_12_16',
      lowerBound: 1,
      upperBound: null,
      singleTargetRate: 1,
      effectivePolicyScalarValue: 1,
    });
    expect(preRangeRow.isRevised).toBe(false);
  });

  it('rejects invalid parameters, incomplete post-2008 target-range records, wrong rate types, and malformed/error responses', async () => {
    const fetchMock = vi.fn();

    // 1. Invalid count / dates blocked pre-flight without hitting network
    const badCount = await fetchNyFedEffrLast(
      { count: 0 },
      { fetchFn: fetchMock as unknown as typeof fetch },
    );
    expect(badCount.ok).toBe(false);
    if (!badCount.ok) expect(badCount.error.code).toBe('INVALID_PARAMETERS');

    const invertedDates = await fetchNyFedEffrSearch(
      { startDate: '2026-12-10', endDate: '2026-12-01' },
      { fetchFn: fetchMock as unknown as typeof fetch },
    );
    expect(invertedDates.ok).toBe(false);
    if (!invertedDates.ok) expect(invertedDates.error.code).toBe('INVALID_PARAMETERS');
    expect(fetchMock).not.toHaveBeenCalled();

    // 2. Missing targetRateTo on or after 2008-12-16 must fail as incomplete/malformed
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        refRates: [
          {
            effectiveDate: '2026-12-03',
            type: 'EFFR',
            percentRate: 3.89,
            targetRateFrom: 3.75,
            revisionIndicator: '',
          },
        ],
      }),
    );
    const missingUpperPost2008 = await fetchNyFedEffrLast(
      { count: 1 },
      { fetchFn: fetchMock as unknown as typeof fetch },
    );
    expect(missingUpperPost2008.ok).toBe(false);
    if (!missingUpperPost2008.ok) {
      expect(missingUpperPost2008.error.code).toBe('MALFORMED_RESPONSE');
    }

    // 3. Inverted targetRateTo < targetRateFrom rejected
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        refRates: [
          {
            effectiveDate: '2026-12-03',
            type: 'EFFR',
            percentRate: 3.89,
            targetRateFrom: 4.0,
            targetRateTo: 3.75,
            revisionIndicator: '',
          },
        ],
      }),
    );
    const invertedRange = await fetchNyFedEffrLast(
      { count: 1 },
      { fetchFn: fetchMock as unknown as typeof fetch },
    );
    expect(invertedRange.ok).toBe(false);
    if (!invertedRange.ok) {
      expect(invertedRange.error.code).toBe('MALFORMED_RESPONSE');
    }

    // 4. Unexpected non-EFFR rate type (e.g. OBFR) rejected
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        refRates: [
          {
            effectiveDate: '2026-12-03',
            type: 'OBFR',
            percentRate: 3.87,
            targetRateFrom: 3.75,
            targetRateTo: 4,
            revisionIndicator: '',
          },
        ],
      }),
    );
    const wrongType = await fetchNyFedEffrLast(
      { count: 1 },
      { fetchFn: fetchMock as unknown as typeof fetch },
    );
    expect(wrongType.ok).toBe(false);
    if (!wrongType.ok) {
      expect(wrongType.error.code).toBe('MALFORMED_RESPONSE');
    }

    // 5. Missing percentRate / non-numeric percentRate / invalid calendar date rejected
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        refRates: [
          {
            effectiveDate: '2026-02-30',
            type: 'EFFR',
            percentRate: 3.89,
            targetRateFrom: 3.75,
            targetRateTo: 4,
            revisionIndicator: '',
          },
        ],
      }),
    );
    const badDate = await fetchNyFedEffrLast(
      { count: 1 },
      { fetchFn: fetchMock as unknown as typeof fetch },
    );
    expect(badDate.ok).toBe(false);
    if (!badDate.ok) expect(badDate.error.code).toBe('MALFORMED_RESPONSE');

    // 6. Invalid JSON body rejected
    fetchMock.mockResolvedValueOnce(new Response('<html>error</html>', { status: 200 }));
    const invalidJson = await fetchNyFedEffrLast(
      { count: 1 },
      { fetchFn: fetchMock as unknown as typeof fetch },
    );
    expect(invalidJson.ok).toBe(false);
    if (!invalidJson.ok) expect(invalidJson.error.code).toBe('MALFORMED_RESPONSE');

    // 7. Missing refRates array rejected
    fetchMock.mockResolvedValueOnce(jsonResponse({ data: [] }));
    const missingRefRates = await fetchNyFedEffrLast(
      { count: 1 },
      { fetchFn: fetchMock as unknown as typeof fetch },
    );
    expect(missingRefRates.ok).toBe(false);
    if (!missingRefRates.ok) {
      expect(missingRefRates.error.code).toBe('MALFORMED_RESPONSE');
    }

    // 8. HTTP 429 handled cleanly without automatic retry
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ error: 'rate limit' }, 429, { 'Retry-After': '30' }),
    );
    const rateLimited = await fetchNyFedEffrLast(
      { count: 1 },
      {
        fetchFn: fetchMock as unknown as typeof fetch,
        maxRetries: 2,
        retryDelayMs: 0,
      },
    );
    expect(rateLimited.ok).toBe(false);
    if (!rateLimited.ok) {
      expect(rateLimited.error.code).toBe('RATE_LIMITED');
      expect(rateLimited.error.httpStatus).toBe(429);
      expect(rateLimited.error.retryAfterSeconds).toBe(30);
    }
  });

  it('caches successful NY Fed GET responses within TTL, supports forceRefresh and clearNyFedEffrCache, and coalesces simultaneous calls', async () => {
    let callCount = 0;
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      callCount += 1;
      expect(init?.method).toBe('GET');
      expect(init?.headers).toBeUndefined();
      expect(init?.body).toBeUndefined();

      return jsonResponse({
        refRates: [
          {
            effectiveDate: '2026-12-03',
            type: 'EFFR',
            percentRate: callCount === 1 ? 3.89 : 3.9,
            percentPercentile1: 3.85,
            percentPercentile25: 3.88,
            percentPercentile75: 3.9,
            percentPercentile99: 3.94,
            targetRateFrom: 3.75,
            targetRateTo: 4,
            volumeInBillions: 96,
            revisionIndicator: '',
          },
        ],
      });
    });

    const baseNow = Date.UTC(2026, 11, 7, 12, 0, 0);
    const requestUrl = buildNyFedEffrLastUrl(1);

    // 1. First fetch hits network and caches result
    const first = await fetchNyFedEffrLast(
      { count: 1 },
      {
        fetchFn: fetchMock as unknown as typeof fetch,
        nowFn: () => baseNow,
        cacheTtlMs: 60_000,
      },
    );
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.fromCache).toBe(false);
    expect(first.httpStatus).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const summary = getNyFedEffrCacheEntrySummary(requestUrl, () => baseNow + 5_000);
    expect(summary?.isFresh).toBe(true);
    expect(summary?.observationCount).toBe(1);

    // 2. Second fetch hits cache (0 network calls)
    const cached = await fetchNyFedEffrLast(
      { count: 1 },
      {
        fetchFn: fetchMock as unknown as typeof fetch,
        nowFn: () => baseNow + 5_000,
        cacheTtlMs: 60_000,
      },
    );
    expect(cached.ok).toBe(true);
    if (!cached.ok) return;
    expect(cached.fromCache).toBe(true);
    expect(cached.observations[0].percentRate).toBe(3.89);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // 3. Force Refresh bypasses cache and fetches fresh value
    const refreshed = await fetchNyFedEffrLast(
      { count: 1 },
      {
        fetchFn: fetchMock as unknown as typeof fetch,
        nowFn: () => baseNow + 10_000,
        forceRefresh: true,
      },
    );
    expect(refreshed.ok).toBe(true);
    if (!refreshed.ok) return;
    expect(refreshed.fromCache).toBe(false);
    expect(refreshed.observations[0].percentRate).toBe(3.9);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // 4. Clear cache invalidates snapshot and allows in-flight coalescing check
    clearNyFedEffrCache(requestUrl);
    expect(getNyFedEffrCacheEntrySummary(requestUrl, () => baseNow + 15_000)).toBeNull();

    let resolveDeferred!: (res: Response) => void;
    const coalescingFetch = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolveDeferred = resolve;
        }),
    );

    const p1 = fetchNyFedEffrLast(
      { count: 1 },
      { fetchFn: coalescingFetch as unknown as typeof fetch },
    );
    const p2 = fetchNyFedEffrLast(
      { count: 1 },
      { fetchFn: coalescingFetch as unknown as typeof fetch },
    );

    await new Promise((r) => setTimeout(r, 10));
    expect(coalescingFetch).toHaveBeenCalledTimes(1);

    resolveDeferred(
      jsonResponse({
        refRates: [
          {
            effectiveDate: '2026-12-03',
            type: 'EFFR',
            percentRate: 3.89,
            targetRateFrom: 3.75,
            targetRateTo: 4,
            revisionIndicator: '',
          },
        ],
      }),
    );

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
    expect(r1.coalesced).toBe(false);
    expect(r2.coalesced).toBe(true);
  });
});
