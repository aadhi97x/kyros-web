/**
 * What happens by itself: renewals, reminders, pauses, waitlists, tidying up.
 *
 * Vercel calls `/api/v1/jobs` once a day, which is all its free plan allows.
 * In between, using Kyros keeps things moving: `runJobsIfDue` runs after a
 * request when the last run is a quarter of an hour old. Every job is safe to
 * run twice, or twice at once.
 */

import { after } from 'next/server';
import { prisma } from '@/lib/db';
import { env } from '@/lib/env';
import { addMonths, DAY_MS, showDate } from '@/lib/ist';
import { notify } from '@/lib/notify';
import { eraseDueAccounts } from './account/service';
import { parseClubConfigSafe } from './config/engine';
import { expireStaleRequests } from './consent/verification-store';
import { sendDemoReminders } from './demo/service';
import { offerFreePlaces } from './enrollment/service';
import { applyDueChanges, createRenewals } from './membership/service';
import { formatInr } from './money/pricing';
import { deriveIsMinor } from './player/age';
import { planAllSessions, sendSessionReminders } from './schedule/service';
import { tidyBookings } from './venue/service';

const EVERY_MINUTES = 15;

export async function runJobs(now = new Date()): Promise<{ failed: string[] }> {
  const jobs: Array<[string, () => Promise<unknown>]> = [
    ['membership changes', () => applyDueChanges(now)],
    ['renewals', () => createRenewals(now)],
    ['fees', () => remindAboutFees(now)],
    ['sessions', () => planAllSessions()],
    ['session reminders', () => sendSessionReminders(now)],
    ['demo reminders', () => sendDemoReminders(now)],
    ['bookings', () => tidyBookings(now)],
    ['waitlists', () => offerAllFreePlaces()],
    ['verifications', () => expireStaleRequests()],
    ['birthdays', () => updateMinors()],
    ['erasure', () => eraseDueAccounts(now)],
    ['old records', () => deleteOldRecords(now)],
  ];
  const failed: string[] = [];
  for (const [name, job] of jobs) {
    // One that fails must not hold up the rest.
    try {
      await job();
    } catch (error) {
      failed.push(name);
      console.error(`[jobs] ${name} failed`, error);
    }
  }
  return { failed };
}

/** Runs the jobs when nobody has for a while. Only one caller gets to. */
export async function runJobsIfDue(): Promise<void> {
  const claimed = await prisma.$executeRaw`
    INSERT INTO "rate_limits" AS r ("key", "count", "resetsAt")
    VALUES ('jobs', 1, now() + make_interval(mins => ${EVERY_MINUTES}::int))
    ON CONFLICT ("key") DO UPDATE SET "resetsAt" = excluded."resetsAt"
    WHERE r."resetsAt" <= now()`;
  if (claimed > 0) await runJobs();
}

let lastLooked = 0;

/** Called with every signed-in request; the work happens after the answer. */
export function keepThingsMoving(): void {
  const now = Date.now();
  if (!env().CRON_SECRET || now - lastLooked < EVERY_MINUTES * 60_000) return;
  lastLooked = now;
  after(runJobsIfDue);
}

/** Reminds families before a fee is due, and says so once when it is late. */
async function remindAboutFees(now: Date): Promise<void> {
  const unpaid = await prisma.instalment.findMany({
    where: {
      paidAt: null,
      amountPaise: { gt: 0 },
      kind: { in: ['INSTALMENT', 'RENEWAL'] },
      dueDate: { lt: new Date(now.getTime() + 31 * DAY_MS) },
      membership: { status: { in: ['ACTIVE', 'PAUSED'] } },
    },
    include: {
      membership: {
        include: {
          playerProfile: { select: { id: true, accountId: true, fullName: true } },
          batch: { select: { club: { select: { id: true, name: true, config: true } } } },
          payments: { where: { status: 'PENDING' }, select: { instalmentId: true } },
        },
      },
    },
  });
  for (const fee of unpaid) {
    const { membership } = fee;
    const { club } = membership.batch;
    const { config } = parseClubConfigSafe(club.config);
    if (membership.payments.some((payment) => payment.instalmentId === fee.id)) continue;

    const daysLeft = Math.ceil((fee.dueDate.getTime() - now.getTime()) / DAY_MS);
    const late = -daysLeft >= config.payments.instalmentGraceDays && daysLeft <= 0;
    if (late && !fee.overdue) {
      await prisma.instalment.update({ where: { id: fee.id }, data: { overdue: true } });
    }
    const stages = config.payments.instalmentReminderDaysBefore.filter((days) => daysLeft <= days);
    // The nearest reminder that is due, unless it, or a later one, has gone out.
    const stage = late ? -1 : Math.min(...stages);
    if (!Number.isFinite(stage) || !config.communication.notificationDefaults.paymentReminders) continue;
    const { count } = await prisma.instalment.updateMany({
      where: {
        id: fee.id,
        OR: [{ remindedStage: null }, { remindedStage: { gt: stage } }],
      },
      data: { remindedStage: stage },
    });
    if (count === 0) continue;
    await notify({
      accountId: membership.playerProfile.accountId,
      playerProfileId: membership.playerProfile.id,
      type: fee.kind === 'INSTALMENT' ? 'INSTALMENT_DUE' : 'PAYMENT_REMINDER',
      title: late ? 'A fee is late' : 'A fee is coming up',
      body: `${formatInr(fee.amountPaise)} to ${club.name} for ${membership.playerProfile.fullName} ${late ? 'was' : 'is'} due on ${showDate(fee.dueDate)}.`,
      data: { membershipId: membership.id, instalmentId: fee.id },
    });
  }
}

async function offerAllFreePlaces(): Promise<void> {
  const waiting = await prisma.waitlistEntry.findMany({
    where: { removedAt: null, batch: { isActive: true } },
    distinct: ['batchId'],
    select: { batchId: true },
  });
  for (const { batchId } of waiting) await offerFreePlaces(batchId);
}

/** Players who have turned eighteen consent for themselves from then on. */
async function updateMinors(): Promise<void> {
  const eighteen = new Date();
  eighteen.setFullYear(eighteen.getFullYear() - 18, eighteen.getMonth(), eighteen.getDate() + 1);
  const grown = await prisma.playerProfile.findMany({
    where: { isMinor: true, dateOfBirth: { lte: eighteen } },
    select: { id: true, dateOfBirth: true },
  });
  const ids = grown.filter((player) => !deriveIsMinor(player.dateOfBirth)).map(({ id }) => id);
  await prisma.playerProfile.updateMany({ where: { id: { in: ids } }, data: { isMinor: false } });
}

/** What the consent notice promises: three years after a player has left. */
const KEEP_MONTHS = 36;

async function deleteOldRecords(now: Date): Promise<void> {
  const limit = addMonths(now, -KEEP_MONTHS);
  const left = {
    memberships: {
      some: {},
      every: { status: { in: ['CANCELLED' as const, 'EXPIRED' as const] }, endDate: { lt: limit } },
    },
  };
  await prisma.assessment.deleteMany({ where: { createdAt: { lt: limit }, playerProfile: left } });
  await prisma.attendance.deleteMany({ where: { markedAt: { lt: limit }, playerProfile: left } });
}
