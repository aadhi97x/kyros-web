/**
 * Turfs: listing them, booking them, and the owner's side of both.
 *
 * Taking time at a turf always locks the turf's row first and then looks at
 * what is already taken. Two people, or a person and a club's training plan,
 * can therefore never get the same hour.
 */

import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Booking, Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { ApiError } from '@/lib/api/errors';
import { audit, type AuditContext } from '@/lib/audit';
import { deleteStored, fileUrl, storeImage } from '@/lib/files';
import { addDays, DAY_MS, istDay, istMinuteOfDay, showDateTime, weekday } from '@/lib/ist';
import { notify } from '@/lib/notify';
import { assertVenueOwner } from '@/lib/auth/rbac';
import type { Actor } from '@/lib/auth/session';
import { haversineMetres } from '../attendance/service';
import { formatInr } from '../money/pricing';
import { refundLater } from '../money/payments';
import { BOOKING_WINDOW_DAYS, busyTimes, slotsOn } from './calendar';

type Tx = Prisma.TransactionClient;

// ---------------------------------------------------------------------------
// The listing
// ---------------------------------------------------------------------------

export const SURFACES = [
  'NATURAL_GRASS',
  'ARTIFICIAL_TURF',
  'HYBRID',
  'INDOOR_COURT',
  'CONCRETE',
] as const;

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((text) => text || null);

export const venueSchema = z.object({
  name: z.string().trim().min(2, 'Give the turf a name.').max(120),
  description: optionalText(2000),
  address: z.string().trim().min(5, 'Enter the full address.').max(300),
  city: z.string().trim().min(2, 'Enter the city.').max(80),
  state: optionalText(80),
  pincode: optionalText(10),
  latitude: z.coerce.number().min(-90).max(90),
  longitude: z.coerce.number().min(-180).max(180),
  surface: z.enum(SURFACES),
  sizeLabel: optionalText(40),
  amenities: z.array(z.string().trim().min(1).max(40)).max(30).default([]),
  hourlyRatePaise: z.number().int().min(100, 'Enter the hourly rate.').max(10_000_000),
  slotMinutes: z.coerce.number().int().refine((value) => [30, 60, 90, 120].includes(value)),
  autoConfirmBookings: z.boolean(),
  cancellationHours: z.coerce.number().int().min(0).max(168),
  upiId: optionalText(100).refine(
    (value) => !value || /^[\w.-]{2,}@[a-zA-Z][\w.-]+$/.test(value),
    'That does not look like a UPI ID, such as name@bank.',
  ),
  upiName: optionalText(100),
  acceptsCash: z.boolean(),
});
export type VenueInput = z.infer<typeof venueSchema>;

const EVERY_DAY = Array.from({ length: 7 }, (_, dayOfWeek) => ({
  dayOfWeek,
  startMinute: 6 * 60,
  endMinute: 23 * 60,
}));

export async function createVenue(actor: Actor, input: VenueInput, context?: AuditContext) {
  const venue = await prisma.$transaction(async (tx) => {
    const created = await tx.venue.create({
      data: { ...input, ownerAccountId: actor.accountId, availability: { create: EVERY_DAY } },
    });
    await tx.account.updateMany({
      where: { id: actor.accountId, role: 'MEMBER' },
      data: { role: 'VENUE_OWNER' },
    });
    return created;
  });
  await recordVenueChange(actor, venue.id, context);
  return venue;
}

export async function updateVenue(
  actor: Actor,
  venueId: string,
  input: VenueInput,
  context?: AuditContext,
) {
  assertVenueOwner(actor, venueId);
  const venue = await prisma.venue.update({ where: { id: venueId }, data: input });
  await recordVenueChange(actor, venueId, context);
  return venue;
}

const recordVenueChange = (
  actor: Actor,
  venueId: string,
  context?: AuditContext,
  metadata?: Record<string, unknown>,
) =>
  audit({
    action: 'venue.saved',
    entityType: 'Venue',
    entityId: venueId,
    actorAccountId: actor.accountId,
    metadata,
    context,
  });

const MAX_PHOTOS = 8;

