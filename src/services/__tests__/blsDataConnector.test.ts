import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getOfficialSeriesMapping } from '../../config/officialSeriesMap';
import {
  BLS_API_V1_ENDPOINT,
  BLS_GET_THREE_YEAR_LIMIT_NOTE,
  BLS_V1_LIMITS,
  VERIFIED_BLS_RAW_UNITS,
  buildBlsV1GetSeriesUrl,
  clearBlsGetCache,
  fetchVerifiedBlsObservations,
  fetchVerifiedBlsSeriesViaBrowserGet,
  getBlsConnectorStatus,
  getBlsGetCacheEntrySummary,
  getVerifiedBlsCompanionTargetByIndicatorId,
  getVerifiedBlsSeriesCatalog,
  getVerifiedBlsTargetByIndicatorId,
  getVerifiedBlsTargetBySeriesId,
  resetBlsConnectorStateForTesting,
} from '../blsDataConnectorService';

function jsonResponse(body: unknown, status = 200, headers?: Record<string, string>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...headers,
    },
  });
}

describe('Official BLS Data Connector Service (v1)', () => {
  beforeEach(() => {
    resetBlsConnectorStateForTesting();
  });

  it('exposes the 12 verified primary BLS series from officialSeriesMap without unverified IDs', () => {
    const catalog = getVerifiedBlsSeriesCatalog();
    expect(catalog).toHaveLength(12);
    const ids = catalog.map((entry) => entry.blsSeriesId);
    expect(ids).toContain('CES0000000001');
    expect(ids).toContain('LNS14000000');
    expect(ids).toContain('CES0500000003');
    expect(ids).toContain('LNS11300000');
    expect(ids).toContain('JTS000000000000000JOL');
    expect(ids).toContain('JTS000000000000000HIL');
    expect(ids).toContain('JTS000000000000000QUL');
    expect(ids).toContain('CIS1010000000000Q');
    expect(ids).toContain('CUSR0000SA0');
    expect(ids).toContain('CUSR0000SA0L1E');
    expect(ids).toContain('WPSFD4');
    expect(ids).toContain('WPSFD49104');

    // ECI primary & companion targets are both in allowlist, with primary resolved for usd-eci
    const eciMapping = getOfficialSeriesMapping('usd-eci');
    expect(eciMapping?.blsSeriesId).toBe('CIS1010000000000Q');
    expect(eciMapping?.blsCompanionSeriesId).toBe('CIS1010000000000I');
    expect(eciMapping?.observationTransform).toBe('direct_reported');
    expect(eciMapping?.fredSeriesId).toBe('ECIALLCIV');

    expect(VERIFIED_BLS_RAW_UNITS.CIS1010000000000Q).toBe(
      '3-Month Percent Change (QoQ %, SA)',
    );
    expect(VERIFIED_BLS_RAW_UNITS.CIS1010000000000I).toBe(
      'Index (Dec 2005 = 100, SA)',
    );

    const eciPrimary = getVerifiedBlsTargetByIndicatorId('usd-eci');
    expect(eciPrimary?.blsSeriesId).toBe('CIS1010000000000Q');
    expect(eciPrimary?.blsCompanionSeriesId).toBe('CIS1010000000000I');
    expect(eciPrimary?.seriesRole).toBe('primary');
    expect(eciPrimary?.observationTransform).toBe('direct_reported');

    const eciCompanion = getVerifiedBlsCompanionTargetByIndicatorId('usd-eci');
    expect(eciCompanion?.blsSeriesId).toBe('CIS1010000000000I');
    expect(eciCompanion?.seriesRole).toBe('companion');
    expect(getVerifiedBlsTargetBySeriesId('CIS1010000000000I')?.rawUnit).toBe(
      'Index (Dec 2005 = 100, SA)',
    );
  });

  it('normalizes a valid BLS v1 POST JSON response and updates connector status', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe(BLS_API_V1_ENDPOINT);
      expect(init?.method).toBe('POST');
      const headers = init?.headers as Record<string, string>;
      expect(headers['Content-Type']).toBe('application/json');

      const parsedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      expect(parsedBody).toEqual({
        seriesid: ['LNS14000000', 'CES0000000001'],
        startyear: '2025',
        endyear: '2026',
      });
      expect('registrationkey' in parsedBody).toBe(false);

      return jsonResponse({
        status: 'REQUEST_SUCCEEDED',
        responseTime: 42,
        message: [],
        Results: {
          series: [
            {
              seriesID: 'LNS14000000',
              data: [
                {
                  year: '2026',
                  period: 'M11',
                  periodName: 'November',
                  value: '4.0',
                  footnotes: [{}],
                },
              ],
            },
            {
              seriesID: 'CES0000000001',
              data: [
                {
                  year: '2026',
                  period: 'M11',
                  periodName: 'November',
                  value: '159210',
                  footnotes: [{ code: 'P', text: 'preliminary' }],
                },
              ],
            },
          ],
        },
      });
    });

    const fixedNow = Date.UTC(2026, 11, 7, 11, 0, 0);
    const result = await fetchVerifiedBlsObservations(
      {
        seriesIds: ['LNS14000000', 'CES0000000001'],
        startYear: 2025,
        endYear: 2026,
      },
      {
        fetchFn: fetchMock as unknown as typeof fetch,
        nowFn: () => fixedNow,
        minRequestIntervalMs: 0,
      },
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.coalesced).toBe(false);
    expect(result.observations).toHaveLength(2);
    expect(result.observations[0]).toEqual({
      indicatorId: 'usd-unrate',
      officialSeriesId: 'LNS14000000',
      sourceAgency: 'Bureau of Labor Statistics (BLS)',
      observationYear: 2026,
      observationPeriod: 'M11',
      rawValue: 4.0,
      unit: 'Percent (%, SA)',
      sourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
      retrievedAt: new Date(fixedNow).toISOString(),
      validationStatus: 'valid',
      footnotes: [],
    });

    // Preserves original raw payroll level (159210 thousands) without computing MoM change
    expect(result.observations[1]).toEqual({
      indicatorId: 'usd-nfp',
      officialSeriesId: 'CES0000000001',
      sourceAgency: 'Bureau of Labor Statistics (BLS)',
      observationYear: 2026,
      observationPeriod: 'M11',
      rawValue: 159210,
      unit: 'Thousands of Persons (Level, SA)',
      sourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
      retrievedAt: new Date(fixedNow).toISOString(),
      validationStatus: 'valid',
      footnotes: [{ code: 'P', text: 'preliminary' }],
    });

    const status = getBlsConnectorStatus(() => fixedNow);
    expect(status.queriesUsedToday).toBe(1);
    expect(status.queriesRemainingToday).toBe(24);
    expect(status.lastSuccessfulFetchAt).toBe(new Date(fixedNow).toISOString());
    expect(status.lastError).toBeNull();
  });

  it('handles empty observation arrays cleanly without fabricating data', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        status: 'REQUEST_SUCCEEDED',
        message: ['No Data Available for Series JTS000000000000000JOL Year: 2026'],
        Results: {
          series: [
            {
              seriesID: 'JTS000000000000000JOL',
              data: [],
            },
          ],
        },
      }),
    );

    const result = await fetchVerifiedBlsObservations(
      {
        seriesIds: ['JTS000000000000000JOL'],
        startYear: 2026,
        endYear: 2026,
      },
      {
        fetchFn: fetchMock as unknown as typeof fetch,
        minRequestIntervalMs: 0,
      },
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.observations).toEqual([]);
    expect(result.seriesResults).toHaveLength(1);
    expect(result.seriesResults[0].isEmpty).toBe(true);
    expect(result.seriesResults[0].validCount).toBe(0);
    expect(result.seriesResults[0].missingValueCount).toBe(0);
  });

  it('distinguishes a real numeric zero ("0.0") from missing values ("-", "", null)', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        status: 'REQUEST_SUCCEEDED',
        message: [],
        Results: {
          series: [
            {
              seriesID: 'CUSR0000SA0',
              data: [
                {
                  year: '2026',
                  period: 'M10',
                  value: '0.0',
                  footnotes: [{}],
                },
                {
                  year: '2026',
                  period: 'M09',
                  value: '0',
                  footnotes: [{}],
                },
                {
                  year: '2026',
                  period: 'M08',
                  value: '-',
                  footnotes: [{}],
                },
                {
                  year: '2026',
                  period: 'M07',
                  value: '',
                  footnotes: [{}],
                },
                {
                  year: '2026',
                  period: 'M06',
                  value: null,
                  footnotes: [{}],
                },
              ],
            },
          ],
        },
      }),
    );

    const result = await fetchVerifiedBlsObservations(
      {
        seriesIds: ['CUSR0000SA0'],
        startYear: 2026,
        endYear: 2026,
      },
      {
        fetchFn: fetchMock as unknown as typeof fetch,
        minRequestIntervalMs: 0,
      },
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.seriesResults[0].validCount).toBe(2);
    expect(result.seriesResults[0].missingValueCount).toBe(3);

    // Real zeros preserved as numeric 0
    expect(result.observations[0].rawValue).toBe(0);
    expect(result.observations[0].validationStatus).toBe('valid');
    expect(result.observations[1].rawValue).toBe(0);
    expect(result.observations[1].validationStatus).toBe('valid');

    // Missing observations preserved strictly as null (never 0)
    expect(result.observations[2].rawValue).toBeNull();
    expect(result.observations[2].validationStatus).toBe('missing_value');
    expect(result.observations[3].rawValue).toBeNull();
    expect(result.observations[3].validationStatus).toBe('missing_value');
    expect(result.observations[4].rawValue).toBeNull();
    expect(result.observations[4].validationStatus).toBe('missing_value');
  });

  it('preserves non-empty footnotes and strips empty placeholder objects', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        status: 'REQUEST_SUCCEEDED',
        message: [],
        Results: {
          series: [
            {
              seriesID: 'WPSFD49104',
              data: [
                {
                  year: '2026',
                  period: 'M10',
                  value: '145.284',
                  footnotes: [
                    {},
                    { code: 'P', text: 'Preliminary. All indexes are subject to revision four months after original publication.' },
                    { code: 'R', text: 'Revised.' },
                  ],
                },
              ],
            },
          ],
        },
      }),
    );

    const result = await fetchVerifiedBlsObservations(
      {
        seriesIds: ['WPSFD49104'],
        startYear: 2026,
        endYear: 2026,
      },
      {
        fetchFn: fetchMock as unknown as typeof fetch,
        minRequestIntervalMs: 0,
      },
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.observations[0].footnotes).toEqual([
      {
        code: 'P',
        text: 'Preliminary. All indexes are subject to revision four months after original publication.',
      },
      { code: 'R', text: 'Revised.' },
    ]);
  });

  it('rejects unverified/unknown series IDs pre-flight and detects series ID errors or mismatches in response', async () => {
    const fetchMock = vi.fn();

    // 1. Pre-flight check rejects unverified or non-BLS indicator IDs without hitting network
    const unverifiedRes = await fetchVerifiedBlsObservations(
      {
        indicatorIds: ['usd-retail'],
        startYear: 2025,
        endYear: 2026,
      },
      { fetchFn: fetchMock as unknown as typeof fetch },
    );
    expect(unverifiedRes.ok).toBe(false);
    if (!unverifiedRes.ok) {
      expect(unverifiedRes.error.code).toBe('INVALID_SERIES_ID');
    }
    expect(fetchMock).not.toHaveBeenCalled();

    const unknownRes = await fetchVerifiedBlsObservations(
      {
        seriesIds: ['MADEUP_SERIES_123'],
        startYear: 2025,
        endYear: 2026,
      },
      { fetchFn: fetchMock as unknown as typeof fetch },
    );
    expect(unknownRes.ok).toBe(false);
    if (!unknownRes.ok) {
      expect(unknownRes.error.code).toBe('INVALID_SERIES_ID');
    }
    expect(fetchMock).not.toHaveBeenCalled();

    // 2. BLS warns about nonexistent series in message
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        status: 'REQUEST_SUCCEEDED',
        message: ['Series does not exist for Series LNS14000000'],
        Results: { series: [{ seriesID: 'LNS14000000', data: [] }] },
      }),
    );

    const blsInvalidRes = await fetchVerifiedBlsObservations(
      {
        seriesIds: ['LNS14000000'],
        startYear: 2026,
        endYear: 2026,
      },
      {
        fetchFn: fetchMock as unknown as typeof fetch,
        minRequestIntervalMs: 0,
      },
    );
    expect(blsInvalidRes.ok).toBe(false);
    if (!blsInvalidRes.ok) {
      expect(blsInvalidRes.error.code).toBe('INVALID_SERIES_ID');
    }

    // 3. Response returns wrong seriesID vs requested seriesID
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        status: 'REQUEST_SUCCEEDED',
        message: [],
        Results: { series: [{ seriesID: 'CES0000000001', data: [] }] },
      }),
    );

    const mismatchRes = await fetchVerifiedBlsObservations(
      {
        seriesIds: ['LNS14000000'],
        startYear: 2026,
        endYear: 2026,
      },
      {
        fetchFn: fetchMock as unknown as typeof fetch,
        minRequestIntervalMs: 0,
      },
    );
    expect(mismatchRes.ok).toBe(false);
    if (!mismatchRes.ok) {
      expect(mismatchRes.error.code).toBe('SERIES_MISMATCH');
    }
  });

  it('rejects malformed payloads, invalid dates/periods, non-numeric values, and non-succeeded BLS statuses', async () => {
    const fetchMock = vi.fn();

    // 1. Invalid JSON body
    fetchMock.mockResolvedValueOnce(
      new Response('<html>500</html>', { status: 200 }),
    );
    const badJson = await fetchVerifiedBlsObservations(
      { seriesIds: ['LNS14000000'], startYear: 2026, endYear: 2026 },
      { fetchFn: fetchMock as unknown as typeof fetch, minRequestIntervalMs: 0 },
    );
    expect(badJson.ok).toBe(false);
    if (!badJson.ok) expect(badJson.error.code).toBe('MALFORMED_RESPONSE');

    // 2. Non-numeric garbage in value (must never coerce to NaN or 0)
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        status: 'REQUEST_SUCCEEDED',
        message: [],
        Results: {
          series: [
            {
              seriesID: 'LNS14000000',
              data: [{ year: '2026', period: 'M11', value: '4.0abc', footnotes: [] }],
            },
          ],
        },
      }),
    );
    const badNum = await fetchVerifiedBlsObservations(
      { seriesIds: ['LNS14000000'], startYear: 2026, endYear: 2026 },
      { fetchFn: fetchMock as unknown as typeof fetch, minRequestIntervalMs: 0 },
    );
    expect(badNum.ok).toBe(false);
    if (!badNum.ok) expect(badNum.error.code).toBe('MALFORMED_RESPONSE');

    // 3. Invalid period code
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        status: 'REQUEST_SUCCEEDED',
        message: [],
        Results: {
          series: [
            {
              seriesID: 'LNS14000000',
              data: [{ year: '2026', period: 'M99', value: '4.1', footnotes: [] }],
            },
          ],
        },
      }),
    );
    const badPeriod = await fetchVerifiedBlsObservations(
      { seriesIds: ['LNS14000000'], startYear: 2026, endYear: 2026 },
      { fetchFn: fetchMock as unknown as typeof fetch, minRequestIntervalMs: 0 },
    );
    expect(badPeriod.ok).toBe(false);
    if (!badPeriod.ok) expect(badPeriod.error.code).toBe('MALFORMED_RESPONSE');

    // 4. REQUEST_NOT_PROCESSED envelope
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        status: 'REQUEST_NOT_PROCESSED',
        message: ['Invalid query parameters'],
        Results: null,
      }),
    );
    const failedStatus = await fetchVerifiedBlsObservations(
      { seriesIds: ['LNS14000000'], startYear: 2026, endYear: 2026 },
      { fetchFn: fetchMock as unknown as typeof fetch, minRequestIntervalMs: 0 },
    );
    expect(failedStatus.ok).toBe(false);
    if (!failedStatus.ok) expect(failedStatus.error.code).toBe('BLS_API_ERROR');
  });

  it('handles HTTP 429 gracefully without automatic retry and records error telemetry', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse(
        { status: 'REQUEST_NOT_PROCESSED', message: ['Rate limit exceeded'] },
        429,
        { 'Retry-After': '60' },
      ),
    );

    const fixedNow = Date.UTC(2026, 11, 7, 12, 0, 0);
    const result = await fetchVerifiedBlsObservations(
      {
        seriesIds: ['LNS14000000'],
        startYear: 2026,
        endYear: 2026,
      },
      {
        fetchFn: fetchMock as unknown as typeof fetch,
        nowFn: () => fixedNow,
        minRequestIntervalMs: 0,
        maxRetries: 2,
        retryDelayMs: 0,
      },
    );

    // Must not automatically retry HTTP 429
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.ok).toBe(false);
    if (result.ok) return;

    expect(result.error.code).toBe('RATE_LIMITED');
    expect(result.error.httpStatus).toBe(429);
    expect(result.error.retryAfterSeconds).toBe(60);

    const status = getBlsConnectorStatus(() => fixedNow);
    expect(status.lastError?.code).toBe('RATE_LIMITED');
    expect(status.lastSuccessfulFetchAt).toBeNull();
  });

  it('handles network timeouts with AbortSignal and bounded transient retry', async () => {
    const fetchMock = vi.fn(
      (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(init.signal?.reason ?? new Error('Aborted'));
          });
        }),
    );

    const result = await fetchVerifiedBlsObservations(
      {
        seriesIds: ['LNS14000000'],
        startYear: 2026,
        endYear: 2026,
      },
      {
        fetchFn: fetchMock as unknown as typeof fetch,
        timeoutMs: 15,
        maxRetries: 1,
        retryDelayMs: 0,
        minRequestIntervalMs: 0,
      },
    );

    // 1 initial attempt + 1 bounded retry
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('TIMEOUT');
    }
    expect(getBlsConnectorStatus().queriesUsedToday).toBe(2);
  });

  it('enforces 25-series, 10-year, and 25-daily-query limits without exceeding BLS quotas', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        status: 'REQUEST_SUCCEEDED',
        message: [],
        Results: { series: [{ seriesID: 'LNS14000000', data: [] }] },
      }),
    );

    // 1. > 25 series rejected pre-flight
    const tooManySeries = Array.from({ length: 26 }, () => 'LNS14000000');
    const overSeriesRes = await fetchVerifiedBlsObservations(
      { seriesIds: tooManySeries, startYear: 2026, endYear: 2026 },
      { fetchFn: fetchMock as unknown as typeof fetch },
    );
    expect(overSeriesRes.ok).toBe(false);
    if (!overSeriesRes.ok) expect(overSeriesRes.error.code).toBe('REQUEST_LIMIT_EXCEEDED');
    expect(fetchMock).not.toHaveBeenCalled();

    // 2. > 10 years rejected pre-flight (2016..2026 is 11 calendar years)
    const overYearsRes = await fetchVerifiedBlsObservations(
      { seriesIds: ['LNS14000000'], startYear: 2016, endYear: 2026 },
      { fetchFn: fetchMock as unknown as typeof fetch },
    );
    expect(overYearsRes.ok).toBe(false);
    if (!overYearsRes.ok) expect(overYearsRes.error.code).toBe('REQUEST_LIMIT_EXCEEDED');
    expect(fetchMock).not.toHaveBeenCalled();

    // 3. Daily 25-query limit enforced
    const dayNow = Date.UTC(2026, 11, 7, 13, 0, 0);
    for (let i = 0; i < BLS_V1_LIMITS.maxDailyQueries; i += 1) {
      const okRes = await fetchVerifiedBlsObservations(
        { seriesIds: ['LNS14000000'], startYear: 2026, endYear: 2026 },
        {
          fetchFn: fetchMock as unknown as typeof fetch,
          nowFn: () => dayNow + i,
          minRequestIntervalMs: 0,
        },
      );
      expect(okRes.ok).toBe(true);
    }

    expect(fetchMock).toHaveBeenCalledTimes(25);
    expect(getBlsConnectorStatus(() => dayNow).queriesRemainingToday).toBe(0);

    // 26th request same day must be blocked without invoking fetch
    const blockedRes = await fetchVerifiedBlsObservations(
      { seriesIds: ['LNS14000000'], startYear: 2026, endYear: 2026 },
      {
        fetchFn: fetchMock as unknown as typeof fetch,
        nowFn: () => dayNow + 100,
        minRequestIntervalMs: 0,
      },
    );
    expect(blockedRes.ok).toBe(false);
    if (!blockedRes.ok) {
      expect(blockedRes.error.code).toBe('DAILY_LIMIT_EXCEEDED');
    }
    expect(fetchMock).toHaveBeenCalledTimes(25);
  });

  it('coalesces simultaneous identical requests into a single BLS query', async () => {
    let resolveFetch!: (value: Response) => void;
    const fetchMock = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
    );

    const opts = {
      fetchFn: fetchMock as unknown as typeof fetch,
      minRequestIntervalMs: 0,
    };

    const p1 = fetchVerifiedBlsObservations(
      { seriesIds: ['LNS14000000', 'CES0000000001'], startYear: 2025, endYear: 2026 },
      opts,
    );
    // Identical series in reversed order + via indicatorIds should coalesce cleanly
    const p2 = fetchVerifiedBlsObservations(
      { indicatorIds: ['usd-nfp', 'usd-unrate'], startYear: 2025, endYear: 2026 },
      opts,
    );

    // Let microtask queue dispatch throttle task before resolving
    await new Promise((r) => setTimeout(r, 10));
    expect(fetchMock).toHaveBeenCalledTimes(1);

    resolveFetch(
      jsonResponse({
        status: 'REQUEST_SUCCEEDED',
        message: [],
        Results: {
          series: [
            { seriesID: 'LNS14000000', data: [] },
            { seriesID: 'CES0000000001', data: [] },
          ],
        },
      }),
    );

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
    expect(r1.coalesced).toBe(false);
    expect(r2.coalesced).toBe(true);
    expect(getBlsConnectorStatus().queriesUsedToday).toBe(1);
  });

  it('fetches ECI primary CIS1010000000000Q directly without recalculating from companion index CIS1010000000000I', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { seriesid: string[] };
      expect(body.seriesid).toEqual(['CIS1010000000000Q', 'CIS1010000000000I']);

      return jsonResponse({
        status: 'REQUEST_SUCCEEDED',
        message: [],
        Results: {
          series: [
            {
              seriesID: 'CIS1010000000000Q',
              data: [
                {
                  year: '2026',
                  period: 'Q03',
                  periodName: '3rd Quarter',
                  latest: 'true',
                  value: '0.8',
                  footnotes: [{}],
                },
              ],
            },
            {
              seriesID: 'CIS1010000000000I',
              data: [
                {
                  year: '2026',
                  period: 'Q03',
                  periodName: '3rd Quarter',
                  latest: 'true',
                  value: '178.574',
                  footnotes: [{}],
                },
                {
                  year: '2026',
                  period: 'Q02',
                  periodName: '2nd Quarter',
                  value: '177.178',
                  footnotes: [{}],
                },
              ],
            },
          ],
        },
      });
    });

    const res = await fetchVerifiedBlsObservations(
      {
        seriesIds: ['CIS1010000000000Q', 'CIS1010000000000I'],
        startYear: 2025,
        endYear: 2026,
      },
      {
        fetchFn: fetchMock as unknown as typeof fetch,
        minRequestIntervalMs: 0,
      },
    );

    expect(res.ok).toBe(true);
    if (!res.ok) return;

    // Exact BLS reported 0.8 preserved directly (NOT unrounded 0.7879... recalculated from 178.574 / 177.178)
    expect(res.seriesResults[0].officialSeriesId).toBe('CIS1010000000000Q');
    expect(res.seriesResults[0].rawUnit).toBe('3-Month Percent Change (QoQ %, SA)');
    expect(res.seriesResults[0].observations[0]).toMatchObject({
      indicatorId: 'usd-eci',
      officialSeriesId: 'CIS1010000000000Q',
      observationYear: 2026,
      observationPeriod: 'Q03',
      rawValue: 0.8,
      unit: '3-Month Percent Change (QoQ %, SA)',
      validationStatus: 'valid',
    });

    // Companion index preserved separately with its Dec 2005 = 100 unit
    expect(res.seriesResults[1].officialSeriesId).toBe('CIS1010000000000I');
    expect(res.seriesResults[1].rawUnit).toBe('Index (Dec 2005 = 100, SA)');
    expect(res.seriesResults[1].observations[0]).toMatchObject({
      indicatorId: 'usd-eci',
      officialSeriesId: 'CIS1010000000000I',
      observationYear: 2026,
      observationPeriod: 'Q03',
      rawValue: 178.574,
      unit: 'Index (Dec 2005 = 100, SA)',
      validationStatus: 'valid',
    });
  });
});

