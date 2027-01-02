import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionForm } from '@/components/form';
import { Empty, Field, Fold, Grid, PageTitle, Section, Select, Tag } from '@/components/ui';
import { staffSessions } from '@/domain/club/people';
import { prisma } from '@/lib/db';
import { addDays, istDay, istMinuteOfDay, istTime, minuteToClock, showDay, showTime } from '@/lib/ist';
import { clubPage } from '@/lib/pages';
import { choices, MARKS } from '@/lib/words';
import { callOff, markAttendance, moveSession, writeSession } from '../../../actions';

export const metadata = { title: 'Session' };

export default async function SessionPage({ params }: { params: Promise<{ clubId: string; sessionId: string }> }) {
  const { actor, clubId, owner } = await clubPage(params, false);
  const { sessionId } = await params;
  const found = await prisma.session.findFirst({ where: { id: sessionId, batch: { clubId } }, select: { startsAt: true } });
  if (!found) notFound();
  const day = istDay(found.startsAt);
  const [sessions, centres, coaches] = await Promise.all([
    staffSessions(actor, { from: istTime(day), to: istTime(addDays(day, 1)), clubId }),
    prisma.centre.findMany({ where: { clubId, isActive: true }, select: { id: true, name: true } }),
    prisma.coach.findMany({ where: { clubId, isActive: true }, select: { id: true, name: true } }),
  ]);
  const session = sessions.find((row) => row.id === sessionId);
  if (!session) notFound();
  const off = session.status === 'CANCELLED';
  const started = session.startsAt < new Date();
  // Coaches mark at the ground a little before the whistle.
  const markable = !off && session.startsAt.getTime() - 60 * 60_000 < Date.now();

  return (
    <>
      <PageTitle title={session.batch.name} back={{ href: `/club/${clubId}/schedule?week=${day}`, label: 'Schedule' }} />
      <p className="-mt-3 mb-5">
        {showDay(session.startsAt)}, {showTime(session.startsAt)} to {showTime(session.endsAt)} · {session.centre.name} ·{' '}
        {session.coach?.name ?? 'no coach'}
      </p>
      {off && (
        <p className="card mb-5 p-4">
          <Tag tone="bad">Called off</Tag> {session.cancelReason}
        </p>
      )}

      {!off && (
        <Section title="Attendance" note={markable ? undefined : 'Opens an hour before the start.'}>
          {session.roster.length === 0 ? (
            <Empty>No players in this batch yet.</Empty>
          ) : (
            <ActionForm action={markAttendance.bind(null, session.id)} submit="Save attendance" button={markable ? 'btn' : 'hidden'}>
              <ul className="divide-y divide-[var(--border)]">
                {session.roster.map((player) => (
                  <li key={player.playerProfileId} className="flex flex-wrap items-center justify-between gap-3 py-2.5">
                    <span>
                      <Link className="font-semibold hover:underline" href={`/club/${clubId}/members/${player.playerProfileId}`}>
                        {player.fullName}
                      </Link>{' '}
                      {player.kind === 'TRIAL' && <Tag tone="warn">Trying a class</Tag>}
                      {player.paused && <Tag>Paused</Tag>}
                      {!player.expected && !player.paused && <Tag>Not booked</Tag>}
                      {player.medicalNotes && <span className="block text-sm text-[var(--warn)]">{player.medicalNotes}</span>}
                    </span>
                    {markable && (
                      <span className="flex gap-1" role="radiogroup" aria-label={player.fullName}>
                        {choices(MARKS).map((mark) => (
                          <label
                            key={mark.value}
                            className="cursor-pointer rounded-lg border border-[var(--border)] px-2.5 py-1.5 text-sm has-checked:border-[var(--accent)] has-checked:bg-[var(--accent)] has-checked:font-semibold has-checked:text-white has-focus-visible:outline-2"
                          >
                            <input
                              type="radio"
                              className="sr-only"
                              name={`mark:${player.playerProfileId}`}
                              value={mark.value}
                              defaultChecked={player.currentMark === mark.value}
                            />
                            {mark.label}
                          </label>
                        ))}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </ActionForm>
          )}
        </Section>
      )}

      {!off && (
        <Section title="Plan and notes">
          <ActionForm action={writeSession.bind(null, session.id)}>
            {session.syllabus.length > 0 ? (
              <Select
                name="syllabusModule"
                label="Topic"
                value={session.syllabusModule}
                options={[
                  { value: '', label: 'None' },
                  ...[...new Set([...session.syllabus, ...(session.syllabusModule ? [session.syllabusModule] : [])])].map((value) => ({
                    value,
                    label: value,
                  })),
                ]}
              />
            ) : (
              <Field name="syllabusModule" label="Topic" value={session.syllabusModule} />
            )}
            <Field name="notes" label="Notes" value={session.notes} rows={3} hint="Only coaches and the club see these." />
          </ActionForm>
        </Section>
      )}

      {!off && !started && (
        <Section title="Change">
          <div className="flex flex-wrap items-start gap-3">
            <Fold label="Move, or change the coach">
              <ActionForm action={moveSession.bind(null, session.id)}>
                <Grid cols={3}>
                  <Field name="day" label="Day" type="date" value={day} min={istDay()} required />
                  <Field name="from" label="From" type="time" value={minuteToClock(istMinuteOfDay(session.startsAt))} required />
                  <Field name="to" label="To" type="time" value={minuteToClock(istMinuteOfDay(session.endsAt))} required />
                </Grid>
                <Grid>
                  <Select name="centreId" label="Ground" value={session.centre.id} options={centres.map((c) => ({ value: c.id, label: c.name }))} />
                  <Select
                    name="coachId"
                    label="Coach"
                    value={session.coach?.id}
                    options={[{ value: '', label: 'The batch’s own' }, ...coaches.map((c) => ({ value: c.id, label: c.name }))]}
                  />
                </Grid>
              </ActionForm>
            </Fold>
            <Fold label="Call off" danger>
              <ActionForm action={callOff.bind(null, session.id)} submit="Call it off" confirm="Call this session off? Every family is told.">
                <Field name="reason" label="Reason" placeholder="Heavy rain" hint="Families see this." required />
              </ActionForm>
            </Fold>
          </div>
        </Section>
      )}
      {owner && started && !off && !session.attendanceComplete && (
        <p className="muted text-sm">Attendance can be corrected for a day or so after the session, as set in your rules.</p>
      )}
    </>
  );
}
