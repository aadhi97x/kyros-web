/**
 * Taking money.
 *
 * Three ways in, one way through:
 *   - online, through the gateway, confirmed by its signed message;
 *   - the payer says they paid by UPI, bank or cash, and the club or venue
 *     confirms it;
 *   - staff record a payment they received.
 * All of them end in `settlePayment`, which applies a payment exactly once.
 *
 * The amount is always worked out here from what is owed, never sent in.
 */

import { z } from 'zod';
import { Prisma, type Payment, type PaymentMethod, type PaymentType } from '@prisma/client';
import { prisma } from '@/lib/db';
import { ApiError } from '@/lib/api/errors';
import { audit, type AuditContext } from '@/lib/audit';
import { notify } from '@/lib/notify';
import { assertClubOwner, assertVenueOwner } from '@/lib/auth/rbac';
import type { Actor } from '@/lib/auth/session';
import { env } from '@/lib/env';
import { showDateTime } from '@/lib/ist';
import { payAtGround } from '../venue/service';
import { syncBatchThread } from '../chat/service';
import { activateIfPaid } from '../membership/places';
import { createOrder, onlinePaymentsOn, payLink } from './gateway';
import { commissionForBooking, formatInr } from './pricing';

// ---------------------------------------------------------------------------
// What is being paid for
// ---------------------------------------------------------------------------

const targetFields = {
  instalmentId: z.string().min(1).optional(),
  bookingId: z.string().min(1).optional(),
  demoBookingId: z.string().min(1).optional(),
};
const oneTarget = (input: { instalmentId?: string; bookingId?: string; demoBookingId?: string }) =>
  [input.instalmentId, input.bookingId, input.demoBookingId].filter(Boolean).length === 1;

const directMethod = z.enum(['UPI', 'CASH', 'BANK_TRANSFER']);
const reference = z
  .string()
  .trim()
  .max(60)
  .transform((text) => text || undefined)
  .optional();

export const paySchema = z
  .object({ ...targetFields, method: z.enum(['ONLINE', ...directMethod.options]), reference })
  .refine(oneTarget, 'Say what is being paid for.');

export const recordPaymentSchema = z
  .object({ ...targetFields, method: directMethod, reference, note: z.string().trim().max(200).optional() })
  .refine(oneTarget, 'Say what is being paid for.');

interface Owed {
  key: string;
  type: PaymentType;
  amountPaise: number;
  accountId: string;
  label: string;
  clubId?: string;
  venueId?: string;
  membershipId?: string;
  instalmentId?: string;
  bookingId?: string;
  demoBookingId?: string;
  payee: { name: string; upiId: string | null; upiName: string | null; acceptsCash: boolean };
}

const payeeSelect = { name: true, upiId: true, upiName: true, acceptsCash: true } as const;

