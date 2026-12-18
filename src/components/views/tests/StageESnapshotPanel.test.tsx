// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Timestamp } from 'firebase/firestore';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EconomicReleaseDoc } from '../../../types/macro';
import {
  StageESnapshotPanel,
  type StageESnapshotPanelProps,
} from '../StageESnapshotPanel';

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

function makeRelease(
  overrides: Partial<EconomicReleaseDoc> = {},
): EconomicReleaseDoc {
  return {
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
    createdAt: makeTimestamp('2026-10-01T12:00:00Z'),
    updatedAt: makeTimestamp('2026-10-01T12:00:00Z'),
    ...overrides,
  };
}

function renderPanel(overrides: Partial<StageESnapshotPanelProps> = {}) {
  const onCreateSnapshot = vi.fn().mockResolvedValue({
    ok: true,
    committed: true,
    verifiedByServerRead: true,
    collection: 'shared_market_snapshots',
    snapshotId: 'usd-cpi-headline__2026-10__DXY',
    docPath: 'shared_market_snapshots/usd-cpi-headline__2026-10__DXY',
    authorizedByUid: 'admin-1',
    document: {},
  });
  const onBackfillSnapshot = vi.fn().mockResolvedValue({
    ok: true,
    committed: true,
    verifiedByServerRead: true,
    collection: 'shared_market_snapshots',
    snapshotId: 'usd-cpi-headline__2026-10__DXY',
    docPath: 'shared_market_snapshots/usd-cpi-headline__2026-10__DXY',
    authorizedByUid: 'admin-1',
    document: {},
  });

  const view = render(
    <StageESnapshotPanel
      mode="admin"
      currentUid="admin-1"
      releases={[makeRelease()]}
      primarySnapshotsState={{
        status: 'empty',
        data: [],
        fetchedAtIso: '2026-11-12T14:00:00.000Z',
      }}
      isSubmitting={false}
      onRefreshSnapshots={vi.fn()}
      onCreateSnapshot={onCreateSnapshot}
      onBackfillSnapshot={onBackfillSnapshot}
      {...overrides}
    />,
  );

  return {
    ...view,
    onCreateSnapshot,
    onBackfillSnapshot,
  };
}

