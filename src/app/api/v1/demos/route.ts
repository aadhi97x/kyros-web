import { z } from 'zod';
import { created, ok } from '@/lib/api/response';
import { authedRoute, parseBody, parseQuery } from '@/lib/api/handler';
import { auditContextFrom } from '@/lib/audit';
import { bookDemo, bookDemoSchema, openDemoSlots } from '@/domain/demo/service';

/** GET /api/v1/demos?clubId=: slots that can be booked now. */
export const GET = authedRoute(async ({ request }) =>
  ok(await openDemoSlots(parseQuery(request, z.object({ clubId: z.string().min(1) })).clubId)),
);

/** POST /api/v1/demos */
export const POST = authedRoute(async ({ request, actor }) => {
  const demo = await bookDemo(actor, await parseBody(request, bookDemoSchema), auditContextFrom(request));
  return created({
    id: demo.id,
    status: demo.status,
    scheduledAt: demo.scheduledAt,
    feePaise: demo.feePaise,
  });
});
