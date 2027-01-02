import { DAY_MS, istDay, istTime } from '@/lib/ist';
import { ok } from '@/lib/api/response';
import { authedRoute } from '@/lib/api/handler';
import { staffSessions } from '@/domain/club/people';

/** GET /api/v1/sessions/today: with full rosters, so that marking works offline. */
export const GET = authedRoute(async ({ actor }) => {
  const from = istTime(istDay());
  const sessions = await staffSessions(actor, { from, to: new Date(from.getTime() + DAY_MS) });
  return ok(sessions.filter((session) => session.status !== 'CANCELLED'));
});
