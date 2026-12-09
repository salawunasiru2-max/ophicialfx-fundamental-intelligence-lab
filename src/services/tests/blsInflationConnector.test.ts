import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NormalizedOfficialObservation } from '../../types/macro';
import {
  clearBlsGetCache,
  fetchVerifiedBlsSeriesViaBrowserGet,
  getBlsGetCacheEntrySummary,
  resetBlsConnectorStateForTesting,
} from '../blsDataConnectorService';
import {
  BLS_INFLATION_DERIVED_MOM_UNIT,
  BLS_INFLATION_DERIVED_YOY_UNIT,
  BLS_INFLATION_INDICATOR_ORDER,
  BLS_INFLATION_SA_CONVENTION_NOTICE,
  clearBlsInflationCache,
  fetchAllBlsInflationIndicators,
  fetchBlsInflationIndicator,
  getBlsInflationCacheEntrySummary,
  getBlsInflationQuotaStatus,
  getVerifiedBlsInflationCatalog,
  getVerifiedBlsInflationTarget,
  normalizeAndDeriveInflationObservations,
  type BlsInflationIndicatorId,
} from '../blsInflationConnectorService';

const FIXED_NOW_MS = Date.UTC(2026, 11, 9, 15, 0, 0);

interface MockBlsDataPoint {
  year: string;
  period: string;
  periodName: string;
  value: string;
  footnotes: Array<{ code?: string; text?: string }>;
}

function makeBlsV1Payload(
  seriesId: string,
  data: MockBlsDataPoint[],
  messages: string[] = [],
) {
  return {
    status: 'REQUEST_SUCCEEDED',
    responseTime: 18,
    message: messages,
    Results: {
      series: [
        {
          seriesID: seriesId,
          data,
        },
      ],
    },
  };
}

function jsonResponse(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...headers,
    },
  });
}

function makeMonthlyPoint(
  year: number,
  month: number,
  value: string,
  footnotes: Array<{ code?: string; text?: string }> = [],
): MockBlsDataPoint {
  const monthNames = [
    'January',
    'February',
    'March',
    'April',
    'May',
    'June',
    'July',
    'August',
    'September',
    'October',
    'November',
    'December',
  ];
  const monthStr = String(month).padStart(2, '0');
  return {
    year: String(year),
    period: `M${monthStr}`,
    periodName: monthNames[month - 1] ?? 'Unknown',
    value,
    footnotes,
  };
}

function makeRawNormalizedObs(
  seriesId: string,
  year: number,
  period: string,
  rawValue: number | null,
  validationStatus: NormalizedOfficialObservation['validationStatus'] = rawValue ===
  null
    ? 'missing_value'
    : 'valid',
  footnotes: Array<{ code: string; text: string }> = [],
): NormalizedOfficialObservation {
  return {
    indicatorId: 'usd-cpi-headline',
    officialSeriesId: seriesId,
    sourceAgency: 'Bureau of Labor Statistics (BLS)',
    observationYear: year,
    observationPeriod: period,
    rawValue,
    unit: 'Index (1982-84 = 100, SA)',
    sourceUrl: 'https://www.bls.gov/cpi/',
    retrievedAt: new Date(FIXED_NOW_MS).toISOString(),
    validationStatus,
    footnotes,
  };
}

