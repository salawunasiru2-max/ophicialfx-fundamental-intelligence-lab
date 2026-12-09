import type {
  ArchitectureLayer,
  FreeTierGuardrail,
  StageMilestone,
} from '../types/macro';

/**
 * Client-safe public configuration only.
 * Never store API keys, database URLs, or secrets in frontend modules.
 */
export const APP_CONFIG = {
  brandName: 'OPHICIALFX',
  labSubtitle: 'Fundamental Intelligence Lab',
  coverageScope: 'USD Macroeconomic Research & Pre-Release Forecasting',
  currentStage: 'Stage 1 — Core Foundation',
  apiBasePath: '/api',
} as const;

export const STAGE_ROADMAP: StageMilestone[] = [
  {
    stageNumber: 'Stage 1',
    title: 'Application Shell & Architecture Foundation',
    state: 'Active Foundation',
    scopeSummary:
      'Responsive desktop and mobile layout, USD indicator schema registry, clean service contracts, and strict client/server secret boundaries.',
    dependenciesNote: 'React 19, TypeScript, Tailwind CSS v4, Lucide Icons',
  },
  {
    stageNumber: 'Stage 2',
    title: 'Free-Tier Data Ingestion & Persistence',
    state: 'Deferred',
    scopeSummary:
      'Server-side proxies for free public economic APIs (e.g., FRED, BLS, BEA) and zero-cost persistence with response caching.',
    dependenciesNote: 'Not connected in Stage 1 per scope rules',
  },
  {
    stageNumber: 'Stage 3',
    title: 'Pre-Release Forecasting Engine',
    state: 'Planned',
    scopeSummary:
      'Structured pre-release model inputs, scenario bands, and release-day verification logs driven by stored historical series.',
    dependenciesNote: 'No calculations implemented in Stage 1',
  },
  {
    stageNumber: 'Stage 4',
    title: 'AI Research Synthesis',
    state: 'Planned',
    scopeSummary:
      'Server-side research brief generation using free-tier AI quotas strictly behind authenticated /api/* endpoints.',
    dependenciesNote: 'Strictly server-side in future stages',
  },
];

export const ARCHITECTURE_LAYERS: ArchitectureLayer[] = [
  {
    id: 'presentation',
    layerName: 'Presentation & Responsive Views',
    responsibility:
      'Desktop sidebar and mobile drawer navigation, accessible data grids, and clean empty-state workflows.',
    directoryPath: 'src/components/',
    secretBoundary: 'Public Client Bundle',
  },
  {
    id: 'domain',
    layerName: 'Domain Contracts & Reference Registry',
    responsibility:
      'TypeScript interfaces for USD macro releases, pillars, and canonical agency metadata without synthetic metrics.',
    directoryPath: 'src/types/ & src/data/',
    secretBoundary: 'Public Client Bundle',
  },
  {
    id: 'services',
    layerName: 'Service Adapter Interfaces',
    responsibility:
      'Decoupled repository and gateway contracts allowing future databases and APIs to swap in without rewriting UI components.',
    directoryPath: 'src/services/',
    secretBoundary: 'Public Client Bundle',
  },
  {
    id: 'proxy',
    layerName: 'Future Server API & Secret Proxy',
    responsibility:
      'Express /api/* endpoints holding API keys and database connections exclusively inside server process.env.',
    directoryPath: 'server.ts (Future Stage 2+)',
    secretBoundary: 'Server Proxy Boundary (/api/*)',
  },
];

export const FREE_TIER_GUARDRAILS: FreeTierGuardrail[] = [
  {
    id: 'frontend-hosting',
    domain: 'Static / SPA Frontend Runtime',
    selectedFreeOption: 'Vite Build + Free Static / Cloud Run Tier',
    quotaStrategy:
      'Minimal dependency footprint keeps bundle size small and cold starts fast.',
  },
  {
    id: 'macro-feeds',
    domain: 'Official USD Economic Data',
    selectedFreeOption: 'Public Government APIs (FRED, BLS, BEA, Census)',
    quotaStrategy:
      'Cache official releases on the server between scheduled release windows to minimize upstream requests.',
  },
  {
    id: 'persistence',
    domain: 'Research & Forecast Storage',
    selectedFreeOption: 'Free-Tier Database (Deferred to Stage 2)',
    quotaStrategy:
      'Read-through caching and compact normalized records prevent exceeding free storage and read/write quotas.',
  },
  {
    id: 'ai-research',
    domain: 'AI Research Summaries',
    selectedFreeOption: 'Google AI Studio Free Tier (Deferred to Stage 4)',
    quotaStrategy:
      'Server-side rate limiting and on-demand synthesis only—never background polling.',
  },
];
