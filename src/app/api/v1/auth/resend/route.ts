import { z } from 'zod';
import { ok } from '@/lib/api/response';
import { parseBody, route } from '@/lib/api/handler';
import { resendOtp } from '@/lib/auth/otp';
import { auditContextFrom } from '@/lib/audit';

const bodySchema = z.object({ challengeId: z.string().min(1).max(64) });

/**
 * POST /api/v1/auth/resend
 *
 * Another code in place of one that did not arrive. The answer has a new
 * challengeId, which is the one to verify with.
 */
export const POST = route(async ({ request }) => {
  const { challengeId } = await parseBody(request, bodySchema);
  return ok(await resendOtp(challengeId, auditContextFrom(request)));
});