function makeStandardSeriesFixture(seriesId: string): MockBlsDataPoint[] {
  if (seriesId === 'CUSR0000SA0') {
    return [
      makeMonthlyPoint(2025, 11, '315.493'),
      makeMonthlyPoint(2026, 9, '323.000'),
      makeMonthlyPoint(2026, 10, '324.615'),
      makeMonthlyPoint(2026, 11, '325.264'),
    ];
  }
  if (seriesId === 'CUSR0000SA0L1E') {
    return [
      makeMonthlyPoint(2025, 11, '322.100'),
      makeMonthlyPoint(2026, 9, '330.000'),
      makeMonthlyPoint(2026, 10, '331.000'),
      makeMonthlyPoint(2026, 11, '331.993'),
    ];
  }
  if (seriesId === 'WPSFD4') {
    return [
      makeMonthlyPoint(2025, 11, '145.000'),
      makeMonthlyPoint(2026, 9, '149.100', [
        {
          code: 'P',
          text: 'Preliminary. All indexes are subject to monthly revisions up to four months after original publication.',
        },
      ]),
      makeMonthlyPoint(2026, 10, '149.500', [
        {
          code: 'P',
          text: 'Preliminary. All indexes are subject to monthly revisions up to four months after original publication.',
        },
      ]),
      makeMonthlyPoint(2026, 11, '150.100', [
        {
          code: 'P',
          text: 'Preliminary. All indexes are subject to monthly revisions up to four months after original publication.',
        },
      ]),
    ];
  }
  return [
    makeMonthlyPoint(2025, 11, '143.000'),
    makeMonthlyPoint(2026, 9, '147.200', [
      {
        code: 'P',
        text: 'Preliminary. All indexes are subject to monthly revisions up to four months after original publication.',
      },
    ]),
    makeMonthlyPoint(2026, 10, '147.600', [
      {
        code: 'P',
        text: 'Preliminary. All indexes are subject to monthly revisions up to four months after original publication.',
      },
    ]),
    makeMonthlyPoint(2026, 11, '148.100', [
      {
        code: 'P',
        text: 'Preliminary. All indexes are subject to monthly revisions up to four months after original publication.',
      },
    ]),
  ];
}

