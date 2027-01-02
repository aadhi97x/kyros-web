import { ApiError } from '@/lib/api/errors';
import { ok } from '@/lib/api/response';
import { authedRoute } from '@/lib/api/handler';
import { coachBatches } from '@/domain/club/people';

export const GET = authedRoute(async ({ actor }) => {
  if (actor.coachIds.length + actor.ownedClubIds.length === 0) {
    throw ApiError.forbidden('This account does not run or coach at a club.');
  }
  return ok(await coachBatches(actor));
});
