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

    it('enforces F-06 forecast prediction bounds: rejects all-null, half-range, inverted-range, and out-of-range points while preserving valid point-only, range-only, boundary, and zero forecasts', async () => {
      const userADb = verifiedAuth(USER_A_UID, 'usera@example.com').firestore();

      // 1. All-null prediction rejected on create
      const allNullId = `${USER_A_UID}__${INDICATOR_ID}__2099-01-all-null`;
      await assertFails(
        setDoc(
          doc(userADb, 'pre_release_forecasts', allNullId),
          buildDraftPayload({
            id: allNullId,
            forecastValue: null,
            forecastRangeLow: null,
            forecastRangeHigh: null,
          }),
        ),
      );

      // 2. Half-populated ranges rejected on create (with and without point value)
      const halfLowWithPointId = `${USER_A_UID}__${INDICATOR_ID}__2099-01-half-low-pt`;
      await assertFails(
        setDoc(
          doc(userADb, 'pre_release_forecasts', halfLowWithPointId),
          buildDraftPayload({
            id: halfLowWithPointId,
            forecastValue: 205,
            forecastRangeLow: 185,
            forecastRangeHigh: null,
          }),
        ),
      );
      const halfHighWithPointId = `${USER_A_UID}__${INDICATOR_ID}__2099-01-half-high-pt`;
      await assertFails(
        setDoc(
          doc(userADb, 'pre_release_forecasts', halfHighWithPointId),
          buildDraftPayload({
            id: halfHighWithPointId,
            forecastValue: 205,
            forecastRangeLow: null,
            forecastRangeHigh: 225,
          }),
        ),
      );
      const halfLowOnlyId = `${USER_A_UID}__${INDICATOR_ID}__2099-01-half-low-only`;
      await assertFails(
        setDoc(
          doc(userADb, 'pre_release_forecasts', halfLowOnlyId),
          buildDraftPayload({
            id: halfLowOnlyId,
            forecastValue: null,
            forecastRangeLow: 185,
            forecastRangeHigh: null,
          }),
        ),
      );
      const halfHighOnlyId = `${USER_A_UID}__${INDICATOR_ID}__2099-01-half-high-only`;
      await assertFails(
        setDoc(
          doc(userADb, 'pre_release_forecasts', halfHighOnlyId),
          buildDraftPayload({
            id: halfHighOnlyId,
            forecastValue: null,
            forecastRangeLow: null,
            forecastRangeHigh: 225,
          }),
        ),
      );

      // 3. Inverted ranges rejected on create (with and without point value)
      const invertedWithPointId = `${USER_A_UID}__${INDICATOR_ID}__2099-01-inv-pt`;
      await assertFails(
        setDoc(
          doc(userADb, 'pre_release_forecasts', invertedWithPointId),
          buildDraftPayload({
            id: invertedWithPointId,
            forecastValue: 205,
            forecastRangeLow: 225,
            forecastRangeHigh: 185,
          }),
        ),
      );
      const invertedRangeOnlyId = `${USER_A_UID}__${INDICATOR_ID}__2099-01-inv-only`;
      await assertFails(
        setDoc(
          doc(userADb, 'pre_release_forecasts', invertedRangeOnlyId),
          buildDraftPayload({
            id: invertedRangeOnlyId,
            forecastValue: null,
            forecastRangeLow: 225,
            forecastRangeHigh: 185,
          }),
        ),
      );

      // 4. Point forecast outside supplied range rejected on create
      const pointBelowRangeId = `${USER_A_UID}__${INDICATOR_ID}__2099-01-pt-low`;
      await assertFails(
        setDoc(
          doc(userADb, 'pre_release_forecasts', pointBelowRangeId),
          buildDraftPayload({
            id: pointBelowRangeId,
            forecastValue: 180,
            forecastRangeLow: 185,
            forecastRangeHigh: 225,
          }),
        ),
      );
      const pointAboveRangeId = `${USER_A_UID}__${INDICATOR_ID}__2099-01-pt-high`;
      await assertFails(
        setDoc(
          doc(userADb, 'pre_release_forecasts', pointAboveRangeId),
          buildDraftPayload({
            id: pointAboveRangeId,
            forecastValue: 230,
            forecastRangeLow: 185,
            forecastRangeHigh: 225,
          }),
        ),
      );

      // 5. Valid point-only, range-only, inclusive-bound, and numeric-zero forecasts succeed
      const pointOnlyId = `${USER_A_UID}__${INDICATOR_ID}__2099-01-point-only`;
      const pointOnlyRef = doc(userADb, 'pre_release_forecasts', pointOnlyId);
      await assertSucceeds(
        setDoc(
          pointOnlyRef,
          buildDraftPayload({
            id: pointOnlyId,
            forecastValue: 205,
            forecastRangeLow: null,
            forecastRangeHigh: null,
          }),
        ),
      );

      const zeroPointOnlyId = `${USER_A_UID}__${INDICATOR_ID}__2099-01-zero-pt`;
      await assertSucceeds(
        setDoc(
          doc(userADb, 'pre_release_forecasts', zeroPointOnlyId),
          buildDraftPayload({
            id: zeroPointOnlyId,
            forecastValue: 0,
            forecastRangeLow: null,
            forecastRangeHigh: null,
          }),
        ),
      );

      const rangeOnlyId = `${USER_A_UID}__${INDICATOR_ID}__2099-01-range-only`;
      await assertSucceeds(
        setDoc(
          doc(userADb, 'pre_release_forecasts', rangeOnlyId),
          buildDraftPayload({
            id: rangeOnlyId,
            forecastValue: null,
            forecastRangeLow: 185,
            forecastRangeHigh: 225,
          }),
        ),
      );

      const zeroRangeOnlyId = `${USER_A_UID}__${INDICATOR_ID}__2099-01-zero-range`;
      await assertSucceeds(
        setDoc(
          doc(userADb, 'pre_release_forecasts', zeroRangeOnlyId),
          buildDraftPayload({
            id: zeroRangeOnlyId,
            forecastValue: null,
            forecastRangeLow: 0,
            forecastRangeHigh: 0,
          }),
        ),
      );

      const zeroPointAndRangeId = `${USER_A_UID}__${INDICATOR_ID}__2099-01-zero-both`;
      await assertSucceeds(
        setDoc(
          doc(userADb, 'pre_release_forecasts', zeroPointAndRangeId),
          buildDraftPayload({
            id: zeroPointAndRangeId,
            forecastValue: 0,
            forecastRangeLow: 0,
            forecastRangeHigh: 0,
          }),
        ),
      );

      const lowerBoundId = `${USER_A_UID}__${INDICATOR_ID}__2099-01-low-bound`;
      await assertSucceeds(
        setDoc(
          doc(userADb, 'pre_release_forecasts', lowerBoundId),
          buildDraftPayload({
            id: lowerBoundId,
            forecastValue: 185,
            forecastRangeLow: 185,
            forecastRangeHigh: 225,
          }),
        ),
      );

      const upperBoundId = `${USER_A_UID}__${INDICATOR_ID}__2099-01-high-bound`;
      await assertSucceeds(
        setDoc(
          doc(userADb, 'pre_release_forecasts', upperBoundId),
          buildDraftPayload({
            id: upperBoundId,
            forecastValue: 225,
            forecastRangeLow: 185,
            forecastRangeHigh: 225,
          }),
        ),
      );

      // 6. Draft updates enforce the same bounds and preserve valid transitions
      const editableDraftRef = doc(userADb, 'pre_release_forecasts', draftId);
      await assertSucceeds(setDoc(editableDraftRef, buildDraftPayload()));

      await assertFails(
        updateDoc(editableDraftRef, {
          forecastValue: null,
          forecastRangeLow: null,
          forecastRangeHigh: null,
          updatedAt: serverTimestamp(),
        }),
      );
      await assertFails(
        updateDoc(editableDraftRef, {
          forecastRangeHigh: null,
          updatedAt: serverTimestamp(),
        }),
      );
      await assertFails(
        updateDoc(editableDraftRef, {
          forecastRangeLow: 230,
          forecastRangeHigh: 220,
          updatedAt: serverTimestamp(),
        }),
      );
      await assertFails(
        updateDoc(editableDraftRef, {
          forecastValue: 230,
          updatedAt: serverTimestamp(),
        }),
      );
      await assertFails(
        updateDoc(editableDraftRef, {
          forecastRangeLow: 210,
          forecastRangeHigh: 230,
          updatedAt: serverTimestamp(),
        }),
      );

      // Valid draft transitions: point+range -> range-only -> point-only
      await assertSucceeds(
        updateDoc(editableDraftRef, {
          forecastValue: null,
          updatedAt: serverTimestamp(),
        }),
      );
      await assertSucceeds(
        updateDoc(editableDraftRef, {
          forecastValue: 205,
          forecastRangeLow: null,
          forecastRangeHigh: null,
          updatedAt: serverTimestamp(),
        }),
      );

      // Valid lock of a point-only forecast still succeeds
      await assertSucceeds(
        updateDoc(pointOnlyRef, {
          lockState: 'locked',
          lockedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );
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

    it('enforces F-07 release publication provenance, non-future sourcePublishedUtc, server-time collectedUtc, and matching parent/revision metadata', async () => {
      const adminDb = verifiedAuth(ADMIN_UID, 'admin@example.com').firestore();
      const pastPublished = Timestamp.fromDate(new Date('2026-12-04T13:30:00Z'));
      const altPastPublished = Timestamp.fromDate(new Date('2026-12-03T13:30:00Z'));
      const futurePublished = Timestamp.fromMillis(Date.now() + 86_400_000);
      const backdatedCollected = Timestamp.fromDate(new Date('2026-12-04T13:35:00Z'));
      const validSourceUrl = 'https://www.bls.gov/news.release/empsit.nr0.htm';
      const altSourceUrl = 'https://www.bls.gov/news.release/archives/empsit_12042026.htm';

      const baseScheduled = (id: string, overrides: Record<string, unknown> = {}) => ({
        id,
        indicatorId: INDICATOR_ID,
        indicatorCode: 'NFP',
        referencePeriod: '2027-02',
        scheduledReleaseUtc: Timestamp.fromDate(new Date('2027-02-05T13:30:00Z')),
        sourcePublishedUtc: null,
        collectedUtc: null,
        actualValue: null,
        revisedFromValue: null,
        revisionNumber: 0,
        latestRevisionId: null,
        unitLabel: 'Thousands of Jobs (MoM)',
        releaseStatus: 'scheduled',
        sourceUrl: null,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        ...overrides,
      });

      // 1. Scheduled create remains valid with null provenance fields; future sourcePublishedUtc rejected
      await assertSucceeds(
        setDoc(doc(adminDb, 'economic_releases', 'usd-nfp__2027-02-sched'), baseScheduled('usd-nfp__2027-02-sched')),
      );
      await assertFails(
        setDoc(
          doc(adminDb, 'economic_releases', 'usd-nfp__2027-02-sched-fut'),
          baseScheduled('usd-nfp__2027-02-sched-fut', { sourcePublishedUtc: futurePublished }),
        ),
      );

      // 2. Direct 'released' create rejects missing provenance, backdated collectedUtc, and future sourcePublishedUtc
      const releasedCreateInvalidCases: Array<Record<string, unknown>> = [
        { sourceUrl: null },
        { sourcePublishedUtc: null },
        { collectedUtc: null },
        { collectedUtc: backdatedCollected },
        { sourcePublishedUtc: futurePublished },
      ];
      for (let i = 0; i < releasedCreateInvalidCases.length; i += 1) {
        const badId = `usd-nfp__2026-09-rel-bad-${i}`;
        await assertFails(
          setDoc(
            doc(adminDb, 'economic_releases', badId),
            baseScheduled(badId, {
              referencePeriod: '2026-09',
              releaseStatus: 'released',
              actualValue: 185,
              sourceUrl: validSourceUrl,
              sourcePublishedUtc: pastPublished,
              collectedUtc: serverTimestamp(),
              ...releasedCreateInvalidCases[i],
            }),
          ),
        );
      }

      // Direct 'released' create succeeds with full valid provenance and server-time collectedUtc
      await assertSucceeds(
        setDoc(
          doc(adminDb, 'economic_releases', 'usd-nfp__2026-09-rel-ok'),
          baseScheduled('usd-nfp__2026-09-rel-ok', {
            referencePeriod: '2026-09',
            releaseStatus: 'released',
            actualValue: 185,
            sourceUrl: validSourceUrl,
            sourcePublishedUtc: pastPublished,
            collectedUtc: serverTimestamp(),
          }),
        ),
      );

      // 3. Action 2 (scheduled -> missing) requires collectedUtc == request.time
      const missingReleaseRef = doc(adminDb, 'economic_releases', RELEASE_MISSING_ACTUAL_ID);
      await assertFails(
        updateDoc(missingReleaseRef, {
          releaseStatus: 'missing',
          collectedUtc: backdatedCollected,
          updatedAt: serverTimestamp(),
        }),
      );
      await assertSucceeds(
        updateDoc(missingReleaseRef, {
          releaseStatus: 'missing',
          collectedUtc: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );

      // 4. Action 1 (missing -> released) enforces non-null sourceUrl/sourcePublishedUtc, non-future sourcePublishedUtc, and server-time collectedUtc
      const action1InvalidCases: Array<Record<string, unknown>> = [
        { sourceUrl: null },
        { sourcePublishedUtc: null },
        { sourcePublishedUtc: futurePublished },
        { collectedUtc: backdatedCollected },
      ];
      for (const patchOverride of action1InvalidCases) {
        await assertFails(
          updateDoc(missingReleaseRef, {
            actualValue: 192,
            sourcePublishedUtc: pastPublished,
            collectedUtc: serverTimestamp(),
            releaseStatus: 'released',
            sourceUrl: validSourceUrl,
            updatedAt: serverTimestamp(),
            ...patchOverride,
          }),
        );
      }

      // 5. Action 3 atomic revision rejects provenance violations and parent/revision metadata mismatches
      const releaseRef = doc(adminDb, 'economic_releases', RELEASE_ID);
      const tryRevBatch = async (
        revId: string,
        parentOverrides: Record<string, unknown> = {},
        revOverrides: Record<string, unknown> = {},
      ) => {
        const batch = writeBatch(adminDb);
        batch.update(releaseRef, {
          actualValue: 222,
          revisedFromValue: 215,
          revisionNumber: 1,
          latestRevisionId: revId,
          releaseStatus: 'revised',
          sourcePublishedUtc: pastPublished,
          collectedUtc: serverTimestamp(),
          sourceUrl: validSourceUrl,
          updatedAt: serverTimestamp(),
          ...parentOverrides,
        });
        batch.set(doc(adminDb, 'economic_releases', RELEASE_ID, 'revisions', revId), {
          id: revId,
          releaseId: RELEASE_ID,
          indicatorId: INDICATOR_ID,
          revisionNumber: 1,
          previousValue: 215,
          newValue: 222,
          sourcePublishedUtc: pastPublished,
          collectedUtc: serverTimestamp(),
          sourceUrl: validSourceUrl,
          revisionNote: 'Official revision check.',
          createdAt: serverTimestamp(),
          ...revOverrides,
        });
        return batch.commit();
      };

      await assertFails(tryRevBatch('rev-f07-future-pub', { sourcePublishedUtc: futurePublished }, { sourcePublishedUtc: futurePublished }));
      await assertFails(tryRevBatch('rev-f07-parent-collected', { collectedUtc: backdatedCollected }, {}));
      await assertFails(tryRevBatch('rev-f07-rev-collected', {}, { collectedUtc: backdatedCollected }));
      await assertFails(tryRevBatch('rev-f07-null-url', { sourceUrl: null }, {}));
      await assertFails(tryRevBatch('rev-f07-null-pub', { sourcePublishedUtc: null }, {}));
      await assertFails(tryRevBatch('rev-f07-mismatch-pub', {}, { sourcePublishedUtc: altPastPublished }));
      await assertFails(tryRevBatch('rev-f07-mismatch-url', {}, { sourceUrl: altSourceUrl }));
      await assertFails(tryRevBatch('rev-f07-mismatch-ind', {}, { indicatorId: INDICATOR_CPI_ID }));

      // Valid atomic revision succeeds
      await assertSucceeds(tryRevBatch('rev-f07-valid'));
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

    it('enforces F-08 market snapshot integrity: server-time collectedUtc, non-future releaseTimestampUtc, matching release indicatorId, canonical IDs, and immutable provenance updates', async () => {
      const userADb = verifiedAuth(USER_A_UID, 'usera@example.com').firestore();
      const adminDb = verifiedAuth(ADMIN_UID, 'admin@example.com').firestore();
      const pastReleaseTs = Timestamp.fromDate(new Date('2026-11-06T13:30:00Z'));
      const backdatedCollected = Timestamp.fromDate(new Date('2026-11-06T13:35:00Z'));
      const futureReleaseTs = Timestamp.fromMillis(Date.now() + 86_400_000);

      const sharedId = `${RELEASE_ID}__USDCAD`;
      const personalId = `${USER_A_UID}__${RELEASE_ID}__USDCAD`;

      const buildShared = (id = sharedId, overrides: Record<string, unknown> = {}) => ({
        id,
        ownerUid: null,
        releaseId: RELEASE_ID,
        indicatorId: INDICATOR_ID,
        pairSymbol: 'USDCAD',
        verificationStatus: 'admin_verified',
        sourceName: 'Verified Reference Feed',
        sourceUrl: 'https://example.org/usdcad-f08',
        releaseTimestampUtc: pastReleaseTs,
        collectedUtc: serverTimestamp(),
        priceAtRelease: 1.352,
        priceAt15m: null,
        priceAt30m: null,
        priceAt1h: null,
        priceAt4h: null,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        ...overrides,
      });

      const buildPersonal = (id = personalId, overrides: Record<string, unknown> = {}) => ({
        id,
        ownerUid: USER_A_UID,
        releaseId: RELEASE_ID,
        indicatorId: INDICATOR_ID,
        pairSymbol: 'USDCAD',
        verificationStatus: 'personal_unverified',
        sourceName: 'Researcher A Feed',
        sourceUrl: 'https://example.org/usdcad-personal-f08',
        releaseTimestampUtc: pastReleaseTs,
        collectedUtc: serverTimestamp(),
        priceAtRelease: 1.3525,
        priceAt15m: null,
        priceAt30m: null,
        priceAt1h: null,
        priceAt4h: null,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        ...overrides,
      });

      // 1. Backdated collectedUtc rejected on create (shared & personal)
      await assertFails(
        setDoc(doc(adminDb, 'shared_market_snapshots', sharedId), buildShared(sharedId, { collectedUtc: backdatedCollected })),
      );
      await assertFails(
        setDoc(doc(userADb, 'personal_market_snapshots', personalId), buildPersonal(personalId, { collectedUtc: backdatedCollected })),
      );

      // 2. Future releaseTimestampUtc rejected on create (shared & personal)
      await assertFails(
        setDoc(doc(adminDb, 'shared_market_snapshots', sharedId), buildShared(sharedId, { releaseTimestampUtc: futureReleaseTs })),
      );
      await assertFails(
        setDoc(doc(userADb, 'personal_market_snapshots', personalId), buildPersonal(personalId, { releaseTimestampUtc: futureReleaseTs })),
      );

      // 3. Mismatched indicatorId against referenced economic release rejected (shared & personal)
      await assertFails(
        setDoc(doc(adminDb, 'shared_market_snapshots', sharedId), buildShared(sharedId, { indicatorId: INDICATOR_CPI_ID })),
      );
      await assertFails(
        setDoc(doc(userADb, 'personal_market_snapshots', personalId), buildPersonal(personalId, { indicatorId: INDICATOR_CPI_ID })),
      );

      // 4. Non-canonical snapshot IDs rejected (shared & personal)
      const badSharedIds = ['custom-shared-id', `${RELEASE_ID}__USDCHF`, `${USER_A_UID}__${RELEASE_ID}__USDCAD`];
      for (const badId of badSharedIds) {
        await assertFails(
          setDoc(doc(adminDb, 'shared_market_snapshots', badId), buildShared(badId)),
        );
      }
      const badPersonalIds = ['custom-personal-id', `${RELEASE_ID}__USDCAD`, `${USER_B_UID}__${RELEASE_ID}__USDCAD`, `${USER_A_UID}__${RELEASE_ID}__USDCHF`];
      for (const badId of badPersonalIds) {
        await assertFails(
          setDoc(doc(userADb, 'personal_market_snapshots', badId), buildPersonal(badId)),
        );
      }

      // 5. Valid canonical creates succeed (shared & personal)
      const sharedRef = doc(adminDb, 'shared_market_snapshots', sharedId);
      const personalRef = doc(userADb, 'personal_market_snapshots', personalId);
      await assertSucceeds(setDoc(sharedRef, buildShared()));
      await assertSucceeds(setDoc(personalRef, buildPersonal()));

      // Ensure serverTimestamp() advances beyond creation time so collectedUtc mutation is detected reliably
      await new Promise((resolve) => setTimeout(resolve, 15));

      // 6. Provenance, metadata, and unauthorized extra-field updates rejected (shared & personal)
      const forbiddenUpdatePatches: Array<Record<string, unknown>> = [
        { sourceName: 'Tampered Source' },
        { sourceUrl: 'https://example.org/tampered' },
        { releaseTimestampUtc: backdatedCollected },
        { collectedUtc: serverTimestamp() },
        { collectedUtc: backdatedCollected },
        { extraField: true },
      ];
      for (const patch of forbiddenUpdatePatches) {
        await assertFails(updateDoc(sharedRef, { ...patch, updatedAt: serverTimestamp() }));
        await assertFails(updateDoc(personalRef, { ...patch, updatedAt: serverTimestamp() }));
      }

      // 7. Legitimate null-only price-slot backfill updates succeed (shared & personal)
      await assertSucceeds(
        updateDoc(sharedRef, { priceAt15m: 1.3535, updatedAt: serverTimestamp() }),
      );
      await assertSucceeds(
        updateDoc(personalRef, { priceAt15m: 1.354, updatedAt: serverTimestamp() }),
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

      const validVerifiedId = `${lockedForecastId}__rev0__15m`;
      await assertSucceeds(
        setDoc(doc(adminDb, 'verified_outcomes', validVerifiedId), {
          id: validVerifiedId,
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
        updateDoc(doc(adminDb, 'verified_outcomes', validVerifiedId), {
          economicOutcome: 'incorrect',
        }),
      );
      await assertFails(deleteDoc(doc(adminDb, 'verified_outcomes', validVerifiedId)));

      // Cannot omit economicErrorAmount on correct/incorrect economicOutcome
      await assertFails(
        setDoc(doc(userADb, 'personal_evaluations', `${lockedForecastId}__rev0__15m`), {
          id: `${lockedForecastId}__rev0__15m`,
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
        setDoc(doc(userADb, 'personal_evaluations', `${lockedForecastId}__rev0__15m`), {
          id: `${lockedForecastId}__rev0__15m`,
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
        setDoc(doc(userADb, 'personal_evaluations', `${lockedForecastMissingReleaseId}__rev0__15m`), {
          id: `${lockedForecastMissingReleaseId}__rev0__15m`,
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
        setDoc(doc(userADb, 'personal_evaluations', `${lockedForecastId}__rev0__15m`), {
          id: `${lockedForecastId}__rev0__15m`,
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

      // Valid personal_evaluations against shared_market_snapshots succeeds (30m canonical ID)
      const validSharedEvalId = `${lockedForecastId}__rev0__30m`;
      await assertSucceeds(
        setDoc(doc(userADb, 'personal_evaluations', validSharedEvalId), {
          id: validSharedEvalId,
          ownerUid: USER_A_UID,
          forecastId: lockedForecastId,
          releaseId: RELEASE_ID,
          snapshotSource: 'shared',
          snapshotId: SHARED_SNAPSHOT_ID,
          indicatorId: INDICATOR_ID,
          evaluationHorizon: '30m',
          economicOutcome: 'correct',
          usdReactionOutcome: 'correct',
          economicErrorAmount: 10,
          usdHorizonChangePct: 0.432,
          verificationTier: 'personal_unverified',
          evaluationSource: 'client_browser',
          evaluatedAt: serverTimestamp(),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );

      // Valid personal_evaluations against personal_market_snapshots succeeds (15m canonical ID)
      const validPersonalEvalId = `${lockedForecastId}__rev0__15m`;
      await assertSucceeds(
        setDoc(doc(userADb, 'personal_evaluations', validPersonalEvalId), {
          id: validPersonalEvalId,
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
        updateDoc(doc(userADb, 'personal_evaluations', validSharedEvalId), {
          economicOutcome: 'incorrect',
        }),
      );
      await assertFails(deleteDoc(doc(userADb, 'personal_evaluations', validSharedEvalId)));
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
        setDoc(doc(userBDb, 'personal_evaluations', `${lockedForecastId}__rev1__30m`), {
          id: `${lockedForecastId}__rev1__30m`,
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
        setDoc(doc(userBDb, 'personal_evaluations', `${lockedForecastId}__rev1__30m`), {
          id: `${lockedForecastId}__rev1__30m`,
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

    it('hardens /personal_evaluations against fabricated economic/USD outcomes, calculation mismatches, premature horizons, and invalid snapshots on pending/inconclusive records', async () => {
      const userADb = verifiedAuth(USER_A_UID, 'usera@example.com').firestore();
      const fixedPast = Timestamp.fromDate(new Date('2026-11-05T12:00:00Z'));
      const releaseUtc = Timestamp.fromDate(new Date('2026-11-06T13:30:00Z'));
      const recentReleaseUtc = Timestamp.fromMillis(Date.now() - 5 * 60_000); // 5m ago (< 15m horizon)

      const pointExactForecastId = `${USER_A_UID}__${INDICATOR_ID}__2026-11-point-exact`;
      const pointMissForecastId = `${USER_A_UID}__${INDICATOR_ID}__2026-11-point-miss`;
      const halfRangeForecastId = `${USER_A_UID}__${INDICATOR_ID}__2026-11-half-range`;
      const invertedRangeForecastId = `${USER_A_UID}__${INDICATOR_ID}__2026-11-inv-range`;
      const flatBullishForecastId = `${USER_A_UID}__${INDICATOR_ID}__2026-11-flat-bull`;
      const flatNeutralForecastId = `${USER_A_UID}__${INDICATOR_ID}__2026-11-flat-neut`;
      const flatSnapshotId = `${RELEASE_ID}__USDCAD`;
      const cpiSharedSnapId = `usd-cpi-core__2026-11__DXY`;
      const cpiReleaseId = `usd-cpi-core__2026-11`;
      const userBSnapshotId = `${USER_B_UID}__${RELEASE_ID}__USDJPY`;
      const recentReleaseId = `${INDICATOR_ID}__2026-12-recent`;
      const recentForecastId = `${USER_A_UID}__${INDICATOR_ID}__2026-12-recent`;
      const recentSnapshotId = `${recentReleaseId}__DXY`;
      const backdatedSnapshotId = `${USER_A_UID}__${recentReleaseId}__EURUSD`;

      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        const db = ctx.firestore();

        await setDoc(doc(db, 'pre_release_forecasts', pointExactForecastId), {
          id: pointExactForecastId,
          ownerUid: USER_A_UID,
          indicatorId: INDICATOR_ID,
          releaseId: RELEASE_ID,
          referencePeriod: '2026-11',
          forecastValue: 215,
          forecastRangeLow: null,
          forecastRangeHigh: null,
          economicBias: 'inline',
          usdDirectionPrediction: 'bullish',
          usdPairScope: 'DXY',
          confidenceNote: 'Exact point match test.',
          lockState: 'locked',
          createdAt: fixedPast,
          updatedAt: fixedPast,
          lockedAt: fixedPast,
        });

        await setDoc(doc(db, 'pre_release_forecasts', pointMissForecastId), {
          id: pointMissForecastId,
          ownerUid: USER_A_UID,
          indicatorId: INDICATOR_ID,
          releaseId: RELEASE_ID,
          referencePeriod: '2026-11',
          forecastValue: 190,
          forecastRangeLow: null,
          forecastRangeHigh: null,
          economicBias: 'below_consensus',
          usdDirectionPrediction: 'bullish',
          usdPairScope: 'DXY',
          confidenceNote: 'Point-only miss forecast test.',
          lockState: 'locked',
          createdAt: fixedPast,
          updatedAt: fixedPast,
          lockedAt: fixedPast,
        });

        await setDoc(doc(db, 'pre_release_forecasts', halfRangeForecastId), {
          id: halfRangeForecastId,
          ownerUid: USER_A_UID,
          indicatorId: INDICATOR_ID,
          releaseId: RELEASE_ID,
          referencePeriod: '2026-11',
          forecastValue: 205,
          forecastRangeLow: 190,
          forecastRangeHigh: null,
          economicBias: 'above_consensus',
          usdDirectionPrediction: 'bullish',
          usdPairScope: 'DXY',
          confidenceNote: 'Half-range forecast.',
          lockState: 'locked',
          createdAt: fixedPast,
          updatedAt: fixedPast,
          lockedAt: fixedPast,
        });

        await setDoc(doc(db, 'pre_release_forecasts', invertedRangeForecastId), {
          id: invertedRangeForecastId,
          ownerUid: USER_A_UID,
          indicatorId: INDICATOR_ID,
          releaseId: RELEASE_ID,
          referencePeriod: '2026-11',
          forecastValue: 205,
          forecastRangeLow: 230,
          forecastRangeHigh: 190,
          economicBias: 'above_consensus',
          usdDirectionPrediction: 'bullish',
          usdPairScope: 'DXY',
          confidenceNote: 'Inverted-range forecast.',
          lockState: 'locked',
          createdAt: fixedPast,
          updatedAt: fixedPast,
          lockedAt: fixedPast,
        });

        await setDoc(doc(db, 'pre_release_forecasts', flatBullishForecastId), {
          id: flatBullishForecastId,
          ownerUid: USER_A_UID,
          indicatorId: INDICATOR_ID,
          releaseId: RELEASE_ID,
          referencePeriod: '2026-11',
          forecastValue: 205,
          forecastRangeLow: 185,
          forecastRangeHigh: 225,
          economicBias: 'above_consensus',
          usdDirectionPrediction: 'bullish',
          usdPairScope: 'USDCAD',
          confidenceNote: 'Bullish forecast against flat move.',
          lockState: 'locked',
          createdAt: fixedPast,
          updatedAt: fixedPast,
          lockedAt: fixedPast,
        });

        await setDoc(doc(db, 'pre_release_forecasts', flatNeutralForecastId), {
          id: flatNeutralForecastId,
          ownerUid: USER_A_UID,
          indicatorId: INDICATOR_ID,
          releaseId: RELEASE_ID,
          referencePeriod: '2026-11',
          forecastValue: 205,
          forecastRangeLow: 185,
          forecastRangeHigh: 225,
          economicBias: 'above_consensus',
          usdDirectionPrediction: 'neutral',
          usdPairScope: 'USDCAD',
          confidenceNote: 'Neutral forecast against flat move.',
          lockState: 'locked',
          createdAt: fixedPast,
          updatedAt: fixedPast,
          lockedAt: fixedPast,
        });

        await setDoc(doc(db, 'shared_market_snapshots', flatSnapshotId), {
          id: flatSnapshotId,
          ownerUid: null,
          releaseId: RELEASE_ID,
          indicatorId: INDICATOR_ID,
          pairSymbol: 'USDCAD',
          verificationStatus: 'admin_verified',
          sourceName: 'Verified Reference Feed',
          sourceUrl: 'https://example.org/usdcad-2026-11',
          releaseTimestampUtc: releaseUtc,
          collectedUtc: releaseUtc,
          priceAtRelease: 1.39,
          priceAt15m: 1.39,
          priceAt30m: 1.39,
          priceAt1h: 1.39,
          priceAt4h: 1.39,
          createdAt: fixedPast,
          updatedAt: fixedPast,
        });

        await setDoc(doc(db, 'economic_releases', cpiReleaseId), {
          id: cpiReleaseId,
          indicatorId: INDICATOR_CPI_ID,
          indicatorCode: 'CPI-CORE',
          referencePeriod: '2026-11',
          scheduledReleaseUtc: releaseUtc,
          sourcePublishedUtc: releaseUtc,
          collectedUtc: releaseUtc,
          actualValue: 0.3,
          revisedFromValue: null,
          revisionNumber: 0,
          latestRevisionId: null,
          unitLabel: '% Change (MoM)',
          releaseStatus: 'released',
          sourceUrl: 'https://www.bls.gov/news.release/cpi.nr0.htm',
          createdAt: fixedPast,
          updatedAt: fixedPast,
        });

        await setDoc(doc(db, 'shared_market_snapshots', cpiSharedSnapId), {
          id: cpiSharedSnapId,
          ownerUid: null,
          releaseId: cpiReleaseId,
          indicatorId: INDICATOR_CPI_ID,
          pairSymbol: 'DXY',
          verificationStatus: 'admin_verified',
          sourceName: 'Verified Reference Feed',
          sourceUrl: 'https://example.org/dxy-cpi-core',
          releaseTimestampUtc: releaseUtc,
          collectedUtc: releaseUtc,
          priceAtRelease: 104.25,
          priceAt15m: 104.62,
          priceAt30m: null,
          priceAt1h: null,
          priceAt4h: null,
          createdAt: fixedPast,
          updatedAt: fixedPast,
        });

        await setDoc(doc(db, 'personal_market_snapshots', userBSnapshotId), {
          id: userBSnapshotId,
          ownerUid: USER_B_UID,
          releaseId: RELEASE_ID,
          indicatorId: INDICATOR_ID,
          pairSymbol: 'USDJPY',
          verificationStatus: 'personal_unverified',
          sourceName: 'User B Feed',
          sourceUrl: 'https://example.org/userb-usdjpy',
          releaseTimestampUtc: releaseUtc,
          collectedUtc: releaseUtc,
          priceAtRelease: 152.4,
          priceAt15m: null,
          priceAt30m: null,
          priceAt1h: null,
          priceAt4h: null,
          createdAt: fixedPast,
          updatedAt: fixedPast,
        });

        await setDoc(doc(db, 'economic_releases', recentReleaseId), {
          id: recentReleaseId,
          indicatorId: INDICATOR_ID,
          indicatorCode: 'NFP',
          referencePeriod: '2026-12-recent',
          scheduledReleaseUtc: recentReleaseUtc,
          sourcePublishedUtc: recentReleaseUtc,
          collectedUtc: recentReleaseUtc,
          actualValue: 220,
          revisedFromValue: null,
          revisionNumber: 0,
          latestRevisionId: null,
          unitLabel: 'Thousands of Jobs (MoM)',
          releaseStatus: 'released',
          sourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
          createdAt: fixedPast,
          updatedAt: fixedPast,
        });

        await setDoc(doc(db, 'pre_release_forecasts', recentForecastId), {
          id: recentForecastId,
          ownerUid: USER_A_UID,
          indicatorId: INDICATOR_ID,
          releaseId: recentReleaseId,
          referencePeriod: '2026-12-recent',
          forecastValue: 210,
          forecastRangeLow: 195,
          forecastRangeHigh: 225,
          economicBias: 'above_consensus',
          usdDirectionPrediction: 'bullish',
          usdPairScope: 'DXY',
          confidenceNote: 'Recent release premature horizon check.',
          lockState: 'locked',
          createdAt: fixedPast,
          updatedAt: fixedPast,
          lockedAt: fixedPast,
        });

        await setDoc(doc(db, 'shared_market_snapshots', recentSnapshotId), {
          id: recentSnapshotId,
          ownerUid: null,
          releaseId: recentReleaseId,
          indicatorId: INDICATOR_ID,
          pairSymbol: 'DXY',
          verificationStatus: 'admin_verified',
          sourceName: 'Verified Reference Feed',
          sourceUrl: 'https://example.org/dxy-recent',
          releaseTimestampUtc: recentReleaseUtc,
          collectedUtc: recentReleaseUtc,
          priceAtRelease: 105.0,
          priceAt15m: 105.5,
          priceAt30m: 105.6,
          priceAt1h: 105.7,
          priceAt4h: 105.8,
          createdAt: fixedPast,
          updatedAt: fixedPast,
        });

        await setDoc(doc(db, 'personal_market_snapshots', backdatedSnapshotId), {
          id: backdatedSnapshotId,
          ownerUid: USER_A_UID,
          releaseId: recentReleaseId,
          indicatorId: INDICATOR_ID,
          pairSymbol: 'EURUSD',
          verificationStatus: 'personal_unverified',
          sourceName: 'Backdated Attempt Log',
          sourceUrl: 'https://example.org/backdated-eurusd',
          releaseTimestampUtc: releaseUtc, // artificially backdated before recentReleaseUtc
          collectedUtc: releaseUtc,
          priceAtRelease: 1.08,
          priceAt15m: 1.07,
          priceAt30m: null,
          priceAt1h: null,
          priceAt4h: null,
          createdAt: fixedPast,
          updatedAt: fixedPast,
        });
      });

      const baseEval = (overrides: Record<string, unknown> = {}) => ({
        id: 'adv-eval',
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
        ...overrides,
      });

      // A) Economic forecast validation
      // 1. Fabricated economicErrorAmount (99 instead of 215 - 205 = 10)
      await assertFails(
        setDoc(
          doc(userADb, 'personal_evaluations', `${lockedForecastId}__rev0__15m`),
          baseEval({ id: `${lockedForecastId}__rev0__15m`, economicErrorAmount: 99 }),
        ),
      );

      // 2. In-range forecast (215 in [185, 225]) falsely marked 'incorrect'
      await assertFails(
        setDoc(
          doc(userADb, 'personal_evaluations', `${lockedForecastId}__rev0__15m`),
          baseEval({ id: `${lockedForecastId}__rev0__15m`, economicOutcome: 'incorrect' }),
        ),
      );

      // 3. Out-of-range forecast (180..210 vs actual 215) falsely marked 'correct'
      const tightRangeForecastId = `${USER_A_UID}__${INDICATOR_ID}__2026-11-tight`;
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        await setDoc(doc(ctx.firestore(), 'pre_release_forecasts', tightRangeForecastId), {
          id: tightRangeForecastId,
          ownerUid: USER_A_UID,
          indicatorId: INDICATOR_ID,
          releaseId: RELEASE_ID,
          referencePeriod: '2026-11',
          forecastValue: 205,
          forecastRangeLow: 180,
          forecastRangeHigh: 210,
          economicBias: 'inline',
          usdDirectionPrediction: 'bullish',
          usdPairScope: 'DXY',
          confidenceNote: 'Tight range below actual.',
          lockState: 'locked',
          createdAt: fixedPast,
          updatedAt: fixedPast,
          lockedAt: fixedPast,
        });
      });
      await assertFails(
        setDoc(
          doc(userADb, 'personal_evaluations', `${tightRangeForecastId}__rev0__15m`),
          baseEval({
            id: `${tightRangeForecastId}__rev0__15m`,
            forecastId: tightRangeForecastId,
            economicOutcome: 'correct',
          }),
        ),
      );

      // 4. Half-range and inverted-range forecasts cannot claim 'correct' or 'incorrect'; must be 'inconclusive'
      await assertFails(
        setDoc(
          doc(userADb, 'personal_evaluations', `${halfRangeForecastId}__rev0__15m`),
          baseEval({
            id: `${halfRangeForecastId}__rev0__15m`,
            forecastId: halfRangeForecastId,
            economicOutcome: 'correct',
          }),
        ),
      );
      await assertFails(
        setDoc(
          doc(userADb, 'personal_evaluations', `${invertedRangeForecastId}__rev0__15m`),
          baseEval({
            id: `${invertedRangeForecastId}__rev0__15m`,
            forecastId: invertedRangeForecastId,
            economicOutcome: 'incorrect',
          }),
        ),
      );
      await assertSucceeds(
        setDoc(
          doc(userADb, 'personal_evaluations', `${halfRangeForecastId}__rev0__15m`),
          baseEval({
            id: `${halfRangeForecastId}__rev0__15m`,
            forecastId: halfRangeForecastId,
            economicOutcome: 'inconclusive',
            economicErrorAmount: 10,
          }),
        ),
      );

      // 5. Point forecast exact match (215 == 215) cannot be marked 'incorrect'; point miss (190 vs 215) succeeds 'incorrect'
      await assertFails(
        setDoc(
          doc(userADb, 'personal_evaluations', `${pointExactForecastId}__rev0__15m`),
          baseEval({
            id: `${pointExactForecastId}__rev0__15m`,
            forecastId: pointExactForecastId,
            economicOutcome: 'incorrect',
            economicErrorAmount: 0,
          }),
        ),
      );
      await assertSucceeds(
        setDoc(
          doc(userADb, 'personal_evaluations', `${pointExactForecastId}__rev0__15m`),
          baseEval({
            id: `${pointExactForecastId}__rev0__15m`,
            forecastId: pointExactForecastId,
            economicOutcome: 'correct',
            economicErrorAmount: 0,
          }),
        ),
      );
      await assertFails(
        setDoc(
          doc(userADb, 'personal_evaluations', `${pointMissForecastId}__rev0__15m`),
          baseEval({
            id: `${pointMissForecastId}__rev0__15m`,
            forecastId: pointMissForecastId,
            economicOutcome: 'maybe',
            economicErrorAmount: 25,
          }),
        ),
      );
      await assertFails(
        setDoc(
          doc(userADb, 'personal_evaluations', `${pointMissForecastId}__rev0__15m`),
          baseEval({
            id: `${pointMissForecastId}__rev0__15m`,
            forecastId: pointMissForecastId,
            economicOutcome: 'incorrect',
            economicErrorAmount: 25,
            tampered: true,
          }),
        ),
      );
      await assertFails(
        setDoc(
          doc(userADb, 'personal_evaluations', `${pointMissForecastId}__rev0__15m`),
          baseEval({
            id: `${pointMissForecastId}__rev0__15m`,
            forecastId: pointMissForecastId,
            economicOutcome: 'incorrect',
            economicErrorAmount: '25',
          }),
        ),
      );
      await assertFails(
        setDoc(
          doc(userADb, 'personal_evaluations', `${pointMissForecastId}__rev0__15m`),
          baseEval({
            id: `${pointMissForecastId}__rev0__15m`,
            forecastId: pointMissForecastId,
            snapshotSource: 'personal',
            snapshotId: PERSONAL_SNAPSHOT_A_ID,
            economicOutcome: 'incorrect',
            economicErrorAmount: 25,
            usdReactionOutcome: 'correct',
            usdHorizonChangePct: 2.0,
          }),
        ),
      );
      await assertSucceeds(
        setDoc(
          doc(userADb, 'personal_evaluations', `${pointMissForecastId}__rev0__15m`),
          baseEval({
            id: `${pointMissForecastId}__rev0__15m`,
            forecastId: pointMissForecastId,
            snapshotSource: 'personal',
            snapshotId: PERSONAL_SNAPSHOT_A_ID,
            economicOutcome: 'incorrect',
            economicErrorAmount: 25,
            usdReactionOutcome: 'correct',
            usdHorizonChangePct: 0.459,
          }),
        ),
      );

      // 6. Released indicator cannot claim economicOutcome 'pending' or 'inconclusive' (when scorable)
      await assertFails(
        setDoc(
          doc(userADb, 'personal_evaluations', `${lockedForecastId}__rev0__15m`),
          baseEval({
            id: `${lockedForecastId}__rev0__15m`,
            economicOutcome: 'pending',
            economicErrorAmount: null,
          }),
        ),
      );
      await assertFails(
        setDoc(
          doc(userADb, 'personal_evaluations', `${lockedForecastId}__rev0__15m`),
          baseEval({
            id: `${lockedForecastId}__rev0__15m`,
            economicOutcome: 'inconclusive',
            economicErrorAmount: null,
          }),
        ),
      );

      // 7. Scheduled release can be 'pending' with null error, cannot be 'correct'/'incorrect'
      await assertSucceeds(
        setDoc(
          doc(userADb, 'personal_evaluations', `${lockedForecastMissingReleaseId}__rev0__15m`),
          baseEval({
            id: `${lockedForecastMissingReleaseId}__rev0__15m`,
            forecastId: lockedForecastMissingReleaseId,
            releaseId: RELEASE_MISSING_ACTUAL_ID,
            snapshotId: null,
            economicOutcome: 'pending',
            usdReactionOutcome: 'pending',
            economicErrorAmount: null,
            usdHorizonChangePct: null,
          }),
        ),
      );

      // B) USD reaction validation
      // 1. Fabricated usdHorizonChangePct (2.5 or -0.355 instead of +0.355)
      await assertFails(
        setDoc(
          doc(userADb, 'personal_evaluations', `${lockedForecastId}__rev0__15m`),
          baseEval({ id: `${lockedForecastId}__rev0__15m`, usdHorizonChangePct: 2.5 }),
        ),
      );
      await assertFails(
        setDoc(
          doc(userADb, 'personal_evaluations', `${lockedForecastId}__rev0__15m`),
          baseEval({ id: `${lockedForecastId}__rev0__15m`, usdHorizonChangePct: -0.355 }),
        ),
      );

      // 2. Flat move (1.39 -> 1.39): bullish cannot claim 'correct'; neutral cannot claim 'incorrect'
      await assertFails(
        setDoc(
          doc(userADb, 'personal_evaluations', `${flatBullishForecastId}__rev0__15m`),
          baseEval({
            id: `${flatBullishForecastId}__rev0__15m`,
            forecastId: flatBullishForecastId,
            snapshotId: flatSnapshotId,
            usdReactionOutcome: 'correct',
            usdHorizonChangePct: 0,
          }),
        ),
      );
      await assertSucceeds(
        setDoc(
          doc(userADb, 'personal_evaluations', `${flatBullishForecastId}__rev0__15m`),
          baseEval({
            id: `${flatBullishForecastId}__rev0__15m`,
            forecastId: flatBullishForecastId,
            snapshotId: flatSnapshotId,
            usdReactionOutcome: 'incorrect',
            usdHorizonChangePct: 0,
          }),
        ),
      );
      await assertFails(
        setDoc(
          doc(userADb, 'personal_evaluations', `${flatNeutralForecastId}__rev0__15m`),
          baseEval({
            id: `${flatNeutralForecastId}__rev0__15m`,
            forecastId: flatNeutralForecastId,
            snapshotId: flatSnapshotId,
            usdReactionOutcome: 'incorrect',
            usdHorizonChangePct: 0,
          }),
        ),
      );

      // 3. Cannot claim 'inconclusive' when known pair has valid release & horizon prices
      await assertFails(
        setDoc(
          doc(userADb, 'personal_evaluations', `${lockedForecastId}__rev0__15m`),
          baseEval({
            id: `${lockedForecastId}__rev0__15m`,
            usdReactionOutcome: 'inconclusive',
            usdHorizonChangePct: null,
          }),
        ),
      );

      // C) Horizon timing against request.time (recentReleaseUtc = now - 5m)
      await assertFails(
        setDoc(
          doc(userADb, 'personal_evaluations', `${recentForecastId}__rev0__15m`),
          baseEval({
            id: `${recentForecastId}__rev0__15m`,
            forecastId: recentForecastId,
            releaseId: recentReleaseId,
            snapshotSource: 'shared',
            snapshotId: recentSnapshotId,
            evaluationHorizon: '15m',
            usdReactionOutcome: 'correct',
            usdHorizonChangePct: 0.476,
          }),
        ),
      );
      await assertFails(
        setDoc(
          doc(userADb, 'personal_evaluations', `${recentForecastId}__rev0__15m`),
          baseEval({
            id: `${recentForecastId}__rev0__15m`,
            forecastId: recentForecastId,
            releaseId: recentReleaseId,
            snapshotSource: 'personal',
            snapshotId: backdatedSnapshotId,
            evaluationHorizon: '15m',
            usdReactionOutcome: 'correct',
            usdHorizonChangePct: -0.926,
          }),
        ),
      );
      await assertFails(
        setDoc(
          doc(userADb, 'personal_evaluations', `${recentForecastId}__rev0__30m`),
          baseEval({
            id: `${recentForecastId}__rev0__30m`,
            forecastId: recentForecastId,
            releaseId: recentReleaseId,
            snapshotSource: 'shared',
            snapshotId: null,
            evaluationHorizon: '30m',
            usdReactionOutcome: 'inconclusive',
            usdHorizonChangePct: null,
          }),
        ),
      );
      await assertSucceeds(
        setDoc(
          doc(userADb, 'personal_evaluations', `${recentForecastId}__rev0__15m`),
          baseEval({
            id: `${recentForecastId}__rev0__15m`,
            forecastId: recentForecastId,
            releaseId: recentReleaseId,
            snapshotSource: 'shared',
            snapshotId: recentSnapshotId,
            evaluationHorizon: '15m',
            usdReactionOutcome: 'pending',
            usdHorizonChangePct: null,
          }),
        ),
      );

      // D) Snapshot validation even when usdReactionOutcome is 'pending' or 'inconclusive'
      await assertFails(
        setDoc(
          doc(userADb, 'personal_evaluations', `${lockedForecastId}__rev0__4h`),
          baseEval({
            id: `${lockedForecastId}__rev0__4h`,
            snapshotSource: 'personal',
            snapshotId: userBSnapshotId,
            evaluationHorizon: '4h',
            usdReactionOutcome: 'pending',
            usdHorizonChangePct: null,
          }),
        ),
      );
      await assertFails(
        setDoc(
          doc(userADb, 'personal_evaluations', `${lockedForecastId}__rev0__1h`),
          baseEval({
            id: `${lockedForecastId}__rev0__1h`,
            snapshotSource: 'personal',
            snapshotId: userBSnapshotId,
            evaluationHorizon: '1h',
            usdReactionOutcome: 'inconclusive',
            usdHorizonChangePct: null,
          }),
        ),
      );
      await assertFails(
        setDoc(
          doc(userADb, 'personal_evaluations', `${lockedForecastId}__rev0__1h`),
          baseEval({
            id: `${lockedForecastId}__rev0__1h`,
            snapshotSource: 'personal',
            snapshotId: `${USER_A_UID}__nonexistent_snap`,
            evaluationHorizon: '1h',
            usdReactionOutcome: 'inconclusive',
            usdHorizonChangePct: null,
          }),
        ),
      );
      await assertFails(
        setDoc(
          doc(userADb, 'personal_evaluations', `${lockedForecastId}__rev0__1h`),
          baseEval({
            id: `${lockedForecastId}__rev0__1h`,
            snapshotSource: 'shared',
            snapshotId: cpiSharedSnapId,
            evaluationHorizon: '1h',
            usdReactionOutcome: 'inconclusive',
            usdHorizonChangePct: null,
          }),
        ),
      );
      // Valid owned personal snapshot with null priceAt1h -> inconclusive succeeds
      await assertSucceeds(
        setDoc(
          doc(userADb, 'personal_evaluations', `${lockedForecastId}__rev0__1h`),
          baseEval({
            id: `${lockedForecastId}__rev0__1h`,
            snapshotSource: 'personal',
            snapshotId: PERSONAL_SNAPSHOT_A_ID,
            evaluationHorizon: '1h',
            usdReactionOutcome: 'inconclusive',
            usdHorizonChangePct: null,
          }),
        ),
      );

      // E) Worst-case 4h owned personal snapshot path (fabricated pct & premature 4h blocked, valid succeeds)
      const full4hPersonalSnapId = `${USER_A_UID}__${RELEASE_ID}__EURUSD`;
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        await setDoc(doc(ctx.firestore(), 'personal_market_snapshots', full4hPersonalSnapId), {
          id: full4hPersonalSnapId,
          ownerUid: USER_A_UID,
          releaseId: RELEASE_ID,
          indicatorId: INDICATOR_ID,
          pairSymbol: 'EURUSD',
          verificationStatus: 'personal_unverified',
          sourceName: 'Researcher 4h Desk',
          sourceUrl: 'https://example.org/eurusd-4h',
          releaseTimestampUtc: releaseUtc,
          collectedUtc: releaseUtc,
          priceAtRelease: 1.08,
          priceAt15m: 1.082,
          priceAt30m: 1.084,
          priceAt1h: 1.086,
          priceAt4h: 1.0908,
          createdAt: fixedPast,
          updatedAt: fixedPast,
        });
      });
      await assertFails(
        setDoc(
          doc(userADb, 'personal_evaluations', `${lockedForecastId}__rev0__4h`),
          baseEval({
            id: `${lockedForecastId}__rev0__4h`,
            snapshotSource: 'personal',
            snapshotId: full4hPersonalSnapId,
            evaluationHorizon: '4h',
            usdReactionOutcome: 'correct',
            usdHorizonChangePct: 2.0,
          }),
        ),
      );
      // EURUSD rising 1.08 -> 1.0908 (+1.0%) means USD weakened (bearish); bullish forecasts score 'incorrect'.
      await assertFails(
        setDoc(
          doc(userADb, 'personal_evaluations', `${lockedForecastId}__rev0__4h`),
          baseEval({
            id: `${lockedForecastId}__rev0__4h`,
            snapshotSource: 'personal',
            snapshotId: full4hPersonalSnapId,
            evaluationHorizon: '4h',
            usdReactionOutcome: 'correct',
            usdHorizonChangePct: 1.0,
          }),
        ),
      );
      await assertSucceeds(
        setDoc(
          doc(userADb, 'personal_evaluations', `${lockedForecastId}__rev0__4h`),
          baseEval({
            id: `${lockedForecastId}__rev0__4h`,
            snapshotSource: 'personal',
            snapshotId: full4hPersonalSnapId,
            evaluationHorizon: '4h',
            usdReactionOutcome: 'incorrect',
            usdHorizonChangePct: 1.0,
          }),
        ),
      );
      // Absolute worst-case expression path: point-only 'incorrect' + 4h owned personal snapshot
      await assertSucceeds(
        setDoc(
          doc(userADb, 'personal_evaluations', `${pointMissForecastId}__rev0__4h`),
          baseEval({
            id: `${pointMissForecastId}__rev0__4h`,
            forecastId: pointMissForecastId,
            snapshotSource: 'personal',
            snapshotId: full4hPersonalSnapId,
            evaluationHorizon: '4h',
            economicOutcome: 'incorrect',
            economicErrorAmount: 25,
            usdReactionOutcome: 'incorrect',
            usdHorizonChangePct: 1.0,
          }),
        ),
      );
      // Owned personal snapshot with pending outcome succeeds (skips duration calculation while enforcing ownership/links)
      await assertSucceeds(
        setDoc(
          doc(userADb, 'personal_evaluations', `${pointMissForecastId}__rev0__30m`),
          baseEval({
            id: `${pointMissForecastId}__rev0__30m`,
            forecastId: pointMissForecastId,
            snapshotSource: 'personal',
            snapshotId: PERSONAL_SNAPSHOT_A_ID,
            evaluationHorizon: '30m',
            economicOutcome: 'incorrect',
            economicErrorAmount: 25,
            usdReactionOutcome: 'pending',
            usdHorizonChangePct: null,
          }),
        ),
      );
      await assertFails(
        setDoc(
          doc(userADb, 'personal_evaluations', `${recentForecastId}__rev0__4h`),
          baseEval({
            id: `${recentForecastId}__rev0__4h`,
            forecastId: recentForecastId,
            releaseId: recentReleaseId,
            snapshotSource: 'shared',
            snapshotId: recentSnapshotId,
            evaluationHorizon: '4h',
            usdReactionOutcome: 'correct',
            usdHorizonChangePct: 0.762,
          }),
        ),
      );
    });

    it('enforces Priority 3 canonical evaluation IDs and official release revision integrity on /personal_evaluations', async () => {
      const userADb = verifiedAuth(USER_A_UID, 'usera@example.com').firestore();
      const adminDb = verifiedAuth(ADMIN_UID, 'admin@example.com').firestore();
      const fixedPast = Timestamp.fromDate(new Date('2026-11-05T12:00:00Z'));
      const altForecastId = `${USER_A_UID}__${INDICATOR_ID}__2026-11-alt`;

      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        await setDoc(doc(ctx.firestore(), 'pre_release_forecasts', altForecastId), {
          id: altForecastId,
          ownerUid: USER_A_UID,
          indicatorId: INDICATOR_ID,
          releaseId: RELEASE_ID,
          referencePeriod: '2026-11',
          forecastValue: 210,
          forecastRangeLow: 195,
          forecastRangeHigh: 225,
          economicBias: 'inline',
          usdDirectionPrediction: 'bullish',
          usdPairScope: 'DXY',
          confidenceNote: 'Secondary forecast for ID mismatch testing.',
          lockState: 'locked',
          createdAt: fixedPast,
          updatedAt: fixedPast,
          lockedAt: fixedPast,
        });
      });

      const buildEval = (overrides: Record<string, unknown> = {}) => ({
        id: `${lockedForecastId}__rev0__15m`,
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
        ...overrides,
      });

      // 1. Reject forged rev99 ID
      await assertFails(
        setDoc(
          doc(userADb, 'personal_evaluations', `${lockedForecastId}__rev99__15m`),
          buildEval({ id: `${lockedForecastId}__rev99__15m` }),
        ),
      );

      // 2. Reject arbitrary ID and leading-zero revision ID
      await assertFails(
        setDoc(
          doc(userADb, 'personal_evaluations', 'arbitrary-eval-doc'),
          buildEval({ id: 'arbitrary-eval-doc' }),
        ),
      );
      await assertFails(
        setDoc(
          doc(userADb, 'personal_evaluations', `${lockedForecastId}__rev00__15m`),
          buildEval({ id: `${lockedForecastId}__rev00__15m` }),
        ),
      );

      // 3. Reject ID whose forecastId does not match record.forecastId
      await assertFails(
        setDoc(
          doc(userADb, 'personal_evaluations', `${altForecastId}__rev0__15m`),
          buildEval({
            id: `${altForecastId}__rev0__15m`,
            forecastId: lockedForecastId,
          }),
        ),
      );

      // 4. Reject ID whose horizon does not match record.evaluationHorizon
      await assertFails(
        setDoc(
          doc(userADb, 'personal_evaluations', `${lockedForecastId}__rev0__4h`),
          buildEval({
            id: `${lockedForecastId}__rev0__4h`,
            evaluationHorizon: '15m',
          }),
        ),
      );

      // 5. Reject revision claiming rev1 before release is revised from rev0
      await assertFails(
        setDoc(
          doc(userADb, 'personal_evaluations', `${lockedForecastId}__rev1__15m`),
          buildEval({ id: `${lockedForecastId}__rev1__15m` }),
        ),
      );

      // 6. Legitimate rev0 across separate horizons succeeds, while duplicate competing rev0 15m fails
      await assertSucceeds(
        setDoc(
          doc(userADb, 'personal_evaluations', `${lockedForecastId}__rev0__15m`),
          buildEval({
            id: `${lockedForecastId}__rev0__15m`,
            evaluationHorizon: '15m',
            usdHorizonChangePct: 0.355,
          }),
        ),
      );
      await assertSucceeds(
        setDoc(
          doc(userADb, 'personal_evaluations', `${lockedForecastId}__rev0__30m`),
          buildEval({
            id: `${lockedForecastId}__rev0__30m`,
            evaluationHorizon: '30m',
            usdHorizonChangePct: 0.432,
          }),
        ),
      );
      await assertFails(
        setDoc(
          doc(userADb, 'personal_evaluations', `${lockedForecastId}__rev0__15m`),
          buildEval({
            id: `${lockedForecastId}__rev0__15m`,
            evaluationHorizon: '15m',
            usdHorizonChangePct: 0.355,
          }),
        ),
      );

      // 7. After official release revision to rev1: stale rev0 (other horizon) and forged rev99 fail, while rev1 succeeds
      const revPublishedAt = Timestamp.fromDate(new Date('2026-12-04T13:30:00Z'));
      const revBatch = writeBatch(adminDb);
      revBatch.update(doc(adminDb, 'economic_releases', RELEASE_ID), {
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
      revBatch.set(doc(adminDb, 'economic_releases', RELEASE_ID, 'revisions', 'rev-1'), {
        id: 'rev-1',
        releaseId: RELEASE_ID,
        indicatorId: INDICATOR_ID,
        revisionNumber: 1,
        previousValue: 215,
        newValue: 240,
        sourcePublishedUtc: revPublishedAt,
        collectedUtc: serverTimestamp(),
        sourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
        revisionNote: 'Official revision to 240k.',
        createdAt: serverTimestamp(),
      });
      await assertSucceeds(revBatch.commit());

      await assertFails(
        setDoc(
          doc(userADb, 'personal_evaluations', `${lockedForecastId}__rev0__1h`),
          buildEval({
            id: `${lockedForecastId}__rev0__1h`,
            evaluationHorizon: '1h',
            economicOutcome: 'incorrect',
            economicErrorAmount: 35,
            usdHorizonChangePct: 0.317,
          }),
        ),
      );
      await assertFails(
        setDoc(
          doc(userADb, 'personal_evaluations', `${lockedForecastId}__rev99__15m`),
          buildEval({
            id: `${lockedForecastId}__rev99__15m`,
            evaluationHorizon: '15m',
            economicOutcome: 'incorrect',
            economicErrorAmount: 35,
            usdHorizonChangePct: 0.355,
          }),
        ),
      );
      await assertSucceeds(
        setDoc(
          doc(userADb, 'personal_evaluations', `${lockedForecastId}__rev1__15m`),
          buildEval({
            id: `${lockedForecastId}__rev1__15m`,
            evaluationHorizon: '15m',
            economicOutcome: 'incorrect',
            economicErrorAmount: 35,
            usdHorizonChangePct: 0.355,
          }),
        ),
      );
    });

    it('enforces F-04 /verified_outcomes integrity: canonical IDs, existence guards, economic math, shared snapshot provenance, pending/inconclusive restrictions, and late-published/backfilled workflows', async () => {
      const adminDb = verifiedAuth(ADMIN_UID, 'admin@example.com').firestore();
      const fixedPast = Timestamp.fromDate(new Date('2026-11-05T12:00:00Z'));
      const futureForecastId = `${USER_A_UID}__${INDICATOR_ID}__2099-01-f04`;
      const pointExactForecastId = `${USER_A_UID}__${INDICATOR_ID}__2026-11-f04-exact`;
      const rangeOnlyForecastId = `${USER_A_UID}__${INDICATOR_ID}__2026-11-f04-range`;
      const lateReleaseId = `${INDICATOR_ID}__2026-11-f04-late`;
      const lateForecastId = `${USER_A_UID}__${INDICATOR_ID}__2026-11-f04-late`;
      const lateSnapId = `${lateReleaseId}__DXY`;
      const otherReleaseSnapId = `${RELEASE_MISSING_ACTUAL_ID}__DXY`;

      const lateScheduledUtc = Timestamp.fromMillis(Date.now() - 2 * 3600_000);
      const latePublishedUtc = Timestamp.fromMillis(Date.now() - 20 * 60_000);
      const backfilledCollectedUtc = Timestamp.fromMillis(Date.now() - 60_000);

      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        const db = ctx.firestore();

        await setDoc(doc(db, 'pre_release_forecasts', futureForecastId), {
          id: futureForecastId,
          ownerUid: USER_A_UID,
          indicatorId: INDICATOR_ID,
          releaseId: RELEASE_FUTURE_ID,
          referencePeriod: '2099-01',
          forecastValue: 200,
          forecastRangeLow: 185,
          forecastRangeHigh: 215,
          economicBias: 'inline',
          usdDirectionPrediction: 'bullish',
          usdPairScope: 'DXY',
          confidenceNote: 'F-04 future release forecast.',
          lockState: 'locked',
          createdAt: fixedPast,
          updatedAt: fixedPast,
          lockedAt: fixedPast,
        });

        await setDoc(doc(db, 'pre_release_forecasts', pointExactForecastId), {
          id: pointExactForecastId,
          ownerUid: USER_A_UID,
          indicatorId: INDICATOR_ID,
          releaseId: RELEASE_ID,
          referencePeriod: '2026-11',
          forecastValue: 215,
          forecastRangeLow: null,
          forecastRangeHigh: null,
          economicBias: 'inline',
          usdDirectionPrediction: 'bullish',
          usdPairScope: 'DXY',
          confidenceNote: 'F-04 exact point match forecast.',
          lockState: 'locked',
          createdAt: fixedPast,
          updatedAt: fixedPast,
          lockedAt: fixedPast,
        });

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
          confidenceNote: 'F-04 range-only forecast.',
          lockState: 'locked',
          createdAt: fixedPast,
          updatedAt: fixedPast,
          lockedAt: fixedPast,
        });

        await setDoc(doc(db, 'economic_releases', lateReleaseId), {
          id: lateReleaseId,
          indicatorId: INDICATOR_ID,
          indicatorCode: 'NFP',
          referencePeriod: '2026-11-f04-late',
          scheduledReleaseUtc: lateScheduledUtc,
          sourcePublishedUtc: latePublishedUtc,
          collectedUtc: latePublishedUtc,
          actualValue: 220,
          revisedFromValue: null,
          revisionNumber: 0,
          latestRevisionId: null,
          unitLabel: 'Thousands of Jobs (MoM)',
          releaseStatus: 'released',
          sourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
          createdAt: lateScheduledUtc,
          updatedAt: latePublishedUtc,
        });

        await setDoc(doc(db, 'pre_release_forecasts', lateForecastId), {
          id: lateForecastId,
          ownerUid: USER_A_UID,
          indicatorId: INDICATOR_ID,
          releaseId: lateReleaseId,
          referencePeriod: '2026-11-f04-late',
          forecastValue: 210,
          forecastRangeLow: 200,
          forecastRangeHigh: 230,
          economicBias: 'above_consensus',
          usdDirectionPrediction: 'bullish',
          usdPairScope: 'DXY',
          confidenceNote: 'F-04 late-published forecast.',
          lockState: 'locked',
          createdAt: lateScheduledUtc,
          updatedAt: lateScheduledUtc,
          lockedAt: lateScheduledUtc,
        });

        await setDoc(doc(db, 'shared_market_snapshots', lateSnapId), {
          id: lateSnapId,
          ownerUid: null,
          releaseId: lateReleaseId,
          indicatorId: INDICATOR_ID,
          pairSymbol: 'DXY',
          verificationStatus: 'admin_verified',
          sourceName: 'Verified Reference Feed',
          sourceUrl: 'https://example.org/dxy-f04-late',
          releaseTimestampUtc: latePublishedUtc,
          collectedUtc: backfilledCollectedUtc,
          priceAtRelease: 100,
          priceAt15m: 100.5,
          priceAt30m: null,
          priceAt1h: null,
          priceAt4h: null,
          createdAt: backfilledCollectedUtc,
          updatedAt: backfilledCollectedUtc,
        });

        await setDoc(doc(db, 'shared_market_snapshots', otherReleaseSnapId), {
          id: otherReleaseSnapId,
          ownerUid: null,
          releaseId: RELEASE_MISSING_ACTUAL_ID,
          indicatorId: INDICATOR_ID,
          pairSymbol: 'DXY',
          verificationStatus: 'admin_verified',
          sourceName: 'Verified Reference Feed',
          sourceUrl: 'https://example.org/dxy-f04-other',
          releaseTimestampUtc: latePublishedUtc,
          collectedUtc: backfilledCollectedUtc,
          priceAtRelease: 104.25,
          priceAt15m: 104.62,
          priceAt30m: null,
          priceAt1h: null,
          priceAt4h: null,
          createdAt: backfilledCollectedUtc,
          updatedAt: backfilledCollectedUtc,
        });
      });

      const buildVerified = (id: string, overrides: Record<string, unknown> = {}) => ({
        id,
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
        ...overrides,
      });

      // 1. Non-canonical outcome IDs & id mismatch rejected
      const canonical15mId = `${lockedForecastId}__rev0__15m`;
      await assertFails(
        setDoc(doc(adminDb, 'verified_outcomes', 'custom-verified-id'), buildVerified('custom-verified-id')),
      );
      await assertFails(
        setDoc(
          doc(adminDb, 'verified_outcomes', `${lockedForecastId}__rev99__15m`),
          buildVerified(`${lockedForecastId}__rev99__15m`),
        ),
      );
      await assertFails(
        setDoc(
          doc(adminDb, 'verified_outcomes', `${lockedForecastId}__rev0__1h`),
          buildVerified(`${lockedForecastId}__rev0__1h`, { evaluationHorizon: '15m' }),
        ),
      );
      await assertFails(
        setDoc(doc(adminDb, 'verified_outcomes', canonical15mId), buildVerified('mismatched-doc-id')),
      );

      // 2. Missing referenced forecast, release, and shared snapshot documents rejected
      const missingForecastId = 'missing-forecast-f04';
      await assertFails(
        setDoc(
          doc(adminDb, 'verified_outcomes', `${missingForecastId}__rev0__15m`),
          buildVerified(`${missingForecastId}__rev0__15m`, { forecastId: missingForecastId }),
        ),
      );
      await assertFails(
        setDoc(
          doc(adminDb, 'verified_outcomes', canonical15mId),
          buildVerified(canonical15mId, { releaseId: 'missing-release-f04' }),
        ),
      );
      await assertFails(
        setDoc(
          doc(adminDb, 'verified_outcomes', canonical15mId),
          buildVerified(canonical15mId, { snapshotId: 'missing-shared-snap-f04' }),
        ),
      );

      // 3. Invalid economic evaluation calculations rejected
      await assertFails(
        setDoc(doc(adminDb, 'verified_outcomes', canonical15mId), buildVerified(canonical15mId, { economicErrorAmount: 12 })),
      );
      await assertFails(
        setDoc(
          doc(adminDb, 'verified_outcomes', canonical15mId),
          buildVerified(canonical15mId, { economicOutcome: 'incorrect' }),
        ),
      );
      await assertFails(
        setDoc(
          doc(adminDb, 'verified_outcomes', `${pointExactForecastId}__rev0__15m`),
          buildVerified(`${pointExactForecastId}__rev0__15m`, {
            forecastId: pointExactForecastId,
            economicOutcome: 'incorrect',
            economicErrorAmount: 0,
          }),
        ),
      );
      await assertFails(
        setDoc(
          doc(adminDb, 'verified_outcomes', `${lockedForecastMissingReleaseId}__rev0__15m`),
          buildVerified(`${lockedForecastMissingReleaseId}__rev0__15m`, {
            forecastId: lockedForecastMissingReleaseId,
            releaseId: RELEASE_MISSING_ACTUAL_ID,
            snapshotId: null,
            usdReactionOutcome: 'pending',
            usdHorizonChangePct: null,
          }),
        ),
      );

      // 4. Invalid snapshot provenance & USD percentage math rejected
      await assertFails(
        setDoc(
          doc(adminDb, 'verified_outcomes', canonical15mId),
          buildVerified(canonical15mId, {
            snapshotSource: 'personal',
            snapshotId: PERSONAL_SNAPSHOT_A_ID,
            usdHorizonChangePct: 0.459,
          }),
        ),
      );
      await assertFails(
        setDoc(
          doc(adminDb, 'verified_outcomes', `${lockedForecastMissingReleaseId}__rev0__15m`),
          buildVerified(`${lockedForecastMissingReleaseId}__rev0__15m`, {
            forecastId: lockedForecastMissingReleaseId,
            releaseId: RELEASE_MISSING_ACTUAL_ID,
            snapshotSource: 'personal',
            snapshotId: null,
            economicOutcome: 'pending',
            usdReactionOutcome: 'pending',
            economicErrorAmount: null,
            usdHorizonChangePct: null,
          }),
        ),
      );
      await assertFails(
        setDoc(
          doc(adminDb, 'verified_outcomes', canonical15mId),
          buildVerified(canonical15mId, {
            snapshotSource: 'shared',
            snapshotId: PERSONAL_SNAPSHOT_A_ID,
            usdHorizonChangePct: 0.459,
          }),
        ),
      );
      await assertFails(
        setDoc(
          doc(adminDb, 'verified_outcomes', canonical15mId),
          buildVerified(canonical15mId, { snapshotId: otherReleaseSnapId }),
        ),
      );
      await assertFails(
        setDoc(
          doc(adminDb, 'verified_outcomes', canonical15mId),
          buildVerified(canonical15mId, { usdHorizonChangePct: 0.9 }),
        ),
      );

      // 5. Pending and inconclusive restrictions rejected
      await assertFails(
        setDoc(
          doc(adminDb, 'verified_outcomes', `${lockedForecastMissingReleaseId}__rev0__15m`),
          buildVerified(`${lockedForecastMissingReleaseId}__rev0__15m`, {
            forecastId: lockedForecastMissingReleaseId,
            releaseId: RELEASE_MISSING_ACTUAL_ID,
            snapshotId: null,
            economicOutcome: 'pending',
            usdReactionOutcome: 'pending',
            economicErrorAmount: 5,
            usdHorizonChangePct: null,
          }),
        ),
      );
      await assertFails(
        setDoc(
          doc(adminDb, 'verified_outcomes', `${rangeOnlyForecastId}__rev0__15m`),
          buildVerified(`${rangeOnlyForecastId}__rev0__15m`, {
            forecastId: rangeOnlyForecastId,
            economicOutcome: 'inconclusive',
            economicErrorAmount: 0,
          }),
        ),
      );
      await assertFails(
        setDoc(
          doc(adminDb, 'verified_outcomes', `${lockedForecastMissingReleaseId}__rev0__15m`),
          buildVerified(`${lockedForecastMissingReleaseId}__rev0__15m`, {
            forecastId: lockedForecastMissingReleaseId,
            releaseId: RELEASE_MISSING_ACTUAL_ID,
            snapshotId: null,
            economicOutcome: 'pending',
            usdReactionOutcome: 'pending',
            economicErrorAmount: null,
            usdHorizonChangePct: 0.1,
          }),
        ),
      );
      await assertFails(
        setDoc(
          doc(adminDb, 'verified_outcomes', `${lockedForecastId}__rev0__1h`),
          buildVerified(`${lockedForecastId}__rev0__1h`, {
            snapshotId: SHARED_SNAPSHOT_PARTIAL_ID,
            evaluationHorizon: '1h',
            usdReactionOutcome: 'inconclusive',
            usdHorizonChangePct: 0.2,
          }),
        ),
      );
      await assertFails(
        setDoc(
          doc(adminDb, 'verified_outcomes', `${futureForecastId}__rev0__15m`),
          buildVerified(`${futureForecastId}__rev0__15m`, {
            forecastId: futureForecastId,
            releaseId: RELEASE_FUTURE_ID,
            snapshotId: null,
            economicOutcome: 'pending',
            usdReactionOutcome: 'inconclusive',
            economicErrorAmount: null,
            usdHorizonChangePct: null,
          }),
        ),
      );
      await assertFails(
        setDoc(
          doc(adminDb, 'verified_outcomes', canonical15mId),
          buildVerified(canonical15mId, {
            usdReactionOutcome: 'inconclusive',
            usdHorizonChangePct: null,
          }),
        ),
      );

      // 6. Valid existing evaluation workflows & late-published/backfilled snapshots succeed
      const validRef = doc(adminDb, 'verified_outcomes', canonical15mId);
      await assertSucceeds(setDoc(validRef, buildVerified(canonical15mId)));
      await assertFails(updateDoc(validRef, { economicOutcome: 'incorrect' }));
      await assertFails(deleteDoc(validRef));

      await assertSucceeds(
        setDoc(
          doc(adminDb, 'verified_outcomes', `${lockedForecastMissingReleaseId}__rev0__15m`),
          buildVerified(`${lockedForecastMissingReleaseId}__rev0__15m`, {
            forecastId: lockedForecastMissingReleaseId,
            releaseId: RELEASE_MISSING_ACTUAL_ID,
            snapshotId: null,
            economicOutcome: 'pending',
            usdReactionOutcome: 'pending',
            economicErrorAmount: null,
            usdHorizonChangePct: null,
          }),
        ),
      );
      await assertSucceeds(
        setDoc(
          doc(adminDb, 'verified_outcomes', `${lockedForecastMissingReleaseId}__rev0__30m`),
          buildVerified(`${lockedForecastMissingReleaseId}__rev0__30m`, {
            forecastId: lockedForecastMissingReleaseId,
            releaseId: RELEASE_MISSING_ACTUAL_ID,
            snapshotId: null,
            evaluationHorizon: '30m',
            economicOutcome: 'pending',
            usdReactionOutcome: 'inconclusive',
            economicErrorAmount: null,
            usdHorizonChangePct: null,
          }),
        ),
      );
      await assertSucceeds(
        setDoc(
          doc(adminDb, 'verified_outcomes', `${lockedForecastId}__rev0__1h`),
          buildVerified(`${lockedForecastId}__rev0__1h`, {
            snapshotId: SHARED_SNAPSHOT_PARTIAL_ID,
            evaluationHorizon: '1h',
            usdReactionOutcome: 'inconclusive',
            usdHorizonChangePct: null,
          }),
        ),
      );
      await assertSucceeds(
        setDoc(
          doc(adminDb, 'verified_outcomes', `${lateForecastId}__rev0__15m`),
          buildVerified(`${lateForecastId}__rev0__15m`, {
            forecastId: lateForecastId,
            releaseId: lateReleaseId,
            snapshotId: lateSnapId,
            evaluationHorizon: '15m',
            economicOutcome: 'correct',
            usdReactionOutcome: 'correct',
            economicErrorAmount: 10,
            usdHorizonChangePct: 0.5,
          }),
        ),
      );
    });

    it('enforces F-01 canonical USD reaction scoring: 14-pair registry, inverse pairs, inclusive 0.05% deadband from raw prices, rounding bypass rejection, and unknown pairs', async () => {
      const userADb = verifiedAuth(USER_A_UID, 'usera@example.com').firestore();
      const adminDb = verifiedAuth(ADMIN_UID, 'admin@example.com').firestore();
      const fixedPast = Timestamp.fromDate(new Date('2026-11-05T12:00:00Z'));
      const releaseUtc = Timestamp.fromDate(new Date('2026-11-06T13:30:00Z'));

      const bullForecastId = `${USER_A_UID}__${INDICATOR_ID}__2026-11-f01-bull`;
      const bearForecastId = `${USER_A_UID}__${INDICATOR_ID}__2026-11-f01-bear`;
      const neutForecastId = `${USER_A_UID}__${INDICATOR_ID}__2026-11-f01-neut`;

      // Direct pairs: USDJPY (down), DXY (deadband scenarios via separate shared snapshots)
      const usdjpyDownSnapId = `${RELEASE_ID}__USDJPY_F01_DOWN`;
      const deadbandPosExactSnapId = `${RELEASE_ID}__USDCAD_F01_POS_005`;
      const deadbandNegExactSnapId = `${RELEASE_ID}__USDCAD_F01_NEG_005`;
      const deadbandInsideSnapId = `${RELEASE_ID}__USDCAD_F01_POS_004`;
      const deadbandOutsidePosSnapId = `${RELEASE_ID}__USDCAD_F01_POS_0051`;
      const deadbandOutsideNegSnapId = `${RELEASE_ID}__USDCAD_F01_NEG_0051`;
      const deadbandRoundBypassSnapId = `${RELEASE_ID}__USDCAD_F01_ROUND`;

      // All 4 inverse pairs + normalized lowercase/punctuated pair + unknown pair
      const eurusdDropSnapId = `${RELEASE_ID}__EURUSD_F01_DROP`;
      const gbpusdRiseSnapId = `${RELEASE_ID}__GBPUSD_F01_RISE`;
      const audusdDropSnapId = `${RELEASE_ID}__AUDUSD_F01_DROP`;
      const nzdusdRiseSnapId = `${RELEASE_ID}__NZDUSD_F01_RISE`;
      const eurusdLowerSnapId = `${RELEASE_ID}__eurusd_f01_norm`;
      const unknownPairSnapId = `${RELEASE_ID}__USDBRL_F01`;

      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        const db = ctx.firestore();

        const seedForecast = (id: string, dir: 'bullish' | 'bearish' | 'neutral') =>
          setDoc(doc(db, 'pre_release_forecasts', id), {
            id,
            ownerUid: USER_A_UID,
            indicatorId: INDICATOR_ID,
            releaseId: RELEASE_ID,
            referencePeriod: '2026-11',
            forecastValue: 205,
            forecastRangeLow: 185,
            forecastRangeHigh: 225,
            economicBias: 'inline',
            usdDirectionPrediction: dir,
            usdPairScope: 'DXY',
            confidenceNote: `F-01 ${dir} forecast.`,
            lockState: 'locked',
            createdAt: fixedPast,
            updatedAt: fixedPast,
            lockedAt: fixedPast,
          });

        const seedSharedSnap = (
          id: string,
          pairSymbol: string,
          priceAtRelease: number,
          priceAt15m: number,
          priceAt30m: number | null = null,
        ) =>
          setDoc(doc(db, 'shared_market_snapshots', id), {
            id,
            ownerUid: null,
            releaseId: RELEASE_ID,
            indicatorId: INDICATOR_ID,
            pairSymbol,
            verificationStatus: 'admin_verified',
            sourceName: 'F-01 Canonical Test Feed',
            sourceUrl: 'https://example.org/f01-snap',
            releaseTimestampUtc: releaseUtc,
            collectedUtc: releaseUtc,
            priceAtRelease,
            priceAt15m,
            priceAt30m,
            priceAt1h: null,
            priceAt4h: null,
            createdAt: releaseUtc,
            updatedAt: releaseUtc,
          });

        await Promise.all([
          seedForecast(bullForecastId, 'bullish'),
          seedForecast(bearForecastId, 'bearish'),
          seedForecast(neutForecastId, 'neutral'),
          seedSharedSnap(usdjpyDownSnapId, 'USDJPY', 150.0, 149.25), // -0.50% (USD bearish)
          seedSharedSnap(deadbandPosExactSnapId, 'USDCAD', 100.0, 100.05), // +0.05% (neutral boundary)
          seedSharedSnap(deadbandNegExactSnapId, 'USDCAD', 100.0, 99.95), // -0.05% (neutral boundary)
          seedSharedSnap(deadbandInsideSnapId, 'USDCAD', 100.0, 100.04), // +0.04% (neutral)
          seedSharedSnap(deadbandOutsidePosSnapId, 'USDCAD', 100.0, 100.051), // +0.051% (bullish)
          seedSharedSnap(deadbandOutsideNegSnapId, 'USDCAD', 100.0, 99.949), // -0.051% (bearish)
          seedSharedSnap(deadbandRoundBypassSnapId, 'USDCAD', 100.0, 100.0504), // +0.0504% (bullish, rounds to 0.05)
          seedSharedSnap(eurusdDropSnapId, 'EURUSD', 1.08, 1.0746), // -0.50% raw => USD bullish
          seedSharedSnap(gbpusdRiseSnapId, 'GBPUSD', 1.28, 1.2864), // +0.50% raw => USD bearish
          seedSharedSnap(audusdDropSnapId, 'AUDUSD', 0.65, 0.6474), // -0.40% raw => USD bullish
          seedSharedSnap(nzdusdRiseSnapId, 'NZDUSD', 0.60, 0.6024), // +0.40% raw => USD bearish
          seedSharedSnap(eurusdLowerSnapId, 'eur/usd', 1.08, 1.0746), // normalized inverse => USD bullish
          seedSharedSnap(unknownPairSnapId, 'USDBRL', 5.0, 5.2), // unknown pair => inconclusive only
        ]);
      });

      const buildPersonal = (
        id: string,
        forecastId: string,
        snapshotId: string,
        usdReactionOutcome: 'correct' | 'incorrect' | 'inconclusive',
        usdHorizonChangePct: number | null,
        evaluationHorizon: '15m' | '30m' | '1h' | '4h' = '15m',
      ) => ({
        id,
        ownerUid: USER_A_UID,
        forecastId,
        releaseId: RELEASE_ID,
        snapshotSource: 'shared',
        snapshotId,
        indicatorId: INDICATOR_ID,
        evaluationHorizon,
        economicOutcome: 'correct',
        usdReactionOutcome,
        economicErrorAmount: 10,
        usdHorizonChangePct,
        verificationTier: 'personal_unverified',
        evaluationSource: 'client_browser',
        evaluatedAt: serverTimestamp(),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      const buildAdmin = (
        id: string,
        forecastId: string,
        snapshotId: string,
        usdReactionOutcome: 'correct' | 'incorrect' | 'inconclusive',
        usdHorizonChangePct: number | null,
        evaluationHorizon: '15m' | '30m' | '1h' | '4h' = '15m',
      ) => ({
        ...buildPersonal(id, forecastId, snapshotId, usdReactionOutcome, usdHorizonChangePct, evaluationHorizon),
        verificationTier: 'admin_verified',
        evaluationSource: 'admin_audit',
      });

      // 1. Direct pair: DXY up (+0.355%) => bullish correct, incorrect rejected; bearish correct rejected
      await assertFails(
        setDoc(
          doc(userADb, 'personal_evaluations', `${bullForecastId}__rev0__15m`),
          buildPersonal(`${bullForecastId}__rev0__15m`, bullForecastId, SHARED_SNAPSHOT_ID, 'incorrect', 0.355),
        ),
      );
      await assertFails(
        setDoc(
          doc(userADb, 'personal_evaluations', `${bearForecastId}__rev0__15m`),
          buildPersonal(`${bearForecastId}__rev0__15m`, bearForecastId, SHARED_SNAPSHOT_ID, 'correct', 0.355),
        ),
      );
      await assertFails(
        setDoc(
          doc(userADb, 'personal_evaluations', `${neutForecastId}__rev0__15m`),
          buildPersonal(`${neutForecastId}__rev0__15m`, neutForecastId, SHARED_SNAPSHOT_ID, 'correct', 0.355),
        ),
      );
      // Direct pair USDJPY down (-0.50%) => bearish correct succeeds; bullish correct fails
      await assertFails(
        setDoc(
          doc(userADb, 'personal_evaluations', `${bullForecastId}__rev0__15m`),
          buildPersonal(`${bullForecastId}__rev0__15m`, bullForecastId, usdjpyDownSnapId, 'correct', -0.5),
        ),
      );
      await assertSucceeds(
        setDoc(
          doc(userADb, 'personal_evaluations', `${bearForecastId}__rev0__15m`),
          buildPersonal(`${bearForecastId}__rev0__15m`, bearForecastId, usdjpyDownSnapId, 'correct', -0.5),
        ),
      );

      // 2. Inverse pairs: raw percentage preserved, direction inverted
      // EURUSD drop (-0.50% raw) => USD bullish
      await assertFails(
        setDoc(
          doc(userADb, 'personal_evaluations', `${bullForecastId}__rev0__15m`),
          buildPersonal(`${bullForecastId}__rev0__15m`, bullForecastId, eurusdDropSnapId, 'correct', 0.5), // inverted raw pct rejected
        ),
      );
      await assertFails(
        setDoc(
          doc(userADb, 'personal_evaluations', `${bullForecastId}__rev0__15m`),
          buildPersonal(`${bullForecastId}__rev0__15m`, bullForecastId, eurusdDropSnapId, 'incorrect', -0.5),
        ),
      );
      await assertSucceeds(
        setDoc(
          doc(userADb, 'personal_evaluations', `${bullForecastId}__rev0__15m`),
          buildPersonal(`${bullForecastId}__rev0__15m`, bullForecastId, eurusdDropSnapId, 'correct', -0.5),
        ),
      );
      // GBPUSD rise (+0.50% raw) => USD bearish
      await assertFails(
        setDoc(
          doc(userADb, 'personal_evaluations', `${neutForecastId}__rev0__15m`),
          buildPersonal(`${neutForecastId}__rev0__15m`, neutForecastId, gbpusdRiseSnapId, 'correct', 0.5),
        ),
      );
      // Normalized lowercase/punctuated inverse pair ('eur/usd') cannot claim inconclusive or wrong direction
      await assertFails(
        setDoc(
          doc(userADb, 'personal_evaluations', `${neutForecastId}__rev0__15m`),
          buildPersonal(`${neutForecastId}__rev0__15m`, neutForecastId, eurusdLowerSnapId, 'inconclusive', null),
        ),
      );

      // Fresh forecasts for clean collision-free success checks on remaining inverse & deadband cases
      const fAudBull = `${USER_A_UID}__${INDICATOR_ID}__2026-11-f01-aud-bull`;
      const fNzdBear = `${USER_A_UID}__${INDICATOR_ID}__2026-11-f01-nzd-bear`;
      const fGbpBear = `${USER_A_UID}__${INDICATOR_ID}__2026-11-f01-gbp-bear`;
      const fEurNormBull = `${USER_A_UID}__${INDICATOR_ID}__2026-11-f01-eurnorm`;
      const fDbPosExactNeut = `${USER_A_UID}__${INDICATOR_ID}__2026-11-f01-db-pe`;
      const fDbNegExactNeut = `${USER_A_UID}__${INDICATOR_ID}__2026-11-f01-db-ne`;
      const fDbInsideNeut = `${USER_A_UID}__${INDICATOR_ID}__2026-11-f01-db-in`;
      const fDbOutPosBull = `${USER_A_UID}__${INDICATOR_ID}__2026-11-f01-db-op`;
      const fDbOutNegBear = `${USER_A_UID}__${INDICATOR_ID}__2026-11-f01-db-on`;
      const fDbRoundBull = `${USER_A_UID}__${INDICATOR_ID}__2026-11-f01-db-rd`;
      const fUnknown = `${USER_A_UID}__${INDICATOR_ID}__2026-11-f01-unk`;
      const fAdminInv = `${USER_A_UID}__${INDICATOR_ID}__2026-11-f01-adm-inv`;

      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        const db = ctx.firestore();
        const seedF = (id: string, dir: 'bullish' | 'bearish' | 'neutral') =>
          setDoc(doc(db, 'pre_release_forecasts', id), {
            id,
            ownerUid: USER_A_UID,
            indicatorId: INDICATOR_ID,
            releaseId: RELEASE_ID,
            referencePeriod: '2026-11',
            forecastValue: 205,
            forecastRangeLow: 185,
            forecastRangeHigh: 225,
            economicBias: 'inline',
            usdDirectionPrediction: dir,
            usdPairScope: 'DXY',
            confidenceNote: `F-01 ${id}`,
            lockState: 'locked',
            createdAt: fixedPast,
            updatedAt: fixedPast,
            lockedAt: fixedPast,
          });
        await Promise.all([
          seedF(fAudBull, 'bullish'),
          seedF(fNzdBear, 'bearish'),
          seedF(fGbpBear, 'bearish'),
          seedF(fEurNormBull, 'bullish'),
          seedF(fDbPosExactNeut, 'neutral'),
          seedF(fDbNegExactNeut, 'neutral'),
          seedF(fDbInsideNeut, 'neutral'),
          seedF(fDbOutPosBull, 'bullish'),
          seedF(fDbOutNegBear, 'bearish'),
          seedF(fDbRoundBull, 'bullish'),
          seedF(fUnknown, 'bullish'),
          seedF(fAdminInv, 'bullish'),
        ]);
      });

      await assertSucceeds(
        setDoc(doc(userADb, 'personal_evaluations', `${fAudBull}__rev0__15m`), buildPersonal(`${fAudBull}__rev0__15m`, fAudBull, audusdDropSnapId, 'correct', -0.4)),
      );
      await assertSucceeds(
        setDoc(doc(userADb, 'personal_evaluations', `${fNzdBear}__rev0__15m`), buildPersonal(`${fNzdBear}__rev0__15m`, fNzdBear, nzdusdRiseSnapId, 'correct', 0.4)),
      );
      await assertSucceeds(
        setDoc(doc(userADb, 'personal_evaluations', `${fGbpBear}__rev0__15m`), buildPersonal(`${fGbpBear}__rev0__15m`, fGbpBear, gbpusdRiseSnapId, 'correct', 0.5)),
      );
      await assertSucceeds(
        setDoc(doc(userADb, 'personal_evaluations', `${fEurNormBull}__rev0__15m`), buildPersonal(`${fEurNormBull}__rev0__15m`, fEurNormBull, eurusdLowerSnapId, 'correct', -0.5)),
      );

      // 3. Inclusive 0.05% neutral deadband boundaries (raw snapshot price math)
      await assertFails(
        setDoc(doc(userADb, 'personal_evaluations', `${fDbPosExactNeut}__rev0__15m`), buildPersonal(`${fDbPosExactNeut}__rev0__15m`, fDbPosExactNeut, deadbandPosExactSnapId, 'incorrect', 0.05)),
      );
      await assertSucceeds(
        setDoc(doc(userADb, 'personal_evaluations', `${fDbPosExactNeut}__rev0__15m`), buildPersonal(`${fDbPosExactNeut}__rev0__15m`, fDbPosExactNeut, deadbandPosExactSnapId, 'correct', 0.05)),
      );
      await assertSucceeds(
        setDoc(doc(userADb, 'personal_evaluations', `${fDbNegExactNeut}__rev0__15m`), buildPersonal(`${fDbNegExactNeut}__rev0__15m`, fDbNegExactNeut, deadbandNegExactSnapId, 'correct', -0.05)),
      );
      await assertSucceeds(
        setDoc(doc(userADb, 'personal_evaluations', `${fDbInsideNeut}__rev0__15m`), buildPersonal(`${fDbInsideNeut}__rev0__15m`, fDbInsideNeut, deadbandInsideSnapId, 'correct', 0.04)),
      );
      await assertFails(
        setDoc(doc(userADb, 'personal_evaluations', `${fDbOutPosBull}__rev0__15m`), buildPersonal(`${fDbOutPosBull}__rev0__15m`, fDbOutPosBull, deadbandOutsidePosSnapId, 'incorrect', 0.051)),
      );
      await assertSucceeds(
        setDoc(doc(userADb, 'personal_evaluations', `${fDbOutPosBull}__rev0__15m`), buildPersonal(`${fDbOutPosBull}__rev0__15m`, fDbOutPosBull, deadbandOutsidePosSnapId, 'correct', 0.051)),
      );
      await assertSucceeds(
        setDoc(doc(userADb, 'personal_evaluations', `${fDbOutNegBear}__rev0__15m`), buildPersonal(`${fDbOutNegBear}__rev0__15m`, fDbOutNegBear, deadbandOutsideNegSnapId, 'correct', -0.051)),
      );
      // Rounding-bypass: raw move is +0.0504% (> 0.05% => bullish), even when submitted pct is rounded to 0.05
      await assertFails(
        setDoc(doc(userADb, 'personal_evaluations', `${fDbRoundBull}__rev0__15m`), buildPersonal(`${fDbRoundBull}__rev0__15m`, fDbRoundBull, deadbandRoundBypassSnapId, 'incorrect', 0.05)),
      );
      await assertSucceeds(
        setDoc(doc(userADb, 'personal_evaluations', `${fDbRoundBull}__rev0__15m`), buildPersonal(`${fDbRoundBull}__rev0__15m`, fDbRoundBull, deadbandRoundBypassSnapId, 'correct', 0.05)),
      );

      // 4. Unknown pair (USDBRL) cannot receive fabricated directional scores
      await assertFails(
        setDoc(doc(userADb, 'personal_evaluations', `${fUnknown}__rev0__15m`), buildPersonal(`${fUnknown}__rev0__15m`, fUnknown, unknownPairSnapId, 'correct', 4.0)),
      );
      await assertFails(
        setDoc(doc(userADb, 'personal_evaluations', `${fUnknown}__rev0__15m`), buildPersonal(`${fUnknown}__rev0__15m`, fUnknown, unknownPairSnapId, 'incorrect', 4.0)),
      );
      await assertSucceeds(
        setDoc(doc(userADb, 'personal_evaluations', `${fUnknown}__rev0__15m`), buildPersonal(`${fUnknown}__rev0__15m`, fUnknown, unknownPairSnapId, 'inconclusive', null)),
      );
      await assertFails(
        setDoc(doc(adminDb, 'verified_outcomes', `${fUnknown}__rev0__15m`), buildAdmin(`${fUnknown}__rev0__15m`, fUnknown, unknownPairSnapId, 'correct', 4.0)),
      );
      await assertSucceeds(
        setDoc(doc(adminDb, 'verified_outcomes', `${fUnknown}__rev0__15m`), buildAdmin(`${fUnknown}__rev0__15m`, fUnknown, unknownPairSnapId, 'inconclusive', null)),
      );

      // 5. Admin /verified_outcomes parity: rejects wrong direction & accepts canonical inverse scoring
      await assertFails(
        setDoc(doc(adminDb, 'verified_outcomes', `${fAdminInv}__rev0__15m`), buildAdmin(`${fAdminInv}__rev0__15m`, fAdminInv, SHARED_SNAPSHOT_ID, 'incorrect', 0.355)),
      );
      await assertSucceeds(
        setDoc(doc(adminDb, 'verified_outcomes', `${fAdminInv}__rev0__15m`), buildAdmin(`${fAdminInv}__rev0__15m`, fAdminInv, eurusdDropSnapId, 'correct', -0.5)),
      );
    });

    it('enforces F-02 canonical economic point scoring: strict equality, ±0.000001 error arithmetic, near-exact decimals, float subtraction, zero/negative values, range bounds, revised releases, and admin parity', async () => {
      const userADb = verifiedAuth(USER_A_UID, 'usera@example.com').firestore();
      const adminDb = verifiedAuth(ADMIN_UID, 'admin@example.com').firestore();
      const fixedPast = Timestamp.fromDate(new Date('2026-11-05T12:00:00Z'));
      const releaseUtc = Timestamp.fromDate(new Date('2026-11-06T13:30:00Z'));

      // Fresh releases for exact decimal, float subtraction, zero, negative, and revised scenarios
      const relExactDec = `${INDICATOR_ID}__2026-11-f02-dec`;
      const relFloatSub = `${INDICATOR_ID}__2026-11-f02-flt`;
      const relZero = `${INDICATOR_ID}__2026-11-f02-zero`;
      const relNeg = `${INDICATOR_ID}__2026-11-f02-neg`;
      const relRevised = `${INDICATOR_ID}__2026-11-f02-rev`;
      const relRangeLow = `${INDICATOR_ID}__2026-11-f02-rlow`;
      const relRangeHigh = `${INDICATOR_ID}__2026-11-f02-rhigh`;

      // Fresh forecasts
      const fPointMiss = `${USER_A_UID}__${INDICATOR_ID}__2026-11-f02-pmiss`;
      const fPointHit = `${USER_A_UID}__${INDICATOR_ID}__2026-11-f02-phit`;
      const fNearExact = `${USER_A_UID}__${INDICATOR_ID}__2026-11-f02-near`;
      const fFloatSub = `${USER_A_UID}__${INDICATOR_ID}__2026-11-f02-flt`;
      const fZeroHit = `${USER_A_UID}__${INDICATOR_ID}__2026-11-f02-zhit`;
      const fZeroMiss = `${USER_A_UID}__${INDICATOR_ID}__2026-11-f02-zmiss`;
      const fNegHit = `${USER_A_UID}__${INDICATOR_ID}__2026-11-f02-nhit`;
      const fNegRange = `${USER_A_UID}__${INDICATOR_ID}__2026-11-f02-nrng`;
      const fRevHit = `${USER_A_UID}__${INDICATOR_ID}__2026-11-f02-revhit`;
      const fRevMiss = `${USER_A_UID}__${INDICATOR_ID}__2026-11-f02-revmiss`;
      const fRangeLow = `${USER_A_UID}__${INDICATOR_ID}__2026-11-f02-rlow`;
      const fRangeHigh = `${USER_A_UID}__${INDICATOR_ID}__2026-11-f02-rhigh`;

      const seedRelease = (
        db: ReturnType<typeof testEnv.authenticatedContext>['firestore'] extends () => infer R ? R : never,
        id: string,
        actualValue: number,
        releaseStatus: 'released' | 'revised' = 'released',
        revisionNumber = 0,
      ) =>
        setDoc(doc(db, 'economic_releases', id), {
          id,
          indicatorId: INDICATOR_ID,
          indicatorCode: 'NFP',
          referencePeriod: id.replace(`${INDICATOR_ID}__`, ''),
          scheduledReleaseUtc: releaseUtc,
          sourcePublishedUtc: releaseUtc,
          collectedUtc: releaseUtc,
          actualValue,
          revisedFromValue: releaseStatus === 'revised' ? 200 : null,
          revisionNumber,
          latestRevisionId: releaseStatus === 'revised' ? `rev-${revisionNumber}` : null,
          unitLabel: 'Thousands of Jobs (MoM)',
          releaseStatus,
          sourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
          createdAt: fixedPast,
          updatedAt: releaseUtc,
        });

      const seedForecast = (
        db: ReturnType<typeof testEnv.authenticatedContext>['firestore'] extends () => infer R ? R : never,
        id: string,
        releaseId: string,
        forecastValue: number,
        forecastRangeLow: number | null = null,
        forecastRangeHigh: number | null = null,
      ) =>
        setDoc(doc(db, 'pre_release_forecasts', id), {
          id,
          ownerUid: USER_A_UID,
          indicatorId: INDICATOR_ID,
          releaseId,
          referencePeriod: releaseId.replace(`${INDICATOR_ID}__`, ''),
          forecastValue,
          forecastRangeLow,
          forecastRangeHigh,
          economicBias: 'inline',
          usdDirectionPrediction: 'bullish',
          usdPairScope: 'DXY',
          confidenceNote: `F-02 test ${id}`,
          lockState: 'locked',
          createdAt: fixedPast,
          updatedAt: fixedPast,
          lockedAt: fixedPast,
        });

      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        const db = ctx.firestore();
        await Promise.all([
          seedRelease(db, relExactDec, 0.1000005),
          seedRelease(db, relFloatSub, 0.3),
          seedRelease(db, relZero, 0),
          seedRelease(db, relNeg, -0.2),
          seedRelease(db, relRevised, 225, 'revised', 1),
          seedRelease(db, relRangeLow, 185),
          seedRelease(db, relRangeHigh, 225),
        ]);
        await Promise.all([
          seedForecast(db, fPointMiss, RELEASE_ID, 190), // actual 215 => miss (+25)
          seedForecast(db, fPointHit, RELEASE_ID, 215), // actual 215 => exact hit (0)
          seedForecast(db, fNearExact, relExactDec, 0.1), // actual 0.1000005 => miss (5e-7)
          seedForecast(db, fFloatSub, relFloatSub, 0.1), // actual 0.3 => miss (0.2)
          seedForecast(db, fZeroHit, relZero, 0), // actual 0 => exact hit (0)
          seedForecast(db, fZeroMiss, relNeg, 0), // actual -0.2 => miss (-0.2)
          seedForecast(db, fNegHit, relNeg, -0.2), // actual -0.2 => exact hit (0)
          seedForecast(db, fNegRange, relNeg, -0.25, -0.3, -0.2), // actual -0.2 => in-range upper edge
          seedForecast(db, fRevHit, relRevised, 225), // revised actual 225 => exact hit (0)
          seedForecast(db, fRevMiss, relRevised, 200), // revised actual 225 => miss (+25)
          seedForecast(db, fRangeLow, relRangeLow, 200, 185, 225), // actual 185 => in-range lower edge
          seedForecast(db, fRangeHigh, relRangeHigh, 200, 185, 225), // actual 225 => in-range upper edge
        ]);
      });

      const buildPersonal = (
        id: string,
        forecastId: string,
        releaseId: string,
        economicOutcome: 'correct' | 'incorrect',
        economicErrorAmount: number,
      ) => ({
        id,
        ownerUid: USER_A_UID,
        forecastId,
        releaseId,
        snapshotSource: 'shared',
        snapshotId: null,
        indicatorId: INDICATOR_ID,
        evaluationHorizon: '15m',
        economicOutcome,
        usdReactionOutcome: 'inconclusive',
        economicErrorAmount,
        usdHorizonChangePct: null,
        verificationTier: 'personal_unverified',
        evaluationSource: 'client_browser',
        evaluatedAt: serverTimestamp(),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      const buildAdmin = (
        id: string,
        forecastId: string,
        releaseId: string,
        economicOutcome: 'correct' | 'incorrect',
        economicErrorAmount: number,
      ) => ({
        ...buildPersonal(id, forecastId, releaseId, economicOutcome, economicErrorAmount),
        verificationTier: 'admin_verified',
        evaluationSource: 'admin_audit',
      });

      // 1. Large point-only miss (190 vs 215) cannot be marked 'correct' on either collection
      await assertFails(
        setDoc(doc(userADb, 'personal_evaluations', `${fPointMiss}__rev0__15m`), buildPersonal(`${fPointMiss}__rev0__15m`, fPointMiss, RELEASE_ID, 'correct', 25)),
      );
      await assertSucceeds(
        setDoc(doc(userADb, 'personal_evaluations', `${fPointMiss}__rev0__15m`), buildPersonal(`${fPointMiss}__rev0__15m`, fPointMiss, RELEASE_ID, 'incorrect', 25)),
      );
      await assertFails(
        setDoc(doc(adminDb, 'verified_outcomes', `${fPointMiss}__rev0__15m`), buildAdmin(`${fPointMiss}__rev0__15m`, fPointMiss, RELEASE_ID, 'correct', 25)),
      );
      await assertSucceeds(
        setDoc(doc(adminDb, 'verified_outcomes', `${fPointMiss}__rev0__15m`), buildAdmin(`${fPointMiss}__rev0__15m`, fPointMiss, RELEASE_ID, 'incorrect', 25)),
      );

      // 2. Point-only exact hit (215 vs 215) must be 'correct' on both collections
      await assertFails(
        setDoc(doc(userADb, 'personal_evaluations', `${fPointHit}__rev0__15m`), buildPersonal(`${fPointHit}__rev0__15m`, fPointHit, RELEASE_ID, 'incorrect', 0)),
      );
      await assertSucceeds(
        setDoc(doc(userADb, 'personal_evaluations', `${fPointHit}__rev0__15m`), buildPersonal(`${fPointHit}__rev0__15m`, fPointHit, RELEASE_ID, 'correct', 0)),
      );
      await assertFails(
        setDoc(doc(adminDb, 'verified_outcomes', `${fPointHit}__rev0__15m`), buildAdmin(`${fPointHit}__rev0__15m`, fPointHit, RELEASE_ID, 'incorrect', 0)),
      );
      await assertSucceeds(
        setDoc(doc(adminDb, 'verified_outcomes', `${fPointHit}__rev0__15m`), buildAdmin(`${fPointHit}__rev0__15m`, fPointHit, RELEASE_ID, 'correct', 0)),
      );

      // 3. Near-exact decimal difference (0.1 vs 0.1000005 => 5e-7) is strictly 'incorrect'
      await assertFails(
        setDoc(doc(userADb, 'personal_evaluations', `${fNearExact}__rev0__15m`), buildPersonal(`${fNearExact}__rev0__15m`, fNearExact, relExactDec, 'correct', 0.0000005)),
      );
      await assertSucceeds(
        setDoc(doc(userADb, 'personal_evaluations', `${fNearExact}__rev0__15m`), buildPersonal(`${fNearExact}__rev0__15m`, fNearExact, relExactDec, 'incorrect', 0.0000005)),
      );
      await assertFails(
        setDoc(doc(adminDb, 'verified_outcomes', `${fNearExact}__rev0__15m`), buildAdmin(`${fNearExact}__rev0__15m`, fNearExact, relExactDec, 'correct', 0.0000005)),
      );
      await assertSucceeds(
        setDoc(doc(adminDb, 'verified_outcomes', `${fNearExact}__rev0__15m`), buildAdmin(`${fNearExact}__rev0__15m`, fNearExact, relExactDec, 'incorrect', 0.0000005)),
      );

      // 4. Floating-point subtraction 0.3 - 0.1 validated with ±0.000001 arithmetic tolerance
      await assertFails(
        setDoc(doc(userADb, 'personal_evaluations', `${fFloatSub}__rev0__15m`), buildPersonal(`${fFloatSub}__rev0__15m`, fFloatSub, relFloatSub, 'correct', 0.2)),
      );
      await assertFails(
        setDoc(doc(userADb, 'personal_evaluations', `${fFloatSub}__rev0__15m`), buildPersonal(`${fFloatSub}__rev0__15m`, fFloatSub, relFloatSub, 'incorrect', 0.25)),
      );
      await assertSucceeds(
        setDoc(doc(userADb, 'personal_evaluations', `${fFloatSub}__rev0__15m`), buildPersonal(`${fFloatSub}__rev0__15m`, fFloatSub, relFloatSub, 'incorrect', 0.2)),
      );

      // 5. Zero and negative economic values
      await assertSucceeds(
        setDoc(doc(userADb, 'personal_evaluations', `${fZeroHit}__rev0__15m`), buildPersonal(`${fZeroHit}__rev0__15m`, fZeroHit, relZero, 'correct', 0)),
      );
      await assertFails(
        setDoc(doc(userADb, 'personal_evaluations', `${fZeroMiss}__rev0__15m`), buildPersonal(`${fZeroMiss}__rev0__15m`, fZeroMiss, relNeg, 'correct', -0.2)),
      );
      await assertSucceeds(
        setDoc(doc(userADb, 'personal_evaluations', `${fZeroMiss}__rev0__15m`), buildPersonal(`${fZeroMiss}__rev0__15m`, fZeroMiss, relNeg, 'incorrect', -0.2)),
      );
      await assertSucceeds(
        setDoc(doc(userADb, 'personal_evaluations', `${fNegHit}__rev0__15m`), buildPersonal(`${fNegHit}__rev0__15m`, fNegHit, relNeg, 'correct', 0)),
      );
      await assertFails(
        setDoc(doc(userADb, 'personal_evaluations', `${fNegRange}__rev0__15m`), buildPersonal(`${fNegRange}__rev0__15m`, fNegRange, relNeg, 'incorrect', 0.05)),
      );
      await assertSucceeds(
        setDoc(doc(userADb, 'personal_evaluations', `${fNegRange}__rev0__15m`), buildPersonal(`${fNegRange}__rev0__15m`, fNegRange, relNeg, 'correct', 0.05)),
      );

      // 6. Inclusive range boundaries (actual == low and actual == high)
      await assertFails(
        setDoc(doc(userADb, 'personal_evaluations', `${fRangeLow}__rev0__15m`), buildPersonal(`${fRangeLow}__rev0__15m`, fRangeLow, relRangeLow, 'incorrect', -15)),
      );
      await assertSucceeds(
        setDoc(doc(userADb, 'personal_evaluations', `${fRangeLow}__rev0__15m`), buildPersonal(`${fRangeLow}__rev0__15m`, fRangeLow, relRangeLow, 'correct', -15)),
      );
      await assertFails(
        setDoc(doc(adminDb, 'verified_outcomes', `${fRangeHigh}__rev0__15m`), buildAdmin(`${fRangeHigh}__rev0__15m`, fRangeHigh, relRangeHigh, 'incorrect', 25)),
      );
      await assertSucceeds(
        setDoc(doc(adminDb, 'verified_outcomes', `${fRangeHigh}__rev0__15m`), buildAdmin(`${fRangeHigh}__rev0__15m`, fRangeHigh, relRangeHigh, 'correct', 25)),
      );

      // 7. Revised releases (rev1 canonical IDs)
      await assertSucceeds(
        setDoc(doc(userADb, 'personal_evaluations', `${fRevHit}__rev1__15m`), buildPersonal(`${fRevHit}__rev1__15m`, fRevHit, relRevised, 'correct', 0)),
      );
      await assertFails(
        setDoc(doc(userADb, 'personal_evaluations', `${fRevMiss}__rev1__15m`), buildPersonal(`${fRevMiss}__rev1__15m`, fRevMiss, relRevised, 'correct', 25)),
      );
      await assertSucceeds(
        setDoc(doc(adminDb, 'verified_outcomes', `${fRevMiss}__rev1__15m`), buildAdmin(`${fRevMiss}__rev1__15m`, fRevMiss, relRevised, 'incorrect', 25)),
      );
    });

    it('enforces accuracy sum consistency, immutable scope fields on update, and admin-only verified summaries', async () => {
      const userADb = verifiedAuth(USER_A_UID, 'usera@example.com').firestore();
      const adminDb = verifiedAuth(ADMIN_UID, 'admin@example.com').firestore();
      const personalSummaryId = `personal__${USER_A_UID}__ALL_USD__economic_forecast`;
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
        setDoc(doc(userADb, 'personal_accuracy_summaries', `personal__${USER_A_UID}__ALL_USD__usd_reaction__15m`), {
          id: `personal__${USER_A_UID}__ALL_USD__usd_reaction__15m`,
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
          lastComputedUtc: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );
      await assertFails(
        updateDoc(personalSummaryRef, {
          indicatorScope: INDICATOR_ID,
          lastComputedUtc: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );

      // Ordinary user blocked from verified_accuracy_summaries
      const canonicalVerifiedEconId = 'verified__shared__ALL_USD__economic_forecast';
      await assertFails(
        setDoc(doc(userADb, 'verified_accuracy_summaries', canonicalVerifiedEconId), {
          id: canonicalVerifiedEconId,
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
      const verifiedSumRef = doc(adminDb, 'verified_accuracy_summaries', canonicalVerifiedEconId);
      await assertSucceeds(
        setDoc(verifiedSumRef, {
          id: canonicalVerifiedEconId,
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

    it('hardens /personal_accuracy_summaries against inconsistent accuracyRate, fabricated counts, invalid IDs, invalid indicator scopes, and backdated timestamps', async () => {
      const userADb = verifiedAuth(USER_A_UID, 'usera@example.com').firestore();
      const userBDb = verifiedAuth(USER_B_UID, 'userb@example.com').firestore();
      const unverifiedDb = unverifiedAuth('unverified_uid_001', 'unverified@example.com').firestore();
      const pastTimestamp = Timestamp.fromDate(new Date('2025-01-01T00:00:00Z'));

      const validEconId = `personal__${USER_A_UID}__ALL_USD__economic_forecast`;
      const validEconRef = doc(userADb, 'personal_accuracy_summaries', validEconId);
      const validCpi1hId = `personal__${USER_A_UID}__${INDICATOR_CPI_ID}__usd_reaction__1h`;
      const validCpi1hRef = doc(userADb, 'personal_accuracy_summaries', validCpi1hId);

      // 1. Inconsistent accuracyRate rejected on create
      await assertFails(
        setDoc(validEconRef, {
          id: validEconId,
          ownerUid: USER_A_UID,
          indicatorScope: 'ALL_USD',
          metricScope: 'economic_forecast',
          verificationTier: 'personal_unverified',
          totalEvaluated: 100,
          correctCount: 1,
          incorrectCount: 99,
          inconclusiveCount: 0,
          accuracyRate: 1,
          lastComputedUtc: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );
      await assertFails(
        setDoc(validEconRef, {
          id: validEconId,
          ownerUid: USER_A_UID,
          indicatorScope: 'ALL_USD',
          metricScope: 'economic_forecast',
          verificationTier: 'personal_unverified',
          totalEvaluated: 3,
          correctCount: 1,
          incorrectCount: 2,
          inconclusiveCount: 0,
          accuracyRate: 0.34,
          lastComputedUtc: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );
      await assertFails(
        setDoc(validEconRef, {
          id: validEconId,
          ownerUid: USER_A_UID,
          indicatorScope: 'ALL_USD',
          metricScope: 'economic_forecast',
          verificationTier: 'personal_unverified',
          totalEvaluated: 2,
          correctCount: 0,
          incorrectCount: 0,
          inconclusiveCount: 2,
          accuracyRate: 1,
          lastComputedUtc: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );
      await assertFails(
        setDoc(validEconRef, {
          id: validEconId,
          ownerUid: USER_A_UID,
          indicatorScope: 'ALL_USD',
          metricScope: 'economic_forecast',
          verificationTier: 'personal_unverified',
          totalEvaluated: 2,
          correctCount: 2,
          incorrectCount: 0,
          inconclusiveCount: 0,
          accuracyRate: null,
          lastComputedUtc: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );
      await assertFails(
        setDoc(validEconRef, {
          id: validEconId,
          ownerUid: USER_A_UID,
          indicatorScope: 'ALL_USD',
          metricScope: 'economic_forecast',
          verificationTier: 'personal_unverified',
          totalEvaluated: 2,
          correctCount: 2,
          incorrectCount: 0,
          inconclusiveCount: 0,
          accuracyRate: Number.NaN,
          lastComputedUtc: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );

      // 2. Fabricated or inconsistent counts rejected on create
      await assertFails(
        setDoc(validEconRef, {
          id: validEconId,
          ownerUid: USER_A_UID,
          indicatorScope: 'ALL_USD',
          metricScope: 'economic_forecast',
          verificationTier: 'personal_unverified',
          totalEvaluated: 5,
          correctCount: 2,
          incorrectCount: 1,
          inconclusiveCount: 1,
          accuracyRate: 2 / 3,
          lastComputedUtc: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );
      await assertFails(
        setDoc(validEconRef, {
          id: validEconId,
          ownerUid: USER_A_UID,
          indicatorScope: 'ALL_USD',
          metricScope: 'economic_forecast',
          verificationTier: 'personal_unverified',
          totalEvaluated: 0,
          correctCount: -1,
          incorrectCount: 1,
          inconclusiveCount: 0,
          accuracyRate: 0,
          lastComputedUtc: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );
      await assertFails(
        setDoc(validEconRef, {
          id: validEconId,
          ownerUid: USER_A_UID,
          indicatorScope: 'ALL_USD',
          metricScope: 'economic_forecast',
          verificationTier: 'personal_unverified',
          totalEvaluated: 2,
          correctCount: 1.5,
          incorrectCount: 0.5,
          inconclusiveCount: 0,
          accuracyRate: 0.75,
          lastComputedUtc: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );

      // 3. Invalid or non-canonical summary document IDs rejected
      const invalidIdCases: Array<{
        docId: string;
        payloadId?: string;
        ownerUid?: string;
        indicatorScope?: string;
        metricScope?: 'economic_forecast' | 'usd_reaction';
      }> = [
        // Missing personal__ prefix
        { docId: `${USER_A_UID}__ALL_USD__economic_forecast` },
        // Verified prefix disallowed in personal_accuracy_summaries
        { docId: `verified__${USER_A_UID}__ALL_USD__economic_forecast` },
        // Foreign UID embedded in ID
        { docId: `personal__${USER_B_UID}__ALL_USD__economic_forecast` },
        // Reserved 'shared' ownerUid disallowed in personal_accuracy_summaries (F-03)
        { docId: 'personal__shared__ALL_USD__economic_forecast', ownerUid: 'shared' },
        // Missing reaction horizon on usd_reaction
        {
          docId: `personal__${USER_A_UID}__ALL_USD__usd_reaction`,
          metricScope: 'usd_reaction',
        },
        // Unsupported horizon
        {
          docId: `personal__${USER_A_UID}__ALL_USD__usd_reaction__5m`,
          metricScope: 'usd_reaction',
        },
        // metricScope mismatch against economic_forecast ID
        {
          docId: validEconId,
          metricScope: 'usd_reaction',
        },
        // metricScope mismatch against usd_reaction ID
        {
          docId: `personal__${USER_A_UID}__ALL_USD__usd_reaction__15m`,
          metricScope: 'economic_forecast',
        },
        // indicatorScope mismatch against ID segment
        {
          docId: validEconId,
          indicatorScope: INDICATOR_CPI_ID,
        },
        // Document ID mismatch against payload.id
        {
          docId: validEconId,
          payloadId: `personal__${USER_A_UID}__${INDICATOR_CPI_ID}__economic_forecast`,
        },
      ];

      for (const testCase of invalidIdCases) {
        await assertFails(
          setDoc(doc(userADb, 'personal_accuracy_summaries', testCase.docId), {
            id: testCase.payloadId ?? testCase.docId,
            ownerUid: testCase.ownerUid ?? USER_A_UID,
            indicatorScope: testCase.indicatorScope ?? 'ALL_USD',
            metricScope: testCase.metricScope ?? 'economic_forecast',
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
      }

      // 4. Invalid / unregistered indicatorScope rejected even with matching canonical ID
      for (const badScope of ['usd-nonexistent', 'FAKE_SCOPE']) {
        const badScopeId = `personal__${USER_A_UID}__${badScope}__economic_forecast`;
        await assertFails(
          setDoc(doc(userADb, 'personal_accuracy_summaries', badScopeId), {
            id: badScopeId,
            ownerUid: USER_A_UID,
            indicatorScope: badScope,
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
      }

      // 5. Backdated / client-supplied timestamps rejected on create
      await assertFails(
        setDoc(validEconRef, {
          id: validEconId,
          ownerUid: USER_A_UID,
          indicatorScope: 'ALL_USD',
          metricScope: 'economic_forecast',
          verificationTier: 'personal_unverified',
          totalEvaluated: 1,
          correctCount: 1,
          incorrectCount: 0,
          inconclusiveCount: 0,
          accuracyRate: 1,
          lastComputedUtc: pastTimestamp,
          updatedAt: serverTimestamp(),
        }),
      );
      await assertFails(
        setDoc(validEconRef, {
          id: validEconId,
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
          updatedAt: pastTimestamp,
        }),
      );

      // 6. Unverified email user and admin_verified spoofing rejected
      await assertFails(
        setDoc(doc(unverifiedDb, 'personal_accuracy_summaries', 'personal__unverified_uid_001__ALL_USD__economic_forecast'), {
          id: 'personal__unverified_uid_001__ALL_USD__economic_forecast',
          ownerUid: 'unverified_uid_001',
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
      await assertFails(
        setDoc(validEconRef, {
          id: validEconId,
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

      // 7. Valid canonical creates succeed (ALL_USD + seeded indicator + rational 1/3 rate)
      await assertSucceeds(
        setDoc(validEconRef, {
          id: validEconId,
          ownerUid: USER_A_UID,
          indicatorScope: 'ALL_USD',
          metricScope: 'economic_forecast',
          verificationTier: 'personal_unverified',
          totalEvaluated: 4,
          correctCount: 1,
          incorrectCount: 2,
          inconclusiveCount: 1,
          accuracyRate: 1 / 3,
          lastComputedUtc: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );
      await assertSucceeds(
        setDoc(validCpi1hRef, {
          id: validCpi1hId,
          ownerUid: USER_A_UID,
          indicatorScope: INDICATOR_CPI_ID,
          metricScope: 'usd_reaction',
          verificationTier: 'personal_unverified',
          totalEvaluated: 2,
          correctCount: 1,
          incorrectCount: 1,
          inconclusiveCount: 0,
          accuracyRate: 0.5,
          lastComputedUtc: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );

      // 8. Adversarial updates rejected (stale rate, mismatched totals, backdated timestamps, missing lastComputedUtc, immutable identity fields)
      await assertFails(
        updateDoc(validEconRef, {
          totalEvaluated: 4,
          correctCount: 2,
          incorrectCount: 1,
          inconclusiveCount: 1,
          accuracyRate: 1 / 3,
          lastComputedUtc: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );
      await assertFails(
        updateDoc(validEconRef, {
          totalEvaluated: 99,
          correctCount: 2,
          incorrectCount: 1,
          inconclusiveCount: 1,
          accuracyRate: 2 / 3,
          lastComputedUtc: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );
      await assertFails(
        updateDoc(validEconRef, {
          totalEvaluated: 4,
          correctCount: 2,
          incorrectCount: 1,
          inconclusiveCount: 1,
          accuracyRate: 2 / 3,
          lastComputedUtc: pastTimestamp,
          updatedAt: serverTimestamp(),
        }),
      );
      await assertFails(
        updateDoc(validEconRef, {
          totalEvaluated: 4,
          correctCount: 2,
          incorrectCount: 1,
          inconclusiveCount: 1,
          accuracyRate: 2 / 3,
          lastComputedUtc: serverTimestamp(),
          updatedAt: pastTimestamp,
        }),
      );
      await assertFails(
        updateDoc(validEconRef, {
          totalEvaluated: 4,
          correctCount: 2,
          incorrectCount: 1,
          inconclusiveCount: 1,
          accuracyRate: 2 / 3,
          updatedAt: serverTimestamp(),
        }),
      );
      await assertFails(
        updateDoc(validEconRef, {
          ownerUid: USER_B_UID,
          lastComputedUtc: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );
      await assertFails(
        updateDoc(validEconRef, {
          verificationTier: 'admin_verified',
          lastComputedUtc: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );

      // 9. Valid update succeeds (2/3 accuracy rate)
      await assertSucceeds(
        updateDoc(validEconRef, {
          totalEvaluated: 4,
          correctCount: 2,
          incorrectCount: 1,
          inconclusiveCount: 1,
          accuracyRate: 2 / 3,
          lastComputedUtc: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );

      // 10. Cross-user isolation & delete denial preserved
      await assertFails(getDoc(doc(userBDb, 'personal_accuracy_summaries', validEconId)));
      await assertFails(
        updateDoc(doc(userBDb, 'personal_accuracy_summaries', validEconId), {
          totalEvaluated: 4,
          correctCount: 4,
          incorrectCount: 0,
          inconclusiveCount: 0,
          accuracyRate: 1,
          lastComputedUtc: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );
      await assertFails(deleteDoc(validEconRef));
    });

    it('hardens /verified_accuracy_summaries (F-05) against inconsistent accuracyRate, invalid canonical IDs, invalid indicator scopes, invalid timestamps, and unauthorized update fields', async () => {
      const userADb = verifiedAuth(USER_A_UID, 'usera@example.com').firestore();
      const adminDb = verifiedAuth(ADMIN_UID, 'admin@example.com').firestore();
      const pastTimestamp = Timestamp.fromDate(new Date('2025-01-01T00:00:00Z'));

      const validSharedEconId = 'verified__shared__ALL_USD__economic_forecast';
      const validSharedEconRef = doc(adminDb, 'verified_accuracy_summaries', validSharedEconId);
      const validOwnerEconId = `verified__${USER_A_UID}__ALL_USD__economic_forecast`;
      const validOwnerEconRef = doc(adminDb, 'verified_accuracy_summaries', validOwnerEconId);
      const validSharedCpi1hId = `verified__shared__${INDICATOR_CPI_ID}__usd_reaction__1h`;
      const validSharedCpi1hRef = doc(adminDb, 'verified_accuracy_summaries', validSharedCpi1hId);
      const validOwnerCpi30mId = `verified__${USER_A_UID}__${INDICATOR_CPI_ID}__usd_reaction__30m`;

      // 1. Inconsistent accuracyRate rejected on create (overstated, understated, non-null when resolved==0, null when resolved>0)
      const invalidRateCases = [
        { totalEvaluated: 100, correctCount: 1, incorrectCount: 99, inconclusiveCount: 0, accuracyRate: 1 },
        { totalEvaluated: 4, correctCount: 2, incorrectCount: 2, inconclusiveCount: 0, accuracyRate: 0.25 },
        { totalEvaluated: 2, correctCount: 0, incorrectCount: 0, inconclusiveCount: 2, accuracyRate: 0 },
        { totalEvaluated: 2, correctCount: 1, incorrectCount: 1, inconclusiveCount: 0, accuracyRate: null },
        { totalEvaluated: 3, correctCount: 1, incorrectCount: 2, inconclusiveCount: 0, accuracyRate: 0.34 },
      ];
      for (const badMetrics of invalidRateCases) {
        await assertFails(
          setDoc(validSharedEconRef, {
            id: validSharedEconId,
            ownerUid: null,
            indicatorScope: 'ALL_USD',
            metricScope: 'economic_forecast',
            verificationTier: 'admin_verified',
            ...badMetrics,
            lastComputedUtc: serverTimestamp(),
            updatedAt: serverTimestamp(),
          }),
        );
      }

      // 2. Non-canonical, mismatched, reserved, and wrong-prefix summary IDs rejected on create
      const invalidIdCases: Array<{
        docId: string;
        payloadId?: string;
        ownerUid: string | null;
        indicatorScope?: string;
        metricScope?: string;
      }> = [
        // Legacy unprefixed ID
        { docId: 'ALL_USD__economic_forecast', ownerUid: null },
        // Personal prefix rejected on verified collection
        { docId: `personal__${USER_A_UID}__ALL_USD__economic_forecast`, ownerUid: USER_A_UID },
        // Shared ID with non-null ownerUid rejected
        { docId: validSharedEconId, ownerUid: USER_A_UID },
        // Owner-scoped ID with null ownerUid rejected
        { docId: validOwnerEconId, ownerUid: null },
        // Owner-scoped ID with mismatched ownerUid rejected
        { docId: validOwnerEconId, ownerUid: USER_B_UID },
        // Reserved 'shared' ownerUid rejected
        { docId: validSharedEconId, ownerUid: 'shared' },
        // Invalid usd_reaction horizon suffix
        { docId: 'verified__shared__ALL_USD__usd_reaction__2h', ownerUid: null, metricScope: 'usd_reaction' },
        // Missing usd_reaction horizon suffix
        { docId: 'verified__shared__ALL_USD__usd_reaction', ownerUid: null, metricScope: 'usd_reaction' },
        // metricScope mismatch against usd_reaction ID
        { docId: 'verified__shared__ALL_USD__usd_reaction__15m', ownerUid: null, metricScope: 'economic_forecast' },
        // indicatorScope mismatch against ID segment
        { docId: validSharedEconId, ownerUid: null, indicatorScope: INDICATOR_CPI_ID },
        // Document ID mismatch against payload.id
        { docId: validSharedEconId, payloadId: `verified__shared__${INDICATOR_CPI_ID}__economic_forecast`, ownerUid: null },
      ];
      for (const testCase of invalidIdCases) {
        await assertFails(
          setDoc(doc(adminDb, 'verified_accuracy_summaries', testCase.docId), {
            id: testCase.payloadId ?? testCase.docId,
            ownerUid: testCase.ownerUid,
            indicatorScope: testCase.indicatorScope ?? 'ALL_USD',
            metricScope: testCase.metricScope ?? 'economic_forecast',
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
      }

      // 3. Invalid / unregistered indicatorScope rejected even with matching canonical ID
      for (const badScope of ['usd-nonexistent', 'FAKE_SCOPE']) {
        const badSharedId = `verified__shared__${badScope}__economic_forecast`;
        await assertFails(
          setDoc(doc(adminDb, 'verified_accuracy_summaries', badSharedId), {
            id: badSharedId,
            ownerUid: null,
            indicatorScope: badScope,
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
      }

      // 4. Backdated / client-supplied lastComputedUtc or updatedAt rejected on create
      await assertFails(
        setDoc(validSharedEconRef, {
          id: validSharedEconId,
          ownerUid: null,
          indicatorScope: 'ALL_USD',
          metricScope: 'economic_forecast',
          verificationTier: 'admin_verified',
          totalEvaluated: 1,
          correctCount: 1,
          incorrectCount: 0,
          inconclusiveCount: 0,
          accuracyRate: 1,
          lastComputedUtc: pastTimestamp,
          updatedAt: serverTimestamp(),
        }),
      );
      await assertFails(
        setDoc(validSharedEconRef, {
          id: validSharedEconId,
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
          updatedAt: pastTimestamp,
        }),
      );

      // 5. Ordinary user remains blocked from creating verified summaries
      await assertFails(
        setDoc(doc(userADb, 'verified_accuracy_summaries', validSharedEconId), {
          id: validSharedEconId,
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

      // 6. Valid shared and owner-scoped canonical creates succeed (ALL_USD + seeded indicator + rational 1/3 rate)
      await assertSucceeds(
        setDoc(validSharedEconRef, {
          id: validSharedEconId,
          ownerUid: null,
          indicatorScope: 'ALL_USD',
          metricScope: 'economic_forecast',
          verificationTier: 'admin_verified',
          totalEvaluated: 4,
          correctCount: 1,
          incorrectCount: 2,
          inconclusiveCount: 1,
          accuracyRate: 1 / 3,
          lastComputedUtc: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );
      await assertSucceeds(
        setDoc(validOwnerEconRef, {
          id: validOwnerEconId,
          ownerUid: USER_A_UID,
          indicatorScope: 'ALL_USD',
          metricScope: 'economic_forecast',
          verificationTier: 'admin_verified',
          totalEvaluated: 2,
          correctCount: 1,
          incorrectCount: 1,
          inconclusiveCount: 0,
          accuracyRate: 0.5,
          lastComputedUtc: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );
      await assertSucceeds(
        setDoc(validSharedCpi1hRef, {
          id: validSharedCpi1hId,
          ownerUid: null,
          indicatorScope: INDICATOR_CPI_ID,
          metricScope: 'usd_reaction',
          verificationTier: 'admin_verified',
          totalEvaluated: 2,
          correctCount: 0,
          incorrectCount: 0,
          inconclusiveCount: 2,
          accuracyRate: null,
          lastComputedUtc: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );
      await assertSucceeds(
        setDoc(doc(adminDb, 'verified_accuracy_summaries', validOwnerCpi30mId), {
          id: validOwnerCpi30mId,
          ownerUid: USER_A_UID,
          indicatorScope: INDICATOR_CPI_ID,
          metricScope: 'usd_reaction',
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

      // 7. Adversarial updates rejected (inconsistent rate, backdated lastComputedUtc, missing lastComputedUtc, unauthorized/immutable fields)
      await assertFails(
        updateDoc(validSharedEconRef, {
          totalEvaluated: 4,
          correctCount: 2,
          incorrectCount: 1,
          inconclusiveCount: 1,
          accuracyRate: 1 / 3,
          lastComputedUtc: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );
      await assertFails(
        updateDoc(validSharedEconRef, {
          totalEvaluated: 4,
          correctCount: 2,
          incorrectCount: 1,
          inconclusiveCount: 1,
          accuracyRate: 2 / 3,
          lastComputedUtc: pastTimestamp,
          updatedAt: serverTimestamp(),
        }),
      );
      await assertFails(
        updateDoc(validSharedEconRef, {
          totalEvaluated: 4,
          correctCount: 2,
          incorrectCount: 1,
          inconclusiveCount: 1,
          accuracyRate: 2 / 3,
          updatedAt: serverTimestamp(),
        }),
      );
      await assertFails(
        updateDoc(validSharedEconRef, {
          ownerUid: USER_A_UID,
          lastComputedUtc: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );
      await assertFails(
        updateDoc(validSharedEconRef, {
          indicatorScope: INDICATOR_CPI_ID,
          lastComputedUtc: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );
      await assertFails(
        updateDoc(validSharedEconRef, {
          verificationTier: 'personal_unverified',
          lastComputedUtc: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );
      await assertFails(
        updateDoc(validSharedEconRef, {
          totalEvaluated: 4,
          correctCount: 2,
          incorrectCount: 1,
          inconclusiveCount: 1,
          accuracyRate: 2 / 3,
          extraField: true,
          lastComputedUtc: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );

      // 8. Valid 7-field updates succeed on both shared and owner-scoped verified summaries
      await assertSucceeds(
        updateDoc(validSharedEconRef, {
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
        updateDoc(validOwnerEconRef, {
          totalEvaluated: 3,
          correctCount: 3,
          incorrectCount: 0,
          inconclusiveCount: 0,
          accuracyRate: 1,
          lastComputedUtc: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );

      // 9. Delete denial preserved
      await assertFails(deleteDoc(validSharedEconRef));
      await assertFails(deleteDoc(validOwnerEconRef));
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

  describe('6. Stage D/E Pre-Write Query, Missing-Document & Lifecycle Regression Guards', () => {
    beforeEach(async () => {
      // Top-level seedBaseFixtures() seeds PERSONAL_SNAPSHOT_A_ID for USER_A_UID.
      // Clear it here so USER_A_UID starts with zero documents in all four owner-scoped collections.
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        await deleteDoc(doc(ctx.firestore(), 'personal_market_snapshots', PERSONAL_SNAPSHOT_A_ID));
      });
    });

    it('denies missing-document getDoc reads across all four owner-scoped collections for verified users', async () => {
      const userADb = verifiedAuth(USER_A_UID, 'usera@example.com').firestore();
      const adminDb = verifiedAuth(ADMIN_UID, 'admin@example.com').firestore();

      await assertFails(
        getDoc(doc(userADb, 'pre_release_forecasts', `${USER_A_UID}__missing_forecast`)),
      );
      await assertFails(
        getDoc(doc(adminDb, 'pre_release_forecasts', `${USER_A_UID}__missing_forecast`)),
      );
      await assertFails(
        getDoc(doc(userADb, 'personal_market_snapshots', `${USER_A_UID}__missing_snapshot`)),
      );
      await assertFails(
        getDoc(doc(userADb, 'personal_evaluations', `${USER_A_UID}__missing_evaluation`)),
      );
      await assertFails(
        getDoc(doc(userADb, 'personal_accuracy_summaries', `${USER_A_UID}__missing_summary`)),
      );
    });

    it('allows empty ownerUid equality queries when USER_A_UID has no records in each owner-scoped collection', async () => {
      const userADb = verifiedAuth(USER_A_UID, 'usera@example.com').firestore();

      const collections = [
        'pre_release_forecasts',
        'personal_market_snapshots',
        'personal_evaluations',
        'personal_accuracy_summaries',
      ] as const;

      for (const collectionName of collections) {
        const emptySnap = await assertSucceeds(
          getDocs(
            query(
              collection(userADb, collectionName),
              where('ownerUid', '==', USER_A_UID),
            ),
          ),
        );
        expect(emptySnap.empty).toBe(true);
        expect(emptySnap.docs).toHaveLength(0);
      }
    });

    it('blocks User B from querying User A pre_release_forecasts with ownerUid equality', async () => {
      const userADb = verifiedAuth(USER_A_UID, 'usera@example.com').firestore();
      const userBDb = verifiedAuth(USER_B_UID, 'userb@example.com').firestore();
      const draftId = `${USER_A_UID}__${INDICATOR_ID}__2099-01__cross_query_draft`;
      const lockedId = `${USER_A_UID}__${INDICATOR_ID}__2099-01__cross_query_locked`;

      await assertSucceeds(
        setDoc(doc(userADb, 'pre_release_forecasts', draftId), {
          id: draftId,
          ownerUid: USER_A_UID,
          indicatorId: INDICATOR_ID,
          releaseId: RELEASE_FUTURE_ID,
          referencePeriod: '2099-01',
          forecastValue: 205,
          forecastRangeLow: 190,
          forecastRangeHigh: 220,
          economicBias: 'above_consensus',
          usdDirectionPrediction: 'bullish',
          usdPairScope: 'DXY',
          confidenceNote: 'User A private draft.',
          lockState: 'draft',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
          lockedAt: null,
        }),
      );

      await assertSucceeds(
        setDoc(doc(userADb, 'pre_release_forecasts', lockedId), {
          id: lockedId,
          ownerUid: USER_A_UID,
          indicatorId: INDICATOR_ID,
          releaseId: RELEASE_FUTURE_ID,
          referencePeriod: '2099-01',
          forecastValue: 210,
          forecastRangeLow: 195,
          forecastRangeHigh: 225,
          economicBias: 'above_consensus',
          usdDirectionPrediction: 'bullish',
          usdPairScope: 'DXY',
          confidenceNote: 'User A locked forecast.',
          lockState: 'locked',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
          lockedAt: serverTimestamp(),
        }),
      );

      await assertFails(
        getDocs(
          query(
            collection(userBDb, 'pre_release_forecasts'),
            where('ownerUid', '==', USER_A_UID),
          ),
        ),
      );
    });

    it('supports pre_release_forecasts draft and locked creation flows with empty owner query, post-write readback, and duplicate rejection', async () => {
      const userADb = verifiedAuth(USER_A_UID, 'usera@example.com').firestore();

      // 1. Draft flow: empty query -> setDoc -> getDoc -> duplicate setDoc fails
      const emptyDrafts = await assertSucceeds(
        getDocs(
          query(
            collection(userADb, 'pre_release_forecasts'),
            where('ownerUid', '==', USER_A_UID),
          ),
        ),
      );
      expect(emptyDrafts.empty).toBe(true);

      const draftId = `${USER_A_UID}__${INDICATOR_ID}__2099-01__seq_draft`;
      const draftRef = doc(userADb, 'pre_release_forecasts', draftId);
      const buildDraftDoc = () => ({
        id: draftId,
        ownerUid: USER_A_UID,
        indicatorId: INDICATOR_ID,
        releaseId: RELEASE_FUTURE_ID,
        referencePeriod: '2099-01',
        forecastValue: 204,
        forecastRangeLow: 185,
        forecastRangeHigh: 220,
        economicBias: 'inline',
        usdDirectionPrediction: 'neutral',
        usdPairScope: 'DXY',
        confidenceNote: 'Draft lifecycle sequence.',
        lockState: 'draft',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        lockedAt: null,
      });

      await assertSucceeds(setDoc(draftRef, buildDraftDoc()));
      const draftReadback = await assertSucceeds(getDoc(draftRef));
      expect(draftReadback.exists()).toBe(true);
      expect(draftReadback.data()?.lockState).toBe('draft');

      // Advance clock past createdAt so repeated setDoc with createdAt: serverTimestamp() cannot match existing().createdAt
      await new Promise((resolve) => setTimeout(resolve, 10));
      await assertFails(setDoc(draftRef, buildDraftDoc()));

      // 2. Direct locked flow: owner query -> setDoc(locked) -> getDoc -> duplicate setDoc fails
      const lockedQuery = await assertSucceeds(
        getDocs(
          query(
            collection(userADb, 'pre_release_forecasts'),
            where('ownerUid', '==', USER_A_UID),
          ),
        ),
      );
      expect(lockedQuery.docs.some((d) => d.id === `${USER_A_UID}__${INDICATOR_ID}__2099-01__seq_locked`)).toBe(false);

      const lockedId = `${USER_A_UID}__${INDICATOR_ID}__2099-01__seq_locked`;
      const lockedRef = doc(userADb, 'pre_release_forecasts', lockedId);
      const buildLockedDoc = () => ({
        id: lockedId,
        ownerUid: USER_A_UID,
        indicatorId: INDICATOR_ID,
        releaseId: RELEASE_FUTURE_ID,
        referencePeriod: '2099-01',
        forecastValue: 215,
        forecastRangeLow: 200,
        forecastRangeHigh: 230,
        economicBias: 'above_consensus',
        usdDirectionPrediction: 'bullish',
        usdPairScope: 'DXY',
        confidenceNote: 'Direct locked lifecycle sequence.',
        lockState: 'locked',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        lockedAt: serverTimestamp(),
      });

      await assertSucceeds(setDoc(lockedRef, buildLockedDoc()));
      const lockedReadback = await assertSucceeds(getDoc(lockedRef));
      expect(lockedReadback.exists()).toBe(true);
      expect(lockedReadback.data()?.lockState).toBe('locked');

      await assertFails(setDoc(lockedRef, buildLockedDoc()));
    });

    it('supports personal_market_snapshots creation with empty owner query, post-write readback, and duplicate rejection', async () => {
      const userADb = verifiedAuth(USER_A_UID, 'usera@example.com').firestore();

      const emptySnap = await assertSucceeds(
        getDocs(
          query(
            collection(userADb, 'personal_market_snapshots'),
            where('ownerUid', '==', USER_A_UID),
          ),
        ),
      );
      expect(emptySnap.empty).toBe(true);

      const snapshotId = `${USER_A_UID}__${RELEASE_ID}__GBPUSD`;
      const snapshotRef = doc(userADb, 'personal_market_snapshots', snapshotId);
      const buildSnapshotDoc = (priceAtRelease = 1.2945) => ({
        id: snapshotId,
        ownerUid: USER_A_UID,
        releaseId: RELEASE_ID,
        indicatorId: INDICATOR_ID,
        pairSymbol: 'GBPUSD',
        verificationStatus: 'personal_unverified',
        sourceName: 'Researcher A Personal Feed',
        sourceUrl: 'https://example.org/gbpusd-personal-seq',
        releaseTimestampUtc: Timestamp.fromDate(new Date('2026-11-06T13:30:00Z')),
        collectedUtc: serverTimestamp(),
        priceAtRelease,
        priceAt15m: 1.289,
        priceAt30m: null,
        priceAt1h: null,
        priceAt4h: null,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      await assertSucceeds(setDoc(snapshotRef, buildSnapshotDoc()));
      const readback = await assertSucceeds(getDoc(snapshotRef));
      expect(readback.exists()).toBe(true);
      expect(readback.data()?.pairSymbol).toBe('GBPUSD');

      await new Promise((resolve) => setTimeout(resolve, 10));
      await assertFails(setDoc(snapshotRef, buildSnapshotDoc(1.3)));
    });

    it('supports personal_evaluations creation with empty owner query, post-write readback, and duplicate rejection', async () => {
      const userADb = verifiedAuth(USER_A_UID, 'usera@example.com').firestore();
      const lockedForecastId = `${USER_A_UID}__${INDICATOR_ID}__2026-11-eval-seq`;

      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        const fixedPast = Timestamp.fromDate(new Date('2026-11-05T12:00:00Z'));
        await setDoc(doc(ctx.firestore(), 'pre_release_forecasts', lockedForecastId), {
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
          confidenceNote: 'Locked before Nov release for evaluation sequence.',
          lockState: 'locked',
          createdAt: fixedPast,
          updatedAt: fixedPast,
          lockedAt: fixedPast,
        });
      });

      const emptyEvals = await assertSucceeds(
        getDocs(
          query(
            collection(userADb, 'personal_evaluations'),
            where('ownerUid', '==', USER_A_UID),
          ),
        ),
      );
      expect(emptyEvals.empty).toBe(true);

      const evalId = `${lockedForecastId}__rev0__15m`;
      const evalRef = doc(userADb, 'personal_evaluations', evalId);
      const evalPayload = {
        id: evalId,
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
      };

      await assertSucceeds(setDoc(evalRef, evalPayload));
      const readback = await assertSucceeds(getDoc(evalRef));
      expect(readback.exists()).toBe(true);
      expect(readback.data()?.economicOutcome).toBe('correct');

      await assertFails(setDoc(evalRef, evalPayload));
    });

    it('supports personal_accuracy_summaries empty owner query, initial setDoc, populated owner query, allowed update, post-update readback, and immutable field protection', async () => {
      const userADb = verifiedAuth(USER_A_UID, 'usera@example.com').firestore();
      const summaryId = `personal__${USER_A_UID}__ALL_USD__economic_forecast`;
      const summaryRef = doc(userADb, 'personal_accuracy_summaries', summaryId);

      // 1. Empty owner query before initial summary creation
      const emptySummaries = await assertSucceeds(
        getDocs(
          query(
            collection(userADb, 'personal_accuracy_summaries'),
            where('ownerUid', '==', USER_A_UID),
          ),
        ),
      );
      expect(emptySummaries.empty).toBe(true);

      // 2. Initial setDoc creation + post-write readback
      await assertSucceeds(
        setDoc(summaryRef, {
          id: summaryId,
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
      const initialReadback = await assertSucceeds(getDoc(summaryRef));
      expect(initialReadback.exists()).toBe(true);
      expect(initialReadback.data()?.totalEvaluated).toBe(1);

      // 3. Subsequent owner query returns the existing summary
      const populatedSummaries = await assertSucceeds(
        getDocs(
          query(
            collection(userADb, 'personal_accuracy_summaries'),
            where('ownerUid', '==', USER_A_UID),
          ),
        ),
      );
      expect(populatedSummaries.docs.map((d) => d.id)).toEqual([summaryId]);

      // 4. Permitted update of the 7 allowed mutable fields + post-update readback
      await assertSucceeds(
        updateDoc(summaryRef, {
          totalEvaluated: 2,
          correctCount: 1,
          incorrectCount: 1,
          inconclusiveCount: 0,
          accuracyRate: 0.5,
          lastComputedUtc: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );
      const updatedReadback = await assertSucceeds(getDoc(summaryRef));
      expect(updatedReadback.exists()).toBe(true);
      expect(updatedReadback.data()?.totalEvaluated).toBe(2);
      expect(updatedReadback.data()?.accuracyRate).toBe(0.5);

      // 5. Repeated setDoc/update attempting to alter immutable scope fields or delete fails
      await assertFails(
        setDoc(summaryRef, {
          id: summaryId,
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
      await assertFails(deleteDoc(summaryRef));
    });

    it('supports draft deletion verification via ownerUid query while denying cross-user access', async () => {
      const userADb = verifiedAuth(USER_A_UID, 'usera@example.com').firestore();
      const userBDb = verifiedAuth(USER_B_UID, 'userb@example.com').firestore();
      const draftId = `${USER_A_UID}__${INDICATOR_ID}__2099-01__delete_seq`;
      const draftRef = doc(userADb, 'pre_release_forecasts', draftId);

      await assertSucceeds(
        setDoc(draftRef, {
          id: draftId,
          ownerUid: USER_A_UID,
          indicatorId: INDICATOR_ID,
          releaseId: RELEASE_FUTURE_ID,
          referencePeriod: '2099-01',
          forecastValue: 202,
          forecastRangeLow: 185,
          forecastRangeHigh: 215,
          economicBias: 'inline',
          usdDirectionPrediction: 'neutral',
          usdPairScope: 'DXY',
          confidenceNote: 'Draft slated for deletion verification.',
          lockState: 'draft',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
          lockedAt: null,
        }),
      );

      // Confirm ownerUid equality query finds the created draft
      const beforeDeleteQuery = await assertSucceeds(
        getDocs(
          query(
            collection(userADb, 'pre_release_forecasts'),
            where('ownerUid', '==', USER_A_UID),
          ),
        ),
      );
      expect(beforeDeleteQuery.docs.some((d) => d.id === draftId)).toBe(true);

      // Another user cannot read, query, or delete User A's draft
      await assertFails(getDoc(doc(userBDb, 'pre_release_forecasts', draftId)));
      await assertFails(
        getDocs(
          query(
            collection(userBDb, 'pre_release_forecasts'),
            where('ownerUid', '==', USER_A_UID),
          ),
        ),
      );
      await assertFails(deleteDoc(doc(userBDb, 'pre_release_forecasts', draftId)));

      // Owner deletes the draft and confirms removal via the same ownerUid equality query
      await assertSucceeds(deleteDoc(draftRef));

      const afterDeleteQuery = await assertSucceeds(
        getDocs(
          query(
            collection(userADb, 'pre_release_forecasts'),
            where('ownerUid', '==', USER_A_UID),
          ),
        ),
      );
      expect(afterDeleteQuery.docs.some((d) => d.id === draftId)).toBe(false);
      expect(afterDeleteQuery.empty).toBe(true);

      // Cross-user direct access remains denied after deletion
      await assertFails(getDoc(doc(userBDb, 'pre_release_forecasts', draftId)));
    });

    it('supports personal_market_snapshots ownerUid query, null-only backfill, cross-user denial, and immutable field protection', async () => {
      const userADb = verifiedAuth(USER_A_UID, 'usera@example.com').firestore();
      const userBDb = verifiedAuth(USER_B_UID, 'userb@example.com').firestore();
      const snapshotId = `${USER_A_UID}__${RELEASE_ID}__EURUSD`;
      const snapshotRef = doc(userADb, 'personal_market_snapshots', snapshotId);

      await assertSucceeds(
        setDoc(snapshotRef, {
          id: snapshotId,
          ownerUid: USER_A_UID,
          releaseId: RELEASE_ID,
          indicatorId: INDICATOR_ID,
          pairSymbol: 'EURUSD',
          verificationStatus: 'personal_unverified',
          sourceName: 'Researcher A Personal Feed',
          sourceUrl: 'https://example.org/eurusd-backfill-seq',
          releaseTimestampUtc: Timestamp.fromDate(new Date('2026-11-06T13:30:00Z')),
          collectedUtc: serverTimestamp(),
          priceAtRelease: 1.081,
          priceAt15m: null,
          priceAt30m: null,
          priceAt1h: null,
          priceAt4h: null,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );

      // Confirm ownerUid equality query finds the snapshot
      const ownerQuery = await assertSucceeds(
        getDocs(
          query(
            collection(userADb, 'personal_market_snapshots'),
            where('ownerUid', '==', USER_A_UID),
          ),
        ),
      );
      expect(ownerQuery.docs.some((d) => d.id === snapshotId)).toBe(true);

      // Owner can backfill null horizon price fields
      await assertSucceeds(
        updateDoc(snapshotRef, {
          priceAt15m: 1.0825,
          updatedAt: serverTimestamp(),
        }),
      );
      const readback = await assertSucceeds(getDoc(snapshotRef));
      expect(readback.exists()).toBe(true);
      expect(readback.data()?.priceAtRelease).toBe(1.081);
      expect(readback.data()?.priceAt15m).toBe(1.0825);

      // Unauthorized user cannot read, query, or backfill User A's personal snapshot
      await assertFails(getDoc(doc(userBDb, 'personal_market_snapshots', snapshotId)));
      await assertFails(
        getDocs(
          query(
            collection(userBDb, 'personal_market_snapshots'),
            where('ownerUid', '==', USER_A_UID),
          ),
        ),
      );
      await assertFails(
        updateDoc(doc(userBDb, 'personal_market_snapshots', snapshotId), {
          priceAt30m: 1.083,
          updatedAt: serverTimestamp(),
        }),
      );

      // Immutable prices, prohibited zero values, immutable metadata, and delete remain blocked
      await assertFails(
        updateDoc(snapshotRef, {
          priceAtRelease: 1.09,
          updatedAt: serverTimestamp(),
        }),
      );
      await assertFails(
        updateDoc(snapshotRef, {
          priceAt15m: null,
          updatedAt: serverTimestamp(),
        }),
      );
      await assertFails(
        updateDoc(snapshotRef, {
          priceAt30m: 0,
          updatedAt: serverTimestamp(),
        }),
      );
      await assertFails(
        updateDoc(snapshotRef, {
          pairSymbol: 'USDJPY',
          updatedAt: serverTimestamp(),
        }),
      );
      await assertFails(
        updateDoc(snapshotRef, {
          verificationStatus: 'admin_verified',
          updatedAt: serverTimestamp(),
        }),
      );
      await assertFails(deleteDoc(snapshotRef));
    });

    it('supports research_evidence forecast linking after ownerUid forecast query while enforcing cross-user isolation', async () => {
      const userADb = verifiedAuth(USER_A_UID, 'usera@example.com').firestore();
      const userBDb = verifiedAuth(USER_B_UID, 'userb@example.com').firestore();
      const forecastId = `${USER_A_UID}__${INDICATOR_ID}__2099-01__ev_link`;
      const evidenceId = `${USER_A_UID}__ev_linked_001`;

      await assertSucceeds(
        setDoc(doc(userADb, 'pre_release_forecasts', forecastId), {
          id: forecastId,
          ownerUid: USER_A_UID,
          indicatorId: INDICATOR_ID,
          releaseId: RELEASE_FUTURE_ID,
          referencePeriod: '2099-01',
          forecastValue: 208,
          forecastRangeLow: 192,
          forecastRangeHigh: 224,
          economicBias: 'above_consensus',
          usdDirectionPrediction: 'bullish',
          usdPairScope: 'DXY',
          confidenceNote: 'Pre-release payroll thesis.',
          lockState: 'draft',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
          lockedAt: null,
        }),
      );

      // Confirm ownerUid equality query finds the owned forecast before linking evidence
      const forecastQuery = await assertSucceeds(
        getDocs(
          query(
            collection(userADb, 'pre_release_forecasts'),
            where('ownerUid', '==', USER_A_UID),
          ),
        ),
      );
      expect(forecastQuery.docs.some((d) => d.id === forecastId)).toBe(true);

      // Create research_evidence linked to that forecast
      const evidenceRef = doc(userADb, 'research_evidence', evidenceId);
      await assertSucceeds(
        setDoc(evidenceRef, {
          id: evidenceId,
          ownerUid: USER_A_UID,
          indicatorId: INDICATOR_ID,
          releaseId: RELEASE_FUTURE_ID,
          forecastId,
          title: 'Regional Manufacturing Employment Subindex',
          sourceName: 'Federal Reserve Bank',
          sourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
          sourcePublishedUtc: null,
          collectedUtc: serverTimestamp(),
          excerpt: 'Hiring diffusion subindex ticked higher ahead of Friday payrolls.',
          createdAt: serverTimestamp(),
        }),
      );

      // Owner can read back the linked evidence directly and via ownerUid query
      const readback = await assertSucceeds(getDoc(evidenceRef));
      expect(readback.exists()).toBe(true);
      expect(readback.data()?.forecastId).toBe(forecastId);
      expect(readback.data()?.ownerUid).toBe(USER_A_UID);

      const ownerEvidenceQuery = await assertSucceeds(
        getDocs(
          query(
            collection(userADb, 'research_evidence'),
            where('ownerUid', '==', USER_A_UID),
          ),
        ),
      );
      expect(ownerEvidenceQuery.docs.some((d) => d.id === evidenceId)).toBe(true);

      // Cross-user read, query, update, and delete remain denied
      await assertFails(getDoc(doc(userBDb, 'research_evidence', evidenceId)));
      await assertFails(
        getDocs(
          query(
            collection(userBDb, 'research_evidence'),
            where('ownerUid', '==', USER_A_UID),
          ),
        ),
      );
      await assertFails(
        updateDoc(doc(userBDb, 'research_evidence', evidenceId), {
          excerpt: 'Cross-user overwrite attempt.',
        }),
      );
      await assertFails(deleteDoc(doc(userBDb, 'research_evidence', evidenceId)));
    });

    it('enforces Priority 4 Research Evidence URL hardening, timestamps, link integrity, non-blank text, and shared URL regressions', async () => {
      const userADb = verifiedAuth(USER_A_UID, 'usera@example.com').firestore();
      const userBDb = verifiedAuth(USER_B_UID, 'userb@example.com').firestore();
      const adminDb = verifiedAuth(ADMIN_UID, 'admin@example.com').firestore();

      const cpiReleaseId = 'usd-cpi-core__2026-11';
      const userAForecastNfpId = `${USER_A_UID}__${INDICATOR_ID}__2099-01-p4`;
      const userAForecastCpiId = `${USER_A_UID}__${INDICATOR_CPI_ID}__2099-01-p4`;
      const userBForecastNfpId = `${USER_B_UID}__${INDICATOR_ID}__2099-01-p4`;
      const fixedPast = Timestamp.fromDate(new Date('2026-11-01T12:00:00Z'));

      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        const db = ctx.firestore();
        await setDoc(doc(db, 'economic_releases', cpiReleaseId), {
          id: cpiReleaseId,
          indicatorId: INDICATOR_CPI_ID,
          indicatorCode: 'CPI-CORE',
          referencePeriod: '2026-11',
          scheduledReleaseUtc: Timestamp.fromDate(new Date('2026-11-12T13:30:00Z')),
          sourcePublishedUtc: null,
          collectedUtc: null,
          actualValue: null,
          revisedFromValue: null,
          revisionNumber: 0,
          latestRevisionId: null,
          unitLabel: '% Change (MoM)',
          releaseStatus: 'scheduled',
          sourceUrl: null,
          createdAt: fixedPast,
          updatedAt: fixedPast,
        });
        await setDoc(doc(db, 'pre_release_forecasts', userAForecastNfpId), {
          id: userAForecastNfpId,
          ownerUid: USER_A_UID,
          indicatorId: INDICATOR_ID,
          releaseId: RELEASE_FUTURE_ID,
          referencePeriod: '2099-01',
          forecastValue: 205,
          forecastRangeLow: 190,
          forecastRangeHigh: 220,
          economicBias: 'inline',
          usdDirectionPrediction: 'bullish',
          usdPairScope: 'DXY',
          confidenceNote: 'NFP draft for Priority 4 link tests.',
          lockState: 'draft',
          createdAt: fixedPast,
          updatedAt: fixedPast,
          lockedAt: null,
        });
        await setDoc(doc(db, 'pre_release_forecasts', userAForecastCpiId), {
          id: userAForecastCpiId,
          ownerUid: USER_A_UID,
          indicatorId: INDICATOR_CPI_ID,
          releaseId: RELEASE_FUTURE_CPI_ID,
          referencePeriod: '2099-01',
          forecastValue: 0.2,
          forecastRangeLow: 0.1,
          forecastRangeHigh: 0.3,
          economicBias: 'inline',
          usdDirectionPrediction: 'neutral',
          usdPairScope: 'DXY',
          confidenceNote: 'CPI draft for Priority 4 mismatch tests.',
          lockState: 'draft',
          createdAt: fixedPast,
          updatedAt: fixedPast,
          lockedAt: null,
        });
        await setDoc(doc(db, 'pre_release_forecasts', userBForecastNfpId), {
          id: userBForecastNfpId,
          ownerUid: USER_B_UID,
          indicatorId: INDICATOR_ID,
          releaseId: RELEASE_FUTURE_ID,
          referencePeriod: '2099-01',
          forecastValue: 195,
          forecastRangeLow: 180,
          forecastRangeHigh: 210,
          economicBias: 'below_consensus',
          usdDirectionPrediction: 'bearish',
          usdPairScope: 'DXY',
          confidenceNote: 'User B NFP draft.',
          lockState: 'draft',
          createdAt: fixedPast,
          updatedAt: fixedPast,
          lockedAt: null,
        });
      });

      const baseEvidence = (
        id: string,
        overrides: Record<string, unknown> = {},
      ) => ({
        id,
        ownerUid: USER_A_UID,
        indicatorId: INDICATOR_ID,
        releaseId: RELEASE_FUTURE_ID,
        forecastId: userAForecastNfpId,
        title: 'Pre-Release Payroll Notes',
        sourceName: 'Bureau of Labor Statistics',
        sourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
        sourcePublishedUtc: null,
        collectedUtc: serverTimestamp(),
        excerpt: 'Claims data steady heading into the payroll survey week.',
        createdAt: serverTimestamp(),
        ...overrides,
      });

      // 1. Reject spoofed, userinfo, whitespace/control, localhost, IP literal, invalid host, and non-standard port URLs
      const badUrls = [
        'https://bls.gov@evil.example/fake',
        'https://user:pass@www.bls.gov/cpi',
        'https://@www.bls.gov/cpi',
        'https://localhost/cpi',
        'https://sub.localhost/cpi',
        'https://LOCALHOST/cpi',
        'https://printer.local/cpi',
        'https://127.0.0.1/cpi',
        'https://[::1]/cpi',
        'https://www.bls.gov:8443/cpi',
        'https://www.bls.gov:80/cpi',
        'https://www.bls.gov/path with space',
        'https://www.bls.gov/path\nline',
        'https://   ',
        'https://bls..gov/cpi',
        'https://-bls.gov/cpi',
        'http://www.bls.gov/cpi',
      ];
      for (let i = 0; i < badUrls.length; i += 1) {
        const id = `ev_bad_url_${i}`;
        await assertFails(
          setDoc(
            doc(userADb, 'research_evidence', id),
            baseEvidence(id, { sourceUrl: badUrls[i] }),
          ),
        );
      }

      // 2. Accept valid official agency, regional Fed, :443, and general external HTTPS URLs
      const goodUrls = [
        'https://www.bls.gov/news.release/empsit.nr0.htm',
        'https://www.clevelandfed.org/indicators-and-data/inflation-nowcasting',
        'https://fred.stlouisfed.org:443/series/PAYEMS',
        'https://www.reuters.com/markets/us/',
      ];
      for (let i = 0; i < goodUrls.length; i += 1) {
        const id = `ev_good_url_${i}`;
        await assertSucceeds(
          setDoc(
            doc(userADb, 'research_evidence', id),
            baseEvidence(id, { sourceUrl: goodUrls[i] }),
          ),
        );
      }

      // 3. Reject backdated/future collectedUtc and future sourcePublishedUtc; accept past published timestamp
      await assertFails(
        setDoc(
          doc(userADb, 'research_evidence', 'ev_backdated_collected'),
          baseEvidence('ev_backdated_collected', {
            collectedUtc: Timestamp.fromDate(new Date('2020-01-01T00:00:00Z')),
          }),
        ),
      );
      await assertFails(
        setDoc(
          doc(userADb, 'research_evidence', 'ev_future_collected'),
          baseEvidence('ev_future_collected', {
            collectedUtc: Timestamp.fromMillis(Date.now() + 3_600_000),
          }),
        ),
      );
      await assertFails(
        setDoc(
          doc(userADb, 'research_evidence', 'ev_future_published'),
          baseEvidence('ev_future_published', {
            sourcePublishedUtc: Timestamp.fromMillis(Date.now() + 86_400_000),
          }),
        ),
      );
      await assertSucceeds(
        setDoc(
          doc(userADb, 'research_evidence', 'ev_past_published'),
          baseEvidence('ev_past_published', {
            sourcePublishedUtc: Timestamp.fromDate(new Date('2026-11-05T13:30:00Z')),
          }),
        ),
      );

      // 4. Reject whitespace-only title, sourceName, and excerpt; allow multiline non-blank excerpt
      await assertFails(
        setDoc(
          doc(userADb, 'research_evidence', 'ev_blank_title'),
          baseEvidence('ev_blank_title', { title: '   \t\n ' }),
        ),
      );
      await assertFails(
        setDoc(
          doc(userADb, 'research_evidence', 'ev_blank_source'),
          baseEvidence('ev_blank_source', { sourceName: '   ' }),
        ),
      );
      await assertFails(
        setDoc(
          doc(userADb, 'research_evidence', 'ev_blank_excerpt'),
          baseEvidence('ev_blank_excerpt', { excerpt: '\n   \t\n' }),
        ),
      );
      await assertSucceeds(
        setDoc(
          doc(userADb, 'research_evidence', 'ev_multiline_excerpt'),
          baseEvidence('ev_multiline_excerpt', {
            excerpt: '\nLine 1 observation\nLine 2 observation\n',
          }),
        ),
      );

      // 5. Reject missing, cross-user, and mismatched release/forecast links
      await assertFails(
        setDoc(
          doc(userADb, 'research_evidence', 'ev_missing_release'),
          baseEvidence('ev_missing_release', {
            releaseId: 'usd-nfp__1999-01',
            forecastId: null,
          }),
        ),
      );
      await assertFails(
        setDoc(
          doc(userADb, 'research_evidence', 'ev_mismatched_release_ind'),
          baseEvidence('ev_mismatched_release_ind', {
            releaseId: cpiReleaseId,
            forecastId: null,
          }),
        ),
      );
      await assertFails(
        setDoc(
          doc(userADb, 'research_evidence', 'ev_missing_forecast'),
          baseEvidence('ev_missing_forecast', {
            releaseId: null,
            forecastId: `${USER_A_UID}__nonexistent_fc`,
          }),
        ),
      );
      await assertFails(
        setDoc(
          doc(userADb, 'research_evidence', 'ev_foreign_forecast'),
          baseEvidence('ev_foreign_forecast', {
            releaseId: null,
            forecastId: userBForecastNfpId,
          }),
        ),
      );
      await assertFails(
        setDoc(
          doc(userADb, 'research_evidence', 'ev_mismatched_forecast_ind'),
          baseEvidence('ev_mismatched_forecast_ind', {
            releaseId: null,
            forecastId: userAForecastCpiId,
          }),
        ),
      );
      await assertFails(
        setDoc(
          doc(userADb, 'research_evidence', 'ev_mismatched_forecast_rel'),
          baseEvidence('ev_mismatched_forecast_rel', {
            releaseId: RELEASE_ID,
            forecastId: userAForecastNfpId,
          }),
        ),
      );

      // 6. Verify cross-user isolation and immutability on newly created evidence
      await assertFails(getDoc(doc(userBDb, 'research_evidence', 'ev_good_url_0')));
      await assertFails(
        updateDoc(doc(userADb, 'research_evidence', 'ev_good_url_0'), {
          title: 'Mutated Title',
        }),
      );
      await assertFails(deleteDoc(doc(userADb, 'research_evidence', 'ev_good_url_0')));

      // 7. Regression: hardened isValidHttpsUrl also protects economic_releases, revisions, and market snapshots
      await assertFails(
        updateDoc(doc(adminDb, 'economic_releases', RELEASE_MISSING_ACTUAL_ID), {
          actualValue: 201,
          sourcePublishedUtc: Timestamp.fromDate(new Date('2026-12-04T13:30:00Z')),
          collectedUtc: serverTimestamp(),
          releaseStatus: 'released',
          sourceUrl: 'https://bls.gov@evil.example/empsit',
          updatedAt: serverTimestamp(),
        }),
      );
      const badRevPublishedAt = Timestamp.fromDate(new Date('2026-12-04T13:30:00Z'));
      const badRevBatch = writeBatch(adminDb);
      badRevBatch.update(doc(adminDb, 'economic_releases', RELEASE_ID), {
        actualValue: 212,
        revisedFromValue: 215,
        revisionNumber: 1,
        latestRevisionId: 'rev-bad-url',
        releaseStatus: 'revised',
        sourcePublishedUtc: badRevPublishedAt,
        collectedUtc: serverTimestamp(),
        sourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
        updatedAt: serverTimestamp(),
      });
      badRevBatch.set(doc(adminDb, 'economic_releases', RELEASE_ID, 'revisions', 'rev-bad-url'), {
        id: 'rev-bad-url',
        releaseId: RELEASE_ID,
        indicatorId: INDICATOR_ID,
        revisionNumber: 1,
        previousValue: 215,
        newValue: 212,
        sourcePublishedUtc: badRevPublishedAt,
        collectedUtc: serverTimestamp(),
        sourceUrl: 'https://bls.gov@evil.example/revision',
        revisionNote: 'Spoofed revision source URL should be rejected.',
        createdAt: serverTimestamp(),
      });
      await assertFails(badRevBatch.commit());
      await assertFails(
        setDoc(doc(adminDb, 'shared_market_snapshots', `${RELEASE_ID}__BADPORT`), {
          id: `${RELEASE_ID}__BADPORT`,
          ownerUid: null,
          releaseId: RELEASE_ID,
          indicatorId: INDICATOR_ID,
          pairSymbol: 'GBPUSD',
          verificationStatus: 'admin_verified',
          sourceName: 'Bad Port Feed',
          sourceUrl: 'https://example.org:8443/feed',
          releaseTimestampUtc: Timestamp.fromDate(new Date('2026-11-06T13:30:00Z')),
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
        setDoc(doc(userADb, 'personal_market_snapshots', `${USER_A_UID}__${RELEASE_ID}__BADHOST`), {
          id: `${USER_A_UID}__${RELEASE_ID}__BADHOST`,
          ownerUid: USER_A_UID,
          releaseId: RELEASE_ID,
          indicatorId: INDICATOR_ID,
          pairSymbol: 'EURUSD',
          verificationStatus: 'personal_unverified',
          sourceName: 'Bad Host Feed',
          sourceUrl: 'https://127.0.0.1/feed',
          releaseTimestampUtc: Timestamp.fromDate(new Date('2026-11-06T13:30:00Z')),
          collectedUtc: serverTimestamp(),
          priceAtRelease: 1.08,
          priceAt15m: null,
          priceAt30m: null,
          priceAt1h: null,
          priceAt4h: null,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );
      await assertSucceeds(
        updateDoc(doc(adminDb, 'economic_releases', RELEASE_MISSING_ACTUAL_ID), {
          actualValue: 201,
          sourcePublishedUtc: Timestamp.fromDate(new Date('2026-12-04T13:30:00Z')),
          collectedUtc: serverTimestamp(),
          releaseStatus: 'released',
          sourceUrl: 'https://www.bls.gov/news.release/empsit.nr0.htm',
          updatedAt: serverTimestamp(),
        }),
      );
    });
  });
});

