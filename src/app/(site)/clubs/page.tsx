import type { Metadata } from 'next';
import Link from 'next/link';
import { Pages } from '@/components/pages';
import { listClubs } from '@/domain/catalog/search';
import { formatInr } from '@/domain/money/pricing';
import { pick, type Query } from '@/lib/pages';
import { BILLING } from '@/lib/words';

export const metadata: Metadata = { title: 'Football clubs and academies' };

export default async function ClubsPage({ searchParams }: { searchParams: Query }) {
  const query = await searchParams;
  const q = pick(query, 'q')?.slice(0, 100);
  const page = Math.max(1, Number(pick(query, 'page')) || 1);
  const { clubs, total } = await listClubs(q, page);
  return (
    <div className="mx-auto max-w-6xl px-5 py-10">
      <h1 className="display text-3xl">Football clubs</h1>
      <form className="mt-5 flex max-w-md gap-2">
        <input name="q" defaultValue={q} aria-label="City or club" placeholder="City or club" className="field mt-0" />
        <button className="btn">Search</button>
      </form>
      {clubs.length === 0 ? (
        <p className="muted mt-8">{q ? `No club matches “${q}” yet. Try the name of the city.` : 'The first clubs will be here soon.'}</p>
      ) : (
        <ul className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {clubs.map((club) => (
            <li key={club.id}>
              <Link href={`/clubs/${club.slug}`} className="card flex h-full gap-4 p-5 hover:border-[var(--accent)]">
                <ClubMark name={club.name} src={club.logoUrl} />
                <span className="min-w-0">
                  <strong className="block text-lg leading-tight">{club.name}</strong>
                  <span className="muted mt-1 block text-sm">{club.cities.join(', ')}</span>
                  <span className="mt-2 block text-sm">
                    {club.ages && `Ages ${club.ages[0]} to ${club.ages[1]}`}
                    {club.from && ` · from ${formatInr(club.from.paise)} ${BILLING[club.from.billingType]}`}
                  </span>
                  {club.ratingCount > 0 && (
                    <span className="mt-1 block text-sm">
                      ★ {club.rating} <span className="muted">({club.ratingCount})</span>
                    </span>
                  )}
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

function ClubMark({ name, src }: { name: string; src: string | null }) {
  return src ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={src} alt="" className="size-14 shrink-0 rounded-lg object-cover" />
  ) : (
    <span className="grid size-14 shrink-0 place-items-center rounded-lg bg-[var(--color-pitch-900)] text-xl font-extrabold text-white">
      {name[0]}
    </span>
  );
}
