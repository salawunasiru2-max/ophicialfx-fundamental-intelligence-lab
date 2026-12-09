import type { AdapterResult, UsdIndicatorDefinition } from '../types/macro';

/**
 * Contract for future Stage 2 economic data ingestion (via /api/* server proxies).
 * Keeps all external API keys and rate-limit caching strictly off the client.
 */
export interface EconomicDataGateway {
  listIndicators(): Promise<UsdIndicatorDefinition[]>;
  fetchLatestRelease(indicatorId: string): Promise<AdapterResult<null>>;
}

/**
 * Contract for future Stage 2/3 persistence (free-tier database).
 */
export interface ForecastRepository {
  listSavedDrafts(indicatorId: string): Promise<AdapterResult<never[]>>;
}

/**
 * Contract for future Stage 4 AI research synthesis (via /api/* server routes).
 */
export interface ResearchSynthesisGateway {
  generateBrief(indicatorId: string): Promise<AdapterResult<null>>;
}
