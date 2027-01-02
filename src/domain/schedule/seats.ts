/** Places at single sessions, paid for with credits from a pack. */

import { prisma } from '@/lib/db';
import { ApiError } from '@/lib/api/errors';
import { assertOwnsPlayerProfile } from '@/lib/auth/rbac';
import type { Actor } from '@/lib/auth/session';

/** Cancelling later than this does not return the credit. */
export const FREE_CANCEL_HOURS = 4;

export async function bookSeat(
  actor: Actor,
  { sessionId, playerProfileId }: { sessionId: string; playerProfileId: string },
): Promise<{ creditsRemaining: number }> {
  await assertOwnsPlayerProfile(actor, playerProfileId);
  return prisma.$transaction(async (tx) => {
    // Everyone who wants this session queues here, so the count below holds.
    await tx.$queryRaw`SELECT "id" FROM "sessions" WHERE "id" = ${sessionId} FOR UPDATE`;
    const session = await tx.session.findUnique({
      where: { id: sessionId },
      include: {
        batch: { select: { id: true, mode: true, capacity: true } },
        bookings: { where: { status: 'BOOKED' }, select: { playerProfileId: true } },
      },
    });
    if (!session) throw ApiError.notFound('Session');
    if (session.batch.mode !== 'CREDITS') {
      throw ApiError.badRequest('Members of this batch do not need to book.');
    }
    if (session.status !== 'SCHEDULED' || session.startsAt <= new Date()) {
      throw ApiError.conflict('That session is no longer open.');
    }
    if (session.bookings.some((row) => row.playerProfileId === playerProfileId)) {
      throw ApiError.conflict('This player already has a place.');
    }
    if (session.bookings.length >= session.batch.capacity) {
      throw new ApiError('SLOT_UNAVAILABLE', 'That session is full.');
    }

    const membership = await tx.membership.findFirst({
      where: { playerProfileId, batchId: session.batch.id, status: 'ACTIVE' },
      select: { id: true },
    });
    if (!membership) throw ApiError.conflict('This player needs an active pack for this batch.');
    const { count } = await tx.membership.updateMany({
      where: { id: membership.id, creditsRemaining: { gt: 0 } },
      data: { creditsRemaining: { decrement: 1 } },
    });
    if (count === 0) throw ApiError.policyViolation('No sessions are left in the pack. Buy more first.');

    const key = { sessionId_playerProfileId: { sessionId, playerProfileId } };
    await tx.sessionBooking.upsert({
      where: key,
      create: { sessionId, playerProfileId, membershipId: membership.id },
      update: { status: 'BOOKED', cancelledAt: null, walkIn: false, membershipId: membership.id },
    });
    const { creditsRemaining } = await tx.membership.findUniqueOrThrow({
      where: { id: membership.id },
      select: { creditsRemaining: true },
    });
    return { creditsRemaining: creditsRemaining ?? 0 };
  });
}

export async function releaseSeat(
  actor: Actor,
  { sessionId, playerProfileId }: { sessionId: string; playerProfileId: string },
): Promise<{ creditReturned: boolean }> {
  await assertOwnsPlayerProfile(actor, playerProfileId);
  return prisma.$transaction(async (tx) => {
    const booking = await tx.sessionBooking.findUnique({
      where: { sessionId_playerProfileId: { sessionId, playerProfileId } },
      include: { session: { select: { startsAt: true } } },
    });
    if (!booking) throw ApiError.notFound('Booking');
    if (booking.session.startsAt <= new Date()) {
      throw ApiError.conflict('That session has already started.');
    }
    const { count } = await tx.sessionBooking.updateMany({
      where: { id: booking.id, status: 'BOOKED' },
      data: { status: 'CANCELLED', cancelledAt: new Date() },
    });
    if (count === 0) throw ApiError.conflict('That place is already cancelled.');
    const inTime = booking.session.startsAt.getTime() - Date.now() >= FREE_CANCEL_HOURS * 3_600_000;
    if (inTime) {
      await tx.membership.update({
        where: { id: booking.membershipId },
        data: { creditsRemaining: { increment: 1 } },
      });
    }
    return { creditReturned: inTime };
  });
}
