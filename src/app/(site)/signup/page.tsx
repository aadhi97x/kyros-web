import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { currentWebActor } from '@/lib/auth/web-session';
import { pick, type Query } from '@/lib/pages';
import { AccountForm } from '../account-forms';

export const metadata: Metadata = { title: 'Create an account' };

const NEXT: Record<string, { go: string; title: string }> = {
  club: { go: '/club/new', title: 'Set up your club' },
  turf: { go: '/turf/new', title: 'List your turf' },
};

export default async function SignUpPage({ searchParams }: { searchParams: Query }) {
  const wanted = NEXT[pick(await searchParams, 'for') ?? ''];
  if (await currentWebActor()) redirect(wanted?.go ?? '/dashboard');
  return (
    <div className="mx-auto max-w-sm px-5 py-14">
      <h1 className="display text-3xl">{wanted?.title ?? 'Create an account'}</h1>
      {wanted && <p className="muted mt-2">First, an account to sign in with.</p>}
      <AccountForm create next={wanted?.go ?? '/dashboard?go=1'} />
      <p className="muted mt-6 text-sm">
        Already have one?{' '}
        <Link href={`/login${wanted ? `?next=${wanted.go}` : ''}`} className="link">
          Sign in
        </Link>
      </p>
    </div>
  );
}
