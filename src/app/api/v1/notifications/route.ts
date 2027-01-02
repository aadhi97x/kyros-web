import { z } from 'zod';
import { prisma } from '@/lib/db';
import { noContent, ok } from '@/lib/api/response';
import { authedRoute, parseBody } from '@/lib/api/handler';

export const GET = authedRoute(async ({ actor }) => {
  const rows = await prisma.notification.findMany({
    where: { accountId: actor.accountId },
    orderBy: { createdAt: 'desc' },
    take: 100,
    include: { playerProfile: { select: { id: true, fullName: true } } },
  });
  return ok(
    rows.map((row) => ({
      id: row.id,
      type: row.type,
      title: row.title,
      body: row.body,
      data: (row.data ?? {}) as Record<string, string>,
      player: row.playerProfile,
      readAt: row.readAt,
      createdAt: row.createdAt,
    })),
  );
});

/** PATCH: marks the given ones as read, or all of them. */
export const PATCH = authedRoute(async ({ request, actor }) => {
  const { ids } = await parseBody(request, z.object({ ids: z.array(z.string()).max(200).optional() }));
  await prisma.notification.updateMany({
    where: { accountId: actor.accountId, readAt: null, ...(ids ? { id: { in: ids } } : {}) },
    data: { readAt: new Date() },
  });
  return noContent();
});
