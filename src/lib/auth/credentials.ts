import { prisma } from '../db';
import { ApiError } from '../api/errors';
import { audit, type AuditContext } from '../audit';
import { normalisePhone } from './otp';
import { burnPasswordTime, verifyPassword } from './password';

/**
 * Check a phone number and password, for the app and the web dashboard alike.
 * Says nothing about WHY a sign-in failed, and does not look at the account's
 * status: that is the caller's decision.
 */
export async function checkPassword(phone: string, password: string, context?: AuditContext) {
  const account = await prisma.account.findUnique({
    where: { phone: normalisePhone(phone) },
    select: {
      id: true,
      name: true,
      email: true,
      phone: true,
      role: true,
      type: true,
      status: true,
      passwordHash: true,
      clubsOwned: { select: { id: true } },
      coachProfiles: { where: { isActive: true }, select: { id: true } },
      venuesOwned: { select: { id: true } },
    },
  });

  if (!account?.passwordHash) {
    // Spend the same time as a real comparison so an attacker cannot tell a
    // missing account from a wrong password by timing.
    await burnPasswordTime();
    throw ApiError.unauthenticated('That phone number or password is not right.');
  }

  if (!(await verifyPassword(password, account.passwordHash))) {
    await audit({
      action: 'account.login_failed',
      entityType: 'Account',
      entityId: account.id,
      metadata: { reason: 'bad_password' },
      context,
    });
    throw ApiError.unauthenticated('That phone number or password is not right.');
  }

  return account;
}
