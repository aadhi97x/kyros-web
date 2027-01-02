/**
 * Phone/email OTP.
 *
 * Only the hash of a code is ever persisted, attempts are counted server-side,
 * and codes are single-use. In dev mode the code is logged rather than sent so
 * there is no SMS bill during development — `env()` refuses to boot production
 * with dev mode on.
 */

import { after } from 'next/server';
import { createHash, randomInt, timingSafeEqual } from 'node:crypto';
import { env } from '../env';
import { prisma } from '../db';
import { ApiError } from '../api/errors';
import type { AuditContext } from '../audit';
import { enforceLimits } from '../rate-limit';
import { sendCodeBySms, smsIsConfigured } from '../sms';

export type OtpPurpose = 'signup' | 'login' | 'phone_change' | 'claim';

const CODE_LENGTH = 6;

/** How long after a code was sent another may be asked for in its place. */
const RESEND_WINDOW_MS = 60 * 60 * 1000;

function generateCode(): string {
  // randomInt is CSPRNG-backed; Math.random is not, and an OTP is a credential.
  return randomInt(0, 10 ** CODE_LENGTH)
    .toString()
    .padStart(CODE_LENGTH, '0');
}

function hashCode(code: string, destination: string): string {
  // Salting with the destination stops one leaked table row being replayed
  // against a different phone number.
  return createHash('sha256').update(`${destination}:${code}`).digest('hex');
}

/** Sign-up details that take effect only once the code is entered. */
export interface UnprovenDetails {
  name: string | null;
  email: string | null;
  passwordHash: string | null;
}

export interface OtpIssueResult {
  challengeId: string;
  expiresAt: Date;
  /** Only populated in dev mode, so the client can auto-fill during testing. */
  devCode?: string;
}

/** Call before writing anything that only makes sense if a code can follow. */
export function assertCanSendCodes(): void {
  if (!env().OTP_DEV_MODE && !smsIsConfigured()) {
    throw ApiError.forbidden(
      'Kyros cannot send text messages yet, so new sign-ups and sign-in codes are switched off.',
    );
  }
}

/**
 * Sends a code to a phone.
 *
 * Without an `accountId` nothing is sent, but the caller gets the same answer:
 * that is how a sign-in code request avoids telling whether a number is
 * registered.
 */
export async function issueOtp(params: {
  destination: string;
  purpose: OtpPurpose;
  accountId?: string;
  details?: UnprovenDetails;
  context?: AuditContext;
}): Promise<OtpIssueResult> {
  const { destination, purpose, accountId, details, context } = params;
  const config = env();
  assertCanSendCodes();

  // Rate limit: refuse a fresh code while the previous one is still young.
  const recent = await prisma.otpChallenge.findFirst({
    where: { destination, purpose, consumedAt: null },
    orderBy: { createdAt: 'desc' },
  });

  if (recent) {
    const ageSeconds = (Date.now() - recent.createdAt.getTime()) / 1000;
    if (ageSeconds < config.OTP_RESEND_COOLDOWN_SECONDS) {
      throw new ApiError(
        'RATE_LIMITED',
        `Wait ${Math.ceil(config.OTP_RESEND_COOLDOWN_SECONDS - ageSeconds)}s before requesting another code.`,
      );
    }
  }

  await enforceLimits([
    { name: 'code:phone', key: destination, max: 5, minutes: 60 },
    // Generous, because a whole ground can share one connection.
    { name: 'code:ip', key: context?.ipAddress, max: 100, minutes: 60 },
  ]);

  if (recent) {
    // Supersede the old challenge so only one code is ever live.
    await prisma.otpChallenge.update({
      where: { id: recent.id },
      data: { consumedAt: new Date() },
    });
  }

  const code = generateCode();
  const expiresAt = new Date(Date.now() + config.OTP_TTL_SECONDS * 1000);

  const challenge = await prisma.otpChallenge.create({
    data: {
      accountId,
      destination,
      channel: 'sms',
      codeHash: hashCode(code, destination),
      purpose,
      maxAttempts: config.OTP_MAX_ATTEMPTS,
      expiresAt,
      ...details,
    },
  });

  if (accountId) {
    if (purpose === 'login') {
      // After the answer has gone out: waiting for the provider, or reporting
      // its failure, would show that this number has an account.
      after(() =>
        deliverOtp(challenge.id, destination, code).catch((error) =>
          console.error('[otp] could not send a sign-in code', error),
        ),
      );
    } else {
      try {
        await deliverOtp(challenge.id, destination, code);
      } catch (error) {
        console.error('[otp] could not send a code', error);
        throw ApiError.internal('We could not send the text message. Try again in a minute.');
      }
    }
  }

  return {
    challengeId: challenge.id,
    expiresAt,
    ...(config.OTP_DEV_MODE && accountId ? { devCode: code } : {}),
  };
}

