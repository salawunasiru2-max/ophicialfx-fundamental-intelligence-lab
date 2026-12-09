import { useRef, useState } from 'react';
import { collection, getDocsFromServer } from 'firebase/firestore';
import {
  AlertTriangle,
  CheckCircle2,
  Database,
  Eye,
  RefreshCw,
} from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { USD_INDICATOR_REGISTRY } from '../../data/usdIndicatorRegistry';
import { getFirebaseServices } from '../../lib/firebase';
import {
  compareIndicatorWithExisting,
  executeIndicatorSeedPlan,
  planIndicatorSeedDiffs,
  toComparableIndicatorPayload,
  verifyAdminSeedAuthorization,
  type AdminSeedAuthorizationResult,
  type IndicatorSeedPlan,
  type RegistrySchemaCheckSummary,
} from '../../services/adminIndicatorSeedService';
import type { FirestoreIndicatorDoc } from '../../types/macro';

const EXPECTED_INDICATOR_COUNT = 22;

type DryRunViewState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready'; plan: IndicatorSeedPlan }
  | {
      status: 'denied';
      auth: Exclude<AdminSeedAuthorizationResult, { authorized: true }>;
    }
  | { status: 'invalid_schema'; summary: RegistrySchemaCheckSummary }
  | {
      status: 'error';
      errorKind: 'permission_denied' | 'network' | 'unknown';
      message: string;
    };

export interface SeedVerificationIssue {
  indicatorId: string;
  reason: string;
}

export interface SeedExecutionReport {
  outcome: 'success' | 'aborted' | 'error';
  message: string;
  createdCount: number;
  verifiedCount: number;
  failedCount: number;
  remainingCount: number;
  verifiedIds: string[];
  issues: SeedVerificationIssue[];
  checkedAtIso: string;
}

type SeedExecutionViewState =
  | { status: 'idle' }
  | { status: 'executing'; phase: string }
  | { status: 'finished'; report: SeedExecutionReport };

function classifyFirestoreError(
  error: unknown,
  contextLabel: string,
): {
  errorKind: 'permission_denied' | 'network' | 'unknown';
  message: string;
} {
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: unknown }).code)
      : '';
  const rawMessage = error instanceof Error ? error.message : String(error);

  if (
    code === 'permission-denied' ||
    rawMessage.includes('Missing or insufficient permissions') ||
    rawMessage.includes('PERMISSION_DENIED')
  ) {
    return {
      errorKind: 'permission_denied',
      message: `Firestore denied permission while ${contextLabel}. Verify your email-verified Admin session and published Firestore rules.`,
    };
  }

  if (
    code === 'unavailable' ||
    rawMessage.includes('offline') ||
    rawMessage.includes('network') ||
    rawMessage.includes('Failed to fetch')
  ) {
    return {
      errorKind: 'network',
      message: `Network or Firestore server error while ${contextLabel}. Check your connection; no automatic retry was performed.`,
    };
  }

  return {
    errorKind: 'unknown',
    message: `Unexpected error while ${contextLabel}. No automatic retry was performed.`,
  };
}

function formatComparableValue(value: string | null | undefined): string {
  if (value === undefined) return '(omitted)';
  if (value === null) return '(null)';
  if (value === '') return '(empty string)';
  return value;
}

/**
 * Reads `/indicators` directly from the Firestore server (bypassing offline cache)
 * and verifies all 22 registry document IDs, expected fields, and server timestamps.
 */
