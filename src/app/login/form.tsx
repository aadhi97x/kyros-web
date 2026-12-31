'use client';

import { useActionState } from 'react';
import { signIn } from './actions';

const field =
  'mt-1 w-full rounded-lg border border-[var(--border)] bg-transparent px-3 py-2.5 text-base';

export function SignInForm() {
  const [error, submit, busy] = useActionState(signIn, null);

  return (
    <form action={submit} className="mt-8 space-y-4">
      <label className="block text-sm font-medium">
        Phone number
        <input name="phone" type="tel" autoComplete="username" required className={field} />
      </label>
      <label className="block text-sm font-medium">
        Password
        <input
          name="password"
          type="password"
          autoComplete="current-password"
          required
          className={field}
        />
      </label>
      {error && (
        <p role="alert" className="text-sm text-red-700">
          {error}
        </p>
      )}
      <button
        disabled={busy}
        className="w-full rounded-lg bg-pitch-600 px-5 py-2.5 font-medium text-white transition hover:bg-pitch-700 disabled:opacity-60"
      >
        {busy ? 'Signing in…' : 'Sign in'}
      </button>
    </form>
  );
}
