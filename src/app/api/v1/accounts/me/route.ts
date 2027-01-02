import { z } from 'zod';
import { noContent, ok } from '@/lib/api/response';
import { authedRoute, parseBody } from '@/lib/api/handler';
import { auditContextFrom } from '@/lib/audit';
import {
  accountPatchSchema,
  accountSummary,
  requestErasure,
  updateAccount,
} from '@/domain/account/service';
import { openInvitation } from '@/domain/club/invites';

/** GET /api/v1/accounts/me */
export const GET = authedRoute(async ({ actor }) =>
  ok({ ...(await accountSummary(actor)), invitation: await openInvitation(actor.accountId) }),
);

/** PATCH /api/v1/accounts/me */
export const PATCH = authedRoute(async ({ request, actor }) =>
  ok({
    ...(await updateAccount(actor, await parseBody(request, accountPatchSchema))),
    invitation: await openInvitation(actor.accountId),
  }),
);

const deleteSchema = z.object({ password: z.string().min(1).max(128) });

/** DELETE /api/v1/accounts/me: ends memberships now, erases the data in a week. */
export const DELETE = authedRoute(async ({ request, actor }) => {
  const { password } = await parseBody(request, deleteSchema);
  await requestErasure(actor, password, auditContextFrom(request));
  return noContent();
});
