import Link from 'next/link';

export function Pages({ page, total, perPage, query }: { page: number; total: number; perPage: number; query: Record<string, string> }) {
  const last = Math.ceil(total / perPage);
  if (last <= 1) return null;
  const href = (to: number) => `?${new URLSearchParams({ ...query, page: String(to) })}`;
  return (
    <nav className="mt-8 flex items-center gap-4 text-sm">
      {page > 1 && (
        <Link className="link" href={href(page - 1)}>
          Previous
        </Link>
      )}
      <span className="muted">
        Page {page} of {last}
      </span>
      {page < last && (
        <Link className="link" href={href(page + 1)}>
          Next
        </Link>
      )}
    </nav>
  );
}
