/**
 * Membership lifecycle — applying the policy verdicts.
 *
 * `policy.ts` decides what should happen; this module makes it happen. Keeping
 * them apart means every branch of "what should happen" is tested without a
 * database, and this file only has to get the writes right.
 *
 * Every change can be asked for with `preview`, which returns the verdict and
 * writes nothing, so people see what they will get before they agree.
 */

import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { ApiError } from '@/lib/api/errors';
import { audit, type AuditContext } from '@/lib/audit';
import { fileUrl } from '@/lib/files';
import { addMonths, DAY_MS, istDay, istTime, showDate } from '@/lib/ist';
import { notify } from '@/lib/notify';
import { parseClubConfig, parseClubConfigSafe } from '../config/engine';
import { syncBatchThread } from '../chat/service';
import { offerFreePlaces } from '../enrollment/service';
import { refundLater, returnWalletCredit } from '../money/payments';
import { claimBatchPlace, releaseBatchPlace } from './places';
import {
  evaluateCancellation,
  evaluatePause,
  evaluateTierChange,
  isRefusal,
  type PolicyRefusal,
} from './policy';

type Tx = Prisma.TransactionClient;

const loadInclude = {
  package: true,
  addOnLines: { select: { pricePaise: true } },
  batch: {
    select: {
      id: true,
      name: true,
      clubId: true,
      club: { select: { name: true, config: true, ownerAccountId: true } },
    },
  },
  playerProfile: { select: { id: true, accountId: true, fullName: true } },
  pauses: true,
} satisfies Prisma.MembershipInclude;

async function loadMembership(membershipId: string) {
  const membership = await prisma.membership.findUnique({
    where: { id: membershipId },
    include: loadInclude,
  });
  if (!membership) throw ApiError.notFound('Membership');
  return membership;
}
type Loaded = Awaited<ReturnType<typeof loadMembership>>;

const isPeriodic = (pkg: { billingType: string }) =>
  pkg.billingType === 'MONTHLY' || pkg.billingType === 'TERM';

const monthsOf = (pkg: { billingType: string; termMonths: number | null }) =>
  pkg.billingType === 'TERM' ? (pkg.termMonths ?? 3) : 1;

/** The stretch the last fee covers, and how much of that fee has been paid. */
function currentPeriod(membership: Loaded) {
  const start = membership.currentPeriodStart ?? membership.startDate ?? membership.createdAt;
  const end = membership.currentPeriodEnd ?? addMonths(start, monthsOf(membership.package));
  const outstanding = Math.max(0, membership.totalPaise - membership.paidPaise);
  return {
    start,
    end,
    paidPaise: isPeriodic(membership.package)
      ? Math.max(0, membership.package.pricePaise - outstanding)
      : 0,
  };
}

function refuse(verdict: PolicyRefusal): never {
  throw ApiError.policyViolation(verdict.reason, { code: verdict.code, ...verdict.details });
}

/** Adds to the wallet and its ledger inside the caller's transaction. */
async function credit(
  tx: Tx,
  membership: Loaded,
  amountPaise: number,
  reason: string,
  description: string,
): Promise<void> {
  if (amountPaise === 0) return;
  const { accountId } = membership.playerProfile;
  const account = await tx.account.update({
    where: { id: accountId },
    data: { walletBalancePaise: { increment: amountPaise } },
    select: { walletBalancePaise: true },
  });
  await tx.walletEntry.create({
    data: {
      accountId,
      membershipId: membership.id,
      amountPaise,
      reason,
      description,
      balanceAfterPaise: account.walletBalancePaise,
    },
  });
}

/** Two requests at once must not both act on the same membership. */
async function claimStatus(
  tx: Tx,
  membership: Loaded,
  data: Prisma.MembershipUpdateManyMutationInput,
): Promise<void> {
  const { count } = await tx.membership.updateMany({
    where: { id: membership.id, status: membership.status, updatedAt: membership.updatedAt },
    data,
  });
  if (count === 0) throw ApiError.conflict('This membership has just changed. Try again.');
}

/** Moves the paid stretch's end, and with it a next fee that is already made. */
async function movePeriodEnd(tx: Tx, membershipId: string, days: number): Promise<void> {
  if (days === 0) return;
  await tx.$executeRaw`
    UPDATE "memberships"
       SET "currentPeriodEnd" = "currentPeriodEnd" + make_interval(days => ${days}::int)
     WHERE "id" = ${membershipId}`;
  await tx.$executeRaw`
    UPDATE "instalments"
       SET "periodStart" = "periodStart" + make_interval(days => ${days}::int),
           "periodEnd" = "periodEnd" + make_interval(days => ${days}::int),
           "dueDate" = "dueDate" + make_interval(days => ${days}::int)
     WHERE "membershipId" = ${membershipId} AND "kind" = 'RENEWAL' AND "paidAt" IS NULL`;
}

