import { ActionForm } from '@/components/form';
import { Contact, Empty, PageTitle, Tag } from '@/components/ui';
import { findAccounts } from '@/domain/platform/service';
import { showDate } from '@/lib/ist';
import { pick, signedIn, type Query } from '@/lib/pages';
import { plural } from '@/lib/words';
import { resetLink, suspendAccount } from '../actions';

export const metadata = { title: 'People' };

export default async function AdminAccountsPage({ searchParams }: { searchParams: Query }) {
  const actor = await signedIn();
  const q = pick(await searchParams, 'q') ?? '';
  const people = await findAccounts(actor, q);
  return (
    <>
      <PageTitle title="People" />
      <form className="mb-5 flex max-w-md gap-2">
        <input name="q" defaultValue={q} aria-label="Name or number" placeholder="Name or number" minLength={3} className="field mt-0" />
        <button className="btn">Search</button>
      </form>
      {people.length === 0 ? (
        <Empty>{q ? 'Nobody matches.' : 'Search for somebody to send a new-password link or to suspend an account.'}</Empty>
      ) : (
        <ul className="card divide-y divide-[var(--border)]">
          {people.map((person) => (
            <li key={person.id} className="space-y-3 p-4">
              <div>
                <Contact name={person.name} phone={person.phone} />{' '}
                {person.status !== 'ACTIVE' && (
                  <Tag tone="bad">{person.status === 'SUSPENDED' ? 'Suspended' : 'Phone not checked'}</Tag>
                )}
                <p className="muted text-sm">
                  Since {showDate(person.createdAt)}
                  {person.lastLoginAt && `, last here ${showDate(person.lastLoginAt)}`} ·{' '}
                  {plural(person._count.playerProfiles, 'player')}
                  {person._count.clubsOwned > 0 && ` · ${plural(person._count.clubsOwned, 'club')}`}
                  {person._count.venuesOwned > 0 && ` · ${plural(person._count.venuesOwned, 'turf')}`}
                </p>
              </div>
              {person.role !== 'PLATFORM_ADMIN' && (
                <div className="flex flex-wrap items-start gap-3">
                  {person.status !== 'SUSPENDED' && (
                    <ActionForm
                      action={resetLink.bind(null, person.id, person.name, person.phone)}
                      submit="New-password link"
                      button="btn btn-quiet btn-small"
                    />
                  )}
                  <ActionForm
                    action={suspendAccount.bind(null, person.id, person.status !== 'SUSPENDED')}
                    submit={person.status === 'SUSPENDED' ? 'Lift suspension' : 'Suspend'}
                    confirm={person.status === 'SUSPENDED' ? undefined : `Suspend ${person.name}? They are signed out everywhere.`}
                    button="btn btn-danger btn-small"
                  />
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
