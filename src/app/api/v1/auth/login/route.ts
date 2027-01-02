import { z } from 'zod';
import { prisma } from '@/lib/db';
import { ApiError } from '@/lib/api/errors';
import { ok } from '@/lib/api/response';
import { parseBody, route } from '@/lib/api/handler';
import { checkPassword } from '@/lib/auth/credentials';
import { assertCanSendCodes, issueOtp, normalisePhone } from '@/lib/auth/otp';
import { issueAppSession } from '@/lib/auth/issue-session';
import { env } from '@/lib/env';
import { audit, auditContextFrom } from '@/lib/audit';

const bodySchema = z.object({
  phone: z.string().trim(),
  password: z.string().min(1).optional(),
  /** Passwordless: request an OTP instead of sending a password. */
  useOtp: z.boolean().default(false),
  deviceId: z.string().max(200).optional(),
});

/** POST /api/v1/auth/login */
export const POST = route(async ({ request }) => {
  const body = await parseBody(request, bodySchema);
  const context = auditContextFrom(request);
  const phone = normalisePhone(body.phone);

  if (body.useOtp) {
    assertCanSendCodes();
    // The answer is the same whether or not the number is registered; only a
    // usable account is actually sent a code.
    const account = await prisma.account.findFirst({
      where: { phone, status: { in: ['ACTIVE', 'PENDING_VERIFICATION'] } },
      select: { id: true },
    });
    const challenge = await issueOtp({
      destination: phone,
      purpose: 'login',
      accountId: account?.id,
      context,
    });
    return ok({ otpSent: true, ...challenge });
  }

  if (!body.password) throw ApiError.badRequest('Enter your password.');

  const account = await checkPassword(phone, body.password, context);

  // Someone who signed up before codes could be sent proves the number now.
  const unproven = account.status === 'ACTIVE' && account.phoneVerifiedAt === null;
  if (
    account.status === 'PENDING_VERIFICATION' ||
    (unproven && env().PHONE_VERIFICATION === 'required')
  ) {
    const challenge = await issueOtp({
      destination: phone,
      purpose: 'signup',
      accountId: account.id,
      context,
      details: { name: account.name, email: account.email, passwordHash: account.passwordHash },
    });
    return ok({
      requiresVerification: true,
      challengeId: challenge.challengeId,
      expiresAt: challenge.expiresAt,
      devCode: challenge.devCode,
    });
  }

  if (account.status !== 'ACTIVE') {
    throw ApiError.forbidden('This account is not active. Contact support.');
  }

  const session = await issueAppSession(account.id, body.deviceId);

  await audit({
    action: 'account.login',
    entityType: 'Account',
    entityId: account.id,
    actorAccountId: account.id,
    context,
  });

  return ok(session);
});