async function nextSequence(tx: Tx, membershipId: string): Promise<number> {
  const last = await tx.instalment.aggregate({
    where: { membershipId },
    _max: { sequence: true },
  });
  return (last._max.sequence ?? 0) + 1;
}

// ---------------------------------------------------------------------------
// Pause
// ---------------------------------------------------------------------------

export const pauseSchema = z.object({
  reason: z.enum(['INJURY', 'ILLNESS', 'TRAVEL', 'OTHER']),
  reasonNote: z.string().trim().max(500).optional(),
  startDate: z.coerce.date(),
  endDate: z.coerce.date(),
  hasProof: z.boolean().default(false),
  preview: z.boolean().default(false),
});

export async function pauseMembership(
  params: { membershipId: string; actorAccountId: string; context?: AuditContext } & z.input<
    typeof pauseSchema
  >,
) {
  const membership = await loadMembership(params.membershipId);
  const config = parseClubConfig(membership.batch.club.config);
  const period = currentPeriod(membership);
  const startDate = istTime(istDay(new Date(params.startDate as Date)));
  const endDate = istTime(istDay(new Date(params.endDate as Date)));

  if (membership.cancellationEffectiveAt) {
    throw ApiError.policyViolation('This membership is already ending.');
  }
  if (membership.pauses.some((pause) => !pause.resumedAt && pause.endDate > new Date())) {
    throw ApiError.conflict('This membership already has a pause booked.');
  }

  const yearAgo = Date.now() - 365 * DAY_MS;
  const verdict = evaluatePause({
    config,
    state: {
      status: membership.status,
      daysPausedThisYear: membership.pauses
        .filter((pause) => pause.endDate.getTime() >= yearAgo)
        .reduce(
          (days, pause) =>
            days + Math.round((pause.endDate.getTime() - pause.startDate.getTime()) / DAY_MS),
          0,
        ),
      periodStart: period.start,
      periodEnd: period.end,
      periodAmountPaise: period.paidPaise,
    },
    request: {
      reason: params.reason,
      startDate,
      endDate,
      requestedOn: istTime(istDay()),
      hasProof: params.hasProof ?? false,
    },
  });
  if (isRefusal(verdict)) refuse(verdict);
  if (params.preview) return verdict;

  const startsNow = startDate <= new Date();
  await prisma.$transaction(async (tx) => {
    await claimStatus(tx, membership, {
      status: startsNow ? 'PAUSED' : 'ACTIVE',
    });
    await movePeriodEnd(tx, membership.id, verdict.extendPeriodByDays);
    await tx.membershipPause.create({
      data: {
        membershipId: membership.id,
        reason: params.reason,
        reasonNote: params.reasonNote,
        startDate,
        endDate,
        carryoverAppliedPaise: verdict.carryoverPaise,
        // Snapshot the policy so a later edit to the club's rules does not
        // rewrite what this member was told at the time.
        policySnapshot: {
          ...JSON.parse(JSON.stringify(config.pause)),
          extendedByDays: verdict.extendPeriodByDays,
        },
      },
    });
    await credit(
      tx,
      membership,
      verdict.carryoverPaise,
      'pause_carryover',
      `Pause credit for ${membership.playerProfile.fullName}`,
    );
  });

  await notify({
    accountId: membership.batch.club.ownerAccountId,
    playerProfileId: membership.playerProfile.id,
    type: 'GENERIC',
    title: 'Membership paused',
    body: `${membership.playerProfile.fullName} (${membership.batch.name}) is away from ${showDate(startDate)} to ${showDate(endDate)}.`,
    data: { clubId: membership.batch.clubId, membershipId: membership.id },
  });
  await audit({
    action: 'membership.paused',
    entityType: 'Membership',
    entityId: membership.id,
    actorAccountId: params.actorAccountId,
    metadata: {
      reason: params.reason,
      pauseDays: verdict.pauseDays,
      outcome: verdict.outcome,
      carryoverPaise: verdict.carryoverPaise,
    },
    context: params.context,
  });
  return verdict;
}

/**
 * Ends a pause. Coming back early gives up the days that were not used: the
 * credit or the extra days for them are taken back.
 */
