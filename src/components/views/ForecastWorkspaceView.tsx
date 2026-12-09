import { stage1ForecastRepository } from '../../services/stage1Adapters';
import { useEffect, useState } from 'react';
import type { WorkspaceSectionId } from '../../types/macro';

interface ForecastWorkspaceViewProps {
  onNavigate: (section: WorkspaceSectionId) => void;
}

const SCAFFOLD_SLOTS = [
  {
    slot: '01. Consensus & Prior Baseline',
    description:
      'Stores previous official print, revisions, and benchmark consensus once Stage 2 feeds are wired.',
    status: 'Awaiting Stage 2 Data Feed',
  },
  {
    slot: '02. High-Frequency Leading Inputs',
    description:
      'Maps weekly claims, regional Fed surveys, and sub-index drivers to the target USD release.',
    status: 'Awaiting Stage 3 Modeling',
  },
  {
    slot: '03. Pre-Release Scenario Range',
    description:
      'Structured point estimate, upside/downside dispersion bands, and invalidation triggers.',
    status: 'No Calculations in Stage 1',
  },
  {
    slot: '04. Post-Release Verification Ledger',
    description:
      'Records actual official release outcome alongside pre-release notes for auditability.',
    status: 'Database Deferred to Stage 2',
  },
];

export function ForecastWorkspaceView({ onNavigate }: ForecastWorkspaceViewProps) {
  const [adapterNotice, setAdapterNotice] = useState<string>('');

  useEffect(() => {
    let active = true;
    stage1ForecastRepository.listSavedDrafts('usd-nfp').then((res) => {
      if (active && res.status === 'unconfigured_stage_1') {
        setAdapterNotice(res.message);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  return (
    <div className="space-y-6">
      <section className="rounded-xl border border-slate-200 bg-white p-6 sm:p-8 dark:border-slate-800 dark:bg-slate-900">
        <p className="font-mono text-xs font-medium text-blue-700 dark:text-blue-400">
          Stage 3 Workspace Scaffold · Calculations Disabled
        </p>
        <h2 className="mt-2 font-display text-2xl font-bold text-slate-900 dark:text-slate-100">
          Pre-Release Forecasting Workspace
        </h2>
        <p className="mt-2 max-w-2xl text-sm leading-relaxed text-slate-600 dark:text-slate-300">
          No forecasting algorithms, probability scores, or accuracy percentages exist in Stage 1.
          This view reserves the structured layout slots that will bind to persisted historical
          series and free-tier forecasting models in later stages.
        </p>

        {adapterNotice && (
          <p className="mt-4 border-t border-slate-200 pt-4 font-mono text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
            Adapter status: {adapterNotice}
          </p>
        )}

        <div className="mt-6">
          <button
            type="button"
            onClick={() => onNavigate('indicators')}
            className="inline-flex min-h-[44px] items-center whitespace-nowrap rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition-colors duration-150 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            Browse USD Indicator Definitions
          </button>
        </div>
      </section>

      <section className="rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
        <div className="border-b border-slate-200 px-6 py-4 dark:border-slate-800">
          <h3 className="font-display text-lg font-semibold text-slate-900 dark:text-slate-100">
            Reserved Pre-Release Module Slots
          </h3>
        </div>
        <div className="grid grid-cols-1 divide-y divide-slate-200 md:grid-cols-2 md:divide-x md:divide-y-0 dark:divide-slate-800">
          {SCAFFOLD_SLOTS.map((item, index) => (
            <div
              key={item.slot}
              className={`p-6 ${
                index >= 2 ? 'md:border-t md:border-slate-200 dark:md:border-slate-800' : ''
              }`}
            >
              <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                {item.slot}
              </p>
              <p className="mt-1.5 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
                {item.description}
              </p>
              <p className="mt-4 font-mono text-xs text-slate-500 tabular-nums dark:text-slate-400">
                Current value: — · {item.status}
              </p>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
