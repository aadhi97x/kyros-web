import Link from 'next/link';
import { ActionForm } from '@/components/form';
import { Check, Empty, Field, Fold, Grid, PageTitle, Section, Tag } from '@/components/ui';
import { formatInr } from '@/domain/money/pricing';
import { activeBookings } from '@/domain/venue/calendar';
import { prisma } from '@/lib/db';
import { addDays, istDay, istTime, minuteToClock, showDay, showMinute, showTime, weekday } from '@/lib/ist';
import { pick, venuePage, type Query } from '@/lib/pages';
import { closeTime, openTime, writeBooking } from '../actions';
import { BookingActions, bookingState } from './booking';

export const metadata = { title: 'Calendar' };

export default async function CalendarPage({ params, searchParams }: { params: Promise<{ venueId: string }>; searchParams: Query }) {
  const { venueId, venue } = await venuePage(params);
  const asked = pick(await searchParams, 'day');
  const today = istDay();
  const day = asked && /^\d{4}-\d{2}-\d{2}$/.test(asked) ? asked : today;
  const [from, to] = [istTime(day), istTime(addDays(day, 1))];
  const overlap = { startsAt: { lt: to }, endsAt: { gt: from } };
  const [bookings, blocks, sessions] = await Promise.all([
    prisma.booking.findMany({
      where: { venueId, ...overlap, ...activeBookings() },
      include: { bookedByAccount: { select: { name: true, phone: true } }, payments: true },
    }),
    prisma.venueBlock.findMany({ where: { venueId, ...overlap } }),
    prisma.session.findMany({
      where: { centre: { venueId }, status: { not: 'CANCELLED' }, ...overlap },
      include: { batch: { select: { name: true, club: { select: { name: true } } } } },
    }),
  ]);
  const rows = [
    ...bookings.map((booking) => ({
      ...booking,
      content: (
        <>
          <span>
            <strong>{booking.customerName ?? booking.bookedByAccount.name}</strong>{' '}
            <a className="link text-sm" href={`tel:${booking.customerPhone ?? booking.bookedByAccount.phone}`}>
              {booking.customerName ? booking.customerPhone : booking.bookedByAccount.phone}
            </a>
            <span className="muted block text-sm">
              {formatInr(booking.amountPaise)}
              {booking.note && ` · ${booking.note}`}
            </span>
          </span>
          {bookingState(booking)}
          <BookingActions booking={booking} />
        </>
      ),
    })),
    ...blocks.map((block) => ({
      ...block,
      content: (
        <>
          <span>
            <strong>Closed</strong>
            <span className="muted block text-sm">{block.reason}</span>
          </span>
          <div className="flex gap-2">
            <ActionForm action={openTime.bind(null, block.id, false)} submit="Open again" button="btn btn-quiet btn-small" />
            {block.seriesId && (
              <ActionForm action={openTime.bind(null, block.id, true)} submit="Open from here on" button="btn btn-quiet btn-small" />
            )}
          </div>
        </>
      ),
    })),
    ...sessions.map((session) => ({
      ...session,
      content: (
        <span>
          <strong>{session.batch.name}</strong>
          <span className="muted block text-sm">Training, {session.batch.club.name}</span>
        </span>
      ),
    })),
  ].sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
  const open = venue.availability.filter((row) => row.dayOfWeek === weekday(day));
  const start = minuteToClock(open[0]?.startMinute ?? 360);
  const end = minuteToClock((open[0]?.startMinute ?? 360) + venue.slotMinutes);

  return (
    <>
      <PageTitle title={showDay(from)}>
        <Link className="btn btn-quiet" href={`?day=${addDays(day, -1)}`}>
          Earlier
        </Link>
        <Link className="btn btn-quiet" href="?">
          Today
        </Link>
        <Link className="btn btn-quiet" href={`?day=${addDays(day, 1)}`}>
          Later
        </Link>
      </PageTitle>
      {venue.status !== 'PUBLISHED' && (
        <p className="card mb-5 p-4">
          <Tag tone="warn">{venue.status === 'SUSPENDED' ? 'Suspended by Kyros' : 'Hidden'}</Tag>{' '}
          {venue.status !== 'SUSPENDED' && (
            <Link className="link" href={`/turf/${venueId}/settings`}>
              Check your details and hours, then go live
            </Link>
          )}
        </p>
      )}
      <Section
        title={open.length > 0 ? `Open ${open.map((row) => `${showMinute(row.startMinute)} to ${row.endMinute >= 1439 ? 'midnight' : showMinute(row.endMinute)}`).join(', ')}` : 'Closed this day'}
      >
        {rows.length === 0 ? (
          <Empty>Nothing booked.</Empty>
        ) : (
          <ul className="divide-y divide-[var(--border)]">
            {rows.map((row) => (
              <li key={row.id} className="grid gap-2 py-3 sm:grid-cols-[9rem_1fr]">
                <span className="font-semibold tabular-nums">
                  {showTime(row.startsAt)} to {showTime(row.endsAt)}
                </span>
                <div className="flex flex-wrap items-start justify-between gap-3">{row.content}</div>
              </li>
            ))}
          </ul>
        )}
      </Section>
      {day >= today && (
        <Section title="Fill a time yourself">
          <div className="flex flex-wrap items-start gap-3">
            <Fold label="Somebody rang">
              <ActionForm action={writeBooking.bind(null, venueId)} submit="Book" clears>
                <Times day={day} start={start} end={end} today={today} />
                <Grid>
                  <Field name="customerName" label="Name" required />
                  <Field name="customerPhone" label="Phone" type="tel" />
                  <Field name="amount" label="Price in rupees" type="number" min={0} value={venue.hourlyRatePaise / 100} required />
                  <Field name="note" label="Note" />
                </Grid>
                <Check name="paid" label="Already paid in cash" />
              </ActionForm>
            </Fold>
            <Fold label="Close it">
              <ActionForm action={closeTime.bind(null, venueId)} submit="Close" clears>
                <Times day={day} start={start} end={end} today={today} />
                <Grid>
                  <Field name="reason" label="Reason" placeholder="Repairs, monthly lease" />
                  <Field name="weeks" label="For how many weeks" type="number" min={1} max={52} value={1} required />
                </Grid>
              </ActionForm>
            </Fold>
          </div>
        </Section>
      )}
    </>
  );
}

const Times = ({ day, start, end, today }: { day: string; start: string; end: string; today: string }) => (
  <Grid cols={3}>
    <Field name="day" label="Day" type="date" value={day} min={today} required />
    <Field name="from" label="From" type="time" value={start} required />
    <Field name="to" label="To" type="time" value={end} required />
  </Grid>
);
