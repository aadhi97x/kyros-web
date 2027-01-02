/** What is taken and what is free at a turf. */

import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { addDays, istDay, istTime, weekday } from '@/lib/ist';

type Tx = Prisma.TransactionClient;

/** How far ahead people can book. Club sessions are planned further than this. */
export const BOOKING_WINDOW_DAYS = 28;

/** Bookings that hold their time. A hold that ran out does not. */
export const activeBookings = (now = new Date()): Prisma.BookingWhereInput => ({
  OR: [
    { status: { in: ['CONFIRMED', 'COMPLETED'] } },
    { status: 'HELD', holdExpiresAt: { gt: now } },
  ],
});

export interface Busy {
  startsAt: Date;
  endsAt: Date;
  kind: 'BOOKING' | 'BLOCK' | 'TRAINING';
}

/** Everything that holds the ground in a stretch of time. */
export async function busyTimes(
  db: Tx,
  venueId: string,
  from: Date,
  to: Date,
  exceptBookingId?: string,
): Promise<Busy[]> {
  const overlap = { startsAt: { lt: to }, endsAt: { gt: from } };
  const times = { startsAt: true, endsAt: true } as const;
  const [bookings, blocks, sessions] = await Promise.all([
    db.booking.findMany({
      where: { venueId, ...overlap, id: { not: exceptBookingId }, ...activeBookings() },
      select: times,
    }),
    db.venueBlock.findMany({ where: { venueId, ...overlap }, select: times }),
    db.session.findMany({
      where: { centre: { venueId }, status: { not: 'CANCELLED' }, ...overlap },
      select: times,
    }),
  ]);
  return [
    ...bookings.map((row) => ({ ...row, kind: 'BOOKING' as const })),
    ...blocks.map((row) => ({ ...row, kind: 'BLOCK' as const })),
    ...sessions.map((row) => ({ ...row, kind: 'TRAINING' as const })),
  ];
}

export interface Slot {
  startsAt: Date;
  endsAt: Date;
  free: boolean;
}

/** The slots of one day, from the opening hours. */
export async function slotsOn(venueId: string, day: string): Promise<Slot[]> {
  const today = istDay();
  if (day < today || day > addDays(today, BOOKING_WINDOW_DAYS)) return [];
  const venue = await prisma.venue.findUniqueOrThrow({
    where: { id: venueId },
    select: { slotMinutes: true, availability: { where: { dayOfWeek: weekday(day) } } },
  });
  const busy = await busyTimes(prisma, venueId, istTime(day), istTime(day, 1440));
  const now = new Date();
  return venue.availability
    .sort((a, b) => a.startMinute - b.startMinute)
    .flatMap((open) => {
      const slots: Slot[] = [];
      for (let at = open.startMinute; at + venue.slotMinutes <= open.endMinute; at += venue.slotMinutes) {
        const startsAt = istTime(day, at);
        const endsAt = istTime(day, at + venue.slotMinutes);
        slots.push({
          startsAt,
          endsAt,
          free: startsAt > now && !busy.some((row) => row.startsAt < endsAt && row.endsAt > startsAt),
        });
      }
      return slots;
    });
}
