/** The web site: signing in, its pages, and who may use each of its forms. */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { prisma } from '@/lib/db';
import { hashPassword } from '@/lib/auth/password';
import { addDays, istDay } from '@/lib/ist';
import { csvCell } from '@/lib/csv';
import type { FormResult } from '@/lib/web-action';
import * as siteActions from '@/app/(site)/actions';
import * as adminActions from '@/app/admin/actions';
import * as clubActions from '@/app/club/actions';
import * as turfActions from '@/app/turf/actions';
import { createAccount, createClub, createPlayer, resetDatabase } from './fixtures';

const jar = new Map<string, string>();
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined),
    set: (name: string, value: string) => void jar.set(name, value),
    delete: (name: string) => void jar.delete(name),
  }),
  headers: async () => new Headers(),
}));
vi.mock('next/cache', () => ({ revalidatePath: () => undefined }));
vi.mock('next/server', async (original) => ({ ...(await original<object>()), after: () => undefined }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({}),
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
  notFound: () => {
    throw new Error('not found');
  },
}));

const PASSWORD = 'dashboard-password';

function form(values: Record<string, string | number | boolean | object> = {}): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) {
    if (value === false) continue;
    data.set(key, value === true ? 'on' : typeof value === 'object' ? JSON.stringify(value) : String(value));
  }
  return data;
}

async function signIn(account: { id: string; phone: string }, password = PASSWORD) {
  jar.clear();
  await prisma.account.update({
    where: { id: account.id },
    data: { passwordHash: await hashPassword(PASSWORD) },
  });
  return siteActions.signIn(form({ phone: account.phone, password }));
}

const clubProps = (clubId: string, query = {}) => ({
  params: Promise.resolve({ clubId }),
  searchParams: Promise.resolve(query),
});

async function overview(clubId: string) {
  const { default: Page } = await import('@/app/club/[clubId]/page');
  return renderToStaticMarkup(await Page(clubProps(clubId)));
}

async function createTurf(ownerId: string) {
  return prisma.venue.create({
    data: {
      ownerAccountId: ownerId,
      name: 'Test turf',
      address: '1 Test Road',
      city: 'Kochi',
      latitude: 9.98,
      longitude: 76.28,
      hourlyRatePaise: 100_000,
      status: 'PUBLISHED',
      availability: { create: [0, 1, 2, 3, 4, 5, 6].map((dayOfWeek) => ({ dayOfWeek, startMinute: 360, endMinute: 1380 })) },
    },
  });
}

beforeEach(async () => {
  jar.clear();
  await resetDatabase();
});

describe('signing in on the web', () => {
  it('lets every active account in and shows only its own places', async () => {
    const mine = await createClub();
    const other = await createClub();
    expect(await signIn(mine.owner)).toEqual({ go: '/dashboard' });
    const { default: Dashboard } = await import('@/app/dashboard/page');
    const page = renderToStaticMarkup(await Dashboard({ searchParams: Promise.resolve({}) }));
    expect(page).toContain(mine.club.name);
    expect(page).not.toContain(other.club.name);
    await expect(overview(other.club.id)).rejects.toThrow('not found');

    expect(await signIn(await createAccount())).toEqual({ go: '/dashboard' });
    await expect(overview(mine.club.id)).rejects.toThrow('not found');
  });

  it('refuses a wrong password and never leaves the site afterwards', async () => {
    const { owner } = await createClub();
    expect((await signIn(owner, 'wrong')).error).toMatch(/not right/);
    expect(jar.size).toBe(0);
    for (const next of ['https://evil.test', '//evil.test', '/\\evil.test']) {
      await signIn(owner);
      expect(await siteActions.signIn(form({ phone: owner.phone, password: PASSWORD, next }))).toEqual({
        go: '/dashboard',
      });
    }
  });

  it('ends on sign-out, on suspension, when it runs out, and is not the app’s session', async () => {
    const { owner, club } = await createClub();
    await signIn(owner);
    const copy = new Map(jar);
    await expect(siteActions.signOut()).rejects.toThrow('redirect:/login');
    for (const [name, value] of copy) jar.set(name, value);
    await expect(overview(club.id)).rejects.toThrow('redirect:/login');

    for (const data of [{ expiresAt: new Date(0) }, { deviceId: 'some-phone' }]) {
      await signIn(owner);
      await prisma.refreshToken.updateMany({ data });
      await expect(overview(club.id)).rejects.toThrow('redirect:/login');
    }
    await signIn(owner);
    await prisma.account.update({ where: { id: owner.id }, data: { status: 'SUSPENDED' } });
    await expect(overview(club.id)).rejects.toThrow('redirect:/login');
  });
});

