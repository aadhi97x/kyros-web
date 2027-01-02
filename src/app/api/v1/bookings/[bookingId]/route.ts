import { z } from 'zod';
import { ok } from '@/lib/api/response';
import { authedRoute, parseBody } from '@/lib/api/handler';
import { auditContextFrom } from '@/lib/audit';
import { cancelBooking } from '@/domain/venue/service';

const bodySchema = z.object({ reason: z.string().trim().max(300).optional() });

export const DELETE = authedRoute<{ bookingId: string }>(async ({ request, actor, params }) => {
  const { reason } = await parseBody(request, bodySchema);
  return ok(await cancelBooking(actor, params.bookingId, reason, auditContextFrom(request)));
});
