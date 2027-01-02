/** Figures for the owner. Counted from the records each time, never stored. */

import { prisma } from '@/lib/db';
import { addMonths, DAY_MS, istDay, istTime, showMonth } from '@/lib/ist';
import { assertClubOwner } from '@/lib/auth/rbac';
import type { Actor } from '@/lib/auth/session';
import { absenteeFollowUpList } from '../attendance/service';

const monthStart = (at: Date) => istTime(`${istDay(at).slice(0, 7)}-01`);

export async function clubOverview(actor: Actor, clubId: string) {
  assertClubOwner(actor, clubId);
  const now = new Date();
  const batch = { clubId };
  const live = { batch, status: { in: ['ACTIVE', 'PAUSED'] as Array<'ACTIVE' | 'PAUSED'> } };
  const thisMonth = monthStart(now);
  const [
    members,
    paused,
    approvals,
    placements,
    demos,
    demosToWrite,
    toConfirm,
    refunds,
    overdue,
    waitlisted,
    money,
    absentees,
    idChecks,
  ] = await Promise.all([
    prisma.membership.count({ where: { batch, status: 'ACTIVE' } }),
    prisma.membership.count({ where: { batch, status: 'PAUSED' } }),
    prisma.membership.count({ where: { batch, status: 'PENDING_APPROVAL' } }),
    prisma.placementRequest.count({ where: { clubId, placedAt: null } }),
    prisma.demoBooking.count({ where: { clubId, status: 'CONFIRMED', scheduledAt: { gt: now } } }),
    prisma.demoBooking.count({
      where: { clubId, status: 'CONFIRMED', scheduledAt: { lt: now }, feedbackRecordedAt: null },
    }),
    prisma.payment.count({ where: { clubId, status: 'PENDING', type: { not: 'REFUND' } } }),
    prisma.payment.count({ where: { clubId, type: 'REFUND', status: { in: ['CREATED', 'PENDING'] } } }),
    prisma.instalment.aggregate({
      where: { paidAt: null, dueDate: { lt: now }, membership: live },
      _sum: { amountPaise: true },
      _count: true,
    }),
    prisma.waitlistEntry.count({ where: { batch, removedAt: null } }),
    received(clubId, thisMonth, now),
    absenteeFollowUpList(clubId),
    prisma.consentVerificationRequest.count({
      where: { clubId, status: 'PENDING', method: 'MANUAL_OFFLINE', expiresAt: { gt: now } },
    }),
  ]);
  return {
    members,
    paused,
    approvals,
    placements,
    demos,
    demosToWrite,
    toConfirm,
    refunds,
    overdueCount: overdue._count,
    overduePaise: overdue._sum.amountPaise ?? 0,
    waitlisted,
    monthPaise: money,
    absentees: absentees.length,
    idChecks,
  };
}

async function received(clubId: string, from: Date, to: Date): Promise<number> {
  const where = { clubId, status: 'SUCCEEDED' as const, paidAt: { gte: from, lt: to } };
  const [into, back] = await Promise.all([
    prisma.payment.aggregate({ where: { ...where, type: { not: 'REFUND' } }, _sum: { amountPaise: true } }),
    prisma.payment.aggregate({ where: { ...where, type: 'REFUND' }, _sum: { amountPaise: true } }),
  ]);
  return (into._sum.amountPaise ?? 0) - (back._sum.amountPaise ?? 0);
}

