import { describe, expect, it } from 'vitest';
import type { NormalizedOfficialObservation } from '../../types/macro';
import {
  BLS_AHE_DERIVED_MOM_DOLLAR_UNIT,
  BLS_AHE_DERIVED_MOM_PCT_UNIT,
  BLS_AHE_DERIVED_YOY_PCT_UNIT,
  BLS_NFP_DERIVED_MOM_CHANGE_UNIT,
  getVerifiedPayrollEarningsCatalog,
  getVerifiedPayrollEarningsTarget,
  normalizeAheObservations,
  normalizeNfpObservations,
} from '../blsPayrollEarningsNormalizer';

const FIXED_NOW_MS = Date.UTC(2026, 11, 9, 15, 0, 0);

function makeObs(params: {
  indicatorId: 'usd-nfp' | 'usd-ahe';
  seriesId: 'CES0000000001' | 'CES0500000003';
  year: number;
  period: string;
  rawValue: number | null;
  unit: string;
  footnotes?: Array<{ code: string | null; text: string | null }>;
}): NormalizedOfficialObservation {
  return {
    indicatorId: params.indicatorId,
    officialSeriesId: params.seriesId,
    sourceAgency: 'Bureau of Labor Statistics (BLS)',
    observationYear: params.year,
    observationPeriod: params.period,
    rawValue: params.rawValue,
    unit: params.unit,
    sourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
    retrievedAt: '2026-12-09T15:00:00.000Z',
    validationStatus: params.rawValue === null ? 'missing_value' : 'valid',
    footnotes: params.footnotes ?? [],
  };
}

