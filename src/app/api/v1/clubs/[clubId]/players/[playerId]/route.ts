import { ok } from '@/lib/api/response';
import { authedRoute } from '@/lib/api/handler';
import { playerForStaff } from '@/domain/club/people';
import { reportsWrittenBy } from '@/domain/player/reports';

type Params = { clubId: string; playerId: string };

/** GET: a player as the staff of this club may see them. */
export const GET = authedRoute<Params>(async ({ actor, params }) => {
  const { memberships, account, ...player } = await playerForStaff(
    actor,
    params.clubId,
    params.playerId,
  );
  return ok({
    ...player,
    parentId: account.id,
    parentName: account.name,
    parentPhone: account.phone,
    batches: memberships
      .filter((row) => ['ACTIVE', 'PAUSED'].includes(row.status))
      .map((row) => ({ id: row.batch.id, name: row.batch.name, status: row.status })),
    reports: player.mayAssess ? await reportsWrittenBy(params.clubId, params.playerId) : [],
  });
});