describe('who may use the forms', () => {
  /** A form the named people must be refused, whatever they send. */
  type Case = (form: FormData) => Promise<FormResult>;

  it('refuses everybody who does not run the club, the turf or Kyros', async () => {
    const { club, coachAccount, coach, centre, batch, pkg } = await createClub();
    const rival = await createClub();
    const parent = await createAccount();
    const player = await createPlayer(parent.id);
    const day = addDays(istDay(), 3);
    const base = { playerProfileId: player.id, batchId: batch.id, packageId: pkg.id, totalPaise: 200_000 };
    const active = await prisma.membership.create({ data: { ...base, status: 'ACTIVE', startDate: new Date() } });
    const asking = await prisma.membership.create({ data: { ...base, status: 'PENDING_APPROVAL' } });
    const waiting = await prisma.waitlistEntry.create({ data: { batchId: batch.id, playerProfileId: player.id, position: 1 } });
    const placement = await prisma.placementRequest.create({ data: { clubId: club.id, playerProfileId: player.id } });
    const fee = await prisma.instalment.create({
      data: { membershipId: active.id, sequence: 1, amountPaise: 200_000, dueDate: new Date() },
    });
    const turfOwner = await createAccount({ role: 'VENUE_OWNER' });
    const turf = await createTurf(turfOwner.id);
    const startsAt = new Date(Date.now() + 2 * 86_400_000);
    const booking = await prisma.booking.create({
      data: { venueId: turf.id, bookedByAccountId: turfOwner.id, startsAt, endsAt: new Date(startsAt.getTime() + 3_600_000), status: 'CONFIRMED', amountPaise: 100_000 },
    });
    const block = await prisma.venueBlock.create({ data: { venueId: turf.id, startsAt: new Date(0), endsAt: new Date(1) } });
    const pay = (data: object, key: string) =>
      prisma.payment.create({
        data: { accountId: parent.id, type: 'RENEWAL', status: 'PENDING', amountPaise: 200_000, idempotencyKey: key, ...data },
      });
    const clubPayment = await pay({ clubId: club.id, membershipId: active.id, instalmentId: fee.id }, 'a');
    const turfPayment = await pay({ venueId: turf.id, bookingId: booking.id, type: 'TURF_BOOKING' }, 'b');
    const session = await prisma.session.create({
      data: { batchId: batch.id, centreId: centre.id, startsAt, endsAt: new Date(startsAt.getTime() + 3_600_000) },
    });
    const slot = await prisma.demoSlot.create({
      data: { clubId: club.id, centreId: centre.id, startsAt, endsAt: new Date(startsAt.getTime() + 3_600_000) },
    });
    const demo = await prisma.demoBooking.create({
      data: { clubId: club.id, playerProfileId: player.id, accountId: parent.id, scheduledAt: new Date(0), status: 'CONFIRMED' },
    });
    const invite = await prisma.invite.create({
      data: { clubId: club.id, kind: 'MEMBER', name: 'A', phone: '+919999999999', tokenHash: 'x', expiresAt: startsAt, createdByAccountId: parent.id },
    });
    const report = await prisma.assessment.create({ data: { playerProfileId: player.id, coachId: coach.id, skillRatings: {} } });
    const thread = await prisma.chatThread.create({
      data: { clubId: club.id, batchId: batch.id, type: 'BATCH_GROUP', title: 'T', participants: { create: { accountId: coachAccount.id, role: 'coach' } } },
    });
    const message = await prisma.chatMessage.create({ data: { threadId: thread.id, senderAccountId: coachAccount.id, body: 'Hello' } });

    const times = { day, from: '17:00', to: '18:00' };
    const details = { name: 'Changed', address: '1 Long Road', city: 'Kochi', latitude: 9, longitude: 76, geofenceRadiusM: 100 };
    const batchFields = { name: 'Changed', centreId: centre.id, mode: 'ACADEMY', type: 'GENERAL', skillLevel: 'BEGINNER', minAge: 5, maxAge: 9, capacity: 5, schedule: [] };
    const turfFields = { ...details, surface: 'HYBRID', rate: 900, slotMinutes: 60, cancellationHours: 1, acceptsCash: true };
    const a = clubActions;
    const t = turfActions;
    const filled = (action: Case, values: Parameters<typeof form>[0]): Case => () => action(form(values));

    // Forms the coach may use too are marked; everything else is the owner's.
    const staff: Record<string, Case> = {
      saveSyllabus: filled(a.saveSyllabus.bind(null, batch.id), { modules: [{ title: 'x', detail: '' }] }),
      findIdCheck: filled(a.findIdCheck.bind(null, club.id), { code: '123456' }),
      confirmId: filled(a.confirmId.bind(null, club.id), { code: '123456', documentType: 'PAN' }),
      demoFeedback: filled(a.demoFeedback.bind(null, demo.id), { coachFeedback: 'Good' }),
      writeSession: filled(a.writeSession.bind(null, session.id), { notes: 'x' }),
      callOff: filled(a.callOff.bind(null, session.id), { reason: 'Rain' }),
      markAttendance: filled(a.markAttendance.bind(null, session.id), { [`mark:${player.id}`]: 'PRESENT' }),
      extraSession: filled(a.extraSession, { batchId: batch.id, ...times }),
      moveSession: filled(a.moveSession.bind(null, session.id), { ...times, centreId: centre.id }),
      writeReport: filled(a.writeReport.bind(null, player.id), { batchId: batch.id, period: 'MONTHLY', notes: 'x' }),
      sendReport: a.sendReport.bind(null, report.id),
      say: filled(a.say.bind(null, thread.id), { body: 'x' }),
      unsay: a.unsay.bind(null, message.id),
      writeTo: a.writeTo.bind(null, club.id, parent.id),
    };
    const owner: Record<string, Case> = {
      saveClub: filled(a.saveClub.bind(null, club.id), { name: 'Changed' }),
      savePayee: filled(a.savePayee.bind(null, club.id), { upiId: 'thief@bank' }),
      setListed: a.setListed.bind(null, club.id, false),
      saveRules: filled(a.saveRules.bind(null, club.id), {}),
      saveCentre: filled(a.saveCentre.bind(null, club.id, centre.id), details),
      closeCentre: a.closeCentre.bind(null, club.id, centre.id),
      saveCoach: filled(a.saveCoach.bind(null, club.id, coach.id), { name: 'Changed' }),
      coachMyself: a.coachMyself.bind(null, club.id),
      removeCoach: a.removeCoach.bind(null, club.id, coach.id),
      makeCoachLink: a.makeCoachLink.bind(null, club.id, coach.id),
      saveBatch: filled(a.saveBatch.bind(null, club.id, batch.id), batchFields),
      closeBatch: a.closeBatch.bind(null, club.id, batch.id),
      savePackage: filled(a.savePackage.bind(null, club.id, pkg.id), { tierName: 'Changed', billingType: 'MONTHLY', price: 1 }),
      setOnSale: a.setOnSale.bind(null, club.id, pkg.id, false),
      invite: filled(a.invite.bind(null, club.id), { people: 'Asha 9876543210' }),
      dropInvite: a.dropInvite.bind(null, club.id, invite.id),
      decide: a.decide.bind(null, asking.id, true),
      place: filled(a.place.bind(null, placement.id), { choice: batch.id }),
      offerPlace: a.offerPlace.bind(null, club.id, waiting.id),
      dropFromWaitlist: a.dropFromWaitlist.bind(null, waiting.id),
      addDemos: filled(a.addDemos.bind(null, club.id), { ...times, centreId: centre.id, capacity: 1, weeks: 1 }),
      dropDemo: a.dropDemo.bind(null, club.id, slot.id),
      moveMember: filled(a.moveMember.bind(null, active.id), { batchId: batch.id }),
      endMember: filled(a.endMember.bind(null, active.id), { now: true }),
      pauseMember: filled(a.pauseMember.bind(null, active.id), { reason: 'INJURY', from: day, until: addDays(day, 20) }),
      resumeMember: a.resumeMember.bind(null, active.id),
      confirmMoney: a.confirmMoney.bind(null, clubPayment.id),
      refuseMoney: a.refuseMoney.bind(null, clubPayment.id),
      takeMoney: filled(a.takeMoney.bind(null, { instalmentId: fee.id }), { method: 'CASH' }),
    };
    const turfCases: Record<string, Case> = {
      saveTurf: filled(t.saveTurf.bind(null, turf.id), turfFields),
      addPhoto: () => {
        const data = new FormData();
        data.set('photo', new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], 'a.jpg'));
        return t.addPhoto(turf.id, data);
      },
      dropPhoto: t.dropPhoto.bind(null, turf.id, 'x'),
      saveHours: filled(t.saveHours.bind(null, turf.id), { hours: [] }),
      setListed: t.setListed.bind(null, turf.id, false),
      writeBooking: filled(t.writeBooking.bind(null, turf.id), { ...times, customerName: 'A', amount: 1 }),
      closeTime: filled(t.closeTime.bind(null, turf.id), { ...times, weeks: 1 }),
      openTime: t.openTime.bind(null, block.id, false),
      accept: t.accept.bind(null, booking.id),
      cancel: t.cancel.bind(null, booking.id),
      confirmMoney: t.confirmMoney.bind(null, turfPayment.id),
      refuseMoney: t.refuseMoney.bind(null, turfPayment.id),
      takeMoney: filled(t.takeMoney.bind(null, booking.id), { method: 'CASH' }),
    };
    const admin: Record<string, Case> = {
      suspendClub: adminActions.suspendClub.bind(null, club.id, true),
      suspendTurf: adminActions.suspendTurf.bind(null, turf.id, true),
      suspendAccount: adminActions.suspendAccount.bind(null, parent.id, true),
      resetLink: adminActions.resetLink.bind(null, parent.id, 'A', parent.phone),
      settle: adminActions.settle.bind(null, 'club', club.id, Date.now(), 1),
    };

    // A new form has to be added here. Anybody signed in may start a club or turf.
    expect(Object.keys({ ...staff, ...owner }).sort()).toEqual(Object.keys(a).filter((name) => name !== 'createClub').sort());
    expect(Object.keys(turfCases).sort()).toEqual(Object.keys(t).filter((name) => name !== 'createTurf').sort());
    expect(Object.keys(admin).sort()).toEqual(Object.keys(adminActions).sort());

    const snapshot = async () =>
      JSON.stringify(
        await Promise.all([
          prisma.club.findMany(),
          prisma.centre.findMany(),
          prisma.coach.findMany(),
          prisma.batch.findMany(),
          prisma.package.findMany(),
          prisma.membership.findMany(),
          prisma.payment.findMany(),
          prisma.instalment.findMany(),
          prisma.session.findMany(),
          prisma.attendance.findMany(),
          prisma.demoSlot.findMany(),
          prisma.demoBooking.findMany(),
          prisma.assessment.findMany(),
          prisma.invite.findMany(),
          prisma.waitlistEntry.findMany(),
          prisma.chatMessage.findMany(),
          prisma.chatThread.findMany(),
          prisma.venue.findMany({ include: { availability: true, blocks: true } }),
          prisma.booking.findMany(),
          prisma.passwordReset.findMany(),
          prisma.account.findMany({ select: { id: true, status: true } }),
        ]),
      );

    const refusedFor = async (who: string, cases: Record<string, Case>) => {
      const before = await snapshot();
      for (const [name, run] of Object.entries(cases)) {
        const result = await run(form());
        expect(result.error, `${who} used ${name}`).toBeTruthy();
      }
      expect(await snapshot(), `${who} changed something`).toBe(before);
    };
    const everything = (sets: Array<Record<string, Case>>) =>
      Object.assign({}, ...sets.map((set, index) => Object.fromEntries(Object.entries(set).map(([name, run]) => [`${index}:${name}`, run]))));

    const people = [parent, rival.owner, rival.coachAccount, turfOwner, coachAccount];
    for (const account of people) {
      expect((await signIn(account)).go).toBe('/dashboard');
    }
    jar.clear();
    await refusedFor('a visitor', everything([staff, owner, turfCases, admin]));
    await signIn(parent);
    await refusedFor('a parent', everything([staff, owner, turfCases, admin]));
    await signIn(rival.owner);
    await refusedFor('another owner', everything([staff, owner, turfCases, admin]));
    await signIn(rival.coachAccount);
    await refusedFor('another coach', everything([staff, owner, turfCases, admin]));
    await signIn(turfOwner);
    await refusedFor('the turf owner', everything([staff, owner, admin]));
    await signIn(coachAccount);
    await refusedFor('the coach', everything([owner, turfCases, admin]));
  });
});

