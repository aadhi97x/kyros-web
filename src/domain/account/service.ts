/** A person's own account: profile, password, players, and leaving. */

import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { env } from '@/lib/env';
import { ApiError } from '@/lib/api/errors';
import { audit, type AuditContext } from '@/lib/audit';
import { assertOwnFile, deleteStored, fileUrl } from '@/lib/files';
import { DAY_MS } from '@/lib/ist';
import { enforceLimits } from '@/lib/rate-limit';
import { checkPasswordPolicy, hashPassword, verifyPassword } from '@/lib/auth/password';
import { assertOwnsPlayerProfile, assertPlatformAdmin } from '@/lib/auth/rbac';
import type { Actor } from '@/lib/auth/session';
import { cancelMembership } from '../membership/service';
import { ageInYearsOn, deriveIsMinor, validateDateOfBirth } from '../player/age';

export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');
export const newToken = () => randomBytes(24).toString('base64url');
export const siteUrl = (path: string) => env().APP_URL.replace(/\/$/, '') + path;

// ---------------------------------------------------------------------------
// The account
// ---------------------------------------------------------------------------

const optional = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((value) => (value === undefined ? undefined : value || null));

export const NOTICE_SWITCHES = ['sessions', 'payments', 'attendance', 'reports'] as const;

export const accountPatchSchema = z.object({
  name: z.string().trim().min(2, 'Enter your name.').max(100).optional(),
  email: optional(200).refine((value) => !value || z.email().safeParse(value).success, 'Check the email address.'),
  /** Chosen right after signing up. */
  type: z.enum(['GUARDIAN', 'ADULT_PLAYER']).optional(),
  notificationPrefs: z.partialRecord(z.enum(NOTICE_SWITCHES), z.boolean()).optional(),
});

export async function accountSummary(actor: Actor) {
  const account = await prisma.account.findUniqueOrThrow({
    where: { id: actor.accountId },
    select: {
      id: true,
      name: true,
      email: true,
      phone: true,
      role: true,
      type: true,
      walletBalancePaise: true,
      notificationPrefs: true,
      _count: { select: { notifications: { where: { readAt: null } } } },
    },
  });
  const { _count, notificationPrefs, ...rest } = account;
  const prefs = (notificationPrefs ?? {}) as Record<string, boolean>;
  return {
    ...rest,
    roles: actor.roles,
    unreadNotifications: _count.notifications,
    notificationPrefs: Object.fromEntries(
      NOTICE_SWITCHES.map((key) => [key, prefs[key] !== false]),
    ) as Record<(typeof NOTICE_SWITCHES)[number], boolean>,
  };
}

export async function updateAccount(actor: Actor, patch: z.infer<typeof accountPatchSchema>) {
  const { notificationPrefs, ...rest } = patch;
  const before = await prisma.account.findUniqueOrThrow({
    where: { id: actor.accountId },
    select: { notificationPrefs: true },
  });
  await prisma.account.update({
    where: { id: actor.accountId },
    data: {
      ...rest,
      ...(notificationPrefs
        ? { notificationPrefs: { ...(before.notificationPrefs as object | null), ...notificationPrefs } }
        : {}),
    },
  });
  return accountSummary({ ...actor, name: patch.name ?? actor.name });
}

// ---------------------------------------------------------------------------
// Passwords
// ---------------------------------------------------------------------------

export function assertGoodPassword(password: string): void {
  const policy = checkPasswordPolicy(password);
  if (!policy.ok) {
    throw ApiError.badRequest(policy.problems.join(' '), { problems: policy.problems });
  }
}

const signOutEverywhere = (tx: Prisma.TransactionClient, accountId: string, exceptHash?: string) =>
  tx.refreshToken.updateMany({
    where: { accountId, revokedAt: null, ...(exceptHash ? { tokenHash: { not: exceptHash } } : {}) },
    data: { revokedAt: new Date() },
  });

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(128),
  newPassword: z.string().min(1).max(128),
  /** The app's own session, which stays signed in. */
  refreshToken: z.string().max(200).optional(),
});

export async function changePassword(
  actor: Actor,
  input: z.infer<typeof changePasswordSchema>,
  context?: AuditContext,
): Promise<void> {
  await enforceLimits([{ name: 'password:change', key: actor.accountId, max: 10, minutes: 15 }]);
  const account = await prisma.account.findUniqueOrThrow({ where: { id: actor.accountId } });
  if (!account.passwordHash || !(await verifyPassword(input.currentPassword, account.passwordHash))) {
    throw ApiError.badRequest('Your current password is not right.');
  }
  assertGoodPassword(input.newPassword);
  const passwordHash = await hashPassword(input.newPassword);
  await prisma.$transaction(async (tx) => {
    await tx.account.update({ where: { id: account.id }, data: { passwordHash } });
    await signOutEverywhere(tx, account.id, input.refreshToken && hashToken(input.refreshToken));
  });
  await audit({
    action: 'account.password_changed',
    entityType: 'Account',
    entityId: account.id,
    actorAccountId: account.id,
    context,
  });
}