export async function resumeMembership(params: {
  membershipId: string;
  actorAccountId?: string;
  context?: AuditContext;
}) {
  const membership = await loadMembership(params.membershipId);
  const pause = membership.pauses.find((row) => row.resumedAt === null);
  if (membership.status !== 'PAUSED' && !(membership.status === 'ACTIVE' && pause)) {
    throw ApiError.conflict('That membership is not paused.');
  }

  const now = new Date();
  await prisma.$transaction(async (tx) => {
    let shortenBy = 0;
    if (pause) {
      const total = Math.max(1, Math.round((pause.endDate.getTime() - pause.startDate.getTime()) / DAY_MS));
      const from = now < pause.startDate ? pause.startDate : now;
      const unused = Math.max(0, Math.floor((pause.endDate.getTime() - from.getTime()) / DAY_MS));
      const snapshot = pause.policySnapshot as { extendedByDays?: number };
      if (snapshot.extendedByDays) shortenBy = Math.min(unused, snapshot.extendedByDays);

      const takeBack = Math.floor((pause.carryoverAppliedPaise * unused) / total);
      if (takeBack > 0) {
        const { walletBalancePaise } = await tx.account.findUniqueOrThrow({
          where: { id: membership.playerProfile.accountId },
          select: { walletBalancePaise: true },
        });
        // Credit already spent stays spent.
        await credit(
          tx,
          membership,
          -Math.min(takeBack, walletBalancePaise),
          'pause_carryover',
          'Back early from a pause',
        );
      }
      await tx.membershipPause.update({
        where: { id: pause.id },
        // The allowance counts the days really used.
        data: { resumedAt: now, endDate: pause.endDate < now ? pause.endDate : from },
      });
    }
    await claimStatus(tx, membership, { status: 'ACTIVE' });
    await movePeriodEnd(tx, membership.id, -shortenBy);
  });

  await audit({
    action: 'membership.resumed',
    entityType: 'Membership',
    entityId: membership.id,
    actorAccountId: params.actorAccountId,
    context: params.context,
  });
  return { status: 'ACTIVE' as const };
}

// ---------------------------------------------------------------------------
// Cancel
// ---------------------------------------------------------------------------

export const cancelSchema = z.object({
  reason: z.string().trim().max(500).optional(),
  preview: z.boolean().default(false),
});

/**
 * Ends a membership under the club's rules. Where the club asks for notice, the
 * player keeps the place until the notice runs out.
 */
export async function cancelMembership(params: {
  membershipId: string;
  actorAccountId: string;
  reason?: string;
  preview?: boolean;
  /** The club ends it at once, without notice. */
  endNow?: boolean;
  context?: AuditContext;
}) {
  const membership = await loadMembership(params.membershipId);
  const config = parseClubConfig(membership.batch.club.config);
  const period = currentPeriod(membership);
  const { package: pkg } = membership;
  if (membership.cancellationEffectiveAt && membership.status !== 'CANCELLED') {
    throw ApiError.conflict(
      `This membership already ends on ${showDate(membership.cancellationEffectiveAt)}.`,
    );
  }

  const sessionsAttended = await prisma.attendance.count({
    where: {
      playerProfileId: membership.playerProfileId,
      status: { in: ['PRESENT', 'LATE'] },
      session: { batchId: membership.batchId },
    },
  });
  const pack = membership.creditsTotal ?? 0;
  const verdict = evaluateCancellation({
    config: params.endNow
      ? { ...config, refunds: { ...config.refunds, cancellationNoticeDays: 0 } }
      : config,
    state: {
      status: membership.status,
      periodStart: period.start,
      periodEnd: period.end,
      periodAmountPaise: pkg.pricePaise,
      totalPaise: membership.totalPaise,
      paidPaise: membership.paidPaise,
      registrationFeePaise: pkg.registrationFeePaise,
      addOnsPaise: membership.addOnLines.reduce((sum, line) => sum + line.pricePaise, 0),
      sessionsAttended,
      membershipStartDate: membership.startDate ?? membership.createdAt,
      ...(isPeriodic(pkg)
        ? {}
        : {
            unusedValuePaise: Math.floor(
              ((membership.creditsRemaining ?? 0) * pkg.pricePaise) /
                Math.max(1, pkg.creditSessions ?? pack),
            ),
          }),
    },
    request: { requestedOn: new Date(), reason: params.reason },
  });
  if (isRefusal(verdict)) refuse(verdict);
  if (params.preview) return { verdict };

  const endsNow = verdict.effectiveDate.getTime() <= Date.now() + 60_000;
  await prisma.$transaction(async (tx) => {
    await claimStatus(tx, membership, {
      cancelledAt: new Date(),
      cancellationEffectiveAt: verdict.effectiveDate,
      cancellationReason: params.reason,
      ...(endsNow ? { status: 'CANCELLED', endDate: new Date() } : { endDate: verdict.effectiveDate }),
    });
    await credit(
      tx,
      membership,
      verdict.creditPaise,
      'refund',
      `Cancellation credit for ${membership.playerProfile.fullName}`,
    );
    if (verdict.refundPaise > 0) {
      const paid = await tx.payment.findFirst({
        where: { membershipId: membership.id, status: 'SUCCEEDED', type: { not: 'REFUND' } },
        orderBy: { paidAt: 'desc' },
      });
      if (paid) await refundLater(tx, paid, 'Membership cancelled', verdict.refundPaise);
    }
    if (membership.paidPaise === 0) await returnWalletCredit(tx, membership.id);
    if (endsNow) await closeMembership(tx, membership);
  });
  if (endsNow) await afterLeaving(membership);

  if (params.actorAccountId === membership.playerProfile.accountId) {
    await notify({
      accountId: membership.batch.club.ownerAccountId,
      playerProfileId: membership.playerProfile.id,
      type: 'GENERIC',
      title: 'Membership cancelled',
      body: `${membership.playerProfile.fullName} leaves ${membership.batch.name}${endsNow ? '' : ` on ${showDate(verdict.effectiveDate)}`}.${params.reason ? ` Reason: ${params.reason}` : ''}`,
      data: { clubId: membership.batch.clubId, membershipId: membership.id },
    });
  } else {
    await notify({
      accountId: membership.playerProfile.accountId,
      playerProfileId: membership.playerProfile.id,
      type: 'GENERIC',
      title: 'Membership ended by the club',
      body: `${membership.playerProfile.fullName}'s place in ${membership.batch.name} ends${endsNow ? ' today' : ` on ${showDate(verdict.effectiveDate)}`}. ${params.reason ?? ''}`.trim(),
      data: { membershipId: membership.id },
    });
  }
  await audit({
    action: 'membership.cancelled',
    entityType: 'Membership',
    entityId: membership.id,
    actorAccountId: params.actorAccountId,
    metadata: {
      basis: verdict.basis,
      refundPaise: verdict.refundPaise,
      creditPaise: verdict.creditPaise,
      effectiveDate: verdict.effectiveDate.toISOString(),
    },
    context: params.context,
  });
  return { verdict };
}

