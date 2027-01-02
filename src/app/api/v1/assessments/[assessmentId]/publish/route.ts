import { noContent } from '@/lib/api/response';
import { authedRoute } from '@/lib/api/handler';
import { auditContextFrom } from '@/lib/audit';
import { publishAssessment } from '@/domain/player/reports';

export const POST = authedRoute<{ assessmentId: string }>(async ({ request, actor, params }) => {
  await publishAssessment(actor, params.assessmentId, auditContextFrom(request));
  return noContent();
});
