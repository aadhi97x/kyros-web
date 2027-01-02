'use client';

/** Forms: one that reports what happened, and the fields browsers lack. */

import { useRouter } from 'next/navigation';
import { useRef, useState, useTransition, type FormEvent, type ReactNode } from 'react';
import type { FormResult } from '@/lib/web-action';
import { clockToMinute, minuteToClock } from '@/lib/ist';

type Action = (form: FormData) => Promise<FormResult>;

interface ActionFormProps {
  action: Action;
  children?: ReactNode;
  submit?: string;
  /** Asked before anything that is hard to undo. */
  confirm?: string;
  /** Empties the form after it worked. */
  clears?: boolean;
  className?: string;
  button?: string;
}

export function ActionForm({
  action,
  children,
  submit = 'Save',
  confirm,
  clears,
  className = 'space-y-4',
  button = 'btn',
}: ActionFormProps) {
  const [result, setResult] = useState<FormResult>({});
  const [busy, start] = useTransition();
  const [round, setRound] = useState(0);
  const router = useRouter();

  // Not `action={…}`: React would empty the form even when something was wrong.
  const send = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (confirm && !window.confirm(confirm)) return;
    const form = new FormData(event.currentTarget);
    start(async () => {
      const answer = await action(form).catch(() => ({
        error: 'Kyros could not be reached. Check your connection and try again.',
      }));
      if ('go' in answer && answer.go) return router.push(answer.go);
      setResult(answer);
      if (clears && !answer.error) setRound(round + 1);
    });
  };

  return (
    <form onSubmit={send} className={className}>
      <div key={round} className={className.includes('flex') ? 'contents' : `${className} empty:hidden`}>
        {children}
      </div>
      <button className={button} disabled={busy}>
        {busy ? 'One moment…' : submit}
      </button>
      <div role="status" className="empty:hidden">
        {result.error && <p className="text-sm font-medium text-[var(--bad)]">{result.error}</p>}
        {result.ok && <p className="text-sm font-medium text-[var(--good)]">{result.ok}</p>}
      </div>
      {result.links && <InviteLinks links={result.links} />}
    </form>
  );
}

function InviteLinks({ links }: { links: NonNullable<FormResult['links']> }) {
  return (
    <ul className="divide-y divide-[var(--border)] rounded-lg border border-[var(--border)]">
      {links.map((invite) => (
        <li key={invite.link} className="flex flex-wrap items-center justify-between gap-2 p-3">
          <span>
            <strong>{invite.name}</strong> <span className="muted">{invite.phone}</span>
          </span>
          <span className="flex gap-2">
            <a className="btn btn-small" href={invite.whatsapp} target="_blank" rel="noreferrer">
              Send on WhatsApp
            </a>
            <CopyButton text={invite.link} />
          </span>
        </li>
      ))}
    </ul>
  );
}

export function CopyButton({ text, label = 'Copy link' }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="btn btn-quiet btn-small"
      onClick={async () => {
        await navigator.clipboard.writeText(text);
        setDone(true);
      }}
    >
      {done ? 'Copied' : label}
    </button>
  );
}

// ---------------------------------------------------------------------------
// Rows: timetables, add-ons, syllabus topics
// ---------------------------------------------------------------------------

export interface Column {
  key: string;
  label: string;
  type: 'text' | 'time' | 'rupees' | 'check' | 'select';
  options?: Array<{ value: string | number; label: string }>;
  wide?: boolean;
}
type Row = Record<string, string | number | boolean>;

/** A list the person can add to. Times are minutes of the day; money is paise. */
export function Rows({
  name,
  columns,
  initial,
  blank,
  add,
}: {
  name: string;
  columns: Column[];
  initial: Row[];
  blank: Row;
  add: string;
}) {
  const nextId = useRef(initial.length);
  const [rows, setRows] = useState(() => initial.map((row, id) => ({ id, row })));
  const change = (id: number, key: string, value: string | number | boolean) =>
    setRows(rows.map((entry) => (entry.id === id ? { id, row: { ...entry.row, [key]: value } } : entry)));

  return (
    <div className="space-y-2">
      <input type="hidden" name={name} value={JSON.stringify(rows.map(({ row }) => row))} />
      {rows.map(({ id, row }) => (
        <div key={id} className="flex flex-wrap items-end gap-2">
          {columns.map((column) => (
            <label
              key={column.key}
              className={`text-xs font-semibold muted ${column.wide ? 'min-w-48 flex-1' : ''}`}
            >
              {column.label}
              <Cell column={column} value={row[column.key]} change={(value) => change(id, column.key, value)} />
            </label>
          ))}
          <button
            type="button"
            className="btn btn-quiet btn-small mb-1"
            onClick={() => setRows(rows.filter((entry) => entry.id !== id))}
          >
            Remove
          </button>
        </div>
      ))}
      <button
        type="button"
        className="btn btn-quiet btn-small"
        onClick={() => {
          const last = rows.at(-1)?.row;
          // A new time usually repeats the one above on another day.
          const row = last && 'dayOfWeek' in last ? { ...last, dayOfWeek: (Number(last.dayOfWeek) + 1) % 7 } : blank;
          setRows([...rows, { id: nextId.current++, row }]);
        }}
      >
        {add}
      </button>
    </div>
  );
}