export async function verifySeededIndicatorsFromServer(): Promise<{
  verifiedIds: string[];
  issues: SeedVerificationIssue[];
  verifiedCount: number;
  failedCount: number;
  remainingCount: number;
}> {
  const services = getFirebaseServices();
  if (!services) {
    throw new Error('Firebase services are unavailable for server verification.');
  }

  const snapshot = await getDocsFromServer(collection(services.db, 'indicators'));
  const docsById = new Map<string, Partial<FirestoreIndicatorDoc>>();
  for (const docSnap of snapshot.docs) {
    docsById.set(docSnap.id, docSnap.data() as Partial<FirestoreIndicatorDoc>);
  }

  const verifiedIds: string[] = [];
  const issues: SeedVerificationIssue[] = [];
  let missingCount = 0;

  for (const definition of USD_INDICATOR_REGISTRY) {
    const existing = docsById.get(definition.id);
    if (!existing) {
      missingCount += 1;
      issues.push({
        indicatorId: definition.id,
        reason: 'Document missing on Firestore server after seed execution.',
      });
      continue;
    }

    const proposed = toComparableIndicatorPayload(definition);
    const comparison = compareIndicatorWithExisting(
      proposed,
      existing,
      definition.id,
    );

    if (comparison.action === 'conflict') {
      issues.push({
        indicatorId: definition.id,
        reason: comparison.conflictReason || 'Document conflict detected on server.',
      });
      continue;
    }

    if (comparison.action === 'update') {
      const diffFields = comparison.diffs.map((d) => d.field).join(', ');
      issues.push({
        indicatorId: definition.id,
        reason: `Field mismatch on server (${diffFields}).`,
      });
      continue;
    }

    if (existing.updatedAt == null) {
      issues.push({
        indicatorId: definition.id,
        reason: 'Server updatedAt timestamp is missing.',
      });
      continue;
    }

    verifiedIds.push(definition.id);
  }

  const failedCount = issues.length;
  return {
    verifiedIds,
    issues,
    verifiedCount: verifiedIds.length,
    failedCount,
    remainingCount: missingCount,
  };
}

/**
 * Guarded create-only workflow executed solely from the signed-in Admin browser session.
 * Never retries failed writes automatically.
 */
