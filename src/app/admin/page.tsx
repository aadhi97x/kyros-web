import Link from 'next/link';
import { ActionForm } from '@/components/form';
import { Contact, Empty, PageTitle, Tag } from '@/components/ui';
import { platformOverview } from '@/domain/platform/service';
import { showDate } from '@/lib/ist';
import { signedIn } from '@/lib/pages';
import { plural } from '@/lib/words';
import { suspendClub } from './actions';

export default async function AdminClubsPage() {
  const { clubs, accounts, members } = await platformOverview(await signedIn());
  return (
    <>
      <PageTitle title="Clubs" />
      <p className="muted mb-4">
        {plural(clubs.length, 'club')}, {plural(members, 'membership')}, {plural(accounts, 'account')}
      </p>
      {clubs.length === 0 && <Empty>No clubs yet.</Empty>}
      <ul className="card divide-y divide-[var(--border)]">
        {clubs.map((club) => (
          <li key={club.id} className="flex flex-wrap items-start justify-between gap-3 p-4">
            <div>
              <Link className="link" href={`/club/${club.id}`}>
                {club.name}
              </Link>{' '}
              <Status value={club.status} />
              <p className="muted text-sm">
                {plural(club._count.batches, 'batch', 'batches')}, {plural(club._count.coaches, 'coach', 'coaches')}, since{' '}
                {showDate(club.createdAt)}
              </p>
              <p className="text-sm">
                <Contact {...club.owner} />
              </p>
            </div>
            <ActionForm
              action={suspendClub.bind(null, club.id, club.status !== 'SUSPENDED')}
              submit={club.status === 'SUSPENDED' ? 'Lift suspension' : 'Suspend'}
              confirm={club.status === 'SUSPENDED' ? undefined : `Suspend ${club.name}? It disappears from the listing.`}
              button={`btn btn-small ${club.status === 'SUSPENDED' ? '' : 'btn-danger'}`}
            />
          </li>
        ))}
      </ul>
    </>
  );
}

const Status = ({ value }: { value: string }) => (
  <Tag tone={value === 'PUBLISHED' ? 'good' : value === 'SUSPENDED' ? 'bad' : 'warn'}>
    {value === 'PUBLISHED' ? 'Live' : value === 'SUSPENDED' ? 'Suspended' : 'Being set up'}
  </Tag>
);
