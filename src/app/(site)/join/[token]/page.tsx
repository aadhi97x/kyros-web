import Link from 'next/link';
import { ActionForm } from '@/components/form';
import { Field } from '@/components/ui';
import { findInvite } from '@/domain/club/invites';
import { joinByLink, signInAndJoin } from '../../actions';

export const metadata = { title: 'Join', robots: { index: false } };

export default async function JoinPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const invite = await findInvite(token);
  if (!invite) {
    return (
      <div className="mx-auto max-w-sm px-5 py-14">
        <h1 className="display text-3xl">This link has run out</h1>
        <p className="muted mt-3">Ask the club to send you a new one. If you have already joined, just sign in.</p>
        <Link href="/login" className="btn mt-6">
          Sign in
        </Link>
      </div>
    );
  }
  const coach = invite.kind === 'COACH';
  return (
    <div className="mx-auto max-w-sm px-5 py-14">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {invite.club.logoUrl && <img src={invite.club.logoUrl} alt="" className="mb-4 size-16 rounded-lg object-cover" />}
      <h1 className="display text-3xl">
        {coach ? 'Coach at' : 'Join'} {invite.club.name}
      </h1>
      <p className="muted mt-3">
        {invite.hasAccount ? 'You already have an account with this number.' : 'Choose a password for your account.'} You
        sign in with <strong>{invite.phone}</strong>
        {invite.batch && !coach ? `. The club has ${invite.batch.name} in mind for you.` : '.'}
      </p>
      <div className="mt-6">
        {invite.hasAccount ? (
          <ActionForm action={signInAndJoin.bind(null, token, invite.kind, invite.phone)} submit="Sign in and join" button="btn w-full">
            <Field name="password" label="Your password" type="password" autoComplete="current-password" required />
          </ActionForm>
        ) : (
          <ActionForm action={joinByLink.bind(null, token, invite.kind)} submit="Join" button="btn w-full">
            <Field name="name" label="Your name" value={invite.name} autoComplete="name" required />
            <Field
              name="password"
              label="New password"
              type="password"
              autoComplete="new-password"
              hint="At least 8 characters, with letters and numbers."
              required
            />
          </ActionForm>
        )}
      </div>
    </div>
  );
}
