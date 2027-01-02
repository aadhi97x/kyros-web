/**
 * Who may call what: every API route, for every kind of account, against one
 * club's data. A route that is not in the table fails the first test.
 */

import { readdirSync } from 'node:fs';
import { join, sep } from 'node:path';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/db';
import { call, createAccount, createClub, createPlayer, resetDatabase } from './fixtures';

// ---------------------------------------------------------------------------
// The people
// ---------------------------------------------------------------------------

const PEOPLE = [
  'nobody',
  'suspended',
  'parent',
  'otherParent',
  'coach',
  'colleague', // coaches at the club, but not this batch
  'otherCoach',
  'owner',
  'otherOwner',
  'venueOwner',
  'admin',
] as const;
type Person = (typeof PEOPLE)[number];

const SIGNED_IN = PEOPLE.filter((who) => who !== 'nobody' && who !== 'suspended');
const STAFF: Person[] = ['coach', 'colleague', 'owner', 'admin'];
const OWNER: Person[] = ['owner', 'admin'];
const PARENT: Person[] = ['parent'];

async function createWorld() {
  await resetDatabase();
  const ours = await createClub({
    config: {
      demo: { enabled: true, requiredBeforeEnrollment: false, minNoticeHours: 0 },
      communication: {
        chatEnabled: true,
        batchChatEnabled: true,
        memberPostingHours: { startMinute: 0, endMinute: 1439 },
      },
    },
  });
  const theirs = await createClub();

  const parent = await createAccount();
  const colleague = await createAccount({ role: 'COACH' });
  const venueOwner = await createAccount({ role: 'VENUE_OWNER' });
  const suspended = await createAccount();
  await prisma.account.update({ where: { id: suspended.id }, data: { status: 'SUSPENDED' } });
  await prisma.coach.create({
    data: { clubId: ours.club.id, accountId: colleague.id, name: 'Colleague' },
  });

  const tokens: Record<Person, string | undefined> = {
    nobody: undefined,
    suspended: suspended.token,
    parent: parent.token,
    otherParent: (await createAccount()).token,
    coach: ours.coachAccount.token,
    colleague: colleague.token,
    otherCoach: theirs.coachAccount.token,
    owner: ours.owner.token,
    otherOwner: theirs.owner.token,
    venueOwner: venueOwner.token,
    admin: (await createAccount({ role: 'PLATFORM_ADMIN' })).token,
  };

  const player = await createPlayer(parent.id);
  const membership = await prisma.membership.create({
    data: {
      playerProfileId: player.id,
      packageId: ours.pkg.id,
      batchId: ours.batch.id,
      status: 'ACTIVE',
      startDate: new Date(),
      totalPaise: 200_000,
    },
  });
  const payment = await prisma.payment.create({
    data: {
      accountId: parent.id,
      membershipId: membership.id,
      type: 'MEMBERSHIP_FEE',
      amountPaise: 200_000,
      idempotencyKey: 'existing-payment',
    },
  });
  // Noon, so that "today" holds whenever the suite runs.
  const noon = new Date();
  noon.setHours(12, 0, 0, 0);
  const later = new Date(noon.getTime() + 3_600_000);
  const session = await prisma.session.create({
    data: { batchId: ours.batch.id, centreId: ours.centre.id, startsAt: noon, endsAt: later },
  });
  const slot = await prisma.demoSlot.create({
    data: {
      clubId: ours.club.id,
      centreId: ours.centre.id,
      startsAt: new Date(Date.now() + 86_400_000),
      endsAt: new Date(Date.now() + 90_000_000),
    },
  });
  const demo = await prisma.demoBooking.create({
    data: {
      clubId: ours.club.id,
      playerProfileId: player.id,
      accountId: parent.id,
      scheduledAt: noon,
    },
  });
  const thread = await prisma.chatThread.create({
    data: {
      clubId: ours.club.id,
      batchId: ours.batch.id,
      title: 'Our batch',
      participants: {
        create: [
          { accountId: parent.id, role: 'member' },
          { accountId: ours.coachAccount.id, role: 'coach' },
          { accountId: ours.owner.id, role: 'owner' },
        ],
      },
    },
  });

  return { ...ours, tokens, player, membership, payment, session, slot, demo, thread };
}

type World = Awaited<ReturnType<typeof createWorld>>;

// ---------------------------------------------------------------------------
// The rules
// ---------------------------------------------------------------------------

interface Rule {
  allowed: readonly Person[];
  params?: (world: World) => Record<string, string>;
  query?: (world: World) => Record<string, string>;
  body?: (world: World) => unknown;
}

