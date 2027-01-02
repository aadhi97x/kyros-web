import Link from 'next/link';
import { Empty, PageTitle, Tag } from '@/components/ui';
import { formatInr } from '@/domain/money/pricing';
import { prisma } from '@/lib/db';
import { clubPage } from '@/lib/pages';
import { BILLING, MODES, plural } from '@/lib/words';

export const metadata = { title: 'Fees' };

export default async function PackagesPage({ params }: { params: Promise<{ clubId: string }> }) {
  const { clubId } = await clubPage(params);
  const packages = await prisma.package.findMany({
    where: { clubId },
    orderBy: [{ isActive: 'desc' }, { pricePaise: 'asc' }],
    include: {
      batch: { select: { name: true } },
      _count: { select: { memberships: { where: { status: { in: ['ACTIVE', 'PAUSED'] } } } } },
    },
  });
  return (
    <>
      <PageTitle title="Fees">
        <Link className="btn" href={`/club/${clubId}/packages/new`}>
          New package
        </Link>
      </PageTitle>
      {packages.length === 0 ? (
        <Empty>A package is what a family pays for, such as “Monthly, three days a week”. Add your first one.</Empty>
      ) : (
        <ul className="card divide-y divide-[var(--border)]">
          {packages.map((pkg) => (
            <li key={pkg.id}>
              <Link href={`/club/${clubId}/packages/${pkg.id}`} className="flex flex-wrap items-center justify-between gap-2 p-4 hover:bg-[var(--sunken)]">
                <span>
                  <strong>{pkg.tierName}</strong> {!pkg.isActive && <Tag>Off sale</Tag>}
                  <span className="muted block text-sm">
                    {pkg.batch?.name ?? `Every batch with ${MODES[pkg.mode].toLowerCase()}`} · {plural(pkg._count.memberships, 'member')}
                  </span>
                </span>
                <span>
                  <strong>{formatInr(pkg.pricePaise)}</strong> <span className="muted text-sm">{BILLING[pkg.billingType]}</span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
