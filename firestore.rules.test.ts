import fs from 'node:fs';
import path from 'node:path';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const PROJECT_ID = 'demo-ophicialfx-stage2-rules-test';
const ADMIN_UID = 'admin_uid_001';
const USER_A_UID = 'researcher_a_001';
const USER_B_UID = 'researcher_b_002';
const INDICATOR_ID = 'usd-nfp';
const INDICATOR_CPI_ID = 'usd-cpi-core';
const RELEASE_ID = 'usd-nfp__2026-11';
const RELEASE_MISSING_ACTUAL_ID = 'usd-nfp__2026-12';
const RELEASE_FUTURE_ID = 'usd-nfp__2099-01';
const RELEASE_PAST_SCHEDULED_ID = 'usd-nfp__2026-10';
const RELEASE_FUTURE_CPI_ID = 'usd-cpi-core__2099-01';
const SHARED_SNAPSHOT_ID = 'usd-nfp__2026-11__DXY';
const SHARED_SNAPSHOT_PARTIAL_ID = 'usd-nfp__2026-11__EURUSD';
const PERSONAL_SNAPSHOT_A_ID = 'researcher_a_001__usd-nfp__2026-11__USDJPY';

let testEnv: RulesTestEnvironment;

function verifiedAuth(uid: string, email: string) {
  return testEnv.authenticatedContext(uid, {
    email,
    email_verified: true,
  });
}

function unverifiedAuth(uid: string, email: string) {
  return testEnv.authenticatedContext(uid, {
    email,
    email_verified: false,
  });
}

async function seedBaseFixtures() {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    const fixedPast = Timestamp.fromDate(new Date('2026-11-01T12:00:00Z'));
    const releaseUtc = Timestamp.fromDate(new Date('2026-11-06T13:30:00Z'));

    // Simulates manual Firebase Console first-admin bootstrap
    await setDoc(doc(db, 'admins', ADMIN_UID), {
      role: 'admin',
      bootstrappedAt: fixedPast,
    });

    await setDoc(doc(db, 'indicators', INDICATOR_ID), {
      id: INDICATOR_ID,
      code: 'NFP',
      name: 'Non-Farm Payrolls (Headline Total Payroll Change)',
      pillar: 'Labor Market',
      agency: 'Bureau of Labor Statistics (BLS)',
      cadence: 'Monthly',
      unitLabel: 'Thousands of Jobs (MoM)',
      typicalReleaseEt: 'First Friday, 08:30 ET',
      indicatorRole: 'Direct Release',
      releaseContext: 'Employment Situation (NFP) Component — Establishment Survey',
      summary: 'Measures net monthly change in U.S. non-farm payroll employment.',
      updatedAt: fixedPast,
    });

    await setDoc(doc(db, 'economic_releases', RELEASE_ID), {
      id: RELEASE_ID,
      indicatorId: INDICATOR_ID,
      indicatorCode: 'NFP',
      referencePeriod: '2026-11',
      scheduledReleaseUtc: releaseUtc,
      sourcePublishedUtc: releaseUtc,
      collectedUtc: releaseUtc,
      actualValue: 215,
      revisedFromValue: null,
      revisionNumber: 0,
      latestRevisionId: null,
      unitLabel: 'Thousands of Jobs (MoM)',
      releaseStatus: 'released',
      sourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
      createdAt: fixedPast,
      updatedAt: fixedPast,
    });

    await setDoc(doc(db, 'indicators', INDICATOR_CPI_ID), {
      id: INDICATOR_CPI_ID,
      code: 'CPI-CORE',
      name: 'Consumer Price Index — Core (Ex Food & Energy)',
      pillar: 'Inflation & Prices',
      agency: 'Bureau of Labor Statistics (BLS)',
      cadence: 'Monthly',
      unitLabel: 'Index / % Change (MoM, YoY)',
      typicalReleaseEt: 'Mid-Month, 08:30 ET',
      indicatorRole: 'Direct Release',
      releaseContext: 'CPI Inflation Release — Core Underlying Trend',
      summary: 'Tracks underlying consumer inflation excluding food and energy.',
      updatedAt: fixedPast,
    });

    await setDoc(doc(db, 'economic_releases', RELEASE_MISSING_ACTUAL_ID), {
      id: RELEASE_MISSING_ACTUAL_ID,
      indicatorId: INDICATOR_ID,
      indicatorCode: 'NFP',
      referencePeriod: '2026-12',
      scheduledReleaseUtc: Timestamp.fromDate(new Date('2026-12-04T13:30:00Z')),
      sourcePublishedUtc: null,
      collectedUtc: null,
      actualValue: null,
      revisedFromValue: null,
      revisionNumber: 0,
      latestRevisionId: null,
      unitLabel: 'Thousands of Jobs (MoM)',
      releaseStatus: 'scheduled',
      sourceUrl: null,
      createdAt: fixedPast,
      updatedAt: fixedPast,
    });

    await setDoc(doc(db, 'economic_releases', RELEASE_FUTURE_ID), {
      id: RELEASE_FUTURE_ID,
      indicatorId: INDICATOR_ID,
      indicatorCode: 'NFP',
      referencePeriod: '2099-01',
      scheduledReleaseUtc: Timestamp.fromMillis(Date.now() + 86_400_000),
      sourcePublishedUtc: null,
      collectedUtc: null,
      actualValue: null,
      revisedFromValue: null,
      revisionNumber: 0,
      latestRevisionId: null,
      unitLabel: 'Thousands of Jobs (MoM)',
      releaseStatus: 'scheduled',
      sourceUrl: null,
      createdAt: fixedPast,
      updatedAt: fixedPast,
    });

    await setDoc(doc(db, 'economic_releases', RELEASE_PAST_SCHEDULED_ID), {
      id: RELEASE_PAST_SCHEDULED_ID,
      indicatorId: INDICATOR_ID,
      indicatorCode: 'NFP',
      referencePeriod: '2026-10',
      scheduledReleaseUtc: Timestamp.fromMillis(Date.now() - 60_000),
      sourcePublishedUtc: null,
      collectedUtc: null,
      actualValue: null,
      revisedFromValue: null,
      revisionNumber: 0,
      latestRevisionId: null,
      unitLabel: 'Thousands of Jobs (MoM)',
      releaseStatus: 'scheduled',
      sourceUrl: null,
      createdAt: fixedPast,
      updatedAt: fixedPast,
    });

    await setDoc(doc(db, 'economic_releases', RELEASE_FUTURE_CPI_ID), {
      id: RELEASE_FUTURE_CPI_ID,
      indicatorId: INDICATOR_CPI_ID,
      indicatorCode: 'CPI-CORE',
      referencePeriod: '2099-01',
      scheduledReleaseUtc: Timestamp.fromMillis(Date.now() + 86_400_000),
      sourcePublishedUtc: null,
      collectedUtc: null,
      actualValue: null,
      revisedFromValue: null,
      revisionNumber: 0,
      latestRevisionId: null,
      unitLabel: 'Index / % Change (MoM, YoY)',
      releaseStatus: 'scheduled',
      sourceUrl: null,
      createdAt: fixedPast,
      updatedAt: fixedPast,
    });

    await setDoc(doc(db, 'shared_market_snapshots', SHARED_SNAPSHOT_ID), {
      id: SHARED_SNAPSHOT_ID,
      ownerUid: null,
      releaseId: RELEASE_ID,
      indicatorId: INDICATOR_ID,
      pairSymbol: 'DXY',
      verificationStatus: 'admin_verified',
      sourceName: 'Verified Reference Feed',
      sourceUrl: 'https://example.org/dxy-2026-11-06',
      releaseTimestampUtc: releaseUtc,
      collectedUtc: releaseUtc,
      priceAtRelease: 104.25,
      priceAt15m: 104.62,
      priceAt30m: 104.7,
      priceAt1h: 104.58,
      priceAt4h: 104.81,
      createdAt: fixedPast,
      updatedAt: fixedPast,
    });

    await setDoc(doc(db, 'shared_market_snapshots', SHARED_SNAPSHOT_PARTIAL_ID), {
      id: SHARED_SNAPSHOT_PARTIAL_ID,
      ownerUid: null,
      releaseId: RELEASE_ID,
      indicatorId: INDICATOR_ID,
      pairSymbol: 'EURUSD',
      verificationStatus: 'admin_verified',
      sourceName: 'Verified Reference Feed',
      sourceUrl: 'https://example.org/eurusd-2026-11-06',
      releaseTimestampUtc: releaseUtc,
      collectedUtc: releaseUtc,
      priceAtRelease: 1.0785,
      priceAt15m: null,
      priceAt30m: null,
      priceAt1h: null,
      priceAt4h: null,
      createdAt: fixedPast,
      updatedAt: fixedPast,
    });

    await setDoc(doc(db, 'personal_market_snapshots', PERSONAL_SNAPSHOT_A_ID), {
      id: PERSONAL_SNAPSHOT_A_ID,
      ownerUid: USER_A_UID,
      releaseId: RELEASE_ID,
      indicatorId: INDICATOR_ID,
      pairSymbol: 'USDJPY',
      verificationStatus: 'personal_unverified',
      sourceName: 'Researcher Manual Log',
      sourceUrl: 'https://example.org/usdjpy-log',
      releaseTimestampUtc: releaseUtc,
      collectedUtc: releaseUtc,
      priceAtRelease: 152.4,
      priceAt15m: 153.1,
      priceAt30m: null,
      priceAt1h: null,
      priceAt4h: null,
      createdAt: fixedPast,
      updatedAt: fixedPast,
    });
  });
}

function parseFirestoreEmulatorHost(rawHost = process.env.FIRESTORE_EMULATOR_HOST): {
  host: string;
  port: number;
} {
  const fallback = { host: '127.0.0.1', port: 8088 };
  if (!rawHost) return fallback;
  const trimmed = rawHost.trim();
  const lastColon = trimmed.lastIndexOf(':');
  if (lastColon <= 0) return fallback;
  const host = trimmed.slice(0, lastColon).replace(/^\[|\]$/g, '');
  const port = Number.parseInt(trimmed.slice(lastColon + 1), 10);
  if (!host || !Number.isFinite(port) || port <= 0) return fallback;
  return { host, port };
}