const ofClub = (w: World) => ({ clubId: w.club.id });
const ofPlayer = (w: World) => ({ playerId: w.player.id });
const ofMembership = (w: World) => ({ membershipId: w.membership.id });
const ofThread = (w: World) => ({ threadId: w.thread.id });
const choice = (w: World) => ({
  playerProfileId: w.player.id,
  clubId: w.club.id,
  batchId: w.batch.id,
  packageId: w.pkg.id,
});
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString();

const RULES: Record<string, Rule> = {
  'GET accounts/me': { allowed: SIGNED_IN },
  'PATCH accounts/me': { allowed: SIGNED_IN, body: () => ({ name: 'New name' }) },

  // Signing in. Who may pass is settled by the password or code: see
  // sign-in.test.ts and codes.test.ts.
  'POST auth/login': { allowed: PEOPLE, body: () => ({ phone: '9812345678', useOtp: true }) },
  'POST auth/signup': {
    allowed: PEOPLE,
    body: () => ({ name: 'Somebody', phone: '9812345679', password: 'long-enough-Pass-1' }),
  },
  'POST auth/verify': {
    allowed: PEOPLE,
    body: () => ({ phone: '9812345678', code: '000000', challengeId: 'none' }),
  },
  'POST auth/resend': { allowed: PEOPLE, body: () => ({ challengeId: 'none' }) },
  // These answer 401 to a token that is not a live session, whoever sends it.
  'POST auth/refresh': { allowed: [], body: () => ({ refreshToken: 'x'.repeat(40) }) },
  'DELETE auth/refresh': { allowed: PEOPLE, body: () => ({ refreshToken: 'x'.repeat(40) }) },

  'GET catalog': { allowed: PEOPLE },
  'GET clubs/[clubId]': { allowed: PEOPLE, params: ofClub },
  'GET consent/digilocker/callback': { allowed: PEOPLE },

  'GET clubs': { allowed: SIGNED_IN },
  'POST clubs': { allowed: SIGNED_IN, body: () => ({ name: 'New club' }) },
  'GET clubs/[clubId]/config': { allowed: OWNER, params: ofClub },
  'PATCH clubs/[clubId]/config': { allowed: OWNER, params: ofClub, body: () => ({}) },
  'POST clubs/[clubId]/publish': { allowed: OWNER, params: ofClub },
  'GET clubs/[clubId]/absentees': { allowed: STAFF, params: ofClub },

  // Marks and check-ins are recorded against a coach, so an owner who is not
  // also one cannot make them.
  'GET sessions/today': { allowed: ['coach', 'colleague', 'otherCoach', 'owner', 'otherOwner'] },
  'POST sessions/[sessionId]/attendance': {
    allowed: ['coach'],
    params: (w) => ({ sessionId: w.session.id }),
    body: (w) => ({
      entries: [
        {
          playerProfileId: w.player.id,
          status: 'PRESENT',
          recordedAtDevice: day(0),
          clientMutationId: 'mutation-1',
        },
      ],
    }),
  },
  'POST coach/check-in': {
    allowed: ['coach'],
    body: (w) => ({
      centreId: w.centre.id,
      sessionId: w.session.id,
      latitude: w.centre.latitude,
      longitude: w.centre.longitude,
    }),
  },

  'GET chat/threads': { allowed: SIGNED_IN },
  'GET chat/threads/[threadId]/messages': {
    allowed: ['parent', 'coach', 'owner'],
    params: ofThread,
  },
  'POST chat/threads/[threadId]/messages': {
    allowed: ['parent', 'coach', 'owner'],
    params: ofThread,
    body: () => ({ body: 'hello' }),
  },

  'GET demos': { allowed: SIGNED_IN, query: ofClub },
  'POST demos': {
    allowed: PARENT,
    body: (w) => ({ clubId: w.club.id, playerProfileId: w.player.id, demoSlotId: w.slot.id }),
  },
  'POST demos/[demoId]/feedback': {
    allowed: STAFF,
    params: (w) => ({ demoId: w.demo.id }),
    body: () => ({ coachFeedback: 'Good first touch' }),
  },

  'GET players': { allowed: SIGNED_IN },
  'POST players': {
    allowed: SIGNED_IN,
    body: () => ({ fullName: 'New Player', dateOfBirth: '2015-01-01' }),
  },
  'GET players/[playerId]/consent': { allowed: PARENT, params: ofPlayer },
  'POST players/[playerId]/consent': {
    allowed: PARENT,
    params: ofPlayer,
    body: () => ({ scopes: ['MEDICAL_EMERGENCY'], verificationRequestId: 'none' }),
  },
  'DELETE players/[playerId]/consent': { allowed: PARENT, params: ofPlayer, body: () => ({}) },
  'POST players/[playerId]/consent/verify': { allowed: PARENT, params: ofPlayer, body: () => ({}) },
  'PUT players/[playerId]/consent/verify': {
    allowed: PARENT,
    params: ofPlayer,
    body: () => ({ requestId: 'none' }),
  },

  'GET enrollment': { allowed: PARENT, query: choice },
  'POST enrollment': { allowed: PARENT, body: choice },
  'POST enrollment/waitlist': { allowed: PARENT, body: choice },
  'DELETE enrollment/waitlist': { allowed: PARENT, body: choice },

  'GET memberships': { allowed: SIGNED_IN },
  'POST memberships/[membershipId]/cancel': {
    allowed: PARENT,
    params: ofMembership,
    body: () => ({}),
  },
  'POST memberships/[membershipId]/pause': {
    allowed: PARENT,
    params: ofMembership,
    body: () => ({ reason: 'TRAVEL', startDate: day(2), endDate: day(20) }),
  },
  'DELETE memberships/[membershipId]/pause': { allowed: PARENT, params: ofMembership },

  'GET payments': { allowed: SIGNED_IN },
  'POST payments': {
    allowed: PARENT,
    body: (w) => ({ type: 'MEMBERSHIP_FEE', amountPaise: 1, membershipId: w.membership.id }),
  },
  // Closed to everyone until the payment provider confirms payments.
  'POST payments/[paymentId]/settle': {
    allowed: [],
    params: (w) => ({ paymentId: w.payment.id }),
  },
};