describe('blsPayrollEarningsNormalizer — Pure NFP & AHE Normalization', () => {
  it('verifies exact NFP and AHE catalog metadata without confusing levels with index or percentage changes', () => {
    const catalog = getVerifiedPayrollEarningsCatalog();
    expect(catalog).toHaveLength(2);

    const nfp = getVerifiedPayrollEarningsTarget('usd-nfp');
    expect(nfp.blsSeriesId).toBe('CES0000000001');
    expect(nfp.isIndexSeries).toBe(false);
    expect(nfp.rawValueKind).toBe('thousands_of_persons_level');
    expect(nfp.rawUnit).toBe('Thousands of Persons (Level, SA)');
    expect(nfp.derivedUnits).toEqual([BLS_NFP_DERIVED_MOM_CHANGE_UNIT]);

    const ahe = getVerifiedPayrollEarningsTarget('usd-ahe');
    expect(ahe.blsSeriesId).toBe('CES0500000003');
    expect(ahe.isIndexSeries).toBe(false);
    expect(ahe.rawValueKind).toBe('usd_per_hour_level');
    expect(ahe.rawUnit).toBe('USD per Hour ($, SA)');
    expect(ahe.derivedUnits).toEqual([
      BLS_AHE_DERIVED_MOM_DOLLAR_UNIT,
      BLS_AHE_DERIVED_MOM_PCT_UNIT,
      BLS_AHE_DERIVED_YOY_PCT_UNIT,
    ]);
  });

  it('sorts unordered NFP observations chronologically, computes MoM jobs changes strictly by exact calendar month, and preserves 0 and null', () => {
    // Include a calendar gap between 2026M08 and 2026M10 (2026M09 absent) and a zero-change month (2026M11 == 2026M10)
    const rawNfp: NormalizedOfficialObservation[] = [
      makeObs({
        indicatorId: 'usd-nfp',
        seriesId: 'CES0000000001',
        year: 2026,
        period: 'M11',
        rawValue: 159200,
        unit: 'Thousands of Persons (Level, SA)',
        footnotes: [{ code: 'P', text: 'preliminary' }],
      }),
      makeObs({
        indicatorId: 'usd-nfp',
        seriesId: 'CES0000000001',
        year: 2026,
        period: 'M07',
        rawValue: 158800,
        unit: 'Thousands of Persons (Level, SA)',
      }),
      makeObs({
        indicatorId: 'usd-nfp',
        seriesId: 'CES0000000001',
        year: 2026,
        period: 'M10',
        rawValue: 159200,
        unit: 'Thousands of Persons (Level, SA)',
        footnotes: [{ code: 'P', text: 'preliminary' }],
      }),
      makeObs({
        indicatorId: 'usd-nfp',
        seriesId: 'CES0000000001',
        year: 2026,
        period: 'M08',
        rawValue: 158950,
        unit: 'Thousands of Persons (Level, SA)',
      }),
      makeObs({
        indicatorId: 'usd-nfp',
        seriesId: 'CES0000000001',
        year: 2026,
        period: 'M12',
        rawValue: null,
        unit: 'Thousands of Persons (Level, SA)',
        footnotes: [{ code: 'X', text: 'unavailable' }],
      }),
    ];

    const result = normalizeNfpObservations(rawNfp, FIXED_NOW_MS);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.observations.map((o) => o.period)).toEqual([
      '2026M07',
      '2026M08',
      '2026M10',
      '2026M11',
      '2026M12',
    ]);

    // 2026M07 has no prior month
    expect(result.observations[0].derivedMomChangeThousands).toBeNull();
    expect(result.observations[0].derivedMomStatus).toBe('missing_prior_period');

    // 2026M08 = 158950 - 158800 = +150
    expect(result.observations[1].derivedMomChangeThousands).toBe(150);
    expect(result.observations[1].derivedMomStatus).toBe('computed');

    // 2026M10 has NO 2026M09 in feed => must NOT diff against 2026M08
    expect(result.observations[2].derivedMomChangeThousands).toBeNull();
    expect(result.observations[2].derivedMomStatus).toBe('missing_prior_period');
    expect(result.observations[2].isPreliminary).toBe(true);

    // 2026M11 = 159200 - 159200 = 0 (real zero jobs change preserved)
    expect(result.observations[3].derivedMomChangeThousands).toBe(0);
    expect(result.observations[3].derivedMomStatus).toBe('computed');

    // 2026M12 = null (unavailable X preserved, never turned into 0 or negative level change)
    expect(result.observations[4].rawLevelThousands).toBeNull();
    expect(result.observations[4].derivedMomChangeThousands).toBeNull();
    expect(result.observations[4].derivedMomStatus).toBe('missing_current');
    expect(result.observations[4].isUnavailable).toBe(true);

    expect(result.preliminaryPeriods).toEqual(['2026M10', '2026M11']);
    expect(result.unavailablePeriods).toEqual(['2026M12']);
    expect(result.latestValidObservation?.period).toBe('2026M11');
  });

  it('computes AHE MoM dollar change, MoM % change, and YoY % change by exact YYYY-MM lookup and avoids zero division', () => {
    const rawAhe: NormalizedOfficialObservation[] = [
      makeObs({
        indicatorId: 'usd-ahe',
        seriesId: 'CES0500000003',
        year: 2025,
        period: 'M10',
        rawValue: 35.0,
        unit: 'USD per Hour ($, SA)',
      }),
      makeObs({
        indicatorId: 'usd-ahe',
        seriesId: 'CES0500000003',
        year: 2026,
        period: 'M09',
        rawValue: 36.4,
        unit: 'USD per Hour ($, SA)',
      }),
      makeObs({
        indicatorId: 'usd-ahe',
        seriesId: 'CES0500000003',
        year: 2026,
        period: 'M10',
        rawValue: 36.4,
        unit: 'USD per Hour ($, SA)',
      }),
      makeObs({
        indicatorId: 'usd-ahe',
        seriesId: 'CES0500000003',
        year: 2026,
        period: 'M11',
        rawValue: 36.75,
        unit: 'USD per Hour ($, SA)',
        footnotes: [{ code: 'P', text: 'preliminary' }],
      }),
      // Edge case: zero base in earlier period tests zero-denominator protection
      makeObs({
        indicatorId: 'usd-ahe',
        seriesId: 'CES0500000003',
        year: 2024,
        period: 'M01',
        rawValue: 0,
        unit: 'USD per Hour ($, SA)',
      }),
      makeObs({
        indicatorId: 'usd-ahe',
        seriesId: 'CES0500000003',
        year: 2024,
        period: 'M02',
        rawValue: 34.0,
        unit: 'USD per Hour ($, SA)',
      }),
    ];

    const result = normalizeAheObservations(rawAhe, FIXED_NOW_MS);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const feb2024 = result.observations.find((o) => o.period === '2024M02');
    expect(feb2024?.derivedMomDollarChange).toBe(34);
    expect(feb2024?.derivedMomPct).toBeNull();
    expect(feb2024?.momPctStatus).toBe('non_positive_base');

    // 2026M10: unchanged MoM vs 2026M09 => 0 $/hr and 0% MoM; +4.0% YoY vs 2025M10 (36.4/35.0 - 1)*100
    const oct2026 = result.observations.find((o) => o.period === '2026M10');
    expect(oct2026?.isIndexSeries).toBe(false);
    expect(oct2026?.rawHourlyEarningsUsd).toBe(36.4);
    expect(oct2026?.derivedMomDollarChange).toBe(0);
    expect(oct2026?.derivedMomPct).toBe(0);
    expect(oct2026?.momPctStatus).toBe('computed');
    expect(oct2026?.derivedYoyPct).toBeCloseTo(4.0, 8);
    expect(oct2026?.yoyPctStatus).toBe('computed');

    // 2026M11: +0.35 USD/hr MoM, no 2025M11 => yoyPct null (missing_prior_period)
    const nov2026 = result.observations.find((o) => o.period === '2026M11');
    expect(nov2026?.derivedMomDollarChange).toBeCloseTo(0.35, 8);
    expect(nov2026?.derivedMomPct).toBeCloseTo((36.75 / 36.4 - 1) * 100, 8);
    expect(nov2026?.derivedYoyPct).toBeNull();
    expect(nov2026?.yoyPctStatus).toBe('missing_prior_period');
    expect(nov2026?.isPreliminary).toBe(true);
  });

  it('rejects M13, duplicate months, invalid periods, and mismatched series IDs', () => {
    const m13Rejected = normalizeNfpObservations(
      [
        makeObs({
          indicatorId: 'usd-nfp',
          seriesId: 'CES0000000001',
          year: 2025,
          period: 'M13',
          rawValue: 158000,
          unit: 'Thousands of Persons (Level, SA)',
        }),
      ],
      FIXED_NOW_MS,
    );
    expect(m13Rejected.ok).toBe(false);
    if (!m13Rejected.ok) {
      expect(m13Rejected.error.code).toBe('MALFORMED_RESPONSE');
    }

    const dupRejected = normalizeAheObservations(
      [
        makeObs({
          indicatorId: 'usd-ahe',
          seriesId: 'CES0500000003',
          year: 2026,
          period: 'M10',
          rawValue: 36.4,
          unit: 'USD per Hour ($, SA)',
        }),
        makeObs({
          indicatorId: 'usd-ahe',
          seriesId: 'CES0500000003',
          year: 2026,
          period: 'M10',
          rawValue: 36.45,
          unit: 'USD per Hour ($, SA)',
        }),
      ],
      FIXED_NOW_MS,
    );
    expect(dupRejected.ok).toBe(false);
    if (!dupRejected.ok) {
      expect(dupRejected.error.code).toBe('MALFORMED_RESPONSE');
    }

    const mismatchRejected = normalizeNfpObservations(
      [
        makeObs({
          indicatorId: 'usd-ahe',
          seriesId: 'CES0500000003',
          year: 2026,
          period: 'M10',
          rawValue: 36.4,
          unit: 'USD per Hour ($, SA)',
        }),
      ],
      FIXED_NOW_MS,
    );
    expect(mismatchRejected.ok).toBe(false);
    if (!mismatchRejected.ok) {
      expect(mismatchRejected.error.code).toBe('SERIES_MISMATCH');
    }
  });
});
