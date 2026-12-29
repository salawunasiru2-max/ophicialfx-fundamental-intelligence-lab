import { useCallback, useMemo, useRef, useState } from 'react';
import {
  computeContentFingerprint,
  importHistoricalBacktestCsv,
  importHistoricalBacktestJson,
  parseBacktestUtcTimestamp,
  parseCsvTable,
  parseJsonSafely,
} from '../services/backtestDataLoader';
import { runHistoricalBacktest } from '../services/backtestEngine';
import {
  downloadExportedFile,
  serializeBacktestJsonExport,
  serializeEvaluatedRecordsCsv,
  serializeImportDiagnosticsCsv,
  serializeIndicatorSummariesCsv,
  type BacktestSerializationOptions,
  type BacktestSerializedFile,
  type BrowserDownloadDependencies,
} from '../services/backtestExportService';
import type {
  BacktestHorizon,
  BacktestRevisionPolicy,
  BacktestRunResult,
  BacktestRunType,
  BacktestVerificationTag,
} from '../types/backtest';
import {
  BACKTEST_CSV_REQUIRED_COLUMNS,
  DEFAULT_BACKTEST_IMPORT_LIMITS,
  SUPPORTED_BACKTEST_IMPORT_SCHEMA_VERSIONS,
  type BacktestCsvBundleInput,
  type BacktestDatasetProvenanceInput,
  type BacktestEasternDstPolicy,
  type BacktestImportDiagnosticEntry,
  type BacktestImportFormat,
  type BacktestImportMode,
  type BacktestImportOptions,
  type BacktestImportResult,
  type BacktestProvenanceInheritanceMode,
} from '../types/backtestImport';

/**
 * Local-only historical backtest workflow hook (Phase 5 — Stage 3, Step 3.2).
 *
 * Strictly isolated from Firebase/Firestore, live scoring services, network I/O,
 * ambient clocks, randomness, and persistent browser storage APIs.
 * Keeps all imported raw datasets and results ephemeral in React memory only.
 */

export const BACKTEST_MAX_FILE_BYTES = DEFAULT_BACKTEST_IMPORT_LIMITS.maxFileBytes;
export const BACKTEST_MAX_CSV_BUNDLE_BYTES = 15 * 1024 * 1024;
export const BACKTEST_WARN_FILE_BYTES =
  DEFAULT_BACKTEST_IMPORT_LIMITS.warnFileBytes;

export const BACKTEST_WORKBENCH_RUN_TYPE: BacktestRunType =
  'historical_backtest';
export const BACKTEST_WORKBENCH_VERIFICATION_TAG: BacktestVerificationTag =
  'unverified_historical_backtest';

export const DEFAULT_BACKTEST_HORIZONS: readonly BacktestHorizon[] = [
  '15m',
  '30m',
  '1h',
  '4h',
] as const;

export type BacktestWorkbenchStatus =
  | 'idle'
  | 'importing'
  | 'imported'
  | 'running'
  | 'completed'
  | 'failed';

export interface BacktestWorkbenchImportSettings {
  mode: BacktestImportMode;
  datasetId: string;
  requireProvenance: boolean;
  requireSourcePublishedUtc: boolean;
  provenanceInheritance: BacktestProvenanceInheritanceMode;
  datasetProvenance: BacktestDatasetProvenanceInput | null;
  strictUnitLabelCheck: boolean;
  rejectProbableEpochSeconds: boolean;
  easternDstPolicy: BacktestEasternDstPolicy;
}

export interface BacktestWorkbenchRunSettings {
  revisionPolicy: BacktestRevisionPolicy;
  horizons: readonly BacktestHorizon[];
  minSampleSize: number;
  requireProvenance: boolean;
  allowScheduledAnchorFallback: boolean;
  includeAllUsdRollup: boolean;
}

export interface CsvBundleFilesInput {
  datasetId?: string;
  releasesFile?: File | null;
  forecastsFile?: File | null;
  marketSnapshotsFile?: File | null;
}

export interface ParsedEvaluationClockState {
  raw: string;
  isEmpty: boolean;
  ok: boolean;
  utcMs: number | null;
  utcIso: string | null;
  errorMessage: string | null;
}

export interface PreClockInspectionSummary {
  format: BacktestImportFormat;
  ok: boolean;
  datasetId: string;
  schemaVersion: string | null;
  contentFingerprint: string;
  byteLength: number;
  counts: {
    releases: number;
    forecasts: number;
    marketSnapshots: number;
  };
  distinctOwners: readonly string[];
  errors: readonly BacktestImportDiagnosticEntry<string>[];
  warnings: readonly BacktestImportDiagnosticEntry<string>[];
}

interface ImportMetaSnapshot {
  importVersion: number;
  evaluationAsOfUtcMs: number;
  importSettingsKey: string;
  ownerFilter: string | null;
}

interface QuarantineAckToken {
  importVersion: number;
  evaluationAsOfUtcMs: number;
  importSettingsKey: string;
  ownerFilter: string | null;
}

type RetainedImportSource =
  | { kind: 'json'; rawJson: string; datasetIdOverride?: string }
  | { kind: 'csv'; bundle: BacktestCsvBundleInput };

interface FileSizeCheckOutcome {
  ok: boolean;
  errorMessage: string | null;
  warnings: string[];
}

const DEFAULT_IMPORT_SETTINGS: BacktestWorkbenchImportSettings = {
  mode: 'strict',
  datasetId: '',
  requireProvenance: true,
  requireSourcePublishedUtc: false,
  provenanceInheritance: 'record_only',
  datasetProvenance: null,
  strictUnitLabelCheck: false,
  rejectProbableEpochSeconds: true,
  easternDstPolicy: 'reject',
};

