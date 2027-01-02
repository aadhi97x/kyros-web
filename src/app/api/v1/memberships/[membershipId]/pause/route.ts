import { ok } from '@/lib/api/response';
import { authedRoute, parseBody } from '@/lib/api/handler';
import { assertOwnsMembership } from '@/lib/auth/rbac';
import { auditContextFrom } from '@/lib/audit';
import { pauseMembership, pauseSchema, resumeMembership } from '@/domain/membership/service';

type Params = { membershipId: string };

/** POST, with `preview: true` to see what would happen first. */
export const POST = authedRoute<Params>(async ({ request, params, actor }) => {
  const body = await parseBody(request, pauseSchema);
  await assertOwnsMembership(actor, params.membershipId);
  const verdict = await pauseMembership({
    ...params,
    ...body,
    actorAccountId: actor.accountId,
    context: auditContextFrom(request),
  });
  return ok({
    pauseDays: verdict.pauseDays,
    creditPaise: verdict.carryoverPaise,
    extendedByDays: verdict.extendPeriodByDays,
    summary: verdict.summary,
  });
});

/** DELETE: back early, or changed their mind. */
export const DELETE = authedRoute<Params>(async ({ request, params, actor }) => {
  await assertOwnsMembership(actor, params.membershipId);
  return ok(
    await resumeMembership({
      ...params,
      actorAccountId: actor.accountId,
      context: auditContextFrom(request),
    }),
  );
});
