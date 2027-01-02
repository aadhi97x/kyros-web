import Link from 'next/link';
import { redirect } from 'next/navigation';
import { Logo } from '@/components/logo';
import { Tag } from '@/components/ui';
import { prisma } from '@/lib/db';
import { pick, signedIn, type Query } from '@/lib/pages';
import { signOut } from '../(site)/actions';

export const metadata = { title: 'Choose where to go' };

export default async function DashboardPage({ searchParams }: { searchParams: Query }) {
  const actor = await signedIn();
  if (actor.isPlatformAdmin) redirect('/admin');
  const [clubs, venues] = await Promise.all([
    prisma.club.findMany({
      where: { id: { in: [...actor.ownedClubIds, ...actor.coachedClubIds] } },
      orderBy: { name: 'asc' },
      select: { id: true, name: true },
    }),
    prisma.venue.findMany({
      where: { id: { in: actor.venueIds } },
      orderBy: { name: 'asc' },
      select: { id: true, name: true },
    }),
  ]);
  const places = [
    ...clubs.map((club) => ({
      href: `/club/${club.id}`,
      name: club.name,
      kind: actor.ownedClubIds.includes(club.id) ? 'Club' : 'Coaching',
    })),
    ...venues.map((venue) => ({ href: `/turf/${venue.id}`, name: venue.name, kind: 'Turf' })),
  ];
  // After signing in, somebody with one place goes straight there.
  if (pick(await searchParams, 'go') && places.length === 1) redirect(places[0]!.href);
  return (
    <main className="mx-auto max-w-lg px-5 py-12">
      <Logo />
      <h1 className="display mt-8 text-3xl">Hello, {actor.name.split(' ')[0]}</h1>
      {places.length > 0 && (
        <ul className="card mt-6 divide-y divide-[var(--border)]">
          {places.map((place) => (
            <li key={place.href}>
              <Link href={place.href} className="flex items-center justify-between p-4 font-semibold hover:bg-[var(--sunken)]">
                {place.name}
                <Tag>{place.kind}</Tag>
              </Link>
            </li>
          ))}
        </ul>
      )}
      <ul className="card mt-6 divide-y divide-[var(--border)]">
        <li>
          <a href="/app" className="block p-4 font-semibold hover:bg-[var(--sunken)]">
            My players, training and bookings
          </a>
        </li>
        <li>
          <Link href="/club/new" className="block p-4 font-semibold hover:bg-[var(--sunken)]">
            Set up a club
          </Link>
        </li>
        <li>
          <Link href="/turf/new" className="block p-4 font-semibold hover:bg-[var(--sunken)]">
            List a turf
          </Link>
        </li>
      </ul>
      <form action={signOut} className="mt-6">
        <button className="link text-sm">Sign out</button>
      </form>
    </main>
  );
}
