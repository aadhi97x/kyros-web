/**
 * Training sessions: made from each batch's weekly timetable, then moved,
 * cancelled or added to one by one.
 *
 * All times are Indian time. Where a centre shares its ground with a turf on
 * Kyros, both sides take the same lock, so a session and an outside booking can
 * never hold the same hour.
 */

import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { ApiError } from '@/lib/api/errors';
import { audit, type AuditContext } from '@/lib/audit';
import { addDays, istDay, istTime, showDateTime, weekday } from '@/lib/ist';
import { notify } from '@/lib/notify';
import { assertCanManageSession, assertClubOwner } from '@/lib/auth/rbac';
import type { Actor } from '@/lib/auth/session';
import { activeBookings } from '../venue/calendar';
import { parseClubConfigSafe } from '../config/engine';

type Tx = Prisma.TransactionClient;

/** How far ahead sessions exist. Longer than a turf can be booked ahead. */
export const HORIZON_DAYS = 35;

/** Takes the ground's lock and says whether an outside booking is in the way. */
async function groundIsTaken(tx: Tx, venueId: string | null, startsAt: Date, endsAt: Date) {
  if (!venueId) return false;
  await tx.$queryRaw`SELECT "id" FROM "venues" WHERE "id" = ${venueId} FOR UPDATE`;
  return (
    (await tx.booking.count({
      where: { venueId, startsAt: { lt: endsAt }, endsAt: { gt: startsAt }, ...activeBookings() },
    })) > 0
  );
}

/**
 * Makes the coming sessions of a batch match its timetable. Sessions that were
 * moved, cancelled, or that somebody is booked into are left alone.
 */
export async function planSessions(batchId: string): Promise<{ created: number; clashes: Date[] }> {
  const batch = await prisma.batch.findUnique({
    where: { id: batchId },
    include: { schedule: true, centre: { select: { id: true, venueId: true } } },
  });
  if (!batch) throw ApiError.notFound('Batch');

  const now = new Date();
  const today = istDay(now);
  const wanted = new Map<number, { startsAt: Date; endsAt: Date }>();
  if (batch.isActive) {
    for (let offset = 0; offset < HORIZON_DAYS; offset += 1) {
      const day = addDays(today, offset);
      for (const slot of batch.schedule.filter((row) => row.dayOfWeek === weekday(day))) {
        const startsAt = istTime(day, slot.startMinute);
        if (startsAt > now) wanted.set(startsAt.getTime(), { startsAt, endsAt: istTime(day, slot.endMinute) });
      }
    }
  }

  const clashes: Date[] = [];
  const created = await prisma.$transaction(
    async (tx) => {
      const existing = await tx.session.findMany({
        where: { batchId, slotStart: { gt: now } },
        include: { _count: { select: { trials: true, bookings: true, attendances: true } } },
      });
      const stale = existing.filter(
        (session) =>
          session.status === 'SCHEDULED' &&
          session.slotStart!.getTime() === session.startsAt.getTime() &&
          !wanted.has(session.startsAt.getTime()) &&
          session._count.trials + session._count.bookings + session._count.attendances === 0,
      );
      await tx.session.deleteMany({ where: { id: { in: stale.map(({ id }) => id) } } });

      // The same time as before, but perhaps a new end, coach or centre.
      for (const session of existing) {
        const slot = wanted.get(session.slotStart!.getTime());
        if (!slot) continue;
        wanted.delete(session.slotStart!.getTime());
        const untouched =
          session.status === 'SCHEDULED' && session.slotStart!.getTime() === session.startsAt.getTime();
        const changed =
          session.endsAt.getTime() !== slot.endsAt.getTime() || session.centreId !== batch.centreId;
        if (untouched && changed) {
          await tx.session.update({
            where: { id: session.id },
            data: { endsAt: slot.endsAt, centreId: batch.centreId },
          });
        }
      }

      const rows: Prisma.SessionCreateManyInput[] = [];
      for (const { startsAt, endsAt } of wanted.values()) {
        if (await groundIsTaken(tx, batch.centre.venueId, startsAt, endsAt)) {
          clashes.push(startsAt);
          continue;
        }
        rows.push({ batchId, centreId: batch.centreId, startsAt, endsAt, slotStart: startsAt });
      }
      return (await tx.session.createMany({ data: rows, skipDuplicates: true })).count;
    },
    { timeout: 20_000 },
  );
  return { created, clashes };
}

