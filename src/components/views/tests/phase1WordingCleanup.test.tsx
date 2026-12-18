// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../../../App';
import {
  APP_CONFIG,
  ARCHITECTURE_LAYERS,
  FREE_TIER_GUARDRAILS,
  STAGE_ROADMAP,
} from '../../../config/appConfig';
import { Sidebar } from '../../layout/Sidebar';
import { ArchitectureView } from '../ArchitectureView';
import { OverviewView } from '../OverviewView';

vi.mock('../../../contexts/AuthContext', () => ({
  AuthProvider: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
  useAuth: () => ({
    user: null,
    isAuthReady: true,
    isAuthenticated: false,
    isEmailVerified: false,
    isAdmin: false,
    adminStatus: 'signed_out',
    adminError: null,
    authError: null,
    isConfigured: true,
    isSigningIn: false,
    isRefreshingAccess: false,
    signIn: vi.fn(),
    signOut: vi.fn(),
    refreshAccessStatus: vi.fn(),
  }),
}));

describe('Phase 1 UI wording cleanup', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('updates appConfig metadata, roadmap, architecture layers, and guardrails accurately', () => {
    expect(APP_CONFIG.brandName).toBe('OPHICIALFX');
    expect(APP_CONFIG.labSubtitle).toBe('Fundamental Intelligence Lab');
    expect(APP_CONFIG.currentStage).toBe('Operational Platform');
    expect(APP_CONFIG.currentStage).not.toMatch(/Stage 1/i);

    expect(STAGE_ROADMAP).toHaveLength(4);
    expect(STAGE_ROADMAP[0].state).toBe('Completed');
    expect(STAGE_ROADMAP[1].state).toBe('Completed');
    expect(STAGE_ROADMAP[2].state).toBe('Active');
    expect(STAGE_ROADMAP[3].state).toBe('Planned');
    expect(STAGE_ROADMAP[3].scopeSummary).toMatch(/not yet implemented/i);

    const proxyLayer = ARCHITECTURE_LAYERS.find((l) => l.id === 'proxy');
    expect(proxyLayer?.layerName).toMatch(/Optional Future Server API/i);
    expect(proxyLayer?.directoryPath).toMatch(/Optional \/ Currently Unused/i);
    expect(proxyLayer?.responsibility).toMatch(/currently unused/i);

    const persistenceGuardrail = FREE_TIER_GUARDRAILS.find(
      (g) => g.id === 'persistence',
    );
    expect(persistenceGuardrail?.selectedFreeOption).toBe(
      'Cloud Firestore (Active Free Tier)',
    );

    const aiGuardrail = FREE_TIER_GUARDRAILS.find(
      (g) => g.id === 'ai-research',
    );
    expect(aiGuardrail?.selectedFreeOption).toMatch(/Planned \/ Unimplemented/i);
  });

  it('updates App footer and Sidebar footer to remove Stage 1 and deferred-feeds claims', () => {
    render(<App />);

    expect(
      screen.getByText(/OPHICIALFX Fundamental Intelligence Lab · USD Macroeconomic Research/i),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Operational workspace · No synthetic data or paid dependencies/i),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/Stage 1 · No synthetic data/i),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText(/External feeds deferred/i),
    ).not.toBeInTheDocument();

    cleanup();
    render(
      <Sidebar
        activeSection="overview"
        onSelectSection={vi.fn()}
        mobileOpen={false}
        onCloseMobile={vi.fn()}
      />,
    );

    expect(screen.getByText('Operational Platform')).toBeInTheDocument();
    expect(
      screen.getByText(/Firestore & official readers/i),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/External feeds deferred/i),
    ).not.toBeInTheDocument();
  });

  it('updates OverviewView hero copy, official-source readers metric, and roadmap without claiming AI synthesis is live', () => {
    render(<OverviewView onNavigate={vi.fn()} />);

    expect(
      screen.getByText(
        /Operational Platform · USD Macroeconomic Research & Pre-Release Forecasting/i,
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        /on-demand official USD economic data readers, forecast creation and pre-release locking, market reaction snapshots, and deterministic forecast evaluation/i,
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        /AI research synthesis remains unimplemented and is planned for a future server-side stage/i,
      ),
    ).toBeInTheDocument();

    expect(screen.getByText('Official-Source Readers')).toBeInTheDocument();
    expect(
      screen.getByText('BLS · BEA · NY Fed (On-Demand)'),
    ).toBeInTheDocument();
    expect(screen.queryByText(/0 Connected \(Stage 1\)/i)).not.toBeInTheDocument();

    expect(screen.getByText('Planned')).toBeInTheDocument();
    expect(screen.queryByText(/^Deferred$/i)).not.toBeInTheDocument();
  });

  it('updates ArchitectureView to distinguish active integrations from optional future server services', () => {
    render(<ArchitectureView />);

    expect(
      screen.getByText(
        /Separates client presentation from Firebase Auth\/Firestore persistence, on-demand public official-source readers, and optional future server-side services/i,
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        /Active Firebase and public official-source integrations operate within free tiers, while optional server-side AI synthesis remains unimplemented/i,
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText('Cloud Firestore (Active Free Tier)'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('server.ts (Optional / Currently Unused)'),
    ).toBeInTheDocument();
  });

  it('updates index.html and metadata.json descriptions while preserving branding and title', () => {
    const rootDir = process.cwd();
    const indexHtml = readFileSync(resolve(rootDir, 'index.html'), 'utf8');
    const metadataJson = JSON.parse(
      readFileSync(resolve(rootDir, 'metadata.json'), 'utf8'),
    ) as { name: string; description: string };

    expect(indexHtml).toContain(
      '<title>OPHICIALFX Fundamental Intelligence Lab</title>',
    );
    expect(indexHtml).toContain(
      'content="OPHICIALFX Fundamental Intelligence Lab"',
    );
    expect(indexHtml).not.toContain('workspace foundation');
    expect(indexHtml).toContain(
      'USD macroeconomic research, pre-release forecasting, market snapshot, and deterministic evaluation workspace built on zero-cost, modular web architecture.',
    );

    expect(metadataJson.name).toBe('OPHICIALFX Fundamental Intelligence Lab');
    expect(metadataJson.description).not.toContain('workspace foundation');
    expect(metadataJson.description).toBe(
      'USD macroeconomic research, pre-release forecasting, market snapshot, and deterministic evaluation workspace built on zero-cost, modular web architecture.',
    );
  });
});
