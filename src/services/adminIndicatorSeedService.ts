import {
  collection,
  doc,
  getDocsFromServer,
  serverTimestamp,
  writeBatch,
  type FieldValue,
} from 'firebase/firestore';
import { USD_INDICATOR_REGISTRY } from '../data/usdIndicatorRegistry';
import {
  firebaseConfigStatus,
  getFirebaseServices,
  readCurrentUserAdminMarker,
} from '../lib/firebase';
import type {
  FirestoreIndicatorDoc,
  IndicatorRole,
  MacroPillar,
  OfficialAgency,
  ReleaseCadence,
  UsdIndicatorDefinition,
} from '../types/macro';

/**
 * Idempotent Admin-only seeding utility for the 22 canonical USD indicators
 * in Firestore `/indicators/{indicatorId}`.
 *
 * Strictly aligns with `isValidIndicator(data)` and `match /indicators/{indicatorId}`
 * in `firestore.rules` (lines 81-103 and 410-425).
 *
 * Does NOT run automatically on import or app boot.
 */

const VALID_DOC_ID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;

const ALLOWED_PILLARS: ReadonlySet<MacroPillar> = new Set([
  'Labor Market',
  'Inflation & Prices',
  'Monetary Policy',
  'Growth & Demand',
]);

const ALLOWED_CADENCES: ReadonlySet<ReleaseCadence> = new Set([
  'Weekly',
  'Monthly',
  'Quarterly',
  'Scheduled Cycle',
]);

const ALLOWED_ROLES: ReadonlySet<IndicatorRole> = new Set([
  'Direct Release',
  'Supporting Research Indicator',
]);

/**
 * Immutable fields enforced by `match /indicators/{indicatorId}` on update (`firestore.rules:421-422`).
 * Document path ID (`{indicatorId}`) is also immutable in Firestore.
 */
export const INDICATOR_IMMUTABLE_FIELDS = ['id', 'code'] as const;

/**
 * Exact mutable fields + serverTimestamp allowed on `/indicators/{indicatorId}` updates.
 */
export const INDICATOR_ALLOWED_UPDATE_FIELDS = [
  'name',
  'pillar',
  'agency',
  'cadence',
  'unitLabel',
  'typicalReleaseEt',
  'indicatorRole',
  'releaseContext',
  'summary',
  'updatedAt',
] as const;

export const INDICATOR_SCHEMA_ALLOWED_FIELDS = [
  ...INDICATOR_IMMUTABLE_FIELDS,
  ...INDICATOR_ALLOWED_UPDATE_FIELDS,
] as const;

const ALLOWED_SCHEMA_FIELD_SET: ReadonlySet<string> = new Set(
  INDICATOR_SCHEMA_ALLOWED_FIELDS,
);

/**
 * Exact create write shape expected by `isValidIndicator(incoming())` in firestore.rules.
 * Note: `feedStatus` is a Stage 1 local UI property and is intentionally excluded.
 */
export interface FirestoreIndicatorWritePayload {
  id: string;
  code: string;
  name: string;
  pillar: MacroPillar;
  agency: OfficialAgency;
  cadence: ReleaseCadence;
  unitLabel: string;
  typicalReleaseEt: string;
  indicatorRole: IndicatorRole;
  releaseContext?: string | null;
  summary: string;
  updatedAt: FieldValue;
}

/**
 * Exact update payload shape excluding immutable fields (`id`, `code`).
 */
export type FirestoreIndicatorUpdatePayload = Omit<
  FirestoreIndicatorWritePayload,
  'id' | 'code'
>;

export type IndicatorComparablePayload = Omit<
  FirestoreIndicatorWritePayload,
  'updatedAt'
>;

export interface IndicatorSchemaValidationIssue {
  indicatorId: string;
  field: string;
  reason: string;
}

export interface RegistrySchemaCheckSummary {
  totalChecked: number;
  validCount: number;
  isValid: boolean;
  issues: IndicatorSchemaValidationIssue[];
}

export type AdminSeedAuthorizationResult =
  | {
      authorized: true;
      uid: string;
      email: string | null;
    }
  | {
      authorized: false;
      reason:
        | 'unconfigured'
        | 'unauthenticated'
        | 'unverified_email'
        | 'not_admin'
        | 'permission_denied'
        | 'error';
      message: string;
    };

