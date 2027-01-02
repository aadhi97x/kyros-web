import type { Booking, Payment } from '@prisma/client';
import { ActionForm } from '@/components/form';
import { Field, Fold, Select, Tag } from '@/components/ui';
import { choices, METHODS } from '@/lib/words';
import { accept, cancel, takeMoney } from '../actions';

type Row = Booking & { payments: Payment[] };
const paid = (booking: Row) => booking.payments.some((row) => row.type === 'TURF_BOOKING' && row.status === 'SUCCEEDED');
const asked = (booking: Row) => booking.payments.find((row) => row.status === 'PENDING');

export function bookingState(booking: Row) {
  if (booking.status === 'CANCELLED') return <Tag tone="bad">Cancelled</Tag>;
  if (booking.status === 'HELD') return <Tag tone="warn">{asked(booking) ? 'Waiting for you' : 'Paying now'}</Tag>;
  if (booking.amountPaise === 0) return <Tag tone="good">Booked</Tag>;
  return paid(booking) ? <Tag tone="good">Paid</Tag> : <Tag tone="warn">To pay</Tag>;
}

export function BookingActions({ booking }: { booking: Row }) {
  const live = ['HELD', 'CONFIRMED'].includes(booking.status);
  const coming = booking.startsAt > new Date();
  return (
    <div className="flex flex-wrap items-start gap-2">
      {booking.status === 'HELD' && asked(booking)?.method === 'CASH' && (
        <ActionForm action={accept.bind(null, booking.id)} submit="Accept" button="btn btn-small" />
      )}
      {['CONFIRMED', 'COMPLETED'].includes(booking.status) && !paid(booking) && booking.amountPaise > 0 && (
        <Fold label="Record payment">
          <ActionForm action={takeMoney.bind(null, booking.id)} submit="It was paid">
            <Select
              name="method"
              label="How"
              options={choices(METHODS).filter(({ value }) => ['CASH', 'UPI', 'BANK_TRANSFER', 'CARD'].includes(value))}
            />
            <Field name="reference" label="Reference" hint="Optional" />
          </ActionForm>
        </Fold>
      )}
      {live && coming && (
        <Fold label="Cancel" danger>
          <ActionForm action={cancel.bind(null, booking.id)} submit="Cancel booking">
            <Field name="reason" label="Reason" hint="They see this. If they have paid, you return the money." />
          </ActionForm>
        </Fold>
      )}
    </div>
  );
}
