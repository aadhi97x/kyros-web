import { created, ok } from '@/lib/api/response';
import { authedRoute, parseBody } from '@/lib/api/handler';
import { auditContextFrom } from '@/lib/audit';
import { myPayments, paySchema, startPayment } from '@/domain/money/payments';

/** GET /api/v1/payments: one history for the whole account. */
export const GET = authedRoute(async ({ actor }) => ok(await myPayments(actor.accountId)));

/** POST /api/v1/payments. Sending it twice never charges twice. */
export const POST = authedRoute(async ({ request, actor }) =>
  created(await startPayment(actor, await parseBody(request, paySchema), auditContextFrom(request))),
);
