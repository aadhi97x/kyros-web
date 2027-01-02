import { z } from 'zod';
import { created, ok } from '@/lib/api/response';
import { authedRoute, parseBody } from '@/lib/api/handler';
import { bookSeat, releaseSeat } from '@/domain/schedule/seats';

type Params = { sessionId: string };
const bodySchema = z.object({ playerProfileId: z.string().min(1) });

/** POST: takes a place at one session, using a credit. */
export const POST = authedRoute<Params>(async ({ request, actor, params }) =>
  created(await bookSeat(actor, { ...(await parseBody(request, bodySchema)), ...params })),
);

export const DELETE = authedRoute<Params>(async ({ request, actor, params }) =>
  ok(await releaseSeat(actor, { ...(await parseBody(request, bodySchema)), ...params })),
);
