import { ok } from '@/lib/api/response';
import { authedRoute } from '@/lib/api/handler';
import { familySchedule } from '@/domain/schedule/service';

/** GET /api/v1/schedule: the family's training for the next two weeks. */
export const GET = authedRoute(async ({ actor }) => ok(await familySchedule(actor.accountId)));
