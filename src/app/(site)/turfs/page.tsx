import type { Metadata } from 'next';
import Link from 'next/link';
import { Pages } from '@/components/pages';
import { formatInr } from '@/domain/money/pricing';
import { searchVenues } from '@/domain/venue/service';
import { pick, type Query } from '@/lib/pages';
import { SURFACE_NAMES } from '@/lib/words';

export const metadata: Metadata = { title: 'Book a football turf' };

export default async function TurfsPage({ searchParams }: { searchParams: Query }) {
  const query = await searchParams;
  const q = pick(query, 'q')?.slice(0, 100);
  const page = Math.max(1, Number(pick(query, 'page')) || 1);
  const { cards, total } = await searchVenues({ q }, { page, perPage: 24 });
  return (
    <div className="mx-auto max-w-6xl px-5 py-10">
      <h1 className="display text-3xl">Book a turf</h1>
      <form className="mt-5 flex max-w-md gap-2">
        <input name="q" defaultValue={q} aria-label="City, area or turf" placeholder="City, area or turf" className="field mt-0" />
        <button className="btn">Search</button>
      </form>
      {cards.length === 0 ? (
        <p className="muted mt-8">{q ? `No turf matches “${q}” yet.` : 'The first turfs will be here soon.'}</p>
      ) : (
        <ul className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {cards.map((venue) => (
            <li key={venue.id}>
              <Link href={`/turfs/${venue.id}`} className="card block h-full overflow-hidden hover:border-[var(--accent)]">
                {venue.photoUrl && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={venue.photoUrl} alt="" className="aspect-video w-full object-cover" />
                )}
                <span className="block p-5">
                  <strong className="text-lg">{venue.name}</strong>
                  <span className="muted block text-sm">{venue.address}, {venue.city}</span>
                  <span className="mt-2 block text-sm">
                    <strong>{formatInr(venue.hourlyRatePaise)}</strong> an hour · {SURFACE_NAMES[venue.surface]}
                    {venue.sizeLabel && ` · ${venue.sizeLabel}`}
                    {venue.ratingCount > 0 && ` · ★ ${venue.rating}`}
                  </span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      <Pages page={page} total={total} perPage={24} query={q ? { q } : {}} />
    </div>
  );
}
