import { describe, expect, it } from 'vitest';
import {
  normalizeAlfredVintages,
  parseAlfredVintageCsv,
  toCanonicalReferencePeriod,
} from '../scripts/lib/alfredNormalizer';
import {
  buildRandomWalkBaselines,
  buildSchemaV1Bundle,
} from '../scripts/lib/bundleBuilder';
import {
  convertHistDataFixedEstToUtc,
  normalizeFxMarketSnapshots,
  normalizeRawFxBars,
  parseStrictUtcZ,
} from '../scripts/lib/fxBarNormalizer';
import {
  matchReleaseTimestamps,
  resolveScheduledReleaseUtcMs,
} from '../scripts/lib/releaseTimestampMatcher';
import type {
  ForecastDraft,
  NormalizedFxBar,
  OperatorConfirmedDownloadTimestamp,
  RawFxBar,
  RawSourceFileMetadata,
  ReleaseScheduleRow,
} from '../scripts/lib/types';
import { validateBundle } from '../scripts/lib/validator';
import { runHistoricalBacktest } from '../../src/services/backtestEngine';
import { BACKTEST_CSV_REQUIRED_COLUMNS } from '../../src/types/backtestImport';

/**
 * Phase 5 -> Stage 4 -> Step 4.3
 * Dedicated synthetic end-to-end test suite for the six pure ES2022 modules
 * in `local-backtest-data/scripts/lib/`.
 *
 * Strictly synthetic fixtures only. Zero real downloads, zero network calls,
 * zero Firestore/Firebase, zero modifications to Step 4.2 modules or `src/`.
 * Explicitly exercises and documents audit findings F1-F7.
 */

const EVAL_AS_OF_ISO = '2024-08-01T00:00:00Z';
const EVAL_AS_OF_MS = Date.parse(EVAL_AS_OF_ISO);
const CREATED_AT_ISO = '2024-08-01T00:00:00Z';

const BLS_EMP_URL = 'https://www.bls.gov/news.release/empsit.nr0.htm';
const DUKASCOPY_URL = 'https://www.dukascopy.com/swiss/english/marketwatch/historical/';
const HISTDATA_URL = 'https://www.histdata.com/download-free-forex-data/';

function makeConfirmedDownload(
  confirmedUtc = '2024-07-15T12:00:00Z',
  fileMtimeEvidenceUtc: string | null = '2024-07-15T12:00:05Z',
): OperatorConfirmedDownloadTimestamp {
  return {
    confirmedUtc,
    confirmedByOperator: true,
    fileMtimeEvidenceUtc,
  };
}

function makeRawMeta(
  overrides: Partial<RawSourceFileMetadata> = {},
): RawSourceFileMetadata {
  return {
    relativePath: 'raw/fx/dukascopy_eurusd_synthetic.csv',
    sourceProvider: 'Dukascopy',
    archiveDownload: makeConfirmedDownload(),
    rawTimezone: 'UTC',
    dstApplied: false,
    sha256: 'synthetic-sha256-placeholder',
    licensingNote: 'Synthetic local test fixture only.',
    ...overrides,
  };
}

function buildDukascopyWindowBars(
  anchorIso: string,
  preClose = 1.0942,
  relOpen = 1.0943,
  h15Close = 1.0965,
  h30Close = 1.097,
  h1Close = 1.0981,
  h4Close = 1.0994,
): RawFxBar[] {
  const anchorMs = Date.parse(anchorIso);
  const iso = (offsetMin: number) =>
    new Date(anchorMs + offsetMin * 60_000).toISOString().replace('.000Z', 'Z');
  return [
    { barStartRaw: iso(-1), barEndRaw: iso(0), open: preClose - 0.0002, close: preClose },
    { barStartRaw: iso(0), barEndRaw: iso(1), open: relOpen, close: relOpen + 0.0005 },
    { barStartRaw: iso(14), barEndRaw: iso(15), open: h15Close - 0.0003, close: h15Close },
    { barStartRaw: iso(29), barEndRaw: iso(30), open: h30Close - 0.0002, close: h30Close },
    { barStartRaw: iso(59), barEndRaw: iso(60), open: h1Close - 0.0001, close: h1Close },
    { barStartRaw: iso(239), barEndRaw: iso(240), open: h4Close - 0.0002, close: h4Close },
  ];
}

function buildSyntheticNfpE2E(options?: {
  allowScheduledAnchorFallback?: boolean;
  omitCollectedAtForReplay?: boolean;
  evaluationAsOfUtcMs?: number;
  evaluationAsOfUtc?: string;
  includeForecasts?: boolean;
  archiveDownload?: OperatorConfirmedDownloadTimestamp;
  scheduleRows?: ReleaseScheduleRow[];
  runEngineDryRun?: boolean;
}) {
  const evalMs = options?.evaluationAsOfUtcMs ?? EVAL_AS_OF_MS;
  const evalIso = options?.evaluationAsOfUtc ?? EVAL_AS_OF_ISO;
  const allowFallback = options?.allowScheduledAnchorFallback ?? false;

  // Synthetic ALFRED vintage CSV for PAYEMS (usd-nfp, period_over_period_change).
  // Includes 2023-11 baseline so 2023-12 has a same-vintage MoM delta (170), giving 2024-01 previousPeriodValue = 170.
  // 2024-01 first release (rev 0: +200) + unchanged 2024-02-15 repeat + revision (rev 1: +225).
  const alfredCsv = [
    'observation_date,vintage_date,value',
    '2023-11-01,2024-01-05,156850',
    '2023-12-01,2024-01-05,157000',
    '2023-11-01,2024-02-02,156850',
    '2023-12-01,2024-02-02,157020',
    '2024-01-01,2024-02-02,157220',
    '2023-11-01,2024-02-15,156850',
    '2023-12-01,2024-02-15,157020',
    '2024-01-01,2024-02-15,157220',
    '2023-11-01,2024-03-08,156850',
    '2023-12-01,2024-03-08,157020',
    '2024-01-01,2024-03-08,157245',
  ].join('\n');

  const parsedCsv = parseAlfredVintageCsv(alfredCsv);
  expect(parsedCsv.ok).toBe(true);

  const norm = normalizeAlfredVintages({
    indicatorId: 'usd-nfp',
    observations: parsedCsv.observations,
    sourceName: 'ALFRED Synthetic PAYEMS',
    sourceUrl: BLS_EMP_URL,
    startPeriod: '2024-01',
    endPeriod: '2024-01',
  });
  expect(norm.ok).toBe(true);

  const schedules: ReleaseScheduleRow[] = options?.scheduleRows ?? [
    {
      releaseId: 'usd-nfp__2024-01',
      revisionNumber: 0,
      scheduledReleaseLocalEt: '2024-02-02T08:30:00',
      verifiedSourcePublishedUtc: '2024-02-02T13:30:00Z',
      verificationSourceUrl: BLS_EMP_URL,
    },
    {
      releaseId: 'usd-nfp__2024-01',
      revisionNumber: 1,
      scheduledReleaseLocalEt: '2024-03-08T08:30:00',
      verifiedSourcePublishedUtc: '2024-03-08T13:30:00Z',
      verificationSourceUrl: BLS_EMP_URL,
    },
  ];

  const matched = matchReleaseTimestamps(norm.releases, schedules, {
    evaluationAsOfUtcMs: evalMs,
    allowScheduledAnchorFallback: allowFallback,
    requireProvenance: true,
  });
  expect(matched.ok).toBe(true);

  const rawBars = buildDukascopyWindowBars('2024-02-02T13:30:00Z');
  const normBars = normalizeRawFxBars(rawBars, 'dukascopy');
  expect(normBars.ok).toBe(true);

  const rev0Anchor = matched.matched.find((m) => m.revisionNumber === 0)!;
  const archiveDownload = options?.archiveDownload ?? makeConfirmedDownload();
  const fx = normalizeFxMarketSnapshots({
    pairSymbol: 'EURUSD',
    source: 'dukascopy',
    sourceName: 'Dukascopy Synthetic 1m',
    sourceUrl: DUKASCOPY_URL,
    bars: normBars.bars,
    anchors: [
      {
        releaseId: rev0Anchor.releaseId,
        indicatorId: 'usd-nfp',
        anchorTimestampUtc: rev0Anchor.anchorTimestampUtc,
        anchorSource: rev0Anchor.anchorSource,
      },
    ],
    archiveDownload,
    evaluationAsOfUtcMs: evalMs,
    stalenessToleranceMinutes: 5,
    omitCollectedAtForReplay: options?.omitCollectedAtForReplay ?? false,
  });
  expect(fx.ok).toBe(true);

  const forecasts: ForecastDraft[] = options?.includeForecasts
    ? [
        {
          forecastId: 'fc_synth_nfp_2024_01_eurusd',
          ownerId: 'baseline-random-walk',
          indicatorId: 'usd-nfp',
          releaseId: 'usd-nfp__2024-01',
          referencePeriod: '2024-01',
          submittedAtUtc: '2024-02-02T12:30:00Z',
          informationCutoffUtc: '2024-02-02T12:29:00Z',
          forecastValue: 180,
          forecastRangeLow: null,
          forecastRangeHigh: null,
          usdDirectionPrediction: 'bullish',
          usdPairScope: 'EURUSD',
          sourceNote: 'Synthetic pre-release forecast fixture.',
        },
      ]
    : [];

  const bundle = buildSchemaV1Bundle({
    datasetId: 'synth-step43-e2e',
    createdAtUtc: CREATED_AT_ISO,
    evaluationAsOfUtc: evalIso,
    containsRealObservations: false,
    releases: norm.releases,
    matchedTimestamps: matched.matched,
    forecasts,
    marketSnapshots: fx.snapshots,
    sidecarEntries: fx.sidecarEntries,
    rawSourceFiles: [
      makeRawMeta({
        archiveDownload,
      }),
    ],
    releaseProvenance: {
      releaseProvenanceStatus: 'VERIFIED_FIRST_RELEASE',
      safeForFirstReleaseBacktest: true,
      allowUnsafeDiagnosticReleasesUsed: false,
      unsafeDiagnosticReleaseInputs: [],
    },
  });
  expect(bundle.ok).toBe(true);

  const validation = validateBundle({
    datasetId: 'synth-step43-e2e',
    generatedAtUtc: CREATED_AT_ISO,
    evaluationAsOfUtcMs: evalMs,
    jsonString: bundle.jsonString!,
    csvBundle: bundle.csvBundle!,
    provenanceManifest: bundle.provenanceManifest!,
    allowScheduledAnchorFallback: allowFallback,
    strictUnitLabelCheck: true,
    runEngineDryRun: options?.runEngineDryRun ?? true,
  });

  return { norm, matched, normBars, fx, bundle, validation };
}