function Cell({
  column,
  value,
  change,
}: {
  column: Column;
  value: Row[string] | undefined;
  change: (value: string | number | boolean) => void;
}) {
  switch (column.type) {
    case 'select':
      return (
        <select
          className="field"
          value={String(value)}
          onChange={(event) =>
            change(typeof column.options![0]!.value === 'number' ? Number(event.target.value) : event.target.value)
          }
        >
          {column.options!.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      );
    case 'time':
      return (
        <input
          type="time"
          step={300}
          className="field"
          value={Number(value) >= 1440 ? '23:59' : minuteToClock(Number(value))}
          onChange={(event) => {
            if (!event.target.value) return;
            const minute = clockToMinute(event.target.value);
            // Midnight at the end of a row is the end of that day.
            change(minute === 0 && column.key === 'endMinute' ? 1440 : minute);
          }}
        />
      );
    case 'rupees':
      return (
        <input
          type="number"
          min={0}
          step="0.01"
          className="field w-28"
          defaultValue={Number(value) / 100}
          onChange={(event) => change(Math.round(Number(event.target.value) * 100))}
        />
      );
    case 'check':
      return (
        <input
          type="checkbox"
          className="my-3 block size-5"
          checked={Boolean(value)}
          onChange={(event) => change(event.target.checked)}
        />
      );
    case 'text':
      return (
        <input className="field" value={String(value ?? '')} onChange={(event) => change(event.target.value)} />
      );
  }
}

// ---------------------------------------------------------------------------
// Pictures
// ---------------------------------------------------------------------------

/** Makes the picture small enough to send before it leaves the browser. */
export function PictureField({ name, label, current }: { name: string; label: string; current?: string | null }) {
  const [shown, setShown] = useState(current ?? null);
  const input = useRef<HTMLInputElement>(null);
  const [problem, setProblem] = useState('');

  const shrink = async (file: File) => {
    try {
      const image = await createImageBitmap(file);
      const scale = Math.min(1, 1400 / Math.max(image.width, image.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(image.width * scale);
      canvas.height = Math.round(image.height * scale);
      const pen = canvas.getContext('2d')!;
      pen.fillStyle = '#fff';
      pen.fillRect(0, 0, canvas.width, canvas.height);
      pen.drawImage(image, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/jpeg', 0.85));
      if (!blob || !input.current) throw new Error('no picture');
      const files = new DataTransfer();
      files.items.add(new File([blob], 'picture.jpg', { type: 'image/jpeg' }));
      input.current.files = files.files;
      setShown(URL.createObjectURL(blob));
      setProblem('');
    } catch {
      if (input.current) input.current.value = '';
      setProblem('That file is not a picture we can read. Use a JPG or PNG.');
    }
  };

  return (
    <div>
      <label className="label">
        {label}
        <span className="mt-2 flex items-center gap-4">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {shown && <img src={shown} alt="" className="size-16 rounded-lg object-cover" />}
          <input
            ref={input}
            type="file"
            name={name}
            accept="image/*"
            className="text-sm font-normal"
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) void shrink(file);
            }}
          />
        </span>
      </label>
      {problem && <p className="mt-1 text-sm text-[var(--bad)]">{problem}</p>}
    </div>
  );
}

// ---------------------------------------------------------------------------
// A place on the map
// ---------------------------------------------------------------------------

export function PlaceField({ latitude, longitude }: { latitude?: number; longitude?: number }) {
  const [value, setValue] = useState(latitude === undefined ? '' : `${latitude}, ${longitude}`);
  const [problem, setProblem] = useState('');
  const found = /(-?\d{1,2}\.\d+)[,\s]+(-?\d{1,3}\.\d+)/.exec(value);

  return (
    <div>
      <label className="label">
        Position on the map
        <input
          className="field"
          value={value}
          placeholder="9.9816, 76.2999"
          required
          onChange={(event) => setValue(event.target.value)}
        />
      </label>
      <input type="hidden" name="latitude" value={found?.[1] ?? ''} />
      <input type="hidden" name="longitude" value={found?.[2] ?? ''} />
      <span className="hint">
        Standing at the ground, press the button. Or open the place in Google Maps, press and hold on it, and paste
        the two numbers here. Coaches check in at this spot and families find you by it.
      </span>
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <button
          type="button"
          className="btn btn-quiet btn-small"
          onClick={() =>
            navigator.geolocation.getCurrentPosition(
              ({ coords }) => {
                setValue(`${coords.latitude.toFixed(6)}, ${coords.longitude.toFixed(6)}`);
                setProblem('');
              },
              () => setProblem('Your browser did not share its position.'),
              { enableHighAccuracy: true },
            )
          }
        >
          Use where I am now
        </button>
        {found && (
          <a
            className="link text-sm"
            target="_blank"
            rel="noreferrer"
            href={`https://www.google.com/maps/search/?api=1&query=${found[1]},${found[2]}`}
          >
            Check on the map
          </a>
        )}
      </div>
      {problem && <p className="mt-1 text-sm text-[var(--bad)]">{problem}</p>}
      {value && !found && <p className="mt-1 text-sm text-[var(--bad)]">Paste two numbers, such as 9.9816, 76.2999.</p>}
    </div>
  );
}
