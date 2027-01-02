import Link from 'next/link';
import { ActionForm } from '@/components/form';
import { Empty, Field, Fold, Grid, PageTitle, Section, Select, Tag } from '@/components/ui';
import { staffSessions } from '@/domain/club/people';
import { prisma } from '@/lib/db';
import { addDays, istDay, istTime, showDay, showTime, weekday } from '@/lib/ist';
import { clubPage, pick, type Query } from '@/lib/pages';
import { plural } from '@/lib/words';
import { extraSession } from '../../actions';

export const metadata = { title: 'Schedule' };

export default async function SchedulePage({ params, searchParams }: { params: Promise<{ clubId: string }>; searchParams: Query }) {
  const { actor, clubId, owner } = await clubPage(params, false);
  const asked = pick(await searchParams, 'week');
  const today = istDay();
  const day = asked && /^\d{4}-\d{2}-\d{2}$/.test(asked) ? asked : today;
  const monday = addDays(day, -((weekday(day) + 6) % 7));
  const [sessions, batches, centres] = await Promise.all([
    staffSessions(actor, { from: istTime(monday), to: istTime(addDays(monday, 7)), clubId }),
    prisma.batch.findMany({
      where: { clubId, isActive: true, ...(owner ? {} : { coachId: actor.coachIdByClub[clubId] }) },
      orderBy: { name: 'asc' },
      select: { id: true, name: true },
    }),
    prisma.centre.findMany({ where: { clubId, isActive: true }, select: { id: true, name: true } }),
  ]);
  const days = Array.from({ length: 7 }, (_, index) => addDays(monday, index));
  return (
    <>
      <PageTitle title="Schedule">
        <Link className="btn btn-quiet" href={`?week=${addDays(monday, -7)}`}>
          Earlier
        </Link>
        <Link className="btn btn-quiet" href="?">
          This week
        </Link>
        <Link className="btn btn-quiet" href={`?week=${addDays(monday, 7)}`}>
          Later
        </Link>
      </PageTitle>
      <div className="card mb-5 divide-y divide-[var(--border)]">
        {days.map((date) => {
          const list = sessions.filter((session) => istDay(session.startsAt) === date);
          return (
            <section key={date} className="grid gap-2 p-4 sm:grid-cols-[7rem_1fr]">
              <h2 className={`font-bold ${date === today ? 'text-[var(--accent-text)]' : ''}`}>{showDay(istTime(date))}</h2>
              {list.length === 0 ? (
                <Empty>No training</Empty>
              ) : (
                <ul className="space-y-2">
                  {list.map((session) => (
                    <li key={session.id}>
                      <Link
                        href={`/club/${clubId}/schedule/${session.id}`}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[var(--sunken)] px-3 py-2 hover:brightness-95"
                      >
                        <span className={session.status === 'CANCELLED' ? 'line-through opacity-60' : ''}>
                          <strong>{session.batch.name}</strong>{' '}
                          <span className="text-sm">
                            {showTime(session.startsAt)} to {showTime(session.endsAt)}
                          </span>
                          <span className="muted block text-sm">
                            {session.centre.name} · {session.coach?.name ?? 'no coach'}
                          </span>
                        </span>
                        {session.status === 'CANCELLED' ? (
                          <Tag tone="bad">Called off</Tag>
                        ) : session.attendanceComplete ? (
                          <Tag tone="good">Attendance done</Tag>
                        ) : session.startsAt < new Date() ? (
                          <Tag tone="warn">Attendance to do</Tag>
                        ) : (
                          <Tag>{plural(session.roster.filter((row) => row.expected).length, 'player')}</Tag>
                        )}
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          );
        })}
      </div>
      {batches.length > 0 && (
        <Section title="One more session" note="For a match or a class outside the weekly times. Weekly times are set on the batch.">
          <Fold label="Add a session">
            <ActionForm action={extraSession} submit="Add">
              <Grid>
                <Select name="batchId" label="Batch" options={batches.map((b) => ({ value: b.id, label: b.name }))} />
                <Select
                  name="centreId"
                  label="Ground"
                  options={[{ value: '', label: 'The batch’s own' }, ...centres.map((c) => ({ value: c.id, label: c.name }))]}
                />
              </Grid>
              <Grid cols={3}>
                <Field name="day" label="Day" type="date" min={today} required />
                <Field name="from" label="From" type="time" value="17:00" required />
                <Field name="to" label="To" type="time" value="18:30" required />
              </Grid>
              <Field name="topic" label="What is it?" placeholder="Friendly match, goalkeeping" />
            </ActionForm>
          </Fold>
        </Section>
      )}
    </>
  );
}