export async function clubAnalytics(actor: Actor, clubId: string, centreId?: string) {
  assertClubOwner(actor, clubId);
  const now = new Date();
  const first = monthStart(now);
  const months = Array.from({ length: 6 }, (_, index) => {
    const from = addMonths(first, index - 5);
    return { from, to: addMonths(from, 1), label: showMonth(from) };
  });
  const since = months[0]!.from;
  const quarter = new Date(now.getTime() - 90 * DAY_MS);
  const batchWhere = { clubId, ...(centreId ? { centreId } : {}) };

  const [payments, memberships, batches, attendance, coaches, checkIns, demos] = await Promise.all([
    prisma.payment.findMany({
      where: {
        clubId,
        status: 'SUCCEEDED',
        paidAt: { gte: since },
        ...(centreId ? { membership: { batch: { centreId } } } : {}),
      },
      select: { amountPaise: true, type: true, paidAt: true },
    }),
    prisma.membership.findMany({
      where: { batch: batchWhere, startDate: { not: null } },
      select: { startDate: true, endDate: true, status: true, playerProfileId: true },
    }),
    prisma.batch.findMany({
      where: { ...batchWhere, isActive: true },
      orderBy: { name: 'asc' },
      select: { id: true, name: true, capacity: true, activeCount: true, coachId: true },
    }),
    prisma.attendance.findMany({
      where: { session: { batch: batchWhere, startsAt: { gte: quarter } } },
      select: { status: true, session: { select: { batchId: true } } },
    }),
    prisma.coach.findMany({ where: { clubId, isActive: true }, select: { id: true, name: true } }),
    prisma.coachCheckIn.findMany({
      where: { coach: { clubId }, checkedInAt: { gte: quarter }, session: { batch: batchWhere } },
      select: { coachId: true, minutesLate: true, flaggedForReview: true },
    }),
    prisma.demoBooking.findMany({
      where: { clubId, scheduledAt: { gte: quarter, lt: now }, status: { not: 'CANCELLED' } },
      select: { status: true, playerProfileId: true },
    }),
  ]);

  const rate = (rows: Array<{ status: string }>) => {
    const counted = rows.filter((row) => row.status !== 'EXCUSED');
    const came = counted.filter((row) => row.status !== 'ABSENT').length;
    return counted.length === 0 ? null : Math.round((came / counted.length) * 100);
  };
  const joinedPlayers = new Set(memberships.map((row) => row.playerProfileId));
  const attended = demos.filter((demo) => demo.status === 'COMPLETED');

  const series = months.map(({ from, to, label }) => {
    const during = payments.filter((row) => row.paidAt! >= from && row.paidAt! < to);
    const atStart = memberships.filter(
      (row) => row.startDate! < from && (!row.endDate || row.endDate >= from),
    );
    const left = memberships.filter(
      (row) => row.endDate && row.endDate >= from && row.endDate < to && row.endDate <= now,
    );
    return {
      label,
      revenuePaise: during.reduce(
        (sum, row) => sum + (row.type === 'REFUND' ? -row.amountPaise : row.amountPaise),
        0,
      ),
      joined: memberships.filter((row) => row.startDate! >= from && row.startDate! < to).length,
      left: left.length,
      members: memberships.filter(
        (row) => row.startDate! < to && (!row.endDate || row.endDate >= to || row.endDate > now),
      ).length,
      keptPercent:
        atStart.length === 0
          ? null
          : Math.round(
              ((atStart.length - left.filter((row) => row.startDate! < from).length) / atStart.length) * 100,
            ),
    };
  });

  return {
    months: series,
    batches: batches.map((batch) => ({
      ...batch,
      attendancePercent: rate(attendance.filter((row) => row.session.batchId === batch.id)),
    })),
    coaches: coaches.map((coach) => {
      const mine = checkIns.filter((row) => row.coachId === coach.id);
      const theirs = new Set(batches.filter((row) => row.coachId === coach.id).map(({ id }) => id));
      const late = mine.filter((row) => (row.minutesLate ?? 0) > 0);
      return {
        id: coach.id,
        name: coach.name,
        checkIns: mine.length,
        lateCount: late.length,
        flagged: mine.filter((row) => row.flaggedForReview).length,
        averageLate:
          late.length === 0
            ? 0
            : Math.round(late.reduce((sum, row) => sum + row.minutesLate!, 0) / late.length),
        attendancePercent: rate(attendance.filter((row) => theirs.has(row.session.batchId))),
      };
    }),
    attendancePercent: rate(attendance),
    demosAttended: attended.length,
    demosJoined: attended.filter((demo) => joinedPlayers.has(demo.playerProfileId)).length,
  };
}
