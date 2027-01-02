import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/db';
import { addDays, istDay, istTime, weekday } from '@/lib/ist';
import { loadActor } from '@/lib/auth/session';
import { confirmPayment } from '@/domain/money/payments';
import { planSessions } from '@/domain/schedule/service';
import { blockTime, cancelBooking, recordBooking, tidyBookings } from '@/domain/venue/service';
import { POST as book } from '@/app/api/v1/bookings/route';
import { POST as pay } from '@/app/api/v1/payments/route';
import { GET as venueDetail } from '@/app/api/v1/venues/[venueId]/route';
import { call, createAccount, createClub, resetDatabase } from './fixtures';

const DAY = addDays(istDay(), 3);
const at = (hour: number, day = DAY) => istTime(day, hour * 60);

async function createVenue(over: { autoConfirmBookings?: boolean; cancellationHours?: number } = {}) {
  const owner = await createAccount({ role: 'VENUE_OWNER' });
  const venue = await prisma.venue.create({
    data: {
      ownerAccountId: owner.id,
      name: 'Turf',
      address: '2 Test Road',
      city: 'Kochi',
      latitude: 9.98,
      longitude: 76.28,
      hourlyRatePaise: 120_000,
      slotMinutes: 60,
      status: 'PUBLISHED',
      upiId: 'turf@bank',
      acceptsCash: true,
      ...over,
      availability: {
        create: Array.from({ length: 7 }, (_, dayOfWeek) => ({
          dayOfWeek,
          startMinute: 360,
          endMinute: 1380,
        })),
      },
    },
  });
  const hold = (token: string, from = 18, to = from + 1) =>
    call(book, {
      method: 'POST',
      token,
      body: { venueId: venue.id, startsAt: at(from), endsAt: at(to) },
    });
  return { owner, venue, hold };
}

describe('turf booking', () => {
  beforeEach(resetDatabase);

  it('gives one slot to one of many who want it at once', async () => {
    const { hold } = await createVenue();
    const rivals = await Promise.all(Array.from({ length: 8 }, () => createAccount()));
    const answers = await Promise.all(rivals.map(({ token }) => hold(token)));
    expect(answers.filter(({ status }) => status === 201)).toHaveLength(1);
    expect(answers.filter(({ error }) => error?.code === 'SLOT_UNAVAILABLE')).toHaveLength(7);
    expect(await prisma.booking.count()).toBe(1);
  });

  it('never lets overlapping stretches through, whoever asks', async () => {
    const { hold, venue, owner } = await createVenue();
    const people = await Promise.all(Array.from({ length: 4 }, () => createAccount()));
    const actor = await loadActor(owner.id);
    await Promise.allSettled([
      hold(people[0]!.token, 17, 19),
      hold(people[1]!.token, 18, 20),
      hold(people[2]!.token, 19, 20),
      hold(people[3]!.token, 18, 19),
      blockTime(actor, venue.id, { startsAt: at(18), endsAt: at(19) }),
      recordBooking(actor, venue.id, {
        startsAt: at(18),
        endsAt: at(20),
        customerName: 'Rang up',
        amountPaise: 1,
      }),
    ]);
    const taken = [
      ...(await prisma.booking.findMany({ select: { startsAt: true, endsAt: true } })),
      ...(await prisma.venueBlock.findMany({ select: { startsAt: true, endsAt: true } })),
    ].sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
    expect(taken.length).toBeGreaterThan(0);
    taken.slice(1).forEach((row, index) => {
      expect(row.startsAt.getTime()).toBeGreaterThanOrEqual(taken[index]!.endsAt.getTime());
    });
  });

  it('keeps a club’s training and outside bookings apart, both ways', async () => {
    const { hold, venue } = await createVenue();
    const { batch, centre } = await createClub();
    await prisma.centre.update({ where: { id: centre.id }, data: { venueId: venue.id } });
    await prisma.batchSchedule.deleteMany();
    await prisma.batchSchedule.create({
      data: { batchId: batch.id, dayOfWeek: weekday(DAY), startMinute: 18 * 60, endMinute: 19 * 60 },
    });
    const { token } = await createAccount();

    // Booked first: training skips that week and says so.
    expect((await hold(token)).status).toBe(201);
    const plan = await planSessions(batch.id);
    expect(plan.clashes.map((clash) => clash.getTime())).toEqual([at(18).getTime()]);
    expect(await prisma.session.count({ where: { startsAt: at(18) } })).toBe(0);

    // Training first: nobody can book over it, and the day shows it as taken.
    await prisma.booking.deleteMany();
    await planSessions(batch.id);
    expect((await hold(token)).error?.code).toBe('SLOT_UNAVAILABLE');
    const { data } = await call(venueDetail, { params: { venueId: venue.id }, query: { day: DAY } });
    const { slots } = data as { slots: Array<{ startsAt: string; free: boolean }> };
    expect(slots.find((slot) => slot.startsAt === at(18).toISOString())?.free).toBe(false);
    expect(slots.find((slot) => slot.startsAt === at(20).toISOString())?.free).toBe(true);
  });

  it('frees a slot nobody paid for, and keeps one the turf has confirmed', async () => {
    const { hold, owner } = await createVenue();
    const [first, second] = [await createAccount(), await createAccount()];
    await hold(first.token);
    await prisma.booking.updateMany({ data: { holdExpiresAt: new Date(Date.now() - 1000) } });
    const taken = await hold(second.token);
    expect(taken.status).toBe(201);
    await tidyBookings();
    expect(await prisma.booking.count({ where: { status: 'EXPIRED' } })).toBe(1);

    const { id } = taken.data as { id: string };
    const paid = await call(pay, {
      method: 'POST',
      token: second.token,
      body: { bookingId: id, method: 'UPI', reference: '412345678901' },
    });
    expect(paid.status).toBe(201);
    await confirmPayment(await loadActor(owner.id), (paid.data as { paymentId: string }).paymentId);
    expect(await prisma.booking.findUniqueOrThrow({ where: { id } })).toMatchObject({
      status: 'CONFIRMED',
      amountPaise: 120_000,
      commissionPaise: 12_000,
      payoutPaise: 108_000,
    });
  });

  it('returns the money in time and keeps it when it is too late', async () => {
    const { venue } = await createVenue({ cancellationHours: 24 });
    const account = await createAccount();
    const actor = await loadActor(account.id);
    const paidGame = async (hours: number) => {
      const startsAt = new Date(Date.now() + hours * 3_600_000);
      const booking = await prisma.booking.create({
        data: {
          venueId: venue.id,
          bookedByAccountId: account.id,
          startsAt,
          endsAt: new Date(startsAt.getTime() + 3_600_000),
          status: 'CONFIRMED',
          amountPaise: 120_000,
        },
      });
      await prisma.payment.create({
        data: {
          accountId: account.id,
          bookingId: booking.id,
          venueId: venue.id,
          type: 'TURF_BOOKING',
          status: 'SUCCEEDED',
          amountPaise: 120_000,
          paidAt: new Date(),
          idempotencyKey: `game-${hours}`,
        },
      });
      return booking.id;
    };
    expect(await cancelBooking(actor, await paidGame(48))).toEqual({ refundPaise: 120_000 });
    expect(await cancelBooking(actor, await paidGame(3))).toEqual({ refundPaise: 0 });
    expect(await prisma.payment.count({ where: { type: 'REFUND' } })).toBe(1);
  });
});