/**
 * A link that lets somebody choose a new password. Only Kyros support can make
 * one: whoever holds it can act as that person, and for a parent that includes
 * consenting for a child.
 */
export async function createResetLink(actor: Actor, accountId: string): Promise<string> {
  assertPlatformAdmin(actor);
  const account = await prisma.account.findUnique({ where: { id: accountId } });
  if (!account || !['ACTIVE', 'PENDING_VERIFICATION'].includes(account.status)) {
    throw ApiError.notFound('Account');
  }
  if (account.role === 'PLATFORM_ADMIN') throw ApiError.forbidden('Not for a Kyros account.');
  const token = newToken();
  await prisma.$transaction([
    prisma.passwordReset.deleteMany({ where: { accountId, usedAt: null } }),
    prisma.passwordReset.create({
      data: {
        accountId,
        tokenHash: hashToken(token),
        expiresAt: new Date(Date.now() + DAY_MS),
        createdByAccountId: actor.accountId,
      },
    }),
  ]);
  await audit({
    action: 'account.reset_link_created',
    entityType: 'Account',
    entityId: accountId,
    actorAccountId: actor.accountId,
  });
  return siteUrl(`/reset/${token}`);
}

export async function findReset(token: string) {
  return prisma.passwordReset.findFirst({
    where: { tokenHash: hashToken(token), usedAt: null, expiresAt: { gt: new Date() } },
    include: { account: { select: { id: true, name: true, phone: true } } },
  });
}

export async function useResetLink(
  token: string,
  password: string,
  context?: AuditContext,
): Promise<{ accountId: string }> {
  await enforceLimits([{ name: 'password:reset', key: context?.ipAddress, max: 30, minutes: 15 }]);
  const reset = await findReset(token);
  if (!reset) throw ApiError.badRequest('This link has run out. Ask for a new one.');
  assertGoodPassword(password);
  const passwordHash = await hashPassword(password);
  await prisma.$transaction(async (tx) => {
    const { count } = await tx.passwordReset.updateMany({
      where: { id: reset.id, usedAt: null },
      data: { usedAt: new Date() },
    });
    if (count === 0) throw ApiError.badRequest('This link has already been used.');
    await tx.account.update({ where: { id: reset.accountId }, data: { passwordHash } });
    await signOutEverywhere(tx, reset.accountId);
  });
  await audit({
    action: 'account.password_changed',
    entityType: 'Account',
    entityId: reset.accountId,
    actorAccountId: reset.accountId,
    metadata: { by: 'reset link' },
    context,
  });
  return { accountId: reset.accountId };
}

// ---------------------------------------------------------------------------
// Players
// ---------------------------------------------------------------------------

const playerFields = {
  fullName: z.string().trim().min(2, 'Enter the player’s full name.').max(100),
  dateOfBirth: z.coerce.date(),
  gender: z.enum(['MALE', 'FEMALE', 'OTHER', 'UNDISCLOSED']),
  positions: z.array(z.string().max(40)).max(5),
  preferredFoot: z.enum(['LEFT', 'RIGHT', 'BOTH']).nullish(),
  heightCm: z.number().int().min(50).max(250).nullish(),
  weightKg: z.number().int().min(10).max(250).nullish(),
  medicalNotes: optional(2000),
  emergencyName: optional(100),
  emergencyPhone: optional(20),
  emergencyRelation: optional(50),
  /** What `POST /files` answered. */
  photo: z.string().max(100).nullish(),
};

export const newPlayerSchema = z.object({
  ...playerFields,
  gender: playerFields.gender.default('UNDISCLOSED'),
  positions: playerFields.positions.default([]),
});
export const playerPatchSchema = z.object(playerFields).partial();

function assertDateOfBirth(date: Date): void {
  const check = validateDateOfBirth(date);
  if (!check.ok) throw ApiError.badRequest(check.problem!);
}

