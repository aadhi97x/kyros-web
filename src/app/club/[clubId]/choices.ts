import { prisma } from '@/lib/db';
import { formatInr } from '@/domain/money/pricing';

/** Every batch with every package it is sold with, for one select. */
export async function batchAndPackage(clubId: string, withPackage = true) {
  const [batches, packages] = await Promise.all([
    prisma.batch.findMany({ where: { clubId, isActive: true }, orderBy: { name: 'asc' } }),
    prisma.package.findMany({ where: { clubId, isActive: true }, orderBy: { pricePaise: 'asc' } }),
  ]);
  return batches.flatMap((batch) => {
    const room = `${batch.activeCount} of ${batch.capacity}`;
    return [
      { value: batch.id, label: `${batch.name} (${room}), any package` },
      ...(withPackage
        ? packages
            .filter((pkg) => (pkg.batchId ? pkg.batchId === batch.id : pkg.mode === batch.mode))
            .map((pkg) => ({
              value: `${batch.id}:${pkg.id}`,
              label: `${batch.name} (${room}), ${pkg.tierName} ${formatInr(pkg.pricePaise)}`,
            }))
        : []),
    ];
  });
}