describe('Phase 5 -> Stage 4 -> Step 4.3: Pure Pipeline Modules End-to-End (Synthetic)', () => {
  it('runs the full 6-module synthetic pipeline cleanly through real JSON/CSV importers and engine dry-run', () => {
    const res = buildSyntheticNfpE2E({ includeForecasts: true, runEngineDryRun: true });

    expect(res.validation.ok).toBe(true);
    // Real importer emits INCOMPLETE_RECORD_ACCEPTED because consensusValue is truthfully null (never fabricated).
    expect(res.validation.report.overallStatus).toBe('PASS_WITH_WARNINGS');
    expect(res.validation.report.errors).toEqual([]);
    expect(
      res.validation.report.warnings.some((w) => w.code === 'INCOMPLETE_RECORD_ACCEPTED'),
    ).toBe(true);
    expect(res.validation.jsonImportResult.ok).toBe(true);
    expect(res.validation.csvImportResult?.ok).toBe(true);
    expect(res.validation.engineDryRunResult?.ok).toBe(true);
    expect(res.validation.report.counts.releases.accepted).toBe(2);
    expect(res.validation.report.counts.forecasts.accepted).toBe(1);
    expect(res.validation.report.counts.marketSnapshots.accepted).toBe(1);
    expect(res.validation.report.ruleChecks.every((r) => r.status === 'PASS')).toBe(true);
  });

  describe('1. ALFRED vintage normalization', () => {
    it('keeps rev 0 and revised vintages separate, skips unchanged repeats, and uses canonical IDs', () => {
      const res = buildSyntheticNfpE2E();
      expect(res.norm.releases).toHaveLength(2);

      const [rev0, rev1] = res.norm.releases;
      expect(rev0.releaseId).toBe('usd-nfp__2024-01');
      expect(rev0.revisionNumber).toBe(0);
      expect(rev0.vintageStatus).toBe('first_release');
      expect(rev0.releaseStatus).toBe('released');
      expect(rev0.actualValue).toBe(200); // 157220 - 157020 strictly within 2024-02-02 vintage
      expect(rev0.revisedFromValue).toBeNull();
      expect(rev0.consensusValue).toBeNull();
      expect(rev0.sourceName).toContain('vintage 2024-02-02');

      expect(rev1.releaseId).toBe('usd-nfp__2024-01');
      expect(rev1.revisionNumber).toBe(1);
      expect(rev1.vintageStatus).toBe('revised');
      expect(rev1.releaseStatus).toBe('revised');
      expect(rev1.actualValue).toBe(225); // 157245 - 157020
      expect(rev1.revisedFromValue).toBe(200);
      expect(rev1.sourceName).toContain('vintage 2024-03-08');
    });

    it('reconstructs previousPeriodValue strictly within the same vintage date (direct_reported)', () => {
      const norm = normalizeAlfredVintages({
        indicatorId: 'usd-unrate',
        observations: [
          { referencePeriod: '2024-01-01', vintageDate: '2024-02-02', rawValue: '3.7' },
          { referencePeriod: '2024-02-01', vintageDate: '2024-03-08', rawValue: '3.9' },
          // Revised 2024-01 appears only inside 2024-03-08 vintage
          { referencePeriod: '2024-01-01', vintageDate: '2024-03-08', rawValue: '3.8' },
        ],
        sourceName: 'ALFRED Synthetic UNRATE',
        sourceUrl: BLS_EMP_URL,
      });

      expect(norm.ok).toBe(true);
      const janRev0 = norm.releases.find((r) => r.releaseId === 'usd-unrate__2024-01' && r.revisionNumber === 0);
      const janRev1 = norm.releases.find((r) => r.releaseId === 'usd-unrate__2024-01' && r.revisionNumber === 1);
      const febRev0 = norm.releases.find((r) => r.releaseId === 'usd-unrate__2024-02' && r.revisionNumber === 0);

      expect(janRev0?.actualValue).toBe(3.7);
      expect(janRev1?.actualValue).toBe(3.8);
      expect(janRev1?.revisedFromValue).toBe(3.7);
      expect(febRev0?.previousPeriodValue).toBe(3.8); // Same-vintage prior, never cross-vintage leak
    });

    it('handles percent_change_from_index_or_level and rejects conflicting duplicate vintage observations', () => {
      const pct = normalizeAlfredVintages({
        indicatorId: 'usd-ahe',
        observations: [
          { referencePeriod: '2024-01-01', vintageDate: '2024-03-08', rawValue: 100 },
          { referencePeriod: '2024-02-01', vintageDate: '2024-03-08', rawValue: 100.4 },
        ],
        sourceName: 'ALFRED Synthetic AHE',
        sourceUrl: BLS_EMP_URL,
        derivedPrecisionDecimals: 2,
      });
      expect(pct.ok).toBe(true);
      expect(pct.releases).toHaveLength(1);
      expect(pct.releases[0].actualValue).toBe(0.4);
      expect(pct.releases[0].consensusValue).toBeNull();

      const conflict = normalizeAlfredVintages({
        indicatorId: 'usd-unrate',
        observations: [
          { referencePeriod: '2024-01-01', vintageDate: '2024-02-02', rawValue: 3.7 },
          { referencePeriod: '2024-01-01', vintageDate: '2024-02-02', rawValue: 3.8 },
        ],
        sourceName: 'ALFRED Synthetic UNRATE',
        sourceUrl: BLS_EMP_URL,
      });
      expect(conflict.ok).toBe(false);
      expect(conflict.issues.some((i) => i.code === 'DUPLICATE_VINTAGE_CONFLICT')).toBe(true);
      expect(toCanonicalReferencePeriod('2024-05-01', 'Quarterly')).toBe('2024-Q2');
    });

    it('rounds positive and negative halfway boundaries symmetrically half-away-from-zero (F7)', () => {
      const checkPct = (rawCurrent: number, expected: number) => {
        const res = normalizeAlfredVintages({
          indicatorId: 'usd-ahe',
          observations: [
            { referencePeriod: '2024-01-01', vintageDate: '2024-03-08', rawValue: 100 },
            { referencePeriod: '2024-02-01', vintageDate: '2024-03-08', rawValue: rawCurrent },
          ],
          sourceName: 'ALFRED Synthetic AHE Rounding',
          sourceUrl: BLS_EMP_URL,
          derivedPrecisionDecimals: 2,
        });
        expect(res.ok).toBe(true);
        expect(res.releases).toHaveLength(1);
        expect(Object.is(res.releases[0].actualValue, expected)).toBe(true);
      };

      checkPct(98.995, -1.01); // -1.005 -> -1.01
      checkPct(101.005, 1.01); // +1.005 -> +1.01
      checkPct(99.995, -0.01); // -0.005 -> -0.01
      checkPct(100.005, 0.01); // +0.005 -> +0.01
      checkPct(99.996, 0); // -0.004 -> normalized +0 (never -0)
      checkPct(100.004, 0); // +0.004 -> +0
      checkPct(98.9951, -1); // -1.0049 -> -1
      checkPct(101.0049, 1); // +1.0049 -> +1
    });
  });

  describe('2. Verified release timestamp matching & DST handling', () => {
    it('strictly rejects missing verifiedSourcePublishedUtc and never promotes ALFRED vintageDate', () => {
      const norm = normalizeAlfredVintages({
        indicatorId: 'usd-unrate',
        observations: [{ referencePeriod: '2024-01-01', vintageDate: '2024-02-02', rawValue: 3.7 }],
        sourceName: 'ALFRED Synthetic UNRATE',
        sourceUrl: BLS_EMP_URL,
      });
      // Release drafts carry no sourcePublishedUtc field from ALFRED vintage dates
      expect('sourcePublishedUtc' in norm.releases[0]).toBe(false);

      const strictMatch = matchReleaseTimestamps(
        norm.releases,
        [
          {
            releaseId: 'usd-unrate__2024-01',
            revisionNumber: 0,
            scheduledReleaseLocalEt: '2024-02-02T08:30:00',
            verifiedSourcePublishedUtc: null,
          },
        ],
        { evaluationAsOfUtcMs: EVAL_AS_OF_MS },
      );
      expect(strictMatch.ok).toBe(false);
      expect(strictMatch.issues.some((i) => i.code === 'MISSING_SOURCE_PUBLISHED_TIMESTAMP')).toBe(true);

      const fallbackMatch = matchReleaseTimestamps(
        norm.releases,
        [
          {
            releaseId: 'usd-unrate__2024-01',
            revisionNumber: 0,
            scheduledReleaseLocalEt: '2024-02-02T08:30:00',
            verifiedSourcePublishedUtc: null,
          },
        ],
        { evaluationAsOfUtcMs: EVAL_AS_OF_MS, allowScheduledAnchorFallback: true },
      );
      expect(fallbackMatch.ok).toBe(true);
      expect(fallbackMatch.matched[0].sourcePublishedUtc).toBeNull();
      expect(fallbackMatch.matched[0].anchorSource).toBe('scheduled_fallback');
      expect(fallbackMatch.matched[0].scheduledFallbackUsed).toBe(true);
      expect(fallbackMatch.issues.some((i) => i.code === 'SCHEDULED_ANCHOR_FALLBACK_USED')).toBe(true);
    });

    it('rejects unnumbered default schedule reuse for rev >= 1 and missing verification URL', () => {
      const norm = normalizeAlfredVintages({
        indicatorId: 'usd-unrate',
        observations: [
          { referencePeriod: '2024-01-01', vintageDate: '2024-02-02', rawValue: 3.7 },
          { referencePeriod: '2024-01-01', vintageDate: '2024-03-08', rawValue: 3.8 },
        ],
        sourceName: 'ALFRED Synthetic UNRATE',
        sourceUrl: BLS_EMP_URL,
      });

      const unmatchedRev1 = matchReleaseTimestamps(
        norm.releases,
        [
          {
            releaseId: 'usd-unrate__2024-01',
            // No revisionNumber -> default applies strictly to rev 0 only
            scheduledReleaseLocalEt: '2024-02-02T08:30:00',
            verifiedSourcePublishedUtc: '2024-02-02T13:30:00Z',
            verificationSourceUrl: BLS_EMP_URL,
          },
        ],
        { evaluationAsOfUtcMs: EVAL_AS_OF_MS },
      );
      expect(unmatchedRev1.ok).toBe(false);
      expect(
        unmatchedRev1.issues.some(
          (i) => i.code === 'MISSING_SCHEDULE_ENTRY' && i.entityId === 'usd-unrate__2024-01::rev-1',
        ),
      ).toBe(true);

      const noUrl = matchReleaseTimestamps(
        [norm.releases[0]],
        [
          {
            releaseId: 'usd-unrate__2024-01',
            revisionNumber: 0,
            scheduledReleaseLocalEt: '2024-02-02T08:30:00',
            verifiedSourcePublishedUtc: '2024-02-02T13:30:00Z',
            verificationSourceUrl: null,
          },
        ],
        { evaluationAsOfUtcMs: EVAL_AS_OF_MS, requireProvenance: true },
      );
      expect(noUrl.ok).toBe(false);
      expect(noUrl.issues.some((i) => i.code === 'MISSING_VERIFICATION_SOURCE_URL')).toBe(true);
    });

    it('handles winter EST, summer EDT, nonexistent spring-forward, ambiguous fall-back, and future releases', () => {
      const winter = resolveScheduledReleaseUtcMs({
        releaseId: 'usd-nfp__2024-01',
        scheduledReleaseLocalEt: '2024-01-05T08:30:00',
      });
      const summer = resolveScheduledReleaseUtcMs({
        releaseId: 'usd-nfp__2024-06',
        scheduledReleaseLocalEt: '2024-07-05T08:30:00',
      });
      const springGap = resolveScheduledReleaseUtcMs({
        releaseId: 'usd-test__spring',
        scheduledReleaseLocalEt: '2024-03-10T02:30:00',
      });
      const fallOverlap = resolveScheduledReleaseUtcMs({
        releaseId: 'usd-test__fall',
        scheduledReleaseLocalEt: '2024-11-03T01:30:00',
      });

      expect(winter.ok && winter.utcIso).toBe('2024-01-05T13:30:00Z');
      expect(summer.ok && summer.utcIso).toBe('2024-07-05T12:30:00Z');
      expect(springGap.ok).toBe(false);
      expect(fallOverlap.ok).toBe(false);

      const futureRelease = matchReleaseTimestamps(
        [
          {
            releaseId: 'usd-unrate__2024-09',
            indicatorId: 'usd-unrate',
            indicatorCode: 'UNRATE',
            referencePeriod: '2024-09',
            unitLabel: 'Percentage (%)',
            releaseStatus: 'released',
            revisionNumber: 0,
            vintageStatus: 'first_release',
            actualValue: 4.1,
            previousPeriodValue: 4.0,
            consensusValue: null,
            revisedFromValue: null,
            vintageDate: '2024-10-04',
            sourceName: 'ALFRED Synthetic',
            sourceUrl: BLS_EMP_URL,
          },
        ],
        [
          {
            releaseId: 'usd-unrate__2024-09',
            revisionNumber: 0,
            scheduledReleaseLocalEt: '2024-10-04T08:30:00',
            verifiedSourcePublishedUtc: '2024-10-04T12:30:00Z',
            verificationSourceUrl: BLS_EMP_URL,
          },
        ],
        { evaluationAsOfUtcMs: EVAL_AS_OF_MS },
      );
      expect(futureRelease.ok).toBe(false);
      expect(futureRelease.issues.some((i) => i.code === 'FUTURE_RELEASE_AFTER_EVALUATION')).toBe(true);
    });
  });

  describe('3. FX bar normalization, P_pre/P_rel separation, stale/missing bars, clock & operator rules', () => {
    it('enforces HistData fixed-EST (+5h, no DST), rejects rollover dates, and rejects Dukascopy non-Z offsets', () => {
      const julyHist = convertHistDataFixedEstToUtc('2024-07-05T07:29:00');
      expect(julyHist.ok && julyHist.utcIso).toBe('2024-07-05T12:29:00Z'); // Fixed EST +5h even in July

      const rollover = convertHistDataFixedEstToUtc('2024-02-30T08:00:00');
      expect(rollover.ok).toBe(false);
      expect(!rollover.ok && rollover.code).toBe('INVALID_CALENDAR_DATE');

      expect(parseStrictUtcZ('2024-01-05T13:30:00+00:00')).toBeNull();
      const badDukascopy = normalizeRawFxBars(
        [{ barStartRaw: '2024-01-05T13:29:00+00:00', barEndRaw: '2024-01-05T13:30:00Z', open: 1.09, close: 1.091 }],
        'dukascopy',
      );
      expect(badDukascopy.ok).toBe(false);
      expect(badDukascopy.issues.some((i) => i.code === 'INVALID_DUKASCOPY_UTC_TIMESTAMP')).toBe(true);

      const badPrice = normalizeRawFxBars(
        [{ barStartRaw: '2024-01-05T13:29:00Z', barEndRaw: '2024-01-05T13:30:00Z', open: 0, close: -1.09 }],
        'dukascopy',
      );
      expect(badPrice.ok).toBe(false);
      expect(badPrice.issues.some((i) => i.code === 'INVALID_PRICE')).toBe(true);
    });

    it('separates P_pre into priceAtRelease and keeps P_rel strictly sidecar-only as bar_open_proxy', () => {
      const res = buildSyntheticNfpE2E();
      const snap = res.fx.snapshots[0];
      const sc = res.fx.sidecarEntries[0];

      expect(snap.priceAtRelease).toBe(1.0942);
      expect(snap.priceAt15m).toBe(1.0965);
      expect(snap.priceAt30m).toBe(1.097);
      expect(snap.priceAt1h).toBe(1.0981);
      expect(snap.priceAt4h).toBe(1.0994);
      expect('releaseTimePrice_P_rel' in snap).toBe(false);
      expect('releaseTimePriceKind' in snap).toBe(false);

      expect(res.bundle.jsonString).not.toContain('bar_open_proxy');
      expect(res.bundle.csvBundle?.marketSnapshotsCsv.split('\n')[0]).not.toContain('P_rel');

      expect(sc.mappedToSchemaField).toBe('priceAtRelease');
      expect(sc.preReleaseReferencePrice_P_pre).toBe(1.0942);
      expect(sc.releaseTimePrice_P_rel).toBe(1.0943);
      expect(sc.releaseTimePriceKind).toBe('bar_open_proxy');
    });

    it('leaves missing/stale prices null with no interpolation and marks missing P_rel as unavailable', () => {
      const normBars = normalizeRawFxBars(
        [
          // 10 minutes before anchor -> stale under 5m tolerance
          { barStartRaw: '2024-02-02T13:19:00Z', barEndRaw: '2024-02-02T13:20:00Z', open: 1.09, close: 1.0905 },
          // Only 15m bar present; 30m, 1h, 4h, and [T, T+1m) all missing
          { barStartRaw: '2024-02-02T13:44:00Z', barEndRaw: '2024-02-02T13:45:00Z', open: 1.095, close: 1.0955 },
        ],
        'dukascopy',
      );
      expect(normBars.ok).toBe(true);

      const fx = normalizeFxMarketSnapshots({
        pairSymbol: 'EURUSD',
        source: 'histdata',
        sourceName: 'HistData Synthetic 1m',
        sourceUrl: HISTDATA_URL,
        bars: normBars.bars,
        anchors: [
          {
            releaseId: 'usd-nfp__2024-01',
            indicatorId: 'usd-nfp',
            anchorTimestampUtc: '2024-02-02T13:30:00Z',
            anchorSource: 'source_published',
          },
        ],
        archiveDownload: makeConfirmedDownload(),
        evaluationAsOfUtcMs: EVAL_AS_OF_MS,
        stalenessToleranceMinutes: 5,
      });

      expect(fx.ok).toBe(true);
      expect(fx.snapshots[0].priceAtRelease).toBeNull();
      expect(fx.snapshots[0].priceAt15m).toBe(1.0955);
      expect(fx.snapshots[0].priceAt30m).toBeNull();
      expect(fx.snapshots[0].priceAt1h).toBeNull();
      expect(fx.snapshots[0].priceAt4h).toBeNull();
      expect(fx.sidecarEntries[0].releaseTimePrice_P_rel).toBeNull();
      expect(fx.sidecarEntries[0].releaseTimePriceKind).toBe('unavailable');
    });

    it('enforces operator confirmation (mtime alone rejected), collectedAtUtc window, and replay omission', () => {
      const normBars = normalizeRawFxBars(buildDukascopyWindowBars('2024-02-02T13:30:00Z'), 'dukascopy');
      const anchor = [
        {
          releaseId: 'usd-nfp__2024-01',
          indicatorId: 'usd-nfp',
          anchorTimestampUtc: '2024-02-02T13:30:00Z',
          anchorSource: 'source_published' as const,
        },
      ];

      // mtime populated, confirmedByOperator false -> must reject
      const unconfirmed = normalizeFxMarketSnapshots({
        pairSymbol: 'EURUSD',
        source: 'dukascopy',
        sourceName: 'Dukascopy Synthetic',
        sourceUrl: DUKASCOPY_URL,
        bars: normBars.bars,
        anchors: anchor,
        archiveDownload: {
          confirmedUtc: '2024-07-15T12:00:00Z',
          confirmedByOperator: false,
          fileMtimeEvidenceUtc: '2024-07-15T12:00:05Z',
        },
        evaluationAsOfUtcMs: EVAL_AS_OF_MS,
      });
      expect(unconfirmed.ok).toBe(false);
      expect(unconfirmed.issues.some((i) => i.code === 'UNCONFIRMED_DOWNLOAD_TIMESTAMP')).toBe(true);

      // Download before release -> COLLECTED_BEFORE_RELEASE
      const beforeRelease = normalizeFxMarketSnapshots({
        pairSymbol: 'EURUSD',
        source: 'dukascopy',
        sourceName: 'Dukascopy Synthetic',
        sourceUrl: DUKASCOPY_URL,
        bars: normBars.bars,
        anchors: anchor,
        archiveDownload: makeConfirmedDownload('2024-02-01T00:00:00Z'),
        evaluationAsOfUtcMs: EVAL_AS_OF_MS,
      });
      expect(beforeRelease.ok).toBe(false);
      expect(beforeRelease.issues.some((i) => i.code === 'COLLECTED_BEFORE_RELEASE')).toBe(true);

      // Download after evaluation clock without replay flag -> FUTURE_SNAPSHOT_AFTER_EVALUATION
      const afterEval = normalizeFxMarketSnapshots({
        pairSymbol: 'EURUSD',
        source: 'dukascopy',
        sourceName: 'Dukascopy Synthetic',
        sourceUrl: DUKASCOPY_URL,
        bars: normBars.bars,
        anchors: anchor,
        archiveDownload: makeConfirmedDownload('2024-09-01T00:00:00Z'),
        evaluationAsOfUtcMs: EVAL_AS_OF_MS,
        omitCollectedAtForReplay: false,
      });
      expect(afterEval.ok).toBe(false);
      expect(afterEval.issues.some((i) => i.code === 'FUTURE_SNAPSHOT_AFTER_EVALUATION')).toBe(true);

      // Download after evaluation clock WITH explicit replay omission -> null in bundle, preserved in sidecar
      const replay = buildSyntheticNfpE2E({
        archiveDownload: makeConfirmedDownload('2024-09-01T00:00:00Z'),
        omitCollectedAtForReplay: true,
      });
      expect(replay.validation.ok).toBe(true);
      expect(replay.fx.snapshots[0].collectedAtUtc).toBeNull();
      expect(replay.fx.sidecarEntries[0].archiveDownloadedAtUtc).toBe('2024-09-01T00:00:00Z');
      expect(replay.fx.sidecarEntries[0].inBundleCollectedAtUtcOmittedForReplay).toBe(true);
      expect(replay.fx.issues.some((i) => i.code === 'COLLECTED_AT_OMITTED_FOR_REPLAY')).toBe(true);
    });

    it('resolves P_pre and all post-event horizons accurately even for unsorted input bars (F4)', () => {
      const sorted = normalizeRawFxBars(buildDukascopyWindowBars('2024-02-02T13:30:00Z'), 'dukascopy').bars;
      const unsorted: NormalizedFxBar[] = [...sorted].reverse(); // 4h bar first

      const fxUnsorted = normalizeFxMarketSnapshots({
        pairSymbol: 'EURUSD',
        source: 'dukascopy',
        sourceName: 'Dukascopy Synthetic',
        sourceUrl: DUKASCOPY_URL,
        bars: unsorted,
        anchors: [
          {
            releaseId: 'usd-nfp__2024-01',
            indicatorId: 'usd-nfp',
            anchorTimestampUtc: '2024-02-02T13:30:00Z',
            anchorSource: 'source_published',
          },
        ],
        archiveDownload: makeConfirmedDownload(),
        evaluationAsOfUtcMs: EVAL_AS_OF_MS,
      });

      expect(fxUnsorted.ok).toBe(true);
      expect(fxUnsorted.snapshots[0].priceAtRelease).toBe(1.0942);
      expect(fxUnsorted.snapshots[0].priceAt15m).toBe(1.0965);
      expect(fxUnsorted.snapshots[0].priceAt30m).toBe(1.097);
      expect(fxUnsorted.snapshots[0].priceAt1h).toBe(1.0981);
      expect(fxUnsorted.snapshots[0].priceAt4h).toBe(1.0994);
      expect(fxUnsorted.sidecarEntries[0].releaseTimePrice_P_rel).toBe(1.0943);
      expect(fxUnsorted.sidecarEntries[0].releaseTimePriceKind).toBe('bar_open_proxy');
      // Verify caller's unsorted array was not mutated
      expect(unsorted[0].barEndUtcMs).toBeGreaterThan(unsorted[unsorted.length - 1].barEndUtcMs);
    });

    it('enforces exact 60,000ms duration in normalizeRawFxBars and before bar_open_proxy classification (F5)', () => {
      const badDurations = normalizeRawFxBars(
        [
          { barStartRaw: '2024-02-02T13:30:00Z', barEndRaw: '2024-02-02T13:35:00Z', open: 1.0941, close: 1.095 }, // 5m
          { barStartRaw: '2024-02-02T13:30:00Z', barEndRaw: '2024-02-02T13:30:59Z', open: 1.0941, close: 1.095 }, // 59s
          { barStartRaw: '2024-02-02T13:30:00Z', barEndRaw: '2024-02-02T13:31:01Z', open: 1.0941, close: 1.095 }, // 61s
        ],
        'dukascopy',
      );
      expect(badDurations.ok).toBe(false);
      expect(badDurations.bars).toHaveLength(0);
      expect(badDurations.issues.filter((i) => i.code === 'INVALID_BAR_DURATION')).toHaveLength(3);

      // Direct non-60,000ms NormalizedFxBar passed to normalizeFxMarketSnapshots must NOT be labelled bar_open_proxy
      const directFiveMinBar: NormalizedFxBar = {
        barStartUtc: '2024-02-02T13:30:00Z',
        barStartUtcMs: Date.parse('2024-02-02T13:30:00Z'),
        barEndUtc: '2024-02-02T13:35:00Z',
        barEndUtcMs: Date.parse('2024-02-02T13:35:00Z'),
        open: 1.0941,
        close: 1.095,
        high: null,
        low: null,
      };
      const fx = normalizeFxMarketSnapshots({
        pairSymbol: 'EURUSD',
        source: 'dukascopy',
        sourceName: 'Dukascopy Synthetic 5m',
        sourceUrl: DUKASCOPY_URL,
        bars: [directFiveMinBar],
        anchors: [
          {
            releaseId: 'usd-nfp__2024-01',
            indicatorId: 'usd-nfp',
            anchorTimestampUtc: '2024-02-02T13:30:00Z',
            anchorSource: 'source_published',
          },
        ],
        archiveDownload: makeConfirmedDownload(),
        evaluationAsOfUtcMs: EVAL_AS_OF_MS,
      });
      expect(fx.sidecarEntries[0].releaseTimePrice_P_rel).toBeNull();
      expect(fx.sidecarEntries[0].releaseTimePriceKind).toBe('unavailable');
      expect(fx.issues.some((i) => i.code === 'NON_ONE_MINUTE_RELEASE_BAR')).toBe(true);
    });
  });

  describe('4. Schema-v1.0 bundle construction & CSV headers', () => {
    it('emits exact 17/13/13 CSV headers, revision.sourceName, and opt-in random-walk baselines', () => {
      const res = buildSyntheticNfpE2E();
      const csv = res.bundle.csvBundle!;
      expect(csv.releasesCsv.split('\n')[0].split(',')).toEqual(BACKTEST_CSV_REQUIRED_COLUMNS.releases);
      expect(csv.forecastsCsv.split('\n')[0].split(',')).toEqual(BACKTEST_CSV_REQUIRED_COLUMNS.forecasts);
      expect(csv.marketSnapshotsCsv.split('\n')[0].split(',')).toEqual(
        BACKTEST_CSV_REQUIRED_COLUMNS.market_snapshots,
      );

      expect(res.bundle.jsonBundle!.releases[0].revision.sourceName).toContain('ALFRED Synthetic PAYEMS');
      expect(res.bundle.jsonBundle!.releases[1].revision.sourceName).toContain('ALFRED Synthetic PAYEMS');

      const rw = buildRandomWalkBaselines(res.bundle.jsonBundle!.releases, 'EURUSD');
      expect(rw).toHaveLength(1); // rev 0 only
      expect(rw[0].ownerId).toBe('baseline-random-walk');
      expect(rw[0].releaseId).toBe('usd-nfp__2024-01');
      expect(rw[0].forecastValue).toBe(res.bundle.jsonBundle!.releases[0].previousPeriodValue);
    });

    it('rejects missing revision.sourceName, non-canonical release IDs, and unconfirmed raw files', () => {
      const base = buildSyntheticNfpE2E();

      const noSourceName = buildSchemaV1Bundle({
        datasetId: 'synth-bad-source',
        createdAtUtc: CREATED_AT_ISO,
        evaluationAsOfUtc: EVAL_AS_OF_ISO,
        containsRealObservations: false,
        releases: [{ ...base.norm.releases[0], sourceName: '   ' }],
        matchedTimestamps: [base.matched.matched[0]],
        forecasts: [],
        marketSnapshots: [],
        sidecarEntries: [],
        rawSourceFiles: [makeRawMeta()],
      });
      expect(noSourceName.ok).toBe(false);
      expect(noSourceName.issues.some((i) => i.code === 'MISSING_REVISION_SOURCE_NAME')).toBe(true);

      const badId = buildSchemaV1Bundle({
        datasetId: 'synth-bad-id',
        createdAtUtc: CREATED_AT_ISO,
        evaluationAsOfUtc: EVAL_AS_OF_ISO,
        containsRealObservations: false,
        releases: [{ ...base.norm.releases[0], releaseId: 'rel_us_nfp_2024-01' }],
        matchedTimestamps: [base.matched.matched[0]],
        forecasts: [],
        marketSnapshots: [],
        sidecarEntries: [],
        rawSourceFiles: [makeRawMeta()],
      });
      expect(badId.ok).toBe(false);
      expect(badId.issues.some((i) => i.code === 'NON_CANONICAL_RELEASE_ID')).toBe(true);

      const unconfirmedFile = buildSchemaV1Bundle({
        datasetId: 'synth-unconfirmed',
        createdAtUtc: CREATED_AT_ISO,
        evaluationAsOfUtc: EVAL_AS_OF_ISO,
        containsRealObservations: false,
        releases: [base.norm.releases[0]],
        matchedTimestamps: [base.matched.matched[0]],
        forecasts: [],
        marketSnapshots: [],
        sidecarEntries: [],
        rawSourceFiles: [
          makeRawMeta({
            archiveDownload: {
              confirmedUtc: '2024-07-15T12:00:00Z',
              confirmedByOperator: false,
              fileMtimeEvidenceUtc: '2024-07-15T12:00:05Z',
            },
          }),
        ],
      });
      expect(unconfirmedFile.ok).toBe(false);
      expect(unconfirmedFile.issues.some((i) => i.code === 'UNCONFIRMED_DOWNLOAD_TIMESTAMP')).toBe(true);
    });
  });

  describe('5. Validator, real importer, sidecar checks & findings F1-F3', () => {
    it('rejects missing JSON revision.sourceName via the real importer and rejects false attestations', () => {
      const base = buildSyntheticNfpE2E();
      const tampered = structuredClone(base.bundle.jsonBundle!);
      delete (tampered.releases[0].revision as Partial<typeof tampered.releases[0]['revision']>).sourceName;

      const missingSrcVal = validateBundle({
        datasetId: 'synth-missing-rev-src',
        generatedAtUtc: CREATED_AT_ISO,
        evaluationAsOfUtcMs: EVAL_AS_OF_MS,
        jsonString: JSON.stringify(tampered),
        provenanceManifest: base.bundle.provenanceManifest!,
      });
      expect(missingSrcVal.ok).toBe(false);
      expect(missingSrcVal.jsonImportResult.ok).toBe(false);
      expect(missingSrcVal.report.errors.some((e) => e.code === 'MISSING_PROVENANCE_SOURCE')).toBe(true);

      const badAttestation = structuredClone(base.bundle.provenanceManifest!);
      badAttestation.localOnlyAttestation = {
        ...badAttestation.localOnlyAttestation,
        noFabricatedConsensusValues: false as unknown as true,
        noInterpolatedMarketPrices: false as unknown as true,
      };
      const attVal = validateBundle({
        datasetId: 'synth-bad-att',
        generatedAtUtc: CREATED_AT_ISO,
        evaluationAsOfUtcMs: EVAL_AS_OF_MS,
        jsonString: base.bundle.jsonString!,
        provenanceManifest: badAttestation,
      });
      expect(attVal.ok).toBe(false);
      expect(attVal.report.ruleChecks.find((r) => r.ruleId === 'R03_NO_FABRICATED_CONSENSUS')?.status).toBe('FAIL');
      expect(attVal.report.ruleChecks.find((r) => r.ruleId === 'R09_NO_INTERPOLATED_PRICES')?.status).toBe('FAIL');
    });

    it('rejects missing sidecar, P_pre mismatch, wrong mapping, bad pre-release window, and mislabelled P_rel', () => {
      const base = buildSyntheticNfpE2E();

      const missingSidecar = structuredClone(base.bundle.provenanceManifest!);
      missingSidecar.anchorPriceSidecar = [];
      expect(
        validateBundle({
          datasetId: 's1',
          generatedAtUtc: CREATED_AT_ISO,
          evaluationAsOfUtcMs: EVAL_AS_OF_MS,
          jsonString: base.bundle.jsonString!,
          provenanceManifest: missingSidecar,
        }).report.errors.some((e) => e.code === 'MISSING_SIDECAR_ENTRY'),
      ).toBe(true);

      const mismatch = structuredClone(base.bundle.provenanceManifest!);
      mismatch.anchorPriceSidecar[0].preReleaseReferencePrice_P_pre = 1.9999;
      expect(
        validateBundle({
          datasetId: 's2',
          generatedAtUtc: CREATED_AT_ISO,
          evaluationAsOfUtcMs: EVAL_AS_OF_MS,
          jsonString: base.bundle.jsonString!,
          provenanceManifest: mismatch,
        }).report.errors.some((e) => e.code === 'P_PRE_MISMATCH'),
      ).toBe(true);

      const badWindow = structuredClone(base.bundle.provenanceManifest!);
      badWindow.anchorPriceSidecar[0].preReleaseBarEndUtc = '2024-02-02T13:31:00Z';
      expect(
        validateBundle({
          datasetId: 's3',
          generatedAtUtc: CREATED_AT_ISO,
          evaluationAsOfUtcMs: EVAL_AS_OF_MS,
          jsonString: base.bundle.jsonString!,
          provenanceManifest: badWindow,
        }).report.errors.some((e) => e.code === 'INVALID_PRE_RELEASE_BAR_WINDOW'),
      ).toBe(true);

      const badKind = structuredClone(base.bundle.provenanceManifest!);
      badKind.anchorPriceSidecar[0].releaseTimePriceKind = 'unavailable';
      expect(
        validateBundle({
          datasetId: 's4',
          generatedAtUtc: CREATED_AT_ISO,
          evaluationAsOfUtcMs: EVAL_AS_OF_MS,
          jsonString: base.bundle.jsonString!,
          provenanceManifest: badKind,
        }).report.errors.some((e) => e.code === 'INVALID_P_REL_KIND_LABEL'),
      ).toBe(true);
    });

    it('rejects fabricated non-null consensusValue in imported JSON/CSV releases even when attestation is true (F1)', () => {
      const base = buildSyntheticNfpE2E();
      const tampered = structuredClone(base.bundle.jsonBundle!);
      tampered.releases[0].consensusValue = 185; // Hand-crafted bypass of bundleBuilder

      const jsonRes = validateBundle({
        datasetId: 'synth-f1-json',
        generatedAtUtc: CREATED_AT_ISO,
        evaluationAsOfUtcMs: EVAL_AS_OF_MS,
        jsonString: JSON.stringify(tampered),
        provenanceManifest: base.bundle.provenanceManifest!,
      });

      expect(jsonRes.ok).toBe(false);
      expect(
        jsonRes.report.errors.some(
          (e) => e.code === 'FABRICATED_CONSENSUS_DETECTED' && e.entityId === 'usd-nfp__2024-01__rev0',
        ),
      ).toBe(true);
      expect(
        jsonRes.report.ruleChecks.find((r) => r.ruleId === 'R03_NO_FABRICATED_CONSENSUS')?.status,
      ).toBe('FAIL');

      // Also verify CSV-only consensus injection is caught when JSON is clean
      const tamperedCsv = structuredClone(base.bundle.csvBundle!);
      tamperedCsv.releasesCsv = tamperedCsv.releasesCsv.replace(
        ',200,170,,Thousands of Jobs',
        ',200,170,185,Thousands of Jobs',
      );
      const csvRes = validateBundle({
        datasetId: 'synth-f1-csv',
        generatedAtUtc: CREATED_AT_ISO,
        evaluationAsOfUtcMs: EVAL_AS_OF_MS,
        jsonString: base.bundle.jsonString!,
        csvBundle: tamperedCsv,
        provenanceManifest: base.bundle.provenanceManifest!,
      });
      expect(csvRes.ok).toBe(false);
      expect(csvRes.report.errors.some((e) => e.code === 'FABRICATED_CONSENSUS_DETECTED')).toBe(true);
    });

    it('rejects half-null windows, null P_rel labelled bar_open_proxy, bad manifest download ISO, and unconfirmed sidecar downloads (F2)', () => {
      const base = buildSyntheticNfpE2E();

      const halfNull = structuredClone(base.bundle.provenanceManifest!);
      halfNull.anchorPriceSidecar[0].preReleaseBarStartUtc = null;
      const halfNullRes = validateBundle({
        datasetId: 'synth-f2-halfnull',
        generatedAtUtc: CREATED_AT_ISO,
        evaluationAsOfUtcMs: EVAL_AS_OF_MS,
        jsonString: base.bundle.jsonString!,
        provenanceManifest: halfNull,
      });
      expect(halfNullRes.ok).toBe(false);
      expect(halfNullRes.report.errors.some((e) => e.code === 'INVALID_PRE_RELEASE_BAR_WINDOW')).toBe(true);
      expect(halfNullRes.report.ruleChecks.find((r) => r.ruleId === 'R07_P_PRE_MAPPED_TO_PRICE_AT_RELEASE')?.status).toBe('FAIL');

      const nullProxy = structuredClone(base.bundle.provenanceManifest!);
      nullProxy.anchorPriceSidecar[0].releaseTimePrice_P_rel = null;
      nullProxy.anchorPriceSidecar[0].releaseTimePriceKind = 'bar_open_proxy';
      const nullProxyRes = validateBundle({
        datasetId: 'synth-f2-nullproxy',
        generatedAtUtc: CREATED_AT_ISO,
        evaluationAsOfUtcMs: EVAL_AS_OF_MS,
        jsonString: base.bundle.jsonString!,
        provenanceManifest: nullProxy,
      });
      expect(nullProxyRes.ok).toBe(false);
      expect(nullProxyRes.report.errors.some((e) => e.code === 'INVALID_P_REL_KIND_LABEL')).toBe(true);
      expect(nullProxyRes.report.ruleChecks.find((r) => r.ruleId === 'R08_COMPLETED_POST_EVENT_BARS')?.status).toBe('FAIL');

      const badManifestTs = structuredClone(base.bundle.provenanceManifest!);
      badManifestTs.rawSourceFiles[0].archiveDownloadedAtUtc = 'not-a-utc-timestamp';
      const badManifestTsRes = validateBundle({
        datasetId: 'synth-f2-manifest-ts',
        generatedAtUtc: CREATED_AT_ISO,
        evaluationAsOfUtcMs: EVAL_AS_OF_MS,
        jsonString: base.bundle.jsonString!,
        provenanceManifest: badManifestTs,
      });
      expect(badManifestTsRes.ok).toBe(false);
      expect(badManifestTsRes.report.errors.some((e) => e.code === 'INVALID_DOWNLOAD_TIMESTAMP')).toBe(true);
      expect(badManifestTsRes.report.ruleChecks.find((r) => r.ruleId === 'R10_COLLECTED_AT_UTC_AND_EVAL_CLOCK')?.status).toBe('FAIL');

      const unconfirmedSidecar = structuredClone(base.bundle.provenanceManifest!);
      unconfirmedSidecar.anchorPriceSidecar[0].downloadConfirmedByOperator = false;
      const unconfirmedSidecarRes = validateBundle({
        datasetId: 'synth-f2-sidecar-confirm',
        generatedAtUtc: CREATED_AT_ISO,
        evaluationAsOfUtcMs: EVAL_AS_OF_MS,
        jsonString: base.bundle.jsonString!,
        provenanceManifest: unconfirmedSidecar,
      });
      expect(unconfirmedSidecarRes.ok).toBe(false);
      expect(unconfirmedSidecarRes.report.errors.some((e) => e.code === 'UNCONFIRMED_DOWNLOAD_TIMESTAMP')).toBe(true);
      expect(unconfirmedSidecarRes.report.ruleChecks.find((r) => r.ruleId === 'R10_COLLECTED_AT_UTC_AND_EVAL_CLOCK')?.status).toBe('FAIL');
    });

    it('marks R01 and R02 FAIL on INVALID_VINTAGE_STATUS and INVALID_RELEASE_STATUS (F3)', () => {
      const base = buildSyntheticNfpE2E();
      const tampered = structuredClone(base.bundle.jsonBundle!) as unknown as Record<string, unknown>;
      const rels = tampered.releases as Array<Record<string, unknown>>;
      rels[0].releaseStatus = 'bogus_release_status';
      (rels[0].revision as Record<string, unknown>).vintageStatus = 'bogus_vintage_status';

      const res = validateBundle({
        datasetId: 'synth-f3',
        generatedAtUtc: CREATED_AT_ISO,
        evaluationAsOfUtcMs: EVAL_AS_OF_MS,
        jsonString: JSON.stringify(tampered),
        provenanceManifest: base.bundle.provenanceManifest!,
      });

      expect(res.ok).toBe(false);
      expect(res.report.errors.some((e) => e.code === 'INVALID_VINTAGE_STATUS')).toBe(true);
      expect(res.report.errors.some((e) => e.code === 'INVALID_RELEASE_STATUS')).toBe(true);
      expect(res.report.ruleChecks.find((r) => r.ruleId === 'R01_VINTAGE_SEPARATION')?.status).toBe('FAIL');
      expect(res.report.ruleChecks.find((r) => r.ruleId === 'R02_NO_REVISED_OVER_FIRST_RELEASE')?.status).toBe('FAIL');
    });
  });

  describe('6. Engine dry-run policies (initial_release_only vs latest_revision) & F6', () => {
    it('supports configurable engineRevisionPolicy in validateBundle with deterministic initial_release_only default (F6)', () => {
      const res = buildSyntheticNfpE2E({ includeForecasts: true, runEngineDryRun: true });
      expect(res.validation.engineDryRunResult?.ok).toBe(true);
      // Explicit deterministic default when engineRevisionPolicy is omitted
      expect(res.validation.engineDryRunResult?.revisionPolicy).toBe('initial_release_only');
      expect(res.validation.engineDryRunResult?.evaluatedRecords[0].actualValue).toBe(200);

      // Configured latest_revision policy directly via validateBundle
      const latestVal = validateBundle({
        datasetId: 'synth-f6-latest',
        generatedAtUtc: CREATED_AT_ISO,
        evaluationAsOfUtcMs: EVAL_AS_OF_MS,
        jsonString: res.bundle.jsonString!,
        csvBundle: res.bundle.csvBundle!,
        provenanceManifest: res.bundle.provenanceManifest!,
        runEngineDryRun: true,
        engineRevisionPolicy: 'latest_revision',
      });
      expect(latestVal.ok).toBe(true);
      expect(latestVal.engineDryRunResult?.revisionPolicy).toBe('latest_revision');
      expect(latestVal.engineDryRunResult?.evaluatedRecords[0].actualValue).toBe(225);

      // Confirm parity with direct runHistoricalBacktest call
      const directLatest = runHistoricalBacktest(res.validation.jsonImportResult.dataset!, {
        evaluationAsOfUtcMs: EVAL_AS_OF_MS,
        revisionPolicy: 'latest_revision',
        requireProvenance: true,
        allowScheduledAnchorFallback: false,
      });
      expect(directLatest.ok).toBe(true);
      expect(latestVal.engineDryRunResult?.evaluatedRecords[0].actualValue).toBe(
        directLatest.evaluatedRecords[0].actualValue,
      );
    });
  });

  describe('7. Blocking sidecar integrity repairs (N2-A & N2-B)', () => {
    it('accepts valid sidecar entry and rejects orphan, empty, duplicate, and releaseId-mismatched entries (N2-A)', () => {
      const base = buildSyntheticNfpE2E();
      expect(base.validation.ok).toBe(true);

      // Orphan sidecar entry referencing nonexistent snapshot must fail
      const orphanManifest = structuredClone(base.bundle.provenanceManifest!);
      orphanManifest.anchorPriceSidecar.push({
        ...orphanManifest.anchorPriceSidecar[0],
        snapshotId: 'snap_ORPHAN_DOES_NOT_EXIST_eurusd',
        releaseId: 'usd-nfp__2099-01',
      });
      const orphanRes = validateBundle({
        datasetId: 'synth-n2a-orphan',
        generatedAtUtc: CREATED_AT_ISO,
        evaluationAsOfUtcMs: EVAL_AS_OF_MS,
        jsonString: base.bundle.jsonString!,
        provenanceManifest: orphanManifest,
      });
      expect(orphanRes.ok).toBe(false);
      expect(
        orphanRes.report.errors.some(
          (e) =>
            e.code === 'ORPHAN_SIDECAR_ENTRY' &&
            e.entityId === 'snap_ORPHAN_DOES_NOT_EXIST_eurusd',
        ),
      ).toBe(true);
      expect(
        orphanRes.report.ruleChecks.find((r) => r.ruleId === 'R07_P_PRE_MAPPED_TO_PRICE_AT_RELEASE')?.status,
      ).toBe('FAIL');
      expect(
        orphanRes.report.ruleChecks.find((r) => r.ruleId === 'R08_COMPLETED_POST_EVENT_BARS')?.status,
      ).toBe('FAIL');

      // Orphan sidecar entry must fail even when dataset has zero marketSnapshots
      const emptySnapJson = structuredClone(base.bundle.jsonBundle!);
      emptySnapJson.marketSnapshots = [];
      const orphanOnEmptyRes = validateBundle({
        datasetId: 'synth-n2a-orphan-empty',
        generatedAtUtc: CREATED_AT_ISO,
        evaluationAsOfUtcMs: EVAL_AS_OF_MS,
        jsonString: JSON.stringify(emptySnapJson),
        provenanceManifest: base.bundle.provenanceManifest!,
      });
      expect(orphanOnEmptyRes.ok).toBe(false);
      expect(orphanOnEmptyRes.report.errors.some((e) => e.code === 'ORPHAN_SIDECAR_ENTRY')).toBe(true);

      // Duplicate sidecar entry must fail
      const dupManifest = structuredClone(base.bundle.provenanceManifest!);
      dupManifest.anchorPriceSidecar.push(structuredClone(dupManifest.anchorPriceSidecar[0]));
      const dupRes = validateBundle({
        datasetId: 'synth-n2a-duplicate',
        generatedAtUtc: CREATED_AT_ISO,
        evaluationAsOfUtcMs: EVAL_AS_OF_MS,
        jsonString: base.bundle.jsonString!,
        provenanceManifest: dupManifest,
      });
      expect(dupRes.ok).toBe(false);
      expect(dupRes.report.errors.some((e) => e.code === 'DUPLICATE_SIDECAR_ENTRY')).toBe(true);

      // Empty snapshotId must fail
      const emptyIdManifest = structuredClone(base.bundle.provenanceManifest!);
      emptyIdManifest.anchorPriceSidecar.push({
        ...emptyIdManifest.anchorPriceSidecar[0],
        snapshotId: '   ',
      });
      const emptyIdRes = validateBundle({
        datasetId: 'synth-n2a-empty-id',
        generatedAtUtc: CREATED_AT_ISO,
        evaluationAsOfUtcMs: EVAL_AS_OF_MS,
        jsonString: base.bundle.jsonString!,
        provenanceManifest: emptyIdManifest,
      });
      expect(emptyIdRes.ok).toBe(false);
      expect(emptyIdRes.report.errors.some((e) => e.code === 'INVALID_SIDECAR_SNAPSHOT_ID')).toBe(true);

      // releaseId mismatch between sidecar entry and dataset snapshot must fail
      const mismatchRelManifest = structuredClone(base.bundle.provenanceManifest!);
      mismatchRelManifest.anchorPriceSidecar[0].releaseId = 'usd-nfp__2024-02';
      const mismatchRelRes = validateBundle({
        datasetId: 'synth-n2a-release-mismatch',
        generatedAtUtc: CREATED_AT_ISO,
        evaluationAsOfUtcMs: EVAL_AS_OF_MS,
        jsonString: base.bundle.jsonString!,
        provenanceManifest: mismatchRelManifest,
      });
      expect(mismatchRelRes.ok).toBe(false);
      expect(mismatchRelRes.report.errors.some((e) => e.code === 'SIDECAR_RELEASE_ID_MISMATCH')).toBe(true);
    });

    it('rejects null P_pre with populated bar bounds and passes when both bounds are null (N2-B)', () => {
      const base = buildSyntheticNfpE2E();
      const nullPreJson = structuredClone(base.bundle.jsonBundle!);
      nullPreJson.marketSnapshots[0].priceAtRelease = null;

      // Null P_pre with both bar bounds null passes when otherwise valid
      const validNullManifest = structuredClone(base.bundle.provenanceManifest!);
      validNullManifest.anchorPriceSidecar[0].preReleaseReferencePrice_P_pre = null;
      validNullManifest.anchorPriceSidecar[0].preReleaseBarStartUtc = null;
      validNullManifest.anchorPriceSidecar[0].preReleaseBarEndUtc = null;
      const validNullRes = validateBundle({
        datasetId: 'synth-n2b-null-ok',
        generatedAtUtc: CREATED_AT_ISO,
        evaluationAsOfUtcMs: EVAL_AS_OF_MS,
        jsonString: JSON.stringify(nullPreJson),
        provenanceManifest: validNullManifest,
      });
      expect(validNullRes.ok).toBe(true);
      expect(validNullRes.report.errors).toEqual([]);

      // Null P_pre with BOTH bar timestamps populated must fail
      const bothBoundsManifest = structuredClone(base.bundle.provenanceManifest!);
      bothBoundsManifest.anchorPriceSidecar[0].preReleaseReferencePrice_P_pre = null;
      bothBoundsManifest.anchorPriceSidecar[0].preReleaseBarStartUtc = '2024-02-02T13:29:00Z';
      bothBoundsManifest.anchorPriceSidecar[0].preReleaseBarEndUtc = '2024-02-02T13:30:00Z';
      const bothBoundsRes = validateBundle({
        datasetId: 'synth-n2b-both-bounds',
        generatedAtUtc: CREATED_AT_ISO,
        evaluationAsOfUtcMs: EVAL_AS_OF_MS,
        jsonString: JSON.stringify(nullPreJson),
        provenanceManifest: bothBoundsManifest,
      });
      expect(bothBoundsRes.ok).toBe(false);
      expect(
        bothBoundsRes.report.errors.some((e) => e.code === 'INVALID_PRE_RELEASE_BAR_WINDOW'),
      ).toBe(true);
      expect(
        bothBoundsRes.report.ruleChecks.find((r) => r.ruleId === 'R07_P_PRE_MAPPED_TO_PRICE_AT_RELEASE')?.status,
      ).toBe('FAIL');

      // Null P_pre with only one bar boundary populated must fail
      const oneBoundManifest = structuredClone(base.bundle.provenanceManifest!);
      oneBoundManifest.anchorPriceSidecar[0].preReleaseReferencePrice_P_pre = null;
      oneBoundManifest.anchorPriceSidecar[0].preReleaseBarStartUtc = '2024-02-02T13:29:00Z';
      oneBoundManifest.anchorPriceSidecar[0].preReleaseBarEndUtc = null;
      const oneBoundRes = validateBundle({
        datasetId: 'synth-n2b-one-bound',
        generatedAtUtc: CREATED_AT_ISO,
        evaluationAsOfUtcMs: EVAL_AS_OF_MS,
        jsonString: JSON.stringify(nullPreJson),
        provenanceManifest: oneBoundManifest,
      });
      expect(oneBoundRes.ok).toBe(false);
      expect(
        oneBoundRes.report.errors.some((e) => e.code === 'INVALID_PRE_RELEASE_BAR_WINDOW'),
      ).toBe(true);

      // Valid non-null P_pre with valid bar boundaries still passes
      expect(base.validation.ok).toBe(true);

      // Non-null P_pre with inverted bar boundaries (start >= end) must fail
      const invertedManifest = structuredClone(base.bundle.provenanceManifest!);
      invertedManifest.anchorPriceSidecar[0].preReleaseBarStartUtc = '2024-02-02T13:30:00Z';
      invertedManifest.anchorPriceSidecar[0].preReleaseBarEndUtc = '2024-02-02T13:29:00Z';
      const invertedRes = validateBundle({
        datasetId: 'synth-n2b-inverted',
        generatedAtUtc: CREATED_AT_ISO,
        evaluationAsOfUtcMs: EVAL_AS_OF_MS,
        jsonString: base.bundle.jsonString!,
        provenanceManifest: invertedManifest,
      });
      expect(invertedRes.ok).toBe(false);
      expect(
        invertedRes.report.errors.some((e) => e.code === 'INVALID_PRE_RELEASE_BAR_WINDOW'),
      ).toBe(true);
    });

    it('Step 4.7.3.12: enforces empty-release rejection, safe direct-builder default provenance, null-safe provenance arrays, and mandatory/legacy provenance verification', () => {
      const base = buildSyntheticNfpE2E();

      // Empty releases array rejected by bundleBuilder.ts
      const emptyBundle = buildSchemaV1Bundle({
        datasetId: 's47312-empty',
        createdAtUtc: CREATED_AT_ISO,
        evaluationAsOfUtc: EVAL_AS_OF_ISO,
        containsRealObservations: false,
        releases: [],
        matchedTimestamps: [],
        forecasts: [],
        marketSnapshots: [],
        sidecarEntries: [],
        rawSourceFiles: [],
      });
      expect(emptyBundle.ok).toBe(false);
      expect(emptyBundle.issues.some((i) => i.code === 'EMPTY_RELEASES_COLLECTION')).toBe(true);

      // Non-object entry in releases rejected by bundleBuilder.ts
      const badEntryBundle = buildSchemaV1Bundle({
        datasetId: 's47312-bad-entry',
        createdAtUtc: CREATED_AT_ISO,
        evaluationAsOfUtc: EVAL_AS_OF_ISO,
        containsRealObservations: false,
        releases: [null as unknown as typeof base.norm.releases[number]],
        matchedTimestamps: base.matched.matched,
        forecasts: [],
        marketSnapshots: base.fx.snapshots,
        sidecarEntries: base.fx.sidecarEntries,
        rawSourceFiles: [makeRawMeta({ archiveDownload: makeConfirmedDownload() })],
      });
      expect(badEntryBundle.ok).toBe(false);
      expect(badEntryBundle.issues.some((i) => i.code === 'INVALID_RELEASE_ENTRY')).toBe(true);

      // Omitting releaseProvenance in buildSchemaV1Bundle NEVER fabricates VERIFIED_FIRST_RELEASE
      const directBundle = buildSchemaV1Bundle({
        datasetId: 's47312-direct-default',
        createdAtUtc: CREATED_AT_ISO,
        evaluationAsOfUtc: EVAL_AS_OF_ISO,
        containsRealObservations: false,
        releases: base.norm.releases,
        matchedTimestamps: base.matched.matched,
        forecasts: [],
        marketSnapshots: base.fx.snapshots,
        sidecarEntries: base.fx.sidecarEntries,
        rawSourceFiles: [makeRawMeta({ archiveDownload: makeConfirmedDownload() })],
      });
      expect(directBundle.ok).toBe(true);
      expect(directBundle.provenanceManifest?.releaseProvenanceStatus).toBe('UNVERIFIED_DIRECT_BUILDER');
      expect(directBundle.provenanceManifest?.safeForFirstReleaseBacktest).toBe(false);

      // Null, undefined, primitive, mixed, and malformed entries in rawSourceFiles & anchorPriceSidecar
      const badArrayManifest = structuredClone(base.bundle.provenanceManifest!) as unknown as Record<string, unknown>;
      badArrayManifest.rawSourceFiles = [null, undefined, 'bad', 42, [], { relativePath: '' }];
      badArrayManifest.anchorPriceSidecar = [null, undefined, 'bad', 7, [], { snapshotId: '' }];
      const badArrayRes = validateBundle({
        datasetId: 's47312-bad-arrays',
        generatedAtUtc: CREATED_AT_ISO,
        evaluationAsOfUtcMs: EVAL_AS_OF_MS,
        jsonString: base.bundle.jsonString!,
        provenanceManifest: badArrayManifest as unknown as Parameters<typeof validateBundle>[0]['provenanceManifest'],
      });
      expect(badArrayRes.ok).toBe(false);
      expect(badArrayRes.report.errors.some((e) => e.code === 'INVALID_RAW_SOURCE_FILE_ENTRY')).toBe(true);
      expect(badArrayRes.report.errors.some((e) => e.code === 'INVALID_SIDECAR_ENTRY')).toBe(true);

      // Empty provenance arrays fail closed cleanly without crashing (no TypeError)
      const emptyArraysManifest = structuredClone(base.bundle.provenanceManifest!);
      emptyArraysManifest.rawSourceFiles = [];
      emptyArraysManifest.anchorPriceSidecar = [];
      const emptyArraysRes = validateBundle({
        datasetId: 's47312-empty-arrays',
        generatedAtUtc: CREATED_AT_ISO,
        evaluationAsOfUtcMs: EVAL_AS_OF_MS,
        jsonString: base.bundle.jsonString!,
        provenanceManifest: emptyArraysManifest,
      });
      expect(emptyArraysRes.report.errors.some((e) => e.code === 'MISSING_SIDECAR_ENTRY')).toBe(true);

      // Deleting ALL 4 provenance fields fails by default with MISSING_REQUIRED_PROVENANCE_FIELDS & R13=FAIL
      const strippedAll = structuredClone(base.bundle.provenanceManifest!) as unknown as Record<string, unknown>;
      delete strippedAll.releaseProvenanceStatus;
      delete strippedAll.safeForFirstReleaseBacktest;
      delete strippedAll.allowUnsafeDiagnosticReleasesUsed;
      delete strippedAll.unsafeDiagnosticReleaseInputs;
      const strippedDefaultRes = validateBundle({
        datasetId: 's47312-stripped-default',
        generatedAtUtc: CREATED_AT_ISO,
        evaluationAsOfUtcMs: EVAL_AS_OF_MS,
        jsonString: base.bundle.jsonString!,
        provenanceManifest: strippedAll as unknown as Parameters<typeof validateBundle>[0]['provenanceManifest'],
      });
      expect(strippedDefaultRes.ok).toBe(false);
      expect(strippedDefaultRes.report.errors.some((e) => e.code === 'MISSING_REQUIRED_PROVENANCE_FIELDS')).toBe(true);
      expect(
        strippedDefaultRes.report.ruleChecks.find((r) => r.ruleId === 'R13_VERIFIED_FIRST_RELEASE_PROVENANCE')?.status,
      ).toBe('FAIL');

      // Partial provenance fields fail even with allowLegacyMissingProvenance=true
      const partialManifest = {
        ...strippedAll,
        releaseProvenanceStatus: 'VERIFIED_FIRST_RELEASE',
      };
      const partialLegacyRes = validateBundle({
        datasetId: 's47312-partial-legacy',
        generatedAtUtc: CREATED_AT_ISO,
        evaluationAsOfUtcMs: EVAL_AS_OF_MS,
        jsonString: base.bundle.jsonString!,
        provenanceManifest: partialManifest as unknown as Parameters<typeof validateBundle>[0]['provenanceManifest'],
        allowLegacyMissingProvenance: true,
      });
      expect(partialLegacyRes.ok).toBe(false);
      expect(partialLegacyRes.report.errors.some((e) => e.code === 'MISSING_REQUIRED_PROVENANCE_FIELDS')).toBe(true);

      // allowLegacyMissingProvenance=true succeeds ONLY when all 4 fields are absent,
      // and NEVER produces VERIFIED_FIRST_RELEASE or safeForFirstReleaseBacktest=true
      const legacyRes = validateBundle({
        datasetId: 's47312-legacy-optin',
        generatedAtUtc: CREATED_AT_ISO,
        evaluationAsOfUtcMs: EVAL_AS_OF_MS,
        jsonString: base.bundle.jsonString!,
        provenanceManifest: strippedAll as unknown as Parameters<typeof validateBundle>[0]['provenanceManifest'],
        allowLegacyMissingProvenance: true,
      });
      expect(legacyRes.ok).toBe(true);
      expect(legacyRes.report.releaseProvenanceStatus).toBe('LEGACY_UNVERIFIED_PROVENANCE');
      expect(legacyRes.report.safeForFirstReleaseBacktest).toBe(false);
      expect(legacyRes.report.legacyProvenanceModeUsed).toBe(true);
      expect(legacyRes.report.warnings.some((w) => w.code === 'LEGACY_MISSING_PROVENANCE_OPT_IN')).toBe(true);
      expect(
        legacyRes.report.ruleChecks.find((r) => r.ruleId === 'R13_VERIFIED_FIRST_RELEASE_PROVENANCE')?.status,
      ).toBe('WARN');
    });
  });
});
