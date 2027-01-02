import Link from 'next/link';
import { Empty, PageTitle } from '@/components/ui';
import { prisma } from '@/lib/db';
import { clubPage } from '@/lib/pages';
import { plural } from '@/lib/words';

export const metadata = { title: 'Grounds' };

export default async function CentresPage({ params }: { params: Promise<{ clubId: string }> }) {
  const { clubId } = await clubPage(params);
  const centres = await prisma.centre.findMany({
    where: { clubId, isActive: true },
    orderBy: { name: 'asc' },
    include: { _count: { select: { batches: { where: { isActive: true } } } } },
  });
  return (
    <>
      <PageTitle title="Grounds">
        <Link className="btn" href={`/club/${clubId}/centres/new`}>
          Add a ground
        </Link>
      </PageTitle>
      {centres.length === 0 ? (
        <Empty>Add the place where you train.</Empty>
      ) : (
        <ul className="card divide-y divide-[var(--border)]">
          {centres.map((centre) => (
            <li key={centre.id}>
              <Link href={`/club/${clubId}/centres/${centre.id}`} className="block p-4 hover:bg-[var(--sunken)]">
                <strong>{centre.name}</strong>
                <span className="muted block text-sm">
                  {centre.address}, {centre.city} · {plural(centre._count.batches, 'batch', 'batches')}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
