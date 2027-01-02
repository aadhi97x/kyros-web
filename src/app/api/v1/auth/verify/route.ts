import { z } from 'zod';
import { prisma } from '@/lib/db';
import { ApiError } from '@/lib/api/errors';
import { ok } from '@/lib/api/response';
import { parseBody, route } from '@/lib/api/handler';
import { normalisePhone, verifyOtp } from '@/lib/auth/otp';
import { issueAppSession } from '@/lib/auth/issue-session';
import { enforceLimits } from '@/lib/rate-limit';
import { audit, auditContextFrom } from '@/lib/audit';

const bodySchema = z.object({
  phone: z.string().trim(),
  code: z.string().trim().length(6),
  /** From the sign-up or sign-in response. Required except for a sign-in code. */
  challengeId: z.string().min(1).optional(),
  purpose: z.enum(['signup', 'login', 'claim']).default('signup'),
  /** Spec 2.1: the parent-vs-adult-player choice, made right after verifying. */
  accountType: z.enum(['GUARDIAN', 'ADULT_PLAYER']).optional(),
  deviceId: z.string().max(200).optional(),
});

/**
 * POST /api/v1/auth/verify
 *
 * Confirms the OTP and issues a session. Also where a COACH_CREATED account
 * gets claimed by the family (spec 2.1, third entry door).
 */
export const POST = route(async ({ request }) => {
  const body = await parseBody(request, bodySchema);
  const context = auditContextFrom(request);
  const phone = normalisePhone(body.phone);

  if (body.purpose !== 'login' && !body.challengeId) {
    throw ApiError.badRequest('Send the challengeId you were given with the code.');
  }

  await enforceLimits([{ name: 'verify:ip', key: context.ipAddress, max: 200, minutes: 15 }]);

  const proven = await verifyOtp({
    destination: phone,
    purpose: body.purpose,
    code: body.code,
    challengeId: body.challengeId,
  });

  const account = await prisma.account.findUnique({
    where: { phone },
    select: { id: true, name: true, phone: true, role: true, type: true, status: true, claimedAt: true, phoneVerifiedAt: true },
  });

  if (!account) throw ApiError.notFound('Account');

  if (account.status !== 'ACTIVE' && account.status !== 'PENDING_VERIFICATION') {
    throw ApiError.forbidden('This account is not active. Contact support.');
  }

  // Nobody had proved they hold this number, so nothing typed in before counts.
  const firstProof = account.phoneVerifiedAt === null;
  const claiming = body.purpose === 'claim' && account.claimedAt === null;

  await prisma.account.update({
    where: { id: account.id },
    data: {
      status: 'ACTIVE',
      phoneVerifiedAt: new Date(),
      ...(body.accountType ? { type: body.accountType } : {}),
      // A sign-in code carries no details, so this clears the unproven password.
      ...(firstProof || claiming ? { passwordHash: proven.passwordHash } : {}),
      ...(firstProof && proven.name ? { name: proven.name, email: proven.email } : {}),
      ...(claiming ? { claimedAt: new Date(), claimToken: null } : {}),
    },
  });

  // Whoever was using the number without having proved it is signed out.
  if (firstProof) {
    await prisma.refreshToken.updateMany({
      where: { accountId: account.id, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  const session = await issueAppSession(account.id, body.deviceId);

  await audit({
    action: 'account.verified',
    entityType: 'Account',
    entityId: account.id,
    actorAccountId: account.id,
    metadata: { purpose: body.purpose },
    context,
  });

  return ok(session);
});
