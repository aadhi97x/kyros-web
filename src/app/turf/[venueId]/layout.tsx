import type { Metadata } from 'next';
import { Shell } from '@/components/shell';
import { prisma } from '@/lib/db';
import { venuePage } from '@/lib/pages';
import { signOut } from '../../(site)/actions';

type Props = { params: Promise<{ venueId: string }>; children: React.ReactNode };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { venue } = await venuePage(params);
  return { title: { default: venue.name, template: `%s · ${venue.name}` }, robots: { index: false } };
}

export default async function TurfLayout({ params, children }: Props) {
  const { venueId, venue } = await venuePage(params);
  const waiting = await prisma.payment.count({
    where: { venueId, OR: [{ status: 'PENDING' }, { type: 'REFUND', status: 'CREATED' }] },
  });
  const at = (path: string) => `/turf/${venueId}${path}`;
  return (
    <Shell
      name={venue.name}
      signOut={signOut}
      groups={[
        {
          items: [
            { href: at(''), label: 'Calendar' },
            { href: at('/bookings'), label: 'Bookings' },
            { href: at('/payments'), label: 'Payments', count: waiting },
            { href: at('/settings'), label: 'Turf and hours' },
          ],
        },
      ]}
    >
      {children}
    </Shell>
  );
}
