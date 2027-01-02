import { buildPageMeta, paginated } from '@/lib/api/response';
import { parsePagination, parseQuery, route } from '@/lib/api/handler';
import { searchVenues, venueSearchSchema } from '@/domain/venue/service';

/** GET /api/v1/venues: turfs to book. Open to everyone. */
export const GET = route(async ({ request }) => {
  const { page, perPage } = parsePagination(request, 50);
  const { cards, total } = await searchVenues(parseQuery(request, venueSearchSchema), { page, perPage });
  return paginated(cards, buildPageMeta(page, perPage, total));
});
