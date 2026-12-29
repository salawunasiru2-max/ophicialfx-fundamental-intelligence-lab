import { lazy, Suspense, useState } from 'react';
import { LazyLoadErrorBoundary } from './components/common/LazyLoadErrorBoundary';
import { Header } from './components/layout/Header';
import { Sidebar } from './components/layout/Sidebar';
import { AdminReleaseManagementView } from './components/views/AdminReleaseManagementView';
import { ArchitectureView } from './components/views/ArchitectureView';
import { ForecastWorkspaceView } from './components/views/ForecastWorkspaceView';
import { IndicatorRegistryView } from './components/views/IndicatorRegistryView';
import { OverviewView } from './components/views/OverviewView';
import { AuthProvider } from './contexts/AuthContext';
import { useTheme } from './hooks/useTheme';
import type { WorkspaceSectionId } from './types/macro';

const HistoricalBacktestView = lazy(
  () => import('./components/views/HistoricalBacktestView'),
);

export default function App() {
  const [activeSection, setActiveSection] = useState<WorkspaceSectionId>('overview');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const { theme, toggleTheme } = useTheme();

  return (
    <AuthProvider>
      <div className="flex min-h-screen bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
        <Sidebar
          activeSection={activeSection}
          onSelectSection={setActiveSection}
          mobileOpen={mobileMenuOpen}
          onCloseMobile={() => setMobileMenuOpen(false)}
        />

        <div className="flex min-w-0 flex-1 flex-col">
          <Header
            activeSection={activeSection}
            onOpenMobileMenu={() => setMobileMenuOpen(true)}
            theme={theme}
            onToggleTheme={toggleTheme}
          />

          <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 sm:px-6 lg:px-8">
            {activeSection === 'overview' && (
              <OverviewView onNavigate={setActiveSection} />
            )}
            {activeSection === 'indicators' && <IndicatorRegistryView />}
            {activeSection === 'forecast-scaffold' && (
              <ForecastWorkspaceView onNavigate={setActiveSection} />
            )}
            {activeSection === 'historical-backtest' && (
              <LazyLoadErrorBoundary fallbackTitle="Failed to load Historical Backtest Workbench">
                <Suspense
                  fallback={
                    <div
                      role="status"
                      className="rounded-lg border border-slate-200 bg-white px-6 py-8 text-sm text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300"
                    >
                      Loading Historical Backtest Workbench...
                    </div>
                  }
                >
                  <HistoricalBacktestView />
                </Suspense>
              </LazyLoadErrorBoundary>
            )}
            {activeSection === 'architecture' && <ArchitectureView />}
            {activeSection === 'admin-releases' && (
              <AdminReleaseManagementView />
            )}
          </main>

          <footer className="border-t border-slate-200 bg-white px-4 py-4 text-xs text-slate-500 sm:px-6 lg:px-8 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">
            <div className="mx-auto flex max-w-6xl flex-col justify-between gap-2 sm:flex-row sm:items-center">
              <span>OPHICIALFX Fundamental Intelligence Lab · USD Macroeconomic Research</span>
              <span>Operational workspace · No synthetic data or paid dependencies</span>
            </div>
          </footer>
        </div>
      </div>
    </AuthProvider>
  );
}
