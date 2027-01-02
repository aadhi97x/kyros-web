import { prisma } from '@/lib/db';
import { ApiError } from '@/lib/api/errors';
import { ok } from '@/lib/api/response';
import { route } from '@/lib/api/handler';
import { onlinePaymentsOn, webhookSignatureIsValid } from '@/domain/money/gateway';
import { settlePayment } from '@/domain/money/payments';

interface Event {
  event?: string;
  payload?: { payment?: { entity?: { id?: string; order_id?: string; amount?: number; method?: string } } };
}

/** POST: Razorpay says a payment went through. Its signature is the permission. */
export const POST = route(async ({ request }) => {
  const body = await request.text();
  if (
    !onlinePaymentsOn() ||
    !webhookSignatureIsValid(body, request.headers.get('x-razorpay-signature') ?? '')
  ) {
    throw ApiError.unauthenticated('That signature is not right.');
  }
  const event = JSON.parse(body) as Event;
  const entity = event.payload?.payment?.entity;
  if (event.event !== 'payment.captured' || !entity?.order_id || !entity.id) return ok({ used: false });

  const payment = await prisma.payment.findFirst({ where: { gatewayOrderId: entity.order_id } });
  if (!payment) return ok({ used: false });
  if (payment.amountPaise !== entity.amount) {
    console.error('[payments] amount differs from the order', { paymentId: payment.id });
    throw ApiError.badRequest('The amount does not match.');
  }
  await settlePayment({ paymentId: payment.id, gatewayPaymentId: entity.id });
  return ok({ used: true });
});