/** What is owed, by whom and to whom. Refuses anything already paid or ended. */
async function whatIsOwed(target: {
  instalmentId?: string;
  bookingId?: string;
  demoBookingId?: string;
}): Promise<Owed> {
  if (target.instalmentId) {
    const row = await prisma.instalment.findUnique({
      where: { id: target.instalmentId },
      include: {
        membership: {
          include: {
            playerProfile: { select: { accountId: true, fullName: true } },
            package: { select: { tierName: true, billingType: true } },
            batch: { select: { clubId: true, club: { select: payeeSelect } } },
          },
        },
      },
    });
    if (!row) throw ApiError.notFound('That amount');
    if (row.paidAt) throw ApiError.conflict('That has already been paid.');
    const { membership } = row;
    if (['CANCELLED', 'EXPIRED'].includes(membership.status)) {
      throw ApiError.conflict('That membership has ended, so nothing is owed on it.');
    }
    const types = {
      RENEWAL: 'RENEWAL',
      UPGRADE: 'UPGRADE',
      CREDITS: 'CREDIT_PACK',
      INSTALMENT: membership.isPartPayment ? 'INSTALMENT' : 'MEMBERSHIP_FEE',
    } as const;
    return {
      key: `instalment:${row.id}`,
      type: types[row.kind],
      amountPaise: row.amountPaise,
      accountId: membership.playerProfile.accountId,
      label: `${membership.playerProfile.fullName}, ${row.label ?? membership.package.tierName}`,
      clubId: membership.batch.clubId,
      membershipId: membership.id,
      instalmentId: row.id,
      payee: membership.batch.club,
    };
  }

  if (target.bookingId) {
    const booking = await prisma.booking.findUnique({
      where: { id: target.bookingId },
      include: { venue: { select: payeeSelect } },
    });
    if (!booking) throw ApiError.notFound('Booking');
    const held = booking.status === 'HELD' && booking.holdExpiresAt && booking.holdExpiresAt > new Date();
    if (!held && booking.status !== 'CONFIRMED') {
      throw new ApiError('SLOT_UNAVAILABLE', 'That booking has run out. Pick the slot again.');
    }
    const paid = await prisma.payment.count({
      where: { bookingId: booking.id, status: 'SUCCEEDED', type: 'TURF_BOOKING' },
    });
    if (paid > 0) throw ApiError.conflict('That has already been paid.');
    return {
      key: `booking:${booking.id}`,
      type: 'TURF_BOOKING',
      amountPaise: booking.amountPaise,
      accountId: booking.bookedByAccountId,
      label: `Turf, ${showDateTime(booking.startsAt)}`,
      venueId: booking.venueId,
      bookingId: booking.id,
      payee: booking.venue,
    };
  }

  const demo = await prisma.demoBooking.findUnique({
    where: { id: target.demoBookingId },
    include: {
      club: { select: payeeSelect },
      playerProfile: { select: { fullName: true } },
      payments: { where: { status: 'SUCCEEDED' }, select: { id: true } },
    },
  });
  if (!demo) throw ApiError.notFound('Demo booking');
  if (demo.payments.length > 0) throw ApiError.conflict('That has already been paid.');
  if (demo.feePaise <= 0 || demo.status === 'CANCELLED') {
    throw ApiError.conflict('Nothing is owed for that demo.');
  }
  return {
    key: `demo:${demo.id}`,
    type: 'DEMO_FEE',
    amountPaise: demo.feePaise,
    accountId: demo.accountId,
    label: `${demo.playerProfile.fullName}, demo session`,
    clubId: demo.clubId,
    demoBookingId: demo.id,
    payee: demo.club,
  };
}

const columns = (owed: Owed) => ({
  accountId: owed.accountId,
  type: owed.type,
  amountPaise: owed.amountPaise,
  commissionPaise:
    owed.type === 'TURF_BOOKING'
      ? commissionForBooking(owed.amountPaise, env().PLATFORM_COMMISSION_BPS).commissionPaise
      : 0,
  clubId: owed.clubId,
  venueId: owed.venueId,
  membershipId: owed.membershipId,
  instalmentId: owed.instalmentId,
  bookingId: owed.bookingId,
  demoBookingId: owed.demoBookingId,
});

const targetOf = (owed: Owed): Prisma.PaymentWhereInput => ({
  type: owed.type,
  instalmentId: owed.instalmentId ?? null,
  bookingId: owed.bookingId ?? null,
  demoBookingId: owed.demoBookingId ?? null,
});

/** The ways an amount can be paid, for the payment screen. */
export async function paymentOptions(
  actor: Actor,
  target: { instalmentId?: string; bookingId?: string; demoBookingId?: string },
) {
  const owed = await whatIsOwed(target);
  if (owed.accountId !== actor.accountId) throw ApiError.forbidden('That belongs to another account.');
  const waiting = await prisma.payment.findFirst({
    where: { ...targetOf(owed), status: 'PENDING' },
    select: { method: true, reference: true, claimedAt: true },
  });
  const lastRefused = await prisma.payment.findFirst({
    where: { ...targetOf(owed), status: 'FAILED' },
    orderBy: { updatedAt: 'desc' },
    select: { failureReason: true },
  });
  const { payee } = owed;
  const upi = payee.upiId
    ? {
        id: payee.upiId,
        name: payee.upiName ?? payee.name,
        link: `upi://pay?${new URLSearchParams({
          pa: payee.upiId,
          pn: payee.upiName ?? payee.name,
          am: (owed.amountPaise / 100).toFixed(2),
          cu: 'INR',
          tn: owed.label.slice(0, 50),
        })}`,
      }
    : null;
  return {
    label: owed.label,
    payeeName: payee.name,
    amountPaise: owed.amountPaise,
    online: onlinePaymentsOn(),
    upi,
    cash: payee.acceptsCash,
    waiting,
    refusedReason: waiting ? null : (lastRefused?.failureReason ?? null),
  };
}

