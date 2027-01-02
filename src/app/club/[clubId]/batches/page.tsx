import Link from 'next/link';
import { Empty, PageTitle, Tag } from '@/components/ui';
import { prisma } from '@/lib/db';
import { showSchedule } from '@/lib/ist';
import { clubPage } from '@/lib/pages';
import { LEVELS } from '@/lib/words';

export const metadata = { title: 'Batches' };

export default async function BatchesPage({ params }: { params: Promise<{ clubId: string }> }) {
  const { actor, clubId, owner } = await clubPage(params, false);
  const [batches, centres] = await Promise.all([
    prisma.batch.findMany({
      where: { clubId, isActive: true, ...(owner ? {} : { coachId: actor.coachIdByClub[clubId] }) },
      orderBy: [{ minAge: 'asc' }, { name: 'asc' }],
      include: { schedule: true, coach: { select: { name: true } }, centre: { select: { name: true } } },
    }),
    prisma.centre.count({ where: { clubId, isActive: true } }),
  ]);
  return (
    <>
      <PageTitle title="Batches">
        {owner && centres > 0 && (
          <Link className="btn" href={`/club/${clubId}/batches/new`}>
            New batch
          </Link>
        )}
      </PageTitle>
      {owner && centres === 0 ? (
        <Empty>
          A batch trains somewhere.{' '}
          <Link className="link" href={`/club/${clubId}/centres/new`}>
            Add your ground first
          </Link>
          .
        </Empty>
      ) : batches.length === 0 ? (
        <Empty>{owner ? 'No batches yet.' : 'You have no batch yet. The club gives you one.'}</Empty>
      ) : (
        <ul className="card divide-y divide-[var(--border)]">
          {batches.map((batch) => (
            <li key={batch.id}>
              <Link href={`/club/${clubId}/batches/${batch.id}`} className="flex flex-wrap items-center justify-between gap-2 p-4 hover:bg-[var(--sunken)]">
                <span>
                  <strong>{batch.name}</strong>
                  <span className="muted block text-sm">
                    Ages {batch.minAge} to {batch.maxAge} · {LEVELS[batch.skillLevel]} · {batch.coach?.name ?? 'no coach'} · {batch.centre.name}
                  </span>
                  <span className="muted block text-sm">{showSchedule(batch.schedule)}</span>
                </span>
                <Tag tone={batch.activeCount >= batch.capacity ? 'warn' : undefined}>
                  {batch.activeCount} of {batch.capacity}
                </Tag>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
