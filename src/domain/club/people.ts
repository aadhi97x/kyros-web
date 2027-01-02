/** What staff see of players: lists, one player's page, and today's sessions. */

import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { ApiError } from '@/lib/api/errors';
import { fileUrl } from '@/lib/files';
import { assertCanManageBatch, assertClubOwner, assertClubStaff, clubAccessOf } from '@/lib/auth/rbac';
import type { Actor } from '@/lib/auth/session';
import { playersConsentingTo } from '../consent/service';
import { ageInYearsOn } from '../player/age';
import { marksCloseAt } from '../attendance/service';
import { parseClubConfigSafe } from '@/domain/config/engine';
import { rostersOf } from '../schedule/service';

/** The scope a parent allows for their child's picture. */
const PHOTO_SCOPE = 'PHOTOS_INTERNAL' as const;

const ofCoach = (actor: Actor, clubId: string): Prisma.BatchWhereInput =>
  clubAccessOf(actor, clubId) === 'COACH' ? { coachId: actor.coachIdByClub[clubId] } : {};

export async function clubMembers(
  actor: Actor,
  clubId: string,
  filter: { q?: string; batchId?: string; status?: string } = {},
) {
  assertClubStaff(actor, clubId);
  const contains = { contains: filter.q, mode: 'insensitive' } as const;
  const rows = await prisma.membership.findMany({
    where: {
      batch: { clubId, ...ofCoach(actor, clubId) },
      ...(filter.batchId ? { batchId: filter.batchId } : {}),
      status: filter.status
        ? (filter.status as 'ACTIVE')
        : { in: ['ACTIVE', 'PAUSED', 'PENDING_PAYMENT', 'PENDING_APPROVAL'] },
      ...(filter.q
        ? {
            playerProfile: {
              OR: [{ fullName: contains }, { account: { name: contains } }, { account: { phone: contains } }],
            },
          }
        : {}),
    },
    orderBy: { playerProfile: { fullName: 'asc' } },
    take: 1000,
    include: {
      batch: { select: { id: true, name: true } },
      package: { select: { tierName: true } },
      playerProfile: {
        select: {
          id: true,
          fullName: true,
          dateOfBirth: true,
          account: { select: { id: true, name: true, phone: true } },
        },
      },
      instalments: { where: { paidAt: null }, select: { amountPaise: true, overdue: true } },
    },
  });
  return rows.map((row) => {
    const live = !['CANCELLED', 'EXPIRED'].includes(row.status);
    return {
      membershipId: row.id,
      status: row.status,
      startDate: row.startDate,
      endsOn: live ? row.cancellationEffectiveAt : row.endDate,
      batch: row.batch,
      packageName: row.package.tierName,
      creditsRemaining: row.creditsRemaining,
      player: {
        id: row.playerProfile.id,
        fullName: row.playerProfile.fullName,
        ageYears: ageInYearsOn(row.playerProfile.dateOfBirth),
      },
      account: row.playerProfile.account,
      owedPaise: live ? row.instalments.reduce((sum, { amountPaise }) => sum + amountPaise, 0) : 0,
      overdue: live && row.instalments.some(({ overdue }) => overdue),
    };
  });
}

/** One player as the staff of a club may see them. */
export async function playerForStaff(actor: Actor, clubId: string, playerId: string) {
  assertClubStaff(actor, clubId);
  const owner = clubAccessOf(actor, clubId) === 'OWNER';
  const mine: Prisma.PlayerProfileWhereInput = {
    OR: [
      { memberships: { some: { batch: { clubId, ...ofCoach(actor, clubId) } } } },
      { trials: { some: { batch: { clubId, ...ofCoach(actor, clubId) } } } },
      { demoBookings: { some: { clubId } } },
      ...(owner
        ? [
            { waitlistEntries: { some: { batch: { clubId } } } },
            { placements: { some: { clubId } } },
          ]
        : []),
    ],
  };
  const player = await prisma.playerProfile.findFirst({
    where: { id: playerId, ...mine },
    include: {
      account: { select: { id: true, name: true, phone: true, email: true } },
      _count: {
        select: {
          trials: { where: { batch: { clubId }, status: 'BOOKED', session: { endsAt: { gt: new Date() } } } },
          demoBookings: { where: { clubId, status: 'CONFIRMED' } },
        },
      },
      memberships: {
        where: { batch: { clubId } },
        orderBy: { createdAt: 'desc' },
        include: {
          package: true,
          batch: { select: { id: true, name: true, mode: true } },
          instalments: { orderBy: { sequence: 'asc' } },
          pauses: { orderBy: { startDate: 'desc' } },
        },
      },
      attendances: {
        where: { session: { batch: { clubId } } },
        orderBy: { session: { startsAt: 'desc' } },
        take: 40,
        include: { session: { select: { startsAt: true, batch: { select: { name: true } } } } },
      },
    },
  });
  if (!player) throw ApiError.forbidden('This player has no connection with your club.');

  const [medical, photo, assess] = await Promise.all([
    playersConsentingTo('MEDICAL_EMERGENCY', [playerId]),
    playersConsentingTo(PHOTO_SCOPE, [playerId]),
    playersConsentingTo('COACH_ASSESSMENTS', [playerId]),
  ]);
  // Agreed to for as long as the player trains here, and no longer.
  const here =
    player.memberships.some((row) => !['CANCELLED', 'EXPIRED'].includes(row.status)) ||
    player._count.trials + player._count.demoBookings > 0;
  if (!here) {
    medical.clear();
    photo.clear();
    assess.clear();
  }
  return {
    id: player.id,
    fullName: player.fullName,
    dateOfBirth: player.dateOfBirth,
    ageYears: ageInYearsOn(player.dateOfBirth),
    isMinor: player.isMinor,
    positions: player.positions,
    preferredFoot: player.preferredFoot,
    heightCm: player.heightCm,
    weightKg: player.weightKg,
    photoUrl: photo.has(playerId) ? fileUrl(player.photoUrl) : null,
    medicalNotes: medical.has(playerId) ? player.medicalNotes : null,
    emergencyName: medical.has(playerId) ? player.emergencyName : null,
    emergencyPhone: medical.has(playerId) ? player.emergencyPhone : null,
    emergencyRelation: medical.has(playerId) ? player.emergencyRelation : null,
    medicalShared: medical.has(playerId),
    mayAssess: assess.has(playerId),
    account: player.account,
    memberships: player.memberships,
    attendances: player.attendances.map((row) => ({
      sessionId: row.sessionId,
      startsAt: row.session.startsAt,
      batchName: row.session.batch.name,
      status: row.status,
    })),
  };
}

