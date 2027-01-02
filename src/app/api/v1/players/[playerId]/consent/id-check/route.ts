import { created } from '@/lib/api/response';
import { authedRoute, parseBody } from '@/lib/api/handler';
import { auditContextFrom } from '@/lib/audit';
import { askForCheckSchema, askForIdCheck } from '@/domain/consent/in-person';

/** POST: the parent chooses what to agree to, and gets a code to show with an ID. */
export const POST = authedRoute<{ playerId: string }>(async ({ request, actor, params }) => {
  const body = await parseBody(request, askForCheckSchema);
  return created(await askForIdCheck(actor, params.playerId, body, auditContextFrom(request)));
});