export async function addVenuePhoto(
  actor: Actor,
  venueId: string,
  bytes: Uint8Array<ArrayBuffer>,
): Promise<void> {
  assertVenueOwner(actor, venueId);
  const { photos } = await prisma.venue.findUniqueOrThrow({ where: { id: venueId } });
  if (photos.length >= MAX_PHOTOS) throw ApiError.badRequest(`You can show up to ${MAX_PHOTOS} photos.`);
  const photo = await storeImage(actor.accountId, 'VENUE_PHOTO', bytes);
  await prisma.venue.update({ where: { id: venueId }, data: { photos: { push: photo } } });
}

export async function removeVenuePhoto(actor: Actor, venueId: string, photo: string): Promise<void> {
  assertVenueOwner(actor, venueId);
  const { photos } = await prisma.venue.findUniqueOrThrow({ where: { id: venueId } });
  if (!photos.includes(photo)) return;
  await prisma.venue.update({
    where: { id: venueId },
    data: { photos: photos.filter((value) => value !== photo) },
  });
  await deleteStored(photo);
}

export async function setVenueListed(actor: Actor, venueId: string, listed: boolean): Promise<void> {
  assertVenueOwner(actor, venueId);
  const venue = await prisma.venue.findUniqueOrThrow({
    where: { id: venueId },
    include: { _count: { select: { availability: true } } },
  });
  if (venue.status === 'SUSPENDED') {
    throw ApiError.forbidden('Kyros has taken this turf off the listing. Contact support.');
  }
  if (listed && venue._count.availability === 0) {
    throw ApiError.badRequest('Set your opening hours first.');
  }
  if (listed && !venue.upiId && !venue.acceptsCash) {
    throw ApiError.badRequest('Add a UPI ID or accept cash, so that people can pay you.');
  }
  await prisma.venue.update({
    where: { id: venueId },
    data: { status: listed ? 'PUBLISHED' : 'DRAFT' },
  });
  await recordVenueChange(actor, venueId, undefined, { listed });
}

export async function setOpeningHours(
  actor: Actor,
  venueId: string,
  hours: Array<{ dayOfWeek: number; startMinute: number; endMinute: number }>,
): Promise<void> {
  assertVenueOwner(actor, venueId);
  for (const open of hours) {
    if (open.endMinute <= open.startMinute) {
      throw ApiError.badRequest('Closing time must be after opening time.');
    }
  }
  await prisma.$transaction([
    prisma.venueAvailability.deleteMany({ where: { venueId } }),
    prisma.venueAvailability.createMany({ data: hours.map((open) => ({ ...open, venueId })) }),
  ]);
  await recordVenueChange(actor, venueId, undefined, { openingHours: true });
}

// ---------------------------------------------------------------------------
// Time the owner keeps
// ---------------------------------------------------------------------------

async function lockVenue(tx: Tx, venueId: string): Promise<void> {
  const rows = await tx.$queryRaw<unknown[]>`SELECT "id" FROM "venues" WHERE "id" = ${venueId} FOR UPDATE`;
  if (rows.length === 0) throw ApiError.notFound('Turf');
}

/** Blocks time, once or every week, for a lease, repairs or the owner's own use. */
export async function blockTime(
  actor: Actor,
  venueId: string,
  input: { startsAt: Date; endsAt: Date; reason?: string; weeks?: number },
  context?: AuditContext,
): Promise<number> {
  assertVenueOwner(actor, venueId);
  const weeks = input.weeks ?? 1;
  if (input.endsAt <= input.startsAt) throw ApiError.badRequest('The end must be after the start.');
  if (weeks < 1 || weeks > 52) throw ApiError.badRequest('Choose between 1 and 52 weeks.');

  const seriesId = weeks > 1 ? randomUUID() : null;
  const count = await prisma.$transaction(async (tx) => {
    await lockVenue(tx, venueId);
    const rows = Array.from({ length: weeks }, (_, week) => ({
      venueId,
      seriesId,
      reason: input.reason,
      startsAt: new Date(input.startsAt.getTime() + week * 7 * DAY_MS),
      endsAt: new Date(input.endsAt.getTime() + week * 7 * DAY_MS),
    }));
    for (const row of rows) {
      const taken = (await busyTimes(tx, venueId, row.startsAt, row.endsAt)).find(
        ({ kind }) => kind !== 'BLOCK',
      );
      if (taken) {
        throw new ApiError(
          'SLOT_UNAVAILABLE',
          `${showDateTime(taken.startsAt)} is already taken. Move or cancel that first.`,
        );
      }
    }
    return (await tx.venueBlock.createMany({ data: rows })).count;
  });
  await audit({
    action: 'venue.blocked',
    entityType: 'Venue',
    entityId: venueId,
    actorAccountId: actor.accountId,
    metadata: { from: input.startsAt, to: input.endsAt, weeks },
    context,
  });
  return count;
}

