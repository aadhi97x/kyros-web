import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/db';
import { addMonths, DAY_MS, istDay, istTime } from '@/lib/ist';
import { loadActor } from '@/lib/auth/session';
import { runJobs } from '@/domain/jobs';
import {
  applyDueChanges,
  cancelMembership,
  changePackage,
  createRenewals,
  pauseMembership,
  resumeMembership,
} from '@/domain/membership/service';
import { recordPayment } from '@/domain/money/payments';
import { bookSeat, releaseSeat } from '@/domain/schedule/seats';
import { cancelSession, planSessions } from '@/domain/schedule/service';
import { syncAttendance } from '@/domain/attendance/service';
import { createAccount, createClub, createPlayer, resetDatabase } from './fixtures';

const inDays = (days: number) => new Date(Date.now() + days * DAY_MS);

type Club = Awaited<ReturnType<typeof createClub>>;

/** A paid-up member, `daysIn` days into the month. */
async function createMember(world: Club, over: { daysIn?: number; packageId?: string; credits?: number } = {}) {
  const account = await createAccount();
  const player = await createPlayer(account.id);
  const start = istTime(istDay(inDays(-(over.daysIn ?? 0))));
  const membership = await prisma.membership.create({
    data: {
      playerProfileId: player.id,
      batchId: world.batch.id,
      packageId: over.packageId ?? world.pkg.id,
      status: 'ACTIVE',
      startDate: start,
      currentPeriodStart: start,
      currentPeriodEnd: addMonths(start, 1),
      totalPaise: 200_000,
      paidPaise: 200_000,
      creditsTotal: over.credits,
      creditsRemaining: over.credits,
    },
  });
  await prisma.batch.update({ where: { id: world.batch.id }, data: { activeCount: { increment: 1 } } });
  const now = () => prisma.membership.findUniqueOrThrow({ where: { id: membership.id } });
  const wallet = async () =>
    (await prisma.account.findUniqueOrThrow({ where: { id: account.id } })).walletBalancePaise;
  return { account, actor: await loadActor(account.id), player, membership, now, wallet };
}
const taken = async (world: Club) =>
  (await prisma.batch.findUniqueOrThrow({ where: { id: world.batch.id } })).activeCount;

describe('a membership over time', () => {
  beforeEach(resetDatabase);

  it('asks for the next month once, uses wallet credit, and moves on when paid', async () => {
    const world = await createClub();
    const member = await createMember(world, { daysIn: 26 });
    await prisma.account.update({
      where: { id: member.account.id },
      data: { walletBalancePaise: 50_000 },
    });
    await Promise.all([createRenewals(), createRenewals(), createRenewals()]);

    const fees = await prisma.instalment.findMany({ where: { kind: 'RENEWAL' } });
    expect(fees).toHaveLength(1);
    expect(fees[0]).toMatchObject({ amountPaise: 150_000, creditPaise: 50_000 });
    expect(await member.wallet()).toBe(0);

    const before = await member.now();
    await recordPayment(await loadActor(world.owner.id), { instalmentId: fees[0]!.id, method: 'CASH' });
    expect((await member.now()).currentPeriodEnd).toEqual(addMonths(before.currentPeriodEnd!, 1));
  });

  it('keeps the place until the notice has run out', async () => {
    const world = await createClub({ config: { refunds: { cancellationNoticeDays: 30 } } });
    const member = await createMember(world, { daysIn: 40 });
    await prisma.attendance.create({
      data: {
        playerProfileId: member.player.id,
        sessionId: (
          await prisma.session.create({
            data: {
              batchId: world.batch.id,
              centreId: world.centre.id,
              startsAt: inDays(-5),
              endsAt: inDays(-4.9),
            },
          })
        ).id,
        status: 'PRESENT',
        recordedAtDevice: new Date(),
        clientMutationId: 'attended-1',
      },
    });
    await cancelMembership({ membershipId: member.membership.id, actorAccountId: member.account.id });
    expect((await member.now()).status).toBe('ACTIVE');
    expect(await taken(world)).toBe(1);

    await applyDueChanges(inDays(31));
    expect((await member.now()).status).toBe('CANCELLED');
    expect(await taken(world)).toBe(0);
  });

  it('pauses, and takes back what was not used when the player is back early', async () => {
    const world = await createClub({
      config: { pause: { acceptedReasons: ['TRAVEL'], noticeDays: 0, minDays: 7 } },
    });
    const member = await createMember(world);
    const verdict = await pauseMembership({
      membershipId: member.membership.id,
      actorAccountId: member.account.id,
      reason: 'TRAVEL',
      startDate: inDays(0),
      endDate: inDays(10),
    });
    expect(verdict.carryoverPaise).toBeGreaterThan(0);
    expect((await member.now()).status).toBe('PAUSED');
    expect(await member.wallet()).toBe(verdict.carryoverPaise);

    await resumeMembership({ membershipId: member.membership.id });
    expect((await member.now()).status).toBe('ACTIVE');
    expect(await member.wallet()).toBeLessThan(verdict.carryoverPaise / 5);
    const entries = await prisma.walletEntry.aggregate({ _sum: { amountPaise: true } });
    expect(entries._sum.amountPaise).toBe(await member.wallet());
  });

  it('changes to a dearer package only once the difference is paid', async () => {
    const world = await createClub();
    const member = await createMember(world);
    const dearer = await prisma.package.create({
      data: {
        clubId: world.club.id,
        batchId: world.batch.id,
        tierName: 'Plus',
        mode: 'ACADEMY',
        billingType: 'MONTHLY',
        pricePaise: 300_000,
      },
    });
    const change = await changePackage({
      membershipId: member.membership.id,
      targetPackageId: dearer.id,
      actorAccountId: member.account.id,
    });
    expect(change.applied).toBe(false);
    expect((await member.now()).packageId).toBe(world.pkg.id);

    await recordPayment(await loadActor(world.owner.id), {
      instalmentId: change.instalmentId!,
      method: 'CASH',
    });
    expect((await member.now()).packageId).toBe(dearer.id);
  });

  it('runs every job without trouble', async () => {
    await createMember(await createClub(), { daysIn: 29 });
    expect(await runJobs()).toEqual({ failed: [] });
    expect(await runJobs()).toEqual({ failed: [] });
  });
});

