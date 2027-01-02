import Link from 'next/link';
import type { Prisma } from '@prisma/client';
import { Pages } from '@/components/pages';
import { Contact, Empty, PageTitle, Section, Tag } from '@/components/ui';
import { paymentInclude } from '@/domain/money/payments';
import { formatInr } from '@/domain/money/pricing';
import { prisma } from '@/lib/db';
import { showDate } from '@/lib/ist';
import { clubPage, pick, type Query } from '@/lib/pages';
import { METHODS, PAYMENT_TYPES, say } from '@/lib/words';
import { ConfirmPayments } from '@/components/payments';
import { confirmMoney, refuseMoney, takeMoney } from '../../actions';
import { TakePayment } from '../take-payment';

export const metadata = { title: 'Payments' };

export default async function PaymentsPage({ params, searchParams }: { params: Promise<{ clubId: string }>; searchParams: Query }) {
  const { clubId } = await clubPage(params);
  const query = await searchParams;
  const due = pick(query, 'show') === 'due';
  const page = Math.max(1, Number(pick(query, 'page')) || 1);
  const where: Prisma.PaymentWhereInput = { clubId, status: { in: ['SUCCEEDED', 'REFUNDED', 'PARTIALLY_REFUNDED'] } };
  const owed: Prisma.InstalmentWhereInput = {
    paidAt: null,
    dueDate: { lt: new Date(Date.now() + 7 * 86_400_000) },
    membership: { batch: { clubId }, status: { in: ['ACTIVE', 'PAUSED', 'PENDING_PAYMENT'] } },
  };
  const [waiting, paid, total, fees] = await Promise.all([
    prisma.payment.findMany({
      where: { clubId, OR: [{ status: 'PENDING' }, { type: 'REFUND', status: 'CREATED' }] },
      orderBy: { createdAt: 'asc' },
      include: paymentInclude,
    }),
    due ? [] : prisma.payment.findMany({ where, orderBy: { paidAt: 'desc' }, skip: (page - 1) * 50, take: 50, include: paymentInclude }),
    prisma.payment.count({ where }),
    due
      ? prisma.instalment.findMany({
          where: owed,
          orderBy: { dueDate: 'asc' },
          take: 500,
          include: {
            membership: {
              include: {
                batch: { select: { name: true } },
                playerProfile: { select: { id: true, fullName: true, account: { select: { name: true, phone: true } } } },
              },
            },
          },
        })
      : [],
  ]);
  return (
    <>
      <PageTitle title="Payments">
        <a className="btn btn-quiet" href={`/club/${clubId}/export/payments`}>
          Download list
        </a>
      </PageTitle>
      <ConfirmPayments payments={waiting} confirm={confirmMoney} refuse={refuseMoney} />

      <nav className="mb-4 flex gap-2">
        <Link className={`btn btn-small ${due ? 'btn-quiet' : ''}`} href="?">
          Received
        </Link>
        <Link className={`btn btn-small ${due ? '' : 'btn-quiet'}`} href="?show=due">
          Still to come
        </Link>
      </nav>
      {due ? (
        <Section title="Due by next week" note="Families are reminded automatically before and after the day.">
          {fees.length === 0 && <Empty>Nothing is due.</Empty>}
          <ul className="divide-y divide-[var(--border)]">
            {fees.map((fee) => (
              <li key={fee.id} className="flex flex-wrap items-start justify-between gap-3 py-3">
                <div>
                  <Link className="link" href={`/club/${clubId}/members/${fee.membership.playerProfile.id}`}>
                    {fee.membership.playerProfile.fullName}
                  </Link>
                  <span className="muted block text-sm">
                    {fee.membership.batch.name}
                    {fee.label && `, ${fee.label}`}
                  </span>
                  <span className="text-sm">
                    <Contact {...fee.membership.playerProfile.account} />
                  </span>
                </div>
                <div>
                  <strong>{formatInr(fee.amountPaise)}</strong>{' '}
                  <Tag tone={fee.dueDate < new Date() ? 'bad' : 'warn'}>{showDate(fee.dueDate)}</Tag>
                </div>
                <TakePayment action={takeMoney.bind(null, { instalmentId: fee.id })} />
              </li>
            ))}
          </ul>
        </Section>
      ) : paid.length === 0 ? (
        <Empty>No payments yet.</Empty>
      ) : (
        <div className="card table-wrap">
          <table className="data">
            <thead>
              <tr>
                <th>Date</th>
                <th>Player</th>
                <th>For</th>
                <th>How</th>
                <th className="text-right">Amount</th>
              </tr>
            </thead>
            <tbody>
              {paid.map((row) => (
                <tr key={row.id}>
                  <td className="whitespace-nowrap">{row.paidAt && showDate(row.paidAt)}</td>
                  <td>
                    {row.membership?.playerProfile.fullName ?? row.demoBooking?.playerProfile.fullName ?? row.account.name}
                    <span className="muted block text-sm">{row.account.phone}</span>
                  </td>
                  <td>
                    {say(PAYMENT_TYPES, row.type)}
                    {row.membership && <span className="muted block text-sm">{row.membership.batch.name}</span>}
                  </td>
                  <td>
                    {say(METHODS, row.method)}
                    {row.reference && <span className="muted block text-sm">{row.reference}</span>}
                  </td>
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
      {!due && <Pages page={page} total={total} perPage={50} query={{}} />}
    </>
  );
}
