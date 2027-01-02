'use server';

import { redirect } from 'next/navigation';
import { attempt, text, type FormResult } from '@/lib/web-action';
import { closeWebSession, openWebSession, startWebSession } from '@/lib/auth/web-session';
import { useResetLink as applyResetLink } from '@/domain/account/service';
import { acceptInvite, claimInvite } from '@/domain/club/invites';

/** Only a path of this site, never somewhere a link could send people. */
const safe = (path: string) => (/^\/(?![/\\])/.test(path) ? path : '/dashboard');

export async function signIn(form: FormData): Promise<FormResult> {
  return attempt(async () => {
    await openWebSession(text(form, 'phone'), String(form.get('password') ?? ''));
    return { go: safe(text(form, 'next') || '/dashboard') };
  });
}

export async function signOut(): Promise<void> {
  await closeWebSession();
  redirect('/login');
}

const afterJoining = (kind: string) => (kind === 'COACH' ? '/dashboard?go=1' : '/welcome');

export async function joinByLink(token: string, kind: string, form: FormData): Promise<FormResult> {
  return attempt(async (context) => {
    const { accountId } = await acceptInvite(
      token,
      { name: text(form, 'name'), password: String(form.get('password') ?? '') },
      context,
    );
    await startWebSession(accountId, context);
    return { go: afterJoining(kind) };
  });
}

export async function signInAndJoin(
  token: string,
  kind: string,
  phone: string,
  form: FormData,
): Promise<FormResult> {
  return attempt(async (context) => {
    const actor = await openWebSession(phone, String(form.get('password') ?? ''));
    await claimInvite(actor.accountId, token, context);
    return { go: afterJoining(kind) };
  });
}

export async function choosePassword(token: string, form: FormData): Promise<FormResult> {
  return attempt(async (context) => {
    await applyResetLink(token, String(form.get('password') ?? ''), context);
    return { go: '/login?changed=1' };
  });
}