/** Sessions somebody coaches or owns, each with everything needed offline. */
export async function staffSessions(
  actor: Actor,
  { from, to, clubId }: { from: Date; to: Date; clubId?: string },
) {
  if (actor.coachIds.length === 0 && actor.ownedClubIds.length === 0 && !actor.isPlatformAdmin) {
    throw ApiError.forbidden('This account does not run or coach at a club.');
  }
  if (clubId) assertClubStaff(actor, clubId);
  const sessions = await prisma.session.findMany({
    where: {
      startsAt: { gte: from, lt: to },
      ...(clubId ? { batch: { clubId } } : {}),
      ...(clubId && clubAccessOf(actor, clubId) === 'OWNER'
        ? {}
        : {
            OR: [
              { coachId: { in: actor.coachIds } },
              { batch: { coachId: { in: actor.coachIds } } },
              { batch: { clubId: { in: actor.ownedClubIds } } },
            ],
          }),
    },
    orderBy: { startsAt: 'asc' },
    take: 500,
    include: {
      batch: {
        select: {
          id: true,
          name: true,
          mode: true,
          syllabus: true,
          coach: { select: { id: true, name: true } },
          club: { select: { id: true, name: true, config: true } },
        },
      },
      coach: { select: { id: true, name: true } },
      centre: {
        select: {
          id: true,
          name: true,
          address: true,
          latitude: true,
          longitude: true,
          geofenceRadiusM: true,
        },
      },
      attendances: { select: { playerProfileId: true, status: true } },
      checkIns: { select: { coachId: true, checkedInAt: true, minutesLate: true } },
    },
  });
  const rosters = await rostersOf(sessions.map(({ id }) => id));
  const playerIds = [...new Set([...rosters.values()].flat().map((row) => row.playerProfileId))];
  const [players, medical, photos] = await Promise.all([
    prisma.playerProfile.findMany({
      where: { id: { in: playerIds } },
      select: { id: true, fullName: true, photoUrl: true, positions: true, medicalNotes: true },
    }),
    playersConsentingTo('MEDICAL_EMERGENCY', playerIds),
    playersConsentingTo(PHOTO_SCOPE, playerIds),
  ]);
  const byId = new Map(players.map((player) => [player.id, player]));

  return sessions.map((session) => {
    const marks = new Map(session.attendances.map((row) => [row.playerProfileId, row.status]));
    const roster = (rosters.get(session.id) ?? [])
      .map((row) => {
        const player = byId.get(row.playerProfileId)!;
        return {
          playerProfileId: player.id,
          fullName: player.fullName,
          photoUrl: photos.has(player.id) ? fileUrl(player.photoUrl) : null,
          positions: player.positions,
          // Needed at the pitch, and only with the parent's agreement.
          medicalNotes: medical.has(player.id) ? player.medicalNotes : null,
          kind: row.kind,
          paused: row.paused,
          expected: row.expected,
          currentMark: marks.get(player.id) ?? null,
        };
      })
      .sort((a, b) => Number(b.expected) - Number(a.expected) || a.fullName.localeCompare(b.fullName));
    const expected = roster.filter((row) => row.expected);
    const coach = session.coach ?? session.batch.coach;
    const checkIn = session.checkIns.find((row) => actor.coachIds.includes(row.coachId));
    return {
      id: session.id,
      startsAt: session.startsAt,
      endsAt: session.endsAt,
      status: session.status,
      cancelReason: session.cancelReason,
      syllabusModule: session.syllabusModule,
      syllabus: syllabusTitles(session.batch.syllabus),
      notes: session.notes,
      batch: { id: session.batch.id, name: session.batch.name, mode: session.batch.mode },
      club: { id: session.batch.club.id, name: session.batch.club.name },
      centre: session.centre,
      coach,
      checkedInAt: checkIn?.checkedInAt ?? null,
      // Owners can always correct; a coach for as long as the club allows.
      marksCloseAt:
        clubAccessOf(actor, session.batch.club.id) === 'OWNER'
          ? null
          : marksCloseAt(session.endsAt, parseClubConfigSafe(session.batch.club.config).config),
      attendanceComplete: expected.length > 0 && expected.every((row) => row.currentMark !== null),
      roster,
    };
  });
}