/** What goes with a membership when it ends: its place, unpaid fees and seats. */
async function closeMembership(tx: Tx, { id, batchId }: { id: string; batchId: string }) {
  const upgrades = await tx.instalment.findMany({
    where: { membershipId: id, kind: 'UPGRADE', paidAt: null, targetPackageId: { not: null } },
    select: { targetPackageId: true },
  });
  for (const { targetPackageId } of upgrades) {
    const target = await tx.package.findUnique({ where: { id: targetPackageId! } });
    if (target?.batchId && target.batchId !== batchId) await releaseBatchPlace(tx, target.batchId);
  }
  await tx.instalment.deleteMany({
    where: { membershipId: id, paidAt: null, kind: { not: 'INSTALMENT' } },
  });
  await tx.sessionBooking.updateMany({
    where: { membershipId: id, status: 'BOOKED', session: { startsAt: { gt: new Date() } } },
    data: { status: 'CANCELLED', cancelledAt: new Date() },
  });
  await releaseBatchPlace(tx, batchId);
}

async function afterLeaving({ batchId }: { batchId: string }): Promise<void> {
  await syncBatchThread(batchId);
  await offerFreePlaces(batchId);
}

// ---------------------------------------------------------------------------
// Changing package
// ---------------------------------------------------------------------------

/** The other packages this player could move to, each with what it would cost. */
export async function packageChoices(membershipId: string) {
  const membership = await loadMembership(membershipId);
  const period = currentPeriod(membership);
  const config = parseClubConfig(membership.batch.club.config);
  const packages = await prisma.package.findMany({
    where: {
      clubId: membership.batch.clubId,
      isActive: true,
      id: { not: membership.packageId },
      mode: membership.package.mode,
      billingType: membership.package.billingType,
      // Otherwise the remaining days of the two would mean different things.
      ...(membership.package.billingType === 'TERM' ? { termMonths: membership.package.termMonths } : {}),
      OR: [{ batchId: null }, { batch: { isActive: true } }],
    },
    include: { batch: { select: { id: true, name: true, capacity: true, activeCount: true } } },
    orderBy: { pricePaise: 'asc' },
  });
  return packages.map((target) => {
    const verdict = evaluateTierChange({
      config,
      currentPricePaise: membership.package.pricePaise,
      targetPricePaise: target.pricePaise,
      periodStart: period.start,
      periodEnd: period.end,
      changeOn: new Date(),
      status: membership.status,
    });
    const moves = target.batch && target.batch.id !== membership.batchId ? target.batch : null;
    return {
      packageId: target.id,
      tierName: target.tierName,
      description: target.description,
      pricePaise: target.pricePaise,
      billingType: target.billingType,
      inclusions: target.inclusions,
      movesToBatch: moves && { id: moves.id, name: moves.name },
      hasSpace: !moves || moves.activeCount < moves.capacity,
      amountDuePaise: isRefusal(verdict) ? 0 : verdict.amountDuePaise,
      creditDuePaise: isRefusal(verdict) ? 0 : Math.min(verdict.creditDuePaise, period.paidPaise),
      summary: verdict.allowed ? verdict.summary : verdict.reason,
    };
  });
}

