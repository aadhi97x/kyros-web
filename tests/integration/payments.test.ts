import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/db';
import { POST as enroll } from '@/app/api/v1/enrollment/route';
import { POST as createPayment } from '@/app/api/v1/payments/route';
import { POST as settle } from '@/app/api/v1/payments/[paymentId]/settle/route';
import { POST as cancel } from '@/app/api/v1/memberships/[membershipId]/cancel/route';
import { call, createAccount, createClub, createPlayer, resetDatabase } from './fixtures';

/** An enrolled adult whose membership still has to be paid for. */
async function createUnpaidMembership() {
  const club = await createClub();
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
  });
  return { ...club, account, player, membership };
}

describe('payments', () => {
  beforeEach(resetDatabase);

  it.each([
    ['paid', { outcome: 'SUCCEEDED', gatewayPaymentId: 'made-up' }],
    ['failed', { outcome: 'FAILED' }],
  ])('does not let a client mark a payment as %s', async (_label, body) => {
    const { account, membership } = await createUnpaidMembership();
    const payment = await prisma.payment.create({
      data: {
        accountId: account.id,
        membershipId: membership.id,
        type: 'MEMBERSHIP_FEE',
        amountPaise: membership.totalPaise,
        idempotencyKey: 'payment-under-test',
      },
    });
    const stranger = await createAccount();

    for (const { token } of [account, stranger]) {
      const response = await call(settle, {
        method: 'POST',
        token,
        params: { paymentId: payment.id },
        body,
      });
      expect(response.status).toBe(403);
    }

    expect(await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } })).toMatchObject({
      status: 'CREATED',
      paidAt: null,
    });
    expect(
      await prisma.membership.findUniqueOrThrow({ where: { id: membership.id } }),
    ).toMatchObject({ status: 'PENDING_PAYMENT', paidPaise: 0 });
  });

  it('does not show one account the payment of another through a reused key', async () => {
    const [first, second] = [await createAccount(), await createAccount()];
    const body = { type: 'WALLET_TOPUP', amountPaise: 12_300, idempotencyKey: 'shared-key-1' };

    expect((await call(createPayment, { method: 'POST', token: first.token, body })).status).toBe(201);
    const response = await call(createPayment, { method: 'POST', token: second.token, body });

    expect(response.status).toBe(409);
    expect(response.data).toBeUndefined();
  });

  it('returns no money when a membership that was never paid is cancelled', async () => {
    const { account, membership } = await createUnpaidMembership();

    const response = await call(cancel, {
      method: 'POST',
      token: account.token,
      params: { membershipId: membership.id },
      body: {},
    });

    expect(response.status).toBe(200);
    expect(await prisma.payment.count({ where: { type: 'REFUND' } })).toBe(0);
    expect(await prisma.walletEntry.count()).toBe(0);
    expect(
      (await prisma.membership.findUniqueOrThrow({ where: { id: membership.id } })).status,
    ).toBe('CANCELLED');
  });
});
