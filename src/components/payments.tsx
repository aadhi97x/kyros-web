import type { Prisma } from '@prisma/client';
import type { paymentInclude } from '@/domain/money/payments';
import { formatInr } from '@/domain/money/pricing';
import { showDate, showDateTime } from '@/lib/ist';
import type { FormResult } from '@/lib/web-action';
import { choices, METHODS, PAYMENT_TYPES, say } from '@/lib/words';
import { ActionForm } from './form';
import { Contact, Field, Fold, Section, Select } from './ui';

type Payment = Prisma.PaymentGetPayload<{ include: typeof paymentInclude }>;
type Action = (paymentId: string, form: FormData) => Promise<FormResult>;

/** Money people say they sent, and refunds that still have to go out. */
export function ConfirmPayments({ payments, confirm, refuse }: { payments: Payment[]; confirm: Action; refuse: Action }) {
  const incoming = payments.filter((row) => row.type !== 'REFUND');
  const outgoing = payments.filter((row) => row.type === 'REFUND');
  const who = (row: Payment) => (
    <div>
      <strong>{formatInr(row.amountPaise)}</strong>
      <span className="muted">
        {' '}
        {say(PAYMENT_TYPES, row.type)}
        {row.booking && `, ${showDateTime(row.booking.startsAt)}`}
      </span>
      <div className="text-sm">
        {row.membership?.playerProfile.fullName ?? row.demoBooking?.playerProfile.fullName}{' '}
        <Contact name={row.booking?.customerName ?? row.account.name} phone={row.account.phone} />
      </div>
    </div>
  );
  return (
    <>
      {incoming.length > 0 && (
        <Section title="Did these arrive?" note="Check your UPI app or cash box, then confirm.">
          <ul className="divide-y divide-[var(--border)]">
            {incoming.map((row) => (
              <li key={row.id} className="flex flex-wrap items-start justify-between gap-3 py-3">
                {who(row)}
                <p className="text-sm">
                  {say(METHODS, row.method)}
                  {row.reference && `, ${row.reference}`}
                  <span className="muted block">{showDate(row.claimedAt ?? row.createdAt)}</span>
                </p>
                <div className="flex items-start gap-2">
                  <ActionForm action={confirm.bind(null, row.id)} submit="Yes, it arrived" button="btn btn-small" />
                  <Fold label="No" danger>
                    <ActionForm action={refuse.bind(null, row.id)} submit="It did not arrive">
                      <Field name="reason" label="Tell them why" placeholder="We cannot find this reference" />
                    </ActionForm>
                  </Fold>
                </div>
              </li>
            ))}
          </ul>
        </Section>
      )}
      {outgoing.length > 0 && (
        <Section title="Refunds to send" note="Send the money yourself, then mark it here so that the person is told.">
          <ul className="divide-y divide-[var(--border)]">
            {outgoing.map((row) => (
              <li key={row.id} className="flex flex-wrap items-start justify-between gap-3 py-3">
                {who(row)}
                {row.note && <p className="text-sm">{row.note}</p>}
                <Fold label="I have sent it">
                  <ActionForm action={confirm.bind(null, row.id)} submit="Mark as sent">
                    <Select
                      name="method"
                      label="How"
                      options={choices(METHODS).filter(({ value }) => ['UPI', 'CASH', 'BANK_TRANSFER'].includes(value))}
                    />
                    <Field name="reference" label="Reference" />
                  </ActionForm>
                </Fold>
              </li>
            ))}
          </ul>
        </Section>
      )}
    </>
  );
}
