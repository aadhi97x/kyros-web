/**
 * Places in a batch, and turning a paid-for membership into an active one.
 *
 * `Batch.activeCount` counts places taken, paid for or not. Every function here
 * runs inside the caller's transaction so the counter and the membership change
 * together.
 */

import type { Prisma } from '@prisma/client';
import { ApiError } from '@/lib/api/errors';
import { addMonths } from '@/lib/ist';

type Tx = Prisma.TransactionClient;

/** Statuses that hold a place. */
export const HOLDING = ['ACTIVE', 'PAUSED', 'PENDING_PAYMENT', 'PENDING_APPROVAL'] as const;

/** How long somebody told about a free place has to take it. */
export const PROMOTION_HOURS = 48;

/** Places kept for people from the waitlist who were just told about them. */
export const promotedSince = () => new Date(Date.now() - PROMOTION_HOURS * 3_600_000);

/**
 * Take a place, or throw when the batch is full.
 *
 * One conditional UPDATE, because reading the count first and then writing lets
 * two people both take the last place. Batches that sell single sessions have
 * their limit per session instead, so joining is never refused.
 */
export async function claimBatchPlace(tx: Tx, batchId: string, playerProfileId: string): Promise<void> {
  const claimed = await tx.$executeRaw`
    UPDATE "batches" b
       SET "activeCount" = b."activeCount" + 1
     WHERE b."id" = ${batchId}
       AND (b."mode" = 'CREDITS' OR b."activeCount" + (
             SELECT COUNT(*) FROM "waitlist_entries" w
              WHERE w."batchId" = b."id" AND w."removedAt" IS NULL
                AND w."promotedAt" > ${promotedSince()}
                AND w."playerProfileId" <> ${playerProfileId}
           ) < b."capacity")
  `;
  if (claimed === 0) {
    throw new ApiError('BATCH_AT_CAPACITY', 'That batch has just filled up.');
  }
}

/**
 * Give a place back. Never below zero: a cancellation racing a clean-up must
 * not make room that is not there.
 */
export async function releaseBatchPlace(tx: Pick<Tx, '$executeRaw'>, batchId: string): Promise<void> {
  await tx.$executeRaw`
    UPDATE "batches"
       SET "activeCount" = GREATEST("activeCount" - 1, 0)
     WHERE "id" = ${batchId}
  `;
}

/** The stretch one fee covers. Packs of sessions do not run out with time. */
export function periodFrom(
  start: Date,
  pkg: { billingType: string; termMonths: number | null },
): { currentPeriodStart: Date; currentPeriodEnd: Date | null } {
  const months =
    pkg.billingType === 'MONTHLY' ? 1 : pkg.billingType === 'TERM' ? (pkg.termMonths ?? 3) : null;
  return {
    currentPeriodStart: start,
    currentPeriodEnd: months === null ? null : addMonths(start, months),
  };
}

/** Starts a membership once enough is paid. Returns whether it did. */
export async function activateIfPaid(tx: Tx, membershipId: string): Promise<boolean> {
  const membership = await tx.membership.findUniqueOrThrow({
    where: { id: membershipId },
    include: {
      package: { select: { billingType: true, termMonths: true } },
      instalments: { where: { sequence: 1 }, select: { paidAt: true } },
    },
  });
  if (membership.status !== 'PENDING_PAYMENT') return false;

  // In instalments, the first one starts it.
  const paidEnough = membership.isPartPayment
    ? membership.instalments[0]?.paidAt != null
    : membership.paidPaise >= membership.totalPaise;
  if (!paidEnough) return false;

  const now = new Date();
  const { count } = await tx.membership.updateMany({
    where: { id: membershipId, status: 'PENDING_PAYMENT' },
    data: { status: 'ACTIVE', startDate: now, ...periodFrom(now, membership.package) },
  });
  if (count === 0) return false;
  await tx.waitlistEntry.updateMany({
    where: {
      batchId: membership.batchId,
      playerProfileId: membership.playerProfileId,
      removedAt: null,
    },
    data: { removedAt: now },
  });
  return true;
}
