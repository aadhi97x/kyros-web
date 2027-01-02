import { ok } from '@/lib/api/response';
import { authedRoute, parseBody } from '@/lib/api/handler';
import { assertOwnsMembership } from '@/lib/auth/rbac';
import { auditContextFrom } from '@/lib/audit';
import { cancelMembership, cancelSchema } from '@/domain/membership/service';

/** POST, with `preview: true` to see what would happen first. */
export const POST = authedRoute<{ membershipId: string }>(async ({ request, params, actor }) => {
  const body = await parseBody(request, cancelSchema);
  await assertOwnsMembership(actor, params.membershipId);
  const { verdict } = await cancelMembership({
    ...params,
    ...body,
    actorAccountId: actor.accountId,
    context: auditContextFrom(request),
  });
  return ok({
    effectiveDate: verdict.effectiveDate,
    refundPaise: verdict.refundPaise,
    creditPaise: verdict.creditPaise,
    summary: verdict.summary,
  });
});
