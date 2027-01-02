import { noContent } from '@/lib/api/response';
import { authedRoute } from '@/lib/api/handler';
import { auditContextFrom } from '@/lib/audit';
import { acknowledgeDemo, cancelDemo } from '@/domain/demo/service';

type Params = { demoId: string };

/** PATCH: the family has read the feedback and goes on. */
export const PATCH = authedRoute<Params>(async ({ actor, params }) => {
  await acknowledgeDemo(actor, params.demoId);
  return noContent();
});

export const DELETE = authedRoute<Params>(async ({ request, actor, params }) => {
  await cancelDemo(actor, params.demoId, auditContextFrom(request));
  return noContent();
});
