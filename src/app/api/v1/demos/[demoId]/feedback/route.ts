import { ok } from '@/lib/api/response';
import { authedRoute, parseBody } from '@/lib/api/handler';
import { auditContextFrom } from '@/lib/audit';
import { demoFeedbackSchema, recordDemoFeedback } from '@/domain/demo/service';

/** POST /api/v1/demos/:demoId/feedback: what the family then sees after the demo. */
export const POST = authedRoute<{ demoId: string }>(async ({ request, params, actor }) => {
  const body = await parseBody(request, demoFeedbackSchema);
  const demo = await recordDemoFeedback(actor, params.demoId, body, auditContextFrom(request));
  return ok({ id: demo.id, status: demo.status, feedbackRecordedAt: demo.feedbackRecordedAt });
});
