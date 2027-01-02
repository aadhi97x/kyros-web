import Link from 'next/link';
import { Logo } from '@/components/logo';
import { currentWebActor } from '@/lib/auth/web-session';

export default async function SiteLayout({ children }: { children: React.ReactNode }) {
  const actor = await currentWebActor();
  return (
    <div className="flex min-h-screen flex-col">
      <header className="border-b border-[var(--border)] bg-[var(--surface)]">
        <nav className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-5 gap-y-2 px-5 py-3 text-sm font-semibold">
          <Link href="/" className="mr-auto">
            <Logo />
          </Link>
          <Link href="/clubs">Clubs</Link>
          <Link href="/turfs">Turf</Link>
          {actor ? (
            <Link href="/dashboard?go=1" className="btn btn-small">
              Open Kyros
            </Link>
          ) : (
            <>
              <Link href="/login">Sign in</Link>
              <Link href="/signup" className="btn btn-small">
                Get started
              </Link>
            </>
          )}
        </nav>
      </header>
      <main className="flex-1">{children}</main>
      <footer className="border-t border-[var(--border)]">
        <div className="muted mx-auto flex max-w-6xl flex-wrap gap-x-6 gap-y-2 px-5 py-6 text-sm">
          <span className="mr-auto">© Kyros</span>
          <Link href="/help">Help</Link>
          <Link href="/privacy">Privacy</Link>
          <Link href="/terms">Terms</Link>
        </div>
      </footer>
    </div>
  );
}
