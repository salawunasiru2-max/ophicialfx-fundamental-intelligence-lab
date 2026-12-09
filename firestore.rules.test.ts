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
