// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Timestamp } from 'firebase/firestore';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  EconomicReleaseDoc,
  PreReleaseForecastDoc,
  ResearchEvidenceDoc,
} from '../../../types/macro';
import {
  ResearchEvidencePanel,
  type ResearchEvidenceLoadState,
} from '../ResearchEvidencePanel';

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

const SAMPLE_RELEASES: EconomicReleaseDoc[] = [
  {
    id: 'usd-nfp__2027-01',
    indicatorId: 'usd-nfp',
    indicatorCode: 'NFP',
    referencePeriod: '2027-01',
    scheduledReleaseUtc: makeTimestamp('2027-02-05T13:30:00Z'),
    sourcePublishedUtc: null,
    collectedUtc: null,
    actualValue: null,
    revisedFromValue: null,
    revisionNumber: 0,
    latestRevisionId: null,
    unitLabel: 'Thousands of Jobs (MoM)',
    releaseStatus: 'scheduled',
    sourceUrl: null,
    createdAt: makeTimestamp('2026-12-01T12:00:00Z'),
    updatedAt: makeTimestamp('2026-12-01T12:00:00Z'),
  },
  {
    id: 'usd-cpi-headline__2027-01',
    indicatorId: 'usd-cpi-headline',
    indicatorCode: 'CPI-HEADLINE',
    referencePeriod: '2027-01',
    scheduledReleaseUtc: makeTimestamp('2027-02-12T13:30:00Z'),
    sourcePublishedUtc: null,
    collectedUtc: null,
    actualValue: null,
    revisedFromValue: null,
    revisionNumber: 0,
    latestRevisionId: null,
    unitLabel: 'Index / % Change (MoM, YoY)',
    releaseStatus: 'scheduled',
    sourceUrl: null,
    createdAt: makeTimestamp('2026-12-01T12:00:00Z'),
    updatedAt: makeTimestamp('2026-12-01T12:00:00Z'),
  },
];

const SAMPLE_FORECASTS: PreReleaseForecastDoc[] = [
  {
    id: 'researcher-uid-1__usd-nfp__2027-01',
    ownerUid: 'researcher-uid-1',
    indicatorId: 'usd-nfp',
    releaseId: 'usd-nfp__2027-01',
    referencePeriod: '2027-01',
    forecastValue: 185,
    forecastRangeLow: 165,
    forecastRangeHigh: 210,
    economicBias: 'above_consensus',
    usdDirectionPrediction: 'bullish',
    usdPairScope: 'DXY',
    confidenceNote: 'Steady payroll trend.',
    lockState: 'draft',
    createdAt: makeTimestamp('2026-12-09T10:00:00Z'),
    updatedAt: makeTimestamp('2026-12-09T12:00:00Z'),
    lockedAt: null,
  },
  {
    id: 'researcher-uid-1__usd-cpi-headline__2027-01',
    ownerUid: 'researcher-uid-1',
    indicatorId: 'usd-cpi-headline',
    releaseId: 'usd-cpi-headline__2027-01',
    referencePeriod: '2027-01',
    forecastValue: 0.2,
    forecastRangeLow: 0.1,
    forecastRangeHigh: 0.3,
    economicBias: 'inline',
    usdDirectionPrediction: 'neutral',
    usdPairScope: 'DXY',
    confidenceNote: 'Core services holding steady.',
    lockState: 'locked',
    createdAt: makeTimestamp('2026-12-09T10:00:00Z'),
    updatedAt: makeTimestamp('2026-12-09T12:00:00Z'),
    lockedAt: makeTimestamp('2026-12-09T12:00:00Z'),
  },
];

