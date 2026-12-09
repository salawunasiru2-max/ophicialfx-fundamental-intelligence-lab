import { Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import { USD_INDICATOR_REGISTRY } from '../../data/usdIndicatorRegistry';
import type {
  IndicatorRole,
  MacroPillar,
  UsdIndicatorDefinition,
} from '../../types/macro';

const PILLAR_FILTERS: Array<'All' | MacroPillar> = [
  'All',
  'Labor Market',
  'Inflation & Prices',
  'Monetary Policy',
  'Growth & Demand',
];

const ROLE_FILTERS: Array<'All' | IndicatorRole> = [
  'All',
  'Direct Release',
  'Supporting Research Indicator',
];

export function IndicatorRegistryView() {
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedPillar, setSelectedPillar] = useState<'All' | MacroPillar>('All');
  const [selectedRole, setSelectedRole] = useState<'All' | IndicatorRole>('All');
  const [selectedIndicator, setSelectedIndicator] = useState<UsdIndicatorDefinition>(
    USD_INDICATOR_REGISTRY[0],
  );

  const filteredIndicators = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    return USD_INDICATOR_REGISTRY.filter((item) => {
      const matchesPillar = selectedPillar === 'All' || item.pillar === selectedPillar;
      const matchesRole = selectedRole === 'All' || item.indicatorRole === selectedRole;
      const matchesQuery =
        query.length === 0 ||
        item.name.toLowerCase().includes(query) ||
        item.code.toLowerCase().includes(query) ||
        item.agency.toLowerCase().includes(query) ||
        (item.releaseContext?.toLowerCase().includes(query) ?? false);
      return matchesPillar && matchesRole && matchesQuery;
    });
  }, [searchQuery, selectedPillar, selectedRole]);

  return (
    <div className="space-y-6">
      <section className="rounded-xl border border-slate-200 bg-white p-5 sm:p-6 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-center">
          <div>
            <h2 className="font-display text-xl font-semibold text-slate-900 dark:text-slate-100">
              USD Macroeconomic Indicator Schema
            </h2>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
              {USD_INDICATOR_REGISTRY.length} canonical USD release definitions for upcoming Stage 2 pipelines. Numeric readings and forecasts remain blank in Stage 1.
            </p>
          </div>

          <div className="relative w-full lg:w-72">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400"
            />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter by code, name, or agency..."
              aria-label="Filter USD macroeconomic indicators"
              className="h-11 w-full rounded-lg border border-slate-200 bg-slate-50 pr-3 pl-9 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:focus:border-blue-500 dark:focus:bg-slate-900"
            />
          </div>
        </div>

        <div className="mt-5 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div
            role="tablist"
            aria-label="Macroeconomic pillar filters"
            className="flex flex-wrap gap-1.5 rounded-lg bg-slate-100 p-1 dark:bg-slate-950"
          >
            {PILLAR_FILTERS.map((pillar) => {
              const active = selectedPillar === pillar;
              return (
                <button
                  key={pillar}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setSelectedPillar(pillar)}
                  className={`min-h-[38px] whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-blue-600 ${
                    active
                      ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-slate-100'
                      : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                  }`}
                >
                  {pillar}
                </button>
              );
            })}
          </div>

          <div
            role="tablist"
            aria-label="Indicator role filters"
            className="flex flex-wrap gap-1.5 rounded-lg bg-slate-100 p-1 dark:bg-slate-950"
          >
            {ROLE_FILTERS.map((role) => {
              const active = selectedRole === role;
              return (
                <button
                  key={role}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setSelectedRole(role)}
                  className={`min-h-[38px] whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-blue-600 ${
                    active
                      ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-slate-100'
                      : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                  }`}
                >
                  {role}
                </button>
              );
            })}
          </div>
        </div>
      </section>

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-3">
        <section className="overflow-hidden rounded-xl border border-slate-200 bg-white xl:col-span-2 dark:border-slate-800 dark:bg-slate-900">
          {filteredIndicators.length === 0 ? (
            <div className="p-8 text-center">
              <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                No matching USD indicators found
              </p>
              <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
                Adjust your search query or filters to view registered macro series.
              </p>
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setSelectedPillar('All');
                  setSelectedRole('All');
                }}
                className="mt-4 inline-flex min-h-[40px] items-center whitespace-nowrap rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                Reset Filters
              </button>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500 dark:border-slate-800 dark:bg-slate-950/60 dark:text-slate-400">
                    <th className="px-4 py-3">Code</th>
                    <th className="px-4 py-3">Indicator</th>
                    <th className="hidden px-4 py-3 md:table-cell">Cadence</th>
                    <th className="px-4 py-3 text-right">Latest Value</th>
                    <th className="px-4 py-3 text-right">Forecast</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {filteredIndicators.map((indicator) => {
                    const isSelected = selectedIndicator.id === indicator.id;
                    return (
                      <tr
                        key={indicator.id}
                        onClick={() => setSelectedIndicator(indicator)}
                        className={`cursor-pointer transition-colors duration-150 ${
                          isSelected
                            ? 'bg-blue-50/70 dark:bg-blue-950/40'
                            : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                        }`}
                      >
                        <td className="px-4 py-3 font-mono text-xs font-medium whitespace-nowrap text-blue-700 dark:text-blue-400">
                          {indicator.code}
                        </td>
                        <td className="px-4 py-3">
                          <p className="font-medium text-slate-900 dark:text-slate-100">
                            {indicator.name}
                          </p>
                          <p className="text-xs text-slate-500 dark:text-slate-400">
                            {indicator.pillar} · {indicator.agency} · {indicator.indicatorRole}
                          </p>
                        </td>
                        <td className="hidden px-4 py-3 text-xs whitespace-nowrap text-slate-600 md:table-cell dark:text-slate-300">
                          {indicator.cadence}
                        </td>
                        <td className="px-4 py-3 text-right font-mono text-xs text-slate-400 tabular-nums dark:text-slate-500">
                          —
                        </td>
                        <td className="px-4 py-3 text-right font-mono text-xs text-slate-400 tabular-nums dark:text-slate-500">
                          —
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <aside className="rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
          <p className="font-mono text-xs font-medium text-blue-700 dark:text-blue-400">
            {selectedIndicator.code} · {selectedIndicator.pillar}
          </p>
          <h3 className="mt-1.5 font-display text-lg font-semibold text-slate-900 dark:text-slate-100">
            {selectedIndicator.name}
          </h3>
          <p className="mt-3 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
            {selectedIndicator.summary}
          </p>

          <dl className="mt-6 space-y-3 border-t border-slate-200 pt-5 text-sm dark:border-slate-800">
            <div className="flex justify-between gap-4">
              <dt className="text-slate-500 dark:text-slate-400">Classification</dt>
              <dd className="text-right font-medium text-slate-900 dark:text-slate-100">
                {selectedIndicator.indicatorRole}
              </dd>
            </div>
            {selectedIndicator.releaseContext && (
              <div className="flex justify-between gap-4">
                <dt className="text-slate-500 dark:text-slate-400">Release Context</dt>
                <dd className="text-right font-medium text-slate-900 dark:text-slate-100">
                  {selectedIndicator.releaseContext}
                </dd>
              </div>
            )}
            <div className="flex justify-between gap-4">
              <dt className="text-slate-500 dark:text-slate-400">Official Source</dt>
              <dd className="text-right font-medium text-slate-900 dark:text-slate-100">
                {selectedIndicator.agency}
              </dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-slate-500 dark:text-slate-400">Release Cadence</dt>
              <dd className="text-right font-medium text-slate-900 dark:text-slate-100">
                {selectedIndicator.cadence}
              </dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-slate-500 dark:text-slate-400">Typical Window</dt>
              <dd className="text-right font-mono text-xs font-medium text-slate-900 tabular-nums dark:text-slate-100">
                {selectedIndicator.typicalReleaseEt}
              </dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-slate-500 dark:text-slate-400">Measurement Unit</dt>
              <dd className="text-right font-medium text-slate-900 dark:text-slate-100">
                {selectedIndicator.unitLabel}
              </dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-slate-500 dark:text-slate-400">Stage 1 Feed Status</dt>
              <dd className="text-right font-mono text-xs text-slate-500 dark:text-slate-400">
                {selectedIndicator.feedStatus}
              </dd>
            </div>
          </dl>
        </aside>
      </div>
    </div>
  );
}
