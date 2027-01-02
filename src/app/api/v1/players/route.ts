import { prisma } from '@/lib/db';
import { created, ok } from '@/lib/api/response';
import { authedRoute, parseBody } from '@/lib/api/handler';
import { auditContextFrom } from '@/lib/audit';
import { fileUrl } from '@/lib/files';
import { createPlayer, newPlayerSchema } from '@/domain/account/service';
import { getConsentStatus } from '@/domain/consent/service';
import { ageInYearsOn } from '@/domain/player/age';

/** GET /api/v1/players: the players on this account. */
export const GET = authedRoute(async ({ actor }) => {
  const profiles = await prisma.playerProfile.findMany({
    where: { accountId: actor.accountId, status: 'ACTIVE' },
    orderBy: { createdAt: 'asc' },
    include: {
      memberships: {
        where: { status: { notIn: ['CANCELLED', 'EXPIRED'] } },
        select: {
          id: true,
          status: true,
          batch: { select: { id: true, name: true, club: { select: { id: true, name: true } } } },
        },
      },
    },
  });
  return ok(
    await Promise.all(
      profiles.map(async (profile) => {
        const consent = await getConsentStatus(profile.id);
        return {
          id: profile.id,
          fullName: profile.fullName,
          dateOfBirth: profile.dateOfBirth,
          ageYears: ageInYearsOn(profile.dateOfBirth),
          gender: profile.gender,
          photoUrl: fileUrl(profile.photoUrl),
          positions: profile.positions,
          preferredFoot: profile.preferredFoot,
          isMinor: profile.isMinor,
          status: profile.status,
          joinDate: profile.joinDate,
          consent: {
            required: profile.isMinor,
            satisfied: consent.satisfied,
            activeScopes: consent.activeScopes,
            missingRequiredScopes: consent.missingRequiredScopes,
            grantedAt: consent.grantedAt,
          },
          memberships: profile.memberships,
        };
      }),
    ),
  );
});

/** POST /api/v1/players. Whether the player is a minor follows from the date of birth. */
export const POST = authedRoute(async ({ request, actor }) =>
  created(await createPlayer(actor, await parseBody(request, newPlayerSchema), auditContextFrom(request))),
);