/**
 * Moves to another package. A dearer one creates a charge and applies once that
 * is paid; the place in its batch is kept meanwhile.
 */
export async function changePackage(params: {
  membershipId: string;
  targetPackageId: string;
  actorAccountId: string;
  context?: AuditContext;
}): Promise<{ applied: boolean; instalmentId: string | null; amountDuePaise: number; summary: string }> {
  const membership = await loadMembership(params.membershipId);
  if (membership.status !== 'ACTIVE' || membership.cancellationEffectiveAt) {
    throw ApiError.policyViolation('Only an active membership can change package.');
  }
  const choice = (await packageChoices(membership.id)).find(
    ({ packageId }) => packageId === params.targetPackageId,
  );
  if (!choice) throw ApiError.badRequest('This membership cannot change to that package.');

  const newBatchId = choice.movesToBatch?.id;
  const instalmentId = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "memberships" WHERE "id" = ${membership.id} FOR UPDATE`;
    const waiting = await tx.instalment.count({
      where: { membershipId: membership.id, kind: 'UPGRADE', paidAt: null },
    });
    if (waiting > 0) throw ApiError.conflict('An earlier change is still waiting to be paid.');
    if (newBatchId) await claimBatchPlace(tx, newBatchId, membership.playerProfileId);

    if (choice.amountDuePaise > 0) {
      const charge = await tx.instalment.create({
        data: {
          membershipId: membership.id,
          sequence: await nextSequence(tx, membership.id),
          kind: 'UPGRADE',
          label: `Change to ${choice.tierName}`,
          amountPaise: choice.amountDuePaise,
          dueDate: new Date(),
          targetPackageId: choice.packageId,
        },
      });
      return charge.id;
    }
    await claimStatus(tx, membership, {});
    await tx.membership.update({
      where: { id: membership.id },
      data: { packageId: choice.packageId, ...(newBatchId ? { batchId: newBatchId } : {}) },
    });
    if (newBatchId) await releaseBatchPlace(tx, membership.batchId);
    await credit(
      tx,
      membership,
      choice.creditDuePaise,
      'downgrade_credit',
      `${membership.package.tierName} to ${choice.tierName}`,
    );
    return null;
  });

  if (!instalmentId && newBatchId) {
    await syncBatchThread(newBatchId);
    await afterLeaving(membership);
  }
  await audit({
    action: 'membership.upgraded',
    entityType: 'Membership',
    entityId: membership.id,
    actorAccountId: params.actorAccountId,
    metadata: {
      fromPackageId: membership.packageId,
      toPackageId: choice.packageId,
      waitingForPayment: instalmentId !== null,
      creditPaise: choice.creditDuePaise,
    },
    context: params.context,
  });
  return {
    applied: instalmentId === null,
    instalmentId,
    amountDuePaise: choice.amountDuePaise,
    summary: choice.summary,
  };
}

/** The family changes its mind about a change, or sessions, not yet paid. */
export async function dropCharge(membershipId: string, instalmentId: string): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const charge = await tx.instalment.findFirst({
      where: { id: instalmentId, membershipId, paidAt: null, kind: { in: ['UPGRADE', 'CREDITS'] } },
      include: { membership: { select: { batchId: true } } },
    });
    if (!charge) throw ApiError.notFound('That amount');
    const claimed = await tx.payment.count({ where: { instalmentId, status: 'PENDING' } });
    if (claimed > 0) throw ApiError.conflict('The club is checking your payment for this.');
    await tx.instalment.delete({ where: { id: instalmentId } });
    const target = charge.targetPackageId
      ? await tx.package.findUnique({ where: { id: charge.targetPackageId } })
      : null;
    if (target?.batchId && target.batchId !== charge.membership.batchId) {
      await releaseBatchPlace(tx, target.batchId);
    }
  });
}

/** Another pack of sessions on the same membership. */
export async function buyCredits(membershipId: string, packageId?: string) {
  const membership = await loadMembership(membershipId);
  if (membership.status !== 'ACTIVE' || isPeriodic(membership.package)) {
    throw ApiError.policyViolation('Only an active pack of sessions can be topped up.');
  }
  const pack = await prisma.package.findFirst({
    where: {
      id: packageId ?? membership.packageId,
      clubId: membership.batch.clubId,
      mode: 'CREDITS',
      isActive: true,
      OR: [{ batchId: null }, { batchId: membership.batchId }],
    },
  });
  if (!pack) throw ApiError.notFound('Package');
  const credits = pack.creditSessions ?? 1;
  const charge = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "memberships" WHERE "id" = ${membershipId} FOR UPDATE`;
    const open = await tx.instalment.findFirst({
      where: { membershipId, kind: 'CREDITS', paidAt: null },
    });
    if (open && open.credits === credits && open.amountPaise === pack.pricePaise) return open;
    if (open) throw ApiError.conflict('An earlier pack is still waiting to be paid.');
    return tx.instalment.create({
      data: {
        membershipId,
        sequence: await nextSequence(tx, membershipId),
        kind: 'CREDITS',
        label: `${credits} more ${credits === 1 ? 'session' : 'sessions'}`,
        amountPaise: pack.pricePaise,
        dueDate: new Date(),
        credits,
      },
    });
  });
  return { instalmentId: charge.id, amountDuePaise: charge.amountPaise, credits };
}

