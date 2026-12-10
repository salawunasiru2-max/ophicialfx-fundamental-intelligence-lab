import { describe, expect, it } from 'vitest';
import { USD_INDICATOR_REGISTRY } from '../../data/usdIndicatorRegistry';
import type { BeaSnapshotFetchSuccess } from '../beaSnapshotConnectorService';
import type { BlsBrowserGetSuccess } from '../blsDataConnectorService';
import type { BlsInflationFetchSuccess } from '../blsInflationConnectorService';
import type { NyFedEffrFetchSuccess } from '../nyFedRatesConnectorService';
import {
  adaptBeaSnapshotPrefill,
  adaptBlsAhePrefill,
  adaptBlsDirectSeriesPrefill,
  adaptBlsInflationPrefill,
  adaptBlsNfpPrefill,
  adaptManualRequiredIndicatorPrefill,
  adaptNyFedEffrPostEffectiveVerification,
  listAllIndicatorPrefillSupport,
} from '../officialReleasePrefillAdapter';

describe('officialReleasePrefillAdapter', () => {
  it('classifies all 22 indicators cleanly between automated prefill and manual_required', () => {
    const all = listAllIndicatorPrefillSupport();
    expect(all).toHaveLength(USD_INDICATOR_REGISTRY.length);

    const manualIds = all
      .filter((item) => item.requiresManualEntry)
      .map((item) => item.indicatorId)
      .sort();

    expect(manualIds).toEqual([
      'usd-adp',
      'usd-cclaims',
      'usd-fomc',
      'usd-iclaims',
      'usd-ism-mfg',
      'usd-ism-svc',
      'usd-retail',
    ]);

    for (const id of manualIds) {
      const res = adaptManualRequiredIndicatorPrefill(id);
      expect(res.status).toBe('manual_required');
      expect(res.canUseAsPublishCandidate).toBe(false);
      if (res.status === 'manual_required') {
        expect(res.actualValueCandidate).toBeNull();
        expect(res.postEffectiveVerificationAvailable).toBe(id === 'usd-fomc');
      }
    }
  });

  it('adapts BLS NFP & AHE preserving numeric 0, P preliminary flags, and rejecting X unavailable rows', () => {
    const nfpZeroAndPrelim: BlsBrowserGetSuccess = {
      ok: true,
      transport: 'browser-get-v1',
      requestUrl: 'https://api.bls.gov/publicAPI/v1/timeseries/data/CES0000000001',
      indicatorId: 'usd-nfp',
      code: 'NFP',
      officialSeriesId: 'CES0000000001',
      sourceAgency: 'Bureau of Labor Statistics (BLS)',
      sourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
      sourceAttribution: 'BLS Public Data API v1',
      retrievedAt: '2026-11-06T13:35:00.000Z',
      cachedAt: '2026-11-06T13:35:00.000Z',
      expiresAt: '2026-11-06T14:05:00.000Z',
      fromCache: false,
      coalesced: false,
      threeYearWindowOnly: true,
      historyLimitNote: '3y',
      yearsCovered: [2026],
      blsStatus: 'REQUEST_SUCCEEDED',
      blsMessages: [],
      validCount: 2,
      missingValueCount: 0,
      isEmpty: false,
      observations: [
        {
          indicatorId: 'usd-nfp',
          officialSeriesId: 'CES0000000001',
          sourceAgency: 'Bureau of Labor Statistics (BLS)',
          observationYear: 2026,
          observationPeriod: 'M09',
          rawValue: 159000,
          unit: 'Thousands of Persons (Level, SA)',
          sourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
          retrievedAt: '2026-11-06T13:35:00.000Z',
          validationStatus: 'valid',
          footnotes: [],
        },
        {
          indicatorId: 'usd-nfp',
          officialSeriesId: 'CES0000000001',
          sourceAgency: 'Bureau of Labor Statistics (BLS)',
          observationYear: 2026,
          observationPeriod: 'M10',
          rawValue: 159000,
          unit: 'Thousands of Persons (Level, SA)',
          sourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
          retrievedAt: '2026-11-06T13:35:00.000Z',
          validationStatus: 'valid',
          footnotes: [{ code: 'P', text: 'preliminary' }],
        },
      ],
    };

    const nfpRes = adaptBlsNfpPrefill(nfpZeroAndPrelim);
    expect(nfpRes.status).toBe('ready');
    if (nfpRes.status === 'ready') {
      expect(nfpRes.canonicalReleaseId).toBe('usd-nfp__2026-10');
      expect(Object.is(nfpRes.actualValueCandidate, 0)).toBe(true);
      expect(nfpRes.isPreliminary).toBe(true);
      expect(nfpRes.supportingMetadata.rawLevelThousands).toBe(159000);
    }

    const nfpUnavailableLatest: BlsBrowserGetSuccess = {
      ...nfpZeroAndPrelim,
      missingValueCount: 1,
      observations: [
        ...nfpZeroAndPrelim.observations,
        {
          indicatorId: 'usd-nfp',
          officialSeriesId: 'CES0000000001',
          sourceAgency: 'Bureau of Labor Statistics (BLS)',
          observationYear: 2026,
          observationPeriod: 'M11',
          rawValue: null,
          unit: 'Thousands of Persons (Level, SA)',
          sourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
          retrievedAt: '2026-12-04T13:35:00.000Z',
          validationStatus: 'missing_value',
          footnotes: [{ code: 'X', text: 'unavailable' }],
        },
      ],
    };

    const rejectedX = adaptBlsNfpPrefill(nfpUnavailableLatest);
    expect(rejectedX.status).toBe('unavailable_or_missing');
    expect(rejectedX.canUseAsPublishCandidate).toBe(false);
    if (rejectedX.status === 'unavailable_or_missing') {
      expect(rejectedX.actualValueCandidate).toBeNull();
      expect(rejectedX.isUnavailable).toBe(true);
    }

    const aheInput: BlsBrowserGetSuccess = {
      ...nfpZeroAndPrelim,
      indicatorId: 'usd-ahe',
      code: 'AHE',
      officialSeriesId: 'CES0500000003',
      observations: [
        {
          indicatorId: 'usd-ahe',
          officialSeriesId: 'CES0500000003',
          sourceAgency: 'Bureau of Labor Statistics (BLS)',
          observationYear: 2026,
          observationPeriod: 'M09',
          rawValue: 35.0,
          unit: 'USD per Hour ($, SA)',
          sourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
          retrievedAt: '2026-11-06T13:35:00.000Z',
          validationStatus: 'valid',
          footnotes: [],
        },
        {
          indicatorId: 'usd-ahe',
          officialSeriesId: 'CES0500000003',
          sourceAgency: 'Bureau of Labor Statistics (BLS)',
          observationYear: 2026,
          observationPeriod: 'M10',
          rawValue: 35.0,
          unit: 'USD per Hour ($, SA)',
          sourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
          retrievedAt: '2026-11-06T13:35:00.000Z',
          validationStatus: 'valid',
          footnotes: [{ code: 'P', text: 'preliminary' }],
        },
      ],
    };

    const aheRes = adaptBlsAhePrefill(aheInput);
    expect(aheRes.status).toBe('ready');
    if (aheRes.status === 'ready') {
      expect(Object.is(aheRes.actualValueCandidate, 0)).toBe(true);
      expect(aheRes.supportingMetadata.isIndexSeries).toBe(false);
      expect(aheRes.supportingMetadata.rawHourlyEarningsUsd).toBe(35.0);
      expect(aheRes.isPreliminary).toBe(true);
    }
  });

  it('adapts BLS CPI & PPI preserving 0.0%, P preliminary revision window, SA YoY separation, and rejecting X', () => {
    const ppiSuccess: BlsInflationFetchSuccess = {
      ok: true,
      indicatorId: 'usd-ppi-core',
      code: 'PPI-CORE',
      indicatorName: 'Producer Price Index — Core (Final Demand Ex Food & Energy)',
      category: 'PPI',
      officialSeriesId: 'WPSFD49104',
      sourceAgency: 'Bureau of Labor Statistics (BLS)',
      sourceUrl: 'https://www.bls.gov/ppi/',
      requestUrl: 'https://api.bls.gov/publicAPI/v1/timeseries/data/WPSFD49104',
      sourceAttribution: 'BLS Public Data API v1',
      historyLimitNote: '3y',
      threeYearWindowOnly: true,
      seasonalAdjustment: 'SA',
      seasonalAdjustmentNote:
        'SA Final Demand ex Foods & Energy PPI index; derived 12-month reflects SA index.',
      basePeriodLabel: 'Apr 2010 = 100',
      rawUnit: 'Index (Apr 2010 = 100, SA)',
      derivedMomUnit: 'Derived Month-over-Month % Change (SA)',
      derivedYoyUnit: 'Derived 12-Month % Change (from SA Index)',
      preliminaryRevisionWindowMonths: 4,
      retrievedAt: '2026-11-14T13:35:00.000Z',
      cachedAt: '2026-11-14T13:35:00.000Z',
      expiresAt: '2026-11-14T14:05:00.000Z',
      fromCache: false,
      coalesced: false,
      yearsCovered: [2026],
      blsStatus: 'REQUEST_SUCCEEDED',
      blsMessages: [],
      observationCount: 2,
      validCount: 1,
      missingValueCount: 1,
      isEmpty: false,
      preliminaryPeriods: ['2026M10'],
      unavailablePeriods: ['2026M11'],
      earliestObservation: null,
      latestObservation: {
        indicatorId: 'usd-ppi-core',
        officialSeriesId: 'WPSFD49104',
        period: '2026M10',
        isoMonth: '2026-10',
        observationYear: 2026,
        observationMonth: 10,
        observationPeriod: 'M10',
        monthIndex: 2026 * 12 + 9,
        indexValue: 145.2,
        validationStatus: 'valid',
        momPct: 0,
        momStatus: 'computed',
        momBasePeriod: '2026M09',
        momBaseValue: 145.2,
        yoyPct: 3.1,
        yoyStatus: 'computed',
        yoyBasePeriod: '2025M10',
        yoyBaseValue: 140.834,
        isPreliminary: true,
        isUnavailable: false,
        footnoteCodes: ['P'],
        footnotes: [{ code: 'P', text: 'preliminary' }],
      },
      latestValidObservation: null,
      previousMonthObservation: null,
      priorYearMonthObservation: null,
      observations: [
        {
          indicatorId: 'usd-ppi-core',
          officialSeriesId: 'WPSFD49104',
          period: '2026M10',
          isoMonth: '2026-10',
          observationYear: 2026,
          observationMonth: 10,
          observationPeriod: 'M10',
          monthIndex: 2026 * 12 + 9,
          indexValue: 145.2,
          validationStatus: 'valid',
          momPct: 0,
          momStatus: 'computed',
          momBasePeriod: '2026M09',
          momBaseValue: 145.2,
          yoyPct: 3.1,
          yoyStatus: 'computed',
          yoyBasePeriod: '2025M10',
          yoyBaseValue: 140.834,
          isPreliminary: true,
          isUnavailable: false,
          footnoteCodes: ['P'],
          footnotes: [{ code: 'P', text: 'preliminary' }],
        },
        {
          indicatorId: 'usd-ppi-core',
          officialSeriesId: 'WPSFD49104',
          period: '2026M11',
          isoMonth: '2026-11',
          observationYear: 2026,
          observationMonth: 11,
          observationPeriod: 'M11',
          monthIndex: 2026 * 12 + 10,
          indexValue: null,
          validationStatus: 'missing_value',
          momPct: null,
          momStatus: 'missing_current',
          momBasePeriod: '2026M10',
          momBaseValue: 145.2,
          yoyPct: null,
          yoyStatus: 'missing_current',
          yoyBasePeriod: null,
          yoyBaseValue: null,
          isPreliminary: false,
          isUnavailable: true,
          footnoteCodes: ['X'],
          footnotes: [{ code: 'X', text: 'unavailable' }],
        },
      ],
      rawObservations: [],
      quotaStatus: {
        endpoint: 'https://api.bls.gov/publicAPI/v1/timeseries/data/',
        apiVersion: 'v1-unregistered',
        verifiedSeriesCount: 13,
        queriesUsedToday: 1,
        dailyQueryLimit: 25,
        queriesRemainingToday: 24,
        quotaDayKey: '2026-11-14',
        requestsInCurrent10sWindow: 1,
        maxRequestsPer10Seconds: 50,
        inFlightCount: 0,
        lastSuccessfulFetchAt: null,
        lastSuccessfulSeriesIds: [],
        lastError: null,
      },
    };

    const octRes = adaptBlsInflationPrefill(ppiSuccess, {
      targetIsoMonth: '2026-10',
    });
    expect(octRes.status).toBe('ready');
    if (octRes.status === 'ready') {
      expect(octRes.canonicalReleaseId).toBe('usd-ppi-core__2026-10');
      expect(Object.is(octRes.actualValueCandidate, 0)).toBe(true);
      expect(octRes.isPreliminary).toBe(true);
      expect(octRes.supportingMetadata.derivedYoyPctFromSaIndex).toBe(3.1);
      expect(octRes.supportingMetadata.preliminaryRevisionWindowMonths).toBe(4);
    }

    const novRejected = adaptBlsInflationPrefill(ppiSuccess, {
      targetIsoMonth: '2026-11',
    });
    expect(novRejected.status).toBe('unavailable_or_missing');
    expect(novRejected.canUseAsPublishCandidate).toBe(false);
  });

  it('scales JOLTS thousands to millions, rejects companion ECI index, and rejects M13', () => {
    const joltsSuccess: BlsBrowserGetSuccess = {
      ok: true,
      transport: 'browser-get-v1',
      requestUrl:
        'https://api.bls.gov/publicAPI/v1/timeseries/data/JTS000000000000000JOL',
      indicatorId: 'usd-jolts-open',
      code: 'JOLTS-OPEN',
      officialSeriesId: 'JTS000000000000000JOL',
      sourceAgency: 'Bureau of Labor Statistics (BLS)',
      sourceUrl: 'https://www.bls.gov/jlt/',
      sourceAttribution: 'BLS Public Data API v1',
      retrievedAt: '2026-12-01T15:05:00.000Z',
      cachedAt: '2026-12-01T15:05:00.000Z',
      expiresAt: '2026-12-01T15:35:00.000Z',
      fromCache: false,
      coalesced: false,
      threeYearWindowOnly: true,
      historyLimitNote: '3y',
      yearsCovered: [2026],
      blsStatus: 'REQUEST_SUCCEEDED',
      blsMessages: [],
      validCount: 1,
      missingValueCount: 0,
      isEmpty: false,
      observations: [
        {
          indicatorId: 'usd-jolts-open',
          officialSeriesId: 'JTS000000000000000JOL',
          sourceAgency: 'Bureau of Labor Statistics (BLS)',
          observationYear: 2026,
          observationPeriod: 'M10',
          rawValue: 7744,
          unit: 'Thousands of Openings (SA)',
          sourceUrl: 'https://www.bls.gov/jlt/',
          retrievedAt: '2026-12-01T15:05:00.000Z',
          validationStatus: 'valid',
          footnotes: [{ code: 'P', text: 'preliminary' }],
        },
      ],
    };

    const joltsRes = adaptBlsDirectSeriesPrefill(joltsSuccess);
    expect(joltsRes.status).toBe('ready');
    if (joltsRes.status === 'ready') {
      expect(joltsRes.actualValueCandidate).toBeCloseTo(7.744, 6);
      expect(joltsRes.supportingMetadata.rawValue).toBe(7744);
      expect(joltsRes.supportingMetadata.scaleFactorApplied).toBe(0.001);
      expect(joltsRes.isPreliminary).toBe(true);
    }

    const eciCompanionRejected = adaptBlsDirectSeriesPrefill({
      ...joltsSuccess,
      indicatorId: 'usd-eci',
      code: 'ECI',
      officialSeriesId: 'CIS1010000000000I',
      observations: [],
    });
    expect(eciCompanionRejected.status).toBe('error');
    if (eciCompanionRejected.status === 'error') {
      expect(eciCompanionRejected.errorCode).toBe('SERIES_MISMATCH');
    }

    const unrateWithM13 = adaptBlsDirectSeriesPrefill({
      ...joltsSuccess,
      indicatorId: 'usd-unrate',
      code: 'UNRATE',
      officialSeriesId: 'LNS14000000',
      observations: [
        {
          indicatorId: 'usd-unrate',
          officialSeriesId: 'LNS14000000',
          sourceAgency: 'Bureau of Labor Statistics (BLS)',
          observationYear: 2025,
          observationPeriod: 'M13',
          rawValue: 4.1,
          unit: 'Percent (%, SA)',
          sourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
          retrievedAt: '2026-12-01T15:05:00.000Z',
          validationStatus: 'valid',
          footnotes: [],
        },
      ],
    });
    expect(unrateWithM13.status).toBe('error');
    if (unrateWithM13.status === 'error') {
      expect(unrateWithM13.errorCode).toBe('INVALID_PERIOD_M13');
    }
  });

  it('adapts BEA GDP & Core PCE snapshots preserving annualization, companion series, stale warnings, and line drift', () => {
    const beaCorePceStaleDrift: BeaSnapshotFetchSuccess = {
      ok: true,
      indicatorId: 'usd-pce-core',
      registryCode: 'PCE-CORE',
      snapshotIndicatorCode: 'PCE_CORE',
      schemaVersion: '1.0',
      requestUrl:
        'https://salawunasiru2-max.github.io/ophicialfx-bea-snapshots/bea/latest/pce-core.json',
      httpStatus: 200,
      sourceAgency: 'Bureau of Economic Analysis (BEA)',
      sourceFile: 'NipaDataM.txt',
      officialReleaseUrl: 'https://www.bea.gov/data/income-saving/personal-income',
      generatedAtUtc: '2026-10-01T00:00:00.000Z',
      sourceLastModified: '2026-10-01T00:00:00.000Z',
      snapshotAgeHours: 500,
      freshnessStatus: 'stale',
      sha256: 'a'.repeat(64),
      retrievedAt: '2026-11-26T14:00:00.000Z',
      cachedAt: '2026-11-26T14:00:00.000Z',
      expiresAt: '2026-11-26T14:10:00.000Z',
      fromCache: false,
      coalesced: false,
      annualizationNotice:
        'Headline/Core PCE monthly changes (DPCERGM, DPCCRGM) are non-annualized MoM %, SA.',
      primarySeriesCode: 'DPCCRGM',
      normalizedObservations: [],
      series: [
        {
          seriesCode: 'DPCCRGM',
          seriesRole: 'primary',
          sourceTable: 'T20807',
          expectedLine: 25,
          resolvedLine: 27,
          lineMatchesExpected: false,
          frequency: 'Monthly',
          metricName: 'Fisher Price Index',
          calculationType: 'Percent change',
          seasonalAdjustment: 'SA',
          isAnnualizedRate: false,
          defaultScale: 0,
          unit: 'Monthly Percent Change (MoM %, non-annualized, SA)',
          observationTransform: 'direct_reported',
          observationCount: 1,
          earliestObservation: {
            period: '2026M10',
            observationYear: 2026,
            subPeriod: 'M10',
            value: 0,
          },
          latestObservation: {
            period: '2026M10',
            observationYear: 2026,
            subPeriod: 'M10',
            value: 0,
          },
          previousObservation: null,
          observations: [
            {
              period: '2026M10',
              observationYear: 2026,
              subPeriod: 'M10',
              value: 0,
            },
          ],
          normalizedObservations: [],
        },
        {
          seriesCode: 'DPCCRG',
          seriesRole: 'companion',
          sourceTable: 'T20804',
          expectedLine: 25,
          resolvedLine: 27,
          lineMatchesExpected: false,
          frequency: 'Monthly',
          metricName: 'Fisher Price Index',
          calculationType: 'Level',
          seasonalAdjustment: 'SA',
          isAnnualizedRate: false,
          defaultScale: 0,
          unit: 'Fisher Price Index (2017 = 100, SA)',
          observationTransform: 'percent_change_from_index_or_level',
          observationCount: 1,
          earliestObservation: {
            period: '2026M10',
            observationYear: 2026,
            subPeriod: 'M10',
            value: 124.5,
          },
          latestObservation: {
            period: '2026M10',
            observationYear: 2026,
            subPeriod: 'M10',
            value: 124.5,
          },
          previousObservation: null,
          observations: [
            {
              period: '2026M10',
              observationYear: 2026,
              subPeriod: 'M10',
              value: 124.5,
            },
          ],
          normalizedObservations: [],
        },
      ],
    };

    const pceRes = adaptBeaSnapshotPrefill(beaCorePceStaleDrift);
    expect(pceRes.status).toBe('ready');
    if (pceRes.status === 'ready') {
      expect(pceRes.canonicalReleaseId).toBe('usd-pce-core__2026-10');
      expect(Object.is(pceRes.actualValueCandidate, 0)).toBe(true);
      expect(pceRes.supportingMetadata.isAnnualizedRate).toBe(false);
      expect(pceRes.supportingMetadata.freshnessStatus).toBe('stale');
      expect(pceRes.supportingMetadata.lineMatchesExpected).toBe(false);
      expect(pceRes.supportingMetadata.companionSeries).toHaveLength(1);
      expect(pceRes.warnings).toHaveLength(2);
    }

    const gdpSnapshot: BeaSnapshotFetchSuccess = {
      ...beaCorePceStaleDrift,
      indicatorId: 'usd-gdp',
      registryCode: 'GDP-QOQ',
      snapshotIndicatorCode: 'GDP',
      sourceFile: 'NipaDataQ.txt',
      officialReleaseUrl: 'https://www.bea.gov/data/gdp/gross-domestic-product',
      freshnessStatus: 'fresh',
      snapshotAgeHours: 12,
      primarySeriesCode: 'A191RL',
      series: [
        {
          seriesCode: 'A191RL',
          seriesRole: 'primary',
          sourceTable: 'T10101',
          expectedLine: 1,
          resolvedLine: 1,
          lineMatchesExpected: true,
          frequency: 'Quarterly',
          metricName: 'Fisher Quantity Index',
          calculationType: 'Percent change, annual rate',
          seasonalAdjustment: 'SAAR',
          isAnnualizedRate: true,
          defaultScale: 0,
          unit: 'Percent change, annual rate (QoQ SAAR %)',
          observationTransform: 'direct_reported',
          observationCount: 1,
          earliestObservation: {
            period: '2026Q3',
            observationYear: 2026,
            subPeriod: 'Q3',
            value: 2.8,
          },
          latestObservation: {
            period: '2026Q3',
            observationYear: 2026,
            subPeriod: 'Q3',
            value: 2.8,
          },
          previousObservation: null,
          observations: [
            {
              period: '2026Q3',
              observationYear: 2026,
              subPeriod: 'Q3',
              value: 2.8,
            },
          ],
          normalizedObservations: [],
        },
      ],
    };

    const gdpRes = adaptBeaSnapshotPrefill(gdpSnapshot);
    expect(gdpRes.status).toBe('ready');
    if (gdpRes.status === 'ready') {
      expect(gdpRes.canonicalReleaseId).toBe('usd-gdp__2026-Q3');
      expect(gdpRes.actualValueCandidate).toBe(2.8);
      expect(gdpRes.supportingMetadata.isAnnualizedRate).toBe(true);
      expect(gdpRes.warnings).toEqual([]);
    }
  });

  it('classifies NY Fed EFFR strictly as T+1 post-effective verification, never immediate FOMC capture', () => {
    const nyFedFeed: NyFedEffrFetchSuccess = {
      ok: true,
      endpointKind: 'last',
      requestUrl: 'https://markets.newyorkfed.org/api/rates/unsecured/effr/last/1.json',
      httpStatus: 200,
      retrievedAt: '2026-12-18T14:05:00.000Z',
      cachedAt: '2026-12-18T14:05:00.000Z',
      expiresAt: '2026-12-18T14:20:00.000Z',
      fromCache: false,
      sourceAgency: 'Federal Reserve Bank of New York',
      sourceUrl: 'https://www.newyorkfed.org/markets/reference-rates/effr',
      termsUrl: 'https://www.newyorkfed.org/privacy/termsofuse',
      verificationScope: 'daily_post_effective_verification',
      isImmediateFomcAnnouncementCapture: false,
      sourceAttribution: 'NY Fed EFFR T+1',
      timingNotice: 'Published ~09:00 ET T+1.',
      revisedCount: 1,
      isEmpty: false,
      coalesced: false,
      rawResponse: {},
      observations: [
        {
          observationDate: '2026-12-17',
          rateType: 'EFFR',
          sourceAgency: 'Federal Reserve Bank of New York',
          verificationScope: 'daily_post_effective_verification',
          isImmediateFomcAnnouncementCapture: false,
          sourceAttribution: 'NY Fed EFFR T+1',
          sourceUrl: 'https://www.newyorkfed.org/markets/reference-rates/effr',
          retrievedAt: '2026-12-18T14:05:00.000Z',
          percentRate: 4.33,
          targetRateFrom: 4.25,
          targetRateTo: 4.5,
          fomcTargetBounds: {
            regime: 'target_range',
            lowerBound: 4.25,
            upperBound: 4.5,
            singleTargetRate: null,
            effectivePolicyScalarValue: 4.5,
          },
          methodologyEra: 'post-2016-volume-percentiles',
          revisionIndicator: 'r',
          isRevised: true,
          volumeInBillions: 98,
          percentiles: { p1: 4.28, p25: 4.32, p75: 4.34, p99: 4.4 },
          intradayStats: null,
          footnoteId: null,
          rawRecord: {},
        },
      ],
    };

    const verified = adaptNyFedEffrPostEffectiveVerification(nyFedFeed);
    expect(verified.status).toBe('post_effective_verification_ready');
    expect(verified.verificationRole).toBe('post_effective_t_plus_1_verification');
    expect(verified.isImmediateFomcAnnouncementCapture).toBe(false);
    expect(verified.canAutoPublishImmediateFomcRelease).toBe(false);
    expect(verified.fomcTargetBounds?.effectivePolicyScalarValue).toBe(4.5);
    expect(verified.realizedEffrPercentRate).toBe(4.33);
    expect(verified.isRevised).toBe(true);
    expect(verified.revisionIndicator).toBe('r');
  });
});
