import { ArrowRight, RefreshCw } from 'lucide-react';
import { APP_CONFIG, STAGE_ROADMAP } from '../../config/appConfig';
import { useAuth } from '../../contexts/AuthContext';
import { USD_INDICATOR_REGISTRY } from '../../data/usdIndicatorRegistry';
import type { WorkspaceSectionId } from '../../types/macro';
import { AdminIndicatorSeedDryRunCard } from './AdminIndicatorSeedDryRunCard';
import { BeaSnapshotPreviewCard } from './BeaSnapshotPreviewCard';
import { BlsBrowserGetPreviewCard } from './BlsBrowserGetPreviewCard';
import { BlsInflationPreviewCard } from './BlsInflationPreviewCard';
import { NyFedEffrPreviewCard } from './NyFedEffrPreviewCard';

interface OverviewViewProps {
  onNavigate: (section: WorkspaceSectionId) => void;
}

export function OverviewView({ onNavigate }: OverviewViewProps) {
  const {
    user,
    isAuthReady,
    isAuthenticated,
    isEmailVerified,
    isAdmin,
    adminStatus,
    adminError,
    authError,
    isConfigured,
    isSigningIn,
    isRefreshingAccess,
    signIn,
    refreshAccessStatus,
  } = useAuth();

  const authLabel = !isAuthReady
    ? 'Checking session...'
    : isAuthenticated
      ? 'Authenticated'
      : 'Not signed in';

  const verificationLabel = !isAuthReady
    ? 'Checking...'
    : !isAuthenticated
      ? 'Not signed in'
      : isEmailVerified
        ? 'Email Verified'
        : 'Unverified Email';

  const adminLabel = !isAuthReady || adminStatus === 'loading'
    ? 'Loading...'
    : adminStatus === 'admin'
      ? 'Recognized Admin'
      : adminStatus === 'missing'
        ? 'Not Admin (No Record)'
        : adminStatus === 'permission_denied'
          ? 'Permission Denied'
          : adminStatus === 'unverified'
            ? 'Blocked (Unverified)'
            : adminStatus === 'error'
              ? 'Check Error'
              : 'Sign in required';

  const accessSummaryNote = authError
    ? authError
    : !isConfigured
      ? 'Firebase Web configuration is incomplete in this environment.'
      : !isAuthReady || adminStatus === 'loading'
        ? 'Checking authentication session and reading /admins/{uid}...'
        : adminStatus === 'admin'
          ? 'Your account is authenticated, email-verified, and recognized via /admins/{uid}.'
          : adminStatus === 'missing'
            ? 'Your account is authenticated and email-verified. No document was found at /admins/{uid}; standard researcher access applies.'
            : adminStatus === 'unverified'
              ? 'Your account email is not verified. Firestore rules require a verified email before /admins/{uid} can be read.'
              : adminStatus === 'permission_denied'
                ? adminError ||
                  'Permission denied when reading /admins/{uid}. Confirm Firestore rules are published and your email is verified.'
                : adminStatus === 'error'
                  ? adminError || 'Unable to read /admins/{uid} right now.'
                  : 'Sign in with Google to verify your email status and check your admin record at /admins/{uid}.';

  const noteToneClass =
    authError || adminStatus === 'permission_denied' || adminStatus === 'error'
      ? 'text-rose-700 dark:text-rose-400'
      : adminStatus === 'unverified'
        ? 'text-amber-700 dark:text-amber-400'
        : adminStatus === 'admin'
          ? 'text-emerald-700 dark:text-emerald-400'
          : 'text-slate-600 dark:text-slate-300';

  return (
    <div className="space-y-8">
      <section className="rounded-xl border border-slate-200 bg-white p-6 sm:p-8 dark:border-slate-800 dark:bg-slate-900">
        <div className="max-w-3xl">
          <p className="text-xs font-medium text-blue-700 dark:text-blue-400">
            {APP_CONFIG.currentStage} · {APP_CONFIG.coverageScope}
          </p>
          <h2 className="mt-2 font-display text-2xl font-bold tracking-tight text-balance text-slate-900 sm:text-3xl dark:text-slate-100">
            OPHICIALFX Fundamental Intelligence Lab
          </h2>
          <p className="mt-3 text-sm leading-relaxed text-slate-600 sm:text-base dark:text-slate-300">
            This workspace establishes the clean, zero-cost software foundation for USD
            macroeconomic research and pre-release forecasting. External data feeds,
            database persistence, forecasting math, and AI synthesis are intentionally
            deferred to later stages so no fabricated statistics or paid dependencies enter
            the codebase.
          </p>

          <div className="mt-6 flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => onNavigate('indicators')}
              className="inline-flex min-h-[44px] items-center gap-2 whitespace-nowrap rounded-lg bg-blue-700 px-5 py-2.5 text-sm font-medium text-white transition-colors duration-150 hover:bg-blue-800 focus-visible:outline-2 focus-visible:outline-blue-600 dark:bg-blue-600 dark:hover:bg-blue-500"
            >
              <span>Inspect USD Indicator Registry</span>
              <ArrowRight className="h-4 w-4 shrink-0" />
            </button>
            <button
              type="button"
              onClick={() => onNavigate('architecture')}
              className="inline-flex min-h-[44px] items-center whitespace-nowrap rounded-lg border border-slate-200 bg-white px-5 py-2.5 text-sm font-medium text-slate-700 transition-colors duration-150 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              Review Free-Tier Architecture
            </button>
          </div>
        </div>

        <div className="mt-8 grid grid-cols-1 gap-4 border-t border-slate-200 pt-6 sm:grid-cols-2 lg:grid-cols-4 dark:border-slate-800">
          <div>
            <p className="text-xs text-slate-500 dark:text-slate-400">Primary Currency Scope</p>
            <p className="mt-1 font-mono text-lg font-semibold text-slate-900 tabular-nums dark:text-slate-100">
              USD Macro Only
            </p>
          </div>
          <div>
            <p className="text-xs text-slate-500 dark:text-slate-400">Schema Definitions</p>
            <p className="mt-1 font-mono text-lg font-semibold text-slate-900 tabular-nums dark:text-slate-100">
              {USD_INDICATOR_REGISTRY.length} Indicators
            </p>
          </div>
          <div>
            <p className="text-xs text-slate-500 dark:text-slate-400">External Connections</p>
            <p className="mt-1 font-mono text-lg font-semibold text-slate-900 tabular-nums dark:text-slate-100">
              0 Connected (Stage 1)
            </p>
          </div>
          <div>
            <p className="text-xs text-slate-500 dark:text-slate-400">Infrastructure Budget</p>
            <p className="mt-1 font-mono text-lg font-semibold text-slate-900 tabular-nums dark:text-slate-100">
              $0.00 / Free Tier
            </p>
          </div>
        </div>
      </section>

      <section className="rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-col justify-between gap-3 border-b border-slate-200 px-6 py-4 sm:flex-row sm:items-center dark:border-slate-800">
          <div>
            <h3 className="font-display text-lg font-semibold text-slate-900 dark:text-slate-100">
              Authentication &amp; Admin Access
            </h3>
            <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
              Verifies Google sign-in, Firebase email verification, and read-only recognition at /admins/&#123;uid&#125;.
            </p>
          </div>

          {isConfigured && isAuthReady && (
            isAuthenticated ? (
              <button
                type="button"
                onClick={() => void refreshAccessStatus()}
                disabled={isRefreshingAccess || adminStatus === 'loading'}
                className="inline-flex min-h-[40px] shrink-0 items-center gap-2 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 transition-colors duration-150 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 shrink-0 ${isRefreshingAccess || adminStatus === 'loading' ? 'animate-spin' : ''}`}
                />
                <span>
                  {isRefreshingAccess || adminStatus === 'loading'
                    ? 'Checking...'
                    : 'Re-check Access'}
                </span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void signIn()}
                disabled={isSigningIn}
                className="inline-flex min-h-[40px] shrink-0 items-center whitespace-nowrap rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 transition-colors duration-150 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                {isSigningIn ? 'Signing in...' : 'Sign in with Google'}
              </button>
            )
          )}
        </div>

        <div className="grid grid-cols-1 gap-4 px-6 py-5 sm:grid-cols-3">
          <div>
            <p className="text-xs text-slate-500 dark:text-slate-400">Authentication</p>
            <p className="mt-1 font-mono text-sm font-semibold text-slate-900 dark:text-slate-100">
              {authLabel}
            </p>
            {user?.email && (
              <p className="mt-0.5 truncate text-xs text-slate-500 dark:text-slate-400">
                {user.email}
              </p>
            )}
          </div>

          <div>
            <p className="text-xs text-slate-500 dark:text-slate-400">Email Verification</p>
            <p
              className={`mt-1 font-mono text-sm font-semibold ${
                !isAuthenticated || !isAuthReady
                  ? 'text-slate-900 dark:text-slate-100'
                  : isEmailVerified
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : 'text-amber-700 dark:text-amber-400'
              }`}
            >
              {verificationLabel}
            </p>
          </div>

          <div>
            <p className="text-xs text-slate-500 dark:text-slate-400">Admin Recognition</p>
            <p
              className={`mt-1 font-mono text-sm font-semibold ${
                adminStatus === 'loading' || !isAuthReady || adminStatus === 'signed_out'
                  ? 'text-slate-900 dark:text-slate-100'
                  : isAdmin
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : adminStatus === 'permission_denied' || adminStatus === 'error'
                      ? 'text-rose-700 dark:text-rose-400'
                      : adminStatus === 'unverified'
                        ? 'text-amber-700 dark:text-amber-400'
                        : 'text-slate-700 dark:text-slate-300'
              }`}
            >
              {adminLabel}
            </p>
          </div>
        </div>

        <div className="border-t border-slate-200 px-6 py-3.5 dark:border-slate-800">
          <p className={`text-xs leading-relaxed ${noteToneClass}`}>
            {accessSummaryNote}
          </p>
        </div>
      </section>

      <AdminIndicatorSeedDryRunCard />

      <BlsBrowserGetPreviewCard />

      <BlsInflationPreviewCard />

      <NyFedEffrPreviewCard />

      <BeaSnapshotPreviewCard />

      <section className="rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
        <div className="border-b border-slate-200 px-6 py-4 dark:border-slate-800">
          <h3 className="font-display text-lg font-semibold text-slate-900 dark:text-slate-100">
            Staged Implementation Roadmap
          </h3>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Sequential delivery plan separating foundation, free data ingestion, modeling, and research synthesis.
          </p>
        </div>

        <div className="divide-y divide-slate-200 dark:divide-slate-800">
          {STAGE_ROADMAP.map((stage) => (
            <div
              key={stage.stageNumber}
              className="flex flex-col justify-between gap-3 px-6 py-4 sm:flex-row sm:items-start"
            >
              <div className="max-w-2xl">
                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                  <span className="font-mono font-medium text-slate-900 dark:text-slate-100">
                    {stage.stageNumber}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span
                    className={
                      stage.state === 'Active Foundation'
                        ? 'font-medium text-blue-700 dark:text-blue-400'
                        : 'text-slate-500 dark:text-slate-400'
                    }
                  >
                    {stage.state}
                  </span>
                </div>
                <p className="mt-1 text-sm font-semibold text-slate-900 dark:text-slate-100">
                  {stage.title}
                </p>
                <p className="mt-1 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
                  {stage.scopeSummary}
                </p>
              </div>
              <p className="shrink-0 font-mono text-xs text-slate-500 sm:text-right dark:text-slate-400">
                {stage.dependenciesNote}
              </p>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
