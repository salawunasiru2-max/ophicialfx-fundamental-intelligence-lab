// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Timestamp } from 'firebase/firestore';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdminAccessStatus } from '../../../contexts/AuthContext';
import type { EconomicReleaseDoc, ReleaseRevisionDoc } from '../../../types/macro';
import { Sidebar } from '../../layout/Sidebar';
import { AdminReleaseManagementView } from '../AdminReleaseManagementView';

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
    mockFetchEconomicReleasesReadOnly: vi.fn(),
    mockFetchReleaseRevisionsReadOnly: vi.fn(),
    mockCreateScheduledRelease: vi.fn(),
    mockPublishInitialRelease: vi.fn(),
    mockMarkReleaseMissing: vi.fn(),
    mockRecordOfficialRevision: vi.fn(),
  };
});

vi.mock('../../../contexts/AuthContext', () => ({
  useAuth: () => hoisted.authState,
}));

vi.mock('../../../services/firestoreMacroReadService', async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import('../../../services/firestoreMacroReadService')
    >();
  return {
    ...actual,
    fetchEconomicReleasesReadOnly: hoisted.mockFetchEconomicReleasesReadOnly,
    fetchReleaseRevisionsReadOnly: hoisted.mockFetchReleaseRevisionsReadOnly,
  };
});

vi.mock('../../../services/adminReleaseWriterService', () => ({
  createScheduledRelease: hoisted.mockCreateScheduledRelease,
  publishInitialRelease: hoisted.mockPublishInitialRelease,
  markReleaseMissing: hoisted.mockMarkReleaseMissing,
  recordOfficialRevision: hoisted.mockRecordOfficialRevision,
}));

function makeTimestamp(iso: string): Timestamp {
  const ms = Date.parse(iso);
  return {
    seconds: Math.floor(ms / 1000),
    nanoseconds: (ms % 1000) * 1_000_000,
    toMillis: () => ms,
    toDate: () => new Date(ms),
    isEqual: () => false,
    toJSON: () => ({ seconds: Math.floor(ms / 1000), nanoseconds: 0, type: 'timestamp' }),
    valueOf: () => String(ms),
  } as unknown as Timestamp;
}

function makeSampleReleases(): EconomicReleaseDoc[] {
  return [
    {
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
      unitLabel: 'Index / % Change (MoM, YoY)',
      releaseStatus: 'scheduled',
      sourceUrl: null,
      createdAt: makeTimestamp('2026-10-01T12:00:00Z'),
      updatedAt: makeTimestamp('2026-10-01T12:00:00Z'),
    },
    {
      id: 'usd-nfp__2026-09',
      indicatorId: 'usd-nfp',
      indicatorCode: 'NFP',
      referencePeriod: '2026-09',
      scheduledReleaseUtc: makeTimestamp('2026-10-02T12:30:00Z'),
      sourcePublishedUtc: makeTimestamp('2026-10-02T12:30:00Z'),
      collectedUtc: makeTimestamp('2026-10-02T12:30:05Z'),
      actualValue: 210,
      revisedFromValue: null,
      revisionNumber: 0,
      latestRevisionId: null,
      unitLabel: 'Thousands of Jobs (MoM)',
      releaseStatus: 'released',
      sourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
      createdAt: makeTimestamp('2026-09-15T12:00:00Z'),
      updatedAt: makeTimestamp('2026-10-02T12:30:05Z'),
    },
    {
      id: 'usd-ppi-core__2026-09',
      indicatorId: 'usd-ppi-core',
      indicatorCode: 'PPI-CORE',
      referencePeriod: '2026-09',
      scheduledReleaseUtc: makeTimestamp('2026-10-14T12:30:00Z'),
      sourcePublishedUtc: makeTimestamp('2026-10-14T12:30:00Z'),
      collectedUtc: makeTimestamp('2026-10-14T12:30:04Z'),
      actualValue: 0,
      revisedFromValue: 0.1,
      revisionNumber: 1,
      latestRevisionId: 'rev-1',
      unitLabel: 'Index / % Change (MoM, YoY)',
      releaseStatus: 'revised',
      sourceUrl: 'https://www.bls.gov/news.release/ppi.nr0.htm',
      createdAt: makeTimestamp('2026-09-20T12:00:00Z'),
      updatedAt: makeTimestamp('2026-10-14T12:30:04Z'),
    },
  ];
}

