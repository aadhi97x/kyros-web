import { prisma } from '../db';
import { issueRefreshToken, signAccessToken } from './jwt';
import { signedInAccount } from './roles';

/** Everything `signedInAccount` and the access token need. */
export const sessionAccountSelect = {
  id: true,
  name: true,
  phone: true,
  role: true,
  type: true,
  status: true,
  clubsOwned: { select: { id: true } },
  coachProfiles: { where: { isActive: true }, select: { id: true } },
  venuesOwned: { select: { id: true } },
} as const;

/** Signs an account in to the app. Whoever calls this has proved who they are. */
export async function issueAppSession(accountId: string, deviceId?: string) {
  const account = await prisma.account.update({
    where: { id: accountId },
    data: { lastLoginAt: new Date() },
    select: sessionAccountSelect,
  });
  const refresh = issueRefreshToken();
  await prisma.refreshToken.create({
    data: { accountId, tokenHash: refresh.hash, deviceId, expiresAt: refresh.expiresAt },
  });
  const accessToken = await signAccessToken({
    sub: account.id,
    role: account.role,
    coachId: account.coachProfiles[0]?.id,
    clubIds: account.clubsOwned.map((club) => club.id),
    venueIds: account.venuesOwned.map((venue) => venue.id),
  });
  return {
    accessToken,
    refreshToken: refresh.token,
    expiresAt: refresh.expiresAt,
    account: signedInAccount(account),
  };
}
