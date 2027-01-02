/**
 * Consent with the parent's ID checked by the club.
 *
 * The parent chooses what they agree to on their own phone and gets a code.
 * They show an ID to the coach or the owner and read the code out. Staff enter
 * it, which records the consent the parent chose. Staff can neither start this
 * nor change what was chosen, and nobody can vouch for themself.
 */

import { randomInt, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { prisma } from '@/lib/db';
import { ApiError } from '@/lib/api/errors';
import { audit, type AuditContext } from '@/lib/audit';
import { notify } from '@/lib/notify';
import { enforceLimits } from '@/lib/rate-limit';
import { assertClubStaff, assertOwnsPlayerProfile } from '@/lib/auth/rbac';
import type { Actor } from '@/lib/auth/session';
import { grantConsent } from './service';
import { consentScopes, validateScopeSelection, type ConsentScope } from './scopes';
import { createStateToken, defaultVerifier, newRequestId } from './verification';

const DAYS_TO_SHOW_ID = 7;

export const DOCUMENTS = ['Aadhaar', 'PAN', 'Driving licence', 'Passport', 'Voter ID'] as const;

export const askForCheckSchema = z.object({
  clubId: z.string().min(1),
  scopes: z.array(z.enum(consentScopes)).min(1),
});

/** The parent's half. */
export async function askForIdCheck(
  actor: Actor,
  playerProfileId: string,
  { clubId, scopes }: z.infer<typeof askForCheckSchema>,
  context?: AuditContext,
) {
  await assertOwnsPlayerProfile(actor, playerProfileId);
  if (defaultVerifier().method !== 'MANUAL_OFFLINE') {
    throw ApiError.badRequest('Parents are verified in a different way here.');
  }
  const { ok, missing } = validateScopeSelection(scopes);
  if (!ok) {
    throw ApiError.policyViolation('Consent is missing purposes the service cannot run without.', {
      missingRequiredScopes: missing,
    });
  }
  const [club, player] = await Promise.all([
    prisma.club.findUnique({ where: { id: clubId }, select: { name: true, ownerAccountId: true } }),
    prisma.playerProfile.findUniqueOrThrow({
      where: { id: playerProfileId },
      select: { isMinor: true, fullName: true },
    }),
  ]);
  if (!club) throw ApiError.notFound('Club');
  if (!player.isMinor) throw ApiError.badRequest('This player is an adult and consents for themselves.');

  const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
  const expiresAt = new Date(Date.now() + DAYS_TO_SHOW_ID * 86_400_000);
  const request = await prisma.$transaction(async (tx) => {
    await tx.consentVerificationRequest.updateMany({
      where: { playerProfileId, method: 'MANUAL_OFFLINE', status: 'PENDING' },
      data: { status: 'EXPIRED' },
    });
    const clash = await tx.consentVerificationRequest.count({
      where: { clubId, staffCode: code, status: 'PENDING' },
    });
    if (clash > 0) throw ApiError.conflict('Please try that again.');
    return tx.consentVerificationRequest.create({
      data: {
        id: newRequestId(),
        accountId: actor.accountId,
        playerProfileId,
        clubId,
        scopes,
        staffCode: code,
        method: 'MANUAL_OFFLINE',
        stateToken: createStateToken(),
        expiresAt,
        ipAddress: context?.ipAddress,
        userAgent: context?.userAgent,
      },
    });
  });
  await notify({
    accountId: club.ownerAccountId,
    type: 'CONSENT_REQUIRED',
    title: 'An ID to check',
    body: `${actor.name} will show you an ID and a code at the ground.`,
    data: { clubId },
  });
  await audit({
    action: 'consent.verification_started',
    entityType: 'ConsentVerificationRequest',
    entityId: request.id,
    actorAccountId: actor.accountId,
    metadata: { method: 'MANUAL_OFFLINE', playerProfileId, clubId },
    context,
  });
  return { requestId: request.id, code, clubName: club.name, expiresAt };
}

/** The check a parent still has to finish, so that the app can show the code again. */
export async function waitingIdCheck(playerProfileId: string) {
  const request = await prisma.consentVerificationRequest.findFirst({
    where: {
      playerProfileId,
      method: 'MANUAL_OFFLINE',
      status: 'PENDING',
      expiresAt: { gt: new Date() },
    },
    orderBy: { createdAt: 'desc' },
  });
  if (!request?.staffCode || !request.clubId) return null;
  const club = await prisma.club.findUniqueOrThrow({
    where: { id: request.clubId },
    select: { name: true },
  });
  return {
    requestId: request.id,
    code: request.staffCode,
    clubName: club.name,
    expiresAt: request.expiresAt,
  };
}

export const confirmCheckSchema = z.object({
  clubId: z.string().min(1),
  code: z.string().trim().regex(/^\d{6}$/, 'The code has six digits.'),
  documentType: z.enum(DOCUMENTS),
});

/** Who a code belongs to, so staff can compare the name with the ID. */
export async function lookUpCheck(actor: Actor, clubId: string, code: string) {
  const request = await findWaiting(actor, clubId, code);
  return { parentName: request.account.name, playerName: request.playerProfile.fullName };
}

async function findWaiting(actor: Actor, clubId: string, code: string) {
  assertClubStaff(actor, clubId);
  // A code is short, so nobody gets to try many.
  await enforceLimits([{ name: 'id-check', key: actor.accountId, max: 20, minutes: 15 }]);
  const request = await prisma.consentVerificationRequest.findFirst({
    where: {
      clubId,
      staffCode: code,
      status: 'PENDING',
      method: 'MANUAL_OFFLINE',
      expiresAt: { gt: new Date() },
    },
    include: {
      account: { select: { id: true, name: true } },
      playerProfile: { select: { id: true, fullName: true } },
    },
  });
  if (!request) throw ApiError.badRequest('No parent is waiting with that code.');
  if (request.accountId === actor.accountId) {
    throw ApiError.forbidden('Somebody else at the club has to check your own ID.');
  }
  return request;
}

/** The staff half: the ID was seen and the names match. */
export async function confirmIdCheck(
  actor: Actor,
  { clubId, code, documentType }: z.infer<typeof confirmCheckSchema>,
  context?: AuditContext,
) {
  const request = await findWaiting(actor, clubId, code);
  const { count } = await prisma.consentVerificationRequest.updateMany({
    where: { id: request.id, status: 'PENDING' },
    data: {
      status: 'COMPLETED',
      completedAt: new Date(),
      resultReference: `manual_${randomUUID()}`,
      verifiedByAccountId: actor.accountId,
      staffCode: null,
    },
  });
  if (count === 0) throw ApiError.conflict('That code has just been used.');
  await audit({
    action: 'consent.verification_succeeded',
    entityType: 'ConsentVerificationRequest',
    entityId: request.id,
    actorAccountId: actor.accountId,
    // The kind of document only. Never its number.
    metadata: { method: 'MANUAL_OFFLINE', documentType, clubId, playerProfileId: request.playerProfileId },
    context,
  });
  // The consent is the parent's: their choice, from their phone.
  await grantConsent({
    playerProfileId: request.playerProfileId,
    consentingAccountId: request.accountId,
    scopes: request.scopes as ConsentScope[],
    verificationRequestId: request.id,
    context: { ipAddress: request.ipAddress, userAgent: request.userAgent },
  });
  await notify({
    accountId: request.accountId,
    playerProfileId: request.playerProfileId,
    type: 'CONSENT_REQUIRED',
    title: 'Consent recorded',
    body: `Your ID was checked. ${request.playerProfile.fullName} can now join.`,
    data: { clubId, playerId: request.playerProfileId },
  });
  return { parentName: request.account.name, playerName: request.playerProfile.fullName };
}
