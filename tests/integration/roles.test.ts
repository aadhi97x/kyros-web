import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/db';
import { hashPassword } from '@/lib/auth/password';
import * as me from '@/app/api/v1/accounts/me/route';
import * as login from '@/app/api/v1/auth/login/route';
import * as threads from '@/app/api/v1/chat/threads/route';
import * as messages from '@/app/api/v1/chat/threads/[threadId]/messages/route';
import * as absentees from '@/app/api/v1/clubs/[clubId]/absentees/route';
import * as clubs from '@/app/api/v1/clubs/route';
import * as feedback from '@/app/api/v1/demos/[demoId]/feedback/route';
import * as players from '@/app/api/v1/players/route';
import * as attendance from '@/app/api/v1/sessions/[sessionId]/attendance/route';
import * as today from '@/app/api/v1/sessions/today/route';
import { call, createAccount, createClub, createPlayer, resetDatabase } from './fixtures';

const password = 'long-enough-Pass-1';
const rolesOf = async (token: string) =>
  ((await call(me.GET, { token })).data as { roles: string[] }).roles.sort();

beforeEach(resetDatabase);

describe('one account with several roles', () => {
  it('lets a parent coach, and keeps both sides', async () => {
    const parent = await createAccount({ passwordHash: await hashPassword(password) });
    await createPlayer(parent.id, 10);
    expect(await rolesOf(parent.token)).toEqual(['MEMBER']);

    const { club } = await createClub();
    const record = await prisma.coach.create({
      data: { clubId: club.id, accountId: parent.id, name: 'Parent coach' },
    });
    const signedIn = await call(login.POST, { method: 'POST', body: { phone: parent.phone, password } });
    expect(signedIn.data).toMatchObject({ account: { role: 'MEMBER', roles: ['MEMBER', 'COACH'] } });
    expect((await call(today.GET, { token: parent.token })).status).toBe(200);
    expect((await call(players.GET, { token: parent.token })).data).toHaveLength(1);

    await prisma.coach.update({ where: { id: record.id }, data: { isActive: false } });
    expect(await rolesOf(parent.token)).toEqual(['MEMBER']);
    expect((await call(today.GET, { token: parent.token })).status).toBe(403);
  });

  it('keeps a coach a coach, and an administrator one, when they create a club', async () => {
    const { coachAccount } = await createClub();
    const admin = await createAccount({ role: 'PLATFORM_ADMIN' });
    for (const { token } of [coachAccount, admin]) {
      await call(clubs.POST, { method: 'POST', token, body: { name: 'Second club' } });
    }
    expect(await rolesOf(coachAccount.token)).toEqual(['CLUB_OWNER', 'COACH', 'MEMBER']);
    expect(await rolesOf(admin.token)).toEqual(['CLUB_OWNER', 'PLATFORM_ADMIN']);
  });
});

it('records a coach of two clubs under the right club', async () => {
  const first = await createClub();
  const second = await createClub();
  const { id: coachId } = await prisma.coach.create({
    data: { clubId: second.club.id, accountId: first.coachAccount.id, name: 'Same person' },
  });
  const session = await prisma.session.create({
    data: {
      batchId: second.batch.id,
      centreId: second.centre.id,
      coachId,
      startsAt: new Date(),
      endsAt: new Date(Date.now() + 3_600_000),
    },
  });
  const parent = await createAccount();
  const player = await createPlayer(parent.id);
  await prisma.membership.create({
    data: {
      playerProfileId: player.id,
      packageId: second.pkg.id,
      batchId: second.batch.id,
      status: 'ACTIVE',
      totalPaise: 0,
    },
  });
  const demo = await prisma.demoBooking.create({
    data: {
      clubId: second.club.id,
      playerProfileId: player.id,
      accountId: parent.id,
      scheduledAt: new Date(),
    },
  });
  const { token } = first.coachAccount;

  await call(attendance.POST, {
    method: 'POST',
    token,
    params: { sessionId: session.id },
    body: {
      entries: [
        {
          playerProfileId: player.id,
          status: 'PRESENT',
          recordedAtDevice: new Date().toISOString(),
          clientMutationId: 'mutation-1',
        },
      ],
    },
  });
  expect(await prisma.attendance.findFirstOrThrow()).toMatchObject({ markedByCoachId: coachId });

  const write = (recommendedBatchId: string) =>
    call(feedback.POST, {
      method: 'POST',
      token,
      params: { demoId: demo.id },
      body: { coachFeedback: 'Good first touch', recommendedBatchId },
    });
  expect((await write(first.batch.id)).status).toBe(400);
  expect((await write(second.batch.id)).status).toBe(200);
  expect(await prisma.demoBooking.findFirstOrThrow()).toMatchObject({ coachId });
});

it('shows a coach absentees from their own batches only', async () => {
  const { club, owner, coachAccount, coach, batch, centre, pkg } = await createClub();
  const colleague = await createAccount({ role: 'COACH' });
  await prisma.coach.create({ data: { clubId: club.id, accountId: colleague.id, name: 'Colleague' } });
  const player = await createPlayer((await createAccount()).id);
  await prisma.membership.create({
    data: {
      playerProfileId: player.id,
      packageId: pkg.id,
      batchId: batch.id,
      status: 'ACTIVE',
      totalPaise: 0,
    },
  });
  for (let day = 1; day <= 10; day += 1) {
    const startsAt = new Date(Date.now() - day * 86_400_000);
    const session = await prisma.session.create({
      data: { batchId: batch.id, centreId: centre.id, startsAt, endsAt: startsAt },
    });
    await prisma.attendance.create({
      data: {
        sessionId: session.id,
        playerProfileId: player.id,
        markedByCoachId: coach.id,
        status: 'ABSENT',
        recordedAtDevice: startsAt,
        clientMutationId: `absent-${day}`,
      },
    });
  }

  const count = async (token: string) =>
    ((await call(absentees.GET, { token, params: { clubId: club.id } })).data as { count: number })
      .count;
  expect(await count(owner.token)).toBe(1);
  expect(await count(coachAccount.token)).toBe(1);
  expect(await count(colleague.token)).toBe(0);
});

describe('chat', () => {
  it('closes to a coach who has left the club, and never shows another thread’s message', async () => {
    const { club, coachAccount, coach, batch } = await createClub({
      config: { communication: { chatEnabled: true, batchChatEnabled: true } },
    });
    const thread = await prisma.chatThread.create({
      data: {
        clubId: club.id,
        batchId: batch.id,
        title: 'Batch',
        participants: { create: { accountId: coachAccount.id, role: 'coach' } },
      },
    });
    const stranger = await createAccount();
    await prisma.chatMessage.create({
      data: {
        threadId: (await prisma.chatThread.create({ data: { clubId: club.id, title: 'Private' } })).id,
        senderAccountId: stranger.id,
        body: 'private words',
        clientMutationId: 'guessed-id',
      },
    });
    const at = { token: coachAccount.token, params: { threadId: thread.id } };

    const clash = await call(messages.POST, {
      ...at,
      method: 'POST',
      body: { body: 'hello', clientMutationId: 'guessed-id' },
    });
    expect(clash.status).toBe(409);
    expect((await call(messages.GET, at)).status).toBe(200);

    await prisma.coach.update({ where: { id: coach.id }, data: { isActive: false } });
    expect((await call(messages.GET, at)).status).toBe(403);
    expect((await call(threads.GET, at)).data).toEqual([]);
  });
});
