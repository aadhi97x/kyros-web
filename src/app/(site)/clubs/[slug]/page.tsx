import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import { Section, Tag } from '@/components/ui';
import { clubDetail } from '@/domain/catalog/search';
import { clubReviews } from '@/domain/club/reviews';
import { formatInr } from '@/domain/money/pricing';
import { prisma } from '@/lib/db';
import { showDate, showSchedule } from '@/lib/ist';
import { BILLING, LEVELS, plural } from '@/lib/words';

const load = cache(async (slug: string) => {
  const found = await prisma.club.findFirst({ where: { slug, status: 'PUBLISHED' }, select: { id: true } });
  return found && clubDetail(found.id);
});
type Params = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const club = await load((await params).slug);
  return club ? { title: club.name, description: club.description ?? undefined } : {};
}

const JOIN = { BOOK_DEMO: 'Book a demo session', START_TRIAL: 'Try a class', ENROLL: 'Join' } as const;

export default async function ClubPage({ params }: Params) {
  const club = await load((await params).slug);
  if (!club) notFound();
  const { reviews } = await clubReviews(club.id);
  return (
    <div className="mx-auto max-w-4xl px-5 py-10">
      <div className="mb-8 flex flex-wrap items-start gap-5">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {club.logoUrl && <img src={club.logoUrl} alt="" className="size-20 rounded-xl object-cover" />}
        <div className="min-w-0 flex-1">
          <h1 className="display text-4xl">{club.name}</h1>
          <p className="muted mt-2">
            {[...new Set(club.centres.map((centre) => centre.city))].join(', ')}
            {club.ratingCount > 0 && ` · ★ ${club.rating} (${club.ratingCount})`}
          </p>
          {club.description && <p className="mt-4 max-w-prose whitespace-pre-line">{club.description}</p>}
          <div className="mt-5 flex flex-wrap items-center gap-4">
            <a href={`/app/club/${club.id}`} className="btn">
              {JOIN[club.callToAction]}
            </a>
            {club.contactPhone && (
              <a href={`tel:${club.contactPhone}`} className="link">
                Call {club.contactPhone}
              </a>
            )}
          </div>
        </div>
      </div>

      <h2 className="mb-3 text-xl font-bold">Batches</h2>
      {club.batches.map((batch) => (
        <Section
          key={batch.id}
          title={batch.name}
          action={
            batch.spotsLeft > 0 ? (
              <Tag tone={batch.spotsLeft <= 3 ? 'warn' : 'good'}>{plural(batch.spotsLeft, 'place')} left</Tag>
            ) : (
              <Tag>Full</Tag>
            )
          }
        >
          <p className="text-sm">
            Ages {batch.minAge} to {batch.maxAge} · {LEVELS[batch.skillLevel]} · {batch.centre.name}
            {batch.coach && ` · Coach ${batch.coach.name}`}
          </p>
          <p className="muted mt-1 text-sm">{showSchedule(batch.schedule)}</p>
          {batch.entryRules && <p className="mt-2 text-sm">{batch.entryRules}</p>}
          <ul className="mt-4 grid gap-3 sm:grid-cols-2">
            {batch.packages.map((pkg) => (
              <li key={pkg.id} className="rounded-lg bg-[var(--sunken)] p-4">
                <div className="flex items-baseline justify-between gap-3">
                  <strong>{pkg.tierName}</strong>
                  <span>
                    <strong>{formatInr(pkg.pricePaise)}</strong>{' '}
                    <span className="muted text-sm">
                      {pkg.billingType === 'TERM' && pkg.termMonths
                        ? `for ${plural(pkg.termMonths, 'month')}`
                        : pkg.billingType === 'CREDIT_PACK'
                          ? `for ${plural(pkg.creditSessions ?? 1, 'session')}`
                          : BILLING[pkg.billingType]}
                    </span>
                  </span>
                </div>
                {pkg.description && <p className="muted mt-1 text-sm">{pkg.description}</p>}
                {pkg.inclusions.length > 0 && <p className="mt-1 text-sm">{pkg.inclusions.join(' · ')}</p>}
                {pkg.registrationFeePaise > 0 && (
                  <p className="muted mt-1 text-sm">{formatInr(pkg.registrationFeePaise)} to register, once</p>
                )}
              </li>
            ))}
          </ul>
        </Section>
      ))}

      <h2 className="mt-8 mb-3 text-xl font-bold">Where we train</h2>
      <ul className="grid gap-3 sm:grid-cols-2">
        {club.centres.map((centre) => (
          <li key={centre.id} className="card p-4">
            <strong>{centre.name}</strong>
            <p className="muted text-sm">{centre.address}, {centre.city}</p>
            <a
              className="link mt-2 inline-block text-sm"
              target="_blank"
              rel="noreferrer"
              href={`https://www.google.com/maps/search/?api=1&query=${centre.latitude},${centre.longitude}`}
            >
              Show on the map
            </a>
          </li>
        ))}
      </ul>

      {reviews.length > 0 && (
        <>
          <h2 className="mt-8 mb-3 text-xl font-bold">What families say</h2>
          <ul className="grid gap-3 sm:grid-cols-2">
            {reviews.map((review) => (
              <li key={review.id} className="card p-4">
                <strong>{'★'.repeat(review.rating)}</strong>
                {review.comment && <p className="mt-1">{review.comment}</p>}
                <p className="muted mt-1 text-sm">{review.authorName}, {showDate(review.createdAt)}</p>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
