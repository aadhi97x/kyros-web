import { notFound } from 'next/navigation';
import { onlinePaymentsOn, payLinkIsValid } from '@/domain/money/gateway';
import { formatInr } from '@/domain/money/pricing';
import { prisma } from '@/lib/db';
import { env } from '@/lib/env';
import { pick, type Query } from '@/lib/pages';
import { PAYMENT_TYPES, say } from '@/lib/words';
import { Checkout } from './checkout';

export const metadata = { title: 'Pay', robots: { index: false }, referrer: 'no-referrer' as const };

export default async function PayPage({ params, searchParams }: { params: Promise<{ paymentId: string }>; searchParams: Query }) {
  const { paymentId } = await params;
  const key = pick(await searchParams, 'key') ?? '';
  if (!payLinkIsValid(paymentId, key)) notFound();
  const payment = await prisma.payment.findUnique({
    where: { id: paymentId },
    include: { account: { select: { name: true, phone: true } } },
  });
  if (!payment) notFound();
  const payee = payment.venueId
    ? await prisma.venue.findUnique({ where: { id: payment.venueId }, select: { name: true } })
    : await prisma.club.findUnique({ where: { id: payment.clubId ?? '' }, select: { name: true } });
  const done = payment.status === 'SUCCEEDED';
  return (
    <div className="mx-auto max-w-sm px-5 py-14 text-center">
      <p className="muted">
        {payee?.name ?? 'Kyros'}, {say(PAYMENT_TYPES, payment.type).toLowerCase()}
      </p>
      <h1 className="display mt-2 text-5xl">{formatInr(payment.amountPaise)}</h1>
      <div className="mt-8">
        {done ? (
          <>
            <p className="font-semibold text-[var(--good)]">Paid. Thank you.</p>
            <p className="muted mt-2">You can go back to the app.</p>
          </>
        ) : payment.status === 'CREATED' && payment.gatewayOrderId && onlinePaymentsOn() ? (
          <Checkout
            paymentId={payment.id}
            linkKey={key}
            options={{
              key: env().RAZORPAY_KEY_ID!,
              order_id: payment.gatewayOrderId,
              amount: payment.amountPaise,
              currency: payment.currency,
              name: payee?.name ?? 'Kyros',
              prefill: { name: payment.account.name, contact: payment.account.phone },
              theme: { color: '#15803d' },
            }}
          />
        ) : (
          <p>This payment is no longer open. Start again from the app.</p>
        )}
      </div>
    </div>
  );
}
