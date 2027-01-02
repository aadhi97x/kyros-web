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
          memberPostingHours: { startMinute: 0, endMinute: 1439 },
        },
      },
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
      body: { challengeId: registered.otp.challengeId },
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