export async function unblockTime(actor: Actor, blockId: string, wholeSeries: boolean): Promise<void> {
  const block = await prisma.venueBlock.findUnique({ where: { id: blockId } });
  if (!block) throw ApiError.notFound('Blocked time');
  assertVenueOwner(actor, block.venueId);
  await prisma.venueBlock.deleteMany({
    where:
      wholeSeries && block.seriesId
        ? { seriesId: block.seriesId, startsAt: { gte: block.startsAt } }
        : { id: blockId },
  });
}

// ---------------------------------------------------------------------------
// Finding a turf
// ---------------------------------------------------------------------------

export const venueSearchSchema = z.object({
  q: z.string().trim().max(120).optional(),
  lat: z.coerce.number().min(-90).max(90).optional(),
  lng: z.coerce.number().min(-180).max(180).optional(),
});

function venueCard(venue: Prisma.VenueGetPayload<object>, from?: { latitude: number; longitude: number }) {
  return {
    id: venue.id,
    name: venue.name,
    city: venue.city,
    address: venue.address,
    photoUrl: fileUrl(venue.photos[0] ?? null),
    surface: venue.surface,
    sizeLabel: venue.sizeLabel,
    hourlyRatePaise: venue.hourlyRatePaise,
    amenities: venue.amenities,
    rating: venue.ratingAverage,
    ratingCount: venue.ratingCount,
    distanceKm: from ? Number((haversineMetres(from, venue) / 1000).toFixed(1)) : null,
  };
}

export async function searchVenues(
  { q, lat, lng }: z.infer<typeof venueSearchSchema>,
  { page, perPage }: { page: number; perPage: number },
) {
  const contains = { contains: q, mode: 'insensitive' } as const;
  const where: Prisma.VenueWhereInput = {
    status: 'PUBLISHED',
    ...(q ? { OR: [{ name: contains }, { city: contains }, { address: contains }] } : {}),
  };
  const from = lat !== undefined && lng !== undefined ? { latitude: lat, longitude: lng } : undefined;
  if (!from) {
    const [venues, total] = await Promise.all([
      prisma.venue.findMany({
        where,
        orderBy: [{ ratingAverage: 'desc' }, { createdAt: 'asc' }],
        skip: (page - 1) * perPage,
        take: perPage,
      }),
      prisma.venue.count({ where }),
    ]);
    return { cards: venues.map((venue) => venueCard(venue)), total };
  }
  // Nearest first needs every distance. Fine at the size of one country's list.
  const cards = (await prisma.venue.findMany({ where, take: 2000 }))
    .map((venue) => venueCard(venue, from))
    .sort((a, b) => a.distanceKm! - b.distanceKm!);
  return { cards: cards.slice((page - 1) * perPage, page * perPage), total: cards.length };
}

export async function venueDetail(venueId: string, day?: string) {
  const venue = await prisma.venue.findFirst({
    where: { id: venueId, status: 'PUBLISHED' },
    include: {
      availability: true,
      reviews: {
        orderBy: { updatedAt: 'desc' },
        take: 20,
        include: { account: { select: { name: true } } },
      },
    },
  });
  if (!venue) throw ApiError.notFound('Turf');
  const shown = day ?? istDay();
  return {
    ...venueCard(venue),
    description: venue.description,
    latitude: venue.latitude,
    longitude: venue.longitude,
    photos: venue.photos.map((photo) => fileUrl(photo)),
    slotMinutes: venue.slotMinutes,
    cancellationHours: venue.cancellationHours,
    autoConfirm: venue.autoConfirmBookings,
    bookingWindowDays: BOOKING_WINDOW_DAYS,
    day: shown,
    slots: await slotsOn(venueId, shown),
    reviews: venue.reviews.map((review) => ({
      id: review.id,
      rating: review.rating,
      comment: review.comment,
      authorName: review.account.name.split(' ')[0]!,
      createdAt: review.updatedAt,
    })),
  };
}

// ---------------------------------------------------------------------------
// Booking
// ---------------------------------------------------------------------------

