/** Who may open a page. The services behind it check again. */

import { notFound, redirect } from 'next/navigation';
import { prisma } from './db';
import { clubAccessOf } from './auth/rbac';
import { currentWebActor } from './auth/web-session';
import { keepThingsMoving } from '@/domain/jobs';
import type { Actor } from './auth/session';

export async function signedIn(): Promise<Actor> {
  const actor = await currentWebActor();
  if (!actor) redirect('/login');
  keepThingsMoving();
  return actor;
}

/** Somebody from the club; only the owner when `ownerOnly`. */
export async function clubPage(params: Promise<{ clubId: string }>, ownerOnly = true) {
  const { clubId } = await params;
  const actor = await signedIn();
  const access = clubAccessOf(actor, clubId);
  if (access === 'NONE' || (ownerOnly && access !== 'OWNER')) notFound();
  return { actor, clubId, owner: access === 'OWNER' };
}

export async function venuePage(params: Promise<{ venueId: string }>) {
  const { venueId } = await params;
  const actor = await signedIn();
  if (!actor.isPlatformAdmin && !actor.venueIds.includes(venueId)) notFound();
  const venue = await prisma.venue.findUnique({
    where: { id: venueId },
    include: { availability: { orderBy: [{ dayOfWeek: 'asc' }, { startMinute: 'asc' }] } },
  });
  if (!venue) notFound();
  return { actor, venueId, venue };
}

/** One value of a query string. */
export type Query = Promise<Record<string, string | string[] | undefined>>;
export const pick = (query: Awaited<Query>, key: string): string | undefined => {
  const value = query[key];
  return (Array.isArray(value) ? value[0] : value) || undefined;
};