const DEFAULT_RUN_SETTINGS: BacktestWorkbenchRunSettings = {
  revisionPolicy: 'initial_release_only',
  horizons: [...DEFAULT_BACKTEST_HORIZONS],
  minSampleSize: 30,
  requireProvenance: true,
  allowScheduledAnchorFallback: true,
  includeAllUsdRollup: true,
};

function compareCodeUnits(a: string, b: string): number {
  if (a < b) {
    return -1;
  }
  if (a > b) {
    return 1;
  }
  return 0;
}

function formatMiB(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

function computeImportSettingsKey(
  settings: BacktestWorkbenchImportSettings,
): string {
  return JSON.stringify({
    mode: settings.mode,
    datasetId: settings.datasetId.trim(),
    requireProvenance: settings.requireProvenance,
    requireSourcePublishedUtc: settings.requireSourcePublishedUtc,
    provenanceInheritance: settings.provenanceInheritance,
    datasetProvenance: settings.datasetProvenance
      ? {
          sourceName: settings.datasetProvenance.sourceName,
          sourceUrl: settings.datasetProvenance.sourceUrl,
          notes: settings.datasetProvenance.notes ?? null,
        }
      : null,
    strictUnitLabelCheck: settings.strictUnitLabelCheck,
    rejectProbableEpochSeconds: settings.rejectProbableEpochSeconds,
    easternDstPolicy: settings.easternDstPolicy,
  });
}

function tokensMatch(
  a: ImportMetaSnapshot | null,
  b: QuarantineAckToken | null,
): boolean {
  if (!a || !b) {
    return false;
  }
  return (
    a.importVersion === b.importVersion &&
    a.evaluationAsOfUtcMs === b.evaluationAsOfUtcMs &&
    a.importSettingsKey === b.importSettingsKey &&
    a.ownerFilter === b.ownerFilter
  );
}

function checkFileSizeBeforeRead(
  file: File,
  label: string,
): FileSizeCheckOutcome {
  const warnings: string[] = [];
  if (file.size > BACKTEST_MAX_FILE_BYTES) {
    return {
      ok: false,
      errorMessage: `${label} ("${file.name}") is ${formatMiB(file.size)}, exceeding the ${formatMiB(BACKTEST_MAX_FILE_BYTES)} per-file local safety limit. File was rejected before reading.`,
      warnings,
    };
  }
  if (file.size > BACKTEST_WARN_FILE_BYTES) {
    warnings.push(
      `${label} ("${file.name}") is ${formatMiB(file.size)}, above the ${formatMiB(BACKTEST_WARN_FILE_BYTES)} mobile performance warning threshold.`,
    );
  }
  return { ok: true, errorMessage: null, warnings };
}

function parseExplicitEvaluationClock(
  rawInput: string,
): ParsedEvaluationClockState {
  const trimmed = rawInput.trim();
  if (trimmed.length === 0) {
    return {
      raw: rawInput,
      isEmpty: true,
      ok: false,
      utcMs: null,
      utcIso: null,
      errorMessage:
        'An explicit UTC evaluation timestamp is required (ISO-8601 with Z/±HH:MM or epoch ms).',
    };
  }

  const candidate: unknown = /^-?\d+$/.test(trimmed)
    ? Number(trimmed)
    : trimmed;
  const parsed = parseBacktestUtcTimestamp(candidate, { allowEmpty: false });
  if (!parsed.ok || parsed.utcMs === null) {
    return {
      raw: rawInput,
      isEmpty: false,
      ok: false,
      utcMs: null,
      utcIso: null,
      errorMessage: parsed.ok
        ? 'An explicit UTC evaluation timestamp is required.'
        : parsed.message,
    };
  }

  return {
    raw: rawInput,
    isEmpty: false,
    ok: true,
    utcMs: parsed.utcMs,
    utcIso: parsed.utcIso,
    errorMessage: null,
  };
}

function buildImportOptions(
  evaluationAsOfUtcMs: number,
  settings: BacktestWorkbenchImportSettings,
  ownerFilter: string | null,
  datasetIdOverride?: string,
): BacktestImportOptions {
  const effectiveDatasetId = (datasetIdOverride ?? settings.datasetId).trim();
  return {
    evaluationAsOfUtcMs,
    ...(effectiveDatasetId.length > 0 ? { datasetId: effectiveDatasetId } : {}),
    mode: settings.mode,
    requireProvenance: settings.requireProvenance,
    requireSourcePublishedUtc: settings.requireSourcePublishedUtc,
    provenanceInheritance: settings.provenanceInheritance,
    datasetProvenance: settings.datasetProvenance,
    strictUnitLabelCheck: settings.strictUnitLabelCheck,
    rejectProbableEpochSeconds: settings.rejectProbableEpochSeconds,
    easternDstPolicy: settings.easternDstPolicy,
    ownerFilter: ownerFilter ?? null,
    limits: {
      maxFileBytes: BACKTEST_MAX_FILE_BYTES,
      warnFileBytes: BACKTEST_WARN_FILE_BYTES,
    },
  };
}

function inspectJsonStructure(
  rawJson: string,
  datasetIdOverride: string | undefined,
  fallbackDatasetId: string,
): PreClockInspectionSummary {
  const fingerprint = computeContentFingerprint(rawJson);
  const parsed = parseJsonSafely(
    rawJson,
    DEFAULT_BACKTEST_IMPORT_LIMITS,
    'json',
  );
  const warnings: BacktestImportDiagnosticEntry<string>[] = [...parsed.warnings];
  const errors: BacktestImportDiagnosticEntry<string>[] = parsed.ok
    ? []
    : [...parsed.errors];

  if (
    !parsed.ok ||
    parsed.value === null ||
    typeof parsed.value !== 'object' ||
    Array.isArray(parsed.value)
  ) {
    if (parsed.ok) {
      errors.push({
        code: 'JSON_INVALID_ROOT',
        entityType: 'dataset',
        entityId: null,
        rowOrPath: 'json',
        field: null,
        message: 'JSON backtest dataset root must be a plain object.',
      });
    }
    return {
      format: 'json',
      ok: false,
      datasetId: (datasetIdOverride ?? fallbackDatasetId).trim(),
      schemaVersion: null,
      contentFingerprint: fingerprint,
      byteLength: parsed.byteLength,
      counts: { releases: 0, forecasts: 0, marketSnapshots: 0 },
      distinctOwners: [],
      errors,
      warnings,
    };
  }

  const root = parsed.value as Record<string, unknown>;
  const schemaVersion =
    typeof root.schemaVersion === 'string' ? root.schemaVersion.trim() : null;
  if (
    schemaVersion === null ||
    !SUPPORTED_BACKTEST_IMPORT_SCHEMA_VERSIONS.includes(schemaVersion)
  ) {
    errors.push({
      code: 'UNSUPPORTED_SCHEMA_VERSION',
      entityType: 'dataset',
      entityId: null,
      rowOrPath: 'json.schemaVersion',
      field: 'schemaVersion',
      message: `Unsupported schemaVersion "${String(root.schemaVersion ?? '')}".`,
    });
  }

  const checkArray = (
    key: 'releases' | 'forecasts' | 'marketSnapshots',
  ): unknown[] => {
    const val = root[key];
    if (!Array.isArray(val)) {
      errors.push({
        code: 'JSON_INVALID_ROOT',
        entityType: 'dataset',
        entityId: null,
        rowOrPath: `json.${key}`,
        field: key,
        message: `JSON field "${key}" must be an array.`,
      });
      return [];
    }
    return val;
  };

  const releases = checkArray('releases');
  const forecasts = checkArray('forecasts');
  const marketSnapshots = checkArray('marketSnapshots');

  const ownerSet = new Set<string>();
  for (const item of forecasts) {
    if (
      item !== null &&
      typeof item === 'object' &&
      !Array.isArray(item) &&
      typeof (item as Record<string, unknown>).ownerId === 'string'
    ) {
      const ownerId = ((item as Record<string, unknown>).ownerId as string).trim();
      if (ownerId.length > 0) {
        ownerSet.add(ownerId);
      }
    }
  }

  const rootDatasetId =
    typeof root.datasetId === 'string' ? root.datasetId.trim() : '';
  const effectiveDatasetId = (
    datasetIdOverride ??
    (rootDatasetId || fallbackDatasetId)
  ).trim();

  return {
    format: 'json',
    ok: errors.length === 0,
    datasetId: effectiveDatasetId,
    schemaVersion,
    contentFingerprint: fingerprint,
    byteLength: parsed.byteLength,
    counts: {
      releases: releases.length,
      forecasts: forecasts.length,
      marketSnapshots: marketSnapshots.length,
    },
    distinctOwners: [...ownerSet].sort(compareCodeUnits),
    errors,
    warnings,
  };
}

function inspectCsvStructure(
  bundle: BacktestCsvBundleInput,
  fallbackDatasetId: string,
): PreClockInspectionSummary {
  const combined = [
    bundle.releasesCsv ?? '',
    '\u0000',
    bundle.forecastsCsv ?? '',
    '\u0000',
    bundle.marketSnapshotsCsv ?? '',
  ].join('');
  const fingerprint = computeContentFingerprint(combined);
  const errors: BacktestImportDiagnosticEntry<string>[] = [];
  const warnings: BacktestImportDiagnosticEntry<string>[] = [];
  let byteLength = 0;

  const inspectTable = (
    csvText: string | null | undefined,
    tableKind: 'releases' | 'forecasts' | 'market_snapshots',
    label: string,
  ) => {
    if (csvText === null || csvText === undefined) {
      return [];
    }
    const parsed = parseCsvTable(csvText, DEFAULT_BACKTEST_IMPORT_LIMITS, {
      sourceLabel: label,
      requiredColumns: BACKTEST_CSV_REQUIRED_COLUMNS[tableKind],
    });
    byteLength += parsed.byteLength;
    errors.push(...parsed.errors.entries);
    warnings.push(...parsed.warnings.entries);
    return parsed.rows;
  };

  const releaseRows = inspectTable(
    bundle.releasesCsv,
    'releases',
    'releases.csv',
  );
  const forecastRows = inspectTable(
    bundle.forecastsCsv,
    'forecasts',
    'forecasts.csv',
  );
  const snapshotRows = inspectTable(
    bundle.marketSnapshotsCsv,
    'market_snapshots',
    'market_snapshots.csv',
  );

  const ownerSet = new Set<string>();
  for (const row of forecastRows) {
    const rawOwner = row.values.ownerId;
    if (typeof rawOwner === 'string' && rawOwner.trim().length > 0) {
      ownerSet.add(rawOwner.trim());
    }
  }

  return {
    format: 'csv',
    ok: errors.length === 0,
    datasetId: (bundle.datasetId || fallbackDatasetId).trim(),
    schemaVersion: '1.0',
    contentFingerprint: fingerprint,
    byteLength,
    counts: {
      releases: releaseRows.length,
      forecasts: forecastRows.length,
      marketSnapshots: snapshotRows.length,
    },
    distinctOwners: [...ownerSet].sort(compareCodeUnits),
    errors,
    warnings,
  };
}

function normalizeOwnerFilter(raw: string | null): string | null {
  if (raw === null) {
    return null;
  }
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function getErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim().length > 0) {
    return err.message;
  }
  return fallback;
}

