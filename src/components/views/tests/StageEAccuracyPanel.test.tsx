// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AccuracySummaryDoc, EvaluationRecordDoc } from '../../../types/macro';
import * as forecastScoringEngine from '../../../services/forecastScoringEngine';
import {
  StageEAccuracyPanel,
  computeLivePersonalDerivedData,
} from '../StageEAccuracyPanel';

function makeTs(iso: string) {
  const ms = Date.parse(iso);
  return {
    seconds: Math.floor(ms / 1000),
    nanoseconds: (ms % 1000) * 1_000_000,
    toMillis: () => ms,
  } as unknown as EvaluationRecordDoc['createdAt'];
}

function makePersonalEval(
  overrides: Partial<EvaluationRecordDoc> & Pick<EvaluationRecordDoc, 'id'>,
): EvaluationRecordDoc {
  const ts = makeTs('2026-11-06T14:00:00.000Z');
  return {
    ownerUid: 'researcher-1',
    forecastId: 'researcher-1__usd-nfp__2026-11',
    releaseId: 'usd-nfp__2026-11',
    snapshotSource: 'shared',
    snapshotId: 'usd-nfp__2026-11__DXY',
    indicatorId: 'usd-nfp',
    evaluationHorizon: '15m',
    economicOutcome: 'incorrect',
    usdReactionOutcome: 'incorrect',
    economicErrorAmount: 10,
    usdHorizonChangePct: -0.25,
    verificationTier: 'personal_unverified',
    evaluationSource: 'client_browser',
    evaluatedAt: ts,
    createdAt: ts,
    updatedAt: ts,
    ...overrides,
  };
}

function makeCachedPersonalSummary(
  overrides: Partial<AccuracySummaryDoc> & Pick<AccuracySummaryDoc, 'id'>,
): AccuracySummaryDoc {
  const ts = makeTs('2026-11-06T15:00:00.000Z');
  return {
    ownerUid: 'researcher-1',
    indicatorScope: 'usd-nfp',
    metricScope: 'economic_forecast',
    verificationTier: 'personal_unverified',
    totalEvaluated: 1,
    correctCount: 1,
    incorrectCount: 0,
    inconclusiveCount: 0,
    accuracyRate: 1,
    lastComputedUtc: ts,
    updatedAt: ts,
    ...overrides,
  };
}

