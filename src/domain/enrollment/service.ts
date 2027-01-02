/**
 * Enrollment service — the database side of the state machine.
 *
 * The evaluator in `state-machine.ts` is pure and knows nothing about Prisma.
 * This module's job is to assemble its context faithfully and to apply the
 * actions it authorises, inside transactions that keep `Batch.activeCount`
 * honest under concurrency.
 */

import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { ApiError } from '@/lib/api/errors';
import { audit, type AuditContext } from '@/lib/audit';
import { parseClubConfig } from '../config/engine';
import { getConsentStatus } from '../consent/service';
import { notify } from '@/lib/notify';
import { ageInYearsOn } from '../player/age';
import { activateIfPaid, claimBatchPlace, HOLDING, promotedSince, releaseBatchPlace } from '../membership/places';
import { assertClubOwner } from '@/lib/auth/rbac';
import type { Actor } from '@/lib/auth/session';
import { syncBatchThread } from '../chat/service';
import { refundLater, returnWalletCredit } from '../money/payments';
import { buildInstalmentPlan, assertPlanBalances, priceEnrollment } from '../money/pricing';
import {
  assertActionAllowed,
  resolveEnrollmentStep,
  type EnrollmentAction,
  type EnrollmentContext,
  type EnrollmentDecision,
} from './state-machine';

export interface EnrollmentIntentInput {
  playerProfileId: string;
  clubId: string;
  batchId?: string | null;
  packageId?: string | null;
}

/**
 * Assemble everything the evaluator needs. One place, so a missing fact is a
 * bug here rather than a silently wrong branch three screens later.
 */
