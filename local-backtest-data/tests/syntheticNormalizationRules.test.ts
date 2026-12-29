import { describe, expect, it } from 'vitest';
import { OFFICIAL_SERIES_BY_ID } from '../../src/config/officialSeriesMap';
import { USD_INDICATOR_REGISTRY } from '../../src/data/usdIndicatorRegistry';
import { buildCanonicalReleaseId } from '../../src/services/adminReleasePayloadBuilder';
import {
  classifyUsdMarketInstrument,
  importHistoricalBacktestJson,
  parseBacktestEasternWallClockTimestamp,
  parseBacktestUtcTimestamp,
} from '../../src/services/backtestDataLoader';
import { resolveUsdPairQuoteConvention } from '../../src/services/forecastScoringEngine';
import seriesMapping from '../config/series-mapping.json';
import syntheticSuite from '../fixtures/synthetic/synthetic-validation-cases.json';

interface SyntheticBar {
  barStartUtc: string;
  barEndUtc: string;
  open: number;
  close: number;
}

const SYNTHETIC_TAG = 'SYNTHETIC_TEST_FIXTURE_NOT_REAL_DATA';
const ISO_UTC_Z_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const ISO_LOCAL_NO_ZONE_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/;
const DEFAULT_EVAL_AS_OF_MS = Date.parse('2026-12-25T00:00:00Z');
const SYNTHETIC_SOURCE_URL = 'https://example.invalid/synthetic-test-only';

function parseStrictUtcMs(iso: string): number | null {
  if (!ISO_UTC_Z_PATTERN.test(iso)) return null;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  // Reject calendar rollovers such as 2024-13-45 or 2024-02-30
  return new Date(ms).toISOString().replace('.000Z', 'Z') === iso ? ms : null;
}

/**
 * HistData timestamps are fixed EST (UTC-5) with NO DST year-round.
 * Strictly rejects malformed or calendar-rollover dates (e.g., 2024-02-30).
 * Always adds exactly +5 hours to convert to UTC.
 */
function convertHistDataFixedEstToUtc(localIsoNoZone: string): string {
  if (!ISO_LOCAL_NO_ZONE_PATTERN.test(localIsoNoZone)) {
    throw new Error(`Invalid synthetic HistData timestamp format: ${localIsoNoZone}`);
  }
  const strictMs = parseStrictUtcMs(`${localIsoNoZone}Z`);
  if (strictMs === null) {
    throw new Error(`Invalid synthetic HistData calendar date/time: ${localIsoNoZone}`);
  }
  const adjustedMs = strictMs + 5 * 60 * 60 * 1000;
  return new Date(adjustedMs).toISOString().replace('.000Z', 'Z');
}

/**
 * Resolves an America/New_York wall clock string via Intl offset probing.
 * Returns { status: 'valid', utc } | { status: 'nonexistent' } | { status: 'ambiguous', candidates }.
 */
function resolveNewYorkLocalToUtc(
  localIsoNoZone: string,
):
  | { status: 'valid'; utc: string }
  | { status: 'nonexistent' }
  | { status: 'ambiguous'; candidates: string[] } {
  const [datePart, timePart] = localIsoNoZone.split('T');
  const [year, month, day] = datePart.split('-').map(Number);
  const [hour, minute, second] = timePart.split(':').map(Number);

  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });

  const wallMsAsUtc = Date.UTC(year, month - 1, day, hour, minute, second);
  const matches = new Set<string>();

  for (const offsetHours of [5, 4]) {
    const candidateMs = wallMsAsUtc + offsetHours * 60 * 60 * 1000;
    const parts = Object.fromEntries(
      formatter.formatToParts(new Date(candidateMs)).map((p) => [p.type, p.value]),
    );
    const formatted = `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}`;
    if (formatted === localIsoNoZone) {
      matches.add(new Date(candidateMs).toISOString().replace('.000Z', 'Z'));
    }
  }

  const list = Array.from(matches).sort();
  if (list.length === 0) return { status: 'nonexistent' };
  if (list.length > 1) return { status: 'ambiguous', candidates: list };
  return { status: 'valid', utc: list[0] };
}

/**
 * Selects P_pre (last completed bar close with barEndUtc <= anchor T and barStartUtc < T
 * within stalenessToleranceMinutes) and separately captures P_rel (open of bar starting at T).
 */
