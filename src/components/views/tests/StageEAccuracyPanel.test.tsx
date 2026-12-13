// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { StageEAccuracyPanel } from '../StageEAccuracyPanel';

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
      /Recomputed 4 personal unverified accuracy summaries/i,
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
});
