import Link from 'next/link';
import { ActionForm } from '@/components/form';
import { Empty, PageTitle, Tag } from '@/components/ui';
import { prisma } from '@/lib/db';
import { clubPage } from '@/lib/pages';
import { coachMyself } from '../../actions';

export const metadata = { title: 'Coaches' };

export default async function CoachesPage({ params }: { params: Promise<{ clubId: string }> }) {
  const { actor, clubId } = await clubPage(params);
  const coaches = await prisma.coach.findMany({
    where: { clubId, isActive: true },
    orderBy: { name: 'asc' },
    include: { batches: { where: { isActive: true }, select: { name: true } } },
  });
  return (
    <>
      <PageTitle title="Coaches">
        {!actor.coachIdByClub[clubId] && !actor.isPlatformAdmin && (
          <ActionForm action={coachMyself.bind(null, clubId)} submit="I coach too" button="btn btn-quiet" />
        )}
        <Link className="btn" href={`/club/${clubId}/coaches/new`}>
          Add a coach
        </Link>
      </PageTitle>
      {coaches.length === 0 ? (
        <Empty>No coaches yet.</Empty>
      ) : (
        <ul className="card divide-y divide-[var(--border)]">
          {coaches.map((coach) => (
            <li key={coach.id}>
              <Link href={`/club/${clubId}/coaches/${coach.id}`} className="flex flex-wrap items-center justify-between gap-2 p-4 hover:bg-[var(--sunken)]">
                <span>
                  <strong>{coach.name}</strong>
                  <span className="muted block text-sm">
                    {[coach.qualification, coach.batches.map((b) => b.name).join(', ') || 'no batch yet'].filter(Boolean).join(' · ')}
                  </span>
                </span>
                {coach.accountId ? <Tag tone="good">Signed up</Tag> : <Tag tone="warn">Send the link</Tag>}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