describe('sessions paid with credits', () => {
  beforeEach(resetDatabase);

  async function createCreditClub(capacity = 2) {
    const world = await createClub({ capacity });
    await prisma.batch.update({ where: { id: world.batch.id }, data: { mode: 'CREDITS' } });
    const pack = await prisma.package.create({
      data: {
        clubId: world.club.id,
        batchId: world.batch.id,
        tierName: '5 sessions',
        mode: 'CREDITS',
        billingType: 'CREDIT_PACK',
        pricePaise: 100_000,
        creditSessions: 5,
      },
    });
    await planSessions(world.batch.id);
    const session = await prisma.session.findFirstOrThrow({
      where: { batchId: world.batch.id },
      orderBy: { startsAt: 'desc' },
    });
    return { world, pack, session };
  }

  it('sells no more places than there are, and takes one credit for each', async () => {
    const { world, pack, session } = await createCreditClub(2);
    const members = [];
    for (let n = 0; n < 5; n += 1) {
      members.push(await createMember(world, { packageId: pack.id, credits: 5 }));
    }
    const answers = await Promise.allSettled(
      members.map(({ actor, player }) =>
        bookSeat(actor, { sessionId: session.id, playerProfileId: player.id }),
      ),
    );
    expect(answers.filter(({ status }) => status === 'fulfilled')).toHaveLength(2);
    const left = await prisma.membership.aggregate({ _sum: { creditsRemaining: true } });
    expect(left._sum.creditsRemaining).toBe(23);
  });

  it('gives the credit back for a cancelled place or session, once', async () => {
    const { world, pack, session } = await createCreditClub();
    const { actor, player, now } = await createMember(world, { packageId: pack.id, credits: 1 });
    const seat = { sessionId: session.id, playerProfileId: player.id };
    await bookSeat(actor, seat);
    await expect(bookSeat(actor, seat)).rejects.toThrow(/already/);
    expect((await now()).creditsRemaining).toBe(0);

    await Promise.allSettled([releaseSeat(actor, seat), releaseSeat(actor, seat)]);
    expect((await now()).creditsRemaining).toBe(1);

    await bookSeat(actor, seat);
    await cancelSession(await loadActor(world.owner.id), session.id, 'Rain');
    expect((await now()).creditsRemaining).toBe(1);
  });

  it('takes a credit from somebody who just turns up, even when marks arrive twice', async () => {
    const { world, pack } = await createCreditClub();
    const { player, now } = await createMember(world, { packageId: pack.id, credits: 3 });
    const session = await prisma.session.create({
      data: {
        batchId: world.batch.id,
        centreId: world.centre.id,
        startsAt: new Date(Date.now() - 600_000),
        endsAt: inDays(0.05),
      },
    });
    const mark = (status: 'PRESENT' | 'ABSENT', id: string, at: number) =>
      syncAttendance({
        sessionId: session.id,
        coachId: world.coach.id,
        entries: [
          {
            playerProfileId: player.id,
            status,
            recordedAtDevice: new Date(Date.now() - at).toISOString(),
            clientMutationId: id,
          },
        ],
      });
    await mark('PRESENT', 'mark-00001', 3000);
    await mark('PRESENT', 'mark-00001', 3000);
    await mark('PRESENT', 'mark-00002', 2000);
    expect((await now()).creditsRemaining).toBe(2);
    await mark('ABSENT', 'mark-00003', 1000);
    expect((await now()).creditsRemaining).toBe(3);
  });
});
