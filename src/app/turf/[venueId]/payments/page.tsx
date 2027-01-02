import { Pages } from '@/components/pages';
import { ConfirmPayments } from '@/components/payments';
import { Empty, PageTitle } from '@/components/ui';
import { paymentInclude } from '@/domain/money/payments';
import { formatInr } from '@/domain/money/pricing';
import { prisma } from '@/lib/db';
import { addMonths, istDay, istTime, showDate, showDateTime } from '@/lib/ist';
import { pick, venuePage, type Query } from '@/lib/pages';
import { METHODS, say } from '@/lib/words';
import { confirmMoney, refuseMoney } from '../../actions';

export const metadata = { title: 'Payments' };

export default async function TurfPaymentsPage({ params, searchParams }: { params: Promise<{ venueId: string }>; searchParams: Query }) {
  const { venueId } = await venuePage(params);
  const page = Math.max(1, Number(pick(await searchParams, 'page')) || 1);
  const where = { venueId, status: { in: ['SUCCEEDED' as const, 'REFUNDED' as const, 'PARTIALLY_REFUNDED' as const] } };
  const month = istTime(`${istDay().slice(0, 7)}-01`);
  const sumOf = (from: Date, to: Date | undefined, refunds: boolean) =>
    prisma.payment.aggregate({
      where: { ...where, paidAt: { gte: from, lt: to }, type: refunds ? 'REFUND' : { not: 'REFUND' } },
      _sum: { amountPaise: true, commissionPaise: true },
    });
  const [waiting, rows, total, now, nowBack, before, beforeBack] = await Promise.all([
    prisma.payment.findMany({
      where: { venueId, OR: [{ status: 'PENDING' }, { type: 'REFUND', status: 'CREATED' }] },
      orderBy: { createdAt: 'asc' },
      include: paymentInclude,
    }),
    prisma.payment.findMany({ where, orderBy: { paidAt: 'desc' }, skip: (page - 1) * 50, take: 50, include: paymentInclude }),
    prisma.payment.count({ where }),
    sumOf(month, undefined, false),
    sumOf(month, undefined, true),
    sumOf(addMonths(month, -1), month, false),
    sumOf(addMonths(month, -1), month, true),
  ]);
  const net = (into: typeof now, back: typeof now) => (into._sum.amountPaise ?? 0) - (back._sum.amountPaise ?? 0);
  return (
    <>
      <PageTitle title="Payments" />
      <dl className="card mb-5 grid grid-cols-2 sm:grid-cols-3">
        {[
          ['This month', net(now, nowBack)],
          ['Last month', net(before, beforeBack)],
          ['Kyros’s share this month', now._sum.commissionPaise ?? 0],
        ].map(([label, value]) => (
          <div key={label} className="p-4">
            <dt className="muted text-sm">{label}</dt>
            <dd className="mt-1 text-2xl font-bold tabular-nums">{formatInr(Number(value))}</dd>
          </div>
        ))}
      </dl>
      <ConfirmPayments payments={waiting} confirm={confirmMoney} refuse={refuseMoney} />
      {rows.length === 0 ? (
        <Empty>No payments yet.</Empty>
      ) : (
        <div className="card table-wrap">
          <table className="data">
            <thead>
              <tr>
                <th>Date</th>
                <th>Booking</th>
                <th>How</th>
                <th>Kyros’s share</th>
                <th className="text-right">Amount</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id}>
                  <td className="whitespace-nowrap">{row.paidAt && showDate(row.paidAt)}</td>
                  <td>
                    {row.booking?.customerName ?? row.account.name}
                    <span className="muted block text-sm">{row.booking && showDateTime(row.booking.startsAt)}</span>
                  </td>
                  <td>
                    {say(METHODS, row.method)}
                    <span className="muted block text-sm">{row.reference}</span>
                  </td>
                  <td>{row.commissionPaise > 0 ? formatInr(row.commissionPaise) : ''}</td>
                  <td className="text-right font-semibold whitespace-nowrap">
                    {row.type === 'REFUND' && '−'}
                    {formatInr(row.amountPaise)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pages page={page} total={total} perPage={50} query={{}} />
    </>
  );
}
