import { ok } from '@/lib/api/response';
import { authedRoute, optionalAuthRoute, parseBody } from '@/lib/api/handler';
import { clubReviews, reviewSchema, saveReview } from '@/domain/club/reviews';

type Params = { clubId: string };

export const GET = optionalAuthRoute<Params>(async ({ actor, params }) =>
  ok(await clubReviews(params.clubId, actor?.accountId)),
);

export const PUT = authedRoute<Params>(async ({ request, actor, params }) =>
  ok(await saveReview(actor, { clubId: params.clubId }, await parseBody(request, reviewSchema))),
);