/** A new code in place of an earlier one, for the same purpose and details. */
export async function resendOtp(challengeId: string, context?: AuditContext): Promise<OtpIssueResult> {
  const previous = await prisma.otpChallenge.findUnique({ where: { id: challengeId } });
  if (!previous || previous.createdAt.getTime() < Date.now() - RESEND_WINDOW_MS) {
    throw new ApiError('OTP_INVALID', 'That request is too old. Go back and start again.');
  }

  return issueOtp({
    destination: previous.destination,
    purpose: previous.purpose as OtpPurpose,
    accountId: previous.accountId ?? undefined,
    context,
    details: {
      name: previous.name,
      email: previous.email,
      passwordHash: previous.passwordHash,
    },
  });
}

async function deliverOtp(challengeId: string, destination: string, code: string): Promise<void> {
  if (env().OTP_DEV_MODE) {
    console.info(`[otp:dev] sms → ${destination}: ${code}`);
    return;
  }

  try {
    await sendCodeBySms(destination, code);
  } catch (error) {
    // Nobody has this code, so it must not hold up asking for another.
    await prisma.otpChallenge.update({
      where: { id: challengeId },
      data: { consumedAt: new Date() },
    });
    throw error;
  }
}

export async function verifyOtp(params: {
  destination: string;
  purpose: OtpPurpose;
  code: string;
  /**
   * The challenge the caller was given. With it, a code sent because someone
   * else entered the same number cannot confirm that other person's details.
   */
  challengeId?: string;
}) {
  const { destination, purpose, code, challengeId } = params;

  const challenge = await prisma.otpChallenge.findFirst({
    where: { id: challengeId, destination, purpose, consumedAt: null },
    orderBy: { createdAt: 'desc' },
  });

  if (!challenge) {
    throw new ApiError('OTP_INVALID', 'That code is no longer valid. Request a new one.');
  }

  if (challenge.expiresAt.getTime() < Date.now()) {
    await prisma.otpChallenge.update({
      where: { id: challenge.id },
      data: { consumedAt: new Date() },
    });
    throw new ApiError('OTP_EXPIRED', 'That code has expired. Request a new one.');
  }

  // Count the attempt before looking at the code, in one statement, so guesses
  // sent side by side cannot all slip in under the limit.
  const counted = await prisma.otpChallenge.updateMany({
    where: { id: challenge.id, consumedAt: null, attempts: { lt: challenge.maxAttempts } },
    data: { attempts: { increment: 1 } },
  });
  if (counted.count === 0) {
    throw new ApiError('OTP_ATTEMPTS_EXCEEDED', 'Too many incorrect attempts. Request a new code.');
  }

  const expected = Buffer.from(challenge.codeHash, 'hex');
  const actual = Buffer.from(hashCode(code, destination), 'hex');
  const matches = expected.length === actual.length && timingSafeEqual(expected, actual);

  if (!matches) {
    const remaining = challenge.maxAttempts - challenge.attempts - 1;
    throw new ApiError(
      'OTP_INVALID',
      remaining > 0
        ? `Incorrect code. ${remaining} attempt${remaining === 1 ? '' : 's'} left.`
        : 'Incorrect code. Request a new one.',
    );
  }

  const used = await prisma.otpChallenge.updateMany({
    where: { id: challenge.id, consumedAt: null },
    data: { consumedAt: new Date() },
  });
  if (used.count === 0) {
    throw new ApiError('OTP_INVALID', 'That code is no longer valid. Request a new one.');
  }

  return challenge;
}

/** Housekeeping for a nightly job — expired challenges are dead weight. */
export async function purgeExpiredOtps(): Promise<number> {
  const result = await prisma.otpChallenge.deleteMany({
    where: { expiresAt: { lt: new Date(Date.now() - 24 * 60 * 60 * 1000) } },
  });
  return result.count;
}

// ---------------------------------------------------------------------------
// Phone normalisation (India-first)
// ---------------------------------------------------------------------------

/**
 * Store one canonical form so `+91 98765 43210`, `09876543210` and
 * `9876543210` cannot become three accounts.
 */
export function normalisePhone(input: string): string {
  const digits = input.replace(/\D/g, '');

  if (digits.length === 10) return `+91${digits}`;
  if (digits.length === 11 && digits.startsWith('0')) return `+91${digits.slice(1)}`;
  if (digits.length === 12 && digits.startsWith('91')) return `+${digits}`;
  if (input.startsWith('+')) return `+${digits}`;

  throw ApiError.badRequest('Enter a valid Indian mobile number.');
}

export function isValidIndianMobile(normalised: string): boolean {
  // Indian mobile numbers start 6–9 after the country code.
  return /^\+91[6-9]\d{9}$/.test(normalised);
}
