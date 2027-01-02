import { ActionForm } from '@/components/form';
import { Field } from '@/components/ui';
import { findReset } from '@/domain/account/service';
import { choosePassword } from '../../actions';

export const metadata = { title: 'New password', robots: { index: false } };

export default async function ResetPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const reset = await findReset(token);
  return (
    <div className="mx-auto max-w-sm px-5 py-14">
      <h1 className="display text-3xl">{reset ? 'Choose a new password' : 'This link has run out'}</h1>
      {reset ? (
        <>
          <p className="muted mt-3">For {reset.account.name}, {reset.account.phone}.</p>
          <div className="mt-6">
            <ActionForm action={choosePassword.bind(null, token)} submit="Change password" button="btn w-full">
              <Field
                name="password"
                label="New password"
                type="password"
                autoComplete="new-password"
                hint="At least 8 characters, with letters and numbers."
                required
              />
            </ActionForm>
          </div>
        </>
      ) : (
        <p className="muted mt-3">Links work once and for one day. Ask for a new one.</p>
      )}
    </div>
  );
}
