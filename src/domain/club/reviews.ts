import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { ApiError } from '@/lib/api/errors';
import type { Actor } from '@/lib/auth/session';

export const reviewSchema = z.object({
  rating: z.number().int().min(1).max(5),
  comment: z
    .string()
    .trim()
    .max(1000)
    .nullish()
    .transform((text) => text || null),
});
type Target = { clubId: string } | { venueId: string };

/** Only people who have been there can review, one review each. */
async function hasBeenThere(accountId: string, target: Target): Promise<boolean> {
  if ('venueId' in target) {
    const played = await prisma.booking.count({
      where: {
        ...target,
        bookedByAccountId: accountId,
        status: { in: ['CONFIRMED', 'COMPLETED'] },
        endsAt: { lt: new Date() },
      },
    });
    return played > 0;
  }
  const player = { playerProfile: { accountId } };
  const [member, demo] = await Promise.all([
    prisma.membership.count({
      where: { ...player, startDate: { not: null }, batch: { clubId: target.clubId } },
    }),
    prisma.demoBooking.count({ where: { accountId, clubId: target.clubId, status: 'COMPLETED' } }),
  ]);
  return member + demo > 0;
}

export async function saveReview(actor: Actor, target: Target, input: z.infer<typeof reviewSchema>) {
  const mine = 'clubId' in target ? actor.ownedClubIds.includes(target.clubId) : actor.venueIds.includes(target.venueId);
  if (mine) throw ApiError.forbidden('You cannot review your own place.');
  if (!(await hasBeenThere(actor.accountId, target))) {
    throw ApiError.forbidden('You can write a review once you have been there.');
  }
  const where: Prisma.ReviewWhereUniqueInput =
    'clubId' in target
      ? { accountId_clubId: { accountId: actor.accountId, clubId: target.clubId } }
      : { accountId_venueId: { accountId: actor.accountId, venueId: target.venueId } };
  return prisma.$transaction(async (tx) => {
    const review = await tx.review.upsert({
      where,
      create: { ...input, ...target, accountId: actor.accountId },
      update: input,
    });
    const { _avg, _count } = await tx.review.aggregate({
      where: target,
      _avg: { rating: true },
      _count: true,
    });
    const data = { ratingAverage: Number((_avg.rating ?? 0).toFixed(1)), ratingCount: _count };
    if ('clubId' in target) await tx.club.update({ where: { id: target.clubId }, data });
    else await tx.venue.update({ where: { id: target.venueId }, data });
    return { rating: review.rating, comment: review.comment };
  });
}

export async function clubReviews(clubId: string, accountId?: string) {
  const reviews = await prisma.review.findMany({
    where: { clubId, club: { status: 'PUBLISHED' } },
    orderBy: { updatedAt: 'desc' },
    take: 50,
    include: { account: { select: { id: true, name: true } } },
  });
  return {
    canReview: accountId ? await hasBeenThere(accountId, { clubId }) : false,
    reviews: reviews.map((review) => ({
      id: review.id,
      rating: review.rating,
      comment: review.comment,
      // First name only: these are open to everyone.
      authorName: review.account.name.split(' ')[0]!,
      mine: review.account.id === accountId,
      createdAt: review.updatedAt,
    })),
  };
}
