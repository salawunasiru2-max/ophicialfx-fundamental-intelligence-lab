// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BEA_SNAPSHOT_URLS,
  resetBeaConnectorStateForTesting,
} from '../../../services/beaSnapshotConnectorService';
import { BeaSnapshotPreviewCard } from '../BeaSnapshotPreviewCard';

const VALID_SHA =
  '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

function jsonResponse(
  body: unknown,
  status = 200,
  headers?: Record<string, string>,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...headers,
    },
  });
}

// Synthetic fixtures structured identically to public BEA snapshots without fake live readings
function makeGdpFixture(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: '1.0.0',
    indicatorId: 'usd-gdp',
    indicatorCode: 'GDP',
    sourceAgency: 'Bureau of Economic Analysis (BEA)',
    generatedAtUtc: new Date().toISOString(),
    sourceFile: 'NipaDataQ.txt',
    sourceLastModified: '2026-12-01T13:30:00.000Z',
    validationStatus: 'valid',
    series: [
      {
        seriesCode: 'A191RL',
        sourceTable: 'T10101',
        resolvedLine: 1,
        frequency: 'Quarterly',
        metricName: 'Fisher Quantity Index',
        calculationType: 'Percent change, annual rate',
        observations: [
          { period: '2020Q1', value: 0 },
          { period: '2020Q2', value: 2.5 },
        ],
      },
      {
        seriesCode: 'A191RX',
        sourceTable: 'T10106',
        resolvedLine: 1,
        frequency: 'Quarterly',
        metricName: 'Chained Dollars',
        calculationType: 'Level',
        observations: [
          { period: '2020Q1', value: 1000000 },
          { period: '2020Q2', value: 1006250 },
        ],
      },
    ],
    sha256: VALID_SHA,
    ...overrides,
  };
}

function makePceHeadlineFixture(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: '1.0.0',
    indicatorId: 'usd-pce-headline',
    indicatorCode: 'PCE_HEADLINE',
    sourceAgency: 'Bureau of Economic Analysis (BEA)',
    generatedAtUtc: new Date().toISOString(),
    sourceFile: 'NipaDataM.txt',
    sourceLastModified: '2026-12-01T13:30:00.000Z',
    validationStatus: 'valid',
    series: [
      {
        seriesCode: 'DPCERG',
        sourceTable: 'T20804',
        resolvedLine: 1,
        frequency: 'Monthly',
        metricName: 'Fisher Price Index',
        calculationType: 'Level',
        observations: [
          { period: '2020M01', value: 100.0 },
          { period: '2020M02', value: 100.2 },
        ],
      },
      {
        seriesCode: 'DPCERGM',
        sourceTable: 'T20807',
        resolvedLine: 1,
        frequency: 'Monthly',
        metricName: 'Fisher Price Index',
        calculationType: 'Percent change',
        observations: [
          { period: '2020M01', value: 0 },
          { period: '2020M02', value: 0.2 },
        ],
      },
    ],
    sha256: VALID_SHA,
    ...overrides,
  };
}

function makePceCoreFixture(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: '1.0.0',
    indicatorId: 'usd-pce-core',
    indicatorCode: 'PCE_CORE',
    sourceAgency: 'Bureau of Economic Analysis (BEA)',
    generatedAtUtc: new Date().toISOString(),
    sourceFile: 'NipaDataM.txt',
    sourceLastModified: '2026-12-01T13:30:00.000Z',
    validationStatus: 'valid',
    series: [
      {
        seriesCode: 'DPCCRG',
        sourceTable: 'T20804',
        resolvedLine: 25,
        frequency: 'Monthly',
        metricName: 'Fisher Price Index',
        calculationType: 'Level',
        observations: [
          { period: '2020M01', value: 110.0 },
          { period: '2020M02', value: 110.1 },
        ],
      },
      {
        seriesCode: 'DPCCRGM',
        sourceTable: 'T20807',
        resolvedLine: 25,
        frequency: 'Monthly',
        metricName: 'Fisher Price Index',
        calculationType: 'Percent change',
        observations: [
          { period: '2020M01', value: 0.1 },
          { period: '2020M02', value: 0.3 },
        ],
      },
    ],
    sha256: VALID_SHA,
    ...overrides,
  };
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