describe('running a club on the web', () => {
  const ok = (result: FormResult) => {
    expect(result.error).toBeUndefined();
    return result;
  };

  it('goes from nothing to a live club with a member who has paid', async () => {
    const a = clubActions;
    const owner = await createAccount({ type: 'UNSET' });
    await signIn(owner);
    const { go } = ok(await a.createClub(form({ name: 'New Club', description: 'We train here.', contactPhone: '9876500000' })));
    const clubId = go!.split('/')[2]!;
    expect((await a.setListed(clubId, true)).error).toBeTruthy();

    ok(await a.saveCentre(clubId, null, form({ name: 'Ground', address: '12 Lake Road', city: 'Kochi', latitude: 9.98, longitude: 76.28, geofenceRadiusM: 150 })));
    ok(await a.coachMyself(clubId));
    const centre = await prisma.centre.findFirstOrThrow({ where: { clubId } });
    const coach = await prisma.coach.findFirstOrThrow({ where: { clubId } });
    const everyDay = [0, 1, 2, 3, 4, 5, 6].map((dayOfWeek) => ({ dayOfWeek, startMinute: 1000, endMinute: 1060 }));
    ok(
      await a.saveBatch(
        clubId,
        null,
        form({ name: 'Adults', centreId: centre.id, coachId: coach.id, mode: 'ACADEMY', type: 'GENERAL', skillLevel: 'BEGINNER', minAge: 18, maxAge: 60, capacity: 10, schedule: everyDay }),
      ),
    );
    ok(await a.savePackage(clubId, null, form({ tierName: 'Monthly', billingType: 'MONTHLY', price: '1,500', addOns: [] })));
    ok(await a.savePayee(clubId, form({ upiId: 'club@bank', acceptsCash: true })));
    ok(await a.setListed(clubId, true));
    const batch = await prisma.batch.findFirstOrThrow({ where: { clubId } });
    expect(await prisma.session.count({ where: { batchId: batch.id } })).toBeGreaterThan(20);

    const invited = ok(await a.invite(clubId, form({ people: 'Asha Nair 98765 43210\nnonsense 98765 43211', batchId: batch.id })));
    expect(invited.links).toHaveLength(2);
    const token = invited.links![0]!.link.split('/').pop()!;
    jar.clear();
    expect(await siteActions.joinByLink(token, 'MEMBER', form({ name: 'Asha Nair', password: 'long-password-1' }))).toEqual({ go: '/welcome' });
    expect((await siteActions.joinByLink(token, 'MEMBER', form({ name: 'Thief', password: 'long-password-2' }))).error).toBeTruthy();

    const member = await prisma.account.findFirstOrThrow({ where: { phone: '+919876543210' } });
    const player = await createPlayer(member.id);
    const pkg = await prisma.package.findFirstOrThrow({ where: { clubId } });
    const membership = await prisma.membership.create({
      data: { playerProfileId: player.id, batchId: batch.id, packageId: pkg.id, status: 'PENDING_PAYMENT', totalPaise: 150_000 },
    });
    await prisma.batch.update({ where: { id: batch.id }, data: { activeCount: 1 } });
    const fee = await prisma.instalment.create({ data: { membershipId: membership.id, sequence: 1, amountPaise: 150_000, dueDate: new Date() } });

    await signIn(owner);
    ok(await a.takeMoney({ instalmentId: fee.id }, form({ method: 'CASH' })));
    expect(await prisma.membership.findUnique({ where: { id: membership.id } })).toMatchObject({ status: 'ACTIVE', paidPaise: 150_000 });
    expect(await overview(clubId)).toContain('1,500');

    const { GET } = await import('@/app/club/[clubId]/export/[what]/route');
    const file = await GET(new Request('http://localhost'), { params: Promise.resolve({ clubId, what: 'payments' }) });
    expect(await file.text()).toContain(player.fullName);
    jar.clear();
    expect((await GET(new Request('http://localhost'), { params: Promise.resolve({ clubId, what: 'members' }) })).status).toBe(404);
  });

  it('saves the rules as they were sent', async () => {
    const { club, owner } = await createClub();
    await signIn(owner);
    const numbers = { demoNotice: 2, trialCount: 1, waitlistSize: 5, ageTolerance: 1, splits: 4, gapDays: 20, upfront: 25, graceDays: 2, pauseMin: 7, pauseMax: 40, pauseNotice: 1, pauseProof: 10, cancelNotice: 15, cancelRefund: 50, neverAttendedDays: 5, lateMinutes: 10, editHours: 12, misses: 2, lookback: 21, remindHours: 3 };
    const sent = { ...numbers, demo: true, demoFee: 150, batchAssignment: 'COACH_ASSIGNED', approval: true, waitlist: true, partPayment: true, pause: true, INJURY: true, carryover: 'NEITHER', geofence: 'REJECT', batchChat: true, postFrom: '08:00', postTo: '21:00' };
    ok(await clubActions.saveRules(club.id, form(sent)));
    const { config } = await prisma.club.findUniqueOrThrow({ where: { id: club.id } });
    expect(config).toMatchObject({
      demo: { enabled: true, feePaise: 15_000, requiredBeforeEnrollment: false },
      enrollment: { approval: 'REQUIRED', batchAssignment: 'COACH_ASSIGNED', enforceAgeBand: false },
      payments: { partPaymentSplits: 4, partPaymentUpfrontBps: 2500 },
      pause: { acceptedReasons: ['INJURY'], maxDaysPerYear: 40 },
      refunds: { cancellationRefundBps: 5000, refundIfNeverAttended: false },
      attendance: { geofenceEnforcement: 'REJECT' },
      communication: { chatEnabled: true, directChatEnabled: false, memberPostingHours: { startMinute: 480, endMinute: 1260 } },
    });
  });
});

describe('spreadsheets', () => {
  it('never lets a name run as a formula', () => {
    expect(csvCell('=HYPERLINK("http://evil.test")')).toBe(`"'=HYPERLINK(""http://evil.test"")"`);
    expect(csvCell('+911234567890')).toBe("'+911234567890");
    expect(csvCell(-20)).toBe('-20');
  });
});
