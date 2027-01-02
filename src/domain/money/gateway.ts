/**
 * Razorpay: cards, UPI apps and netbanking. Switched on by its three keys; the
 * rest of the product works without them, with families paying the club directly.
 */

import { createHmac, timingSafeEqual } from 'node:crypto';
import { env } from '@/lib/env';
import { ApiError } from '@/lib/api/errors';

export const onlinePaymentsOn = () => Boolean(env().RAZORPAY_KEY_ID);

const hmac = (secret: string, text: string) => createHmac('sha256', secret).update(text).digest('hex');

function same(a: string, b: string): boolean {
  const [left, right] = [Buffer.from(a), Buffer.from(b)];
  return left.length === right.length && timingSafeEqual(left, right);
}

/** An order fixes the amount, so the payer's phone cannot change it. */
export async function createOrder(paymentId: string, amountPaise: number): Promise<string> {
  const { RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET, PAYMENT_CURRENCY } = env();
  const response = await fetch('https://api.razorpay.com/v1/orders', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Basic ${Buffer.from(`${RAZORPAY_KEY_ID}:${RAZORPAY_KEY_SECRET}`).toString('base64')}`,
    },
    body: JSON.stringify({
      amount: amountPaise,
      currency: PAYMENT_CURRENCY,
      receipt: paymentId,
      notes: { paymentId },
    }),
    signal: AbortSignal.timeout(10_000),
  }).catch(() => null);
  const body = (await response?.json().catch(() => null)) as { id?: string } | null;
  if (!response?.ok || !body?.id) {
    console.error('[payments] the gateway refused an order', response?.status);
    throw new ApiError('PAYMENT_FAILED', 'Online payment is not working right now. Try again soon.');
  }
  return body.id;
}

/** What the checkout page sends back after a successful payment. */
export function checkoutSignatureIsValid(orderId: string, gatewayPaymentId: string, signature: string) {
  return same(hmac(env().RAZORPAY_KEY_SECRET ?? '', `${orderId}|${gatewayPaymentId}`), signature);
}

export function webhookSignatureIsValid(rawBody: string, signature: string): boolean {
  const secret = env().RAZORPAY_WEBHOOK_SECRET;
  return Boolean(secret) && same(hmac(secret!, rawBody), signature);
}

/** Lets the payer's browser open the checkout page without signing in there. */
export const payLinkKey = (paymentId: string) =>
  hmac(env().JWT_SECRET, `pay:${paymentId}`).slice(0, 32);
export const payLinkIsValid = (paymentId: string, key: string) => same(payLinkKey(paymentId), key);
export const payLink = (paymentId: string) =>
  `${env().APP_URL.replace(/\/$/, '')}/pay/${paymentId}?key=${payLinkKey(paymentId)}`;
