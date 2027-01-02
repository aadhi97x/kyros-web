import Link from 'next/link';
import { ActionForm } from '@/components/form';
import { Contact, Empty, PageTitle, Tag } from '@/components/ui';
import { platformOverview } from '@/domain/platform/service';
import { signedIn } from '@/lib/pages';
import { plural } from '@/lib/words';
import { suspendTurf } from '../actions';

export const metadata = { title: 'Turfs' };

export default async function AdminTurfsPage() {
  const { venues } = await platformOverview(await signedIn());
  return (
    <>
      <PageTitle title="Turfs" />
      {venues.length === 0 && <Empty>No turfs yet.</Empty>}
      <ul className="card divide-y divide-[var(--border)]">
        {venues.map((venue) => {
          const suspended = venue.status === 'SUSPENDED';
          return (
            <li key={venue.id} className="flex flex-wrap items-start justify-between gap-3 p-4">
              <div>
                <Link className="link" href={`/turf/${venue.id}`}>
                  {venue.name}
                </Link>{' '}
                <Tag tone={venue.status === 'PUBLISHED' ? 'good' : suspended ? 'bad' : 'warn'}>
                  {venue.status === 'PUBLISHED' ? 'Live' : suspended ? 'Suspended' : 'Being set up'}
                </Tag>
                <p className="muted text-sm">
                  {venue.city}, {plural(venue._count.bookings, 'booking')}
                </p>
                <p className="text-sm">
                  <Contact {...venue.owner} />
                </p>
              </div>
              <ActionForm
                action={suspendTurf.bind(null, venue.id, !suspended)}
                submit={suspended ? 'Lift suspension' : 'Suspend'}
                confirm={suspended ? undefined : `Suspend ${venue.name}? It disappears from the listing.`}
                button={`btn btn-small ${suspended ? '' : 'btn-danger'}`}
              />
            </li>
          );
        })}
      </ul>
    </>
  );
}
