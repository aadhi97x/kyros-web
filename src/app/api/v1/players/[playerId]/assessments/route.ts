import { created } from '@/lib/api/response';
import { authedRoute, parseBody } from '@/lib/api/handler';
import { auditContextFrom } from '@/lib/audit';
import { assessmentSchema, writeAssessment } from '@/domain/player/reports';

/** POST /api/v1/players/:playerId/assessments, for the coach of the player's batch. */
export const POST = authedRoute<{ playerId: string }>(async ({ request, actor, params }) => {
  const body = await parseBody(request, assessmentSchema);
  return created(await writeAssessment(actor, params.playerId, body, auditContextFrom(request)));
});