// ---------------------------------------------------------------------------
// Paying
// ---------------------------------------------------------------------------

/**
 * The payer starts a payment. Online, this answers with the checkout page.
 * Otherwise it tells the club or venue that the money is on its way.
 */
export async function startPayment(
  actor: Actor,
  input: z.infer<typeof paySchema>,
  context?: AuditContext,
) {
  const owed = await whatIsOwed(input);
  if (owed.accountId !== actor.accountId) throw ApiError.forbidden('That belongs to another account.');

  const online = input.method === 'ONLINE';
  if (online && !onlinePaymentsOn()) {
    throw ApiError.badRequest('Online payment is not switched on yet. Pay the club directly.');
  }
  if (input.method === 'UPI' && !owed.payee.upiId) {
    throw ApiError.badRequest(`${owed.payee.name} has not added a UPI ID.`);
  }
  if (input.method === 'CASH' && !owed.payee.acceptsCash) {
    throw ApiError.badRequest(`${owed.payee.name} does not take cash.`);
  }

  // One open payment for each thing owed: the key counts only refused tries, so
  // a retry, or two taps at once, land on the same row.
  const refused = await prisma.payment.count({ where: { ...targetOf(owed), status: 'FAILED' } });
  const idempotencyKey = `${owed.key}:${online ? 'online' : 'direct'}:${refused}`;
  let payment = await prisma.payment.findUnique({ where: { idempotencyKey } });
  const isNew = payment === null;

  if (!payment) {
    try {
      payment = await prisma.payment.create({
        data: {
          ...columns(owed),
          idempotencyKey,
          ...(input.method === 'ONLINE'
            ? { status: 'CREATED', gateway: 'razorpay' }
            : {
                status: 'PENDING',
                method: input.method,
                reference: input.reference,
                claimedAt: new Date(),
              }),
        },
      });
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') throw error;
      payment = await prisma.payment.findUniqueOrThrow({ where: { idempotencyKey } });
    }
  }

  if (isNew) {
    await audit({
      action: 'payment.created',
      entityType: 'Payment',
      entityId: payment.id,
      actorAccountId: actor.accountId,
      metadata: { type: payment.type, amountPaise: payment.amountPaise, method: input.method },
      context,
    });
    // The slot must still be there when the venue looks at the payment.
    if (!online && payment.bookingId) {
      await prisma.booking.updateMany({
        where: { id: payment.bookingId, status: 'HELD' },
        data: { holdExpiresAt: await answerBy(payment.bookingId) },
      });
      if (input.method === 'CASH') await payAtGround(payment.bookingId);
    }
    if (!online) await tellPayee(payment, actor.name);
  }

  if (online && !payment.gatewayOrderId && payment.status === 'CREATED') {
    const gatewayOrderId = await createOrder(payment.id, payment.amountPaise);
    await prisma.payment.updateMany({
      where: { id: payment.id, gatewayOrderId: null },
      data: { gatewayOrderId },
    });
  }

  return {
    paymentId: payment.id,
    status: payment.status,
    amountPaise: payment.amountPaise,
    checkoutUrl: online ? payLink(payment.id) : null,
  };
}

/** A turf has twelve hours to answer, but never beyond the start of the game. */
async function answerBy(bookingId: string): Promise<Date> {
  const { startsAt } = await prisma.booking.findUniqueOrThrow({ where: { id: bookingId } });
  return new Date(Math.min(startsAt.getTime(), Date.now() + 12 * 3_600_000));
}

