import Link from 'next/link';

export default function NotFound() {
  return (
    <main className="mx-auto max-w-md px-5 py-24 text-center">
      <h1 className="display text-3xl">This page is not here</h1>
      <p className="muted mt-3">The link may be old, or it belongs to an account you are not signed in with.</p>
      <Link href="/dashboard" className="btn mt-6">
        Go to Kyros
      </Link>
    </main>
  );
}
