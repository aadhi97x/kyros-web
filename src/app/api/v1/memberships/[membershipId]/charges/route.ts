import { z } from 'zod';
import { created, noContent } from '@/lib/api/response';
import { authedRoute, parseBody } from '@/lib/api/handler';
import { assertOwnsMembership } from '@/lib/auth/rbac';
import { buyCredits, dropCharge } from '@/domain/membership/service';

type Params = { membershipId: string };

/** POST: another pack of sessions. */
export const POST = authedRoute<Params>(async ({ params, actor }) => {
  await assertOwnsMembership(actor, params.membershipId);
  return created(await buyCredits(params.membershipId));
});

/** DELETE: drops a pack or a package change that is not paid yet. */
export const DELETE = authedRoute<Params>(async ({ request, params, actor }) => {
  const { instalmentId } = await parseBody(request, z.object({ instalmentId: z.string().min(1) }));
  await assertOwnsMembership(actor, params.membershipId);
  await dropCharge(params.membershipId, instalmentId);
  return noContent();
});
