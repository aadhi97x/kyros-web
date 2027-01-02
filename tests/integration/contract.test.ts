/**
 * Calls every endpoint in the shared contract against a real database and
 * parses the response with the schema the mobile app is built on.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { apiErrorCodeSchema, endpoints, type EndpointKey } from '@/contract';
import { ApiError } from '@/lib/api/errors';
import { prisma } from '@/lib/db';
import { hashPassword } from '@/lib/auth/password';
import * as me from '@/app/api/v1/accounts/me/route';
import * as login from '@/app/api/v1/auth/login/route';
import * as refresh from '@/app/api/v1/auth/refresh/route';
import * as resend from '@/app/api/v1/auth/resend/route';
import * as signup from '@/app/api/v1/auth/signup/route';
import * as verify from '@/app/api/v1/auth/verify/route';
import * as catalog from '@/app/api/v1/catalog/route';
import * as threads from '@/app/api/v1/chat/threads/route';
import * as messages from '@/app/api/v1/chat/threads/[threadId]/messages/route';
import * as clubs from '@/app/api/v1/clubs/route';
import * as club from '@/app/api/v1/clubs/[clubId]/route';
import * as checkIn from '@/app/api/v1/coach/check-in/route';
import * as demos from '@/app/api/v1/demos/route';
import * as enrollment from '@/app/api/v1/enrollment/route';
import * as waitlist from '@/app/api/v1/enrollment/waitlist/route';
import * as memberships from '@/app/api/v1/memberships/route';
import * as players from '@/app/api/v1/players/route';
import * as consent from '@/app/api/v1/players/[playerId]/consent/route';
import * as consentVerify from '@/app/api/v1/players/[playerId]/consent/verify/route';
import * as attendance from '@/app/api/v1/sessions/[sessionId]/attendance/route';
import * as today from '@/app/api/v1/sessions/today/route';
import * as assessments from '@/app/api/v1/players/[playerId]/assessments/route';
import * as bookings from '@/app/api/v1/bookings/route';
import * as booking from '@/app/api/v1/bookings/[bookingId]/route';
import * as cancelRoute from '@/app/api/v1/memberships/[membershipId]/cancel/route';
import * as charges from '@/app/api/v1/memberships/[membershipId]/charges/route';
import * as pauseRoute from '@/app/api/v1/memberships/[membershipId]/pause/route';
import * as packageRoute from '@/app/api/v1/memberships/[membershipId]/package/route';
import * as clubReviews from '@/app/api/v1/clubs/[clubId]/reviews/route';
import * as coachBatches from '@/app/api/v1/coach/batches/route';
import * as coachDemos from '@/app/api/v1/coach/demos/route';
import * as demo from '@/app/api/v1/demos/[demoId]/route';
import * as feedback from '@/app/api/v1/demos/[demoId]/feedback/route';
import * as files from '@/app/api/v1/files/route';
import * as idCheck from '@/app/api/v1/players/[playerId]/consent/id-check/route';
import * as message from '@/app/api/v1/chat/messages/[messageId]/route';
import * as notifications from '@/app/api/v1/notifications/route';
import * as password from '@/app/api/v1/auth/password/route';
import * as payOptions from '@/app/api/v1/payments/options/route';
import * as payments from '@/app/api/v1/payments/route';
import * as placement from '@/app/api/v1/enrollment/placement/route';
import * as player from '@/app/api/v1/players/[playerId]/route';
import * as progress from '@/app/api/v1/players/[playerId]/progress/route';
import * as publishReport from '@/app/api/v1/assessments/[assessmentId]/publish/route';
import * as schedule from '@/app/api/v1/schedule/route';
import * as seat from '@/app/api/v1/sessions/[sessionId]/booking/route';
import * as sessionRoute from '@/app/api/v1/sessions/[sessionId]/route';
import * as sessions from '@/app/api/v1/sessions/route';
import * as staffCheck from '@/app/api/v1/clubs/[clubId]/id-check/route';
import * as staffPlayer from '@/app/api/v1/clubs/[clubId]/players/[playerId]/route';
import * as thread from '@/app/api/v1/chat/threads/[threadId]/route';
import * as trial from '@/app/api/v1/enrollment/trial/route';
import * as venue from '@/app/api/v1/venues/[venueId]/route';
import * as venueReviews from '@/app/api/v1/venues/[venueId]/reviews/route';
import * as venues from '@/app/api/v1/venues/route';
import { resetEnvCache } from '@/lib/env';
import { addDays, istDay, istTime } from '@/lib/ist';
import {
  call,
  createAccount,
  createClub,
  createPlayer,
  resetDatabase,
  type CallOptions,
} from './fixtures';

const covered = new Set<EndpointKey>();

/** Calls a handler, checks the answer against the contract, returns the data. */
async function check<K extends EndpointKey, P>(
  key: K,
  handler: Parameters<typeof call<P>>[0],
  options: Omit<CallOptions<P>, 'method'> = {},
): Promise<(typeof endpoints)[K] extends z.ZodTypeAny ? z.infer<(typeof endpoints)[K]> : null> {
  const method = key.split(' ')[0];
  const response = await call(handler, { ...options, method });
  expect(response.error, `${key} failed: ${JSON.stringify(response.error)}`).toBeUndefined();
  covered.add(key);

  const schema: z.ZodTypeAny | null = endpoints[key];
  if (!schema) {
    expect(response.status).toBe(204);
    return null as never;
  }
  const parsed = schema.safeParse(response.data);
  expect(parsed.error?.issues ?? [], `${key} does not match the contract`).toEqual([]);
  return parsed.data as never;
}

