/**
 * Ratings and reports a coach writes about a player.
 *
 * Rating a child is a purpose the parent can turn down, so every write checks
 * for it. Families see a report once it is published, and nothing before.
 */

import { z } from 'zod';
import { prisma } from '@/lib/db';
import { ApiError } from '@/lib/api/errors';
import { audit, type AuditContext } from '@/lib/audit';
import { notify } from '@/lib/notify';
import { assertCanManageBatch, assertOwnsPlayerProfile, clubAccessOf } from '@/lib/auth/rbac';
import type { Actor } from '@/lib/auth/session';
import { assertMayProcess } from '../consent/service';

export const SKILLS = [
  'Dribbling',
  'Passing',
  'Shooting',
  'First touch',
  'Defending',
  'Positioning',
  'Fitness',
  'Attitude',
] as const;

export const assessmentSchema = z
  .object({
    batchId: z.string().min(1),
    period: z.enum(['SESSION', 'MONTHLY', 'QUARTERLY', 'ANNUAL']).default('SESSION'),
    sessionId: z.string().min(1).optional(),
    skillRatings: z.record(z.string().max(40), z.number().int().min(1).max(5)),
    notes: z.string().trim().max(4000).default(''),
    publish: z.boolean().default(false),
  })
  .refine(({ skillRatings, notes }) => Object.keys(skillRatings).length > 0 || notes, {
    message: 'Rate a skill or write a note.',
  });

export async function writeAssessment(
  actor: Actor,
  playerProfileId: string,
  input: z.infer<typeof assessmentSchema>,
  context?: AuditContext,
) {
  const { clubId } = await assertCanManageBatch(actor, input.batchId);
  const member = await prisma.membership.findFirst({
    where: { playerProfileId, batchId: input.batchId, status: { in: ['ACTIVE', 'PAUSED'] } },
    include: { playerProfile: true, batch: { select: { coachId: true, club: { select: { name: true } } } } },
  });
  if (!member) throw ApiError.forbidden('This player is not in that batch.');
  await assertMayProcess(playerProfileId, 'COACH_ASSESSMENTS');
  const coachId = actor.coachIdByClub[clubId];
  if (!coachId) throw ApiError.badRequest('Add yourself as a coach of the club to write reports.');
  if (input.sessionId) {
    const session = await prisma.session.count({
      where: { id: input.sessionId, batchId: input.batchId },
    });
    if (session === 0) throw ApiError.badRequest('That session is not one of this batch.');
  }
  const assessment = await prisma.assessment.create({
    data: {
      playerProfileId,
      coachId,
      sessionId: input.sessionId,
      period: input.period,
      skillRatings: input.skillRatings,
      notes: input.notes || null,
      publishedAt: input.publish ? new Date() : null,
    },
  });
  if (input.publish) await tellFamily(actor, assessment.id, context);
  return view(assessment);
}

export async function publishAssessment(actor: Actor, assessmentId: string, context?: AuditContext) {
  const found = await prisma.assessment.findUnique({
    where: { id: assessmentId },
    include: { coach: { select: { clubId: true } } },
  });
  if (!found) throw ApiError.notFound('Report');
  const owner = clubAccessOf(actor, found.coach.clubId) === 'OWNER';
  if (!owner && !actor.coachIds.includes(found.coachId)) {
    throw ApiError.forbidden('Another coach wrote that report.');
  }
  await assertMayProcess(found.playerProfileId, 'COACH_ASSESSMENTS');
  const { count } = await prisma.assessment.updateMany({
    where: { id: assessmentId, publishedAt: null },
    data: { publishedAt: new Date() },
  });
  if (count > 0) await tellFamily(actor, assessmentId, context);
}

async function tellFamily(actor: Actor, assessmentId: string, context?: AuditContext): Promise<void> {
  const { playerProfile, coach } = await prisma.assessment.findUniqueOrThrow({
    where: { id: assessmentId },
    include: { playerProfile: true, coach: { include: { club: { select: { name: true } } } } },
  });
  await notify({
    accountId: playerProfile.accountId,
    playerProfileId: playerProfile.id,
    type: 'REPORT_PUBLISHED',
    title: 'New report',
    body: `${coach.name} at ${coach.club.name} has written a report for ${playerProfile.fullName}.`,
    data: { playerId: playerProfile.id, assessmentId },
  });
  await audit({
    action: 'assessment.published',
    entityType: 'Assessment',
    entityId: assessmentId,
    actorAccountId: actor.accountId,
    metadata: { playerProfileId: playerProfile.id },
    context,
  });
}

const view = (row: {
  id: string;
  period: string;
  skillRatings: unknown;
  notes: string | null;
  publishedAt: Date | null;
  createdAt: Date;
}) => ({
  id: row.id,
  period: row.period,
  skillRatings: row.skillRatings as Record<string, number>,
  notes: row.notes,
  publishedAt: row.publishedAt,
  createdAt: row.createdAt,
});

export async function reportsWrittenBy(clubId: string, playerProfileId: string) {
  const rows = await prisma.assessment.findMany({
    where: { playerProfileId, coach: { clubId } },
    orderBy: { createdAt: 'desc' },
    take: 50,
    include: { coach: { select: { name: true } } },
  });
  return rows.map((row) => ({ ...view(row), coachName: row.coach.name }));
}

/** A family's view of how a player is doing: published reports and attendance. */
export async function progressOf(actor: Actor, playerProfileId: string) {
  await assertOwnsPlayerProfile(actor, playerProfileId);
  const [reports, attendances] = await Promise.all([
    prisma.assessment.findMany({
      where: { playerProfileId, publishedAt: { not: null } },
      orderBy: { publishedAt: 'desc' },
      take: 50,
      include: { coach: { select: { name: true, club: { select: { name: true } } } } },
    }),
    prisma.attendance.findMany({
      where: { playerProfileId },
      orderBy: { session: { startsAt: 'desc' } },
      take: 60,
      include: { session: { select: { startsAt: true, batch: { select: { name: true } } } } },
    }),
  ]);
  const count = (status: string) => attendances.filter((row) => row.status === status).length;
  const came = count('PRESENT') + count('LATE');
  const counted = came + count('ABSENT');
  return {
    attendance: {
      attended: came,
      missed: count('ABSENT'),
      excused: count('EXCUSED'),
      percent: counted === 0 ? null : Math.round((came / counted) * 100),
      recent: attendances.slice(0, 30).map((row) => ({
        sessionId: row.sessionId,
        startsAt: row.session.startsAt,
        batchName: row.session.batch.name,
        status: row.status,
      })),
    },
    reports: reports.map((row) => ({
      ...view(row),
      coachName: row.coach.name,
      clubName: row.coach.club.name,
    })),
  };
}
