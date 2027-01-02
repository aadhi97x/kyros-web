import { z } from 'zod';
import { ApiError } from '@/lib/api/errors';
import { ok } from '@/lib/api/response';
import { authedRoute, parseQuery } from '@/lib/api/handler';
import { DAY_MS, istTime } from '@/lib/ist';
import { staffSessions } from '@/domain/club/people';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const querySchema = z.object({ from: day, to: day });

/** GET /api/v1/sessions?from=&to=: both days included, for staff. */
export const GET = authedRoute(async ({ request, actor }) => {
  const query = parseQuery(request, querySchema);
  const from = istTime(query.from);
  const to = new Date(istTime(query.to).getTime() + DAY_MS);
  if (!(to > from) || to.getTime() - from.getTime() > 45 * DAY_MS) {
    throw ApiError.badRequest('Ask for at most 45 days.');
  }
  return ok(await staffSessions(actor, { from, to }));
});
