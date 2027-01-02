/** Demo sessions: booking one, and what the coach writes afterwards. */

import { z } from 'zod';
import { prisma } from '@/lib/db';
import { ApiError } from '@/lib/api/errors';
import { audit, type AuditContext } from '@/lib/audit';
import { showDateTime } from '@/lib/ist';
import { notify } from '@/lib/notify';
import { assertClubStaff, assertOwnsPlayerProfile, clubAccessOf } from '@/lib/auth/rbac';
import type { Actor } from '@/lib/auth/session';
import { parseClubConfig } from '../config/engine';
import { hasActiveConsent, playersConsentingTo } from '../consent/service';
import { refundLater } from '../money/payments';

export async function openDemoSlots(clubId: string) {
  const club = await prisma.club.findUnique({
    where: { id: clubId },
    select: { config: true, status: true },
  });
  if (!club || club.status !== 'PUBLISHED') throw ApiError.notFound('Club');
  const { demo } = parseClubConfig(club.config);
  if (!demo.enabled) return { demoEnabled: false, slots: [] };

  const slots = await prisma.demoSlot.findMany({
    where: {
      clubId,
      isActive: true,
      startsAt: {
        gte: new Date(Date.now() + demo.minNoticeHours * 3_600_000),
        lte: new Date(Date.now() + demo.bookingWindowDays * 86_400_000),
      },
    },
    orderBy: { startsAt: 'asc' },
    include: { centre: { select: { id: true, name: true, address: true, city: true } } },
  });
  return {
    demoEnabled: true,
    feePaise: demo.feePaise,
    requiredBeforeEnrollment: demo.requiredBeforeEnrollment,
    slots: slots
      .filter((slot) => slot.bookedCount < slot.capacity)
      .map((slot) => ({
        id: slot.id,
        startsAt: slot.startsAt,
        endsAt: slot.endsAt,
        placesLeft: slot.capacity - slot.bookedCount,
        centre: slot.centre,
      })),
  };
}

export const bookDemoSchema = z.object({
  clubId: z.string().min(1),
  playerProfileId: z.string().min(1),
  demoSlotId: z.string().min(1),
  intendedBatchId: z.string().min(1).optional(),
});

