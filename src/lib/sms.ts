/**
 * Text messages.
 *
 * Only MSG91 for now. Its OTP endpoint sends a DLT-approved template, which
 * Indian carriers require for every code. Kyros makes and checks the code
 * itself; MSG91 only carries it.
 * https://docs.msg91.com/otp/sendotp
 */

import { env } from './env';

const MSG91_OTP_URL = 'https://control.msg91.com/api/v5/otp';
const TIMEOUT_MS = 10_000;

export function smsIsConfigured(): boolean {
  return env().SMS_PROVIDER !== undefined;
}

/** Throws when the provider did not accept the message. */
export async function sendCodeBySms(phone: string, code: string): Promise<void> {
  const { SMS_API_KEY, SMS_TEMPLATE_ID, OTP_TTL_SECONDS } = env();
  if (!SMS_API_KEY || !SMS_TEMPLATE_ID) throw new Error('No SMS provider is configured.');

  const url = new URL(MSG91_OTP_URL);
  url.search = new URLSearchParams({
    template_id: SMS_TEMPLATE_ID,
    mobile: phone.replace(/\D/g, ''),
    otp: code,
    otp_expiry: String(Math.ceil(OTP_TTL_SECONDS / 60)),
  }).toString();

  const response = await fetch(url, {
    method: 'POST',
    headers: { authkey: SMS_API_KEY, 'content-type': 'application/json' },
    body: '{}',
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });

  // MSG91 answers 200 to a bad template or number too; only `type` tells.
  const answer = (await response.json().catch(() => null)) as {
    type?: string;
    message?: string;
  } | null;
  if (!response.ok || answer?.type !== 'success') {
    throw new Error(`MSG91 refused the message (${response.status}): ${answer?.message ?? 'no reason'}`);
  }
}