describe('BLS Browser GET Transport (Simple CORS, 1 Series / Request, 3-Year Limit)', () => {
  beforeEach(() => {
    resetBlsConnectorStateForTesting();
  });

  it('sends strictly a GET request with no custom headers and no body, preserves 3-year limitation metadata, and distinguishes 0 from missing null', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe(buildBlsV1GetSeriesUrl('CUSR0000SA0'));
      expect(init?.method).toBe('GET');
      expect(init?.headers).toBeUndefined();
      expect(init?.body).toBeUndefined();

      return jsonResponse({
        status: 'REQUEST_SUCCEEDED',
        message: [],
        Results: {
          series: [
            {
              seriesID: 'CUSR0000SA0',
              data: [
                {
                  year: '2026',
                  period: 'M10',
                  value: '315.45',
                  footnotes: [{}],
                },
                {
                  year: '2025',
                  period: 'M12',
                  value: '0.0',
                  footnotes: [{ code: 'P', text: 'Preliminary' }],
                },
                {
                  year: '2024',
                  period: 'M01',
                  value: '-',
                  footnotes: [{}],
                },
              ],
            },
          ],
        },
      });
    });

    const fixedNow = Date.UTC(2026, 11, 7, 14, 0, 0);
    const result = await fetchVerifiedBlsSeriesViaBrowserGet(
      { seriesId: 'CUSR0000SA0' },
      {
        fetchFn: fetchMock as unknown as typeof fetch,
        nowFn: () => fixedNow,
        minRequestIntervalMs: 0,
      },
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.transport).toBe('browser-get-v1');
    expect(result.threeYearWindowOnly).toBe(true);
    expect(result.historyLimitNote).toBe(BLS_GET_THREE_YEAR_LIMIT_NOTE);
    expect(result.yearsCovered).toEqual([2026, 2025, 2024]);
    expect(result.sourceAttribution).toContain('Not Real-Time');
    expect(result.retrievedAt).toBe(new Date(fixedNow).toISOString());
    expect(result.fromCache).toBe(false);
    expect(result.coalesced).toBe(false);
    expect(result.validCount).toBe(2);
    expect(result.missingValueCount).toBe(1);
    expect(result.observations[1].rawValue).toBe(0);
    expect(result.observations[1].validationStatus).toBe('valid');
    expect(result.observations[2].rawValue).toBeNull();
    expect(result.observations[2].validationStatus).toBe('missing_value');
  });

  it('caches per-series GET responses within TTL and respects forceRefresh and clearBlsGetCache', async () => {
    let callCount = 0;
    const fetchMock = vi.fn(async () => {
      callCount += 1;
      return jsonResponse({
        status: 'REQUEST_SUCCEEDED',
        message: [],
        Results: {
          series: [
            {
              seriesID: 'LNS14000000',
              data: [
                {
                  year: '2026',
                  period: 'M11',
                  value: callCount === 1 ? '4.0' : '4.1',
                  footnotes: [{}],
                },
              ],
            },
          ],
        },
      });
    });

    const baseNow = Date.UTC(2026, 11, 7, 15, 0, 0);

    // 1. Live fetch populates cache
    const first = await fetchVerifiedBlsSeriesViaBrowserGet(
      { seriesId: 'LNS14000000' },
      {
        fetchFn: fetchMock as unknown as typeof fetch,
        nowFn: () => baseNow,
        minRequestIntervalMs: 0,
        cacheTtlMs: 60_000,
      },
    );
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.fromCache).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(getBlsConnectorStatus(() => baseNow).queriesUsedToday).toBe(1);

    const cacheSummary = getBlsGetCacheEntrySummary('LNS14000000', () => baseNow + 10_000);
    expect(cacheSummary?.isFresh).toBe(true);
    expect(cacheSummary?.observationCount).toBe(1);

    // 2. Subsequent call within TTL hits cache (0 network calls, 0 quota consumed)
    const cached = await fetchVerifiedBlsSeriesViaBrowserGet(
      { indicatorId: 'usd-unrate' },
      {
        fetchFn: fetchMock as unknown as typeof fetch,
        nowFn: () => baseNow + 10_000,
        minRequestIntervalMs: 0,
        cacheTtlMs: 60_000,
      },
    );
    expect(cached.ok).toBe(true);
    if (!cached.ok) return;
    expect(cached.fromCache).toBe(true);
    expect(cached.retrievedAt).toBe(first.retrievedAt);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(getBlsConnectorStatus(() => baseNow + 10_000).queriesUsedToday).toBe(1);

    // 3. forceRefresh bypasses cache and performs a fresh GET
    const refreshed = await fetchVerifiedBlsSeriesViaBrowserGet(
      { seriesId: 'LNS14000000' },
      {
        fetchFn: fetchMock as unknown as typeof fetch,
        nowFn: () => baseNow + 20_000,
        minRequestIntervalMs: 0,
        forceRefresh: true,
      },
    );
    expect(refreshed.ok).toBe(true);
    if (!refreshed.ok) return;
    expect(refreshed.fromCache).toBe(false);
    expect(refreshed.observations[0].rawValue).toBe(4.1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(getBlsConnectorStatus(() => baseNow + 20_000).queriesUsedToday).toBe(2);

    // 4. clearBlsGetCache invalidates cached entry
    clearBlsGetCache('LNS14000000');
    expect(getBlsGetCacheEntrySummary('LNS14000000', () => baseNow + 25_000)).toBeNull();
  });

  it('coalesces simultaneous GET requests for the same series into 1 HTTP call', async () => {
    let resolveFetch!: (value: Response) => void;
    const fetchMock = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
    );

    const opts = {
      fetchFn: fetchMock as unknown as typeof fetch,
      minRequestIntervalMs: 0,
    };

    const p1 = fetchVerifiedBlsSeriesViaBrowserGet(
      { seriesId: 'LNS11300000' },
      opts,
    );
    const p2 = fetchVerifiedBlsSeriesViaBrowserGet(
      { indicatorId: 'usd-civpart' },
      opts,
    );

    await new Promise((r) => setTimeout(r, 10));
    expect(fetchMock).toHaveBeenCalledTimes(1);

    resolveFetch(
      jsonResponse({
        status: 'REQUEST_SUCCEEDED',
        message: [],
        Results: {
          series: [{ seriesID: 'LNS11300000', data: [] }],
        },
      }),
    );

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
    expect(r1.coalesced).toBe(false);
    expect(r2.coalesced).toBe(true);
    expect(getBlsConnectorStatus().queriesUsedToday).toBe(1);
  });

  it('rejects unverified series IDs, malformed GET JSON/data, HTTP errors, HTTP 429, and enforces daily 25-query budget', async () => {
    const fetchMock = vi.fn();
    const dayNow = Date.UTC(2026, 11, 7, 16, 0, 0);

    // 1. Unverified/non-BLS indicator blocked without fetch
    const badTarget = await fetchVerifiedBlsSeriesViaBrowserGet(
      { indicatorId: 'usd-retail' },
      {
        fetchFn: fetchMock as unknown as typeof fetch,
        nowFn: () => dayNow,
      },
    );
    expect(badTarget.ok).toBe(false);
    if (!badTarget.ok) expect(badTarget.error.code).toBe('INVALID_SERIES_ID');
    expect(fetchMock).not.toHaveBeenCalled();

    // 2. Malformed JSON response
    fetchMock.mockResolvedValueOnce(new Response('not-json', { status: 200 }));
    const badJson = await fetchVerifiedBlsSeriesViaBrowserGet(
      { seriesId: 'LNS14000000' },
      {
        fetchFn: fetchMock as unknown as typeof fetch,
        nowFn: () => dayNow,
        minRequestIntervalMs: 0,
      },
    );
    expect(badJson.ok).toBe(false);
    if (!badJson.ok) expect(badJson.error.code).toBe('MALFORMED_RESPONSE');

    // 3. HTTP 429 handled without automatic retry
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ status: 'REQUEST_NOT_PROCESSED' }, 429, { 'Retry-After': '120' }),
    );
    const rateLimited = await fetchVerifiedBlsSeriesViaBrowserGet(
      { seriesId: 'LNS14000000' },
      {
        fetchFn: fetchMock as unknown as typeof fetch,
        nowFn: () => dayNow,
        minRequestIntervalMs: 0,
        maxRetries: 2,
        retryDelayMs: 0,
      },
    );
    expect(rateLimited.ok).toBe(false);
    if (!rateLimited.ok) {
      expect(rateLimited.error.code).toBe('RATE_LIMITED');
      expect(rateLimited.error.httpStatus).toBe(429);
      expect(rateLimited.error.retryAfterSeconds).toBe(120);
    }

    // 4. Exhaust remaining daily quota (2 used so far -> 23 more allowed, 26th blocked)
    for (let i = 0; i < 23; i += 1) {
      fetchMock.mockResolvedValueOnce(
        jsonResponse({
          status: 'REQUEST_SUCCEEDED',
          message: [],
          Results: { series: [{ seriesID: 'LNS14000000', data: [] }] },
        }),
      );
      const okRes = await fetchVerifiedBlsSeriesViaBrowserGet(
        { seriesId: 'LNS14000000' },
        {
          fetchFn: fetchMock as unknown as typeof fetch,
          nowFn: () => dayNow + i,
          minRequestIntervalMs: 0,
          forceRefresh: true,
        },
      );
      expect(okRes.ok).toBe(true);
    }

    const callsBeforeLimit = fetchMock.mock.calls.length;
    const quotaBlocked = await fetchVerifiedBlsSeriesViaBrowserGet(
      { seriesId: 'LNS14000000' },
      {
        fetchFn: fetchMock as unknown as typeof fetch,
        nowFn: () => dayNow + 50,
        minRequestIntervalMs: 0,
        forceRefresh: true,
      },
    );
    expect(quotaBlocked.ok).toBe(false);
    if (!quotaBlocked.ok) {
      expect(quotaBlocked.error.code).toBe('DAILY_LIMIT_EXCEEDED');
    }
    expect(fetchMock.mock.calls.length).toBe(callsBeforeLimit);
  });

  it('fetches ECI primary CIS1010000000000Q via indicatorId and companion CIS1010000000000I via seriesId over browser GET', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          status: 'REQUEST_SUCCEEDED',
          message: [],
          Results: {
            series: [
              {
                seriesID: 'CIS1010000000000Q',
                data: [
                  {
                    year: '2026',
                    period: 'Q03',
                    value: '0.8',
                    footnotes: [{}],
                  },
                ],
              },
            ],
          },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          status: 'REQUEST_SUCCEEDED',
          message: [],
          Results: {
            series: [
              {
                seriesID: 'CIS1010000000000I',
                data: [
                  {
                    year: '2026',
                    period: 'Q03',
                    value: '178.574',
                    footnotes: [{}],
                  },
                ],
              },
            ],
          },
        }),
      );

    const primaryRes = await fetchVerifiedBlsSeriesViaBrowserGet(
      { indicatorId: 'usd-eci' },
      {
        fetchFn: fetchMock as unknown as typeof fetch,
        minRequestIntervalMs: 0,
      },
    );
    expect(primaryRes.ok).toBe(true);
    if (primaryRes.ok) {
      expect(primaryRes.officialSeriesId).toBe('CIS1010000000000Q');
      expect(primaryRes.observations[0].rawValue).toBe(0.8);
      expect(primaryRes.observations[0].unit).toBe(
        '3-Month Percent Change (QoQ %, SA)',
      );
    }

    const companionRes = await fetchVerifiedBlsSeriesViaBrowserGet(
      { indicatorId: 'usd-eci', seriesId: 'CIS1010000000000I' },
      {
        fetchFn: fetchMock as unknown as typeof fetch,
        minRequestIntervalMs: 0,
      },
    );
    expect(companionRes.ok).toBe(true);
    if (companionRes.ok) {
      expect(companionRes.officialSeriesId).toBe('CIS1010000000000I');
      expect(companionRes.observations[0].rawValue).toBe(178.574);
      expect(companionRes.observations[0].unit).toBe(
        'Index (Dec 2005 = 100, SA)',
      );
    }
  });
});