export async function runAdminCreate22IndicatorsWorkflow(options?: {
  onPhase?: (phase: string) => void;
}): Promise<SeedExecutionReport> {
  const checkedAtIso = new Date().toISOString();
  options?.onPhase?.(
    '1/3 Re-verifying Firebase configuration, verified email, and live Admin status...',
  );

  const authCheck = await verifyAdminSeedAuthorization();
  if (!authCheck.authorized) {
    return {
      outcome: 'aborted',
      message: `Aborted before write (${authCheck.reason}): ${authCheck.message}`,
      createdCount: 0,
      verifiedCount: 0,
      failedCount: 0,
      remainingCount: EXPECTED_INDICATOR_COUNT,
      verifiedIds: [],
      issues: [],
      checkedAtIso,
    };
  }

  options?.onPhase?.(
    '1/3 Recalculating seed plan from current 22-indicator registry...',
  );
  const planResult = await planIndicatorSeedDiffs();

  if (planResult.status === 'denied') {
    return {
      outcome: 'aborted',
      message: `Aborted before write (${planResult.auth.reason}): ${planResult.auth.message}`,
      createdCount: 0,
      verifiedCount: 0,
      failedCount: 0,
      remainingCount: EXPECTED_INDICATOR_COUNT,
      verifiedIds: [],
      issues: [],
      checkedAtIso,
    };
  }

  if (planResult.status === 'invalid_schema') {
    return {
      outcome: 'aborted',
      message: `Aborted before write: registry schema validation failed (${planResult.summary.issues.length} issue(s)).`,
      createdCount: 0,
      verifiedCount: 0,
      failedCount: planResult.summary.issues.length,
      remainingCount: EXPECTED_INDICATOR_COUNT,
      verifiedIds: [],
      issues: planResult.summary.issues.map((issue) => ({
        indicatorId: issue.indicatorId,
        reason: `${issue.field}: ${issue.reason}`,
      })),
      checkedAtIso,
    };
  }

  const { plan } = planResult;
  const isStrictInitialCreatePlan =
    USD_INDICATOR_REGISTRY.length === EXPECTED_INDICATOR_COUNT &&
    plan.entries.length === EXPECTED_INDICATOR_COUNT &&
    plan.toCreate.length === EXPECTED_INDICATOR_COUNT &&
    plan.toUpdate.length === 0 &&
    plan.conflicts.length === 0;

  if (!isStrictInitialCreatePlan) {
    return {
      outcome: 'aborted',
      message: `Aborted without writing: expected ${EXPECTED_INDICATOR_COUNT} creates, 0 updates, and 0 conflicts, but found ${plan.toCreate.length} create(s), ${plan.toUpdate.length} update(s), ${plan.unchanged.length} unchanged, and ${plan.conflicts.length} conflict(s).`,
      createdCount: 0,
      verifiedCount: 0,
      failedCount: plan.conflicts.length,
      remainingCount: plan.toCreate.length,
      verifiedIds: [],
      issues: plan.conflicts.map((entry) => ({
        indicatorId: entry.indicatorId,
        reason: entry.conflictReason || 'Conflict detected in recalculated plan.',
      })),
      checkedAtIso,
    };
  }

  options?.onPhase?.(
    '2/3 Writing 22 indicator documents via executeIndicatorSeedPlan()...',
  );

  let createdCount = 0;
  try {
    const execution = await executeIndicatorSeedPlan(plan, {
      confirmWrite: true,
      applyUpdates: false,
    });
    createdCount = execution.createdCount;

    if (!execution.executed || execution.createdCount !== EXPECTED_INDICATOR_COUNT) {
      return {
        outcome: 'error',
        message: execution.message,
        createdCount: execution.createdCount,
        verifiedCount: 0,
        failedCount: EXPECTED_INDICATOR_COUNT - execution.createdCount,
        remainingCount: EXPECTED_INDICATOR_COUNT - execution.createdCount,
        verifiedIds: [],
        issues: [],
        checkedAtIso: new Date().toISOString(),
      };
    }
  } catch (error) {
    const classified = classifyFirestoreError(error, 'writing /indicators');
    return {
      outcome: 'error',
      message: classified.message,
      createdCount: 0,
      verifiedCount: 0,
      failedCount: EXPECTED_INDICATOR_COUNT,
      remainingCount: EXPECTED_INDICATOR_COUNT,
      verifiedIds: [],
      issues: [],
      checkedAtIso: new Date().toISOString(),
    };
  }

  options?.onPhase?.(
    '3/3 Reading all 22 indicator documents from Firestore server for verification...',
  );

  try {
    const verification = await verifySeededIndicatorsFromServer();
    const allVerified =
      createdCount === EXPECTED_INDICATOR_COUNT &&
      verification.verifiedCount === EXPECTED_INDICATOR_COUNT &&
      verification.failedCount === 0 &&
      verification.remainingCount === 0;

    return {
      outcome: allVerified ? 'success' : 'error',
      message: allVerified
        ? `Created ${createdCount} indicators and verified all ${verification.verifiedCount} documents directly from the Firestore server.`
        : `Write returned ${createdCount} created, but server verification found ${verification.verifiedCount} verified, ${verification.failedCount} failed, and ${verification.remainingCount} remaining.`,
      createdCount,
      verifiedCount: verification.verifiedCount,
      failedCount: verification.failedCount,
      remainingCount: verification.remainingCount,
      verifiedIds: verification.verifiedIds,
      issues: verification.issues,
      checkedAtIso: new Date().toISOString(),
    };
  } catch (error) {
    const classified = classifyFirestoreError(
      error,
      'verifying created /indicators documents from server',
    );
    return {
      outcome: 'error',
      message: `Created ${createdCount} indicator(s), but server verification failed: ${classified.message}`,
      createdCount,
      verifiedCount: 0,
      failedCount: EXPECTED_INDICATOR_COUNT,
      remainingCount: EXPECTED_INDICATOR_COUNT,
      verifiedIds: [],
      issues: [],
      checkedAtIso: new Date().toISOString(),
    };
  }
}

/**
 * TEMPORARY ADMIN INDICATOR SEED DRY-RUN & INITIAL CREATE VIEW.
 * Executes only inside the authenticated, email-verified Admin browser session.
 */
