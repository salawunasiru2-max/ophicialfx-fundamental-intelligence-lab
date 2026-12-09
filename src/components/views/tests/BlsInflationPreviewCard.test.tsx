// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearBlsGetCache,
  fetchVerifiedBlsSeriesViaBrowserGet,
  resetBlsConnectorStateForTesting,
} from '../../../services/blsDataConnectorService';
import { BlsInflationPreviewCard } from '../BlsInflationPreviewCard';

interface MockBlsPoint {
  year: string;
  period: string;
  periodName: string;
  value: string;
  footnotes: Array<{ code?: string; text?: string }>;
}

function makeMonthlyPoint(
  year: number,
  month: number,
  value: string,
  footnotes: Array<{ code?: string; text?: string }> = [],
): MockBlsPoint {
  const monthNames = [
    'January',
    'February',
    'March',
    'April',
    'May',
    'June',
    'July',
    'August',
    'September',
    'October',
    'November',
    'December',
  ];
  const monthStr = String(month).padStart(2, '0');
  return {
    year: String(year),
    period: `M${monthStr}`,
    periodName: monthNames[month - 1] ?? 'Unknown',
    value,
    footnotes,
  };
}

function makeBlsV1Response(
  seriesId: string,
  data: MockBlsPoint[],
  status = 200,
): Response {
  return new Response(
    JSON.stringify({
      status: 'REQUEST_SUCCEEDED',
      responseTime: 16,
      message: [],
      Results: {
        series: [
          {
            seriesID: seriesId,
            data,
          },
        ],
      },
    }),
    {
      status,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
      },
    },
  );
}

