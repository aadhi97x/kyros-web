import { ActionForm } from '@/components/form';
import { PageTitle } from '@/components/ui';
import { signedIn } from '@/lib/pages';
import { createTurf } from '../actions';
import { TurfFields } from '../turf-fields';

export const metadata = { title: 'List your turf' };

export default async function NewTurfPage() {
  await signedIn();
  return (
    <main className="mx-auto max-w-2xl px-5 py-12">
      <PageTitle title="List your turf" back={{ href: '/dashboard', label: 'Back' }} />
      <div className="card p-5">
        <ActionForm action={createTurf} submit="Continue">
          <TurfFields />
        </ActionForm>
      </div>
    </main>
  );
}
