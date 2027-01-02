'use server';

import { revalidatePath } from 'next/cache';
import { checkoutSignatureIsValid, payLinkIsValid } from '@/domain/money/gateway';
import { settlePayment } from '@/domain/money/payments';
import { prisma } from '@/lib/db';

/**
 * The checkout's own word that it went through, signed by the gateway for this
 * payment's order. Its separate message to the webhook does the same.
 */
export async function finishCheckout(
  paymentId: string,
  key: string,
  answer: { paymentId: string; signature: string },
): Promise<boolean> {
  if (!payLinkIsValid(paymentId, key)) return false;
  const payment = await prisma.payment.findUnique({ where: { id: paymentId } });
  if (
    !payment?.gatewayOrderId ||
    !checkoutSignatureIsValid(payment.gatewayOrderId, String(answer.paymentId), String(answer.signature))
  ) {
    return false;
  }
  await settlePayment({ paymentId, gatewayPaymentId: answer.paymentId });
  revalidatePath(`/pay/${paymentId}`);
  return true;
}
