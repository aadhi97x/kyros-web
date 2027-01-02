/**
 * Join links. The owner enters a name and number, and sends the link by
 * WhatsApp. Whoever opens it signs in, or chooses a password, and lands in the
 * right place. The club never types a child's details or a parent's consent.
 */

import { z } from 'zod';
import { prisma } from '@/lib/db';
import { ApiError } from '@/lib/api/errors';
import { audit, type AuditContext } from '@/lib/audit';
import { fileUrl } from '@/lib/files';
import { DAY_MS } from '@/lib/ist';
import { enforceLimits } from '@/lib/rate-limit';
import { isValidIndianMobile, normalisePhone } from '@/lib/auth/otp';
import { assertClubOwner } from '@/lib/auth/rbac';
import { hashPassword } from '@/lib/auth/password';
import type { Actor } from '@/lib/auth/session';
import { syncBatchThread } from '../chat/service';
import { assertGoodPassword, hashToken, newToken, siteUrl } from '../account/service';

const INVITE_DAYS = 14;

export const familyInviteSchema = z.object({
  people: z
    .array(z.object({ name: z.string().trim().min(2).max(100), phone: z.string().trim().max(20) }))
    .min(1, 'Add at least one family.')
    .max(200, 'Send up to 200 at a time.'),
  batchId: z.string().min(1).nullish(),
  packageId: z.string().min(1).nullish(),
});

export interface SentInvite {
  name: string;
  phone: string;
  link: string;
  whatsapp: string;
}

/** The number as stored, or null when it is not an Indian mobile number. */
function mobileOf(input: string): string | null {
  try {
    const phone = normalisePhone(input);
    return isValidIndianMobile(phone) ? phone : null;
  } catch {
    return null;
  }
}

function asSent(club: string, name: string, phone: string, token: string, coach: boolean): SentInvite {
  const link = siteUrl(`/join/${token}`);
  const text = coach
    ? `Hi ${name}, ${club} has added you as a coach on Kyros. Open this link to start: ${link}`
    : `Hi ${name}, ${club} now uses Kyros for schedules, attendance and fees. Join here: ${link}`;
  return {
    name,
    phone,
    link,
    whatsapp: `https://wa.me/${phone.replace(/\D/g, '')}?text=${encodeURIComponent(text)}`,
  };
}

export async function inviteFamilies(
  actor: Actor,
  clubId: string,
  input: z.infer<typeof familyInviteSchema>,
): Promise<{ sent: SentInvite[]; problems: string[] }> {
  assertClubOwner(actor, clubId);
  const club = await prisma.club.findUniqueOrThrow({ where: { id: clubId } });
  if (input.batchId && !(await prisma.batch.count({ where: { id: input.batchId, clubId, isActive: true } }))) {
    throw ApiError.badRequest('Choose one of this club’s batches.');
  }
  if (input.packageId && !(await prisma.package.count({ where: { id: input.packageId, clubId, isActive: true } }))) {
    throw ApiError.badRequest('Choose one of this club’s packages.');
  }

  const problems: string[] = [];
  const sent: SentInvite[] = [];
  const seen = new Set<string>();
  for (const person of input.people) {
    const phone = mobileOf(person.phone);
    if (!phone) {
      problems.push(`${person.name}: ${person.phone} is not an Indian mobile number.`);
      continue;
    }
    if (seen.has(phone)) continue;
    seen.add(phone);
    const token = newToken();
    // Only the newest link works.
    await prisma.$transaction([
      prisma.invite.deleteMany({ where: { clubId, phone, kind: 'MEMBER', acceptedAt: null } }),
      prisma.invite.create({
        data: {
          clubId,
          kind: 'MEMBER',
          name: person.name,
          phone,
          batchId: input.batchId,
          packageId: input.packageId,
          tokenHash: hashToken(token),
          expiresAt: new Date(Date.now() + INVITE_DAYS * DAY_MS),
          createdByAccountId: actor.accountId,
        },
      }),
    ]);
    sent.push(asSent(club.name, person.name, phone, token, false));
  }
  await audit({
    action: 'invite.created',
    entityType: 'Club',
    entityId: clubId,
    actorAccountId: actor.accountId,
    metadata: { kind: 'MEMBER', count: sent.length },
  });
  return { sent, problems };
}

/** Gives a coach their own login. */
export async function inviteCoach(actor: Actor, clubId: string, coachId: string): Promise<SentInvite> {
  assertClubOwner(actor, clubId);
  const coach = await prisma.coach.findFirst({
    where: { id: coachId, clubId, isActive: true },
    include: { club: true },
  });
  if (!coach) throw ApiError.notFound('Coach');
  if (coach.accountId) throw ApiError.conflict(`${coach.name} already has a login.`);
  const phone = mobileOf(coach.phone ?? '');
  if (!phone) throw ApiError.badRequest('Add the coach’s mobile number first.');
  const token = newToken();
  await prisma.$transaction([
    prisma.invite.deleteMany({ where: { coachId, acceptedAt: null } }),
    prisma.invite.create({
      data: {
        clubId,
        coachId,
        kind: 'COACH',
        name: coach.name,
        phone,
        tokenHash: hashToken(token),
        expiresAt: new Date(Date.now() + INVITE_DAYS * DAY_MS),
        createdByAccountId: actor.accountId,
      },
    }),
  ]);
  await audit({
    action: 'invite.created',
    entityType: 'Coach',
    entityId: coachId,
    actorAccountId: actor.accountId,
    metadata: { kind: 'COACH' },
  });
  return asSent(coach.club.name, coach.name, phone, token, true);
}

