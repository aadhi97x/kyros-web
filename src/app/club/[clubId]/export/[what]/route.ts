import { paymentInclude } from '@/domain/money/payments';
import { clubMembers } from '@/domain/club/people';
import { clubAccessOf } from '@/lib/auth/rbac';
import { currentWebActor } from '@/lib/auth/web-session';
import { csv } from '@/lib/csv';
import { prisma } from '@/lib/db';
import { istDay } from '@/lib/ist';
import { MEMBERSHIP, METHODS, PAYMENT_TYPES, say } from '@/lib/words';

/** The club's own records as a spreadsheet, for the owner only. */
export async function GET(_request: Request, { params }: { params: Promise<{ clubId: string; what: string }> }) {
  const { clubId, what } = await params;
  const actor = await currentWebActor();
  if (!actor || clubAccessOf(actor, clubId) !== 'OWNER') return new Response('Not found', { status: 404 });

  if (what === 'members') {
    const members = await clubMembers(actor, clubId);
    return csv(`members-${istDay()}`, [
      ['Player', 'Age', 'Batch', 'Package', 'Status', 'Since', 'Sessions left', 'Owed in rupees', 'Contact', 'Phone'],
      ...members.map((row) => [
        row.player.fullName,
        row.player.ageYears,
        row.batch.name,
        row.packageName,
        say(MEMBERSHIP, row.status),
        row.startDate ? istDay(row.startDate) : '',
        row.creditsRemaining ?? '',
        row.owedPaise / 100,
        row.account.name,
        row.account.phone,
      ]),
    ]);
  }
  if (what === 'payments') {
    const payments = await prisma.payment.findMany({
      where: { clubId, status: { in: ['SUCCEEDED', 'REFUNDED', 'PARTIALLY_REFUNDED'] } },
      orderBy: { paidAt: 'desc' },
      take: 20_000,
      include: paymentInclude,
    });
    return csv(`payments-${istDay()}`, [
      ['Date', 'Paid by', 'Phone', 'Player', 'Batch', 'For', 'How', 'Reference', 'Rupees'],
      ...payments.map((row) => [
        row.paidAt ? istDay(row.paidAt) : '',
        row.account.name,
        row.account.phone,
        row.membership?.playerProfile.fullName ?? row.demoBooking?.playerProfile.fullName ?? '',
        row.membership?.batch.name ?? '',
        say(PAYMENT_TYPES, row.type),
        say(METHODS, row.method),
        row.reference ?? '',
        (row.type === 'REFUND' ? -row.amountPaise : row.amountPaise) / 100,
      ]),
    ]);
  }
  return new Response('Not found', { status: 404 });
}
