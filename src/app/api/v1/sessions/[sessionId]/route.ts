import { z } from 'zod';
import { noContent } from '@/lib/api/response';
import { authedRoute, parseBody } from '@/lib/api/handler';
import { auditContextFrom } from '@/lib/audit';
import { cancelSession, sessionChangeSchema, updateSession } from '@/domain/schedule/service';

type Params = { sessionId: string };

/** PATCH: coaches write notes and the topic; the owner also moves the session. */
export const PATCH = authedRoute<Params>(async ({ request, actor, params }) => {
  const body = await parseBody(request, sessionChangeSchema);
  await updateSession(actor, params.sessionId, body, auditContextFrom(request));
  return noContent();
});

const cancelSchema = z.object({ reason: z.string().trim().max(300).default('') });

export const DELETE = authedRoute<Params>(async ({ request, actor, params }) => {
  const { reason } = await parseBody(request, cancelSchema);
  await cancelSession(actor, params.sessionId, reason, auditContextFrom(request));
  return noContent();
});