export async function createPlayer(
  actor: Actor,
  { photo, ...input }: z.infer<typeof newPlayerSchema>,
  context?: AuditContext,
) {
  assertDateOfBirth(input.dateOfBirth);
  if (photo) await assertOwnFile(actor.accountId, photo, 'PLAYER_PHOTO');
  const isMinor = deriveIsMinor(input.dateOfBirth);
  const account = await prisma.account.findUniqueOrThrow({
    where: { id: actor.accountId },
    select: { type: true, _count: { select: { playerProfiles: { where: { status: 'ACTIVE' } } } } },
  });
  // An adult player who adds a child has become a parent too.
  if (account._count.playerProfiles >= 12) {
    throw ApiError.badRequest('An account holds up to twelve players.');
  }
  const profile = await prisma.playerProfile.create({
    data: { ...input, photoUrl: photo, accountId: actor.accountId, isMinor },
  });
  if (isMinor && account.type !== 'GUARDIAN') {
    await prisma.account.update({ where: { id: actor.accountId }, data: { type: 'GUARDIAN' } });
  }
  await audit({
    action: 'player.created',
    entityType: 'PlayerProfile',
    entityId: profile.id,
    actorAccountId: actor.accountId,
    metadata: { isMinor },
    context,
  });
  return {
    id: profile.id,
    fullName: profile.fullName,
    isMinor,
    dateOfBirth: profile.dateOfBirth,
    ageYears: ageInYearsOn(profile.dateOfBirth),
    // A child's parent goes straight on to consent.
    requiresConsent: isMinor,
  };
}

export async function updatePlayer(
  actor: Actor,
  playerId: string,
  { photo, ...input }: z.infer<typeof playerPatchSchema>,
  context?: AuditContext,
): Promise<void> {
  await assertOwnsPlayerProfile(actor, playerId);
  const before = await prisma.playerProfile.findUniqueOrThrow({ where: { id: playerId } });
  if (input.dateOfBirth) {
    assertDateOfBirth(input.dateOfBirth);
    // Otherwise a child could be made an adult to skip the parent's consent.
    if (before.isMinor && !deriveIsMinor(input.dateOfBirth)) {
      throw ApiError.badRequest('That date makes the player an adult. Ask the club to check it with you.');
    }
  }
  if (photo) await assertOwnFile(actor.accountId, photo, 'PLAYER_PHOTO');
  await prisma.playerProfile.update({
    where: { id: playerId },
    data: {
      ...input,
      ...(input.dateOfBirth ? { isMinor: deriveIsMinor(input.dateOfBirth) } : {}),
      ...(photo === undefined ? {} : { photoUrl: photo }),
    },
  });
  if (photo !== undefined && before.photoUrl !== photo) await deleteStored(before.photoUrl);
  await audit({
    action: photo === undefined ? 'player.updated' : 'player.photo_changed',
    entityType: 'PlayerProfile',
    entityId: playerId,
    actorAccountId: actor.accountId,
    metadata: { fields: [...Object.keys(input), ...(photo === undefined ? [] : ['photo'])] },
    context,
  });
}

const RUNNING = ['ACTIVE', 'PAUSED', 'PENDING_PAYMENT', 'PENDING_APPROVAL'] as const;

/** Takes a player off the account. Their history with clubs stays on record. */
export async function archivePlayer(actor: Actor, playerId: string, context?: AuditContext) {
  await assertOwnsPlayerProfile(actor, playerId);
  const running = await prisma.membership.count({
    where: { playerProfileId: playerId, status: { in: [...RUNNING] } },
  });
  if (running > 0) throw ApiError.conflict('End this player’s membership first.');
  await prisma.$transaction([
    prisma.playerProfile.update({ where: { id: playerId }, data: { status: 'ARCHIVED' } }),
    prisma.waitlistEntry.updateMany({
      where: { playerProfileId: playerId, removedAt: null },
      data: { removedAt: new Date() },
    }),
  ]);
  await audit({
    action: 'player.archived',
    entityType: 'PlayerProfile',
    entityId: playerId,
    actorAccountId: actor.accountId,
    context,
  });
}

export async function playerDetail(actor: Actor, playerId: string) {
  await assertOwnsPlayerProfile(actor, playerId);
  const player = await prisma.playerProfile.findUniqueOrThrow({ where: { id: playerId } });
  return {
    id: player.id,
    fullName: player.fullName,
    dateOfBirth: player.dateOfBirth,
    ageYears: ageInYearsOn(player.dateOfBirth),
    gender: player.gender,
    photoUrl: fileUrl(player.photoUrl),
    positions: player.positions,
    preferredFoot: player.preferredFoot,
    heightCm: player.heightCm,
    weightKg: player.weightKg,
    medicalNotes: player.medicalNotes,
    emergencyName: player.emergencyName,
    emergencyPhone: player.emergencyPhone,
    emergencyRelation: player.emergencyRelation,
    isMinor: player.isMinor,
    status: player.status,
  };
}