export interface IndicatorFieldDiff {
  field: keyof IndicatorComparablePayload;
  existingValue: string | null | undefined;
  proposedValue: string | null | undefined;
}

export interface IndicatorSeedDiffEntry {
  indicatorId: string;
  code: string;
  action: 'create' | 'update' | 'unchanged' | 'conflict';
  proposed: IndicatorComparablePayload;
  diffs: IndicatorFieldDiff[];
  conflictReason: string | null;
}

export interface IndicatorSeedPlan {
  checkedAtIso: string;
  authorizedByUid: string;
  existingDocCount: number;
  toCreate: IndicatorSeedDiffEntry[];
  toUpdate: IndicatorSeedDiffEntry[];
  unchanged: IndicatorSeedDiffEntry[];
  conflicts: IndicatorSeedDiffEntry[];
  entries: IndicatorSeedDiffEntry[];
}

export interface IndicatorSeedExecutionResult {
  executed: boolean;
  createdCount: number;
  updatedCount: number;
  skippedUnchangedCount: number;
  skippedUpdateCount: number;
  conflictCount: number;
  message: string;
}

const MUTABLE_COMPARABLE_FIELDS: ReadonlyArray<
  Exclude<keyof IndicatorComparablePayload, 'id' | 'code'>
> = [
  'name',
  'pillar',
  'agency',
  'cadence',
  'unitLabel',
  'typicalReleaseEt',
  'indicatorRole',
  'releaseContext',
  'summary',
];

function isNonEmptyStringWithin(value: unknown, maxLength: number): boolean {
  return (
    typeof value === 'string' &&
    value.length >= 1 &&
    value.length <= maxLength
  );
}

export function toComparableIndicatorPayload(
  definition: UsdIndicatorDefinition,
): IndicatorComparablePayload {
  const payload: IndicatorComparablePayload = {
    id: definition.id,
    code: definition.code,
    name: definition.name,
    pillar: definition.pillar,
    agency: definition.agency,
    cadence: definition.cadence,
    unitLabel: definition.unitLabel,
    typicalReleaseEt: definition.typicalReleaseEt,
    indicatorRole: definition.indicatorRole,
    summary: definition.summary,
  };

  if (definition.releaseContext !== undefined) {
    payload.releaseContext = definition.releaseContext;
  }

  return payload;
}

export function validateIndicatorForFirestoreRules(
  definition: UsdIndicatorDefinition,
): IndicatorSchemaValidationIssue[] {
  const issues: IndicatorSchemaValidationIssue[] = [];
  const candidate = toComparableIndicatorPayload(definition);

  if (!VALID_DOC_ID_PATTERN.test(candidate.id)) {
    issues.push({
      indicatorId: definition.id,
      field: 'id',
      reason: 'Document ID must match ^[a-zA-Z0-9_-]{1,128}$',
    });
  }
  if (!isNonEmptyStringWithin(candidate.code, 32)) {
    issues.push({
      indicatorId: definition.id,
      field: 'code',
      reason: 'code must be a non-empty string <= 32 chars',
    });
  }
  if (!isNonEmptyStringWithin(candidate.name, 200)) {
    issues.push({
      indicatorId: definition.id,
      field: 'name',
      reason: 'name must be a non-empty string <= 200 chars',
    });
  }
  if (!ALLOWED_PILLARS.has(candidate.pillar)) {
    issues.push({
      indicatorId: definition.id,
      field: 'pillar',
      reason: 'pillar is not in firestore.rules allowed list',
    });
  }
  if (!isNonEmptyStringWithin(candidate.agency, 120)) {
    issues.push({
      indicatorId: definition.id,
      field: 'agency',
      reason: 'agency must be a non-empty string <= 120 chars',
    });
  }
  if (!ALLOWED_CADENCES.has(candidate.cadence)) {
    issues.push({
      indicatorId: definition.id,
      field: 'cadence',
      reason: 'cadence is not in firestore.rules allowed list',
    });
  }
  if (!isNonEmptyStringWithin(candidate.unitLabel, 100)) {
    issues.push({
      indicatorId: definition.id,
      field: 'unitLabel',
      reason: 'unitLabel must be a non-empty string <= 100 chars',
    });
  }
  if (!isNonEmptyStringWithin(candidate.typicalReleaseEt, 120)) {
    issues.push({
      indicatorId: definition.id,
      field: 'typicalReleaseEt',
      reason: 'typicalReleaseEt must be a non-empty string <= 120 chars',
    });
  }
  if (!ALLOWED_ROLES.has(candidate.indicatorRole)) {
    issues.push({
      indicatorId: definition.id,
      field: 'indicatorRole',
      reason: 'indicatorRole is not in firestore.rules allowed list',
    });
  }
  if (
    candidate.releaseContext !== undefined &&
    candidate.releaseContext !== null &&
    (typeof candidate.releaseContext !== 'string' ||
      candidate.releaseContext.length > 160)
  ) {
    issues.push({
      indicatorId: definition.id,
      field: 'releaseContext',
      reason: 'releaseContext must be null or string <= 160 chars',
    });
  }
  if (!isNonEmptyStringWithin(candidate.summary, 1000)) {
    issues.push({
      indicatorId: definition.id,
      field: 'summary',
      reason: 'summary must be a non-empty string <= 1000 chars',
    });
  }

  return issues;
}

