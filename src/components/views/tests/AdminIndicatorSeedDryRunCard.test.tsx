// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdminAccessStatus } from '../../../contexts/AuthContext';
import type { IndicatorSeedPlan } from '../../../services/adminIndicatorSeedService';

interface MockAuthState {
  user: { uid: string; email: string; displayName: string } | null;
  isAuthReady: boolean;
  isAuthenticated: boolean;
  isEmailVerified: boolean;
  isAdmin: boolean;
  adminStatus: AdminAccessStatus;
  adminError: string | null;
  authError: string | null;
  isConfigured: boolean;
  isSigningIn: boolean;
  isRefreshingAccess: boolean;
  signIn: ReturnType<typeof vi.fn>;
  signOut: ReturnType<typeof vi.fn>;
  refreshAccessStatus: ReturnType<typeof vi.fn>;
}

const hoisted = vi.hoisted(() => {
  const defaultAuth: MockAuthState = {
    user: {
      uid: 'admin-uid-1',
      email: 'admin@example.com',
      displayName: 'Lead Admin',
    },
    isAuthReady: true,
    isAuthenticated: true,
    isEmailVerified: true,
    isAdmin: true,
    adminStatus: 'admin',
    adminError: null,
    authError: null,
    isConfigured: true,
    isSigningIn: false,
    isRefreshingAccess: false,
    signIn: vi.fn(),
    signOut: vi.fn(),
    refreshAccessStatus: vi.fn(),
  };

  return {
    authState: { ...defaultAuth },
    defaultAuth,
    mockPlanIndicatorSeedDiffs: vi.fn(),
    mockExecuteIndicatorSeedPlan: vi.fn(),
    mockExecuteControlledUnitLabelSync: vi.fn(),
    mockVerifyAdminSeedAuthorization: vi.fn(),
  };
});

vi.mock('../../../contexts/AuthContext', () => ({
  useAuth: () => hoisted.authState,
}));

vi.mock('../../../lib/firebase', () => ({
  firebaseConfigStatus: { isConfigured: true, missingKeys: [] },
  getFirebaseServices: () => null,
}));

vi.mock('../../../services/adminIndicatorSeedService', async () => {
  const actual = await vi.importActual<
    typeof import('../../../services/adminIndicatorSeedService')
  >('../../../services/adminIndicatorSeedService');
  return {
    ...actual,
    planIndicatorSeedDiffs: hoisted.mockPlanIndicatorSeedDiffs,
    executeIndicatorSeedPlan: hoisted.mockExecuteIndicatorSeedPlan,
    executeControlledUnitLabelSync: hoisted.mockExecuteControlledUnitLabelSync,
    verifyAdminSeedAuthorization: hoisted.mockVerifyAdminSeedAuthorization,
  };
});

import { USD_INDICATOR_REGISTRY } from '../../../data/usdIndicatorRegistry';
import { toComparableIndicatorPayload } from '../../../services/adminIndicatorSeedService';
import { AdminIndicatorSeedDryRunCard } from '../AdminIndicatorSeedDryRunCard';

function makeUnchangedPlan(): IndicatorSeedPlan {
  const entries = USD_INDICATOR_REGISTRY.map((def) => ({
    indicatorId: def.id,
    code: def.code,
    action: 'unchanged' as const,
    proposed: toComparableIndicatorPayload(def),
    diffs: [],
    conflictReason: null,
  }));

  return {
    checkedAtIso: '2026-12-14T13:55:00.000Z',
    authorizedByUid: 'admin-uid-1',
    existingDocCount: 22,
    toCreate: [],
    toUpdate: [],
    unchanged: entries,
    conflicts: [],
    entries,
  };
}

