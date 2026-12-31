import { redirect } from 'next/navigation';
import { currentWebActor } from '@/lib/auth/web-session';
import { SignInForm } from './form';

export const dynamic = 'force-dynamic';

export default async function LoginPage() {
  if (await currentWebActor()) redirect('/dashboard');

  return (
    <main className="mx-auto max-w-sm px-6 py-16">
      <p className="text-sm font-medium uppercase tracking-widest text-pitch-600">Kyros</p>
      <h1 className="mt-1 text-3xl font-semibold tracking-tight">Sign in to your club</h1>
      <SignInForm />
    </main>
  );
}
