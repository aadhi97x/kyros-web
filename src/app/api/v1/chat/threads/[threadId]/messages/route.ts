import { created, ok } from '@/lib/api/response';
import { authedRoute, parseBody, parsePagination } from '@/lib/api/handler';
import { messageSchema, postMessage, readThread } from '@/domain/chat/service';

type Params = { threadId: string };

/** GET /api/v1/chat/threads/:threadId/messages: also marks the thread read. */
export const GET = authedRoute<Params>(async ({ request, params, actor }) => {
  const { page, perPage } = parsePagination(request, 100);
  return ok(await readThread(actor, params.threadId, page, perPage));
});

/** POST /api/v1/chat/threads/:threadId/messages */
export const POST = authedRoute<Params>(async ({ request, params, actor }) =>
  created(await postMessage(actor, params.threadId, await parseBody(request, messageSchema))),
);