export const bookingSchema = z.object({
  venueId: z.string().min(1),
  startsAt: z.coerce.date(),
  endsAt: z.coerce.date(),
  note: z.string().trim().max(300).optional(),
  /** When a club books the ground for itself. */
  clubId: z.string().min(1).optional(),
});

function assertOpen(
  venue: Prisma.VenueGetPayload<{ include: { availability: true } }>,
  startsAt: Date,
  endsAt: Date,
): void {
  const day = istDay(startsAt);
  const start = istMinuteOfDay(startsAt);
  const minutes = (endsAt.getTime() - startsAt.getTime()) / 60_000;
  const open = venue.availability.find(
    (row) =>
      row.dayOfWeek === weekday(day) &&
      row.startMinute <= start &&
      start + minutes <= row.endMinute &&
      (start - row.startMinute) % venue.slotMinutes === 0,
  );
  if (!open || minutes <= 0 || minutes % venue.slotMinutes !== 0) {
    throw new ApiError('SLOT_UNAVAILABLE', 'The turf is not open for booking then.');
  }
  if (startsAt <= new Date()) throw new ApiError('SLOT_UNAVAILABLE', 'That time has passed.');
  if (day > addDays(istDay(), BOOKING_WINDOW_DAYS)) {
    throw new ApiError('SLOT_UNAVAILABLE', `You can book up to ${BOOKING_WINDOW_DAYS} days ahead.`);
  }
}

/** At most this many unpaid holds for one account, so nobody can block a turf. */
const MAX_OPEN_HOLDS = 3;

/** Keeps a slot while the person pays. */
export async function holdSlot(
  actor: Actor,
  input: z.infer<typeof bookingSchema>,
  context?: AuditContext,
) {
  if (input.clubId && !actor.ownedClubIds.includes(input.clubId)) {
    throw ApiError.forbidden('Only the club owner can book for the club.');
  }
  const venue = await prisma.venue.findFirst({
    where: { id: input.venueId, status: 'PUBLISHED' },
    include: { availability: true },
  });
  if (!venue) throw ApiError.notFound('Turf');
  const { startsAt, endsAt } = input;
  assertOpen(venue, startsAt, endsAt);

  const booking = await prisma.$transaction(async (tx) => {
    await lockVenue(tx, venue.id);
    const now = new Date();
    const holds = await tx.booking.count({
      where: { bookedByAccountId: actor.accountId, status: 'HELD', holdExpiresAt: { gt: now } },
    });
    if (holds >= MAX_OPEN_HOLDS) {
      throw ApiError.conflict('Pay for or cancel the slots you are already holding first.');
    }
    if ((await busyTimes(tx, venue.id, startsAt, endsAt)).length > 0) {
      throw new ApiError('SLOT_UNAVAILABLE', 'Somebody has just taken that slot. Pick another.');
    }
    return tx.booking.create({
      data: {
        venueId: venue.id,
        bookedByAccountId: actor.accountId,
        bookedForClubId: input.clubId,
        startsAt,
        endsAt,
        note: input.note,
        status: 'HELD',
        holdExpiresAt: new Date(now.getTime() + venue.holdWindowSeconds * 1000),
        amountPaise: Math.round((venue.hourlyRatePaise * (endsAt.getTime() - startsAt.getTime())) / 3_600_000),
      },
    });
  });
  await audit({
    action: 'booking.held',
    entityType: 'Booking',
    entityId: booking.id,
    actorAccountId: actor.accountId,
    metadata: { venueId: venue.id, startsAt, endsAt },
    context,
  });
  return booking;
}

/** The owner writes down somebody who rang or walked in. */
export async function recordBooking(
  actor: Actor,
  venueId: string,
  input: {
    startsAt: Date;
    endsAt: Date;
    customerName: string;
    customerPhone?: string;
    amountPaise: number;
    note?: string;
  },
  context?: AuditContext,
): Promise<Booking> {
  assertVenueOwner(actor, venueId);
  if (input.endsAt <= input.startsAt) throw ApiError.badRequest('The end must be after the start.');
  const booking = await prisma.$transaction(async (tx) => {
    await lockVenue(tx, venueId);
    if ((await busyTimes(tx, venueId, input.startsAt, input.endsAt)).length > 0) {
      throw new ApiError('SLOT_UNAVAILABLE', 'That time is already taken.');
    }
    return tx.booking.create({
      data: {
        ...input,
        venueId,
        bookedByAccountId: actor.accountId,
        status: 'CONFIRMED',
        confirmedAt: new Date(),
        payoutPaise: input.amountPaise,
      },
    });
  });
  await audit({
    action: 'booking.recorded',
    entityType: 'Booking',
    entityId: booking.id,
    actorAccountId: actor.accountId,
    context,
  });
  return booking;
}