export async function bookDemo(
  actor: Actor,
  input: z.infer<typeof bookDemoSchema>,
  context?: AuditContext,
) {
  await assertOwnsPlayerProfile(actor, input.playerProfileId);
  // A demo booking already processes a child's data.
  if (!(await hasActiveConsent(input.playerProfileId))) throw ApiError.consentRequired();
  const open = (await openDemoSlots(input.clubId)).slots.some((slot) => slot.id === input.demoSlotId);
  if (!open) throw ApiError.conflict('That demo slot is no longer open. Pick another.');

  const club = await prisma.club.findUniqueOrThrow({ where: { id: input.clubId } });
  const { demo } = parseClubConfig(club.config);
  const booking = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "player_profiles" WHERE "id" = ${input.playerProfileId} FOR UPDATE`;
    const already = await tx.demoBooking.count({
      where: {
        playerProfileId: input.playerProfileId,
        clubId: input.clubId,
        status: { in: ['REQUESTED', 'CONFIRMED'] },
        scheduledAt: { gt: new Date() },
      },
    });
    if (already > 0) throw ApiError.conflict('This player already has a demo booked at this club.');

    // Atomic, because reading the count first would let two parents take the
    // last place.
    const claimed = await tx.$executeRaw`
      UPDATE "demo_slots"
         SET "bookedCount" = "bookedCount" + 1
       WHERE "id" = ${input.demoSlotId} AND "clubId" = ${input.clubId}
         AND "isActive" = true AND "bookedCount" < "capacity"
    `;
    if (claimed === 0) throw ApiError.conflict('That demo slot was just taken. Pick another.');
    const slot = await tx.demoSlot.findUniqueOrThrow({ where: { id: input.demoSlotId } });
    const intended = input.intendedBatchId
      ? await tx.batch.findFirst({ where: { id: input.intendedBatchId, clubId: input.clubId } })
      : null;
    return tx.demoBooking.create({
      data: {
        clubId: input.clubId,
        playerProfileId: input.playerProfileId,
        accountId: actor.accountId,
        demoSlotId: input.demoSlotId,
        intendedBatchId: intended?.id,
        scheduledAt: slot.startsAt,
        feePaise: demo.feePaise,
        status: 'CONFIRMED',
      },
      include: { playerProfile: { select: { fullName: true } } },
    });
  });

  const when = showDateTime(booking.scheduledAt);
  await notify([
    {
      accountId: actor.accountId,
      playerProfileId: input.playerProfileId,
      type: 'DEMO_CONFIRMED',
      title: 'Demo booked',
      body: `${booking.playerProfile.fullName} has a demo at ${club.name}, ${when}.`,
      data: { demoBookingId: booking.id, clubId: club.id, playerId: input.playerProfileId },
    },
    {
      accountId: club.ownerAccountId,
      playerProfileId: input.playerProfileId,
      type: 'GENERIC',
      title: 'New demo booking',
      body: `${booking.playerProfile.fullName}, ${when}.`,
      data: { clubId: club.id },
    },
  ]);
  await audit({
    action: 'demo.booked',
    entityType: 'DemoBooking',
    entityId: booking.id,
    actorAccountId: actor.accountId,
    context,
  });
  return booking;
}

export async function cancelDemo(actor: Actor, demoId: string, context?: AuditContext): Promise<void> {
  const demo = await prisma.demoBooking.findUnique({
    where: { id: demoId },
    include: { club: true, playerProfile: { select: { fullName: true } } },
  });
  if (!demo) throw ApiError.notFound('Demo booking');
  const family = demo.accountId === actor.accountId;
  if (!family) {
    if (clubAccessOf(actor, demo.clubId) !== 'OWNER') {
      throw ApiError.forbidden('That demo belongs to another account.');
    }
  }
  await prisma.$transaction(async (tx) => {
    const { count } = await tx.demoBooking.updateMany({
      where: { id: demoId, status: { in: ['REQUESTED', 'CONFIRMED'] }, feedbackRecordedAt: null },
      data: { status: 'CANCELLED' },
    });
    if (count === 0) throw ApiError.conflict('That demo can no longer be cancelled.');
    if (demo.demoSlotId) {
      await tx.demoSlot.updateMany({
        where: { id: demo.demoSlotId, bookedCount: { gt: 0 } },
        data: { bookedCount: { decrement: 1 } },
      });
    }
    const paid = await tx.payment.findFirst({ where: { demoBookingId: demoId, status: 'SUCCEEDED' } });
    if (paid) await refundLater(tx, paid, 'Demo cancelled');
  });
  const data = { clubId: demo.clubId, playerId: demo.playerProfileId };
  await notify({
    accountId: family ? demo.club.ownerAccountId : demo.accountId,
    playerProfileId: demo.playerProfileId,
    type: 'DEMO_UPDATED',
    title: 'Demo cancelled',
    body: `${demo.playerProfile.fullName}, ${showDateTime(demo.scheduledAt)}${family ? '' : ` at ${demo.club.name}. You can book another time`}.`,
    data,
  });
  await audit({
    action: 'demo.cancelled',
    entityType: 'DemoBooking',
    entityId: demoId,
    actorAccountId: actor.accountId,
    context,
  });
}

/** The family has read the feedback and goes on to joining. */
export async function acknowledgeDemo(actor: Actor, demoId: string): Promise<void> {
  const { count } = await prisma.demoBooking.updateMany({
    where: { id: demoId, accountId: actor.accountId, feedbackRecordedAt: { not: null } },
    data: { reviewedAt: new Date() },
  });
  if (count === 0) throw ApiError.forbidden('That demo belongs to another account.');
}

export const demoFeedbackSchema = z.object({
  coachFeedback: z.string().trim().max(4000).default(''),
  skillRatings: z.record(z.string(), z.number().int().min(1).max(5)).optional(),
  recommendedBatchId: z.string().min(1).optional(),
  recommendedPackageId: z.string().min(1).optional(),
  status: z.enum(['COMPLETED', 'NO_SHOW']).default('COMPLETED'),
});

export async function recordDemoFeedback(
  actor: Actor,
  demoId: string,
  input: z.infer<typeof demoFeedbackSchema>,
  context?: AuditContext,
) {
  const demo = await prisma.demoBooking.findUnique({
    where: { id: demoId },
    include: { playerProfile: { select: { fullName: true } }, club: { select: { name: true } } },
  });
  if (!demo) throw ApiError.notFound('Demo booking');
  assertClubStaff(actor, demo.clubId);
  if (demo.status === 'CANCELLED') throw ApiError.conflict('That demo was cancelled.');
  const came = input.status === 'COMPLETED';
  if (came && !input.coachFeedback) throw ApiError.badRequest('Write a few words for the family.');

  const [batch, pkg] = await Promise.all([
    input.recommendedBatchId &&
      prisma.batch.findFirst({
        where: { id: input.recommendedBatchId, clubId: demo.clubId, isActive: true },
      }),
    input.recommendedPackageId &&
      prisma.package.findFirst({
        where: { id: input.recommendedPackageId, clubId: demo.clubId, isActive: true },
      }),
  ]);
  if (batch === null) throw ApiError.badRequest('That batch is not one of this club’s.');
  if (pkg === null) throw ApiError.badRequest('That package is not one of this club’s.');
  if (batch && pkg && pkg.batchId && pkg.batchId !== batch.id) {
    throw ApiError.badRequest('That package is for a different batch.');
  }

  // Skill ratings are a purpose of their own, which a parent may turn down.
  const mayRate = (await playersConsentingTo('COACH_ASSESSMENTS', [demo.playerProfileId])).size > 0;
  const updated = await prisma.demoBooking.update({
    where: { id: demoId },
    data: {
      status: input.status,
      coachFeedback: input.coachFeedback || null,
      skillRatings: mayRate && came ? input.skillRatings : undefined,
      recommendedBatchId: came ? input.recommendedBatchId : null,
      recommendedPackageId: came ? input.recommendedPackageId : null,
      coachId: actor.coachIdByClub[demo.clubId],
      feedbackRecordedAt: new Date(),
      reviewedAt: null,
    },
  });
  await notify({
    accountId: demo.accountId,
    playerProfileId: demo.playerProfileId,
    type: 'DEMO_UPDATED',
    title: came ? 'How the demo went' : 'We missed you',
    body: came
      ? `${demo.club.name} has written about ${demo.playerProfile.fullName}'s demo.`
      : `${demo.playerProfile.fullName} did not make it to the demo at ${demo.club.name}. You can book another.`,
    data: { demoBookingId: demo.id, clubId: demo.clubId, playerId: demo.playerProfileId },
  });
  await audit({
    action: 'demo.feedback',
    entityType: 'DemoBooking',
    entityId: demoId,
    actorAccountId: actor.accountId,
    metadata: { status: input.status },
    context,
  });
  return updated;
}