function makeSampleRevisions(): ReleaseRevisionDoc[] {
  return [
    {
      id: 'rev-1',
      releaseId: 'usd-ppi-core__2026-09',
      indicatorId: 'usd-ppi-core',
      revisionNumber: 1,
      previousValue: 0.1,
      newValue: 0,
      sourcePublishedUtc: makeTimestamp('2026-11-15T13:30:00Z'),
      collectedUtc: makeTimestamp('2026-11-15T13:30:05Z'),
      sourceUrl: 'https://www.bls.gov/news.release/ppi.nr0.htm',
      revisionNote: 'Monthly seasonal adjustment revision to 0.0%.',
      createdAt: makeTimestamp('2026-11-15T13:30:05Z'),
    },
  ];
}

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('AdminReleaseManagementView (Stage C3)', () => {
  beforeEach(() => {
    Object.assign(hoisted.authState, hoisted.defaultAuth);
    hoisted.mockFetchEconomicReleasesReadOnly.mockReset();
    hoisted.mockFetchReleaseRevisionsReadOnly.mockReset();
    hoisted.mockCreateScheduledRelease.mockReset();
    hoisted.mockPublishInitialRelease.mockReset();
    hoisted.mockMarkReleaseMissing.mockReset();
    hoisted.mockRecordOfficialRevision.mockReset();

    hoisted.mockFetchEconomicReleasesReadOnly.mockResolvedValue({
      status: 'ready',
      data: makeSampleReleases(),
      source: 'firestore',
      fetchedAtIso: '2026-11-01T12:00:00.000Z',
    });

    hoisted.mockFetchReleaseRevisionsReadOnly.mockResolvedValue({
      status: 'empty',
      data: [],
      source: 'firestore',
      fetchedAtIso: '2026-11-01T12:00:00.000Z',
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('1. restricts Admin navigation & view to verified Admins and rejects non-admin, unverified, and signed-out users without Firestore reads or writes', () => {
    // Non-admin verified user
    Object.assign(hoisted.authState, {
      isAuthenticated: true,
      isEmailVerified: true,
      isAdmin: false,
      adminStatus: 'missing',
    });

    const { rerender } = render(
      <>
        <Sidebar
          activeSection="overview"
          onSelectSection={vi.fn()}
          mobileOpen={false}
          onCloseMobile={vi.fn()}
        />
        <AdminReleaseManagementView />
      </>,
    );

    expect(
      screen.queryByRole('button', { name: /Release Management/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByText(/Official Economic Release Management Restricted/i),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('tab', { name: /Scheduled Releases/i }),
    ).not.toBeInTheDocument();
    expect(hoisted.mockFetchEconomicReleasesReadOnly).not.toHaveBeenCalled();

    // Unverified user
    Object.assign(hoisted.authState, {
      isAuthenticated: true,
      isEmailVerified: false,
      isAdmin: false,
      adminStatus: 'unverified',
    });
    rerender(<AdminReleaseManagementView />);
    expect(
      screen.getByText(/Email verification is required/i),
    ).toBeInTheDocument();

    // Signed-out user
    Object.assign(hoisted.authState, {
      user: null,
      isAuthenticated: false,
      isEmailVerified: false,
      isAdmin: false,
      adminStatus: 'signed_out',
    });
    rerender(<AdminReleaseManagementView />);
    expect(
      screen.getByText(/Sign in with an email-verified Admin account/i),
    ).toBeInTheDocument();

    // Verified Admin sees Sidebar nav link & workspace
    Object.assign(hoisted.authState, hoisted.defaultAuth);
    rerender(
      <Sidebar
        activeSection="admin-releases"
        onSelectSection={vi.fn()}
        mobileOpen={false}
        onCloseMobile={vi.fn()}
      />,
    );
    expect(
      screen.getByRole('button', { name: /Release Management/i }),
    ).toBeInTheDocument();
  });

  it('2. renders release ledger data fields cleanly including numeric zero, null missing display, and revision history lookup', async () => {
    const user = userEvent.setup();
    render(<AdminReleaseManagementView />);

    const ppiCard = await screen.findByRole('article', {
      name: /Release usd-ppi-core__2026-09/i,
    });
    expect(
      within(ppiCard).getByText(/0 Index \/ % Change \(MoM, YoY\)/),
    ).toBeInTheDocument();
    expect(within(ppiCard).getByText('Revised')).toBeInTheDocument();
    expect(within(ppiCard).getByText('Rev #1')).toBeInTheDocument();

    const cpiCard = screen.getByRole('article', {
      name: /Release usd-cpi-headline__2026-10/i,
    });
    expect(
      within(cpiCard).getByText(/Missing \/ N\/A \(null\)/),
    ).toBeInTheDocument();
    expect(within(cpiCard).getByText(/2026-11-12 08:30 EST \(-05:00\)/)).toBeInTheDocument();
    expect(within(cpiCard).getByText('2026-11-12T13:30:00.000Z')).toBeInTheDocument();

    hoisted.mockFetchReleaseRevisionsReadOnly.mockResolvedValueOnce({
      status: 'ready',
      data: makeSampleRevisions(),
      source: 'firestore',
      fetchedAtIso: '2026-11-15T14:00:00.000Z',
    });

    await user.click(
      within(ppiCard).getByRole('button', { name: /Inspect Revisions/i }),
    );

    const historySection = screen.getByRole('region', {
      name: /Immutable Revision History/i,
    });
    expect(
      await within(historySection).findByText(/rev-1 \(Revision #1\)/),
    ).toBeInTheDocument();
    expect(
      within(historySection).getByText(
        /Monthly seasonal adjustment revision to 0.0%/,
      ),
    ).toBeInTheDocument();
  });

  it('3. creates a scheduled release with ET->UTC preview, explicit confirmation, confirmWrite: true, and prevents duplicate rapid submission', async () => {
    const user = userEvent.setup();
    const deferred = createDeferred<{
      ok: true;
      committed: true;
      verifiedByServerRead: true;
      releaseId: string;
      docPath: string;
      authorizedByUid: string;
      document: EconomicReleaseDoc;
    }>();

    hoisted.mockCreateScheduledRelease.mockReturnValue(deferred.promise);

    render(<AdminReleaseManagementView />);
    await screen.findByText(/Economic Releases Ledger/i);

    await user.selectOptions(
      screen.getByLabelText(/USD Macro Indicator/i),
      'usd-nfp',
    );
    await user.type(screen.getByLabelText(/Reference Period/i), '2026-10');
    await user.type(
      screen.getByLabelText(/Release Date \(ET\)/i),
      '2026-11-06',
    );

    // Live preview verifies canonical ID + EST (-05:00) -> UTC
    expect(
      screen.getByText(/CANONICAL PREVIEW · usd-nfp__2026-10/i),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/2026-11-06T08:30:00-05:00 \(EST\)/),
    ).toBeInTheDocument();
    expect(screen.getByText(/2026-11-06T13:30:00.000Z/)).toBeInTheDocument();

    await user.click(
      screen.getByRole('button', {
        name: /Review Scheduled Release Confirmation/i,
      }),
    );

    const confirmBtn = screen.getByRole('button', {
      name: /Confirm & Create Scheduled Release/i,
    });
    await user.dblClick(confirmBtn);

    expect(confirmBtn).toBeDisabled();
    expect(confirmBtn).toHaveAttribute('aria-busy', 'true');
    expect(hoisted.mockCreateScheduledRelease).toHaveBeenCalledTimes(1);
    expect(hoisted.mockCreateScheduledRelease).toHaveBeenCalledWith({
      indicatorId: 'usd-nfp',
      referencePeriod: '2026-10',
      easternReleaseTime: '2026-11-06 08:30',
      disambiguation: 'reject',
      confirmWrite: true,
    });

    // Ensure no premature success banner while unresolved
    expect(
      screen.queryByText(/Scheduled Release Created/i),
    ).not.toBeInTheDocument();

    deferred.resolve({
      ok: true,
      committed: true,
      verifiedByServerRead: true,
      releaseId: 'usd-nfp__2026-10',
      docPath: 'economic_releases/usd-nfp__2026-10',
      authorizedByUid: 'admin-uid-1',
      document: makeSampleReleases()[1],
    });

    const successBanner = await screen.findByRole('status');
    expect(successBanner).toHaveTextContent(/Scheduled Release Created/i);
    expect(successBanner).toHaveTextContent(/usd-nfp__2026-10/);
    expect(hoisted.mockFetchEconomicReleasesReadOnly).toHaveBeenLastCalledWith({
      forceRefresh: true,
    });
  });

  it('4. publishes official actual value preserving numeric zero (0) and rejects invalid URLs or missing timestamps', async () => {
    const user = userEvent.setup();
    hoisted.mockPublishInitialRelease.mockResolvedValue({
      ok: true,
      committed: true,
      verifiedByServerRead: true,
      releaseId: 'usd-cpi-headline__2026-10',
      docPath: 'economic_releases/usd-cpi-headline__2026-10',
      authorizedByUid: 'admin-uid-1',
      document: makeSampleReleases()[0],
    });

    render(<AdminReleaseManagementView />);
    await screen.findByRole('article', {
      name: /Release usd-cpi-headline__2026-10/i,
    });

    await user.click(
      screen.getByRole('tab', { name: /Publish Official Actual/i }),
    );

    const valueInput = screen.getByLabelText(/Official Actual Value/i);
    const urlInput = screen.getByLabelText(/Official Source URL/i);
    const utcInput = screen.getByLabelText(
      /Official Source Publication Timestamp \(UTC\)/i,
    );

    // Non-HTTPS URL & missing timestamp rejected cleanly before write
    await user.type(valueInput, '0');
    await user.type(urlInput, 'http://www.bls.gov/cpi');
    expect(
      screen.getByText(/Official source publication timestamp \(UTC\) is required/i),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /Review Official Publication/i }),
    ).toBeDisabled();

    await user.type(utcInput, '2026-11-12T13:30:00Z');
    expect(
      screen.getByText(/sourceUrl must start with https:\/\//i),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /Review Official Publication/i }),
    ).toBeDisabled();

    // Fix URL to valid HTTPS while keeping numeric 0
    await user.clear(urlInput);
    await user.type(urlInput, 'https://www.bls.gov/news.release/cpi.nr0.htm');

    expect(
      screen.getByText(/PUBLICATION PREVIEW · usd-cpi-headline__2026-10/i),
    ).toBeInTheDocument();
    expect(screen.getByText(/Actual Value: 0 Index/i)).toBeInTheDocument();

    await user.click(
      screen.getByRole('button', { name: /Review Official Publication/i }),
    );
    await user.click(
      screen.getByRole('button', {
        name: /Confirm & Publish Official Actual/i,
      }),
    );

    expect(hoisted.mockPublishInitialRelease).toHaveBeenCalledTimes(1);
    expect(hoisted.mockPublishInitialRelease).toHaveBeenCalledWith({
      indicatorId: 'usd-cpi-headline',
      referencePeriod: '2026-10',
      actualValue: 0,
      sourcePublishedUtcMs: Date.parse('2026-11-12T13:30:00Z'),
      sourceUrl: 'https://www.bls.gov/news.release/cpi.nr0.htm',
      confirmWrite: true,
    });

    expect(await screen.findByRole('status')).toHaveTextContent(
      /Official Actual Published/i,
    );
  });

  it('5. confirms missing release transition keeping actualValue as null (not 0)', async () => {
    const user = userEvent.setup();
    hoisted.mockMarkReleaseMissing.mockResolvedValue({
      ok: true,
      committed: true,
      verifiedByServerRead: true,
      releaseId: 'usd-cpi-headline__2026-10',
      docPath: 'economic_releases/usd-cpi-headline__2026-10',
      authorizedByUid: 'admin-uid-1',
      document: {
        ...makeSampleReleases()[0],
        releaseStatus: 'missing',
      },
    });

    render(<AdminReleaseManagementView />);
    await screen.findByRole('article', {
      name: /Release usd-cpi-headline__2026-10/i,
    });

    await user.click(screen.getByRole('tab', { name: /Mark Missing/i }));
    expect(
      screen.getByText(
        (_content, element) =>
          element?.tagName === 'P' &&
          /actualValue stays null \(not 0\)/i.test(element.textContent ?? ''),
      ),
    ).toBeInTheDocument();

    await user.click(
      screen.getByRole('button', { name: /Review Missing Transition/i }),
    );
    await user.click(
      screen.getByRole('button', { name: /Confirm & Mark Release Missing/i }),
    );

    expect(hoisted.mockMarkReleaseMissing).toHaveBeenCalledTimes(1);
    expect(hoisted.mockMarkReleaseMissing).toHaveBeenCalledWith({
      indicatorId: 'usd-cpi-headline',
      referencePeriod: '2026-10',
      confirmWrite: true,
    });
    expect(await screen.findByRole('status')).toHaveTextContent(
      /Release Marked Missing/i,
    );
  });

  it('6. records sequential official revision with preview, source note, and expected revision check', async () => {
    const user = userEvent.setup();
    hoisted.mockRecordOfficialRevision.mockResolvedValue({
      ok: true,
      committed: true,
      verifiedByServerRead: true,
      releaseId: 'usd-nfp__2026-09',
      revisionId: 'rev-1',
      parentDocPath: 'economic_releases/usd-nfp__2026-09',
      revisionDocPath: 'economic_releases/usd-nfp__2026-09/revisions/rev-1',
      authorizedByUid: 'admin-uid-1',
      parentDocument: makeSampleReleases()[1],
      revisionDocument: makeSampleRevisions()[0],
    });

    render(<AdminReleaseManagementView />);
    await screen.findByRole('article', {
      name: /Release usd-nfp__2026-09/i,
    });

    await user.click(
      screen.getByRole('tab', { name: /Record Official Revision/i }),
    );

    await user.type(screen.getByLabelText(/Revised Official Value/i), '225');
    await user.type(
      screen.getByLabelText(/Revision Source URL/i),
      'https://www.bls.gov/news.release/empsit.nr0.htm',
    );
    await user.type(
      screen.getByLabelText(/Revision Publication Timestamp \(UTC\)/i),
      '2026-11-06T13:30:00Z',
    );
    await user.type(
      screen.getByLabelText(/Official Revision Note/i),
      'BLS second monthly payroll estimate.',
    );

    expect(
      screen.getByText(/REVISION PREVIEW · usd-nfp__2026-09 \/ rev-1/i),
    ).toBeInTheDocument();
    expect(screen.getByText(/Change: 210 → 225/i)).toBeInTheDocument();

    await user.click(
      screen.getByRole('button', { name: /Review Official Revision/i }),
    );
    await user.click(
      screen.getByRole('button', {
        name: /Confirm & Record Official Revision/i,
      }),
    );

    expect(hoisted.mockRecordOfficialRevision).toHaveBeenCalledTimes(1);
    expect(hoisted.mockRecordOfficialRevision).toHaveBeenCalledWith({
      indicatorId: 'usd-nfp',
      referencePeriod: '2026-09',
      newValue: 225,
      sourcePublishedUtcMs: Date.parse('2026-11-06T13:30:00Z'),
      sourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
      revisionNote: 'BLS second monthly payroll estimate.',
      expectedCurrentRevisionNumber: 0,
      expectedNextRevisionNumber: 1,
      confirmWrite: true,
    });
    expect(await screen.findByRole('status')).toHaveTextContent(
      /Official Revision Recorded · usd-nfp__2026-09 \(rev-1\)/i,
    );
  });

  it('7. surfaces loading, permission_denied, stale_revision, and duplicate_release errors safely', async () => {
    const user = userEvent.setup();
    const listDeferred = createDeferred<{
      status: 'ready';
      data: EconomicReleaseDoc[];
      source: 'firestore';
      fetchedAtIso: string;
    }>();
    hoisted.mockFetchEconomicReleasesReadOnly.mockReturnValueOnce(
      listDeferred.promise,
    );

    render(<AdminReleaseManagementView />);
    expect(
      screen.getByText(/Loading official releases from Firestore/i),
    ).toBeInTheDocument();

    listDeferred.resolve({
      status: 'ready',
      data: makeSampleReleases(),
      source: 'firestore',
      fetchedAtIso: '2026-11-01T12:00:00.000Z',
    });

    await screen.findByRole('article', {
      name: /Release usd-nfp__2026-09/i,
    });

    // Permission denied error
    hoisted.mockCreateScheduledRelease.mockResolvedValueOnce({
      ok: false,
      committed: false,
      reason: 'permission_denied',
      message: 'Firestore denied permission.',
      releaseId: 'usd-nfp__2026-10',
    });

    await user.selectOptions(
      screen.getByLabelText(/USD Macro Indicator/i),
      'usd-nfp',
    );
    await user.type(screen.getByLabelText(/Reference Period/i), '2026-10');
    await user.type(
      screen.getByLabelText(/Release Date \(ET\)/i),
      '2026-11-06',
    );
    await user.click(
      screen.getByRole('button', {
        name: /Review Scheduled Release Confirmation/i,
      }),
    );
    await user.click(
      screen.getByRole('button', {
        name: /Confirm & Create Scheduled Release/i,
      }),
    );

    const permAlert = await screen.findByRole('alert');
    expect(permAlert).toHaveTextContent(/permission_denied/i);
    expect(permAlert).toHaveTextContent(
      /Firestore denied write permission under security rules/i,
    );

    // Duplicate release error (reuse existing locked draft confirmation)
    hoisted.mockCreateScheduledRelease.mockResolvedValueOnce({
      ok: false,
      committed: false,
      reason: 'duplicate_release',
      message: 'Scheduled release "usd-nfp__2026-10" already exists on the server.',
      releaseId: 'usd-nfp__2026-10',
    });

    await user.click(
      screen.getByRole('button', {
        name: /Confirm & Create Scheduled Release/i,
      }),
    );

    const dupAlert = await screen.findByRole('alert');
    expect(dupAlert).toHaveTextContent(/duplicate_release/i);
    expect(dupAlert).toHaveTextContent(/already exists on the server/i);

    // Permission denied + Stale revision error during revision flow
    await user.click(
      screen.getByRole('tab', { name: /Record Official Revision/i }),
    );
    await user.type(screen.getByLabelText(/Revised Official Value/i), '225');
    await user.type(
      screen.getByLabelText(/Revision Source URL/i),
      'https://www.bls.gov/news.release/empsit.nr0.htm',
    );
    await user.type(
      screen.getByLabelText(/Revision Publication Timestamp \(UTC\)/i),
      '2026-11-06T13:30:00Z',
    );
    await user.type(
      screen.getByLabelText(/Official Revision Note/i),
      'Audit note',
    );

    hoisted.mockRecordOfficialRevision.mockResolvedValueOnce({
      ok: false,
      committed: false,
      reason: 'stale_revision',
      message: 'Stale revision: server has revisionNumber 1.',
      releaseId: 'usd-nfp__2026-09',
    });

    await user.click(
      screen.getByRole('button', { name: /Review Official Revision/i }),
    );
    await user.click(
      screen.getByRole('button', {
        name: /Confirm & Record Official Revision/i,
      }),
    );

    const staleAlert = await screen.findByRole('alert');
    expect(staleAlert).toHaveTextContent(/stale_revision/i);
    expect(staleAlert).toHaveTextContent(/Latest releases have been refreshed/i);
  });

  it('8. maintains mobile-first responsive layout classes and >=44px touch targets across narrow viewports', async () => {
    const widths = [320, 360, 390];
    const originalInnerWidth = window.innerWidth;

    try {
      const { container } = render(<AdminReleaseManagementView />);
      await screen.findByRole('article', {
        name: /Release usd-nfp__2026-09/i,
      });

      for (const width of widths) {
        Object.defineProperty(window, 'innerWidth', {
          value: width,
          configurable: true,
          writable: true,
        });
        window.dispatchEvent(new Event('resize'));

        const mainGrid = container.querySelector(
          'div.grid.grid-cols-1.gap-6.lg\\:grid-cols-12',
        );
        expect(mainGrid).not.toBeNull();

        const buttons = Array.from(container.querySelectorAll('button'));
        for (const btn of buttons) {
          expect(btn.className).toContain('min-h-[44px]');
        }

        const allElements = Array.from(container.querySelectorAll('*'));
        for (const el of allElements) {
          const classAttr = el.getAttribute('class') ?? '';
          expect(classAttr).not.toMatch(/\bw-\[\d{3,}px\]/);
        }
      }
    } finally {
      Object.defineProperty(window, 'innerWidth', {
        value: originalInnerWidth,
        configurable: true,
        writable: true,
      });
    }
  });
});