describe('OPHICIALFX Stage 2 Firestore Security Rules', () => {
  beforeAll(async () => {
    const rules = fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf8');
    const emulator = parseFirestoreEmulatorHost();
    testEnv = await initializeTestEnvironment({
      projectId: PROJECT_ID,
      firestore: {
        rules,
        host: emulator.host,
        port: emulator.port,
      },
    });
  });

  beforeEach(async () => {
    await testEnv.clearFirestore();
    await seedBaseFixtures();
  });

  afterAll(async () => {
    await testEnv.cleanup();
  });

  describe('1. Admin Security & Access Control', () => {
    it('blocks ordinary users and admins from creating, updating, listing, or deleting /admins', async () => {
      const userDb = verifiedAuth(USER_A_UID, 'usera@example.com').firestore();
      const adminDb = verifiedAuth(ADMIN_UID, 'admin@example.com').firestore();

      await assertFails(setDoc(doc(userDb, 'admins', USER_A_UID), { role: 'admin' }));
      await assertFails(setDoc(doc(adminDb, 'admins', USER_A_UID), { role: 'admin' }));
      await assertFails(updateDoc(doc(adminDb, 'admins', ADMIN_UID), { role: 'superadmin' }));
      await assertFails(deleteDoc(doc(adminDb, 'admins', ADMIN_UID)));
      await assertFails(getDocs(collection(adminDb, 'admins')));
      await assertSucceeds(getDoc(doc(adminDb, 'admins', ADMIN_UID)));
      await assertFails(getDoc(doc(userDb, 'admins', ADMIN_UID)));
    });

    it('blocks ordinary users and unverified users from writing shared indicators and official releases', async () => {
      const userDb = verifiedAuth(USER_A_UID, 'usera@example.com').firestore();
      const unverifiedAdminDb = unverifiedAuth(ADMIN_UID, 'admin@example.com').firestore();

      await assertFails(
        setDoc(doc(userDb, 'indicators', 'usd-fake'), {
          id: 'usd-fake',
          code: 'FAKE',
          name: 'Fake Indicator',
          pillar: 'Labor Market',
          agency: 'Bureau of Labor Statistics (BLS)',
          cadence: 'Monthly',
          unitLabel: '%',
          typicalReleaseEt: '08:30 ET',
          indicatorRole: 'Direct Release',
          summary: 'Unauthorized indicator write.',
          updatedAt: serverTimestamp(),
        }),
      );

      await assertFails(
        updateDoc(doc(userDb, 'economic_releases', RELEASE_ID), {
          actualValue: 999,
          updatedAt: serverTimestamp(),
        }),
      );

      await assertFails(
        updateDoc(doc(unverifiedAdminDb, 'economic_releases', RELEASE_ID), {
          actualValue: 999,
          updatedAt: serverTimestamp(),
        }),
      );
    });
  });

  describe('2. Locked Forecast Immutability & Status Transitions', () => {
    const draftId = `${USER_A_UID}__${INDICATOR_ID}__2099-01`;

    const buildDraftPayload = (overrides: Record<string, unknown> = {}) => ({
      id: draftId,
      ownerUid: USER_A_UID,
      indicatorId: INDICATOR_ID,
      releaseId: RELEASE_FUTURE_ID,
      referencePeriod: '2099-01',
      forecastValue: 205,
      forecastRangeLow: 185,
      forecastRangeHigh: 225,
      economicBias: 'above_consensus',
      usdDirectionPrediction: 'bullish',
      usdPairScope: 'DXY',
      confidenceNote: 'Claims and ISM employment support upside.',
      lockState: 'draft',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      lockedAt: null,
      ...overrides,
    });

    it('allows draft creation/editing, one-way locking, and blocks all edits/deletes once locked', async () => {
      const userADb = verifiedAuth(USER_A_UID, 'usera@example.com').firestore();
      const userBDb = verifiedAuth(USER_B_UID, 'userb@example.com').firestore();
      const forecastRef = doc(userADb, 'pre_release_forecasts', draftId);

      await assertSucceeds(setDoc(forecastRef, buildDraftPayload()));

      await assertSucceeds(
        updateDoc(forecastRef, {
          forecastValue: 210,
          updatedAt: serverTimestamp(),
        }),
      );

      // Cannot alter forecastValue and lock in the same update
      await assertFails(
        updateDoc(forecastRef, {
          forecastValue: 220,
          lockState: 'locked',
          lockedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );

      // Explicit one-way lock transition succeeds
      await assertSucceeds(
        updateDoc(forecastRef, {
          lockState: 'locked',
          lockedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );

      // Locked forecast cannot be edited, unlocked, or deleted
      await assertFails(
        updateDoc(forecastRef, {
          forecastValue: 250,
          updatedAt: serverTimestamp(),
        }),
      );
      await assertFails(
        updateDoc(forecastRef, {
          usdDirectionPrediction: 'bearish',
          updatedAt: serverTimestamp(),
        }),
      );
      await assertFails(
        updateDoc(forecastRef, {
          lockState: 'draft',
          lockedAt: null,
          updatedAt: serverTimestamp(),
        }),
      );
      await assertFails(deleteDoc(forecastRef));

      // Cross-user isolation
      await assertFails(getDoc(doc(userBDb, 'pre_release_forecasts', draftId)));
      await assertFails(getDocs(collection(userBDb, 'pre_release_forecasts')));
      await assertSucceeds(
        getDocs(
          query(
            collection(userADb, 'pre_release_forecasts'),
            where('ownerUid', '==', USER_A_UID),
          ),
        ),
      );
    });

    it('rejects shadow fields and forged timestamps on forecast creation', async () => {
      const userADb = verifiedAuth(USER_A_UID, 'usera@example.com').firestore();

      await assertFails(
        setDoc(
          doc(userADb, 'pre_release_forecasts', draftId),
          buildDraftPayload({ isVerified: true }),
        ),
      );

      await assertFails(
        setDoc(
          doc(userADb, 'pre_release_forecasts', draftId),
          buildDraftPayload({
            createdAt: Timestamp.fromDate(new Date('2026-01-01T00:00:00Z')),
          }),
        ),
      );
    });

    it('allows direct pre-release locked creation and one-time draft release linking before scheduledReleaseUtc', async () => {
      const userADb = verifiedAuth(USER_A_UID, 'usera@example.com').firestore();
      const directLockedId = `${USER_A_UID}__${INDICATOR_ID}__2099-01-direct`;
      const directLockedRef = doc(userADb, 'pre_release_forecasts', directLockedId);

      await assertSucceeds(
        setDoc(
          directLockedRef,
          buildDraftPayload({
            id: directLockedId,
            lockState: 'locked',
            lockedAt: serverTimestamp(),
          }),
        ),
      );

      // Directly created locked forecast cannot be edited or deleted
      await assertFails(
        updateDoc(directLockedRef, {
          forecastValue: 260,
          updatedAt: serverTimestamp(),
        }),
      );
      await assertFails(deleteDoc(directLockedRef));

      // Draft started with releaseId == null can link a valid scheduled release once, then lock before release
      const unlinkedDraftId = `${USER_A_UID}__${INDICATOR_ID}__2099-01-linked`;
      const unlinkedDraftRef = doc(userADb, 'pre_release_forecasts', unlinkedDraftId);

      await assertSucceeds(
        setDoc(
          unlinkedDraftRef,
          buildDraftPayload({
            id: unlinkedDraftId,
            releaseId: null,
          }),
        ),
      );

      await assertSucceeds(
        updateDoc(unlinkedDraftRef, {
          releaseId: RELEASE_FUTURE_ID,
          updatedAt: serverTimestamp(),
        }),
      );

      await assertSucceeds(
        updateDoc(unlinkedDraftRef, {
          lockState: 'locked',
          lockedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );
    });

    it('rejects post-release locking and null or mismatched releaseId lock bypasses', async () => {
      const userADb = verifiedAuth(USER_A_UID, 'usera@example.com').firestore();

      // 1. Cannot transition draft -> locked against an already-released past release
      const pastReleasedDraftId = `${USER_A_UID}__${INDICATOR_ID}__2026-11-past`;
      const pastReleasedDraftRef = doc(userADb, 'pre_release_forecasts', pastReleasedDraftId);
      await assertSucceeds(
        setDoc(
          pastReleasedDraftRef,
          buildDraftPayload({
            id: pastReleasedDraftId,
            releaseId: RELEASE_ID,
            referencePeriod: '2026-11',
          }),
        ),
      );
      await assertFails(
        updateDoc(pastReleasedDraftRef, {
          lockState: 'locked',
          lockedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );

      // 2. Cannot transition draft -> locked when scheduledReleaseUtc is already in the past even if status is still 'scheduled'
      const pastScheduledDraftId = `${USER_A_UID}__${INDICATOR_ID}__2026-10-past`;
      const pastScheduledDraftRef = doc(userADb, 'pre_release_forecasts', pastScheduledDraftId);
      await assertSucceeds(
        setDoc(
          pastScheduledDraftRef,
          buildDraftPayload({
            id: pastScheduledDraftId,
            releaseId: RELEASE_PAST_SCHEDULED_ID,
            referencePeriod: '2026-10',
          }),
        ),
      );
      await assertFails(
        updateDoc(pastScheduledDraftRef, {
          lockState: 'locked',
          lockedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );

      // 3. Cannot directly create a locked forecast against a past scheduledReleaseUtc
      await assertFails(
        setDoc(
          doc(userADb, 'pre_release_forecasts', `${USER_A_UID}__${INDICATOR_ID}__2026-10-direct`),
          buildDraftPayload({
            id: `${USER_A_UID}__${INDICATOR_ID}__2026-10-direct`,
            releaseId: RELEASE_PAST_SCHEDULED_ID,
            referencePeriod: '2026-10',
            lockState: 'locked',
            lockedAt: serverTimestamp(),
          }),
        ),
      );

      // 4. Cannot bypass release check by locking with releaseId: null (create or update)
      await assertFails(
        setDoc(
          doc(userADb, 'pre_release_forecasts', `${USER_A_UID}__${INDICATOR_ID}__null-locked`),
          buildDraftPayload({
            id: `${USER_A_UID}__${INDICATOR_ID}__null-locked`,
            releaseId: null,
            lockState: 'locked',
            lockedAt: serverTimestamp(),
          }),
        ),
      );
      const nullDraftRef = doc(userADb, 'pre_release_forecasts', `${USER_A_UID}__${INDICATOR_ID}__null-draft`);
      await assertSucceeds(
        setDoc(
          nullDraftRef,
          buildDraftPayload({
            id: `${USER_A_UID}__${INDICATOR_ID}__null-draft`,
            releaseId: null,
          }),
        ),
      );
      await assertFails(
        updateDoc(nullDraftRef, {
          lockState: 'locked',
          lockedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );

      // 5. Cannot hijack a future release with a mismatched referencePeriod or indicatorId
      await assertFails(
        setDoc(
          doc(userADb, 'pre_release_forecasts', `${USER_A_UID}__${INDICATOR_ID}__period-mismatch`),
          buildDraftPayload({
            id: `${USER_A_UID}__${INDICATOR_ID}__period-mismatch`,
            releaseId: RELEASE_FUTURE_ID,
            referencePeriod: '2026-11',
            lockState: 'locked',
            lockedAt: serverTimestamp(),
          }),
        ),
      );
      await assertFails(
        setDoc(
          doc(userADb, 'pre_release_forecasts', `${USER_A_UID}__${INDICATOR_ID}__indicator-mismatch`),
          buildDraftPayload({
            id: `${USER_A_UID}__${INDICATOR_ID}__indicator-mismatch`,
            indicatorId: INDICATOR_ID,
            releaseId: RELEASE_FUTURE_CPI_ID,
            referencePeriod: '2099-01',
            lockState: 'locked',
            lockedAt: serverTimestamp(),
          }),
        ),
      );
    });

    it('allows verified Admins read-only access to other users locked forecasts while keeping drafts private and blocking non-admins and mutations', async () => {
      const userADb = verifiedAuth(USER_A_UID, 'usera@example.com').firestore();
      const userBDb = verifiedAuth(USER_B_UID, 'userb@example.com').firestore();
      const adminDb = verifiedAuth(ADMIN_UID, 'admin@example.com').firestore();
      const unverifiedAdminDb = unverifiedAuth(ADMIN_UID, 'admin@example.com').firestore();

      const ownerDraftId = `${USER_A_UID}__${INDICATOR_ID}__2099-01-private-draft`;
      const ownerLockedId = `${USER_A_UID}__${INDICATOR_ID}__2099-01-public-audit-locked`;
      const ownerDraftRef = doc(userADb, 'pre_release_forecasts', ownerDraftId);
      const ownerLockedRef = doc(userADb, 'pre_release_forecasts', ownerLockedId);

      await assertSucceeds(
        setDoc(
          ownerDraftRef,
          buildDraftPayload({
            id: ownerDraftId,
            lockState: 'draft',
            lockedAt: null,
          }),
        ),
      );

      await assertSucceeds(
        setDoc(
          ownerLockedRef,
          buildDraftPayload({
            id: ownerLockedId,
            lockState: 'locked',
            lockedAt: serverTimestamp(),
          }),
        ),
      );

      // 1. Forecast owner retains read/list access to both own draft and own locked forecast
      await assertSucceeds(getDoc(ownerDraftRef));
      await assertSucceeds(getDoc(ownerLockedRef));
      const ownerList = await assertSucceeds(
        getDocs(
          query(
            collection(userADb, 'pre_release_forecasts'),
            where('ownerUid', '==', USER_A_UID),
          ),
        ),
      );
      expect(ownerList.docs.map((d) => d.id).sort()).toEqual(
        [ownerDraftId, ownerLockedId].sort(),
      );

      // 2. Verified Admin can get and list locked forecasts belonging to other users
      await assertSucceeds(getDoc(doc(adminDb, 'pre_release_forecasts', ownerLockedId)));
      const adminLockedList = await assertSucceeds(
        getDocs(
          query(
            collection(adminDb, 'pre_release_forecasts'),
            where('lockState', '==', 'locked'),
          ),
        ),
      );
      expect(adminLockedList.docs.map((d) => d.id)).toEqual([ownerLockedId]);

      // 3. Draft secrecy: Admin must NOT get another user's draft or list unfiltered/draft forecasts
      await assertFails(getDoc(doc(adminDb, 'pre_release_forecasts', ownerDraftId)));
      await assertFails(getDocs(collection(adminDb, 'pre_release_forecasts')));
      await assertFails(
        getDocs(
          query(
            collection(adminDb, 'pre_release_forecasts'),
            where('lockState', '==', 'draft'),
          ),
        ),
      );

      // 4. Unverified Admin must NOT read another user's locked forecast
      await assertFails(
        getDoc(doc(unverifiedAdminDb, 'pre_release_forecasts', ownerLockedId)),
      );
      await assertFails(
        getDocs(
          query(
            collection(unverifiedAdminDb, 'pre_release_forecasts'),
            where('lockState', '==', 'locked'),
          ),
        ),
      );

      // 5. Non-admin users must NOT read another user's draft or locked forecasts
      await assertFails(getDoc(doc(userBDb, 'pre_release_forecasts', ownerDraftId)));
      await assertFails(getDoc(doc(userBDb, 'pre_release_forecasts', ownerLockedId)));
      await assertFails(
        getDocs(
          query(
            collection(userBDb, 'pre_release_forecasts'),
            where('lockState', '==', 'locked'),
          ),
        ),
      );

      // 6. Admins cannot update, unlock, or delete another user's locked or draft forecast
      await assertFails(
        updateDoc(doc(adminDb, 'pre_release_forecasts', ownerLockedId), {
          lockState: 'draft',
          lockedAt: null,
          updatedAt: serverTimestamp(),
        }),
      );
      await assertFails(
        updateDoc(doc(adminDb, 'pre_release_forecasts', ownerLockedId), {
          forecastValue: 999,
          updatedAt: serverTimestamp(),
        }),
      );
      await assertFails(
        updateDoc(doc(adminDb, 'pre_release_forecasts', ownerDraftId), {
          forecastValue: 999,
          updatedAt: serverTimestamp(),
        }),
      );
      await assertFails(deleteDoc(doc(adminDb, 'pre_release_forecasts', ownerLockedId)));
      await assertFails(deleteDoc(doc(adminDb, 'pre_release_forecasts', ownerDraftId)));
    });
  });

  describe('3. Economic Release Revisions & Audit Trail Preservation', () => {
    it('prevents changing actualValue without atomically creating an immutable revision record', async () => {
      const adminDb = verifiedAuth(ADMIN_UID, 'admin@example.com').firestore();
      const releaseRef = doc(adminDb, 'economic_releases', RELEASE_ID);
      const revId = 'rev-1';
      const revRef = doc(adminDb, 'economic_releases', RELEASE_ID, 'revisions', revId);

      // Silent overwrite without revision doc fails
      await assertFails(
        updateDoc(releaseRef, {
          actualValue: 198,
          updatedAt: serverTimestamp(),
        }),
      );

      // Updating revisionNumber without creating child revision doc fails
      await assertFails(
        updateDoc(releaseRef, {
          actualValue: 198,
          revisedFromValue: 215,
          revisionNumber: 1,
          latestRevisionId: revId,
          releaseStatus: 'revised',
          updatedAt: serverTimestamp(),
        }),
      );

      // Creating standalone revision doc without updating parent fails
      await assertFails(
        setDoc(revRef, {
          id: revId,
          releaseId: RELEASE_ID,
          indicatorId: INDICATOR_ID,
          revisionNumber: 1,
          previousValue: 215,
          newValue: 198,
          sourcePublishedUtc: Timestamp.fromDate(new Date('2026-12-04T13:30:00Z')),
          collectedUtc: serverTimestamp(),
          sourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
          revisionNote: 'Unlinked revision should fail.',
          createdAt: serverTimestamp(),
        }),
      );

      // Atomic batch updating release + creating immutable revision succeeds
      const batch = writeBatch(adminDb);
      const publishedAt = Timestamp.fromDate(new Date('2026-12-04T13:30:00Z'));
      batch.update(releaseRef, {
        actualValue: 198,
        revisedFromValue: 215,
        revisionNumber: 1,
        latestRevisionId: revId,
        releaseStatus: 'revised',
        sourcePublishedUtc: publishedAt,
        collectedUtc: serverTimestamp(),
        sourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
        updatedAt: serverTimestamp(),
      });
      batch.set(revRef, {
        id: revId,
        releaseId: RELEASE_ID,
        indicatorId: INDICATOR_ID,
        revisionNumber: 1,
        previousValue: 215,
        newValue: 198,
        sourcePublishedUtc: publishedAt,
        collectedUtc: serverTimestamp(),
        sourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
        revisionNote: 'First monthly benchmark revision.',
        createdAt: serverTimestamp(),
      });
      await assertSucceeds(batch.commit());

      // Revision record and parent release cannot be altered silently or deleted
      await assertFails(updateDoc(revRef, { newValue: 200 }));
      await assertFails(deleteDoc(revRef));
      await assertFails(deleteDoc(releaseRef));
    });

    it('enforces actualValue == null on scheduled/missing releases and supports Action 1 & Action 2 transitions', async () => {
      const adminDb = verifiedAuth(ADMIN_UID, 'admin@example.com').firestore();
      const missingReleaseRef = doc(adminDb, 'economic_releases', RELEASE_MISSING_ACTUAL_ID);

      // Cannot create a scheduled release with non-null actualValue
      await assertFails(
        setDoc(doc(adminDb, 'economic_releases', 'usd-nfp__2027-01'), {
          id: 'usd-nfp__2027-01',
          indicatorId: INDICATOR_ID,
          indicatorCode: 'NFP',
          referencePeriod: '2027-01',
          scheduledReleaseUtc: Timestamp.fromDate(new Date('2027-01-08T13:30:00Z')),
          sourcePublishedUtc: null,
          collectedUtc: null,
          actualValue: 200,
          revisedFromValue: null,
          revisionNumber: 0,
          latestRevisionId: null,
          unitLabel: 'Thousands of Jobs (MoM)',
          releaseStatus: 'scheduled',
          sourceUrl: null,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );

      // Action 2: scheduled -> missing (actualValue remains null)
      await assertSucceeds(
        updateDoc(missingReleaseRef, {
          releaseStatus: 'missing',
          collectedUtc: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );

      // Action 1: missing -> released (initial publication)
      await assertSucceeds(
        updateDoc(missingReleaseRef, {
          actualValue: 192,
          sourcePublishedUtc: Timestamp.fromDate(new Date('2026-12-04T13:30:00Z')),
          collectedUtc: serverTimestamp(),
          releaseStatus: 'released',
          sourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
          updatedAt: serverTimestamp(),
        }),
      );
    });
  });

  describe('4. Market Data & Accuracy Integrity', () => {
    const lockedForecastId = `${USER_A_UID}__${INDICATOR_ID}__2026-11-locked`;
    const lockedForecastMissingReleaseId = `${USER_A_UID}__${INDICATOR_ID}__2026-12-locked`;

    beforeEach(async () => {
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        const db = ctx.firestore();
        const fixedPast = Timestamp.fromDate(new Date('2026-11-05T12:00:00Z'));
        await setDoc(doc(db, 'pre_release_forecasts', lockedForecastId), {
          id: lockedForecastId,
          ownerUid: USER_A_UID,
          indicatorId: INDICATOR_ID,
          releaseId: RELEASE_ID,
          referencePeriod: '2026-11',
          forecastValue: 205,
          forecastRangeLow: 185,
          forecastRangeHigh: 225,
          economicBias: 'above_consensus',
          usdDirectionPrediction: 'bullish',
          usdPairScope: 'DXY',
          confidenceNote: 'Locked before Nov release.',
          lockState: 'locked',
          createdAt: fixedPast,
          updatedAt: fixedPast,
          lockedAt: fixedPast,
        });

        await setDoc(doc(db, 'pre_release_forecasts', lockedForecastMissingReleaseId), {
          id: lockedForecastMissingReleaseId,
          ownerUid: USER_A_UID,
          indicatorId: INDICATOR_ID,
          releaseId: RELEASE_MISSING_ACTUAL_ID,
          referencePeriod: '2026-12',
          forecastValue: 195,
          forecastRangeLow: 180,
          forecastRangeHigh: 210,
          economicBias: 'inline',
          usdDirectionPrediction: 'neutral',
          usdPairScope: 'DXY',
          confidenceNote: 'Locked before Dec release.',
          lockState: 'locked',
          createdAt: fixedPast,
          updatedAt: fixedPast,
          lockedAt: fixedPast,
        });
      });
    });

    it('separates shared_market_snapshots from personal_market_snapshots and blocks zero prices', async () => {
      const userADb = verifiedAuth(USER_A_UID, 'usera@example.com').firestore();
      const adminDb = verifiedAuth(ADMIN_UID, 'admin@example.com').firestore();

      await assertFails(
        setDoc(doc(userADb, 'shared_market_snapshots', 'bad-shared'), {
          id: 'bad-shared',
          ownerUid: null,
          releaseId: RELEASE_ID,
          indicatorId: INDICATOR_ID,
          pairSymbol: 'DXY',
          verificationStatus: 'admin_verified',
          sourceName: 'Unauthorized',
          sourceUrl: 'https://example.org/bad',
          releaseTimestampUtc: serverTimestamp(),
          collectedUtc: serverTimestamp(),
          priceAtRelease: 104.2,
          priceAt15m: null,
          priceAt30m: null,
          priceAt1h: null,
          priceAt4h: null,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );

      await assertFails(
        setDoc(doc(userADb, 'personal_market_snapshots', 'bad-personal-tier'), {
          id: 'bad-personal-tier',
          ownerUid: USER_A_UID,
          releaseId: RELEASE_ID,
          indicatorId: INDICATOR_ID,
          pairSymbol: 'GBPUSD',
          verificationStatus: 'admin_verified',
          sourceName: 'User Log',
          sourceUrl: 'https://example.org/gbp',
          releaseTimestampUtc: serverTimestamp(),
          collectedUtc: serverTimestamp(),
          priceAtRelease: 1.29,
          priceAt15m: null,
          priceAt30m: null,
          priceAt1h: null,
          priceAt4h: null,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );

      await assertFails(
        setDoc(doc(adminDb, 'shared_market_snapshots', 'zero-price-snap'), {
          id: 'zero-price-snap',
          ownerUid: null,
          releaseId: RELEASE_ID,
          indicatorId: INDICATOR_ID,
          pairSymbol: 'GBPUSD',
          verificationStatus: 'admin_verified',
          sourceName: 'Admin Feed',
          sourceUrl: 'https://example.org/gbp',
          releaseTimestampUtc: serverTimestamp(),
          collectedUtc: serverTimestamp(),
          priceAtRelease: 0,
          priceAt15m: null,
          priceAt30m: null,
          priceAt1h: null,
          priceAt4h: null,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );
    });

    it('enforces Stage E1-B shared and personal market snapshot creation, HTTPS URL, positive prices, release existence, ownership isolation, and delete denial', async () => {
      const userADb = verifiedAuth(USER_A_UID, 'usera@example.com').firestore();
      const userBDb = verifiedAuth(USER_B_UID, 'userb@example.com').firestore();
      const adminDb = verifiedAuth(ADMIN_UID, 'admin@example.com').firestore();
      const validSharedId = `${RELEASE_ID}__GBPUSD`;
      const validPersonalId = `${USER_A_UID}__${RELEASE_ID}__AUDUSD`;

      const buildSharedPayload = (overrides: Record<string, unknown> = {}) => ({
        id: validSharedId,
        ownerUid: null,
        releaseId: RELEASE_ID,
        indicatorId: INDICATOR_ID,
        pairSymbol: 'GBPUSD',
        verificationStatus: 'admin_verified',
        sourceName: 'Official Reference Desk',
        sourceUrl: 'https://example.org/gbpusd-feed',
        releaseTimestampUtc: Timestamp.fromDate(new Date('2026-11-06T13:30:00Z')),
        collectedUtc: serverTimestamp(),
        priceAtRelease: 1.2945,
        priceAt15m: 1.289,
        priceAt30m: null,
        priceAt1h: null,
        priceAt4h: null,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        ...overrides,
      });

      const buildPersonalPayload = (overrides: Record<string, unknown> = {}) => ({
        id: validPersonalId,
        ownerUid: USER_A_UID,
        releaseId: RELEASE_ID,
        indicatorId: INDICATOR_ID,
        pairSymbol: 'AUDUSD',
        verificationStatus: 'personal_unverified',
        sourceName: 'Researcher A Desk',
        sourceUrl: 'https://example.org/audusd-log',
        releaseTimestampUtc: Timestamp.fromDate(new Date('2026-11-06T13:30:00Z')),
        collectedUtc: serverTimestamp(),
        priceAtRelease: 0.658,
        priceAt15m: null,
        priceAt30m: null,
        priceAt1h: null,
        priceAt4h: null,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        ...overrides,
      });

      // Valid Admin shared snapshot creation + verified user read
      await assertSucceeds(
        setDoc(doc(adminDb, 'shared_market_snapshots', validSharedId), buildSharedPayload()),
      );
      await assertSucceeds(getDoc(doc(userBDb, 'shared_market_snapshots', validSharedId)));
      await assertSucceeds(getDocs(collection(userBDb, 'shared_market_snapshots')));

      // Valid verified-owner personal snapshot creation + owner scoped list query
      await assertSucceeds(
        setDoc(doc(userADb, 'personal_market_snapshots', validPersonalId), buildPersonalPayload()),
      );
      const personalList = await assertSucceeds(
        getDocs(
          query(
            collection(userADb, 'personal_market_snapshots'),
            where('ownerUid', '==', USER_A_UID),
          ),
        ),
      );
      expect(personalList.docs.map((d) => d.id)).toContain(validPersonalId);

      // Invalid HTTPS URL rejection (shared & personal)
      await assertFails(
        setDoc(
          doc(adminDb, 'shared_market_snapshots', `${RELEASE_ID}__USDCAD`),
          buildSharedPayload({
            id: `${RELEASE_ID}__USDCAD`,
            pairSymbol: 'USDCAD',
            sourceUrl: 'http://example.org/insecure',
          }),
        ),
      );
      await assertFails(
        setDoc(
          doc(userADb, 'personal_market_snapshots', `${USER_A_UID}__${RELEASE_ID}__NZDUSD`),
          buildPersonalPayload({
            id: `${USER_A_UID}__${RELEASE_ID}__NZDUSD`,
            pairSymbol: 'NZDUSD',
            sourceUrl: 'ftp://example.org/invalid',
          }),
        ),
      );

      // Zero and negative price rejection on create and backfill
      await assertFails(
        setDoc(
          doc(adminDb, 'shared_market_snapshots', `${RELEASE_ID}__USDCHF`),
          buildSharedPayload({
            id: `${RELEASE_ID}__USDCHF`,
            pairSymbol: 'USDCHF',
            priceAt15m: -0.88,
          }),
        ),
      );
      await assertFails(
        setDoc(
          doc(userADb, 'personal_market_snapshots', `${USER_A_UID}__${RELEASE_ID}__NZDUSD`),
          buildPersonalPayload({
            id: `${USER_A_UID}__${RELEASE_ID}__NZDUSD`,
            pairSymbol: 'NZDUSD',
            priceAtRelease: 0,
          }),
        ),
      );
      await assertFails(
        setDoc(
          doc(userADb, 'personal_market_snapshots', `${USER_A_UID}__${RELEASE_ID}__NZDUSD`),
          buildPersonalPayload({
            id: `${USER_A_UID}__${RELEASE_ID}__NZDUSD`,
            pairSymbol: 'NZDUSD',
            priceAt15m: -0.6,
          }),
        ),
      );
      await assertFails(
        updateDoc(doc(userADb, 'personal_market_snapshots', validPersonalId), {
          priceAt15m: 0,
          updatedAt: serverTimestamp(),
        }),
      );
      await assertFails(
        updateDoc(doc(adminDb, 'shared_market_snapshots', validSharedId), {
          priceAt30m: -1.29,
          updatedAt: serverTimestamp(),
        }),
      );

      // Non-existent release rejection
      await assertFails(
        setDoc(
          doc(adminDb, 'shared_market_snapshots', 'usd-nfp__1999-01__DXY'),
          buildSharedPayload({
            id: 'usd-nfp__1999-01__DXY',
            releaseId: 'usd-nfp__1999-01',
            pairSymbol: 'DXY',
          }),
        ),
      );
      await assertFails(
        setDoc(
          doc(userADb, 'personal_market_snapshots', `${USER_A_UID}__usd-nfp__1999-01__DXY`),
          buildPersonalPayload({
            id: `${USER_A_UID}__usd-nfp__1999-01__DXY`,
            releaseId: 'usd-nfp__1999-01',
            pairSymbol: 'DXY',
          }),
        ),
      );

      // Cross-owner access denial on personal snapshots (read, list, create, backfill)
      await assertFails(getDoc(doc(userBDb, 'personal_market_snapshots', validPersonalId)));
      await assertFails(getDocs(collection(userBDb, 'personal_market_snapshots')));
      await assertFails(
        getDocs(
          query(
            collection(userBDb, 'personal_market_snapshots'),
            where('ownerUid', '==', USER_A_UID),
          ),
        ),
      );
      await assertFails(
        setDoc(
          doc(userBDb, 'personal_market_snapshots', `${USER_A_UID}__${RELEASE_ID}__EURUSD`),
          buildPersonalPayload({
            id: `${USER_A_UID}__${RELEASE_ID}__EURUSD`,
            pairSymbol: 'EURUSD',
          }),
        ),
      );
      await assertFails(
        updateDoc(doc(userBDb, 'personal_market_snapshots', validPersonalId), {
          priceAt15m: 0.659,
          updatedAt: serverTimestamp(),
        }),
      );

      // Delete denial on both shared and personal snapshots
      await assertFails(deleteDoc(doc(adminDb, 'shared_market_snapshots', validSharedId)));
      await assertFails(deleteDoc(doc(userADb, 'personal_market_snapshots', validPersonalId)));
    });

    it('allows backfilling null snapshot prices while keeping existing non-null prices immutable', async () => {
      const userADb = verifiedAuth(USER_A_UID, 'usera@example.com').firestore();
      const adminDb = verifiedAuth(ADMIN_UID, 'admin@example.com').firestore();

      // Shared snapshot: admin can backfill null priceAt15m
      await assertSucceeds(
        updateDoc(doc(adminDb, 'shared_market_snapshots', SHARED_SNAPSHOT_PARTIAL_ID), {
          priceAt15m: 1.0742,
          updatedAt: serverTimestamp(),
        }),
      );

      // Shared snapshot: admin CANNOT overwrite already non-null priceAtRelease or revert priceAt15m to null
      await assertFails(
        updateDoc(doc(adminDb, 'shared_market_snapshots', SHARED_SNAPSHOT_PARTIAL_ID), {
          priceAtRelease: 1.0801,
          updatedAt: serverTimestamp(),
        }),
      );
      await assertFails(
        updateDoc(doc(adminDb, 'shared_market_snapshots', SHARED_SNAPSHOT_PARTIAL_ID), {
          priceAt15m: null,
          updatedAt: serverTimestamp(),
        }),
      );

      // Personal snapshot: owner can backfill null priceAt30m
      await assertSucceeds(
        updateDoc(doc(userADb, 'personal_market_snapshots', PERSONAL_SNAPSHOT_A_ID), {
          priceAt30m: 153.25,
          updatedAt: serverTimestamp(),
        }),
      );

      // Personal snapshot: owner CANNOT alter already non-null priceAtRelease or priceAt15m
      await assertFails(
        updateDoc(doc(userADb, 'personal_market_snapshots', PERSONAL_SNAPSHOT_A_ID), {
          priceAt15m: 154.0,
          updatedAt: serverTimestamp(),
        }),
      );
      await assertFails(
        updateDoc(doc(userADb, 'personal_market_snapshots', PERSONAL_SNAPSHOT_A_ID), {
          priceAtRelease: null,
          updatedAt: serverTimestamp(),
        }),
      );
    });

    it('treats browser evaluations as personal_unverified, requires calculated deltas, and blocks marking missing data correct', async () => {
      const userADb = verifiedAuth(USER_A_UID, 'usera@example.com').firestore();
      const adminDb = verifiedAuth(ADMIN_UID, 'admin@example.com').firestore();

      // Ordinary user cannot write to verified_outcomes
      await assertFails(
        setDoc(doc(userADb, 'verified_outcomes', 'spoof-verified'), {
          id: 'spoof-verified',
          ownerUid: USER_A_UID,
          forecastId: lockedForecastId,
          releaseId: RELEASE_ID,
          snapshotSource: 'shared',
          snapshotId: SHARED_SNAPSHOT_ID,
          indicatorId: INDICATOR_ID,
          evaluationHorizon: '15m',
          economicOutcome: 'correct',
          usdReactionOutcome: 'correct',
          economicErrorAmount: 10,
          usdHorizonChangePct: 0.35,
          verificationTier: 'admin_verified',
          evaluationSource: 'admin_audit',
          evaluatedAt: serverTimestamp(),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );

      // Admin can create verified_outcomes using shared_market_snapshots, but not personal snapshots
      await assertFails(
        setDoc(doc(adminDb, 'verified_outcomes', 'admin-bad-personal-snap'), {
          id: 'admin-bad-personal-snap',
          ownerUid: USER_A_UID,
          forecastId: lockedForecastId,
          releaseId: RELEASE_ID,
          snapshotSource: 'personal',
          snapshotId: PERSONAL_SNAPSHOT_A_ID,
          indicatorId: INDICATOR_ID,
          evaluationHorizon: '15m',
          economicOutcome: 'correct',
          usdReactionOutcome: 'correct',
          economicErrorAmount: 10,
          usdHorizonChangePct: 0.459,
          verificationTier: 'admin_verified',
          evaluationSource: 'admin_audit',
          evaluatedAt: serverTimestamp(),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );

      await assertSucceeds(
        setDoc(doc(adminDb, 'verified_outcomes', 'admin-verified-valid'), {
          id: 'admin-verified-valid',
          ownerUid: USER_A_UID,
          forecastId: lockedForecastId,
          releaseId: RELEASE_ID,
          snapshotSource: 'shared',
          snapshotId: SHARED_SNAPSHOT_ID,
          indicatorId: INDICATOR_ID,
          evaluationHorizon: '15m',
          economicOutcome: 'correct',
          usdReactionOutcome: 'correct',
          economicErrorAmount: 10,
          usdHorizonChangePct: 0.355,
          verificationTier: 'admin_verified',
          evaluationSource: 'admin_audit',
          evaluatedAt: serverTimestamp(),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );

      // Verified outcomes are audit-locked
      await assertFails(
        updateDoc(doc(adminDb, 'verified_outcomes', 'admin-verified-valid'), {
          economicOutcome: 'incorrect',
        }),
      );
      await assertFails(deleteDoc(doc(adminDb, 'verified_outcomes', 'admin-verified-valid')));

      // Cannot omit economicErrorAmount on correct/incorrect economicOutcome
      await assertFails(
        setDoc(doc(userADb, 'personal_evaluations', 'eval-missing-err-amount'), {
          id: 'eval-missing-err-amount',
          ownerUid: USER_A_UID,
          forecastId: lockedForecastId,
          releaseId: RELEASE_ID,
          snapshotSource: 'shared',
          snapshotId: SHARED_SNAPSHOT_ID,
          indicatorId: INDICATOR_ID,
          evaluationHorizon: '15m',
          economicOutcome: 'correct',
          usdReactionOutcome: 'correct',
          economicErrorAmount: null,
          usdHorizonChangePct: 0.355,
          verificationTier: 'personal_unverified',
          evaluationSource: 'client_browser',
          evaluatedAt: serverTimestamp(),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );

      // Cannot omit usdHorizonChangePct on correct/incorrect usdReactionOutcome
      await assertFails(
        setDoc(doc(userADb, 'personal_evaluations', 'eval-missing-pct'), {
          id: 'eval-missing-pct',
          ownerUid: USER_A_UID,
          forecastId: lockedForecastId,
          releaseId: RELEASE_ID,
          snapshotSource: 'shared',
          snapshotId: SHARED_SNAPSHOT_ID,
          indicatorId: INDICATOR_ID,
          evaluationHorizon: '15m',
          economicOutcome: 'correct',
          usdReactionOutcome: 'correct',
          economicErrorAmount: 10,
          usdHorizonChangePct: null,
          verificationTier: 'personal_unverified',
          evaluationSource: 'client_browser',
          evaluatedAt: serverTimestamp(),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );

      // Cannot claim 'correct' when release actualValue is null
      await assertFails(
        setDoc(doc(userADb, 'personal_evaluations', 'eval-missing-actual'), {
          id: 'eval-missing-actual',
          ownerUid: USER_A_UID,
          forecastId: lockedForecastMissingReleaseId,
          releaseId: RELEASE_MISSING_ACTUAL_ID,
          snapshotSource: 'shared',
          snapshotId: null,
          indicatorId: INDICATOR_ID,
          evaluationHorizon: '15m',
          economicOutcome: 'correct',
          usdReactionOutcome: 'inconclusive',
          economicErrorAmount: 0,
          usdHorizonChangePct: null,
          verificationTier: 'personal_unverified',
          evaluationSource: 'client_browser',
          evaluatedAt: serverTimestamp(),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );

      // Cannot claim USD reaction 'correct' when snapshot priceAt15m is null
      await assertFails(
        setDoc(doc(userADb, 'personal_evaluations', 'eval-missing-15m'), {
          id: 'eval-missing-15m',
          ownerUid: USER_A_UID,
          forecastId: lockedForecastId,
          releaseId: RELEASE_ID,
          snapshotSource: 'shared',
          snapshotId: SHARED_SNAPSHOT_PARTIAL_ID,
          indicatorId: INDICATOR_ID,
          evaluationHorizon: '15m',
          economicOutcome: 'correct',
          usdReactionOutcome: 'correct',
          economicErrorAmount: 10,
          usdHorizonChangePct: 0.1,
          verificationTier: 'personal_unverified',
          evaluationSource: 'client_browser',
          evaluatedAt: serverTimestamp(),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );

      // Valid personal_evaluations against shared_market_snapshots succeeds
      await assertSucceeds(
        setDoc(doc(userADb, 'personal_evaluations', 'eval-valid-shared'), {
          id: 'eval-valid-shared',
          ownerUid: USER_A_UID,
          forecastId: lockedForecastId,
          releaseId: RELEASE_ID,
          snapshotSource: 'shared',
          snapshotId: SHARED_SNAPSHOT_ID,
          indicatorId: INDICATOR_ID,
          evaluationHorizon: '15m',
          economicOutcome: 'correct',
          usdReactionOutcome: 'correct',
          economicErrorAmount: 10,
          usdHorizonChangePct: 0.355,
          verificationTier: 'personal_unverified',
          evaluationSource: 'client_browser',
          evaluatedAt: serverTimestamp(),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );

      // Valid personal_evaluations against personal_market_snapshots succeeds
      await assertSucceeds(
        setDoc(doc(userADb, 'personal_evaluations', 'eval-valid-personal'), {
          id: 'eval-valid-personal',
          ownerUid: USER_A_UID,
          forecastId: lockedForecastId,
          releaseId: RELEASE_ID,
          snapshotSource: 'personal',
          snapshotId: PERSONAL_SNAPSHOT_A_ID,
          indicatorId: INDICATOR_ID,
          evaluationHorizon: '15m',
          economicOutcome: 'correct',
          usdReactionOutcome: 'correct',
          economicErrorAmount: 10,
          usdHorizonChangePct: 0.459,
          verificationTier: 'personal_unverified',
          evaluationSource: 'client_browser',
          evaluatedAt: serverTimestamp(),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );

      // Cannot alter or delete personal_evaluations once recorded
      await assertFails(
        updateDoc(doc(userADb, 'personal_evaluations', 'eval-valid-shared'), {
          economicOutcome: 'incorrect',
        }),
      );
      await assertFails(deleteDoc(doc(userADb, 'personal_evaluations', 'eval-valid-shared')));
    });

    it('enforces Stage E1-B evaluation edge cases: range-only downgrade, pending/inconclusive, numeric zero, rev0/rev1 duplicates, cross-user isolation, and shared-snapshot audit parity', async () => {
      const userADb = verifiedAuth(USER_A_UID, 'usera@example.com').firestore();
      const userBDb = verifiedAuth(USER_B_UID, 'userb@example.com').firestore();
      const adminDb = verifiedAuth(ADMIN_UID, 'admin@example.com').firestore();

      const rangeOnlyForecastId = `${USER_A_UID}__${INDICATOR_ID}__2026-11-range`;
      const userBForecastId = `${USER_B_UID}__${INDICATOR_ID}__2026-11-locked`;
      const zeroIndicatorId = 'usd-cpi-headline';
      const zeroReleaseId = `${zeroIndicatorId}__2026-11`;
      const zeroSnapshotId = `${zeroReleaseId}__DXY`;
      const zeroForecastId = `${USER_A_UID}__${zeroIndicatorId}__2026-11-zero`;

      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        const db = ctx.firestore();
        const fixedPast = Timestamp.fromDate(new Date('2026-11-05T12:00:00Z'));
        const releaseUtc = Timestamp.fromDate(new Date('2026-11-06T13:30:00Z'));

        await setDoc(doc(db, 'pre_release_forecasts', rangeOnlyForecastId), {
          id: rangeOnlyForecastId,
          ownerUid: USER_A_UID,
          indicatorId: INDICATOR_ID,
          releaseId: RELEASE_ID,
          referencePeriod: '2026-11',
          forecastValue: null,
          forecastRangeLow: 190,
          forecastRangeHigh: 230,
          economicBias: 'above_consensus',
          usdDirectionPrediction: 'bullish',
          usdPairScope: 'DXY',
          confidenceNote: 'Range-only locked prediction.',
          lockState: 'locked',
          createdAt: fixedPast,
          updatedAt: fixedPast,
          lockedAt: fixedPast,
        });

        await setDoc(doc(db, 'pre_release_forecasts', userBForecastId), {
          id: userBForecastId,
          ownerUid: USER_B_UID,
          indicatorId: INDICATOR_ID,
          releaseId: RELEASE_ID,
          referencePeriod: '2026-11',
          forecastValue: 200,
          forecastRangeLow: 190,
          forecastRangeHigh: 215,
          economicBias: 'inline',
          usdDirectionPrediction: 'bullish',
          usdPairScope: 'DXY',
          confidenceNote: 'Researcher B locked forecast.',
          lockState: 'locked',
          createdAt: fixedPast,
          updatedAt: fixedPast,
          lockedAt: fixedPast,
        });

        await setDoc(doc(db, 'indicators', zeroIndicatorId), {
          id: zeroIndicatorId,
          code: 'CPI-HEADLINE',
          name: 'Consumer Price Index — Headline (All Items)',
          pillar: 'Inflation & Prices',
          agency: 'Bureau of Labor Statistics (BLS)',
          cadence: 'Monthly',
          unitLabel: '% Change (MoM)',
          typicalReleaseEt: 'Mid-Month, 08:30 ET',
          indicatorRole: 'Direct Release',
          releaseContext: 'Headline CPI Release',
          summary: 'Tracks headline U.S. consumer inflation.',
          updatedAt: fixedPast,
        });

        await setDoc(doc(db, 'economic_releases', zeroReleaseId), {
          id: zeroReleaseId,
          indicatorId: zeroIndicatorId,
          indicatorCode: 'CPI-HEADLINE',
          referencePeriod: '2026-11',
          scheduledReleaseUtc: releaseUtc,
          sourcePublishedUtc: releaseUtc,
          collectedUtc: releaseUtc,
          actualValue: 0,
          revisedFromValue: null,
          revisionNumber: 0,
          latestRevisionId: null,
          unitLabel: '% Change (MoM)',
          releaseStatus: 'released',
          sourceUrl: 'https://www.bls.gov/news.release/cpi.nr0.htm',
          createdAt: fixedPast,
          updatedAt: fixedPast,
        });

        await setDoc(doc(db, 'shared_market_snapshots', zeroSnapshotId), {
          id: zeroSnapshotId,
          ownerUid: null,
          releaseId: zeroReleaseId,
          indicatorId: zeroIndicatorId,
          pairSymbol: 'DXY',
          verificationStatus: 'admin_verified',
          sourceName: 'Verified Reference Feed',
          sourceUrl: 'https://example.org/dxy-cpi-2026-11',
          releaseTimestampUtc: releaseUtc,
          collectedUtc: releaseUtc,
          priceAtRelease: 104.0,
          priceAt15m: 104.0,
          priceAt30m: 104.0,
          priceAt1h: null,
          priceAt4h: null,
          createdAt: fixedPast,
          updatedAt: fixedPast,
        });

        await setDoc(doc(db, 'pre_release_forecasts', zeroForecastId), {
          id: zeroForecastId,
          ownerUid: USER_A_UID,
          indicatorId: zeroIndicatorId,
          releaseId: zeroReleaseId,
          referencePeriod: '2026-11',
          forecastValue: 0,
          forecastRangeLow: null,
          forecastRangeHigh: null,
          economicBias: 'inline',
          usdDirectionPrediction: 'neutral',
          usdPairScope: 'DXY',
          confidenceNote: 'Zero MoM print forecast.',
          lockState: 'locked',
          createdAt: fixedPast,
          updatedAt: fixedPast,
          lockedAt: fixedPast,
        });
      });

      // 1. Range-only locked forecast (forecastValue === null) cannot persist 'correct' economicOutcome; must downgrade to 'inconclusive'
      await assertFails(
        setDoc(doc(userADb, 'personal_evaluations', `${rangeOnlyForecastId}__rev0__15m`), {
          id: `${rangeOnlyForecastId}__rev0__15m`,
          ownerUid: USER_A_UID,
          forecastId: rangeOnlyForecastId,
          releaseId: RELEASE_ID,
          snapshotSource: 'shared',
          snapshotId: SHARED_SNAPSHOT_ID,
          indicatorId: INDICATOR_ID,
          evaluationHorizon: '15m',
          economicOutcome: 'correct',
          usdReactionOutcome: 'correct',
          economicErrorAmount: 0,
          usdHorizonChangePct: 0.355,
          verificationTier: 'personal_unverified',
          evaluationSource: 'client_browser',
          evaluatedAt: serverTimestamp(),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );
      await assertFails(
        setDoc(doc(adminDb, 'verified_outcomes', `${rangeOnlyForecastId}__rev0__15m`), {
          id: `${rangeOnlyForecastId}__rev0__15m`,
          ownerUid: USER_A_UID,
          forecastId: rangeOnlyForecastId,
          releaseId: RELEASE_ID,
          snapshotSource: 'shared',
          snapshotId: SHARED_SNAPSHOT_ID,
          indicatorId: INDICATOR_ID,
          evaluationHorizon: '15m',
          economicOutcome: 'correct',
          usdReactionOutcome: 'correct',
          economicErrorAmount: 0,
          usdHorizonChangePct: 0.355,
          verificationTier: 'admin_verified',
          evaluationSource: 'admin_audit',
          evaluatedAt: serverTimestamp(),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );
      await assertSucceeds(
        setDoc(doc(userADb, 'personal_evaluations', `${rangeOnlyForecastId}__rev0__15m`), {
          id: `${rangeOnlyForecastId}__rev0__15m`,
          ownerUid: USER_A_UID,
          forecastId: rangeOnlyForecastId,
          releaseId: RELEASE_ID,
          snapshotSource: 'shared',
          snapshotId: SHARED_SNAPSHOT_ID,
          indicatorId: INDICATOR_ID,
          evaluationHorizon: '15m',
          economicOutcome: 'inconclusive',
          usdReactionOutcome: 'correct',
          economicErrorAmount: null,
          usdHorizonChangePct: 0.355,
          verificationTier: 'personal_unverified',
          evaluationSource: 'client_browser',
          evaluatedAt: serverTimestamp(),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );
      await assertSucceeds(
        setDoc(doc(adminDb, 'verified_outcomes', `${rangeOnlyForecastId}__rev0__15m`), {
          id: `${rangeOnlyForecastId}__rev0__15m`,
          ownerUid: USER_A_UID,
          forecastId: rangeOnlyForecastId,
          releaseId: RELEASE_ID,
          snapshotSource: 'shared',
          snapshotId: SHARED_SNAPSHOT_ID,
          indicatorId: INDICATOR_ID,
          evaluationHorizon: '15m',
          economicOutcome: 'inconclusive',
          usdReactionOutcome: 'correct',
          economicErrorAmount: null,
          usdHorizonChangePct: 0.355,
          verificationTier: 'admin_verified',
          evaluationSource: 'admin_audit',
          evaluatedAt: serverTimestamp(),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );

      // 2. Pending and inconclusive USD reactions (snapshotId: null & partial snapshot with missing horizon price)
      await assertSucceeds(
        setDoc(doc(userADb, 'personal_evaluations', `${lockedForecastId}__rev0__4h`), {
          id: `${lockedForecastId}__rev0__4h`,
          ownerUid: USER_A_UID,
          forecastId: lockedForecastId,
          releaseId: RELEASE_ID,
          snapshotSource: 'shared',
          snapshotId: null,
          indicatorId: INDICATOR_ID,
          evaluationHorizon: '4h',
          economicOutcome: 'correct',
          usdReactionOutcome: 'pending',
          economicErrorAmount: 10,
          usdHorizonChangePct: null,
          verificationTier: 'personal_unverified',
          evaluationSource: 'client_browser',
          evaluatedAt: serverTimestamp(),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );
      await assertSucceeds(
        setDoc(doc(adminDb, 'verified_outcomes', `${lockedForecastId}__rev0__1h`), {
          id: `${lockedForecastId}__rev0__1h`,
          ownerUid: USER_A_UID,
          forecastId: lockedForecastId,
          releaseId: RELEASE_ID,
          snapshotSource: 'shared',
          snapshotId: SHARED_SNAPSHOT_PARTIAL_ID,
          indicatorId: INDICATOR_ID,
          evaluationHorizon: '1h',
          economicOutcome: 'correct',
          usdReactionOutcome: 'inconclusive',
          economicErrorAmount: 10,
          usdHorizonChangePct: null,
          verificationTier: 'admin_verified',
          evaluationSource: 'admin_audit',
          evaluatedAt: serverTimestamp(),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );

      // 3. Valid numeric zero values (actualValue: 0, forecastValue: 0, economicErrorAmount: 0, usdHorizonChangePct: 0)
      await assertSucceeds(
        setDoc(doc(userADb, 'personal_evaluations', `${zeroForecastId}__rev0__15m`), {
          id: `${zeroForecastId}__rev0__15m`,
          ownerUid: USER_A_UID,
          forecastId: zeroForecastId,
          releaseId: zeroReleaseId,
          snapshotSource: 'shared',
          snapshotId: zeroSnapshotId,
          indicatorId: zeroIndicatorId,
          evaluationHorizon: '15m',
          economicOutcome: 'correct',
          usdReactionOutcome: 'correct',
          economicErrorAmount: 0,
          usdHorizonChangePct: 0,
          verificationTier: 'personal_unverified',
          evaluationSource: 'client_browser',
          evaluatedAt: serverTimestamp(),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );
      await assertSucceeds(
        setDoc(doc(adminDb, 'verified_outcomes', `${zeroForecastId}__rev0__15m`), {
          id: `${zeroForecastId}__rev0__15m`,
          ownerUid: USER_A_UID,
          forecastId: zeroForecastId,
          releaseId: zeroReleaseId,
          snapshotSource: 'shared',
          snapshotId: zeroSnapshotId,
          indicatorId: zeroIndicatorId,
          evaluationHorizon: '15m',
          economicOutcome: 'correct',
          usdReactionOutcome: 'correct',
          economicErrorAmount: 0,
          usdHorizonChangePct: 0,
          verificationTier: 'admin_verified',
          evaluationSource: 'admin_audit',
          evaluatedAt: serverTimestamp(),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );

      // 4. Revision-aware rev0 creation, atomic release revision to rev1, rev1 creation, and duplicate rejection
      const rev0PersonalId = `${lockedForecastId}__rev0__15m`;
      const rev1PersonalId = `${lockedForecastId}__rev1__15m`;
      const rev0VerifiedId = `${lockedForecastId}__rev0__15m`;
      const rev1VerifiedId = `${lockedForecastId}__rev1__15m`;

      await assertSucceeds(
        setDoc(doc(userADb, 'personal_evaluations', rev0PersonalId), {
          id: rev0PersonalId,
          ownerUid: USER_A_UID,
          forecastId: lockedForecastId,
          releaseId: RELEASE_ID,
          snapshotSource: 'shared',
          snapshotId: SHARED_SNAPSHOT_ID,
          indicatorId: INDICATOR_ID,
          evaluationHorizon: '15m',
          economicOutcome: 'correct',
          usdReactionOutcome: 'correct',
          economicErrorAmount: 10,
          usdHorizonChangePct: 0.355,
          verificationTier: 'personal_unverified',
          evaluationSource: 'client_browser',
          evaluatedAt: serverTimestamp(),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );
      await assertSucceeds(
        setDoc(doc(adminDb, 'verified_outcomes', rev0VerifiedId), {
          id: rev0VerifiedId,
          ownerUid: USER_A_UID,
          forecastId: lockedForecastId,
          releaseId: RELEASE_ID,
          snapshotSource: 'shared',
          snapshotId: SHARED_SNAPSHOT_ID,
          indicatorId: INDICATOR_ID,
          evaluationHorizon: '15m',
          economicOutcome: 'correct',
          usdReactionOutcome: 'correct',
          economicErrorAmount: 10,
          usdHorizonChangePct: 0.355,
          verificationTier: 'admin_verified',
          evaluationSource: 'admin_audit',
          evaluatedAt: serverTimestamp(),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );

      // Duplicate evaluation setDoc on existing ID fails (update is disallowed)
      await assertFails(
        setDoc(doc(userADb, 'personal_evaluations', rev0PersonalId), {
          id: rev0PersonalId,
          ownerUid: USER_A_UID,
          forecastId: lockedForecastId,
          releaseId: RELEASE_ID,
          snapshotSource: 'shared',
          snapshotId: SHARED_SNAPSHOT_ID,
          indicatorId: INDICATOR_ID,
          evaluationHorizon: '15m',
          economicOutcome: 'incorrect',
          usdReactionOutcome: 'correct',
          economicErrorAmount: 10,
          usdHorizonChangePct: 0.355,
          verificationTier: 'personal_unverified',
          evaluationSource: 'client_browser',
          evaluatedAt: serverTimestamp(),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );
      await assertFails(
        setDoc(doc(adminDb, 'verified_outcomes', rev0VerifiedId), {
          id: rev0VerifiedId,
          ownerUid: USER_A_UID,
          forecastId: lockedForecastId,
          releaseId: RELEASE_ID,
          snapshotSource: 'shared',
          snapshotId: SHARED_SNAPSHOT_ID,
          indicatorId: INDICATOR_ID,
          evaluationHorizon: '15m',
          economicOutcome: 'incorrect',
          usdReactionOutcome: 'correct',
          economicErrorAmount: 10,
          usdHorizonChangePct: 0.355,
          verificationTier: 'admin_verified',
          evaluationSource: 'admin_audit',
          evaluatedAt: serverTimestamp(),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );

      // Publish official rev-1 release revision, then record rev1 evaluations
      const revBatch = writeBatch(adminDb);
      const revPublishedAt = Timestamp.fromDate(new Date('2026-12-04T13:30:00Z'));
      const releaseRef = doc(adminDb, 'economic_releases', RELEASE_ID);
      const revRef = doc(adminDb, 'economic_releases', RELEASE_ID, 'revisions', 'rev-1');
      revBatch.update(releaseRef, {
        actualValue: 240,
        revisedFromValue: 215,
        revisionNumber: 1,
        latestRevisionId: 'rev-1',
        releaseStatus: 'revised',
        sourcePublishedUtc: revPublishedAt,
        collectedUtc: serverTimestamp(),
        sourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
        updatedAt: serverTimestamp(),
      });
      revBatch.set(revRef, {
        id: 'rev-1',
        releaseId: RELEASE_ID,
        indicatorId: INDICATOR_ID,
        revisionNumber: 1,
        previousValue: 215,
        newValue: 240,
        sourcePublishedUtc: revPublishedAt,
        collectedUtc: serverTimestamp(),
        sourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
        revisionNote: 'Monthly revision to 240k.',
        createdAt: serverTimestamp(),
      });
      await assertSucceeds(revBatch.commit());

      await assertSucceeds(
        setDoc(doc(userADb, 'personal_evaluations', rev1PersonalId), {
          id: rev1PersonalId,
          ownerUid: USER_A_UID,
          forecastId: lockedForecastId,
          releaseId: RELEASE_ID,
          snapshotSource: 'shared',
          snapshotId: SHARED_SNAPSHOT_ID,
          indicatorId: INDICATOR_ID,
          evaluationHorizon: '15m',
          economicOutcome: 'incorrect',
          usdReactionOutcome: 'correct',
          economicErrorAmount: 35,
          usdHorizonChangePct: 0.355,
          verificationTier: 'personal_unverified',
          evaluationSource: 'client_browser',
          evaluatedAt: serverTimestamp(),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );
      await assertSucceeds(
        setDoc(doc(adminDb, 'verified_outcomes', rev1VerifiedId), {
          id: rev1VerifiedId,
          ownerUid: USER_A_UID,
          forecastId: lockedForecastId,
          releaseId: RELEASE_ID,
          snapshotSource: 'shared',
          snapshotId: SHARED_SNAPSHOT_ID,
          indicatorId: INDICATOR_ID,
          evaluationHorizon: '15m',
          economicOutcome: 'incorrect',
          usdReactionOutcome: 'correct',
          economicErrorAmount: 35,
          usdHorizonChangePct: 0.355,
          verificationTier: 'admin_verified',
          evaluationSource: 'admin_audit',
          evaluatedAt: serverTimestamp(),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );

      // 5. Cross-user forecast and snapshot isolation on personal_evaluations
      await assertFails(getDoc(doc(userBDb, 'personal_evaluations', rev0PersonalId)));
      await assertFails(getDocs(collection(userBDb, 'personal_evaluations')));
      await assertFails(
        getDocs(
          query(
            collection(userBDb, 'personal_evaluations'),
            where('ownerUid', '==', USER_A_UID),
          ),
        ),
      );
      await assertSucceeds(
        getDocs(
          query(
            collection(userADb, 'personal_evaluations'),
            where('ownerUid', '==', USER_A_UID),
          ),
        ),
      );
      await assertSucceeds(getDocs(collection(userBDb, 'verified_outcomes')));

      // User B cannot evaluate User A's forecast (claiming either B or A as ownerUid)
      await assertFails(
        setDoc(doc(userBDb, 'personal_evaluations', 'cross-forecast-as-b'), {
          id: 'cross-forecast-as-b',
          ownerUid: USER_B_UID,
          forecastId: lockedForecastId,
          releaseId: RELEASE_ID,
          snapshotSource: 'shared',
          snapshotId: SHARED_SNAPSHOT_ID,
          indicatorId: INDICATOR_ID,
          evaluationHorizon: '30m',
          economicOutcome: 'incorrect',
          usdReactionOutcome: 'correct',
          economicErrorAmount: 35,
          usdHorizonChangePct: 0.43,
          verificationTier: 'personal_unverified',
          evaluationSource: 'client_browser',
          evaluatedAt: serverTimestamp(),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );
      await assertFails(
        setDoc(doc(userBDb, 'personal_evaluations', 'cross-forecast-as-a'), {
          id: 'cross-forecast-as-a',
          ownerUid: USER_A_UID,
          forecastId: lockedForecastId,
          releaseId: RELEASE_ID,
          snapshotSource: 'shared',
          snapshotId: SHARED_SNAPSHOT_ID,
          indicatorId: INDICATOR_ID,
          evaluationHorizon: '30m',
          economicOutcome: 'incorrect',
          usdReactionOutcome: 'correct',
          economicErrorAmount: 35,
          usdHorizonChangePct: 0.43,
          verificationTier: 'personal_unverified',
          evaluationSource: 'client_browser',
          evaluatedAt: serverTimestamp(),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );

      // User B cannot evaluate own forecast using User A's personal snapshot
      await assertFails(
        setDoc(doc(userBDb, 'personal_evaluations', `${userBForecastId}__rev1__15m`), {
          id: `${userBForecastId}__rev1__15m`,
          ownerUid: USER_B_UID,
          forecastId: userBForecastId,
          releaseId: RELEASE_ID,
          snapshotSource: 'personal',
          snapshotId: PERSONAL_SNAPSHOT_A_ID,
          indicatorId: INDICATOR_ID,
          evaluationHorizon: '15m',
          economicOutcome: 'incorrect',
          usdReactionOutcome: 'correct',
          economicErrorAmount: 40,
          usdHorizonChangePct: 0.459,
          verificationTier: 'personal_unverified',
          evaluationSource: 'client_browser',
          evaluatedAt: serverTimestamp(),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );

      // 6. Admin verified outcome ownerUid must match forecast ownerUid
      await assertFails(
        setDoc(doc(adminDb, 'verified_outcomes', 'admin-mismatched-owner-uid'), {
          id: 'admin-mismatched-owner-uid',
          ownerUid: ADMIN_UID,
          forecastId: lockedForecastId,
          releaseId: RELEASE_ID,
          snapshotSource: 'shared',
          snapshotId: SHARED_SNAPSHOT_ID,
          indicatorId: INDICATOR_ID,
          evaluationHorizon: '30m',
          economicOutcome: 'incorrect',
          usdReactionOutcome: 'correct',
          economicErrorAmount: 35,
          usdHorizonChangePct: 0.43,
          verificationTier: 'admin_verified',
          evaluationSource: 'admin_audit',
          evaluatedAt: serverTimestamp(),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );

      // 7. Admin verified outcomes cannot spoof snapshotSource: 'shared' with a personal-only snapshot ID
      await assertFails(
        setDoc(doc(adminDb, 'verified_outcomes', 'admin-personal-id-as-shared'), {
          id: 'admin-personal-id-as-shared',
          ownerUid: USER_A_UID,
          forecastId: lockedForecastId,
          releaseId: RELEASE_ID,
          snapshotSource: 'shared',
          snapshotId: PERSONAL_SNAPSHOT_A_ID,
          indicatorId: INDICATOR_ID,
          evaluationHorizon: '15m',
          economicOutcome: 'incorrect',
          usdReactionOutcome: 'correct',
          economicErrorAmount: 35,
          usdHorizonChangePct: 0.459,
          verificationTier: 'admin_verified',
          evaluationSource: 'admin_audit',
          evaluatedAt: serverTimestamp(),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );
    });

    it('enforces accuracy sum consistency, immutable scope fields on update, and admin-only verified summaries', async () => {
      const userADb = verifiedAuth(USER_A_UID, 'usera@example.com').firestore();
      const adminDb = verifiedAuth(ADMIN_UID, 'admin@example.com').firestore();
      const personalSummaryId = `${USER_A_UID}__ALL_USD__economic_forecast`;
      const personalSummaryRef = doc(userADb, 'personal_accuracy_summaries', personalSummaryId);

      // Inconsistent totals rejected
      await assertFails(
        setDoc(personalSummaryRef, {
          id: personalSummaryId,
          ownerUid: USER_A_UID,
          indicatorScope: 'ALL_USD',
          metricScope: 'economic_forecast',
          verificationTier: 'personal_unverified',
          totalEvaluated: 10,
          correctCount: 9,
          incorrectCount: 0,
          inconclusiveCount: 0,
          accuracyRate: 0.9,
          lastComputedUtc: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );

      // Zero-evaluated summary with fake numeric accuracyRate rejected
      await assertFails(
        setDoc(doc(userADb, 'personal_accuracy_summaries', `${USER_A_UID}__ALL_USD__usd_reaction`), {
          id: `${USER_A_UID}__ALL_USD__usd_reaction`,
          ownerUid: USER_A_UID,
          indicatorScope: 'ALL_USD',
          metricScope: 'usd_reaction',
          verificationTier: 'personal_unverified',
          totalEvaluated: 0,
          correctCount: 0,
          incorrectCount: 0,
          inconclusiveCount: 0,
          accuracyRate: 1,
          lastComputedUtc: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );

      // Valid create and valid update succeed
      await assertSucceeds(
        setDoc(personalSummaryRef, {
          id: personalSummaryId,
          ownerUid: USER_A_UID,
          indicatorScope: 'ALL_USD',
          metricScope: 'economic_forecast',
          verificationTier: 'personal_unverified',
          totalEvaluated: 1,
          correctCount: 1,
          incorrectCount: 0,
          inconclusiveCount: 0,
          accuracyRate: 1,
          lastComputedUtc: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );

      // Cannot mutate metricScope or indicatorScope during update
      await assertFails(
        updateDoc(personalSummaryRef, {
          metricScope: 'usd_reaction',
          updatedAt: serverTimestamp(),
        }),
      );
      await assertFails(
        updateDoc(personalSummaryRef, {
          indicatorScope: INDICATOR_ID,
          updatedAt: serverTimestamp(),
        }),
      );

      // Ordinary user blocked from verified_accuracy_summaries
      await assertFails(
        setDoc(doc(userADb, 'verified_accuracy_summaries', 'ALL_USD__economic_forecast'), {
          id: 'ALL_USD__economic_forecast',
          ownerUid: null,
          indicatorScope: 'ALL_USD',
          metricScope: 'economic_forecast',
          verificationTier: 'admin_verified',
          totalEvaluated: 1,
          correctCount: 1,
          incorrectCount: 0,
          inconclusiveCount: 0,
          accuracyRate: 1,
          lastComputedUtc: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );

      // Admin can create and update counts on verified_accuracy_summaries, but cannot change scope fields
      const verifiedSumRef = doc(adminDb, 'verified_accuracy_summaries', 'ALL_USD__economic_forecast');
      await assertSucceeds(
        setDoc(verifiedSumRef, {
          id: 'ALL_USD__economic_forecast',
          ownerUid: null,
          indicatorScope: 'ALL_USD',
          metricScope: 'economic_forecast',
          verificationTier: 'admin_verified',
          totalEvaluated: 1,
          correctCount: 1,
          incorrectCount: 0,
          inconclusiveCount: 0,
          accuracyRate: 1,
          lastComputedUtc: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );
      await assertFails(
        updateDoc(verifiedSumRef, {
          metricScope: 'usd_reaction',
          updatedAt: serverTimestamp(),
        }),
      );
    });

    it('enforces Stage E1-B accuracy summary lifecycle: horizon IDs, updateDoc recomputation, null/zero accuracyRate, extra-field rejection, delete denial, and cross-user isolation', async () => {
      const userADb = verifiedAuth(USER_A_UID, 'usera@example.com').firestore();
      const userBDb = verifiedAuth(USER_B_UID, 'userb@example.com').firestore();
      const adminDb = verifiedAuth(ADMIN_UID, 'admin@example.com').firestore();

      const personalEconId = `personal__${USER_A_UID}__ALL_USD__economic_forecast`;
      const personalUsd15mId = `personal__${USER_A_UID}__${INDICATOR_ID}__usd_reaction__15m`;
      const personalInconclusiveId = `personal__${USER_A_UID}__${INDICATOR_ID}__usd_reaction__4h`;

      const verifiedEconId = 'verified__shared__ALL_USD__economic_forecast';
      const verifiedUsd15mId = `verified__shared__${INDICATOR_ID}__usd_reaction__15m`;
      const verifiedOwnerScopedId = `verified__${USER_A_UID}__ALL_USD__economic_forecast`;

      const personalEconRef = doc(userADb, 'personal_accuracy_summaries', personalEconId);
      const personalUsd15mRef = doc(userADb, 'personal_accuracy_summaries', personalUsd15mId);
      const personalInconclusiveRef = doc(userADb, 'personal_accuracy_summaries', personalInconclusiveId);

      const verifiedEconRef = doc(adminDb, 'verified_accuracy_summaries', verifiedEconId);
      const verifiedUsd15mRef = doc(adminDb, 'verified_accuracy_summaries', verifiedUsd15mId);
      const verifiedOwnerScopedRef = doc(adminDb, 'verified_accuracy_summaries', verifiedOwnerScopedId);

      // 1. Valid personal & verified summary creation (including horizon-specific IDs & zero accuracyRate)
      await assertSucceeds(
        setDoc(personalEconRef, {
          id: personalEconId,
          ownerUid: USER_A_UID,
          indicatorScope: 'ALL_USD',
          metricScope: 'economic_forecast',
          verificationTier: 'personal_unverified',
          totalEvaluated: 2,
          correctCount: 0,
          incorrectCount: 2,
          inconclusiveCount: 0,
          accuracyRate: 0,
          lastComputedUtc: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );
      await assertSucceeds(
        setDoc(personalUsd15mRef, {
          id: personalUsd15mId,
          ownerUid: USER_A_UID,
          indicatorScope: INDICATOR_ID,
          metricScope: 'usd_reaction',
          verificationTier: 'personal_unverified',
          totalEvaluated: 1,
          correctCount: 1,
          incorrectCount: 0,
          inconclusiveCount: 0,
          accuracyRate: 1,
          lastComputedUtc: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );

      // All inconclusive (no resolved outcomes) -> accuracyRate === null succeeds
      await assertSucceeds(
        setDoc(personalInconclusiveRef, {
          id: personalInconclusiveId,
          ownerUid: USER_A_UID,
          indicatorScope: INDICATOR_ID,
          metricScope: 'usd_reaction',
          verificationTier: 'personal_unverified',
          totalEvaluated: 2,
          correctCount: 0,
          incorrectCount: 0,
          inconclusiveCount: 2,
          accuracyRate: null,
          lastComputedUtc: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );

      // Verified global & horizon-specific & groupByOwner summaries succeed for Admin
      await assertSucceeds(
        setDoc(verifiedEconRef, {
          id: verifiedEconId,
          ownerUid: null,
          indicatorScope: 'ALL_USD',
          metricScope: 'economic_forecast',
          verificationTier: 'admin_verified',
          totalEvaluated: 1,
          correctCount: 0,
          incorrectCount: 1,
          inconclusiveCount: 0,
          accuracyRate: 0,
          lastComputedUtc: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );
      await assertSucceeds(
        setDoc(verifiedUsd15mRef, {
          id: verifiedUsd15mId,
          ownerUid: null,
          indicatorScope: INDICATOR_ID,
          metricScope: 'usd_reaction',
          verificationTier: 'admin_verified',
          totalEvaluated: 1,
          correctCount: 0,
          incorrectCount: 0,
          inconclusiveCount: 1,
          accuracyRate: null,
          lastComputedUtc: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );
      await assertSucceeds(
        setDoc(verifiedOwnerScopedRef, {
          id: verifiedOwnerScopedId,
          ownerUid: USER_A_UID,
          indicatorScope: 'ALL_USD',
          metricScope: 'economic_forecast',
          verificationTier: 'admin_verified',
          totalEvaluated: 1,
          correctCount: 1,
          incorrectCount: 0,
          inconclusiveCount: 0,
          accuracyRate: 1,
          lastComputedUtc: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );

      // 2. Valid updateDoc operations (matching exact 7-field patch from buildAccuracySummaryUpdatePayload)
      await assertSucceeds(
        updateDoc(personalEconRef, {
          totalEvaluated: 3,
          correctCount: 1,
          incorrectCount: 2,
          inconclusiveCount: 0,
          accuracyRate: 1 / 3,
          lastComputedUtc: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );
      await assertSucceeds(
        updateDoc(personalUsd15mRef, {
          totalEvaluated: 2,
          correctCount: 0,
          incorrectCount: 2,
          inconclusiveCount: 0,
          accuracyRate: 0,
          lastComputedUtc: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );
      await assertSucceeds(
        updateDoc(verifiedEconRef, {
          totalEvaluated: 4,
          correctCount: 2,
          incorrectCount: 1,
          inconclusiveCount: 1,
          accuracyRate: 2 / 3,
          lastComputedUtc: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );
      await assertSucceeds(
        updateDoc(verifiedUsd15mRef, {
          totalEvaluated: 2,
          correctCount: 1,
          incorrectCount: 1,
          inconclusiveCount: 0,
          accuracyRate: 0.5,
          lastComputedUtc: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );

      // Updating resolved counts back to zero requires accuracyRate: null (rejects 0)
      await assertFails(
        updateDoc(personalInconclusiveRef, {
          totalEvaluated: 3,
          correctCount: 0,
          incorrectCount: 0,
          inconclusiveCount: 3,
          accuracyRate: 0,
          lastComputedUtc: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );
      await assertSucceeds(
        updateDoc(personalInconclusiveRef, {
          totalEvaluated: 3,
          correctCount: 0,
          incorrectCount: 0,
          inconclusiveCount: 3,
          accuracyRate: null,
          lastComputedUtc: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );

      // 3. Extra-field rejection (pendingCount / horizonScope / resolvedCount forbidden by hasOnly)
      await assertFails(
        setDoc(
          doc(userADb, 'personal_accuracy_summaries', `personal__${USER_A_UID}__${INDICATOR_ID}__usd_reaction__30m`),
          {
            id: `personal__${USER_A_UID}__${INDICATOR_ID}__usd_reaction__30m`,
            ownerUid: USER_A_UID,
            indicatorScope: INDICATOR_ID,
            metricScope: 'usd_reaction',
            verificationTier: 'personal_unverified',
            totalEvaluated: 1,
            correctCount: 1,
            incorrectCount: 0,
            inconclusiveCount: 0,
            accuracyRate: 1,
            pendingCount: 0,
            lastComputedUtc: serverTimestamp(),
            updatedAt: serverTimestamp(),
          },
        ),
      );
      await assertFails(
        updateDoc(verifiedEconRef, {
          totalEvaluated: 5,
          correctCount: 3,
          incorrectCount: 1,
          inconclusiveCount: 1,
          accuracyRate: 0.75,
          horizonScope: 'release',
          lastComputedUtc: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );

      // 4. Delete denial on personal & verified accuracy summaries
      await assertFails(deleteDoc(personalEconRef));
      await assertFails(deleteDoc(verifiedEconRef));

      // 5. Cross-user personal summary isolation & non-admin verified summary read-only enforcement
      await assertFails(getDoc(doc(userBDb, 'personal_accuracy_summaries', personalEconId)));
      await assertFails(getDocs(collection(userBDb, 'personal_accuracy_summaries')));
      await assertFails(
        getDocs(
          query(
            collection(userBDb, 'personal_accuracy_summaries'),
            where('ownerUid', '==', USER_A_UID),
          ),
        ),
      );
      await assertSucceeds(
        getDocs(
          query(
            collection(userADb, 'personal_accuracy_summaries'),
            where('ownerUid', '==', USER_A_UID),
          ),
        ),
      );
      await assertFails(
        setDoc(doc(userBDb, 'personal_accuracy_summaries', `personal__${USER_A_UID}__${INDICATOR_ID}__economic_forecast`), {
          id: `personal__${USER_A_UID}__${INDICATOR_ID}__economic_forecast`,
          ownerUid: USER_A_UID,
          indicatorScope: INDICATOR_ID,
          metricScope: 'economic_forecast',
          verificationTier: 'personal_unverified',
          totalEvaluated: 1,
          correctCount: 1,
          incorrectCount: 0,
          inconclusiveCount: 0,
          accuracyRate: 1,
          lastComputedUtc: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );
      await assertFails(
        updateDoc(doc(userBDb, 'personal_accuracy_summaries', personalEconId), {
          totalEvaluated: 99,
          correctCount: 99,
          incorrectCount: 0,
          inconclusiveCount: 0,
          accuracyRate: 1,
          lastComputedUtc: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );

      // Verified user can read verified summaries, but cannot update them
      await assertSucceeds(getDoc(doc(userBDb, 'verified_accuracy_summaries', verifiedEconId)));
      await assertSucceeds(getDocs(collection(userBDb, 'verified_accuracy_summaries')));
      await assertFails(
        updateDoc(doc(userBDb, 'verified_accuracy_summaries', verifiedEconId), {
          totalEvaluated: 10,
          correctCount: 10,
          incorrectCount: 0,
          inconclusiveCount: 0,
          accuracyRate: 1,
          lastComputedUtc: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );
    });
  });

  describe('5. User Profiles & Research Evidence Isolation', () => {
    it('isolates /users/{uid} profiles and keeps email/uid immutable', async () => {
      const userADb = verifiedAuth(USER_A_UID, 'usera@example.com').firestore();
      const userBDb = verifiedAuth(USER_B_UID, 'userb@example.com').firestore();
      const profileRef = doc(userADb, 'users', USER_A_UID);

      await assertSucceeds(
        setDoc(profileRef, {
          uid: USER_A_UID,
          email: 'usera@example.com',
          displayName: 'Researcher A',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );

      await assertSucceeds(
        updateDoc(profileRef, {
          displayName: 'Lead Macro Researcher A',
          updatedAt: serverTimestamp(),
        }),
      );

      await assertFails(
        updateDoc(profileRef, {
          email: 'spoofed@example.com',
          updatedAt: serverTimestamp(),
        }),
      );
      await assertFails(getDoc(doc(userBDb, 'users', USER_A_UID)));
      await assertFails(getDocs(collection(userADb, 'users')));
      await assertFails(deleteDoc(profileRef));
    });

    it('isolates /research_evidence per owner and prevents edits or deletions', async () => {
      const userADb = verifiedAuth(USER_A_UID, 'usera@example.com').firestore();
      const userBDb = verifiedAuth(USER_B_UID, 'userb@example.com').firestore();
      const evidenceId = `${USER_A_UID}__ev_001`;
      const evidenceRef = doc(userADb, 'research_evidence', evidenceId);

      await assertSucceeds(
        setDoc(evidenceRef, {
          id: evidenceId,
          ownerUid: USER_A_UID,
          indicatorId: INDICATOR_ID,
          releaseId: RELEASE_ID,
          forecastId: null,
          title: 'BLS Weekly Claims Trend',
          sourceName: 'Department of Labor',
          sourceUrl: 'https://www.dol.gov/ui/data.pdf',
          sourcePublishedUtc: Timestamp.fromDate(new Date('2026-11-05T13:30:00Z')),
          collectedUtc: serverTimestamp(),
          excerpt: 'Four-week moving average remained stable prior to NFP.',
          createdAt: serverTimestamp(),
        }),
      );

      await assertSucceeds(
        getDocs(
          query(
            collection(userADb, 'research_evidence'),
            where('ownerUid', '==', USER_A_UID),
          ),
        ),
      );
      await assertFails(getDoc(doc(userBDb, 'research_evidence', evidenceId)));
      await assertFails(updateDoc(evidenceRef, { excerpt: 'Tampered excerpt.' }));
      await assertFails(deleteDoc(evidenceRef));
    });
  });
});