export function validateAllRegistryIndicatorsForFirestore(): RegistrySchemaCheckSummary {
  const issues: IndicatorSchemaValidationIssue[] = [];
  const seenIds = new Set<string>();
  const seenCodes = new Set<string>();
  let validCount = 0;

  for (const definition of USD_INDICATOR_REGISTRY) {
    const entryIssues = validateIndicatorForFirestoreRules(definition);

    if (seenIds.has(definition.id)) {
      entryIssues.push({
        indicatorId: definition.id,
        field: 'id',
        reason: 'Duplicate indicator id in USD_INDICATOR_REGISTRY',
      });
    }
    seenIds.add(definition.id);

    if (seenCodes.has(definition.code)) {
      entryIssues.push({
        indicatorId: definition.id,
        field: 'code',
        reason: 'Duplicate indicator code in USD_INDICATOR_REGISTRY',
      });
    }
    seenCodes.add(definition.code);

    if (entryIssues.length === 0) {
      validCount += 1;
    } else {
      issues.push(...entryIssues);
    }
  }

  return {
    totalChecked: USD_INDICATOR_REGISTRY.length,
    validCount,
    isValid: issues.length === 0 && validCount === USD_INDICATOR_REGISTRY.length,
    issues,
  };
}

/**
 * Verifies client config, signed-in verified email claim, and live Admin status
 * via `/admins/{uid}` before any dry-run diff or write execution.
 */
export async function verifyAdminSeedAuthorization(): Promise<AdminSeedAuthorizationResult> {
  if (!firebaseConfigStatus.isConfigured) {
    return {
      authorized: false,
      reason: 'unconfigured',
      message: 'Firebase client configuration is incomplete.',
    };
  }

  const services = getFirebaseServices();
  if (!services) {
    return {
      authorized: false,
      reason: 'unconfigured',
      message: 'Firebase services are not initialized.',
    };
  }

  const currentUser = services.auth.currentUser;
  if (!currentUser) {
    return {
      authorized: false,
      reason: 'unauthenticated',
      message: 'Sign in with an Admin Google account before running indicator seeding.',
    };
  }

  let claimsVerified = false;
  try {
    const tokenResult = await currentUser.getIdTokenResult();
    claimsVerified =
      Boolean(currentUser.emailVerified) &&
      tokenResult.claims.email_verified === true;
  } catch {
    claimsVerified = false;
  }

  if (!claimsVerified) {
    return {
      authorized: false,
      reason: 'unverified_email',
      message: 'Email verification is required in Firebase ID token claims before Admin writes.',
    };
  }

  const adminCheck = await readCurrentUserAdminMarker(currentUser.uid);
  if (adminCheck.status === 'admin') {
    return {
      authorized: true,
      uid: currentUser.uid,
      email: currentUser.email ?? null,
    };
  }

  if (adminCheck.status === 'missing') {
    return {
      authorized: false,
      reason: 'not_admin',
      message: 'Only recognized Admin accounts (/admins/{uid}) can seed /indicators.',
    };
  }

  if (adminCheck.status === 'permission_denied') {
    return {
      authorized: false,
      reason: 'permission_denied',
      message: adminCheck.message,
    };
  }

  return {
    authorized: false,
    reason: 'error',
    message: adminCheck.message,
  };
}