function resolveAnchorPrices(
  bars: readonly SyntheticBar[],
  anchorUtc: string,
  stalenessToleranceMinutes: number,
): { priceAtRelease_P_pre: number | null; sidecarReleaseTimePrice_P_rel: number | null } {
  const anchorMs = parseStrictUtcMs(anchorUtc);
  if (anchorMs === null) {
    return { priceAtRelease_P_pre: null, sidecarReleaseTimePrice_P_rel: null };
  }

  const maxLagMs = stalenessToleranceMinutes * 60 * 1000;
  const completedBefore = bars
    .map((b) => ({
      bar: b,
      startMs: parseStrictUtcMs(b.barStartUtc),
      endMs: parseStrictUtcMs(b.barEndUtc),
    }))
    .filter(
      (item): item is { bar: SyntheticBar; startMs: number; endMs: number } =>
        item.startMs !== null &&
        item.endMs !== null &&
        item.startMs < anchorMs &&
        item.endMs <= anchorMs &&
        anchorMs - item.endMs <= maxLagMs,
    )
    .sort((a, b) => b.endMs - a.endMs);

  const releaseBar = bars.find((b) => parseStrictUtcMs(b.barStartUtc) === anchorMs);

  return {
    priceAtRelease_P_pre: completedBefore[0]?.bar.close ?? null,
    sidecarReleaseTimePrice_P_rel: releaseBar?.open ?? null,
  };
}

/**
 * Resolves completed post-event horizon bar closes strictly without interpolation.
 * Returns null for any horizon whose target completed bar is missing.
 */
function resolvePostEventHorizonPrices(
  bars: readonly SyntheticBar[],
  anchorUtc: string,
): {
  priceAt15m: number | null;
  priceAt30m: number | null;
  priceAt1h: number | null;
  priceAt4h: number | null;
} {
  const anchorMs = parseStrictUtcMs(anchorUtc);
  if (anchorMs === null) {
    return { priceAt15m: null, priceAt30m: null, priceAt1h: null, priceAt4h: null };
  }
  const byEndMs = new Map<number, number>();
  for (const bar of bars) {
    const endMs = parseStrictUtcMs(bar.barEndUtc);
    if (endMs !== null) byEndMs.set(endMs, bar.close);
  }
  return {
    priceAt15m: byEndMs.get(anchorMs + 15 * 60 * 1000) ?? null,
    priceAt30m: byEndMs.get(anchorMs + 30 * 60 * 1000) ?? null,
    priceAt1h: byEndMs.get(anchorMs + 60 * 60 * 1000) ?? null,
    priceAt4h: byEndMs.get(anchorMs + 240 * 60 * 1000) ?? null,
  };
}

function buildSyntheticReleaseJson(overrides: Record<string, unknown> = {}) {
  return {
    releaseId: 'usd-nfp__2024-01',
    indicatorId: 'usd-nfp',
    indicatorCode: 'NFP',
    referencePeriod: '2024-01',
    scheduledReleaseUtc: '2024-02-02T13:30:00Z',
    sourcePublishedUtc: '2024-02-02T13:30:00Z',
    actualValue: 100,
    previousPeriodValue: 90,
    consensusValue: null,
    unitLabel: 'Thousands of Jobs (MoM)',
    releaseStatus: 'released',
    sourceUrl: SYNTHETIC_SOURCE_URL,
    revision: {
      revisionNumber: 0,
      vintageStatus: 'first_release',
      revisedFromValue: null,
      sourcePublishedUtc: '2024-02-02T13:30:00Z',
      sourceName: 'SYNTHETIC_TEST_SOURCE',
      sourceUrl: SYNTHETIC_SOURCE_URL,
    },
    ...overrides,
  };
}

function buildSyntheticBundle(params: {
  datasetId?: string;
  releases?: Record<string, unknown>[];
  forecasts?: Record<string, unknown>[];
  marketSnapshots?: Record<string, unknown>[];
}) {
  return JSON.stringify({
    datasetId: params.datasetId ?? 'synthetic_stage4_test',
    schemaVersion: '1.0',
    releases: params.releases ?? [buildSyntheticReleaseJson()],
    forecasts: params.forecasts ?? [],
    marketSnapshots: params.marketSnapshots ?? [],
  });
}

