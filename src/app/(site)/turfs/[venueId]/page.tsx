import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Section, Tag } from '@/components/ui';
import { formatInr } from '@/domain/money/pricing';
import { venueDetail } from '@/domain/venue/service';
import { ApiError } from '@/lib/api/errors';
import { addDays, istDay, istTime, showDate, showDay, showTime } from '@/lib/ist';
import { pick, type Query } from '@/lib/pages';
import { SURFACE_NAMES } from '@/lib/words';

type Props = { params: Promise<{ venueId: string }>; searchParams: Query };

async function load(venueId: string, day?: string) {
  try {
    return await venueDetail(venueId, day);
  } catch (error) {
    if (error instanceof ApiError && error.code === 'NOT_FOUND') notFound();
    throw error;
  }
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  return { title: (await load((await params).venueId)).name };
}

export default async function TurfPage({ params, searchParams }: Props) {
  const { venueId } = await params;
  const today = istDay();
  const asked = pick(await searchParams, 'day');
  const day = asked && /^\d{4}-\d{2}-\d{2}$/.test(asked) && asked >= today && asked <= addDays(today, 28) ? asked : today;
  const venue = await load(venueId, day);
  return (
    <div className="mx-auto max-w-4xl px-5 py-10">
      <h1 className="display text-4xl">{venue.name}</h1>
      <p className="muted mt-2">
        {venue.address}, {venue.city}{' '}
        <a
          className="link ml-2"
          target="_blank"
          rel="noreferrer"
          href={`https://www.google.com/maps/search/?api=1&query=${venue.latitude},${venue.longitude}`}
        >
          Show on the map
        </a>
      </p>
      <p className="mt-3">
        <strong>{formatInr(venue.hourlyRatePaise)}</strong> an hour · {SURFACE_NAMES[venue.surface]}
        {venue.sizeLabel && ` · ${venue.sizeLabel}`}
        {venue.ratingCount > 0 && ` · ★ ${venue.rating} (${venue.ratingCount})`}
      </p>
      {venue.photos.length > 0 && (
        <div className="mt-6 flex gap-3 overflow-x-auto">
          {venue.photos.map((photo) => (
            // eslint-disable-next-line @next/next/no-img-element
            <img key={photo} src={photo ?? ''} alt="" className="h-52 rounded-xl object-cover" />
          ))}
        </div>
      )}
      {venue.description && <p className="mt-6 max-w-prose whitespace-pre-line">{venue.description}</p>}
      {venue.amenities.length > 0 && (
        <p className="mt-3 flex flex-wrap gap-2">
          {venue.amenities.map((amenity) => (
            <Tag key={amenity}>{amenity}</Tag>
          ))}
        </p>
      )}

      <div className="mt-8">
        <Section title={`Free on ${showDay(istTime(day))}`}>
          <nav className="mb-4 flex gap-2 overflow-x-auto pb-1">
            {Array.from({ length: 14 }, (_, index) => addDays(today, index)).map((option) => (
              <Link
                key={option}
                href={`?day=${option}`}
                scroll={false}
                className={`btn btn-small ${option === day ? '' : 'btn-quiet'}`}
              >
                {option === today ? 'Today' : showDay(istTime(option))}
              </Link>
            ))}
          </nav>
          {venue.slots.some((slot) => slot.free) ? (
            <ul className="flex flex-wrap gap-2">
              {venue.slots
                .filter((slot) => slot.free)
                .map((slot) => (
                  <li key={slot.startsAt.toISOString()}>
                    <a href={`/app/turf/${venue.id}?day=${day}`} className="btn btn-quiet btn-small">
                      {showTime(slot.startsAt)}
                    </a>
                  </li>
                ))}
            </ul>
          ) : (
            <p className="muted">Nothing is free that day. Try another.</p>
          )}
          <p className="muted mt-4 text-sm">
            Free to cancel up to {venue.cancellationHours} hours before you play.
          </p>
        </Section>
      </div>
      {venue.reviews.length > 0 && (
        <ul className="mt-4 grid gap-3 sm:grid-cols-2">
          {venue.reviews.map((review) => (
            <li key={review.id} className="card p-4">
              <strong>{'★'.repeat(review.rating)}</strong>
              {review.comment && <p className="mt-1">{review.comment}</p>}
              <p className="muted mt-1 text-sm">{review.authorName}, {showDate(review.createdAt)}</p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
