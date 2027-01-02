import { noContent } from '@/lib/api/response';
import { authedRoute, parseBody } from '@/lib/api/handler';
import { auditContextFrom } from '@/lib/audit';
import { changePassword, changePasswordSchema } from '@/domain/account/service';

/** POST /api/v1/auth/password: signs out every other device. */
export const POST = authedRoute(async ({ request, actor }) => {
  const body = await parseBody(request, changePasswordSchema);
  await changePassword(actor, body, auditContextFrom(request));
  return noContent();
});