async function tellPayee(payment: Payment, payerName: string): Promise<void> {
  const ownerId = payment.clubId
    ? (await prisma.club.findUnique({ where: { id: payment.clubId } }))?.ownerAccountId
    : (await prisma.venue.findUnique({ where: { id: payment.venueId! } }))?.ownerAccountId;
  if (!ownerId) return;
  await notify({
    accountId: ownerId,
    type: 'GENERIC',
    title: payment.method === 'CASH' ? 'A cash payment is coming' : 'A payment to confirm',
    body:
      payment.method === 'CASH'
        ? `${payerName} will pay ${formatInr(payment.amountPaise)} in cash.`
        : `${payerName} says they paid ${formatInr(payment.amountPaise)}${payment.reference ? ` (reference ${payment.reference})` : ''}.`,
    data: {
      paymentId: payment.id,
      ...(payment.clubId ? { clubId: payment.clubId } : { venueId: payment.venueId! }),
    },
  });
}

// ---------------------------------------------------------------------------
// The club's or venue's side
// ---------------------------------------------------------------------------

function assertReceives(actor: Actor, money: { clubId?: string | null; venueId?: string | null }): void {
  if (money.clubId) assertClubOwner(actor, money.clubId);
  else if (money.venueId) assertVenueOwner(actor, money.venueId);
  else throw ApiError.forbidden('That payment is not yours to confirm.');
}

async function paymentToManage(actor: Actor, paymentId: string): Promise<Payment> {
  const payment = await prisma.payment.findUnique({ where: { id: paymentId } });
  if (!payment) throw ApiError.notFound('Payment');
  assertReceives(actor, payment);
  return payment;
}

/** The money has arrived. Also marks a refund as handed over. */
export async function confirmPayment(
  actor: Actor,
  paymentId: string,
  input: { method?: PaymentMethod; reference?: string } = {},
  context?: AuditContext,
) {
  const payment = await paymentToManage(actor, paymentId);
  if (payment.type === 'REFUND') return confirmRefund(actor, payment, input, context);
  if (payment.status !== 'PENDING') {
    throw ApiError.conflict('That payment is not waiting to be confirmed.');
  }
  return settlePayment({
    paymentId,
    method: payment.method ?? undefined,
    confirmedByAccountId: actor.accountId,
    context,
  });
}

async function confirmRefund(
  actor: Actor,
  payment: Payment,
  input: { method?: PaymentMethod; reference?: string },
  context?: AuditContext,
) {
  const { count } = await prisma.payment.updateMany({
    where: { id: payment.id, status: 'CREATED' },
    data: {
      status: 'SUCCEEDED',
      method: input.method ?? 'UPI',
      reference: input.reference,
      paidAt: new Date(),
      confirmedByAccountId: actor.accountId,
    },
  });
  if (count === 0) throw ApiError.conflict('That refund is already marked as paid.');
  await notify({
    accountId: payment.accountId,
    type: 'GENERIC',
    title: 'Refund sent',
    body: `${formatInr(payment.amountPaise)} has been returned to you${input.reference ? ` (reference ${input.reference})` : ''}.`,
    data: { paymentId: payment.id },
  });
  await audit({
    action: 'payment.refunded',
    entityType: 'Payment',
    entityId: payment.id,
    actorAccountId: actor.accountId,
    metadata: { amountPaise: payment.amountPaise, reference: input.reference },
    context,
  });
  return { status: 'SUCCEEDED', alreadySettled: false };
}

/** The money never arrived. What it was for stays owed. */
export async function rejectPayment(
  actor: Actor,
  paymentId: string,
  reason: string,
  context?: AuditContext,
): Promise<void> {
  const payment = await paymentToManage(actor, paymentId);
  const { count } = await prisma.payment.updateMany({
    where: { id: payment.id, status: 'PENDING' },
    data: { status: 'FAILED', failureReason: reason, confirmedByAccountId: actor.accountId },
  });
  if (count === 0) throw ApiError.conflict('That payment is not waiting to be confirmed.');
  await notify({
    accountId: payment.accountId,
    type: 'PAYMENT_REMINDER',
    title: 'Payment not found',
    body: `Your payment of ${formatInr(payment.amountPaise)} could not be confirmed. ${reason}`.trim(),
    data: { paymentId: payment.id },
  });
  await audit({
    action: 'payment.failed',
    entityType: 'Payment',
    entityId: payment.id,
    actorAccountId: actor.accountId,
    metadata: { reason },
    context,
  });
}

