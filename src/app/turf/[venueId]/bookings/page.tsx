import Link from 'next/link';
import { Pages } from '@/components/pages';
import { Empty, PageTitle } from '@/components/ui';
import { formatInr } from '@/domain/money/pricing';
import { prisma } from '@/lib/db';
import { showDay, showTime } from '@/lib/ist';
import { pick, venuePage, type Query } from '@/lib/pages';
import { activeBookings } from '@/domain/venue/calendar';
import { BookingActions, bookingState } from '../booking';

export const metadata = { title: 'Bookings' };

export default async function BookingsPage({ params, searchParams }: { params: Promise<{ venueId: string }>; searchParams: Query }) {
  const { venueId } = await venuePage(params);
  const query = await searchParams;
  const past = pick(query, 'show') === 'past';
  const page = Math.max(1, Number(pick(query, 'page')) || 1);
  const now = new Date();
  const where = past
    ? { venueId, endsAt: { lt: now }, status: { in: ['CONFIRMED' as const, 'COMPLETED' as const, 'CANCELLED' as const] } }
    : { venueId, endsAt: { gte: now }, ...activeBookings(now) };
  const [bookings, total] = await Promise.all([
    prisma.booking.findMany({
      where,
      orderBy: { startsAt: past ? 'desc' : 'asc' },
      skip: (page - 1) * 50,
      take: 50,
      include: { bookedByAccount: { select: { name: true, phone: true } }, payments: true },
    }),
    prisma.booking.count({ where }),
  ]);
  return (
    <>
      <PageTitle title="Bookings">
        <Link className={`btn btn-small ${past ? 'btn-quiet' : ''}`} href="?">
          Coming
        </Link>
        <Link className={`btn btn-small ${past ? '' : 'btn-quiet'}`} href="?show=past">
          Past
        </Link>
      </PageTitle>
      {bookings.length === 0 ? (
        <Empty>{past ? 'None yet.' : 'Nothing booked ahead.'}</Empty>
      ) : (
        <ul className="card divide-y divide-[var(--border)]">
          {bookings.map((booking) => (
            <li key={booking.id} className="flex flex-wrap items-start justify-between gap-3 p-4">
              <span>
                <Link className="link" href={`/turf/${venueId}?day=${booking.startsAt.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })}`}>
                  {showDay(booking.startsAt)}, {showTime(booking.startsAt)} to {showTime(booking.endsAt)}
                </Link>
                <span className="block text-sm">
                  {booking.customerName ?? booking.bookedByAccount.name}{' '}
                  {booking.customerName ? booking.customerPhone : booking.bookedByAccount.phone}
                </span>
              </span>
              <span>
                <strong>{formatInr(booking.amountPaise)}</strong> {bookingState(booking)}
              </span>
              <BookingActions booking={booking} />
            </li>
          ))}
        </ul>
      )}
      <Pages page={page} total={total} perPage={50} query={past ? { show: 'past' } : {}} />
    </>
  );
}
