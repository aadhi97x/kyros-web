/** The shared half of every form on the site: who, what went wrong, refresh. */

import { revalidatePath } from 'next/cache';
import { headers } from 'next/headers';
import { describeError } from './api/handler';
import { ApiError } from './api/errors';
import { auditContextFrom, type AuditContext } from './audit';
import { currentWebActor } from './auth/web-session';
import type { Actor } from './auth/session';

export interface FormResult {
  /** Shown in green. */
  ok?: string;
  error?: string;
  /** Where to go next. */
  go?: string;
  links?: Array<{ name: string; phone: string; link: string; whatsapp: string }>;
}

/** Runs a form that needs somebody signed in. The services check what they may do. */
export async function act(
  work: (actor: Actor, context: AuditContext) => Promise<FormResult | string | void>,
): Promise<FormResult> {
  return attempt(async (context) => {
    const actor = await currentWebActor();
    if (!actor) throw ApiError.unauthenticated('You have been signed out. Sign in again.');
    return work(actor, context);
  });
}

/** The same for forms open to anyone, such as signing in. */
export async function attempt(
  work: (context: AuditContext) => Promise<FormResult | string | void>,
): Promise<FormResult> {
  try {
    const result = await work(auditContextFrom({ headers: await headers() }));
    revalidatePath('/', 'layout');
    return typeof result === 'string' ? { ok: result } : (result ?? { ok: 'Saved.' });
  } catch (error) {
    const { message, details } = describeError(error);
    const more = details as { problems?: string[]; fields?: Record<string, string> | string[] } | undefined;
    const problems = more?.problems ?? (more?.fields && !Array.isArray(more.fields) ? Object.values(more.fields) : []);
    return { error: problems.length > 0 ? [...new Set(problems)].join(' ') : message };
  }
}

// ---------------------------------------------------------------------------
// Reading forms
// ---------------------------------------------------------------------------

export const text = (form: FormData, key: string) => String(form.get(key) ?? '').trim();
export const on = (form: FormData, key: string) => form.get(key) === 'on';
export const list = (form: FormData, key: string) =>
  text(form, key)
    .split(/[,\n]/)
    .map((part) => part.trim())
    .filter(Boolean);

/** Rupees as typed, in paise. */
export function paise(form: FormData, key: string): number {
  const typed = text(form, key).replace(/[₹,\s]/g, '');
  const value = Number(typed || 0);
  if (!Number.isFinite(value) || value < 0) throw ApiError.badRequest('Enter the amount in rupees.');
  return Math.round(value * 100);
}

export function number(form: FormData, key: string): number | null {
  const typed = text(form, key);
  if (!typed) return null;
  const value = Number(typed);
  if (!Number.isFinite(value)) throw ApiError.badRequest('Enter a number.');
  return value;
}

/** What a `Rows` field sent. */
export function rows(form: FormData, key: string): Array<Record<string, unknown>> {
  try {
    const value: unknown = JSON.parse(text(form, key) || '[]');
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

export async function picture(form: FormData, key: string): Promise<Uint8Array<ArrayBuffer> | null> {
  const file = form.get(key);
  return file instanceof File && file.size > 0 ? new Uint8Array(await file.arrayBuffer()) : null;
}
