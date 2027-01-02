import { noContent, ok } from '@/lib/api/response';
import { authedRoute, parseBody } from '@/lib/api/handler';
import { auditContextFrom } from '@/lib/audit';
import {
  archivePlayer,
  playerDetail,
  playerPatchSchema,
  updatePlayer,
} from '@/domain/account/service';

type Params = { playerId: string };

export const GET = authedRoute<Params>(async ({ actor, params }) =>
  ok(await playerDetail(actor, params.playerId)),
);

export const PATCH = authedRoute<Params>(async ({ request, actor, params }) => {
  const body = await parseBody(request, playerPatchSchema);
  await updatePlayer(actor, params.playerId, body, auditContextFrom(request));
  return ok(await playerDetail(actor, params.playerId));
});

export const DELETE = authedRoute<Params>(async ({ request, actor, params }) => {
  await archivePlayer(actor, params.playerId, auditContextFrom(request));
  return noContent();
});
