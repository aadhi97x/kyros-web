'use server';

import { redirect } from 'next/navigation';
import { ApiError } from '@/lib/api/errors';
import { closeWebSession, openWebSession } from '@/lib/auth/web-session';

export async function signIn(_previous: string | null, form: FormData): Promise<string> {
  try {
    await openWebSession(String(form.get('phone') ?? ''), String(form.get('password') ?? ''));
  } catch (error) {
    if (error instanceof ApiError) return error.message;
    console.error('[login] unexpected error', error);
    return 'Something went wrong on our end. Try again.';
  }
  redirect('/dashboard');
}

export async function signOut(): Promise<void> {
  await closeWebSession();
  redirect('/login');
}
