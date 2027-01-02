/**
 * Sign-in for the web dashboard.
 *
 * The browser holds an opaque token in an HTTP-only cookie; the database holds
 * its hash, in the same table as the app's refresh tokens. So a web session can
 * be revoked the same way, and a script on the page can never read it.
 */

import { cookies, headers } from 'next/headers';
import { prisma } from '../db';
import { env } from '../env';
import { ApiError } from '../api/errors';
import { audit, auditContextFrom } from '../audit';
import { checkPassword } from './credentials';
import { hashRefreshToken, issueRefreshToken } from './jwt';
import { canUseDashboard } from './rbac';
import { loadActor, type Actor } from './session';

const COOKIE = 'kyros_session';
const DEVICE = 'web-dashboard';
const HOURS = 12;

/** Signs in and sets the cookie, or throws an ApiError fit to show. */
export async function openWebSession(phone: string, password: string): Promise<void> {
  const context = auditContextFrom({ headers: await headers() });
  const { id } = await checkPassword(phone, password, context);
  const actor = await loadActor(id);
  if (!canUseDashboard(actor)) {
    throw ApiError.forbidden('The dashboard is for club owners. Coaches and members use the app.');
  }

  const { token, hash } = issueRefreshToken();
  const expiresAt = new Date(Date.now() + HOURS * 60 * 60 * 1000);
  await prisma.refreshToken.create({
    data: { accountId: id, tokenHash: hash, deviceId: DEVICE, expiresAt },
  });
  (await cookies()).set(COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: env().NODE_ENV === 'production',
    path: '/',
    expires: expiresAt,
  });

  await audit({
    action: 'account.login',
    entityType: 'Account',
    entityId: id,
    actorAccountId: id,
    context,
  });
}

/** Who is using the dashboard, or null when they have to sign in. */
export async function currentWebActor(): Promise<Actor | null> {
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
    const actor = await loadActor(session.accountId);
    return canUseDashboard(actor) ? actor : null;
  } catch (error) {
    // Suspended or erased since signing in.
    if (error instanceof ApiError) return null;
    throw error;
  }
}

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
