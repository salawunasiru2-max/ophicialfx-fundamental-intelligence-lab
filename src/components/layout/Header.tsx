import { LogIn, LogOut, Menu, Moon, Sun } from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import type { ThemeMode } from '../../hooks/useTheme';
import type { WorkspaceSectionId } from '../../types/macro';

const SECTION_TITLES: Record<WorkspaceSectionId, string> = {
  overview: 'Lab Overview',
  indicators: 'USD Indicator Registry',
  'forecast-scaffold': 'Forecast Workspace',
  'historical-backtest': 'Historical Backtest Workbench',
  architecture: 'Architecture & Quotas',
  'admin-releases': 'Admin Release Management',
};

interface HeaderProps {
  activeSection: WorkspaceSectionId;
  onOpenMobileMenu: () => void;
  theme: ThemeMode;
  onToggleTheme: () => void;
}

export function Header({
  activeSection,
  onOpenMobileMenu,
  theme,
  onToggleTheme,
}: HeaderProps) {
  const {
    user,
    isAuthReady,
    isEmailVerified,
    adminStatus,
    isConfigured,
    isSigningIn,
    signIn,
    signOut,
  } = useAuth();

  const headerRoleLabel = !isEmailVerified
    ? 'Unverified'
    : adminStatus === 'loading'
      ? 'Checking...'
      : adminStatus === 'admin'
        ? 'Admin'
        : adminStatus === 'permission_denied'
          ? 'Denied'
          : adminStatus === 'error'
            ? 'Error'
            : 'Verified';

  return (
    <header className="sticky top-0 z-30 flex h-14 items-center justify-between gap-4 border-b border-slate-200 bg-white/95 px-4 backdrop-blur-sm sm:px-6 dark:border-slate-800 dark:bg-slate-900/95">
      <div className="flex min-w-0 items-center gap-3">
        <button
          type="button"
          onClick={onOpenMobileMenu}
          aria-label="Open navigation menu"
          className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-blue-600 lg:hidden dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
        >
          <Menu className="h-5 w-5" />
        </button>

        <div className="flex min-w-0 items-center gap-2 text-sm">
          <span className="hidden font-medium text-slate-500 sm:inline dark:text-slate-400">
            OPHICIALFX Lab
          </span>
          <span aria-hidden="true" className="hidden text-slate-300 sm:inline dark:text-slate-700">
            /
          </span>
          <h1 className="truncate font-display text-base font-semibold text-slate-900 dark:text-slate-100">
            {SECTION_TITLES[activeSection]}
          </h1>
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-2 sm:gap-3">
        {isConfigured && isAuthReady && (
          user ? (
            <button
              type="button"
              onClick={() => void signOut()}
              aria-label="Sign out"
              className="inline-flex h-10 items-center gap-2 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 transition-colors duration-150 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              <LogOut className="h-4 w-4 shrink-0" />
              <span className="hidden max-w-[140px] truncate sm:inline">
                {user.displayName || user.email || 'Account'}
              </span>
              <span aria-hidden="true" className="hidden text-slate-300 md:inline dark:text-slate-600">
                ·
              </span>
              <span className="hidden font-mono text-[11px] text-slate-500 md:inline dark:text-slate-400">
                {headerRoleLabel}
              </span>
              <span>Sign out</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void signIn()}
              disabled={isSigningIn}
              aria-label="Sign in with Google"
              className="inline-flex h-10 items-center gap-2 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 transition-colors duration-150 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              <LogIn className="h-4 w-4 shrink-0" />
              <span>{isSigningIn ? 'Signing in...' : 'Sign in'}</span>
            </button>
          )
        )}

        <button
          type="button"
          onClick={onToggleTheme}
          aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
          className="inline-flex h-10 items-center gap-2 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 transition-colors duration-150 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
        >
          {theme === 'dark' ? (
            <>
              <Sun className="h-4 w-4 shrink-0" />
              <span className="hidden sm:inline">Light Mode</span>
            </>
          ) : (
            <>
              <Moon className="h-4 w-4 shrink-0" />
              <span className="hidden sm:inline">Dark Mode</span>
            </>
          )}
        </button>
      </div>
    </header>
  );
}