/** Demos at the clubs somebody works at, for the coach and the owner. */
export async function staffDemos(actor: Actor, clubId?: string) {
  const clubIds = [...new Set([...actor.ownedClubIds, ...actor.coachedClubIds])];
  const where = clubId ? [clubId] : clubIds;
  for (const id of where) assertClubStaff(actor, id);
  const demos = await prisma.demoBooking.findMany({
    where: {
      clubId: { in: where },
      status: { not: 'CANCELLED' },
      scheduledAt: { gt: new Date(Date.now() - 30 * 86_400_000) },
    },
    orderBy: { scheduledAt: 'asc' },
    include: {
      club: { select: { id: true, name: true } },
      demoSlot: { select: { centre: { select: { name: true } } } },
      intendedBatch: { select: { name: true } },
      account: { select: { name: true, phone: true } },
      playerProfile: {
        select: { id: true, fullName: true, dateOfBirth: true, positions: true, medicalNotes: true },
      },
      payments: { where: { status: 'SUCCEEDED' }, select: { id: true } },
    },
  });
  const medical = await playersConsentingTo(
    'MEDICAL_EMERGENCY',
    demos.map((demo) => demo.playerProfileId),
  );
  return demos.map((demo) => ({
    id: demo.id,
    status: demo.status,
    scheduledAt: demo.scheduledAt,
    club: demo.club,
    centreName: demo.demoSlot?.centre.name ?? null,
    intendedBatchName: demo.intendedBatch?.name ?? null,
    player: {
      id: demo.playerProfile.id,
      fullName: demo.playerProfile.fullName,
      dateOfBirth: demo.playerProfile.dateOfBirth,
      positions: demo.playerProfile.positions,
      medicalNotes: medical.has(demo.playerProfileId) ? demo.playerProfile.medicalNotes : null,
    },
    parentName: demo.account.name,
    parentPhone: demo.account.phone,
    feePaise: demo.feePaise,
    feePaid: demo.payments.length > 0,
    feedback: demo.coachFeedback,
    feedbackRecorded: demo.feedbackRecordedAt !== null,
    recommendedBatchId: demo.recommendedBatchId,
    recommendedPackageId: demo.recommendedPackageId,
  }));
}

export async function sendDemoReminders(now = new Date()): Promise<void> {
  const demos = await prisma.demoBooking.findMany({
    where: {
      status: 'CONFIRMED',
      remindedAt: null,
      scheduledAt: { gt: now, lt: new Date(now.getTime() + 24 * 3_600_000) },
    },
    include: { playerProfile: { select: { fullName: true } }, club: { select: { name: true } } },
  });
  for (const demo of demos) {
    await prisma.demoBooking.update({ where: { id: demo.id }, data: { remindedAt: now } });
    await notify({
      accountId: demo.accountId,
      playerProfileId: demo.playerProfileId,
      type: 'SESSION_REMINDER',
      title: 'Demo coming up',
      body: `${demo.playerProfile.fullName} at ${demo.club.name}, ${showDateTime(demo.scheduledAt)}.`,
      data: { demoBookingId: demo.id, clubId: demo.clubId },
    });
  }
}