const SAMPLE_EVIDENCE: ResearchEvidenceDoc[] = [
  {
    id: 'ev__usd-nfp__researcher__001',
    ownerUid: 'researcher-uid-1',
    indicatorId: 'usd-nfp',
    releaseId: 'usd-nfp__2027-01',
    forecastId: 'researcher-uid-1__usd-nfp__2027-01',
    title: 'BLS Payroll Benchmark & Weekly Claims Signals',
    sourceName: 'Bureau of Labor Statistics',
    sourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
    sourcePublishedUtc: makeTimestamp('2026-12-10T13:30:00Z'),
    collectedUtc: makeTimestamp('2026-12-10T14:00:00Z'),
    excerpt: 'Continuing claims stabilized ahead of the survey reference week.',
    createdAt: makeTimestamp('2026-12-10T14:00:00Z'),
  },
  {
    id: 'ev__usd-cpi-headline__researcher__002',
    ownerUid: 'researcher-uid-1',
    indicatorId: 'usd-cpi-headline',
    releaseId: null,
    forecastId: 'researcher-uid-1__usd-cpi-headline__2027-01',
    title: 'Regional Rent Survey Note',
    sourceName: 'Cleveland Fed',
    sourceUrl: 'https://www.clevelandfed.org/indicators-and-data/inflation-nowcasting',
    sourcePublishedUtc: null,
    collectedUtc: makeTimestamp('2026-12-11T10:00:00Z'),
    excerpt: 'Asking rent deceleration implies gradual shelter moderation.',
    createdAt: makeTimestamp('2026-12-11T10:00:00Z'),
  },
];