/** Keeps every running batch planned ahead. Called every day. */
export async function planAllSessions(): Promise<number> {
  const batches = await prisma.batch.findMany({
    where: { isActive: true, club: { status: { in: ['PUBLISHED', 'DRAFT'] } } },
    select: { id: true },
  });
  let created = 0;
  for (const { id } of batches) created += (await planSessions(id)).created;
  return created;
}

/** Families with somebody at a session, each with the player it concerns. */
async function familiesOf(sessionId: string) {
  const session = await prisma.session.findUniqueOrThrow({
    where: { id: sessionId },
    include: {
      batch: {
        include: {
          memberships: { where: { status: 'ACTIVE' }, select: playerSelect },
        },
      },
      bookings: { where: { status: 'BOOKED' }, select: playerSelect },
      trials: { where: { status: 'BOOKED' }, select: playerSelect },
    },
  });
  const members = session.batch.mode === 'ACADEMY' ? session.batch.memberships : session.bookings;
  return [...members, ...session.trials].map(({ playerProfile }) => playerProfile);
}
const playerSelect = {
  playerProfile: { select: { id: true, accountId: true, fullName: true } },
} as const;

const clock = z.coerce.date();

export const sessionChangeSchema = z
  .object({
    startsAt: clock.optional(),
    endsAt: clock.optional(),
    centreId: z.string().min(1).optional(),
    coachId: z.string().min(1).nullable().optional(),
    syllabusModule: z.string().trim().max(120).nullable().optional(),
    notes: z.string().trim().max(2000).nullable().optional(),
  })
  .refine(({ startsAt, endsAt }) => !startsAt === !endsAt, 'Give both the start and the end.')
  .refine(({ startsAt, endsAt }) => !startsAt || startsAt < endsAt!, 'The end must be after the start.');

/** Coaches write the notes and the topic; the owner also moves sessions. */
export async function updateSession(
  actor: Actor,
  sessionId: string,
  change: z.infer<typeof sessionChangeSchema>,
  context?: AuditContext,
) {
  const { clubId } = await assertCanManageSession(actor, sessionId);
  const { startsAt, endsAt, centreId, coachId, ...written } = change;
  const moves = startsAt !== undefined || centreId !== undefined || coachId !== undefined;
  if (moves) assertClubOwner(actor, clubId);

  const before = await prisma.session.findUniqueOrThrow({
    where: { id: sessionId },
    include: { batch: { select: { name: true } } },
  });
  if (moves && before.status !== 'SCHEDULED') {
    throw ApiError.conflict('Only a session that is still to come can be moved.');
  }
  if (startsAt && startsAt < new Date()) throw ApiError.badRequest('Choose a time in the future.');
  const centre = await prisma.centre.findFirst({
    where: { id: centreId ?? before.centreId, clubId },
    select: { id: true, name: true, venueId: true },
  });
  if (!centre) throw ApiError.badRequest('Choose one of this club’s centres.');
  if (coachId && !(await prisma.coach.count({ where: { id: coachId, clubId, isActive: true } }))) {
    throw ApiError.badRequest('Choose one of this club’s coaches.');
  }

  const session = await prisma.$transaction(async (tx) => {
    const from = startsAt ?? before.startsAt;
    const to = endsAt ?? before.endsAt;
    const placeChanges = startsAt !== undefined || centre.id !== before.centreId;
    if (placeChanges && (await groundIsTaken(tx, centre.venueId, from, to))) {
      throw new ApiError('SLOT_UNAVAILABLE', 'The ground is booked at that time.');
    }
    return tx.session.update({
      where: { id: sessionId },
      data: {
        startsAt: from,
        endsAt: to,
        centreId: centre.id,
        ...(coachId === undefined ? {} : { coachId }),
        ...(startsAt ? { remindedAt: null } : {}),
        ...written,
      },
    });
  });

  const timeMoved = session.startsAt.getTime() !== before.startsAt.getTime();
  if (timeMoved || session.centreId !== before.centreId) {
    await notify(
      (await familiesOf(sessionId)).map((player) => ({
        accountId: player.accountId,
        playerProfileId: player.id,
        type: 'GENERIC',
        title: 'Training has moved',
        body: `${before.batch.name}, ${showDateTime(before.startsAt)}, is now ${showDateTime(session.startsAt)} at ${centre.name}.`,
        data: { sessionId },
      })),
    );
    await audit({
      action: 'session.changed',
      entityType: 'Session',
      entityId: sessionId,
      actorAccountId: actor.accountId,
      metadata: { from: before.startsAt, to: session.startsAt, centreId: session.centreId },
      context,
    });
  }
  return session;
}

