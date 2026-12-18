import {
  ARCHITECTURE_LAYERS,
  FREE_TIER_GUARDRAILS,
} from '../../config/appConfig';

export function ArchitectureView() {
  return (
    <div className="space-y-6">
      <section className="rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
        <div className="border-b border-slate-200 px-6 py-5 dark:border-slate-800">
          <h2 className="font-display text-xl font-semibold text-slate-900 dark:text-slate-100">
            Modular Application Architecture
          </h2>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
            Separates client presentation from Firebase Auth/Firestore persistence, on-demand public official-source readers, and optional future server-side services.
          </p>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500 dark:border-slate-800 dark:bg-slate-950/60 dark:text-slate-400">
                <th className="px-6 py-3">Layer</th>
                <th className="px-6 py-3">Location</th>
                <th className="px-6 py-3">Responsibility</th>
                <th className="px-6 py-3">Security Boundary</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {ARCHITECTURE_LAYERS.map((layer) => (
                <tr key={layer.id}>
                  <td className="px-6 py-4 font-medium whitespace-nowrap text-slate-900 dark:text-slate-100">
                    {layer.layerName}
                  </td>
                  <td className="px-6 py-4 font-mono text-xs whitespace-nowrap text-blue-700 dark:text-blue-400">
                    {layer.directoryPath}
                  </td>
                  <td className="px-6 py-4 text-slate-600 dark:text-slate-300">
                    {layer.responsibility}
                  </td>
                  <td className="px-6 py-4 font-mono text-xs whitespace-nowrap text-slate-500 dark:text-slate-400">
                    {layer.secretBoundary}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
        <div className="border-b border-slate-200 px-6 py-5 dark:border-slate-800">
          <h3 className="font-display text-lg font-semibold text-slate-900 dark:text-slate-100">
            Zero-Cost & Free-Tier Quota Guardrails
          </h3>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
            Active Firebase and public official-source integrations operate within free tiers, while optional server-side AI synthesis remains unimplemented.
          </p>
        </div>

        <div className="divide-y divide-slate-200 dark:divide-slate-800">
          {FREE_TIER_GUARDRAILS.map((item) => (
            <div
              key={item.id}
              className="grid grid-cols-1 gap-2 px-6 py-4 md:grid-cols-3 md:gap-6"
            >
              <div>
                <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  {item.domain}
                </p>
                <p className="mt-0.5 font-mono text-xs text-blue-700 dark:text-blue-400">
                  {item.selectedFreeOption}
                </p>
              </div>
              <p className="text-sm leading-relaxed text-slate-600 md:col-span-2 dark:text-slate-300">
                {item.quotaStrategy}
              </p>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
