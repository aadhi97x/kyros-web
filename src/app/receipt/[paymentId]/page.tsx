import { notFound } from 'next/navigation';
import { Logo } from '@/components/logo';
import { PrintButton } from '@/components/print';
import { payLinkIsValid } from '@/domain/money/gateway';
import { paymentInclude } from '@/domain/money/payments';
import { formatInr } from '@/domain/money/pricing';
import { prisma } from '@/lib/db';
import { showDate, showDateTime } from '@/lib/ist';
import { pick, type Query } from '@/lib/pages';
import { METHODS, PAYMENT_TYPES, say } from '@/lib/words';

export const metadata = { title: 'Receipt', robots: { index: false }, referrer: 'no-referrer' as const };

export default async function ReceiptPage({ params, searchParams }: { params: Promise<{ paymentId: string }>; searchParams: Query }) {
  const { paymentId } = await params;
  if (!payLinkIsValid(paymentId, pick(await searchParams, 'key') ?? '')) notFound();
  const payment = await prisma.payment.findUnique({ where: { id: paymentId }, include: paymentInclude });
  if (!payment || payment.status !== 'SUCCEEDED') notFound();
  const [club, venue] = await Promise.all([
    payment.clubId ? prisma.club.findUnique({ where: { id: payment.clubId } }) : null,
    payment.venueId ? prisma.venue.findUnique({ where: { id: payment.venueId } }) : null,
  ]);
  const rows = [
    ['Receipt', payment.id.slice(-8).toUpperCase()],
    ['Date', payment.paidAt && showDate(payment.paidAt)],
    [payment.type === 'REFUND' ? 'Returned to' : 'Received from', payment.booking?.customerName ?? payment.account.name],
    ['Player', payment.membership?.playerProfile.fullName ?? payment.demoBooking?.playerProfile.fullName],
    ['For', say(PAYMENT_TYPES, payment.type)],
    ['Batch', payment.membership && `${payment.membership.batch.name}, ${payment.membership.package.tierName}`],
    ['Booking', payment.booking && showDateTime(payment.booking.startsAt)],
    ['Paid by', say(METHODS, payment.method)],
    ['Reference', payment.reference ?? payment.gatewayPaymentId],
  ].filter(([, value]) => value);
  return (
    <main className="mx-auto max-w-lg px-5 py-10">
      <div className="card p-6">
        <h1 className="text-2xl font-bold">{club?.name ?? venue?.name ?? 'Kyros'}</h1>
        <p className="muted text-sm">
          {[club?.contactPhone, club?.gstin && `GSTIN ${club.gstin}`, venue && `${venue.address}, ${venue.city}`].filter(Boolean).join(' · ')}
        </p>
        <p className="mt-6 text-4xl font-extrabold tabular-nums">{formatInr(payment.amountPaise)}</p>
        <dl className="mt-6 divide-y divide-[var(--border)] text-sm">
          {rows.map(([label, value]) => (
            <div key={label} className="flex justify-between gap-6 py-2">
              <dt className="muted">{label}</dt>
              <dd className="text-right font-medium">{value}</dd>
            </div>
          ))}
        </dl>
      </div>
      <div className="mt-5 flex items-center justify-between print:hidden">
        <Logo />
        <PrintButton />
      </div>
    </main>
  );
}
