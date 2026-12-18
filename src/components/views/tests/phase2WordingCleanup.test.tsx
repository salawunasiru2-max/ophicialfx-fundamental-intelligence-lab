// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Timestamp } from 'firebase/firestore';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { USD_INDICATOR_REGISTRY } from '../../../data/usdIndicatorRegistry';
import type {
  AccuracySummaryDoc,
  EconomicReleaseDoc,
  EvaluationRecordDoc,
  MarketSnapshotDoc,
  PreReleaseForecastDoc,
} from '../../../types/macro';
import { AdminOfficialPrefillPanel } from '../AdminOfficialPrefillPanel';
import { StageEAccuracyPanel } from '../StageEAccuracyPanel';
import { StageEEvaluationPanel } from '../StageEEvaluationPanel';
import { StageESnapshotPanel } from '../StageESnapshotPanel';

function makeTimestamp(iso: string): Timestamp {
  const ms = Date.parse(iso);
  return {
    seconds: Math.floor(ms / 1000),
    nanoseconds: (ms % 1000) * 1_000_000,
    toMillis: () => ms,
    toDate: () => new Date(ms),
    isEqual: () => false,
    toJSON: () => ({
      seconds: Math.floor(ms / 1000),
      nanoseconds: 0,
      type: 'timestamp',
    }),
    valueOf: () => String(ms),
  } as unknown as Timestamp;
}

