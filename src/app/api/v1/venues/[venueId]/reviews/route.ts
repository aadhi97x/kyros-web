import { ok } from '@/lib/api/response';
import { authedRoute, parseBody } from '@/lib/api/handler';
import { reviewSchema, saveReview } from '@/domain/club/reviews';

export const PUT = authedRoute<{ venueId: string }>(async ({ request, actor, params }) =>
  ok(await saveReview(actor, { venueId: params.venueId }, await parseBody(request, reviewSchema))),
);
