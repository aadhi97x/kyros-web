import { z } from 'zod';
import { ok } from '@/lib/api/response';
import { parseQuery, route } from '@/lib/api/handler';
import { venueDetail } from '@/domain/venue/service';

const querySchema = z.object({ day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() });

/** GET ?day=: the turf, with that day's slots. */
export const GET = route<{ venueId: string }>(async ({ request, params }) =>
  ok(await venueDetail(params.venueId, parseQuery(request, querySchema).day)),
);