export interface UseBacktestWorkbenchResult {
  runType: BacktestRunType;
  verificationTag: BacktestVerificationTag;
  status: BacktestWorkbenchStatus;
  errorMessage: string | null;
  fileSizeWarnings: readonly string[];
  evaluationAsOfInput: string;
  evaluationClock: ParsedEvaluationClockState;
  importSettings: BacktestWorkbenchImportSettings;
  runSettings: BacktestWorkbenchRunSettings;
  ownerFilter: string | null;
  importVersion: number;
  awaitingEvaluationClock: boolean;
  requiresReimport: boolean;
  quarantineAcknowledged: boolean;
  requiresQuarantineAcknowledgement: boolean;
  canRunBacktest: boolean;
  preClockInspection: PreClockInspectionSummary | null;
  importResult: BacktestImportResult | null;
  runResult: BacktestRunResult | null;
  hasRetainedSource: boolean;
  setEvaluationAsOfInput: (value: string) => void;
  updateImportSettings: (
    patch: Partial<BacktestWorkbenchImportSettings>,
  ) => void;
  updateRunSettings: (patch: Partial<BacktestWorkbenchRunSettings>) => void;
  setQuarantineAcknowledged: (acknowledged: boolean) => void;
  importJsonFile: (file: File, datasetIdOverride?: string) => Promise<boolean>;
  importCsvFiles: (files: CsvBundleFilesInput) => Promise<boolean>;
  importJsonText: (rawJson: string, datasetIdOverride?: string) => boolean;
  importCsvBundle: (bundle: BacktestCsvBundleInput) => boolean;
  revalidateImport: () => boolean;
  applyOwnerFilter: (ownerId: string | null) => boolean;
  runBacktest: () => boolean;
  buildJsonExport: (
    options?: BacktestSerializationOptions,
  ) => BacktestSerializedFile | null;
  buildEvaluatedRecordsCsv: () => BacktestSerializedFile | null;
  buildImportDiagnosticsCsv: () => BacktestSerializedFile | null;
  buildIndicatorSummariesCsv: () => BacktestSerializedFile | null;
  exportJson: (
    options?: BacktestSerializationOptions,
    deps?: BrowserDownloadDependencies,
  ) => boolean;
  exportEvaluatedRecordsCsv: (deps?: BrowserDownloadDependencies) => boolean;
  exportImportDiagnosticsCsv: (deps?: BrowserDownloadDependencies) => boolean;
  exportIndicatorSummariesCsv: (deps?: BrowserDownloadDependencies) => boolean;
  resetWorkbench: () => void;
}

