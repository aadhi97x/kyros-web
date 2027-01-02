import { z } from 'zod';
import { noContent } from '@/lib/api/response';
import { authedRoute, parseBody } from '@/lib/api/handler';
import { assertOwnsPlayerProfile } from '@/lib/auth/rbac';
import { requestPlacement } from '@/domain/enrollment/service';

const bodySchema = z.object({
  playerProfileId: z.string().min(1),
  clubId: z.string().min(1),
  note: z.string().trim().max(500).optional(),
});

/** POST: asks the club to choose a batch. */
export const POST = authedRoute(async ({ request, actor }) => {
  const body = await parseBody(request, bodySchema);
  await assertOwnsPlayerProfile(actor, body.playerProfileId);
  await requestPlacement(body);
  return noContent();
});