/** Staff took the money themselves, at the ground or by transfer. */
export async function recordPayment(
  actor: Actor,
  input: z.infer<typeof recordPaymentSchema>,
  context?: AuditContext,
) {
  const owed = await whatIsOwed(input);
  assertReceives(actor, owed);

  // If the payer had already said so, this is that payment.
  const waiting = await prisma.payment.findFirst({
    where: { ...targetOf(owed), status: 'PENDING' },
    select: { id: true },
  });
  const payment =
    waiting ??
    (await prisma.payment.upsert({
      where: { idempotencyKey: `${owed.key}:recorded` },
      create: {
        ...columns(owed),
        status: 'CREATED',
        idempotencyKey: `${owed.key}:recorded`,
        note: input.note,
      },
      update: { note: input.note },
      select: { id: true },
    }));
  return settlePayment({
    paymentId: payment.id,
    method: input.method,
    reference: input.reference,
    confirmedByAccountId: actor.accountId,
    context,
  });
}

// ---------------------------------------------------------------------------
// Settling
// ---------------------------------------------------------------------------

/**
 * Mark a payment as received and apply it. Safe to call twice: gateways repeat
 * their messages, and two people may press Confirm. Only the call that changes
 * the status applies anything.
 */
export async function settlePayment(input: {
  paymentId: string;
  method?: PaymentMethod;
  gatewayPaymentId?: string;
  reference?: string;
  confirmedByAccountId?: string;
  context?: AuditContext;
}): Promise<{ status: string; alreadySettled: boolean; membershipStatus?: string }> {
  const payment = await prisma.payment.findUnique({ where: { id: input.paymentId } });
  if (!payment) throw ApiError.notFound('Payment');

  const outcome = await prisma.$transaction(async (tx) => {
    const { count } = await tx.payment.updateMany({
      where: { id: payment.id, status: { not: 'SUCCEEDED' }, type: { not: 'REFUND' } },
      data: {
        status: 'SUCCEEDED',
        failureReason: null,
        paidAt: new Date(),
        gatewayPaymentId: input.gatewayPaymentId,
        confirmedByAccountId: input.confirmedByAccountId,
        ...(input.method ? { method: input.method } : {}),
        ...(input.reference ? { reference: input.reference } : {}),
      },
    });
    if (count === 0) return null;
    return {
      membership: payment.instalmentId ? await applyInstalment(tx, payment) : null,
      booking: payment.bookingId ? await applyBooking(tx, payment) : null,
    };
  });
  if (!outcome) return { status: 'SUCCEEDED', alreadySettled: true };

  const { membership, booking } = outcome;
  for (const batchId of membership?.batchIds ?? []) await syncBatchThread(batchId);
  await notify({
    accountId: payment.accountId,
    playerProfileId: membership?.playerProfileId,
    type: booking ? 'BOOKING_CONFIRMED' : 'GENERIC',
    title: booking ? 'Turf booked' : membership?.started ? 'Membership started' : 'Payment received',
    body: `${formatInr(payment.amountPaise)} received.${
      membership?.started ? ` ${membership.playerName} can now train with ${membership.batchName}.` : ''
    }`,
    data: {
      paymentId: payment.id,
      ...(payment.membershipId ? { membershipId: payment.membershipId } : {}),
      ...(payment.bookingId ? { bookingId: payment.bookingId } : {}),
    },
  });
  await audit({
    action: 'payment.succeeded',
    entityType: 'Payment',
    entityId: payment.id,
    actorAccountId: input.confirmedByAccountId ?? payment.accountId,
    metadata: {
      amountPaise: payment.amountPaise,
      type: payment.type,
      membershipId: payment.membershipId,
      bookingId: payment.bookingId,
    },
    context: input.context,
  });
  return { status: 'SUCCEEDED', alreadySettled: false, membershipStatus: membership?.status };
}

