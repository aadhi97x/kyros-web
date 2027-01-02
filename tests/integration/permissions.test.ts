/**
 * Who may call what: every API route, for every kind of account, against one
 * club's data. A route that is not in the table fails the first test.
 */

import { readdirSync } from 'node:fs';
import { join, sep } from 'node:path';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/db';
import { fileUrl } from '@/lib/files';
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
        directChatEnabled: true,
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
  const instalment = await prisma.instalment.create({
    data: { membershipId: membership.id, sequence: 1, amountPaise: 200_000, dueDate: new Date() },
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
      feedbackRecordedAt: noon,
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

  const message = await prisma.chatMessage.create({
    data: { threadId: thread.id, senderAccountId: parent.id, body: 'hello' },
  });
  const assessment = await prisma.assessment.create({
    data: { playerProfileId: player.id, coachId: ours.coach.id, skillRatings: {} },
  });
  const venue = await prisma.venue.create({
    data: {
      ownerAccountId: venueOwner.id,
      name: 'Our turf',
      address: '2 Test Road',
      city: 'Kochi',
      latitude: 9.98,
      longitude: 76.28,
      hourlyRatePaise: 100_000,
      status: 'PUBLISHED',
    },
  });
  const game = (hours: number) => ({
    venueId: venue.id,
    bookedByAccountId: parent.id,
    startsAt: new Date(Date.now() + hours * 3_600_000),
    endsAt: new Date(Date.now() + (hours + 1) * 3_600_000),
    status: 'CONFIRMED' as const,
    amountPaise: 100_000,
  });
  await prisma.booking.create({ data: game(-48) });
  const booking = await prisma.booking.create({ data: game(48) });

  return {
    ...ours,
    tokens,
    player,
    membership,
    instalment,
    payment,
    session,
    slot,
    demo,
    thread,
    message,
    assessment,
    venue,
    booking,
  };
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
const ofSession = (w: World) => ({ sessionId: w.session.id });
const ofDemo = (w: World) => ({ demoId: w.demo.id });
const ofVenue = (w: World) => ({ venueId: w.venue.id });
const ofFee = (w: World) => ({ instalmentId: w.instalment.id });
const RUNS_BATCH: Person[] = ['coach', 'owner', 'admin'];
const ANY_STAFF: Person[] = ['coach', 'colleague', 'otherCoach', 'owner', 'otherOwner'];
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

  // A wrong password, so that nothing is deleted.
  'DELETE accounts/me': { allowed: SIGNED_IN, body: () => ({ password: 'wrong' }) },
  'POST auth/password': {
    allowed: SIGNED_IN,
    body: () => ({ currentPassword: 'wrong', newPassword: 'long-enough-Pass-2' }),
  },
  'POST files': { allowed: SIGNED_IN, body: () => ({ kind: 'PLAYER_PHOTO', base64: 'AAAA' }) },
  // The signature in the address decides. See files.test.ts.
  'GET files/[fileId]': {
    allowed: PEOPLE,
    params: () => ({ fileId: 'none' }),
    query: () => Object.fromEntries(new URL(fileUrl('file:none')).searchParams),
  },
  'GET notifications': { allowed: SIGNED_IN },
  'PATCH notifications': { allowed: SIGNED_IN, body: () => ({}) },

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

  'GET clubs/[clubId]/reviews': { allowed: PEOPLE, params: ofClub },
  // Only somebody who has trained there.
  'PUT clubs/[clubId]/reviews': { allowed: PARENT, params: ofClub, body: () => ({ rating: 5 }) },
  'GET clubs/[clubId]/id-check': { allowed: STAFF, params: ofClub, query: () => ({ code: '123456' }) },
  'POST clubs/[clubId]/id-check': {
    allowed: STAFF,
    params: ofClub,
    body: () => ({ code: '123456', documentType: 'Passport' }),
  },
  'GET clubs/[clubId]/players/[playerId]': {
    allowed: STAFF,
    params: (w) => ({ ...ofClub(w), ...ofPlayer(w) }),
  },

  'GET sessions/today': { allowed: [...ANY_STAFF, 'admin'] },
  'GET sessions': {
    allowed: [...ANY_STAFF, 'admin'],
    query: () => ({ from: day(0).slice(0, 10), to: day(7).slice(0, 10) }),
  },
  'PATCH sessions/[sessionId]': {
    allowed: RUNS_BATCH,
    params: ofSession,
    body: () => ({ notes: 'Short passing' }),
  },
  'DELETE sessions/[sessionId]': { allowed: RUNS_BATCH, params: ofSession, body: () => ({}) },
  'POST sessions/[sessionId]/booking': { allowed: PARENT, params: ofSession, body: choice },
  'DELETE sessions/[sessionId]/booking': { allowed: PARENT, params: ofSession, body: choice },
  'GET schedule': { allowed: SIGNED_IN },
  'GET coach/batches': { allowed: ANY_STAFF },
  'GET coach/demos': { allowed: ANY_STAFF },

  'POST sessions/[sessionId]/attendance': {
    allowed: RUNS_BATCH,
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

  'POST chat/threads': { allowed: PARENT, body: ofClub },
  'PATCH chat/threads/[threadId]': {
    allowed: ['parent', 'coach', 'owner'],
    params: ofThread,
    body: () => ({ muted: true }),
  },
  'DELETE chat/messages/[messageId]': {
    allowed: ['parent', 'coach', 'owner'],
    params: (w) => ({ messageId: w.message.id }),
  },

  'PATCH demos/[demoId]': { allowed: PARENT, params: ofDemo },
  'DELETE demos/[demoId]': { allowed: ['parent', 'owner', 'admin'], params: ofDemo },
  'GET demos': { allowed: SIGNED_IN, query: ofClub },
  'POST demos': {
    allowed: PARENT,
    body: (w) => ({ clubId: w.club.id, playerProfileId: w.player.id, demoSlotId: w.slot.id }),
  },
  'POST demos/[demoId]/feedback': {
    allowed: STAFF,
    params: ofDemo,
    body: () => ({ coachFeedback: 'Good first touch' }),
  },

  'GET players': { allowed: SIGNED_IN },
  'POST players': {
    allowed: SIGNED_IN,
    body: () => ({ fullName: 'New Player', dateOfBirth: '2015-01-01' }),
  },
  'GET players/[playerId]': { allowed: PARENT, params: ofPlayer },
  'PATCH players/[playerId]': { allowed: PARENT, params: ofPlayer, body: () => ({ heightCm: 150 }) },
  'DELETE players/[playerId]': { allowed: PARENT, params: ofPlayer },
  'GET players/[playerId]/progress': { allowed: PARENT, params: ofPlayer },
  'POST players/[playerId]/assessments': {
    allowed: RUNS_BATCH,
    params: ofPlayer,
    body: (w) => ({ batchId: w.batch.id, skillRatings: { Passing: 4 } }),
  },
  'POST assessments/[assessmentId]/publish': {
    allowed: RUNS_BATCH,
    params: (w) => ({ assessmentId: w.assessment.id }),
  },
  // Staff can neither start consent nor answer for the parent.
  'POST players/[playerId]/consent/id-check': {
    allowed: PARENT,
    params: ofPlayer,
    body: (w) => ({ ...ofClub(w), scopes: ['ENROLLMENT_ADMIN', 'ATTENDANCE_RECORDS'] }),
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
  'GET enrollment/trial': { allowed: SIGNED_IN, query: choice },
  'POST enrollment/trial': {
    allowed: PARENT,
    body: (w) => ({ ...choice(w), ...ofSession(w) }),
  },
  'POST enrollment/placement': { allowed: PARENT, body: choice },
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

  'GET memberships/[membershipId]/package': { allowed: PARENT, params: ofMembership },
  'POST memberships/[membershipId]/package': {
    allowed: PARENT,
    params: ofMembership,
    body: () => ({ packageId: 'none' }),
  },
  'POST memberships/[membershipId]/charges': { allowed: PARENT, params: ofMembership },
  'DELETE memberships/[membershipId]/charges': {
    allowed: PARENT,
    params: ofMembership,
    body: () => ({ instalmentId: 'none' }),
  },

  'GET payments': { allowed: SIGNED_IN },
  'POST payments': { allowed: PARENT, body: (w) => ({ ...ofFee(w), method: 'CASH' }) },
  'GET payments/options': { allowed: PARENT, query: ofFee },
  // Razorpay's signature, and the cron secret, are what opens these.
  'POST payments/webhook': { allowed: [], body: () => ({ event: 'payment.captured' }) },
  'GET jobs': { allowed: [] },

  'GET venues': { allowed: PEOPLE },
  'GET venues/[venueId]': { allowed: PEOPLE, params: ofVenue },
  'PUT venues/[venueId]/reviews': { allowed: PARENT, params: ofVenue, body: () => ({ rating: 4 }) },
  'GET bookings': { allowed: SIGNED_IN },
  'POST bookings': {
    allowed: SIGNED_IN,
    body: (w) => ({ ...ofVenue(w), startsAt: day(3), endsAt: day(4) }),
  },
  'DELETE bookings/[bookingId]': {
    allowed: ['parent', 'venueOwner', 'admin'],
    params: (w) => ({ bookingId: w.booking.id }),
    body: () => ({}),
  },
};

// ---------------------------------------------------------------------------
// The checks
// ---------------------------------------------------------------------------

/** Opened by something other than an account, so an account's token is as good as none. */
const NO_ACCOUNT = ['POST auth/refresh', 'POST payments/webhook', 'GET jobs'];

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
      const expected = who === 'nobody' || NO_ACCOUNT.includes(key) ? 401 : 403;
      expect({ who, status }).toEqual({ who, status: expected });
    }
    for (const who of allowed) {
      const { status } = await ask(key, world, who);
      // Later rules, such as "already paused", may still say no.
      expect([401, 403, 500], `${who} got ${status}`).not.toContain(status);
    }
  });

  it('keeps one club’s and family’s records out of everyone else’s lists', async () => {
    const lists = [
      'GET clubs',
      'GET sessions/today',
      'GET sessions',
      'GET schedule',
      'GET coach/batches',
      'GET coach/demos',
      'GET chat/threads',
      'GET players',
      'GET memberships',
      'GET payments',
      'GET bookings',
    ];
    const secrets = [
      world.club,
      world.player,
      world.session,
      world.thread,
      world.membership,
      world.payment,
      world.booking,
      world.demo,
    ];
    await prisma.payment.update({ where: { id: world.payment.id }, data: { status: 'PENDING' } });
    await prisma.session.update({
      where: { id: world.session.id },
      data: { endsAt: new Date(Date.now() + 3_600_000) },
    });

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
