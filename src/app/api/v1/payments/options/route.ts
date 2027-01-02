import { z } from 'zod';
import { ok } from '@/lib/api/response';
import { authedRoute, parseQuery } from '@/lib/api/handler';
import { paymentOptions } from '@/domain/money/payments';

const id = z.string().min(1).optional();
const querySchema = z
  .object({ instalmentId: id, bookingId: id, demoBookingId: id })
  .refine((query) => Object.values(query).filter(Boolean).length === 1, 'Say what is being paid for.');

/** GET: how something can be paid. */
export const GET = authedRoute(async ({ request, actor }) =>
  ok(await paymentOptions(actor, parseQuery(request, querySchema))),
);