// ---------------------------------------------------------------------------
// Leaving Kyros
// ---------------------------------------------------------------------------

/** How long somebody has to change their mind, by contacting support. */
const ERASURE_DAYS = 7;

/** Ends everything at once and erases the personal data a week later. */
export async function requestErasure(actor: Actor, password: string, context?: AuditContext) {
  const account = await prisma.account.findUniqueOrThrow({
    where: { id: actor.accountId },
    include: { clubsOwned: { select: { id: true } }, venuesOwned: { select: { id: true } } },
  });
  await enforceLimits([{ name: 'password:change', key: actor.accountId, max: 10, minutes: 15 }]);
  if (!account.passwordHash || !(await verifyPassword(password, account.passwordHash))) {
    throw ApiError.badRequest('Your password is not right.');
  }
  if (actor.isPlatformAdmin || account.clubsOwned.length + account.venuesOwned.length > 0) {
    throw ApiError.conflict('Your account runs a club or a turf. Contact Kyros to hand it over first.');
  }
  const running = await prisma.membership.findMany({
    where: { playerProfile: { accountId: account.id }, status: { in: [...RUNNING] } },
    select: { id: true, cancellationEffectiveAt: true },
  });
  for (const { id } of running.filter((row) => !row.cancellationEffectiveAt)) {
    await cancelMembership({
      membershipId: id,
      actorAccountId: account.id,
      reason: 'The account was deleted.',
      context,
    });
  }
  await prisma.$transaction(async (tx) => {
    await tx.account.update({
      where: { id: account.id },
      data: { status: 'ERASURE_REQUESTED', erasureRequestedAt: new Date() },
    });
    await signOutEverywhere(tx, account.id);
  });
  await audit({
    action: 'account.erasure_requested',
    entityType: 'Account',
    entityId: account.id,
    actorAccountId: account.id,
    context,
  });
}

/**
 * Removes the personal data of everyone whose week is over. Payments, consent
 * records and attendance stay as the law and the clubs' accounts need them, but
 * no longer say who they were about.
 */
export async function eraseDueAccounts(now = new Date()): Promise<number> {
  const due = await prisma.account.findMany({
    where: {
      status: 'ERASURE_REQUESTED',
      erasureRequestedAt: { lt: new Date(now.getTime() - ERASURE_DAYS * DAY_MS) },
    },
    select: { id: true },
  });
  for (const { id } of due) {
    await prisma.$transaction(async (tx) => {
      const mine = { playerProfile: { accountId: id } };
      await tx.playerProfile.updateMany({
        where: { accountId: id },
        data: {
          fullName: 'Former player',
          dateOfBirth: new Date('1900-01-01'),
          gender: 'UNDISCLOSED',
          photoUrl: null,
          positions: [],
          preferredFoot: null,
          heightCm: null,
          weightKg: null,
          medicalNotes: null,
          emergencyName: null,
          emergencyPhone: null,
          emergencyRelation: null,
          status: 'ARCHIVED',
        },
      });
      await tx.assessment.deleteMany({ where: mine });
      await tx.demoBooking.updateMany({
        where: { accountId: id },
        data: { coachFeedback: null },
      });
      await tx.membershipPause.updateMany({ where: { membership: mine }, data: { reasonNote: null } });
      await tx.chatMessage.updateMany({
        where: { senderAccountId: id },
        data: { body: '', deletedAt: now },
      });
      await tx.chatParticipant.deleteMany({ where: { accountId: id } });
      await tx.storedFile.deleteMany({ where: { ownerAccountId: id } });
      await tx.review.updateMany({ where: { accountId: id }, data: { comment: null } });
      await tx.notification.deleteMany({ where: { accountId: id } });
      await tx.device.deleteMany({ where: { accountId: id } });
      await tx.refreshToken.deleteMany({ where: { accountId: id } });
      await tx.otpChallenge.deleteMany({ where: { accountId: id } });
      await tx.auditEvent.updateMany({
        where: { actorAccountId: id },
        data: { ipAddress: null, userAgent: null },
      });
      await tx.account.update({
        where: { id },
        data: {
          name: 'Former member',
          email: null,
          phone: `erased-${id}`,
          passwordHash: null,
          status: 'ERASED',
        },
      });
    });
    await audit({ action: 'account.erased', entityType: 'Account', entityId: id });
  }
  return due.length;
}
