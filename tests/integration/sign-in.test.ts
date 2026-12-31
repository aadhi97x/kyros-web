import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/db';
import { resetEnvCache } from '@/lib/env';
import { POST as login } from '@/app/api/v1/auth/login/route';
import { POST as signup } from '@/app/api/v1/auth/signup/route';
import { POST as verify } from '@/app/api/v1/auth/verify/route';
import { hashPassword } from '@/lib/auth/password';
import { call, createAccount, resetDatabase } from './fixtures';

const phone = '+919812345678';
const THEIRS = 'attacker-password';
const MINE = 'owner-password';

interface Challenge {
  challengeId: string;
  devCode: string;
}

/** Codes cannot be requested twice within the cooldown, so age the last one. */
const passCooldown = () =>
  prisma.otpChallenge.updateMany({ data: { createdAt: new Date(Date.now() - 60_000) } });

async function register(name: string, password: string): Promise<Challenge> {
  await passCooldown();
  const response = await call(signup, { method: 'POST', body: { name, phone, password } });
  expect(response.status).toBe(201);
  return (response.data as { otp: Challenge }).otp;
}

const confirm = ({ challengeId, devCode }: Challenge, purpose = 'signup') =>
  call(verify, { method: 'POST', body: { phone, code: devCode, challengeId, purpose } });

const signIn = (password: string) => call(login, { method: 'POST', body: { phone, password } });

describe('signing up a number someone else registered first', () => {
  beforeEach(resetDatabase);

  it('uses the details of whoever proves they hold the number', async () => {
    await register('Attacker', THEIRS);
    const mine = await register('Owner', MINE);
    expect((await confirm(mine)).status).toBe(200);

    expect((await signIn(THEIRS)).status).toBe(401);
    expect((await signIn(MINE)).status).toBe(200);
    expect((await prisma.account.findUniqueOrThrow({ where: { phone } })).name).toBe('Owner');
  });

  it('does not take a later attempt for the one being verified', async () => {
    const mine = await register('Owner', MINE);
    const theirs = await register('Attacker', THEIRS);

    // The owner types the newest code they received into their own sign-up.
    const response = await confirm({ challengeId: mine.challengeId, devCode: theirs.devCode });

    expect(response.status).toBe(400);
    expect((await signIn(THEIRS)).status).toBe(401);
  });

  it('drops the unproven password when the number is verified with a sign-in code', async () => {
    await register('Attacker', THEIRS);
    const sent = await call(login, { method: 'POST', body: { phone, useOtp: true } });
    expect((await confirm(sent.data as Challenge, 'login')).status).toBe(200);

    expect((await signIn(THEIRS)).status).toBe(401);
  });

  it('sets the password a family chose when claiming a club-made account', async () => {
    await prisma.account.create({
      data: { name: 'Walk-in family', phone, origin: 'COACH_CREATED', status: 'ACTIVE' },
    });
    expect((await confirm(await register('Parent', MINE), 'claim')).status).toBe(200);
    expect((await signIn(MINE)).status).toBe(200);
  });
});

describe('a deployment that cannot send codes', () => {
  beforeEach(async () => {
    await resetDatabase();
    process.env.OTP_DEV_MODE = 'false';
    resetEnvCache();
  });
  afterEach(() => {
    process.env.OTP_DEV_MODE = 'true';
    resetEnvCache();
  });

  it('refuses a sign-up without leaving half an account behind', async () => {
    const response = await call(signup, {
      method: 'POST',
      body: { name: 'New Parent', phone, password: MINE },
    });
    expect(response.status).toBe(403);
    expect(await prisma.account.count()).toBe(0);
  });
});

it('asks members, but not staff, whether they are a parent or an adult player', async () => {
  await resetDatabase();
  const { id } = await createAccount({ type: 'UNSET', passwordHash: await hashPassword(MINE) });

  for (const role of ['MEMBER', 'COACH'] as const) {
    await prisma.account.update({ where: { id }, data: { phone, role } });
    expect((await signIn(MINE)).data).toMatchObject({
      account: { needsAccountType: role === 'MEMBER' },
    });
  }
});