describe('ResearchEvidencePanel', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('validates field boundaries, URLs, and optional UTC timestamps before review', async () => {
    const user = userEvent.setup();
    const onCreateEvidence = vi.fn();

    render(
      <ResearchEvidencePanel
        currentUid="researcher-uid-1"
        releases={SAMPLE_RELEASES}
        forecasts={SAMPLE_FORECASTS}
        evidenceState={{
          status: 'empty',
          data: [],
          fetchedAtIso: '2026-12-12T00:00:00.000Z',
        }}
        isSubmitting={false}
        onRefreshEvidence={vi.fn()}
        onCreateEvidence={onCreateEvidence}
      />,
    );

    // Attempt empty review
    await user.click(
      screen.getByRole('button', { name: /Review Research Evidence/i }),
    );
    expect(screen.getByRole('alert')).toHaveTextContent(/title must be 1-200/i);
    expect(onCreateEvidence).not.toHaveBeenCalled();

    // Title > 200 rejected
    fireEvent.change(screen.getByLabelText(/Evidence Title/i), {
      target: { value: 'T'.repeat(201) },
    });
    fireEvent.change(screen.getByLabelText(/Source Name/i), {
      target: { value: 'BLS' },
    });
    fireEvent.change(screen.getByLabelText(/Source HTTPS URL/i), {
      target: { value: 'https://www.bls.gov/cpi' },
    });
    fireEvent.change(screen.getByLabelText(/Research Excerpt/i), {
      target: { value: 'Valid excerpt.' },
    });
    await user.click(
      screen.getByRole('button', { name: /Review Research Evidence/i }),
    );
    expect(screen.getByRole('alert')).toHaveTextContent(/1-200/i);

    // Source Name > 120 rejected
    fireEvent.change(screen.getByLabelText(/Evidence Title/i), {
      target: { value: 'Valid Title' },
    });
    fireEvent.change(screen.getByLabelText(/Source Name/i), {
      target: { value: 'S'.repeat(121) },
    });
    await user.click(
      screen.getByRole('button', { name: /Review Research Evidence/i }),
    );
    expect(screen.getByRole('alert')).toHaveTextContent(/1-120/i);

    // Non-HTTPS URL rejected
    fireEvent.change(screen.getByLabelText(/Source Name/i), {
      target: { value: 'BLS' },
    });
    fireEvent.change(screen.getByLabelText(/Source HTTPS URL/i), {
      target: { value: 'http://www.bls.gov/cpi' },
    });
    await user.click(
      screen.getByRole('button', { name: /Review Research Evidence/i }),
    );
    expect(screen.getByRole('alert')).toHaveTextContent(/https:\/\//i);

    // Excerpt > 2000 rejected
    fireEvent.change(screen.getByLabelText(/Source HTTPS URL/i), {
      target: { value: 'https://www.bls.gov/cpi' },
    });
    fireEvent.change(screen.getByLabelText(/Research Excerpt/i), {
      target: { value: 'E'.repeat(2001) },
    });
    await user.click(
      screen.getByRole('button', { name: /Review Research Evidence/i }),
    );
    expect(screen.getByRole('alert')).toHaveTextContent(/1-2000/i);

    // Invalid optional UTC timestamp rejected
    fireEvent.change(screen.getByLabelText(/Research Excerpt/i), {
      target: { value: 'Valid excerpt.' },
    });
    fireEvent.change(screen.getByLabelText(/Source Published UTC/i), {
      target: { value: '2026-02-30T12:00:00Z' },
    });
    await user.click(
      screen.getByRole('button', { name: /Review Research Evidence/i }),
    );
    expect(screen.getByRole('alert')).toHaveTextContent(/invalid for 2026-02/i);
    expect(onCreateEvidence).not.toHaveBeenCalled();
  });

  it('freezes generated evidence ID during review, resets on edit/cancel, preserves null published UTC without Date.now(), and parses explicit UTC', async () => {
    const user = userEvent.setup();
    const onCreateEvidence = vi.fn().mockResolvedValue({
      ok: true,
      committed: true,
      verifiedByServerRead: true,
      evidenceId: 'ev__frozen',
      docPath: 'research_evidence/ev__frozen',
      ownerUid: 'researcher-uid-1',
      document: SAMPLE_EVIDENCE[0],
    });

    render(
      <ResearchEvidencePanel
        currentUid="researcher-uid-1"
        releases={SAMPLE_RELEASES}
        forecasts={SAMPLE_FORECASTS}
        evidenceState={{
          status: 'empty',
          data: [],
          fetchedAtIso: '2026-12-12T00:00:00.000Z',
        }}
        isSubmitting={false}
        onRefreshEvidence={vi.fn()}
        onCreateEvidence={onCreateEvidence}
      />,
    );

    await user.type(
      screen.getByLabelText(/Evidence Title/i),
      'Payroll Pre-Release Note',
    );
    await user.type(screen.getByLabelText(/Source Name/i), 'BLS');
    await user.type(
      screen.getByLabelText(/Source HTTPS URL/i),
      'https://www.bls.gov/empsit',
    );
    await user.type(
      screen.getByLabelText(/Research Excerpt/i),
      'Seasonal adjustments indicate tight labor demand.',
    );

    await user.click(
      screen.getByRole('button', { name: /Review Research Evidence/i }),
    );

    const reviewRegion = screen.getByRole('region', {
      name: /Confirm immutable research evidence save/i,
    });
    const firstDocPathText =
      within(reviewRegion).getByText(/research_evidence\/ev__/i).textContent ?? '';
    const firstFrozenId = firstDocPathText.replace('research_evidence/', '').trim();
    expect(within(reviewRegion).getByText('null (Unknown)')).toBeInTheDocument();

    // Cancel without calling onCreateEvidence
    await user.click(within(reviewRegion).getByRole('button', { name: /Cancel/i }));
    expect(
      screen.queryByRole('region', {
        name: /Confirm immutable research evidence save/i,
      }),
    ).not.toBeInTheDocument();
    expect(onCreateEvidence).not.toHaveBeenCalled();

    // Confirm save with blank Source Published UTC -> preserves sourcePublishedUtcMs: null
    await user.click(
      screen.getByRole('button', { name: /Review Research Evidence/i }),
    );
    const blankReviewRegion = screen.getByRole('region', {
      name: /Confirm immutable research evidence save/i,
    });
    const blankDocPathText =
      within(blankReviewRegion).getByText(/research_evidence\/ev__/i).textContent ??
      '';
    const blankFrozenId = blankDocPathText
      .replace('research_evidence/', '')
      .trim();
    expect(blankFrozenId).not.toBe(firstFrozenId);
    expect(
      within(blankReviewRegion).getByText('null (Unknown)'),
    ).toBeInTheDocument();

    await user.click(
      within(blankReviewRegion).getByRole('button', {
        name: /Confirm & Save Immutable Evidence/i,
      }),
    );

    expect(onCreateEvidence).toHaveBeenCalledTimes(1);
    expect(onCreateEvidence).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        ownerUid: 'researcher-uid-1',
        evidenceId: blankFrozenId,
        sourcePublishedUtcMs: null,
        title: 'Payroll Pre-Release Note',
      }),
    );

    // Fill again, enter review, edit a reviewed field -> confirmation resets, then submit explicit UTC
    await user.type(
      screen.getByLabelText(/Evidence Title/i),
      'Payroll Follow-up Note',
    );
    await user.type(screen.getByLabelText(/Source Name/i), 'BLS');
    await user.type(
      screen.getByLabelText(/Source HTTPS URL/i),
      'https://www.bls.gov/empsit',
    );
    await user.type(
      screen.getByLabelText(/Research Excerpt/i),
      'Follow-up adjustment note.',
    );

    await user.click(
      screen.getByRole('button', { name: /Review Research Evidence/i }),
    );
    expect(
      screen.getByRole('region', {
        name: /Confirm immutable research evidence save/i,
      }),
    ).toBeInTheDocument();

    await user.type(
      screen.getByLabelText(/Source Published UTC/i),
      '2026-12-10T13:30:00Z',
    );
    expect(
      screen.queryByRole('region', {
        name: /Confirm immutable research evidence save/i,
      }),
    ).not.toBeInTheDocument();

    await user.click(
      screen.getByRole('button', { name: /Review Research Evidence/i }),
    );
    const explicitRegion = screen.getByRole('region', {
      name: /Confirm immutable research evidence save/i,
    });
    const explicitDocPathText =
      within(explicitRegion).getByText(/research_evidence\/ev__/i).textContent ?? '';
    const explicitFrozenId = explicitDocPathText
      .replace('research_evidence/', '')
      .trim();
    expect(explicitFrozenId).not.toBe(blankFrozenId);
    expect(
      within(explicitRegion).getByText('2026-12-10T13:30:00.000Z'),
    ).toBeInTheDocument();

    await user.click(
      within(explicitRegion).getByRole('button', {
        name: /Confirm & Save Immutable Evidence/i,
      }),
    );

    expect(onCreateEvidence).toHaveBeenCalledTimes(2);
    expect(onCreateEvidence).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        ownerUid: 'researcher-uid-1',
        evidenceId: explicitFrozenId,
        sourcePublishedUtcMs: Date.UTC(2026, 11, 10, 13, 30, 0),
        title: 'Payroll Follow-up Note',
      }),
    );
  });

  it('filters evidence history by indicator, release, and forecast, and enforces safe HTTPS links', async () => {
    const user = userEvent.setup();
    const unsafeRecord: ResearchEvidenceDoc = {
      ...SAMPLE_EVIDENCE[1],
      id: 'ev__unsafe_url_test',
      sourceUrl: 'javascript:alert(1)',
    };

    const externalRecord: ResearchEvidenceDoc = {
      ...SAMPLE_EVIDENCE[1],
      id: 'ev__external_url_test',
      title: 'Lookalike Domain Rent Note',
      sourceName: 'Reuters',
      sourceUrl: 'https://www.bls.gov.evil.example/fake',
    };

    render(
      <ResearchEvidencePanel
        currentUid="researcher-uid-1"
        releases={SAMPLE_RELEASES}
        forecasts={SAMPLE_FORECASTS}
        evidenceState={{
          status: 'ready',
          data: [SAMPLE_EVIDENCE[0], unsafeRecord, externalRecord],
          fetchedAtIso: '2026-12-12T00:00:00.000Z',
        }}
        isSubmitting={false}
        onRefreshEvidence={vi.fn()}
        onCreateEvidence={vi.fn()}
      />,
    );

    // Safe official-domain HTTPS link rendered with honest attribution; unsafe javascript: URL blocked
    const safeCard = screen.getByRole('article', {
      name: `Research evidence ${SAMPLE_EVIDENCE[0].id}`,
    });
    expect(within(safeCard).getByText('Official Domain Match')).toBeInTheDocument();
    expect(
      within(safeCard).getByText(/does not verify webpage contents/i),
    ).toBeInTheDocument();
    const safeLink = within(safeCard).getByRole('link', {
      name: /Open Official Domain Match/i,
    });
    expect(safeLink).toHaveAttribute('href', SAMPLE_EVIDENCE[0].sourceUrl);
    expect(safeLink).toHaveAttribute('target', '_blank');
    expect(safeLink).toHaveAttribute('rel', 'noopener noreferrer');

    const externalCard = screen.getByRole('article', {
      name: `Research evidence ${externalRecord.id}`,
    });
    expect(within(externalCard).getByText('External HTTPS Source')).toBeInTheDocument();
    expect(
      within(externalCard).getByText(/www\.bls\.gov\.evil\.example/),
    ).toBeInTheDocument();
    expect(
      within(externalCard).getByRole('link', {
        name: /Open External HTTPS Source/i,
      }),
    ).toBeInTheDocument();

    const unsafeCard = screen.getByRole('article', {
      name: `Research evidence ${unsafeRecord.id}`,
    });
    expect(within(unsafeCard).queryByRole('link')).not.toBeInTheDocument();
    expect(
      within(unsafeCard).getByText(/Source link blocked/i),
    ).toBeInTheDocument();
    expect(within(unsafeCard).getByText(/null \(Unknown\)/i)).toBeInTheDocument();

    // Filter by Indicator
    await user.selectOptions(
      screen.getByLabelText(/Filter Indicator/i),
      'usd-nfp',
    );
    expect(
      screen.getByText('BLS Payroll Benchmark & Weekly Claims Signals'),
    ).toBeInTheDocument();
    expect(
      screen.queryByText('Regional Rent Survey Note'),
    ).not.toBeInTheDocument();

    // Filter by Release
    await user.selectOptions(screen.getByLabelText(/Filter Indicator/i), 'all');
    await user.selectOptions(
      screen.getByLabelText(/Filter Release/i),
      'usd-nfp__2027-01',
    );
    expect(
      screen.getByText('BLS Payroll Benchmark & Weekly Claims Signals'),
    ).toBeInTheDocument();
    expect(
      screen.queryByText('Regional Rent Survey Note'),
    ).not.toBeInTheDocument();

    // Filter by Forecast -> empty match -> Reset Filters
    await user.selectOptions(
      screen.getByLabelText(/Filter Forecast/i),
      'researcher-uid-1__usd-cpi-headline__2027-01',
    );
    expect(
      screen.getByText(/No research evidence records match the selected filters/i),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Reset Filters/i }));
    expect(screen.getByText('Regional Rent Survey Note')).toBeInTheDocument();
  });

  it('renders loading, empty, offline, permission-denied, and retry states accurately', async () => {
    const user = userEvent.setup();
    const onRefreshEvidence = vi.fn();

    const renderWithState = (evidenceState: ResearchEvidenceLoadState) =>
      render(
        <ResearchEvidencePanel
          currentUid="researcher-uid-1"
          releases={SAMPLE_RELEASES}
          forecasts={SAMPLE_FORECASTS}
          evidenceState={evidenceState}
          isSubmitting={false}
          onRefreshEvidence={onRefreshEvidence}
          onCreateEvidence={vi.fn()}
        />,
      );

    const { rerender } = renderWithState({ status: 'loading' });
    expect(
      screen.getByRole('status', { name: /Loading research evidence/i }),
    ).toBeInTheDocument();

    rerender(
      <ResearchEvidencePanel
        currentUid="researcher-uid-1"
        releases={SAMPLE_RELEASES}
        forecasts={SAMPLE_FORECASTS}
        evidenceState={{
          status: 'empty',
          data: [],
          fetchedAtIso: '2026-12-12T00:00:00.000Z',
        }}
        isSubmitting={false}
        onRefreshEvidence={onRefreshEvidence}
        onCreateEvidence={vi.fn()}
      />,
    );
    expect(
      screen.getByText(/No research evidence saved yet/i),
    ).toBeInTheDocument();

    rerender(
      <ResearchEvidencePanel
        currentUid="researcher-uid-1"
        releases={SAMPLE_RELEASES}
        forecasts={SAMPLE_FORECASTS}
        evidenceState={{
          status: 'error',
          reason: 'offline',
          message: 'Client appears offline.',
        }}
        isSubmitting={false}
        onRefreshEvidence={onRefreshEvidence}
        onCreateEvidence={vi.fn()}
      />,
    );
    expect(
      screen.getByText(/Offline or Firestore unreachable/i),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Retry Load/i }));
    expect(onRefreshEvidence).toHaveBeenCalledTimes(1);

    rerender(
      <ResearchEvidencePanel
        currentUid="researcher-uid-1"
        releases={SAMPLE_RELEASES}
        forecasts={SAMPLE_FORECASTS}
        evidenceState={{
          status: 'error',
          reason: 'permission_denied',
          message: 'Missing or insufficient permissions.',
        }}
        isSubmitting={false}
        onRefreshEvidence={onRefreshEvidence}
        onCreateEvidence={vi.fn()}
      />,
    );
    expect(
      screen.getByText(/Permission denied reading research evidence/i),
    ).toBeInTheDocument();
  });

  it('wipes form drafts, review confirmation, and filters when currentUid switches', async () => {
    const user = userEvent.setup();

    const { rerender } = render(
      <ResearchEvidencePanel
        currentUid="researcher-uid-1"
        releases={SAMPLE_RELEASES}
        forecasts={SAMPLE_FORECASTS}
        evidenceState={{
          status: 'ready',
          data: SAMPLE_EVIDENCE,
          fetchedAtIso: '2026-12-12T00:00:00.000Z',
        }}
        isSubmitting={false}
        onRefreshEvidence={vi.fn()}
        onCreateEvidence={vi.fn()}
      />,
    );

    await user.type(screen.getByLabelText(/Evidence Title/i), 'User 1 Draft');
    await user.type(screen.getByLabelText(/Source Name/i), 'BLS');
    await user.type(
      screen.getByLabelText(/Source HTTPS URL/i),
      'https://www.bls.gov/cpi',
    );
    await user.type(screen.getByLabelText(/Research Excerpt/i), 'User 1 note.');
    await user.selectOptions(
      screen.getByLabelText(/Filter Indicator/i),
      'usd-nfp',
    );
    await user.click(
      screen.getByRole('button', { name: /Review Research Evidence/i }),
    );
    expect(
      screen.getByRole('region', {
        name: /Confirm immutable research evidence save/i,
      }),
    ).toBeInTheDocument();

    rerender(
      <ResearchEvidencePanel
        currentUid="researcher-uid-2"
        releases={SAMPLE_RELEASES}
        forecasts={[]}
        evidenceState={{
          status: 'empty',
          data: [],
          fetchedAtIso: '2026-12-12T00:05:00.000Z',
        }}
        isSubmitting={false}
        onRefreshEvidence={vi.fn()}
        onCreateEvidence={vi.fn()}
      />,
    );

    expect(screen.getByLabelText(/Evidence Title/i)).toHaveValue('');
    expect(screen.getByLabelText(/Filter Indicator/i)).toHaveValue('all');
    expect(
      screen.queryByRole('region', {
        name: /Confirm immutable research evidence save/i,
      }),
    ).not.toBeInTheDocument();
  });

  it('preserves 2026-12-04T13:30:00Z across preview, immutable review, and save, sets autoComplete="off", and keeps whitespace/blank timestamps null', async () => {
    const user = userEvent.setup();
    const onCreateEvidence = vi.fn().mockResolvedValue({
      ok: true,
      committed: true,
      verifiedByServerRead: true,
      evidenceId: 'ev__2026_12_04',
      docPath: 'research_evidence/ev__2026_12_04',
      ownerUid: 'researcher-uid-1',
      document: SAMPLE_EVIDENCE[0],
    });

    render(
      <ResearchEvidencePanel
        currentUid="researcher-uid-1"
        releases={SAMPLE_RELEASES}
        forecasts={SAMPLE_FORECASTS}
        evidenceState={{
          status: 'empty',
          data: [],
          fetchedAtIso: '2026-12-12T00:00:00.000Z',
        }}
        isSubmitting={false}
        onRefreshEvidence={vi.fn()}
        onCreateEvidence={onCreateEvidence}
      />,
    );

    const publishedInput = screen.getByLabelText(/Source Published UTC/i);
    expect(publishedInput).toHaveAttribute('autocomplete', 'off');

    await user.type(
      screen.getByLabelText(/Evidence Title/i),
      'December NFP Timestamp Check',
    );
    await user.type(screen.getByLabelText(/Source Name/i), 'BLS');
    await user.type(
      screen.getByLabelText(/Source HTTPS URL/i),
      'https://www.bls.gov/empsit',
    );
    await user.type(
      screen.getByLabelText(/Research Excerpt/i),
      'Checking exact UTC timestamp propagation.',
    );

    // Whitespace-only input stays null (Unknown) in preview and review without substitution
    await user.type(publishedInput, '   ');
    expect(screen.getByText('null (Unknown)')).toBeInTheDocument();

    await user.click(
      screen.getByRole('button', { name: /Review Research Evidence/i }),
    );
    const blankRegion = screen.getByRole('region', {
      name: /Confirm immutable research evidence save/i,
    });
    expect(within(blankRegion).getByText('null (Unknown)')).toBeInTheDocument();

    await user.click(
      within(blankRegion).getByRole('button', {
        name: /Confirm & Save Immutable Evidence/i,
      }),
    );
    expect(onCreateEvidence).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        sourcePublishedUtcMs: null,
      }),
    );

    // Explicit 2026-12-04T13:30:00Z must stay 2026-12-04T13:30:00.000Z everywhere
    await user.type(
      screen.getByLabelText(/Evidence Title/i),
      'December NFP 2026 Verification',
    );
    await user.type(screen.getByLabelText(/Source Name/i), 'BLS');
    await user.type(
      screen.getByLabelText(/Source HTTPS URL/i),
      'https://www.bls.gov/empsit',
    );
    await user.type(
      screen.getByLabelText(/Research Excerpt/i),
      'Confirm 2026 year is preserved.',
    );
    await user.type(
      screen.getByLabelText(/Source Published UTC/i),
      '2026-12-04T13:30:00Z',
    );

    expect(screen.getByText('2026-12-04T13:30:00.000Z')).toBeInTheDocument();
    expect(
      screen.queryByText('2020-12-04T13:30:00.000Z'),
    ).not.toBeInTheDocument();

    await user.click(
      screen.getByRole('button', { name: /Review Research Evidence/i }),
    );
    const reviewRegion = screen.getByRole('region', {
      name: /Confirm immutable research evidence save/i,
    });
    expect(
      within(reviewRegion).getByText('2026-12-04T13:30:00.000Z'),
    ).toBeInTheDocument();
    expect(
      within(reviewRegion).queryByText('2020-12-04T13:30:00.000Z'),
    ).not.toBeInTheDocument();

    await user.click(
      within(reviewRegion).getByRole('button', {
        name: /Confirm & Save Immutable Evidence/i,
      }),
    );

    expect(onCreateEvidence).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        sourcePublishedUtcMs: Date.UTC(2026, 11, 4, 13, 30, 0),
      }),
    );
  });
});