/**
 * Builds an update payload containing ONLY allowed mutable fields + serverTimestamp().
 * Immutable fields (`id`, `code`) are intentionally excluded so batch.update()
 * can never alter protected identifiers.
 */
export function toIndicatorUpdatePayload(
  proposed: IndicatorComparablePayload,
  includeNullReleaseContext = false,
): FirestoreIndicatorUpdatePayload {
  const payload: FirestoreIndicatorUpdatePayload = {
    name: proposed.name,
    pillar: proposed.pillar,
    agency: proposed.agency,
    cadence: proposed.cadence,
    unitLabel: proposed.unitLabel,
    typicalReleaseEt: proposed.typicalReleaseEt,
    indicatorRole: proposed.indicatorRole,
    summary: proposed.summary,
    updatedAt: serverTimestamp(),
  };

  if (proposed.releaseContext !== undefined) {
    payload.releaseContext = proposed.releaseContext;
  } else if (includeNullReleaseContext) {
    payload.releaseContext = null;
  }

  return payload;
}

export function compareIndicatorWithExisting(
  proposed: IndicatorComparablePayload,
  existing: Partial<FirestoreIndicatorDoc> | undefined,
  existingDocId?: string,
): IndicatorSeedDiffEntry {
  if (!existing) {
    return {
      indicatorId: proposed.id,
      code: proposed.code,
      action: 'create',
      proposed,
      diffs: [],
      conflictReason: null,
    };
  }

  if (existingDocId !== undefined && existingDocId !== proposed.id) {
    return {
      indicatorId: proposed.id,
      code: proposed.code,
      action: 'conflict',
      proposed,
      diffs: [
        {
          field: 'id',
          existingValue: existingDocId,
          proposedValue: proposed.id,
        },
      ],
      conflictReason:
        'Firestore document ID does not match immutable proposed.id.',
    };
  }

  if (existing.id !== proposed.id) {
    return {
      indicatorId: proposed.id,
      code: proposed.code,
      action: 'conflict',
      proposed,
      diffs: [
        {
          field: 'id',
          existingValue: existing.id ?? null,
          proposedValue: proposed.id,
        },
      ],
      conflictReason:
        'firestore.rules forbids changing existing().id during /indicators update.',
    };
  }

  if (existing.code !== proposed.code) {
    return {
      indicatorId: proposed.id,
      code: proposed.code,
      action: 'conflict',
      proposed,
      diffs: [
        {
          field: 'code',
          existingValue: existing.code ?? null,
          proposedValue: proposed.code,
        },
      ],
      conflictReason:
        'firestore.rules forbids changing existing().code during /indicators update.',
    };
  }

  const unexpectedKeys = Object.keys(existing).filter(
    (key) => !ALLOWED_SCHEMA_FIELD_SET.has(key),
  );
  if (unexpectedKeys.length > 0) {
    return {
      indicatorId: proposed.id,
      code: proposed.code,
      action: 'conflict',
      proposed,
      diffs: [],
      conflictReason: `Existing /indicators document contains unsupported fields rejected by isValidIndicator(incoming()).hasOnly(...): ${unexpectedKeys.join(', ')}`,
    };
  }

  const diffs: IndicatorFieldDiff[] = [];
  for (const field of MUTABLE_COMPARABLE_FIELDS) {
    const existingVal = existing[field] ?? null;
    const proposedVal = proposed[field] ?? null;
    if (existingVal !== proposedVal) {
      diffs.push({
        field,
        existingValue: existingVal,
        proposedValue: proposedVal,
      });
    }
  }

  return {
    indicatorId: proposed.id,
    code: proposed.code,
    action: diffs.length > 0 ? 'update' : 'unchanged',
    proposed,
    diffs,
    conflictReason: null,
  };
}

/**
 * Read-only dry-run planner: reads existing `/indicators` docs from server,
 * compares all 22 registry entries field-by-field, and reports exact diffs
 * without writing anything to Firestore.
 */
export async function planIndicatorSeedDiffs(): Promise<
  | { status: 'ready'; plan: IndicatorSeedPlan }
  | { status: 'denied'; auth: Exclude<AdminSeedAuthorizationResult, { authorized: true }> }
  | { status: 'invalid_schema'; summary: RegistrySchemaCheckSummary }