describe('blsInflationConnectorService (Step 10 Stage A)', () => {
  beforeEach(() => {
    resetBlsConnectorStateForTesting();
    clearBlsGetCache();
  });

  it('exposes strictly the four verified CPI & PPI mappings, base periods, units, and SA notices', () => {
    expect(BLS_INFLATION_INDICATOR_ORDER).toEqual([
      'usd-cpi-headline',
      'usd-cpi-core',
      'usd-ppi-headline',
      'usd-ppi-core',
    ]);

    const catalog = getVerifiedBlsInflationCatalog();
    expect(catalog).toHaveLength(4);

    const cpiHeadline = getVerifiedBlsInflationTarget('usd-cpi-headline');
    expect(cpiHeadline).toMatchObject({
      indicatorId: 'usd-cpi-headline',
      code: 'CPI-HEADLINE',
      category: 'CPI',
      blsSeriesId: 'CUSR0000SA0',
      seasonalAdjustment: 'SA',
      basePeriodLabel: '1982-84 = 100',
      rawUnit: 'Index (1982-84 = 100, SA)',
      derivedMomUnit: BLS_INFLATION_DERIVED_MOM_UNIT,
      derivedYoyUnit: BLS_INFLATION_DERIVED_YOY_UNIT,
      preliminaryRevisionWindowMonths: 0,
    });

    const cpiCore = getVerifiedBlsInflationTarget('usd-cpi-core');
    expect(cpiCore).toMatchObject({
      indicatorId: 'usd-cpi-core',
      code: 'CPI-CORE',
      category: 'CPI',
      blsSeriesId: 'CUSR0000SA0L1E',
      seasonalAdjustment: 'SA',
      basePeriodLabel: '1982-84 = 100',
      rawUnit: 'Index (1982-84 = 100, SA)',
      preliminaryRevisionWindowMonths: 0,
    });

    const ppiHeadline = getVerifiedBlsInflationTarget('usd-ppi-headline');
    expect(ppiHeadline).toMatchObject({
      indicatorId: 'usd-ppi-headline',
      code: 'PPI-HEADLINE',
      category: 'PPI',
      blsSeriesId: 'WPSFD4',
      seasonalAdjustment: 'SA',
      basePeriodLabel: 'Nov 2009 = 100',
      rawUnit: 'Index (Nov 2009 = 100, SA)',
      preliminaryRevisionWindowMonths: 4,
    });

    const ppiCore = getVerifiedBlsInflationTarget('usd-ppi-core');
    expect(ppiCore).toMatchObject({
      indicatorId: 'usd-ppi-core',
      code: 'PPI-CORE',
      category: 'PPI',
      blsSeriesId: 'WPSFD49104',
      seasonalAdjustment: 'SA',
      basePeriodLabel: 'Apr 2010 = 100',
      rawUnit: 'Index (Apr 2010 = 100, SA)',
      preliminaryRevisionWindowMonths: 4,
    });

    expect(getVerifiedBlsInflationTarget('usd-nfp')).toBeNull();
    expect(BLS_INFLATION_SA_CONVENTION_NOTICE).toContain('Seasonally Adjusted');
  });

  it('rejects unsupported non-inflation indicator IDs without performing HTTP calls', async () => {
    const fetchMock = vi.fn();

    const result = await fetchBlsInflationIndicator(
      { indicatorId: 'usd-nfp' as BlsInflationIndicatorId },
      {
        fetchFn: fetchMock,
        nowFn: () => FIXED_NOW_MS,
        minRequestIntervalMs: 0,
      },
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('INVALID_SERIES_ID');
      expect(result.officialSeriesId).toBeNull();
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sorts unordered BLS responses chronologically and computes exact MoM & YoY across year boundaries', async () => {
    // Out-of-order monthly observations across 2024->2025->2026 including Dec->Jan boundary
    const unorderedData: MockBlsDataPoint[] = [
      makeMonthlyPoint(2026, 1, '315.000'),
      makeMonthlyPoint(2025, 1, '300.000'),
      makeMonthlyPoint(2025, 12, '312.000'),
      makeMonthlyPoint(2024, 12, '298.500'),
    ];

    const fetchMock = vi.fn(async () =>
      jsonResponse(makeBlsV1Payload('CUSR0000SA0', unorderedData)),
    );

    const result = await fetchBlsInflationIndicator(
      { indicatorId: 'usd-cpi-headline' },
      {
        fetchFn: fetchMock,
        nowFn: () => FIXED_NOW_MS,
        minRequestIntervalMs: 0,
      },
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.observations.map((o) => o.isoMonth)).toEqual([
      '2024-12',
      '2025-01',
      '2025-12',
      '2026-01',
    ]);

    expect(result.earliestObservation?.isoMonth).toBe('2024-12');
    expect(result.latestObservation?.isoMonth).toBe('2026-01');
    expect(result.latestValidObservation?.isoMonth).toBe('2026-01');
    expect(result.previousMonthObservation?.isoMonth).toBe('2025-12');
    expect(result.priorYearMonthObservation?.isoMonth).toBe('2025-01');

    const jan2025 = result.observations[1];
    expect(jan2025.momStatus).toBe('computed');
    expect(jan2025.momPct).toBeCloseTo((300 / 298.5 - 1) * 100, 10);
    expect(jan2025.yoyStatus).toBe('missing_prior_period');
    expect(jan2025.yoyPct).toBeNull();

    const dec2025 = result.observations[2];
    expect(dec2025.momStatus).toBe('missing_prior_period'); // 2025-11 absent
    expect(dec2025.momPct).toBeNull();
    expect(dec2025.yoyStatus).toBe('computed');
    expect(dec2025.yoyPct).toBeCloseTo((312 / 298.5 - 1) * 100, 10);

    const jan2026 = result.observations[3];
    expect(jan2026.momStatus).toBe('computed');
    expect(jan2026.momBasePeriod).toBe('2025M12');
    expect(jan2026.momBaseValue).toBe(312);
    expect(jan2026.momPct).toBeCloseTo((315 / 312 - 1) * 100, 10);
    expect(jan2026.yoyStatus).toBe('computed');
    expect(jan2026.yoyBasePeriod).toBe('2025M01');
    expect(jan2026.yoyBaseValue).toBe(300);
    expect(jan2026.yoyPct).toBeCloseTo((315 / 300 - 1) * 100, 10);
  });

  it('handles October 2025 missing-data gap (X footnote) accurately without interpolating prior months', async () => {
    const gapData: MockBlsDataPoint[] = [
      makeMonthlyPoint(2024, 10, '314.000'),
      makeMonthlyPoint(2024, 11, '315.000'),
      makeMonthlyPoint(2025, 9, '324.000'),
      makeMonthlyPoint(2025, 10, '-', [
        {
          code: 'X',
          text: 'Data unavailable due to the 2025 lapse in appropriations',
        },
      ]),
      makeMonthlyPoint(2025, 11, '325.000'),
      makeMonthlyPoint(2026, 9, '330.000'),
      makeMonthlyPoint(2026, 10, '331.000'),
    ];

    const fetchMock = vi.fn(async () =>
      jsonResponse(makeBlsV1Payload('CUSR0000SA0', gapData)),
    );

    const result = await fetchBlsInflationIndicator(
      { indicatorId: 'usd-cpi-headline' },
      {
        fetchFn: fetchMock,
        nowFn: () => FIXED_NOW_MS,
        minRequestIntervalMs: 0,
      },
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.missingValueCount).toBe(1);
    expect(result.unavailablePeriods).toEqual(['2025M10']);

    const byIso = new Map(result.observations.map((o) => [o.isoMonth, o]));

    const oct2025 = byIso.get('2025-10')!;
    expect(oct2025.indexValue).toBeNull();
    expect(oct2025.validationStatus).toBe('missing_value');
    expect(oct2025.isUnavailable).toBe(true);
    expect(oct2025.footnoteCodes).toEqual(['X']);
    expect(oct2025.footnotes[0]?.text).toContain('2025 lapse in appropriations');
    expect(oct2025.momPct).toBeNull();
    expect(oct2025.momStatus).toBe('missing_current');
    expect(oct2025.yoyPct).toBeNull();
    expect(oct2025.yoyStatus).toBe('missing_current');

    // 2025-11 must NOT fall back to 2025-09 for MoM, but CAN compute YoY against valid 2024-11
    const nov2025 = byIso.get('2025-11')!;
    expect(nov2025.momPct).toBeNull();
    expect(nov2025.momStatus).toBe('missing_prior_period');
    expect(nov2025.momBasePeriod).toBe('2025M10');
    expect(nov2025.momBaseValue).toBeNull();
    expect(nov2025.yoyStatus).toBe('computed');
    expect(nov2025.yoyPct).toBeCloseTo((325 / 315 - 1) * 100, 10);

    // 2026-10 CAN compute MoM vs 2026-09, but YoY MUST remain null because 2025-10 is missing
    const oct2026 = byIso.get('2026-10')!;
    expect(oct2026.momStatus).toBe('computed');
    expect(oct2026.momPct).toBeCloseTo((331 / 330 - 1) * 100, 10);
    expect(oct2026.yoyPct).toBeNull();
    expect(oct2026.yoyStatus).toBe('missing_prior_period');
    expect(oct2026.yoyBasePeriod).toBe('2025M10');
    expect(oct2026.yoyBaseValue).toBeNull();
  });

  it('never skips backward when prior calendar month or prior-year month is completely omitted', async () => {
    const gappedData: MockBlsDataPoint[] = [
      makeMonthlyPoint(2024, 5, '300.000'),
      // 2024-06 omitted
      // 2025-05 omitted
      makeMonthlyPoint(2025, 4, '310.000'),
      makeMonthlyPoint(2025, 6, '312.000'),
    ];

    const fetchMock = vi.fn(async () =>
      jsonResponse(makeBlsV1Payload('CUSR0000SA0L1E', gappedData)),
    );

    const result = await fetchBlsInflationIndicator(
      { indicatorId: 'usd-cpi-core' },
      {
        fetchFn: fetchMock,
        nowFn: () => FIXED_NOW_MS,
        minRequestIntervalMs: 0,
      },
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const jun2025 = result.observations.find((o) => o.isoMonth === '2025-06')!;
    expect(jun2025.momPct).toBeNull();
    expect(jun2025.momStatus).toBe('missing_prior_period');
    expect(jun2025.momBasePeriod).toBeNull();

    expect(jun2025.yoyPct).toBeNull();
    expect(jun2025.yoyStatus).toBe('missing_prior_period');
    expect(jun2025.yoyBasePeriod).toBeNull();
  });

  it('preserves valid numeric 0.0% changes and handles numeric 0 index safely as non_positive_base', async () => {
    const zeroCases: MockBlsDataPoint[] = [
      makeMonthlyPoint(2025, 10, '100.000'),
      makeMonthlyPoint(2025, 11, '0'),
      makeMonthlyPoint(2025, 12, '100.000'),
      makeMonthlyPoint(2026, 9, '100.000'),
      makeMonthlyPoint(2026, 10, '100.0'),
    ];

    const fetchMock = vi.fn(async () =>
      jsonResponse(makeBlsV1Payload('CUSR0000SA0', zeroCases)),
    );

    const result = await fetchBlsInflationIndicator(
      { indicatorId: 'usd-cpi-headline' },
      {
        fetchFn: fetchMock,
        nowFn: () => FIXED_NOW_MS,
        minRequestIntervalMs: 0,
      },
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const byIso = new Map(result.observations.map((o) => [o.isoMonth, o]));

    const nov2025 = byIso.get('2025-11')!;
    expect(nov2025.indexValue).toBe(0);
    expect(nov2025.validationStatus).toBe('valid');
    expect(nov2025.momStatus).toBe('computed');
    expect(nov2025.momPct).toBe(-100);

    // Next month has index base 0 -> must refuse division by zero without throwing or returning Infinity
    const dec2025 = byIso.get('2025-12')!;
    expect(dec2025.momStatus).toBe('non_positive_base');
    expect(dec2025.momPct).toBeNull();
    expect(dec2025.momBaseValue).toBe(0);

    // Equal consecutive & year-ago values yield exact numeric 0 (never null, never -0)
    const oct2026 = byIso.get('2026-10')!;
    expect(oct2026.momStatus).toBe('computed');
    expect(Object.is(oct2026.momPct, 0)).toBe(true);
    expect(oct2026.yoyStatus).toBe('computed');
    expect(Object.is(oct2026.yoyPct, 0)).toBe(true);
  });

  it('rejects M13 annual average and non-monthly periods (Q01, S01, A01, M00, M14)', async () => {
    const invalidPeriods = ['M13', 'Q01', 'S01', 'A01', 'M00', 'M14'];

    for (const badPeriod of invalidPeriods) {
      resetBlsConnectorStateForTesting();
      clearBlsGetCache();

      const payload = makeBlsV1Payload('CUSR0000SA0', [
        makeMonthlyPoint(2026, 9, '323.000'),
        {
          year: '2026',
          period: badPeriod,
          periodName: 'Bad Period',
          value: '324.000',
          footnotes: [],
        },
      ]);

      const fetchMock = vi.fn(async () => jsonResponse(payload));
      const result = await fetchBlsInflationIndicator(
        { indicatorId: 'usd-cpi-headline' },
        {
          fetchFn: fetchMock,
          nowFn: () => FIXED_NOW_MS,
          minRequestIntervalMs: 0,
        },
      );

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('MALFORMED_RESPONSE');
      }
    }
  });

  it('rejects duplicate calendar month (YYYY-MM) observations', async () => {
    const payload = makeBlsV1Payload('CUSR0000SA0', [
      makeMonthlyPoint(2026, 9, '323.000'),
      makeMonthlyPoint(2026, 9, '323.500'),
    ]);

    const fetchMock = vi.fn(async () => jsonResponse(payload));
    const result = await fetchBlsInflationIndicator(
      { indicatorId: 'usd-cpi-headline' },
      {
        fetchFn: fetchMock,
        nowFn: () => FIXED_NOW_MS,
        minRequestIntervalMs: 0,
      },
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('MALFORMED_RESPONSE');
      expect(result.error.message).toContain('duplicate monthly observation');
    }
  });

  it('rejects non-finite raw numbers and status mismatches inside pure normalizer', () => {
    const target = getVerifiedBlsInflationTarget('usd-cpi-headline')!;

    const nanRes = normalizeAndDeriveInflationObservations(
      [makeRawNormalizedObs('CUSR0000SA0', 2026, 'M10', Number.NaN, 'valid')],
      target,
      FIXED_NOW_MS,
    );
    expect(nanRes.ok).toBe(false);
    if (!nanRes.ok) expect(nanRes.error.code).toBe('MALFORMED_RESPONSE');

    const infRes = normalizeAndDeriveInflationObservations(
      [
        makeRawNormalizedObs(
          'CUSR0000SA0',
          2026,
          'M10',
          Number.POSITIVE_INFINITY,
          'valid',
        ),
      ],
      target,
      FIXED_NOW_MS,
    );
    expect(infRes.ok).toBe(false);
    if (!infRes.ok) expect(infRes.error.code).toBe('MALFORMED_RESPONSE');

    const mismatchRes = normalizeAndDeriveInflationObservations(
      [makeRawNormalizedObs('WPSFD4', 2026, 'M10', 150, 'valid')],
      target,
      FIXED_NOW_MS,
    );
    expect(mismatchRes.ok).toBe(false);
    if (!mismatchRes.ok) expect(mismatchRes.error.code).toBe('SERIES_MISMATCH');
  });

  it('preserves P preliminary and X unavailable footnotes accurately on PPI and CPI series', async () => {
    const ppiData: MockBlsDataPoint[] = [
      makeMonthlyPoint(2025, 10, '-', [
        { code: 'X', text: 'Unavailable during lapse' },
      ]),
      makeMonthlyPoint(2026, 8, '148.500', [
        { code: 'P', text: 'Preliminary. Subject to revision.' },
      ]),
      makeMonthlyPoint(2026, 9, '149.200', [
        { code: 'P', text: 'Preliminary. Subject to revision.' },
      ]),
    ];

    const fetchMock = vi.fn(async () =>
      jsonResponse(makeBlsV1Payload('WPSFD4', ppiData)),
    );

    const result = await fetchBlsInflationIndicator(
      { indicatorId: 'usd-ppi-headline' },
      {
        fetchFn: fetchMock,
        nowFn: () => FIXED_NOW_MS,
        minRequestIntervalMs: 0,
      },
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.preliminaryPeriods).toEqual(['2026M08', '2026M09']);
    expect(result.unavailablePeriods).toEqual(['2025M10']);
    expect(result.preliminaryRevisionWindowMonths).toBe(4);
    expect(result.latestObservation?.isPreliminary).toBe(true);
    expect(result.latestObservation?.isUnavailable).toBe(false);
    expect(result.latestObservation?.footnotes).toEqual([
      { code: 'P', text: 'Preliminary. Subject to revision.' },
    ]);
  });

  it('fetches all 4 indicators sequentially with CORS-safe simple GET (no custom headers) and no overlap', async () => {
    let activeRequests = 0;
    let maxConcurrent = 0;
    const requestedUrls: string[] = [];

    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        activeRequests += 1;
        maxConcurrent = Math.max(maxConcurrent, activeRequests);

        expect(init?.method).toBe('GET');
        expect(init?.headers).toBeUndefined();
        expect(init?.body).toBeUndefined();

        const url = String(input);
        requestedUrls.push(url);
        const seriesId = url.split('/').pop() ?? '';

        await Promise.resolve();
        activeRequests -= 1;

        return jsonResponse(
          makeBlsV1Payload(seriesId, makeStandardSeriesFixture(seriesId)),
        );
      },
    );

    const batch = await fetchAllBlsInflationIndicators({
      fetchFn: fetchMock,
      nowFn: () => FIXED_NOW_MS,
      minRequestIntervalMs: 0,
    });

    expect(maxConcurrent).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(requestedUrls).toEqual([
      'https://api.bls.gov/publicAPI/v1/timeseries/data/CUSR0000SA0',
      'https://api.bls.gov/publicAPI/v1/timeseries/data/CUSR0000SA0L1E',
      'https://api.bls.gov/publicAPI/v1/timeseries/data/WPSFD4',
      'https://api.bls.gov/publicAPI/v1/timeseries/data/WPSFD49104',
    ]);
    expect(batch.allSucceeded).toBe(true);
    expect(batch.readyCount).toBe(4);
    expect(batch.errorCount).toBe(0);
    expect(batch.quotaStatus.queriesUsedToday).toBe(4);
    expect(batch.quotaStatus.queriesRemainingToday).toBe(21);
  });

  it('respects shared BLS daily quota across non-inflation BLS requests and halts remaining batch items cleanly', async () => {
    // Consume 22 out of 25 daily queries via standard BLS connector on NFP
    const nfpFetchMock = vi.fn(async () =>
      jsonResponse(
        makeBlsV1Payload('CES0000000001', [
          makeMonthlyPoint(2026, 10, '159000'),
        ]),
      ),
    );

    for (let i = 0; i < 22; i += 1) {
      const res = await fetchVerifiedBlsSeriesViaBrowserGet(
        { indicatorId: 'usd-nfp', seriesId: 'CES0000000001' },
        {
          fetchFn: nfpFetchMock,
          nowFn: () => FIXED_NOW_MS,
          minRequestIntervalMs: 0,
          forceRefresh: true,
        },
      );
      expect(res.ok).toBe(true);
    }

    expect(getBlsInflationQuotaStatus(() => FIXED_NOW_MS).queriesRemainingToday).toBe(
      3,
    );

    // Now sequential batch of 4 inflation indicators can only execute 3 before daily quota runs out
    const inflationFetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const seriesId = String(input).split('/').pop() ?? '';
      return jsonResponse(
        makeBlsV1Payload(seriesId, makeStandardSeriesFixture(seriesId)),
      );
    });

    const batch = await fetchAllBlsInflationIndicators({
      fetchFn: inflationFetchMock,
      nowFn: () => FIXED_NOW_MS,
      minRequestIntervalMs: 0,
    });

    expect(inflationFetchMock).toHaveBeenCalledTimes(3);
    expect(batch.readyCount).toBe(3);
    expect(batch.errorCount).toBe(1);
    expect(batch.allSucceeded).toBe(false);
    expect(batch.results['usd-cpi-headline'].ok).toBe(true);
    expect(batch.results['usd-cpi-core'].ok).toBe(true);
    expect(batch.results['usd-ppi-headline'].ok).toBe(true);

    const fourth = batch.results['usd-ppi-core'];
    expect(fourth.ok).toBe(false);
    if (!fourth.ok) {
      expect(fourth.error.code).toBe('DAILY_LIMIT_EXCEEDED');
    }
    expect(batch.quotaStatus.queriesUsedToday).toBe(25);
    expect(batch.quotaStatus.queriesRemainingToday).toBe(0);
  });

  it('handles HTTP 429 rate-limit (preserving Retry-After without retrying) and HTTP 500 server errors', async () => {
    const rateLimitedMock = vi.fn(
      async () =>
        new Response('Too Many Requests', {
          status: 429,
          statusText: 'Too Many Requests',
          headers: { 'Retry-After': '120' },
        }),
    );

    const rateLimitRes = await fetchBlsInflationIndicator(
      { indicatorId: 'usd-cpi-headline' },
      {
        fetchFn: rateLimitedMock,
        nowFn: () => FIXED_NOW_MS,
        minRequestIntervalMs: 0,
        maxRetries: 2,
      },
    );

    expect(rateLimitedMock).toHaveBeenCalledTimes(1);
    expect(rateLimitRes.ok).toBe(false);
    if (!rateLimitRes.ok) {
      expect(rateLimitRes.error.code).toBe('RATE_LIMITED');
      expect(rateLimitRes.error.httpStatus).toBe(429);
      expect(rateLimitRes.error.retryAfterSeconds).toBe(120);
    }

    resetBlsConnectorStateForTesting();
    clearBlsGetCache();

    const serverErrMock = vi.fn(
      async () =>
        new Response('Internal Server Error', {
          status: 500,
          statusText: 'Internal Server Error',
        }),
    );

    const serverErrRes = await fetchBlsInflationIndicator(
      { indicatorId: 'usd-ppi-core' },
      {
        fetchFn: serverErrMock,
        nowFn: () => FIXED_NOW_MS,
        minRequestIntervalMs: 0,
        maxRetries: 2,
      },
    );

    expect(serverErrMock).toHaveBeenCalledTimes(1);
    expect(serverErrRes.ok).toBe(false);
    if (!serverErrRes.ok) {
      expect(serverErrRes.error.code).toBe('HTTP_ERROR');
      expect(serverErrRes.error.httpStatus).toBe(500);
    }
  });

  it('caches verified responses, supports forceRefresh, and scopes clearBlsInflationCache strictly to CPI/PPI', async () => {
    // Populate unrelated BLS cache entry (unemployment LNS14000000)
    const unempFetch = vi.fn(async () =>
      jsonResponse(
        makeBlsV1Payload('LNS14000000', [makeMonthlyPoint(2026, 10, '4.1')]),
      ),
    );
    const unempRes = await fetchVerifiedBlsSeriesViaBrowserGet(
      { indicatorId: 'usd-unrate', seriesId: 'LNS14000000' },
      {
        fetchFn: unempFetch,
        nowFn: () => FIXED_NOW_MS,
        minRequestIntervalMs: 0,
      },
    );
    expect(unempRes.ok).toBe(true);

    // Fetch CPI headline -> caches CUSR0000SA0
    let version = 0;
    const cpiFetch = vi.fn(async () => {
      version += 1;
      const val = version === 1 ? '325.000' : '326.000';
      return jsonResponse(
        makeBlsV1Payload('CUSR0000SA0', [
          makeMonthlyPoint(2026, 9, '324.000'),
          makeMonthlyPoint(2026, 10, val),
        ]),
      );
    });

    const first = await fetchBlsInflationIndicator(
      { indicatorId: 'usd-cpi-headline' },
      {
        fetchFn: cpiFetch,
        nowFn: () => FIXED_NOW_MS,
        minRequestIntervalMs: 0,
      },
    );
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.fromCache).toBe(false);
    expect(first.latestObservation?.indexValue).toBe(325);
    expect(cpiFetch).toHaveBeenCalledTimes(1);

    // Cache summary exists
    const summary = getBlsInflationCacheEntrySummary(
      'usd-cpi-headline',
      () => FIXED_NOW_MS + 60_000,
    );
    expect(summary).not.toBeNull();
    expect(summary?.officialSeriesId).toBe('CUSR0000SA0');

    // Second call uses cache (0 HTTP calls, 0 extra quota)
    const cached = await fetchBlsInflationIndicator(
      { indicatorId: 'usd-cpi-headline' },
      {
        fetchFn: cpiFetch,
        nowFn: () => FIXED_NOW_MS + 60_000,
        minRequestIntervalMs: 0,
      },
    );
    expect(cached.ok).toBe(true);
    if (!cached.ok) return;
    expect(cached.fromCache).toBe(true);
    expect(cached.latestObservation?.indexValue).toBe(325);
    expect(cpiFetch).toHaveBeenCalledTimes(1);
    expect(getBlsInflationQuotaStatus(() => FIXED_NOW_MS).queriesUsedToday).toBe(2);

    // forceRefresh bypasses cache and updates normalized reading
    const refreshed = await fetchBlsInflationIndicator(
      { indicatorId: 'usd-cpi-headline' },
      {
        fetchFn: cpiFetch,
        nowFn: () => FIXED_NOW_MS + 120_000,
        minRequestIntervalMs: 0,
        forceRefresh: true,
      },
    );
    expect(refreshed.ok).toBe(true);
    if (!refreshed.ok) return;
    expect(refreshed.fromCache).toBe(false);
    expect(refreshed.latestObservation?.indexValue).toBe(326);
    expect(cpiFetch).toHaveBeenCalledTimes(2);

    // Clearing inflation cache removes CUSR0000SA0 but leaves LNS14000000 untouched
    clearBlsInflationCache();
    expect(
      getBlsInflationCacheEntrySummary(
        'usd-cpi-headline',
        () => FIXED_NOW_MS + 120_000,
      ),
    ).toBeNull();
    expect(
      getBlsGetCacheEntrySummary(
        'LNS14000000',
        () => FIXED_NOW_MS + 120_000,
      ),
    ).not.toBeNull();
  });

  it('contains zero Firestore or Firebase imports/writes in blsInflationConnectorService.ts', () => {
    const source = readFileSync(
      resolve(process.cwd(), 'src/services/blsInflationConnectorService.ts'),
      'utf8',
    );

    expect(source).not.toMatch(/firebase\/firestore/i);
    expect(source).not.toMatch(/firebase\/auth/i);
    expect(source).not.toMatch(/firebase\//i);
    expect(source).not.toMatch(/firestoreMacroReadService/i);
    expect(source).not.toMatch(/adminIndicatorSeedService/i);
    expect(source).not.toMatch(
      /\b(getFirestore|initializeFirestore|collection|getDoc|getDocs|setDoc|addDoc|updateDoc|deleteDoc|writeBatch|runTransaction)\s*\(/,
    );
  });
});
