'use server';

import { act, type FormResult } from '@/lib/web-action';
import { formatInr } from '@/domain/money/pricing';
import { createResetLink } from '@/domain/account/service';
import { markSettled, setAccountSuspended, setClubSuspended, setVenueSuspended } from '@/domain/platform/service';

type Result = Promise<FormResult>;

export async function suspendClub(clubId: string, suspended: boolean): Result {
  return act((actor) => setClubSuspended(actor, clubId, suspended));
}

export async function suspendTurf(venueId: string, suspended: boolean): Result {
  return act((actor) => setVenueSuspended(actor, venueId, suspended));
}

export async function suspendAccount(accountId: string, suspended: boolean): Result {
  return act((actor) => setAccountSuspended(actor, accountId, suspended));
}

export async function resetLink(accountId: string, name: string, phone: string): Result {
  return act(async (actor) => {
    const link = await createResetLink(actor, accountId);
    const text = `Hello ${name}, choose your new Kyros password here within a day: ${link}`;
    return {
      ok: 'Works once, for one day. Check that you are talking to the right person first.',
      links: [{ name, phone, link, whatsapp: `https://wa.me/${phone.replace(/\D/g, '')}?text=${encodeURIComponent(text)}` }],
    };
  });
}

/** `seenAt` is when the page was opened, so nothing newer is ticked off unseen. */
export async function settle(kind: 'club' | 'venue', id: string, seenAt: number, duePaise: number): Result {
  return act(async (actor) => {
    await markSettled(actor, { kind, id }, new Date(Math.min(seenAt, Date.now())));
    return `${formatInr(Math.abs(duePaise))} settled.`;
  });
}