> {
  const schemaCheck = validateAllRegistryIndicatorsForFirestore();
  if (!schemaCheck.isValid) {
    return { status: 'invalid_schema', summary: schemaCheck };
  }

  const authCheck = await verifyAdminSeedAuthorization();
  if (!authCheck.authorized) {
    return { status: 'denied', auth: authCheck };
  }

  const services = getFirebaseServices();
  if (!services) {
    return {
      status: 'denied',
      auth: {
        authorized: false,
        reason: 'unconfigured',
        message: 'Firebase services are unavailable.',
      },
    };
  }

  const existingSnapshot = await getDocsFromServer(
    collection(services.db, 'indicators'),
  );
  const existingById = new Map<string, Partial<FirestoreIndicatorDoc>>();
  for (const docSnap of existingSnapshot.docs) {
    existingById.set(
      docSnap.id,
      docSnap.data() as Partial<FirestoreIndicatorDoc>,
    );
  }

  const entries: IndicatorSeedDiffEntry[] = USD_INDICATOR_REGISTRY.map((def) => {
    const proposed = toComparableIndicatorPayload(def);
    const existing = existingById.get(def.id);
    return compareIndicatorWithExisting(
      proposed,
      existing,
      existing ? def.id : undefined,
    );
  });

  return {
    status: 'ready',
    plan: {
      checkedAtIso: new Date().toISOString(),
      authorizedByUid: authCheck.uid,
      existingDocCount: existingSnapshot.size,
      toCreate: entries.filter((entry) => entry.action === 'create'),
      toUpdate: entries.filter((entry) => entry.action === 'update'),
      unchanged: entries.filter((entry) => entry.action === 'unchanged'),
      conflicts: entries.filter((entry) => entry.action === 'conflict'),
      entries,
    },
  };
}

export interface ExecuteSeedOptions {
  /** Must be explicitly true to commit any Firestore writes */
  confirmWrite: boolean;
  /** Updates to differing existing docs only proceed when explicitly approved */
  applyUpdates?: boolean;
}

function validatePlanImmutability(
  creates: IndicatorSeedDiffEntry[],
  updates: IndicatorSeedDiffEntry[],
): string | null {
  const registryById = new Map(
    USD_INDICATOR_REGISTRY.map((definition) => [definition.id, definition]),
  );

  for (const entry of creates) {
    const canonical = registryById.get(entry.indicatorId);
    if (!canonical) {
      return `Aborted: create entry ${entry.indicatorId} is not in USD_INDICATOR_REGISTRY.`;
    }
    if (
      entry.indicatorId !== entry.proposed.id ||
      entry.proposed.id !== canonical.id ||
      entry.proposed.code !== canonical.code ||
      entry.code !== canonical.code
    ) {
      return `Aborted: create entry ${entry.indicatorId} violated canonical id/code immutability.`;
    }
  }

  for (const entry of updates) {
    if (entry.action !== 'update') {
      return `Aborted: invalid update entry action for ${entry.indicatorId}.`;
    }
    const canonical = registryById.get(entry.indicatorId);
    if (!canonical) {
      return `Aborted: update entry ${entry.indicatorId} is not in USD_INDICATOR_REGISTRY.`;
    }
    if (
      entry.indicatorId !== entry.proposed.id ||
      entry.proposed.id !== canonical.id ||
      entry.proposed.code !== canonical.code ||
      entry.code !== canonical.code
    ) {
      return `Aborted: update entry ${entry.indicatorId} attempted to alter immutable id or code.`;
    }
    if (entry.diffs.some((diff) => diff.field === 'id' || diff.field === 'code')) {
      return `Aborted: update entry ${entry.indicatorId} contains immutable field diff.`;
    }
  }

  return null;
}

/**
 * Applies a previously inspected IndicatorSeedPlan.
 * Never overwrites existing docs unless `applyUpdates: true` is explicitly passed,
 * never modifies unchanged docs, never writes immutable fields (`id`, `code`) on update,
 * and re-verifies Admin authorization first.
 */