/**
 * Somebody chose to pay at the ground. The turf either takes every booking or
 * looks at each one first.
 */
export async function payAtGround(bookingId: string): Promise<void> {
  const booking = await prisma.booking.findUniqueOrThrow({
    where: { id: bookingId },
    include: { venue: { select: { autoConfirmBookings: true } } },
  });
  if (booking.venue.autoConfirmBookings) await confirmHeld(bookingId);
}

async function confirmHeld(bookingId: string): Promise<boolean> {
  const { count } = await prisma.booking.updateMany({
    where: { id: bookingId, status: 'HELD', holdExpiresAt: { gt: new Date() } },
    data: { status: 'CONFIRMED', confirmedAt: new Date(), holdExpiresAt: null },
  });
  if (count === 0) return false;
  const booking = await prisma.booking.findUniqueOrThrow({
    where: { id: bookingId },
    include: { venue: { select: { name: true } } },
  });
  await notify({
    accountId: booking.bookedByAccountId,
    type: 'BOOKING_CONFIRMED',
    title: 'Turf booked',
    body: `${booking.venue.name}, ${showDateTime(booking.startsAt)}. Pay ${formatInr(booking.amountPaise)} at the ground.`,
    data: { bookingId },
  });
  await audit({
    action: 'booking.confirmed',
    entityType: 'Booking',
    entityId: bookingId,
    actorAccountId: booking.bookedByAccountId,
  });
  return true;
}

/** The owner accepts a booking that will be paid at the ground. */
export async function acceptBooking(actor: Actor, bookingId: string): Promise<void> {
  const booking = await prisma.booking.findUnique({ where: { id: bookingId } });
  if (!booking) throw ApiError.notFound('Booking');
  assertVenueOwner(actor, booking.venueId);
  const asked = await prisma.payment.count({ where: { bookingId, status: 'PENDING' } });
  if (asked === 0) throw ApiError.conflict('This person has not chosen how to pay yet.');
  if (!(await confirmHeld(bookingId))) throw ApiError.conflict('That booking is no longer waiting.');
}

/**
 * Cancels a booking. The person gets the money back when they are in time, and
 * always when the turf cancels.
 */
export async function cancelBooking(
  actor: Actor,
  bookingId: string,
  reason?: string,
  context?: AuditContext,
): Promise<{ refundPaise: number }> {
  const booking = await prisma.booking.findUnique({
    where: { id: bookingId },
    include: { venue: { select: { name: true, cancellationHours: true, ownerAccountId: true } } },
  });
  if (!booking) throw ApiError.notFound('Booking');
  const byOwner = actor.isPlatformAdmin || actor.venueIds.includes(booking.venueId);
  if (!byOwner && booking.bookedByAccountId !== actor.accountId) {
    throw ApiError.forbidden('That booking belongs to somebody else.');
  }
  if (booking.startsAt <= new Date()) throw ApiError.conflict('That booking has already started.');

  const inTime =
    booking.startsAt.getTime() - Date.now() >= booking.venue.cancellationHours * 3_600_000;
  const refundPaise = await prisma.$transaction(async (tx) => {
    const { count } = await tx.booking.updateMany({
      where: { id: bookingId, status: { in: ['HELD', 'CONFIRMED'] } },
      data: { status: 'CANCELLED', cancelledAt: new Date(), cancellationReason: reason },
    });
    if (count === 0) throw ApiError.conflict('That booking is already over.');
    // A payment the turf never confirmed: nothing to return, nothing to chase.
    await tx.payment.updateMany({
      where: { bookingId, status: { in: ['PENDING', 'CREATED'] }, type: 'TURF_BOOKING' },
      data: { status: 'FAILED', failureReason: 'The booking was cancelled.' },
    });
    const paid = await tx.payment.findFirst({
      where: { bookingId, status: 'SUCCEEDED', type: 'TURF_BOOKING' },
    });
    if (!paid || !(byOwner || inTime)) return 0;
    await refundLater(tx, paid, 'Booking cancelled');
    // No commission on money that goes back.
    await tx.payment.update({ where: { id: paid.id }, data: { commissionPaise: 0 } });
    await tx.booking.update({ where: { id: bookingId }, data: { commissionPaise: 0, payoutPaise: 0 } });
    return paid.amountPaise;
  });

  const other = actor.accountId === booking.bookedByAccountId ? booking.venue.ownerAccountId : booking.bookedByAccountId;
  if (other !== actor.accountId) {
    await notify({
      accountId: other,
      type: 'GENERIC',
      title: 'Turf booking cancelled',
      body: `${booking.venue.name}, ${showDateTime(booking.startsAt)}.${reason ? ` ${reason}` : ''}${refundPaise > 0 ? ` ${formatInr(refundPaise)} is to be returned.` : ''}`,
      data: { bookingId, venueId: booking.venueId },
    });
  }
  await audit({
    action: 'booking.cancelled',
    entityType: 'Booking',
    entityId: bookingId,
    actorAccountId: actor.accountId,
    metadata: { reason, refundPaise, byOwner },
    context,
  });
  return { refundPaise };
}