describe('BeaSnapshotPreviewCard Component (Step 9 Integration Tests)', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    resetBeaConnectorStateForTesting();
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    window.sessionStorage.clear();
    resetBeaConnectorStateForTesting();
  });

  it('renders idle state on mount with published-data and annualization notices and performs zero auto-fetches', () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    render(<BeaSnapshotPreviewCard />);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.getByText('Idle (Manual Refresh Only)')).toBeInTheDocument();
    expect(
      screen.getByText(/Published Economic Data \(Not Real-Time\):/),
    ).toBeInTheDocument();
    expect(screen.getByText(/Rate & Unit Distinction:/)).toBeInTheDocument();

    expect(
      screen.getByRole('article', { name: 'Real GDP BEA Snapshot' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('article', { name: 'Headline PCE BEA Snapshot' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('article', { name: 'Core PCE BEA Snapshot' }),
    ).toBeInTheDocument();
  });

  it('displays loading state with aria-busy during Fetch All 3 and renders all indicators, units, annualization badges, and valid zero', async () => {
    const user = userEvent.setup();
    const gdpDeferred = createDeferred<Response>();
    const headlineDeferred = createDeferred<Response>();
    const coreDeferred = createDeferred<Response>();

    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === BEA_SNAPSHOT_URLS.gdp) return gdpDeferred.promise;
      if (url === BEA_SNAPSHOT_URLS.pceHeadline) return headlineDeferred.promise;
      if (url === BEA_SNAPSHOT_URLS.pceCore) return coreDeferred.promise;
      return Promise.resolve(jsonResponse({ error: 'unexpected' }, 404));
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<BeaSnapshotPreviewCard />);

    const fetchAllBtn = screen.getByRole('button', {
      name: /Fetch All 3 BEA Snapshots/i,
    });
    await user.click(fetchAllBtn);

    expect(fetchAllBtn).toHaveAttribute('aria-busy', 'true');
    expect(fetchAllBtn).toBeDisabled();
    expect(screen.getByText('Fetching BEA...')).toBeInTheDocument();
    expect(
      screen.getByText(/Fetching and validating Real GDP snapshot/i),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Fetching and validating Headline PCE snapshot/i),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Fetching and validating Core PCE snapshot/i),
    ).toBeInTheDocument();

    gdpDeferred.resolve(jsonResponse(makeGdpFixture()));
    headlineDeferred.resolve(jsonResponse(makePceHeadlineFixture()));
    coreDeferred.resolve(jsonResponse(makePceCoreFixture()));

    expect(await screen.findByText('3/3 Ready')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(3);

    const gdpArticle = screen.getByRole('article', {
      name: 'Real GDP BEA Snapshot',
    });
    expect(
      within(gdpArticle).getByText('Annualized (SAAR)'),
    ).toBeInTheDocument();
    expect(
      within(gdpArticle).getByText('Chained Dollars Level (SA, Scale -6)'),
    ).toBeInTheDocument();
    expect(within(gdpArticle).getByText('2.5%')).toBeInTheDocument();
    expect(within(gdpArticle).getByText('0.0%')).toBeInTheDocument();
    expect(within(gdpArticle).getByText('1,006,250M')).toBeInTheDocument();

    const headlineArticle = screen.getByRole('article', {
      name: 'Headline PCE BEA Snapshot',
    });
    expect(
      within(headlineArticle).getByText('Non-Annualized MoM % (SA)'),
    ).toBeInTheDocument();
    expect(
      within(headlineArticle).getByText('Price Index Level (SA)'),
    ).toBeInTheDocument();
    expect(within(headlineArticle).getByText('0.2%')).toBeInTheDocument();
    expect(within(headlineArticle).getByText('0.0%')).toBeInTheDocument();

    const coreArticle = screen.getByRole('article', {
      name: 'Core PCE BEA Snapshot',
    });
    expect(
      within(coreArticle).getByText('Non-Annualized MoM % (SA)'),
    ).toBeInTheDocument();
    expect(within(coreArticle).getByText('0.3%')).toBeInTheDocument();
  });

  it('displays explicit error banners for network/CORS failure and HTTP 404, 429, and 500 responses', async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    render(<BeaSnapshotPreviewCard />);

    const gdpArticle = screen.getByRole('article', {
      name: 'Real GDP BEA Snapshot',
    });
    const headlineArticle = screen.getByRole('article', {
      name: 'Headline PCE BEA Snapshot',
    });
    const coreArticle = screen.getByRole('article', {
      name: 'Core PCE BEA Snapshot',
    });

    // 1. Network / CORS failure (TypeError('Failed to fetch'))
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await user.click(
      within(gdpArticle).getByRole('button', { name: 'Fetch Real GDP' }),
    );
    const netAlert = await within(gdpArticle).findByRole('alert');
    expect(netAlert).toHaveTextContent(
      /Real GDP Snapshot Request Failed \(NETWORK_ERROR\)/,
    );
    expect(netAlert).toHaveTextContent(
      /Browser CORS check blocked or lost connection before reading the response/,
    );

    // 2. HTTP 404 Not Found
    fetchMock.mockResolvedValueOnce(
      new Response('<html>Not Found</html>', {
        status: 404,
        headers: { 'Content-Type': 'text/html' },
      }),
    );
    await user.click(
      within(gdpArticle).getByRole('button', { name: 'Fetch Real GDP' }),
    );
    const alert404 = await within(gdpArticle).findByRole('alert');
    expect(alert404).toHaveTextContent(/HTTP_ERROR · HTTP 404/);

    // 3. HTTP 429 Rate Limited with Retry-After header
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ error: 'too many requests' }, 429, { 'Retry-After': '60' }),
    );
    await user.click(
      within(headlineArticle).getByRole('button', {
        name: 'Fetch Headline PCE',
      }),
    );
    const alert429 = await within(headlineArticle).findByRole('alert');
    expect(alert429).toHaveTextContent(/RATE_LIMITED · HTTP 429/);
    expect(alert429).toHaveTextContent(/Retry-After header: 60s/);

    // 4. HTTP 500 Internal Server Error
    fetchMock.mockResolvedValueOnce(
      new Response('Internal Server Error', { status: 500 }),
    );
    await user.click(
      within(coreArticle).getByRole('button', { name: 'Fetch Core PCE' }),
    );
    const alert500 = await within(coreArticle).findByRole('alert');
    expect(alert500).toHaveTextContent(/HTTP_ERROR · HTTP 500/);
  });

  it('displays a stale snapshot warning banner when generatedAtUtc exceeds the freshness window', async () => {
    const user = userEvent.setup();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse(
          makeGdpFixture({ generatedAtUtc: '2020-01-01T00:00:00.000Z' }),
        ),
      );
    vi.stubGlobal('fetch', fetchMock);

    render(<BeaSnapshotPreviewCard />);

    await user.click(screen.getByRole('button', { name: 'Fetch Real GDP' }));

    const gdpArticle = screen.getByRole('article', {
      name: 'Real GDP BEA Snapshot',
    });
    const staleBanner = await within(gdpArticle).findByRole('status');
    expect(staleBanner).toHaveTextContent(/Stale Snapshot Warning/);
    expect(
      within(gdpArticle).getByText(/Stale · \d+(\.\d+)?h old/),
    ).toBeInTheDocument();
  });

  it('renders Missing / N/A without fake zeros when previous observations are absent and displays Core PCE line drift notices', async () => {
    const user = userEvent.setup();
    const singleObsGdp = makeGdpFixture({
      series: [
        {
          ...makeGdpFixture().series[0],
          observations: [{ period: '2021Q1', value: 1.5 }],
        },
        {
          ...makeGdpFixture().series[1],
          observations: [{ period: '2021Q1', value: 1500000 }],
        },
      ],
    });
    const driftedCorePce = makePceCoreFixture({
      series: [
        { ...makePceCoreFixture().series[0], resolvedLine: 26 },
        { ...makePceCoreFixture().series[1], resolvedLine: 26 },
      ],
    });

    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === BEA_SNAPSHOT_URLS.gdp) {
        return Promise.resolve(jsonResponse(singleObsGdp));
      }
      if (url === BEA_SNAPSHOT_URLS.pceCore) {
        return Promise.resolve(jsonResponse(driftedCorePce));
      }
      return Promise.resolve(jsonResponse({ error: 'unexpected' }, 404));
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<BeaSnapshotPreviewCard />);

    await user.click(screen.getByRole('button', { name: 'Fetch Real GDP' }));
    const gdpArticle = screen.getByRole('article', {
      name: 'Real GDP BEA Snapshot',
    });
    const missingCells = await within(gdpArticle).findAllByText('Missing / N/A');
    expect(missingCells).toHaveLength(2);
    expect(within(gdpArticle).queryByText('0.0%')).not.toBeInTheDocument();
    expect(within(gdpArticle).queryByText('0M')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Fetch Core PCE' }));
    const coreArticle = screen.getByRole('article', {
      name: 'Core PCE BEA Snapshot',
    });
    expect(
      await within(coreArticle).findByText('Core PCE NIPA Line Resolution Notice'),
    ).toBeInTheDocument();
    expect(
      within(coreArticle).getByText(
        /DPCCRGM \(T20807\) dynamically resolved on NIPA line 26 instead of expected line 25/,
      ),
    ).toBeInTheDocument();
    expect(
      within(coreArticle).getAllByText(/Line 26 \(Expected 25\)/),
    ).toHaveLength(2);
  });

  it('rejects malformed JSON, HTML 200 responses, missing sha256, mismatched indicatorCode, invalid period, and null observation values', async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    render(<BeaSnapshotPreviewCard />);

    const gdpArticle = screen.getByRole('article', {
      name: 'Real GDP BEA Snapshot',
    });
    const gdpFetchBtn = within(gdpArticle).getByRole('button', {
      name: 'Fetch Real GDP',
    });

    const invalidResponses: Response[] = [
      new Response('{not-json', {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
      new Response('<!doctype html><html><body>Hello</body></html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      }),
      jsonResponse(makeGdpFixture({ sha256: '' })),
      jsonResponse(makeGdpFixture({ indicatorCode: 'PCE_CORE' })),
      jsonResponse(
        makeGdpFixture({
          series: [
            {
              ...makeGdpFixture().series[0],
              observations: [{ period: '2020M01', value: 1.0 }],
            },
            makeGdpFixture().series[1],
          ],
        }),
      ),
      jsonResponse(
        makeGdpFixture({
          series: [
            {
              ...makeGdpFixture().series[0],
              observations: [{ period: '2020Q1', value: null }],
            },
            makeGdpFixture().series[1],
          ],
        }),
      ),
    ];

    for (const badResponse of invalidResponses) {
      fetchMock.mockResolvedValueOnce(badResponse);
      await user.click(gdpFetchBtn);
      const alert = await within(gdpArticle).findByRole('alert');
      expect(alert).toHaveTextContent(/MALFORMED_RESPONSE/);
      expect(within(gdpArticle).queryByText('1,006,250M')).not.toBeInTheDocument();
    }
  });

  it('supports Fetch, Force Refresh, Session Cache hit, and Clear Cache button workflows', async () => {
    const user = userEvent.setup();
    let callCount = 0;
    const fetchMock = vi.fn(async () => {
      callCount += 1;
      return jsonResponse(
        makePceCoreFixture({
          series: [
            makePceCoreFixture().series[0],
            {
              ...makePceCoreFixture().series[1],
              observations: [
                { period: '2020M01', value: 0.1 },
                { period: '2020M02', value: callCount === 1 ? 0.3 : 0.6 },
              ],
            },
          ],
        }),
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const view = render(<BeaSnapshotPreviewCard />);
    const coreArticle = screen.getByRole('article', {
      name: 'Core PCE BEA Snapshot',
    });

    // 1. Live Fetch populates sessionStorage cache
    await user.click(
      within(coreArticle).getByRole('button', { name: 'Fetch Core PCE' }),
    );
    expect(await within(coreArticle).findByText('0.3%')).toBeInTheDocument();
    expect(
      within(coreArticle).getByText(/HTTP 200 · Live CORS GET/),
    ).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(
      window.sessionStorage.getItem('ophicialfx:bea:snapshot:v1:usd-pce-core'),
    ).not.toBeNull();

    // 2. Remount in idle state detects cached session entry and Fetch reads from Session Cache (0 network calls)
    view.unmount();
    render(<BeaSnapshotPreviewCard />);
    const coreArticleAfterRemount = screen.getByRole('article', {
      name: 'Core PCE BEA Snapshot',
    });
    expect(
      within(coreArticleAfterRemount).getByText(/Cached session entry available/),
    ).toBeInTheDocument();

    await user.click(
      within(coreArticleAfterRemount).getByRole('button', {
        name: 'Fetch Core PCE',
      }),
    );
    expect(
      await within(coreArticleAfterRemount).findByText('0.3%'),
    ).toBeInTheDocument();
    expect(
      within(coreArticleAfterRemount).getByText(/HTTP 200 · Session Cache/),
    ).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // 3. Force Refresh bypasses Session Cache and fetches updated reading
    await user.click(
      within(coreArticleAfterRemount).getByRole('button', {
        name: 'Force Refresh',
      }),
    );
    expect(
      await within(coreArticleAfterRemount).findByText('0.6%'),
    ).toBeInTheDocument();
    expect(
      within(coreArticleAfterRemount).getByText(/HTTP 200 · Live CORS GET/),
    ).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // 4. Clear Cache removes sessionStorage entry and resets Core PCE card to idle
    await user.click(
      within(coreArticleAfterRemount).getByRole('button', {
        name: 'Clear Cache',
      }),
    );
    expect(
      window.sessionStorage.getItem('ophicialfx:bea:snapshot:v1:usd-pce-core'),
    ).toBeNull();
    expect(
      within(coreArticleAfterRemount).getByText(/No figures are preloaded or simulated/),
    ).toBeInTheDocument();
  });
});