// ---------------------------------------------------------------------------
// The checks
// ---------------------------------------------------------------------------

type Handler = Parameters<typeof call<Record<string, string>>>[0];
const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
const API = join(process.cwd(), 'src/app/api/v1');

const handlers = new Map<string, Handler>();
beforeAll(async () => {
  for (const file of readdirSync(API, { recursive: true, encoding: 'utf8' })) {
    if (!file.endsWith(`${sep}route.ts`)) continue;
    const path = file.split(sep).slice(0, -1).join('/');
    const routes = (await import(/* @vite-ignore */ join(API, file))) as Record<string, Handler>;
    for (const method of METHODS) {
      if (routes[method]) handlers.set(`${method} ${path}`, routes[method]);
    }
  }
});

it('has a rule for every route', () => {
  expect(Object.keys(RULES).sort()).toEqual([...handlers.keys()].sort());
});

const ask = (key: string, world: World, who: Person) => {
  const rule = RULES[key]!;
  return call(handlers.get(key)!, {
    method: key.split(' ')[0],
    token: world.tokens[who],
    params: rule.params?.(world),
    query: rule.query?.(world),
    body: rule.body?.(world),
  });
};

describe('who may call', () => {
  let world: World;
  beforeEach(async () => {
    world = await createWorld();
  });

  it.each(Object.keys(RULES))('%s', async (key) => {
    const { allowed } = RULES[key]!;
    // Refusals first: what an allowed caller does may change the data.
    for (const who of PEOPLE.filter((person) => !allowed.includes(person))) {
      const { status } = await ask(key, world, who);
      const expected = who === 'nobody' || key === 'POST auth/refresh' ? 401 : 403;
      expect({ who, status }).toEqual({ who, status: expected });
    }
    for (const who of allowed) {
      const { status } = await ask(key, world, who);
      // Later rules, such as "already paused", may still say no.
      expect([401, 403, 500], `${who} got ${status}`).not.toContain(status);
    }
  });

  it('keeps one club’s and family’s records out of everyone else’s lists', async () => {
    const lists = ['GET clubs', 'GET sessions/today', 'GET chat/threads', 'GET players', 'GET memberships', 'GET payments'];
    const secrets = [world.club, world.player, world.session, world.thread, world.membership, world.payment];

    for (const key of lists) {
      const seen = async (who: Person) => JSON.stringify((await ask(key, world, who)).data ?? null);
      for (const who of ['otherParent', 'otherCoach', 'otherOwner', 'venueOwner'] as const) {
        const answer = await seen(who);
        for (const { id } of secrets) expect(answer, `${who}, ${key}`).not.toContain(id);
      }
      // And the list is not simply empty for everybody.
      const insiders = (await Promise.all([seen('parent'), seen('owner')])).join();
      expect(secrets.some(({ id }) => insiders.includes(id)), key).toBe(true);
    }
  });
});
