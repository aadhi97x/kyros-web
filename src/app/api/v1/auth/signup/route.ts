import { z } from 'zod';
import { prisma } from '@/lib/db';
import { ApiError } from '@/lib/api/errors';
import { created } from '@/lib/api/response';
import { parseBody, route } from '@/lib/api/handler';
import { checkPasswordPolicy, hashPassword } from '@/lib/auth/password';
import { assertCanSendCodes, isValidIndianMobile, issueOtp, normalisePhone } from '@/lib/auth/otp';
import { issueAppSession } from '@/lib/auth/issue-session';
import { env } from '@/lib/env';
import { enforceLimits } from '@/lib/rate-limit';
import { audit, auditContextFrom } from '@/lib/audit';

const bodySchema = z.object({
  name: z.string().trim().min(2).max(100),
  phone: z.string().trim().min(6).max(20),
  email: z.string().trim().email().max(200).optional(),
  password: z.string().min(8).max(128),
  /** Spec 2.1 — chosen after verification, but accepted here if already known. */
  accountType: z.enum(['GUARDIAN', 'ADULT_PLAYER']).optional(),
  deviceId: z.string().max(200).optional(),
});

/**
 * POST /api/v1/auth/signup
 *
 * Spec 2.1: sign up with name, phone, email, password, then OTP verification.
 * The account exists in PENDING_VERIFICATION until the OTP is confirmed, so an
 * abandoned signup cannot log in.
 */
export const POST = route(async ({ request }) => {
  const body = await parseBody(request, bodySchema);
  const verifyNow = env().PHONE_VERIFICATION === 'required';
  if (verifyNow) assertCanSendCodes();
  const context = auditContextFrom(request);

  // This answer does say whether a number is taken, so slow down anyone asking in bulk.
  await enforceLimits([{ name: 'signup:ip', key: context.ipAddress, max: 100, minutes: 60 }]);

  const phone = normalisePhone(body.phone);
  if (!isValidIndianMobile(phone)) {
    throw ApiError.badRequest('Enter a valid Indian mobile number.');
  }

  const policy = checkPasswordPolicy(body.password);
  if (!policy.ok) {
    throw ApiError.badRequest(policy.problems.join(' '), { problems: policy.problems });
  }

  const existing = await prisma.account.findUnique({
    where: { phone },
    select: { id: true, status: true, origin: true, claimedAt: true },
  });

  if (body.email) {
    const holder = await prisma.account.findUnique({
      where: { email: body.email },
      select: { id: true },
    });
    if (holder && holder.id !== existing?.id) {
      throw ApiError.conflict('That email is already in use.', { fields: ['email'] });
    }
  }

  // Kept with the code rather than the account: whoever answers the code decides
  // the password, not whoever typed the number in first.
  const details = {
    name: body.name,
    email: body.email ?? null,
    passwordHash: await hashPassword(body.password),
  };

  // Codes are switched off for now: the account works at once, and the number
  // is checked at the first sign-in after they are switched on. An account that
  // a club made for a family is not handed out this way.
  const untouched = !existing || (existing.status === 'PENDING_VERIFICATION' && existing.origin !== 'COACH_CREATED');
  if (!verifyNow && untouched) {
    const data = {
      ...details,
      type: body.accountType ?? ('UNSET' as const),
      status: 'ACTIVE' as const,
      origin: body.accountType === 'ADULT_PLAYER' ? ('ADULT_SIGNUP' as const) : ('GUARDIAN_SIGNUP' as const),
    };
    const opened = await prisma.account.upsert({
      where: { phone },
      create: { ...data, phone, role: 'MEMBER' },
      update: data,
      select: { id: true },
    });
    await audit({
      action: 'account.created',
      entityType: 'Account',
      entityId: opened.id,
      actorAccountId: opened.id,
      metadata: { phoneVerified: false },
      context,
    });
    return created({
      accountId: opened.id,
      requiresClaim: false,
      otp: null,
      session: await issueAppSession(opened.id, body.deviceId),
    });
  }
  if (!verifyNow) {
    throw ApiError.conflict('An account already exists for this number. Sign in instead.');
  }

  if (existing) {
    // Spec 2.1 third door: a coach registered this family as a walk-in and the
    // family is now claiming the login. That is a claim, not a duplicate.
    if (existing.origin === 'COACH_CREATED' && existing.claimedAt === null) {
      const challenge = await issueOtp({
        destination: phone,
        purpose: 'claim',
        accountId: existing.id,
        details,
        context,
      });
      return created({
        accountId: existing.id,
        requiresClaim: true,
        otp: { challengeId: challenge.challengeId, expiresAt: challenge.expiresAt, devCode: challenge.devCode },
        session: null,
        message: 'This number was registered by a club. Verify it to claim the account.',
      });
    }

    if (existing.status === 'PENDING_VERIFICATION') {
      const challenge = await issueOtp({
        destination: phone,
        purpose: 'signup',
        accountId: existing.id,
        details,
        context,
      });
      return created({
        accountId: existing.id,
        requiresClaim: false,
        otp: { challengeId: challenge.challengeId, expiresAt: challenge.expiresAt, devCode: challenge.devCode },
        session: null,
        message: 'We sent you a new verification code.',
      });
    }

    throw ApiError.conflict('An account already exists for this number. Sign in instead.');
  }

  const account = await prisma.account.create({
    data: {
      ...details,
      phone,
      role: 'MEMBER',
      type: body.accountType ?? 'UNSET',
      status: 'PENDING_VERIFICATION',
      origin: body.accountType === 'ADULT_PLAYER' ? 'ADULT_SIGNUP' : 'GUARDIAN_SIGNUP',
    },
    select: { id: true },
  });

  const challenge = await issueOtp({
    destination: phone,
    purpose: 'signup',
    accountId: account.id,
    details,
    context,
  });

  await audit({
    action: 'account.created',
    entityType: 'Account',
    entityId: account.id,
    actorAccountId: account.id,
    metadata: { origin: body.accountType ?? 'UNSET' },
    context,
  });

  return created({
    accountId: account.id,
    requiresClaim: false,
    otp: {
      challengeId: challenge.challengeId,
      expiresAt: challenge.expiresAt,
      devCode: challenge.devCode,
    },
    session: null,
  });
});
