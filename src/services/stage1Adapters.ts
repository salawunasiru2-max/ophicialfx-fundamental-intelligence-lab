import { USD_INDICATOR_REGISTRY } from '../data/usdIndicatorRegistry';
import type {
  EconomicDataGateway,
  ForecastRepository,
  ResearchSynthesisGateway,
} from './contracts';

/**
 * Stage 1 adapter implementations.
 * Intentionally avoids external network calls, database connections,
 * and forecasting calculations while preserving clean async contracts.
 */
export const stage1EconomicDataGateway: EconomicDataGateway = {
  async listIndicators() {
    return USD_INDICATOR_REGISTRY;
  },

  async fetchLatestRelease() {
    return {
      status: 'unconfigured_stage_1',
      message:
        'Live USD data feeds are deferred to Stage 2. No external APIs are connected in Stage 1.',
    };
  },
};

export const stage1ForecastRepository: ForecastRepository = {
  async listSavedDrafts() {
    return {
      status: 'unconfigured_stage_1',
      message:
        'Database persistence is deferred to Stage 2. No records are stored or simulated in Stage 1.',
    };
  },
};

export const stage1ResearchSynthesisGateway: ResearchSynthesisGateway = {
  async generateBrief() {
    return {
      status: 'unconfigured_stage_1',
      message:
        'AI research synthesis is deferred to Stage 4 behind server-side /api/* proxy endpoints.',
    };
  },
};