/** Calls a session off, tells the families and returns credits. */
export async function cancelSession(
  actor: Actor,
  sessionId: string,
  reason: string,
  context?: AuditContext,
): Promise<void> {
  await assertCanManageSession(actor, sessionId);
  const session = await prisma.session.findUniqueOrThrow({
    where: { id: sessionId },
    include: { batch: { select: { name: true } } },
  });
  const families = await familiesOf(sessionId);
  await prisma.$transaction(async (tx) => {
    const { count } = await tx.session.updateMany({
      where: { id: sessionId, status: 'SCHEDULED' },
      data: { status: 'CANCELLED', cancelReason: reason },
    });
    if (count === 0) throw ApiError.conflict('Only a session that is still to come can be cancelled.');
    const booked = await tx.sessionBooking.findMany({ where: { sessionId, status: 'BOOKED' } });
    for (const { id, membershipId } of booked) {
      await tx.sessionBooking.update({
        where: { id },
        data: { status: 'CANCELLED', cancelledAt: new Date() },
      });
      await tx.membership.update({
        where: { id: membershipId },
        data: { creditsRemaining: { increment: 1 } },
      });
    }
    await tx.trialClass.updateMany({
      where: { sessionId, status: 'BOOKED' },
      data: { status: 'CANCELLED' },
    });
  });
  await notify(
    families.map((player) => ({
      accountId: player.accountId,
      playerProfileId: player.id,
      type: 'GENERIC',
      title: 'Training cancelled',
      body: `${session.batch.name}, ${showDateTime(session.startsAt)}, is off. ${reason}`.trim(),
      data: { sessionId },
    })),
  );
  await audit({
    action: 'session.cancelled',
    entityType: 'Session',
    entityId: sessionId,
    actorAccountId: actor.accountId,
    metadata: { reason },
    context,
  });
}