function makeNineUpdatePlan(): IndicatorSeedPlan {
  const oldLabels: Record<string, string> = {
    'usd-jolts-hires': 'Millions of Hires / Rate (%)',
    'usd-jolts-quits': 'Millions of Quits / Rate (%)',
    'usd-pce-core': 'Index / % Change (MoM, YoY)',
    'usd-ahe': 'USD / % Change (MoM, YoY)',
    'usd-cpi-headline': 'Index / % Change (MoM, YoY)',
    'usd-cpi-core': 'Index / % Change (MoM, YoY)',
    'usd-ppi-headline': 'Index / % Change (MoM, YoY)',
    'usd-ppi-core': 'Index / % Change (MoM, YoY)',
    'usd-pce-headline': 'Index / % Change (MoM, YoY)',
  };

  const entries = USD_INDICATOR_REGISTRY.map((def) => {
    const proposed = toComparableIndicatorPayload(def);
    const oldLabel = oldLabels[def.id];
    if (oldLabel) {
      return {
        indicatorId: def.id,
        code: def.code,
        action: 'update' as const,
        proposed,
        diffs: [
          {
            field: 'unitLabel' as const,
            existingValue: oldLabel,
            proposedValue: def.unitLabel,
          },
        ],
        conflictReason: null,
      };
    }
    return {
      indicatorId: def.id,
      code: def.code,
      action: 'unchanged' as const,
      proposed,
      diffs: [],
      conflictReason: null,
    };
  });

  return {
    checkedAtIso: '2026-12-14T13:50:00.000Z',
    authorizedByUid: 'admin-uid-1',
    existingDocCount: 22,
    toCreate: [],
    toUpdate: entries.filter((e) => e.action === 'update'),
    unchanged: entries.filter((e) => e.action === 'unchanged'),
    conflicts: [],
    entries,
  };
}

function makeSixUpdatePlan(): IndicatorSeedPlan {
  const oldLabels: Record<string, string> = {
    'usd-ahe': 'USD / % Change (MoM, YoY)',
    'usd-cpi-headline': 'Index / % Change (MoM, YoY)',
    'usd-cpi-core': 'Index / % Change (MoM, YoY)',
    'usd-ppi-headline': 'Index / % Change (MoM, YoY)',
    'usd-ppi-core': 'Index / % Change (MoM, YoY)',
    'usd-pce-headline': 'Index / % Change (MoM, YoY)',
  };

  const entries = USD_INDICATOR_REGISTRY.map((def) => {
    const proposed = toComparableIndicatorPayload(def);
    const oldLabel = oldLabels[def.id];
    if (oldLabel) {
      return {
        indicatorId: def.id,
        code: def.code,
        action: 'update' as const,
        proposed,
        diffs: [
          {
            field: 'unitLabel' as const,
            existingValue: oldLabel,
            proposedValue: def.unitLabel,
          },
        ],
        conflictReason: null,
      };
    }
    return {
      indicatorId: def.id,
      code: def.code,
      action: 'unchanged' as const,
      proposed,
      diffs: [],
      conflictReason: null,
    };
  });

  return {
    checkedAtIso: '2026-12-15T13:50:00.000Z',
    authorizedByUid: 'admin-uid-1',
    existingDocCount: 22,
    toCreate: [],
    toUpdate: entries.filter((e) => e.action === 'update'),
    unchanged: entries.filter((e) => e.action === 'unchanged'),
    conflicts: [],
    entries,
  };
}