export async function buildEnrollmentContext(
  input: EnrollmentIntentInput,
): Promise<EnrollmentContext> {
  const [club, profile] = await Promise.all([
    prisma.club.findUnique({
      where: { id: input.clubId },
      select: { id: true, config: true, status: true },
    }),
    prisma.playerProfile.findUnique({
      where: { id: input.playerProfileId },
      select: { id: true, dateOfBirth: true, isMinor: true, status: true },
    }),
  ]);

  if (!club) throw ApiError.notFound('Club');
  if (!profile) throw ApiError.notFound('Player profile');
  if (profile.status === 'ARCHIVED') {
    throw ApiError.badRequest('This player profile is archived. Restore it before enrolling.');
  }

  const config = parseClubConfig(club.config);
  const consent = await getConsentStatus(profile.id);

  // Batch: either the one the member picked, or the one already recorded on an
  // in-flight membership, or the coach's recommendation.
  const existingMembership = await prisma.membership.findFirst({
    where: {
      playerProfileId: profile.id,
      batch: { clubId: club.id },
      status: { in: ['PENDING_PAYMENT', 'PENDING_APPROVAL', 'ACTIVE', 'WAITLISTED', 'PAUSED'] },
    },
    orderBy: { createdAt: 'desc' },
    include: {
      instalments: { where: { kind: 'INSTALMENT' }, select: { id: true, paidAt: true } },
      package: { select: { id: true, batchId: true } },
    },
  });

  const demo = await prisma.demoBooking.findFirst({
    where: { playerProfileId: profile.id, clubId: club.id },
    orderBy: { createdAt: 'desc' },
    select: {
      status: true,
      feedbackRecordedAt: true,
      recommendedBatchId: true,
      recommendedPackageId: true,
      reviewedAt: true,
    },
  });

  const placement = await prisma.placementRequest.findUnique({
    where: { clubId_playerProfileId: { clubId: club.id, playerProfileId: profile.id } },
  });

  // Where the club places players, only its choice counts, whatever was sent.
  const assigned = {
    batchId: placement?.batchId ?? demo?.recommendedBatchId ?? null,
    packageId: placement?.packageId ?? demo?.recommendedPackageId ?? null,
  };
  const clubPlaces = config.enrollment.batchAssignment === 'COACH_ASSIGNED';
  const batchId =
    existingMembership?.batchId ?? (clubPlaces ? assigned.batchId : (input.batchId ?? null));

  const batch = batchId
    ? await prisma.batch.findUnique({
        where: { id: batchId },
        select: {
          id: true,
          clubId: true,
          mode: true,
          capacity: true,
          activeCount: true,
          minAge: true,
          maxAge: true,
          isActive: true,
          waitlist: {
            where: { removedAt: null },
            select: { playerProfileId: true, promotedAt: true },
          },
        },
      })
    : null;

  if (batch && batch.clubId !== club.id) {
    throw ApiError.badRequest('That batch belongs to a different club.');
  }
  if (batch && !batch.isActive) {
    throw ApiError.badRequest('That batch is no longer taking members.');
  }

  const packageId =
    existingMembership?.packageId ??
    input.packageId ??
    (batchId === assigned.batchId ? assigned.packageId : null);
  const packageRow = packageId
    ? await prisma.package.findUnique({
        where: { id: packageId },
        select: { id: true, batchId: true, clubId: true, pricePaise: true, registrationFeePaise: true, isActive: true },
      })
    : null;

  if (packageRow && packageRow.clubId !== club.id) {
    throw ApiError.badRequest('That package belongs to a different club.');
  }
  if (packageRow && batch && packageRow.batchId && packageRow.batchId !== batch.id) {
    throw ApiError.badRequest('That package is for a different batch.');
  }

  // Places that are free for this player: their own does not count against them,
  // and one kept for somebody from the waitlist does.
  const since = promotedSince();
  const holdsPlace =
    existingMembership?.batchId === batch?.id &&
    (HOLDING as readonly string[]).includes(existingMembership?.status ?? '');
  const keptForOthers =
    batch?.waitlist.filter(
      (entry) =>
        entry.playerProfileId !== profile.id && entry.promotedAt !== null && entry.promotedAt > since,
    ).length ?? 0;
  const trialsUsed = batch
    ? await prisma.trialClass.count({
        where: {
          playerProfileId: profile.id,
          batch: { clubId: club.id },
          status: { not: 'CANCELLED' },
        },
      })
    : 0;

  const waitlistEntry = batch
    ? await prisma.waitlistEntry.findUnique({
        where: { batchId_playerProfileId: { batchId: batch.id, playerProfileId: profile.id } },
        select: { id: true, removedAt: true, promotedAt: true },
      })
    : null;

  const outstandingInstalments =
    existingMembership?.instalments.filter((instalment) => instalment.paidAt === null).length ?? 0;

  return {
    config,
    player: {
      id: profile.id,
      isMinor: profile.isMinor,
      ageYears: ageInYearsOn(profile.dateOfBirth),
      hasActiveConsent: consent.satisfied,
    },
    batch: batch
      ? {
          id: batch.id,
          // Single-session batches are limited per session, not by membership.
          capacity: batch.mode === 'CREDITS' ? Number.MAX_SAFE_INTEGER : batch.capacity,
          activeCount: batch.activeCount + keptForOthers - (holdsPlace ? 1 : 0),
          minAge: batch.minAge,
          maxAge: batch.maxAge,
          waitlistSize: batch.waitlist.filter((entry) => entry.promotedAt === null).length,
        }
      : null,
    package: packageRow
      ? { id: packageRow.id, batchId: packageRow.batchId, totalPaise: packageRow.pricePaise }
      : null,
    demo: demo
      ? {
          status: demo.status,
          feedbackRecorded: demo.feedbackRecordedAt !== null,
          reviewAcknowledged: demo.reviewedAt !== null || existingMembership !== null,
          recommendedBatchId: demo.recommendedBatchId,
          recommendedPackageId: demo.recommendedPackageId,
        }
      : null,
    payment: existingMembership
      ? {
          paidPaise: existingMembership.paidPaise,
          totalPaise: existingMembership.totalPaise,
          isPartPayment: existingMembership.isPartPayment,
          outstandingInstalments,
        }
      : null,
    onWaitlist: waitlistEntry !== null && waitlistEntry.removedAt === null,
    trialUsed: trialsUsed >= config.enrollment.trialClassCount,
    placementRequested: placement !== null,
    approval:
      existingMembership?.status === 'PENDING_APPROVAL'
        ? 'PENDING'
        : existingMembership?.approvedAt
          ? 'APPROVED'
          : null,
    waitlistDeclined: false,
  };
}

