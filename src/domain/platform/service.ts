/** What Kyros itself does: support, suspensions, and settling up with payees. */

import { prisma } from '@/lib/db';
import { ApiError } from '@/lib/api/errors';
import { audit } from '@/lib/audit';
import { assertPlatformAdmin } from '@/lib/auth/rbac';
import type { Actor } from '@/lib/auth/session';

export async function platformOverview(actor: Actor) {
  assertPlatformAdmin(actor);
  const [clubs, venues, accounts, members] = await Promise.all([
    prisma.club.findMany({
      orderBy: { createdAt: 'desc' },
      include: {
        owner: { select: { id: true, name: true, phone: true } },
        _count: { select: { batches: { where: { isActive: true } }, coaches: { where: { isActive: true } } } },
      },
    }),
    prisma.venue.findMany({
      orderBy: { createdAt: 'desc' },
      include: {
        owner: { select: { id: true, name: true, phone: true } },
        _count: { select: { bookings: { where: { status: { in: ['CONFIRMED', 'COMPLETED'] } } } } },
      },
    }),
    prisma.account.count({ where: { status: 'ACTIVE' } }),
    prisma.membership.count({ where: { status: { in: ['ACTIVE', 'PAUSED'] } } }),
  ]);
  return { clubs, venues, accounts, members };
}

export async function findAccounts(actor: Actor, q: string) {
  assertPlatformAdmin(actor);
  const text = q.trim();
  if (text.length < 3) return [];
  const contains = { contains: text, mode: 'insensitive' } as const;
  const digits = text.replace(/\D/g, '');
  return prisma.account.findMany({
    where: {
      OR: [{ name: contains }, { email: contains }, ...(digits.length >= 3 ? [{ phone: { contains: digits } }] : [])],
    },
    orderBy: { name: 'asc' },
    take: 30,
    select: {
      id: true,
      name: true,
      phone: true,
      role: true,
      status: true,
      createdAt: true,
      lastLoginAt: true,
      _count: { select: { playerProfiles: true, clubsOwned: true, venuesOwned: true } },
    },
  });
}

/** Stops somebody using Kyros, or lets them back in. */
export async function setAccountSuspended(actor: Actor, accountId: string, suspended: boolean): Promise<void> {
  assertPlatformAdmin(actor);
  const { count } = await prisma.account.updateMany({
    where: {
      id: accountId,
      role: { not: 'PLATFORM_ADMIN' },
      status: suspended ? 'ACTIVE' : 'SUSPENDED',
    },
    data: { status: suspended ? 'SUSPENDED' : 'ACTIVE' },
  });
  if (count === 0) throw ApiError.conflict('That account cannot be changed.');
  if (suspended) {
    await prisma.refreshToken.updateMany({
      where: { accountId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }
  await audit({
    action: 'account.status_changed',
    entityType: 'Account',
    entityId: accountId,
    actorAccountId: actor.accountId,
    metadata: { suspended },
  });
}

/** Takes a club off the listing, or gives it back to its owner as a draft. */
export async function setClubSuspended(actor: Actor, clubId: string, suspended: boolean): Promise<void> {
  assertPlatformAdmin(actor);
  await prisma.club.update({
    where: { id: clubId },
    data: { status: suspended ? 'SUSPENDED' : 'DRAFT' },
  });
  await audit({
    action: suspended ? 'club.suspended' : 'club.updated',
    entityType: 'Club',
    entityId: clubId,
    actorAccountId: actor.accountId,
    metadata: { suspended },
  });
}

export async function setVenueSuspended(actor: Actor, venueId: string, suspended: boolean): Promise<void> {
  assertPlatformAdmin(actor);
  await prisma.venue.update({
    where: { id: venueId },
    data: { status: suspended ? 'SUSPENDED' : 'DRAFT' },
  });
  await audit({
    action: 'venue.saved',
    entityType: 'Venue',
    entityId: venueId,
    actorAccountId: actor.accountId,
    metadata: { suspended },
  });
}

// ---------------------------------------------------------------------------
// Settling up
// ---------------------------------------------------------------------------

/**
 * Money paid online reaches Kyros, which owes it on without its commission.
 * Money paid straight to a turf leaves the turf owing the commission.
 */
export async function payeeLedger(actor: Actor) {
  assertPlatformAdmin(actor);
  const open = await prisma.payment.findMany({
    where: { status: 'SUCCEEDED', settledWithPayeeAt: null, type: { not: 'WALLET_TOPUP' } },
    select: {
      clubId: true,
      venueId: true,
      type: true,
      gatewayPaymentId: true,
      amountPaise: true,
      commissionPaise: true,
    },
  });
  const byPayee = new Map<string, { kind: 'club' | 'venue'; id: string; payments: number; duePaise: number }>();
  for (const payment of open) {
    const id = payment.venueId ?? payment.clubId;
    // A refund handed over by the club or turf itself never touched Kyros.
    if (!id || payment.type === 'REFUND') continue;
    const due = payment.gatewayPaymentId
      ? payment.amountPaise - payment.commissionPaise
      : -payment.commissionPaise;
    if (due === 0) continue;
    const row = byPayee.get(id) ?? {
      kind: payment.venueId ? ('venue' as const) : ('club' as const),
      id,
      payments: 0,
      duePaise: 0,
    };
    row.payments += 1;
    row.duePaise += due;
    byPayee.set(id, row);
  }
  const ids = [...byPayee.keys()];
  const [clubs, venues] = await Promise.all([
    prisma.club.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, upiId: true } }),
    prisma.venue.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, upiId: true } }),
  ]);
  const payees = new Map([...clubs, ...venues].map((row) => [row.id, row]));
  return [...byPayee.values()].map((row) => ({
    ...row,
    name: payees.get(row.id)?.name ?? 'Unknown',
    upiId: payees.get(row.id)?.upiId ?? null,
  }));
}

/** Everything up to `before` has been paid over, one way or the other. */
export async function markSettled(
  actor: Actor,
  payee: { kind: 'club' | 'venue'; id: string },
  before: Date,
): Promise<number> {
  assertPlatformAdmin(actor);
  const { count } = await prisma.payment.updateMany({
    where: {
      ...(payee.kind === 'club' ? { clubId: payee.id } : { venueId: payee.id }),
      status: 'SUCCEEDED',
      settledWithPayeeAt: null,
      type: { not: 'REFUND' },
      paidAt: { lte: before },
    },
    data: { settledWithPayeeAt: new Date() },
  });
  await audit({
    action: 'payout.marked',
    entityType: payee.kind === 'club' ? 'Club' : 'Venue',
    entityId: payee.id,
    actorAccountId: actor.accountId,
    metadata: { payments: count },
  });
  return count;
}