export function AdminIndicatorSeedDryRunCard() {
  const {
    isConfigured,
    isAuthReady,
    isAuthenticated,
    isEmailVerified,
    isAdmin,
  } = useAuth();
  const [viewState, setViewState] = useState<DryRunViewState>({ status: 'idle' });
  const [seedState, setSeedState] = useState<SeedExecutionViewState>({
    status: 'idle',
  });
  const actionLockRef = useRef(false);

  const canRunAdminActions =
    isConfigured &&
    isAuthReady &&
    isAuthenticated &&
    isEmailVerified &&
    isAdmin;

  if (!canRunAdminActions) {
    return null;
  }

  const isLoadingPreview = viewState.status === 'loading';
  const isExecutingSeed = seedState.status === 'executing';
  const isBusy = isLoadingPreview || isExecutingSeed;

  const handlePreviewSeed = async () => {
    if (!canRunAdminActions || isBusy || actionLockRef.current) {
      return;
    }

    actionLockRef.current = true;
    setViewState({ status: 'loading' });
    try {
      const result = await planIndicatorSeedDiffs();
      if (result.status === 'ready') {
        setViewState({ status: 'ready', plan: result.plan });
      } else if (result.status === 'denied') {
        setViewState({ status: 'denied', auth: result.auth });
      } else {
        setViewState({ status: 'invalid_schema', summary: result.summary });
      }
    } catch (error) {
      const classified = classifyFirestoreError(error, 'reading /indicators');
      setViewState({
        status: 'error',
        errorKind: classified.errorKind,
        message: classified.message,
      });
    } finally {
      actionLockRef.current = false;
    }
  };

  const handleCreate22Indicators = async () => {
    if (!canRunAdminActions || isBusy || actionLockRef.current) {
      return;
    }

    actionLockRef.current = true;
    setSeedState({
      status: 'executing',
      phase: 'Re-verifying Admin authorization and recalculating seed plan...',
    });

    try {
      const report = await runAdminCreate22IndicatorsWorkflow({
        onPhase: (phase) => {
          setSeedState({ status: 'executing', phase });
        },
      });
      setSeedState({ status: 'finished', report });

      // Refresh read-only preview counts automatically after a write attempt
      if (report.createdCount > 0) {
        try {
          const refreshedPlan = await planIndicatorSeedDiffs();
          if (refreshedPlan.status === 'ready') {
            setViewState({ status: 'ready', plan: refreshedPlan.plan });
          }
        } catch {
          // Keep the explicit execution report visible even if preview refresh fails
        }
      }
    } finally {
      actionLockRef.current = false;
    }
  };

  return (
    <section
      aria-label="Temporary Admin Indicator Seed Dry-Run and Initial Creation"
      className="rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900"
    >
      <div className="flex flex-col justify-between gap-4 border-b border-slate-200 px-6 py-4 lg:flex-row lg:items-center dark:border-slate-800">
        <div>
          <p className="font-mono text-xs font-semibold tracking-wide text-blue-700 uppercase dark:text-blue-400">
            READ-ONLY DRY RUN &amp; INITIAL CREATE · TEMPORARY ADMIN DIAGNOSTIC
          </p>
          <h3 className="mt-1 font-display text-lg font-semibold text-slate-900 dark:text-slate-100">
            Indicator Seed Comparison &amp; Initial Creation
          </h3>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Preview reads /indicators without writing. Create 22 Indicators re-verifies Admin access, recalculates the plan, aborts unless 22 creates / 0 updates / 0 conflicts, writes once, and verifies on server.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => void handlePreviewSeed()}
            disabled={!canRunAdminActions || isBusy}
            aria-busy={isLoadingPreview}
            className="inline-flex min-h-[44px] shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-4 py-2.5 text-sm font-medium text-slate-700 transition-colors duration-150 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-blue-600 disabled:cursor-not-allowed disabled:opacity-60 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            {isLoadingPreview ? (
              <RefreshCw className="h-4 w-4 shrink-0 animate-spin" />
            ) : (
              <Eye className="h-4 w-4 shrink-0" />
            )}
            <span>
              {isLoadingPreview ? 'Running Dry Run...' : 'Preview Indicator Seed'}
            </span>
          </button>

          <button
            type="button"
            onClick={() => void handleCreate22Indicators()}
            disabled={!canRunAdminActions || isBusy}
            aria-busy={isExecutingSeed}
            className="inline-flex min-h-[44px] shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-lg bg-blue-700 px-4 py-2.5 text-sm font-medium text-white transition-colors duration-150 hover:bg-blue-800 focus-visible:outline-2 focus-visible:outline-blue-600 disabled:cursor-not-allowed disabled:opacity-60 dark:bg-blue-600 dark:hover:bg-blue-500"
          >
            {isExecutingSeed ? (
              <RefreshCw className="h-4 w-4 shrink-0 animate-spin" />
            ) : (
              <Database className="h-4 w-4 shrink-0" />
            )}
            <span>
              {isExecutingSeed ? 'Creating Indicators...' : 'Create 22 Indicators'}
            </span>
          </button>
        </div>
      </div>

      <div className="space-y-6 px-6 py-5">
        {seedState.status === 'executing' && (
          <div
            role="status"
            className="flex items-center gap-3 rounded-lg border border-blue-200 bg-blue-50/70 p-4 text-sm text-blue-900 dark:border-blue-900/60 dark:bg-blue-950/30 dark:text-blue-200"
          >
            <RefreshCw className="h-4 w-4 shrink-0 animate-spin text-blue-700 dark:text-blue-400" />
            <span>{seedState.phase}</span>
          </div>
        )}

        {seedState.status === 'finished' && (
          <div
            role={seedState.report.outcome === 'success' ? 'status' : 'alert'}
            className={`space-y-4 rounded-lg border p-4 ${
              seedState.report.outcome === 'success'
                ? 'border-emerald-200 bg-emerald-50/70 dark:border-emerald-900/60 dark:bg-emerald-950/20'
                : 'border-rose-200 bg-rose-50/70 dark:border-rose-900/60 dark:bg-rose-950/20'
            }`}
          >
            <div className="flex items-start gap-2.5">
              {seedState.report.outcome === 'success' ? (
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-700 dark:text-emerald-400" />
              ) : (
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-700 dark:text-rose-400" />
              )}
              <div className="min-w-0 flex-1">
                <p
                  className={`text-sm font-semibold ${
                    seedState.report.outcome === 'success'
                      ? 'text-emerald-900 dark:text-emerald-200'
                      : 'text-rose-900 dark:text-rose-200'
                  }`}
                >
                  {seedState.report.outcome === 'success'
                    ? 'Seed Execution & Server Verification Complete'
                    : seedState.report.outcome === 'aborted'
                      ? 'Seed Execution Aborted (No Write Performed)'
                      : 'Seed Execution / Verification Error'}
                </p>
                <p
                  className={`mt-1 text-xs leading-relaxed ${
                    seedState.report.outcome === 'success'
                      ? 'text-emerald-800 dark:text-emerald-300'
                      : 'text-rose-800 dark:text-rose-300'
                  }`}
                >
                  {seedState.report.message}
                </p>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div className="rounded-lg border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900">
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Created
                </p>
                <p className="mt-1 font-mono text-xl font-bold text-slate-900 tabular-nums dark:text-slate-100">
                  {seedState.report.createdCount}
                </p>
              </div>

              <div className="rounded-lg border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900">
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Verified (Server)
                </p>
                <p className="mt-1 font-mono text-xl font-bold text-emerald-700 tabular-nums dark:text-emerald-400">
                  {seedState.report.verifiedCount}
                </p>
              </div>

              <div className="rounded-lg border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900">
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Failed
                </p>
                <p
                  className={`mt-1 font-mono text-xl font-bold tabular-nums ${
                    seedState.report.failedCount > 0
                      ? 'text-rose-700 dark:text-rose-400'
                      : 'text-slate-900 dark:text-slate-100'
                  }`}
                >
                  {seedState.report.failedCount}
                </p>
              </div>

              <div className="rounded-lg border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900">
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Remaining
                </p>
                <p className="mt-1 font-mono text-xl font-bold text-slate-900 tabular-nums dark:text-slate-100">
                  {seedState.report.remainingCount}
                </p>
              </div>
            </div>

            {seedState.report.issues.length > 0 && (
              <ul className="list-disc space-y-1 pl-5 text-xs text-rose-800 dark:text-rose-300">
                {seedState.report.issues.map((issue) => (
                  <li key={`${issue.indicatorId}-${issue.reason}`}>
                    <span className="font-mono font-medium">
                      {issue.indicatorId}
                    </span>
                    : {issue.reason}
                  </li>
                ))}
              </ul>
            )}

            {seedState.report.verifiedIds.length > 0 && (
              <details className="rounded-lg border border-emerald-200 bg-white px-4 py-3 text-xs dark:border-emerald-900/50 dark:bg-slate-900">
                <summary className="cursor-pointer font-medium text-slate-800 dark:text-slate-200">
                  Server-verified indicator IDs ({seedState.report.verifiedIds.length})
                </summary>
                <div className="mt-2.5 flex flex-wrap gap-2 font-mono text-slate-600 dark:text-slate-300">
                  {seedState.report.verifiedIds.map((indicatorId) => (
                    <span
                      key={indicatorId}
                      className="rounded border border-slate-200 bg-slate-50 px-2 py-1 dark:border-slate-700 dark:bg-slate-950/50"
                    >
                      {indicatorId}
                    </span>
                  ))}
                </div>
              </details>
            )}
          </div>
        )}

        {viewState.status === 'idle' && seedState.status === 'idle' && (
          <p className="text-sm text-slate-600 dark:text-slate-300">
            Click <span className="font-medium text-slate-900 dark:text-slate-100">Preview Indicator Seed</span> for a read-only comparison against /indicators, or <span className="font-medium text-slate-900 dark:text-slate-100">Create 22 Indicators</span> when ready to seed all 22 initial documents.
          </p>
        )}

        {viewState.status === 'loading' && (
          <div className="flex items-center gap-3 text-sm text-slate-600 dark:text-slate-300">
            <RefreshCw className="h-4 w-4 shrink-0 animate-spin text-blue-600 dark:text-blue-400" />
            <span>Verifying Admin claim and reading /indicators from Firestore server...</span>
          </div>
        )}

        {viewState.status === 'denied' && (
          <div
            role="alert"
            className="rounded-lg border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800 dark:border-rose-900/60 dark:bg-rose-950/30 dark:text-rose-300"
          >
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <div>
                <p className="font-semibold">
                  Dry-Run Blocked ({viewState.auth.reason})
                </p>
                <p className="mt-1 leading-relaxed">{viewState.auth.message}</p>
              </div>
            </div>
          </div>
        )}

        {viewState.status === 'invalid_schema' && (
          <div
            role="alert"
            className="rounded-lg border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800 dark:border-rose-900/60 dark:bg-rose-950/30 dark:text-rose-300"
          >
            <p className="font-semibold">
              Local Registry Schema Check Failed ({viewState.summary.issues.length} issue(s))
            </p>
            <ul className="mt-2 list-disc space-y-1 pl-5 text-xs">
              {viewState.summary.issues.map((issue) => (
                <li key={`${issue.indicatorId}-${issue.field}`}>
                  <span className="font-mono font-medium">{issue.indicatorId}</span>.{issue.field}: {issue.reason}
                </li>
              ))}
            </ul>
          </div>
        )}

        {viewState.status === 'error' && (
          <div
            role="alert"
            className="rounded-lg border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800 dark:border-rose-900/60 dark:bg-rose-950/30 dark:text-rose-300"
          >
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <div>
                <p className="font-semibold">
                  {viewState.errorKind === 'permission_denied'
                    ? 'Firestore Permission Error'
                    : viewState.errorKind === 'network'
                      ? 'Network / Firestore Unavailable'
                      : 'Dry-Run Read Error'}
                </p>
                <p className="mt-1 leading-relaxed">{viewState.message}</p>
              </div>
            </div>
          </div>
        )}

        {viewState.status === 'ready' && (
          <div className="space-y-6">
            <div className="flex flex-col justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-600 sm:flex-row sm:items-center dark:border-slate-800 dark:bg-slate-950/50 dark:text-slate-300">
              <span className="font-mono font-semibold text-slate-900 dark:text-slate-100">
                READ-ONLY DRY RUN COMPLETE · NO WRITES EXECUTED
              </span>
              <span className="font-mono text-slate-500 dark:text-slate-400">
                Checked: {viewState.plan.checkedAtIso} · Existing docs: {viewState.plan.existingDocCount}
              </span>
            </div>

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
              <div className="rounded-lg border border-slate-200 p-3.5 dark:border-slate-800">
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Total Checked
                </p>
                <p className="mt-1 font-mono text-2xl font-bold text-slate-900 tabular-nums dark:text-slate-100">
                  {viewState.plan.entries.length}
                </p>
              </div>

              <div className="rounded-lg border border-slate-200 p-3.5 dark:border-slate-800">
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Create Count
                </p>
                <p className="mt-1 font-mono text-2xl font-bold text-blue-700 tabular-nums dark:text-blue-400">
                  {viewState.plan.toCreate.length}
                </p>
              </div>

              <div className="rounded-lg border border-slate-200 p-3.5 dark:border-slate-800">
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Unchanged Count
                </p>
                <p className="mt-1 font-mono text-2xl font-bold text-emerald-700 tabular-nums dark:text-emerald-400">
                  {viewState.plan.unchanged.length}
                </p>
              </div>

              <div className="rounded-lg border border-slate-200 p-3.5 dark:border-slate-800">
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Update Count
                </p>
                <p className="mt-1 font-mono text-2xl font-bold text-amber-700 tabular-nums dark:text-amber-400">
                  {viewState.plan.toUpdate.length}
                </p>
              </div>

              <div className="col-span-2 rounded-lg border border-slate-200 p-3.5 sm:col-span-1 dark:border-slate-800">
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Conflict Count
                </p>
                <p
                  className={`mt-1 font-mono text-2xl font-bold tabular-nums ${
                    viewState.plan.conflicts.length > 0
                      ? 'text-rose-700 dark:text-rose-400'
                      : 'text-slate-900 dark:text-slate-100'
                  }`}
                >
                  {viewState.plan.conflicts.length}
                </p>
              </div>
            </div>

            {viewState.plan.conflicts.length > 0 && (
              <div className="space-y-3">
                <h4 className="flex items-center gap-2 text-sm font-semibold text-rose-700 dark:text-rose-400">
                  <AlertTriangle className="h-4 w-4 shrink-0" />
                  <span>Conflicts ({viewState.plan.conflicts.length})</span>
                </h4>

                <div className="space-y-3">
                  {viewState.plan.conflicts.map((entry) => (
                    <div
                      key={entry.indicatorId}
                      className="rounded-lg border border-rose-200 bg-rose-50/70 p-4 dark:border-rose-900/60 dark:bg-rose-950/20"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="font-mono text-sm font-semibold text-slate-900 dark:text-slate-100">
                          {entry.indicatorId} ({entry.code})
                        </p>
                        <span className="font-mono text-xs font-medium text-rose-700 uppercase dark:text-rose-400">
                          Conflict
                        </span>
                      </div>
                      <p className="mt-1.5 text-xs leading-relaxed text-rose-800 dark:text-rose-300">
                        {entry.conflictReason || 'Immutable field or schema conflict detected.'}
                      </p>

                      {entry.diffs.length > 0 && (
                        <div className="mt-3 space-y-2 border-t border-rose-200/80 pt-3 dark:border-rose-900/50">
                          {entry.diffs.map((diff) => (
                            <div
                              key={`${entry.indicatorId}-${diff.field}`}
                              className="grid grid-cols-1 gap-1 text-xs sm:grid-cols-3 sm:gap-3"
                            >
                              <span className="font-mono font-semibold text-slate-800 dark:text-slate-200">
                                {diff.field}
                              </span>
                              <span className="break-words text-rose-700 dark:text-rose-300">
                                Existing: {formatComparableValue(diff.existingValue)}
                              </span>
                              <span className="break-words text-slate-700 dark:text-slate-300">
                                Registry: {formatComparableValue(diff.proposedValue)}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {viewState.plan.toUpdate.length > 0 && (
              <div className="space-y-3">
                <h4 className="text-sm font-semibold text-amber-800 dark:text-amber-300">
                  Field-Level Update Differences ({viewState.plan.toUpdate.length})
                </h4>

                <div className="space-y-3">
                  {viewState.plan.toUpdate.map((entry) => (
                    <div
                      key={entry.indicatorId}
                      className="rounded-lg border border-amber-200 bg-amber-50/60 p-4 dark:border-amber-900/50 dark:bg-amber-950/20"
                    >
                      <p className="font-mono text-sm font-semibold text-slate-900 dark:text-slate-100">
                        {entry.indicatorId} ({entry.code})
                      </p>

                      <div className="mt-3 divide-y divide-amber-200/70 dark:divide-amber-900/40">
                        {entry.diffs.map((diff) => (
                          <div
                            key={`${entry.indicatorId}-${diff.field}`}
                            className="grid grid-cols-1 gap-2 py-2.5 text-xs first:pt-0 last:pb-0 sm:grid-cols-12 sm:gap-3"
                          >
                            <div className="font-mono font-semibold text-slate-900 sm:col-span-3 dark:text-slate-100">
                              {diff.field}
                            </div>
                            <div className="sm:col-span-4">
                              <span className="block font-medium text-slate-500 dark:text-slate-400">
                                Existing Firestore
                              </span>
                              <span className="mt-0.5 block break-words text-slate-800 dark:text-slate-200">
                                {formatComparableValue(diff.existingValue)}
                              </span>
                            </div>
                            <div className="sm:col-span-5">
                              <span className="block font-medium text-slate-500 dark:text-slate-400">
                                Registry Proposed
                              </span>
                              <span className="mt-0.5 block break-words text-slate-900 dark:text-slate-100">
                                {formatComparableValue(diff.proposedValue)}
                              </span>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {viewState.plan.toUpdate.length === 0 &&
              viewState.plan.conflicts.length === 0 && (
                <div className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50/70 px-4 py-3 text-xs text-emerald-800 dark:border-emerald-900/50 dark:bg-emerald-950/20 dark:text-emerald-300">
                  <CheckCircle2 className="h-4 w-4 shrink-0" />
                  <span>
                    No updates or conflicts detected across the {viewState.plan.entries.length} registry indicators.
                  </span>
                </div>
              )}

            {viewState.plan.toCreate.length > 0 && (
              <details className="rounded-lg border border-slate-200 px-4 py-3 text-xs dark:border-slate-800">
                <summary className="cursor-pointer font-medium text-slate-800 dark:text-slate-200">
                  Indicators classified as Create ({viewState.plan.toCreate.length})
                </summary>
                <div className="mt-2.5 flex flex-wrap gap-2 font-mono text-slate-600 dark:text-slate-300">
                  {viewState.plan.toCreate.map((entry) => (
                    <span
                      key={entry.indicatorId}
                      className="rounded border border-slate-200 bg-slate-50 px-2 py-1 dark:border-slate-700 dark:bg-slate-950/50"
                    >
                      {entry.indicatorId} ({entry.code})
                    </span>
                  ))}
                </div>
              </details>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
