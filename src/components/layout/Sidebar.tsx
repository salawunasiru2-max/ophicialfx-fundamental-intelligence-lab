import {
  Activity,
  CalendarClock,
  Compass,
  Database,
  History,
  Layers,
  X,
} from 'lucide-react';
import type { ComponentType } from 'react';
import { APP_CONFIG } from '../../config/appConfig';
import { useAuth } from '../../contexts/AuthContext';
import type { WorkspaceSectionId } from '../../types/macro';

interface NavItem {
  id: WorkspaceSectionId;
  label: string;
  icon: ComponentType<{ className?: string }>;
}

const PUBLIC_NAV_ITEMS: NavItem[] = [
  { id: 'overview', label: 'Lab Overview', icon: Compass },
  { id: 'indicators', label: 'USD Indicator Registry', icon: Database },
  { id: 'forecast-scaffold', label: 'Forecast Workspace', icon: Activity },
  { id: 'historical-backtest', label: 'Historical Backtest', icon: History },
  { id: 'architecture', label: 'Architecture & Quotas', icon: Layers },
];

const ADMIN_RELEASE_NAV_ITEM: NavItem = {
  id: 'admin-releases',
  label: 'Release Management',
  icon: CalendarClock,
};

interface SidebarProps {
  activeSection: WorkspaceSectionId;
  onSelectSection: (section: WorkspaceSectionId) => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

export function Sidebar({
  activeSection,
  onSelectSection,
  mobileOpen,
  onCloseMobile,
}: SidebarProps) {
  const {
    isConfigured,
    isAuthReady,
    isAuthenticated,
    isEmailVerified,
    isAdmin,
  } = useAuth();

  const canAccessAdmin =
    isConfigured &&
    isAuthReady &&
    isAuthenticated &&
    isEmailVerified &&
    isAdmin;

  const navItems = canAccessAdmin
    ? [...PUBLIC_NAV_ITEMS, ADMIN_RELEASE_NAV_ITEM]
    : PUBLIC_NAV_ITEMS;

  const handleSelect = (id: WorkspaceSectionId) => {
    onSelectSection(id);
    onCloseMobile();
  };

  const navContent = (
    <div className="flex h-full flex-col justify-between bg-white px-4 py-5 dark:bg-slate-900">
      <div>
        <div className="flex items-center justify-between border-b border-slate-200 pb-4 dark:border-slate-800">
          <div className="min-w-0">
            <p className="font-display text-base font-bold tracking-tight text-slate-900 dark:text-slate-100">
              {APP_CONFIG.brandName}
            </p>
            <p className="truncate text-xs text-slate-500 dark:text-slate-400">
              {APP_CONFIG.labSubtitle}
            </p>
          </div>
          <button
            type="button"
            onClick={onCloseMobile}
            aria-label="Close navigation menu"
            className="inline-flex h-11 w-11 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-2 focus-visible:outline-blue-600 lg:hidden dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <nav aria-label="Primary workspace navigation" className="mt-5 space-y-1">
          {navItems.map((item) => {
            const Icon = item.icon;
            const isActive = activeSection === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleSelect(item.id)}
                className={`flex min-h-[44px] w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm font-medium transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-blue-600 ${
                  isActive
                    ? 'bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800/70 dark:hover:text-slate-100'
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span className="truncate whitespace-nowrap">{item.label}</span>
              </button>
            );
          })}
        </nav>
      </div>

      <div className="border-t border-slate-200 pt-4 text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
        <p className="font-medium text-slate-700 dark:text-slate-300">
          {APP_CONFIG.currentStage}
        </p>
        <p className="mt-1 leading-relaxed">
          USD coverage · Zero-cost stack · Firestore &amp; official readers
        </p>
      </div>
    </div>
  );

  return (
    <>
      <aside className="hidden w-64 shrink-0 border-r border-slate-200 lg:block dark:border-slate-800">
        <div className="sticky top-0 h-screen overflow-y-auto">{navContent}</div>
      </aside>

      {mobileOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden" role="dialog" aria-modal="true">
          <div
            className="fixed inset-0 bg-slate-950/50 transition-opacity"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <div className="relative z-10 w-72 max-w-[85vw] border-r border-slate-200 shadow-xl dark:border-slate-800">
            {navContent}
          </div>
        </div>
      )}
    </>
  );
}