/**
 * What the app needs beside the step: what was chosen for the player, and the
 * membership to carry on paying for.
 */
export async function enrollmentState(input: EnrollmentIntentInput) {
  const context = await buildEnrollmentContext(input);
  const decision = resolveEnrollmentStep(context);
  const membership = await prisma.membership.findFirst({
    where: {
      playerProfileId: input.playerProfileId,
      batch: { clubId: input.clubId },
      status: { in: ['PENDING_PAYMENT', 'PENDING_APPROVAL', 'ACTIVE', 'PAUSED'] },
    },
    orderBy: { createdAt: 'desc' },
    select: { id: true },
  });
  const demo = await prisma.demoBooking.findFirst({
    where: { playerProfileId: input.playerProfileId, clubId: input.clubId },
    orderBy: { createdAt: 'desc' },
    select: {
      id: true,
      status: true,
      scheduledAt: true,
      coachFeedback: true,
      skillRatings: true,
      recommendedBatchId: true,
      recommendedPackageId: true,
      feePaise: true,
      coach: { select: { name: true } },
      payments: { where: { status: { in: ['SUCCEEDED', 'PENDING'] } }, select: { status: true } },
    },
  });
  return {
    config: context.config,
    decision,
    batchId: context.batch?.id ?? null,
    packageId: context.package?.id ?? null,
    membershipId: membership?.id ?? null,
    demo: demo && {
      id: demo.id,
      status: demo.status,
      scheduledAt: demo.scheduledAt,
      coachFeedback: demo.coachFeedback,
      skillRatings: (demo.skillRatings ?? null) as Record<string, number> | null,
      recommendedBatchId: demo.recommendedBatchId,
      recommendedPackageId: demo.recommendedPackageId,
      feePaise: demo.feePaise,
      feeStatus:
        demo.feePaise === 0
          ? ('NONE' as const)
          : ((demo.payments[0]?.status as 'SUCCEEDED' | 'PENDING' | undefined) ?? ('OWED' as const)),
      coachName: demo.coach?.name ?? null,
    },
  };
}

