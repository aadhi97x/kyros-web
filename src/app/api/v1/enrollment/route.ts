import { z } from 'zod';
import { created, ok } from '@/lib/api/response';
import { authedRoute, parseBody, parseQuery } from '@/lib/api/handler';
import { assertOwnsPlayerProfile } from '@/lib/auth/rbac';
import { auditContextFrom } from '@/lib/audit';
import { createEnrollment, enrollmentState } from '@/domain/enrollment/service';
import { projectRemainingSteps } from '@/domain/enrollment/state-machine';

const querySchema = z.object({
  playerProfileId: z.string().min(1),
  clubId: z.string().min(1),
  batchId: z.string().min(1).optional(),
  packageId: z.string().min(1).optional(),
});

/**
 * GET /api/v1/enrollment: the step a player is at.
 *
 * The app shows whatever step comes back and never works out the next one
 * itself, because each club joins players in its own way.
 */
export const GET = authedRoute(async ({ request, actor }) => {
  const query = parseQuery(request, querySchema);
  await assertOwnsPlayerProfile(actor, query.playerProfileId);
  const { config, decision, ...chosen } = await enrollmentState(query);
  return ok({
    ...decision,
    ...chosen,
    // What comes next, leaving out steps this club has switched off.
    remainingSteps: projectRemainingSteps(config, decision.step),
  });
});

const createSchema = z.object({
  playerProfileId: z.string().min(1),
  clubId: z.string().min(1),
  batchId: z.string().min(1),
  packageId: z.string().min(1),
  selectedAddOnNames: z.array(z.string().max(100)).max(20).default([]),
  applyWalletCredit: z.boolean().default(false),
  usePartPayment: z.boolean().default(false),
});

/** POST /api/v1/enrollment: creates the membership and what is to be paid. */
export const POST = authedRoute(async ({ request, actor }) => {
  const body = await parseBody(request, createSchema);
  await assertOwnsPlayerProfile(actor, body.playerProfileId);
  return created(
    await createEnrollment({
      ...body,
      accountId: actor.accountId,
      context: auditContextFrom(request),
    }),
  );
});
