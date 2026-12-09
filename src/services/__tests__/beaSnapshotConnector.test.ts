import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BEA_ANNUALIZATION_NOTICE,
  BEA_SNAPSHOT_URLS,
  BEA_SOURCE_AGENCY,
  clearBeaSnapshotCache,
  fetchAllBeaIndicatorSnapshots,
  fetchBeaIndicatorSnapshot,
  getBeaSnapshotCacheEntrySummary,
  getBeaSnapshotTarget,
  getVerifiedBeaSnapshotCatalog,
  resetBeaConnectorStateForTesting,
  validateAndNormalizeBeaSnapshotPayload,
  type BeaSnapshotIndicatorId,
} from '../beaSnapshotConnectorService';

function jsonResponse(
  body: unknown,
  status = 200,
  headers?: Record<string, string>,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...headers,
    },
  });
}

const VALID_SHA =
  '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

// Deterministic synthetic test fixtures (never presented as live economic readings)
function makeGdpFixture(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: '1.0.0',
    indicatorId: 'usd-gdp',
    indicatorCode: 'GDP',
    sourceAgency: 'Bureau of Economic Analysis (BEA)',
    generatedAtUtc: '2026-12-09T08:00:00.000Z',
    sourceFile: 'NipaDataQ.txt',
    sourceLastModified: '2026-12-01T13:30:00.000Z',
    validationStatus: 'valid',
    series: [
      {
        seriesCode: 'A191RL',
        sourceTable: 'T10101',
        resolvedLine: 1,
        frequency: 'Quarterly',
        metricName: 'Fisher Quantity Index',
        calculationType: 'Percent change, annual rate',
        observations: [
          { period: '2020Q1', value: -1.5 },
          { period: '2020Q2', value: 0 },
          { period: '2020Q3', value: 2.5 },
        ],
      },
      {
        seriesCode: 'A191RX',
        sourceTable: 'T10106',
        resolvedLine: 1,
        frequency: 'Quarterly',
        metricName: 'Chained Dollars',
        calculationType: 'Level',
        observations: [
          { period: '2020Q1', value: 1000000 },
          { period: '2020Q2', value: 0 },
          { period: '2020Q3', value: 1006250 },
        ],
      },
    ],
    sha256: VALID_SHA,
    ...overrides,
  };
}

function makePceHeadlineFixture(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: '1.0.0',
    indicatorId: 'usd-pce-headline',
    indicatorCode: 'PCE_HEADLINE',
    sourceAgency: 'Bureau of Economic Analysis (BEA)',
    generatedAtUtc: '2026-12-09T08:00:00.000Z',
    sourceFile: 'NipaDataM.txt',
    sourceLastModified: '2026-12-01T13:30:00.000Z',
    validationStatus: 'valid',
    series: [
      {
        seriesCode: 'DPCERG',
        sourceTable: 'T20804',
        resolvedLine: 1,
        frequency: 'Monthly',
        metricName: 'Fisher Price Index',
        calculationType: 'Level',
        observations: [
          { period: '2020M01', value: 100.0 },
          { period: '2020M02', value: 100.2 },
        ],
      },
      {
        seriesCode: 'DPCERGM',
        sourceTable: 'T20807',
        resolvedLine: 1,
        frequency: 'Monthly',
        metricName: 'Fisher Price Index',
        calculationType: 'Percent change',
        observations: [
          { period: '2020M01', value: 0 },
          { period: '2020M02', value: 0.2 },
        ],
      },
    ],
    sha256: VALID_SHA,
    ...overrides,
  };
}

function makePceCoreFixture(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: '1.0.0',
    indicatorId: 'usd-pce-core',
    indicatorCode: 'PCE_CORE',
    sourceAgency: 'Bureau of Economic Analysis (BEA)',
    generatedAtUtc: '2026-12-09T08:00:00.000Z',
    sourceFile: 'NipaDataM.txt',
    sourceLastModified: '2026-12-01T13:30:00.000Z',
    validationStatus: 'valid',
    series: [
      {
        seriesCode: 'DPCCRG',
        sourceTable: 'T20804',
        resolvedLine: 25,
        frequency: 'Monthly',
        metricName: 'Fisher Price Index',
        calculationType: 'Level',
        observations: [
          { period: '2020M01', value: 110.0 },
          { period: '2020M02', value: 110.1 },
        ],
      },
      {
        seriesCode: 'DPCCRGM',
        sourceTable: 'T20807',
        resolvedLine: 25,
        frequency: 'Monthly',
        metricName: 'Fisher Price Index',
        calculationType: 'Percent change',
        observations: [
          { period: '2020M01', value: 0 },
          { period: '2020M02', value: 0.1 },
        ],
      },
    ],
    sha256: VALID_SHA,
    ...overrides,
  };
}

