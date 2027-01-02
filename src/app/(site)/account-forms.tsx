'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { signIn } from './actions';

interface Answer {
  data?: {
    requiresVerification?: boolean;
    challengeId?: string;
    devCode?: string;
    otp?: { challengeId: string; devCode?: string } | null;
  };
  error?: { message: string };
}

async function post(path: string, body: object): Promise<Answer> {
  const response = await fetch(`/api/v1/auth/${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return (await response.json()) as Answer;
}

/**
 * Signing in and signing up. When phone numbers are being checked, both go on
 * to the code that was sent.
 */
export function AccountForm({ create, next }: { create?: boolean; next: string }) {
  const router = useRouter();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [waiting, setWaiting] = useState<{ phone: string; password: string; challengeId: string; devCode?: string }>();

  const enter = async (phone: string, password: string) => {
    const form = new FormData();
    form.set('phone', phone);
    form.set('password', password);
    form.set('next', next);
    const result = await signIn(form);
    if (result.go) router.push(result.go);
    return result.error;
  };

  const send = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const value = (key: string) => String(form.get(key) ?? '');
    setBusy(true);
    setError('');
    try {
      if (waiting) {
        const answer = await post('verify', {
          phone: waiting.phone,
          code: value('code'),
          challengeId: waiting.challengeId,
          purpose: 'signup',
        });
        setError(answer.error?.message ?? (await enter(waiting.phone, waiting.password)) ?? '');
        return;
      }
      const [phone, password] = [value('phone'), value('password')];
      if (create) {
        const answer = await post('signup', { name: value('name'), phone, password });
        if (answer.error) return setError(answer.error.message);
        const otp = answer.data?.otp;
        if (otp) return setWaiting({ phone, password, ...otp });
      }
      const problem = await enter(phone, password);
      if (problem && /^Verify your phone/.test(problem)) {
        const { data, error: refused } = await post('login', { phone, password });
        if (data?.requiresVerification && data.challengeId) {
          return setWaiting({ phone, password, challengeId: data.challengeId, devCode: data.devCode });
        }
        return setError(refused?.message ?? problem);
      }
      setError(problem ?? '');
    } catch {
      setError('Kyros could not be reached. Check your connection and try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={send} className="mt-6 space-y-4">
      {waiting ? (
        <label className="label">
          The code we sent to {waiting.phone}
          <input name="code" inputMode="numeric" autoComplete="one-time-code" required className="field" defaultValue={waiting.devCode} />
        </label>
      ) : (
        <>
          {create && (
            <label className="label">
              Your name
              <input name="name" autoComplete="name" required minLength={2} className="field" />
            </label>
          )}
          <label className="label">
            Mobile number
            <input name="phone" type="tel" autoComplete="username" required className="field" />
          </label>
          <label className="label">
            Password
            <input
              name="password"
              type="password"
              autoComplete={create ? 'new-password' : 'current-password'}
              required
              className="field"
            />
            {create && <span className="hint">At least 8 characters, with letters and numbers.</span>}
          </label>
        </>
      )}
      {error && (
        <p role="alert" className="text-sm font-medium text-[var(--bad)]">
          {error}
        </p>
      )}
      <button disabled={busy} className="btn w-full">
        {busy ? 'One moment…' : waiting ? 'Confirm' : create ? 'Create account' : 'Sign in'}
      </button>
      {create && !waiting && (
        <p className="muted text-sm">
          By creating an account you accept the{' '}
          <Link className="link" href="/terms">
            terms
          </Link>{' '}
          and the{' '}
          <Link className="link" href="/privacy">
            privacy notice
          </Link>
          .
        </p>
      )}
    </form>
  );
}
