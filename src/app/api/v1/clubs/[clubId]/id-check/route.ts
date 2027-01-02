import { z } from 'zod';
import { ok } from '@/lib/api/response';
import { authedRoute, parseBody, parseQuery } from '@/lib/api/handler';
import { auditContextFrom } from '@/lib/audit';
import { confirmCheckSchema, confirmIdCheck, lookUpCheck } from '@/domain/consent/in-person';

type Params = { clubId: string };
const querySchema = z.object({ code: z.string().trim().regex(/^\d{6}$/, 'The code has six digits.') });

/** GET ?code=: whose code it is, to compare with the ID. */
export const GET = authedRoute<Params>(async ({ request, actor, params }) =>
  ok(await lookUpCheck(actor, params.clubId, parseQuery(request, querySchema).code)),
);

/** POST: staff have seen the ID. Records the consent the parent chose. */
export const POST = authedRoute<Params>(async ({ request, actor, params }) => {
  const body = await parseBody(request, confirmCheckSchema.omit({ clubId: true }));
  return ok(await confirmIdCheck(actor, { ...body, clubId: params.clubId }, auditContextFrom(request)));
});
