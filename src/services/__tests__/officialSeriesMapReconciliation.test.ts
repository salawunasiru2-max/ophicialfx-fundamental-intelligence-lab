import { describe, expect, it } from 'vitest';
import {
  OFFICIAL_SERIES_MAP,
  getOfficialSeriesMapping,
} from '../../config/officialSeriesMap';
import { USD_INDICATOR_REGISTRY } from '../../data/usdIndicatorRegistry';
import { toComparableIndicatorPayload } from '../adminIndicatorSeedService';
import { VERIFIED_BEA_SNAPSHOT_TARGETS } from '../beaSnapshotConnectorService';
import { NY_FED_EFFR_LAST_PATH_PREFIX, NY_FED_MARKETS_API_BASE_URL } from '../nyFedRatesConnectorService';
import type { BlsBrowserGetSuccess } from '../blsDataConnectorService';
import {
  adaptBlsDirectSeriesPrefill,
  adaptManualRequiredIndicatorPrefill,
  classifyIndicatorPrefillSupport,
  listAllIndicatorPrefillSupport,
} from '../officialReleasePrefillAdapter';

describe('Part A Economic Indicator & Series Mapping Reconciliation', () => {
  it('maintains 1:1 parity across all 22 indicators and preserves immutable codes including RSAFS', () => {
    expect(USD_INDICATOR_REGISTRY).toHaveLength(22);
    expect(OFFICIAL_SERIES_MAP).toHaveLength(22);

    const registryIds = USD_INDICATOR_REGISTRY.map((d) => d.id);
    const mapIds = OFFICIAL_SERIES_MAP.map((m) => m.indicatorId);
    expect(new Set(registryIds).size).toBe(22);
    expect(mapIds).toEqual(registryIds);

    for (const def of USD_INDICATOR_REGISTRY) {
      const mapping = getOfficialSeriesMapping(def.id);
      expect(mapping).not.toBeNull();
      expect(mapping?.code).toBe(def.code);
      expect(mapping?.primaryAgency).toBe(def.agency);
    }

    expect(getOfficialSeriesMapping('usd-retail')?.code).toBe('RSAFS');
  });

  it('aligns browserAutoPrefillSupported and requiresOffBrowserApiKey with active connector capabilities', () => {
    const prefillSupport = listAllIndicatorPrefillSupport();
    expect(prefillSupport).toHaveLength(22);

    const autoPrefillIds = prefillSupport
      .filter((entry) => entry.canAutoPrefill)
      .map((entry) => entry.indicatorId);
    expect(autoPrefillIds).toHaveLength(15);

    for (const id of autoPrefillIds) {
      const mapping = getOfficialSeriesMapping(id);
      expect(mapping?.browserAutoPrefillSupported).toBe(true);
      expect(mapping?.requiresOffBrowserApiKey).toBe(false);
      expect(mapping?.supportStatus).toBe('api_supported');
    }

    const manualIds = prefillSupport
      .filter((entry) => entry.requiresManualEntry)
      .map((entry) => entry.indicatorId);
    expect(manualIds).toHaveLength(7);

    for (const id of manualIds) {
      const mapping = getOfficialSeriesMapping(id);
      expect(mapping?.browserAutoPrefillSupported).toBe(false);
    }
  });

  it('reconciles GDP, PCE headline, and verified Core PCE metadata with VERIFIED_BEA_SNAPSHOT_TARGETS', () => {
    const beaIds = ['usd-gdp', 'usd-pce-headline', 'usd-pce-core'] as const;

    for (const id of beaIds) {
      const mapping = getOfficialSeriesMapping(id);
      const target = VERIFIED_BEA_SNAPSHOT_TARGETS[id];
      const primarySpec = target.seriesSpecs[target.primarySeriesCode];
      const companionSpec = Object.values(target.seriesSpecs).find(
        (spec) => spec.seriesRole === 'companion',
      );

      expect(mapping?.beaPrimarySeriesCode).toBe(target.primarySeriesCode);
      expect(mapping?.beaTableName).toBe(primarySpec.expectedTable);
      expect(mapping?.beaLineNumber).toBe(primarySpec.expectedLine);
      expect(mapping?.beaSnapshotUrl).toBe(target.snapshotUrl);
      expect(mapping?.observationTransform).toBe(primarySpec.observationTransform);
      expect(mapping?.beaCompanionSeriesCode).toBe(companionSpec?.seriesCode ?? null);
      expect(mapping?.beaCompanionTableName).toBe(companionSpec?.expectedTable ?? null);
      expect(mapping?.requiresOffBrowserApiKey).toBe(false);
      expect(mapping?.browserAutoPrefillSupported).toBe(true);
      expect(mapping?.verificationStatus).toBe('verified');
    }

    const corePce = getOfficialSeriesMapping('usd-pce-core');
    expect(corePce).toMatchObject({
      indicatorId: 'usd-pce-core',
      code: 'PCE-CORE',
      beaTableName: 'T20807',
      beaLineNumber: 25,
      beaLineDescription: 'PCE excluding food and energy',
      beaPrimarySeriesCode: 'DPCCRGM',
      beaCompanionTableName: 'T20804',
      beaCompanionSeriesCode: 'DPCCRG',
      observationTransform: 'direct_reported',
      verificationStatus: 'verified',
    });
    expect(corePce?.verificationNotes).toContain('remains unverified');

    const corePceDef = USD_INDICATOR_REGISTRY.find((d) => d.id === 'usd-pce-core');
    expect(corePceDef?.unitLabel).toBe('MoM % Change (Non-Annualized, SA)');
    expect(corePceDef?.unitLabel).not.toMatch(/YoY/i);
    expect(corePceDef?.unitLabel).not.toMatch(/Index/i);

    const corePcePrefill = listAllIndicatorPrefillSupport().find(
      (entry) => entry.indicatorId === 'usd-pce-core',
    );
    expect(corePcePrefill?.unitLabel).toBe('MoM % Change (Non-Annualized, SA)');

    // Verify standardized BEA Headline PCE and BLS inflation/earnings scalar unit labels
    expect(getOfficialSeriesMapping('usd-gdp')?.beaLineNumber).toBe(1);
    expect(getOfficialSeriesMapping('usd-pce-headline')?.beaLineNumber).toBe(1);
    expect(
      USD_INDICATOR_REGISTRY.find((d) => d.id === 'usd-pce-headline')?.unitLabel,
    ).toBe('MoM % Change (Non-Annualized, SA)');
    expect(
      USD_INDICATOR_REGISTRY.find((d) => d.id === 'usd-gdp')?.unitLabel,
    ).toBe('Annualized QoQ % Change');

    for (const derivedId of [
      'usd-ahe',
      'usd-cpi-headline',
      'usd-cpi-core',
      'usd-ppi-headline',
      'usd-ppi-core',
    ] as const) {
      const registryDef = USD_INDICATOR_REGISTRY.find((d) => d.id === derivedId);
      const mapping = getOfficialSeriesMapping(derivedId);
      expect(registryDef?.unitLabel).toBe('Derived MoM % Change (SA)');
      expect(registryDef?.unitLabel).not.toMatch(/USD|Index|YoY/i);
      expect(mapping?.observationTransform).toBe('percent_change_from_index_or_level');
    }

    expect(
      getOfficialSeriesMapping('usd-pce-headline')?.observationTransform,
    ).toBe('direct_reported');
  });

  it('corrects claims, retail, and FOMC support classifications while preserving ISM unsupported status and DFEDTARU/DFEDTARL', () => {
    expect(getOfficialSeriesMapping('usd-iclaims')?.supportStatus).toBe(
      'off_browser_api_required',
    );
    expect(getOfficialSeriesMapping('usd-cclaims')?.supportStatus).toBe(
      'off_browser_api_required',
    );
    expect(getOfficialSeriesMapping('usd-retail')?.supportStatus).toBe(
      'off_browser_api_required',
    );
    expect(getOfficialSeriesMapping('usd-retail')?.verificationStatus).toBe(
      'verified',
    );

    const fomc = getOfficialSeriesMapping('usd-fomc');
    expect(fomc?.supportStatus).toBe('manual_verification');
    expect(fomc?.verificationStatus).toBe('verified');
    expect(fomc?.fredSeriesId).toBe('DFEDTARU');
    expect(fomc?.fredCompanionSeriesId).toBe('DFEDTARL');
    expect(fomc?.nyFedEffrApiUrl).toBe(
      `${NY_FED_MARKETS_API_BASE_URL}${NY_FED_EFFR_LAST_PATH_PREFIX}/1.json`,
    );

    const adp = getOfficialSeriesMapping('usd-adp');
    expect(adp?.supportStatus).toBe('manual_verification');
    expect(adp?.verificationStatus).toBe('verified');

    for (const ismId of ['usd-ism-mfg', 'usd-ism-svc']) {
      const ism = getOfficialSeriesMapping(ismId);
      expect(ism?.supportStatus).toBe('unsupported_api');
      expect(ism?.verificationStatus).toBe('unsupported');
      expect(ism?.observationTransform).toBe('manual_release_entry');
      expect(ism?.browserAutoPrefillSupported).toBe(false);
      expect(ism?.requiresOffBrowserApiKey).toBe(false);
    }
  });

  it('aligns JOLTS unit scaling metadata and cleans up misleading JOLTS unit labels', () => {
    for (const id of ['usd-jolts-open', 'usd-jolts-hires', 'usd-jolts-quits']) {
      expect(getOfficialSeriesMapping(id)?.unitScaleFactor).toBe(0.001);
    }

    const hires = USD_INDICATOR_REGISTRY.find((d) => d.id === 'usd-jolts-hires');
    const quits = USD_INDICATOR_REGISTRY.find((d) => d.id === 'usd-jolts-quits');
    expect(hires?.unitLabel).toBe('Millions of Hires');
    expect(quits?.unitLabel).toBe('Millions of Quits');
  });

  it('keeps runtime adaptBlsDirectSeriesPrefill scaling aligned with officialSeriesMap.unitScaleFactor across all direct and JOLTS BLS indicators', () => {
    const directAndJoltsTargets = [
      { indicatorId: 'usd-jolts-open', period: 'M10', rawValue: 8000 },
      { indicatorId: 'usd-jolts-hires', period: 'M10', rawValue: 5300 },
      { indicatorId: 'usd-jolts-quits', period: 'M10', rawValue: 3200 },
      { indicatorId: 'usd-unrate', period: 'M10', rawValue: 4.1 },
      { indicatorId: 'usd-civpart', period: 'M10', rawValue: 62.6 },
      { indicatorId: 'usd-eci', period: 'Q03', rawValue: 0.8 },
    ] as const;

    for (const target of directAndJoltsTargets) {
      const mapping = getOfficialSeriesMapping(target.indicatorId);
      expect(mapping).not.toBeNull();
      expect(mapping?.blsSeriesId).toBeTruthy();
      expect(mapping?.unitScaleFactor).toBeGreaterThan(0);

      const feed: BlsBrowserGetSuccess = {
        ok: true,
        transport: 'browser-get-v1',
        requestUrl: `https://api.bls.gov/publicAPI/v1/timeseries/data/${mapping!.blsSeriesId}`,
        indicatorId: mapping!.indicatorId,
        code: mapping!.code,
        officialSeriesId: mapping!.blsSeriesId!,
        sourceAgency: 'Bureau of Labor Statistics (BLS)',
        sourceUrl: mapping!.officialReleaseUrl,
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
            indicatorId: mapping!.indicatorId,
            officialSeriesId: mapping!.blsSeriesId!,
            sourceAgency: 'Bureau of Labor Statistics (BLS)',
            observationYear: 2026,
            observationPeriod: target.period,
            rawValue: target.rawValue,
            unit: 'Raw BLS Unit',
            sourceUrl: mapping!.officialReleaseUrl,
            retrievedAt: '2026-12-01T15:05:00.000Z',
            validationStatus: 'valid',
            footnotes: [],
          },
        ],
      };

      const adapted = adaptBlsDirectSeriesPrefill(feed);
      expect(adapted.status).toBe('ready');
      if (adapted.status === 'ready') {
        expect(adapted.supportingMetadata.scaleFactorApplied).toBe(
          mapping!.unitScaleFactor,
        );
        expect(adapted.actualValueCandidate).toBeCloseTo(
          target.rawValue * mapping!.unitScaleFactor!,
          6,
        );
      }
    }
  });

  it('replaces Stage 1 placeholder feedStatus labels with accurate statuses excluded from Firestore payloads', () => {
    for (const def of USD_INDICATOR_REGISTRY) {
      expect(def.feedStatus).not.toContain('Stage 2');

      const prefill = listAllIndicatorPrefillSupport().find(
        (entry) => entry.indicatorId === def.id,
      );
      expect(prefill).toBeDefined();

      if (prefill?.adapterKind === 'bea_public_snapshot') {
        expect(def.feedStatus).toBe('Automated Prefill (Public BEA Snapshot)');
      } else if (prefill?.canAutoPrefill) {
        expect(def.feedStatus).toBe('Automated Prefill (BLS Public API v1)');
      } else if (prefill?.manualReasonCode === 'IMMEDIATE_FOMC_ANNOUNCEMENT_REQUIRES_MANUAL_ENTRY') {
        expect(def.feedStatus).toBe('Manual Release Entry (Post-Effective NY Fed EFFR)');
      } else if (prefill?.manualReasonCode === 'REQUIRES_OFF_BROWSER_FRED_OR_FEDERAL_API') {
        expect(def.feedStatus).toBe('Manual Entry (Requires Off-Browser FRED/Federal API)');
      } else if (prefill?.manualReasonCode === 'ADP_MANUAL_RELEASE_ENTRY') {
        expect(def.feedStatus).toBe('Manual Entry (No Free Public API)');
      } else if (prefill?.manualReasonCode === 'ISM_UNSUPPORTED_PUBLIC_API') {
        expect(def.feedStatus).toBe('Manual Entry Only (Unsupported Public API)');
      }

      const firestorePayload = toComparableIndicatorPayload(def);
      expect('feedStatus' in firestorePayload).toBe(false);
    }
  });

  it('verifies usd-adp metadata findings while preserving manual-only safeguards and prefill classification', () => {
    const adpMapping = getOfficialSeriesMapping('usd-adp');
    expect(adpMapping).toMatchObject({
      indicatorId: 'usd-adp',
      code: 'ADP-EMP',
      primaryAgency: 'ADP Research',
      supportStatus: 'manual_verification',
      browserAutoPrefillSupported: false,
      requiresOffBrowserApiKey: false,
      fredSeriesId: 'ADPMNUSNERSA',
      fredCompanionSeriesId: null,
      alfredVintageSupported: false,
      blsSeriesId: null,
      beaTableName: null,
      beaLineNumber: null,
      unitScaleFactor: 1,
      officialReleaseUrl: 'https://adpemploymentreport.com',
      observationTransform: 'manual_release_entry',
      verificationStatus: 'verified',
    });

    const notes = adpMapping?.verificationNotes ?? '';
    expect(notes).toContain('Official ADP monthly private employment change verified');
    expect(notes).toContain('7 historical observations');
    expect(notes).toContain('seasonally adjusted monthly change in thousands of jobs');
    expect(notes).toContain('monthly prior-period revisions');
    expect(notes).toContain('annual February QCEW benchmark revisions');
    expect(notes).toContain('ADP/FRED licensing, API, and CORS limitations prevent approved automatic ingestion');
    expect(notes).toContain('ALFRED historical vintages exist for ADPMNUSNERSA, but are not enabled for automatic ingestion');

    const adpRegistry = USD_INDICATOR_REGISTRY.find((d) => d.id === 'usd-adp');
    expect(adpRegistry).toMatchObject({
      id: 'usd-adp',
      code: 'ADP-EMP',
      unitLabel: 'Thousands of Private Jobs (MoM)',
      cadence: 'Monthly',
      feedStatus: 'Manual Entry (No Free Public API)',
    });

    const support = classifyIndicatorPrefillSupport('usd-adp');
    expect(support).toMatchObject({
      indicatorId: 'usd-adp',
      code: 'ADP-EMP',
      adapterKind: 'manual_required',
      canAutoPrefill: false,
      requiresManualEntry: true,
      manualReasonCode: 'ADP_MANUAL_RELEASE_ENTRY',
      postEffectiveVerificationSource: null,
      officialReleaseUrl: 'https://adpemploymentreport.com',
    });
    expect(support?.rationale).not.toMatch(/pending verification/i);
    expect(support?.rationale).toContain('verified');
    expect(support?.rationale).toContain('licensing');
    expect(support?.rationale).toContain('API-key');
    expect(support?.rationale).toContain('CORS');

    const adapted = adaptManualRequiredIndicatorPrefill('usd-adp');
    expect(adapted).toMatchObject({
      status: 'manual_required',
      canUseAsPublishCandidate: false,
      indicatorId: 'usd-adp',
      actualValueCandidate: null,
      manualReasonCode: 'ADP_MANUAL_RELEASE_ENTRY',
      postEffectiveVerificationAvailable: false,
    });
    if (adapted.status === 'manual_required') {
      expect(adapted.reason).not.toMatch(/pending verification/i);
      expect(adapted.reason).toBe(support?.rationale);
    }
  });

  it('verifies usd-fomc metadata findings while preserving manual-only safeguards, target-rate mappings, and separate NY Fed T+1 verification', () => {
    const fomcMapping = getOfficialSeriesMapping('usd-fomc');
    expect(fomcMapping).toMatchObject({
      indicatorId: 'usd-fomc',
      code: 'FOMC-RATE',
      primaryAgency: 'Federal Reserve Board (FOMC)',
      supportStatus: 'manual_verification',
      browserAutoPrefillSupported: false,
      requiresOffBrowserApiKey: true,
      fredSeriesId: 'DFEDTARU',
      fredCompanionSeriesId: 'DFEDTARL',
      alfredVintageSupported: false,
      blsSeriesId: null,
      beaTableName: null,
      beaLineNumber: null,
      federalReserveUrl:
        'https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm',
      nyFedEffrApiUrl: `${NY_FED_MARKETS_API_BASE_URL}${NY_FED_EFFR_LAST_PATH_PREFIX}/1.json`,
      unitScaleFactor: 1,
      officialReleaseUrl:
        'https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm',
      observationTransform: 'target_range_bounds',
      verificationStatus: 'verified',
    });

    const notes = fomcMapping?.verificationNotes ?? '';
    expect(notes).toContain(
      'Nine historical FOMC decisions (2008-12-16 through 2026-12-09) were cross-checked against official Federal Reserve statements and implementation notes',
    );
    expect(notes).toContain(
      'upper target bound for target-range decisions and the single target rate before December 16, 2008',
    );
    expect(notes).toContain(
      'both lower and upper bounds must remain preserved in supporting evidence',
    );
    expect(notes).toContain(
      'announcement dates must be distinguished from effective dates',
    );
    expect(notes).toContain(
      'Immediate 14:00 ET and unscheduled FOMC decision capture remains manual because official Board sources lack browser CORS support and structured numeric target fields',
    );
    expect(notes).toContain(
      'NY Fed Markets Data API EFFR (nyFedEffrApiUrl) is only a T+1 post-effective verification aid, not a substitute for the immediate FOMC decision',
    );
    expect(notes).toContain(
      'NY Fed source attribution requirements must be preserved',
    );

    const fomcRegistry = USD_INDICATOR_REGISTRY.find(
      (d) => d.id === 'usd-fomc',
    );
    expect(fomcRegistry).toMatchObject({
      id: 'usd-fomc',
      code: 'FOMC-RATE',
      cadence: 'Scheduled Cycle',
      unitLabel: 'Upper Target Bound % (Range %)',
      typicalReleaseEt: '8 Scheduled Meetings/Yr, 14:00 ET',
      feedStatus: 'Manual Release Entry (Post-Effective NY Fed EFFR)',
    });

    const support = classifyIndicatorPrefillSupport('usd-fomc');
    expect(support).toMatchObject({
      indicatorId: 'usd-fomc',
      code: 'FOMC-RATE',
      adapterKind: 'manual_required',
      canAutoPrefill: false,
      requiresManualEntry: true,
      manualReasonCode: 'IMMEDIATE_FOMC_ANNOUNCEMENT_REQUIRES_MANUAL_ENTRY',
      postEffectiveVerificationSource: 'nyfed_effr_t_plus_1',
      officialReleaseUrl:
        'https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm',
    });

    const adapted = adaptManualRequiredIndicatorPrefill('usd-fomc');
    expect(adapted).toMatchObject({
      status: 'manual_required',
      canUseAsPublishCandidate: false,
      indicatorId: 'usd-fomc',
      actualValueCandidate: null,
      manualReasonCode: 'IMMEDIATE_FOMC_ANNOUNCEMENT_REQUIRES_MANUAL_ENTRY',
      postEffectiveVerificationAvailable: true,
    });
  });

  it('verifies usd-retail metadata findings while preserving immutable RSAFS mapping and manual-only safeguards', () => {
    const retailMapping = getOfficialSeriesMapping('usd-retail');
    expect(retailMapping).toMatchObject({
      indicatorId: 'usd-retail',
      code: 'RSAFS',
      primaryAgency: 'U.S. Census Bureau',
      supportStatus: 'off_browser_api_required',
      browserAutoPrefillSupported: false,
      requiresOffBrowserApiKey: true,
      fredSeriesId: 'RSAFS',
      fredCompanionSeriesId: null,
      alfredVintageSupported: true,
      blsSeriesId: null,
      beaTableName: null,
      beaLineNumber: null,
      federalReserveUrl: null,
      unitScaleFactor: 1,
      officialReleaseUrl: 'https://www.census.gov/retail/index.html',
      observationTransform: 'percent_change_from_index_or_level',
      verificationStatus: 'verified',
    });

    const notes = retailMapping?.verificationNotes ?? '';
    expect(notes).toContain(
      'US Census Bureau Advance Monthly Sales for Retail and Food Services (MARTS)',
    );
    expect(notes).toContain('category 44X72 (Retail and Food Services total)');
    expect(notes).toContain(
      'seasonally adjusted monthly sales in millions of USD',
    );
    expect(notes).toContain('stores derived MoM percentage change');
    expect(notes).toContain(
      'advance estimates followed by subsequent MRTS revisions',
    );
    expect(notes).toContain('annual benchmarking can revise historical levels');
    expect(notes).toContain(
      'Census EITS data queries require an API key, and static files lack browser CORS',
    );
    expect(notes).toContain(
      'FRED RSAFS is a cross-check, not an approved automatic ingestion source',
    );
    expect(notes).toContain('Manual entry remains the approved workflow');

    const retailRegistry = USD_INDICATOR_REGISTRY.find(
      (d) => d.id === 'usd-retail',
    );
    expect(retailRegistry).toMatchObject({
      id: 'usd-retail',
      code: 'RSAFS',
      cadence: 'Monthly',
      unitLabel: 'MoM % Change (from Millions USD SA Level)',
      typicalReleaseEt: 'Mid-Month, 08:30 ET',
      feedStatus: 'Manual Entry (Requires Off-Browser FRED/Federal API)',
    });

    const support = classifyIndicatorPrefillSupport('usd-retail');
    expect(support).toMatchObject({
      indicatorId: 'usd-retail',
      code: 'RSAFS',
      adapterKind: 'manual_required',
      canAutoPrefill: false,
      requiresManualEntry: true,
      manualReasonCode: 'REQUIRES_OFF_BROWSER_FRED_OR_FEDERAL_API',
      postEffectiveVerificationSource: null,
      officialReleaseUrl: 'https://www.census.gov/retail/index.html',
    });

    const adapted = adaptManualRequiredIndicatorPrefill('usd-retail');
    expect(adapted).toMatchObject({
      status: 'manual_required',
      canUseAsPublishCandidate: false,
      indicatorId: 'usd-retail',
      actualValueCandidate: null,
      manualReasonCode: 'REQUIRES_OFF_BROWSER_FRED_OR_FEDERAL_API',
      postEffectiveVerificationAvailable: false,
    });
  });

  it('corrects officialReleaseUrl for usd-ism-mfg and usd-ism-svc while preserving unsupported classifications and protected fields', () => {
    const expectedUrl =
      'https://www.ismworld.org/supply-management-news-and-reports/reports/ism-pmi-reports/';

    const expectedRegistryById = {
      'usd-ism-mfg': {
        code: 'ISM-MFG',
        typicalReleaseEt: 'First Business Day, 10:00 ET',
      },
      'usd-ism-svc': {
        code: 'ISM-SVC',
        typicalReleaseEt: 'Third Business Day, 10:00 ET',
      },
    } as const;

    for (const indicatorId of ['usd-ism-mfg', 'usd-ism-svc'] as const) {
      const mapping = getOfficialSeriesMapping(indicatorId);
      const expected = expectedRegistryById[indicatorId];

      expect(mapping).toMatchObject({
        indicatorId,
        code: expected.code,
        primaryAgency: 'Institute for Supply Management (ISM)',
        supportStatus: 'unsupported_api',
        browserAutoPrefillSupported: false,
        requiresOffBrowserApiKey: false,
        fredSeriesId: null,
        fredCompanionSeriesId: null,
        alfredVintageSupported: false,
        blsSeriesId: null,
        beaTableName: null,
        beaLineNumber: null,
        federalReserveUrl: null,
        unitScaleFactor: 1,
        officialReleaseUrl: expectedUrl,
        observationTransform: 'manual_release_entry',
        verificationStatus: 'unsupported',
      });

      const registryDef = USD_INDICATOR_REGISTRY.find(
        (d) => d.id === indicatorId,
      );
      expect(registryDef).toMatchObject({
        id: indicatorId,
        code: expected.code,
        cadence: 'Monthly',
        unitLabel: 'Diffusion Index (50 Neutral)',
        typicalReleaseEt: expected.typicalReleaseEt,
        feedStatus: 'Manual Entry Only (Unsupported Public API)',
      });

      const support = classifyIndicatorPrefillSupport(indicatorId);
      expect(support).toMatchObject({
        indicatorId,
        code: expected.code,
        adapterKind: 'manual_required',
        canAutoPrefill: false,
        requiresManualEntry: true,
        manualReasonCode: 'ISM_UNSUPPORTED_PUBLIC_API',
        postEffectiveVerificationSource: null,
        officialReleaseUrl: expectedUrl,
      });

      const adapted = adaptManualRequiredIndicatorPrefill(indicatorId);
      expect(adapted).toMatchObject({
        status: 'manual_required',
        canUseAsPublishCandidate: false,
        indicatorId,
        actualValueCandidate: null,
        manualReasonCode: 'ISM_UNSUPPORTED_PUBLIC_API',
        postEffectiveVerificationAvailable: false,
      });
    }
  });
});
