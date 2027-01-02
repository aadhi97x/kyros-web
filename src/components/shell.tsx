'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Logo } from './logo';

export interface NavItem {
  href: string;
  label: string;
  count?: number;
}

/** The frame around a dashboard: a side list, or a row that scrolls on a phone. */
export function Shell({
  name,
  groups,
  signOut,
  children,
}: {
  name: string;
  groups: Array<{ label?: string; items: NavItem[] }>;
  signOut: () => Promise<void>;
  children: React.ReactNode;
}) {
  const path = usePathname();
  const root = groups[0]!.items[0]!.href;
  const active = (href: string) => (href === root ? path === root : path === href || path.startsWith(`${href}/`));
  const link = (item: NavItem) => (
    <Link
      key={item.href}
      href={item.href}
      aria-current={active(item.href) ? 'page' : undefined}
      className={`flex shrink-0 items-center justify-between gap-2 rounded-lg px-3 py-2 text-sm font-semibold ${
        active(item.href) ? 'bg-[var(--accent)] text-white' : 'hover:bg-[var(--sunken)]'
      }`}
    >
      {item.label}
      {Boolean(item.count) && <span className="tag tag-warn">{item.count}</span>}
    </Link>
  );
  return (
    <div className="lg:grid lg:min-h-screen lg:grid-cols-[15rem_minmax(0,1fr)]">
      <aside className="sticky top-0 z-10 border-b border-[var(--border)] bg-[var(--surface)] lg:h-screen lg:overflow-y-auto lg:border-r lg:border-b-0">
        <div className="flex items-center justify-between gap-3 px-4 py-3 lg:block lg:py-5">
          <Link href="/dashboard">
            <Logo />
          </Link>
          <p className="truncate text-sm font-semibold lg:mt-3">{name}</p>
        </div>
        <nav className="flex gap-1 overflow-x-auto px-3 pb-3 lg:block lg:space-y-5">
          {groups.map((group, index) => (
            <div key={group.label ?? index} className="flex gap-1 lg:block lg:space-y-0.5">
              {group.label && <p className="muted hidden px-3 pb-1 text-xs font-semibold lg:block">{group.label}</p>}
              {group.items.map(link)}
            </div>
          ))}
          <form action={signOut} className="flex">
            <button className="muted shrink-0 px-3 py-2 text-sm">Sign out</button>
          </form>
        </nav>
      </aside>
      <main className="mx-auto w-full max-w-5xl px-4 py-7 sm:px-8">{children}</main>
    </div>
  );
}