export async function executeIndicatorSeedPlan(
  plan: IndicatorSeedPlan,
  options: ExecuteSeedOptions,
): Promise<IndicatorSeedExecutionResult> {
  if (!options.confirmWrite) {
    return {
      executed: false,
      createdCount: 0,
      updatedCount: 0,
      skippedUnchangedCount: plan.unchanged.length,
      skippedUpdateCount: plan.toUpdate.length,
      conflictCount: plan.conflicts.length,
      message: 'Dry-run only: confirmWrite must be true to write to Firestore.',
    };
  }

  if (plan.conflicts.length > 0) {
    return {
      executed: false,
      createdCount: 0,
      updatedCount: 0,
      skippedUnchangedCount: plan.unchanged.length,
      skippedUpdateCount: plan.toUpdate.length,
      conflictCount: plan.conflicts.length,
      message: 'Aborted: resolve indicator code/id conflicts before writing.',
    };
  }

  const schemaCheck = validateAllRegistryIndicatorsForFirestore();
  if (!schemaCheck.isValid) {
    return {
      executed: false,
      createdCount: 0,
      updatedCount: 0,
      skippedUnchangedCount: plan.unchanged.length,
      skippedUpdateCount: plan.toUpdate.length,
      conflictCount: plan.conflicts.length,
      message: 'Aborted: schema validation against firestore.rules failed.',
    };
  }

  const applyUpdates = Boolean(options.applyUpdates);
  const creates = plan.toCreate;
  const updates = applyUpdates ? plan.toUpdate : [];

  const immutabilityError = validatePlanImmutability(creates, updates);
  if (immutabilityError) {
    return {
      executed: false,
      createdCount: 0,
      updatedCount: 0,
      skippedUnchangedCount: plan.unchanged.length,
      skippedUpdateCount: plan.toUpdate.length,
      conflictCount: plan.conflicts.length,
      message: immutabilityError,
    };
  }

  const authCheck = await verifyAdminSeedAuthorization();
  if (!authCheck.authorized) {
    return {
      executed: false,
      createdCount: 0,
      updatedCount: 0,
      skippedUnchangedCount: plan.unchanged.length,
      skippedUpdateCount: plan.toUpdate.length,
      conflictCount: plan.conflicts.length,
      message: `Aborted: ${authCheck.message}`,
    };
  }

  if (plan.authorizedByUid !== authCheck.uid) {
    return {
      executed: false,
      createdCount: 0,
      updatedCount: 0,
      skippedUnchangedCount: plan.unchanged.length,
      skippedUpdateCount: plan.toUpdate.length,
      conflictCount: plan.conflicts.length,
      message: 'Aborted: seed plan was generated for a different authenticated user.',
    };
  }

  const services = getFirebaseServices();
  if (!services) {
    return {
      executed: false,
      createdCount: 0,
      updatedCount: 0,
      skippedUnchangedCount: plan.unchanged.length,
      skippedUpdateCount: plan.toUpdate.length,
      conflictCount: plan.conflicts.length,
      message: 'Aborted: Firebase client services unavailable.',
    };
  }

  if (creates.length === 0 && updates.length === 0) {
    return {
      executed: false,
      createdCount: 0,
      updatedCount: 0,
      skippedUnchangedCount: plan.unchanged.length,
      skippedUpdateCount: plan.toUpdate.length,
      conflictCount: 0,
      message:
        plan.toUpdate.length > 0 && !applyUpdates
          ? 'No creates needed; existing differences skipped because applyUpdates is false.'
          : 'All 22 indicator documents are already up to date.',
    };
  }

  const batch = writeBatch(services.db);

  for (const entry of creates) {
    const docRef = doc(services.db, 'indicators', entry.indicatorId);
    const payload: FirestoreIndicatorWritePayload = {
      ...entry.proposed,
      updatedAt: serverTimestamp(),
    };
    batch.set(docRef, payload);
  }

  for (const entry of updates) {
    const docRef = doc(services.db, 'indicators', entry.indicatorId);
    const clearsReleaseContext = entry.diffs.some(
      (diff) =>
        diff.field === 'releaseContext' &&
        (diff.proposedValue === null || diff.proposedValue === undefined),
    );
    const updatePayload = toIndicatorUpdatePayload(
      entry.proposed,
      clearsReleaseContext,
    );
    batch.update(docRef, updatePayload);
  }

  await batch.commit();

  return {
    executed: true,
    createdCount: creates.length,
    updatedCount: updates.length,
    skippedUnchangedCount: plan.unchanged.length,
    skippedUpdateCount: applyUpdates ? 0 : plan.toUpdate.length,
    conflictCount: 0,
    message: `Committed ${creates.length} create(s) and ${updates.length} update(s) to /indicators.`,
  };
}
