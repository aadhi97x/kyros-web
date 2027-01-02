import { prisma } from '@/lib/db';
import { created, ok } from '@/lib/api/response';
import { authedRoute, parseBody } from '@/lib/api/handler';
import { auditContextFrom } from '@/lib/audit';
import { fileUrl } from '@/lib/files';
import { clubSchema, createClub } from '@/domain/club/manage';

/** GET /api/v1/clubs: clubs this account owns or coaches at. */
export const GET = authedRoute(async ({ actor }) => {
  const clubs = await prisma.club.findMany({
    where: { id: { in: [...actor.ownedClubIds, ...actor.coachedClubIds] } },
    orderBy: { createdAt: 'asc' },
    select: {
      id: true,
      name: true,
      slug: true,
      logoUrl: true,
      status: true,
      setupStep: true,
      trainingMode: true,
    },
  });
  return ok(
    clubs.map((club) => ({
      ...club,
      logoUrl: fileUrl(club.logoUrl),
      access: actor.ownedClubIds.includes(club.id) ? 'OWNER' : 'COACH',
    })),
  );
});

/** POST /api/v1/clubs: a new club, hidden until it is set up and published. */
export const POST = authedRoute(async ({ request, actor }) => {
  const club = await createClub(actor, await parseBody(request, clubSchema), auditContextFrom(request));
  return created({ id: club.id, name: club.name, slug: club.slug, status: club.status });
});
