import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { prisma } from '@/lib/db';
import { resetEnvCache } from '@/lib/env';
import { POST as login } from '@/app/api/v1/auth/login/route';
import { POST as resend } from '@/app/api/v1/auth/resend/route';
import { POST as signup } from '@/app/api/v1/auth/signup/route';
import { POST as verify } from '@/app/api/v1/auth/verify/route';
import { call, createAccount, resetDatabase } from './fixtures';

const phone = '+919812345678';
const password = 'long-enough-Pass-1';

interface Challenge {
  challengeId: string;
  devCode?: string;
}

const passCooldown = () =>
  prisma.otpChallenge.updateMany({ data: { createdAt: new Date(Date.now() - 60_000) } });
const register = () => call(signup, { method: 'POST', body: { name: 'Parent', phone, password } });
const askForCode = (number: string) =>
  call(login, { method: 'POST', body: { phone: number, useOtp: true } });
const resendFor = ({ challengeId }: Challenge) =>
  call(resend, { method: 'POST', body: { challengeId } });
const confirm = ({ challengeId, devCode }: Challenge, purpose = 'signup') =>
  call(verify, { method: 'POST', body: { phone, code: devCode, challengeId, purpose } });

beforeEach(resetDatabase);

describe('resending a code', () => {
  it('finishes the same sign-up, and the earlier code stops working', async () => {
    const first = ((await register()).data as { otp: Challenge }).otp;
    expect((await resendFor(first)).status).toBe(429);

    await passCooldown();
    const second = (await resendFor(first)).data as Challenge;

    expect((await confirm(first)).status).toBe(400);
    expect((await confirm(second)).status).toBe(200);
    expect((await call(login, { method: 'POST', body: { phone, password } })).status).toBe(200);
  });

  it('refuses an unknown or old request', async () => {
    expect((await resendFor({ challengeId: 'made-up' })).status).toBe(400);
    const { otp } = (await register()).data as { otp: Challenge };
    await prisma.otpChallenge.updateMany({ data: { createdAt: new Date(Date.now() - 2 * 3_600_000) } });
    expect((await resendFor(otp)).status).toBe(400);
  });
});

it('limits guesses even when they arrive together', async () => {
  const { otp } = (await register()).data as { otp: Challenge };
  const wrong = otp.devCode === '000000' ? '111111' : '000000';
  const answers = await Promise.all(
    Array.from({ length: 12 }, () => confirm({ ...otp, devCode: wrong })),
  );

  expect(answers.filter((answer) => answer.error?.code === 'OTP_INVALID')).toHaveLength(5);
  expect((await confirm(otp)).error?.code).toBe('OTP_ATTEMPTS_EXCEEDED');
});

describe('with a text message provider', () => {
  const send = vi.fn<typeof fetch>();
  const answer = (body: object, status = 200) =>
    send.mockImplementation(async () => Response.json(body, { status }));

  beforeEach(() => {
    Object.assign(process.env, {
      OTP_DEV_MODE: 'false',
      SMS_PROVIDER: 'msg91',
      SMS_API_KEY: 'test-key',
      SMS_TEMPLATE_ID: 'template-1',
    });
    resetEnvCache();
    send.mockReset();
    vi.stubGlobal('fetch', send);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    process.env.OTP_DEV_MODE = 'true';
    for (const key of ['SMS_PROVIDER', 'SMS_API_KEY', 'SMS_TEMPLATE_ID']) delete process.env[key];
    resetEnvCache();
  });

  it('sends the code to the phone and keeps it out of the answer', async () => {
    answer({ type: 'success', request_id: 'r1' });
    const { otp } = (await register()).data as { otp: Challenge };
    expect(otp.devCode).toBeUndefined();

    const [url, init] = send.mock.calls[0]!;
    const sent = new URL(String(url));
    expect(sent.origin + sent.pathname).toBe('https://control.msg91.com/api/v5/otp');
    expect(Object.fromEntries(sent.searchParams)).toMatchObject({
      mobile: '919812345678',
      template_id: 'template-1',
      otp_expiry: '5',
    });
    expect(init?.headers).toMatchObject({ authkey: 'test-key' });
    expect((await confirm({ ...otp, devCode: sent.searchParams.get('otp')! })).status).toBe(200);
  });

  it('says so when the message was not accepted, and lets the person try again at once', async () => {
    answer({ type: 'error', message: 'Invalid template' });
    const failed = await register();
    expect(failed.status).toBe(500);

    answer({ type: 'success' });
    expect((await register()).status).toBe(201);
  });

  it.each(['success', 'error'])('does not tell who is registered (provider: %s)', async (type) => {
    answer({ type });
    const known = await createAccount();
    const suspended = await createAccount();
    await prisma.account.update({ where: { id: suspended.id }, data: { status: 'SUSPENDED' } });

    const answers = await Promise.all([known.phone, suspended.phone, phone].map(askForCode));
    for (const { status, data } of answers) {
      expect(status).toBe(200);
      expect(Object.keys(data as object).sort()).toEqual(['challengeId', 'expiresAt', 'otpSent']);
    }

    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(new URL(String(send.mock.calls[0]![0])).searchParams.get('mobile')).toBe(
      known.phone.slice(1),
    );
  });
});
