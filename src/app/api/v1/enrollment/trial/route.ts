import { z } from 'zod';
import { created, ok } from '@/lib/api/response';
import { authedRoute, parseBody, parseQuery } from '@/lib/api/handler';
import { prisma } from '@/lib/db';
import { assertOwnsPlayerProfile } from '@/lib/auth/rbac';
import { bookTrial } from '@/domain/enrollment/service';

/** GET ?batchId=: the coming sessions a trial can be taken at. */
export const GET = authedRoute(async ({ request }) => {
  const { batchId } = parseQuery(request, z.object({ batchId: z.string().min(1) }));
  return ok(
    await prisma.session.findMany({
      where: {
        batchId,
        status: 'SCHEDULED',
        startsAt: { gt: new Date() },
        batch: { isActive: true, club: { status: 'PUBLISHED' } },
      },
      orderBy: { startsAt: 'asc' },
      take: 12,
      select: {
        id: true,
        startsAt: true,
        endsAt: true,
        centre: { select: { id: true, name: true } },
      },
    }),
  );
});

const bodySchema = z.object({
  playerProfileId: z.string().min(1),
  clubId: z.string().min(1),
  batchId: z.string().min(1),
  packageId: z.string().min(1).optional(),
  sessionId: z.string().min(1),
});

export const POST = authedRoute(async ({ request, actor }) => {
  const body = await parseBody(request, bodySchema);
  await assertOwnsPlayerProfile(actor, body.playerProfileId);
  return created(await bookTrial(body));
});
