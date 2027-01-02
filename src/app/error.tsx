'use client';

export default function ErrorPage({ reset }: { reset: () => void }) {
  return (
    <main className="mx-auto max-w-md px-5 py-24 text-center">
      <h1 className="display text-3xl">That did not work</h1>
      <p className="muted mt-3">Something went wrong on our side. Try again in a moment.</p>
      <button type="button" onClick={reset} className="btn mt-6">
        Try again
      </button>
    </main>
  );
}