/** Staff move a player to another batch of the club. The package stays. */
export async function moveToBatch(params: {
  membershipId: string;
  batchId: string;
  actorAccountId: string;
  context?: AuditContext;
}): Promise<void> {
  const membership = await loadMembership(params.membershipId);
  const target = await prisma.batch.findFirst({
    where: { id: params.batchId, clubId: membership.batch.clubId, isActive: true },
    select: { id: true, name: true, mode: true },
  });
  if (!target) throw ApiError.badRequest('Choose one of this club’s batches.');
  if (target.id === membership.batchId) return;
  if (target.mode !== membership.package.mode) {
    throw ApiError.badRequest('That batch is paid for in a different way. Choose another.');
  }
  if (!['ACTIVE', 'PAUSED', 'PENDING_PAYMENT', 'PENDING_APPROVAL'].includes(membership.status)) {
    throw ApiError.conflict('That membership has ended.');
  }
  await prisma.$transaction(async (tx) => {
    await claimStatus(tx, membership, {});
    await claimBatchPlace(tx, target.id, membership.playerProfileId);
    await tx.membership.update({ where: { id: membership.id }, data: { batchId: target.id } });
    await releaseBatchPlace(tx, membership.batchId);
  });
  await syncBatchThread(target.id);
  await afterLeaving(membership);
  await notify({
    accountId: membership.playerProfile.accountId,
    playerProfileId: membership.playerProfile.id,
    type: 'GENERIC',
    title: 'New batch',
    body: `${membership.playerProfile.fullName} now trains with ${target.name}.`,
    data: { membershipId: membership.id },
  });
  await audit({
    action: 'member.moved',
    entityType: 'Membership',
    entityId: membership.id,
    actorAccountId: params.actorAccountId,
    metadata: { fromBatchId: membership.batchId, toBatchId: target.id },
    context: params.context,
  });
}

// ---------------------------------------------------------------------------
// What the calendar does
// ---------------------------------------------------------------------------

/** Days before a period ends that its next fee appears. */
const RENEWAL_LEAD_DAYS = 7;
const UNPAID_ENROLMENT_DAYS = 7;

