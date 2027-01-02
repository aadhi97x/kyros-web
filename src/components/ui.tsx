/** Small pieces every page is made of. */

import Link from 'next/link';
import type { ReactNode } from 'react';

export function PageTitle({ title, children, back }: { title: string; children?: ReactNode; back?: { href: string; label: string } }) {
  return (
    <header className="mb-6">
      {back && (
        <Link href={back.href} className="link text-sm">
          ← {back.label}
        </Link>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="display text-3xl">{title}</h1>
        {children && <div className="flex flex-wrap gap-2">{children}</div>}
      </div>
    </header>
  );
}

export function Section({ title, note, children, id, action }: { title: string; note?: ReactNode; children: ReactNode; id?: string; action?: ReactNode }) {
  return (
    <section id={id} className="card mb-5 scroll-mt-20 p-5">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-bold">{title}</h2>
        {action}
      </div>
      {note && <p className="muted -mt-2 mb-4 max-w-prose text-sm">{note}</p>}
      {children}
    </section>
  );
}

export const Empty = ({ children }: { children: ReactNode }) => <p className="muted text-sm">{children}</p>;

export function Tag({ tone, children }: { tone?: 'good' | 'warn' | 'bad'; children: ReactNode }) {
  return <span className={`tag ${tone ? `tag-${tone}` : ''}`}>{children}</span>;
}

interface FieldProps {
  name: string;
  label: string;
  value?: string | number | null;
  hint?: ReactNode;
  type?: string;
  required?: boolean;
  min?: number | string;
  max?: number | string;
  step?: number | string;
  placeholder?: string;
  rows?: number;
  autoComplete?: string;
  maxLength?: number;
}

export function Field({ name, label, value, hint, rows, ...rest }: FieldProps) {
  return (
    <label className="label">
      {label}
      {rows ? (
        <textarea name={name} rows={rows} defaultValue={value ?? ''} className="field" required={rest.required} placeholder={rest.placeholder} maxLength={rest.maxLength} />
      ) : (
        <input name={name} defaultValue={value ?? ''} className="field" {...rest} />
      )}
      {hint && <span className="hint">{hint}</span>}
    </label>
  );
}

export function Select({ name, label, value, options, hint, required }: {
  name: string;
  label: string;
  value?: string | number | null;
  options: Array<{ value: string | number; label: string }>;
  hint?: ReactNode;
  required?: boolean;
}) {
  return (
    <label className="label">
      {label}
      <select name={name} defaultValue={value ?? ''} className="field" required={required}>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      {hint && <span className="hint">{hint}</span>}
    </label>
  );
}

export function Check({ name, label, checked, hint }: { name: string; label: string; checked?: boolean; hint?: ReactNode }) {
  return (
    <label className="flex items-start gap-3">
      <input type="checkbox" name={name} defaultChecked={checked} className="mt-0.5 size-5 shrink-0" />
      <span className="text-sm font-semibold">
        {label}
        {hint && <span className="hint mt-0">{hint}</span>}
      </span>
    </label>
  );
}

export const Grid = ({ children, cols = 2 }: { children: ReactNode; cols?: 2 | 3 }) => (
  <div className={`grid gap-4 ${cols === 3 ? 'sm:grid-cols-3' : 'sm:grid-cols-2'}`}>{children}</div>
);

/** Opens in place, for forms that are not always needed. */
export function Fold({ label, children, danger, open }: { label: string; children: ReactNode; danger?: boolean; open?: boolean }) {
  return (
    <details className="group" open={open}>
      <summary className={`btn btn-small list-none ${danger ? 'btn-danger' : 'btn-quiet'}`}>{label}</summary>
      <div className="mt-3 rounded-lg bg-[var(--sunken)] p-4">{children}</div>
    </details>
  );
}

export const Contact = ({ phone, name }: { phone: string; name?: string }) => (
  <span className="inline-flex flex-wrap items-center gap-x-3">
    {name && <span>{name}</span>}
    <a className="link" href={`tel:${phone}`}>
      {phone}
    </a>
    <a className="link" href={`https://wa.me/${phone.replace(/\D/g, '')}`} target="_blank" rel="noreferrer">
      WhatsApp
    </a>
  </span>
);

/** One series over a few months. The figure is written on every bar. */
export function Bars({ title, rows, show }: { title: string; rows: Array<{ label: string; value: number | null }>; show: (value: number) => string }) {
  const top = Math.max(1, ...rows.map((row) => row.value ?? 0));
  return (
    <figure>
      <figcaption className="mb-3 font-semibold">{title}</figcaption>
      <div className="flex h-44 items-end gap-2 border-b border-[var(--border)]">
        {rows.map((row) => (
          <div key={row.label} className="flex h-full min-w-0 flex-1 flex-col items-center justify-end" title={`${row.label}: ${row.value === null ? 'no figures' : show(row.value)}`}>
            <span className="muted mb-1 text-xs tabular-nums">{row.value === null ? 'n/a' : show(row.value)}</span>
            <div
              className="w-full max-w-10 rounded-t bg-[var(--color-pitch-500)]"
              style={{ height: `${(Math.max(0, row.value ?? 0) / top) * 78}%` }}
            />
          </div>
        ))}
      </div>
      <div className="mt-1 flex gap-2">
        {rows.map((row) => (
          <span key={row.label} className="muted min-w-0 flex-1 text-center text-xs">
            {row.label}
          </span>
        ))}
      </div>
    </figure>
  );
}
