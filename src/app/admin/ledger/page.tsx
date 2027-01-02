import { ActionForm } from '@/components/form';
import { Empty, PageTitle } from '@/components/ui';
import { formatInr } from '@/domain/money/pricing';
import { payeeLedger } from '@/domain/platform/service';
import { signedIn } from '@/lib/pages';
import { plural } from '@/lib/words';
import { settle } from '../actions';

export const metadata = { title: 'Settling up' };

export default async function LedgerPage() {
  const seenAt = Date.now();
  const rows = await payeeLedger(await signedIn());
  return (
    <>
      <PageTitle title="Settling up" />
      <p className="muted mb-5 max-w-prose">
        Online payments reach Kyros and are passed on without its share. For bookings paid at a turf, the turf owes the share.
      </p>
      {rows.length === 0 ? (
        <Empty>Everybody is settled.</Empty>
      ) : (
        <ul className="card divide-y divide-[var(--border)]">
          {rows.map((row) => (
            <li key={row.id} className="flex flex-wrap items-center justify-between gap-3 p-4">
              <div>
                <strong>{row.name}</strong>
                <p className="text-sm">
                  {row.duePaise >= 0 ? 'Send them' : 'They owe Kyros'} <strong>{formatInr(Math.abs(row.duePaise))}</strong>{' '}
                  <span className="muted">
                    for {plural(row.payments, 'payment')}
                    {row.duePaise >= 0 && row.upiId && `, UPI ${row.upiId}`}
                  </span>
                </p>
              </div>
              <ActionForm
                action={settle.bind(null, row.kind, row.id, seenAt, row.duePaise)}
                submit={row.duePaise >= 0 ? 'I have sent it' : 'They have paid'}
                confirm={`Mark ${formatInr(Math.abs(row.duePaise))} with ${row.name} as settled?`}
                button="btn btn-small"
              />
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