describe('StageEAccuracyPanel (Stage E3 Option 1 Regression Suite)', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('1. exposes exact RevisionAggregationPolicy values (latest_revision, initial_release_only) without invalid options and submits both in researcher and admin modes', async () => {
    const user = userEvent.setup();
    const onRecomputeSummaries = vi.fn().mockResolvedValue({
      ok: true,
      committed: true,
      collection: 'personal_accuracy_summaries',
      status: 'updated',
      sourceEvaluationCount: 2,
      summaryCount: 4,
      documents: [],
    });

    const emptyState = {
      status: 'empty' as const,
      data: [] as [],
      fetchedAtIso: '2026-11-01T12:00:00.000Z',
    };

    const { rerender } = render(
      <StageEAccuracyPanel
        mode="researcher"
        currentUid="researcher-1"
        primarySummariesState={emptyState}
        secondaryVerifiedSummariesState={emptyState}
        isSubmitting={false}
        onRefreshSummaries={vi.fn()}
        onRecomputeSummaries={onRecomputeSummaries}
      />,
    );

    const policySelect = screen.getByLabelText(
      /Revision Policy/i,
    ) as HTMLSelectElement;
    const optionValues = Array.from(policySelect.options).map((o) => o.value);
    expect(optionValues).toEqual(['latest_revision', 'initial_release_only']);
    expect(optionValues).not.toContain('all_revisions');
    expect(policySelect.value).toBe('latest_revision');

    // Select initial_release_only and submit in researcher mode
    await user.selectOptions(policySelect, 'initial_release_only');
    expect(policySelect.value).toBe('initial_release_only');

    await user.click(
      screen.getByRole('button', { name: /Recompute Personal Accuracy/i }),
    );
    await user.click(
      screen.getByRole('button', {
        name: /Confirm Recompute Personal Summaries/i,
      }),
    );

    expect(onRecomputeSummaries).toHaveBeenCalledWith({
      expectedOwnerUid: 'researcher-1',
      revisionPolicy: 'initial_release_only',
      includeAllUsdRollup: true,
      confirmWrite: true,
    });
    expect(await screen.findByRole('status')).toHaveTextContent(
      /Updated 4 personal cached summary snapshot\(s\).*not independently server-verified/i,
    );

    // Changing UID resets policy back to latest_revision and clears previous feedback
    rerender(
      <StageEAccuracyPanel
        mode="researcher"
        currentUid="researcher-2"
        primarySummariesState={emptyState}
        secondaryVerifiedSummariesState={emptyState}
        isSubmitting={false}
        onRefreshSummaries={vi.fn()}
        onRecomputeSummaries={onRecomputeSummaries}
      />,
    );
    expect(policySelect.value).toBe('latest_revision');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();

    // Switch to admin mode, toggle groupByOwner, and test initial_release_only
    rerender(
      <StageEAccuracyPanel
        mode="admin"
        currentUid="admin-1"
        primarySummariesState={emptyState}
        isSubmitting={false}
        onRefreshSummaries={vi.fn()}
        onRecomputeSummaries={onRecomputeSummaries}
      />,
    );

    const adminPolicySelect = screen.getByLabelText(
      /Revision Policy/i,
    ) as HTMLSelectElement;
    expect(
      Array.from(adminPolicySelect.options).map((o) => o.value),
    ).toEqual(['latest_revision', 'initial_release_only']);

    await user.selectOptions(adminPolicySelect, 'initial_release_only');
    await user.click(
      screen.getByLabelText(/Group verified summaries by researcher UID/i),
    );
    await user.click(
      screen.getByRole('button', { name: /Recompute Verified Accuracy/i }),
    );
    await user.click(
      screen.getByRole('button', {
        name: /Confirm Recompute Verified Summaries/i,
      }),
    );

    expect(onRecomputeSummaries).toHaveBeenLastCalledWith({
      revisionPolicy: 'initial_release_only',
      includeAllUsdRollup: true,
      groupByOwner: true,
      confirmWrite: true,
    });
  });

  it('2. derives personal accuracy live from evaluations, flags fabricated cached mismatches & missing buckets, and displays honest client-computed disclosures', () => {
    const rev0Eval = makePersonalEval({
      id: 'researcher-1__usd-nfp__2026-11__rev0__15m',
      economicOutcome: 'incorrect',
      usdReactionOutcome: 'incorrect',
    });

    const fabricatedCached = makeCachedPersonalSummary({
      id: 'personal__researcher-1__usd-nfp__economic_forecast',
      totalEvaluated: 1,
      correctCount: 1,
      incorrectCount: 0,
      inconclusiveCount: 0,
      accuracyRate: 1,
    });

    render(
      <StageEAccuracyPanel
        mode="researcher"
        currentUid="researcher-1"
        personalEvaluationsState={{
          status: 'ready',
          data: [rev0Eval],
          fetchedAtIso: '2026-11-06T16:00:00.000Z',
        }}
        primarySummariesState={{
          status: 'ready',
          data: [fabricatedCached],
          fetchedAtIso: '2026-11-06T16:01:00.000Z',
        }}
        isSubmitting={false}
        onRefreshSummaries={vi.fn()}
        onRecomputeSummaries={vi.fn()}
      />,
    );

    // Honest disclosure banner and freshness metadata
    expect(
      screen.getByText(
        /Client-computed personal accuracy — not independently verified by the server/i,
      ),
    ).toBeInTheDocument();
    expect(screen.getByText(/Active Policy: latest_revision/i)).toBeInTheDocument();
    expect(
      screen.getByText(/Evaluations Fetched: 2026-11-06T16:00:00\.000Z/i),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Cached Snapshot Updated: 2026-11-06T15:00:00\.000Z/i),
    ).toBeInTheDocument();

    // Live table shows 0% (incorrect), NEVER promoting fabricated cached 100%
    const liveSection = screen.getByLabelText(
      'Personal Accuracy Summaries (Personal — Unverified)',
    );
    expect(liveSection).toHaveTextContent('0%');
    expect(liveSection).not.toHaveTextContent('100%');

    // Comparison section explicitly marks cached snapshots as Optional · Unverified and flags mismatch/missing buckets
    const comparisonSection = screen.getByLabelText(
      'Cached Personal Summary Snapshot Comparison',
    );
    expect(comparisonSection).toHaveTextContent(
      /Cached Personal Summary Snapshots \(Optional · Unverified\)/i,
    );
    expect(comparisonSection).toHaveTextContent(/Cached Summary Mismatch \(1\)/i);
    expect(comparisonSection).toHaveTextContent(/correctCount, incorrectCount, accuracyRate/i);
    expect(comparisonSection).toHaveTextContent(/Missing Cached Summary Buckets/i);
    expect(liveSection).not.toHaveTextContent(/\badmin_verified\b/i);
    expect(comparisonSection).not.toHaveTextContent(/\badmin_verified\b/i);
  });

  it('3. switches revision policies live (latest_revision vs initial_release_only), flags stale/orphaned cached buckets on empty sets, and reports malformed/isolated skipped records separately', async () => {
    const user = userEvent.setup();

    const rev1Eval = makePersonalEval({
      id: 'researcher-1__usd-nfp__2026-11__rev1__15m',
      economicOutcome: 'correct',
      usdReactionOutcome: 'correct',
    });
    const wrongOwnerEval = makePersonalEval({
      id: 'researcher-2__usd-nfp__2026-11__rev0__15m',
      ownerUid: 'researcher-2',
      forecastId: 'researcher-2__usd-nfp__2026-11',
      economicOutcome: 'incorrect',
    });
    const wrongTierEval = makePersonalEval({
      id: 'researcher-1__usd-nfp__2026-11__rev0__30m',
      evaluationHorizon: '30m',
      verificationTier: 'admin_verified',
      economicOutcome: 'incorrect',
    });
    const cachedRev1Summary = makeCachedPersonalSummary({
      id: 'personal__researcher-1__usd-nfp__economic_forecast',
      totalEvaluated: 1,
      correctCount: 1,
      incorrectCount: 0,
      accuracyRate: 1,
    });

    render(
      <StageEAccuracyPanel
        mode="researcher"
        currentUid="researcher-1"
        personalEvaluationsState={{
          status: 'ready',
          data: [rev1Eval, wrongOwnerEval, wrongTierEval],
          excludedMalformedCount: 1,
          excludedMalformedIds: ['upstream-missing-id-doc'],
          fetchedAtIso: '2026-11-06T16:00:00.000Z',
        }}
        primarySummariesState={{
          status: 'ready',
          data: [cachedRev1Summary],
          fetchedAtIso: '2026-11-06T16:01:00.000Z',
        }}
        isSubmitting={false}
        onRefreshSummaries={vi.fn()}
        onRecomputeSummaries={vi.fn()}
      />,
    );

    // Malformed & isolated records surfaced honestly (1 upstream + 2 local isolated = 3 skipped; raw = 4; econ agg = 1)
    expect(
      screen.getByText(
        /3 malformed, mismatched-ID, or isolated evaluation record\(s\) skipped from aggregation/i,
      ),
    ).toBeInTheDocument();
    expect(screen.getByText(/upstream-missing-id-doc/i)).toBeInTheDocument();

    // Under latest_revision, live accuracy is 100% and rev1 matches cached summary
    const liveSection = screen.getByLabelText(
      'Personal Accuracy Summaries (Personal — Unverified)',
    );
    expect(liveSection).toHaveTextContent('100%');

    // Switch to initial_release_only -> rev1 excluded -> live is empty, cached summary becomes stale/orphaned
    const policySelect = screen.getByLabelText(/Revision Policy/i);
    await user.selectOptions(policySelect, 'initial_release_only');

    expect(
      screen.getByText(
        /No valid personal evaluation records match Initial Release Only \(rev0\)/i,
      ),
    ).toBeInTheDocument();
    const comparisonSection = screen.getByLabelText(
      'Cached Personal Summary Snapshot Comparison',
    );
    expect(comparisonSection).toHaveTextContent(
      /Stale \/ Orphaned Cached Summary Buckets \(1\)/i,
    );
    expect(comparisonSection).toHaveTextContent('100%');
    expect(liveSection).not.toHaveTextContent('100%');
  });

  it('4. clamps validRecordCount to zero so it never becomes negative (F-16)', () => {
    const validEval = makePersonalEval({
      id: 'researcher-1__usd-nfp__2026-11__rev0__15m',
    });

    vi.spyOn(
      forecastScoringEngine,
      'aggregateAccuracySummariesWithDiagnostics',
    ).mockReturnValueOnce({
      buckets: [],
      diagnostics: {
        economic: {
          selectedCount: 0,
          skippedMalformedCount: 5,
          skippedMalformedIds: ['a', 'b', 'c', 'd', 'e'],
          skippedByRevisionPolicyCount: 0,
          supersededByNewerRevisionCount: 0,
        },
        usdReaction: {
          selectedCount: 0,
          skippedMalformedCount: 5,
          skippedMalformedIds: ['a', 'b', 'c', 'd', 'e'],
          skippedByRevisionPolicyCount: 0,
          supersededByNewerRevisionCount: 0,
        },
      },
    } as unknown as ReturnType<
      typeof forecastScoringEngine.aggregateAccuracySummariesWithDiagnostics
    >);

    const result = computeLivePersonalDerivedData(
      {
        status: 'ready',
        data: [validEval],
        fetchedAtIso: '2026-11-06T16:00:00.000Z',
      },
      'researcher-1',
      'latest_revision',
    );

    expect(result.validRecordCount).toBe(0);
    expect(result.validRecordCount).toBeGreaterThanOrEqual(0);
  });
});
