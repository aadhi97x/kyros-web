import { created, ok } from '@/lib/api/response';
import { authedRoute, parseBody } from '@/lib/api/handler';
import { directThreadSchema, myThreads, openDirectThread } from '@/domain/chat/service';

/** GET /api/v1/chat/threads */
export const GET = authedRoute(async ({ actor }) => ok(await myThreads(actor)));

/** POST /api/v1/chat/threads: open the private conversation with a club. */
export const POST = authedRoute(async ({ request, actor }) =>
  created(await openDirectThread(actor, await parseBody(request, directThreadSchema))),
);