async function applyInstalment(tx: Prisma.TransactionClient, payment: Payment) {
  const { count } = await tx.instalment.updateMany({
    where: { id: payment.instalmentId!, paidAt: null },
    data: { paidAt: new Date(), paymentId: payment.id, overdue: false },
  });
  // Paid twice, say online and in cash. Keep the record and return the money.
  if (count === 0) {
    await refundLater(tx, payment, 'Paid twice');
    return null;
  }
  const charge = await tx.instalment.findUniqueOrThrow({ where: { id: payment.instalmentId! } });
  const before = await tx.membership.findUniqueOrThrow({ where: { id: charge.membershipId } });
  if (['CANCELLED', 'EXPIRED'].includes(before.status)) {
    await refundLater(tx, payment, 'The membership had already ended');
    return null;
  }

  // The first order was counted in the total when it was made. Everything after
  // it counts once it is paid.
  const extra = charge.kind === 'INSTALMENT' ? 0 : payment.amountPaise;
  const target =
    charge.kind === 'UPGRADE' && charge.targetPackageId
      ? await tx.package.findUnique({ where: { id: charge.targetPackageId } })
      : null;
  const moved = target?.batchId && target.batchId !== before.batchId ? target.batchId : null;
  if (moved) {
    // The place was taken when the upgrade was asked for; the old one is free now.
    await tx.$executeRaw`
      UPDATE "batches" SET "activeCount" = GREATEST("activeCount" - 1, 0) WHERE "id" = ${before.batchId}
    `;
  }
  await tx.membership.update({
    where: { id: before.id },
    data: {
      paidPaise: { increment: payment.amountPaise },
      totalPaise: { increment: extra },
      ...(charge.kind === 'RENEWAL'
        ? { currentPeriodStart: charge.periodStart, currentPeriodEnd: charge.periodEnd }
        : {}),
      ...(charge.kind === 'CREDITS' && charge.credits
        ? { creditsTotal: { increment: charge.credits }, creditsRemaining: { increment: charge.credits } }
        : {}),
      ...(target ? { packageId: target.id } : {}),
      ...(moved ? { batchId: moved } : {}),
    },
  });
  const started = await activateIfPaid(tx, before.id);
  const after = await tx.membership.findUniqueOrThrow({
    where: { id: before.id },
    select: {
      status: true,
      playerProfile: { select: { id: true, fullName: true } },
      batch: { select: { name: true } },
    },
  });
  return {
    status: after.status,
    started,
    playerProfileId: after.playerProfile.id,
    playerName: after.playerProfile.fullName,
    batchName: after.batch.name,
    batchIds: started || moved ? [before.batchId, ...(moved ? [moved] : [])] : [],
  };
}

async function applyBooking(tx: Prisma.TransactionClient, payment: Payment) {
  const { commissionPaise } = payment;
  // Same lock as taking a slot, so a late payment cannot revive a booking whose
  // slot has gone to somebody else.
  await tx.$queryRaw`SELECT "id" FROM "venues" WHERE "id" = ${payment.venueId} FOR UPDATE`;
  const booking = await tx.booking.findUniqueOrThrow({ where: { id: payment.bookingId! } });
  const expired = booking.status === 'EXPIRED' || booking.status === 'HELD';
  const taken =
    expired &&
    (await tx.booking.count({
      where: {
        venueId: booking.venueId,
        id: { not: booking.id },
        startsAt: { lt: booking.endsAt },
        endsAt: { gt: booking.startsAt },
        OR: [
          { status: 'CONFIRMED' },
          { status: 'HELD', holdExpiresAt: { gt: new Date() } },
        ],
      },
    })) > 0;
  if (booking.status === 'CANCELLED' || taken) {
    await tx.booking.update({
      where: { id: booking.id },
      data: { status: 'CANCELLED', cancelledAt: new Date(), cancellationReason: 'Paid too late' },
    });
    await refundLater(tx, payment, 'The slot had already gone');
    return null;
  }
  return tx.booking.update({
    where: { id: booking.id },
    data: {
      status: booking.status === 'COMPLETED' ? 'COMPLETED' : 'CONFIRMED',
      confirmedAt: booking.confirmedAt ?? new Date(),
      holdExpiresAt: null,
      commissionPaise,
      payoutPaise: booking.amountPaise - commissionPaise,
    },
  });
}

