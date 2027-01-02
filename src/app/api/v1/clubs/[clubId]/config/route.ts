import { z } from 'zod';
import { prisma } from '@/lib/db';
import { ok } from '@/lib/api/response';
import { authedRoute, parseBody } from '@/lib/api/handler';
import { assertClubOwner } from '@/lib/auth/rbac';
import { describeConfig, parseClubConfig } from '@/domain/config/engine';
import { updateConfig } from '@/domain/club/manage';
import { auditContextFrom } from '@/lib/audit';

type Params = { clubId: string };

/**
 * GET /api/v1/clubs/:clubId/config
 *
 * The owner's full config — every toggle from spec 3.2, plus a plain-language
 * summary for the wizard's review step.
 */
export const GET = authedRoute<Params>(async ({ params, actor }) => {
  assertClubOwner(actor, params.clubId);

  const club = await prisma.club.findUniqueOrThrow({
    where: { id: params.clubId },
    select: { config: true, setupStep: true, status: true },
  });

  const config = parseClubConfig(club.config);

  return ok({
    config,
    setupStep: club.setupStep,
    status: club.status,
    summary: describeConfig(config),
  });
});

/**
 * PATCH /api/v1/clubs/:clubId/config
 *
 * Accepts a partial update from one wizard step. The whole object is
 * re-validated — a change here can invalidate a combination set three steps
 * earlier, and the owner needs to hear about it now rather than when a member
 * hits a dead end.
 */
export const PATCH = authedRoute<Params>(async ({ request, params, actor }) => {
  // Deliberately unvalidated at this layer: the config engine owns the schema,
  // and duplicating it here would guarantee the two drift apart.
  const patch = await parseBody(request, z.record(z.string(), z.unknown()));
  const next = await updateConfig(actor, params.clubId, patch, auditContextFrom(request));
  return ok({ config: next, summary: describeConfig(next) });
});