function makeStandardFixtureForSeries(seriesId: string): MockBlsPoint[] {
  switch (seriesId) {
    case 'CUSR0000SA0':
      return [
        makeMonthlyPoint(2025, 11, '310.000'),
        makeMonthlyPoint(2026, 10, '320.000'),
        makeMonthlyPoint(2026, 11, '321.600'),
      ];
    case 'CUSR0000SA0L1E':
      return [
        makeMonthlyPoint(2025, 11, '320.000'),
        makeMonthlyPoint(2026, 10, '330.000'),
        makeMonthlyPoint(2026, 11, '330.000'), // 0.00% MoM
      ];
    case 'WPSFD4':
      return [
        makeMonthlyPoint(2025, 11, '145.000'),
        makeMonthlyPoint(2026, 10, '149.500', [
          {
            code: 'P',
            text: 'Preliminary. Subject to monthly revision.',
          },
        ]),
        makeMonthlyPoint(2026, 11, '150.248', [
          {
            code: 'P',
            text: 'Preliminary. Subject to monthly revision.',
          },
        ]),
      ];
    case 'WPSFD49104':
    default:
      return [
        makeMonthlyPoint(2025, 11, '142.000'),
        makeMonthlyPoint(2026, 10, '146.500', [
          {
            code: 'P',
            text: 'Preliminary. Subject to monthly revision.',
          },
        ]),
        makeMonthlyPoint(2026, 11, '147.086', [
          {
            code: 'P',
            text: 'Preliminary. Subject to monthly revision.',
          },
        ]),
      ];
  }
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

describe('BlsInflationPreviewCard Component (Step 10 Stage C)', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    resetBlsConnectorStateForTesting();
    clearBlsGetCache();
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    window.sessionStorage.clear();
    resetBlsConnectorStateForTesting();
    clearBlsGetCache();
  });

  it('A. renders idle initial state without auto-fetching, represents all 4 indicators, and displays published-data & SA-vs-NSA disclosures', () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    render(<BlsInflationPreviewCard />);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.getByText('25 / 25 remaining')).toBeInTheDocument();
    expect(screen.getByText('0/4 Loaded')).toBeInTheDocument();

    expect(
      screen.getByText(/Published Economic Releases \(Not Real-Time\):/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Derived SA vs Official NSA Disclosure:/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        /reflects SA index growth rather than BLS published NSA 12-month headline rates/i,
      ),
    ).toBeInTheDocument();

    expect(
      screen.getByRole('article', { name: 'Headline CPI Inflation Card' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('article', { name: 'Core CPI Inflation Card' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('article', { name: 'Headline PPI Inflation Card' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('article', { name: 'Core PPI Inflation Card' }),
    ).toBeInTheDocument();
  });

  it('B. shows loading state with aria-busy, disables buttons during active Fetch All 4, and renders all 4 verified indicators cleanly upon resolution', async () => {
    const user = userEvent.setup();
    const firstDeferred = createDeferred<Response>();
    const requestedUrls: string[] = [];

    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      requestedUrls.push(url);
      expect(init?.method).toBe('GET');
      expect(init?.headers).toBeUndefined();
      expect(init?.body).toBeUndefined();

      const seriesId = url.split('/').pop() ?? '';
      if (seriesId === 'CUSR0000SA0') {
        return firstDeferred.promise;
      }
      return Promise.resolve(
        makeBlsV1Response(seriesId, makeStandardFixtureForSeries(seriesId)),
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<BlsInflationPreviewCard />);

    const fetchAllBtn = screen.getByRole('button', {
      name: /Fetch All 4 CPI & PPI/i,
    });
    const batchForceBtn = screen.getAllByRole('button', {
      name: 'Force Refresh',
    })[0];
    const clearBtn = screen.getByRole('button', {
      name: 'Clear CPI/PPI Cache',
    });

    await user.click(fetchAllBtn);

    expect(fetchAllBtn).toHaveAttribute('aria-busy', 'true');
    expect(fetchAllBtn).toBeDisabled();
    expect(batchForceBtn).toBeDisabled();
    expect(clearBtn).toBeDisabled();
    expect(screen.getByText('Fetching CPI & PPI...')).toBeInTheDocument();
    expect(
      screen.getByText(/Requesting Headline CPI \(CUSR0000SA0\)/i),
    ).toBeInTheDocument();

    firstDeferred.resolve(
      makeBlsV1Response('CUSR0000SA0', makeStandardFixtureForSeries('CUSR0000SA0')),
    );

    expect(await screen.findByText('4/4 Loaded')).toBeInTheDocument();
    expect(screen.getByText('21 / 25 remaining')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(requestedUrls).toEqual([
      'https://api.bls.gov/publicAPI/v1/timeseries/data/CUSR0000SA0',
      'https://api.bls.gov/publicAPI/v1/timeseries/data/CUSR0000SA0L1E',
      'https://api.bls.gov/publicAPI/v1/timeseries/data/WPSFD4',
      'https://api.bls.gov/publicAPI/v1/timeseries/data/WPSFD49104',
    ]);

    // F. Verify exact mapping, base periods, units & rendered values across all 4 cards
    const headlineCpiCard = screen.getByRole('article', {
      name: 'Headline CPI Inflation Card',
    });
    expect(within(headlineCpiCard).getByText(/CPI-HEADLINE · CUSR0000SA0 · SA/)).toBeInTheDocument();
    expect(within(headlineCpiCard).getByText(/Base: 1982-84 = 100 · Index \(1982-84 = 100, SA\)/)).toBeInTheDocument();
    expect(within(headlineCpiCard).getByText('321.600')).toBeInTheDocument();
    expect(within(headlineCpiCard).getByText('+0.50%')).toBeInTheDocument();

    const coreCpiCard = screen.getByRole('article', {
      name: 'Core CPI Inflation Card',
    });
    expect(within(coreCpiCard).getByText(/CPI-CORE · CUSR0000SA0L1E · SA/)).toBeInTheDocument();
    expect(within(coreCpiCard).getAllByText('330.000')).toHaveLength(2);
    expect(within(coreCpiCard).getByText('0.00%')).toBeInTheDocument();

    const headlinePpiCard = screen.getByRole('article', {
      name: 'Headline PPI Inflation Card',
    });
    expect(within(headlinePpiCard).getByText(/PPI-HEADLINE · WPSFD4 · SA/)).toBeInTheDocument();
    expect(within(headlinePpiCard).getByText(/Base: Nov 2009 = 100 · Index \(Nov 2009 = 100, SA\)/)).toBeInTheDocument();
    expect(within(headlinePpiCard).getByText('150.248')).toBeInTheDocument();
    expect(within(headlinePpiCard).getAllByText('Preliminary (P)')).toHaveLength(2);

    const corePpiCard = screen.getByRole('article', {
      name: 'Core PPI Inflation Card',
    });
    expect(within(corePpiCard).getByText(/PPI-CORE · WPSFD49104 · SA/)).toBeInTheDocument();
    expect(within(corePpiCard).getByText(/Base: Apr 2010 = 100 · Index \(Apr 2010 = 100, SA\)/)).toBeInTheDocument();
    expect(within(corePpiCard).getByText('147.086')).toBeInTheDocument();
    expect(within(corePpiCard).getAllByText('Preliminary (P)')).toHaveLength(2);
  });

  it('C. enforces economic data integrity: preserves numeric zero, handles Oct 2025 X gap without false MoM/YoY, preserves Missing / N/A & P/X footnotes, and distinguishes SA YoY from NSA', async () => {
    const user = userEvent.setup();

    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      const seriesId = url.split('/').pop() ?? '';

      if (seriesId === 'CUSR0000SA0') {
        // Latest month 2025-10 is explicitly unavailable with X footnote (no prior-year 2024-10 either)
        return Promise.resolve(
          makeBlsV1Response('CUSR0000SA0', [
            makeMonthlyPoint(2025, 9, '324.000'),
            makeMonthlyPoint(2025, 10, '-', [
              {
                code: 'X',
                text: 'Data unavailable due to the 2025 lapse in appropriations',
              },
            ]),
          ]),
        );
      }

      if (seriesId === 'CUSR0000SA0L1E') {
        // Nov 2025 index after Oct 2025 X gap: MoM must be Missing / N/A (not interpolated to Sep), YoY computes vs Nov 2024
        return Promise.resolve(
          makeBlsV1Response('CUSR0000SA0L1E', [
            makeMonthlyPoint(2024, 11, '310.000'),
            makeMonthlyPoint(2025, 9, '325.000'),
            makeMonthlyPoint(2025, 10, '-', [
              { code: 'X', text: 'Unavailable during lapse' },
            ]),
            makeMonthlyPoint(2025, 11, '325.500'),
          ]),
        );
      }

      if (seriesId === 'WPSFD4') {
        // Preserves valid numeric 0.000 index level and missing prior calendar month + missing prior year
        return Promise.resolve(
          makeBlsV1Response('WPSFD4', [
            makeMonthlyPoint(2026, 9, '149.000'),
            // 2026-10 omitted
            makeMonthlyPoint(2026, 11, '0.0', [
              { code: 'P', text: 'Preliminary. Subject to revision.' },
            ]),
          ]),
        );
      }

      return Promise.resolve(
        makeBlsV1Response('WPSFD49104', [
          makeMonthlyPoint(2025, 11, '145.000'),
          makeMonthlyPoint(2026, 10, '145.000'),
          makeMonthlyPoint(2026, 11, '145.000'), // 0.00% MoM and 0.00% YoY
        ]),
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<BlsInflationPreviewCard />);

    // 1. Fetch Headline CPI (latest 2025-10 unavailable X)
    const cpiCard = screen.getByRole('article', {
      name: 'Headline CPI Inflation Card',
    });
    await user.click(
      within(cpiCard).getByRole('button', { name: 'Fetch Headline CPI' }),
    );
    expect(await within(cpiCard).findByText('Missing (X)')).toBeInTheDocument();
    expect(
      within(cpiCard).getByText(/Missing \(X\) Official Notice:/),
    ).toBeInTheDocument();
    expect(
      within(cpiCard).getByText(/Data unavailable due to the 2025 lapse in appropriations/),
    ).toBeInTheDocument();
    // Latest index, MoM, YoY must all render Missing / N/A (not 0)
    expect(within(cpiCard).getAllByText('Missing / N/A').length).toBeGreaterThanOrEqual(3);
    expect(within(cpiCard).queryByText('0.000')).not.toBeInTheDocument();

    // 2. Fetch Core CPI (2025-11 after 2025-10 X gap)
    const coreCpiCard = screen.getByRole('article', {
      name: 'Core CPI Inflation Card',
    });
    await user.click(
      within(coreCpiCard).getByRole('button', { name: 'Fetch Core CPI' }),
    );
    expect(await within(coreCpiCard).findByText('325.500')).toBeInTheDocument();
    // MoM vs missing 2025-10 must be Missing / N/A, while YoY vs 2024-11 is computed (+5.00%)
    expect(within(coreCpiCard).getByText('+5.00%')).toBeInTheDocument();
    expect(within(coreCpiCard).getAllByText('Missing / N/A').length).toBeGreaterThanOrEqual(2);
    expect(
      within(coreCpiCard).getByText(/Derived 12-Month % Change \(from SA Index\)/),
    ).toBeInTheDocument();
    expect(within(coreCpiCard).getByText(/Not official NSA rate/)).toBeInTheDocument();

    // 3. Fetch Headline PPI (numeric zero level preserved + omitted prior month + missing prior year + P badge)
    const ppiCard = screen.getByRole('article', {
      name: 'Headline PPI Inflation Card',
    });
    await user.click(
      within(ppiCard).getByRole('button', { name: 'Fetch Headline PPI' }),
    );
    expect(await within(ppiCard).findByText('0.000')).toBeInTheDocument();
    expect(within(ppiCard).getByText('Preliminary (P)')).toBeInTheDocument();
    expect(within(ppiCard).getAllByText('Missing / N/A')).toHaveLength(3); // Previous obs, MoM, YoY
    expect(
      within(ppiCard).getByText(/Prior calendar month not present/),
    ).toBeInTheDocument();

    // 4. Fetch Core PPI (preserves exact 0.00% MoM and 0.00% YoY)
    const corePpiCard = screen.getByRole('article', {
      name: 'Core PPI Inflation Card',
    });
    await user.click(
      within(corePpiCard).getByRole('button', { name: 'Fetch Core PPI' }),
    );
    expect(await within(corePpiCard).findAllByText('0.00%')).toHaveLength(2);
  });

  it('D. displays explicit understandable errors for HTTP 404, 429, 500, network/CORS failures, and shared daily quota exhaustion', async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    render(<BlsInflationPreviewCard />);

    const cpiCard = screen.getByRole('article', {
      name: 'Headline CPI Inflation Card',
    });
    const coreCpiCard = screen.getByRole('article', {
      name: 'Core CPI Inflation Card',
    });
    const ppiCard = screen.getByRole('article', {
      name: 'Headline PPI Inflation Card',
    });
    const corePpiCard = screen.getByRole('article', {
      name: 'Core PPI Inflation Card',
    });

    // 1. HTTP 404
    fetchMock.mockResolvedValueOnce(
      new Response('Not Found', { status: 404, statusText: 'Not Found' }),
    );
    await user.click(
      within(cpiCard).getByRole('button', { name: 'Fetch Headline CPI' }),
    );
    const alert404 = await within(cpiCard).findByRole('alert');
    expect(alert404).toHaveTextContent(/HTTP_ERROR · HTTP 404/);

    // 2. HTTP 429
    fetchMock.mockResolvedValueOnce(
      new Response('Too Many Requests', {
        status: 429,
        statusText: 'Too Many Requests',
        headers: { 'Retry-After': '90' },
      }),
    );
    await user.click(
      within(coreCpiCard).getByRole('button', { name: 'Fetch Core CPI' }),
    );
    const alert429 = await within(coreCpiCard).findByRole('alert');
    expect(alert429).toHaveTextContent(/RATE_LIMITED · HTTP 429/);
    expect(alert429).toHaveTextContent(/Retry-After: 90s/);

    // 3. HTTP 500
    fetchMock.mockResolvedValueOnce(
      new Response('Server Error', {
        status: 500,
        statusText: 'Internal Server Error',
      }),
    );
    await user.click(
      within(ppiCard).getByRole('button', { name: 'Fetch Headline PPI' }),
    );
    const alert500 = await within(ppiCard).findByRole('alert');
    expect(alert500).toHaveTextContent(/HTTP_ERROR · HTTP 500/);

    // 4. Network / CORS failure (defaultMaxRetries=1 makes 2 fetch attempts)
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await user.click(
      within(corePpiCard).getByRole('button', { name: 'Fetch Core PPI' }),
    );
    const alertNet = await within(corePpiCard).findByRole('alert');
    expect(alertNet).toHaveTextContent(/NETWORK_ERROR/);
    expect(alertNet).toHaveTextContent(/CORS/i);

    // 5. Exhaust remaining daily quota via shared BLS connector (already used 5 -> burn 20 more)
    const burnMock = vi.fn(async () =>
      makeBlsV1Response('CES0000000001', [makeMonthlyPoint(2026, 10, '159000')]),
    );
    for (let i = 0; i < 20; i += 1) {
      await fetchVerifiedBlsSeriesViaBrowserGet(
        { indicatorId: 'usd-nfp', seriesId: 'CES0000000001' },
        { fetchFn: burnMock, minRequestIntervalMs: 0, forceRefresh: true },
      );
    }

    const callsBeforeQuotaClick = fetchMock.mock.calls.length;
    await user.click(
      within(cpiCard).getByRole('button', { name: 'Fetch Headline CPI' }),
    );
    const quotaAlert = await within(cpiCard).findByRole('alert');
    expect(quotaAlert).toHaveTextContent(/DAILY_LIMIT_EXCEEDED/);
    expect(quotaAlert).toHaveTextContent(/25 requests\/day/);
    expect(fetchMock).toHaveBeenCalledTimes(callsBeforeQuotaClick);
    expect(screen.getByText('0 / 25 remaining')).toBeInTheDocument();
    expect(
      screen.getAllByRole('button', { name: 'Force Refresh' })[0],
    ).toBeDisabled();
  });

  it('E. supports Session Cache hits, Force Refresh, scoped Clear CPI/PPI Cache preserving non-inflation BLS cache, consistent shared quota, and strictly target URLs only', async () => {
    const user = userEvent.setup();

    // Seed an unrelated BLS cache entry (LNS14000000 Unemployment Rate)
    const unempFetch = vi.fn(async () =>
      makeBlsV1Response('LNS14000000', [makeMonthlyPoint(2026, 10, '4.1')]),
    );
    const unempRes = await fetchVerifiedBlsSeriesViaBrowserGet(
      { indicatorId: 'usd-unrate', seriesId: 'LNS14000000' },
      { fetchFn: unempFetch, minRequestIntervalMs: 0 },
    );
    expect(unempRes.ok).toBe(true);
    expect(
      window.sessionStorage.getItem('ophicialfx:bls:get:v1:LNS14000000'),
    ).not.toBeNull();

    let cpiCallCount = 0;
    const requestedUrls: string[] = [];
    const cpiFetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      requestedUrls.push(url);
      cpiCallCount += 1;
      const latestVal = cpiCallCount === 1 ? '321.600' : '322.900';
      return makeBlsV1Response('CUSR0000SA0', [
        makeMonthlyPoint(2025, 11, '310.000'),
        makeMonthlyPoint(2026, 10, '320.000'),
        makeMonthlyPoint(2026, 11, latestVal),
      ]);
    });
    vi.stubGlobal('fetch', cpiFetchMock);

    const view = render(<BlsInflationPreviewCard />);
    expect(screen.getByText('24 / 25 remaining')).toBeInTheDocument();

    const cpiCard = screen.getByRole('article', {
      name: 'Headline CPI Inflation Card',
    });

    // 1. First fetch hits BLS GET & stores cache (24 -> 23 remaining)
    await user.click(
      within(cpiCard).getByRole('button', { name: 'Fetch Headline CPI' }),
    );
    expect(await within(cpiCard).findByText('321.600')).toBeInTheDocument();
    expect(
      within(cpiCard).getByText(/Fresh · Live BLS GET/),
    ).toBeInTheDocument();
    expect(cpiFetchMock).toHaveBeenCalledTimes(1);
    expect(screen.getByText('23 / 25 remaining')).toBeInTheDocument();
    expect(
      window.sessionStorage.getItem('ophicialfx:bls:get:v1:CUSR0000SA0'),
    ).not.toBeNull();

    // 2. Remount -> detects session cache in idle state & reads from Session Cache with 0 network calls and 0 quota used
    view.unmount();
    render(<BlsInflationPreviewCard />);
    const cpiCardRemounted = screen.getByRole('article', {
      name: 'Headline CPI Inflation Card',
    });
    expect(
      within(cpiCardRemounted).getByText(/Fresh session cache ready/),
    ).toBeInTheDocument();

    await user.click(
      within(cpiCardRemounted).getByRole('button', {
        name: 'Fetch Headline CPI',
      }),
    );
    expect(
      await within(cpiCardRemounted).findByText('321.600'),
    ).toBeInTheDocument();
    expect(
      within(cpiCardRemounted).getByText(/Fresh · Session Cache \(0 quota/),
    ).toBeInTheDocument();
    expect(cpiFetchMock).toHaveBeenCalledTimes(1);
    expect(screen.getByText('23 / 25 remaining')).toBeInTheDocument();

    // 3. Force Refresh bypasses cache, consumes 1 quota (23 -> 22), renders refreshed reading
    await user.click(
      within(cpiCardRemounted).getByRole('button', { name: 'Force Refresh' }),
    );
    expect(
      await within(cpiCardRemounted).findByText('322.900'),
    ).toBeInTheDocument();
    expect(
      within(cpiCardRemounted).getByText(/Fresh · Live BLS GET/),
    ).toBeInTheDocument();
    expect(cpiFetchMock).toHaveBeenCalledTimes(2);
    expect(screen.getByText('22 / 25 remaining')).toBeInTheDocument();

    // Verify strictly only CUSR0000SA0 URL was requested (zero accidental requests to unrelated indicators)
    expect(requestedUrls).toEqual([
      'https://api.bls.gov/publicAPI/v1/timeseries/data/CUSR0000SA0',
      'https://api.bls.gov/publicAPI/v1/timeseries/data/CUSR0000SA0',
    ]);

    // 4. Clear CPI/PPI Cache clears CUSR0000SA0 while preserving unrelated LNS14000000 cache
    await user.click(
      screen.getByRole('button', {
        name: 'Clear CPI/PPI Cache',
      }),
    );
    expect(
      window.sessionStorage.getItem('ophicialfx:bls:get:v1:CUSR0000SA0'),
    ).toBeNull();
    expect(
      window.sessionStorage.getItem('ophicialfx:bls:get:v1:LNS14000000'),
    ).not.toBeNull();
    expect(
      within(cpiCardRemounted).getByText(/No readings are preloaded or simulated/),
    ).toBeInTheDocument();
  });

  it('4. enforces mobile-safe responsive grid & wrapping classes across 320px, 360px, 375px, 390px, and 640px widths', async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const seriesId = String(input).split('/').pop() ?? '';
      return Promise.resolve(
        makeBlsV1Response(seriesId, makeStandardFixtureForSeries(seriesId)),
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const widths = [320, 360, 375, 390, 640];
    const originalInnerWidth = window.innerWidth;

    try {
      const { container } = render(<BlsInflationPreviewCard />);
      await user.click(
        screen.getByRole('button', { name: /Fetch All 4 CPI & PPI/i }),
      );
      expect(await screen.findByText('4/4 Loaded')).toBeInTheDocument();

      for (const width of widths) {
        Object.defineProperty(window, 'innerWidth', {
          value: width,
          configurable: true,
          writable: true,
        });
        window.dispatchEvent(new Event('resize'));

        const rootSection = container.querySelector('section');
        expect(rootSection).not.toBeNull();

        // Outer indicator grid stays single-column below lg and 2-column from lg+
        const indicatorGrid = container.querySelector(
          'div.grid.grid-cols-1.gap-4.lg\\:grid-cols-2',
        );
        expect(indicatorGrid).not.toBeNull();

        // Each card is min-w-0 and its inner metrics grid stacks cleanly on mobile (< 640px)
        const cards = container.querySelectorAll('article');
        expect(cards).toHaveLength(4);
        cards.forEach((card) => {
          expect(card.className).toContain('min-w-0');
          const metricsGrid = card.querySelector(
            'div.grid.grid-cols-1.gap-3',
          );
          expect(metricsGrid).not.toBeNull();
          expect(metricsGrid?.className).toContain('sm:grid-cols-2');
        });

        // No rigid wide fixed pixel widths (e.g. w-[500px]) exist anywhere in DOM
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