export async function myBookings(accountId: string) {
  const bookings = await prisma.booking.findMany({
    where: { bookedByAccountId: accountId, customerName: null },
    orderBy: { startsAt: 'desc' },
    take: 50,
    include: {
      venue: { select: { id: true, name: true, address: true, city: true, latitude: true, longitude: true, cancellationHours: true } },
      payments: { where: { type: 'TURF_BOOKING' }, select: { status: true, method: true } },
    },
  });
  const now = new Date();
  return bookings.map((booking) => {
    const lapsed = booking.status === 'HELD' && (!booking.holdExpiresAt || booking.holdExpiresAt < now);
    const paid = booking.payments.some(({ status }) => status === 'SUCCEEDED');
    const claimed = booking.payments.find(({ status }) => status === 'PENDING');
    return {
      id: booking.id,
      startsAt: booking.startsAt,
      endsAt: booking.endsAt,
      status: lapsed ? ('EXPIRED' as const) : booking.status,
      amountPaise: booking.amountPaise,
      holdExpiresAt: booking.status === 'HELD' && !lapsed ? booking.holdExpiresAt : null,
      cancellationReason: booking.cancellationReason,
      paid,
      payment: paid
        ? ('PAID' as const)
        : claimed
          ? claimed.method === 'CASH'
            ? ('AT_GROUND' as const)
            : ('BEING_CHECKED' as const)
          : ('OWED' as const),
      venue: {
        id: booking.venue.id,
        name: booking.venue.name,
        address: booking.venue.address,
        city: booking.venue.city,
        latitude: booking.venue.latitude,
        longitude: booking.venue.longitude,
      },
      freeCancelUntil: new Date(booking.startsAt.getTime() - booking.venue.cancellationHours * 3_600_000),
      canCancel: !lapsed && ['HELD', 'CONFIRMED'].includes(booking.status) && booking.startsAt > now,
    };
  });
}

/** Lets go of holds that ran out and closes games that have been played. */
export async function tidyBookings(now = new Date()): Promise<void> {
  const lapsed = await prisma.booking.findMany({
    where: { status: 'HELD', holdExpiresAt: { lt: now } },
    include: { venue: { select: { name: true } }, payments: { where: { status: 'PENDING' } } },
  });
  for (const booking of lapsed) {
    const { count } = await prisma.booking.updateMany({
      where: { id: booking.id, status: 'HELD', holdExpiresAt: { lt: now } },
      data: { status: 'EXPIRED' },
    });
    // The person says they paid, and the turf did not answer in time. The
    // payment stays open, so the turf can still confirm it or send it back.
    if (count > 0 && booking.payments.length > 0) {
      await notify({
        accountId: booking.bookedByAccountId,
        type: 'GENERIC',
        title: 'Booking not confirmed',
        body: `${booking.venue.name} did not confirm ${showDateTime(booking.startsAt)} in time. If you paid, contact them about it.`,
        data: { bookingId: booking.id },
      });
    }
  }
  await prisma.booking.updateMany({
    where: { status: 'CONFIRMED', endsAt: { lt: now } },
    data: { status: 'COMPLETED' },
  });
}