describe('API contract', () => {
  let world: Awaited<ReturnType<typeof createClub>>;
  let parent: Awaited<ReturnType<typeof createAccount>>;
  let adult: Awaited<ReturnType<typeof createAccount>>;

  beforeAll(async () => {
    await resetDatabase();
    world = await createClub({
      config: {
        demo: { enabled: true, requiredBeforeEnrollment: false, minNoticeHours: 0 },
        payments: { partPaymentAllowed: true },
        communication: {
          chatEnabled: true,
          batchChatEnabled: true,
          directChatEnabled: true,
          memberPostingHours: { startMinute: 0, endMinute: 1439 },
        },
      },
    });
    await prisma.package.update({
      where: { id: world.pkg.id },
      data: { partPaymentAllowed: true },
    });
    parent = await createAccount();
    adult = await createAccount({ type: 'ADULT_PLAYER' });
  });

  it('auth', async () => {
    const phone = '9812345678';
    const password = 'long-enough-Pass-1';

    const registered = await check('POST /api/v1/auth/signup', signup.POST, {
      body: { name: 'New Parent', phone, password },
    });
    await prisma.otpChallenge.updateMany({ data: { createdAt: new Date(Date.now() - 60_000) } });
    const again = await check('POST /api/v1/auth/resend', resend.POST, {
      body: { challengeId: registered.otp!.challengeId },
    });
    const session = await check('POST /api/v1/auth/verify', verify.POST, {
      body: { phone, code: again.devCode, challengeId: again.challengeId, purpose: 'signup' },
    });
    await check('GET /api/v1/accounts/me', me.GET, { token: session.accessToken });
    await check('PATCH /api/v1/accounts/me', me.PATCH, {
      token: session.accessToken,
      body: { type: 'GUARDIAN' },
    });

    expect(await check('POST /api/v1/auth/login', login.POST, { body: { phone, password } }))
      .toHaveProperty('accessToken');
    expect(await check('POST /api/v1/auth/login', login.POST, { body: { phone, useOtp: true } }))
      .toHaveProperty('otpSent', true);

    const rotated = await check('POST /api/v1/auth/refresh', refresh.POST, {
      body: { refreshToken: session.refreshToken },
    });
    await check('DELETE /api/v1/auth/refresh', refresh.DELETE, {
      body: { refreshToken: rotated.refreshToken },
    });
  });

  it('auth, signing in before the number is verified', async () => {
    const account = await createAccount({ passwordHash: await hashPassword('long-enough-Pass-1') });
    await prisma.account.update({
      where: { id: account.id },
      data: { status: 'PENDING_VERIFICATION' },
    });
    const answer = await check('POST /api/v1/auth/login', login.POST, {
      body: { phone: account.phone, password: 'long-enough-Pass-1' },
    });
    expect(answer).toHaveProperty('requiresVerification', true);
  });

  it('players and consent', async () => {
    const child = await check('POST /api/v1/players', players.POST, {
      token: parent.token,
      body: { fullName: 'Young Player', dateOfBirth: '2016-05-01' },
    });
    expect(child.requiresConsent).toBe(true);

    const params = { playerId: child.id };
    const screen = await check('GET /api/v1/players/:playerId/consent', consent.GET, {
      token: parent.token,
      params,
    });
    const started = await check(
      'POST /api/v1/players/:playerId/consent/verify',
      consentVerify.POST,
      { token: parent.token, params, body: {} },
    );
    await check('PUT /api/v1/players/:playerId/consent/verify', consentVerify.PUT, {
      token: parent.token,
      params,
      body: { requestId: started.requestId, payload: { confirm: true } },
    });
    await check('POST /api/v1/players/:playerId/consent', consent.POST, {
      token: parent.token,
      params,
      body: {
        scopes: screen.purposes.filter((purpose) => purpose.required).map(({ scope }) => scope),
        verificationRequestId: started.requestId,
      },
    });

    const list = await check('GET /api/v1/players', players.GET, { token: parent.token });
    expect(list[0]?.consent.satisfied).toBe(true);
  });

  it('discovery and demos', async () => {
    const cards = await check('GET /api/v1/catalog', catalog.GET, {
      query: { lat: '9.98', lng: '76.28' },
    });
    expect(cards).toHaveLength(1);
    await check('GET /api/v1/clubs/:clubId', club.GET, { params: { clubId: world.club.id } });

    const startsAt = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000);
    await prisma.demoSlot.create({
      data: {
        clubId: world.club.id,
        centreId: world.centre.id,
        startsAt,
        endsAt: new Date(startsAt.getTime() + 60 * 60 * 1000),
        capacity: 5,
      },
    });
    const { slots } = await check('GET /api/v1/demos', demos.GET, {
      token: adult.token,
      query: { clubId: world.club.id },
    });
    expect(slots).toHaveLength(1);

    const visitor = await createAccount({ type: 'ADULT_PLAYER' });
    const player = await createPlayer(visitor.id);
    await check('POST /api/v1/demos', demos.POST, {
      token: visitor.token,
      body: { clubId: world.club.id, playerProfileId: player.id, demoSlotId: slots[0]!.id },
    });
  });

  it('enrollment and memberships', async () => {
    const player = await createPlayer(adult.id);
    const target = {
      playerProfileId: player.id,
      clubId: world.club.id,
      batchId: world.batch.id,
      packageId: world.pkg.id,
    };
    const decision = await check('GET /api/v1/enrollment', enrollment.GET, {
      token: adult.token,
      query: target,
    });
    expect(decision.step).toBe('PAYMENT');

    const created = await check('POST /api/v1/enrollment', enrollment.POST, {
      token: adult.token,
      body: { ...target, usePartPayment: true },
    });
    expect(created.instalmentCount).toBeGreaterThan(1);

    const mine = await check('GET /api/v1/memberships', memberships.GET, { token: adult.token });
    expect(mine.players[0]?.memberships[0]?.instalments).toHaveLength(created.instalmentCount);
  });

  it('waitlist', async () => {
    const full = await createClub({
      capacity: 0,
      config: { enrollment: { waitlistEnabled: true } },
    });
    const player = await createPlayer(adult.id);
    const joined = await check('POST /api/v1/enrollment/waitlist', waitlist.POST, {
      token: adult.token,
      body: { playerProfileId: player.id, clubId: full.club.id, batchId: full.batch.id },
    });
    expect(joined.position).toBe(1);
  });

  it('coach day', async () => {
    const player = await createPlayer(adult.id);
    await prisma.membership.create({
      data: {
        playerProfileId: player.id,
        batchId: world.batch.id,
        packageId: world.pkg.id,
        status: 'ACTIVE',
        startDate: new Date(),
        totalPaise: 200_000,
        paidPaise: 200_000,
      },
    });
    const session = await prisma.session.create({
      data: {
        batchId: world.batch.id,
        centreId: world.centre.id,
        coachId: world.coach.id,
        startsAt: new Date(),
        endsAt: new Date(Date.now() + 60_000),
      },
    });
    const token = world.coachAccount.token;

    await check('GET /api/v1/clubs', clubs.GET, { token });
    await check('POST /api/v1/coach/check-in', checkIn.POST, {
      token,
      body: {
        sessionId: session.id,
        centreId: world.centre.id,
        latitude: world.centre.latitude,
        longitude: world.centre.longitude,
      },
    });
    const synced = await check(
      'POST /api/v1/sessions/:sessionId/attendance',
      attendance.POST,
      {
        token,
        params: { sessionId: session.id },
        body: {
          entries: [
            {
              playerProfileId: player.id,
              status: 'PRESENT',
              recordedAtDevice: new Date().toISOString(),
              clientMutationId: 'contract-mark-1',
            },
          ],
        },
      },
    );
    expect(synced.applied).toBe(1);

    const sessions = await check('GET /api/v1/sessions/today', today.GET, { token });
    const entry = sessions[0]?.roster.find((row) => row.playerProfileId === player.id);
    expect(entry?.currentMark).toBe('PRESENT');
  });

  it('chat', async () => {
    const thread = await prisma.chatThread.create({
      data: {
        clubId: world.club.id,
        batchId: world.batch.id,
        type: 'BATCH_GROUP',
        title: 'Test batch',
        participants: { create: { accountId: adult.id, role: 'member' } },
      },
    });
    const params = { threadId: thread.id };
    await check('POST /api/v1/chat/threads/:threadId/messages', messages.POST, {
      token: adult.token,
      params,
      body: { body: 'Hello' },
    });
    const sent = await check('GET /api/v1/chat/threads/:threadId/messages', messages.GET, {
      token: adult.token,
      params,
    });
    expect(sent.map((message) => message.body)).toEqual(['Hello']);
    const list = await check('GET /api/v1/chat/threads', threads.GET, { token: adult.token });
    expect(list[0]?.lastMessage?.body).toBe('Hello');
  });

  /** An adult with an active membership in the shared batch. */
  async function createMember() {
    const account = await createAccount({ type: 'ADULT_PLAYER' });
    const person = await createPlayer(account.id);
    const membership = await prisma.membership.create({
      data: {
        playerProfileId: person.id,
        batchId: world.batch.id,
        packageId: world.pkg.id,
        status: 'ACTIVE',
        startDate: new Date(),
        currentPeriodStart: new Date(),
        currentPeriodEnd: new Date(Date.now() + 30 * 86_400_000),
        totalPaise: 200_000,
        paidPaise: 200_000,
      },
    });
    return { ...account, player: person, membership };
  }
  const soon = (hours: number) => new Date(Date.now() + hours * 3_600_000);

  it('account, pictures, players and notices', async () => {
    const account = await createAccount({ passwordHash: await hashPassword('long-enough-Pass-1') });
    const { token } = account;
    await prisma.notification.create({
      data: { accountId: account.id, type: 'GENERIC', title: 'Hi', body: 'There', data: { clubId: 'x' } },
    });
    expect(await check('GET /api/v1/notifications', notifications.GET, { token })).toHaveLength(1);
    await check('PATCH /api/v1/notifications', notifications.PATCH, { token, body: {} });

    const { file } = await check('POST /api/v1/files', files.POST, {
      token,
      body: { kind: 'PLAYER_PHOTO', base64: 'iVBORw0KGgoAAAAA' },
    });
    const person = await createPlayer(account.id);
    const params = { playerId: person.id };
    const changed = await check('PATCH /api/v1/players/:playerId', player.PATCH, {
      token,
      params,
      body: { photo: file, heightCm: 170, medicalNotes: '' },
    });
    expect(changed.photoUrl).toContain('/api/v1/files/');
    await check('GET /api/v1/players/:playerId', player.GET, { token, params });
    await check('DELETE /api/v1/players/:playerId', player.DELETE, { token, params });

    await check('POST /api/v1/auth/password', password.POST, {
      token,
      body: { currentPassword: 'long-enough-Pass-1', newPassword: 'long-enough-Pass-2' },
    });
    await check('DELETE /api/v1/accounts/me', me.DELETE, {
      token,
      body: { password: 'long-enough-Pass-2' },
    });
  });

  it('consent checked at the club, and withdrawn', async () => {
    process.env.CONSENT_VERIFIER = 'manual';
    resetEnvCache();
    try {
      const child = await createPlayer(parent.id, 10);
      const params = { playerId: child.id };
      const asked = await check('POST /api/v1/players/:playerId/consent/id-check', idCheck.POST, {
        token: parent.token,
        params,
        body: { clubId: world.club.id, scopes: ['ENROLLMENT_ADMIN', 'ATTENDANCE_RECORDS'] },
      });
      const screen = await check('GET /api/v1/players/:playerId/consent', consent.GET, {
        token: parent.token,
        params,
      });
      expect(screen.waitingCheck?.code).toBe(asked.code);

      const staff = { token: world.coachAccount.token, params: { clubId: world.club.id } };
      await check('GET /api/v1/clubs/:clubId/id-check', staffCheck.GET, {
        ...staff,
        query: { code: asked.code },
      });
      await check('POST /api/v1/clubs/:clubId/id-check', staffCheck.POST, {
        ...staff,
        body: { code: asked.code, documentType: 'Passport' },
      });
      await check('DELETE /api/v1/players/:playerId/consent', consent.DELETE, {
        token: parent.token,
        params,
        body: {},
      });
    } finally {
      process.env.CONSENT_VERIFIER = 'mock';
      resetEnvCache();
    }
  });

  it('a demo from booking to feedback, and a cancelled one', async () => {
    const visitor = await createAccount({ type: 'ADULT_PLAYER' });
    const person = await createPlayer(visitor.id);
    const demoOf = (hours: number) =>
      prisma.demoBooking.create({
        data: {
          clubId: world.club.id,
          playerProfileId: person.id,
          accountId: visitor.id,
          scheduledAt: soon(hours),
          status: 'CONFIRMED',
        },
      });
    const [past, next] = [await demoOf(-2), await demoOf(30)];
    const { token } = world.coachAccount;
    await check('GET /api/v1/coach/demos', coachDemos.GET, { token });
    await check('POST /api/v1/demos/:demoId/feedback', feedback.POST, {
      token,
      params: { demoId: past.id },
      body: { coachFeedback: 'Good first touch', recommendedBatchId: world.batch.id },
    });
    await check('PATCH /api/v1/demos/:demoId', demo.PATCH, {
      token: visitor.token,
      params: { demoId: past.id },
    });
    await check('DELETE /api/v1/demos/:demoId', demo.DELETE, {
      token: visitor.token,
      params: { demoId: next.id },
    });
    const about = { params: { clubId: world.club.id } };
    await check('PUT /api/v1/clubs/:clubId/reviews', clubReviews.PUT, {
      ...about,
      token: visitor.token,
      body: { rating: 5, comment: 'Kind coaches' },
    });
    const { reviews } = await check('GET /api/v1/clubs/:clubId/reviews', clubReviews.GET, about);
    expect(reviews).toHaveLength(1);
  });

  it('trials, placement and leaving a waitlist', async () => {
    const strict = await createClub({
      config: { enrollment: { batchAssignment: 'COACH_ASSIGNED', trialClassEnabled: true } },
    });
    const open = await createClub({ config: { enrollment: { trialClassEnabled: true } } });
    const account = await createAccount({ type: 'ADULT_PLAYER' });
    const person = await createPlayer(account.id);
    const { token } = account;
    await check('POST /api/v1/enrollment/placement', placement.POST, {
      token,
      body: { playerProfileId: person.id, clubId: strict.club.id },
    });

    const session = await prisma.session.create({
      data: {
        batchId: open.batch.id,
        centreId: open.centre.id,
        startsAt: soon(24),
        endsAt: soon(25),
      },
    });
    const places = await check('GET /api/v1/enrollment/trial', trial.GET, {
      token,
      query: { batchId: open.batch.id },
    });
    expect(places).toHaveLength(1);
    await check('POST /api/v1/enrollment/trial', trial.POST, {
      token,
      body: {
        playerProfileId: person.id,
        clubId: open.club.id,
        batchId: open.batch.id,
        packageId: open.pkg.id,
        sessionId: session.id,
      },
    });

    const full = await createClub({ capacity: 0, config: { enrollment: { waitlistEnabled: true } } });
    const entry = { playerProfileId: person.id, clubId: full.club.id, batchId: full.batch.id };
    await call(waitlist.POST, { method: 'POST', token, body: entry });
    await check('DELETE /api/v1/enrollment/waitlist', waitlist.DELETE, { token, body: entry });
  });

  it('changing and ending a membership, and paying', async () => {
    const member = await createMember();
    const params = { membershipId: member.membership.id };
    const { token } = member;
    await prisma.package.create({
      data: {
        clubId: world.club.id,
        batchId: world.batch.id,
        tierName: 'Plus',
        mode: 'ACADEMY',
        billingType: 'MONTHLY',
        pricePaise: 300_000,
      },
    });
    const [dearer] = await check('GET /api/v1/memberships/:membershipId/package', packageRoute.GET, {
      token,
      params,
    });
    const change = await check('POST /api/v1/memberships/:membershipId/package', packageRoute.POST, {
      token,
      params,
      body: { packageId: dearer!.packageId },
    });
    await check('GET /api/v1/payments/options', payOptions.GET, {
      token,
      query: { instalmentId: change.instalmentId! },
    });
    await check('DELETE /api/v1/memberships/:membershipId/charges', charges.DELETE, {
      token,
      params,
      body: { instalmentId: change.instalmentId },
    });

    await check('POST /api/v1/memberships/:membershipId/pause', pauseRoute.POST, {
      token,
      params,
      body: { reason: 'INJURY', startDate: soon(24 * 5), endDate: soon(24 * 20), hasProof: true },
    });
    await check('DELETE /api/v1/memberships/:membershipId/pause', pauseRoute.DELETE, { token, params });
    await check('POST /api/v1/memberships/:membershipId/cancel', cancelRoute.POST, {
      token,
      params,
      body: { preview: true },
    });
  });

  it('sessions paid with credits', async () => {
    const credits = await createClub();
    await prisma.batch.update({ where: { id: credits.batch.id }, data: { mode: 'CREDITS' } });
    const pack = await prisma.package.create({
      data: {
        clubId: credits.club.id,
        tierName: '5 sessions',
        mode: 'CREDITS',
        billingType: 'CREDIT_PACK',
        pricePaise: 100_000,
        creditSessions: 5,
      },
    });
    await prisma.club.update({ where: { id: credits.club.id }, data: { acceptsCash: true } });
    const account = await createAccount({ type: 'ADULT_PLAYER' });
    const person = await createPlayer(account.id);
    const membership = await prisma.membership.create({
      data: {
        playerProfileId: person.id,
        batchId: credits.batch.id,
        packageId: pack.id,
        status: 'ACTIVE',
        startDate: new Date(),
        totalPaise: 100_000,
        paidPaise: 100_000,
        creditsTotal: 5,
        creditsRemaining: 5,
      },
    });
    const session = await prisma.session.create({
      data: {
        batchId: credits.batch.id,
        centreId: credits.centre.id,
        startsAt: soon(24),
        endsAt: soon(25),
      },
    });
    const { token } = account;
    const seatOf = {
      token,
      params: { sessionId: session.id },
      body: { playerProfileId: person.id },
    };
    await check('POST /api/v1/sessions/:sessionId/booking', seat.POST, seatOf);
    const coming = await check('GET /api/v1/schedule', schedule.GET, { token });
    expect(coming[0]?.attendance).toBe('BOOKED');
    await check('DELETE /api/v1/sessions/:sessionId/booking', seat.DELETE, seatOf);

    const charge = await check('POST /api/v1/memberships/:membershipId/charges', charges.POST, {
      token,
      params: { membershipId: membership.id },
    });
    await check('POST /api/v1/payments', payments.POST, {
      token,
      body: { instalmentId: charge.instalmentId, method: 'CASH' },
    });
    const history = await check('GET /api/v1/payments', payments.GET, { token });
    expect(history.payments).toHaveLength(1);
  });

  it('a coach’s players, reports and sessions', async () => {
    const member = await createMember();
    const { token } = world.coachAccount;
    const params = { playerId: member.player.id };
    await check('GET /api/v1/coach/batches', coachBatches.GET, { token });
    const draft = await check('POST /api/v1/players/:playerId/assessments', assessments.POST, {
      token,
      params,
      body: { batchId: world.batch.id, period: 'MONTHLY', skillRatings: { Passing: 4 }, notes: 'Good' },
    });
    const seen = () =>
      check('GET /api/v1/players/:playerId/progress', progress.GET, { token: member.token, params });
    expect((await seen()).reports).toHaveLength(0);
    await check('POST /api/v1/assessments/:assessmentId/publish', publishReport.POST, {
      token,
      params: { assessmentId: draft.id },
    });
    expect((await seen()).reports).toHaveLength(1);
    await check('GET /api/v1/clubs/:clubId/players/:playerId', staffPlayer.GET, {
      token,
      params: { ...params, clubId: world.club.id },
    });

    const session = await prisma.session.create({
      data: {
        batchId: world.batch.id,
        centreId: world.centre.id,
        startsAt: soon(30),
        endsAt: soon(31),
      },
    });
    const about = { token, params: { sessionId: session.id } };
    await check('PATCH /api/v1/sessions/:sessionId', sessionRoute.PATCH, {
      ...about,
      body: { notes: 'Short passing' },
    });
    const range = { from: istDay(), to: addDays(istDay(), 7) };
    const list = await check('GET /api/v1/sessions', sessions.GET, { token, query: range });
    expect(list.some(({ notes }) => notes === 'Short passing')).toBe(true);
    await check('DELETE /api/v1/sessions/:sessionId', sessionRoute.DELETE, {
      ...about,
      body: { reason: 'Rain' },
    });
  });

  it('turfs', async () => {
    const owner = await createAccount({ role: 'VENUE_OWNER' });
    const turf = await prisma.venue.create({
      data: {
        ownerAccountId: owner.id,
        name: 'Turf',
        address: '2 Test Road',
        city: 'Kochi',
        latitude: 9.98,
        longitude: 76.28,
        hourlyRatePaise: 100_000,
        slotMinutes: 60,
        acceptsCash: true,
        status: 'PUBLISHED',
        availability: {
          create: Array.from({ length: 7 }, (_, dayOfWeek) => ({
            dayOfWeek,
            startMinute: 360,
            endMinute: 1320,
          })),
        },
      },
    });
    const params = { venueId: turf.id };
    expect(await check('GET /api/v1/venues', venues.GET, {})).toHaveLength(1);
    const day = addDays(istDay(), 2);
    const shown = await check('GET /api/v1/venues/:venueId', venue.GET, { params, query: { day } });
    expect(shown.slots[0]?.startsAt).toBe(istTime(day, 360).toISOString());

    const { token } = adult;
    const { startsAt, endsAt } = shown.slots[0]!;
    const held = await check('POST /api/v1/bookings', bookings.POST, {
      token,
      body: { venueId: turf.id, startsAt, endsAt },
    });
    expect(await check('GET /api/v1/bookings', bookings.GET, { token })).toHaveLength(1);
    await check('DELETE /api/v1/bookings/:bookingId', booking.DELETE, {
      token,
      params: { bookingId: held.id },
      body: {},
    });
    await prisma.booking.update({
      where: { id: held.id },
      data: { status: 'COMPLETED', startsAt: soon(-3), endsAt: soon(-2) },
    });
    await check('PUT /api/v1/venues/:venueId/reviews', venueReviews.PUT, {
      token,
      params,
      body: { rating: 4 },
    });
  });

  it('private messages, muting and removing', async () => {
    const member = await createMember();
    const { token } = member;
    const { threadId } = await check('POST /api/v1/chat/threads', threads.POST, {
      token,
      body: { clubId: world.club.id },
    });
    const params = { threadId };
    await check('PATCH /api/v1/chat/threads/:threadId', thread.PATCH, {
      token,
      params,
      body: { muted: true },
    });
    const sent = await check('POST /api/v1/chat/threads/:threadId/messages', messages.POST, {
      token,
      params,
      body: { body: 'Oops' },
    });
    await check('DELETE /api/v1/chat/messages/:messageId', message.DELETE, {
      token,
      params: { messageId: sent.id },
    });
  });

  it('uses only error codes the app knows', async () => {
    const { status, error } = await call(players.GET);
    expect(status).toBe(401);
    expect(apiErrorCodeSchema.safeParse(error?.code).success).toBe(true);

    // Compile-time check: the server's codes and the contract's are the same set.
    const codes: ReadonlyArray<ApiError['code']> = apiErrorCodeSchema.options;
    expect(codes.length).toBeGreaterThan(0);
  });

  afterAll(() => {
    // Adding an endpoint to the contract without exercising it here is a mistake.
    expect([...covered].sort()).toEqual(Object.keys(endpoints).sort());
  });
});