/** What screen should the member app show right now? */
export async function currentStep(input: EnrollmentIntentInput): Promise<EnrollmentDecision> {
  return resolveEnrollmentStep(await buildEnrollmentContext(input));
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

export interface CreateEnrollmentInput extends EnrollmentIntentInput {
  batchId: string;
  packageId: string;
  accountId: string;
  selectedAddOnNames: string[];
  applyWalletCredit: boolean;
  usePartPayment: boolean;
  context?: AuditContext;
}

export interface CreateEnrollmentResult {
  membershipId: string;
  status: string;
  totalPaise: number;
  instalmentCount: number;
  decision: EnrollmentDecision;
}

/**
 * Create the membership and its payment schedule.
 *
 * Capacity is re-checked INSIDE the transaction with a conditional update, so
 * two parents tapping "enroll" on the last place cannot both get in — the
 * second one's update matches zero rows and is rejected.
 */
export async function createEnrollment(
  input: CreateEnrollmentInput,
): Promise<CreateEnrollmentResult> {
  const context = await buildEnrollmentContext(input);
  const action: EnrollmentAction = input.usePartPayment ? 'PAY_INSTALMENT' : 'PAY_FULL';
  assertActionAllowed(context, action);
  if (context.batch?.id !== input.batchId) {
    throw ApiError.badRequest('The club has chosen a different batch for this player.');
  }

  const [packageRow, account, priorRegistration] = await Promise.all([
    prisma.package.findUniqueOrThrow({
      where: { id: input.packageId },
      include: { addOns: true },
    }),
    prisma.account.findUniqueOrThrow({
      where: { id: input.accountId },
      select: { id: true, walletBalancePaise: true },
    }),
    prisma.membership.findFirst({
      where: {
        playerProfileId: input.playerProfileId,
        batch: { clubId: input.clubId },
        paidPaise: { gt: 0 },
      },
      select: { id: true },
    }),
  ]);

  const chargeRegistration =
    packageRow.registrationFeePaise > 0 &&
    (!context.config.payments.registrationFeeOncePerPlayer || priorRegistration === null);

  const breakdown = priceEnrollment({
    packagePricePaise: packageRow.pricePaise,
    packageLabel: packageRow.tierName,
    registrationFeePaise: packageRow.registrationFeePaise,
    chargeRegistration,
    addOns: packageRow.addOns.map((addOn) => ({
      name: addOn.name,
      pricePaise: addOn.pricePaise,
      mandatory: addOn.mandatory,
      oneTime: addOn.oneTime,
    })),
    selectedAddOnNames: input.selectedAddOnNames,
    availableCreditPaise: account.walletBalancePaise,
    applyCredit: input.applyWalletCredit,
  });

  const usePartPayment =
    input.usePartPayment &&
    context.config.payments.partPaymentAllowed &&
    packageRow.partPaymentAllowed &&
    breakdown.totalPaise > 0;
  const plan = buildInstalmentPlan({
    totalPaise: breakdown.totalPaise,
    config: usePartPayment
      ? context.config
      : { ...context.config, payments: { ...context.config.payments, partPaymentAllowed: false } },
    startDate: new Date(),
  });
  assertPlanBalances(plan);

  const initialStatus =
    context.config.enrollment.approval === 'REQUIRED' ? 'PENDING_APPROVAL' : 'PENDING_PAYMENT';

  const membership = await prisma.$transaction(async (tx) => {
    // One player, one open membership in a batch, even for two taps at once.
    await tx.$queryRaw`SELECT "id" FROM "player_profiles" WHERE "id" = ${input.playerProfileId} FOR UPDATE`;
    const open = await tx.membership.count({
      where: {
        playerProfileId: input.playerProfileId,
        batchId: input.batchId,
        status: { in: [...HOLDING] },
      },
    });
    if (open > 0) throw ApiError.conflict('This player has already joined that batch.');
    await claimBatchPlace(tx, input.batchId, input.playerProfileId);

    const created = await tx.membership.create({
      data: {
        playerProfileId: input.playerProfileId,
        packageId: input.packageId,
        batchId: input.batchId,
        status: initialStatus,
        totalPaise: breakdown.totalPaise,
        paidPaise: 0,
        carryoverPaise: breakdown.creditAppliedPaise,
        isPartPayment: usePartPayment,
        creditsTotal: packageRow.creditSessions,
        creditsRemaining: packageRow.creditSessions,
        addOnLines: {
          create: breakdown.lines
            .filter((line) => line.kind === 'ADDON')
            .map((line) => ({ name: line.label, pricePaise: line.amountPaise })),
        },
        instalments: {
          create: plan.entries.map((entry) => ({
            sequence: entry.sequence,
            amountPaise: entry.amountPaise,
            dueDate: entry.dueDate,
            label: plan.entries.length > 1 ? `Instalment ${entry.sequence}` : packageRow.tierName,
            // Nothing to collect, for example when wallet credit covers it all.
            paidAt: entry.amountPaise === 0 ? new Date() : null,
          })),
        },
      },
    });

    // Debit the wallet inside the same transaction as the credit line on the
    // membership, so the two can never disagree.
    if (breakdown.creditAppliedPaise > 0) {
      const updated = await tx.account.update({
        where: { id: input.accountId },
        data: { walletBalancePaise: { decrement: breakdown.creditAppliedPaise } },
        select: { walletBalancePaise: true },
      });
      if (updated.walletBalancePaise < 0) {
        throw ApiError.conflict('Wallet balance changed while checking out. Try again.');
      }
      await tx.walletEntry.create({
        data: {
          accountId: input.accountId,
          amountPaise: -breakdown.creditAppliedPaise,
          reason: 'applied_to_membership',
          membershipId: created.id,
          balanceAfterPaise: updated.walletBalancePaise,
        },
      });
    }

    await tx.waitlistEntry.updateMany({
      where: {
        batchId: input.batchId,
        playerProfileId: input.playerProfileId,
        removedAt: null,
      },
      data: { removedAt: new Date() },
    });
    await activateIfPaid(tx, created.id);
    return tx.membership.findUniqueOrThrow({ where: { id: created.id } });
  });
  if (membership.status === 'ACTIVE') await syncBatchThread(membership.batchId);
  if (membership.status === 'PENDING_APPROVAL') await tellOwnerAboutRequest(input);

  await audit({
    action: 'membership.created',
    entityType: 'Membership',
    entityId: membership.id,
    actorAccountId: input.accountId,
    metadata: {
      playerProfileId: input.playerProfileId,
      batchId: input.batchId,
      packageId: input.packageId,
      totalPaise: breakdown.totalPaise,
      isPartPayment: usePartPayment,
      creditApplied: breakdown.creditAppliedPaise,
    },
    context: input.context,
  });

  return {
    membershipId: membership.id,
    status: membership.status,
    totalPaise: breakdown.totalPaise,
    instalmentCount: plan.entries.length,
    decision: await currentStep(input),
  };
}

async function tellOwnerAboutRequest({ clubId, playerProfileId }: EnrollmentIntentInput) {
  const [club, player] = await Promise.all([
    prisma.club.findUniqueOrThrow({ where: { id: clubId }, select: { ownerAccountId: true } }),
    prisma.playerProfile.findUniqueOrThrow({
      where: { id: playerProfileId },
      select: { fullName: true },
    }),
  ]);
  await notify({
    accountId: club.ownerAccountId,
    type: 'GENERIC',
    title: 'A new player wants to join',
    body: `${player.fullName} is waiting for your approval.`,
    data: { clubId },
  });
}

/** Spec 2.7 / 3.7: join the queue when the batch is full. */
export async function joinWaitlist(params: {
  playerProfileId: string;
  clubId: string;
  batchId: string;
  packageId?: string;
  accountId: string;
  context?: AuditContext;
}): Promise<{ position: number }> {
  const context = await buildEnrollmentContext({
    playerProfileId: params.playerProfileId,
    clubId: params.clubId,
    batchId: params.batchId,
  });
  assertActionAllowed(context, 'JOIN_WAITLIST');

  const entry = await prisma.$transaction(async (tx) => {
    // Two people joining at once must not get the same position.
    await tx.$queryRaw`SELECT "id" FROM "batches" WHERE "id" = ${params.batchId} FOR UPDATE`;
    const last = await tx.waitlistEntry.findFirst({
      where: { batchId: params.batchId, removedAt: null },
      orderBy: { position: 'desc' },
      select: { position: true },
    });

    return tx.waitlistEntry.upsert({
      where: {
        batchId_playerProfileId: {
          batchId: params.batchId,
          playerProfileId: params.playerProfileId,
        },
      },
      create: {
        batchId: params.batchId,
        playerProfileId: params.playerProfileId,
        packageId: params.packageId,
        position: (last?.position ?? 0) + 1,
      },
      update: {
        removedAt: null,
        promotedAt: null,
        position: (last?.position ?? 0) + 1,
        packageId: params.packageId,
      },
    });
  });

  await audit({
    action: 'waitlist.joined',
    entityType: 'WaitlistEntry',
    entityId: entry.id,
    actorAccountId: params.accountId,
    metadata: { batchId: params.batchId, playerProfileId: params.playerProfileId, position: entry.position },
    context: params.context,
  });

  return { position: entry.position };
}

/**
 * Tells somebody on the waitlist that a place is theirs for the next two days.
 * The place is kept for them until then.
 */
export async function promoteFromWaitlist(params: {
  waitlistEntryId: string;
  actorAccountId?: string;
  context?: AuditContext;
}): Promise<void> {
  const entry = await prisma.$transaction(async (tx) => {
    const found = await tx.waitlistEntry.findUnique({
      where: { id: params.waitlistEntryId },
      include: {
        batch: { select: { id: true, name: true, clubId: true } },
        playerProfile: { select: { id: true, accountId: true, fullName: true } },
      },
    });
    if (!found || found.removedAt) throw ApiError.notFound('Waitlist entry');
    await tx.$queryRaw`SELECT "id" FROM "batches" WHERE "id" = ${found.batchId} FOR UPDATE`;
    if ((await freePlaces(tx, found.batchId, found.playerProfileId)) <= 0) {
      throw new ApiError('BATCH_AT_CAPACITY', 'There is still no free place in that batch.');
    }
    await tx.waitlistEntry.update({ where: { id: found.id }, data: { promotedAt: new Date() } });
    return found;
  });

  await notify({
    accountId: entry.playerProfile.accountId,
    playerProfileId: entry.playerProfile.id,
    type: 'WAITLIST_PROMOTED',
    title: 'A place has opened up',
    body: `${entry.playerProfile.fullName} can now join ${entry.batch.name}. We are keeping the place for two days.`,
    data: { batchId: entry.batch.id, clubId: entry.batch.clubId, playerId: entry.playerProfile.id },
  });
  await audit({
    action: 'waitlist.promoted',
    entityType: 'WaitlistEntry',
    entityId: entry.id,
    actorAccountId: params.actorAccountId,
    metadata: { batchId: entry.batch.id, playerProfileId: entry.playerProfile.id },
    context: params.context,
  });
}

async function freePlaces(tx: Prisma.TransactionClient, batchId: string, exceptPlayerId = '') {
  const batch = await tx.batch.findUniqueOrThrow({
    where: { id: batchId },
    select: {
      capacity: true,
      activeCount: true,
      isActive: true,
      _count: {
        select: {
          waitlist: {
            where: {
              removedAt: null,
              promotedAt: { gt: promotedSince() },
              playerProfileId: { not: exceptPlayerId },
            },
          },
        },
      },
    },
  });
  return batch.isActive ? batch.capacity - batch.activeCount - batch._count.waitlist : 0;
}

/** Offers free places to the front of the queue. Call it when a place opens. */
export async function offerFreePlaces(batchId: string): Promise<number> {
  // Whoever did not answer in time makes way for the next in line.
  await prisma.waitlistEntry.updateMany({
    where: { batchId, removedAt: null, promotedAt: { lte: promotedSince() } },
    data: { removedAt: new Date() },
  });
  const free = await freePlaces(prisma, batchId);
  if (free <= 0) return 0;
  const next = await prisma.waitlistEntry.findMany({
    where: { batchId, removedAt: null, promotedAt: null },
    orderBy: { position: 'asc' },
    take: free,
    select: { id: true },
  });
  for (const { id } of next) await promoteFromWaitlist({ waitlistEntryId: id });
  return next.length;
}

/** A family asks the club to choose a batch. */
export async function requestPlacement(params: {
  playerProfileId: string;
  clubId: string;
  note?: string;
}): Promise<void> {
  const { note, ...who } = params;
  const context = await buildEnrollmentContext(who);
  assertActionAllowed(context, 'REQUEST_PLACEMENT');
  await prisma.placementRequest.upsert({
    where: { clubId_playerProfileId: who },
    create: { ...who, note },
    update: { note },
  });
  const [club, player] = await Promise.all([
    prisma.club.findUniqueOrThrow({
      where: { id: who.clubId },
      select: { ownerAccountId: true },
    }),
    prisma.playerProfile.findUniqueOrThrow({
      where: { id: who.playerProfileId },
      select: { fullName: true },
    }),
  ]);
  await notify({
    accountId: club.ownerAccountId,
    type: 'GENERIC',
    title: 'A player needs a batch',
    body: `${player.fullName} would like to join. Choose their batch.`,
    data: { clubId: who.clubId },
  });
}

/** The club chooses the batch. The family then joins it from the app. */
export async function placePlayer(
  actor: Actor,
  requestId: string,
  input: { batchId: string; packageId?: string },
  context?: AuditContext,
): Promise<void> {
  const request = await prisma.placementRequest.findUnique({
    where: { id: requestId },
    include: { playerProfile: { select: { id: true, accountId: true, fullName: true } } },
  });
  if (!request) throw ApiError.notFound('Request');
  assertClubOwner(actor, request.clubId);
  const batch = await prisma.batch.findFirst({
    where: { id: input.batchId, clubId: request.clubId, isActive: true },
  });
  if (!batch) throw ApiError.badRequest('Choose one of this club’s batches.');
  if (input.packageId) {
    const pkg = await prisma.package.findFirst({
      where: {
        id: input.packageId,
        clubId: request.clubId,
        isActive: true,
        mode: batch.mode,
        OR: [{ batchId: null }, { batchId: batch.id }],
      },
    });
    if (!pkg) throw ApiError.badRequest(`That package is not for ${batch.name}.`);
  }
  await prisma.placementRequest.update({
    where: { id: requestId },
    data: { batchId: batch.id, packageId: input.packageId ?? null, placedAt: new Date() },
  });
  await notify({
    accountId: request.playerProfile.accountId,
    playerProfileId: request.playerProfile.id,
    type: 'ENROLLMENT_APPROVED',
    title: 'Your batch is ready',
    body: `${request.playerProfile.fullName} can join ${batch.name}. Open the club to finish.`,
    data: { clubId: request.clubId, batchId: batch.id, playerId: request.playerProfile.id },
  });
  await audit({
    action: 'player.placed',
    entityType: 'PlayerProfile',
    entityId: request.playerProfile.id,
    actorAccountId: actor.accountId,
    metadata: { clubId: request.clubId, batchId: batch.id },
    context,
  });
}

export async function removeFromWaitlist(actor: Actor, entryId: string): Promise<void> {
  const entry = await prisma.waitlistEntry.findUnique({
    where: { id: entryId },
    include: { batch: { select: { clubId: true } } },
  });
  if (!entry) throw ApiError.notFound('Waitlist entry');
  assertClubOwner(actor, entry.batch.clubId);
  await prisma.waitlistEntry.update({ where: { id: entryId }, data: { removedAt: new Date() } });
  await audit({
    action: 'waitlist.removed',
    entityType: 'WaitlistEntry',
    entityId: entryId,
    actorAccountId: actor.accountId,
  });
  await offerFreePlaces(entry.batchId);
}

/** Books a trial class for a player who has one left. */
export async function bookTrial(params: {
  playerProfileId: string;
  clubId: string;
  batchId: string;
  packageId?: string;
  sessionId: string;
}): Promise<{ trialId: string; startsAt: Date }> {
  const context = await buildEnrollmentContext(params);
  const decision = resolveEnrollmentStep(context);
  // The offer comes after choosing a package, but a trial does not need one.
  if (!context.config.enrollment.trialClassEnabled || context.trialUsed) {
    throw ApiError.policyViolation('There is no trial class left for this player.');
  }
  if (!['TRIAL_AVAILABLE', 'SELECT_PACKAGE'].includes(decision.step)) {
    throw ApiError.conflict(decision.reason);
  }
  const session = await prisma.session.findFirst({
    where: {
      id: params.sessionId,
      batchId: context.batch!.id,
      status: 'SCHEDULED',
      startsAt: { gt: new Date() },
    },
  });
  if (!session) throw ApiError.conflict('That session is no longer open. Choose another.');
  const trial = await prisma.trialClass.upsert({
    where: {
      playerProfileId_sessionId: {
        playerProfileId: params.playerProfileId,
        sessionId: session.id,
      },
    },
    create: {
      playerProfileId: params.playerProfileId,
      batchId: session.batchId,
      sessionId: session.id,
    },
    update: { status: 'BOOKED' },
  });
  return { trialId: trial.id, startsAt: session.startsAt };
}

/** The owner's yes or no to a player who wants to join. */
export async function answerApplication(
  actor: Actor,
  input: { membershipId: string; approve: boolean; reason?: string },
  context?: AuditContext,
) {
  const membership = await prisma.membership.findUnique({
    where: { id: input.membershipId },
    select: { batch: { select: { clubId: true } } },
  });
  if (!membership) throw ApiError.notFound('Membership');
  assertClubOwner(actor, membership.batch.clubId);
  return decideApproval({ ...input, actorAccountId: actor.accountId, context });
}

async function decideApproval(params: {
  membershipId: string;
  approve: boolean;
  actorAccountId: string;
  reason?: string;
  context?: AuditContext;
}): Promise<{ status: string }> {
  const membership = await prisma.membership.findUnique({
    where: { id: params.membershipId },
    select: { id: true, status: true, batchId: true, paidPaise: true, approvedAt: true, playerProfile: { select: { accountId: true, id: true, fullName: true } } },
  });

  if (!membership) throw ApiError.notFound('Membership');
  if (membership.status !== 'PENDING_APPROVAL') {
    throw ApiError.conflict(`This membership is ${membership.status.toLowerCase()}, not awaiting approval.`);
  }

  const updated = await prisma.$transaction(async (tx) => {
    if (!params.approve) {
      // Hand the place back so the batch does not stay artificially full.
      await releaseBatchPlace(tx, membership.batchId);
      const paid = await tx.payment.findMany({
        where: { membershipId: membership.id, status: 'SUCCEEDED', type: { not: 'REFUND' } },
      });
      for (const payment of paid) await refundLater(tx, payment, 'The club did not approve it');
      await returnWalletCredit(tx, membership.id);
      return tx.membership.update({
        where: { id: membership.id },
        data: {
          status: 'CANCELLED',
          cancelledAt: new Date(),
          cancellationReason: params.reason ?? 'Not approved by the club.',
        },
      });
    }

    await tx.membership.update({
      where: { id: membership.id },
      data: { status: 'PENDING_PAYMENT', approvedAt: new Date() },
    });
    await activateIfPaid(tx, membership.id);
    return tx.membership.findUniqueOrThrow({ where: { id: membership.id } });
  });
  await syncBatchThread(membership.batchId);
  if (!params.approve) await offerFreePlaces(membership.batchId);

  await notify({
    accountId: membership.playerProfile.accountId,
    playerProfileId: membership.playerProfile.id,
    type: 'ENROLLMENT_APPROVED',
    title: params.approve ? 'You are in' : 'The club said no',
    body: params.approve
      ? `The club has approved ${membership.playerProfile.fullName}.${updated.status === 'PENDING_PAYMENT' ? ' Pay the fee to start.' : ''}`
      : `The club could not take ${membership.playerProfile.fullName}. ${params.reason ?? ''}`.trim(),
    data: { membershipId: membership.id },
  });

  await audit({
    action: params.approve ? 'membership.approved' : 'membership.rejected',
    entityType: 'Membership',
    entityId: membership.id,
    actorAccountId: params.actorAccountId,
    metadata: { reason: params.reason },
    context: params.context,
  });

  return { status: updated.status };
}