describe('BEA Public Snapshot Connector Service (Step 3 Suite)', () => {
  beforeEach(() => {
    resetBeaConnectorStateForTesting();
  });

  it('exposes all 3 snapshot endpoints, all 6 verified BEA series codes, exact indicator/snapshot mappings, and annualization/unit distinctions', () => {
    const catalog = getVerifiedBeaSnapshotCatalog();
    expect(catalog).toHaveLength(3);
    expect(catalog.map((entry) => entry.snapshotUrl)).toEqual([
      'https://salawunasiru2-max.github.io/ophicialfx-bea-snapshots/bea/latest/gdp.json',
      'https://salawunasiru2-max.github.io/ophicialfx-bea-snapshots/bea/latest/pce-headline.json',
      'https://salawunasiru2-max.github.io/ophicialfx-bea-snapshots/bea/latest/pce-core.json',
    ]);

    const gdp = getBeaSnapshotTarget('usd-gdp');
    const headline = getBeaSnapshotTarget('usd-pce-headline');
    const core = getBeaSnapshotTarget('usd-pce-core');
    expect(getBeaSnapshotTarget('usd-cpi-core')).toBeNull();

    // Indicator ID -> Registry code -> Snapshot indicatorCode mappings
    expect(gdp?.registryCode).toBe('GDP-QOQ');
    expect(gdp?.expectedSnapshotIndicatorCode).toBe('GDP');
    expect(gdp?.primarySeriesCode).toBe('A191RL');

    expect(headline?.registryCode).toBe('PCE-HEADLINE');
    expect(headline?.expectedSnapshotIndicatorCode).toBe('PCE_HEADLINE');
    expect(headline?.primarySeriesCode).toBe('DPCERGM');

    expect(core?.registryCode).toBe('PCE-CORE');
    expect(core?.expectedSnapshotIndicatorCode).toBe('PCE_CORE');
    expect(core?.primarySeriesCode).toBe('DPCCRGM');

    // Verify all 6 series codes, units, scaling, and annualization distinctions
    const allSeriesCodes = catalog.flatMap((entry) =>
      Object.keys(entry.seriesSpecs),
    );
    expect(allSeriesCodes.sort()).toEqual([
      'A191RL',
      'A191RX',
      'DPCCRG',
      'DPCCRGM',
      'DPCERG',
      'DPCERGM',
    ]);

    expect(gdp?.seriesSpecs.A191RL).toMatchObject({
      seriesCode: 'A191RL',
      expectedTable: 'T10101',
      expectedLine: 1,
      allowDynamicLineDrift: false,
      seasonalAdjustment: 'SAAR',
      isAnnualizedRate: true,
      defaultScale: 0,
      unit: 'Percent change, annual rate (QoQ SAAR %)',
      observationTransform: 'direct_reported',
    });

    expect(gdp?.seriesSpecs.A191RX).toMatchObject({
      seriesCode: 'A191RX',
      expectedTable: 'T10106',
      expectedLine: 1,
      allowDynamicLineDrift: false,
      seasonalAdjustment: 'SA',
      isAnnualizedRate: false,
      defaultScale: -6,
      unit: 'Millions of Chained (2017) Dollars (SA)',
      observationTransform: 'direct_reported',
    });

    expect(headline?.seriesSpecs.DPCERGM).toMatchObject({
      seriesCode: 'DPCERGM',
      expectedTable: 'T20807',
      expectedLine: 1,
      seasonalAdjustment: 'SA',
      isAnnualizedRate: false,
      defaultScale: 0,
      unit: 'Monthly Percent Change (MoM %, non-annualized, SA)',
      observationTransform: 'direct_reported',
    });

    expect(headline?.seriesSpecs.DPCERG).toMatchObject({
      seriesCode: 'DPCERG',
      expectedTable: 'T20804',
      expectedLine: 1,
      seasonalAdjustment: 'SA',
      isAnnualizedRate: false,
      defaultScale: 0,
      unit: 'Fisher Price Index (2017 = 100, SA)',
      observationTransform: 'percent_change_from_index_or_level',
    });

    expect(core?.seriesSpecs.DPCCRGM).toMatchObject({
      seriesCode: 'DPCCRGM',
      expectedTable: 'T20807',
      expectedLine: 25,
      allowDynamicLineDrift: true,
      seasonalAdjustment: 'SA',
      isAnnualizedRate: false,
      defaultScale: 0,
      unit: 'Monthly Percent Change (MoM %, non-annualized, SA)',
      observationTransform: 'direct_reported',
    });

    expect(core?.seriesSpecs.DPCCRG).toMatchObject({
      seriesCode: 'DPCCRG',
      expectedTable: 'T20804',
      expectedLine: 25,
      allowDynamicLineDrift: true,
      seasonalAdjustment: 'SA',
      isAnnualizedRate: false,
      defaultScale: 0,
      unit: 'Fisher Price Index (2017 = 100, SA)',
      observationTransform: 'percent_change_from_index_or_level',
    });
  });

  it('fetches all 3 endpoints with CORS-safe simple GET (no custom headers/body), normalizes all 6 series, preserves valid zero (-0 -> 0), and allows dynamic Core PCE line drift', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      // Simple CORS GET strictly requires method 'GET' and zero custom headers or body
      expect(init?.method).toBe('GET');
      expect(init?.headers).toBeUndefined();
      expect(init?.body).toBeUndefined();

      const url = String(input);
      if (url === BEA_SNAPSHOT_URLS.gdp) {
        return jsonResponse(makeGdpFixture());
      }
      if (url === BEA_SNAPSHOT_URLS.pceHeadline) {
        return jsonResponse(makePceHeadlineFixture());
      }
      if (url === BEA_SNAPSHOT_URLS.pceCore) {
        return jsonResponse(
          makePceCoreFixture({
            series: [
              { ...makePceCoreFixture().series[0], resolvedLine: 26 },
              { ...makePceCoreFixture().series[1], resolvedLine: 26 },
            ],
          }),
        );
      }
      return jsonResponse({ error: 'unexpected url' }, 404);
    });

    const fixedNow = Date.UTC(2026, 11, 9, 10, 0, 0);
    const all = await fetchAllBeaIndicatorSnapshots({
      fetchFn: fetchMock as unknown as typeof fetch,
      nowFn: () => fixedNow,
    });

    expect(fetchMock).toHaveBeenCalledTimes(3);

    const gdp = all['usd-gdp'];
    expect(gdp.ok).toBe(true);
    if (!gdp.ok) return;
    expect(gdp.annualizationNotice).toBe(BEA_ANNUALIZATION_NOTICE);
    expect(gdp.series.map((s) => s.seriesCode)).toEqual(['A191RL', 'A191RX']);
    expect(gdp.series[0].isAnnualizedRate).toBe(true);
    expect(gdp.series[0].observations[1].value).toBe(0);
    expect(Object.is(gdp.series[0].observations[1].value, 0)).toBe(true);
    expect(gdp.series[1].isAnnualizedRate).toBe(false);
    expect(gdp.series[1].defaultScale).toBe(-6);
    expect(gdp.series[1].observations[1].value).toBe(0);
    expect(gdp.normalizedObservations).toHaveLength(6);
    expect(gdp.normalizedObservations[1]).toEqual({
      indicatorId: 'usd-gdp',
      officialSeriesId: 'A191RL',
      sourceAgency: BEA_SOURCE_AGENCY,
      observationYear: 2020,
      observationPeriod: 'Q2',
      rawValue: 0,
      unit: 'Percent change, annual rate (QoQ SAAR %)',
      sourceUrl: 'https://www.bea.gov/data/gdp/gross-domestic-product',
      retrievedAt: new Date(fixedNow).toISOString(),
      validationStatus: 'valid',
      footnotes: [],
    });

    const headline = all['usd-pce-headline'];
    expect(headline.ok).toBe(true);
    if (!headline.ok) return;
    expect(headline.series.map((s) => s.seriesCode)).toEqual([
      'DPCERGM',
      'DPCERG',
    ]);
    expect(headline.series[0].isAnnualizedRate).toBe(false);
    expect(headline.series[0].observations[0].value).toBe(0);
    expect(headline.series[1].unit).toBe('Fisher Price Index (2017 = 100, SA)');

    const core = all['usd-pce-core'];
    expect(core.ok).toBe(true);
    if (!core.ok) return;
    expect(core.series.map((s) => s.seriesCode)).toEqual([
      'DPCCRGM',
      'DPCCRG',
    ]);
    expect(core.series[0].resolvedLine).toBe(26);
    expect(core.series[0].expectedLine).toBe(25);
    expect(core.series[0].lineMatchesExpected).toBe(false);
    expect(core.series[0].observations[0].value).toBe(0);

    // Direct negative zero normalization check (-0 -> +0)
    const coreTarget = getBeaSnapshotTarget('usd-pce-core')!;
    const negZeroCheck = validateAndNormalizeBeaSnapshotPayload(
      makePceCoreFixture({
        series: [
          makePceCoreFixture().series[0],
          {
            ...makePceCoreFixture().series[1],
            observations: [{ period: '2020M01', value: -0 }],
          },
        ],
      }),
      coreTarget,
      new Date(fixedNow).toISOString(),
      fixedNow,
    );
    expect(negZeroCheck.ok).toBe(true);
    if (negZeroCheck.ok) {
      expect(Object.is(negZeroCheck.series[0].latestObservation.value, 0)).toBe(
        true,
      );
      expect(
        Object.is(negZeroCheck.normalizedObservations[2].rawValue, -0),
      ).toBe(false);
    }
  });

  it('rejects malformed JSON, HTML responses, HTTP 404, 429, 500, and exhausted 503 server errors while retrying transient 502', async () => {
    const fetchMock = vi.fn();
    const fixedNow = Date.UTC(2026, 11, 9, 11, 0, 0);

    // 1. Malformed JSON with application/json Content-Type
    fetchMock.mockResolvedValueOnce(
      new Response('{not-valid-json', {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    const badJson = await fetchBeaIndicatorSnapshot(
      { indicatorId: 'usd-gdp' },
      {
        fetchFn: fetchMock as unknown as typeof fetch,
        nowFn: () => fixedNow,
      },
    );
    expect(badJson.ok).toBe(false);
    if (!badJson.ok) expect(badJson.error.code).toBe('MALFORMED_RESPONSE');

    // 2. HTML 200 response with text/html Content-Type
    fetchMock.mockResolvedValueOnce(
      new Response('<!doctype html><html><body>Page</body></html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      }),
    );
    const htmlWithHeader = await fetchBeaIndicatorSnapshot(
      { indicatorId: 'usd-gdp' },
      {
        fetchFn: fetchMock as unknown as typeof fetch,
        nowFn: () => fixedNow,
      },
    );
    expect(htmlWithHeader.ok).toBe(false);
    if (!htmlWithHeader.ok) {
      expect(htmlWithHeader.error.code).toBe('MALFORMED_RESPONSE');
      expect(htmlWithHeader.error.message).toContain('text/html');
    }

    // 3. HTML 200 response with omitted Content-Type header (fails JSON parse)
    fetchMock.mockResolvedValueOnce(
      new Response('<html>fallback</html>', { status: 200 }),
    );
    const htmlWithoutHeader = await fetchBeaIndicatorSnapshot(
      { indicatorId: 'usd-gdp' },
      {
        fetchFn: fetchMock as unknown as typeof fetch,
        nowFn: () => fixedNow,
      },
    );
    expect(htmlWithoutHeader.ok).toBe(false);
    if (!htmlWithoutHeader.ok) {
      expect(htmlWithoutHeader.error.code).toBe('MALFORMED_RESPONSE');
    }

    // 4. HTTP 404 Not Found (no retries)
    fetchMock.mockResolvedValueOnce(
      new Response('<html>404 Not Found</html>', {
        status: 404,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      }),
    );
    const notFound = await fetchBeaIndicatorSnapshot(
      { indicatorId: 'usd-pce-headline' },
      {
        fetchFn: fetchMock as unknown as typeof fetch,
        nowFn: () => fixedNow,
        maxRetries: 2,
        retryDelayMs: 0,
      },
    );
    expect(notFound.ok).toBe(false);
    if (!notFound.ok) {
      expect(notFound.error.code).toBe('HTTP_ERROR');
      expect(notFound.error.httpStatus).toBe(404);
    }

    // 5. HTTP 429 Rate Limited (no retries, preserves Retry-After)
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ error: 'rate limit' }, 429, { 'Retry-After': '60' }),
    );
    const rateLimited = await fetchBeaIndicatorSnapshot(
      { indicatorId: 'usd-pce-core' },
      {
        fetchFn: fetchMock as unknown as typeof fetch,
        nowFn: () => fixedNow,
        maxRetries: 2,
        retryDelayMs: 0,
      },
    );
    expect(rateLimited.ok).toBe(false);
    if (!rateLimited.ok) {
      expect(rateLimited.error.code).toBe('RATE_LIMITED');
      expect(rateLimited.error.httpStatus).toBe(429);
      expect(rateLimited.error.retryAfterSeconds).toBe(60);
    }

    // 6. HTTP 500 Internal Server Error (non-transient -> single call)
    const countBefore500 = fetchMock.mock.calls.length;
    fetchMock.mockResolvedValueOnce(
      new Response('Internal Server Error', { status: 500 }),
    );
    const server500 = await fetchBeaIndicatorSnapshot(
      { indicatorId: 'usd-gdp' },
      {
        fetchFn: fetchMock as unknown as typeof fetch,
        nowFn: () => fixedNow,
        maxRetries: 1,
        retryDelayMs: 0,
      },
    );
    expect(server500.ok).toBe(false);
    if (!server500.ok) {
      expect(server500.error.code).toBe('HTTP_ERROR');
      expect(server500.error.httpStatus).toBe(500);
    }
    expect(fetchMock.mock.calls.length - countBefore500).toBe(1);

    // 7. HTTP 503 Service Unavailable exhausting transient retry budget (2 calls)
    const countBefore503 = fetchMock.mock.calls.length;
    fetchMock.mockResolvedValueOnce(
      new Response('Service Unavailable', { status: 503 }),
    );
    fetchMock.mockResolvedValueOnce(
      new Response('Service Unavailable', { status: 503 }),
    );
    const server503 = await fetchBeaIndicatorSnapshot(
      { indicatorId: 'usd-gdp' },
      {
        fetchFn: fetchMock as unknown as typeof fetch,
        nowFn: () => fixedNow,
        maxRetries: 1,
        retryDelayMs: 0,
      },
    );
    expect(server503.ok).toBe(false);
    if (!server503.ok) {
      expect(server503.error.code).toBe('HTTP_ERROR');
      expect(server503.error.httpStatus).toBe(503);
    }
    expect(fetchMock.mock.calls.length - countBefore503).toBe(2);

    // 8. Transient HTTP 502 recovers on retry
    fetchMock.mockResolvedValueOnce(
      new Response('Bad Gateway', { status: 502 }),
    );
    fetchMock.mockResolvedValueOnce(jsonResponse(makeGdpFixture()));
    const recovered502 = await fetchBeaIndicatorSnapshot(
      { indicatorId: 'usd-gdp' },
      {
        fetchFn: fetchMock as unknown as typeof fetch,
        nowFn: () => fixedNow,
        maxRetries: 1,
        retryDelayMs: 0,
      },
    );
    expect(recovered502.ok).toBe(true);

    // 9. Unsupported indicatorId and aborted signal reject without hitting network
    const callsBeforeInvalid = fetchMock.mock.calls.length;
    const unsupported = await fetchBeaIndicatorSnapshot(
      { indicatorId: 'usd-nfp' as BeaSnapshotIndicatorId },
      { fetchFn: fetchMock as unknown as typeof fetch },
    );
    expect(unsupported.ok).toBe(false);
    if (!unsupported.ok) {
      expect(unsupported.error.code).toBe('INVALID_INDICATOR_ID');
    }

    const abortCtrl = new AbortController();
    abortCtrl.abort();
    const aborted = await fetchBeaIndicatorSnapshot(
      { indicatorId: 'usd-pce-headline' },
      {
        fetchFn: fetchMock as unknown as typeof fetch,
        signal: abortCtrl.signal,
      },
    );
    expect(aborted.ok).toBe(false);
    if (!aborted.ok) expect(aborted.error.code).toBe('ABORTED');
    expect(fetchMock.mock.calls.length).toBe(callsBeforeInvalid);
  });

  it('rejects NaN, Infinity, -Infinity, null, non-numeric values, invalid/duplicate periods, mismatched metadata, and detects stale snapshots', async () => {
    const gdpTarget = getBeaSnapshotTarget('usd-gdp')!;
    const pceHeadlineTarget = getBeaSnapshotTarget('usd-pce-headline')!;
    const nowMs = Date.UTC(2026, 11, 9, 12, 0, 0);
    const nowIso = new Date(nowMs).toISOString();

    // Non-finite & invalid observation values directly against validator
    for (const invalidVal of [
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      null,
      undefined,
      '2.5',
      {},
    ]) {
      const res = validateAndNormalizeBeaSnapshotPayload(
        makeGdpFixture({
          series: [
            {
              ...makeGdpFixture().series[0],
              observations: [{ period: '2020Q1', value: invalidVal }],
            },
            makeGdpFixture().series[1],
          ],
        }),
        gdpTarget,
        nowIso,
        nowMs,
      );
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.error.code).toBe('MALFORMED_RESPONSE');
    }

    // Invalid quarterly & monthly periods + duplicate periods
    for (const badQuarterPeriod of ['2020Q5', '2020Q0', '2020M01', '2020-Q1', 2020]) {
      const res = validateAndNormalizeBeaSnapshotPayload(
        makeGdpFixture({
          series: [
            {
              ...makeGdpFixture().series[0],
              observations: [{ period: badQuarterPeriod, value: 1.0 }],
            },
            makeGdpFixture().series[1],
          ],
        }),
        gdpTarget,
        nowIso,
        nowMs,
      );
      expect(res.ok).toBe(false);
    }

    for (const badMonthPeriod of ['2020M00', '2020M13', '2020Q1', '2020-01']) {
      const res = validateAndNormalizeBeaSnapshotPayload(
        makePceHeadlineFixture({
          series: [
            makePceHeadlineFixture().series[0],
            {
              ...makePceHeadlineFixture().series[1],
              observations: [{ period: badMonthPeriod, value: 0.1 }],
            },
          ],
        }),
        pceHeadlineTarget,
        nowIso,
        nowMs,
      );
      expect(res.ok).toBe(false);
    }

    const duplicatePeriod = validateAndNormalizeBeaSnapshotPayload(
      makeGdpFixture({
        series: [
          {
            ...makeGdpFixture().series[0],
            observations: [
              { period: '2020Q1', value: 1.0 },
              { period: '2020Q1', value: 1.2 },
            ],
          },
          makeGdpFixture().series[1],
        ],
      }),
      gdpTarget,
      nowIso,
      nowMs,
    );
    expect(duplicatePeriod.ok).toBe(false);

    // Null value delivered over JSON HTTP fetch also rejected
    const fetchMock = vi.fn().mockResolvedValueOnce(
      jsonResponse(
        makeGdpFixture({
          series: [
            {
              ...makeGdpFixture().series[0],
              observations: [{ period: '2020Q1', value: null }],
            },
            makeGdpFixture().series[1],
          ],
        }),
      ),
    );
    const nullOverHttp = await fetchBeaIndicatorSnapshot(
      { indicatorId: 'usd-gdp' },
      { fetchFn: fetchMock as unknown as typeof fetch, nowFn: () => nowMs },
    );
    expect(nullOverHttp.ok).toBe(false);
    if (!nullOverHttp.ok) {
      expect(nullOverHttp.error.code).toBe('MALFORMED_RESPONSE');
    }

    // Metadata rejections: mismatched indicatorId, sourceAgency, validationStatus, sha256, non-drift line change
    expect(
      validateAndNormalizeBeaSnapshotPayload(
        makeGdpFixture({ indicatorId: 'usd-pce-core' }),
        gdpTarget,
        nowIso,
        nowMs,
      ).ok,
    ).toBe(false);
    expect(
      validateAndNormalizeBeaSnapshotPayload(
        makeGdpFixture({ sourceAgency: 'FRED' }),
        gdpTarget,
        nowIso,
        nowMs,
      ).ok,
    ).toBe(false);
    expect(
      validateAndNormalizeBeaSnapshotPayload(
        makeGdpFixture({ validationStatus: 'invalid' }),
        gdpTarget,
        nowIso,
        nowMs,
      ).ok,
    ).toBe(false);
    expect(
      validateAndNormalizeBeaSnapshotPayload(
        makeGdpFixture({ sha256: 'short-sha' }),
        gdpTarget,
        nowIso,
        nowMs,
      ).ok,
    ).toBe(false);
    expect(
      validateAndNormalizeBeaSnapshotPayload(
        makeGdpFixture({
          series: [
            { ...makeGdpFixture().series[0], resolvedLine: 2 },
            makeGdpFixture().series[1],
          ],
        }),
        gdpTarget,
        nowIso,
        nowMs,
      ).ok,
    ).toBe(false);

    // Freshness check marks old generatedAtUtc as stale relative to controlled nowFn
    fetchMock.mockResolvedValueOnce(
      jsonResponse(makeGdpFixture({ generatedAtUtc: '2026-10-01T00:00:00.000Z' })),
    );
    const stale = await fetchBeaIndicatorSnapshot(
      { indicatorId: 'usd-gdp' },
      {
        fetchFn: fetchMock as unknown as typeof fetch,
        nowFn: () => nowMs,
        maxSnapshotAgeHours: 24,
      },
    );
    expect(stale.ok).toBe(true);
    if (stale.ok) {
      expect(stale.freshnessStatus).toBe('stale');
      expect(stale.snapshotAgeHours).toBeGreaterThan(24);
    }
  });

  it('uses isolated sessionStorage caching with TTL, supports forceRefresh and clearBeaSnapshotCache without touching other keys, and coalesces concurrent requests', async () => {
    const store = new Map<string, string>([
      ['ophicialfx:bls:quota:v1', '{"dayKey":"2026-12-09","count":3}'],
      ['other:app:state', 'preserve-me'],
    ]);
    const mockStorage: Storage = {
      get length() {
        return store.size;
      },
      clear: () => store.clear(),
      getItem: (key: string) => store.get(key) ?? null,
      key: (index: number) => Array.from(store.keys())[index] ?? null,
      removeItem: (key: string) => {
        store.delete(key);
      },
      setItem: (key: string, value: string) => {
        store.set(key, String(value));
      },
    };
    const originalWindow = (globalThis as { window?: unknown }).window;
    Object.defineProperty(globalThis, 'window', {
      value: { sessionStorage: mockStorage },
      configurable: true,
      writable: true,
    });

    try {
      let fetchCounter = 0;
      const fetchMock = vi.fn(
        async (_input: RequestInfo | URL, init?: RequestInit) => {
          fetchCounter += 1;
          expect(init?.method).toBe('GET');
          expect(init?.headers).toBeUndefined();
          expect(init?.body).toBeUndefined();

          return jsonResponse(
            makePceCoreFixture({
              series: [
                makePceCoreFixture().series[0],
                {
                  ...makePceCoreFixture().series[1],
                  observations: [
                    {
                      period: '2020M02',
                      value: Number((fetchCounter * 0.1).toFixed(1)),
                    },
                  ],
                },
              ],
            }),
          );
        },
      );

      const baseNow = Date.UTC(2026, 11, 9, 10, 0, 0);

      // 1. Live fetch writes isolated sessionStorage key
      const first = await fetchBeaIndicatorSnapshot(
        { indicatorId: 'usd-pce-core' },
        {
          fetchFn: fetchMock as unknown as typeof fetch,
          nowFn: () => baseNow,
          cacheTtlMs: 60_000,
        },
      );
      expect(first.ok).toBe(true);
      if (!first.ok) return;
      expect(first.fromCache).toBe(false);
      expect(first.series[0].latestObservation.value).toBe(0.1);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(store.get('ophicialfx:bea:snapshot:v1:usd-pce-core')).toBeDefined();

      const cacheSummary = getBeaSnapshotCacheEntrySummary(
        'usd-pce-core',
        () => baseNow + 10_000,
      );
      expect(cacheSummary?.isFresh).toBe(true);
      expect(cacheSummary?.seriesCount).toBe(2);

      // 2. Subsequent call within TTL returns cached snapshot (0 network calls)
      const fromCache = await fetchBeaIndicatorSnapshot(
        { indicatorId: 'usd-pce-core' },
        {
          fetchFn: fetchMock as unknown as typeof fetch,
          nowFn: () => baseNow + 10_000,
          cacheTtlMs: 60_000,
        },
      );
      expect(fromCache.ok).toBe(true);
      if (!fromCache.ok) return;
      expect(fromCache.fromCache).toBe(true);
      expect(fromCache.series[0].latestObservation.value).toBe(0.1);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      // 3. forceRefresh: true bypasses fresh cache using simple GET
      const forced = await fetchBeaIndicatorSnapshot(
        { indicatorId: 'usd-pce-core' },
        {
          fetchFn: fetchMock as unknown as typeof fetch,
          nowFn: () => baseNow + 20_000,
          cacheTtlMs: 60_000,
          forceRefresh: true,
        },
      );
      expect(forced.ok).toBe(true);
      if (!forced.ok) return;
      expect(forced.fromCache).toBe(false);
      expect(forced.series[0].latestObservation.value).toBe(0.2);
      expect(fetchMock).toHaveBeenCalledTimes(2);

      // 4. After TTL expires, next fetch hits network cleanly
      const expiredRefetch = await fetchBeaIndicatorSnapshot(
        { indicatorId: 'usd-pce-core' },
        {
          fetchFn: fetchMock as unknown as typeof fetch,
          nowFn: () => baseNow + 90_000,
          cacheTtlMs: 60_000,
        },
      );
      expect(expiredRefetch.ok).toBe(true);
      if (!expiredRefetch.ok) return;
      expect(expiredRefetch.fromCache).toBe(false);
      expect(expiredRefetch.series[0].latestObservation.value).toBe(0.3);
      expect(fetchMock).toHaveBeenCalledTimes(3);

      // 5. clearBeaSnapshotCache deletes only BEA keys and preserves BLS/other keys
      clearBeaSnapshotCache();
      expect(
        store.get('ophicialfx:bea:snapshot:v1:usd-pce-core'),
      ).toBeUndefined();
      expect(store.get('ophicialfx:bls:quota:v1')).toBe(
        '{"dayKey":"2026-12-09","count":3}',
      );
      expect(store.get('other:app:state')).toBe('preserve-me');

      // 6. Request coalescing shares 1 HTTP fetch per URL while keeping distinct URLs separate
      let resolveCore!: (res: Response) => void;
      let resolveGdp!: (res: Response) => void;
      const coalescingFetch = vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        return new Promise<Response>((resolve) => {
          if (url === BEA_SNAPSHOT_URLS.pceCore) resolveCore = resolve;
          else if (url === BEA_SNAPSHOT_URLS.gdp) resolveGdp = resolve;
        });
      });

      const coreP1 = fetchBeaIndicatorSnapshot(
        { indicatorId: 'usd-pce-core' },
        { fetchFn: coalescingFetch as unknown as typeof fetch },
      );
      const coreP2 = fetchBeaIndicatorSnapshot(
        { indicatorId: 'usd-pce-core' },
        { fetchFn: coalescingFetch as unknown as typeof fetch },
      );
      const gdpP1 = fetchBeaIndicatorSnapshot(
        { indicatorId: 'usd-gdp' },
        { fetchFn: coalescingFetch as unknown as typeof fetch },
      );

      await new Promise((r) => setTimeout(r, 10));
      expect(coalescingFetch).toHaveBeenCalledTimes(2);

      resolveCore(jsonResponse(makePceCoreFixture()));
      resolveGdp(jsonResponse(makeGdpFixture()));
      const [c1, c2, g1] = await Promise.all([coreP1, coreP2, gdpP1]);

      expect(c1.ok).toBe(true);
      expect(c2.ok).toBe(true);
      expect(g1.ok).toBe(true);
      expect(c1.coalesced).toBe(false);
      expect(c2.coalesced).toBe(true);
      expect(g1.coalesced).toBe(false);
    } finally {
      if (originalWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        Object.defineProperty(globalThis, 'window', {
          value: originalWindow,
          configurable: true,
          writable: true,
        });
      }
    }
  });

  it('contains zero Firestore or Firebase imports or API calls', () => {
    const connectorPath = resolve(
      __dirname,
      '../beaSnapshotConnectorService.ts',
    );
    const source = readFileSync(connectorPath, 'utf8');

    expect(source).not.toMatch(/firebase\/firestore/i);
    expect(source).not.toMatch(/firebase\/auth/i);
    expect(source).not.toMatch(/firestoreMacroReadService/i);
    expect(source).not.toMatch(/adminIndicatorSeedService/i);
    expect(source).not.toMatch(
      /\b(getFirestore|initializeFirestore|collection|getDoc|getDocs|setDoc|addDoc|updateDoc|deleteDoc)\s*\(/,
    );
  });
});