/** Creates the next monthly or term fee. Wallet credit comes off it first. */
export async function createRenewals(now = new Date()): Promise<number> {
  const due = await prisma.membership.findMany({
    where: {
      status: 'ACTIVE',
      currentPeriodEnd: { lte: new Date(now.getTime() + RENEWAL_LEAD_DAYS * DAY_MS) },
      package: { billingType: { in: ['MONTHLY', 'TERM'] } },
      // The last fee has to be settled before the next one is asked for.
      instalments: { none: { kind: 'RENEWAL', paidAt: null } },
    },
    include: { ...loadInclude, package: { include: { addOns: true } }, addOnLines: true },
  });

  let made = 0;
  for (const membership of due) {
    const start = membership.currentPeriodEnd!;
    const leavesOn = membership.cancellationEffectiveAt;
    if (leavesOn && leavesOn <= start) continue;
    const fullEnd = addMonths(start, monthsOf(membership.package));
    const end = leavesOn && leavesOn < fullEnd ? leavesOn : fullEnd;

    const chosen = new Set(membership.addOnLines.map(({ name }) => name));
    const monthly = membership.package.addOns
      .filter((addOn) => !addOn.oneTime && chosen.has(addOn.name))
      .reduce((sum, addOn) => sum + addOn.pricePaise, 0);
    const share = (end.getTime() - start.getTime()) / (fullEnd.getTime() - start.getTime());
    const pricePaise = Math.round((membership.package.pricePaise + monthly) * share);

    const amountPaise = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "memberships" WHERE "id" = ${membership.id} FOR UPDATE`;
      const exists = await tx.instalment.count({
        where: { membershipId: membership.id, kind: 'RENEWAL', periodStart: start },
      });
      if (exists > 0) return null;

      const { accountId } = membership.playerProfile;
      await tx.$queryRaw`SELECT "id" FROM "accounts" WHERE "id" = ${accountId} FOR UPDATE`;
      const { walletBalancePaise } = await tx.account.findUniqueOrThrow({
        where: { id: accountId },
        select: { walletBalancePaise: true },
      });
      const creditPaise = Math.min(walletBalancePaise, pricePaise);
      await credit(tx, membership, -creditPaise, 'applied_to_membership', 'Used for the next fee');
      const left = pricePaise - creditPaise;
      await tx.instalment.create({
        data: {
          membershipId: membership.id,
          sequence: await nextSequence(tx, membership.id),
          kind: 'RENEWAL',
          label: `${membership.package.tierName}, ${showDate(start)} to ${showDate(end)}`,
          amountPaise: left,
          creditPaise,
          dueDate: start,
          periodStart: start,
          periodEnd: end,
          paidAt: left === 0 ? now : null,
        },
      });
      if (left === 0) {
        await tx.membership.update({
          where: { id: membership.id },
          data: { currentPeriodStart: start, currentPeriodEnd: end },
        });
      }
      return left;
    });
    if (amountPaise) made += 1;
  }
  return made;
}

/** Starts and ends pauses, ends memberships whose notice ran out, clears dead orders. */
export async function applyDueChanges(now = new Date()): Promise<void> {
  await prisma.membership.updateMany({
    where: {
      status: 'ACTIVE',
      pauses: { some: { resumedAt: null, startDate: { lte: now }, endDate: { gt: now } } },
    },
    data: { status: 'PAUSED' },
  });
  const back = await prisma.membership.findMany({
    where: { pauses: { some: { resumedAt: null, endDate: { lte: now } } }, status: 'PAUSED' },
    select: { id: true },
  });
  for (const { id } of back) await resumeMembership({ membershipId: id });

  const leaving = await prisma.membership.findMany({
    where: { cancellationEffectiveAt: { lte: now }, status: { in: ['ACTIVE', 'PAUSED'] } },
    select: { id: true, batchId: true },
  });
  const unpaid = await prisma.membership.findMany({
    where: {
      status: 'PENDING_PAYMENT',
      paidPaise: 0,
      updatedAt: { lt: new Date(now.getTime() - UNPAID_ENROLMENT_DAYS * DAY_MS) },
      payments: { none: { status: 'PENDING' } },
    },
    select: { id: true, batchId: true },
  });
  for (const [list, status] of [
    [leaving, 'CANCELLED'],
    [unpaid, 'EXPIRED'],
  ] as const) {
    for (const membership of list) {
      const ended = await prisma.$transaction(async (tx) => {
        const { count } = await tx.membership.updateMany({
          where: { id: membership.id, status: { notIn: ['CANCELLED', 'EXPIRED'] } },
          data: { status, endDate: now },
        });
        if (count === 0) return false;
        if (status === 'EXPIRED') await returnWalletCredit(tx, membership.id);
        await closeMembership(tx, membership);
        return true;
      });
      if (ended) await afterLeaving(membership);
    }
  }

  // A change of package that nobody paid for gives its place back.
  const stale = await prisma.instalment.findMany({
    where: {
      kind: { in: ['UPGRADE', 'CREDITS'] },
      paidAt: null,
      dueDate: { lt: new Date(now.getTime() - 3 * DAY_MS) },
    },
    select: { id: true, membershipId: true },
  });
  for (const { id, membershipId } of stale) {
    await dropCharge(membershipId, id).catch((error) => {
      if (!(error instanceof ApiError)) throw error;
    });
  }
}

// ---------------------------------------------------------------------------
// Member-facing list
// ---------------------------------------------------------------------------

/**
 * Spec 2.9: the "My memberships" screen — every player profile on the account
 * and their memberships with status badges. Spec 2.8: one combined billing view
 * per account, so the wallet is returned alongside rather than per child.
 */
export async function myMemberships(accountId: string) {
  const [profiles, account, demos, waiting] = await Promise.all([
    prisma.playerProfile.findMany({
      where: { accountId, status: 'ACTIVE' },
      include: {
        memberships: {
          orderBy: { createdAt: 'desc' },
          include: {
            package: {
              select: {
                id: true,
                tierName: true,
                pricePaise: true,
                billingType: true,
                creditSessions: true,
              },
            },
            batch: {
              select: {
                id: true,
                name: true,
                mode: true,
                club: { select: { id: true, name: true, logoUrl: true, config: true } },
                centre: { select: { id: true, name: true, city: true } },
              },
            },
            instalments: { orderBy: { sequence: 'asc' } },
            pauses: { orderBy: { startDate: 'desc' } },
            payments: { where: { status: 'PENDING' }, select: { instalmentId: true } },
          },
        },
      },
    }),
    prisma.account.findUniqueOrThrow({
      where: { id: accountId },
      select: { walletBalancePaise: true },
    }),
    prisma.demoBooking.findMany({
      where: {
        playerProfile: { accountId, status: 'ACTIVE' },
        status: { in: ['REQUESTED', 'CONFIRMED', 'COMPLETED'] },
        scheduledAt: { gt: new Date(Date.now() - 30 * 86_400_000) },
      },
      orderBy: { scheduledAt: 'desc' },
      include: { club: { select: { name: true } } },
    }),
    prisma.waitlistEntry.findMany({
      where: { playerProfile: { accountId, status: 'ACTIVE' }, removedAt: null },
      include: { batch: { select: { clubId: true, club: { select: { name: true } } } } },
    }),
  ]);

  // One line for each player and club, and none once there is a membership.
  const joining = new Map<
    string,
    { clubId: string; clubName: string; playerId: string; step: 'DEMO_BOOKED' | 'DEMO_DONE' | 'WAITLIST'; at: Date | null }
  >();
  for (const { batch, playerProfileId } of waiting) {
    joining.set(`${playerProfileId}:${batch.clubId}`, {
      clubId: batch.clubId,
      clubName: batch.club.name,
      playerId: playerProfileId,
      step: 'WAITLIST',
      at: null,
    });
  }
  for (const demo of demos) {
    const key = `${demo.playerProfileId}:${demo.clubId}`;
    if (joining.has(key)) continue;
    joining.set(key, {
      clubId: demo.clubId,
      clubName: demo.club.name,
      playerId: demo.playerProfileId,
      step: demo.status === 'COMPLETED' ? 'DEMO_DONE' : 'DEMO_BOOKED',
      at: demo.scheduledAt,
    });
  }
  const names = new Map(profiles.map((profile) => [profile.id, profile.fullName]));
  const members = new Set(
    profiles.flatMap((profile) =>
      profile.memberships
        .filter((membership) => !['CANCELLED', 'EXPIRED'].includes(membership.status))
        .map((membership) => `${profile.id}:${membership.batch.club.id}`),
    ),
  );

  return {
    walletBalancePaise: account.walletBalancePaise,
    joining: [...joining]
      .filter(([key]) => !members.has(key))
      .map(([, row]) => ({ ...row, playerName: names.get(row.playerId) ?? '' })),
    players: profiles.map((profile) => ({
      id: profile.id,
      fullName: profile.fullName,
      photoUrl: fileUrl(profile.photoUrl),
      memberships: profile.memberships.map((membership) => {
        const { config } = parseClubConfigSafe(membership.batch.club.config);
        const beingChecked = new Set(membership.payments.map((payment) => payment.instalmentId));
        const ended = ['CANCELLED', 'EXPIRED'].includes(membership.status);
        const owed = ended
          ? 0
          : membership.instalments
              .filter((row) => !row.paidAt)
              .reduce((sum, row) => sum + row.amountPaise, 0);
        return {
          id: membership.id,
          status: membership.status,
          startDate: membership.startDate,
          endDate: membership.endDate,
          currentPeriodEnd: membership.currentPeriodEnd,
          endsOn: ended ? null : membership.cancellationEffectiveAt,
          totalPaise: membership.totalPaise,
          paidPaise: membership.paidPaise,
          outstandingPaise: owed,
          isPartPayment: membership.isPartPayment,
          creditsRemaining: membership.creditsRemaining,
          package: membership.package,
          batch: {
            id: membership.batch.id,
            name: membership.batch.name,
            mode: membership.batch.mode,
            centre: membership.batch.centre,
          },
          club: {
            id: membership.batch.club.id,
            name: membership.batch.club.name,
            logoUrl: fileUrl(membership.batch.club.logoUrl),
          },
          instalments: membership.instalments.map((row) => ({
            id: row.id,
            sequence: row.sequence,
            kind: row.kind,
            label: row.label ?? membership.package.tierName,
            amountPaise: row.amountPaise,
            creditPaise: row.creditPaise,
            dueDate: row.dueDate,
            paidAt: row.paidAt,
            overdue: row.overdue,
            beingChecked: beingChecked.has(row.id),
          })),
          pauseHistory: membership.pauses,
          // Spec 2.9: "the app shows the carryover rules that club has set".
          policies: {
            pauseAllowed: config.pause.allowed,
            pauseMinDays: config.pause.minDays,
            pauseMaxDaysPerYear: config.pause.maxDaysPerYear,
            pauseNoticeDays: config.pause.noticeDays,
            pauseAcceptedReasons: config.pause.acceptedReasons,
            carryover: config.refunds.carryover,
            cancellationNoticeDays: config.refunds.cancellationNoticeDays,
            refundIfNeverAttended: config.refunds.refundIfNeverAttended,
          },
        };
      }),
    })),
  };
}