export function useBacktestWorkbench(): UseBacktestWorkbenchResult {
  const [status, setStatus] = useState<BacktestWorkbenchStatus>('idle');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [fileSizeWarnings, setFileSizeWarnings] = useState<readonly string[]>(
    [],
  );
  const [evaluationAsOfInput, setEvaluationAsOfInputState] = useState('');
  const [importSettings, setImportSettings] =
    useState<BacktestWorkbenchImportSettings>(DEFAULT_IMPORT_SETTINGS);
  const [runSettings, setRunSettings] =
    useState<BacktestWorkbenchRunSettings>(DEFAULT_RUN_SETTINGS);
  const [ownerFilter, setOwnerFilterState] = useState<string | null>(null);
  const [importVersion, setImportVersion] = useState(0);
  const [lastImportedMeta, setLastImportedMeta] =
    useState<ImportMetaSnapshot | null>(null);
  const [quarantineAckToken, setQuarantineAckToken] =
    useState<QuarantineAckToken | null>(null);
  const [preClockInspection, setPreClockInspection] =
    useState<PreClockInspectionSummary | null>(null);
  const [importResult, setImportResult] =
    useState<BacktestImportResult | null>(null);
  const [runResult, setRunResult] = useState<BacktestRunResult | null>(null);
  const [hasRetainedSource, setHasRetainedSource] = useState(false);

  const retainedSourceRef = useRef<RetainedImportSource | null>(null);
  const requestSeqRef = useRef(0);
  const importVersionRef = useRef(0);
  const lastImportedMetaRef = useRef<ImportMetaSnapshot | null>(null);
  const isImportingRef = useRef(false);

  const currentImportSettingsKey = useMemo(
    () => computeImportSettingsKey(importSettings),
    [importSettings],
  );

  const evaluationClock = useMemo(
    () => parseExplicitEvaluationClock(evaluationAsOfInput),
    [evaluationAsOfInput],
  );

  const metaMatchesCurrentConfig =
    lastImportedMeta !== null &&
    evaluationClock.ok &&
    evaluationClock.utcMs !== null &&
    lastImportedMeta.evaluationAsOfUtcMs === evaluationClock.utcMs &&
    lastImportedMeta.importSettingsKey === currentImportSettingsKey &&
    lastImportedMeta.ownerFilter === ownerFilter;

  const awaitingEvaluationClock =
    preClockInspection !== null &&
    preClockInspection.ok &&
    hasRetainedSource &&
    !evaluationClock.ok;

  const requiresReimport =
    hasRetainedSource &&
    (importResult === null || !metaMatchesCurrentConfig);

  const requiresQuarantineAcknowledgement =
    importResult !== null &&
    importResult.mode === 'quarantine' &&
    importResult.dataset !== null &&
    importResult.report.errors.totalCount > 0;

  const quarantineAcknowledged =
    requiresQuarantineAcknowledgement &&
    metaMatchesCurrentConfig &&
    tokensMatch(lastImportedMeta, quarantineAckToken);

  const canRunBacktest =
    importResult !== null &&
    importResult.dataset !== null &&
    metaMatchesCurrentConfig &&
    evaluationClock.ok &&
    evaluationClock.utcMs !== null &&
    (!requiresQuarantineAcknowledgement || quarantineAcknowledged) &&
    status !== 'importing' &&
    status !== 'running';

  const clearRetainedAndImportedState = useCallback(() => {
    retainedSourceRef.current = null;
    lastImportedMetaRef.current = null;
    setHasRetainedSource(false);
    setLastImportedMeta(null);
    setQuarantineAckToken(null);
    setPreClockInspection(null);
    setImportResult(null);
    setRunResult(null);
  }, []);

  const executeSourceImport = useCallback(
    (
      source: RetainedImportSource,
      evalClock: ParsedEvaluationClockState,
      settings: BacktestWorkbenchImportSettings,
      activeOwnerFilter: string | null,
      warnings: readonly string[],
    ): boolean => {
      const nextVersion = importVersionRef.current + 1;
      importVersionRef.current = nextVersion;
      setImportVersion(nextVersion);

      setRunResult(null);
      setQuarantineAckToken(null);
      setFileSizeWarnings(warnings);
      setErrorMessage(null);

      const settingsKey = computeImportSettingsKey(settings);

      try {
        const structural =
          source.kind === 'json'
            ? inspectJsonStructure(
                source.rawJson,
                source.datasetIdOverride,
                settings.datasetId,
              )
            : inspectCsvStructure(source.bundle, settings.datasetId);

        setPreClockInspection(structural);

        // When no valid explicit UTC clock is provided, allow structural inspection
        // without inventing a timestamp, while keeping execution strictly blocked.
        if (!evalClock.ok || evalClock.utcMs === null) {
          const diagnosticOptions = buildImportOptions(
            Number.NaN,
            settings,
            activeOwnerFilter,
            source.kind === 'json'
              ? source.datasetIdOverride
              : source.bundle.datasetId,
          );
          const unclockedImport =
            source.kind === 'json'
              ? importHistoricalBacktestJson(source.rawJson, diagnosticOptions)
              : importHistoricalBacktestCsv(source.bundle, diagnosticOptions);

          setImportResult(unclockedImport);
          lastImportedMetaRef.current = null;
          setLastImportedMeta(null);

          if (!structural.ok) {
            retainedSourceRef.current = null;
            setHasRetainedSource(false);
            setStatus('failed');
            setErrorMessage(
              `Structural import failed with ${structural.errors.length} error(s). Inspect diagnostics before retrying.`,
            );
            return false;
          }

          retainedSourceRef.current = source;
          setHasRetainedSource(true);
          setStatus('imported');
          return true;
        }

        const options = buildImportOptions(
          evalClock.utcMs,
          settings,
          activeOwnerFilter,
          source.kind === 'json'
            ? source.datasetIdOverride
            : source.bundle.datasetId,
        );
        const nextImport =
          source.kind === 'json'
            ? importHistoricalBacktestJson(source.rawJson, options)
            : importHistoricalBacktestCsv(source.bundle, options);

        setImportResult(nextImport);

        if (nextImport.dataset === null) {
          retainedSourceRef.current = null;
          lastImportedMetaRef.current = null;
          setHasRetainedSource(false);
          setLastImportedMeta(null);
          setStatus('failed');
          setErrorMessage(
            nextImport.report.errors.totalCount > 0
              ? `Import produced no runnable dataset (${nextImport.report.errors.totalCount} error(s)). Inspect diagnostics before retrying.`
              : 'Import produced no runnable dataset.',
          );
          return false;
        }

        const meta: ImportMetaSnapshot = {
          importVersion: nextVersion,
          evaluationAsOfUtcMs: evalClock.utcMs,
          importSettingsKey: settingsKey,
          ownerFilter: activeOwnerFilter,
        };
        retainedSourceRef.current = source;
        lastImportedMetaRef.current = meta;
        setHasRetainedSource(true);
        setLastImportedMeta(meta);
        setStatus('imported');
        return true;
      } catch (err) {
        clearRetainedAndImportedState();
        setStatus('failed');
        setErrorMessage(
          getErrorMessage(err, 'Unexpected error while importing dataset.'),
        );
        return false;
      }
    },
    [clearRetainedAndImportedState],
  );

  const setEvaluationAsOfInput = useCallback(
    (value: string) => {
      setEvaluationAsOfInputState(value);
      setRunResult(null);
      setQuarantineAckToken(null);
      setErrorMessage(null);
      if (isImportingRef.current) {
        return;
      }
      if (importResult?.dataset) {
        setStatus('imported');
      } else if (preClockInspection?.ok && retainedSourceRef.current) {
        setStatus('imported');
      } else if (importResult !== null) {
        setStatus('failed');
      } else {
        setStatus('idle');
      }
    },
    [importResult, preClockInspection],
  );

  const updateImportSettings = useCallback(
    (patch: Partial<BacktestWorkbenchImportSettings>) => {
      const nextSettings: BacktestWorkbenchImportSettings = {
        ...importSettings,
        ...patch,
      };
      const nextKey = computeImportSettingsKey(nextSettings);
      setImportSettings(nextSettings);
      setErrorMessage(null);

      if (nextKey === currentImportSettingsKey) {
        return;
      }

      // Invalidate any in-flight async import started under the previous settings.
      requestSeqRef.current += 1;
      isImportingRef.current = false;

      // Require a fresh import whenever any import setting changes.
      lastImportedMetaRef.current = null;
      setLastImportedMeta(null);
      setQuarantineAckToken(null);
      setImportResult(null);
      setRunResult(null);
      setStatus(retainedSourceRef.current ? 'imported' : 'idle');
    },
    [currentImportSettingsKey, importSettings],
  );

  const updateRunSettings = useCallback(
    (patch: Partial<BacktestWorkbenchRunSettings>) => {
      setRunSettings((prev) => ({ ...prev, ...patch }));
      setRunResult(null);
      setErrorMessage(null);
      if (isImportingRef.current) {
        return;
      }
      if (importResult?.dataset) {
        setStatus('imported');
      } else if (preClockInspection?.ok && retainedSourceRef.current) {
        setStatus('imported');
      } else if (importResult !== null) {
        setStatus('failed');
      } else {
        setStatus('idle');
      }
    },
    [importResult, preClockInspection],
  );

  const setQuarantineAcknowledged = useCallback(
    (acknowledged: boolean) => {
      setErrorMessage(null);
      if (!acknowledged) {
        setQuarantineAckToken(null);
        return;
      }
      const meta = lastImportedMetaRef.current;
      if (
        !meta ||
        !evaluationClock.ok ||
        evaluationClock.utcMs === null ||
        meta.evaluationAsOfUtcMs !== evaluationClock.utcMs ||
        meta.importSettingsKey !== currentImportSettingsKey ||
        meta.ownerFilter !== ownerFilter ||
        !requiresQuarantineAcknowledgement
      ) {
        setQuarantineAckToken(null);
        return;
      }
      setQuarantineAckToken({
        importVersion: meta.importVersion,
        evaluationAsOfUtcMs: meta.evaluationAsOfUtcMs,
        importSettingsKey: meta.importSettingsKey,
        ownerFilter: meta.ownerFilter,
      });
    },
    [
      currentImportSettingsKey,
      evaluationClock,
      ownerFilter,
      requiresQuarantineAcknowledgement,
    ],
  );

  const importJsonText = useCallback(
    (rawJson: string, datasetIdOverride?: string): boolean => {
      requestSeqRef.current += 1;
      isImportingRef.current = false;
      return executeSourceImport(
        { kind: 'json', rawJson, datasetIdOverride },
        evaluationClock,
        importSettings,
        ownerFilter,
        [],
      );
    },
    [evaluationClock, executeSourceImport, importSettings, ownerFilter],
  );

  const importCsvBundle = useCallback(
    (bundle: BacktestCsvBundleInput): boolean => {
      requestSeqRef.current += 1;
      isImportingRef.current = false;
      return executeSourceImport(
        { kind: 'csv', bundle },
        evaluationClock,
        importSettings,
        ownerFilter,
        [],
      );
    },
    [evaluationClock, executeSourceImport, importSettings, ownerFilter],
  );

  const importJsonFile = useCallback(
    async (file: File, datasetIdOverride?: string): Promise<boolean> => {
      const seq = requestSeqRef.current + 1;
      requestSeqRef.current = seq;
      setRunResult(null);
      setQuarantineAckToken(null);
      setErrorMessage(null);

      const sizeCheck = checkFileSizeBeforeRead(file, 'JSON dataset');
      if (!sizeCheck.ok) {
        isImportingRef.current = false;
        clearRetainedAndImportedState();
        setFileSizeWarnings([]);
        setStatus('failed');
        setErrorMessage(sizeCheck.errorMessage);
        return false;
      }

      isImportingRef.current = true;
      setStatus('importing');
      setFileSizeWarnings(sizeCheck.warnings);

      try {
        const rawJson = await file.text();
        if (requestSeqRef.current !== seq) {
          return false;
        }
        isImportingRef.current = false;
        return executeSourceImport(
          { kind: 'json', rawJson, datasetIdOverride },
          evaluationClock,
          importSettings,
          ownerFilter,
          sizeCheck.warnings,
        );
      } catch (err) {
        if (requestSeqRef.current !== seq) {
          return false;
        }
        isImportingRef.current = false;
        clearRetainedAndImportedState();
        setFileSizeWarnings([]);
        setStatus('failed');
        setErrorMessage(
          getErrorMessage(err, 'Failed to read the selected JSON file.'),
        );
        return false;
      }
    },
    [
      clearRetainedAndImportedState,
      evaluationClock,
      executeSourceImport,
      importSettings,
      ownerFilter,
    ],
  );

  const importCsvFiles = useCallback(
    async (files: CsvBundleFilesInput): Promise<boolean> => {
      const seq = requestSeqRef.current + 1;
      requestSeqRef.current = seq;
      setRunResult(null);
      setQuarantineAckToken(null);
      setErrorMessage(null);

      const entries: { label: string; file: File | null | undefined }[] = [
        { label: 'Releases CSV', file: files.releasesFile },
        { label: 'Forecasts CSV', file: files.forecastsFile },
        { label: 'Market Snapshots CSV', file: files.marketSnapshotsFile },
      ];

      if (!entries.some((entry) => entry.file != null)) {
        isImportingRef.current = false;
        clearRetainedAndImportedState();
        setFileSizeWarnings([]);
        setStatus('failed');
        setErrorMessage(
          'Select at least one CSV file (releases, forecasts, or market snapshots).',
        );
        return false;
      }

      const combinedWarnings: string[] = [];
      let totalBundleBytes = 0;

      for (const entry of entries) {
        if (!entry.file) {
          continue;
        }
        totalBundleBytes += entry.file.size;
        const check = checkFileSizeBeforeRead(entry.file, entry.label);
        if (!check.ok) {
          isImportingRef.current = false;
          clearRetainedAndImportedState();
          setFileSizeWarnings([]);
          setStatus('failed');
          setErrorMessage(check.errorMessage);
          return false;
        }
        combinedWarnings.push(...check.warnings);
      }

      if (totalBundleBytes > BACKTEST_MAX_CSV_BUNDLE_BYTES) {
        isImportingRef.current = false;
        clearRetainedAndImportedState();
        setFileSizeWarnings([]);
        setStatus('failed');
        setErrorMessage(
          `Combined CSV bundle size is ${formatMiB(totalBundleBytes)}, exceeding the ${formatMiB(BACKTEST_MAX_CSV_BUNDLE_BYTES)} combined local safety limit. Files were rejected before reading.`,
        );
        return false;
      }

      isImportingRef.current = true;
      setStatus('importing');
      setFileSizeWarnings(combinedWarnings);

      try {
        const [releasesCsv, forecastsCsv, marketSnapshotsCsv] =
          await Promise.all([
            files.releasesFile
              ? files.releasesFile.text()
              : Promise.resolve(null),
            files.forecastsFile
              ? files.forecastsFile.text()
              : Promise.resolve(null),
            files.marketSnapshotsFile
              ? files.marketSnapshotsFile.text()
              : Promise.resolve(null),
          ]);

        if (requestSeqRef.current !== seq) {
          return false;
        }

        isImportingRef.current = false;
        const effectiveDatasetId = (
          files.datasetId ?? importSettings.datasetId
        ).trim();

        return executeSourceImport(
          {
            kind: 'csv',
            bundle: {
              datasetId: effectiveDatasetId,
              releasesCsv,
              forecastsCsv,
              marketSnapshotsCsv,
            },
          },
          evaluationClock,
          importSettings,
          ownerFilter,
          combinedWarnings,
        );
      } catch (err) {
        if (requestSeqRef.current !== seq) {
          return false;
        }
        isImportingRef.current = false;
        clearRetainedAndImportedState();
        setFileSizeWarnings([]);
        setStatus('failed');
        setErrorMessage(
          getErrorMessage(
            err,
            'Failed to read one or more selected CSV files.',
          ),
        );
        return false;
      }
    },
    [
      clearRetainedAndImportedState,
      evaluationClock,
      executeSourceImport,
      importSettings,
      ownerFilter,
    ],
  );

  const revalidateImport = useCallback((): boolean => {
    const source = retainedSourceRef.current;
    if (!source) {
      setErrorMessage('No imported source data is available to re-validate.');
      return false;
    }
    requestSeqRef.current += 1;
    isImportingRef.current = false;
    return executeSourceImport(
      source,
      evaluationClock,
      importSettings,
      ownerFilter,
      fileSizeWarnings,
    );
  }, [
    evaluationClock,
    executeSourceImport,
    fileSizeWarnings,
    importSettings,
    ownerFilter,
  ]);

  const applyOwnerFilter = useCallback(
    (nextOwnerRaw: string | null): boolean => {
      // Cancel any in-flight async import so it cannot overwrite this filter update.
      requestSeqRef.current += 1;
      isImportingRef.current = false;

      const normalized = normalizeOwnerFilter(nextOwnerRaw);
      setOwnerFilterState(normalized);
      setRunResult(null);
      setQuarantineAckToken(null);
      setErrorMessage(null);

      const source = retainedSourceRef.current;
      if (!source) {
        lastImportedMetaRef.current = null;
        setLastImportedMeta(null);
        setImportResult(null);
        return true;
      }

      if (!evaluationClock.ok || evaluationClock.utcMs === null) {
        // Do not leave a previously filtered importResult presented as current.
        lastImportedMetaRef.current = null;
        setLastImportedMeta(null);
        setImportResult(null);
        setStatus('failed');
        setErrorMessage(
          evaluationClock.errorMessage ??
            'An explicit UTC evaluation timestamp is required to apply owner filtering.',
        );
        return false;
      }

      return executeSourceImport(
        source,
        evaluationClock,
        importSettings,
        normalized,
        fileSizeWarnings,
      );
    },
    [evaluationClock, executeSourceImport, fileSizeWarnings, importSettings],
  );

  const runBacktest = useCallback((): boolean => {
    setErrorMessage(null);

    if (!evaluationClock.ok || evaluationClock.utcMs === null) {
      setRunResult(null);
      setStatus('failed');
      setErrorMessage(
        evaluationClock.errorMessage ??
          'An explicit UTC evaluation timestamp is required to run a backtest.',
      );
      return false;
    }

    const meta = lastImportedMetaRef.current;
    if (
      !importResult ||
      importResult.dataset === null ||
      !meta ||
      meta.importSettingsKey !== currentImportSettingsKey ||
      meta.ownerFilter !== ownerFilter ||
      meta.evaluationAsOfUtcMs !== evaluationClock.utcMs
    ) {
      setRunResult(null);
      setQuarantineAckToken(null);
      setStatus(retainedSourceRef.current ? 'imported' : 'failed');
      setErrorMessage(
        'Dataset must be re-imported under the current evaluation clock, owner filter, and import settings before running.',
      );
      return false;
    }

    if (
      requiresQuarantineAcknowledgement &&
      !tokensMatch(meta, quarantineAckToken)
    ) {
      setRunResult(null);
      setStatus('imported');
      setErrorMessage(
        'Acknowledge quarantine mode errors explicitly for this exact import before running on a partial dataset.',
      );
      return false;
    }

    setStatus('running');

    try {
      const result = runHistoricalBacktest(importResult.dataset, {
        evaluationAsOfUtcMs: evaluationClock.utcMs,
        revisionPolicy: runSettings.revisionPolicy,
        horizons: runSettings.horizons,
        minSampleSize: runSettings.minSampleSize,
        requireProvenance: runSettings.requireProvenance,
        allowScheduledAnchorFallback: runSettings.allowScheduledAnchorFallback,
        includeAllUsdRollup: runSettings.includeAllUsdRollup,
      });

      setRunResult(result);
      setStatus(result.ok ? 'completed' : 'failed');
      if (!result.ok) {
        setErrorMessage(
          result.rejectedRecords.length > 0
            ? `Backtest run completed with ${result.rejectedRecords.length} rejection(s).`
            : 'Backtest run failed validation.',
        );
        return false;
      }
      return true;
    } catch (err) {
      setRunResult(null);
      setStatus('failed');
      setErrorMessage(
        getErrorMessage(
          err,
          'Unexpected error while running historical backtest.',
        ),
      );
      return false;
    }
  }, [
    currentImportSettingsKey,
    evaluationClock,
    importResult,
    ownerFilter,
    quarantineAckToken,
    requiresQuarantineAcknowledgement,
    runSettings,
  ]);

  const buildJsonExport = useCallback(
    (options?: BacktestSerializationOptions): BacktestSerializedFile | null => {
      if (!importResult && !runResult) {
        return null;
      }
      return serializeBacktestJsonExport({
        importResult,
        runResult,
        options,
      });
    },
    [importResult, runResult],
  );

  const buildEvaluatedRecordsCsv =
    useCallback((): BacktestSerializedFile | null => {
      if (!runResult) {
        return null;
      }
      return serializeEvaluatedRecordsCsv(runResult);
    }, [runResult]);

  const buildImportDiagnosticsCsv =
    useCallback((): BacktestSerializedFile | null => {
      if (!importResult) {
        return null;
      }
      return serializeImportDiagnosticsCsv(importResult);
    }, [importResult]);

  const buildIndicatorSummariesCsv =
    useCallback((): BacktestSerializedFile | null => {
      if (!runResult) {
        return null;
      }
      return serializeIndicatorSummariesCsv(runResult);
    }, [runResult]);

  const triggerDownloadSafely = useCallback(
    (
      file: BacktestSerializedFile | null,
      deps?: BrowserDownloadDependencies,
    ): boolean => {
      if (!file) {
        setErrorMessage('No data available to export yet.');
        return false;
      }
      try {
        downloadExportedFile(file, deps);
        return true;
      } catch (err) {
        setErrorMessage(
          getErrorMessage(err, 'Failed to trigger local browser download.'),
        );
        return false;
      }
    },
    [],
  );

  const exportJson = useCallback(
    (
      options?: BacktestSerializationOptions,
      deps?: BrowserDownloadDependencies,
    ): boolean => triggerDownloadSafely(buildJsonExport(options), deps),
    [buildJsonExport, triggerDownloadSafely],
  );

  const exportEvaluatedRecordsCsv = useCallback(
    (deps?: BrowserDownloadDependencies): boolean =>
      triggerDownloadSafely(buildEvaluatedRecordsCsv(), deps),
    [buildEvaluatedRecordsCsv, triggerDownloadSafely],
  );

  const exportImportDiagnosticsCsv = useCallback(
    (deps?: BrowserDownloadDependencies): boolean =>
      triggerDownloadSafely(buildImportDiagnosticsCsv(), deps),
    [buildImportDiagnosticsCsv, triggerDownloadSafely],
  );

  const exportIndicatorSummariesCsv = useCallback(
    (deps?: BrowserDownloadDependencies): boolean =>
      triggerDownloadSafely(buildIndicatorSummariesCsv(), deps),
    [buildIndicatorSummariesCsv, triggerDownloadSafely],
  );

  const resetWorkbench = useCallback(() => {
    requestSeqRef.current += 1;
    isImportingRef.current = false;
    importVersionRef.current = 0;
    setImportVersion(0);
    clearRetainedAndImportedState();
    setStatus('idle');
    setErrorMessage(null);
    setFileSizeWarnings([]);
    setEvaluationAsOfInputState('');
    setImportSettings(DEFAULT_IMPORT_SETTINGS);
    setRunSettings(DEFAULT_RUN_SETTINGS);
    setOwnerFilterState(null);
  }, [clearRetainedAndImportedState]);

  return {
    runType: BACKTEST_WORKBENCH_RUN_TYPE,
    verificationTag: BACKTEST_WORKBENCH_VERIFICATION_TAG,
    status,
    errorMessage,
    fileSizeWarnings,
    evaluationAsOfInput,
    evaluationClock,
    importSettings,
    runSettings,
    ownerFilter,
    importVersion,
    awaitingEvaluationClock,
    requiresReimport,
    quarantineAcknowledged,
    requiresQuarantineAcknowledgement,
    canRunBacktest,
    preClockInspection,
    importResult,
    runResult,
    hasRetainedSource,
    setEvaluationAsOfInput,
    updateImportSettings,
    updateRunSettings,
    setQuarantineAcknowledged,
    importJsonFile,
    importCsvFiles,
    importJsonText,
    importCsvBundle,
    revalidateImport,
    applyOwnerFilter,
    runBacktest,
    buildJsonExport,
    buildEvaluatedRecordsCsv,
    buildImportDiagnosticsCsv,
    buildIndicatorSummariesCsv,
    exportJson,
    exportEvaluatedRecordsCsv,
    exportImportDiagnosticsCsv,
    exportIndicatorSummariesCsv,
    resetWorkbench,
  };
}
