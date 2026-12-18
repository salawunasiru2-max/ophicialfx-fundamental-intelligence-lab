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
  currentStage: 'Operational Platform',
  apiBasePath: '/api',
} as const;

export const STAGE_ROADMAP: StageMilestone[] = [
  {
    stageNumber: 'Stage 1',
    title: 'Application Shell, Auth & Firestore Persistence',
    state: 'Completed',
    scopeSummary:
      'Responsive desktop and mobile layout, canonical USD indicator schema registry, Google authentication, Cloud Firestore persistence, and verified admin access controls.',
    dependenciesNote: 'React 19, TypeScript, Tailwind CSS v4, Firebase Auth & Firestore',
  },
  {
    stageNumber: 'Stage 2',
    title: 'Official Data Readers & Release Management',
    state: 'Completed',
    scopeSummary:
      'On-demand browser readers for public BLS API v1, BEA NIPA snapshots, and NY Fed EFFR endpoints alongside admin release scheduling, publication, and revision workflows.',
    dependenciesNote:
      'Public BLS, BEA & NY Fed CORS endpoints; manual entry for restricted feeds',
  },
  {
    stageNumber: 'Stage 3',
    title: 'Pre-Release Forecasting & Deterministic Evaluation',
    state: 'Active',
    scopeSummary:
      'Owner-isolated pre-release forecast drafting and locking, research evidence logs, market reaction snapshots, deterministic outcome scoring, and accuracy summaries.',
    dependenciesNote: 'Firestore security rules & deterministic scoring engine active',
  },
  {
    stageNumber: 'Stage 4',
    title: 'AI Research Synthesis',
    state: 'Planned',
    scopeSummary:
      'Server-side research brief generation using free-tier AI quotas strictly behind authenticated /api/* endpoints (not yet implemented).',
    dependenciesNote: 'Unimplemented · Reserved for future server-side /api/* stage',
  },
];

export const ARCHITECTURE_LAYERS: ArchitectureLayer[] = [
  {
    id: 'presentation',
    layerName: 'Presentation & Responsive Views',
    responsibility:
      'Desktop sidebar and mobile drawer navigation, accessible data grids, and forecasting, release, and evaluation workflows.',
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
    layerName: 'Service Adapters & Deterministic Engines',
    responsibility:
      'Decoupled Firebase repositories, public official-feed readers, payload builders, and deterministic forecast scoring engines.',
    directoryPath: 'src/services/',
    secretBoundary: 'Public Client Bundle',
  },
  {
    id: 'proxy',
    layerName: 'Optional Future Server API & Secret Proxy',
    responsibility:
      'Optional Express /api/* boundary reserved for future server-side AI synthesis or key-gated services; currently unused while active workflows run via Firebase Auth/Firestore and public CORS readers.',
    directoryPath: 'server.ts (Optional / Currently Unused)',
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
    selectedFreeOption: 'Public Official Readers (BLS, BEA Snapshots, NY Fed EFFR)',
    quotaStrategy:
      'Manual on-demand browser reads with session caching respect public rate limits; restricted or non-CORS series use verified manual entry.',
  },
  {
    id: 'persistence',
    domain: 'Research & Forecast Storage',
    selectedFreeOption: 'Cloud Firestore (Active Free Tier)',
    quotaStrategy:
      'Compact normalized records, manual refresh controls, and security-rule boundaries prevent exceeding free storage and read/write quotas.',
  },
  {
    id: 'ai-research',
    domain: 'AI Research Summaries',
    selectedFreeOption: 'Google AI Studio Free Tier (Planned / Unimplemented)',
    quotaStrategy:
      'Reserved for future server-side, on-demand synthesis only—not currently implemented.',
  },
];
