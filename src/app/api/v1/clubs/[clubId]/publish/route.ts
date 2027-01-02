import { ok } from '@/lib/api/response';
import { authedRoute } from '@/lib/api/handler';
import { auditContextFrom } from '@/lib/audit';
import { publishClub } from '@/domain/club/manage';

/** POST /api/v1/clubs/:clubId/publish */
export const POST = authedRoute<{ clubId: string }>(async ({ request, params, actor }) => {
  const club = await publishClub(actor, params.clubId, auditContextFrom(request));
  return ok({ id: club.id, name: club.name, status: club.status, publishedAt: club.publishedAt });
});