describe('Phase 2 UI wording cleanup', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('uses readable indicator names, units, tier labels, and collection descriptions in StageEEvaluationPanel', () => {
    const lockedForecast: PreReleaseForecastDoc = {
      id: 'researcher-1__usd-cpi-headline__2026-10',
      ownerUid: 'researcher-1',
      indicatorId: 'usd-cpi-headline',
      releaseId: 'usd-cpi-headline__2026-10',
      referencePeriod: '2026-10',
      forecastValue: 0.2,
      forecastRangeLow: 0.1,
      forecastRangeHigh: 0.3,
      economicBias: 'inline',
      usdDirectionPrediction: 'bullish',
      usdPairScope: 'DXY',
      confidenceNote: null,
      lockState: 'locked',
      createdAt: makeTimestamp('2026-11-10T12:00:00Z'),
      updatedAt: makeTimestamp('2026-11-10T12:00:00Z'),
      lockedAt: makeTimestamp('2026-11-10T12:05:00Z'),
    };

    const release: EconomicReleaseDoc = {
      id: 'usd-cpi-headline__2026-10',
      indicatorId: 'usd-cpi-headline',
      indicatorCode: 'CPI-HEADLINE',
      referencePeriod: '2026-10',
      scheduledReleaseUtc: makeTimestamp('2026-11-12T13:30:00Z'),
      sourcePublishedUtc: makeTimestamp('2026-11-12T13:30:00Z'),
      collectedUtc: makeTimestamp('2026-11-12T13:31:00Z'),
      actualValue: 0,
      revisedFromValue: null,
      revisionNumber: 0,
      latestRevisionId: null,
      unitLabel: 'Derived MoM % Change (SA)',
      releaseStatus: 'released',
      sourceUrl: 'https://www.bls.gov/cpi',
      createdAt: makeTimestamp('2026-11-01T12:00:00Z'),
      updatedAt: makeTimestamp('2026-11-12T13:31:00Z'),
    };

    const evalRecord: EvaluationRecordDoc = {
      id: 'researcher-1__usd-cpi-headline__2026-10__rev0__15m',
      ownerUid: 'researcher-1',
      forecastId: lockedForecast.id,
      releaseId: release.id,
      snapshotSource: 'shared',
      snapshotId: null,
      indicatorId: 'usd-cpi-headline',
      evaluationHorizon: '15m',
      economicOutcome: 'incorrect',
      usdReactionOutcome: 'inconclusive',
      economicErrorAmount: 0.2,
      usdHorizonChangePct: null,
      verificationTier: 'admin_verified',
      evaluationSource: 'client_browser',
      evaluatedAt: makeTimestamp('2026-11-12T14:00:00Z'),
      createdAt: makeTimestamp('2026-11-12T14:00:00Z'),
      updatedAt: makeTimestamp('2026-11-12T14:00:00Z'),
    };

    render(
      <StageEEvaluationPanel
        mode="admin"
        currentUid="admin-1"
        lockedForecasts={[lockedForecast]}
        releases={[release]}
        sharedSnapshots={[]}
        evaluationsState={{
          status: 'ready',
          data: [evalRecord],
          fetchedAtIso: '2026-11-12T14:00:00.000Z',
        }}
        isSubmitting={false}
        onRefreshEvaluations={vi.fn()}
        onPersistEvaluation={vi.fn()}
      />,
    );

    expect(
      screen.getByText(/Uses Admin Verified shared market snapshots only/i),
    ).toBeInTheDocument();
    expect(screen.getByText('Forecast Scoring Preview')).toBeInTheDocument();
    expect(screen.getByText('Admin Verified Outcomes')).toBeInTheDocument();
    expect(
      screen.getAllByText(/CPI-HEADLINE — Consumer Price Index — Headline/i)
        .length,
    ).toBeGreaterThanOrEqual(2);
    expect(screen.getByText(/Actual 0 Derived MoM % Change \(SA\)/i)).toBeInTheDocument();
    expect(screen.getByText(/Admin Verified · Client Browser/i)).toBeInTheDocument();

    expect(screen.queryByText(/\/verified_outcomes/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/shared_market_snapshots/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Pure Deterministic Scoring Preview/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/admin_verified/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/forecastValue === null/i)).not.toBeInTheDocument();
  });

  it('uses plain-English awaiting/tier labels and preserves timestamp fallback disclosures in StageESnapshotPanel', async () => {
    const user = userEvent.setup();
    const release: EconomicReleaseDoc = {
      id: 'usd-cpi-headline__2026-10',
      indicatorId: 'usd-cpi-headline',
      indicatorCode: 'CPI-HEADLINE',
      referencePeriod: '2026-10',
      scheduledReleaseUtc: makeTimestamp('2026-11-12T13:30:00Z'),
      sourcePublishedUtc: null,
      collectedUtc: null,
      actualValue: null,
      revisedFromValue: null,
      revisionNumber: 0,
      latestRevisionId: null,
      unitLabel: 'Derived MoM % Change (SA)',
      releaseStatus: 'scheduled',
      sourceUrl: null,
      createdAt: makeTimestamp('2026-11-01T12:00:00Z'),
      updatedAt: makeTimestamp('2026-11-01T12:00:00Z'),
    };

    const snapshot: MarketSnapshotDoc = {
      id: 'shared__usd-cpi-headline__2026-10__DXY',
      ownerUid: 'admin-1',
      releaseId: 'usd-cpi-headline__2026-10',
      indicatorId: 'usd-cpi-headline',
      pairSymbol: 'DXY',
      verificationStatus: 'admin_verified',
      sourceName: 'ICE Futures',
      sourceUrl: 'https://www.theice.com',
      releaseTimestampUtc: makeTimestamp('2026-11-12T13:30:00Z'),
      collectedUtc: makeTimestamp('2026-11-12T13:31:00Z'),
      priceAtRelease: 105.2,
      priceAt15m: null,
      priceAt30m: null,
      priceAt1h: null,
      priceAt4h: null,
      createdAt: makeTimestamp('2026-11-12T13:31:00Z'),
      updatedAt: makeTimestamp('2026-11-12T13:31:00Z'),
    };

    render(
      <StageESnapshotPanel
        mode="admin"
        currentUid="admin-1"
        releases={[release]}
        primarySnapshotsState={{
          status: 'ready',
          data: [snapshot],
          fetchedAtIso: '2026-11-12T13:35:00.000Z',
        }}
        isSubmitting={false}
        onRefreshSnapshots={vi.fn()}
        onCreateSnapshot={vi.fn()}
        onBackfillSnapshot={vi.fn()}
      />,
    );

    await user.type(
      screen.getByLabelText(/Market Data Source Name/i),
      'ICE Futures',
    );
    await user.type(
      screen.getByLabelText(/Source HTTPS URL/i),
      'https://www.theice.com/dxy',
    );
    await user.type(screen.getByLabelText(/Release \(T0\)/i), '105.2');

    expect(
      screen.getByText(/Admin Verified shared reference · Positive prices or awaiting slots only/i),
    ).toBeInTheDocument();
    expect(screen.getByText('Snapshot Record Preview')).toBeInTheDocument();
    expect(screen.getByText('Shared Reference Snapshot')).toBeInTheDocument();
    expect(screen.getByText('Admin Verified')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Backfill Awaiting Slots/i })).toBeInTheDocument();
    expect(screen.getAllByText('Awaiting').length).toBeGreaterThanOrEqual(1);
    expect(
      screen.getAllByText(/CPI-HEADLINE — Consumer Price Index — Headline/i)
        .length,
    ).toBeGreaterThanOrEqual(1);

    // Timestamp fallback protection remains intact
    expect(
      screen.getByRole('region', {
        name: /Scheduled release timestamp fallback warning/i,
      }),
    ).toBeInTheDocument();

    expect(screen.queryByText(/\/shared_market_snapshots/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/null \(awaiting\)/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Backfill Null Slots/i)).not.toBeInTheDocument();
  });

  it('uses readable collection labels, N/A, and Admin Verified / Personal (Unverified) in StageEAccuracyPanel', () => {
    const verifiedSummary: AccuracySummaryDoc = {
      id: 'verified__shared__ALL_USD__economic_forecast',
      ownerUid: null,
      indicatorScope: 'ALL_USD',
      metricScope: 'economic_forecast',
      verificationTier: 'admin_verified',
      totalEvaluated: 3,
      correctCount: 0,
      incorrectCount: 0,
      inconclusiveCount: 3,
      accuracyRate: null,
      lastComputedUtc: makeTimestamp('2026-11-12T14:00:00Z'),
      updatedAt: makeTimestamp('2026-11-12T14:00:00Z'),
    };

    render(
      <StageEAccuracyPanel
        mode="admin"
        currentUid="admin-1"
        primarySummariesState={{
          status: 'ready',
          data: [verifiedSummary],
          fetchedAtIso: '2026-11-12T14:00:00.000Z',
        }}
        isSubmitting={false}
        onRefreshSummaries={vi.fn()}
        onRecomputeSummaries={vi.fn()}
      />,
    );

    expect(screen.getByText('Admin Verified Accuracy Summaries')).toBeInTheDocument();
    expect(
      screen.getByText(/Computed strictly from Admin Verified outcomes and shared market snapshots/i),
    ).toBeInTheDocument();
    expect(screen.getByText('Admin Verified')).toBeInTheDocument();
    expect(screen.getByText('Shared (All Verified)')).toBeInTheDocument();
    expect(screen.getByText('N/A')).toBeInTheDocument();

    expect(screen.queryByText(/\/verified_accuracy_summaries/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/\/verified_outcomes/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/null \(N\/A\)/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/admin_verified/i)).not.toBeInTheDocument();
  });

  it('preserves Admin ADP manual diagnostics without backtick artifacts in AdminOfficialPrefillPanel', () => {
    const adpRelease: EconomicReleaseDoc = {
      id: 'usd-adp__2026-10',
      indicatorId: 'usd-adp',
      indicatorCode: 'ADP-EMP',
      referencePeriod: '2026-10',
      scheduledReleaseUtc: makeTimestamp('2026-11-04T13:15:00Z'),
      sourcePublishedUtc: null,
      collectedUtc: null,
      actualValue: null,
      revisedFromValue: null,
      revisionNumber: 0,
      latestRevisionId: null,
      unitLabel: 'Thousands of Jobs (MoM Change)',
      releaseStatus: 'scheduled',
      sourceUrl: null,
      createdAt: makeTimestamp('2026-10-01T12:00:00Z'),
      updatedAt: makeTimestamp('2026-10-01T12:00:00Z'),
    };

    render(
      <AdminOfficialPrefillPanel
        selectedRelease={adpRelease}
        activeUid="admin-1"
        workspaceEpoch={1}
        isDisabled={false}
        onApplyPrefill={vi.fn()}
      />,
    );

    expect(
      screen.getByText(/Manual Admin Entry Required \(ADP_MANUAL_RELEASE_ENTRY\)/i),
    ).toBeInTheDocument();
  });

  it('removes hardcoded 22-Indicator count, raw Firestore paths, literal backticks, and informal Personal Evals from target view sources', () => {
    const rootDir = process.cwd();
    const adminViewSrc = readFileSync(
      resolve(rootDir, 'src/components/views/AdminReleaseManagementView.tsx'),
      'utf8',
    );
    const workspaceViewSrc = readFileSync(
      resolve(rootDir, 'src/components/views/ForecastWorkspaceView.tsx'),
      'utf8',
    );
    const prefillPanelSrc = readFileSync(
      resolve(rootDir, 'src/components/views/AdminOfficialPrefillPanel.tsx'),
      'utf8',
    );

    expect(adminViewSrc).toContain(
      `USD Macro Indicator ({USD_INDICATOR_REGISTRY.length}-Indicator Registry)`,
    );
    expect(USD_INDICATOR_REGISTRY.length).toBeGreaterThan(0);
    expect(adminViewSrc).not.toContain('22-Indicator Registry');
    expect(adminViewSrc).not.toContain('/economic_releases');
    expect(adminViewSrc).not.toContain('/ECONOMIC_RELEASES');
    expect(adminViewSrc).not.toContain('/revisions/rev-');
    expect(adminViewSrc).not.toContain('`scheduledReleaseUtc`');
    expect(adminViewSrc).not.toContain('`actualValue: null`');

    expect(workspaceViewSrc).toContain('Personal Evaluations:');
    expect(workspaceViewSrc).toContain('personal evaluations');
    expect(workspaceViewSrc).not.toContain('Personal Evals');
    expect(workspaceViewSrc).not.toContain('personal evals');
    expect(workspaceViewSrc).not.toContain('/pre_release_forecasts');
    expect(workspaceViewSrc).not.toContain('/PRE_RELEASE_FORECASTS');
    expect(workspaceViewSrc).not.toContain('preserve numeric zero cleanly');

    expect(prefillPanelSrc).not.toContain('`X`');
    expect(prefillPanelSrc).not.toContain('numeric `0`');
  });
});