describe('AdminIndicatorSeedDryRunCard — Apply 9 Updates Workflow', () => {
  beforeEach(() => {
    hoisted.authState = { ...hoisted.defaultAuth };
    hoisted.mockPlanIndicatorSeedDiffs.mockReset();
    hoisted.mockExecuteIndicatorSeedPlan.mockReset();
    hoisted.mockExecuteControlledUnitLabelSync.mockReset();
    hoisted.mockVerifyAdminSeedAuthorization.mockReset();
  });

  afterEach(() => {
    cleanup();
  });

  it('does not render for non-admin or unauthenticated users', () => {
    hoisted.authState = {
      ...hoisted.defaultAuth,
      isAdmin: false,
      adminStatus: 'missing',
    };
    const { container } = render(<AdminIndicatorSeedDryRunCard />);
    expect(container.firstChild).toBeNull();
  });

  it('requires explicit confirmation showing all 9 exact changes, does not trigger Create 22 Indicators, shows per-doc success, and refreshes preview', async () => {
    const user = userEvent.setup();
    hoisted.mockPlanIndicatorSeedDiffs
      .mockResolvedValueOnce({ status: 'ready', plan: makeNineUpdatePlan() })
      .mockResolvedValueOnce({ status: 'ready', plan: makeUnchangedPlan() });

    hoisted.mockExecuteControlledUnitLabelSync.mockResolvedValueOnce({
      executed: true,
      aborted: false,
      reason: 'success',
      message:
        'Synchronized unitLabel on all 9 allowlisted indicators and verified each document from the Firestore server.',
      checkedAtIso: '2026-12-14T13:55:00.000Z',
      changes: [],
      documentResults: [
        {
          indicatorId: 'usd-jolts-hires',
          code: 'JOLTS-HIRES',
          previousUnitLabel: 'Millions of Hires / Rate (%)',
          newUnitLabel: 'Millions of Hires',
          status: 'updated',
          verifiedOnServer: true,
          message: 'Updated unitLabel to "Millions of Hires" and verified on server.',
        },
        {
          indicatorId: 'usd-jolts-quits',
          code: 'JOLTS-QUITS',
          previousUnitLabel: 'Millions of Quits / Rate (%)',
          newUnitLabel: 'Millions of Quits',
          status: 'updated',
          verifiedOnServer: true,
          message: 'Updated unitLabel to "Millions of Quits" and verified on server.',
        },
        {
          indicatorId: 'usd-pce-core',
          code: 'PCE-CORE',
          previousUnitLabel: 'Index / % Change (MoM, YoY)',
          newUnitLabel: 'MoM % Change (Non-Annualized, SA)',
          status: 'updated',
          verifiedOnServer: true,
          message:
            'Updated unitLabel to "MoM % Change (Non-Annualized, SA)" and verified on server.',
        },
        {
          indicatorId: 'usd-ahe',
          code: 'AHE',
          previousUnitLabel: 'USD / % Change (MoM, YoY)',
          newUnitLabel: 'Derived MoM % Change (SA)',
          status: 'updated',
          verifiedOnServer: true,
          message: 'Updated unitLabel to "Derived MoM % Change (SA)" and verified on server.',
        },
        {
          indicatorId: 'usd-cpi-headline',
          code: 'CPI-HEADLINE',
          previousUnitLabel: 'Index / % Change (MoM, YoY)',
          newUnitLabel: 'Derived MoM % Change (SA)',
          status: 'updated',
          verifiedOnServer: true,
          message: 'Updated unitLabel to "Derived MoM % Change (SA)" and verified on server.',
        },
        {
          indicatorId: 'usd-cpi-core',
          code: 'CPI-CORE',
          previousUnitLabel: 'Index / % Change (MoM, YoY)',
          newUnitLabel: 'Derived MoM % Change (SA)',
          status: 'updated',
          verifiedOnServer: true,
          message: 'Updated unitLabel to "Derived MoM % Change (SA)" and verified on server.',
        },
        {
          indicatorId: 'usd-ppi-headline',
          code: 'PPI-HEADLINE',
          previousUnitLabel: 'Index / % Change (MoM, YoY)',
          newUnitLabel: 'Derived MoM % Change (SA)',
          status: 'updated',
          verifiedOnServer: true,
          message: 'Updated unitLabel to "Derived MoM % Change (SA)" and verified on server.',
        },
        {
          indicatorId: 'usd-ppi-core',
          code: 'PPI-CORE',
          previousUnitLabel: 'Index / % Change (MoM, YoY)',
          newUnitLabel: 'Derived MoM % Change (SA)',
          status: 'updated',
          verifiedOnServer: true,
          message: 'Updated unitLabel to "Derived MoM % Change (SA)" and verified on server.',
        },
        {
          indicatorId: 'usd-pce-headline',
          code: 'PCE-HEADLINE',
          previousUnitLabel: 'Index / % Change (MoM, YoY)',
          newUnitLabel: 'MoM % Change (Non-Annualized, SA)',
          status: 'updated',
          verifiedOnServer: true,
          message:
            'Updated unitLabel to "MoM % Change (Non-Annualized, SA)" and verified on server.',
        },
      ],
    });

    render(<AdminIndicatorSeedDryRunCard />);

    // Preview remains strictly read-only
    await user.click(
      screen.getByRole('button', { name: /Preview Indicator Seed/i }),
    );
    expect(
      await screen.findByText(/Field-Level Update Differences \(9\)/i),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/READ-ONLY DRY RUN COMPLETE · NO WRITES EXECUTED/i),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Checked: 2026-12-14T13:50:00\.000Z · Existing docs: 22/i),
    ).toBeInTheDocument();
    expect(hoisted.mockExecuteControlledUnitLabelSync).not.toHaveBeenCalled();
    expect(hoisted.mockExecuteIndicatorSeedPlan).not.toHaveBeenCalled();

    // Clicking Apply 9 Updates opens confirmation panel without writing
    await user.click(screen.getByRole('button', { name: /^Apply 9 Updates$/i }));

    const confirmRegion = screen.getByRole('region', {
      name: /Confirm Controlled Unit-Label Synchronization/i,
    });
    expect(within(confirmRegion).getByText('usd-jolts-hires')).toBeInTheDocument();
    expect(within(confirmRegion).getByText('Millions of Hires / Rate (%)')).toBeInTheDocument();
    expect(within(confirmRegion).getByText('Millions of Hires')).toBeInTheDocument();
    expect(within(confirmRegion).getByText('usd-jolts-quits')).toBeInTheDocument();
    expect(within(confirmRegion).getByText('usd-pce-core')).toBeInTheDocument();
    expect(within(confirmRegion).getByText('usd-ahe')).toBeInTheDocument();
    expect(within(confirmRegion).getByText('USD / % Change (MoM, YoY)')).toBeInTheDocument();
    expect(within(confirmRegion).getByText('usd-cpi-headline')).toBeInTheDocument();
    expect(within(confirmRegion).getByText('usd-cpi-core')).toBeInTheDocument();
    expect(within(confirmRegion).getByText('usd-ppi-headline')).toBeInTheDocument();
    expect(within(confirmRegion).getByText('usd-ppi-core')).toBeInTheDocument();
    expect(within(confirmRegion).getByText('usd-pce-headline')).toBeInTheDocument();
    expect(
      within(confirmRegion).getAllByText('Derived MoM % Change (SA)'),
    ).toHaveLength(5);
    expect(
      within(confirmRegion).getAllByText('MoM % Change (Non-Annualized, SA)'),
    ).toHaveLength(2);

    const confirmBtn = within(confirmRegion).getByRole('button', {
      name: /Confirm & Apply 9 Updates/i,
    });
    expect(confirmBtn).toBeDisabled();
    expect(hoisted.mockExecuteControlledUnitLabelSync).not.toHaveBeenCalled();

    // Check explicit confirmation checkbox and submit
    await user.click(within(confirmRegion).getByRole('checkbox'));
    expect(confirmBtn).toBeEnabled();
    await user.click(confirmBtn);

    await waitFor(() => {
      expect(hoisted.mockExecuteControlledUnitLabelSync).toHaveBeenCalledTimes(
        1,
      );
      expect(hoisted.mockExecuteControlledUnitLabelSync).toHaveBeenCalledWith({
        confirmWrite: true,
      });
    });

    expect(hoisted.mockExecuteIndicatorSeedPlan).not.toHaveBeenCalled();
    expect(hoisted.mockVerifyAdminSeedAuthorization).not.toHaveBeenCalled();

    // Per-document success reported & preview refreshed to post-sync verified state
    const statusRegion = await screen.findByRole('status');
    expect(
      within(statusRegion).getByText(/Unit-Label Synchronization Complete/i),
    ).toBeInTheDocument();
    expect(
      within(statusRegion).getByText(/usd-jolts-hires \(JOLTS-HIRES\)/i),
    ).toBeInTheDocument();
    expect(
      within(statusRegion).getByText(/usd-jolts-quits \(JOLTS-QUITS\)/i),
    ).toBeInTheDocument();
    expect(
      within(statusRegion).getByText(/usd-pce-core \(PCE-CORE\)/i),
    ).toBeInTheDocument();
    expect(
      within(statusRegion).getByText(/usd-ahe \(AHE\)/i),
    ).toBeInTheDocument();
    expect(
      within(statusRegion).getByText(/usd-pce-headline \(PCE-HEADLINE\)/i),
    ).toBeInTheDocument();

    await waitFor(() => {
      expect(hoisted.mockPlanIndicatorSeedDiffs).toHaveBeenCalledTimes(2);
    });
    expect(
      await screen.findByText(
        /POST-SYNC COMPARISON COMPLETE · DATABASE VERIFIED/i,
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Checked: 2026-12-14T13:55:00\.000Z · Existing docs: 22/i),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/READ-ONLY DRY RUN COMPLETE · NO WRITES EXECUTED/i),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /^Apply 0 Updates$/i }),
    ).toBeDisabled();
  });

  it('displays 6 across button, confirmation heading, copy, table, and checkbox when latest preview reports 6 validated pending updates and 16 unchanged', async () => {
    const user = userEvent.setup();
    hoisted.mockPlanIndicatorSeedDiffs
      .mockResolvedValueOnce({ status: 'ready', plan: makeSixUpdatePlan() })
      .mockResolvedValueOnce({ status: 'ready', plan: makeUnchangedPlan() });

    hoisted.mockExecuteControlledUnitLabelSync.mockResolvedValueOnce({
      executed: true,
      aborted: false,
      reason: 'success',
      message:
        'Synchronized unitLabel on 6 pending allowlisted indicator(s) and verified all 9 allowlisted documents on the Firestore server.',
      checkedAtIso: '2026-12-15T13:55:00.000Z',
      changes: [],
      documentResults: [
        {
          indicatorId: 'usd-jolts-hires',
          code: 'JOLTS-HIRES',
          previousUnitLabel: 'Millions of Hires',
          newUnitLabel: 'Millions of Hires',
          status: 'skipped',
          verifiedOnServer: true,
          message: 'Already synchronized to "Millions of Hires" on server.',
        },
        {
          indicatorId: 'usd-jolts-quits',
          code: 'JOLTS-QUITS',
          previousUnitLabel: 'Millions of Quits',
          newUnitLabel: 'Millions of Quits',
          status: 'skipped',
          verifiedOnServer: true,
          message: 'Already synchronized to "Millions of Quits" on server.',
        },
        {
          indicatorId: 'usd-pce-core',
          code: 'PCE-CORE',
          previousUnitLabel: 'MoM % Change (Non-Annualized, SA)',
          newUnitLabel: 'MoM % Change (Non-Annualized, SA)',
          status: 'skipped',
          verifiedOnServer: true,
          message:
            'Already synchronized to "MoM % Change (Non-Annualized, SA)" on server.',
        },
        {
          indicatorId: 'usd-ahe',
          code: 'AHE',
          previousUnitLabel: 'USD / % Change (MoM, YoY)',
          newUnitLabel: 'Derived MoM % Change (SA)',
          status: 'updated',
          verifiedOnServer: true,
          message:
            'Updated unitLabel to "Derived MoM % Change (SA)" and verified on server.',
        },
        {
          indicatorId: 'usd-cpi-headline',
          code: 'CPI-HEADLINE',
          previousUnitLabel: 'Index / % Change (MoM, YoY)',
          newUnitLabel: 'Derived MoM % Change (SA)',
          status: 'updated',
          verifiedOnServer: true,
          message:
            'Updated unitLabel to "Derived MoM % Change (SA)" and verified on server.',
        },
        {
          indicatorId: 'usd-cpi-core',
          code: 'CPI-CORE',
          previousUnitLabel: 'Index / % Change (MoM, YoY)',
          newUnitLabel: 'Derived MoM % Change (SA)',
          status: 'updated',
          verifiedOnServer: true,
          message:
            'Updated unitLabel to "Derived MoM % Change (SA)" and verified on server.',
        },
        {
          indicatorId: 'usd-ppi-headline',
          code: 'PPI-HEADLINE',
          previousUnitLabel: 'Index / % Change (MoM, YoY)',
          newUnitLabel: 'Derived MoM % Change (SA)',
          status: 'updated',
          verifiedOnServer: true,
          message:
            'Updated unitLabel to "Derived MoM % Change (SA)" and verified on server.',
        },
        {
          indicatorId: 'usd-ppi-core',
          code: 'PPI-CORE',
          previousUnitLabel: 'Index / % Change (MoM, YoY)',
          newUnitLabel: 'Derived MoM % Change (SA)',
          status: 'updated',
          verifiedOnServer: true,
          message:
            'Updated unitLabel to "Derived MoM % Change (SA)" and verified on server.',
        },
        {
          indicatorId: 'usd-pce-headline',
          code: 'PCE-HEADLINE',
          previousUnitLabel: 'Index / % Change (MoM, YoY)',
          newUnitLabel: 'MoM % Change (Non-Annualized, SA)',
          status: 'updated',
          verifiedOnServer: true,
          message:
            'Updated unitLabel to "MoM % Change (Non-Annualized, SA)" and verified on server.',
        },
      ],
    });

    render(<AdminIndicatorSeedDryRunCard />);

    await user.click(
      screen.getByRole('button', { name: /Preview Indicator Seed/i }),
    );
    expect(
      await screen.findByText(/Field-Level Update Differences \(6\)/i),
    ).toBeInTheDocument();

    const applyButton = screen.getByRole('button', {
      name: /^Apply 6 Updates$/i,
    });
    expect(applyButton).toBeEnabled();
    await user.click(applyButton);

    const confirmRegion = screen.getByRole('region', {
      name: /Confirm Controlled Unit-Label Synchronization/i,
    });
    expect(
      within(confirmRegion).getByRole('heading', {
        name: /Confirm Controlled Unit-Label Synchronization \(6 Pending Documents\)/i,
      }),
    ).toBeInTheDocument();
    expect(
      within(confirmRegion).getByText(
        /re-reads the Firestore indicator catalog from the server.*updates only the unit label and update timestamp on these 6 pending documents\./i,
      ),
    ).toBeInTheDocument();

    // Schema audit table retains exact technical field name `unitLabel`
    expect(within(confirmRegion).getAllByText('unitLabel').length).toBeGreaterThanOrEqual(1);

    // Only the 6 pending indicators are shown in the confirmation table
    expect(within(confirmRegion).getByText('usd-ahe')).toBeInTheDocument();
    expect(within(confirmRegion).getByText('usd-cpi-headline')).toBeInTheDocument();
    expect(within(confirmRegion).getByText('usd-cpi-core')).toBeInTheDocument();
    expect(within(confirmRegion).getByText('usd-ppi-headline')).toBeInTheDocument();
    expect(within(confirmRegion).getByText('usd-ppi-core')).toBeInTheDocument();
    expect(within(confirmRegion).getByText('usd-pce-headline')).toBeInTheDocument();
    expect(within(confirmRegion).queryByText('usd-jolts-hires')).not.toBeInTheDocument();
    expect(within(confirmRegion).queryByText('usd-jolts-quits')).not.toBeInTheDocument();
    expect(within(confirmRegion).queryByText('usd-pce-core')).not.toBeInTheDocument();

    const checkbox = within(confirmRegion).getByRole('checkbox');
    expect(checkbox.parentElement).toHaveTextContent(
      'I confirm updating only the unit label (and update timestamp) on 6 pending documents (usd-ahe, usd-cpi-headline, usd-cpi-core, usd-ppi-headline, usd-ppi-core, usd-pce-headline) in Firestore.',
    );

    const confirmBtn = within(confirmRegion).getByRole('button', {
      name: /^Confirm & Apply 6 Updates$/i,
    });
    expect(confirmBtn).toBeDisabled();
    await user.click(checkbox);
    expect(confirmBtn).toBeEnabled();
    await user.click(confirmBtn);

    await waitFor(() => {
      expect(hoisted.mockExecuteControlledUnitLabelSync).toHaveBeenCalledWith({
        confirmWrite: true,
      });
    });

    await waitFor(() => {
      expect(hoisted.mockPlanIndicatorSeedDiffs).toHaveBeenCalledTimes(2);
    });
    expect(
      await screen.findByText(
        /POST-SYNC COMPARISON COMPLETE · DATABASE VERIFIED/i,
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/READ-ONLY DRY RUN COMPLETE · NO WRITES EXECUTED/i),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('status'),
    ).toHaveTextContent(/Unit-Label Synchronization Complete/i);
    expect(
      screen.getByRole('button', { name: /^Apply 0 Updates$/i }),
    ).toBeDisabled();

    // Starting a new manual preview resets the previous synchronization panel and restores read-only labeling
    hoisted.mockPlanIndicatorSeedDiffs.mockResolvedValueOnce({
      status: 'ready',
      plan: makeUnchangedPlan(),
    });
    await user.click(
      screen.getByRole('button', { name: /Preview Indicator Seed/i }),
    );
    expect(
      await screen.findByText(/READ-ONLY DRY RUN COMPLETE · NO WRITES EXECUTED/i),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/Unit-Label Synchronization Complete/i),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText(/POST-SYNC COMPARISON COMPLETE · DATABASE VERIFIED/i),
    ).not.toBeInTheDocument();
  });

  it('clears stale pre-write comparison data and never shows NO WRITES EXECUTED when automatic post-sync refresh fails', async () => {
    const user = userEvent.setup();
    hoisted.mockPlanIndicatorSeedDiffs
      .mockResolvedValueOnce({ status: 'ready', plan: makeSixUpdatePlan() })
      .mockRejectedValueOnce(new Error('network offline'));

    hoisted.mockExecuteControlledUnitLabelSync.mockResolvedValueOnce({
      executed: true,
      aborted: false,
      reason: 'success',
      message:
        'Synchronized unitLabel on 6 pending allowlisted indicator(s) and verified all 9 allowlisted documents on the Firestore server.',
      checkedAtIso: '2026-12-15T13:55:00.000Z',
      changes: [],
      documentResults: [
        {
          indicatorId: 'usd-ahe',
          code: 'AHE',
          previousUnitLabel: 'USD / % Change (MoM, YoY)',
          newUnitLabel: 'Derived MoM % Change (SA)',
          status: 'updated',
          verifiedOnServer: true,
          message:
            'Updated unitLabel to "Derived MoM % Change (SA)" and verified on server.',
        },
      ],
    });

    render(<AdminIndicatorSeedDryRunCard />);

    await user.click(
      screen.getByRole('button', { name: /Preview Indicator Seed/i }),
    );
    expect(
      await screen.findByText(/Field-Level Update Differences \(6\)/i),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/READ-ONLY DRY RUN COMPLETE · NO WRITES EXECUTED/i),
    ).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /^Apply 6 Updates$/i }));
    const confirmRegion = screen.getByRole('region', {
      name: /Confirm Controlled Unit-Label Synchronization/i,
    });
    await user.click(within(confirmRegion).getByRole('checkbox'));
    await user.click(
      within(confirmRegion).getByRole('button', {
        name: /^Confirm & Apply 6 Updates$/i,
      }),
    );

    const statusRegion = await screen.findByRole('status');
    expect(
      within(statusRegion).getByText(/Unit-Label Synchronization Complete/i),
    ).toBeInTheDocument();

    const refreshStatusRegion = await screen.findByRole('region', {
      name: /Post-Write Comparison Refresh Status/i,
    });
    expect(
      within(refreshStatusRegion).getByText(
        /POST-SYNC COMPARISON REFRESH FAILED · PREVIOUS COMPARISON CLEARED/i,
      ),
    ).toBeInTheDocument();
    expect(
      within(refreshStatusRegion).getByText(
        /Synchronization succeeded, but automatic comparison refresh failed/i,
      ),
    ).toBeInTheDocument();

    // Stale pre-write diff details and dry-run footer must not remain visible
    expect(
      screen.queryByText(/Field-Level Update Differences \(6\)/i),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText(/READ-ONLY DRY RUN COMPLETE · NO WRITES EXECUTED/i),
    ).not.toBeInTheDocument();
  });

  it('blocks the Apply button at 0 Updates when preview detects unapproved updates outside the allowlist', async () => {
    const user = userEvent.setup();
    const sixPlan = makeSixUpdatePlan();
    const driftedNfpEntry = {
      indicatorId: 'usd-nfp',
      code: 'NFP',
      action: 'update' as const,
      proposed: toComparableIndicatorPayload(
        USD_INDICATOR_REGISTRY.find((def) => def.id === 'usd-nfp')!,
      ),
      diffs: [
        {
          field: 'summary' as const,
          existingValue: 'Old summary',
          proposedValue:
            USD_INDICATOR_REGISTRY.find((def) => def.id === 'usd-nfp')!.summary,
        },
      ],
      conflictReason: null,
    };

    const driftedPlan: IndicatorSeedPlan = {
      ...sixPlan,
      entries: sixPlan.entries.map((e) =>
        e.indicatorId === 'usd-nfp' ? driftedNfpEntry : e,
      ),
      toUpdate: [driftedNfpEntry, ...sixPlan.toUpdate],
      unchanged: sixPlan.unchanged.filter((e) => e.indicatorId !== 'usd-nfp'),
    };

    hoisted.mockPlanIndicatorSeedDiffs.mockResolvedValueOnce({
      status: 'ready',
      plan: driftedPlan,
    });

    render(<AdminIndicatorSeedDryRunCard />);
    await user.click(
      screen.getByRole('button', { name: /Preview Indicator Seed/i }),
    );
    expect(
      await screen.findByText(/Field-Level Update Differences \(7\)/i),
    ).toBeInTheDocument();

    expect(
      screen.getByRole('button', { name: /^Apply 0 Updates$/i }),
    ).toBeDisabled();
    expect(hoisted.mockExecuteControlledUnitLabelSync).not.toHaveBeenCalled();
  });

  it('allows cancelling without writing and surfaces per-document failures without refreshing stale preview', async () => {
    const user = userEvent.setup();
    render(<AdminIndicatorSeedDryRunCard />);

    await user.click(screen.getByRole('button', { name: /^Apply 9 Updates$/i }));
    await user.click(screen.getByRole('checkbox'));
    await user.click(screen.getByRole('button', { name: /^Cancel$/i }));
    expect(
      screen.queryByRole('region', {
        name: /Confirm Controlled Unit-Label Synchronization/i,
      }),
    ).not.toBeInTheDocument();
    expect(hoisted.mockExecuteControlledUnitLabelSync).not.toHaveBeenCalled();

    // Now test aborted precondition failure display
    hoisted.mockExecuteControlledUnitLabelSync.mockResolvedValueOnce({
      executed: false,
      aborted: true,
      reason: 'precondition_failed',
      message:
        'Aborted: existing Firestore unitLabel for "usd-pce-core" is "MoM % Change (SA)" instead of expected "Index / % Change (MoM, YoY)".',
      checkedAtIso: '2026-12-14T13:56:00.000Z',
      changes: [],
      documentResults: [
        {
          indicatorId: 'usd-jolts-hires',
          code: 'JOLTS-HIRES',
          previousUnitLabel: null,
          newUnitLabel: 'Millions of Hires',
          status: 'skipped',
          verifiedOnServer: false,
          message: 'Aborted precondition.',
        },
        {
          indicatorId: 'usd-jolts-quits',
          code: 'JOLTS-QUITS',
          previousUnitLabel: null,
          newUnitLabel: 'Millions of Quits',
          status: 'skipped',
          verifiedOnServer: false,
          message: 'Aborted precondition.',
        },
        {
          indicatorId: 'usd-pce-core',
          code: 'PCE-CORE',
          previousUnitLabel: null,
          newUnitLabel: 'MoM % Change (Non-Annualized, SA)',
          status: 'skipped',
          verifiedOnServer: false,
          message: 'Aborted precondition.',
        },
      ],
    });

    await user.click(screen.getByRole('button', { name: /^Apply 9 Updates$/i }));
    await user.click(screen.getByRole('checkbox'));
    await user.click(
      screen.getByRole('button', { name: /Confirm & Apply 9 Updates/i }),
    );

    const alertRegion = await screen.findByRole('alert');
    expect(
      within(alertRegion).getByText(
        /Unit-Label Synchronization Aborted \(No Write Performed\)/i,
      ),
    ).toBeInTheDocument();
    expect(hoisted.mockPlanIndicatorSeedDiffs).not.toHaveBeenCalled();
  });
});