/** Puts a refund on the payee's list of money to send back. */
export async function refundLater(
  tx: Prisma.TransactionClient,
  payment: Payment,
  reason: string,
  amountPaise = payment.amountPaise,
): Promise<void> {
  await tx.payment.create({
    data: {
      accountId: payment.accountId,
      clubId: payment.clubId,
      venueId: payment.venueId,
      membershipId: payment.membershipId,
      bookingId: payment.bookingId,
      demoBookingId: payment.demoBookingId,
      type: 'REFUND',
      status: 'CREATED',
      amountPaise,
      note: reason,
      idempotencyKey: `refund:${payment.id}`,
    },
  });
}

// ---------------------------------------------------------------------------
// Lists and receipts
// ---------------------------------------------------------------------------

/** One history for the whole account, never one per child. */
export async function myPayments(accountId: string) {
  const [payments, walletEntries, account] = await Promise.all([
    prisma.payment.findMany({
      where: { accountId, NOT: { status: 'CREATED', type: { not: 'REFUND' } } },
      orderBy: { createdAt: 'desc' },
      take: 100,
      include: paymentInclude,
    }),
    prisma.walletEntry.findMany({ where: { accountId }, orderBy: { createdAt: 'desc' }, take: 50 }),
    prisma.account.findUniqueOrThrow({
      where: { id: accountId },
      select: { walletBalancePaise: true },
    }),
  ]);
  const payees = await payeeNames(payments);
  return {
    walletBalancePaise: account.walletBalancePaise,
    payments: payments.map((payment) => ({
      id: payment.id,
      type: payment.type,
      status: payment.status,
      method: payment.method,
      reference: payment.reference,
      amountPaise: payment.amountPaise,
      paidAt: payment.paidAt,
      createdAt: payment.createdAt,
      failureReason: payment.failureReason,
      payeeName: payees(payment),
      playerName:
        payment.membership?.playerProfile.fullName ?? payment.demoBooking?.playerProfile.fullName ?? null,
      receiptUrl:
        payment.status === 'SUCCEEDED'
          ? payLink(payment.id).replace('/pay/', '/receipt/')
          : null,
    })),
    walletEntries: walletEntries.map((entry) => ({
      id: entry.id,
      amountPaise: entry.amountPaise,
      description: entry.description ?? WALLET_REASONS[entry.reason] ?? 'Wallet',
      balanceAfterPaise: entry.balanceAfterPaise,
      createdAt: entry.createdAt,
    })),
  };
}

const WALLET_REASONS: Record<string, string> = {
  pause_carryover: 'Credit for paused days',
  downgrade_credit: 'Credit for changing package',
  refund: 'Refund',
  applied_to_membership: 'Used for a membership',
  topup: 'Added to the wallet',
};

export const paymentInclude = {
  account: { select: { id: true, name: true, phone: true } },
  membership: {
    select: {
      id: true,
      playerProfile: { select: { id: true, fullName: true } },
      package: { select: { tierName: true } },
      batch: { select: { id: true, name: true } },
    },
  },
  demoBooking: { select: { playerProfile: { select: { id: true, fullName: true } } } },
  booking: { select: { startsAt: true, endsAt: true, customerName: true } },
} satisfies Prisma.PaymentInclude;

