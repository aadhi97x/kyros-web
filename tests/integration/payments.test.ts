import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/db';
import { resetEnvCache } from '@/lib/env';
import { loadActor } from '@/lib/auth/session';
import { confirmPayment, recordPayment, rejectPayment, settlePayment } from '@/domain/money/payments';
import { POST as enroll } from '@/app/api/v1/enrollment/route';
import { POST as pay } from '@/app/api/v1/payments/route';
import { POST as webhook } from '@/app/api/v1/payments/webhook/route';
import { POST as cancel } from '@/app/api/v1/memberships/[membershipId]/cancel/route';
import { call, createAccount, createClub, createPlayer, resetDatabase } from './fixtures';

/** An enrolled adult whose membership still has to be paid for. */
async function createUnpaidMembership() {
  const club = await createClub();
  await prisma.club.update({ where: { id: club.club.id }, data: { upiId: 'club@bank' } });
  const account = await createAccount({ type: 'ADULT_PLAYER' });
  const player = await createPlayer(account.id);
  await call(enroll, {
    method: 'POST',
    token: account.token,
    body: {
      playerProfileId: player.id,
      clubId: club.club.id,
      batchId: club.batch.id,
      packageId: club.pkg.id,
    },
  });
  const membership = await prisma.membership.findFirstOrThrow({
    where: { playerProfileId: player.id },
    include: { instalments: true },
  });
  const instalment = membership.instalments[0]!;
  const payNow = (token = account.token, method = 'UPI') =>
    call(pay, {
      method: 'POST',
      token,
      body: { instalmentId: instalment.id, method, reference: '412345678901' },
    });
  const now = () => prisma.membership.findUniqueOrThrow({ where: { id: membership.id } });
  return { ...club, account, player, membership, instalment, payNow, now };
}

describe('paying a club directly', () => {
  beforeEach(resetDatabase);

  it('starts the membership only when the club confirms the money', async () => {
    const world = await createUnpaidMembership();
    expect((await world.payNow()).status).toBe(201);
    expect(await world.now()).toMatchObject({ status: 'PENDING_PAYMENT', paidPaise: 0 });

    const payment = await prisma.payment.findFirstOrThrow();
    expect(payment).toMatchObject({ status: 'PENDING', amountPaise: 200_000, clubId: world.club.id });
    await expect(confirmPayment(await loadActor(world.account.id), payment.id)).rejects.toThrow(/owner/);
    await expect(confirmPayment(await loadActor(world.coachAccount.id), payment.id)).rejects.toThrow(/owner/);

    await confirmPayment(await loadActor(world.owner.id), payment.id);
    expect(await world.now()).toMatchObject({ status: 'ACTIVE', paidPaise: 200_000 });
  });

  it('applies the money once, however often and by whomever it is confirmed', async () => {
    const world = await createUnpaidMembership();
    // Two taps at once make one payment.
    await Promise.all([world.payNow(), world.payNow(), world.payNow()]);
    const payments = await prisma.payment.findMany();
    expect(payments).toHaveLength(1);

    const owner = await loadActor(world.owner.id);
    await Promise.allSettled([
      confirmPayment(owner, payments[0]!.id),
      confirmPayment(owner, payments[0]!.id),
      recordPayment(owner, { instalmentId: world.instalment.id, method: 'CASH' }),
      settlePayment({ paymentId: payments[0]!.id }),
    ]);
    expect(await world.now()).toMatchObject({ status: 'ACTIVE', paidPaise: 200_000 });
    expect(await prisma.payment.count({ where: { status: 'SUCCEEDED' } })).toBe(1);
  });

  it('lets the family try again after the club could not find the money', async () => {
    const world = await createUnpaidMembership();
    await world.payNow();
    const owner = await loadActor(world.owner.id);
    const first = await prisma.payment.findFirstOrThrow();
    await rejectPayment(owner, first.id, 'No such reference.');
    expect(await world.now()).toMatchObject({ status: 'PENDING_PAYMENT', paidPaise: 0 });

    await world.payNow();
    const second = await prisma.payment.findFirstOrThrow({ where: { status: 'PENDING' } });
    expect(second.id).not.toBe(first.id);
  });

  it('is for the payer’s own fees only', async () => {
    const world = await createUnpaidMembership();
    expect((await world.payNow((await createAccount()).token)).status).toBe(403);
    expect(await prisma.payment.count()).toBe(0);
  });

  it('returns no money when a membership that was never paid is cancelled', async () => {
    const { account, membership, now } = await createUnpaidMembership();
    const response = await call(cancel, {
      method: 'POST',
      token: account.token,
      params: { membershipId: membership.id },
      body: {},
    });
    expect(response.status).toBe(200);
    expect(await prisma.payment.count({ where: { type: 'REFUND' } })).toBe(0);
    expect(await prisma.walletEntry.count()).toBe(0);
    expect((await now()).status).toBe('CANCELLED');
  });
});

describe('Razorpay’s messages', () => {
  const SECRET = 'webhook-test-secret';
  beforeEach(async () => {
    Object.assign(process.env, {
      RAZORPAY_KEY_ID: 'rzp_test_x',
      RAZORPAY_KEY_SECRET: 'test',
      RAZORPAY_WEBHOOK_SECRET: SECRET,
    });
    resetEnvCache();
    await resetDatabase();
  });
  afterEach(() => {
    for (const key of ['RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET', 'RAZORPAY_WEBHOOK_SECRET']) {
      delete process.env[key];
    }
    resetEnvCache();
  });

  const send = async (amount: number, secret = SECRET) => {
    const { NextRequest } = await import('next/server');
    const body = JSON.stringify({
      event: 'payment.captured',
      payload: { payment: { entity: { id: 'pay_1', order_id: 'order_1', amount } } },
    });
    const response = await webhook(
      new NextRequest('http://localhost/api/v1/payments/webhook', {
        method: 'POST',
        body,
        headers: {
          'x-razorpay-signature': createHmac('sha256', secret).update(body).digest('hex'),
        },
      }),
      { params: Promise.resolve({}) },
    );
    return response.status;
  };

  it('count only with the right signature and amount, and only once', async () => {
    const world = await createUnpaidMembership();
    await prisma.payment.create({
      data: {
        accountId: world.account.id,
        membershipId: world.membership.id,
        instalmentId: world.instalment.id,
        clubId: world.club.id,
        type: 'MEMBERSHIP_FEE',
        amountPaise: 200_000,
        gateway: 'razorpay',
        gatewayOrderId: 'order_1',
        idempotencyKey: 'online-payment',
      },
    });
    expect(await send(200_000, 'somebody-else')).toBe(401);
    expect(await send(100)).toBe(400);
    expect(await world.now()).toMatchObject({ status: 'PENDING_PAYMENT', paidPaise: 0 });

    expect(await send(200_000)).toBe(200);
    expect(await send(200_000)).toBe(200);
    expect(await world.now()).toMatchObject({ status: 'ACTIVE', paidPaise: 200_000 });
  });
});
