import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Shell } from '@/components/shell';
import { signedIn } from '@/lib/pages';
import { signOut } from '../(site)/actions';

export const metadata: Metadata = { title: { default: 'Kyros', template: '%s · Kyros' }, robots: { index: false } };

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const actor = await signedIn();
  if (!actor.isPlatformAdmin) notFound();
  return (
    <Shell
      name="Kyros"
      signOut={signOut}
      groups={[
        {
          items: [
            { href: '/admin', label: 'Clubs' },
            { href: '/admin/turfs', label: 'Turfs' },
            { href: '/admin/accounts', label: 'People' },
            { href: '/admin/ledger', label: 'Settling up' },
          ],
        },
      ]}
    >
      {children}
    </Shell>
  );
}
