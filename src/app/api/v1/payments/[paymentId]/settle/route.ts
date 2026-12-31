import { ApiError } from '@/lib/api/errors';
import { authedRoute } from '@/lib/api/handler';

/**
 * POST /api/v1/payments/:paymentId/settle
 *
 * Closed. A client cannot be trusted to say whether it paid, so a payment is
 * settled only by the gateway's signed message.
 *
 * TODO(milestone 8): the Razorpay webhook calls `settlePayment` and
 * `failPayment` after checking the signature, and this route goes away.
 */
export const POST = authedRoute(() => {
  throw ApiError.forbidden('Payments are confirmed by the payment provider, not by the app.');
});
