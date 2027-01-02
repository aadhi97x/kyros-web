import { ok } from '@/lib/api/response';
import { authedRoute } from '@/lib/api/handler';
import { progressOf } from '@/domain/player/reports';

/** GET /api/v1/players/:playerId/progress: attendance and published reports. */
export const GET = authedRoute<{ playerId: string }>(async ({ actor, params }) =>
  ok(await progressOf(actor, params.playerId)),
);