describe('StageESnapshotPanel — Timestamp Fallback Protection', () => {
  afterEach(() => {
    cleanup();
  });

  it('displays prominent fallback warning, immutability disclosure, and misalignment notice when sourcePublishedUtc is null', async () => {
    const user = userEvent.setup();
    renderPanel({
      releases: [
        makeRelease({
          id: 'usd-cpi-headline__2026-10',
          scheduledReleaseUtc: makeTimestamp('2026-11-12T13:30:00Z'),
          sourcePublishedUtc: null,
        }),
      ],
    });

    const warningRegion = screen.getByRole('region', {
      name: /Scheduled release timestamp fallback warning/i,
    });

    expect(warningRegion).toHaveTextContent(
      /sourcePublishedUtc: unavailable \(null\)/i,
    );
    expect(warningRegion).toHaveTextContent(
      /Fallback scheduledReleaseUtc: 2026-11-12T13:30:00\.000Z/i,
    );
    expect(warningRegion).toHaveTextContent(/fall back to scheduledReleaseUtc/i);
    expect(warningRegion).toHaveTextContent(
      /releaseTimestampUtc is immutable after snapshot creation through the current backfill workflow/i,
    );
    expect(warningRegion).toHaveTextContent(
      /15m, 30m, 1h, and 4h market reaction measurements may be misaligned/i,
    );

    await user.type(screen.getByLabelText(/Market Data Source Name/i), 'ICE Futures');
    await user.type(
      screen.getByLabelText(/Source HTTPS URL/i),
      'https://www.theice.com/dxy',
    );
    expect(
      screen.getByText(/Release UTC \(scheduledReleaseUtc fallback\):/i),
    ).toBeInTheDocument();
  });

  it('requires explicit acknowledgment before snapshot creation and allows creation with scheduledReleaseUtc once checked', async () => {
    const user = userEvent.setup();
    const { onCreateSnapshot } = renderPanel({
      releases: [
        makeRelease({
          id: 'usd-cpi-headline__2026-10',
          scheduledReleaseUtc: makeTimestamp('2026-11-12T13:30:00Z'),
          sourcePublishedUtc: null,
        }),
      ],
    });

    await user.type(screen.getByLabelText(/Market Data Source Name/i), 'ICE Futures');
    await user.type(
      screen.getByLabelText(/Source HTTPS URL/i),
      'https://www.theice.com/dxy',
    );
    await user.type(screen.getByLabelText(/Release \(T0\)/i), '104.25');

    const reviewBtn = screen.getByRole('button', {
      name: /Review Shared Snapshot/i,
    });
    expect(reviewBtn).toBeDisabled();
    expect(onCreateSnapshot).not.toHaveBeenCalled();

    const ackCheckbox = screen.getByRole('checkbox', {
      name: /I acknowledge that actual sourcePublishedUtc is unavailable/i,
    });
    expect(ackCheckbox).not.toBeChecked();

    await user.click(ackCheckbox);
    expect(ackCheckbox).toBeChecked();
    expect(reviewBtn).toBeEnabled();

    await user.click(reviewBtn);
    expect(
      screen.getByText(
        /Immutable fallback timestamp: 2026-11-12T13:30:00\.000Z \(scheduledReleaseUtc acknowledged\)/i,
      ),
    ).toBeInTheDocument();

    await user.click(
      screen.getByRole('button', { name: /Confirm & Save Snapshot/i }),
    );

    expect(onCreateSnapshot).toHaveBeenCalledTimes(1);
    expect(onCreateSnapshot).toHaveBeenCalledWith({
      releaseId: 'usd-cpi-headline__2026-10',
      indicatorId: 'usd-cpi-headline',
      pairSymbol: 'DXY',
      sourceName: 'ICE Futures',
      sourceUrl: 'https://www.theice.com/dxy',
      releaseTimestampUtcMs: Date.UTC(2026, 10, 12, 13, 30, 0),
      priceAtRelease: 104.25,
      priceAt15m: null,
      priceAt30m: null,
      priceAt1h: null,
      priceAt4h: null,
      confirmWrite: true,
    });
  });

  it('resets fallback acknowledgment when the selected release changes', async () => {
    const user = userEvent.setup();
    const releaseA = makeRelease({
      id: 'usd-cpi-headline__2026-10',
      indicatorId: 'usd-cpi-headline',
      indicatorCode: 'CPI-HEADLINE',
      referencePeriod: '2026-10',
      scheduledReleaseUtc: makeTimestamp('2026-11-12T13:30:00Z'),
      sourcePublishedUtc: null,
    });
    const releaseB = makeRelease({
      id: 'usd-ppi-headline__2026-10',
      indicatorId: 'usd-ppi-headline',
      indicatorCode: 'PPI-HEADLINE',
      referencePeriod: '2026-10',
      scheduledReleaseUtc: makeTimestamp('2026-11-14T13:30:00Z'),
      sourcePublishedUtc: null,
    });

    renderPanel({ releases: [releaseA, releaseB] });

    await user.type(screen.getByLabelText(/Market Data Source Name/i), 'ICE Futures');
    await user.type(
      screen.getByLabelText(/Source HTTPS URL/i),
      'https://www.theice.com/dxy',
    );
    await user.type(screen.getByLabelText(/Release \(T0\)/i), '104.25');

    const ackCheckbox = screen.getByRole('checkbox', {
      name: /I acknowledge that actual sourcePublishedUtc is unavailable/i,
    });
    await user.click(ackCheckbox);
    expect(ackCheckbox).toBeChecked();
    expect(
      screen.getByRole('button', { name: /Review Shared Snapshot/i }),
    ).toBeEnabled();

    // Switch to releaseA (sorted lower timestamp -> change from default releaseB to releaseA)
    const releaseSelect = screen.getByLabelText(/Economic Release/i);
    await user.selectOptions(releaseSelect, 'usd-cpi-headline__2026-10');

    const warningRegion = screen.getByRole('region', {
      name: /Scheduled release timestamp fallback warning/i,
    });
    expect(warningRegion).toHaveTextContent(/2026-11-12T13:30:00\.000Z/i);

    const resetCheckbox = screen.getByRole('checkbox', {
      name: /I acknowledge that actual sourcePublishedUtc is unavailable/i,
    });
    expect(resetCheckbox).not.toBeChecked();
    expect(
      screen.getByRole('button', { name: /Review Shared Snapshot/i }),
    ).toBeDisabled();

    // Switching back to original release also requires fresh acknowledgment
    await user.click(resetCheckbox);
    expect(resetCheckbox).toBeChecked();
    await user.selectOptions(releaseSelect, 'usd-ppi-headline__2026-10');
    expect(
      screen.getByRole('checkbox', {
        name: /I acknowledge that actual sourcePublishedUtc is unavailable/i,
      }),
    ).not.toBeChecked();
  });

  it('omits fallback warning and uses verified sourcePublishedUtc when available', async () => {
    const user = userEvent.setup();
    const { onCreateSnapshot } = renderPanel({
      releases: [
        makeRelease({
          id: 'usd-nfp__2026-10',
          indicatorId: 'usd-nfp',
          indicatorCode: 'NFP',
          referencePeriod: '2026-10',
          releaseStatus: 'released',
          actualValue: 195,
          scheduledReleaseUtc: makeTimestamp('2026-11-06T13:30:00Z'),
          sourcePublishedUtc: makeTimestamp('2026-11-06T13:34:00Z'),
          collectedUtc: makeTimestamp('2026-11-06T13:34:10Z'),
          sourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
        }),
      ],
    });

    expect(
      screen.queryByRole('region', {
        name: /Scheduled release timestamp fallback warning/i,
      }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();

    await user.type(screen.getByLabelText(/Market Data Source Name/i), 'ICE Futures');
    await user.type(
      screen.getByLabelText(/Source HTTPS URL/i),
      'https://www.theice.com/dxy',
    );
    await user.type(screen.getByLabelText(/Release \(T0\)/i), '104.25');

    expect(
      screen.getByText(/Release UTC \(sourcePublishedUtc\):/i),
    ).toBeInTheDocument();

    const reviewBtn = screen.getByRole('button', {
      name: /Review Shared Snapshot/i,
    });
    expect(reviewBtn).toBeEnabled();
    await user.click(reviewBtn);
    await user.click(
      screen.getByRole('button', { name: /Confirm & Save Snapshot/i }),
    );

    expect(onCreateSnapshot).toHaveBeenCalledWith(
      expect.objectContaining({
        releaseId: 'usd-nfp__2026-10',
        releaseTimestampUtcMs: Date.UTC(2026, 10, 6, 13, 34, 0),
        confirmWrite: true,
      }),
    );
  });
});
