import { beforeEach, expect, it } from 'vitest';
import { prisma } from '@/lib/db';
import { hashPassword } from '@/lib/auth/password';
import { enforceLimits } from '@/lib/rate-limit';
import { POST as login } from '@/app/api/v1/auth/login/route';
import { call, createAccount, resetDatabase } from './fixtures';

const password = 'long-enough-Pass-1';
const signIn = (phone: string, attempt: string, ip: string) =>
  call(login, { method: 'POST', ip, body: { phone, password: attempt } });

beforeEach(resetDatabase);

it('stops password guessing without locking the real person out', async () => {
  const { phone } = await createAccount({ passwordHash: await hashPassword(password) });

  for (let guess = 0; guess < 10; guess += 1) {
    expect((await signIn(phone, 'wrong-password', '203.0.113.1')).status).toBe(401);
  }
  // Even the right password is refused there, so a guess cannot be confirmed.
  expect((await signIn(phone, password, '203.0.113.1')).status).toBe(429);
  expect((await signIn(phone, password, '203.0.113.2')).status).toBe(200);
});

it('limits how many codes one number can be sent', async () => {
  const { phone } = await createAccount();
  const statuses: number[] = [];
  for (let request = 0; request < 6; request += 1) {
    await prisma.otpChallenge.updateMany({ data: { createdAt: new Date(Date.now() - 60_000) } });
    statuses.push((await call(login, { method: 'POST', body: { phone, useOtp: true } })).status);
  }
  expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
});

it('counts requests that arrive together, and starts again after the window', async () => {
  const hit = () => enforceLimits([{ name: 'test', key: 'someone', max: 3, minutes: 1 }]);
  const results = await Promise.allSettled(Array.from({ length: 10 }, hit));
  expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(3);

  await prisma.rateLimit.updateMany({ data: { resetsAt: new Date(Date.now() - 1_000) } });
  await expect(hit()).resolves.toBeUndefined();
  expect(await prisma.rateLimit.findMany()).toMatchObject([{ count: 1 }]);
});