/** A session outside the weekly timetable, such as a match or a make-up. */
export async function addSession(
  actor: Actor,
  input: { batchId: string; centreId?: string; startsAt: Date; endsAt: Date; syllabusModule?: string },
  context?: AuditContext,
) {
  const batch = await prisma.batch.findUnique({
    where: { id: input.batchId },
    select: { clubId: true, name: true, centreId: true },
  });
  if (!batch) throw ApiError.notFound('Batch');
  assertClubOwner(actor, batch.clubId);
  if (input.startsAt < new Date()) throw ApiError.badRequest('Choose a time in the future.');
  if (input.endsAt <= input.startsAt) throw ApiError.badRequest('The end must be after the start.');
  const centre = await prisma.centre.findFirst({
    where: { id: input.centreId ?? batch.centreId, clubId: batch.clubId },
  });
  if (!centre) throw ApiError.badRequest('Choose one of this club’s centres.');

  const session = await prisma.$transaction(async (tx) => {
    if (await groundIsTaken(tx, centre.venueId, input.startsAt, input.endsAt)) {
      throw new ApiError('SLOT_UNAVAILABLE', 'The ground is booked at that time.');
    }
    return tx.session.create({
      data: {
        batchId: input.batchId,
        centreId: centre.id,
        startsAt: input.startsAt,
        endsAt: input.endsAt,
        syllabusModule: input.syllabusModule,
      },
    });
  });
  await notify(
    (await familiesOf(session.id)).map((player) => ({
      accountId: player.accountId,
      playerProfileId: player.id,
      type: 'GENERIC',
      title: 'Extra session',
      body: `${batch.name} also meets ${showDateTime(session.startsAt)} at ${centre.name}.`,
      data: { sessionId: session.id },
    })),
  );
  await audit({
    action: 'session.created',
    entityType: 'Session',
    entityId: session.id,
    actorAccountId: actor.accountId,
    metadata: { batchId: input.batchId, startsAt: session.startsAt },
    context,
  });
  return session;
}

/**
 * Everybody expected at each of these sessions: members of a batch that trains
 * together, players who booked a single session, and trial players.
 */
export async function rostersOf(sessionIds: string[]) {
  const sessions = await prisma.session.findMany({
    where: { id: { in: sessionIds } },
    select: {
      id: true,
      startsAt: true,
      batch: {
        select: {
          mode: true,
          memberships: {
            where: { status: { in: ['ACTIVE', 'PAUSED'] } },
            select: { playerProfileId: true, status: true, startDate: true },
          },
        },
      },
      bookings: {
        where: { status: { not: 'CANCELLED' } },
        select: { playerProfileId: true },
      },
      trials: { where: { status: { not: 'CANCELLED' } }, select: { playerProfileId: true } },
    },
  });
  return new Map(
    sessions.map((session) => {
      const people = new Map<
        string,
        { playerProfileId: string; kind: 'MEMBER' | 'TRIAL'; paused: boolean; expected: boolean }
      >();
      for (const { playerProfileId } of session.trials) {
        people.set(playerProfileId, { playerProfileId, kind: 'TRIAL', paused: false, expected: true });
      }
      const booked = new Set(session.bookings.map((row) => row.playerProfileId));
      for (const { playerProfileId, status } of session.batch.memberships) {
        const paused = status === 'PAUSED';
        people.set(playerProfileId, {
          playerProfileId,
          kind: 'MEMBER',
          paused,
          expected: !paused && (session.batch.mode === 'ACADEMY' || booked.has(playerProfileId)),
        });
      }
      return [session.id, [...people.values()]] as const;
    }),
  );
}