function findCase(caseId: string) {
  const found = syntheticSuite.cases.find((c) => c.caseId === caseId);
  if (!found) {
    throw new Error(`Missing synthetic test case: ${caseId}`);
  }
  return found;
}

describe('Local Historical Data Pipeline Scaffold — Synthetic Validation Suite', () => {
  it('labels the suite and every fixture case explicitly as synthetic non-real data', () => {
    expect(syntheticSuite.dataClassification).toBe(SYNTHETIC_TAG);
    expect(syntheticSuite.cases.length).toBeGreaterThanOrEqual(12);
    for (const c of syntheticSuite.cases) {
      expect(c.dataClassification).toBe(SYNTHETIC_TAG);
    }
    expect(seriesMapping.containsRealObservations).toBe(false);
  });

  it('aligns ALL fields of series-mapping.json with USD_INDICATOR_REGISTRY, OFFICIAL_SERIES_BY_ID, and FX conventions', () => {
    const registryById = new Map(USD_INDICATOR_REGISTRY.map((ind) => [ind.id, ind]));
    const allMapped = [
      ...seriesMapping.batches.batch_1.indicators,
      ...seriesMapping.batches.batch_2.indicators,
      ...seriesMapping.batches.batch_3.indicators,
    ];

    expect(allMapped.length).toBe(15);

    for (const mapped of allMapped) {
      const reg = registryById.get(mapped.indicatorId);
      const off = OFFICIAL_SERIES_BY_ID[mapped.indicatorId];
      expect(reg, `Unknown indicatorId: ${mapped.indicatorId}`).toBeDefined();
      expect(off, `Missing official mapping: ${mapped.indicatorId}`).toBeDefined();

      expect(mapped.code).toBe(reg?.code);
      expect(mapped.primaryAgency).toBe(off?.primaryAgency);
      expect(mapped.cadence).toBe(reg?.cadence);
      expect(mapped.unitLabel).toBe(reg?.unitLabel);
      expect(mapped.fredSeriesId).toBe(off?.fredSeriesId);
      expect(mapped.fredCompanionSeriesId).toBe(off?.fredCompanionSeriesId);
      expect(mapped.alfredVintageSupported).toBe(off?.alfredVintageSupported);
      expect(mapped.observationTransform).toBe(off?.observationTransform);

      if ('blsSeriesId' in mapped) {
        expect(mapped.blsSeriesId).toBe(off?.blsSeriesId);
      }
      if ('beaTableName' in mapped) {
        expect(mapped.beaTableName).toBe(off?.beaTableName);
        expect(mapped.beaLineNumber).toBe(off?.beaLineNumber);
        expect(mapped.beaPrimarySeriesCode).toBe(off?.beaPrimarySeriesCode);
        expect(mapped.beaCompanionTableName).toBe(off?.beaCompanionTableName);
        expect(mapped.beaCompanionSeriesCode).toBe(off?.beaCompanionSeriesCode);
      }
    }

    // ADP modern series kept explicitly separate from discontinued legacy NPPTTL
    const adp = seriesMapping.batches.batch_3.indicators.find(
      (i) => i.indicatorId === 'usd-adp',
    );
    expect(adp?.fredSeriesId).toBe('ADPMNUSNERSA');
    expect(adp?.legacyDiscontinuedSeriesId).toBe('NPPTTL');
    expect(adp?.alfredVintageSupported).toBe(false);

    // ISM indicators remain manual local research only with null FRED series IDs
    const ism = seriesMapping.batches.batch_3.indicators.filter((i) =>
      i.indicatorId.startsWith('usd-ism-'),
    );
    expect(ism).toHaveLength(2);
    for (const entry of ism) {
      expect(entry.fredSeriesId).toBeNull();
      expect(entry.ingestionMode).toBe('manual_local_research_only');
    }

    // Verify Batch 1 FX instruments against real canonical quote convention registry
    const fxInstruments = seriesMapping.batches.batch_1.marketInstruments;
    expect(fxInstruments.map((m) => m.symbol)).toEqual(['EURUSD', 'USDJPY']);
    for (const inst of fxInstruments) {
      expect(classifyUsdMarketInstrument(inst.symbol).ok).toBe(true);
      expect(inst.quoteConvention).toBe(resolveUsdPairQuoteConvention(inst.symbol));
      expect(inst.localOnlyMustNotCommit).toBe(true);
    }
  });

  it('SYNTH-01: validates canonical indicator mapping and release ID construction', () => {
    const c = findCase('SYNTH-01');
    const reg = USD_INDICATOR_REGISTRY.find((r) => r.id === c.input.indicatorId);
    expect(reg).toBeDefined();
    expect(reg?.code).toBe(c.input.indicatorCode);
    expect(reg?.unitLabel).toBe(c.input.unitLabel);

    const releaseIdRes = buildCanonicalReleaseId(
      c.input.indicatorId!,
      c.input.referencePeriod!,
    );
    expect(releaseIdRes.ok).toBe(true);
    if (releaseIdRes.ok) {
      expect(releaseIdRes.data).toBe(c.input.releaseId);
    }
    expect(OFFICIAL_SERIES_BY_ID[c.input.indicatorId!]?.fredSeriesId).toBe(
      c.input.fredSeriesId,
    );
  });

  it('SYNTH-02: validates first-release vintage through real importHistoricalBacktestJson', () => {
    const c = findCase('SYNTH-02');
    const res = importHistoricalBacktestJson(
      buildSyntheticBundle({
        releases: [
          buildSyntheticReleaseJson({
            releaseId: c.input.releaseId,
            indicatorId: c.input.indicatorId,
            referencePeriod: c.input.referencePeriod,
            releaseStatus: c.input.releaseStatus,
            actualValue: c.input.actualValue,
            previousPeriodValue: c.input.previousPeriodValue,
            revision: {
              ...c.input.revision,
              sourcePublishedUtc: '2024-02-02T13:30:00Z',
              sourceUrl: SYNTHETIC_SOURCE_URL,
            },
          }),
        ],
      }),
      {
        evaluationAsOfUtcMs: DEFAULT_EVAL_AS_OF_MS,
        mode: 'strict',
        requireSourcePublishedUtc: true,
        strictUnitLabelCheck: true,
      },
    );

    expect(res.ok).toBe(true);
    expect(res.dataset?.releases).toHaveLength(1);
    const rel = res.dataset!.releases[0];
    expect(rel.actualValue).toBe(100);
    expect(rel.revision.revisionNumber).toBe(0);
    expect(rel.revision.vintageStatus).toBe('first_release');
    expect(rel.revision.revisedFromValue).toBeNull();
  });

  it('SYNTH-03: preserves rev 0 & rev 1 separately and rejects rev 0 marked revised via real importer', () => {
    const c = findCase('SYNTH-03');
    const rev0 = buildSyntheticReleaseJson({
      releaseId: c.input.firstRelease!.releaseId,
      actualValue: c.input.firstRelease!.actualValue,
      revision: {
        revisionNumber: c.input.firstRelease!.revisionNumber,
        vintageStatus: c.input.firstRelease!.vintageStatus,
        revisedFromValue: c.input.firstRelease!.revisedFromValue,
        sourcePublishedUtc: '2024-02-02T13:30:00Z',
        sourceName: 'SYNTHETIC_TEST_SOURCE',
        sourceUrl: SYNTHETIC_SOURCE_URL,
      },
    });
    const rev1 = buildSyntheticReleaseJson({
      releaseId: c.input.revisedRelease!.releaseId,
      releaseStatus: c.input.revisedRelease!.releaseStatus,
      actualValue: c.input.revisedRelease!.actualValue,
      previousPeriodValue: c.input.revisedRelease!.previousPeriodValue,
      sourcePublishedUtc: '2024-03-08T13:30:00Z',
      revision: {
        ...c.input.revisedRelease!.revision,
        sourcePublishedUtc: '2024-03-08T13:30:00Z',
        sourceUrl: SYNTHETIC_SOURCE_URL,
      },
    });

    const validRes = importHistoricalBacktestJson(
      buildSyntheticBundle({ releases: [rev0, rev1] }),
      {
        evaluationAsOfUtcMs: DEFAULT_EVAL_AS_OF_MS,
        mode: 'strict',
        requireSourcePublishedUtc: true,
        strictUnitLabelCheck: true,
      },
    );
    expect(validRes.ok).toBe(true);
    expect(validRes.dataset?.releases).toHaveLength(2);
    const outRev0 = validRes.dataset!.releases.find((r) => r.revision.revisionNumber === 0);
    const outRev1 = validRes.dataset!.releases.find((r) => r.revision.revisionNumber === 1);
    expect(outRev0?.actualValue).toBe(100);
    expect(outRev0?.revision.vintageStatus).toBe('first_release');
    expect(outRev1?.actualValue).toBe(112);
    expect(outRev1?.revision.vintageStatus).toBe('revised');
    expect(outRev1?.revision.revisedFromValue).toBe(100);

    // Real importer MUST reject rev 0 labelled "revised"
    const invalidRes = importHistoricalBacktestJson(
      buildSyntheticBundle({
        releases: [
          buildSyntheticReleaseJson({
            revision: {
              revisionNumber: c.input.invalidRev0MarkedRevised!.revisionNumber,
              vintageStatus: c.input.invalidRev0MarkedRevised!.vintageStatus,
              revisedFromValue: null,
              sourcePublishedUtc: '2024-02-02T13:30:00Z',
              sourceName: 'SYNTHETIC_TEST_SOURCE',
              sourceUrl: SYNTHETIC_SOURCE_URL,
            },
          }),
        ],
      }),
      { evaluationAsOfUtcMs: DEFAULT_EVAL_AS_OF_MS, mode: 'strict' },
    );
    expect(invalidRes.ok).toBe(false);
    expect(invalidRes.report.errors.entries.map((e) => e.code)).toContain(
      'INVALID_VINTAGE_CONSISTENCY',
    );
  });

  it('SYNTH-04: keeps missing consensus null through real importer without substituting SPF', () => {
    const c = findCase('SYNTH-04');
    const reg = USD_INDICATOR_REGISTRY.find((r) => r.id === c.input.indicatorId)!;
    const res = importHistoricalBacktestJson(
      buildSyntheticBundle({
        releases: [
          buildSyntheticReleaseJson({
            releaseId: c.input.releaseId,
            indicatorId: c.input.indicatorId,
            indicatorCode: reg.code,
            unitLabel: reg.unitLabel,
            actualValue: c.input.actualValue,
            previousPeriodValue: c.input.previousPeriodValue,
            consensusValue: c.input.consensusValue,
          }),
        ],
      }),
      {
        evaluationAsOfUtcMs: DEFAULT_EVAL_AS_OF_MS,
        mode: 'strict',
        requireSourcePublishedUtc: true,
        strictUnitLabelCheck: true,
      },
    );

    expect(res.ok).toBe(true);
    expect(res.dataset?.releases[0].consensusValue).toBeNull();
    expect(res.dataset?.releases[0].consensusValue).not.toBe(
      c.input.quarterlySpfMedianCandidate,
    );
  });

  it('SYNTH-05: rejects malformed, strict-missing, and conflicting publication timestamps via real importer', () => {
    const c = findCase('SYNTH-05');

    // 1. Malformed timestamp rejected by real parseBacktestUtcTimestamp
    const badTsRes = parseBacktestUtcTimestamp(c.input.malformedTimestamp);
    expect(badTsRes.ok).toBe(false);

    // 2. Missing sourcePublishedUtc rejected under strict requireSourcePublishedUtc: true
    const missing = c.input.missingSourcePublished!;
    const strictMissingRes = importHistoricalBacktestJson(
      buildSyntheticBundle({
        releases: [
          buildSyntheticReleaseJson({
            releaseStatus: missing.releaseStatus,
            scheduledReleaseUtc: missing.scheduledReleaseUtc,
            sourcePublishedUtc: missing.sourcePublishedUtc,
            revision: {
              revisionNumber: 0,
              vintageStatus: 'first_release',
              revisedFromValue: null,
              sourcePublishedUtc: null,
              sourceName: 'SYNTHETIC_TEST_SOURCE',
              sourceUrl: SYNTHETIC_SOURCE_URL,
            },
          }),
        ],
      }),
      {
        evaluationAsOfUtcMs: DEFAULT_EVAL_AS_OF_MS,
        mode: 'strict',
        requireSourcePublishedUtc: true,
      },
    );
    expect(strictMissingRes.ok).toBe(false);
    expect(strictMissingRes.report.errors.entries.map((e) => e.code)).toContain(
      'MISSING_SOURCE_PUBLISHED_TIMESTAMP',
    );

    // 3. Explicit opt-in fallback emits SCHEDULED_ANCHOR_FALLBACK_USED and leaves sourcePublishedUtcMs null
    const fallbackRes = importHistoricalBacktestJson(
      buildSyntheticBundle({
        releases: [
          buildSyntheticReleaseJson({
            releaseStatus: missing.releaseStatus,
            scheduledReleaseUtc: missing.scheduledReleaseUtc,
            sourcePublishedUtc: missing.sourcePublishedUtc,
            revision: {
              revisionNumber: 0,
              vintageStatus: 'first_release',
              revisedFromValue: null,
              sourcePublishedUtc: null,
              sourceName: 'SYNTHETIC_TEST_SOURCE',
              sourceUrl: SYNTHETIC_SOURCE_URL,
            },
          }),
        ],
      }),
      {
        evaluationAsOfUtcMs: DEFAULT_EVAL_AS_OF_MS,
        mode: 'strict',
        requireSourcePublishedUtc: false,
      },
    );
    expect(fallbackRes.ok).toBe(true);
    expect(fallbackRes.dataset?.releases[0].sourcePublishedUtcMs).toBeNull();
    expect(fallbackRes.report.warnings.entries.map((w) => w.code)).toContain(
      'SCHEDULED_ANCHOR_FALLBACK_USED',
    );

    // 4. Conflicting release vs. revision publication timestamps rejected by real importer
    const conflict = c.input.conflictingRevisionTimestamp!;
    const conflictRes = importHistoricalBacktestJson(
      buildSyntheticBundle({
        releases: [
          buildSyntheticReleaseJson({
            sourcePublishedUtc: conflict.sourcePublishedUtc,
            revision: {
              revisionNumber: 0,
              vintageStatus: 'first_release',
              revisedFromValue: null,
              sourcePublishedUtc: conflict.revisionSourcePublishedUtc,
              sourceName: 'SYNTHETIC_TEST_SOURCE',
              sourceUrl: SYNTHETIC_SOURCE_URL,
            },
          }),
        ],
      }),
      { evaluationAsOfUtcMs: DEFAULT_EVAL_AS_OF_MS, mode: 'strict' },
    );
    expect(conflictRes.ok).toBe(false);
    expect(conflictRes.report.errors.entries.map((e) => e.code)).toContain(
      'CONFLICTING_RELEASE_TIMESTAMPS',
    );
  });

  it('SYNTH-06: resolves EST/EDT, verifies exact ambiguous fall-back UTC candidates, and checks real Eastern parser', () => {
    const c = findCase('SYNTH-06');
    const winter = resolveNewYorkLocalToUtc(c.input.winterEst!.localDateTime);
    const summer = resolveNewYorkLocalToUtc(c.input.summerEdt!.localDateTime);
    const springGap = resolveNewYorkLocalToUtc(
      c.input.nonExistentSpringForwardWallTime!.localDateTime,
    );
    const fallBack = resolveNewYorkLocalToUtc(
      c.input.ambiguousFallBackWallTime!.localDateTime,
    );

    expect(winter).toEqual({ status: 'valid', utc: c.input.winterEst!.expectedUtc });
    expect(summer).toEqual({ status: 'valid', utc: c.input.summerEdt!.expectedUtc });
    expect(springGap.status).toBe('nonexistent');
    expect(fallBack).toEqual({
      status: 'ambiguous',
      candidates: c.input.ambiguousFallBackWallTime!.expectedCandidates,
    });

    // Cross-check with real importer Eastern wall-clock helper (reject policy)
    expect(
      parseBacktestEasternWallClockTimestamp(c.input.winterEst!.localDateTime, {
        disambiguation: 'reject',
      }),
    ).toMatchObject({
      ok: true,
      utcMs: Date.parse(c.input.winterEst!.expectedUtc),
    });
    expect(
      parseBacktestEasternWallClockTimestamp(c.input.summerEdt!.localDateTime, {
        disambiguation: 'reject',
      }),
    ).toMatchObject({
      ok: true,
      utcMs: Date.parse(c.input.summerEdt!.expectedUtc),
    });
    expect(
      parseBacktestEasternWallClockTimestamp(
        c.input.nonExistentSpringForwardWallTime!.localDateTime,
        { disambiguation: 'reject' },
      ).ok,
    ).toBe(false);
    expect(
      parseBacktestEasternWallClockTimestamp(
        c.input.ambiguousFallBackWallTime!.localDateTime,
        { disambiguation: 'reject' },
      ).ok,
    ).toBe(false);
  });

  it('SYNTH-07: preserves Dukascopy UTC-Z timestamps and rejects non-Z offset strings under strict UTC-Z rule', () => {
    const c = findCase('SYNTH-07');
    expect(parseStrictUtcMs(c.input.winterRawUtc!)).toBe(
      parseStrictUtcMs(c.input.expectedWinterUtc!),
    );
    expect(parseStrictUtcMs(c.input.summerRawUtc!)).toBe(
      parseStrictUtcMs(c.input.expectedSummerUtc!),
    );
    expect(parseBacktestUtcTimestamp(c.input.winterRawUtc).ok).toBe(true);
    expect(parseBacktestUtcTimestamp(c.input.summerRawUtc).ok).toBe(true);

    // Strict UTC-Z validator rejects non-Z offset formats
    expect(parseStrictUtcMs(c.input.nonUtcOffsetRaw!)).toBeNull();
  });

  it('SYNTH-08: converts HistData fixed EST (+5h, no DST) and rejects invalid calendar rollover dates', () => {
    const c = findCase('SYNTH-08');
    expect(convertHistDataFixedEstToUtc(c.input.winterBarEst!)).toBe(
      c.input.expectedWinterUtc,
    );
    const summerUtc = convertHistDataFixedEstToUtc(c.input.summerBarEst!);
    expect(summerUtc).toBe(c.input.expectedSummerUtc);
    expect(summerUtc).not.toBe(c.input.wrongDstShiftedSummerUtc);

    // Invalid calendar rollover date (Feb 30) must throw rather than roll to March 1
    expect(() => convertHistDataFixedEstToUtc(c.input.invalidRolloverBarEst!)).toThrow();
  });

  it('SYNTH-09: maps P_pre (strictly before T), isolates P_rel, and rejects stale bars', () => {
    const c = findCase('SYNTH-09');
    const resolved = resolveAnchorPrices(
      c.input.bars as SyntheticBar[],
      c.input.anchorTimestampUtc!,
      c.input.stalenessToleranceMinutes!,
    );
    expect(resolved.priceAtRelease_P_pre).toBe(c.input.expectedPriceAtRelease_P_pre);
    expect(resolved.sidecarReleaseTimePrice_P_rel).toBe(
      c.input.expectedSidecarReleaseTimePrice_P_rel,
    );
    expect(resolved.priceAtRelease_P_pre).not.toBe(
      c.input.prohibitedAsPreReleasePrice,
    );

    // Stale bar (10m lag > 5m tolerance) must return null
    const staleResolved = resolveAnchorPrices(
      c.input.staleBars as SyntheticBar[],
      c.input.anchorTimestampUtc!,
      c.input.stalenessToleranceMinutes!,
    );
    expect(staleResolved.priceAtRelease_P_pre).toBeNull();
    expect(staleResolved.sidecarReleaseTimePrice_P_rel).toBeNull();
  });

  it('SYNTH-10: resolves completed horizon bars with null for missing T+1h and accepts null via real importer', () => {
    const c = findCase('SYNTH-10');
    const anchor = c.input.anchorTimestampUtc!;
    // Synthetic bars intentionally omit the bar ending at T+1h (14:30:00Z)
    const bars: SyntheticBar[] = [
      { barStartUtc: '2024-02-02T13:44:00Z', barEndUtc: '2024-02-02T13:45:00Z', open: 1.0815, close: 1.0812 },
      { barStartUtc: '2024-02-02T13:59:00Z', barEndUtc: '2024-02-02T14:00:00Z', open: 1.0804, close: 1.0801 },
      { barStartUtc: '2024-02-02T17:29:00Z', barEndUtc: '2024-02-02T17:30:00Z', open: 1.0790, close: 1.0788 },
    ];
    const resolved = resolvePostEventHorizonPrices(bars, anchor);
    expect(resolved).toEqual(c.input.horizonPrices);
    expect(resolved.priceAt1h).toBeNull();

    // Real importer accepts snapshot carrying null priceAt1h without interpolating
    const importRes = importHistoricalBacktestJson(
      buildSyntheticBundle({
        marketSnapshots: [
          {
            snapshotId: 'snap_synth_10_eurusd',
            releaseId: 'usd-nfp__2024-01',
            indicatorId: 'usd-nfp',
            pairSymbol: 'EURUSD',
            releaseTimestampUtc: anchor,
            collectedAtUtc: '2026-12-20T18:00:00Z',
            sourceName: 'SYNTHETIC_TEST_SOURCE',
            sourceUrl: SYNTHETIC_SOURCE_URL,
            priceAtRelease: c.input.priceAtRelease,
            ...resolved,
          },
        ],
      }),
      { evaluationAsOfUtcMs: DEFAULT_EVAL_AS_OF_MS, mode: 'strict' },
    );
    expect(importRes.ok).toBe(true);
    expect(importRes.dataset?.marketSnapshots[0].priceAt1h).toBeNull();
  });

  it('SYNTH-11: enforces collectedAtUtc window against release time and evaluation clock via real importer', () => {
    const c = findCase('SYNTH-11');
    const rel = c.input.releaseTimestampUtc!;
    const runSnapshot = (collectedAtUtc: string | null, evalIso: string) =>
      importHistoricalBacktestJson(
        buildSyntheticBundle({
          marketSnapshots: [
            {
              snapshotId: 'snap_synth_11_eurusd',
              releaseId: 'usd-nfp__2024-01',
              indicatorId: 'usd-nfp',
              pairSymbol: 'EURUSD',
              releaseTimestampUtc: rel,
              collectedAtUtc,
              sourceName: 'SYNTHETIC_TEST_SOURCE',
              sourceUrl: SYNTHETIC_SOURCE_URL,
              priceAtRelease: 1.0875,
              priceAt15m: 1.0812,
              priceAt30m: 1.0801,
              priceAt1h: 1.0794,
              priceAt4h: 1.0788,
            },
          ],
        }),
        { evaluationAsOfUtcMs: Date.parse(evalIso), mode: 'strict' },
      );

    // 1. Valid post-event download accepted
    const validRes = runSnapshot(
      c.input.validPostEventDownload!.collectedAtUtc,
      c.input.validPostEventDownload!.evaluationAsOfUtc,
    );
    expect(validRes.ok).toBe(true);

    // 2. Collected before release rejected
    const earlyRes = runSnapshot(
      c.input.invalidBeforeRelease!.collectedAtUtc,
      c.input.invalidBeforeRelease!.evaluationAsOfUtc,
    );
    expect(earlyRes.ok).toBe(false);
    expect(earlyRes.report.errors.entries.map((e) => e.code)).toContain(
      'COLLECTED_BEFORE_RELEASE',
    );

    // 3. Post-event download exceeds historical counterfactual evaluation clock
    const futureRes = runSnapshot(
      c.input.counterfactualReplayAfterEvalClock!.collectedAtUtc,
      c.input.counterfactualReplayAfterEvalClock!.evaluationAsOfUtc,
    );
    expect(futureRes.ok).toBe(false);
    expect(futureRes.report.errors.entries.map((e) => e.code)).toContain(
      'FUTURE_SNAPSHOT_AFTER_EVALUATION',
    );

    // 4. Omitting collectedAtUtc (null) allows counterfactual replay
    const replayRes = runSnapshot(
      null,
      c.input.counterfactualReplayAfterEvalClock!.evaluationAsOfUtc,
    );
    expect(replayRes.ok).toBe(true);
    expect(replayRes.dataset?.marketSnapshots[0].collectedAtUtcMs).toBeNull();
  });

  it('SYNTH-12: accepts canonical symbols and rejects XAUUSD and unsupported proxy tickers', () => {
    const c = findCase('SYNTH-12');
    for (const sym of c.input.mustAccept!) {
      expect(classifyUsdMarketInstrument(sym).ok, `Expected accept: ${sym}`).toBe(true);
    }
    for (const sym of c.input.mustReject!) {
      const res = classifyUsdMarketInstrument(sym);
      expect(res.ok, `Expected reject: ${sym}`).toBe(false);
      if (!res.ok) {
        expect(res.code).toBe('INVALID_PAIR_SYMBOL');
      }
    }
  });
});