export function syllabusOf(value: unknown): Array<{ title: string; detail: string }> {
  return Array.isArray(value)
    ? value.flatMap((row) =>
        typeof row === 'object' && row && 'title' in row
          ? [{ title: String(row.title), detail: 'detail' in row ? String(row.detail) : '' }]
          : [],
      )
    : [];
}
const syllabusTitles = (value: unknown) => syllabusOf(value).map(({ title }) => title);

/** The batches a coach runs, with the players in each. */
export async function coachBatches(actor: Actor) {
  const batches = await prisma.batch.findMany({
    where: {
      isActive: true,
      OR: [{ coachId: { in: actor.coachIds } }, { clubId: { in: actor.ownedClubIds } }],
    },
    orderBy: { name: 'asc' },
    include: {
      club: { select: { id: true, name: true } },
      centre: { select: { id: true, name: true } },
      schedule: { select: { dayOfWeek: true, startMinute: true, endMinute: true } },
      packages: { where: { isActive: true }, select: { id: true, tierName: true } },
      memberships: {
        where: { status: { in: ['ACTIVE', 'PAUSED'] } },
        include: { playerProfile: { select: { id: true, fullName: true, photoUrl: true, dateOfBirth: true } } },
      },
    },
  });
  const photos = await playersConsentingTo(
    PHOTO_SCOPE,
    batches.flatMap((batch) => batch.memberships.map((row) => row.playerProfileId)),
  );
  return batches.map((batch) => ({
    id: batch.id,
    name: batch.name,
    mode: batch.mode,
    club: batch.club,
    centre: batch.centre,
    capacity: batch.capacity,
    schedule: batch.schedule,
    syllabus: syllabusOf(batch.syllabus),
    packages: batch.packages,
    players: batch.memberships
      .map(({ playerProfile, status }) => ({
        id: playerProfile.id,
        fullName: playerProfile.fullName,
        ageYears: ageInYearsOn(playerProfile.dateOfBirth),
        photoUrl: photos.has(playerProfile.id) ? fileUrl(playerProfile.photoUrl) : null,
        paused: status === 'PAUSED',
      }))
      .sort((a, b) => a.fullName.localeCompare(b.fullName)),
  }));
}

/** Attendance of one batch over its past sessions, for the syllabus and notes too. */
export async function batchHistory(actor: Actor, batchId: string) {
  await assertCanManageBatch(actor, batchId);
  return prisma.session.findMany({
    where: { batchId, startsAt: { lt: new Date() } },
    orderBy: { startsAt: 'desc' },
    take: 60,
    include: { attendances: { select: { status: true } } },
  });
}

/** Everyone who wants to join: approvals, batch requests, demos and waitlists. */
export async function joiningQueue(actor: Actor, clubId: string) {
  assertClubOwner(actor, clubId);
  const player = {
    select: {
      id: true,
      fullName: true,
      dateOfBirth: true,
      account: { select: { id: true, name: true, phone: true } },
    },
  } as const;
  const [approvals, placements, waitlist, trials, invites] = await Promise.all([
    prisma.membership.findMany({
      where: { batch: { clubId }, status: 'PENDING_APPROVAL' },
      orderBy: { createdAt: 'asc' },
      include: { playerProfile: player, batch: true, package: true },
    }),
    prisma.placementRequest.findMany({
      where: { clubId, placedAt: null },
      orderBy: { createdAt: 'asc' },
      include: { playerProfile: player },
    }),
    prisma.waitlistEntry.findMany({
      where: { batch: { clubId }, removedAt: null },
      orderBy: [{ batchId: 'asc' }, { position: 'asc' }],
      include: { playerProfile: player, batch: true },
    }),
    prisma.trialClass.findMany({
      where: { batch: { clubId }, status: 'BOOKED', session: { endsAt: { gt: new Date() } } },
      orderBy: { session: { startsAt: 'asc' } },
      include: { playerProfile: player, batch: true, session: { select: { startsAt: true } } },
    }),
    prisma.invite.findMany({
      where: { clubId, kind: 'MEMBER', acceptedAt: null },
      orderBy: { createdAt: 'desc' },
      take: 200,
      include: { batch: { select: { name: true } } },
    }),
  ]);
  return { approvals, placements, waitlist, trials, invites };
}
