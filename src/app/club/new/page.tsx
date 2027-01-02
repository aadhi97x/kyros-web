import { ActionForm } from '@/components/form';
import { PageTitle } from '@/components/ui';
import { signedIn } from '@/lib/pages';
import { ClubFields } from '../club-fields';
import { createClub } from '../actions';

export const metadata = { title: 'Set up your club' };

export default async function NewClubPage() {
  const actor = await signedIn();
  return (
    <main className="mx-auto max-w-2xl px-5 py-12">
      <PageTitle title="Set up your club" back={{ href: '/dashboard', label: 'Back' }} />
      <p className="muted mb-6">
        Start with the basics. Nobody else sees the club until you have added your ground, batches and fees and put it live.
      </p>
      <div className="card p-5">
        <ActionForm action={createClub} submit="Continue">
          <ClubFields phone={actor.phone} />
        </ActionForm>
      </div>
    </main>
  );
}