export async function removeInvite(actor: Actor, clubId: string, inviteId: string): Promise<void> {
  assertClubOwner(actor, clubId);
  await prisma.invite.deleteMany({ where: { id: inviteId, clubId, acceptedAt: null } });
}

/** What the page behind a link shows. */
export async function findInvite(token: string) {
  const invite = await prisma.invite.findUnique({
    where: { tokenHash: hashToken(token) },
    include: {
      club: { select: { id: true, name: true, logoUrl: true } },
      batch: { select: { id: true, name: true } },
    },
  });
  if (!invite || invite.acceptedAt || invite.expiresAt < new Date()) return null;
  const account = await prisma.account.findUnique({
    where: { phone: invite.phone },
    select: { id: true, status: true, passwordHash: true },
  });
  return {
    id: invite.id,
    kind: invite.kind,
    name: invite.name,
    phone: invite.phone,
    club: { ...invite.club, logoUrl: fileUrl(invite.club.logoUrl) },
    batch: invite.batch,
    packageId: invite.packageId,
    hasAccount: Boolean(account?.passwordHash && account.status === 'ACTIVE'),
  };
}

export const acceptInviteSchema = z.object({
  name: z.string().trim().min(2, 'Enter your name.').max(100),
  password: z.string().min(1).max(128),
});

/**
 * Opens an account from a link. Somebody who already has one signs in instead,
 * and then calls `claimInvite`: a link must never change an existing password.
 */
export async function acceptInvite(
  token: string,
  input: z.infer<typeof acceptInviteSchema>,
  context?: AuditContext,
): Promise<{ accountId: string }> {
  await enforceLimits([{ name: 'invite', key: context?.ipAddress, max: 60, minutes: 60 }]);
  const invite = await findInvite(token);
  if (!invite) throw ApiError.badRequest('This link has run out. Ask the club for a new one.');
  if (invite.hasAccount) throw ApiError.conflict('You already have an account. Sign in to go on.');
  assertGoodPassword(input.password);
  const passwordHash = await hashPassword(input.password);
  const existing = await prisma.account.findUnique({ where: { phone: invite.phone } });
  if (existing && existing.status !== 'PENDING_VERIFICATION') {
    throw ApiError.forbidden('This number cannot be used. Contact the club.');
  }
  const data = { name: input.name, passwordHash, status: 'ACTIVE' as const };
  const account = await prisma.account.upsert({
    where: { phone: invite.phone },
    create: { ...data, phone: invite.phone, origin: 'GUARDIAN_SIGNUP' },
    update: { ...data, claimedAt: new Date() },
  });
  await audit({
    action: 'account.created',
    entityType: 'Account',
    entityId: account.id,
    actorAccountId: account.id,
    metadata: { invite: invite.id },
    context,
  });
  await claimInvite(account.id, token, context);
  return { accountId: account.id };
}

/** Ties an invite to an account with the same number. */
export async function claimInvite(accountId: string, token: string, context?: AuditContext) {
  const invite = await prisma.invite.findUnique({ where: { tokenHash: hashToken(token) } });
  const account = await prisma.account.findUniqueOrThrow({ where: { id: accountId } });
  if (!invite || invite.acceptedAt || invite.expiresAt < new Date()) {
    throw ApiError.badRequest('This link has run out. Ask the club for a new one.');
  }
  if (invite.phone !== account.phone) {
    throw ApiError.forbidden('This link is for another phone number. Sign in with that one.');
  }
  await prisma.$transaction(async (tx) => {
    const { count } = await tx.invite.updateMany({
      where: { id: invite.id, acceptedAt: null },
      data: { acceptedAt: new Date(), acceptedByAccountId: accountId },
    });
    if (count === 0) throw ApiError.conflict('This link has already been used.');
    if (invite.kind === 'COACH' && invite.coachId) {
      const linked = await tx.coach.updateMany({
        where: { id: invite.coachId, isActive: true, accountId: null },
        data: { accountId },
      });
      if (linked.count === 0) throw ApiError.conflict('This coach already has a login.');
      await tx.account.updateMany({
        where: { id: accountId, role: 'MEMBER' },
        data: { role: 'COACH' },
      });
    }
  });
  if (invite.coachId) {
    const batches = await prisma.batch.findMany({ where: { coachId: invite.coachId }, select: { id: true } });
    for (const { id } of batches) await syncBatchThread(id);
  }
  await audit({
    action: 'invite.accepted',
    entityType: 'Invite',
    entityId: invite.id,
    actorAccountId: accountId,
    metadata: { kind: invite.kind, clubId: invite.clubId },
    context,
  });
  return invite;
}

/** The club and batch a new family was invited to, so the app opens them. */
export async function openInvitation(accountId: string) {
  const invite = await prisma.invite.findFirst({
    where: {
      kind: 'MEMBER',
      acceptedByAccountId: accountId,
      acceptedAt: { gt: new Date(Date.now() - 30 * DAY_MS) },
    },
    orderBy: { acceptedAt: 'desc' },
    include: { club: { select: { id: true, name: true } } },
  });
  if (!invite) return null;
  const joined = await prisma.membership.count({
    where: { playerProfile: { accountId }, batch: { clubId: invite.clubId } },
  });
  return joined > 0
    ? null
    : { club: invite.club, batchId: invite.batchId, packageId: invite.packageId };
}