async function payeeNames(payments: Array<{ clubId: string | null; venueId: string | null }>) {
  const ids = (key: 'clubId' | 'venueId') =>
    [...new Set(payments.map((payment) => payment[key]))].filter((id) => id !== null);
  const [clubs, venues] = await Promise.all([
    prisma.club.findMany({ where: { id: { in: ids('clubId') } }, select: { id: true, name: true } }),
    prisma.venue.findMany({ where: { id: { in: ids('venueId') } }, select: { id: true, name: true } }),
  ]);
  const names = new Map([...clubs, ...venues].map(({ id, name }) => [id, name]));
  return (payment: { clubId: string | null; venueId: string | null }) =>
    names.get(payment.clubId ?? payment.venueId ?? '') ?? 'Kyros';
}

// ---------------------------------------------------------------------------
// Wallet
// ---------------------------------------------------------------------------

/**
 * Credit the shared account wallet (spec 2.8).
 *
 * The `WalletEntry` ledger is the truth; `Account.walletBalancePaise` is a
 * cached running total, kept in step inside the same transaction.
 */
export async function creditWallet(params: {
  accountId: string;
  amountPaise: number;
  reason: 'pause_carryover' | 'downgrade_credit' | 'refund' | 'topup';
  description?: string;
  membershipId?: string;
  paymentId?: string;
  actorAccountId?: string;
  context?: AuditContext;
}): Promise<{ balancePaise: number }> {
  if (params.amountPaise <= 0) {
    throw ApiError.badRequest('A wallet credit must be positive.');
  }

  const balance = await prisma.$transaction(async (tx) => {
    const account = await tx.account.update({
      where: { id: params.accountId },
      data: { walletBalancePaise: { increment: params.amountPaise } },
      select: { walletBalancePaise: true },
    });

    await tx.walletEntry.create({
      data: {
        accountId: params.accountId,
        amountPaise: params.amountPaise,
        reason: params.reason,
        description: params.description,
        membershipId: params.membershipId,
        paymentId: params.paymentId,
        balanceAfterPaise: account.walletBalancePaise,
      },
    });

    return account.walletBalancePaise;
  });

  await audit({
    action: 'wallet.credited',
    entityType: 'Account',
    entityId: params.accountId,
    actorAccountId: params.actorAccountId ?? params.accountId,
    metadata: { amountPaise: params.amountPaise, reason: params.reason, balanceAfterPaise: balance },
    context: params.context,
  });

  return { balancePaise: balance };
}

/** Gives back wallet credit spent on a membership that never started. */
export async function returnWalletCredit(
  tx: Prisma.TransactionClient,
  membershipId: string,
): Promise<void> {
  const membership = await tx.membership.findUniqueOrThrow({
    where: { id: membershipId },
    select: { carryoverPaise: true, playerProfile: { select: { accountId: true } } },
  });
  if (membership.carryoverPaise <= 0) return;
  const { accountId } = membership.playerProfile;
  await tx.membership.update({ where: { id: membershipId }, data: { carryoverPaise: 0 } });
  const account = await tx.account.update({
    where: { id: accountId },
    data: { walletBalancePaise: { increment: membership.carryoverPaise } },
    select: { walletBalancePaise: true },
  });
  await tx.walletEntry.create({
    data: {
      accountId,
      membershipId,
      amountPaise: membership.carryoverPaise,
      reason: 'refund',
      description: 'Credit returned',
      balanceAfterPaise: account.walletBalancePaise,
    },
  });
}

/**
 * Sanity check for a nightly job: the cached balance must equal the ledger sum.
 * Cheap insurance against a bug that quietly gives members free money.
 */
export async function reconcileWallet(accountId: string): Promise<{
  cachedPaise: number;
  ledgerPaise: number;
  drifted: boolean;
}> {
  const [account, aggregate] = await Promise.all([
    prisma.account.findUniqueOrThrow({
      where: { id: accountId },
      select: { walletBalancePaise: true },
    }),
    prisma.walletEntry.aggregate({
      where: { accountId },
      _sum: { amountPaise: true },
    }),
  ]);

  const ledgerPaise = aggregate._sum.amountPaise ?? 0;
  return {
    cachedPaise: account.walletBalancePaise,
    ledgerPaise,
    drifted: account.walletBalancePaise !== ledgerPaise,
  };
}
