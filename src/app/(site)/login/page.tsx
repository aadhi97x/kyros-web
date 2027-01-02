import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { currentWebActor } from '@/lib/auth/web-session';
import { pick, type Query } from '@/lib/pages';
import { AccountForm } from '../account-forms';

export const metadata: Metadata = { title: 'Sign in' };

export default async function LoginPage({ searchParams }: { searchParams: Query }) {
  const query = await searchParams;
  if (await currentWebActor()) redirect('/dashboard');
  return (
    <div className="mx-auto max-w-sm px-5 py-14">
      <h1 className="display text-3xl">Sign in</h1>
      {pick(query, 'changed') && (
        <p className="mt-3 font-medium text-[var(--good)]">Your password has been changed. Sign in with the new one.</p>
      )}
      <AccountForm next={pick(query, 'next') ?? '/dashboard?go=1'} />
      <p className="muted mt-6 text-sm">
        New here?{' '}
        <Link href="/signup" className="link">
          Create an account
        </Link>
        . Forgotten your password?{' '}
        <Link href="/help#password" className="link">
          Get help
        </Link>
        .
      </p>
    </div>
  );
}
