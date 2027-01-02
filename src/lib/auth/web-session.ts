/**
 * Sign-in for the web site.
 *
 * The browser holds an opaque token in an HTTP-only cookie; the database holds
 * its hash, in the same table as the app's refresh tokens. So a web session can
 * be revoked the same way, and a script on the page can never read it.
 */

import { cookies, headers } from 'next/headers';
import { cache } from 'react';
import { prisma } from '../db';
import { env } from '../env';
import { ApiError } from '../api/errors';
import { audit, auditContextFrom, type AuditContext } from '../audit';
import { checkPassword } from './credentials';
import { hashRefreshToken, issueRefreshToken } from './jwt';
import { loadActor, type Actor } from './session';

const COOKIE = 'kyros_session';
const DEVICE = 'web-dashboard';
const HOURS = 24 * 14;

/** Signs in and sets the cookie, or throws an ApiError fit to show. */
export async function openWebSession(phone: string, password: string): Promise<Actor> {
  const context = auditContextFrom({ headers: await headers() });
  const account = await checkPassword(phone, password, context);
  if (env().PHONE_VERIFICATION === 'required' && account.status === 'ACTIVE' && !account.phoneVerifiedAt) {
    throw ApiError.forbidden('Verify your phone number to continue.');
  }
  return startWebSession(account.id, context);
}

/** For somebody who has just proved who they are in another way. */
export async function startWebSession(accountId: string, context?: AuditContext): Promise<Actor> {
  const actor = await loadActor(accountId);
  const { token, hash } = issueRefreshToken();
  const expiresAt = new Date(Date.now() + HOURS * 60 * 60 * 1000);
  await prisma.refreshToken.create({
    data: { accountId, tokenHash: hash, deviceId: DEVICE, expiresAt },
  });
  (await cookies()).set(COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: env().NODE_ENV === 'production',
    path: '/',
    expires: expiresAt,
  });
  await prisma.account.update({ where: { id: accountId }, data: { lastLoginAt: new Date() } });
  await audit({
    action: 'account.login',
    entityType: 'Account',
    entityId: accountId,
    actorAccountId: accountId,
    context,
  });
  return actor;
}

/** Who is using the site, or null when they have to sign in. Read once a page. */
export const currentWebActor = cache(async (): Promise<Actor | null> => {
  const token = (await cookies()).get(COOKIE)?.value;
  if (!token) return null;

  const session = await prisma.refreshToken.findUnique({
    where: { tokenHash: hashRefreshToken(token) },
    select: { accountId: true, deviceId: true, expiresAt: true, revokedAt: true },
  });
  if (!session || session.deviceId !== DEVICE || session.revokedAt || session.expiresAt < new Date()) {
    return null;
  }

  try {
    return await loadActor(session.accountId);
  } catch (error) {
    // Suspended or erased since signing in.
    if (error instanceof ApiError) return null;
    throw error;
  }
});

export async function closeWebSession(): Promise<void> {
  const jar = await cookies();
  const token = jar.get(COOKIE)?.value;
  if (token) {
    await prisma.refreshToken.updateMany({
      where: { tokenHash: hashRefreshToken(token), revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }
  jar.delete(COOKIE);
}
