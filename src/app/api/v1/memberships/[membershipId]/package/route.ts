import { z } from 'zod';
import { ok } from '@/lib/api/response';
import { authedRoute, parseBody } from '@/lib/api/handler';
import { assertOwnsMembership } from '@/lib/auth/rbac';
import { auditContextFrom } from '@/lib/audit';
import { changePackage, packageChoices } from '@/domain/membership/service';

type Params = { membershipId: string };

/** GET: the packages this membership can change to, and what each would cost. */
export const GET = authedRoute<Params>(async ({ params, actor }) => {
  await assertOwnsMembership(actor, params.membershipId);
  return ok(await packageChoices(params.membershipId));
});

const bodySchema = z.object({ packageId: z.string().min(1) });

export const POST = authedRoute<Params>(async ({ request, params, actor }) => {
  const { packageId } = await parseBody(request, bodySchema);
  await assertOwnsMembership(actor, params.membershipId);
  return ok(
    await changePackage({
      ...params,
      targetPackageId: packageId,
      actorAccountId: actor.accountId,
      context: auditContextFrom(request),
    }),
  );
});
