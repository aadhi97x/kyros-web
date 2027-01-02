import type { Metadata } from 'next';
import { Shell } from '@/components/shell';
import { prisma } from '@/lib/db';
import { clubPage } from '@/lib/pages';
import { myThreads } from '@/domain/chat/service';
import { signOut } from '../../(site)/actions';

type Props = { params: Promise<{ clubId: string }>; children: React.ReactNode };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { clubId } = await clubPage(params, false);
  const club = await prisma.club.findUnique({ where: { id: clubId }, select: { name: true } });
  return { title: { default: club?.name ?? 'Club', template: `%s · ${club?.name}` }, robots: { index: false } };
}

export default async function ClubLayout({ params, children }: Props) {
  const { actor, clubId, owner } = await clubPage(params, false);
  const at = (path: string) => `/club/${clubId}${path}`;
  const [club, threads, waiting] = await Promise.all([
    prisma.club.findUniqueOrThrow({ where: { id: clubId }, select: { name: true } }),
    myThreads(actor, clubId),
    owner
      ? Promise.all([
          prisma.membership.count({ where: { batch: { clubId }, status: 'PENDING_APPROVAL' } }),
          prisma.placementRequest.count({ where: { clubId, placedAt: null } }),
          prisma.payment.count({ where: { clubId, status: 'PENDING', type: { not: 'REFUND' } } }),
        ])
      : [0, 0, 0],
  ]);
  const unread = threads.reduce((sum, thread) => sum + thread.unreadCount, 0);
  const daily = [
    { href: at(''), label: 'Today' },
    { href: at('/schedule'), label: 'Schedule' },
    { href: at('/members'), label: 'Members' },
    ...(owner ? [{ href: at('/joining'), label: 'Joining', count: waiting[0]! + waiting[1]! }] : []),
    { href: at('/demos'), label: 'Demos' },
    { href: at('/id-check'), label: 'ID checks' },
    { href: at('/messages'), label: 'Messages', count: unread },
    ...(owner
      ? [
          { href: at('/payments'), label: 'Payments', count: waiting[2] },
          { href: at('/figures'), label: 'Figures' },
        ]
      : []),
  ];
  const setUp = [
    { href: at('/batches'), label: 'Batches' },
    { href: at('/packages'), label: 'Fees' },
    { href: at('/coaches'), label: 'Coaches' },
    { href: at('/centres'), label: 'Grounds' },
    { href: at('/settings'), label: 'Club and rules' },
  ];
  return (
    <Shell
      name={club.name}
      signOut={signOut}
      groups={[{ items: daily }, { label: 'Set up', items: owner ? setUp : setUp.slice(0, 1) }]}
    >
      {children}
    </Shell>
  );
}