/** Sessions an account's players are or can be part of, soonest first. */
export async function familySchedule(accountId: string, days = 14) {
  const now = new Date();
  const memberships = await prisma.membership.findMany({
    where: {
      playerProfile: { accountId, status: 'ACTIVE' },
      status: { in: ['ACTIVE', 'PAUSED'] },
    },
    select: {
      id: true,
      batchId: true,
      playerProfileId: true,
      creditsRemaining: true,
      status: true,
      pauses: { where: { resumedAt: null }, select: { startDate: true, endDate: true } },
      cancellationEffectiveAt: true,
      playerProfile: { select: { id: true, fullName: true } },
    },
  });
  const trials = await prisma.trialClass.findMany({
    where: { playerProfile: { accountId }, status: 'BOOKED', session: { endsAt: { gt: now } } },
    select: { sessionId: true, playerProfile: { select: { id: true, fullName: true } } },
  });
  const sessions = await prisma.session.findMany({
    where: {
      endsAt: { gt: now },
      startsAt: { lt: new Date(now.getTime() + days * 86_400_000) },
      OR: [
        { batchId: { in: memberships.map(({ batchId }) => batchId) } },
        { id: { in: trials.map(({ sessionId }) => sessionId) } },
      ],
    },
    orderBy: { startsAt: 'asc' },
    include: {
      batch: {
        select: {
          id: true,
          name: true,
          mode: true,
          capacity: true,
          coach: { select: { name: true } },
          club: { select: { id: true, name: true } },
        },
      },
      centre: { select: { id: true, name: true, address: true, latitude: true, longitude: true } },
      coach: { select: { name: true } },
      bookings: { where: { status: 'BOOKED' }, select: { playerProfileId: true } },
    },
  });

  return sessions.flatMap((session) => {
    const shared = {
      sessionId: session.id,
      startsAt: session.startsAt,
      endsAt: session.endsAt,
      cancelled: session.status === 'CANCELLED',
      cancelReason: session.cancelReason,
      topic: session.syllabusModule,
      batch: { id: session.batch.id, name: session.batch.name },
      club: session.batch.club,
      centre: session.centre,
      coachName: session.coach?.name ?? session.batch.coach?.name ?? null,
    };
    const rows = trials
      .filter((trial) => trial.sessionId === session.id)
      .map((trial) => ({
        ...shared,
        player: trial.playerProfile,
        membershipId: null as string | null,
        attendance: 'TRIAL' as 'GOING' | 'AWAY' | 'BOOKED' | 'CAN_BOOK' | 'FULL' | 'NO_CREDITS' | 'TRIAL',
      }));
    for (const member of memberships.filter(({ batchId }) => batchId === session.batch.id)) {
      if (rows.some((row) => row.player.id === member.playerProfileId)) continue;
      if (member.cancellationEffectiveAt && member.cancellationEffectiveAt < session.startsAt) continue;
      const away =
        member.status === 'PAUSED'
          ? !member.pauses.some((pause) => pause.endDate <= session.startsAt)
          : member.pauses.some(
              (pause) => pause.startDate <= session.startsAt && pause.endDate > session.startsAt,
            );
      const booked = session.bookings.some((row) => row.playerProfileId === member.playerProfileId);
      rows.push({
        ...shared,
        player: member.playerProfile,
        membershipId: member.id,
        attendance: away
          ? 'AWAY'
          : session.batch.mode === 'ACADEMY'
            ? 'GOING'
            : booked
              ? 'BOOKED'
              : session.bookings.length >= session.batch.capacity
                ? 'FULL'
                : (member.creditsRemaining ?? 0) > 0
                  ? 'CAN_BOOK'
                  : 'NO_CREDITS',
      });
    }
    return rows;
  });
}

/** Tells families about sessions that are coming up, once for each session. */
export async function sendSessionReminders(now = new Date()): Promise<number> {
  const sessions = await prisma.session.findMany({
    where: {
      status: 'SCHEDULED',
      remindedAt: null,
      startsAt: { gt: now, lt: new Date(now.getTime() + 72 * 3_600_000) },
    },
    include: {
      batch: { select: { name: true, club: { select: { config: true } } } },
      centre: { select: { name: true } },
    },
  });
  let sent = 0;
  for (const session of sessions) {
    const { notificationDefaults } = parseClubConfigSafe(session.batch.club.config).config.communication;
    if (!notificationDefaults.sessionReminders) continue;
    const opens = session.startsAt.getTime() - notificationDefaults.sessionReminderHoursBefore * 3_600_000;
    if (now.getTime() < opens) continue;
    const { count } = await prisma.session.updateMany({
      where: { id: session.id, remindedAt: null },
      data: { remindedAt: now },
    });
    if (count === 0) continue;
    const families = await familiesOf(session.id);
    sent += families.length;
    await notify(
      families.map((player) => ({
        accountId: player.accountId,
        playerProfileId: player.id,
        type: 'SESSION_REMINDER',
        title: `Training for ${player.fullName}`,
        body: `${session.batch.name}, ${showDateTime(session.startsAt)} at ${session.centre.name}.`,
        data: { sessionId: session.id },
      })),
    );
  }
  return sent;
}
